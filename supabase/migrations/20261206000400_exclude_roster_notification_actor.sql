alter table public.hub_notices add column actor_id uuid;
create or replace function public.hub_capture_notice() returns trigger language plpgsql security definer set search_path='' as $$
declare previous jsonb := case when tg_op='UPDATE' then old.state else '{}'::jsonb end;
 current_state jsonb := new.state; field text; changes text[] := '{}'; pending_count int := 0; added int;
 published boolean := public.staff_hub_is_admin() and jsonb_typeof(current_state->'published')='object' and coalesce(jsonb_typeof(previous->'published'),'null')='null';
begin
 if previous is not distinct from current_state then return new; end if;
 if published then
  insert into public.hub_notices(week_start,revision,kind,message) values(new.week_start,new.revision,'published','The roster has been published.');
 end if;
 foreach field in array array['requests','transfers','serviceRequests'] loop
  if coalesce(previous->field,'[]') is distinct from coalesce(current_state->field,'[]') then
   changes := array_append(changes,case field when 'requests' then 'shift adjustments' when 'transfers' then 'transfers' else 'service requests' end);
   select count(*) into added from (select value from jsonb_array_elements(current_state->field) where value->>'status'='pending'
    except all select value from jsonb_array_elements(previous->field) where value->>'status'='pending') q;
   pending_count := pending_count+added;
  end if;
 end loop;
 if pending_count>0 then insert into public.hub_notices(actor_id,week_start,revision,kind,message) values(auth.uid(),new.week_start,new.revision,'pending',format('%s pending %s to review (%s).',pending_count,case when pending_count=1 then 'request' else 'requests' end,array_to_string(changes,', '))); end if;
 if previous->'cells' is distinct from current_state->'cells' or (not coalesce(published,false) and previous#>'{published,cells}' is distinct from current_state#>'{published,cells}') then changes:=array_append(changes,'shifts or availability'); end if;
 if coalesce(previous->'cleaning','{}') is distinct from coalesce(current_state->'cleaning','{}') then changes:=array_append(changes,'cleaning assignments'); end if;
 if cardinality(changes)>0 and (pending_count=0 or cardinality(changes)>1) then
  insert into public.hub_notices(actor_id,week_start,revision,kind,message) values(auth.uid(),new.week_start,new.revision,'changed','Updated '||array_to_string(changes,', ')||'.');
 end if;
 return new;
end $$;
alter policy hub_notice_reader on public.hub_notices using (((kind='published') <> (select public.staff_hub_is_admin())) and (kind='published' or actor_id is null or actor_id is distinct from (select auth.uid())));
create or replace function public.hub_queue_notice() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.hub_push_queue(notice_id,endpoint) select new.id,d.endpoint from public.hub_push_devices d where ((new.kind='published' and d.admin_id is null) or (new.kind<>'published' and d.admin_id is distinct from new.actor_id and exists(select 1 from public.admin_users a where a.user_id=d.admin_id)));
 return new;
end $$;
create or replace function public.hub_claim_push() returns table(job_id bigint,endpoint text,p256dh text,auth_key text,kind text,message text,week_start date,notice_id bigint) language sql security definer set search_path='' as $$
 with batch as (select q.id from public.hub_push_queue q where q.available_at<=now() and q.attempts<8 order by q.id limit 80 for update skip locked),
 claimed as (update public.hub_push_queue q set available_at=now()+make_interval(mins=>least(60,2<<least(q.attempts,5))),attempts=q.attempts+1 from batch where batch.id=q.id returning q.*)
 select c.id,d.endpoint,d.p256dh,d.auth_key,n.kind,n.message,n.week_start,n.id from claimed c join public.hub_push_devices d using(endpoint) join public.hub_notices n on n.id=c.notice_id where ((n.kind='published' and d.admin_id is null) or (n.kind<>'published' and d.admin_id is distinct from n.actor_id and exists(select 1 from public.admin_users a where a.user_id=d.admin_id)))
$$;