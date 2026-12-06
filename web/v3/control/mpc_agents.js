// R3 local MPC agents with STL constraints (M5; contract §8): cardiovascular, nervous, renal. Respiratory and
// metabolic keep their M2 rule laws. Every cost weight, penalty and reference below is an educational-model
// assumption (contract §8 table), not a tuned or validated value.
//
// Each MPC agent, at every decision instant (t mod Δ = 0, Δ = 5 s), and holding its actions in between:
//  1. builds its operating point from its OWN information only: noisy observations, consensus estimates (M3), its
//     internal VO2 model (cardiovascular), its previous actions/request, and the plans received from the other
//     MPC agents over the mpc_plan channel (the coupling graph, contract §8);
//  2. linearizes the v3 1 s step map at that point WITHOUT clipping and WITHOUT the §2.4 fallback
//     (linearizeStep(..., {fallback: false})), keeps the rows/columns of its local states, holds the non-local
//     states at the operating point, and composes the affine model to Δ = 5 s with the input held;
//  3. solves a condensed QP (control/mpc.js) over H = 12 steps with its STL rows as soft constraints;
//  4. applies the first input, sends (r_i, w_i) to the allocator, and publishes its planned input sequence.
// The planned flow input is the requested commanded flow Q_i^cmd (the plan assumes grant = request).
import {PARAMS as P, STATE_KEYS, REST_STATE, SPECS, AGENTS, ACTION_SPEC, WEIGHT_BOUNDS, SENSOR_SIGMA, clamp} from '../core/contract.js';
import {linearizeStep, INPUT_KEYS} from '../environment/linearize.js';
import {vo2Target, vo2Step, vo2Tau, strokeVolumeOf, strokeVolumeFree, waterDeficitOf, effectiveIntensity} from '../environment/dynamics.js';
import {hubBudgetEstimate, hubBudgetSigma, BUDGET_MARGIN_Z} from '../allocation/registry.js';
import {NOMINAL_CAO2} from '../agents/rules.js';
import {solveMpc, composeAffine} from './mpc.js';
import {Vo2Model, consensusBelief, knowledgeRecord, ciFuse, agedReply, gO2Belief} from '../epistemic/knowledge.js';
import {permittedSkinBound} from '../epistemic/guard.js';

// Information action (R4, M6; contract §10): at most one info_request per 15 s, only while the nervous agent does not
// know whether muscleO2Safe holds.
export const INFO_ACTION = Object.freeze({cooldown: 15, ttl: 30});

export const MPC_AGENTS = Object.freeze(['cardiovascular', 'nervous', 'renal']);

