// Seeded random allocation instances for the M4 ADMM-vs-centralized tests and the random-instance study.
// Flows m, s, k with the contract bounds; requests may lie outside [q_min, q_max] (both solvers bound them first);
// weights in [0.1, 10] (contract §5.3 range). Budget regimes (cycled so every regime is covered equally):
//   slack     B ∈ [Σr, Σr + 2]            (allocation = requests)
//   boundary  B = Σr exactly               (λ = 0 at the kink)
//   binding   B ∈ (Σq_min, Σr)            (interior price)
//   tight     B ∈ [Σq_min, Σq_min + 0.2]  (most flows at their floors)
//   floor     B = Σq_min exactly           (all flows at their floors)
// Units: L/min. Educational-model ranges, not physiological data.
import {PARAMS as P, FLOWS, clamp} from '../core/contract.js';

export const REGIMES = Object.freeze(['slack', 'boundary', 'binding', 'tight', 'floor']);

export function randomInstance(u, regime) {
  const requests = {m: 0.1 + 7 * u(), s: 0.05 + 2 * u(), k: 0.2 + 1.5 * u()};
  const weights = Object.fromEntries(FLOWS.map(i => [i, 0.1 + 9.9 * u()]));
  const rb = FLOWS.reduce((s, i) => s + clamp(requests[i], P.qMin[i], P.qMax[i]), 0), floor = FLOWS.reduce((s, i) => s + P.qMin[i], 0);
  const v = u();
  const budget = regime === 'slack' ? rb + 2 * v : regime === 'boundary' ? rb : regime === 'binding' ? floor + (rb - floor) * (0.02 + 0.96 * v) :
    regime === 'tight' ? floor + 0.2 * v : regime === 'floor' ? floor : NaN;
  if (!Number.isFinite(budget)) throw new Error(`Unknown regime ${regime}`);
  return {requests, weights, budget, qMin: P.qMin, qMax: P.qMax, regime};
}

export function randomInstances(u, n) {
  return Array.from({length: n}, (_, j) => randomInstance(u, REGIMES[j % REGIMES.length]));
}
