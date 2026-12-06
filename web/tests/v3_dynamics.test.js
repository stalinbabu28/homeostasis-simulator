import test from 'node:test';
import assert from 'node:assert/strict';
import {Environment, fallback, derive, rates, eulerStep, caO2Of, bloodVolumeOf, paco2Equilibrium, pao2Equilibrium, paO2CascadeStep, respiratoryRateOf, minuteVentilation, vco2Of} from '../v3/environment/dynamics.js';
import {Environment as EnvironmentV21} from '../environment/dynamics.js';
import {linearizeStep} from '../v3/environment/linearize.js';
import {REST_STATE, PARAMS, STATE_KEYS, zeroActions, inputsAt, ENVIRONMENTS, validateSchedule, SCENARIOS} from '../v3/core/contract.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const rest = () => ({...REST_STATE});
const restQ = () => ({...PARAMS.qRest});

test('contract §2.3 resting derived values', () => {
  const d = derive(rest(), zeroActions(), restQ(), 0);
  close(d.caO2, 184.49, 0.005, 'CaO2'); close(d.spo2, 96.82, 0.005, 'SpO2');
  close(d.strokeVolume, 70, 1e-12); close(d.cardiacOutput, 5.04, 1e-12);
  // P: Q_other = 0.75 + 0.05·5.04 + 1.25 = 2.252; B = 5.04 − 2.252 = 2.788; residual bed = B − 2.5 = 0.288.
  close(d.qOther, 0.75 + 0.05 * 5.04 + 1.25, 1e-12, 'Q_other'); close(d.budget, 2.788, 1e-12); close(d.qResidual, 0.288, 1e-12);
  close(d.qOther + d.qMusclePhys + d.qSkinPhys + d.qKidneyPhys + d.qResidual, d.cardiacOutput, 1e-12, 'regional flows sum to CO');
  close(d.vo2Target, 50, 0); close(REST_STATE.vo2Muscle, 50, 0); close(d.gO2, 88.37, 0.005, 'gO2'); close(d.budgetMargin, 0.288, 1e-12);
  close(d.bloodVolume, 5, 0); close(d.hbConc, 14, 0); close(d.Eeff, 0, 0); close(d.heartRateTarget, 72, 0);
  close(d.hydration, 1, 0); close(d.perfusionIndex, 1, 1e-12); assert.equal(d.fallbackActive, false);
});

test('§2.9 neutral rest: every rate is exactly zero', () => {
  const {rates: r} = rates(rest(), zeroActions(), restQ(), inputsAt(0, [], 'temperate'));
  for (const k of STATE_KEYS) close(r[k], 0, 1e-15, k);
});

test('§2.9 budget numbers (P): old headline B(0) = 3.017; headline_mc budgets at HR 146.77/164.77', () => {
  // Old headline: W0 = 4.0 L → BV 4.6, HR(0) = 72 + 3·400/70 (D5), SV = 70·0.92², B = 0.95·CO − 0.75 − 1.25.
  const hr0 = 72 + 3 * 400 / 70, co0 = hr0 * 70 * 0.92 ** 2 / 1000;
  close(derive({...rest(), waterDeficit: 4, heartRate: hr0}, zeroActions(), restQ(), 0).budget, 0.95 * co0 - 2.0, 1e-12, 'headline B(0)');
  close(0.95 * co0 - 2.0, 3.017, 0.0005, 'contract value');
  // headline_mc at steady E = 0.62 (VO2 at target, so E_eff = 0.62): HR_target = 72 + 0.62·120.6 (c = 0), + 18 (c = 1).
  const E = 0.62, vo2 = 50 + 2337.5 * E, hrC0 = 72 + E * 120.6, hrC1 = hrC0 + 18;
  const at = (HR, c) => derive({...rest(), heartRate: HR, vo2Muscle: vo2}, {...zeroActions(), cardiac: c}, restQ(), E).budget;
  const hand = (HR, c) => 0.95 * HR * 70 * 1.35 * (1 + 0.2 * c) / 1000 - 0.75 - 1.25 * (1 - 0.6 * E);
  close(at(hrC0, 0), hand(hrC0, 0), 1e-12, 'c=0'); close(at(hrC1, 1), hand(hrC1, 1), 1e-12, 'c=1');
  close(hand(hrC0, 0), 11.641, 0.0005, 'contract c=0'); close(hand(hrC1, 1), 16.216, 0.0005, 'contract c=1');
  // HR equilibrium of the P law at E = 0.62, T = 37, W = 0.
  const inp = inputsAt(400, SCENARIOS.headline_mc.schedule, 'hot_33_rh50');
  close(rates({...rest(), heartRate: hrC0}, zeroActions(), restQ(), inp).rates.heartRate, 0, 1e-12);
  close(rates({...rest(), heartRate: hrC1}, {...zeroActions(), cardiac: 1}, restQ(), inp).rates.heartRate, 0, 1e-12);
  // Muscle flow for g_O2 = 0 at E = 0.62 with nominal CaO2: 10.835 L/min (below q_max,m = 20).
  close(vo2 / (caO2Of(95, 14) * 0.75), 10.835, 0.0005, 'Qm needed');
});

