#!/usr/bin/env node
// Milestone P (physiology grounding) checks, saved to results/v3/<out>/ (default p_check); refuses to overwrite.
//   (a) rest equilibrium at 22 °C, noise off: all rates of the neutral rest state, and a 900 s R0/R1 run
//   (b) integrator check (dt = 1 vs 10 sub-steps), every scenario, R0/R1
//   (c) conflict check on headline_mc no-drink: R1 + centralized (true B), noise off, uncapped and skin-capped
//   (d) validation inputs: no-drink vs 50 %-replacement runs (below), analytic CO/VO2 slope and HRR prediction
//   (e) smoke runs R1–R4 on headline_mc and headline_mc_drink50 (ring, noise on, seed 1)
//   (f) R4 on headline_mc with noise off
// Wall-clock run time is stored per run as `wallClockMs` (non-deterministic; excluded from every comparison).
// Usage: node v3/tools/p_check.js [out] [--only diagnostics|runs]   Report: node v3/tools/p_report.js p_check
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {resolve, join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runScenario} from '../simulation/engine.js';
import {saveResult, summaryLine} from './run.js';
import {integratorCheck} from './integrator_check.js';
import {rates, derive, heatProduction, vo2TotalOf, strokeVolumeOf, budgetOf} from '../environment/dynamics.js';
import {REST_STATE, PARAMS as P, PROCESS_SIGMA, STATE_KEYS, zeroActions, inputsAt, VERSION} from '../core/contract.js';
import {hubBudgetSigma} from '../allocation/registry.js';
import {SENSOR_SIGMA} from '../core/contract.js';

const RESULTS_V3 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith('--') ? args[0] : 'p_check';
const i = args.indexOf('--only'), only = i >= 0 ? args[i + 1] : null;

function diagnostics() {
  // (a) Rest equilibrium: every rate of the neutral rest state (temperate 22 °C, flows at rest shares, actions 0).
  const r0 = rates(REST_STATE, zeroActions(), P.qRest, inputsAt(0, [], 'temperate')).rates;
  const NEUTRAL = {id: 'neutral_rest', waterDeficit0: 0, environment: 'temperate', schedule: [], tEnd: 900, tExerciseEnd: null, tExerciseStart: null};
  const restRuns = ['R0', 'R1'].map(controller => {
    const T = runScenario({scenario: NEUTRAL, controller, seed: 0, noise: false}).trajectory;
    return {controller, maxDeviation: Object.fromEntries(STATE_KEYS.map(k => [k, Math.max(...T[k].map(v => Math.abs(v - REST_STATE[k])))]))};
  });
  // Design numbers (analytic, from the model functions).
  const d = derive(REST_STATE, zeroActions(), P.qRest, 0);
  const E = 0.62, hrE = P.HRrest + E * (P.HRmax - P.HRrest);
  const coE = hrE * strokeVolumeOf(P.BV0, 0, E) / 1000;
  return {
    version: VERSION,
    restRates: r0, restRuns,
    integrator: integratorCheck(),
    design: {
      restingHeatW: heatProduction(0), previousRestingHeatW: 80, heatAtE062W: heatProduction(E), previousHeatAtE062W: 80 + 200 * E,
      kSkin: P.kSkin, restingBudget: d.budget, restingQother: d.qOther, restingSumFlows: P.qRest.m + P.qRest.s + P.qRest.k,
      restingMargin: d.budget - (P.qRest.m + P.qRest.s + P.qRest.k), restingMarginAllFourFixed: d.budget - P.QresidualNominal - 2.5,
      restingSigmaB: hubBudgetSigma({heartRate: 72, bvHat: 5, sigmaBV: SENSOR_SIGMA.hydration * P.BV0, cardiac: 0, E: 0}),
      restingShares: Object.fromEntries(Object.entries({muscle: P.qRest.m, skin: P.qRest.s, kidney: P.qRest.k, brain: P.Qbrain, coronary: P.coronaryFraction * d.cardiacOutput,
        splanchnic: P.Qsplanchnic0, residual: d.qResidual}).map(([k, v]) => [k, {flow: v, share: v / d.cardiacOutput}])),
      cardiacOutputRest: d.cardiacOutput,
      hrrPredictionE062: hrE, cardiacOutputE062c0: coE, budgetE062c0: budgetOf(coE, E),
      coPerVo2AnalyticE062: (coE - d.cardiacOutput) / (vo2TotalOf(E) - P.VO2rest),
      qmNeededE062: (P.VO2base + P.kEx * E) / (d.caO2 * P.Emax),
      vo2TotalE062: vo2TotalOf(E), vo2FractionOfMaxE062: vo2TotalOf(E) / P.VO2max,
      processSigma: {waterDeficit: PROCESS_SIGMA.waterDeficit, previousBloodVolume: 0.0005, bvEquivalent: P.plasmaFraction * PROCESS_SIGMA.waterDeficit},
    },
  };
}

const RUNS = [];
for (const scenario of ['headline_mc', 'headline_mc_drink50']) for (const controller of ['R1', 'R2', 'R3', 'R4'])
  RUNS.push({scenario, controller, seed: 1, noise: true, topology: 'ring'});
RUNS.push({scenario: 'headline_mc', controller: 'R4', seed: 1, noise: false, topology: 'ring'});
RUNS.push({scenario: 'headline_mc', controller: 'R1', seed: 1, noise: false, allocator: 'centralized'});
RUNS.push({scenario: 'headline_mc', controller: 'R1', seed: 1, noise: false, allocator: 'centralized', requestOverride: {s: P.qMin.s}});

if (only !== 'runs') {
  const dir = resolve(RESULTS_V3, out), file = join(dir, 'p_diagnostics.json');
  if (!dir.startsWith(RESULTS_V3)) throw new Error('Output must be under results/v3/');
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${file}`);
  mkdirSync(dir, {recursive: true});
  writeFileSync(file, JSON.stringify(diagnostics(), null, 1));
  console.log(`saved ${file}`);
}
if (only !== 'diagnostics') for (const opts of RUNS) {
  const t0 = Date.now(), res = runScenario(opts), wallClockMs = Date.now() - t0;
  console.log(`${summaryLine(res)} | ${(wallClockMs / 1000).toFixed(1)} s`);
  console.log(`  saved ${saveResult({...res, wallClockMs}, out)}`);
}
