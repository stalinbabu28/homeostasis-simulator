// Hub-based (server–worker) ADMM for the flow-sharing problem (contract §7.3; Boyd et al., "Distributed Optimization
// and Statistical Learning via ADMM", §7.3 "sharing"). This is NOT peer-to-peer: the cardiovascular agent is the hub;
// the workers are the flow owners m (cardiovascular itself), s (nervous), k (renal).
//
//   minimize Σ_i w_i (x_i − r_i)²   s.t.  q_min_i ≤ x_i ≤ q_max_i  (local, f_i),   Σ_i x_i ≤ B_a  (shared, g)
//
// Requests are first bounded to [q_min, q_max] (same normalized problem as the centralized benchmark, §7.2).
// Scaled sharing form with N workers, x̄ = mean x, a single scaled dual u (all u_i are equal):
//   worker i:  x_i ← clip((2 w_i r_i + ρ v_i)/(2 w_i + ρ), q_min_i, q_max_i),   v_i = x_i − x̄ + z̄ − u   (closed form)
//   hub:       z̄ ← min(B_a/N, u + x̄)        (projection of the average onto the budget)
//              u ← u + x̄ − z̄                  (dual update; ρ·u is the budget price λ of §7.2 at convergence:
//                                              stationarity of worker i gives 2w_i(x_i − r_i) + ρu = 0)
// Residuals (Boyd §3.3, on the full consensus variables z_i = x_i − x̄ + z̄):
//   primal  ‖x − z‖₂ = √N·|x̄ − z̄|,   dual  ρ‖z^{k+1} − z^k‖₂   [both L/min]
// Stop when primal ≤ epsPrimal and dual ≤ epsDual, or after maxIter iterations.
// Messages: 4 per iteration (hub → nervous, hub → renal, and both replies); the hub's own local step is not counted.
// Iterations run synchronously at the allocation instant; bus delay is not applied inside ADMM (contract §7).
// The hub knows the floors q_min (public contract constants) and checks feasibility before iterating.
import {clamp} from '../core/contract.js';

export const ADMM_DEFAULTS = Object.freeze({rho: 1.0, maxIter: 200, epsPrimal: 1e-4, epsDual: 1e-4, messagesPerIteration: 4});

// Final feasibility repair (contract §7.3): if Σx > B, scale the parts above the floors so that Σx = B.
export function repairToBudget(x, qMin, B) {
  const keys = Object.keys(x), sum = keys.reduce((s, i) => s + x[i], 0);
  if (sum <= B) return {x: {...x}, repaired: 0};
  const floor = keys.reduce((s, i) => s + qMin[i], 0), f = (B - floor) / (sum - floor);
  return {x: Object.fromEntries(keys.map(i => [i, qMin[i] + (x[i] - qMin[i]) * f])), repaired: sum - B};
}

// One ADMM solve. `warm` = {x, u} from the previous call (or null). Returns the solution and, with trace = true,
// the per-iteration record {x, xbar, zbar, u, primal, dual, z}.
export function solveAdmm({requests, weights, budget, qMin, qMax}, {rho = ADMM_DEFAULTS.rho, maxIter = ADMM_DEFAULTS.maxIter,
  epsPrimal = ADMM_DEFAULTS.epsPrimal, epsDual = ADMM_DEFAULTS.epsDual, warm = null, trace = false} = {}) {
  if (!(rho > 0) || !Number.isInteger(maxIter) || maxIter < 1) throw new Error('ADMM needs rho > 0 and an integer maxIter ≥ 1');
  const keys = Object.keys(requests), N = keys.length, B = budget;
  const r = {}, w = {};
  for (const i of keys) {
    if (!(qMin[i] <= qMax[i])) throw new Error(`Invalid bounds for ${i}`);
    if (!(weights[i] > 0) || !Number.isFinite(weights[i])) throw new Error(`Weight for ${i} must be finite and positive`);
    r[i] = clamp(requests[i], qMin[i], qMax[i]); w[i] = weights[i];
  }
  const floorSum = keys.reduce((s, i) => s + qMin[i], 0);
  if (floorSum > B) {
    const scale = Math.max(0, B) / floorSum;
    return {Q_cmd: Object.fromEntries(keys.map(i => [i, qMin[i] * scale])), feasible: false, iterations: 0, messages: 0,
      primal: null, dual: null, lambda: Infinity, converged: false, repaired: 0, state: warm, trace: trace ? [] : undefined};
  }
  const mean = o => keys.reduce((s, i) => s + o[i], 0) / N;
  let x = Object.fromEntries(keys.map(i => [i, clamp(warm?.x?.[i] ?? r[i], qMin[i], qMax[i])]));
  let u = warm && Number.isFinite(warm.u) ? warm.u : 0;
  let xbar = mean(x), zbar = Math.min(B / N, u + xbar);
  let z = Object.fromEntries(keys.map(i => [i, x[i] - xbar + zbar]));
  let primal = Infinity, dual = Infinity, k = 0, converged = false;
  const log = [];
  while (k < maxIter) {
    k++;
    // Workers (in parallel): local proximal step in closed form.
    const xn = {};
    for (const i of keys) { const v = x[i] - xbar + zbar - u; xn[i] = clamp((2 * w[i] * r[i] + rho * v) / (2 * w[i] + rho), qMin[i], qMax[i]); }
    // Hub: average, project onto the budget, dual update.
    const xbarN = mean(xn), zbarN = Math.min(B / N, u + xbarN), uN = u + xbarN - zbarN;
    const zN = Object.fromEntries(keys.map(i => [i, xn[i] - xbarN + zbarN]));
    primal = Math.sqrt(N) * Math.abs(xbarN - zbarN);
    dual = rho * Math.sqrt(keys.reduce((s, i) => s + (zN[i] - z[i]) ** 2, 0));
    x = xn; xbar = xbarN; zbar = zbarN; u = uN; z = zN;
    if (trace) log.push({x: {...x}, xbar, zbar, u, z: {...z}, primal, dual});
    if (primal <= epsPrimal && dual <= epsDual) { converged = true; break; }
  }
  const {x: Q_cmd, repaired} = repairToBudget(x, qMin, B);
  return {Q_cmd, feasible: true, iterations: k, messages: k * ADMM_DEFAULTS.messagesPerIteration, primal, dual,
    lambda: rho * u, converged, repaired, state: {x: {...x}, u}, trace: trace ? log : undefined};
}

// Stateful allocator with the common interface allocate({requests, weights, budget, qMin, qMax}) → {Q_cmd, feasible,
// iterations, messages, ...}. Warm-starts each call from the previous solution (x and the scaled dual u).
export function createAdmmAllocator(params = {}) {
  const p = {...ADMM_DEFAULTS, ...params};
  let warm = null;
  return {
    params: Object.freeze({...p}),
    allocate(problem) {
      const res = solveAdmm(problem, {...p, warm});
      if (res.feasible) warm = res.state;
      return res;
    },
    reset() { warm = null; },
  };
}
