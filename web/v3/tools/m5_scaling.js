#!/usr/bin/env node
// M5 time-boxed QP scaling check: R3 headline (ring, noise on, seed 1, margin none) with the unscaled QP (scaling 0,
// the default) and with Ruiz equilibration (scaling 10). Saves per-agent QP iterations and wall-clock solve times,
// plus the run outcome, to results/v3/<out>/scaling.json (default m5_scaling); refuses to overwrite. Runs sequentially.
// Usage: node v3/tools/m5_scaling.js [out]        Print: node v3/tools/m5_scaling.js --print [out]
import {existsSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runScenario} from '../simulation/engine.js';

const RESULTS_V3 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const print = process.argv.includes('--print');
const out = process.argv.slice(2).find(a => !a.startsWith('--')) ?? 'm5_scaling';
const file = join(RESULTS_V3, out, 'scaling.json');

const show = data => {
  console.log('| QP scaling | Agent | Iterations mean / max | Solve ms mean / max | Status | Run wall-clock s | S1 / S3 / S5 viol s | Peak T °C |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const v of data.variants) for (const [a, m] of Object.entries(v.mpc))
    console.log(`| ${v.scaling} | ${a} | ${m.iterations.mean.toFixed(0)} / ${m.iterations.max} | ${m.solveMs.mean.toFixed(1)} / ${m.solveMs.max.toFixed(0)} | ` +
      `${Object.entries(m.status).map(([k, n]) => `${k} ${n}`).join(', ')} | ${v.wallSeconds.toFixed(0)} | ${v.violationSeconds.S1} / ${v.violationSeconds.S3} / ${v.violationSeconds.S5} | ${v.peakTemperature.toFixed(3)} |`);
};

if (print) show(JSON.parse(readFileSync(file, 'utf8')));
else {
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${file}`);
  const variants = [];
  for (const scaling of [0, 10]) {
    const t0 = performance.now();
    const res = runScenario({scenario: 'exercise_heat_dehydration', controller: 'R3', seed: 1, noise: true, topology: 'ring', mpc: {qp: {scaling}}});
    const strip = Object.fromEntries(Object.entries(res.metrics.mpc).map(([a, m]) => [a, {decisions: m.decisions, status: m.status, iterations: m.iterations, solveMs: m.solveMs}]));
    variants.push({scaling, wallSeconds: (performance.now() - t0) / 1000, mpc: strip, violationSeconds: res.metrics.violationSeconds, peakTemperature: res.metrics.peakTemperature});
  }
  const data = {version: 'homeosim-v3-m5', note: 'Wall-clock times are machine-dependent and non-deterministic.', variants};
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(data, null, 1));
  show(data);
}
