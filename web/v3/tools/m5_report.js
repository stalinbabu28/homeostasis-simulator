#!/usr/bin/env node
// M5 report generated only from saved run JSON (never from live runs).
// Usage: node v3/tools/m5_report.js [dir under results/v3, default m5_check]
// Table 1: per scenario, R1 / R2 / R3: S1–S5 violation seconds (robustness), peak T, min g_O2, pre-exercise and total
//          fallback, cardiac-support effort, messages.
// Table 2: R3 MPC solver: status counts, QP iterations and wall-clock solve time per agent (non-deterministic; the
//          saved runs were produced in parallel batches, so times include machine contention).
// Table 3: R3 STL-row activity per agent over the run's decisions: active by dual (> 1e-3), by slack (> 1e-6), tight
//          (predicted margin < 0.99·m_ref; S5: < 0.1 L/min), any; S4 (penalty): predicted terminal-window |T − 37|
//          outside the 0.5 °C band / above 0.25 °C.
import {readdirSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const dir = resolve(root, process.argv[2] ?? 'm5_check');
const SC = ['exercise_heat_dehydration', 'exercise_only', 'heat_only'];
const f = (v, d = 2) => v === null || v === undefined ? '–' : Number(v).toFixed(d);
const runs = readdirSync(dir).filter(n => n.endsWith('.json')).map(n => JSON.parse(readFileSync(join(dir, n), 'utf8')))
  .sort((a, b) => SC.indexOf(a.scenario) - SC.indexOf(b.scenario) || a.config.controller.localeCompare(b.config.controller) ||
    (a.config.topology ?? '').localeCompare(b.config.topology ?? '') || (a.config.budgetMargin ?? 'none').localeCompare(b.config.budgetMargin ?? 'none'));
const key = r => `| ${r.scenario} | ${r.config.controller} | ${r.config.allocator} | ${r.config.topology ?? '(none)'} | ${r.config.budgetMargin ?? 'none'} |`;
const viol = (m, k) => k === 'S4' ? (m.stl.S4.status === 'not_applicable' ? 'n/a' : `${m.stl.S4.satisfied ? 'sat' : 'VIOL'} (${f(m.stl.S4.robustness, 2)})`)
  : `${m.violationSeconds[k]} (${f(m.stl[k].robustness, k === 'S5' || k === 'S3' ? 3 : 1)})`;

console.log(`M5 check, seed 1, noise on, from ${dir}. Violation seconds (robustness); S5 with ε_S5 = 0.01 L/min; S4 at t_e = 2100.`);
console.log('| Scenario | Ctrl | Allocator | Topology | Margin | S1 s (rob) | S2 s (rob) | S3 s (rob) | S4 | S5 s (rob) | S5 pre-ex s | Peak T °C | Min g_O2 mL/min | Fallback pre-ex / total s | Effort s | Msgs consensus / ADMM / mpc_plan |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of runs) {
  const m = r.metrics, ms = m.messages;
  console.log(`${key(r)} ${viol(m, 'S1')} | ${viol(m, 'S2')} | ${viol(m, 'S3')} | ${viol(m, 'S4')} | ${viol(m, 'S5')} | ${m.violationSeconds.S5_preExercise} | ` +
    `${f(m.peakTemperature, 3)} | ${f(m.minGO2, 1)} | ${m.fallbackSecondsPreExercise} / ${f(m.fallbackSeconds, 0)} | ${f(m.controlEffort, 0)} | ${ms.consensus} / ${ms.admm} / ${ms.mpc_plan ?? 0} |`);
}

const r3 = runs.filter(r => r.config.controller === 'R3');
const AG = ['cardiovascular', 'nervous', 'renal'];
console.log('\nR3 MPC solver per agent (QP iterations mean / max; wall-clock solve ms mean / max; status counts over all decisions).');
console.log('| Scenario | Topology | Margin | Agent | Decisions | Status | Iterations mean / max | Solve ms mean / max |');
console.log('|---|---|---|---|---|---|---|---|');
for (const r of r3) for (const a of AG) {
  const m = r.metrics.mpc[a];
  console.log(`| ${r.scenario} | ${r.config.topology} | ${r.config.budgetMargin} | ${a} | ${m.decisions} | ${Object.entries(m.status).map(([k, v]) => `${k} ${v}`).join(', ')} | ` +
    `${f(m.iterations.mean, 0)} / ${m.iterations.max} | ${f(m.solveMs.mean, 1)} / ${f(m.solveMs.max, 0)} |`);
}

console.log('\nR3 STL-row activity (number of decisions, out of the agent\'s decisions, in which the row group is active). H = 12 × 5 s.');
console.log('| Scenario | Topology | Margin | Agent | Row | Decisions | Dual > 1e-3 | Slack > 1e-6 | Tight | Any | Slack total |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of r3) for (const a of AG) for (const [g, v] of Object.entries(r.metrics.mpc[a].groups)) {
  if (g === 'S4') { console.log(`| ${r.scenario} | ${r.config.topology} | ${r.config.budgetMargin} | ${a} | S4 (penalty) | ${v.decisions} | – | – | outside band ${v.outsideBand}, > 0.25 °C ${v.halfBand} | – | – |`); continue; }
  console.log(`| ${r.scenario} | ${r.config.topology} | ${r.config.budgetMargin} | ${a} | ${g} | ${v.decisions} | ${v.dual} | ${v.slack} | ${v.tight} | ${v.any} | ${f(v.slackTotal, 3)} |`);
}
// Explicit statement on the nervous S2 row (requested in the M5 review).
const s2 = r3.map(r => r.metrics.mpc.nervous.groups.S2);
const s2Dual = s2.reduce((s, v) => s + v.dual, 0), s2Slack = s2.reduce((s, v) => s + v.slack, 0), s2Dec = s2.reduce((s, v) => s + v.decisions, 0);
console.log(`\nNervous S2 row over all ${r3.length} R3 runs: active by dual in ${s2Dual} and by slack in ${s2Slack} of ${s2Dec} decisions` +
  (s2Dual + s2Slack === 0 ? ' — the S2 row is NEVER active within the 60 s horizon.' : '.'));
const s4 = r3.filter(r => r.scenario !== 'heat_only').map(r => r.metrics.mpc.nervous.groups.S4);
console.log(`Nervous S4 penalty (exercise scenarios): predicted terminal window outside the band in ${s4.reduce((s, v) => s + v.outsideBand, 0)} of ${s4.reduce((s, v) => s + v.decisions, 0)} decisions.`);
// R2+ binding requirement (contract §13.2): headline pre-exercise fallback ≤ 60 s on ring and full.
for (const r of runs.filter(x => x.scenario === 'exercise_heat_dehydration' && ['R2', 'R3'].includes(x.config.controller)))
  if (r.metrics.fallbackSecondsPreExercise > 60) console.log(`REQUIREMENT FAILED: ${key(r)} pre-exercise fallback ${r.metrics.fallbackSecondsPreExercise} s > 60 s`);
console.log('R2+ headline pre-exercise fallback ≤ 60 s: checked for every R2/R3 headline run above (failures, if any, are listed).');
