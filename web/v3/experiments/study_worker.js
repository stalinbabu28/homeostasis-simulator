#!/usr/bin/env node
// One study run in its own process (M7). argv[2] = base64 JSON {id, file, opts, runsDir, resolution}.
// Parameter overrides are installed BEFORE the model modules are imported (contract §2.10 override hook), so the
// whole process — plant and agent models — uses the perturbed values. The run file is written to a temp file and
// renamed into place; an existing run file is never overwritten.
import {existsSync, mkdirSync, writeFileSync, renameSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';

const job = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
const {paramOverrides, ...engineOpts} = job.opts;
globalThis.__HOMEOSIM_PARAM_OVERRIDES__ = paramOverrides;
const {PARAM_OVERRIDES, VERSION} = await import('../core/contract.js');
const {runScenario} = await import('../simulation/engine.js');
const {downsample} = await import('../tools/run.js');
const {stableStringify} = await import('./study_matrix.js');

if (stableStringify(PARAM_OVERRIDES) !== stableStringify(paramOverrides)) throw new Error('parameter overrides were not applied');
const final = join(job.runsDir, job.file);
if (existsSync(final)) { console.log(`exists ${job.file}`); process.exit(0); }

const t0 = Date.now();
const res = runScenario(engineOpts);
const wallClockMs = Date.now() - t0;
const ds = downsample(res, job.resolution);
// Saved: configuration (engine config + the applied overrides), metrics, 5 s trajectories. Per-call logs are omitted
// (their summaries are in metrics).
const out = {studyRunId: job.id, studyOpts: job.opts, version: VERSION, scenario: res.scenario,
  config: {...res.config, paramOverrides: {...PARAM_OVERRIDES}}, metrics: res.metrics, events: res.events, accounting: res.accounting,
  trajectoryResolutionSeconds: ds.trajectoryResolutionSeconds, metricsComputedAtResolutionSeconds: ds.metricsComputedAtResolutionSeconds,
  trajectory: ds.trajectory, wallClockMs, complete: true};
const tmpDir = join(job.runsDir, '.tmp'); mkdirSync(tmpDir, {recursive: true});
const tmp = join(tmpDir, `${job.id}.${process.pid}.json`);
writeFileSync(tmp, JSON.stringify(out));
if (existsSync(final)) { unlinkSync(tmp); console.log(`exists ${job.file}`); process.exit(0); }
renameSync(tmp, final);
console.log(`done ${job.file} ${(wallClockMs / 1000).toFixed(1)}s`);
