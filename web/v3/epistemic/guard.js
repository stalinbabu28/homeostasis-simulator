// Epistemic guard (M6; contract §10). The nervous agent may request skin flow above the baseline Q_s0 = 0.4 L/min only
// if K_nervous(muscleO2Safe). Otherwise its permitted action set U^K bounds the skin request at Q_s0. In R4 the bound
// is applied inside the nervous MPC as the upper bound of r_s (the unguarded bound is Q_skin_sat, M5 decision 2).
// Sweat is not guarded.
import {PARAMS as P} from '../core/contract.js';

export const GUARD = Object.freeze({baseline: P.qRest.s, unguardedMax: P.QskinSat});

// Upper bound of the skin-flow request [L/min] permitted by the agent's current knowledge record.
export function permittedSkinBound(record, {baseline = GUARD.baseline, unguardedMax = GUARD.unguardedMax} = {}) {
  return record?.knows ? unguardedMax : baseline;
}
