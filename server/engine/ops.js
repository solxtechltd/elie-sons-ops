'use strict';
/* Operational core: Case → Mission → Vehicle Run → Trip Legs, with individual staff assignments.
   One function (eligibility) is used by every path that can commit a vehicle or person: wizard, manual edits,
   emergency dispatch, calendar drag-and-drop, replacements and mobile start. */
const D = require('../db');
const F = require('./fleet');
const T = require('./time');
const { ymd, at, addDays, MIN, HR, DAY, AppError, round2, overlaps, hav } = require('../util');

const RUN_TERMINAL = ['Approved', 'Closed', 'Cancelled'];
const RUN_DONE = ['Completed', 'Approved', 'Closed'];
const RUN_TRANSITIONS = {
  Draft: ['Planned', 'Cancelled'], Planned: ['Assigned', 'Cancelled'], Assigned: ['Awaiting Acknowledgement', 'Planned', 'Cancelled'],
  'Awaiting Acknowledgement': ['Confirmed', 'Assigned', 'Cancelled'], Confirmed: ['Dispatched', 'Assigned', 'Cancelled'], Dispatched: ['In Progress', 'Confirmed', 'Cancelled'],
  'In Progress': ['Completed', 'Suspended'], Suspended: ['Completed'], Completed: ['Approved'], Approved: ['Closed'], Closed: [], Cancelled: []
};
const loc = id => D.one('SELECT * FROM locations WHERE id=?', id);
const vehicle = id => D.one('SELECT * FROM vehicles WHERE id=?', id);
const emp = id => D.one('SELECT * FROM employees WHERE id=?', id);

/* ---------- planning ---------- */
const crewFrom = r => r.planned_start - (r.prep_min || 0) * MIN; // the crew is committed from the start of preparation
function recalcLegs(runId, oldStart) {
  const r = D.one('SELECT * FROM runs WHERE id=?', runId), legs = D.all('SELECT * FROM legs WHERE run_id=? ORDER BY seq', runId);
  let t = r.planned_start; // the planned start is the departure from the base; preparation (prep_min) is before it
  for (const l of legs) { const e = F.legEst(l.from_loc, l.to_loc); const dep = t, arr = t + e.min * MIN; D.update('legs', l.id, { km_est: e.km, min_est: e.min, planned_dep: dep, planned_arr: arr }); t = arr + l.wait_min * MIN; }
  const end = Math.max(t, r.planned_start + 15 * MIN);
  D.update('runs', runId, { planned_end: end });
  // staff on the whole run follow its new times; a member joining part-way keeps the same offset when the run moves
  const wasStart = oldStart != null ? oldStart : r.planned_start, delta = r.planned_start - wasStart;
  D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL', runId).forEach(s => {
    if (s.role === 'Driver' || s.planned_from <= wasStart) D.update('run_staff', s.id, { planned_from: crewFrom(r), planned_to: end + r.clean_min * MIN });
    else if (delta) D.update('run_staff', s.id, { planned_from: s.planned_from + delta, planned_to: Math.min(s.planned_to + delta, end + r.clean_min * MIN) });
  });
  return end;
}
function runKm(runId) { return D.one('SELECT COALESCE(SUM(km_est),0) k FROM legs WHERE run_id=?', runId).k; }
function lastLoc(runId) { const l = D.one('SELECT to_loc FROM legs WHERE run_id=? ORDER BY seq DESC LIMIT 1', runId); return l && l.to_loc; }
function firstLoc(runId) { const l = D.one('SELECT from_loc FROM legs WHERE run_id=? ORDER BY seq LIMIT 1', runId); return l && l.from_loc; }

