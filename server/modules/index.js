'use strict';
/* Operations modules added on top of the fleet system (Elie & Sons operations system, built from ERP 001).
   Each module exports any of: schema (SQL), migrate(add), ensure(D) — idempotent reference data run at every start
   (so an existing live database gets it too), seedDemo(D, now) — sample data for a fresh non-production database,
   routes(r, deps) — API routes. */
// The funeral scheme is administered in a separate system (Hamdaan, 20 Dec 2026): schemelink hands Scheme cases over to it.
// SCHEME_SYSTEM=internal brings back the former in-app scheme module instead.
// The scheme module stays loaded for Repatriation, Tombscare and the plan contents; in external mode it offers only those (scheme.js).
const NAMES = ['core', 'store', 'fiche', 'billing', 'scheme', 'schemelink', 'boards'];
const fs = require('fs'), path = require('path');
const MODS = NAMES.map(n => fs.existsSync(path.join(__dirname, n + '.js')) ? require('./' + n) : {});
module.exports = {
  schema: () => MODS.map(m => m.schema || '').join('\n'),
  migrate: add => MODS.forEach(m => m.migrate && m.migrate(add)),
  ensure: D => MODS.forEach(m => m.ensure && m.ensure(D)),
  seedDemo: (D, now) => MODS.forEach(m => m.seedDemo && m.seedDemo(D, now)),
  register: (r, deps) => MODS.forEach(m => m.routes && m.routes(r, deps)),
  bus: require('./bus')
};
