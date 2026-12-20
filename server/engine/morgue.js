'use strict';
/* Funeral status — where every deceased is, from the call to the burial or cremation.
   Stages 1–2 and 6–8 come from the vehicle runs and the chain-of-custody records; stages 3–6 are the QC Officer's
   steps at the P.A.S morgue (check-in with a QC check, checklist approved, checklist completed, cold room or release).
   Every QC step is audited and can only follow the previous one. */
const D = require('../db');
const N = require('../services/notify');
const { AppError, rid, str, MIN, HR, DAY } = require('../util');

const STAGES = [
  { n: 0, key: 'registered', label: 'Case registered', short: 'Registered' },
  { n: 1, key: 'to_morgue', label: 'On the way to the P.A.S morgue (hospital or home → morgue)', short: 'To morgue' },
  { n: 2, key: 'at_morgue', label: 'Reached P.A.S morgue', short: 'At morgue' },
  { n: 3, key: 'checkin', label: 'Body entering morgue — QC check', short: 'QC check-in' },
  { n: 4, key: 'prep', label: 'Body under preparation — QC checklist approved', short: 'Preparation' },
  { n: 5, key: 'ready', label: 'Body ready for funeral — QC checklist completed', short: 'Ready' },
  { n: 6, key: 'cold_or_way', label: 'In cold room or on the way to the funeral', short: 'Cold room / on way' },
  { n: 7, key: 'at_site', label: 'Reached funeral site', short: 'At funeral site' },
  { n: 8, key: 'completed', label: 'Completed', short: 'Completed' }
];
const DEFAULT_CHECKLISTS = {
  checkin: ['Identity tag matches the case (scanned or read)', 'Fiche de morgue received and complete', 'Condition of the body noted', 'Personal effects listed and stored', 'Clothes received from the family', 'Documents received (death certificate, release form)'],
  prep: ['Preparation instructions checked against the fiche de morgue', 'Embalming decision recorded', 'Clothing and presentation instructions confirmed', 'Embalmer assigned'],
  ready: ['Bathing done', 'Embalming done (or not required)', 'Dressed as instructed', 'Presentation and cosmetics done', 'Final identity check — tag still in place', 'Placed in coffin or on stretcher as instructed'],
  // [billing hook] QC 3 — the further inspection immediately before release when the body was kept in the cold room (12 Dec spec §5)
  pre_release: ['Identity tag still in place', 'Condition after cold storage checked', 'Presentation touched up']
};
/* One source of truth for which stages and QC actions apply to a service. A "Collection only" service ends at the morgue:
   the body is collected, brought to the P.A.S morgue and released to the family or the next funeral home — no QC
   preparation, cold room or funeral site. Every other service goes through all stages. */
const QC_ACTIONS = ['checkin', 'prep_approved', 'ready', 'cold_room', 'pre_release', 'released']; // pre_release = QC 3 after the cold room [billing hook]
const isCollectionOnly = serviceType => /Collection only/i.test(serviceType || '');
function applies(serviceType) {
  return isCollectionOnly(serviceType) ? { stages: ['registered', 'to_morgue', 'at_morgue', 'completed'], actions: ['released'] } : { stages: STAGES.map(s => s.key), actions: QC_ACTIONS.slice() };
}
const checklists = () => Object.assign({}, DEFAULT_CHECKLISTS, D.setting('qc_checklists', {}) || {});
const events = caseId => D.all('SELECT * FROM morgue_events WHERE case_id=? ORDER BY at, rowid', caseId).map(e => Object.assign(e, { data: D.J(e.data, {}) }));
const locName = id => id ? ((D.one('SELECT name FROM locations WHERE id=?', id) || {}).name || id) : null;

