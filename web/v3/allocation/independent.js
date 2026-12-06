// Independent allocation (contract §7.1, R1): no coordination, Q_cmd = r (bounded to [qMin, qMax]).
// Any proportional scaling happens physically in the environment fallback (§2.4), not here,
// so the S5 budget spec measures the lack of coordination.
import {FLOWS} from '../core/contract.js';
import {clamp} from '../core/contract.js';

export function allocateIndependent({requests, qMin, qMax}) {
  const Q_cmd = {};
  for (const i of FLOWS) Q_cmd[i] = clamp(requests[i], qMin[i], qMax[i]);
  return {Q_cmd, feasible: true, iterations: 0, messages: 0};
}
