-- Use the same server clock when comparing foreground reads to background pushes.
create or replace function public.hub_notification_snapshot() returns jsonb
language sql stable set search_path = '' as $$
 select jsonb_build_object(
   'admin', public.staff_hub_is_admin(),
   'badge_at', floor(extract(epoch from statement_timestamp()) * 1000)::bigint,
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

-- Send only notice IDs for this subscription. The device applies its own read history.
create function public.hub_push_badge_snapshot(p_endpoint text) returns jsonb
language sql stable security invoker set search_path = '' as $$
 with device as (
   select d.admin_id
   from public.hub_push_devices d
   where d.endpoint = p_endpoint
     and (d.admin_id is null or exists (select 1 from public.admin_users a where a.user_id = d.admin_id))
 ), recent as (
   select n.id, n.kind, n.created_at, n.announcement_id, n.stock_seen_at,
     n.kind <> 'announcement_cancelled' and n.announcement_id is not null
       and n.message ~ E'^Tour Group · [^\n]+\n[0-9]+ guests? \\+ [0-9]+ drivers? · [0-9]+ meals?$' as tour_summary
   from public.hub_notices n cross join device d
   where public.hub_staff_notice(n.kind) = (d.admin_id is null)
     and (d.admin_id is null or n.actor_id is distinct from d.admin_id)
     and (n.tour_expires_at is null or n.tour_expires_at > now())
   order by n.created_at desc, n.id desc limit 50
 ), visible as (
   select r.* from recent r
   where not r.tour_summary or not exists (
     select 1 from recent newer
     where newer.announcement_id = r.announcement_id
       and newer.kind in ('announcement_updated', 'announcement_cancelled')
       and (newer.created_at, newer.id) > (r.created_at, r.id)
   )
 )
 select jsonb_build_object(
   'at', floor(extract(epoch from statement_timestamp()) * 1000)::bigint,
   'adminId', d.admin_id,
   'ordinary', coalesce((select jsonb_agg(id::text) from visible where kind <> 'liquor_stock'), '[]'::jsonb),
   'stock', coalesce((select jsonb_agg(id::text) from visible where kind = 'liquor_stock' and stock_seen_at is null), '[]'::jsonb)
 ) from device d
$$;

revoke all on function public.hub_push_badge_snapshot(text) from public, anon, authenticated;
grant execute on function public.hub_push_badge_snapshot(text) to service_role;
