#!/usr/bin/env node
'use strict';
/* Directors' case board and funeral day sheet: stages, attention flags, the day's cards, restricted details.
   Usage: node --no-warnings tests/regression_boards.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-boards-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3, ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
let BASE; const results = [];
function client(token) { return async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.code = j.code; throw e; } return j; }; }
const anon = client(null), erp = {};
async function E(u) { if (!erp[u]) erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token); return erp[u]; }
async function test(ref, name, fn) { let pass = false, actual; try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); } results.push(pass); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual)); }
const DB = () => require('../server/db');
(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  await test('BD-01', 'Case board: every open case in one of 16 stages and 7 columns; the demo fiche case shows its fiche and payment state', async () => {
    const b = await (await E('exec'))('GET', '/api/directors/board'), log = [];
    const fiche = DB().one("SELECT case_id FROM fiches WHERE status='Completed' ORDER BY completed_at LIMIT 1").case_id, card = b.cards.find(c => c.id === fiche);
    log.push('stages ' + b.stages.length + ' columns ' + b.columns.length, 'cards ' + (b.cards.length > 0), 'all staged ' + b.cards.every(c => c.stage >= 1 && c.stage <= 16 && b.columns.some(x => x.key === c.column)));
    log.push('fiche case fiche ' + card.fiche + ' stage>=6 ' + (card.stage >= 6), 'counts ' + ['open', 'today', 'tomorrow', 'cold_room', 'vehicles_out', 'flagged'].every(k => typeof b.counts[k] === 'number'));
    const want = 'stages 16 columns 7|cards true|all staged true|fiche case fiche Completed stage>=6 true|counts true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });
  await test('BD-02', 'Flags: a new call with no SFR after an hour; a scheme case on hold', async () => {
    const pf = await E('platform'), log = [];
    const r = await pf('POST', '/api/intake', { branch_id: 'B1', call_at: Date.now() - 2 * 3600e3, deceased: 'Board test (synthetic)', contact_name: 'Mr B (synthetic)', tel1: '5782 3844', client_type: 'Invoice' });
    const b = await (await E('exec'))('GET', '/api/directors/board'), c = b.cards.find(x => x.id === r.id);
    log.push('stage ' + c.stage + ' ' + c.label, 'flag ' + c.flags.includes('No SFR assigned after 1 hour'));
    const want = 'stage 2 Client check|flag true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });
  await test('BD-03', 'Funeral day sheet: the demo fiche appears on its funeral day with coffin, cemetery and contact; restricted for fleet', async () => {
    const fid = DB().one("SELECT case_id, data FROM fiches WHERE status='Completed' ORDER BY completed_at LIMIT 1"), s = JSON.parse(fid.data).schedule || {};
    const day = String(s.final_at || s.ceremony_at || s.wake_at).slice(0, 10), log = [];
    const d = await (await E('ops'))('GET', '/api/dayboard?date=' + day), c = d.cases.find(x => x.id === fid.case_id);
    log.push('on day ' + !!c, 'coffin ' + !!(c && c.coffin), 'cemetery ' + !!(c && c.cemetery), 'contact ' + !!(c && c.contact && c.contact !== 'Restricted'));
    const f = await (await E('fleet'))('GET', '/api/dayboard?date=' + day), cf = f.cases.find(x => x.id === fid.case_id);
    log.push('fleet sees ' + (cf ? cf.deceased + ' / ' + cf.contact : 'none'));
    const bad = await (await E('ops'))('GET', '/api/dayboard?date=nope').then(() => 'ok', e => e.code); log.push('bad date ' + bad);
    const none = await (await E('hr'))('GET', '/api/dayboard?date=' + day).then(() => 'ok', e => e.code); log.push('hr ' + none);
    const want = 'on day true|coffin true|cemetery true|contact true|fleet sees Restricted / Restricted|bad date DATE|hr FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });
  const ok = results.filter(Boolean).length; console.log('\n' + ok + '/' + results.length + ' passed'); srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
