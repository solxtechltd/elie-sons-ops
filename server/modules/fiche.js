'use strict';
/* Fiche technique — the SFR's form and the operational source of truth of a funeral (ERP 001: Fiche Technique, time planner,
   selection of services; specs of 26 Nov and 12 Dec). One fiche per case:
   1 personal information (deceased and responsible person), 2 death certificate and civil-status documents, 3 time planner
   (chapel, choir, singer, priest, pandit booked here; vehicle times only wanted here, Dispatch makes the runs),
   4 selection of services priced from the price list, with the scheme plan's entitlements at zero.
   Completing the fiche freezes a revision, confirms its bookings and tells the store, QC, operations, sales (and the florist).
   Prices are never kept in code: they live in price_items (Settings → Price list, or CSV import). */
const D = require('../db');
const N = require('../services/notify');
const sse = require('../services/sse');
const bus = require('./bus');
const CAT = require('./catalogue');
const core = require('./core');
const { AppError, rid, str, num, parseTime, localIso, ymd, at, MIN, HR, DAY, round2 } = require('../util');

const schema = `
CREATE TABLE IF NOT EXISTS price_items(id TEXT PRIMARY KEY, cat TEXT NOT NULL, section TEXT NOT NULL, en TEXT NOT NULL, fr TEXT, unit TEXT NOT NULL DEFAULT 'unit', price REAL, active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0, updated_at INTEGER, updated_by TEXT, CHECK(price IS NULL OR price >= 0));
CREATE TABLE IF NOT EXISTS facilities(id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, price REAL, open TEXT, close TEXT, active INTEGER NOT NULL DEFAULT 1, photo_file_id TEXT, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS facility_bookings(id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), case_id TEXT NOT NULL REFERENCES cases(id), start INTEGER NOT NULL, end INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'provisional', note TEXT, created_by TEXT, created_at INTEGER, cancelled_by TEXT, cancelled_at INTEGER, cancel_reason TEXT, CHECK(end > start));
CREATE INDEX IF NOT EXISTS facility_bookings_fac ON facility_bookings(facility_id, status, start);
CREATE INDEX IF NOT EXISTS facility_bookings_case ON facility_bookings(case_id);
CREATE TABLE IF NOT EXISTS fiches(case_id TEXT PRIMARY KEY REFERENCES cases(id), status TEXT NOT NULL DEFAULT 'Draft', rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL DEFAULT '{}', plan TEXT,
  total REAL NOT NULL DEFAULT 0, plan_cover REAL NOT NULL DEFAULT 0, advance REAL NOT NULL DEFAULT 0, balance REAL NOT NULL DEFAULT 0,
  signed_name TEXT, signed_at INTEGER, signature_file_id TEXT, completed_at INTEGER, completed_by TEXT, created_at INTEGER, created_by TEXT, updated_at INTEGER, updated_by TEXT);
CREATE TABLE IF NOT EXISTS fiche_lines(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES fiches(case_id), item_id TEXT, section TEXT, label TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, unit_price REAL,
  included INTEGER NOT NULL DEFAULT 0, upgrade INTEGER NOT NULL DEFAULT 0, amount REAL, note TEXT, sort INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS fiche_lines_case ON fiche_lines(case_id);
CREATE TABLE IF NOT EXISTS fiche_revisions(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT, reason TEXT, snapshot TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS fiche_revisions_case ON fiche_revisions(case_id, rev);
CREATE TABLE IF NOT EXISTS case_documents(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), doc_type TEXT NOT NULL, person TEXT, file_id TEXT, uploaded_by TEXT, uploaded_at INTEGER,
  verified_by TEXT, verified_at INTEGER, status TEXT NOT NULL DEFAULT 'Missing', note TEXT, versions TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS case_documents_case ON case_documents(case_id);
`;

/* ---------- reference data ---------- */
const ITEM = Object.fromEntries(CAT.ALL_ITEMS.map(i => [i.id, i]));
const SECTION = {}; CAT.CATALOGUE.forEach(c => c.sections.forEach(s => { SECTION[s.id] = Object.assign({ cat: c.key }, s); }));
const FAC_ITEM = {}; CAT.ALL_ITEMS.forEach(i => { if (i.facility) FAC_ITEM[i.facility] = i.id; });
const KINDS = ['chapel', 'choir', 'singer', 'priest', 'pandit', 'rack'];
const DOC_TYPES = ['NIC', 'Death certificate', 'Marriage certificate', 'Birth certificate', 'Other'];
const DOC_STATUS = ['Missing', 'Uploaded', 'Verified', 'Not applicable'];
const MEDICAL = ['Repatriation', 'Autopsy', 'Pacemaker'];
const RELIGIONS = ['Hindu', 'Catholic', 'Christian', 'Muslim', 'Tamil', 'Buddhist'];
const BUFFER_KEY = 'fiche_chapel_buffer_min';

function ensure() {
  let sort = 0;
  CAT.ALL_ITEMS.forEach(i => D.run('INSERT OR IGNORE INTO price_items(id, cat, section, en, fr, unit, price, active, sort) VALUES(?,?,?,?,?,?,NULL,1,?)', i.id, i.cat, i.section, i.en, i.fr || null, i.unit || 'unit', ++sort));
  // keep the catalogue's grouping and order current (never the price or the active flag someone set)
  sort = 0; CAT.ALL_ITEMS.forEach(i => D.run('UPDATE price_items SET cat=?, section=?, sort=? WHERE id=?', i.cat, i.section, ++sort, i.id));
  CAT.FACILITIES.forEach((f, n) => D.run('INSERT OR IGNORE INTO facilities(id, kind, name, price, open, close, active, sort) VALUES(?,?,?,NULL,?,?,1,?)', f.id, f.kind, f.name, f.open || null, f.close || null, n + 1));
  importFromEnv();
}

/* Price list import (Settings → Price list, or the PRICE_LIST_CSV_B64 server variable): "item_id,price" or "label,price" per line. */
function importCsv(ctx, csv) {
    const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const rows = parseCsv(csv); if (!rows.length) throw new AppError(400, 'EMPTY', 'Paste the CSV text: one line per service, "item_id,price" or "label,price".');
    const items = D.all('SELECT * FROM price_items'), byId = Object.fromEntries(items.map(i => [i.id.toLowerCase(), i]));
    let updated = 0, same = 0; const unmatched = [];
    rows.forEach((cells, i) => {
      const key = cells[0], price = toPrice(cells[cells.length - 1]);
      if (cells.length < 2 || price == null) { if (i === 0) return; unmatched.push({ line: i + 1, text: cells.join(','), why: 'No valid price' }); return; } // first line may be a header
      const k = norm(key), it = byId[k] || items.find(x => norm(x.en) === k) || items.find(x => norm(x.fr) === k);
      if (!it) { unmatched.push({ line: i + 1, text: cells.join(','), why: 'No service with this id or name' }); return; }
      if (it.price === price) { same++; return; }
      D.update('price_items', it.id, { price, updated_at: ctx.now, updated_by: ctx.user.username }); updated++;
      D.audit(ctx, 'Price list', it.id, 'Imported', { price: it.price }, { price }, 'CSV import');
    });
    return { ok: true, rows: rows.length, updated, unchanged: same, unmatched };
}
/* The real price list is confidential, so it is never in the code: the server variable PRICE_LIST_CSV_B64 (base64 of the CSV) is
   imported once per version of its content, so later changes made in Settings are not overwritten at every restart. */
function importFromEnv() {
  const b64 = process.env.PRICE_LIST_CSV_B64; if (!b64) return;
  const csv = Buffer.from(b64, 'base64').toString('utf8'), hash = require('crypto').createHash('sha256').update(csv).digest('hex');
  if (D.setting('price_list_env_hash', null) === hash) return;
  const ctx = { user: { id: 'system', username: 'system (price list variable)', role: 'system' }, now: Date.now() };
  let r; try { r = D.tx(() => importCsv(ctx, csv)); } catch (e) { console.error('[price list] PRICE_LIST_CSV_B64 could not be imported: ' + e.message); return; }
  D.setSetting('price_list_env_hash', hash);
  console.log('[price list] imported from PRICE_LIST_CSV_B64: ' + r.updated + ' updated, ' + r.unchanged + ' unchanged, ' + r.unmatched.length + ' not matched');
}

