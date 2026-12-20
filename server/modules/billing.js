'use strict';
/* Invoices, payments and the two payment gates (12 Dec spec §2, §3 entitlement settlement, §5 QC and mortuary billing,
   §8 financial clearance, §9 accounting; 26 Nov modules 4 body tag, 9 QC, 12 invoicing).
   • The customer invoice is built from the completed fiche technique (event 'fiche.completed'): every chosen item at its price,
     plan-covered items shown at zero as "plan cover". An issued invoice is never edited: a later fiche revision adds a draft for
     the difference, or a draft credit note for what was removed.
   • Payments are recorded by Sales or Finance and only count once a second person confirms them (maker-checker).
   • Start gate: a Scheme case with unpaid contributions is put On hold and cannot be activated until Sales records the settlement.
   • Release / dispatch gate: the body cannot leave for the funeral before Sales records the payment clearance (every issued
     customer invoice settled, nothing left in draft). Setting 'payment_gate' = 'block' (default) or 'warn'.
   • Body tag ES-YYYY-NNNNN issued at the QC check-in (gap-free, a cancelled tag stays on record), QC photo references
     (never the photos) with their deletion date, intercompany recharges (idempotent by source key) and the case close. */
const D = require('../db');
const N = require('../services/notify');
const sse = require('../services/sse');
const bus = require('./bus');
const CAT = require('./catalogue');
const { AppError, rid, str, num, parseTime, ymd, round2, HR, DAY } = require('../util');

const schema = `
CREATE TABLE IF NOT EXISTS invoices(id TEXT PRIMARY KEY, no TEXT UNIQUE, case_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('customer','credit','scheme-recharge')),
  entity_id TEXT, payer_name TEXT, status TEXT NOT NULL CHECK(status IN ('Draft','Issued','Cancelled')), created_at INTEGER, created_by TEXT, issued_at INTEGER, issued_by TEXT,
  subtotal REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, vat REAL NOT NULL DEFAULT 0, vat_rate REAL NOT NULL DEFAULT 0, vat_included INTEGER NOT NULL DEFAULT 1, balance REAL NOT NULL DEFAULT 0,
  mra_status TEXT NOT NULL DEFAULT 'Not submitted' CHECK(mra_status IN ('Not submitted','Submitted','Accepted','Rejected')), mra_ref TEXT, mra_at INTEGER,
  source_rev INTEGER, credit_for TEXT, reason TEXT, cancel_reason TEXT);
CREATE INDEX IF NOT EXISTS invoices_case ON invoices(case_id, status);
CREATE TABLE IF NOT EXISTS invoice_lines(id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id), seq INTEGER NOT NULL DEFAULT 0, item_id TEXT, label TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1, unit_price REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0, included INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS invoice_lines_inv ON invoice_lines(invoice_id);
-- an issued invoice is never edited (backstop for the application rule)
CREATE TRIGGER IF NOT EXISTS invoice_lines_locked_i BEFORE INSERT ON invoice_lines WHEN (SELECT status FROM invoices WHERE id=NEW.invoice_id)<>'Draft' BEGIN SELECT RAISE(ABORT, 'INVOICE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS invoice_lines_locked_u BEFORE UPDATE ON invoice_lines WHEN (SELECT status FROM invoices WHERE id=OLD.invoice_id)<>'Draft' BEGIN SELECT RAISE(ABORT, 'INVOICE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS invoice_lines_locked_d BEFORE DELETE ON invoice_lines WHEN (SELECT status FROM invoices WHERE id=OLD.invoice_id)<>'Draft' BEGIN SELECT RAISE(ABORT, 'INVOICE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS invoices_locked BEFORE UPDATE OF case_id, kind, payer_name, entity_id, subtotal, total, vat, vat_rate, vat_included, credit_for ON invoices WHEN OLD.status<>'Draft' BEGIN SELECT RAISE(ABORT, 'INVOICE_LOCKED'); END;
CREATE TRIGGER IF NOT EXISTS invoices_no_delete BEFORE DELETE ON invoices WHEN OLD.status<>'Draft' BEGIN SELECT RAISE(ABORT, 'INVOICE_LOCKED'); END;
CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, invoice_id TEXT, amount REAL NOT NULL CHECK(amount>0),
  method TEXT NOT NULL CHECK(method IN ('cash','card','bank transfer','cheque','juice')), reference TEXT, payer_name TEXT, received_at INTEGER NOT NULL, recorded_by TEXT NOT NULL, recorded_name TEXT, recorded_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('Recorded','Confirmed','Rejected')), confirmed_by TEXT, confirmed_name TEXT, confirmed_at INTEGER, reject_reason TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS payments_case ON payments(case_id, status);
CREATE TABLE IF NOT EXISTS scheme_clearances(case_id TEXT PRIMARY KEY, contract_no TEXT, status TEXT NOT NULL CHECK(status IN ('Clear','On hold','Cleared')), arrears_months INTEGER, sheet_arrears TEXT,
  amount REAL, payment_ref TEXT, held_at INTEGER, cleared_by TEXT, cleared_at INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS clearances(case_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('Not cleared','Cleared','Invalidated')), cleared_by TEXT, cleared_at INTEGER, total REAL, reason TEXT, invalidated_at INTEGER);
CREATE TABLE IF NOT EXISTS body_tags(tag TEXT PRIMARY KEY, case_id TEXT NOT NULL, issued_at INTEGER NOT NULL, issued_by TEXT, status TEXT NOT NULL CHECK(status IN ('Active','Cancelled')), cancel_reason TEXT, cancelled_by TEXT, cancelled_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS body_tags_one_active ON body_tags(case_id) WHERE status='Active';
CREATE TRIGGER IF NOT EXISTS body_tags_no_delete BEFORE DELETE ON body_tags BEGIN SELECT RAISE(ABORT, 'BODY_TAG_KEPT'); END;
CREATE TABLE IF NOT EXISTS qc_photos(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, checkpoint TEXT NOT NULL CHECK(checkpoint IN ('entrance','post_preparation','pre_release')), ref TEXT NOT NULL,
  taken_by TEXT, taken_at INTEGER NOT NULL, recorded_by TEXT, delete_by TEXT NOT NULL, deleted_at INTEGER, deleted_confirmed_by TEXT, deletion_note TEXT);
CREATE TABLE IF NOT EXISTS intercompany(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, from_entity TEXT NOT NULL, to_entity TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('mortuary','chapel','floral','logistics','suppliers')),
  basis TEXT, amount REAL NOT NULL DEFAULT 0, markup REAL NOT NULL DEFAULT 0, status TEXT NOT NULL CHECK(status IN ('Draft','PO raised','Invoiced')), po_ref TEXT, so_ref TEXT, invoice_ref TEXT,
  created_at INTEGER, created_by TEXT, updated_at INTEGER, source_key TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS case_close(case_id TEXT PRIMARY KEY, operational_at INTEGER, operational_by TEXT, financial_at INTEGER, financial_by TEXT, checklist TEXT);
`;

/* ---------- settings ---------- */
const DEFAULTS = {
  payment_gate: 'block', vat_rate: 0.15, vat_rates: {}, vat_included: true, payment_gate_kinds: ['Funeral', 'Repatriation'],
  intercompany_markup: { mortuary: 0, chapel: 0, floral: 0, logistics: 0, suppliers: 0 }, chapel_hour_rate: 0,
  intercompany_entities: { mortuary: 'Mortuary', chapel: 'Elie Rental', floral: "Jackie's Floral", logistics: 'Logistics', suppliers: 'Suppliers' },
  qc_photo_retention_days: 90, scheme_recharge_auto: false, clearance_days: 3
};
const set = k => D.setting(k, DEFAULTS[k]);
function ensure(D) { for (const [k, v] of Object.entries(DEFAULTS)) D.run('INSERT OR IGNORE INTO settings(k, v) VALUES(?, ?)', k, JSON.stringify(v)); }
const gateMode = () => set('payment_gate') === 'warn' ? 'warn' : 'block';
const vatRateFor = entityId => { const m = set('vat_rates') || {}; const r = m[entityId] != null ? +m[entityId] : +set('vat_rate'); return Number.isFinite(r) && r >= 0 && r < 1 ? r : 0.15; };

/* ---------- helpers ---------- */
const getCase = id => { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); return c; };
const colsOf = t => { try { return D.all('PRAGMA table_info(' + t + ')').map(c => c.name); } catch (e) { return []; } };
const pick = (cols, names) => names.find(n => cols.includes(n));
const firstTable = names => names.find(n => colsOf(n).length);
const ITEM = Object.fromEntries(CAT.ALL_ITEMS.map(i => [i.id, i]));
const FAC = Object.fromEntries(CAT.FACILITIES.map(f => [f.id, f]));
const needAny = (ctx, perms, what) => { if (!perms.some(p => ctx.can(p))) ctx.need(perms[0], what); };
const sysCtx = now => ({ user: { id: 'system', username: 'system', role: 'system' }, now: now || Date.now(), can: () => true, need() { }, write() { }, scope() { }, inScope: () => true, notSelf() { } });
const notifySales = (c, title, body, dedupe) => { if (c.sales_by) N.notify({ userId: c.sales_by, title, body, link: 'case:' + c.id, dedupe: dedupe + ':u' }); else N.notify({ role: 'Sales Officer', title, body, link: 'case:' + c.id, dedupe }); };

/** Price of an item in the price list (Settings → Price list, kept by the fiche module), read defensively; 0 when unknown. */
function priceOf(itemId) {
  const t = firstTable(['price_list', 'prices', 'price_items']); if (!t || !itemId) return 0;
  const c = colsOf(t), idc = pick(c, ['item_id', 'id', 'item']), pc = pick(c, ['price', 'unit_price', 'amount']); if (!idc || !pc) return 0;
  const r = D.one('SELECT ' + pc + ' p FROM ' + t + ' WHERE ' + idc + '=?' + (c.includes('active') ? ' AND active=1' : '') + (c.includes('from_date') ? ' ORDER BY from_date DESC' : '') + ' LIMIT 1', itemId);
  return r && Number.isFinite(+r.p) ? +r.p : 0;
}

