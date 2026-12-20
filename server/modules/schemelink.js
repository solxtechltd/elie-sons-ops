'use strict';
/* Link to the separate Funeral Scheme system (Hamdaan, 20 Dec 2026: "everything concerning scheme is to be handled by another
   system being developed in parallel ... keep it open to be connected").

   By default (SCHEME_SYSTEM unset or 'external') this app no longer administers the scheme: contracts, contributions, arrears, KYC and
   plans live in the scheme system. The former scheme module (server/modules/scheme.js) stays in the code, dormant; SCHEME_SYSTEM=internal
   brings it back.

   What this app keeps:
   1. Hand-off. A case registered (or sorted) as a Scheme client is handed to the scheme system: a row in scheme_handoffs, an alert to
      the coordinator and Sales, an "Open in scheme system" link (setting scheme_system.open_url, with {case} and {fs}), and, when
      scheme_system.webhook_url and SCHEME_LINK_KEY are set, a push of the case to the scheme system (retried each minute).
   2. The answer. The scheme system answers per case: clear or on hold (arrears), the contract, the plan, and optionally the items the
      plan covers. It does so through POST /api/ext/scheme/cases/:id/decision (header X-Scheme-Key = SCHEME_LINK_KEY), or the coordinator
      records it by hand on the case until the two systems are connected.
   3. Its effects. The answer feeds the start gate (billing.startGate: a Scheme case cannot start until the answer is "clear") and the
      fiche technique (the plan, and the covered items at zero).
   The scheme system can also pull: GET /api/ext/scheme/handoffs (cases waiting for an answer) and GET /api/ext/scheme/cases/:id. */
const crypto = require('crypto');
const D = require('../db');
const N = require('../services/notify');
const { AppError, str } = require('../util');

const external = () => String(process.env.SCHEME_SYSTEM || 'external').toLowerCase() !== 'internal';
const schema = `
CREATE TABLE IF NOT EXISTS scheme_handoffs(case_id TEXT PRIMARY KEY, fs_number TEXT, created_at INTEGER NOT NULL, created_by TEXT,
  pushed_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
  status TEXT NOT NULL DEFAULT 'Awaiting answer' CHECK(status IN ('Awaiting answer','Clear','On hold')),
  contract_no TEXT, plan TEXT, arrears_months INTEGER, entitlements TEXT, note TEXT, answered_at INTEGER, answered_by TEXT, answer_source TEXT);
`;
const DEF = { name: 'Scheme system', open_url: '', webhook_url: '' };
const cfg = () => Object.assign({}, DEF, D.setting('scheme_system', {}) || {});
const keyOk = req => {
  const want = process.env.SCHEME_LINK_KEY;
  if (!want) throw new AppError(503, 'NOT_CONFIGURED', 'The scheme system link is not configured on this server (SCHEME_LINK_KEY).');
  const got = String(req.headers['x-scheme-key'] || ''), a = Buffer.from(got), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new AppError(401, 'BAD_KEY', 'Invalid scheme system key.');
};
const sys = (name, now) => ({ user: { id: 'scheme-system', username: name || 'scheme system', role: 'system' }, now: now || Date.now() });
const fill = (tpl, c, h) => tpl ? tpl.replace(/\{case\}/g, encodeURIComponent(c.id)).replace(/\{fs\}/g, encodeURIComponent((h && h.fs_number) || '')) : null;
const row = id => D.one('SELECT * FROM scheme_handoffs WHERE case_id=?', id);

