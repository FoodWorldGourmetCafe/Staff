-- Staff Hub's employee view uses the existing unauthenticated staff role.
-- Keep the original RPC signatures for clients with cached pages.
create or replace function staff_hub_inventory.check_employee_code(p_code text) returns void
language plpgsql set search_path = '' as $$
begin
 if public.staff_hub_is_admin() then
   raise exception 'Use the employee view to update stock.' using errcode = '42501';
 end if;
end $$;

create or replace function staff_hub_inventory.stock(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare manager boolean := public.staff_hub_is_admin();
begin
 return jsonb_build_object('manager', manager, 'items', coalesce((
   select jsonb_agg(jsonb_build_object('id', i.id, 'category', i.category, 'name', i.name,
     'notice', i.notice_id, 'seen', r.seen_at is not null) order by i.id)
   from staff_hub_inventory.items i
   left join staff_hub_inventory.reports r using (notice_id)
   where not manager or i.notice_id is not null
 ), '[]'::jsonb));
end $$;

revoke execute on function public.hub_liquor_rotate_code(), staff_hub_inventory.rotate_code()
 from public, anon, authenticated;
