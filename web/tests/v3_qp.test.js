// M5 Part A: dense OSQP-style ADMM QP solver against known answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cholesky, choleskySolve, solveQP} from '../v3/optim/qp.js';
import {allocateCentralized} from '../v3/allocation/centralized.js';
import {randomInstances} from '../v3/allocation/instances.js';
import {mulberry32} from '../v3/core/rng.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const TIGHT = {epsAbs: 1e-9, epsRel: 1e-9, maxIter: 50000};
const INF = Infinity;

// Gaussian elimination with partial pivoting (independent reference for linear systems).
function gaussSolve(M, b) {
  const n = M.length, a = M.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = c + 1; r < n; r++) { const f = a[r][c] / a[c][c]; for (let k = c; k <= n; k++) a[r][k] -= f * a[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = a[r][n]; for (let k = r + 1; k < n; k++) s -= a[r][k] * x[k]; x[r] = s / a[r][r]; }
  return x;
}

test('cholesky reproduces the textbook factor and solves L·Lᵀx = b', () => {
  const M = [[4, 12, -16], [12, 37, -43], [-16, -43, 98]];
  const L = cholesky(M), expected = [[2, 0, 0], [6, 1, 0], [-8, 5, 3]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) close(L[i][j], expected[i][j], 1e-12);
  const b = [1, 2, 3], x = choleskySolve(L, b), ref = gaussSolve(M, b);
  for (let i = 0; i < 3; i++) close(x[i], ref[i], 1e-10);
  assert.throws(() => cholesky([[1, 2], [2, 1]]), /not positive definite/);
});

test('unconstrained QP equals −P⁻¹q (hand-computed: x = (−1/7, −3/7))', () => {
  const r = solveQP({P: [[4, 1], [1, 2]], q: [1, 1], A: [], l: [], u: []}, TIGHT);
  assert.equal(r.status, 'solved');
  close(r.x[0], -1 / 7, 1e-8); close(r.x[1], -3 / 7, 1e-8);
  close(r.objective, -0.5 * (1 / 7 + 3 / 7), 1e-8); // ½xᵀPx + qᵀx = ½qᵀx at the minimizer
});

test('1-D box: min x² − 4x on [0, 1] gives x = 1 with multiplier y = 2', () => {
  const r = solveQP({P: [[2]], q: [-4], A: [[1]], l: [0], u: [1]}, TIGHT);
  assert.equal(r.status, 'solved');
  close(r.x[0], 1, 1e-8); close(r.y[0], 2, 1e-6); // stationarity 2x − 4 + y = 0
  const inside = solveQP({P: [[2]], q: [-4], A: [[1]], l: [0], u: [5]}, TIGHT);
  close(inside.x[0], 2, 1e-8); close(inside.y[0], 0, 1e-6);
});

test('2-D box: min ½‖x‖² + (−2, 0.5)·x on [−1, 1]² gives x = (1, −0.5), y = (1, 0)', () => {
  const r = solveQP({P: [[1, 0], [0, 1]], q: [-2, 0.5], A: [[1, 0], [0, 1]], l: [-1, -1], u: [1, 1]}, TIGHT);
  assert.equal(r.status, 'solved');
  close(r.x[0], 1, 1e-8); close(r.x[1], -0.5, 1e-8); close(r.y[0], 1, 1e-6); close(r.y[1], 0, 1e-6);
});

test('equality-constrained QP matches the KKT linear-system solution', () => {
  const P = [[3, 1, 0], [1, 2, 0.5], [0, 0.5, 1]], q = [1, -2, 0.5], A = [[1, 1, 1], [1, -1, 0]], b = [1, 0.25];
  // KKT: [P Aᵀ; A 0][x; y] = [−q; b]
  const K = [...P.map((r, i) => [...r, A[0][i], A[1][i]]), [...A[0], 0, 0], [...A[1], 0, 0]];
  const sol = gaussSolve(K, [...q.map(v => -v), ...b]);
  const r = solveQP({P, q, A, l: b, u: b}, TIGHT);
  assert.equal(r.status, 'solved');
  for (let i = 0; i < 3; i++) close(r.x[i], sol[i], 1e-7, `x${i}`);
  for (let i = 0; i < 2; i++) close(r.y[i], sol[3 + i], 1e-5, `y${i}`);
});