// Educational-model assumptions (contract §8). Costs are written on normalized quantities: weight·((value − ref)/scale)².
export const MPC_PARAMS = Object.freeze({
  H: 12, delta: 5,                                           // steps, s per step (60 s horizon)
  qp: Object.freeze({epsAbs: 1e-6, epsRel: 0, maxIter: 4000}),
  // Slack penalties (linear + quadratic per unit of normalized slack). Priority: STL safety rows > own margin
  // targets > budget row (S5 is negotiated by ADMM; the hub's S5 row mainly moves its cardiac support c).
  penalty: Object.freeze({stl: Object.freeze({linear: 1e4, quad: 1e2}), target: Object.freeze({linear: 1e3, quad: 10}), budget: Object.freeze({linear: 1e2, quad: 1})}),
  // Reference margins m_ref (decision C): S1 max(0.15·VO2, z·σ_g) [mL O2/min] (M5 decision 3: uncertainty-aware,
  // σ_g = E_max·ĈaO2·σ_Qm, z = 2, consistent with the budget margin), S2 2 °C, S3 0.3 L/min. S5 row scale 1 L/min.
  mref: Object.freeze({S1: 0.15, S1z: 2, S2: 2.0, S3: 0.3, S5: 1.0}),
  // Hard limit on DEcreases of cardiac support per Δ step (M5 decision 4): δc = 1 − e^(−Δ/τ_Q) ≈ 0.393. B is affine in
  // c, and flows commanded down by the full support range shed only this fraction of the drop in one Δ (exact lag),
  // so B may fall per step at most what the flows can follow. A full 1 → 0 reduction takes ≥ 3 steps (15 s).
  cardiacDropPerStep: 1 - Math.exp(-5 / P.tauQ),
  // Skin request cap (M5 decision 2): Q_skin_sat; linear MPC would extrapolate the φ_skin = min(1, Q_s/Q_skin_sat) slope.
  skinRequestMax: P.QskinSat,
  s5TightMargin: 0.1,                                        // L/min, S5 counts as "tight" below this predicted margin (reporting only)
  tightFraction: 0.99,                                       // a row is "tight" when its margin < 0.99·m_ref (reporting only)
  cardiovascular: Object.freeze({wCardiac: 1, wRequest: 0.1, rateCardiac: 0.1, rateRequest: 0.01}), // effort on c, on r_m [per (L/min)²]
  nervous: Object.freeze({Tref: 37, Tscale: 0.5, wT: 10, wS4: 50, s4Window: 3, wSweat: 1, wSkin: 1, skinScale: 1.1, rateSweat: 0.1, rateSkin: 0.1}),
  renal: Object.freeze({BVref: 5.0, BVscale: 0.2, wBV: 10, Qkref: 1.1, Qkscale: 0.3, wQk: 1, wRet: 0.01, wRequest: 0.01, rateRet: 0.01, rateRequest: 0.1}),
  dualActive: 1e-3,                                          // a soft row is "active by dual" above this (normalized units)
  slackActive: 1e-6,
});

export const priorityWeight = u => 1 + 9 * (u / (1 + u)); // v2.1 map, contract §5.3
const zeros = n => new Array(n).fill(0);

// Reduced affine Δ-step model of the agent's local states (contract §8). Non-local states are held at the operating
// point; non-decision inputs are held at the operating point except `known` inputs (neighbour plans, per step).
export function localModel({state, actions, Qcmd, inp, local, decisions, known = {}, H, delta}) {
  const lin = linearizeStep(state, actions, Qcmd, inp, 1, {fallback: false});
  const {A, B, f0, x0, u0} = lin, nX = STATE_KEYS.length, nU = INPUT_KEYS.length;
  const sIdx = local.map(k => STATE_KEYS.indexOf(k)), dIdx = decisions.map(k => INPUT_KEYS.indexOf(k));
  if (sIdx.includes(-1) || dIdx.includes(-1)) throw new Error('Unknown local state or decision input');
  for (const k of Object.keys(known)) if (!INPUT_KEYS.includes(k)) throw new Error(`Unknown known input ${k}`);
  const c1 = f0.map((f, i) => f - A[i].reduce((s, a, j) => s + a * x0[j], 0) - B[i].reduce((s, b, j) => s + b * u0[j], 0));
  const ALL = sIdx.map(i => sIdx.map(j => A[i][j])), BLD = sIdx.map(i => dIdx.map(j => B[i][j]));
  const nonLocal = [...Array(nX).keys()].filter(j => !sIdx.includes(j)), nonDec = [...Array(nU).keys()].filter(j => !dIdx.includes(j));
  const composed = composeAffine({A: ALL, B: BLD, c: zeros(sIdx.length)}, delta);
  const c = [];
  for (let k = 0; k < H; k++) {
    const uk = j => (known[INPUT_KEYS[j]] ? known[INPUT_KEYS[j]][k] : u0[j]);
    const d = sIdx.map(i => c1[i] + nonLocal.reduce((s, j) => s + A[i][j] * x0[j], 0) + nonDec.reduce((s, j) => s + B[i][j] * uk(j), 0));
    c.push(composeAffine({A: ALL, B: BLD, c: d}, delta).c);
  }
  return {A: composed.A, B: composed.B, c, x0: sIdx.map(i => x0[i])};
}

