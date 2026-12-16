import fs from 'node:fs';import assert from 'node:assert/strict';import {Window} from 'happy-dom';
const tick=()=>new Promise(r=>setTimeout(r,30));
for(const file of ['index.html']){
 const html=fs.readFileSync(file,'utf8'),roster=JSON.parse(html.match(/id="embeddedRoster">([\s\S]*?)<\/script>/)[1]);
 const window=new Window({url:'https://example.test',settings:{disableJavaScriptEvaluation:true,disableCSSFileLoading:true,disableJavaScriptFileLoading:true}});
 window.document.write(roster);window.ResizeObserver=class{observe(){}};let pollRoster;
 window.setInterval=(fn,ms)=>{if(ms===15000)pollRoster=fn;return 0;};window.clearInterval=()=>{};
 const directory=[{slot:0,name:'Alice',active:true},{slot:1,name:'Bob',active:true},{slot:2,name:'Former',active:false}];let state={cells:directory.map(()=>Array(14).fill('')),published:null,requests:[],transfers:[],cleaning:{}};state.cells[0][3]='59';let revision=1,session=null,callback,submitted,approved,membershipWeek,failRosterSave=false,releaseRosterSave;
 const clone=x=>JSON.parse(JSON.stringify(x));
 const auth={getSession:async()=>({data:{session}}),onAuthStateChange:cb=>{callback=cb;return{};}};
 const calls=[],serviceWrites=[];
 let holdService,failServiceId,loseReceiptId,failWeekRead=false;
 let legacyServer=false,releaseSnapshot,omitHoursReceipt=false;
 const client={auth,from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:session?{user_id:session.user.id}:null})})})}),rpc:async(name,args)=>{
  calls.push(name);
  if(name==='staff_hub_roster_snapshot'){
   if(legacyServer)return {error:{code:'PGRST202'}};
   const snapshot=clone({directory,week:{state,revision},lock:{version:1,can_edit:false}});
   if(releaseSnapshot)await new Promise(resolve=>releaseSnapshot=resolve);
   return {data:snapshot};
  }
  if(name==='staff_hub_add_staff_v3'){directory.push({slot:directory.length,name:args.p_name,active:true,starts_week:membershipWeek});return {};}
  if(name==='staff_hub_remove_staff_v3'){const end=new Date(membershipWeek+'T12:00:00Z');end.setUTCDate(end.getUTCDate()+7);Object.assign(directory[args.p_slot],{active:false,ends_week:end.toISOString().slice(0,10)});return {};}
  if(name==='staff_hub_rename_staff'){directory[args.p_slot].name=args.p_name;return {}; }
  if(name==='staff_hub_list_staff_v3')return {data:directory};
  if(name.startsWith('staff_hub_get_week')&&failWeekRead)return {error:{message:'Test read interrupted'}};
  if(name.startsWith('staff_hub_get_week'))return {data:{state:clone(state),revision}};
  if(name==='staff_hub_roster_lock_status')return {data:{version:1,can_edit:false}};
  if(name==='staff_hub_unlock_roster')return {data:{until:new Date(Date.now()+60000).toISOString()}};
  if(name==='staff_hub_save_and_lock_roster'){
   assert.equal(args.p_revision,revision);
   state=clone(args.p_state);revision++;return {data:{state:clone(state),revision}};
  }
  if(name.startsWith('staff_hub_save_week')){
   if(failRosterSave)return {error:{message:'Temporary network failure'}};
   if(releaseRosterSave)await new Promise(resolve=>releaseRosterSave=resolve);
   if(args.p_revision!==revision)return {error:{message:'Conflict: another device changed this week.'}};
   state=clone(args.p_state);revision++;
   return {data:omitHoursReceipt?{}:{revision}};
  }
  if(name==='staff_hub_submit_service_request'){submitted=clone(args);state.serviceRequests||=[];state.serviceRequests.push({...args.p_request,id:'request-'+state.serviceRequests.length,status:'pending',submittedAt:'2026-12-13T20:45:00+11:00'});return {data:{revision:++revision}};}
  if(name==='staff_hub_decide_service_request'){
   approved=clone(args);serviceWrites.push(args.p_id);
   if(holdService)await new Promise(resolve=>holdService=resolve);
   if(args.p_id===failServiceId)return {error:{message:'Test network failure'}};
   const q=state.serviceRequests.find(q=>q.id===args.p_id);
   if(q.status!=='pending'||args.p_revision!==revision)return {error:{message:'Request changed'}};
   q.status=args.p_status;
   if(q.status==='approved'){
    if(q.kind==='withdraw')state.cells[q.row][q.col]='unavailable';
    else if(q.kind==='leave'){state.cells[q.row][q.col]='';state.published.cells[q.row][q.col]='';}
    else state.cleaning[q.day]=q.actual;
   }
   revision++;
   if(q.id===loseReceiptId){failWeekRead=true;throw Error('Response lost');}
   return {data:{revision}};
  }
  throw Error('Unexpected RPC: '+name);
 }};window.supabase={createClient:()=>client};
 for(const match of roster.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){if(/\bsrc=|application\/json/.test(match[1]))continue;window.eval(match[2]+(match[2].includes('function loadWeekFromSupabase')?';window.flushTestRoster=flushRoster;window.testWeek=()=>dateKey(week);window.testSetWeek=async key=>{week=new Date(key+"T12:00:00");await loadWeekFromSupabase();render();};window.testExport=()=>exportRows({cells:cleanCells(record().cells)});window.testLoad=loadWeekFromSupabase;window.simulateLease=()=>{editingWeek=dateKey(week);editingUntil=Date.now()+60000;};window.hasLease=()=>editingWeek!==null;window.testTotal=()=>total(record().published.cells[0].map((code,c)=>adjustedShift(record(),0,c,code)));':''));}
 await tick();await tick();
 const $=id=>window.document.getElementById(id);
 assert.equal($('staff-mode').getAttribute('aria-pressed'),'true');
 assert.equal($('transfer-history'),null);
 calls.length=0;
 for(let i=0;i<4;i++){pollRoster();await tick();}
 assert.deepEqual(calls,Array(4).fill('staff_hub_roster_snapshot'));
 window.simulateLease();
 revision++;
 await window.testLoad(true);
 assert.equal(window.hasLease(),false,'A newer revision must apply its revoked lock immediately');
 directory[0].name='Remote edit';
 await window.testLoad(true);
 assert.ok($('table-body').textContent.includes('Remote edit'));
 releaseSnapshot=true;
 const olderLoad=window.testLoad(true);
 directory[0].name='Alice';
 await window.testLoad();
 releaseSnapshot();
 await olderLoad;
 assert.ok(!$('table-body').textContent.includes('Remote edit'));
 releaseSnapshot=null;
 legacyServer=true;
 await window.testLoad(true);
 calls.length=0;
 await window.testLoad(true);
 assert.deepEqual(calls,['staff_hub_list_staff_v3','staff_hub_get_week_v2','staff_hub_roster_lock_status']);
 console.log('Roster polling: 4 requests per minute, legacy fallback: 12');
 window.document.querySelector('[data-row="0"][data-col="3"]').click();assert.equal($('service-request').open,true);assert.equal(state.cells[0][3],'59');
 await $('service-form').onsubmit({preventDefault(){}});assert.equal(submitted.p_request.kind,'withdraw');assert.equal(state.cells[0][3],'59');assert.equal($('service-request').open,false);
 window.document.querySelector('[data-row="0"][data-col="3"]').click();
 assert.equal($('service-status').textContent,'Awaiting Approval');assert.equal($('service-submit').disabled,true);
 await $('service-form').onsubmit({preventDefault(){}});assert.equal(state.serviceRequests.length,1);
 $('service-request').close();await tick();
 session={user:{id:'owner'}};callback('SIGNED_IN',session);await tick();await tick();assert.equal($('admin-mode').getAttribute('aria-pressed'),'true');assert.equal($('approvals-open').textContent,'Pending · 1');
 assert.equal($('staff-management-menu').hidden,false);assert.equal($('roster-more'),null);
 const staffToggle=$('staff-management-toggle'),staffActions=$('staff-action-panel');
 staffToggle.click();assert.equal(staffToggle.getAttribute('aria-expanded'),'true');assert.equal(staffActions.hasAttribute('inert'),false);
 $('table-head').click();assert.equal(staffToggle.getAttribute('aria-expanded'),'false');assert.equal(staffActions.hasAttribute('inert'),true);
 assert.ok($('manual-mode').closest('.mode-toolbar'));
 // Drive the actual drag handlers. Only geometry is simulated in happy-dom.
 const doc=window.document;
 const slot=(row,col=9)=>doc.querySelector('.cell[data-row="'+row+'"][data-col="'+col+'"]');
 // Day closures are versioned with the roster. The hidden assignments are recoverable.
 {
  const saved=clone(state),toggle=day=>doc.querySelector('[data-day-toggle="'+day+'"]');
  const tue=new Date(window.testWeek()+'T12:00:00Z');tue.setUTCDate(tue.getUTCDate()+1);
  const key=tue.toISOString().slice(0,10);
  state.cells[0][2]='103';state.cells[1][2]='unavailable';state.cleaning[key]=[0];
  revision++;await window.testLoad();
  const original=clone(state);
  assert.equal(toggle(0),null);
  for(const width of [390, 1280]){
   window.happyDOM.setViewport({width,height:844});
   assert.equal(window.innerWidth,width);
   assert.equal(window.getComputedStyle(toggle(1)).display,'block');
   assert.equal(window.getComputedStyle(toggle(1)).minHeight,'44px');
  }
  assert.equal(doc.querySelectorAll('[data-day-toggle]').length,6);
  assert.equal($('grand-total').textContent,'9.00 hrs');
  toggle(1).click();assert.match($('confirm-title').textContent,/Close Tuesday/);
  $('confirm').querySelector('[data-close]').click();
  assert.ok(slot(0,3));assert.equal($('grand-total').textContent,'9.00 hrs');
  toggle(1).click();$('confirm-action').click();
  assert.equal(slot(0,2),null);assert.equal(slot(0,3),null);assert.ok(slot(0,4));
  assert.equal($('grand-total').textContent,'0.00 hrs');assert.equal($('shift-count').textContent,'0 shifts');
  assert.equal($('table-body').querySelectorAll('tr:last-child .closed').length,2);
  assert.match(toggle(1).textContent,/Reopen/);
  await window.flushTestRoster();assert.deepEqual(state.closedDays,{'1':true});
  assert.deepEqual(state.cells,original.cells);assert.deepEqual(state.cleaning,original.cleaning);
  await window.testLoad();assert.equal(slot(1,2),null);
  $('staff-mode').click();
  assert.equal(toggle(1),null);assert.equal(slot(0,3),null);
  assert.equal(doc.querySelector('[data-cleaning-request="1"]'),null);
  assert.ok(doc.querySelector('[data-cleaning-request="2"]'));
  assert.equal($('table-head').querySelectorAll('.closed-label').length,2);
  assert.equal(window.getComputedStyle($('table-head').querySelector('.closed-label')).display,'block');
  await $('admin-mode').onclick();
  $('publish').click();$('confirm-action').click();await tick();await tick();
  if($('confirm').open)$('confirm').close();
  assert.deepEqual(state.published.closedDays,{'1':true});assert.equal(toggle(1),null);
  await $('unlock-editing').onclick();toggle(1).click();$('confirm-action').click();
  await window.flushTestRoster();
  assert.deepEqual(state.closedDays,{});assert.deepEqual(state.published.closedDays,{'1':true});
  assert.equal($('grand-total').textContent,'9.00 hrs');assert.ok(slot(1,2).classList.contains('unavailable'));
  assert.ok($('table-body').querySelector('tr:last-child').textContent.includes('Alice'));
  $('staff-mode').click();assert.equal(slot(0,3),null);
  await $('admin-mode').onclick();await $('unlock-editing').onclick();await $('save-lock').onclick();
  assert.deepEqual(state.published.closedDays,{});assert.equal(toggle(1),null);
  $('staff-mode').click();assert.ok(slot(0,3));assert.equal($('grand-total').textContent,'9.00 hrs');
  await $('admin-mode').onclick();
  state=saved;revision++;await window.testLoad();
  console.log('Admin close/reopen, cancellation, lock, draft/published visibility, shifts, hours and Bathroom passed');
 }
 let hit;
 doc.elementFromPoint=()=>hit;
 function pointer(type,target,y){
  target.dispatchEvent(new window.PointerEvent(type,{pointerId:9,pointerType:'mouse',isPrimary:true,bubbles:true,
   button:0,buttons:type==='pointerup'?0:1,clientX:115,clientY:y}));
 }
 function touch(type,target,y){
  const e=new window.Event(type,{bubbles:true,cancelable:true});
  const points=[{identifier:4,clientX:115,clientY:y}];
  Object.assign(e,{touches:type==='touchend'?[]:points,changedTouches:points});
  target.dispatchEvent(e);
 }
 async function drag(kind,wrongColumn=false){
  hit=slot(0);pointer('pointerdown',hit,75);
  hit=slot(1,wrongColumn?8:9);pointer('pointermove',doc,135);await tick();
  assert.equal(slot(1).dataset.drop,kind);
  assert.equal($('shift-ghost').hidden,!kind);
  pointer('pointerup',doc,135);await tick();
  assert.equal($('shift-ghost').hidden,true);
  assert.equal($('transfer').open,!!kind&&!wrongColumn);
 }
 // Releasing a cancelled drag must not activate the manager's click-to-clear.
 hit=slot(0,3);pointer('pointerdown',hit,75);
 pointer('pointermove',doc,100);
 doc.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape'}));
 await new Promise(resolve=>setTimeout(resolve,600));
 pointer('pointerup',doc,75);
 hit.dispatchEvent(new window.MouseEvent('click',{bubbles:true,detail:1}));
 assert.equal(slot(0,3).textContent,'5-9');

 const beforeManual=clone(state);$('manual-mode').click();assert.equal($('manual-mode').getAttribute('aria-pressed'),'true');
 window.document.querySelector('[data-row="0"][data-col="3"]').click();assert.equal($('manual').open,true);assert.deepEqual(state,beforeManual);assert.equal($('manual-start').value,'17:00');assert.equal($('manual-end').value,'21:00');$('manual').close();$('manual-mode').click();assert.equal($('manual-mode').getAttribute('aria-pressed'),'false');
 window.document.querySelector('[data-row="1"][data-col="3"]').click();assert.ok($('table-body').querySelector('[data-row="1"][data-col="3"]').textContent);window.document.querySelector('[data-row="1"][data-col="3"]').click();assert.equal($('table-body').querySelector('[data-row="1"][data-col="3"]').textContent,'');
 

 assert.equal($('staff-rename-open').hidden,false);
 const beforeRename=clone(state);staffToggle.click();$('staff-rename-open').click();assert.equal($('staff-new-name').value,'Alice');assert.equal(staffToggle.getAttribute('aria-expanded'),'false');
 $('staff-new-name').value='Bob';await $('staff-manager-form').onsubmit({preventDefault(){}});assert.ok($('staff-manager-error').textContent.includes('already'));assert.equal(directory[0].name,'Alice');
 $('staff-new-name').value='Alice Smith';await $('staff-manager-form').onsubmit({preventDefault(){}});assert.equal(directory[0].name,'Alice Smith');assert.equal($('staff-manager').open,false);assert.deepEqual(state,beforeRename);assert.ok($('table-body').textContent.includes('Alice Smith'));
 state.transfers.push({from:0,to:1,col:11,source:'59',target:'',status:'pending'});await window.testLoad();
 assert.equal($('approvals-open').textContent,'Pending · 1');
 $('approvals-open').click();assert.deepEqual([...window.document.querySelectorAll('.approval-category h3')].map(x=>x.textContent),['Pending requests']);
 assert.equal(window.document.querySelectorAll('.approval-tabs button').length,3);
 const categories=[...window.document.querySelectorAll('.approval-category')];
 assert.equal(categories.filter(x=>!x.hidden).length,1);
 assert.equal(categories[1].hidden,false);
 const tabs=[...window.document.querySelectorAll('.approval-tabs button')];tabs[2].click();assert.equal(categories[2].hidden,false);assert.equal(categories[0].hidden,true);tabs[0].click();
 assert.equal($('approval-tools').querySelector('button:not([hidden])').textContent,'Approve all (1)');
 assert.equal(window.document.querySelectorAll('.approval-history').length,0);
 assert.equal(categories[2].querySelector('.approval-empty').textContent,'No requests this week.');
 assert.equal(tabs[0].getAttribute('aria-label'),'Shift Removal, 1 pending');
 assert.ok([...window.document.querySelectorAll('.approval-history')].every(x=>!x.open));
 assert.equal(categories[0].querySelector('.approval-card-detail').textContent,'Requested at 8:45 PM');
 assert.equal(categories[0].querySelector('.approval-service-detail').textContent,'17:00–21:00');
 const button=[...$('approvals-list').querySelectorAll('button')].find(b=>b.textContent==='Approve');await button.onclick();assert.equal(approved.p_status,'approved');assert.equal(state.cells[0][3],'unavailable');assert.equal($('approvals-open').textContent,'Pending · 0');
 assert.equal(window.document.querySelector('.approval-history').querySelectorAll('section').length,1);
 assert.equal($('approval-tools').querySelector('button:not([hidden])'),null);
 assert.equal(window.document.querySelector('.approval-history summary').textContent,'Processed requests (1)');
 $('staff-mode').click();const preference=window.localStorage.getItem('staffhub.roster.mode');$('staff-mode').click();assert.equal(window.localStorage.getItem('staffhub.roster.mode'),preference);assert.equal($('staff-management-menu').hidden,true);assert.equal($('roster-more'),null);callback('TOKEN_REFRESHED',session);await tick();assert.equal($('staff-mode').getAttribute('aria-pressed'),'true');
 $('admin-mode').click();await tick();await tick();assert.equal($('admin-mode').getAttribute('aria-pressed'),'true');window.dispatchEvent(new window.MessageEvent('message',{source:window.parent,data:{channel:'staff-hub-roster',action:'admin'}}));await tick();assert.equal($('admin-mode').getAttribute('aria-pressed'),'true');
 session=null;callback('SIGNED_OUT',null);await tick();assert.equal($('staff-mode').getAttribute('aria-pressed'),'true');
 state.cells[1][3]='59';await window.testLoad();
 const bathroom=window.document.querySelector('[data-cleaning-request="1"]');bathroom.click();assert.equal($('service-request').open,true);$('service-cleaner').value='1';await $('service-form').onsubmit({preventDefault(){}});assert.equal(submitted.p_request.kind,'cleaning');assert.deepEqual(submitted.p_request.actual,[1]);
 window.document.querySelector('[data-cleaning-request="1"]').click();
 assert.equal($('service-status').textContent,'Awaiting Approval');assert.equal($('service-cleaner').value,'1');assert.equal($('service-submit').disabled,true);
 await $('service-form').onsubmit({preventDefault(){}});assert.equal(state.serviceRequests.filter(q=>q.kind==='cleaning').length,1);
 $('service-request').close();await tick();
 assert.equal(window.document.querySelector('.roster-instructions'),null);assert.equal(window.document.querySelectorAll('aside.owner').length,0);
 assert.equal($('request-leave'),null);
 $('approvals').close();$('staff-mode').click();
 // Test restrictions and real transfer proposals instead of injecting a proposal.
 const fixture=async code=>{
  state.cells[0][9]='59';state.cells[1][9]=code;
  state.published={cells:clone(state.cells),at:new Date().toISOString()};
  revision++;await window.testLoad();
 };
 await fixture('custom:17:00-21:00');await drag(undefined);
 await fixture('58');state.cells[1][9]='';await window.testLoad();await drag(undefined);
 await fixture('58');
 hit=slot(0);touch('touchstart',hit,75);touch('touchmove',hit,96);
 await new Promise(resolve=>setTimeout(resolve,390));
 assert.ok($('shift-ghost').hidden);
 touch('touchstart',hit,75);await new Promise(resolve=>setTimeout(resolve,390));
 assert.ok(!$('shift-ghost').hidden);
 hit=slot(1);touch('touchmove',doc,135);await tick();
 assert.ok(hit.classList.contains('drop-target'));touch('touchend',doc,135);
 assert.ok($('transfer').open);$('transfer').querySelector('[data-close]').click();await tick();
 assert.equal(state.cells[0][9],'59');
 await drag('swap',true);
 await drag('swap');
 assert.equal($('from-next').textContent,'17:00–20:00');
 assert.equal($('to-next').textContent,'17:00–21:00');
 // A conflicting write closes the stale dialog and reads the latest roster.
 revision++;state.cells[1][9]=state.published.cells[1][9]='';
 $('transfer-submit').click();await tick();
 assert.equal($('transfer').open,false);assert.equal(slot(1).textContent,'');
 await drag('cover');assert.equal($('from-next').textContent,'No shift');
 const beforeCover=revision;
 omitHoursReceipt=true;$('transfer-submit').click();await tick();omitHoursReceipt=false;
 assert.equal(revision,beforeCover+1);assert.equal(slot(1).textContent,'5-9');
 assert.equal($('transfer').open,false);assert.equal(doc.querySelectorAll('.transfer-success').length,0);
 assert.equal(slot(0).textContent,'');
 state.transfers.push({from:0,to:1,col:9,source:'59',target:'58',status:'pending'});
 await fixture('58');await drag('swap');
 const history=clone(state.transfers),beforeSwap=revision;
 $('transfer-submit').click();$('transfer-submit').click();await tick();
 assert.equal(revision,beforeSwap+1);assert.deepEqual(state.transfers.slice(0,-1),history);
 assert.equal(state.cells[0][9],'58');assert.equal(state.published.cells[1][9],'59');
 assert.equal(doc.querySelectorAll('.transfer-success').length,2);
 console.log('Drag and touch, cancellation, restrictions, stale revision, lost receipt, history, swap and cover passed');
 await fixture('unavailable');
 await drag('check');$('transfer-submit').click();assert.equal($('confirm').open,true);assert.ok($('confirm-text').textContent.includes('agreed'));assert.equal(state.cells[0][9],'59');
 $('confirm').querySelector('[data-close]').click();assert.equal(state.cells[0][9],'59');assert.equal(state.cells[1][9],'unavailable');
 await drag('check');$('transfer-submit').click();$('confirm-action').click();await new Promise(r=>setTimeout(r,400));
 assert.equal(state.cells[0][9],'unavailable');assert.equal(state.cells[1][9],'59');assert.equal(state.published.cells[1][9],'59');assert.equal(state.transfers.at(-1).availabilityConfirmed,true);
 assert.equal(window.document.querySelector('[data-row="1"][data-col="9"]').textContent,'5-9');
 window.document.querySelector('[data-row="1"][data-col="9"]').click();
 assert.equal($('request').open,true);
 assert.equal($('request-form').hidden,false);
 assert.equal($('request-overtime').getAttribute('aria-pressed'),'true');
 assert.equal($('actual-time-label').textContent,'Actual Finish Time');
 $('request-late').click();
 assert.equal($('actual-time-label').textContent,'Actual Start Time');
 $('request-overtime').click();
 $('actual-end').value='21:30';
 failRosterSave=true;
 await $('request-form').onsubmit({preventDefault(){}});
 assert.equal($('request').open,true);
 assert.equal($('request-submit').hasAttribute('data-success'),false);
 assert.match($('request-error').textContent,/Saved on this device/);
 assert.equal(state.requests.length,0);
 failRosterSave=false;
 releaseRosterSave=true;
 const request=$('request-form').onsubmit({preventDefault(){}});
 await tick();
 assert.equal($('request-submit').disabled,true);
 assert.equal($('request-submit').hasAttribute('data-success'),false);
 assert.equal(typeof releaseRosterSave,'function');
 releaseRosterSave();
 releaseRosterSave=null;
 await tick();
 assert.equal($('request-submit').hasAttribute('data-success'),true);
 await request;
 assert.equal($('request').open,false);
 assert.equal(state.requests.length,1);
 assert.equal(state.requests[0].actual,'custom:17:00-21:30');
 const originalWeek=window.testWeek(),prior=new Date(originalWeek+'T12:00:00Z'),later=new Date(prior);prior.setUTCDate(prior.getUTCDate()-7);later.setUTCDate(later.getUTCDate()+7);
 $('admin-mode').click();await tick();await tick();
 session={user:{id: "owner"}};callback("SIGNED_IN",session);await tick();await tick();$("admin-mode").click();await tick();await tick();
 const firstCleaning=state.serviceRequests.find(q=>q.kind==='cleaning');
 state.serviceRequests.push({...firstCleaning,id:'second-cleaning'});await window.testLoad();
 $('approvals-open').click();
 $('approval-tabs').querySelector('[data-category="Bathroom"]').click();
 let bathroomCard=$('approvals-list').querySelector('.approval-category:not([hidden]) .pending-approval-card');
 assert.equal(bathroomCard.querySelector('.approval-card-identity strong').textContent,'Unassigned ➜ Bob');
 assert.equal(bathroomCard.querySelector('.approval-card-detail').textContent,'Requested at 8:45');
 await bathroomCard.querySelector('button[title="Decline"]').onclick();
 assert.equal(approved.p_status,'rejected');assert.equal(approved.p_id,'second-cleaning');
 const bulk=$('approval-tools').querySelector('button:not([hidden])');
 assert.equal(bulk.textContent,'Approve all (1)');assert.equal(bulk.disabled,false);
 await bulk.onclick();
 assert.equal(firstCleaning.status,'approved');
 assert.deepEqual(state.cleaning[firstCleaning.day],[1]);
 assert.equal($('approval-tools').querySelector('button:not([hidden])'),null);
 $('approvals').close();
 assert.equal(state.transfers[0].status,'pending');
 // Hours decisions must not enter history before the save is acknowledged.
 const review=()=>window.document.querySelector('.approval-category[data-category="Hours Adjustments"]');
 const hoursBulk=()=>$('approval-tools').querySelector('[data-category="Hours Adjustments"]');
 const saveCount=()=>calls.filter(name=>name.startsWith('staff_hub_save_week')).length;
 const beforeDecisions=clone(state);
 $('approvals-open').click();
 $('approval-tabs').querySelector('[data-category="Hours Adjustments"]').click();
 releaseRosterSave=true;
 const timeInput=review().querySelector('.approval-card-footer > input[type=time]');
 assert.equal(timeInput,$('approval-end-0'));
 assert.equal(timeInput.value,'21:30');
 const originalApprove=review().querySelector('button[title=Approve]');
 const beforeSave=saveCount();
 const decision=originalApprove.onclick();
 await tick();
 assert.equal(review().querySelector('.approval-progress').textContent,'Approving…');
 assert.equal(review().querySelector('.approval-history'),null);
 assert.equal($('approval-feedback').hidden,true);
 assert.equal(hoursBulk().disabled,true);
 assert.equal($('approval-end-0').disabled,true);
 assert.equal(state.requests[0].status,'pending');
 assert.equal($('approvals-open').textContent,'Pending · 1');
 originalApprove.onclick();
 hoursBulk().onclick();
 assert.equal(saveCount(),beforeSave+1);
 releaseRosterSave();releaseRosterSave=null;
 await decision;
 assert.equal(state.requests[0].status,'approved');
 assert.equal($('approval-message').textContent,'Approved · Bob · 17:00–21:30');
 assert.equal($('approvals-open').textContent,'Pending · 0');
 assert.equal(review().querySelector('.approval-history summary').textContent,'Processed requests (1)');
 assert.deepEqual(state.published,beforeDecisions.published);
 assert.deepEqual(state.cells,beforeDecisions.cells);
 assert.ok(!Object.hasOwn(state.requests[0],'queued'));
 $('approvals').close();
 state=clone(beforeDecisions);revision++;await window.testLoad();$('approvals-open').click();
 failRosterSave=true;
 await review().querySelector('button[title=Decline]').onclick();
 assert.equal(state.requests[0].status,'pending');
 assert.match($('approval-message').textContent,/Waiting to sync/);
 assert.equal($('approval-retry').hidden,false);
 assert.equal(review().querySelector('.approval-history'),null);
 assert.equal(review().querySelector('.approval-progress').textContent,'Decline pending sync');
 $('approvals').close();$('approvals-open').click();
 assert.equal(review().querySelector('button[title=Approve]'),null);
 assert.equal($('approval-feedback').hidden,false);
 failRosterSave=false;
 await $('approval-retry').onclick();
 assert.equal(state.requests[0].status,'rejected');
 assert.equal($('approval-message').textContent,'Declined · Bob');
 assert.equal($('approval-retry').hidden,true);
 assert.equal($('approvals-open').textContent,'Pending · 0');
 $('approvals').close();
 state=clone(beforeDecisions);
 for(const col of [7,11]){
  state.cells[1][col]=state.published.cells[1][col]='59';
  state.requests.push({...state.requests[0],col});
 }
 revision++;await window.testLoad();$('approvals-open').click();
 $('approval-end-0').value='20:00';
 $('approval-end-0').dispatchEvent(new window.Event('input'));
 releaseRosterSave=true;
 const beforeBulk=saveCount(),batch=hoursBulk().onclick();
 await tick();
 assert.equal(hoursBulk().textContent,'Approving…');
 assert.equal(review().querySelectorAll('[aria-busy=true]').length,2);
 assert.equal(review().querySelector('.approval-history'),null);
 assert.equal($('approvals-open').textContent,'Pending · 3');
 releaseRosterSave();releaseRosterSave=null;
 await batch;
 assert.equal(saveCount(),beforeBulk+1);
 assert.equal($('approval-message').textContent,'2 requests approved · 1 skipped (check times)');
 assert.equal($('approval-end-0').value,'20:00');
 assert.deepEqual(state.requests.map(q=>q.status),['pending','approved','approved']);
 assert.equal(hoursBulk().textContent,'Approve all (1)');
 $('approvals').close();
 state=clone(beforeDecisions);revision++;await window.testLoad();
 console.log('Hours approval confirmation, double clicks, failed decline, reopen, retry and partial batch passed');
 // Simulate an interrupted multi-request approval and a reply lost after commit.
 const originalRoster=clone(state);
 // A late refresh must never let a stale card or bulk button decide unseen requests.
 $('approvals-open').click();
 const staleSingle=review().querySelector('button[title=Decline]');
 const staleBulk=hoursBulk();
 const priorWrites=saveCount();
 state.requests[0].actual='custom:17:00-22:15';revision++;
 await window.testLoad();
 await staleSingle.onclick();
 await staleBulk.onclick();
 assert.equal(saveCount(),priorWrites,'Replacing the request must invalidate both old controls');
 assert.equal(state.requests[0].status,'pending');
 assert.equal($('approval-end-0').value,'22:15');
 assert.match($('approval-message').textContent,/changed/i);
 $('approvals').close();await tick();
 // A successful commit with an incomplete receipt must not be applied a second time.
 state=clone(originalRoster);revision++;await window.testLoad();$('approvals-open').click();
 omitHoursReceipt=true;
 await review().querySelector('button[title=Approve]').onclick();
 omitHoursReceipt=false;
 const committed=revision;
 assert.equal(state.requests[0].status,'approved');
 assert.equal($('approval-retry').hidden,false);
 await $('approval-retry').onclick();
 assert.equal(revision,committed,'Reconcile a lost response without a second commit');
 assert.equal($('approval-message').textContent,'Approved · Bob · 17:00–21:30');
 assert.equal($('approval-retry').hidden,true);
 $('approvals').close();await tick();
 state=clone(originalRoster);revision++;await window.testLoad();
 // The server may receive a replacement after the manager clicks and before saving.
 $('approvals-open').click();
 releaseRosterSave=true;
 const racedDecision=review().querySelector('button[title=Approve]').onclick();
 await tick();
 state.requests[0].actual='custom:17:00-22:30';revision++;
 const replacementRevision=revision;
 releaseRosterSave();releaseRosterSave=null;await racedDecision;
 assert.equal(revision,replacementRevision);
 assert.equal(state.requests[0].status,'pending');
 assert.equal($('confirm').open,true);
 assert.match($('confirm-text').textContent,/hours request changed/i);
 $('confirm-action').click();await tick();await tick();
 assert.equal($('approval-end-0').value,'22:30');
 assert.equal($('approval-end-0').disabled,false);
 $('approvals').close();await tick();
 state=clone(originalRoster);revision++;await window.testLoad();
 console.log('Stale Hours controls, missing save receipts and concurrent replacements passed');
 const selectTab=title=>$('approval-tabs').querySelector('[data-category="'+title+'"]').click();
 const activeCard=()=>$('approvals-list').querySelector('.approval-category:not([hidden]) .pending-approval-card');
 const activeBulk=()=>$('approval-tools').querySelector('button:not([hidden])');
 for(const [kind,title] of [['withdraw','Shift Removal'],['cleaning','Bathroom']]){
  state=clone(originalRoster);
  if(kind==='withdraw')state.published=null;
  const create=(id,col)=>({id,kind,status:'pending',...(kind==='withdraw'?{row:1,col,planned:'59'}:
    {day:new Date(prior.getTime()+(7+Math.floor(col/2))*86400000).toISOString().slice(0,10),planned:[],actual:[1]})});
  for(const col of [7,9,11])state.cells[1][col]='59';
  state.serviceRequests=[create('first',7),create('second',9)];
  revision++;await window.testLoad();$('approvals-open').click();
  selectTab('Hours Adjustments');
  $('approval-end-0').value='21:45';$('approval-end-0').dispatchEvent(new window.Event('input'));
  selectTab(title);
  serviceWrites.length=0;
  const priorButton=activeBulk();
  state.serviceRequests.push(create('unseen',11));revision++;await window.testLoad();
  await priorButton.onclick();
  assert.deepEqual(serviceWrites,[],'A stale bulk button cannot approve an unseen request');
  assert.match($('approval-message').textContent,/changed/i);
  state.serviceRequests.pop();revision++;await window.testLoad();
  $('approvals').close();await tick();$('approvals-open').click();selectTab(title);
  $('approval-end-0').value='21:45';$('approval-end-0').dispatchEvent(new window.Event('input'));
  holdService=true;failServiceId='first';
  const original=activeBulk(),saving=original.onclick();
  await tick();
  assert.equal(activeBulk().disabled,true);
  assert.match(activeBulk().textContent,/Approving/);
  assert.equal(activeCard().querySelector('.approval-progress').textContent,'Approving…');
  assert.equal($('approval-feedback').hidden,true);
  original.onclick();
  selectTab('Hours Adjustments');
  assert.equal(hoursBulk().disabled,true);
  assert.equal($('approval-end-0').disabled,true);
  assert.deepEqual(serviceWrites,['second']);
  holdService();holdService=null;await saving;
  assert.equal($('approval-feedback').hidden,true,'No feedback should leak into a different tab');
  assert.equal($('approval-end-0').value,'21:45');
  selectTab(title);
  assert.equal($('approval-feedback').dataset.state,'waiting');
  assert.match($('approval-message').textContent,/1 of 2 approved/);
  assert.equal($('approval-retry').hidden,false);
  assert.deepEqual(serviceWrites,['second','first']);
  assert.deepEqual(state.serviceRequests.map(q=>q.status),['pending','approved']);
  failServiceId=null;
  // A request submitted after the original batch must not be swept into the retry.
  state.serviceRequests.push(create('new',11));revision++;
  await $('approval-retry').onclick();
  assert.deepEqual(serviceWrites,['second','first','first']);
  assert.equal($('approval-message').textContent,'2 requests approved');
  assert.equal(activeBulk().textContent,'Approve all (1)');
  assert.equal(state.serviceRequests[2].status,'pending');
  loseReceiptId='new';
  const declining=activeCard().querySelector('button[title=Decline]').onclick();
  assert.equal(activeCard().querySelector('.approval-progress').textContent,'Declining…');
  await declining;
  assert.equal(state.serviceRequests[2].status,'rejected');
  assert.equal($('approval-retry').hidden,false);
  assert.equal($('approval-feedback').dataset.state,'waiting');
  assert.match($('approval-message').textContent,/confirm/);
  failWeekRead=false;loseReceiptId=null;
  await $('approval-retry').onclick();
  assert.deepEqual(serviceWrites,['second','first','first','new'],'A lost acknowledgement must not repeat the write');
  assert.match($('approval-message').textContent,/Declined/);
  assert.equal(activeBulk(),null);
  assert.equal($('approval-retry').hidden,true);
  $('approvals').close();await tick();
 }
 state=originalRoster;revision++;await window.testLoad();
 console.log('Removal and Bathroom progress, independent feedback, safe partial retry, new requests and lost replies passed');
 const weeklySnapshot=clone(state);
 membershipWeek=originalWeek;await window.testSetWeek(prior.toISOString().slice(0,10));$('staff-add-open').click();$('staff-new-name').value='New Employee';await $('staff-manager-form').onsubmit({preventDefault(){}});
 assert.ok(!$('table-body').textContent.includes('New Employee'));await window.testSetWeek(originalWeek);assert.ok($('table-body').textContent.includes('New Employee'));
 await window.testSetWeek(prior.toISOString().slice(0,10));assert.ok(!$('table-body').textContent.includes('New Employee'));assert.ok(!window.testExport().some(row=>row[0]==='New Employee'));
 await window.testSetWeek(originalWeek);const hoursBeforeRemoval=$('grand-total').textContent;$('staff-remove-open').click();$('staff-remove-select').value='0';await $('staff-manager-form').onsubmit({preventDefault(){}});assert.ok($('table-body').textContent.includes('Alice Smith'));assert.equal($('grand-total').textContent,hoursBeforeRemoval);assert.ok(window.testExport().some(row=>row[0]==='Alice Smith'));
 await window.testSetWeek(prior.toISOString().slice(0,10));assert.ok($('table-body').textContent.includes('Alice Smith'));assert.ok(window.testExport().some(row=>row[0]==='Alice Smith'));
 await window.testSetWeek(later.toISOString().slice(0,10));assert.ok(!$('table-body').textContent.includes('Alice Smith'));assert.ok($('table-body').textContent.includes('New Employee'));assert.deepEqual(state,weeklySnapshot);
 console.log(file+': full page initialization, draft submission, categorized approval, red line, mode persistence, idempotent admin message, logout, Bathroom submission and unavailable swap second confirmation passed');
 await window.happyDOM.abort();
}

