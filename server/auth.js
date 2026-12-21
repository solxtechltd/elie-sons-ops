'use strict';
/* Authentication, sessions and server-side authorisation. Every API handler calls ctx.need(permission)
   and, for records, ctx.scope(...) / ownership checks. Hiding a button in the UI is never the control. */
const crypto = require('crypto');
const D = require('./db');
const { AppError, sha256, MIN, HR } = require('./util');

const P = {
  DASH: 'dashboard.read', CASE_R: 'case.read', CASE_W: 'case.write', DECEASED: 'deceased.read', DISPATCH: 'dispatch', RUN_APPROVE: 'run.approve', MISSION_CLOSE: 'mission.close',
  FLEET_R: 'fleet.read', FLEET_W: 'fleet.write', DOC_VERIFY: 'compliance.verify', DEFECT_CLEAR: 'defect.clear', ODO_REVIEW: 'odometer.review', MAINT_APPROVE: 'maintenance.approve',
  ENERGY_W: 'energy.write', ENERGY_APPROVE: 'energy.approve', STAFF_R: 'staff.read', STAFF_W: 'staff.write', RATES: 'rates.read', TIME_W: 'time.write', TIME_SUP: 'time.approve.supervisor', TIME_HR: 'time.approve.hr',
  PAYROLL: 'payroll.export', EXP_SUBMIT: 'expense.submit', EXP_APPROVE: 'expense.approve', ACCT: 'accounting.export', EXPORT_CONFIRM: 'export.confirm', COST_R: 'cost.read', COST_APPROVE: 'cost.approve',
  FIN_R: 'finance.read', FIN_W: 'finance.write', BUDGET_W: 'budget.write', PERIOD: 'period.lock', REPORTS: 'reports.read', SETTINGS: 'settings.admin', USERS: 'users.admin', AUDIT: 'audit.read',
  TRACK: 'tracking.read', INCIDENT_W: 'incident.write', MOBILE: 'mobile.self', BACKUP: 'backup.admin', MORGUE_W: 'morgue.write', INTAKE: 'intake.write', SALES: 'sales.write', TRANSFER: 'transfer.allocate', FLOWER_ORDER: 'flowers.order', FLOWER_SHOP: 'flowers.shop',
  // operations modules
  FICHE: 'fiche.write', STORE_R: 'store.read', STORE: 'store.write', BILL: 'billing.write', BILL_CONFIRM: 'billing.confirm', SCHEME_R: 'scheme.read', SCHEME: 'scheme.write', KYC: 'scheme.approve', SFR_ASSIGN: 'sfr.assign'
};
const ALL = Object.values(P);
const READ = [P.DASH, P.CASE_R, P.DECEASED, P.FLEET_R, P.STAFF_R, P.RATES, P.COST_R, P.FIN_R, P.REPORTS, P.AUDIT, P.TRACK, P.STORE_R, P.SCHEME_R];
const ROLES = {
  'Super Administrator': { perms: ALL, nav: ['dashboard', 'operations', 'planning', 'fleet', 'staff', 'finance', 'reports', 'settings', 'store', 'billing', 'scheme'], privileged: true },
  'Executive Management': { perms: READ.concat([P.COST_APPROVE]), nav: ['dashboard', 'operations', 'fleet', 'staff', 'finance', 'reports', 'store', 'billing', 'scheme'], privileged: true },
  'Finance Manager': { perms: [P.DASH, P.CASE_R, P.COST_R, P.COST_APPROVE, P.FIN_R, P.FIN_W, P.BUDGET_W, P.EXP_APPROVE, P.ACCT, P.EXPORT_CONFIRM, P.PERIOD, P.REPORTS, P.RATES, P.STAFF_R, P.FLEET_R, P.ENERGY_APPROVE, P.MAINT_APPROVE, P.AUDIT, P.BILL, P.BILL_CONFIRM, P.SCHEME_R, P.SCHEME, P.STORE_R], nav: ['dashboard', 'finance', 'staff', 'reports', 'billing', 'scheme'], privileged: true },
  'Fleet Manager': { perms: [P.DASH, P.FLEET_R, P.FLEET_W, P.DOC_VERIFY, P.DEFECT_CLEAR, P.ODO_REVIEW, P.MAINT_APPROVE, P.ENERGY_W, P.ENERGY_APPROVE, P.INCIDENT_W, P.TRACK, P.REPORTS, P.CASE_R, P.EXP_SUBMIT], nav: ['dashboard', 'fleet', 'planning', 'reports'], privileged: true },
  'Operations Manager': { perms: [P.DASH, P.CASE_R, P.CASE_W, P.DECEASED, P.DISPATCH, P.RUN_APPROVE, P.MISSION_CLOSE, P.FLEET_R, P.STAFF_R, P.TIME_W, P.TIME_SUP, P.TRACK, P.INCIDENT_W, P.REPORTS, P.ODO_REVIEW, P.DEFECT_CLEAR, P.EXP_SUBMIT, P.COST_R, P.MORGUE_W, P.INTAKE, P.SALES, P.SFR_ASSIGN, P.TRANSFER, P.FLOWER_ORDER, P.FICHE, P.STORE_R, P.BILL, P.SCHEME_R], nav: ['dashboard', 'operations', 'planning', 'fleet', 'staff', 'reports', 'store', 'billing'], privileged: true },
  'Dispatcher': { perms: [P.DASH, P.CASE_R, P.CASE_W, P.DECEASED, P.DISPATCH, P.FLEET_R, P.STAFF_R, P.TRACK, P.INCIDENT_W, P.TRANSFER, P.FLOWER_ORDER], nav: ['dashboard', 'operations', 'planning', 'fleet'], privileged: true },
  'QC Officer': { perms: [P.DASH, P.CASE_R, P.DECEASED, P.MORGUE_W, P.TRANSFER, P.FLEET_R, P.STAFF_R, P.TRACK, P.STORE_R], nav: ['dashboard', 'operations', 'planning', 'store'] },
  'Florist': { perms: [P.DASH, P.CASE_R, P.FLOWER_SHOP, P.FLOWER_ORDER, P.STORE_R], nav: ['dashboard', 'operations'] },
  'Platform Agent': { perms: [P.DASH, P.CASE_R, P.DECEASED, P.INTAKE, P.SCHEME_R], nav: ['dashboard', 'operations'] },
  'Sales Officer': { perms: [P.DASH, P.CASE_R, P.CASE_W, P.DECEASED, P.INTAKE, P.SALES, P.TRACK, P.FLOWER_ORDER, P.FICHE, P.BILL, P.STORE_R, P.SCHEME_R], nav: ['dashboard', 'operations', 'planning', 'billing', 'store'] },
  'Planning Officer': { perms: [P.DASH, P.CASE_R, P.CASE_W, P.DECEASED, P.DISPATCH, P.FLEET_R, P.STAFF_R, P.TRACK, P.INCIDENT_W, P.TRANSFER, P.FLOWER_ORDER], nav: ['dashboard', 'operations', 'planning', 'fleet'], privileged: true },
  'Store Manager': { perms: [P.DASH, P.CASE_R, P.STORE_R, P.STORE, P.FLOWER_ORDER], nav: ['dashboard', 'operations', 'store'] },
  'Scheme Officer': { perms: [P.DASH, P.CASE_R, P.SCHEME_R, P.SCHEME], nav: ['dashboard', 'scheme'] },
  'Compliance Manager': { perms: [P.DASH, P.SCHEME_R, P.SCHEME, P.KYC, P.AUDIT], nav: ['dashboard', 'scheme'] },
  'SFR': { perms: [P.MOBILE, P.EXP_SUBMIT, P.FICHE], nav: [] },
  'Funeral Coordinator': { perms: [P.DASH, P.CASE_R, P.CASE_W, P.DECEASED, P.SFR_ASSIGN, P.FLOWER_ORDER, P.FICHE, P.STORE_R, P.SCHEME_R], nav: ['dashboard', 'operations'] },
  'HR Officer': { perms: [P.DASH, P.STAFF_R, P.STAFF_W, P.RATES, P.TIME_W, P.TIME_HR, P.PAYROLL, P.EXPORT_CONFIRM, P.REPORTS], nav: ['dashboard', 'staff', 'reports'], privileged: true },
  'Maintenance Officer': { perms: [P.DASH, P.FLEET_R, P.FLEET_W, P.DEFECT_CLEAR, P.ODO_REVIEW, P.INCIDENT_W], nav: ['dashboard', 'fleet'] },
  'Team Leader': { perms: [P.MOBILE, P.EXP_SUBMIT], nav: [] },
  'Driver': { perms: [P.MOBILE, P.EXP_SUBMIT], nav: [] },
  'Funeral Assistant': { perms: [P.MOBILE, P.EXP_SUBMIT], nav: [] },
  'Auditor (read-only)': { perms: READ.filter(p => p !== P.DECEASED), nav: ['dashboard', 'operations', 'fleet', 'staff', 'finance', 'reports', 'settings', 'store', 'billing', 'scheme'], readOnly: true }
};