/* ---------- reading the fiche (owned by the fiche module: read defensively) ---------- */
function normLine(r) {
  const item = r.item_id || r.item || r.service_id || r.catalogue_id || null, cat = ITEM[item];
  const qty = Number.isFinite(+r.qty) ? +r.qty : Number.isFinite(+r.quantity) ? +r.quantity : 1;
  let unit = r.unit_price != null ? +r.unit_price : r.price != null ? +r.price : r.unit != null && Number.isFinite(+r.unit) ? +r.unit : null;
  const amt = r.amount != null ? +r.amount : r.total != null ? +r.total : null;
  if ((unit == null || !Number.isFinite(unit)) && amt != null && qty) unit = amt / qty;
  const included = !!(+r.included || +r.covered || +r.plan_cover || +r.in_plan || +r.entitled || r.included === true);
  const label = String(r.label || r.name || r.en || r.description || (cat && cat.en) || item || 'Item').slice(0, 300);
  const covered = r.covered_qty != null ? +r.covered_qty : r.included_qty != null ? +r.included_qty : r.plan_qty != null ? +r.plan_qty : null;
  const base = { item_id: item, label, unit_price: round2(Number.isFinite(unit) ? unit : 0) };
  if (!included && covered > 0 && covered < qty) return [Object.assign({}, base, { qty: covered, included: true }), Object.assign({}, base, { qty: qty - covered, included: false })];
  if (!included && covered >= qty && qty > 0) return [Object.assign({}, base, { qty, included: true })];
  return qty ? [Object.assign(base, { qty, included })] : [];
}
/** Lines of the fiche for a case and revision: from the event payload when the fiche module passes them, else from its tables. */
function ficheLines(caseId, rev, payload) {
  if (payload && Array.isArray(payload.lines)) return payload.lines.flatMap(normLine);
  const lc = colsOf('fiche_lines'); if (!lc.length) return null;
  const fc = colsOf('fiches'), revc = pick(lc, ['rev', 'revision']);
  let rows = [];
  if (lc.includes('case_id')) {
    let r = revc && rev != null ? rev : revc ? (D.one('SELECT MAX(' + revc + ') r FROM fiche_lines WHERE case_id=?', caseId) || {}).r : null;
    rows = D.all('SELECT * FROM fiche_lines WHERE case_id=?' + (revc && r != null ? ' AND ' + revc + '=?' : ''), ...[caseId].concat(revc && r != null ? [r] : []));
  } else if (lc.includes('fiche_id') && fc.includes('case_id')) {
    const frev = pick(fc, ['rev', 'revision']);
    const f = D.one('SELECT * FROM fiches WHERE case_id=?' + (frev && rev != null ? ' AND ' + frev + '=?' : '') + (frev ? ' ORDER BY ' + frev + ' DESC' : '') + ' LIMIT 1', ...[caseId].concat(frev && rev != null ? [rev] : []));
    if (!f) return null;
    rows = D.all('SELECT * FROM fiche_lines WHERE fiche_id=?' + (revc && rev != null ? ' AND ' + revc + '=?' : ''), ...[f.id].concat(revc && rev != null ? [rev] : []));
  } else return null;
  if (lc.includes('selected')) rows = rows.filter(r => +r.selected !== 0);
  ['removed', 'deleted'].forEach(k => { if (lc.includes(k)) rows = rows.filter(r => !+r[k]); });
  if (lc.includes('status')) rows = rows.filter(r => !/^(removed|cancelled|deleted)$/i.test(r.status || ''));
  return rows.flatMap(normLine);
}
function payerFor(c, payload) {
  if (payload && payload.payer) return String(payload.payer).slice(0, 200);
  const fc = colsOf('fiches'), pc = pick(fc, ['payer_name', 'payer', 'client_name']);
  if (fc.includes('data') && fc.includes('case_id')) { const f = D.one('SELECT data FROM fiches WHERE case_id=?', c.id), d = f ? D.J(f.data, {}) : {}; const n = (d.resp && d.resp.name) || (d.payer && d.payer.name); if (n) return String(n).slice(0, 200); } // the responsible person / chef de famille
  if (pc && fc.includes('case_id')) { const f = D.one('SELECT ' + pc + ' p FROM fiches WHERE case_id=? AND ' + pc + ' IS NOT NULL' + (fc.includes('rev') ? ' ORDER BY rev DESC' : '') + ' LIMIT 1', c.id); if (f && f.p) return String(f.p); }
  const sh = D.J(c.call_sheet, {}); return sh.contact_name || c.caller_name || 'Responsible person (to confirm)';
}

