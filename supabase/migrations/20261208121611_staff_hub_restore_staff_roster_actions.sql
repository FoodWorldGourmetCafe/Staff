-- Preserve the roster write guard and permit only the existing employee actions
-- on a published week. The original save RPC continues to validate revisions,
-- membership, request times and transfer eligibility before the row is written.
create function public.staff_hub_valid_employee_published_action(prior jsonb, proposed jsonb)
returns boolean language plpgsql set search_path = '' as $$
declare
 transfer jsonb;
 old_count int;
 from_row int;
 to_row int;
 col int;
 source text;
 target text;
 from_path text[];
 to_path text[];
 expected_cells jsonb;
 expected_publication jsonb;
begin
 if jsonb_typeof(proposed->'published') is distinct from 'object' then return false; end if;

 -- Staff may add or revise a pending hours request. No cell, approval or other
 -- roster metadata may be changed by that operation.
 if (proposed - 'requests') = (prior - 'requests') then
   return proposed->'requests' is distinct from prior->'requests'
     and not exists (
       select 1 from jsonb_array_elements(proposed->'requests') new_request
       where new_request not in (select value from jsonb_array_elements(prior->'requests'))
         and (new_request->>'status' is distinct from 'pending'
              or coalesce(new_request->>'kind','overtime') not in ('overtime','early_leave','late_start'))
     )
     and not exists (
       select 1 from jsonb_array_elements(prior->'requests') old_request
       where old_request->>'status' = 'approved'
         and old_request not in (select value from jsonb_array_elements(proposed->'requests'))
     );
 end if;

 -- A staff transfer may change only the two affected cells and append one
 -- eligible record to the unchanged transfer history.
 if (prior - array['cells','published','transfers']) is distinct from
    (proposed - array['cells','published','transfers']) then return false; end if;
 old_count := jsonb_array_length(prior->'transfers');
 if jsonb_array_length(proposed->'transfers') is distinct from old_count + 1 then return false; end if;
 for i in 0..old_count-1 loop
   if prior->'transfers'->i is distinct from proposed->'transfers'->i then return false; end if;
 end loop;
 transfer := proposed->'transfers'->old_count;
 from_row := (transfer->>'from')::int;
 to_row := (transfer->>'to')::int;
 col := (transfer->>'col')::int;
 source := transfer->>'source';
 target := transfer->>'target';
 if transfer->>'status' is distinct from 'approved' or from_row is null or to_row is null or col is null
    or from_row < 0 or to_row < 0 or from_row = to_row or col not between 2 and 13
    or source is null or source in ('','unavailable') or target is null
    or (target = 'unavailable' and transfer->'availabilityConfirmed' is distinct from 'true'::jsonb) then
   return false;
 end if;
 from_path := array[from_row::text,col::text];
 to_path := array[to_row::text,col::text];
 if source is distinct from (prior->'cells') #>> from_path
    or source is distinct from (prior#>'{published,cells}') #>> from_path
    or target is distinct from (prior->'cells') #>> to_path
    or target is distinct from (prior#>'{published,cells}') #>> to_path then return false; end if;

 expected_cells := jsonb_set(jsonb_set(prior->'cells',from_path,to_jsonb(target)),to_path,to_jsonb(source));
 expected_publication := jsonb_set(jsonb_set(prior->'published',array['cells']||from_path,to_jsonb(target)),
                                   array['cells']||to_path,to_jsonb(source));
 return proposed->'cells' = expected_cells
   and ((proposed->'published') - 'at'::text) = (expected_publication - 'at'::text)
   and jsonb_typeof(proposed#>'{published,at}') = 'string';
end $$;

revoke all on function public.staff_hub_valid_employee_published_action(jsonb,jsonb) from public, anon, authenticated;

create or replace function public.staff_hub_guard_staff_availability()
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

 if tg_op = 'UPDATE' and nullif(prior->'published', 'null'::jsonb) is not null
    and public.staff_hub_valid_employee_published_action(prior, new.state) then
   return new;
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

