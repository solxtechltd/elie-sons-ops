'use strict';
/* Shared reference data used by several modules: the plan entitlements (what each funeral scheme plan includes).
   Owned here so the fiche, billing and scheme modules can all read it. */
const schema = `
CREATE TABLE IF NOT EXISTS plan_entitlements(plan TEXT NOT NULL, item_id TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, note TEXT, PRIMARY KEY(plan, item_id));
`;
function entitlementsFor(plan) { const D = require('../db'); return plan ? D.all('SELECT item_id, qty, note FROM plan_entitlements WHERE plan=?', plan) : []; }
module.exports = { schema, entitlementsFor };
