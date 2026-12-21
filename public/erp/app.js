/* Elie & Sons Fleet Operations — ERP client (core, dashboard, funeral operations, planning).
   Every screen reads from and writes to the central server API. No business rule is decided here:
   the server validates, enforces permissions and returns the reason when something is refused. */
'use strict';
const E = ES.esc, T = ES.T, fd = ES.fd, fdt = ES.fdt, span = ES.span, hm = ES.hm, rs = ES.rs, n1 = ES.n1;
const S = { token: null, me: null, ref: null, page: null, arg: null, stale: false };
try { S.token = sessionStorage.getItem('es-erp-token'); } catch (e) { }
const api = ES.makeApi(() => S.token, () => signedOut('Your session has ended. Please sign in again.'));
// ERP element lookup: never returns an element of the embedded Fleet Connect phone (.mroot), which shares some ids
const $ = s => { for (const el of document.querySelectorAll(s)) if (!el.closest('.mroot')) return el; return null; };
const PAGES = {}, ACT = {};
const can = p => !!S.me && p.split('|').some(x => S.me.perms.includes(x));
const ro = () => S.me && S.me.readOnly;

/* ---------- navigation (8 role-based groups) ---------- */
const NAV = {
  dashboard: { t: 'Dashboard', pages: [['home', 'Dashboard', 'dashboard.read'], ['directors', 'Case board', 'dashboard.read']] },
  operations: { t: 'Funeral Operations', pages: [['status', 'Funeral status', 'case.read'], ['intake', 'First call', 'intake.write'], ['sales', 'Sales operation', 'sales.write|intake.write'], ['fiches', 'Fiche technique', 'fiche.write|case.read'], ['transfers', 'Transfer requests', 'transfer.allocate'], ['flowers', 'Flower shop', 'flowers.order|flowers.shop'], ['board', 'Dispatch board', 'case.read'], ['dayboard', 'Funeral day sheet', 'case.read'], ['cases', 'Funeral cases', 'case.read'], ['wizard', 'Create funeral operation', 'case.write'], ['runs', 'Vehicle runs', 'case.read'], ['sync', 'Mobile sync exceptions', 'dispatch|audit.read']] },
  planning: { t: 'Resource Planning', pages: [['calendar', 'Resource calendar', 'case.read'], ['tracking', 'Live tracking', 'tracking.read']] },
  fleet: { t: 'Fleet Management', pages: [['vehicles', 'Vehicles', 'fleet.read'], ['compliance', 'Compliance', 'fleet.read'], ['maintenance', 'Maintenance', 'fleet.read'], ['energy', 'Fuel & electricity', 'fleet.read'], ['odometer', 'Odometer review', 'fleet.read'], ['incidents', 'Incidents', 'fleet.read'], ['tracking', 'Live tracking', 'tracking.read']] },
  staff: { t: 'Staff & Attendance', pages: [['employees', 'Employees', 'staff.read'], ['timesheets', 'Timesheets', 'staff.read'], ['schedules', 'Schedules', 'staff.read'], ['payroll', 'Payroll exports', 'payroll.export|audit.read']] },
  finance: { t: 'Costing & Finance', pages: [['costs', 'Costs', 'cost.read'], ['reconciliation', 'Monthly reconciliation', 'cost.read'], ['expenses', 'Expenses', 'finance.read|expense.approve|audit.read'], ['exports', 'Exports & integrations', 'accounting.export|payroll.export|audit.read'], ['financing', 'Leasing & financing', 'finance.read'], ['budgets', 'Budgets', 'finance.read'], ['periods', 'Period close', 'finance.read']] },
  store: { t: 'Store & Rentals', pages: [['stock', 'Stock', 'store.read'], ['requirements', 'Case requirements', 'store.read'], ['rentals', 'Rentals & returns', 'store.read'], ['purchases', 'Purchase requests', 'store.read']] },
  billing: { t: 'Invoices & Payments', pages: [['invoices', 'Invoices', 'billing.write|billing.confirm|finance.read'], ['payments', 'Payments', 'billing.write|billing.confirm|finance.read'], ['clearance', 'Payment clearance', 'billing.write|billing.confirm|finance.read'], ['intercompany', 'Intercompany', 'billing.confirm|finance.read']] },
  scheme: { t: 'Funeral Scheme', pages: [['contracts', 'Contracts', 'scheme.read'], ['schemeinv', 'Monthly invoices', 'scheme.read'], ['arrears', 'Arrears', 'scheme.read'], ['specialist', 'Repatriation & Tombscare', 'case.read|scheme.read']] },
  reports: { t: 'Reports', pages: [['reports', 'Reports', 'reports.read']] },
  settings: { t: 'Settings', pages: [['users', 'Users & devices', 'users.admin'], ['payrules', 'Pay rules & holidays', 'settings.admin'], ['docs', 'Mandatory documents', 'settings.admin'], ['templates', 'Templates', 'settings.admin'], ['locations', 'Locations', 'settings.admin'], ['notiflog', 'Notification log', 'audit.read'], ['audit', 'Audit trail', 'audit.read'], ['system', 'System', 'settings.admin|audit.read|backup.admin']] }
};
/* Fleet Management and Resource Planning open the Fleet Planner module (/planner/). The ERP's own fleet pages stay reachable by address (#/fleet/…, #/planning/…) and from the Planner's sidebar, because dispatch and costing use those records. */
const PLANNER_LINK = { fleet: '/planner/#fleet', planning: '/planner/#bookings' };
// accounts limited to a branch or entity stay on the ERP pages, which filter to their branch (the planner preview has no branch filter)
const moduleLink = x => S.me && S.me.branchScope === '*' && S.me.entityScope === '*' ? PLANNER_LINK[x] : null;
const groupPages = g => (NAV[g] ? NAV[g].pages : []).filter(p => can(p[2]));
function go(h) { if (location.hash === h) render(); else location.hash = h; }
function parseHash() { const p = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); return { g: p[0] || '', p: p[1] || '', arg: p.slice(2).join('/') || '' }; }

async function render() {
  if (!S.me) return;
  if (S.me.simpleUi && window.simpleNav) window.simpleNav();
  if (S.me.schemeExternal && window.schemeLinkNav) window.schemeLinkNav();
  let { g, p, arg } = parseHash();
  const groups = S.me.nav.filter(x => groupPages(x).length);
  if (!groups.includes(g)) g = groups[0];
  const pages = groupPages(g); if (!pages.find(x => x[0] === p)) p = pages[0][0];
  { const want = parseHash(); if (want.g !== g || want.p !== p) history.replaceState(null, '', '#/' + g + '/' + p); } // a page this role cannot open: show the address of the page actually displayed
  $('#nav').innerHTML = '<a href="/home/" class="allmods">⌂ ' + E(T('All modules')) + '</a>' + groups.map(x => `<a href="${moduleLink(x) || '#/' + x + '/' + groupPages(x)[0][0]}" class="${x === g ? 'on' : ''}">${E(T(NAV[x].t))}${moduleLink(x) ? ' ↗' : ''}</a>`).join('');
  if (S.me.simpleUi && window.simpleNavDom) window.simpleNavDom($('#nav'), g);
  $('#subnav').innerHTML = pages.length > 1 ? pages.map(x => `<a href="#/${g}/${x[0]}" class="${x[0] === p ? 'on' : ''}">${E(T(x[1]))}</a>`).join('') : '';
  $('#subnav').hidden = pages.length < 2;
  const title = (pages.find(x => x[0] === p) || [, ''])[1];
  $('#title').textContent = T(title); document.title = T(title) + ' · Elie & Sons Funeral ERP';
  $('#side').classList.remove('open');
  S.page = p; S.group = g; S.arg = arg; S.stale = false;
  const v = $('#view'), fn = PAGES[p];
  if (!fn) { v.innerHTML = '<p class="muted">Not available.</p>'; return; }
  const sy = window.scrollY, seq = S.seq = (S.seq || 0) + 1;
  try { await fn(v, arg); if (S.keepScroll) { window.scrollTo(0, sy); S.keepScroll = false; } }
  catch (e) { v.innerHTML = `<div class="iss block">${E(e.message)}</div>`; }
  // a slower, older render finishing after a newer one must not leave stale content on screen
  if (seq < (S.lastDone || 0)) return render(); S.lastDone = seq;
}
function refresh() { S.keepScroll = true; render(); }
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });

