#!/usr/bin/env node
'use strict';
/* Invoices, payments and the payment gates (12 Dec spec §2, §3, §5, §8, §9; 26 Nov modules 4, 9 and 12):
   draft invoice from the completed fiche (plan cover at zero), issue, revision after issue (difference draft and credit note,
   clearance invalidated), maker-checker on payments, clearance refused with a balance, scheme arrears start gate, QC 3 after the
   cold room and the payment clearance before the release, funeral run dispatch gate, warn mode, body tags, QC photo references,
   intercompany recharges (idempotent) and the operational and financial close.
   Runs the server on a fresh sample database. Usage: node --no-warnings tests/regression_billing.js */
process.env.SCHEME_SYSTEM = 'internal'; // these checks cover the former in-app scheme (dormant unless SCHEME_SYSTEM=internal); regression_schemelink covers the separate system
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-bill-'));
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
const anon = client(null), erp = {}, mob = {};
async function E(user) { if (!erp[user]) erp[user] = client((await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'erp' })).token); return erp[user]; }
async function M(user) { if (!mob[user]) { const r = await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'mobile', deviceLabel: 'Billing test phone ' + user, platform: 'test' }); mob[user] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; } return mob[user]; }
async function ev(m, type, run, payload) { const e = { id: 'bill' + crypto.randomBytes(12).toString('hex'), type, run_id: run || null, emp_id: m.emp, device_id: m.dev, original_at: Date.now(), payload: payload || {} }; return (await m.api('POST', '/api/mobile/events', { events: [e] })).results[0]; }
const code = p => p.then(() => 'ok', e => e.code || e.message);
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
const DB = () => require('../server/db'), bus = () => require('../server/modules/bus');
const SYS = () => ({ user: { id: 'U-test-fiche', username: 'fiche (test)', role: 'SFR' }, now: Date.now() });
/* the fiche module emits 'fiche.completed'; the test emits it with the lines, as the fiche does inside its own transaction */
const ficheDone = (caseId, rev, lines) => DB().tx(() => bus().emit('fiche.completed', { caseId, rev, lines }, SYS()));
const L = (item_id, label, qty, unit_price, included) => ({ item_id, label: label + ' (synthetic)', qty, unit_price, included: !!included });
const LINES1 = [L('adm_pw', 'Administrative formalities', 1, 1000), L('morgue_n1', 'Morgue night', 2, 500), L('c_loc_pine', 'Coffin pine', 1, 9000), L('hearse', 'Hearse', 1, 3000, true)];
const base = n => ({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'Billing test ' + n + ' (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mr Billing (synthetic)', tel1: '5782 3844', relationship: 'Child', loc_deceased: 'H-VIC' });
const newCase = async n => (await (await E('platform'))('POST', '/api/intake', base(n))).id;
const inv = caseId => DB().all("SELECT * FROM invoices WHERE case_id=? ORDER BY created_at, rowid", caseId);
const all = list => Object.fromEntries(list.map(i => [i, true]));
let CL, A, B;

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const seen = []; bus().on('invoice.changed', p => seen.push(p.caseId));
  const sales = await E('sales'), fin = await E('finance'), fin2 = await E('finance2'), qc = await E('qc'), admin = await E('admin'), disp = await E('dispatcher');
  A = await newCase('A'); B = await newCase('B');
  CL = (await qc('GET', '/api/cases/' + A + '/status')).checklists;

  await test('BL-01', 'Draft invoice built from the completed fiche: plan cover shown at zero, VAT included, idempotent per revision, invoice.changed emitted', async () => {
    const log = [];
    ficheDone(A, 1, LINES1); ficheDone(A, 1, LINES1);
    const d = inv(A); log.push('drafts ' + d.length + ' ' + d[0].status + ' ' + d[0].kind + ' no ' + d[0].no);
    const ls = DB().all('SELECT * FROM invoice_lines WHERE invoice_id=? ORDER BY seq', d[0].id), cover = ls.find(l => l.included);
    log.push('lines ' + ls.length + ' cover ' + cover.label.replace(' (synthetic)', '') + ' ' + cover.amount + ' total ' + d[0].total + ' vat ' + d[0].vat + ' rate ' + d[0].vat_rate);
    log.push('event ' + seen.includes(A));
    const view = await sales('GET', '/api/cases/' + A + '/billing'); log.push('panel ' + view.invoices.length + ' ' + view.clearance.status + ' applies ' + view.clearance.applies + ' blocker ' + view.clearance.blocker);
    log.push('qc cannot see invoices ' + await code(qc('GET', '/api/cases/' + A + '/billing')));
    const want = 'drafts 1 Draft customer no null|lines 4 cover Hearse 0 total 11000 vat 1434.78 rate 0.15|event true|panel 1 Not cleared applies true blocker A draft invoice or credit note is not issued yet|qc cannot see invoices FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-02', 'Issue: only a draft, gap-free number, then never edited; payments need a second person (maker-checker); clearance refused while a balance is due', async () => {
    const log = [], d = inv(A)[0];
    log.push('qc issue ' + await code(qc('POST', '/api/invoices/' + d.id + '/issue')));
    const i1 = await sales('POST', '/api/invoices/' + d.id + '/issue'); log.push('issued ' + /^INV-\d{4}-\d{4}$/.test(i1.no) + ' ' + i1.status + ' balance ' + i1.balance);
    log.push('again ' + await code(sales('POST', '/api/invoices/' + d.id + '/issue')), 'edit ' + await code(sales('PATCH', '/api/invoices/' + d.id, { payer_name: 'Someone else' })), 'cancel ' + await code(sales('POST', '/api/invoices/' + d.id + '/cancel', { reason: 'x' })));
    let locked = 'allowed'; try { DB().run('UPDATE invoice_lines SET amount=1 WHERE invoice_id=?', d.id); } catch (e) { locked = /INVOICE_LOCKED/.test(e.message) ? 'locked' : e.message; } log.push('database ' + locked);
    log.push('clear with balance ' + await code(sales('POST', '/api/cases/' + A + '/clearance', {})));
    const p1 = await sales('POST', '/api/cases/' + A + '/payments', { amount: 11000, method: 'bank transfer', reference: 'TRF-BL-0001' });
    log.push('no reference ' + await code(sales('POST', '/api/cases/' + A + '/payments', { amount: 100, method: 'card' })), 'duplicate ' + await code(sales('POST', '/api/cases/' + A + '/payments', { amount: 100, method: 'bank transfer', reference: 'TRF-BL-0001' })));
    log.push('unconfirmed does not settle ' + await code(sales('POST', '/api/cases/' + A + '/clearance', {})));
    log.push('sales confirms ' + await code(sales('POST', '/api/payments/' + p1.id + '/confirm')));
    const p2 = await fin('POST', '/api/cases/' + A + '/payments', { amount: 50, method: 'cash' });
    log.push('own payment ' + await code(fin('POST', '/api/payments/' + p2.id + '/confirm')), 'reject without reason ' + await code(fin2('POST', '/api/payments/' + p2.id + '/reject', {})));
    await fin2('POST', '/api/payments/' + p2.id + '/reject', { reason: 'Entered twice (test)' });
    const ok = await fin('POST', '/api/payments/' + p1.id + '/confirm'); log.push('confirmed ' + ok.status + ' can clear ' + ok.clearance.can_clear);
    const cl = await sales('POST', '/api/cases/' + A + '/clearance', { note: 'test' }); log.push('cleared ' + cl.status + ' balance ' + cl.balance + ' paid ' + cl.paid);
    const want = 'qc issue FORBIDDEN|issued true Issued balance 11000|again NOT_DRAFT|edit NOT_DRAFT|cancel NOT_DRAFT|database locked|clear with balance BALANCE_DUE|no reference REQUIRED|duplicate DUPLICATE|unconfirmed does not settle BALANCE_DUE|sales confirms FORBIDDEN|own payment MAKER_CHECKER|reject without reason REQUIRED|confirmed Confirmed can clear true|cleared Cleared balance 0 paid 11000';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-03', 'Revision after issue: a draft for the difference and a draft credit note, the issued invoice unchanged, the clearance invalidated until settled', async () => {
    const log = [], issued = inv(A)[0];
    ficheDone(A, 2, [L('adm_pw', 'Administrative formalities', 1, 1000), L('morgue_n1', 'Morgue night', 1, 500), L('c_loc_pine', 'Coffin pine', 1, 9000), L('hearse', 'Hearse', 1, 3000, true), L('chairs', 'Chairs', 20, 40)]);
    const list = inv(A), diff = list.find(i => i.kind === 'customer' && i.status === 'Draft'), cn = list.find(i => i.kind === 'credit');
    log.push('issued unchanged ' + (DB().one('SELECT total FROM invoices WHERE id=?', issued.id).total === 11000));
    log.push('difference ' + diff.total + ' ' + DB().all('SELECT label FROM invoice_lines WHERE invoice_id=?', diff.id).map(l => l.label.replace(' (synthetic)', '')).join(','));
    log.push('credit ' + cn.total + ' for issued ' + (cn.credit_for === issued.id) + ' ' + cn.status);
    const cl = DB().one('SELECT status FROM clearances WHERE case_id=?', A); log.push('clearance ' + cl.status);
    log.push('clear with draft ' + await code(sales('POST', '/api/cases/' + A + '/clearance', {})));
    ficheDone(A, 2, [L('adm_pw', 'Administrative formalities', 1, 1000), L('morgue_n1', 'Morgue night', 1, 500), L('c_loc_pine', 'Coffin pine', 1, 9000), L('hearse', 'Hearse', 1, 3000, true), L('chairs', 'Chairs', 20, 40)]);
    log.push('same revision again ' + inv(A).filter(i => i.status === 'Draft').length + ' drafts');
    const i2 = await sales('POST', '/api/invoices/' + diff.id + '/issue'), c2 = await sales('POST', '/api/invoices/' + cn.id + '/issue');
    log.push('numbers ' + /^INV-/.test(i2.no) + ' ' + /^CN-\d{4}-\d{4}$/.test(c2.no));
    const s = (await sales('GET', '/api/cases/' + A + '/billing')).clearance; log.push('balance ' + s.balance + ' billed ' + s.billed);
    const want = 'issued unchanged true|difference 800 Chairs|credit 500 for issued true Draft|clearance Invalidated|clear with draft DRAFT_INVOICE|same revision again 2 drafts|numbers true true|balance 300 billed 11300';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-04', 'Scheme arrears: the case is put on hold and cannot be activated until Sales records the settlement; a scheme case without arrears starts', async () => {
    const pf = await E('platform'), log = [];
    const s1 = (await pf('POST', '/api/intake', Object.assign(base('S1'), { fs_number: 'CT-81920', scheme_arrears: '4 month(s)', scheme_member: 'Marie Desvaux (synthetic)' }))).id;
    await sales('POST', '/api/cases/' + s1 + '/sort', { client_type: 'Scheme' }); await (await E('coordinator'))('POST', '/api/cases/' + s1 + '/assign-sfr', { sfr_id: 'E13' });
    log.push('activate ' + await code(sales('POST', '/api/cases/' + s1 + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    const hold = DB().one('SELECT * FROM scheme_clearances WHERE case_id=?', s1); log.push('hold ' + hold.status + ' months ' + (hold.arrears_months > 0) + ' intake ' + DB().one('SELECT intake_status FROM cases WHERE id=?', s1).intake_status);
    const board = await sales('GET', '/api/clearance'); log.push('board ' + (board.cases.find(x => x.id === s1) || {}).state);
    log.push('no reference ' + await code(sales('POST', '/api/cases/' + s1 + '/scheme-clearance', { amount: 1200 })), 'qc ' + await code(qc('POST', '/api/cases/' + s1 + '/scheme-clearance', { amount: 1200, payment_ref: 'X' })));
    const ok = await sales('POST', '/api/cases/' + s1 + '/scheme-clearance', { amount: 1200, payment_ref: 'RCPT-BL-0001 (synthetic)' }); log.push('settled ' + ok.status + ' ' + ok.payment_ref.slice(0, 12));
    log.push('activate after settlement ' + await code(sales('POST', '/api/cases/' + s1 + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })));
    const s2 = (await pf('POST', '/api/intake', Object.assign(base('S2'), { fs_number: 'CT-88231', scheme_arrears: 'None' }))).id;
    await sales('POST', '/api/cases/' + s2 + '/sort', { client_type: 'Scheme' }); await (await E('coordinator'))('POST', '/api/cases/' + s2 + '/assign-sfr', { sfr_id: 'E13' });
    log.push('no arrears ' + await code(sales('POST', '/api/cases/' + s2 + '/activate', { service_type: 'Burial', funeral_home: 'FH-RH' })) + ' ' + DB().one('SELECT status FROM scheme_clearances WHERE case_id=?', s2).status);
    const want = 'activate SCHEME_ARREARS|hold On hold months true intake Assigned|board On hold|no reference REQUIRED|qc FORBIDDEN|settled Cleared RCPT-BL-0001|activate after settlement ok|no arrears ok Clear';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-05', 'Release gate: body tag issued at check-in; after the cold room a passing QC 3 is required, then the payment clearance; the release triggers the intercompany recharges', async () => {
    const log = [], ref = DB().one('SELECT internal_ref FROM cases WHERE id=?', A).internal_ref, q = (a, b) => qc('POST', '/api/cases/' + A + '/qc', Object.assign({ action: a }, b));
    const ci = await q('checkin', { idCode: ref, checklist: all(CL.checkin), note: 'Brought in by the test (synthetic)' }); log.push('tag ' + /^ES-\d{4}-\d{5}$/.test(ci.tag));
    await q('prep_approved', { embalmer: 'Test embalmer', checklist: all(CL.prep) }); await q('ready', { checklist: all(CL.ready) });
    log.push('actions before cold room ' + (await qc('GET', '/api/cases/' + A + '/status')).actions.join(','));
    await q('cold_room', { place: 'Bay 3' });
    log.push('actions in cold room ' + (await qc('GET', '/api/cases/' + A + '/status')).actions.join(','));
    log.push('release ' + await code(q('released', { to: 'Hearse team (synthetic)' })));
    const hold = await q('pre_release', { checklist: { [CL.pre_release[0]]: true }, note: 'Make-up to touch up (test)' }); log.push('QC 3 hold ' + hold.status.actions.join(','));
    log.push('release after hold ' + await code(q('released', { to: 'Hearse team (synthetic)' })));
    await q('pre_release', { checklist: all(CL.pre_release) });
    log.push('release unpaid ' + await code(q('released', { to: 'Hearse team (synthetic)' })));
    const refused = DB().one("SELECT action FROM audit_log WHERE entity='Payment gate' AND ref=? ORDER BY id DESC LIMIT 1", A); log.push('refusal audited ' + !!refused);
    // settle the difference: Rs 300 left after the credit note
    const p = await sales('POST', '/api/cases/' + A + '/payments', { amount: 300, method: 'juice', reference: 'JUICE-BL-0001' }); await fin('POST', '/api/payments/' + p.id + '/confirm');
    await sales('POST', '/api/cases/' + A + '/clearance', {});
    const rel = await q('released', { to: 'Hearse team (synthetic)' }); log.push('released ' + rel.ok + ' warning ' + !!rel.warning);
    const ic = DB().all('SELECT kind, amount, status FROM intercompany WHERE case_id=? ORDER BY kind', A); log.push('intercompany ' + ic.map(x => x.kind + ' ' + x.amount + ' ' + x.status).join(', '));
    const want = 'tag true|actions before cold room cold_room,released|actions in cold room cold_room,pre_release|release QC3_REQUIRED|QC 3 hold cold_room,pre_release|release after hold QC3_REQUIRED|release unpaid PAYMENT_NOT_CLEARED|refusal audited true|released true warning false|intercompany mortuary 1500 Draft';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-06', 'Dispatch gate: the funeral run cannot be dispatched without payment clearance; a collection run can; warn mode lets the funeral run go with a warning', async () => {
    const log = [];
    ficheDone(B, 1, LINES1); const d = inv(B).find(i => i.status === 'Draft'); await sales('POST', '/api/invoices/' + d.id + '/issue');
    // free the seeded upcoming operations so the test vehicles and staff are available whatever the time of day
    const upcoming = await disp('GET', '/api/runs?' + new URLSearchParams({ from: ymd(Date.now()), to: ymd(Date.now() + 7 * 864e5) }));
    for (const x of upcoming.filter(x => ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'].includes(x.status))) await disp('POST', '/api/runs/' + x.id + '/transition', { to: 'Cancelled', reason: 'Billing test clean slate' });
    const t0 = Math.ceil((Date.now() + 20 * 60e3) / 300e3) * 300e3, leg = (f, t, o) => Object.assign({ from_loc: f, to_loc: t, wait_min: 10 }, o || {});
    const mk = (kind, vehicle, emp, start) => disp('POST', '/api/operations', { template: null, assign: true, case: { id: B }, missions: [{ kind, name: kind + ' (billing test)', priority: 'Normal', runs: [{ role: 'Billing test run', required_categories: [], required_staff: 1, passengers: 0, prep_min: 10, clean_min: 10, planned_start: iso(start), vehicle_id: vehicle, staff: [{ emp_id: emp, role: 'Driver' }], legs: [leg('BASE-PL', 'FH-RH', { needs_collection: kind === 'Funeral' }), leg('FH-RH', 'BASE-PL')] }] }] });
    const fun = (await mk('Funeral', 'FL-001', 'E10', t0)).runs[0], col = (await mk('Collection', 'FL-009', 'E02', t0)).runs[0];
    for (const [u, r] of [['yannick', fun], ['ravi', col]]) { const m = await M(u), h = await m.api('GET', '/api/mobile/home'); if (!h.attendance) await ev(m, 'clock_in'); await ev(m, 'ack', r); }
    log.push('funeral run ' + await code(disp('POST', '/api/runs/' + fun + '/transition', { to: 'Dispatched' })) + ' ' + DB().one('SELECT status FROM runs WHERE id=?', fun).status);
    log.push('collection run ' + await code(disp('POST', '/api/runs/' + col + '/transition', { to: 'Dispatched' })));
    log.push('sales cannot set warn ' + await code(sales('PUT', '/api/billing/settings', { payment_gate: 'warn' })));
    await admin('PUT', '/api/billing/settings', { payment_gate: 'warn', reason: 'test' });
    log.push('warn mode ' + await code(disp('POST', '/api/runs/' + fun + '/transition', { to: 'Dispatched' })));
    const w = DB().one("SELECT action FROM audit_log WHERE entity='Payment gate' AND ref=? AND action LIKE 'Passed with a warning%' ORDER BY id DESC LIMIT 1", B); log.push('warning audited ' + !!w);
    const alert = DB().one("SELECT title FROM notifications WHERE link=? AND title LIKE 'Body left without payment clearance%' LIMIT 1", 'case:' + B); log.push('finance alerted ' + !!alert);
    // warn mode at the morgue release: the release goes through and says why
    const ref = DB().one('SELECT internal_ref FROM cases WHERE id=?', B).internal_ref, q = (a, b) => qc('POST', '/api/cases/' + B + '/qc', Object.assign({ action: a }, b));
    await q('checkin', { idCode: ref, checklist: all(CL.checkin), note: 'Brought in by the test (synthetic)' }); await q('prep_approved', { embalmer: 'Test embalmer', checklist: all(CL.prep) }); await q('ready', { checklist: all(CL.ready) });
    const rel = await q('released', { to: 'Hearse team (synthetic)' }); log.push('release in warn mode ' + rel.ok + ' warning ' + /Payment clearance/.test(rel.warning || ''));
    await admin('PUT', '/api/billing/settings', { payment_gate: 'block', reason: 'test' });
    const want = 'funeral run PAYMENT_NOT_CLEARED Confirmed|collection run ok|sales cannot set warn FORBIDDEN|warn mode ok|warning audited true|finance alerted true|release in warn mode true warning true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-07', 'Body tags: one per case, issued in sequence with no gap; a cancelled tag stays on record and the replacement takes the next number', async () => {
    const log = [], tags = DB().all("SELECT * FROM body_tags WHERE case_id IN (?, ?) ORDER BY tag", A, B), n = t => +t.tag.slice(-5);
    log.push('consecutive ' + (n(tags[1]) === n(tags[0]) + 1));
    log.push('second for the same case ' + ((await qc('POST', '/api/cases/' + B + '/body-tags')).tag === tags[1].tag));
    log.push('cancel without reason ' + await code(qc('POST', '/api/body-tags/' + tags[1].tag + '/cancel', {})), 'sales ' + await code(sales('POST', '/api/body-tags/' + tags[1].tag + '/cancel', { reason: 'x' })));
    await qc('POST', '/api/body-tags/' + tags[1].tag + '/cancel', { reason: 'Label damaged (test)' });
    const nw = await qc('POST', '/api/cases/' + B + '/body-tags'); log.push('replacement next ' + (+nw.tag.slice(-5) === n(tags[1]) + 1));
    const list = await qc('GET', '/api/cases/' + B + '/body-tags'); log.push('kept ' + list.map(t => t.status).join(','));
    let del = 'allowed'; try { DB().run('DELETE FROM body_tags WHERE tag=?', tags[1].tag); } catch (e) { del = /BODY_TAG_KEPT/.test(e.message) ? 'kept' : e.message; } log.push('delete ' + del);
    const label = await qc('GET', '/api/body-tags/' + nw.tag); log.push('label ' + label.case_id + ' ' + label.status);
    const want = 'consecutive true|second for the same case true|cancel without reason REQUIRED|sales FORBIDDEN|replacement next true|kept Cancelled,Active|delete kept|label ' + B + ' Active';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-08', 'QC photo references only (never the photo), deletion due 60–90 days later, deletion confirmed', async () => {
    const log = [];
    log.push('photo data refused ' + await code(qc('POST', '/api/cases/' + A + '/qc-photos', { checkpoint: 'entrance', ref: 'data:image/png;base64,AAAA' })));
    log.push('bad checkpoint ' + await code(qc('POST', '/api/cases/' + A + '/qc-photos', { checkpoint: 'lunch', ref: 'QC-PHONE-1 / album 12' })));
    const p = await qc('POST', '/api/cases/' + A + '/qc-photos', { checkpoint: 'entrance', ref: 'QC-PHONE-1 / album 12 (synthetic)' });
    const days = Math.round((Date.parse(p.delete_by) - Date.parse(ymd(Date.now()))) / 864e5); log.push('delete in ' + days + ' days');
    const due = await qc('GET', '/api/qc-photos/due?until=' + ymd(Date.now() + 100 * 864e5)); log.push('due list ' + due.some(x => x.id === p.id));
    await qc('POST', '/api/qc-photos/' + p.id + '/deleted', { note: 'Deleted from the company phone (test)' });
    log.push('again ' + await code(qc('POST', '/api/qc-photos/' + p.id + '/deleted', {})), 'off the list ' + !(await qc('GET', '/api/qc-photos/due?until=' + ymd(Date.now() + 100 * 864e5))).some(x => x.id === p.id));
    const want = 'photo data refused NO_PHOTOS|bad checkpoint CHECKPOINT|delete in 90 days|due list true|again ALREADY_DONE|off the list true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-09', 'Intercompany recharges are idempotent (retries never duplicate) and move Draft → PO raised → Invoiced; MRA status is manual with no second submission', async () => {
    const log = [], n0 = DB().one('SELECT COUNT(*) n FROM intercompany WHERE case_id=?', A).n;
    const g1 = await sales('POST', '/api/cases/' + A + '/intercompany/generate'), g2 = await sales('POST', '/api/cases/' + A + '/intercompany/generate');
    log.push('same ids ' + (JSON.stringify(g1.ids) === JSON.stringify(g2.ids)) + ' rows ' + (DB().one('SELECT COUNT(*) n FROM intercompany WHERE case_id=?', A).n === n0));
    let dup = 'allowed'; try { DB().run("INSERT INTO intercompany(id, case_id, from_entity, to_entity, kind, amount, status, source_key) VALUES('IC-DUP', ?, 'x', 'y', 'mortuary', 1, 'Draft', ?)", A, 'mortuary:' + A); } catch (e) { dup = /UNIQUE/.test(e.message) ? 'unique' : e.message; } log.push('source key ' + dup);
    const id = g1.ids[0];
    log.push('sales advance ' + await code(sales('POST', '/api/intercompany/' + id + '/advance', {})));
    const po = await fin('POST', '/api/intercompany/' + id + '/advance', {}); log.push(po.status + ' ' + /^PO-/.test(po.po_ref) + ' ' + /^SO-/.test(po.so_ref));
    log.push('invoice without ref ' + await code(fin('POST', '/api/intercompany/' + id + '/advance', {})));
    log.push((await fin('POST', '/api/intercompany/' + id + '/advance', { invoice_ref: 'MORT-INV-1 (synthetic)' })).status);
    const i1 = inv(A).find(i => i.status === 'Issued' && i.kind === 'customer');
    log.push('mra skip ' + await code(fin('POST', '/api/invoices/' + i1.id + '/mra', { status: 'Accepted' })));
    await fin('POST', '/api/invoices/' + i1.id + '/mra', { status: 'Submitted', ref: 'MRA-TEST-1' }); await fin('POST', '/api/invoices/' + i1.id + '/mra', { status: 'Accepted' });
    log.push('mra twice ' + await code(fin('POST', '/api/invoices/' + i1.id + '/mra', { status: 'Submitted' })), 'sales mra ' + await code(sales('POST', '/api/invoices/' + i1.id + '/mra', { status: 'Submitted' })));
    const want = 'same ids true rows true|source key unique|sales advance FORBIDDEN|PO raised true true|invoice without ref REQUIRED|Invoiced|mra skip INVALID_TRANSITION|mra twice INVALID_TRANSITION|sales mra FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-10', 'Case close: operational close needs the checklist (QC photo references, release) and a deviations note; financial close needs every invoice issued and settled, then emits case.closed', async () => {
    const log = [], closed = []; bus().on('case.closed', p => closed.push(p.caseId));
    log.push('no deviations ' + await code(sales('POST', '/api/cases/' + B + '/close/operational', {})));
    log.push('missing photos ' + await code(sales('POST', '/api/cases/' + B + '/close/operational', { deviations: 'None' })));
    await qc('POST', '/api/cases/' + B + '/qc-photos', { checkpoint: 'entrance', ref: 'QC-PHONE-1 / album 13 (synthetic)' });
    log.push('financial first ' + await code(fin('POST', '/api/cases/' + B + '/close/financial')));
    const op = await sales('POST', '/api/cases/' + B + '/close/operational', { deviations: 'None' }); log.push('operational ' + !!op.operational_at);
    log.push('unpaid ' + await code(fin('POST', '/api/cases/' + B + '/close/financial')));
    const due = (await fin('GET', '/api/cases/' + B + '/billing')).clearance.balance;
    const p = await sales('POST', '/api/cases/' + B + '/payments', { amount: due, method: 'cheque', reference: 'CHQ-BL-0001' });
    log.push('to confirm ' + await code(fin('POST', '/api/cases/' + B + '/close/financial')));
    await fin('POST', '/api/payments/' + p.id + '/confirm');
    log.push('sales financial ' + await code(sales('POST', '/api/cases/' + B + '/close/financial')));
    const f = await fin('POST', '/api/cases/' + B + '/close/financial'); log.push('financial ' + !!f.financial_at + ' event ' + closed.includes(B));
    log.push('intercompany ' + DB().all('SELECT kind FROM intercompany WHERE case_id=?', B).map(x => x.kind).join(','));
    log.push('off the clearance board ' + !(await sales('GET', '/api/clearance')).cases.some(x => x.id === B));
    const want = 'no deviations REQUIRED|missing photos CLOSE_CHECKLIST|financial first NOT_OPERATIONALLY_CLOSED|operational true|unpaid BALANCE_DUE|to confirm PAYMENT_TO_CONFIRM|sales financial FORBIDDEN|financial true event true|intercompany mortuary|off the clearance board true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('BL-11', 'Demo data and the lists: one demo case cleared, one with a balance due; payments to confirm listed for the checker; audit chain intact', async () => {
    const log = [], board = await fin('GET', '/api/clearance?days=7'), states = board.cases.map(c => c.state);
    log.push('demo cleared ' + states.includes('Cleared') + ' balance due ' + states.includes('Balance due'));
    const p = await sales('POST', '/api/cases/' + A + '/payments', { amount: 10, method: 'cash', note: 'Overpayment test' });
    const pend = await fin('GET', '/api/payments?status=Recorded'); log.push('to confirm ' + pend.some(x => x.id === p.id) + ' mine for sales ' + (await sales('GET', '/api/payments?status=Recorded')).find(x => x.id === p.id).mine);
    const invs = await fin('GET', '/api/invoices?kind=credit'); log.push('credit filter ' + (invs.length > 0 && invs.every(i => i.kind === 'credit')));
    log.push('audit ' + DB().verifyAuditChain().ok);
    const want = 'demo cleared true balance due true|to confirm true mine for sales true|credit filter true|audit true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const passed = results.filter(r => r.pass).length;
  console.log('\n' + passed + '/' + results.length + ' passed');
  srv.close(); setTimeout(() => process.exit(passed === results.length ? 0 : 1), 200);
})().catch(e => { console.error(e); process.exit(1); });
