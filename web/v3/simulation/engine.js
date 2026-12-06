// v3 simulation engine. Step order (mirrors v2.1, contract §5.1, §7):
//   inputs → [integer t] noisy observation → estimator slot → agents decide → [t % 5 == 0] allocator → environment.advance
// Trajectories are recorded at every integer second 0…T_end inclusive; the record at t holds the true state at t
// together with the actions, requests and commanded flows in effect over [t, t+1).
import {SCENARIOS, ENVIRONMENTS, PARAMS as P, AGENTS, FLOWS, FLOW_OWNER, SENSOR_SIGMA, STATE_KEYS, ACTION_SPEC, zeroActions, validateSchedule, inputsAt, initialState, initialWaterDeficit, SPECS, VERSION} from '../core/contract.js';
import {createNoiseStreams} from '../core/rng.js';
import {Environment, effectiveIntensity} from '../environment/dynamics.js';
import {createAgents, RuleAgent} from '../agents/rules.js';
import {createMpcAgent, MPC_AGENTS} from '../control/mpc_agents.js';
import {MessageBus} from '../../communication/bus.js';
import {EpistemicMonitor} from '../epistemic/knowledge.js';
import {allocateCentralized, objective} from '../allocation/centralized.js';
import {ALLOCATOR_SPECS, hubBudgetEstimate, hubBudgetSigma, BUDGET_MARGINS, BUDGET_MARGIN_Z} from '../allocation/registry.js';
import {ConsensusEstimator, ESTIMATED_QUANTITIES, truthForEstimates} from '../estimation/consensus.js';
import {predicate, always, eventually, and, evaluateFormula} from '../../verification/stl.js';

// Allocator slot (contract §7): name → {budget: 'none'|'true'|'hub', make(params)}; see allocation/registry.js.
export const ALLOCATORS = ALLOCATOR_SPECS;
// Estimator slot: R0/R1 use the stub (local-only); R2 uses the M3 consensus estimator (contract §5.4).
export const nullEstimator = Object.freeze({name: 'none', update: () => ({}), messages: 0});

// R2's contract allocator is hub-based ADMM on the hub's B̂ (M4; contract §13). M2/M3 runs used 'centralized' (true B).
// R3 (M5): local MPC agents plan, ADMM negotiates the shared flow ("plan locally, negotiate the shared flow").
// R4 (M6) = R3 + epistemic guard (+ information action).
const DEFAULT_ALLOCATOR = {R0: 'independent', R1: 'independent', R2: 'admm', R3: 'admm', R4: 'admm'};
const MPC_CONTROLLERS = ['R3', 'R4'];
const SHORT = {respiratory: 'resp', cardiovascular: 'cv', metabolic: 'met', renal: 'ren', nervous: 'nerv'};

function validateScenarioObject(s) {
  const ok = typeof s.id === 'string' && (Number.isFinite(s.waterDeficit0) || Number.isFinite(s.bloodVolume0)) && ENVIRONMENTS[s.environment] && Array.isArray(s.schedule) &&
    Number.isInteger(s.tEnd) && s.tEnd > 0 && (s.tExerciseEnd === null || Number.isFinite(s.tExerciseEnd)) && (s.tExerciseStart === null || Number.isFinite(s.tExerciseStart));
  if (!ok) throw new Error('Invalid custom scenario object');
  // P: legacy custom scenarios may give bloodVolume0; it is converted to waterDeficit0 = (BV0 − BV)/0.10.
  return Object.freeze({...s, waterDeficit0: initialWaterDeficit(s), schedule: validateSchedule(s.schedule)});
}

