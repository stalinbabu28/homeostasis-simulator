#!/usr/bin/env node
// Open-loop eigenvalues of the linearized v3 one-step map x+ = f(x, u), dt = 1 s, noise-free, unclipped.
// "Open loop": actions and commanded flows are held at the operating-point values (no agent feedback).
// Operating points:
//   rest     — neutral rest (temperate, BV 5.0, resting flows, actions 0, E = 0); an exact equilibrium (§2.9).
//   exercise — state of the noise-free R0 exercise_only run at t = 1200 s, E = 0.7, R0 actions/flows. NOT an equilibrium
//              (temperature and lactate are still changing), so the eigenvalues describe local dynamics only.
//   headline — state of the noise-free R1 exercise_heat_dehydration run at t = 1200 s with that run's actions and
//              commanded flows held; the physical fallback is active there, which couples flows to HR and BV via B.
//              Also NOT an equilibrium.
// Continuous-time equivalents: λ_c = ln(λ_d)/dt [1/s]; time constant τ = −1/Re(λ_c) [s].
import {linearizeStep, eigenvalues, INPUT_KEYS} from '../environment/linearize.js';
import {REST_STATE, PARAMS, zeroActions, inputsAt, SCENARIOS, STATE_KEYS} from '../core/contract.js';
import {rates} from '../environment/dynamics.js';
import {runScenario} from '../simulation/engine.js';

function pointFromRun(scenario, controller, t) {
  const T = runScenario({scenario, controller, seed: 0, noise: false}).trajectory, i = T.t.indexOf(t);
  const state = Object.fromEntries(STATE_KEYS.map(k => [k, T[k][i]]));
  const actions = Object.fromEntries(Object.keys(zeroActions()).map(k => [k, T[`a_${k}`][i]]));
  const sc = SCENARIOS[scenario];
  return {state, actions, Qcmd: {m: T.Qcmd_m[i], s: T.Qcmd_s[i], k: T.Qcmd_k[i]}, inputs: inputsAt(t, sc.schedule, sc.environment), fallbackActive: T.fallbackActive[i] === 1};
}

export function operatingPoints() {
  const rest = {state: {...REST_STATE}, actions: zeroActions(), Qcmd: {...PARAMS.qRest}, inputs: inputsAt(0, [], 'temperate'), fallbackActive: false};
  return {rest, exercise: pointFromRun('exercise_only', 'R0', 1200), headline: pointFromRun('exercise_heat_dehydration', 'R1', 1200)};
}

export function eigenReport(dt = 1) {
  const out = {};
  for (const [name, op] of Object.entries(operatingPoints())) {
    const lin = linearizeStep(op.state, op.actions, op.Qcmd, op.inputs, dt);
    const ev = eigenvalues(lin.A).map(({re, im}) => {
      const mag = Math.hypot(re, im), lc = {re: Math.log(mag) / dt, im: Math.atan2(im, re) / dt};
      return {re, im, modulus: mag, contRe: lc.re, contIm: lc.im, tau: lc.re < 0 ? -1 / lc.re : Infinity};
    });
    const r = rates(op.state, op.actions, op.Qcmd, op.inputs).rates;
    out[name] = {eigenvalues: ev, spectralRadius: Math.max(...ev.map(e => e.modulus)), maxAbsRate: Math.max(...Object.values(r).map(Math.abs)), fallbackActive: op.fallbackActive, state: op.state, inputs: INPUT_KEYS};
  }
  return out;
}

if (process.argv[1]?.endsWith('eigen_report.js')) {
  const rep = eigenReport();
  for (const [name, r] of Object.entries(rep)) {
    console.log(`\n== ${name} operating point (max |rate| = ${r.maxAbsRate.toExponential(2)} units/min; ${r.maxAbsRate < 1e-12 ? 'equilibrium' : 'NOT an equilibrium'}) ==`);
    const rho = r.spectralRadius, verdict = Math.abs(rho - 1) < 1e-9 ? 'marginal (unit eigenvalue: integrator)' : rho < 1 ? 'locally asymptotically stable' : 'unstable';
    console.log(`spectral radius of A = ${rho.toFixed(10)} → ${verdict}; fallback active: ${r.fallbackActive}`);
    console.log('  λ_d (discrete, dt=1 s)              |λ_d|        Re λ_c [1/s]   τ [s]');
    for (const e of r.eigenvalues) console.log(`  ${e.re.toFixed(8).padStart(12)} ${e.im >= 0 ? '+' : '-'} ${Math.abs(e.im).toFixed(8)}i   ${e.modulus.toFixed(10)}   ${e.contRe.toExponential(4).padStart(12)}   ${Number.isFinite(e.tau) ? e.tau.toFixed(1) : 'inf'}`);
  }
}
