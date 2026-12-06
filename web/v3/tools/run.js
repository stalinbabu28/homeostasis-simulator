#!/usr/bin/env node
// Usage: node v3/tools/run.js <scenario> <controller> <seed> [--noise on|off] [--allocator <name>]
//        [--skin-cap] [--dt 1|0.5|0.25] [--topology original_sym|ring|full] [--out <dir under results/v3>]
// Allocators: independent | centralized (= centralized_oracle, true B) | centralized_estimated | admm (both on the hub's B̂).
// R2 (and any controller with a B̂-based allocator) uses consensus estimation over --topology (default ring). R2 defaults to admm.
// Prints a one-line summary. With --out, saves <scenario>_<controller>_<seed>_<noise>.json and refuses to overwrite.
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runScenario} from '../simulation/engine.js';
import {SCENARIO_NAMES} from '../core/contract.js';
import {TOPOLOGY_NAMES_V3} from '../estimation/graphs.js';
import {ALLOCATOR_NAMES, ALLOCATOR_SPECS} from '../allocation/registry.js';

const RESULTS_V3 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');

export function parseArgs(argv) {
  const [scenario, controller, seedText, ...rest] = argv;
  if (!SCENARIO_NAMES.includes(scenario) || !['R0', 'R1', 'R2', 'R3', 'R4'].includes(controller) || !/^\d+$/.test(seedText ?? ''))
    throw new Error(`usage: run.js <${SCENARIO_NAMES.join('|')}> <R0|R1|R2|R3|R4> <seed> [--noise on|off] [--allocator ${ALLOCATOR_NAMES.join('|')}] [--skin-cap] [--dt 1] [--topology ${TOPOLOGY_NAMES_V3.join('|')}] [--out dir]`);
  const opts = {scenario, controller, seed: Number(seedText), noise: true};
  let out = null;
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i];
    if (f === '--noise') opts.noise = rest[++i] !== 'off';
    else if (f === '--allocator') { opts.allocator = rest[++i]; if (!ALLOCATOR_NAMES.includes(opts.allocator)) throw new Error(`Unknown allocator ${opts.allocator}`); }
    else if (f === '--skin-cap') opts.requestOverride = {s: 0.1};
    else if (f === '--budget-margin') opts.budgetMargin = rest[++i];
    else if (f === '--r2-hr') opts.r2HeartRate = rest[++i];
    else if (f === '--dt') opts.dt = Number(rest[++i]);
    else if (f === '--no-guard') opts.guard = false;   // R4 only
    else if (f === '--no-info') opts.infoAction = false; // R4 only (guard-only)
    else if (f === '--out') out = rest[++i];
    else if (f === '--topology') {
      opts.topology = rest[++i];
      if (!TOPOLOGY_NAMES_V3.includes(opts.topology)) throw new Error(`Unknown topology ${opts.topology}`);
    }
    else throw new Error(`Unknown flag ${f}`);
  }
  // Topology only matters where consensus runs: R2, or an allocator on the hub's B̂ (M4 decision C).
  if (opts.topology && !['R2', 'R3', 'R4'].includes(controller) && ALLOCATOR_SPECS[opts.allocator ?? 'independent'].budget !== 'hub')
    throw new Error('--topology applies only to R2 or to a B̂-based allocator (centralized_estimated, admm)');
  return {opts, out};
}

const fmt = (v, d = 2) => v === null || v === undefined ? 'n/a' : Number(v).toFixed(d);
export function summaryLine(res) {
  const m = res.metrics, c = res.config, s = m.stl;
  const stl = ['S1', 'S2', 'S3', 'S4', 'S5'].map(k => `${k}:${s[k].status === 'not_applicable' ? 'n/a' : s[k].satisfied === null ? '?' : s[k].satisfied ? 'ok' : 'VIOL'}(${fmt(s[k].robustness)})`).join(' ');
  return `${res.scenario} ${c.controller} seed=${c.seed} noise=${c.noise ? 'on' : 'off'} alloc=${c.allocator}${c.budgetMargin && c.budgetMargin !== 'none' ? ` margin=${c.budgetMargin}` : ''}${c.controller === 'R2' && c.r2HeartRate === 'raw' ? ' hr=raw' : ''}${c.topology ? ` topo=${c.topology}` : ''}${c.requestOverride ? ' skinCap' : ''}${c.controller === 'R4' ? (c.infoAction ? ' guard+query' : c.guard ? ' guard-only' : ' no-guard') : ''} | ` +
    `peakT=${fmt(m.peakTemperature, 3)}C minGO2=${fmt(m.minGO2, 1)} finalBV=${fmt(m.finalBloodVolume, 3)}L peakHR=${fmt(m.peakHeartRate, 1)} peakCO=${fmt(m.peakCardiacOutput)} ` +
    `viol[s] S1=${m.violationSeconds.S1} S2=${m.violationSeconds.S2} S3=${m.violationSeconds.S3} S5=${m.violationSeconds.S5} (S5 pre-ex=${m.violationSeconds.S5_preExercise}) ` +
    `fallback=${fmt(m.fallbackSeconds, 0)}s (pre-ex=${m.fallbackSecondsPreExercise}s) conflict=${m.conflictSecondsExercise}s ` +
    `overshoot pk=${fmt(m.overshootPeak, 3)} int=${fmt(m.overshootIntegralL, 3)}L effort=${fmt(m.controlEffort, 0)}s | ${stl}`;
}

// Saved run files store the trajectory every `resolution` seconds (default 5 s; approved decision 2026-11-11).
// Metrics are computed on the full 1 s trajectory before downsampling. T_end is kept if not on the grid.
export function downsample(res, resolution = 5) {
  const T = res.trajectory, keep = T.t.map((t, i) => t % resolution === 0 || i === T.t.length - 1);
  const trajectory = Object.fromEntries(Object.entries(T).map(([k, v]) => [k, v.filter((_, i) => keep[i])]));
  return {...res, trajectory, trajectoryResolutionSeconds: resolution, metricsComputedAtResolutionSeconds: 1};
}

export function saveResult(res, outDir, {resolution = 5} = {}) {
  const dir = resolve(RESULTS_V3, outDir);
  if (!dir.startsWith(RESULTS_V3)) throw new Error('Output must be under results/v3/');
  const c = res.config;
  const file = join(dir, `${res.scenario}_${c.controller}_${c.allocator}${c.topology ? `_${c.topology}` : ''}${c.requestOverride ? '_skincap' : ''}${c.budgetMargin && c.budgetMargin !== 'none' ? `_margin-${c.budgetMargin}` : ''}${c.controller === 'R2' && c.r2HeartRate === 'raw' ? '_hr-raw' : ''}${c.controller === 'R4' ? (c.infoAction ? '_guard-query' : c.guard ? '_guard-only' : '_noguard') : ''}_seed${c.seed}_noise-${c.noise ? 'on' : 'off'}.json`);
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${file}`);
  mkdirSync(dir, {recursive: true});
  writeFileSync(file, JSON.stringify(downsample(res, resolution)));
  return file;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const {opts, out} = parseArgs(process.argv.slice(2));
    const res = runScenario(opts);
    console.log(summaryLine(res));
    if (out) console.log(`saved ${saveResult(res, out)}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