test('small inequality QP matches a brute-force grid search', () => {
  // min ½xᵀPx + qᵀx  s.t.  x1 + x2 ≤ 1,  x1 − x2 ≥ −0.5,  0 ≤ x1, x2 ≤ 2
  const P = [[2, 0.6], [0.6, 1]], q = [-3, -2];
  const prob = {P, q, A: [[1, 1], [1, -1], [1, 0], [0, 1]], l: [-INF, -0.5, 0, 0], u: [1, INF, 2, 2]};
  const f = (a, b) => 0.5 * (P[0][0] * a * a + 2 * P[0][1] * a * b + P[1][1] * b * b) + q[0] * a + q[1] * b;
  let best = {f: Infinity}; const h = 1e-3;
  for (let a = 0; a <= 2 + 1e-12; a += h) for (let b = 0; b <= 2 + 1e-12; b += h)
    if (a + b <= 1 + 1e-12 && a - b >= -0.5 - 1e-12) { const v = f(a, b); if (v < best.f) best = {f: v, a, b}; }
  const r = solveQP(prob, TIGHT);
  assert.equal(r.status, 'solved');
  close(r.objective, best.f, 2e-5, 'objective'); close(r.x[0], best.a, 2e-3); close(r.x[1], best.b, 2e-3);
  assert.ok(r.objective <= best.f + 1e-9, 'QP optimum is not worse than any grid point');
});

test('KKT conditions hold at the solution of random feasible QPs', () => {
  const rng = mulberry32(5);
  for (let t = 0; t < 30; t++) {
    const n = 2 + Math.floor(rng() * 5), m = 1 + Math.floor(rng() * 6);
    const G = Array.from({length: n}, () => Array.from({length: n}, () => rng() * 2 - 1));
    const P = G.map((_, i) => G.map((_, j) => G.reduce((s, row) => s + row[i] * row[j], 0) + (i === j ? 0.1 : 0)));
    const q = Array.from({length: n}, () => rng() * 4 - 2), A = Array.from({length: m}, () => Array.from({length: n}, () => rng() * 2 - 1));
    const x0 = Array.from({length: n}, () => rng() - 0.5), Ax0 = A.map(r => r.reduce((s, v, j) => s + v * x0[j], 0));
    const l = Ax0.map(v => rng() < 0.3 ? -INF : v - rng()), u = Ax0.map(v => rng() < 0.3 ? INF : v + rng());
    const r = solveQP({P, q, A, l, u}, TIGHT);
    assert.equal(r.status, 'solved', `instance ${t}`);
    const Ax = A.map(row => row.reduce((s, v, j) => s + v * r.x[j], 0));
    for (let i = 0; i < m; i++) {
      assert.ok(Ax[i] >= l[i] - 1e-6 && Ax[i] <= u[i] + 1e-6, `primal feasibility ${t}/${i}`);
      // Complementarity: y_i > 0 only at the upper bound, y_i < 0 only at the lower bound.
      if (r.y[i] > 1e-5) close(Ax[i], u[i], 1e-5, `upper active ${t}/${i}`);
      if (r.y[i] < -1e-5) close(Ax[i], l[i], 1e-5, `lower active ${t}/${i}`);
    }
    for (let j = 0; j < n; j++) {
      const g = P[j].reduce((s, v, k) => s + v * r.x[k], 0) + q[j] + A.reduce((s, row, i) => s + row[j] * r.y[i], 0);
      close(g, 0, 1e-6, `stationarity ${t}/${j}`);
    }
  }
});

test('flow-allocation QP agrees with the M4 centralized KKT allocator (independent reference)', () => {
  for (const p of randomInstances(mulberry32(77), 60)) {
    const keys = ['m', 's', 'k'], ref = allocateCentralized(p);
    if (!ref.feasible) continue;
    const r = keys.map(i => Math.min(p.qMax[i], Math.max(p.qMin[i], p.requests[i])));
    // min Σ w (x − r)²  →  P = diag(2w), q = −2w·r ;  Σx ≤ B,  q_min ≤ x ≤ q_max
    const P = keys.map((_, i) => keys.map((_, j) => i === j ? 2 * p.weights[keys[i]] : 0)), q = keys.map((k, i) => -2 * p.weights[k] * r[i]);
    const A = [[1, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1]], l = [-INF, ...keys.map(k => p.qMin[k])], u = [p.budget, ...keys.map(k => p.qMax[k])];
    const s = solveQP({P, q, A, l, u}, TIGHT);
    assert.equal(s.status, 'solved');
    keys.forEach((k, i) => close(s.x[i], ref.Q_cmd[k], 1e-6, `${p.regime} ${k}`));
  }
});

