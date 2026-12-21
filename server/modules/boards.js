'use strict';
/* Directors' case board and the funeral day sheet.
   - Case board: every open case in one of the 16 stages of the flow (call → close), grouped in 7 columns, with flags
     when a case needs attention (no SFR after an hour, fiche not completed or payment not cleared close to the funeral).
   - Funeral day sheet: the day's funerals one card per case, laid out like the planning sheet the team keeps today
     (levée, church, cemetery, coffin, cortège, bearers, flowers, bus, choir, equipment, coffee, formalities, FS, contact).
   Read-only: it brings together what the other modules record. */
const D = require('../db');
const { AppError, ymd, localIso, HR, DAY } = require('../util');

const STAGES = [
  [1, 'Call received', 'intake'], [2, 'Client check', 'intake'], [3, 'Start gate (scheme arrears)', 'intake'], [4, 'SFR assigned', 'intake'],
  [5, 'Transfer to the depot', 'transfer'], [6, 'Fiche technique', 'fiche'], [7, 'Bookings confirmed', 'fiche'],
  [8, 'Morgue entry, QC 1', 'morgue'], [9, 'In preparation', 'morgue'], [10, 'QC 2 passed', 'morgue'], [11, 'In cold room', 'morgue'],
  [12, 'Store and floral ready', 'ready'], [13, 'Payment check', 'ready'], [14, 'Funeral', 'funeral'], [15, 'Returns and rental QC', 'close'], [16, 'Closing', 'close']
];
const COLUMNS = [['intake', 'Intake'], ['transfer', 'Transfer'], ['fiche', 'Fiche & bookings'], ['morgue', 'Morgue & QC'], ['ready', 'Ready & payment'], ['funeral', 'Funeral'], ['close', 'Returns & close']];

const has = t => !!D.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?", t);
const safe = (fn, dflt) => { try { return fn(); } catch (e) { return dflt; } };
const J = (s, d) => D.J(s, d);

