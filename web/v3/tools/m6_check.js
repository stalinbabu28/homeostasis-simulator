#!/usr/bin/env node
// M6 check runs, saved to results/v3/<out>/ (default m6_check); refuses to overwrite (saveResult).
// Headline exercise_heat_dehydration, seed 1, ADMM on the hub's B̂ with budgetMargin 'sigma' (decision 32 default):
//   noise on,  topology ring/full: R3, R4 guard-only, R4 guard+query           (6 runs)
//   noise off, topology ring/full: R4 guard-only, R4 guard+query (factivity)    (4 runs)
// Usage: node v3/tools/m6_check.js [out] [--only <label>]   labels: R3, R4-guard, R4-query
// Print the tables with: node v3/tools/m6_report.js m6_check
import {runScenario} from '../simulation/engine.js';
import {saveResult, summaryLine} from './run.js';

const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith('--') ? args[0] : 'm6_check';
const i = args.indexOf('--only'), only = i >= 0 ? args[i + 1] : null;
const VARIANTS = {R3: {controller: 'R3'}, 'R4-guard': {controller: 'R4', infoAction: false}, 'R4-query': {controller: 'R4', infoAction: true}};
const runs = [];
for (const noise of [true, false]) for (const topology of ['ring', 'full']) for (const [label, v] of Object.entries(VARIANTS)) {
  if (!noise && label === 'R3') continue;
  runs.push({label, opts: {scenario: 'exercise_heat_dehydration', seed: 1, noise, topology, budgetMargin: 'sigma', ...v}});
}
for (const r of runs) {
  if (only && r.label !== only) continue;
  const res = runScenario(r.opts);
  console.log(summaryLine(res));
  console.log(`  saved ${saveResult(res, out)}`);
}
