begin;
do $$
declare
 wk date := date '2098-02-03';
 manager text := '00000000-0000-0000-0000-000000000001';
 cells jsonb;
 draft jsonb;
 published jsonb;
 rejected boolean;
begin
 select jsonb_agg(to_jsonb(array_fill(''::text,array[14])) order by slot) into cells from public.staff_hub_directory;
 draft := jsonb_build_object('cells', cells, 'published', null, 'requests', '[]'::jsonb, 'transfers', '[]'::jsonb, 'cleaning', '{}'::jsonb);
 perform set_config('request.jwt.claim.sub', '', true);
 assert extract(isodow from wk) = 1;
 assert not has_function_privilege('anon', 'public.staff_hub_submit_service_request(date,bigint,jsonb)', 'execute');
 assert not has_function_privilege('authenticated', 'public.staff_hub_submit_service_request(date,bigint,jsonb)', 'execute');
 assert not has_function_privilege('anon', 'public.staff_hub_decide_service_request(date,bigint,text,text)', 'execute');

 draft := jsonb_set(draft, '{cells,0,2}', '"unavailable"');
 perform public.staff_hub_save_week(wk, 0, draft);
 assert (public.staff_hub_get_week_v2(wk)#>>'{state,cells,0,2}') = 'unavailable';
 draft := jsonb_set(draft, '{cells,0,2}', '""');
 perform public.staff_hub_save_week_v2(wk, 1, draft);
 assert (public.staff_hub_get_week_v2(wk)#>>'{state,cells,0,2}') = '';

 rejected := false;
 begin
  perform public.staff_hub_save_week_v2(wk, 2, jsonb_set(draft, '{cells,0,2}', '"103"'));
 exception when others then rejected := true;
 end;
 assert rejected, 'Employees cannot assign a shift in the draft';

 perform set_config('request.jwt.claim.sub', manager, true);
 draft := jsonb_set(draft, '{cells,0,2}', '"103"');
 perform public.staff_hub_save_week_v2(wk, 2, draft);
 published := jsonb_set(draft, '{published}', jsonb_build_object('cells', draft->'cells', 'at', now()));
 perform public.staff_hub_save_week_v2(wk, 3, published);

 perform set_config('request.jwt.claim.sub', '', true);
 rejected := false;
 begin
  perform public.staff_hub_save_week_v2(wk, 4, jsonb_set(published, '{cells,1,3}', '"unavailable"'));
 exception when others then rejected := true;
 end;
 assert rejected, 'Availability closes on publication';
 rejected := false;
 begin
  perform public.staff_hub_save_week(wk, 4, published);
 exception when insufficient_privilege then rejected := true;
 end;
 assert rejected, 'Published rosters are read-only for staff, including older clients';

 perform set_config('request.jwt.claim.sub', manager, true);
 perform public.staff_hub_unlock_roster(wk, 4);
 published := jsonb_set(jsonb_set(published, '{cells,0,2}', '"113"'), '{published,cells,0,2}', '"113"');
 perform public.staff_hub_save_and_lock_roster(wk, 4, published);
 assert (public.staff_hub_get_week_v2(wk)#>>'{state,published,cells,0,2}') = '113';
end $$;
rollback;
