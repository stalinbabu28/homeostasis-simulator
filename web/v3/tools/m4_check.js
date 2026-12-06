#!/usr/bin/env node
// M4 headline run matrix (exercise_heat_dehydration, seed 1), saved to results/v3/<out>/ (default m4_check).
//   R1, R2 × {independent, centralized_oracle, centralized_estimated, admm} × {ring, full} × noise {on, off}.
// R1 with independent / centralized_oracle does not use consensus, so it is topology-independent: run once per
// noise setting (no topology). R1 with a B̂-based allocator runs consensus for the hub only (M4 decision C).
// Refuses to overwrite existing files (saveResult). Print the table with: node v3/tools/m4_report.js
import {runScenario} from '../simulation/engine.js';
import {saveResult, summaryLine} from './run.js';

const out = process.argv[2] ?? 'm4_check';
const ALLOC = ['independent', 'centralized_oracle', 'centralized_estimated', 'admm'];
const jobs = [];
for (const controller of ['R1', 'R2']) for (const allocator of ALLOC) for (const noise of [true, false]) {
  const topoFree = controller === 'R1' && (allocator === 'independent' || allocator === 'centralized_oracle');
  for (const topology of topoFree ? [null] : ['ring', 'full'])
    jobs.push({scenario: 'exercise_heat_dehydration', controller, allocator, budgetMargin: 'none', seed: 1, noise, ...(topology ? {topology} : {})});
}
for (const opts of jobs) {
  const res = runScenario(opts);
  console.log(summaryLine(res));
  console.log(`  saved ${saveResult(res, out)}`);
}