/** Hand a Scheme case to the scheme system (idempotent). Called by intake when a case is registered or sorted as Scheme. */
function handoff(ctx, caseId) {
  if (!external()) return null;
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c || c.client_type !== 'Scheme') return null;
  const sh = D.J(c.call_sheet, {}), fs = sh.fs_number || c.contract_no || null, h = row(caseId);
  if (h) { if (fs && fs !== h.fs_number) D.run('UPDATE scheme_handoffs SET fs_number=?, pushed_at=NULL WHERE case_id=?', fs, caseId); return row(caseId); }
  D.insert('scheme_handoffs', { case_id: caseId, fs_number: fs, created_at: ctx.now || Date.now(), created_by: ctx.user && ctx.user.username, status: 'Awaiting answer', attempts: 0 });
  D.audit(ctx, 'Scheme system', caseId, 'Handed to the scheme system', null, { fs });
  const name = cfg().name, body = 'FS ' + (fs || 'number not given') + ' · the scheme system confirms the contract, arrears and plan.';
  ['Funeral Coordinator', 'Sales Officer'].forEach(role => N.notify({ role, title: 'Scheme case sent to ' + name + ' — ' + caseId, body, link: 'case:' + caseId, dedupe: 'schlink:' + caseId + ':' + role }));
  return row(caseId);
}

/** Record the scheme system's answer (from the scheme system, or by hand by the coordinator / Sales). */
function answer(ctx, caseId, b, source) {
  return D.tx(() => {
    const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case ' + caseId);
    if (c.client_type !== 'Scheme') throw new AppError(409, 'NOT_SCHEME', 'Only a Scheme case is answered by the scheme system.');
    const st = { clear: 'Clear', on_hold: 'On hold', 'on hold': 'On hold' }[String(b.status || '').toLowerCase()];
    if (!st) throw new AppError(400, 'STATUS', 'status must be "clear" or "on_hold".');
    let ent = null;
    if (b.entitlements != null) {
      if (!Array.isArray(b.entitlements)) throw new AppError(400, 'ENTITLEMENTS', 'entitlements must be a list of { item_id, qty }.');
      ent = b.entitlements.map(e => ({ item_id: str(e.item_id, 'item_id', { max: 60 }), qty: Number(e.qty) > 0 ? Number(e.qty) : 1, note: e.note ? String(e.note).slice(0, 120) : null }));
    }
    if (!row(caseId)) D.insert('scheme_handoffs', { case_id: caseId, fs_number: D.J(c.call_sheet, {}).fs_number || null, created_at: ctx.now, created_by: ctx.user.username, status: 'Awaiting answer', attempts: 0 });
    const before = row(caseId);
    const ch = { status: st, contract_no: b.contract_no ? String(b.contract_no).slice(0, 40) : before.contract_no, plan: b.plan ? String(b.plan).slice(0, 40) : before.plan,
      arrears_months: b.arrears_months != null && b.arrears_months !== '' ? Math.max(0, parseInt(b.arrears_months, 10) || 0) : null, note: b.note ? String(b.note).slice(0, 500) : null,
      answered_at: ctx.now, answered_by: ctx.user.username, answer_source: source };
    if (ent) ch.entitlements = JSON.stringify(ent);
    D.update('scheme_handoffs', caseId, ch, 'case_id');
    // the case keeps the contract the scheme system confirmed; the start gate's clearance follows the answer
    if (ch.contract_no && ch.contract_no !== c.contract_no) D.update('cases', caseId, { contract_no: ch.contract_no, contractual: 1 });
    if (D.one("SELECT name FROM sqlite_master WHERE type='table' AND name='scheme_clearances'")) {
      const sc = D.one('SELECT * FROM scheme_clearances WHERE case_id=?', caseId), r = { contract_no: ch.contract_no, status: st === 'Clear' ? 'Cleared' : 'On hold', arrears_months: ch.arrears_months, sheet_arrears: st === 'Clear' ? null : 'On hold in the scheme system', held_at: st === 'Clear' ? null : (sc && sc.held_at) || ctx.now };
      if (sc) D.update('scheme_clearances', caseId, r, 'case_id'); else D.insert('scheme_clearances', Object.assign({ case_id: caseId }, r));
    }
    D.audit(ctx, 'Scheme system', caseId, 'Answer recorded (' + source + ')', { status: before.status, plan: before.plan }, { status: st, plan: ch.plan, contract: ch.contract_no, months: ch.arrears_months }, ch.note);
    const name = cfg().name, msg = st === 'Clear' ? 'Clear' + (ch.plan ? ' · plan ' + ch.plan : '') + ': the case can start.' : 'On hold: ' + (ch.note || 'arrears to settle in the scheme system') + '.';
    ['Funeral Coordinator', 'Sales Officer'].forEach(role => N.notify({ role, title: name + ' answered — ' + caseId, body: msg, prio: st === 'Clear' ? 'Normal' : 'High', link: 'case:' + caseId, dedupe: 'schans:' + caseId + ':' + role + ':' + ctx.now }));
    require('../services/sse').change('case', caseId);
    return out(caseId);
  });
}