function thermalRun({ambient, E, seconds}) {
  // Unregulated: sweat 0, flows held at resting shares (BV 5.0, no fallback), dt = 1 s.
  const env = new Environment(rest(), {noise: false});
  const schedule = E > 0 ? [{type: 'exercise', start: 0, end: seconds, magnitude: E}] : [];
  const inp = {...inputsAt(0, schedule, 'temperate'), environment: {...ENVIRONMENTS.temperate, ambient}};
  for (let t = 0; t < seconds; t++) env.advance(zeroActions(), restQ(), inp, 1);
  return env.state().temperature;
}

// P: heat production by hand: M_rest = 0.25·20900/60; H = M_rest + 0.8·(VO2_total·20900/60 − M_rest), VO2_total = 0.25 + 2.75E.
const handHeat = E => 0.25 * 20900 / 60 + 0.8 * ((0.25 + 2.75 * E) * 20900 / 60 - 0.25 * 20900 / 60);
const handKskin = 0.25 * 20900 / 60 / (0.4 * 15);
test('§2.9 thermal check (P): unregulated ΔT ≈ 3.88 °C (E 0.62, 33 °C, 1800 s) matches the linear ODE solution', () => {
  close(PARAMS.kSkin, handKskin, 1e-12, 'k_skin'); close(handHeat(0), 87.083, 0.0005, 'resting heat'); close(handHeat(0.62), 562.21, 0.005, 'H(0.62)');
  const k = 60 * handKskin * 0.4 / PARAMS.Cbody;                          // 1/min
  const Teq = 33 + handHeat(0.62) / (handKskin * 0.4);                   // °C
  const eulerExact = Teq + (37 - Teq) * (1 - k / 60) ** 1800;             // exact solution of the Euler recursion
  const ode = Teq + (37 - Teq) * Math.exp(-k * 30);                       // continuous-time solution
  const T = thermalRun({ambient: 33, E: 0.62, seconds: 1800});
  close(T, eulerExact, 1e-9, 'Euler recursion'); close(T - 37, ode - 37, 1e-4, 'ODE'); // Euler vs ODE gap ≈ 4.5e-5 °C close(T - 37, 3.88, 0.005, 'contract');
});

test('§2.9 heat-only check (P): ΔT ≈ 0.543 °C at rest, 35 °C, 1800 s', () => {
  const k = 60 * handKskin * 0.4 / PARAMS.Cbody, Teq = 35 + handHeat(0) / (handKskin * 0.4);
  const T = thermalRun({ambient: 35, E: 0, seconds: 1800});
  close(T, Teq + (37 - Teq) * (1 - k / 60) ** 1800, 1e-9, 'Euler recursion'); close(T - 37, 0.543, 0.0005, 'contract');
});

test('evaporative cooling (P): sweat·2426 J/g·eff(RH)·φ_skin/60, eff = clamp(0.9 − 0.8(RH − 0.2), 0.5, 0.9)', () => {
  const s = {...rest(), qSkin: 0.75}, a = {...zeroActions(), sweat: 0.02}, base = {...zeroActions()};
  for (const [rh, eff] of [[0.1, 0.9], [0.45, 0.7], [0.5, 0.66], [0.9, 0.5]]) {
    const inp = {...inputsAt(0, [], 'temperate'), environment: {...ENVIRONMENTS.temperate, humidity: rh}};
    const nf = {fallback: false}; // no flow squeeze, so φ_skin = 0.75/1.5
    const dT = rates(s, a, {m: 1, s: 0.75, k: 1.1}, inp, nf).rates.temperature - rates(s, base, {m: 1, s: 0.75, k: 1.1}, inp, nf).rates.temperature;
    close(-dT * PARAMS.Cbody / 60, 20 * 2426 * eff * (0.75 / 1.5) / 60, 1e-9, `RH ${rh}`);
  }
});