/* ---------- Mauritius NIC: letter + DDMMYY of birth + 6 digits + check character (ERP 001 nicInfo / dobFromNIC / ageFrom) ---------- */
const pad = n => String(n).padStart(2, '0');
function nicInfo(nic, now) {
  const m = String(nic || '').toUpperCase().replace(/\s/g, '').match(/^[A-Z](\d{2})(\d{2})(\d{2})\d{6}[A-Z0-9]$/);
  if (!m) return null;
  const dd = +m[1], mm = +m[2], yy = +m[3], nowY = new Date((now || Date.now()) + 4 * HR).getUTCFullYear(), cy = nowY % 100;
  const y = (yy <= cy ? 2000 : 1900) + yy, d = new Date(Date.UTC(y, mm - 1, dd));
  if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
  const ambiguous = yy <= cy && nowY - (1900 + yy) <= 115;
  return { dob: y + '-' + pad(mm) + '-' + pad(dd), ambiguous, alt: (1900 + yy) + '-' + pad(mm) + '-' + pad(dd) };
}
const dobFromNIC = (nic, now) => { const i = nicInfo(nic, now); return i ? i.dob : ''; };
function ageFrom(dob, on) {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number), ref = on && /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : ymd(Date.now());
  const [ry, rm, rd] = ref.split('-').map(Number);
  let a = ry - y; if (rm < m || (rm === m && rd < d)) a--;
  return a >= 0 ? a : null;
}

/* ---------- fiche fields (tabs 1 to 3) ---------- */
const T = n => ({ t: 'text', max: n }), DT = { t: 'dt' }, DATE = { t: 'date' };
const FIELDS = {
  person: { name: T(120), maiden_name: T(120), nic: { t: 'nic' }, dob: DATE, religion: T(40), height: { t: 'num', min: 30, max: 250, label: 'Height (cm)' }, weight: { t: 'num', min: 1, max: 300, label: 'Weight (kg)' },
    marital: T(40), profession: T(120), address: T(300), children: T(200), spouse: T(60) },
  resp: { relationship: T(60), phone: T(80), nic: { t: 'nic' }, name: T(120), address: T(300), city: T(80), country: T(80), email: T(120) },
  death: { where: { t: 'enum', o: ['Mauritius', 'Outside Mauritius'] }, country: T(80), location: T(200), date: DATE, time: { t: 'time' }, cause: T(120), doctor: T(120) },
  schedule: { collection_at: DT, collection_from: T(200), wake_place: T(200), wake_at: DT, church_place: T(200), church_at: DT, ceremony_at: DT, cemetery_place: T(200), final_at: DT,
    hearse_at: DT, hearse_from: T(200), hearse_to: T(200), van_at: DT, van_from: T(200), van_to: T(200), vehicles_note: T(500) }
};
/* who may read what: these fields identify the deceased or the family (like caseOut, they need deceased.read) */
const MASK = { person: ['name', 'maiden_name', 'nic', 'dob', 'address', 'profession', 'children', 'spouse', 'marital'], resp: ['phone', 'nic', 'name', 'address', 'city', 'country', 'email'], death: ['cause', 'doctor', 'location'] };

