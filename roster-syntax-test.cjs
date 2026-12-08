const fs=require('fs'),vm=require('vm'),assert=require('assert');
for(const file of ['index.html']){
 const outer=fs.readFileSync(file,'utf8');const roster=JSON.parse(outer.match(/id="embeddedRoster">([\s\S]*?)<\/script>/)[1]);
 for(const [label,html] of [['outer',outer],['roster',roster]]){let n=0;for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){if(/application\/json|\bsrc=/.test(match[1]))continue;new vm.Script(match[2],{filename:file+':'+label+':'+(++n)});}}
 assert(!outer.includes("if(document.hidden)send('lock')"));assert(!outer.includes("pagehide',()=>send('lock')"));
 assert(!roster.includes('staff_hub_submit_service_request'));
 assert(!roster.includes('completeStaffTransfer'));
 const modeStart=roster.indexOf('let modeRequest=0,verifiedAdminUser=null;');
 const modeEnd=roster.indexOf('const CLEANING_KEY=',modeStart);
 const storage=new Map(),elements=new Map(),messages=[];
 const element=id=>{
  if(!elements.has(id))elements.set(id,{hidden:true,close(){},click(){return this.onclick?.();}});
  return elements.get(id);
 };
 let session=null;
 const rosterDb={
  auth:{getSession:async()=>({data:{session}})},
  from:()=>({select:()=>({eq:(_,id)=>({maybeSingle:async()=>({data:id==='owner'?{user_id:id}:null})})})})
 };
 const mode={isAdmin:false,$:element,rosterDb,notify(){},parent:{postMessage:message=>messages.push(message)},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}};
 vm.createContext(mode);
 const visibilityRule=roster.match(/function render\(\)\{([^;]+;)/)[1];
 vm.runInContext('function render(){'+visibilityRule+'} function switchMode(admin){isAdmin=admin;render();}\n'+roster.slice(modeStart,modeEnd),mode);
 const modeSwitch=element('mode-switch');
 (async()=>{
  await mode.restoreAdminMode('INITIAL_SESSION',null);
  assert(modeSwitch.hidden);
  session={user:{id:'staff'}};
  await mode.restoreAdminMode('SIGNED_IN',session);
  assert(modeSwitch.hidden);
  await mode.showUnlock();
  assert.equal(messages[0].action,'login');
  session={user:{id:'owner'}};
  await mode.restoreAdminMode('SIGNED_IN',session);
  assert(mode.isAdmin&&!modeSwitch.hidden);
  element('staff-mode').click();
  assert(!mode.isAdmin&&!modeSwitch.hidden);
  await mode.restoreAdminMode('TOKEN_REFRESHED',session);
  assert(!mode.isAdmin&&!modeSwitch.hidden);
  await element('admin-mode').click();
  assert(mode.isAdmin&&!modeSwitch.hidden);
  element('staff-mode').click();
  await mode.restoreAdminMode('SIGNED_OUT',null);
  assert(!mode.isAdmin&&modeSwitch.hidden);
  await mode.restoreAdminMode('INITIAL_SESSION',session);
  assert(!mode.isAdmin&&!modeSwitch.hidden);
  console.log(file+': JavaScript syntax and manager-only roster controls passed');
 })().catch(error=>{
  console.error(error);
  process.exitCode=1;
 });
}
