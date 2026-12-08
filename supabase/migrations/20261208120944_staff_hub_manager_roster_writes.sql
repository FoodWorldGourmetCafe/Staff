create function public.staff_hub_guard_staff_availability()
returns trigger language plpgsql set search_path = '' as $$
declare
 prior jsonb := '{}'::jsonb;
 row_index int;
 col_index int;
 previous_code text;
 next_code text;
 field text;
 empty_value jsonb;
begin
 if public.staff_hub_is_admin() then
   if tg_op = 'DELETE' then return old; end if;
   return new;
 end if;

 if tg_op = 'DELETE' then
   raise exception 'Only a manager can delete a roster.' using errcode = '42501';
 elsif tg_op = 'INSERT' then
   if new.roster_edit_owner is not null or new.roster_edit_until is not null then
     raise exception 'Roster editing requires manager access.' using errcode = '42501';
   end if;
   -- Upserts of existing weeks are checked again as updates against the stored row.
   if exists (select 1 from public.staff_hub_weeks where week_start = new.week_start) then return new; end if;
 else
   prior := old.state;
   if old.week_start is distinct from new.week_start
      or old.roster_edit_owner is distinct from new.roster_edit_owner
      or old.roster_edit_until is distinct from new.roster_edit_until then
     raise exception 'Roster editing requires manager access.' using errcode = '42501';
   end if;
 end if;

 if nullif(prior->'published', 'null'::jsonb) is not null
    or nullif(new.state->'published', 'null'::jsonb) is not null then
   raise exception 'Only a manager can change a published roster.' using errcode = '42501';
 end if;

 foreach field in array array['requests','transfers','serviceRequests','cleaning'] loop
   empty_value := case when field = 'cleaning' then '{}'::jsonb else '[]'::jsonb end;
   if coalesce(prior->field, empty_value) is distinct from coalesce(new.state->field, empty_value) then
     raise exception 'Staff can only mark availability in a draft.' using errcode = '42501';
   end if;
 end loop;

 if (prior - array['cells','published','requests','transfers','serviceRequests','cleaning'])
    is distinct from (new.state - array['cells','published','requests','transfers','serviceRequests','cleaning']) then
   raise exception 'Staff can only mark availability in a draft.' using errcode = '42501';
 end if;

 for row_index in 0..greatest(jsonb_array_length(prior->'cells'), jsonb_array_length(new.state->'cells'), 0)-1 loop
   for col_index in 0..13 loop
     previous_code := coalesce(prior->'cells'->row_index->>col_index, '');
     next_code := coalesce(new.state->'cells'->row_index->>col_index, '');
     if previous_code is distinct from next_code and (
        col_index < 2 or previous_code not in ('','unavailable') or next_code not in ('','unavailable')
     ) then
       raise exception 'Only a manager can change assigned shifts.' using errcode = '42501';
     end if;
   end loop;
 end loop;
 return new;
end $$;

revoke all on function public.staff_hub_guard_staff_availability() from public, anon, authenticated;
create trigger staff_hub_staff_availability_guard before insert or update or delete on public.staff_hub_weeks
for each row execute function public.staff_hub_guard_staff_availability();

revoke execute on function public.staff_hub_submit_service_request(date,bigint,jsonb) from public, anon, authenticated;
revoke execute on function public.staff_hub_decide_service_request(date,bigint,text,text) from public, anon;
