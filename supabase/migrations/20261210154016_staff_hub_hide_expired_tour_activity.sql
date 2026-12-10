-- Store the linked Tour Group deadline on notices visible after cancellation.
alter table public.hub_notices add column tour_expires_at timestamptz;

update public.hub_notices n
set tour_expires_at = a.expires_at
from public.hub_announcements a
where n.announcement_id = a.id and a.kind = 'tour';

create function public.hub_set_tour_notice_expiry() returns trigger
language plpgsql set search_path = '' as $$
begin
 if new.announcement_id is not null then
   select expires_at into new.tour_expires_at
   from public.hub_announcements
   where id = new.announcement_id and kind = 'tour';
 end if;
 return new;
end $$;

create trigger hub_tour_notice_expiry_before_insert
before insert on public.hub_notices for each row
execute function public.hub_set_tour_notice_expiry();

create function public.hub_sync_tour_notice_expiry() returns trigger
language plpgsql set search_path = '' as $$
begin
 update public.hub_notices
 set tour_expires_at = case when new.kind = 'tour' then new.expires_at end
 where announcement_id = new.id;
 return new;
end $$;

create trigger hub_tour_notice_expiry_after_update
after update of kind, expires_at on public.hub_announcements for each row
when ((old.kind = 'tour' or new.kind = 'tour') and
      (old.kind is distinct from new.kind or old.expires_at is distinct from new.expires_at))
execute function public.hub_sync_tour_notice_expiry();

revoke all on function public.hub_set_tour_notice_expiry(), public.hub_sync_tour_notice_expiry()
from public, anon, authenticated;

create or replace function public.hub_notification_snapshot() returns jsonb
language sql stable set search_path = '' as $$
 select jsonb_build_object(
   'admin', public.staff_hub_is_admin(),
   'notices', coalesce((
     select jsonb_agg(n order by n.created_at desc, n.id desc) from (
       select id, kind, message, week_start, created_at, stock_seen_at, announcement_id, tour_expires_at
       from public.hub_notices
       where tour_expires_at is null or tour_expires_at > now()
       order by created_at desc, id desc limit 50
     ) n), '[]'::jsonb),
   'announcements', coalesce((
     select jsonb_agg(a order by a.event_date, a.arrival nulls last, a.id) from public.hub_announcements a
     where a.kind <> 'tour' or a.expires_at > now()
   ), '[]'::jsonb))
$$;

create or replace function public.hub_claim_push()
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
   and (a.kind is distinct from 'tour' or a.expires_at > now())
$$;