// Value of a neighbour's published plan sequence at prediction step k, shifted by the elapsed steps, last value held.
export function planValue(plan, key, k, time, delta) {
  const seq = plan?.[key];
  if (!Array.isArray(seq) || !seq.length) return null;
  const shift = Math.max(0, Math.round((time - plan.t0) / delta));
  return seq[Math.min(seq.length - 1, k + shift)];
}

// Summary of one MPC solution per soft-row group: slack used, active by dual / by slack, tight (margin below m_ref).
function rowActivity(rows, tightOf) {
  const out = {};
  for (const r of rows) {
    const g = (out[r.group] ??= {slack: 0, dual: false, slackUsed: false, tight: false, minMargin: Infinity});
    g.slack += r.slack; g.dual ||= r.dual > MPC_PARAMS.dualActive; g.slackUsed ||= r.slack > MPC_PARAMS.slackActive;
    g.tight ||= tightOf(r); g.minMargin = Math.min(g.minMargin, r.margin);
  }
  return out;
}

class MpcAgentBase {
  // params: optional overrides of MPC_PARAMS (diagnostics, e.g. {qp: {scaling: 0}}).
  constructor(id, {budgetMargin = 'none', params = {}} = {}) {
    const spec = AGENTS.find(a => a.id === id); if (!spec) throw new Error(`Unknown agent ${id}`);
    this.id = id; this.spec = spec; this.budgetMargin = budgetMargin; this.isMpc = true;
    this.action = Object.fromEntries(spec.actions.map(k => [k, 0])); this.request = {r: P.qRest[spec.flow], w: 1};
    this.plan = null; this.warm = null; this.lastDecision = null;
    this.p = {...MPC_PARAMS, ...params, qp: {...MPC_PARAMS.qp, ...(params.qp ?? {})}};
  }
  bound(actions) { return Object.fromEntries(Object.entries(actions).map(([k, v]) => [k, clamp(v, ACTION_SPEC[k][0], ACTION_SPEC[k][1])])); }
  // Called every second by the engine; solves only at decision instants and otherwise holds.
  decide(ctx) {
    this.everySecond?.(ctx);
    if (ctx.time % this.p.delta === 0) {
      const plans = Object.fromEntries((ctx.inbox ?? []).filter(m => m.kind === 'mpc_plan').map(m => [m.from, m.payload]));
      this.lastDecision = this.solve({...ctx, plans});
    } else this.lastDecision = null;
    this.held?.(ctx);
    return {actions: {...this.action}, request: {...this.request}};
  }
  // margin0/mref0: the agent's own spec margin at the current estimated state x_0 (k = 0 of the predicted trajectory).
  finish(res, {time, rows, flowKey, actionKeys, mrefOf, tightOf, margin0, mref0}) {
    const u0 = res.U[0];
    this.action = this.bound({...this.action, ...Object.fromEntries(actionKeys.map((k, i) => [k, u0[i]]))});
    const r = clamp(u0[actionKeys.length], P.qMin[flowKey], P.qMax[flowKey]);
    // Weight from the predicted tightness of the agent's own spec row (decision C): u = max_{k=0…H} (1 − margin_k/m_ref)⁺,
    // where k = 0 is the current estimated state (the plan assumes grant = request, so an ongoing squeeze of the
    // agent's flow by the allocator or the fallback shows up only at k = 0).
    const own = res.rows.filter(row => row.group === rows);
    const u = Math.max(0, 1 - margin0 / mref0, ...own.map(row => 1 - row.margin / mrefOf(row)));
    this.request = {r, w: clamp(priorityWeight(u), WEIGHT_BOUNDS[0], WEIGHT_BOUNDS[1])};
    this.warm = res.warm;
    return {t: time, agent: this.id, status: res.status, iterations: res.iterations, solveMs: res.solveMs, r, w: this.request.w, urgency: u, margin0,
      activity: rowActivity(res.rows, tightOf), plan: res.U, predicted: res.X, rows: res.rows};
  }
}

