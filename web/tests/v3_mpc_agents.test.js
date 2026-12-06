// M5 Part B: R3 local MPC agents (contract §8) — hand-computed answers, model accuracy, engine determinism.
import test from 'node:test';
import assert from 'node:assert/strict';
import {MpcCardiovascular, MpcNervous, MpcRenal, MPC_PARAMS, localModel, priorityWeight, planValue} from '../v3/control/mpc_agents.js';
import {NOMINAL_CAO2} from '../v3/agents/rules.js';
import {eulerStep} from '../v3/environment/dynamics.js';
import {PARAMS as P, ENVIRONMENTS, REST_STATE, SENSOR_SIGMA, SPECS} from '../v3/core/contract.js';
import {runScenario} from '../v3/simulation/engine.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const inputs = (E, env) => ({exercise: E, oxygen_fault: 0, fluid_loss: 0, glucose_drain: 0, hemoglobin_loss: 0, meal: 0, drink: 0, environment: {...ENVIRONMENTS[env]}});

// Prediction error of the composed local model vs 5 steps of the nonlinear map, for a perturbation ε·(dx, du).
function localModelError({state, actions, Qcmd, inp}, eps) {
  const m = localModel({state, actions, Qcmd, inp, local: ['temperature', 'qSkin'], decisions: ['sweat', 'Qcmd_s'], H: 1, delta: 5});
  const du = [0.0005 * eps, 0.02 * eps], dx = [0.01 * eps, 0.01 * eps];
  let s = {...state, temperature: state.temperature + dx[0], qSkin: state.qSkin + dx[1]};
  const a = {...actions, sweat: actions.sweat + du[0]}, q = {...Qcmd, s: Qcmd.s + du[1]};
  for (let j = 0; j < 5; j++) s = eulerStep(s, a, q, inp, 1, {clip: false, fallback: false}).next;
  const x = [state.temperature + dx[0], state.qSkin + dx[1]], u = [a.sweat, q.s];
  const pred = [0, 1].map(i => m.A[i][0] * x[0] + m.A[i][1] * x[1] + m.B[i][0] * u[0] + m.B[i][1] * u[1] + m.c[0][i]);
  return {m, T: Math.abs(pred[0] - s.temperature), Qs: Math.abs(pred[1] - s.qSkin)};
}

test('local Δ-step model (nervous): exact lag row; O(ε²) error at an equilibrium; small error off equilibrium', () => {
  // Neutral rest (temperate, Q_s = 0.4, sweat 0) is an equilibrium (contract §2.9): first-order exact ⇒ error = O(ε²).
  const rest = {state: {...REST_STATE}, actions: {sweat: 0, autonomicDrive: 0}, Qcmd: {...P.qRest}, inp: inputs(0, 'temperate')};
  const r1 = localModelError(rest, 1), r01 = localModelError(rest, 0.1);
  close(r1.m.A[1][1], Math.exp(-0.5), 1e-9, 'exact lag factor e^(−Δ/τ_Q)');
  assert.ok(r1.Qs < 1e-9 && r01.Qs < 1e-9, 'Q_s row is linear and exact');
  assert.ok(r01.T < r1.T / 50 && r1.T < 1e-5, `quadratic decay at equilibrium: ${r01.T} vs ${r1.T}`);
  // Hot exercising state (not an equilibrium): the 1 s linearization is composed at a fixed point while T drifts, so
  // the error has an ε-independent part; it stays below 1e-5 °C over 5 s here.
  const hot = {state: {...REST_STATE, temperature: 37.6, qSkin: 0.9}, actions: {sweat: 0.01, autonomicDrive: 0.4}, Qcmd: {m: 1, s: 1.0, k: 1.1}, inp: inputs(0.7, 'hot_35')};
  for (const eps of [0, 1]) { const h = localModelError(hot, eps); assert.ok(h.T < 1e-5, `T error ${h.T} (ε = ${eps})`); assert.ok(h.Qs < 1e-9); }
});

test('planValue shifts a received plan by the elapsed steps and holds the last value', () => {
  const plan = {t0: 100, r: [1, 2, 3]};
  assert.equal(planValue(plan, 'r', 0, 100, 5), 1); assert.equal(planValue(plan, 'r', 0, 105, 5), 2);
  assert.equal(planValue(plan, 'r', 4, 105, 5), 3); assert.equal(planValue(null, 'r', 0, 0, 5), null);
});

