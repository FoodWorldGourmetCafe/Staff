(() => {
 const bell = document.getElementById('noticeBell');
 const panel = document.getElementById('hubNotices');
 const find = name => panel.querySelector(`[data-${name}]`);
 const tabs = [...panel.querySelectorAll('[role="tab"]')];
 const scroll = find('scroll');
 const form = find('announcement-form');
 const discard = document.getElementById('discardAnnouncement');
 const fields = form.elements;
 const push = find('push');
 const pushStatus = find('push-status');
 const supported = isSecureContext && ['http:','https:'].includes(location.protocol)
   && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
 const worker = supported
   ? navigator.serviceWorker.register('./hub-notification-worker.js', {updateViaCache:'none'})
       .then(() => navigator.serviceWorker.ready).catch(() => null)
   : Promise.resolve(null);
 const titles = {
   published:'Roster published', pending:'Pending approval', changed:'Roster updated', liquor_stock:'Liquor Stock Alert',
   announcement_new:'New announcement', announcement_updated:'Announcement updated', announcement_cancelled:'Announcement cancelled'
 };
 const timestamp = new Intl.DateTimeFormat('en-AU', {timeZone:'Australia/Sydney', dateStyle:'medium', timeStyle:'short'});
 const artwork={
   bulletin:'m3 9 13-5v15L3 14zm3 6 2 5h3l-2-4M19 8l2-2m-2 9 2 2',
   group:'M3 20v-2a5 5 0 0 1 10 0v2m3-7a4 4 0 0 1 5 4v3M11 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm5-3a3 3 0 0 1 0 6',
   roster:'M4 5h16v15H4zM8 3v4m8-4v4M4 9h16m-12 4h4m-4 3h6',
   edit:'m4 16-1 5 5-1L21 7l-4-4L4 16Zm11-11 4 4',
   delete:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7'
 };
 const shortDate = new Intl.DateTimeFormat('en-AU',{timeZone:'UTC',day:'numeric',month:'short'});
 const sydneyDay = new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit'});
 const civilDate = new Intl.DateTimeFormat('en-AU', {timeZone:'UTC', day:'numeric', month:'short', year:'numeric'});
 const reduced = matchMedia('(prefers-reduced-motion: reduce)');
 const announcementKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
 const expanded = new Set(), stockSeen = new Set(), scrollByTab = {};
 let identity, generation = 0, admin = false, loaded = false, notices = [], announcements = [];
 let badgeSnapshotAt=0, badgeRevision=0;
 let announcementsDirty = false;
 let readIds = new Set(), legacySeen = 0, activeTab = 'notices', compose, deletion, mutationBusy = false;
 let channel, refreshTimer, expiryTimer, running, requestedAgain = false, closingTimer, toastTimer;
 let pendingLink, markingStock = false, pushBusy = false, pushQueue = Promise.resolve();
 let focusPositionFrame;

 function read(key) { try { return localStorage.getItem(key); } catch { return null; } }
 function save(key,value) { try { localStorage.setItem(key,value); } catch {} }
 const seenKey = () => 'hub-notices-seen:'+(admin?'admin':'staff')+':'+identity;
 function loadReads() {
   const saved = read(seenKey());
   try {
     const values = JSON.parse(saved);
     readIds = new Set(Array.isArray(values) ? values.map(String) : []);
     legacySeen = typeof values === 'number' ? values : Number(read(seenKey()+':legacy') || 0);
   } catch { readIds = new Set(); legacySeen = 0; }
 }
 function unread(item) {
   return item.kind === 'liquor_stock' ? !item.stock_seen_at && !stockSeen.has(item.id)
     : Number(item.id) > legacySeen && !readIds.has(String(item.id));
 }
 function isTourSummary(item) {
   return item.announcement_id && item.kind!=='announcement_cancelled'
     && /^Tour Group · [^\n]+\n\d+ guests? \+ \d+ drivers? · \d+ meals?$/.test(item.message);
 }

 function currentStaffAnnouncements() {
   return new Map(announcements.filter(a=>!a.cancelled_at && active(a)).map(a=>[a.id,a]));
 }
 function latestStaffNotices(current) {
   // The server sorts by created_at DESC, id DESC. Keep distinct groups even on the same day.
   const seen = new Set();
   return notices.filter(item=>{
     if (!item.kind.startsWith('announcement_')) return true;
     const id = item.announcement_id;
     if (!current.has(id) || seen.has(id)) return false;
     seen.add(id);
     if (item.kind==='announcement_cancelled') {
       current.delete(id);
       return false;
     }
     return true;
   });
 }
 function visibleNotices(current) {
   if (!admin) return latestStaffNotices(current || currentStaffAnnouncements());
   // The snapshot is newest first, so updates and cancellations replace older tour summaries.
   const superseded = new Set();
   return notices.filter(item=>{
     if (Date.parse(item.tour_expires_at)<=Date.now()) return false;
     const id=item.announcement_id;
     if (superseded.has(id) && isTourSummary(item)) return false;
     if (id && (item.kind==='announcement_updated' || item.kind==='announcement_cancelled')) superseded.add(id);
     return true;
   });
 }
 async function setWindowBadge(count) {
   try {
     if (!count && navigator.clearAppBadge) await navigator.clearAppBadge();
     else if (navigator.setAppBadge) await navigator.setAppBadge(count);
     else return false;
     return true;
   } catch {
     return false;
   }
 }
 function syncAppBadge(count, data) {
   const version=generation;
   const revision=++badgeRevision;
   Promise.all([setWindowBadge(count),worker]).then(([windowApplied,reg])=>{
     if (version!==generation || revision!==badgeRevision) return;
     reg?.active?.postMessage({type:'notification-badge',...data,windowApplied});
   }).catch(()=>{});
 }
 function updateBell() {
   const visible=loaded?visibleNotices():[];
   const count=visible.filter(unread).length;
   bell.dataset.unread = count > 99 ? '99+' : String(count);
   bell.classList.toggle('has-unread',count > 0);
   bell.setAttribute('aria-label',count ? `Notifications, ${count} unread` : 'Notifications');
   if(loaded)syncAppBadge(count,{
     scope:seenKey(),adminId:admin?identity:null,legacy:legacySeen,
     read:[...readIds].slice(-100),stockSeen:[...stockSeen].slice(-100),
     snapshot:{
       at:badgeSnapshotAt,
       ordinary:visible.filter(item=>item.kind!=='liquor_stock').map(item=>item.id),
       stock:visible.filter(item=>item.kind==='liquor_stock'&&!item.stock_seen_at).map(item=>item.id)
     }
   });
 }
 function markRead(item,button) {
   if (item.kind !== 'liquor_stock') {
     readIds.add(String(item.id));
     save(seenKey()+':legacy',String(legacySeen));
     save(seenKey(),JSON.stringify([...readIds].slice(-100)));
     button?.removeAttribute('data-unread');
     updateBell();
   }
 }

 function element(tag, content, className) {
   const node = document.createElement(tag);
   if (content !== undefined) node.textContent = content;
   if (className) node.className = className;
   return node;
 }
 function icon(path) {
   const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg');
   svg.setAttribute('viewBox','0 0 24 24');
   svg.setAttribute('aria-hidden','true');
   const stroke = document.createElementNS(ns,'path');
   stroke.setAttribute('d',path);
   svg.append(stroke);
   return svg;
 }
 function action(label, attribute, click) {
   const button = element('button',label);
   button.type = 'button';
   button.setAttribute('data-'+attribute,'');
   button.onclick = click;
   return button;
 }
 function formatDate(day) { return civilDate.format(new Date(day+'T00:00:00Z')); }
 function announcementDate(day) {
   return shortDate.format(new Date(day+'T00:00:00Z'));
 }
 const feed = document.getElementById('noticeFeed');
 const announcementFeed = document.getElementById('announcementFeed');
 const tabBar = panel.querySelector('.notice-tabs');
 function syncFeedLayout() {
   panel.toggleAttribute('data-staff-feed', !admin);
   tabBar.hidden = !admin || Boolean(compose);
   feed.setAttribute('role', admin ? 'tabpanel' : 'region');
   feed.setAttribute('aria-labelledby', admin ? 'noticeTab' : 'noticeTitle');
   if (!admin) {
     activeTab = 'notices';
     feed.hidden = false;
     announcementFeed.hidden = true;
     for (const button of tabs) {
       const selected = button.dataset.tab === 'notices';
       button.setAttribute('aria-selected', String(selected));
       button.tabIndex = selected ? 0 : -1;
     }
   }
 }
 function appendStaffDetails(content, item, created) {
   if (item?.notes?.trim()) content.append(element('span',item.notes,'notice-body'));
   if (item?.kind==='general') {
     const dates = element('span',undefined,'notice-dates');
     const expiry = element('time','Expires '+announcementDate(item.event_date),'notice-expiry');
     expiry.dateTime = item.event_date;
     if (created) dates.append(created);
     dates.append(expiry);
     content.append(dates);
   } else if (created) content.append(created);
 }

 function tourCounts(item){
  const counts=element('span',undefined,'tour-counts')
  const stats=[
    ['Guests',item.guests,artwork.group],
    ['Drivers',item.drivers,'M4 8l2-4h12l2 4M3 10l1-2h16l1 2v8H3zM5 18v2m14-2v2M6 13h2m8 0h2'],
    ['Meals',item.meals,'M3 3v5q0 3 4 3t4-3V3M7 3v18M20 21V3q-5 1-5 10h5']
  ]
  for(const [label,value,path] of stats){
    const stat=element('span',undefined,'tour-stat')
    const number=element('b')
    number.append(icon(path),String(value))
    stat.append(number,element('span',label))
    counts.append(stat)
  }
  return counts
 }

 function appendCurrentMessage(content,item) {
   if(item.kind!=='tour'){
     content.append(element('span',item.title,'notice-message'));
     return;
   }
   const heading=element('span','Tour Group · ','notice-message');
   const date=element('time',announcementDate(item.event_date),'tour-date');
   const arrival=element('time',item.arrival.slice(0,5),'tour-arrival');
   heading.append(date,' · ',arrival);
   content.append(heading,tourCounts(item));
 }
 function appendEarlierAnnouncement(list, item) {
   // These announcements have no notice in the current snapshot. Do not invent an unread ID.
   const row = element('li'), block = element('div',undefined,'notice-row earlier-announcement');
   row.dataset.linkedAnnouncement = item.id;
   const content = element('span',undefined,'notice-row-content');
   content.append(element('strong','Announcement'));
   appendCurrentMessage(content,item);
   appendStaffDetails(content,item);
   block.append(icon(artwork.bulletin),content);
   row.append(block);
   list.append(row);
 }
 function renderNotices() {
   const list = find('notice-list');
   const oldFocus = document.activeElement?.dataset.noticeId;
   list.replaceChildren();
   const remaining = admin ? new Map() : currentStaffAnnouncements();
   const visible = visibleNotices(remaining);
   if (!visible.length && !remaining.size) list.append(element('li',loaded?'No notifications yet.':'Loading…','notice-empty'));
   for (const item of visible) {
     const row = element('li'), button = element('button',undefined,'notice-row');
     button.type = 'button';
     button.dataset.noticeId = item.id;
     button.toggleAttribute('data-unread',unread(item));
     const content=element('span',undefined,'notice-row-content');
     const linked = remaining.get(item.announcement_id);
     const current = linked && (item.kind==='announcement_new' || item.kind==='announcement_updated');
     if (linked) remaining.delete(item.announcement_id);
     if (current) row.dataset.linkedAnnouncement = linked.id;
     const message=item.kind==='published'&&item.week_start
       ? `Week of ${formatDate(item.week_start)} · ${item.message}` : item.message;
     const tourSummary=isTourSummary(item);

     const opensAnnouncement=Boolean(admin && item.announcement_id && !tourSummary);
     content.append(element('strong',titles[item.kind] || 'Notification'));
     if (current) appendCurrentMessage(content,linked);
     else content.append(element('span',message,'notice-message'));
     if (opensAnnouncement) {
       content.append(element('span',item.kind==='announcement_cancelled'?'View cancellation':'View announcement','notice-link-text'));
     }
     const created = element('small',timestamp.format(new Date(item.created_at)));
     if (current) appendStaffDetails(content,linked,created);
     else content.append(created);
     button.append(icon(artwork[item.announcement_id?'bulletin':'roster']),content);
     if (opensAnnouncement) button.append(icon('m9 6 6 6-6 6'));
     button.onclick = () => {
       markRead(item,button);
       if (opensAnnouncement) showAnnouncement(item.announcement_id,item.kind==='announcement_cancelled');
     };
     row.append(button);
     list.append(row);
     if (oldFocus===String(item.id)) button.focus({preventScroll:true});
   }
   for (const a of remaining.values()) appendEarlierAnnouncement(list,a);
 }
 const active = item => Date.parse(item.expires_at) > Date.now();
 function setExpanded(button, details, open) {
   button.setAttribute('aria-expanded',String(open));
   details.classList.toggle('is-open',open);
   details.toggleAttribute('inert',!open);
   details.setAttribute('aria-hidden',String(!open));
 }
 function announcementRow(item) {
   const row = element('li');
   row.dataset.announcement = item.id;
   const button = element('button',undefined,'announcement-toggle');
   const date = announcementDate(item.event_date);
   const subtitle = item.kind==='tour' ? `${date} · ${item.arrival.slice(0,5)}` : `Expires ${date}`;
   const heading=element('span',undefined,'announcement-card-heading');
   heading.append(element('strong',item.title),element('small',subtitle,item.kind==='tour'?'announcement-event-time':undefined));
   button.type = 'button';
   button.setAttribute('aria-controls','details-'+item.id);
   button.append(icon(artwork[item.kind==='tour'?'group':'bulletin']),heading,icon('m6 9 6 6 6-6'));
   const details = element('div',undefined,'announcement-details');
   details.id = 'details-'+item.id;
   const inner = element('div'), body = element('div',undefined,'announcement-detail-body');
   if (item.kind==='tour') {
     const numbers = element('dl');
     for (const metric of ['guests','drivers','meals']) {
       const field = element('div');
       const label = form.querySelector(`[data-metric="${metric}"]`);
       const caption = element('dt',undefined,'announcement-metric-label');
       caption.append(...Array.from(label.childNodes,node=>node.cloneNode(true)));
       field.append(caption,element('dd',item[metric]));
       numbers.append(field);
     }
     body.append(numbers);
   }
   if (item.notes) body.append(element('p',item.notes));
   if (admin) {
     const actions = element('div',undefined,'announcement-actions');
     actions.append(action('Edit','edit',() => openEditor(item)), action('Delete','delete',() => {
       if (mutationBusy) return;
       deletion = item.id;
       renderAnnouncements({focusId:item.id,confirm:true});
     }));
     for (const button of actions.children) button.prepend(icon(artwork[button.hasAttribute('data-edit')?'edit':'delete']));
     body.append(actions);
     if (deletion===item.id) {
       actions.hidden = true;
       const confirm = element('div');
       confirm.append(element('p',active(item)?'Delete this announcement and notify staff?':'Delete this archived announcement?'));
       const controls = element('div',undefined,'announcement-actions');
       controls.append(action('Cancel','cancel-delete',() => {
         if (mutationBusy) return;
         deletion = undefined;
         renderAnnouncements({focusId:item.id});
       }),action('Delete announcement','confirm-delete',() => removeAnnouncement(item)));
       confirm.append(controls,element('p'));
       confirm.lastChild.setAttribute('role','alert');
       confirm.lastChild.setAttribute('data-error','');
       body.append(confirm);
     }
   }
   inner.append(body);
   details.append(inner);
   setExpanded(button,details,expanded.has(item.id));
   button.onclick = () => {
     const open = !expanded.has(item.id);
     if (open) expanded.add(item.id); else expanded.delete(item.id);
     setExpanded(button,details,open);
   };
   row.append(button,details);
   return row;
 }
 function renderAnnouncements({focusId,confirm=false} = {}) {
   announcementsDirty=false;
   find('new').hidden = !admin;
   const list = find('announcement-list'), history = find('history-list');
   const focused = document.activeElement?.closest('[data-announcement]');
   const focusedId = focused?.dataset.announcement;
   const focusedControl = focused && [...document.activeElement.attributes].find(attr=>attr.name.startsWith('data-'))?.name;
   list.replaceChildren(); history.replaceChildren();
   if (!admin) {
     find('history').hidden=true;
     scheduleExpiry();
     return;
   }
   for (const item of announcements) {
     if (active(item)) list.append(announcementRow(item));
     else if (admin && item.kind!=='tour') history.append(announcementRow(item));
   }
   const count=list.children.length;
   find('active-count').textContent=loaded&&count?`${count} active ${count===1?'announcement':'announcements'}`:'';
   if (!count) list.append(element('li',loaded?'No active announcements.':'Loading…','notice-empty'));
   find('history').hidden = !history.children.length;
   const id = focusId || focusedId;
   if (id) {
     const row = panel.querySelector(`[data-announcement="${id}"]`);
     const selector = confirm?'[data-cancel-delete]':focusedControl?`[${focusedControl}]`:'.announcement-toggle';
     (row?.querySelector(selector) || row?.querySelector('.announcement-toggle'))?.focus({preventScroll:true});
   }
   scheduleExpiry();
 }
 function scheduleExpiry() {
   clearTimeout(expiryTimer);
   const now=Date.now();
   const deadlines=[...announcements.map(item=>Date.parse(item.expires_at)),
     ...notices.map(item=>Date.parse(item.tour_expires_at))];
   const next=deadlines.reduce((earliest,deadline)=>deadline>now?Math.min(earliest,deadline):earliest,Infinity);
   if (Number.isFinite(next)) expiryTimer = setTimeout(()=>{
     renderNotices(); updateBell(); renderAnnouncements();
     refreshSoon(0);
   },Math.min(2147483647,next-now+25));
 }
 function setTab(tab) {
   if (compose || mutationBusy || (!admin && tab!=='notices')) return;
   scrollByTab[activeTab] = scroll.scrollTop;
   activeTab = tab;
   for (const button of tabs) {
     const selected = button.dataset.tab === tab;
     button.setAttribute('aria-selected',String(selected));
     button.tabIndex = selected ? 0 : -1;
     document.getElementById(button.getAttribute('aria-controls')).hidden = !selected;
   }
   scroll.scrollTop = scrollByTab[tab] || 0;
   if (tab==='notices') markStockSeen().catch(()=>{});
 }
 function followAnnouncementLink({id,cancelled,noticeId}) {
   const item=notices.find(item=>String(item.id)===String(noticeId)&&item.announcement_id===id);
   if (item) markRead(item,panel.querySelector(`[data-notice-id="${item.id}"]`));
   showAnnouncement(id,cancelled,noticeId);
 }
 function showAnnouncement(id,cancelled=false,noticeId) {
   if (!announcementKey.test(id)) return;
   pendingLink = {id,cancelled,noticeId};
   if (compose || mutationBusy) return;
   // Phone notifications open the linked item in the staff list, even after it leaves the last 50 notices.
   if (!admin) {
     if (!loaded) return;
     pendingLink = undefined;
     const rows = Array.from(find('notice-list').children);
     const linked = rows.find(row=>row.dataset.linkedAnnouncement===id);
     const notice = notices.find(n=>n.announcement_id===id && String(n.id)===String(noticeId));
     const target = linked || (notice && rows.find(row=>row.firstElementChild?.dataset.noticeId===String(notice.id)));
     if (target) {
       const top = scroll.scrollTop + target.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
       scroll.scrollTo({top:Math.max(0,top),behavior:reduced.matches?'instant':'smooth'});
     }
     if (!linked) toast(cancelled?'This announcement was cancelled.':'This announcement has expired or been deleted.');
     return;
   }
   setTab('announcements');
   const info = find('announcement-info');
   if (!loaded) {
     info.hidden = false;
     info.textContent = 'Loading announcement…';
     return;
   }
   pendingLink = undefined;
   const item = announcements.find(item=>item.id===id&&(active(item)||(admin&&item.kind!=='tour')));
   if (!item) {
     info.hidden = false;
     info.textContent = cancelled ? 'This announcement was cancelled.' : 'This announcement has expired or been deleted.';
     scroll.scrollTop = 0;
     find('announcement-info').tabIndex = -1;
     info.focus({preventScroll:true});
     return;
   }
   info.hidden = true;
   expanded.add(id);
   const row = panel.querySelector(`[data-announcement="${id}"]`);
   if (!row) return;
   const button = row.querySelector('.announcement-toggle');
   setExpanded(button,row.querySelector('.announcement-details'),true);
   button.focus({preventScroll:true});
   const offset = row.getBoundingClientRect().top-scroll.getBoundingClientRect().top;
   scroll.scrollTo({top:scroll.scrollTop+offset-5,behavior:reduced.matches?'instant':'smooth'});
 }

 async function markStockSeen() {
   const ids = notices.filter(item=>item.kind==='liquor_stock'&&unread(item)).map(item=>item.id);
   if (!admin || !panel.open || compose || activeTab!=='notices' || markingStock || !ids.length) return;
   const version=generation;
   markingStock=true;
   try {
     const {error}=await db.rpc('hub_liquor_mark_seen',{p_notices:ids});
     if (error || version!==generation) return;
     for (const id of ids) stockSeen.add(id);
     updateBell();
     for (const row of panel.querySelectorAll('[data-notice-id]')) {
       if (ids.some(id=>String(id)===row.dataset.noticeId)) row.removeAttribute('data-unread');
     }
     document.dispatchEvent(new Event('hub-liquor-seen'));
   } finally { markingStock=false; }
 }
 function refreshSoon(delay=100) {
   clearTimeout(refreshTimer);
   refreshTimer = setTimeout(refresh,delay);
 }
 function showLoadError(failed) {
   find('retry').hidden = !failed;
   if (failed) toast('Notifications could not refresh.',true);
 }
 async function refresh() {
   if (identity===undefined) return;
   if (running) { requestedAgain = true; return; }
   const version = generation;
   running = {};
   try {
     const {data,error} = await db.rpc('hub_notification_snapshot');
     if (version!==generation) return;
     if (error || !data) throw error || Error('Empty notification response');
     const roleChanged = !loaded || admin!==data.admin;
     const noticesChanged = roleChanged || JSON.stringify(notices)!==JSON.stringify(data.notices);
     const announcementsChanged = roleChanged || JSON.stringify(announcements)!==JSON.stringify(data.announcements);
     admin = data.admin;
     if (roleChanged) {
       if (!admin && compose) closeEditor();
       syncFeedLayout();
       loadReads();
       syncPushRole();
     }
     loaded = true;
     badgeSnapshotAt=Number(data.badge_at)||Date.now();
     notices = data.notices;
     announcements = data.announcements;
     if (noticesChanged || (!admin && announcementsChanged)) renderNotices();
     announcementsDirty ||= announcementsChanged;
     if (announcementsDirty && !mutationBusy) renderAnnouncements();
     else scheduleExpiry();
     updateBell();
     if (!find('retry').hidden) { find('toast').textContent=''; showLoadError(false); }
     if (pendingLink && panel.open) followAnnouncementLink(pendingLink);
     markStockSeen().catch(()=>{});
   } catch {
     if (version===generation) showLoadError(true);
   } finally {
     running = undefined;
     if (requestedAgain) { requestedAgain=false; refreshSoon(0); }
   }
 }
 function connectRealtime() {
   if (!db.channel) return;
   channel = db.channel('hub-notices-'+generation)
     .on('postgres_changes',{event:'*',schema:'public',table:'hub_notices'},()=>refreshSoon())
     .on('postgres_changes',{event:'*',schema:'public',table:'hub_announcements'},()=>refreshSoon())
     .subscribe(state=>{
       if (state==='SUBSCRIBED') refreshSoon(0);
     });
 }
 function changeSession(next) {
   if (next===identity) return;
   const changedIdentity=identity!==undefined;
   identity=next;
   const version=++generation;
   if(changedIdentity)syncAppBadge(0,{reset:true});
   if (channel) { db.removeChannel(channel); channel=undefined; }
   if (compose) closeEditor();
   loaded=admin=false; notices=[]; announcements=[]; expanded.clear(); stockSeen.clear(); deletion=undefined;
   syncFeedLayout();
   updateBell(); renderNotices(); renderAnnouncements();
   setTimeout(()=>{
     if (version!==generation) return;
     connectRealtime();
     refreshSoon(db.channel?350:0);
   },0);
 }

 function updatePublishButton() {
   const incomplete=fields.kind.value==='general' && (!fields.title.value.trim() || !fields.notes.value.trim());
   find('publish').disabled=mutationBusy || (Boolean(compose) && (incomplete || !form.matches(':valid')));
 }
 function updateFields() {
   const tour=fields.kind.value==='tour';
   for (const [name,visible] of [['tour-fields',tour],['general-fields',!tour]]) {
     const group=find(name); group.hidden=!visible; group.disabled=!visible;
   }
   fields.notes.required=!tour;
   for (const button of form.querySelectorAll('[data-kind]')) button.setAttribute('aria-pressed',String(button.dataset.kind===fields.kind.value));
   updatePublishButton();
 }
 function openEditor(item) {
   if (!admin || mutationBusy) return;
   compose = {
     id:item?.id || crypto.randomUUID(), revision:item?.revision || 0, returnFocus:document.activeElement,
     viewportHeight:window.visualViewport?.height || innerHeight, viewportWidth:innerWidth
   };
   scrollByTab.announcements=scroll.scrollTop;
   form.reset();
   fields.kind.value=item?.kind || 'tour';
   fields.notes.value=item?.notes || '';
   fields.title.value=item?.title || '';
   if (item?.kind==='tour') {
     fields.date.value=item.event_date; fields.arrival.value=item.arrival.slice(0,5);
     for (const key of ['guests','drivers','meals']) fields[key].value=item[key];
   } else if (item) fields.expiry.value=item.event_date;
   else {
     fields.date.value=fields.expiry.value=sydneyDay.format(new Date());
     fields.arrival.value='12:00';
   }
   updateFields();
   if (find('retry').hidden) find('toast').textContent='';
   compose.initial=editorValues();
   panel.setAttribute('data-editing','');
   find('form-error').textContent='';
   document.getElementById('noticeTitle').textContent=item?'Edit announcement':'New announcement';
   find('publish').textContent=item?'Save changes':'Publish';
   document.getElementById('announcementFeed').hidden=true;
   panel.querySelector('.notice-tabs').hidden=true;
   find('compose').hidden=false;
   for (const key of ['back','publish']) find(key).hidden=false;
   for (const key of ['close','push-settings']) find(key).hidden=true;
   scroll.scrollTop=0;
   document.getElementById('noticeTitle').focus({preventScroll:true});
   position();
 }
 function editorValues() {
   // Include inactive fields so switching type cannot hide unsaved edits.
   return JSON.stringify([...form.querySelectorAll('input,textarea')].map(field=>field.value));
 }
 function requestExit(closePanel=false) {
   if (mutationBusy || discard.open) return;
   if (compose && compose.initial!==editorValues()) {
     compose.closePanel=closePanel;
     discard.showModal();
     return;
   }
   if (closePanel) closeNotices(); else closeEditor();
 }
 discard.querySelector('button').onclick=()=>discard.close();
 discard.querySelector('[data-discard]').onclick=()=>{
   discard.close();
   if (compose?.closePanel) closeNotices(); else if (compose) closeEditor();
 };
 function closeEditor() {
   if (discard.open) discard.close();
   panel.removeAttribute('data-editing');
   const previous=compose;
   compose=undefined;
   find('compose').hidden=true;
   for (const key of ['back','publish']) find(key).hidden=true;
   for (const key of ['close','push-settings']) find(key).hidden=false;
   document.getElementById('noticeTitle').textContent='Notifications';
   syncFeedLayout();
   announcementFeed.hidden=!admin;
   scroll.scrollTop=scrollByTab.announcements || 0;
   position();
   if (previous?.returnFocus?.isConnected) previous.returnFocus.focus({preventScroll:true});
   else find('new').focus({preventScroll:true});
   if (pendingLink && panel.open) followAnnouncementLink(pendingLink);
 }
 function setMutationBusy(busy) {
   mutationBusy=busy;
   if (!busy && announcementsDirty) renderAnnouncements();
   find('back').disabled=busy;
   find('close').disabled=busy;
   fields.notes.disabled=busy;
   for (const button of form.querySelectorAll('[data-kind]')) button.disabled=busy;
   for (const name of ['tour-fields','general-fields']) find(name).disabled=busy || find(name).hidden;
   updatePublishButton();
 }
 function toast(message,error=false) {
   clearTimeout(toastTimer);
   const node=find('toast');
   node.textContent=message;
   node.toggleAttribute('data-error',error);
   if (!error) toastTimer=setTimeout(()=>{node.textContent='';},3400);
 }
 function navigateAfterSave(item) {
   expanded.add(item.id);
   const index=announcements.findIndex(value=>value.id===item.id);
   if (index===-1) announcements.push(item); else announcements[index]=item;
   announcements.sort((a,b)=>a.event_date.localeCompare(b.event_date)
     || (a.arrival||'~').localeCompare(b.arrival||'~') || a.id.localeCompare(b.id));
   find('announcement-info').hidden=true;
   renderAnnouncements({focusId:item.id});
   panel.querySelector(`[data-announcement="${item.id}"] .announcement-toggle`)?.focus({preventScroll:false});
 }
 form.onsubmit=async event=>{
   event.preventDefault();
   if (!admin || !compose || mutationBusy || discard.open || !form.reportValidity()) return;
   const chosen=compose, version=generation, tour=fields.kind.value==='tour';
   const payload={
     p_id:chosen.id,p_revision:chosen.revision,p_kind:fields.kind.value,p_title:tour?null:fields.title.value,
     p_notes:fields.notes.value,p_event_date:tour?fields.date.value:fields.expiry.value,
     p_arrival:tour?fields.arrival.value:null,p_guests:tour?Number(fields.guests.value):null,
     p_drivers:tour?Number(fields.drivers.value):null,p_meals:tour?Number(fields.meals.value):null
   };
   if (!tour && (!payload.p_title.trim() || !payload.p_notes.trim())) {
     find('form-error').textContent='Enter a title and notes.';
     return;
   }
   setMutationBusy(true);
   find('form-error').textContent='';
   try {
     const {data,error}=await db.rpc('hub_save_announcement',payload);
     if (version!==generation || chosen!==compose || !admin) return;
     if (error || !data) throw error || Error('The server did not confirm the save.');
     setMutationBusy(false);
     closeEditor();
     navigateAfterSave(data);
     toast(chosen.revision?'Changes saved.':'Announcement published.');
     if (!channel) refreshSoon();
   } catch (error) {
     if (version===generation && chosen===compose) {
       find('form-error').textContent=error.message || 'Could not save. Try again.';
       scroll.scrollTop=scroll.scrollHeight;
     }
     if (error.code==='40001') refreshSoon();
   } finally { setMutationBusy(false); }
 };
 async function removeAnnouncement(item) {
   if (!admin || mutationBusy) return;
   const version=generation;
   const row=panel.querySelector(`[data-announcement="${item.id}"]`);
   for (const button of row.querySelectorAll('button')) button.disabled=true;
   row.querySelector('[data-error]').textContent='';
   setMutationBusy(true);
   try {
     const {error}=await db.rpc('hub_delete_announcement',{p_id:item.id,p_revision:item.revision});
     if (version!==generation) return;
     if (error) throw error;
     announcements=announcements.filter(value=>value.id!==item.id);
     expanded.delete(item.id); deletion=undefined;
     renderAnnouncements();
     find('new').focus({preventScroll:true});
     toast('Announcement deleted.');
     if (!channel) refreshSoon();
   } catch (error) {
     if (version===generation) row.querySelector('[data-error]').textContent=error.message || 'Could not delete. Try again.';
     if (error.code==='40001') refreshSoon();
   } finally {
     setMutationBusy(false);
     for (const button of row.querySelectorAll('button')) button.disabled=false;
   }
 }

 function position() {
   if (!panel.open) return;
   const anchor=bell.getBoundingClientRect(), view=window.visualViewport;
   const viewTop=view?.offsetTop || 0, viewHeight=view?.height || innerHeight;
   const center=anchor.left+anchor.width/2;
   const width=panel.offsetWidth;
   const left=(document.documentElement.clientWidth-width)/2;
   panel.style.setProperty('--notice-origin',Math.max(0,Math.min(width,center-left))+'px');
   const focused=document.activeElement;
   const editing=form.contains(focused) && focused.matches('input:not([type=hidden]), textarea');
   if (compose && compose.viewportWidth!==innerWidth) {
     compose.viewportWidth=innerWidth;
     compose.viewportHeight=Math.max(innerHeight,viewHeight);
   }
   const fullHeight=Math.max(innerHeight,compose?.viewportHeight || 0);
   // The mobile keyboard can shrink or pan the visual viewport independently of the layout.
   const keyboard=Boolean(compose && navigator.maxTouchPoints && view?.scale===1
     && (editing || panel.hasAttribute('data-keyboard')) && fullHeight-viewHeight>100);
   const bottomGap=keyboard?16:8;
   if (compose) {
     panel.style.setProperty('--editor-top',viewTop+'px');
     panel.style.setProperty('--editor-height',viewHeight+'px');
   }
   panel.toggleAttribute('data-keyboard',keyboard);
   panel.style.setProperty('--notice-top',(viewTop+8)+'px');
   panel.style.setProperty('--notice-bottom',Math.max(bottomGap,innerHeight-viewTop-viewHeight+bottomGap)+'px');
   panel.style.setProperty('--notice-room',(keyboard?Math.min(fullHeight*.75,viewHeight-8-bottomGap):viewHeight*.75)+'px');

   if (keyboard && editing) keepFieldVisible(focused);
 }
 function keepFieldVisible(field) {
   const visible=scroll.getBoundingClientRect();
   const input=field.getBoundingClientRect();
   const label=field.closest('label')?.getBoundingClientRect() || input;
   const target=label.height+12<=visible.height?label:input;
   const top=visible.top+6, bottom=visible.bottom-6;
   // Move the form scroller only, leaving the roster behind the dialog in place.
   if (target.top<top || target.height>bottom-top) scroll.scrollTop+=target.top-top;
   else if (target.bottom>bottom) scroll.scrollTop+=target.bottom-bottom;
 }
 function openNotices({id,cancelled=false,noticeId}={}) {
   clearTimeout(closingTimer);
   if (!panel.open) {
     panel.showModal();
     setTab('notices');
     find('announcement-info').hidden=true;
     bell.setAttribute('aria-expanded','true');
     position();
     panel.getBoundingClientRect();
   }
   panel.classList.add('is-visible');
   if (id) followAnnouncementLink({id,cancelled,noticeId});
   else markStockSeen().catch(()=>{});
 }
 function closeNotices() {
   if (mutationBusy) return;
   pendingLink=undefined;
   panel.classList.remove('is-visible');
   clearTimeout(closingTimer);
   closingTimer=setTimeout(()=>{
     if (compose) closeEditor();
     panel.close();
   },reduced.matches?0:305);
 }
 syncFeedLayout();
 bell.onclick=()=>openNotices();
 find('close').onclick=()=>requestExit(true);
 find('new').onclick=()=>openEditor();
 find('back').onclick=()=>requestExit();
 find('retry').onclick=()=>refreshSoon(0);
 form.addEventListener('input',()=>{
   find('form-error').textContent='';
   updatePublishButton();
 });
 form.addEventListener('click',event=>{
   const field=event.target;
   if (!field.matches('input[type="date"],input[type="time"]') || !field.showPicker) return;
   try { field.showPicker(); } catch { /* Keep native field interaction when the picker API is unavailable. */ }
 });
 form.addEventListener('focusin',()=>{
   cancelAnimationFrame(focusPositionFrame);
   focusPositionFrame=requestAnimationFrame(position);
 });
 for (const button of form.querySelectorAll('[data-kind]')) button.onclick=()=>{
   fields.kind.value=button.dataset.kind;
   find('form-error').textContent='';
   updateFields();
 };
 for (const [index,button] of tabs.entries()) {
   button.onclick=()=>{find('announcement-info').hidden=true;setTab(button.dataset.tab);};
   button.onkeydown=event=>{
     if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
     event.preventDefault();
     const next=tabs[event.key==='Home'?0:event.key==='End'?tabs.length-1:1-index];
     next.click();next.focus();
   };
 }
 panel.oncancel=event=>{
   event.preventDefault();
   if (mutationBusy) return;
   requestExit(!compose);
 };
 panel.onclose=()=>{ bell.setAttribute('aria-expanded','false'); bell.focus({preventScroll:true}); };
 // Use the backdrop as a dismiss target, without dismissing a gesture that began in the panel.
 let pressedBackdrop=false;
 panel.onpointerdown=event=>{pressedBackdrop=event.target===panel;};
 panel.onclick=event=>{if (pressedBackdrop && event.target===panel) requestExit(true);};
 window.addEventListener('resize',position);
 window.visualViewport?.addEventListener('resize',position);
 window.visualViewport?.addEventListener('scroll',position);
 document.addEventListener('visibilitychange',()=>{ if (!document.hidden) refreshSoon(); });
 window.addEventListener('online',()=>refreshSoon());
 window.addEventListener('storage',event=>{
   if (loaded && event.key===seenKey()) { loadReads(); updateBell(); renderNotices(); }
 });
 document.addEventListener('hub-liquor-seen',event=>{
   if (event.target===document && !markingStock) refreshSoon();
 });

 function deviceKey() {
   let key=read('hub-notice-device-key');
   if (!key) {
     key=crypto.randomUUID();
     save('hub-notice-device-key',key);
     if (read('hub-notice-device-key')!==key) throw Error('Allow device storage to enable notifications.');
   }
   return key;
 }
 async function bind(sub,remove=false) {
   const keys=sub.toJSON().keys;
   const {error}=await db.rpc('hub_set_push_device',{
     p_endpoint:sub.endpoint,p_key:deviceKey(),p_p256dh:keys.p256dh,p_auth:keys.auth,p_remove:remove
   });
   if (error) throw Error(error.message);
 }
 function pushLabel(value) {
   find('push-label').textContent=value==='retry'?'Retry phone notifications'
     :value?'Turn off phone notifications':'Enable phone notifications';
 }
 function syncPushRole() {
   if (!supported) return;
   const version=generation;
   pushQueue=pushQueue.catch(()=>{}).then(async()=>{
     const reg=await worker;
     if (version!==generation || !reg) return;
     reg.active?.postMessage({type:'notification-role',admin});
     if (pushBusy) return;
     const sub=await reg.pushManager.getSubscription();
     if (sub) await bind(sub);
     if (version===generation) { pushLabel(!!sub); pushStatus.textContent=''; }
   }).catch(()=>{
     if (version===generation) {
       pushLabel('retry');
       pushStatus.textContent='Phone notifications could not sync.';
     }
   });
 }
 if (!supported) {
   push.disabled=true;
   pushStatus.textContent='On a supported phone, add Staff Hub to your Home Screen and open it there.';
 } else {
   worker.then(reg=>{
     if (reg) return;
     push.disabled=true;
     pushStatus.textContent='Phone notifications are unavailable on this device.';
   });
   navigator.serviceWorker.addEventListener('message',event=>{
     if (event.data?.type==='open-liquor-notice') openNotices();
     if (event.data?.type==='open-announcement') openNotices({id:event.data.id,cancelled:event.data.cancelled,noticeId:event.data.noticeId});
   });
   navigator.serviceWorker.addEventListener('controllerchange',updateBell);
 }
 push.onclick=async()=>{
   if (pushBusy) return;
   pushBusy=true; push.disabled=true; pushStatus.textContent='';
   try {
     if (Notification.permission==='default' && await Notification.requestPermission()!=='granted')
       throw Error('Notification permission was not granted.');
     if (Notification.permission==='denied') throw Error('Allow notifications in device settings.');
     const reg=await worker;
     if (!reg) throw Error('Phone notifications are unavailable on this device.');
     let sub=await reg.pushManager.getSubscription();
     if (sub) {
       if (find('push-label').textContent==='Retry phone notifications') {
         await bind(sub); pushLabel(true); return;
       }
       await bind(sub,true);
       await sub.unsubscribe();
       if (await reg.pushManager.getSubscription()) {
         pushLabel('retry');
         throw Error('The device subscription could not be removed.');
       }
       pushLabel(false);return;
     }
     const response=await fetch(SUPABASE_URL+'/functions/v1/hub-notifications');
     if (!response.ok) throw Error('Could not connect to the notification service.');
     const {publicKey}=await response.json();
     const bytes=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
     sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
     try { await bind(sub); } catch (error) { await sub.unsubscribe(); throw error; }
     reg.active?.postMessage({type:'notification-role',admin});
     pushLabel(true);
   } catch (error) {
     pushStatus.textContent=error.message || 'Phone notifications could not be updated.';
   } finally { pushBusy=false; push.disabled=false; }
 };

 db.auth.onAuthStateChange((_event,session)=>changeSession(session?.user.id || ''));
 const url=new URL(location.href);
 const id=url.searchParams.get('announcement');
 const cancelled=url.searchParams.get('cancelled')==='1';
 const noticeId=url.searchParams.get('notice');
 if (url.searchParams.has('liquorNotice') || id) {
   for (const key of ['liquorNotice','announcement','cancelled','notice']) url.searchParams.delete(key);
   try { history.replaceState(history.state,'',url); } catch {}
   openNotices({id,cancelled,noticeId});
 }
})();
