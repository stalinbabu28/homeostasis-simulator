// Distributed state estimation by consensus (contract §5.4, §6, §10; M3).
// One consensus round per message period (5 s) over an undirected graph with Metropolis–Hastings weights W.
// Messages travel through the unchanged v2.1 MessageBus (kind 'consensus'; global delay, TTL; latest per sender).
//
// Single-seeder quantities (consensus + innovation; one agent has a direct noisy measurement z):
//   BV   seeded by renal          z = BV0·ĥ                       [L]
//   CaO2 seeded by respiratory    z = 10(1.34·Hb0·S(P̂) + .003P̂)   [mL O2/L]
//   Qm   seeded by cardiovascular z = observed qMuscle            [L/min]
//   CO   seeded by cardiovascular z = R̂·SV(B̂V_cv, c_prev)/1000    [L/min]  (needs its own BV estimate)
//   Update at round k for agent i, over the informed set S_i = {i if informed} ∪ {informed neighbours heard}:
//     mix_i = Σ_{j∈S_i} W_ij x_j / Σ_{j∈S_i} W_ij
//     x_i ← (1 − K)·mix_i + K·z_i   (seeder)     x_i ← mix_i   (others)
//   An agent with S_i = ∅ has no estimate (null; σ̂ = ∞). With all agents informed and K = 0 this is x ← W x.
//   Fixed point for constant z: x_i = z for every agent in the seeder's component. Once all are informed the error
//   obeys e ← (I − K·e_s e_sᵀ)·W·e, a nonnegative substochastic irreducible matrix on a connected graph (0 < K ≤ 1),
//   so its spectral radius is < 1 and e → 0.
// Sum quantities (dynamic average consensus; every agent contributes φ_i, non-owners contribute 0):
//   sumQ: φ = own observed physical flow (flow owners)    sumR: φ = own previous request (flow owners)
//   x_i(0) = φ_i(0);  x_i(k+1) = Σ_j W_ij x_j(k) + φ_i(k+1) − φ_i(k);   estimate = N·x_i.
//   Σ_i x_i = Σ_i φ_i is preserved exactly when every message arrives (W doubly stochastic, zero delay).
//   A missing neighbour message puts that weight on the agent's own value (mass is then not conserved).
// Uncertainty (§10): σ̂ = sqrt(σ_seed² + (κ·age)² + δ²) for seeded quantities, age = t − (time of the newest seed
//   measurement reaching i, propagated as the max seed time over the mixed values); δ = largest disagreement with
//   a neighbour in the last round. For sums: σ̂ = N·δ (disagreement only; no sensor or age term — documented choice).
import {AGENTS, PARAMS as P, CONSENSUS, SENSOR_SIGMA, FLOWS} from '../core/contract.js';
import {caO2Of, strokeVolumeOf, budgetOf, effectiveIntensity} from '../environment/dynamics.js';
import {Vo2Model} from '../epistemic/knowledge.js';
import {MessageBus} from '../../communication/bus.js';
import {createGraph, metropolisWeights, lambda2, spectralGap, components} from './graphs.js';

export const SEEDED = Object.freeze({BV: 'renal', CaO2: 'respiratory', Qm: 'cardiovascular', CO: 'cardiovascular'});
export const SUMS = Object.freeze(['sumQ', 'sumR']);
export const ESTIMATED_QUANTITIES = Object.freeze([...Object.keys(SEEDED), ...SUMS]);

// Seed measurement σ at nominal values (first-order propagation of the §4 sensor σ; known model constants).
const dCaO2dP = (caO2Of(95 + 1e-3, P.Hb0) - caO2Of(95 - 1e-3, P.Hb0)) / 2e-3;
export const SEED_SIGMA = Object.freeze({
  BV: P.BV0 * SENSOR_SIGMA.hydration,                                     // L
  CaO2: Math.abs(dCaO2dP) * SENSOR_SIGMA.paO2,                            // mL/L
  Qm: SENSOR_SIGMA.qMuscle,                                               // L/min
  CO: P.CO0 * Math.hypot(SENSOR_SIGMA.heartRate / 72, P.alphaSV * P.BV0 * SENSOR_SIGMA.hydration / P.BV0), // L/min
});

