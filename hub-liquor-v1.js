(() => {
 const button = document.getElementById('liquorButton');
 const dialog = document.getElementById('liquorStock');
 const find = name => dialog.querySelector(`[data-${name}]`);
 const [form, codeInput, list, tabs, pager, footer, status] =
   ['code-form', 'code-input', 'items', 'tabs', 'pagination', 'footer', 'stock-status'].map(find);
 const codeKey = 'staff-hub-liquor-code';
 const pageSize = 5;
 const selected = new Set();
 let accessCode = '';
 try { accessCode = sessionStorage.getItem(codeKey) || ''; } catch {}
 let items = [], page = 0, category = 'Beer', manager = false, ready = false, busy = false;
 let sessionId, generation = 0, request = 0, pendingReport;

 function saveCode(code) {
   accessCode = code;
   try {
     if (code) sessionStorage.setItem(codeKey, code);
     else sessionStorage.removeItem(codeKey);
   } catch {}
 }

 function position() {
   const bounds = button.getBoundingClientRect();
   const width = Math.min(370, document.documentElement.clientWidth - 16);
   const center = bounds.left + bounds.width / 2;
   const left = Math.max(8, Math.min(center - width * .65, document.documentElement.clientWidth - width - 8));
   dialog.style.setProperty('--liquor-left', `${left}px`);
   dialog.style.setProperty('--liquor-top', `${Math.max(8, bounds.bottom + 6)}px`);
   dialog.style.setProperty('--liquor-arrow', `${center - left}px`);
 }

 function glass(beer) {
   const ns = 'http://www.w3.org/2000/svg';
   const svg = document.createElementNS(ns, 'svg');
   svg.setAttribute('viewBox', '0 0 24 24');
   svg.setAttribute('aria-hidden', 'true');
   const path = document.createElementNS(ns, 'path');
   path.setAttribute('d', beer ? 'M5 5h11v15H5zM16 7h3a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-3M9 9v7m3-7v7' : 'M7 3h10l1 5a6 6 0 1 1-12 0zM6 9h12m-6 5v7m-4 0h8');
   svg.append(path);
   return svg;
 }

 function itemRow(item) {
   const row = document.createElement('li');
   row.className = 'liquor-item';
   const info = document.createElement('div');
   info.className = 'liquor-item-info';
   const name = document.createElement('span');
   name.textContent = item.name;
   if (!manager && item.notice) {
     const receipt = document.createElement('small');
     receipt.textContent = item.seen ? '✓✓ Seen by manager' : 'Manager notified';
     receipt.classList.toggle('seen', item.seen);
     name.append(receipt);
   }
   if (!manager) info.append(glass(item.category === 'Beer'));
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
     restore.onclick = () => restock([item]);
     row.append(restore);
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
   find('selected').textContent = selected.size ? `${selected.size} selected` : '';
   find('notify').disabled = busy || selected.size === 0;
 }

 function render() {
   const shortages = items.filter(item => item.notice);
   const unread = shortages.some(item => !item.seen);
   button.classList.toggle('has-shortages', manager ? unread : shortages.length > 0);
   button.setAttribute('aria-label', shortages.length ? `Liquor Stock, ${shortages.length} out of stock` : 'Liquor Stock');
   form.hidden = ready || manager;
   find('subtitle').textContent = manager ? `${shortages.length} out of stock` : 'Select items that are out of stock';
   tabs.hidden = !ready || manager;
   list.hidden = !ready;
   footer.hidden = !ready || manager;
   find('restock-all').hidden = !ready || manager || !shortages.length;
   find('restock-all').disabled = busy;
   find('mark-seen').hidden = !ready || !manager || !unread;
   find('mark-seen').disabled = busy;
   find('rotate').hidden = !ready || !manager;
   find('rotate').disabled = busy;
   find('staff-lock').hidden = !ready || manager;
   find('staff-lock').disabled = busy;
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
   pager.hidden = !ready || pages === 1;
   find('page-label').textContent = `Page ${page + 1} of ${pages}`;
   find('prev').disabled = page === 0;
   find('next').disabled = page === pages - 1;
   updateFooter();
 }

 async function refresh({unlock = false, quiet = false} = {}) {
   const ticket = ++request, owner = generation;
   try {
     const {data, error} = await db.rpc('hub_liquor_stock', {p_code: accessCode || null});
     if (owner !== generation || ticket !== request) return;
     if (error) throw error;
     const changed = !ready || manager !== data.manager || JSON.stringify(items) !== JSON.stringify(data.items);
     manager = data.manager;
     items = data.items;
     ready = true;
     const available = new Set(items.filter(item => !item.notice).map(item => item.id));
     for (const id of selected) if (!available.has(id)) selected.delete(id);
     if (changed) render();
     if (unlock) status.textContent = '';
   } catch (error) {
     if (owner !== generation || ticket !== request) return;
     if (error.code === '42501') {
       if (accessCode || unlock) status.textContent = 'Enter the current employee access code.';
       saveCode('');
       ready = false;
       manager = false;
       items = [];
       selected.clear();
       pendingReport = undefined;
       render();
     } else if (!quiet) status.textContent = 'Stock could not be loaded. Please try again.';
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

 function restock(targets) {
   if (!targets.length || busy || manager) return;
   const prompt = targets.length === 1 ? `Confirm ${targets[0].name} is back in stock?` : `Confirm all ${targets.length} outstanding items are back in stock?`;
   if (!window.confirm(prompt)) return;
   const expected = Object.fromEntries(targets.map(item => [item.id, item.notice]));
   change('hub_liquor_restock', {p_code: accessCode, p_expected: expected}, count => {
     status.textContent = count ? `${count} ${count === 1 ? 'item' : 'items'} back in stock.` : 'These reports are no longer current.';
   });
 }

 find('notify').onclick = () => {
   if (!selected.size || busy || manager) return;
   const ids = [...selected].sort((a, b) => a - b);
   if (pendingReport?.ids.join(',') !== ids.join(',')) pendingReport = {ids, key: crypto.randomUUID()};
   change('hub_liquor_report', {p_code: accessCode, p_items: ids, p_request: pendingReport.key}, count => {
     pendingReport = undefined;
     selected.clear();
     status.textContent = count ? 'Manager notified.' : 'No new shortages to report.';
   });
 };
 find('restock-all').onclick = () => restock(items.filter(item => item.notice));
 find('mark-seen').onclick = () => {
   const notices = [...new Set(items.filter(item => !item.seen).map(item => item.notice))];
   change('hub_liquor_mark_seen', {p_notices: notices}, () => {
     status.textContent = 'Marked as read.';
     document.dispatchEvent(new Event('hub-liquor-seen'));
   });
 };
 find('rotate').onclick = () => {
   if (!manager || !window.confirm('Generate a new employee access code? Any previous code will stop working.')) return;
   change('hub_liquor_rotate_code', {}, code => {
     if (!dialog.open) return;
     find('code-output').value = code;
     find('code-result').hidden = false;
     find('code-output').select();
   });
 };
 find('copy-code').onclick = async () => {
   const output = find('code-output');
   try { await navigator.clipboard.writeText(output.value); status.textContent = 'Access code copied.'; }
   catch { output.select(); status.textContent = 'Copy the selected access code.'; }
 };
 find('staff-lock').onclick = () => {
   saveCode('');
   status.textContent = '';
   refresh();
 };
 form.onsubmit = async event => {
   event.preventDefault();
   const submit = form.querySelector('button');
   submit.disabled = true;
   saveCode(codeInput.value.trim());
   codeInput.value = '';
   try { await refresh({unlock: true}); }
   finally { submit.disabled = false; }
 };
 tabs.onclick = event => {
   const tab = event.target.closest('[data-category]');
   if (!tab) return;
   category = tab.dataset.category;
   page = 0;
   render();
 };
 find('prev').onclick = () => { page -= 1; render(); };
 find('next').onclick = () => { page += 1; render(); };
 button.onclick = () => {
   position();
   dialog.showModal();
   button.setAttribute('aria-expanded', 'true');
   if (!busy) refresh();
 };
 find('close').onclick = () => dialog.close();
 dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
 dialog.addEventListener('close', () => {
   button.setAttribute('aria-expanded', 'false');
   find('code-output').value = '';
   find('code-result').hidden = true;
   button.focus();
 });
 window.addEventListener('resize', () => { if (dialog.open) position(); });
 function sync() {
   if (!document.hidden && !busy && (ready || dialog.open || sessionId || accessCode)) refresh({quiet: true});
 }
 document.addEventListener('visibilitychange', sync);
 document.addEventListener('hub-liquor-seen', sync);
 setInterval(sync, 20000);
 db.auth.onAuthStateChange((event, session) => {
   const next = session?.user.id || '';
   if (next === sessionId) return;
   sessionId = next;
   generation += 1;
   items = [];
   manager = ready = busy = false;
   selected.clear();
   pendingReport = undefined;
   find('code-output').value = '';
   find('code-result').hidden = true;
   render();
   setTimeout(sync, 0);
 });
 render();
})();
