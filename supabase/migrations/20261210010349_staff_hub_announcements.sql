create table public.hub_announcements (
 id uuid primary key,
 kind text not null check (kind in ('tour', 'general')),
 title text not null check (length(btrim(title)) between 1 and 100),
 notes text not null default '' check (length(notes) <= 4000),
 event_date date not null,
 arrival time,
 guests int,
 drivers int,
 meals int,
 expires_at timestamptz not null,
 created_at timestamptz not null default now(),
 cancelled_at timestamptz,
 revision int not null default 1,
 check ((kind = 'tour' and arrival is not null and guests is not null and drivers is not null and meals is not null
    and guests between 1 and 9999 and drivers between 0 and 9999 and meals between 1 and 9999)
   or (kind = 'general' and arrival is null and guests is null and drivers is null and meals is null))
);
create index hub_announcements_schedule on public.hub_announcements(event_date, arrival, id) where cancelled_at is null;
alter table public.hub_announcements enable row level security;
revoke all on public.hub_announcements from public, anon, authenticated;
grant select on public.hub_announcements to anon, authenticated;
create policy hub_announcement_reader on public.hub_announcements for select to anon, authenticated
 using (cancelled_at is null and (expires_at > now() or (select public.staff_hub_is_admin())));
alter publication supabase_realtime add table public.hub_announcements;

create index hub_notices_recent on public.hub_notices(created_at desc, id desc);
alter table public.hub_notices add column announcement_id uuid references public.hub_announcements(id);
alter table public.hub_notices drop constraint hub_notices_kind_check;
alter table public.hub_notices add constraint hub_notices_kind_check check (
 (kind in ('published', 'changed', 'pending') and week_start is not null and revision is not null and announcement_id is null)
 or (kind = 'liquor_stock' and week_start is null and revision is null and announcement_id is null)
 or (kind in ('announcement_new', 'announcement_updated', 'announcement_cancelled')
     and week_start is null and revision is null and announcement_id is not null)
);

create function public.hub_staff_notice(kind text) returns boolean
language sql immutable set search_path = '' as $$
 select kind in ('published', 'announcement_new', 'announcement_updated', 'announcement_cancelled')
$$;
alter policy hub_notice_reader on public.hub_notices using (
 public.hub_staff_notice(kind) <> (select public.staff_hub_is_admin())
 and (actor_id is null or actor_id is distinct from (select auth.uid()))
);

create or replace function public.hub_queue_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 insert into public.hub_push_queue(notice_id, endpoint)
 select new.id, d.endpoint from public.hub_push_devices d
 where (public.hub_staff_notice(new.kind) and d.admin_id is null)
 or (not public.hub_staff_notice(new.kind) and d.admin_id is distinct from new.actor_id
     and exists(select 1 from public.admin_users a where a.user_id = d.admin_id));
 return new;
end $$;

drop function public.hub_claim_push();
create function public.hub_claim_push()
returns table(job_id bigint, endpoint text, p256dh text, auth_key text, kind text,
 message text, week_start date, notice_id bigint, announcement_id uuid)
language sql security definer set search_path = '' as $$
 with batch as (
   select q.id from public.hub_push_queue q where q.available_at <= now() and q.attempts < 8
   order by q.id limit 80 for update skip locked
 ), claimed as (
   update public.hub_push_queue q
   set available_at = now() + make_interval(mins => least(60, 2 << least(q.attempts, 5))), attempts = q.attempts + 1
   from batch where batch.id = q.id returning q.*
 )
 select c.id, d.endpoint, d.p256dh, d.auth_key, n.kind,
   case when length(n.message) > 400 then left(n.message, 380) || '… Open Staff Hub for details.' else n.message end,
   n.week_start, n.id, n.announcement_id
 from claimed c join public.hub_push_devices d using(endpoint) join public.hub_notices n on n.id = c.notice_id
 left join public.hub_announcements a on a.id = n.announcement_id
 where ((public.hub_staff_notice(n.kind) and d.admin_id is null)
    or (not public.hub_staff_notice(n.kind) and d.admin_id is distinct from n.actor_id
        and exists(select 1 from public.admin_users m where m.user_id = d.admin_id)))
   and (a.id is null or n.kind = 'announcement_cancelled' or (a.cancelled_at is null and a.expires_at > now()))
