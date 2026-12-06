#!/usr/bin/env node
// M4 report generated only from saved run JSON (never from live runs).
// Usage: node v3/tools/m4_report.js [dir under results/v3, default m4_check]
// Table 1 (headline): S1/S5 violation seconds (robustness), pre-exercise fallback, peak T, ADMM iterations, messages.
// Table 2 (diagnostics): B̂ − B error, ADMM convergence/gap, cardiac-support oscillation (c total variation and
// reversals), and the cardiovascular agent's Σr̂ error at the saved 5 s samples (dynamic-consensus spike, contract §15).
import {readdirSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const dir = resolve(root, process.argv[2] ?? 'm4_check');
const ORDER = {independent: 0, centralized_oracle: 1, centralized_estimated: 2, admm: 3};
const f = (v, d = 2) => v === null || v === undefined ? '–' : Number(v).toFixed(d);
const runs = readdirSync(dir).filter(n => n.endsWith('.json') && n !== 'random_instances.json')
  .map(n => JSON.parse(readFileSync(join(dir, n), 'utf8')))
  .sort((a, b) => a.config.controller.localeCompare(b.config.controller) || (a.config.topology ?? '').localeCompare(b.config.topology ?? '') ||
    Number(b.config.noise) - Number(a.config.noise) || ORDER[a.config.allocator] - ORDER[b.config.allocator] ||
    (a.config.r2HeartRate ?? 'raw').localeCompare(b.config.r2HeartRate ?? 'raw') * -1 || (a.config.budgetMargin ?? 'none').localeCompare(b.config.budgetMargin ?? 'none'));

// Max relative gap over ADMM calls with J_central ≥ 1e-3. J_central is stored per call from M4 on; for a nonzero gap it
// also equals gapAbs/gap exactly (gap = gapAbs/J_central when J_central ≥ 1e-9), and a zero gap contributes 0.
const bindingGap = r => Math.max(0, ...r.allocationLog.filter(e => e.gap !== undefined && e.gap !== null && e.gap !== 0)
  .filter(e => (e.Jcentral ?? e.gapAbs / e.gap) >= 1e-3).map(e => e.gap));
// Margin and R2 HR source (follow-up): runs saved before the follow-up have neither field; they used margin 'none' and
// raw HR in the R2 support law.
const margin = r => r.config.budgetMargin ?? 'none', hrSrc = r => r.config.controller === 'R2' ? r.config.r2HeartRate ?? 'raw' : '–';
const key = r => `| ${r.config.controller} | ${r.config.topology ?? '(none)'} | ${r.config.noise ? 'on' : 'off'} | ${r.config.allocator} | ${margin(r)} | ${hrSrc(r)} |`;
console.log(`Headline exercise_heat_dehydration, seed 1, from ${dir}. S5 with ε_S5 = 0.01 L/min. Violation seconds (robustness).`);
console.log('| Ctrl | Topology | Noise | Allocator | Margin | R2 HR | S1 s (rob) | S5 s (rob) | S5 pre-ex s | Fallback pre-ex s | Fallback total s | Peak T °C | ADMM iter mean / max | Msgs consensus | Msgs ADMM |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of runs) {
  const m = r.metrics, a = m.allocation, s = m.stl, admm = r.config.allocator === 'admm';
  console.log(`${key(r)} ${m.violationSeconds.S1} (${f(s.S1.robustness, 1)}) | ${m.violationSeconds.S5} (${f(s.S5.robustness, 3)}) | ${m.violationSeconds.S5_preExercise} | ` +
    `${m.fallbackSecondsPreExercise} | ${f(m.fallbackSeconds, 0)} | ${f(m.peakTemperature, 3)} | ${admm ? `${f(a.iterations.mean, 1)} / ${a.iterations.max}` : '–'} | ` +
    `${m.messages.consensus} | ${m.messages.admm} |`);
}

console.log('\nDiagnostics. B_used − B over B̂-based calls [L/min] (B_used = B̂, or B̂ − z·σ_B with margin "sigma"); gap = (J − J_central)/max(J_central, 1e-9) on identical inputs; c = cardiac support.');
console.log('| Ctrl | Topology | Noise | Allocator | Margin | R2 HR | B̂ unknown calls | B_used−B mean / RMSE / min / max | ADMM capped calls | ADMM rel. gap max (J_c ≥ 1e-3) | ADMM abs. gap max | max|ΔQ| vs central | c total variation | c reversals (|Δc| ≥ 1e-3 / ≥ 0.01) | max Δc in 1 s (t) | cv Σr̂ err max / RMS (5 s samples) |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of runs) {
  const m = r.metrics, a = m.allocation, be = a.budgetError, cs = m.cardiacSupport, T = r.trajectory, admm = r.config.allocator === 'admm';
  let spike = '–';
  if (T.est_cv_sumR) {
    const e = T.est_cv_sumR.map((v, i) => v === null ? null : v - T.true_sumR[i]).filter(v => v !== null);
    spike = `${f(Math.max(...e.map(Math.abs)), 3)} / ${f(Math.sqrt(e.reduce((s, v) => s + v * v, 0) / e.length), 3)}`;
  }
  console.log(`${key(r)} ${a.budgetUnknownCalls} | ${be ? `${f(be.mean, 3)} / ${f(be.rmse, 3)} / ${f(be.min, 3)} / ${f(be.max, 3)}` : '–'} | ` +
    `${admm ? a.notConverged : '–'} | ${admm ? bindingGap(r).toExponential(1) : '–'} | ${admm ? a.gapAbs.max.toExponential(1) : '–'} | ${admm ? a.maxDeviation.max.toExponential(1) : '–'} | ` +
    `${f(cs.totalVariation, 2)} | ${cs.reversals} / ${cs.reversalsLarge ?? '–'} | ${f(cs.maxStep, 3)} (${cs.tMaxStep}) | ${spike} |`);
}
