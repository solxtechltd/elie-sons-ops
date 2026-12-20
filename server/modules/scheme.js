'use strict';
/* Funeral Scheme administration (12 Dec spec §3 and §8; 26 Nov notes).
   Akila (also written Aqila) is the scheme system in use today: the contracts table is the local copy that an import fills,
   and this module adds what the operations system needs on top of it:
   • onboarding with KYC documents and Compliance Manager approval before the contract number is assigned and cover starts;
   • members one by one (a death closes only that member on a family/combined contract; a single contract closes after validation);
   • monthly contribution invoices (historically on the 25th, numbered INVYYYY/MM/0001, gap-free per month, never twice);
   • payments that move "paid to", arrears ageing, reminders (recorded only: nothing is sent), batch edits with a reason;
   • the plan entitlements editor (table plan_entitlements, read by the fiche through core.entitlementsFor);
   • Repatriation cases and Tombscare orders linked to funeral cases (§8).
   No price is kept in this file: contributions are entered in the database. */
const D = require('../db');
const { AppError, rid, str, num, ymd, at, round2, parseDate, daysInMonth } = require('../util');
const CAT = require('./catalogue');
const core = require('./core');

const DOC_TYPES = ['NIC', 'Proof of address', 'Marriage certificate', 'Birth certificate', 'Signed contract'];
const KINDS = ['Single', 'Family', 'Combined'];
const METHODS = ['Cash', 'Standing order', 'Bank transfer', 'Card', 'Cheque', 'Mobile payment', 'Other'];
const CHANNELS = ['Email', 'WhatsApp', 'SMS'];
const REPAT_STATUS = ['Planned', 'Documents', 'Booked', 'In transit', 'Handed over', 'Completed'];
const REPAT_DOC_STATUS = ['Missing', 'Requested', 'Received', 'Ready', 'Waived'];
const TOMB_STATUS = ['Requested', 'Scheduled', 'In progress', 'Completed'];
const BUCKETS = ['Up to date', '1 month', '2 months', '3 months', '4–6 months', '7+ months'];

const schema = `
CREATE TABLE IF NOT EXISTS scheme_plans(code TEXT PRIMARY KEY, name TEXT, monthly_contribution REAL, active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, effective_from TEXT, updated_by TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS scheme_members(id TEXT PRIMARY KEY, contract_no TEXT NOT NULL, name TEXT NOT NULL, nic TEXT, rel TEXT, dob TEXT, status TEXT NOT NULL DEFAULT 'Active',
  closed_at INTEGER, closed_by TEXT, close_reason TEXT, case_id TEXT, entitlements_snapshot TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS scheme_members_contract ON scheme_members(contract_no);
CREATE INDEX IF NOT EXISTS scheme_members_nic ON scheme_members(nic);
CREATE TABLE IF NOT EXISTS kyc_documents(id TEXT PRIMARY KEY, contract_no TEXT NOT NULL, member_id TEXT, doc_type TEXT NOT NULL, file_id TEXT, uploaded_by TEXT, uploaded_at INTEGER,
  status TEXT NOT NULL DEFAULT 'Uploaded', reviewed_by TEXT, reviewed_at INTEGER, note TEXT);
CREATE INDEX IF NOT EXISTS kyc_contract ON kyc_documents(contract_no);
CREATE TABLE IF NOT EXISTS scheme_invoices(id TEXT PRIMARY KEY, contract_no TEXT NOT NULL, period TEXT NOT NULL, amount REAL NOT NULL, vat REAL NOT NULL DEFAULT 0, status TEXT NOT NULL,
  issued_at INTEGER, issue_date TEXT, source_key TEXT NOT NULL UNIQUE, cancelled_by TEXT, cancel_reason TEXT);
CREATE INDEX IF NOT EXISTS scheme_inv_contract ON scheme_invoices(contract_no, period);
CREATE TABLE IF NOT EXISTS scheme_payments(id TEXT PRIMARY KEY, contract_no TEXT NOT NULL, amount REAL NOT NULL CHECK(amount>0), period_from TEXT, period_to TEXT NOT NULL, received_at INTEGER NOT NULL,
  method TEXT NOT NULL, reference TEXT NOT NULL, recorded_by TEXT, recorded_at INTEGER);
CREATE INDEX IF NOT EXISTS scheme_pay_contract ON scheme_payments(contract_no);
CREATE TABLE IF NOT EXISTS scheme_reminders(id TEXT PRIMARY KEY, contract_no TEXT NOT NULL, channel TEXT NOT NULL, at INTEGER NOT NULL, by TEXT, note TEXT, months_outstanding INTEGER);
CREATE TABLE IF NOT EXISTS repatriations(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, direction TEXT NOT NULL, origin_country TEXT, destination TEXT, carrier TEXT, itinerary TEXT, responsible TEXT,
  status TEXT NOT NULL, docs TEXT NOT NULL DEFAULT '[]', approvals TEXT NOT NULL DEFAULT '[]', costs TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at INTEGER, updated_at INTEGER, cancel_reason TEXT);
CREATE TABLE IF NOT EXISTS tombscare_orders(id TEXT PRIMARY KEY, case_id TEXT, customer TEXT NOT NULL, location TEXT NOT NULL, scope TEXT NOT NULL, scheduled_at INTEGER, materials TEXT, staff TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL, evidence_file_ids TEXT NOT NULL DEFAULT '[]', completed_at INTEGER, completed_by TEXT, billing_note TEXT, recurring INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at INTEGER, cancel_reason TEXT);
`;
function migrate(add) {
  [['kind', 'TEXT'], ['monthly_contribution', 'REAL'], ['external_id', 'TEXT'], ['created_by', 'TEXT'], ['created_at', 'INTEGER'], ['approved_by', 'TEXT'], ['approved_at', 'INTEGER'],
   ['closed_at', 'INTEGER'], ['closed_by', 'TEXT'], ['close_reason', 'TEXT'], ['closure_requested_by', 'TEXT'], ['closure_requested_at', 'INTEGER'], ['temp_ref', 'TEXT'], ['reject_reason', 'TEXT']]
    .forEach(([c, t]) => add('contracts', c, t));
}

/* ---------- small helpers ---------- */
const ymOf = ms => ymd(ms).slice(0, 7);
const isYm = s => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
function addMonths(ym, n) { const [y, m] = ym.split('-').map(Number), t = y * 12 + (m - 1) + n; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); }
const nicNorm = v => v == null || String(v).trim() === '' ? null : String(v).toUpperCase().replace(/\s/g, '');
function checkNic(v, field) { const n = nicNorm(v); if (n && !/^[A-Z][A-Z0-9]{13}$/.test(n)) throw new AppError(400, 'NIC', (field || 'NIC') + ' must be 14 characters: a letter followed by 13 letters or digits.'); return n; }
const monthsOut = (paidTo, now) => require('../engine/intake').monthsOutstanding(paidTo, now);
function bucketOf(m) { if (m == null) return null; if (m <= 0) return BUCKETS[0]; if (m <= 3) return BUCKETS[m]; if (m <= 6) return BUCKETS[4]; return BUCKETS[5]; }
const ALL = () => CAT.ALL_ITEMS;
const itemOf = id => ALL().find(i => i.id === id);
const catName = k => (CAT.CATALOGUE.find(c => c.key === k) || {}).en || k;
function writeAny(ctx, perms, what) { ctx.write(perms.find(p => ctx.can(p)) || perms[0], what); }

function contract(no) { const c = D.one('SELECT * FROM contracts WHERE no=?', String(no || '')); if (!c) throw new AppError(404, 'NOT_FOUND', 'Contract not found'); return c; }
const membersOf = no => D.all('SELECT * FROM scheme_members WHERE contract_no=? ORDER BY created_at, rowid', no);
const kindOf = (c, members) => c.kind || ((members || membersOf(c.no)).length > 1 ? 'Family' : 'Single');
function planContribution(c) { if (c.monthly_contribution != null) return c.monthly_contribution; const p = c.scheme && D.one('SELECT monthly_contribution FROM scheme_plans WHERE code=?', c.scheme); return p ? p.monthly_contribution : null; }
function knownPlans() {
  const managed = D.all('SELECT * FROM scheme_plans ORDER BY code'), codes = new Set(managed.map(p => p.code));
  const extra = D.all("SELECT DISTINCT scheme FROM contracts WHERE scheme IS NOT NULL AND scheme<>'' ORDER BY scheme").map(x => x.scheme).filter(s => !codes.has(s))
    .map(s => ({ code: s, name: s, monthly_contribution: null, active: 1, version: 0, effective_from: null, managed: false }));
  return managed.map(p => Object.assign(p, { managed: true })).concat(extra).sort((a, b) => a.code.localeCompare(b.code));
}
function checkPlan(code) { const c = str(code, 'Plan', { max: 80 }); if (!knownPlans().some(p => p.code === c && p.active)) throw new AppError(400, 'PLAN', 'Unknown or inactive plan: ' + c); return c; }

