#!/usr/bin/env node
// M4 follow-up runs (decisions 19–20), saved to results/v3/<out>/ (default m4_followup); refuses to overwrite.
// Headline exercise_heat_dehydration, seed 1, R2, topology ring/full, noise on/off:
//   admm × {raw HR / margin none (= M4 behaviour), filtered HR / none, filtered HR / sigma},
//   plus centralized_estimated × filtered / sigma (estimation cost under the margin).
// Print the tables with: node v3/tools/m4_report.js m4_followup
import {runScenario} from '../simulation/engine.js';
import {saveResult, summaryLine} from './run.js';

const out = process.argv[2] ?? 'm4_followup';
const VARIANTS = [
  {allocator: 'admm', r2HeartRate: 'raw', budgetMargin: 'none'},
  {allocator: 'admm', r2HeartRate: 'filtered', budgetMargin: 'none'},
  {allocator: 'admm', r2HeartRate: 'filtered', budgetMargin: 'sigma'},
  {allocator: 'centralized_estimated', r2HeartRate: 'filtered', budgetMargin: 'sigma'},
];
for (const topology of ['ring', 'full']) for (const noise of [true, false]) for (const v of VARIANTS) {
  const res = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R2', seed: 1, noise, topology, ...v});
  console.log(summaryLine(res));
  console.log(`  saved ${saveResult(res, out)}`);
}
