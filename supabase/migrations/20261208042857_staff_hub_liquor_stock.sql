create schema staff_hub_inventory;
revoke all on schema staff_hub_inventory from public, anon, authenticated;

create table staff_hub_inventory.access_code (
 singleton boolean primary key default true check (singleton),
 digest bytea not null
);

alter table public.hub_notices drop constraint hub_notices_kind_check;
alter table public.hub_notices alter column week_start drop not null, alter column revision drop not null;
alter table public.hub_notices add column stock_seen_at timestamptz;
alter table public.hub_notices add constraint hub_notices_kind_check check (
 (kind in ('published', 'changed', 'pending') and week_start is not null and revision is not null)
 or (kind = 'liquor_stock' and week_start is null and revision is null)
);

create table staff_hub_inventory.reports (
 request_id uuid primary key,
 notice_id bigint unique,
 seen_at timestamptz
);

create table staff_hub_inventory.items (
 id smallint primary key,
 category text not null check (category in ('Beer', 'Red', 'White')),
 name text not null,
 notice_id bigint references staff_hub_inventory.reports(notice_id)
);

insert into staff_hub_inventory.items (id, category, name) values
 (1, 'Beer', 'Corona'),
 (2, 'Beer', 'VB'),
 (3, 'Beer', 'Heineken'),
 (4, 'Beer', 'Sapporo'),
 (5, 'Beer', 'Crown Lager'),
 (6, 'Beer', 'Tsingtao'),
 (7, 'Beer', 'Pure Blonde'),
 (8, 'Red', 'McGuigan Cabernet Merlot'),
 (9, 'Red', 'Wolf Blass Cabernet Sauvignon'),
 (10, 'Red', 'Penfolds Shiraz Cabernet'),
 (11, 'White', 'Gossips Moscato'),
 (12, 'White', 'Jamiesons Chardonnay'),
 (13, 'White', 'Jacob''s Creek Sauvignon Blanc'),
 (14, 'White', 'Yalumba Riesling'),
 (15, 'White', 'Brown Brothers Moscato');

create function staff_hub_inventory.check_employee_code(p_code text) returns void
language plpgsql set search_path = '' as $$
begin
 if public.staff_hub_is_admin() or p_code is null or length(p_code) <> 36 or not exists (
   select 1 from staff_hub_inventory.access_code
   where digest = sha256(convert_to(lower(btrim(p_code)), 'UTF8'))
 ) then
   raise exception 'A valid employee access code is required.' using errcode = '42501';
 end if;
end $$;

create function staff_hub_inventory.rotate_code() returns text
language plpgsql security definer set search_path = '' as $$
declare code text := gen_random_uuid()::text;
begin
 if not public.staff_hub_is_admin() then
   raise exception 'Manager access is required.' using errcode = '42501';
 end if;
 perform pg_advisory_xact_lock(646421, 1);
 insert into staff_hub_inventory.access_code (digest) values (sha256(convert_to(code, 'UTF8')))
 on conflict (singleton) do update set digest = excluded.digest;
 return code;
end $$;

