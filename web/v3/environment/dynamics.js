// v3 environment (contract §2). Owns the true physiological state; agents never read it directly.
// Rates are in state units per minute; explicit Euler from the pre-step state; clamp is a numerical guardrail.
// Milestone P (physiology grounding): HR, VO2, heat, SV, Q_other, sweat and fluids use the literature-based parameters
// of contract §2.10. The algorithms (consensus, ADMM, MPC, STL, guard) are unchanged.
import {STATE_SPEC, STATE_KEYS, PARAMS as P, FLOWS, ACTION_SPEC, PROCESS_SIGMA, clamp, zeroActions} from '../core/contract.js';

export const saturation = p => 1 / (1 + (26.8 / p) ** 2.7);

// Physical flow fallback (§2.4). Q, qMin are {m,s,k}; B in L/min. Returns {m,s,k}; Σ ≤ max(0,B).
// Deviation note (documented in contract): B is floored at 0 so that floors are never scaled negative.
export function fallback(Q, B, qMin = P.qMin) {
  const budget = Math.max(0, B);
  const total = FLOWS.reduce((s, i) => s + Q[i], 0);
  if (total <= budget) return {m: Q.m, s: Q.s, k: Q.k};
  const floorSum = FLOWS.reduce((s, i) => s + qMin[i], 0);
  const out = {};
  if (floorSum <= budget) {
    const excess = FLOWS.reduce((s, i) => s + Math.max(0, Q[i] - qMin[i]), 0);
    const theta = (budget - floorSum) / excess; // excess > 0 here because total > budget ≥ floorSum
    for (const i of FLOWS) out[i] = Q[i] < qMin[i] ? Q[i] : qMin[i] + theta * (Q[i] - qMin[i]);
  } else {
    for (const i of FLOWS) out[i] = qMin[i] * budget / floorSum;
  }
  return out;
}

// ---------- Model functions shared by the plant and the agents' internal models (agents know the parameters) ----------
// Oxygen uptake (§2.5). E = fraction of VO2 reserve.
export const vo2TotalOf = E => P.VO2rest + E * (P.VO2max - P.VO2rest);           // L/min, whole body (steady state)
export const vo2Target = E => P.VO2base + P.kEx * E;                              // mL O2/min, steady-state muscle VO2
// Asymmetric VO2 kinetics: τ_on when VO2 rises toward its target, τ_off when it falls (exact ZOH step).
export const vo2Tau = (vo2, target) => (target >= vo2 ? P.tauVO2on : P.tauVO2off);
export const lagFactor = (h, tau) => 1 - Math.exp(-h / tau);
export const vo2Step = (vo2, target, h) => vo2 + lagFactor(h, vo2Tau(vo2, target)) * (target - vo2);
// Lagged metabolic intensity (P, option 1; assumption): E_eff = (VO2_muscle − VO2_base)/k_ex ∈ [0, 1]. It drives the SV
// exercise factor and the splanchnic reduction, which follow the metabolic state (muscle pump / venous return,
// sympathetic-metabolic vasoconstriction) rather than the motor command, so B falls gradually after exercise.
export const effectiveIntensity = vo2 => clamp((vo2 - P.VO2base) / P.kEx, 0, 1);
// Heat production (§2.6): M_rest + (1 − GE)·(M_total − M_rest), M = VO2_total·20.9 kJ/L / 60 [W]. Follows E directly.
export const heatProduction = E => P.Mrest + (1 - P.GE) * (vo2TotalOf(E) * P.energyEq / 60 - P.Mrest);
// Evaporative efficiency vs relative humidity (Belval & Jay 2018 endpoints; linear form = assumption).
export const evapEfficiency = rh => clamp(P.evapEffDry - P.evapEffSlope * (rh - P.evapEffRH0), P.evapEffHumid, P.evapEffDry);
export const EVAP_PER_SWEAT = 1000 * P.latentHeat / 60;                           // W per (L/min) of sweat fully evaporated
// Fluids (§2.7).
export const bloodVolumeOf = W => P.BV0 - P.plasmaFraction * W;                   // L
export const waterDeficitOf = BV => (P.BV0 - BV) / P.plasmaFraction;              // L (inverse, for agents' models)
export const waterDeficitPct = W => 100 * W / P.bodyMass;                         // % body mass
// Circulation (§2.4, §2.5). The `E` argument of the SV and Q_other functions is the LAGGED intensity E_eff (below).
export const caO2Of = (paO2, Hb) => 10 * (1.34 * Hb * saturation(paO2) + 0.003 * paO2); // mL O2/L
export const svExerciseFactor = E => 1 + P.svExRise * Math.min(1, Math.max(0, E) / P.svExPlateau);
export const strokeVolumeFree = (BV, c, E = 0) => P.SV0 * (BV / P.BV0) ** P.alphaSV * svExerciseFactor(E) * (1 + P.aSV * c); // mL, unclamped
export const strokeVolumeOf = (BV, c, E = 0) => clamp(strokeVolumeFree(BV, c, E), P.SVmin, P.SVmax); // mL
// Q_other (fixed beds): brain + coronary (5 % of CO) + splanchnic (falls with E). The "other" 0.25 L/min bed is the
// residual B − ΣQ^phys (decision D2), so regional flows always sum to CO.
export const qOtherOf = (E, CO) => P.Qbrain + P.coronaryFraction * CO + P.Qsplanchnic0 * (1 - P.splanchnicDrop * E); // L/min
export const budgetOf = (CO, E) => CO - qOtherOf(E, CO);                         // L/min
// Heart-rate target (§2.5): HRR fraction ≈ VO2R fraction, plus thermal, dehydration and cardiac-support terms.
export const heartRateTarget = (E, T, W, c) =>
  clamp(P.HRrest + E * (P.HRmax - P.HRrest) + P.kT * Math.max(0, T - 37) + P.kW * waterDeficitPct(W) + P.kC * c, 40, P.HRmax);