test('fallback §2.4: hand-computed branches', () => {
  const Q = {m: 1, s: 0.4, k: 1.1};
  assert.deepEqual(fallback(Q, 3.04), Q);
  // B = 2.27: θ = (2.27 − 0.7)/1.8
  const th = 1.57 / 1.8, f = fallback(Q, 2.27);
  close(f.m, 0.3 + 0.7 * th, 1e-12); close(f.s, 0.1 + 0.3 * th, 1e-12); close(f.k, 0.3 + 0.8 * th, 1e-12); close(f.m + f.s + f.k, 2.27, 1e-12);
  // Floors exceed B = 0.35: floors scaled by 0.5.
  const g = fallback(Q, 0.35); close(g.m, 0.15, 1e-12); close(g.s, 0.05, 1e-12); close(g.k, 0.15, 1e-12);
  // A flow below its floor keeps its value; others scale above floors: θ = (1.5 − 0.7)/1.5.
  const h = fallback({m: 1, s: 0.05, k: 1.1}, 1.5), th2 = 0.8 / 1.5;
  close(h.s, 0.05, 0); close(h.m, 0.3 + 0.7 * th2, 1e-12); close(h.k, 0.3 + 0.8 * th2, 1e-12); assert.ok(h.m + h.s + h.k <= 1.5);
  // Negative budget (deviation, documented): all flows zero.
  assert.deepEqual(fallback(Q, -0.5), {m: 0, s: 0, k: 0});
});

test('fallback: Σ Q^phys ≤ max(0, B) on a dense grid', () => {
  for (let m = 0; m <= 12; m += 0.75) for (let s = 0; s <= 4; s += 0.5) for (let k = 0; k <= 1.5; k += 0.25) for (let B = -1; B <= 9; B += 0.37) {
    const f = fallback({m, s, k}, B);
    assert.ok(f.m + f.s + f.k <= Math.max(0, B) + 1e-12 || f.m + f.s + f.k === m + s + k);
    for (const i of ['m', 's', 'k']) assert.ok(f[i] >= 0);
  }
});

// P: R (heart rate) is no longer a v2.1 equation (exact lag toward HR_target, tested below). P2: P, C and RR are replaced
// by the respiratory model (tested below); G, I, Hb stay v2.1.
test('unchanged v2.1 equations (G, I, Hb) match web/environment/dynamics.js', () => {
  const states = [
    {paO2: 80, co2: 47, heartRate: 101, glucose: 120, insulinEffect: 0.3, hemoglobin: 12.5, respiratoryRate: 22},
    {paO2: 101, co2: 36, heartRate: 60, glucose: 70, insulinEffect: 0.8, hemoglobin: 15, respiratoryRate: 9},
  ];
  const actionSets = [{ventilation: 0.4, cardiac: 0.7, insulin: 0.2, glucagon: 0.5, autonomicDrive: 0.3}, {ventilation: 1, cardiac: 0, insulin: 1, glucagon: 0, autonomicDrive: 1}];
  const inputSets = [
    {exercise: 0.7, oxygen_fault: 0.2, glucose_drain: 0.5, meal: 0.3, hemoglobin_loss: 0.4, environment: ENVIRONMENTS.low_oxygen},
    {exercise: 0, oxygen_fault: 0, glucose_drain: 0, meal: 1, hemoglobin_loss: 0, environment: ENVIRONMENTS.temperate},
  ];
  for (const s of states) for (const a of actionSets) for (const i of inputSets) {
    const v21State = {...s, perfusion: 1, hydration: 1, temperature: 37, lactate: 1};
    const v21 = new EnvironmentV21(v21State);
    const next21 = v21.advance({...a, retention: 0, cooling: 0, warming: 0}, {fluid_loss: 0, heat: 0, drink: 0, ...i}, 1).state;
    const v3State = {...REST_STATE, ...s};
    const {next} = eulerStep(v3State, {...zeroActions(), ...a}, restQ(), {fluid_loss: 0, drink: 0, ...i}, 1, {clip: false});
    for (const k of ['glucose', 'insulinEffect', 'hemoglobin']) close(next[k], next21[k], 1e-12, k);
  }
});