/** Start-gate facts for billing.startGate in external mode. */
function gateFacts(c) {
  const h = row(c.id), name = cfg().name;
  if (h && h.status === 'Clear') return { owing: false, months: 0, sheet: null, contract: h.contract_no || c.contract_no || null };
  if (h && h.status === 'On hold') return { owing: true, months: h.arrears_months, sheet: 'On hold in the scheme system', contract: h.contract_no || c.contract_no || null, msg: name + ' has put this case on hold' + (h.note ? ': ' + h.note : ' (arrears to settle there)') + '. The case can start once it answers "clear".' };
  return { owing: true, months: null, sheet: 'Waiting for the scheme system', contract: c.contract_no || null, msg: 'Waiting for ' + name + ' to confirm the contract, arrears and plan. The coordinator can record its answer on the case.' };
}
/** The plan and covered items the scheme system gave for a case (used by the fiche). */
const planFor = caseId => { if (!external()) return null; const h = row(caseId); return h && h.plan ? h.plan : null; };
const entitlementsFor = caseId => { if (!external()) return null; const h = row(caseId); return h && h.entitlements ? D.J(h.entitlements, null) : null; };

function out(caseId) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId), h = row(caseId), k = cfg();
  return { external: external(), system: k.name, connected: !!(process.env.SCHEME_LINK_KEY && k.webhook_url), open_url: c && h ? fill(k.open_url, c, h) : null,
    handoff: h ? Object.assign({}, h, { entitlements: D.J(h.entitlements, null) }) : null };
}
/** What the scheme system receives about a case (pull or push). */
function caseForScheme(c) {
  const sh = D.J(c.call_sheet, {}), h = row(c.id);
  return { case_id: c.id, registered: c.registered ? new Date(c.registered).toISOString() : null, branch_id: c.branch_id,
    fs_number: (h && h.fs_number) || sh.fs_number || null, scheme_holder: sh.scheme_holder || null, scheme_member: sh.scheme_member || null,
    deceased: { name: c.deceased, maiden_name: sh.maiden_name || null, nic: sh.nic || null, date_of_death: c.dod || null, address: sh.deceased_address || null },
    caller: { name: sh.contact_name || null, relation: sh.relationship || null, phone: sh.tel1 || null, phone2: sh.tel2 || null },
    status: h ? h.status : null, answer_url: '/api/ext/scheme/cases/' + encodeURIComponent(c.id) + '/decision' };
}

