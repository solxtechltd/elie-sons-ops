'use strict';
/* Case intake and sales operation — the client's process (mind map, November 2026), replacing the WhatsApp groups:
   1. the Platform registers the call (information gathered from the caller);
   2. Sales Operation sees every new case and sorts it by client type (scheme, invoice, quotation, not yet deceased,
      repatriation) — each type is a list for its own team — and assigns the funeral representative (SFR);
   3. once the case is activated, the sales officer requests a transfer vehicle from the QC Officer;
   4. the QC Officer allocates the transfer team (vehicle, driver, assistants); the team acknowledges on the phone and the
      sales officer and the SFR see which team is coming and when;
   5. the SFR records time-in and time-out at the place of death on the phone (the transfer team's are taken from its run).
   Every step is audited and notifies the next team. */
const D = require('../db');
const N = require('../services/notify');
const sse = require('../services/sse');
const { P } = require('../auth');
const { AppError, rid, str, num, parseTime, localIso, MIN, HR, DAY } = require('../util');

const CLIENT_TYPES = ['Scheme', 'Invoice', 'Quotation', 'Not yet deceased', 'Repatriation'];
const ACTIVE_TYPES = ['Scheme', 'Invoice', 'Repatriation'];
const TYPE_LABEL = { Scheme: 'Scheme client (active)', Invoice: 'Invoice client (active)', Quotation: 'Quotation — potential client', 'Not yet deceased': 'Not yet deceased — potential client', Repatriation: 'Repatriation' };
const loc = id => id ? D.one('SELECT * FROM locations WHERE id=?', id) : null;
const empName = id => id ? ((D.one('SELECT name FROM employees WHERE id=?', id) || {}).name || id) : null;
const when = ms => ms ? localIso(ms).replace('T', ' ') : '';
const getCase = id => { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); return c; };

/* The telephonist's call sheet ("Attendance by telephonist" form), kept field by field and editable afterwards with a reason. */
const SHEET_OPTIONS = { shift: ['Day', 'Night'], relationship: ['Spouse', 'Parent', 'Child', 'Extended family', 'Own'], cause: ['Natural', 'Illness', 'Epidemics', 'Unnatural'], place_kind: ['Residence', 'Hospital', 'Clinic', 'Home of rest'], doctor_kind: ['Family doctor', 'Elie & Sons doctor', 'None arranged yet'], scheme_payment_mode: ['Standing order', 'Cash'],
  call_source: ['Platform', 'myT (after hours)', 'Direct call'], death_place: ['Mauritius', 'Outside Mauritius'] };
const SHEET_TEXT = { telephonist: 120, coordinator: 120, coordinator_at: 5, maiden_name: 120, nic: 14, deceased_address: 300, contact_name: 120, tel1: 20, tel2: 20, contact_address: 300, place_detail: 200, doctor_name: 120, fs_number: 40, scheme_holder: 120, scheme_entry: 10, scheme_plan: 80, scheme_effective: 10, scheme_arrears: 20, scheme_next_payment: 10, scheme_comment: 500,
  death_country: 80, repatriation_detail: 300, tel_more: 120, scheme_member: 120 };
