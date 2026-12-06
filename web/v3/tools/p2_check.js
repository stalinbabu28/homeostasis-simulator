#!/usr/bin/env node
// Milestone P2 (respiratory grounding) checks, saved to results/v3/<out>/ (default p2_check); refuses to overwrite.
//   (a) rest equilibrium at 22 °C, noise off (all rates, and a 900 s R0/R1 run)
//   (b) integrator check (dt = 1 vs 10 sub-steps), every scenario, R0/R1
//   (e) R1–R4 on headline_mc (ring, noise on, seed 1): S1–S5, MPC status, respiratory validation (p2_report.js)
// Wall-clock run time is stored per run as `wallClockMs` (non-deterministic).
// Usage: node v3/tools/p2_check.js [out] [--only diagnostics|runs]   Report: node v3/tools/p2_report.js p2_check
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {resolve, join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runScenario} from '../simulation/engine.js';
import {saveResult, summaryLine} from './run.js';
import {integratorCheck} from './integrator_check.js';
import {rates, paco2Equilibrium, pao2Equilibrium, vco2Of, respiratoryRateOf} from '../environment/dynamics.js';
import {REST_STATE, PARAMS as P, STATE_KEYS, zeroActions, inputsAt, VERSION} from '../core/contract.js';

const RESULTS_V3 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith('--') ? args[0] : 'p2_check';
const i = args.indexOf('--only'), only = i >= 0 ? args[i + 1] : null;

function diagnostics() {
  const NEUTRAL = {id: 'neutral_rest', waterDeficit0: 0, environment: 'temperate', schedule: [], tEnd: 900, tExerciseEnd: null, tExerciseStart: null};
  const restRuns = ['R0', 'R1'].map(controller => {
    const T = runScenario({scenario: NEUTRAL, controller, seed: 0, noise: false}).trajectory;
    return {controller, maxDeviation: Object.fromEntries(STATE_KEYS.map(k => [k, Math.max(...T[k].map(v => Math.abs(v - REST_STATE[k])))]))};
  });
  const E = 0.62, vco2 = vco2Of(E), vaNeeded = P.alveolarK * vco2 / 40;
  return {
    version: VERSION, restRates: rates(REST_STATE, zeroActions(), P.qRest, inputsAt(0, [], 'temperate')).rates, restRuns, integrator: integratorCheck(),
    design: {restPaCO2: paco2Equilibrium(0, 0), restPaO2: pao2Equilibrium(0, 40), restRR: respiratoryRateOf(0, 0), VArest: P.VArest, AaGrest: P.AaGrest,
      vco2E062: vco2, vaNeededE062: vaNeeded, vNeededE062: (vaNeeded - P.VArest) / (P.VAmax - P.VArest), veVco2At40E062: 1000 * P.alveolarK / (40 * (1 - P.VDVTex)),
      lowOxygenPaO2: pao2Equilibrium(0, 40, 0.82, 0), lowOxygenPaO2v21: 95 - 25 * 0.18 / 0.35},
  };
}

if (only !== 'runs') {
  const dir = resolve(RESULTS_V3, out), file = join(dir, 'p2_diagnostics.json');
  if (!dir.startsWith(RESULTS_V3)) throw new Error('Output must be under results/v3/');
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${file}`);
  mkdirSync(dir, {recursive: true});
  writeFileSync(file, JSON.stringify(diagnostics(), null, 1));
  console.log(`saved ${file}`);
}
if (only !== 'diagnostics') for (const controller of ['R1', 'R2', 'R3', 'R4']) {
  const t0 = Date.now(), res = runScenario({scenario: 'headline_mc', controller, seed: 1, noise: true, topology: 'ring'}), wallClockMs = Date.now() - t0;
  console.log(`${summaryLine(res)} | ${(wallClockMs / 1000).toFixed(1)} s`);
  console.log(`  saved ${saveResult({...res, wallClockMs}, out)}`);
}
