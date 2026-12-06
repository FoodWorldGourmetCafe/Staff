create extension if not exists pg_net;
create extension if not exists pg_cron;
create table public.hub_notices (
 id bigint generated always as identity primary key,
 week_start date not null, revision bigint not null,
 kind text not null check(kind in ('published','changed','pending')),
 message text not null, created_at timestamptz not null default now(),
 unique(week_start,revision,kind)
);
alter table public.hub_notices enable row level security;
revoke all on public.hub_notices from public,anon,authenticated;
grant select on public.hub_notices to anon,authenticated;
create policy hub_notice_reader on public.hub_notices for select to anon,authenticated
using(kind='published' or (select public.staff_hub_is_admin()));
create table public.hub_push_config (
 id boolean primary key default true check(id), dispatch_key uuid not null default gen_random_uuid(),
 public_key text, private_key text
);
insert into public.hub_push_config(id) values(true);
create table public.hub_push_devices (
 endpoint text primary key, device_key uuid not null, admin_id uuid, p256dh text not null, auth_key text not null
);
create table public.hub_push_queue (
 id bigint generated always as identity primary key,
 notice_id bigint not null references public.hub_notices on delete cascade,
 endpoint text not null references public.hub_push_devices on delete cascade,
 attempts int not null default 0, available_at timestamptz not null default now()
);
create index hub_push_ready on public.hub_push_queue(available_at);
alter table public.hub_push_config enable row level security;
alter table public.hub_push_devices enable row level security;
alter table public.hub_push_queue enable row level security;
revoke all on public.hub_push_config,public.hub_push_devices,public.hub_push_queue from public,anon,authenticated;
grant all on public.hub_push_config,public.hub_push_devices,public.hub_push_queue,public.hub_notices to service_role;
create function public.hub_set_push_device(p_endpoint text,p_key uuid,p_p256dh text,p_auth text,p_remove boolean default false)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_remove then
  delete from public.hub_push_devices where endpoint=p_endpoint and device_key=p_key;
  return;
 end if;
 if p_endpoint !~ '^https://(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)/[A-Za-z0-9_/%:=.?&~-]+$'
 or length(p_endpoint)>2048 or p_p256dh !~ '^[A-Za-z0-9_-]{87}$' or p_auth !~ '^[A-Za-z0-9_-]{22}$' then raise exception 'Unsupported push subscription'; end if;
 insert into public.hub_push_devices as d values(p_endpoint,p_key,case when public.staff_hub_is_admin() then auth.uid() end,p_p256dh,p_auth)
 on conflict(endpoint) do update set admin_id=excluded.admin_id,p256dh=excluded.p256dh,auth_key=excluded.auth_key where d.device_key=p_key;
 if not found then raise exception 'Device must subscribe again'; end if;
end $$;
create function public.hub_capture_notice() returns trigger language plpgsql security definer set search_path='' as $$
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
 if pending_count>0 then insert into public.hub_notices(week_start,revision,kind,message) values(new.week_start,new.revision,'pending',format('%s pending %s to review (%s).',pending_count,case when pending_count=1 then 'request' else 'requests' end,array_to_string(changes,', '))); end if;
 if previous->'cells' is distinct from current_state->'cells' or (not coalesce(published,false) and previous#>'{published,cells}' is distinct from current_state#>'{published,cells}') then changes:=array_append(changes,'shifts or availability'); end if;
 if coalesce(previous->'cleaning','{}') is distinct from coalesce(current_state->'cleaning','{}') then changes:=array_append(changes,'cleaning assignments'); end if;
 if cardinality(changes)>0 and (pending_count=0 or cardinality(changes)>1) then
  insert into public.hub_notices(week_start,revision,kind,message) values(new.week_start,new.revision,'changed','Updated '||array_to_string(changes,', ')||'.');
 end if;
 return new;
end $$;
create trigger hub_week_notification after insert or update of state on public.staff_hub_weeks for each row execute function public.hub_capture_notice();
create function public.hub_queue_notice() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.hub_push_queue(notice_id,endpoint) select new.id,d.endpoint from public.hub_push_devices d where new.kind='published' or exists(select 1 from public.admin_users a where a.user_id=d.admin_id);
 return new;
end $$;
create trigger hub_notice_push after insert on public.hub_notices for each row execute function public.hub_queue_notice();
create function public.hub_claim_push() returns table(job_id bigint,endpoint text,p256dh text,auth_key text,kind text,message text,week_start date,notice_id bigint) language sql security definer set search_path='' as $$
 with batch as (select q.id from public.hub_push_queue q where q.available_at<=now() and q.attempts<8 order by q.id limit 80 for update skip locked),
 claimed as (update public.hub_push_queue q set available_at=now()+make_interval(mins=>least(60,2<<least(q.attempts,5))),attempts=q.attempts+1 from batch where batch.id=q.id returning q.*)
 select c.id,d.endpoint,d.p256dh,d.auth_key,n.kind,n.message,n.week_start,n.id from claimed c join public.hub_push_devices d using(endpoint) join public.hub_notices n on n.id=c.notice_id where n.kind='published' or exists(select 1 from public.admin_users a where a.user_id=d.admin_id)
$$;
revoke all on function public.hub_claim_push(),public.hub_capture_notice(),public.hub_queue_notice() from public,anon,authenticated;
grant execute on function public.hub_claim_push() to service_role;
revoke all on function public.hub_set_push_device(text,uuid,text,text,boolean) from public;
grant execute on function public.hub_set_push_device(text,uuid,text,text,boolean) to anon,authenticated;
select cron.schedule('staff-hub-push-dispatch','* * * * *',$job$
 select net.http_post(url:='https://grfmzhqcracqfcgcwfgk.supabase.co/functions/v1/hub-notifications',headers:=jsonb_build_object('Content-Type','application/json','x-hub-dispatch',dispatch_key::text),body:='{}'::jsonb,timeout_milliseconds:=30000)
 from public.hub_push_config where exists(select 1 from public.hub_push_queue where available_at<=now() and attempts<8)
$job$);
select cron.schedule('staff-hub-notice-retention','15 16 * * *',$job$
 delete from public.hub_push_queue where attempts>=8;
 delete from public.hub_notices where created_at<now()-interval '90 days'
$job$);