// ---------- Respiration (P2, §2.5a): West, Respiratory Physiology; Guyton & Hall ----------
export const respiratoryExchangeRatio = E => P.RERrest + P.RERslope * E;                     // –
export const vco2Of = E => respiratoryExchangeRatio(E) * vo2TotalOf(E) * 1000;               // mL/min (follows E directly)
export const alveolarVentilation = v => P.VArest + v * (P.VAmax - P.VArest);                 // L/min, action v ∈ [0, 1]
// Alveolar ventilation equation PaCO2 = 0.863·VCO2/VA, written as 40·(VCO2/200)·(VA_rest/VA) (algebraically identical
// because VA_rest = 0.863·200/40) so that rest is exactly 40 mmHg in floating point.
const VCO2_REST = P.RERrest * P.VO2rest * 1000;                                               // 200 mL/min
// The target is clamped to the PaCO2 state bounds [20, 80] mmHg (numerical guardrail moved into the target, as for the
// HR target), so the exact PaO2 cascade step stays consistent; it binds only without a ventilatory response (e.g. R0).
export const paco2Equilibrium = (E, v) => clamp(P.PaCO2ref * (vco2Of(E) / VCO2_REST) * (P.VArest / alveolarVentilation(v)), STATE_SPEC.co2[1], STATE_SPEC.co2[2]); // mmHg
export const alveolarGradient = (E, fault = 0) => P.AaGrest + P.AaGslope * E + P.AaGfault * fault; // mmHg
// Alveolar gas equation PAO2 = FiO2·(760 − 47) − PaCO2/RER (FiO2 = 0.21·O), PaO2 = PAO2 − A–a gradient.
export const pao2Equilibrium = (E, paco2, oxygen = 1, fault = 0) =>
  P.FiO2 * oxygen * (P.Patm - P.PH2O) - paco2 / respiratoryExchangeRatio(E) - alveolarGradient(E, fault); // mmHg
export const deadSpaceFraction = E => P.VDVTrest - (P.VDVTrest - P.VDVTex) * Math.min(1, Math.max(0, E) / P.VDVTplateau);
export const minuteVentilation = (E, v) => alveolarVentilation(v) / (1 - deadSpaceFraction(E));   // L/min
export const respiratoryRateOf = (E, v) => minuteVentilation(E, v) / (P.VTrest + P.VTslope * v); // /min, display only

