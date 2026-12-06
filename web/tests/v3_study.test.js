// M7 study tooling: parameter-override hook, matrix canonicalization, t quantiles, determinism, resume, and the
// summary's citations. Uses tiny configurations (heat_only, R0/R1, < 1 s per run). The H5 config uses R1 because
// Q_skin_sat only scales sweat evaporation and R0 never sweats.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {PARAMS, PARAM_DEFAULTS, PARAM_OVERRIDES, validateParamOverrides} from '../v3/core/contract.js';
import {M7_SPEC, expandSpec, canonicalOpts, runId, perturbedValue} from '../v3/experiments/study_matrix.js';
import {tQuantile, describe} from '../v3/experiments/study_stats.js';
import {ranking} from '../v3/experiments/study_aggregate.js';
import {runStudy, aggregateStudy, prepare} from '../v3/experiments/study.js';
import {fmtNum, getPath} from '../v3/experiments/study_report.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const BASE = {noise: true, defaultTopology: 'full', defaultMargin: 'sigma', trajectoryResolutionSeconds: 5};
const TINY = {study: 'tiny', ...BASE, H3: {cells: [{scenario: 'heat_only', seeds: {R0: 1, R1: 1}}]}, validation: {p: 'p_check', p2: 'p2_check'}};
const TINY_H5 = {study: 'tiny_h5', ...BASE, H5: {scenario: 'heat_only', params: ['QskinSat'], factors: [0.75], seeds: {R1: 1}, metrics: ['peakTemperature', 'viol_S1', 'viol_S3']}};
const tmp = name => mkdtempSync(join(tmpdir(), `homeosim-m7-${name}-`));
const quiet = () => {};

test('override hook: without overrides PARAMS equal the contract defaults', () => {
  assert.deepEqual(PARAM_OVERRIDES, {});
  assert.deepEqual(PARAMS, PARAM_DEFAULTS);
  // Contract §2.10 design values of the H5 parameters.
  assert.equal(PARAMS.aSV, 0.2); assert.equal(PARAMS.kC, 18); assert.equal(PARAMS.QskinSat, 1.5); assert.equal(PARAMS.Emax, 0.75); assert.equal(PARAMS.kT, 8);
});

test('override hook: applied process-wide before import; invalid overrides rejected', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    `globalThis.__HOMEOSIM_PARAM_OVERRIDES__ = {kC: 13.5}; const m = await import(${JSON.stringify(new URL('../v3/core/contract.js', import.meta.url).href)});
     console.log(JSON.stringify([m.PARAMS.kC, m.PARAM_DEFAULTS.kC, m.PARAM_OVERRIDES, m.PARAMS.kT]));`], {encoding: 'utf8'});
  assert.deepEqual(JSON.parse(out), [13.5, 18, {kC: 13.5}, 8]);
  assert.throws(() => validateParamOverrides({notAParam: 1}), /Invalid param override/);
  assert.throws(() => validateParamOverrides({qMin: 1}), /Invalid param override/); // non-numeric (object) parameter
  assert.throws(() => validateParamOverrides({kC: -1}), /Invalid param override/);
});

test('matrix: 510 unique runs; overrides are part of the run id; shared runs are identical configurations', () => {
  const {runs, cells} = expandSpec(M7_SPEC);
  assert.equal(runs.length, 510);
  assert.equal(new Set(runs.map(r => r.id)).size, runs.length);
  const base = canonicalOpts({scenario: 'headline_mc', variant: 'R1', seed: 1});
  const pert = canonicalOpts({scenario: 'headline_mc', variant: 'R1', seed: 1, paramOverrides: {kC: perturbedValue('kC', 0.75)}});
  assert.notEqual(runId(base), runId(pert));
  assert.equal(perturbedValue('aSV', 0.75), 0.15);
  // Every perturbed run differs from every baseline run; H5 baselines are the H3 runs.
  for (const r of runs) if (Object.keys(r.opts.paramOverrides).length) assert.ok(r.cells.every(c => c.startsWith('H5|') && !c.startsWith('H5|baseline')));
  assert.deepEqual(cells['H5|baseline|R1'].ids, cells['H3|headline_mc|R1'].ids);
  assert.deepEqual(cells['H4|R4'].ids, cells['H3|headline_mc|R4'].ids);
  assert.deepEqual(cells['H2|admm|sigma'].ids, cells['H3|headline_mc|R2'].ids);
  assert.deepEqual(cells['H1|full'].ids, cells['H3|headline_mc|R2'].ids);
  // Engine switches are explicit.
  assert.deepEqual(canonicalOpts({scenario: 'heat_only', variant: 'R4-guard', seed: 2}),
    {scenario: 'heat_only', controller: 'R4', seed: 2, noise: true, allocator: 'admm', topology: 'full', budgetMargin: 'sigma', guard: true, infoAction: false, paramOverrides: {}});
  assert.equal(canonicalOpts({scenario: 'heat_only', variant: 'R2', seed: 1, allocator: 'centralized_oracle'}).budgetMargin, 'none');
});

test('t quantiles match tables; describe gives the t-interval', () => {
  close(tQuantile(0.975, 1), 12.7062, 1e-3); close(tQuantile(0.975, 4), 2.7764, 1e-4); close(tQuantile(0.975, 9), 2.2622, 1e-4); close(tQuantile(0.975, 30), 2.0423, 1e-4);
  const d = describe([1, 2, 3, 4, null]);
  assert.equal(d.n, 4); assert.equal(d.nMissing, 1); assert.equal(d.mean, 2.5); close(d.std, Math.sqrt(5 / 3), 1e-12);
  close(d.halfWidth95, tQuantile(0.975, 3) * Math.sqrt(5 / 3) / 2, 1e-12);
  assert.equal(describe([7]).ci95, null);
});