/** When the funeral takes place: the fiche's schedule first, then the case's funeral time. */
function funeralTime(c, fiche) {
  const s = fiche ? (J(fiche.data, {}).schedule || {}) : {};
  const t = s.ceremony_at || s.church_at || s.final_at || s.wake_at;
  if (t) { const ms = Date.parse(String(t).slice(0, 16) + ':00Z') - 4 * HR; if (Number.isFinite(ms)) return ms; }
  return c.funeral_at || null;
}
function stageOf(c, x) {
  const ms = x.morgue, where = ms && ms.stages && (ms.stages.find(s => s.key === 'cold_or_way') || {}).info;
  if ((x.close && x.close.financial_at) || c.status === 'Closed') return 16;
  if (x.close && x.close.operational_at) return 16;
  if (ms && ms.stage >= 7) return x.rentalsOpen ? 15 : ms.stage >= 8 ? 15 : 14;
  if (ms && ms.stage === 6 && !/cold room/i.test(ms.label || '')) return 14;
  if (ms && ms.stage === 6) return x.preRelease ? (x.cleared || !x.invoiced ? 12 : 13) : 11;
  if (ms && ms.stage === 5) return x.cleared || !x.invoiced ? (x.storeReady ? 12 : 10) : 13;
  if (ms && ms.stage === 4) return 9;
  if (ms && ms.stage === 3) return 8;
  if (x.fiche && x.fiche.status === 'Completed') return 7;
  if (x.fiche) return 6;
  if ((ms && ms.stage >= 1) || x.transfer) return 5;
  if (c.sfr_id) return 4;
  if (x.hold) return 3;
  if (c.client_type) return 2;
  return 1;
}
function caseFacts(c) {
  const MG = require('../engine/morgue');
  const fiche = has('fiches') ? D.one('SELECT case_id, status, rev, data, total, balance FROM fiches WHERE case_id=?', c.id) : null;
  const clr = has('clearances') ? D.one('SELECT status FROM clearances WHERE case_id=?', c.id) : null;
  const invoiced = has('invoices') ? !!D.one("SELECT 1 FROM invoices WHERE case_id=? AND kind='customer' AND status<>'Cancelled'", c.id) : false;
  const hold = has('scheme_clearances') ? !!D.one("SELECT 1 FROM scheme_clearances WHERE case_id=? AND status='On hold'", c.id) : false;
  const tag = has('body_tags') ? (D.one("SELECT tag FROM body_tags WHERE case_id=? AND status='Active' ORDER BY issued_at DESC LIMIT 1", c.id) || {}).tag : null;
  const reqs = has('requirements') ? D.all("SELECT status FROM requirements WHERE case_id=? AND status<>'Cancelled'", c.id) : [];
  const rentalsOpen = has('rentals') ? !!D.one("SELECT 1 FROM rentals WHERE case_id=? AND status<>'Closed'", c.id) : false;
  const close = has('case_close') ? D.one('SELECT * FROM case_close WHERE case_id=?', c.id) : null;
  const transfer = !!D.one("SELECT 1 FROM transfer_requests WHERE case_id=? AND status IN ('Requested','Allocated','Completed')", c.id);
  const morgue = safe(() => MG.status(c), null);
  const preRelease = morgue && (morgue.morgue || []).some(e => e.kind === 'pre_release');
  return { fiche, cleared: !!(clr && clr.status === 'Cleared'), invoiced, hold, tag, storeReady: reqs.length > 0 && reqs.every(r => ['Picked', 'Issued', 'Returned'].includes(r.status)), storeShort: reqs.some(r => r.status === 'Short'), rentalsOpen, close, transfer, morgue, preRelease };
}
function board(ctx) {
  const now = Date.now(), empName = id => id ? ((D.one('SELECT name FROM employees WHERE id=?', id) || {}).name || id) : null;
  const rows = D.all("SELECT * FROM cases WHERE status NOT IN ('Cancelled') ORDER BY registered DESC LIMIT 400").filter(c => ctx.inScope(c.branch_id, c.entity_id))
    .filter(c => !(['Quotation', 'Not yet deceased'].includes(c.client_type) && c.intake_status !== 'Active'));
  const cards = [];
  for (const c of rows) {
    const x = caseFacts(c), n = stageOf(c, x), st = STAGES[n - 1], fun = funeralTime(c, x.fiche);
    if (n === 16 && x.close && x.close.financial_at && now - x.close.financial_at > 2 * DAY) continue; // closed cases leave the board after two days
    if (c.status === 'Closed' && !x.close) continue;
    const flags = [];
    if (!c.sfr_id && n <= 3 && now - (J(c.call_sheet, {}).call_at || c.registered) > HR) flags.push('No SFR assigned after 1 hour');
    if (fun && fun - now < 2 * DAY && fun > now && (!x.fiche || x.fiche.status !== 'Completed')) flags.push('Fiche not completed, funeral within 48 hours');
    if (fun && fun - now < DAY && fun > now - 6 * HR && x.invoiced && !x.cleared) flags.push('Payment not cleared, funeral within 24 hours');
    if (x.hold) flags.push('On hold: scheme arrears to settle');
    if (x.storeShort) flags.push('Store shortage');
    if (n >= 8 && n <= 13 && !x.tag && has('body_tags')) flags.push('No body tag');
    cards.push({ id: c.id, deceased: ctx.can('deceased.read') ? c.deceased : 'Restricted', stage: n, label: st[1], column: st[2], client_type: c.client_type, sfr: empName(c.sfr_id), funeral_at: fun, tag: x.tag || null,
      fiche: x.fiche ? x.fiche.status : null, cleared: x.invoiced ? x.cleared : null, flags, registered: c.registered });
  }
  const today = ymd(now), tomorrow = ymd(now + DAY);
  const cold = cards.filter(c => c.stage === 11).length;
  const out = D.one("SELECT COUNT(*) n FROM runs WHERE status='In Progress'").n;
  return { now, stages: STAGES.map(s => ({ n: s[0], label: s[1], column: s[2] })), columns: COLUMNS.map(c => ({ key: c[0], label: c[1] })), cards,
    counts: { open: cards.filter(c => c.stage < 16).length, today: cards.filter(c => c.funeral_at && ymd(c.funeral_at) === today).length, tomorrow: cards.filter(c => c.funeral_at && ymd(c.funeral_at) === tomorrow).length, cold_room: cold, vehicles_out: out, flagged: cards.filter(c => c.flags.length).length } };
}

