import test from 'node:test';
import assert from 'node:assert/strict';
import {jacobian, linearizeStep, eigenvalues, symmetricEigenvalues} from '../v3/environment/linearize.js';
import {REST_STATE, PARAMS, STATE_KEYS, zeroActions, inputsAt} from '../v3/core/contract.js';
import {mulberry32} from '../v3/core/rng.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const sortRe = v => [...v].sort((a, b) => a - b);

test('finite-difference Jacobian matches the analytic derivative of a known function', () => {
  const f = ([x, y, z]) => [x * x * y, Math.sin(x) + Math.exp(y), x * y * z, Math.log(1 + z * z)];
  const df = ([x, y, z]) => [[2 * x * y, x * x, 0], [Math.cos(x), Math.exp(y), 0], [y * z, x * z, x * y], [0, 0, 2 * z / (1 + z * z)]];
  for (const p of [[0.3, -1.2, 2], [1.7, 0.4, -0.5], [-2, 1, 0.1]]) {
    const J = jacobian(f, p), A = df(p);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) close(J[i][j], A[i][j], 1e-8, `J[${i}][${j}]`);
  }
});

// Central-difference roundoff floor ≈ eps·|x+|/h ≈ 2.2e-16·37/1e-6 ≈ 1e-8, so FD entries are checked at 2e-8.
test('linearized v3 step at neutral rest: entries match hand-derived partial derivatives', () => {
  const lin = linearizeStep({...REST_STATE}, zeroActions(), {...PARAMS.qRest}, inputsAt(0, [], 'temperate'), 1);
  const ix = k => STATE_KEYS.indexOf(k), iu = k => lin.inputKeys.indexOf(k);
  close(lin.A[ix('qMuscle')][ix('qMuscle')], Math.exp(-0.1), 1e-8);
  // P: VO2 sits at its target, the kink of the asymmetric kinetics: the central difference averages e^(−1/35) and e^(−1/50).
  close(lin.A[ix('vo2Muscle')][ix('vo2Muscle')], (Math.exp(-1 / 35) + Math.exp(-1 / 50)) / 2, 1e-8);
  // P: HR is an exact lag (τ_HR = 60 s) toward HR_target; ∂/∂W = (1 − e^(−1/60))·3·100/70.
  close(lin.A[ix('heartRate')][ix('heartRate')], Math.exp(-1 / 60), 1e-8);
  close(lin.A[ix('heartRate')][ix('waterDeficit')], (1 - Math.exp(-1 / 60)) * 300 / 70, 1e-8);
  close(lin.A[ix('temperature')][ix('temperature')], 1 - PARAMS.kSkin * 0.4 / PARAMS.Cbody, 2e-8);
  // ∂T+/∂Q_s = −kSkin·(T − A)/C per s = −13.33·15/245000 (no fallback at rest).
  close(lin.A[ix('temperature')][ix('qSkin')], -PARAMS.kSkin * 15 / PARAMS.Cbody, 2e-8);
  close(lin.B[ix('heartRate')][iu('cardiac')], (1 - Math.exp(-1 / 60)) * 18, 1e-8);
  close(lin.B[ix('heartRate')][iu('autonomicDrive')], 0, 1e-12); // D1: inert slot
  close(lin.B[ix('qMuscle')][iu('Qcmd_m')], 1 - Math.exp(-0.1), 1e-8);
  close(lin.B[ix('waterDeficit')][iu('retention')], -PARAMS.u0 / 60, 2e-8); // P: retention lowers urine, so W falls
  for (let i = 0; i < STATE_KEYS.length; i++) close(lin.f0[i], lin.x0[i], 1e-14, `rest fixed point ${STATE_KEYS[i]}`);
});

