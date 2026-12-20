/* Elie & Sons — Store & Rentals (Store Manager). Stock by item and store, case requirements and the picking list of the day,
   rentals and their return with QC, purchase requests. Laid out like ERP 001 (cards, tiles, segmented buttons, pills).
   The server decides everything (reservations, shortages, QC before closing); this page shows the reason when something is refused.
   window.storeCasePanel(caseId, el) renders a case's store requirements, rentals and goods used inside any element (case page). */
'use strict';
(() => {
  const ST = { kind: '', reqView: 'day', day: null, rentView: 'out', prStatus: 'Open', meta: null };
  const W = () => can('store.write') && !ro();
  const QC = () => can('morgue.write') && !ro();
  const KIND = { coffin: 'Coffin', urn: 'Urn', consumable: 'Consumable', rental: 'Rental' };
  const today = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);
  const localIso = ms => ms ? new Date(ms + 4 * 3600e3).toISOString().slice(0, 16) : '';
  const num = v => v == null ? '—' : String(Math.round(v * 100) / 100);
  async function meta() { if (!ST.meta) ST.meta = await api('GET', '/api/store/meta'); return ST.meta; }
  const items = (kinds, all) => ST.meta.items.filter(i => (all || i.active) && (!kinds || kinds.includes(i.kind))).map(i => [i.id, i.name + ' · ' + T(KIND[i.kind])]);
  const locs = () => ST.meta.locations.map(l => [l.id, l.name]);
  const locName = id => { const l = ST.meta && ST.meta.locations.find(x => x.id === id); return l ? l.name : (id || '—'); };
  const itemName = id => { const i = ST.meta && ST.meta.items.find(x => x.id === id); return i ? i.name : id; };
  const people = () => (S.ref && S.ref.employees || []).filter(e => e.active !== 0).map(e => [e.id, e.name + (e.position ? ' · ' + e.position : '')]);
  const seg = (name, list, cur) => `<div class="fc-seg st-seg" data-stseg="${E(name)}">${list.map(([v, l, n]) => `<button type="button" class="${cur === v ? 'on' : ''}" data-v="${E(v)}">${E(T(l))}${n != null ? ` <span class="st-n">${E(n)}</span>` : ''}</button>`).join('')}</div>`;
  const tile = (k, v, d, cls) => `<div class="fc-tile ${cls || ''}"><div class="k">${E(T(k))}</div><div class="v">${E(v)}</div>${d ? `<div class="d">${E(T(d))}</div>` : ''}</div>`;
  const PILL = { Reserved: 'info', Short: 'bad', Picked: 'act', Issued: 'ok', Returned: 'ok', Out: 'act', Closed: 'ok', Open: 'warn', Ordered: 'info', Received: 'ok', 'In stock': 'ok', Damaged: 'bad' };
  const pill = s => `<span class="b ${PILL[s] || ''}">${E(T(s))}</span>`;
  const when = ms => ms ? E(fdt(ms)) : `<span class="muted">${E(T('As soon as possible'))}</span>`;
  const sbtn = (a, label, data, cls) => `<button type="button" class="btn sm ${cls || ''}" data-act="${a}"${Object.entries(data || {}).map(([k, v]) => ` data-${k}="${E(v)}"`).join('')}>${E(T(label))}</button>`;
  // segmented buttons of this module: a segment changes the page state, then the page is drawn again
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('.st-seg button'); if (!b) return; ST[b.parentNode.dataset.stseg] = b.dataset.v; refresh(); });

  /* ---------- Stock ---------- */
  PAGES.stock = async v => {
    await meta(); const d = await api('GET', '/api/store/stock' + (ST.kind ? '?kind=' + ST.kind : ''));
    const all = d.items, low = all.filter(i => i.reorder), held = all.reduce((t, i) => t + i.held, 0), short = all.filter(i => i.short > 0), order = all.filter(i => i.on_order > 0);
    v.innerHTML = `<div class="fc st">
      <div class="bar fc-head"><h3 style="margin:0">${E(T('Stock'))}</h3><div class="fc-pills">${d.locations.map(l => `<span class="fc-pill"><small>${E(T('Store'))}</small>${E(l.name)}</span>`).join('')}</div><span class="sp"></span>
        ${W() ? sbtn('stReceive', '+ Receive stock', {}, 'pri') + sbtn('stAdjust', 'Adjust / write off') + sbtn('stTransfer', 'Transfer') + sbtn('stCount', 'Stock count') : ''}</div>
      <div class="fc-tiles">${tile('Items', all.length)}${tile('At or below reorder level', low.length, low.slice(0, 3).map(i => i.name).join(', '), low.length ? 'bad' : '')}${tile('Short for cases', short.length, short.slice(0, 3).map(i => i.name + ' (' + num(i.short) + ')').join(', '), short.length ? 'bad' : '')}${tile('Held — damaged', num(held), 'Not available until repaired or written off')}${tile('On order', order.length)}</div>
      ${seg('kind', [['', 'All'], ['coffin', 'Coffins'], ['urn', 'Urns'], ['consumable', 'Consumables'], ['rental', 'Rentals']], ST.kind)}
      <div class="fc-card st-card">${tbl([['Item', i => `<button type="button" class="st-link" data-act="stItem" data-id="${E(i.id)}">${E(i.name)}</button><div class="note">${E(i.id)} · ${E(T(KIND[i.kind]))}</div>`],
        ...d.locations.map(l => [l.name, i => { const p = i.per.find(x => x.location_id === l.id) || {}; return `<b>${num(p.available)}</b> <span class="note">/ ${num(p.on_hand)} ${E(T('on hand'))}</span>`; }, 'r']),
        ['Reserved', i => num(i.reserved), 'r'], ['Held', i => i.held ? `<span class="b bad">${num(i.held)}</span>` : '0', 'r'], ['Available', i => `<b>${num(i.available)}</b>`, 'r'],
        ['Out on rental', i => i.kind === 'rental' ? num(i.out_on_rental) : '', 'r'], ['Reorder level', i => num(i.reorder_level), 'r'],
        ['', i => [i.reorder ? `<span class="b bad">${E(T('Reorder'))}</span>` : '', i.short ? `<span class="b warn">${E(T('Short'))} ${num(i.short)}</span>` : '', i.on_order ? `<span class="b info">${E(T('On order'))} ${num(i.on_order)}</span>` : ''].join(' ')]], all, { empty: 'No items.' })}</div>
      <p class="note">${E(T('Available = on hand − reserved for cases − held (damaged). Coffins are counted one by one by serial number.'))}</p></div>`;
  };
  ACT.stItem = async d => {
    try {
      await meta(); const i = await api('GET', '/api/store/items/' + encodeURIComponent(d.id));
      openModal(i.name, `<div class="fc st">
        <div class="fc-tiles">${tile('Type', T(KIND[i.kind]))}${tile('On hand', num(i.on_hand))}${tile('Reserved', num(i.reserved))}${tile('Held — damaged', num(i.held), null, i.held ? 'bad' : '')}${tile('Available', num(i.available), null, i.reorder ? 'bad' : '')}${tile('Unit cost', i.cost == null ? T('Not set') : rs(i.cost))}</div>
        ${tbl([['Store', p => E(locName(p.location_id))], ['On hand', p => num(p.on_hand), 'r'], ['Reserved', p => num(p.reserved), 'r'], ['Held', p => num(p.held), 'r'], ['Available', p => num(p.available), 'r'],
          ['', p => W() && p.held && i.kind !== 'coffin' ? sbtn('stHeld', 'Resolve damaged', { id: i.id, loc: p.location_id, n: p.held }) : '']], i.per)}
        ${i.kind === 'coffin' ? `<h4>${E(T('Coffins by serial number'))}</h4>${tbl([['Serial', 'serial'], ['Store', u => E(locName(u.location_id))], ['Status', u => pill(u.status)], ['Case', u => u.case_id ? caseLink(u.case_id) : '—'], ['Received', u => u.received_at ? E(fd(u.received_at)) : '—'],
          ['', u => !W() ? '' : u.status === 'In stock' || u.status === 'Reserved' ? sbtn('stDamaged', 'Mark damaged', { serial: u.serial }) : u.status === 'Damaged' ? sbtn('stRepaired', 'Back in stock', { serial: u.serial }) : '']], i.units, { empty: 'No coffins of this model.' })}` : ''}
        <h4>${E(T('Reserved for cases'))}</h4>${tbl([['Case', r => caseLink(r.case_id)], ['Qty', r => num(r.qty), 'r'], ['Short', r => r.short_qty ? `<span class="b bad">${num(r.short_qty)}</span>` : '0', 'r'], ['Needed by', r => when(r.needed_at)], ['Status', r => pill(r.status)]], i.requirements, { empty: 'Nothing reserved.' })}
        <h4>${E(T('Recent movements'))}</h4>${tbl([['When', m => E(fdt(m.at))], ['Movement', m => E(T(m.kind))], ['Store', m => E(locName(m.location_id))], ['Qty', m => (m.qty > 0 ? '+' : '') + num(m.qty), 'r'], ['Serial', m => E(m.serial || '')], ['Case', m => m.case_id ? caseLink(m.case_id) : ''], ['By', 'user'], ['Reason / reference', m => E([m.reason, m.ref].filter(Boolean).join(' · '))]], i.moves.slice(0, 40), { empty: 'No movements.' })}
        <div class="bar">${W() ? sbtn('stItemEdit', 'Item settings', { id: i.id }) : ''}<button class="btn" data-act="closeModal">${E(T('Close'))}</button></div></div>`);
      $('#modal .mbox').classList.add('wide');
    } catch (e) { fail(e); }
  };
  ACT.stItemEdit = async d => {
    await meta(); const i = ST.meta.items.find(x => x.id === d.id); if (!i) return;
    ask(T('Item settings') + ' — ' + i.name, [{ k: 'cost', l: T('Unit cost (Rs) — for the cost of goods used by a case'), t: 'number', v: i.cost }, { k: 'reorder_level', l: T('Reorder level'), t: 'number', v: i.reorder_level }, { k: 'active', l: T('Active'), t: 'check', v: !!i.active }, { k: 'reason', l: T('Reason for the change'), w: 'w2' }],
      T('Save'), b => api('PATCH', '/api/store/items/' + encodeURIComponent(i.id), b), { done: () => { ST.meta = null; toast(T('Saved.')); refresh(); } });
  };
  ACT.stReceive = async d => {
    await meta();
    ask(T('Receive stock'), [{ k: 'item_id', l: T('Item'), t: 'select', o: items(), v: d.item, req: true, w: 'w2' }, { k: 'location_id', l: T('Store'), t: 'select', o: locs(), v: 'MAIN', blank: false }, { k: 'qty', l: T('Quantity'), t: 'number', v: d.qty, req: true },
      { k: 'serials', l: T('Coffin serial numbers'), w: 'w2', help: T('Coffins only: one serial per coffin, separated by commas. Leave empty to number them automatically (CF-0001…).') },
      { k: 'ref', l: T('Delivery note / reference') }, { k: 'supplier', l: T('Supplier') }, d.pr ? { k: 'pr_id', l: T('Purchase request'), v: d.pr } : null],
      T('Receive'), b => api('POST', '/api/store/receipts', b), { done: r => { toast(T('Received') + ' — ' + r.ref + (r.serials.length ? ' · ' + r.serials.join(', ') : '')); refresh(); } });
  };
  ACT.stAdjust = async () => {
    await meta();
    ask(T('Adjust or write off stock'), [{ k: 'item_id', l: T('Item'), t: 'select', o: items(null, true), req: true, w: 'w2' }, { k: 'location_id', l: T('Store'), t: 'select', o: locs(), v: 'MAIN', blank: false },
      { k: 'kind', l: T('Type'), t: 'select', o: [['adjust', T('Adjustment (+ or −)')], ['write-off', T('Write-off')]], v: 'adjust', blank: false }, { k: 'qty', l: T('Quantity'), t: 'number', req: true, help: T('Adjustment: + adds, − removes. Write-off: the number of units removed.') },
      { k: 'from_held', l: T('Write off damaged (held) units'), t: 'check' }, { k: 'serials', l: T('Coffin serial numbers'), w: 'w2', help: T('Coffins only: the serial of each coffin taken out.') }, { k: 'reason', l: T('Reason'), req: true, w: 'w3' }],
      T('Post'), b => api('POST', '/api/store/adjustments', b), { ok: T('Stock updated.') });
  };
  ACT.stTransfer = async () => {
    await meta();
    ask(T('Transfer between stores'), [{ k: 'item_id', l: T('Item'), t: 'select', o: items(), req: true, w: 'w2' }, { k: 'from', l: T('From'), t: 'select', o: locs(), v: 'MAIN', blank: false }, { k: 'to', l: T('To'), t: 'select', o: locs(), v: 'MORTUARY', blank: false },
      { k: 'qty', l: T('Quantity'), t: 'number' }, { k: 'serials', l: T('Coffin serial numbers'), w: 'w2', help: T('Coffins only, instead of the quantity.') }, { k: 'reason', l: T('Note'), w: 'w3' }],
      T('Transfer'), b => api('POST', '/api/store/transfers', b), { ok: T('Transferred.') });
  };
  ACT.stHeld = d => ask(T('Resolve damaged stock') + ' — ' + itemName(d.id), [{ k: 'outcome', l: T('Outcome'), t: 'select', o: [['Repaired', T('Repaired — back in use')], ['Written off', T('Written off')]], req: true }, { k: 'qty', l: T('Quantity'), t: 'number', v: d.n, req: true }, { k: 'reason', l: T('Reason'), req: true, w: 'w3' }],
    T('Save'), b => api('POST', '/api/store/held/resolve', Object.assign(b, { item_id: d.id, location_id: d.loc })), { ok: T('Saved.') });
  ACT.stDamaged = d => ask(T('Coffin damaged') + ' — ' + d.serial, [{ k: 'reason', l: T('What is wrong'), req: true, w: 'w3', help: T('If the coffin is reserved for a case, another coffin of the same model is reserved instead when there is one.') }],
    T('Mark damaged'), b => api('POST', '/api/store/coffins/' + encodeURIComponent(d.serial) + '/status', Object.assign(b, { status: 'Damaged' })), { ok: T('Saved.') });
  ACT.stRepaired = d => ask(T('Coffin back in stock') + ' — ' + d.serial, [{ k: 'reason', l: T('Repair done'), req: true, w: 'w3' }],
    T('Back in stock'), b => api('POST', '/api/store/coffins/' + encodeURIComponent(d.serial) + '/status', Object.assign(b, { status: 'In stock' })), { ok: T('Saved.') });
  ACT.stCount = async () => {
    await meta(); const s = await api('GET', '/api/store/stock'), list = s.items.filter(i => i.kind !== 'coffin');
    const draw = loc => `<form id="stCountF" class="fc st"><div class="fg"><label class="f">${E(T('Store'))}<select name="location_id" id="stCountLoc">${locs().map(l => opt(l[0], l[1], loc)).join('')}</select></label><label class="f w2">${E(T('Reason'))} *<input name="reason" required value="${E(T('Periodic stock count'))}"></label></div>
      <div class="tw"><table><thead><tr><th>${E(T('Item'))}</th><th class="r">${E(T('System'))}</th><th class="r">${E(T('Counted'))}</th></tr></thead><tbody>${list.map(i => { const p = i.per.find(x => x.location_id === loc) || { on_hand: 0 }; return `<tr><td>${E(i.name)}</td><td class="r">${num(p.on_hand)}</td><td class="r"><input class="st-cnt" type="number" min="0" step="any" data-item="${E(i.id)}" placeholder="${num(p.on_hand)}"></td></tr>`; }).join('')}</tbody></table></div>
      <p class="note">${E(T('Enter only the items you counted. Coffins are checked by serial number (Adjust / write off).'))}</p><p class="err" id="stCountErr"></p><div class="bar"><button class="btn pri" type="submit">${E(T('Post the count'))}</button><button class="btn" type="button" data-act="closeModal">${E(T('Cancel'))}</button></div></form>`;
    const wire = loc => {
      $('#mBody').innerHTML = draw(loc); $('#stCountLoc').onchange = e => wire(e.target.value);
      $('#stCountF').onsubmit = async ev => {
        ev.preventDefault(); const f = ev.target, lines = [...f.querySelectorAll('.st-cnt')].filter(x => x.value !== '').map(x => ({ item_id: x.dataset.item, counted: Number(x.value) }));
        try {
          const r = await api('POST', '/api/store/counts', { location_id: f.location_id.value, reason: f.reason.value, lines });
          $('#mBody').innerHTML = `<h4>${E(T('Variance report'))} — ${E(r.ref)}</h4>${tbl([['Item', 'item'], ['System', x => num(x.system), 'r'], ['Counted', x => num(x.counted), 'r'], ['Variance', x => x.variance ? `<b class="${x.variance < 0 ? 'st-neg' : ''}">${x.variance > 0 ? '+' : ''}${num(x.variance)}</b>` : '0', 'r']], r.report)}<div class="bar"><button class="btn" data-act="closeModal">${E(T('Close'))}</button></div>`;
          S.stale = true;
        } catch (e) { $('#stCountErr').textContent = errText(e); }
      };
    };
    openModal(T('Stock count'), ''); $('#modal .mbox').classList.add('wide'); wire('MAIN');
  };

  /* ---------- Case requirements and picking list ---------- */
  const reqActions = r => {
    if (!W()) return '';
    const b = [];
    if (r.status === 'Reserved') b.push(sbtn('stPick', 'Pick', { id: r.id, qty: r.qty, kind: r.kind, serial: r.serials[0] || '' }, 'pri'));
    if (r.status === 'Picked') b.push(sbtn('stIssue', 'Issue', { id: r.id, kind: r.kind, place: r.place || '', at: r.needed_at || '' }, 'pri'));
    if (r.status === 'Issued' && r.kind !== 'rental') b.push(sbtn('stReturnReq', 'Return', { id: r.id, left: r.issued_qty - r.returned_qty }));
    if (['Reserved', 'Short', 'Picked'].includes(r.status)) b.push(sbtn('stCancel', 'Cancel', { id: r.id }));
    return `<span class="st-noprint">${b.join(' ')}</span>`;
  };
  const reqTable = (rows, empty) => tbl([['Item', r => `<b>${E(r.item)}</b>${r.note ? `<div class="note">${E(r.note)}</div>` : ''}`], ['Qty', r => num(r.qty) + ' ' + E(r.unit || '') + (r.short_qty ? ` <span class="b bad">${E(T('short'))} ${num(r.short_qty)}</span>` : ''), 'r'],
    ['Store', r => E(r.location || '—')], ['Serial', r => E(r.serials.join(', ') || '')], ['Needed by', r => when(r.needed_at)], ['Place', r => E(r.place || '—')],
    ['Status', r => pill(r.status) + (r.status === 'Short' && r.expected_at ? `<div class="note">${E(T('Expected'))} ${E(fd(r.expected_at))}</div>` : '') + (r.collected_name ? `<div class="note">${E(T('Collected by'))} ${E(r.collected_name)}</div>` : '')],
    ['', reqActions]], rows, { empty: empty || 'No requirements.' });
  PAGES.requirements = async (v, arg) => {
    await meta();
    if (arg) {
      v.innerHTML = `<div class="fc st"><div class="bar"><a class="btn" href="#/store/requirements">← ${E(T('Case requirements'))}</a><h3 style="margin:0">${E(T('Case'))} ${caseLink(arg)}</h3></div><div id="stCaseBox"></div></div>`;
      return window.storeCasePanel(arg, $('#stCaseBox'), { full: true });
    }
    const day = ST.day || today();
    let body;
    if (ST.reqView === 'case') {
      const list = await api('GET', '/api/store/cases');
      body = `<div class="fc-card st-card">${tbl([['Case', x => caseLink(x.case_id)], ['Service', x => E(x.case && x.case.service_type || '—')], ['First needed', x => when(x.first_needed)], ['Lines', x => num(x.n), 'r'],
        ['Short', x => x.short ? `<span class="b bad">${x.short}</span>` : '0', 'r'], ['To pick', x => num(x.reserved), 'r'], ['Picked', x => num(x.picked), 'r'], ['Issued', x => num(x.issued), 'r'],
        ['Rentals open', x => num(x.rentals_open), 'r'], ['', x => x.unack ? `<span class="b warn">${E(T('To acknowledge'))}</span>` : `<span class="b ok">${E(T('Acknowledged'))}</span>`]], list, { go: x => '#/store/requirements/' + x.case_id, empty: 'No case has store requirements yet.' })}</div>`;
    } else {
      const pl = await api('GET', '/api/store/picking?date=' + day);
      body = `<div class="st-print-head"><h2>${E(T('Picking list'))} — ${E(fd(day))}</h2><p class="note">${E(T('Printed'))} ${E(fdt(Date.now()))} · ${E(S.me.username)}</p></div>
        ${pl.cases.length ? pl.cases.map(c => `<div class="fc-card st-card st-pick"><div class="bar"><h3 style="margin:0">${caseLink(c.id)}</h3><span class="fc-pill"><small>${E(T('Service'))}</small>${E(c.service_type || '—')}</span><span class="fc-pill"><small>${E(T('Funeral'))}</small>${c.funeral_at ? E(fdt(c.funeral_at)) : '—'}</span><span class="sp"></span><a class="btn sm st-noprint" href="#/store/requirements/${E(c.id)}">${E(T('Open the case'))}</a></div>
          ${reqTable(c.lines)}<div class="st-sign"><span>${E(T('Picked by'))} ________________</span><span>${E(T('Collected by'))} ________________</span><span>${E(T('Time'))} ________</span></div></div>`).join('') : `<div class="fc-card"><p class="muted">${E(T('Nothing to pick for this day.'))}</p></div>`}`;
    }
    v.innerHTML = `<div class="fc st"><div class="bar fc-head st-noprint"><h3 style="margin:0">${E(T('Case requirements'))}</h3>${seg('reqView', [['day', 'Picking list by day'], ['case', 'By case']], ST.reqView)}<span class="sp"></span>
      ${ST.reqView === 'day' ? `<label class="fc-pill"><small>${E(T('Day'))}</small><input type="date" id="stDay" value="${E(day)}"></label><button class="btn" data-act="stPrint">${E(T('Print'))}</button>` : ''}</div>
      ${ST.reqView === 'day' ? `<p class="note st-noprint">${E(T('Items for the day, items overdue and items needed as soon as possible (no time set). Reserve → pick and stage → issue to the driver, who acknowledges collection.'))}</p>` : ''}${body}</div>`;
    const di = $('#stDay'); if (di) di.onchange = e => { ST.day = e.target.value; refresh(); };
  };
  ACT.stPrint = () => window.print();
  ACT.stPick = d => {
    const list = [{ k: 'qty', l: T('Quantity picked'), t: 'number', v: d.qty, req: true, help: T('Must match the quantity reserved. Record damaged or missing stock first if it does not.') }];
    if (d.kind === 'coffin') list.push({ k: 'serial', l: T('Coffin serial picked'), v: d.serial, help: T('Another coffin of the same model in the same store may be picked instead.') });
    ask(T('Pick and stage'), list, T('Picked'), b => api('POST', '/api/store/requirements/' + d.id + '/pick', b), { ok: T('Picked and staged.') });
  };
  ACT.stIssue = d => {
    const list = [{ k: 'collected_by', l: T('Collected by (driver or team member)'), t: 'select', o: people(), req: true, w: 'w2' }, { k: 'destination', l: T('Destination'), v: d.place, w: 'w2' }];
    if (d.kind === 'rental') list.push({ k: 'condition_out', l: T('Condition at issue'), req: true, v: T('Good'), w: 'w2' }, { k: 'expected_return', l: T('Expected back'), t: 'datetime', v: localIso((Number(d.at) || Date.now()) + 864e5) });
    ask(T('Issue — the driver acknowledges collection'), list, T('Issue'), b => api('POST', '/api/store/requirements/' + d.id + '/issue', b), { ok: T('Issued.') });
  };
  ACT.stReturnReq = d => ask(T('Return to the store'), [{ k: 'qty', l: T('Quantity returned'), t: 'number', v: d.left, req: true }, { k: 'reason', l: T('Reason (unused, wrong item…)'), req: true, w: 'w2' }],
    T('Return'), b => api('POST', '/api/store/requirements/' + d.id + '/return', b), { ok: T('Returned to stock.') });
  ACT.stCancel = d => ask(T('Cancel the requirement'), [{ k: 'reason', l: T('Reason'), req: true, w: 'w3', help: T('What was reserved goes back to available stock (and to any case that is short of it).') }],
    T('Cancel the requirement'), b => api('POST', '/api/store/requirements/' + d.id + '/cancel', b), { ok: T('Cancelled.') });
  ACT.stAck = d => act(api('POST', '/api/store/cases/' + encodeURIComponent(d.case) + '/ack', {}), T('Requirements acknowledged.'));
  ACT.stAddReq = async d => {
    await meta();
    ask(T('Add a store item to the case'), [{ k: 'item_id', l: T('Item'), t: 'select', o: items(), req: true, w: 'w2' }, { k: 'qty', l: T('Quantity'), t: 'number', v: 1, req: true }, { k: 'needed_at', l: T('Needed by'), t: 'datetime' }, { k: 'place', l: T('Place'), w: 'w2' }, { k: 'note', l: T('Note'), w: 'w3' }],
      T('Add'), b => api('POST', '/api/store/requirements', Object.assign(b, { case_id: d.case })), { ok: T('Added and reserved.') });
  };
  ACT.stConsume = async d => {
    await meta();
    ask(T('Post consumption to the case'), [{ k: 'item_id', l: T('Item'), t: 'select', o: items(['consumable', 'urn']), req: true, w: 'w2' }, { k: 'qty', l: T('Quantity used'), t: 'number', v: 1, req: true }, { k: 'location_id', l: T('Taken from'), t: 'select', o: locs(), v: 'MORTUARY', blank: false }, { k: 'note', l: T('Note'), w: 'w3' }],
      T('Post'), b => api('POST', '/api/store/cases/' + encodeURIComponent(d.case) + '/consume', b), { ok: T('Posted to the case.') });
  };

  /* ---------- Rentals ---------- */
  function rentalTable(rows, inCase) {
    return tbl([['Rental', 'id'], ...(inCase ? [] : [['Case', x => caseLink(x.case_id)]]), ['Item', x => E(x.item)], ['Out', x => num(x.qty_out), 'r'], ['Back', x => num(x.qty_back), 'r'],
      ['Damaged', x => x.damaged_qty ? `<span class="b bad">${num(x.damaged_qty)}</span>` : '0', 'r'], ['Missing', x => x.missing_qty ? `<span class="b warn">${num(x.missing_qty)}</span>` : '0', 'r'],
      ['Issued', x => E(fdt(x.issued_at)) + `<div class="note">${E(x.condition_out)}${x.custodian ? ' · ' + E(x.custodian) : ''}</div>`], ['Expected back', x => (x.expected_return ? E(fdt(x.expected_return)) : '—') + (x.overdue ? ` <span class="b bad">${E(T('Overdue'))}</span>` : '')],
      ['Status', x => pill(x.status) + (x.status === 'Returned' ? (x.qc_at ? ` <span class="b ok">${E(T('QC signed'))}</span>` : ` <span class="b warn">${E(T('Awaiting QC'))}</span>`) : '') + (x.findings ? `<div class="note st-pre">${E(x.findings)}</div>` : '') + (x.charge_note ? `<div class="note">${E(T('Charges'))}: ${E(x.charge_note)}</div>` : '')],
      ['', x => [x.status !== 'Closed' && !x.qc_at && W() ? sbtn('stRetRental', 'Record return', { id: x.id, left: x.qty_out - x.qty_back }, x.status === 'Out' ? 'pri' : '') : '',
        x.status === 'Returned' && !x.qc_at && QC() ? sbtn('stQc', 'QC sign-off', { id: x.id, dmg: x.damaged_qty, miss: x.missing_qty }, 'pri') : '',
        x.status === 'Returned' && x.qc_at && W() ? sbtn('stCloseRental', 'Close', { id: x.id }, 'pri') : '',
        (W() || (can('billing.write') && !ro())) && (x.damaged_qty || x.missing_qty) ? sbtn('stCharge', 'Charge note', { id: x.id }) : ''].join(' ')]], rows, { empty: 'No rentals here.' });
  }
  PAGES.rentals = async v => {
    await meta();
    const [list, out, qc, signed] = await Promise.all([api('GET', '/api/store/rentals?view=' + ST.rentView), api('GET', '/api/store/rentals?view=out'), api('GET', '/api/store/rentals?view=qc'), api('GET', '/api/store/rentals?view=signed')]);
    const end = Date.parse(today() + 'T00:00:00Z') - 4 * 3600e3 + 864e5, due = out.filter(x => x.expected_return && x.expected_return < end).length;
    v.innerHTML = `<div class="fc st"><div class="bar fc-head"><h3 style="margin:0">${E(T('Rentals & returns'))}</h3><span class="sp"></span>${W() ? sbtn('stIssueRental', '+ Issue rental items', {}, 'pri') : ''}</div>
      <div class="fc-tiles">${tile('Out', out.length)}${tile('Due back today or overdue', due, null, due ? 'bad' : '')}${tile('Returned — awaiting QC', qc.length, 'QC checks quantity and condition', qc.length ? 'bad' : '')}${tile('QC signed — to close', signed.length)}</div>
      ${seg('rentView', [['out', 'Out', out.length], ['due', 'Due back today', due], ['qc', 'Returned — awaiting QC', qc.length], ['signed', 'QC signed — to close', signed.length], ['closed', 'Closed']], ST.rentView)}
      <div class="fc-card st-card">${rentalTable(list)}</div>
      <p class="note">${E(T('Damaged items are held from available stock until repaired or written off. A rental closes only after QC sign-off; missing items raise a replacement request.'))}</p></div>`;
  };
  ACT.stIssueRental = async () => {
    await meta();
    ask(T('Issue rental items'), [{ k: 'case_id', l: T('Case'), req: true, help: 'FC-YYYY-NNNN' }, { k: 'item_id', l: T('Item'), t: 'select', o: items(['rental']), req: true, w: 'w2' }, { k: 'qty', l: T('Quantity'), t: 'number', req: true }, { k: 'location_id', l: T('From store'), t: 'select', o: locs(), v: 'MAIN', blank: false },
      { k: 'condition_out', l: T('Condition at issue'), v: T('Good'), req: true, w: 'w2' }, { k: 'expected_return', l: T('Expected back'), t: 'datetime', v: localIso(Date.now() + 864e5) }, { k: 'custodian', l: T('Responsible custodian'), w: 'w2' }],
      T('Issue'), b => api('POST', '/api/store/rentals', b), { ok: T('Issued.') });
  };
  ACT.stRetRental = d => ask(T('Record the return') + ' — ' + d.id, [{ k: 'qty_back', l: T('Quantity back (including damaged)'), t: 'number', v: d.left, req: true }, { k: 'damaged_qty', l: T('Of which damaged'), t: 'number', v: 0 }, { k: 'note', l: T('Store notes'), w: 'w3', help: T('What is not back is recorded as missing. QC then checks quantity and condition.') }],
    T('Record return'), b => api('POST', '/api/store/rentals/' + d.id + '/return', b), { ok: T('Return recorded — QC alerted.') });
  ACT.stQc = d => ask(T('QC sign-off') + ' — ' + d.id, [{ k: 'damaged_qty', l: T('Damaged (confirmed by QC)'), t: 'number', v: d.dmg }, { k: 'findings', l: T('Findings (required if damaged or missing)'), t: 'textarea', w: 'w3' },
    { k: 'replace', l: T('Also order replacements for the damaged items'), t: 'check' }, { t: 'html', html: `<p class="note">${E(T('Missing'))}: ${E(num(Number(d.miss)))} — ${E(T('a replacement request is raised for missing items.'))}</p>` }],
    T('Sign off'), b => api('POST', '/api/store/rentals/' + d.id + '/qc', b), { ok: T('QC signed off.') });
  ACT.stCloseRental = d => ask(T('Close the rental') + ' — ' + d.id, [{ k: 'charge_note', l: T('Charges to follow up (Sales), if any'), w: 'w3' }], T('Close'), b => api('POST', '/api/store/rentals/' + d.id + '/close', b), { ok: T('Rental closed.') });
  ACT.stCharge = d => ask(T('Charge note') + ' — ' + d.id, [{ k: 'charge_note', l: T('Charge under the rental terms, or why none'), req: true, w: 'w3' }], T('Save'), b => api('POST', '/api/store/rentals/' + d.id + '/charge-note', b), { ok: T('Saved.') });

  /* ---------- the case's store requirements, rentals and goods used (also on the case page) ---------- */
  window.storeCasePanel = async (caseId, el, opts) => {
    opts = opts || {}; if (!el) return;
    if (!can('store.read|case.read')) { el.innerHTML = ''; return; }
    try {
      if (can('store.read')) await meta().catch(() => null);
      const c = await api('GET', '/api/store/cases/' + encodeURIComponent(caseId)), s = c.summary, active = c.requirements.filter(r => r.status !== 'Cancelled');
      el.innerHTML = `<div class="fc-card st-card st-casepanel"><div class="bar"><h3 style="margin:0">${E(T('Store & rentals'))}</h3>
          ${s.total ? (s.short ? `<span class="b bad">${E(T('Short'))} ${s.short}</span>` : s.ready ? `<span class="b ok">${E(T('Ready'))}</span>` : `<span class="b info">${E(T('Reserved'))}</span>`) : ''}
          ${s.total ? (s.acknowledged ? `<span class="b ok">${E(T('Acknowledged by the store'))}</span>` : `<span class="b warn">${E(T('Not yet acknowledged'))}</span>`) : ''}<span class="sp"></span>
          ${W() ? (s.total && !s.acknowledged ? sbtn('stAck', 'Acknowledge', { case: caseId }, 'pri') : '') + sbtn('stAddReq', '+ Item', { case: caseId }) + sbtn('stConsume', 'Post consumption', { case: caseId }) : ''}
          ${!opts.full && can('store.read') ? `<a class="btn sm" href="#/store/requirements/${E(caseId)}">${E(T('Open in the store'))}</a>` : ''}</div>
        ${active.length ? `<div class="fc-tiles">${tile('Items', s.total)}${tile('Short', s.short, null, s.short ? 'bad' : '')}${tile('Picked', s.picked)}${tile('Issued', s.issued)}${tile('Rentals open', s.rentalsOpen)}${c.cost ? tile('Goods used (cost)', rs(c.cost.total), c.cost.complete ? null : 'Some items have no unit cost') : ''}</div>` : ''}
        ${reqTable(active, 'No store requirements yet — they are created when the fiche technique is completed.')}
        ${c.rentals.length ? `<h4>${E(T('Rentals'))}</h4>${rentalTable(c.rentals, true)}` : ''}
        ${opts.full && c.moves.length ? `<h4>${E(T('Stock movements for this case'))}</h4>${tbl([['When', m => E(fdt(m.at))], ['Item', 'item'], ['Movement', m => E(T(m.kind))], ['Qty', m => (m.qty > 0 ? '+' : '') + num(m.qty), 'r'], ['Serial', m => E(m.serial || '')], ['By', 'user'], ['Note', m => E(m.reason || '')]], c.moves)}` : ''}
        ${opts.full && c.purchases.length ? `<h4>${E(T('Purchase requests'))}</h4>${tbl([['Request', 'id'], ['Item', p => E(itemName(p.item_id))], ['Qty', p => num(p.qty), 'r'], ['Status', p => pill(p.status)], ['Expected', p => p.expected_at ? E(fd(p.expected_at)) : '—']], c.purchases)}` : ''}</div>`;
    } catch (e) { el.innerHTML = e.status === 403 ? '' : `<div class="iss block">${E(errText(e))}</div>`; }
  };

  /* ---------- Purchase requests ---------- */
  PAGES.purchases = async v => {
    await meta(); const list = await api('GET', '/api/store/purchases' + (ST.prStatus ? '?status=' + ST.prStatus : ''));
    v.innerHTML = `<div class="fc st"><div class="bar fc-head"><h3 style="margin:0">${E(T('Purchase requests'))}</h3>${seg('prStatus', [['Open', 'Open'], ['Ordered', 'Ordered'], ['Received', 'Received'], ['Cancelled', 'Cancelled'], ['', 'All']], ST.prStatus)}<span class="sp"></span>${W() ? sbtn('stNewPr', '+ New request', {}, 'pri') : ''}</div>
      <div class="fc-card st-card">${tbl([['Request', 'id'], ['Item', p => E(p.item)], ['Qty', p => num(p.qty) + ' ' + E(p.unit || ''), 'r'], ['Case', p => p.case_id ? caseLink(p.case_id) : '—'], ['Reason', p => E(p.reason || '')], ['Status', p => pill(p.status) + (p.note ? `<div class="note">${E(p.note)}</div>` : '')],
        ['Expected', p => p.expected_at ? E(fd(p.expected_at)) : '—'], ['Supplier', p => E(p.supplier || '—')], ['Raised', p => E(fdt(p.created_at)) + `<div class="note">${E(p.created_by || '')}</div>`],
        ['', p => !W() || !['Open', 'Ordered'].includes(p.status) ? '' : [sbtn('stPrOrder', p.status === 'Open' ? 'Ordered' : 'Update date', { id: p.id, exp: p.expected_at || '', sup: p.supplier || '' }), sbtn('stReceive', 'Receive', { item: p.item_id, qty: p.qty, pr: p.id }, 'pri'), sbtn('stPrCancel', 'Cancel', { id: p.id })].join(' ')]], list, { empty: 'No purchase requests.' })}</div>
      <p class="note">${E(T('Shortages on a case raise a request automatically; the expected date is shown to the coordinator. A request still open is cancelled when stock arrives from elsewhere and covers the case.'))}</p></div>`;
  };
  ACT.stNewPr = async () => { await meta(); ask(T('New purchase request'), [{ k: 'item_id', l: T('Item'), t: 'select', o: items(), req: true, w: 'w2' }, { k: 'qty', l: T('Quantity'), t: 'number', req: true }, { k: 'case_id', l: T('Case (if for a case)') }, { k: 'expected_at', l: T('Expected'), t: 'date' }, { k: 'supplier', l: T('Supplier'), w: 'w2' }, { k: 'reason', l: T('Reason'), req: true, w: 'w3' }], T('Raise'), b => api('POST', '/api/store/purchases', b), { ok: T('Request raised.') }); };
  ACT.stPrOrder = d => ask(T('Ordered') + ' — ' + d.id, [{ k: 'expected_at', l: T('Expected delivery'), t: 'date', v: d.exp }, { k: 'supplier', l: T('Supplier'), v: d.sup, w: 'w2' }, { k: 'note', l: T('Note'), w: 'w3' }], T('Save'), b => api('POST', '/api/store/purchases/' + d.id + '/status', Object.assign(b, { status: 'Ordered' })), { ok: T('Saved.') });
  ACT.stPrCancel = d => ask(T('Cancel the request') + ' — ' + d.id, [{ k: 'note', l: T('Reason'), req: true, w: 'w3' }], T('Cancel the request'), b => api('POST', '/api/store/purchases/' + d.id + '/status', Object.assign(b, { status: 'Cancelled' })), { ok: T('Cancelled.') });
})();
