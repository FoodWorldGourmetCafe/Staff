-- Extend daily cleanup with a three-day window for manager notices and Staff Hub job history.
do $migration$
declare
 retention_job_id bigint;
 existing_command text;
begin
 select jobid, command into strict retention_job_id, existing_command
 from cron.job
 where jobname = 'staff-hub-notice-retention';

 perform cron.alter_job(
   job_id := retention_job_id,
   command := rtrim(existing_command, E'; \n\r\t') || $cleanup$;
 delete from public.hub_notices
 where created_at < now() - interval '3 days'
 and kind in ('changed', 'pending', 'liquor_stock');

 delete from cron.job_run_details
 where end_time < now() - interval '3 days'
 and jobid in (
   select jobid from cron.job
   where jobname in ('staff-hub-push-dispatch', 'staff-hub-notice-retention')
 );
$cleanup$
 );
end;
$migration$;