/* ---------- invoices ---------- */
const linesOf = invId => D.all('SELECT * FROM invoice_lines WHERE invoice_id=? ORDER BY seq', invId);
function totals(lines, rate, included) {
  const sub = round2(lines.reduce((s, l) => s + (+l.amount || 0), 0));
  if (included) return { subtotal: sub, total: sub, vat: round2(sub * rate / (1 + rate)) };
  const vat = round2(sub * rate); return { subtotal: sub, total: round2(sub + vat), vat };
}
const mkLine = (l, qty) => ({ item_id: l.item_id || null, label: l.label, qty: +(+qty).toFixed(4), unit_price: round2(+l.unit_price || 0), included: l.included ? 1 : 0, amount: l.included ? 0 : round2(qty * (+l.unit_price || 0)) });
const lineKey = l => [l.item_id || '', l.label, round2(+l.unit_price || 0), l.included ? 1 : 0].join('|');
const sig = lines => lines.map(l => lineKey(l) + '#' + l.qty).sort().join(';');
/** Total the customer is expected to pay for the case: customer invoices less credit notes, drafts included. */
const expected = caseId => round2(D.all("SELECT kind, total FROM invoices WHERE case_id=? AND status<>'Cancelled' AND kind IN ('customer','credit')", caseId).reduce((s, i) => s + (i.kind === 'credit' ? -i.total : i.total), 0));
function writeDraft(ctx, c, kind, lines, o) {
  o = o || {}; const ex = D.one("SELECT * FROM invoices WHERE case_id=? AND kind=? AND status='Draft'" + (kind === 'credit' ? " AND reason LIKE 'Fiche revision%'" : '') + ' ORDER BY created_at DESC LIMIT 1', c.id, kind); // a credit note drafted by hand is never rebuilt
  if (!lines.length) { if (ex && o.auto) { D.update('invoices', ex.id, { status: 'Cancelled', cancel_reason: 'Superseded by fiche revision ' + o.rev }); D.audit(ctx, 'Invoice', ex.id, 'Draft superseded', null, { rev: o.rev }); } return null; }
  if (ex && sig(linesOf(ex.id)) === sig(lines)) { if (o.rev != null && ex.source_rev !== o.rev) D.update('invoices', ex.id, { source_rev: o.rev }); return ex.id; }
  o.changed = true; // a new or amended draft invalidates the payment clearance even when the net total is unchanged (12 Dec spec §8)
  const rate = ex ? ex.vat_rate : vatRateFor(c.entity_id), incl = ex ? !!ex.vat_included : !!set('vat_included'), t = totals(lines, rate, incl);
  let id = ex && ex.id;
  if (ex) { D.run('DELETE FROM invoice_lines WHERE invoice_id=?', id); D.update('invoices', id, Object.assign({ source_rev: o.rev != null ? o.rev : ex.source_rev, balance: t.total, credit_for: kind === 'credit' ? (o.creditFor || ex.credit_for) : null, reason: o.reason || ex.reason }, t)); }
  else { id = rid(kind === 'credit' ? 'CND' : kind === 'scheme-recharge' ? 'SRD' : 'INVD'); D.insert('invoices', Object.assign({ id, no: null, case_id: c.id, kind, entity_id: c.entity_id, payer_name: o.payer || payerFor(c), status: 'Draft', created_at: ctx.now, created_by: ctx.user.username, vat_rate: rate, vat_included: incl ? 1 : 0, balance: t.total, mra_status: 'Not submitted', source_rev: o.rev != null ? o.rev : null, credit_for: kind === 'credit' ? o.creditFor || null : null, reason: o.reason || null }, t)); }
  lines.forEach((l, i) => D.insert('invoice_lines', Object.assign({ id: rid('IL'), invoice_id: id, seq: i + 1 }, l)));
  D.audit(ctx, 'Invoice', id, ex ? 'Draft rebuilt' : 'Draft created', ex ? { total: ex.total } : null, { kind, total: t.total, lines: lines.length, rev: o.rev }, o.reason);
  return id;
}
/** Build or rebuild the draft customer invoice from the fiche. Idempotent per case and revision: the same fiche gives the same drafts. */
function build(ctx, caseId, rev, payload) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) return { skipped: 'case not found' };
  const lines = ficheLines(caseId, rev, payload); if (!lines) return { skipped: 'no fiche lines to read' };
  const before = expected(caseId), payer = payerFor(c, payload);
  const target = new Map(); lines.forEach(l => { const k = lineKey(l), t = target.get(k); if (t) t.qty += l.qty; else target.set(k, Object.assign({}, l)); });
  const issuedRows = D.all("SELECT l.*, i.kind FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.case_id=? AND i.status='Issued' AND i.kind IN ('customer','credit')", caseId);
  const issued = new Map(); issuedRows.forEach(l => { const k = lineKey(l), t = issued.get(k) || Object.assign({}, l, { qty: 0 }); t.qty += (l.kind === 'credit' ? -1 : 1) * l.qty; issued.set(k, t); });
  const hasIssued = !!D.one("SELECT 1 FROM invoices WHERE case_id=? AND kind='customer' AND status='Issued'", caseId);
  let plus = [], minus = [];
  for (const k of new Set([...target.keys(), ...issued.keys()])) {
    const t = target.get(k), i = issued.get(k), d = +((t ? t.qty : 0) - (i ? i.qty : 0)).toFixed(4);
    if (d > 0) plus.push(mkLine(t || i, d)); else if (d < 0) minus.push(mkLine(t || i, -d));
  }
  if (hasIssued) { plus = plus.filter(l => l.amount); minus = minus.filter(l => l.amount); } // after the first issue only chargeable differences matter
  else minus = [];
  const lastIssued = D.one("SELECT id FROM invoices WHERE case_id=? AND kind='customer' AND status='Issued' ORDER BY issued_at DESC, no DESC LIMIT 1", caseId);
  const oc = { rev, payer, auto: true, reason: hasIssued ? 'Fiche revision ' + rev + ' — difference to the issued invoice' : null }, ok = { rev, payer, auto: true, creditFor: lastIssued && lastIssued.id, reason: 'Fiche revision ' + rev + ' — items removed or reduced' };
  const r = { rev, customer: writeDraft(ctx, c, 'customer', plus, oc), credit: writeDraft(ctx, c, 'credit', minus, ok) };
  if (set('scheme_recharge_auto') && c.client_type === 'Scheme') { // plan-covered items recharged to the scheme at their price-list value (rule to approve)
    const cov = lines.filter(l => l.included).map(l => Object.assign(mkLine(Object.assign({}, l, { included: false, unit_price: l.unit_price || priceOf(l.item_id) }), l.qty)));
    if (!D.one("SELECT 1 FROM invoices WHERE case_id=? AND kind='scheme-recharge' AND status='Issued'", caseId)) r.scheme = writeDraft(ctx, c, 'scheme-recharge', cov, { rev, payer: 'Funeral Scheme', auto: true, reason: 'Plan entitlements used' });
  }
  recompute(caseId);
  const after = expected(caseId);
  if (after !== before || oc.changed || ok.changed) invalidate(ctx, c, (after !== before ? 'The invoice total changed' : 'A new or amended invoice') + ' (fiche revision ' + rev + ')');
  bus.emit('invoice.changed', { caseId }, ctx); sse.change('case', caseId);
  return r;
}
/** Balances: credit notes and confirmed payments allocated to their invoice first, the rest to the oldest invoice. */
function recompute(caseId) {
  const inv = D.all("SELECT * FROM invoices WHERE case_id=? AND kind='customer' AND status='Issued' ORDER BY issued_at, no", caseId);
  const bal = Object.fromEntries(inv.map(i => [i.id, i.total])); let pool = 0;
  const apply = (target, amt) => { if (target && bal[target] != null) { const a = Math.min(Math.max(bal[target], 0), amt); bal[target] -= a; amt -= a; } pool += amt; };
  D.all("SELECT * FROM invoices WHERE case_id=? AND kind='credit' AND status='Issued' ORDER BY issued_at", caseId).forEach(cn => apply(cn.credit_for, cn.total));
  D.all("SELECT * FROM payments WHERE case_id=? AND status='Confirmed' ORDER BY received_at, recorded_at", caseId).forEach(p => apply(p.invoice_id, p.amount));
  for (const i of inv) { const a = Math.min(Math.max(bal[i.id], 0), pool); bal[i.id] -= a; pool -= a; }
  inv.forEach(i => { const b = round2(bal[i.id]); if (b !== i.balance) D.run('UPDATE invoices SET balance=? WHERE id=?', b, i.id); });
  D.run("UPDATE invoices SET balance=total WHERE case_id=? AND status='Draft'", caseId);
  D.run("UPDATE invoices SET balance=0 WHERE case_id=? AND (status='Cancelled' OR (kind='credit' AND status='Issued'))", caseId);
  return { credit: round2(pool) };
}
function summary(caseId) {
  const inv = D.all("SELECT * FROM invoices WHERE case_id=? AND status<>'Cancelled' AND kind IN ('customer','credit')", caseId);
  const issued = inv.filter(i => i.status === 'Issued'), drafts = inv.filter(i => i.status === 'Draft');
  const pays = D.all('SELECT * FROM payments WHERE case_id=?', caseId), conf = pays.filter(p => p.status === 'Confirmed');
  const billed = round2(issued.reduce((s, i) => s + (i.kind === 'credit' ? -i.total : i.total), 0)), paid = round2(conf.reduce((s, p) => s + p.amount, 0));
  const balance = round2(issued.filter(i => i.kind === 'customer').reduce((s, i) => s + Math.max(i.balance, 0), 0));
  return { applies: inv.some(i => i.kind === 'customer'), billed, draft_total: round2(drafts.reduce((s, i) => s + (i.kind === 'credit' ? -i.total : i.total), 0)), drafts: drafts.length, issued: issued.length, paid, balance,
    credit: round2(Math.max(0, paid - billed)), unconfirmed: round2(pays.filter(p => p.status === 'Recorded').reduce((s, p) => s + p.amount, 0)) };
}
function clearanceOf(caseId) {
  const s = summary(caseId), cl = D.one('SELECT * FROM clearances WHERE case_id=?', caseId) || { status: 'Not cleared' };
  const why = !s.applies ? 'No customer invoice yet' : s.drafts ? 'A draft invoice or credit note is not issued yet' : s.balance > 0 ? 'Balance due Rs ' + s.balance.toFixed(2) : null;
  return Object.assign({}, s, { status: cl.status, cleared_by: cl.cleared_by || null, cleared_at: cl.cleared_at || null, reason: cl.reason || null, can_clear: !why && cl.status !== 'Cleared', blocker: why });
}
function invalidate(ctx, c, reason) {
  const cl = D.one('SELECT * FROM clearances WHERE case_id=?', c.id); if (!cl || cl.status !== 'Cleared') return false;
  D.update('clearances', c.id, { status: 'Invalidated', reason, invalidated_at: ctx.now }, 'case_id');
  D.audit(ctx, 'Payment clearance', c.id, 'Clearance invalidated', { status: 'Cleared' }, { status: 'Invalidated' }, reason);
  notifySales(c, 'Payment clearance invalidated — ' + c.id, reason + '. Clear the case again once settled.', 'clinv:' + c.id + ':' + ctx.now);
  return true;
}
function getInv(id) { const i = D.one('SELECT * FROM invoices WHERE id=? OR no=?', id, id); if (!i) throw new AppError(404, 'NOT_FOUND', 'Invoice not found'); return i; }
function issue(ctx, invId, guardPeriod) {
  return D.tx(() => {
    const i = getInv(invId), c = getCase(i.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (i.status !== 'Draft') throw new AppError(409, 'NOT_DRAFT', 'Only a draft can be issued; this invoice is ' + i.status.toLowerCase() + '.');
    if (guardPeriod) guardPeriod(ctx.now, 'invoices');
    const lines = linesOf(i.id); if (!lines.length) throw new AppError(409, 'EMPTY_INVOICE', 'The invoice has no lines.');
    if (i.kind === 'credit') {
      const base = i.credit_for && D.one("SELECT * FROM invoices WHERE id=? AND status='Issued' AND kind='customer'", i.credit_for);
      if (!base) throw new AppError(409, 'NO_INVOICE_TO_CREDIT', 'Issue the customer invoice before its credit note.');
      const credited = D.one("SELECT COALESCE(SUM(total),0) t FROM invoices WHERE credit_for=? AND kind='credit' AND status='Issued'", base.id).t;
      if (round2(credited + i.total) > round2(base.total + 0.001)) throw new AppError(409, 'CREDIT_TOO_HIGH', 'The credit notes would exceed invoice ' + base.no + '.');
    }
    const y = ymd(ctx.now).slice(0, 4), pre = { customer: 'INV', credit: 'CN', 'scheme-recharge': 'SR' }[i.kind];
    const no = D.nextNo(pre.toLowerCase() + ':' + y, pre + '-' + y + '-', 4);
    D.update('invoices', i.id, { status: 'Issued', no, issued_at: ctx.now, issued_by: ctx.user.username });
    recompute(c.id);
    D.audit(ctx, 'Invoice', no, 'Issued', { status: 'Draft' }, { status: 'Issued', kind: i.kind, total: i.total, payer: '(restricted)' });
    bus.emit('invoice.changed', { caseId: c.id }, ctx); sse.change('case', c.id);
    return invoiceOut(D.one('SELECT * FROM invoices WHERE id=?', i.id));
  });
}
function credit(ctx, invId, b) {
  return D.tx(() => {
    const i = getInv(invId), c = getCase(i.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (i.kind !== 'customer' || i.status !== 'Issued') throw new AppError(409, 'NOT_ISSUED', 'A credit note is raised against an issued customer invoice.');
    const reason = str(b.reason, 'Reason for the credit note', { max: 300 }), amount = round2(num(b.amount, 'Amount', { min: 0.01 }));
    const credited = D.one("SELECT COALESCE(SUM(total),0) t FROM invoices WHERE credit_for=? AND kind='credit' AND status<>'Cancelled'", i.id).t;
    if (round2(credited + amount) > i.total) throw new AppError(409, 'CREDIT_TOO_HIGH', 'At most Rs ' + round2(i.total - credited).toFixed(2) + ' can still be credited on ' + i.no + '.');
    // the amount is entered as the customer sees it: convert back to the line amount when VAT is added on top
    const lineAmt = i.vat_included ? amount : round2(amount / (1 + i.vat_rate));
    const before = expected(c.id), id = rid('CND'), t = totals([{ amount: lineAmt }], i.vat_rate, !!i.vat_included);
    D.insert('invoices', Object.assign({ id, no: null, case_id: c.id, kind: 'credit', entity_id: i.entity_id, payer_name: i.payer_name, status: 'Draft', created_at: ctx.now, created_by: ctx.user.username, vat_rate: i.vat_rate, vat_included: i.vat_included, balance: t.total, mra_status: 'Not submitted', credit_for: i.id, reason }, t));
    D.insert('invoice_lines', { id: rid('IL'), invoice_id: id, seq: 1, item_id: null, label: String(b.label || 'Credit on ' + i.no + ' — ' + reason).slice(0, 300), qty: 1, unit_price: lineAmt, amount: lineAmt, included: 0 });
    D.audit(ctx, 'Invoice', id, 'Credit note drafted', null, { for: i.no, total: t.total }, reason);
    invalidate(ctx, c, 'A credit note was raised on ' + i.no); void before;
    bus.emit('invoice.changed', { caseId: c.id }, ctx); sse.change('case', c.id);
    return invoiceOut(D.one('SELECT * FROM invoices WHERE id=?', id));
  });
}
function cancelDraft(ctx, invId, b) {
  return D.tx(() => {
    const i = getInv(invId), c = getCase(i.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (i.status !== 'Draft') throw new AppError(409, 'NOT_DRAFT', 'An issued invoice is never cancelled or edited: raise a credit note.');
    const reason = str(b.reason, 'Reason', { max: 300 }); D.update('invoices', i.id, { status: 'Cancelled', cancel_reason: reason });
    D.audit(ctx, 'Invoice', i.id, 'Draft cancelled', null, null, reason); recompute(c.id); bus.emit('invoice.changed', { caseId: c.id }, ctx); sse.change('case', c.id); return { ok: true };
  });
}
function editDraft(ctx, invId, b) {
  return D.tx(() => {
    const i = getInv(invId), c = getCase(i.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (i.status !== 'Draft') throw new AppError(409, 'NOT_DRAFT', 'Only a draft can be changed.');
    const ch = {}; if ('payer_name' in b) ch.payer_name = str(b.payer_name, 'Payer', { max: 200 });
    if ('vat_included' in b) { ch.vat_included = b.vat_included && b.vat_included !== 'false' ? 1 : 0; Object.assign(ch, totals(linesOf(i.id), i.vat_rate, !!ch.vat_included)); ch.balance = ch.total; }
    if (!Object.keys(ch).length) return invoiceOut(i);
    const before = expected(c.id); D.update('invoices', i.id, ch); D.audit(ctx, 'Invoice', i.id, 'Draft changed', null, Object.assign({}, ch, ch.payer_name ? { payer_name: '(restricted)' } : {}));
    if (expected(c.id) !== before) invalidate(ctx, c, 'The draft invoice total changed');
    sse.change('case', c.id); return invoiceOut(D.one('SELECT * FROM invoices WHERE id=?', i.id));
  });
}
const MRA_NEXT = { 'Not submitted': ['Submitted'], Submitted: ['Accepted', 'Rejected'], Rejected: ['Submitted'], Accepted: [] };
function mraStatus(ctx, invId, b) {
  return D.tx(() => {
    const i = getInv(invId), c = getCase(i.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (i.status !== 'Issued') throw new AppError(409, 'NOT_ISSUED', 'Only an issued invoice is submitted to the MRA.');
    const to = String(b.status || ''); if (!(MRA_NEXT[i.mra_status] || []).includes(to)) throw new AppError(409, 'INVALID_TRANSITION', 'The MRA status cannot move from ' + i.mra_status + ' to ' + (to || '—') + (i.mra_status === 'Accepted' ? ' (already accepted: no second submission).' : '.'));
    D.update('invoices', i.id, { mra_status: to, mra_ref: b.ref ? String(b.ref).slice(0, 80) : i.mra_ref, mra_at: ctx.now });
    D.audit(ctx, 'Invoice', i.no, 'MRA e-invoice status', { mra: i.mra_status }, { mra: to, ref: b.ref || null }, b.note); sse.change('case', c.id); return { ok: true, mra_status: to };
  });
}
function invoiceOut(i) { return i && Object.assign({}, i, { vat_included: !!i.vat_included, lines: linesOf(i.id).map(l => Object.assign(l, { included: !!l.included })) }); }

/* ---------- payments (maker-checker) ---------- */
const METHODS = ['cash', 'card', 'bank transfer', 'cheque', 'juice'];
function recordPayment(ctx, caseId, b, guardPeriod) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.status === 'Cancelled') throw new AppError(409, 'CASE_CLOSED', 'This case is cancelled.');
    const amount = round2(num(b.amount, 'Amount', { min: 0.01 })), method = String(b.method || '').toLowerCase();
    if (!METHODS.includes(method)) throw new AppError(400, 'METHOD', 'Choose the payment method: ' + METHODS.join(', ') + '.');
    const reference = method === 'cash' ? (b.reference ? String(b.reference).slice(0, 80) : null) : str(b.reference, 'Payment reference (receipt, transaction or cheque number)', { max: 80 });
    if (reference && D.one("SELECT 1 FROM payments WHERE method=? AND reference=? AND status<>'Rejected'", method, reference)) throw new AppError(409, 'DUPLICATE', 'A payment with this ' + method + ' reference is already recorded.');
    let inv = null; if (b.invoice_id) { inv = getInv(b.invoice_id); if (inv.case_id !== caseId || inv.kind !== 'customer' || inv.status === 'Cancelled') throw new AppError(400, 'INVOICE', 'Choose a customer invoice of this case.'); }
    const at = b.received_at ? parseTime(b.received_at, 'date received') : ctx.now; if (at > ctx.now + 5 * 6e4) throw new AppError(400, 'FUTURE_DATE', 'The payment date is in the future.');
    if (guardPeriod) guardPeriod(at, 'payments');
    const id = rid('PAY'); D.insert('payments', { id, case_id: caseId, invoice_id: inv ? inv.id : null, amount, method, reference, payer_name: b.payer_name ? String(b.payer_name).slice(0, 200) : null, received_at: at, recorded_by: ctx.user.id, recorded_name: ctx.user.username, recorded_at: ctx.now, status: 'Recorded', note: b.note ? String(b.note).slice(0, 300) : null });
    D.audit(ctx, 'Payment', id, 'Recorded', null, { case: caseId, amount, method, reference, invoice: inv ? inv.no || inv.id : null });
    N.notify({ role: 'Finance Manager', title: 'Payment to confirm — ' + caseId, body: 'Rs ' + amount.toFixed(2) + ' by ' + method + ' recorded by ' + ctx.user.username + '.', link: 'case:' + caseId, dedupe: 'payrec:' + id });
    sse.change('case', caseId); return { id, status: 'Recorded' };
  });
}
function decidePayment(ctx, payId, ok, b) {
  return D.tx(() => {
    const p = D.one('SELECT * FROM payments WHERE id=?', payId); if (!p) throw new AppError(404, 'NOT_FOUND', 'Payment not found');
    const c = getCase(p.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (p.status !== 'Recorded') throw new AppError(409, 'ALREADY_DONE', 'This payment is already ' + p.status.toLowerCase() + '.');
    ctx.notSelf(p.recorded_by, 'a payment');
    const reason = ok ? null : str(b && b.reason, 'Reason for rejecting the payment', { max: 300 });
    D.update('payments', p.id, { status: ok ? 'Confirmed' : 'Rejected', confirmed_by: ctx.user.id, confirmed_name: ctx.user.username, confirmed_at: ctx.now, reject_reason: reason });
    recompute(c.id);
    D.audit(ctx, 'Payment', p.id, ok ? 'Confirmed' : 'Rejected', { status: 'Recorded' }, { status: ok ? 'Confirmed' : 'Rejected', amount: p.amount }, reason);
    const s = clearanceOf(c.id);
    if (ok) { bus.emit('payment.confirmed', { caseId: c.id, paymentId: p.id }, ctx); notifySales(c, 'Payment confirmed — ' + c.id, s.can_clear ? 'Every invoice is settled: record the payment clearance.' : 'Balance due Rs ' + s.balance.toFixed(2) + '.', 'payok:' + p.id); }
    else { const u = D.one('SELECT id FROM users WHERE id=?', p.recorded_by); if (u) N.notify({ userId: u.id, title: 'Payment rejected — ' + c.id, body: reason, link: 'case:' + c.id, dedupe: 'payno:' + p.id }); }
    sse.change('case', c.id); return { ok: true, status: ok ? 'Confirmed' : 'Rejected', clearance: s };
  });
}

/* ---------- payment clearance (Sales) and the gates ---------- */
function clear(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id); recompute(caseId);
    const s = clearanceOf(caseId);
    if (!s.applies) throw new AppError(409, 'NO_INVOICE', 'There is no customer invoice for this case yet (complete the fiche technique first).');
    if (s.status === 'Cleared') throw new AppError(409, 'ALREADY_DONE', 'The payment clearance is already recorded.');
    if (s.drafts) throw new AppError(409, 'DRAFT_INVOICE', 'Issue (or cancel) the draft invoice or credit note first: ' + s.blocker + '.');
    if (s.balance > 0) throw new AppError(409, 'BALANCE_DUE', 'Every invoice must be settled before the clearance: balance due Rs ' + s.balance.toFixed(2) + (s.unconfirmed ? ' (Rs ' + s.unconfirmed.toFixed(2) + ' recorded but not yet confirmed by Finance)' : '') + '.');
    const row = { status: 'Cleared', cleared_by: ctx.user.username, cleared_at: ctx.now, total: s.billed, reason: b && b.note ? String(b.note).slice(0, 300) : null, invalidated_at: null };
    if (D.one('SELECT 1 FROM clearances WHERE case_id=?', caseId)) D.update('clearances', caseId, row, 'case_id'); else D.insert('clearances', Object.assign({ case_id: caseId }, row));
    D.audit(ctx, 'Payment clearance', caseId, 'Payment clearance recorded', { status: s.status }, { status: 'Cleared', billed: s.billed, paid: s.paid }, row.reason);
    N.notify({ role: 'Operations Manager', title: 'Payment cleared — ' + caseId, body: 'The body may leave for the funeral once QC releases it.', link: 'case:' + caseId, dedupe: 'clok:' + caseId + ':' + ctx.now });
    sse.change('case', caseId); return clearanceOf(caseId);
  });
}
/** Payment gate used at the release from the morgue and at the dispatch of the funeral run. Returns { ok, warning } or throws. */
function paymentGate(ctx, c, where) {
  if (typeof c === 'string') c = getCase(c);
  const s = clearanceOf(c.id); if (!s.applies || s.status === 'Cleared') return { ok: true };
  const msg = 'Payment clearance by Sales is required before the body leaves for the funeral (' + (s.status === 'Invalidated' ? 'clearance invalidated: ' + (s.reason || 'invoice changed') : s.blocker || 'clearance not recorded') + ').';
  if (gateMode() === 'block') { D.auditAlways(ctx, 'Payment gate', c.id, 'Refused — ' + where, null, { balance: s.balance, drafts: s.drafts, clearance: s.status }, msg); throw new AppError(409, 'PAYMENT_NOT_CLEARED', msg); }
  D.audit(ctx, 'Payment gate', c.id, 'Passed with a warning — ' + where, null, { balance: s.balance, clearance: s.status }, msg);
  ['Finance Manager', 'Operations Manager'].forEach(role => N.notify({ role, title: 'Body left without payment clearance — ' + c.id, body: msg, prio: 'High', link: 'case:' + c.id, dedupe: 'gatewarn:' + c.id + ':' + where }));
  notifySales(c, 'Body left without payment clearance — ' + c.id, msg, 'gatewarn:' + c.id + ':' + where + ':s');
  return { ok: true, warning: msg };
}
/** Dispatch gate (ops.transition → Dispatched): a run of a funeral mission needs payment clearance; transfers and collections do not. */
function dispatchGate(ctx, run) {
  const m = D.one('SELECT kind, case_id FROM missions WHERE id=?', run.mission_id);
  if (!m || !m.case_id || !(set('payment_gate_kinds') || []).includes(m.kind)) return { ok: true };
  return paymentGate(ctx, m.case_id, 'dispatch of run ' + run.id);
}
/* Start gate: unpaid scheme contributions block the start of the funeral process (12 Dec spec §3, UAT-14). */
function arrearsText(t) {
  const s = String(t == null ? '' : t).trim(); if (!s) return 0;
  if (/^(none|nil|no|non|aucun|0+([.,]0+)?)\b/i.test(s)) return 0;
  const n = /(\d+([.,]\d+)?)/.exec(s); return n ? +n[1].replace(',', '.') : 1;
}
function arrearsOf(c, now) {
  const sh = D.J(c.call_sheet, {}), ct = c.contract_no && D.one('SELECT * FROM contracts WHERE no=?', c.contract_no);
  const months = ct ? require('../engine/intake').monthsOutstanding(ct.paid_to, now) : null, sheet = arrearsText(sh.scheme_arrears);
  return { owing: sheet > 0 || months > 0, months: months == null ? null : months, sheet: sh.scheme_arrears || null, contract: ct ? ct.no : null };
}
function startGate(ctx, caseId) {
  const res = D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.client_type !== 'Scheme' || c.intake_status === 'Active') return { ok: true };
    const sc = D.one('SELECT * FROM scheme_clearances WHERE case_id=?', caseId); if (sc && sc.status === 'Cleared') return { ok: true };
    const SL = require('./schemelink'), a = SL.external() ? SL.gateFacts(c) : arrearsOf(c, ctx.now);
    const row = { contract_no: a.contract, status: a.owing ? 'On hold' : 'Clear', arrears_months: a.months, sheet_arrears: a.sheet, held_at: a.owing ? (sc && sc.held_at) || ctx.now : null };
    if (sc) D.update('scheme_clearances', caseId, row, 'case_id'); else D.insert('scheme_clearances', Object.assign({ case_id: caseId }, row));
    if (!a.owing) return { ok: true };
    const msg = a.msg || 'Scheme contributions are outstanding' + (a.months ? ' (' + a.months + ' month' + (a.months === 1 ? '' : 's') + ')' : a.sheet ? ' (' + a.sheet + ')' : '') + ': Sales must record the arrears settlement with its payment reference before the funeral process starts.';
    if (!sc || sc.status !== 'On hold') { D.audit(ctx, 'Scheme clearance', caseId, 'Case put on hold — scheme arrears', null, { months: a.months, sheet: a.sheet }); notifySales(c, 'Scheme arrears — case on hold ' + caseId, msg, 'schhold:' + caseId); }
    return { ok: false, msg };
  });
  if (res.ok) return res;
  if (gateMode() === 'block') { D.auditAlways(ctx, 'Scheme clearance', caseId, 'Activation refused — scheme arrears', null, null, res.msg); throw new AppError(409, 'SCHEME_ARREARS', res.msg); }
  return { ok: true, warning: res.msg };
}
function schemeClear(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.client_type !== 'Scheme') throw new AppError(409, 'NOT_SCHEME', 'Only a Scheme case has a scheme arrears clearance.');
    const sc = D.one('SELECT * FROM scheme_clearances WHERE case_id=?', caseId);
    if (sc && sc.status === 'Cleared') throw new AppError(409, 'ALREADY_DONE', 'The arrears settlement is already recorded.');
    const a = arrearsOf(c, ctx.now), ref = str(b.payment_ref, 'Payment reference of the arrears settlement', { max: 80 }), amount = round2(num(b.amount, 'Amount settled', { min: 0 }));
    const months = b.arrears_months != null && b.arrears_months !== '' ? num(b.arrears_months, 'Months settled', { min: 0, max: 600 }) : a.months;
    const row = { contract_no: a.contract, status: 'Cleared', arrears_months: months, sheet_arrears: a.sheet, amount, payment_ref: ref, cleared_by: ctx.user.username, cleared_at: ctx.now, note: b.note ? String(b.note).slice(0, 300) : null };
    if (sc) D.update('scheme_clearances', caseId, row, 'case_id'); else D.insert('scheme_clearances', Object.assign({ case_id: caseId, held_at: null }, row));
    D.audit(ctx, 'Scheme clearance', caseId, 'Scheme arrears settled', { status: sc ? sc.status : null }, { status: 'Cleared', months, amount, ref }, row.note);
    bus.emit('scheme.arrears_settled', { caseId, contractNo: a.contract, months, amount, paymentRef: ref }, ctx);
    if (c.sfr_id) { const u = D.one('SELECT id FROM users WHERE employee_id=? AND active=1', c.sfr_id); if (u) N.notify({ userId: u.id, title: 'Scheme arrears settled — ' + caseId, body: 'The case can be activated.', link: 'case:' + caseId, dedupe: 'schok:' + caseId }); }
    sse.change('case', caseId); return D.one('SELECT * FROM scheme_clearances WHERE case_id=?', caseId);
  });
}