// Derived quantities (§2.3). s: state, a: actions, Qcmd: commanded flows, E: exercise intensity.
// fallback = false (MPC prediction only, contract §8) uses the flow state as the physical flow (no §2.4 fallback).
export function derive(s, a, Qcmd, E, {fallback: useFallback = true} = {}) {
  const spo2 = 100 * saturation(s.paO2);
  const bloodVolume = bloodVolumeOf(s.waterDeficit);
  const hbConc = s.hemoglobin * P.BV0 / bloodVolume;                   // g/dL, hemoconcentration
  const caO2 = caO2Of(s.paO2, hbConc);
  const Eeff = effectiveIntensity(s.vo2Muscle);                       // lagged metabolic intensity (SV, splanchnic)
  const strokeVolume = strokeVolumeOf(bloodVolume, a.cardiac, Eeff);
  const cardiacOutput = s.heartRate * strokeVolume / 1000;
  const qOther = qOtherOf(Eeff, cardiacOutput);
  const budget = cardiacOutput - qOther;
  const Q = {m: s.qMuscle, s: s.qSkin, k: s.qKidney};
  const sumQ = Q.m + Q.s + Q.k;
  const qPhys = useFallback ? fallback(Q, budget) : {m: Q.m, s: Q.s, k: Q.k};
  const vo2 = s.vo2Muscle; // VO2 state (first-order kinetics toward vo2Target(E))
  const gO2 = qPhys.m * caO2 * P.Emax - vo2;
  const sumQcmd = Qcmd.m + Qcmd.s + Qcmd.k;
  return {
    Eeff, bloodVolume, hydration: bloodVolume / P.BV0, waterDeficitPct: waterDeficitPct(s.waterDeficit), hbConc,
    spo2, caO2, strokeVolume, cardiacOutput, qOther, budget,
    qMusclePhys: qPhys.m, qSkinPhys: qPhys.s, qKidneyPhys: qPhys.k,
    qResidual: budget - (qPhys.m + qPhys.s + qPhys.k),
    sumQ, sumQcmd, fallbackActive: sumQ > Math.max(0, budget), overshoot: Math.max(0, sumQ - budget),
    vo2Target: vo2Target(E), vo2Total: vo2TotalOf(E), heartRateTarget: heartRateTarget(E, s.temperature, s.waterDeficit, a.cardiac),
    gO2, budgetMargin: budget - sumQcmd, perfusionIndex: cardiacOutput / P.CO0,
    // P2 respiration (display/validation; the states paO2, co2 carry the dynamics).
    vco2: vco2Of(E), alveolarVentilation: alveolarVentilation(a.ventilation), minuteVentilation: minuteVentilation(E, a.ventilation),
    veVco2: minuteVentilation(E, a.ventilation) / (vco2Of(E) / 1000), respiratoryRate: respiratoryRateOf(E, a.ventilation),
  };
}

// Right-hand sides (§2.5–§2.7) in units/min, all from the pre-step state.
export function rates(s, a, Qcmd, inp, opts = {}) {
  const d = derive(s, a, Qcmd, inp.exercise, opts);
  const E = inp.exercise, env = inp.environment;
  const deficit = clamp(Math.max(0, -d.gO2) / Math.max(s.vo2Muscle, 1e-9), 0, 1);
  const evapEff = evapEfficiency(env.humidity);
  const phiSkin = Math.min(1, d.qSkinPhys / P.QskinSat);
  const Hprod = heatProduction(E);                                                          // W
  const Hevap = EVAP_PER_SWEAT * evapEff * phiSkin * a.sweat;                               // W
  const Hloss = P.kSkin * d.qSkinPhys * (s.temperature - env.ambient) + Hevap;              // W
  const urine = P.u0 * (d.qKidneyPhys / P.Qk0) * (1 - a.retention);                         // L/min
  const drink = P.drink0 + inp.drink * P.kDrink + (inp.drink_sweat_fraction ?? 0) * a.sweat; // L/min (incl. basal)
  const kQ = 60 / P.tauQ;                                                                    // min⁻¹
  const r = {
    // P2: exact lags toward the alveolar gas / alveolar ventilation equations (continuous derivatives for diagnostics).
    paO2: (60 / P.tauO2) * (pao2Equilibrium(E, s.co2, env.oxygen, inp.oxygen_fault) - s.paO2),
    co2: (60 / P.tauCO2) * (paco2Equilibrium(E, a.ventilation) - s.co2),
    // P: exact first-order lag toward HR_target (τ_HR); continuous derivative reported for diagnostics.
    heartRate: (60 / P.tauHR) * (d.heartRateTarget - s.heartRate),
    glucose: .12 * (92 - s.glucose) + 14 * inp.meal - 8 * inp.glucose_drain - 4 * E + 10 * a.glucagon - 12 * s.insulinEffect,
    insulinEffect: .5 * (a.insulin - s.insulinEffect),
    temperature: 60 * (Hprod - Hloss) / P.Cbody,
    // v2.1 lactate form with v3 deficit d (§2.5).
    lactate: .4 * (1 - s.lactate) + 1.8 * deficit + .2 * E,
    hemoglobin: .5 * (14 - 5 * inp.hemoglobin_loss - s.hemoglobin),
    // Body water deficit (§2.7): sweat + urine − drink + fluid loss.
    waterDeficit: a.sweat + urine - drink + inp.fluid_loss * P.kLoss,
    // First-order lags (§2.4, §2.5): continuous derivatives, reported for diagnostics.
    // The step map integrates these states EXACTLY (see LAG_STATES), not with Euler.
    qMuscle: kQ * (Qcmd.m - s.qMuscle),
    qSkin: kQ * (Qcmd.s - s.qSkin),
    qKidney: kQ * (Qcmd.k - s.qKidney),
    vo2Muscle: (60 / vo2Tau(s.vo2Muscle, d.vo2Target)) * (d.vo2Target - s.vo2Muscle),
  };
  return {rates: r, derived: d, aux: {deficit, evapEff, phiSkin, Hprod, Hevap, Hloss, urine, drink}};
}

