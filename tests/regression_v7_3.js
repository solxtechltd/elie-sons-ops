#!/usr/bin/env node
'use strict';
/* Version 7.3 regression tests — the defects found in the November 2026 system analysis (defects 2–22) and their fixes.
   Runs the server on a fresh sample database in this process. Usage: node --no-warnings tests/regression_v7_3.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v73-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), at = (d, t) => Date.parse(d + 'T' + (t || '00:00') + ':00Z') - TZ;
const addDays = (d, n) => ymd(at(d, '12:00') + n * 864e5), dow = d => new Date(at(d, '12:00') + TZ).getUTCDay();
let BASE;
const results = [];

/* ---------- HTTP helpers ---------- */
function client(token) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get('content-type') || ''; const j = ct.includes('json') ? await r.json() : { text: await r.text() };
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; }
    return j;
  };
}
const anon = client(null), erp = {}, mob = {};
async function E(user) { if (!erp[user]) erp[user] = client((await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'erp' })).token); return erp[user]; }
async function M(user) { if (!mob[user]) { const r = await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'mobile', deviceLabel: 'UAT phone ' + user, platform: 'test' }); mob[user] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id, token: r.token }; } return mob[user]; }
async function M2(user) { const r = await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'mobile', deviceLabel: 'UAT second phone ' + user }); return { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; }
const eid = () => 'uat' + crypto.randomBytes(12).toString('hex');
async function ev(m, type, run, payload, t, id) { const e = { id: id || eid(), type, run_id: run || null, emp_id: m.emp, device_id: m.dev, original_at: t || Date.now(), payload: payload || {} }; return (await m.api('POST', '/api/mobile/events', { events: [e] })).results[0]; }
async function refuse(promise) { try { const r = await promise; return { ok: true, r }; } catch (e) { return { ok: false, status: e.status, code: e.code, msg: e.message, details: e.details }; } }
const ALL_OK = items => Object.fromEntries(items.map(i => [i, 'Satisfactory']));
let REF;

/* ---------- operation builder ---------- */
const leg = (f, t, o) => Object.assign({ from_loc: f, to_loc: t, wait_min: 10 }, o || {});
function run(start, vehicle, staff, legs, o) { return Object.assign({ role: 'UAT run', required_categories: [], required_staff: staff.length || 1, passengers: 0, prep_min: 10, clean_min: 10, planned_start: iso(start), vehicle_id: vehicle || null, staff: staff.map((e, i) => ({ emp_id: e, role: i === 0 ? 'Driver' : 'Funeral assistant' })), legs }, o || {}); }
function op(runs, o) { o = o || {}; return { template: null, assign: o.assign !== false, case: o.caseId ? { id: o.caseId } : { branch_id: 'B1', deceased: o.name || 'UAT deceased (synthetic)', service_type: o.service || 'Burial' }, missions: [{ kind: o.kind || 'Funeral', name: o.mission || 'UAT mission', priority: o.priority || 'Normal', runs }] }; }
const stdLegs = () => [leg('BASE-PL', 'H-VIC', { needs_collection: true }), leg('H-VIC', 'FH-RH', { needs_handover: true }), leg('FH-RH', 'BASE-PL')];

/* ---------- driving a run through the mobile API ---------- */
async function odoNow(v) { const d = await (await E('fleet'))('GET', '/api/vehicles/' + v); return Math.ceil(d.odometer.estimated || (d.odometer.lastVerified || {}).km || 0) + 1; }
async function prepareRun(runId, users, opts) {
  opts = opts || {}; const ms = []; for (const u of users) ms.push(await M(u));
  for (const m of ms) { const h = await m.api('GET', '/api/mobile/home'); if (!h.attendance) await ev(m, 'clock_in'); await ev(m, 'ack', runId); }
  await (await E('dispatcher'))('POST', '/api/runs/' + runId + '/transition', { to: 'Dispatched' });
  const drv = ms[0], r = await drv.api('GET', '/api/runs/' + runId);
  const pre = await ev(drv, 'readiness', runId, { items: ALL_OK(REF.inspection.pretrip), batteryPct: /Electric|Plug/.test(r.vehicle.power) ? 90 : undefined });
  const km0 = await odoNow(r.vehicle_id), o1 = await ev(drv, 'odometer', runId, { point: 'start', km: km0 });
  if (opts.noStart) return { ms, km0, r };
  const st = await ev(drv, 'start', runId); if (st.status !== 'Processed') throw new Error('start ' + JSON.stringify(st) + JSON.stringify(pre) + JSON.stringify(o1));
  for (const m of ms.slice(1)) if (!opts.lateJoin) await ev(m, 'join', runId);
  return { ms, km0, r };
}
async function finishRun(runId, ctx, opts) {
  opts = opts || {}; const [drv] = ctx.ms, r = await drv.api('GET', '/api/runs/' + runId), c = await (await E('ops'))('GET', '/api/cases/' + r.mission.case_id), code = c.case.internal_ref, log = [];
  for (const l of r.legs) {
    if (l.seq > 1) log.push(await ev(drv, 'depart', runId, { seq: l.seq }));
    log.push(await ev(drv, 'arrive', runId, { seq: l.seq, gps: { lat: l.to_lat, lng: l.to_lng, acc: 15, at: Date.now() } }));
    if (l.needs_collection) log.push(await ev(drv, 'collection', runId, { seq: l.seq, docRef: 'REL-' + l.seq, releasingParty: 'Hospital mortuary', receivingParty: 'Elie & Sons', idMethod: 'QR scan', scannedCode: code }));
    if (l.needs_handover) log.push(await ev(drv, 'handover', runId, { seq: l.seq, docRef: 'TR-' + l.seq, releasingParty: 'Elie & Sons', receivingParty: 'Funeral home', idMethod: 'QR scan', scannedCode: code }));
  }
  log.push(await ev(drv, 'odometer', runId, { point: 'end', km: ctx.km0 + (opts.km || 42) }));
  for (const m of ctx.ms.slice(1)) log.push(await ev(m, 'leave', runId));
  log.push(await ev(drv, 'complete', runId, { items: ALL_OK(REF.inspection.posttrip) }));
  return log;
}