/* ---------- UI helpers ---------- */
function toast(msg, bad) { const d = document.createElement('div'); d.textContent = msg; if (bad) d.className = 'bad'; $('#toast').appendChild(d); setTimeout(() => d.remove(), bad ? 9000 : 4000); }
function errText(e) { let m = e.message || String(e); const d = e.details; if (d && d.issues) m += ' ' + d.issues.map(i => i.blocks ? i.run + ': ' + i.blocks.map(b => b.msg).join(' ') : (i.msg || '')).join(' '); return m; }
function fail(e) { toast(errText(e), true); }
const BADGE = { ok: ['Approved', 'Confirmed', 'Ready', 'Picked', 'Returned', 'Closed', 'Valid', 'Satisfactory', 'Verified', 'Completed', 'Posted', 'HR approved', 'Paid', 'Active', 'OK', 'Final', 'Approved actual', 'Synchronised', 'Resolved', 'Cleared', 'Settled', 'Settled early', 'Exported to Accounting', 'Exported'], info: ['Sorted', 'SFR assigned', 'Issued', 'Uploaded', 'Reserved', 'Provisional', 'Out', 'Planned', 'Assigned', 'Confirmed', 'Dispatched', 'Committed', 'Draft', 'Submitted', 'Generated', 'Supervisor approved', 'Scheduled', 'Requested', 'Not yet in force', 'Due soon', 'Budgeted'], act: ['In Progress', 'In progress', 'On run', 'GPS live'], warn: ['Closure pending', 'Short', 'On hold', 'Balance due', 'Not cleared', 'Awaiting Acknowledgement', 'Pending Approval', 'Pending', 'Unverified', 'Provisional actual', 'Open', 'Due', 'Sent — awaiting confirmation', 'Returned for Amendment', 'Retry', 'Correction requested', 'Partially paid', 'GPS stale', 'Manual confirmation', 'Defect', 'Defects (non-critical)', 'Reopened'], bad: ['Suspended', 'Rejected', 'Expired', 'Missing', 'Critical', 'Critical defect', 'Overdue', 'Cancelled', 'Rejected by receiving system', 'Unavailable', 'Locked', 'Blocked'] };
function badge(s) { if (s == null || s === '') return ''; s = String(s); let c = ''; for (const k in BADGE) if (BADGE[k].includes(s) || (k === 'ok' && /^Posted/.test(s))) c = k; return `<span class="b ${c}">${E(T(s))}</span>`; }
function issues(list) { if (!list || !list.length) return '<div class="iss ok">All mandatory controls passed.</div>'; return list.map(i => `<div class="iss ${i.level === 'block' ? 'block' : 'warn'}"><b>${i.level === 'block' ? 'Blocked' : 'Warning'}</b> · ${E(i.msg)}</div>`).join(''); }
function kv(pairs) { return '<dl class="kv">' + pairs.filter(Boolean).map(([k, v]) => `<dt>${E(k)}</dt><dd>${v == null || v === '' ? '—' : v}</dd>`).join('') + '</dl>'; }
/** table: cols = [[label, row => html | key, 'r' for numbers]], opts.go = row => hash */
function tbl(cols, rows, opts) {
  opts = opts || {}; if (!rows || !rows.length) return `<p class="muted">${E(opts.empty || 'No records.')}</p>`;
  const cell = (c, r) => typeof c[1] === 'function' ? c[1](r) : E(r[c[1]] == null ? '—' : r[c[1]]);
  return `<div class="tw"><table><thead><tr>${cols.map(c => `<th class="${c[2] || ''}">${E(T(c[0]))}</th>`).join('')}</tr></thead><tbody>${rows.map(r => { const h = opts.go && opts.go(r); return `<tr${h ? ` class="ck" data-go="${E(h)}"` : ''}>${cols.map(c => `<td class="${c[2] || ''}">${cell(c, r)}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div>`;
}
/* Drill-down tables (dashboard figures and others): readable column headers (EN/FR) and formatted values — never code keys. */
const COLS = { id: 'Reference', status: 'Status', state: 'State', vehicle_id: 'Vehicle', case_id: 'Case', run_id: 'Run', emp_id: 'Employee', branch_id: 'Branch', entity_id: 'Entity', mission: 'Mission', planned_start: 'Planned start', planned_end: 'Planned end',
  actual_start: 'Actual start', actual_end: 'Actual end', service_type: 'Service', funeral_at: 'Funeral', reg: 'Registration', reasons: 'Reasons', type: 'Type', expiry_date: 'Expiry date', item: 'Item', dueKm: 'Due at', dueDate: 'Due date', kmLeft: 'Km left',
  daysLeft: 'Days left', odometer: 'Odometer', odometerBasis: 'Odometer basis', total: 'Total', km: 'Distance', complete: 'Complete', missing: 'Missing', category: 'Category', gross: 'Amount', amount: 'Amount', supplier: 'Supplier', date: 'Date',
  affected: 'Affected booking', resource: 'Resource', delayed_run: 'Delayed run', overlap_min: 'Overlap', code: 'Code', error: 'Error', severity: 'Severity', reported_at: 'Reported', flags: 'Flags', at: 'Time' };
const colLabel = k => T(COLS[k] || String(k).replace(/_id$/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()));
function genericTable(rows, link) {
  if (!rows || !rows.length) return '<p class="muted">' + E(T('No records.')) + '</p>';
  const keys = Object.keys(rows[0]).filter(k => typeof rows[0][k] !== 'object' || rows[0][k] === null || Array.isArray(rows[0][k]));
  return tbl(keys.map(k => [colLabel(k), r => fmtVal(k, r[k]), typeof rows[0][k] === 'number' && !/_at$|^at$|start|end|due(?!Km)/.test(k) ? 'r' : '']), rows, { go: link });
}
function fmtVal(k, v) {
  if (v == null || v === '') return '—';
  if (k === 'branch_id') { const b = (S.ref && S.ref.branches || []).find(x => x.id === v); return E(b ? b.name : v); }
  if (k === 'emp_id' && S.ref && S.ref.employees) { const e = S.ref.employees.find(x => x.id === v); return E(e ? e.name : v); }
  if (typeof v === 'string' && /^\[.*\]$/.test(v)) { try { v = JSON.parse(v); } catch (e) { } }
  if (typeof v === 'number' && v > 1e12 && v < 3e12) return fdt(v);
  if (typeof v === 'number' && /^(km|dueKm|kmLeft|odometer)$/.test(k)) return E(n1(v) + ' km');
  if (typeof v === 'number' && /^daysLeft$/.test(k)) return E(n1(v) + ' ' + T(Math.abs(v) === 1 ? 'day' : 'days'));
  if (typeof v === 'number' && /_min$/.test(k)) return E(n1(v) + ' min');
  if (typeof v === 'number') return /amount|total|cost|gross|net|vat|rs|value|cash|principal|payment|interest|balance|fee|energy|labour|vehicle|planned|actual|variance|expenses|rentals|arrears|credit|charges|waived|quoted/i.test(k) ? rs(v) : n1(v);
  if (typeof v === 'boolean') return E(T(v ? 'Yes' : 'No'));
  if (Array.isArray(v)) return v.length ? E(v.map(x => typeof x === 'object' ? Object.values(x).join(' ') : x).join('; ')) : '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v) && /date|^due/i.test(k)) return fd(v);
  if (/status|state/i.test(k)) return badge(v);
  if (k === 'odometerBasis') return E(T(v));
  return E(v);
}
const opt = (v, l, sel) => `<option value="${E(v)}"${String(sel) === String(v) ? ' selected' : ''}>${E(l == null ? v : l)}</option>`;
/** form fields: {k, l, t: text|number|date|datetime|select|textarea|check|file|time|password, o: [[v,l]], v, req, w:'w2'|'w3', help} */
function fields(list) {
  return '<div class="fg">' + list.filter(Boolean).map(f => {
    const v = f.v == null ? '' : f.v, req = f.req ? ' required' : '', cls = f.w || '';
    let inp;
    if (f.t === 'select') inp = `<select name="${f.k}"${req}>${f.blank !== false ? '<option value="">—</option>' : ''}${(f.o || []).map(o => Array.isArray(o) ? opt(o[0], o[1], v) : opt(o, o, v)).join('')}</select>`;
    else if (f.t === 'textarea') inp = `<textarea name="${f.k}"${req}>${E(v)}</textarea>`;
    else if (f.t === 'check') return `<label class="f ${cls}" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="${f.k}"${v ? ' checked' : ''}> ${E(f.l)}</label>`;
    else if (f.t === 'file') inp = `<input type="file" name="${f.k}" accept="${f.accept || 'image/*,application/pdf'}"${req}>`;
    else if (f.t === 'html') return `<div class="${cls || 'w3'}">${f.html}</div>`;
    else inp = `<input name="${f.k}" type="${{ datetime: 'datetime-local', number: 'number' }[f.t] || f.t || 'text'}" value="${E(v)}"${f.t === 'number' ? ' step="any"' : ''}${req}>`;
    return `<label class="f ${cls}">${E(f.l)}${f.req ? ' *' : ''}${inp}${f.help ? `<span class="note">${E(f.help)}</span>` : ''}</label>`;
  }).join('') + '</div>';
}
function readForm(root) {
  const o = {}; root.querySelectorAll('[name]').forEach(el => { if (el.type === 'checkbox') o[el.name] = el.checked; else if (el.type === 'file') o[el.name] = el.files[0] || null; else if (el.type === 'datetime-local') o[el.name] = el.value || null; else o[el.name] = el.value; }); return o;
}
function openModal(title, html) { $('#mTitle').textContent = title; $('#mBody').innerHTML = html; $('#modal').classList.add('on'); const f = $('#mBody').querySelector('input,select,textarea'); if (f) f.focus(); }
function closeModal() { $('#modal').classList.remove('on'); $('#modal .mbox').classList.remove('wide'); $('#mBody').innerHTML = ''; if (S.stale) refresh(); }
ACT.closeModal = closeModal;
/** Ask for input, submit to server, show refusal reasons inline; refresh on success. */
function ask(title, list, label, fn, opts) {
  opts = opts || {};
  openModal(title, `<form id="askF">${opts.intro || ''}${fields(list)}<p class="err" id="askErr"></p><div class="bar"><button class="btn pri" type="submit">${E(label || 'Save')}</button><button class="btn" type="button" data-act="closeModal">${T('Cancel')}</button></div></form>`);
  const f = $('#askF'); if (opts.onInput) { f.addEventListener('input', () => opts.onInput(f)); f.addEventListener('change', () => opts.onInput(f)); opts.onInput(f); }
  f.onsubmit = async ev => {
    ev.preventDefault(); const b = f.querySelector('button[type=submit]'); b.disabled = true; $('#askErr').textContent = '';
    try { const vals = readForm(f); for (const k in vals) if (vals[k] instanceof File) vals[k + 'Id'] = await ES.upload(api, vals[k], k); const res = await fn(vals); closeModal(); if (opts.done) opts.done(res); else { toast(opts.ok || 'Saved.'); refresh(); } }
    catch (e) { $('#askErr').textContent = errText(e); b.disabled = false; }
  };
}
async function act(promise, ok) { try { const r = await promise; toast(ok || 'Done.'); refresh(); return r; } catch (e) { fail(e); } }
function download(res, name) { const u = URL.createObjectURL(res.blob); const a = document.createElement('a'); a.href = u; a.download = res.name || name || 'export.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
async function openFile(id) { try { const r = await api('GET', '/api/files/' + id); window.open(URL.createObjectURL(r.blob), '_blank'); } catch (e) { fail(e); } }
ACT.file = d => openFile(d.id);
const fileLink = id => id ? `<button class="btn sm" data-act="file" data-id="${E(id)}">View document</button>` : '<span class="b bad">No file</span>';
const loc = id => { const l = S.ref && S.ref.locations.find(x => x.id === id); return l ? l.name : id || '—'; };
const empName = id => { const e = S.ref && S.ref.employees.find(x => x.id === id); return e ? e.name : id || '—'; };
const locOpts = types => S.ref.locations.filter(l => (!types || types.includes(l.type)) && !l.retired).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)).map(l => [l.id, l.name + (l.locality && !l.name.includes(l.locality) ? ' — ' + l.locality : '') + ' (' + T(l.type) + ')']);
const runLink = id => `<a href="#/operations/runs/${E(id)}">${E(id)}</a>`;
const caseLink = id => id ? `<a href="#/operations/cases/${E(id)}">${E(id)}</a>` : 'Non-funeral';
const vehLink = id => id ? `<a href="#/fleet/vehicles/${E(id)}">${E(id)}</a>` : '<span class="b warn">No vehicle</span>';
const today = () => ES.ymd(Date.now());
const addD = (d, n) => ES.ymd(Date.parse(d + 'T12:00:00Z') - 4 * 3600e3 + n * 86400e3);
const qs = o => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
const sum = (a, f) => a.reduce((s, x) => s + (+f(x) || 0), 0);

document.addEventListener('click', e => {
  if (e.target.closest && e.target.closest('.mroot')) return; // clicks inside the embedded phone belong to the mobile app
  const t = e.target.closest('[data-act],[data-go]'); if (!t) { if (e.target.id === 'modal') closeModal(); return; }
  if (t.dataset.go && !t.dataset.act) { if (e.target.closest('a,button') && e.target.closest('a,button') !== t) return; e.preventDefault(); go(t.dataset.go); return; }
  const fn = ACT[t.dataset.act]; if (fn) { e.preventDefault(); fn(t.dataset, t, e); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#modal').classList.contains('on')) closeModal(); });
ACT.menu = () => $('#side').classList.toggle('open');

/* ---------- authentication ---------- */
/* Sign-out (or session ended): nothing of the previous user stays in memory, in the page or in this tab's storage —
   search text and results, pages, menus, wizard, panels, timers, the live stream and the session token. */
function signedOut(msg) {
  if (S.es) S.es.close(); try { clearTimeout(gqT); clearTimeout(reTimer); } catch (e) { }
  Object.keys(S).forEach(k => delete S[k]); Object.assign(S, { token: null, me: null, ref: null, page: null, arg: null, stale: false });
  Object.keys(W).forEach(k => delete W[k]); W.step = 0; try { FS_LABEL = {}; } catch (e) { }
  ['#view', '#mBody', '#mTitle', '#nav', '#subnav', '#who', '#title', '#gres', '#toast'].forEach(q => { const el = $(q); if (el) el.innerHTML = ''; });
  $('#gq').value = ''; $('#gres').hidden = true; $('#bellN').textContent = ''; $('#modal').classList.remove('on');
  history.replaceState(null, '', location.pathname);
  try { sessionStorage.clear(); localStorage.removeItem('es-erp-token'); localStorage.removeItem('elie-fleet2-seen'); } catch (e) { }
  $('#app').hidden = true; $('#login').hidden = false; $('#loginErr').textContent = msg || '';
}
$('#loginForm').onsubmit = async ev => {
  ev.preventDefault(); const f = readForm(ev.target); $('#loginErr').textContent = '';
  try {
    const r = await api('POST', '/api/auth/login', { username: f.username.trim(), password: f.password, otp: f.otp || undefined, kind: 'erp' });
    S.token = r.token; try { sessionStorage.setItem('es-erp-token', r.token); } catch (e) { }
    ev.target.reset(); $('#otpRow').hidden = true; $('#mfaEnrol').hidden = true; await boot();
  } catch (e) {
    if (e.code === 'MFA_ENROL' && e.details) { const m = $('#mfaEnrol'); m.hidden = false; m.innerHTML = `<p><b>First sign-in: set up two-step sign-in.</b> In Google or Microsoft Authenticator, add an account with this key (or tap the link on your phone), then enter the 6-digit code below.</p><p><code style="word-break:break-all;font-size:15px">${E(e.details.secret.replace(/(.{4})/g, '$1 ').trim())}</code></p><p><a href="${E(e.details.otpauth)}">Open in authenticator app</a></p>`; }
    if (e.code === 'MFA_REQUIRED' || e.code === 'MFA_INVALID' || e.code === 'MFA_ENROL') { $('#otpRow').hidden = false; ev.target.otp.value = ''; ev.target.otp.focus(); }
    $('#loginErr').textContent = e.message; }
};
ACT.logout = async () => { closeModal(); try { await api('POST', '/api/auth/logout'); } catch (e) { } signedOut('Signed out.'); };
function changePassword(forced) {
  ask(forced ? 'Change your temporary password' : 'Change password', [{ k: 'current', l: 'Current password', t: 'password', req: true }, { k: 'password', l: 'New password', t: 'password', req: true, help: 'At least 10 characters with upper case, lower case and a digit.' }], 'Change password', v => api('POST', '/api/auth/password', v),
    forced ? { intro: '<p class="iss warn">Your password was issued by an administrator. Choose your own before continuing.</p>', done: () => { toast('Password changed.'); boot(); } } : { ok: 'Password changed.' });
  if (forced) { const c = $('#askF [data-act=closeModal]'); if (c) { c.dataset.act = 'logout'; c.textContent = T('Sign out'); } }
}
ACT.password = () => changePassword(false);

async function boot() {
  try { S.me = await api('GET', '/api/me'); } catch (e) { return signedOut(e.status === 401 ? '' : e.message); }
  if (S.me.mustChange) { $('#login').hidden = true; $('#app').hidden = true; return changePassword(true); }
  if (!S.me.nav.length) { await api('POST', '/api/auth/logout').catch(() => { }); return signedOut('Field staff accounts use the Fleet Connect mobile app (/m/).'); }
  S.ref = await api('GET', '/api/ref');
  $('#login').hidden = true; $('#app').hidden = false;
  $('#who').innerHTML = `<b>${E(S.me.employee ? S.me.employee.name : S.me.username)}</b><br>${E(S.me.role)}${S.me.readOnly ? ' · read-only' : ''}<br><a href="#" data-act="password" style="color:#cbd6ea">Change password</a>`;
  $('#lang').value = ES.lang; connectStream(); bell(); render();
}
$('#lang').onchange = e => { ES.setLang(e.target.value); render(); };

/* ---------- real-time synchronisation (SSE carries only entity + id; screens re-read through the API) ---------- */
let reTimer;
function connectStream() {
  if (S.es) S.es.close();
  const es = new EventSource('/api/stream?token=' + encodeURIComponent(S.token)); S.es = es;
  es.onopen = () => { $('#live').className = 'pill on'; $('#live').title = 'Real-time connection active'; };
  es.onerror = () => { $('#live').className = 'pill'; $('#live').title = 'Real-time connection lost — reconnecting'; };
  es.onmessage = m => {
    let d; try { d = JSON.parse(m.data); } catch (e) { return; }
    if (d.type === 'notification') { bell(); if (d.title) toast(d.title); return; }
    clearTimeout(reTimer); reTimer = setTimeout(() => {
      const typing = document.activeElement && document.activeElement.closest('#view') && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
      if ($('#modal').classList.contains('on') || typing || S.noLive) { S.stale = true; return; }
      refresh();
    }, 700);
    bell();
  };
}
async function bell() { try { const n = await api('GET', '/api/notifications'); $('#bellN').textContent = n.filter(x => !x.read_at).length; S.notifs = n; } catch (e) { } }
ACT.notif = async () => {
  await bell(); const n = S.notifs || [];
  openModal('Notifications', n.length ? n.slice(0, 80).map(x => `<div class="panel" style="margin-bottom:6px;${x.read_at ? 'opacity:.7' : ''}"><b>${E(x.title)}</b> ${x.prio === 'High' || x.prio === 'Critical' ? badge('Critical') : ''}<div class="small">${E(x.body || '')}</div><div class="note">${fdt(x.created)} · delivery: ${E(x.delivery.map(d => d.channel + ' ' + d.status).join(', ') || 'in-app')}</div><div class="bar" style="margin:6px 0 0">${x.link ? `<button class="btn sm" data-act="notifOpen" data-id="${x.id}" data-link="${E(x.link)}">Open</button>` : ''}${!x.read_at ? `<button class="btn sm" data-act="notifRead" data-id="${x.id}">Mark read</button>` : ''}</div></div>`).join('') : '<p class="muted">No notifications.</p>');
};
ACT.notifRead = async d => { await api('POST', '/api/notifications/' + d.id + '/read').catch(fail); ACT.notif(); };
ACT.notifOpen = async d => { await api('POST', '/api/notifications/' + d.id + '/read').catch(() => { }); closeModal(); const [k, id] = d.link.split(':'); go({ contract: '#/scheme/contracts/' + encodeURIComponent(id), run: '#/operations/runs/' + id, vehicle: '#/fleet/vehicles/' + id, case: '#/operations/cases/' + id }[k] || ({ expenses: '#/finance/expenses', timesheets: '#/staff/timesheets', sync: '#/operations/sync' }[k]) || '#/'); };

/* ---------- universal search ---------- */
const LINKS = { case: id => '#/operations/cases/' + id, run: id => '#/operations/runs/' + id, vehicle: id => '#/fleet/vehicles/' + id, employee: id => '#/staff/employees/' + id };
let gqT;
$('#gq').addEventListener('input', e => { clearTimeout(gqT); const t = e.target.value.trim(); if (t.length < 2) { $('#gres').hidden = true; return; } gqT = setTimeout(async () => { try { const r = await api('GET', '/api/search?q=' + encodeURIComponent(t)); $('#gres').innerHTML = r.length ? r.map(x => { const [k, id] = x.link.split(':'); return `<a href="${E(LINKS[k](id))}"><span class="t">${E(x.type)}</span><br><b>${E(x.label)}</b> <span class="small muted">${E(x.sub)}</span></a>`; }).join('') : '<p class="muted small" style="padding:8px 12px">No match.</p>'; $('#gres').hidden = false; } catch (x) { } }, 200); });
$('#gq').addEventListener('keydown', e => { if (e.key === 'Enter') { const a = $('#gres a'); if (a) { location.hash = a.getAttribute('href'); $('#gres').hidden = true; } } if (e.key === 'Escape') $('#gres').hidden = true; });
document.addEventListener('click', e => { if (!e.target.closest('.gsearch')) $('#gres').hidden = true; else if (e.target.closest('.gres a')) { $('#gres').hidden = true; $('#gq').value = ''; } });

/* ======================================================================= DASHBOARD */
const FIG_LINK = { runs: r => r.id && '#/operations/runs/' + r.id, cases: r => '#/operations/cases/' + r.id, vehicles: r => '#/fleet/vehicles/' + (r.vehicle_id || r.id), compliance: r => '#/fleet/vehicles/' + r.vehicle_id, maintenance: r => '#/fleet/vehicles/' + r.vehicle_id, odometer: r => '#/fleet/odometer', energy: r => '#/fleet/energy', expenses: () => '#/finance/expenses', timesheets: () => '#/staff/timesheets', sync: () => '#/operations/sync' };
/* One click to the first call from the pages people land on (Dashboard, Case board). */
function newCallBtn() { return can('intake.write') && !ro() ? `<a class="btn pri" href="#/operations/intake">+ ${E(T('New first call'))}</a>` : ''; }
PAGES.home = async v => {
  const d = await api('GET', '/api/dashboard'); S.dash = d; const groups = [...new Set(d.figures.map(f => f.group))];
  v.innerHTML = (newCallBtn() ? `<div class="bar" style="margin-bottom:8px"><span class="sp"></span>${newCallBtn()}</div>` : '') + `<p class="note">Every figure is calculated by the server from live records (${fdt(d.generatedAt)}). Select a figure to see the records behind it.</p>` + groups.map(g => `<h2>${E(g)}</h2><div class="cards">${d.figures.filter(f => f.group === g).map((f, i) => `<button class="kc ${f.value && /blocked|overrun|suspended|incomplete|sync|defects/.test(f.key) ? 'bad' : f.value && /unack|docs|maint|odo|review|unassigned/.test(f.key) ? 'warn' : ''}" data-act="fig" data-k="${E(f.key)}"><span class="v">${f.money ? ES.rs0(f.value) : f.value}</span><span class="l">${E(f.label)}</span></button>`).join('')}</div>`).join('');
};
ACT.fig = d => { const f = S.dash.figures.find(x => x.key === d.k); openModal(f.label, genericTable(f.rows, FIG_LINK[f.link])); $('#mBody').addEventListener('click', e => { if (e.target.closest('[data-go]')) closeModal(); }, { once: true }); };

/* ======================================================================= DISPATCH BOARD */
const posTxt = p => p ? `${badge(p.kind)} ${p.kind === 'Manual confirmation' ? E(p.src || '') : p.at ? ES.ago(p.at) + ' ago' : ''}` : '';
function runCard(x) {
  const drv = x.staff.find(s => s.role === 'Driver' && !s.released_at), others = x.staff.filter(s => s.role !== 'Driver' && !s.released_at);
  return `<div class="panel" style="margin-bottom:8px;cursor:pointer" data-go="#/operations/runs/${E(x.id)}">
  <div class="bar" style="margin:0"><b>${E(x.id)}</b>${badge(x.status)}${x.priority === 'Emergency' ? badge('Critical') : ''}<span class="sp"></span><span class="small">${fd(x.planned_start) === fd(x.planned_end) ? hm(x.planned_start) + '–' + hm(x.planned_end) : span(x.planned_start, x.planned_end)}</span></div>
  <div class="small">${E(x.mission || '')} · ${caseLink(x.case_id)}</div>
  <div class="small">${vehLink(x.vehicle_id)} · ${drv ? E(drv.name) : '<span class="b bad">No driver</span>'}${others.length ? ' + ' + others.map(s => E(s.name)).join(', ') : ''}</div>
  ${x.nextLeg && ['In Progress', 'Dispatched', 'Confirmed'].includes(x.status) ? `<div class="small muted">Next: ${E(x.nextLeg.to_name)} (${hm(x.nextLeg.planned_arr)})</div>` : ''}
  ${x.position ? `<div class="small">${posTxt(x.position)}</div>` : ''}
  ${x.overrunMin ? `<div class="iss block">Overrun ${x.overrunMin} min${x.impact && x.impact.length ? ' — affects ' + x.impact.map(c => E(c.what)).join(', ') : ''}</div>` : ''}
  ${x.flags && x.flags.length ? `<div class="iss warn">${x.flags.map(E).join('; ')}</div>` : ''}</div>`;
}
PAGES.board = async v => {
  const d = await api('GET', '/api/board');
  const col = (t, st, extra) => { const l = d.runs.filter(x => st.includes(x.status) && (!extra || extra(x))); return `<div><h3>${E(t)} <span class="b">${l.length}</span></h3>${l.map(runCard).join('') || '<p class="muted small">None</p>'}</div>`; };
  const dl = d.delays || { conflicts: [], overruns: [] };
  v.innerHTML = `<div class="bar">${can('case.write') && !ro() ? `<button class="btn pri" data-go="#/operations/wizard">+ ${T('Create funeral operation')}</button>` : ''}<span class="note">Live — updates automatically. ${fdt(d.now)}</span></div>
  ${dl.conflicts.length || dl.overruns.length ? `<div class="delaybox"><b>Delays and affected bookings</b>${dl.overruns.map(o => `<div class="small">Run ${runLink(o.src)} is ${o.overrunMin} min past its planned end${o.affected.length ? ' — next: ' + o.affected.map(a => E(a.what) + ' at ' + hm(a.start)).join(', ') : ''}</div>`).join('')}${dl.conflicts.map(c => `<div class="small">Actual times of ${runLink(c.src)} overlap ${c.ref_type === 'run' ? runLink(c.ref_id) : E(c.ref_type + ' ' + c.ref_id)} (${E(c.kind)} ${E(c.resourceName || c.resource)}, ${c.overlapMin} min, starts ${fdt(c.p_start)}) — <a href="#/operations/runs/${E(c.ref_id)}">reassign / reschedule</a></div>`).join('')}</div>` : ''}
  <div class="grid g4">${col('To assign / acknowledge', ['Planned', 'Assigned', 'Awaiting Acknowledgement'])}${col('Ready to depart', ['Confirmed', 'Dispatched'])}${col('In progress', ['In Progress'])}${col('Exceptions & review', ['Suspended', 'Completed'])}</div>
  <div class="grid g2" style="margin-top:12px"><div class="panel"><h3>Funerals in the next 48 hours</h3>${tbl([['Case', c => caseLink(c.id)], ['Service', 'service_type'], ['Funeral', c => fdt(c.funeral_at)], ['Status', c => badge(c.status)]], d.funerals)}</div>
  <div class="panel"><h3>Mobile records needing attention</h3>${tbl([['Type', 'type'], ['Run', x => x.run_id ? runLink(x.run_id) : '—'], ['Problem', x => E(x.error || x.code)], ['Received', x => fdt(x.received_at)]], d.exceptions, { empty: 'No rejected mobile records.' })}<p><a href="#/operations/sync">Open sync exceptions</a></p></div></div>`;
};

/* ======================================================================= FUNERAL CASES */
PAGES.cases = async (v, id) => {
  if (id) return caseDetail(v, id);
  const q = S.caseQ || {}; const list = await api('GET', '/api/cases?' + qs(q));
  v.innerHTML = `<div class="bar"><input id="cq" placeholder="${T('Search')}: case, contract${can('deceased.read') ? ', name' : ''}" value="${E(q.q || '')}"><select id="cs">${['', 'Registered', 'Planned', 'In Progress', 'Completed', 'Closed', 'Cancelled'].map(s => opt(s, s || 'All statuses', q.status)).join('')}</select><button class="btn" data-act="caseSearch">${T('Search')}</button><span class="sp"></span>${can('case.write') && !ro() ? `<button class="btn pri" data-go="#/operations/wizard">+ ${T('Create funeral operation')}</button>` : ''}</div>
  ${tbl([['Case', c => `<b>${E(c.id)}</b>`], ['Contract', c => E(c.contract_no || 'Non-contractual')], ['Deceased', c => E(c.deceased)], ['Service', 'service_type'], ['Funeral', c => fdt(c.funeral_at)], ['Status', c => badge(c.status)], ['Planned / committed', c => rs(c.cost.Planned + c.cost.Committed), 'r'], ['Actual (prov. + approved + final)', c => rs(c.cost['Provisional actual'] + c.cost['Approved actual'] + c.cost.Final), 'r']], list, { go: c => '#/operations/cases/' + c.id })}`;
};
ACT.caseSearch = () => { S.caseQ = { q: $('#cq').value, status: $('#cs').value }; render(); };
async function caseDetail(v, id) {
  const d = await api('GET', '/api/cases/' + encodeURIComponent(id)), c = d.case, k = d.costs, B = k.buckets;
  v.innerHTML = `<div class="bar"><a href="#/operations/cases">← ${T('Funeral cases')}</a><h2 style="margin:0">${E(c.id)}</h2>${badge(c.status)}<span class="sp"></span>
   ${can('case.write') && !ro() ? `<button class="btn" data-act="caseEdit" data-id="${E(c.id)}">Amend case</button>${can('fiche.write|case.read') ? `<a class="btn" href="#/operations/fiches/${E(c.id)}">Fiche technique</a>` : ''}<button class="btn pri" data-go="#/operations/wizard/${E(c.id)}">+ Add mission to this case</button>` : ''}</div>
  ${S.me.simpleUi ? '<div id="nxPanel"></div>' : caseSummary(d, k)}
  <div id="inPanel"></div><div id="slPanel"></div><div id="fsPanel"></div><div id="flPanel"></div><div id="caseStore"></div><div id="blPanel"></div>
  ${S.me.simpleUi ? `<details class="case-more"><summary>${E(T('Costs, vehicle runs and history'))}</summary>${caseSummary(d, k)}` : ''}
  <div class="grid g2"><div class="panel"><h3>Case</h3>${kv([['Contract', E(c.contract_no || 'Non-contractual service')], ['Deceased', E(c.deceased)], ['Internal ID code', `<code>${E(c.internal_ref)}</code> <span class="note">printed on the identification tag; scanned at collection and handover</span>`], ['Service type', E(c.service_type)], ['Date of death', fd(c.dod)], ['Contact', E(c.contact)], ['Place of collection', E(loc(c.loc_deceased))], ['Funeral home', E(loc(c.funeral_home))], ['Ceremony', E(loc(c.ceremony))], ['Cemetery / crematorium', E(loc(c.cemetery))], ['Funeral date & time', fdt(c.funeral_at)], ['Instructions', E(c.instructions)], ['Registered', fdt(c.registered) + ' by ' + E(c.created_by)]])}</div>
  <div class="panel"><h3>Cost of this case</h3><p class="note">Each run is counted once, in the bucket of its current cost status. Approved costs are locked versions.</p>
   <div class="grid g3">${['Budgeted', 'Planned', 'Committed', 'Provisional actual', 'Approved actual', 'Final'].map(s => `<div><div class="small muted">${T(s)}</div><div class="big" style="font-size:20px">${rs(B[s])}</div></div>`).join('')}</div>
   ${kv([['Actual to date', rs(k.actualToDate)], ['Expected total', rs(k.expectedTotal)], ['Actual data complete', k.actualComplete ? badge('Valid') : badge('Pending')], ['Measured km', n1(k.km)], ['Staff hours', n1(k.staffHours)], ['Budget variance', B.Budgeted ? rs(k.expectedTotal - B.Budgeted) : '—']])}</div></div>
  <h2>Missions and vehicle runs</h2>${d.missions.map(m => `<div class="panel" style="margin-bottom:10px"><div class="bar" style="margin-bottom:6px"><b>${E(m.id)} · ${E(m.name)}</b> ${badge(m.status)} ${m.priority === 'Emergency' ? badge('Critical') : ''}<span class="note">${m.required_runs} run(s) required · a mission completes only when all its runs are resolved</span><span class="sp"></span>${can('mission.close') && !ro() && !['Closed', 'Cancelled'].includes(m.status) ? `<button class="btn sm" data-act="closeMission" data-id="${E(m.id)}">Close mission</button>` : ''}</div>
   ${tbl([['Run', x => runLink(x.id)], ['Role', x => E(x.role || '')], ['Status', x => badge(x.status)], ['Vehicle', x => vehLink(x.vehicle_id)], ['Team', x => x.staff.filter(s => !s.released_at).map(s => E(s.name) + ' <span class="note">' + E(s.role) + '</span>').join('<br>')], ['Planned', x => span(x.planned_start, x.planned_end)], ['Actual', x => span(x.actual_start, x.actual_end)], ['Cost status', x => badge(x.cost.status)], ['Cost', x => rs(x.cost.total), 'r']], m.runs, { go: x => '#/operations/runs/' + x.id })}</div>`).join('') || '<p class="muted">No missions.</p>'}
  <div class="grid g2"><div class="panel"><h3>Chain of custody</h3>${tbl([['When', h => fdt(h.at)], ['Event', h => E(h.kind)], ['Location', h => E(h.location)], ['Released by', 'releasing_party'], ['Received by', 'receiving_party'], ['Document', 'doc_ref'], ['Identity check', h => E(h.id_method) + (h.id_verified ? ' ' + badge('Verified') : '') + (h.exception ? '<div class="iss warn">' + E(h.exception) + '</div>' : '')], ['Staff', h => E(h.employee)]], d.custody, { empty: 'No custody events recorded yet.' })}</div>
  <div class="panel"><h3>Incidents & expenses</h3>${tbl([['Incident', 'id'], ['When', i => fdt(i.at)], ['Category', 'category'], ['Status', i => badge(i.status)]], d.incidents, { empty: 'No incidents.' })}${tbl([['Expense', 'id'], ['Category', 'category'], ['Gross', x => rs(x.gross), 'r'], ['Status', x => badge(x.status)]], d.expenses, { empty: 'No direct expenses.' })}</div></div>
  ${d.audit.length ? `<h2>History</h2>${auditTable(d.audit.slice(0, 60))}` : ''}${S.me.simpleUi ? '</details>' : ''}`;
  S.case = c; if (S.me.simpleUi && window.caseNextPanel) window.caseNextPanel(c.id, $('#nxPanel')); caseIntakePanel(c.id); if (window.schemeLinkPanel) window.schemeLinkPanel(c.id, $('#slPanel')); caseStatusPanel(c.id); caseFlowersPanel(c.id); if (window.storeCasePanel && can('store.read|case.read')) window.storeCasePanel(c.id, $('#caseStore')); if (window.billingCasePanel) window.billingCasePanel(c.id, $('#blPanel'));
}
function caseSummary(d, k) {
  const st = k.completion || {}, sumL = f => k.lines.reduce((t, l) => t + (f(l.cost) || 0), 0), other = (k.otherExpenses || []).reduce((t, x) => t + x.net, 0);
  const runs = d.missions.flatMap(m => m.runs), done = runs.filter(r => ['Completed', 'Approved', 'Closed'].includes(r.status)).length, live = runs.filter(r => r.status !== 'Cancelled').length;
  const cell = (l, v, cls) => `<div><div class="l">${E(l)}</div><div class="v ${cls || ''}">${v}</div></div>`;
  return `<div class="sumstrip">${cell('Operations', done + ' / ' + live + ' runs done')}${cell('Cost status', badge(st.label || '—'))}${cell('Actual to date', rs(k.actualToDate))}${cell('Still planned / committed', rs(st.outstandingPlannedCommitted))}${cell('Expected total', rs(k.expectedTotal))}${cell('Budget', k.buckets.Budgeted ? rs(k.buckets.Budgeted) + ' <span class="small ' + (k.expectedTotal > k.buckets.Budgeted ? 'muted' : 'muted') + '">' + (k.expectedTotal > k.buckets.Budgeted ? 'over ' : 'under ') + rs(Math.abs(k.expectedTotal - k.buckets.Budgeted)) + '</span>' : '—')}</div>
  <div class="sumstrip">${cell('Vehicle (standard rate)', rs(sumL(c => c.vehicleStandard && c.vehicleStandard.cost)))}${cell('Energy', rs(sumL(c => c.energy && c.energy.cost)))}${cell('Labour', sumL(c => c.labourTotal) || sumL(c => (c.labour || []).reduce((t, l) => t + (l.total || 0), 0)) ? rs(sumL(c => c.labourTotal)) : '—')}${cell('Expenses on runs', rs(sumL(c => c.expenses && c.expenses.total)))}${cell('Mission / shared expenses', rs(other))}${cell('Outstanding approvals', (st.pendingOperationalApprovals || []).length + ' runs · ' + (st.pendingFinancialApprovals || []).length + ' expenses' + ((st.adjustmentsAwaitingReapproval || []).length ? ' · ' + st.adjustmentsAwaitingReapproval.length + ' adjustments' : ''))}</div>
  ${(st.outstandingRuns || []).length ? `<div class="iss warn">Not fully costed: ${st.outstandingRuns.length} run(s) still to be carried out (${st.outstandingRuns.map(runLink).join(', ')}).</div>` : ''}`;
}
/* History values: timestamps (milliseconds) are shown as dates and times instead of raw numbers such as 1796292000000. */
const changeText = ES.changeText; // History / audit values in words (public/shared/common.js)
function auditTable(rows) { return tbl([['When', a => fdt(a.at)], ['User', a => E(a.username) + ' <span class="note">' + E(a.role || '') + '</span>'], ['Record', a => E(a.entity) + ' ' + E(a.ref)], ['Action', a => E(a.action)], ['Change', a => `<span class="small">${a.before ? '<b>' + E(T('Before')) + '</b> ' + changeText(a.before) + '<br>' : ''}${a.after ? '<b>' + E(T('After')) + '</b> ' + changeText(a.after) : ''}</span>`], ['Reason', a => E(a.reason || '')]], rows); }
ACT.caseEdit = () => { const c = S.case; ask('Amend case ' + c.id, [{ k: 'contract_no', l: 'Contract number', v: c.contract_no }, can('deceased.read') && { k: 'deceased', l: 'Name of deceased', v: c.deceased }, { k: 'contact', l: 'Family contact', v: c.contact }, { k: 'service_type', l: 'Service type', t: 'select', o: ['Burial', 'Cremation', 'Repatriation', 'Collection only', 'Emergency'], v: c.service_type }, { k: 'funeral_at', l: 'Funeral date & time', t: 'datetime', v: c.funeral_at ? ES.localIso(c.funeral_at) : '' }, { k: 'instructions', l: 'Instructions', t: 'textarea', v: c.instructions, w: 'w3' }, { k: 'reason', l: 'Reason for amendment', req: true, w: 'w3' }], 'Save amendment', b => api('PATCH', '/api/cases/' + c.id, b), { ok: 'Case amended. Changes to timings do not move runs — reschedule the affected runs.' }); };
ACT.closeMission = d => ask('Close mission ' + d.id, [{ k: 'note', l: 'Closing note', t: 'textarea', w: 'w3' }], 'Close mission', b => api('POST', '/api/missions/' + d.id + '/close', b), { intro: '<p class="note">The server checks that every run is approved or resolved and that custody is complete.</p>' });

/* ======================================================================= CREATE FUNERAL OPERATION (wizard) */
const W = { step: 0 };
const STEPS = ['Case & contract', 'Places & timing', 'Missions, runs & routes', 'Resources', 'Check & confirm'];
PAGES.wizard = async (v, caseId) => {
  if (ro()) { v.innerHTML = '<p class="muted">Read-only account.</p>'; return; }
  if (W.forCase !== (caseId || '')) { Object.assign(W, { step: 0, errs: {}, contract: null, forCase: caseId || '', c: { branch_id: S.ref.branches[0].id }, gen: null, sug: null, prev: null }); if (caseId) { const d = await api('GET', '/api/cases/' + encodeURIComponent(caseId)); W.c = Object.assign({}, d.case, { collect_at: '', funeral_at: d.case.funeral_at ? ES.localIso(d.case.funeral_at) : '' }); W.step = 1; } }
  S.noLive = true;
  const st = `<div class="steps">${STEPS.map((s, i) => `<span class="${i === W.step ? 'on' : i < W.step ? 'done' : ''}">${i + 1}. ${E(s)}</span>`).join('')}</div>`;
  v.innerHTML = st + `<div id="wz"></div>`; const wz = $('#wz');
  [wStep0, wStep1, wStep2, wStep3, wStep4][W.step](wz);
};
const leaveWizard = () => { S.noLive = false; };
window.addEventListener('hashchange', () => { if (S.page !== 'wizard') leaveWizard(); });
function wNav(back, nextLabel) { return `<p class="err" id="wErr"></p><div class="bar">${back ? `<button class="btn" data-act="wBack">${T('Back')}</button>` : ''}<button class="btn pri" data-act="wNext">${E(nextLabel || T('Next'))}</button><span class="sp"></span><button class="btn" data-act="wReset">Start again</button></div>`; }
function wSave() { const f = $('#wzF'); if (f) Object.assign(W.c, readForm(f)); }
ACT.wBack = () => { wSave(); W.step--; render(); };
ACT.wReset = () => { W.forCase = null; S.noLive = false; go('#/operations/wizard'); };
ACT.wNext = async () => { wSave(); $('#wErr').textContent = ''; try { await [wNext0, wNext1, wNext2, wNext3, wNext4][W.step](); } catch (e) { $('#wErr').textContent = errText(e); } };
function wStep0(el) {
  const c = W.c;
  el.innerHTML = `<form id="wzF" class="panel"><h3>Funeral case</h3>${fields([
    { k: 'contract_no', l: 'Funeral contract number', v: c.contract_no, help: 'Leave blank for a non-contractual service.' },
    { t: 'html', w: 'w2', html: `<div style="padding-top:20px"><button class="btn" type="button" data-act="wContract">Retrieve from contract system</button> <span id="ctInfo" class="small">${W.contract ? E(W.contract.holder + ' · ' + W.contract.scheme + ' · ' + W.contract.status) : ''}</span></div>` },
    { k: 'branch_id', l: 'Responsible branch', t: 'select', o: S.ref.branches.map(b => [b.id, b.name]), v: c.branch_id, req: true, blank: false },
    { k: 'deceased', l: 'Name of deceased', v: c.deceased, req: true }, { k: 'dod', l: 'Date of death', t: 'date', v: c.dod },
    { k: 'contact', l: 'Family contact (name, phone)', v: c.contact },
    { k: 'service_type', l: 'Service type', t: 'select', o: ['Burial', 'Cremation', 'Repatriation', 'Collection only', 'Emergency'], v: c.service_type, req: true },
    { k: 'coordinator_id', l: 'Funeral coordinator', t: 'select', o: S.ref.employees.filter(e => e.active).map(e => [e.id, e.name]), v: c.coordinator_id }
  ])}</form>` + wNav(false);
  wFieldErr(el, W.errs);
}
/* inline errors next to the fields of the wizard step (step 1 is validated on step 1, not later) */
function wFieldErr(root, errs) {
  if (!root) return; root.querySelectorAll('.fe').forEach(x => x.remove()); root.querySelectorAll('[aria-invalid]').forEach(x => { x.classList.remove('inv'); x.removeAttribute('aria-invalid'); });
  Object.entries(errs || {}).forEach(([k, m]) => { const i = root.querySelector(`[name="${k}"]`); if (!i) return; i.classList.add('inv'); i.setAttribute('aria-invalid', 'true'); const p = document.createElement('div'); p.className = 'fe'; p.setAttribute('role', 'alert'); p.textContent = m; i.insertAdjacentElement('afterend', p); });
}
ACT.wContract = async () => { wSave(); W.errs = Object.assign({}, W.errs); delete W.errs.contract_no; try { const k = await api('GET', '/api/contracts/' + encodeURIComponent(String(W.c.contract_no || '').trim())); W.contract = k; if (k.status !== 'Active') W.errs.contract_no = T('Contract') + ' ' + k.no + ': ' + k.status + '.'; if (!W.c.deceased && k.beneficiaries.length === 1) W.c.deceased = k.beneficiaries[0]; render(); toast('Contract retrieved: ' + k.status + (k.beneficiaries.length ? ' · beneficiaries: ' + k.beneficiaries.join(', ') : '')); } catch (e) { W.contract = null; W.errs.contract_no = errText(e); render(); } };
async function wNext0() {
  const c = W.c, errs = {}, no = String(c.contract_no || '').trim();
  if (!String(c.deceased || '').trim()) errs.deceased = T('Enter the name of the deceased.');
  if (!c.service_type) errs.service_type = T('Choose the service type.');
  if (c.dod && c.dod > ES.ymd(Date.now())) errs.dod = T('The date of death cannot be in the future.');
  if (no) { // the contract must exist and be active before continuing (the server checks it again when the operation is saved)
    if (!W.contract || W.contract.no !== no) { try { W.contract = await api('GET', '/api/contracts/' + encodeURIComponent(no)); } catch (e) { W.contract = null; errs.contract_no = errText(e); } }
    if (W.contract && W.contract.status !== 'Active') errs.contract_no = T('Contract') + ' ' + W.contract.no + ': ' + W.contract.status + '.';
  } else W.contract = null;
  W.errs = errs; wFieldErr($('#wzF'), errs);
  if (Object.keys(errs).length) { const f = $('#wzF [aria-invalid]'); if (f) f.focus(); throw new Error(T('Correct the highlighted fields to continue.')); }
  W.step = 1; render();
}
function wStep1(el) {
  const c = W.c, tpl = S.ref.templates;
  const defTpl = c.template || ({ Burial: 'BURIAL', Cremation: 'CREMATION', Repatriation: 'REPAT', 'Collection only': c.loc_deceased && /^H-/.test(c.loc_deceased) ? 'HOSP_COLL' : 'RES_COLL', Emergency: 'EMERGENCY' }[c.service_type]) || tpl[0].id;
  el.innerHTML = `<form id="wzF" class="panel">${W.forCase ? `<p class="note">Adding missions to existing case <b>${E(W.forCase)}</b>.</p>` : ''}<h3>Operation template</h3>${fields([{ k: 'template', l: 'Template', t: 'select', o: tpl.map(t => [t.id, t.name]), v: defTpl, req: true, blank: false, w: 'w2', help: 'The template proposes missions, vehicle runs and routes. You can change everything in the next step.' }])}
   <h3>Places</h3>${fields([{ k: 'loc_deceased', l: 'Place of collection (hospital, residence, clinic…)', t: 'select', o: locOpts(['Hospital', 'Private clinic', 'Home of rest', 'Nursing home', 'Residence', 'Private residence', 'Police or forensic facility', 'Airport facility', 'Other']), v: c.loc_deceased }, { k: 'funeral_home', l: 'Funeral home / mortuary', t: 'select', o: locOpts(['Funeral home']), v: c.funeral_home }, { k: 'ceremony', l: 'Place of ceremony', t: 'select', o: locOpts(['Church', 'Temple', 'Mosque', 'Residence', 'Funeral home', 'Other']), v: c.ceremony }, { k: 'cemetery', l: 'Cemetery / crematorium', t: 'select', o: locOpts(['Cemetery', 'Crematorium', 'Airport facility']), v: c.cemetery }])}
   <h3>Timing (Mauritius time)</h3>${fields([{ k: 'collect_at', l: T('Departure from base for the collection'), t: 'datetime', v: c.collect_at, help: T('The collection vehicle leaves the base (Pointe aux Sables) at this time; its preparation is before. Blank = as soon as possible (next 15-minute slot after 45 min).') }, { k: 'funeral_at', l: 'Funeral (ceremony start)', t: 'datetime', v: c.funeral_at }, { k: 'instructions', l: 'Special instructions', t: 'textarea', v: c.instructions, w: 'w2' }])}</form>` + wNav(!W.forCase, 'Generate operation');
}
async function wNext1() {
  const c = W.c; W.gen = await api('POST', '/api/operations/generate', { template: c.template, case: Object.assign({}, c, { collect_at: c.collect_at || undefined, funeral_at: c.funeral_at || undefined }) });
  if (!W.gen.missions.length) throw new Error('The template produced no missions — check that the required places and the funeral time are entered.');
  W.sug = null; W.prev = null; W.step = 2; render();
}
function wStep2(el) {
  const g = W.gen;
  el.innerHTML = `<p class="note">Each vehicle run is a separate operation with its own vehicle, team, route, times, odometer and cost. Untick runs you do not need. Times are recalculated by the server from the route.</p>` + g.missions.map((m, mi) => `<div class="panel" style="margin-bottom:10px"><div class="bar" style="margin-bottom:6px"><b>Mission ${mi + 1}: ${E(m.name)}</b> ${badge(m.priority === 'Emergency' ? 'Critical' : 'Planned')}<span class="sp"></span><button class="btn sm" data-act="wAddRun" data-m="${mi}">+ Add vehicle run</button></div>
   ${m.runs.map((r, ri) => `<div class="panel" style="background:var(--panel);margin-bottom:6px" data-run="${mi}.${ri}"><div class="fg">
     <label class="f" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" data-k="use" ${r.skip ? '' : 'checked'}> Include run ${ri + 1}${r.optional ? ' (optional)' : ''}</label>
     <label class="f">Role<input data-k="role" value="${E(r.role || '')}"></label>
     <label class="f">Planned start<input type="datetime-local" data-k="planned_start" value="${E(r.planned_start)}"></label>
     <label class="f">Staff required (incl. driver)<input type="number" min="1" data-k="required_staff" value="${E(r.required_staff)}"></label>
     <label class="f">Passengers<input type="number" min="0" data-k="passengers" value="${E(r.passengers)}"></label>
     <label class="f">Suitable categories<select data-k="required_categories" multiple size="3">${S.ref.categories.map(c => opt(c.name, c.name, (r.required_categories || []).includes(c.name) ? c.name : '')).join('')}</select></label>
     <label class="f">Preparation (min)<input type="number" data-k="prep_min" value="${E(r.prep_min)}"></label><label class="f">Cleaning & return (min)<input type="number" data-k="clean_min" value="${E(r.clean_min)}"></label></div>
     <div class="tw"><table><thead><tr><th>#</th><th>From</th><th>To</th><th>Wait (min)</th><th>Collection</th><th>Handover</th><th></th></tr></thead><tbody>${r.legs.map((l, li) => `<tr data-leg="${li}"><td>${li + 1}</td><td><select data-l="from_loc">${locOpts().map(o => opt(o[0], o[1], l.from_loc)).join('')}</select></td><td><select data-l="to_loc">${locOpts().map(o => opt(o[0], o[1], l.to_loc)).join('')}</select></td><td><input type="number" style="width:80px" data-l="wait_min" value="${E(l.wait_min)}"></td><td><input type="checkbox" data-l="needs_collection" ${l.needs_collection ? 'checked' : ''}></td><td><input type="checkbox" data-l="needs_handover" ${l.needs_handover ? 'checked' : ''}></td><td><button class="btn sm" data-act="wDelLeg" data-r="${mi}.${ri}" data-l="${li}">✕</button></td></tr>`).join('')}</tbody></table></div>
     <button class="btn sm" data-act="wAddLeg" data-r="${mi}.${ri}">+ Add stop</button></div>`).join('')}</div>`).join('') + wNav(!W.forCase || true, 'Find available resources');
}
function wReadRuns() {
  document.querySelectorAll('#wz [data-run]').forEach(box => {   // wizard only — the embedded phone also uses data-run
    const [mi, ri] = box.dataset.run.split('.').map(Number), r = W.gen.missions[mi].runs[ri];
    box.querySelectorAll('[data-k]').forEach(i => { const k = i.dataset.k; if (k === 'use') r.skip = !i.checked; else if (k === 'required_categories') r[k] = [...i.selectedOptions].map(o => o.value); else r[k] = i.type === 'number' ? +i.value : i.value; });
    box.querySelectorAll('[data-leg]').forEach(tr => { const l = r.legs[+tr.dataset.leg]; tr.querySelectorAll('[data-l]').forEach(i => { l[i.dataset.l] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? +i.value : i.value; }); });
  });
}
ACT.wAddLeg = d => { wReadRuns(); const [mi, ri] = d.r.split('.').map(Number), r = W.gen.missions[mi].runs[ri], last = r.legs[r.legs.length - 1]; r.legs.push({ from_loc: last ? last.to_loc : S.ref.locations[0].id, to_loc: S.ref.locations[0].id, wait_min: 0 }); render(); };
ACT.wDelLeg = d => { wReadRuns(); const [mi, ri] = d.r.split('.').map(Number); W.gen.missions[mi].runs[ri].legs.splice(+d.l, 1); render(); };
ACT.wAddRun = d => { wReadRuns(); const m = W.gen.missions[+d.m], b = m.runs[0]; m.runs.push({ role: 'Additional vehicle', required_categories: [], required_staff: 1, passengers: 0, prep_min: 15, clean_min: 20, planned_start: b ? b.planned_start : ES.localIso(Date.now() + 3600e3), legs: b ? JSON.parse(JSON.stringify(b.legs)).map(l => Object.assign(l, { needs_collection: false, needs_handover: false })) : [], staff: [], vehicle_id: null }); render(); };
function payload(assign) { const c = W.c; return { template: W.gen.template, budget: W.gen.budget, assign, case: W.forCase ? { id: W.forCase } : { contract_no: c.contract_no || null, branch_id: c.branch_id, deceased: c.deceased, dod: c.dod || null, contact: c.contact || null, service_type: c.service_type, coordinator_id: c.coordinator_id || null, loc_deceased: c.loc_deceased || null, funeral_home: c.funeral_home || null, ceremony: c.ceremony || null, cemetery: c.cemetery || null, funeral_at: c.funeral_at || null, instructions: c.instructions || null }, missions: W.gen.missions }; }
const usedRuns = () => W.gen.missions.flatMap((m, mi) => m.runs.map((r, ri) => ({ r, mi, ri })).filter(x => !x.r.skip && x.r.legs.length));
async function wNext2() { wReadRuns(); if (!usedRuns().length) throw new Error('Include at least one vehicle run.'); const s = await api('POST', '/api/operations/suggest', payload(false)); W.sug = s; W.step = 3; render(); }
function wStep3(el) {
  const runs = usedRuns();
  const hid = runs.reduce((t, _, i) => { const a = W.sug[i] || { vehicles: [], staff: [] }; return t + a.vehicles.filter(x => !x.eligible).length; }, 0);
  el.innerHTML = `<div class="bar"><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="wAll" ${W.showAll ? 'checked' : ''}> Also show unavailable vehicles and staff, with the reason</label></div><p class="note">Only eligible resources are listed by default. Availability is checked by the server against confirmed bookings, maintenance blocks, compliance documents, defects, licences, rosters, leave, rest periods, travel time between jobs and EV range. Ineligible resources are listed with the reason and cannot be selected.</p>` + runs.map(({ r }, i) => {
    const a = W.sug[i] || { vehicles: [], staff: [] }, drivers = a.staff.filter(s => s.roles.includes('Driver')).sort((p, q) => q.driverEligible - p.driverEligible), need = Math.max(0, (r.required_staff || 1) - 1);
    const curStaff = (r.staff || []).filter(s => s.role !== 'Driver').map(s => s.emp_id);
    const cv = a.vehicles.find(x => x.id === r.vehicle_id), cd = a.staff.find(x => (r.staff || []).some(s => s.role === 'Driver' && s.emp_id === x.id)), probs = [cv && !cv.eligible ? cv.blocks.join('; ') : '', cd && !cd.driverEligible ? cd.driverBlocks.join('; ') : ''].concat(a.staff.filter(x => curStaff.includes(x.id) && !x.staffEligible).map(x => x.staffBlocks.join('; '))).filter(Boolean);
    return `<div class="panel" style="margin-bottom:10px" data-res="${i}">${probs.map(t => `<div class="iss block">Current choice not eligible: ${E(t)}</div>`).join('')}<b>${E(r.role || 'Run ' + (i + 1))}</b> · ${E(r.planned_start.replace('T', ' '))} · ${r.legs.map(l => E(loc(l.from_loc))).concat(E(loc(r.legs[r.legs.length - 1].to_loc))).join(' → ')}
     <div class="fg" style="margin-top:8px"><label class="f">Vehicle<select data-x="vehicle"><option value="">— not yet —</option>${a.vehicles.filter(x => x.eligible || W.showAll || r.vehicle_id === x.id).map(x => `<option value="${E(x.id)}" ${x.eligible ? '' : 'disabled'} ${r.vehicle_id === x.id ? 'selected' : ''}>${E(x.id + ' ' + x.reg + ' · ' + x.category + ' · ' + x.power + (x.kmToStart != null ? ' · ' + x.kmToStart + ' km away' : '') + (x.eligible ? '' : ' — ' + x.blocks.join('; ')))}</option>`).join('')}</select></label>
     <label class="f">Driver<select data-x="driver"><option value="">— not yet —</option>${drivers.filter(x => x.driverEligible || W.showAll || (r.staff || []).some(s => s.emp_id === x.id)).map(x => `<option value="${E(x.id)}" ${x.driverEligible ? '' : 'disabled'} ${(r.staff || []).some(s => s.role === 'Driver' && s.emp_id === x.id) ? 'selected' : ''}>${E(x.name + (x.expectedOvertimeMin ? ' · ' + x.expectedOvertimeMin + ' min overtime' : '') + (x.driverEligible ? '' : ' — ' + x.driverBlocks.join('; ')))}</option>`).join('')}</select></label>
     ${need ? `<label class="f w2">Funeral assistants / team (${need} required)<select data-x="staff" multiple size="5">${a.staff.filter(x => x.staffEligible || W.showAll || curStaff.includes(x.id)).map(x => `<option value="${E(x.id)}" ${x.staffEligible ? '' : 'disabled'} ${curStaff.includes(x.id) ? 'selected' : ''}>${E(x.name + ' (' + x.roles.join('/') + ')' + (x.expectedOvertimeMin ? ' · ' + x.expectedOvertimeMin + ' min OT' : '') + (x.staffEligible ? '' : ' — ' + x.staffBlocks.join('; ')))}</option>`).join('')}</select><span class="note">Ctrl/⌘-click to select several.</span></label>` : ''}</div></div>`;
  }).join('') + `<div class="bar"><button class="btn" data-act="wRecheck">Re-check availability with these choices</button><span class="note">Driver authorisation depends on the vehicle chosen — re-check after choosing vehicles.</span></div>` + wNav(true, 'Check the operation');
}
document.addEventListener('change', e => { if (e.target.id === 'wAll') { wReadRes(); W.showAll = e.target.checked; render(); } });
function wReadRes() { const runs = usedRuns(); document.querySelectorAll('#wz [data-res]').forEach(box => { const r = runs[+box.dataset.res].r, v = box.querySelector('[data-x=vehicle]').value, drv = box.querySelector('[data-x=driver]').value, st = box.querySelector('[data-x=staff]'); r.vehicle_id = v || null; r.staff = []; if (drv) r.staff.push({ emp_id: drv, role: 'Driver' }); if (st) [...st.selectedOptions].forEach(o => { if (o.value !== drv) r.staff.push({ emp_id: o.value, role: 'Funeral assistant' }); }); }); }
ACT.wRecheck = async () => { wReadRes(); try { W.sug = await api('POST', '/api/operations/suggest', payload(false)); render(); } catch (e) { $('#wErr').textContent = errText(e); } };
async function wNext3() { wReadRes(); W.prev = await api('POST', '/api/operations/preview', payload(false)); W.step = 4; render(); }
function wStep4(el) {
  const p = W.prev;
  if (p.ok === false && p.error) { el.innerHTML = `<div class="iss block">${E(p.error)}</div><p class="note">If the run named belongs to this same operation (it has not been saved yet), the same vehicle or employee has been chosen for two runs whose times overlap. Go back and choose a different resource for one of them.</p>` + wNav(true, 'Re-check'); return; }
  const complete = usedRuns().every(({ r }) => r.vehicle_id && r.staff.some(s => s.role === 'Driver'));
  el.innerHTML = p.runs.map(r => `<div class="panel" style="margin-bottom:10px"><div class="bar" style="margin-bottom:4px"><b>${E(r.role || r.id)}</b> · ${E(r.vehicle || 'no vehicle')} · ${r.staff.map(s => E(s.name) + ' (' + E(s.role) + ')').join(', ') || 'no team'}<span class="sp"></span>${span(r.planned_start, r.planned_end)} · est. ${rs(r.cost.total)}</div>
    <table><thead><tr><th>#</th><th>From</th><th>To</th><th class="r">km (est.)</th><th class="r">Drive</th><th>Depart</th><th>Arrive</th><th class="r">Wait</th><th></th></tr></thead><tbody>${r.legs.map(l => `<tr><td>${l.seq}</td><td>${E(loc(l.from))}</td><td>${E(loc(l.to))}</td><td class="r">${n1(l.km)}</td><td class="r">${l.min} min</td><td>${hm(l.dep)}</td><td>${hm(l.arr)}</td><td class="r">${l.wait}</td><td>${l.collect ? badge('Collection') : ''}${l.handover ? badge('Handover') : ''}</td></tr>`).join('')}</tbody></table>
    ${issues(r.eligibility.issues)}</div>`).join('') + `<div class="panel"><b>Estimated planned cost of the operation: ${rs(p.estimatedTotal)}</b> <span class="note">(standard vehicle rates, consumption model and scheduled labour; becomes Committed at dispatch)</span></div>
    <p class="err" id="wErr"></p><div class="bar"><button class="btn" data-act="wBack">${T('Back')}</button><button class="btn" data-act="wCommit" data-assign="0">Save as planned (assign later)</button>${can('dispatch') ? `<button class="btn pri" data-act="wCommit" data-assign="1" ${p.ok && complete ? '' : 'disabled title="Every run needs an eligible vehicle and driver with no blocking issue"'}>Confirm and send to staff for acknowledgement</button>` : ''}</div>`;
}
const wNext4 = async () => { };
ACT.wCommit = async d => { try { const r = await api('POST', '/api/operations', payload(d.assign === '1')); toast('Operation saved: case ' + r.caseId + ', ' + r.runs.length + ' vehicle run(s).' + (d.assign === '1' ? ' Staff have been notified to acknowledge.' : '')); W.forCase = null; S.noLive = false; go('#/operations/cases/' + r.caseId); } catch (e) { $('#wErr').textContent = errText(e); } };

/* ======================================================================= VEHICLE RUNS */
PAGES.runs = async (v, id) => {
  if (id) return runDetail(v, id);
  const q = S.runQ || { from: addD(today(), -1), to: addD(today(), 2) };
  const list = await api('GET', '/api/runs?' + qs(Object.assign({ open: '1' }, q)));
  v.innerHTML = `<div class="bar"><label class="f">From<input type="date" id="rf" value="${E(q.from)}"></label><label class="f">To<input type="date" id="rt" value="${E(q.to)}"></label><label class="f">Status<select id="rst">${['', 'Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched', 'In Progress', 'Suspended', 'Completed', 'Approved', 'Cancelled'].map(s => opt(s, s || 'All', q.status)).join('')}</select></label><button class="btn" data-act="runSearch" style="align-self:flex-end">${T('Search')}</button></div>
  ${tbl([['Run', x => `<b>${E(x.id)}</b>`], ['Mission', x => E(x.mission)], ['Case', x => caseLink(x.case_id)], ['Status', x => badge(x.status)], ['Vehicle', x => E(x.vehicle_id || '—')], ['Driver', x => E((x.staff.find(s => s.role === 'Driver' && !s.released_at) || {}).name || '—')], ['Planned', x => span(x.planned_start, x.planned_end)], ['Actual', x => span(x.actual_start, x.actual_end)], ['Flags', x => x.flags.length ? badge('Pending') : '']], list, { go: x => '#/operations/runs/' + x.id })}`;
};
ACT.runSearch = () => { S.runQ = { from: $('#rf').value, to: $('#rt').value, status: $('#rst').value }; render(); };
const LIFE = ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched', 'In Progress', 'Completed', 'Approved', 'Closed'];
async function runDetail(v, id) {
  const x = await api('GET', '/api/runs/' + encodeURIComponent(id)); S.run = x;
  const li = LIFE.indexOf(x.status), w = can('dispatch') && !ro(), c = x.cost, act = (a, l, cls) => `<button class="btn ${cls || ''}" data-act="${a}">${E(l)}</button>`;
  const next = { Planned: [['Assigned', 'Mark assigned']], Assigned: [['Awaiting Acknowledgement', 'Send for acknowledgement']], Confirmed: [['Dispatched', 'Dispatch (final re-check)']] }[x.status] || [];
  v.innerHTML = `<div class="bar"><a href="#/operations/cases/${E(x.mission.case_id || '')}">← ${x.mission.case_id ? 'Case ' + E(x.mission.case_id) : T('Vehicle runs')}</a><h2 style="margin:0">Run ${E(x.id)}</h2>${badge(x.status)}<span class="small">${E(x.role || '')} · mission ${E(x.mission.name)}</span></div>
  <div class="life">${LIFE.map((s, i) => `<span class="${s === x.status ? 'on' : i < li ? 'past' : ''}">${E(T(s))}</span>`).join('')}${['Suspended', 'Cancelled'].includes(x.status) ? `<span class="on" style="background:var(--bad)">${E(x.status)}</span>` : ''}</div>
  ${x.status === 'Suspended' ? `<div class="iss block">Suspended ${fdt(x.suspended_at)}: ${E(x.suspend_reason)}${x.replacement ? ' · replacement run ' + runLink(x.replacement.id) + ' ' + badge(x.replacement.status) : ' · no replacement arranged yet'}</div>` : ''}
  ${x.replaces_run ? `<div class="iss warn">Replacement for run ${runLink(x.replaces_run)}</div>` : ''}
  ${x.flags && x.flags.length ? `<div class="iss warn"><b>Flags for review:</b> ${x.flags.map(E).join('; ')}</div>` : ''}
  <div class="bar">${w ? next.map(n => `<button class="btn pri" data-act="runTo" data-to="${E(n[0])}">${E(n[1])}</button>`).join('') : ''}
   ${w && ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'].includes(x.status) ? act('runResched', 'Reschedule / change vehicle') + act('runVeh', 'Assign vehicle') + act('runStaff', 'Add staff') : ''}
   ${w && ['In Progress', 'Dispatched', 'Confirmed'].includes(x.status) ? act('runReplace', 'Breakdown / replace vehicle', 'bad') : ''}
   ${w && ['Confirmed', 'Dispatched', 'In Progress', 'Suspended'].includes(x.status) ? act('runAction', 'Record progress (phone unavailable)') : ''}
   ${w && ['Confirmed', 'Dispatched'].includes(x.status) && x.planned_start - Date.now() > 2 * 3600e3 && !(x.flags || []).some(f => /^Early start authorised/.test(f)) ? act('runEarly', 'Authorise early start') : ''}
   ${can('run.approve') && !ro() && ['Completed', 'Suspended'].includes(x.status) ? act('runApprove', 'Review & approve run', 'pri') : ''}
   ${can('cost.approve') && !ro() && x.status === 'Approved' ? act('runReapprove', 'Re-approve cost (new version)') : ''}
   ${w && !['In Progress', 'Completed', 'Approved', 'Closed', 'Cancelled', 'Suspended'].includes(x.status) ? act('runCancel', 'Cancel run') : ''}</div>
  <div class="grid g2"><div class="panel"><h3>Assignment</h3>${kv([['Vehicle', x.vehicle ? vehLink(x.vehicle.id) + ' ' + E(x.vehicle.reg + ' · ' + x.vehicle.category + ' · ' + x.vehicle.power) + (x.vehicle.battery_pct != null && /Electric|Plug-in/i.test(x.vehicle.power || '') ? ` · ${E(T('battery'))} ${x.vehicle.battery_pct}% (${E(T(x.vehicle.battery_src || ''))}, ${ES.ago(x.vehicle.battery_at)} ${E(T('ago'))})` : '') : '<span class="b bad">Not assigned</span>'], ['Planned', span(x.planned_start, x.planned_end) + (x.expected_end && x.expected_end > x.planned_end && !x.actual_end ? ` <span class="b warn">${E(T('running late'))} · ${E(T('expected end'))} ${fdt(x.expected_end)}</span>` : '')], ['Actual', x.actual_start ? fdt(x.actual_start) + ' – ' + (x.actual_end ? fdt(x.actual_end) : 'running') : '—'], ['Required', x.required_staff + ' staff · ' + x.passengers + ' passengers · ' + (x.required_categories.join(', ') || 'any category')], ['Primary GPS device', E(x.primary_device || '—') + ` · ${x.gpsPoints.n} points${x.gpsPoints.last ? ', last ' + ES.ago(x.gpsPoints.last) + ' ago' : ''}`], ['Distance', `${n1(x.distance.km)} km <span class="note">${E(x.distance.basis)}${x.distance.verified === false ? ' (pending verification)' : ''}</span>`], ['Odometer', `start ${x.odometer.start ? x.odometer.start.km + ' ' + badge(x.odometer.start.status) : '—'} · end ${x.odometer.end ? x.odometer.end.km + ' ' + badge(x.odometer.end.status) : '—'}`], ['Supervisor note', E(x.supervisor_note)]])}
   <h3>Team</h3>${tbl([['Employee', s => E(s.name)], ['Role', 'role'], ['Acknowledged', s => s.ack_at ? fdt(s.ack_at) : badge('Pending')], ['Joined', s => fdt(s.joined_at)], ['Left', s => fdt(s.left_at)], ['', s => s.released_at ? 'Released ' + fdt(s.released_at) + ' ' + E(s.release_reason || '') : w && !['Completed', 'Approved', 'Closed'].includes(x.status) ? `<button class="btn sm" data-act="runRepEmp" data-emp="${E(s.emp_id)}">Replace</button> <button class="btn sm" data-act="runRemove" data-emp="${E(s.emp_id)}">Remove</button>` : '']], x.staff)}</div>
  <div class="panel"><h3>Mandatory controls (${E(['Dispatched', 'Confirmed'].includes(x.status) ? 'dispatch' : 'planning')} check)</h3>${issues(x.eligibility.issues)}
   <h3>Cost — ${badge(c.status)} ${c.version ? 'version ' + c.version + ' approved by ' + E(c.approvedBy) : ''}</h3>${costBlock(c)}</div></div>
  <h2>Route</h2>${tbl([['#', 'seq'], ['From', 'from_name'], ['To', l => E(l.to_name) + ' <span class="note">' + E(l.to_type) + '</span>'], ['km est.', l => n1(l.km_est), 'r'], ['Planned dep.', l => hm(l.planned_dep)], ['Planned arr.', l => hm(l.planned_arr)], ['Actual arr.', l => l.actual_arr ? hm(l.actual_arr) + ' <span class="note">' + E(l.arr_method || '') + (l.arr_gps_dist_m != null && !/m from|km from|m\)/.test(l.arr_method || '') ? ' (' + (l.arr_gps_dist_m >= 1000 ? (l.arr_gps_dist_m / 1000).toFixed(1) + ' km' : Math.round(l.arr_gps_dist_m) + ' m') + ' away)' : '') + '</span>' : '—'], ['Actual dep.', l => hm(l.actual_dep)], ['Custody', l => (l.needs_collection ? badge('Collection') : '') + (l.needs_handover ? badge('Handover') : '')], ['Status', l => badge(l.status)]], x.legs)}
  <div class="grid g2"><div class="panel"><h3>Custody records</h3>${tbl([['When', h => fdt(h.at)], ['Event', 'kind'], ['Where', 'location'], ['From → to', h => E(h.releasing_party) + ' → ' + E(h.receiving_party)], ['Document', 'doc_ref'], ['ID check', h => E(h.id_method) + (h.exception ? '<div class="iss warn">' + E(h.exception) + '</div>' : '')]], x.handovers, { empty: 'None.' })}</div>
  <div class="panel"><h3>Inspections</h3>${tbl([['When', i => fdt(i.at)], ['Type', 'kind'], ['Result', i => badge(i.result)], ['Remarks', i => E(i.remarks || '')]], x.inspections, { empty: 'None yet.' })}</div></div>
  ${x.versions.length ? `<h2>Cost versions</h2>${tbl([['Scope', 'scope'], ['Version', 'version'], ['Status', v2 => badge(v2.status)], ['By', 'created_by'], ['When', v2 => fdt(v2.created_at)], ['Reason', v2 => E(v2.reason || '')]], x.versions)}` : ''}
  ${x.audit.length ? `<h2>History</h2>${auditTable(x.audit)}` : ''}`;
}
function costBlock(c) {
  if (!c) return '';
  const adj = c.adjustment ? `<div class="iss warn"><b>Adjustment pending:</b> ${E(c.adjustment.note)}</div>` : '';
  const excl = c.excludedPendingExpenses && c.excludedPendingExpenses.length ? `<div class="iss info">Excluded from this approved cost (awaiting Finance): ${c.excludedPendingExpenses.map(x => E(x.id) + ' ' + rs(x.net)).join(', ')}</div>` : '';
  return adj + excl + `${c.missing && c.missing.length ? `<div class="iss block">Incomplete — missing: ${c.missing.map(E).join('; ')}</div>` : ''}${c.flags && c.flags.length ? `<div class="iss warn">${c.flags.map(E).join('; ')}</div>` : ''}
  <table><tbody><tr><td>Energy — ${E(c.energy.kind || '')} ${c.energy.litres ? n1(c.energy.litres) + ' L' : ''} ${c.energy.kwh ? n1(c.energy.kwh) + ' kWh' : ''} <div class="note">${E((c.energy.basis || []).join(' · '))}</div></td><td class="r">${rs(c.energy.cost)}</td></tr>
  <tr><td>Vehicle standard rate ${c.vehicleStandard.rate != null ? rs(c.vehicleStandard.rate) + '/km × ' + n1(c.km) + ' km' : ''} <div class="note">${E(c.kmBasis)} · covers ${E((c.vehicleStandard.components || []).join(', '))}</div></td><td class="r">${rs(c.vehicleStandard.cost)}</td></tr>
  ${(c.labour || []).map(l => `<tr><td>${E(l.name)} (${E(l.role)}) ${n1(l.hours)} h paid${l.unpaidBreakMin ? ' · ' + Math.round(l.unpaidBreakMin) + ' min unpaid break not costed' : ''}${l.missingAttendanceMin ? ' · <span class="b bad">' + Math.round(l.missingAttendanceMin) + ' min without attendance</span>' : ''} <div class="note">${E(Object.entries(l.activities || {}).map(([a, m]) => a + ' ' + Math.round(m) + ' min').join(' · '))}</div></td><td class="r">${l.total == null ? '<span class="note">rate restricted</span>' : rs(l.total)}</td></tr>`).join('')}
  ${c.expenses && c.expenses.direct ? c.expenses.direct.map(x => `<tr><td>Direct expense ${E(x.id)} ${E(x.category)}${x.share != null && x.share < 100 ? ` <span class="note">${x.share}% of ${rs(x.expense)} (${E(x.basis)})</span>` : ''}</td><td class="r">${rs(x.net)}</td></tr>`).join('') : ''}${c.expenses && c.expenses.pending && c.expenses.pending.length && c.status === 'Provisional actual' ? c.expenses.pending.map(x => `<tr><td>Pending expense ${E(x.id)} ${E(x.category)} <span class="b warn">provisional</span></td><td class="r">${rs(x.net)}</td></tr>`).join('') : ''}
  ${c.expenses && c.expenses.excluded && c.expenses.excluded.length ? `<tr><td class="note" colspan="2">Not charged again (already in standard rate / energy model): ${c.expenses.excluded.map(x => E(x.id)).join(', ')}</td></tr>` : ''}
  <tr><th>Total</th><th class="r">${rs(c.total)}</th></tr></tbody></table>`;
}
ACT.runTo = d => ask('Change status to ' + d.to, [{ k: 'reason', l: 'Note (optional)', w: 'w3' }], 'Confirm', b => api('POST', '/api/runs/' + S.run.id + '/transition', { to: d.to, reason: b.reason }), { intro: d.to === 'Dispatched' ? '<p class="note">The server re-runs every mandatory control at dispatch. A vehicle or employee that has become ineligible will block dispatch.</p>' : '' });
ACT.runCancel = () => ask('Cancel run ' + S.run.id, [{ k: 'reason', l: 'Reason for cancellation', req: true, w: 'w3' }], 'Cancel run', b => api('POST', '/api/runs/' + S.run.id + '/transition', { to: 'Cancelled', reason: b.reason }), { ok: 'Run cancelled; vehicle and staff released.' });
async function pickResource(kind, role) {
  const a = await api('GET', '/api/runs/' + S.run.id + '/alternatives' + (role ? '?role=' + encodeURIComponent(role) : '')); const list = (kind === 'vehicle' ? a.vehicles : a.staff).filter(x => !x.assigned && !x.current);
  if (!list.length) throw new Error(kind === 'vehicle' ? 'No other vehicle can take this run' + ((S.run.required_categories || []).length ? ': no other vehicle in the required category (' + S.run.required_categories.join(', ') + ')' : '') + '. The current vehicle is already assigned.' : 'No other employee is available for this run.');
  const el = list.filter(x => kind === 'vehicle' ? x.eligible : (role === 'Driver' ? x.driverEligible : x.staffEligible)), rest = list.filter(x => !el.includes(x));
  return el.concat(rest.length ? [{ sep: true }] : [], rest).map(x => x.sep ? ['', '──── not available ────'] : [x.id, (kind === 'vehicle' ? x.id + ' ' + x.reg + ' · ' + x.category + (x.kmToStart != null ? ' · ' + x.kmToStart + ' km' : '') : x.name + ' (' + x.roles.join('/') + ')' + (x.expectedOvertimeMin ? ' · ' + x.expectedOvertimeMin + ' min OT' : '')) + (el.includes(x) ? '' : ' — NOT ELIGIBLE: ' + (kind === 'vehicle' ? x.blocks : role === 'Driver' ? x.driverBlocks : x.staffBlocks).join('; '))]);
}
ACT.runVeh = async () => { try { const o = await pickResource('vehicle'); ask('Assign vehicle to ' + S.run.id, [{ k: 'vehicleId', l: 'Vehicle (eligible first)', t: 'select', o, req: true, w: 'w3' }], 'Assign', b => api('POST', '/api/runs/' + S.run.id + '/vehicle', b)); } catch (e) { fail(e); } };
ACT.runStaff = async () => { const hasDrv = S.run.staff.some(s => s.role === 'Driver' && !s.released_at); try { const o = await pickResource('staff', hasDrv ? 'Funeral assistant' : 'Driver'); ask('Add staff to ' + S.run.id, [{ k: 'role', l: 'Role on run (eligibility shown for: ' + (hasDrv ? 'Funeral assistant' : 'Driver') + ')', t: 'select', o: ['Driver', 'Funeral assistant', 'Team leader', 'Bearer'], v: hasDrv ? 'Funeral assistant' : 'Driver', blank: false }, { k: 'empId', l: 'Employee (eligible first)', t: 'select', o, req: true, w: 'w2' }], 'Assign', b => api('POST', '/api/runs/' + S.run.id + '/staff', b)); } catch (e) { fail(e); } };
ACT.runRemove = d => ask('Remove ' + empName(d.emp) + ' from ' + S.run.id, [{ k: 'reason', l: 'Reason', req: true, w: 'w3' }], 'Remove', b => api('DELETE', '/api/runs/' + S.run.id + '/staff/' + d.emp, b));
ACT.runRepEmp = async d => { const s0 = S.run.staff.find(s => s.emp_id === d.emp); try { const o = await pickResource('staff', s0 && s0.role === 'Driver' ? 'Driver' : 'Funeral assistant'); ask('Replace ' + empName(d.emp) + ' on ' + S.run.id, [{ k: 'newEmpId', l: 'Replacement employee', t: 'select', o, req: true, w: 'w2' }, { k: 'reason', l: 'Reason (sickness, incident…)', req: true }], 'Replace', b => api('POST', '/api/runs/' + S.run.id + '/replace-employee', Object.assign(b, { empId: d.emp })), { ok: 'Employee replaced; times are split between the two employees.' }); } catch (e) { fail(e); } };
ACT.runResched = async () => { const x = S.run; try { const o = await pickResource('vehicle'); ask('Reschedule run ' + x.id, [{ k: 'start', l: 'New planned start', t: 'datetime', v: ES.localIso(x.planned_start), req: true }, { k: 'vehicleId', l: 'Change vehicle (optional)', t: 'select', o }, { k: 'reason', l: 'Reason', req: x.mission.kind === 'Funeral', w: 'w3', help: 'Required for runs that are part of a confirmed funeral.' }], 'Reschedule', b => api('POST', '/api/runs/' + x.id + '/reschedule', b), { ok: 'Rescheduled. Staff must re-acknowledge.' }); } catch (e) { fail(e); } };
ACT.runEarly = () => { const x = S.run; ask('Authorise early start — run ' + x.id, [{ k: 'reason', l: 'Reason (e.g. family asked for an earlier collection)', req: true }], 'Authorise', v => api('POST', '/api/runs/' + encodeURIComponent(x.id) + '/early-start', v), { intro: '<p class="note">The run is planned for ' + E(fdt(x.planned_start)) + '. Without this, the driver cannot start it more than 2 hours early.</p>', ok: 'Early start authorised.' }); };
ACT.runReplace = async () => {
  const x = S.run; try {
    const a = await api('GET', '/api/runs/' + x.id + '/alternatives?role=Driver'), drv = a.staff.filter(s => !s.assigned).sort((p, q) => q.driverEligible - p.driverEligible);
    ask('Breakdown or incident — arrange replacement for ' + x.id, [{ k: 'category', l: 'Category', t: 'select', o: ['Breakdown', 'Accident', 'Vehicle damage', 'Delay', 'Other'], v: 'Breakdown', blank: false }, { k: 'reason', l: 'What happened', req: true, w: 'w2' }, { k: 'vehicleId', l: 'Replacement vehicle', t: 'select', o: a.vehicles.filter(v2 => !v2.current).map(v2 => [v2.id, v2.id + ' ' + v2.reg + ' · ' + v2.category + (v2.eligible ? '' : ' — ' + v2.blocks.join('; '))]), req: true }, { k: 'driverId', l: 'Replacement driver', t: 'select', o: drv.map(s => [s.id, s.name + (s.driverEligible ? '' : ' — ' + s.driverBlocks.join('; '))]), req: true }],
      'Suspend run & create replacement', b => api('POST', '/api/runs/' + x.id + '/replace', b), { intro: '<p class="note">The original run is suspended (not completed). A separate replacement run is created from the breakdown point or last stop, with its own vehicle, team, times and cost. The mission stays open until both runs are resolved.</p>', done: r => { toast('Replacement run ' + r.replacement + ' created and sent for acknowledgement.'); go('#/operations/runs/' + r.replacement); } });
  } catch (e) { fail(e); }
};
ACT.runApprove = () => {
  const x = S.run; const team = x.staff.filter(s => s.joined_at || s.left_at);
  ask('Review and approve run ' + x.id, [
    { t: 'html', html: (x.flags.length ? `<div class="iss warn"><b>Review flags:</b> ${x.flags.map(E).join('; ')}</div>` : '<div class="iss ok">No review flags.</div>') + `<p class="note">Distance basis: ${E(x.distance.basis)} · ${n1(x.distance.km)} km. Approving locks a versioned cost (Approved actual). Missing data blocks approval.</p>` },
    ...team.flatMap(s => [{ k: 'j_' + s.emp_id, l: s.name + ' — joined', t: 'datetime', v: ES.localIso(s.joined_at || x.actual_start) }, { k: 'l_' + s.emp_id, l: s.name + ' — left', t: 'datetime', v: ES.localIso(s.left_at || x.actual_end || Date.now()) }]),
    { k: 'note', l: 'Supervisor explanation' + (x.flags.length ? ' (required — flags present)' : ''), t: 'textarea', w: 'w3', req: !!x.flags.length }
  ], 'Approve run', b => api('POST', '/api/runs/' + x.id + '/approve', { note: b.note, times: team.map(s => ({ emp_id: s.emp_id, joined_at: b['j_' + s.emp_id], left_at: b['l_' + s.emp_id] })) }), { ok: 'Run approved; cost version locked.' });
};
ACT.runReapprove = () => ask('Re-approve cost of ' + S.run.id, [{ k: 'reason', l: 'Reason for new cost version', req: true, w: 'w3' }], 'Create new approved version', b => api('POST', '/api/costing/runs/' + S.run.id + '/reapprove', b));
ACT.runAction = () => {
  const x = S.run, legs = x.legs.map(l => [l.seq, l.seq + ': ' + l.to_name]), ans = S.ref.inspection.answers;
  ask('Record progress on behalf of the driver', [
    { k: 'type', l: 'Action', t: 'select', o: [['readiness', 'Pre-trip inspection / readiness'], ['odometer', 'Odometer reading'], ['start', 'Start run'], ['arrive', 'Arrival at stop'], ['depart', 'Departure from stop'], ['collection', 'Collection (custody)'], ['handover', 'Handover (custody)'], ['complete', 'Complete run (post-trip)'], ['suspend', 'Suspend run']], req: true, blank: false },
    { k: 'at', l: 'Actual time', t: 'datetime', v: ES.localIso(Date.now()), req: true }, { k: 'reason', l: 'Why recorded in the ERP', req: true, help: 'e.g. driver phone failed; information received by radio' },
    { k: 'seq', l: 'Stop', t: 'select', o: legs }, { k: 'point', l: 'Odometer point', t: 'select', o: ['start', 'end'] }, { k: 'km', l: 'Odometer km', t: 'number' },
    { k: 'docRef', l: 'Custody document ref.' }, { k: 'releasingParty', l: 'Releasing party' }, { k: 'receivingParty', l: 'Receiving party' }, { k: 'witnessEmpId', l: 'Witness (team member)', t: 'select', o: x.staff.map(s => [s.emp_id, s.name]) }, { k: 'exception', l: 'Why the ID code was not scanned' },
    { t: 'html', html: '<h3>Inspection answers (readiness / completion)</h3>' + (S.ref.inspection.pretrip.concat(S.ref.inspection.posttrip.filter(i => !S.ref.inspection.pretrip.includes(i)))).map(i => `<label class="f" style="display:inline-flex;width:240px;margin:0 8px 6px 0">${E(i)}<select name="i_${E(i)}"><option value="">—</option>${ans.map(a => opt(a, T(a))).join('')}</select></label>`).join('') },
    { k: 'remarks', l: 'Remarks / defects / suspension reason', t: 'textarea', w: 'w3' }
  ], 'Record', b => {
    const items = {}; Object.keys(b).filter(k => k.startsWith('i_') && b[k]).forEach(k => items[k.slice(2)] = b[k]);
    const pl = { readiness: { items, remarks: b.remarks }, odometer: { point: b.point, km: b.km }, arrive: { seq: b.seq }, depart: { seq: b.seq }, collection: { seq: b.seq, docRef: b.docRef, releasingParty: b.releasingParty, receivingParty: b.receivingParty, idMethod: 'Documentary check with witness', witnessEmpId: b.witnessEmpId, exception: b.exception }, complete: { items, remarks: b.remarks }, suspend: { reason: b.remarks, category: 'Other' } };
    pl.handover = pl.collection; return api('POST', '/api/runs/' + x.id + '/action', { type: b.type, at: b.at, reason: b.reason, payload: pl[b.type] || {} });
  }, { intro: '<p class="note">Use only when the driver\'s phone is unavailable. The entry is recorded under your name, not as the driver, and appears in the audit trail. Identity verification without a scan requires a witness and an explanation. GPS is never fabricated.</p>' });
};

/* ======================================================================= MOBILE SYNC EXCEPTIONS */
PAGES.sync = async v => {
  const l = await api('GET', '/api/sync-exceptions');
  v.innerHTML = `<p class="note">Records sent by phones that the server refused (e.g. run cancelled or reassigned before the phone synchronised), or that are waiting for a retry. Nothing is lost: each record is kept here until a supervisor resolves it.</p>` + tbl([['Received', x => fdt(x.received_at)], ['Happened', x => fdt(x.original_at)], ['Employee', x => E(x.name || x.emp_id)], ['Type', 'type'], ['Run', x => x.run_id ? runLink(x.run_id) : '—'], ['Status', x => badge(x.status)], ['Reason', x => E(x.error || x.code || '')], ['Data', x => `<span class="small">${E(JSON.stringify(x.payload).slice(0, 160))}</span>`], ['', x => x.status === 'Rejected' && can('dispatch') && !ro() ? `<button class="btn sm" data-act="syncRes" data-id="${E(x.id)}">Resolve</button>` : '']], l, { empty: 'No sync exceptions.' });
};
ACT.syncRes = d => ask('Resolve mobile record', [{ k: 'resolution', l: 'Resolution (what was done with this information)', t: 'textarea', req: true, w: 'w3' }], 'Resolve', b => api('POST', '/api/sync-exceptions/' + d.id + '/resolve', b));

/* ======================================================================= RESOURCE CALENDAR (drag to reschedule) */
const CAL = { px: 60 };
PAGES.calendar = async v => {
  const day = S.calDay || today(), mode = S.calMode || 'vehicles';
  const d = await api('GET', '/api/calendar?' + qs({ from: day, to: day })); CAL.d = d;
  const a = d.from, b = d.to, W2 = 24 * CAL.px, x = t => Math.max(0, Math.min(W2, (t - a) / 3600e3 * CAL.px)), now = Date.now();
  const rows = mode === 'vehicles' ? d.vehicles.map(r => ({ id: r.id, label: `<b>${E(r.id)}</b> ${E(r.reg)}<br><span class="note">${E(r.category)} · ${E(r.power)}</span>${r.blocked || r.status !== 'Active' ? ' ' + badge('Blocked') : ''}`, blocked: r.blocked || r.status !== 'Active', kind: 'vehicle' })) : d.employees.map(e => ({ id: e.id, label: `<b>${E(e.name)}</b><br><span class="note">${E(e.roles.join(', '))}</span>`, kind: 'employee' }));
  const cls = bk => bk.ref_type === 'work_order' ? 's-mnt' : bk.ref_type === 'charging' ? 's-chg' : ['In Progress'].includes(bk.label.status) ? 's-act' : ['Completed', 'Approved', 'Closed'].includes(bk.label.status) ? 's-done' : ['Awaiting Acknowledgement', 'Suspended'].includes(bk.label.status) ? 's-warn' : 's-plan';
  const hours = [...Array(24).keys()];
  v.innerHTML = `<div class="bar"><button class="btn" data-act="calDay" data-n="-1">◀</button><input type="date" id="calD" value="${E(day)}"><button class="btn" data-act="calDay" data-n="1">▶</button><button class="btn" data-act="calDay" data-n="0">Today</button>
   <div class="chips">${[['vehicles', 'Vehicles'], ['employees', 'Staff']].map(m => `<span class="chip ${m[0] === mode ? 'on' : ''}" data-act="calMode" data-m="${m[0]}">${m[1]}</span>`).join('')}</div>
   <span class="legend"><span><i class="s-plan" style="border:0"></i>Planned/confirmed</span><span><i class="s-warn"></i>Awaiting ack.</span><span><i class="s-act"></i>In progress</span><span><i class="s-done"></i>Done</span><span><i class="s-mnt"></i>Maintenance</span><span><i class="s-chg"></i>Charging</span>${mode === 'employees' ? '<span><i class="sh"></i>Rostered shift</span>' : ''}</span></div>
  <p class="note">Drag a run sideways to change its time${mode === 'vehicles' ? ' or onto another vehicle to reassign it' : ' or onto another employee to swap the assignment'}. Every move is validated by the server; refused moves snap back with the reason.</p>
  <div class="tl"><div class="tlg" style="width:${200 + W2}px"><div class="trow tlhr"><div class="tlh c0">${mode === 'vehicles' ? 'Vehicle' : 'Employee'}</div><div class="tlh" style="position:relative;flex:0 0 ${W2}px">${hours.map(h => `<span class="hr" style="left:${h * CAL.px}px">${String(h).padStart(2, '0')}</span>`).join('')}</div></div>
  ${rows.map(r => {
    const bks = d.bookings.filter(bk => bk.kind === (mode === 'vehicles' ? 'vehicle' : 'employee') && bk.resource === r.id);
    const sh = mode === 'employees' ? d.shifts.filter(s => s.emp === r.id).map(s => `<div class="sh" style="left:${x(s.a)}px;width:${x(s.b) - x(s.a)}px"></div>`).join('') : '';
    const lv = mode === 'employees' && d.leave.some(l => l.emp_id === r.id) ? `<div class="bk s-leave" style="left:0;width:${W2}px">On leave</div>` : '';
    return `<div class="trow"><div class="rl">${r.label}</div><div class="row ${r.blocked ? 'blocked' : ''}" style="flex:0 0 ${W2}px" data-res="${E(r.id)}">${hours.map(h => `<span class="gl" style="left:${h * CAL.px}px"></span>`).join('')}${sh}${lv}${now > a && now < b ? `<span class="now" style="left:${x(now)}px"></span>` : ''}
     ${bks.map(bk => `<div class="bk ${cls(bk)}" style="left:${x(bk.start)}px;width:${Math.max(18, x(bk.end) - x(bk.start))}px" title="${E((bk.label.name || '') + ' ' + hm(bk.start) + '–' + hm(bk.end))}" ${bk.ref_type === 'run' && !['In Progress', 'Completed', 'Approved', 'Closed', 'Suspended'].includes(bk.label.status) && can('dispatch') && !ro() ? `data-drag="${E(bk.ref_id)}" data-start="${bk.start}"` : bk.ref_type === 'run' ? `data-open="${E(bk.ref_id)}"` : ''}><b>${E(bk.ref_type === 'run' ? bk.ref_id : bk.label.name || bk.ref_type)}</b><br>${hm(bk.start)}–${hm(bk.end)} ${E(bk.ref_type === 'run' ? (bk.label.case_id || bk.label.name || '') : '')}</div>`).join('')}</div></div>`;
  }).join('')}</div></div>`;
  $('#calD').onchange = e => { S.calDay = e.target.value; render(); };
  const first = d.bookings.length ? Math.min(...d.bookings.map(bk => bk.start)) : a + 7 * 3600e3; $('.tl').scrollLeft = Math.max(0, x(now > a && now < b ? now - 2 * 3600e3 : first) - 40);
  wireDrag(v, mode);
};
ACT.calDay = d => { S.calDay = +d.n === 0 ? today() : addD(S.calDay || today(), +d.n); render(); };
ACT.calMode = d => { S.calMode = d.m; render(); };
function wireDrag(v, mode) {
  v.querySelectorAll('[data-open]').forEach(el => el.onclick = () => go('#/operations/runs/' + el.dataset.open));
  v.querySelectorAll('[data-drag]').forEach(el => {
    el.addEventListener('pointerdown', ev => {
      ev.preventDefault(); el.setPointerCapture(ev.pointerId); const x0 = ev.clientX, left0 = parseFloat(el.style.left), row0 = el.parentElement; let moved = false, target = row0;
      el.classList.add('drag'); S.noLive = true;
      const mv = e2 => { const dx = e2.clientX - x0; if (Math.abs(dx) > 3) moved = true; el.style.left = Math.round((left0 + dx) / (CAL.px / 4)) * (CAL.px / 4) + 'px'; const under = document.elementsFromPoint(e2.clientX, e2.clientY).find(n => n.classList && n.classList.contains('row')); if (under && under !== target) { target.style.outline = ''; target = under; if (target !== row0) target.style.outline = '2px dashed var(--navy)'; else target.style.outline = ''; } };
      const up = async () => {
        el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.classList.remove('drag'); target.style.outline = ''; S.noLive = false;
        if (!moved && target === row0) { go('#/operations/runs/' + el.dataset.drag); return; }
        const start = CAL.d.from + parseFloat(el.style.left) / CAL.px * 3600e3, body = { start: ES.localIso(start), source: 'calendar' };
        if (target !== row0) { if (mode === 'vehicles') body.vehicleId = target.dataset.res; else { body.fromEmp = row0.dataset.res; body.toEmp = target.dataset.res; } }
        const runId = el.dataset.drag, needReason = true;
        ask('Confirm change to run ' + runId, [{ t: 'html', html: `<p>New start ${E(body.start.replace('T', ' '))}${body.vehicleId ? ' · vehicle ' + E(body.vehicleId) : ''}${body.toEmp ? ' · ' + E(empName(body.fromEmp)) + ' → ' + E(empName(body.toEmp)) : ''}</p>` }, { k: 'reason', l: 'Reason for the change', req: needReason, w: 'w3' }], 'Apply change', b => api('POST', '/api/runs/' + runId + '/reschedule', Object.assign(body, b)), { ok: 'Run updated. Affected staff must re-acknowledge.', done: () => { toast('Run updated. Staff notified to re-acknowledge.'); refresh(); } });
        $('#modal').addEventListener('click', e => { if (e.target.dataset && e.target.dataset.act === 'closeModal') refresh(); }, { once: true });
      };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
    });
  });
}

/* ======================================================================= LIVE TRACKING (schematic map from real positions) */
PAGES.tracking = async v => {
  const d = await api('GET', '/api/tracking'); const pts = d.geofences.concat(d.vehicles.filter(x => x.position && x.position.lat != null).map(x => x.position));
  const lat = pts.map(p => p.lat), lng = pts.map(p => p.lng), la0 = Math.min(...lat) - 0.03, la1 = Math.max(...lat) + 0.03, lo0 = Math.min(...lng) - 0.03, lo1 = Math.max(...lng) + 0.03;
  const W2 = 900, H = Math.round(W2 * (la1 - la0) / (lo1 - lo0)), X = g => (g - lo0) / (lo1 - lo0) * W2, Y = g => H - (g - la0) / (la1 - la0) * H;
  const col = k => ({ 'GPS live': '#1d7a46', 'GPS stale': '#9a5b00', 'Manual confirmation': '#5a6577' }[k] || '#5a6577');
  v.innerHTML = `<p class="note">Positions come only from the assigned driver's primary device while a run is in progress (live = received in the last 3 minutes). Where no GPS exists the last manually confirmed location is shown and labelled. Nothing is simulated.</p>
  <div class="grid g2"><div class="mapw"><svg viewBox="0 0 ${W2} ${H}" role="img" aria-label="Vehicle positions">
   ${d.geofences.map(g => `<g><circle cx="${X(g.lng)}" cy="${Y(g.lat)}" r="4" fill="#9fb0c8"/><text x="${X(g.lng) + 6}" y="${Y(g.lat) + 4}" font-size="11" fill="#5a6577">${E(g.name)}</text></g>`).join('')}
   ${d.vehicles.filter(x => x.position && x.position.lat != null).map(x => `<g><circle cx="${X(x.position.lng)}" cy="${Y(x.position.lat)}" r="9" fill="${col(x.position.kind)}" stroke="#fff" stroke-width="2"/><text x="${X(x.position.lng) + 12}" y="${Y(x.position.lat) - 8}" font-size="13" font-weight="700" fill="#10264a">${E(x.id)}</text></g>`).join('')}</svg></div>
  <div>${tbl([['Vehicle', x => vehLink(x.id)], ['Run', x => x.run ? runLink(x.run.id) : '—'], ['Position', x => x.position ? badge(x.position.kind) : '—'], ['Last update', x => x.position && x.position.at ? ES.ago(x.position.at) + ' ago' : '—'], ['Where', x => E(x.position && (x.position.src) || '—')]], d.vehicles)}</div></div>`;
};

window.addEventListener("DOMContentLoaded", boot);

/* ======================================================================= FUNERAL STATUS (overview of every case + QC steps at the P.A.S morgue) */
const fsBar = st => `<div class="fsbar" title="${E(st.label || '')}">${st.stages.filter(x => x.n > 0).map(x => `<i class="${x.na ? 'na' : x.skipped ? 'skip' : x.n === st.stage ? 'cur' : x.at ? 'done' : ''}" title="${E((FS_LABEL[x.n] || '') + (x.at ? ' · ' + fdt(x.at) : x.skipped ? ' · not recorded' : x.na ? ' · not applicable' : ''))}"></i>`).join('')}</div>`;
let FS_LABEL = {};
PAGES.status = async v => {
  const q = S.fsQ || {}, d = await api('GET', '/api/funeral-status?' + qs(q)); FS_LABEL = Object.fromEntries(d.stages.map(x => [x.n, x.label]));
  const since = t => { if (!t) return ''; const m = Math.round((d.now - t) / 60e3); return m < 60 ? m + ' min' : m < 48 * 60 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
  v.innerHTML = `<div class="bar"><span class="note">Where every deceased is, from the call to the burial or cremation. Live — updates automatically.</span><span class="sp"></span>
    <label class="f" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="fsAll" ${q.all ? 'checked' : ''}> Include older completed cases</label></div>
  <div class="fscount">${d.counts.map(c => `<button class="fsc ${String(q.stage) === String(c.n) ? 'on' : ''} ${c.n === 8 ? 'end' : ''}" data-act="fsStage" data-n="${c.n}" title="${E(c.label)}"><b>${c.count}</b><span>${c.n ? c.n + '. ' : ''}${E(c.short)}</span></button>`).join('')}</div>
  ${q.stage != null && q.stage !== '' ? `<p class="note">Showing stage ${E(q.stage)} only · <a href="#" data-act="fsStage" data-n="">show all stages</a></p>` : ''}
  ${tbl([['Case', x => `<b>${E(x.id)}</b><div class="small muted">${E(x.service_type)}</div>`], can('deceased.read') && ['Deceased', x => E(x.deceased)], ['Funeral', x => x.funeral_at ? fdt(x.funeral_at) : '—'], ['Progress', x => fsBar(x) + `<div class="small muted">${x.stage}/8</div>`], ['Current stage', x => `<b>${E(x.label)}</b><div class="small muted">${x.since ? 'since ' + fdt(x.since) + ' (' + since(x.since) + ')' : ''}</div>${x.skipped.length ? `<div class="small" style="color:var(--bad)">Not recorded: ${x.skipped.map(k => E((d.stages.find(s => s.key === k) || {}).short || k)).join(', ')}</div>` : ''}`], ['Next', x => E(x.next || '—')]].filter(Boolean), d.cases, { go: x => '#/operations/cases/' + encodeURIComponent(x.id), empty: 'No case at this stage.' })}
  <div class="legend" style="margin-top:8px"><span><i class="fsl done"></i>Done</span><span><i class="fsl cur"></i>Current stage</span><span><i class="fsl skip"></i>Passed with no record</span><span><i class="fsl na"></i>Not applicable</span><span><i class="fsl"></i>To come</span></div>`;
  $('#fsAll').onchange = e => { S.fsQ = Object.assign({}, q, { all: e.target.checked ? 1 : '' }); render(); };
};
ACT.fsStage = d => { const q = S.fsQ || {}; S.fsQ = Object.assign({}, q, { stage: d.n === '' || String(q.stage) === String(d.n) ? '' : d.n }); render(); };
async function caseStatusPanel(id) {
  const el = $('#fsPanel'); if (!el) return;
  let st; try { st = await api('GET', '/api/cases/' + encodeURIComponent(id) + '/status'); } catch (e) { el.innerHTML = ''; return; }
  S.fs = st; FS_LABEL = Object.fromEntries(st.stages.map(x => [x.n, x.label]));
  const w = can('morgue.write') && !ro(), has = k => st.morgue.some(x => x.kind === k), act = (a, l, cls) => `<button class="btn sm ${cls || ''}" data-act="${a}">${E(l)}</button>`;
  // the server says which QC steps apply to this service and can be recorded now (a "Collection only" service has no QC preparation)
  const QB = { pre_release: ['qcPreRelease', 'QC 3 — pre-release check', 'pri'], checkin: ['qcCheckin', 'QC check-in', 'pri'], prep_approved: ['qcPrep', 'Approve preparation checklist', 'pri'], ready: ['qcReady', 'Complete QC checklist', 'pri'], cold_room: ['qcCold', has('cold_room') ? 'Move in cold room' : 'Place in cold room'], released: ['qcRelease', st.collectionOnly ? 'Release to the family or funeral home' : 'Release to transfer team', st.collectionOnly ? 'pri' : ''] };
  const btn = w ? (st.actions || []).map(a => QB[a] ? act(QB[a][0], T(QB[a][1]), QB[a][2]) : '').join('') : '';
  el.innerHTML = `<div class="panel" style="margin-bottom:12px"><div class="bar" style="margin-bottom:6px"><h3 style="margin:0">Funeral status</h3><b>${E(st.label)}</b>${st.since ? `<span class="note">since ${fdt(st.since)}</span>` : ''}<span class="sp"></span>${btn}</div>
   ${fsBar(st)}<ol class="fst">${st.stages.filter(x => x.n > 0).map(x => `<li class="${x.na ? 'na' : x.skipped ? 'skip' : x.n === st.stage ? 'cur' : x.at ? 'done' : ''}"><b>${x.n}. ${E(x.label)}</b> <span class="small muted">${x.at ? fdt(x.at) : x.skipped ? E(T('not recorded')) : x.na ? E(T('not applicable to this service')) : ''}</span>${x.info ? `<div class="small">${E(x.info)}</div>` : ''}</li>`).join('')}</ol>
   ${st.next ? `<p class="note">Next: ${E(st.next)}</p>` : ''}
   ${st.morgue.length ? `<details><summary class="small">QC records (${st.morgue.length})</summary>${tbl([['When', x => fdt(x.at)], ['Step', x => E(x.kind)], ['By', 'username'], ['Details', x => E([x.data.place, x.data.embalmer && 'embalmer ' + x.data.embalmer, x.data.to && 'to ' + x.data.to, x.data.idVerified === false && 'identity not scanned', (x.data.missing || []).length && 'open items: ' + x.data.missing.join('; ')].filter(Boolean).join(' · '))], ['Note', x => E(x.note || '')]], st.morgue)}</details>` : ''}</div>`;
}
function qcAsk(title, action, extra, list, intro) {
  const items = list || [];
  ask(title + ' — ' + S.case.id, extra.concat(items.length ? [{ t: 'html', html: '<b class="small">Checklist</b>' }] : []).concat(items.map((it, i) => ({ k: 'c' + i, l: it, t: 'check', w: 'w3' }))).concat([{ k: 'note', l: items.length ? 'Note (required if an item is not ticked)' : 'Note', t: 'textarea', w: 'w3' }]), 'Save',
    v => { const b = { action, note: v.note || undefined, checklist: Object.fromEntries(items.map((it, i) => [it, !!v['c' + i]])) }; extra.forEach(f => { if (f.k) b[f.k] = v[f.k]; }); return api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/qc', b); },
    { intro: intro ? '<p class="note">' + intro + '</p>' : '', ok: 'Saved.' });
}
ACT.qcCheckin = () => qcAsk('QC check-in at the morgue', 'checkin', [{ k: 'idCode', l: 'Identity code on the tag (scan or type)', help: 'Must match the case\'s internal ID code. Leave empty only if the tag cannot be read, and explain in the note.' }], S.fs.checklists.checkin, 'Check the identity tag and the fiche de morgue before accepting the body.');
ACT.qcPrep = () => qcAsk('Approve preparation checklist', 'prep_approved', [{ k: 'embalmer', l: 'Embalmer', req: true }, { k: 'embalming', l: 'Embalming to be done', t: 'check' }], S.fs.checklists.prep);
ACT.qcReady = () => qcAsk('Complete QC checklist — body ready', 'ready', [], S.fs.checklists.ready, 'Confirm the preparation was done as the fiche de morgue instructs.');
ACT.qcCold = () => qcAsk('Cold room', 'cold_room', [{ k: 'place', l: 'Cold room place (e.g. CR-1 / tray 4)', req: true }], []);
ACT.qcRelease = () => S.fs.collectionOnly ? qcAsk(T('Release to the family or funeral home'), 'released', [{ k: 'to', l: 'Released to (family member or funeral home)', req: true }], [], 'Collection-only service: the body leaves the morgue with the family or the next funeral home. This completes the service.')
  : qcAsk('Release to the transfer team', 'released', [{ k: 'to', l: 'Released to (team leader or hearse driver)', req: true }], [], 'The hearse can then collect the body. A vehicle cannot collect a checked-in body before the QC checklist is completed.');

/* ======================================================================= INTAKE AND SALES OPERATION (the client's mind map: platform → sales lists → QC transfer) */
const placeOpts = () => (S.ref.locations || []).filter(l => !['Branch', 'Base', 'Vehicle servicing centre', 'EV charging station'].includes(l.type) && !l.retired).map(l => [l.id, l.name + ' · ' + l.type]);
const morgueOpts = () => (S.ref.locations || []).filter(l => l.type === 'Funeral home').map(l => [l.id, l.name]);
/* The telephonist's call sheet ("Attendance by telephonist"), same sections as the paper form. Used to register a call and to amend it later. */
function callFields(sh, o, c) {
  sh = sh || {}; c = c || {}; const O = S.callOpt || {}, H = t => ({ t: 'html', w: 'w3', html: `<h4 style="margin:12px 0 2px;border-bottom:1px solid var(--line);padding-bottom:3px">${E(t)}</h4>` });
  return [
    H('Call'), { k: 'shift', l: 'Day / night', t: 'select', o: O.shift || ['Day', 'Night'], v: sh.shift, help: 'Filled from the time if left empty' }, { k: 'call_at', l: 'Date and time of the call', t: 'datetime', v: ES.localIso(sh.call_at || Date.now()), req: true },
    { k: 'telephonist', l: 'Name of telephonist', v: sh.telephonist || (S.me.employee ? S.me.employee.name : S.me.username) }, { k: 'coordinator', l: 'Name of coordinator informed', t: 'select', o: O.coordinators || [], v: sh.coordinator }, { k: 'coordinator_at', l: 'Time coordinator informed (HH:MM)', v: sh.coordinator_at }, { k: 'call_source', l: 'Call received by', t: 'select', o: O.call_source || [], v: sh.call_source, help: 'Platform 08:30–16:30, otherwise myT' },
    H('Deceased person'), !o.edit && { k: 'not_yet_deceased', l: 'Not yet deceased (enquiry / pre-arrangement)', t: 'check', w: 'w3' },
    { k: 'deceased', l: 'Name of deceased person', v: c.deceased, req: !!o.edit, w: 'w2' }, { k: 'maiden_name', l: 'Maiden name', v: sh.maiden_name }, { k: 'nic', l: 'NIC of deceased person', v: sh.nic, help: '14 characters, e.g. A0101601234567' },
    { k: 'dod', l: 'Date of death', t: 'date', v: c.dod }, { k: 'cause', l: 'Cause of death', t: 'select', o: O.cause || [], v: sh.cause }, { k: 'deceased_address', l: 'Address of deceased person', v: sh.deceased_address, w: 'w3' },
    H('Contact person'), { k: 'contact_name', l: 'Contact person', v: sh.contact_name, req: !sh.no_caller }, { k: 'tel1', l: 'Tel 1', v: sh.tel1, req: !sh.no_caller }, { k: 'tel2', l: 'Tel 2', v: sh.tel2 }, { k: 'tel_more', l: 'Other numbers', v: sh.tel_more, help: 'Separate with commas' },
    { k: 'contact_address', l: 'Address of contact', v: sh.contact_address, w: 'w2' }, { k: 'relationship', l: 'Subscriber relationship with deceased', t: 'select', o: O.relationship || [], v: sh.relationship },
    H('Client'), { k: 'fs_number', l: 'FS number (funeral scheme)', v: sh.fs_number, help: 'Fills the scheme details below when found' }, !o.edit && { k: 'client_type', l: 'Otherwise', t: 'select', o: [['Invoice', 'Invoice'], ['Quotation', 'Quotation'], ['Repatriation', 'Repatriation']] },
    H('Place of death'), { k: 'death_place', l: 'In or outside Mauritius', t: 'select', o: O.death_place || [], v: sh.death_place }, { k: 'death_country', l: 'Country (outside Mauritius)', v: sh.death_country }, { k: 'repatriation_detail', l: 'Repatriation details', v: sh.repatriation_detail }, { k: 'place_kind', l: 'Residence / hospital / clinic / home of rest', t: 'select', o: O.place_kind || [], v: sh.place_kind }, { k: 'place_detail', l: 'Details (ward, room, directions)', v: sh.place_detail, w: 'w2' },
    { k: 'loc_deceased', l: 'Hospital / clinic / home of rest from the list', t: 'select', o: placeOpts(), v: c.loc_deceased, w: 'w2', help: 'For a residence leave this empty: type the address under "Address of deceased person". The map position is obtained afterwards (the family shares it from a link, or the SFR on arrival).' },
    { k: 'doctor_kind', l: 'Doctor', t: 'select', o: O.doctor_kind || [], v: sh.doctor_kind }, { k: 'doctor_name', l: 'Doctor name', v: sh.doctor_name },
    H('Funeral scheme members'), { k: 'scheme_entry', l: 'Date of entry', t: 'date', v: sh.scheme_entry }, { k: 'scheme_plan', l: 'Plan', t: 'select', o: O.plans || [], v: sh.scheme_plan }, { k: 'scheme_effective', l: 'Effective date', t: 'date', v: sh.scheme_effective },
    { k: 'scheme_arrears', l: 'Arrears (Rs)', v: sh.scheme_arrears }, { k: 'scheme_next_payment', l: 'Next payment', t: 'date', v: sh.scheme_next_payment }, { k: 'scheme_payment_mode', l: 'Payment mode', t: 'select', o: O.scheme_payment_mode || [], v: sh.scheme_payment_mode },
    { k: 'scheme_member', l: 'Scheme member who passed away', v: sh.scheme_member, w: 'w2' }, { k: 'scheme_comment', l: 'Comment', v: sh.scheme_comment, w: 'w3' },
    !o.edit && H('For Sales Operation'), !o.edit && { k: 'branch_id', l: 'Branch', t: 'select', o: (S.ref.branches || []).map(b => [b.id, b.name]), req: true, v: (S.ref.branches[0] || {}).id }, !o.edit && { k: 'notes', l: 'Notes for Sales', t: 'textarea', w: 'w3' }
  ].filter(Boolean);
}
async function callOptions() { if (!S.callOpt) S.callOpt = await api('GET', '/api/intake/options').catch(() => ({})); return S.callOpt; }
/* When an FS number is typed, the scheme part of the sheet is filled from the contract system (the telephonist can still change it). */
function watchFs(form) {
  const f = form.querySelector('[name=fs_number]'); if (!f) return; let last = '';
  f.addEventListener('change', async () => { const no = f.value.trim(); if (!no || no === last) return; last = no; let r; try { r = await api('GET', '/api/intake/scheme/' + encodeURIComponent(no)); } catch (e) { return; }
    let note = form.querySelector('.fsnote'); if (!note) { note = document.createElement('span'); note.className = 'note fsnote'; f.parentNode.appendChild(note); }
    if (!r.found) { note.innerHTML = '<span style="color:var(--bad)">Not found in the contract system — Sales will check.</span>'; return; }
    note.textContent = 'Found: ' + r.plan + ' · ' + r.status + ' · ' + r.holder; const plan = form.querySelector('[name=scheme_plan]'); if (plan && !plan.value) { if (![...plan.options].some(o => o.value === r.plan)) plan.add(new Option(r.plan, r.plan)); plan.value = r.plan; } });
}
const clean = b => { Object.keys(b).forEach(k => { if (b[k] === '' || b[k] === false) delete b[k]; }); return b; };
PAGES.intake = async v => {
  await callOptions(); const mine = await api('GET', '/api/sales').catch(() => ({ cases: [] }));
  v.innerHTML = `<div class="panel"><div class="bar" style="margin-bottom:4px"><h3 style="margin:0">Attendance by telephonist</h3><span class="note">Sales Operation is alerted as soon as the call is registered. Everything can be corrected later from the case.</span></div>
   <form id="callF">${fields(callFields({}, {}))}<p class="err" id="callErr"></p><div class="bar"><button class="btn pri">Register the call</button></div></form></div>
   <div class="panel" style="margin-top:12px"><h3>Recent calls</h3>${tbl([['Case', x => `<b>${E(x.id)}</b>`], ['Received', x => fdt(x.registered)], ['Contact', 'caller'], ['Place', x => E(x.place || '—')], ['Sorted as', x => x.client_type ? E(x.client_type) : badge('Pending')], ['SFR', x => E(x.sfr || '—')]], (mine.cases || []).slice(0, 15), { go: x => '#/operations/cases/' + x.id, empty: 'No recent call.' })}</div>`;
  watchFs($('#callF'));
  $('#callF').onsubmit = async ev => { ev.preventDefault(); const b = clean(readForm(ev.target)); const btn = ev.target.querySelector('button.pri'); btn.disabled = true; try { const r = await api('POST', '/api/intake', b); toast('Call registered: ' + r.id + ' — Sales Operation alerted.'); go('#/operations/cases/' + r.id); } catch (e) { $('#callErr').textContent = errText(e); btn.disabled = false; } };
};
ACT.locAsk = async () => { try { const r = await api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/location-request');
  openModal('Ask the family for their location', `<p>Send this message to the contact person. When they open the link and tap <b>Share my location</b>, the place is pinned on this case and you are notified. The link works for 48 hours, once.</p>
   <div class="panel" style="margin:10px 0"><span class="small">${E(r.text)}</span></div>
   <div class="bar">${r.whatsapp ? `<a class="btn pri" href="${E(r.whatsapp)}" target="_blank" rel="noopener">Open WhatsApp with this message</a>` : '<span class="note">No phone number on the call sheet.</span>'}${r.sms ? `<a class="btn" href="${E(r.sms)}">Send by SMS</a>` : ''}<button class="btn" data-act="locCopy" data-u="${E(r.text)}">Copy message</button><button class="btn" data-act="closeModal">Close</button></div>`);
  refresh(); } catch (e) { fail(e); } };
ACT.locCopy = d => { try { navigator.clipboard.writeText(d.u); toast('Message copied.'); } catch (e) { toast('Select and copy the message above.', true); } };
ACT.locPaste = () => ask('Pin the place of death — ' + S.case.id, [{ k: 'map', l: 'Google Maps link (e.g. the pin the family sent on WhatsApp) or "latitude, longitude"', req: true, w: 'w3' }], 'Pin on the map', b => api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/place', b), { ok: 'Place pinned.' });
ACT.callEdit = async () => { await callOptions(); const s = S.intake;
  ask('Amend call sheet — ' + S.case.id, callFields(s.sheet || {}, { edit: true }, { deceased: s.deceased, dod: s.dod, loc_deceased: s.loc_deceased }).concat([{ k: 'reason', l: 'Reason for the change (kept in the history)', req: true, w: 'w3' }]), 'Save changes',
    b => api('PATCH', '/api/cases/' + encodeURIComponent(S.case.id) + '/call', b), { done: r => { toast(r.changed && r.changed.length ? 'Updated: ' + r.changed.join(', ') : 'Nothing changed.'); refresh(); } });
  watchFs($('#askF')); };
function sheetView(s) {
  const sh = s.sheet; if (!sh) return '<p class="note">No call sheet (case created before the intake process).</p>';
  const L = (k, v) => v ? [k, E(v)] : null, d = x => x ? fd(x) : null;
  return `<div class="grid g3" style="gap:10px">
   <div>${kv([L('Call', fdt(sh.call_at) + ' · ' + (sh.shift || '') + (sh.call_source ? ' · ' + sh.call_source : '')), L('Telephonist', sh.telephonist), L('Coordinator', [sh.coordinator, sh.coordinator_at].filter(Boolean).join(' at '))].filter(Boolean))}</div>
   <div>${kv([L('Maiden name', sh.maiden_name), L('NIC', sh.nic), L('Cause of death', sh.cause), L('Address of deceased', sh.deceased_address), L('Place of death', [sh.death_place === 'Outside Mauritius' ? 'Outside Mauritius — ' + (sh.death_country || 'country to confirm') : sh.place_kind, sh.place_detail].filter(Boolean).join(' · ')), L('Repatriation', sh.repatriation_detail), L('Doctor', [sh.doctor_kind, sh.doctor_name].filter(Boolean).join(' · '))].filter(Boolean))}</div>
   <div>${kv([L('Contact', [sh.contact_name, sh.relationship].filter(Boolean).join(' · ')), sh.no_caller && !sh.tel1 && ['Contact', E('Caller gave no name or number (see notes)')], sh.tel1 && ['Tel', [sh.tel1, sh.tel2].filter(Boolean).map(t => `<a href="tel:${E(t)}">${E(t)}</a>`).join(' · ') + (sh.tel_more ? ' · ' + E(sh.tel_more) : '')], L('Address of contact', sh.contact_address), L('FS number', sh.fs_number ? sh.fs_number + (s.fs_unverified ? ' (not found in the contract system)' : '') : null),
     L('Scheme member', sh.scheme_member), L('Scheme', [sh.scheme_plan, sh.scheme_entry && 'entry ' + d(sh.scheme_entry), sh.scheme_effective && 'effective ' + d(sh.scheme_effective), sh.scheme_arrears && 'arrears Rs ' + sh.scheme_arrears, sh.scheme_next_payment && 'next payment ' + d(sh.scheme_next_payment), sh.scheme_payment_mode, sh.scheme_comment].filter(Boolean).join(' · '))].filter(Boolean))}</div></div>`;
}
PAGES.sales = async v => {
  const q = S.salesQ || {}, d = await api('GET', '/api/sales' + (q.type != null ? '?type=' + encodeURIComponent(q.type) : ''));
  v.innerHTML = `<p class="note">Every new case from the platform, sorted by client type — one list per team (these replace the WhatsApp groups). Live.</p>
  <div class="fscount">${[{ key: null, label: 'All', count: d.groups.reduce((t, g) => t + g.count, 0) }].concat(d.groups).map(g => `<button class="fsc ${String(q.type) === String(g.key) || (q.type == null && g.key == null) ? 'on' : ''}" data-act="salesType" data-k="${g.key == null ? '*' : E(g.key)}"><b>${g.count}</b><span>${E(g.label)}</span></button>`).join('')}</div>
  ${tbl([['Case', x => `<b>${E(x.id)}</b><div class="small muted">${fdt(x.registered)}</div>`], can('deceased.read') && ['Deceased', x => E(x.deceased)], ['Place', x => E(x.place || '—')], ['Caller', 'caller'], ['Client type', x => x.client_type ? E(d.labels[x.client_type] || x.client_type) : badge('To sort')], ['Status', x => badge(intakeBadge(x.intake_status, !!x.sfr))], ['SFR', x => E(x.sfr || '—') + (x.sfr_in ? `<div class="small muted">at the place since ${hm(x.sfr_in)}</div>` : '')], ['Transfer', x => E(x.transfer || '—')]].filter(Boolean), d.cases, { go: x => '#/operations/cases/' + x.id, empty: 'No case in this list.' })}`;
};
ACT.salesType = d => { S.salesQ = { type: d.k === '*' ? null : d.k }; render(); };
PAGES.transfers = async v => {
  const list = await api('GET', '/api/transfers');
  v.innerHTML = `<p class="note">Transfer vehicles requested by Sales Operation. Allocate a vehicle and team; the team acknowledges on the phone, and the sales officer and the SFR see who is coming and when.</p>
  ${tbl([['Case', x => `<b>${E(x.case_id)}</b>`], ['From → to', x => E(x.from_name) + ' → ' + E(x.to_name)], ['Wanted at the place', x => fdt(x.wanted_at)], ['Requested', x => E(x.requested_by) + ' <span class="note">' + fdt(x.requested_at) + '</span>' + (x.note ? `<div class="small">${E(x.note)}</div>` : '')], ['Status', x => badge(x.status === 'Requested' ? 'Pending' : x.status === 'Allocated' ? 'Confirmed' : x.status) + ' ' + E(x.status)],
    ['Team', x => x.run ? `${runLink(x.run.id)} · ${E(x.run.vehicle_id)}<div class="small">${x.run.team.map(t => E(t.name) + (t.ack_at ? ' ✓' : '')).join(', ')}</div><div class="small muted">expected ${hm(x.run.expected_at)}${x.run.time_in ? ' · arrived ' + hm(x.run.time_in) : ''}</div>` : '—'],
    ['', x => x.status === 'Requested' && can('transfer.allocate') && !ro() ? `<button class="btn sm pri" data-act="trAllocate" data-id="${E(x.id)}" data-case="${E(x.case_id)}">Allocate team</button>` : '']], list, { empty: 'No transfer request.' })}`;
};
ACT.trAllocate = async d => {
  try {
    const c = await api('GET', '/api/transfers/' + encodeURIComponent(d.id) + '/candidates');
    const lab = (x, ok, why) => x.name ? x.name + (ok ? '' : ' — NOT AVAILABLE: ' + (why || []).join('; ')) : x.id + ' ' + x.reg + ' · ' + x.category + (ok ? '' : ' — NOT AVAILABLE: ' + (why || []).join('; '));
    const vs = c.vehicles.map(x => [x.id, lab(x, x.eligible, x.blocks)]), dr = c.staff.filter(x => (x.roles || []).includes('Driver')).map(x => [x.id, lab(x, x.driverEligible, x.driverBlocks)]), as = c.staff.map(x => [x.id, lab(x, x.staffEligible, x.staffBlocks)]);
    ask('Allocate transfer team — ' + d.case, [{ k: 'vehicle_id', l: 'Vehicle', t: 'select', o: vs, req: true, w: 'w3' }, { k: 'driver_id', l: 'Driver', t: 'select', o: dr, req: true, w: 'w3' }, { k: 'a1', l: 'Assistant', t: 'select', o: as, w: 'w3' }, { k: 'a2', l: 'Second assistant (optional)', t: 'select', o: as, w: 'w3' }], 'Allocate',
      b => api('POST', '/api/transfers/' + encodeURIComponent(d.id) + '/allocate', { vehicle_id: b.vehicle_id, driver_id: b.driver_id, assistants: [b.a1, b.a2].filter(Boolean) }), { intro: `<p class="note">The team leaves at ${fdt(c.planned_start)} to arrive at the time asked. Available resources are listed first; the server re-checks every control.</p>`, done: r => { toast('Allocated: ' + r.message); refresh(); } });
  } catch (e) { fail(e); }
};
/* Intake badge: "Assigned" in the data means sorted to a team; say whether the SFR is there yet. */
const intakeBadge = (st, hasSfr) => st === 'Active' ? 'Active' : st === 'Assigned' ? (hasSfr ? 'SFR assigned' : 'Sorted') : 'New';
async function caseIntakePanel(id) {
  const el = $('#inPanel'); if (!el) return; let s; try { s = await api('GET', '/api/cases/' + encodeURIComponent(id) + '/intake'); } catch (e) { el.innerHTML = ''; return; }
  S.intake = s; const w = !ro(), open = s.transfers.find(t => ['Requested', 'Allocated'].includes(t.status)), act = (a, l, cls) => `<button class="btn sm ${cls || ''}" data-act="${a}">${E(l)}</button>`;
  const btns = [(can('intake.write') || can('sales.write')) && w && s.sheet && act('callEdit', 'Amend call sheet'), can('sales.write') && w && act('inSort', s.client_type ? 'Change client type' : 'Sort case', s.client_type ? '' : 'pri'), can('sfr.assign') && w && act('inAssignSfr', s.sfr ? 'Change SFR' : 'Assign SFR', s.sfr ? '' : 'pri'), can('sales.write') && w && s.intake_status !== 'Active' && s.client_type && act('inActivate', 'Activate case', 'pri'), can('sales.write') && w && s.intake_status === 'Active' && !open && act('inTransfer', 'Request transfer vehicle', 'pri')].filter(Boolean).join('');
  el.innerHTML = `<div class="panel" style="margin-bottom:12px"><div class="bar" style="margin-bottom:6px"><h3 style="margin:0">Intake & sales</h3>${badge(intakeBadge(s.intake_status, !!s.sfr))}<span class="note">${E(s.client_label)}</span><span class="sp"></span>${btns}</div>
   ${s.pinned ? '' : `<div class="iss warn" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span><b>Place of death not on the map yet</b> — needed before the transfer can be requested.${s.link_open ? ' A location link was sent to the family; waiting for them.' : ''}</span><span class="sp"></span>${(can('intake.write') || can('sales.write')) && w ? act('locAsk', s.link_open ? 'Send the link again' : 'Ask the family to share their location', 'pri') + act('locPaste', 'Paste a map link') : ''}</div>`}
   ${s.fs_unverified ? '<div class="iss warn">The FS number on the call sheet was not found in the contract system. Check it with the family.</div>' : ''}
   ${kv([['Caller', E([s.caller.name, s.caller.relation].filter(Boolean).join(' · ')) + (s.caller.phone ? ` · <a href="tel:${E(s.caller.phone)}">${E(s.caller.phone)}</a>` : '')], s.address && ['Address / directions', E(s.address)], ['Funeral representative (SFR)', E(s.sfr ? s.sfr.name : '— not assigned')], ['Sorted by', E(s.sales_by || '—')], ['Activated', s.activated_at ? fdt(s.activated_at) + ' by ' + E(s.activated_by) : '—']].filter(Boolean))}
   <details ${s.intake_status === 'Active' ? '' : 'open'}><summary style="cursor:pointer;margin-top:8px"><b>Call sheet</b> <span class="note">(attendance by telephonist)</span></summary>${sheetView(s)}</details>
   <h4 style="margin:10px 0 4px">Transfer to the morgue</h4>${tbl([['Requested', t => fdt(t.requested_at) + ' · ' + E(t.requested_by)], ['From → to', t => E(t.from_name) + ' → ' + E(t.to_name)], ['Wanted', t => fdt(t.wanted_at)], ['Status', t => E(t.status)], ['Team', t => t.run ? runLink(t.run.id) + ' · ' + E(t.run.vehicle_id) + '<div class="small">' + t.run.team.map(x => E(x.name) + (x.ack_at ? ' ✓' : ' (not yet acknowledged)')).join(', ') + '</div>' : '—'], ['Team time-in / out at the place', t => t.run ? (t.run.time_in ? hm(t.run.time_in) : 'expected ' + hm(t.run.expected_at)) + ' / ' + (t.run.time_out ? hm(t.run.time_out) : '—') : '—']], s.transfers, { empty: 'No transfer requested yet.' })}
   <h4 style="margin:10px 0 4px">SFR at the place of death</h4>${tbl([['SFR', 'name'], ['Time-in', v => fdt(v.time_in) + (v.in_dist_m != null && v.in_dist_m > 1000 ? ' <span class="b bad">' + (v.in_dist_m / 1000).toFixed(1) + ' km away</span>' : '')], ['Time-out', v => v.time_out ? fdt(v.time_out) : '—']], s.visits, { empty: 'The SFR has not recorded a time-in yet.' })}</div>`;
}
ACT.inSort = async () => { const s = S.intake, canSfr = can('sfr.assign'); let sfrs = []; if (canSfr) try { sfrs = await api('GET', '/api/sfrs'); } catch (e) { }
  ask('Sort case ' + S.case.id, [{ k: 'client_type', l: 'Client type (decides which team list it goes to)', t: 'select', o: s.types.map(t => [t, s.labels[t]]), v: s.client_type, req: true, w: 'w3' }, canSfr && { k: 'sfr_id', l: 'Funeral representative (SFR)', t: 'select', o: sfrs.map(x => [x.id, x.name + ' · ' + x.open + ' open case(s)']), v: s.sfr && s.sfr.id, w: 'w3' }, { k: 'contract_no', l: 'Contract number', v: S.case.contract_no || '' }, { k: 'note', l: 'Note', t: 'textarea', w: 'w3' }].filter(Boolean), 'Save',
    b => { if (!b.sfr_id) delete b.sfr_id; return api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/sort', b); }, { ok: canSfr ? 'Sorted.' : 'Sorted — the coordinator is asked to assign the SFR.' }); };
ACT.inAssignSfr = async () => { const s = S.intake; let sfrs = []; try { sfrs = await api('GET', '/api/sfrs'); } catch (e) { }
  ask((s.sfr ? 'Change the SFR — ' : 'Assign the SFR — ') + S.case.id, [{ k: 'sfr_id', l: 'Funeral representative (SFR)', t: 'select', o: sfrs.map(x => [x.id, x.name + ' · ' + x.open + ' open case(s)']), v: s.sfr && s.sfr.id, req: true, w: 'w3' }, { k: 'note', l: 'Note', t: 'textarea', w: 'w3' }], 'Assign',
    b => api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/assign-sfr', b), { ok: 'Assigned — the SFR is notified.' }); };
ACT.inActivate = () => ask('Activate case ' + S.case.id, [{ k: 'service_type', l: 'Service', t: 'select', o: ['Burial', 'Cremation', 'Repatriation', 'Collection only'], v: S.case.service_type !== 'To be confirmed' ? S.case.service_type : '', req: true }, !S.case.dod && { k: 'dod', l: 'Date of death', t: 'date', req: true }, { k: 'funeral_home', l: 'P.A.S morgue / funeral home', t: 'select', o: morgueOpts(), v: S.case.funeral_home, req: true }, !S.case.loc_deceased && { k: 'loc_deceased', l: 'Place of death', t: 'select', o: placeOpts(), req: true }, { k: 'note', l: 'Note', t: 'textarea', w: 'w3' }].filter(Boolean), 'Activate',
  b => api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/activate', b), { intro: '<p class="note">The family has confirmed. The SFR is told to go to the place of death.</p>', ok: 'Case activated.' });
ACT.inTransfer = () => ask('Request transfer vehicle — ' + S.case.id, [{ k: 'wanted_at', l: 'Team wanted at the place of death at', t: 'datetime', v: ES.localIso(Date.now() + 45 * 60e3), req: true }, { k: 'note', l: 'Note for the QC Officer', t: 'textarea', w: 'w3' }], 'Send to QC Officer',
  b => api('POST', '/api/cases/' + encodeURIComponent(S.case.id) + '/transfer-request', b), { ok: 'Transfer requested — the QC Officer is alerted.' });

/* ======================================================================= FLOWER SHOP (catalogue with 3D visuals; orders from a funeral; florist's preparation) */
const flFetch = async id => (await api('GET', '/api/files/' + encodeURIComponent(id))).blob;
const flAvail = p => !p.active ? 'Not offered' : p.made_to_order ? 'Made to order · ' + p.lead_hours + ' h' : p.stock > 0 ? p.stock + ' available' : 'Out of stock';
function flThumbs(root, items) { root.querySelectorAll('[data-thumb]').forEach(el => { const p = items.find(x => x.id === el.dataset.thumb); if (!p) return; if (p.photo_file_id && !p.model_file_id) { flFetch(p.photo_file_id).then(b => { el.innerHTML = `<img alt="" src="${URL.createObjectURL(b)}"><span class="b3d">3D</span>`; }).catch(() => { }); return; } Flowers3D.thumb(p, { fetchFile: flFetch }).then(u => { el.innerHTML = `<img alt="${E(p.name)}" src="${u}"><span class="b3d">3D</span>`; }).catch(e => { el.textContent = '3D view unavailable'; }); }); }
let close3d = null;
async function show3d(p, force3d) {
  $('#v3d').hidden = false; $('#v3dTitle').textContent = p.name; S.v3dItem = p;
  const credit = p.photo_credit ? ` · photo: <a href="${E(p.photo_credit_url || '#')}" target="_blank" rel="noopener noreferrer">${E(p.photo_credit)}</a> (placeholder until Elie &amp; Sons' own photo)` : '';
  $('#v3dInfo').innerHTML = `<b>${E(p.kind)}</b> · ${rs(p.price)} · ${E(flAvail(p))}${p.supplier ? ' · ' + E(p.supplier) + (p.supplier_url ? ` (<a href="${E(p.supplier_url)}" target="_blank" rel="noopener noreferrer">see it at the supplier ↗</a>)` : '') : ''}${p.description ? '<br>' + E(p.description) : ''}<br><span class="note">${p.model_file_id ? 'Uploaded 3D model.' : '3D model built from the description (flowers, colours, shape).'}${credit}</span>`;
  if (close3d) { close3d(); close3d = null; }
  if (p.photo_file_id && !p.model_file_id && !force3d) {
    $('#v3dCanvas').innerHTML = '<p class="note" style="padding:20px">Loading…</p>';
    try { const u = URL.createObjectURL(await flFetch(p.photo_file_id)); $('#v3dCanvas').innerHTML = `<div class="v3dphoto"><img alt="${E(p.name)}" src="${u}"><button class="btn pri" data-act="v3dTurn">Turn in 3D</button></div>`; } catch (e) { return show3d(p, true); }
    return;
  }
  $('#v3dCanvas').innerHTML = '<p class="note" style="padding:20px">Loading the 3D view…</p>';
  try { close3d = await Flowers3D.view($('#v3dCanvas'), p, { fetchFile: flFetch }); if (p.photo_file_id) { const bt = document.createElement('button'); bt.className = 'btn sm v3dback'; bt.dataset.act = 'v3dPhoto'; bt.textContent = 'Back to the photo'; $('#v3dCanvas').appendChild(bt); } } catch (e) { $('#v3dCanvas').innerHTML = `<p class="iss bad" style="margin:16px">${E(e.message)}</p>`; }
}
ACT.v3dTurn = () => show3d(S.v3dItem, true);
ACT.v3dPhoto = () => show3d(S.v3dItem, false);
ACT.close3d = () => { if (close3d) close3d(); close3d = null; $('#v3d').hidden = true; };
ACT.view3d = d => { const p = (S.flCat || []).find(x => x.id === d.id) || (S.flLines || []).find(x => x.product_id === d.id); if (p) show3d(p.product_id ? Object.assign({}, p, { id: p.product_id }) : p); };
function flCard(p, o) {
  o = o || {}; const ok = p.available || o.manage;
  return `<div class="flcard ${p.available ? '' : 'off'}"><div class="flimg" data-act="view3d" data-id="${E(p.id)}" data-thumb="${E(p.id)}">Preparing 3D view…</div><div class="flbody"><b>${E(p.name)}</b><span class="small muted">${E(p.kind)}</span><span class="pr">${rs(p.price)}</span><span class="small">${E(flAvail(p))}</span>${p.supplier ? `<span class="small muted">${E(p.supplier)}${p.test_data ? ' · test data' : ''}${p.supplier_url ? ` · <a href="${E(p.supplier_url)}" target="_blank" rel="noopener noreferrer">see it at the supplier ↗</a>` : ''}</span>` : ''}${p.photo_credit ? `<span class="small muted">Photo: <a href="${E(p.photo_credit_url || '#')}" target="_blank" rel="noopener noreferrer">${E(p.photo_credit)}</a> (placeholder)</span>` : ''}
   ${o.order && p.available ? `<div class="qrow"><input type="number" min="0" step="1" value="0" data-q="${E(p.id)}" aria-label="Quantity"><input placeholder="Ribbon text (optional)" data-rb="${E(p.id)}" style="flex:1"></div>` : ''}
   ${o.manage ? `<div class="qrow"><button class="btn sm" data-act="flEdit" data-id="${E(p.id)}">Edit</button>${p.made_to_order ? '' : `<button class="btn sm" data-act="flStock" data-id="${E(p.id)}">Stock</button>`}</div>` : ''}</div></div>`;
}
PAGES.flowers = async v => {
  const tab = S.flTab || (can('flowers.shop') ? 'orders' : 'catalogue'), shop = can('flowers.shop') && !ro();
  const head = `<div class="bar">${['orders', 'catalogue'].map(t => `<button class="btn ${t === tab ? 'pri' : ''}" data-act="flTab" data-t="${t}">${t === 'orders' ? 'Orders to prepare' : 'Catalogue'}</button>`).join('')}<span class="sp"></span>${tab === 'catalogue' && shop ? '<button class="btn pri" data-act="flEdit">+ Add item</button>' : ''}</div>`;
  if (tab === 'catalogue') {
    const d = await api('GET', '/api/flowers/catalogue' + (shop ? '?all=1' : '')); S.flCat = d.items; S.flMeta = d;
    v.innerHTML = head + `${d.items.some(p => p.test_data) ? '<div class="iss warn">Testing phase: items marked “test data” come from DodoMarket\'s public funeral range (names and prices, with a link to see each one on their site). Photos are free Pexels pictures of similar arrangements, as placeholders until Elie &amp; Sons uploads its own photos.</div>' : ''}<p class="note">Click a picture to enlarge it or turn it in 3D. Orders are placed from the funeral case (Funeral cases → case → Flowers).</p><div class="flgrid">${d.items.map(p => flCard(p, { manage: shop })).join('')}</div>`;
    flThumbs(v, d.items); return;
  }
  const q = S.flQ || '', list = await api('GET', '/api/flowers/orders' + (q ? '?status=' + encodeURIComponent(q) : ''));
  v.innerHTML = head + `<div class="bar"><select id="flQ">${[['', 'To prepare and deliver'], ['Delivered', 'Delivered'], ['Cancelled', 'Cancelled'], ['all', 'All']].map(o => opt(o[0], o[1], q)).join('')}</select><span class="note">Sorted by delivery time. Live.</span></div>
   ${tbl([['Order', o => `<b>${E(o.id)}</b><div class="small muted">${E(o.ordered_by)} · ${fdt(o.ordered_at)}</div>`], ['Case', o => caseLink(o.case_id)], ['Deliver', o => `<b>${fdt(o.deliver_at)}</b><div class="small">${E(o.deliver_name)}</div><div class="small muted">${E({ own: 'Elie & Sons van', scheduled: 'supplier, scheduled', same_day: 'supplier, same day' }[o.delivery] || '')}</div>`], ['Items', o => o.lines.map(l => `${l.qty} × ${E(l.name)}${l.ribbon ? `<div class="small muted">ribbon: “${E(l.ribbon)}”</div>` : ''}`).join('<br>') + (o.card ? `<div class="small">card: “${E(o.card)}”</div>` : '')], ['Total', o => rs(o.total), 'r'], ['Status', o => badge(o.status === 'Ordered' ? 'Pending' : o.status === 'Preparing' ? 'In Progress' : o.status === 'Ready' ? 'Confirmed' : o.status) + ' ' + E(o.status)],
     ['', o => (can('flowers.shop') && !ro() ? o.next.filter(n => n !== 'Cancelled').map(n => `<button class="btn sm pri" data-act="flSet" data-id="${E(o.id)}" data-s="${n}">${E({ Preparing: 'Start preparing', Ready: 'Mark ready', Delivered: 'Mark delivered' }[n])}</button>`).join(' ') : '') + (o.next.includes('Cancelled') && !ro() ? ` <button class="btn sm" data-act="flSet" data-id="${E(o.id)}" data-s="Cancelled">Cancel</button>` : '')]], list, { empty: 'No order.' })}`;
  $('#flQ').onchange = e => { S.flQ = e.target.value; render(); };
};
ACT.flTab = d => { S.flTab = d.t; render(); };
ACT.flSet = d => { const fl = d.s === 'Cancelled' ? [{ k: 'reason', l: 'Reason for cancelling (stock is returned)', req: true, w: 'w3' }] : d.s === 'Delivered' ? [{ k: 'received_by', l: 'Received by (name at the venue)', w: 'w3' }] : [];
  if (!fl.length) return act(api('POST', '/api/flowers/orders/' + encodeURIComponent(d.id) + '/status', { status: d.s }), 'Order ' + d.s.toLowerCase() + '.');
  ask(d.s === 'Cancelled' ? 'Cancel order ' + d.id : 'Delivered — ' + d.id, fl, 'Save', b => api('POST', '/api/flowers/orders/' + encodeURIComponent(d.id) + '/status', Object.assign({ status: d.s }, b))); };
ACT.flStock = d => { const p = S.flCat.find(x => x.id === d.id); ask('Stock — ' + p.name, [{ k: 'delta', l: 'Received (+) or removed (−), now ' + p.stock, t: 'number', req: true }, { k: 'reason', l: 'Reason (e.g. delivery from grower, damaged)', req: true, w: 'w2' }], 'Save', b => api('POST', '/api/flowers/products/' + encodeURIComponent(p.id) + '/stock', b), { ok: 'Stock updated.' }); };
ACT.flEdit = d => {
  const p = d.id ? S.flCat.find(x => x.id === d.id) : { kind: 'Bouquet', visual: { flowers: [{ type: 'rose', color: '#ffffff', share: 1 }] }, active: 1, lead_hours: 0, stock: 0 }, M = S.flMeta, vf = p.visual.flowers || [];
  const fl = (i, k) => (vf[i] || {})[k];
  ask(d.id ? 'Edit — ' + p.name : 'Add an item', [{ k: 'name', l: 'Name', v: p.name, req: true, w: 'w2' }, { k: 'kind', l: 'Type', t: 'select', o: M.kinds, v: p.kind, req: true }, { k: 'description', l: 'Description', v: p.description, w: 'w3' }, { k: 'price', l: 'Price (Rs)', t: 'number', v: p.price, req: true }, { k: 'stock', l: 'Stock', t: 'number', v: p.made_to_order ? '' : p.stock }, { k: 'made_to_order', l: 'Made to order (no stock)', t: 'check', v: p.made_to_order }, { k: 'lead_hours', l: 'Lead time if made to order (hours)', t: 'number', v: p.lead_hours }, { k: 'supplier', l: 'Supplier', v: p.supplier }, { k: 'supplier_url', l: 'Link to the item at the supplier (https://…)', v: p.supplier_url, w: 'w2' }, { k: 'test_data', l: 'Test data (to be replaced)', t: 'check', v: p.test_data },
    { t: 'html', w: 'w3', html: '<b class="small">3D visual — built from these, unless a 3D model file is uploaded</b>' }, { k: 'shape', l: 'Shape', t: 'select', o: M.shapes, v: p.visual.shape }, { k: 'stand', l: 'On an easel (standing)', t: 'check', v: p.visual.stand }, { k: 'ribbon', l: 'Ribbon colour', t: 'color', v: p.visual.ribbon || '#c9c9c9' },
    ...[0, 1, 2].flatMap(i => [{ k: 'f' + i + 't', l: 'Flower ' + (i + 1), t: 'select', o: M.flowerTypes, v: fl(i, 'type') }, { k: 'f' + i + 'c', l: 'Colour', t: 'color', v: fl(i, 'color') || '#ffffff' }, { k: 'f' + i + 's', l: 'Share', t: 'number', v: fl(i, 'share') || (i ? '' : 1) }]),
    { k: 'model', l: '3D model file (.glb, optional)', t: 'file', accept: '.glb,model/gltf-binary' }, { k: 'photo', l: 'Photo (optional)', t: 'file', accept: 'image/*' }, d.id && { k: 'active', l: 'Offered in the shop', t: 'check', v: p.active }].filter(Boolean), 'Save',
    async b => { const body = { name: b.name, kind: b.kind, description: b.description, price: b.price, stock: b.stock, made_to_order: b.made_to_order, lead_hours: b.lead_hours, active: d.id ? b.active : true, supplier: b.supplier || null, supplier_url: b.supplier_url || null, test_data: !!b.test_data, visual: { shape: b.shape, stand: b.stand, ribbon: b.ribbon, flowers: [0, 1, 2].filter(i => b['f' + i + 't']).map(i => ({ type: b['f' + i + 't'], color: b['f' + i + 'c'], share: +b['f' + i + 's'] || 1 })) } };
      if (b.modelId) body.model_file_id = b.modelId; if (b.photoId) body.photo_file_id = b.photoId;
      return api(d.id ? 'PATCH' : 'POST', '/api/flowers/products' + (d.id ? '/' + encodeURIComponent(d.id) : ''), body); }, { ok: 'Saved.' });
};
async function caseFlowersPanel(id) {
  const el = $('#flPanel'); if (!el || !(can('flowers.order') || can('flowers.shop'))) return; let d; try { d = await api('GET', '/api/cases/' + encodeURIComponent(id) + '/flowers'); } catch (e) { el.innerHTML = ''; return; }
  S.flCase = d; const total = d.orders.filter(o => o.status !== 'Cancelled').reduce((t, o) => t + o.total, 0);
  el.innerHTML = `<div class="panel" style="margin-bottom:12px"><div class="bar" style="margin-bottom:6px"><h3 style="margin:0">Flowers</h3>${total ? `<span class="note">${rs(total)} ordered</span>` : ''}<span class="sp"></span>${can('flowers.order') && !ro() && !['Closed', 'Cancelled'].includes(S.case.status) ? '<button class="btn sm pri" data-act="flShop">Order flowers</button>' : ''}</div>
   ${tbl([['Order', o => `<b>${E(o.id)}</b><div class="small muted">${E(o.ordered_by)}</div>`], ['Items', o => o.lines.map(l => `${l.qty} × <a href="#" data-act="view3d" data-id="${E(l.product_id)}">${E(l.name)}</a>${l.ribbon ? ' <span class="note">“' + E(l.ribbon) + '”</span>' : ''}`).join('<br>')], ['Deliver', o => fdt(o.deliver_at) + '<div class="small">' + E(o.deliver_name) + '</div><div class="small muted">' + E({ own: 'Elie & Sons van', scheduled: 'supplier, scheduled', same_day: 'supplier, same day' }[o.delivery] || '') + (o.delivery_fee ? ' · ' + rs(o.delivery_fee) : '') + '</div>'], ['Total', o => rs(o.total), 'r'], ['Status', o => E(o.status) + (o.delivered_at ? '<div class="small muted">' + fdt(o.delivered_at) + (o.received_by ? ' · ' + E(o.received_by) : '') + '</div>' : '')]], d.orders, { empty: 'No flowers ordered yet.' })}</div>`;
  S.flLines = d.orders.flatMap(o => o.lines.map(l => Object.assign({}, l, { price: l.unit_price, description: '' })));
}
ACT.flShop = async () => {
  const d = await api('GET', '/api/flowers/catalogue'), items = d.items.filter(p => p.available); S.flCat = d.items; const df = S.flCase.defaults, c = S.case;
  const places = (S.ref.locations || []).filter(l => ['Church', 'Mosque', 'Temple', 'Funeral home', 'Cemetery', 'Crematorium', 'Private residence'].includes(l.type));
  openModal('Order flowers — ' + c.id, `<form id="flF">${fields([{ k: 'deliver_to', l: 'Deliver to', t: 'select', o: places.map(l => [l.id, l.name + ' · ' + l.type]), v: df.deliver_to, req: true, w: 'w2' }, { k: 'deliver_at', l: 'Deliver at', t: 'datetime', v: df.deliver_at ? ES.localIso(df.deliver_at) : '', req: true }, { k: 'delivery', l: 'Delivery', t: 'select', o: df.delivery.map(x => [x.key, x.label + (x.fee ? ' — ' + rs(x.fee) : ' — no charge')]), v: 'own', blank: false, req: true, w: 'w2' }, { k: 'ordered_for', l: 'Ordered by / for (family member)' }, { k: 'card', l: 'Card message', w: 'w2' }, { k: 'note', l: 'Note for the florist', w: 'w3' }])}
   <p class="note" style="margin:10px 0 8px">Only available items are shown. Click a picture to enlarge it or turn it in 3D. Enter a quantity on each item you want; stock is reserved when you confirm.</p>
   <div class="flgrid" id="flG">${items.map(p => flCard(p, { order: true })).join('')}</div>
   <div class="fltotal"><p class="err" id="flErr"></p><div class="bar"><b id="flSum">No item chosen</b><span class="sp"></span><button class="btn pri" id="flGo" disabled>Confirm order</button><button class="btn" type="button" data-act="closeModal">Cancel</button></div></div></form>`);
  $('#modal .mbox').classList.add('wide'); flThumbs($('#flG'), items);
  const lines = () => items.map(p => ({ product_id: p.id, qty: +($(`[data-q="${p.id}"]`) || {}).value || 0, ribbon: ($(`[data-rb="${p.id}"]`) || {}).value || '', p })).filter(l => l.qty > 0);
  const fee = () => (df.delivery.find(x => x.key === ($('#flF [name=delivery]') || {}).value) || { fee: 0 }).fee;
  const sum = () => { const ls = lines(), t = ls.reduce((a, l) => a + l.qty * l.p.price, 0); $('#flSum').textContent = ls.length ? ls.map(l => l.qty + ' × ' + l.p.name).join(', ') + (fee() ? ' + delivery ' + rs(fee()) : '') + ' — ' + rs(t + fee()) : 'No item chosen'; $('#flGo').disabled = !ls.length; };
  $('#flG').addEventListener('input', sum); $('#flF [name=delivery]').addEventListener('change', sum);
  $('#flF').onsubmit = async ev => { ev.preventDefault(); const f = readForm(ev.target); $('#flGo').disabled = true;
    try { const r = await api('POST', '/api/cases/' + encodeURIComponent(c.id) + '/flowers', Object.assign(f, { lines: lines().map(l => ({ product_id: l.product_id, qty: l.qty, ribbon: l.ribbon })) })); closeModal(); toast('Order ' + r.id + ' placed — ' + rs(r.total) + '. The florist is notified.'); refresh(); }
    catch (e) { $('#flErr').textContent = errText(e); $('#flGo').disabled = false; } };
};