test('cardiac support decreases at most δc = 1 − e^(−Δ/τ_Q) per step: from c = 1 with no need, c → e^(−0.5)', () => {
  close(MPC_PARAMS.cardiacDropPerStep, 1 - Math.exp(-0.5), 1e-15);
  const a = new MpcCardiovascular({});
  a.action.cardiac = 1; a.request = {r: 1.0, w: 1};
  // No BV estimate → no S5 row; rest: nothing needs c, so effort drives it down as far as the hard limit allows.
  a.decide({obs: {heartRate: 72, qMuscle: 1.0}, E: 0, estimates: {CaO2: NOMINAL_CAO2}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.temperate});
  close(a.action.cardiac, Math.exp(-0.5), 1e-4, 'c after one decision');
  const plan = a.plan.cardiac;
  for (let k = 1; k < plan.length; k++) assert.ok(plan[k] - plan[k - 1] >= -MPC_PARAMS.cardiacDropPerStep - 1e-5, `planned drop at ${k}`);
});

// P: rebuilt at new-model numbers (E = 0.3, VO2 = 50 + 2337.5·0.3 = 751.25 mL/min, Q̂_m = 5.0) so that the 20 L/min
// bound is inactive (r_0 ≈ 8.16 L/min). The old E = 0.7 case now hits the bound; see the next test.
test('cardiovascular: the S1 margin target binds at k = 1 → hand-computed r_m, zero S1 slack', () => {
  const a = new MpcCardiovascular({});
  a.vo2Model = P.VO2base + P.kEx * 0.3; a.lastE = 0.3; a.request = {r: 5.0, w: 1};
  a.decide({obs: {heartRate: 110, qMuscle: 5.0}, E: 0.3, estimates: {CaO2: NOMINAL_CAO2}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.temperate});
  const vo2 = 751.25, k = P.Emax * NOMINAL_CAO2, mref = Math.max(0.15 * vo2, 2 * k * SENSOR_SIGMA.qMuscle);
  // g_1 = k·(e^(−0.5)·5.0 + (1 − e^(−0.5))·r_0) − VO2 = m_ref  ⇒  r_0 = ((VO2 + m_ref)/k − e^(−0.5)·5.0)/(1 − e^(−0.5))
  const r0 = ((vo2 + mref) / k - Math.exp(-0.5) * 5.0) / (1 - Math.exp(-0.5));
  assert.ok(r0 < P.qMax.m - 1, `hand r_0 ${r0} well inside the bound`);
  close(a.request.r, r0, 2e-3, 'r_m');
  const d = a.lastDecision;
  assert.equal(d.status, 'solved'); assert.ok(d.activity.S1.slack < 1e-6, 'no S1 slack'); assert.ok(d.activity.S1.minMargin >= mref - 1e-3);
  // Steady part of the plan: r = (VO2 + m_ref)/k.
  close(a.plan.r.at(-1), (vo2 + mref) / k, 2e-3, 'steady request');
});

test('cardiovascular (P): the muscle request respects q_max,m = 20 L/min when the S1 target asks for more', () => {
  const a = new MpcCardiovascular({});
  a.vo2Model = P.VO2base + P.kEx * 0.7; a.lastE = 0.7; a.request = {r: 4.0, w: 1};
  a.decide({obs: {heartRate: 110, qMuscle: 4.0}, E: 0.7, estimates: {CaO2: NOMINAL_CAO2}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.temperate});
  const vo2 = 50 + 2337.5 * 0.7, k = P.Emax * NOMINAL_CAO2;
  assert.ok(((vo2 + 0.15 * vo2) / k - Math.exp(-0.5) * 4.0) / (1 - Math.exp(-0.5)) > 20, 'unconstrained hand r_0 exceeds the bound');
  assert.equal(P.qMax.m, 20); assert.equal(a.lastDecision.status, 'solved');
  close(a.request.r, 20, 1e-6, 'r_m at the bound');
  assert.ok(a.plan.r.every(r => r <= 20 + 1e-6), 'whole plan within the bound');
});

test('m_ref,S1 = max(0.15·VO2, 2σ_g): at rest the sensor-noise term dominates', () => {
  const a = new MpcCardiovascular({});
  a.decide({obs: {heartRate: 72, qMuscle: 1.0}, E: 0, estimates: {CaO2: NOMINAL_CAO2}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.temperate});
  const sigmaG = P.Emax * NOMINAL_CAO2 * SENSOR_SIGMA.qMuscle;
  assert.ok(2 * sigmaG > 0.15 * 50);
  // Steady request at rest: g = 2σ_g ⇒ r = (50 + 2σ_g)/(E_max·CaO2).
  close(a.plan.r.at(-1), (50 + 2 * sigmaG) / (P.Emax * NOMINAL_CAO2), 2e-3);
});

