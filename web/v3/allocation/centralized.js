// Centralized exact allocation (contract §7.2): KKT water-filling with exact breakpoint search.
//   minimize Σ_i w_i (Q_i − r_i)²  s.t.  Σ_i Q_i ≤ B_a,  q_min_i ≤ Q_i ≤ q_max_i
// Requests are first bounded to [q_min, q_max]. Then Q_i(λ) = clip(r_i − λ/(2 w_i), q_min_i, r_i), λ ≥ 0.
// This is a centralized benchmark with full information; it is not a distributed algorithm.
// Keys are taken from `requests`, so the solver works for any flow set (used with {m,s,k}).

export function allocateCentralized({requests, weights, budget, qMin, qMax}) {
  const keys = Object.keys(requests);
  const r = {}, w = {};
  for (const i of keys) {
    if (!(qMin[i] <= qMax[i])) throw new Error(`Invalid bounds for ${i}`);
    if (!(weights[i] > 0) || !Number.isFinite(weights[i])) throw new Error(`Weight for ${i} must be finite and positive`);
    r[i] = Math.min(qMax[i], Math.max(qMin[i], requests[i])); w[i] = weights[i];
  }
  const B = budget, sum = o => keys.reduce((s, i) => s + o[i], 0);
  const floorSum = keys.reduce((s, i) => s + qMin[i], 0);
  if (sum(r) <= B) return {Q_cmd: {...r}, feasible: true, iterations: 0, messages: 0, lambda: 0};
  if (floorSum > B) {
    const scale = Math.max(0, B) / floorSum;
    return {Q_cmd: Object.fromEntries(keys.map(i => [i, qMin[i] * scale])), feasible: false, iterations: 0, messages: 0, lambda: Infinity};
  }
  // Breakpoints λ_i = 2 w_i (r_i − q_min_i): above it Q_i sits at its floor.
  // On a segment between breakpoints, Σ Q(λ) = Σ_floor q_min + Σ_active (r_i − λ/(2w_i)) is linear in λ.
  const bps = [...new Set(keys.map(i => 2 * w[i] * (r[i] - qMin[i])))].sort((a, b) => a - b);
  const total = lam => keys.reduce((s, i) => s + Math.min(r[i], Math.max(qMin[i], r[i] - lam / (2 * w[i]))), 0);
  let lo = 0, iterations = 0, lambda = null;
  for (const hi of bps) {
    iterations++;
    if (total(hi) <= B) {
      const active = keys.filter(i => 2 * w[i] * (r[i] - qMin[i]) > lo);
      const fixed = keys.filter(i => !active.includes(i)).reduce((s, i) => s + qMin[i], 0);
      const sr = active.reduce((s, i) => s + r[i], 0), sinv = active.reduce((s, i) => s + 1 / (2 * w[i]), 0);
      lambda = (fixed + sr - B) / sinv;
      break;
    }
    lo = hi;
  }
  // B = Σ q_min (to round-off): at the largest breakpoint r_i − λ/(2w_i) can round to q_min_i + 1 ulp, so no
  // breakpoint passes the test although every flow belongs at its floor (M4 fix; found by the B = Σq_min test regime).
  if (lambda === null) return {Q_cmd: Object.fromEntries(keys.map(i => [i, qMin[i]])), feasible: true, iterations, messages: 0, lambda: bps.at(-1)};
  const Q_cmd = Object.fromEntries(keys.map(i => [i, Math.min(r[i], Math.max(qMin[i], r[i] - lambda / (2 * w[i])))]));
  return {Q_cmd, feasible: true, iterations, messages: 0, lambda};
}

export const objective = (Q, requests, weights) => Object.keys(requests).reduce((s, i) => s + weights[i] * (Q[i] - requests[i]) ** 2, 0);
