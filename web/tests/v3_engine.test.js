import test from 'node:test';
import assert from 'node:assert/strict';
import {SimulationV3, runScenario} from '../v3/simulation/engine.js';
import {REST_STATE, STATE_KEYS, SCENARIO_NAMES, FLOWS} from '../v3/core/contract.js';
import {integratorCheck, SUBSTEP_TOLERANCE} from '../v3/tools/integrator_check.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const NEUTRAL_REST = {id: 'neutral_rest', bloodVolume0: 5.0, environment: 'temperate', schedule: [], tEnd: 900, tExerciseEnd: null, tExerciseStart: null};

test('same seed gives an identical trajectory; a different seed differs (noise on)', () => {
  const a = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 3});
  const b = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 3});
  const c = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 4});
  assert.deepEqual(a.trajectory, b.trajectory); assert.deepEqual(a.metrics, b.metrics);
  assert.notDeepEqual(a.trajectory.temperature, c.trajectory.temperature);
  assert.equal(a.trajectory.t.length, 2701); assert.equal(a.trajectory.t.at(-1), 2700);
});

test('noise off makes the seed irrelevant', () => {
  const a = runScenario({scenario: 'exercise_only', controller: 'R1', seed: 1, noise: false});
  const b = runScenario({scenario: 'exercise_only', controller: 'R1', seed: 2, noise: false});
  assert.deepEqual(a.trajectory, b.trajectory);
});

test('neutral rest, noise off: R0 and R1 stay exactly at rest (all derivatives zero)', () => {
  for (const controller of ['R0', 'R1']) {
    const r = runScenario({scenario: NEUTRAL_REST, controller, seed: 0, noise: false});
    for (const k of STATE_KEYS) for (const v of r.trajectory[k]) close(v, REST_STATE[k], 1e-12, `${controller} ${k}`);
    assert.equal(r.metrics.fallbackSeconds, 0); assert.equal(r.metrics.controlEffort, 0);
  }
});

test('water balance in a closed-loop run (P, noise off): ΔW = sweat + urine − drink + loss; ΔBV = −0.10·ΔW', () => {
  for (const scenario of SCENARIO_NAMES) {
    const r = runScenario({scenario, controller: 'R1', seed: 0, noise: false}), a = r.accounting, T = r.trajectory;
    close(T.waterDeficit.at(-1) - T.waterDeficit[0], a.sweatL + a.urineL - a.drinkL + a.lossL, 1e-12, scenario);
    close(T.bloodVolume.at(-1) - T.bloodVolume[0], -0.1 * (T.waterDeficit.at(-1) - T.waterDeficit[0]), 1e-12, `${scenario} BV`);
  }
});

test('Σ physical flows never exceed B; centralized Σ Q_cmd ≤ B at every allocation instant', () => {
  for (const scenario of SCENARIO_NAMES) for (const controller of ['R0', 'R1']) {
    const T = runScenario({scenario, controller, seed: 9}).trajectory;
    T.t.forEach((_, i) => assert.ok(T.qMusclePhys[i] + T.qSkinPhys[i] + T.qKidneyPhys[i] <= Math.max(0, T.budget[i]) + 1e-12, `${scenario} ${controller} t=${T.t[i]}`));
  }
  const sim = new SimulationV3({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 9, allocator: 'centralized'});
  const T = sim.run().trajectory;
  T.t.forEach((t, i) => { if (t % 5 === 0) assert.ok(T.sumQcmd[i] <= T.budget[i] + 1e-9 || T.budget[i] < 0.7, `t=${t}`); });
});

test('Euler dt = 1 s vs 10 sub-steps agree within the stated tolerances on every scenario', t => {
  const rep = integratorCheck();
  for (const r of rep.rows) t.diagnostic(`${r.scenario} ${r.controller}: worst ${r.worstVariable} ${r.maxDev[r.worstVariable].toExponential(3)} (tol ${SUBSTEP_TOLERANCE[r.worstVariable]})`);
  for (const r of rep.rows) for (const k of STATE_KEYS) assert.ok(r.maxDev[k] <= SUBSTEP_TOLERANCE[k], `${r.scenario} ${r.controller} ${k}: ${r.maxDev[k]} > ${SUBSTEP_TOLERANCE[k]}`);
});

