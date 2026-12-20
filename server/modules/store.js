'use strict';
/* Store & Rentals (12 Dec spec section 6, 26 Nov spec module 11) — run by the Store Manager.
   • Item master from catalogue.STORE_ITEMS (stable ids); two stores: the main store at Pointe aux Sables and the mortuary store.
   • Coffins are tracked one by one (model + serial); everything else by quantity per store.
   • When a fiche technique is completed the case's requirements are created and stock is reserved for the case
     (a coffin by serial). A shortage raises a purchase request and alerts the Store Manager, Sales and the coordinator.
     A later revision of the fiche revises the requirements: what is no longer needed is released, new needs are added,
     and the store gets a revised picking list.
   • Picking list by day; pick → issue, with the driver who collected recorded; consumption posted to the case.
   • Rentals (chairs, marquees…): issued with their condition, returned with quantity back, damaged and missing;
     damaged units are held from available stock; a rental closes only after QC sign-off.
   • Every write is audited; adjustments and write-offs need a reason. Stock never goes negative.
   available = on hand − reserved for cases − held (damaged, awaiting repair or write-off).
   Stock moves: qty is the change of the quantity on hand at that store, except for 'reservation' and 'release'
   where it is the change of the quantity reserved (the stock does not move). */
const D = require('../db');
const { AppError, rid, str, num, ymd, at, DAY, HR, round2 } = require('../util');
const bus = require('./bus');
const CAT = require('./catalogue');

const KINDS = ['coffin', 'urn', 'consumable', 'rental'];
const MOVE_KINDS = ['receipt', 'reservation', 'release', 'issue', 'return', 'consume', 'adjust', 'write-off', 'transfer'];
const REQ_STATUS = ['Reserved', 'Short', 'Picked', 'Issued', 'Returned', 'Cancelled'];
const ACTIVE = ['Reserved', 'Short', 'Picked'];
const PR_STATUS = ['Open', 'Ordered', 'Received', 'Cancelled'];
const LOCATIONS = [['MAIN', 'Main store — Pointe aux Sables'], ['MORTUARY', 'Mortuary store']];

const schema = `
CREATE TABLE IF NOT EXISTS store_items(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('coffin','urn','consumable','rental')), unit TEXT NOT NULL DEFAULT 'unit', cost REAL, reorder_level REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS store_locations(id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS stock(item_id TEXT NOT NULL REFERENCES store_items(id), location_id TEXT NOT NULL REFERENCES store_locations(id), qty REAL NOT NULL DEFAULT 0 CHECK(qty>=0), held REAL NOT NULL DEFAULT 0 CHECK(held>=0 AND held<=qty), PRIMARY KEY(item_id, location_id));
CREATE TABLE IF NOT EXISTS coffin_units(serial TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES store_items(id), location_id TEXT NOT NULL REFERENCES store_locations(id), status TEXT NOT NULL, case_id TEXT, received_at INTEGER, req_id TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS coffin_units_item ON coffin_units(item_id, status);
CREATE TABLE IF NOT EXISTS stock_moves(id TEXT PRIMARY KEY, at INTEGER NOT NULL, item_id TEXT NOT NULL, location_id TEXT, qty REAL NOT NULL, kind TEXT NOT NULL, case_id TEXT, ref TEXT, user TEXT, reason TEXT, serial TEXT, unit_cost REAL);
CREATE INDEX IF NOT EXISTS stock_moves_item ON stock_moves(item_id, at);
CREATE INDEX IF NOT EXISTS stock_moves_case ON stock_moves(case_id);
CREATE TABLE IF NOT EXISTS requirements(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, item_id TEXT NOT NULL, qty REAL NOT NULL CHECK(qty>=0), needed_at INTEGER, place TEXT, status TEXT NOT NULL, serial TEXT, rev INTEGER, note TEXT,
  location_id TEXT, short_qty REAL NOT NULL DEFAULT 0, source TEXT, picked_qty REAL, picked_by TEXT, picked_at INTEGER, issued_qty REAL, issued_at INTEGER, issued_by TEXT, collected_by TEXT, collected_name TEXT, destination TEXT,
  returned_qty REAL NOT NULL DEFAULT 0, ack_by TEXT, ack_at INTEGER, rental_id TEXT, created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS requirements_case ON requirements(case_id);
CREATE INDEX IF NOT EXISTS requirements_item ON requirements(item_id, status);
CREATE TABLE IF NOT EXISTS rentals(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, item_id TEXT NOT NULL, qty_out REAL NOT NULL CHECK(qty_out>0), location_id TEXT, issued_at INTEGER NOT NULL, issued_by TEXT, custodian TEXT, condition_out TEXT NOT NULL,
  expected_return INTEGER, qty_back REAL NOT NULL DEFAULT 0, returned_at INTEGER, returned_by TEXT, qc_by TEXT, qc_at INTEGER, damaged_qty REAL NOT NULL DEFAULT 0, missing_qty REAL NOT NULL DEFAULT 0, findings TEXT,
  status TEXT NOT NULL, charge_note TEXT, req_id TEXT, closed_at INTEGER, closed_by TEXT);
CREATE INDEX IF NOT EXISTS rentals_case ON rentals(case_id);
CREATE TABLE IF NOT EXISTS purchase_requests(id TEXT PRIMARY KEY, item_id TEXT NOT NULL, qty REAL NOT NULL CHECK(qty>0), case_id TEXT, reason TEXT, status TEXT NOT NULL, created_by TEXT, created_at INTEGER,
  req_id TEXT, expected_at TEXT, supplier TEXT, note TEXT, updated_by TEXT, updated_at INTEGER);
`;

function ensure(DB) {
  CAT.STORE_ITEMS.forEach(i => DB.run('INSERT OR IGNORE INTO store_items(id, name, kind, unit, cost, reorder_level, active) VALUES(?,?,?,?,NULL,0,1)', i.id, i.name, i.kind, i.unit || 'unit'));
  LOCATIONS.forEach(([id, name]) => DB.run('INSERT OR IGNORE INTO store_locations(id, name, active) VALUES(?,?,1)', id, name));
}