test('eigenvalues of known small matrices', () => {
  const ev = eigenvalues([[0, -1], [1, 0]]);
  close(ev[0].re, 0, 1e-14); close(Math.abs(ev[0].im), 1, 1e-14); close(ev[0].im, -ev[1].im, 0);
  // Companion matrix of (x−1)(x−2)(x−3)(x−4)
  const c = eigenvalues([[10, -35, 50, -24], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]);
  [1, 2, 3, 4].forEach((v, i) => { close(c[i].re, v, 1e-9); close(c[i].im, 0, 0); });
  // Rotation by 0.3 rad ⊕ 1
  const s = Math.sin(0.3), co = Math.cos(0.3), r = eigenvalues([[co, -s, 0], [s, co, 0], [0, 0, 1]]);
  close(r[0].re, co, 1e-14); close(Math.abs(r[0].im), s, 1e-14); close(r[2].re, 1, 1e-14);
  // Defective Jordan block and triangular matrix
  const j = eigenvalues([[2, 1], [0, 2]]); close(j[0].re, 2, 1e-8); close(j[1].re, 2, 1e-8);
  const t = eigenvalues([[3, 5, -1, 2], [0, -1, 4, 0], [0, 0, 0.5, 7], [0, 0, 0, 9]]);
  [-1, 0.5, 3, 9].forEach((v, i) => close(t[i].re, v, 1e-12));
});

const laplacian = (n, edges) => { const L = Array.from({length: n}, () => new Array(n).fill(0)); for (const [a, b] of edges) { L[a][b] -= 1; L[b][a] -= 1; L[a][a] += 1; L[b][b] += 1; } return L; };

test('graph Laplacians: Jacobi and Francis QR agree with closed-form spectra (λ2 for M3)', () => {
  const n = 6;
  const path = laplacian(n, [...Array(n - 1).keys()].map(i => [i, i + 1]));
  const cycle = laplacian(5, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 0]]);
  const full = laplacian(5, [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [1, 3], [1, 4], [2, 3], [2, 4], [3, 4]]);
  const twoComp = laplacian(5, [[0, 1], [3, 4]]); // contract original_sym: {resp,cardio},{renal,nervous},{metabolic}
  const cases = [
    [path, sortRe([...Array(n).keys()].map(k => 2 - 2 * Math.cos(k * Math.PI / n)))],
    [cycle, sortRe([...Array(5).keys()].map(k => 2 - 2 * Math.cos(2 * Math.PI * k / 5)))],
    [full, [0, 5, 5, 5, 5]],
    [twoComp, [0, 0, 0, 2, 2]],
  ];
  for (const [L, expected] of cases) {
    const sym = symmetricEigenvalues(L), gen = eigenvalues(L);
    expected.forEach((v, i) => { close(sym[i], v, 1e-12, 'jacobi'); close(gen[i].re, v, 1e-10, 'hqr'); close(gen[i].im, 0, 1e-10); });
  }
});

test('random matrices: eigenvalues satisfy trace and trace(A²) invariants; symmetric solvers agree', () => {
  const u = mulberry32(5);
  for (let rep = 0; rep < 30; rep++) {
    const n = 2 + (rep % 12);
    const A = Array.from({length: n}, () => Array.from({length: n}, () => 2 * u() - 1));
    const ev = eigenvalues(A);
    const tr = A.reduce((s, r, i) => s + r[i], 0);
    let tr2 = 0; for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) tr2 += A[i][k] * A[k][i];
    close(ev.reduce((s, e) => s + e.re, 0), tr, 1e-10, 'trace'); close(ev.reduce((s, e) => s + e.im, 0), 0, 1e-10, 'imag sum');
    close(ev.reduce((s, e) => s + e.re * e.re - e.im * e.im, 0), tr2, 1e-9, 'trace A²');
    const S = A.map((r, i) => r.map((v, j) => (v + A[j][i]) / 2));
    const js = symmetricEigenvalues(S), gs = eigenvalues(S);
    js.forEach((v, i) => close(gs[i].re, v, 1e-10, 'sym'));
  }
});
