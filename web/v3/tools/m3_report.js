#!/usr/bin/env node
// M3 report generated only from saved run JSON (never from live runs).
// Usage: node v3/tools/m3_report.js [dir under results/v3, default m3_check]
// Prints per run: pre-exercise fallback/S5 time, consensus messages, λ2(L), spectral gap of W, and the estimation
// RMSE per quantity and agent (units: BV L, CaO2 mL/L, Qm/CO/sumQ/sumR L/min; '–' = agent never had an estimate).
import {readdirSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const dir = resolve(root, process.argv[2] ?? 'm3_check');
const AG = ['respiratory', 'cardiovascular', 'metabolic', 'renal', 'nervous'], SH = ['resp', 'cv', 'met', 'ren', 'nerv'];
const f = (v, d = 3) => v === null || v === undefined ? '–' : Number(v).toFixed(d);

for (const file of readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
  const r = JSON.parse(readFileSync(join(dir, file), 'utf8')), c = r.config, m = r.metrics, e = m.estimation;
  console.log(`\n${r.scenario} ${c.controller} alloc=${c.allocator} topo=${c.topology ?? 'none'} seed=${c.seed} noise=${c.noise ? 'on' : 'off'}`);
  console.log(`  pre-exercise fallback=${m.fallbackSecondsPreExercise}s S5 pre-ex=${m.violationSeconds.S5_preExercise}s | total fallback=${f(m.fallbackSeconds, 0)}s ` +
    `viol S1=${m.violationSeconds.S1}s S2=${m.violationSeconds.S2}s S3=${m.violationSeconds.S3}s S5=${m.violationSeconds.S5}s | peakT=${f(m.peakTemperature)} minGO2=${f(m.minGO2, 1)} | consensus msgs=${m.messages.consensus}`);
  if (!e) continue;
  console.log(`  λ2(L)=${f(e.lambda2L, 4)} gap(W)=${f(e.spectralGapW, 4)} components=${e.components.length} rounds=${e.rounds}`);
  console.log(`  RMSE      ${SH.map(s => s.padStart(9)).join('')}   (missing s: ${SH.join('/')})`);
  for (const [q, row] of Object.entries(e.rmse))
    console.log(`  ${q.padEnd(8)}${AG.map(a => f(row[a], 4).padStart(9)).join('')}   (${AG.map(a => e.missingSeconds[q][a]).join('/')})`);
}
