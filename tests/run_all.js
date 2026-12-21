#!/usr/bin/env node
'use strict';
/* Runs every automated suite in turn (each starts its own server on a fresh sample database) and prints a summary.
   Usage: npm test   (or: node --no-warnings tests/run_all.js) */
const { spawnSync } = require('child_process'), path = require('path');
const SUITES = ['uat', 'regression_v3', 'regression_v4', 'regression_v5', 'regression_v6', 'regression_v7', 'regression_v7_3', 'regression_v7_4', 'regression_first_call', 'regression_fiche', 'regression_store', 'regression_billing', 'regression_scheme', 'regression_boards', 'regression_e2e', 'regression_production', 'regression_schemelink', 'regression_places', 'regression_simple', 'ui_v7_4'];
let failed = 0;
for (const s of SUITES) {
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(__dirname, s + '.js')], { encoding: 'utf8', env: process.env });
  const out = (r.stdout || '') + (r.stderr || ''), last = out.trim().split('\n').filter(l => /passed|skipped/.test(l)).pop() || 'no result';
  out.split('\n').filter(l => l.startsWith('✗')).forEach(l => console.log('  ' + l));
  console.log((r.status === 0 ? '✓ ' : '✗ ') + s.padEnd(18) + last.trim()); if (r.status !== 0) failed++;
}
console.log(failed ? '\n' + failed + ' suite(s) failed' : '\nAll suites passed');
process.exit(failed ? 1 : 0);
