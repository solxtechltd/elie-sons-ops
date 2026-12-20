/* Elie & Sons — Invoices & Payments (ERP 001 look). Pages: Invoices, Payments (with the checker's "to confirm" list),
   Payment clearance (cases due for the funeral and their clearance state) and Intercompany recharges.
   window.billingCasePanel(caseId, el) draws the case's invoices, payments, clearance, body tag, QC photo references and close
   on the case page. Every rule (maker-checker, gates, gap-free numbers) is enforced on the server; buttons only call the API. */
'use strict';
(() => {
  const TONE = { Issued: 'info', Draft: 'warn', Cancelled: 'bad', Confirmed: 'ok', Recorded: 'warn', Rejected: 'bad', Cleared: 'ok', Clear: 'ok', Invalidated: 'bad', 'Not cleared': 'warn', 'On hold': 'bad', 'Balance due': 'bad', 'Ready to clear': 'info', 'Draft to issue': 'warn',
    Accepted: 'ok', Submitted: 'info', 'Not submitted': '', 'PO raised': 'info', Invoiced: 'ok', Active: 'ok' };
  const st = s => s == null || s === '' ? '' : `<span class="b ${TONE[s] || ''}">${E(T(s))}</span>`;
  const KIND = { customer: 'Invoice', credit: 'Credit note', 'scheme-recharge': 'Scheme recharge' };
  const money = n => rs(n == null ? 0 : n);
  const enc = encodeURIComponent, ref = i => i.no || T('Draft');
  const w = p => can(p) && !ro();
  const seg = (name, list, cur) => `<div class="fc-seg" data-blseg="${E(name)}">${list.map(([v, l]) => `<button type="button" class="${String(cur) === String(v) ? 'on' : ''}" data-v="${E(v)}">${E(T(l))}</button>`).join('')}</div>`;
  const tile = (k, v, d, cls) => `<div class="fc-tile ${cls || ''}"><div class="k">${E(T(k))}</div><div class="v">${v}</div>${d ? `<div class="d">${E(d)}</div>` : ''}</div>`;
  const wireSeg = (v, fn) => v.querySelectorAll('[data-blseg] button').forEach(b => { b.onclick = () => fn(b.parentNode.dataset.blseg, b.dataset.v); });
  const B = window.BL = { q: {}, pq: {}, cq: { days: 3 }, iq: {} };

  /* ---------------- invoices ---------------- */
  PAGES.invoices = async (v, arg) => {
    if (arg) return invoiceDetail(v, arg);
    const q = B.q, rows = await api('GET', '/api/invoices?' + qs(q));
    const tot = (f, list) => list.reduce((s, x) => s + (f(x) || 0), 0), issued = rows.filter(x => x.status === 'Issued'), due = tot(x => x.kind === 'customer' ? Math.max(x.balance, 0) : 0, issued);
    v.innerHTML = `<div class="bl-head"><div><h2>${E(T('Invoices'))}</h2><p class="note">${E(T('Customer invoices are built from the completed fiche technique. An issued invoice is never edited: a revision adds a difference invoice or a credit note.'))}</p></div></div>
      <div class="fc-tiles bl-tiles">${tile('Issued', issued.length, money(tot(x => x.kind === 'credit' ? -x.total : x.total, issued)))}${tile('Balance due', money(due), null, due > 0 ? 'bad' : '')}${tile('Drafts to issue', rows.filter(x => x.status === 'Draft').length)}${tile('Not yet accepted by the MRA', issued.filter(x => x.mra_status !== 'Accepted').length)}</div>
      <div class="bar bl-filters">${seg('status', [['', 'All'], ['Draft', 'Draft'], ['Issued', 'Issued'], ['Cancelled', 'Cancelled']], q.status || '')}${seg('kind', [['', 'All kinds'], ['customer', 'Invoices'], ['credit', 'Credit notes'], ['scheme-recharge', 'Scheme recharges']], q.kind || '')}
        <select id="blMra"><option value="">${E(T('MRA: any'))}</option>${['Not submitted', 'Submitted', 'Accepted', 'Rejected'].map(s => opt(s, T(s), q.mra)).join('')}</select><input id="blQ" placeholder="${E(T('Case or invoice number'))}" value="${E(q.q || '')}"><span class="sp"></span></div>
      ${tbl([['Number', x => `<b>${E(ref(x))}</b><div class="small muted">${E(T(KIND[x.kind]))}</div>`], ['Case', x => caseLink(x.case_id)], ['Payer', x => E(x.payer_name || '—')], ['Status', x => st(x.status)], ['Total', x => money(x.kind === 'credit' ? -x.total : x.total), 'r'], ['Balance', x => x.status === 'Issued' && x.kind === 'customer' ? (x.balance > 0 ? `<b class="bl-due">${money(x.balance)}</b>` : st('Cleared')) : '—', 'r'], ['MRA e-invoice', x => x.status === 'Issued' ? st(x.mra_status) : '—'], ['Date', x => fdt(x.issued_at || x.created_at)]],
        rows, { go: x => '#/billing/invoices/' + enc(x.id), empty: 'No invoice matches.' })}`;
    wireSeg(v, (k, val) => { B.q[k] = val; render(); });
    v.querySelector('#blMra').onchange = e => { B.q.mra = e.target.value; render(); };
    v.querySelector('#blQ').onchange = e => { B.q.q = e.target.value.trim(); render(); };
  };
  async function invoiceDetail(v, id) {
    const i = await api('GET', '/api/invoices/' + enc(id)), draft = i.status === 'Draft', sign = i.kind === 'credit' ? -1 : 1;
    const acts = [
      draft && w('billing.write') && `<button class="btn pri" data-act="blIssue" data-id="${E(i.id)}">${E(T(i.kind === 'credit' ? 'Issue credit note' : 'Issue invoice'))}</button>`,
      draft && w('billing.write') && `<button class="btn" data-act="blEdit" data-id="${E(i.id)}">${E(T('Payer and VAT'))}</button>`,
      draft && w('billing.write') && `<button class="btn" data-act="blCancel" data-id="${E(i.id)}">${E(T('Cancel draft'))}</button>`,
      i.status === 'Issued' && i.kind === 'customer' && w('billing.write') && `<button class="btn" data-act="blCredit" data-id="${E(i.id)}">${E(T('Credit note'))}</button>`,
      i.status === 'Issued' && w('billing.confirm') && i.mra_status !== 'Accepted' && `<button class="btn" data-act="blMra" data-id="${E(i.id)}" data-s="${E(i.mra_status)}">${E(T('MRA e-invoice status'))}</button>`,
      `<button class="btn" data-act="blPrint" data-id="${E(i.id)}">${E(T('Print'))}</button>`].filter(Boolean).join('');
    v.innerHTML = `<div class="bar"><a href="#/billing/invoices">← ${E(T('Invoices'))}</a><h2 style="margin:0">${E(T(KIND[i.kind]))} ${E(ref(i))}</h2>${st(i.status)}<span class="sp"></span>${acts}</div>
      ${draft ? `<div class="iss warn"><b>${E(T('Draft'))}</b> · ${E(T('Not yet a legal document: it gets its number when it is issued. It is rebuilt automatically if the fiche is revised.'))}</div>` : ''}
      <div class="grid g2"><div class="panel">${kv([['Case', caseLink(i.case_id)], ['Payer', E(i.payer_name || '—')], ['Entity', E(i.entity_id || '—')], ['Fiche revision', i.source_rev == null ? '—' : E(i.source_rev)], i.credit_for && ['Credit on', `<a href="#/billing/invoices/${enc(i.credit_for)}">${E(T('the invoice'))}</a>`], i.reason && ['Reason', E(i.reason)], ['Issued', i.issued_at ? fdt(i.issued_at) + ' · ' + E(i.issued_by) : '—'], ['MRA e-invoice', st(i.mra_status) + (i.mra_ref ? ' <span class="note">' + E(i.mra_ref) + '</span>' : '')]])}</div>
       <div class="panel"><div class="fc-tiles">${tile('Total', money(sign * i.total), i.vat_included ? T('VAT included') : T('VAT added'))}${tile('VAT', money(sign * i.vat), Math.round(i.vat_rate * 1000) / 10 + ' %')}${i.kind === 'customer' && i.status === 'Issued' ? tile('Balance due', money(i.balance), null, i.balance > 0 ? 'bad' : '') : ''}</div></div></div>
      <div class="panel" style="margin-top:12px"><h3>${E(T('Lines'))}</h3>${linesTable(i)}</div>`;
  }
  const linesTable = i => tbl([['Item', l => E(l.label) + (l.included ? ` <span class="bl-cover">${E(T('Plan cover'))}</span>` : '')], ['Qty', l => E(+l.qty), 'r'], ['Unit price', l => money(l.unit_price), 'r'], ['Amount', l => l.included ? `<span class="muted">${E(T('Included'))}</span>` : money(l.amount), 'r']], i.lines)
    + `<div class="bl-totals">${kv([['Subtotal', money(i.subtotal)], [i.vat_included ? 'of which VAT' : 'VAT', money(i.vat)], ['Total', `<b>${money(i.total)}</b>`]])}</div>`;
  ACT.blIssue = d => { if (confirm(T('Issue this document? It gets the next number and can no longer be changed.'))) act(api('POST', '/api/invoices/' + enc(d.id) + '/issue'), T('Issued.')); };
  ACT.blCancel = d => ask(T('Cancel draft'), [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Cancel draft', x => api('POST', '/api/invoices/' + enc(d.id) + '/cancel', x));
  ACT.blEdit = async d => { const i = await api('GET', '/api/invoices/' + enc(d.id)); ask(T('Payer and VAT'), [{ k: 'payer_name', l: 'Payer (responsible person / chef de famille)', v: i.payer_name, req: true, w: 'w3' }, { k: 'vat_included', l: 'Prices include VAT', t: 'check', v: i.vat_included }], 'Save', x => api('PATCH', '/api/invoices/' + enc(d.id), x)); };
  ACT.blCredit = d => ask(T('Credit note'), [{ k: 'amount', l: 'Amount credited (Rs, as on the invoice)', t: 'number', req: true }, { k: 'reason', l: 'Reason', req: true, w: 'w2' }], 'Draft the credit note', x => api('POST', '/api/invoices/' + enc(d.id) + '/credit', x), { intro: `<p class="note">${E(T('The credit note is drafted first; issue it from its page. The payment clearance must then be recorded again.'))}</p>` });
  ACT.blMra = d => { const next = { 'Not submitted': ['Submitted'], Submitted: ['Accepted', 'Rejected'], Rejected: ['Submitted'] }[d.s] || []; ask(T('MRA e-invoice status'), [{ k: 'status', l: 'New status', t: 'select', o: next.map(s => [s, T(s)]), req: true, blank: false }, { k: 'ref', l: 'MRA reference (IRN or acknowledgement)' }, { k: 'note', l: 'Note', w: 'w3' }], 'Save', x => api('POST', '/api/invoices/' + enc(d.id) + '/mra', x), { intro: `<p class="note">${E(T('Recorded by hand for now: there is no connection to the MRA e-invoicing system yet.'))}</p>` }); };
  ACT.blPrint = async d => {
    const i = await api('GET', '/api/invoices/' + enc(d.id)), wnd = window.open('', '_blank'); if (!wnd) return toast(T('Allow pop-ups to print.'), true);
    wnd.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${E(ref(i))}</title><style>body{font:13px Inter,system-ui,sans-serif;margin:32px;color:#111}h1{font-size:20px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{padding:6px 8px;border-bottom:1px solid #ddd;text-align:left}td.r,th.r{text-align:right}.muted{color:#666}.tot{margin-top:12px;text-align:right}</style></head><body>
      <h1>Elie &amp; Sons — ${E(T(KIND[i.kind]))} ${E(ref(i))}</h1><div class="muted">${E(T('Case'))} ${E(i.case_id)} · ${i.issued_at ? fdt(i.issued_at) : E(T('Draft — not a legal document'))}</div><p><b>${E(T('Billed to'))}:</b> ${E(i.payer_name || '')}</p>
      <table><thead><tr><th>${E(T('Item'))}</th><th class="r">${E(T('Qty'))}</th><th class="r">${E(T('Unit price'))}</th><th class="r">${E(T('Amount'))}</th></tr></thead><tbody>${i.lines.map(l => `<tr><td>${E(l.label)}${l.included ? ' — ' + E(T('plan cover')) : ''}</td><td class="r">${E(+l.qty)}</td><td class="r">${money(l.unit_price)}</td><td class="r">${l.included ? E(T('Included')) : money(l.amount)}</td></tr>`).join('')}</tbody></table>
      <div class="tot">${E(T(i.vat_included ? 'of which VAT' : 'VAT'))} (${Math.round(i.vat_rate * 1000) / 10} %): ${money(i.vat)}<br><b>${E(T('Total'))}: ${money(i.total)}</b></div><script>window.print()<\/script></body></html>`);
    wnd.document.close();
  };

  /* ---------------- payments ---------------- */
  PAGES.payments = async v => {
    const q = B.pq, [pend, rows] = await Promise.all([api('GET', '/api/payments?status=Recorded'), api('GET', '/api/payments?' + qs(q))]);
    const checker = w('billing.confirm');
    v.innerHTML = `<div class="bl-head"><div><h2>${E(T('Payments'))}</h2><p class="note">${E(T('A payment counts towards the clearance only once a second person confirms it (maker-checker). An unconfirmed payment or a draft receipt is never a settlement.'))}</p></div></div>
      <div class="panel bl-confirm"><h3>${E(T('To confirm'))} <span class="b warn">${pend.length}</span></h3>
      ${tbl([['Received', x => fdt(x.received_at)], ['Case', x => caseLink(x.case_id)], ['Amount', x => `<b>${money(x.amount)}</b>`, 'r'], ['Method', x => E(T(x.method))], ['Reference', x => E(x.reference || '—')], ['Recorded by', x => E(x.recorded_name || '')],
        ['', x => checker ? (x.mine ? `<span class="note">${E(T('Recorded by you: another person confirms it'))}</span>` : `<button class="btn sm pri" data-act="blPayOk" data-id="${E(x.id)}">${E(T('Confirm'))}</button> <button class="btn sm" data-act="blPayNo" data-id="${E(x.id)}">${E(T('Reject'))}</button>`) : '']], pend, { empty: 'Nothing to confirm.' })}</div>
      <div class="bar bl-filters">${seg('status', [['', 'All'], ['Recorded', 'Recorded'], ['Confirmed', 'Confirmed'], ['Rejected', 'Rejected']], q.status || '')}<input id="blPq" placeholder="${E(T('Case number'))}" value="${E(q.q || '')}"></div>
      ${tbl([['Received', x => fdt(x.received_at)], ['Case', x => caseLink(x.case_id)], ['Amount', x => money(x.amount), 'r'], ['Method', x => E(T(x.method))], ['Reference', x => E(x.reference || '—')], ['Status', x => st(x.status) + (x.reject_reason ? `<div class="small muted">${E(x.reject_reason)}</div>` : '')], ['Recorded', x => E(x.recorded_name || '')], ['Confirmed', x => x.confirmed_at ? E(x.confirmed_name || '') + ' · ' + fdt(x.confirmed_at) : '—']], rows, { empty: 'No payment.' })}`;
    wireSeg(v, (k, val) => { B.pq[k] = val; render(); });
    v.querySelector('#blPq').onchange = e => { B.pq.q = e.target.value.trim(); render(); };
  };
  ACT.blPayOk = d => act(api('POST', '/api/payments/' + enc(d.id) + '/confirm'), T('Payment confirmed.'));
  ACT.blPayNo = d => ask(T('Reject payment'), [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Reject', x => api('POST', '/api/payments/' + enc(d.id) + '/reject', x));
  const payFields = invoices => [{ k: 'amount', l: 'Amount (Rs)', t: 'number', req: true }, { k: 'method', l: 'Method', t: 'select', req: true, o: ['cash', 'card', 'bank transfer', 'cheque', 'juice'].map(m => [m, T(m)]) },
    { k: 'reference', l: 'Reference (receipt, transaction or cheque number)', help: 'Required except for cash' }, { k: 'received_at', l: 'Received', t: 'datetime', v: ES.localIso ? ES.localIso(Date.now()) : '' },
    { k: 'invoice_id', l: 'Invoice (optional)', t: 'select', o: (invoices || []).filter(i => i.kind === 'customer' && i.status === 'Issued').map(i => [i.id, i.no + ' · ' + T('balance') + ' ' + rs(i.balance)]) }, { k: 'note', l: 'Note', w: 'w3' }];
  ACT.blPay = async d => { const b = await api('GET', '/api/cases/' + enc(d.id) + '/billing'); ask(T('Record a payment') + ' — ' + d.id, payFields(b.invoices), 'Record', x => api('POST', '/api/cases/' + enc(d.id) + '/payments', x), { intro: `<p class="note">${E(T('Finance confirms the payment before it counts.'))}</p>`, ok: T('Payment recorded — waiting for confirmation.') }); };

  /* ---------------- payment clearance ---------------- */
  const CLEAR_STATES = ['Cleared', 'Ready to clear', 'Balance due', 'Draft to issue', 'On hold', 'No invoice yet'];
  PAGES.clearance = async v => {
    const q = B.cq, d = await api('GET', '/api/clearance?days=' + (q.days || 3)), count = s => d.cases.filter(c => c.state === s).length;
    const list = q.state ? d.cases.filter(c => c.state === q.state) : d.cases;
    v.innerHTML = `<div class="bl-head"><div><h2>${E(T('Payment clearance'))}</h2><p class="note">${E(T('Every customer invoice must be settled, and Sales must record the clearance, before the body leaves for the funeral. Scheme arrears must be settled before the funeral process starts.'))}</p></div>
        <div>${d.mode === 'warn' ? `<span class="b warn">${E(T('Gate in warning mode'))}</span>` : `<span class="b ok">${E(T('Gate enforced'))}</span>`}</div></div>
      <div class="fc-tiles bl-tiles">${CLEAR_STATES.map(s => `<button type="button" class="fc-tile bl-tbtn ${q.state === s ? 'on' : ''} ${['Balance due', 'On hold'].includes(s) && count(s) ? 'bad' : ''}" data-act="blState" data-s="${E(s)}"><div class="k">${E(T(s))}</div><div class="v">${count(s)}</div></button>`).join('')}</div>
      <div class="bar bl-filters"><span class="note">${E(T('Funerals in the next'))}</span>${seg('days', [[1, '1 day'], [3, '3 days'], [7, '7 days'], [14, '14 days']], q.days || 3)}<span class="note">${E(T('plus every case with an open invoice or an arrears hold'))}</span></div>
      ${tbl([['Case', x => caseLink(x.id) + `<div class="small muted">${E(x.service_type || '')} · ${E(T(x.client_type || 'To sort'))}</div>`], ['Funeral', x => x.funeral_at ? fdt(x.funeral_at) : '—'], ['State', x => st(x.state) + (x.state === 'On hold' && x.arrears_months ? `<div class="small muted">${x.arrears_months} ${E(T('month(s) of contributions'))}</div>` : x.clearance === 'Invalidated' ? `<div class="small muted">${E(T('clearance invalidated by a new invoice'))}</div>` : '')],
        ['Billed', x => money(x.billed), 'r'], ['Paid', x => money(x.paid) + (x.unconfirmed ? `<div class="small muted">+ ${money(x.unconfirmed)} ${E(T('to confirm'))}</div>` : ''), 'r'], ['Balance', x => x.balance > 0 ? `<b class="bl-due">${money(x.balance)}</b>` : '—', 'r'],
        ['', x => [x.state === 'Ready to clear' && w('billing.write') && `<button class="btn sm pri" data-act="blClear" data-id="${E(x.id)}">${E(T('Record clearance'))}</button>`, x.state === 'On hold' && w('billing.write') && `<button class="btn sm pri" data-act="blScheme" data-id="${E(x.id)}">${E(T('Arrears settled'))}</button>`, ['Balance due', 'Draft to issue'].includes(x.state) && w('billing.write') && `<button class="btn sm" data-act="blPay" data-id="${E(x.id)}">${E(T('Record payment'))}</button>`].filter(Boolean).join(' ')]],
        list, { empty: 'No case to show.' })}`;
    wireSeg(v, (k, val) => { B.cq[k] = +val; render(); });
  };
  ACT.blState = d => { B.cq.state = B.cq.state === d.s ? null : d.s; render(); };
  ACT.blClear = d => ask(T('Record the payment clearance') + ' — ' + d.id, [{ k: 'note', l: 'Note', w: 'w3' }], 'Record clearance', x => api('POST', '/api/cases/' + enc(d.id) + '/clearance', x), { intro: `<p class="note">${E(T('Every issued invoice is settled with confirmed payments. A new or amended invoice will cancel this clearance.'))}</p>`, ok: T('Payment cleared.') });
  ACT.blScheme = d => ask(T('Scheme arrears settled') + ' — ' + d.id, [{ k: 'amount', l: 'Amount settled (Rs)', t: 'number', req: true }, { k: 'payment_ref', l: 'Payment reference (member ledger receipt)', req: true }, { k: 'arrears_months', l: 'Months settled', t: 'number' }, { k: 'note', l: 'Note', w: 'w3' }],
    'Record settlement', x => api('POST', '/api/cases/' + enc(d.id) + '/scheme-clearance', x), { intro: `<p class="note">${E(T('Check the settlement against the member ledger. The case can then be activated.'))}</p>`, ok: T('Arrears settlement recorded.') });

  /* ---------------- intercompany ---------------- */
  PAGES.intercompany = async v => {
    const q = B.iq, rows = await api('GET', '/api/intercompany?' + qs(q)), by = k => rows.filter(x => x.kind === k).reduce((s, x) => s + x.amount, 0);
    v.innerHTML = `<div class="bl-head"><div><h2>${E(T('Intercompany recharges'))}</h2><p class="note">${E(T('Generated when the body is released and at the operational close: mortuary preparation and materials, chapel hours and floral orders. Amounts come from the price list until the intercompany rates are set. Retries never duplicate a recharge.'))}</p></div></div>
      <div class="fc-tiles bl-tiles">${[['mortuary', 'Mortuary'], ['chapel', 'Chapel'], ['floral', 'Floral']].map(([k, l]) => tile(l, money(by(k)), rows.filter(x => x.kind === k).length + ' ' + T('recharge(s)'))).join('')}${tile('To raise', rows.filter(x => x.status === 'Draft').length)}</div>
      <div class="bar bl-filters">${seg('status', [['', 'All'], ['Draft', 'Draft'], ['PO raised', 'PO raised'], ['Invoiced', 'Invoiced']], q.status || '')}${seg('kind', [['', 'All kinds'], ['mortuary', 'Mortuary'], ['chapel', 'Chapel'], ['floral', 'Floral']], q.kind || '')}</div>
      ${tbl([['Case', x => caseLink(x.case_id)], ['Kind', x => E(T(x.kind))], ['From → to', x => E(x.from_entity) + ' → ' + E(x.to_entity)], ['Basis', x => `<span class="small">${E(x.basis || '')}</span>`], ['Amount', x => money(x.amount) + (x.markup ? `<div class="small muted">+${Math.round(x.markup * 100)} %</div>` : ''), 'r'], ['Status', x => st(x.status)], ['PO / SO / invoice', x => [x.po_ref, x.so_ref, x.invoice_ref].filter(Boolean).map(E).join(' · ') || '—'],
        ['', x => x.status !== 'Invoiced' && w('billing.confirm') ? `<button class="btn sm" data-act="blIc" data-id="${E(x.id)}" data-s="${E(x.status)}">${E(T(x.status === 'Draft' ? 'Raise PO / SO' : 'Record invoice'))}</button>` : '']], rows, { empty: 'No recharge yet.' })}`;
    wireSeg(v, (k, val) => { B.iq[k] = val; render(); });
  };
  ACT.blIc = d => d.s === 'Draft' ? ask(T('Raise the linked orders'), [{ k: 'po_ref', l: 'Purchase order (Elie & Sons)', help: 'Leave empty to number it automatically' }, { k: 'so_ref', l: 'Sales order (supplying entity)' }], 'Raise', x => api('POST', '/api/intercompany/' + enc(d.id) + '/advance', x))
    : ask(T('Record the intercompany invoice'), [{ k: 'invoice_ref', l: 'Invoice reference of the supplying entity', req: true, w: 'w3' }], 'Save', x => api('POST', '/api/intercompany/' + enc(d.id) + '/advance', x));

  /* ---------------- body tag label (Code 128, set B) ---------------- */
  const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232'.split(' ');
  function code128(text, h) {
    const codes = [104].concat([...String(text)].map(ch => Math.min(94, Math.max(0, ch.charCodeAt(0) - 32)))); let sum = 104; codes.slice(1).forEach((c, i) => { sum += c * (i + 1); }); codes.push(sum % 103);
    const pat = codes.map(c => C128[c]).join('') + '2331112'; let x = 20, bars = ''; // 10-module quiet zone each side
    [...pat].forEach((n, i) => { const wd = +n * 2; if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${wd}" height="${h}"/>`; x += wd; });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${x + 20}" height="${h}" viewBox="0 0 ${x + 20} ${h}">${bars}</svg>`;
  }
  window.billingCode128 = code128;
  window.billingPrintTag = async tag => {
    const t = await api('GET', '/api/body-tags/' + enc(tag)), wnd = window.open('', '_blank'); if (!wnd) return toast(T('Allow pop-ups to print.'), true);
    wnd.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${E(t.tag)}</title><style>body{font:12px Inter,system-ui,sans-serif;margin:16px}.lbl{border:2px solid #000;border-radius:8px;padding:12px 16px;width:380px;text-align:center}.tag{font-size:26px;font-weight:800;letter-spacing:1px;margin-top:6px}.muted{color:#444}</style></head><body>
      <div class="lbl"><div class="muted">Elie &amp; Sons — ${E(T('body tag'))}</div>${code128(t.tag, 60)}<div class="tag">${E(t.tag)}</div><div class="muted">${E(T('Case'))} ${E(t.case_id)} · ${E(T('issued'))} ${fdt(t.issued_at)}${t.status !== 'Active' ? ' · ' + E(T('CANCELLED')) : ''}</div></div><script>window.print()<\/script></body></html>`);
    wnd.document.close();
  };
  ACT.blTag = d => window.billingPrintTag(d.tag);
  ACT.blTagNew = d => act(api('POST', '/api/cases/' + enc(d.id) + '/body-tags'), T('Body tag issued.'));
  ACT.blTagCancel = d => ask(T('Cancel body tag') + ' ' + d.tag, [{ k: 'reason', l: 'Reason (the tag stays on record as cancelled)', req: true, w: 'w3' }], 'Cancel tag', x => api('POST', '/api/body-tags/' + enc(d.tag) + '/cancel', x));
  ACT.blPhoto = d => ask(T('QC photo reference') + ' — ' + d.id, [{ k: 'checkpoint', l: 'QC checkpoint', t: 'select', req: true, o: [['entrance', T('QC 1 — entrance')], ['post_preparation', T('QC 2 — after preparation')], ['pre_release', T('QC 3 — before release (after cold room)')]] }, { k: 'ref', l: 'Reference on the company phone (phone, album, file numbers)', req: true, w: 'w2' }, { k: 'taken_at', l: 'Taken', t: 'datetime' }],
    'Save', x => api('POST', '/api/cases/' + enc(d.id) + '/qc-photos', x), { intro: `<p class="note">${E(T('Only the reference is kept here. The photographs stay on the secured company phone and are deleted after 60–90 days.'))}</p>` });
  ACT.blPhotoDel = d => ask(T('Confirm deletion from the company phone'), [{ k: 'note', l: 'Note', w: 'w3' }], 'Confirm deletion', x => api('POST', '/api/qc-photos/' + enc(d.id) + '/deleted', x));
  // QC 3 (pre-release check after the cold room): the case page's QC buttons can call this action
  ACT.qcPreRelease = () => qcAsk(T('QC 3 — pre-release check'), 'pre_release', [], (S.fs && S.fs.checklists && S.fs.checklists.pre_release) || [], T('The body was kept in the cold room: check it again immediately before the release. An unticked item puts the release on hold.'));

  /* ---------------- case close ---------------- */
  ACT.blCloseOp = async d => {
    const c = await api('GET', '/api/cases/' + enc(d.id) + '/close'), open = c.current.filter(x => !x.ok);
    ask(T('Operational close') + ' — ' + d.id, [{ t: 'html', html: `<ul class="bl-check">${c.current.map(x => `<li class="${x.ok ? 'ok' : 'no'}">${x.ok ? '✓' : '✗'} ${E(T(x.label))} <span class="muted">${E(T(x.detail))}</span></li>`).join('')}</ul>` },
      { k: 'deviations', l: 'Deviations, delays or additional items (write "None" if there were none)', t: 'textarea', req: true, w: 'w3' }, open.length && { k: 'waive_reason', l: 'Reason for closing with the open items above (waiver)', t: 'textarea', w: 'w3' }], 'Close operationally', x => api('POST', '/api/cases/' + enc(d.id) + '/close/operational', x), { ok: T('Case closed operationally. Finance has the final review.') });
  };
  ACT.blCloseFin = d => { if (confirm(T('Close the case financially? Every invoice must be issued and settled; the intercompany recharges are generated.'))) act(api('POST', '/api/cases/' + enc(d.id) + '/close/financial'), T('Case closed financially.')); };
  ACT.blIcGen = d => act(api('POST', '/api/cases/' + enc(d.id) + '/intercompany/generate'), T('Recharges up to date.'));
  ACT.blRebuild = d => act(api('POST', '/api/cases/' + enc(d.id) + '/invoices/rebuild', {}), T('Draft rebuilt from the fiche.'));

  /* ---------------- panel on the case page ---------------- */
  window.billingCasePanel = async (caseId, el) => {
    if (!el) return;
    let b = null, tags = [];
    try { b = await api('GET', '/api/cases/' + enc(caseId) + '/billing'); } catch (e) { b = null; }
    if (!b) { try { tags = await api('GET', '/api/cases/' + enc(caseId) + '/body-tags'); } catch (e) { el.innerHTML = ''; return; } }
    const id = E(caseId), tagList = b ? b.tags : tags, morgue = w('morgue.write');
    const tagHtml = `<div class="bl-sub"><h4>${E(T('Body tag'))}</h4>${tagList.length ? tagList.map(t => `<div class="bl-tag ${t.status === 'Active' ? '' : 'off'}"><code>${E(t.tag)}</code> ${st(t.status)} <span class="small muted">${fdt(t.issued_at)}${t.cancel_reason ? ' · ' + E(t.cancel_reason) : ''}</span>
        <button class="btn sm" data-act="blTag" data-tag="${E(t.tag)}">${E(T('Print label'))}</button>${t.status === 'Active' && morgue ? ` <button class="btn sm" data-act="blTagCancel" data-tag="${E(t.tag)}">${E(T('Cancel'))}</button>` : ''}</div>`).join('') : `<p class="muted small">${E(T('Issued automatically at the QC check-in.'))}</p>`}
        ${morgue && !tagList.some(t => t.status === 'Active') ? `<button class="btn sm" data-act="blTagNew" data-id="${id}">${E(T('Issue a tag now'))}</button>` : ''}</div>`;
    if (!b) { el.innerHTML = `<div class="panel bl-panel">${tagHtml}${morgue ? `<div class="bl-sub"><button class="btn sm" data-act="blPhoto" data-id="${id}">${E(T('Add QC photo reference'))}</button></div>` : ''}</div>`; return; }
    const c = b.clearance, sc = b.scheme, live = b.invoices.filter(i => i.status !== 'Cancelled'), cancelled = b.invoices.length - live.length, cl = b.close || {};
    const state = !c.applies ? 'No invoice yet' : c.status === 'Cleared' ? 'Cleared' : c.drafts ? 'Draft to issue' : c.balance > 0 ? 'Balance due' : 'Ready to clear';
    el.innerHTML = `<div class="panel bl-panel"><div class="bar" style="margin-bottom:8px"><h3 style="margin:0">${E(T('Invoices & payments'))}</h3>${st(state)}${b.mode === 'warn' ? `<span class="b warn">${E(T('Gate in warning mode'))}</span>` : ''}<span class="sp"></span>
        ${w('billing.write') ? `<button class="btn sm" data-act="blPay" data-id="${id}">${E(T('Record payment'))}</button>` : ''}${c.can_clear && w('billing.write') ? `<button class="btn sm pri" data-act="blClear" data-id="${id}">${E(T('Record clearance'))}</button>` : ''}</div>
      ${sc && sc.status === 'On hold' ? `<div class="fc-banner warn"><div><b>${E(T('Scheme arrears — case on hold'))}</b><span>${sc.arrears_months ? sc.arrears_months + ' ' + E(T('month(s) of contributions outstanding')) : E(sc.sheet_arrears || '')}</span></div>${w('billing.write') ? `<button class="btn sm pri" data-act="blScheme" data-id="${id}">${E(T('Arrears settled'))}</button>` : ''}</div>`
        : sc && sc.status === 'Cleared' ? `<div class="iss ok">${E(T('Scheme arrears settled'))} · ${E(sc.payment_ref || '')} · ${fdt(sc.cleared_at)} · ${E(sc.cleared_by || '')}</div>` : ''}
      ${c.status === 'Invalidated' ? `<div class="iss block"><b>${E(T('Clearance invalidated'))}</b> · ${E(c.reason || '')}</div>` : ''}
      <div class="fc-tiles bl-tiles">${tile('Billed', money(c.billed), c.draft_total ? T('+ draft') + ' ' + rs(c.draft_total) : null)}${tile('Paid (confirmed)', money(c.paid), c.unconfirmed ? '+ ' + rs(c.unconfirmed) + ' ' + T('to confirm') : null)}${tile('Balance due', money(c.balance), c.credit ? T('credit') + ' ' + rs(c.credit) : null, c.balance > 0 ? 'bad' : '')}${tile('Clearance', st(c.status), c.cleared_at ? fdt(c.cleared_at) + ' · ' + (c.cleared_by || '') : c.blocker)}</div>
      <div class="bl-sub"><h4>${E(T('Invoices'))}${cancelled ? ` <span class="note">${cancelled} ${E(T('cancelled draft(s) hidden'))}</span>` : ''}</h4>${tbl([['Number', i => `<a href="#/billing/invoices/${enc(i.id)}"><b>${E(ref(i))}</b></a> <span class="small muted">${E(T(KIND[i.kind]))}</span>`], ['Status', i => st(i.status)], ['Lines', i => i.lines.length + (i.lines.some(l => l.included) ? ` <span class="bl-cover">${E(T('plan cover'))}</span>` : '')], ['Total', i => money(i.kind === 'credit' ? -i.total : i.total), 'r'], ['Balance', i => i.status === 'Issued' && i.kind === 'customer' ? money(i.balance) : '—', 'r'],
        ['', i => i.status === 'Draft' && w('billing.write') ? `<button class="btn sm pri" data-act="blIssue" data-id="${E(i.id)}">${E(T('Issue'))}</button>` : '']], live, { empty: 'No invoice yet: it is built when the fiche technique is completed.' })}
        ${w('billing.write') ? `<button class="btn sm" data-act="blRebuild" data-id="${id}">${E(T('Rebuild draft from the fiche'))}</button>` : ''}</div>
      <div class="bl-sub"><h4>${E(T('Payments'))}</h4>${tbl([['Received', p => fdt(p.received_at)], ['Amount', p => money(p.amount), 'r'], ['Method', p => E(T(p.method)) + (p.reference ? ' <span class="small muted">' + E(p.reference) + '</span>' : '')], ['Status', p => st(p.status)], ['', p => p.status === 'Recorded' && w('billing.confirm') ? (p.recorded_by === b.me ? `<span class="note">${E(T('another person confirms'))}</span>` : `<button class="btn sm pri" data-act="blPayOk" data-id="${E(p.id)}">${E(T('Confirm'))}</button> <button class="btn sm" data-act="blPayNo" data-id="${E(p.id)}">${E(T('Reject'))}</button>`) : '']], b.payments, { empty: 'No payment yet.' })}</div>
      <div class="grid g2"><div>${tagHtml}<div class="bl-sub"><h4>${E(T('QC photo references'))}</h4>${tbl([['Checkpoint', p => E(T(p.checkpoint.replace('_', ' ')))], ['Reference', p => E(p.ref)], ['Delete by', p => p.deleted_at ? st('Cleared') + ' <span class="small muted">' + E(T('deleted')) + ' ' + fdt(p.deleted_at) + '</span>' : E(fd(p.delete_by)) + (morgue ? ` <button class="btn sm" data-act="blPhotoDel" data-id="${E(p.id)}">${E(T('Deleted'))}</button>` : '')]], b.photos, { empty: 'No reference recorded.' })}
        ${morgue ? `<button class="btn sm" data-act="blPhoto" data-id="${id}">${E(T('Add QC photo reference'))}</button>` : ''}</div></div>
       <div><div class="bl-sub"><h4>${E(T('Intercompany'))}</h4>${tbl([['Kind', x => E(T(x.kind))], ['Amount', x => money(x.amount), 'r'], ['Status', x => st(x.status)]], b.intercompany, { empty: 'Generated at the release and at the close.' })}${w('billing.write') ? `<button class="btn sm" data-act="blIcGen" data-id="${id}">${E(T('Update recharges'))}</button>` : ''}</div>
        <div class="bl-sub"><h4>${E(T('Case close'))}</h4>${kv([['Operational close', cl.operational_at ? fdt(cl.operational_at) + ' · ' + E(cl.operational_by) : '—'], ['Financial close', cl.financial_at ? fdt(cl.financial_at) + ' · ' + E(cl.financial_by) : '—']])}
         <div class="bar">${!cl.operational_at && w('case.write') ? `<button class="btn sm" data-act="blCloseOp" data-id="${id}">${E(T('Close operationally'))}</button>` : ''}${cl.operational_at && !cl.financial_at && w('billing.confirm') ? `<button class="btn sm pri" data-act="blCloseFin" data-id="${id}">${E(T('Close financially'))}</button>` : ''}</div></div></div></div></div>`;
  };
})();
