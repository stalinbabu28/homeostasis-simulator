// v3 rule-based agents (R1/R2) and the passive agent (R0). Laws documented in contract §5.3.
// All gains and thresholds are educational-model assumptions.
// Interface: decide({obs, E, estimates, inbox, time, grant}) → {actions, request?: {r, w}}
//   obs: noisy observations of this agent only; E: exercise intensity (central command);
//   grant: this agent's commanded flow currently in effect (own allocation result; flow owners only).
import {PARAMS as P, AGENTS, ACTION_SPEC, CONSENSUS, clamp} from '../core/contract.js';
import {caO2Of, vo2Target, vo2Step, lagFactor, strokeVolumeFree, qOtherOf, effectiveIntensity} from '../environment/dynamics.js';

export const RULE_GAINS = Object.freeze({
  beliefTau: 20,          // s, v2.1 belief filter time constant (memory on)
  co2Span: 5,             // mmHg, respiratory CO2 error span (P2-b scale adjustment 15 → 5: plant ventilation sensitivity changed)
  cvMargin: 1.15,         // –, muscle-flow request safety factor over the g_O2 = 0 flow
  cvFeedforward: 0.5,     // cardiac support at steady E = 0.7, applied to the fast-on/slow-off VO2 demand (§5.3)
  cvIntegralGain: 0.02,   // 1/s, integral gain on (squeeze + unmet) fraction
  cvLeak: 0.001,          // 1/s, integral leak so support unwinds after the need ends
  renalWeightRef: 0.9,    // L/min, kidney-flow level below which renal urgency rises
  renalWeightSpan: 0.3,   // L/min
  skinRequestSpan: 1.1,   // L/min above Q_s0 at full thermal belief (reaches Q_skin_sat = 1.5)
});
export const NOMINAL_CAO2 = caO2Of(95, P.Hb0); // mL/L, known model parameter (Hb0, P0)
const priorityWeight = u => 1 + 9 * (u / (1 + u)); // v2.1 priority→weight map, in [1, 10)

// R2 budget support (contract §5.3, §13.2; M3). Smallest c ∈ [0, 1] such that the agent's budget estimate
//   B̂(c) = CO(c) − Q_other(E, CO(c)),  CO(c) = R̂·SV(B̂V, c, E)/1000,   is ≥ (1 + m)·Σr̂   (E = E_eff from V̂),
// with R̂ held at its current value (conservative: HR rises with c) and SV = SV0(B̂V/BV0)^α·f_ex(E)·(1 + a_sv·c)
// (the SV clamp is ignored here). P: Q_other = Q_brain + 0.05·CO + Q_spl(E), so B̂ = 0.95·CO − Q_brain − Q_spl(E).
// Returns null when no BV estimate exists yet.
export function budgetSupport({heartRate, bvHat, sumRequest, E = 0, margin = CONSENSUS.r2BudgetMargin}) {
  if (bvHat === null || bvHat === undefined || !(heartRate > 0)) return null;
  const qFixed = qOtherOf(E, 0);                                                   // L/min, Q_other without the CO share
  const coNeeded = ((1 + margin) * sumRequest + qFixed) / (1 - P.coronaryFraction); // L/min
  const svNeeded = coNeeded * 1000 / heartRate;                                   // mL
  return clamp((svNeeded / strokeVolumeFree(bvHat, 0, E) - 1) / P.aSV);
}

// Muscle-flow request from a muscle VO2 value [mL O2/min] (the agent's internal VO2 model, not the true VO2).
export function muscleRequest(vo2) {
  return clamp(Math.max(P.qRest.m, RULE_GAINS.cvMargin * vo2 / (NOMINAL_CAO2 * P.Emax)), P.qMin.m, P.qMax.m);
}

class BaseAgent {
  constructor(id) {
    const spec = AGENTS.find(a => a.id === id); if (!spec) throw new Error(`Unknown agent ${id}`);
    this.id = id; this.spec = spec; this.belief = 0; this.action = Object.fromEntries(spec.actions.map(k => [k, 0])); this.request = null;
  }
  filter(err, dt = 1) { this.belief += (1 - Math.exp(-dt / RULE_GAINS.beliefTau)) * (clamp(err) - this.belief); return this.belief; }
  bound(actions) { return Object.fromEntries(Object.entries(actions).map(([k, v]) => [k, clamp(v, ACTION_SPEC[k][0], ACTION_SPEC[k][1])])); }
  snapshot() { return {id: this.id, belief: this.belief, action: {...this.action}, request: this.request && {...this.request}}; }
}

// R0: all actions 0; flow owners request their resting share with weight 1.
export class PassiveAgent extends BaseAgent {
  decide() {
    this.action = Object.fromEntries(this.spec.actions.map(k => [k, 0]));
    this.request = this.spec.flow ? {r: P.qRest[this.spec.flow], w: 1} : null;
    return {actions: {...this.action}, ...(this.request ? {request: {...this.request}} : {})};
  }
}

