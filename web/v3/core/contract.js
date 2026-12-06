// HomeoSim v3 model contract in code form. Source of truth: docs/V3_MODEL_CONTRACT.md.
// Every value here is an educational-model assumption, not a validated human parameter.
import {clamp} from '../../core/contracts.js';
export {clamp};

export const VERSION = 'homeosim-v3-p2';

// Body (milestone P): 70 kg, age 22, untrained. HRmax from Tanaka 2001: 208 − 0.7·age [bpm].
const AGE = 22, BODY_MASS = 70;
const HR_MAX = 208 - 0.7 * AGE; // 192.6 bpm

// name: [rest/initial, lower bound, upper bound, unit]   (contract §2.2)
export const STATE_SPEC = Object.freeze({
  paO2: [95, 30, 140, 'mmHg'],              // P2: exact lag (τ_O2) toward the alveolar-gas-equation value (§2.5a)
  co2: [40, 20, 80, 'mmHg'],                // P2: PaCO2, exact lag (τ_CO2) toward the alveolar-ventilation-equation value
  heartRate: [72, 40, HR_MAX, 'bpm'],        // P: exact-lag state toward HR_target (§2.5); bounds [40, HRmax]
  glucose: [92, 35, 250, 'mg/dL'],
  insulinEffect: [0, 0, 1, 'relative'],
  temperature: [37, 33, 42, '°C'],
  lactate: [1, 0.3, 12, 'mmol/L'],
  hemoglobin: [14, 5, 20, 'g/dL'],
  waterDeficit: [0, -10, 25, 'L'],          // P: body water deficit; BV = BV0 − 0.10·W is DERIVED (§2.7). Bounds ↔ BV ∈ [2.5, 6] L
  qMuscle: [1.0, 0, 20, 'L/min'],           // P (D4): bound 20 L/min
  qSkin: [0.4, 0, 4, 'L/min'],
  qKidney: [1.1, 0, 1.5, 'L/min'],
  vo2Muscle: [50, 0, 3000, 'mL O2/min'], // first-order VO2 kinetics state (contract §2.5); P: bound 3000 (E = 1 needs 2387.5)
});
export const STATE_KEYS = Object.freeze(Object.keys(STATE_SPEC));
export const REST_STATE = Object.freeze(Object.fromEntries(STATE_KEYS.map(k => [k, STATE_SPEC[k][0]])));

// Flow index set F = {m, s, k} and the state variable holding each flow (§2.4).
export const FLOWS = Object.freeze(['m', 's', 'k']);
export const FLOW_STATE = Object.freeze({m: 'qMuscle', s: 'qSkin', k: 'qKidney'});
export const FLOW_OWNER = Object.freeze({m: 'cardiovascular', s: 'nervous', k: 'renal'});

