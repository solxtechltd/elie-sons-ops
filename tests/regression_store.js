#!/usr/bin/env node
'use strict';
/* Store & Rentals — receipts and stock, reservation when a fiche technique is completed (coffin by serial), shortage → purchase
   request and alerts, revised fiche (release and add), picking and issue with the collecting driver, consumption, rental issue,
   return with damage held from stock, QC before closing, adjustments with a reason, transfers and counts, permissions.
   Runs the server on a fresh sample database. Usage: node --no-warnings tests/regression_store.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-store-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3, DAY = 864e5;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
let BASE;
const results = [];
function client(token) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get('content-type') || ''; const j = ct.includes('json') ? await r.json() : { text: await r.text() };
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.code = j.code; throw e; }
    return j;
  };
}
const anon = client(null), erp = {};
async function E(user) { if (!erp[user]) erp[user] = client((await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'erp' })).token); return erp[user]; }
const code = p => p.then(() => 'ok', e => e.code || e.message);
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
const DB = () => require('../server/db');
const bus = () => require('../server/modules/bus');
const SYS = { user: { id: 'U-test', username: 'test', role: 'Sales Officer' } };
const W1 = Date.now() + 2 * DAY; // the wake, the day after tomorrow at local 14:00
const wake = ymd(W1) + 'T14:00', fin = ymd(W1 + DAY) + 'T10:00';
const base = () => ({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'Store test (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mr Store (synthetic)', tel1: '5782 3844', relationship: 'Child' });
async function newCase() { const pf = await E('platform'); return (await pf('POST', '/api/intake', base())).id; }
/* simulate the fiche module: write the fiche and its lines, then complete it (event inside a transaction, as the fiche module does) */
function fiche(caseId, rev, lines, schedule) {
  const D = DB(); const cols = D.all('PRAGMA table_info(fiche_lines)').map(c => c.name);
  if (!cols.length) { D.db.exec("CREATE TABLE IF NOT EXISTS fiches(case_id TEXT PRIMARY KEY, status TEXT, rev INTEGER, data TEXT); CREATE TABLE IF NOT EXISTS fiche_lines(id TEXT PRIMARY KEY, case_id TEXT NOT NULL, item_id TEXT, label TEXT, qty REAL)"); }
  D.tx(() => {
    D.run('DELETE FROM fiche_lines WHERE case_id=?', caseId);
    if (D.one('SELECT 1 x FROM fiches WHERE case_id=?', caseId)) D.run("UPDATE fiches SET rev=?, status='Completed', data=? WHERE case_id=?", rev, JSON.stringify({ schedule }), caseId);
    else D.insert('fiches', { case_id: caseId, status: 'Completed', rev, data: JSON.stringify({ schedule }) });
    lines.forEach(([item, qty], i) => D.insert('fiche_lines', { id: 'FLT-' + caseId + '-' + rev + '-' + i, case_id: caseId, item_id: item, label: item + ' (synthetic)', qty }));
    bus().emit('fiche.completed', { caseId, rev }, Object.assign({ now: Date.now() }, SYS));
  });
}
const reqs = caseId => DB().all("SELECT * FROM requirements WHERE case_id=? ORDER BY item_id, status", caseId);
const avail = async (item, loc) => { const s = await (await E('store'))('GET', '/api/store/stock'); const i = s.items.find(x => x.id === item); return loc ? i.per.find(p => p.location_id === loc) : i; };
const ctx = {};

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;

  await test('ST-01', 'Receipts: coffins by serial (given or numbered), quantities; refusals for duplicates, wrong count and zero', async () => {
    const st = await E('store'), log = [], b0 = await avail('CF-SA-PLAT', 'MAIN'), g0 = await avail('BAG-L', 'MAIN');
    const r1 = await st('POST', '/api/store/receipts', { item_id: 'CF-SA-PLAT', location_id: 'MAIN', qty: 2, serials: 'sa-901, sa-902', ref: 'DN-TEST-1' });
    const r2 = await st('POST', '/api/store/receipts', { item_id: 'CF-SA-PLAT', qty: 1 });
    await st('POST', '/api/store/receipts', { item_id: 'BAG-L', location_id: 'MAIN', qty: 12, supplier: 'Supplier (synthetic)' });
    const b1 = await avail('CF-SA-PLAT', 'MAIN'), g1 = await avail('BAG-L', 'MAIN');
    log.push('serials ' + r1.serials.join(',') + ' auto ' + /^CF-\d{4}$/.test(r2.serials[0]), 'coffins +' + (b1.on_hand - b0.on_hand) + ' avail +' + (b1.available - b0.available), 'bags +' + (g1.on_hand - g0.on_hand));
    log.push('units ' + DB().all("SELECT status FROM coffin_units WHERE serial IN ('SA-901','SA-902')").map(u => u.status).join(','));
    log.push('dup ' + await code(st('POST', '/api/store/receipts', { item_id: 'CF-SA-PLAT', qty: 1, serials: 'SA-901' })));
    log.push('count ' + await code(st('POST', '/api/store/receipts', { item_id: 'CF-SA-PLAT', qty: 2, serials: 'SA-903' })));
    log.push('zero ' + await code(st('POST', '/api/store/receipts', { item_id: 'BAG-L', qty: 0 })));
    log.push('moves ' + DB().all("SELECT kind FROM stock_moves WHERE ref='DN-TEST-1'").map(m => m.kind).join(','));
    const want = 'serials SA-901,SA-902 auto true|coffins +3 avail +3|bags +12|units In stock,In stock|dup DUPLICATE|count SERIALS|zero INVALID|moves receipt,receipt';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-02', 'Fiche completed → requirements per store item, stock reserved (coffin by serial), wanted times from the planner, store alerted', async () => {
    const log = [], id = ctx.A = await newCase(), c0 = await avail('CHAIR', 'MAIN'), t0 = Date.now() - 1000;
    fiche(id, 1, [['c_sa_plat', 1], ['chairs', 20], ['emb_art', 1], ['emb_cav', 1], ['marquee', 2], ['hearse', 1], ['burial', 1]], { wake_at: wake, wake_place: 'Chapel Lys (synthetic)', final_at: fin, cemetery_place: 'Cemetery (synthetic)' });
    const rs = reqs(id); log.push(rs.map(r => r.item_id + ' ' + r.qty + ' ' + r.status).join(', '));
    const cf = rs.find(r => r.item_id === 'CF-SA-PLAT'), u = DB().one('SELECT * FROM coffin_units WHERE serial=?', cf.serial); ctx.serialA = cf.serial;
    log.push('coffin unit ' + u.status + ' for case ' + (u.case_id === id));
    const chair = rs.find(r => r.item_id === 'CHAIR'), mq = rs.find(r => r.item_id === 'MARQ-3X3'), kit = rs.find(r => r.item_id === 'EMB-KIT');
    log.push('chairs at ' + iso(chair.needed_at) + ' ' + chair.place, 'marquee at ' + iso(mq.needed_at) + ' ' + mq.place, 'kit at ' + kit.needed_at);
    const c1 = await avail('CHAIR', 'MAIN'); log.push('chairs reserved +' + (c1.reserved - c0.reserved) + ' available ' + (c1.available - c0.available));
    const n = DB().all("SELECT title, body FROM notifications WHERE link=? AND created>=? AND role='Store Manager'", 'case:' + id, t0);
    log.push('store alert ' + n.map(x => x.title).filter(t => /store/i.test(t)).join(',') + ' no name ' + n.every(x => !/Store test|Mr Store/.test(x.body)));
    const cv = await (await E('store'))('GET', '/api/store/cases/' + id); log.push('case view ' + cv.requirements.length + ' ready ' + cv.summary.ready + ' ack ' + cv.summary.acknowledged);
    const want = 'CF-SA-PLAT 1 Reserved, CHAIR 20 Reserved, EMB-KIT 2 Reserved, MARQ-3X3 2 Reserved|coffin unit Reserved for case true|chairs at ' + wake + ' Chapel Lys (synthetic)|marquee at ' + fin + ' Cemetery (synthetic)|kit at null|chairs reserved +20 available -20|store alert New store requirements no name true|case view 4 ready false ack false';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-03', 'Shortage → requirement Short, purchase request, Store/Sales/coordinator alerted; a receipt covers it and cancels the open request', async () => {
    const log = [], id = ctx.B = await newCase(), a = (await avail('CANOPY')).available, t0 = Date.now() - 1000;
    fiche(id, 1, [['canopy', a + 2]], { final_at: fin });
    const r = reqs(id)[0]; log.push(r.item_id + ' ' + r.status + ' short ' + r.short_qty + ' of ' + r.qty);
    const pr = DB().one('SELECT * FROM purchase_requests WHERE req_id=?', r.id); log.push('PR ' + pr.status + ' qty ' + pr.qty + ' case ' + (pr.case_id === id));
    const roles = DB().all("SELECT DISTINCT role FROM notifications WHERE link=? AND created>=? AND title LIKE 'Store shortage%' ORDER BY role", 'case:' + id, t0).map(x => x.role); log.push('alerted ' + roles.join(','));
    log.push('pick short ' + await code((await E('store'))('POST', '/api/store/requirements/' + r.id + '/pick', {})));
    const prs = await (await E('store'))('GET', '/api/store/purchases?status=Open'); log.push('listed ' + prs.some(x => x.id === pr.id));
    await (await E('store'))('POST', '/api/store/receipts', { item_id: 'CANOPY', qty: 2, ref: 'DN-TEST-2' });
    const r2 = DB().one('SELECT * FROM requirements WHERE id=?', r.id), pr2 = DB().one('SELECT * FROM purchase_requests WHERE id=?', pr.id);
    log.push('after receipt ' + r2.status + ' short ' + r2.short_qty + ', PR ' + pr2.status + ' (' + pr2.note + ')');
    const want = 'CANOPY Short short 2 of ' + (a + 2) + '|PR Open qty 2 case true|alerted Funeral Coordinator,Sales Officer,Store Manager|pick short SHORT|listed true|after receipt Reserved short 0, PR Cancelled (Covered from stock)';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-04', 'A coffin reserved by serial is not available to another case: the second case is short; the unit cannot be written off or picked by the other case', async () => {
    const st = await E('store'), log = [];
    const units = DB().all("SELECT serial FROM coffin_units WHERE item_id='CF-SA-TEAK-PL' AND status='In stock' AND location_id='MAIN'").map(u => u.serial);
    if (units.length) await st('POST', '/api/store/adjustments', { item_id: 'CF-SA-TEAK-PL', location_id: 'MAIN', kind: 'write-off', qty: units.length, serials: units, reason: 'Test reset (synthetic)' });
    DB().all("SELECT serial, location_id FROM coffin_units WHERE item_id='CF-SA-TEAK-PL' AND status='In stock'").forEach(u => log.push('left ' + u.serial));
    await st('POST', '/api/store/receipts', { item_id: 'CF-SA-TEAK-PL', qty: 1, serials: 'TK-0001' });
    const A = await newCase(), B = await newCase();
    fiche(A, 1, [['c_sa_teak_pl', 1]], { wake_at: wake }); fiche(B, 1, [['c_sa_teak_pl', 1]], { wake_at: wake });
    const ra = reqs(A)[0], rb = reqs(B)[0]; ctx.B2 = B; ctx.rb = rb.id;
    log.push('A ' + ra.status + ' ' + ra.serial, 'B ' + rb.status + ' serial ' + rb.serial + ' PR ' + !!DB().one("SELECT 1 x FROM purchase_requests WHERE req_id=? AND status='Open'", rb.id));
    log.push('unit for A ' + (DB().one("SELECT case_id FROM coffin_units WHERE serial='TK-0001'").case_id === A));
    log.push('write off reserved ' + await code(st('POST', '/api/store/adjustments', { item_id: 'CF-SA-TEAK-PL', kind: 'write-off', qty: 1, serials: 'TK-0001', reason: 'Test (synthetic)' })));
    log.push('B picks it ' + await code(st('POST', '/api/store/requirements/' + rb.id + '/pick', { serial: 'TK-0001' })));
    // damaged unit on case A: it is taken off A, A becomes short (no other unit)
    await st('POST', '/api/store/receipts', { item_id: 'CF-SA-TEAK-PL', qty: 1, serials: 'TK-0002' });
    const rb2 = DB().one('SELECT status, serial FROM requirements WHERE id=?', rb.id); log.push('receipt covers B ' + rb2.status + ' ' + rb2.serial);
    log.push('damaged needs reason ' + await code(st('POST', '/api/store/coffins/TK-0001/status', { status: 'Damaged' })));
    await st('POST', '/api/store/coffins/TK-0001/status', { status: 'Damaged', reason: 'Scratched lid (synthetic)' });
    const ra2 = DB().one('SELECT status, serial, short_qty FROM requirements WHERE id=?', ra.id), s = await avail('CF-SA-TEAK-PL', 'MAIN');
    log.push('A after damage ' + ra2.status + ' short ' + ra2.short_qty, 'held ' + s.held + ' available ' + s.available);
    const want = 'A Reserved TK-0001|B Short serial null PR true|unit for A true|write off reserved STOCK_COMMITTED|B picks it SHORT|receipt covers B Reserved TK-0002|damaged needs reason REASON_REQUIRED|A after damage Short short 1|held 1 available 0';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-05', 'Revised fiche: removed items released, quantities changed, new items added, same coffin kept; store gets a revised picking list; repeat is idempotent', async () => {
    const log = [], id = ctx.A, m0 = await avail('MARQ-3X3', 'MAIN'), t0 = Date.now() - 1000;
    await (await E('store'))('POST', '/api/store/cases/' + id + '/ack', {});
    log.push('acked ' + DB().one('SELECT COUNT(*) n FROM requirements WHERE case_id=? AND ack_at IS NOT NULL', id).n);
    bus().emit('fiche.reopened', { caseId: id, rev: 1, reason: 'Family changes (synthetic)' }, SYS);
    log.push('reopen keeps ' + reqs(id).filter(r => r.status === 'Reserved').length);
    fiche(id, 2, [['c_sa_plat', 1], ['chairs', 35], ['emb_art', 1], ['emb_cav', 1], ['cross', 2], ['burial', 1]], { wake_at: wake, wake_place: 'Chapel Lys (synthetic)', final_at: fin });
    const rs = reqs(id); log.push(rs.map(r => r.item_id + ' ' + r.qty + ' ' + r.status + ' r' + r.rev).join(', '));
    log.push('same coffin ' + (rs.find(r => r.item_id === 'CF-SA-PLAT').serial === ctx.serialA));
    const m1 = await avail('MARQ-3X3', 'MAIN'); log.push('marquees released ' + (m0.reserved - m1.reserved));
    const n = DB().all("SELECT title, body FROM notifications WHERE link=? AND created>=? AND role='Store Manager' AND title='Revised picking list'", 'case:' + id, t0);
    log.push('revised ' + n.length + ' ' + /CHAIR|Chair: 20 → 35/.test(n[0] && n[0].body) + ' ' + /Marquee 3 × 3 m: released 2/.test(n[0] && n[0].body), 'ack reset ' + DB().one('SELECT COUNT(*) n FROM requirements WHERE case_id=? AND ack_at IS NOT NULL', id).n);
    fiche(id, 2, [['c_sa_plat', 1], ['chairs', 35], ['emb_art', 1], ['emb_cav', 1], ['cross', 2], ['burial', 1]], { wake_at: wake, wake_place: 'Chapel Lys (synthetic)', final_at: fin });
    log.push('repeat ' + DB().all("SELECT id FROM notifications WHERE link=? AND created>=? AND role='Store Manager' AND title='Revised picking list'", 'case:' + id, t0).length + ' rows ' + reqs(id).length);
    const want = 'acked 4|reopen keeps 4|CF-SA-PLAT 1 Reserved r2, CHAIR 35 Reserved r2, CROSS 2 Reserved r2, EMB-KIT 2 Reserved r2, MARQ-3X3 0 Cancelled r1|same coffin true|marquees released 2|revised 1 true true|ack reset 0|repeat 1 rows 5';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-06', 'Picking list for the day, pick then issue with the driver who collected; rental created at issue; consumption posted to the case', async () => {
    const st = await E('store'), log = [], id = ctx.A, emp = DB().one('SELECT id, name FROM employees WHERE active=1 ORDER BY id LIMIT 1');
    const pl = await st('GET', '/api/store/picking?date=' + ymd(W1)), mine = pl.cases.find(c => c.id === id);
    log.push('picking ' + mine.lines.map(l => l.item_id + '@' + (l.location_id || '-')).sort().join(','));
    const today = await st('GET', '/api/store/picking'); log.push('kit today (no time) ' + today.cases.some(c => c.id === id && c.lines.some(l => l.item_id === 'EMB-KIT')));
    const rs = reqs(id), chair = rs.find(r => r.item_id === 'CHAIR'), cf = rs.find(r => r.item_id === 'CF-SA-PLAT'), c0 = await avail('CHAIR', 'MAIN');
    log.push('issue before pick ' + await code(st('POST', '/api/store/requirements/' + chair.id + '/issue', { collected_by: emp.id, condition_out: 'Good' })));
    log.push('wrong qty ' + await code(st('POST', '/api/store/requirements/' + chair.id + '/pick', { qty: 30 })));
    await st('POST', '/api/store/requirements/' + chair.id + '/pick', { qty: 35 }); await st('POST', '/api/store/requirements/' + cf.id + '/pick', {});
    log.push('no driver ' + await code(st('POST', '/api/store/requirements/' + chair.id + '/issue', { condition_out: 'Good' })));
    log.push('no condition ' + await code(st('POST', '/api/store/requirements/' + chair.id + '/issue', { collected_by: emp.id })));
    const iss = await st('POST', '/api/store/requirements/' + chair.id + '/issue', { collected_by: emp.id, condition_out: 'Good, clean (synthetic)', destination: 'Chapel Lys (synthetic)' });
    await st('POST', '/api/store/requirements/' + cf.id + '/issue', { collected_by: emp.id });
    const rn = DB().one('SELECT * FROM rentals WHERE id=?', iss.rental_id); ctx.rental = rn.id;
    log.push('issued ' + iss.status + ' by ' + (iss.collected_name === emp.name) + ' rental ' + rn.status + ' ' + rn.qty_out + ' custodian ' + (rn.custodian === emp.name));
    const c1 = await avail('CHAIR', 'MAIN'); log.push('chairs on hand -' + (c0.on_hand - c1.on_hand) + ' reserved -' + (c0.reserved - c1.reserved) + ' available ' + (c1.available - c0.available));
    log.push('coffin unit ' + DB().one('SELECT status FROM coffin_units WHERE serial=?', ctx.serialA).status);
    await st('PATCH', '/api/store/items/BAG-L', { cost: 10, reason: 'Test cost (synthetic)' });
    const cv = await st('POST', '/api/store/cases/' + id + '/consume', { item_id: 'BAG-L', qty: 1, location_id: 'MORTUARY', note: 'Extra bag (synthetic)' });
    log.push('consume rental ' + await code(st('POST', '/api/store/cases/' + id + '/consume', { item_id: 'CHAIR', qty: 1 })));
    log.push('case moves ' + [...new Set(cv.moves.map(m => m.kind))].sort().join(','), 'cost ' + cv.cost.total + ' complete ' + cv.cost.complete);
    const want = 'picking CF-SA-PLAT@MAIN,CHAIR@MAIN,CROSS@MAIN,EMB-KIT@MAIN|kit today (no time) true|issue before pick NOT_PICKED|wrong qty PICK_QTY|no driver COLLECTED_BY|no condition CONDITION_REQUIRED|issued Issued by true rental Out 35 custodian true|chairs on hand -35 reserved -35 available 0|coffin unit Issued|consume rental INVALID|case moves consume,issue,release,reservation|cost 10 complete false';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-07', 'Rental return: damaged units held from available stock, missing recorded; QC sign-off (with findings) required before closing; replacement request', async () => {
    const st = await E('store'), qc = await E('qc'), log = [], x = ctx.rental, c0 = await avail('CHAIR', 'MAIN'), t0 = Date.now() - 1000;
    log.push('close while out ' + await code(st('POST', '/api/store/rentals/' + x + '/close', {})));
    log.push('too many ' + await code(st('POST', '/api/store/rentals/' + x + '/return', { qty_back: 36 })));
    const r = await st('POST', '/api/store/rentals/' + x + '/return', { qty_back: 33, damaged_qty: 2, note: 'Two chairs broken (synthetic)' });
    log.push('returned ' + r.status + ' back ' + r.qty_back + ' damaged ' + r.damaged_qty + ' missing ' + r.missing_qty);
    const c1 = await avail('CHAIR', 'MAIN'); log.push('on hand +' + (c1.on_hand - c0.on_hand) + ' held +' + (c1.held - c0.held) + ' available +' + (c1.available - c0.available));
    log.push('QC alerted ' + !!DB().one("SELECT 1 x FROM notifications WHERE role='QC Officer' AND title='Rental return to check' AND created>=?", t0));
    const due = await st('GET', '/api/store/rentals?view=qc'); log.push('awaiting QC listed ' + due.some(y => y.id === x));
    log.push('close before QC ' + await code(st('POST', '/api/store/rentals/' + x + '/close', {})));
    log.push('store signs QC ' + await code(st('POST', '/api/store/rentals/' + x + '/qc', { findings: 'ok' })));
    log.push('QC without findings ' + await code(qc('POST', '/api/store/rentals/' + x + '/qc', {})));
    const q = await qc('POST', '/api/store/rentals/' + x + '/qc', { damaged_qty: 3, findings: 'Three chairs with broken legs, two missing (synthetic)' });
    const c2 = await avail('CHAIR', 'MAIN'); log.push('QC by ' + q.qc_by + ' damaged ' + q.damaged_qty + ' held now +' + (c2.held - c0.held));
    const pr = DB().one("SELECT * FROM purchase_requests WHERE reason LIKE ?", '%' + x + '%'); log.push('replacement PR ' + (pr && pr.qty));
    log.push('sales alerted ' + !!DB().one("SELECT 1 x FROM notifications WHERE role='Sales Officer' AND title='Rental damage or loss to follow up' AND created>=?", t0));
    const cl = await st('POST', '/api/store/rentals/' + x + '/close', { charge_note: 'Sales to check the rental terms (synthetic)' });
    log.push('closed ' + cl.status + ' requirement ' + DB().one('SELECT status FROM requirements WHERE rental_id=?', x).status);
    await st('POST', '/api/store/held/resolve', { item_id: 'CHAIR', location_id: 'MAIN', qty: 1, outcome: 'Repaired', reason: 'Leg glued (synthetic)' });
    const c3 = await avail('CHAIR', 'MAIN'); log.push('repaired held ' + (c3.held - c2.held) + ' available ' + (c3.available - c2.available));
    const want = 'close while out NOT_RETURNED|too many INVALID|returned Returned back 33 damaged 2 missing 2|on hand +33 held +2 available +31|QC alerted true|awaiting QC listed true|close before QC QC_REQUIRED|store signs QC FORBIDDEN|QC without findings FINDINGS_REQUIRED|QC by qc damaged 3 held now +3|replacement PR 2|sales alerted true|closed Closed requirement Returned|repaired held -1 available 1';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-08', 'Adjustments and write-offs need a reason, are audited, never take reserved or held stock; transfers and stock counts', async () => {
    const st = await E('store'), log = [], g0 = await avail('BAG-L', 'MAIN');
    log.push('no reason ' + await code(st('POST', '/api/store/adjustments', { item_id: 'BAG-L', location_id: 'MAIN', qty: -1 })));
    const a = await st('POST', '/api/store/adjustments', { item_id: 'BAG-L', location_id: 'MAIN', qty: -2, reason: 'Torn bags found (synthetic)' });
    const au = DB().one("SELECT action, reason FROM audit_log WHERE entity='Store' AND ref=?", a.ref); log.push('audited ' + au.action + ' / ' + au.reason);
    log.push('too much ' + await code(st('POST', '/api/store/adjustments', { item_id: 'BAG-L', location_id: 'MAIN', qty: -(g0.available + 1), reason: 'Test (synthetic)' })));
    const c = await avail('CHAIR', 'MAIN');
    log.push('cut into held ' + await code(st('POST', '/api/store/adjustments', { item_id: 'CHAIR', location_id: 'MAIN', qty: -(c.available + 1), reason: 'Test (synthetic)' })));
    await st('POST', '/api/store/adjustments', { item_id: 'CHAIR', location_id: 'MAIN', kind: 'write-off', qty: 2, from_held: true, reason: 'Beyond repair (synthetic)' });
    const c1 = await avail('CHAIR', 'MAIN'); log.push('write-off from held: on hand -' + (c.on_hand - c1.on_hand) + ' held -' + (c.held - c1.held) + ' available ' + (c1.available - c.available));
    const m0 = await avail('BAG-L', 'MORTUARY');
    await st('POST', '/api/store/transfers', { item_id: 'BAG-L', from: 'MAIN', to: 'MORTUARY', qty: 3 });
    const m1 = await avail('BAG-L', 'MORTUARY'); log.push('transfer +' + (m1.on_hand - m0.on_hand));
    log.push('transfer too much ' + await code(st('POST', '/api/store/transfers', { item_id: 'BAG-L', from: 'MAIN', to: 'MORTUARY', qty: 9999 })));
    const g1 = await avail('BAG-L', 'MAIN');
    const cnt = await st('POST', '/api/store/counts', { location_id: 'MAIN', reason: 'Monthly count (synthetic)', lines: [{ item_id: 'BAG-L', counted: g1.on_hand - 1 }, { item_id: 'CROSS', counted: (await avail('CROSS', 'MAIN')).on_hand }] });
    log.push('count variances ' + cnt.report.map(x => x.item_id + ' ' + x.variance).join(', '));
    log.push('count no reason ' + await code(st('POST', '/api/store/counts', { location_id: 'MAIN', lines: [{ item_id: 'BAG-L', counted: 1 }] })));
    const want = 'no reason REASON_REQUIRED|audited Stock adjusted / Torn bags found (synthetic)|too much NEGATIVE_STOCK|cut into held STOCK_COMMITTED|write-off from held: on hand -2 held -2 available 0|transfer +3|transfer too much STOCK_COMMITTED|count variances BAG-L -1, CROSS 0|count no reason REASON_REQUIRED';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-09', 'Permissions: Sales and the coordinator read the store and the case view; they cannot write; read-only and fleet users refused', async () => {
    const log = [], sales = await E('sales'), co = await E('coordinator');
    log.push('sales stock ' + await code(sales('GET', '/api/store/stock')), 'sales case ' + await code(sales('GET', '/api/store/cases/' + ctx.A)), 'coordinator case ' + await code(co('GET', '/api/store/cases/' + ctx.A)));
    log.push('sales cost hidden ' + ((await sales('GET', '/api/store/cases/' + ctx.A)).cost !== undefined));
    log.push('sales receipt ' + await code(sales('POST', '/api/store/receipts', { item_id: 'BAG-L', qty: 1 })), 'sales pick ' + await code(sales('POST', '/api/store/requirements/' + ctx.rb + '/pick', {})), 'sales rental QC ' + await code(sales('POST', '/api/store/rentals/' + ctx.rental + '/qc', {})));
    log.push('auditor ' + await code((await E('auditor'))('POST', '/api/store/adjustments', { item_id: 'BAG-L', qty: 1, reason: 'x x x' })), 'fleet ' + await code((await E('fleet'))('GET', '/api/store/stock')));
    log.push('sales charge note ' + await code(sales('POST', '/api/store/rentals/' + ctx.rental + '/charge-note', { charge_note: 'No charge — agreed with the family (synthetic)' })));
    const want = 'sales stock ok|sales case ok|coordinator case ok|sales cost hidden true|sales receipt FORBIDDEN|sales pick FORBIDDEN|sales rental QC FORBIDDEN|auditor READ_ONLY|fleet FORBIDDEN|sales charge note ok';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('ST-10', 'Purchase requests: raise with a reason, order with an expected date, receive against the request; cancelled requirement releases stock to a short case', async () => {
    const st = await E('store'), log = [];
    log.push('no reason ' + await code(st('POST', '/api/store/purchases', { item_id: 'URN-PLA', qty: 3 })));
    const pr = await st('POST', '/api/store/purchases', { item_id: 'URN-PLA', qty: 3, reason: 'Stock low (synthetic)' });
    await st('POST', '/api/store/purchases/' + pr.id + '/status', { status: 'Ordered', expected_at: ymd(Date.now() + 5 * DAY), supplier: 'Supplier (synthetic)' });
    log.push('cannot reopen ' + await code(st('POST', '/api/store/purchases/' + pr.id + '/status', { status: 'Open' })));
    await st('POST', '/api/store/receipts', { item_id: 'URN-PLA', qty: 3, pr_id: pr.id });
    log.push('PR ' + DB().one('SELECT status FROM purchase_requests WHERE id=?', pr.id).status);
    // case B2 holds TK-0002; damaged TK-0001 left case A short. Cancelling B2's coffin gives TK-0002 to case A.
    const rb = DB().one('SELECT * FROM requirements WHERE id=?', ctx.rb);
    log.push('cancel needs reason ' + await code(st('POST', '/api/store/requirements/' + rb.id + '/cancel', {})));
    await st('POST', '/api/store/requirements/' + rb.id + '/cancel', { reason: 'Family chose another model (synthetic)' });
    const ra = DB().one("SELECT r.status, r.serial FROM requirements r WHERE r.item_id='CF-SA-TEAK-PL' AND r.status<>'Cancelled' AND r.id<>?", rb.id);
    log.push('other case now ' + ra.status + ' ' + ra.serial);
    const want = 'no reason REASON_REQUIRED|cannot reopen INVALID_STATUS|PR Received|cancel needs reason REASON_REQUIRED|other case now Reserved TK-0002';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
