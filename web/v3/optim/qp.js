// Dense OSQP-style ADMM solver for convex quadratic programs (M5; contract §8). Dependency-free.
//
//   minimize ½ xᵀPx + qᵀx   subject to   l ≤ Ax ≤ u        (P symmetric positive semidefinite, l_i may be −∞, u_i +∞)
//
// Algorithm: Stellato, Banjac, Goulart, Bemporad, Boyd, "OSQP: an operator splitting solver for quadratic programs",
// Math. Prog. Comp. 12 (2020), Algorithm 1, with the reduced (positive definite) linear system:
//   (P + σI + AᵀRA) x̃ = σx^k − q + Aᵀ(R z^k − y^k),   z̃ = A x̃                     (R = diag(ρ_i))
//   x^{k+1} = α x̃ + (1−α) x^k
//   z^{k+1} = Π_[l,u]( α z̃ + (1−α) z^k + R⁻¹ y^k )
//   y^{k+1} = y^k + R( α z̃ + (1−α) z^k − z^{k+1} )
// The matrix K = P + σI + AᵀRA is factored once per ρ by our own dense Cholesky (σ > 0 makes it positive definite).
// Per-row ρ as in OSQP: equality rows (u − l < 1e-4) get eqScale·ρ, free rows (l = −∞, u = +∞) get rhoMin.
// Termination (OSQP §3.4): r_prim = ‖Ax − z‖∞ ≤ ε_abs + ε_rel·max(‖Ax‖∞, ‖z‖∞) and
//   r_dual = ‖Px + q + Aᵀy‖∞ ≤ ε_abs + ε_rel·max(‖Px‖∞, ‖Aᵀy‖∞, ‖q‖∞).
// Infeasibility certificates (OSQP §3.4) from δy = y^{k+1} − y^k and δx = x^{k+1} − x^k:
//   primal infeasible: ‖Aᵀδy‖∞ ≤ ε_pinf‖δy‖∞ and uᵀ(δy)₊ + lᵀ(δy)₋ < −ε_pinf‖δy‖∞;
//   dual infeasible:   ‖Pδx‖∞ ≤ ε_dinf‖δx‖∞, qᵀδx < −ε_dinf‖δx‖∞ and (Aδx)_i ∈ [−ε,ε]·‖δx‖∞ for finite bounds,
//                      ≥ −ε‖δx‖∞ if only l_i is finite, ≤ ε‖δx‖∞ if only u_i is finite.
// Optional ρ adaptation (OSQP §5.2): ρ ← ρ·sqrt((r_prim/max(‖Ax‖,‖z‖)) / (r_dual/max(‖Px‖,‖Aᵀy‖,‖q‖))), refactor
// when the change exceeds a factor `adaptiveRhoTolerance`.
// Problem scaling (OSQP §5.1, `scaling` iterations; 0 = off): modified Ruiz equilibration of the KKT matrix
// [P Aᵀ; A 0] with variable scaling D, constraint scaling E and cost scaling c (each norm clamped to [1e-4, 1e4]):
//   P̄ = c·DPD, q̄ = c·Dq, Ā = EAD, l̄ = El, ū = Eu;   x = D x̄, z = E⁻¹ z̄, y = E ȳ / c.
// The iteration runs on the scaled problem; termination and infeasibility tests use the UNSCALED x, z, y (and δx, δy)
// against the original data, so tolerances keep their meaning.
// Status: 'solved' | 'max_iter' | 'primal_infeasible' | 'dual_infeasible'.

export const QP_DEFAULTS = Object.freeze({
  rho: 0.1, sigma: 1e-6, alpha: 1.6, epsAbs: 1e-6, epsRel: 1e-6, epsPinf: 1e-7, epsDinf: 1e-7, maxIter: 10000,
  adaptiveRho: true, adaptiveRhoInterval: 25, adaptiveRhoTolerance: 5, rhoMin: 1e-6, rhoMax: 1e6, eqScale: 1e3,
  scaling: 0, // Ruiz passes; off by default (M5 time-boxed check: no net speed-up on the R3 QPs, see V3_PROGRESS M5)
});