/* ---------- body tag (26 Nov module 4) ---------- */
function issueTag(ctx, caseId) {
  const ex = D.one("SELECT * FROM body_tags WHERE case_id=? AND status='Active'", caseId); if (ex) return ex.tag;
  const y = ymd(ctx.now).slice(0, 4), tag = D.nextNo('bodytag:' + y, 'ES-' + y + '-', 5);
  D.insert('body_tags', { tag, case_id: caseId, issued_at: ctx.now, issued_by: ctx.user.username, status: 'Active' });
  D.audit(ctx, 'Body tag', tag, 'Issued', null, { case: caseId }); return tag;
}
function cancelTag(ctx, tag, b) {
  return D.tx(() => {
    const t = D.one('SELECT * FROM body_tags WHERE tag=?', tag); if (!t) throw new AppError(404, 'NOT_FOUND', 'Body tag not found');
    const c = getCase(t.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (t.status !== 'Active') throw new AppError(409, 'ALREADY_DONE', 'This tag is already cancelled.');
    const reason = str(b.reason, 'Reason for cancelling the tag', { max: 300 });
    D.update('body_tags', tag, { status: 'Cancelled', cancel_reason: reason, cancelled_by: ctx.user.username, cancelled_at: ctx.now }, 'tag');
    D.audit(ctx, 'Body tag', tag, 'Cancelled', { status: 'Active' }, { status: 'Cancelled' }, reason);
    N.notify({ role: 'Operations Manager', title: 'Body tag cancelled — ' + c.id, body: tag + ' · ' + reason, link: 'case:' + c.id, dedupe: 'tagx:' + tag });
    sse.change('case', c.id); return { ok: true };
  });
}

/* ---------- QC photo references (the photos stay on company phones; only the reference and the deletion are kept) ---------- */
const CHECKPOINTS = ['entrance', 'post_preparation', 'pre_release'];
function addPhoto(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    const cp = String(b.checkpoint || ''); if (!CHECKPOINTS.includes(cp)) throw new AppError(400, 'CHECKPOINT', 'Choose the QC checkpoint: entrance, post_preparation or pre_release.');
    const ref = str(b.ref, 'Evidence reference (phone and album or file number — never the photo)', { max: 120 });
    if (/^data:|base64,/i.test(ref)) throw new AppError(400, 'NO_PHOTOS', 'Record only the reference: the photographs stay on the company phone.');
    const at = b.taken_at ? parseTime(b.taken_at, 'time taken') : ctx.now, days = Math.min(90, Math.max(60, +set('qc_photo_retention_days') || 90));
    const id = rid('QCP'); D.insert('qc_photos', { id, case_id: caseId, checkpoint: cp, ref, taken_by: b.taken_by ? String(b.taken_by).slice(0, 80) : ctx.user.username, taken_at: at, recorded_by: ctx.user.username, delete_by: ymd(at + days * DAY) });
    D.audit(ctx, 'QC photo reference', id, 'Recorded', null, { case: caseId, checkpoint: cp, delete_by: ymd(at + days * DAY) }); sse.change('case', caseId); return { id, delete_by: ymd(at + days * DAY) };
  });
}
function photoDeleted(ctx, id, b) {
  return D.tx(() => {
    const p = D.one('SELECT * FROM qc_photos WHERE id=?', id); if (!p) throw new AppError(404, 'NOT_FOUND', 'Photo reference not found');
    const c = getCase(p.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (p.deleted_at) throw new AppError(409, 'ALREADY_DONE', 'Deletion already confirmed.');
    D.update('qc_photos', id, { deleted_at: ctx.now, deleted_confirmed_by: ctx.user.username, deletion_note: b && b.note ? String(b.note).slice(0, 300) : null });
    D.audit(ctx, 'QC photo reference', id, 'Deletion from the company phone confirmed', null, { case: p.case_id, early: ymd(ctx.now) < p.delete_by }); return { ok: true };
  });
}

/* ---------- intercompany recharges (12 Dec spec §5 mortuary billing, §9) ---------- */
/** Net lines billed for the case (issued and draft customer invoices less credit notes) with a price for plan-covered items. */
function netLines(caseId) {
  const m = new Map();
  D.all("SELECT l.*, i.kind FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.case_id=? AND i.status<>'Cancelled' AND i.kind IN ('customer','credit')", caseId).forEach(l => {
    const k = l.item_id || l.label, t = m.get(k) || { item_id: l.item_id, label: l.label, qty: 0, unit: 0 }; t.qty += (l.kind === 'credit' ? -1 : 1) * l.qty; if (+l.unit_price > 0) t.unit = +l.unit_price; m.set(k, t);
  });
  return [...m.values()].filter(x => x.qty > 0).map(x => Object.assign(x, { unit: x.unit || priceOf(x.item_id) }));
}
function chapelHours(caseId) {
  const cols = colsOf('facility_bookings'); if (!cols.length || !cols.includes('case_id')) return [];
  const fc = pick(cols, ['facility_id', 'facility', 'resource_id', 'resource']), sc = pick(cols, ['start', 'start_at', 'starts_at', 'from_at', 'from_ms']), ec = pick(cols, ['end', 'end_at', 'ends_at', 'to_at', 'to_ms']);
  if (!fc || !sc || !ec) return [];
  return D.all('SELECT * FROM facility_bookings WHERE case_id=?', caseId).filter(b => !cols.includes('status') || !/cancel/i.test(b.status || ''))
    .filter(b => (FAC[b[fc]] && FAC[b[fc]].kind === 'chapel') || /^CH-/.test(b[fc] || '')).map(b => ({ facility: b[fc], hours: Math.max(0, (+b[ec] - +b[sc]) / HR) }));
}
function generateIntercompany(ctx, caseId) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) return [];
  const mk = set('intercompany_markup') || {}, ent = set('intercompany_entities') || DEFAULTS.intercompany_entities, out = [];
  const put = (kind, key, basis, cost) => {
    const markup = +mk[kind] || 0, amount = round2(cost * (1 + markup)), ex = D.one('SELECT * FROM intercompany WHERE source_key=?', key);
    if (ex) { if (ex.status === 'Draft' && (ex.amount !== amount || ex.basis !== basis)) { D.update('intercompany', ex.id, { amount, basis, markup, updated_at: ctx.now }); D.audit(ctx, 'Intercompany', ex.id, 'Draft recharge updated', { amount: ex.amount }, { amount }); } out.push(ex.id); return; }
    const id = rid('IC'); D.insert('intercompany', { id, case_id: caseId, from_entity: ent[kind] || kind, to_entity: c.entity_id, kind, basis, amount, markup, status: 'Draft', created_at: ctx.now, created_by: ctx.user.username, updated_at: ctx.now, source_key: key });
    D.audit(ctx, 'Intercompany', id, 'Recharge generated', null, { case: caseId, kind, amount }); out.push(id);
  };
  const lines = netLines(caseId), care = lines.filter(l => ITEM[l.item_id] && ITEM[l.item_id].cat === 'care');
  if (care.length) put('mortuary', 'mortuary:' + caseId, care.map(l => l.label + ' × ' + l.qty).join('; ').slice(0, 500), care.reduce((s, l) => s + l.qty * l.unit, 0));
  const ch = chapelHours(caseId), rate = +set('chapel_hour_rate') || 0;
  const chItems = lines.filter(l => ITEM[l.item_id] && ITEM[l.item_id].section === 'cer-chapel');
  if (ch.length || chItems.length) {
    const hours = round2(ch.reduce((s, x) => s + x.hours, 0));
    put('chapel', 'chapel:' + caseId, (ch.length ? hours + ' h · ' + [...new Set(ch.map(x => (FAC[x.facility] || {}).name || x.facility))].join(', ') : chItems.map(l => l.label).join(', ')) + (rate ? ' at the hourly tariff' : ' (price list until the hourly tariff is set)'),
      rate && ch.length ? hours * rate : chItems.reduce((s, l) => s + l.qty * l.unit, 0));
  }
  if (colsOf('flower_orders').length) {
    const fl = D.all("SELECT id, total FROM flower_orders WHERE case_id=? AND status<>'Cancelled'", caseId);
    if (fl.length) put('floral', 'floral:' + caseId, fl.length + ' flower order(s): ' + fl.map(f => f.id).join(', ').slice(0, 400), fl.reduce((s, f) => s + (+f.total || 0), 0));
  }
  return out;
}
const IC_NEXT = { Draft: 'PO raised', 'PO raised': 'Invoiced' };
function advanceIntercompany(ctx, id, b) {
  return D.tx(() => {
    const x = D.one('SELECT * FROM intercompany WHERE id=?', id); if (!x) throw new AppError(404, 'NOT_FOUND', 'Recharge not found');
    const c = getCase(x.case_id); ctx.scope(c.branch_id, c.entity_id);
    const to = IC_NEXT[x.status]; if (!to) throw new AppError(409, 'ALREADY_DONE', 'This recharge is already invoiced.');
    const ch = { status: to, updated_at: ctx.now };
    if (to === 'PO raised') { ch.po_ref = b.po_ref ? String(b.po_ref).slice(0, 60) : 'PO-' + x.id; ch.so_ref = b.so_ref ? String(b.so_ref).slice(0, 60) : 'SO-' + x.id; }
    else ch.invoice_ref = str(b.invoice_ref, 'Invoice reference of the supplying entity', { max: 60 });
    D.update('intercompany', id, ch); D.audit(ctx, 'Intercompany', id, to, { status: x.status }, ch); return D.one('SELECT * FROM intercompany WHERE id=?', id);
  });
}