test('heart rate (P): exact lag toward HR_target = 72 + E·120.6 + 8·max(0, T − 37) + 3·W% + 18c, clamped to HRmax', () => {
  close(PARAMS.HRmax, 192.6, 1e-12);
  const s = {...rest(), temperature: 38.2, waterDeficit: 1.4}, a = {...zeroActions(), cardiac: 0.5, autonomicDrive: 1};
  const inp = inputsAt(400, SCENARIOS.headline_mc.schedule, 'hot_33_rh50');
  const target = 72 + 0.62 * 120.6 + 8 * 1.2 + 3 * 2 + 18 * 0.5;    // autonomicDrive has no effect (D1)
  const {next} = eulerStep(s, a, restQ(), inp, 1, {clip: false});
  close(next.heartRate, 72 + (1 - Math.exp(-1 / 60)) * (target - 72), 1e-12, 'one step');
  const hot = {...s, temperature: 41, waterDeficit: 5};               // target above HRmax → clamped
  close(derive(hot, {...zeroActions(), cardiac: 1}, restQ(), 1).heartRateTarget, 192.6, 1e-12, 'clamp');
});

test('hemoconcentration (P): CaO2 uses Hb·BV0/BV, BV = 5 − 0.10·W', () => {
  const d = derive({...rest(), waterDeficit: 2}, zeroActions(), restQ(), 0);
  close(d.bloodVolume, 4.8, 1e-12); close(d.hbConc, 14 * 5 / 4.8, 1e-12); close(d.caO2, caO2Of(95, 14 * 5 / 4.8), 1e-12);
  close(bloodVolumeOf(4), 4.6, 1e-12);
});

test('water balance (P): ΔW equals integrated sweat + urine − drink + loss; BV = 5 − 0.10·W (direct environment run)', () => {
  const env = new Environment({...rest(), waterDeficit: 4}, {noise: false});
  const inp = {...inputsAt(0, [{type: 'drink', start: 0, end: 100, magnitude: 0.5}, {type: 'fluid_loss', start: 0, end: 100, magnitude: 0.3},
    {type: 'drink_sweat_fraction', start: 0, end: 1000, magnitude: 0.5}], 'hot_35'), exercise: 0.7};
  for (let t = 0; t < 600; t++) env.advance({...zeroActions(), sweat: 0.015, retention: 0.4, cardiac: 0.5}, {m: 4, s: 1.2, k: 1.1}, inp, 1);
  const a = env.accounting;
  close(env.state().waterDeficit - 4, a.sweatL + a.urineL - a.drinkL + a.lossL, 1e-12);
  close(env.snapshot().bloodVolume, 5 - 0.1 * env.state().waterDeficit, 1e-12);
  // drink = drink0 + 0.02·0.5 + 0.5·sweat [L/min], inputs held for 600 s (10 min)
  close(a.drinkL, (0.001 + 0.01 + 0.5 * 0.015) * 10, 1e-12, 'drink incl. fraction-of-sweat mode');
  assert.ok(a.urineL > 0 && a.sweatL > 0 && a.lossL > 0);
});

test('flow lag: exact discretization Q ← Q + (1 − e^(−dt/τ_Q))(Qcmd − Q); n steps equal the ODE solution', () => {
  const {next} = eulerStep(rest(), zeroActions(), {m: 4, s: 0.4, k: 1.1}, inputsAt(0, [], 'temperate'), 1);
  close(next.qMuscle, 1 + (1 - Math.exp(-0.1)) * 3, 1e-14);
  const env = new Environment(rest(), {noise: false}), inp = inputsAt(0, [], 'temperate');
  for (let t = 0; t < 25; t++) env.advance(zeroActions(), {m: 4, s: 0.4, k: 1.1}, inp, 1);
  close(env.state().qMuscle, 4 - 3 * Math.exp(-25 / PARAMS.tauQ), 1e-12, 'ODE solution at 25 s');
  // Sub-stepping does not change an exact discretization.
  const a = new Environment(rest(), {noise: false}), b = new Environment(rest(), {noise: false});
  a.advance(zeroActions(), {m: 4, s: 1.5, k: 0.6}, inp, 1); b.advance(zeroActions(), {m: 4, s: 1.5, k: 0.6}, inp, 1, {substeps: 10});
  for (const k of ['qMuscle', 'qSkin', 'qKidney']) close(a.state()[k], b.state()[k], 1e-14, k);
});

