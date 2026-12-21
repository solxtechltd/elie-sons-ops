#!/usr/bin/env node
'use strict';
/* Simpler screens (SIMPLE_UI=1, testing instance): "My work" lists what each role has to do, and a case's progress gives the
   stage and the facts the case page uses for its next-step button. Usage: node --no-warnings tests/regression_simple.js */
process.env.LOGIN_RATE_LIMIT = '1000';
process.env.SIMPLE_UI = '1';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-simple-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
let BASE; const results = [];
function client(token) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.code = j.code; throw e; } return j;
  };
}
const anon = client(null), erp = {};
async function E(user) { if (!erp[user]) erp[user] = client((await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'erp' })).token); return erp[user]; }
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
const base = o => Object.assign({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'Simple test (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mr S (synthetic)', tel1: '5782 3844', relationship: 'Child' }, o || {});
const has = (w, key, id) => !!(w.sections.find(s => s.key === key) || { items: [] }).items.find(i => i.id === id);
const keys = w => w.sections.map(s => s.key).join(',');

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;

  await test('SI-01', 'My work: each role sees its own lists; a case moves from list to list as the work is done', async () => {
    const pf = await E('platform'), sales = await E('sales'), co = await E('coordinator'), qc = await E('qc'), log = [];
    log.push('me simple ' + (await pf('GET', '/api/me')).simpleUi);
    log.push('platform ' + keys(await pf('GET', '/api/mywork')), 'coordinator ' + keys(await co('GET', '/api/mywork')));
    const r = await pf('POST', '/api/intake', base());
    log.push('in calls ' + has(await pf('GET', '/api/mywork'), 'calls', r.id), 'to sort ' + has(await sales('GET', '/api/mywork'), 'sort', r.id), 'needs SFR ' + has(await co('GET', '/api/mywork'), 'sfr', r.id));
    await sales('POST', '/api/cases/' + r.id + '/sort', { client_type: 'Invoice' }); await co('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' });
    const s2 = await sales('GET', '/api/mywork'); log.push('sorted ' + !has(s2, 'sort', r.id), 'to activate ' + has(s2, 'activate', r.id), 'SFR done ' + !has(await co('GET', '/api/mywork'), 'sfr', r.id));
    await sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' });
    await sales('POST', '/api/cases/' + r.id + '/transfer-request', { wanted_at: iso(Date.now() + 3600e3) }).catch(() => null);
    log.push('fiche to open ' + has(await sales('GET', '/api/mywork'), 'fiche', r.id));
    const want = 'me simple true|platform calls|coordinator sfr,scheme,fiche,store,mine|in calls true|to sort true|needs SFR true|sorted true|to activate true|SFR done true|fiche to open true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SI-02', 'Case progress: stage and facts follow the case from the call to the fiche', async () => {
    const pf = await E('platform'), sales = await E('sales'), co = await E('coordinator'), log = [];
    const r = await pf('POST', '/api/intake', base()), st = async () => { const p = await sales('GET', '/api/cases/' + r.id + '/progress'); return p.stage + ' ' + p.columns.filter(c => c.state === 'current').map(c => c.key).join(''); };
    log.push('call ' + await st());
    await sales('POST', '/api/cases/' + r.id + '/sort', { client_type: 'Invoice' }); log.push('sorted ' + await st());
    await co('POST', '/api/cases/' + r.id + '/assign-sfr', { sfr_id: 'E13' }); log.push('sfr ' + await st());
    await sales('POST', '/api/cases/' + r.id + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' });
    let p = await sales('GET', '/api/cases/' + r.id + '/progress'); log.push('active ' + p.facts.intake_status + ' fiche ' + p.facts.fiche + ' ' + p.label);
    await sales('POST', '/api/fiches', { case_id: r.id }); p = await sales('GET', '/api/cases/' + r.id + '/progress'); log.push('fiche ' + p.stage + ' ' + p.facts.fiche + ' cols ' + p.columns.length);
    const want = 'call 1 intake|sorted 2 intake|sfr 4 intake|active Active fiche null Case activated|fiche 6 Draft cols 7';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