function cleanField(spec, v, label, now) {
  if (v == null || v === '') return '';
  if (spec.t === 'text') { const s = String(v).trim(); if (s.length > spec.max) throw new AppError(400, 'TOO_LONG', label + ' is too long'); return s; }
  if (spec.t === 'nic') { const s = String(v).toUpperCase().replace(/\s/g, ''); if (!nicInfo(s, now)) throw new AppError(400, 'INVALID_NIC', label + ' is not a valid NIC number (a letter, the date of birth DDMMYY, then 7 characters).'); return s; }
  if (spec.t === 'date') { const s = String(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || ymd(at(s)) !== s) throw new AppError(400, 'INVALID_DATE', 'Invalid date for ' + label); return s; }
  if (spec.t === 'time') { const s = String(v); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new AppError(400, 'INVALID_TIME', 'Invalid time for ' + label); return s; }
  if (spec.t === 'dt') { const s = String(v).slice(0, 16); parseTime(s, label); return s; }
  if (spec.t === 'num') return num(v, spec.label || label, { min: spec.min, max: spec.max });
  if (spec.t === 'enum') { if (!spec.o.includes(v)) throw new AppError(400, 'INVALID', 'Invalid value for ' + label); return v; }
  return '';
}
const LABEL = { person: 'the deceased', resp: 'the responsible person', death: 'death', schedule: 'time planner' };
/** Merge a partial data object into the stored data, validating every field. Unknown keys are refused (nothing is stored blindly). */
function mergeData(prev, inc, now) {
  const d = JSON.parse(JSON.stringify(prev || {}));
  Object.keys(inc || {}).forEach(g => {
    const v = inc[g];
    if (FIELDS[g]) {
      if (!v || typeof v !== 'object') return; d[g] = d[g] || {};
      Object.keys(v).forEach(k => { const spec = FIELDS[g][k]; if (!spec) throw new AppError(400, 'UNKNOWN_FIELD', 'Unknown field ' + g + '.' + k); d[g][k] = cleanField(spec, v[k], k.replace(/_/g, ' ') + ' (' + LABEL[g] + ')', now); });
    } else if (g === 'medical') {
      const list = (a, n) => (Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(Boolean).slice(0, n).map(x => x.slice(0, 80));
      d.medical = { checked: list(v && v.checked, 10), other: list(v && v.other, 10) };
    } else if (g === 'notes') {
      d.notes = d.notes || {}; Object.keys(v || {}).forEach(k => { if (!CAT.CATALOGUE.some(c => c.key === k)) throw new AppError(400, 'UNKNOWN_FIELD', 'Unknown notes step ' + k); d.notes[k] = String(v[k] || '').trim().slice(0, 1000); });
    } else if (g === 'lang') d.lang = v === 'fr' ? 'fr' : 'en';
    else throw new AppError(400, 'UNKNOWN_FIELD', 'Unknown fiche section ' + g);
  });
  // date of birth from the NIC when it is not entered
  if (d.person && d.person.nic && !d.person.dob) d.person.dob = dobFromNIC(d.person.nic, now);
  const dd = d.death && d.death.date, dob = d.person && d.person.dob;
  if (dd && dd > ymd(now || Date.now())) throw new AppError(400, 'DEATH_IN_FUTURE', 'The date of death cannot be in the future.');
  if (dd && dob && dd < dob) throw new AppError(400, 'DEATH_BEFORE_BIRTH', 'The date of death is before the date of birth.');
  if (d.person) d.person.age = ageFrom(d.person.dob, dd || null);
  return d;
}

/* ---------- loading, access and masking ---------- */
const getCase = id => { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); return c; };
const getFiche = id => { const f = D.one('SELECT * FROM fiches WHERE case_id=?', id); if (!f) throw new AppError(404, 'NO_FICHE', 'This case has no fiche technique yet.'); return f; };
function access(ctx, c, write) {
  const own = !!(ctx.empId && c.sfr_id === ctx.empId && ctx.can(ctx.P.FICHE));
  if (write) ctx.write(ctx.P.FICHE, 'change the fiche technique');
  if (!ctx.can(ctx.P.CASE_R) && !own) ctx.need(ctx.P.CASE_R, 'open funeral cases');
  ctx.scope(c.branch_id, c.entity_id, 'this case');
  if (write && ['Closed', 'Cancelled'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
  return { seeDeceased: ctx.can(ctx.P.DECEASED) || own, own };
}
const mustBeDraft = f => { if (f.status === 'Completed') throw new AppError(409, 'FICHE_COMPLETED', 'The fiche is completed. Reopen it as a draft (with a reason) to change it.'); };
function maskData(data) {
  const d = JSON.parse(JSON.stringify(data || {}));
  Object.entries(MASK).forEach(([g, ks]) => { if (d[g]) ks.forEach(k => { if (d[g][k] != null && d[g][k] !== '') d[g][k] = 'Restricted'; }); });
  delete d.medical; d.restricted = true; return d;
}
/** The scheme plan of the case: the contract's plan, else the plan noted on the call sheet. */
function planOf(c) {
  const ext = require('./schemelink').planFor(c.id); if (ext) return ext; // the plan the scheme system confirmed
  if (c.contract_no) { const k = D.one('SELECT scheme FROM contracts WHERE no=?', c.contract_no); if (k && k.scheme) return k.scheme; }
  const sh = D.J(c.call_sheet, {}); return sh.scheme_plan || null;
}
const priceMap = () => Object.fromEntries(D.all('SELECT * FROM price_items').map(p => [p.id, p]));

/* ---------- selection of services and pricing ---------- */
/** Price the wanted selection. sel: [{item_id, qty, note}] and custom lines [{label, qty, unit_price, section, note}].
   Plan entitlements are priced 0 up to the entitled quantity; in a one-choice section a different choice than the plan's is an upgrade
   charged at the difference; the rest is charged at the price list. A missing price stays null (completion is then refused). */
function priceLines(caseId, plan, sel) {
  const P = priceMap(), ent = Object.fromEntries(core.entitlementsFor(plan, caseId).map(e => [e.item_id, Number(e.qty) || 0]));
  const want = new Map(); const custom = [];
  (sel || []).forEach(x => {
    if (!x) return;
    if (x.item_id) {
      const it = ITEM[x.item_id], p = P[x.item_id];
      if (!it || !p) throw new AppError(400, 'UNKNOWN_ITEM', 'Unknown service ' + x.item_id);
      const q = num(x.qty == null ? 1 : x.qty, 'quantity of ' + it.en, { min: 0, max: 10000 }); if (!q) return;
      const prev = want.get(x.item_id); want.set(x.item_id, { qty: (prev ? prev.qty : 0) + q, note: x.note ? String(x.note).slice(0, 300) : (prev && prev.note) || null, active: p.active });
    } else custom.push({ label: str(x.label, 'Service name', { max: 200 }), qty: num(x.qty == null ? 1 : x.qty, 'quantity', { min: 1, max: 10000 }), unit_price: x.unit_price === '' || x.unit_price == null ? null : num(x.unit_price, 'price of ' + x.label, { min: 0 }), section: x.section && SECTION[x.section] ? x.section : null, note: x.note ? String(x.note).slice(0, 300) : null });
  });
  // one choice per section
  const bySec = {}; [...want.keys()].forEach(id => { const s = ITEM[id].section; (bySec[s] = bySec[s] || []).push(id); });
  Object.entries(bySec).forEach(([s, ids]) => { if (SECTION[s].one && ids.length > 1) throw new AppError(400, 'ONE_PER_SECTION', 'Choose only one option in “' + SECTION[s].en + '”.'); });
  const lines = []; let sort = 0;
  const line = (o) => lines.push(Object.assign({ id: rid('FL'), case_id: caseId, item_id: null, section: null, note: null, included: 0, upgrade: 0, sort: ++sort }, o));
  CAT.ALL_ITEMS.forEach(it => {
    const w = want.get(it.id); if (!w) return;
    const p = P[it.id], price = p.price == null ? null : p.price, label = p.en || it.en;
    let qty = w.qty;
    const incQ = Math.min(qty, ent[it.id] || 0);
    if (incQ > 0) { line({ item_id: it.id, section: it.section, label, qty: incQ, unit_price: 0, amount: 0, included: 1, note: w.note }); qty -= incQ; }
    if (qty <= 0) return;
    // upgrade: the plan covers another option of this one-choice section, which was not chosen
    const sec = SECTION[it.section], planned = sec.one && !incQ ? sec.items.map(i => i.id).find(id => id !== it.id && ent[id] > 0 && !want.has(id)) : null;
    if (planned) {
      const base = P[planned] ? P[planned].price : null, diff = price == null || base == null ? null : round2(Math.max(0, price - base));
      const uq = Math.min(qty, ent[planned]);
      line({ item_id: it.id, section: it.section, label, qty: uq, unit_price: diff, amount: diff == null ? null : round2(diff * uq), upgrade: 1, note: [w.note, 'Upgrade from ' + ((P[planned] || {}).en || planned) + ' (plan)'].filter(Boolean).join(' · ') });
      qty -= uq; if (qty <= 0) return;
    }
    line({ item_id: it.id, section: it.section, label, qty, unit_price: price, amount: price == null ? null : round2(price * qty), note: w.note });
  });
  custom.forEach(c => line({ section: c.section, label: c.label, qty: c.qty, unit_price: c.unit_price, amount: c.unit_price == null ? null : round2(c.unit_price * c.qty), note: c.note }));
  return { lines, inactive: [...want.entries()].filter(([, w]) => !w.active).map(([id]) => id) };
}
function totals(caseId, advance) {
  const ls = D.all('SELECT * FROM fiche_lines WHERE case_id=?', caseId), P = priceMap();
  const total = round2(ls.filter(l => !l.included).reduce((s, l) => s + (l.amount || 0), 0));
  // plan cover: what the plan pays at list price (included lines, and the plan's own option behind an upgrade)
  const cover = round2(ls.reduce((s, l) => { const lp = (P[l.item_id] || {}).price; if (l.included) return s + (lp || 0) * l.qty; if (l.upgrade && lp != null && l.unit_price != null) return s + Math.max(0, lp - l.unit_price) * l.qty; return s; }, 0));
  return { total, plan_cover: cover, advance: round2(advance || 0), balance: round2(total - (advance || 0)) };
}
function storeLines(ctx, f, sel, why) {
  const { lines, inactive } = priceLines(f.case_id, f.plan, sel);
  const before = D.all('SELECT item_id, label, qty, unit_price, included FROM fiche_lines WHERE case_id=?', f.case_id);
  const keep = new Set(before.map(l => l.item_id).filter(Boolean));
  const off = inactive.filter(id => !keep.has(id)); if (off.length) throw new AppError(400, 'ITEM_INACTIVE', 'No longer offered: ' + off.map(id => ITEM[id].en).join(', ') + '.');
  D.run('DELETE FROM fiche_lines WHERE case_id=?', f.case_id); lines.forEach(l => D.insert('fiche_lines', l));
  const t = totals(f.case_id, f.advance);
  const sigBefore = f.signed_at, changed = JSON.stringify(before.map(l => [l.item_id, l.label, l.qty, l.unit_price, l.included])) !== JSON.stringify(lines.map(l => [l.item_id, l.label, l.qty, l.unit_price, l.included]));
  const ch = Object.assign({}, t, { updated_at: ctx.now, updated_by: ctx.user.username });
  if (changed && sigBefore) Object.assign(ch, { signed_name: null, signed_at: null, signature_file_id: null }); // the family approved another order
  D.update('fiches', f.case_id, ch, 'case_id');
  if (changed) D.audit(ctx, 'Fiche technique', f.case_id, why || 'Services changed', { lines: before.length }, { lines: lines.length, total: t.total, signatureCleared: !!(changed && sigBefore) });
  return lines;
}
const selectionOf = caseId => {
  const m = new Map(), custom = [];
  D.all('SELECT * FROM fiche_lines WHERE case_id=? ORDER BY sort', caseId).forEach(l => { if (l.item_id) { const p = m.get(l.item_id); m.set(l.item_id, { item_id: l.item_id, qty: (p ? p.qty : 0) + l.qty, note: (p && p.note) || (l.note && !/Upgrade from/.test(l.note) ? l.note : null) }); } else custom.push({ label: l.label, qty: l.qty, unit_price: l.unit_price, section: l.section, note: l.note }); });
  return [...m.values()].concat(custom);
};

/* ---------- facility bookings (time planner) ---------- */
const bufferMin = () => Number(D.setting(BUFFER_KEY, 30)) || 0;
const hmOf = ms => localIso(ms).slice(11, 16);
function bookFacility(ctx, c, b) {
  const fac = D.one('SELECT * FROM facilities WHERE id=?', String(b.facility_id || ''));
  if (!fac || !fac.active) throw new AppError(400, 'UNKNOWN_FACILITY', 'Choose an active chapel or resource.');
  const s = parseTime(b.start, 'start'), e = parseTime(b.end, 'end');
  if (e <= s) throw new AppError(400, 'INVALID_PERIOD', 'The end must be after the start.');
  if (e - s > 3 * DAY) throw new AppError(400, 'INVALID_PERIOD', 'A booking cannot be longer than 3 days.');
  if (s < ctx.now - HR) throw new AppError(400, 'IN_PAST', 'A booking cannot start in the past.');
  if (fac.open && fac.close) {
    const day = ymd(s), o = at(day, fac.open), cl = fac.close === '24:00' ? at(day, '00:00') + DAY : at(day, fac.close);
    if (s < o || e > cl) throw new AppError(409, 'OUTSIDE_HOURS', fac.name + ' can be booked from ' + fac.open + ' to ' + fac.close + ' on the same day.');
  }
  const buf = fac.kind === 'chapel' ? bufferMin() * MIN : 0;
  const clash = D.one("SELECT * FROM facility_bookings WHERE facility_id=? AND status<>'cancelled' AND start < ? AND ? < end", fac.id, e + buf, s - buf);
  if (clash) throw new AppError(409, 'FACILITY_BOOKED', fac.name + ' is already booked from ' + hmOf(clash.start) + ' to ' + hmOf(clash.end) + (buf ? ' (with ' + buf / MIN + ' min for setting up and cleaning)' : '') + (clash.case_id === c.id ? ' for this case.' : '.'), { clash: { start: clash.start, end: clash.end, own: clash.case_id === c.id } });
  // the deceased is in one chapel at a time
  if (fac.kind === 'chapel') { const own = D.one("SELECT b.* FROM facility_bookings b JOIN facilities f ON f.id=b.facility_id WHERE b.case_id=? AND f.kind='chapel' AND b.status<>'cancelled' AND b.start < ? AND ? < b.end", c.id, e, s); if (own) throw new AppError(409, 'BODY_ELSEWHERE', 'The deceased is already booked in another chapel at that time (' + hmOf(own.start) + '–' + hmOf(own.end) + ').'); }
  const row = { id: rid('FB'), facility_id: fac.id, case_id: c.id, start: s, end: e, status: b.status === 'confirmed' ? 'confirmed' : 'provisional', note: b.note ? String(b.note).slice(0, 300) : null, created_by: ctx.user.username, created_at: ctx.now };
  D.insert('facility_bookings', row);
  D.audit(ctx, 'Facility booking', row.id, 'Booked', null, { case: c.id, facility: fac.id, start: localIso(s), end: localIso(e), status: row.status }, row.note);
  return row;
}
function vehicleAvailability(day) {
  const s = at(day), e = s + DAY;
  const kinds = { hearse: ['Hearse'], van: ['Collection vehicle'] };
  return Object.fromEntries(Object.entries(kinds).map(([k, cats]) => {
    const vs = D.all("SELECT id, reg, category FROM vehicles WHERE status='Active' AND category IN (" + cats.map(() => '?').join(',') + ') ORDER BY id', ...cats);
    return [k, vs.map(v => ({ id: v.id, reg: v.reg, busy: D.all('SELECT start, end FROM bookings WHERE kind=? AND resource=? AND active=1 AND start < ? AND ? < end ORDER BY start', 'vehicle', v.id, e, s).map(x => [x.start, x.end]) }))];
  }));
}

/* ---------- output ---------- */
const FAC = () => D.all('SELECT * FROM facilities ORDER BY sort, name');
function catalogueOut(P) {
  return CAT.CATALOGUE.map(c => ({ key: c.key, en: c.en, fr: c.fr, sections: c.sections.map(s => ({ id: s.id, en: s.en, fr: s.fr, one: !!s.one, required: !!s.required,
    items: s.items.map(i => { const p = P[i.id] || {}; return { id: i.id, en: p.en || i.en, fr: p.fr || i.fr, qty: !!i.qty, unit: i.unit || p.unit || 'unit', def: i.def || 1, price: p.price == null ? null : p.price, active: p.active !== 0, facility: i.facility || null, store: i.store || null }; }) })) }));
}
function historyOf(caseId) {
  const revs = D.all('SELECT id, rev, at, by, reason FROM fiche_revisions WHERE case_id=? ORDER BY at', caseId);
  const log = D.all("SELECT at, username by_user, action, reason FROM audit_log WHERE entity='Fiche technique' AND ref=? ORDER BY id DESC LIMIT 100", caseId);
  return { revisions: revs, log };
}
function ficheOut(ctx, c, f, acc) {
  const data = D.J(f.data, {});
  const P = priceMap(), plan = f.plan;
  const docs = D.all('SELECT * FROM case_documents WHERE case_id=? ORDER BY rowid', c.id).map(d => { const o = Object.assign({}, d, { versions: D.J(d.versions, []).length }); if (!acc.seeDeceased) { o.person = o.person ? 'Restricted' : o.person; o.file_id = o.file_id ? 'restricted' : null; o.note = null; } return o; });
  const bookings = D.all('SELECT b.*, f.name facility, f.kind FROM facility_bookings b JOIN facilities f ON f.id=b.facility_id WHERE b.case_id=? ORDER BY b.start', c.id);
  const out = Object.assign({}, f, { data: acc.seeDeceased ? data : maskData(data), signed_name: acc.seeDeceased ? f.signed_name : (f.signed_name ? 'Restricted' : null),
    signature_file_id: acc.seeDeceased ? f.signature_file_id : null });
  const nic = acc.seeDeceased && data.person ? nicInfo(data.person.nic, ctx.now) : null;
  return {
    case: { id: c.id, deceased: acc.seeDeceased ? c.deceased : 'Restricted', client_type: c.client_type, contract_no: c.contract_no, status: c.status, intake_status: c.intake_status, sfr_id: c.sfr_id,
      sfr: c.sfr_id ? ((D.one('SELECT name FROM employees WHERE id=?', c.sfr_id) || {}).name || c.sfr_id) : null, branch_id: c.branch_id, service_type: c.service_type, funeral_at: c.funeral_at },
    fiche: out, nic_info: nic, lines: D.all('SELECT * FROM fiche_lines WHERE case_id=? ORDER BY sort', c.id), documents: docs, bookings,
    plan, entitlements: core.entitlementsFor(plan, f.case_id).map(e => Object.assign({}, e, { label: (P[e.item_id] || ITEM[e.item_id] || {}).en || e.item_id })),
    catalogue: catalogueOut(P), facilities: FAC().filter(x => x.active), options: { medical: MEDICAL, religions: RELIGIONS, doc_types: DOC_TYPES, doc_status: DOC_STATUS, buffer_min: bufferMin() },
    history: historyOf(c.id), gaps: f.status === 'Draft' ? gaps(c, f).missing : [], can: { write: ctx.can(ctx.P.FICHE) && !ctx.readOnly, settings: ctx.can(ctx.P.SETTINGS), deceased: acc.seeDeceased }
  };
}

/* ---------- completion ---------- */
function gaps(c, f) {
  const d = D.J(f.data, {}), p = d.person || {}, r = d.resp || {}, de = d.death || {}, missing = [];
  if (!p.name) missing.push('name of the deceased');
  if (!p.nic) missing.push('NIC of the deceased'); else if (!nicInfo(p.nic)) missing.push('a valid NIC of the deceased');
  if (!p.religion) missing.push('religion');
  if (p.height == null || p.height === '') missing.push('height');
  if (p.weight == null || p.weight === '') missing.push('weight');
  if (!de.date) missing.push('date of death');
  if (!de.time) missing.push('time of death');
  if (!r.name) missing.push('name of the responsible person');
  if (!r.phone) missing.push('phone of the responsible person');
  const ls = D.all('SELECT * FROM fiche_lines WHERE case_id=?', c.id);
  CAT.CATALOGUE.forEach(cat => cat.sections.filter(s => s.required).forEach(s => { if (!ls.some(l => l.section === s.id)) missing.push(s.id === 'coffin-main' ? 'a coffin or an urn' : s.id === 'fin-type' ? 'burial or cremation' : s.en.toLowerCase()); }));
  const bk = D.all("SELECT facility_id FROM facility_bookings WHERE case_id=? AND status<>'cancelled'", c.id).map(x => x.facility_id);
  ls.forEach(l => { const it = ITEM[l.item_id]; if (it && it.facility && !bk.includes(it.facility)) missing.push('a booking for ' + l.label + ' in the time planner'); });
  const unpriced = ls.filter(l => !l.included && l.unit_price == null).map(l => l.label);
  return { missing, unpriced };
}
function snapshot(caseId) {
  const f = D.one('SELECT * FROM fiches WHERE case_id=?', caseId);
  return { fiche: Object.assign({}, f, { data: D.J(f.data, {}) }), lines: D.all('SELECT * FROM fiche_lines WHERE case_id=? ORDER BY sort', caseId), bookings: D.all("SELECT * FROM facility_bookings WHERE case_id=? AND status<>'cancelled'", caseId), documents: D.all('SELECT doc_type, person, status, file_id FROM case_documents WHERE case_id=?', caseId) };
}
function complete(ctx, caseId) {
  const c = getCase(caseId); access(ctx, c, true); const f = getFiche(caseId); mustBeDraft(f);
  const g = gaps(c, f);
  if (g.missing.length) throw new AppError(409, 'INCOMPLETE', 'The fiche cannot be completed yet. Missing: ' + g.missing.join('; ') + '.', { missing: g.missing });
  if (g.unpriced.length) throw new AppError(409, 'UNPRICED', 'These services have no price in the price list: ' + g.unpriced.join(', ') + '. Ask an administrator to set them (Settings → Price list).', { unpriced: g.unpriced });
  const rev = f.rev + 1, t = totals(caseId, f.advance);
  D.update('fiches', caseId, Object.assign(t, { status: 'Completed', rev, completed_at: ctx.now, completed_by: ctx.user.username, updated_at: ctx.now, updated_by: ctx.user.username }), 'case_id');
  D.run("UPDATE facility_bookings SET status='confirmed' WHERE case_id=? AND status='provisional'", caseId);
  D.insert('fiche_revisions', { id: rid('FR'), case_id: caseId, rev, at: ctx.now, by: ctx.user.username, reason: rev === 1 ? 'Completed' : 'Completed again (revision ' + rev + ')', snapshot: JSON.stringify(snapshot(caseId)) });
  D.audit(ctx, 'Fiche technique', caseId, 'Completed (revision ' + rev + ')', { status: 'Draft' }, { status: 'Completed', rev, total: t.total, balance: t.balance });
  bus.emit('fiche.completed', { caseId, rev }, ctx);
  const flowers = D.one("SELECT 1 FROM fiche_lines WHERE case_id=? AND item_id='flowers'", caseId);
  const roles = ['Store Manager', 'QC Officer', 'Operations Manager', 'Sales Officer'].concat(flowers ? ['Florist'] : []);
  roles.forEach(role => N.notify({ role, title: (rev === 1 ? 'Fiche technique completed — ' : 'Fiche technique revised (rev. ' + rev + ') — ') + caseId, body: 'Revision ' + rev + ' is ready. Check what your team has to prepare.', link: 'case:' + caseId, dedupe: 'fiche|' + caseId + '|' + rev }));
  sse.change('case', caseId);
  const warnings = [];
  if (!f.signed_at) warnings.push('The client has not signed (Lu et approuvé).');
  const missDocs = D.all("SELECT doc_type, person FROM case_documents WHERE case_id=? AND status='Missing'", caseId); if (missDocs.length) warnings.push(missDocs.length + ' document(s) still missing.');
  return { ok: true, rev, warnings };
}

/* ---------- creation ---------- */
const DEFAULT_DOCS = [['NIC', 'Deceased'], ['NIC', 'Responsible person'], ['Death certificate', 'Deceased'], ['Birth certificate', 'Deceased'], ['Marriage certificate', 'Deceased']];
function create(ctx, caseId) {
  const c = getCase(caseId); access(ctx, c, true);
  if (!['Active', 'Assigned'].includes(c.intake_status || '') || !c.sfr_id) throw new AppError(409, 'NO_SFR', 'A fiche technique is opened once Sales has assigned the funeral representative (SFR) to the case.');
  if (D.one('SELECT 1 FROM fiches WHERE case_id=?', caseId)) throw new AppError(409, 'FICHE_EXISTS', 'This case already has its fiche technique.');
  const sh = D.J(c.call_sheet, {}), abroad = sh.death_place === 'Outside Mauritius';
  const loc = c.loc_deceased ? D.one('SELECT name FROM locations WHERE id=?', c.loc_deceased) : null;
  const data = mergeData({}, {
    person: { name: c.deceased || '', maiden_name: sh.maiden_name || '', nic: nicInfo(sh.nic, ctx.now) ? sh.nic : '', address: sh.deceased_address || '' },
    resp: { relationship: sh.relationship || c.caller_relation || '', phone: [sh.tel1 || c.caller_phone, sh.tel2].filter(Boolean).join(', ').slice(0, 80), name: sh.contact_name || c.caller_name || '', address: sh.contact_address || '', country: 'Mauritius' },
    death: { where: abroad ? 'Outside Mauritius' : 'Mauritius', country: abroad ? (sh.death_country || '') : '', location: (loc ? loc.name : c.death_address || sh.place_detail || '').slice(0, 200), date: c.dod && c.dod <= ymd(ctx.now) ? c.dod : '', cause: sh.cause || '', doctor: [sh.doctor_kind, sh.doctor_name].filter(Boolean).join(' · ').slice(0, 120) },
    medical: { checked: abroad ? ['Repatriation'] : [], other: [] }
  }, ctx.now);
  const plan = planOf(c);
  D.insert('fiches', { case_id: caseId, status: 'Draft', rev: 0, data: JSON.stringify(data), plan, total: 0, plan_cover: 0, advance: 0, balance: 0, created_at: ctx.now, created_by: ctx.user.username, updated_at: ctx.now, updated_by: ctx.user.username });
  DEFAULT_DOCS.forEach(([t, p]) => { if (!D.one('SELECT 1 FROM case_documents WHERE case_id=? AND doc_type=? AND person=?', caseId, t, p)) D.insert('case_documents', { id: rid('CD'), case_id: caseId, doc_type: t, person: p, status: 'Missing' }); });
  // the plan's entitlements are ticked automatically
  const ent = core.entitlementsFor(plan, caseId).filter(e => ITEM[e.item_id]);
  if (ent.length) {
    const seen = new Set(), sel = [];
    ent.forEach(e => { const s = ITEM[e.item_id].section; if (SECTION[s].one) { if (seen.has(s)) return; seen.add(s); } sel.push({ item_id: e.item_id, qty: e.qty }); });
    storeLines(ctx, D.one('SELECT * FROM fiches WHERE case_id=?', caseId), sel, 'Plan entitlements ticked');
  }
  D.audit(ctx, 'Fiche technique', caseId, 'Opened', null, { plan, entitlements: ent.length });
  sse.change('case', caseId);
  return { ok: true, case_id: caseId };
}

/* ---------- price list import ---------- */
function parseCsv(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const cells = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',' || ch === ';') { cells.push(cur); cur = ''; } else cur += ch; }
    cells.push(cur); return cells.map(x => x.trim());
  });
}
const toPrice = v => { const s = String(v == null ? '' : v).replace(/rs\.?|mur/ig, '').replace(/[\s,]/g, ''); if (!/^\d+(\.\d+)?$/.test(s)) return null; return Number(s); };