export class SimulationV3 {
  constructor(options = {}) {
    // Opt-in recording (Milestone V, web views): read-only extra logs; never part of `config`, never changes a result.
    const {record = null, ...rest} = options;
    this.rec = normalizeRecord(record);
    const cfg = {scenario: 'exercise_heat_dehydration', controller: 'R1', seed: 1, noise: true, dt: 1, substeps: 1,
      allocator: null, admm: {}, mpc: {}, budgetMargin: null, guard: null, infoAction: null, r2HeartRate: 'filtered', requestOverride: null, estimator: null, topology: null, busDelay: 0, ...rest};
    // A named contract scenario (§11), or a custom scenario object of the same shape (used by tests/diagnostics).
    const scenario = typeof cfg.scenario === 'object' && cfg.scenario !== null ? validateScenarioObject(cfg.scenario) : SCENARIOS[cfg.scenario];
    if (!scenario) throw new Error(`Unknown scenario ${cfg.scenario}`);
    cfg.scenario = scenario.id;
    if (![1, 0.5, 0.25].includes(cfg.dt)) throw new Error('dt must be 1, 0.5 or 0.25 s');
    if (typeof cfg.noise !== 'boolean') throw new Error('noise must be boolean');
    if (!['R0', 'R1', 'R2', 'R3', 'R4'].includes(cfg.controller)) throw new Error(`Unknown controller ${cfg.controller}`);
    cfg.allocator ??= DEFAULT_ALLOCATOR[cfg.controller];
    const allocSpec = ALLOCATORS[cfg.allocator];
    if (!allocSpec) throw new Error(`Unknown allocator ${cfg.allocator}`);
    cfg.allocatorBudget = allocSpec.budget; // 'none' | 'true' | 'hub' (descriptive, set by the allocator)
    // Budget margin switch (decision 19): only meaningful for B̂-based allocators. Default (decision 32, M6): 'sigma' for
    // R2–R4 with a B̂-based allocator, otherwise 'none'.
    cfg.budgetMargin ??= ['R2', 'R3', 'R4'].includes(cfg.controller) && allocSpec.budget === 'hub' ? 'sigma' : 'none';
    // Epistemic guard and information action switches (R4 only; default on).
    if (cfg.controller === 'R4') { cfg.guard ??= true; cfg.infoAction ??= true; }
    else if (cfg.guard || cfg.infoAction) throw new Error('guard / infoAction apply only to controller R4');
    else { cfg.guard = false; cfg.infoAction = false; }
    if (!BUDGET_MARGINS.includes(cfg.budgetMargin)) throw new Error(`Unknown budgetMargin ${cfg.budgetMargin}`);
    if (cfg.budgetMargin !== 'none' && allocSpec.budget !== 'hub') throw new Error(`budgetMargin '${cfg.budgetMargin}' needs a B̂-based allocator`);
    cfg.budgetMarginZ = cfg.budgetMargin === 'sigma' ? BUDGET_MARGIN_Z : null;
    this.scenario = scenario; this.schedule = validateSchedule(scenario.schedule);
    // Consensus runs for R2 (agents use it) and whenever the allocator needs the hub's B̂ (R0/R1 agents then ignore
    // the estimates; M4 decision C).
    if ((['R2', ...MPC_CONTROLLERS].includes(cfg.controller) || allocSpec.budget === 'hub') && !cfg.estimator) cfg.estimator = new ConsensusEstimator({topology: cfg.topology ?? 'ring', delay: cfg.busDelay});
    if (cfg.estimator?.topology) cfg.topology = cfg.estimator.topology;
    this.config = Object.freeze({...cfg, estimator: cfg.estimator?.name ?? 'none'});
    this.streams = createNoiseStreams(cfg.seed);
    this.environment = new Environment(initialState(scenario), {processNoise: this.streams.process, noise: cfg.noise});
    // R3: cardiovascular, nervous and renal run local MPC (contract §8); respiratory and metabolic keep the M2 rules.
    // Plans travel on a separate point-to-point mpc_plan channel among the three MPC agents (the coupling graph of the
    // shared flow budget), distinct from the consensus graph (decision A, M5).
    const mpcRun = MPC_CONTROLLERS.includes(cfg.controller);
    this.agents = mpcRun
      ? AGENTS.map(a => MPC_AGENTS.includes(a.id) ? createMpcAgent(a.id, {budgetMargin: cfg.budgetMargin, params: cfg.mpc, guard: cfg.guard, infoAction: cfg.infoAction}) : new RuleAgent(a.id))
      : createAgents(cfg.controller, {r2HeartRate: cfg.r2HeartRate});
    this.planBus = mpcRun ? new MessageBus(cfg.busDelay, 30) : null;
    // Information channel (R4, contract §10): point-to-point info_request / info_reply, outside the consensus and plan
    // graphs, with the normal bus delay and TTL; counted separately.
    this.infoBus = cfg.infoAction ? new MessageBus(cfg.busDelay, 30) : null;
    this.infoCounts = {info_request: 0, info_reply: 0}; this.answered = new Set(); this.infoLog = [];
    this.guardStats = {activeSeconds: 0, decisions: 0, blockedDecisions: 0, atBoundDecisions: 0};
    // Epistemic monitor (M6): observes knowledge of muscleO2Safe for every agent whenever consensus runs.
    this.monitor = cfg.estimator ? new EpistemicMonitor() : null; this.epRecords = null;
    this.planMessages = 0; this.mpcLog = [];
    this.estimator = cfg.estimator ?? nullEstimator;
    this.allocator = allocSpec.make(cfg.admm);
    this.allocationLog = [];
    this.time = 0; this.ticks = 0;
    this.actions = zeroActions(); this.requests = {...P.qRest}; this.weights = {m: 1, s: 1, k: 1};
    this.Qcmd = {...P.qRest}; this.lastAllocation = null; this.observations = {};
    this.traj = {}; this.events = {clipped: 0, allocations: 0, infeasibleAllocations: 0};
    this.effort = 0;
    this.recording = this.rec ? {options: {...this.rec}, admm: [], mpcPlans: [], trajectory: {}} : null;
  }