$$;
revoke all on function public.hub_claim_push() from public, anon, authenticated;
grant execute on function public.hub_claim_push() to service_role;

create function public.hub_notification_snapshot() returns jsonb
language sql stable set search_path = '' as $$
 select jsonb_build_object(
   'admin', public.staff_hub_is_admin(),
   'notices', coalesce((
     select jsonb_agg(n order by n.created_at desc, n.id desc) from (
       select id, kind, message, week_start, created_at, stock_seen_at, announcement_id
       from public.hub_notices order by created_at desc, id desc limit 50
     ) n), '[]'::jsonb),
   'announcements', coalesce((
     select jsonb_agg(a order by a.event_date, a.arrival nulls last, a.id) from public.hub_announcements a
   ), '[]'::jsonb))
$$;
revoke all on function public.hub_notification_snapshot() from public;
grant execute on function public.hub_notification_snapshot() to anon, authenticated;

create function public.hub_announcement_notice_text(a public.hub_announcements) returns text
language sql immutable set search_path = '' as $$
 select case when a.kind = 'tour' then
   format('Tour Group · %s, %s%s%s %s + %s %s · %s %s',
      to_char(a.event_date, 'FMDD Mon'), lower(to_char(a.arrival, 'FMHH12:MI am')), chr(10),
      a.guests, case when a.guests = 1 then 'guest' else 'guests' end,
      a.drivers, case when a.drivers = 1 then 'driver' else 'drivers' end,
      a.meals, case when a.meals = 1 then 'meal' else 'meals' end)
 else a.title end
$$;
revoke all on function public.hub_announcement_notice_text(public.hub_announcements) from public;

-- The client supplies one ID per create intent. A retry cannot publish twice.
-- Revision checks serialize edits and reject an out-of-date form.
create function public.hub_save_announcement(
 p_id uuid, p_revision int, p_kind text, p_title text, p_notes text, p_event_date date,
 p_arrival time, p_guests int, p_drivers int, p_meals int
) returns public.hub_announcements
language plpgsql security definer set search_path = '' as $$
declare
 before_row public.hub_announcements;
 saved public.hub_announcements;
 title_value text := case when p_kind = 'tour' then 'Tour Group Booking' else btrim(p_title) end;
 notes_value text := btrim(coalesce(p_notes, ''));
 expiry timestamptz;
 critical boolean;
begin
 if not public.staff_hub_is_admin() then
   raise exception 'Manager access is required.' using errcode = '42501';
 end if;
 if p_id is null or p_revision is null or p_revision < 0
    or coalesce(p_kind, '') not in ('tour', 'general') or p_event_date is null
    or p_event_date not between date '2000-01-01' and date '9999-12-30'
    or coalesce(length(title_value), 0) not between 1 and 100 or length(notes_value) > 4000
    or (p_kind = 'general' and (notes_value = '' or num_nonnulls(p_arrival,p_guests,p_drivers,p_meals) <> 0))
    or (p_kind = 'tour' and (num_nulls(p_arrival,p_guests,p_drivers,p_meals) <> 0
       or p_arrival >= time '24:00' or p_guests not between 1 and 9999
       or p_drivers not between 0 and 9999 or p_meals not between 1 and 9999)) then
   raise exception 'Check the announcement fields.' using errcode = '22023';
 end if;
 expiry := (p_event_date + 1)::timestamp at time zone 'Australia/Sydney';
 if p_revision = 0 then
   if expiry <= now() then raise exception 'Choose a date that has not passed.' using errcode = '22023'; end if;
   insert into public.hub_announcements(id, kind, title, notes, event_date, arrival, guests, drivers, meals, expires_at)
   values(p_id, p_kind, title_value, notes_value, p_event_date, p_arrival, p_guests, p_drivers, p_meals, expiry)
   on conflict(id) do nothing returning * into saved;
   if not found then
     select * into saved from public.hub_announcements where id = p_id;
     if saved.cancelled_at is not null then raise exception 'This announcement was deleted.' using errcode = '40001'; end if;
     return saved;
   end if;
   insert into public.hub_notices(kind, message, announcement_id, actor_id)
   values('announcement_new', public.hub_announcement_notice_text(saved), saved.id, auth.uid());
   return saved;
 end if;

 select * into before_row from public.hub_announcements where id = p_id for update;
 if not found or before_row.cancelled_at is not null then
   raise exception 'This announcement was deleted.' using errcode = '40001';
 end if;
 if (before_row.kind, before_row.title, before_row.notes, before_row.event_date, before_row.arrival,
     before_row.guests, before_row.drivers, before_row.meals)
    is not distinct from
    (p_kind, title_value, notes_value, p_event_date, p_arrival, p_guests, p_drivers, p_meals) then
   return before_row;
 end if;
 if before_row.revision <> p_revision then
   raise exception 'This announcement changed on another device. Reopen it before editing.' using errcode = '40001';
 end if;
 critical := (before_row.kind, before_row.event_date, before_row.arrival, before_row.guests, before_row.drivers, before_row.meals)
    is distinct from (p_kind, p_event_date, p_arrival, p_guests, p_drivers, p_meals);
 if critical and expiry <= now() then raise exception 'Choose a date that has not passed.' using errcode = '22023'; end if;
 update public.hub_announcements set kind = p_kind, title = title_value, notes = notes_value,
   event_date = p_event_date, arrival = p_arrival, guests = p_guests, drivers = p_drivers, meals = p_meals,
   expires_at = expiry, revision = revision + 1 where id = p_id returning * into saved;
 if critical then
   insert into public.hub_notices(kind, message, announcement_id, actor_id)
   values('announcement_updated', public.hub_announcement_notice_text(saved), saved.id, auth.uid());
 end if;
 return saved;