// Cardiovascular (hub): local states R, Q_m, VO2; decisions c, r_m; rows S1 (+ own margin target) and S5.
export class MpcCardiovascular extends MpcAgentBase {
  constructor(opts) { super('cardiovascular', opts); this.vo2Model = P.VO2base; this.lastE = 0; }
  everySecond({E = 0, dt = 1}) {
    // Internal muscle VO2 model, same as the R1 agent (plant kinetics, exact discretization, driven by the known E).
    this.vo2Model = vo2Step(this.vo2Model, vo2Target(this.lastE), dt); // P: τ_on 35 s / τ_off 50 s
    this.lastE = E;
  }
  solve({obs, E = 0, estimates = {}, time, plans, environment}) {
    const p = this.p, H = p.H, g = p.cardiovascular, caHat = estimates.CaO2 ?? NOMINAL_CAO2, bvHat = estimates.BV ?? null;
    // P: W from the hub's B̂V; T is held at 37 (the hub does not observe T), so its HR prediction omits the thermal
    // HR term: conservative (underestimates HR and hence B).
    const state = {...REST_STATE, heartRate: obs.heartRate, qMuscle: obs.qMuscle, vo2Muscle: this.vo2Model, waterDeficit: waterDeficitOf(bvHat ?? P.BV0), hemoglobin: P.Hb0};
    const nerv = plans.nervous, ren = plans.renal;
    const nHeld = nerv?.autonomicDrive ?? 0;
    const inp = {exercise: E, oxygen_fault: 0, fluid_loss: 0, glucose_drain: 0, hemoglobin_loss: 0, meal: 0, drink: 0, environment};
    const model = localModel({state, actions: {cardiac: this.action.cardiac, autonomicDrive: nHeld}, Qcmd: {m: this.request.r, s: P.qRest.s, k: P.qRest.k}, inp,
      local: ['heartRate', 'qMuscle', 'vo2Muscle'], decisions: ['cardiac', 'Qcmd_m'], known: {autonomicDrive: zeros(H).map(() => nHeld)}, H, delta: p.delta});
    // Predicted VO2 (independent of the decisions): exact lag toward VO2_target(E), E held over the horizon.
    const tauV = vo2Tau(this.vo2Model, vo2Target(E)); // direction is constant over the horizon (E held)
    const vo2 = k => vo2Target(E) + (this.vo2Model - vo2Target(E)) * Math.exp(-k * p.delta / tauV);
    const sigmaG = P.Emax * caHat * SENSOR_SIGMA.qMuscle;                     // mL O2/min, first-order g error from the Q_m sensor
    const mrefS1 = v => Math.max(p.mref.S1 * Math.max(v, P.VO2base), p.mref.S1z * sigmaG);
    const soft = [];
    for (let k = 1; k <= H; k++) {
      const scale = mrefS1(vo2(k)), cx = [0, P.Emax * caHat, -1];
      soft.push({group: 'S1', k, cx, sense: '>=', bound: 0, scale, ...p.penalty.stl});
      soft.push({group: 'S1target', k, cx, sense: '>=', bound: scale, scale, ...p.penalty.target});
    }
    // S5 row (hub only, decision B): B̂(R_k, c_k) − Σ_{j≠m} r̂_j(k) − r_m(k) ≥ margin, B̂ linearized at (R_obs, c_prev).
    const Eeff = effectiveIntensity(this.vo2Model); // P: SV and Q_other follow the lagged intensity (exact V̂)
    const B0 = hubBudgetEstimate({heartRate: obs.heartRate, bvHat, cardiac: this.action.cardiac, E: Eeff});
    let sigmaB = null;
    if (B0 !== null) {
      // P: B̂ = (1 − f_cor)·CO − Q_brain − Q_spl(E) (coronary share f_cor of CO), SV with the exercise factor.
      const c0 = this.action.cardiac, sv = strokeVolumeOf(bvHat, c0, Eeff), svFree = strokeVolumeFree(bvHat, c0, Eeff), kc = 1 - P.coronaryFraction;
      const dBdR = kc * sv / 1000, dBdc = sv === svFree ? kc * obs.heartRate * strokeVolumeFree(bvHat, 0, Eeff) * P.aSV / 1000 : 0;
      sigmaB = hubBudgetSigma({heartRate: obs.heartRate, bvHat, sigmaBV: estimates.sigma?.BV ?? Infinity, cardiac: c0, E: Eeff});
      const margin = this.budgetMargin === 'sigma' ? BUDGET_MARGIN_Z * sigmaB : 0;
      // Others' requests: from their plans; before any plan arrives, the consensus ΣR minus own share (held), else rest.
      const othersHeld = estimates.sumR !== null && estimates.sumR !== undefined ? estimates.sumR - estimates.ownR : P.qRest.s + P.qRest.k;
      for (let k = 0; k < H; k++) {
        const rs = planValue(nerv, 'r', k, time, p.delta), rk = planValue(ren, 'r', k, time, p.delta);
        const others = rs !== null && rk !== null ? rs + rk : othersHeld;
        soft.push({group: 'S5', k, cx: [dBdR, 0, 0], cu: [dBdc, -1], c0: B0 - dBdR * obs.heartRate - dBdc * c0 - others, sense: '>=', bound: margin, scale: p.mref.S5, ...p.penalty.budget});
      }
    }
    const res = solveMpc({H, x0: model.x0, model, uMin: [0, P.qMin.m], uMax: [1, P.qMax.m], R: [g.wCardiac, g.wRequest], uRef: [0, 0],
      S: [g.rateCardiac, g.rateRequest], uPrev: [this.action.cardiac, this.request.r], rateMin: [-p.cardiacDropPerStep, -Infinity], soft}, {qp: p.qp, warm: this.warm});
    const out = this.finish(res, {time, rows: 'S1', flowKey: 'm', actionKeys: ['cardiac'], mrefOf: r => r.scale,
      tightOf: r => (r.group === 'S5' ? r.margin < p.s5TightMargin : r.margin < p.tightFraction * r.scale),
      margin0: P.Emax * caHat * obs.qMuscle - this.vo2Model, mref0: mrefS1(this.vo2Model)});
    out.budgetHat = B0; out.sigmaB = sigmaB;
    this.plan = {t0: time, cardiac: res.U.map(u => u[0]), r: res.U.map(u => u[1])};
    return out;
  }
  // info_reply payload (R4, contract §10): the hub's fresh ĝ_O2 from its own Q_m observation (sensor σ), its consensus
  // ĈaO2 (σ̂) and its exact VO2 model value V̂ (decision 33). caO2Hat lets the receiver age the reply's σ.
  answerInfoRequest({obs, estimates = {}, E = 0, time}) {
    const caO2Hat = estimates.CaO2 ?? NOMINAL_CAO2, sigmaCa = estimates.CaO2 === null || estimates.CaO2 === undefined ? Infinity : estimates.sigma?.CaO2 ?? Infinity;
    const b = gO2Belief({Qm: obs.qMuscle, CaO2: caO2Hat, sigmaQm: SENSOR_SIGMA.qMuscle, sigmaCaO2: sigmaCa, vo2: this.vo2Model});
    return {gHat: b.gHat, sigma: b.sigma, tSample: time, caO2Hat};
  }
}