  // Noisy observations for every agent in fixed order; sensor draws are always consumed (§4).
  observe(truth) {
    const out = {};
    for (const a of AGENTS) {
      const o = {};
      for (const k of a.observes) {
        const z = this.streams.sensor.next();
        const x = k === 'qMuscle' ? truth.qMusclePhys : k === 'qSkin' ? truth.qSkinPhys : k === 'qKidney' ? truth.qKidneyPhys : truth[k];
        o[k] = x + (this.config.noise ? SENSOR_SIGMA[k] * z : 0);
      }
      out[a.id] = Object.freeze(o);
    }
    return out;
  }

  decideAndAllocate(truth, inputs) {
    const t = this.time, E = inputs.exercise;
    this.observations = this.observe(truth);
    // Each agent's own previous actions and own previous request (local knowledge used to seed consensus).
    const own = Object.fromEntries(AGENTS.map(a => [a.id, {actions: Object.fromEntries(a.actions.map(k => [k, this.actions[k]])), request: a.flow ? this.requests[a.flow] : null}]));
    const estimates = this.estimator.update({time: t, observations: this.observations, own, E}) ?? {};
    this.estimates = estimates; this.estimateTruth = truthForEstimates(truth, this.requests);
    const actions = zeroActions(), requests = {}, weights = {};
    if (this.infoBus) this.infoBus.deliver(t);
    for (const agent of this.agents) {
      const flow = agent.spec.flow;
      const inbox = [...(this.planBus ? this.planBus.receive(agent.id, t) : []), ...(this.infoBus ? this.infoBus.receive(agent.id, t) : [])];
      const out = agent.decide({obs: this.observations[agent.id], E, estimates: estimates[agent.id] ?? {}, inbox, time: t, grant: flow ? this.Qcmd[flow] : null, dt: 1,
        environment: inputs.environment});
      Object.assign(actions, out.actions);
      if (flow) { requests[flow] = out.request.r; weights[flow] = out.request.w; }
      if (this.infoBus) this.handleInfo(agent, estimates, E, t);
    }
    if (this.planBus) this.publishPlans(t);
    if (this.monitor) {
      // The R4 nervous agent's own (possibly fused) record replaces its consensus-based record.
      const nerv = this.agents.find(a => a.id === 'nervous');
      this.epRecords = this.monitor.update({time: t, E, estimates, truthG: truth.gO2, override: nerv.record ? {nervous: nerv.record} : {}});
      if (this.config.guard && !this.epRecords.nervous.knows) this.guardStats.activeSeconds++;
    }
    if (this.config.requestOverride) for (const [i, v] of Object.entries(this.config.requestOverride)) requests[i] = v;
    this.actions = actions; this.requests = requests; this.weights = weights;
    if (t % P.allocationPeriod === 0) {
      // True B under the cardiac support just chosen (B depends on c instantaneously through SV).
      const budgetTrue = this.environment.evaluate(actions, this.Qcmd, E).budget;
      const src = this.config.allocatorBudget;
      // Hub-local B̂ (contract §7): cardiovascular's own HR observation, its consensus BV estimate and its new c.
      const hub = {heartRate: this.observations.cardiovascular.heartRate, bvHat: estimates.cardiovascular?.BV ?? null,
        sigmaBV: estimates.cardiovascular?.sigma?.BV ?? Infinity, cardiac: actions.cardiac,
        // P: lagged intensity E_eff from the hub's exact VO2 model (or the estimator's copy for agents without one).
        E: effectiveIntensity(this.agents.find(a => a.id === 'cardiovascular').vo2Model ?? this.estimator.vo2?.v ?? P.VO2base)};
      const budgetHat = src === 'hub' ? hubBudgetEstimate(hub) : null, sigmaB = src === 'hub' ? hubBudgetSigma(hub) : null;
      // With budgetMargin 'sigma' the hub allocates only B̂ − z·σ_B ("what it knows is available"; decision 19).
      const budget = src === 'true' ? budgetTrue : budgetHat === null ? null :
        this.config.budgetMargin === 'sigma' ? budgetHat - this.config.budgetMarginZ * sigmaB : budgetHat;
      const problem = {requests, weights, budget, qMin: P.qMin, qMax: P.qMax};
      const budgetKnown = src === 'none' || budget !== null;
      // No B̂ yet (first rounds; always on original_sym): pass requests through, flagged (M4 decision B).
      const res = budgetKnown ? this.allocator.allocate(problem) : {...ALLOCATORS.independent.make().allocate(problem), budgetUnknown: true};
      this.Qcmd = {...res.Q_cmd}; this.lastAllocation = res; this.events.allocations++;
      if (!res.feasible) this.events.infeasibleAllocations++;
      const entry = {t, budgetTrue, budgetUsed: budget, budgetHat, sigmaB, budgetKnown, feasible: res.feasible, iterations: res.iterations, messages: res.messages,
        sumQcmd: FLOWS.reduce((s, i) => s + res.Q_cmd[i], 0)};
      if (this.config.allocator === 'admm' && budgetKnown) {
        // Optimality gap vs the centralized solution of the identical problem (same requests, weights and B̂), §12.
        const ref = allocateCentralized(problem), rb = Object.fromEntries(FLOWS.map(i => [i, Math.min(P.qMax[i], Math.max(P.qMin[i], requests[i]))]));
        const J = objective(res.Q_cmd, rb, weights), Jc = objective(ref.Q_cmd, rb, weights);
        Object.assign(entry, {primal: res.primal, dual: res.dual, converged: res.converged, repaired: res.repaired,
          gap: res.feasible ? (J - Jc) / Math.max(Jc, 1e-9) : null, gapAbs: J - Jc, Jcentral: Jc,
          maxDeviation: Math.max(...FLOWS.map(i => Math.abs(res.Q_cmd[i] - ref.Q_cmd[i])))});
      }
      this.allocationLog.push(entry);
      // Opt-in: the budget shadow price λ = ρ·u returned by the allocator (ADMM; null for allocators without one).
      if (this.rec?.admmPrice) this.recording.admm.push({t, lambda: Number.isFinite(res.lambda) ? res.lambda : null});
    }
  }