/* ---------- bookings: the database rejects overlaps ---------- */
function bookingWindow(r) {
  const start = (r.actual_start || r.planned_start) - (r.actual_start ? 0 : r.prep_min * MIN);
  const end = (r.actual_end || Math.max(r.planned_end, r.expected_end || 0)) + r.clean_min * MIN; // a run finished early releases its vehicle at the actual end; an overrunning one stays booked until its projected end
  return [start, end];
}
function conflictsFor(kind, resource, a, b, exceptRef) {
  return D.all('SELECT * FROM bookings WHERE active=1 AND kind=? AND resource=? AND start<? AND end>? AND ref_id<>?', kind, resource, b, a, exceptRef || '').map(x => describeBooking(x));
}
function describeBooking(b) {
  let what = b.ref_type + ' ' + b.ref_id;
  if (b.ref_type === 'run') { const r = D.one('SELECT r.id, r.mission_id, m.case_id FROM runs r JOIN missions m ON m.id=r.mission_id WHERE r.id=?', b.ref_id); if (r) what = 'vehicle run ' + r.id + (r.case_id ? ' (case ' + r.case_id + ')' : ''); }
  if (b.ref_type === 'work_order') what = 'maintenance work order ' + b.ref_id;
  if (b.ref_type === 'charging') what = 'charging booking ' + b.ref_id;
  if (b.ref_type === 'leave') what = 'approved leave';
  return { id: b.id, ref_type: b.ref_type, ref_id: b.ref_id, start: b.start, end: b.end, what, actual: !!b.actual };
}
function syncBookings(runId) {
  const r = D.one('SELECT * FROM runs WHERE id=?', runId);
  const before = D.all("SELECT * FROM bookings WHERE ref_type='run' AND ref_id=? AND active=1", runId);
  D.run("UPDATE bookings SET active=0 WHERE ref_type='run' AND ref_id=?", runId);
  if (['Cancelled', 'Draft'].includes(r.status)) return [];
  const [a, b] = bookingWindow(r);
  const affected = [];
  const ins = (kind, res, s, e, note, real) => {
    let c = conflictsFor(kind, res, s, e, runId);
    // a planned booking that was already in place when another run's actual delay overlapped it stays (as an affected booking) until dispatch resolves it
    const unchanged = before.some(x => x.kind === kind && x.resource === res && x.start === s && x.end === e);
    if (!real && unchanged) c = c.filter(x => !x.actual);
    if (c.length && !real) throw new AppError(409, 'BOOKING_CONFLICT', (kind === 'vehicle' ? 'Vehicle ' : 'Employee ') + res + ' is already committed to ' + c.map(x => x.what).join(', ') + ' in an overlapping period.', { conflicts: c });
    // actual operational history is always recorded; a resulting overlap is reported as an affected booking
    if (real) c.filter(x => !x.actual).forEach(x => affected.push(Object.assign({ kind, resource: res }, x)));
    D.insert('bookings', { id: 'BK-' + runId + '-' + kind[0] + '-' + res + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind, resource: res, ref_type: 'run', ref_id: runId, start: s, end: e, active: 1, note, actual: real ? 1 : 0 });
  };
  const real = !!r.actual_start;
  if (r.vehicle_id && r.status !== 'Suspended') ins('vehicle', r.vehicle_id, a, b, null, real);
  if (r.vehicle_id && r.status === 'Suspended') ins('vehicle', r.vehicle_id, a, (r.suspended_at || a + MIN), null, true);
  for (const s of D.all('SELECT * FROM run_staff WHERE run_id=?', runId)) {
    let end = s.released_at || s.left_at || s.planned_to; const start = s.joined_at || s.planned_from;
    if (r.actual_end && end > r.actual_end + r.clean_min * MIN) end = Math.max(start + MIN, r.actual_end + r.clean_min * MIN); // released at the actual end
    if (end > start) ins('employee', s.emp_id, start, end, null, real && !!s.joined_at);
  }
  if (affected.length) {
    const N = require('../services/notify'), what = [...new Set(affected.map(x => x.what))];
    ['Dispatcher', 'Operations Manager'].forEach(role => N.notify({ role, title: 'Delay affects later bookings — run ' + runId, body: 'Actual times of run ' + runId + ' overlap: ' + what.join(', ') + '. Reassign or reschedule (Dispatch board → Delays).', prio: 'High', link: 'run:' + runId, dedupe: 'delay:' + runId + ':' + what.join('|') }));
  }
  return affected;
}