// Nervous: local states T, Q_s; decisions sweat, r_s; row S2; S4 as a terminal-window penalty. n = v2.1 law every second.
// R4 (M6): `guard` bounds r_s by the epistemically permitted set U^K; `infoAction` enables the info_request query and
// fusion of the reply by covariance intersection (scalar case: the estimate with the smaller current σ).
export class MpcNervous extends MpcAgentBase {
  constructor(id = 'nervous', opts = {}) {
    super('nervous', opts);
    this.guard = Boolean(opts.guard); this.infoAction = Boolean(opts.infoAction);
    this.vo2 = new Vo2Model(); this.reply = null; this.lastQuery = -Infinity; this.record = null; this.query = false;
  }
  everySecond({obs, E = 0, estimates = {}, inbox = [], time}) {
    this.action.autonomicDrive = 0; // P (D1): n has no physiological effect; inert slot kept at 0
    this.query = false;
    if (!this.guard && !this.infoAction) return;
    const vo2 = this.vo2.step(E);
    for (const m of inbox) if (m.kind === 'info_reply' && (!this.reply || m.payload.tSample > this.reply.tSample)) this.reply = m.payload;
    const own = consensusBelief(estimates, vo2);
    const fused = this.infoAction ? ciFuse(own, agedReply(this.reply, time, INFO_ACTION.ttl)) : own;
    this.record = knowledgeRecord('nervous', fused);
    if (this.infoAction && this.record.unknown && time - this.lastQuery >= INFO_ACTION.cooldown) { this.query = true; this.lastQuery = time; }
  }
  solve({obs, E = 0, time, environment}) {
    const p = this.p, H = p.H, g = p.nervous;
    const state = {...REST_STATE, temperature: obs.temperature, qSkin: obs.qSkin, heartRate: obs.heartRate};
    const inp = {exercise: E, oxygen_fault: 0, fluid_loss: 0, glucose_drain: 0, hemoglobin_loss: 0, meal: 0, drink: 0, environment};
    const model = localModel({state, actions: {sweat: this.action.sweat, autonomicDrive: this.action.autonomicDrive}, Qcmd: {m: P.qRest.m, s: this.request.r, k: P.qRest.k}, inp,
      local: ['temperature', 'qSkin'], decisions: ['sweat', 'Qcmd_s'], H, delta: p.delta});
    const terms = [], soft = [];
    for (let k = 1; k <= H; k++) {
      terms.push({k, cx: [1, 0], ref: g.Tref, weight: g.wT / g.Tscale ** 2});
      if (k > H - g.s4Window) terms.push({k, cx: [1, 0], ref: g.Tref, weight: g.wS4 / g.Tscale ** 2}); // S4 terminal-window penalty
      soft.push({group: 'S2', k, cx: [1, 0], sense: '<=', bound: SPECS.Tmax, scale: p.mref.S2, ...p.penalty.stl});
    }
    const sw = P.sweatMax;
    // Epistemic guard (R4): r_s ≤ Q_s0 unless K_nervous(muscleO2Safe).
    const skinMax = this.guard ? Math.min(p.skinRequestMax, permittedSkinBound(this.record)) : p.skinRequestMax;
    const res = solveMpc({H, x0: model.x0, model, uMin: [0, P.qMin.s], uMax: [sw, skinMax], uScale: [sw, 1],
      R: [g.wSweat / sw ** 2, g.wSkin / g.skinScale ** 2], uRef: [0, P.qRest.s], S: [g.rateSweat / sw ** 2, g.rateSkin / g.skinScale ** 2],
      uPrev: [this.action.sweat, this.request.r], terms, soft}, {qp: p.qp, warm: this.warm});
    const out = this.finish(res, {time, rows: 'S2', flowKey: 's', actionKeys: ['sweat'], mrefOf: () => p.mref.S2, tightOf: r => r.margin < p.tightFraction * p.mref.S2,
      margin0: SPECS.Tmax - obs.temperature, mref0: p.mref.S2});
    // S4 activity (penalty, not a row): predicted terminal-window |T − 37| outside the band (0.5 °C) / above half of it.
    const dev = Math.max(...res.X.slice(H - g.s4Window + 1).map(x => Math.abs(x[0] - g.Tref)));
    out.activity.S4 = {outsideBand: dev > SPECS.recoveryHi - g.Tref, halfBand: dev > (SPECS.recoveryHi - g.Tref) / 2, maxDeviation: dev};
    if (this.guard) out.guard = {blocked: skinMax < p.skinRequestMax, bound: skinMax, atBound: skinMax < p.skinRequestMax && res.U[0][1] >= skinMax - 1e-6};
    this.plan = {t0: time, sweat: res.U.map(u => u[0]), r: res.U.map(u => u[1]), autonomicDrive: this.action.autonomicDrive};
    return out;
  }
  held() { this.plan && (this.plan.autonomicDrive = this.action.autonomicDrive); }
}

