import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraph, metropolisWeights, spectralGap} from '../v3/estimation/graphs.js';
import {mixStep, informedMix, ConsensusEstimator, SEED_SIGMA} from '../v3/estimation/consensus.js';
import {budgetSupport} from '../v3/agents/rules.js';
import {runScenario} from '../v3/simulation/engine.js';
import {PARAMS as P, SCENARIOS, AGENT_IDS} from '../v3/core/contract.js';
import {caO2Of, strokeVolumeOf} from '../v3/environment/dynamics.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const X0 = [3, -1, 7, 0.5, 10];          // arbitrary initial values; average 3.9
const avg = x => x.reduce((s, v) => s + v, 0) / x.length;
const iterate = (W, x, k) => { for (let i = 0; i < k; i++) x = mixStep(W, x); return x; };

test('pure consensus x ← Wx converges to the exact average of the initial values on each connected graph', () => {
  for (const t of ['full', 'ring', 'path']) {
    const W = metropolisWeights(createGraph(t)), x = iterate(W, X0, 400);
    for (const v of x) close(v, 3.9, 1e-12, t);
    close(avg(iterate(W, X0, 3)), 3.9, 1e-12, `${t} average preserved`);
  }
  for (const v of iterate(metropolisWeights(createGraph('full')), X0, 1)) close(v, 3.9, 1e-14, 'full: one step');
});

test('disconnected original_sym: each component reaches only its own average; disagreement remains', () => {
  const x = iterate(metropolisWeights(createGraph('original_sym')), X0, 500);
  // components {resp, cardio}, {metabolic}, {renal, nervous}
  close(x[0], 1, 1e-12); close(x[1], 1, 1e-12); close(x[2], 7, 1e-12); close(x[3], 5.25, 1e-12); close(x[4], 5.25, 1e-12);
  assert.ok(Math.max(...x) - Math.min(...x) > 5, 'disagreement remains');
  assert.ok(Math.max(...x.map(v => Math.abs(v - 3.9))) > 2.9, 'not the global average');
});

test('convergence-rate ordering matches spectral-gap ordering (full > ring > path); asymptotic rate = SLEM', () => {
  const rounds = {}, gaps = {};
  for (const t of ['full', 'ring', 'path']) {
    const W = metropolisWeights(createGraph(t)); gaps[t] = spectralGap(W);
    let x = X0, k = 0;
    const err = v => Math.max(...v.map(y => Math.abs(y - 3.9)));
    while (err(x) > 1e-6) { x = mixStep(W, x); k++; }
    rounds[t] = k;
    if (t !== 'full') { // per-round contraction of the error tends to the SLEM = 1 − gap
      // enough rounds for the slowest mode to dominate, few enough to stay far above round-off
      const a = iterate(W, X0, t === 'ring' ? 20 : 40), b = mixStep(W, a);
      close(err(b) / err(a), 1 - gaps[t], 1e-6, `${t} rate`);
    }
  }
  assert.ok(rounds.full < rounds.ring && rounds.ring < rounds.path, JSON.stringify(rounds));
  assert.ok(gaps.full > gaps.ring && gaps.ring > gaps.path);
});

test('informedMix renormalizes over informed contributors', () => {
  close(informedMix([{w: 1 / 3, x: 2}, {w: 1 / 3, x: 5}]), 3.5, 1e-15);
  assert.equal(informedMix([]), null);
});

// Constant, noise-free synthetic observations (known truth).
const TRUTH = {BV: 4.6, HR: 80, c: 0.3, paO2: 92, Q: {m: 2.2, s: 0.9, k: 1.0}, r: {m: 2.5, s: 1.1, k: 1.1}};
const OBS = {
  respiratory: {paO2: TRUTH.paO2, co2: 40}, cardiovascular: {heartRate: TRUTH.HR, qMuscle: TRUTH.Q.m},
  metabolic: {glucose: 92, lactate: 1}, renal: {hydration: TRUTH.BV / P.BV0, qKidney: TRUTH.Q.k},
  nervous: {temperature: 37.2, heartRate: TRUTH.HR, qSkin: TRUTH.Q.s},
};
const OWN = {cardiovascular: {actions: {cardiac: TRUTH.c}, request: TRUTH.r.m}, nervous: {actions: {}, request: TRUTH.r.s}, renal: {actions: {}, request: TRUTH.r.k}};
const runRounds = (est, rounds) => { let e; for (let k = 0; k < rounds; k++) e = est.update({time: 5 * k, observations: OBS, own: OWN}); return e; };

