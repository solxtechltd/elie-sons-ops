/* Elie & Sons — Funeral Scheme (12 Dec spec §3 and §8), in ERP 001's style.
   Contracts: search by NIC, name or number; onboarding with KYC documents and the Compliance Manager's approval; members closed
   one by one on a death; payments, invoices, reminders (recorded only), batch edits with a reason; the plans & entitlements editor.
   Monthly invoices (on the 25th, INVYYYY/MM/NNNN), arrears ageing, and the specialist services: Repatriation and Tombscare.
   Every rule is decided by the server (/api/scheme/...); this page only shows the reason when something is refused. */
'use strict';
(() => {
  const enc = encodeURIComponent, W = () => !ro();
  const monthLabel = s => s ? new Date(s + '-01T00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '—';
  const st = { cTab: 'members', q: '', status: '', sel: new Set(), aq: '', bucket: '', aAll: false, sTab: 'repat', invPeriod: '', invStatus: '', opts: null };
  const btn = (act, label, data, cls) => `<button type="button" class="btn sm ${cls || ''}" data-act="${act}"${Object.entries(data || {}).map(([k, v]) => ` data-${k}="${E(v)}"`).join('')}>${E(T(label))}</button>`;
  const tile = (k, v, d, cls) => `<div class="fc-tile ${cls || ''}"><div class="k">${E(T(k))}</div><div class="v">${v == null || v === '' ? '—' : v}</div>${d ? `<div class="d">${d}</div>` : ''}</div>`;
  const monthsTxt = m => m == null ? '—' : m === 0 ? T('Up to date') : m + ' ' + T(m === 1 ? 'month' : 'months');
  const monthsBadge = m => m == null ? '<span class="b">—</span>' : `<span class="b ${m === 0 ? 'ok' : m < 3 ? 'warn' : 'bad'}">${E(monthsTxt(m))}</span>`;
  const statusBadge = s => s === 'Closure pending' ? '<span class="b warn">' + E(T(s)) + '</span>' : badge(s);
  const seg = (name, list, cur) => `<div class="fc-seg sch-seg">${list.map(([v, l]) => `<button type="button" class="${String(cur) === String(v) ? 'on' : ''}" data-act="schSeg" data-seg="${E(name)}" data-v="${E(v)}">${E(T(l))}</button>`).join('')}</div>`;
  async function options() { if (!st.opts) st.opts = await api('GET', '/api/scheme/options'); return st.opts; }
  ACT.schSeg = d => { if (d.seg === 'aAll') st.aAll = d.v === '1'; else st[d.seg] = d.v; if (d.seg === 'status') st.sel.clear(); refresh(); };
  ACT.schGo = d => go(d.h);
  ACT.schFile = async d => { try { const r = await api('GET', '/api/scheme/files/' + enc(d.id)); window.open(URL.createObjectURL(r.blob), '_blank'); } catch (e) { fail(e); } };
  const fileBtn = id => id ? btn('schFile', 'View', { id }) : '<span class="b bad">' + E(T('No file')) + '</span>';
  const searchBox = (id, val, ph) => `<form class="sch-search" data-schsearch="${E(id)}"><input type="search" name="q" value="${E(val)}" placeholder="${E(T(ph))}" autocomplete="off"><button class="btn" type="submit">${E(T('Search'))}</button></form>`;
  function bindSearch(v, key) { const f = v.querySelector('[data-schsearch]'); if (f) f.onsubmit = ev => { ev.preventDefault(); st[key] = f.querySelector('input').value.trim(); refresh(); }; }
  const contractHash = no => '#/scheme/contracts/' + enc(no);
  const MODES = ['Cash', 'Standing order', 'Bank transfer', 'Card'];

  /* ================= Contracts ================= */
  PAGES.contracts = async (v, arg) => {
    if (arg && arg.startsWith('@plans')) return plansPage(v, arg.slice(7));
    if (arg) return contractPage(v, arg);
    const o = await options(), rows = await api('GET', '/api/scheme/contracts?q=' + enc(st.q) + '&status=' + enc(st.status));
    const w = W() && can('scheme.write'); S.schPlans = o.plans;
    v.innerHTML = `<div class="sch">
      <div class="bar sch-head"><h3>${E(T('Funeral Scheme contracts'))}</h3><span class="sp"></span>
        ${btn('schGo', 'Plans & entitlements', { h: '#/scheme/contracts/@plans' })}${w ? btn('schNew', 'New contract', {}, 'pri') : ''}</div>
      <div class="fc-card">
        <div class="sch-tools">${searchBox('contracts', st.q, 'NIC, name or contract number')}
          ${seg('status', [['', 'All'], ['Pending', 'Pending KYC'], ['Active', 'Active'], ['Closure pending', 'To close'], ['Closed', 'Closed']], st.status)}</div>
        ${w ? `<div class="bar sch-batch"><span class="note">${E(T('Tick contracts to change their plan or payment mode together (a reason is recorded for each).'))}</span><span class="sp"></span>${btn('schBatch', T('Batch edit') + ' (' + st.sel.size + ')', {}, st.sel.size ? 'pri' : '')}</div>` : ''}
        ${tbl([w ? ['', x => ['Pending', 'Active'].includes(x.status) ? `<input type="checkbox" class="sch-pick" data-no="${E(x.no)}"${st.sel.has(x.no) ? ' checked' : ''}>` : ''] : null,
          ['Contract', x => `<a href="${E(contractHash(x.no))}"><b>${E(x.no)}</b></a>${x.external_id ? `<div class="note">Akila ${E(x.external_id)}</div>` : ''}`], ['Policyholder', 'holder'], ['Plan', 'scheme'], ['Type', x => E(T(x.kind))],
          ['Members', x => E(x.members_active + ' / ' + x.members.length)], ['Paid up to', x => E(monthLabel(x.paid_to))], ['Arrears', x => ['Active', 'Closure pending'].includes(x.status) ? monthsBadge(x.months_outstanding) : '—'],
          ['Status', x => statusBadge(x.status)]].filter(Boolean), rows, { empty: st.q ? 'No contract matches this search.' : 'No contract yet.' })}
      </div></div>`;
    bindSearch(v, 'q');
    v.querySelectorAll('.sch-pick').forEach(c => c.onchange = () => { if (c.checked) st.sel.add(c.dataset.no); else st.sel.delete(c.dataset.no); const b = v.querySelector('[data-act=schBatch]'); if (b) { b.textContent = T('Batch edit') + ' (' + st.sel.size + ')'; b.classList.toggle('pri', st.sel.size > 0); } });
  };
  const planOpts = () => (S.schPlans || []).filter(p => p.active).map(p => [p.code, p.code + (p.monthly_contribution != null ? ' · Rs ' + p.monthly_contribution : '')]);
  ACT.schNew = async () => {
    const o = await options(); S.schPlans = o.plans;
    const mem = n => [{ t: 'html', w: 'w3', html: `<h4 class="sch-h4">${E(T(n === 1 ? 'Principal member' : 'Member') + (n > 1 ? ' ' + n : ''))}${n > 1 ? ' <span class="note">(' + E(T('optional')) + ')</span>' : ''}</h4>` },
      { k: 'm' + n + '_name', l: 'Full name', req: n === 1 }, { k: 'm' + n + '_nic', l: 'NIC' }, { k: 'm' + n + '_rel', l: 'Relationship', t: 'select', o: ['Principal', 'Spouse', 'Child', 'Parent', 'Other'], v: n === 1 ? 'Principal' : '' }, { k: 'm' + n + '_dob', l: 'Date of birth', t: 'date' }];
    ask(T('New scheme contract'), [{ k: 'holder', l: 'Policyholder', req: true, w: 'w2' }, { k: 'nic', l: 'Policyholder NIC' },
      { k: 'scheme', l: 'Plan', t: 'select', o: planOpts(), req: true }, { k: 'kind', l: 'Contract type', t: 'select', o: o.kinds, v: 'Single', blank: false }, { k: 'payment_mode', l: 'Payment mode', t: 'select', o: MODES },
      { k: 'monthly_contribution', l: 'Monthly contribution (Rs)', t: 'number', help: 'Leave empty to use the plan’s contribution' }, { k: 'effective_date', l: 'Effective date', t: 'date' }, { k: 'external_id', l: 'Akila reference (if any)' }]
      .concat(mem(1), mem(2), mem(3), mem(4)), 'Register (pending KYC)', b => {
      const members = [1, 2, 3, 4].map(n => ({ name: b['m' + n + '_name'], nic: b['m' + n + '_nic'], rel: b['m' + n + '_rel'], dob: b['m' + n + '_dob'] || null })).filter(m => m.name && m.name.trim());
      return api('POST', '/api/scheme/contracts', { holder: b.holder, nic: b.nic, scheme: b.scheme, kind: b.kind, payment_mode: b.payment_mode, monthly_contribution: b.monthly_contribution, effective_date: b.effective_date || null, external_id: b.external_id, members });
    }, { intro: `<p class="note">${E(T('The contract gets a temporary reference. Its number is assigned and cover starts once the Compliance Manager has approved the KYC documents.'))}</p>`, done: r => { toast(T('Registered as') + ' ' + r.no); go(contractHash(r.no)); } });
  };
  ACT.schBatch = async () => {
    if (!st.sel.size) return toast(T('Tick at least one contract first.'), true);
    const o = await options();
    ask(T('Batch edit') + ' — ' + st.sel.size + ' ' + T('contract(s)'), [{ k: 'scheme', l: 'New plan', t: 'select', o: o.plans.filter(p => p.active).map(p => p.code) }, { k: 'payment_mode', l: 'New payment mode', t: 'select', o: MODES },
      { k: 'reason', l: 'Reason (kept in the audit trail)', req: true, w: 'w3' }], 'Apply to all', b => api('POST', '/api/scheme/contracts/batch', { nos: [...st.sel], scheme: b.scheme || null, payment_mode: b.payment_mode || null, reason: b.reason }),
      { intro: `<p class="note">${E([...st.sel].join(', '))}</p>`, done: r => { st.sel.clear(); toast(r.updated + ' ' + T('contract(s) updated.')); refresh(); } });
  };

  /* ---------- one contract ---------- */
  async function contractPage(v, no) {
    const c = await api('GET', '/api/scheme/contracts/' + enc(no)), w = W(), sw = w && can('scheme.write'), kw = w && can('scheme.approve');
    S.schC = c;
    const live = ['Active', 'Closure pending'].includes(c.status), m = c.months_outstanding;
    const banner = c.status === 'Pending' ? `<div class="fc-banner warn"><div><b>${E(T('Waiting for KYC approval'))}</b><span>${E(c.kyc.missing.length ? T('Documents still to approve') + ': ' + c.kyc.missing.map(T).join(', ') : T('All required documents are approved: the Compliance Manager can activate the contract.'))}</span></div><b>${E(c.no)}</b></div>`
      : c.status === 'Closure pending' ? `<div class="fc-banner warn"><div><b>${E(T('No covered member left'))}</b><span>${E(T('The Compliance Manager validates the closure of the contract.'))}</span></div><b>${E(c.no)}</b></div>`
      : c.status === 'Active' ? `<div class="fc-banner ${m ? 'warn' : 'ok'}"><div><b>${E(c.holder)}</b><span>${E(c.scheme)} · ${E(T(c.kind))} · ${E(m ? monthsTxt(m) + ' ' + T('outstanding') : T('Contributions up to date'))}</span></div><b>${E(c.no)}</b></div>`
      : `<div class="fc-banner sch-off"><div><b>${E(c.holder)}</b><span>${E(T(c.status))}${c.close_reason ? ' · ' + E(c.close_reason) : ''}${c.reject_reason ? ' · ' + E(c.reject_reason) : ''}</span></div><b>${E(c.no)}</b></div>`;
    const acts = [c.status === 'Pending' && kw && btn('schApprove', 'Approve & activate', { no: c.no }, 'pri'), c.status === 'Pending' && kw && btn('schReject', 'Reject', { no: c.no }),
      live && sw && btn('schPay', 'Record payment', { no: c.no }, c.status === 'Active' ? 'pri' : ''), live && sw && btn('schRemind', 'Record reminder', { no: c.no }),
      ['Pending', 'Active'].includes(c.status) && sw && btn('schEdit', 'Edit', { no: c.no }), ['Pending', 'Active'].includes(c.status) && sw && btn('schAddMember', 'Add member', { no: c.no }),
      live && kw && btn('schClose', c.status === 'Closure pending' ? 'Validate closure' : 'Close contract', { no: c.no }, c.status === 'Closure pending' ? 'pri' : 'danger')].filter(Boolean).join('');
    const tabs = [['members', T('Members') + ' (' + c.members.length + ')'], ['kyc', T('KYC documents') + ' (' + c.kyc.docs.length + ')'], ['payments', T('Payments') + ' (' + c.payments.length + ')'], ['invoices', T('Invoices') + ' (' + c.invoices.length + ')'], ['reminders', T('Reminders') + ' (' + c.reminders.length + ')'], ['plan', 'Plan entitlements']]
      .concat(c.cases ? [['cases', T('Funeral cases') + ' (' + c.cases.length + ')']] : []).concat(c.audit ? [['audit', 'History']] : []);
    if (!tabs.some(t => t[0] === st.cTab)) st.cTab = 'members';
    v.innerHTML = `<div class="sch">
      <div class="bar sch-head"><a href="#/scheme/contracts" class="btn sm">← ${E(T('Contracts'))}</a><h3>${E(c.holder)}</h3>${statusBadge(c.status)}<span class="sp"></span>${acts}</div>
      ${banner}
      <div class="fc-tiles">${tile('Plan', E(c.scheme), c.monthly_contribution_effective != null ? 'Rs ' + E(c.monthly_contribution_effective) + ' / ' + E(T('month')) + (c.monthly_contribution != null ? ' (' + E(T('contract rate')) + ')' : '') : E(T('No contribution set')), c.monthly_contribution_effective == null && live ? 'bad' : '')}
        ${tile('Contract type', E(T(c.kind)))}${tile('Date of entry', c.entry_date ? E(fd(c.entry_date)) : null)}${tile('Effective date', c.effective_date ? E(fd(c.effective_date)) : null)}
        ${tile('Paid up to', E(monthLabel(c.paid_to)), live ? E(monthsTxt(m)) + (c.arrears_amount ? ' · Rs ' + E(c.arrears_amount) : '') : (c.last_paid ? E(T('last payment') + ' ' + fd(c.last_paid)) : ''), live && m ? 'bad' : '')}
        ${tile('Payment mode', E(c.payment_mode || ''))}${c.temp_ref && c.temp_ref !== c.no ? tile('Temporary reference', E(c.temp_ref), c.approved_by_name ? E(T('approved by') + ' ' + c.approved_by_name) : '') : ''}${c.external_id ? tile('Akila reference', E(c.external_id)) : ''}</div>
      <div class="fc-card">${seg('cTab', tabs, st.cTab)}<div class="sch-tab">${contractTab(c, sw, kw)}</div></div></div>`;
  }
  function contractTab(c, sw, kw) {
    const live = ['Active', 'Closure pending'].includes(c.status);
    if (st.cTab === 'members') return tbl([['Name', x => `<b>${E(x.name)}</b>`], ['NIC', 'nic'], ['Relationship', x => E(T(x.rel || '—'))], ['Date of birth', x => x.dob ? E(fd(x.dob)) : '—'], ['Status', x => badge(x.status === 'Deceased' ? 'Closed' : x.status === 'Removed' ? 'Cancelled' : 'Active') + (x.status !== 'Active' ? ' <span class="note">' + E(T(x.status)) + '</span>' : '')],
      ['Funeral case', x => x.case_id ? (can('case.read') ? caseLink(x.case_id) : E(x.case_id)) : '—'], ['Closed', x => x.closed_at ? E(fdt(x.closed_at)) + `<div class="note">${E(x.close_reason || '')}</div>` : '—'],
      ['', x => x.status === 'Active' && live && sw ? btn('schCloseMember', 'Record death / remove', { no: c.no, id: x.id }) : x.status !== 'Active' && live && kw ? btn('schReinstate', 'Reinstate', { no: c.no, id: x.id }) : '']], c.members, { empty: 'No member recorded.' })
      + `<p class="note">${E(c.kind === 'Single' ? T('Single contract: a death closes the contract once the Compliance Manager has validated it.') : T('Family or combined contract: a death closes only that member; cover continues for the others.'))}</p>`;
    if (st.cTab === 'kyc') {
      const memberName = id => (c.members.find(x => x.id === id) || {}).name || '';
      return `<div class="sch-req">${c.kyc.required.map(t => `<span class="fc-pill ${c.kyc.missing.includes(t) ? 'sch-miss' : 'sch-have'}">${c.kyc.missing.includes(t) ? '○' : '✓'} ${E(T(t))}</span>`).join('')}</div>
        ${tbl([['Document', x => `<b>${E(T(x.doc_type))}</b>${x.member_id ? `<div class="note">${E(memberName(x.member_id))}</div>` : ''}`], ['Uploaded', x => E(fdt(x.uploaded_at))], ['Status', x => badge(x.status === 'Uploaded' ? 'Pending' : x.status)], ['Review', x => x.reviewed_at ? E(fdt(x.reviewed_at)) + (x.note ? `<div class="note">${E(x.note)}</div>` : '') : '—'], ['', x => fileBtn(x.file_id)],
          ['', x => x.status === 'Uploaded' && kw ? btn('schKyc', 'Approve', { id: x.id, d: 'Approved' }, 'pri') + ' ' + btn('schKyc', 'Reject', { id: x.id, d: 'Rejected' }) : '']], c.kyc.docs, { empty: 'No document uploaded yet.' })}
        ${sw && !['Closed', 'Rejected'].includes(c.status) ? `<div class="bar">${btn('schKycAdd', 'Upload a document', { no: c.no }, 'pri')}<span class="note">${E(T('NIC, recent proof of address, marriage or birth certificate where applicable, and the signed contract.'))}</span></div>` : ''}`;
    }
    if (st.cTab === 'payments') return tbl([['Received', x => E(fd(new Date(x.received_at + 4 * 3600e3).toISOString().slice(0, 10)))], ['Amount', x => E(rs(x.amount)), 'r'], ['Covers', x => E(monthLabel(x.period_from) + ' → ' + monthLabel(x.period_to))], ['Method', 'method'], ['Reference', 'reference'], ['Recorded by', 'recorded_by']], c.payments, { empty: 'No payment recorded here yet.' });
    if (st.cTab === 'invoices') return tbl([['Invoice', x => `<b>${E(x.id)}</b>`], ['Month', x => E(monthLabel(x.period))], ['Issued', x => E(x.issue_date ? fd(x.issue_date) : '')], ['Amount', x => E(rs(x.amount)), 'r'], ['VAT', x => E(rs(x.vat)), 'r'], ['Status', x => badge(x.status)]], c.invoices, { empty: 'No invoice issued yet.' });
    if (st.cTab === 'reminders') return tbl([['When', x => E(fdt(x.at))], ['Channel', 'channel'], ['Arrears then', x => E(monthsTxt(x.months_outstanding))], ['By', 'by'], ['Note', 'note']], c.reminders, { empty: 'No reminder recorded.' }) + `<p class="note">${E(T('Reminders are recorded here only: the system does not send emails, WhatsApp messages or SMS.'))}</p>`;
    if (st.cTab === 'plan') return tbl([['Included item', x => E(x.label)], ['Quantity', x => E(x.qty), 'r'], ['Note', 'note']], c.entitlements, { empty: 'No entitlement set for this plan yet.' }) + `<div class="bar">${btn('schGo', 'Open the plan editor', { h: '#/scheme/contracts/@plans/' + enc(c.scheme) })}</div>`;
    if (st.cTab === 'cases') return tbl([['Case', x => caseLink(x.id)], ['Deceased', 'deceased'], ['Date of death', x => x.dod ? E(fd(x.dod)) : '—'], ['Status', x => badge(x.status)]], c.cases, { empty: 'No funeral case on this contract.' });
    if (st.cTab === 'audit') return tbl([['When', x => E(fdt(x.at))], ['User', 'username'], ['Action', 'action'], ['Reason', 'reason']], c.audit, { empty: 'No history.' });
    return '';
  }
  ACT.schApprove = d => ask(T('Approve & activate') + ' ' + d.no, [{ k: 'note', l: 'Note (optional)', w: 'w3' }], 'Approve', b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/approve', b),
    { intro: `<p class="note">${E(T('The contract number is assigned now and cover starts. You cannot approve a contract you registered yourself.'))}</p>`, done: r => { toast(T('Contract number') + ' ' + r.no); go(contractHash(r.no)); } });
  ACT.schReject = d => ask(T('Reject onboarding') + ' ' + d.no, [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Reject', b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/reject', b));
  ACT.schKyc = d => ask(T(d.d === 'Approved' ? 'Approve document' : 'Reject document'), [{ k: 'note', l: d.d === 'Approved' ? 'Note (optional)' : 'Reason', req: d.d !== 'Approved', w: 'w3' }], d.d === 'Approved' ? 'Approve' : 'Reject',
    b => api('POST', '/api/scheme/kyc/' + enc(d.id) + '/review', { decision: d.d, note: b.note }));
  ACT.schKycAdd = d => { const c = S.schC; ask(T('Upload a KYC document'), [{ k: 'doc_type', l: 'Document', t: 'select', o: c.options.doc_types.map(x => [x, T(x)]), req: true, v: c.kyc.missing[0] || '' }, { k: 'member_id', l: 'Member (optional)', t: 'select', o: c.members.map(x => [x.id, x.name]) },
    { k: 'file', l: 'Scan or photo (PDF or image)', t: 'file', req: true, w: 'w3' }, { k: 'note', l: 'Note', w: 'w3' }], 'Upload', b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/kyc', { doc_type: b.doc_type, member_id: b.member_id || null, file_id: b.fileId, note: b.note })); };
  ACT.schPay = d => { const c = S.schC && S.schC.no === d.no ? S.schC : null;
    ask(T('Record a payment') + ' — ' + d.no, [{ k: 'amount', l: 'Amount (Rs)', t: 'number', req: true }, { k: 'period_to', l: 'Paid up to (month)', t: 'month', help: 'Leave empty to work it out from the monthly contribution' }, { k: 'method', l: 'Method', t: 'select', o: (c ? c.options.methods : null) || ['Cash', 'Standing order', 'Bank transfer', 'Card', 'Cheque', 'Mobile payment', 'Other'], req: true, v: 'Cash' },
      { k: 'reference', l: 'Receipt or bank reference', req: true }, { k: 'received_at', l: 'Date received', t: 'date', v: new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10) }], 'Record payment',
      b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/payments', b), { intro: c ? `<p class="note">${E(T('Paid up to') + ' ' + monthLabel(c.paid_to) + ' · ' + monthsTxt(c.months_outstanding))}${c.arrears_amount ? ' · Rs ' + E(c.arrears_amount) : ''}</p>` : '', done: r => { toast(T('Paid up to') + ' ' + monthLabel(r.paid_to) + (r.invoices_settled.length ? ' · ' + r.invoices_settled.length + ' ' + T('invoice(s) settled') : '')); refresh(); } }); };
  ACT.schRemind = d => ask(T('Record a reminder') + ' — ' + d.no, [{ k: 'channel', l: 'Channel', t: 'select', o: ['Email', 'WhatsApp', 'SMS'], req: true, blank: false }, { k: 'note', l: 'Note', w: 'w3' }], 'Record',
    b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/reminders', b), { intro: `<p class="note">${E(T('Records that the client was reminded. Nothing is sent by the system.'))}</p>`, ok: T('Reminder recorded.') });
  ACT.schEdit = async () => { const c = S.schC, o = await options(); S.schPlans = o.plans;
    ask(T('Edit contract') + ' ' + c.no, [{ k: 'holder', l: 'Policyholder', v: c.holder, req: true, w: 'w2' }, { k: 'scheme', l: 'Plan', t: 'select', o: planOpts(), v: c.scheme, blank: false }, { k: 'kind', l: 'Contract type', t: 'select', o: o.kinds, v: c.kind, blank: false },
      { k: 'payment_mode', l: 'Payment mode', t: 'select', o: MODES, v: c.payment_mode }, { k: 'monthly_contribution', l: 'Contract rate (Rs per month)', t: 'number', v: c.monthly_contribution, help: 'Empty: the plan’s contribution applies' },
      { k: 'effective_date', l: 'Effective date', t: 'date', v: c.effective_date }, { k: 'external_id', l: 'Akila reference', v: c.external_id }, { k: 'reason', l: 'Reason for the change', req: c.status !== 'Pending', w: 'w3' }], 'Save',
      b => api('PATCH', '/api/scheme/contracts/' + enc(c.no), Object.assign({}, b, { monthly_contribution: b.monthly_contribution === '' ? null : b.monthly_contribution, effective_date: b.effective_date || null }))); };
  ACT.schAddMember = d => ask(T('Add a covered member') + ' — ' + d.no, [{ k: 'name', l: 'Full name', req: true, w: 'w2' }, { k: 'nic', l: 'NIC' }, { k: 'rel', l: 'Relationship', t: 'select', o: ['Spouse', 'Child', 'Parent', 'Other'] }, { k: 'dob', l: 'Date of birth', t: 'date' },
    { k: 'reason', l: 'Reason (required on an active contract)', w: 'w3' }], 'Add member', b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/members', Object.assign({}, b, { dob: b.dob || null })));
  ACT.schCloseMember = d => { const c = S.schC, mem = c.members.find(x => x.id === d.id) || {}, cases = (c.cases || []).filter(k => k.status !== 'Cancelled');
    const last = c.members.filter(x => x.status === 'Active').length === 1;
    ask(T('Close member') + ' — ' + mem.name, [{ k: 'status', l: 'Outcome', t: 'select', o: [['Deceased', T('Deceased')], ['Removed', T('Removed from the contract')]], v: 'Deceased', blank: false },
      { k: 'case_id', l: 'Funeral case', t: 'select', o: cases.map(k => [k.id, k.id + ' · ' + (k.deceased || '') + ' · ' + T(k.status)]), help: cases.length ? 'The case created on the first call for this contract' : 'No funeral case on this contract yet' },
      { k: 'no_case_reason', l: 'If there is no funeral case, why', w: 'w3' }, { k: 'reason', l: 'Reason (kept in the audit trail)', req: true, w: 'w3' }], 'Close member',
      b => api('POST', '/api/scheme/contracts/' + enc(c.no) + '/members/' + enc(d.id) + '/close', Object.assign({}, b, { case_id: b.case_id || null })),
      { intro: `<div class="iss warn">${E(last ? T('This is the last covered member: the contract goes to the Compliance Manager for closure, and no further invoice is issued.') : T('Only this member is closed: cover continues for the other members.'))}</div>`,
        done: r => { toast(r.contract_status === 'Closure pending' ? T('Member closed. The contract waits for closure validation.') : T('Member closed. Cover continues for') + ' ' + r.remaining + ' ' + T('member(s).')); refresh(); } }); };
  ACT.schReinstate = d => ask(T('Reinstate member'), [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Reinstate', b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/members/' + enc(d.id) + '/reinstate', b));
  ACT.schClose = d => ask(T('Close contract') + ' ' + d.no, [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Close contract', b => api('POST', '/api/scheme/contracts/' + enc(d.no) + '/close', b),
    { intro: `<p class="note">${E(T('A closed contract receives no further invoice; unpaid invoices for later months are cancelled. You cannot validate a closure you requested yourself.'))}</p>` });

  /* ---------- plans & entitlements ---------- */
  let ED = null; // entitlement rows being edited
  async function plansPage(v, code) {
    if (code) return entPage(v, code);
    const plans = await api('GET', '/api/scheme/plans'), w = W() && can('scheme.write');
    S.schPlanList = plans;
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><a href="#/scheme/contracts" class="btn sm">← ${E(T('Contracts'))}</a><h3>${E(T('Plans & entitlements'))}</h3><span class="sp"></span>${w ? btn('schPlan', 'New plan', {}, 'pri') : ''}</div>
      <p class="note">${E(T('What each plan includes. The fiche technique ticks these items automatically for a scheme member; anything else is priced as an extra.'))}</p>
      <div class="sch-plans">${plans.map(p => `<div class="fc-card sch-plan"><div class="bar"><h3>${E(p.code)}</h3>${p.active ? '' : '<span class="b">' + E(T('Inactive')) + '</span>'}${p.managed ? '' : '<span class="b warn">' + E(T('From contracts only')) + '</span>'}</div>
        <div class="fc-tiles">${tile('Monthly contribution', p.monthly_contribution != null ? 'Rs ' + E(p.monthly_contribution) : null)}${tile('Included items', E(p.entitlements))}${tile('Contracts', E(p.contracts))}${tile('Version', E(p.version || '—'), p.effective_from ? E(T('from') + ' ' + fd(p.effective_from)) : '')}</div>
        <div class="bar">${btn('schGo', 'Entitlements', { h: '#/scheme/contracts/@plans/' + enc(p.code) }, 'pri')}${w ? btn('schPlan', 'Edit plan', { code: p.code }) : ''}</div></div>`).join('') || '<p class="muted">' + E(T('No plan yet.')) + '</p>'}</div></div>`;
  }
  ACT.schPlan = d => { const p = (S.schPlanList || []).find(x => x.code === d.code) || {};
    ask(d.code ? T('Edit plan') + ' ' + d.code : T('New plan'), [d.code ? null : { k: 'code', l: 'Plan code (as in Akila)', req: true }, { k: 'name', l: 'Name', v: p.name }, { k: 'monthly_contribution', l: 'Monthly contribution (Rs)', t: 'number', v: p.monthly_contribution },
      { k: 'effective_from', l: 'Effective from', t: 'date', v: p.effective_from }, { k: 'active', l: 'Active', t: 'check', v: d.code ? !!p.active : true }, { k: 'reason', l: 'Reason', w: 'w3' }], 'Save plan',
      b => api('POST', '/api/scheme/plans', Object.assign({}, b, { code: d.code || b.code, monthly_contribution: b.monthly_contribution === '' ? null : b.monthly_contribution, effective_from: b.effective_from || null }))); };
  async function entPage(v, code) {
    const r = await api('GET', '/api/scheme/plans/' + enc(code) + '/entitlements'), w = W() && can('scheme.write');
    if (!ED || ED.code !== code) ED = { code, rows: r.items.map(i => ({ item_id: i.item_id, qty: i.qty, note: i.note || '' })), dirty: false };
    const groups = {}; r.catalogue.forEach(i => (groups[i.cat] = groups[i.cat] || []).push(i));
    const itemSel = (i, val) => `<select data-ent="item_id" data-i="${i}"${w ? '' : ' disabled'}><option value="">—</option>${Object.entries(groups).map(([g, l]) => `<optgroup label="${E(T(g))}">${l.map(x => opt(x.id, x.label, val)).join('')}</optgroup>`).join('')}</select>`;
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><a href="#/scheme/contracts/@plans" class="btn sm">← ${E(T('Plans'))}</a><h3>${E(code)}</h3><span class="b info">v${E(r.plan.version || 0)}</span><span class="sp"></span>${ED.dirty ? '<span class="b warn">' + E(T('Not saved')) + '</span>' : ''}</div>
      <div class="fc-card"><h4 class="sch-h4">${E(T('Included in the plan'))}</h4>
        <div class="tw"><table class="sch-ent"><thead><tr><th>${E(T('Item'))}</th><th class="r">${E(T('Quantity'))}</th><th>${E(T('Note'))}</th><th></th></tr></thead><tbody>
        ${ED.rows.map((x, i) => `<tr><td>${itemSel(i, x.item_id)}</td><td class="r"><input data-ent="qty" data-i="${i}" type="number" min="0" step="any" value="${E(x.qty)}"${w ? '' : ' disabled'}></td><td><input data-ent="note" data-i="${i}" value="${E(x.note)}"${w ? '' : ' disabled'}></td><td>${w ? btn('schEntDel', '✕', { i }) : ''}</td></tr>`).join('') || `<tr><td colspan="4" class="muted">${E(T('Nothing included yet.'))}</td></tr>`}
        </tbody></table></div>
        ${w ? `<div class="bar">${btn('schEntAdd', 'Add an item')}<span class="sp"></span>${btn('schEntReset', 'Discard changes')}${btn('schEntSave', 'Save entitlements', {}, 'pri')}</div>` : ''}</div></div>`;
    v.querySelectorAll('[data-ent]').forEach(el => el.onchange = () => { ED.rows[+el.dataset.i][el.dataset.ent] = el.value; ED.dirty = true; });
  }
  ACT.schEntAdd = () => { ED.rows.push({ item_id: '', qty: 1, note: '' }); ED.dirty = true; refresh(); };
  ACT.schEntDel = d => { ED.rows.splice(+d.i, 1); ED.dirty = true; refresh(); };
  ACT.schEntReset = () => { ED = null; refresh(); };
  ACT.schEntSave = () => ask(T('Save entitlements') + ' — ' + ED.code, [{ k: 'reason', l: 'Reason for the change', w: 'w3' }], 'Save', b => api('PUT', '/api/scheme/plans/' + enc(ED.code) + '/entitlements', { items: ED.rows.filter(x => x.item_id), reason: b.reason }),
    { intro: `<p class="note">${E(ED.rows.filter(x => x.item_id).length + ' ' + T('item(s)'))}. ${E(T('Cases already started keep the entitlements recorded on their fiche.'))}</p>`, done: r => { ED = null; toast(T('Saved — version') + ' ' + r.version); refresh(); } });

  /* ================= Monthly invoices ================= */
  PAGES.schemeinv = async v => {
    const o = await options(), period = st.invPeriod || o.current_period;
    const r = await api('GET', '/api/scheme/invoices?period=' + enc(period) + '&status=' + enc(st.invStatus)), w = W() && can('scheme.write');
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><h3>${E(T('Monthly contribution invoices'))}</h3><span class="sp"></span>
        <label class="fc-pill"><small>${E(T('Month'))}</small><input type="month" id="schInvP" value="${E(period)}" max="${E(o.current_period)}"></label>${w ? btn('schRun', T('Issue invoices for') + ' ' + monthLabel(period), { p: period }, 'pri') : ''}</div>
      <p class="note">${E(T('One invoice per active contract and month, issued on day') + ' ' + o.invoice_day + ', ' + T('numbered INVYYYY/MM/0001 without gaps. Running the month again only adds contracts not yet invoiced; closed contracts are never invoiced.'))} ${E(T('VAT rate in use') + ': ' + o.vat_pct + '%')}</p>
      <div class="fc-tiles">${tile('Invoices', E(r.totals.count))}${tile('Unpaid', 'Rs ' + E(r.totals.issued))}${tile('Paid', 'Rs ' + E(r.totals.paid))}${tile('Cancelled', 'Rs ' + E(r.totals.cancelled))}</div>
      <div class="fc-card">${seg('invStatus', [['', 'All'], ['Issued', 'Unpaid'], ['Paid', 'Paid'], ['Cancelled', 'Cancelled']], st.invStatus)}
        ${tbl([['Invoice', x => `<b>${E(x.id)}</b>`], ['Contract', x => `<a href="${E(contractHash(x.contract_no))}">${E(x.contract_no)}</a>`], ['Policyholder', 'holder'], ['Plan', 'scheme'], ['Issued', x => E(x.issue_date ? fd(x.issue_date) : '')], ['Amount', x => E(rs(x.amount)), 'r'], ['VAT', x => E(rs(x.vat)), 'r'],
          ['Status', x => badge(x.status) + (x.cancel_reason ? `<div class="note">${E(x.cancel_reason)}</div>` : '')], ['', x => x.status === 'Issued' && w ? btn('schInvCancel', 'Cancel', { id: x.id }) : '']], r.rows, { empty: 'No invoice for this month yet.' })}</div>
      ${r.periods.length ? `<p class="note">${E(T('Months invoiced'))}: ${r.periods.map(p => `<a href="#" data-act="schSeg" data-seg="invPeriod" data-v="${E(p.period)}">${E(monthLabel(p.period))} (${p.n})</a>`).join(' · ')}</p>` : ''}</div>`;
    const p = v.querySelector('#schInvP'); if (p) p.onchange = () => { st.invPeriod = p.value; refresh(); };
  };
  ACT.schRun = d => ask(T('Issue invoices for') + ' ' + monthLabel(d.p), [], 'Issue invoices', () => api('POST', '/api/scheme/invoices/run', { period: d.p }), {
    intro: `<p class="note">${E(T('Contracts already invoiced for this month are left as they are.'))}</p>`,
    done: r => { openModal(T('Invoices issued') + ' — ' + monthLabel(r.period), `<div class="fc-tiles">${tile('New invoices', E(r.created.length), r.created.length ? E(r.created[0] + ' → ' + r.created[r.created.length - 1]) : '')}${tile('Already invoiced', E(r.already))}${tile('Not active (not invoiced)', E(r.not_active))}</div>
      ${r.skipped.length ? '<h4 class="sch-h4">' + E(T('Not invoiced')) + '</h4>' + tbl([['Contract', 'no'], ['Why', x => E(T(x.reason))]], r.skipped) : ''}<div class="bar"><button class="btn pri" data-act="closeModal">${E(T('Close'))}</button></div>`); S.stale = true; } });
  ACT.schInvCancel = d => ask(T('Cancel invoice') + ' ' + d.id, [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Cancel invoice', b => api('POST', '/api/scheme/invoices/' + enc(d.id) + '/cancel', b), { intro: `<p class="note">${E(T('The number stays in the sequence, marked cancelled.'))}</p>` });

  /* ================= Arrears ================= */
  PAGES.arrears = async v => {
    const r = await api('GET', '/api/scheme/arrears?q=' + enc(st.aq) + (st.bucket ? '&bucket=' + enc(st.bucket) : '') + (st.aAll ? '&all=1' : '')), w = W() && can('scheme.write');
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><h3>${E(T('Contribution arrears'))}</h3><span class="sp"></span>${searchBox('arrears', st.aq, 'NIC, name or contract number')}</div>
      <div class="sch-buckets">${r.buckets.map(b => `<button type="button" class="fc-tile sch-bucket${st.bucket === b.bucket ? ' on' : ''}${b.bucket !== 'Up to date' && b.contracts ? ' bad' : ''}" data-act="schSeg" data-seg="bucket" data-v="${st.bucket === b.bucket ? '' : E(b.bucket)}"><div class="k">${E(T(b.bucket))}</div><div class="v">${E(b.contracts)}</div><div class="d">${b.amount ? 'Rs ' + E(b.amount) : '&nbsp;'}</div></button>`).join('')}</div>
      <div class="fc-card"><div class="bar"><span class="note">${E(st.bucket ? T('Showing') + ': ' + T(st.bucket) : st.aAll ? T('All active contracts') : T('Contracts with contributions outstanding'))} · ${r.rows.length}</span><span class="sp"></span>${seg('aAll', [['', 'Outstanding only'], ['1', 'All']], st.aAll ? '1' : '')}</div>
        ${tbl([['Contract', x => `<a href="${E(contractHash(x.no))}"><b>${E(x.no)}</b></a>`], ['Policyholder', 'holder'], ['Plan', 'scheme'], ['Paid up to', x => E(monthLabel(x.paid_to))], ['Outstanding', x => monthsBadge(x.months_outstanding)], ['Amount due', x => x.arrears_amount != null ? E(rs(x.arrears_amount)) : '—', 'r'],
          ['Payment mode', 'payment_mode'], ['Last reminder', x => x.last_reminder ? E(fdt(x.last_reminder)) : '—'], ['', x => w ? btn('schRemind', 'Reminder', { no: x.no }) + ' ' + btn('schPay', 'Payment', { no: x.no }, 'pri') : '']], r.rows, { empty: 'No contract in arrears.' })}
        <p class="note">${E(T('Outstanding monthly contributions must be settled before a funeral process starts for a scheme member. Reminders are recorded only; nothing is sent.'))}</p></div></div>`;
    bindSearch(v, 'aq');
  };

  /* ================= Repatriation & Tombscare ================= */
  PAGES.specialist = async (v, arg) => {
    if (!can('case.read')) { v.innerHTML = `<div class="iss warn">${E(T('Repatriation and Tombscare orders are linked to funeral cases: your role cannot open funeral cases.'))}</div>`; return; }
    if (arg && arg.startsWith('rp:')) return repatPage(v, arg.slice(3));
    if (arg && arg.startsWith('tc:')) return tombPage(v, arg.slice(3));
    const w = W() && can('case.write|scheme.write');
    let body;
    if (st.sTab === 'tomb') {
      const list = await api('GET', '/api/scheme/tombscare');
      body = `<div class="bar"><span class="note">${E(T('Tombstone and memorial work: location, scope, schedule, staff, completion photos and billing.'))}</span><span class="sp"></span>${w ? btn('schTombNew', 'New Tombscare order', {}, 'pri') : ''}</div>
        ${tbl([['Order', x => `<b>${E(x.id)}</b>`], ['Customer', 'customer'], ['Location', 'location'], ['Scope', x => E(String(x.scope).slice(0, 80))], ['Scheduled', x => x.scheduled_at ? E(fdt(x.scheduled_at)) : '—'], ['Case', x => x.case_id ? E(x.case_id) : '—'],
          ['Evidence', x => E(x.evidence_file_ids.length)], ['Status', x => badge(x.status) + (x.recurring ? ' <span class="b info">' + E(T('Recurring')) + '</span>' : '')]], list, { empty: 'No Tombscare order.', go: x => '#/scheme/specialist/tc:' + x.id })}`;
    } else {
      const r = await api('GET', '/api/scheme/repatriations');
      body = `${r.waiting.length ? `<div class="iss warn"><b>${E(T('Repatriation cases without a specialist record'))}</b><div class="sch-wait">${r.waiting.map(k => `<span class="fc-pill">${caseLink(k.id)} ${E(k.deceased || '')} ${k.death_country ? '· ' + E(k.death_country) : ''} ${w ? btn('schRepNew', 'Open repatriation', { case: k.id, country: k.death_country || '' }, 'pri') : ''}</span>`).join('')}</div></div>` : ''}
        <div class="bar"><span class="note">${E(T('Each repatriation is linked to its funeral case. The document checklist is entered by the responsible team for each case: country and carrier requirements are not pre-set.'))}</span><span class="sp"></span>${w ? btn('schRepNew', 'New repatriation') : ''}</div>
        ${tbl([['Repatriation', x => `<b>${E(x.id)}</b>`], ['Case', x => E(x.case_id) + (x.case && x.case.deceased ? ' <span class="note">' + E(x.case.deceased) + '</span>' : '')], ['Direction', x => E(T(x.direction))], ['From → to', x => E((x.origin_country || '—') + ' → ' + (x.destination || '—'))],
          ['Carrier', 'carrier'], ['Documents ready', x => { const ok = x.docs.filter(d => ['Ready', 'Waived'].includes(d.status)).length; return `<span class="b ${x.docs.length && ok === x.docs.length ? 'ok' : 'warn'}">${ok} / ${x.docs.length}</span>`; }], ['Status', x => badge(x.status)]], r.rows, { empty: 'No repatriation yet.', go: x => '#/scheme/specialist/rp:' + x.id })}`;
    }
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><h3>${E(T('Specialist services'))}</h3><span class="sp"></span>${seg('sTab', [['repat', 'Repatriation'], ['tomb', 'Tombscare']], st.sTab)}</div><div class="fc-card">${body}</div></div>`;
  };
  const steps = (cur, list) => `<ol class="fc-steps">${list.map((s, i) => { const k = list.indexOf(cur); return `<li class="${i === k ? 'on' : i < k ? 'done' : ''}"><span class="dot">${i < k ? '✓' : i + 1}</span><span>${E(T(s))}</span></li>`; }).join('')}</ol>`;
  ACT.schRepNew = d => ask(T('Open a repatriation'), [{ k: 'case_id', l: 'Funeral case', v: d.case || '', req: true }, { k: 'direction', l: 'Direction', t: 'select', o: [['inbound', T('Inbound (to Mauritius)')], ['outbound', T('Outbound (from Mauritius)')]], v: 'inbound', blank: false },
    { k: 'origin_country', l: 'Origin', v: d.country || '' }, { k: 'destination', l: 'Destination' }, { k: 'responsible', l: 'Responsible party', req: true }, { k: 'carrier', l: 'Transport provider' }, { k: 'itinerary', l: 'Itinerary', t: 'textarea', w: 'w3' }], 'Open',
    b => api('POST', '/api/scheme/repatriations', b), { done: r => go('#/scheme/specialist/rp:' + r.id) });
  let RD = null; // checklist and costs being edited
  async function repatPage(v, id) {
    const x = await api('GET', '/api/scheme/repatriations/' + enc(id)), w = W() && can('case.write|scheme.write'), open = !['Completed', 'Cancelled'].includes(x.status) && w, o = await options();
    if (!RD || RD.id !== id) RD = { id, docs: x.docs.map(d => Object.assign({}, d)), costs: x.costs.map(c => Object.assign({}, c)), dirty: false };
    const i = o.repat_status.indexOf(x.status), next = o.repat_status[i + 1];
    const dis = open ? '' : ' disabled';
    const docRow = (d, n) => `<tr><td><input data-rd="name" data-i="${n}" value="${E(d.name)}"${dis}></td><td><select data-rd="status" data-i="${n}"${dis}>${o.repat_doc_status.map(s => opt(s, T(s), d.status)).join('')}</select></td><td><input data-rd="note" data-i="${n}" value="${E(d.note || '')}"${dis}></td><td>${open ? btn('schRdDel', '✕', { i: n }) : ''}</td></tr>`;
    const costRow = (c, n) => `<tr><td><input data-rc="label" data-i="${n}" value="${E(c.label)}"${dis}></td><td><input data-rc="supplier" data-i="${n}" value="${E(c.supplier || '')}"${dis}></td><td class="r"><input data-rc="amount" data-i="${n}" type="number" step="any" min="0" value="${E(c.amount)}"${dis}></td><td>${open ? btn('schRcDel', '✕', { i: n }) : ''}</td></tr>`;
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><a href="#/scheme/specialist" class="btn sm">← ${E(T('Specialist services'))}</a><h3>${E(T('Repatriation'))} ${E(x.id)}</h3>${badge(x.status)}<span class="sp"></span>
        ${open && next ? btn('schRepStep', T('Move to') + ': ' + T(next), { id: x.id, s: next }, 'pri') : ''}${open && i > 0 ? btn('schRepBack', 'Move back', { id: x.id, s: o.repat_status[i - 1] }) : ''}${open ? btn('schRepEdit', 'Edit details', { id: x.id }) + btn('schRepApprove', 'Record approval', { id: x.id }) + btn('schRepCancel', 'Cancel', { id: x.id }, 'danger') : ''}</div>
      ${x.status === 'Cancelled' ? `<div class="iss warn">${E(T('Cancelled'))}: ${E(x.cancel_reason || '')}</div>` : steps(x.status, o.repat_status)}
      <div class="fc-tiles">${tile('Funeral case', caseLink(x.case_id), x.case ? E((x.case.deceased || '') + ' · ' + T(x.case.status)) : '')}${tile('Direction', E(T(x.direction)))}${tile('From → to', E((x.origin_country || '—') + ' → ' + (x.destination || '—')))}${tile('Responsible', E(x.responsible || ''))}${tile('Transport provider', E(x.carrier || ''))}${tile('Costs', 'Rs ' + E(x.cost_total))}</div>
      ${x.itinerary ? `<div class="fc-card"><h4 class="sch-h4">${E(T('Itinerary'))}</h4><div>${E(x.itinerary)}</div></div>` : ''}
      <div class="grid g2">
        <div class="fc-card"><div class="bar"><h4 class="sch-h4">${E(T('Document checklist'))}</h4>${RD.dirty ? '<span class="b warn">' + E(T('Not saved')) + '</span>' : ''}</div>
          <p class="note">${E(T('Entered by the responsible team for this case, from the requirements of the countries and the carrier involved. Every document must be Ready or Waived before transport is booked.'))}</p>
          <div class="tw"><table class="sch-ent"><thead><tr><th>${E(T('Document'))}</th><th>${E(T('Status'))}</th><th>${E(T('Note'))}</th><th></th></tr></thead><tbody>${RD.docs.map(docRow).join('') || `<tr><td colspan="4" class="muted">${E(T('No document listed yet.'))}</td></tr>`}</tbody></table></div>
          ${open ? `<div class="bar">${btn('schRdAdd', 'Add a document')}<span class="sp"></span>${btn('schRdSave', 'Save checklist and costs', { id: x.id }, 'pri')}</div>` : ''}</div>
        <div class="fc-card"><h4 class="sch-h4">${E(T('Costs'))}</h4>
          <div class="tw"><table class="sch-ent"><thead><tr><th>${E(T('Description'))}</th><th>${E(T('Supplier'))}</th><th class="r">${E(T('Amount'))}</th><th></th></tr></thead><tbody>${RD.costs.map(costRow).join('') || `<tr><td colspan="4" class="muted">${E(T('No cost recorded.'))}</td></tr>`}</tbody></table></div>
          ${open ? `<div class="bar">${btn('schRcAdd', 'Add a cost')}</div>` : ''}
          <h4 class="sch-h4">${E(T('Approvals'))}</h4>${tbl([['What', 'what'], ['By', a => E(a.by + ' · ' + T(a.role || ''))], ['When', a => E(fdt(a.at))], ['Note', 'note']], x.approvals, { empty: 'No approval recorded.' })}</div></div></div>`;
    v.querySelectorAll('[data-rd]').forEach(el => el.onchange = () => { RD.docs[+el.dataset.i][el.dataset.rd] = el.value; RD.dirty = true; });
    v.querySelectorAll('[data-rc]').forEach(el => el.onchange = () => { RD.costs[+el.dataset.i][el.dataset.rc] = el.value; RD.dirty = true; });
  }
  ACT.schRdAdd = () => { RD.docs.push({ name: '', status: 'Missing', note: '' }); RD.dirty = true; refresh(); };
  ACT.schRdDel = d => { RD.docs.splice(+d.i, 1); RD.dirty = true; refresh(); };
  ACT.schRcAdd = () => { RD.costs.push({ label: '', supplier: '', amount: 0 }); RD.dirty = true; refresh(); };
  ACT.schRcDel = d => { RD.costs.splice(+d.i, 1); RD.dirty = true; refresh(); };
  ACT.schRdSave = async d => { try { await api('PATCH', '/api/scheme/repatriations/' + enc(d.id), { docs: RD.docs.filter(x => String(x.name || '').trim()), costs: RD.costs.filter(x => String(x.label || '').trim()) }); RD = null; toast(T('Saved.')); refresh(); } catch (e) { fail(e); } };
  ACT.schRepStep = async d => { if (RD && RD.dirty) return toast(T('Save the checklist first.'), true); try { await api('POST', '/api/scheme/repatriations/' + enc(d.id) + '/status', { status: d.s }); RD = null; toast(T('Moved to') + ' ' + T(d.s)); refresh(); } catch (e) { fail(e); } };
  ACT.schRepBack = d => ask(T('Move back to') + ' ' + T(d.s), [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Move back', b => api('POST', '/api/scheme/repatriations/' + enc(d.id) + '/status', { status: d.s, reason: b.reason }));
  ACT.schRepCancel = d => ask(T('Cancel repatriation'), [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Cancel repatriation', b => api('POST', '/api/scheme/repatriations/' + enc(d.id) + '/status', { status: 'Cancelled', reason: b.reason }));
  ACT.schRepApprove = d => ask(T('Record an approval'), [{ k: 'what', l: 'What is approved', req: true, w: 'w3', help: 'For example: family approves the itinerary, consulate clearance received' }, { k: 'note', l: 'Note', w: 'w3' }], 'Record', b => api('POST', '/api/scheme/repatriations/' + enc(d.id) + '/approvals', b));
  ACT.schRepEdit = async d => { const x = await api('GET', '/api/scheme/repatriations/' + enc(d.id));
    ask(T('Repatriation details'), [{ k: 'origin_country', l: 'Origin', v: x.origin_country }, { k: 'destination', l: 'Destination', v: x.destination }, { k: 'responsible', l: 'Responsible party', v: x.responsible, req: true }, { k: 'carrier', l: 'Transport provider', v: x.carrier }, { k: 'itinerary', l: 'Itinerary', t: 'textarea', v: x.itinerary, w: 'w3' }], 'Save',
      b => api('PATCH', '/api/scheme/repatriations/' + enc(d.id), b)); };

  /* Tombscare */
  const staffOpts = () => ((S.ref && S.ref.employees) || []).filter(e => e.active).map(e => [e.id, e.name]);
  ACT.schTombNew = () => ask(T('New Tombscare order'), [{ k: 'customer', l: 'Customer', req: true, w: 'w2' }, { k: 'case_id', l: 'Funeral case (optional)' }, { k: 'location', l: 'Location (cemetery, row, plot)', req: true, w: 'w3' }, { k: 'scope', l: 'Scope of work', t: 'textarea', req: true, w: 'w3' },
    { k: 'scheduled_at', l: 'Scheduled', t: 'datetime' }, { k: 'staff1', l: 'Staff', t: 'select', o: staffOpts() }, { k: 'staff2', l: 'Second staff member', t: 'select', o: staffOpts() }, { k: 'materials', l: 'Materials', w: 'w3' }, { k: 'billing_note', l: 'Billing note', w: 'w3' }, { k: 'recurring', l: 'Recurring maintenance', t: 'check' }], 'Create order',
    b => api('POST', '/api/scheme/tombscare', { customer: b.customer, case_id: b.case_id || null, location: b.location, scope: b.scope, scheduled_at: b.scheduled_at || null, staff: [b.staff1, b.staff2].filter(Boolean), materials: b.materials, billing_note: b.billing_note, recurring: b.recurring }), { done: r => go('#/scheme/specialist/tc:' + r.id) });
  async function tombPage(v, id) {
    const list = await api('GET', '/api/scheme/tombscare'), x = list.find(t => t.id === id); if (!x) { v.innerHTML = `<div class="iss block">${E(T('Tombscare order not found.'))}</div>`; return; }
    const w = W() && can('case.write|scheme.write'), open = !['Completed', 'Cancelled'].includes(x.status) && w, flow = ['Requested', 'Scheduled', 'In progress', 'Completed'], i = flow.indexOf(x.status), next = flow[i + 1];
    const emp = id2 => ((S.ref && S.ref.employees) || []).find(e => e.id === id2);
    S.schTomb = x;
    v.innerHTML = `<div class="sch"><div class="bar sch-head"><a href="#/scheme/specialist" class="btn sm">← ${E(T('Specialist services'))}</a><h3>${E(T('Tombscare order'))} ${E(x.id)}</h3>${badge(x.status)}<span class="sp"></span>
        ${open && next ? btn('schTombStep', T('Move to') + ': ' + T(next), { id: x.id, s: next }, 'pri') : ''}${open ? btn('schTombEdit', 'Edit', { id: x.id }) + btn('schTombEv', 'Add completion photo', { id: x.id }) + btn('schTombCancel', 'Cancel', { id: x.id }, 'danger') : ''}</div>
      ${x.status === 'Cancelled' ? `<div class="iss warn">${E(T('Cancelled'))}: ${E(x.cancel_reason || '')}</div>` : steps(x.status, flow)}
      <div class="fc-tiles">${tile('Customer', E(x.customer))}${tile('Location', E(x.location))}${tile('Scheduled', x.scheduled_at ? E(fdt(x.scheduled_at)) : null)}${tile('Staff', E(x.staff.map(s => (emp(s) || {}).name || s).join(', ')))}${tile('Funeral case', x.case_id ? caseLink(x.case_id) : null)}${tile('Recurring', E(T(x.recurring ? 'Yes' : 'No')))}</div>
      <div class="grid g2"><div class="fc-card"><h4 class="sch-h4">${E(T('Scope of work'))}</h4><div>${E(x.scope)}</div><h4 class="sch-h4">${E(T('Materials'))}</h4><div>${E(x.materials || '—')}</div><h4 class="sch-h4">${E(T('Billing'))}</h4><div>${E(x.billing_note || '—')}</div></div>
        <div class="fc-card"><h4 class="sch-h4">${E(T('Completion evidence'))}</h4><div class="sch-ev">${x.evidence_file_ids.map((f, n) => btn('schFile', T('Photo') + ' ' + (n + 1), { id: f })).join(' ') || `<span class="muted">${E(T('No photo yet: at least one is needed to complete the order.'))}</span>`}</div>
          ${x.completed_at ? `<p class="note">${E(T('Completed'))} ${E(fdt(x.completed_at))}</p>` : ''}</div></div></div>`;
  }
  ACT.schTombStep = async d => { try { await api('POST', '/api/scheme/tombscare/' + enc(d.id) + '/status', { status: d.s }); toast(T('Moved to') + ' ' + T(d.s)); refresh(); } catch (e) { fail(e); } };
  ACT.schTombCancel = d => ask(T('Cancel order'), [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Cancel order', b => api('POST', '/api/scheme/tombscare/' + enc(d.id) + '/status', { status: 'Cancelled', reason: b.reason }));
  ACT.schTombEv = d => ask(T('Add completion photo'), [{ k: 'file', l: 'Photo or PDF', t: 'file', req: true, w: 'w3' }], 'Upload', b => api('POST', '/api/scheme/tombscare/' + enc(d.id) + '/evidence', { file_id: b.fileId }));
  ACT.schTombEdit = d => { const x = S.schTomb, iso = ms => ms ? ES.localIso(ms) : '';
    ask(T('Edit Tombscare order'), [{ k: 'customer', l: 'Customer', v: x.customer, req: true, w: 'w2' }, { k: 'location', l: 'Location', v: x.location, req: true, w: 'w3' }, { k: 'scope', l: 'Scope of work', t: 'textarea', v: x.scope, req: true, w: 'w3' }, { k: 'scheduled_at', l: 'Scheduled', t: 'datetime', v: iso(x.scheduled_at) },
      { k: 'staff1', l: 'Staff', t: 'select', o: staffOpts(), v: x.staff[0] }, { k: 'staff2', l: 'Second staff member', t: 'select', o: staffOpts(), v: x.staff[1] }, { k: 'materials', l: 'Materials', v: x.materials, w: 'w3' }, { k: 'billing_note', l: 'Billing note', v: x.billing_note, w: 'w3' }, { k: 'recurring', l: 'Recurring maintenance', t: 'check', v: !!x.recurring }], 'Save',
      b => api('PATCH', '/api/scheme/tombscare/' + enc(d.id), { customer: b.customer, location: b.location, scope: b.scope, scheduled_at: b.scheduled_at || null, staff: [b.staff1, b.staff2].filter(Boolean), materials: b.materials, billing_note: b.billing_note, recurring: b.recurring })); };
})();
