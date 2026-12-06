// M4: centralized KKT allocation (exactness) and hub-based ADMM (agreement, feasibility, convergence behaviour).
import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateCentralized, objective} from '../v3/allocation/centralized.js';
import {solveAdmm, createAdmmAllocator, ADMM_DEFAULTS, repairToBudget} from '../v3/allocation/admm.js';
import {hubBudgetEstimate, ALLOCATOR_SPECS} from '../v3/allocation/registry.js';
import {randomInstances, REGIMES} from '../v3/allocation/instances.js';
import {solveOptimalAllocation} from '../coordination/allocator.js';
import {mulberry32} from '../v3/core/rng.js';
import {PARAMS, FLOWS, SCENARIOS, SPECS, clamp} from '../v3/core/contract.js';
import {runScenario, stlSpecs} from '../v3/simulation/engine.js';

const {qMin, qMax} = PARAMS;
const sum = o => Object.values(o).reduce((s, v) => s + v, 0);
const bounded = p => Object.fromEntries(Object.keys(p.requests).map(i => [i, clamp(p.requests[i], p.qMin[i], p.qMax[i])]));
const INSTANCES = randomInstances(mulberry32(2024), 250); // 50 per budget regime

// Independent reference: bisection on the price λ for Σ_i clip(r_i − λ/(2w_i), q_min_i, r_i) = B (monotone in λ).
function bisectionReference(p) {
  const r = bounded(p), keys = Object.keys(r), Q = lam => Object.fromEntries(keys.map(i => [i, Math.min(r[i], Math.max(p.qMin[i], r[i] - lam / (2 * p.weights[i])))]));
  if (sum(r) <= p.budget) return {Q: r, lambda: 0};
  let lo = 0, hi = Math.max(...keys.map(i => 2 * p.weights[i] * (r[i] - p.qMin[i]))) + 1;
  for (let k = 0; k < 200; k++) { const mid = (lo + hi) / 2; if (sum(Q(mid)) > p.budget) lo = mid; else hi = mid; }
  return {Q: Q(hi), lambda: hi};
}

test('random instance set covers every budget regime equally', () => {
  for (const g of REGIMES) assert.equal(INSTANCES.filter(p => p.regime === g).length, 50);
});

test('centralized: satisfies the KKT conditions on random instances (stationarity, complementary slackness, λ ≥ 0)', () => {
  const tol = 1e-9;
  for (const p of INSTANCES) {
    const res = allocateCentralized(p), r = bounded(p), Q = res.Q_cmd, lam = res.lambda;
    assert.equal(res.feasible, true);
    assert.ok(lam >= 0, 'dual feasibility');
    assert.ok(sum(Q) <= p.budget + tol, 'primal feasibility (budget)');
    assert.ok(Math.abs(lam * (p.budget - sum(Q))) <= 1e-8, `complementary slackness λ(B − ΣQ): ${lam * (p.budget - sum(Q))}`);
    for (const i of FLOWS) {
      assert.ok(Q[i] >= qMin[i] - tol && Q[i] <= qMax[i] + tol, 'box');
      // Stationarity of the Lagrangian: g_i = 2w_i(Q_i − r_i) + λ = μ_lo − μ_hi with μ ≥ 0 and complementarity.
      const g = 2 * p.weights[i] * (Q[i] - r[i]) + lam;
      const atLo = Q[i] <= qMin[i] + tol, atHi = Q[i] >= qMax[i] - tol;
      if (!atLo && !atHi) assert.ok(Math.abs(g) <= 1e-8, `interior stationarity ${i}: ${g}`);
      else if (atLo && !atHi) assert.ok(g >= -1e-8, `lower bound multiplier ≥ 0 (${i}): ${g}`);
      else if (atHi && !atLo) assert.ok(g <= 1e-8, `upper bound multiplier ≥ 0 (${i}): ${g}`);
    }
  }
});

