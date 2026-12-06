alter policy hub_notice_reader on public.hub_notices using ((kind='published') <> (select public.staff_hub_is_admin()));
create or replace function public.hub_queue_notice() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.hub_push_queue(notice_id,endpoint) select new.id,d.endpoint from public.hub_push_devices d where ((new.kind='published' and d.admin_id is null) or (new.kind<>'published' and exists(select 1 from public.admin_users a where a.user_id=d.admin_id)));
 return new;
end $$;
create or replace function public.hub_claim_push() returns table(job_id bigint,endpoint text,p256dh text,auth_key text,kind text,message text,week_start date,notice_id bigint) language sql security definer set search_path='' as $$
 with batch as (select q.id from public.hub_push_queue q where q.available_at<=now() and q.attempts<8 order by q.id limit 80 for update skip locked),
 claimed as (update public.hub_push_queue q set available_at=now()+make_interval(mins=>least(60,2<<least(q.attempts,5))),attempts=q.attempts+1 from batch where batch.id=q.id returning q.*)
 select c.id,d.endpoint,d.p256dh,d.auth_key,n.kind,n.message,n.week_start,n.id from claimed c join public.hub_push_devices d using(endpoint) join public.hub_notices n on n.id=c.notice_id where ((n.kind='published' and d.admin_id is null) or (n.kind<>'published' and exists(select 1 from public.admin_users a where a.user_id=d.admin_id)))
$$;