function hashPassword(pw) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 }); return 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex'); }
function checkPassword(pw, stored) {
  const [, s, h] = String(stored).split('$'); if (!s) return false;
  const c = crypto.scryptSync(String(pw), Buffer.from(s, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(c, Buffer.from(h, 'hex'));
}
function passwordPolicy(pw) { if (!pw || pw.length < 10 || !/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw)) throw new AppError(400, 'WEAK_PASSWORD', 'Password must be at least 10 characters with upper and lower case letters and a digit.'); }
/* RFC 6238 TOTP for multifactor authentication of privileged users */
function b32dec(s) { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = []; for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = a.indexOf(c); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); } for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
function b32enc(buf) { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); let o = ''; for (let i = 0; i < bits.length; i += 5) o += a[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return o; }
function totp(secret, t) { const c = Math.floor((t || Date.now()) / 30000), b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(c)); const h = crypto.createHmac('sha1', b32dec(secret)).update(b).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); }
/** Returns the 30-second step the code belongs to (for replay protection), or 0 when the code is wrong. */
function totpStep(secret, code, after) { const n = Date.now(), c = String(code || '').trim(); for (const d of [-30000, 0, 30000]) { const step = Math.floor((n + d) / 30000); if (step > (after || 0) && totp(secret, n + d) === c) return step; } return 0; }
function checkTotp(secret, code) { return totpStep(secret, code) > 0; }
const envFlag = v => /^(1|true|yes|on)$/i.test(String(v || '').trim());

