const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function makeWorker(){
 const events=new Map(),store=new Map(),observed={badges:[],notices:[]};
 const self={
  registration:{
   scope:'https://example.test/Staff/',
   async getNotifications(){return [];},
   async showNotification(_,options){observed.notices.push(options.data.id);}
  },
  navigator:{
   async setAppBadge(count){observed.badges.push(count);},
   async clearAppBadge(){observed.badges.push(0);}
  },
  addEventListener(type,callback){events.set(type,callback);}
 };
 vm.runInNewContext(fs.readFileSync('hub-notification-worker.js','utf8'),{
  self,URL,Response,caches:{async open(){return {
   async match(key){return store.get(String(key))?.clone();},
   async put(key,value){store.set(String(key),value.clone());}
  };}}
 });
 async function event(type,data){
  const tasks=[];
  events.get(type)({data,waitUntil(promise){tasks.push(promise);}});
  await Promise.all(tasks);
 }
 return {
  observed,
  foreground:(at,ordinary,options={})=>event('message',{
   type:'notification-badge',scope:'staff',adminId:null,read:[],stockSeen:[],legacy:0,
   ...options,snapshot:{at,ordinary,stock:options.stock||[]}
  }),
  push:(at,ordinary,{id=ordinary.at(-1),stock=[],adminId=null,kind='published'}={})=>
   event('push',{json:()=>({kind,id,badge:{at,adminId,ordinary,stock}})}),
  reset:()=>event('message',{type:'notification-badge',reset:true}),
  role:admin=>event('message',{type:'notification-role',admin})
 };
}

(async()=>{
 const worker=makeWorker(),badge=()=>worker.observed.badges.at(-1);
 await worker.foreground(10,['1','2'],{read:['1']});
 assert.equal(badge(),1);
 await worker.push(20,['1','2','3']);
 assert.equal(badge(),2);
 await worker.push(20,['1','2','3']);
 assert.equal(badge(),2,'duplicate delivery does not increment the badge');
 await worker.push(15,['1','2']);
 assert.equal(badge(),2,'older push does not reset the badge');
 await worker.foreground(15,['1','2'],{read:['1','2']});
 assert.equal(badge(),1,'reading from an older snapshot preserves the new push');
 await worker.foreground(25,['1','2','3'],{read:['3']});
 assert.equal(badge(),0,'read state from the same profile is combined and the badge clears');
 await worker.reset();
 await worker.push(30,['1','2','3']);
 assert.equal(badge(),0,'a push cannot restore the badge while the account switches');
 await worker.role(true);
 await worker.foreground(35,['8'],{scope:'manager-one',adminId:'manager-one',legacy:8,stock:['9']});
 assert.equal(badge(),1,'inventory has its own seen state');
 await worker.push(40,['12'],{adminId:'manager-two',kind:'pending'});
 assert.equal(badge(),1,'push for another administrator does not change the badge');
 await worker.foreground(41,['8'],{scope:'manager-one',adminId:'manager-one',legacy:8,stock:['9'],stockSeen:['9']});
 assert.equal(badge(),0,'reading the inventory notice clears the badge');
 const foregroundWindow=makeWorker();
 await foregroundWindow.foreground(10,['1','2'],{read:['1'],windowApplied:true});
 assert.deepEqual(foregroundWindow.observed.badges,[],'the worker leaves the foreground count set by the app window alone');
 await foregroundWindow.push(20,['1','2','3']);
 assert.equal(foregroundWindow.observed.badges.at(-1),2,'the worker retains the window read state for background pushes');
 await foregroundWindow.foreground(15,['1','2'],{read:['1','2'],windowApplied:true});
 assert.equal(foregroundWindow.observed.badges.at(-1),1,'the worker restores a push newer than the window snapshot');
 console.log('App badge passed: read tracking, background push, duplicate retries, ordering, audience and clear.');
})().catch(error=>{console.error(error);process.exitCode=1;});