export class RuleAgent extends BaseAgent {
  constructor(id, {budgetAware = false, heartRateSource = 'filtered'} = {}) {
    super(id);
    this.budgetAware = budgetAware; // R2: cardiovascular support uses consensus estimates (B̂V, Σr̂)
    // R2 support-law HR (M4 follow-up): 'filtered' = belief R̃ (same first-order filter, τ = 20 s, as the R1 beliefs);
    // 'raw' = the noisy sample (M4 behaviour; diagnostic only, to reproduce the before/after comparison).
    if (!['filtered', 'raw'].includes(heartRateSource)) throw new Error(`Unknown heartRateSource ${heartRateSource}`);
    this.heartRateSource = heartRateSource; this.hrBelief = null;
    if (id === 'cardiovascular') { this.cI = 0; this.qExpected = P.qRest.m; this.lastRequest = P.qRest.m; this.error = 0; this.vo2Model = P.VO2base; this.lastE = 0; }
  }
  decide({obs, E = 0, grant = null, dt = 1, estimates = {}} = {}) {
    const o = obs, g = RULE_GAINS;
    let actions, request = null;
    if (this.id === 'respiratory') {
      const b = this.filter(Math.max((95 - o.paO2) / 20, (o.co2 - 40) / g.co2Span), dt);
      actions = {ventilation: b};
    } else if (this.id === 'metabolic') {
      actions = {insulin: o.glucose > 92 ? clamp((o.glucose - 92) / 35) : 0, glucagon: o.glucose < 92 ? clamp((92 - o.glucose) / 35) : 0};
    } else if (this.id === 'renal') {
      const b = this.filter((1 - o.hydration) / 0.15, dt);
      actions = {retention: Math.min(0.9, b)};
      const u = Math.max(0, (g.renalWeightRef - o.qKidney) / g.renalWeightSpan);
      request = {r: P.qRest.k, w: priorityWeight(u)};
    } else if (this.id === 'nervous') {
      const b = this.filter(Math.abs(o.temperature - 37) / 1.5, dt);
      const hot = o.temperature > 37;
      actions = {sweat: hot ? P.sweatMax * b : 0,
        autonomicDrive: 0}; // P (D1): n has no physiological effect; inert slot kept at 0
      request = {r: clamp(hot ? P.qRest.s + g.skinRequestSpan * b : P.qRest.s, P.qMin.s, P.qMax.s), w: priorityWeight(hot ? b : 0)};
    } else if (this.id === 'cardiovascular') {
      // Expected own flow if the grant were delivered: same first-order lag as the plant (exact discretization, τ_Q).
      const granted = grant ?? this.lastRequest;
      this.qExpected += lagFactor(dt, P.tauQ) * (granted - this.qExpected);
      const squeeze = (this.qExpected - o.qMuscle) / this.lastRequest;          // signed; >0 when fallback cuts own flow
      const unmet = Math.max(0, this.lastRequest - granted) / this.lastRequest; // allocator granted less than asked
      this.error = squeeze + unmet;
      this.cI = clamp(this.cI + (g.cvIntegralGain * this.error - g.cvLeak) * dt);
      // Internal muscle VO2 model: same first-order kinetics as the plant (τ_VO2, exact discretization), driven by
      // the known intensity E. The plant's VO2 at time t resulted from the E held over [t−1, t), so the model
      // advances with the previous E, then the request is based on the model value (contract §5.3).
      this.vo2Model = vo2Step(this.vo2Model, vo2Target(this.lastE), dt); // P: τ_on 35 s / τ_off 50 s
      this.lastE = E;
      // "Fast-on, slow-off": demand estimate = max(VO2_target(E), VO2 model) — jumps up at onset, decays at the model pace.
      const vo2Demand = Math.max(vo2Target(E), this.vo2Model);
      const r = muscleRequest(vo2Demand);
      // Cardiac feedforward on the same fast-on, slow-off demand, normalized so that steady E = 0.7 gives 0.5.
      let cardiac = clamp(g.cvFeedforward * (vo2Demand - P.VO2base) / (0.7 * P.kEx) + this.cI);
      // HR belief R̃ ← R̃ + (1 − e^(−dt/τ_b))·(R_obs − R̃), τ_b = 20 s, initialised with the first observation [bpm].
      this.hrBelief = this.hrBelief === null ? o.heartRate : this.hrBelief + lagFactor(dt, g.beliefTau) * (o.heartRate - this.hrBelief);
      if (this.budgetAware) {
        // Σr̂ = (consensus Σr − own previous contribution) + own current request; B̂V = own consensus BV estimate.
        const others = estimates.sumR === null || estimates.sumR === undefined ? null : estimates.sumR - estimates.ownR;
        const hr = this.heartRateSource === 'filtered' ? this.hrBelief : o.heartRate;
        this.cBudget = others === null ? null : budgetSupport({heartRate: hr, bvHat: estimates.BV ?? null, sumRequest: others + r, E: effectiveIntensity(this.vo2Model)}); // E_eff from the exact V̂
        if (this.cBudget !== null) cardiac = Math.max(cardiac, this.cBudget);
      }
      actions = {cardiac};
      request = {r, w: priorityWeight(E / 0.7 + 5 * Math.max(0, this.error))};
      this.lastRequest = r;
    } else throw new Error(`No rule law for ${this.id}`);
    this.action = this.bound(actions);
    if (request) request.w = clamp(request.w, 0.1, 10);
    this.request = request;
    return {actions: {...this.action}, ...(request ? {request: {...request}} : {})};
  }
}

export function createAgents(controller, {r2HeartRate = 'filtered'} = {}) {
  if (controller === 'R0') return AGENTS.map(a => new PassiveAgent(a.id));
  if (controller === 'R1') return AGENTS.map(a => new RuleAgent(a.id));
  if (controller === 'R2') return AGENTS.map(a => new RuleAgent(a.id, {budgetAware: true, heartRateSource: r2HeartRate}));
  throw new Error(`Controller ${controller} is not available (R0, R1, R2)`);
}