/* ---------- case close (12 Dec spec §8 operational closure, UAT-07) ---------- */
const DONE_REQ = /^(issued|returned|waived|closed|cancelled|consumed|delivered|done|completed|fulfilled)$/i, DONE_RENT = /^(closed|cancelled|reconciled|waived)$/i;
function closeChecklist(caseId) {
  const ev = D.all('SELECT kind FROM morgue_events WHERE case_id=?', caseId).map(e => e.kind);
  const req = (() => { const t = firstTable(['requirements', 'store_requirements']); if (!t) return null; const cols = colsOf(t); if (!cols.includes('case_id') || !cols.includes('status')) return null; return D.all('SELECT * FROM ' + t + ' WHERE case_id=?', caseId).filter(r => !DONE_REQ.test(r.status || '')); })();
  const rent = (() => { const t = firstTable(['rentals', 'store_rentals']); if (!t) return null; const cols = colsOf(t); if (!cols.includes('case_id') || !cols.includes('status')) return null; return D.all('SELECT * FROM ' + t + ' WHERE case_id=?', caseId).filter(r => !DONE_RENT.test(r.status || '')); })();
  const photos = D.one('SELECT COUNT(*) n FROM qc_photos WHERE case_id=?', caseId).n;
  return [
    { key: 'store', label: 'Store requirements issued, returned or waived', ok: req == null ? true : !req.length, detail: req == null ? 'Store module not installed' : req.length ? req.length + ' open' : 'All done' },
    { key: 'rentals', label: 'Rentals returned and closed', ok: rent == null ? true : !rent.length, detail: rent == null ? 'Store module not installed' : rent.length ? rent.length + ' open' : 'All closed' },
    { key: 'released', label: 'Body released by QC', ok: ev.includes('released'), detail: ev.includes('released') ? 'Released' : 'No release recorded' },
    { key: 'photos', label: 'QC photo references recorded', ok: !ev.includes('checkin') || photos > 0, detail: photos + ' reference(s)' }
  ];
}
function closeOperational(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    const cc = D.one('SELECT * FROM case_close WHERE case_id=?', caseId); if (cc && cc.operational_at) throw new AppError(409, 'ALREADY_DONE', 'The case is already operationally closed.');
    const list = closeChecklist(caseId), open = list.filter(x => !x.ok), waive = b.waive_reason ? String(b.waive_reason).trim().slice(0, 300) : '';
    const deviations = str(b.deviations, 'Deviations, delays or additional items (write "None" if there were none)', { max: 1000 });
    if (open.length && !waive) throw new AppError(409, 'CLOSE_CHECKLIST', 'Not ready to close: ' + open.map(x => x.label + ' (' + x.detail + ')').join('; ') + '. Complete them or give the reason for the waiver.');
    const checklist = { items: list.map(x => Object.assign({}, x, { waived: !x.ok })), deviations, waive_reason: waive || null };
    const row = { operational_at: ctx.now, operational_by: ctx.user.username, checklist: JSON.stringify(checklist) };
    if (cc) D.update('case_close', caseId, row, 'case_id'); else D.insert('case_close', Object.assign({ case_id: caseId }, row));
    generateIntercompany(ctx, caseId);
    D.audit(ctx, 'Case close', caseId, 'Operationally closed', null, { open: open.map(x => x.key) }, waive || null);
    N.notify({ role: 'Finance Manager', title: 'Final billing and costing review — ' + caseId, body: 'The case is operationally closed.' + (open.length ? ' Waived: ' + open.map(x => x.label).join(', ') + '.' : ''), link: 'case:' + caseId, dedupe: 'opclose:' + caseId });
    sse.change('case', caseId); return closeOut(caseId);
  });
}
function closeFinancial(ctx, caseId) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    const cc = D.one('SELECT * FROM case_close WHERE case_id=?', caseId);
    if (!cc || !cc.operational_at) throw new AppError(409, 'NOT_OPERATIONALLY_CLOSED', 'Close the case operationally first.');
    if (cc.financial_at) throw new AppError(409, 'ALREADY_DONE', 'The case is already financially closed.');
    recompute(caseId); const s = summary(caseId);
    if (s.drafts) throw new AppError(409, 'DRAFT_INVOICE', 'Issue or cancel every draft invoice and credit note first.');
    if (s.unconfirmed) throw new AppError(409, 'PAYMENT_TO_CONFIRM', 'A payment of Rs ' + s.unconfirmed.toFixed(2) + ' is still waiting for confirmation by Finance.');
    if (s.balance > 0) throw new AppError(409, 'BALANCE_DUE', 'Balance due Rs ' + s.balance.toFixed(2) + ': every invoice must be settled.');
    const ic = generateIntercompany(ctx, caseId);
    D.update('case_close', caseId, { financial_at: ctx.now, financial_by: ctx.user.username }, 'case_id');
    D.audit(ctx, 'Case close', caseId, 'Financially closed', null, { billed: s.billed, paid: s.paid, credit: s.credit, intercompany: ic.length });
    bus.emit('case.closed', { caseId }, ctx); sse.change('case', caseId); return closeOut(caseId);
  });
}
function closeOut(caseId) { const cc = D.one('SELECT * FROM case_close WHERE case_id=?', caseId); return Object.assign({ case_id: caseId }, cc || {}, { checklist: cc ? D.J(cc.checklist, null) : null, current: closeChecklist(caseId) }); }