end $$;

create function public.hub_delete_announcement(p_id uuid, p_revision int) returns void
language plpgsql security definer set search_path = '' as $$
declare target public.hub_announcements;
begin
 if not public.staff_hub_is_admin() then
   raise exception 'Manager access is required.' using errcode = '42501';
 end if;
 select * into target from public.hub_announcements where id = p_id for update;
 if not found or target.cancelled_at is not null then return; end if;
 if target.revision is distinct from p_revision then
   raise exception 'This announcement changed on another device. Reopen it before deleting.' using errcode = '40001';
 end if;
 update public.hub_announcements set cancelled_at = now(), revision = revision + 1 where id = p_id;
 if target.expires_at > now() then
   insert into public.hub_notices(kind, message, announcement_id, actor_id)
   values('announcement_cancelled', public.hub_announcement_notice_text(target), target.id, auth.uid());
 end if;
end $$;

revoke all on function public.hub_save_announcement(uuid,int,text,text,text,date,time,int,int,int),
 public.hub_delete_announcement(uuid,int) from public, anon, authenticated;
grant execute on function public.hub_save_announcement(uuid,int,text,text,text,date,time,int,int,int),
 public.hub_delete_announcement(uuid,int) to authenticated;

create or replace function public.hub_notice_slot(w date,c int)
returns text language sql immutable set search_path='' as $$
 select to_char(w+c/2,'Dy DD Mon')||' '||case when c%2=0 then 'Lunch' else 'Dinner' end
$$;
create or replace function public.hub_capture_notice()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 prior jsonb := case when tg_op='UPDATE' then old.state else '{}'::jsonb end;
 cur jsonb := new.state; names jsonb; item record; group_key text; q jsonb; person text; slot_label text; detail text;
 changes text[] := '{}'; pending text[] := '{}'; status_label text;
 first_publish boolean := public.staff_hub_is_admin() and jsonb_typeof(cur->'published')='object' and coalesce(jsonb_typeof(prior->'published'),'null')='null';
