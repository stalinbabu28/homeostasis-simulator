#!/usr/bin/env node
// Integrator check: the dt = 1 s step map (Euler; exact for lag states) vs the same run with 10 environment sub-steps per second (h = 0.1 s).
// Noise off; decisions, allocation and commands are unchanged (integer seconds). Reports max |deviation| per state.
// Usage: node v3/tools/integrator_check.js [--out <dir under results/v3>]
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runScenario} from '../simulation/engine.js';
import {SCENARIO_NAMES, STATE_KEYS} from '../core/contract.js';

// Stated tolerances (absolute, per state, over the whole trajectory) — chosen a priori from sensor σ scale (§4).
export const SUBSTEP_TOLERANCE = Object.freeze({
  paO2: 0.5, co2: 0.25, heartRate: 0.5, glucose: 1.0, insulinEffect: 0.01, temperature: 0.025, lactate: 0.05,
  hemoglobin: 0.05, waterDeficit: 0.025, // P: W tolerance = BV tolerance 0.0025 L / 0.10
  qMuscle: 0.025, qSkin: 0.015, qKidney: 0.015,
  vo2Muscle: 1.0, // mL O2/min; added with the VO2 state (M2 v2), 0.2 % of the E = 0.7 onset step
});

export function integratorCheck({controllers = ['R0', 'R1'], scenarios = SCENARIO_NAMES, substeps = 10} = {}) {
  const rows = [];
  for (const scenario of scenarios) for (const controller of controllers) {
    const a = runScenario({scenario, controller, seed: 0, noise: false}).trajectory;
    const b = runScenario({scenario, controller, seed: 0, noise: false, substeps}).trajectory;
    const maxDev = {}, ratio = {};
    for (const k of STATE_KEYS) {
      maxDev[k] = Math.max(...a[k].map((v, i) => Math.abs(v - b[k][i])));
      ratio[k] = maxDev[k] / SUBSTEP_TOLERANCE[k];
    }
    const worst = Object.entries(ratio).sort((x, y) => y[1] - x[1])[0];
    rows.push({scenario, controller, substeps, maxDev, worstVariable: worst[0], worstRatio: worst[1], pass: worst[1] <= 1});
  }
  return {tolerance: SUBSTEP_TOLERANCE, rows};
}

if (process.argv[1]?.endsWith('integrator_check.js')) {
  const rep = integratorCheck();
  for (const r of rep.rows) console.log(`${r.scenario.padEnd(26)} ${r.controller} ${r.pass ? 'PASS' : 'FAIL'} worst=${r.worstVariable} dev=${r.maxDev[r.worstVariable].toExponential(3)} (${(100 * r.worstRatio).toFixed(1)}% of tol)  T=${r.maxDev.temperature.toExponential(2)} W=${r.maxDev.waterDeficit.toExponential(2)} HR=${r.maxDev.heartRate.toExponential(2)} Qm=${r.maxDev.qMuscle.toExponential(2)}`);
  const i = process.argv.indexOf('--out');
  if (i > 0) {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3'), dir = resolve(root, process.argv[i + 1]);
    if (!dir.startsWith(root)) throw new Error('Output must be under results/v3/');
    const file = join(dir, 'integrator_check.json');
    if (existsSync(file)) { console.error(`Refusing to overwrite ${file}`); process.exit(1); }
    mkdirSync(dir, {recursive: true}); writeFileSync(file, JSON.stringify(rep, null, 1)); console.log(`saved ${file}`);
  }
}
