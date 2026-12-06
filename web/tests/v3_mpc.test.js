// M5 Part B: generic condensed MPC (toy systems with known answers) and post-run STL robustness by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import {solveMpc, composeAffine, buildMpcQp} from '../v3/control/mpc.js';
import {predicate, always, eventually, and, evaluateFormula} from '../verification/stl.js';
import {stlSpecs} from '../v3/simulation/engine.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const QP = {qp: {epsAbs: 1e-8, epsRel: 1e-8, maxIter: 50000}};

test('composeAffine equals stepping the affine map n times with the input held', () => {
  const A = [[0.9, 0.1], [-0.2, 1.05]], B = [[0.5], [0.3]], c = [0.1, -0.2], x = [1, 2], u = [0.7];
  let y = x.slice();
  for (let j = 0; j < 5; j++) y = A.map((r, i) => r[0] * y[0] + r[1] * y[1] + B[i][0] * u[0] + c[i]);
  const m = composeAffine({A, B, c}, 5), z = m.A.map((r, i) => r[0] * x[0] + r[1] * x[1] + m.B[i][0] * u[0] + m.c[i]);
  close(z[0], y[0], 1e-12); close(z[1], y[1], 1e-12);
});

test('condensed prediction equals forward simulation of the plan', () => {
  const A = [[1, 1], [0, 1]], B = [[0.5], [1]], c = [[0, 0.1], [0, 0], [0.2, 0]], x0 = [0.3, -0.1];
  const {layout} = buildMpcQp({H: 3, x0, model: {A, B, c}, uMin: [-1], uMax: [1]});
  const v = [0.4, -0.7, 0.2]; let x = x0.slice();
  for (let k = 0; k <= 3; k++) {
    const pred = layout.M[k].map((row, i) => row.reduce((s, a, j) => s + a * v[j], 0) + layout.n[k][i]);
    close(pred[0], x[0], 1e-12, `p${k}`); close(pred[1], x[1], 1e-12, `v${k}`);
    if (k < 3) x = [x[0] + x[1] + 0.5 * v[k] + c[k][0], x[1] + v[k] + c[k][1]];
  }
});

test('double integrator: closed-loop MPC respects input and (soft) state bounds and reaches the target', () => {
  const A = [[1, 1], [0, 1]], B = [[0.5], [1]];
  let x = [0, 0], maxV = -Infinity, maxU = 0, warm = null;
  for (let t = 0; t < 40; t++) {
    const spec = {H: 10, x0: x, model: {A, B, c: [0, 0]}, uMin: [-0.5], uMax: [0.5], R: [0.01], S: [0.01], uPrev: [0],
      terms: Array.from({length: 10}, (_, j) => ({k: j + 1, cx: [1, 0], ref: 10, weight: 1})).concat([{k: 10, cx: [0, 1], ref: 0, weight: 10}]),
      soft: Array.from({length: 10}, (_, j) => ({group: 'v', k: j + 1, cx: [0, 1], sense: '<=', bound: 1, scale: 1, linear: 1e4, quad: 1e2}))};
    const r = solveMpc(spec, {...QP, warm});
    assert.equal(r.status, 'solved'); warm = r.warm;
    const u = r.U[0][0]; maxU = Math.max(maxU, Math.abs(u));
    x = [x[0] + x[1] + 0.5 * u, x[1] + u]; maxV = Math.max(maxV, x[1]);
  }
  assert.ok(maxU <= 0.5 + 1e-6, `|u| ≤ 0.5 (max ${maxU})`);
  assert.ok(maxV <= 1 + 1e-4, `v ≤ 1 (max ${maxV})`);
  close(x[0], 10, 1e-2, 'position reaches the target'); close(x[1], 0, 1e-2, 'velocity settles');
});

test('H = 1 with no active constraints: action equals the unconstrained analytic minimizer', () => {
  // x1 = A x0 + B u + c; cost w(cx·x1 − ref)² + R u² + S(u − uPrev)²  ⇒  u* = (w g (ref − a) + S uPrev)/(w g² + R + S),
  // g = cx·B, a = cx·(A x0 + c).
  const A = [[0.8, 0.2], [0, 0.9]], B = [[0.4], [1.0]], c = [0.05, -0.1], x0 = [1, 2], cx = [1, 0.5];
  const w = 3, R = 0.2, S = 0.5, uPrev = 0.3, ref = 4;
  const g = cx[0] * B[0][0] + cx[1] * B[1][0];
  const ax = A.map((r, i) => r[0] * x0[0] + r[1] * x0[1] + c[i]), a = cx[0] * ax[0] + cx[1] * ax[1];
  const uStar = (w * g * (ref - a) + S * uPrev) / (w * g * g + R + S);
  const r = solveMpc({H: 1, x0, model: {A, B, c}, uMin: [-10], uMax: [10], R: [R], S: [S], uPrev: [uPrev],
    terms: [{k: 1, cx, ref, weight: w}],
    soft: [{group: 'loose', k: 1, cx: [1, 0], sense: '<=', bound: 100, scale: 1, linear: 1e4}]},
    // Absolute tolerance only: ε_rel·‖q‖∞ would include the 1e4 slack price and loosen the dual test.
    {qp: {epsAbs: 1e-10, epsRel: 0, maxIter: 100000}});
  assert.equal(r.status, 'solved');
  close(r.U[0][0], uStar, 1e-6, 'u*');
  assert.ok(r.rows[0].slack < 1e-9 && r.rows[0].dual < 1e-6, 'constraint inactive');
});