  // Information action (R4): the hub answers each new info_request with its fresh ĝ_O2 (reply sent now, delivered with
  // the bus delay); the nervous agent's query, if any, is sent after it decides (round trip 1 s with zero delay).
  handleInfo(agent, estimates, E, t) {
    if (agent.id === 'cardiovascular') {
      for (const m of this.infoBus.receive('cardiovascular', t)) if (m.kind === 'info_request' && !this.answered.has(m.id)) {
        this.answered.add(m.id);
        this.infoBus.send('cardiovascular', m.from, agent.answerInfoRequest({obs: this.observations.cardiovascular, estimates: estimates.cardiovascular ?? {}, E, time: t}), t, 'info_reply');
        this.infoCounts.info_reply++; this.infoLog.push({t, kind: 'info_reply'});
      }
      this.infoBus.deliver(t);
    } else if (agent.id === 'nervous' && agent.query) {
      this.infoBus.send('nervous', 'cardiovascular', {tSent: t}, t, 'info_request'); this.infoCounts.info_request++; this.infoLog.push({t, kind: 'info_request'});
    }
  }

  // After an MPC decision instant: log each MPC agent's solve and send its plan to the other two MPC agents
  // (kind 'mpc_plan'; delivered through the bus, so with zero delay they are used at the next decision instant).
  publishPlans(t) {
    const mpc = this.agents.filter(a => a.isMpc);
    for (const a of mpc) {
      const d = a.lastDecision; if (!d) continue;
      const {plan, predicted, rows, ...entry} = d; this.mpcLog.push(entry);
      if (this.rec?.mpcPlans) this.recording.mpcPlans.push(planRecord(d));
      if (d.guard) { const g = this.guardStats; g.decisions++; if (d.guard.blocked) g.blockedDecisions++; if (d.guard.atBound) g.atBoundDecisions++; }
      for (const b of mpc) if (b !== a) { this.planBus.send(a.id, b.id, a.plan, t, 'mpc_plan'); this.planMessages++; }
    }
    this.planBus.deliver(t);
  }

