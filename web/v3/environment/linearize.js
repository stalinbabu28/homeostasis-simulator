// Numerical linearization of the v3 one-step map and small dense eigenvalue solvers (no dependencies).
import {STATE_KEYS, ACTION_KEYS, FLOWS} from '../core/contract.js';
import {eulerStep} from './dynamics.js';

// Central-difference Jacobian of f: R^n -> R^m at x. Step h_j = relStep·max(1, |x_j|).
export function jacobian(f, x, {relStep = 1e-6} = {}) {
  const fx = f(x), m = fx.length, n = x.length;
  const J = Array.from({length: m}, () => new Array(n).fill(0));
  for (let j = 0; j < n; j++) {
    const h = relStep * Math.max(1, Math.abs(x[j]));
    const xp = x.slice(), xm = x.slice(); xp[j] += h; xm[j] -= h;
    const fp = f(xp), fm = f(xm);
    for (let i = 0; i < m; i++) J[i][j] = (fp[i] - fm[i]) / (2 * h);
  }
  return J;
}

// Input vector u = [actions (ACTION_KEYS order), Qcmd m, s, k].
export const INPUT_KEYS = Object.freeze([...ACTION_KEYS, ...FLOWS.map(i => `Qcmd_${i}`)]);
const toState = x => Object.fromEntries(STATE_KEYS.map((k, i) => [k, x[i]]));
const toInput = u => ({actions: Object.fromEntries(ACTION_KEYS.map((k, i) => [k, u[i]])), Qcmd: {m: u[ACTION_KEYS.length], s: u[ACTION_KEYS.length + 1], k: u[ACTION_KEYS.length + 2]}});

// Linearize x+ = f(x, u) (unclipped explicit-Euler step, noise-free) at (x0, u0) with exogenous inputs inp.
// Returns {A, B, f0, stateKeys, inputKeys}. Actions are NOT clamped here (the prediction model ignores bounds, §8).
// opts.fallback = false linearizes the map without the §2.4 flow fallback (MPC prediction model, M5).
export function linearizeStep(state0, actions0, Qcmd0, inp, dt = 1, {fallback = true, ...opts} = {}) {
  const x0 = STATE_KEYS.map(k => state0[k]);
  const u0 = [...ACTION_KEYS.map(k => actions0[k] ?? 0), ...FLOWS.map(i => Qcmd0[i])];
  const step = (x, u) => { const {actions, Qcmd} = toInput(u); const {next} = eulerStep(toState(x), actions, Qcmd, inp, dt, {clip: false, fallback}); return STATE_KEYS.map(k => next[k]); };
  const A = jacobian(x => step(x, u0), x0, opts);
  const B = jacobian(u => step(x0, u), u0, opts);
  return {A, B, f0: step(x0, u0), x0, u0, stateKeys: STATE_KEYS, inputKeys: INPUT_KEYS};
}

// ---------- Eigenvalues ----------

// Symmetric matrices: cyclic Jacobi rotations. Accurate to ~machine precision; returns ascending real eigenvalues.
export function symmetricEigenvalues(M, {tol = 1e-14, maxSweeps = 100} = {}) {
  const n = M.length, a = M.map(r => r.slice());
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (Math.abs(a[i][j] - a[j][i]) > 1e-12 * (1 + Math.abs(a[i][j]))) throw new Error('Matrix is not symmetric');
  const off = () => { let s = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) s += a[i][j] ** 2; return s; };
  const frob = Math.sqrt(a.flat().reduce((s, v) => s + v * v, 0)) || 1;
  for (let sweep = 0; sweep < maxSweeps && Math.sqrt(off()) > tol * frob; sweep++) {
    for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
      if (a[p][q] === 0) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { // rotate columns p,q
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) { // rotate rows p,q
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
    }
  }
  return a.map((r, i) => r[i]).sort((x, y) => x - y);
}

// General real matrices: Hessenberg reduction (Gaussian elimination with pivoting) followed by
// Francis double-shift QR (after Numerical Recipes, 3rd ed., `elmhes`/`hqr`). Returns [{re, im}].
function toHessenberg(M) {
  const n = M.length, a = M.map(r => r.slice());
  for (let m = 1; m < n - 1; m++) {
    let x = 0, i = m;
    for (let j = m; j < n; j++) if (Math.abs(a[j][m - 1]) > Math.abs(x)) { x = a[j][m - 1]; i = j; }
    if (i !== m) {
      for (let j = m - 1; j < n; j++) [a[i][j], a[m][j]] = [a[m][j], a[i][j]];
      for (let j = 0; j < n; j++) [a[j][i], a[j][m]] = [a[j][m], a[j][i]];
    }
    if (x !== 0) for (i = m + 1; i < n; i++) {
      let y = a[i][m - 1];
      if (y !== 0) {
        y /= x; a[i][m - 1] = 0;
        for (let j = m; j < n; j++) a[i][j] -= y * a[m][j];
        for (let j = 0; j < n; j++) a[j][m] += y * a[j][i];
      }
    }
  }
  for (let i = 2; i < n; i++) for (let j = 0; j < i - 1; j++) a[i][j] = 0;
  return a;
}