/** Local member list ← contracts.members JSON (the copy filled from Akila). Idempotent: a member already present (same NIC, or same name when no NIC) is left alone. */
function syncMembers(onlyNo) {
  let added = 0;
  const rows = onlyNo ? D.all('SELECT no, members, beneficiaries FROM contracts WHERE no=?', onlyNo) : D.all('SELECT no, members, beneficiaries FROM contracts');
  for (const c of rows) {
    const list = D.J(c.members, null) || D.J(c.beneficiaries, []).map(n => ({ name: n }));
    if (!Array.isArray(list)) continue;
    const have = membersOf(c.no);
    list.forEach((m, i) => {
      if (!m || !m.name) return; const nic = nicNorm(m.nic);
      if (have.some(h => (nic && h.nic === nic) || (!nic && h.name === m.name) || (nic && !h.nic && h.name === m.name))) return;
      const row = { id: rid('SM'), contract_no: c.no, name: String(m.name).slice(0, 200), nic, rel: m.rel || null, dob: m.dob || null, status: ['Active', 'Deceased', 'Removed'].includes(m.status) ? m.status : 'Active', created_at: Date.now() + i };
      D.insert('scheme_members', row); have.push(row); added++;
    });
  }
  return added;
}
/** contracts.members JSON ← local members (so the first-call search keeps seeing who is covered and who has passed away). */
function writeMembersJson(no) {
  const ms = membersOf(no);
  D.run('UPDATE contracts SET members=?, beneficiaries=?, nic=COALESCE(nic, ?) WHERE no=?', JSON.stringify(ms.map(m => ({ name: m.name, nic: m.nic, rel: m.rel, dob: m.dob || undefined, status: m.status === 'Active' ? undefined : m.status }))),
    JSON.stringify(ms.map(m => m.name)), ms[0] ? ms[0].nic : null, no);
}
/** Documents the Compliance Manager must approve before activation: the base list (setting scheme_kyc_required) plus,
   where applicable, a marriage certificate when a spouse is covered and a birth certificate when a child is covered. */
function kycRequired(members) {
  const req = D.setting('scheme_kyc_required', ['NIC', 'Proof of address', 'Signed contract']).slice();
  if (members.some(m => /spouse|wife|husband|époux|épouse/i.test(m.rel || ''))) req.push('Marriage certificate');
  if (members.some(m => /child|son|daughter|enfant|fils|fille/i.test(m.rel || ''))) req.push('Birth certificate');
  return req.filter((x, i, a) => a.indexOf(x) === i);
}
function kycState(no, members) {
  const docs = D.all('SELECT * FROM kyc_documents WHERE contract_no=? ORDER BY uploaded_at', no), required = kycRequired(members || membersOf(no));
  return { required, docs, missing: required.filter(t => !docs.some(d => d.doc_type === t && d.status === 'Approved')) };
}
function contractOut(c, opts) {
  const members = membersOf(c.no), m = ['Active', 'Closure pending'].includes(c.status) ? monthsOut(c.paid_to) : null, contrib = planContribution(c);
  const o = Object.assign({}, c, { kind: kindOf(c, members), members, members_active: members.filter(x => x.status === 'Active').length, monthly_contribution_effective: contrib,
    months_outstanding: m, bucket: bucketOf(m), arrears_amount: m != null && contrib != null ? round2(m * contrib) : null });
  delete o.beneficiaries;
  if (!(opts && opts.full)) o.members = members.map(x => ({ id: x.id, name: x.name, rel: x.rel, status: x.status }));
  return o;
}
/** Renumber a pending contract (temporary reference → contract number) everywhere it is used. */
function renumber(from, to) {
  D.run('UPDATE contracts SET no=?, temp_ref=? WHERE no=?', to, from, from);
  ['scheme_members', 'kyc_documents', 'scheme_invoices', 'scheme_payments', 'scheme_reminders'].forEach(t => D.run('UPDATE ' + t + ' SET contract_no=? WHERE contract_no=?', to, from));
}

/* ---------- monthly contribution invoices ---------- */
function runInvoices(ctx, period, guardPeriod) {
  if (!isYm(period)) throw new AppError(400, 'PERIOD', 'Period must be YYYY-MM');
  if (period > ymOf(Date.now())) throw new AppError(400, 'FUTURE_PERIOD', 'Invoices cannot be issued for a future month.');
  const [y, mo] = period.split('-').map(Number), day = Math.min(Math.max(1, +D.setting('scheme_invoice_day', 25) || 25), daysInMonth(y, mo));
  const issueDate = period + '-' + String(day).padStart(2, '0'), vatPct = +D.setting('scheme_vat', 0) || 0, end = period + '-' + String(daysInMonth(y, mo)).padStart(2, '0');
  if (guardPeriod) guardPeriod(at(issueDate), 'scheme invoices');
  const out = { period, issue_date: issueDate, vat_pct: vatPct, created: [], already: 0, skipped: [], not_active: D.one("SELECT COUNT(*) n FROM contracts WHERE status<>'Active'").n };
  for (const c of D.all("SELECT * FROM contracts WHERE status='Active' ORDER BY no")) {
    const key = c.no + '|' + period;
    if (D.one('SELECT id FROM scheme_invoices WHERE source_key=?', key)) { out.already++; continue; }
    if (c.effective_date && c.effective_date > end) { out.skipped.push({ no: c.no, reason: 'Not yet in force' }); continue; }
    const amount = planContribution(c);
    if (amount == null) { out.skipped.push({ no: c.no, reason: 'No monthly contribution set for the contract or its plan' }); continue; }
    const id = D.nextNo('scheme_inv:' + period, 'INV' + period.replace('-', '/') + '/', 4);
    D.insert('scheme_invoices', { id, contract_no: c.no, period, amount: round2(amount), vat: round2(amount * vatPct / 100), status: c.paid_to && c.paid_to >= period ? 'Paid' : 'Issued', issued_at: Date.now(), issue_date: issueDate, source_key: key });
    out.created.push(id);
  }
  D.audit(ctx, 'Scheme invoicing', period, 'Monthly contribution run', null, { created: out.created.length, first: out.created[0] || null, last: out.created[out.created.length - 1] || null, already: out.already, skipped: out.skipped.length, vat_pct: vatPct });
  return out;
}