// Pure synchronous consensus step x ← W x (used in tests and as the K = 0, all-informed special case).
export function mixStep(W, x) { return W.map(row => row.reduce((s, w, j) => s + w * x[j], 0)); }

// Weighted mix over informed contributors [{w, x}]; null if none.
export function informedMix(items) {
  const ws = items.reduce((s, it) => s + it.w, 0);
  return ws > 0 ? items.reduce((s, it) => s + it.w * it.x, 0) / ws : null;
}

// Local seed values and sum contributions of one agent from its own observations / own previous actions.
function localInputs(id, obs, own, bvEstimate, E = 0) {
  const z = {}, phi = {sumQ: 0, sumR: 0};
  if (id === 'renal') z.BV = P.BV0 * obs.hydration;
  if (id === 'respiratory') z.CaO2 = caO2Of(obs.paO2, P.Hb0);
  if (id === 'cardiovascular') {
    z.Qm = obs.qMuscle;
    if (bvEstimate !== null) z.CO = obs.heartRate * strokeVolumeOf(bvEstimate, own?.actions?.cardiac ?? 0, E) / 1000; // P: SV depends on the known E
  }
  const flow = AGENTS.find(a => a.id === id).flow;
  if (flow) { phi.sumQ = obs[{m: 'qMuscle', s: 'qSkin', k: 'qKidney'}[flow]]; phi.sumR = own?.request ?? P.qRest[flow]; }
  return {z, phi};
}

export class ConsensusEstimator {
  constructor({topology = 'ring', delay = 0, ttl = 30, period = P.messagePeriod, gain = CONSENSUS.innovationGain} = {}) {
    this.graph = createGraph(topology); this.W = metropolisWeights(this.graph);
    this.topology = topology; this.name = `consensus:${topology}`;
    this.period = period; this.K = gain; this.bus = new MessageBus(delay, ttl);
    this.N = this.graph.nodes.length; this.index = new Map(this.graph.nodes.map((id, i) => [id, i]));
    this.state = Object.fromEntries(this.graph.nodes.map(id => [id, {
      x: Object.fromEntries(Object.keys(SEEDED).map(q => [q, null])),
      seedTime: Object.fromEntries(Object.keys(SEEDED).map(q => [q, null])),
      delta: Object.fromEntries(ESTIMATED_QUANTITIES.map(q => [q, 0])),
      dac: {sumQ: null, sumR: null}, phiPrev: {sumQ: 0, sumR: 0},
    }]));
    this.messages = 0; this.rounds = 0;
    this.info = {topology, lambda2L: lambda2(this.graph), spectralGapW: spectralGap(this.W), components: components(this.graph), edges: this.graph.edges.length};
  }

  // Called by the engine at every integer second; runs a round when t is a multiple of the message period.
  update({time, observations, own = {}, E = 0}) {
    // P: SV and Q_other depend on the lagged intensity E_eff = (V̂ − 50)/k_ex; V̂ is the exact VO2 model driven by the
    // known E (central command, §5.1), stepped once per integer second like the agents' own models.
    this.vo2 ??= new Vo2Model();
    this.E = effectiveIntensity(this.vo2.step(E));
    if (time % this.period === 0) this.round(time, observations, own);
    return this.estimates(time);
  }