/* ---------- events ---------- */
const safely = (what, fn) => (payload, ctx) => {
  try { D.tx(() => fn(payload || {}, ctx || sysCtx())); }
  catch (e) { // a shortfall in billing never blocks the module that emitted the event: it is logged for Finance
    console.error('[billing] ' + what + ': ' + e.message);
    try { D.run('INSERT INTO integration_log(at, system, direction, endpoint, status, message, ref) VALUES(?,?,?,?,?,?,?)', Date.now(), 'billing', 'internal', what, 'Failed', String(e.message).slice(0, 500), payload && payload.caseId); } catch (e2) { }
  }
};
bus.on('fiche.completed', safely('fiche.completed', (p, ctx) => build(ctx, p.caseId, p.rev, p)));
bus.on('case.released', safely('case.released', (p, ctx) => generateIntercompany(ctx, p.caseId)));

/* ---------- hooks called from the engine (intake, morgue, ops) ---------- */
/** Morgue release: QC 3 after the cold room is checked by morgue.js; this checks the payment and announces the release. */
function releaseGate(ctx, c) { return paymentGate(ctx, c, 'release from the morgue'); }
function afterRelease(ctx, caseId) { bus.emit('case.released', { caseId }, ctx); }

/* ---------- output for the case page ---------- */
function caseBilling(ctx, caseId) {
  recompute(caseId);
  return { case_id: caseId, mode: gateMode(), invoices: D.all("SELECT * FROM invoices WHERE case_id=? ORDER BY CASE status WHEN 'Cancelled' THEN 1 ELSE 0 END, created_at", caseId).map(invoiceOut),
    payments: D.all('SELECT * FROM payments WHERE case_id=? ORDER BY received_at', caseId), clearance: clearanceOf(caseId), scheme: D.one('SELECT * FROM scheme_clearances WHERE case_id=?', caseId),
    tags: D.all('SELECT * FROM body_tags WHERE case_id=? ORDER BY issued_at', caseId), photos: D.all('SELECT * FROM qc_photos WHERE case_id=? ORDER BY taken_at', caseId),
    intercompany: D.all('SELECT * FROM intercompany WHERE case_id=? ORDER BY kind', caseId), close: closeOut(caseId), me: ctx.user.id };
}