test('centralized matches an independent bisection reference on random instances', () => {
  for (const p of INSTANCES) {
    const res = allocateCentralized(p), ref = bisectionReference(p);
    for (const i of FLOWS) assert.ok(Math.abs(res.Q_cmd[i] - ref.Q[i]) <= 1e-9, `${p.regime} ${i}: ${res.Q_cmd[i]} vs ${ref.Q[i]}`);
    assert.ok(Math.abs(res.lambda - ref.lambda) <= 1e-7 * Math.max(1, ref.lambda), `λ ${res.lambda} vs ${ref.lambda}`);
  }
});

test('ADMM (contract defaults, cold start) matches centralized on ≥ 200 random instances and is feasible', () => {
  assert.ok(INSTANCES.length >= 200);
  for (const p of INSTANCES) {
    const a = solveAdmm(p), c = allocateCentralized(p);
    assert.equal(a.feasible, true);
    for (const i of FLOWS) {
      assert.ok(Math.abs(a.Q_cmd[i] - c.Q_cmd[i]) <= 1e-3, `${p.regime} ${i}: |ΔQ| = ${Math.abs(a.Q_cmd[i] - c.Q_cmd[i])} L/min`);
      assert.ok(a.Q_cmd[i] >= qMin[i] - 1e-12 && a.Q_cmd[i] <= qMax[i] + 1e-12, 'box');
    }
    assert.ok(sum(a.Q_cmd) <= p.budget + 1e-9, `ΣQ = ${sum(a.Q_cmd)} > B = ${p.budget}`);
    const J = objective(a.Q_cmd, bounded(p), p.weights), Jc = objective(c.Q_cmd, bounded(p), p.weights);
    assert.ok(J >= Jc - 1e-9, 'centralized is optimal: ADMM objective cannot be lower (beyond round-off)');
  }
});

test('ADMM with tight tolerances converges to the centralized optimum (|ΔQ| ≤ 1e-6 L/min) on all random instances', () => {
  for (const p of INSTANCES) {
    const a = solveAdmm(p, {epsPrimal: 1e-10, epsDual: 1e-10, maxIter: 20000}), c = allocateCentralized(p);
    assert.equal(a.converged, true, `${p.regime}: not converged in 20000 iterations`);
    for (const i of FLOWS) assert.ok(Math.abs(a.Q_cmd[i] - c.Q_cmd[i]) <= 1e-6, `${p.regime} ${i}: ${a.Q_cmd[i]} vs ${c.Q_cmd[i]}`);
    if (c.lambda > 0) assert.ok(Math.abs(a.lambda - c.lambda) <= 1e-4 * Math.max(1, c.lambda), `price ρu ${a.lambda} vs λ ${c.lambda}`);
    assert.ok(sum(a.Q_cmd) <= p.budget + 1e-9);
  }
});

test('ADMM 2-flow problems match v2.1 solveOptimalAllocation (independent reference implementation)', () => {
  const u = mulberry32(31);
  for (let n = 0; n < 200; n++) {
    const rc = u(), rk = u(), wc = 0.1 + 9.9 * u(), wk = 0.1 + 9.9 * u(), cap = 1.5 * u();
    const ref = solveOptimalAllocation([{control: 'cardiac', amount: rc, priority: 0}, {control: 'cooling', amount: rk, priority: 0}], cap, {cardiac: wc, cooling: wk});
    const a = solveAdmm({requests: {cardiac: rc, cooling: rk}, weights: {cardiac: wc, cooling: wk}, budget: cap, qMin: {cardiac: 0, cooling: 0}, qMax: {cardiac: 1, cooling: 1}},
      {epsPrimal: 1e-10, epsDual: 1e-10, maxIter: 20000});
    assert.ok(Math.abs(a.Q_cmd.cardiac - ref.grants.cardiac) <= 1e-6 && Math.abs(a.Q_cmd.cooling - ref.grants.cooling) <= 1e-6, `case ${n}`);
  }
});