  record(truth, inputs) {
    const row = {t: this.time, E: inputs.exercise};
    for (const k of STATE_KEYS) row[k] = truth[k];
    for (const k of ['Eeff', 'bloodVolume', 'hydration', 'waterDeficitPct', 'hbConc', 'caO2', 'strokeVolume', 'cardiacOutput', 'qOther', 'budget', 'qMusclePhys', 'qSkinPhys', 'qKidneyPhys', 'qResidual', 'sumQ', 'gO2', 'vo2Target', 'vo2Total', 'heartRateTarget', 'respiratoryRate', 'vco2', 'alveolarVentilation', 'minuteVentilation', 'veVco2']) row[k] = truth[k];
    const sumQcmd = FLOWS.reduce((s, i) => s + this.Qcmd[i], 0), sumReq = FLOWS.reduce((s, i) => s + this.requests[i], 0);
    row.budgetMargin = truth.budget - sumQcmd; row.sumQcmd = sumQcmd; row.sumRequest = sumReq;
    row.fallbackActive = truth.fallbackActive ? 1 : 0;
    // Budget the latest allocation used (NaN for independent or while B̂ is unknown), and R2's c_req (NaN if none).
    const bu = this.allocationLog.at(-1)?.budgetUsed; row.allocBudget = bu === null || bu === undefined ? NaN : bu;
    const cb = this.agents.find(a => a.id === 'cardiovascular').cBudget; row.cv_cBudget = cb === null || cb === undefined ? NaN : cb;
    for (const k of Object.keys(ACTION_SPEC)) row[`a_${k}`] = this.actions[k];
    for (const i of FLOWS) { row[`r_${i}`] = this.requests[i]; row[`w_${i}`] = this.weights[i]; row[`Qcmd_${i}`] = this.Qcmd[i]; }
    // Estimates available at decision time t (NaN when the agent has none) and the matching truth (observed-time values).
    if (this.estimator !== nullEstimator) for (const q of ESTIMATED_QUANTITIES) {
      row[`true_${q}`] = this.estimateTruth[q];
      for (const a of AGENTS) { const v = this.estimates[a.id]?.[q]; row[`est_${SHORT[a.id]}_${q}`] = v === null || v === undefined ? NaN : v; }
    }
    // Epistemic columns (M6): nervous knowledge state (1 knows, −1 knows-not, 0 does not know whether), its interval,
    // and whether the R4 guard is active (NaN when not R4).
    if (this.monitor) {
      const r = this.epRecords.nervous;
      row.ep_nerv = r.knows ? 1 : r.knowsNot ? -1 : 0; row.ep_nerv_lo = Number.isFinite(r.interval[0]) ? r.interval[0] : NaN; row.ep_nerv_hi = Number.isFinite(r.interval[1]) ? r.interval[1] : NaN;
      row.guardActive = this.config.guard ? (r.knows ? 0 : 1) : NaN;
    }
    for (const [k, v] of Object.entries(row)) (this.traj[k] ??= []).push(v);
    // Opt-in: every agent's g_O2 knowledge interval and status (1 knows, −1 knows-not, 0 does not know whether).
    if (this.rec?.knowledge && this.monitor) {
      const rt = this.recording.trajectory; (rt.t ??= []).push(this.time);
      for (const a of AGENTS) {
        const r = this.epRecords[a.id], s = SHORT[a.id];
        (rt[`ep_${s}`] ??= []).push(r.knows ? 1 : r.knowsNot ? -1 : 0);
        (rt[`ep_${s}_lo`] ??= []).push(Number.isFinite(r.interval[0]) ? r.interval[0] : NaN);
        (rt[`ep_${s}_hi`] ??= []).push(Number.isFinite(r.interval[1]) ? r.interval[1] : NaN);
      }
    }
  }

  // Runs to T_end. Integer-second decisions; physics every dt.
  run() {
    const c = this.config, tEnd = this.scenario.tEnd;
    while (true) {
      const inputs = inputsAt(this.time, this.schedule, this.scenario.environment);
      const integer = Number.isInteger(this.time);
      if (integer) {
        // Observation: true state at t with derived flows under the commands in effect over [t−1, t).
        this.decideAndAllocate(this.environment.evaluate(this.actions, this.Qcmd, inputs.exercise), inputs);
        // Record: derived quantities under the commands now in effect over [t, t+1) (what advance() uses).
        this.record(this.environment.evaluate(this.actions, this.Qcmd, inputs.exercise), inputs);
      }
      if (this.time >= tEnd) break;
      for (const k of Object.keys(ACTION_SPEC)) this.effort += (this.actions[k] / ACTION_SPEC[k][1]) ** 2 * c.dt;
      const res = this.environment.advance(this.actions, this.Qcmd, inputs, c.dt, {substeps: c.substeps});
      if (res.clipped.length) this.events.clipped++;
      this.time = ++this.ticks * c.dt;
    }
    return this.result();
  }