test('infeasible problems are reported as such', () => {
  // x ≥ 1 and x ≤ 0: primal infeasible.
  const pi = solveQP({P: [[1]], q: [0], A: [[1], [1]], l: [1, -INF], u: [INF, 0]});
  assert.equal(pi.status, 'primal_infeasible');
  // 2-D: x1 + x2 = 3 with both in [0, 1]: primal infeasible.
  const pi2 = solveQP({P: [[1, 0], [0, 1]], q: [0, 0], A: [[1, 1], [1, 0], [0, 1]], l: [3, 0, 0], u: [3, 1, 1]});
  assert.equal(pi2.status, 'primal_infeasible');
  // min −x s.t. x ≥ 0 with P = 0: unbounded below → dual infeasible.
  const di = solveQP({P: [[0]], q: [-1], A: [[1]], l: [0], u: [INF]});
  assert.equal(di.status, 'dual_infeasible');
});

test('max_iter status is returned when the iteration cap is hit', () => {
  const r = solveQP({P: [[1, 0], [0, 1]], q: [-2, 0.5], A: [[1, 0], [0, 1]], l: [-1, -1], u: [1, 1]}, {epsAbs: 1e-14, epsRel: 0, maxIter: 3, adaptiveRho: false});
  assert.equal(r.status, 'max_iter'); assert.equal(r.iterations, 3);
});

test('warm start from the previous solution reduces iterations on a perturbed problem', () => {
  const P = [[2, 0.6, 0], [0.6, 1, 0.2], [0, 0.2, 1.5]], A = [[1, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const l = [-INF, 0, 0, 0], u = [1.5, 2, 2, 2];
  const opts = {epsAbs: 1e-7, epsRel: 1e-7};
  const first = solveQP({P, q: [-3, -2, -1], A, l, u}, opts);
  const qp2 = {P, q: [-3.05, -2, -1.02], A, l, u};
  const cold = solveQP(qp2, opts), warm = solveQP(qp2, {...opts, warm: {x: first.x, y: first.y}});
  assert.equal(cold.status, 'solved'); assert.equal(warm.status, 'solved');
  assert.ok(warm.iterations < cold.iterations, `warm ${warm.iterations} < cold ${cold.iterations}`);
  for (let i = 0; i < 3; i++) close(warm.x[i], cold.x[i], 1e-5);
});

test('optional Ruiz scaling returns the same solutions and statuses as the unscaled solver', () => {
  const rng = mulberry32(11);
  for (let t = 0; t < 20; t++) {
    const n = 2 + Math.floor(rng() * 4), m = 1 + Math.floor(rng() * 5);
    const G = Array.from({length: n}, () => Array.from({length: n}, () => (rng() * 2 - 1) * (t % 2 ? 100 : 1)));
    const P = G.map((_, i) => G.map((_, j) => G.reduce((s, row) => s + row[i] * row[j], 0) + (i === j ? 0.1 : 0)));
    const q = Array.from({length: n}, () => (rng() * 4 - 2) * 1e3), A = Array.from({length: m}, () => Array.from({length: n}, () => rng() * 2 - 1));
    const x0 = Array.from({length: n}, () => rng() - 0.5), Ax0 = A.map(r => r.reduce((s, v, j) => s + v * x0[j], 0));
    const prob = {P, q, A, l: Ax0.map(v => v - rng()), u: Ax0.map(v => v + rng())};
    const a = solveQP(prob, TIGHT), b = solveQP(prob, {...TIGHT, scaling: 10});
    assert.equal(a.status, 'solved'); assert.equal(b.status, 'solved');
    for (let j = 0; j < n; j++) close(b.x[j], a.x[j], 1e-6 * (1 + Math.abs(a.x[j])), `x ${t}/${j}`);
  }
  assert.equal(solveQP({P: [[1]], q: [0], A: [[1], [1]], l: [1, -INF], u: [INF, 0]}, {scaling: 10}).status, 'primal_infeasible');
  assert.equal(solveQP({P: [[0]], q: [-1], A: [[1]], l: [0], u: [INF]}, {scaling: 10}).status, 'dual_infeasible');
});