/* ---------- eligibility (mandatory controls; no override for any 'block') ---------- */
function eligibility(runId, opts) {
  opts = opts || {}; const phase = opts.phase || 'plan', now = opts.now || Date.now();
  const r = D.one('SELECT * FROM runs WHERE id=?', runId); const issues = [];
  const B = (code, msg, res) => issues.push({ level: 'block', code, msg, res }), W = (code, msg, res) => issues.push({ level: 'warn', code, msg, res });
  const date = phase === 'plan' ? ymd(r.planned_start) : ymd(now), when = phase === 'plan' ? r.planned_start : now;
  const staff = D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL', runId);
  const v = r.vehicle_id && vehicle(r.vehicle_id);
  const km = runKm(runId), cats = D.J(r.required_categories, []);
  if (!v) B('NO_VEHICLE', 'No vehicle assigned to this vehicle run.');
  else {
    if (v.status !== 'Active') B('VEHICLE_UNAVAILABLE', v.id + ' is ' + v.status.toLowerCase() + (v.status_reason ? ' (' + v.status_reason + ')' : '') + '.', v.id);
    D.all("SELECT * FROM defects WHERE vehicle_id=? AND status='Open'", v.id).forEach(d => d.severity === 'Critical' ? B('CRITICAL_DEFECT', v.id + ': unresolved critical defect — ' + d.item + '. Only an authorised fleet officer can clear it.', v.id) : W('OPEN_DEFECT', v.id + ': open defect — ' + d.item, v.id));
    const c = F.compliance(v.id, date);
    c.items.filter(i => !i.optional && i.state !== 'Valid').forEach(i => B('COMPLIANCE_' + i.state.toUpperCase(), v.id + ': ' + i.type + ' is ' + i.state.toLowerCase() + (i.doc && i.state === 'Expired' ? ' (expired ' + i.doc.expiry_date + ')' : '') + '.', v.id));
    if (cats.length && !cats.includes(v.category)) B('UNSUITABLE_VEHICLE', v.category + ' is not a permitted vehicle category for this run (requires ' + cats.join(' or ') + ').', v.id);
    if (v.seats < staff.length + (r.passengers || 0)) B('CAPACITY', v.id + ' seats ' + v.seats + ' but ' + (staff.length + r.passengers) + ' persons are planned.', v.id);
    const [a, b] = bookingWindow(r);
    conflictsFor('vehicle', v.id, a, b, runId).forEach(cf => B(cf.ref_type === 'work_order' ? 'MAINTENANCE' : 'VEHICLE_DOUBLE_BOOKING', v.id + ' is committed to ' + cf.what + '.', v.id));
    // travel time and actual location following the previous commitment
    const prev = D.one("SELECT r.* FROM runs r WHERE r.vehicle_id=? AND r.id<>? AND r.status NOT IN ('Cancelled','Draft') AND r.planned_start < ? ORDER BY COALESCE(r.actual_end, r.planned_end) DESC LIMIT 1", v.id, runId, r.planned_start);
    if (prev && firstLoc(runId)) {
      const endAt = prev.status === 'In Progress' ? Math.max(prev.planned_end, now) : (prev.actual_end || prev.planned_end);
      const fromLoc = prev.status === 'Suspended' ? null : lastLoc(prev.id); const tr = fromLoc ? F.legEst(fromLoc, firstLoc(runId)) : { min: 0 };
      const ready = endAt + prev.clean_min * MIN + tr.min * MIN;
      if (ready > r.planned_start - r.prep_min * MIN + 60e3) B('TRAVEL_TIME', v.id + ' finishes ' + prev.id + (prev.status === 'In Progress' ? ' (still in progress)' : '') + ' at ' + require('../util').hm(endAt) + ' at ' + (loc(fromLoc) || {}).name + '; with cleaning (' + prev.clean_min + ' min) and ' + tr.min + ' min travel it is ready at ' + require('../util').hm(ready) + ', needed by ' + require('../util').hm(r.planned_start - r.prep_min * MIN) + ' (' + r.prep_min + ' min preparation before the ' + require('../util').hm(r.planned_start) + ' start).', v.id);
    }
    const next = D.one("SELECT r.* FROM runs r WHERE r.vehicle_id=? AND r.id<>? AND r.status NOT IN ('Cancelled','Draft','Completed','Approved','Closed') AND r.planned_start >= ? ORDER BY r.planned_start LIMIT 1", v.id, runId, r.planned_start);
    if (next && lastLoc(runId) && firstLoc(next.id)) { const tr = F.legEst(lastLoc(runId), firstLoc(next.id)); if (r.planned_end + r.clean_min * MIN + tr.min * MIN > next.planned_start - next.prep_min * MIN + 60e3) B('TRAVEL_TIME_NEXT', v.id + ' would not reach the start of ' + next.id + ' in time (' + tr.min + ' min travel + ' + r.clean_min + ' min cleaning).', v.id); }
    if (/Electric|Plug-in/.test(v.power) && v.ev_range_km) {
      const reserve = v.ev_range_km * v.min_batt_pct / 100, stale = !v.battery_at || now - v.battery_at > 12 * HR;
      const avail = v.battery_pct != null ? v.battery_pct / 100 * v.ev_range_km : null;
      const later = D.all("SELECT r.id FROM runs r WHERE r.vehicle_id=? AND r.id<>? AND r.status NOT IN ('Cancelled','Draft','Completed','Approved','Closed','Suspended') AND r.planned_start < ? AND r.planned_start > ?", v.id, runId, r.planned_start, now).map(x => runKm(x.id)).reduce((s, x) => s + x, 0);
      const charge = D.one("SELECT COUNT(*) n FROM bookings WHERE active=1 AND kind='vehicle' AND resource=? AND ref_type='charging' AND start>=? AND end<=?", v.id, now, r.planned_start).n;
      const need = km + reserve + (charge ? 0 : later);
      if (v.power === 'Electric') {
        if (avail == null || stale) (phase === 'start' ? B : W)('EV_BATTERY_UNKNOWN', v.id + ': battery level ' + (avail == null ? 'not recorded' : 'last reported ' + Math.round((now - v.battery_at) / HR) + ' h ago') + ' — a current reading is required at departure.', v.id);
        else if (avail < need) (phase === 'plan' && !charge && r.planned_start - now > 2 * HR ? W : B)('EV_RANGE', v.id + ': ~' + Math.round(avail) + ' km available, needs ' + Math.round(need) + ' km (run ' + Math.round(km) + ' km' + (charge ? '' : later ? ' + ' + Math.round(later) + ' km earlier runs' : '') + ' + ' + Math.round(reserve) + ' km safety reserve)' + (phase === 'plan' ? ' — book charging before the run.' : '.'), v.id);
      }
    }
  }
  // cortège: every run of the funeral mission must reach the ceremony before it starts (with the standard buffer)
  const fc = D.one("SELECT c.funeral_at, c.ceremony FROM missions m JOIN cases c ON c.id=m.case_id WHERE m.id=? AND m.kind='Funeral'", r.mission_id);
  if (fc && fc.funeral_at && fc.ceremony && !['Completed', 'Approved', 'Closed', 'Cancelled'].includes(r.status)) {
    const l = D.one('SELECT planned_arr FROM legs WHERE run_id=? AND to_loc=? ORDER BY seq LIMIT 1', runId, fc.ceremony), buf = +D.setting('ceremony_buffer_min', 15), hm = require('../util').hm, place = (loc(fc.ceremony) || {}).name || fc.ceremony;
    if (l && l.planned_arr > fc.funeral_at) (phase === 'plan' ? B : W)('CEREMONY_LATE', (r.role || 'Run') + ' arrives at ' + place + ' at ' + hm(l.planned_arr) + ', after the ceremony starts at ' + hm(fc.funeral_at) + '. Start it at least ' + Math.ceil((l.planned_arr - fc.funeral_at) / MIN + buf) + ' min earlier.');
    else if (l && l.planned_arr > fc.funeral_at - buf * MIN) W('CEREMONY_TIGHT', (r.role || 'Run') + ' arrives at ' + place + ' at ' + hm(l.planned_arr) + ', less than ' + buf + ' min before the ceremony (' + hm(fc.funeral_at) + ').');
  }
  const drivers = staff.filter(s => s.role === 'Driver');
  if (v && !drivers.length) B('NO_DRIVER', 'No driver is assigned. Every vehicle run that moves must have an eligible driver.');
  if (drivers.length > 1) B('MULTIPLE_DRIVERS', 'Only one driver may be responsible for a vehicle run.');
  const rule = T.ruleAt(ymd(r.planned_start));
  for (const s of staff) {
    const e = emp(s.emp_id); if (!e || !e.active) { B('EMPLOYEE_INACTIVE', (e ? e.name : s.emp_id) + ' is not an active employee.', s.emp_id); continue; }
    if (s.role === 'Driver') {
      const roles = D.J(e.roles, []), cats2 = D.J(e.auth_cats, []), cats = D.J(r.required_categories, []);
      if (!roles.includes('Driver')) B('NOT_A_DRIVER', e.name + ' is not an authorised driver.', s.emp_id);
      else if (!e.licence_exp || e.licence_exp < date) B('LICENCE_EXPIRED', e.name + "'s driving licence " + (e.licence_exp ? 'expired on ' + e.licence_exp : 'is not recorded') + '.', s.emp_id);
      else if (v && !cats2.includes(v.category)) B('DRIVER_NOT_AUTHORISED', e.name + ' is not authorised to drive a ' + v.category.toLowerCase() + '.', s.emp_id);
      else if (!v && cats.length && !cats.some(c => cats2.includes(c))) B('DRIVER_NOT_AUTHORISED', e.name + ' is not authorised to drive any vehicle category suitable for this run (' + cats.join(', ') + ').', s.emp_id);
    }
    D.all("SELECT * FROM leave WHERE emp_id=? AND status='Approved' AND from_date<=? AND to_date>=?", s.emp_id, ymd(s.planned_to), ymd(s.planned_from)).forEach(l => B('ON_LEAVE', e.name + ' is on approved ' + l.type.toLowerCase() + ' (' + l.from_date + ' to ' + l.to_date + ').', s.emp_id));
    conflictsFor('employee', s.emp_id, s.planned_from, s.planned_to, runId).forEach(cf => B('EMPLOYEE_DOUBLE_BOOKING', e.name + ' is already committed to ' + cf.what + '.', s.emp_id));
    // working-hour restrictions: total planned commitment that day and rest period before
    const day0 = at(ymd(s.planned_from)), day1 = day0 + DAY;
    const dayMin = D.all("SELECT b.* FROM bookings b WHERE b.active=1 AND b.kind='employee' AND b.resource=? AND b.ref_id<>? AND b.start<? AND b.end>?", s.emp_id, runId, day1, day0).reduce((t, b) => t + (Math.min(b.end, day1) - Math.max(b.start, day0)) / MIN, 0) + (s.planned_to - s.planned_from) / MIN;
    if (dayMin > rule.max_day_min) B('MAX_WORKING_TIME', e.name + ' would be committed for ' + Math.round(dayMin / 6) / 10 + ' h on ' + ymd(s.planned_from) + ' (maximum ' + rule.max_day_min / 60 + ' h).', s.emp_id);
    const prevB = D.one("SELECT * FROM bookings WHERE active=1 AND kind='employee' AND resource=? AND ref_id<>? AND end<=? ORDER BY end DESC LIMIT 1", s.emp_id, runId, s.planned_from);
    if (prevB && (s.planned_from - prevB.end) / MIN < rule.min_rest_min && (prevB.end - prevB.start) > 6 * HR) B('MIN_REST', e.name + ' would have only ' + Math.round((s.planned_from - prevB.end) / 360000) / 10 + ' h rest after the previous assignment (minimum ' + rule.min_rest_min / 60 + ' h).', s.emp_id);
  }
  if (staff.length < r.required_staff) B('STAFF_SHORT', 'This run requires ' + r.required_staff + ' employee(s); ' + staff.length + ' assigned.');
  if (phase === 'start' || phase === 'dispatch') {
    staff.filter(s => !s.ack_at).forEach(s => B('NOT_ACKNOWLEDGED', emp(s.emp_id).name + ' has not acknowledged the assignment.', s.emp_id));
  }
  if (phase === 'start') {
    const drv = drivers[0];
    if (drv && !D.one('SELECT id FROM attendance WHERE emp_id=? AND clock_out IS NULL', drv.emp_id)) B('NOT_CLOCKED_IN', 'The driver must be clocked in before starting the run.', drv.emp_id);
    const insp = D.one("SELECT * FROM inspections WHERE run_id=? AND kind='Pre-trip' ORDER BY at DESC LIMIT 1", runId);
    if (!insp) B('NO_PRETRIP', 'Vehicle readiness (pre-trip inspection) has not been confirmed.');
    else if (insp.result !== 'Satisfactory' && insp.result !== 'Defects (non-critical)') B('PRETRIP_FAILED', 'Pre-trip inspection result: ' + insp.result + '.');
    if (!r.odo_start_id) B('NO_START_ODOMETER', 'The physical starting odometer reading has not been entered.');
    if (v) { const act = D.one("SELECT id FROM runs WHERE vehicle_id=? AND id<>? AND status='In Progress'", v.id, runId); if (act) B('VEHICLE_IN_USE', v.id + ' is still in use on ' + act.id + '.', v.id); }
  }
  return { ok: !issues.some(i => i.level === 'block'), issues, blocks: issues.filter(i => i.level === 'block'), warnings: issues.filter(i => i.level === 'warn') };
}
function requireEligible(runId, opts, what) {
  const e = eligibility(runId, opts);
  if (!e.ok) throw new AppError(409, 'NOT_ELIGIBLE', (what || 'Action') + ' blocked by mandatory controls: ' + e.blocks.map(b => b.msg).join(' '), { issues: e.issues });
  return e;
}

