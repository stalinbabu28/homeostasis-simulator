#!/usr/bin/env node
// M4 random-instance study: hub-based ADMM (contract defaults, cold start) vs the centralized KKT optimum.
// Usage: node v3/tools/m4_random.js [--n 250] [--seed 2024] [--out m4_check]
// Saves results/v3/<out>/random_instances.json (refuses to overwrite) and prints the summary from that saved file.
// Gap = (J_admm − J_central)/max(J_central, 1e-9) (contract §12); J in (L/min)² weighted units.
import {existsSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {solveAdmm, ADMM_DEFAULTS} from '../allocation/admm.js';
import {allocateCentralized, objective} from '../allocation/centralized.js';
import {randomInstances, REGIMES} from '../allocation/instances.js';
import {mulberry32} from '../core/rng.js';
import {FLOWS, clamp, VERSION} from '../core/contract.js';

const RESULTS_V3 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const n = Number(arg('--n', 250)), seed = Number(arg('--seed', 2024)), out = arg('--out', 'm4_check');
const file = join(resolve(RESULTS_V3, out), 'random_instances.json');
if (!file.startsWith(RESULTS_V3)) throw new Error('Output must be under results/v3/');

if (!existsSync(file)) {
  const rows = randomInstances(mulberry32(seed), n).map((p, j) => {
    const a = solveAdmm(p, {trace: true}), c = allocateCentralized(p);
    const rb = Object.fromEntries(FLOWS.map(i => [i, clamp(p.requests[i], p.qMin[i], p.qMax[i])]));
    const J = objective(a.Q_cmd, rb, p.weights), Jc = objective(c.Q_cmd, rb, p.weights);
    // Per-residual monotonicity after a 5-iteration burn-in (increases > 1e-12 at levels > 1e-9 count).
    const lastIncrease = key => a.trace.reduce((l, t, k) => k > 0 && t[key] - a.trace[k - 1][key] > 1e-12 && a.trace[k - 1][key] > 1e-9 ? k + 1 : l, 0);
    return {j, regime: p.regime, budget: p.budget, iterations: a.iterations, converged: a.converged, messages: a.messages,
      primal: a.primal, dual: a.dual, repaired: a.repaired, J, Jc, gap: (J - Jc) / Math.max(Jc, 1e-9), gapAbs: J - Jc,
      maxDeviation: Math.max(...FLOWS.map(i => Math.abs(a.Q_cmd[i] - c.Q_cmd[i]))),
      budgetExcess: FLOWS.reduce((s, i) => s + a.Q_cmd[i], 0) - p.budget,
      lastPrimalIncrease: lastIncrease('primal'), lastDualIncrease: lastIncrease('dual')};
  });
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify({version: VERSION, generator: 'web/v3/tools/m4_random.js', seed, n, admm: ADMM_DEFAULTS, warmStart: false, rows}));
  console.log(`saved ${file}`);
} else console.log(`exists (not regenerated): ${file}`);

// Summary printed from the saved file only.
const saved = JSON.parse(readFileSync(file, 'utf8'));
const f = (v, d = 3) => v === null ? '–' : Math.abs(v) < 1e-3 && v !== 0 ? v.toExponential(2) : v.toFixed(d);
const summarize = rows => {
  const m = k => rows.reduce((s, r) => s + r[k], 0) / rows.length, mx = k => Math.max(...rows.map(r => r[k]));
  return `n=${String(rows.length).padStart(3)} iter mean=${f(m('iterations'), 1).padStart(6)} max=${String(mx('iterations')).padStart(3)} capped=${String(rows.filter(r => !r.converged).length).padStart(3)} ` +
    `gap mean=${f(m('gap'))} max=${f(mx('gap'))} (J_c≥1e-3: ${f(Math.max(0, ...rows.filter(r => r.Jc >= 1e-3).map(r => r.gap)))}) | absGap max=${f(mx('gapAbs'))} | max|ΔQ|=${f(mx('maxDeviation'))} L/min | max(ΣQ−B)=${f(mx('budgetExcess'))} | ` +
    `per-residual increase after it.5: primal ${rows.filter(r => r.lastPrimalIncrease > 6).length}, dual ${rows.filter(r => r.lastDualIncrease > 6).length}`;
};
console.log(`ADMM ρ=${saved.admm.rho} maxIter=${saved.admm.maxIter} eps=${saved.admm.epsPrimal}/${saved.admm.epsDual}, cold start, seed=${saved.seed}`);
for (const g of REGIMES) console.log(`  ${g.padEnd(9)} ${summarize(saved.rows.filter(r => r.regime === g))}`);
console.log(`  ${'all'.padEnd(9)} ${summarize(saved.rows)}`);
