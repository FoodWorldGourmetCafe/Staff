-- Restore the previous withdrawal and Bathroom request flow. Staff may append
-- a pending request. Existing revisions, publication, approval and roster guards apply.
create schema staff_hub_roster_requests;
revoke all on schema staff_hub_roster_requests from public, anon, authenticated;

create function staff_hub_roster_requests.is_pending_request_append(prior jsonb, proposed jsonb)
returns boolean language plpgsql set search_path = '' as $$
declare
 old_requests jsonb := coalesce(prior->'serviceRequests', '[]'::jsonb);
 new_requests jsonb := proposed->'serviceRequests';
 previous_count int;
 request jsonb;
begin
 if (prior - 'serviceRequests'::text) is distinct from (proposed - 'serviceRequests'::text)
    or jsonb_typeof(old_requests) is distinct from 'array'
    or jsonb_typeof(new_requests) is distinct from 'array' then return false; end if;
 previous_count := jsonb_array_length(old_requests);
 if jsonb_array_length(new_requests) <> previous_count + 1 then return false; end if;
 for i in 0..previous_count-1 loop
   if old_requests->i is distinct from new_requests->i then return false; end if;
 end loop;
 request := new_requests->previous_count;
 return request->>'status' = 'pending' and (
   request->>'kind' = 'cleaning'
   or (request->>'kind' = 'withdraw' and nullif(prior->'published', 'null'::jsonb) is null)
 );
end $$;

revoke all on function staff_hub_roster_requests.is_pending_request_append(jsonb,jsonb) from public, anon, authenticated;

-- Keep the existing validated submission function in an unexposed schema.
-- The public entry point exposes only the same request-specific operation.
alter function public.staff_hub_submit_service_request(date,bigint,jsonb) set schema staff_hub_roster_requests;
grant usage on schema staff_hub_roster_requests to anon, authenticated;
grant execute on function staff_hub_roster_requests.staff_hub_submit_service_request(date,bigint,jsonb) to anon, authenticated;

create function public.staff_hub_submit_service_request(p_week date,p_revision bigint,p_request jsonb)
returns jsonb language sql set search_path = '' as $$
 select staff_hub_roster_requests.staff_hub_submit_service_request(p_week,p_revision,p_request)
$$;
revoke all on function public.staff_hub_submit_service_request(date,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.staff_hub_submit_service_request(date,bigint,jsonb) to anon, authenticated;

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

 if tg_op = 'UPDATE' and staff_hub_roster_requests.is_pending_request_append(prior, new.state) then
   return new;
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

