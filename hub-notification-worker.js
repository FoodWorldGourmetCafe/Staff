const stateKey = new URL("notification-role",self.registration.scope).href;
const badgeKey = new URL("notification-badge",self.registration.scope).href;
const settingsName = "staff-hub-notification-settings";
let badgeQueue = Promise.resolve();
const titles = {
  published:"Roster published", pending:"Pending approval", changed:"Roster updated", liquor_stock:"Liquor Stock Alert",
  announcement_new:"New announcement", announcement_updated:"Announcement updated", announcement_cancelled:"Announcement cancelled"
};
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
const ids = (value,limit=100) => Array.isArray(value)
  ? [...new Set(value.map(String).filter(id=>/^\d{1,20}$/.test(id)))].slice(0,limit) : [];
function queueBadge(action) {
  badgeQueue=badgeQueue.then(action).catch(()=>{});
  return badgeQueue;
}
async function showBadge(state) {
  const read=new Set(state.read),stockSeen=new Set(state.stockSeen);
  const snapshot=state.snapshot;
  const count=snapshot? snapshot.ordinary.filter(id=>Number(id)>state.legacy&&!read.has(id)).length
    +snapshot.stock.filter(id=>!stockSeen.has(id)).length : 0;
  if (!count && self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
  else await self.navigator.setAppBadge?.(count);
}
function badgeSnapshot(value) {
  if (!value || !Number.isSafeInteger(value.at) || value.at<0 ||
      !Array.isArray(value.ordinary) || !Array.isArray(value.stock)) return null;
  return {at:value.at,ordinary:ids(value.ordinary,50),stock:ids(value.stock,50)};
}
async function readBadge(store) {
  return await (await store.match(badgeKey))?.json() || null;
}
async function writeBadge(store,state,apply=true) {
  await store.put(badgeKey,new Response(JSON.stringify(state)));
  if(apply) await showBadge(state);
}
async function foregroundBadge(data) {
  const store=await caches.open(settingsName);
  if(data.reset){
    await store.put(badgeKey,new Response(JSON.stringify({reset:true})));
    if(!data.windowApplied) await showBadge({read:[],stockSeen:[]});
    return;
  }
  const snapshot=badgeSnapshot(data.snapshot);
  if(!snapshot||typeof data.scope!=="string")return;
  const previous=await readBadge(store),adminId=data.adminId??null;
  const sameScope=previous?.adminId===adminId&&(!previous.scope||previous.scope===data.scope);
  const read=ids([...(sameScope?previous.read:[]),...ids(data.read)]);
  const stockSeen=ids([...(sameScope?previous.stockSeen:[]),...ids(data.stockSeen)]);
  const newerSnapshot=sameScope&&previous.snapshot?.at>snapshot.at;
  await writeBadge(store,{
    scope:data.scope,adminId,read,stockSeen,
    legacy:Math.max(sameScope?previous.legacy:0,Number(data.legacy)||0),
    snapshot:newerSnapshot?previous.snapshot:snapshot
  },!data.windowApplied||newerSnapshot);
}
async function backgroundBadge(value) {
  const snapshot=badgeSnapshot(value);
  if(!snapshot)return;
  const store=await caches.open(settingsName),previous=await readBadge(store),adminId=value.adminId??null;
  if(previous?.reset || (previous && previous.adminId!==adminId))return;
  if(previous?.snapshot?.at>snapshot.at)return;
  await writeBadge(store,{
    ...{scope:null,read:[],stockSeen:[],legacy:0},...previous,adminId,snapshot
  });
}
self.addEventListener("message",event=>{
  if(event.data?.type==="notification-badge"){
    event.waitUntil(queueBadge(()=>foregroundBadge(event.data)));
    return;
  }
  if(event.data?.type!=="notification-role") return;
  event.waitUntil((async()=>{
    const store=await caches.open(settingsName);
    await store.put(stateKey,new Response(event.data.admin?"admin":"staff"));
    if(!event.data.admin) for(const item of await self.registration.getNotifications())
      if(item.data?.admin) item.close();
  })());
});
self.addEventListener("push",event=>event.waitUntil((async()=>{
  const notice=event.data?.json();
  if(!notice || !Object.hasOwn(titles,notice.kind)) return;
  const announcement=notice.kind.startsWith("announcement_");
  const admin=notice.kind!=="published"&&!announcement;
  const settings=await caches.open(settingsName);
  const deviceIsAdmin=(await (await settings.match(stateKey))?.text())==="admin";
  if(admin!==deviceIsAdmin) return;
  await Promise.all([self.registration.showNotification(titles[notice.kind],{
    body:notice.kind==="published"?"Week of "+notice.week+" · "+notice.message:notice.message,
    tag:"staff-hub-"+notice.id, renotify:false,
    icon:new URL("fw-staff-hub-touch-v2.png",self.registration.scope).href,
    data:{admin,stock:notice.kind==="liquor_stock",announcement:notice.announcement,
      cancelled:notice.kind==="announcement_cancelled",id:notice.id}
  }),queueBadge(()=>backgroundBadge(notice.badge))]);
})()));
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const {stock,announcement,cancelled,id}=event.notification.data || {};
    const target=new URL("index.html",self.registration.scope);
    target.hash="roster";
    if(stock) target.searchParams.set("liquorNotice",id);
    if(announcement){
      target.searchParams.set("announcement",announcement);
      target.searchParams.set("notice",id);
      if(cancelled) target.searchParams.set("cancelled","1");
    }
    const scope=new URL(self.registration.scope);
    for(const client of await self.clients.matchAll({type:"window"})){
      const current=new URL(client.url);
      if(current.origin!==scope.origin||!current.pathname.startsWith(scope.pathname))continue;
      if(announcement){
        const navigated=await client.navigate(target.href);
        if(navigated){await navigated.focus();return;}
        continue;
      }
      await client.focus();
      if(stock)client.postMessage({type:"open-liquor-notice"});
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});