// Renal: local states BV, Q_k; decisions retention, r_k; row S3; nervous sweat plan is a known input (BV loss).
export class MpcRenal extends MpcAgentBase {
  solve({obs, E = 0, estimates = {}, time, plans, environment}) {
    const p = this.p, H = p.H, g = p.renal, nerv = plans.nervous;
    const bv = estimates.BV ?? P.BV0 * obs.hydration;
    const state = {...REST_STATE, waterDeficit: waterDeficitOf(bv), qKidney: obs.qKidney};
    const inp = {exercise: E, oxygen_fault: 0, fluid_loss: 0, glucose_drain: 0, hemoglobin_loss: 0, meal: 0, drink: 0, environment};
    const sweatPlan = zeros(H).map((_, k) => planValue(nerv, 'sweat', k, time, p.delta) ?? 0);
    const model = localModel({state, actions: {retention: this.action.retention, sweat: sweatPlan[0]}, Qcmd: {m: P.qRest.m, s: P.qRest.s, k: this.request.r}, inp,
      local: ['waterDeficit', 'qKidney'], decisions: ['retention', 'Qcmd_k'], known: {sweat: sweatPlan}, H, delta: p.delta});
    const terms = [], soft = [];
    for (let k = 1; k <= H; k++) {
      // P: local state is W (BV derived). ((BV − BVref)/BVscale)² rewritten exactly in W: BV = BV0 − f·W.
      terms.push({k, cx: [1, 0], ref: waterDeficitOf(g.BVref), weight: g.wBV / (g.BVscale / P.plasmaFraction) ** 2});
      terms.push({k, cx: [0, 1], ref: g.Qkref, weight: g.wQk / g.Qkscale ** 2});
      soft.push({group: 'S3', k, cx: [0, 1], sense: '>=', bound: SPECS.QkMin, scale: p.mref.S3, ...p.penalty.stl});
    }
    const rmax = ACTION_SPEC.retention[1];
    const res = solveMpc({H, x0: model.x0, model, uMin: [0, P.qMin.k], uMax: [rmax, P.qMax.k],
      R: [g.wRet / rmax ** 2, g.wRequest / g.Qkscale ** 2], uRef: [0, g.Qkref], S: [g.rateRet / rmax ** 2, g.rateRequest / g.Qkscale ** 2],
      uPrev: [this.action.retention, this.request.r], terms, soft}, {qp: p.qp, warm: this.warm});
    const out = this.finish(res, {time, rows: 'S3', flowKey: 'k', actionKeys: ['retention'], mrefOf: () => p.mref.S3, tightOf: r => r.margin < p.tightFraction * p.mref.S3,
      margin0: obs.qKidney - SPECS.QkMin, mref0: p.mref.S3});
    this.plan = {t0: time, retention: res.U.map(u => u[0]), r: res.U.map(u => u[1])};
    return out;
  }
}

export function createMpcAgent(id, opts) {
  if (id === 'cardiovascular') return new MpcCardiovascular(opts);
  if (id === 'nervous') return new MpcNervous('nervous', opts);
  if (id === 'renal') return new MpcRenal('renal', opts);
  throw new Error(`No MPC agent for ${id}`);
}