/** Stage of one case: every stage with its time (null when not reached) and the current stage. */
function status(c) {
  const ev = events(c.id), at = {}, info = {};
  const runs = D.all("SELECT r.*, m.kind mkind FROM runs r JOIN missions m ON m.id=r.mission_id WHERE m.case_id=? AND r.status<>'Cancelled' ORDER BY r.planned_start", c.id);
  const ho = D.all('SELECT * FROM handovers WHERE case_id=? ORDER BY at', c.id);
  const legs = runs.length ? D.all('SELECT l.*, r.id rid FROM legs l JOIN runs r ON r.id=l.run_id WHERE r.id IN (' + runs.map(() => '?').join(',') + ') ORDER BY l.actual_arr', ...runs.map(r => r.id)) : [];
  const fh = c.funeral_home, site = c.ceremony || c.cemetery;
  at.registered = c.registered;
  // 1 — the collection run has left for the place of death (or the deceased has been collected)
  const firstColl = ho.find(h => h.kind === 'Collection' && (!c.loc_deceased || h.location_id === c.loc_deceased)) || ho.find(h => h.kind === 'Collection');
  const collRun = firstColl ? runs.find(r => r.id === firstColl.run_id) : runs.find(r => r.mkind === 'Collection' && r.actual_start);
  if (collRun && collRun.actual_start) at.to_morgue = collRun.actual_start; else if (firstColl) at.to_morgue = firstColl.at;
  if (firstColl) info.to_morgue = 'Collected at ' + locName(firstColl.location_id) + ' ' + iso(firstColl.at) + (collRun ? ' · run ' + collRun.id : '');
  else if (collRun) info.to_morgue = 'Run ' + collRun.id + ' on its way to ' + locName(c.loc_deceased);
  // 2 — arrival at the morgue (funeral home) on the collection run, or the handover there
  if (fh) {
    const arr = legs.find(l => l.to_loc === fh && l.actual_arr && (!collRun || l.rid === collRun.id)), hIn = ho.find(h => h.kind === 'Handover' && h.location_id === fh);
    const t = [arr && arr.actual_arr, hIn && hIn.at].filter(Boolean); if (t.length) { at.at_morgue = Math.min(...t); info.at_morgue = locName(fh) + (hIn ? ' · handed over to ' + hIn.receiving_party : ''); }
  }
  // 3–5 — the QC Officer's steps
  const e = k => ev.find(x => x.kind === k);
  const open = x => ((x.data.missing || []).length ? ' · open items: ' + x.data.missing.join('; ') : '') + (x.note ? ' · note: ' + x.note : '');
  if (e('checkin')) { const x = e('checkin'); at.checkin = x.at; info.checkin = 'By ' + x.username + (x.data.idVerified ? ' · identity verified' : ' · identity NOT scanned') + open(x); }
  if (e('prep_approved')) { const x = e('prep_approved'); at.prep = x.at; info.prep = 'Approved by ' + x.username + (x.data.embalmer ? ' · embalmer ' + x.data.embalmer : '') + (x.data.embalming ? ' · embalming to be done' : '') + open(x); }
  if (e('ready')) { const x = e('ready'); at.ready = x.at; info.ready = 'Checklist completed by ' + x.username + ((x.data.missing || []).length ? '' : ' · all items ticked') + open(x); }
  // 6 — cold room, released to the transfer team, or a vehicle collecting at the morgue after it was ready
  const cold = ev.filter(x => x.kind === 'cold_room').pop(), rel = e('released');
  const leftMorgue = fh ? ho.find(h => h.kind === 'Collection' && h.location_id === fh && (!at.at_morgue || h.at >= at.at_morgue)) : null;
  const t6 = [cold && cold.at, rel && rel.at, leftMorgue && leftMorgue.at].filter(Boolean);
  if (t6.length) {
    at.cold_or_way = Math.min(...t6);
    info.cold_or_way = leftMorgue || rel ? 'On the way to the funeral' + (leftMorgue ? ' · run ' + leftMorgue.run_id + ' ' + iso(leftMorgue.at) : ' · released by ' + rel.username) : 'In cold room ' + (cold.data.place || '');
    info.where = leftMorgue || rel ? 'on_way' : 'cold_room';
  }
  // 7 — arrival at the ceremony (or directly at the cemetery / crematorium)
  if (site) { const a = legs.find(l => (l.to_loc === c.ceremony || l.to_loc === c.cemetery) && l.actual_arr && (!at.at_morgue || l.actual_arr > at.at_morgue)); if (a) { at.at_site = a.actual_arr; info.at_site = locName(a.to_loc); } }
  // 8 — handed over at the cemetery / crematorium, or the case is closed
  const done = c.cemetery && ho.find(h => h.kind === 'Handover' && h.location_id === c.cemetery);
  const ap = applies(c.service_type);
  if (isCollectionOnly(c.service_type) && rel) { at.completed = rel.at; info.completed = 'Released to ' + rel.data.to + ' by ' + rel.username + (rel.note ? ' · note: ' + rel.note : ''); }
  else if (done) { at.completed = done.at; info.completed = (/Cremation/i.test(c.service_type) ? 'Cremation' : 'Burial') + ' handover at ' + locName(c.cemetery); }
  else if (c.status === 'Closed' || (/Collection only/i.test(c.service_type) && ['Completed', 'Closed'].includes(c.status))) { at.completed = (D.one("SELECT MAX(at) t FROM audit_log WHERE entity='Funeral case' AND ref=? AND action='Status derived'", c.id) || {}).t || at.at_morgue || c.registered; info.completed = 'Case ' + c.status.toLowerCase(); }
  if (c.status === 'Cancelled') info.cancelled = true;
  const na = STAGES.map(s => s.key).filter(k => !ap.stages.includes(k));
  na.forEach(k => { if (at[k]) { info[k] = 'Recorded although not applicable to this service: ' + iso(at[k]) + (info[k] ? ' · ' + info[k] : ''); delete at[k]; } });
  let cur = 0; STAGES.forEach(s => { if (at[s.key]) cur = s.n; });
  // stages passed without a record (e.g. hearse left the morgue with no QC check-in) are shown as skipped
  const skipped = STAGES.filter(s => s.n > 0 && s.n < cur && !at[s.key] && !na.includes(s.key)).map(s => s.key);
  const stage = STAGES[cur];
  if (cur === 0) { const tr = D.one("SELECT status FROM transfer_requests WHERE case_id=? AND status IN ('Requested','Allocated') ORDER BY requested_at DESC LIMIT 1", c.id);
    const planned = D.one("SELECT MIN(r.planned_start) t FROM runs r JOIN missions m ON m.id=r.mission_id WHERE m.case_id=? AND r.status<>'Cancelled'", c.id).t;
    info.registered = !c.intake_status || c.intake_status === 'Active' ? (planned && !tr ? 'Active — collection planned ' + iso(planned) : tr ? (tr.status === 'Requested' ? 'Active — transfer requested from the QC Officer' : 'Active — transfer team allocated') : 'Active — transfer not yet requested') : c.intake_status === 'New' ? 'New call — waiting for Sales Operation' : 'Sorted by Sales' + (c.sfr_id ? ', SFR assigned' : '') + ' — not yet activated'; }
  return { stage: stage.n, key: stage.key, label: cur === 6 && info.where === 'cold_room' ? 'In cold room' : cur === 6 ? 'On the way to the funeral' : cur === 0 ? 'Case registered — ' + info.registered.replace(/^Active — /, 'active, ') : stage.label, since: at[stage.key] || null, skipped,
    stages: STAGES.map(s => ({ n: s.n, key: s.key, label: s.label, short: s.short, at: at[s.key] || null, info: info[s.key] || null, skipped: skipped.includes(s.key), na: na.includes(s.key) })),
    morgue: ev, next: nextStep(cur, c, info), cancelled: !!info.cancelled, collectionOnly: isCollectionOnly(c.service_type), actions: info.cancelled || ['Cancelled', 'Closed'].includes(c.status) || (!isCollectionOnly(c.service_type) && (c.status === 'Completed' || cur >= 7 || (cur === 6 && info.where === 'on_way'))) ? [] : nextActions(ev, ap) }; // no QC step once the body has left the morgue; a collection-only service ends with the release
}
/** QC actions the QC Officer can record now, in sequence, for this service. */
function nextActions(ev, ap) {
  const has = k => ev.some(x => x.kind === k);
  if (!ap.actions.includes('checkin')) return ap.actions.filter(a => !has(a));
  // [billing hook] after a stay in the cold room, QC 3 (pre_release) must pass before the release is offered
  const qc3 = needsQc3(ev);
  return !has('checkin') ? ['checkin'] : !has('prep_approved') ? ['prep_approved'] : !has('ready') ? ['ready'] : ['cold_room'].concat(qc3 ? ['pre_release'] : has('released') ? [] : ['released']);
}
/** [billing hook] True when the body went to the cold room and no passing QC 3 (pre-release) check was recorded after its last entry. */
function needsQc3(ev) {
  const lastCold = ev.filter(x => x.kind === 'cold_room').pop(); if (!lastCold) return false;
  return !ev.some(x => x.kind === 'pre_release' && x.data && x.data.pass && (x.at > lastCold.at || (x.at === lastCold.at && ev.indexOf(x) > ev.indexOf(lastCold))));
}
function nextStep(cur, c) {
  if (cur === 0 && c.intake_status === 'New') return 'Sales Operation: sort by client type and assign the SFR';
  if (cur === 0 && c.intake_status === 'Assigned') return 'Sales: activate the case once the family confirms';
  if (cur === 0 && !D.one("SELECT 1 FROM transfer_requests WHERE case_id=? AND status IN ('Requested','Allocated')", c.id) && !D.one('SELECT 1 FROM missions WHERE case_id=?', c.id)) return 'Sales: request the transfer vehicle from the QC Officer';
  if (cur === 0 && D.one("SELECT 1 FROM transfer_requests WHERE case_id=? AND status='Requested'", c.id)) return 'QC Officer: allocate the transfer team';
  if (/Collection only/i.test(c.service_type || '') && cur >= 2 && cur < 8) return 'Release of the body to the family or the next funeral home, then close the case';
  if (cur === 0) return 'Collection run to leave for ' + (locName(c.loc_deceased) || 'the place of death');
  if (cur === 1) return 'Arrival at ' + (locName(c.funeral_home) || 'the P.A.S morgue');
  if (cur === 2) return 'QC Officer: check-in with the QC check';
  if (cur === 3) return 'QC Officer: approve the preparation checklist';
  if (cur === 4) return 'Preparation (bathing, embalming, dressing), then QC checklist completed';
  if (cur === 5) return 'Cold room, or release to the transfer team / hearse';
  if (cur === 6) return 'Arrival at ' + (locName(c.ceremony || c.cemetery) || 'the funeral site');
  if (cur === 7) return 'Burial or cremation handover at ' + (locName(c.cemetery) || 'the site');
  return null;
}
const iso = ms => require('../util').localIso(ms).replace('T', ' ');

