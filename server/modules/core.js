'use strict';
/* Shared reference data used by several modules: the plan entitlements (what each funeral scheme plan includes).
   Owned here so the fiche, billing and scheme modules can all read it. */
const schema = `
CREATE TABLE IF NOT EXISTS plan_entitlements(plan TEXT NOT NULL, item_id TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, note TEXT, PRIMARY KEY(plan, item_id));
`;
function entitlementsFor(plan, caseId) {
  const D = require('../db');
  // the scheme system may send the items a case's plan covers; they take precedence over the plan table
  if (caseId) { const e = require('./schemelink').entitlementsFor(caseId); if (e && e.length) return e; }
  return plan ? D.all('SELECT item_id, qty, note FROM plan_entitlements WHERE plan=?', plan) : [];
}
module.exports = { schema, entitlementsFor };