/* ---------- routes ---------- */
function routes(r, { P }) {
  const withP = ctx => { ctx.P = P; return ctx; };
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  r('GET', '/api/fiches', (ctx, q) => {
    withP(ctx); if (!ctx.can(P.CASE_R) && !ctx.can(P.FICHE)) ctx.need(P.CASE_R, 'open funeral cases');
    const rows = D.all('SELECT f.*, c.deceased, c.branch_id, c.entity_id, c.sfr_id, c.client_type, c.status case_status, (SELECT COUNT(*) FROM fiche_lines l WHERE l.case_id=f.case_id) services FROM fiches f JOIN cases c ON c.id=f.case_id ORDER BY f.updated_at DESC LIMIT 500')
      .filter(x => ctx.inScope(x.branch_id, x.entity_id) && (ctx.can(P.CASE_R) || (ctx.empId && x.sfr_id === ctx.empId)));
    return rows.filter(x => !q.status || x.status === q.status).map(x => ({ case_id: x.case_id, deceased: ctx.can(P.DECEASED) || (ctx.empId && x.sfr_id === ctx.empId) ? x.deceased : 'Restricted', client_type: x.client_type, plan: x.plan, services: x.services, total: x.total, advance: x.advance, balance: x.balance, status: x.status, rev: x.rev, updated_at: x.updated_at, updated_by: x.updated_by, signed: !!x.signed_at, case_status: x.case_status }));
  });
  r('GET', '/api/fiches/candidates', ctx => {
    withP(ctx); ctx.need(P.FICHE, 'open a fiche technique');
    return D.all("SELECT c.id, c.deceased, c.client_type, c.intake_status, c.sfr_id, c.branch_id, c.entity_id, c.registered FROM cases c WHERE c.intake_status IN ('Active','Assigned') AND c.sfr_id IS NOT NULL AND c.status NOT IN ('Closed','Cancelled') AND NOT EXISTS (SELECT 1 FROM fiches f WHERE f.case_id=c.id) ORDER BY c.registered DESC LIMIT 200")
      .filter(c => ctx.inScope(c.branch_id, c.entity_id) && (ctx.can(P.CASE_R) || c.sfr_id === ctx.empId))
      .map(c => ({ id: c.id, deceased: ctx.can(P.DECEASED) || c.sfr_id === ctx.empId ? c.deceased : 'Restricted', client_type: c.client_type, intake_status: c.intake_status, sfr: (D.one('SELECT name FROM employees WHERE id=?', c.sfr_id) || {}).name || c.sfr_id }));
  });
  r('POST', '/api/fiches', (ctx, q, b) => D.tx(() => create(withP(ctx), str(b.case_id, 'Case'))));
  r('GET', '/api/fiches/:caseId', (ctx, q, b, req, p) => { withP(ctx); const c = getCase(p.caseId), acc = access(ctx, c, false); return ficheOut(ctx, c, getFiche(c.id), acc); });
  r('PATCH', '/api/fiches/:caseId', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); const c = getCase(p.caseId); access(ctx, c, true); const f = getFiche(c.id); mustBeDraft(f);
    const ch = { updated_at: ctx.now, updated_by: ctx.user.username }, before = D.J(f.data, {});
    if (b.data) ch.data = JSON.stringify(mergeData(before, b.data, ctx.now));
    if (b.advance !== undefined) { const adv = num(b.advance || 0, 'Advance', { min: 0 }); Object.assign(ch, totals(c.id, adv)); }
    D.update('fiches', c.id, ch, 'case_id');
    const keys = b.data ? Object.keys(b.data).flatMap(g => typeof b.data[g] === 'object' && !Array.isArray(b.data[g]) ? Object.keys(b.data[g]).map(k => g + '.' + k) : [g]) : [];
    D.audit(ctx, 'Fiche technique', c.id, 'Draft saved', null, { fields: keys, advance: b.advance }); // values are not copied into the audit trail (personal data)
    sse.change('case', c.id); return { ok: true, gaps: gaps(c, D.one('SELECT * FROM fiches WHERE case_id=?', c.id)).missing };
  }));
  r('PUT', '/api/fiches/:caseId/lines', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); const c = getCase(p.caseId); access(ctx, c, true); const f = getFiche(c.id); mustBeDraft(f);
    if (!Array.isArray(b.lines)) throw new AppError(400, 'INVALID', 'lines must be a list of services');
    const lines = storeLines(ctx, f, b.lines);
    sse.change('case', c.id); const nf = D.one('SELECT * FROM fiches WHERE case_id=?', c.id);
    return { ok: true, lines, total: nf.total, plan_cover: nf.plan_cover, advance: nf.advance, balance: nf.balance, signed: !!nf.signed_at };
  }));
  r('POST', '/api/fiches/:caseId/bookings', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); const c = getCase(p.caseId); access(ctx, c, true); const f = getFiche(c.id); mustBeDraft(f);
    const row = bookFacility(ctx, c, b);
    // the booked chapel, choir, singer or priest is added to the services when it is not chosen yet (one chapel replaces another)
    const itemId = FAC_ITEM[row.facility_id];
    if (itemId) {
      const sel = selectionOf(c.id); if (!sel.some(x => x.item_id === itemId)) {
        const sec = SECTION[ITEM[itemId].section];
        storeLines(ctx, f, sel.filter(x => !(sec.one && x.item_id && ITEM[x.item_id] && ITEM[x.item_id].section === sec.id)).concat([{ item_id: itemId, qty: 1 }]), 'Service added from the time planner');
      }
    }
    const fac = D.one('SELECT * FROM facilities WHERE id=?', row.facility_id);
    if (fac.kind === 'chapel') N.notify({ role: 'Funeral Coordinator', title: 'Chapel booked — ' + c.id, body: fac.name + ', ' + localIso(row.start).replace('T', ' ') + ' to ' + hmOf(row.end) + ' (' + row.status + ').', link: 'case:' + c.id });
    sse.change('case', c.id); return row;
  }));
  r('DELETE', '/api/fiches/:caseId/bookings/:id', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); const c = getCase(p.caseId); access(ctx, c, true); const f = getFiche(c.id); mustBeDraft(f);
    const bk = D.one('SELECT * FROM facility_bookings WHERE id=? AND case_id=?', p.id, c.id); if (!bk || bk.status === 'cancelled') throw new AppError(404, 'NOT_FOUND', 'Booking');
    D.update('facility_bookings', bk.id, { status: 'cancelled', cancelled_by: ctx.user.username, cancelled_at: ctx.now, cancel_reason: b && b.reason ? String(b.reason).slice(0, 300) : null });
    D.audit(ctx, 'Facility booking', bk.id, 'Cancelled', { status: bk.status }, { status: 'cancelled' }, b && b.reason);
    const fac = D.one('SELECT * FROM facilities WHERE id=?', bk.facility_id);
    if (fac.kind === 'chapel') N.notify({ role: 'Funeral Coordinator', title: 'Chapel booking cancelled — ' + c.id, body: fac.name + ', ' + localIso(bk.start).replace('T', ' ') + '.', link: 'case:' + c.id });
    sse.change('case', c.id); return { ok: true };
  }));
  /* civil-status documents: the file is uploaded through /api/files, then linked here */
  const docOf = (c, id) => { const d = D.one('SELECT * FROM case_documents WHERE id=? AND case_id=?', id, c.id); if (!d) throw new AppError(404, 'NOT_FOUND', 'Document'); return d; };
  const fileOk = (ctx, id) => { const f = D.one('SELECT * FROM files WHERE id=?', id); if (!f) throw new AppError(400, 'INVALID_REFERENCE', 'Upload the file first.'); if (f.uploaded_by !== ctx.user.id) throw new AppError(403, 'FORBIDDEN', 'Link a file you uploaded yourself.'); return f; };
  const docWrite = (ctx, p) => { withP(ctx); const c = getCase(p.caseId); const acc = access(ctx, c, true); if (!acc.seeDeceased) ctx.need(P.DECEASED, 'handle civil-status documents'); return c; };
  r('POST', '/api/fiches/:caseId/documents', (ctx, q, b, req, p) => D.tx(() => {
    const c = docWrite(ctx, p); const type = str(b.doc_type, 'Document type'); if (!DOC_TYPES.includes(type)) throw new AppError(400, 'INVALID', 'Unknown document type');
    const row = { id: rid('CD'), case_id: c.id, doc_type: type, person: str(b.person || 'Deceased', 'Person concerned', { max: 120 }), status: 'Missing', note: b.note ? String(b.note).slice(0, 300) : null, versions: '[]' };
    if (b.file_id) { fileOk(ctx, b.file_id); Object.assign(row, { file_id: b.file_id, uploaded_by: ctx.user.username, uploaded_at: ctx.now, status: 'Uploaded', versions: JSON.stringify([{ file_id: b.file_id, at: ctx.now, by: ctx.user.username }]) }); }
    D.insert('case_documents', row); D.audit(ctx, 'Case document', row.id, 'Added', null, { case: c.id, type, status: row.status }); sse.change('case', c.id); return row;
  }));
  r('PATCH', '/api/fiches/:caseId/documents/:id', (ctx, q, b, req, p) => D.tx(() => {
    const c = docWrite(ctx, p), d = docOf(c, p.id), ch = {};
    if (b.file_id) { fileOk(ctx, b.file_id); const v = D.J(d.versions, []); v.push({ file_id: b.file_id, at: ctx.now, by: ctx.user.username }); Object.assign(ch, { file_id: b.file_id, uploaded_by: ctx.user.username, uploaded_at: ctx.now, status: 'Uploaded', verified_by: null, verified_at: null, versions: JSON.stringify(v) }); }
    else if (b.status) { if (!['Missing', 'Not applicable'].includes(b.status)) throw new AppError(400, 'INVALID', 'Set the status to Missing or Not applicable (upload a file, then verify it).'); if (b.status === 'Missing' && d.file_id) throw new AppError(409, 'HAS_FILE', 'A file is attached: upload a new version instead.'); ch.status = b.status; }
    if (b.note !== undefined) ch.note = b.note ? String(b.note).slice(0, 300) : null;
    if (b.person) ch.person = str(b.person, 'Person concerned', { max: 120 });
    D.update('case_documents', d.id, ch); D.audit(ctx, 'Case document', d.id, b.file_id ? 'New version uploaded' : 'Updated', { status: d.status }, { status: ch.status || d.status }); sse.change('case', c.id); return { ok: true };
  }));
  r('POST', '/api/fiches/:caseId/documents/:id/verify', (ctx, q, b, req, p) => D.tx(() => {
    const c = docWrite(ctx, p), d = docOf(c, p.id);
    if (!d.file_id) throw new AppError(409, 'NO_FILE', 'Upload the document before verifying it.');
    if (d.status === 'Verified') throw new AppError(409, 'ALREADY_DONE', 'Already verified.');
    if (d.uploaded_by && d.uploaded_by === ctx.user.username) throw new AppError(403, 'MAKER_CHECKER', 'The document must be verified by someone other than the person who uploaded it.');
    D.update('case_documents', d.id, { status: 'Verified', verified_by: ctx.user.username, verified_at: ctx.now });
    D.audit(ctx, 'Case document', d.id, 'Verified against the original', { status: d.status }, { status: 'Verified' }, b && b.note); sse.change('case', c.id); return { ok: true };
  }));
  r('GET', '/api/fiches/:caseId/documents/:id/file', (ctx, q, b, req, p) => {
    withP(ctx); const c = getCase(p.caseId), acc = access(ctx, c, false); if (!acc.seeDeceased) ctx.need(P.DECEASED, 'open civil-status documents');
    const d = docOf(c, p.id), fid = q.version ? (D.J(d.versions, [])[+q.version] || {}).file_id : d.file_id; if (!fid) throw new AppError(404, 'NOT_FOUND', 'No file');
    const f = D.one('SELECT * FROM files WHERE id=?', fid); D.audit(ctx, 'Case document', d.id, 'File viewed');
    return { __file: require('path').join(D.dataDir, 'files', f.sha256), __mime: f.mime, __name: f.name || d.doc_type };
  });
  r('POST', '/api/fiches/:caseId/sign', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); const c = getCase(p.caseId); access(ctx, c, true); const f = getFiche(c.id); mustBeDraft(f);
    const name = str(b.name, 'Name of the person signing', { max: 120 });
    if (b.signature_file_id) { const fl = D.one('SELECT * FROM files WHERE id=?', b.signature_file_id); if (!fl || fl.uploaded_by !== ctx.user.id || !/^image\//.test(fl.mime)) throw new AppError(400, 'INVALID_REFERENCE', 'Upload the signature image first.'); }
    if (!D.one('SELECT 1 FROM fiche_lines WHERE case_id=?', c.id)) throw new AppError(409, 'NOTHING_TO_SIGN', 'Choose the services before the client signs.');
    D.update('fiches', c.id, { signed_name: name, signed_at: ctx.now, signature_file_id: b.signature_file_id || null, updated_at: ctx.now, updated_by: ctx.user.username }, 'case_id');
    D.audit(ctx, 'Fiche technique', c.id, 'Signed by the client (Lu et approuvé)', null, { total: f.total, signature: !!b.signature_file_id }); sse.change('case', c.id); return { ok: true };
  }));
  r('GET', '/api/fiches/:caseId/signature', (ctx, q, b, req, p) => {
    withP(ctx); const c = getCase(p.caseId), acc = access(ctx, c, false); if (!acc.seeDeceased) ctx.need(P.DECEASED, 'see the client signature');
    const f = getFiche(c.id); if (!f.signature_file_id) throw new AppError(404, 'NOT_FOUND', 'No signature'); const fl = D.one('SELECT * FROM files WHERE id=?', f.signature_file_id);
    return { __file: require('path').join(D.dataDir, 'files', fl.sha256), __mime: fl.mime, __name: 'signature.png' };
  });
  r('POST', '/api/fiches/:caseId/complete', (ctx, q, b, req, p) => D.tx(() => complete(withP(ctx), p.caseId)));
  r('POST', '/api/fiches/:caseId/reopen', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); const c = getCase(p.caseId); access(ctx, c, true); const f = getFiche(c.id);
    if (f.status !== 'Completed') throw new AppError(409, 'NOT_COMPLETED', 'The fiche is already a draft.');
    const reason = str(b.reason, 'Reason for reopening', { max: 500 });
    D.update('fiches', c.id, { status: 'Draft', updated_at: ctx.now, updated_by: ctx.user.username }, 'case_id');
    D.audit(ctx, 'Fiche technique', c.id, 'Reopened as draft', { status: 'Completed', rev: f.rev }, { status: 'Draft' }, reason);
    bus.emit('fiche.reopened', { caseId: c.id, rev: f.rev, reason }, ctx);
    ['Store Manager', 'QC Officer', 'Operations Manager'].forEach(role => N.notify({ role, title: 'Fiche technique reopened — ' + c.id, body: 'Revision ' + f.rev + ' is being changed. Wait for the next revision before preparing more.', link: 'case:' + c.id, dedupe: 'fiche-reopen|' + c.id + '|' + f.rev }));
    sse.change('case', c.id); return { ok: true, rev: f.rev };
  }));
  r('GET', '/api/fiches/:caseId/revisions/:rev', (ctx, q, b, req, p) => {
    withP(ctx); const c = getCase(p.caseId), acc = access(ctx, c, false); const x = D.one('SELECT * FROM fiche_revisions WHERE case_id=? AND rev=? ORDER BY at DESC LIMIT 1', c.id, +p.rev); if (!x) throw new AppError(404, 'NOT_FOUND', 'Revision');
    const s = D.J(x.snapshot, {}); if (!acc.seeDeceased && s.fiche) { s.fiche.data = maskData(s.fiche.data); s.fiche.signed_name = s.fiche.signed_name ? 'Restricted' : null; s.documents = (s.documents || []).map(d => Object.assign(d, { person: 'Restricted', file_id: null })); }
    return Object.assign({}, x, { snapshot: s });
  });

  /* time planner grid: facilities and every booking of the day (other cases appear as booked, without names) */
  r('GET', '/api/facilities', (ctx, q) => {
    withP(ctx); if (!ctx.can(P.CASE_R) && !ctx.can(P.FICHE)) ctx.need(P.CASE_R);
    const day = q.day && /^\d{4}-\d{2}-\d{2}$/.test(q.day) ? q.day : ymd(Date.now()), s = at(day), e = s + DAY;
    return { day, buffer_min: bufferMin(), facilities: FAC().filter(f => f.active), vehicles: vehicleAvailability(day),
      bookings: D.all("SELECT b.id, b.facility_id, b.case_id, b.start, b.end, b.status FROM facility_bookings b WHERE b.status<>'cancelled' AND b.start < ? AND ? < b.end ORDER BY b.start", e, s).map(x => Object.assign(x, { own: !!q.case_id && x.case_id === q.case_id, case_id: ctx.can(P.CASE_R) || x.case_id === q.case_id ? x.case_id : null })) };
  });

  /* settings: price list and facilities */
  r('GET', '/api/settings/price-list', ctx => { withP(ctx); ctx.need(P.SETTINGS, 'manage the price list'); const P2 = priceMap(); return { catalogue: catalogueOut(P2), items: D.all('SELECT * FROM price_items ORDER BY sort'), unpriced: D.one('SELECT COUNT(*) n FROM price_items WHERE price IS NULL AND active=1').n }; });
  r('PUT', '/api/settings/price-list', (ctx, q, b) => D.tx(() => {
    withP(ctx); ctx.write(P.SETTINGS, 'change the price list'); if (!Array.isArray(b.items)) throw new AppError(400, 'INVALID', 'items must be a list');
    let n = 0; b.items.forEach(x => {
      const it = D.one('SELECT * FROM price_items WHERE id=?', String(x.id || '')); if (!it) throw new AppError(400, 'UNKNOWN_ITEM', 'Unknown service ' + x.id);
      const ch = {};
      if ('price' in x) ch.price = x.price === '' || x.price == null ? null : num(x.price, 'price of ' + it.en, { min: 0 });
      if ('active' in x) ch.active = x.active ? 1 : 0;
      if (x.en) ch.en = str(x.en, 'English name', { max: 200 }); if (x.fr) ch.fr = str(x.fr, 'French name', { max: 200 });
      if (!Object.keys(ch).some(k => ch[k] !== it[k])) return;
      Object.assign(ch, { updated_at: ctx.now, updated_by: ctx.user.username }); D.update('price_items', it.id, ch); n++;
      D.audit(ctx, 'Price list', it.id, 'Changed', { price: it.price, active: it.active }, { price: 'price' in ch ? ch.price : it.price, active: 'active' in ch ? ch.active : it.active }, b.reason);
    });
    return { ok: true, updated: n };
  }));
  r('POST', '/api/settings/price-list/import', (ctx, q, b) => D.tx(() => {
    withP(ctx); ctx.write(P.SETTINGS, 'import the price list');
    return importCsv(ctx, b.csv);
  }));
  r('GET', '/api/settings/facilities', ctx => { withP(ctx); ctx.need(P.SETTINGS, 'manage chapels and facilities'); return { facilities: FAC(), kinds: KINDS, buffer_min: bufferMin() }; });
  const facIn = (b, prev) => {
    const o = {};
    if (b.kind !== undefined || !prev) { if (!KINDS.includes(b.kind)) throw new AppError(400, 'INVALID', 'Kind must be one of ' + KINDS.join(', ')); o.kind = b.kind; }
    if (b.name !== undefined || !prev) o.name = str(b.name, 'Name', { max: 120 });
    if (b.price !== undefined) o.price = b.price === '' || b.price == null ? null : num(b.price, 'Price', { min: 0 });
    ['open', 'close'].forEach(k => { if (b[k] !== undefined) { if (b[k] && !/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(b[k])) throw new AppError(400, 'INVALID_TIME', 'Opening hours are HH:MM'); o[k] = b[k] || null; } });
    const op = o.open !== undefined ? o.open : prev && prev.open, cl = o.close !== undefined ? o.close : prev && prev.close;
    if ((op && !cl) || (!op && cl) || (op && cl && op >= cl)) throw new AppError(400, 'INVALID_HOURS', 'Give both opening and closing times, closing after opening (or neither).');
    if (b.active !== undefined) o.active = b.active ? 1 : 0;
    if (b.photo_file_id !== undefined) o.photo_file_id = b.photo_file_id || null;
    return o;
  };
  r('POST', '/api/settings/facilities', (ctx, q, b) => D.tx(() => {
    withP(ctx); ctx.write(P.SETTINGS, 'manage chapels and facilities');
    if (b.buffer_min !== undefined && Object.keys(b).every(k => ['buffer_min', 'reason'].includes(k))) { const v = num(b.buffer_min, 'Set-up and cleaning time', { min: 0, max: 240 }); const before = bufferMin(); D.setSetting(BUFFER_KEY, v); D.audit(ctx, 'Settings', BUFFER_KEY, 'Changed', before, v, b.reason); return { ok: true, buffer_min: v }; }
    const o = facIn(b, null), id = b.id ? str(b.id, 'Code', { max: 20 }).toUpperCase() : rid('FAC');
    if (D.one('SELECT 1 FROM facilities WHERE id=?', id)) throw new AppError(409, 'DUPLICATE', 'A facility with this code exists.');
    D.insert('facilities', Object.assign({ id, active: 1, sort: (D.one('SELECT MAX(sort) m FROM facilities').m || 0) + 1 }, o)); D.audit(ctx, 'Facility', id, 'Created', null, o); return { id };
  }));
  r('PATCH', '/api/settings/facilities/:id', (ctx, q, b, req, p) => D.tx(() => {
    withP(ctx); ctx.write(P.SETTINGS, 'manage chapels and facilities'); const f = D.one('SELECT * FROM facilities WHERE id=?', p.id); if (!f) throw new AppError(404, 'NOT_FOUND', 'Facility');
    const o = facIn(b, f); if (!Object.keys(o).length) return { ok: true };
    D.update('facilities', f.id, o); D.audit(ctx, 'Facility', f.id, 'Changed', f, o, b.reason); return { ok: true };
  }));
}

