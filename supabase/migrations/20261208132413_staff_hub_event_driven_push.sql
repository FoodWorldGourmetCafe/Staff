-- Dispatch after new deliveries commit; retain a slower sweep for queued retries.
create schema staff_hub_push;
revoke all on schema staff_hub_push from public, anon, authenticated;

create function staff_hub_push.request_dispatch() returns void
language plpgsql set search_path = '' as $$
begin
 perform net.http_post(
   url := 'https://grfmzhqcracqfcgcwfgk.supabase.co/functions/v1/hub-notifications',
   headers := jsonb_build_object('Content-Type','application/json','x-hub-dispatch',config.dispatch_key::text),
   body := '{}'::jsonb,
   timeout_milliseconds := 30000
 )
 from public.hub_push_config config
 where config.id and exists (
   select 1 from public.hub_push_queue where available_at <= now() and attempts < 8
 );
end $$;

create function staff_hub_push.kick_after_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if exists (select 1 from queued_deliveries where available_at <= now() and attempts < 8) then
   begin
     perform staff_hub_push.request_dispatch();
   exception when others then
     -- Leave the delivery queued when pg_net cannot register the HTTP request.
     raise log 'Staff Hub push could not start (%); queued delivery will be retried.', sqlstate;
   end;
 end if;
 return null;
end $$;

revoke all on all functions in schema staff_hub_push from public, anon, authenticated;

create trigger hub_push_dispatch_after_enqueue
after insert on public.hub_push_queue
referencing new table as queued_deliveries
for each statement execute function staff_hub_push.kick_after_enqueue();

do $migration$
declare dispatch_job bigint;
begin
 select jobid into strict dispatch_job from cron.job where jobname = 'staff-hub-push-dispatch';
 perform cron.alter_job(
   job_id := dispatch_job,
   schedule := '*/10 * * * *',
   command := 'select staff_hub_push.request_dispatch();'
 );
end;
$migration$;
