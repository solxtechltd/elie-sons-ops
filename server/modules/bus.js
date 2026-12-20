'use strict';
/* In-process events between modules. Handlers run synchronously, inside the caller's transaction:
   a handler must not throw for a business shortfall (record it instead), so that one module never blocks another.
   Events: 'fiche.completed' {caseId, rev}, 'fiche.reopened' {caseId, rev, reason}, 'case.released' {caseId},
           'invoice.changed' {caseId}, 'payment.confirmed' {caseId, paymentId}, 'case.closed' {caseId}. */
const handlers = {};
module.exports = {
  on(evt, fn) { (handlers[evt] = handlers[evt] || []).push(fn); },
  emit(evt, payload, ctx) { (handlers[evt] || []).forEach(fn => fn(payload, ctx)); }
};