// Independent closed-form expectations for the passive (R0) runs, from contract §2.5–§2.7 parameters only.
// R0: sweat 0, c 0, flows at the resting shares (no fallback, asserted), urine = drink0 so W stays at W0 (asserted).
// T is then a linear Euler recursion T_{n+1} = T_n + (H(E) − k_skin·0.4·(T_n − A))/C, i.e.
//   T_n = T_eq + (T_0 − T_eq)·β^n,  T_eq = A + H(E)/(0.4·k_skin),  β = 1 − 0.4·k_skin/C.
const R0_MREST = 0.25 * 20900 / 60;                                                 // W
const r0Heat = E => R0_MREST + 0.8 * ((0.25 + 2.75 * E) * 20900 / 60 - R0_MREST);   // W (§2.6)
const R0_KSKIN = R0_MREST / (0.4 * 15), R0_BETA = 1 - 0.4 * R0_KSKIN / 245000;
const r0T = (T0, A, E, n) => { const Teq = A + r0Heat(E) / (0.4 * R0_KSKIN); return Teq + (T0 - Teq) * R0_BETA ** n; };
// Tolerance for these closed forms: 1e-8 (float round-off over ≤ 2700 recursion steps; measured ≈ 1e-11).
const R0_TOL = 1e-8;

test('sanity ranges from the contract (§2.3, §2.9; P values; independent closed forms)', () => {
  const ex = runScenario({scenario: 'exercise_only', controller: 'R0', seed: 0, noise: false}), X = ex.trajectory;
  close(X.cardiacOutput[0], 5.04, 1e-12, 'rest CO');
  assert.equal(ex.metrics.fallbackSeconds, 0, 'precondition: no fallback (Q_s^phys = 0.4)');
  assert.ok(X.waterDeficit.every(w => w === 0), 'precondition: W stays 0');
  // R0 peak HR (exercise_only, 22 °C, E = 0.7 on [300, 2100), N = 1800 steps). With D = T_eq − 37 and
  // HR_target,n = b − 8D·β^n (b = 72 + 0.7·120.6 + 8D), the exact lag (α = e^(−1/60)) from HR = 72 gives
  //   HR_N = b + (72 − b)α^N − 8D(1 − α)(β^N − α^N)/(β − α).  Peak at t = 2100 (HR falls once E = 0).
  const N = 1800, D = 22 + r0Heat(0.7) / (0.4 * R0_KSKIN) - 37, al = Math.exp(-1 / 60), b = 72 + 0.7 * 120.6 + 8 * D;
  const hrPeak = b + (72 - b) * al ** N - 8 * D * (1 - al) * (R0_BETA ** N - al ** N) / (R0_BETA - al);
  close(hrPeak, 186.27, 0.005, 'hand value'); assert.ok(hrPeak < 192.6, 'below HRmax: the clamp does not bind');
  close(ex.metrics.peakHeartRate, hrPeak, R0_TOL, 'R0 peak HR'); close(X.heartRate[2100], hrPeak, R0_TOL, 'peak at t = 2100');
  close(X.temperature[2100], r0T(37, 22, 0.7, N), R0_TOL, 'T at end of exercise');
  // Peak CO = HR_N·SV/1000 with SV = 70·(BV/5)²·1.35 (W = 0, c = 0, E_eff = 0.7(1 − e^(−N/35)) ≥ 0.45).
  close(ex.metrics.peakCardiacOutput, hrPeak * 70 * 1.35 / 1000, R0_TOL, 'R0 peak CO'); close(hrPeak * 70 * 1.35 / 1000, 17.602, 0.0005, 'hand value');
  const hd = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R0', seed: 0, noise: false});
  close(hd.trajectory.budget[0], 3.017, 0.0005, 'headline B(0) (W0 = 4 L, HR(0) = 89.14)');
  assert.equal(hd.metrics.fallbackSeconds, 0, 'precondition: no fallback'); assert.ok(hd.trajectory.waterDeficit.every(w => w === 4), 'precondition: W stays 4');
  // Passive peak T on the old headline (35 °C): rest 300 s → E = 0.7 for 1800 s → rest 600 s. T still rises in recovery
  // (resting T_eq = 50 °C), so the peak is at T_end = 2700 s, below the 42 °C clamp. It exceeds S2 (39 °C): the M1
  // 1–2 °C design target no longer applies (§2.9).
  const Tpeak = r0T(r0T(r0T(37, 35, 0, 300), 35, 0.7, 1800), 35, 0, 600);
  close(Tpeak, 41.610, 0.0005, 'hand value'); assert.ok(Tpeak < 42, 'below the T clamp');
  close(hd.metrics.peakTemperature, Tpeak, R0_TOL, 'headline passive peak T'); close(hd.trajectory.temperature[2700], Tpeak, R0_TOL, 'peak at T_end');
  const r1 = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 0, noise: false});
  assert.ok(r1.metrics.peakTemperature < hd.metrics.peakTemperature, 'rule control lowers peak T vs passive');
  for (const m of [ex, hd, r1]) for (const i of FLOWS) assert.ok(m.trajectory[`Qcmd_${i}`].every(Number.isFinite));
});