/* ---------- status transitions ---------- */
function transition(ctx, runId, to, reason) {
  const r = D.one('SELECT * FROM runs WHERE id=?', runId); if (!r) throw new AppError(404, 'NOT_FOUND', 'Run not found');
  // Operational and financial states are reachable ONLY through their dedicated functions, which enforce the mandatory controls.
  const DEDICATED = { 'In Progress': 'the driver\'s start (mobile app) or "Record progress" (ERP), which re-checks every mandatory control at departure', Completed: 'the driver\'s completion with post-trip inspection and ending odometer', Suspended: 'the breakdown / incident procedure', Approved: 'run review and approval by an authorised approver (creates the approved cost version)', Closed: 'mission closure' };
  if (DEDICATED[to]) throw new AppError(409, 'DEDICATED_FUNCTION_REQUIRED', 'A run can only become ' + to + ' through ' + DEDICATED[to] + '.');
  if (to === 'Confirmed' && r.status !== 'Dispatched' && reason !== 'All assigned staff acknowledged') throw new AppError(409, 'DEDICATED_FUNCTION_REQUIRED', 'A run becomes Confirmed only when every assigned employee has acknowledged it.');
  if (!(RUN_TRANSITIONS[r.status] || []).includes(to)) throw new AppError(409, 'INVALID_TRANSITION', 'A run cannot move from ' + r.status + ' to ' + to + '.');
  if (['Assigned', 'Awaiting Acknowledgement', 'Confirmed'].includes(to)) requireEligible(runId, { phase: 'plan', now: ctx.now }, to);
  if (to === 'Confirmed') { const miss = D.all('SELECT e.name FROM run_staff s JOIN employees e ON e.id=s.emp_id WHERE s.run_id=? AND s.released_at IS NULL AND s.ack_at IS NULL', runId); if (miss.length) throw new AppError(409, 'NOT_ACKNOWLEDGED', 'Waiting for acknowledgement from ' + miss.map(x => x.name).join(', ') + '.'); }
  if (to === 'Dispatched') {
    requireEligible(runId, { phase: 'dispatch', now: ctx.now }, 'Dispatch');
    // [billing hook] dispatch gate: a funeral (or repatriation) run takes the body to the funeral, so it needs Sales's payment clearance
    // (server/modules/billing.js dispatchGate; collection and transfer runs are not gated; setting payment_gate block|warn)
    require('../modules/billing').dispatchGate(ctx, r);
    // snapshot the planned (committed) cost at dispatch for planned-versus-actual analysis
    const C = require('./costing'), pc = C.computeRun(runId, ctx.now), v = (D.one("SELECT MAX(version) v FROM cost_versions WHERE scope='plan' AND ref_id=?", runId).v || 0) + 1;
    D.insert('cost_versions', { id: 'PV-' + runId + '-' + v, scope: 'plan', ref_id: runId, version: v, status: 'Committed', data: JSON.stringify(pc), created_by: ctx.user.username, created_at: ctx.now, period: ymd(r.planned_start).slice(0, 7) });
  }
  if (to === 'Cancelled' && !reason) throw new AppError(400, 'REASON_REQUIRED', 'A reason is required to cancel a run.');
  D.update('runs', runId, { status: to, cancel_reason: to === 'Cancelled' ? reason : r.cancel_reason });
  if (to === 'Awaiting Acknowledgement') D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL AND ack_at IS NULL', runId).forEach(s => notifyEmp(ctx, s.emp_id, 'New assignment', 'Run ' + runId + ' · report ' + require('../util').localIso(r.planned_start - 30 * MIN).replace('T', ' '), 'High', 'run:' + runId, 'assign:' + runId + ':' + s.emp_id + ':' + r.planned_start));
  if (to === 'Cancelled') D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL', runId).forEach(s => notifyEmp(ctx, s.emp_id, 'Assignment cancelled', 'Run ' + runId + ' was cancelled: ' + reason, 'High', 'run:' + runId));
  syncBookings(runId);
  D.audit(ctx, 'Run', runId, 'Status change', { status: r.status }, { status: to }, reason);
  missionStatus(r.mission_id, ctx);
  return D.one('SELECT * FROM runs WHERE id=?', runId);
}
/** Mission status is derived from its runs; a mission is complete only when every required run is completed or formally resolved. */
function missionStatus(missionId, ctx) {
  const m = D.one('SELECT * FROM missions WHERE id=?', missionId); if (!m || m.status === 'Closed') return m;
  const runs = D.all('SELECT * FROM runs WHERE mission_id=?', missionId);
  const live = runs.filter(r => r.status !== 'Cancelled');
  let st;
  if (!live.length) st = 'Cancelled';
  else if (live.every(r => ['Approved', 'Closed'].includes(r.status) || (r.status === 'Suspended' && runs.some(x => x.replaces_run === r.id && ['Approved', 'Closed'].includes(x.status))))) st = 'Approved';
  else if (live.every(r => RUN_DONE.includes(r.status) || (r.status === 'Suspended' && runs.some(x => x.replaces_run === r.id && RUN_DONE.includes(x.status))))) st = 'Completed';
  else if (live.some(r => ['In Progress', 'Suspended', 'Completed', 'Approved'].includes(r.status))) st = 'In Progress';
  else if (live.every(r => ['Confirmed', 'Dispatched'].includes(r.status))) st = 'Confirmed';
  else st = 'Planned';
  if (st !== m.status) { D.update('missions', missionId, { status: st }); D.audit(ctx, 'Mission', missionId, 'Status derived from vehicle runs', { status: m.status }, { status: st }); }
  if (m.case_id) caseStatus(m.case_id, ctx);
  return D.one('SELECT * FROM missions WHERE id=?', missionId);
}
function custodyGaps(c) {
  const gaps = [], name = id => (D.one('SELECT name FROM locations WHERE id=?', id) || {}).name || id;
  if (c.loc_deceased && !D.one("SELECT 1 FROM handovers WHERE case_id=? AND kind='Collection' AND location_id=?", c.id, c.loc_deceased)) gaps.push('No verified collection from the place of death (' + name(c.loc_deceased) + ')');
  if (/Burial|Cremation/i.test(c.service_type || '') && c.cemetery && !D.one("SELECT 1 FROM handovers WHERE case_id=? AND kind='Handover' AND location_id=?", c.id, c.cemetery)) gaps.push('No verified handover at the ' + (/Cremation/i.test(c.service_type) ? 'crematorium' : 'cemetery') + ' (' + name(c.cemetery) + ')');
  return gaps;
}
function caseStatus(caseId, ctx) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId), ms = D.all("SELECT status FROM missions WHERE case_id=? AND status<>'Cancelled'", caseId);
  let st = c.status;
  if (ms.length && ms.every(m => m.status === 'Closed')) {
    // A case is closed only with the chain of custody complete: collected from the place of death and, for a burial or
    // cremation, handed over at the cemetery or crematorium. Otherwise it stays Completed and the Operations Manager is told.
    const gaps = custodyGaps(c);
    if (gaps.length) { st = 'Completed'; require('../services/notify').notify({ role: 'Operations Manager', title: 'Case ' + caseId + ' cannot close', body: gaps.join('; ') + '.', prio: 'High', link: 'case:' + caseId, dedupe: 'casegap:' + caseId + ':' + gaps.join('|') }); }
    else st = 'Closed';
  }
  else if (ms.length && ms.every(m => ['Approved', 'Closed'].includes(m.status))) st = 'Completed';
  else if (ms.some(m => ['In Progress', 'Completed', 'Approved', 'Closed'].includes(m.status))) st = 'In progress';
  else if (ms.length) st = 'Planned';
  if (st !== c.status) { D.update('cases', caseId, { status: st }); D.audit(ctx, 'Funeral case', caseId, 'Status derived', { status: c.status }, { status: st }); }
}