  result() {
    const metrics = computeMetrics(this.traj, this.scenario, this.environment.accounting, this.effort);
    metrics.messages.consensus = this.estimator.messages ?? 0;
    metrics.messages.admm = this.allocationLog.reduce((s, e) => s + e.messages, 0);
    metrics.allocation = allocationMetrics(this.allocationLog);
    metrics.messages.mpc_plan = this.planMessages;
    metrics.messages.info_request = this.infoCounts.info_request; metrics.messages.info_reply = this.infoCounts.info_reply;
    if (this.monitor) metrics.epistemic = {z: this.monitor.z, agents: this.monitor.metrics(), guard: this.config.guard ? {...this.guardStats} : null,
      info: this.config.infoAction ? {...this.infoCounts} : null};
    if (this.planBus) metrics.mpc = mpcMetrics(this.mpcLog);
    if (this.estimator !== nullEstimator) metrics.estimation = {...(this.estimator.info ?? {}), rounds: this.estimator.rounds ?? null, ...estimationMetrics(this.traj)};
    return {version: VERSION, config: {...this.config, admm: this.allocator.params ?? null}, scenario: this.scenario.id, trajectory: this.traj,
      allocationLog: this.allocationLog, ...(this.planBus ? {mpcLog: this.mpcLog} : {}), ...(this.infoBus ? {infoLog: this.infoLog} : {}), accounting: {...this.environment.accounting}, events: {...this.events}, metrics,
      ...(this.recording ? {recording: this.recording} : {})};
  }
}

// ---------- Opt-in recording (Milestone V) ----------
export const RECORD_KEYS = Object.freeze(['admmPrice', 'mpcPlans', 'knowledge']);
// `record`: null/false (default, nothing extra), true (everything), or {admmPrice, mpcPlans, knowledge} booleans.
export function normalizeRecord(record) {
  if (record === null || record === undefined || record === false) return null;
  if (record === true) return Object.fromEntries(RECORD_KEYS.map(k => [k, true]));
  if (typeof record !== 'object') throw new Error('record must be boolean or an object');
  for (const k of Object.keys(record)) if (!RECORD_KEYS.includes(k)) throw new Error(`Unknown record option ${k}`);
  const out = Object.fromEntries(RECORD_KEYS.map(k => [k, Boolean(record[k])]));
  return Object.values(out).some(Boolean) ? out : null;
}
// One MPC decision for the planning view: per soft-row group, the predicted constrained output at k (value), its bound,
// the margin (≥ 0 satisfied without slack) and the slack used; plus the first-step decisions u0 (applied) and margin0
// (the agent's own spec margin at the current estimated state, k = 0). Groups: S1/S1target (cardiovascular, g_O2 in
// mL O2/min), S5 (cardiovascular, B̂ − Σr in L/min), S2 (nervous, T in °C), S3 (renal, Q_k in L/min).
export function planRecord(d) {
  const groups = {};
  for (const r of d.rows ?? []) {
    const g = (groups[r.group] ??= {k: [], value: [], bound: [], margin: [], slack: []});
    g.k.push(r.k); g.value.push(r.value); g.margin.push(r.margin); g.slack.push(r.slack);
  }
  // bound: value − margin for '>=' rows, value + margin for '<=' rows (S2 is the only '<=' group).
  for (const [name, g] of Object.entries(groups)) g.bound = g.value.map((v, i) => name === 'S2' ? v + g.margin[i] : v - g.margin[i]);
  return {t: d.t, agent: d.agent, status: d.status, iterations: d.iterations, margin0: d.margin0, urgency: d.urgency, u0: d.plan?.[0] ?? null,
    ...(d.guard ? {guard: d.guard} : {}), groups};
}

// ---------- Metrics (§12) ----------
export function stlSpecs(scenario) {
  const T = scenario.tEnd;
  const specs = {
    S1: {formula: always(0, T, predicate('gO2', '>=', 0)), at: 0},
    S2: {formula: always(0, T, predicate('temperature', '<=', SPECS.Tmax)), at: 0},
    S3: {formula: always(0, T, predicate('qKidneyPhys', '>=', SPECS.QkMin)), at: 0},
    S5: {formula: always(0, T, predicate('budgetMargin', '>=', -SPECS.epsS5)), at: 0}, // ε_S5 numerical tolerance (decision 18)
  };
  if (scenario.tExerciseEnd !== null) specs.S4 = {formula: eventually(0, SPECS.recoveryWindow, and(predicate('temperature', '<=', SPECS.recoveryHi), predicate('temperature', '>=', SPECS.recoveryLo))), at: scenario.tExerciseEnd};
  return specs;
}

