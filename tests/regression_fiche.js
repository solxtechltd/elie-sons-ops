#!/usr/bin/env node
'use strict';
/* Fiche technique (ERP 001 Fiche Technique, time planner, selection of services; specs of 26 Nov and 12 Dec):
   opening a fiche once the SFR is assigned, draft saving, NIC → date of birth, pricing with the scheme plan's entitlements,
   one choice per section, the price list and its CSV import, chapel bookings (overlap, set-up/cleaning buffer, opening hours),
   completion rules, the completion event and notifications, reopening with a reason, documents, signature and permissions.
   Runs the server on a fresh sample database. Usage: node --no-warnings tests/regression_fiche.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-fiche-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3, DAY = 864e5;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
let BASE;
const results = [];
function client(token) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get('content-type') || ''; const j = ct.includes('json') ? await r.json() : { text: await r.text(), mime: ct };
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; }
    return j;
  };
}
const anon = client(null), erp = {};
async function E(user, kind) { const k = user + (kind || ''); if (!erp[k]) erp[k] = client((await anon('POST', '/api/auth/login', Object.assign({ username: user, password: PW, kind: kind || 'erp' }, kind === 'mobile' ? { deviceLabel: 'Test phone' } : {}))).token); return erp[k]; }
const code = p => p.then(() => 'ok', e => e.code || e.message);
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
const DB = () => require('../server/db');
const PLAN = 'FI Plan (synthetic)';
const call = (o) => Object.assign({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'FI test (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mrs FI (synthetic)', tel1: '5700 1234', relationship: 'Child' }, o || {});
/** a case sorted by Sales with an SFR (Assigned), with its fiche opened */
async function newCase(o, open) {
  const pf = await E('platform'), sl = await E('sales');
  const r = await pf('POST', '/api/intake', call(o));
  await sl('POST', '/api/cases/' + r.id + '/sort', { client_type: (o && o.client_type) || 'Invoice' }); await (await E('coordinator'))('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' });
  if (open !== false) await sl('POST', '/api/fiches', { case_id: r.id });
  return r.id;
}
const FULL = { person: { nic: 'A0101601234567', religion: 'Catholic', height: 170, weight: 68 }, resp: { name: 'Mrs FI (synthetic)', phone: '5700 1234' }, death: { date: ymd(Date.now()), time: '06:15' } };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const day = n => ymd(Date.now() + n * DAY);

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const bus = require('../server/modules/bus'), events = [];
  bus.on('fiche.completed', p => events.push('completed ' + p.caseId + ' rev ' + p.rev));
  bus.on('fiche.reopened', p => events.push('reopened ' + p.caseId + ' rev ' + p.rev + ' ' + p.reason));
  const admin = await E('admin');
  // synthetic prices for the services these tests use (the demo database already has synthetic prices: set known values)
  await admin('PUT', '/api/settings/price-list', { items: [['c_loc_pine', 10000], ['c_sa_teak', 25000], ['chairs', 50], ['car', 3000], ['emb_art', 4000], ['burial', 2000], ['cremation', 2500], ['ch_rose', 6000], ['ch_marguerite', 6000], ['flowers', 1500], ['u_ceramic', 3500]].map(([id, price]) => ({ id, price })) });

  await test('FI-00', 'Reference data and demo: price list and chapels loaded, one completed demo fiche with a chapel booking and missing documents', async () => {
    const log = [], D = DB();
    log.push('items ' + (D.one('SELECT COUNT(*) n FROM price_items').n === require('../server/modules/catalogue').ALL_ITEMS.length), 'chapels ' + D.one("SELECT COUNT(*) n FROM facilities WHERE kind='chapel'").n);
    const f = D.one("SELECT * FROM fiches WHERE status='Completed' ORDER BY created_at LIMIT 1");
    log.push('demo ' + (f ? f.status + ' rev ' + f.rev : 'none'), 'booking ' + (f ? D.one("SELECT status FROM facility_bookings WHERE case_id=?", f.case_id).status : '-'), 'docs missing ' + (f ? D.one("SELECT COUNT(*) n FROM case_documents WHERE case_id=? AND status='Missing'", f.case_id).n : 0));
    // ensure() never overwrites a price someone set
    require('../server/modules/fiche').ensure(D); log.push('price kept ' + D.one("SELECT price FROM price_items WHERE id='c_loc_pine'").price);
    const want = 'items true|chapels 5|demo Completed rev 1|booking confirmed|docs missing 5|price kept 10000';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-01', 'A fiche opens only once the SFR is assigned; one per case; pre-filled from the call sheet', async () => {
    const pf = await E('platform'), sl = await E('sales'), log = [];
    const r = await pf('POST', '/api/intake', call({ nic: 'A0101601234567', tel2: '5700 9999' }));
    log.push('no SFR ' + await code(sl('POST', '/api/fiches', { case_id: r.id })));
    const cand0 = (await sl('GET', '/api/fiches/candidates')).some(x => x.id === r.id);
    await sl('POST', '/api/cases/' + r.id + '/sort', { client_type: 'Invoice' }); await (await E('coordinator'))('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' });
    const cand1 = (await sl('GET', '/api/fiches/candidates')).some(x => x.id === r.id); log.push('candidate ' + cand0 + '→' + cand1);
    log.push('open ' + await code(sl('POST', '/api/fiches', { case_id: r.id })), 'again ' + await code(sl('POST', '/api/fiches', { case_id: r.id })));
    const g = await sl('GET', '/api/fiches/' + r.id), d = g.fiche.data;
    log.push('name ' + d.person.name, 'nic ' + d.person.nic + ' dob ' + d.person.dob, 'resp ' + d.resp.name + ' / ' + d.resp.phone + ' / ' + d.resp.relationship, 'cause ' + d.death.cause, 'docs ' + g.documents.length + ' ' + g.documents[0].status, 'status ' + g.fiche.status);
    log.push('listed ' + (await sl('GET', '/api/fiches')).some(x => x.case_id === r.id));
    const want = 'no SFR NO_SFR|candidate false→true|open ok|again FICHE_EXISTS|name FI test (synthetic)|nic A0101601234567 dob 1960-01-01|resp Mrs FI (synthetic) / 5700 1234, 5700 9999 / Child|cause Natural|docs 5 Missing|status Draft|listed true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-02', 'Draft saved field by field; date of birth and age from the NIC; invalid values refused', async () => {
    const sl = await E('sales'), id = await newCase(), log = [];
    await sl('PATCH', '/api/fiches/' + id, { data: { person: { nic: 'b 150385 123456 7', religion: 'Hindu', height: '165' }, death: { date: ymd(Date.now()), time: '05:40' } } });
    const g = await sl('GET', '/api/fiches/' + id), p = g.fiche.data.person, now = new Date(Date.now() + TZ);
    const age = now.getUTCFullYear() - 1985 - ((now.getUTCMonth() + 1 < 3 || (now.getUTCMonth() + 1 === 3 && now.getUTCDate() < 15)) ? 1 : 0);
    log.push('nic ' + p.nic, 'dob ' + p.dob, 'age ok ' + (p.age === age), 'height ' + p.height, 'kept name ' + p.name);
    log.push('bad nic ' + await code(sl('PATCH', '/api/fiches/' + id, { data: { person: { nic: 'A3102601234567' } } })));
    log.push('height ' + await code(sl('PATCH', '/api/fiches/' + id, { data: { person: { height: 400 } } })));
    log.push('future ' + await code(sl('PATCH', '/api/fiches/' + id, { data: { death: { date: day(3) } } })));
    log.push('unknown ' + await code(sl('PATCH', '/api/fiches/' + id, { data: { person: { shoe: 42 } } })));
    log.push('wanted time ' + await code(sl('PATCH', '/api/fiches/' + id, { data: { schedule: { final_at: day(2) + 'T15:00', cemetery_place: 'Cemetery (synthetic)' } } })));
    log.push('stored ' + (await sl('GET', '/api/fiches/' + id)).fiche.data.schedule.final_at.slice(11));
    log.push('ambiguous ' + require('../server/modules/fiche').nicInfo('A0101201234567').ambiguous + ' ' + require('../server/modules/fiche').nicInfo('A0101201234567').dob);
    const want = 'nic B1503851234567|dob 1985-03-15|age ok true|height 165|kept name FI test (synthetic)|bad nic INVALID_NIC|height OUT_OF_RANGE|future DEATH_IN_FUTURE|unknown UNKNOWN_FIELD|wanted time ok|stored 15:00|ambiguous true 2020-01-01';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-03', 'Pricing: plan entitlements ticked at zero up to the entitled quantity, upgrade charged at the difference, extras at the price list', async () => {
    const D = DB(), sl = await E('sales'), log = [];
    [['c_loc_pine', 1], ['chairs', 20], ['car', 1]].forEach(([i, q]) => D.run('INSERT OR REPLACE INTO plan_entitlements(plan, item_id, qty) VALUES(?,?,?)', PLAN, i, q));
    const id = await newCase({ scheme_plan: PLAN });
    let g = await sl('GET', '/api/fiches/' + id);
    log.push('plan ' + g.plan, 'ticked ' + g.lines.map(l => l.item_id + ':' + l.qty + (l.included ? ' incl' : '')).join(','), 'total ' + g.fiche.total);
    const r = await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_sa_teak' }, { item_id: 'chairs', qty: 30 }, { item_id: 'car', qty: 2 }, { item_id: 'emb_art' }] });
    log.push('lines ' + r.lines.map(l => l.item_id + ':' + l.qty + '×' + l.unit_price + (l.included ? ' incl' : '') + (l.upgrade ? ' upg' : '')).join(','));
    log.push('total ' + r.total, 'cover ' + r.plan_cover);
    await sl('PATCH', '/api/fiches/' + id, { advance: 5000 }); g = await sl('GET', '/api/fiches/' + id);
    log.push('due ' + g.fiche.balance, 'entitlements ' + g.entitlements.length);
    log.push('unknown ' + await code(sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'nope' }] })));
    const want = 'plan FI Plan (synthetic)|ticked c_loc_pine:1 incl,chairs:20 incl,car:1 incl|total 0|lines emb_art:1×4000,c_sa_teak:1×15000 upg,chairs:20×0 incl,chairs:10×50,car:1×0 incl,car:1×3000|total 22500|cover 14000|due 17500|entitlements 3|unknown UNKNOWN_ITEM';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-04', 'One choice per section; inactive services no longer offered', async () => {
    const sl = await E('sales'), id = await newCase(), log = [];
    log.push('two coffins ' + await code(sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }, { item_id: 'c_sa_teak' }] })));
    log.push('burial+cremation ' + await code(sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'burial' }, { item_id: 'cremation' }] })));
    log.push('chairs + cover ok ' + await code(sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'chairs', qty: 10 }, { item_id: 'chairs_cov', qty: 10 }] })));
    await (await E('admin'))('PUT', '/api/settings/price-list', { items: [{ id: 'canopy', active: false }] });
    log.push('inactive ' + await code(sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'canopy' }] })));
    await (await E('admin'))('PUT', '/api/settings/price-list', { items: [{ id: 'canopy', active: true }] });
    const want = 'two coffins ONE_PER_SECTION|burial+cremation ONE_PER_SECTION|chairs + cover ok ok|inactive ITEM_INACTIVE';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-05', 'Required fields at completion: missing details listed, then a service without a price blocks completion', async () => {
    const sl = await E('sales'), admin = await E('admin'), id = await newCase(), log = [];
    await sl('PATCH', '/api/fiches/' + id, { data: { person: { nic: '' } } });
    const e1 = await sl('POST', '/api/fiches/' + id + '/complete').catch(e => e);
    log.push('first ' + e1.code, 'missing ' + e1.details.missing.join(', '));
    await sl('PATCH', '/api/fiches/' + id, { data: FULL });
    await admin('PUT', '/api/settings/price-list', { items: [{ id: 'tomb', price: null }] });
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }, { item_id: 'burial' }, { item_id: 'tomb' }] });
    const e2 = await sl('POST', '/api/fiches/' + id + '/complete').catch(e => e);
    log.push('second ' + e2.code + ' ' + (e2.details && e2.details.unpriced.join(',')));
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }, { item_id: 'burial' }, { item_id: 'ch_rose' }] });
    const e3 = await sl('POST', '/api/fiches/' + id + '/complete').catch(e => e);
    log.push('chapel not booked ' + e3.code + ' ' + (e3.details && e3.details.missing.join(',')));
    const want = 'first INCOMPLETE|missing NIC of the deceased, religion, height, weight, time of death, a coffin or an urn, burial or cremation|second UNPRICED Tombstone work (Tombscare)|chapel not booked INCOMPLETE a booking for Chapel Rose in the time planner';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-06', 'Price list: CSV import by id or label with a report of unmatched rows; only settings administrators', async () => {
    const admin = await E('admin'), D = DB(), log = [];
    const r = await admin('POST', '/api/settings/price-list/import', { csv: 'item_id,price\nemb_cav,"Rs 4,500"\nArterial embalming,4200\nSoins de conservation artériels,4300\nNo such thing,100\nbath,abc\n' });
    log.push('updated ' + r.updated, 'unmatched ' + r.unmatched.map(u => u.line + ' ' + u.why).join('; '));
    log.push('emb_cav ' + D.one("SELECT price FROM price_items WHERE id='emb_cav'").price, 'emb_art ' + D.one("SELECT price FROM price_items WHERE id='emb_art'").price);
    log.push('audited ' + !!D.one("SELECT 1 FROM audit_log WHERE entity='Price list' AND ref='emb_cav' AND action='Imported'"));
    log.push('sales ' + await code((await E('sales'))('POST', '/api/settings/price-list/import', { csv: 'emb_cav,1' })), 'empty ' + await code(admin('POST', '/api/settings/price-list/import', { csv: '' })));
    await admin('PUT', '/api/settings/price-list', { items: [{ id: 'emb_art', price: 4000 }] });
    const want = 'updated 3|unmatched 5 No service with this id or name; 6 No valid price|emb_cav 4500|emb_art 4300|audited true|sales FORBIDDEN|empty EMPTY';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-07', 'Chapel bookings: no overlap, set-up and cleaning buffer respected, the deceased in one chapel at a time; cancel frees the slot', async () => {
    const sl = await E('sales'), a = await newCase(), b = await newCase(), log = [], d = day(3);
    const bk = await sl('POST', '/api/fiches/' + a + '/bookings', { facility_id: 'CH-ROSE', start: d + 'T10:00', end: d + 'T12:00' });
    log.push('booked ' + bk.status);
    log.push('overlap ' + await code(sl('POST', '/api/fiches/' + b + '/bookings', { facility_id: 'CH-ROSE', start: d + 'T11:00', end: d + 'T13:00' })));
    log.push('inside buffer ' + await code(sl('POST', '/api/fiches/' + b + '/bookings', { facility_id: 'CH-ROSE', start: d + 'T12:15', end: d + 'T14:00' })));
    log.push('after buffer ' + await code(sl('POST', '/api/fiches/' + b + '/bookings', { facility_id: 'CH-ROSE', start: d + 'T12:30', end: d + 'T14:00' })));
    log.push('same deceased two chapels ' + await code(sl('POST', '/api/fiches/' + a + '/bookings', { facility_id: 'CH-LOTUS', start: d + 'T11:00', end: d + 'T15:00' })));
    log.push('choir no buffer ' + await code(sl('POST', '/api/fiches/' + a + '/bookings', { facility_id: 'CHOIR', start: d + 'T10:00', end: d + 'T10:45' })) + ' ' + await code(sl('POST', '/api/fiches/' + b + '/bookings', { facility_id: 'CHOIR', start: d + 'T10:45', end: d + 'T11:30' })));
    const lines = (await sl('GET', '/api/fiches/' + a)).lines.map(l => l.item_id).sort().join(','); log.push('lines added ' + lines);
    const grid = await sl('GET', '/api/facilities?day=' + d + '&case_id=' + a);
    log.push('grid ' + grid.bookings.length + ' own ' + grid.bookings.filter(x => x.own).length + ' vehicles ' + (Array.isArray(grid.vehicles.hearse) && Array.isArray(grid.vehicles.van)));
    await sl('DELETE', '/api/fiches/' + a + '/bookings/' + bk.id, { reason: 'Family changed the date' });
    log.push('freed ' + await code(sl('POST', '/api/fiches/' + b + '/bookings', { facility_id: 'CH-ROSE', start: d + 'T09:00', end: d + 'T11:30' })));
    log.push('coordinator told ' + !!DB().one("SELECT 1 FROM notifications WHERE role='Funeral Coordinator' AND title LIKE 'Chapel booking cancelled%' AND link=?", 'case:' + a));
    await (await E('admin'))('POST', '/api/settings/facilities', { buffer_min: 60 });
    log.push('buffer 60 ' + await code(sl('POST', '/api/fiches/' + a + '/bookings', { facility_id: 'CH-ROSE', start: d + 'T14:45', end: d + 'T16:00' })));
    await (await E('admin'))('POST', '/api/settings/facilities', { buffer_min: 30 });
    const want = 'booked provisional|overlap FACILITY_BOOKED|inside buffer FACILITY_BOOKED|after buffer ok|same deceased two chapels BODY_ELSEWHERE|choir no buffer ok ok|lines added ch_rose,choir|grid 4 own 2 vehicles true|freed ok|coordinator told true|buffer 60 FACILITY_BOOKED';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-08', 'Chapels only within their opening hours (08:00–23:00); facilities editable in Settings', async () => {
    const sl = await E('sales'), admin = await E('admin'), id = await newCase(), log = [], d = day(4);
    log.push('early ' + await code(sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-MARG', start: d + 'T07:00', end: d + 'T09:00' })));
    log.push('late ' + await code(sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-MARG', start: d + 'T22:00', end: d + 'T23:30' })));
    log.push('in hours ' + await code(sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-MARG', start: d + 'T08:00', end: d + 'T23:00' })));
    log.push('priest any time ' + await code(sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'PRIEST', start: d + 'T06:00', end: d + 'T07:00' })));
    await admin('PATCH', '/api/settings/facilities/CH-ORCH', { open: '06:00', close: '22:00' });
    log.push('new hours ' + await code(sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-ORCH', start: day(5) + 'T06:30', end: day(5) + 'T08:00' })));
    log.push('bad hours ' + await code(admin('PATCH', '/api/settings/facilities/CH-ORCH', { open: '23:00', close: '22:00' })));
    const nf = await admin('POST', '/api/settings/facilities', { id: 'CH-TEST', kind: 'chapel', name: 'Chapel Test (synthetic)', open: '08:00', close: '20:00' });
    log.push('created ' + nf.id, 'sales settings ' + await code(sl('GET', '/api/settings/facilities')));
    await admin('PATCH', '/api/settings/facilities/CH-TEST', { active: false });
    log.push('inactive ' + await code(sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-TEST', start: day(6) + 'T09:00', end: day(6) + 'T10:00' })));
    const want = 'early OUTSIDE_HOURS|late OUTSIDE_HOURS|in hours ok|priest any time ok|new hours ok|bad hours INVALID_HOURS|created CH-TEST|sales settings FORBIDDEN|inactive UNKNOWN_FACILITY';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  let doneCase;
  await test('FI-09', 'Completion: revision 1 frozen, bookings confirmed, event emitted, store, QC, operations, sales and florist notified', async () => {
    const sl = await E('sales'), id = await newCase(), log = [], t0 = Date.now() - 1000; doneCase = id;
    await sl('PATCH', '/api/fiches/' + id, { data: FULL });
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }, { item_id: 'burial' }, { item_id: 'flowers' }] });
    await sl('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-MARG', start: day(7) + 'T09:00', end: day(7) + 'T13:00' });
    const r = await sl('POST', '/api/fiches/' + id + '/complete');
    log.push('rev ' + r.rev, 'warnings ' + r.warnings.length);
    const g = await sl('GET', '/api/fiches/' + id); log.push('status ' + g.fiche.status, 'booking ' + g.bookings[0].status, 'total ' + g.fiche.total);
    log.push('event ' + events.filter(e => e.startsWith('completed ' + id)).join(','));
    const roles = DB().all('SELECT DISTINCT role FROM notifications WHERE link=? AND created>=? AND title LIKE ? ORDER BY role', 'case:' + id, t0, 'Fiche technique completed%').map(x => x.role);
    log.push('notified ' + roles.join(','));
    log.push('no personal details ' + DB().all("SELECT title, body FROM notifications WHERE link=? AND (title LIKE 'Fiche%' OR title LIKE 'Chapel%')", 'case:' + id).every(n => !/FI test|Mrs FI|5700/.test(n.title + n.body)));
    if (process.env.DEBUG) console.log(DB().all('SELECT title, body FROM notifications WHERE link=?', 'case:' + id));
    log.push('locked ' + await code(sl('PATCH', '/api/fiches/' + id, { data: { person: { religion: 'Hindu' } } })) + ' ' + await code(sl('PUT', '/api/fiches/' + id + '/lines', { lines: [] })) + ' ' + await code(sl('POST', '/api/fiches/' + id + '/complete')));
    log.push('snapshot ' + DB().all('SELECT rev FROM fiche_revisions WHERE case_id=?', id).map(x => x.rev).join(','));
    const want = 'rev 1|warnings 2|status Completed|booking confirmed|total 19500|event completed ' + id + ' rev 1|notified Florist,Operations Manager,QC Officer,Sales Officer,Store Manager|no personal details true|locked FICHE_COMPLETED FICHE_COMPLETED FICHE_COMPLETED|snapshot 1';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-10', 'Reopen as draft needs a reason, keeps revision 1, emits the event; completing again gives revision 2', async () => {
    const sl = await E('sales'), id = doneCase, log = [];
    log.push('no reason ' + await code(sl('POST', '/api/fiches/' + id + '/reopen', {})));
    const r = await sl('POST', '/api/fiches/' + id + '/reopen', { reason: 'Family adds chairs' }); log.push('reopened rev ' + r.rev);
    log.push('event ' + events.filter(e => e.startsWith('reopened ' + id)).join(','));
    const g = await sl('GET', '/api/fiches/' + id); log.push('status ' + g.fiche.status, 'history ' + g.history.revisions.length + ' ' + g.history.log.some(x => x.action === 'Reopened as draft' && x.reason === 'Family adds chairs'));
    const r1 = await sl('GET', '/api/fiches/' + id + '/revisions/1'); log.push('rev 1 lines ' + r1.snapshot.lines.length + ' status ' + r1.snapshot.fiche.status);
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: g.lines.map(l => ({ item_id: l.item_id, qty: l.qty })).concat([{ item_id: 'chairs', qty: 20 }]) });
    const c2 = await sl('POST', '/api/fiches/' + id + '/complete'); log.push('again rev ' + c2.rev);
    log.push('revisions ' + DB().all('SELECT rev FROM fiche_revisions WHERE case_id=? ORDER BY rev', id).map(x => x.rev).join(','), 'rev 1 unchanged ' + ((await sl('GET', '/api/fiches/' + id + '/revisions/1')).snapshot.lines.length === r1.snapshot.lines.length));
    log.push('revised title ' + !!DB().one("SELECT 1 FROM notifications WHERE link=? AND role='Store Manager' AND title LIKE 'Fiche technique revised (rev. 2)%'", 'case:' + id));
    const want = 'no reason REQUIRED|reopened rev 1|event reopened ' + id + ' rev 1 Family adds chairs|status Draft|history 1 true|rev 1 lines 4 status Completed|again rev 2|revisions 1,2|rev 1 unchanged true|revised title true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-11', 'Documents: upload and link, verified by someone else, file only for roles that see the deceased; client signature cleared when the order changes', async () => {
    const sl = await E('sales'), ops = await E('ops'), store = await E('store'), id = await newCase(), log = [];
    const g = await sl('GET', '/api/fiches/' + id), dc = g.documents.find(x => x.doc_type === 'Death certificate');
    const f = await sl('POST', '/api/files', { mime: 'image/png', data: PNG, name: 'certificate.png', purpose: 'case-document' });
    await sl('PATCH', '/api/fiches/' + id + '/documents/' + dc.id, { file_id: f.id });
    log.push('self verify ' + await code(sl('POST', '/api/fiches/' + id + '/documents/' + dc.id + '/verify')));
    log.push('ops verify ' + await code(ops('POST', '/api/fiches/' + id + '/documents/' + dc.id + '/verify')));
    const mc = g.documents.find(x => x.doc_type === 'Marriage certificate');
    await sl('PATCH', '/api/fiches/' + id + '/documents/' + mc.id, { status: 'Not applicable' });
    const docs = (await sl('GET', '/api/fiches/' + id)).documents; log.push('statuses ' + docs.map(x => x.status).join(','));
    const file = await ops('GET', '/api/fiches/' + id + '/documents/' + dc.id + '/file'); log.push('file ' + file.mime);
    log.push('store file ' + await code(store('GET', '/api/fiches/' + id + '/documents/' + dc.id + '/file')));
    log.push('other file ' + await code(sl('PATCH', '/api/fiches/' + id + '/documents/' + mc.id, { file_id: (await ops('POST', '/api/files', { mime: 'image/png', data: PNG, name: 'x.png' })).id })));
    log.push('nothing to sign ' + await code(sl('POST', '/api/fiches/' + id + '/sign', { name: 'Mrs FI (synthetic)' })));
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }] });
    const sig = await sl('POST', '/api/files', { mime: 'image/png', data: PNG, name: 'signature.png', purpose: 'signature' });
    await sl('POST', '/api/fiches/' + id + '/sign', { name: 'Mrs FI (synthetic)', signature_file_id: sig.id });
    let s = (await sl('GET', '/api/fiches/' + id)).fiche; log.push('signed ' + s.signed_name + ' ' + !!s.signature_file_id);
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }] }); s = (await sl('GET', '/api/fiches/' + id)).fiche; log.push('same order kept ' + !!s.signed_at);
    await sl('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }, { item_id: 'burial' }] }); s = (await sl('GET', '/api/fiches/' + id)).fiche; log.push('changed order cleared ' + !s.signed_at);
    const want = 'self verify MAKER_CHECKER|ops verify ok|statuses Missing,Missing,Verified,Missing,Not applicable|file image/png|store file FORBIDDEN|other file FORBIDDEN|nothing to sign NOTHING_TO_SIGN|signed Mrs FI (synthetic) true|same order kept true|changed order cleared true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FI-12', 'Permissions: fleet and store cannot write, auditor read-only, SFR on the phone sees only own cases; deceased fields masked without deceased.read', async () => {
    const fleet = await E('fleet'), store = await E('store'), aud = await E('auditor'), log = [];
    const id = doneCase;
    log.push('fleet write ' + await code(fleet('PATCH', '/api/fiches/' + id, { data: {} })), 'fleet open ' + await code(fleet('POST', '/api/fiches', { case_id: id })));
    log.push('store write ' + await code(store('POST', '/api/fiches/' + id + '/reopen', { reason: 'x' })), 'auditor write ' + await code(aud('POST', '/api/fiches/' + id + '/reopen', { reason: 'x' })));
    const g = await store('GET', '/api/fiches/' + id), d = g.fiche.data;
    log.push('store sees deceased ' + g.case.deceased + ' / ' + d.person.name + ' / ' + d.person.nic + ' / ' + d.resp.phone + ' / dob ' + d.person.dob, 'kept height ' + d.person.height + ' religion ' + d.person.religion, 'medical ' + (d.medical === undefined), 'signature ' + g.fiche.signed_name);
    log.push('list masked ' + (await store('GET', '/api/fiches')).find(x => x.case_id === id).deceased);
    const ad = await aud('GET', '/api/fiches/' + id); log.push('auditor ' + ad.fiche.data.person.name);
    const sfr = await E('sfr', 'mobile'), sfr2 = await E('sfr2', 'mobile');
    const own = await sfr('GET', '/api/fiches/' + id); log.push('sfr own ' + own.fiche.data.person.name + ' ' + (await sfr('GET', '/api/fiches')).some(x => x.case_id === id));
    log.push('other sfr ' + await code(sfr2('GET', '/api/fiches/' + id)) + ' list ' + (await sfr2('GET', '/api/fiches')).some(x => x.case_id === id));
    log.push('sfr writes own ' + await code(sfr('PATCH', '/api/fiches/' + id, { data: {} })) + ' other ' + await code(sfr2('PATCH', '/api/fiches/' + id, { data: {} })));
    log.push('sales price list ' + await code((await E('sales'))('GET', '/api/settings/price-list')) + ' admin ' + await code((await E('admin'))('GET', '/api/settings/price-list')));
    const want = 'fleet write FORBIDDEN|fleet open FORBIDDEN|store write FORBIDDEN|auditor write READ_ONLY|store sees deceased Restricted / Restricted / Restricted / Restricted / dob Restricted|kept height 170 religion Catholic|medical true|signature null|list masked Restricted|auditor Restricted|sfr own FI test (synthetic) true|other sfr FORBIDDEN list false|sfr writes own FICHE_COMPLETED other FORBIDDEN|sales price list FORBIDDEN admin ok';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const pass = results.filter(r => r.pass).length;
  console.log(`\n${pass}/${results.length} fiche technique checks passed`);
  srv.close(); process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
