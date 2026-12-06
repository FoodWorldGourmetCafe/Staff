create or replace function public.hub_notice_shift(code text)
returns text language sql immutable set search_path='' as $$
 select case when coalesce(code,'')='' then 'No shift' when code='unavailable' then 'Unavailable'
 when code in ('103','113','1033','1133','58','59') or code ~ '^custom:[0-9]{2}:[0-9]{2}-[0-9]{2}:[0-9]{2}$' then array_to_string(public.staff_hub_shift_bounds(code),'–') else 'Unknown shift' end
$$;
create or replace function public.hub_notice_names(names jsonb, slots jsonb)
returns text language sql immutable set search_path='' as $$
 select coalesce(string_agg(coalesce(names->>s,'Staff slot '||s),', ' order by pos),'Unassigned') from jsonb_array_elements_text(case when jsonb_typeof(slots)='array' then slots else '[]' end) with ordinality x(s,pos)
$$;
create or replace function public.hub_notice_slot(w date,c int)
returns text language sql immutable set search_path='' as $$
 select to_char(w+c/2,'Dy DD Mon')||' '||case when c%2=0 then 'lunch' else 'dinner' end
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
 if cardinality(pending)>0 then insert into public.hub_notices(actor_id,week_start,revision,kind,message) values(auth.uid(),new.week_start,new.revision,'pending',array_to_string(pending,E'\n')); end if;
 if cardinality(changes)>0 then insert into public.hub_notices(actor_id,week_start,revision,kind,message) values(auth.uid(),new.week_start,new.revision,'changed',array_to_string(changes,E'\n')); end if;
 return new;
end $$;
CREATE OR REPLACE FUNCTION public.hub_claim_push()
 RETURNS TABLE(job_id bigint, endpoint text, p256dh text, auth_key text, kind text, message text, week_start date, notice_id bigint)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with batch as (select q.id from public.hub_push_queue q where q.available_at<=now() and q.attempts<8 order by q.id limit 80 for update skip locked),
 claimed as (update public.hub_push_queue q set available_at=now()+make_interval(mins=>least(60,2<<least(q.attempts,5))),attempts=q.attempts+1 from batch where batch.id=q.id returning q.*)
 select c.id,d.endpoint,d.p256dh,d.auth_key,n.kind,case when length(n.message)>400 then left(n.message,380)||'… Open Staff Hub for details.' else n.message end,n.week_start,n.id from claimed c join public.hub_push_devices d using(endpoint) join public.hub_notices n on n.id=c.notice_id where ((n.kind='published' and d.admin_id is null) or (n.kind<>'published' and d.admin_id is distinct from n.actor_id and exists(select 1 from public.admin_users a where a.user_id=d.admin_id)))
$function$
;