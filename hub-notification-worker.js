const stateKey = new URL("notification-role",self.registration.scope).href;
const titles = {
  published:"Roster published", pending:"Pending approval", changed:"Roster updated", liquor_stock:"Liquor Stock Alert",
  announcement_new:"New announcement", announcement_updated:"Announcement updated", announcement_cancelled:"Announcement cancelled"
};
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("message",event=>{
  if(event.data?.type!=="notification-role") return;
  event.waitUntil((async()=>{
    const store=await caches.open("staff-hub-notification-settings");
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
  const settings=await caches.open("staff-hub-notification-settings");
  const deviceIsAdmin=(await (await settings.match(stateKey))?.text())==="admin";
  if(admin!==deviceIsAdmin) return;
  await self.registration.showNotification(titles[notice.kind],{
    body:notice.kind==="published"?"Week of "+notice.week+" · "+notice.message:notice.message,
    tag:"staff-hub-"+notice.id, renotify:false,
    icon:new URL("fw-staff-hub-touch-v2.png",self.registration.scope).href,
    data:{admin,stock:notice.kind==="liquor_stock",announcement:notice.announcement,
      cancelled:notice.kind==="announcement_cancelled",id:notice.id}
  });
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