function hqr(a) {
  const n = a.length, EPS = Number.EPSILON, wr = new Array(n).fill(0), wi = new Array(n).fill(0);
  let anorm = 0;
  for (let i = 0; i < n; i++) for (let j = Math.max(i - 1, 0); j < n; j++) anorm += Math.abs(a[i][j]);
  let nn = n - 1, t = 0;
  const sign = (x, y) => (y >= 0 ? Math.abs(x) : -Math.abs(x));
  while (nn >= 0) {
    let its = 0, l;
    do {
      for (l = nn; l > 0; l--) {
        let s = Math.abs(a[l - 1][l - 1]) + Math.abs(a[l][l]);
        if (s === 0) s = anorm;
        if (Math.abs(a[l][l - 1]) <= EPS * s) { a[l][l - 1] = 0; break; }
      }
      let x = a[nn][nn];
      if (l === nn) { wr[nn] = x + t; wi[nn] = 0; nn--; }
      else {
        let y = a[nn - 1][nn - 1], w = a[nn][nn - 1] * a[nn - 1][nn];
        if (l === nn - 1) {
          const p = 0.5 * (y - x), q = p * p + w; let z = Math.sqrt(Math.abs(q));
          x += t;
          if (q >= 0) {
            z = p + sign(z, p);
            wr[nn - 1] = wr[nn] = x + z;
            if (z !== 0) wr[nn] = x - w / z;
            wi[nn - 1] = wi[nn] = 0;
          } else {
            wr[nn - 1] = wr[nn] = x + p; wi[nn - 1] = -z; wi[nn] = z;
          }
          nn -= 2;
        } else {
          if (its === 60) throw new Error('Too many iterations in hqr');
          if (its === 10 || its === 20) { // exceptional shift
            t += x;
            for (let i = 0; i <= nn; i++) a[i][i] -= x;
            const s = Math.abs(a[nn][nn - 1]) + Math.abs(a[nn - 1][nn - 2]);
            y = x = 0.75 * s; w = -0.4375 * s * s;
          }
          ++its;
          let m, p, q, r, z, s;
          for (m = nn - 2; m >= l; m--) {
            z = a[m][m]; r = x - z; s = y - z;
            p = (r * s - w) / a[m + 1][m] + a[m][m + 1];
            q = a[m + 1][m + 1] - z - r - s;
            r = a[m + 2][m + 1];
            s = Math.abs(p) + Math.abs(q) + Math.abs(r);
            p /= s; q /= s; r /= s;
            if (m === l) break;
            const u = Math.abs(a[m][m - 1]) * (Math.abs(q) + Math.abs(r));
            const v = Math.abs(p) * (Math.abs(a[m - 1][m - 1]) + Math.abs(z) + Math.abs(a[m + 1][m + 1]));
            if (u <= EPS * v) break;
          }
          for (let i = m; i < nn - 1; i++) { a[i + 2][i] = 0; if (i !== m) a[i + 2][i - 1] = 0; }
          for (let k = m; k < nn; k++) {
            if (k !== m) {
              p = a[k][k - 1]; q = a[k + 1][k - 1]; r = 0;
              if (k + 1 !== nn) r = a[k + 2][k - 1];
              if ((x = Math.abs(p) + Math.abs(q) + Math.abs(r)) !== 0) { p /= x; q /= x; r /= x; }
            }
            if ((s = sign(Math.sqrt(p * p + q * q + r * r), p)) !== 0) {
              if (k === m) { if (l !== m) a[k][k - 1] = -a[k][k - 1]; }
              else a[k][k - 1] = -s * x;
              p += s; x = p / s; y = q / s; z = r / s; q /= p; r /= p;
              for (let j = k; j <= nn; j++) {
                p = a[k][j] + q * a[k + 1][j];
                if (k + 1 !== nn) { p += r * a[k + 2][j]; a[k + 2][j] -= p * z; }
                a[k + 1][j] -= p * y; a[k][j] -= p * x;
              }
              const mmin = nn < k + 3 ? nn : k + 3;
              for (let i = l; i <= mmin; i++) {
                p = x * a[i][k] + y * a[i][k + 1];
                if (k + 1 !== nn) { p += z * a[i][k + 2]; a[i][k + 2] -= p * r; }
                a[i][k + 1] -= p * q; a[i][k] -= p;
              }
            }
          }
        }
      }
    } while (l + 1 < nn);
  }
  return wr.map((re, i) => ({re, im: wi[i]}));
}

export function eigenvalues(M) {
  const n = M.length;
  if (!n || M.some(r => r.length !== n)) throw new Error('Matrix must be square and non-empty');
  if (M.flat().some(v => !Number.isFinite(v))) throw new Error('Matrix entries must be finite');
  if (n === 1) return [{re: M[0][0], im: 0}];
  return hqr(toHessenberg(M)).sort((p, q) => p.re - q.re || p.im - q.im);
}
