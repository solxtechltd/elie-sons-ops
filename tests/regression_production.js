#!/usr/bin/env node
'use strict';
/* Production start-up: a fresh production database has only the administrator, who sets up two-step sign-in at the first
   sign-in (the code is checked, replays refused) and must then choose a new password; demo accounts do not exist or are disabled;
   the price list comes from the PRICE_LIST_CSV_B64 server variable (synthetic prices here) and is imported once.
   Usage: node --no-warnings tests/regression_production.js */
process.env.LOGIN_RATE_LIMIT = '1000';
process.env.APP_ENV = 'production';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-prod-'));
const ADMIN_PW = 'Test-only-' + require('crypto').randomBytes(6).toString('hex') + '7';
process.env.INITIAL_ADMIN_PASSWORD = ADMIN_PW;
process.env.PRICE_LIST_CSV_B64 = Buffer.from('item_id,price\nadm_pw,111\nadm_out,222\n').toString('base64');
let BASE; const results = [];
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.code = j.code; e.details = j.details; throw e; } return j;
}
const code = p => p.then(() => 'ok', e => e.code || e.message);
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); }
  results.push({ ref, name, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const A = require('../server/auth'), D = require('../server/db');

  await test('PR-01', 'Only the administrator can sign in; the published demo password and demo accounts do not work', async () => {
    const log = [];
    log.push('admin with demo password ' + await code(call('POST', '/api/auth/login', { username: 'admin', password: 'ElieSons2026', kind: 'erp' })));
    log.push('sales ' + await code(call('POST', '/api/auth/login', { username: 'sales', password: 'ElieSons2026', kind: 'erp' })));
    log.push('active users ' + D.all('SELECT username FROM users WHERE active=1').map(u => u.username).join(','));
    const want = 'admin with demo password INVALID_CREDENTIALS|sales INVALID_CREDENTIALS|active users admin';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('PR-02', 'First sign-in: the administrator sets up two-step sign-in, a wrong code is refused, then a new password is required', async () => {
    const log = []; let secret;
    try { await call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PW, kind: 'erp' }); log.push('signed in without code'); } catch (e) { log.push(e.code); secret = e.details && e.details.secret; log.push('key shown ' + !!(secret && /^otpauth:/.test(e.details.otpauth))); }
    log.push('same key next time ' + await call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PW, kind: 'erp' }).catch(e => e.details.secret === secret));
    log.push('wrong code ' + await code(call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PW, otp: '000000', kind: 'erp' })));
    log.push('wrong password ' + await code(call('POST', '/api/auth/login', { username: 'admin', password: 'nope', kind: 'erp' })));
    const otp = A.totp(secret), r = await call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PW, otp, kind: 'erp' });
    log.push('signed in, must change ' + r.mustChange);
    log.push('replay ' + await code(call('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PW, otp, kind: 'erp' })));
    log.push('cases before new password ' + await code(call('GET', '/api/cases', undefined, r.token)));
    const u = D.one("SELECT mfa_secret, mfa_pending FROM users WHERE username='admin'"); log.push('enrolled ' + (u.mfa_secret === secret && !u.mfa_pending));
    const want = 'MFA_ENROL|key shown true|same key next time true|wrong code MFA_ENROL|wrong password INVALID_CREDENTIALS|signed in, must change true|replay MFA_INVALID|cases before new password PASSWORD_CHANGE_REQUIRED|enrolled true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('PR-03', 'Price list from the server variable, imported once; reference data present; no demo cases or sample contracts', async () => {
    const log = [];
    log.push('prices ' + D.all("SELECT id, price FROM price_items WHERE price IS NOT NULL ORDER BY id").map(x => x.id + '=' + x.price).join(','));
    D.run("UPDATE price_items SET price=150 WHERE id='adm_pw'"); require('../server/modules').ensure(D);
    log.push('change in settings kept ' + D.one("SELECT price FROM price_items WHERE id='adm_pw'").price);
    log.push('facilities ' + (D.one('SELECT COUNT(*) n FROM facilities').n > 0) + ' cases ' + D.one('SELECT COUNT(*) n FROM cases').n + ' sample contracts ' + D.one('SELECT COUNT(*) n FROM contracts').n);
    const want = 'prices adm_out=222,adm_pw=111|change in settings kept 150|facilities true cases 0 sample contracts 0';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('PR-04', 'ADMIN_PASSWORD_RESET sets the administrator password once; a weak one is refused; two-step sign-in still asked', async () => {
    const log = [], strong = 'Reset-only-' + require('crypto').randomBytes(5).toString('hex') + '9';
    process.env.ADMIN_PASSWORD_RESET = 'weak'; require('../server/server').adminPasswordFromEnv();
    log.push('weak refused ' + await code(call('POST', '/api/auth/login', { username: 'admin', password: 'weak', kind: 'erp' })));
    process.env.ADMIN_PASSWORD_RESET = strong; require('../server/server').adminPasswordFromEnv();
    log.push('new password ' + await code(call('POST', '/api/auth/login', { username: 'admin', password: strong, kind: 'erp' })));
    const secret = D.one("SELECT mfa_secret FROM users WHERE username='admin'").mfa_secret;
    const r = await call('POST', '/api/auth/login', { username: 'admin', password: strong, otp: A.totp(secret, Date.now() + 30000), kind: 'erp' }); log.push('with code, must change ' + r.mustChange);
    D.run("UPDATE users SET pass_hash='x' WHERE username='admin'"); require('../server/server').adminPasswordFromEnv();
    log.push('applied once ' + (D.one("SELECT pass_hash FROM users WHERE username='admin'").pass_hash === 'x'));
    delete process.env.ADMIN_PASSWORD_RESET;
    const want = 'weak refused INVALID_CREDENTIALS|new password MFA_REQUIRED|with code, must change false|applied once true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