  round(t, observations, own) {
    const ids = this.graph.nodes, inputs = {};
    for (const id of ids) {
      const s = this.state[id];
      inputs[id] = localInputs(id, observations[id], own[id], s.x.BV, this.E ?? 0);
      // Initialization: a seeder with no estimate starts at its measurement; sums start at x(0) = φ(0).
      for (const [q, z] of Object.entries(inputs[id].z)) if (s.x[q] === null) { s.x[q] = z; s.seedTime[q] = t; }
      for (const q of SUMS) if (s.dac[q] === null) { s.dac[q] = inputs[id].phi[q]; s.phiPrev[q] = inputs[id].phi[q]; }
    }
    // Send the current (pre-update) estimate vector to every neighbour.
    for (const id of ids) {
      const s = this.state[id], payload = {x: {...s.x}, seedTime: {...s.seedTime}, dac: {...s.dac}};
      for (const j of this.graph.neighbors[id]) { this.bus.send(id, j, payload, t, 'consensus'); this.messages++; }
    }
    this.bus.deliver(t);
    // Synchronous update from received payloads.
    const next = {};
    for (const id of ids) {
      const s = this.state[id], i = this.index.get(id);
      const heard = this.bus.receive(id, t).filter(m => m.kind === 'consensus' && this.graph.neighbors[id].includes(m.from));
      const n = {x: {}, seedTime: {}, delta: {}, dac: {}};
      for (const q of Object.keys(SEEDED)) {
        const items = s.x[q] !== null ? [{w: this.W[i][i], x: s.x[q], st: s.seedTime[q]}] : [];
        let delta = 0;
        for (const m of heard) if (m.payload.x[q] !== null) {
          items.push({w: this.W[i][this.index.get(m.from)], x: m.payload.x[q], st: m.payload.seedTime[q]});
          if (s.x[q] !== null) delta = Math.max(delta, Math.abs(m.payload.x[q] - s.x[q]));
        }
        let x = informedMix(items), st = items.length ? Math.max(...items.map(it => it.st)) : null;
        const z = inputs[id].z[q];
        if (SEEDED[q] === id && z !== undefined) { x = (1 - this.K) * x + this.K * z; st = t; }
        n.x[q] = x; n.seedTime[q] = st; n.delta[q] = delta;
      }
      for (const q of SUMS) {
        let acc = 0, wSelf = this.W[i][i], delta = 0;
        for (const j of this.graph.neighbors[id]) {
          const m = heard.find(h => h.from === j), w = this.W[i][this.index.get(j)];
          if (m) { acc += w * m.payload.dac[q]; delta = Math.max(delta, Math.abs(m.payload.dac[q] - s.dac[q])); } else wSelf += w;
        }
        n.dac[q] = acc + wSelf * s.dac[q] + inputs[id].phi[q] - s.phiPrev[q];
        n.delta[q] = delta;
      }
      next[id] = n;
    }
    for (const id of ids) {
      const s = this.state[id], n = next[id];
      Object.assign(s.x, n.x); Object.assign(s.seedTime, n.seedTime); Object.assign(s.delta, n.delta); Object.assign(s.dac, n.dac);
      for (const q of SUMS) s.phiPrev[q] = inputs[id].phi[q];
    }
    this.rounds++;
  }

  // Per-agent estimates at time t (values from the last round; ages grow between rounds).
  estimates(t) {
    const out = {};
    for (const id of this.graph.nodes) {
      const s = this.state[id], e = {sigma: {}, age: {}};
      for (const q of Object.keys(SEEDED)) {
        e[q] = s.x[q];
        if (s.x[q] === null) { e.sigma[q] = Infinity; e.age[q] = Infinity; continue; }
        const age = t - s.seedTime[q];
        e.age[q] = age; e.sigma[q] = Math.sqrt(SEED_SIGMA[q] ** 2 + (CONSENSUS.kappa[q] * age) ** 2 + s.delta[q] ** 2);
      }
      for (const q of SUMS) { e[q] = s.dac[q] === null ? null : this.N * s.dac[q]; e.sigma[q] = s.dac[q] === null ? Infinity : this.N * s.delta[q]; }
      e.B = e.CO === null ? null : budgetOf(e.CO, this.E ?? 0); // L/min, derived budget estimate (P: Q_other(E, CO))
      e.ownR = s.phiPrev.sumR;                              // own contribution to sumR (local knowledge)
      out[id] = e;
    }
    return out;
  }
}

export function truthForEstimates(truth, prevRequests) {
  return {BV: truth.bloodVolume, CaO2: truth.caO2, Qm: truth.qMusclePhys, CO: truth.cardiacOutput,
    sumQ: truth.qMusclePhys + truth.qSkinPhys + truth.qKidneyPhys, sumR: FLOWS.reduce((s, i) => s + prevRequests[i], 0)};
}