test('noise off, constant inputs: CO, BV, CaO2, Qm, ΣQ and ΣR estimates converge to the true values (ring, full)', () => {
  const CO = TRUTH.HR * strokeVolumeOf(TRUTH.BV, TRUTH.c) / 1000;
  for (const topology of ['ring', 'full']) {
    const e = runRounds(new ConsensusEstimator({topology}), 120);
    for (const id of AGENT_IDS) {
      close(e[id].CO, CO, 1e-9, `${topology} ${id} CO`);
      close(e[id].B, 0.95 * CO - 0.75 - 1.25, 1e-9, `${topology} ${id} B`); // P: B = CO − Q_other(E = 0, CO)
      close(e[id].BV, TRUTH.BV, 1e-9, `${topology} ${id} BV`);
      close(e[id].CaO2, caO2Of(TRUTH.paO2, P.Hb0), 1e-9, `${topology} ${id} CaO2`);
      close(e[id].Qm, TRUTH.Q.m, 1e-9, `${topology} ${id} Qm`);
      close(e[id].sumQ, 4.1, 1e-9, `${topology} ${id} ΣQ`);
      close(e[id].sumR, 4.7, 1e-9, `${topology} ${id} ΣR`);
    }
  }
});

test('messages: 2|E| consensus messages per round; one round per 5 s message period', () => {
  for (const [topology, edges] of [['ring', 5], ['full', 10], ['original_sym', 2]]) {
    const est = new ConsensusEstimator({topology});
    for (let t = 0; t <= 20; t++) est.update({time: t, observations: OBS, own: OWN});
    assert.equal(est.rounds, 5); assert.equal(est.messages, 5 * 2 * edges, topology);
  }
});

test('information propagates one hop per round; age = 5 s per hop; σ̂ = seed σ at the seeder after convergence', () => {
  // ring: renal → metabolic → cardiovascular is 2 hops (BV seeded by renal).
  const est = new ConsensusEstimator({topology: 'ring'});
  let e = est.update({time: 0, observations: OBS, own: OWN});
  assert.notEqual(e.metabolic.BV, null); assert.equal(e.cardiovascular.BV, null); assert.equal(e.cardiovascular.sigma.BV, Infinity);
  assert.equal(e.cardiovascular.CO, null, 'CO needs the cardiovascular agent\'s own BV estimate');
  e = est.update({time: 5, observations: OBS, own: OWN});
  close(e.cardiovascular.BV, TRUTH.BV, 1e-12, 'first value arrives exactly (uninformed agents do not mix)');
  for (let k = 2; k <= 61; k++) e = est.update({time: 5 * k, observations: OBS, own: OWN});
  // at round time: seeder age 0 (fresh measurement), then +5 s per hop (neighbours mix last round's payload)
  assert.equal(e.renal.age.BV, 0); assert.equal(e.metabolic.age.BV, 5); assert.equal(e.cardiovascular.age.BV, 10);
  close(e.renal.sigma.BV, SEED_SIGMA.BV, 1e-12);
  close(e.cardiovascular.sigma.BV, Math.hypot(SEED_SIGMA.BV, 10 * 0.0005), 1e-9);
  // between rounds the age grows
  assert.equal(est.estimates(5 * 61 + 3).cardiovascular.age.BV, 13);
});

test('disconnected original_sym: agents outside the seeder component never get an estimate; sums are wrong', () => {
  const e = runRounds(new ConsensusEstimator({topology: 'original_sym'}), 120);
  assert.equal(e.cardiovascular.BV, null); assert.equal(e.respiratory.BV, null); assert.equal(e.metabolic.BV, null);
  assert.equal(e.renal.CaO2, null); assert.equal(e.cardiovascular.CO, null);
  close(e.nervous.BV, TRUTH.BV, 1e-9);
  close(e.cardiovascular.sumQ, 5 * TRUTH.Q.m / 2, 1e-9, 'component average × N');
  assert.ok(Math.abs(e.cardiovascular.sumQ - 4.1) > 1);
});