test('ADMM: He–Yuan quantity ρ‖Δz‖² + ρ‖Δu‖² = dual²/ρ + ρ·primal² is non-increasing on every iteration (random instances)', () => {
  for (const rho of [0.5, 1, 4]) for (const p of INSTANCES.filter(q => q.regime === 'binding' || q.regime === 'tight')) {
    const T = solveAdmm(p, {rho, epsPrimal: 1e-10, epsDual: 1e-10, maxIter: 20000, trace: true}).trace;
    const M = T.map(t => t.dual ** 2 / rho + rho * t.primal ** 2);
    for (let k = 1; k < M.length; k++) assert.ok(M[k] <= M[k - 1] * (1 + 1e-9) + 1e-24, `ρ=${rho} iteration ${k}: ${M[k]} > ${M[k - 1]}`);
  }
});

test('ADMM: primal and dual residuals are each non-increasing after a 5-iteration burn-in on fixed instances', () => {
  const fixed = [
    {requests: {m: 4.6, s: 1.5, k: 1.1}, weights: {m: 1, s: 1, k: 1}, budget: 5.89},      // headline numbers (equal weights)
    {requests: {m: 4.6, s: 1.5, k: 1.1}, weights: {m: 3.2, s: 1.4, k: 6.1}, budget: 5.0},  // unequal weights
    {requests: {m: 2.0, s: 0.6, k: 1.0}, weights: {m: 1, s: 1, k: 1}, budget: 1.2},        // tight: floors active
  ];
  for (const f of fixed) {
    const T = solveAdmm({...f, qMin, qMax}, {epsPrimal: 1e-10, epsDual: 1e-10, maxIter: 20000, trace: true}).trace;
    // Increases below 1e-12 L/min, or at residual levels ≤ 1e-9 (float floor), are round-off and ignored.
    for (const key of ['primal', 'dual']) for (let k = 6; k < T.length; k++)
      assert.ok(!(T[k][key] - T[k - 1][key] > 1e-12 && T[k - 1][key] > 1e-9), `${key} increased at iteration ${k + 1}: ${T[k - 1][key]} → ${T[k][key]}`);
  }
});

test('ADMM: iterations increase as the tolerance tightens', () => {
  const p = {requests: {m: 4.6, s: 1.5, k: 1.1}, weights: {m: 3.2, s: 1.4, k: 6.1}, budget: 5.0, qMin, qMax};
  const its = [1e-2, 1e-4, 1e-6, 1e-8, 1e-10].map(eps => solveAdmm(p, {epsPrimal: eps, epsDual: eps, maxIter: 20000}).iterations);
  for (let k = 1; k < its.length; k++) assert.ok(its[k] > its[k - 1], `iterations ${its.join(', ')}`);
  // Also in aggregate over the random binding instances.
  const total = eps => INSTANCES.filter(q => q.regime === 'binding').reduce((s, q) => s + solveAdmm(q, {epsPrimal: eps, epsDual: eps, maxIter: 20000}).iterations, 0);
  assert.ok(total(1e-3) < total(1e-5) && total(1e-5) < total(1e-7));
});

test('ADMM: messages = 4 per iteration; the stateful allocator warm-starts (re-solve converges in 1 iteration)', () => {
  const p = {requests: {m: 4.6, s: 1.5, k: 1.1}, weights: {m: 3.2, s: 1.4, k: 6.1}, budget: 5.0, qMin, qMax};
  const alloc = createAdmmAllocator();
  const a = alloc.allocate(p), b = alloc.allocate(p);
  assert.equal(a.messages, 4 * a.iterations); assert.ok(a.iterations > 1);
  assert.equal(b.iterations, 1); assert.equal(b.messages, 4);
  for (const i of FLOWS) assert.ok(Math.abs(a.Q_cmd[i] - b.Q_cmd[i]) <= 1e-4);
  assert.deepEqual(ADMM_DEFAULTS, {rho: 1.0, maxIter: 200, epsPrimal: 1e-4, epsDual: 1e-4, messagesPerIteration: 4});
});

