-- Monday is always closed. The optional map on each weekly version uses
-- Tuesday=1 through Sunday=6. Keep the original shifts and duties for reopening.
create or replace function public.staff_hub_guard_closed_days()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
 prior jsonb := case when tg_op='UPDATE' then old.state else '{}'::jsonb end;
 draft jsonb := coalesce(new.state->'closedDays','{}'::jsonb);
 published jsonb := coalesce(new.state#>'{published,closedDays}','{}'::jsonb);
 days jsonb;
 is_manager boolean;
 was_published boolean := jsonb_typeof(prior->'published')='object';
 is_published boolean := jsonb_typeof(new.state->'published')='object';
 changed_publication boolean := published is distinct from coalesce(prior#>'{published,closedDays}','{}'::jsonb);
 d int;
 field text;
begin
 if prior is not distinct from new.state then return new; end if;
 if draft='{}' and published='{}' and not changed_publication
    and coalesce(prior->'closedDays','{}')='{}' then return new; end if;

 foreach days in array array[draft,published] loop
   if jsonb_typeof(days) is distinct from 'object' or exists(
      select from jsonb_each(days) where key !~ '^[1-6]$' or value <> 'true'::jsonb
   ) then raise exception 'Invalid closed days'; end if;
 end loop;
 is_manager := coalesce(public.staff_hub_is_admin(),false);
 if changed_publication or draft is distinct from coalesce(prior->'closedDays','{}') then
   if not is_manager then
     raise exception 'Only an administrator can close or reopen a day.' using errcode='42501';
   end if;
   if was_published and (old.roster_edit_owner is distinct from auth.uid()
      or old.roster_edit_until is null or old.roster_edit_until<=clock_timestamp()) then
     raise exception 'Roster locked. Unlock Editing first';
   end if;
   -- Older apps drop unknown fields. Reopening explicitly writes an empty map.
   if (prior ? 'closedDays' and not new.state ? 'closedDays')
      or (prior->'published' ? 'closedDays' and not new.state->'published' ? 'closedDays') then
     raise exception 'Reload Staff Hub before editing closed days.';
   end if;
 end if;
 if is_published and (changed_publication or not coalesce(was_published,false))
    and published is distinct from draft then
   raise exception 'Publish the current closed days with the roster.';
 end if;

 -- Keep the published version effective for staff while an admin edits a draft.
 -- Existing save and service RPCs still check revisions, membership and roles.
 days := case when is_published then published else draft end;
 if not is_manager and days <> '{}' then
   for d in select key::int from jsonb_each(days) loop
     if exists (
       select from generate_series(0,jsonb_array_length(new.state->'cells')-1) r
       cross join generate_series(d*2,d*2+1) c
       where new.state->'cells'->r->c is distinct from prior->'cells'->r->c
          or new.state#>'{published,cells}'->r->c is distinct from prior#>'{published,cells}'->r->c
     ) then raise exception 'The cafe is closed on this day.' using errcode='42501'; end if;
   end loop;
 end if;
 -- Pending requests may be declined. No new requests, approvals or swaps on
 -- closed dates, including requests submitted by a stale client.
 foreach field in array array['requests','serviceRequests','transfers'] loop
   if new.state->field is not distinct from prior->field then continue; end if;
   if exists (
     select from (
       select value as item from jsonb_array_elements(new.state->field)
       except all
       select value from jsonb_array_elements(prior->field)
     ) diff
     where item->>'status' is distinct from 'rejected' and
       days ? (case when item->>'kind'='cleaning' then (item->>'day')::date-new.week_start
                    else (item->>'col')::int/2 end)::text
   ) then raise exception 'The cafe is closed on this day.' using errcode='42501'; end if;
 end loop;
 return new;
end $$;
revoke all on function public.staff_hub_guard_closed_days() from public,anon,authenticated;

-- AFTER sees the actual operation for INSERT ... ON CONFLICT DO UPDATE.
create or replace trigger staff_hub_closed_days_guard
after insert or update of state on public.staff_hub_weeks
for each row execute function public.staff_hub_guard_closed_days();

-- Current Shift and Coming Shift use a compact two-week read. Return only
-- published closure flags and mask the two slots in older clients as well.
create or replace function public.staff_hub_shift_snapshot(p_week date)
returns jsonb language sql stable security invoker set search_path = '' as $$
 with shifts as materialized (
   select offset_days, public.staff_hub_get_week_v2(p_week + offset_days)->'state' as state
   from (values (0), (7)) as weeks(offset_days)
 ), versions as (
   select offset_days, state->'cleaning' as cleaning, state#>'{published,cells}' as cells,
          coalesce(state#>'{published,closedDays}','{}'::jsonb) as closed
   from shifts
 )
 select jsonb_build_object('directory',public.staff_hub_list_staff_v3()) ||
   jsonb_object_agg(
     case offset_days when 0 then 'current' else 'upcoming' end,
     case when jsonb_typeof(cells)='array' then
       jsonb_build_object('published', jsonb_build_object(
         'closedDays',closed,
         'cells',case when closed='{}' then cells else (
           select coalesce(jsonb_agg((
             select jsonb_agg(case when closed ? (c/2)::text then '""'::jsonb else row_cells->c end order by c)
             from generate_series(0,13) c
           ) order by r),'[]'::jsonb)
           from jsonb_array_elements(cells) with ordinality as staff(row_cells,r)
         ) end
       ), 'cleaning',cleaning)
     end
   )
 from versions;
$$;
revoke all on function public.staff_hub_shift_snapshot(date) from public;
grant execute on function public.staff_hub_shift_snapshot(date) to anon,authenticated;
