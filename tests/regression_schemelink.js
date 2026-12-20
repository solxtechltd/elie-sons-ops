#!/usr/bin/env node
'use strict';
/* The funeral scheme handled in a separate system (default, SCHEME_SYSTEM unset): a Scheme case is handed over at the first call;
   the start gate waits for the scheme system's answer (from its API with the shared key, or recorded by hand by the coordinator);
   the answer sets the plan and the covered items on the fiche; the scheme menu keeps only Repatriation, Tombscare and the plan
   contents; the Scheme Officer and Compliance Manager roles are not offered; new cases are pushed to the scheme system's address.
   Usage: node --no-warnings tests/regression_schemelink.js */
process.env.LOGIN_RATE_LIMIT = '1000';
delete process.env.SCHEME_SYSTEM;
const KEY = 'test-only-' + require('crypto').randomBytes(8).toString('hex');
process.env.SCHEME_LINK_KEY = KEY;
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-sl-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
let BASE; const results = [];
function client(token, extra) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}, extra || {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.code = j.code; throw e; } return j;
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
const base = o => Object.assign({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'SL test (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mrs SL (synthetic)', tel1: '5782 3844', relationship: 'Child' }, o || {});
const notified = (role, title) => DB().one("SELECT COUNT(*) n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.role=? AND n.title LIKE ?", role, title + '%').n > 0;

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const sys = client(null, { 'X-Scheme-Key': KEY }), bad = client(null, { 'X-Scheme-Key': 'wrong' });

  await test('SL-01', 'First call from a scheme client: case handed to the scheme system, coordinator and Sales alerted, no "not found" warning', async () => {
    const pf = await E('platform'), log = [];
    const o = await pf('GET', '/api/intake/options'); log.push('options external ' + o.scheme_system.external);
    const r = await pf('POST', '/api/intake', base({ client_type: 'Scheme', fs_number: 'FS-X-1001', scheme_holder: 'Holder SL (synthetic)' }));
    const h = DB().one('SELECT * FROM scheme_handoffs WHERE case_id=?', r.id); log.push('handoff ' + (h && h.status) + ' ' + (h && h.fs_number));
    log.push('coordinator ' + notified('Funeral Coordinator', 'Scheme case sent to'), 'sales ' + notified('Sales Officer', 'Scheme case sent to'));
    const i = await pf('GET', '/api/cases/' + r.id + '/intake'); log.push('fs warning ' + i.fs_unverified);
    const n = await pf('POST', '/api/intake', base({ client_type: 'Scheme' })); log.push('without FS ' + (DB().one('SELECT status FROM scheme_handoffs WHERE case_id=?', n.id) || {}).status);
    const want = 'options external true|handoff Awaiting answer FS-X-1001|coordinator true|sales true|fs warning false|without FS Awaiting answer';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SL-02', 'Start gate waits for the answer; the coordinator records it by hand; the plan reaches the fiche', async () => {
    const pf = await E('platform'), sales = await E('sales'), co = await E('coordinator'), log = [];
    const r = await pf('POST', '/api/intake', base({ client_type: 'Scheme', fs_number: 'FS-X-1002' }));
    await co('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' });
    log.push('activate ' + await code(sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    log.push('platform answers ' + await code(pf('POST', '/api/cases/' + r.id + '/scheme-link/answer', { status: 'clear' })));
    await co('POST', '/api/cases/' + r.id + '/scheme-link/answer', { status: 'on_hold', arrears_months: 2, note: 'Two months unpaid (synthetic)' });
    log.push('on hold ' + await code(sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    const s = await co('POST', '/api/cases/' + r.id + '/scheme-link/answer', { status: 'clear', plan: 'B', contract_no: 'FS-X-1002' }); log.push('answer ' + s.handoff.status + ' ' + s.handoff.answer_source);
    log.push('activate ' + await code(sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    await sales('POST', '/api/fiches', { case_id: r.id }); const f = await sales('GET', '/api/fiches/' + r.id); log.push('fiche plan ' + (f.plan || (f.fiche && f.fiche.plan)));
    const want = 'activate SCHEME_ARREARS|platform answers FORBIDDEN|on hold SCHEME_ARREARS|answer Clear by hand|activate ok|fiche plan B';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SL-03', 'Scheme system API: key required; it lists waiting cases and answers with the plan and covered items, which the fiche uses', async () => {
    const pf = await E('platform'), sales = await E('sales'), co = await E('coordinator'), log = [];
    const r = await pf('POST', '/api/intake', base({ client_type: 'Scheme', fs_number: 'FS-X-1003', nic: 'A0101601234567' }));
    log.push('no key ' + await code(anon('GET', '/api/ext/scheme/handoffs')), 'wrong key ' + await code(bad('GET', '/api/ext/scheme/handoffs')));
    const list = await sys('GET', '/api/ext/scheme/handoffs'), c = list.find(x => x.case_id === r.id); log.push('listed ' + !!c + ' nic ' + (c && c.deceased.nic) + ' fs ' + (c && c.fs_number));
    log.push('non-scheme ' + await code(sys('GET', '/api/ext/scheme/cases/NOPE')));
    log.push('bad answer ' + await code(sys('POST', '/api/ext/scheme/cases/' + r.id + '/decision', { status: 'maybe' })));
    const a = await sys('POST', '/api/ext/scheme/cases/' + r.id + '/decision', { status: 'clear', plan: 'C', contract_no: 'FS-X-1003', entitlements: [{ item_id: 'adm_pw', qty: 1 }] }); log.push('answered ' + a.status);
    log.push('still listed ' + (await sys('GET', '/api/ext/scheme/handoffs')).some(x => x.case_id === r.id));
    await co('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' });
    log.push('activate ' + await code(sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    await sales('POST', '/api/fiches', { case_id: r.id }); const f = await sales('GET', '/api/fiches/' + r.id);
    log.push('fiche entitlements ' + (f.entitlements || []).map(e => e.item_id).join(','));
    const audit = DB().one("SELECT COUNT(*) n FROM audit_log WHERE ref=? AND action LIKE 'Answer recorded (scheme system)%'", r.id); log.push('audited ' + (audit && audit.n > 0));
    const want = 'no key BAD_KEY|wrong key BAD_KEY|listed true nic A0101601234567 fs FS-X-1003|non-scheme NOT_FOUND|bad answer STATUS|answered Clear|still listed false|activate ok|fiche entitlements adm_pw|audited true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SL-04', 'Scheme menu: contracts, invoices and arrears are gone; Repatriation, Tombscare and plan contents stay; scheme roles not offered', async () => {
    const adm = await E('admin'), log = [];
    for (const p of ['/api/scheme/contracts', '/api/scheme/arrears', '/api/scheme/invoices', '/api/scheme/repatriations', '/api/scheme/tombscare', '/api/scheme/plans']) log.push(p.split('/').pop() + ' ' + await code(adm('GET', p)));
    const me = await adm('GET', '/api/me'); log.push('me external ' + me.schemeExternal);
    const st = await adm('GET', '/api/settings'); log.push('roles offered ' + st.roles.some(x => x.role === 'Scheme Officer' || x.role === 'Compliance Manager'));
    log.push('create Scheme Officer ' + await code(adm('POST', '/api/admin/users', { username: 'sl-so', role: 'Scheme Officer', password: 'Strong-pass-2026-x' })));
    const want = 'contracts NOT_FOUND|arrears NOT_FOUND|invoices NOT_FOUND|repatriations ok|tombscare ok|plans ok|me external true|roles offered false|create Scheme Officer ROLE';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SL-05', 'Push: new Scheme cases are sent to the scheme system\'s address with the key; a failure is retried; settings need https', async () => {
    const pf = await E('platform'), adm = await E('admin'), got = [], log = [];
    log.push('http refused ' + await code(adm('PUT', '/api/settings/scheme-system', { name: 'Scheme X', open_url: 'http://x', webhook_url: '' })));
    await adm('PUT', '/api/settings/scheme-system', { name: 'Scheme X', open_url: 'https://scheme.example/c?ref={case}&fs={fs}', webhook_url: '' });
    let fail = true;
    const hook = http.createServer((q, s) => { let b = ''; q.on('data', c => b += c); q.on('end', () => { if (fail) { fail = false; s.writeHead(500); return s.end('{}'); } got.push({ key: q.headers['x-scheme-key'], body: JSON.parse(b) }); s.writeHead(200); s.end('{}'); }); });
    await new Promise(r => hook.listen(0, '127.0.0.1', r));
    DB().setSetting('scheme_system', { name: 'Scheme X', open_url: 'https://scheme.example/c?ref={case}&fs={fs}', webhook_url: 'http://127.0.0.1:' + hook.address().port + '/in' }); // the test stands in for an https address
    DB().run("UPDATE scheme_handoffs SET pushed_at=1"); // earlier cases count as already received
    const r = await pf('POST', '/api/intake', base({ client_type: 'Scheme', fs_number: 'FS-X-1005' }));
    const J = require('../server/services/scheduler').JOBS, wait = () => new Promise(res => setTimeout(res, 400));
    J.schemePush(); await wait(); log.push('first try failed ' + !!DB().one('SELECT last_error FROM scheme_handoffs WHERE case_id=?', r.id).last_error);
    J.schemePush(); await wait(); log.push('received ' + got.length + ' key ' + (got[0] && got[0].key === KEY) + ' case ' + (got[0] && got[0].body.case.case_id === r.id) + ' event ' + (got[0] && got[0].body.event));
    J.schemePush(); await wait(); log.push('not sent twice ' + (got.length === 1));
    const link = await (await E('coordinator'))('GET', '/api/cases/' + r.id + '/scheme-link'); log.push('open ' + link.open_url + ' connected ' + link.connected);
    hook.close();
    const want = 'http refused URL|first try failed true|received 1 key true case true event case.handed_off|not sent twice true|open https://scheme.example/c?ref=' + encodeURIComponent(r.id) + '&fs=FS-X-1005 connected true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