/** One card per funeral of the day, laid out as the team's planning sheet. */
function daySheet(ctx, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) throw new AppError(400, 'DATE', 'Choose a day.');
  const see = ctx.can('deceased.read'), cases = D.all("SELECT * FROM cases WHERE status NOT IN ('Cancelled')").filter(c => ctx.inScope(c.branch_id, c.entity_id));
  const out = [];
  for (const c of cases) {
    const fiche = has('fiches') ? D.one('SELECT * FROM fiches WHERE case_id=?', c.id) : null, fun = funeralTime(c, fiche);
    const runs = D.all("SELECT r.*, m.kind mkind FROM runs r JOIN missions m ON m.id=r.mission_id WHERE m.case_id=? AND r.status<>'Cancelled' AND m.kind IN ('Funeral','Repatriation') ORDER BY r.planned_start", c.id);
    const onDay = (fun && ymd(fun) === day) || runs.some(r => r.planned_start && ymd(r.planned_start) === day);
    if (!onDay) continue;
    const s = fiche ? (J(fiche.data, {}).schedule || {}) : {}, lines = fiche ? D.all('SELECT item_id, label, qty FROM fiche_lines WHERE case_id=?', c.id) : [];
    const line = re => lines.filter(l => re.test(l.item_id || ''));
    const yes = re => line(re).length ? 'Yes' : 'No';
    const coffin = line(/^(c_|u_)/)[0], bus = line(/^bus$/)[0], cars = line(/^car$/)[0];
    const sheet = J(c.call_sheet, {}), t = v => v ? String(v).slice(11, 16) : '';
    const vehicles = runs.map(r => { const v = r.vehicle_id && D.one('SELECT id, reg, make, model FROM vehicles WHERE id=?', r.vehicle_id); const staff = D.all('SELECT s.role, e.name FROM run_staff s JOIN employees e ON e.id=s.emp_id WHERE s.run_id=? AND s.released_at IS NULL', r.id);
      return { run: r.id, vehicle: v ? [v.make, v.model, v.reg].filter(Boolean).join(' ') : 'To assign', start: r.planned_start, driver: (staff.find(x => x.role === 'Driver') || {}).name || null, bearers: staff.filter(x => x.role !== 'Driver').map(x => x.name) }; });
    const flowers = has('flower_orders') ? D.all("SELECT l.name, l.qty FROM flower_order_lines l JOIN flower_orders o ON o.id=l.order_id WHERE o.case_id=? AND o.status<>'Cancelled'", c.id).map(l => l.qty + ' × ' + l.name) : [];
    const equipment = has('requirements') ? D.all("SELECT r.qty, i.name, i.kind FROM requirements r JOIN store_items i ON i.id=r.item_id WHERE r.case_id=? AND r.status<>'Cancelled' AND i.kind='rental'", c.id).map(r => r.qty + ' × ' + r.name) : [];
    const contract = c.contract_no || sheet.fs_number;
    out.push({ id: c.id, deceased: see ? c.deceased : 'Restricted', funeral_at: fun, vehicles,
      levee: [s.wake_place, t(s.wake_at)].filter(Boolean).join(' · ') || null, church: [s.church_place, t(s.church_at)].filter(Boolean).join(' · ') || null,
      cemetery: [s.cemetery_place, t(s.final_at)].filter(Boolean).join(' · ') || null, final: yes(/^cremation$/) === 'Yes' ? 'Cremation' : yes(/^burial$/) === 'Yes' ? 'Burial' : null,
      coffin: coffin ? coffin.label : null, flowers: flowers.length ? flowers : line(/^flowers$/).length ? ['Flowers on the fiche (order to place)'] : [], bus: bus ? bus.qty + ' × coach' : null, cars: cars ? cars.qty + ' × family car' : null,
      choir: yes(/^choir$/), equipment, coffee: yes(/^coffee_/), formalities: yes(/^adm_/), fs: contract ? (c.client_type === 'Scheme' ? 'Plan · ' : '') + contract : (c.client_type || null),
      contact: see ? [sheet.contact_name, sheet.tel1].filter(Boolean).join(' · ') || null : 'Restricted', note: s.vehicles_note || null, fiche: fiche ? fiche.status : null });
  }
  out.sort((a, b) => (a.funeral_at || 0) - (b.funeral_at || 0));
  return { day, cases: out };
}