test('a predicted constraint violation changes the plan to satisfy it with zero slack (feasible case)', () => {
  // Scalar integrator x⁺ = x + u, |u| ≤ 2, track x → 5. With x ≤ 3 imposed, the plan stops at 3 (feasible), slack 0.
  const base = {H: 6, x0: [0], model: {A: [[1]], B: [[1]], c: [0]}, uMin: [-2], uMax: [2], R: [0.01],
    terms: Array.from({length: 6}, (_, j) => ({k: j + 1, cx: [1], ref: 5, weight: 1}))};
  const free = solveMpc(base, QP);
  assert.ok(Math.max(...free.X.map(x => x[0])) > 4.5, 'unconstrained plan goes past 3');
  const soft = Array.from({length: 6}, (_, j) => ({group: 'cap', k: j + 1, cx: [1], sense: '<=', bound: 3, scale: 1, linear: 1e4, quad: 1e2}));
  const con = solveMpc({...base, soft}, QP);
  assert.equal(con.status, 'solved');
  assert.ok(Math.max(...con.X.map(x => x[0])) <= 3 + 1e-6, 'constrained plan respects x ≤ 3');
  assert.ok(con.rows.every(r => r.slack < 1e-7), 'no slack used');
  assert.ok(con.rows.some(r => r.dual > 1e-3), 'the constraint is active (positive dual)');
  // Infeasible case: x ≤ −5 cannot be reached within the input bounds at k = 1, so slack is used there.
  const inf = solveMpc({...base, soft: [{group: 'cap', k: 1, cx: [1], sense: '<=', bound: -5, scale: 1, linear: 1e4}]}, QP);
  close(inf.U[0][0], -2, 1e-6, 'saturated input'); close(inf.rows[0].slack, 3, 1e-5, 'slack = 3');
});

test('STL robustness via the v2.1 monitor matches hand-computed values on two small signals', () => {
  const tr = vals => vals.map((s, t) => ({time: t, state: s}));
  // Signal 1: g = [1, 3, −2, 4] → G[0,3](g ≥ 0) = −2; F[0,2](g ≥ 2) at 0 = max(−1, 1, −4) = 1; at 1: max(1, −4, 2) = 2.
  const s1 = tr([1, 3, -2, 4].map(g => ({gO2: g})));
  close(evaluateFormula(s1, always(0, 3, predicate('gO2', '>=', 0)), 0).robustness, -2, 0);
  close(evaluateFormula(s1, eventually(0, 2, predicate('gO2', '>=', 2)), 0).robustness, 1, 0);
  close(evaluateFormula(s1, eventually(0, 2, predicate('gO2', '>=', 2)), 1).robustness, 2, 0);
  // Signal 2: T = [37.2, 37.8, 37.4, 37.0]; band [36.5, 37.5]: per-sample min(37.5 − T, T − 36.5) = 0.3, −0.3, 0.1, 0.5.
  const s2 = tr([37.2, 37.8, 37.4, 37.0].map(T => ({temperature: T})));
  const band = and(predicate('temperature', '<=', 37.5), predicate('temperature', '>=', 36.5));
  close(evaluateFormula(s2, eventually(0, 3, band), 0).robustness, 0.5, 1e-12);
  close(evaluateFormula(s2, always(0, 3, band), 0).robustness, -0.3, 1e-12);
  close(evaluateFormula(s2, always(0, 3, predicate('temperature', '<=', 39)), 0).robustness, 1.2, 1e-12);
  // The engine's S2/S3/S5 formulas (thin wrapper stlSpecs) on a 3 s custom scenario.
  const sc = {tEnd: 3, tExerciseEnd: null};
  const specs = stlSpecs(sc), s3 = tr([0.9, 0.55, 0.7, 0.6].map((q, i) => ({qKidneyPhys: q, budgetMargin: [0.1, -0.02, 0, 0.3][i], temperature: 37})));
  close(evaluateFormula(s3, specs.S3.formula, 0).robustness, -0.05, 1e-12);  // min(q) − 0.6
  close(evaluateFormula(s3, specs.S5.formula, 0).robustness, -0.01, 1e-12);  // min(margin) + ε_S5 = −0.02 + 0.01
  close(evaluateFormula(s3, specs.S2.formula, 0).robustness, 2, 1e-12);
});