export function clampActions(a) {
  const out = zeroActions();
  for (const k of Object.keys(ACTION_SPEC)) out[k] = clamp(a?.[k] ?? 0, ACTION_SPEC[k][0], ACTION_SPEC[k][1]);
  return out;
}

// First-order lag states integrated with the exact zero-order-hold discretization (approved M2 decision):
//   x ← x + (1 − exp(−h/τ))·(target − x). Targets (and τ) are evaluated from the pre-step state and held over the step.
export const LAG_STATES = Object.freeze({
  // P2: the PaO2 target follows PaCO2 (alveolar gas equation), which itself lags; the pair is a cascade of two
  // first-order lags and is stepped EXACTLY by paO2CascadeStep (stepNoNoise). This entry gives τ and the target at the
  // pre-step PaCO2 (used for diagnostics only).
  paO2: {tau: () => P.tauO2, target: (a, Qcmd, inp, s) => pao2Equilibrium(inp.exercise, s.co2, inp.environment.oxygen, inp.oxygen_fault), cascade: true},
  co2: {tau: () => P.tauCO2, target: (a, Qcmd, inp) => paco2Equilibrium(inp.exercise, a.ventilation)},
  heartRate: {tau: () => P.tauHR, target: (a, Qcmd, inp, s) => heartRateTarget(inp.exercise, s.temperature, s.waterDeficit, a.cardiac)},
  qMuscle: {tau: () => P.tauQ, target: (a, Qcmd) => Qcmd.m},
  qSkin: {tau: () => P.tauQ, target: (a, Qcmd) => Qcmd.s},
  qKidney: {tau: () => P.tauQ, target: (a, Qcmd) => Qcmd.k},
  vo2Muscle: {tau: (x, target) => vo2Tau(x, target), target: (a, Qcmd, inp) => vo2Target(inp.exercise)},
});
// Exact step of the PaCO2 → PaO2 cascade (P2) with E, v, O and the fault held over the step:
//   c(t) = c∞ + (c0 − c∞)e^(−t/τ_C);  p' = (p∞ − d·e^(−t/τ_C) − p)/τ_O,  p∞ = PAO2(c∞) − AaG,  d = (c0 − c∞)/RER
//   p(h) = p∞ + K·e^(−h/τ_C) + (p0 − p∞ − K)·e^(−h/τ_O),  K = −d·τ_C/(τ_C − τ_O)   (τ_C ≠ τ_O).
export function paO2CascadeStep(p0, c0, a, inp, h) {
  const E = inp.exercise, cInf = paco2Equilibrium(E, a.ventilation);
  const pInf = pao2Equilibrium(E, cInf, inp.environment.oxygen, inp.oxygen_fault);
  const d = (c0 - cInf) / respiratoryExchangeRatio(E), K = -d * P.tauCO2 / (P.tauCO2 - P.tauO2);
  return pInf + K * Math.exp(-h / P.tauCO2) + (p0 - pInf - K) * Math.exp(-h / P.tauO2);
}
function stepNoNoise(s, a, Qcmd, inp, h, opts = {}) {
  const {rates: r} = rates(s, a, Qcmd, inp, opts);
  const next = {};
  for (const k of STATE_KEYS) {
    const lag = LAG_STATES[k];
    if (lag?.cascade) next[k] = paO2CascadeStep(s.paO2, s.co2, a, inp, h);
    else if (lag) { const target = lag.target(a, Qcmd, inp, s); next[k] = s[k] + lagFactor(h, lag.tau(s[k], target)) * (target - s[k]); }
    else next[k] = s[k] + r[k] * h / 60;
  }
  return {next, rates: r};
}