/* The Platform answers 08:30–16:30; outside those hours myT takes the call and forwards it to the coordinator. */
const PLATFORM_HOURS = ['08:30', '16:30'];
function sheetFrom(b, prev, ctx) {
  const sh = Object.assign({}, prev || {});
  if (b.caller_name && !b.contact_name) b.contact_name = b.caller_name; if (b.caller_phone && !b.tel1) b.tel1 = b.caller_phone; if (b.caller_relation && !b.relationship) { const w = String(b.caller_relation).toLowerCase(); b.relationship = /son|daughter|child/.test(w) ? 'Child' : /wife|husband|spouse/.test(w) ? 'Spouse' : /mother|father|parent/.test(w) ? 'Parent' : /own|self/.test(w) ? 'Own' : 'Extended family'; }
  for (const [k, n] of Object.entries(SHEET_TEXT)) if (k in b) sh[k] = b[k] == null || b[k] === '' ? null : String(b[k]).trim().slice(0, n);
  for (const [k, list] of Object.entries(SHEET_OPTIONS)) if (k in b) { if (b[k] && !list.includes(b[k])) throw new AppError(400, 'INVALID', 'Choose a valid value for ' + k.replace(/_/g, ' ') + '.'); sh[k] = b[k] || null; }
  if ('call_at' in b || !sh.call_at) sh.call_at = b.call_at ? parseTime(b.call_at, 'date and time of the call') : (sh.call_at || ctx.now);
  if (sh.call_at > ctx.now + 5 * MIN) throw new AppError(400, 'FUTURE_DATE', 'The time of the call is in the future.');
  if (!sh.shift) { const h = +localIso(sh.call_at).slice(11, 13); sh.shift = h >= 6 && h < 18 ? 'Day' : 'Night'; }
  if (!sh.telephonist) sh.telephonist = ctx.user.username;
  if (!sh.call_source) { const t = localIso(sh.call_at).slice(11, 16); sh.call_source = t >= PLATFORM_HOURS[0] && t < PLATFORM_HOURS[1] ? 'Platform' : 'myT (after hours)'; }
  if ('no_caller' in b) sh.no_caller = !!b.no_caller && b.no_caller !== 'false';
  if (sh.death_place !== 'Outside Mauritius') { sh.death_country = null; sh.repatriation_detail = null; }
  if (sh.tel_more && !/^[\d\s+,\/-]{7,120}$/.test(sh.tel_more)) throw new AppError(400, 'PHONE', 'Check the other phone numbers (digits, separated by commas).');
  if (sh.nic) { sh.nic = sh.nic.toUpperCase().replace(/\s/g, ''); if (!/^[A-Z][0-9A-Z]{13}$/.test(sh.nic)) throw new AppError(400, 'NIC', 'The NIC number must have 14 characters and start with a letter (e.g. A0101601234567).'); }
  for (const k of ['tel1', 'tel2']) if (sh[k] && !/^\+?[\d\s-]{7,16}$/.test(sh[k])) throw new AppError(400, 'PHONE', 'Check the phone number ' + (k === 'tel1' ? '1' : '2') + ' (digits only, e.g. 5782 3844).');
  if (sh.coordinator_at && !/^([01]\d|2[0-3]):[0-5]\d$/.test(sh.coordinator_at)) throw new AppError(400, 'TIME', 'Time the coordinator was informed: use HH:MM.');
  for (const k of ['scheme_entry', 'scheme_effective', 'scheme_next_payment']) if (sh[k] && !/^\d{4}-\d{2}-\d{2}$/.test(sh[k])) throw new AppError(400, 'DATE', 'Use a valid date for ' + k.replace('scheme_', 'the scheme ').replace('_', ' ') + '.');
  return sh;
}
/** The contact person and telephone 1 are required, unless the caller gave neither and the notes explain why. */
function requireContact(sh, notes) {
  if (sh.contact_name && sh.tel1) return;
  if (sh.no_caller && String(notes || '').trim()) return;
  throw new AppError(400, 'CONTACT_REQUIRED', sh.no_caller ? 'Explain in the notes why the caller gave no name or number.' : 'Enter the contact person and telephone 1.');
}
/** Columns of the case that the call sheet feeds (contact, caller, address, contract). */
function sheetColumns(sh) {
  const contract = sh.fs_number && D.one('SELECT no FROM contracts WHERE no=?', sh.fs_number);
  return { caller_name: sh.contact_name || null, caller_phone: sh.tel1 || null, caller_relation: sh.relationship || null, contact: [sh.contact_name, sh.tel1, sh.tel2].filter(Boolean).join(' · ') || null, death_address: sh.deceased_address || sh.place_detail || null, contract_no: contract ? contract.no : null, contractual: contract ? 1 : 0 };
}
/** Coordinates from "lat, lng" or a pasted Google Maps link (…@-20.16,57.50… or …?q=-20.16,57.50…). */
function coords(text) {
  const m = /(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(String(text || '')); if (!m) return null;
  const lat = +m[1], lng = +m[2]; if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null; return { lat, lng };
}
/* ---------- 1. the Platform registers the call ---------- */
function createCall(ctx, b) {
  return D.tx(() => {
    const branch = D.one('SELECT * FROM branches WHERE id=?', str(b.branch_id, 'Branch')); if (!branch) throw new AppError(400, 'BRANCH', 'Unknown branch');
    ctx.scope(branch.id, branch.entity_id, 'this branch');
    const sheet = sheetFrom(b, null, ctx); requireContact(sheet, b.notes);
    const notDead = !!b.not_yet_deceased, type = sheet.fs_number ? 'Scheme' : b.client_type ? String(b.client_type) : notDead ? 'Not yet deceased' : sheet.death_place === 'Outside Mauritius' ? 'Repatriation' : null;
    if (type && !CLIENT_TYPES.includes(type)) throw new AppError(400, 'CLIENT_TYPE', 'Unknown client type');
    let place = b.loc_deceased || null;
    if (!place && (b.new_place_name || b.new_place_map)) { // a home or other address not yet in the list: create it from a map link or coordinates
      const xy = coords(b.new_place_map); if (!xy) throw new AppError(400, 'COORDINATES', 'Paste a Google Maps link or "latitude, longitude" for the new address.');
      place = rid('LOC'); D.insert('locations', { id: place, name: str(b.new_place_name, 'Name of the place (e.g. family residence — Vacoas)', { max: 120 }), type: str(b.new_place_type || 'Private residence', 'Type'), lat: xy.lat, lng: xy.lng, address: b.new_place_address ? String(b.new_place_address).slice(0, 300) : null, access: null, geofence_m: 150, branch_id: branch.id });
      D.audit(ctx, 'Location', place, 'Created from a call', null, { name: b.new_place_name });
    }
    if (place && !loc(place)) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown place of death.');
    if (!notDead && b.dod && String(b.dod) > require('../util').ymd(Date.now())) throw new AppError(400, 'DOD_FUTURE', 'The date of death cannot be in the future.');
    if (b.contract_no && !sheet.fs_number) sheet.fs_number = String(b.contract_no).slice(0, 40);
    const cols = sheetColumns(sheet), now = ctx.now, id = D.nextNo('case:' + require('../util').ymd(now).slice(0, 4), 'FC-' + require('../util').ymd(now).slice(0, 4) + '-', 4);
    D.insert('cases', { id, contract_no: cols.contract_no, contractual: cols.contractual, deceased: notDead && !String(b.deceased || '').trim() ? 'Not yet deceased (name to confirm)' : str(b.deceased, 'Name of deceased', { max: 200 }), internal_ref: 'DID-' + require('crypto').randomBytes(4).toString('hex').toUpperCase(),
      dod: notDead ? null : (b.dod || null), registered: now, contact: cols.contact, coordinator_id: null, branch_id: branch.id, entity_id: branch.entity_id, service_type: b.service_type || 'To be confirmed',
      loc_deceased: place, funeral_home: null, ceremony: null, cemetery: null, funeral_at: null, instructions: b.notes ? String(b.notes).slice(0, 2000) : null, status: 'Registered', template_id: null, budget: null, created_by: ctx.user.username,
      client_type: type, intake_status: 'New', caller_name: cols.caller_name, caller_phone: cols.caller_phone, caller_relation: cols.caller_relation, death_address: b.address ? String(b.address).slice(0, 300) : cols.death_address, call_sheet: JSON.stringify(sheet) });
    D.audit(ctx, 'Funeral case', id, 'Call registered (platform)', null, { client_type: type, place, branch: branch.id });
    N.notify({ role: 'Sales Officer', title: 'New case from the platform — ' + id, body: (type ? TYPE_LABEL[type] + ' · ' : 'To sort · ') + (loc(place) ? loc(place).name : (b.address || 'place to confirm')) + ' · contact ' + sheet.contact_name + (sheet.fs_number && !cols.contract_no && !require('../modules/schemelink').external() ? ' · FS number ' + sheet.fs_number + ' not found in the contract system' : ''), prio: 'High', link: 'case:' + id, dedupe: 'newcall:' + id });
    // the heads of Operations, Fleet and Sales, and the Quality Controllers, are alerted at the same time, without waiting for the SFR (Store Manager: to add with the store module)
    ['Operations Manager', 'Fleet Manager', 'QC Officer', 'Funeral Coordinator'].forEach(role => N.notify({ role, title: 'New funeral case — ' + id, body: 'Call ' + when(sheet.call_at) + ' via ' + sheet.call_source + ' · ' + (loc(place) ? loc(place).name : sheet.death_place === 'Outside Mauritius' ? 'outside Mauritius (repatriation)' : 'place to confirm'), link: 'case:' + id, dedupe: 'newcase:' + id + ':' + role }));
    if (type === 'Scheme') require('../modules/schemelink').handoff(ctx, id); // the scheme system takes over the scheme side
    sse.change('case', id); return { id };
  });
}
/** Correct or complete the call sheet after the call (new information from the family). Every change needs a reason and is kept in the history. */
const SHEET_LABEL = { call_at: 'time of call', shift: 'day/night', telephonist: 'telephonist', coordinator: 'coordinator', coordinator_at: 'time coordinator informed', maiden_name: 'maiden name', nic: 'NIC', deceased_address: 'address of deceased', contact_name: 'contact person', tel1: 'tel 1', tel2: 'tel 2', contact_address: 'address of contact', relationship: 'relationship', cause: 'cause of death', place_kind: 'place of death (type)', place_detail: 'place of death (details)', doctor_kind: 'doctor', doctor_name: 'doctor name', fs_number: 'FS number', scheme_entry: 'scheme date of entry', scheme_plan: 'plan', scheme_effective: 'effective date', scheme_arrears: 'arrears', scheme_next_payment: 'next payment', scheme_payment_mode: 'payment mode', scheme_comment: 'scheme comment', call_source: 'call received by', death_place: 'died in or outside Mauritius', death_country: 'country of death', repatriation_detail: 'repatriation details', tel_more: 'other numbers', scheme_member: 'scheme member who passed away', no_caller: 'caller gave no name or number' };
function updateCall(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (['Closed', 'Cancelled'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
    const reason = str(b.reason, 'Reason for the change', { max: 300 }), prev = D.J(c.call_sheet, {}), sheet = sheetFrom(Object.assign({}, b), prev, ctx), ch = Object.assign({ call_sheet: JSON.stringify(sheet) }, sheetColumns(sheet));
    requireContact(sheet, b.notes || c.instructions);
    if (!sheet.fs_number && c.contract_no) { ch.contract_no = c.contract_no; ch.contractual = 1; } // a contract set by Sales stays unless the FS number is changed
    if ('deceased' in b && b.deceased !== c.deceased) ch.deceased = str(b.deceased, 'Name of deceased', { max: 200 });
    if ('dod' in b && (b.dod || null) !== (c.dod || null)) { if (b.dod && b.dod > require('../util').ymd(Date.now())) throw new AppError(400, 'DOD_FUTURE', 'The date of death cannot be in the future.'); ch.dod = b.dod || null; }
    if (b.loc_deceased && b.loc_deceased !== c.loc_deceased) { if (!loc(b.loc_deceased)) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown place of death.'); ch.loc_deceased = b.loc_deceased; }
    if (sheet.fs_number && c.client_type !== 'Scheme' && c.intake_status === 'New') ch.client_type = 'Scheme';
    const changed = Object.keys(SHEET_LABEL).filter(k => String(prev[k] == null ? '' : prev[k]) !== String(sheet[k] == null ? '' : sheet[k])).concat(['deceased', 'dod', 'loc_deceased'].filter(k => k in ch));
    if (!changed.length) return { ok: true, changed: [] };
    const mask = (o, k) => k === 'cause' || k === 'deceased' || k === 'nic' ? '(restricted)' : o[k];
    D.update('cases', caseId, ch);
    D.audit(ctx, 'Funeral case', caseId, 'Call sheet amended', Object.fromEntries(changed.map(k => [SHEET_LABEL[k] || k, mask(Object.assign({}, prev, c), k)])), Object.fromEntries(changed.map(k => [SHEET_LABEL[k] || k, mask(Object.assign({}, sheet, ch), k)])), reason);
    const what = changed.map(k => SHEET_LABEL[k] || k.replace('loc_deceased', 'place of death').replace('dod', 'date of death')).join(', ');
    if (c.sales_by) N.notify({ userId: c.sales_by, title: 'Call sheet updated — ' + caseId, body: what + ' · ' + reason, link: 'case:' + caseId, dedupe: 'cs:' + caseId + ':' + ctx.now });
    if (c.sfr_id && changed.some(k => ['contact_name', 'tel1', 'tel2', 'contact_address', 'deceased_address', 'place_detail', 'loc_deceased'].includes(k))) notifyEmp(c.sfr_id, 'Case details changed — ' + caseId, what, 'case:' + caseId);
    sse.change('case', caseId); return { ok: true, changed: changed.map(k => SHEET_LABEL[k] || k) };
  });
}
/** Funeral scheme details from the contract system for an FS number (fills the "funeral scheme members" part of the sheet). */
/** Months of contributions overdue: paid to June, seen in December = July to November = 5 (the current month is not yet overdue). */
function monthsOutstanding(paidTo, now) {
  if (!/^\d{4}-\d{2}$/.test(paidTo || '')) return null;
  const [y, m] = paidTo.split('-').map(Number), d = new Date(now || Date.now()); return Math.max(0, (d.getFullYear() - y) * 12 + (d.getMonth() + 1 - m) - 1);
}
function schemeOut(c) {
  const members = D.J(c.members, null) || D.J(c.beneficiaries, []).map(n => ({ name: n, nic: null, rel: null }));
  return { found: true, no: c.no, plan: c.scheme, status: c.status, holder: c.holder, nic: c.nic || null, entry_date: c.entry_date || null, effective_date: c.effective_date || null, paid_to: c.paid_to || null, last_paid: c.last_paid || null,
    payment_mode: c.payment_mode || null, months_outstanding: monthsOutstanding(c.paid_to), beneficiaries: members.map(x => x.name), members };
}
function lookupScheme(no) { const c = D.one('SELECT * FROM contracts WHERE no=?', String(no || '')); return c ? schemeOut(c) : { found: false }; }
/** First-call search of the funeral scheme by FS number, NIC or name (holder or any covered member). */
function searchScheme(q) {
  const t = String(q || '').trim(); if (t.length < 2) return [];
  const like = '%' + t.replace(/[%_]/g, '') + '%', nic = t.toUpperCase().replace(/\s/g, '');
  return D.all('SELECT * FROM contracts WHERE no LIKE ? OR holder LIKE ? OR nic=? OR members LIKE ? OR beneficiaries LIKE ? ORDER BY no LIMIT 10', like, like, nic, like, like).map(schemeOut);
}
function options() { const SL = require('../modules/schemelink'); return Object.assign({}, SHEET_OPTIONS, { scheme_system: SL.external() ? { external: true, name: (Object.assign({ name: 'Scheme system' }, D.setting('scheme_system', {}) || {})).name } : { external: false }, platform_hours: PLATFORM_HOURS, plans: D.all('SELECT DISTINCT scheme FROM contracts WHERE scheme IS NOT NULL ORDER BY scheme').map(x => x.scheme), coordinators: D.all("SELECT u.username, e.name FROM users u LEFT JOIN employees e ON e.id=u.employee_id WHERE u.active=1 AND u.role IN ('Sales Officer','Funeral Coordinator','Operations Manager','Planning Officer') ORDER BY u.username").map(x => x.name || x.username) }); }
/* ---------- 2. Sales Operation sorts the case and assigns the SFR ---------- */
function sortCase(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (['Closed', 'Cancelled'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
    const type = str(b.client_type, 'Client type'); if (!CLIENT_TYPES.includes(type)) throw new AppError(400, 'CLIENT_TYPE', 'Unknown client type');
    const ch = { client_type: type, sales_by: ctx.user.id };
    // the coordinator assigns the SFR (Hamdaan, 20 Dec 2026); Sales sorts the client type and contract only
    if (b.sfr_id && b.sfr_id !== c.sfr_id) { ctx.need(P.SFR_ASSIGN, 'assign the funeral representative (SFR)'); ch.sfr_id = sfrOf(b.sfr_id).id; }
    if (b.contract_no !== undefined && b.contract_no !== (c.contract_no || '')) { if (b.contract_no && !D.one('SELECT no FROM contracts WHERE no=?', String(b.contract_no))) throw new AppError(400, 'CONTRACT_NOT_FOUND', 'Contract ' + b.contract_no + ' was not found in the contract system.'); ch.contract_no = b.contract_no || null; ch.contractual = b.contract_no ? 1 : 0; }
    if (c.intake_status === 'New' || !c.intake_status) ch.intake_status = 'Assigned';
    D.update('cases', caseId, ch);
    D.audit(ctx, 'Funeral case', caseId, 'Sorted by Sales Operation', { client_type: c.client_type, sfr: c.sfr_id }, { client_type: type, sfr: ch.sfr_id || c.sfr_id }, b.note);
    if (ch.sfr_id && ch.sfr_id !== c.sfr_id) notifyEmp(ch.sfr_id, 'New case assigned — ' + caseId, TYPE_LABEL[type] + ' · ' + ((loc(c.loc_deceased) || {}).name || c.death_address || 'place to confirm'), 'case:' + caseId);
    if (type === 'Scheme') require('../modules/schemelink').handoff(ctx, caseId);
    if (!(ch.sfr_id || c.sfr_id)) N.notify({ role: 'Funeral Coordinator', title: 'SFR to assign — ' + caseId, body: TYPE_LABEL[type] + ' · ' + ((loc(c.loc_deceased) || {}).name || c.death_address || 'place to confirm'), prio: 'High', link: 'case:' + caseId, dedupe: 'sfr:' + caseId });
    sse.change('case', caseId); return { ok: true };
  });
}
function sfrOf(id) { const e = D.one('SELECT * FROM employees WHERE id=? AND active=1', id); if (!e || !D.J(e.roles, []).includes('SFR')) throw new AppError(400, 'NOT_SFR', 'Choose an active funeral representative (SFR).'); return e; }
/** The funeral coordinator assigns (or changes) the SFR on a case. */
function assignSfr(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (['Closed', 'Cancelled'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
    const e = sfrOf(str(b.sfr_id, 'Funeral representative (SFR)'));
    if (e.id === c.sfr_id) return { ok: true };
    const ch = { sfr_id: e.id }; if (c.intake_status === 'New' || !c.intake_status) ch.intake_status = 'Assigned';
    D.update('cases', caseId, ch);
    D.audit(ctx, 'Funeral case', caseId, 'SFR assigned by the coordinator', { sfr: c.sfr_id }, { sfr: e.id }, b.note);
    notifyEmp(e.id, 'New case assigned — ' + caseId, (c.client_type ? TYPE_LABEL[c.client_type] + ' · ' : '') + ((loc(c.loc_deceased) || {}).name || c.death_address || 'place to confirm'), 'case:' + caseId);
    if (c.sfr_id) notifyEmp(c.sfr_id, 'Case reassigned — ' + caseId, 'The coordinator gave this case to ' + e.name + '.', 'case:' + caseId);
    sse.change('case', caseId); return { ok: true };
  });
}
function notifyEmp(empId, title, body, link) { const u = D.one('SELECT id FROM users WHERE employee_id=? AND active=1', empId); if (u) N.notify({ userId: u.id, title, body, prio: 'High', link, dedupe: title + '|' + empId }); }
/** Activation: the family confirms the service (active client). Quotation and not-yet-deceased clients are first changed to the agreed type. */
function activate(ctx, caseId, b) {
  // [billing hook] start gate: a Scheme case with unpaid contributions is put On hold (kept even when activation is refused) and cannot
  // start until Sales records the arrears settlement (server/modules/billing.js startGate; setting payment_gate block|warn).
  const gate = require('../modules/billing').startGate(ctx, caseId);
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.intake_status === 'Active') throw new AppError(409, 'ALREADY_DONE', 'The case is already active.');
    if (!ACTIVE_TYPES.includes(c.client_type || '')) throw new AppError(409, 'NOT_ACTIVE_CLIENT', 'Change the client type to Scheme, Invoice or Repatriation (the family has agreed) before activating.');
    if (!c.sfr_id) throw new AppError(409, 'NO_SFR', 'Assign the funeral representative (SFR) first.');
    const ch = { intake_status: 'Active', activated_at: ctx.now, activated_by: ctx.user.username, service_type: str(b.service_type || (c.service_type !== 'To be confirmed' ? c.service_type : ''), 'Service type') };
    if (!c.dod) ch.dod = str(b.dod, 'Date of death');
    if (b.funeral_home) { if (!loc(b.funeral_home)) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown morgue / funeral home'); ch.funeral_home = b.funeral_home; }
    if (!(ch.funeral_home || c.funeral_home)) throw new AppError(400, 'MORGUE_REQUIRED', 'Choose the P.A.S morgue / funeral home the deceased will be taken to.');
    if (b.loc_deceased) ch.loc_deceased = b.loc_deceased;
    require('./manage').checkCase(Object.assign({}, ch), ctx.now, { amend: true });
    D.update('cases', caseId, ch);
    D.audit(ctx, 'Funeral case', caseId, 'Case activated', { intake: c.intake_status }, { intake: 'Active', service: ch.service_type }, b.note);
    notifyEmp(c.sfr_id, 'Case activated — ' + caseId, 'Go to ' + ((loc(ch.loc_deceased || c.loc_deceased) || {}).name || 'the place of death') + '. The transfer team will be confirmed in the app.', 'case:' + caseId);
    sse.change('case', caseId); return gate.warning ? { ok: true, warning: gate.warning } : { ok: true }; // [billing hook] warn mode
  });
}
/* ---------- 3–4. transfer request to the QC Officer and allocation of the transfer team ---------- */
function requestTransfer(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.intake_status !== 'Active') throw new AppError(409, 'NOT_ACTIVE', 'Activate the case before requesting a transfer.');
    if (D.one("SELECT id FROM transfer_requests WHERE case_id=? AND status IN ('Requested','Allocated')", caseId)) throw new AppError(409, 'ALREADY_REQUESTED', 'A transfer is already requested or allocated for this case.');
    const from = b.from_loc || c.loc_deceased, to = b.to_loc || c.funeral_home;
    if (!loc(from)) throw new AppError(409, 'PLACE_NOT_PINNED', 'The place of death is not on the map yet. Ask the family to share their location, paste a Google Maps link, or the SFR\'s position on arrival will set it.');
    if (!loc(to)) throw new AppError(400, 'MORGUE_REQUIRED', 'Choose the morgue first (activate the case).');
    const wanted = b.wanted_at ? parseTime(b.wanted_at, 'time wanted at the place of death') : ctx.now + 45 * MIN;
    if (wanted < ctx.now - 30 * MIN) throw new AppError(400, 'PAST_DATE', 'The time wanted is in the past.');
    const id = rid('TR'); D.insert('transfer_requests', { id, case_id: caseId, from_loc: from, to_loc: to, wanted_at: wanted, note: b.note ? String(b.note).slice(0, 500) : null, status: 'Requested', requested_by: ctx.user.username, requested_at: ctx.now });
    D.audit(ctx, 'Transfer request', id, 'Requested', null, { case: caseId, from, to, wanted }, b.note);
    N.notify({ role: 'QC Officer', title: 'Transfer requested — ' + caseId, body: loc(from).name + ' → ' + loc(to).name + ' · wanted ' + when(wanted) + (b.note ? ' · ' + b.note : ''), prio: 'High', link: 'case:' + caseId, dedupe: 'tr:' + id });
    sse.change('case', caseId); return { id };
  });
}
/** The operation (collection run) a transfer request creates, before any vehicle or staff is chosen. */
function transferPlan(ctx, tr) {
  const c = getCase(tr.case_id), from = loc(tr.from_loc), tpl = from && from.type === 'Private residence' ? 'RES_COLL' : 'HOSP_COLL';
  const g = require('./manage').generate(tpl, { loc_deceased: tr.from_loc, funeral_home: tr.to_loc, branch_id: c.branch_id, collect_at: localIso(Math.max(tr.wanted_at, ctx.now)) }, { now: ctx.now });
  g.missions.forEach(m => { m.name = 'Transfer ' + from.name + ' → ' + loc(tr.to_loc).name; });
  // the time asked for is the team's arrival at the place of death: leave early enough to drive there
  const r0 = g.missions[0].runs[0], first = r0.legs[0], drive = first ? require('./fleet').legEst(first.from_loc, first.to_loc).min : 0;
  r0.planned_start = localIso(Math.max(ctx.now, tr.wanted_at - drive * MIN)); // departure from the base so the team arrives when wanted (preparation is before it)
  return { tpl, g };
}
function candidates(ctx, reqId) {
  const tr = D.one('SELECT * FROM transfer_requests WHERE id=?', reqId); if (!tr) throw new AppError(404, 'NOT_FOUND', 'Transfer request not found');
  const c = getCase(tr.case_id); ctx.scope(c.branch_id, c.entity_id);
  const M = require('./manage'), { tpl, g } = transferPlan(ctx, tr); let out;
  try { D.tx(() => { const res = M.insertOperation(ctx, { case: { id: c.id }, template: tpl, missions: g.missions }); const a = M.alternatives(ctx, res.runs[0]); out = { vehicles: a.vehicles, staff: a.staff, planned_start: D.one('SELECT planned_start FROM runs WHERE id=?', res.runs[0]).planned_start }; throw { rb: 1 }; }); } catch (e) { if (!e.rb) throw D.translate(e); }
  return out;
}
function allocate(ctx, reqId, b) {
  return D.tx(() => {
    const tr = D.one('SELECT * FROM transfer_requests WHERE id=?', reqId); if (!tr) throw new AppError(404, 'NOT_FOUND', 'Transfer request not found');
    const c = getCase(tr.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (tr.status !== 'Requested') throw new AppError(409, 'INVALID_STATUS', 'This request is ' + tr.status.toLowerCase() + '.');
    const vehicle = str(b.vehicle_id, 'Vehicle'), driver = str(b.driver_id, 'Driver'), assistants = (Array.isArray(b.assistants) ? b.assistants : String(b.assistants || '').split(',')).map(x => String(x).trim()).filter(Boolean).filter(x => x !== driver);
    const { tpl, g } = transferPlan(ctx, tr), r0 = g.missions[0].runs[0];
    r0.vehicle_id = vehicle; r0.staff = [{ emp_id: driver, role: 'Driver' }].concat(assistants.map(e => ({ emp_id: e, role: 'Funeral assistant' }))); r0.required_staff = r0.staff.length;
    g.missions = [g.missions[0]]; g.missions[0].runs = [r0];
    const res = require('./manage').commit(ctx, { case: { id: c.id }, template: tpl, missions: g.missions, assign: true });
    D.update('transfer_requests', reqId, { status: 'Allocated', run_id: res.runs[0], allocated_by: ctx.user.username, allocated_at: ctx.now });
    if (c.status === 'Registered') D.update('cases', c.id, { status: 'Planned' });
    require('./ops').caseStatus(c.id, ctx);
    const run = D.one('SELECT * FROM runs WHERE id=?', res.runs[0]), arr = D.one('SELECT planned_arr FROM legs WHERE run_id=? AND to_loc=? ORDER BY seq LIMIT 1', run.id, tr.from_loc);
    const team = r0.staff.map(s => empName(s.emp_id)).join(', '), msg = vehicle + ' · ' + team + ' · expected at ' + loc(tr.from_loc).name + ' ' + when(arr && arr.planned_arr);
    D.audit(ctx, 'Transfer request', reqId, 'Transfer team allocated', null, { run: run.id, vehicle, team: r0.staff.map(s => s.emp_id) });
    if (c.sfr_id) notifyEmp(c.sfr_id, 'Transfer team coming — ' + c.id, msg, 'case:' + c.id);
    const req = D.one('SELECT id FROM users WHERE username=?', tr.requested_by); if (req) N.notify({ userId: req.id, title: 'Transfer team allocated — ' + c.id, body: msg, link: 'case:' + c.id, dedupe: 'tra:' + reqId });
    sse.change('case', c.id); return { ok: true, run: run.id, message: msg };
  });
}
function cancelRequest(ctx, reqId, reason) {
  return D.tx(() => {
    const tr = D.one('SELECT * FROM transfer_requests WHERE id=?', reqId); if (!tr) throw new AppError(404, 'NOT_FOUND', 'Transfer request not found');
    const c = getCase(tr.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (tr.status !== 'Requested') throw new AppError(409, 'INVALID_STATUS', 'Only a request not yet allocated can be withdrawn; cancel the run instead.');
    D.update('transfer_requests', reqId, { status: 'Cancelled', note: (tr.note ? tr.note + ' · ' : '') + 'Cancelled: ' + str(reason, 'Reason') });
    D.audit(ctx, 'Transfer request', reqId, 'Cancelled', null, null, reason); sse.change('case', c.id); return { ok: true };
  });
}
/* ---------- pinning the place of death on the map (the telephonist only has an address) ---------- */
function pinPlace(ctx, c, xy, source) {
  const sh = D.J(c.call_sheet, {}), kind = { Residence: 'Private residence', Hospital: 'Hospital', Clinic: 'Private clinic', 'Home of rest': 'Home of rest' }[sh.place_kind] || 'Private residence';
  const name = ((sh.place_kind || 'Residence') + ' — ' + (sh.deceased_address || c.death_address || sh.contact_address || c.id)).slice(0, 120);
  const id = rid('LOC'); D.insert('locations', { id, name, type: kind, lat: xy.lat, lng: xy.lng, address: c.death_address || sh.deceased_address || null, access: sh.place_detail || null, geofence_m: 150, branch_id: c.branch_id });
  D.update('cases', c.id, { loc_deceased: id, loc_token: null });
  D.audit(ctx, 'Funeral case', c.id, 'Place of death pinned on the map', null, { location: id, source, lat: xy.lat, lng: xy.lng });
  if (c.sales_by) N.notify({ userId: c.sales_by, title: 'Place of death pinned — ' + c.id, body: 'From ' + source + '.', link: 'case:' + c.id, dedupe: 'pin:' + id });
  if (c.sfr_id && !/SFR/.test(source)) notifyEmp(c.sfr_id, 'Place of death on the map — ' + c.id, name, 'case:' + c.id);
  sse.change('case', c.id); return id;
}
function setPlace(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (b.loc_deceased) { if (!loc(b.loc_deceased)) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown place'); D.update('cases', c.id, { loc_deceased: b.loc_deceased }); D.audit(ctx, 'Funeral case', c.id, 'Place of death set from the list', { location: c.loc_deceased }, { location: b.loc_deceased }); sse.change('case', c.id); return { ok: true, id: b.loc_deceased }; }
    const xy = coords(b.map); if (!xy) throw new AppError(400, 'COORDINATES', 'This link has no map position. In Google Maps, open the pin the family sent and copy the link from the address bar, or paste "latitude, longitude".');
    return { ok: true, id: pinPlace(ctx, c, xy, 'a map link entered by ' + ctx.user.username) };
  });
}
/** A secure link the family opens on their phone to share where they are (sent from the staff member's WhatsApp). */
function locationRequest(ctx, caseId, base) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    const token = require('crypto').randomBytes(18).toString('base64url'), url = base + '/loc/' + token, sh = D.J(c.call_sheet, {});
    D.update('cases', c.id, { loc_token: token, loc_token_exp: ctx.now + 2 * DAY });
    D.audit(ctx, 'Funeral case', c.id, 'Location request link created', null, null);
    const digits = String(sh.tel1 || c.caller_phone || '').replace(/[^\d]/g, ''), intl = digits.length === 7 || digits.length === 8 ? '230' + digits : digits;
    const text = 'Elie & Sons: to help our team find you, please open this link and tap "Share my location": ' + url;
    return { url, expires: ctx.now + 2 * DAY, whatsapp: intl ? 'https://wa.me/' + intl + '?text=' + encodeURIComponent(text) : null, sms: intl ? 'sms:+' + intl + '?body=' + encodeURIComponent(text) : null, text };
  });
}
/** Public (no sign-in): the family's phone sends its position once; the link expires after 48 hours or once used. */
function sharedLocation(token, b) {
  return D.tx(() => {
    const c = token && D.one('SELECT * FROM cases WHERE loc_token=?', String(token));
    if (!c || !c.loc_token_exp || c.loc_token_exp < Date.now()) throw new AppError(404, 'LINK_EXPIRED', 'This link has expired or was already used. Please call Elie & Sons.');
    if (!b) return { ok: true };
    const lat = num(b.lat, 'latitude', { min: -90, max: 90 }), lng = num(b.lng, 'longitude', { min: -180, max: 180 });
    const sys = { user: { id: 'family', username: 'family (shared link)', role: 'public' }, now: Date.now() };
    if (c.loc_deceased) { D.update('cases', c.id, { loc_token: null }); D.audit(sys, 'Funeral case', c.id, 'Family shared a location (place already set)', null, { lat, lng, acc: b.acc }); N.notify({ role: 'Sales Officer', title: 'Family shared a location — ' + c.id, body: 'The place was already set; check it: ' + lat.toFixed(5) + ', ' + lng.toFixed(5), link: 'case:' + c.id }); return { ok: true }; }
    pinPlace(sys, c, { lat, lng }, 'the family\'s phone (shared link, accuracy ' + Math.round(b.acc || 0) + ' m)'); return { ok: true };
  });
}
/* ---------- 5. SFR time-in / time-out at the place of death (from the phone; offline-capable through the event queue) ---------- */
function sfrVisit(ctx, empId, caseId, kind, at, gps) {
  const c = getCase(String(caseId || ''));
  if (c.sfr_id !== empId) throw new AppError(403, 'NOT_ASSIGNED', 'This case is not assigned to you.');
  if (c.intake_status !== 'Active') throw new AppError(409, 'NOT_ACTIVE', 'The case is not active yet.');
  const open = D.one('SELECT * FROM sfr_visits WHERE case_id=? AND emp_id=? AND time_out IS NULL ORDER BY time_in DESC LIMIT 1', c.id, empId), place = loc(c.loc_deceased);
  const dist = gps && gps.lat != null && place ? Math.round(require('../util').hav({ lat: +gps.lat, lng: +gps.lng }, place) * 1000) : null;
  if (kind === 'in') {
    if (open) return { ok: true, already: true };
    if (!place && gps && gps.lat != null && (gps.acc == null || gps.acc <= 100)) { pinPlace(ctx, c, { lat: +gps.lat, lng: +gps.lng }, 'the SFR\'s position on arrival'); }
    const id = rid('SV'); D.insert('sfr_visits', { id, case_id: c.id, emp_id: empId, location_id: c.loc_deceased, time_in: at, in_lat: gps && gps.lat, in_lng: gps && gps.lng, in_dist_m: dist, device_id: ctx.device || null });
    D.audit(ctx, 'Funeral case', c.id, 'SFR time-in at the place of death', null, { emp: empId, distance_m: dist });
    N.notify({ role: 'Sales Officer', title: 'SFR arrived — ' + c.id, body: empName(empId) + ' at ' + (place ? place.name : 'the place of death') + ' ' + when(at) + (dist != null && dist > 1000 ? ' (phone ' + (dist / 1000).toFixed(1) + ' km away)' : ''), link: 'case:' + c.id, dedupe: 'sfrin:' + id });
    sse.change('case', c.id); return { ok: true, id };
  }
  if (kind === 'out') {
    if (!open) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Record your arrival first.');
    if (at < open.time_in) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Time-out cannot be before time-in.');
    D.update('sfr_visits', open.id, { time_out: at, out_lat: gps && gps.lat, out_lng: gps && gps.lng, out_dist_m: dist });
    D.audit(ctx, 'Funeral case', c.id, 'SFR time-out at the place of death', null, { emp: empId, minutes: Math.round((at - open.time_in) / MIN) });
    sse.change('case', c.id); return { ok: true };
  }
  throw new AppError(400, 'INVALID', 'Unknown SFR step');
}
/* ---------- views ---------- */
/** Everything about the intake of one case: caller, client type, SFR, transfers (with the team's times at the place of death) and SFR visits. */
function summary(caseId) {
  const c = getCase(caseId);
  const transfers = D.all('SELECT * FROM transfer_requests WHERE case_id=? ORDER BY requested_at', caseId).map(t => {
    const run = t.run_id && D.one('SELECT id, status, vehicle_id, actual_start FROM runs WHERE id=?', t.run_id);
    const leg = run && D.one('SELECT planned_arr, actual_arr FROM legs WHERE run_id=? AND to_loc=? ORDER BY seq LIMIT 1', run.id, t.from_loc), next = run && D.one('SELECT actual_dep FROM legs WHERE run_id=? AND from_loc=? ORDER BY seq LIMIT 1', run.id, t.from_loc);
    return Object.assign(t, { from_name: (loc(t.from_loc) || {}).name, to_name: (loc(t.to_loc) || {}).name, run: run ? Object.assign(run, { team: D.all('SELECT s.role, e.name, s.ack_at FROM run_staff s JOIN employees e ON e.id=s.emp_id WHERE s.run_id=? AND s.released_at IS NULL', run.id), expected_at: leg && leg.planned_arr, time_in: leg && leg.actual_arr, time_out: next && next.actual_dep }) : null });
  });
  return { client_type: c.client_type, client_label: TYPE_LABEL[c.client_type] || 'To sort', intake_status: c.intake_status, caller: { name: c.caller_name, phone: c.caller_phone, relation: c.caller_relation }, address: c.death_address,
    sfr: c.sfr_id ? { id: c.sfr_id, name: empName(c.sfr_id) } : null, sales_by: c.sales_by ? (D.one('SELECT username FROM users WHERE id=?', c.sales_by) || {}).username : null, activated_at: c.activated_at, activated_by: c.activated_by,
    transfers, visits: D.all('SELECT v.*, e.name FROM sfr_visits v JOIN employees e ON e.id=v.emp_id WHERE v.case_id=? ORDER BY time_in', caseId), sheet: D.J(c.call_sheet, null), pinned: !!loc(c.loc_deceased), place_name: (loc(c.loc_deceased) || {}).name || null, link_open: !!(c.loc_token && c.loc_token_exp > Date.now()), deceased: c.deceased, dod: c.dod, loc_deceased: c.loc_deceased, fs_unverified: (() => { const sh = D.J(c.call_sheet, {}); return !require('../modules/schemelink').external() && !!(sh.fs_number && !D.one('SELECT no FROM contracts WHERE no=?', sh.fs_number)); })() };
}
/** Sales Operation lists (one per client type, plus the cases still to sort). */
function salesQueue(ctx, q) {
  q = q || {};
  const rows = D.all("SELECT * FROM cases WHERE status NOT IN ('Closed','Cancelled') AND (intake_status IN ('New','Assigned') OR (intake_status='Active' AND registered > ?)) ORDER BY registered DESC", Date.now() - 14 * DAY).filter(c => ctx.inScope(c.branch_id, c.entity_id));
  const out = rows.map(c => { const s = summary(c.id), t = s.transfers[s.transfers.length - 1]; return { id: c.id, registered: c.registered, deceased: ctx.can('deceased.read') ? c.deceased : 'Restricted', place: (loc(c.loc_deceased) || {}).name || c.death_address, caller: c.caller_name, client_type: c.client_type || null, intake_status: c.intake_status, sfr: s.sfr && s.sfr.name, transfer: t ? t.status + (t.run ? ' · ' + t.run.vehicle_id + ' · ' + t.run.status : '') : null, sfr_in: (s.visits[s.visits.length - 1] || {}).time_in || null }; });
  const groups = [{ key: '', label: 'To sort (new calls)', count: out.filter(x => !x.client_type).length }].concat(CLIENT_TYPES.map(t => ({ key: t, label: TYPE_LABEL[t], count: out.filter(x => x.client_type === t).length })));
  return { groups, types: CLIENT_TYPES, labels: TYPE_LABEL, cases: q.type == null ? out : out.filter(x => (x.client_type || '') === q.type) };
}
function transferQueue(ctx, q) {
  const rows = D.all("SELECT t.*, c.branch_id, c.entity_id FROM transfer_requests t JOIN cases c ON c.id=t.case_id WHERE t.status=? OR t.requested_at > ? ORDER BY CASE t.status WHEN 'Requested' THEN 0 ELSE 1 END, t.wanted_at", 'Requested', Date.now() - 2 * DAY).filter(t => ctx.inScope(t.branch_id, t.entity_id));
  return rows.map(t => Object.assign(summary(t.case_id).transfers.find(x => x.id === t.id), { case_status: (D.one('SELECT client_type FROM cases WHERE id=?', t.case_id) || {}).client_type }));
}
/** Phone view of the SFR's own cases. */
function sfrCases(empId) {
  return D.all("SELECT * FROM cases WHERE sfr_id=? AND status NOT IN ('Closed','Cancelled') AND intake_status IN ('Assigned','Active') ORDER BY registered DESC LIMIT 20", empId).map(c => {
    const s = summary(c.id), p = loc(c.loc_deceased);
    const sh = s.sheet || {}; return { id: c.id, deceased: c.deceased, client: s.client_label, intake_status: c.intake_status, contact: c.contact, caller: s.caller, tel2: sh.tel2 || null, contact_address: sh.contact_address || null, deceased_address: sh.deceased_address || null, doctor: [sh.doctor_kind, sh.doctor_name].filter(Boolean).join(' · ') || null, place: p ? { name: p.name, type: p.type, lat: p.lat, lng: p.lng, address: p.address } : null, address: c.death_address, morgue: (loc(c.funeral_home) || {}).name || null, transfers: s.transfers, visits: s.visits.filter(v => v.emp_id === empId) };
  });
}
module.exports = { setPlace, locationRequest, sharedLocation, updateCall, lookupScheme, searchScheme, monthsOutstanding, options, SHEET_OPTIONS, CLIENT_TYPES, ACTIVE_TYPES, TYPE_LABEL, coords, createCall, sortCase, assignSfr, activate, requestTransfer, candidates, allocate, cancelRequest, sfrVisit, summary, salesQueue, transferQueue, sfrCases };