/** QC Officer step. action: checkin | prep_approved | ready | cold_room | released. */
function record(ctx, caseId, b) {
  return D.tx(() => {
    const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found');
    ctx.scope(c.branch_id, c.entity_id);
    if (['Cancelled', 'Closed'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
    const kind = String(b.action || ''), ev = events(caseId), has = k => ev.some(x => x.kind === k), CL = checklists(), ap = applies(c.service_type);
    if (QC_ACTIONS.includes(kind) && !ap.actions.includes(kind)) throw new AppError(409, 'NOT_APPLICABLE', 'This QC step does not apply to a ' + c.service_type + ' service: the body is released to the family or the next funeral home from the morgue.');
    const need = (k, what) => { if (!has(k)) throw new AppError(409, 'OUT_OF_SEQUENCE', what); };
    const ticks = list => { const got = b.checklist || {}; const miss = list.filter(i => !got[i]); if (miss.length && !String(b.note || '').trim()) throw new AppError(400, 'CHECKLIST_INCOMPLETE', 'Tick every item, or explain in the note: ' + miss.join('; ') + '.'); return { checklist: Object.fromEntries(list.map(i => [i, !!got[i]])), missing: miss }; };
    const now = ctx.now, data = {};
    if (kind === 'checkin') {
      if (has('checkin')) throw new AppError(409, 'ALREADY_DONE', 'The body has already been checked in.');
      const st = status(c);
      if (!st.stages[2].at && !String(b.note || '').trim()) throw new AppError(409, 'NOT_ARRIVED', 'No arrival at the morgue is recorded for this case. Explain in the note (for example, brought by another company).');
      const code = String(b.idCode || '').trim();
      if (code) { if (code !== c.internal_ref) throw new AppError(409, 'ID_MISMATCH', 'The identity code does not match this case. Do not accept the body — call the Operations Manager.'); data.idVerified = true; }
      else { if (!String(b.note || '').trim()) throw new AppError(400, 'ID_REQUIRED', 'Scan or type the identity code from the tag, or explain in the note why it could not be read.'); data.idVerified = false; }
      Object.assign(data, ticks(CL.checkin));
      data.tag = require('../modules/billing').issueTag(ctx, caseId); // [billing hook] body tag ES-YYYY-NNNNN issued at morgue entry (26 Nov module 4)
    } else if (kind === 'prep_approved') {
      need('checkin', 'Check the body in first.'); if (has('prep_approved')) throw new AppError(409, 'ALREADY_DONE', 'The preparation checklist is already approved.');
      Object.assign(data, ticks(CL.prep)); data.embalmer = str(b.embalmer, 'Embalmer', { max: 120 }); data.embalming = !!b.embalming;
    } else if (kind === 'ready') {
      need('prep_approved', 'Approve the preparation checklist first.'); if (has('ready')) throw new AppError(409, 'ALREADY_DONE', 'The QC checklist is already completed.');
      Object.assign(data, ticks(CL.ready));
    } else if (kind === 'cold_room') {
      need('ready', 'Complete the QC checklist first.'); data.place = str(b.place, 'Cold room place (e.g. CR-1 / tray 4)', { max: 60 });
    } else if (kind === 'pre_release') { // [billing hook] QC 3: inspection immediately before release, after the cold room; an unticked item is a hold
      need('ready', 'Complete the QC checklist first.'); need('cold_room', 'QC 3 applies only after a stay in the cold room.');
      if (!needsQc3(ev)) throw new AppError(409, 'ALREADY_DONE', 'QC 3 has already passed since the body left the cold room.');
      Object.assign(data, ticks(CL.pre_release)); data.pass = !data.missing.length; data.cold_exit = now; data.place = (ev.filter(x => x.kind === 'cold_room').pop().data || {}).place || null;
    } else if (kind === 'released') {
      if (isCollectionOnly(c.service_type)) { if (!status(c).stages[2].at && !String(b.note || '').trim()) throw new AppError(409, 'NOT_ARRIVED', 'No arrival at the morgue is recorded for this case. Explain in the note.'); }
      else need('ready', 'Complete the QC checklist first.');
      if (has('released')) throw new AppError(409, 'ALREADY_DONE', 'Already released.');
      // [billing hook] release gate: QC 3 after the cold room, then the payment clearance (server/modules/billing.js)
      if (!isCollectionOnly(c.service_type) && needsQc3(ev)) throw new AppError(409, 'QC3_REQUIRED', 'The body was kept in the cold room: record a passing QC 3 pre-release check before the release.');
      const pay = require('../modules/billing').releaseGate(ctx, c); if (pay.warning) data.payment_warning = pay.warning;
      data.to = str(b.to, isCollectionOnly(c.service_type) ? 'Released to (family member or funeral home)' : 'Released to (transfer team or hearse driver)', { max: 120 }); if (b.runId) data.run = String(b.runId);
    } else throw new AppError(400, 'ACTION', 'Unknown QC step.');
    const id = rid('MG'), note = b.note ? String(b.note).slice(0, 1000) : null;
    D.insert('morgue_events', { id, case_id: caseId, kind, at: now, user_id: ctx.user.id, username: ctx.user.username, data: JSON.stringify(data), note });
    D.audit(ctx, 'Funeral status', caseId, 'QC — ' + ({ checkin: 'body checked in', prep_approved: 'preparation checklist approved', ready: 'QC checklist completed', cold_room: 'placed in cold room', pre_release: data.pass ? 'QC 3 pre-release check passed' : 'QC 3 pre-release check on hold', released: isCollectionOnly(c.service_type) ? 'released to the family or funeral home' : 'released to transfer team' })[kind], null, data, note);
    if (kind === 'checkin' && !data.idVerified) N.notify({ role: 'Operations Manager', title: 'Body checked in without identity scan — ' + caseId, body: note || '', prio: 'High', link: 'case:' + caseId, dedupe: 'qcid:' + caseId });
    if ((data.missing || []).length) N.notify({ role: 'Operations Manager', title: 'QC checklist with open items — ' + caseId, body: data.missing.join('; ') + (note ? ' · ' + note : ''), link: 'case:' + caseId, dedupe: 'qcmiss:' + id });
    if (kind === 'released') require('../modules/billing').afterRelease(ctx, caseId); // [billing hook] emits 'case.released'
    require('../services/sse').change('case', caseId);
    return Object.assign({ ok: true, id, status: status(D.one('SELECT * FROM cases WHERE id=?', caseId)) }, data.tag ? { tag: data.tag } : {}, data.payment_warning ? { warning: data.payment_warning } : {});
  });
}
/** Control at the morgue door: a vehicle may only collect a body the QC Officer has checked in and completed. */
function checkLeaving(caseId, locId) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c || !c.funeral_home || locId !== c.funeral_home) return null;
  const ev = events(caseId), has = k => ev.some(x => x.kind === k);
  if (has('checkin') && !has('ready')) throw new AppError(409, 'QC_NOT_COMPLETE', 'The QC Officer has not completed the checklist for this body. It cannot leave the morgue yet.');
  return has('checkin') ? null : 'Body left ' + locName(locId) + ' with no QC check-in recorded';
}
/** Overview of all cases in progress (and those completed in the last 2 days, unless all=1). */
function overview(ctx, q) {
  q = q || {}; const since = Date.now() - 2 * DAY;
  const rows = D.all("SELECT * FROM cases WHERE status<>'Cancelled' ORDER BY COALESCE(funeral_at, registered)").filter(c => ctx.inScope(c.branch_id, c.entity_id));
  const out = [];
  for (const c of rows) {
    const s = status(c);
    if (['Quotation', 'Not yet deceased'].includes(c.client_type) && c.intake_status !== 'Active') continue; // potential clients stay in Sales Operation
    if (!q.all && s.key === 'completed' && (s.since || 0) < since) continue;
    if (q.stage && String(s.stage) !== String(q.stage)) continue;
    out.push({ id: c.id, deceased: ctx.can('deceased.read') ? c.deceased : 'Restricted', service_type: c.service_type, branch_id: c.branch_id, funeral_at: c.funeral_at, case_status: c.status,
      stage: s.stage, key: s.key, label: s.label, since: s.since, next: s.next, skipped: s.skipped, stages: s.stages.map(x => ({ n: x.n, at: x.at, skipped: x.skipped, na: x.na })) });
  }
  const counts = STAGES.map(s => ({ n: s.n, short: s.short, label: s.label, count: out.filter(x => x.stage === s.n).length }));
  return { now: Date.now(), stages: STAGES, counts, cases: out };
}
module.exports = { applies, QC_ACTIONS, STAGES, status, record, overview, checkLeaving, checklists, events };