create function staff_hub_inventory.stock(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare manager boolean := public.staff_hub_is_admin();
begin
 if not manager then perform staff_hub_inventory.check_employee_code(p_code); end if;
 return jsonb_build_object('manager', manager, 'items', coalesce((
   select jsonb_agg(jsonb_build_object('id', i.id, 'category', i.category, 'name', i.name,
     'notice', i.notice_id, 'seen', r.seen_at is not null) order by i.id)
   from staff_hub_inventory.items i
   left join staff_hub_inventory.reports r using (notice_id)
   where not manager or i.notice_id is not null
 ), '[]'::jsonb));
end $$;

create function staff_hub_inventory.report(p_code text, p_items smallint[], p_request uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare item_ids smallint[]; names text; new_notice bigint;
begin
 perform pg_advisory_xact_lock(646421, 1);
 perform staff_hub_inventory.check_employee_code(p_code);
 if p_request is null or coalesce(cardinality(p_items), 0) not between 1 and 100 then
   raise exception 'Select at least one item.' using errcode = '22023';
 end if;
 insert into staff_hub_inventory.reports (request_id) values (p_request) on conflict do nothing;
 if not found then return 0; end if;

 select array_agg(id), string_agg(name, ', ' order by id) into item_ids, names
 from staff_hub_inventory.items where notice_id is null and id = any(p_items);
 if item_ids is null then return 0; end if;

 insert into public.hub_notices (kind, message) values ('liquor_stock',
   case when cardinality(item_ids) = 1 then names || ' is out of stock.'
   else format('%s items out of stock%s%s', cardinality(item_ids), chr(10), names) end)
 returning id into new_notice;
 update staff_hub_inventory.reports set notice_id = new_notice where request_id = p_request;
 update staff_hub_inventory.items set notice_id = new_notice where id = any(item_ids);
 return cardinality(item_ids);
end $$;

create function staff_hub_inventory.restock(p_code text, p_expected jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare restored int;
begin
 perform pg_advisory_xact_lock(646421, 1);
 perform staff_hub_inventory.check_employee_code(p_code);
 if jsonb_typeof(p_expected) is distinct from 'object' or octet_length(p_expected::text) > 4096 then
   raise exception 'Invalid stock selection.' using errcode = '22023';
 end if;
 -- Compare the report IDs so a delayed confirmation cannot clear a newer shortage.
 update staff_hub_inventory.items set notice_id = null
 where notice_id is not null and p_expected -> (id::text) = to_jsonb(notice_id);
 get diagnostics restored = row_count;
 return restored;
end $$;

create function staff_hub_inventory.mark_seen(p_notices bigint[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
 if not public.staff_hub_is_admin() then
   raise exception 'Manager access is required.' using errcode = '42501';
 end if;
 if cardinality(p_notices) > 100 then raise exception 'Too many notices.' using errcode = '22023'; end if;
 update staff_hub_inventory.reports set seen_at = now()
 where seen_at is null and notice_id = any(p_notices);
 update public.hub_notices set stock_seen_at = now()
 where kind = 'liquor_stock' and stock_seen_at is null and id = any(p_notices);
end $$;

create function public.hub_liquor_rotate_code() returns text language sql set search_path = ''
as $$ select staff_hub_inventory.rotate_code() $$;
create function public.hub_liquor_stock(p_code text default null) returns jsonb language sql set search_path = ''
as $$ select staff_hub_inventory.stock(p_code) $$;
create function public.hub_liquor_report(p_code text, p_items smallint[], p_request uuid) returns int language sql set search_path = ''
as $$ select staff_hub_inventory.report(p_code, p_items, p_request) $$;
create function public.hub_liquor_restock(p_code text, p_expected jsonb) returns int language sql set search_path = ''
as $$ select staff_hub_inventory.restock(p_code, p_expected) $$;
create function public.hub_liquor_mark_seen(p_notices bigint[]) returns void language sql set search_path = ''
as $$ select staff_hub_inventory.mark_seen(p_notices) $$;

revoke all on all tables in schema staff_hub_inventory from public, anon, authenticated;
revoke all on all functions in schema staff_hub_inventory from public, anon, authenticated;
grant usage on schema staff_hub_inventory to anon, authenticated;
grant execute on function staff_hub_inventory.stock(text), staff_hub_inventory.report(text, smallint[], uuid),
 staff_hub_inventory.restock(text, jsonb) to anon, authenticated;
grant execute on function staff_hub_inventory.rotate_code(), staff_hub_inventory.mark_seen(bigint[]) to authenticated;
revoke all on function public.hub_liquor_stock(text), public.hub_liquor_report(text, smallint[], uuid),
 public.hub_liquor_restock(text, jsonb), public.hub_liquor_rotate_code(), public.hub_liquor_mark_seen(bigint[])
 from public, anon, authenticated;
grant execute on function public.hub_liquor_stock(text) to anon, authenticated;
grant execute on function public.hub_liquor_report(text, smallint[], uuid), public.hub_liquor_restock(text, jsonb) to anon, authenticated;
grant execute on function public.hub_liquor_rotate_code(), public.hub_liquor_mark_seen(bigint[]) to authenticated;