test('infeasible instance (Σ q_min > B) is flagged, not silently returned: floors scaled to B', () => {
  const p = {requests: {m: 4, s: 1, k: 1}, weights: {m: 1, s: 1, k: 1}, budget: 0.35, qMin, qMax};
  for (const res of [allocateCentralized(p), solveAdmm(p), createAdmmAllocator().allocate(p)]) {
    assert.equal(res.feasible, false);
    assert.ok(Math.abs(res.Q_cmd.m - 0.15) < 1e-12 && Math.abs(res.Q_cmd.s - 0.05) < 1e-12 && Math.abs(res.Q_cmd.k - 0.15) < 1e-12);
  }
  assert.equal(solveAdmm(p).iterations, 0);
});

test('feasibility repair scales only the parts above the floors (hand-computed)', () => {
  // Σx = 3.0, floors 0.7, B = 2.5: factor (2.5 − 0.7)/(3.0 − 0.7) = 18/23.
  const {x, repaired} = repairToBudget({m: 2.0, s: 0.5, k: 0.5}, qMin, 2.5);
  assert.ok(Math.abs(x.m - (0.3 + 1.7 * 18 / 23)) < 1e-12 && Math.abs(x.s - (0.1 + 0.4 * 18 / 23)) < 1e-12 && Math.abs(sum(x) - 2.5) < 1e-12);
  assert.ok(Math.abs(repaired - 0.5) < 1e-12);
});

test('hub budget estimate B̂ = CO − Q_other(E, CO), CO = HR·SV(B̂V, c, E)/1000 (hand-computed, P) and allocator budget sources', () => {
  // P, at rest: SV = 70·(4.5/5)²·(1 + 0.2·0.5) = 62.37 mL; CO = 6.237; B̂ = 0.95·6.237 − 0.75 − 1.25 = 3.92515 L/min.
  assert.ok(Math.abs(hubBudgetEstimate({heartRate: 100, bvHat: 4.5, cardiac: 0.5}) - 3.92515) < 1e-12);
  // E = 0.3: SV ×(1 + 0.35·0.3/0.45); splanchnic 1.25·(1 − 0.18).
  const sv = 62.37 * (1 + 0.35 * 0.3 / 0.45);
  assert.ok(Math.abs(hubBudgetEstimate({heartRate: 100, bvHat: 4.5, cardiac: 0.5, E: 0.3}) - (0.95 * 100 * sv / 1000 - 0.75 - 1.25 * 0.82)) < 1e-12);
  assert.equal(hubBudgetEstimate({heartRate: 100, bvHat: null, cardiac: 0.5}), null);
  assert.deepEqual(Object.fromEntries(Object.entries(ALLOCATOR_SPECS).map(([k, v]) => [k, v.budget])),
    {independent: 'none', centralized: 'true', centralized_oracle: 'true', centralized_estimated: 'hub', admm: 'hub'});
});

test('S5 uses the numerical tolerance ε_S5 = 0.01 L/min (decision 18)', () => {
  assert.equal(SPECS.epsS5, 0.01);
  const f = stlSpecs(SCENARIOS.exercise_only).S5.formula;
  assert.equal(f.child.value, -0.01); assert.equal(f.child.signal, 'budgetMargin');
});

// ---------- Engine integration (headline pre-exercise window only, for speed) ----------
const PRE = {...SCENARIOS.exercise_heat_dehydration, id: 'headline_pre_exercise', tEnd: 300};

