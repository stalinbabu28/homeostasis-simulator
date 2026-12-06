// Allocator registry for the engine slot (contract §7). Every allocator exposes
//   allocate({requests, weights, budget, qMin, qMax}) → {Q_cmd, feasible, iterations, messages, ...}
// and declares which budget it allocates against:
//   'none' – independent (no budget used);
//   'true' – the true B (oracle benchmark);
//   'hub'  – the cardiovascular hub's local estimate B̂ (hubBudgetEstimate below).
// centralized_estimated and admm use exactly the same B̂, so their difference is the distribution cost alone;
// centralized_oracle vs centralized_estimated isolates the estimation cost.
import {PARAMS as P, SENSOR_SIGMA} from '../core/contract.js';
import {strokeVolumeOf, strokeVolumeFree, budgetOf} from '../environment/dynamics.js';
import {allocateIndependent} from './independent.js';
import {allocateCentralized} from './centralized.js';
import {createAdmmAllocator} from './admm.js';

const stateless = fn => () => ({allocate: fn});
export const ALLOCATOR_SPECS = Object.freeze({
  independent: {budget: 'none', make: stateless(allocateIndependent)},
  centralized: {budget: 'true', make: stateless(allocateCentralized)},           // M2/M3 name; same as centralized_oracle
  centralized_oracle: {budget: 'true', make: stateless(allocateCentralized)},
  centralized_estimated: {budget: 'hub', make: stateless(allocateCentralized)},
  admm: {budget: 'hub', make: params => createAdmmAllocator(params)},
});
export const ALLOCATOR_NAMES = Object.freeze(Object.keys(ALLOCATOR_SPECS));

// Hub-local budget estimate (contract §7, M4 decision A), L/min:
//   B̂ = CO − Q_other(E, CO),  CO = R_obs · SV(B̂V_cv, c_current, E)/1000   (P: SV and Q_other depend on the known E)
// R_obs: the cardiovascular agent's observed HR [bpm]; B̂V_cv: its consensus BV estimate [L]; c_current: the cardiac
// support it has just chosen. Same formula as the R2 support law (§5.3), which since decision 20 uses the filtered HR
// R̃ (B̂ keeps the raw R_obs, M4 decision A). Avoids the one-round
// staleness of the consensus CO. Returns null when the hub has no BV estimate (allocation then passes requests through).
export function hubBudgetEstimate({heartRate, bvHat, cardiac, E = 0}) {
  if (bvHat === null || bvHat === undefined || !Number.isFinite(bvHat) || !(heartRate > 0)) return null;
  return budgetOf(heartRate * strokeVolumeOf(bvHat, cardiac, E) / 1000, E);
}

// Hub's standard deviation of B̂ (contract §7, decision 19), L/min. First-order propagation through
//   B̂ = (1 − f_cor)·R·SV(B̂V, c, E)/1000 − Q_brain − Q_spl(E),  SV = SV0·(B̂V/BV0)^α·f_ex(E)·(1 + a_sv·c)  (clamped):
//   ∂B̂/∂R  = (1 − f_cor)·SV/1000                [L/min per bpm]   (f_cor = 0.05, coronary share of CO; P)
//   ∂B̂/∂BV = (1 − f_cor)·R·α·SV/(1000·B̂V)      [L/min per L]   (0 when SV sits on its clamp)
//   σ_B = sqrt((∂B̂/∂R·σ_R)² + (∂B̂/∂BV·σ̂_BV)²),  errors assumed independent.
// σ_R = the HR sensor σ (§4; a known model constant, as in the consensus seed σ). σ̂_BV = the hub's own consensus
// σ̂ for BV (§10: seed σ, age drift, neighbour disagreement). c is the hub's own action (no uncertainty).
// Not included: B drift during the 5 s hold and the HR response to the new c (conservative). Calibrated in M6.
export function hubBudgetSigma({heartRate, bvHat, sigmaBV, cardiac, E = 0, sigmaHR = SENSOR_SIGMA.heartRate}) {
  if (hubBudgetEstimate({heartRate, bvHat, cardiac, E}) === null || !(sigmaBV >= 0)) return null;
  const sv = strokeVolumeOf(bvHat, cardiac, E), svFree = strokeVolumeFree(bvHat, cardiac, E), k = 1 - P.coronaryFraction;
  const dR = k * sv / 1000, dBV = sv === svFree ? k * heartRate * P.alphaSV * sv / (1000 * bvHat) : 0;
  return Math.hypot(dR * sigmaHR, dBV * sigmaBV);
}

// Budget margins for B̂-based allocators (decision 19): 'none' → B̂; 'sigma' → B̂ − z·σ_B (z = 2, assumption).
// Distinct from the S5 numerical tolerance ε_S5 (decision 18), which only affects evaluation.
export const BUDGET_MARGINS = Object.freeze(['none', 'sigma']);
export const BUDGET_MARGIN_Z = 2;