/* ---------- Simpler screens (testing: SIMPLE_UI=1) ---------- */
/** Where one case stands: its stage, the 7 columns as a progress bar, and the facts the case page needs to offer the next step. */
function progress(ctx, caseId) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case ' + caseId);
  ctx.scope(c.branch_id, c.entity_id);
  const x = caseFacts(c), n = stageOf(c, x), st = STAGES[n - 1], col = COLUMNS.findIndex(k => k[0] === st[2]);
  const sh = has('scheme_handoffs') ? D.one('SELECT status FROM scheme_handoffs WHERE case_id=?', c.id) : null;
  const label = n === 4 && c.intake_status === 'Active' ? 'Case activated' : st[1]; // activated, transfer not yet requested
  return { stage: n, label, column: st[2], stages: STAGES.length,
    columns: COLUMNS.map(([key, label], i) => ({ key, label, state: i < col ? 'done' : i === col ? 'current' : 'todo' })),
    facts: { intake_status: c.intake_status || 'New', client_type: c.client_type || null, has_sfr: !!c.sfr_id, scheme: sh ? sh.status : null, hold: x.hold, transfer: x.transfer,
      fiche: x.fiche ? x.fiche.status : null, invoiced: x.invoiced, cleared: x.cleared, closed: ['Closed', 'Cancelled'].includes(c.status) } };
}
/** "My work": what needs this person today, by what their role can do. */
function myWork(ctx, P) {
  const can = p => ctx.can(p), see = c => can(P.DECEASED) || (ctx.empId && c.sfr_id === ctx.empId), now = Date.now();
  const open = D.all("SELECT * FROM cases WHERE status NOT IN ('Closed','Cancelled') ORDER BY registered DESC LIMIT 400").filter(c => ctx.inScope(c.branch_id, c.entity_id));
  const item = (c, note) => ({ id: c.id, deceased: see(c) ? c.deceased : 'Restricted', note, registered: c.registered });
  const out = [], add = (key, title, items, empty, act) => out.push({ key, title, items: items.slice(0, 30), count: items.length, empty, act: act || null });
  const ACTIVE_TYPES = ['Scheme', 'Invoice', 'Repatriation'];
  if (can(P.INTAKE)) add('calls', 'Calls registered today', open.filter(c => now - c.registered < 24 * HR && c.registered >= Date.parse(ymd(now) + 'T00:00:00Z') - 4 * HR).map(c => item(c, c.client_type || 'To sort')), 'No call registered today yet.', { label: 'New first call', href: '#/operations/intake' });
  if (can(P.SALES)) add('sort', 'Cases to sort', open.filter(c => !c.client_type).map(c => item(c, 'Choose the client type')), 'Nothing to sort.');
  if (can(P.SFR_ASSIGN)) add('sfr', 'Cases waiting for an SFR', open.filter(c => !c.sfr_id && !['Quotation', 'Not yet deceased'].includes(c.client_type)).map(c => item(c, c.client_type || 'Not sorted yet')), 'Every case has its SFR.');
  if ((can(P.SFR_ASSIGN) || can(P.SALES)) && has('scheme_handoffs') && require('./schemelink').external())
    add('scheme', 'Scheme cases waiting for the scheme system', D.all("SELECT h.status, c.* FROM scheme_handoffs h JOIN cases c ON c.id=h.case_id WHERE h.status<>'Clear' AND c.status NOT IN ('Closed','Cancelled')").filter(c => ctx.inScope(c.branch_id, c.entity_id)).map(c => item(c, c.status === 'On hold' ? 'On hold: arrears' : 'Waiting for its answer')), 'No scheme case waiting.');
  if (can(P.SALES)) add('activate', 'Cases to activate', open.filter(c => ACTIVE_TYPES.includes(c.client_type) && c.sfr_id && c.intake_status !== 'Active').map(c => item(c, 'The family has confirmed? Activate the case')), 'Nothing to activate.');
  if (can(P.TRANSFER)) add('transfer', 'Transfer vehicles to send', D.all("SELECT t.wanted_at, c.* FROM transfer_requests t JOIN cases c ON c.id=t.case_id WHERE t.status='Requested'").filter(c => ctx.inScope(c.branch_id, c.entity_id)).map(c => item(c, 'Wanted ' + localIso(c.wanted_at).slice(11, 16))), 'No transfer waiting.', { label: 'Transfer requests', href: '#/operations/transfers' });
  if (can(P.FICHE) && has('fiches')) add('fiche', 'Fiches to open or complete', open.filter(c => c.intake_status === 'Active').map(c => ({ c, f: D.one('SELECT status FROM fiches WHERE case_id=?', c.id) })).filter(x => !x.f || x.f.status !== 'Completed').map(x => item(x.c, x.f ? 'Fiche in draft' : 'Fiche not opened yet')), 'All fiches are completed.');
  if (can(P.STORE_R) && has('requirements')) add('store', 'Store: items to prepare', D.all("SELECT r.case_id, SUM(r.status='Short') short, COUNT(*) n FROM requirements r WHERE r.status IN ('Reserved','Short') GROUP BY r.case_id").map(r => ({ r, c: D.one('SELECT * FROM cases WHERE id=?', r.case_id) })).filter(x => x.c && ctx.inScope(x.c.branch_id, x.c.entity_id)).map(x => item(x.c, x.r.n + ' item(s) to pick' + (x.r.short ? ', ' + x.r.short + ' short' : ''))), 'Nothing to prepare.', { label: 'Case requirements', href: '#/store/requirements' });
  if (can(P.BILL_CONFIRM) && has('payments')) add('confirm', 'Payments to confirm', D.all("SELECT p.amount, c.* FROM payments p JOIN cases c ON c.id=p.case_id WHERE p.status='Recorded'").filter(c => ctx.inScope(c.branch_id, c.entity_id)).map(c => item(c, 'Rs ' + Number(c.amount).toLocaleString('en-US'))), 'No payment to confirm.', { label: 'Payments', href: '#/billing/payments' });
  if (can(P.BILL) && has('invoices')) add('invoice', 'Invoices to issue', D.all("SELECT c.* FROM invoices i JOIN cases c ON c.id=i.case_id WHERE i.status='Draft'").filter(c => ctx.inScope(c.branch_id, c.entity_id)).map(c => item(c, 'Draft invoice')), 'No draft invoice.', { label: 'Invoices', href: '#/billing/invoices' });
  if (ctx.empId) add('mine', 'My cases', open.filter(c => c.sfr_id === ctx.empId).map(c => item(c, c.intake_status === 'Active' ? 'Active' : 'Assigned to you')), 'No case assigned to you.');
  return { sections: out, now };
}

function routes(r, { P }) {
  r('GET', '/api/cases/:id/progress', (ctx, q, b, req, p) => { ctx.need(P.CASE_R); return progress(ctx, p.id); });
  r('GET', '/api/mywork', ctx => { ctx.need(P.DASH); return myWork(ctx, P); });
  r('GET', '/api/directors/board', ctx => { ctx.need(P.DASH); return board(ctx); });
  r('GET', '/api/dayboard', (ctx, q) => { ctx.need(P.CASE_R); return daySheet(ctx, q.date || ymd(Date.now())); });
}
module.exports = { routes, board, daySheet, STAGES, stageOf, progress, myWork };
