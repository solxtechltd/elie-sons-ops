#!/usr/bin/env node
'use strict';
/* Funeral Scheme administration — onboarding with KYC and Compliance approval, member deaths (single vs family contracts),
   monthly contribution invoices (INVYYYY/MM/NNNN, never twice), payments and arrears ageing, batch edits, the plan entitlements
   editor, Repatriation and Tombscare. Runs the server on a fresh sample database. Usage: node --no-warnings tests/regression_scheme.js */
process.env.SCHEME_SYSTEM = 'internal'; // these checks cover the former in-app scheme (dormant unless SCHEME_SYSTEM=internal); regression_schemelink covers the separate system
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-scheme-'));
const PW = 'ElieSons2026', TZ = 4 * 3600e3;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), ym = ms => ymd(ms).slice(0, 7);
const addM = (s, n) => { const [y, m] = s.split('-').map(Number), t = y * 12 + m - 1 + n; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); };
let BASE;
const results = [];
function client(token) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get('content-type') || ''; const j = ct.includes('json') ? await r.json() : { text: await r.text(), type: ct };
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
const pdf = n => ({ name: 'kyc-' + n + '.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n% synthetic test document ' + n + '\n').toString('base64'), purpose: 'kyc' });
const upload = async (who, n) => (await (await E(who))('POST', '/api/files', pdf(n))).id;
const call = o => Object.assign({ branch_id: 'B1', call_at: iso(Date.now() - 5 * 60e3), deceased: 'Scheme test (synthetic)', dod: ymd(Date.now()), cause: 'Natural', contact_name: 'Mr Test (synthetic)', tel1: '5782 3844', relationship: 'Child', death_place: 'Mauritius' }, o);
const enc = encodeURIComponent;
let NEWNO = null;

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;

  await test('SC-01', 'Onboarding: KYC documents and Compliance approval before the contract number is assigned and cover starts', async () => {
    const sc = await E('scheme'), co = await E('compliance'), log = [];
    const c = await sc('POST', '/api/scheme/contracts', { holder: 'Nouvel family (synthetic)', scheme: 'Family Plan Gold', kind: 'Family', payment_mode: 'Cash', members: [{ name: 'Ana Nouvel (synthetic)', nic: 'n0101801200011', rel: 'Principal' }, { name: 'Luc Nouvel (synthetic)', nic: 'N0202801200028', rel: 'Spouse' }] });
    log.push('created ' + c.status + ' ' + /^TMP-\d{4}$/.test(c.no));
    log.push('dup NIC ' + await code(sc('POST', '/api/scheme/contracts', { holder: 'Dup (synthetic)', scheme: 'Individual Plan', members: [{ name: 'X (synthetic)', nic: 'N0101801200011' }] })));
    log.push('single with two ' + await code(sc('POST', '/api/scheme/contracts', { holder: 'Two (synthetic)', scheme: 'Individual Plan', kind: 'Single', members: [{ name: 'A (synthetic)' }, { name: 'B (synthetic)' }] })));
    log.push('bad plan ' + await code(sc('POST', '/api/scheme/contracts', { holder: 'P (synthetic)', scheme: 'Plan Z', members: [{ name: 'A (synthetic)' }] })));
    log.push('approve now ' + await code(co('POST', '/api/scheme/contracts/' + c.no + '/approve', {})));
    const ids = {};
    for (const t of ['NIC', 'Proof of address', 'Signed contract', 'Marriage certificate']) ids[t] = (await sc('POST', '/api/scheme/contracts/' + c.no + '/kyc', { doc_type: t, file_id: await upload('scheme', t) })).id;
    log.push('scheme reviews ' + await code(sc('POST', '/api/scheme/kyc/' + ids.NIC + '/review', { decision: 'Approved' })));
    for (const t of ['NIC', 'Proof of address', 'Signed contract']) await co('POST', '/api/scheme/kyc/' + ids[t] + '/review', { decision: 'Approved' });
    log.push('reject without reason ' + await code(co('POST', '/api/scheme/kyc/' + ids['Marriage certificate'] + '/review', { decision: 'Rejected' })));
    await co('POST', '/api/scheme/kyc/' + ids['Marriage certificate'] + '/review', { decision: 'Rejected', note: 'Illegible scan' });
    const d1 = await sc('GET', '/api/scheme/contracts/' + c.no); log.push('missing ' + d1.kyc.missing.join(','));
    log.push('approve missing ' + await code(co('POST', '/api/scheme/contracts/' + c.no + '/approve', {})));
    // the compliance manager cannot review a document they uploaded themselves
    const own = (await co('POST', '/api/scheme/contracts/' + c.no + '/kyc', { doc_type: 'Marriage certificate', file_id: await upload('compliance', 'own') })).id;
    log.push('own document ' + await code(co('POST', '/api/scheme/kyc/' + own + '/review', { decision: 'Approved' })));
    const again = (await sc('POST', '/api/scheme/contracts/' + c.no + '/kyc', { doc_type: 'Marriage certificate', file_id: await upload('scheme', 'again') })).id;
    await co('POST', '/api/scheme/kyc/' + again + '/review', { decision: 'Approved' });
    const ok = await co('POST', '/api/scheme/contracts/' + c.no + '/approve', {}); NEWNO = ok.no;
    log.push('approved ' + ok.status + ' ' + /^FS-\d{6}$/.test(ok.no) + ' temp kept ' + (ok.temp_ref === c.no));
    const d2 = await sc('GET', '/api/scheme/contracts/' + enc(ok.no));
    log.push('members ' + d2.members.length + ' kyc ' + d2.kyc.docs.length + ' months ' + d2.months_outstanding + ' old ref ' + await code(sc('GET', '/api/scheme/contracts/' + c.no)));
    const pf = await E('platform'), look = await pf('GET', '/api/intake/scheme/' + enc(ok.no)); log.push('first call sees ' + look.status + ' ' + look.members.length);
    // maker-checker: whoever registered a contract cannot approve it
    const ad = await E('admin'), mine = await ad('POST', '/api/scheme/contracts', { holder: 'Admin made (synthetic)', scheme: 'Individual Plan', members: [{ name: 'Solo (synthetic)', nic: 'S0303801200035' }] });
    log.push('maker approves ' + await code(ad('POST', '/api/scheme/contracts/' + mine.no + '/approve', {})));
    const a = DB().all("SELECT action FROM audit_log WHERE entity IN ('Scheme contract','KYC document') AND ref IN (?, ?)", ok.no, c.no).map(x => x.action);
    log.push('audited ' + a.includes('Approved and activated (KYC complete)') + ' ' + a.filter(x => /^Document approved/.test(x)).length);
    const want = 'created Pending true|dup NIC DUPLICATE_MEMBER|single with two MEMBERS|bad plan PLAN|approve now KYC_INCOMPLETE|scheme reviews FORBIDDEN|reject without reason REQUIRED|missing Marriage certificate|approve missing KYC_INCOMPLETE|own document MAKER_CHECKER|approved Active true temp kept true|members 2 kyc 6 months 0 old ref NOT_FOUND|first call sees Active 2|maker approves MAKER_CHECKER|audited true 4';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SC-02', 'Payments move "paid to" and settle invoices; arrears ageing buckets; search by NIC', async () => {
    const sc = await E('scheme'), log = [], cur = ym(Date.now());
    const ar = await sc('GET', '/api/scheme/arrears'); const row = ar.rows.find(x => x.no === 'CT-81920');
    log.push('CT-81920 ' + row.months_outstanding + ' ' + row.bucket + ' Rs ' + row.arrears_amount, 'buckets ' + ar.buckets.map(b => b.contracts).join(','));
    const byNic = await sc('GET', '/api/scheme/arrears?q=' + enc('d1712621200052')); log.push('nic ' + byNic.rows.map(x => x.no).join(','));
    log.push('no reference ' + await code(sc('POST', '/api/scheme/contracts/CT-81920/payments', { amount: 1000, period_to: cur, method: 'Cash' })));
    log.push('already paid ' + await code(sc('POST', '/api/scheme/contracts/CT-88231/payments', { amount: 300, period_to: cur, method: 'Cash', reference: 'R1' })));
    log.push('sales pays ' + await code((await E('sales'))('POST', '/api/scheme/contracts/CT-81920/payments', { amount: 1000, period_to: cur, method: 'Cash', reference: 'R2' })));
    const before = DB().all("SELECT status FROM scheme_invoices WHERE contract_no='CT-81920'").map(x => x.status).join(',');
    const p = await sc('POST', '/api/scheme/contracts/CT-81920/payments', { amount: 1000, period_to: cur, method: 'Cash', reference: 'RCPT-T-001' });
    const c = DB().one("SELECT paid_to, last_paid FROM contracts WHERE no='CT-81920'");
    log.push('paid ' + (c.paid_to === cur) + ' ' + (c.last_paid === ymd(Date.now())) + ' months ' + p.months_outstanding, 'invoices ' + before + ' -> ' + DB().all("SELECT status FROM scheme_invoices WHERE contract_no='CT-81920'").map(x => x.status).join(','));
    // amount only: months worked out from the contribution (Individual Plan, synthetic 100 a month)
    DB().run("UPDATE contracts SET paid_to=? WHERE no='CT-80455'", addM(cur, -4));
    const q = await sc('POST', '/api/scheme/contracts/CT-80455/payments', { amount: 250, method: 'Bank transfer', reference: 'BT-T-002' }); log.push('from amount ' + (q.paid_to === addM(cur, -2)));
    const ar2 = await sc('GET', '/api/scheme/arrears'); log.push('CT-81920 listed ' + ar2.rows.some(x => x.no === 'CT-81920') + ' CT-80455 ' + (ar2.rows.find(x => x.no === 'CT-80455') || {}).bucket);
    const want = 'CT-81920 4 4–6 months Rs 800|buckets 3,0,0,0,1,0|nic CT-81920|no reference REQUIRED|already paid PERIOD_TO|sales pays FORBIDDEN|paid true true months 0|invoices Issued,Issued -> Paid,Paid|from amount true|CT-81920 listed false CT-80455 1 month';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SC-03', 'A death on a single contract closes it after validation; on a family contract only that member closes and cover continues', async () => {
    const sc = await E('scheme'), co = await E('compliance'), pf = await E('platform'), log = [];
    const single = await pf('POST', '/api/intake', call({ fs_number: 'CT-80455', scheme_member: 'Henri Moutou (synthetic)' }));
    const fam = await pf('POST', '/api/intake', call({ fs_number: 'CT-88231', scheme_member: 'Jean Rivière (synthetic)' }));
    const s = await sc('GET', '/api/scheme/contracts/CT-80455'), f = await sc('GET', '/api/scheme/contracts/CT-88231');
    log.push('kinds ' + s.kind + '/' + f.kind, 'cases listed ' + s.cases.some(x => x.id === single.id));
    log.push('no case ' + await code(sc('POST', '/api/scheme/contracts/CT-80455/members/' + s.members[0].id + '/close', { status: 'Deceased', reason: 'Death notified' })));
    log.push('wrong contract ' + await code(sc('POST', '/api/scheme/contracts/CT-88231/members/' + f.members[1].id + '/close', { status: 'Deceased', reason: 'Death', case_id: single.id })));
    log.push('sales closes ' + await code((await E('sales'))('POST', '/api/scheme/contracts/CT-80455/members/' + s.members[0].id + '/close', { reason: 'Death', case_id: single.id })));
    const r1 = await sc('POST', '/api/scheme/contracts/CT-80455/members/' + s.members[0].id + '/close', { status: 'Deceased', reason: 'Death notified on the first call', case_id: single.id });
    log.push('single ' + r1.contract_status + ' remaining ' + r1.remaining);
    log.push('scheme closes contract ' + await code(sc('POST', '/api/scheme/contracts/CT-80455/close', { reason: 'Death validated' })));
    log.push('no reason ' + await code(co('POST', '/api/scheme/contracts/CT-80455/close', {})));
    const cl = await co('POST', '/api/scheme/contracts/CT-80455/close', { reason: 'Death of the only member validated' }); log.push('closed ' + cl.status);
    const r2 = await sc('POST', '/api/scheme/contracts/CT-88231/members/' + f.members[1].id + '/close', { status: 'Deceased', reason: 'Death notified', case_id: fam.id });
    log.push('family ' + r2.contract_status + ' remaining ' + r2.remaining);
    log.push('same case twice ' + await code(sc('POST', '/api/scheme/contracts/CT-88231/members/' + f.members[0].id + '/close', { status: 'Deceased', reason: 'x', case_id: fam.id })));
    const m = DB().one('SELECT * FROM scheme_members WHERE id=?', f.members[1].id), snap = JSON.parse(m.entitlements_snapshot);
    log.push('member ' + m.status + ' linked ' + (m.case_id === fam.id) + ' snapshot ' + snap.plan + ' ' + (snap.items.length > 0));
    const look = await pf('GET', '/api/intake/scheme/CT-88231'); log.push('first call sees ' + look.status + ' ' + look.members.map(x => x.status || 'Active').join(','));
    log.push('pay closed beyond ' + await code(sc('POST', '/api/scheme/contracts/CT-80455/payments', { amount: 100, period_to: addM(ym(Date.now()), 1), method: 'Cash', reference: 'X' })));
    const want = 'kinds Single/Family|cases listed true|no case CASE_REQUIRED|wrong contract CASE_CONTRACT|sales closes FORBIDDEN|single Closure pending remaining 0|scheme closes contract FORBIDDEN|no reason REQUIRED|closed Closed|family Active remaining 1|same case twice DUPLICATE_CLAIM|member Deceased linked true snapshot Family Plan Gold true|first call sees Active Active,Deceased|pay closed beyond PERIOD_TO';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SC-04', 'Monthly invoicing: INVYYYY/MM/NNNN gap-free, a rerun never duplicates, closed contracts are skipped', async () => {
    const fi = await E('finance'), log = [], cur = ym(Date.now());
    log.push('future ' + await code(fi('POST', '/api/scheme/invoices/run', { period: addM(cur, 1) })));
    const r = await fi('POST', '/api/scheme/invoices/run', {});
    const rows = DB().all('SELECT * FROM scheme_invoices WHERE period=? ORDER BY id', cur), nos = rows.map(x => x.contract_no);
    log.push('period ' + (r.period === cur) + ' day ' + r.issue_date.slice(8), 'created ' + r.created.length + ' ' + nos.join(','));
    log.push('format ' + rows.every(x => /^INV\d{4}\/\d{2}\/\d{4}$/.test(x.id)) + ' gap-free ' + rows.every((x, i) => +x.id.slice(-4) === i + 1) + ' vat ' + rows.map(x => x.vat).join(','));
    log.push('skipped closed ' + !nos.includes('CT-80455') + ' pending ' + !nos.some(n => /^TMP-/.test(n)));
    const again = await fi('POST', '/api/scheme/invoices/run', { period: cur }); log.push('rerun created ' + again.created.length + ' already ' + again.already);
    const paid = rows.find(x => x.contract_no === 'CT-88231'); log.push('prepaid ' + paid.status);
    const inv = rows.find(x => x.contract_no === NEWNO);
    log.push('cancel no reason ' + await code(fi('POST', '/api/scheme/invoices/' + enc(inv.id) + '/cancel', {})));
    await fi('POST', '/api/scheme/invoices/' + enc(inv.id) + '/cancel', { reason: 'Issued in error (test)' });
    const third = await fi('POST', '/api/scheme/invoices/run', { period: cur }); log.push('after cancel created ' + third.created.length + ' status ' + DB().one('SELECT status FROM scheme_invoices WHERE id=?', inv.id).status);
    const list = await (await E('sales'))('GET', '/api/scheme/invoices?period=' + cur); log.push('sales lists ' + list.rows.length);
    log.push('sales runs ' + await code((await E('sales'))('POST', '/api/scheme/invoices/run', {})));
    const want = 'future FUTURE_PERIOD|period true day 25|created 3 ' + ['CT-81920', 'CT-88231', NEWNO].sort().join(',') + '|format true gap-free true vat 0,0,0|skipped closed true pending true|rerun created 0 already 3|prepaid Paid|cancel no reason REQUIRED|after cancel created 0 status Cancelled|sales lists 3|sales runs FORBIDDEN';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SC-05', 'Plan entitlements editor round trip; the fiche reads the same list through core.entitlementsFor', async () => {
    const sc = await E('scheme'), log = [];
    const plans = await sc('GET', '/api/scheme/plans'); log.push('plans ' + plans.map(p => p.code).join(','));
    const g = await sc('GET', '/api/scheme/plans/' + enc('Family Plan') + '/entitlements'); log.push('before ' + g.items.length + ' labelled ' + g.items.every(i => i.label && i.label !== i.item_id) + ' catalogue ' + (g.catalogue.length > 50));
    log.push('unknown item ' + await code(sc('PUT', '/api/scheme/plans/' + enc('Family Plan') + '/entitlements', { items: [{ item_id: 'gold_bars', qty: 1 }] })));
    log.push('twice ' + await code(sc('PUT', '/api/scheme/plans/' + enc('Family Plan') + '/entitlements', { items: [{ item_id: 'chairs', qty: 1 }, { item_id: 'chairs', qty: 2 }] })));
    log.push('sales edits ' + await code((await E('sales'))('PUT', '/api/scheme/plans/' + enc('Family Plan') + '/entitlements', { items: [] })));
    const v0 = DB().one("SELECT version FROM scheme_plans WHERE code='Family Plan'").version;
    const put = await sc('PUT', '/api/scheme/plans/' + enc('Family Plan') + '/entitlements', { items: [{ item_id: 'c_loc_teak', qty: 1 }, { item_id: 'chairs', qty: 30 }, { item_id: 'marquee', qty: 2, note: 'Two marquees (synthetic)' }], reason: 'Plan review (test)' });
    log.push('saved ' + put.items + ' version +' + (put.version - v0));
    const g2 = await sc('GET', '/api/scheme/plans/' + enc('Family Plan') + '/entitlements'); log.push('after ' + g2.items.map(i => i.item_id + 'x' + i.qty).sort().join(','));
    const core = require('../server/modules/core'); log.push('core ' + core.entitlementsFor('Family Plan').map(i => i.item_id + 'x' + i.qty).sort().join(','));
    const np = await sc('POST', '/api/scheme/plans', { code: 'Plan H (synthetic)', name: 'Plan H', monthly_contribution: 50 });
    await sc('PUT', '/api/scheme/plans/' + enc('Plan H (synthetic)') + '/entitlements', { items: [{ item_id: 'tr_pw' }] }); log.push('new plan ' + np.version + ' ' + core.entitlementsFor('Plan H (synthetic)').length);
    log.push('audited ' + DB().all("SELECT id FROM audit_log WHERE entity='Scheme plan' AND action='Entitlements changed' AND ref='Family Plan'").length);
    const want = 'plans Family Plan,Family Plan Gold,Individual Plan|before 9 labelled true catalogue true|unknown item ITEM|twice ITEM|sales edits FORBIDDEN|saved 3 version +1|after c_loc_teakx1,chairsx30,marqueex2|core c_loc_teakx1,chairsx30,marqueex2|new plan 1 1|audited 1';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  let REPCASE = null;
  await test('SC-06', 'Repatriation: linked to the funeral case, step-by-step status, checklist entered by the team, approvals and costs', async () => {
    const op = await E('ops'), pf = await E('platform'), log = [];
    const k = await pf('POST', '/api/intake', call({ death_place: 'Outside Mauritius', death_country: 'France' })); REPCASE = k.id;
    const l0 = await op('GET', '/api/scheme/repatriations'); log.push('waiting ' + l0.waiting.some(x => x.id === k.id && x.death_country === 'France'));
    log.push('no responsible ' + await code(op('POST', '/api/scheme/repatriations', { case_id: k.id })));
    const rp = await op('POST', '/api/scheme/repatriations', { case_id: k.id, direction: 'inbound', destination: 'PAS depot', responsible: 'Operations Manager' });
    log.push('duplicate ' + await code(op('POST', '/api/scheme/repatriations', { case_id: k.id, responsible: 'x' })));
    const one = await op('GET', '/api/scheme/repatriations/' + rp.id); log.push('origin ' + one.origin_country + ' docs ' + one.docs.length + ' ' + one.status);
    log.push('skip ' + await code(op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'Booked' })));
    await op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'Documents' });
    log.push('empty checklist ' + await code(op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'Booked' })));
    log.push('waived no note ' + await code(op('PATCH', '/api/scheme/repatriations/' + rp.id, { docs: [{ name: 'Transit permit', status: 'Waived' }] })));
    await op('PATCH', '/api/scheme/repatriations/' + rp.id, { docs: [{ name: 'Death certificate (France)', status: 'Received' }, { name: 'Transit permit', status: 'Waived', note: 'Not needed per the consulate (test)' }] });
    log.push('not ready ' + await code(op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'Booked' })));
    const d = (await op('GET', '/api/scheme/repatriations/' + rp.id)).docs; d[0].status = 'Ready'; d.push({ name: 'Sealed coffin certificate', status: 'Ready' });
    await op('PATCH', '/api/scheme/repatriations/' + rp.id, { docs: d, costs: [{ label: 'Air freight (synthetic)', amount: 0 }, { label: 'Handling (synthetic)', amount: 0 }] });
    log.push('no carrier ' + await code(op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'Booked' })));
    await op('PATCH', '/api/scheme/repatriations/' + rp.id, { carrier: 'Cargo airline (synthetic)', itinerary: 'CDG → MRU' });
    await op('POST', '/api/scheme/repatriations/' + rp.id + '/approvals', { what: 'Family approves the itinerary' });
    for (const s of ['Booked', 'In transit', 'Handed over']) await op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: s });
    log.push('back without reason ' + await code(op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'In transit' })));
    await op('POST', '/api/scheme/repatriations/' + rp.id + '/status', { status: 'Completed' });
    const fin = await op('GET', '/api/scheme/repatriations/' + rp.id); log.push('done ' + fin.status + ' docs ' + fin.docs.length + ' approvals ' + fin.approvals.length + ' costs ' + fin.costs.length + ' case ' + (fin.case.id === k.id));
    log.push('edit after ' + await code(op('PATCH', '/api/scheme/repatriations/' + rp.id, { carrier: 'Other' })));
    log.push('compliance reads ' + await code((await E('compliance'))('GET', '/api/scheme/repatriations')));
    log.push('scheme officer opens ' + await code((await E('scheme'))('POST', '/api/scheme/repatriations/' + rp.id + '/approvals', { what: 'x' })));
    const want = 'waiting true|no responsible REQUIRED|duplicate DUPLICATE|origin France docs 0 Planned|skip REPAT_STEP|empty checklist DOCS_EMPTY|waived no note DOCS|not ready DOCS_NOT_READY|no carrier BOOKING|back without reason REQUIRED|done Completed docs 3 approvals 1 costs 2 case true|edit after REPAT_STATUS|compliance reads FORBIDDEN|scheme officer opens REPAT_STATUS';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SC-07', 'Tombscare: schedule, staff, completion only with evidence; evidence readable by case users, not by others', async () => {
    const op = await E('ops'), log = [];
    log.push('missing scope ' + await code(op('POST', '/api/scheme/tombscare', { customer: 'Mr T (synthetic)', location: 'Cemetery row 3 (synthetic)' })));
    log.push('bad staff ' + await code(op('POST', '/api/scheme/tombscare', { customer: 'Mr T (synthetic)', location: 'Row 3', scope: 'Clean', staff: ['NOPE'] })));
    const t = await op('POST', '/api/scheme/tombscare', { case_id: REPCASE, customer: 'Mr T (synthetic)', location: 'Cemetery row 3 (synthetic)', scope: 'Clean and repaint', staff: ['E01'], recurring: true }); log.push('created ' + t.status);
    log.push('schedule first ' + await code(op('POST', '/api/scheme/tombscare/' + t.id + '/status', { status: 'Scheduled' })));
    await op('PATCH', '/api/scheme/tombscare/' + t.id, { scheduled_at: iso(Date.now() + 864e5) });
    await op('POST', '/api/scheme/tombscare/' + t.id + '/status', { status: 'Scheduled' }); await op('POST', '/api/scheme/tombscare/' + t.id + '/status', { status: 'In progress' });
    log.push('complete without evidence ' + await code(op('POST', '/api/scheme/tombscare/' + t.id + '/status', { status: 'Completed' })));
    const f = await upload('ops', 'tomb'); await op('POST', '/api/scheme/tombscare/' + t.id + '/evidence', { file_id: f });
    await op('POST', '/api/scheme/tombscare/' + t.id + '/status', { status: 'Completed' });
    const list = await op('GET', '/api/scheme/tombscare'), o = list.find(x => x.id === t.id);
    log.push('done ' + o.status + ' evidence ' + o.evidence_file_ids.length + ' staff ' + o.staff.join(',') + ' recurring ' + o.recurring + ' completed ' + !!o.completed_at + ' demo ' + list.some(x => /synthetic/.test(x.customer) && x.id !== t.id));
    log.push('evidence after ' + await code(op('POST', '/api/scheme/tombscare/' + t.id + '/evidence', { file_id: f })));
    const sv = await (await E('scheme'))('GET', '/api/scheme/files/' + f); log.push('scheme views ' + /pdf/.test(sv.type));
    log.push('compliance views ' + await code((await E('compliance'))('GET', '/api/scheme/files/' + f)));
    const kycFile = DB().one("SELECT file_id FROM kyc_documents WHERE status='Approved' LIMIT 1").file_id;
    log.push('compliance views KYC ' + await code((await E('compliance'))('GET', '/api/scheme/files/' + kycFile)) + ' fleet ' + await code((await E('fleet'))('GET', '/api/scheme/files/' + kycFile)));
    const c2 = await op('POST', '/api/scheme/tombscare', { customer: 'Ms U (synthetic)', location: 'Row 9', scope: 'Engraving' });
    log.push('cancel no reason ' + await code(op('POST', '/api/scheme/tombscare/' + c2.id + '/status', { status: 'Cancelled' })));
    const want = 'missing scope REQUIRED|bad staff STAFF|created Requested|schedule first SCHEDULE|complete without evidence EVIDENCE_REQUIRED|done Completed evidence 1 staff E01 recurring 1 completed true demo true|evidence after TOMB_STATUS|scheme views true|compliance views FORBIDDEN|compliance views KYC ok fleet FORBIDDEN|cancel no reason REQUIRED';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('SC-08', 'Permissions, reminders (recorded only), batch edit with a reason and audit trail', async () => {
    const sa = await E('sales'), sc = await E('scheme'), log = [];
    const list = await sa('GET', '/api/scheme/contracts?q=' + enc('Rivi')); log.push('sales reads ' + list.map(x => x.no).join(','));
    const byMember = await sa('GET', '/api/scheme/contracts?q=' + enc('Marie Desvaux')); log.push('member search ' + byMember.map(x => x.no).join(','));
    log.push('sales approves KYC ' + await code(sa('POST', '/api/scheme/contracts/TMP-0001/approve', {})));
    log.push('sales creates ' + await code(sa('POST', '/api/scheme/contracts', { holder: 'x', scheme: 'Individual Plan', members: [{ name: 'y' }] })));
    log.push('fleet reads ' + await code((await E('fleet'))('GET', '/api/scheme/contracts')));
    log.push('auditor reads ' + await code((await E('auditor'))('GET', '/api/scheme/arrears')) + ' writes ' + await code((await E('auditor'))('POST', '/api/scheme/contracts/CT-81920/reminders', { channel: 'SMS' })));
    log.push('finance approves ' + await code((await E('finance'))('POST', '/api/scheme/contracts/TMP-0001/approve', {})));
    const rem = await sc('POST', '/api/scheme/contracts/CT-81920/reminders', { channel: 'WhatsApp', note: 'Called back (test)' }); log.push('reminder sent ' + rem.sent + ' bad channel ' + await code(sc('POST', '/api/scheme/contracts/CT-81920/reminders', { channel: 'Pigeon' })));
    log.push('nothing sent ' + (DB().one("SELECT COUNT(*) n FROM integration_log WHERE system LIKE '%WhatsApp%' OR system LIKE '%SMS%'").n === 0));
    log.push('batch no reason ' + await code(sc('POST', '/api/scheme/contracts/batch', { nos: ['CT-81920', 'CT-88231'], payment_mode: 'Standing order' })));
    log.push('batch closed ' + await code(sc('POST', '/api/scheme/contracts/batch', { nos: ['CT-80455'], payment_mode: 'Standing order', reason: 'x' })));
    const b = await sc('POST', '/api/scheme/contracts/batch', { nos: ['CT-81920', 'CT-88231'], payment_mode: 'Standing order', reason: 'Bank mandate signed (test)' });
    const modes = DB().all("SELECT payment_mode FROM contracts WHERE no IN ('CT-81920','CT-88231')").map(x => x.payment_mode).join(',');
    const aud = DB().all("SELECT reason FROM audit_log WHERE entity='Scheme contract' AND action='Batch change'");
    log.push('batch ' + b.updated + ' ' + modes + ' audit ' + aud.length + ' reason ' + aud.every(x => x.reason === 'Bank mandate signed (test)'));
    const det = await sc('GET', '/api/scheme/contracts/CT-81920'); log.push('detail reminders ' + det.reminders.length + ' payments ' + det.payments.length + ' audit hidden ' + (det.audit === null));
    const want = 'sales reads CT-88231|member search CT-81920|sales approves KYC FORBIDDEN|sales creates FORBIDDEN|fleet reads FORBIDDEN|auditor reads ok writes READ_ONLY|finance approves FORBIDDEN|reminder sent false bad channel CHANNEL|nothing sent true|batch no reason REQUIRED|batch closed CONTRACT_STATUS|batch 2 Standing order,Standing order audit 2 reason true|detail reminders 2 payments 1 audit hidden true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