export function computeMetrics(traj, scenario, acc, effort) {
  const n = traj.t.length, idx = [...Array(n).keys()];
  const trace = idx.map(i => ({time: traj.t[i], state: {gO2: traj.gO2[i], temperature: traj.temperature[i], qKidneyPhys: traj.qKidneyPhys[i], budgetMargin: traj.budgetMargin[i]}}));
  const stl = {};
  for (const [id, {formula, at}] of Object.entries(stlSpecs(scenario))) {
    const r = evaluateFormula(trace, formula, at);
    stl[id] = {status: r.status, satisfied: r.known ? r.satisfied : null, robustness: r.known ? r.robustness : null};
  }
  if (!stl.S4) stl.S4 = {status: 'not_applicable', satisfied: null, robustness: null};
  // Time in violation [s] on integer-second samples (each sample stands for 1 s); last sample excluded.
  const viol = (pred, from = 0, to = scenario.tEnd) => idx.filter(i => traj.t[i] >= from && traj.t[i] < to && pred(i)).length;
  const tx0 = scenario.tExerciseStart ?? scenario.tEnd;
  const max = k => Math.max(...traj[k]), min = k => Math.min(...traj[k]);
  return {
    stl,
    violationSeconds: {
      S1: viol(i => traj.gO2[i] < 0), S2: viol(i => traj.temperature[i] > SPECS.Tmax),
      S3: viol(i => traj.qKidneyPhys[i] < SPECS.QkMin), S5: viol(i => traj.budgetMargin[i] < -SPECS.epsS5),
      S5_preExercise: viol(i => traj.budgetMargin[i] < -SPECS.epsS5, 0, tx0),
    },
    fallbackSeconds: acc.fallbackSeconds,
    fallbackSecondsPreExercise: viol(i => traj.fallbackActive[i] === 1, 0, tx0),
    conflictSecondsExercise: scenario.tExerciseStart === null ? 0 : viol(i => traj.sumRequest[i] > traj.budget[i], scenario.tExerciseStart, scenario.tExerciseEnd),
    peakTemperature: max('temperature'), minGO2: min('gO2'), finalBloodVolume: traj.bloodVolume[n - 1], finalWaterDeficit: traj.waterDeficit[n - 1],
    peakHeartRate: max('heartRate'), peakCardiacOutput: max('cardiacOutput'), minBudget: min('budget'), peakLactate: max('lactate'),
    controlEffort: effort,
    cardiacSupport: cardiacSupportMetrics(traj),
    overshootPeak: acc.overshootPeak, overshootIntegralL: acc.overshootIntegralL,
    messages: {consensus: 0, admm: 0, mpc_plan: 0, info_request: 0, info_reply: 0, summary: 0},
  };
}

// Estimation RMSE per quantity and agent vs truth (§12, M3), over integer seconds 0…T_end where the agent has an
// estimate; `missingSeconds` counts samples without one. Truth is taken at observation time (derived under the
// actions in effect over [t−1, t), the quantities the agents measure).
export function estimationMetrics(traj) {
  const rmse = {}, missingSeconds = {}, n = traj.t.length;
  for (const q of ESTIMATED_QUANTITIES) {
    rmse[q] = {}; missingSeconds[q] = {};
    for (const a of AGENTS) {
      const est = traj[`est_${SHORT[a.id]}_${q}`], tru = traj[`true_${q}`];
      let se = 0, k = 0;
      for (let i = 0; i < n; i++) if (!Number.isNaN(est[i])) { se += (est[i] - tru[i]) ** 2; k++; }
      rmse[q][a.id] = k ? Math.sqrt(se / k) : null; missingSeconds[q][a.id] = n - k;
    }
  }
  return {rmse, missingSeconds, samples: n};
}

// Allocation summary over the run's allocation calls (M4): budget-unknown and infeasible calls, iterations, messages,
// optimality gap (ADMM only, vs centralized on identical inputs), and the error of the budget used vs true B (L/min).
export function allocationMetrics(log) {
  const known = log.filter(e => e.budgetKnown), it = known.map(e => e.iterations);
  const gaps = known.filter(e => e.gap !== undefined && e.gap !== null);
  const be = known.filter(e => e.budgetUsed !== null).map(e => e.budgetUsed - e.budgetTrue);
  const stat = a => a.length ? {mean: a.reduce((s, v) => s + v, 0) / a.length, max: Math.max(...a)} : {mean: null, max: null};
  return {calls: log.length, budgetUnknownCalls: log.length - known.length, infeasibleCalls: log.filter(e => !e.feasible).length,
    iterations: stat(it), messages: log.reduce((s, e) => s + e.messages, 0),
    notConverged: known.filter(e => e.converged === false).length, repairedCalls: known.filter(e => e.repaired > 0).length,
    gap: stat(gaps.map(e => e.gap)),
    // The relative gap is ill-conditioned when J_central ≈ 0 (budget barely binding); also reported over J_central ≥ 1e-3.
    gapBinding: stat(gaps.filter(e => e.Jcentral >= 1e-3).map(e => e.gap)), gapAbs: stat(gaps.map(e => e.gapAbs)), maxDeviation: stat(gaps.map(e => e.maxDeviation)),
    budgetCoverage: budgetCoverage(known),
    budgetError: be.length ? {mean: be.reduce((s, v) => s + v, 0) / be.length, rmse: Math.sqrt(be.reduce((s, v) => s + v * v, 0) / be.length),
      min: Math.min(...be), max: Math.max(...be)} : null};
}