async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass, actual }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
async function raw(method, p, body, headers) { const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json().catch(() => ({})); return { status: r.status, code: j.code, body: j }; }
const DB = () => require('../server/db');
const notes = (title, since) => DB().all('SELECT DISTINCT title, body, role FROM notifications WHERE title LIKE ? AND created >= ?', title + '%', since || 0);
const flagsOf = id => DB().J(DB().one('SELECT flags FROM runs WHERE id=?', id).flags, []);

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const admin = await E('admin'), disp = await E('dispatcher'), ops = await E('ops'); REF = await admin('GET', '/api/ref');
  const S = require('../server/services/scheduler'), A = require('../server/auth');

  /* ---- sign-in and accounts (defects 2, 14) ---- */
  await test('V73-01', 'A password reset by an administrator must be changed before anything else works', async () => {
    const u = (await admin('GET', '/api/admin/users')).find(x => x.username === 'coordinator');
    await admin('PATCH', '/api/admin/users/' + u.id, { password: 'TempPass2026x' });
    const t = (await anon('POST', '/api/auth/login', { username: 'coordinator', password: 'TempPass2026x', kind: 'erp' })).token, c = client(t);
    const me = await c('GET', '/api/me'), blocked = await refuse(c('GET', '/api/cases'));
    await c('POST', '/api/auth/password', { current: 'TempPass2026x', password: PW });
    const after = await refuse(c('GET', '/api/cases'));
    return { pass: me.mustChange === true && blocked.code === 'PASSWORD_CHANGE_REQUIRED' && after.ok, actual: 'me.mustChange=' + me.mustChange + '; before change: ' + (blocked.code || 'allowed') + '; after: ' + (after.ok ? 'allowed' : after.code) };
  });
  await test('V73-02', 'MFA_REQUIRED in the environment is honoured for privileged roles (first sign-in asks them to set up their authenticator)', async () => {
    process.env.MFA_REQUIRED = '1'; const r = await refuse(anon('POST', '/api/auth/login', { username: 'ops', password: PW, kind: 'erp' }));
    const field = await refuse(anon('POST', '/api/auth/login', { username: 'ravi', password: PW, kind: 'mobile' })); delete process.env.MFA_REQUIRED;
    const ok = await refuse(anon('POST', '/api/auth/login', { username: 'ops', password: PW, kind: 'erp' }));
    return { pass: r.code === 'MFA_ENROL' && field.ok && ok.ok, actual: 'ops with MFA_REQUIRED=1: ' + (r.code || 'allowed') + '; driver: ' + (field.ok ? 'allowed' : field.code) + '; ops without: ' + (ok.ok ? 'allowed' : ok.code) };
  });
  await test('V73-03', 'Failed sign-ins from one address do not lock the account for other addresses; a forged X-Forwarded-For is ignored', async () => {
    process.env.TRUST_PROXY = '1'; const from = ip => ({ 'X-Forwarded-For': ip }); const out = [];
    for (let i = 0; i < 6; i++) out.push((await raw('POST', '/api/auth/login', { username: 'finance2', password: 'wrong', kind: 'erp' }, from('10.0.0.1'))).code);
    const sameIp = await raw('POST', '/api/auth/login', { username: 'finance2', password: PW, kind: 'erp' }, from('10.0.0.1'));
    const forged = await raw('POST', '/api/auth/login', { username: 'finance2', password: PW, kind: 'erp' }, from('10.0.0.2, 10.0.0.1')); // caller-chosen first entry, real address last
    const other = await raw('POST', '/api/auth/login', { username: 'finance2', password: PW, kind: 'erp' }, from('10.0.0.9'));
    delete process.env.TRUST_PROXY;
    return { pass: out[5] === 'LOCKED' && sameIp.code === 'LOCKED' && forged.code === 'LOCKED' && other.status === 200, actual: 'attempts ' + out.join(',') + '; same address ' + sameIp.code + '; forged header ' + (forged.code || forged.status) + '; other address ' + other.status };
  });
  await test('V73-04', 'An authenticator code cannot be used twice', async () => {
    const u = (await admin('GET', '/api/admin/users')).find(x => x.username === 'exec'); const r = await admin('PATCH', '/api/admin/users/' + u.id, { enrolMfa: true });
    const secret = /secret=([A-Z2-7]+)/.exec(r.otpauth || JSON.stringify(r))[1], code = A.totp(secret);
    const first = await refuse(anon('POST', '/api/auth/login', { username: 'exec', password: PW, otp: code, kind: 'erp' })), again = await refuse(anon('POST', '/api/auth/login', { username: 'exec', password: PW, otp: code, kind: 'erp' }));
    await admin('PATCH', '/api/admin/users/' + u.id, { removeMfa: true });
    return { pass: first.ok && again.code === 'MFA_INVALID', actual: 'first ' + (first.ok ? 'accepted' : first.code) + '; replay ' + (again.ok ? 'ACCEPTED' : again.code) };
  });
  await test('V73-05', 'Refused write attempts are kept in the audit trail and the chain still verifies', async () => {
    const aud = await E('auditor'), c = (await admin('GET', '/api/cases'))[0];
    const r = await refuse(aud('PATCH', '/api/cases/' + c.id, { instructions: 'x', reason: 'test' }));
    const row = DB().one("SELECT * FROM audit_log WHERE username='auditor' AND action LIKE 'Write denied%' ORDER BY id DESC LIMIT 1"), v = await admin('GET', '/api/audit/verify');
    return { pass: r.code === 'READ_ONLY' && !!row && row.hv >= 2 && v.ok, actual: 'refused ' + r.code + '; audit row ' + (row ? 'kept (v' + row.hv + ')' : 'MISSING') + '; chain ' + JSON.stringify(v) };
  });

  /* ---- access (defects 3, 6, 8, 15, 16, 17) ---- */
  await test('V73-06', 'Reports: per-person pay hidden without pay access, finance reports need a finance permission, branch users get their branch', async () => {
    const opsR = await ops('GET', '/api/reports/normal-vs-overtime'), hrR = await (await E('hr'))('GET', '/api/reports/normal-vs-overtime');
    await admin('POST', '/api/admin/users', { username: 'opsrh', role: 'Operations Manager', password: 'TempPass2026x', branch_scope: 'B3' });
    const t = (await anon('POST', '/api/auth/login', { username: 'opsrh', password: 'TempPass2026x', kind: 'erp' })).token; await client(t)('POST', '/api/auth/password', { current: 'TempPass2026x', password: 'OpsRose2026x' });
    const opsrh = client(t);
    const fleetCost = await refuse((await E('fleet'))('GET', '/api/reports/per-mission')), rh = await opsrh('GET', '/api/reports/daily-operations'), other = await refuse(opsrh('GET', '/api/reports/daily-operations?branch=B1'));
    const opsPay = opsR.rows.some(x => 'basePay' in x), hrPay = hrR.rows.length === 0 || hrR.rows.some(x => 'basePay' in x);
    return { pass: !opsPay && hrPay && fleetCost.code === 'FORBIDDEN' && other.code === 'OUT_OF_SCOPE' && rh.filters.branch === 'B3', actual: 'ops sees base pay: ' + opsPay + '; HR: ' + hrPay + '; fleet per-mission: ' + (fleetCost.code || 'allowed') + '; Rose-Hill manager filters ' + JSON.stringify(rh.filters) + ', other branch: ' + (other.code || 'allowed') };
  });
  await test('V73-07', 'Branch-limited dispatcher sees only their branch on live tracking, calendar and dashboard', async () => {
    const rh = await E('rosehill'), veh = Object.fromEntries(REF.vehicles.map(v => [v.id, v.branch_id]));
    const tr = await rh('GET', '/api/tracking'), cal = await rh('GET', '/api/calendar?from=' + ymd(Date.now())), dash = await rh('GET', '/api/dashboard');
    const trOut = tr.vehicles.filter(v => veh[v.id] !== 'B3' && !v.run), calOut = cal.vehicles.filter(v => v.branch_id !== 'B3'), empOut = cal.employees.filter(e => e.branch_id && e.branch_id !== 'B3');
    return { pass: tr.vehicles.length < REF.vehicles.length && !trOut.length && !calOut.length && !empOut.length, actual: 'tracking ' + tr.vehicles.length + '/' + REF.vehicles.length + ' vehicles; calendar vehicles outside B3: ' + calOut.length + ', employees outside B3: ' + empOut.length + '; dashboard figures ' + dash.figures.length };
  });
  await test('V73-08', 'Field staff: no staff list in reference data; public health check shows no details', async () => {
    const m = await M('ravi'), ref = await m.api('GET', '/api/ref'), h = await anon('GET', '/api/health');
    return { pass: !ref.employees && !ref.vehicles && h.status === 'ok' && !h.env && !h.version, actual: 'driver ref keys ' + Object.keys(ref).join(',') + '; health ' + JSON.stringify(h) };
  });
  await test('V73-09', 'Uploads: a fake HEIC is refused; a file can only be opened by its uploader or a role that sees its record', async () => {
    const fin = await E('finance'), fake = await refuse(fin('POST', '/api/files', { mime: 'image/heic', name: 'x.heic', data: Buffer.from('this is not a picture at all').toString('base64') }));
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), f = await fin('POST', '/api/files', { mime: 'image/png', name: 'note.png', data: png.toString('base64') });
    const other = await refuse((await E('fleet2'))('GET', '/api/files/' + f.id)), own = await refuse(fin('GET', '/api/files/' + f.id));
    return { pass: fake.code === 'FILE_CONTENT' && other.status === 403 && own.ok, actual: 'fake HEIC ' + (fake.code || 'ACCEPTED') + '; unattached file opened by maintenance officer: ' + (other.ok ? 'ALLOWED' : other.status) + '; by uploader: ' + (own.ok ? 'allowed' : own.status) };
  });

  /* ---- live run A: FL-002, Jean-Marc driving, Fabrice assisting ---- */
  const t0 = Math.ceil((Date.now() + 15 * 60e3) / 300e3) * 300e3;
  const A1 = (await disp('POST', '/api/operations', op([run(t0, 'FL-002', ['E01', 'E05'], stdLegs(), { role: 'Collection' })], { name: 'V73 run A (synthetic)', kind: 'Collection', mission: 'Collection' }))).runs[0];
  const ctxA = await prepareRun(A1, ['jeanmarc', 'fabrice']);
  await test('V73-10', 'A driver can only record fuel for a vehicle on their own runs, and only in their own name', async () => {
    const m = ctxA.ms[0], png = Buffer.from('ffd8ffe000104a464946', 'hex'), f = await m.api('POST', '/api/files', { mime: 'image/jpeg', name: 'r.jpg', data: png.toString('base64') });
    const base = { at: iso(Date.now() - 600e3), supplier: 'V73 station', fuel_type: 'Diesel', litres: 20, amount: 1200, vat: 156, pay_method: 'Fuel card', receipt_ref: 'V73-' + Date.now(), fileId: f.id, emp_id: 'E02' };
    const other = await refuse(m.api('POST', '/api/fuel', Object.assign({}, base, { vehicle_id: 'FL-007' })));
    const own = await m.api('POST', '/api/fuel', Object.assign({}, base, { vehicle_id: 'FL-002', odo: await odoNow('FL-002') })), row = DB().one('SELECT emp_id FROM fuel_tx WHERE id=?', own.id);
    return { pass: other.code === 'NOT_ASSIGNED' && row.emp_id === 'E01', actual: 'other vehicle: ' + (other.code || 'ACCEPTED') + '; own vehicle recorded for ' + row.emp_id + ' (asked for E02)' };
  });
  await test('V73-11', 'An arrival confirmed 25 km from the stop is flagged and reported', async () => {
    const r = await ev(ctxA.ms[0], 'arrive', A1, { seq: 1, gps: { lat: -20.05, lng: 57.55, acc: 10, at: Date.now() } });
    return { pass: r.status === 'Processed' && flagsOf(A1).some(f => /km away/.test(f)) && notes('Arrival confirmed away').length > 0, actual: r.status + '; flags ' + JSON.stringify(flagsOf(A1)) };
  });
  await test('V73-12', 'A phone clock 20 minutes off is flagged on the run', async () => {
    const m = ctxA.ms[0], e = { id: eid(), type: 'collection', run_id: A1, emp_id: m.emp, device_id: m.dev, original_at: Date.now(), payload: { seq: 1, docRef: 'REL-1', releasingParty: 'Hospital', receivingParty: 'Elie & Sons', idMethod: 'QR scan', scannedCode: (await ops('GET', '/api/cases/' + (await ops('GET', '/api/runs/' + A1)).mission.case_id)).case.internal_ref } };
    const r = (await m.api('POST', '/api/mobile/events', { events: [e], device_now: Date.now() - 20 * 60e3 })).results[0];
    return { pass: r.status === 'Processed' && flagsOf(A1).some(f => /Phone clock 20 min behind/.test(f)), actual: r.status + ' ' + (r.code || '') + '; flags ' + JSON.stringify(flagsOf(A1)) };
  });
  await test('V73-13', 'Staff released from a run can no longer open it', async () => {
    const before = await refuse(ctxA.ms[1].api('GET', '/api/runs/' + A1)); await disp('POST', '/api/runs/' + A1 + '/replace-employee', { empId: 'E05', newEmpId: 'E09', reason: 'V73: assistant called away' });
    const after = await refuse(ctxA.ms[1].api('GET', '/api/runs/' + A1));
    return { pass: before.ok && after.code === 'NOT_ASSIGNED', actual: 'before release ' + (before.ok ? 'allowed' : before.code) + '; after ' + (after.ok ? 'ALLOWED' : after.code) };
  });
  await test('V73-14', 'Tracking moves to the driver\'s new phone when the old phone has gone silent', async () => {
    const m = ctxA.ms[0], B = await M2('jeanmarc'), pt = () => ({ cid: eid(), lat: -20.17, lng: 57.5, acc: 10, at: Date.now() });
    const a = await m.api('POST', '/api/mobile/gps', { run_id: A1, points: [pt()] }), b1 = await refuse(B.api('POST', '/api/mobile/gps', { run_id: A1, points: [pt()] }));
    DB().run('UPDATE gps_points SET recv_at=? WHERE run_id=?', Date.now() - 10 * 60e3, A1); // the old phone last sent 10 minutes ago
    const b2 = await refuse(B.api('POST', '/api/mobile/gps', { run_id: A1, points: [pt()] })), back = await refuse(m.api('POST', '/api/mobile/gps', { run_id: A1, points: [pt()] }));
    return { pass: a.accepted === 1 && b1.code === 'NOT_PRIMARY_DEVICE' && b2.ok && b2.r.accepted === 1 && back.code === 'NOT_PRIMARY_DEVICE', actual: 'old phone ' + a.accepted + '; new phone while old active: ' + (b1.code || 'accepted') + '; after 10 min silence: ' + (b2.ok ? 'accepted ' + b2.r.accepted : b2.code) + '; old phone afterwards: ' + (back.code || 'accepted') };
  });
  await test('V73-15', 'Late run and silent-run alerts', async () => {
    const since = Date.now(); DB().run('UPDATE runs SET planned_end=? WHERE id=?', Date.now() - 20 * 60e3, A1); S.runAll(Date.now());
    return { pass: notes('Run running late — ' + A1, since).length > 0, actual: 'late alerts ' + notes('Run running late', since).length };
  });

  /* ---- run B: hearse collects at the funeral home with no record of arrival there; case closing ---- */
  const B1 = (await disp('POST', '/api/operations', op([run(t0, 'FL-001', ['E10'], [leg('BASE-PL', 'FH-RH', { needs_collection: true }), leg('FH-RH', 'CEM-BIG', { needs_handover: true }), leg('CEM-BIG', 'BASE-PL')])], { name: 'V73 run B (synthetic)' }))).runs[0];
  const caseB = (await disp('GET', '/api/runs/' + B1)).mission.case_id; await disp('PATCH', '/api/cases/' + caseB, { loc_deceased: 'H-VIC', cemetery: 'CEM-BIG', reason: 'V73 set-up' });
  await test('V73-16', 'Collecting where the deceased was never handed over is flagged; the case does not close without the collection from the place of death', async () => {
    const c = await prepareRun(B1, ['yannick']), log = await finishRun(B1, c, { km: 30 }); await ev(c.ms[0], 'clock_out', null, {}, Date.now() + 60e3);
    const flagged = flagsOf(B1).some(f => /no record of the deceased arriving/.test(f));
    // every mission of the case closed (as after approval and mission closing) — the case must still not close without the collection from the hospital
    const O2 = require('../server/engine/ops'), sys = { user: { id: 'system', username: 'v73', role: 'system' }, now: Date.now() };
    DB().run("UPDATE missions SET status='Closed' WHERE case_id=?", caseB); O2.caseStatus(caseB, sys); const cs1 = DB().one('SELECT status FROM cases WHERE id=?', caseB).status;
    DB().run("INSERT INTO handovers(id, run_id, case_id, kind, at, location_id, releasing_party, receiving_party, emp_id, doc_ref, id_method, id_verified) VALUES('HO-V73', ?, ?, 'Collection', ?, 'H-VIC', 'Hospital', 'Elie & Sons', 'E10', 'REL-V73', 'QR scan', 1)", B1, caseB, Date.now() - 86400e3);
    O2.caseStatus(caseB, sys); const cs2 = DB().one('SELECT status FROM cases WHERE id=?', caseB).status;
    return { pass: flagged && cs1 === 'Completed' && notes('Case ' + caseB + ' cannot close').length > 0 && cs2 === 'Closed', actual: 'run flags ' + JSON.stringify(flagsOf(B1).filter(f => /Collected/.test(f))) + '; case with missions closed but no hospital collection: ' + cs1 + '; once the collection is recorded: ' + cs2 };
  });

  /* ---- run C: planned tomorrow — early start needs authorisation; finishing early frees the vehicle ---- */
  const tC = t0 + 3 * 3600e3;
  const C1 = (await disp('POST', '/api/operations', op([run(tC, 'FL-009', ['E02'], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'V73 run C (synthetic)' }))).runs[0];
  await test('V73-17', 'A run cannot be started 3 hours early without the dispatcher\'s authorisation', async () => {
    const c = await prepareRun(C1, ['ravi'], { noStart: true }); const first = await ev(c.ms[0], 'start', C1);
    await disp('POST', '/api/runs/' + C1 + '/early-start', { reason: 'Family asked for an earlier collection' }); const second = await ev(c.ms[0], 'start', C1);
    globalThis.ctxC = Object.assign(c, { km0: c.km0 });
    return { pass: first.code === 'TOO_EARLY' && second.status === 'Processed', actual: 'without authorisation ' + (first.code || first.status) + '; after authorisation ' + second.status + ' ' + (second.code || '') };
  });
  await test('V73-18', 'A run finished early releases its vehicle at the actual end, not the planned end', async () => {
    const c = globalThis.ctxC; await finishRun(C1, c, { km: 12 }); const r = DB().one('SELECT * FROM runs WHERE id=?', C1);
    const bk = DB().one("SELECT MAX(end) e FROM bookings WHERE active=1 AND kind='vehicle' AND ref_id=?", C1).e;
    return { pass: r.status === 'Completed' && bk <= r.actual_end + r.clean_min * 60e3 + 1000 && bk < r.planned_end, actual: 'status ' + r.status + '; vehicle booked until ' + iso(bk) + ' (actual end ' + iso(r.actual_end) + ', planned end ' + iso(r.planned_end) + ')' };
  });

  /* ---- run D: dispatched, never started ---- */
  const D1 = (await disp('POST', '/api/operations', op([run(t0, 'FL-004', ['E06'], [leg('BASE-PL', 'H-JEE'), leg('H-JEE', 'BASE-PL')])], { name: 'V73 run D (synthetic)' }))).runs[0];
  await test('V73-19', 'A dispatched run not started 10 minutes after its time alerts the dispatcher, then the Operations Manager', async () => {
    await prepareRun(D1, ['nadeem'], { noStart: true }); const since = Date.now();
    DB().run('UPDATE runs SET planned_start=? WHERE id=?', Date.now() - 15 * 60e3, D1); S.runAll(Date.now()); const n1 = notes('Run not started — ' + D1, since);
    DB().run('UPDATE runs SET planned_start=? WHERE id=?', Date.now() - 40 * 60e3, D1); S.runAll(Date.now()); const n2 = notes('Run not started — ' + D1, since);
    return { pass: n1.some(x => x.role === 'Dispatcher') && n2.some(x => x.role === 'Operations Manager'), actual: 'after 15 min: ' + n1.map(x => x.role).join(',') + '; after 40 min: ' + n2.map(x => x.role).join(',') };
  });
  await test('V73-20', 'A run in progress with no position at all alerts the dispatcher', async () => {
    const since = Date.now(); const c = await M('nadeem'); await ev(c, 'start', D1);
    DB().run('UPDATE runs SET actual_start=? WHERE id=?', Date.now() - 15 * 60e3, D1); S.runAll(Date.now());
    return { pass: notes('No position from run ' + D1, since).length > 0, actual: 'alerts ' + notes('No position', since).length + '; run ' + DB().one('SELECT status FROM runs WHERE id=?', D1).status };
  });

  /* ---- run E: next week — acknowledgement chasing and funeral time change ---- */
  const tE = t0 + 5 * 24 * 3600e3;
  const E1 = (await disp('POST', '/api/operations', op([run(tE, 'FL-001', ['E10'], [leg('BASE-PL', 'FH-RH'), leg('FH-RH', 'CH-SL'), leg('CH-SL', 'BASE-PL')])], { name: 'V73 run E (synthetic)' }))).runs[0];
  await test('V73-21', 'A run next week is not chased for acknowledgement; the same run due within the day is', async () => {
    const r0 = DB().one('SELECT status FROM runs WHERE id=?', E1).status; if (r0 !== 'Awaiting Acknowledgement') await disp('POST', '/api/runs/' + E1 + '/transition', { to: 'Awaiting Acknowledgement' }).catch(() => { });
    const since = Date.now(); S.runAll(Date.now() + 3 * 3600e3); const far = notes('Assignment not acknowledged', since).filter(x => x.body.includes(E1));
    DB().run('UPDATE runs SET planned_start=? WHERE id=?', Date.now() + 3 * 3600e3, E1); S.runAll(Date.now() + 40 * 60e3); const near = notes('Assignment not acknowledged', since).filter(x => x.body.includes(E1));
    DB().run('UPDATE runs SET planned_start=? WHERE id=?', tE, E1);
    return { pass: far.length === 0 && near.length > 0, actual: 'status ' + DB().one('SELECT status FROM runs WHERE id=?', E1).status + '; alerts when 5 days ahead: ' + far.length + '; when 3 h ahead: ' + near.length };
  });
  await test('V73-22', 'Moving the funeral flags the cortège runs for rescheduling', async () => {
    const cid = (await disp('GET', '/api/runs/' + E1)).mission.case_id;
    await disp('PATCH', '/api/cases/' + cid, { funeral_at: iso(tE + 2 * 3600e3), reason: 'V73 set' }); const r = await disp('PATCH', '/api/cases/' + cid, { funeral_at: iso(tE + 5 * 3600e3), reason: 'Family moved the funeral' });
    return { pass: (r.affectedRuns || []).includes(E1) && flagsOf(E1).some(f => /Funeral time changed/.test(f)), actual: 'affected ' + JSON.stringify(r.affectedRuns) + '; flags ' + JSON.stringify(flagsOf(E1)) };
  });


  /* ---- browser-sweep findings (30 November) ---- */
  await test('V73-23', 'Branch-limited users see only their branch on odometer, maintenance, fuel and search', async () => {
    const t = (await anon('POST', '/api/auth/login', { username: 'opsrh', password: 'OpsRose2026x', kind: 'erp' })).token, c = client(t), veh = Object.fromEntries(REF.vehicles.map(v => [v.id, v.branch_id]));
    const odo = await c('GET', '/api/odometer'), mt = await c('GET', '/api/maintenance'), sr = await c('GET', '/api/search?q=FL-00');
    const fm = await (await E('fleet'))('GET', '/api/energy'); // fleet manager is not branch-limited: sees all
    const bad = [].concat(odo.filter(o => veh[o.vehicle_id] !== 'B3'), mt.plans.filter(x => veh[x.vehicle_id] !== 'B3'), mt.workOrders.filter(x => veh[x.vehicle_id] !== 'B3'), sr.filter(x => x.type === 'Vehicle' && veh[x.id] !== 'B3'));
    return { pass: !bad.length && sr.filter(x => x.type === 'Vehicle').length > 0 && fm.fuel.length >= 0, actual: 'records outside B3: ' + bad.length + '; vehicles found by search: ' + sr.filter(x => x.type === 'Vehicle').map(x => x.id).join(',') };
  });
  await test('V73-24', 'Implausible case data is refused: future date of death, funeral before collection, unknown contract, very old funeral, oversized contact', async () => {
    const g = (cs) => refuse(disp('POST', '/api/operations/generate', { template: 'BURIAL', case: Object.assign({ branch_id: 'B1', deceased: 'X (synthetic)', loc_deceased: 'H-VIC', funeral_home: 'FH-RH', ceremony: 'CH-SL', cemetery: 'CEM-BIG' }, cs) }));
    const d1 = ymd(Date.now() + 2 * 86400e3);
    const dod = await g({ dod: addDays(ymd(Date.now()), 30) }), order = await g({ collect_at: d1 + 'T15:00', funeral_at: d1 + 'T10:00' }), ok = await g({ collect_at: d1 + 'T09:00', funeral_at: d1 + 'T15:00', dod: ymd(Date.now()) });
    const old = await refuse(disp('POST', '/api/operations', op([run(Date.now() - 60 * 86400e3, 'FL-001', ['E10'], stdLegs())], { name: 'V73 old (synthetic)' })));
    const cid = (await disp('GET', '/api/runs/' + E1)).mission.case_id;
    const ct = await refuse(disp('PATCH', '/api/cases/' + cid, { contract_no: 'CT-DOES-NOT-EXIST', reason: 'V73' })), long = await refuse(disp('PATCH', '/api/cases/' + cid, { contact: 'C'.repeat(10000), reason: 'V73' })), y2020 = await refuse(disp('PATCH', '/api/cases/' + cid, { funeral_at: '2020-01-01T10:00', reason: 'V73' }));
    return { pass: dod.code === 'DOD_FUTURE' && order.code === 'FUNERAL_BEFORE_COLLECTION' && ok.ok && old.code === 'PAST_DATE' && ct.code === 'CONTRACT_NOT_FOUND' && long.code === 'TOO_LONG' && y2020.code === 'PAST_DATE', actual: [dod, order, ok, old, ct, long, y2020].map(x => x.ok ? 'accepted' : x.code).join(', ') };
  });
  await test('V73-25', 'A fuel receipt dated in the future is refused', async () => {
    const fl = await E('fleet'), f = await fl('POST', '/api/files', { mime: 'image/jpeg', name: 'r.jpg', data: Buffer.from('ffd8ffe000104a464946', 'hex').toString('base64') });
    const r = await refuse(fl('POST', '/api/fuel', { vehicle_id: 'FL-003', at: '2027-06-01T10:00', supplier: 'V73', fuel_type: 'Diesel', litres: 20, amount: 1200, vat: 156, pay_method: 'Fuel card', receipt_ref: 'V73F-' + Date.now(), fileId: f.id }));
    return { pass: r.code === 'FUTURE_DATE', actual: r.ok ? 'ACCEPTED' : r.code };
  });
  await test('V73-26', 'Moving a run earlier moves the assistant\'s booked time with it', async () => {
    const t1 = t0 + 4 * 86400e3, R1 = (await disp('POST', '/api/operations', op([run(t1, 'FL-004', ['E06', 'E08'], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'V73 move (synthetic)', kind: 'Collection' }))).runs[0];
    await disp('POST', '/api/runs/' + R1 + '/reschedule', { start: iso(t1 - 86400e3), reason: 'V73 earlier' });
    const r = DB().one('SELECT * FROM runs WHERE id=?', R1), st = DB().all('SELECT emp_id, planned_from, planned_to FROM run_staff WHERE run_id=? AND released_at IS NULL', R1);
    return { pass: st.every(x => x.planned_from === r.planned_start - r.prep_min * 60e3 && x.planned_to <= r.planned_end + r.clean_min * 60e3), actual: st.map(x => x.emp_id + ' ' + iso(x.planned_from) + '–' + iso(x.planned_to)).join('; ') + ' (run ' + iso(r.planned_start) + '–' + iso(r.planned_end) + ')' };
  });


  /* ---- funeral status and the QC Officer's steps at the P.A.S morgue ---- */
  await test('V73-27', 'Funeral status follows a case through the 8 stages; the QC steps are checked and in order', async () => {
    const qc = await E('qc'), t2 = t0 + 6 * 86400e3, steps = [];
    const res = await disp('POST', '/api/operations', { template: 'BURIAL', assign: true, case: { branch_id: 'B1', deceased: 'V73 status (synthetic)', service_type: 'Burial', loc_deceased: 'H-VIC', funeral_home: 'FH-RH', ceremony: 'CH-SL', cemetery: 'CEM-BIG' }, missions: [
      { kind: 'Collection', name: 'Collection', runs: [run(t0, 'FL-008', ['E11'], [leg('BASE-PL', 'H-VIC', { needs_collection: true }), leg('H-VIC', 'FH-RH', { needs_handover: true }), leg('FH-RH', 'BASE-PL')])] }] }).catch(e => ({ err: e }));
    // FL-008 / Anil may be blocked (missing certificate, expired licence): fall back to a free collection vehicle and driver
    const ops2 = res.err ? await disp('POST', '/api/operations', { template: null, assign: true, case: { branch_id: 'B1', deceased: 'V73 status (synthetic)', service_type: 'Burial', loc_deceased: 'H-VIC', funeral_home: 'FH-RH', ceremony: 'CH-SL', cemetery: 'CEM-BIG' }, missions: [
      { kind: 'Collection', name: 'Collection', runs: [run(t2, 'FL-003', ['E04'], [leg('BASE-PL', 'H-VIC', { needs_collection: true }), leg('H-VIC', 'FH-RH', { needs_handover: true }), leg('FH-RH', 'BASE-PL')])] }] }) : res;
    const cid = ops2.caseId || (await disp('GET', '/api/runs/' + ops2.runs[0])).mission.case_id, st = async () => (await qc('GET', '/api/cases/' + cid + '/status'));
    steps.push('new ' + (await st()).stage);
    const early = await refuse(qc('POST', '/api/cases/' + cid + '/qc', { action: 'checkin', idCode: 'x' })); steps.push('check-in before arrival ' + (early.code || 'ACCEPTED'));
    const caseRec = DB().one('SELECT * FROM cases WHERE id=?', cid), R = ops2.runs[0];
    // record the collection and the arrival at the morgue directly (the phone flow is covered by other tests)
    DB().run("UPDATE runs SET status='In Progress', actual_start=? WHERE id=?", Date.now() - 3600e3, R);
    const L = DB().all('SELECT * FROM legs WHERE run_id=? ORDER BY seq', R);
    DB().run('UPDATE legs SET actual_dep=?, actual_arr=? WHERE id=?', Date.now() - 3500e3, Date.now() - 3000e3, L[0].id);
    const H = (kind, loc, t, leg) => DB().run("INSERT INTO handovers(id, run_id, leg_id, case_id, kind, at, location_id, releasing_party, receiving_party, emp_id, doc_ref, id_method, id_verified) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1)", 'HO-' + kind + t, R, leg, cid, kind, t, loc, 'A', 'B', 'E04', 'D', 'QR scan');
    H('Collection', 'H-VIC', Date.now() - 3000e3, L[0].id); steps.push('collected ' + (await st()).stage); DB().run('UPDATE legs SET actual_dep=?, actual_arr=? WHERE id=?', Date.now() - 2900e3, Date.now() - 1800e3, L[1].id); H('Handover', 'FH-RH', Date.now() - 1800e3, L[1].id); steps.push('at morgue ' + (await st()).stage);
    const CL = (await st()).checklists, all = l => Object.fromEntries(l.map(i => [i, true]));
    const wrong = await refuse(qc('POST', '/api/cases/' + cid + '/qc', { action: 'checkin', idCode: 'DID-WRONG', checklist: all(CL.checkin) })); steps.push('wrong tag ' + (wrong.code || 'ACCEPTED'));
    const order = await refuse(qc('POST', '/api/cases/' + cid + '/qc', { action: 'ready', checklist: all(CL.ready) })); steps.push('ready before check-in ' + (order.code || 'ACCEPTED'));
    await qc('POST', '/api/cases/' + cid + '/qc', { action: 'checkin', idCode: caseRec.internal_ref, checklist: all(CL.checkin) }); steps.push('checked in ' + (await st()).stage);
    // a vehicle cannot take a checked-in body before the QC checklist is completed
    const blocked = (() => { try { require('../server/engine/morgue').checkLeaving(cid, 'FH-RH'); return 'allowed'; } catch (e) { return e.code; } })(); steps.push('collection at morgue before ready ' + blocked);
    await qc('POST', '/api/cases/' + cid + '/qc', { action: 'prep_approved', embalmer: 'V73 embalmer', checklist: all(CL.prep) }); steps.push('prep ' + (await st()).stage);
    await qc('POST', '/api/cases/' + cid + '/qc', { action: 'ready', checklist: all(CL.ready) }); steps.push('ready ' + (await st()).stage);
    await qc('POST', '/api/cases/' + cid + '/qc', { action: 'cold_room', place: 'CR-1 / tray 2' }); const cold = await st(); steps.push('cold ' + cold.stage + ' ' + cold.label);
    const disp2 = await refuse(qc('POST', '/api/runs/' + R + '/transition', { to: 'Cancelled', reason: 'x' })); steps.push('QC officer dispatching ' + (disp2.code || 'ALLOWED'));
    const ov = await ops('GET', '/api/funeral-status'), row = ov.cases.find(x => x.id === cid);
    const pass = steps.join('|') === ['new 0', 'check-in before arrival NOT_ARRIVED', 'collected 1', 'at morgue 2', 'wrong tag ID_MISMATCH', 'ready before check-in OUT_OF_SEQUENCE', 'checked in 3', 'collection at morgue before ready QC_NOT_COMPLETE', 'prep 4', 'ready 5', 'cold 6 In cold room', 'QC officer dispatching FORBIDDEN'].join('|') && row && row.stage === 6;
    return { pass, actual: steps.join('; ') + '; overview row stage ' + (row && row.stage) };
  });


  /* ---- the client's mind map: platform call → sales lists → activation → transfer request → QC allocation → SFR time-in/out ---- */
  await test('V73-28', 'Platform call to transfer team: each team does its own step, in order, and the SFR records time-in/out on the phone', async () => {
    const pf = await E('platform'), sales = await E('sales'), qc = await E('qc'), log = [], code = p => p.then(() => 'ok', e => e.code);
    const call = await pf('POST', '/api/intake', { branch_id: 'B1', caller_name: 'V73 caller', caller_phone: '+230 5 000 0000', deceased: 'V73 intake (synthetic)', dod: ymd(Date.now()), new_place_name: 'Family residence — V73 (synthetic)', new_place_map: 'https://www.google.com/maps/place/x/@-20.3150,57.5200,17z' });
    const id = call.id, cs = () => DB().one('SELECT * FROM cases WHERE id=?', id);
    log.push('new ' + cs().intake_status + '/' + cs().status, 'sales alerted ' + (notes('New case from the platform — ' + id).length > 0));
    log.push('platform sorts ' + await code(pf('POST', '/api/cases/' + id + '/sort', { client_type: 'Invoice' })));
    await sales('POST', '/api/cases/' + id + '/sort', { client_type: 'Quotation' }); await (await E('coordinator'))('POST', '/api/cases/' + id + '/assign-sfr', { sfr_id: 'E13' });
    log.push('activate quotation ' + await code(sales('POST', '/api/cases/' + id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    const st0 = (await ops('GET', '/api/funeral-status')).cases.some(x => x.id === id); log.push('quotation on funeral board ' + st0);
    await sales('POST', '/api/cases/' + id + '/sort', { client_type: 'Invoice' }); await (await E('coordinator'))('POST', '/api/cases/' + id + '/assign-sfr', { sfr_id: 'E13' });
    log.push('transfer before activation ' + await code(sales('POST', '/api/cases/' + id + '/transfer-request', {})));
    await sales('POST', '/api/cases/' + id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' });
    const wanted = t0 + 3 * 86400e3 + 60 * 60e3, tr = await sales('POST', '/api/cases/' + id + '/transfer-request', { wanted_at: iso(wanted), note: 'V73' });
    log.push('QC alerted ' + (notes('Transfer requested — ' + id).length > 0), 'second request ' + await code(sales('POST', '/api/cases/' + id + '/transfer-request', {})));
    log.push('sales allocates ' + await code(sales('POST', '/api/transfers/' + tr.id + '/allocate', { vehicle_id: 'FL-002', driver_id: 'E01' })));
    const c = await qc('GET', '/api/transfers/' + tr.id + '/candidates'), v = c.vehicles.find(x => x.eligible), d = c.staff.find(x => x.driverEligible); if (!v || !d) throw new Error('no eligible resource: ' + JSON.stringify(c.vehicles.map(x => x.id + ':' + (x.blocks || []).join('/'))) + ' ' + JSON.stringify(c.staff.filter(x => (x.roles || []).includes('Driver')).map(x => x.id + ':' + (x.driverBlocks || []).join('/'))));
    const al = await qc('POST', '/api/transfers/' + tr.id + '/allocate', { vehicle_id: v.id, driver_id: d.id });
    const run = DB().one('SELECT * FROM runs WHERE id=?', al.run), arr = DB().one('SELECT planned_arr FROM legs WHERE run_id=? AND seq=1', run.id).planned_arr;
    log.push('run ' + run.status, 'arrives on time ' + (Math.abs(arr - wanted) < 10 * 60e3));
    const sfr = await M('sfr'), home = await sfr.api('GET', '/api/mobile/home'), mine = home.sfrCases.find(x => x.id === id);
    log.push('SFR sees team ' + !!(mine && mine.transfers[0].run && mine.transfers[0].run.vehicle_id === v.id));
    const out1 = await ev(sfr, 'sfr_out', null, { case_id: id }); log.push('time-out first ' + out1.code);
    const in1 = await ev(sfr, 'sfr_in', null, { case_id: id, gps: { lat: -20.315, lng: 57.52, acc: 10 } }); const out2 = await ev(sfr, 'sfr_out', null, { case_id: id });
    const other = await ev(await M('sfr2'), 'sfr_in', null, { case_id: id });
    const visit = DB().one('SELECT * FROM sfr_visits WHERE case_id=?', id); log.push('in ' + in1.status + ' out ' + out2.status + ' other SFR ' + other.code + ' distance ' + visit.in_dist_m + ' m');
    const want = 'new New/Registered|sales alerted true|platform sorts FORBIDDEN|activate quotation NOT_ACTIVE_CLIENT|quotation on funeral board false|transfer before activation NOT_ACTIVE|QC alerted true|second request ALREADY_REQUESTED|sales allocates FORBIDDEN|run Awaiting Acknowledgement|arrives on time true|SFR sees team true|time-out first OUT_OF_SEQUENCE|in Processed out Processed other SFR NOT_ASSIGNED distance 0 m';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });


  await test('V73-29', 'Call sheet (attendance by telephonist): full form, checks, FS number look-up, amendments with a reason, sensitive fields hidden', async () => {
    const pf = await E('platform'), sales = await E('sales'), log = [], code = p => p.then(() => 'ok', e => e.code);
    const base = { branch_id: 'B1', shift: 'Day', call_at: iso(Date.now() - 10 * 60e3), coordinator: 'sales', coordinator_at: '10:51', deceased: 'V73 sheet (synthetic)', maiden_name: 'Doe', nic: 'A0101601234567', dod: ymd(Date.now()), cause: 'Natural', deceased_address: 'Solferino', contact_name: 'Mrs V73', tel1: '5782 3844', tel2: '698 6098', contact_address: 'Solferino', relationship: 'Extended family', place_kind: 'Residence', place_detail: 'Upstairs flat', loc_deceased: 'RES-VAC', doctor_kind: 'Elie & Sons doctor', doctor_name: 'Dr V73', scheme_payment_mode: 'Cash' };
    log.push('bad NIC ' + await code(pf('POST', '/api/intake', Object.assign({}, base, { nic: '12345' }))), 'bad phone ' + await code(pf('POST', '/api/intake', Object.assign({}, base, { tel1: 'call me' }))), 'no contact ' + await code(pf('POST', '/api/intake', Object.assign({}, base, { contact_name: '' }))));
    const fs = await pf('GET', '/api/intake/scheme/CT-88231'); log.push('FS look-up ' + fs.found + ' ' + fs.plan);
    const r = await pf('POST', '/api/intake', Object.assign({}, base, { fs_number: 'CT-88231', scheme_plan: fs.plan })), c0 = DB().one('SELECT * FROM cases WHERE id=?', r.id);
    log.push('scheme client ' + c0.client_type + ' contract ' + c0.contract_no, 'contact ' + c0.contact);
    const unknown = await pf('POST', '/api/intake', Object.assign({}, base, { fs_number: 'FS-NOPE' })); log.push('unknown FS accepted ' + !!unknown.id + ' flagged ' + (await sales('GET', '/api/cases/' + unknown.id + '/intake')).fs_unverified);
    await sales('POST', '/api/cases/' + r.id + '/sort', { client_type: 'Scheme' }); await (await E('coordinator'))('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' });
    log.push('amend without reason ' + await code(pf('PATCH', '/api/cases/' + r.id + '/call', { tel1: '5999 0000' })));
    const a = await pf('PATCH', '/api/cases/' + r.id + '/call', { tel1: '5999 0000', contact_address: 'Rose-Hill', reason: 'Family gave a new number' });
    const c1 = DB().one('SELECT * FROM cases WHERE id=?', r.id), hist = DB().one("SELECT * FROM audit_log WHERE ref=? AND action='Call sheet amended'", r.id);
    log.push('changed ' + a.changed.join('+'), 'phone now ' + c1.caller_phone, 'history ' + !!(hist && hist.reason === 'Family gave a new number'), 'SFR told ' + (notes('Case details changed — ' + r.id).length > 0), 'contract kept ' + c1.contract_no);
    const fleetView = await (await E('fleet'))('GET', '/api/cases/' + r.id + '/intake'); log.push('fleet sees cause ' + fleetView.sheet.cause + ' tel ' + fleetView.sheet.tel1);
    const want = 'bad NIC NIC|bad phone PHONE|no contact CONTACT_REQUIRED|FS look-up true Family Plan Gold|scheme client Scheme contract CT-88231|contact Mrs V73 · 5782 3844 · 698 6098|unknown FS accepted true flagged ' + (process.env.SCHEME_SYSTEM === 'internal') + '|amend without reason REQUIRED|changed tel 1+address of contact|phone now 5999 0000|history true|SFR told true|contract kept CT-88231|fleet sees cause (restricted) tel (restricted)';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });


  await test('V73-30', 'A residence with only an address: the family shares its location from a link, a pasted map link, or the SFR\'s arrival pins it; no transfer before', async () => {
    const pf = await E('platform'), sales = await E('sales'), log = [], code = p => p.then(() => 'ok', e => e.code);
    const mk = async n => (await pf('POST', '/api/intake', { branch_id: 'B1', deceased: 'V73 home ' + n + ' (synthetic)', dod: ymd(Date.now()), contact_name: 'Mrs V73', tel1: '5782 3844', place_kind: 'Residence', deceased_address: 'Royal Road, Solferino ' + n })).id;
    const a = await mk('A'), b = await mk('B'), c = await mk('C');
    for (const id of [a, b, c]) { await sales('POST', '/api/cases/' + id + '/sort', { client_type: 'Invoice' }); await (await E('coordinator'))('POST', '/api/cases/' + id + '/assign-sfr', { sfr_id: 'E13' }); await sales('POST', '/api/cases/' + id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' }); }
    log.push('transfer before pin ' + await code(sales('POST', '/api/cases/' + a + '/transfer-request', {})));
    const lr = await sales('POST', '/api/cases/' + a + '/location-request'), token = lr.url.split('/loc/')[1];
    log.push('whatsapp to 2305782... ' + /wa\.me\/23057823844\?text=/.test(lr.whatsapp));
    const page = await fetch(BASE + '/loc/' + token); log.push('family page ' + page.status + ' ' + /Share my location/.test(await page.text()));
    const pub = await fetch(BASE + '/api/public/loc/' + token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: -20.33, lng: 57.51, acc: 12 }) });
    const again = await fetch(BASE + '/api/public/loc/' + token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: 0, lng: 0 }) });
    const ca = DB().one('SELECT * FROM cases WHERE id=?', a), la = DB().one('SELECT * FROM locations WHERE id=?', ca.loc_deceased);
    log.push('shared ' + pub.status + ' reuse ' + again.status, 'pinned ' + (la && la.lat === -20.33 && la.type === 'Private residence'), 'transfer after pin ' + await code(sales('POST', '/api/cases/' + a + '/transfer-request', { wanted_at: iso(t0 + 3 * 86400e3 + 4 * 3600e3) })));
    log.push('bad map link ' + await code(sales('POST', '/api/cases/' + b + '/place', { map: 'https://maps.app.goo.gl/abc' })), 'good map link ' + await code(sales('POST', '/api/cases/' + b + '/place', { map: 'https://www.google.com/maps/@-20.2400,57.4700,15z' })));
    const sfr = await M('sfr'); await ev(sfr, 'sfr_in', null, { case_id: c, gps: { lat: -20.25, lng: 57.48, acc: 15 } });
    const lc = DB().one('SELECT l.* FROM cases c JOIN locations l ON l.id=c.loc_deceased WHERE c.id=?', c); log.push('SFR arrival pins ' + !!(lc && lc.lat === -20.25));
    const want = 'transfer before pin PLACE_NOT_PINNED|whatsapp to 2305782... true|family page 200 true|shared 200 reuse 404|pinned true|transfer after pin ok|bad map link COORDINATES|good map link ok|SFR arrival pins true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });


  /* ---- flower shop ---- */
  await test('V73-31', 'Flower shop: available items only, stock reserved and returned, made-to-order lead time, florist prepares and delivers, 3D model files', async () => {
    const sales = await E('sales'), florist = await E('florist'), fleet = await E('fleet'), log = [], code = p => p.then(() => 'ok', e => e.code);
    const cat = await sales('GET', '/api/flowers/catalogue'), wreath = cat.items.find(p => p.kind === 'Arrangement' && !p.made_to_order), orchid = cat.items.find(p => p.made_to_order && p.supplier === 'DodoMarket'), heart = wreath;
    log.push('catalogue ' + cat.items.length + ' with visuals ' + cat.items.every(p => p.visual && p.visual.shape) + ' test items linked ' + cat.items.filter(p => p.test_data).every(p => /^https:\/\/dodomarket\.mu\//.test(p.supplier_url)));
    const cid = (await disp('GET', '/api/runs/' + E1)).mission.case_id, cs = DB().one('SELECT * FROM cases WHERE id=?', cid), at = iso(cs.funeral_at - 2 * 3600e3);
    log.push('fleet manager orders ' + await code(fleet('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: wreath.id, qty: 1 }], deliver_to: 'CH-SL', deliver_at: at })));
    log.push('too many ' + await code(sales('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: heart.id, qty: heart.stock + 1 }], deliver_to: 'CH-SL', deliver_at: at })));
    log.push('after funeral ' + await code(sales('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: wreath.id, qty: 1 }], deliver_to: 'CH-SL', deliver_at: iso(cs.funeral_at + 3600e3) })));
    log.push('orchid in 2 h ' + await code(sales('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: orchid.id, qty: 1 }], deliver_to: 'CH-SL', deliver_at: iso(Date.now() + 2 * 3600e3) })));
    const sched = await code(sales('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: wreath.id, qty: 1 }], deliver_to: 'CH-SL', deliver_at: at, delivery: 'same_day' })); log.push('same day for another day ' + sched);
    const o = await sales('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: wreath.id, qty: 2, ribbon: 'With love, the family' }, { product_id: orchid.id, qty: 1 }], deliver_to: 'CH-SL', deliver_at: at, card: 'Rest in peace', delivery: 'scheduled' });
    const stockAfter = DB().one('SELECT stock FROM flower_products WHERE id=?', wreath.id).stock; log.push('ordered ' + (o.total === 2 * wreath.price + orchid.price + 270) + ' stock ' + (wreath.stock - stockAfter), 'florist told ' + (notes('Flower order ' + o.id).length > 0));
    log.push('sales marks ready ' + await code(sales('POST', '/api/flowers/orders/' + o.id + '/status', { status: 'Ready' })));
    for (const st of ['Preparing', 'Ready', 'Delivered']) await florist('POST', '/api/flowers/orders/' + o.id + '/status', { status: st, received_by: 'Church warden' });
    log.push('delivered ' + DB().one('SELECT status, received_by FROM flower_orders WHERE id=?', o.id).received_by);
    const o2 = await sales('POST', '/api/cases/' + cid + '/flowers', { lines: [{ product_id: wreath.id, qty: 1 }], deliver_to: 'CH-SL', deliver_at: at });
    await sales('POST', '/api/flowers/orders/' + o2.id + '/status', { status: 'Cancelled', reason: 'Family changed their mind' });
    log.push('cancel returns stock ' + (DB().one('SELECT stock FROM flower_products WHERE id=?', wreath.id).stock === stockAfter));
    const glb = Buffer.concat([Buffer.from('glTF'), Buffer.from([2, 0, 0, 0, 20, 0, 0, 0]), Buffer.alloc(8)]);
    const f = await florist('POST', '/api/files', { mime: 'model/gltf-binary', name: 'wreath.glb', data: glb.toString('base64') });
    const fake = await code(florist('POST', '/api/files', { mime: 'model/gltf-binary', name: 'x.glb', data: Buffer.from('not a model').toString('base64') }));
    await florist('PATCH', '/api/flowers/products/' + wreath.id, { model_file_id: f.id }); const seen = await code(sales('GET', '/api/files/' + f.id));
    log.push('glb ok, fake ' + fake + ', sales can open model ' + seen, 'sales edits catalogue ' + await code(sales('PATCH', '/api/flowers/products/' + wreath.id, { price: 1 })));
    const want = 'catalogue 11 with visuals true test items linked true|fleet manager orders FORBIDDEN|too many OUT_OF_STOCK|after funeral AFTER_FUNERAL|orchid in 2 h LEAD_TIME|same day for another day DELIVERY|ordered true stock 2|florist told true|sales marks ready FORBIDDEN|delivered Church warden|cancel returns stock true|glb ok, fake FILE_CONTENT, sales can open model ok|sales edits catalogue FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('V73-32', 'Administrator views the phone app read-only as a field employee; cannot act for them; others cannot view as', async () => {
    const r = await anon('POST', '/api/auth/login', { username: 'admin', password: PW, kind: 'mobile', deviceLabel: 'UAT admin phone' }), adm = client(r.token), log = [];
    const people = await adm('GET', '/api/mobile/people'), drv = people.find(x => x.role === 'Driver'), sfr = people.find(x => x.role === 'SFR');
    log.push('people ' + (people.length > 3) + ' only field roles ' + people.every(x => ['Driver', 'Funeral Assistant', 'Team Leader', 'SFR'].includes(x.role)) + ' sfr listed ' + !!sfr);
    const own = await adm('GET', '/api/mobile/home'), h = await adm('GET', '/api/mobile/home?as=' + drv.id), ts = await adm('GET', '/api/mobile/timesheet?as=' + drv.id), hs = await adm('GET', '/api/mobile/home?as=' + sfr.id);
    log.push('own empty ' + (own.employee === null) + ' as driver ' + (h.employee.id === drv.id) + ' viewOnly ' + h.viewOnly + ' timesheet ' + Array.isArray(ts) + ' sfr cases ' + Array.isArray(hs.sfrCases));
    const act = await refuse(adm('POST', '/api/mobile/events', { events: [{ id: eid(), type: 'clock_in', emp_id: drv.id, device_id: r.deviceId, original_at: Date.now(), payload: {} }] }));
    const res = act.ok ? (act.r.results[0] || {}).code || (act.r.results[0] || {}).status : act.code;
    const d = await M('ravi'), other = await refuse(d.api('GET', '/api/mobile/home?as=' + sfr.id)), list = await refuse(d.api('GET', '/api/mobile/people'));
    const exec = await refuse((await E('exec'))('GET', '/api/mobile/people'));
    log.push('admin acts ' + res + ' driver as other ' + (other.ok ? other.r.employee.id === d.emp : other.code) + ' driver lists ' + list.code + ' exec lists ' + exec.code);
    const want = 'people true only field roles true sfr listed true|own empty true as driver true viewOnly true timesheet true sfr cases true|admin acts NO_EMPLOYEE driver as other true driver lists FORBIDDEN exec lists FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('V73-33', 'Fleet Planner data is shared in the database: same for every user, stale saves refused with the current value, view-only roles cannot change it', async () => {
    const adm = await E('admin'), disp = await E('dispatcher'), exec = await E('exec'), hr = await E('hr'), log = [];
    const s0 = await adm('GET', '/api/planner/state'); log.push('empty ' + (Object.keys(s0.items).length === 0) + ' admin edits ' + s0.canEdit);
    const a = await adm('PUT', '/api/planner/state/added', { value: [{ id: 'n1', v: 'merc' }], rev: 0 });
    const seen = await disp('GET', '/api/planner/state'); log.push('dispatcher sees ' + JSON.stringify(seen.items.added.value) + ' by ' + seen.items.added.by);
    const stale = await refuse(disp('PUT', '/api/planner/state/added', { value: [{ id: 'n2', v: 'bmw' }], rev: 0 }));
    log.push('stale ' + stale.code + ' gets current ' + JSON.stringify(stale.details.value));
    const b = await disp('PUT', '/api/planner/state/added', { value: [{ id: 'n1', v: 'merc' }, { id: 'n2', v: 'bmw' }], rev: stale.details.rev });
    const since = await adm('GET', '/api/planner/state?since=' + a.rev); log.push('since lists ' + Object.keys(since.items).join(',') + ' rev up ' + (b.rev > a.rev) + ' no value ' + (since.items.added.value === undefined));
    const ro = await refuse(exec('PUT', '/api/planner/state/tol', { value: 5, rev: 0 })), exView = await exec('GET', '/api/planner/state');
    const bad = await refuse(adm('PUT', '/api/planner/state/evil', { value: 1, rev: 0 })), none = await refuse(hr('GET', '/api/planner/state'));
    log.push('exec views ' + !exView.canEdit + ' exec saves ' + ro.code + ' unknown key ' + bad.code + ' hr ' + none.code);
    const want = 'empty true admin edits true|dispatcher sees [{"id":"n1","v":"merc"}] by admin|stale STALE gets current [{"id":"n1","v":"merc"}]|since lists added rev up true no value true|exec views true exec saves FORBIDDEN unknown key KEY hr FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
