#!/usr/bin/env node
// M6 report generated only from saved run JSON (never from live runs).
// Usage: node v3/tools/m6_report.js [dir under results/v3, default m6_check]
// Table 1: R3 vs R4 guard-only vs R4 guard+query: S1–S5 seconds (robustness), peak T, min g_O2, guard-active seconds
//          ("blocked" ticks), blocked MPC decisions (and those at the clamp), nervous knowledge ticks, query messages.
// Table 2: coverage of σ̂ — per agent, fraction of ticks (with an estimate) where the true g_O2 lies in
//          [ĝ − 2σ̂, ĝ + 2σ̂]; no-estimate ticks separately; and the fraction of allocation calls with B̂ − 2σ_B ≤ true B.
// Table 3: factivity — ticks with K_i(p) but g_O2 < 0, and with K_i(¬p) but g_O2 ≥ 0, per agent.
// Nervous false-K(¬p) samples on the saved 5 s trajectory (time range) — the onset calibration finding.
import {readdirSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const dir = resolve(root, process.argv[2] ?? 'm6_check');
const AG = ['respiratory', 'cardiovascular', 'metabolic', 'renal', 'nervous'];
const f = (v, d = 2) => v === null || v === undefined ? '–' : Number(v).toFixed(d);
const variant = r => r.config.controller === 'R3' ? 'R3' : r.config.infoAction ? 'R4 guard+query' : r.config.guard ? 'R4 guard-only' : 'R4 no guard';
const ORDER = {'R3': 0, 'R4 guard-only': 1, 'R4 guard+query': 2};
const runs = readdirSync(dir).filter(n => n.endsWith('.json')).map(n => JSON.parse(readFileSync(join(dir, n), 'utf8')))
  .sort((a, b) => Number(b.config.noise) - Number(a.config.noise) || a.config.topology.localeCompare(b.config.topology) || ORDER[variant(a)] - ORDER[variant(b)]);
const key = r => `| ${variant(r)} | ${r.config.topology} | ${r.config.noise ? 'on' : 'off'} |`;
const viol = (m, k) => k === 'S4' ? `${m.stl.S4.satisfied ? 'sat' : 'VIOL'} (${f(m.stl.S4.robustness, 2)})` : `${m.violationSeconds[k]} (${f(m.stl[k].robustness, k === 'S1' ? 1 : 3)})`;

console.log(`M6 check, headline exercise_heat_dehydration, seed 1, ADMM, budgetMargin sigma, from ${dir}. Violation seconds (robustness).`);
console.log('| Variant | Topology | Noise | S1 s (rob) | S2 s (rob) | S3 s (rob) | S4 | S5 s (rob) | Peak T °C | Min g_O2 | Guard-active s | Blocked decisions (at clamp) / total | Nervous knows / knows-not / not-know-whether / no-estimate s | info_request / info_reply | Msgs consensus / ADMM / mpc_plan |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of runs) {
  const m = r.metrics, e = m.epistemic, n = e.agents.nervous, g = e.guard, ms = m.messages;
  console.log(`${key(r)} ${viol(m, 'S1')} | ${viol(m, 'S2')} | ${viol(m, 'S3')} | ${viol(m, 'S4')} | ${viol(m, 'S5')} | ${f(m.peakTemperature, 3)} | ${f(m.minGO2, 1)} | ` +
    `${g ? g.activeSeconds : '–'} | ${g ? `${g.blockedDecisions} (${g.atBoundDecisions}) / ${g.decisions}` : '–'} | ${n.knows} / ${n.knowsNot} / ${n.unknown - n.noEstimate} / ${n.noEstimate} | ` +
    `${ms.info_request} / ${ms.info_reply} | ${ms.consensus} / ${ms.admm} / ${ms.mpc_plan} |`);
}

console.log('\nCoverage (z = 2): per agent, fraction of ticks with an estimate where the true g_O2 (observation time) lies in [ĝ − 2σ̂, ĝ + 2σ̂] (no-estimate ticks); hub budget: fraction of B̂-based allocation calls with B̂ − 2σ_B ≤ true B. Target ≈ 0.95; not tuned.');
console.log(`| Variant | Topology | Noise | ${AG.join(' | ')} | Budget B̂ − 2σ_B ≤ B |`);
console.log(`|---|---|---|${AG.map(() => '---').join('|')}|---|`);
for (const r of runs) {
  const a = r.metrics.epistemic.agents, bc = r.metrics.allocation.budgetCoverage;
  console.log(`${key(r)} ${AG.map(id => `${f(a[id].coverage, 3)} (${a[id].noEstimate})`).join(' | ')} | ${bc ? `${f(bc.fraction, 3)} (${bc.covered}/${bc.calls})` : '–'} |`);
}

console.log('\nFactivity: ticks with K_i(muscleO2Safe) while true g_O2 < 0 / ticks with K_i(¬muscleO2Safe) while true g_O2 ≥ 0.');
console.log(`| Variant | Topology | Noise | ${AG.join(' | ')} |`);
console.log(`|---|---|---|${AG.map(() => '---').join('|')}|`);
for (const r of runs) {
  const a = r.metrics.epistemic.agents;
  console.log(`${key(r)} ${AG.map(id => `${a[id].factivityViolations} / ${a[id].knowsNotViolations}`).join(' | ')} |`);
}
const off = runs.filter(r => !r.config.noise);
const kViol = off.reduce((s, r) => s + AG.reduce((t, id) => t + r.metrics.epistemic.agents[id].factivityViolations, 0), 0);
console.log(`\nNoise-off factivity of K(p) over ${off.length} R4 runs (all agents): ${kViol} violating ticks${kViol === 0 ? ' — K(p) is factive.' : '.'}`);

// Nervous false K(¬p) on the saved 5 s trajectory: where in time do they occur?
console.log('\nNervous false K(¬p) samples on the saved 5 s trajectory (ep_nerv = −1 while g_O2 ≥ 0): count, first–last time [s].');
for (const r of runs) {
  const T = r.trajectory, ts = T.t.filter((t, i) => T.ep_nerv[i] === -1 && T.gO2[i] >= 0);
  console.log(`${key(r)} ${ts.length} samples${ts.length ? `, ${ts[0]}–${ts.at(-1)}` : ''} |`);
}

// Query effect (direction only, reported honestly).
console.log('\nInformation action vs guard-only: nervous "does not know whether" seconds (with an estimate) and guard-active seconds.');
for (const noise of [true, false]) for (const topology of ['ring', 'full']) {
  const g = runs.find(r => variant(r) === 'R4 guard-only' && r.config.topology === topology && r.config.noise === noise);
  const q = runs.find(r => variant(r) === 'R4 guard+query' && r.config.topology === topology && r.config.noise === noise);
  if (!g || !q) continue;
  const u = r => r.metrics.epistemic.agents.nervous.unknown - r.metrics.epistemic.agents.nervous.noEstimate;
  console.log(`- ${topology}, noise ${noise ? 'on' : 'off'}: not-know-whether ${u(g)} → ${u(q)} s (${u(q) < u(g) ? 'reduced' : u(q) > u(g) ? 'INCREASED' : 'unchanged'}); ` +
    `knows ${g.metrics.epistemic.agents.nervous.knows} → ${q.metrics.epistemic.agents.nervous.knows} s; guard-active ${g.metrics.epistemic.guard.activeSeconds} → ${q.metrics.epistemic.guard.activeSeconds} s.`);
}