/* ---------- helpers ---------- */
const who = ctx => ctx && ctx.user ? ctx.user.username : 'system';
const nowOf = ctx => (ctx && ctx.now) || Date.now();
const sys = ctx => ctx || { user: null, now: Date.now() };
function notify(o) { try { require('../services/notify').notify(o); } catch (e) { console.error('[store] notification failed:', e.message); } }
function changed(caseId) { try { const sse = require('../services/sse'); sse.change('store', caseId || '*'); if (caseId) sse.change('case', caseId); } catch (e) { } }
function itemOf(id) { const i = D.one('SELECT * FROM store_items WHERE id=?', id); if (!i) throw new AppError(404, 'NOT_FOUND', 'Store item not found: ' + id); return i; }
function locOf(id) { const l = D.one('SELECT * FROM store_locations WHERE id=?', id || 'MAIN'); if (!l) throw new AppError(400, 'INVALID', 'Unknown store: ' + id); return l; }
function caseOf(id) { const c = D.one('SELECT id, branch_id, entity_id, status, service_type, funeral_at, funeral_home, ceremony, cemetery FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); return c; }
function stockRow(itemId, locId) { D.run('INSERT OR IGNORE INTO stock(item_id, location_id, qty, held) VALUES(?,?,0,0)', itemId, locId); return D.one('SELECT * FROM stock WHERE item_id=? AND location_id=?', itemId, locId); }
const reservedAt = (itemId, locId) => (D.one("SELECT COALESCE(SUM(qty - short_qty),0) n FROM requirements WHERE item_id=? AND location_id=? AND status IN ('Reserved','Short','Picked')", itemId, locId) || {}).n || 0;
function availAt(itemId, locId) { const s = stockRow(itemId, locId); return round2(s.qty - s.held - reservedAt(itemId, locId)); }
const serials = r => r && r.serial ? String(r.serial).split(',').filter(Boolean) : [];
function move(ctx, o) {
  const item = D.one('SELECT cost FROM store_items WHERE id=?', o.item_id) || {};
  D.insert('stock_moves', { id: rid('SM'), at: nowOf(ctx), item_id: o.item_id, location_id: o.location_id || null, qty: o.qty, kind: o.kind, case_id: o.case_id || null, ref: o.ref || null, user: who(ctx), reason: o.reason || null, serial: o.serial || null,
    unit_cost: ['issue', 'consume', 'return'].includes(o.kind) ? (item.cost == null ? null : item.cost) : null });
}
/* change the quantity on hand (never below zero, and a reduction never cuts into stock reserved for cases or held) */
function onHand(ctx, itemId, locId, delta, kind, o) {
  o = o || {}; const s = stockRow(itemId, locId), q = round2(s.qty + delta);
  if (q < 0) throw new AppError(409, 'NEGATIVE_STOCK', 'Not enough stock: ' + s.qty + ' on hand at ' + locOf(locId).name + '.');
  if (delta < 0 && !o.fromReserved) { // a reduction may take held (damaged) units only when it says so (heldDelta), never stock reserved for cases
    const res = reservedAt(itemId, locId), floor = round2(s.held + (o.heldDelta || 0) + res);
    if (q < floor) throw new AppError(409, 'STOCK_COMMITTED', 'Only ' + Math.max(0, round2(s.qty - s.held - res)) + ' available at ' + locOf(locId).name + ': the rest is reserved for cases or held as damaged.');
  }
  const held = round2(s.held + (o.heldDelta || 0)); if (held < 0 || held > q) throw new AppError(409, 'INVALID', 'Held quantity would not match the stock.');
  D.run('UPDATE stock SET qty=?, held=? WHERE item_id=? AND location_id=?', q, held, itemId, locId);
  if (delta !== 0) move(ctx, Object.assign({ item_id: itemId, location_id: locId, qty: round2(delta), kind }, o.move || {}));
}
const posQty = (v, f) => { const n = num(v, f); if (!(n > 0)) throw new AppError(400, 'INVALID', f + ' must be more than zero.'); return n; };
const needReason = (b, what) => { const r = String((b && b.reason) || '').trim(); if (r.length < 3) throw new AppError(400, 'REASON_REQUIRED', 'A reason is required to ' + what + '.'); return r; };
function audit(ctx, ref, action, before, after, reason) { D.audit(ctx, 'Store', ref, action, before, after, reason); }

/* ---------- reservations ---------- */
/* Set the reservation of a requirement to `target` (as much as the stock allows); updates qty, short_qty, serial, location and status. */
function allocate(ctx, req, target) {
  const item = itemOf(req.item_id); let r = D.one('SELECT * FROM requirements WHERE id=?', req.id), short;
  const wasPicked = r.status === 'Picked';
  if (item.kind === 'coffin') {
    let have = serials(r);
    while (have.length > target) { const s = have.pop(); D.run("UPDATE coffin_units SET status='In stock', case_id=NULL, req_id=NULL WHERE serial=?", s); move(ctx, { item_id: r.item_id, location_id: r.location_id, qty: -1, kind: 'release', case_id: r.case_id, ref: r.id, serial: s, reason: 'Released from the case' }); }
    if (have.length < target) {
      const want = target - have.length;
      let loc = r.location_id && have.length ? r.location_id : null;
      if (!loc) { const by = D.all("SELECT location_id, COUNT(*) n FROM coffin_units WHERE item_id=? AND status='In stock' GROUP BY location_id ORDER BY (location_id='MAIN') DESC", r.item_id); const pick = by.find(x => x.n >= want) || by.sort((a, b) => b.n - a.n)[0]; loc = pick ? pick.location_id : (r.location_id || 'MAIN'); }
      const units = D.all("SELECT serial FROM coffin_units WHERE item_id=? AND location_id=? AND status='In stock' ORDER BY received_at, serial LIMIT ?", r.item_id, loc, want);
      units.forEach(u => { D.run("UPDATE coffin_units SET status='Reserved', case_id=?, req_id=? WHERE serial=?", r.case_id, r.id, u.serial); have.push(u.serial); move(ctx, { item_id: r.item_id, location_id: loc, qty: 1, kind: 'reservation', case_id: r.case_id, ref: r.id, serial: u.serial, reason: 'Reserved for the case' }); });
      r.location_id = loc;
    }
    short = target - have.length;
    D.update('requirements', r.id, { qty: target, short_qty: short, serial: have.join(',') || null, location_id: r.location_id, status: short > 0 ? 'Short' : (wasPicked && target === r.qty ? 'Picked' : 'Reserved'), updated_at: nowOf(ctx) });
  } else {
    const cur = round2(r.qty - r.short_qty); let res = cur, loc = r.location_id;
    if (target < cur) { move(ctx, { item_id: r.item_id, location_id: loc, qty: round2(target - cur), kind: 'release', case_id: r.case_id, ref: r.id, reason: 'Released from the case' }); res = target; }
    else if (target > cur) {
      if (!loc || cur === 0) { // choose the store: the main store if it has enough, else the one with the most available
        const locs = D.all('SELECT id FROM store_locations WHERE active=1 ORDER BY (id=\'MAIN\') DESC').map(l => ({ id: l.id, a: availAt(r.item_id, l.id) }));
        const p = locs.find(l => l.a >= target) || locs.slice().sort((a, b) => b.a - a.a)[0]; loc = p ? p.id : 'MAIN';
      }
      D.run('UPDATE requirements SET location_id=? WHERE id=?', loc, r.id); // reservedAt() below must not count this requirement's old store
      const extra = Math.max(0, Math.min(round2(target - cur), availAt(r.item_id, loc)));
      if (extra > 0) move(ctx, { item_id: r.item_id, location_id: loc, qty: extra, kind: 'reservation', case_id: r.case_id, ref: r.id, reason: 'Reserved for the case' });
      res = round2(cur + extra);
    }
    short = round2(target - res);
    D.update('requirements', r.id, { qty: target, short_qty: short, location_id: loc, status: short > 0 ? 'Short' : (wasPicked && target === r.qty ? 'Picked' : 'Reserved'), updated_at: nowOf(ctx) });
  }
  return D.one('SELECT * FROM requirements WHERE id=?', r.id);
}
/* Raise (or update) the purchase request of a short requirement and alert the store, Sales and the coordinator. */
function shortage(ctx, r, why) {
  const item = itemOf(r.item_id);
  let pr = D.one("SELECT * FROM purchase_requests WHERE req_id=? AND status IN ('Open','Ordered')", r.id);
  if (pr) { if (pr.status === 'Open' && pr.qty !== r.short_qty) D.update('purchase_requests', pr.id, { qty: r.short_qty, updated_at: nowOf(ctx), updated_by: who(ctx) }); }
  else { pr = { id: D.nextNo('purchase_request', 'PR-', 5), item_id: r.item_id, qty: r.short_qty, case_id: r.case_id, reason: 'Shortage for case ' + r.case_id + (r.needed_at ? ', needed ' + ymd(r.needed_at) : ''), status: 'Open', created_by: who(ctx), created_at: nowOf(ctx), req_id: r.id }; D.insert('purchase_requests', pr); audit(ctx, pr.id, 'Purchase request raised (shortage)', null, pr); }
  const body = 'Case ' + r.case_id + ' needs ' + r.qty + ' × ' + item.name + '; ' + r.short_qty + ' short. Purchase request ' + pr.id + ' raised.' + (why ? ' ' + why : '');
  ['Store Manager', 'Sales Officer', 'Funeral Coordinator'].forEach(role => notify({ role, title: 'Store shortage: ' + item.name, body, prio: 'High', link: 'case:' + r.case_id, dedupe: 'store-short|' + r.id + '|' + r.short_qty }));
  return pr;
}
/* After stock comes back (receipt, return, release, repair…) try to cover the short requirements of the item, earliest need first. */
function fillShortages(ctx, itemId) {
  const list = D.all("SELECT * FROM requirements WHERE item_id=? AND status='Short' ORDER BY needed_at IS NULL, needed_at, created_at", itemId);
  for (const r of list) {
    const before = r.short_qty, n = allocate(ctx, r, r.qty);
    if (n.short_qty < before) {
      if (n.short_qty === 0) D.all("SELECT * FROM purchase_requests WHERE req_id=? AND status='Open'", r.id).forEach(pr => { D.update('purchase_requests', pr.id, { status: 'Cancelled', note: 'Covered from stock', updated_at: nowOf(ctx), updated_by: who(ctx) }); });
      else D.all("SELECT * FROM purchase_requests WHERE req_id=? AND status='Open'", r.id).forEach(pr => D.update('purchase_requests', pr.id, { qty: n.short_qty, updated_at: nowOf(ctx) }));
      notify({ role: 'Store Manager', title: n.short_qty ? 'Shortage partly covered' : 'Shortage covered', body: 'Case ' + r.case_id + ': ' + itemOf(r.item_id).name + (n.short_qty ? ', ' + n.short_qty + ' still short.' : ' now fully reserved.'), link: 'case:' + r.case_id, dedupe: 'store-fill|' + r.id + '|' + n.short_qty });
      changed(r.case_id);
    }
  }
}
function cancelReq(ctx, r, reason) {
  if (!ACTIVE.includes(r.status)) throw new AppError(409, 'INVALID_STATUS', 'Only a requirement that is reserved, short or picked can be cancelled (this one is ' + r.status + ').');
  allocate(ctx, r, 0);
  D.update('requirements', r.id, { status: 'Cancelled', short_qty: 0, note: reason || r.note, updated_at: nowOf(ctx) });
  D.all("SELECT id FROM purchase_requests WHERE req_id=? AND status='Open'", r.id).forEach(pr => D.update('purchase_requests', pr.id, { status: 'Cancelled', note: 'Requirement cancelled', updated_at: nowOf(ctx), updated_by: who(ctx) }));
  fillShortages(ctx, r.item_id); // what was released may cover another case
}

/* ---------- fiche technique → requirements ---------- */
const tableCols = t => { try { return D.all('PRAGMA table_info(' + t + ')').map(c => c.name); } catch (e) { return []; } };
const STORE_OF = new Map(CAT.ALL_ITEMS.filter(i => i.store).map(i => [i.id, i]));
const CAT_OF = new Map(CAT.ALL_ITEMS.map(i => [i.id, i]));
const toMs = v => { if (v == null || v === '') return null; if (typeof v === 'number') return v > 1e12 ? v : null; const s = String(v); if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !/[zZ+]/.test(s.slice(16))) return at(s.slice(0, 10), s.slice(11, 16)); const t = Date.parse(s); return isNaN(t) ? null : t; };
/* when the item is wanted, from the fiche's time planner (data.schedule, local 'YYYY-MM-DDTHH:MM'): coffin and chapel items for the wake,
   procession items for the ceremony, site equipment for the burial or cremation; else the funeral time. Care items: as soon as possible (no time). */
function wantedAt(data, catItem, cs) {
  const sc = (data && data.schedule) || {}, first = keys => { for (const k of keys) { const v = toMs(sc[k]); if (v) return v; } return null; };
  const own = toMs(data && (data.store_needed_at || data.needed_at)); if (own) return own;
  const cat = catItem && catItem.cat;
  if (cat === 'care') return null;
  const t = cat === 'coffin' || cat === 'ceremony' ? first(['wake_at', 'church_at', 'ceremony_at', 'final_at']) : cat === 'transport' ? first(['ceremony_at', 'church_at', 'final_at']) : first(['final_at', 'ceremony_at', 'church_at']);
  return t || (cs && cs.funeral_at) || null;
}
function placeFor(catItem, cs, data) {
  if (!catItem) return null; const sc = (data && data.schedule) || {};
  if (catItem.cat === 'care') return 'Mortuary — Pointe aux Sables';
  if (catItem.cat === 'coffin' || catItem.cat === 'ceremony') return sc.wake_place || (cs && (cs.funeral_home || cs.ceremony)) || 'Chapel / place of the wake';
  if (catItem.cat === 'final') return sc.cemetery_place || (cs && cs.cemetery) || 'Cemetery or crematorium';
  return sc.church_place || (cs && (cs.ceremony || cs.funeral_home)) || null;
}
/* the store needs of the completed fiche: Map storeItemId → {qty, needed_at, place}; null when the fiche tables are not there */
function needsOf(caseId, rev) {
  const lc = tableCols('fiche_lines'); if (!lc.length || !lc.includes('item_id')) return null;
  let rows;
  if (lc.includes('rev')) { const has = rev != null && D.one('SELECT 1 x FROM fiche_lines WHERE case_id=? AND rev=? LIMIT 1', caseId, rev); const r = has ? rev : (D.one('SELECT MAX(rev) m FROM fiche_lines WHERE case_id=?', caseId) || {}).m; rows = D.all('SELECT * FROM fiche_lines WHERE case_id=? AND rev IS ?', caseId, r); }
  else rows = D.all('SELECT * FROM fiche_lines WHERE case_id=?', caseId);
  rows = rows.filter(l => !(lc.includes('active') && l.active === 0) && !(lc.includes('deleted') && l.deleted) && !(lc.includes('selected') && l.selected === 0));
  const pc = tableCols('price_items'), pcol = pc.includes('store_item') ? 'store_item' : pc.includes('store') ? 'store' : null;
  const fc = tableCols('fiches'); let data = null;
  if (fc.includes('case_id') && fc.includes('data')) { const f = D.one('SELECT data FROM fiches WHERE case_id=?' + (fc.includes('rev') ? ' ORDER BY rev DESC' : '') + ' LIMIT 1', caseId); data = f && D.J(f.data, null); }
  const cs = D.one('SELECT * FROM cases WHERE id=?', caseId);
  const out = new Map();
  for (const l of rows) {
    let sid = STORE_OF.has(l.item_id) ? STORE_OF.get(l.item_id).store : null;
    if (pcol) { const p = D.one('SELECT ' + pcol + ' s FROM price_items WHERE id=?', l.item_id); if (p && p.s) sid = p.s; }
    if (!sid || !D.one('SELECT id FROM store_items WHERE id=? AND active=1', sid)) continue;
    const qty = l.qty == null ? 1 : Number(l.qty); if (!(qty > 0)) continue;
    const ci = CAT_OF.get(l.item_id), cur = out.get(sid), t = wantedAt(data, ci, cs);
    if (cur) { cur.qty = round2(cur.qty + qty); if (t && (!cur.needed_at || t < cur.needed_at)) cur.needed_at = t; }
    else out.set(sid, { qty, needed_at: t, place: placeFor(ci, cs, data) });
  }
  return out;
}
/* Bring the case's requirements in line with the completed fiche (first completion or a revision). Idempotent. */
function syncCase(ctx, caseId, rev) {
  const needs = needsOf(caseId, rev); if (needs === null) return null;
  const all = D.all("SELECT * FROM requirements WHERE case_id=? AND status<>'Cancelled' ORDER BY created_at", caseId);
  const first = !all.length, log = [], shorts = [];
  const items = new Set(all.map(r => r.item_id).concat([...needs.keys()]));
  for (const itemId of items) {
    const n = needs.get(itemId), item = itemOf(itemId);
    const done = all.filter(r => r.item_id === itemId && ['Issued', 'Returned'].includes(r.status)), act = all.filter(r => r.item_id === itemId && ACTIVE.includes(r.status));
    const covered = round2(done.reduce((t, r) => t + r.qty, 0)), target = n ? round2(n.qty - covered) : -covered;
    if (target < 0 && covered > 0) { log.push(item.name + ': ' + (-target) + ' issued but no longer needed — arrange the return'); done.forEach(r => D.update('requirements', r.id, { note: 'Fiche revision ' + (rev || '') + ': ' + (-target) + ' no longer needed — arrange the return', updated_at: nowOf(ctx) })); }
    if (target <= 0) { act.forEach(r => { cancelReq(ctx, r, 'No longer on the fiche (revision ' + (rev == null ? '—' : rev) + ')'); log.push(item.name + ': released ' + (r.qty - r.short_qty)); }); continue; }
    let keep = act[0];
    act.slice(1).forEach(r => cancelReq(ctx, r, 'Merged into ' + keep.id));
    if (!keep) {
      keep = { id: rid('RQ'), case_id: caseId, item_id: itemId, qty: 0, needed_at: n.needed_at, place: n.place, status: 'Reserved', rev: rev == null ? null : rev, short_qty: 0, source: 'fiche', created_at: nowOf(ctx), updated_at: nowOf(ctx) };
      D.insert('requirements', keep); log.push(item.name + ': ' + target + ' added');
    } else if (keep.qty !== target) log.push(item.name + ': ' + keep.qty + ' → ' + target);
    D.update('requirements', keep.id, { needed_at: n.needed_at, place: n.place, rev: rev == null ? keep.rev : rev });
    const r = (keep.qty !== target || keep.status === 'Short') ? allocate(ctx, keep, target) : D.one('SELECT * FROM requirements WHERE id=?', keep.id);
    if (r.short_qty > 0) shorts.push(r);
  }
  if (!first && log.length) D.run('UPDATE requirements SET ack_by=NULL, ack_at=NULL WHERE case_id=?', caseId); // a revised list must be acknowledged again
  shorts.forEach(r => shortage(ctx, r));
  if (first && needs.size) notify({ role: 'Store Manager', title: 'New store requirements', body: 'Case ' + caseId + ': ' + needs.size + ' item(s) to reserve and pick' + (shorts.length ? ', ' + shorts.length + ' short' : '') + '.', link: 'case:' + caseId, dedupe: 'store-req|' + caseId + '|' + rev });
  else if (!first && log.length) notify({ role: 'Store Manager', title: 'Revised picking list', body: 'Case ' + caseId + ', fiche revision ' + (rev == null ? '—' : rev) + ': ' + log.join('; ') + '.', link: 'case:' + caseId, dedupe: 'store-rev|' + caseId + '|' + rev });
  if (first || log.length) audit(ctx, caseId, first ? 'Store requirements created from the fiche' : 'Store requirements revised from the fiche', null, { rev, changes: log, short: shorts.map(r => r.item_id) });
  changed(caseId);
  return { first, changes: log, short: shorts.length };
}
bus.on('fiche.completed', (p, ctx) => {
  if (!p || !p.caseId) return;
  try { D.tx(() => syncCase(sys(ctx), p.caseId, p.rev)); }
  catch (e) { console.error('[store] requirements for ' + p.caseId + ' not updated:', e.message); try { notify({ role: 'Store Manager', title: 'Store requirements need attention', body: 'Case ' + p.caseId + ': the requirements could not be updated automatically (' + e.message + ').', link: 'case:' + p.caseId }); } catch (e2) { } }
});
bus.on('fiche.reopened', () => { /* nothing is released while the fiche is being revised; the next completion revises the requirements */ });
bus.on('case.closed', () => { });

/* ---------- views ---------- */
function stockList(q) {
  q = q || {};
  const items = D.all('SELECT * FROM store_items WHERE (?=\'\' OR kind=?) ' + (q.all ? '' : 'AND active=1 ') + 'ORDER BY CASE kind WHEN \'coffin\' THEN 1 WHEN \'urn\' THEN 2 WHEN \'consumable\' THEN 3 ELSE 4 END, name', q.kind || '', q.kind || '');
  const locs = D.all('SELECT * FROM store_locations WHERE active=1 ORDER BY (id=\'MAIN\') DESC, name');
  return { locations: locs, items: items.map(i => {
    const per = locs.map(l => { const s = D.one('SELECT * FROM stock WHERE item_id=? AND location_id=?', i.id, l.id) || { qty: 0, held: 0 }, res = reservedAt(i.id, l.id); return { location_id: l.id, on_hand: s.qty, held: s.held, reserved: round2(res), available: round2(s.qty - s.held - res) }; });
    const tot = k => round2(per.reduce((t, x) => t + x[k], 0));
    const o = Object.assign({}, i, { per, on_hand: tot('on_hand'), held: tot('held'), reserved: tot('reserved'), available: tot('available'),
      short: round2((D.one("SELECT COALESCE(SUM(short_qty),0) n FROM requirements WHERE item_id=? AND status='Short'", i.id) || {}).n || 0),
      on_order: round2((D.one("SELECT COALESCE(SUM(qty),0) n FROM purchase_requests WHERE item_id=? AND status IN ('Open','Ordered')", i.id) || {}).n || 0),
      out_on_rental: i.kind === 'rental' ? round2((D.one("SELECT COALESCE(SUM(qty_out - qty_back),0) n FROM rentals WHERE item_id=? AND status='Out'", i.id) || {}).n || 0) : 0 });
    o.reorder = i.reorder_level > 0 && o.available <= i.reorder_level;
    return o;
  }) };
}
const caseBrief = id => { const c = D.one('SELECT id, service_type, status, funeral_at, branch_id, entity_id FROM cases WHERE id=?', id); return c; };
function reqOut(r) { const i = D.one('SELECT name, kind, unit FROM store_items WHERE id=?', r.item_id) || {}; const l = r.location_id && D.one('SELECT name FROM store_locations WHERE id=?', r.location_id); return Object.assign({}, r, { item: i.name, kind: i.kind, unit: i.unit, location: l ? l.name : null, serials: serials(r), reserved_qty: round2(r.qty - r.short_qty), expected_at: r.short_qty > 0 ? ((D.one("SELECT expected_at FROM purchase_requests WHERE req_id=? AND status IN ('Open','Ordered') ORDER BY created_at DESC", r.id) || {}).expected_at || null) : null }); }
function rentalOut(x, now) { const i = D.one('SELECT name, unit FROM store_items WHERE id=?', x.item_id) || {}; return Object.assign({}, x, { item: i.name, unit: i.unit, outstanding: round2(x.qty_out - x.qty_back), overdue: x.status === 'Out' && x.expected_return && x.expected_return < (now || Date.now()) }); }
function caseView(ctx, caseId, withCost) {
  const reqs = D.all('SELECT * FROM requirements WHERE case_id=? ORDER BY status=\'Cancelled\', needed_at IS NULL, needed_at, created_at', caseId).map(reqOut);
  const rentals = D.all('SELECT * FROM rentals WHERE case_id=? ORDER BY issued_at', caseId).map(x => rentalOut(x, nowOf(ctx)));
  const moves = D.all('SELECT m.*, i.name item, i.kind item_kind FROM stock_moves m JOIN store_items i ON i.id=m.item_id WHERE m.case_id=? ORDER BY m.at, m.id', caseId);
  const out = { caseId, requirements: reqs, rentals, moves, purchases: D.all('SELECT * FROM purchase_requests WHERE case_id=? ORDER BY created_at', caseId),
    summary: { total: reqs.filter(r => r.status !== 'Cancelled').length, short: reqs.filter(r => r.status === 'Short').length, picked: reqs.filter(r => r.status === 'Picked').length, issued: reqs.filter(r => ['Issued', 'Returned'].includes(r.status)).length,
      ready: reqs.filter(r => r.status !== 'Cancelled').length > 0 && reqs.filter(r => ['Reserved', 'Short'].includes(r.status)).length === 0, acknowledged: reqs.some(r => r.status !== 'Cancelled') && reqs.filter(r => ACTIVE.includes(r.status)).every(r => r.ack_at),
      rentalsOpen: rentals.filter(x => x.status !== 'Closed').length } };
  if (withCost) { // goods used by the case (coffins, urns, consumables) — reusable rental equipment is never charged as consumed stock
    const used = moves.filter(m => m.item_kind !== 'rental' && ['issue', 'consume', 'return'].includes(m.kind));
    out.cost = { total: round2(used.reduce((t, m) => t + (m.unit_cost == null ? 0 : -m.qty * m.unit_cost), 0)), complete: used.every(m => m.unit_cost != null), lines: used.length };
  }
  return out;
}

/* ---------- writes ---------- */
function receipt(ctx, b) {
  const item = itemOf(str(b.item_id, 'Item')), loc = locOf(b.location_id || 'MAIN'), qty = posQty(b.qty, 'Quantity');
  if (!item.active) throw new AppError(409, 'INACTIVE', 'This item is no longer active.');
  return D.tx(() => {
    const ref = b.ref ? String(b.ref).slice(0, 80) : D.nextNo('store_receipt', 'GRN-', 5);
    let list = [];
    if (item.kind === 'coffin') {
      if (qty !== Math.floor(qty)) throw new AppError(400, 'INVALID', 'Coffins are received one by one (whole number).');
      list = (Array.isArray(b.serials) ? b.serials : String(b.serials || '').split(/[\s,;]+/)).map(s => String(s).trim().toUpperCase()).filter(Boolean);
      if (list.length && list.length !== qty) throw new AppError(400, 'SERIALS', qty + ' coffin(s) received but ' + list.length + ' serial number(s) given.');
      if (new Set(list).size !== list.length) throw new AppError(400, 'SERIALS', 'The same serial number is given twice.');
      if (!list.length) for (let k = 0; k < qty; k++) { let s; do { s = D.nextNo('coffin_serial', 'CF-', 4); } while (D.one('SELECT 1 x FROM coffin_units WHERE serial=?', s)); list.push(s); }
      list.forEach(s => { if (D.one('SELECT 1 x FROM coffin_units WHERE serial=?', s)) throw new AppError(409, 'DUPLICATE', 'Coffin serial ' + s + ' is already in the system.'); });
      list.forEach(s => { D.insert('coffin_units', { serial: s, item_id: item.id, location_id: loc.id, status: 'In stock', case_id: null, received_at: nowOf(ctx), req_id: null }); onHand(ctx, item.id, loc.id, 1, 'receipt', { move: { ref, serial: s, reason: b.supplier ? 'Supplier: ' + String(b.supplier).slice(0, 80) : null } }); });
    } else onHand(ctx, item.id, loc.id, qty, 'receipt', { move: { ref, reason: b.supplier ? 'Supplier: ' + String(b.supplier).slice(0, 80) : null } });
    if (b.pr_id) { const pr = D.one('SELECT * FROM purchase_requests WHERE id=?', b.pr_id); if (!pr || pr.item_id !== item.id) throw new AppError(400, 'INVALID', 'The purchase request is not for this item.'); D.update('purchase_requests', pr.id, { status: 'Received', updated_at: nowOf(ctx), updated_by: who(ctx), note: 'Received ' + ref }); }
    audit(ctx, ref, 'Stock received', null, { item: item.id, location: loc.id, qty, serials: list, pr: b.pr_id || null });
    fillShortages(ctx, item.id); changed();
    return { ok: true, ref, serials: list };
  });
}
function adjust(ctx, b) {
  const item = itemOf(str(b.item_id, 'Item')), loc = locOf(b.location_id || 'MAIN'), kind = b.kind === 'write-off' ? 'write-off' : 'adjust';
  const reason = needReason(b, kind === 'write-off' ? 'write stock off' : 'adjust stock');
  let qty = num(b.qty, 'Quantity'); if (!qty) throw new AppError(400, 'INVALID', 'The quantity cannot be zero.');
  if (kind === 'write-off') qty = -Math.abs(qty);
  return D.tx(() => {
    const before = stockRow(item.id, loc.id), ref = D.nextNo('store_adjust', 'ADJ-', 5);
    if (item.kind === 'coffin') {
      if (qty > 0) throw new AppError(400, 'INVALID', 'Coffins are added with a receipt (each one needs a serial number).');
      const list = (Array.isArray(b.serials) ? b.serials : String(b.serials || '').split(/[\s,;]+/)).map(s => String(s).trim().toUpperCase()).filter(Boolean);
      if (list.length !== -qty) throw new AppError(400, 'SERIALS', 'Name the serial number of each coffin taken out (' + (-qty) + ').');
      list.forEach(s => {
        const u = D.one('SELECT * FROM coffin_units WHERE serial=?', s); if (!u || u.item_id !== item.id || u.location_id !== loc.id) throw new AppError(404, 'NOT_FOUND', 'Coffin ' + s + ' is not in this store under this model.');
        if (!['In stock', 'Damaged'].includes(u.status)) throw new AppError(409, 'STOCK_COMMITTED', 'Coffin ' + s + ' is ' + u.status.toLowerCase() + ' — release it from the case first.');
        onHand(ctx, item.id, loc.id, -1, kind, { heldDelta: u.status === 'Damaged' ? -1 : 0, move: { ref, serial: s, reason } });
        D.update('coffin_units', s, { status: 'Written off', note: reason }, 'serial');
      });
    } else {
      const fromHeld = kind === 'write-off' && b.from_held ? Math.min(-qty, before.held) : 0;
      if (kind === 'write-off' && b.from_held && fromHeld < -qty) throw new AppError(409, 'INVALID', 'Only ' + before.held + ' held (damaged) at this store.');
      onHand(ctx, item.id, loc.id, qty, kind, { heldDelta: -fromHeld, move: { ref, reason } });
    }
    const after = stockRow(item.id, loc.id);
    audit(ctx, ref, kind === 'write-off' ? 'Stock written off' : 'Stock adjusted', { item: item.id, location: loc.id, qty: before.qty, held: before.held }, { qty: after.qty, held: after.held, delta: qty }, reason);
    if (qty > 0) fillShortages(ctx, item.id); changed();
    return { ok: true, ref, on_hand: after.qty, held: after.held };
  });
}
function count(ctx, b) {
  const loc = locOf(b.location_id || 'MAIN'), reason = needReason(b, 'post a stock count');
  const lines = Array.isArray(b.lines) ? b.lines : []; if (!lines.length) throw new AppError(400, 'INVALID', 'Enter at least one counted item.');
  return D.tx(() => {
    const ref = D.nextNo('store_count', 'CNT-', 5), report = [];
    for (const l of lines) {
      const item = itemOf(l.item_id); if (item.kind === 'coffin') throw new AppError(400, 'INVALID', 'Coffins are counted by serial: use an adjustment with the serial numbers.');
      const counted = num(l.counted, 'Counted quantity', { min: 0 }), s = stockRow(item.id, loc.id), diff = round2(counted - s.qty);
      if (diff) onHand(ctx, item.id, loc.id, diff, 'adjust', { move: { ref, reason: 'Stock count: ' + reason } });
      report.push({ item_id: item.id, item: item.name, system: s.qty, counted, variance: diff });
      if (diff > 0) fillShortages(ctx, item.id);
    }
    audit(ctx, ref, 'Stock count posted', null, { location: loc.id, report }, reason); changed();
    return { ok: true, ref, report };
  });
}
function transfer(ctx, b) {
  const item = itemOf(str(b.item_id, 'Item')), from = locOf(str(b.from, 'From store')), to = locOf(str(b.to, 'To store'));
  if (from.id === to.id) throw new AppError(400, 'INVALID', 'Choose two different stores.');
  return D.tx(() => {
    const ref = D.nextNo('store_transfer', 'TRF-', 5); let qty;
    if (item.kind === 'coffin') {
      const list = (Array.isArray(b.serials) ? b.serials : String(b.serials || '').split(/[\s,;]+/)).map(s => String(s).trim().toUpperCase()).filter(Boolean);
      if (!list.length) throw new AppError(400, 'SERIALS', 'Name the serial number of each coffin to move.');
      list.forEach(s => {
        const u = D.one('SELECT * FROM coffin_units WHERE serial=?', s); if (!u || u.item_id !== item.id || u.location_id !== from.id) throw new AppError(404, 'NOT_FOUND', 'Coffin ' + s + ' is not in ' + from.name + ' under this model.');
        if (!['In stock', 'Reserved', 'Damaged'].includes(u.status)) throw new AppError(409, 'INVALID_STATUS', 'Coffin ' + s + ' is ' + u.status.toLowerCase() + '.');
        const r = u.req_id && D.one('SELECT * FROM requirements WHERE id=?', u.req_id);
        if (r && serials(r).length > 1) throw new AppError(409, 'INVALID', 'Coffin ' + s + ' is reserved with others for case ' + r.case_id + '; move them together from the case.');
        const dmg = u.status === 'Damaged' ? 1 : 0;
        onHand(ctx, item.id, from.id, -1, 'transfer', { fromReserved: !!r, heldDelta: -dmg, move: { ref, serial: s, case_id: r ? r.case_id : null, reason: 'To ' + to.name } });
        onHand(ctx, item.id, to.id, 1, 'transfer', { heldDelta: dmg, move: { ref, serial: s, case_id: r ? r.case_id : null, reason: 'From ' + from.name } });
        D.update('coffin_units', s, { location_id: to.id }, 'serial');
        if (r) D.update('requirements', r.id, { location_id: to.id, updated_at: nowOf(ctx) });
      });
      qty = list.length;
    } else {
      qty = posQty(b.qty, 'Quantity'); const a = availAt(item.id, from.id);
      if (qty > a) throw new AppError(409, 'STOCK_COMMITTED', 'Only ' + a + ' available to move at ' + from.name + ' (the rest is reserved for cases or held as damaged).');
      onHand(ctx, item.id, from.id, -qty, 'transfer', { move: { ref, reason: 'To ' + to.name } });
      onHand(ctx, item.id, to.id, qty, 'transfer', { move: { ref, reason: 'From ' + from.name } });
    }
    audit(ctx, ref, 'Stock transferred', null, { item: item.id, from: from.id, to: to.id, qty }, b.reason || null);
    fillShortages(ctx, item.id); changed();
    return { ok: true, ref };
  });
}
function coffinStatus(ctx, serial, b) {
  const status = b.status, reason = needReason(b, 'change the state of a coffin');
  if (!['Damaged', 'In stock'].includes(status)) throw new AppError(400, 'INVALID', 'A coffin can be marked Damaged, or back In stock after repair.');
  return D.tx(() => {
    const u = D.one('SELECT * FROM coffin_units WHERE serial=?', String(serial).toUpperCase()); if (!u) throw new AppError(404, 'NOT_FOUND', 'Coffin not found');
    if (status === 'Damaged') {
      if (!['In stock', 'Reserved'].includes(u.status)) throw new AppError(409, 'INVALID_STATUS', 'Coffin ' + u.serial + ' is ' + u.status.toLowerCase() + '.');
      const r = u.req_id && D.one('SELECT * FROM requirements WHERE id=?', u.req_id);
      if (r) { // take it off the case and reserve another unit of the same model if there is one
        const rest = serials(r).filter(s => s !== u.serial);
        D.run("UPDATE coffin_units SET status='In stock', case_id=NULL, req_id=NULL WHERE serial=?", u.serial);
        D.update('requirements', r.id, { serial: rest.join(',') || null, short_qty: round2(r.short_qty + 1), status: r.status === 'Picked' ? 'Reserved' : r.status });
        move(ctx, { item_id: u.item_id, location_id: u.location_id, qty: -1, kind: 'release', case_id: r.case_id, ref: r.id, serial: u.serial, reason: 'Damaged: ' + reason });
      }
      D.update('coffin_units', u.serial, { status: 'Damaged', case_id: null, req_id: null, note: reason }, 'serial');
      const s = stockRow(u.item_id, u.location_id); D.run('UPDATE stock SET held=? WHERE item_id=? AND location_id=?', round2(s.held + 1), u.item_id, u.location_id);
      if (r) { const n = allocate(ctx, D.one('SELECT * FROM requirements WHERE id=?', r.id), r.qty); if (n.short_qty > 0) shortage(ctx, n, 'Coffin ' + u.serial + ' was found damaged.'); else notify({ role: 'Store Manager', title: 'Coffin replaced on a case', body: 'Case ' + r.case_id + ': damaged coffin ' + u.serial + ' replaced by ' + serials(n).join(', ') + '.', link: 'case:' + r.case_id }); }
    } else {
      if (u.status !== 'Damaged') throw new AppError(409, 'INVALID_STATUS', 'Only a damaged coffin can be put back in stock.');
      D.update('coffin_units', u.serial, { status: 'In stock', note: reason }, 'serial');
      const s = stockRow(u.item_id, u.location_id); D.run('UPDATE stock SET held=? WHERE item_id=? AND location_id=?', Math.max(0, round2(s.held - 1)), u.item_id, u.location_id);
      fillShortages(ctx, u.item_id);
    }
    audit(ctx, u.serial, 'Coffin marked ' + status, { status: u.status }, { status }, reason); changed();
    return { ok: true };
  });
}
function resolveHeld(ctx, b) {
  const item = itemOf(str(b.item_id, 'Item')), loc = locOf(b.location_id || 'MAIN'), qty = posQty(b.qty, 'Quantity'), reason = needReason(b, 'resolve damaged stock');
  if (item.kind === 'coffin') throw new AppError(400, 'INVALID', 'Damaged coffins are handled one by one by serial number.');
  if (!['Repaired', 'Written off'].includes(b.outcome)) throw new AppError(400, 'INVALID', 'Outcome: Repaired or Written off.');
  return D.tx(() => {
    const s = stockRow(item.id, loc.id); if (qty > s.held) throw new AppError(409, 'INVALID', 'Only ' + s.held + ' held (damaged) at ' + loc.name + '.');
    if (b.outcome === 'Repaired') { D.run('UPDATE stock SET held=? WHERE item_id=? AND location_id=?', round2(s.held - qty), item.id, loc.id); move(ctx, { item_id: item.id, location_id: loc.id, qty: 0, kind: 'adjust', reason: 'Repaired, back in use (' + qty + '): ' + reason }); fillShortages(ctx, item.id); }
    else onHand(ctx, item.id, loc.id, -qty, 'write-off', { heldDelta: -qty, move: { reason } });
    audit(ctx, item.id, 'Damaged stock ' + b.outcome.toLowerCase(), { held: s.held }, { qty, location: loc.id }, reason); changed();
    return { ok: true };
  });
}
function loadReq(ctx, id) { const r = D.one('SELECT * FROM requirements WHERE id=?', id); if (!r) throw new AppError(404, 'NOT_FOUND', 'Requirement not found'); const c = caseOf(r.case_id); ctx.scope(c.branch_id, c.entity_id); return r; }
function addReq(ctx, b) {
  const c = caseOf(str(b.case_id, 'Case')); ctx.scope(c.branch_id, c.entity_id);
  const item = itemOf(str(b.item_id, 'Item')), qty = posQty(b.qty, 'Quantity');
  if (item.kind === 'coffin' && qty !== Math.floor(qty)) throw new AppError(400, 'INVALID', 'Coffins are counted one by one.');
  return D.tx(() => {
    const r = { id: rid('RQ'), case_id: c.id, item_id: item.id, qty: 0, needed_at: b.needed_at ? toMs(b.needed_at) : (c.funeral_at || null), place: b.place ? String(b.place).slice(0, 120) : null, status: 'Reserved', rev: null, note: b.note ? String(b.note).slice(0, 300) : null, short_qty: 0, source: 'manual', created_at: nowOf(ctx), updated_at: nowOf(ctx) };
    D.insert('requirements', r); const n = allocate(ctx, r, qty); if (n.short_qty > 0) shortage(ctx, n);
    audit(ctx, r.id, 'Store requirement added', null, { case: c.id, item: item.id, qty }, b.note || null); changed(c.id);
    return reqOut(n);
  });
}
function pick(ctx, r, b) {
  if (r.status === 'Short') throw new AppError(409, 'SHORT', r.short_qty + ' still short — receive or transfer stock before picking.');
  if (r.status !== 'Reserved') throw new AppError(409, 'INVALID_STATUS', 'Only a reserved requirement can be picked (this one is ' + r.status + ').');
  return D.tx(() => {
    const item = itemOf(r.item_id);
    if (b.qty != null && b.qty !== '' && Number(b.qty) !== r.qty) throw new AppError(409, 'PICK_QTY', 'The quantity picked must match the ' + r.qty + ' reserved. Record damaged or missing stock first (adjustment or damaged coffin), then pick.');
    if (item.kind === 'coffin' && b.serial) { // the store picks another unit of the same model than the one reserved
      const want = String(b.serial).trim().toUpperCase(), have = serials(r);
      if (!have.includes(want)) {
        const u = D.one('SELECT * FROM coffin_units WHERE serial=?', want);
        if (!u || u.item_id !== r.item_id || u.status !== 'In stock' || u.location_id !== r.location_id) throw new AppError(409, 'INVALID', 'Coffin ' + want + ' is not an available unit of this model in the same store.');
        const out = have.shift(); D.run("UPDATE coffin_units SET status='In stock', case_id=NULL, req_id=NULL WHERE serial=?", out);
        D.run("UPDATE coffin_units SET status='Reserved', case_id=?, req_id=? WHERE serial=?", r.case_id, r.id, want); have.unshift(want);
        move(ctx, { item_id: r.item_id, location_id: r.location_id, qty: -1, kind: 'release', case_id: r.case_id, ref: r.id, serial: out, reason: 'Swapped at picking' });
        move(ctx, { item_id: r.item_id, location_id: r.location_id, qty: 1, kind: 'reservation', case_id: r.case_id, ref: r.id, serial: want, reason: 'Swapped at picking' });
        D.update('requirements', r.id, { serial: have.join(',') });
      }
    }
    D.update('requirements', r.id, { status: 'Picked', picked_qty: r.qty, picked_by: who(ctx), picked_at: nowOf(ctx), updated_at: nowOf(ctx) });
    audit(ctx, r.id, 'Picked', { status: r.status }, { status: 'Picked', qty: r.qty }); changed(r.case_id);
    const left = D.one("SELECT COUNT(*) n FROM requirements WHERE case_id=? AND status IN ('Reserved','Short')", r.case_id).n;
    if (!left) notify({ role: 'Funeral Coordinator', title: 'Store items ready', body: 'Case ' + r.case_id + ': every store item is picked and staged.', link: 'case:' + r.case_id, dedupe: 'store-ready|' + r.case_id + '|' + r.rev });
    return reqOut(D.one('SELECT * FROM requirements WHERE id=?', r.id));
  });
}
function issueRental(ctx, o) {
  const item = itemOf(o.item_id); if (item.kind !== 'rental') throw new AppError(400, 'INVALID', item.name + ' is not a rental item.');
  const cond = String(o.condition_out || '').trim(); if (!cond) throw new AppError(400, 'CONDITION_REQUIRED', 'Record the condition of the items at issue.');
  const exp = o.expected_return ? toMs(o.expected_return) : null;
  const x = { id: D.nextNo('rental', 'RN-', 5), case_id: o.case_id, item_id: item.id, qty_out: o.qty, location_id: o.location_id, issued_at: nowOf(ctx), issued_by: who(ctx), custodian: o.custodian || null, condition_out: cond.slice(0, 200),
    expected_return: exp || ((o.needed_at || nowOf(ctx)) + DAY), qty_back: 0, status: 'Out', req_id: o.req_id || null };
  D.insert('rentals', x); return x;
}
function issue(ctx, r, b) {
  if (r.status === 'Short') throw new AppError(409, 'SHORT', r.short_qty + ' still short — the items cannot be issued yet.');
  if (r.status !== 'Picked') throw new AppError(409, 'NOT_PICKED', 'Pick and stage the items before they are issued.');
  const emp = D.one('SELECT id, name FROM employees WHERE id=?', String(b.collected_by || '')); if (!emp) throw new AppError(400, 'COLLECTED_BY', 'Record who collected the items (the driver or team member).');
  return D.tx(() => {
    const item = itemOf(r.item_id), dest = b.destination ? String(b.destination).slice(0, 120) : r.place; let rental = null;
    if (item.kind === 'coffin') serials(r).forEach(s => { onHand(ctx, item.id, r.location_id, -1, 'issue', { fromReserved: true, move: { case_id: r.case_id, ref: r.id, serial: s, reason: 'Collected by ' + emp.name + (dest ? ' → ' + dest : '') } }); D.update('coffin_units', s, { status: 'Issued' }, 'serial'); });
    else onHand(ctx, item.id, r.location_id, -r.qty, 'issue', { fromReserved: true, move: { case_id: r.case_id, ref: r.id, reason: 'Collected by ' + emp.name + (dest ? ' → ' + dest : '') } });
    if (item.kind === 'rental') rental = issueRental(ctx, { case_id: r.case_id, item_id: item.id, qty: r.qty, location_id: r.location_id, condition_out: b.condition_out, expected_return: b.expected_return, custodian: emp.name, needed_at: r.needed_at, req_id: r.id });
    D.update('requirements', r.id, { status: 'Issued', issued_qty: r.qty, issued_at: nowOf(ctx), issued_by: who(ctx), collected_by: emp.id, collected_name: emp.name, destination: dest, rental_id: rental ? rental.id : null, updated_at: nowOf(ctx) });
    audit(ctx, r.id, 'Issued (collected by ' + emp.name + ')', { status: r.status }, { status: 'Issued', qty: r.qty, collected_by: emp.id, destination: dest, rental: rental && rental.id }); changed(r.case_id);
    return reqOut(D.one('SELECT * FROM requirements WHERE id=?', r.id));
  });
}
function returnReq(ctx, r, b) {
  if (r.status !== 'Issued') throw new AppError(409, 'INVALID_STATUS', 'Only issued items can be returned to the store.');
  const item = itemOf(r.item_id); if (item.kind === 'rental') throw new AppError(400, 'INVALID', 'Rental items come back through Rentals & returns (QC check).');
  const reason = needReason(b, 'return items to the store'), left = round2(r.issued_qty - r.returned_qty), qty = b.qty == null || b.qty === '' ? left : posQty(b.qty, 'Quantity');
  if (qty > left) throw new AppError(409, 'INVALID', 'Only ' + left + ' issued and not yet returned.');
  return D.tx(() => {
    if (item.kind === 'coffin') { const list = serials(r).filter(s => (D.one('SELECT status FROM coffin_units WHERE serial=?', s) || {}).status === 'Issued').slice(0, qty); list.forEach(s => { onHand(ctx, item.id, r.location_id, 1, 'return', { move: { case_id: r.case_id, ref: r.id, serial: s, reason } }); D.update('coffin_units', s, { status: 'In stock', case_id: null, req_id: null }, 'serial'); }); }
    else onHand(ctx, item.id, r.location_id, qty, 'return', { move: { case_id: r.case_id, ref: r.id, reason } });
    const back = round2(r.returned_qty + qty); D.update('requirements', r.id, { returned_qty: back, status: back >= r.issued_qty ? 'Returned' : 'Issued', updated_at: nowOf(ctx) });
    audit(ctx, r.id, 'Returned to the store', null, { qty }, reason); fillShortages(ctx, item.id); changed(r.case_id);
    return reqOut(D.one('SELECT * FROM requirements WHERE id=?', r.id));
  });
}
function consume(ctx, caseId, b) {
  const c = caseOf(caseId); ctx.scope(c.branch_id, c.entity_id);
  const item = itemOf(str(b.item_id, 'Item')), loc = locOf(b.location_id || 'MORTUARY'), qty = posQty(b.qty, 'Quantity');
  if (item.kind === 'rental') throw new AppError(400, 'INVALID', 'Rental equipment is issued and returned, not consumed.');
  if (item.kind === 'coffin') throw new AppError(400, 'INVALID', 'A coffin is issued from the case requirements (by serial number).');
  return D.tx(() => {
    const a = availAt(item.id, loc.id); if (qty > a) throw new AppError(409, 'STOCK_COMMITTED', 'Only ' + a + ' available at ' + loc.name + '.');
    onHand(ctx, item.id, loc.id, -qty, 'consume', { move: { case_id: c.id, reason: b.note ? String(b.note).slice(0, 200) : 'Used for the case' } });
    audit(ctx, c.id, 'Consumption posted to the case', null, { item: item.id, qty, location: loc.id }); changed(c.id);
    return caseView(ctx, c.id, true);
  });
}
function loadRental(ctx, id) { const x = D.one('SELECT * FROM rentals WHERE id=?', id); if (!x) throw new AppError(404, 'NOT_FOUND', 'Rental not found'); const c = caseOf(x.case_id); ctx.scope(c.branch_id, c.entity_id); return x; }
function rentalReturn(ctx, x, b) {
  if (x.status === 'Closed') throw new AppError(409, 'INVALID_STATUS', 'This rental is closed.');
  if (x.qc_at) throw new AppError(409, 'QC_DONE', 'QC has signed this return off; it can only be closed now.');
  const back = num(b.qty_back, 'Quantity back', { min: 0 }), dmg = b.damaged_qty == null || b.damaged_qty === '' ? 0 : num(b.damaged_qty, 'Damaged', { min: 0 });
  if (dmg > back) throw new AppError(400, 'INVALID', 'Damaged items are part of the quantity back.');
  const tot = round2(x.qty_back + back); if (tot > x.qty_out) throw new AppError(400, 'INVALID', 'More back (' + tot + ') than issued (' + x.qty_out + ').');
  if (!back) throw new AppError(400, 'INVALID', 'Enter the quantity that came back.');
  return D.tx(() => {
    const loc = x.location_id || 'MAIN';
    onHand(ctx, x.item_id, loc, back, 'return', { heldDelta: dmg, move: { case_id: x.case_id, ref: x.id, reason: dmg ? dmg + ' damaged — held until resolved' : 'Rental return' } });
    const upd = { qty_back: tot, damaged_qty: round2(x.damaged_qty + dmg), missing_qty: round2(x.qty_out - tot), returned_at: nowOf(ctx), returned_by: who(ctx), status: 'Returned', findings: b.note ? ((x.findings ? x.findings + '\n' : '') + 'Store: ' + String(b.note).slice(0, 300)) : x.findings };
    D.update('rentals', x.id, upd);
    audit(ctx, x.id, 'Rental return recorded', { qty_back: x.qty_back }, upd);
    notify({ role: 'QC Officer', title: 'Rental return to check', body: 'Case ' + x.case_id + ': ' + tot + ' of ' + x.qty_out + ' × ' + itemOf(x.item_id).name + ' back' + (upd.damaged_qty ? ', ' + upd.damaged_qty + ' damaged' : '') + (upd.missing_qty ? ', ' + upd.missing_qty + ' missing' : '') + '.', link: 'case:' + x.case_id, dedupe: 'store-rqc|' + x.id + '|' + tot });
    fillShortages(ctx, x.item_id);
    changed(x.case_id);
    return rentalOut(D.one('SELECT * FROM rentals WHERE id=?', x.id), nowOf(ctx));
  });
}
function rentalQc(ctx, x, b) {
  if (x.status !== 'Returned') throw new AppError(409, 'INVALID_STATUS', x.status === 'Out' ? 'The store must record the return before QC.' : 'QC is already signed off.');
  const dmg = b.damaged_qty == null || b.damaged_qty === '' ? x.damaged_qty : num(b.damaged_qty, 'Damaged', { min: 0 });
  if (dmg > x.qty_back) throw new AppError(400, 'INVALID', 'Damaged cannot be more than the quantity back (' + x.qty_back + ').');
  const findings = String(b.findings || '').trim(); if ((dmg > 0 || x.missing_qty > 0) && findings.length < 3) throw new AppError(400, 'FINDINGS_REQUIRED', 'Record the findings for the damaged or missing items.');
  return D.tx(() => {
    const loc = x.location_id || 'MAIN', diff = round2(dmg - x.damaged_qty), s = stockRow(x.item_id, loc);
    if (diff) { const held = round2(s.held + diff); if (held < 0 || held > s.qty) throw new AppError(409, 'INVALID', 'The damaged quantity no longer matches the stock.'); if (diff > 0 && round2(s.qty - held - reservedAt(x.item_id, loc)) < 0) throw new AppError(409, 'STOCK_COMMITTED', 'These items are already reserved for another case; resolve that first.'); D.run('UPDATE stock SET held=? WHERE item_id=? AND location_id=?', held, x.item_id, loc); move(ctx, { item_id: x.item_id, location_id: loc, qty: 0, kind: 'adjust', case_id: x.case_id, ref: x.id, reason: 'QC: damaged changed from ' + x.damaged_qty + ' to ' + dmg }); }
    const upd = { damaged_qty: dmg, qc_by: who(ctx), qc_at: nowOf(ctx), findings: ((x.findings ? x.findings + '\n' : '') + (findings ? 'QC: ' + findings.slice(0, 500) : 'QC: no findings')) };
    D.update('rentals', x.id, upd);
    const item = itemOf(x.item_id), replace = round2(x.missing_qty + (b.replace ? dmg : 0)); let pr = null;
    if (replace > 0) { pr = { id: D.nextNo('purchase_request', 'PR-', 5), item_id: x.item_id, qty: replace, case_id: x.case_id, reason: 'Replacement after rental ' + x.id + ' (' + (x.missing_qty ? x.missing_qty + ' missing' : '') + (x.missing_qty && b.replace && dmg ? ', ' : '') + (b.replace && dmg ? dmg + ' damaged' : '') + ')', status: 'Open', created_by: who(ctx), created_at: nowOf(ctx), req_id: null }; D.insert('purchase_requests', pr); }
    if (dmg || x.missing_qty) notify({ role: 'Sales Officer', title: 'Rental damage or loss to follow up', body: 'Case ' + x.case_id + ': ' + item.name + (dmg ? ', ' + dmg + ' damaged' : '') + (x.missing_qty ? ', ' + x.missing_qty + ' missing' : '') + '. Check any charge under the rental terms.', link: 'case:' + x.case_id, dedupe: 'store-rdmg|' + x.id });
    audit(ctx, x.id, 'Rental return signed off by QC', { damaged_qty: x.damaged_qty }, Object.assign({}, upd, { purchase_request: pr && pr.id })); changed(x.case_id);
    return rentalOut(D.one('SELECT * FROM rentals WHERE id=?', x.id), nowOf(ctx));
  });
}
function rentalClose(ctx, x, b) {
  if (x.status === 'Closed') throw new AppError(409, 'INVALID_STATUS', 'Already closed.');
  if (x.status === 'Out') throw new AppError(409, 'NOT_RETURNED', 'Record the return first.');
  if (!x.qc_at) throw new AppError(409, 'QC_REQUIRED', 'QC must sign off the return before the rental is closed.');
  return D.tx(() => {
    D.update('rentals', x.id, { status: 'Closed', closed_at: nowOf(ctx), closed_by: who(ctx), charge_note: b && b.charge_note ? String(b.charge_note).slice(0, 300) : x.charge_note });
    if (x.req_id) D.update('requirements', x.req_id, { status: 'Returned', returned_qty: x.qty_back, updated_at: nowOf(ctx) });
    audit(ctx, x.id, 'Rental closed', { status: x.status }, { status: 'Closed' }); changed(x.case_id);
    return rentalOut(D.one('SELECT * FROM rentals WHERE id=?', x.id), nowOf(ctx));
  });
}

/* ---------- routes ---------- */
function routes(r, deps) {
  const { P } = deps;
  const read = ctx => ctx.need(P.STORE_R, 'see the store');
  const W = (ctx, what) => ctx.write(P.STORE, what);
  const day = q => { const d = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : ymd(Date.now()); return { d, from: at(d), to: at(d) + DAY }; };
  const inScopeCase = (ctx, id) => { const c = caseBrief(id); return !c || ctx.inScope(c.branch_id, c.entity_id); };

  r('GET', '/api/store/meta', ctx => { read(ctx); return { items: D.all('SELECT * FROM store_items ORDER BY kind, name'), locations: D.all('SELECT * FROM store_locations WHERE active=1 ORDER BY (id=\'MAIN\') DESC, name'), kinds: KINDS, moveKinds: MOVE_KINDS, reqStatus: REQ_STATUS, prStatus: PR_STATUS }; });
  r('GET', '/api/store/stock', (ctx, q) => { read(ctx); return stockList({ kind: KINDS.includes(q.kind) ? q.kind : '', all: q.all === '1' }); });
  r('GET', '/api/store/items/:id', (ctx, q, b, req, p) => {
    read(ctx); const i = itemOf(p.id), s = stockList({ kind: i.kind, all: true }).items.find(x => x.id === i.id);
    return Object.assign(s, { units: i.kind === 'coffin' ? D.all('SELECT * FROM coffin_units WHERE item_id=? ORDER BY status, serial', i.id) : [], moves: D.all('SELECT * FROM stock_moves WHERE item_id=? ORDER BY at DESC, id DESC LIMIT 100', i.id),
      requirements: D.all("SELECT * FROM requirements WHERE item_id=? AND status IN ('Reserved','Short','Picked') ORDER BY needed_at IS NULL, needed_at", i.id).filter(x => inScopeCase(ctx, x.case_id)).map(reqOut) });
  });
  r('PATCH', '/api/store/items/:id', (ctx, q, b, req, p) => {
    W(ctx, 'change store items'); const i = itemOf(p.id), upd = {};
    if (b.cost !== undefined) upd.cost = b.cost === '' || b.cost === null ? null : num(b.cost, 'Cost', { min: 0 });
    if (b.reorder_level !== undefined) upd.reorder_level = num(b.reorder_level, 'Reorder level', { min: 0 });
    if (b.active !== undefined) upd.active = b.active ? 1 : 0;
    if (b.name !== undefined) upd.name = str(b.name, 'Name').slice(0, 120);
    return D.tx(() => { D.update('store_items', i.id, upd); audit(ctx, i.id, 'Store item changed', i, upd, b.reason || null); return itemOf(i.id); });
  });
  r('GET', '/api/store/moves', (ctx, q) => { read(ctx); return D.all("SELECT m.*, i.name item FROM stock_moves m JOIN store_items i ON i.id=m.item_id WHERE (?='' OR m.item_id=?) AND (?='' OR m.case_id=?) AND (?='' OR m.kind=?) ORDER BY m.at DESC, m.id DESC LIMIT ?", q.item || '', q.item || '', q.case || '', q.case || '', q.kind || '', q.kind || '', Math.min(Number(q.limit) || 200, 1000)).filter(m => !m.case_id || inScopeCase(ctx, m.case_id)); });
  r('GET', '/api/store/coffins', (ctx, q) => { read(ctx); return D.all("SELECT u.*, i.name item FROM coffin_units u JOIN store_items i ON i.id=u.item_id WHERE (?='' OR u.item_id=?) AND (?='' OR u.status=?) AND (?='' OR u.location_id=?) ORDER BY u.item_id, u.serial", q.item || '', q.item || '', q.status || '', q.status || '', q.location || '', q.location || ''); });
  r('POST', '/api/store/receipts', (ctx, q, b) => { W(ctx, 'receive stock'); return receipt(ctx, b); });
  r('POST', '/api/store/adjustments', (ctx, q, b) => { W(ctx, 'adjust or write off stock'); return adjust(ctx, b); });
  r('POST', '/api/store/counts', (ctx, q, b) => { W(ctx, 'post stock counts'); return count(ctx, b); });
  r('POST', '/api/store/transfers', (ctx, q, b) => { W(ctx, 'move stock between stores'); return transfer(ctx, b); });
  r('POST', '/api/store/coffins/:serial/status', (ctx, q, b, req, p) => { W(ctx, 'mark coffins damaged'); return coffinStatus(ctx, p.serial, b); });
  r('POST', '/api/store/held/resolve', (ctx, q, b) => { W(ctx, 'resolve damaged stock'); return resolveHeld(ctx, b); });

  r('GET', '/api/store/requirements', (ctx, q) => {
    read(ctx); let rows;
    if (q.date) { const { from, to } = day(q); rows = D.all('SELECT * FROM requirements WHERE needed_at>=? AND needed_at<? ORDER BY needed_at', from, to); }
    else rows = D.all("SELECT * FROM requirements WHERE (?='' OR case_id=?) AND (?='' OR status=?) ORDER BY needed_at IS NULL, needed_at, created_at LIMIT 1000", q.case || '', q.case || '', q.status || '', q.status || '');
    return rows.filter(x => inScopeCase(ctx, x.case_id)).map(reqOut);
  });
  /* picking list for a day: what to pick, for which case, from which store, by when; items with no time yet are listed first (pick now) */
  r('GET', '/api/store/picking', (ctx, q) => {
    read(ctx); const { d, from, to } = day(q);
    const rows = D.all("SELECT * FROM requirements WHERE status IN ('Reserved','Short','Picked') AND (needed_at IS NULL OR (needed_at>=? AND needed_at<?) OR (needed_at<? AND ?=1)) ORDER BY needed_at IS NOT NULL, needed_at, case_id", from, to, from, d === ymd(Date.now()) ? 1 : 0).filter(x => inScopeCase(ctx, x.case_id)).map(reqOut);
    const cases = {}; rows.forEach(x => { const c = cases[x.case_id] = cases[x.case_id] || Object.assign({ lines: [] }, (() => { const cb = caseBrief(x.case_id) || { id: x.case_id }; return { id: cb.id, service_type: cb.service_type, funeral_at: cb.funeral_at, status: cb.status }; })()); c.lines.push(x); });
    return { date: d, cases: Object.values(cases).sort((a, b) => Math.min(...a.lines.map(l => l.needed_at || 0)) - Math.min(...b.lines.map(l => l.needed_at || 0))), lines: rows.length };
  });
  r('GET', '/api/store/cases', ctx => {
    read(ctx);
    return D.all("SELECT case_id, COUNT(*) n, SUM(status='Short') short, SUM(status='Reserved') reserved, SUM(status='Picked') picked, SUM(status IN ('Issued','Returned')) issued, MIN(needed_at) first_needed, MAX(ack_at IS NULL AND status IN ('Reserved','Short','Picked')) unack FROM requirements WHERE status<>'Cancelled' GROUP BY case_id ORDER BY first_needed IS NULL, first_needed")
      .filter(x => inScopeCase(ctx, x.case_id)).map(x => Object.assign(x, { case: caseBrief(x.case_id), rentals_open: D.one("SELECT COUNT(*) n FROM rentals WHERE case_id=? AND status<>'Closed'", x.case_id).n }));
  });
  r('GET', '/api/store/cases/:caseId', (ctx, q, b, req, p) => {
    if (!ctx.can(P.STORE_R)) ctx.need(P.CASE_R, 'see the case'); const c = caseOf(p.caseId); ctx.scope(c.branch_id, c.entity_id);
    return Object.assign(caseView(ctx, c.id, ctx.can(P.STORE_R) || ctx.can(P.COST_R)), { case: { id: c.id, service_type: c.service_type, status: c.status, funeral_at: c.funeral_at } });
  });
  r('POST', '/api/store/cases/:caseId/ack', (ctx, q, b, req, p) => {
    W(ctx, 'acknowledge store requirements'); const c = caseOf(p.caseId); ctx.scope(c.branch_id, c.entity_id);
    return D.tx(() => { const n = D.run("UPDATE requirements SET ack_by=?, ack_at=? WHERE case_id=? AND status IN ('Reserved','Short','Picked') AND ack_at IS NULL", who(ctx), nowOf(ctx), c.id).changes; audit(ctx, c.id, 'Store requirements acknowledged', null, { lines: n }); changed(c.id); return { ok: true, acknowledged: n }; });
  });
  r('POST', '/api/store/cases/:caseId/consume', (ctx, q, b, req, p) => { W(ctx, 'post consumption to cases'); return consume(ctx, p.caseId, b); });
  r('POST', '/api/store/requirements', (ctx, q, b) => { W(ctx, 'add store requirements'); return addReq(ctx, b); });
  r('POST', '/api/store/requirements/:id/pick', (ctx, q, b, req, p) => { W(ctx, 'pick store items'); return pick(ctx, loadReq(ctx, p.id), b); });
  r('POST', '/api/store/requirements/:id/issue', (ctx, q, b, req, p) => { W(ctx, 'issue store items'); return issue(ctx, loadReq(ctx, p.id), b); });
  r('POST', '/api/store/requirements/:id/return', (ctx, q, b, req, p) => { W(ctx, 'return items to the store'); return returnReq(ctx, loadReq(ctx, p.id), b); });
  r('POST', '/api/store/requirements/:id/cancel', (ctx, q, b, req, p) => {
    W(ctx, 'cancel store requirements'); const x = loadReq(ctx, p.id), reason = needReason(b, 'cancel a requirement');
    return D.tx(() => { cancelReq(ctx, x, reason); audit(ctx, x.id, 'Store requirement cancelled', { status: x.status }, { status: 'Cancelled' }, reason); changed(x.case_id); return reqOut(D.one('SELECT * FROM requirements WHERE id=?', x.id)); });
  });

  r('GET', '/api/store/rentals', (ctx, q) => {
    read(ctx); const now = Date.now(), d0 = at(ymd(now)), v = q.view || 'out';
    const where = { out: "status='Out'", due: "status='Out' AND expected_return < " + (d0 + DAY), qc: "status='Returned' AND qc_at IS NULL", signed: "status='Returned' AND qc_at IS NOT NULL", closed: "status='Closed'", all: '1=1' }[v] || "status='Out'";
    return D.all('SELECT * FROM rentals WHERE ' + where + (q.case ? ' AND case_id=?' : '') + ' ORDER BY ' + (v === 'closed' ? 'closed_at DESC' : 'expected_return, issued_at') + ' LIMIT 500', ...(q.case ? [q.case] : [])).filter(x => inScopeCase(ctx, x.case_id)).map(x => rentalOut(x, now));
  });
  r('POST', '/api/store/rentals', (ctx, q, b) => {
    W(ctx, 'issue rental equipment'); const c = caseOf(str(b.case_id, 'Case')); ctx.scope(c.branch_id, c.entity_id);
    const item = itemOf(str(b.item_id, 'Item')), loc = locOf(b.location_id || 'MAIN'), qty = posQty(b.qty, 'Quantity');
    return D.tx(() => {
      const a = availAt(item.id, loc.id); if (qty > a) throw new AppError(409, 'STOCK_COMMITTED', 'Only ' + a + ' available at ' + loc.name + '.');
      if (item.kind !== 'rental') throw new AppError(400, 'INVALID', item.name + ' is not a rental item.');
      const x = issueRental(ctx, { case_id: c.id, item_id: item.id, qty, location_id: loc.id, condition_out: b.condition_out, expected_return: b.expected_return, custodian: b.custodian ? String(b.custodian).slice(0, 80) : null });
      onHand(ctx, item.id, loc.id, -qty, 'issue', { move: { case_id: c.id, ref: x.id, reason: 'Rental issued' + (x.custodian ? ' to ' + x.custodian : '') } });
      audit(ctx, x.id, 'Rental issued', null, x); changed(c.id);
      return rentalOut(x);
    });
  });
  r('POST', '/api/store/rentals/:id/return', (ctx, q, b, req, p) => { W(ctx, 'record rental returns'); return rentalReturn(ctx, loadRental(ctx, p.id), b); });
  r('POST', '/api/store/rentals/:id/qc', (ctx, q, b, req, p) => { ctx.write(P.MORGUE_W, 'sign off rental returns (QC)'); return rentalQc(ctx, loadRental(ctx, p.id), b); });
  r('POST', '/api/store/rentals/:id/close', (ctx, q, b, req, p) => { W(ctx, 'close rentals'); return rentalClose(ctx, loadRental(ctx, p.id), b); });
  r('POST', '/api/store/rentals/:id/charge-note', (ctx, q, b, req, p) => {
    if (ctx.can(P.BILL) && !ctx.can(P.STORE)) ctx.write(P.BILL, 'note rental charges'); else W(ctx, 'note rental charges');
    const x = loadRental(ctx, p.id), note = str(b.charge_note, 'Charge note').slice(0, 300);
    return D.tx(() => { D.update('rentals', x.id, { charge_note: note }); audit(ctx, x.id, 'Rental charge note', { charge_note: x.charge_note }, { charge_note: note }); return rentalOut(D.one('SELECT * FROM rentals WHERE id=?', x.id)); });
  });

  r('GET', '/api/store/purchases', (ctx, q) => { read(ctx); return D.all("SELECT pr.*, i.name item, i.unit FROM purchase_requests pr JOIN store_items i ON i.id=pr.item_id WHERE (?='' OR pr.status=?) ORDER BY CASE pr.status WHEN 'Open' THEN 1 WHEN 'Ordered' THEN 2 ELSE 3 END, pr.created_at DESC LIMIT 500", q.status || '', q.status || '').filter(x => !x.case_id || inScopeCase(ctx, x.case_id)); });
  r('POST', '/api/store/purchases', (ctx, q, b) => {
    W(ctx, 'raise purchase requests'); const item = itemOf(str(b.item_id, 'Item')), qty = posQty(b.qty, 'Quantity'), reason = needReason(b, 'raise a purchase request');
    if (b.case_id) { const c = caseOf(b.case_id); ctx.scope(c.branch_id, c.entity_id); }
    return D.tx(() => { const pr = { id: D.nextNo('purchase_request', 'PR-', 5), item_id: item.id, qty, case_id: b.case_id || null, reason, status: 'Open', created_by: who(ctx), created_at: nowOf(ctx), req_id: null, expected_at: /^\d{4}-\d{2}-\d{2}$/.test(b.expected_at || '') ? b.expected_at : null, supplier: b.supplier ? String(b.supplier).slice(0, 120) : null }; D.insert('purchase_requests', pr); audit(ctx, pr.id, 'Purchase request raised', null, pr, reason); changed(); return pr; });
  });
  r('POST', '/api/store/purchases/:id/status', (ctx, q, b, req, p) => {
    W(ctx, 'update purchase requests'); const pr = D.one('SELECT * FROM purchase_requests WHERE id=?', p.id); if (!pr) throw new AppError(404, 'NOT_FOUND', 'Purchase request not found');
    const to = b.status; if (!PR_STATUS.includes(to)) throw new AppError(400, 'INVALID', 'Status: ' + PR_STATUS.join(', '));
    const flow = { Open: ['Ordered', 'Received', 'Cancelled'], Ordered: ['Received', 'Cancelled', 'Ordered'], Received: [], Cancelled: [] };
    if (!flow[pr.status].includes(to)) throw new AppError(409, 'INVALID_STATUS', 'A purchase request that is ' + pr.status.toLowerCase() + ' cannot become ' + to.toLowerCase() + '.');
    if (to === 'Cancelled') needReason({ reason: b.note || b.reason }, 'cancel a purchase request');
    return D.tx(() => {
      const upd = { status: to, updated_by: who(ctx), updated_at: nowOf(ctx) };
      if (b.expected_at !== undefined) upd.expected_at = /^\d{4}-\d{2}-\d{2}$/.test(b.expected_at || '') ? b.expected_at : null;
      if (b.supplier !== undefined) upd.supplier = b.supplier ? String(b.supplier).slice(0, 120) : null;
      if (b.note || b.reason) upd.note = String(b.note || b.reason).slice(0, 300);
      D.update('purchase_requests', pr.id, upd); audit(ctx, pr.id, 'Purchase request ' + to.toLowerCase(), { status: pr.status }, upd, upd.note || null);
      if (pr.case_id && upd.expected_at && pr.req_id) notify({ role: 'Funeral Coordinator', title: 'Expected stock date', body: 'Case ' + pr.case_id + ': ' + itemOf(pr.item_id).name + ' expected on ' + upd.expected_at + '.', link: 'case:' + pr.case_id, dedupe: 'store-eta|' + pr.id + '|' + upd.expected_at });
      changed(pr.case_id); return D.one('SELECT * FROM purchase_requests WHERE id=?', pr.id);
    });
  });
}

/* ---------- synthetic demo stock (fresh non-production database only) ---------- */
function seedDemo(DB, now) {
  if (DB.one('SELECT 1 x FROM stock_moves LIMIT 1')) return;
  const ctx = { user: { id: 'system', username: 'system (synthetic)', role: 'system' }, now: now - 20 * DAY };
  const common = ['CF-LOC-PINE', 'CF-LOC-TEAK', 'CF-SA-PLAT', 'CF-SA-COMBE', 'CF-SA-PINE', 'CF-SA-TEAK'];
  CAT.STORE_ITEMS.filter(i => i.kind === 'coffin').forEach(i => {
    const n = common.includes(i.id) ? 4 : 2;
    for (let k = 0; k < n; k++) {
      const s = DB.nextNo('coffin_serial', 'CF-', 4), loc = k === n - 1 && common.includes(i.id) ? 'MORTUARY' : 'MAIN';
      DB.insert('coffin_units', { serial: s, item_id: i.id, location_id: loc, status: 'In stock', case_id: null, received_at: ctx.now, req_id: null, note: 'Demo stock (synthetic)' });
      onHand(ctx, i.id, loc, 1, 'receipt', { move: { ref: 'GRN-DEMO', serial: s, reason: 'Opening demo stock (synthetic)' } });
    }
    DB.run('UPDATE store_items SET reorder_level=? WHERE id=?', common.includes(i.id) ? 2 : 1, i.id);
  });
  const Q = { 'URN-CER': 6, 'URN-WOOD-S': 4, 'URN-WOOD-L': 4, 'URN-MANGO-S': 3, 'URN-MANGO-L': 3, 'URN-PLA': 5, 'BAG-S': 20, 'BAG-L': 30, FLEXO: 15, 'EMB-KIT': 25, CROSS: 40, 'FRAME-A4': 30, CONDOL: 25, CANDLES: 20,
    CHAIR: 200, 'CHAIR-COV': 100, 'MARQ-3X3': 10, CANOPY: 4, TENT: 6, LOWER: 3, JUPON: 20, BIN: 15, CANAPE: 6, PALANQUIN: 3, 'FLOWER-STAND': 20 };
  const R = { 'BAG-S': 5, 'BAG-L': 8, FLEXO: 5, 'EMB-KIT': 8, CROSS: 10, 'FRAME-A4': 8, CONDOL: 8, CANDLES: 6, CHAIR: 60, 'CHAIR-COV': 30, 'MARQ-3X3': 3 };
  Object.entries(Q).forEach(([id, q]) => {
    if (!DB.one('SELECT id FROM store_items WHERE id=?', id)) return;
    const mort = ['BAG-S', 'BAG-L', 'FLEXO', 'EMB-KIT'].includes(id) ? Math.round(q / 3) : 0;
    onHand(ctx, id, 'MAIN', q - mort, 'receipt', { move: { ref: 'GRN-DEMO', reason: 'Opening demo stock (synthetic)' } });
    if (mort) onHand(ctx, id, 'MORTUARY', mort, 'receipt', { move: { ref: 'GRN-DEMO', reason: 'Opening demo stock (synthetic)' } });
    DB.run('UPDATE store_items SET reorder_level=? WHERE id=?', R[id] || 1, id);
  });
  // a chair and a marquee held after earlier funerals (damaged, awaiting repair)
  DB.run("UPDATE stock SET held=4 WHERE item_id='CHAIR' AND location_id='MAIN'"); DB.run("UPDATE stock SET held=1 WHERE item_id='MARQ-3X3' AND location_id='MAIN'");
  // requirements a fiche completed earlier in the demo seeding could not reserve (stock was not there yet)
  // (the demo fiches are completed before this stock exists): reserve now, and drop the demo-only shortage requests and alerts
  const short = DB.all("SELECT DISTINCT item_id FROM requirements WHERE status='Short'").map(x => x.item_id);
  if (short.length) {
    const fill = Object.assign({}, ctx, { now });
    short.forEach(id => fillShortages(fill, id));
    DB.run("DELETE FROM purchase_requests WHERE status='Cancelled' AND note='Covered from stock'");
    DB.run("DELETE FROM notifications WHERE title LIKE 'Store shortage:%' OR title IN ('Shortage covered', 'Shortage partly covered')");
    if (!DB.one('SELECT 1 x FROM purchase_requests LIMIT 1')) DB.run("DELETE FROM counters WHERE k='purchase_request'");
    DB.all("SELECT id, link FROM notifications WHERE title='New store requirements'").forEach(n => { const id = String(n.link).replace(/^case:/, ''); DB.run('UPDATE notifications SET body=? WHERE id=?', 'Case ' + id + ': ' + DB.one("SELECT COUNT(*) n FROM requirements WHERE case_id=? AND status<>'Cancelled'", id).n + ' item(s) to reserve and pick.', n.id); });
  }
}

module.exports = { schema, ensure, routes, seedDemo, syncCase, stockList, caseView, KINDS, MOVE_KINDS, REQ_STATUS };