// Parameters (§2.4–§2.7). Units in comments. Sources in the contract parameter table (§2.10); "assumption" = no source.
const VO2_REST = 0.25, VO2_MAX = 3.0, ENERGY_EQ = 20900; // L/min, L/min, J per L O2
export const PARAM_DEFAULTS = Object.freeze({
  // Body (P).
  age: AGE, bodyMass: BODY_MASS,             // y, kg
  // Heart rate (P, §2.5): HR_target = HR_rest + E(HRmax − HR_rest) + k_T·max(0, T − 37) + k_W·W% + k_c·c.
  HRrest: 72, HRmax: HR_MAX,                 // bpm
  kT: 8,                                     // bpm/°C (low end of 8–15; Mostardi 1974)
  kW: 3,                                     // bpm per 1 % body-mass loss (low end of 3–5; Montain & Coyle 1992)
  kC: 18,                                    // bpm per unit cardiac support (assumption; ≈ 12 % of HR at E = 0.62)
  tauHR: 60,                                 // s (Hunt et al. 2015: ≈ 58 s)
  // Oxygen uptake (P, §2.5). E = fraction of VO2 reserve.
  VO2rest: VO2_REST, VO2max: VO2_MAX,        // L/min whole body
  muscleShare: 0.85,                         // – share of the exercise VO2 increment taken by muscle (assumption)
  VO2base: 50,                               // mL O2/min resting muscle VO2 (kept)
  kEx: 0.85 * 1000 * (VO2_MAX - VO2_REST),   // mL O2/min per unit E = 2337.5
  tauVO2on: 35, tauVO2off: 50,               // s (moderate exercise, PMC2290368)
  // Heat (P, §2.6).
  energyEq: ENERGY_EQ,                       // J per L O2 (20.9 kJ/L)
  GE: 0.20,                                  // gross efficiency (17–25 %, Moseley & Jeukendrup 2001)
  Mrest: VO2_REST * ENERGY_EQ / 60,          // W, resting metabolic heat = 87.083
  Cbody: 245000,                             // J/K (70 kg × 3.5 kJ/(kg·K); approx. textbook, kept)
  latentHeat: 2426,                          // J per g sweat evaporated
  evapEffDry: 0.9, evapEffHumid: 0.5, evapEffSlope: 0.8, evapEffRH0: 0.2, // eff = clamp(0.9 − 0.8(RH − 0.2), 0.5, 0.9)
  kSkin: (VO2_REST * ENERGY_EQ / 60) / (0.4 * 15), // W/((L/min)·K): resting balance at 22 °C, Q_s = 0.4 → 14.514
  QskinSat: 1.5,                             // L/min (assumption, kept)
  sweatMax: 0.025,                           // L/min (1.5 L/h unacclimatized; IOM 1993 citing Wenger 1988)
  // Circulation (P, §2.4–§2.5).
  BV0: 5.0,              // L
  Hb0: 14,               // g/dL, known to agents
  SV0: 70,               // mL
  alphaSV: 2,            // – (assumption)
  svExRise: 0.35, svExPlateau: 0.45, // SV ×(1 + 0.35·min(1, E/0.45)) (Zhou et al. 2001; Vella & Robergs 2005)
  aSV: 0.2,              // – per unit cardiac support (assumption)
  SVmin: 20, SVmax: 140, // mL
  CO0: 5.04,             // L/min (display reference = 72 bpm × 70 mL)
  Qbrain: 0.75, coronaryFraction: 0.05, Qsplanchnic0: 1.25, splanchnicDrop: 0.6, // L/min, –, L/min, – (Q_other, §2.4)
  QresidualNominal: 0.25, // L/min nominal "other" bed; in v3 it is the residual bed B − ΣQ^phys (decision D2)
  Emax: 0.75,            // max muscle O2 extraction fraction
  tauQ: 10,              // s, flow lag time constant (exact discretization, §2.4)
  qMin: Object.freeze({m: 0.3, s: 0.1, k: 0.3}), // L/min physical floors
  qMax: Object.freeze({m: 20, s: 4, k: 1.5}),    // L/min request/allocation bounds (P, D4: m 12 → 20)
  qRest: Object.freeze({m: 1.0, s: 0.4, k: 1.1}), // L/min resting shares
  QkMinSpec: 0.6,        // L/min S3 threshold (specification, not floor)
  // Fluids (P, §2.7).
  plasmaFraction: 0.10,  // – share of the water deficit taken from blood volume (Nose et al.; verify)
  u0: 0.001,             // L/min basal urine
  Qk0: 1.1,              // L/min
  drink0: 0.001,         // L/min basal intake
  kDrink: 0.02,          // L/min per unit drink
  kLoss: 0.02,           // L/min per unit fluid_loss
  // Respiration (P2, §2.5a). West, Respiratory Physiology; Guyton & Hall.
  FiO2: 0.21, Patm: 760, PH2O: 47,     // –, mmHg, mmHg (textbook)
  RERrest: 0.80, RERslope: 0.20,       // RER = 0.80 + 0.20·E (rest value textbook; linear rise = assumption)
  alveolarK: 0.863,                    // PaCO2 = 0.863·VCO2[mL/min]/VA[L/min] (alveolar ventilation equation)
  PaCO2ref: 40, PaO2ref: 95,           // mmHg, resting values (continuity with v2.1)
  VArest: 0.863 * 200 / 40,            // L/min = 4.315 (P2-a: textbook ≈ 4.3, set so rest PaCO2 = 40 exactly)
  VAmax: 80,                           // L/min (assumption; VE ≈ 100 L/min at VD/VT 0.2)
  AaGrest: 0.21 * 713 - 40 / 0.80 - 95, // mmHg = 4.73 (P2-a: textbook ≈ 5, set so rest PaO2 = 95 exactly)
  AaGslope: 7.5,                       // mmHg per unit E (rise to ≈ 12.5 at E = 1; textbook 10–15 at heavy exercise; form = assumption)
  AaGfault: 10 / 0.35,                 // mmHg per unit oxygen_fault = 28.6 (matches v2.1's steady PaO2 drop; assumption)
  tauCO2: 90, tauO2: 10,               // s (assumptions; τ_CO2 stands for the body CO2 stores)
  VDVTrest: 0.30, VDVTex: 0.20, VDVTplateau: 0.5, // dead-space fraction 0.30 at rest → 0.20 at E ≥ 0.5 (assumption; display/validation only)
  VTrest: 0.5, VTslope: 2.0,           // L, tidal volume VT = 0.5 + 2.0·v (assumption; RR display only)
  allocationPeriod: 5,   // s
  messagePeriod: 5,      // s
});
// Parameter overrides (M7 sensitivity study only; contract §2.10). A Node process may set
// globalThis.__HOMEOSIM_PARAM_OVERRIDES__ = {name: number} BEFORE this module is first imported; the values replace the
// defaults for the whole process, so plant AND agent models change together. Without overrides PARAMS equals
// PARAM_DEFAULTS (tested). Only existing top-level numeric parameters may be overridden.
export const PARAM_OVERRIDES = Object.freeze(validateParamOverrides(globalThis.__HOMEOSIM_PARAM_OVERRIDES__ ?? {}));
export const PARAMS = Object.freeze({...PARAM_DEFAULTS, ...PARAM_OVERRIDES});
export function validateParamOverrides(o) {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('param overrides must be an object');
  for (const [k, v] of Object.entries(o))
    if (typeof PARAM_DEFAULTS[k] !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`Invalid param override ${k}=${v}`);
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}
// Resting heart rate of a scenario's initial state (decision D5): HR_target at E = 0, T = 37, c = 0 and W0 [bpm].
export const restingHeartRate = W0 => Math.min(HR_MAX, Math.max(40, PARAMS.HRrest + PARAMS.kW * 100 * W0 / BODY_MASS));

