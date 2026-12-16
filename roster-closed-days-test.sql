begin;
do $$
declare
 wk date := date '2098-02-03';
 manager text := '00000000-0000-0000-0000-000000000001';
 cells jsonb;
 s jsonb;
 change jsonb;
 snapshot jsonb;
begin
 select jsonb_agg(to_jsonb(array_fill(''::text,array[14])) order by slot) into cells from public.staff_hub_directory;
 cells:=jsonb_set(jsonb_set(jsonb_set(cells,'{0,2}','"103"'),'{0,3}','"59"'),'{0,5}','"58"');
 s:=jsonb_build_object('cells',cells,'published',null,'requests','[]'::jsonb,'transfers','[]'::jsonb,
                       'cleaning',jsonb_build_object((wk+1)::text,jsonb_build_array(0)));
 perform set_config('request.jwt.claim.sub',manager,true);
 perform public.staff_hub_save_week_v2(wk,0,s);
 perform set_config('request.jwt.claim.sub','',true);
 begin
  perform public.staff_hub_save_week_v2(wk,1,s||'{"closedDays":{"1":true}}');
  raise exception 'Staff closed a day';
 exception when others then
  if sqlerrm not like '%administrator%' and sqlstate<>'42501' then raise; end if;
 end;
 perform set_config('request.jwt.claim.sub',manager,true);
 begin
  perform public.staff_hub_save_week_v2(wk,1,s||'{"closedDays":{"0":true}}');
  raise exception 'Monday was editable';
 exception when others then if sqlerrm<>'Invalid closed days' then raise; end if; end;
 s:=s||'{"closedDays":{"1":true,"6":true}}';
 perform public.staff_hub_save_week_v2(wk,1,s);
 perform set_config('request.jwt.claim.sub','',true);
 begin
  perform public.staff_hub_save_week_v2(wk,2,s-'closedDays'::text);
  raise exception 'Staff reopened a day';
 exception when others then
  if sqlerrm not like '%administrator%' and sqlstate<>'42501' then raise; end if;
 end;
 begin
  perform public.staff_hub_save_week_v2(wk,2,jsonb_set(s,'{cells,1,2}','"unavailable"'));
  raise exception 'Staff marked closed availability';
 exception when insufficient_privilege then assert sqlerrm like '%closed%'; end;
 begin
  perform public.staff_hub_submit_service_request(wk,2,'{"kind":"withdraw","row":0,"col":3,"planned":"59"}');
  raise exception 'Closed shift withdrawal accepted';
 exception when insufficient_privilege then assert sqlerrm like '%closed%'; end;
 begin
  perform public.staff_hub_submit_service_request(wk,2,jsonb_build_object('kind','cleaning','day',(wk+1)::text,'planned',jsonb_build_array(0),'actual',jsonb_build_array(1)));
  raise exception 'Closed Bathroom change accepted';
 exception when insufficient_privilege then assert sqlerrm like '%closed%'; end;
 s:=jsonb_set(s,'{cells,1,4}','"unavailable"');
 perform public.staff_hub_save_week_v2(wk,2,s);
 perform set_config('request.jwt.claim.sub',manager,true);
 s:=jsonb_set(s,'{published}',jsonb_build_object('cells',s->'cells','at','2098-02-03','closedDays',s->'closedDays'));
 perform public.staff_hub_save_week_v2(wk,3,s);
 assert public.staff_hub_get_week_v2(wk)->'state'=s;
 snapshot:=public.staff_hub_shift_snapshot(wk);
 assert snapshot#>>'{current,published,cells,0,2}'='' and snapshot#>>'{current,published,cells,0,3}'='';
 assert snapshot#>>'{current,published,cells,0,5}'='58' and snapshot#>'{current,published,closedDays}'=s->'closedDays';
 assert public.staff_hub_shift_snapshot(wk-7)->'upcoming'=snapshot->'current';
 begin
  perform public.staff_hub_save_week_v2(wk,4,s||'{"closedDays":{}}');
  raise exception 'Locked week was editable';
 exception when others then if sqlerrm not like 'Roster locked%' then raise; end if; end;
 perform set_config('request.jwt.claim.sub','',true);
 begin
  change:=jsonb_set(s,'{requests}','[{"row":0,"col":3,"kind":"overtime","planned":"59","actual":"custom:17:00-21:30","status":"pending"}]');
  perform public.staff_hub_save_week_v2(wk,4,change);
  raise exception 'Hours request accepted for closed day';
 exception when insufficient_privilege then assert sqlerrm like '%closed%'; end;
 begin
  cells:=jsonb_set(jsonb_set(s->'cells','{0,3}','""'),'{1,3}','"59"');
  change:=jsonb_set(jsonb_set(s,'{cells}',cells),'{published,cells}',cells)
       ||'{"transfers":[{"from":0,"to":1,"col":3,"source":"59","target":"","status":"approved"}]}';
  perform public.staff_hub_save_week_v2(wk,4,change);
  raise exception 'Closed-day transfer accepted';
 exception when insufficient_privilege then assert sqlerrm like '%closed%'; end;
 perform set_config('request.jwt.claim.sub',manager,true);
 perform public.staff_hub_unlock_roster(wk,4);
 begin
  perform public.staff_hub_save_week_v2(wk,4,s-'closedDays'::text);
  raise exception 'Older client erased closures';
 exception when others then if sqlerrm not like 'Reload Staff Hub%' then raise; end if; end;
 s:=s||'{"closedDays":{}}';
 perform public.staff_hub_save_week_v2(wk,4,s);
 assert public.staff_hub_shift_snapshot(wk)=snapshot, 'Draft changes visible too early';
 s:=jsonb_set(s,'{published,closedDays}','{}');
 perform public.staff_hub_save_and_lock_roster(wk,5,s);
 assert public.staff_hub_shift_snapshot(wk)#>>'{current,published,cells,0,3}'='59';
 assert public.staff_hub_get_week_v2(wk)->'state'=s;
end $$;
rollback;
