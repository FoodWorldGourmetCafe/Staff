const stateKey = new URL("notification-role",self.registration.scope).href;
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
  if(!notice) return;
  const admin=notice.kind!=="published";
  const settings=await caches.open("staff-hub-notification-settings");
  const deviceIsAdmin=(await (await settings.match(stateKey))?.text())==="admin";
  if(admin!==deviceIsAdmin) return;
  const titles={published:"Roster published",pending:"Pending approval",changed:"Roster updated",liquor_stock:"Liquor Stock Alert"};
  await self.registration.showNotification(titles[notice.kind]||"Staff Hub",{
    body:admin?notice.message:"Week of "+notice.week+" · "+notice.message,tag:"staff-hub-"+notice.id,
    icon:new URL("fw-staff-hub-touch-v2.png",self.registration.scope).href,data:{admin,stock:notice.kind==="liquor_stock",id:notice.id}
  });
})()));
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const stock=event.notification.data?.stock;
    const target=new URL(stock?"index.html?liquorNotice="+encodeURIComponent(event.notification.data.id):"index.html#roster",self.registration.scope);
    for(const client of await self.clients.matchAll({type:"window"})){
      if(new URL(client.url).pathname.startsWith(new URL(self.registration.scope).pathname)){
        await client.focus();
        if(stock)client.postMessage({type:"open-liquor-notice"});
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