test('muscle VO2 kinetics (P): exact first-order response, τ_on = 35 s rising, τ_off = 50 s falling', () => {
  const env = new Environment(rest(), {noise: false});
  const inp = inputsAt(0, [{type: 'exercise', start: 0, end: 1000, magnitude: 0.7}], 'temperate'), rest0 = inputsAt(0, [], 'temperate');
  const target = 50 + 2337.5 * 0.7;
  for (let t = 1; t <= 120; t++) {
    env.advance(zeroActions(), {m: 12, s: 0.4, k: 1.1}, inp, 1);
    if ([1, 30, 120].includes(t)) close(env.state().vo2Muscle, target - (target - 50) * Math.exp(-t / 35), 1e-10, `on t=${t}`);
  }
  const v120 = env.state().vo2Muscle;
  for (let t = 1; t <= 100; t++) {
    env.advance(zeroActions(), {m: 12, s: 0.4, k: 1.1}, rest0, 1);
    if ([1, 50, 100].includes(t)) close(env.state().vo2Muscle, 50 + (v120 - 50) * Math.exp(-t / 50), 1e-10, `off t=${t}`);
  }
  // Oxygen deficit: g_O2 uses the VO2 state, so at onset (VO2 still 50) resting muscle flow keeps g_O2 > 0.
  const d0 = derive(rest(), zeroActions(), restQ(), 0.7);
  close(d0.gO2, 88.37, 0.005); close(d0.vo2Target, target, 1e-12);
});

test('process noise (P): draws consumed even when noise is off; noise moves only W and T (σ_W = 10·0.0005)', () => {
  const mk = noise => { const draws = {n: 0, next() { this.n++; return 1; }}; return {env: new Environment(rest(), {processNoise: draws, noise}), draws}; };
  const off = mk(false), on = mk(true), inp = inputsAt(0, [], 'temperate');
  off.env.advance(zeroActions(), restQ(), inp, 1); on.env.advance(zeroActions(), restQ(), inp, 1);
  assert.equal(off.draws.n, 2); assert.equal(on.draws.n, 2);
  // tolerance: one ulp of 37 ≈ 7e-15 after subtracting the rest value
  close(on.env.state().waterDeficit, 0.005, 1e-15); close(on.env.state().temperature - 37, 0.001, 1e-13);
  close(5 - on.env.snapshot().bloodVolume, 0.0005, 1e-15, 'BV-equivalent noise unchanged');
  for (const k of STATE_KEYS.filter(k => !['waterDeficit', 'temperature'].includes(k))) assert.equal(on.env.state()[k], off.env.state()[k]);
});

test('schedule validation rejects v2.1 heat and agent_impairment', () => {
  assert.throws(() => validateSchedule([{type: 'heat', start: 0, end: 10, magnitude: 1}]));
  assert.throws(() => validateSchedule([{type: 'agent_impairment', agent: 'renal', start: 0, end: 10, magnitude: 1}]));
  assert.doesNotThrow(() => validateSchedule([{type: 'environment', environment: 'hot_35', start: 0, end: 10}]));
});

// ---------- P2: respiratory model (West; Guyton & Hall) ----------
test('P2 alveolar ventilation equation: PaCO2 = 0.863·VCO2/VA; rest VCO2 200 mL/min, VA 4.315 L/min → 40 mmHg', () => {
  close(PARAMS.VArest, 4.315, 1e-12); close(vco2Of(0), 200, 1e-12); assert.equal(paco2Equilibrium(0, 0), 40);
  // E = 0.62: RER 0.924, VO2 1.955 L/min → VCO2 1806.42; v = 0.3 → VA = 4.315 + 0.3·75.685
  const vco2 = 0.924 * 1.955 * 1000, va = 4.315 + 0.3 * (80 - 4.315);
  close(vco2Of(0.62), vco2, 1e-9); close(paco2Equilibrium(0.62, 0.3), 0.863 * vco2 / va, 1e-9);
  // v needed to hold 40 mmHg at E = 0.62 is reachable: (0.863·VCO2/40 − 4.315)/75.685 = 0.458 < 1
  close((0.863 * vco2 / 40 - 4.315) / (80 - 4.315), 0.458, 0.0005); close(paco2Equilibrium(0.62, 0.458), 40, 0.03);
  close(paco2Equilibrium(1, 0), 80, 0, 'target clamped to the state bound');
});