/* ---------- routes ---------- */
function routes(r, { P, guardPeriod }) {
  const READ = [P.BILL, P.BILL_CONFIRM, P.FIN_R], inCase = (ctx, id) => { const c = getCase(id); ctx.scope(c.branch_id, c.entity_id); return c; };
  r('GET', '/api/cases/:id/billing', (ctx, q, b, req, p) => { needAny(ctx, READ, 'see invoices and payments'); inCase(ctx, p.id); return caseBilling(ctx, p.id); });
  r('GET', '/api/invoices', (ctx, q) => {
    needAny(ctx, READ, 'see invoices');
    const rows = D.all("SELECT i.*, c.branch_id, c.entity_id case_entity, c.funeral_at FROM invoices i JOIN cases c ON c.id=i.case_id WHERE (?='' OR i.status=?) AND (?='' OR i.kind=?) AND (?='' OR i.mra_status=?) AND (?='' OR i.case_id LIKE ? OR i.no LIKE ?) ORDER BY COALESCE(i.issued_at, i.created_at) DESC LIMIT 500",
      q.status || '', q.status || '', q.kind || '', q.kind || '', q.mra || '', q.mra || '', q.q || '', '%' + (q.q || '') + '%', '%' + (q.q || '') + '%');
    return rows.filter(x => ctx.inScope(x.branch_id, x.case_entity));
  });
  r('GET', '/api/invoices/:id', (ctx, q, b, req, p) => { needAny(ctx, READ, 'see invoices'); const i = getInv(p.id); inCase(ctx, i.case_id); return invoiceOut(i); });
  r('POST', '/api/cases/:id/invoices/rebuild', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'rebuild the draft invoice'); inCase(ctx, p.id); return D.tx(() => { const res = build(ctx, p.id, b.rev != null ? +b.rev : null, null); if (res.skipped) throw new AppError(409, 'NO_FICHE', 'Nothing to build: ' + res.skipped + ' (complete the fiche technique first).'); return res; }); });
  r('POST', '/api/invoices/:id/issue', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'issue invoices'); return issue(ctx, p.id, guardPeriod); });
  r('POST', '/api/invoices/:id/credit', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'raise credit notes'); return credit(ctx, p.id, b); });
  r('POST', '/api/invoices/:id/cancel', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'cancel draft invoices'); return cancelDraft(ctx, p.id, b); });
  r('PATCH', '/api/invoices/:id', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'change draft invoices'); return editDraft(ctx, p.id, b); });
  r('POST', '/api/invoices/:id/mra', (ctx, q, b, req, p) => { ctx.write(P.BILL_CONFIRM, 'update the MRA e-invoice status'); return mraStatus(ctx, p.id, b); });
  r('GET', '/api/payments', (ctx, q) => {
    needAny(ctx, READ, 'see payments');
    return D.all("SELECT p.*, c.branch_id, c.entity_id FROM payments p JOIN cases c ON c.id=p.case_id WHERE (?='' OR p.status=?) AND (?='' OR p.case_id LIKE ?) ORDER BY p.recorded_at DESC LIMIT 500", q.status || '', q.status || '', q.q || '', '%' + (q.q || '') + '%')
      .filter(x => ctx.inScope(x.branch_id, x.entity_id)).map(x => Object.assign(x, { mine: x.recorded_by === ctx.user.id }));
  });
  r('POST', '/api/cases/:id/payments', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'record payments'); return recordPayment(ctx, p.id, b, guardPeriod); });
  r('POST', '/api/payments/:id/confirm', (ctx, q, b, req, p) => { ctx.write(P.BILL_CONFIRM, 'confirm payments'); return decidePayment(ctx, p.id, true, b); });
  r('POST', '/api/payments/:id/reject', (ctx, q, b, req, p) => { ctx.write(P.BILL_CONFIRM, 'reject payments'); return decidePayment(ctx, p.id, false, b); });
  r('POST', '/api/cases/:id/clearance', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'record the payment clearance'); return clear(ctx, p.id, b); });
  r('POST', '/api/cases/:id/scheme-clearance', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'record the scheme arrears settlement'); return schemeClear(ctx, p.id, b); });
  r('GET', '/api/clearance', (ctx, q) => {
    needAny(ctx, READ, 'see payment clearances'); const now = Date.now(), days = Math.min(30, Math.max(1, +q.days || +set('clearance_days') || 3));
    const cases = D.all("SELECT * FROM cases WHERE status NOT IN ('Cancelled','Closed') AND ((funeral_at BETWEEN ? AND ?) OR id IN (SELECT case_id FROM invoices WHERE status<>'Cancelled') OR id IN (SELECT case_id FROM scheme_clearances WHERE status='On hold')) ORDER BY COALESCE(funeral_at, 9e15), id LIMIT 300", now - 12 * HR, now + days * DAY)
      .filter(c => ctx.inScope(c.branch_id, c.entity_id)).filter(c => !(D.one('SELECT financial_at FROM case_close WHERE case_id=?', c.id) || {}).financial_at);
    return { days, mode: gateMode(), cases: cases.map(c => { recompute(c.id); const s = clearanceOf(c.id), sc = D.one('SELECT status, arrears_months FROM scheme_clearances WHERE case_id=?', c.id);
      const state = sc && sc.status === 'On hold' ? 'On hold' : !s.applies ? 'No invoice yet' : s.status === 'Cleared' ? 'Cleared' : s.drafts ? 'Draft to issue' : s.balance > 0 ? 'Balance due' : 'Ready to clear';
      return { id: c.id, client_type: c.client_type, service_type: c.service_type, funeral_at: c.funeral_at, branch_id: c.branch_id, state, balance: s.balance, billed: s.billed, paid: s.paid, unconfirmed: s.unconfirmed, drafts: s.drafts, clearance: s.status, scheme: sc ? sc.status : null, arrears_months: sc ? sc.arrears_months : null }; }) };
  });
  r('GET', '/api/cases/:id/body-tags', (ctx, q, b, req, p) => { needAny(ctx, [P.CASE_R, P.MORGUE_W].concat(READ), 'see body tags'); inCase(ctx, p.id); return D.all('SELECT * FROM body_tags WHERE case_id=? ORDER BY issued_at', p.id); });
  r('POST', '/api/cases/:id/body-tags', (ctx, q, b, req, p) => { ctx.write(P.MORGUE_W, 'issue body tags'); return D.tx(() => { const c = inCase(ctx, p.id); if (c.status === 'Cancelled') throw new AppError(409, 'CASE_CLOSED', 'This case is cancelled.'); const tag = issueTag(ctx, p.id); sse.change('case', p.id); return D.one('SELECT * FROM body_tags WHERE tag=?', tag); }); });
  r('POST', '/api/body-tags/:tag/cancel', (ctx, q, b, req, p) => { ctx.write(P.MORGUE_W, 'cancel body tags'); return cancelTag(ctx, p.tag, b); });
  r('GET', '/api/body-tags/:tag', (ctx, q, b, req, p) => { needAny(ctx, [P.CASE_R, P.MORGUE_W], 'print body tags'); const t = D.one('SELECT * FROM body_tags WHERE tag=?', p.tag); if (!t) throw new AppError(404, 'NOT_FOUND', 'Body tag not found'); const c = inCase(ctx, t.case_id); return Object.assign({}, t, { branch_id: c.branch_id, service_type: c.service_type, internal_ref: c.internal_ref }); });
  r('POST', '/api/cases/:id/qc-photos', (ctx, q, b, req, p) => { ctx.write(P.MORGUE_W, 'record QC photo references'); return addPhoto(ctx, p.id, b); });
  r('GET', '/api/qc-photos/due', (ctx, q) => { needAny(ctx, [P.MORGUE_W, P.AUDIT], 'see QC photos due for deletion'); const until = q.until && /^\d{4}-\d{2}-\d{2}$/.test(q.until) ? q.until : ymd(Date.now() + 7 * DAY);
    return D.all('SELECT p.*, c.branch_id, c.entity_id FROM qc_photos p JOIN cases c ON c.id=p.case_id WHERE p.deleted_at IS NULL AND p.delete_by<=? ORDER BY p.delete_by', until).filter(x => ctx.inScope(x.branch_id, x.entity_id)).map(x => Object.assign(x, { overdue: x.delete_by < ymd(Date.now()) })); });
  r('POST', '/api/qc-photos/:id/deleted', (ctx, q, b, req, p) => { ctx.write(P.MORGUE_W, 'confirm the deletion of QC photos'); return photoDeleted(ctx, p.id, b); });
  r('GET', '/api/intercompany', (ctx, q) => { needAny(ctx, [P.BILL_CONFIRM, P.FIN_R], 'see intercompany recharges');
    return D.all("SELECT x.*, c.branch_id FROM intercompany x JOIN cases c ON c.id=x.case_id WHERE (?='' OR x.status=?) AND (?='' OR x.kind=?) ORDER BY x.created_at DESC LIMIT 500", q.status || '', q.status || '', q.kind || '', q.kind || '').filter(x => ctx.inScope(x.branch_id)); });
  r('POST', '/api/cases/:id/intercompany/generate', (ctx, q, b, req, p) => { ctx.write(P.BILL, 'generate intercompany recharges'); inCase(ctx, p.id); return D.tx(() => ({ ids: generateIntercompany(ctx, p.id) })); });
  r('POST', '/api/intercompany/:id/advance', (ctx, q, b, req, p) => { ctx.write(P.BILL_CONFIRM, 'raise intercompany orders and invoices'); return advanceIntercompany(ctx, p.id, b); });
  r('GET', '/api/cases/:id/close', (ctx, q, b, req, p) => { needAny(ctx, [P.CASE_R].concat(READ), 'see the case close'); inCase(ctx, p.id); return closeOut(p.id); });
  r('POST', '/api/cases/:id/close/operational', (ctx, q, b, req, p) => { ctx.write(P.CASE_W, 'close cases operationally'); return closeOperational(ctx, p.id, b); });
  r('POST', '/api/cases/:id/close/financial', (ctx, q, b, req, p) => { ctx.write(P.BILL_CONFIRM, 'close cases financially'); return closeFinancial(ctx, p.id); });
  r('GET', '/api/billing/settings', ctx => { needAny(ctx, READ.concat([P.SETTINGS]), 'see billing settings'); return Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, set(k)])); });
  r('PUT', '/api/billing/settings', (ctx, q, b) => {
    ctx.write(P.SETTINGS, 'change billing settings');
    return D.tx(() => {
      const ch = {};
      if ('payment_gate' in b) { if (!['block', 'warn'].includes(b.payment_gate)) throw new AppError(400, 'INVALID', 'payment_gate is block or warn.'); ch.payment_gate = b.payment_gate; }
      if ('vat_rate' in b) ch.vat_rate = num(b.vat_rate, 'VAT rate', { min: 0, max: 0.5 });
      if ('vat_included' in b) ch.vat_included = !!b.vat_included && b.vat_included !== 'false';
      if ('qc_photo_retention_days' in b) ch.qc_photo_retention_days = num(b.qc_photo_retention_days, 'Retention (days)', { min: 60, max: 90 });
      if ('chapel_hour_rate' in b) ch.chapel_hour_rate = num(b.chapel_hour_rate, 'Chapel hourly tariff', { min: 0 });
      if ('clearance_days' in b) ch.clearance_days = num(b.clearance_days, 'Days ahead', { min: 1, max: 30 });
      if ('scheme_recharge_auto' in b) ch.scheme_recharge_auto = !!b.scheme_recharge_auto && b.scheme_recharge_auto !== 'false';
      if ('intercompany_markup' in b && b.intercompany_markup && typeof b.intercompany_markup === 'object') ch.intercompany_markup = Object.fromEntries(Object.entries(b.intercompany_markup).filter(([k]) => DEFAULTS.intercompany_markup[k] != null).map(([k, v]) => [k, num(v, 'Markup ' + k, { min: 0, max: 5 })]));
      if ('vat_rates' in b && b.vat_rates && typeof b.vat_rates === 'object') ch.vat_rates = Object.fromEntries(Object.entries(b.vat_rates).map(([k, v]) => [String(k), num(v, 'VAT rate ' + k, { min: 0, max: 0.5 })]));
      const before = Object.fromEntries(Object.keys(ch).map(k => [k, set(k)]));
      Object.entries(ch).forEach(([k, v]) => D.setSetting(k, v)); D.audit(ctx, 'Settings', 'billing', 'Billing settings changed', before, ch, b.reason);
      return Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, set(k)]));
    });
  });
}

