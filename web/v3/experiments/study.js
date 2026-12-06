#!/usr/bin/env node
// M7 final v3 study. Runs the matrix of study_matrix.js with N parallel worker processes, then aggregates.
//
//   node web/v3/experiments/study.js run       [--out study_01] [--workers 6] [--spec spec.json]
//   node web/v3/experiments/study.js aggregate [--out study_01]
//   node web/v3/experiments/study.js all       [--out study_01] [--workers 6] [--spec spec.json]
//
// Output under results/v3/<out>/: configs/canonical.json (spec + expanded runs), runs/<one JSON per run>,
// aggregate/{aggregate,trajectories,timing}.json, figures/*.svg, summary.md, summary_citations.json.
// RESUMABLE: `run` skips runs whose file exists and is a complete, valid JSON; it never overwrites a run file. An
// existing canonical.json must equal the current expansion (otherwise refuse). `aggregate` refuses to overwrite.
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync} from 'node:fs';
import {resolve, dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {M7_SPEC, M7_H1B_SPEC, expandSpec, stableStringify, estimatedCost} from './study_matrix.js';
import {buildAggregate, readValidRun} from './study_aggregate.js';
import {writeReport} from './study_report.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const RESULTS_V3 = resolve(HERE, '../../../results/v3');
const WORKER = join(HERE, 'study_worker.js');

export function canonicalFor(spec) {
  const {runs, cells} = expandSpec(spec);
  return {spec, runs, cells};
}

function writeNew(path, text) {
  if (existsSync(path)) throw new Error(`Refusing to overwrite ${path}`);
  mkdirSync(dirname(path), {recursive: true}); writeFileSync(path, text);
}

// Writes (or checks) configs/canonical.json; returns the canonical object.
export function prepare(outDir, spec) {
  const canonical = canonicalFor(spec), text = stableStringify(canonical, 1) + '\n', path = join(outDir, 'configs', 'canonical.json');
  if (existsSync(path)) {
    if (readFileSync(path, 'utf8') !== text) throw new Error(`${path} exists and differs from this spec; refusing to mix studies`);
  } else writeNew(path, text);
  return canonical;
}

export function runStatus(outDir, canonical) {
  const runsDir = join(outDir, 'runs'), done = [], todo = [], invalid = [];
  for (const run of canonical.runs) {
    const p = join(runsDir, run.file);
    if (!existsSync(p)) todo.push(run);
    else if (readValidRun(p, run)) done.push(run);
    else invalid.push(run);
  }
  return {done, todo, invalid};
}

// Runs every missing run with `workers` processes (longest first). Returns {skipped, completed, failed, invalid, wallSeconds}.
export async function runStudy({outDir, spec = M7_SPEC, workers = 6, log = console.log}) {
  const canonical = prepare(outDir, spec), runsDir = join(outDir, 'runs'); mkdirSync(runsDir, {recursive: true});
  const {done, todo, invalid} = runStatus(outDir, canonical);
  for (const r of invalid) log(`INVALID existing run file (not overwritten, not rerun): ${r.file}`);
  const queue = [...todo].sort((a, b) => estimatedCost(b.opts) - estimatedCost(a.opts) || a.file.localeCompare(b.file));
  const logFile = join(outDir, 'run_log.txt'), t0 = Date.now(), failed = [];
  let completed = 0;
  const note = s => { log(s); appendFileSync(logFile, s + '\n'); };
  note(`[${new Date().toISOString()}] start: ${canonical.runs.length} runs, ${done.length} complete (skipped), ${todo.length} to run, ${invalid.length} invalid; ${workers} workers`);
  const one = run => new Promise(res => {
    const job = Buffer.from(JSON.stringify({id: run.id, file: run.file, opts: run.opts, runsDir, resolution: spec.trajectoryResolutionSeconds})).toString('base64');
    const p = spawn(process.execPath, [WORKER, job], {stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('close', code => {
      if (code === 0) { completed++; note(`[${((Date.now() - t0) / 1000).toFixed(0)} s] ${completed + failed.length}/${todo.length} ${out.trim()}`); }
      else { failed.push({file: run.file, code, error: err.trim().split('\n').slice(-3).join(' | ')}); note(`FAILED ${run.file} (exit ${code}): ${err.trim().split('\n').slice(-1)}`); }
      res();
    });
  });
  const pool = Array.from({length: Math.min(workers, queue.length)}, async () => { while (queue.length) await one(queue.shift()); });
  await Promise.all(pool);
  const wallSeconds = (Date.now() - t0) / 1000;
  note(`[${new Date().toISOString()}] end: completed ${completed}, failed ${failed.length}, skipped ${done.length}, invalid ${invalid.length}, wall ${wallSeconds.toFixed(0)} s`);
  return {total: canonical.runs.length, skipped: done.length, completed, failed, invalid: invalid.map(r => r.file), wallSeconds};
}

// Aggregates a complete study; refuses to overwrite and refuses if any run is missing or invalid.
export function aggregateStudy({outDir, resultsRoot = RESULTS_V3}) {
  const canonical = JSON.parse(readFileSync(join(outDir, 'configs', 'canonical.json'), 'utf8'));
  const aggDir = join(outDir, 'aggregate');
  if (existsSync(join(aggDir, 'aggregate.json')) || existsSync(join(outDir, 'summary.md'))) throw new Error(`Refusing to overwrite the existing aggregate in ${outDir}`);
  const runsById = new Map();
  for (const run of canonical.runs) {
    const r = readValidRun(join(outDir, 'runs', run.file), run);
    if (!r) throw new Error(`Run missing or invalid: ${run.file}; complete the study first`);
    runsById.set(run.id, r);
  }
  const {aggregate, trajectories, timing} = buildAggregate({canonical, runsById, resultsRoot});
  writeNew(join(aggDir, 'aggregate.json'), stableStringify(aggregate, 1) + '\n');
  writeNew(join(aggDir, 'trajectories.json'), stableStringify(trajectories) + '\n');
  writeNew(join(aggDir, 'timing.json'), stableStringify(timing, 1) + '\n');
  writeReport({outDir, aggregate, trajectories, timing});
  return {aggregate, trajectories, timing};
}

// Re-renders summary.md, citations, report_derived.json and figures from the EXISTING aggregate (decision 50).
// Never touches runs/ or aggregate/. With h1bDir, the H1b section is added from that study's aggregate.
export function regenerateReport({outDir, h1bDir = null, h1bDiagDir = null, regenerate = true}) {
  const rd = f => JSON.parse(readFileSync(join(outDir, 'aggregate', f), 'utf8'));
  const h1b = h1bDir ? JSON.parse(readFileSync(join(h1bDir, 'aggregate', 'aggregate.json'), 'utf8')) : null;
  const h1bRel = h1bDir ? relative(outDir, join(h1bDir, 'aggregate', 'aggregate.json')).split('\\').join('/') : null;
  const h1bDiag = h1bDiagDir ? JSON.parse(readFileSync(join(h1bDiagDir, 'aggregate', 'aggregate.json'), 'utf8')) : null;
  const h1bDiagRel = h1bDiagDir ? relative(outDir, join(h1bDiagDir, 'aggregate', 'aggregate.json')).split('\\').join('/') : null;
  return writeReport({outDir, aggregate: rd('aggregate.json'), trajectories: rd('trajectories.json'), timing: rd('timing.json'), h1b, h1bRel, h1bDiag, h1bDiagRel, regenerate});
}

function parseCli(argv) {
  const [cmd, ...rest] = argv, o = {cmd, out: 'study_01', workers: 6, spec: null, regenerate: false, h1b: null};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--out') o.out = rest[++i];
    else if (rest[i] === '--workers') o.workers = Number(rest[++i]);
    else if (rest[i] === '--preset') o.spec = {h1b: M7_H1B_SPEC, m7: M7_SPEC}[rest[++i]];
    else if (rest[i] === '--regenerate') o.regenerate = true;
    else if (rest[i] === '--h1b') o.h1b = rest[++i];
    else if (rest[i] === '--h1b-diag') o.h1bDiag = rest[++i];
    else if (rest[i] === '--spec') o.spec = JSON.parse(readFileSync(rest[++i], 'utf8'));
    else throw new Error(`Unknown flag ${rest[i]}`);
  }
  if (!['run', 'aggregate', 'all', 'report'].includes(cmd)) throw new Error('usage: study.js run|aggregate|all|report [--out dir] [--workers n] [--spec file | --preset m7|h1b] [--regenerate] [--h1b dir]');
  return o;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const o = parseCli(process.argv.slice(2)), outDir = resolve(RESULTS_V3, o.out);
    if (!outDir.startsWith(RESULTS_V3)) throw new Error('Output must be under results/v3/');
    if (o.cmd === 'report') { regenerateReport({outDir, h1bDir: o.h1b ? resolve(RESULTS_V3, o.h1b) : null, h1bDiagDir: o.h1bDiag ? resolve(RESULTS_V3, o.h1bDiag) : null, regenerate: o.regenerate}); console.log(`report written to ${outDir}`); process.exit(0); }
    if (o.cmd !== 'aggregate') {
      const r = await runStudy({outDir, spec: o.spec ?? M7_SPEC, workers: o.workers});
      console.log(JSON.stringify({...r, failed: r.failed.length}, null, 1));
      if (r.failed.length || r.invalid.length) { console.error('Some runs failed or are invalid; not aggregating.'); process.exit(1); }
    }
    if (o.cmd !== 'run') { aggregateStudy({outDir}); console.log(`aggregate, figures and summary written to ${outDir}`); }
  } catch (e) { console.error(e.stack ?? e.message); process.exit(1); }
}