const clampNorm = v => Math.min(1e4, Math.max(1e-4, v));
const normInfArr = v => v.reduce((mx, x) => Math.max(mx, Math.abs(x)), 0);
// Modified Ruiz equilibration (OSQP §5.1). Returns scaled data and the scalings D (n), E (m) and c.
export function ruizScale({P, q, A, l, u}, iterations) {
  const n = q.length, m = A.length;
  let Ps = P.map(r => r.slice()), qs = q.slice(), As = A.map(r => r.slice()), c = 1;
  const D = new Array(n).fill(1), E = new Array(m).fill(1);
  for (let it = 0; it < iterations; it++) {
    const d = new Array(n), e = new Array(m);
    for (let j = 0; j < n; j++) { let nm = 0; for (let i = 0; i < n; i++) nm = Math.max(nm, Math.abs(Ps[i][j])); for (let r = 0; r < m; r++) nm = Math.max(nm, Math.abs(As[r][j])); d[j] = 1 / Math.sqrt(clampNorm(nm)); }
    for (let r = 0; r < m; r++) { let nm = 0; for (let j = 0; j < n; j++) nm = Math.max(nm, Math.abs(As[r][j])); e[r] = 1 / Math.sqrt(clampNorm(nm)); }
    Ps = Ps.map((row, i) => row.map((v, j) => d[i] * v * d[j])); qs = qs.map((v, i) => d[i] * v);
    As = As.map((row, r) => row.map((v, j) => e[r] * v * d[j]));
    for (let j = 0; j < n; j++) D[j] *= d[j];
    for (let r = 0; r < m; r++) E[r] *= e[r];
    // Cost scaling: γ = 1/max(mean column ∞-norm of P̄, ‖q̄‖∞).
    let meanCol = 0;
    for (let j = 0; j < n; j++) { let nm = 0; for (let i = 0; i < n; i++) nm = Math.max(nm, Math.abs(Ps[i][j])); meanCol += nm / n; }
    const gamma = 1 / clampNorm(Math.max(meanCol, normInfArr(qs)));
    Ps = Ps.map(row => row.map(v => v * gamma)); qs = qs.map(v => v * gamma); c *= gamma;
  }
  return {P: Ps, q: qs, A: As, l: l.map((v, r) => v * E[r]), u: u.map((v, r) => v * E[r]), D, E, c};
}

// ---------- dense linear algebra ----------

// Cholesky factor L (lower triangular) of a symmetric positive definite matrix M = L·Lᵀ. Throws if not PD.
export function cholesky(M) {
  const n = M.length, L = Array.from({length: n}, () => new Float64Array(n));
  for (let j = 0; j < n; j++) {
    let d = M[j][j];
    for (let k = 0; k < j; k++) d -= L[j][k] * L[j][k];
    if (!(d > 0)) throw new Error(`Matrix is not positive definite (pivot ${j}: ${d})`);
    const ljj = Math.sqrt(d); L[j][j] = ljj;
    for (let i = j + 1; i < n; i++) {
      let s = M[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      L[i][j] = s / ljj;
    }
  }
  return L;
}

// Solve L·Lᵀ x = b given the Cholesky factor L.
export function choleskySolve(L, b) {
  const n = L.length, y = new Float64Array(n), x = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k]; x[i] = s / L[i][i]; }
  return x;
}

const matVec = (M, v) => { const out = new Float64Array(M.length); for (let i = 0; i < M.length; i++) { let s = 0; const r = M[i]; for (let j = 0; j < v.length; j++) s += r[j] * v[j]; out[i] = s; } return out; };
const matTVec = (M, v, n) => { const out = new Float64Array(n); for (let i = 0; i < M.length; i++) { const r = M[i], vi = v[i]; if (vi !== 0) for (let j = 0; j < n; j++) out[j] += r[j] * vi; } return out; };
const normInf = v => { let m = 0; for (let i = 0; i < v.length; i++) { const a = Math.abs(v[i]); if (a > m) m = a; } return m; };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