/* ---------- demo data (fresh non-production database only; synthetic prices) ---------- */
function seedDemo(D_, now) {
  const { ctxFor } = require('../seed');
  // synthetic demo prices, only in a demo database (a real price list is entered in Settings → Price list)
  D.all('SELECT id FROM price_items WHERE price IS NULL ORDER BY sort').forEach((p, i) => D.run('UPDATE price_items SET price=? WHERE id=?', 500 * (1 + (i * 7) % 23), p.id));
  let c = D.one("SELECT * FROM cases WHERE intake_status='Active' AND sfr_id IS NOT NULL AND status NOT IN ('Closed','Cancelled') AND NOT EXISTS (SELECT 1 FROM fiches f WHERE f.case_id=cases.id) ORDER BY registered DESC LIMIT 1");
  if (!c) {
    const IN = require('../engine/intake'), pf = ctxFor('platform', now - 50 * MIN), sl = ctxFor('sales', now - 45 * MIN);
    const a = IN.createCall(pf, { branch_id: 'B1', caller_name: 'Demo caller (synthetic)', caller_phone: '+230 5 700 0000', caller_relation: 'Son', deceased: 'Demo deceased (synthetic)', dod: ymd(now), loc_deceased: 'RES-VAC' });
    IN.sortCase(sl, a.id, { client_type: 'Invoice' }); IN.assignSfr(ctxFor('coordinator', now - 44 * MIN), a.id, { sfr_id: 'E13' }); IN.activate(sl, a.id, { service_type: 'Burial', funeral_home: 'FH-RH' });
    c = D.one('SELECT * FROM cases WHERE id=?', a.id);
  }
  const ctx = Object.assign(ctxFor('sales', now - 5 * MIN), { P: require('../auth').P });
  create(ctx, c.id);
  const f = () => D.one('SELECT * FROM fiches WHERE case_id=?', c.id);
  const data = D.J(f().data, {});
  const nic = 'R' + ymd(now - 70 * 365.25 * DAY).replace(/^\d\d(\d\d)-(\d\d)-(\d\d)$/, '$3$2$1') + '000000X'; // synthetic number with a plausible date of birth
  D.update('fiches', c.id, { data: JSON.stringify(mergeData(data, { person: { nic, religion: 'Catholic', height: 172, weight: 70, marital: 'Married' }, resp: { name: data.resp && data.resp.name || 'Demo responsible person (synthetic)', phone: data.resp && data.resp.phone || '+230 5 700 0000' },
    death: { date: ymd(now), time: '06:30', cause: 'Natural' }, schedule: { wake_place: 'Chapel Lys', final_at: localIso(at(ymd(now + 2 * DAY), '15:00')), cemetery_place: 'Cemetery (synthetic)', hearse_at: localIso(at(ymd(now + 2 * DAY), '14:00')) } }, now)) }, 'case_id');
  storeLines(ctx, f(), [{ item_id: 'adm_pw' }, { item_id: 'morgue_n1', qty: 2 }, { item_id: 'emb_art' }, { item_id: 'bath' }, { item_id: 'c_loc_pine' }, { item_id: 'cross' }, { item_id: 'chairs', qty: 30 }, { item_id: 'hearse' }, { item_id: 'burial' }, { item_id: 'flowers' }], 'Demo services');
  const day = ymd(now + DAY);
  bookFacility(ctx, c, { facility_id: 'CH-LYS', start: localIso(at(day, '14:00')), end: localIso(at(day, '20:00')), note: 'Demo booking (synthetic)' });
  storeLines(ctx, f(), selectionOf(c.id).concat([{ item_id: 'ch_lys' }]), 'Service added from the time planner');
  complete(ctx, c.id);
}

module.exports = { schema, ensure, routes, seedDemo, nicInfo, dobFromNIC, ageFrom, priceLines, gaps };