test('P2 alveolar gas equation: PAO2 = 0.21·713 − PaCO2/RER; PaO2 = PAO2 − AaG; rest 95 mmHg; fault and low-oxygen mapping', () => {
  close(PARAMS.AaGrest, 4.73, 1e-9); close(pao2Equilibrium(0, 40), 95, 1e-12);
  close(pao2Equilibrium(0.62, 42, 1, 0), 0.21 * 713 - 42 / 0.924 - (4.73 + 7.5 * 0.62), 1e-9, 'exercise');
  close(pao2Equilibrium(0, 40, 1, 1) - 95, -10 / 0.35, 1e-9, 'oxygen_fault 1 → AaG + 28.6 (v2.1 steady drop)');
  close(pao2Equilibrium(0, 40, 0.82, 0), 0.21 * 0.82 * 713 - 50 - 4.73, 1e-9, 'low_oxygen FiO2 = 0.21·0.82');
});

test('P2 PaO2–PaCO2 cascade: exact step equals an RK4 solution of the two-lag ODE and is invariant to sub-stepping', () => {
  const a = {...zeroActions(), ventilation: 0.2}, inp = {...inputsAt(0, [{type: 'exercise', start: 0, end: 10, magnitude: 0.62}], 'temperate'), oxygen_fault: 0.3};
  const cInf = paco2Equilibrium(0.62, 0.2), f = (c, p) => [(cInf - c) / 90, (pao2Equilibrium(0.62, c, 1, 0.3) - p) / 10];
  let c = 40, p = 95; const n = 20000, h = 5 / n;
  for (let i = 0; i < n; i++) { const k1 = f(c, p), k2 = f(c + h / 2 * k1[0], p + h / 2 * k1[1]), k3 = f(c + h / 2 * k2[0], p + h / 2 * k2[1]), k4 = f(c + h * k3[0], p + h * k3[1]);
    c += h / 6 * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]); p += h / 6 * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]); }
  close(paO2CascadeStep(95, 40, a, inp, 5), p, 1e-9, 'PaO2 after 5 s');
  const s0 = {...rest()}, one = eulerStep(s0, a, restQ(), inp, 1).next;
  let x = {...s0}; for (let i = 0; i < 10; i++) x = eulerStep(x, a, restQ(), inp, 0.1).next;
  close(one.paO2, x.paO2, 1e-10, 'PaO2 1 step vs 10 sub-steps'); close(one.co2, x.co2, 1e-10, 'PaCO2');
});

test('P2 RR display and VE/VCO2: VE = VA/(1 − VD/VT), RR = VE/(0.5 + 2v); VE/VCO2 = 863/(PaCO2·(1 − VD/VT)) at PaCO2_eq', () => {
  close(respiratoryRateOf(0, 0), 4.315 / 0.7 / 0.5, 1e-12); close(respiratoryRateOf(0, 0), 12.33, 0.005);
  const E = 0.62, v = 0.4, ve = minuteVentilation(E, v);
  close(ve, (4.315 + 0.4 * 75.685) / 0.8, 1e-12);
  close(ve / (vco2Of(E) / 1000), 863 / (paco2Equilibrium(E, v) * 0.8), 1e-9, 'near-tautological identity');
  assert.ok(!STATE_KEYS.includes('respiratoryRate'), 'RR is display only, not a state');
});

test('P2 linearization at rest: ∂PaCO2+/∂v = −(1 − e^(−1/90))·40·75.685/4.315; ∂PaO2+/∂PaCO2 matches the cascade', () => {
  const lin = linearizeStep({...REST_STATE}, zeroActions(), {...PARAMS.qRest}, inputsAt(0, [], 'temperate'), 1);
  const ix = k => STATE_KEYS.indexOf(k), iu = k => lin.inputKeys.indexOf(k);
  close(lin.B[ix('co2')][iu('ventilation')], -(1 - Math.exp(-1 / 90)) * 40 * 75.685 / 4.315, 1e-6);
  close(lin.A[ix('co2')][ix('co2')], Math.exp(-1 / 90), 1e-8);
  // ∂p(1)/∂c0 = ∂K/∂c0·(e^(−1/90) − e^(−1/10)), ∂K/∂c0 = −(1/RER)·τ_C/(τ_C − τ_O) = −(1/0.8)·90/80
  close(lin.A[ix('paO2')][ix('co2')], -(1 / 0.8) * (90 / 80) * (Math.exp(-1 / 90) - Math.exp(-1 / 10)), 1e-7);
  close(lin.A[ix('paO2')][ix('paO2')], Math.exp(-1 / 10), 1e-8);
});