/* Push: each scheduler run sends cases not yet received by the scheme system (when a webhook address and key are set). */
let pushing = false;
function pushJob() {
  if (!external() || pushing) return 0;
  const k = cfg(), key = process.env.SCHEME_LINK_KEY; if (!k.webhook_url || !key) return 0;
  const due = D.all("SELECT * FROM scheme_handoffs WHERE pushed_at IS NULL AND status='Awaiting answer' AND attempts < 50 ORDER BY created_at LIMIT 20");
  if (!due.length) return 0;
  pushing = true;
  (async () => {
    for (const h of due) {
      const c = D.one('SELECT * FROM cases WHERE id=?', h.case_id); if (!c) continue;
      try {
        const r = await fetch(k.webhook_url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Scheme-Key': key }, body: JSON.stringify({ event: 'case.handed_off', case: caseForScheme(c) }), signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        D.run('UPDATE scheme_handoffs SET pushed_at=?, attempts=attempts+1, last_error=NULL WHERE case_id=?', Date.now(), h.case_id);
      } catch (e) { D.run('UPDATE scheme_handoffs SET attempts=attempts+1, last_error=? WHERE case_id=?', String(e.message).slice(0, 200), h.case_id); }
    }
  })().finally(() => { pushing = false; });
  return due.length;
}
function ensure() { if (external()) require('../services/scheduler').JOBS.schemePush = pushJob; }

function routes(r, { P }) {
  if (!external()) return;
  const caseOf = (ctx, id) => { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case ' + id); ctx.scope(c.branch_id, c.entity_id); return c; };
  r('GET', '/api/scheme-link/config', ctx => { ctx.need(P.CASE_R); const k = cfg(); return { external: external(), name: k.name, has_open_url: !!k.open_url }; });
  r('GET', '/api/cases/:id/scheme-link', (ctx, q, b, req, p) => { ctx.need(P.CASE_R); caseOf(ctx, p.id); return out(p.id); });
  r('POST', '/api/cases/:id/scheme-link/answer', (ctx, q, b, req, p) => {
    if (!ctx.can(P.SFR_ASSIGN) && !ctx.can(P.SALES)) ctx.need(P.SFR_ASSIGN, "record the scheme system's answer");
    ctx.write(ctx.can(P.SFR_ASSIGN) ? P.SFR_ASSIGN : P.SALES, "record the scheme system's answer"); caseOf(ctx, p.id); return answer(ctx, p.id, b, 'by hand');
  });
  r('POST', '/api/cases/:id/scheme-link/resend', (ctx, q, b, req, p) => {
    if (!ctx.can(P.SFR_ASSIGN) && !ctx.can(P.SALES)) ctx.need(P.SFR_ASSIGN, 'send the case to the scheme system again');
    caseOf(ctx, p.id); if (!row(p.id)) handoff(ctx, p.id); D.run('UPDATE scheme_handoffs SET pushed_at=NULL, attempts=0, last_error=NULL WHERE case_id=?', p.id); return out(p.id);
  });
  r('GET', '/api/settings/scheme-system', ctx => { ctx.need(P.SETTINGS); return Object.assign(cfg(), { external: external(), key_set: !!process.env.SCHEME_LINK_KEY }); });
  r('PUT', '/api/settings/scheme-system', (ctx, q, b) => {
    ctx.write(P.SETTINGS, 'configure the scheme system link');
    const url = (v, l) => { const s = String(v || '').trim(); if (s && !/^https:\/\/[^\s]+$/i.test(s)) throw new AppError(400, 'URL', l + ' must start with https://'); return s; };
    const before = cfg(), next = { name: String(b.name || DEF.name).trim().slice(0, 60) || DEF.name, open_url: url(b.open_url, 'The link to open a case'), webhook_url: url(b.webhook_url, 'The address that receives cases') };
    D.setSetting('scheme_system', next); D.audit(ctx, 'Settings', 'scheme_system', 'Changed', before, next, b.reason); return next;
  });
  // ---- for the scheme system (key in X-Scheme-Key) ----
  r('GET', '/api/ext/scheme/handoffs', (ctx, q, b, req) => { keyOk(req); const st = q.status === 'all' ? null : (q.status === 'answered' ? 'answered' : 'Awaiting answer');
    return D.all('SELECT h.case_id FROM scheme_handoffs h ORDER BY h.created_at DESC LIMIT 200').map(x => row(x.case_id)).filter(h => !st || (st === 'answered' ? h.status !== 'Awaiting answer' : h.status === st))
      .map(h => caseForScheme(D.one('SELECT * FROM cases WHERE id=?', h.case_id))); }, { public: true });
  r('GET', '/api/ext/scheme/cases/:id', (ctx, q, b, req, p) => { keyOk(req); const c = D.one('SELECT * FROM cases WHERE id=?', p.id); if (!c || c.client_type !== 'Scheme') throw new AppError(404, 'NOT_FOUND', 'No Scheme case ' + p.id); return caseForScheme(c); }, { public: true });
  r('POST', '/api/ext/scheme/cases/:id/decision', (ctx, q, b, req, p) => { keyOk(req); const res = answer(sys(cfg().name), p.id, b, 'scheme system'); return { ok: true, status: res.handoff.status }; }, { public: true });
}

module.exports = { schema, ensure, routes, external, handoff, answer, gateFacts, planFor, entitlementsFor, caseForScheme };
