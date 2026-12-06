// M6: confidence-based knowledge of muscleO2Safe, epistemic guard, information action (contract §10).
import test from 'node:test';
import assert from 'node:assert/strict';
import {knowledgeRecord, gO2Belief, Vo2Model, ciFuse, agedReply, EPISTEMIC} from '../v3/epistemic/knowledge.js';
import {permittedSkinBound, GUARD} from '../v3/epistemic/guard.js';
import {MpcNervous, INFO_ACTION} from '../v3/control/mpc_agents.js';
import {PARAMS as P, ENVIRONMENTS, CONSENSUS} from '../v3/core/contract.js';
import {runScenario, budgetCoverage} from '../v3/simulation/engine.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const SHORT = {id: 'short_headline', bloodVolume0: 4.6, environment: 'hot_35', schedule: [{type: 'exercise', start: 30, end: 150, magnitude: 0.7}], tEnd: 200, tExerciseEnd: 150, tExerciseStart: 30};

test('knowledge semantics: interval ≥ 0 ⇒ knows; straddles 0 ⇒ does not know whether; < 0 ⇒ knows-not', () => {
  const k = knowledgeRecord('nervous', {gHat: 10, sigma: 4});           // [2, 18]
  assert.deepEqual([k.knows, k.knowsNot, k.unknown], [true, false, false]); assert.deepEqual(k.interval, [2, 18]);
  const u = knowledgeRecord('nervous', {gHat: 5, sigma: 4});            // [−3, 13]
  assert.deepEqual([u.knows, u.knowsNot, u.unknown], [false, false, true]);
  const n = knowledgeRecord('nervous', {gHat: -10, sigma: 4});          // [−18, −2]
  assert.deepEqual([n.knows, n.knowsNot, n.unknown], [false, true, false]);
  assert.equal(knowledgeRecord('x', {gHat: 8, sigma: 4}).knows, true, 'lower end exactly 0 ⇒ knows (g ≥ 0)');
  assert.equal(knowledgeRecord('x', {gHat: -8, sigma: 4}).unknown, true, 'upper end exactly 0 is not < 0');
  const none = knowledgeRecord('x', null);
  assert.equal(none.unknown, true); assert.equal(none.hasEstimate, false); assert.deepEqual(none.interval, [-Infinity, Infinity]);
  assert.equal(EPISTEMIC.z, 2); assert.equal(k.prop, 'muscleO2Safe');
});

test('ĝ and σ̂_g by first-order propagation (hand-computed)', () => {
  // ĝ = 4·200·0.75 − 500 = 100;  σ̂ = 0.75·sqrt((200·0.05)² + (4·1)²) = 0.75·sqrt(116)
  const b = gO2Belief({Qm: 4, CaO2: 200, sigmaQm: 0.05, sigmaCaO2: 1, vo2: 500});
  close(b.gHat, 100, 1e-12); close(b.sigma, 0.75 * Math.sqrt(116), 1e-12);
  assert.equal(gO2Belief({Qm: null, CaO2: 200, sigmaQm: 1, sigmaCaO2: 1, vo2: 50}), null);
});

test('each agent\'s VO2 model V̂ is exact: it equals the plant VO2 state every second (noise off and on)', () => {
  for (const noise of [false, true]) {
    const T = runScenario({scenario: SHORT, controller: 'R2', seed: 2, noise, topology: 'ring'}).trajectory;
    const m = new Vo2Model();
    for (let i = 0; i < T.t.length; i++) close(m.step(T.E[i]), T.vo2Muscle[i], 1e-9, `t = ${T.t[i]}`);
  }
});

test('covariance intersection (scalar) picks the smaller σ, which is the CI optimum over ω ∈ [0, 1]', () => {
  const a = {gHat: 30, sigma: 12}, b = {gHat: 10, sigma: 5};
  assert.equal(ciFuse(a, b), b); assert.equal(ciFuse(b, a), b); assert.equal(ciFuse(null, a), a); assert.equal(ciFuse(a, null), a);
  // Brute force: σ²(ω) = 1/(ω/σa² + (1 − ω)/σb²) is minimized at an end point.
  let best = Infinity; for (let w = 0; w <= 1 + 1e-12; w += 1e-3) best = Math.min(best, 1 / (w / a.sigma ** 2 + (1 - w) / b.sigma ** 2));
  close(Math.sqrt(best), b.sigma, 1e-9);
  // Inverse-variance fusion would claim σ < min(σa, σb): overconfident when errors are correlated.
  assert.ok(1 / Math.sqrt(1 / a.sigma ** 2 + 1 / b.sigma ** 2) < b.sigma);
});

test('an info_reply ages as σ(t) = sqrt(σ² + (E_max·ĈaO2·κ_Qm·age)²) and is dropped after the TTL', () => {
  const r = {gHat: 20, sigma: 7, tSample: 100, caO2Hat: 184};
  close(agedReply(r, 100).sigma, 7, 1e-12);
  close(agedReply(r, 110).sigma, Math.hypot(7, P.Emax * 184 * CONSENSUS.kappa.Qm * 10), 1e-12);
  assert.ok(agedReply(r, 130) !== null); assert.equal(agedReply(r, 131), null); assert.equal(INFO_ACTION.ttl, 30);
});

test('guard: permitted skin bound is Q_skin_sat only under K(muscleO2Safe), else the baseline 0.4', () => {
  assert.equal(permittedSkinBound({knows: true}), P.QskinSat);
  assert.equal(permittedSkinBound({knows: false, knowsNot: true}), GUARD.baseline);
  assert.equal(permittedSkinBound({knows: false, unknown: true}), 0.4);
  assert.equal(permittedSkinBound(null), 0.4);
});

