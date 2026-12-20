#!/usr/bin/env node
'use strict';
/* One funeral through the new modules, over the API, as the people who do each step:
   Platform first call → Sales sorts and assigns the SFR → activation → fiche technique (data, services, chapel, signature,
   completion) → store reserves the coffin and chairs → draft invoice → issue → payment recorded and confirmed by another
   person → payment clearance → the case moves along the directors' board and appears on the funeral day sheet.
   Usage: node --no-warnings tests/regression_e2e.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-e2e-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3, ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
let BASE; const results = [];
function client(token) { return async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.code = j.code; e.details = j.details; throw e; } return j; }; }
const anon = client(null), erp = {};
async function E(u) { if (!erp[u]) erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token); return erp[u]; }
async function test(ref, name, fn) { let pass = false, actual; try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + '] ' + JSON.stringify(e.details || '') : ''); if (process.env.DEBUG) console.error(e); } results.push(pass); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual)); }
const DB = () => require('../server/db');
(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  await test('E2E-01', 'From the first call to payment clearance, across the Platform, Sales, the SFR, the store and Finance', async () => {
    const pf = await E('platform'), sales = await E('sales'), fin = await E('finance'), adm = await E('admin'), log = [], stage = async id => ((await (await E('exec'))('GET', '/api/directors/board')).cards.find(c => c.id === id) || {}).stage;
    // prices are entered in Settings (never in the code): the administrator imports a small synthetic list
    await adm('POST', '/api/settings/price-list/import', { csv: 'item_id,price\nc_loc_pine,40000\nchairs,25\nch_lys,12000\nbath,3500\nburial,0\ntr_pw,7000\nadm_pw,3500' });
    const call = await pf('POST', '/api/intake', { branch_id: 'B1', call_at: iso(Date.now() - 20 * 60e3), deceased: 'E2E deceased (synthetic)', dod: ymd(Date.now()), cause: 'Natural', death_place: 'Mauritius', place_kind: 'Hospital', loc_deceased: 'H-VIC', contact_name: 'Mrs E2E (synthetic)', tel1: '5782 3844', relationship: 'Spouse', client_type: 'Invoice' });
    const id = call.id; log.push('stage after call ' + await stage(id));
    await sales('POST', '/api/cases/' + id + '/sort', { client_type: 'Invoice' }); await (await E('coordinator'))('POST', '/api/cases/' + id + '/assign-sfr', { sfr_id: 'E13' }); log.push('stage with SFR ' + await stage(id));
    await sales('POST', '/api/cases/' + id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' });
    await sales('POST', '/api/fiches', { case_id: id }); log.push('stage with fiche ' + await stage(id));
    const day2 = ymd(Date.now() + 2 * 864e5);
    await sales('PATCH', '/api/fiches/' + id, { data: { person: { nic: 'A0101601234567', religion: 'Catholic', height: 170, weight: 68 }, resp: { name: 'Mrs E2E (synthetic)', phone: '5782 3844' }, death: { date: ymd(Date.now()), time: '06:15' }, schedule: { wake_place: 'Chapel Lys', wake_at: day2 + 'T09:00', cemetery_place: 'Cemetery (synthetic)', final_at: day2 + 'T15:00' } } });
    await sales('PUT', '/api/fiches/' + id + '/lines', { lines: [{ item_id: 'c_loc_pine' }, { item_id: 'chairs', qty: 20 }, { item_id: 'burial' }, { item_id: 'bath' }, { item_id: 'tr_pw' }, { item_id: 'adm_pw' }] });
    await sales('POST', '/api/fiches/' + id + '/bookings', { facility_id: 'CH-LYS', start: day2 + 'T08:00', end: day2 + 'T12:00' });
    await sales('POST', '/api/fiches/' + id + '/sign', { name: 'Mrs E2E (synthetic)' });
    const done = await sales('POST', '/api/fiches/' + id + '/complete'); log.push('fiche ' + DB().one('SELECT status FROM fiches WHERE case_id=?', id).status);
    const st = await sales('GET', '/api/store/cases/' + id), reqs = st.requirements || [];
    log.push('store coffin ' + (reqs.find(r => r.item_id === 'CF-LOC-PINE') || {}).status + ' chairs ' + (reqs.find(r => r.item_id === 'CHAIR') || {}).qty);
    const bill = await sales('GET', '/api/cases/' + id + '/billing'), draft = (bill.invoices || []).find(i => i.status === 'Draft');
    log.push('draft total ' + (draft && draft.total));
    const inv = await sales('POST', '/api/invoices/' + draft.id + '/issue');
    const pay = await sales('POST', '/api/cases/' + id + '/payments', { amount: inv.balance, method: 'bank transfer', reference: 'TRF-E2E-0001' });
    log.push('sales confirms ' + await sales('POST', '/api/payments/' + pay.id + '/confirm').then(() => 'ok', e => e.code));
    await fin('POST', '/api/payments/' + pay.id + '/confirm');
    const cl = await sales('POST', '/api/cases/' + id + '/clearance', {}); log.push('clearance ' + cl.status);
    const b = await (await E('exec'))('GET', '/api/directors/board'), card = b.cards.find(c => c.id === id); log.push('board fiche ' + card.fiche + ' cleared ' + card.cleared);
    const ds = await (await E('ops'))('GET', '/api/dayboard?date=' + day2), dc = ds.cases.find(c => c.id === id);
    log.push('day sheet ' + (dc ? [dc.levee, dc.cemetery, dc.coffin, dc.equipment.join(',')].join(' / ') : 'missing'));
    const want = 'stage after call 2|stage with SFR 4|stage with fiche 6|fiche Completed|store coffin Reserved chairs 20|draft total 66500|sales confirms FORBIDDEN|clearance Cleared|board fiche Completed cleared true|day sheet Chapel Lys · 09:00 / Cemetery (synthetic) · 15:00 / Coffin, local — pine / 20 × Chair';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });
  const ok = results.filter(Boolean).length; console.log('\n' + ok + '/' + results.length + ' passed'); srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
