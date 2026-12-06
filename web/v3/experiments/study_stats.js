// Summary statistics over seeds (M7): mean, sample std (n − 1), 95 % CI from the t-distribution.
// The t quantile is computed numerically (regularized incomplete beta by continued fraction, then bisection); tested
// against tabulated values.

function logGamma(x) { // Lanczos (g = 7, n = 9)
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1; let a = c[0]; const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
function betacf(a, b, x) {
  const EPS = 1e-15, FPMIN = 1e-300; let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
export function incompleteBeta(a, b, x) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
// Student-t CDF for df degrees of freedom.
export function tCdf(t, df) {
  const p = 0.5 * incompleteBeta(df / 2, 0.5, df / (df + t * t));
  return t >= 0 ? 1 - p : p;
}
// Quantile t_{p, df} (p in (0.5, 1)) by bisection.
export function tQuantile(p, df) {
  let lo = 0, hi = 1e3;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (tCdf(mid, df) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

// Stats over the finite (non-null) values. n counts them; nMissing the null/NaN ones.
export function describe(values) {
  const v = values.filter(x => x !== null && x !== undefined && Number.isFinite(x)), n = v.length;
  const out = {n, nMissing: values.length - n, mean: null, std: null, ci95: null, halfWidth95: null, min: null, max: null};
  if (!n) return out;
  const mean = v.reduce((s, x) => s + x, 0) / n;
  Object.assign(out, {mean, min: Math.min(...v), max: Math.max(...v)});
  if (n >= 2) {
    const std = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)), hw = tQuantile(0.975, n - 1) * std / Math.sqrt(n);
    Object.assign(out, {std, halfWidth95: hw, ci95: [mean - hw, mean + hw]});
  }
  return out;
}