begin
 if prior is not distinct from cur then return new; end if;
 if first_publish then
  insert into public.hub_notices(week_start,revision,kind,message) values(new.week_start,new.revision,'published','The roster has been published.');
 end if;
 select jsonb_object_agg(slot::text,name) into names from public.staff_hub_directory;
 -- Compare draft and published cells separately. Identical edits in both views describe one change.
 for item in
  with matrices as (
   select prior->'cells' a,cur->'cells' b
   union all select prior#>'{published,cells}',cur#>'{published,cells}'
    where jsonb_typeof(prior->'published')='object' and jsonb_typeof(cur->'published')='object'
  ), edits as (
   select r,c,coalesce(a#>>array[r::text,c::text],'') before_code,coalesce(b#>>array[r::text,c::text],'') after_code
   from matrices cross join lateral generate_series(0,greatest(jsonb_array_length(a),jsonb_array_length(b))-1) r
   cross join generate_series(2,13) c where a is distinct from b
  ) select distinct * from edits where before_code<>after_code order by c,r,before_code,after_code
 loop
  detail:=format('%s · %s · %s → %s',coalesce(names->>item.r::text,'Staff slot '||item.r),public.hub_notice_slot(new.week_start,item.c),public.hub_notice_shift(item.before_code),public.hub_notice_shift(item.after_code));
  changes:=array_append(changes,detail);
 end loop;
 for item in select coalesce(a.key,b.key) as cleaning_day,a.value original,b.value replacement from jsonb_each(coalesce(prior->'cleaning','{}')) a full join jsonb_each(coalesce(cur->'cleaning','{}')) b using(key) where coalesce(a.value,'[]')<>coalesce(b.value,'[]') order by 1 loop
  changes:=array_append(changes,format('Bathroom · %s · %s → %s',item.cleaning_day,public.hub_notice_names(names,item.original),public.hub_notice_names(names,item.replacement)));
 end loop;
 foreach group_key in array array['requests','transfers','serviceRequests'] loop
  if coalesce(cur->group_key,'[]')=coalesce(prior->group_key,'[]') then continue; end if;
  for item in
   with added as (select value from jsonb_array_elements(cur->group_key) except all select value from jsonb_array_elements(prior->group_key)),
   removed as (select value from jsonb_array_elements(prior->group_key) except all select value from jsonb_array_elements(cur->group_key))
   select value,false gone from added union all select r.value,true from removed r where not exists (
    select 1 from jsonb_array_elements(cur->group_key) x where case
     when group_key='requests' then public.staff_hub_request_key(x)=public.staff_hub_request_key(r.value)
     when group_key='transfers' then x->'from'=r.value->'from' and x->'to'=r.value->'to' and x->'col'=r.value->'col'
     else x->'id'=r.value->'id' end)
  loop
   q:=item.value;
   person:=coalesce(names->>coalesce(q->>'row',q->>'from'),'Staff slot '||coalesce(q->>'row',q->>'from','?'));
   slot_label:=case when q->>'col' ~ '^[0-9]{1,2}$' then public.hub_notice_slot(new.week_start,(q->>'col')::int) end;
   if group_key='transfers' then
    detail:=format('%s · %s → %s · %s · %s',case when coalesce(q->>'target','') not in ('','unavailable') then 'Shift swap' else 'Transfer' end,person,coalesce(names->>(q->>'to'),'Staff slot '||(q->>'to')),slot_label,public.hub_notice_shift(q->>'source'));
    if coalesce(q->>'target','') not in ('','unavailable') then detail:=detail||' ↔ '||public.hub_notice_shift(q->>'target'); end if;
   elsif group_key='requests' then
    detail:=format('%s · %s · %s · %s → %s',case public.staff_hub_request_kind(q) when 'late_start' then 'Late start' when 'early_leave' then 'Early finish' else 'Overtime' end,person,slot_label,public.hub_notice_shift(q->>'planned'),public.hub_notice_shift(q->>'actual'));
   elsif q->>'kind'='cleaning' then
    detail:=format('Bathroom reassignment · %s · %s → %s',q->>'day',public.hub_notice_names(names,q->'planned'),public.hub_notice_names(names,q->'actual'));
   else
    detail:=format('%s · %s · %s · %s',case q->>'kind' when 'withdraw' then 'Shift removal' when 'leave' then 'Leave' else 'Service request' end,person,slot_label,public.hub_notice_shift(q->>'planned'));
   end if;
   if not item.gone and q->>'status'='pending' then pending:=array_append(pending,detail);
   else status_label:=case when item.gone then 'Removed' else initcap(coalesce(q->>'status','Updated')) end;
    changes:=array_append(changes,status_label||' · '||detail);
   end if;
  end loop;
 end loop;
 if cardinality(pending)>0 then insert into public.hub_notices(actor_id,week_start,revision,kind,message) values(auth.uid(),new.week_start,new.revision,'pending',array_to_string(pending || changes,E'\n'));
 elsif cardinality(changes)>0 then insert into public.hub_notices(actor_id,week_start,revision,kind,message) values(auth.uid(),new.week_start,new.revision,'changed',array_to_string(changes,E'\n')); end if;
 return new;
end $$;