/* ---------- payments ---------- */
function recordPayment(ctx, no, b, guardPeriod) {
  const c = contract(no);
  if (!['Active', 'Closure pending', 'Closed'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'Payments can be recorded only on an active or closing contract (this one is ' + c.status + ').');
  const amount = num(b.amount, 'Amount', { min: 0.01 }), date = b.received_at ? parseDate(String(b.received_at).slice(0, 10), 'date received') : ymd(Date.now());
  if (date > ymd(Date.now())) throw new AppError(400, 'FUTURE_DATE', 'The payment date cannot be in the future.');
  if (guardPeriod) guardPeriod(at(date), 'scheme payments');
  const method = str(b.method, 'Payment method'); if (!METHODS.includes(method)) throw new AppError(400, 'METHOD', 'Unknown payment method');
  const reference = str(b.reference, 'Payment reference (receipt or bank reference)', { max: 120 });
  const base = c.paid_to && isYm(c.paid_to) ? c.paid_to : addMonths(ymOf(Date.now()), -1);
  let to = b.period_to;
  if (to == null || to === '') {
    const contrib = planContribution(c); if (!contrib) throw new AppError(400, 'PERIOD_TO', 'Give the last month this payment covers (no monthly contribution is set to work it out).');
    const n = Math.floor(amount / contrib + 1e-9); if (n < 1) throw new AppError(400, 'PERIOD_TO', 'The amount is less than one monthly contribution: give the month it covers.');
    to = addMonths(base, n);
  }
  if (!isYm(to)) throw new AppError(400, 'PERIOD_TO', 'Paid up to must be YYYY-MM');
  if (c.paid_to && to <= c.paid_to) throw new AppError(400, 'PERIOD_TO', 'The contract is already paid up to ' + c.paid_to + '.');
  if (c.status === 'Closed' && c.closed_at && to > ymOf(c.closed_at)) throw new AppError(400, 'PERIOD_TO', 'A closed contract cannot be paid beyond the month it closed.');
  const id = rid('SP'), row = { id, contract_no: c.no, amount: round2(amount), period_from: addMonths(base, 1), period_to: to, received_at: at(date), method, reference, recorded_by: ctx.user.id, recorded_at: Date.now() };
  D.insert('scheme_payments', row);
  D.run('UPDATE contracts SET paid_to=?, last_paid=? WHERE no=?', to, date, c.no);
  const settled = D.all("SELECT id FROM scheme_invoices WHERE contract_no=? AND status='Issued' AND period<=?", c.no, to).map(x => x.id);
  if (settled.length) D.run("UPDATE scheme_invoices SET status='Paid' WHERE contract_no=? AND status='Issued' AND period<=?", c.no, to);
  D.audit(ctx, 'Scheme payment', c.no, 'Payment recorded', { paid_to: c.paid_to }, Object.assign({}, row, { invoices_settled: settled }));
  return { id, paid_to: to, months_outstanding: monthsOut(to), invoices_settled: settled };
}

/* ---------- repatriation / tombscare validation ---------- */
function repatDocs(list) {
  if (!Array.isArray(list)) throw new AppError(400, 'DOCS', 'The document checklist must be a list.');
  return list.map(d => {
    const status = d.status || 'Missing'; if (!REPAT_DOC_STATUS.includes(status)) throw new AppError(400, 'DOCS', 'Unknown document status: ' + status);
    if (status === 'Waived' && !String(d.note || '').trim()) throw new AppError(400, 'DOCS', 'Say why "' + (d.name || 'a document') + '" is waived.');
    return { id: d.id || rid('RD'), name: str(d.name, 'Document name', { max: 160 }), status, note: d.note ? String(d.note).slice(0, 500) : null, file_id: d.file_id || null };
  });
}
function repatCosts(list) {
  if (!Array.isArray(list)) throw new AppError(400, 'COSTS', 'Costs must be a list.');
  return list.map(x => ({ label: str(x.label, 'Cost description', { max: 160 }), supplier: x.supplier ? String(x.supplier).slice(0, 160) : null, amount: round2(num(x.amount, 'Cost amount', { min: 0 })) }));
}
function staffList(v) {
  const l = Array.isArray(v) ? v : String(v || '').split(',').map(s => s.trim()).filter(Boolean);
  l.forEach(id => { if (!D.one('SELECT id FROM employees WHERE id=?', id)) throw new AppError(400, 'STAFF', 'Unknown employee: ' + id); });
  return l;
}

/* ---------- reference data at every start (live database included) ---------- */
function ensure(D2) {
  const db = D2 || D;
  db.run("INSERT OR IGNORE INTO settings(k, v) VALUES('scheme_invoice_day', '25')");
  db.run("INSERT OR IGNORE INTO settings(k, v) VALUES('scheme_vat', '0')");
  db.run("INSERT OR IGNORE INTO settings(k, v) VALUES('scheme_contract_prefix', '\"FS-\"')");
  syncMembers();
}

/* ---------- synthetic demo data (fresh non-production database only) ---------- */
function seedDemo(D2, now) {
  syncMembers();
  const P = (code, contrib, items) => {
    D.run('INSERT OR IGNORE INTO scheme_plans(code, name, monthly_contribution, active, version, effective_from, updated_by, updated_at) VALUES(?,?,?,1,1,?,?,?)', code, code + ' (synthetic demo)', contrib, ymd(now).slice(0, 4) + '-01-01', 'system', now);
    items.forEach(([id, qty]) => D.run('INSERT OR IGNORE INTO plan_entitlements(plan, item_id, qty, note) VALUES(?,?,?,?)', code, id, qty, 'Demo entitlement (synthetic)'));
  };
  // contributions are placeholders for the demo only: real tariffs are entered in the database
  P('Family Plan Gold', 300, [['c_loc_teak', 1], ['ch_marguerite', 1], ['tr_pw', 1], ['adm_pw', 1], ['morgue_n1', 3], ['bath', 1], ['emb_art', 1], ['chairs', 20], ['marquee', 1], ['hearse', 1], ['car', 1], ['flowers', 1]]);
  P('Family Plan', 200, [['c_loc_pine', 1], ['ch_lys', 1], ['tr_pw', 1], ['adm_pw', 1], ['morgue_n1', 3], ['bath', 1], ['chairs', 20], ['marquee', 1], ['hearse', 1]]);
  P('Individual Plan', 100, [['c_loc_pine', 1], ['tr_pw', 1], ['adm_pw', 1], ['morgue_n1', 2], ['bath', 1], ['chairs', 20], ['hearse', 1]]);
  const sys = { user: { id: 'system', username: 'system', role: 'system' }, now };
  D.run("UPDATE contracts SET kind=COALESCE(kind, CASE WHEN json_array_length(COALESCE(members,'[]'))>1 THEN 'Family' ELSE 'Single' END), created_at=COALESCE(created_at, ?), approved_at=COALESCE(approved_at, ?) WHERE status='Active'", now, now);
  // two months of contribution invoices, then the payments that settle some of them
  const cur = ymOf(now);
  [addMonths(cur, -2), addMonths(cur, -1)].forEach(p => runInvoices(sys, p));
  const pay = (no, to, ref) => { const c = D.one('SELECT * FROM contracts WHERE no=?', no); if (!c) return; const prevTo = c.paid_to; D.run('UPDATE contracts SET paid_to=? WHERE no=?', addMonths(to, -2), no);
    try { recordPayment(sys, no, { amount: 2 * (planContribution(c) || 100), period_to: to, method: 'Standing order', reference: ref, received_at: ymd(now) }); } catch (e) { D.run('UPDATE contracts SET paid_to=? WHERE no=?', prevTo, no); } };
  pay('CT-88231', cur, 'SO-DEMO-0001 (synthetic)');
  pay('CT-80455', addMonths(cur, -1), 'RCPT-DEMO-0002 (synthetic)');
  // a contract waiting for its KYC documents and the Compliance Manager's approval
  if (!D.one("SELECT no FROM contracts WHERE no='TMP-0001'")) {
    D.insert('contracts', { no: 'TMP-0001', holder: 'Laval family (synthetic)', scheme: 'Individual Plan', status: 'Pending', kind: 'Single', nic: 'L0101701200068', payment_mode: 'Cash', entry_date: ymd(now), members: JSON.stringify([{ name: 'André Laval (synthetic)', nic: 'L0101701200068', rel: 'Principal' }]), beneficiaries: JSON.stringify(['André Laval (synthetic)']), created_by: 'U-scheme', created_at: now, temp_ref: 'TMP-0001' });
    D.run("INSERT OR IGNORE INTO counters(k, n) VALUES('scheme_tmp', 1)");
    syncMembers('TMP-0001');
  }
  const late = D.one("SELECT paid_to FROM contracts WHERE no='CT-81920'");
  if (late) D.insert('scheme_reminders', { id: rid('SR'), contract_no: 'CT-81920', channel: 'WhatsApp', at: now - 3 * 864e5, by: 'U-scheme', note: 'Reminder of outstanding contributions (synthetic)', months_outstanding: monthsOut(late.paid_to) });
  // one repatriation and one Tombscare order
  const kase = D.one("SELECT id FROM cases WHERE client_type='Repatriation' ORDER BY registered DESC LIMIT 1") || D.one('SELECT id FROM cases ORDER BY registered DESC LIMIT 1');
  if (kase && !D.one('SELECT id FROM repatriations WHERE case_id=?', kase.id)) D.insert('repatriations', { id: rid('RP'), case_id: kase.id, direction: 'inbound', origin_country: 'Réunion (synthetic)', destination: 'Pointe aux Sables depot', carrier: 'Airline cargo (synthetic)', itinerary: 'Saint-Denis → SSR International, cargo terminal', responsible: 'Operations Manager',
    status: 'Documents', docs: JSON.stringify([{ id: rid('RD'), name: 'Death certificate (country of death)', status: 'Received' }, { id: rid('RD'), name: 'Embalming certificate', status: 'Requested' }, { id: rid('RD'), name: 'Transit permit', status: 'Missing', note: 'Checklist entered by the team for this case (synthetic)' }]), approvals: '[]', costs: JSON.stringify([{ label: 'Air freight (synthetic)', supplier: 'Carrier (synthetic)', amount: 0 }]), created_by: 'system', created_at: now, updated_at: now });
  D.insert('tombscare_orders', { id: rid('TC'), case_id: null, customer: 'Mrs Bégué (synthetic)', location: 'Cemetery, row 12, plot 4 (synthetic)', scope: 'Clean and repaint the tombstone, re-engrave the lettering', scheduled_at: now + 5 * 864e5, materials: 'Paint, brushes, engraving kit', staff: '[]', status: 'Scheduled', evidence_file_ids: '[]', billing_note: 'Quote to be sent (synthetic)', recurring: 0, created_by: 'system', created_at: now });
}

/* ---------- API ---------- */
// When the scheme is administered in the separate system (default), only Repatriation, Tombscare and the plan contents stay here.
const KEEP_WHEN_EXTERNAL = /^\/api\/scheme\/(repatriations|tombscare|files|plans|options)(\/|$)/;
function routes(r0, deps) {
  const r = (m, p, ...a) => { if (require('./schemelink').external() && !KEEP_WHEN_EXTERNAL.test(p)) return; r0(m, p, ...a); };
  const { P, N, sse, caseOut, guardPeriod } = deps;
  const getCase = id => { const c = D.one('SELECT * FROM cases WHERE id=?', String(id || '')); if (!c) throw new AppError(404, 'NOT_FOUND', 'Funeral case not found'); return c; };
  const audit = (ctx, ent, ref, action, before, after, reason) => D.audit(ctx, ent, ref, action, before, after, reason);
  const changed = no => { try { sse.change('contract', no); } catch (e) { } };

  /* contracts */
  r('GET', '/api/scheme/contracts', (ctx, q) => {
    ctx.need(P.SCHEME_R, 'open the funeral scheme');
    const t = String(q.q || '').trim(), like = '%' + t.replace(/[%_]/g, '') + '%', nic = nicNorm(t) || '~';
    const rows = D.all(`SELECT * FROM contracts WHERE (?='' OR status=?) AND (?='' OR scheme=?) AND (?='' OR no LIKE ? OR holder LIKE ? OR nic=? OR temp_ref LIKE ? OR external_id LIKE ?
      OR no IN (SELECT contract_no FROM scheme_members WHERE name LIKE ? OR nic=?)) ORDER BY CASE status WHEN 'Pending' THEN 0 WHEN 'Closure pending' THEN 1 ELSE 2 END, no LIMIT 300`,
      q.status || '', q.status || '', q.plan || '', q.plan || '', t, like, like, nic, like, like, like, nic);
    return rows.map(c => contractOut(c));
  });
  r('GET', '/api/scheme/contracts/:no', (ctx, q, b, req, p) => {
    ctx.need(P.SCHEME_R, 'open the funeral scheme'); const c = contract(p.no), members = membersOf(c.no);
    const cases = ctx.can(P.CASE_R) ? D.all('SELECT * FROM cases WHERE contract_no=? ORDER BY registered DESC', c.no).filter(k => ctx.inScope(k.branch_id, k.entity_id)).map(k => { const o = caseOut(ctx, k); return { id: o.id, deceased: o.deceased, status: o.status, dod: o.dod, intake_status: o.intake_status }; }) : null;
    const users = Object.fromEntries(D.all('SELECT id, username FROM users').map(u => [u.id, u.username]));
    return Object.assign(contractOut(c, { full: true }), {
      kyc: kycState(c.no, members), payments: D.all('SELECT * FROM scheme_payments WHERE contract_no=? ORDER BY received_at DESC, recorded_at DESC', c.no).map(x => Object.assign(x, { recorded_by: users[x.recorded_by] || x.recorded_by })),
      invoices: D.all('SELECT * FROM scheme_invoices WHERE contract_no=? ORDER BY period DESC, id DESC', c.no), reminders: D.all('SELECT * FROM scheme_reminders WHERE contract_no=? ORDER BY at DESC', c.no).map(x => Object.assign(x, { by: users[x.by] || x.by })),
      cases, entitlements: core.entitlementsFor(c.scheme).map(e => Object.assign(e, { label: (itemOf(e.item_id) || {}).en || e.item_id })),
      created_by_name: users[c.created_by] || c.created_by || null, approved_by_name: users[c.approved_by] || c.approved_by || null, closed_by_name: users[c.closed_by] || c.closed_by || null,
      can_approve_self: c.created_by !== ctx.user.id,
      audit: ctx.can(P.AUDIT) || ctx.can(P.KYC) ? D.all("SELECT at, username, entity, action, reason FROM audit_log WHERE ref IN (?, ?) AND entity IN ('Scheme contract','Scheme member','KYC document','Scheme payment','Scheme invoice','Scheme reminder') ORDER BY id DESC LIMIT 100", c.no, c.temp_ref || c.no) : null,
      options: { doc_types: DOC_TYPES, methods: METHODS, channels: CHANNELS, kinds: KINDS }
    });
  });
  r('GET', '/api/scheme/options', ctx => { ctx.need(P.SCHEME_R, 'open the funeral scheme'); return { plans: knownPlans(), doc_types: DOC_TYPES, methods: METHODS, channels: CHANNELS, kinds: KINDS, buckets: BUCKETS, repat_status: REPAT_STATUS, repat_doc_status: REPAT_DOC_STATUS, tomb_status: TOMB_STATUS.concat(['Cancelled']), invoice_day: D.setting('scheme_invoice_day', 25), vat_pct: D.setting('scheme_vat', 0), current_period: ymOf(Date.now()) }; });

  // onboarding: a Pending contract with a temporary reference; the number is assigned on approval
  r('POST', '/api/scheme/contracts', (ctx, q, b) => D.tx(() => {
    ctx.write(P.SCHEME, 'register scheme contracts');
    const holder = str(b.holder, 'Policyholder', { max: 200 }), scheme = checkPlan(b.scheme || b.plan), kind = b.kind || 'Single';
    if (!KINDS.includes(kind)) throw new AppError(400, 'KIND', 'Contract type must be Single, Family or Combined');
    const members = (Array.isArray(b.members) ? b.members : []).filter(m => m && String(m.name || '').trim());
    if (!members.length) throw new AppError(400, 'MEMBERS', 'Add at least one covered member.');
    if (kind === 'Single' && members.length !== 1) throw new AppError(400, 'MEMBERS', 'A single contract covers exactly one member.');
    const list = members.map((m, i) => ({ name: str(m.name, 'Member name', { max: 200 }), nic: checkNic(m.nic, 'Member NIC'), rel: m.rel ? String(m.rel).slice(0, 60) : (i ? null : 'Principal'), dob: m.dob ? parseDate(m.dob, 'date of birth') : null }));
    list.forEach(m => { if (!m.nic) return; const dup = D.one("SELECT m.contract_no FROM scheme_members m JOIN contracts c ON c.no=m.contract_no WHERE m.nic=? AND m.status='Active' AND c.status IN ('Pending','Active','Closure pending')", m.nic);
      if (dup) throw new AppError(409, 'DUPLICATE_MEMBER', 'NIC ' + m.nic + ' is already covered by contract ' + dup.contract_no + '.'); });
    if (new Set(list.filter(m => m.nic).map(m => m.nic)).size !== list.filter(m => m.nic).length) throw new AppError(400, 'DUPLICATE_MEMBER', 'The same NIC is entered twice.');
    const mode = b.payment_mode ? String(b.payment_mode).slice(0, 60) : null, contrib = num(b.monthly_contribution, 'Monthly contribution', { optional: true, min: 0 });
    const ref = D.nextNo('scheme_tmp', 'TMP-', 4);
    D.insert('contracts', { no: ref, temp_ref: ref, holder, scheme, status: 'Pending', kind, nic: checkNic(b.nic, 'Policyholder NIC') || list[0].nic, payment_mode: mode, monthly_contribution: contrib,
      entry_date: b.entry_date ? parseDate(b.entry_date, 'date of entry') : ymd(Date.now()), effective_date: b.effective_date ? parseDate(b.effective_date, 'effective date') : null,
      external_id: b.external_id ? String(b.external_id).slice(0, 60) : null, created_by: ctx.user.id, created_at: Date.now(), members: '[]', beneficiaries: '[]' });
    list.forEach((m, i) => D.insert('scheme_members', Object.assign({ id: rid('SM'), contract_no: ref, status: 'Active', created_at: Date.now() + i }, m)));
    writeMembersJson(ref);
    audit(ctx, 'Scheme contract', ref, 'Onboarding started (pending KYC approval)', null, { holder, scheme, kind, members: list.length });
    N.notify({ role: 'Compliance Manager', title: 'Scheme contract awaiting KYC approval', body: 'Contract ' + ref + ' was registered and needs its KYC documents reviewed before activation.', link: 'contract:' + ref, dedupe: 'kyc-' + ref });
    changed(ref); return { no: ref, status: 'Pending' };
  }));
  r('PATCH', '/api/scheme/contracts/:no', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'change scheme contracts'); const c = contract(p.no);
    if (['Closed', 'Rejected'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'A ' + c.status.toLowerCase() + ' contract cannot be changed.');
    const reason = c.status === 'Pending' ? (b.reason || null) : str(b.reason, 'Reason for the change');
    const upd = {};
    if (b.holder !== undefined) upd.holder = str(b.holder, 'Policyholder', { max: 200 });
    if (b.payment_mode !== undefined) upd.payment_mode = b.payment_mode ? String(b.payment_mode).slice(0, 60) : null;
    if (b.monthly_contribution !== undefined) upd.monthly_contribution = num(b.monthly_contribution, 'Monthly contribution', { optional: true, min: 0 });
    if (b.external_id !== undefined) upd.external_id = b.external_id ? String(b.external_id).slice(0, 60) : null;
    if (b.effective_date !== undefined) upd.effective_date = b.effective_date ? parseDate(b.effective_date, 'effective date') : null;
    if (b.scheme !== undefined) upd.scheme = checkPlan(b.scheme);
    if (b.kind !== undefined) { if (!KINDS.includes(b.kind)) throw new AppError(400, 'KIND', 'Unknown contract type'); if (b.kind === 'Single' && membersOf(c.no).filter(m => m.status === 'Active').length > 1) throw new AppError(400, 'KIND', 'A single contract covers one member.'); upd.kind = b.kind; }
    if (!Object.keys(upd).length) return { ok: true };
    const before = Object.fromEntries(Object.keys(upd).map(k => [k, c[k]]));
    D.update('contracts', c.no, upd, 'no'); audit(ctx, 'Scheme contract', c.no, 'Contract details changed', before, upd, reason); changed(c.no); return { ok: true };
  }));
  // batch edit of plan or payment mode, one audit entry per contract with the reason
  r('POST', '/api/scheme/contracts/batch', (ctx, q, b) => D.tx(() => {
    ctx.write(P.SCHEME, 'batch-edit scheme contracts');
    const nos = Array.isArray(b.nos) ? [...new Set(b.nos.map(String))] : []; if (!nos.length) throw new AppError(400, 'SELECTION', 'Select at least one contract.');
    if (nos.length > 500) throw new AppError(400, 'SELECTION', 'At most 500 contracts at a time.');
    const reason = str(b.reason, 'Reason for the batch change'), upd = {};
    if (b.scheme) upd.scheme = checkPlan(b.scheme); if (b.payment_mode) upd.payment_mode = String(b.payment_mode).slice(0, 60);
    if (!Object.keys(upd).length) throw new AppError(400, 'NOTHING', 'Choose a new plan or a new payment mode.');
    const cs = nos.map(contract); cs.forEach(c => { if (!['Pending', 'Active'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'Contract ' + c.no + ' is ' + c.status + ': only pending or active contracts can be batch-edited.'); });
    cs.forEach(c => { const before = Object.fromEntries(Object.keys(upd).map(k => [k, c[k]])); D.update('contracts', c.no, upd, 'no'); audit(ctx, 'Scheme contract', c.no, 'Batch change', before, upd, reason); });
    audit(ctx, 'Scheme batch', String(nos.length), 'Batch change of ' + nos.length + ' contract(s)', null, Object.assign({ nos }, upd), reason);
    return { updated: cs.length };
  }));
  r('POST', '/api/scheme/members/sync', ctx => D.tx(() => { ctx.write(P.SCHEME, 'synchronise scheme members'); const n = syncMembers(); audit(ctx, 'Scheme member', null, 'Members synchronised from the contract copy', null, { added: n }); return { added: n }; }));

  /* KYC documents and the Compliance Manager's approval */
  r('POST', '/api/scheme/contracts/:no/kyc', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'add KYC documents'); const c = contract(p.no);
    if (['Closed', 'Rejected'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'This contract is ' + c.status.toLowerCase() + '.');
    const type = str(b.doc_type, 'Document type'); if (!DOC_TYPES.includes(type)) throw new AppError(400, 'DOC_TYPE', 'Unknown document type');
    const fileId = str(b.file_id, 'Document file'); if (!D.one('SELECT id FROM files WHERE id=?', fileId)) throw new AppError(400, 'FILE', 'Upload the document first.');
    if (b.member_id && !D.one('SELECT id FROM scheme_members WHERE id=? AND contract_no=?', b.member_id, c.no)) throw new AppError(400, 'MEMBER', 'This member is not on the contract.');
    const id = rid('KYC'); D.insert('kyc_documents', { id, contract_no: c.no, member_id: b.member_id || null, doc_type: type, file_id: fileId, uploaded_by: ctx.user.id, uploaded_at: Date.now(), status: 'Uploaded', note: b.note ? String(b.note).slice(0, 500) : null });
    audit(ctx, 'KYC document', c.no, 'Document uploaded: ' + type, null, { id, file_id: fileId, member_id: b.member_id || null });
    changed(c.no); return { id };
  }));
  r('POST', '/api/scheme/kyc/:id/review', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.KYC, 'approve KYC documents'); const d = D.one('SELECT * FROM kyc_documents WHERE id=?', p.id); if (!d) throw new AppError(404, 'NOT_FOUND', 'Document not found');
    const decision = b.decision; if (!['Approved', 'Rejected'].includes(decision)) throw new AppError(400, 'DECISION', 'Decision must be Approved or Rejected');
    if (decision === 'Rejected') str(b.note, 'Reason for rejecting the document');
    ctx.notSelf(d.uploaded_by, 'a document');
    D.update('kyc_documents', d.id, { status: decision, reviewed_by: ctx.user.id, reviewed_at: Date.now(), note: b.note ? String(b.note).slice(0, 500) : d.note });
    audit(ctx, 'KYC document', d.contract_no, 'Document ' + decision.toLowerCase() + ': ' + d.doc_type, { status: d.status }, { id: d.id, status: decision }, b.note || null);
    changed(d.contract_no); return { ok: true };
  }));
  r('POST', '/api/scheme/contracts/:no/approve', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.KYC, 'approve scheme contracts'); const c = contract(p.no);
    if (c.status !== 'Pending') throw new AppError(409, 'CONTRACT_STATUS', 'Only a pending contract can be approved (this one is ' + c.status + ').');
    ctx.notSelf(c.created_by, 'a contract');
    const k = kycState(c.no); if (k.missing.length) throw new AppError(409, 'KYC_INCOMPLETE', 'KYC documents still to approve: ' + k.missing.join(', ') + '.', { missing: k.missing });
    const prefix = D.setting('scheme_contract_prefix', 'FS-'); let no;
    do { no = D.nextNo('scheme_contract', prefix, 6); } while (D.one('SELECT no FROM contracts WHERE no=?', no)); // numbers imported from Akila are never reused
    renumber(c.no, no);
    const today = ymd(Date.now()), eff = c.effective_date || today;
    D.update('contracts', no, { status: 'Active', approved_by: ctx.user.id, approved_at: Date.now(), effective_date: eff, paid_to: c.paid_to || addMonths(eff.slice(0, 7), -1) }, 'no');
    writeMembersJson(no);
    audit(ctx, 'Scheme contract', no, 'Approved and activated (KYC complete)', { no: c.no, status: 'Pending' }, { no, status: 'Active', effective_date: eff }, b.note || null);
    audit(ctx, 'Scheme contract', c.no, 'Renumbered on approval', null, { no });
    if (c.created_by) N.notify({ userId: c.created_by, title: 'Scheme contract approved', body: 'Temporary reference ' + c.no + ' is now contract ' + no + '.', link: 'contract:' + no });
    changed(no); return { no, status: 'Active', temp_ref: c.no };
  }));
  r('POST', '/api/scheme/contracts/:no/reject', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.KYC, 'reject scheme contracts'); const c = contract(p.no);
    if (c.status !== 'Pending') throw new AppError(409, 'CONTRACT_STATUS', 'Only a pending contract can be rejected.');
    const reason = str(b.reason, 'Reason for rejecting the contract');
    D.update('contracts', c.no, { status: 'Rejected', reject_reason: reason, closed_by: ctx.user.id, closed_at: Date.now() }, 'no');
    audit(ctx, 'Scheme contract', c.no, 'Onboarding rejected', { status: c.status }, { status: 'Rejected' }, reason); changed(c.no); return { ok: true };
  }));

  /* members: add, close on death or removal, reinstate */
  r('POST', '/api/scheme/contracts/:no/members', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'add covered members'); const c = contract(p.no);
    if (!['Pending', 'Active'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'Members can be added only to a pending or active contract.');
    if (kindOf(c) === 'Single' && membersOf(c.no).some(m => m.status === 'Active')) throw new AppError(409, 'SINGLE', 'A single contract covers one member. Change the contract type first.');
    const m = { id: rid('SM'), contract_no: c.no, name: str(b.name, 'Member name', { max: 200 }), nic: checkNic(b.nic, 'Member NIC'), rel: b.rel ? String(b.rel).slice(0, 60) : null, dob: b.dob ? parseDate(b.dob, 'date of birth') : null, status: 'Active', created_at: Date.now() };
    if (m.nic && D.one("SELECT m.id FROM scheme_members m JOIN contracts c ON c.no=m.contract_no WHERE m.nic=? AND m.status='Active' AND c.status IN ('Pending','Active','Closure pending')", m.nic)) throw new AppError(409, 'DUPLICATE_MEMBER', 'This NIC is already covered by a scheme contract.');
    const reason = c.status === 'Active' ? str(b.reason, 'Reason for adding the member') : (b.reason || null);
    D.insert('scheme_members', m); writeMembersJson(c.no);
    audit(ctx, 'Scheme member', c.no, 'Member added', null, { id: m.id, rel: m.rel }, reason); changed(c.no); return { id: m.id };
  }));
  r('POST', '/api/scheme/contracts/:no/members/:id/close', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'close a covered member'); const c = contract(p.no);
    if (!['Active', 'Closure pending'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'Members can be closed only on an active contract (this one is ' + c.status + ').');
    const m = D.one('SELECT * FROM scheme_members WHERE id=? AND contract_no=?', p.id, c.no); if (!m) throw new AppError(404, 'NOT_FOUND', 'Member not found on this contract');
    if (m.status !== 'Active') throw new AppError(409, 'MEMBER_STATUS', 'This member is already ' + m.status.toLowerCase() + '.');
    const status = b.status || 'Deceased'; if (!['Deceased', 'Removed'].includes(status)) throw new AppError(400, 'STATUS', 'Close as Deceased or Removed');
    const reason = str(b.reason, 'Reason for closing the member');
    let caseId = null;
    if (b.case_id) {
      const k = getCase(b.case_id); ctx.scope(k.branch_id, k.entity_id, 'this funeral case');
      if (k.contract_no && k.contract_no !== c.no) throw new AppError(409, 'CASE_CONTRACT', 'Funeral case ' + k.id + ' is recorded on contract ' + k.contract_no + ', not ' + c.no + '.');
      const dup = D.one('SELECT id, contract_no FROM scheme_members WHERE case_id=? AND id<>?', k.id, m.id); if (dup) throw new AppError(409, 'DUPLICATE_CLAIM', 'Funeral case ' + k.id + ' is already linked to another scheme member (contract ' + dup.contract_no + '): the benefit cannot be used twice.');
      caseId = k.id;
    }
    if (status === 'Deceased' && !caseId && !String(b.no_case_reason || '').trim()) throw new AppError(400, 'CASE_REQUIRED', 'Link the funeral case, or say why there is none (for example a funeral not handled by Elie & Sons).');
    const snapshot = core.entitlementsFor(c.scheme);
    D.update('scheme_members', m.id, { status, closed_at: Date.now(), closed_by: ctx.user.id, close_reason: reason + (b.no_case_reason ? ' — no funeral case: ' + String(b.no_case_reason).slice(0, 300) : ''), case_id: caseId, entitlements_snapshot: JSON.stringify({ plan: c.scheme, items: snapshot }) });
    const remaining = D.one("SELECT COUNT(*) n FROM scheme_members WHERE contract_no=? AND status='Active'", c.no).n;
    let contractStatus = c.status;
    if (remaining === 0 && c.status === 'Active') {
      contractStatus = 'Closure pending';
      D.update('contracts', c.no, { status: contractStatus, closure_requested_by: ctx.user.id, closure_requested_at: Date.now() }, 'no');
      N.notify({ role: 'Compliance Manager', title: 'Scheme contract to close', body: 'Contract ' + c.no + ' has no covered member left and needs closure validation.', link: 'contract:' + c.no, dedupe: 'close-' + c.no });
    }
    writeMembersJson(c.no);
    audit(ctx, 'Scheme member', c.no, 'Member closed: ' + status, { id: m.id, status: 'Active' }, { id: m.id, status, case_id: caseId, remaining, contract_status: contractStatus, entitlements_snapshot: snapshot.length + ' item(s)' }, reason);
    if (caseId) audit(ctx, 'Scheme member', caseId, 'Scheme member linked to the funeral case', null, { contract_no: c.no, member_id: m.id });
    changed(c.no); return { member_status: status, remaining, contract_status: contractStatus, kind: kindOf(c) };
  }));
  r('POST', '/api/scheme/contracts/:no/members/:id/reinstate', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.KYC, 'reinstate a covered member'); const c = contract(p.no);
    if (!['Active', 'Closure pending'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'Only a member of an active or closing contract can be reinstated.');
    const m = D.one('SELECT * FROM scheme_members WHERE id=? AND contract_no=?', p.id, c.no); if (!m || m.status === 'Active') throw new AppError(409, 'MEMBER_STATUS', 'This member is not closed.');
    const reason = str(b.reason, 'Reason for reinstating the member');
    D.update('scheme_members', m.id, { status: 'Active', closed_at: null, closed_by: null, close_reason: null, case_id: null, entitlements_snapshot: null });
    if (c.status === 'Closure pending') D.update('contracts', c.no, { status: 'Active', closure_requested_by: null, closure_requested_at: null }, 'no');
    writeMembersJson(c.no); audit(ctx, 'Scheme member', c.no, 'Member reinstated', { id: m.id, status: m.status, case_id: m.case_id }, { id: m.id, status: 'Active' }, reason); changed(c.no); return { ok: true };
  }));
  // closing the whole contract: Compliance Manager validation (after the last member's death, or a cancellation)
  r('POST', '/api/scheme/contracts/:no/close', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.KYC, 'close scheme contracts'); const c = contract(p.no);
    if (!['Active', 'Closure pending'].includes(c.status)) throw new AppError(409, 'CONTRACT_STATUS', 'Only an active contract, or one waiting for closure, can be closed.');
    const reason = str(b.reason, 'Reason for closing the contract');
    if (c.status === 'Closure pending') ctx.notSelf(c.closure_requested_by, 'the closure of a contract');
    const now = Date.now(), closeYm = ymOf(now);
    D.update('contracts', c.no, { status: 'Closed', closed_at: now, closed_by: ctx.user.id, close_reason: reason }, 'no');
    const stopped = D.all("SELECT id FROM scheme_invoices WHERE contract_no=? AND status='Issued' AND period>?", c.no, closeYm).map(x => x.id);
    if (stopped.length) D.run("UPDATE scheme_invoices SET status='Cancelled', cancelled_by=?, cancel_reason=? WHERE contract_no=? AND status='Issued' AND period>?", ctx.user.id, 'Contract closed', c.no, closeYm);
    audit(ctx, 'Scheme contract', c.no, 'Contract closed', { status: c.status }, { status: 'Closed', invoices_cancelled: stopped }, reason); changed(c.no); return { status: 'Closed', invoices_cancelled: stopped };
  }));

  /* payments, reminders */
  r('POST', '/api/scheme/contracts/:no/payments', (ctx, q, b, req, p) => D.tx(() => { ctx.write(P.SCHEME, 'record scheme payments'); const out = recordPayment(ctx, p.no, b, guardPeriod); changed(p.no); return out; }));
  r('POST', '/api/scheme/contracts/:no/reminders', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'record reminders'); const c = contract(p.no);
    const channel = str(b.channel, 'Channel'); if (!CHANNELS.includes(channel)) throw new AppError(400, 'CHANNEL', 'Channel must be Email, WhatsApp or SMS');
    const id = rid('SR'); D.insert('scheme_reminders', { id, contract_no: c.no, channel, at: Date.now(), by: ctx.user.id, note: b.note ? String(b.note).slice(0, 500) : null, months_outstanding: monthsOut(c.paid_to) });
    audit(ctx, 'Scheme reminder', c.no, 'Reminder recorded (' + channel + ')', null, { id }); return { id, sent: false };
  }));
  r('GET', '/api/scheme/reminders', (ctx, q) => { ctx.need(P.SCHEME_R, 'open the funeral scheme'); const users = Object.fromEntries(D.all('SELECT id, username FROM users').map(u => [u.id, u.username])); return D.all("SELECT r.*, c.holder FROM scheme_reminders r LEFT JOIN contracts c ON c.no=r.contract_no WHERE (?='' OR r.contract_no=?) ORDER BY r.at DESC LIMIT 300", q.no || '', q.no || '').map(x => Object.assign(x, { by: users[x.by] || x.by })); });

  /* arrears ageing */
  r('GET', '/api/scheme/arrears', (ctx, q) => {
    ctx.need(P.SCHEME_R, 'open the funeral scheme');
    const t = String(q.q || '').trim(), like = '%' + t.replace(/[%_]/g, '') + '%', nic = nicNorm(t) || '~';
    const rows = D.all(`SELECT * FROM contracts WHERE status IN ('Active','Closure pending') AND (?='' OR no LIKE ? OR holder LIKE ? OR nic=? OR no IN (SELECT contract_no FROM scheme_members WHERE name LIKE ? OR nic=?)) ORDER BY no`, t, like, like, nic, like, nic);
    const last = Object.fromEntries(D.all('SELECT contract_no, MAX(at) at FROM scheme_reminders GROUP BY contract_no').map(x => [x.contract_no, x.at]));
    const list = rows.map(c => { const o = contractOut(c); return { no: o.no, holder: o.holder, scheme: o.scheme, status: o.status, payment_mode: o.payment_mode, paid_to: o.paid_to, last_paid: o.last_paid, months_outstanding: o.months_outstanding, bucket: o.bucket || 'Unknown', arrears_amount: o.arrears_amount, monthly_contribution: o.monthly_contribution_effective, last_reminder: last[o.no] || null }; });
    const buckets = BUCKETS.concat(['Unknown']).map(k => { const l = list.filter(x => x.bucket === k); return { bucket: k, contracts: l.length, amount: round2(l.reduce((s, x) => s + (x.arrears_amount || 0), 0)) }; }).filter(x => x.bucket !== 'Unknown' || x.contracts);
    const shown = q.bucket ? list.filter(x => x.bucket === q.bucket) : q.all ? list : list.filter(x => x.months_outstanding !== 0);
    return { buckets, rows: shown.sort((a, b) => (b.months_outstanding || 0) - (a.months_outstanding || 0) || a.no.localeCompare(b.no)), total_contracts: list.length };
  });

  /* monthly invoicing */
  r('POST', '/api/scheme/invoices/run', (ctx, q, b) => D.tx(() => { ctx.write(P.SCHEME, 'issue monthly scheme invoices'); return runInvoices(ctx, b.period || ymOf(Date.now()), guardPeriod); }));
  r('GET', '/api/scheme/invoices', (ctx, q) => {
    ctx.need(P.SCHEME_R, 'open the funeral scheme');
    const rows = D.all("SELECT i.*, c.holder, c.scheme FROM scheme_invoices i LEFT JOIN contracts c ON c.no=i.contract_no WHERE (?='' OR i.period=?) AND (?='' OR i.contract_no=?) AND (?='' OR i.status=?) ORDER BY i.period DESC, i.id DESC LIMIT 1000",
      q.period || '', q.period || '', q.no || '', q.no || '', q.status || '', q.status || '');
    const tot = s => round2(rows.filter(x => !s || x.status === s).reduce((t, x) => t + x.amount + x.vat, 0));
    return { rows, totals: { count: rows.length, issued: tot('Issued'), paid: tot('Paid'), cancelled: tot('Cancelled') }, periods: D.all('SELECT period, COUNT(*) n FROM scheme_invoices GROUP BY period ORDER BY period DESC LIMIT 24') };
  });
  r('POST', '/api/scheme/invoices/:id/cancel', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'cancel scheme invoices'); const i = D.one('SELECT * FROM scheme_invoices WHERE id=?', p.id); if (!i) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
    if (i.status !== 'Issued') throw new AppError(409, 'INVOICE_STATUS', 'Only an issued, unpaid invoice can be cancelled.');
    const reason = str(b.reason, 'Reason for cancelling'); guardPeriod(at(i.issue_date || i.period + '-01'), 'scheme invoices');
    D.update('scheme_invoices', i.id, { status: 'Cancelled', cancelled_by: ctx.user.id, cancel_reason: reason });
    audit(ctx, 'Scheme invoice', i.contract_no, 'Invoice cancelled ' + i.id, { status: 'Issued' }, { id: i.id, status: 'Cancelled' }, reason); return { ok: true };
  }));

  /* plans and entitlements */
  r('GET', '/api/scheme/plans', ctx => { ctx.need(P.SCHEME_R, 'open the funeral scheme'); return knownPlans().map(p => Object.assign(p, { entitlements: D.one('SELECT COUNT(*) n FROM plan_entitlements WHERE plan=?', p.code).n, contracts: D.one("SELECT COUNT(*) n FROM contracts WHERE scheme=? AND status IN ('Active','Pending','Closure pending')", p.code).n })); });
  r('POST', '/api/scheme/plans', (ctx, q, b) => D.tx(() => {
    ctx.write(P.SCHEME, 'manage scheme plans'); const code = str(b.code, 'Plan code', { max: 80 }), before = D.one('SELECT * FROM scheme_plans WHERE code=?', code);
    const row = { code, name: b.name ? String(b.name).slice(0, 120) : code, monthly_contribution: num(b.monthly_contribution, 'Monthly contribution', { optional: true, min: 0 }), active: b.active === false || b.active === 0 || b.active === '0' ? 0 : 1,
      version: before ? before.version + 1 : 1, effective_from: b.effective_from ? parseDate(b.effective_from, 'effective from') : (before ? before.effective_from : ymd(Date.now())), updated_by: ctx.user.id, updated_at: Date.now() };
    if (before) D.update('scheme_plans', code, row, 'code'); else D.insert('scheme_plans', row);
    audit(ctx, 'Scheme plan', code, before ? 'Plan changed' : 'Plan created', before, row, b.reason || null); return row;
  }));
  r('GET', '/api/scheme/plans/:code/entitlements', (ctx, q, b, req, p) => {
    ctx.need(P.SCHEME_R, 'open the funeral scheme'); const plan = knownPlans().find(x => x.code === p.code); if (!plan) throw new AppError(404, 'NOT_FOUND', 'Plan not found');
    return { plan, items: core.entitlementsFor(p.code).map(e => { const i = itemOf(e.item_id) || {}; return Object.assign(e, { label: i.en || e.item_id, cat: catName(i.cat), unit: i.unit || null, known: !!i.id }); }),
      catalogue: ALL().map(i => ({ id: i.id, label: i.en, cat: catName(i.cat), section: i.section, unit: i.unit || null, qty: !!i.qty })) };
  });
  r('PUT', '/api/scheme/plans/:code/entitlements', (ctx, q, b, req, p) => D.tx(() => {
    ctx.write(P.SCHEME, 'change plan entitlements'); const plan = knownPlans().find(x => x.code === p.code); if (!plan) throw new AppError(404, 'NOT_FOUND', 'Plan not found');
    if (!Array.isArray(b.items)) throw new AppError(400, 'ITEMS', 'Send the list of entitlements.');
    const seen = new Set(), items = b.items.map(x => { const id = str(x.item_id, 'Item'); if (!itemOf(id)) throw new AppError(400, 'ITEM', 'Unknown catalogue item: ' + id); if (seen.has(id)) throw new AppError(400, 'ITEM', 'Item listed twice: ' + id); seen.add(id);
      return { item_id: id, qty: num(x.qty == null || x.qty === '' ? 1 : x.qty, 'Quantity', { min: 0.01, max: 10000 }), note: x.note ? String(x.note).slice(0, 200) : null }; });
    const before = core.entitlementsFor(p.code);
    D.run('DELETE FROM plan_entitlements WHERE plan=?', p.code);
    items.forEach(i => D.insert('plan_entitlements', Object.assign({ plan: p.code }, i)));
    if (D.one('SELECT code FROM scheme_plans WHERE code=?', p.code)) D.run('UPDATE scheme_plans SET version=version+1, updated_by=?, updated_at=? WHERE code=?', ctx.user.id, Date.now(), p.code);
    else D.insert('scheme_plans', { code: p.code, name: p.code, monthly_contribution: null, active: 1, version: 1, effective_from: ymd(Date.now()), updated_by: ctx.user.id, updated_at: Date.now() });
    audit(ctx, 'Scheme plan', p.code, 'Entitlements changed', before, items, b.reason || null);
    return { plan: p.code, items: items.length, version: D.one('SELECT version FROM scheme_plans WHERE code=?', p.code).version };
  }));

  /* repatriation */
  const repatOut = (ctx, x) => { const k = D.one('SELECT * FROM cases WHERE id=?', x.case_id), o = k ? caseOut(ctx, k) : null;
    return Object.assign({}, x, { docs: D.J(x.docs, []), approvals: D.J(x.approvals, []), costs: D.J(x.costs, []), case: o && { id: o.id, deceased: o.deceased, status: o.status, client_type: o.client_type, funeral_at: o.funeral_at }, cost_total: round2(D.J(x.costs, []).reduce((s, c) => s + (c.amount || 0), 0)) }); };
  const repatGet = (ctx, id) => { const x = D.one('SELECT * FROM repatriations WHERE id=?', id); if (!x) throw new AppError(404, 'NOT_FOUND', 'Repatriation not found'); const k = getCase(x.case_id); ctx.scope(k.branch_id, k.entity_id, 'this funeral case'); return x; };
  r('GET', '/api/scheme/repatriations', (ctx, q) => {
    ctx.need(P.CASE_R, 'open repatriation cases');
    const rows = D.all("SELECT r.*, c.branch_id, c.entity_id FROM repatriations r JOIN cases c ON c.id=r.case_id WHERE (?='' OR r.status=?) ORDER BY CASE WHEN r.status IN ('Completed','Cancelled') THEN 1 ELSE 0 END, r.created_at DESC LIMIT 300", q.status || '', q.status || '').filter(x => ctx.inScope(x.branch_id, x.entity_id));
    const waiting = D.all("SELECT * FROM cases WHERE client_type='Repatriation' AND status NOT IN ('Closed','Cancelled') AND id NOT IN (SELECT case_id FROM repatriations WHERE status<>'Cancelled') ORDER BY registered DESC LIMIT 50").filter(k => ctx.inScope(k.branch_id, k.entity_id)).map(k => { const o = caseOut(ctx, k); const sh = D.J(k.call_sheet, {}); return { id: o.id, deceased: o.deceased, status: o.status, death_country: sh.death_country || null }; });
    return { rows: rows.map(x => repatOut(ctx, x)), waiting };
  });
  r('GET', '/api/scheme/repatriations/:id', (ctx, q, b, req, p) => { ctx.need(P.CASE_R, 'open repatriation cases'); return repatOut(ctx, repatGet(ctx, p.id)); });
  r('POST', '/api/scheme/repatriations', (ctx, q, b) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'open repatriation cases');
    const k = getCase(b.case_id); ctx.scope(k.branch_id, k.entity_id, 'this funeral case');
    if (['Closed', 'Cancelled'].includes(k.status)) throw new AppError(409, 'CASE_CLOSED', 'This funeral case is ' + k.status.toLowerCase() + '.');
    if (D.one("SELECT id FROM repatriations WHERE case_id=? AND status<>'Cancelled'", k.id)) throw new AppError(409, 'DUPLICATE', 'This funeral case already has a repatriation record.');
    const direction = b.direction || 'inbound'; if (!['inbound', 'outbound'].includes(direction)) throw new AppError(400, 'DIRECTION', 'Direction must be inbound or outbound');
    const sh = D.J(k.call_sheet, {}), id = rid('RP');
    const row = { id, case_id: k.id, direction, origin_country: b.origin_country ? String(b.origin_country).slice(0, 120) : (direction === 'inbound' ? sh.death_country || null : 'Mauritius'), destination: b.destination ? String(b.destination).slice(0, 200) : null,
      carrier: b.carrier ? String(b.carrier).slice(0, 160) : null, itinerary: b.itinerary ? String(b.itinerary).slice(0, 1000) : null, responsible: str(b.responsible, 'Responsible party', { max: 160 }), status: 'Planned',
      docs: JSON.stringify(b.docs ? repatDocs(b.docs) : []), approvals: '[]', costs: JSON.stringify(b.costs ? repatCosts(b.costs) : []), created_by: ctx.user.id, created_at: Date.now(), updated_at: Date.now() };
    D.insert('repatriations', row); audit(ctx, 'Repatriation', k.id, 'Repatriation opened', null, { id, direction }); sse.change('case', k.id); return { id };
  }));
  r('PATCH', '/api/scheme/repatriations/:id', (ctx, q, b, req, p) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'change repatriation cases'); const x = repatGet(ctx, p.id);
    if (['Completed', 'Cancelled'].includes(x.status)) throw new AppError(409, 'REPAT_STATUS', 'This repatriation is ' + x.status.toLowerCase() + '.');
    const upd = {};
    ['origin_country', 'destination', 'carrier', 'itinerary', 'responsible'].forEach(k => { if (b[k] !== undefined) upd[k] = b[k] ? String(b[k]).slice(0, k === 'itinerary' ? 1000 : 200) : null; });
    if (upd.responsible === null) throw new AppError(400, 'REQUIRED', 'Responsible party is required');
    if (b.docs !== undefined) upd.docs = JSON.stringify(repatDocs(b.docs));
    if (b.costs !== undefined) upd.costs = JSON.stringify(repatCosts(b.costs));
    if (!Object.keys(upd).length) return { ok: true };
    upd.updated_at = Date.now(); const before = Object.fromEntries(Object.keys(upd).map(k => [k, x[k]]));
    D.update('repatriations', x.id, upd); audit(ctx, 'Repatriation', x.case_id, 'Repatriation updated', before, upd, b.reason || null); sse.change('case', x.case_id); return { ok: true };
  }));
  r('POST', '/api/scheme/repatriations/:id/status', (ctx, q, b, req, p) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'move repatriation cases'); const x = repatGet(ctx, p.id), to = b.status;
    if (['Completed', 'Cancelled'].includes(x.status)) throw new AppError(409, 'REPAT_STATUS', 'This repatriation is ' + x.status.toLowerCase() + '.');
    if (to === 'Cancelled') { const reason = str(b.reason, 'Reason for cancelling'); D.update('repatriations', x.id, { status: 'Cancelled', cancel_reason: reason, updated_at: Date.now() }); audit(ctx, 'Repatriation', x.case_id, 'Repatriation cancelled', { status: x.status }, { status: 'Cancelled' }, reason); return { status: 'Cancelled' }; }
    const i = REPAT_STATUS.indexOf(x.status), j = REPAT_STATUS.indexOf(to);
    if (j < 0) throw new AppError(400, 'STATUS', 'Unknown status');
    if (j > i + 1) throw new AppError(409, 'REPAT_STEP', 'Move one step at a time: next is ' + REPAT_STATUS[i + 1] + '.');
    if (j <= i) { if (j < i) str(b.reason, 'Reason for moving back'); else return { status: x.status }; }
    const docs = D.J(x.docs, []);
    if (j > REPAT_STATUS.indexOf('Documents') && i <= REPAT_STATUS.indexOf('Documents')) {
      if (!docs.length) throw new AppError(409, 'DOCS_EMPTY', 'Enter the document checklist the responsible team has validated for this repatriation first.');
      const open = docs.filter(d => !['Ready', 'Waived'].includes(d.status)); if (open.length) throw new AppError(409, 'DOCS_NOT_READY', 'Documents not ready: ' + open.map(d => d.name).join(', ') + '.');
    }
    if (to === 'Booked' && (!x.carrier || !x.itinerary)) throw new AppError(409, 'BOOKING', 'Enter the transport provider and the itinerary before marking the transport booked.');
    D.update('repatriations', x.id, { status: to, updated_at: Date.now() });
    audit(ctx, 'Repatriation', x.case_id, 'Repatriation status: ' + to, { status: x.status }, { status: to, note: b.note || null }, b.reason || null); sse.change('case', x.case_id); return { status: to };
  }));
  r('POST', '/api/scheme/repatriations/:id/approvals', (ctx, q, b, req, p) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'record repatriation approvals'); const x = repatGet(ctx, p.id);
    if (['Completed', 'Cancelled'].includes(x.status)) throw new AppError(409, 'REPAT_STATUS', 'This repatriation is ' + x.status.toLowerCase() + '.');
    const a = { what: str(b.what, 'What is approved', { max: 200 }), by: ctx.user.username, by_id: ctx.user.id, role: ctx.user.role, at: Date.now(), note: b.note ? String(b.note).slice(0, 500) : null };
    const list = D.J(x.approvals, []).concat([a]); D.update('repatriations', x.id, { approvals: JSON.stringify(list), updated_at: Date.now() });
    audit(ctx, 'Repatriation', x.case_id, 'Approval recorded: ' + a.what, null, a); return { ok: true };
  }));

  /* Tombscare */
  const tombOut = (ctx, x) => { const k = x.case_id && D.one('SELECT * FROM cases WHERE id=?', x.case_id), o = k ? caseOut(ctx, k) : null;
    return Object.assign({}, x, { staff: D.J(x.staff, []), evidence_file_ids: D.J(x.evidence_file_ids, []), case: o && { id: o.id, deceased: o.deceased, status: o.status } }); };
  const tombGet = (ctx, id) => { const x = D.one('SELECT * FROM tombscare_orders WHERE id=?', id); if (!x) throw new AppError(404, 'NOT_FOUND', 'Tombscare order not found'); if (x.case_id) { const k = getCase(x.case_id); ctx.scope(k.branch_id, k.entity_id, 'this funeral case'); } return x; };
  r('GET', '/api/scheme/tombscare', (ctx, q) => {
    ctx.need(P.CASE_R, 'open Tombscare orders');
    return D.all("SELECT t.*, c.branch_id, c.entity_id FROM tombscare_orders t LEFT JOIN cases c ON c.id=t.case_id WHERE (?='' OR t.status=?) ORDER BY CASE WHEN t.status IN ('Completed','Cancelled') THEN 1 ELSE 0 END, COALESCE(t.scheduled_at, t.created_at) LIMIT 300", q.status || '', q.status || '')
      .filter(x => !x.case_id || ctx.inScope(x.branch_id, x.entity_id)).map(x => { delete x.branch_id; delete x.entity_id; return tombOut(ctx, x); });
  });
  const tombFields = (b, x) => {
    const upd = {};
    if (b.customer !== undefined || !x) upd.customer = str(b.customer, 'Customer', { max: 200 });
    if (b.location !== undefined || !x) upd.location = str(b.location, 'Location (cemetery, row, plot)', { max: 300 });
    if (b.scope !== undefined || !x) upd.scope = str(b.scope, 'Scope of work', { max: 2000 });
    if (b.scheduled_at !== undefined) upd.scheduled_at = b.scheduled_at ? require('../util').parseTime(b.scheduled_at, 'scheduled time') : null;
    if (b.materials !== undefined) upd.materials = b.materials ? String(b.materials).slice(0, 1000) : null;
    if (b.staff !== undefined) upd.staff = JSON.stringify(staffList(b.staff));
    if (b.billing_note !== undefined) upd.billing_note = b.billing_note ? String(b.billing_note).slice(0, 1000) : null;
    if (b.recurring !== undefined) upd.recurring = b.recurring ? 1 : 0;
    return upd;
  };
  r('POST', '/api/scheme/tombscare', (ctx, q, b) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'create Tombscare orders');
    let caseId = null; if (b.case_id) { const k = getCase(b.case_id); ctx.scope(k.branch_id, k.entity_id, 'this funeral case'); caseId = k.id; }
    const id = rid('TC'), row = Object.assign({ id, case_id: caseId, staff: '[]', evidence_file_ids: '[]', recurring: 0, created_by: ctx.user.id, created_at: Date.now() }, tombFields(b, null));
    row.status = row.scheduled_at ? 'Scheduled' : 'Requested';
    D.insert('tombscare_orders', row); audit(ctx, 'Tombscare order', caseId || id, 'Tombscare order created', null, { id, status: row.status }); if (caseId) sse.change('case', caseId); return { id, status: row.status };
  }));
  r('PATCH', '/api/scheme/tombscare/:id', (ctx, q, b, req, p) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'change Tombscare orders'); const x = tombGet(ctx, p.id);
    if (['Completed', 'Cancelled'].includes(x.status)) throw new AppError(409, 'TOMB_STATUS', 'This order is ' + x.status.toLowerCase() + '.');
    const upd = tombFields(b, x); if (!Object.keys(upd).length) return { ok: true };
    const before = Object.fromEntries(Object.keys(upd).map(k => [k, x[k]])); D.update('tombscare_orders', x.id, upd);
    audit(ctx, 'Tombscare order', x.case_id || x.id, 'Tombscare order updated', before, upd, b.reason || null); return { ok: true };
  }));
  r('POST', '/api/scheme/tombscare/:id/evidence', (ctx, q, b, req, p) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'add completion evidence'); const x = tombGet(ctx, p.id);
    if (['Completed', 'Cancelled'].includes(x.status)) throw new AppError(409, 'TOMB_STATUS', 'This order is ' + x.status.toLowerCase() + '.');
    const f = str(b.file_id, 'Evidence file'); if (!D.one('SELECT id FROM files WHERE id=?', f)) throw new AppError(400, 'FILE', 'Upload the photo or document first.');
    const list = D.J(x.evidence_file_ids, []); if (!list.includes(f)) list.push(f);
    D.update('tombscare_orders', x.id, { evidence_file_ids: JSON.stringify(list) }); audit(ctx, 'Tombscare order', x.case_id || x.id, 'Completion evidence added', null, { file_id: f }); return { evidence: list.length };
  }));
  r('POST', '/api/scheme/tombscare/:id/status', (ctx, q, b, req, p) => D.tx(() => {
    writeAny(ctx, [P.CASE_W, P.SCHEME], 'move Tombscare orders'); const x = tombGet(ctx, p.id), to = b.status;
    if (['Completed', 'Cancelled'].includes(x.status)) throw new AppError(409, 'TOMB_STATUS', 'This order is ' + x.status.toLowerCase() + '.');
    const upd = { status: to };
    if (to === 'Cancelled') upd.cancel_reason = str(b.reason, 'Reason for cancelling');
    else {
      const i = TOMB_STATUS.indexOf(x.status), j = TOMB_STATUS.indexOf(to); if (j < 0) throw new AppError(400, 'STATUS', 'Unknown status');
      if (j <= i) throw new AppError(409, 'TOMB_STEP', 'The order is already ' + x.status + '.');
      if (j >= TOMB_STATUS.indexOf('Scheduled') && !x.scheduled_at) throw new AppError(409, 'SCHEDULE', 'Set the date and time of the work first.');
      if (to === 'Completed') { if (!D.J(x.evidence_file_ids, []).length) throw new AppError(409, 'EVIDENCE_REQUIRED', 'Add at least one completion photo or document before marking the work completed.'); upd.completed_at = Date.now(); upd.completed_by = ctx.user.id; }
    }
    D.update('tombscare_orders', x.id, upd); audit(ctx, 'Tombscare order', x.case_id || x.id, 'Tombscare status: ' + to, { status: x.status }, upd, b.reason || null); return { status: to };
  }));

  /* documents and evidence held by this module (the general file endpoint only knows the fleet tables) */
  r('GET', '/api/scheme/files/:id', (ctx, q, b, req, p) => {
    const f = D.one('SELECT * FROM files WHERE id=?', p.id); if (!f) throw new AppError(404, 'NOT_FOUND', 'File');
    const like = '%"' + f.id + '"%';
    const kyc = D.one('SELECT contract_no FROM kyc_documents WHERE file_id=? LIMIT 1', f.id);
    const tomb = D.one('SELECT t.case_id, c.branch_id, c.entity_id FROM tombscare_orders t LEFT JOIN cases c ON c.id=t.case_id WHERE t.evidence_file_ids LIKE ? LIMIT 1', like);
    const rep = D.one('SELECT c.branch_id, c.entity_id FROM repatriations r JOIN cases c ON c.id=r.case_id WHERE r.docs LIKE ? LIMIT 1', like);
    const ok = f.uploaded_by === ctx.user.id || (kyc && (ctx.can(P.SCHEME_R) || ctx.can(P.KYC))) || (tomb && ctx.can(P.CASE_R) && (!tomb.case_id || ctx.inScope(tomb.branch_id, tomb.entity_id))) || (rep && ctx.can(P.CASE_R) && ctx.inScope(rep.branch_id, rep.entity_id));
    if (!ok) throw new AppError(403, 'FORBIDDEN', 'Not permitted');
    D.audit(ctx, 'File', f.id, 'Viewed'); return { __file: require('path').join(D.dataDir, 'files', f.sha256), __mime: f.mime, __name: f.name };
  });
}

module.exports = { schema, migrate, ensure, seedDemo, routes, syncMembers, runInvoices, kycRequired, bucketOf, addMonths, DOC_TYPES, BUCKETS };
