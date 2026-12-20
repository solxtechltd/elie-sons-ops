'use strict';
/* Elie & Sons Fleet Operations — HTTP server.
   Environment: APP_ENV (development|test|production), PORT, DATA_DIR, HOST, TRUST_PROXY, MFA_REQUIRED,
   VAPID_PUBLIC/VAPID_PRIVATE/VAPID_SUBJECT, SMTP_URL. Serve behind HTTPS (required for GPS, camera, push). */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const D = require('./db');
const A = require('./auth');
const { AppError } = require('./util');

const ENV = process.env.APP_ENV || 'development';
const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'geolocation=(self), camera=(self), microphone=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'" };

function start(opts) {
  opts = opts || {};
  D.open(opts.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data', ENV));
  if (!D.one("SELECT v FROM meta WHERE k='seeded'") && opts.seed !== false) require('./seed').seed({ env: ENV });
  // demo databases created before the intake roles existed get their sample staff and accounts (never in production)
  if (ENV !== 'production' && D.one("SELECT v FROM meta WHERE k='seeded'")) {
    const emp = (id, name, branch) => { if (!D.one('SELECT id FROM employees WHERE id=?', id)) D.insert('employees', { id, name, position: 'Funeral representative (SFR)', dept_id: 'ADM', branch_id: branch, roles: JSON.stringify(['SFR']), auth_cats: '[]', active: 1 }); };
    emp('E13', 'Sandrine Moutia (synthetic)', 'B1'); emp('E14', 'Kishan Ramloll (synthetic)', 'B3');
    require('./engine/flowers').demoCatalogue(Date.now()); require('./engine/flowers').demoPhotos();
    [['florist', 'Florist', null], ['platform', 'Platform Agent', null], ['sales', 'Sales Officer', null], ['planning', 'Planning Officer', null], ['sfr', 'SFR', 'E13'], ['sfr2', 'SFR', 'E14']].forEach(([u, role, e]) => { if (!D.one('SELECT id FROM users WHERE username=?', u)) D.insert('users', { id: 'U-' + u, username: u, pass_hash: A.hashPassword(require('./seed').PW), role, employee_id: e, entity_scope: '*', branch_scope: '*', active: 1, failed: 0, locked_until: 0, must_change: 0, created: Date.now() }); });
  }
  // demo databases created before the QC Officer role existed get its sample account (never in production)
  if (ENV !== 'production' && D.one("SELECT v FROM meta WHERE k='seeded'") && !D.one("SELECT id FROM users WHERE username='qc'")) D.insert('users', { id: 'U-qc', username: 'qc', pass_hash: A.hashPassword(require('./seed').PW), role: 'QC Officer', employee_id: null, entity_scope: '*', branch_scope: '*', active: 1, failed: 0, locked_until: 0, must_change: 0, created: Date.now() });
  adminPasswordFromEnv();
  if (!process.env.APP_ENV && !opts.quiet) console.warn('[warning] APP_ENV is not set: running in DEVELOPMENT mode with demo data and demo accounts sharing one published password. Set APP_ENV=production for real use.');
  const { routes } = require('./api');
  const log = fs.createWriteStream(path.join(D.dataDir, 'access.log'), { flags: 'a' });
  const hits = new Map();
  const tlsKey = process.env.TLS_KEY, tlsCert = process.env.TLS_CERT;
  const handler = async (req, res) => {
    const t0 = Date.now(), url = new URL(req.url, 'http://x'), ip = clientIp(req);
    req.ip = ip; Object.entries(SEC).forEach(([k, v]) => res.setHeader(k, v));
    if (ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const done = (status, body, type, extra) => { res.writeHead(status, Object.assign({ 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {})); res.end(body); log.write(JSON.stringify({ t: new Date().toISOString(), ip, m: req.method, p: url.pathname, s: status, ms: Date.now() - t0 }) + '\n'); };
    try {
      if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res, done);
      // simple rate limit for sign-in
      if (url.pathname === '/api/auth/login') { const k = ip + '|' + Math.floor(Date.now() / 60000), n = (hits.get(k) || 0) + 1; hits.set(k, n); if (hits.size > 5000) hits.clear(); if (n > (+process.env.LOGIN_RATE_LIMIT || 20)) throw new AppError(429, 'RATE_LIMIT', 'Too many sign-in attempts. Wait a minute.'); }
      if (url.pathname === '/api/stream') { const tok = url.searchParams.get('token'); const { user } = A.authenticate(tok); return require('./services/sse').add(res, user); }
      const route = routes.find(r => r.method === req.method && r.re.test(url.pathname));
      if (!route) throw new AppError(404, 'NOT_FOUND', 'No such endpoint');
      const params = url.pathname.match(route.re).groups || {};
      let body = {};
      if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) body = await readJson(req);
      let ctx = null;
      if (!route.opts.public) { const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const a = A.authenticate(tok); ctx = A.context(a.user, a.session, ip); if (a.user.must_change && !PW_CHANGE_OK.has(req.method + ' ' + route.path)) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose a new password before continuing.'); }
      const q = Object.fromEntries(url.searchParams);
      const out = route.fn(ctx, q, body, req, Object.fromEntries(Object.entries(params).map(([k, v]) => [k, decodeURIComponent(v)])));
      if (out && out.__csv != null) return done(200, '﻿' + out.__csv, 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="' + out.__name.replace(/[^\w.-]/g, '_') + '"' });
      if (out && out.__file) { const buf = fs.readFileSync(out.__file); return done(200, buf, out.__mime, { 'Content-Disposition': 'inline; filename="' + String(out.__name).replace(/[^\w.-]/g, '_') + '"' }); }
      done(200, JSON.stringify(out === undefined ? { ok: true } : out));
    } catch (e) {
      const err = D.translate(e);
      if (err instanceof AppError) return done(err.status, JSON.stringify({ error: err.message, code: err.code, details: err.details }));
      console.error('[error]', req.method, url.pathname, e); done(500, JSON.stringify({ error: 'Internal error. The incident has been logged.', code: 'INTERNAL' }));
    }
  };
  const server = tlsKey && tlsCert ? require('https').createServer({ key: fs.readFileSync(tlsKey), cert: fs.readFileSync(tlsCert) }, handler) : http.createServer(handler);
  const port = opts.port != null ? opts.port : +(process.env.PORT || 8080);
  server.listen(port, opts.host || process.env.HOST || '0.0.0.0', () => { if (!opts.quiet) console.log('Elie & Sons Fleet Operations [' + ENV + '] listening on ' + (tlsKey && tlsCert ? 'https' : 'http') + '://localhost:' + server.address().port + ' — ERP /erp/  ·  mobile /m/'); if (!opts.quiet) { const ips = Object.values(require('os').networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address); ips.forEach(ip => console.log('  On this network: ' + (tlsKey && tlsCert ? 'https' : 'http') + '://' + ip + ':' + server.address().port + '/m/  (mobile app)')); } });
  if (opts.scheduler !== false) require('./services/scheduler').start(60000);
  return server;
}
/* ADMIN_PASSWORD_RESET: the server owner sets the administrator's password through a server variable (never in chat, code or logs).
   It is applied once per value at start-up; remove the variable afterwards. Two-step sign-in is unchanged. */
function adminPasswordFromEnv() {
  const pw = process.env.ADMIN_PASSWORD_RESET; if (!pw) return;
  const hash = crypto.createHash('sha256').update('admin-reset|' + pw).digest('hex');
  if (D.setting('admin_password_reset_hash', null) === hash) return;
  try { A.passwordPolicy(pw); } catch (e) { console.error('[setup] ADMIN_PASSWORD_RESET not applied: ' + e.message); return; }
  const u = D.one("SELECT id FROM users WHERE username='admin'"); if (!u) { console.error('[setup] ADMIN_PASSWORD_RESET not applied: no admin account'); return; }
  D.run('UPDATE users SET pass_hash=?, must_change=0, failed=0, locked_until=0, active=1 WHERE id=?', A.hashPassword(pw), u.id);
  D.run('DELETE FROM login_failures WHERE user_id=?', u.id); D.run('UPDATE sessions SET revoked=1 WHERE user_id=?', u.id);
  D.setSetting('admin_password_reset_hash', hash);
  D.audit({ user: { id: 'system', username: 'server variable', role: 'system' } }, 'Security', 'admin', 'Password set from the server variable ADMIN_PASSWORD_RESET', null, null);
  console.log('[setup] Administrator password set from ADMIN_PASSWORD_RESET. Remove the variable now.');
}
/* Client address. Behind TRUST_PROXY=N proxies, take the N-th address from the RIGHT of X-Forwarded-For: those are written by our own
   proxies, while the left-most entry is whatever the caller chose to send (which let anyone dodge the sign-in rate limit). */
function clientIp(req) {
  const sock = req.socket.remoteAddress || '', hops = process.env.TRUST_PROXY ? Math.max(1, parseInt(process.env.TRUST_PROXY, 10) || 1) : 0;
  if (!hops) return sock;
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
  return xff.length ? xff[Math.max(0, xff.length - hops)] : sock;
}
/* While a password change is pending (new account or password reset by an administrator), only these calls are allowed. */
const PW_CHANGE_OK = new Set(['GET /api/me', 'POST /api/auth/password', 'POST /api/auth/logout']);
function readJson(req) {
  return new Promise((resolve, reject) => { let n = 0; const ch = []; req.on('data', c => { n += c.length; if (n > 15 * 1024 * 1024) { reject(new AppError(413, 'TOO_LARGE', 'Request too large')); req.destroy(); } else ch.push(c); }); req.on('end', () => { if (!n) return resolve({}); try { resolve(JSON.parse(Buffer.concat(ch).toString('utf8'))); } catch (e) { reject(new AppError(400, 'INVALID_JSON', 'Invalid JSON body')); } }); req.on('error', reject); });
}
function serveStatic(p, res, done) {
  if (p === '/' || p === '') return done(302, '', 'text/plain', { Location: '/home/' });
  if (p === '/home' || p === '/planner') return done(302, '', 'text/plain', { Location: p + '/' });
  if (/^\/loc\/[A-Za-z0-9_-]{10,}$/.test(p)) p = '/loc/index.html'; // family's location-sharing page (token read by the page)
  if (p === '/m') return done(302, '', 'text/plain', { Location: '/m/' }); if (p === '/erp') return done(302, '', 'text/plain', { Location: '/erp/' });
  let f = path.normalize(path.join(PUB, decodeURIComponent(p)));
  if (!f.startsWith(PUB)) return done(403, 'Forbidden', 'text/plain');
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) return done(404, 'Not found', 'text/plain');
  const ext = path.extname(f), extra = { 'Cache-Control': /sw\.js$/.test(f) ? 'no-cache' : 'no-cache' };
  if (/\/m\/sw\.js$/.test(f)) extra['Service-Worker-Allowed'] = '/m/';
  done(200, fs.readFileSync(f), TYPES[ext] || 'application/octet-stream', extra);
}
module.exports = { start, adminPasswordFromEnv };
if (require.main === module) start();