// One step map (explicit Euler; exact for the lag states), without noise. Used by Environment and by linearization.
// clip=false gives the unclipped map and fallback=false drops the §2.4 fallback (the MPC prediction convention, §8).
export function eulerStep(s, a, Qcmd, inp, dt, {clip = true, fallback = true} = {}) {
  const {next: raws, rates: r} = stepNoNoise(s, a, Qcmd, inp, dt, {fallback});
  const next = {}, clipped = [];
  for (const k of STATE_KEYS) {
    const raw = raws[k];
    next[k] = clip ? clamp(raw, STATE_SPEC[k][1], STATE_SPEC[k][2]) : raw;
    if (clip && next[k] !== raw) clipped.push(k);
  }
  return {next, clipped, rates: r};
}

export class Environment {
  #state; #actions; #Qcmd; #E;
  // processNoise: GaussianStream or null; sigmaScale 0 = noise-free (draws still consumed).
  constructor(initial, {processNoise = null, noise = true} = {}) {
    for (const k of STATE_KEYS) if (!Number.isFinite(initial[k])) throw new Error(`Missing initial state ${k}`);
    this.#state = Object.fromEntries(STATE_KEYS.map(k => [k, initial[k]]));
    this.#actions = zeroActions(); this.#Qcmd = {...P.qRest}; this.#E = 0;
    this.processNoise = processNoise; this.noise = noise;
    this.accounting = {urineL: 0, drinkL: 0, sweatL: 0, lossL: 0, fallbackSeconds: 0, overshootPeak: 0, overshootIntegralL: 0, physicsSteps: 0};
  }
  snapshot() {
    const s = {...this.#state};
    return {...s, ...derive(s, this.#actions, this.#Qcmd, this.#E)};
  }
  state() { return {...this.#state}; }
  // True state at the current time with derived quantities evaluated under the given commands (no state change).
  evaluate(actions, Qcmd, E) {
    const s = {...this.#state};
    return {...s, ...derive(s, clampActions(actions), Qcmd, E)};
  }
  // actions: bounded actions; Qcmd: commanded flows {m,s,k}; inp: inputsAt(); dt seconds; substeps: diagnostic sub-stepping.
  advance(actions, Qcmd, inp, dt, {substeps = 1} = {}) {
    if (!Number.isInteger(substeps) || substeps < 1) throw new Error('substeps must be a positive integer');
    const a = clampActions(actions);
    this.#actions = a; this.#Qcmd = {m: Qcmd.m, s: Qcmd.s, k: Qcmd.k}; this.#E = inp.exercise;
    const h = dt / substeps, clippedAll = new Set();
    for (let n = 0; n < substeps; n++) {
      const s = this.#state;
      const {derived: d, aux} = rates(s, a, this.#Qcmd, inp);
      // Accounting of fluid flows (L) and fallback/overshoot (on the pre-step state).
      const acc = this.accounting;
      acc.urineL += aux.urine * h / 60; acc.drinkL += aux.drink * h / 60;
      acc.sweatL += a.sweat * h / 60; acc.lossL += inp.fluid_loss * P.kLoss * h / 60;
      if (d.fallbackActive) acc.fallbackSeconds += h;
      acc.overshootPeak = Math.max(acc.overshootPeak, d.overshoot); acc.overshootIntegralL += d.overshoot * h / 60;
      acc.physicsSteps++;
      const {next} = stepNoNoise(s, a, this.#Qcmd, inp, h);
      // Process noise (Euler–Maruyama): draws always consumed, order W then T.
      const zW = this.processNoise ? this.processNoise.next() : 0, zT = this.processNoise ? this.processNoise.next() : 0;
      if (this.noise) {
        next.waterDeficit += PROCESS_SIGMA.waterDeficit * Math.sqrt(h) * zW;
        next.temperature += PROCESS_SIGMA.temperature * Math.sqrt(h) * zT;
      }
      for (const k of STATE_KEYS) {
        const raw = next[k]; next[k] = clamp(raw, STATE_SPEC[k][1], STATE_SPEC[k][2]);
        if (next[k] !== raw) clippedAll.add(k);
      }
      this.#state = next;
    }
    return {state: this.snapshot(), clipped: [...clippedAll]};
  }
}