test('scripted: the guard blocks above-baseline skin flow without knowledge and permits it once knowledge holds', () => {
  const ctx = (estimates, time) => ({obs: {temperature: 38.5, heartRate: 90, qSkin: 0.4}, E: 0, estimates, inbox: [], time, dt: 1, environment: ENVIRONMENTS.hot_35});
  const guarded = new MpcNervous('nervous', {guard: true}), free = new MpcNervous('nervous', {});
  // No Q_m estimate: does not know whether ⇒ r_s ≤ 0.4 (the hot unguarded agent asks for more).
  guarded.decide(ctx({}, 0)); free.decide(ctx({}, 0));
  assert.equal(guarded.record.unknown, true);
  assert.ok(guarded.request.r <= 0.4 + 1e-9 && guarded.plan.r.every(r => r <= 0.4 + 1e-6), `blocked r_s ${guarded.request.r}`);
  assert.equal(guarded.lastDecision.guard.blocked, true);
  assert.ok(free.request.r > 0.4 + 0.05, `unguarded r_s ${free.request.r}`);
  // Fresh, confident estimate: ĝ = 4·184.49·0.75 − 50 ≫ 2σ̂ ⇒ knows ⇒ the bound is lifted at the next decision.
  for (let t = 1; t <= 5; t++) guarded.decide(ctx({Qm: 4.0, CaO2: 184.49, sigma: {Qm: 0.05, CaO2: 0.1}}, t));
  assert.equal(guarded.record.knows, true);
  assert.equal(guarded.lastDecision.guard.blocked, false);
  assert.ok(guarded.request.r > 0.4 + 0.05, `permitted r_s ${guarded.request.r}`);
});

test('information action: queries only while not knowing whether, at most one per 15 s; replies counted separately', () => {
  const r = runScenario({scenario: SHORT, controller: 'R4', seed: 1, topology: 'ring', noise: true});
  assert.equal(r.config.guard, true); assert.equal(r.config.infoAction, true); assert.equal(r.config.budgetMargin, 'sigma');
  const req = r.infoLog.filter(e => e.kind === 'info_request').map(e => e.t), rep = r.infoLog.filter(e => e.kind === 'info_reply');
  assert.ok(req.length > 0, 'the nervous agent queried');
  for (let i = 1; i < req.length; i++) assert.ok(req[i] - req[i - 1] >= INFO_ACTION.cooldown, `spacing ${req[i - 1]} → ${req[i]}`);
  const T = r.trajectory;
  for (const t of req) assert.equal(T.ep_nerv[T.t.indexOf(t)], 0, `query at ${t} only when not knowing whether`);
  // Zero bus delay: each request is answered at the next second.
  assert.equal(rep.length, req.length); rep.forEach((e, i) => assert.equal(e.t, req[i] + 1));
  assert.equal(r.metrics.messages.info_request, req.length); assert.equal(r.metrics.messages.info_reply, rep.length);
  assert.ok(r.metrics.messages.consensus > 0 && r.metrics.messages.mpc_plan > 0, 'other channels counted separately');
  // Guard-only: no info messages.
  const g = runScenario({scenario: SHORT, controller: 'R4', seed: 1, topology: 'ring', noise: true, infoAction: false});
  assert.equal(g.metrics.messages.info_request, 0); assert.equal(g.metrics.epistemic.info, null); assert.ok(g.metrics.epistemic.guard.activeSeconds > 0);
  assert.throws(() => runScenario({scenario: SHORT, controller: 'R3', guard: true}), /only to controller R4/);
});

test('factivity (noise off): K_i(muscleO2Safe) ⇒ g_O2 ≥ 0 at every tick of a full R2 headline run, every agent', () => {
  for (const topology of ['ring', 'full']) {
    const r = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R2', seed: 1, noise: false, topology});
    for (const [id, s] of Object.entries(r.metrics.epistemic.agents)) {
      assert.equal(s.ticks, 2701); assert.ok(s.knows > 0, `${id} knows sometimes`);
      assert.equal(s.factivityViolations, 0, `${topology} ${id}`);
    }
  }
});

test('factivity (noise off): shortened R4 runs, guard-only and guard+query', () => {
  for (const infoAction of [false, true]) {
    const r = runScenario({scenario: SHORT, controller: 'R4', seed: 1, noise: false, topology: 'ring', infoAction});
    for (const [id, s] of Object.entries(r.metrics.epistemic.agents)) assert.equal(s.factivityViolations, 0, `${infoAction} ${id}`);
  }
});

test('R4 runs are deterministic (excluding wall-clock solve times)', () => {
  const a = runScenario({scenario: SHORT, controller: 'R4', seed: 4, topology: 'full'}), b = runScenario({scenario: SHORT, controller: 'R4', seed: 4, topology: 'full'});
  assert.deepEqual(a.trajectory, b.trajectory); assert.deepEqual(a.infoLog, b.infoLog); assert.deepEqual(a.metrics.epistemic, b.metrics.epistemic);
});

test('budget coverage counts calls with B̂ − 2σ_B ≤ true B (hand-built log)', () => {
  const log = [{budgetHat: 3.0, sigmaB: 0.1, budgetTrue: 2.8}, {budgetHat: 3.0, sigmaB: 0.1, budgetTrue: 2.79}, {budgetHat: 3.0, sigmaB: 0.05, budgetTrue: 3.5},
    {budgetHat: null, sigmaB: null, budgetTrue: 3}];
  const c = budgetCoverage(log);
  assert.equal(c.calls, 3); assert.equal(c.covered, 2); close(c.fraction, 2 / 3, 1e-12);
});
