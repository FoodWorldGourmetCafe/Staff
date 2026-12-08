(() => {
 const bell=document.getElementById('noticeBell'), panel=document.getElementById('hubNotices');
 const list=panel.querySelector('ul'), push=panel.querySelector('[data-push]'), status=panel.querySelector('[role=status]');
 let role='staff', identity='', generation=0, request=0, channel=null, loaded=false, newest=0, busy=false;
 let roleQueue=Promise.resolve();
 let markingStock=false;
 const stockSeen=new Set();
 const supported='serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
 const worker=supported?navigator.serviceWorker.register('./hub-notification-worker.js').then(()=>navigator.serviceWorker.ready).catch(()=>null):Promise.resolve(null);
 function read(key){try{return localStorage.getItem(key)}catch{return null}}
 function save(key,value){try{localStorage.setItem(key,value)}catch{}}
 const seenKey=()=> 'hub-notices-seen:'+role+':'+identity;
 function seen(){
   if(!loaded) return;
   save(seenKey(),String(newest)); bell.classList.remove('has-unread'); bell.setAttribute('aria-label','Notifications');
 }
 async function markStockSeen(items){
   const ids=items.filter(item=>item.kind==='liquor_stock'&&!item.stock_seen_at&&!stockSeen.has(item.id)).map(item=>item.id);
   if(role!=='admin'||!panel.open||markingStock||!ids.length)return;
   const version=generation;
   markingStock=true;
   try{
     const {error}=await db.rpc('hub_liquor_mark_seen',{p_notices:ids});
     if(error||version!==generation)return;
     for(const id of ids)stockSeen.add(id);
     document.dispatchEvent(new Event('hub-liquor-seen'));
   }finally{markingStock=false;}
 }
 async function refresh(){
   const ticket=++request,version=generation;
   const {data,error}=await db.from('hub_notices').select('id,kind,message,week_start,created_at,stock_seen_at').order('id',{ascending:false}).limit(50);
   if(ticket!==request||version!==generation)return;
   if(error){if(!loaded) list.textContent='Notifications could not be loaded.';return}
   loaded=true; newest=data[0]?.id||0;
   const localSeen=Number(read(seenKey())||0);
   const unread=data.some(item=>item.kind==='liquor_stock'?!item.stock_seen_at&&!stockSeen.has(item.id):item.id>localSeen);
   bell.classList.toggle('has-unread',unread);bell.setAttribute('aria-label',unread?'Notifications, unread':'Notifications');
   list.replaceChildren();
   for(const item of data){
     const row=document.createElement('li'),title=document.createElement('strong'),details=document.createElement('div'),time=document.createElement('small');
     title.textContent={published:'Roster published',pending:'Pending approval',changed:'Roster updated',liquor_stock:'Liquor Stock Alert'}[item.kind];
     details.style.whiteSpace='pre-line';
     details.textContent=item.kind==='published'?'Week of '+item.week_start+' · '+item.message:item.message;
     time.textContent=new Date(item.created_at).toLocaleString('en-AU',{dateStyle:'medium',timeStyle:'short'});
     row.append(title,details,time);list.append(row);
   }
   if(!data.length)list.textContent='No notifications yet.';
   if(panel.open){seen();markStockSeen(data).catch(()=>{});}
 }
 function deviceKey(){
   let key=read('hub-notice-device-key');
   if(!key){key=crypto.randomUUID();save('hub-notice-device-key',key);if(read('hub-notice-device-key')!==key)throw Error('Allow device storage to enable notifications.')}
   return key;
 }
 async function bind(sub,remove=false){
   const keys=sub.toJSON().keys;
   const {error}=await db.rpc('hub_set_push_device',{p_endpoint:sub.endpoint,p_key:deviceKey(),p_p256dh:keys.p256dh,p_auth:keys.auth,p_remove:remove});
   if(error)throw Error(error.message);
 }
 function pushLabel(active){push.textContent=active?'Turn off phone notifications':'Enable phone notifications'}
 async function updateRole(session){
   const version=++generation;
   loaded=false;newest=0;list.textContent='Loading…';bell.classList.remove('has-unread');
   if(channel){db.removeChannel(channel);channel=null}
   const reg=await worker;
   reg?.active?.postMessage({type:'notification-role',admin:false});
   const admin=session && (await db.rpc('staff_hub_is_admin')).data===true;
   if(version!==generation)return;
   role=admin?'admin':'staff';identity=session?.user.id||'';
   reg?.active?.postMessage({type:'notification-role',admin:!!admin});
   if(reg){
     const sub=await reg.pushManager.getSubscription();
     if(sub)try{await bind(sub)}catch{status.textContent='Phone notifications could not sync. Turn them off and enable them again.'}
     pushLabel(!!sub);
   }
   if(version!==generation)return;
   if(db.channel)channel=db.channel('hub-notices-'+version)
     .on('postgres_changes',{event:'INSERT',schema:'public',table:'hub_notices'},refresh)
     .on('postgres_changes',{event:'UPDATE',schema:'public',table:'hub_notices'},refresh).subscribe();
   await refresh();
 }
 function schedule(session){roleQueue=roleQueue.then(()=>updateRole(session)).catch(()=>{status.textContent='Notifications unavailable. Please reopen Staff Hub.'})}
 let sessionId;
 db.auth.onAuthStateChange((event,session)=>{
   const next=session?.user.id||'';
   if(next!==sessionId){sessionId=next;setTimeout(()=>schedule(session),0)}
 });
 function openNotices(){if(!panel.open)panel.showModal();seen();refresh();}
 bell.onclick=openNotices;
 if(supported)navigator.serviceWorker.addEventListener('message',event=>{
   if(event.data?.type==='open-liquor-notice')openNotices();
 });
 const locationUrl=new URL(window.location.href);
 if(locationUrl.searchParams.has('liquorNotice')){
   locationUrl.searchParams.delete('liquorNotice');
   history.replaceState(history.state,'',locationUrl);
   openNotices();
 }
 panel.querySelector('[data-close]').onclick=()=>panel.close();
 panel.addEventListener('click',e=>{if(e.target===panel)panel.close()});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
 document.addEventListener('hub-liquor-seen',refresh);
 if(!supported){push.hidden=true;status.textContent='On iPhone, add Staff Hub to your Home Screen and open it there to enable phone notifications.'}
 push.onclick=async()=>{
   if(busy)return;busy=true;push.disabled=true;status.textContent='';
   try{
     // Ask directly from the tap to preserve the user gesture on iOS.
     if(Notification.permission==='default' && await Notification.requestPermission()!=='granted')throw Error('Notification permission was not granted.');
     if(Notification.permission==='denied')throw Error('Allow notifications in device settings.');
     const reg=await worker;if(!reg)throw Error('Phone notifications are unavailable on this device.');
     let sub=await reg.pushManager.getSubscription();
     if(sub){await bind(sub,true);await sub.unsubscribe();pushLabel(false);return}
     const response=await fetch(SUPABASE_URL+'/functions/v1/hub-notifications');
     if(!response.ok)throw Error('Could not connect to the notification service.');
     const {publicKey}=await response.json();
     const bytes=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
     sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
     try{await bind(sub)}catch(error){await sub.unsubscribe();throw error}
     reg.active?.postMessage({type:'notification-role',admin:role==='admin'});pushLabel(true);
   }catch(error){status.textContent=error.message}finally{busy=false;push.disabled=false}
 };
})();
