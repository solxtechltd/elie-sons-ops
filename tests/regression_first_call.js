#!/usr/bin/env node
'use strict';
/* First call (ERP 001 layout) — server side of the new first-call screen: scheme search by NIC or name, arrears in months,
   the new call-sheet fields (call source, death outside Mauritius, doctor arranged, other numbers, scheme member,
   caller without a name), the parallel alerts to the heads of Operations, Fleet, QC and the coordinator, the coordinator assigning the SFR, and restricted fields.
   Runs the server on a fresh sample database. Usage: node --no-warnings tests/regression_first_call.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-fc-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3;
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
const base = () => ({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'FC test (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mr FC (synthetic)', tel1: '5782 3844', relationship: 'Child' });

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;

  await test('FC-01', 'Scheme search by FS number, NIC, holder and member name; arrears counted in months', async () => {
    const pf = await E('platform'), log = [];
    const byNo = await pf('GET', '/api/intake/scheme-search?q=CT-819'), byNic = await pf('GET', '/api/intake/scheme-search?q=' + encodeURIComponent('m2201481200031'));
    const byHolder = await pf('GET', '/api/intake/scheme-search?q=Rivi'), byMember = await pf('GET', '/api/intake/scheme-search?q=' + encodeURIComponent('Marie Desvaux')), short = await pf('GET', '/api/intake/scheme-search?q=C');
    log.push('no ' + byNo.map(x => x.no).join(','), 'nic ' + byNic.map(x => x.no).join(','), 'holder ' + byHolder.map(x => x.no).join(','), 'member ' + byMember.map(x => x.no).join(','), 'short ' + short.length);
    const d = byMember[0]; log.push('members ' + d.members.length + ' ' + d.members[1].rel, 'arrears ' + d.months_outstanding + ' / ' + byNic[0].months_outstanding + ' / ' + byHolder[0].months_outstanding);
    const logged = DB().one("SELECT ref, message FROM integration_log WHERE endpoint='GET /contracts?search' ORDER BY id DESC LIMIT 1");
    log.push('log keeps no search text ' + !/Desvaux/.test(JSON.stringify(logged)));
    const fleet = await code((await E('fleet'))('GET', '/api/intake/scheme-search?q=Rivi')); log.push('fleet ' + fleet);
    const want = 'no CT-81920|nic CT-80455|holder CT-88231|member CT-81920|short 0|members 2 Spouse|arrears 4 / 0 / 0|log keeps no search text true|fleet FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FC-02', 'First call from a scheme client: member who passed away kept, scheme details on the sheet, heads alerted in parallel', async () => {
    const pf = await E('platform'), log = [], t0 = Date.now() - 1000;
    const r = await pf('POST', '/api/intake', Object.assign(base(), { fs_number: 'CT-81920', scheme_plan: 'Family Plan', scheme_member: 'Marie Desvaux (synthetic)', scheme_arrears: '4 month(s)', nic: 'D1712621200052', death_place: 'Mauritius', place_kind: 'Hospital', loc_deceased: 'H-VIC', doctor_kind: 'Family doctor', doctor_name: 'Dr Test', tel_more: '5700 0000, 5711 1111', call_source: 'Platform' }));
    const c = DB().one('SELECT * FROM cases WHERE id=?', r.id), sh = JSON.parse(c.call_sheet);
    log.push('type ' + c.client_type + ' contract ' + c.contract_no, 'member ' + sh.scheme_member, 'source ' + sh.call_source, 'other numbers ' + sh.tel_more);
    const roles = DB().all("SELECT DISTINCT role FROM notifications WHERE link=? AND created>=? AND role IS NOT NULL ORDER BY role", 'case:' + r.id, t0).map(x => x.role);
    log.push('alerted ' + roles.join(','));
    const noPersonal = DB().all('SELECT body FROM notifications WHERE link=?', 'case:' + r.id).every(n => !/Desvaux|Dr Test|5782/.test(n.body)); log.push('no personal details in alerts ' + noPersonal);
    const want = 'type Scheme contract CT-81920|member Marie Desvaux (synthetic)|source Platform|other numbers 5700 0000, 5711 1111|alerted Fleet Manager,Funeral Coordinator,Operations Manager,QC Officer,Sales Officer|no personal details in alerts true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FC-03', 'Death outside Mauritius: repatriation client type by default, country kept; details cleared if the place changes back', async () => {
    const pf = await E('platform'), log = [];
    const r = await pf('POST', '/api/intake', Object.assign(base(), { death_place: 'Outside Mauritius', death_country: 'Réunion', place_detail: 'Saint-Denis hospital', repatriation_detail: 'Family abroad will send papers' }));
    const c = DB().one('SELECT * FROM cases WHERE id=?', r.id), sh = JSON.parse(c.call_sheet); log.push('type ' + c.client_type, 'country ' + sh.death_country);
    const noCountry = await code(pf('POST', '/api/intake', Object.assign(base(), { death_place: 'Outside Mauritius' }))); log.push('abroad without country accepted ' + noCountry);
    await pf('PATCH', '/api/cases/' + r.id + '/call', { death_place: 'Mauritius', reason: 'Death was in Mauritius after all' });
    const sh2 = JSON.parse(DB().one('SELECT call_sheet FROM cases WHERE id=?', r.id).call_sheet); log.push('after change country ' + sh2.death_country + ' details ' + sh2.repatriation_detail);
    const badPlace = await code(pf('POST', '/api/intake', Object.assign(base(), { death_place: 'Mars' }))); log.push('bad place ' + badPlace);
    const want = 'type Repatriation|country Réunion|abroad without country accepted ok|after change country null details null|bad place INVALID';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FC-04', 'Caller without a name or number: allowed only with notes; doctor not yet arranged; call source from the time of the call', async () => {
    const pf = await E('platform'), log = [], b = base(); delete b.contact_name; delete b.tel1;
    log.push('no caller, no notes ' + await code(pf('POST', '/api/intake', Object.assign({}, b, { no_caller: true }))));
    log.push('no caller, no flag ' + await code(pf('POST', '/api/intake', Object.assign({}, b, { notes: 'Hospital rang' }))));
    const r = await pf('POST', '/api/intake', Object.assign({}, b, { no_caller: true, notes: 'Hospital rang, family to call back', doctor_kind: 'None arranged yet' }));
    const sh = JSON.parse(DB().one('SELECT call_sheet FROM cases WHERE id=?', r.id).call_sheet); log.push('saved ' + !!r.id + ' doctor ' + sh.doctor_kind + ' no caller ' + sh.no_caller);
    const amend = await code(pf('PATCH', '/api/cases/' + r.id + '/call', { relationship: 'Spouse', reason: 'Correction' })); log.push('amend keeps working ' + amend);
    const night = await pf('POST', '/api/intake', Object.assign(base(), { call_at: ymd(Date.now() - 864e5) + 'T22:15' })), day = await pf('POST', '/api/intake', Object.assign(base(), { call_at: ymd(Date.now() - 864e5) + 'T10:00' }));
    const src = id => JSON.parse(DB().one('SELECT call_sheet FROM cases WHERE id=?', id).call_sheet).call_source; log.push('22:15 ' + src(night.id) + ' 10:00 ' + src(day.id));
    log.push('bad other numbers ' + await code(pf('POST', '/api/intake', Object.assign(base(), { tel_more: 'ask the neighbour' }))));
    const want = 'no caller, no notes CONTACT_REQUIRED|no caller, no flag CONTACT_REQUIRED|saved true doctor None arranged yet no caller true|amend keeps working ok|22:15 myT (after hours) 10:00 Platform|bad other numbers PHONE';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FC-05', 'New personal fields are hidden from roles that may not see the deceased; options list the new choices', async () => {
    const pf = await E('platform'), log = [];
    const r = await pf('POST', '/api/intake', Object.assign(base(), { fs_number: 'CT-88231', scheme_member: 'Gisèle Rivière (synthetic)', tel_more: '5700 0000', death_place: 'Mauritius' }));
    const fleet = await (await E('fleet'))('GET', '/api/cases/' + r.id + '/intake'); log.push('fleet sees member ' + fleet.sheet.scheme_member + ' numbers ' + fleet.sheet.tel_more);
    const o = await pf('GET', '/api/intake/options'); log.push('sources ' + o.call_source.join('/'), 'hours ' + o.platform_hours.join('-'), 'doctor ' + o.doctor_kind.includes('None arranged yet'));
    const want = 'fleet sees member (restricted) numbers (restricted)|sources Platform/myT (after hours)/Direct call|hours 08:30-16:30|doctor true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('FC-06', 'The coordinator assigns the SFR; Sales sorts the case but cannot pick the SFR', async () => {
    const pf = await E('platform'), sales = await E('sales'), co = await E('coordinator'), log = [];
    const r = await pf('POST', '/api/intake', base());
    log.push('sales picks SFR ' + await code(sales('POST', '/api/cases/' + r.id + '/sort', { client_type: 'Invoice', sfr_id: 'E13' })));
    log.push('sales sorts ' + await code(sales('POST', '/api/cases/' + r.id + '/sort', { client_type: 'Invoice' })));
    log.push('sales assigns ' + await code(sales('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' })));
    const n = DB().one("SELECT COUNT(*) n FROM notifications WHERE title=? AND user_id='U-coordinator'", 'SFR to assign — ' + r.id).n; log.push('coordinator alerted ' + (n > 0));
    log.push('coordinator assigns ' + await code(co('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' })));
    const s = await co('GET', '/api/cases/' + r.id + '/intake'); log.push('sfr ' + (s.sfr && s.sfr.id) + ' ' + s.intake_status);
    log.push('activate ' + await code(sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    const want = 'sales picks SFR FORBIDDEN|sales sorts ok|sales assigns FORBIDDEN|coordinator alerted true|coordinator assigns ok|sfr E13 Assigned|activate ok';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
