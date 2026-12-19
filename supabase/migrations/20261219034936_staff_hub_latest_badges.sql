create or replace function public.hub_push_badge_snapshot(p_endpoint text) returns jsonb
language sql stable security invoker set search_path = '' as $$
 with device as (
   select d.admin_id
   from public.hub_push_devices d
   where d.endpoint = p_endpoint
     and (d.admin_id is null or exists (select 1 from public.admin_users a where a.user_id = d.admin_id))
 ), recent as (
   select n.id, n.kind, n.created_at, n.announcement_id, n.stock_seen_at
   from public.hub_notices n cross join device d
   where public.hub_staff_notice(n.kind) = (d.admin_id is null)
     and (d.admin_id is null or n.actor_id is distinct from d.admin_id)
     and (n.tour_expires_at is null or n.tour_expires_at > now())
   order by n.created_at desc, n.id desc limit 50
 ), visible as (
   select r.* from recent r
   where r.kind not in ('announcement_new','announcement_updated','announcement_cancelled')
      or (r.kind in ('announcement_new','announcement_updated')
        and exists (
          select 1 from public.hub_announcements a
          where a.id = r.announcement_id and a.cancelled_at is null and a.expires_at > now()
        )
        and not exists (
          select 1 from recent newer
          where newer.announcement_id = r.announcement_id
            and (newer.created_at, newer.id) > (r.created_at, r.id)
        ))
 )
 select jsonb_build_object(
   'at', floor(extract(epoch from statement_timestamp()) * 1000)::bigint,
   'adminId', d.admin_id,
   'ordinary', coalesce((select jsonb_agg(id::text) from visible where kind <> 'liquor_stock'), '[]'::jsonb),
   'stock', coalesce((select jsonb_agg(id::text) from visible where kind = 'liquor_stock' and stock_seen_at is null), '[]'::jsonb)
 ) from device d
$$;