test('renal weight uses the current-state margin (k = 0): Q̂_k = 0.65 → u = 1 − 0.05/0.3, w = 1 + 9u/(1+u)', () => {
  const a = new MpcRenal('renal', {});
  a.decide({obs: {hydration: 1, qKidney: 0.65}, E: 0, estimates: {BV: 5.0}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.temperate});
  const u = 1 - 0.05 / 0.3;
  close(a.request.w, priorityWeight(u), 1e-6, 'w_k'); close(a.lastDecision.urgency, u, 1e-9);
  assert.ok(a.lastDecision.activity.S3.slack < 1e-6, 'plan itself satisfies S3');
});

test('nervous: skin request capped at Q_skin_sat; hot state raises sweat and weight', () => {
  const a = new MpcNervous('nervous', {});
  a.decide({obs: {temperature: 38.5, heartRate: 90, qSkin: 1.0}, E: 0.7, estimates: {}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.hot_35});
  assert.ok(a.request.r <= P.QskinSat + 1e-9 && a.plan.r.every(r => r <= P.QskinSat + 1e-6), 'r_s ≤ Q_skin_sat');
  assert.ok(a.action.sweat > 0.5 * P.sweatMax, 'sweats when hot');
  // k = 0 margin 39 − 38.5 = 0.5 °C of m_ref 2 °C → u ≥ 0.75
  assert.ok(a.request.w >= priorityWeight(0.75) - 1e-9);
  close(a.action.autonomicDrive, 0, 0, 'P (D1): n is an inert slot, always 0');
  assert.ok(a.lastDecision.activity.S4 !== undefined && a.lastDecision.activity.S2.slack < 1e-6);
  assert.equal(SPECS.Tmax, 39);
});

const SHORT = {id: 'short_headline', bloodVolume0: 4.6, environment: 'hot_35', schedule: [{type: 'exercise', start: 20, end: 60, magnitude: 0.7}], tEnd: 80, tExerciseEnd: 60, tExerciseStart: 20};

test('R3 runs are deterministic (excluding wall-clock solve time) and count 6 mpc_plan messages per decision', () => {
  const a = runScenario({scenario: SHORT, controller: 'R3', budgetMargin: 'none', seed: 3, topology: 'ring'});
  const b = runScenario({scenario: SHORT, controller: 'R3', budgetMargin: 'none', seed: 3, topology: 'ring'});
  assert.deepEqual(a.trajectory, b.trajectory);
  assert.deepEqual(a.mpcLog.map(({solveMs, ...e}) => e), b.mpcLog.map(({solveMs, ...e}) => e));
  const decisions = 80 / 5 + 1;
  assert.equal(a.metrics.messages.mpc_plan, 6 * decisions);
  assert.equal(a.config.allocator, 'admm');
  for (const ag of ['cardiovascular', 'nervous', 'renal']) assert.equal(a.metrics.mpc[ag].decisions, decisions);
  // Actions are held between decision instants.
  const T = a.trajectory;
  for (let i = 1; i < T.t.length; i++) if (T.t[i] % 5 !== 0) { assert.equal(T.a_cardiac[i], T.a_cardiac[i - 1]); assert.equal(T.r_k[i], T.r_k[i - 1]); }
});

test('R3 honours budgetMargin: with sigma the hub S5 row uses B̂ − 2σ_B (predicted margin shifts by 2σ_B)', () => {
  const run = margin => {
    const a = new MpcCardiovascular({budgetMargin: margin});
    a.decide({obs: {heartRate: 72, qMuscle: 1.0}, E: 0, estimates: {CaO2: NOMINAL_CAO2, BV: 4.6, sigma: {BV: 0.03}, sumR: 3.0, ownR: 1.0}, inbox: [], time: 0, dt: 1, environment: ENVIRONMENTS.hot_35});
    return a.lastDecision;
  };
  const none = run('none'), sigma = run('sigma');
  assert.ok(sigma.sigmaB > 0);
  assert.ok(sigma.activity.S5 && none.activity.S5);
  // Headline-like rest state: B̂(c = 0) = 72·SV(4.6, 0)/1000 − 2 ≈ 2.27 < Σr̂ (others 2.0 + r_m), so c rises; with the
  // margin, c must rise further.
  assert.ok(sigma.plan[0][0] > none.plan[0][0] + 1e-3, `c sigma ${sigma.plan[0][0]} > c none ${none.plan[0][0]}`);
});
