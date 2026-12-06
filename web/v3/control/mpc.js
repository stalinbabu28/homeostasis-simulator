// Generic condensed linear MPC with soft (slack) linear constraints, solved by the M5 QP solver (contract §8).
//
// Prediction model (affine, one step = Δ):   x_{k+1} = A x_k + B u_k + c_k,   k = 0 … H−1,   x_0 given.
// Decision vector v = [u_0 … u_{H−1} (scaled by uScale), s_1 … s_ns (slacks ≥ 0)]. States are eliminated
// (condensed form): x_k = M_k v + n_k with M_0 = 0, n_0 = x_0, M_{k+1} = A M_k + B E_k, n_{k+1} = A n_k + c_k.
//
// Cost (all quadratic terms are sums of squares, so the QP is convex):
//   Σ_k Σ_i R_i (u_{k,i} − uRef_i)²                         input effort
// + Σ_k Σ_i S_i (u_{k,i} − u_{k−1,i})²,  u_{−1} = uPrev    rate of change
// + Σ_terms weight·(cx·x_k + cu·u_k + c0 − ref)²           tracking of linear outputs at step k
// + Σ_soft (linear·s + quad·s²)                             slack penalty
// Soft rows (one slack each; `scale` normalizes the row so slacks and duals are in units of `scale`):
//   '>=':  (cx·x_k + cu·u_k + c0)/scale + s ≥ bound/scale        '<=':  (cx·x_k + cu·u_k + c0)/scale − s ≤ bound/scale
// Hard rows: input boxes uMin ≤ u_k ≤ uMax, s ≥ 0, and optional rate limits rateMin_i ≤ u_{k,i} − u_{k−1,i}
// (u_{−1} = uPrev; rateMin_i = −∞ or absent means no limit). Callers must keep the hard rows feasible.
// Row/term indexing: x_k for k ∈ 0…H, u_k for k ∈ 0…H−1 (cu must be zero when k = H). x_0 is a constant.
import {solveQP} from '../optim/qp.js';

const zeros = n => new Array(n).fill(0);
const matMul = (X, Y) => X.map(r => Y[0].map((_, j) => r.reduce((s, v, k) => s + v * Y[k][j], 0)));
const matVec = (X, v) => X.map(r => r.reduce((s, a, j) => s + a * v[j], 0));

// Compose an affine one-step model n times with the input held:  x⁺ = A x + B u + c  →  x⁺ⁿ = Aⁿ x + (Σ_j A^j B) u + Σ_j A^j c.
export function composeAffine({A, B, c}, n) {
  const nx = A.length;
  let Apow = A.map((r, i) => r.map((_, j) => (i === j ? 1 : 0)));  // A^0
  let Bn = B.map(r => r.map(() => 0)), cn = zeros(nx);
  for (let j = 0; j < n; j++) {
    const AB = matMul(Apow, B), Ac = matVec(Apow, c);
    Bn = Bn.map((r, i) => r.map((v, k) => v + AB[i][k])); cn = cn.map((v, i) => v + Ac[i]);
    Apow = matMul(A, Apow);
  }
  return {A: Apow, B: Bn, c: cn};
}

