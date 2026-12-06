#!/usr/bin/env node
// Prints one-line summaries generated from saved run JSON files (never from live runs).
// Usage: node v3/tools/summarize.js <dir under results/v3>
import {readdirSync, readFileSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {summaryLine} from './run.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../results/v3');
const dir = resolve(root, process.argv[2] ?? 'm2_baseline');
for (const f of readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'integrator_check.json').sort()) {
  console.log(summaryLine(JSON.parse(readFileSync(join(dir, f), 'utf8'))));
}
