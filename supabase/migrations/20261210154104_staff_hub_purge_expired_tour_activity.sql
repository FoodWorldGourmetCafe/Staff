-- Tour Group deadlines are stored as Sydney midnight by hub_save_announcement.
create function public.hub_purge_expired_tours() returns integer
language plpgsql set search_path = '' as $$
declare
 expired_ids uuid[];
 removed integer;
begin
 -- A concurrent reschedule and cleanup serialize on the announcement row.
 select array_agg(id) into expired_ids
 from (
   select id from public.hub_announcements
   where kind = 'tour' and expires_at <= now()
   order by id for update
 ) due;

 if expired_ids is null then return 0; end if;

 -- Pending push jobs are removed by the notice foreign key cascade.
 delete from public.hub_notices where announcement_id = any(expired_ids);
 delete from public.hub_announcements where id = any(expired_ids);
 get diagnostics removed = row_count;
 return removed;
end $$;

revoke all on function public.hub_purge_expired_tours() from public, anon, authenticated, service_role;

-- Midnight in Sydney is 13:00 UTC during daylight saving and 14:00 UTC otherwise.
select cron.schedule('staff-hub-tour-midnight-cleanup', '0 13,14 * * *',
  'select public.hub_purge_expired_tours()');

-- Apply the same eligibility rule to existing records at deployment.
select public.hub_purge_expired_tours();