test('dynamic average consensus tracks a changing sum and preserves Σx = Σφ', () => {
  const est = new ConsensusEstimator({topology: 'ring'});
  const obs = structuredClone(OBS);
  for (let k = 0; k < 200; k++) {
    obs.nervous.qSkin = k < 100 ? 0.4 : 1.5; // step in one contribution
    est.update({time: 5 * k, observations: obs, own: OWN});
    const mass = AGENT_IDS.reduce((s, id) => s + est.state[id].dac.sumQ, 0);
    close(mass, TRUTH.Q.m + TRUTH.Q.k + obs.nervous.qSkin, 1e-12, `round ${k}`);
  }
  for (const id of AGENT_IDS) close(est.estimates(995)[id].sumQ, TRUTH.Q.m + TRUTH.Q.k + 1.5, 1e-9, id);
});

test('R2 budget support: hand value and closure B̂(c) = (1 + m)Σr', () => {
  // P: HR 72, B̂V 4.6, Σr 2.5, m 0.05, E = 0: CO* = (2.625 + 0.75 + 1.25)/0.95 = 4.86842, SV* = 67.617 mL,
  // SV(4.6, 0) = 59.248 mL → c = 0.70627
  const c = budgetSupport({heartRate: 72, bvHat: 4.6, sumRequest: 2.5});
  close(c, ((4.625 / 0.95 * 1000 / 72) / (70 * 0.92 ** 2) - 1) / 0.2, 1e-12);
  close(c, 0.70627, 1e-5);
  const co = 72 * strokeVolumeOf(4.6, c) / 1000;
  close(co - (0.75 + 0.05 * co + 1.25), 1.05 * 2.5, 1e-12, 'closure');
  // E = 0.5 (E_eff): SV ×1.35, splanchnic 1.25·0.7; closure again.
  const c5 = budgetSupport({heartRate: 100, bvHat: 4.6, sumRequest: 7, E: 0.5}), co5 = 100 * strokeVolumeOf(4.6, c5, 0.5) / 1000;
  assert.ok(c5 > 0 && c5 < 1, `c5 ${c5}`);
  close(co5 - (0.75 + 0.05 * co5 + 1.25 * 0.7), 1.05 * 7, 1e-12, 'closure at E = 0.5');
  assert.equal(budgetSupport({heartRate: 72, bvHat: 5.0, sumRequest: 1.0}), 0, 'no support when the budget suffices');
  assert.equal(budgetSupport({heartRate: 72, bvHat: 4.0, sumRequest: 8.0}), 1, 'saturates at 1');
  assert.equal(budgetSupport({heartRate: 72, bvHat: null, sumRequest: 2.5}), null);
});

// Headline pre-exercise window only ([0, 300) s), for speed.
const PRE = {...SCENARIOS.exercise_heat_dehydration, id: 'headline_pre_exercise', tEnd: 300};

test('R2 (consensus, centralized allocator): headline pre-exercise fallback ≤ 60 s on ring and full (noise on and off)', () => {
  for (const topology of ['ring', 'full']) for (const noise of [true, false]) {
    // M3 configuration made explicit: from M4 the R2 default allocator is ADMM (tested in v3_admm.test.js).
    const r = runScenario({scenario: PRE, controller: 'R2', seed: 1, noise, topology, allocator: 'centralized'});
    assert.ok(r.metrics.fallbackSecondsPreExercise <= 60, `${topology} noise=${noise}: ${r.metrics.fallbackSecondsPreExercise} s`);
    assert.equal(r.config.allocator, 'centralized'); assert.equal(r.config.topology, topology);
    assert.equal(r.metrics.messages.consensus, 61 * 2 * r.metrics.estimation.edges);
  }
});

test('R2 is deterministic for a seed, and R1 records no consensus messages or estimates', () => {
  const a = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 7, topology: 'ring'});
  const b = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 7, topology: 'ring'});
  assert.deepEqual(a.trajectory, b.trajectory); assert.deepEqual(a.metrics, b.metrics);
  const r1 = runScenario({scenario: PRE, controller: 'R1', seed: 7});
  assert.equal(r1.metrics.messages.consensus, 0); assert.equal(r1.metrics.estimation, undefined); assert.equal(r1.config.topology, null);
  assert.equal(r1.trajectory.est_cv_BV, undefined);
});

test('R2 on original_sym: the cardiovascular agent never learns BV, so the R2 budget term never acts', () => {
  const r = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 1, topology: 'original_sym'});
  assert.ok(r.trajectory.est_cv_BV.every(Number.isNaN));
  assert.equal(r.metrics.estimation.missingSeconds.BV.cardiovascular, 301);
  assert.equal(r.metrics.estimation.rmse.CO.renal, null);
});