/* ---------- participation & time entries ---------- */
function generateTimeEntries(runId, empId, source) {
  const r = D.one('SELECT * FROM runs WHERE id=?', runId), s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=?', runId, empId);
  D.run('DELETE FROM time_entries WHERE run_id=? AND emp_id=?', runId, empId);
  if (!s || !s.joined_at) return [];
  const W0 = s.joined_at, W1 = s.released_at || s.left_at; if (!W1 || W1 <= W0) return [];
  const legs = D.all('SELECT * FROM legs WHERE run_id=? ORDER BY seq', runId), segs = [];
  const add = (activity, a, b) => { a = Math.max(a, W0); b = Math.min(b, W1); if (b - a >= 1000) segs.push({ activity, a, b }); };
  const start = r.actual_start || W0;
  add('Preparation', W0, start);
  let cursor = start;
  legs.forEach((l, i) => {
    if (l.actual_dep && l.actual_dep > cursor) add('Waiting', cursor, l.actual_dep);
    if (l.actual_dep) { const end = l.actual_arr || r.suspended_at || W1; add('Travel', l.actual_dep, end); cursor = end; }
  });
  const lastArr = r.suspended_at || (legs.length && legs[legs.length - 1].actual_arr) || cursor;
  if (lastArr > cursor) add('Waiting', cursor, lastArr);
  add(r.status === 'Suspended' ? 'Incident handling' : 'Cleaning & return', Math.max(lastArr, cursor), W1);
  segs.forEach(g => D.insert('time_entries', { id: 'TE-' + runId + '-' + empId + '-' + g.a, emp_id: empId, run_id: runId, activity: g.activity, start: g.a, end: g.b, source: source || 'Run participation' }));
  return segs;
}
function notifyEmp(ctx, empId, title, body, prio, link, dedupe) {
  // operational notices go to the person's field (mobile) account when they have one, otherwise to their office account
  const u = D.one("SELECT id FROM users WHERE employee_id=? AND active=1 ORDER BY CASE WHEN role IN ('Driver','Funeral Assistant','Team Leader') THEN 0 ELSE 1 END LIMIT 1", empId); if (!u) return;
  require('../services/notify').notify({ userId: u.id, title, body, prio, link, dedupe });
}
module.exports = { crewFrom, custodyGaps, RUN_TERMINAL, RUN_DONE, RUN_TRANSITIONS, recalcLegs, runKm, lastLoc, firstLoc, syncBookings, conflictsFor, eligibility, requireEligible, transition, missionStatus, caseStatus, generateTimeEntries, notifyEmp, bookingWindow };