test('R2 with ADMM on B̂ (default): headline pre-exercise fallback ≤ 60 s on ring and full (noise on and off)', () => {
  for (const topology of ['ring', 'full']) for (const noise of [true, false]) {
    const r = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 1, noise, topology});
    assert.equal(r.config.allocator, 'admm'); assert.equal(r.config.allocatorBudget, 'hub');
    assert.ok(r.metrics.fallbackSecondsPreExercise <= 60, `${topology} noise=${noise}: ${r.metrics.fallbackSecondsPreExercise} s`);
    const a = r.metrics.allocation;
    assert.equal(r.metrics.messages.admm, 4 * r.allocationLog.reduce((s, e) => s + e.iterations, 0));
    assert.equal(a.calls, 61); assert.equal(a.infeasibleCalls, 0);
    assert.ok(a.maxDeviation.max <= 1e-3, `ADMM vs centralized on identical inputs: max |ΔQ| ${a.maxDeviation.max}`);
    for (const e of r.allocationLog.filter(x => x.budgetKnown)) assert.ok(e.sumQcmd <= e.budgetUsed + 1e-9, 'ΣQ_cmd ≤ B̂ at every call');
  }
});

test('budget-unknown calls pass requests through and are counted; on original_sym B̂ is never known', () => {
  const r = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 1, noise: false, topology: 'original_sym'});
  assert.equal(r.metrics.allocation.budgetUnknownCalls, r.metrics.allocation.calls); assert.equal(r.metrics.messages.admm, 0);
  const ring = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 1, noise: false, topology: 'ring'});
  const unknown = ring.allocationLog.filter(e => !e.budgetKnown);
  for (const e of unknown) assert.equal(e.iterations, 0);
  assert.equal(ring.metrics.allocation.budgetUnknownCalls, unknown.length);
});

test('centralized_estimated and ADMM allocate against the same B̂ (identical first B̂-based call); R1 + ADMM runs consensus for the hub only', () => {
  const ce = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 3, topology: 'ring', allocator: 'centralized_estimated'});
  const ad = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 3, topology: 'ring', allocator: 'admm'});
  const k = ce.allocationLog.findIndex(e => e.budgetKnown);
  assert.equal(ad.allocationLog.findIndex(e => e.budgetKnown), k);
  assert.equal(ce.allocationLog[k].budgetUsed, ad.allocationLog[k].budgetUsed);
  const r1 = runScenario({scenario: PRE, controller: 'R1', seed: 3, topology: 'ring', allocator: 'admm'});
  assert.ok(r1.metrics.messages.consensus > 0); assert.ok(Number.isNaN(r1.trajectory.cv_cBudget[100]), 'R1 agents have no c_req');
  const r1ind = runScenario({scenario: PRE, controller: 'R1', seed: 3});
  assert.equal(r1ind.metrics.messages.consensus, 0); assert.equal(r1ind.metrics.messages.admm, 0);
});

test('ADMM runs are deterministic for a seed', () => {
  const a = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 5, topology: 'full'}), b = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 5, topology: 'full'});
  assert.deepEqual(a.trajectory, b.trajectory); assert.deepEqual(a.allocationLog, b.allocationLog);
});

// ---------- M4 follow-up: budget margin switch (decision 19) and filtered HR in the R2 support law (decision 20) ----------
import {hubBudgetSigma, BUDGET_MARGIN_Z} from '../v3/allocation/registry.js';
import {RuleAgent} from '../v3/agents/rules.js';

test('σ_B: hand-computed first-order propagation, finite-difference derivatives, and the SV-clamp case', () => {
  // P: SV = 62.37 mL; ∂B/∂R = 0.95·0.06237; ∂B/∂BV = 0.95·100·2·62.37/(1000·4.5) = 0.95·2.772; σ_B = hypot(·1, ·0.03).
  const s = hubBudgetSigma({heartRate: 100, bvHat: 4.5, sigmaBV: 0.03, cardiac: 0.5});
  assert.ok(Math.abs(s - Math.hypot(0.95 * 0.06237, 0.95 * 2.772 * 0.03)) < 1e-12, `${s}`);
  const B = (R, BV) => hubBudgetEstimate({heartRate: R, bvHat: BV, cardiac: 0.5}), h = 1e-5;
  const dR = (B(100 + h, 4.5) - B(100 - h, 4.5)) / (2 * h), dBV = (B(100, 4.5 + h) - B(100, 4.5 - h)) / (2 * h);
  assert.ok(Math.abs(s - Math.hypot(dR * 1, dBV * 0.03)) < 1e-8, 'matches central differences of B̂');
  // SV clamped at 140 mL (P; BV 7 L, c = 1): only the HR term remains, σ_B = 0.95·0.140 L/min.
  assert.ok(Math.abs(hubBudgetSigma({heartRate: 100, bvHat: 7, sigmaBV: 0.03, cardiac: 1}) - 0.95 * 0.14) < 1e-12);
  assert.equal(hubBudgetSigma({heartRate: 100, bvHat: null, sigmaBV: 0.03, cardiac: 1}), null);
  assert.equal(BUDGET_MARGIN_Z, 2);
});