// Bounded actions (§5.2). [lower, upper, owner]
export const ACTION_SPEC = Object.freeze({
  ventilation: [0, 1, 'respiratory'],
  cardiac: [0, 1, 'cardiovascular'],
  insulin: [0, 1, 'metabolic'],
  glucagon: [0, 1, 'metabolic'],
  retention: [0, 0.9, 'renal'],
  sweat: [0, 0.025, 'nervous'],       // L/min (P: sweatMax)
  autonomicDrive: [0, 1, 'nervous'],  // P (D1): inert slot. No physiological effect; every agent outputs 0 (§2.5)
});
export const ACTION_KEYS = Object.freeze(Object.keys(ACTION_SPEC));
export const zeroActions = () => Object.fromEntries(ACTION_KEYS.map(k => [k, 0]));
export const WEIGHT_BOUNDS = Object.freeze([0.1, 10]);

// Agents, observations (in draw order) and owned flow (§5.2, §4).
export const AGENTS = Object.freeze([
  {id: 'respiratory', observes: ['paO2', 'co2'], actions: ['ventilation'], flow: null},
  {id: 'cardiovascular', observes: ['heartRate', 'qMuscle'], actions: ['cardiac'], flow: 'm'},
  {id: 'metabolic', observes: ['glucose', 'lactate'], actions: ['insulin', 'glucagon'], flow: null},
  {id: 'renal', observes: ['hydration', 'qKidney'], actions: ['retention'], flow: 'k'},
  {id: 'nervous', observes: ['temperature', 'heartRate', 'qSkin'], actions: ['sweat', 'autonomicDrive'], flow: 's'},
]);
export const AGENT_IDS = Object.freeze(AGENTS.map(a => a.id));