const IDLE = { erp: 30 * MIN, mobile: 12 * HR };
function login({ username, password, otp, kind, deviceId, deviceLabel, platform, ip }) {
  const u = D.one('SELECT * FROM users WHERE username=?', String(username || '').trim().toLowerCase());
  const fail = () => new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect username or password.');
  if (!u || !u.active) throw fail();
  // Lock-out is per account AND address: failures from one address no longer lock the account for everyone (an attacker could keep
  // the administrator locked). A much higher account-wide threshold still stops attempts spread over many addresses.
  const from = String(ip || 'unknown'), lf = D.one('SELECT * FROM login_failures WHERE user_id=? AND ip=?', u.id, from);
  if ((lf && lf.locked_until > Date.now()) || u.locked_until > Date.now()) throw new AppError(423, 'LOCKED', 'Account temporarily locked after repeated failed sign-ins. Try again later or contact an administrator.');
  if (!checkPassword(password || '', u.pass_hash)) {
    const f = (lf && lf.last_at > Date.now() - 15 * MIN ? lf.failed : 0) + 1;
    D.run('INSERT INTO login_failures(user_id, ip, failed, locked_until, last_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id, ip) DO UPDATE SET failed=excluded.failed, locked_until=excluded.locked_until, last_at=excluded.last_at', u.id, from, f, f >= 5 ? Date.now() + 15 * MIN : 0, Date.now());
    const total = u.failed + 1; D.run('UPDATE users SET failed=?, locked_until=? WHERE id=?', total, total >= 50 ? Date.now() + 15 * MIN : 0, u.id);
    D.audit({ user: { id: u.id, username: u.username, role: u.role }, ip }, 'Security', u.username, 'Failed sign-in', null, { attempts: f, accountAttempts: total }); throw fail();
  }
  const role = ROLES[u.role]; kind = kind === 'mobile' ? 'mobile' : 'erp';
  if (kind === 'erp' && !role.nav.length) throw new AppError(403, 'USE_MOBILE', 'Your role uses the Fleet Connect mobile app.');
  if (kind === 'mobile' && !role.perms.includes(P.MOBILE)) throw new AppError(403, 'NOT_FIELD_ROLE', 'Your role does not use the mobile app.');
  // MFA_REQUIRED in the environment overrides the stored setting (it was documented but ignored before).
  const mfaOn = process.env.MFA_REQUIRED != null && process.env.MFA_REQUIRED !== '' ? envFlag(process.env.MFA_REQUIRED) : D.setting('mfa_required', false);
  const mfaRequired = mfaOn && role.privileged;
  if (u.mfa_secret || mfaRequired) {
    if (!u.mfa_secret) {
      // First sign-in of a privileged account that must use two-step sign-in: after the correct password, the user sets up their own
      // authenticator (the secret is shown only to someone who knows the password) and confirms it with a first code.
      // Without this, a new production database could not be entered at all: only an administrator can enrol others.
      const pending = u.mfa_pending || b32enc(crypto.randomBytes(20)); if (!u.mfa_pending) D.run('UPDATE users SET mfa_pending=? WHERE id=?', pending, u.id);
      const enrol = { secret: pending, otpauth: 'otpauth://totp/ElieSons:' + u.username + '?secret=' + pending + '&issuer=Elie%20%26%20Sons' };
      if (!otp) throw new AppError(401, 'MFA_ENROL', 'Set up two-step sign-in: add this account to your authenticator app, then enter its 6-digit code.', enrol);
      const step = totpStep(pending, otp, 0);
      if (!step) throw new AppError(401, 'MFA_ENROL', 'That code did not match. Check the account in your authenticator app and enter the current code.', enrol);
      D.run('UPDATE users SET mfa_secret=?, mfa_pending=NULL, mfa_last=? WHERE id=?', pending, step, u.id);
      D.audit({ user: { id: u.id, username: u.username, role: u.role }, ip }, 'Security', u.username, 'Two-step sign-in set up at first sign-in', null, null);
    } else {
      if (!otp) throw new AppError(401, 'MFA_REQUIRED', 'Enter the 6-digit code from your authenticator app.');
      const step = totpStep(u.mfa_secret, otp, u.mfa_last || 0);
      if (!step) throw new AppError(401, 'MFA_INVALID', 'Invalid or already used authenticator code.');
      D.run('UPDATE users SET mfa_last=? WHERE id=?', step, u.id);
    }
  }
  D.run('DELETE FROM login_failures WHERE user_id=?', u.id);
  D.run('UPDATE users SET failed=0, locked_until=0 WHERE id=?', u.id);
  let dev = null;
  if (kind === 'mobile') {
    dev = deviceId && D.one('SELECT * FROM devices WHERE id=?', deviceId);
    if (dev && dev.revoked) throw new AppError(403, 'DEVICE_REVOKED', 'This device has been revoked. Contact your supervisor.');
    if (dev && dev.user_id !== u.id) dev = null;
    if (!dev) { dev = { id: 'DEV-' + crypto.randomBytes(5).toString('hex').toUpperCase(), user_id: u.id, label: String(deviceLabel || 'Phone').slice(0, 80), platform: String(platform || '').slice(0, 80), created: Date.now(), last_seen: Date.now(), revoked: 0 }; D.insert('devices', dev); }
  }
  const token = crypto.randomBytes(32).toString('base64url');
  D.insert('sessions', { token_hash: sha256(token), user_id: u.id, device_id: dev ? dev.id : null, kind, created: Date.now(), last_seen: Date.now(), expires: Date.now() + (kind === 'mobile' ? 30 * 24 * HR : 12 * HR), revoked: 0, ip: ip || null });
  D.audit({ user: u, ip, device: dev && dev.id }, 'Security', u.username, 'Signed in (' + kind + ')', null, null);
  return { token, user: publicUser(u), deviceId: dev && dev.id, mustChange: !!u.must_change };
}
function publicUser(u) { const r = ROLES[u.role] || { perms: [], nav: [] }; const e = u.employee_id && D.one('SELECT id,name,roles,branch_id FROM employees WHERE id=?', u.employee_id); return { id: u.id, username: u.username, role: u.role, mustChange: !!u.must_change, employee: e ? { id: e.id, name: e.name, roles: D.J(e.roles, []) } : null, perms: r.perms, nav: r.nav, schemeExternal: SCHEME_EXTERNAL(), simpleUi: /^(1|true|yes|on)$/i.test(String(process.env.SIMPLE_UI || '')), manager: !!r.privileged, readOnly: !!r.readOnly, entityScope: u.entity_scope, branchScope: u.branch_scope }; }
function authenticate(token) {
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in required.');
  const s = D.one('SELECT * FROM sessions WHERE token_hash=?', sha256(token));
  if (!s || s.revoked || s.expires < Date.now()) throw new AppError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
  if (Date.now() - s.last_seen > IDLE[s.kind]) { D.run('UPDATE sessions SET revoked=1 WHERE token_hash=?', s.token_hash); throw new AppError(401, 'SESSION_TIMEOUT', 'Session timed out after inactivity.'); }
  const u = D.one('SELECT * FROM users WHERE id=?', s.user_id); if (!u || !u.active) throw new AppError(401, 'UNAUTHENTICATED', 'Account disabled.');
  if (s.device_id) { const d = D.one('SELECT revoked FROM devices WHERE id=?', s.device_id); if (!d || d.revoked) throw new AppError(403, 'DEVICE_REVOKED', 'Device revoked.'); D.run('UPDATE devices SET last_seen=? WHERE id=?', Date.now(), s.device_id); }
  if (Date.now() - s.last_seen > MIN) D.run('UPDATE sessions SET last_seen=? WHERE token_hash=?', Date.now(), s.token_hash);
  return { user: u, session: s };
}
/** Build the request context used by every handler. */
function context(u, s, ip) {
  const role = ROLES[u.role] || { perms: [] };
  const perms = new Set(role.perms);
  const entities = u.entity_scope === '*' ? null : u.entity_scope.split(','), branches = u.branch_scope === '*' ? null : u.branch_scope.split(',');
  const ctx = {
    user: u, session: s, ip, device: s && s.device_id, now: Date.now(), role: u.role, readOnly: !!role.readOnly, empId: u.employee_id,
    can: p => perms.has(p),
    need(p, what) { if (!perms.has(p)) { D.auditAlways(ctx, 'Security', u.username, 'Permission denied', null, { permission: p, what: what || null }); throw new AppError(403, 'FORBIDDEN', 'Your role (' + u.role + ') is not permitted to ' + (what || p) + '.'); } },
    write(p, what) { if (role.readOnly) { D.auditAlways(ctx, 'Security', u.username, 'Write denied (read-only role)', null, { permission: p }); throw new AppError(403, 'READ_ONLY', 'Read-only users cannot change or approve records.'); } ctx.need(p, what); },
    inScope(branchId, entityId) {
      if (branches && branchId && !branches.includes(branchId)) return false;
      if (entities) { const ent = entityId || (branchId && (D.one('SELECT entity_id FROM branches WHERE id=?', branchId) || {}).entity_id); if (ent && !entities.includes(ent)) return false; }
      return true;
    },
    scope(branchId, entityId, what) { if (!ctx.inScope(branchId, entityId)) throw new AppError(403, 'OUT_OF_SCOPE', 'You do not have access to ' + (what || 'this branch/entity') + '.'); },
    notSelf(createdBy, what) { if (createdBy && createdBy === u.id) throw new AppError(403, 'MAKER_CHECKER', 'You cannot approve ' + (what || 'a record') + ' you submitted yourself (maker-checker control).'); }
  };
  return ctx;
}
/* The scheme is administered in a separate system unless SCHEME_SYSTEM=internal: its menu and its two roles are then not offered. */
const SCHEME_EXTERNAL = () => String(process.env.SCHEME_SYSTEM || 'external').toLowerCase() !== 'internal';
const SCHEME_ROLES = ['Scheme Officer', 'Compliance Manager'];
module.exports = { P, ROLES, SCHEME_EXTERNAL, SCHEME_ROLES, hashPassword, checkPassword, passwordPolicy, totp, checkTotp, totpStep, envFlag, b32enc, login, authenticate, context, publicUser };