test('ranking: ascending by mean, ties only for equal means', () => {
  assert.equal(ranking({R1: 3, R2: 1, R3: 2}), 'R2 < R3 < R1');
  assert.equal(ranking({R1: 0, R2: 0, R3: 5}), 'R1 = R2 < R3');
});

test('study: two runs into two dirs give byte-identical aggregates; resume skips; never overwrites', async () => {
  const a = tmp('a'), b = tmp('b');
  const ra = await runStudy({outDir: a, spec: TINY, workers: 2, log: quiet}), rb = await runStudy({outDir: b, spec: TINY, workers: 2, log: quiet});
  assert.equal(ra.completed, 2); assert.equal(rb.completed, 2); assert.equal(ra.failed.length, 0);
  aggregateStudy({outDir: a}); aggregateStudy({outDir: b});
  for (const f of ['aggregate/aggregate.json', 'aggregate/trajectories.json', 'summary.md', 'summary_citations.json', 'configs/canonical.json'])
    assert.ok(readFileSync(join(a, f)).equals(readFileSync(join(b, f))), `${f} differs`);
  // Resume: nothing re-run, run files untouched.
  const before = readdirSync(join(a, 'runs')).filter(f => f.endsWith('.json')).map(f => [f, statSync(join(a, 'runs', f)).mtimeMs, readFileSync(join(a, 'runs', f), 'utf8')]);
  const again = await runStudy({outDir: a, spec: TINY, workers: 2, log: quiet});
  assert.equal(again.skipped, 2); assert.equal(again.completed, 0);
  for (const [f, m, text] of before) { assert.equal(statSync(join(a, 'runs', f)).mtimeMs, m); assert.equal(readFileSync(join(a, 'runs', f), 'utf8'), text); }
  // The aggregate step refuses to overwrite; a different spec cannot reuse the directory.
  assert.throws(() => aggregateStudy({outDir: a}), /Refusing to overwrite/);
  await assert.rejects(runStudy({outDir: a, spec: {...TINY, study: 'other'}, workers: 1, log: quiet}), /differs from this spec/);
});

test('study: an invalid existing run file is reported, not overwritten and not rerun', async () => {
  const d = tmp('inv'), canonical = prepare(d, TINY), bad = join(d, 'runs', canonical.runs[0].file);
  mkdirSync(join(d, 'runs'), {recursive: true}); writeFileSync(bad, '{"truncated": ');
  const r = await runStudy({outDir: d, spec: TINY, workers: 2, log: quiet});
  assert.deepEqual(r.invalid, [canonical.runs[0].file]); assert.equal(r.completed, 1);
  assert.equal(readFileSync(bad, 'utf8'), '{"truncated": ');
  assert.throws(() => aggregateStudy({outDir: d}), /missing or invalid/);
});

test('study: perturbed run records its overrides and differs from the baseline', async () => {
  const d = tmp('h5');
  await runStudy({outDir: d, spec: TINY_H5, workers: 2, log: quiet});
  const canonical = JSON.parse(readFileSync(join(d, 'configs', 'canonical.json'), 'utf8'));
  const runs = canonical.runs.map(r => JSON.parse(readFileSync(join(d, 'runs', r.file), 'utf8')));
  const p = runs.find(r => r.config.paramOverrides.QskinSat), b = runs.find(r => !Object.keys(r.config.paramOverrides).length);
  assert.deepEqual(p.config.paramOverrides, {QskinSat: 1.125}); assert.deepEqual(p.studyOpts.paramOverrides, {QskinSat: 1.125});
  assert.notEqual(p.metrics.peakTemperature, b.metrics.peakTemperature);
  const {aggregate} = aggregateStudy({outDir: d});
  assert.equal(aggregate.blocks.H5.rows.length, 1);
});

test('summary: every cited number equals the aggregate value; every number in a table row is cited', async () => {
  const d = tmp('cite');
  await runStudy({outDir: d, spec: TINY, workers: 2, log: quiet});
  aggregateStudy({outDir: d});
  const md = readFileSync(join(d, 'summary.md'), 'utf8'), {sources, cites} = JSON.parse(readFileSync(join(d, 'summary_citations.json'), 'utf8'));
  const src = Object.fromEntries(Object.entries(sources).map(([k, f]) => [k, JSON.parse(readFileSync(join(d, f), 'utf8'))]));
  assert.deepEqual(Object.keys(sources).sort(), ['aggregate', 'derived', 'timing']);
  assert.ok(cites.length > 50);
  for (const c of cites) {
    assert.equal(md.slice(c.offset, c.offset + c.text.length), c.text, `offset ${c.offset}`);
    const v = getPath(src[c.source], c.path);
    assert.equal(fmtNum(v, c.decimals), c.text, c.path.join('.'));
    if (c.text !== '–') assert.equal(typeof v, 'number');
  }
  // Table body rows (not header/separator): every numeric token lies inside a citation.
  const covered = new Set(cites.flatMap(c => Array.from({length: c.text.length}, (_, i) => c.offset + i)));
  let offset = 0, checked = 0;
  const lines = md.split('\n');
  lines.forEach((line, i) => {
    const isBody = line.startsWith('|') && !/^\|[-|]+\|$/.test(line) && !lines[i + 1]?.startsWith('|---');
    if (isBody) for (const m of line.matchAll(/(?<![A-Za-z_\d.])-?\d+(?:\.\d+)?/g)) { assert.ok(covered.has(offset + m.index), `uncited number "${m[0]}" in: ${line}`); checked++; }
    offset += line.length + 1;
  });
  assert.ok(checked > 30);
});