// Coverage of the hub's budget uncertainty (M6, contract §7/§10): fraction of B̂-based calls with B̂ − z·σ_B ≤ true B
// (z = 2), whatever margin the run allocated with. Reported honestly; σ_B is not tuned.
export function budgetCoverage(known) {
  const calls = known.filter(e => e.budgetHat !== null && e.budgetHat !== undefined && Number.isFinite(e.sigmaB));
  const covered = calls.filter(e => e.budgetHat - BUDGET_MARGIN_Z * e.sigmaB <= e.budgetTrue).length;
  return calls.length ? {calls: calls.length, covered, fraction: covered / calls.length, z: BUDGET_MARGIN_Z} : null;
}

// Oscillation diagnostic for the cardiac support c (M4): total variation Σ|Δc| over the 1 s trace, reversals (sign
// changes of Δc, ignoring |Δc| < 1e-3), large reversals (same, ignoring |Δc| < 0.01; follow-up), and the largest
// single-second change with its time.
export function cardiacSupportMetrics(traj) {
  const c = traj.a_cardiac; let tv = 0, rev = 0, lastSign = 0, maxStep = 0, tMax = null, revL = 0, lastSignL = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1]; tv += Math.abs(d);
    if (Math.abs(d) > maxStep) { maxStep = Math.abs(d); tMax = traj.t[i]; }
    if (Math.abs(d) >= 1e-3) { const sg = Math.sign(d); if (lastSign && sg !== lastSign) rev++; lastSign = sg; }
    if (Math.abs(d) >= 0.01) { const sg = Math.sign(d); if (lastSignL && sg !== lastSignL) revL++; lastSignL = sg; }
  }
  return {totalVariation: tv, reversals: rev, reversalsLarge: revL, maxStep, tMaxStep: tMax};
}

// MPC summary per agent (M5, contract §12): solver status counts, iterations, wall-clock solve time [ms] (not
// deterministic), slack per row group, and how often each row group is active: by dual (> dualActive), by slack
// (> slackActive), or tight (predicted margin below m_ref; S5: below s5TightMargin). S4 (a penalty, not a row):
// predicted terminal-window |T − 37| outside the 0.5 °C band, or above half of it.
export function mpcMetrics(log) {
  const out = {};
  for (const e of log) {
    const a = (out[e.agent] ??= {decisions: 0, status: {}, iterations: {sum: 0, max: 0}, solveMs: {sum: 0, max: 0}, groups: {}});
    a.decisions++; a.status[e.status] = (a.status[e.status] ?? 0) + 1;
    a.iterations.sum += e.iterations; a.iterations.max = Math.max(a.iterations.max, e.iterations);
    a.solveMs.sum += e.solveMs; a.solveMs.max = Math.max(a.solveMs.max, e.solveMs);
    for (const [g, v] of Object.entries(e.activity)) {
      const s = (a.groups[g] ??= {decisions: 0, dual: 0, slack: 0, tight: 0, any: 0, slackTotal: 0, outsideBand: 0, halfBand: 0});
      s.decisions++;
      if (g === 'S4') { s.outsideBand += v.outsideBand ? 1 : 0; s.halfBand += v.halfBand ? 1 : 0; continue; }
      s.dual += v.dual ? 1 : 0; s.slack += v.slackUsed ? 1 : 0; s.tight += v.tight ? 1 : 0; s.any += v.dual || v.slackUsed || v.tight ? 1 : 0; s.slackTotal += v.slack;
    }
  }
  for (const a of Object.values(out)) {
    a.iterations = {mean: a.iterations.sum / a.decisions, max: a.iterations.max};
    a.solveMs = {mean: a.solveMs.sum / a.decisions, max: a.solveMs.max};
  }
  return out;
}

export function runScenario(options) { return new SimulationV3(options).run(); }