/* ---------- demo data (synthetic) ---------- */
function seedDemo(D, now) {
  const ctx = sysCtx(now), fin = Object.assign(sysCtx(now), { user: { id: 'U-seed-finance', username: 'finance (seed)', role: 'Finance Manager' } });
  let cases = D.all("SELECT DISTINCT case_id FROM invoices WHERE kind='customer' AND status<>'Cancelled' ORDER BY case_id LIMIT 2").map(x => x.case_id);
  if (cases.length < 2) { // the fiche demo gave no invoice: complete two synthetic fiches through the same event
    const pool = D.all("SELECT c.id FROM cases c WHERE c.status<>'Cancelled' AND c.intake_status='Active' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.case_id=c.id) AND NOT EXISTS (SELECT 1 FROM missions m JOIN runs r ON r.mission_id=m.id WHERE m.case_id=c.id AND m.kind IN ('Funeral','Repatriation') AND r.status NOT IN ('Cancelled','Completed','Approved','Closed')) ORDER BY c.registered DESC LIMIT 2").map(x => x.id);
    const p = (id, dflt) => priceOf(id) || dflt; // synthetic amounts only when the database has no price list
    const demo = [{ item_id: 'adm_pw', qty: 1, unit_price: p('adm_pw', 1000) }, { item_id: 'morgue_n1', qty: 2, unit_price: p('morgue_n1', 500) }, { item_id: 'bath', qty: 1, unit_price: p('bath', 800) },
      { item_id: 'c_loc_pine', qty: 1, unit_price: p('c_loc_pine', 9000) }, { item_id: 'hearse', qty: 1, unit_price: p('hearse', 3000), included: true }, { item_id: 'chairs', qty: 20, unit_price: p('chairs', 25) }]
      .map(l => Object.assign(l, { label: ITEM[l.item_id].en + (priceOf(l.item_id) ? '' : ' (synthetic price)') }));
    pool.filter(id => !cases.includes(id)).slice(0, 2 - cases.length).forEach(id => { { bus.emit('fiche.completed', { caseId: id, rev: 1, lines: demo }, ctx); cases.push(id); } });
  }
  cases = cases.slice(0, 2);
  cases.forEach((caseId, n) => {
    D.all("SELECT id FROM invoices WHERE case_id=? AND status='Draft' AND kind='customer'", caseId).forEach(i => { try { issue(Object.assign(sysCtx(now - 3 * HR), { user: { id: 'U-seed-sales', username: 'sales (seed)', role: 'Sales Officer' } }), i.id); } catch (e) { console.error('[billing demo]', e.message); } });
    const due = summary(caseId).balance; if (!due) return;
    const amount = n === 0 ? due : round2(due / 2), id = 'PAY-DEMO-' + (n + 1);
    D.insert('payments', { id, case_id: caseId, invoice_id: null, amount, method: n === 0 ? 'bank transfer' : 'cash', reference: n === 0 ? 'TRF-DEMO-0001 (synthetic)' : null, received_at: now - 2 * HR, recorded_by: 'U-seed-sales', recorded_name: 'sales (seed)', recorded_at: now - 2 * HR, status: 'Confirmed', confirmed_by: fin.user.id, confirmed_name: fin.user.username, confirmed_at: now - HR });
    recompute(caseId);
    if (n === 0) { try { clear(Object.assign(sysCtx(now - 30 * 6e4), { user: { id: 'U-seed-sales', username: 'sales (seed)', role: 'Sales Officer' } }), caseId, { note: 'Demo (synthetic)' }); } catch (e) { console.error('[billing demo]', e.message); } }
  });
}

module.exports = { schema, ensure, seedDemo, routes,
  // used by the engine hooks and by other modules
  startGate, releaseGate, afterRelease, dispatchGate, paymentGate, issueTag, clearanceOf, summary, build, recompute, generateIntercompany, closeChecklist, arrearsOf };
