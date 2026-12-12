(() => {
 const button = document.getElementById('liquorButton');
 const dialog = document.getElementById('liquorStock');
 const find = name => dialog.querySelector(`[data-${name}]`);
 const [list, tabs, pager, footer, status] = ['items', 'tabs', 'pagination', 'footer', 'stock-status'].map(find);
 const [content, confirmation, cancelConfirm, submitConfirm] = ['stock-content', 'stock-confirm', 'stock-confirm-cancel', 'stock-confirm-submit'].map(find);
 const loadError = 'Stock could not be loaded. Please try again.';
 const pageSize = 5;
 const selected = new Set();
 try { sessionStorage.removeItem('staff-hub-liquor-code'); } catch {}
 let items = [], page = 0, category = 'Beer', manager = false, ready = false, busy = false;
 let sessionId, generation = 0, request = 0, pendingReport, pendingRestock;

 function position() {
   const bounds = button.getBoundingClientRect();
   const width = Math.min(370, document.documentElement.clientWidth - 16);
   const center = bounds.left + bounds.width / 2;
   const left = Math.max(8, Math.min(center - width * .65, document.documentElement.clientWidth - width - 8));
   dialog.style.setProperty('--liquor-left', `${left}px`);
   dialog.style.setProperty('--liquor-top', `${Math.max(8, bounds.bottom + 6)}px`);
   dialog.style.setProperty('--liquor-arrow', `${center - left}px`);
 }

 function receiptIcon(seen) {
   const ns = 'http://www.w3.org/2000/svg';
   const svg = document.createElementNS(ns, 'svg');
   svg.setAttribute('viewBox', '0 0 24 24');
   svg.setAttribute('role', 'img');
   svg.setAttribute('aria-label', seen ? 'Seen by manager' : 'Manager notified');
   svg.classList.add('liquor-receipt');
   if (seen) svg.classList.add('seen');
   const title = document.createElementNS(ns, 'title');
   title.textContent = seen ? 'Seen by manager' : 'Manager notified';
   const path = document.createElementNS(ns, 'path');
   path.setAttribute('d', seen ? 'm2 12 4 4 8-9m-3 9 2 2 9-10' : 'm4 12 5 5 11-11');
   svg.append(title, path);
   return svg;
 }

 function itemRow(item) {
   const row = document.createElement('li');
   row.className = 'liquor-item';
   const info = document.createElement('div');
   info.className = 'liquor-item-info';
   const name = document.createElement('span');
   name.textContent = item.name;
   info.append(name);
   row.append(info);
   if (manager) return row;
   if (item.notice) {
     const restore = document.createElement('button');
     restore.type = 'button';
     restore.className = 'liquor-out';
     restore.textContent = 'Out of stock';
     restore.setAttribute('aria-label', `Restock ${item.name}`);
     restore.disabled = busy;
     restore.onclick = () => restock([item], restore);
     const right = document.createElement('div');
     right.className = 'liquor-item-actions';
     const receipt = receiptIcon(item.seen);
     if (item.seen) {
       const caption = document.createElement('small');
       caption.className = 'liquor-seen-caption';
       receipt.setAttribute('aria-hidden', 'true');
       caption.append(receipt, 'Seen by manager');
       info.append(caption);
     } else {
       right.append(receipt);
     }
     right.append(restore);
     row.append(right);
   } else {
     const checkbox = document.createElement('input');
     checkbox.type = 'checkbox';
     checkbox.checked = selected.has(item.id);
     checkbox.disabled = busy;
     checkbox.setAttribute('aria-label', `Report ${item.name} out of stock`);
     checkbox.onchange = () => {
       if (checkbox.checked) selected.add(item.id);
       else selected.delete(item.id);
       updateFooter();
     };
     row.append(checkbox);
   }
   return row;
 }

 function updateFooter() {
   const count = selected.size ? `${selected.size} selected` : '';
   find('selected').textContent = count;
   const notify = find('notify');
   notify.textContent = count ? `Notify Manager · ${count}` : 'Notify Manager';
   notify.disabled = busy || selected.size === 0;
 }

 function render() {
   const shortages = items.filter(item => item.notice);
   const unread = shortages.some(item => !item.seen);
   button.classList.toggle('has-shortages', manager ? unread : shortages.length > 0);
   button.setAttribute('aria-label', shortages.length ? `Liquor Stock, ${shortages.length} out of stock` : 'Liquor Stock');
   find('subtitle').hidden = !ready || !manager;
   find('subtitle').textContent = manager ? `${shortages.length} out of stock` : '';
   tabs.hidden = !ready || manager;
   list.hidden = !ready;
   footer.hidden = !ready || manager;
   find('restock-all').hidden = !ready || manager || !shortages.length;
   find('restock-all').disabled = busy;
   find('mark-seen').hidden = !ready || !manager || !unread;
   find('mark-seen').disabled = busy;
   for (const tab of tabs.querySelectorAll('[data-category]')) {
     tab.setAttribute('aria-pressed', String(tab.dataset.category === category));
     tab.querySelector('span').hidden = !shortages.some(item => item.category === tab.dataset.category);
   }
   const visible = manager ? shortages : items.filter(item => item.category === category);
   const pages = Math.max(1, Math.ceil(visible.length / pageSize));
   page = Math.min(page, pages - 1);
   list.replaceChildren(...visible.slice(page * pageSize, (page + 1) * pageSize).map(itemRow));
   if (ready && manager && !visible.length) {
     const empty = document.createElement('li');
     empty.textContent = 'All items in stock.';
     list.append(empty);
   }
   pager.hidden = !ready;
   pager.classList.toggle('is-single-page', pages === 1);
   find('page-label').textContent = `${page + 1} / ${pages}`;
   find('prev').disabled = page === 0;
   find('next').disabled = page === pages - 1;
   updateFooter();
 }

 async function refresh({quiet = false} = {}) {
   const ticket = ++request, owner = generation;
   try {
     const {data, error} = await db.rpc('hub_liquor_stock');
     if (owner !== generation || ticket !== request) return;
     if (error) throw error;
     const changed = !ready || manager !== data.manager || JSON.stringify(items) !== JSON.stringify(data.items);
     manager = data.manager;
     items = data.items;
     ready = true;
     const available = new Set(items.filter(item => !item.notice).map(item => item.id));
     for (const id of selected) if (!available.has(id)) selected.delete(id);
     if (changed) render();
     if (status.textContent === loadError || status.textContent === 'Loading stock…') status.textContent = '';
   } catch {
     if (owner !== generation || ticket !== request) return;
     if (!quiet || dialog.open) status.textContent = loadError;
   }
 }

 async function change(rpc, args, message) {
   if (busy || !ready) return;
   const owner = generation;
   busy = true;
   ++request;
   status.textContent = '';
   render();
   try {
     const {data, error} = await db.rpc(rpc, args);
     if (owner !== generation) return;
     if (error) throw error;
     message(data);
     await refresh();
   } catch (error) {
     if (owner !== generation) return;
     status.textContent = 'Stock could not be updated. Please try again.';
     if (error.code === '42501') await refresh();
   } finally {
     if (owner === generation) { busy = false; render(); }
   }
 }

 function restock(targets, trigger) {
   if (!targets.length || busy || manager || pendingRestock) return;
   pendingRestock = {
     expected: Object.fromEntries(targets.map(item => [item.id, item.notice])),
     trigger
   };
   find('stock-confirm-message').textContent = targets.length === 1
     ? `Mark ${targets[0].name} as restocked?`
     : `Mark all ${targets.length} items as restocked?`;
   confirmation.hidden = false;
   content.inert = true;
   cancelConfirm.focus({preventScroll:true});
 }
 function clearRestockConfirmation(restoreFocus = false) {
   const trigger = pendingRestock?.trigger;
   pendingRestock = undefined;
   content.inert = false;
   confirmation.hidden = true;
   if (restoreFocus) (trigger?.isConnected && dialog.contains(trigger) ? trigger : find('close')).focus({preventScroll:true});
 }
 cancelConfirm.onclick = () => clearRestockConfirmation(true);
 submitConfirm.onclick = () => {
   const expected = pendingRestock?.expected;
   clearRestockConfirmation();
   if (!expected || manager || !dialog.open) return;
   find('close').focus({preventScroll:true});
   change('hub_liquor_restock', {p_code: null, p_expected: expected}, count => {
     status.textContent = count ? `${count} ${count === 1 ? 'item' : 'items'} back in stock.` : 'These reports are no longer current.';
   });
 };

 find('notify').onclick = () => {
   if (!selected.size || busy || manager) return;
   const ids = [...selected].sort((a, b) => a - b);
   if (pendingReport?.ids.join(',') !== ids.join(',')) pendingReport = {ids, key: crypto.randomUUID()};
   change('hub_liquor_report', {p_code: null, p_items: ids, p_request: pendingReport.key}, count => {
     pendingReport = undefined;
     selected.clear();
     status.textContent = count ? 'Manager notified.' : 'No new shortages to report.';
   });
 };
 find('restock-all').onclick = event => restock(items.filter(item => item.notice), event.currentTarget);
 find('mark-seen').onclick = () => {
   const notices = [...new Set(items.filter(item => !item.seen).map(item => item.notice))];
   change('hub_liquor_mark_seen', {p_notices: notices}, () => {
     status.textContent = 'Marked as read.';
     document.dispatchEvent(new Event('hub-liquor-seen'));
   });
 };
 let listFade;
 function navigate(nextCategory, nextPage) {
   if (category === nextCategory && page === nextPage) return;
   category = nextCategory;
   page = nextPage;
   render();
   list.scrollTop = 0;
   listFade?.cancel();
   if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
     listFade = list.animate([{opacity:0.8}, {opacity:1}], {duration:150, easing:'ease-out'});
   }
 }
 tabs.onclick = event => {
   const tab = event.target.closest('[data-category]');
   if (!tab) return;
   navigate(tab.dataset.category, 0);
 };
 find('prev').onclick = () => navigate(category, page - 1);
 find('next').onclick = () => navigate(category, page + 1);
 function trackPointer(event) {
   dialog.toggleAttribute('data-touch-input', event.pointerType === 'touch');
 }
 function clearTouchInput() {
   dialog.removeAttribute('data-touch-input');
 }
 button.addEventListener('pointerdown', trackPointer);
 dialog.addEventListener('pointerdown', trackPointer);
 button.addEventListener('keydown', clearTouchInput);
 dialog.addEventListener('keydown', clearTouchInput, true);
 button.onclick = () => {
   position();
   dialog.showModal();
   dialog.querySelector('h2').focus({preventScroll:true});
   button.setAttribute('aria-expanded', 'true');
   if (!ready) status.textContent = 'Loading stock…';
   if (!busy) refresh();
 };
 find('close').onclick = () => dialog.close();
 dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
 dialog.addEventListener('cancel', event => {
   if (!pendingRestock) return;
   event.preventDefault();
   clearRestockConfirmation(true);
 });
 dialog.addEventListener('close', () => {
   clearRestockConfirmation();
   clearTouchInput();
   button.setAttribute('aria-expanded', 'false');
   button.focus();
 });
 window.addEventListener('resize', () => { if (dialog.open) position(); });
 function sync() {
   if (!document.hidden && !busy) refresh({quiet: true});
 }
 document.addEventListener('visibilitychange', sync);
 document.addEventListener('hub-liquor-seen', sync);
 setInterval(() => { if (dialog.open) sync(); }, 20000);
 db.auth.onAuthStateChange((event, session) => {
   const next = session?.user.id || '';
   if (next === sessionId) return;
   sessionId = next;
   generation += 1;
   clearRestockConfirmation();
   items = [];
   manager = ready = busy = false;
   selected.clear();
   pendingReport = undefined;
   status.textContent = '';
   render();
   setTimeout(sync, 0);
 });
 render();
})();
