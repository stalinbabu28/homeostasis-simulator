import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateIndependent} from '../v3/allocation/independent.js';
import {allocateCentralized, objective} from '../v3/allocation/centralized.js';
import {solveOptimalAllocation} from '../coordination/allocator.js';
import {mulberry32} from '../v3/core/rng.js';
import {PARAMS} from '../v3/core/contract.js';

const close = (a, b, tol = 1e-9, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);
const {qMin, qMax} = PARAMS;

test('independent allocation passes requests through, bounded to [qMin, qMax]', () => {
  const r = allocateIndependent({requests: {m: 4.6, s: 0.05, k: 2}, weights: {m: 1, s: 1, k: 1}, budget: 1, qMin, qMax});
  assert.deepEqual(r.Q_cmd, {m: 4.6, s: 0.1, k: 1.5});
  assert.equal(r.feasible, true); assert.equal(r.messages, 0);
});

test('centralized: unconstrained case returns the requests', () => {
  const r = allocateCentralized({requests: {m: 1, s: 0.4, k: 1.1}, weights: {m: 1, s: 2, k: 3}, budget: 3.04, qMin, qMax});
  assert.deepEqual(r.Q_cmd, {m: 1, s: 0.4, k: 1.1}); assert.equal(r.lambda, 0);
});

test('centralized: hand-computed equal-weight case (headline numbers, c = 1)', () => {
  // Σr = 7.2, B = 5.89, w = 1: Q_i = r_i − λ/2 with 7.2 − 1.5λ = 5.89 → λ = 0.87333…, all above floors.
  const r = allocateCentralized({requests: {m: 4.6, s: 1.5, k: 1.1}, weights: {m: 1, s: 1, k: 1}, budget: 5.89, qMin, qMax});
  const lam = (7.2 - 5.89) / 1.5;
  close(r.lambda, lam, 1e-12); close(r.Q_cmd.m, 4.6 - lam / 2); close(r.Q_cmd.s, 1.5 - lam / 2); close(r.Q_cmd.k, 1.1 - lam / 2);
});

test('centralized: infeasible budget returns floors scaled to B with feasible = false', () => {
  const r = allocateCentralized({requests: {m: 4, s: 1, k: 1}, weights: {m: 1, s: 1, k: 1}, budget: 0.35, qMin, qMax});
  assert.equal(r.feasible, false); close(r.Q_cmd.m, 0.15); close(r.Q_cmd.s, 0.05); close(r.Q_cmd.k, 0.15);
});

test('centralized matches v2.1 solveOptimalAllocation on 2-flow problems (independent reference)', () => {
  const u = mulberry32(31);
  for (let n = 0; n < 500; n++) {
    const rc = u(), rk = u(), wc = 0.1 + 9.9 * u(), wk = 0.1 + 9.9 * u(), cap = 1.5 * u();
    const ref = solveOptimalAllocation([{control: 'cardiac', amount: rc, priority: 0}, {control: 'cooling', amount: rk, priority: 0}], cap, {cardiac: wc, cooling: wk});
    const mine = allocateCentralized({requests: {cardiac: rc, cooling: rk}, weights: {cardiac: wc, cooling: wk}, budget: cap, qMin: {cardiac: 0, cooling: 0}, qMax: {cardiac: 1, cooling: 1}});
    close(mine.Q_cmd.cardiac, ref.grants.cardiac, 1e-9, `case ${n} cardiac`);
    close(mine.Q_cmd.cooling, ref.grants.cooling, 1e-9, `case ${n} cooling`);
  }
});

test('centralized satisfies KKT conditions on random 3-flow problems and beats a grid search', () => {
  const u = mulberry32(77);
  for (let n = 0; n < 300; n++) {
    const requests = {m: 0.3 + 6 * u(), s: 0.1 + 1.5 * u(), k: 0.3 + 1.2 * u()};
    const weights = {m: 0.1 + 9.9 * u(), s: 0.1 + 9.9 * u(), k: 0.1 + 9.9 * u()};
    const budget = 0.7 + (requests.m + requests.s + requests.k - 0.7) * u();
    const {Q_cmd: Q, lambda, feasible} = allocateCentralized({requests, weights, budget, qMin, qMax});
    assert.ok(feasible);
    const sum = Q.m + Q.s + Q.k; close(sum, budget, 1e-9, 'budget active');
    for (const i of ['m', 's', 'k']) {
      assert.ok(Q[i] >= qMin[i] - 1e-12 && Q[i] <= requests[i] + 1e-12);
      const grad = 2 * weights[i] * (requests[i] - Q[i]); // = λ when interior, ≤ λ when at floor
      if (Q[i] > qMin[i] + 1e-9) close(grad, lambda, 1e-7, `stationarity ${i}`); else assert.ok(grad <= lambda + 1e-7);
    }
    if (n < 20) { // brute force on the budget plane: Q_k = B − Q_m − Q_s
      const J = objective(Q, requests, weights); let best = Infinity;
      for (let a = 0; a <= 200; a++) for (let b = 0; b <= 200; b++) {
        const qm = qMin.m + (requests.m - qMin.m) * a / 200, qs = qMin.s + (requests.s - qMin.s) * b / 200, qk = budget - qm - qs;
        if (qk < qMin.k || qk > requests.k) continue;
        best = Math.min(best, objective({m: qm, s: qs, k: qk}, requests, weights));
      }
      assert.ok(J <= best + 1e-9, `grid found better ${best} < ${J}`);
    }
  }
});