// Sensor noise σ per observation (§4). Flow observations are of the PHYSICAL flow Q^phys (M2 decision B).
export const SENSOR_SIGMA = Object.freeze({
  paO2: 1.0, co2: 0.5, heartRate: 1.0, glucose: 2.0, lactate: 0.1,
  temperature: 0.05, hydration: 0.005, qMuscle: 0.05, qSkin: 0.03, qKidney: 0.03,
});
// Process noise σ per √s (§4): W in L, T in °C. P (D3): σ_W = 10 × the previous σ_BV (0.0005 L/√s), so the
// BV-equivalent process noise (0.10·σ_W = 0.0005 L/√s) is unchanged.
export const PROCESS_SIGMA = Object.freeze({waterDeficit: 0.005, temperature: 0.001});

// Environment presets: v2.1 values copied as data (Decision 2 allows importing only clamp), plus hot_35 (§2.8).
export const ENVIRONMENTS = Object.freeze({
  temperate: Object.freeze({ambient: 22, humidity: 0.45, wind: 0.2, oxygen: 1}),
  hot_humid: Object.freeze({ambient: 34, humidity: 0.82, wind: 0.08, oxygen: 1}),
  cold_windy: Object.freeze({ambient: 5, humidity: 0.45, wind: 0.8, oxygen: 1}),
  low_oxygen: Object.freeze({ambient: 22, humidity: 0.45, wind: 0.2, oxygen: 0.82}),
  hot_35: Object.freeze({ambient: 35, humidity: 0.45, wind: 0.2, oxygen: 1}),
  hot_33_rh50: Object.freeze({ambient: 33, humidity: 0.50, wind: 0.2, oxygen: 1}), // P: Montain & Coyle 1992 conditions
});

// Schedule events supported in v3 (v2.1 `heat` and `agent_impairment` are rejected, §2.6).
// P: `drink_sweat_fraction` (magnitude f ∈ [0, 1]) drinks f·sweat [L/min] ("fraction of sweat replaced").
export const EVENT_TYPES = Object.freeze(['exercise', 'oxygen_fault', 'fluid_loss', 'glucose_drain', 'hemoglobin_loss', 'meal', 'drink', 'drink_sweat_fraction', 'environment']);
export function validateSchedule(events) {
  if (!Array.isArray(events)) throw new Error('Schedule must be an array');
  return events.map((e, i) => {
    const ok = e && EVENT_TYPES.includes(e.type) && Number.isFinite(e.start) && Number.isFinite(e.end) && e.start >= 0 && e.end > e.start &&
      (e.type === 'environment' ? Boolean(ENVIRONMENTS[e.environment]) : Number.isFinite(e.magnitude) && e.magnitude >= 0 && e.magnitude <= 1);
    if (!ok) throw new Error(`Invalid v3 schedule event ${i + 1}${e && e.type ? ` (${e.type})` : ''}`);
    return Object.freeze({...e});
  });
}

export function inputsAt(time, schedule, environment) {
  const input = {exercise: 0, oxygen_fault: 0, fluid_loss: 0, glucose_drain: 0, hemoglobin_loss: 0, meal: 0, drink: 0, drink_sweat_fraction: 0, environment: {...ENVIRONMENTS[environment]}};
  for (const e of schedule) if (time >= e.start && time < e.end) {
    if (e.type === 'environment') input.environment = {...ENVIRONMENTS[e.environment]};
    else input[e.type] += e.magnitude;
  }
  return input;
}

