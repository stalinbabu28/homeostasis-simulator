// Confidence-based knowledge of the proposition muscleO2Safe ≡ (g_O2 ≥ 0) (M6; contract §10).
// This is NOT exact S5 knowledge: agent i's information set is the interval [ĝ_i − zσ̂_i, ĝ_i + zσ̂_i] of g_O2 values
// compatible with its estimate (≈ 95 % coverage for z = 2 under Gaussian errors), so the truth axiom holds only
// probabilistically (contract §10). The v2.1 world-based monitor (verification/epistemic.js) is tied to the v2.1
// agents and is not used (decision 2).
//   K_i(p)   iff ĝ − zσ̂ ≥ 0      (every value in the interval satisfies p)
//   K_i(¬p)  iff ĝ + zσ̂ < 0      (every value in the interval violates p)
//   otherwise i does not know whether p (also when i has no estimate: interval (−∞, ∞)).
import {PARAMS as P, AGENTS, CONSENSUS} from '../core/contract.js';
import {vo2Target, vo2Step} from '../environment/dynamics.js';

export const EPISTEMIC = Object.freeze({z: 2, prop: 'muscleO2Safe'});

// Each agent's own muscle VO2 model (M6 decision 33, superseding decision A): plant kinetics (τ_VO2, exact
// discretization) driven by the known E, advanced with the previous E (as the R1 cardiovascular agent, §5.3). V̂ is
// EXACT (known E, plant kinetics, no process noise on VO2), so ĝ uses V̂ itself [mL O2/min]. The fast-on max(VO2_target,
// V̂) of the first M6 draft only added onset bias, which made K(¬p) non-factive at exercise onset.
export class Vo2Model {
  constructor() { this.v = P.VO2base; this.lastE = 0; }
  step(E, dt = 1) { this.v = vo2Step(this.v, vo2Target(this.lastE), dt); this.lastE = E; return this.v; } // P: τ_on/τ_off
}

// ĝ = Q̂_m·ĈaO2·E_max − V̂,  σ̂_g = E_max·sqrt((ĈaO2·σ̂_Qm)² + (Q̂_m·σ̂_CaO2)²)   [mL O2/min] (first-order, §10).
// Returns null when Q̂_m or ĈaO2 is missing.
export function gO2Belief({Qm, CaO2, sigmaQm, sigmaCaO2, vo2}) {
  if (Qm === null || Qm === undefined || CaO2 === null || CaO2 === undefined || !Number.isFinite(Qm) || !Number.isFinite(CaO2)) return null;
  return {gHat: Qm * CaO2 * P.Emax - vo2, sigma: P.Emax * Math.hypot(CaO2 * sigmaQm, Qm * sigmaCaO2)};
}

export function knowledgeRecord(agent, belief, z = EPISTEMIC.z) {
  if (!belief || !Number.isFinite(belief.sigma)) return {agent, prop: EPISTEMIC.prop, knows: false, knowsNot: false, unknown: true, hasEstimate: false, interval: [-Infinity, Infinity], gHat: null, sigma: Infinity};
  const lo = belief.gHat - z * belief.sigma, hi = belief.gHat + z * belief.sigma;
  const knows = lo >= 0, knowsNot = hi < 0;
  return {agent, prop: EPISTEMIC.prop, knows, knowsNot, unknown: !knows && !knowsNot, hasEstimate: true, interval: [lo, hi], gHat: belief.gHat, sigma: belief.sigma, source: belief.source ?? 'consensus'};
}

// Covariance intersection of two scalar estimates with unknown cross-correlation (decision C, M6):
//   1/σ² = ω/σ_a² + (1 − ω)/σ_b²,   x = σ²·(ω x_a/σ_a² + (1 − ω) x_b/σ_b²),   ω ∈ [0, 1] minimizing σ².
// 1/σ² is affine in ω, so the optimum is at ω ∈ {0, 1}: CI picks the estimate with the smaller σ. Inverse-variance
// fusion (ω-free, 1/σ² = 1/σ_a² + 1/σ_b²) would be overconfident here because both estimates derive from the same
// cardiovascular Q_m sensor (the consensus Q_m is seeded by it), so their errors are positively correlated.
export function ciFuse(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.sigma < a.sigma ? b : a;
}

// A received info_reply aged to time t: σ(t) = sqrt(σ_reply² + (E_max·ĈaO2·κ_Qm·age)²), age = t − tSample [s].
// The ĝ value is held (no model propagation). Dropped (null) after the bus TTL.
export function agedReply(reply, t, ttl = 30) {
  if (!reply) return null;
  const age = t - reply.tSample;
  if (age > ttl || age < 0) return null;
  return {gHat: reply.gHat, sigma: Math.hypot(reply.sigma, P.Emax * reply.caO2Hat * CONSENSUS.kappa.Qm * age), source: 'reply', age};
}

// Belief of agent i from its consensus estimates (§5.4) and its own exact VO2 model value V̂.
export function consensusBelief(est, vo2) {
  return gO2Belief({Qm: est?.Qm ?? null, CaO2: est?.CaO2 ?? null, sigmaQm: est?.sigma?.Qm ?? Infinity, sigmaCaO2: est?.sigma?.CaO2 ?? Infinity, vo2});
}

// Per-tick epistemic monitor (observes only; runs whenever consensus runs). One VO2 model per agent (all agents know E).
// `override[agent]` replaces the consensus-based record with the agent's own (e.g. the R4 nervous agent's fused belief).
// Truth: g_O2 at observation time (same convention as the M3 RMSE, contract §12).
export class EpistemicMonitor {
  constructor({z = EPISTEMIC.z} = {}) {
    this.z = z; this.models = Object.fromEntries(AGENTS.map(a => [a.id, new Vo2Model()]));
    this.stats = Object.fromEntries(AGENTS.map(a => [a.id, {ticks: 0, noEstimate: 0, knows: 0, knowsNot: 0, unknown: 0, inside: 0,
      factivityViolations: 0, knowsNotViolations: 0}]));
    this.last = {};
  }
  update({time, E, estimates, truthG, override = {}}) {
    const out = {};
    for (const a of AGENTS) {
      const vo2 = this.models[a.id].step(E);
      const rec = override[a.id] ?? knowledgeRecord(a.id, consensusBelief(estimates?.[a.id], vo2), this.z);
      const s = this.stats[a.id]; s.ticks++;
      if (!rec.hasEstimate) s.noEstimate++;
      else if (truthG >= rec.interval[0] && truthG <= rec.interval[1]) s.inside++;
      if (rec.knows) { s.knows++; if (!(truthG >= 0)) s.factivityViolations++; }
      else if (rec.knowsNot) { s.knowsNot++; if (truthG >= 0) s.knowsNotViolations++; }
      else s.unknown++;
      out[a.id] = {...rec, time};
    }
    this.last = out;
    return out;
  }
  // Coverage = fraction of ticks WITH an estimate where the true g_O2 lies in the interval (no-estimate ticks separate).
  metrics() {
    return Object.fromEntries(Object.entries(this.stats).map(([id, s]) => {
      const withEst = s.ticks - s.noEstimate;
      return [id, {...s, withEstimate: withEst, coverage: withEst ? s.inside / withEst : null}];
    }));
  }
}