// Build the condensed QP. Returns {qp: {P, q, A, l, u}, layout} where layout lets the caller decode the solution.
export function buildMpcQp(spec) {
  const {H, x0, model, uMin, uMax} = spec, nx = x0.length, nu = uMin.length;
  const uScale = spec.uScale ?? new Array(nu).fill(1), soft = spec.soft ?? [], terms = spec.terms ?? [];
  const R = spec.R ?? zeros(nu), S = spec.S ?? zeros(nu), uRef = spec.uRef ?? zeros(nu), uPrev = spec.uPrev ?? zeros(nu);
  const ns = soft.length, nU = H * nu, nv = nU + ns;
  const cOf = k => Array.isArray(model.c[0]) ? model.c[k] : model.c;
  // u_{k,i} = uScale_i · v[k·nu + i]
  const uIdx = (k, i) => k * nu + i;
  const M = [Array.from({length: nx}, () => zeros(nv))], n = [x0.slice()];
  for (let k = 0; k < H; k++) {
    const Mk = M[k], Mn = Array.from({length: nx}, () => zeros(nv));
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nx; j++) { const a = model.A[i][j]; if (a !== 0) for (let v = 0; v < nv; v++) Mn[i][v] += a * Mk[j][v]; }
      for (let j = 0; j < nu; j++) Mn[i][uIdx(k, j)] += model.B[i][j] * uScale[j];
    }
    M.push(Mn);
    n.push(matVec(model.A, n[k]).map((v, i) => v + cOf(k)[i]));
  }
  // Linear expression a·v + b for cx·x_k + cu·u_k + c0.
  const expr = ({k, cx = null, cu = null, c0 = 0}) => {
    if (!(Number.isInteger(k) && k >= 0 && k <= H)) throw new Error(`MPC row step ${k} outside 0…${H}`);
    const a = zeros(nv); let b = c0;
    if (cx) for (let i = 0; i < nx; i++) if (cx[i]) { for (let v = 0; v < nv; v++) a[v] += cx[i] * M[k][i][v]; b += cx[i] * n[k][i]; }
    if (cu && cu.some(Boolean)) {
      if (k === H) throw new Error('MPC row: input coefficient at k = H');
      for (let i = 0; i < nu; i++) a[uIdx(k, i)] += cu[i] * uScale[i];
    }
    return {a, b};
  };
  const P = Array.from({length: nv}, () => zeros(nv)), q = zeros(nv);
  const addSquare = (a, b, w) => { // w·(a·v + b)²  →  P += 2w aaᵀ, q += 2w b a
    for (let i = 0; i < nv; i++) if (a[i]) { q[i] += 2 * w * b * a[i]; for (let j = 0; j < nv; j++) if (a[j]) P[i][j] += 2 * w * a[i] * a[j]; }
  };
  for (let k = 0; k < H; k++) for (let i = 0; i < nu; i++) {
    const a = zeros(nv); a[uIdx(k, i)] = uScale[i];
    if (R[i]) addSquare(a, -uRef[i], R[i]);
    if (S[i]) { const d = zeros(nv); d[uIdx(k, i)] = uScale[i]; let b = 0; if (k === 0) b = -uPrev[i]; else d[uIdx(k - 1, i)] = -uScale[i]; addSquare(d, b, S[i]); }
  }
  for (const t of terms) { const {a, b} = expr(t); addSquare(a, b - (t.ref ?? 0), t.weight); }
  const rowsA = [], l = [], u = [];
  for (let k = 0; k < H; k++) for (let i = 0; i < nu; i++) { const a = zeros(nv); a[uIdx(k, i)] = 1; rowsA.push(a); l.push(uMin[i] / uScale[i]); u.push(uMax[i] / uScale[i]); }
  const rateMin = spec.rateMin ?? [];
  for (let i = 0; i < nu; i++) if (Number.isFinite(rateMin[i])) for (let k = 0; k < H; k++) {
    // u_{k,i} − u_{k−1,i} ≥ rateMin_i  (scaled: v_k − v_{k−1} ≥ rateMin_i/uScale_i; k = 0 uses the constant uPrev)
    const a = zeros(nv); a[uIdx(k, i)] = 1; let lo = rateMin[i] / uScale[i];
    if (k === 0) lo += uPrev[i] / uScale[i]; else a[uIdx(k - 1, i)] = -1;
    rowsA.push(a); l.push(lo); u.push(Infinity);
  }
  const softRows = [];
  soft.forEach((r, j) => {
    const sv = nU + j; P[sv][sv] += 2 * (r.quad ?? 0); q[sv] += r.linear ?? 0;
    const a0 = zeros(nv); a0[sv] = 1; rowsA.push(a0); l.push(0); u.push(Infinity); // s ≥ 0
    const {a, b} = expr(r), sc = r.scale ?? 1, row = a.map(v => v / sc);
    if (r.sense === '>=') { row[sv] = 1; l.push((r.bound - b) / sc); u.push(Infinity); }
    else if (r.sense === '<=') { row[sv] = -1; l.push(-Infinity); u.push((r.bound - b) / sc); }
    else throw new Error(`Unknown soft-row sense ${r.sense}`);
    softRows.push({row: rowsA.length, a, b}); rowsA.push(row);
  });
  return {qp: {P, q, A: rowsA, l, u}, layout: {H, nx, nu, nU, ns, nv, M, n, uScale, softRows}};
}

// Solve the MPC problem. Returns the input plan U (H×nu, physical units), predicted states X (H+1 × nx), and per
// soft row {group, k, value, margin (≥ 0 means satisfied without slack, in physical units), slack, dual} (slack and
// dual are in units of the row scale).
export function solveMpc(spec, {qp: qpOptions = {}, warm = null} = {}) {
  const {qp, layout} = buildMpcQp(spec), {H, nu, nU, M, n, uScale, softRows} = layout;
  const t0 = performance.now();
  const sol = solveQP(qp, {...qpOptions, warm: warm && warm.x?.length === layout.nv && warm.y?.length === qp.A.length ? warm : null});
  const solveMs = performance.now() - t0;
  const v = sol.x;
  const U = Array.from({length: H}, (_, k) => Array.from({length: nu}, (_, i) => uScale[i] * v[k * nu + i]));
  const X = M.map((Mk, k) => Mk.map((row, i) => row.reduce((s, a, j) => s + a * v[j], 0) + n[k][i]));
  const rows = (spec.soft ?? []).map((r, j) => {
    const {row, a, b} = softRows[j], value = a.reduce((s, c, i) => s + c * v[i], 0) + b;
    return {group: r.group, k: r.k, value, margin: r.sense === '>=' ? value - r.bound : r.bound - value, scale: r.scale ?? 1,
      slack: Math.max(0, v[nU + j]), dual: Math.abs(sol.y[row])};
  });
  return {status: sol.status, iterations: sol.iterations, solveMs, U, X, rows, objective: sol.objective, warm: {x: sol.x, y: sol.y}};
}
