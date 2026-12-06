#!/usr/bin/env node
// M5 check runs, saved to results/v3/<out>/ (default m5_check); refuses to overwrite (saveResult).
// Noise on, seed 1, all three scenarios:
//   R2 and R3 (both ADMM on the hub's B̂) × topology ring/full × budgetMargin none/sigma   (24 runs)
//   R1 with the independent allocator (context rows)                                        (3 runs)
// Usage: node v3/tools/m5_check.js [out] [--only R1|R2|R3] [--scenario <name>]
// Print the tables with: node v3/tools/m5_report.js m5_check
// MPC solve times are wall-clock and depend on machine load (e.g. when batches run in parallel).
import {runScenario} from '../simulation/engine.js';
import {saveResult, summaryLine} from './run.js';
import {SCENARIO_NAMES} from '../core/contract.js';

const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith('--') ? args[0] : 'm5_check';
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const only = flag('--only'), onlyScenario = flag('--scenario');

export const M5_RUNS = [];
for (const scenario of SCENARIO_NAMES) {
  M5_RUNS.push({scenario, controller: 'R1', allocator: 'independent'});
  for (const controller of ['R2', 'R3']) for (const topology of ['ring', 'full']) for (const budgetMargin of ['none', 'sigma'])
    M5_RUNS.push({scenario, controller, allocator: 'admm', topology, budgetMargin});
}

for (const r of M5_RUNS) {
  if (only && r.controller !== only) continue;
  if (onlyScenario && r.scenario !== onlyScenario) continue;
  const res = runScenario({...r, seed: 1, noise: true});
  console.log(summaryLine(res));
  console.log(`  saved ${saveResult(res, out)}`);
}