function validate({P, q, A, l, u}) {
  const n = q.length, m = A.length;
  if (!(n > 0) || P.length !== n || P.some(r => r.length !== n)) throw new Error('QP: P must be n×n with n = q.length');
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (Math.abs(P[i][j] - P[j][i]) > 1e-9 * (1 + Math.abs(P[i][j]))) throw new Error('QP: P must be symmetric');
  if (A.some(r => r.length !== n) || l.length !== m || u.length !== m) throw new Error('QP: A must be m×n and l, u of length m');
  for (let i = 0; i < m; i++) if (!(l[i] <= u[i]) || Number.isNaN(l[i]) || Number.isNaN(u[i])) throw new Error(`QP: need l ≤ u (row ${i})`);
  if ([...q, ...P.flat(), ...A.flat()].some(v => !Number.isFinite(v))) throw new Error('QP: P, q, A must be finite');
}

// Solve the QP. Options: QP_DEFAULTS plus warm = {x, y} (warm start; z is set to A·x).
export function solveQP(problem, options = {}) {
  validate(problem);
  const o = {...QP_DEFAULTS, ...options};
  const {P: P0, q: q0, A: A0, l: l0, u: u0} = problem, n = q0.length, m = A0.length;
  // Scaled data (identity scaling when o.scaling = 0); the ADMM iteration runs on these.
  const sc = o.scaling > 0 ? ruizScale(problem, o.scaling) : {...problem, D: new Array(n).fill(1), E: new Array(m).fill(1), c: 1};
  const {P, q, A, l, u, D, E, c: cScale} = sc;
  const isEq = i => u[i] - l[i] < 1e-4, isFree = i => l[i] === -Infinity && u[i] === Infinity;
  const rhoVecOf = rho => Float64Array.from({length: m}, (_, i) => isFree(i) ? o.rhoMin : isEq(i) ? Math.min(o.rhoMax, o.eqScale * rho) : rho);
  let rho = o.rho, rhoVec = rhoVecOf(rho), factorizations = 0;
  const factor = () => {
    const K = P.map(r => Float64Array.from(r));
    for (let i = 0; i < n; i++) K[i][i] += o.sigma;
    for (let r = 0; r < m; r++) { const a = A[r], rr = rhoVec[r]; for (let i = 0; i < n; i++) if (a[i] !== 0) for (let j = 0; j < n; j++) K[i][j] += rr * a[i] * a[j]; }
    factorizations++;
    return cholesky(K);
  };
  let L = factor();
  const clip = (v, i) => Math.min(u[i], Math.max(l[i], v));
  // Warm start in scaled variables: x̄ = D⁻¹x, ȳ = c·E⁻¹y.
  let x = Float64Array.from(o.warm?.x?.length === n ? o.warm.x.map((v, i) => v / D[i]) : new Array(n).fill(0));
  let y = Float64Array.from(o.warm?.y?.length === m ? o.warm.y.map((v, i) => v * cScale / E[i]) : new Array(m).fill(0));
  // Unscaled views used by every test (x = Dx̄, z = E⁻¹z̄, y = Eȳ/c).
  const unX = v => v.map((t, i) => t * D[i]), unZ = v => v.map((t, i) => t / E[i]), unY = v => v.map((t, i) => t * E[i] / cScale);
  let z = matVec(A, x); for (let i = 0; i < m; i++) z[i] = clip(z[i], i);
  let status = 'max_iter', k = 0, rPrim = Infinity, rDual = Infinity;
  for (k = 1; k <= o.maxIter; k++) {
    const w = new Float64Array(m); for (let i = 0; i < m; i++) w[i] = rhoVec[i] * z[i] - y[i];
    const At = matTVec(A, w, n), rhs = new Float64Array(n);
    for (let i = 0; i < n; i++) rhs[i] = o.sigma * x[i] - q[i] + At[i];
    const xt = choleskySolve(L, rhs), zt = matVec(A, xt);
    const xn = new Float64Array(n), zn = new Float64Array(m), yn = new Float64Array(m);
    for (let i = 0; i < n; i++) xn[i] = o.alpha * xt[i] + (1 - o.alpha) * x[i];
    for (let i = 0; i < m; i++) {
      const zr = o.alpha * zt[i] + (1 - o.alpha) * z[i];
      zn[i] = clip(zr + y[i] / rhoVec[i], i);
      yn[i] = y[i] + rhoVec[i] * (zr - zn[i]);
    }
    const dxS = xn.map((v, i) => v - x[i]), dyS = yn.map((v, i) => v - y[i]);
    x = xn; z = zn; y = yn;
    // Residuals and termination on the unscaled problem.
    const xu = unX(x), zu = unZ(z), yu = unY(y), dx = unX(dxS), dy = unY(dyS);
    const Ax = matVec(A0, xu), Px = matVec(P0, xu), Aty = matTVec(A0, yu, n);
    rPrim = m ? normInf(Ax.map((v, i) => v - zu[i])) : 0;
    rDual = normInf(Px.map((v, i) => v + q0[i] + Aty[i]));
    const epsP = o.epsAbs + o.epsRel * Math.max(normInf(Ax), normInf(zu));
    const epsD = o.epsAbs + o.epsRel * Math.max(normInf(Px), normInf(Aty), normInf(q0));
    if (rPrim <= epsP && rDual <= epsD) { status = 'solved'; break; }
    // Primal infeasibility certificate.
    const ndy = normInf(dy);
    if (m && ndy > 1e-12) {
      let ok = normInf(matTVec(A0, dy, n)) <= o.epsPinf * ndy, s = 0;
      for (let i = 0; ok && i < m; i++) {
        if (u0[i] < Infinity) s += u0[i] * Math.max(dy[i], 0); else if (dy[i] > o.epsPinf * ndy) ok = false;
        if (l0[i] > -Infinity) s += l0[i] * Math.min(dy[i], 0); else if (dy[i] < -o.epsPinf * ndy) ok = false;
      }
      if (ok && s < -o.epsPinf * ndy) { status = 'primal_infeasible'; break; }
    }
    // Dual infeasibility certificate.
    const ndx = normInf(dx);
    if (ndx > 1e-12) {
      const tol = o.epsDinf * ndx;
      let ok = normInf(matVec(P0, dx)) <= tol && dot(q0, dx) < -tol;
      if (ok) { const Adx = matVec(A0, dx); for (let i = 0; ok && i < m; i++) {
        if (u0[i] === Infinity && l0[i] > -Infinity) ok = Adx[i] >= -tol;
        else if (l0[i] === -Infinity && u0[i] < Infinity) ok = Adx[i] <= tol;
        else if (l0[i] > -Infinity && u0[i] < Infinity) ok = Math.abs(Adx[i]) <= tol;
      } }
      if (ok) { status = 'dual_infeasible'; break; }
    }
    // ρ adaptation.
    if (o.adaptiveRho && m && k % o.adaptiveRhoInterval === 0) {
      // On the scaled problem, as OSQP.
      const Axs = matVec(A, x), Pxs = matVec(P, x), Atys = matTVec(A, y, n);
      const pnum = normInf(Axs.map((v, i) => v - z[i])), dnum = normInf(Pxs.map((v, i) => v + q[i] + Atys[i]));
      const pn = pnum / Math.max(normInf(Axs), normInf(z), 1e-10), dn = dnum / Math.max(normInf(Pxs), normInf(Atys), normInf(q), 1e-10);
      const rhoNew = Math.min(o.rhoMax, Math.max(o.rhoMin, rho * Math.sqrt(pn / Math.max(dn, 1e-30))));
      if (rhoNew > rho * o.adaptiveRhoTolerance || rhoNew < rho / o.adaptiveRhoTolerance) { rho = rhoNew; rhoVec = rhoVecOf(rho); L = factor(); }
    }
  }
  const iterations = Math.min(k, o.maxIter);
  const xu = unX(x), Px = matVec(P0, xu);
  return {status, x: [...xu], y: [...unY(y)], z: [...unZ(z)], iterations, primalResidual: rPrim, dualResidual: rDual, rho, factorizations,
    objective: 0.5 * dot(xu, Px) + dot(q0, xu)};
}