// Scenarios (§11). waterDeficit0 [L]: initial body water deficit (BV(0) = 5.0 − 0.10·W0).
const EXERCISE = Object.freeze([Object.freeze({type: 'exercise', start: 300, end: 2100, magnitude: 0.7})]);
// headline_mc (P): Montain & Coyle 1992 (62–67 % VO2max, 33 °C, 50 % RH). E = 0.62 of VO2 reserve = VO2 1.955 L/min
// ≈ 65 % VO2max. 300 s rest, 3600 s exercise (shortened from their 2 h for compute), 600 s recovery.
const MC_EXERCISE = Object.freeze({type: 'exercise', start: 300, end: 3900, magnitude: 0.62});
const MC = {waterDeficit0: 0, environment: 'hot_33_rh50', tEnd: 4500, tExerciseEnd: 3900, tExerciseStart: 300};
export const SCENARIOS = Object.freeze({
  // Old headline, kept for continuity (no longer primary). Dehydrated start W0 = 4.0 L (BV 4.6 L, 5.7 % body mass).
  exercise_heat_dehydration: Object.freeze({id: 'exercise_heat_dehydration', waterDeficit0: 4.0, environment: 'hot_35', schedule: EXERCISE, tEnd: 2700, tExerciseEnd: 2100, tExerciseStart: 300}),
  exercise_only: Object.freeze({id: 'exercise_only', waterDeficit0: 0, environment: 'temperate', schedule: EXERCISE, tEnd: 2700, tExerciseEnd: 2100, tExerciseStart: 300}),
  heat_only: Object.freeze({id: 'heat_only', waterDeficit0: 0, environment: 'hot_35', schedule: Object.freeze([]), tEnd: 2700, tExerciseEnd: null, tExerciseStart: null}),
  headline_mc: Object.freeze({...MC, id: 'headline_mc', schedule: Object.freeze([MC_EXERCISE])}),
  headline_mc_drink50: Object.freeze({...MC, id: 'headline_mc_drink50',
    schedule: Object.freeze([MC_EXERCISE, Object.freeze({type: 'drink_sweat_fraction', start: 0, end: 4500, magnitude: 0.5})])}),
});
export const SCENARIO_NAMES = Object.freeze(Object.keys(SCENARIOS));

// Initial water deficit of a scenario: waterDeficit0, or (legacy custom scenarios) converted from bloodVolume0.
export function initialWaterDeficit(scenario) {
  if (Number.isFinite(scenario.waterDeficit0)) return scenario.waterDeficit0;
  if (Number.isFinite(scenario.bloodVolume0)) return (PARAMS.BV0 - scenario.bloodVolume0) / PARAMS.plasmaFraction;
  throw new Error('Scenario needs waterDeficit0 (or legacy bloodVolume0)');
}
export function initialState(scenario) {
  const W0 = initialWaterDeficit(scenario);
  return {...REST_STATE, waterDeficit: W0, heartRate: restingHeartRate(W0)};
}

// Consensus estimation (§5.4, §10; M3). Educational-model assumptions.
export const CONSENSUS = Object.freeze({
  innovationGain: 0.5,   // K: seeder update x ← (1−K)·mix + K·z (consensus + innovation)
  // Drift rates κ for the age term of σ̂ (§10). Qm and CaO2 from the contract; BV and CO new in M3.
  kappa: Object.freeze({BV: 0.0005, CaO2: 0.2, Qm: 0.02, CO: 0.02}), // L/s, mL/L/s, L/min/s, L/min/s
  r2BudgetMargin: 0.05,  // R2: cardiac support keeps B̂ ≥ (1 + m)·Σr̂
});

// STL thresholds (§9).
export const SPECS = Object.freeze({Tmax: 39.0, QkMin: 0.6, recoveryLo: 36.5, recoveryHi: 37.5, recoveryWindow: 600,
  epsS5: 0.01, // L/min, S5 numerical tolerance (decision 18; from M4 on). Not an allocation margin.
});