test('§13.1 acceptance: headline budget conflict ≥ 180 s and skin cap raises peak T ≥ 0.1 °C (centralized, noise off)', () => {
  const base = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 0, noise: false, allocator: 'centralized'});
  const capped = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 0, noise: false, allocator: 'centralized', requestOverride: {s: 0.1}});
  assert.ok(base.metrics.conflictSecondsExercise >= 180, `conflict ${base.metrics.conflictSecondsExercise} s`);
  assert.ok(capped.metrics.peakTemperature - base.metrics.peakTemperature >= 0.1, `ΔpeakT ${capped.metrics.peakTemperature - base.metrics.peakTemperature}`);
});

test('§13.1 acceptance on headline_mc (P, check c): conflict ≥ 10 % of the exercise window and skin cap raises peak T ≥ 0.1 °C', () => {
  const base = runScenario({scenario: 'headline_mc', controller: 'R1', seed: 0, noise: false, allocator: 'centralized'});
  const capped = runScenario({scenario: 'headline_mc', controller: 'R1', seed: 0, noise: false, allocator: 'centralized', requestOverride: {s: 0.1}});
  assert.ok(base.metrics.conflictSecondsExercise >= 360, `conflict ${base.metrics.conflictSecondsExercise} s`);
  assert.ok(capped.metrics.peakTemperature - base.metrics.peakTemperature >= 0.1, `ΔpeakT ${capped.metrics.peakTemperature - base.metrics.peakTemperature}`);
});

test('STL metrics: S4 not applicable without exercise; trace covers t = 0…T_end', () => {
  const r = runScenario({scenario: 'heat_only', controller: 'R0', seed: 0, noise: false});
  assert.equal(r.metrics.stl.S4.status, 'not_applicable');
  for (const k of ['S1', 'S2', 'S3', 'S5']) assert.notEqual(r.metrics.stl[k].status, 'unknown');
  const h = runScenario({scenario: 'exercise_only', controller: 'R0', seed: 0, noise: false});
  assert.notEqual(h.metrics.stl.S4.status, 'unknown');
});

test('R1 has no S1 violation in the post-exercise window [2100, 2200] s (exercise_only, noise off)', () => {
  const T = runScenario({scenario: 'exercise_only', controller: 'R1', seed: 0, noise: false}).trajectory;
  const bad = T.t.filter((t, i) => t >= 2100 && t <= 2200 && T.gO2[i] < 0);
  assert.deepEqual(bad, [], `g_O2 < 0 at t = ${bad.join(', ')}`);
});

test('R1 has no S1 violation at exercise onset (t in [300, 400] s, exercise_only, noise off)', () => {
  const T = runScenario({scenario: 'exercise_only', controller: 'R1', seed: 0, noise: false}).trajectory;
  const bad = T.t.filter((t, i) => t >= 300 && t <= 400 && T.gO2[i] < 0);
  assert.deepEqual(bad, [], `g_O2 < 0 at t = ${bad.join(', ')}`);
});