test("budgetMargin 'sigma': the commanded sum never exceeds B̂ − z·σ_B (ADMM and centralized_estimated, ring/full, noise on/off)", () => {
  for (const allocator of ['admm', 'centralized_estimated']) for (const topology of ['ring', 'full']) for (const noise of [true, false]) {
    const r = runScenario({scenario: PRE, controller: 'R2', seed: 1, noise, topology, allocator, budgetMargin: 'sigma'});
    const known = r.allocationLog.filter(e => e.budgetKnown);
    assert.ok(known.length >= 59);
    for (const e of known) {
      const cap = e.budgetHat - 2 * e.sigmaB;
      assert.ok(e.sigmaB > 0 && Math.abs(e.budgetUsed - cap) < 1e-12);
      assert.ok(e.sumQcmd <= cap + 1e-9, `${allocator} ${topology} t=${e.t}: ΣQ ${e.sumQcmd} > ${cap}`);
    }
  }
  assert.throws(() => runScenario({scenario: PRE, controller: 'R2', seed: 1, allocator: 'centralized_oracle', budgetMargin: 'sigma'}), /B̂-based/);
  const none = runScenario({scenario: PRE, controller: 'R2', budgetMargin: 'none', seed: 1, topology: 'ring'});
  assert.equal(none.config.budgetMargin, 'none');
  for (const e of none.allocationLog.filter(x => x.budgetKnown)) assert.equal(e.budgetUsed, e.budgetHat);
});

test('R2 cardiovascular HR belief: first-order filter with τ = 20 s, initialised with the first observation (hand-computed)', () => {
  const a = new RuleAgent('cardiovascular', {budgetAware: true});
  const obs = hr => ({heartRate: hr, qMuscle: 1.0});
  a.decide({obs: obs(80), E: 0, grant: 1.0}); assert.equal(a.hrBelief, 80);
  a.decide({obs: obs(100), E: 0, grant: 1.0}); assert.ok(Math.abs(a.hrBelief - (80 + (1 - Math.exp(-1 / 20)) * 20)) < 1e-12);
  assert.equal(new RuleAgent('cardiovascular', {budgetAware: true}).heartRateSource, 'filtered');
});

// P: measured by total variation of c and the small-reversal count (the large-reversal count became degenerate), on
// headline_mc, where the R2 budget term c_req is active (on the old headline it never exceeds the R1 support).
test('filtered HR: R2 cardiac-support chatter drops on headline_mc with noise on (total variation at least halved, fewer reversals)', () => {
  const run = r2HeartRate => runScenario({scenario: 'headline_mc', controller: 'R2', budgetMargin: 'none', seed: 1, noise: true, topology: 'ring', allocator: 'admm', r2HeartRate}).metrics.cardiacSupport;
  const raw = run('raw'), filt = run('filtered');
  assert.ok(filt.totalVariation <= 0.5 * raw.totalVariation, `total variation: ${raw.totalVariation} → ${filt.totalVariation}`);
  assert.ok(filt.reversals < raw.reversals, `reversals |Δc| ≥ 1e-3: ${raw.reversals} → ${filt.reversals}`);
});
