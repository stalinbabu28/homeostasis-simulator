#!/usr/bin/env node
// Milestone V: committed demo set for the v3 web views (replay mode) and copies of the study_01 report files.
//   node web/v3/tools/v_demo.js run R0 [R1 …]   one run per rung: headline_mc, seed 1, topology full, default margin,
//                                               all opt-in recording on, 5 s trajectories, 5 significant digits
//   node web/v3/tools/v_demo.js index           web/v3/demo/index.json manifest (after all five runs exist)
//   node web/v3/tools/v_demo.js copy            results/v3/study_01/{summary.md, figures/*.svg} → web/v3/demo/study_01/
//   node web/v3/tools/v_demo.js all             run R0…R4, index, copy
// Every output file is new: the script refuses to overwrite an existing file. results/ is only read.
import {existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync, constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {runScenario} from '../simulation/engine.js';
import {packRun} from '../ui/pack.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const DEMO_DIR = resolve(HERE, '../demo');
export const STUDY_SRC = resolve(HERE, '../../../results/v3/study_01');
export const STUDY_COPY = join(DEMO_DIR, 'study_01');
export const DEMO_RUNGS = Object.freeze(['R0', 'R1', 'R2', 'R3', 'R4']);
export const DEMO_SPEC = Object.freeze({scenario: 'headline_mc', seed: 1, topology: 'full', resolution: 5, sig: 5});
export const demoFile = rung => `headline_mc_${rung}_seed1_full.json`;

function writeNew(file, data) {
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${file}`);
  writeFileSync(file, data, {flag: 'wx'});
}

export function runDemo(rung) {
  const file = join(DEMO_DIR, demoFile(rung));
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${file}`);
  mkdirSync(DEMO_DIR, {recursive: true});
  const t0 = Date.now();
  const res = runScenario({scenario: DEMO_SPEC.scenario, controller: rung, seed: DEMO_SPEC.seed, topology: DEMO_SPEC.topology, record: true});
  const packed = {demo: true, generatedBy: 'web/v3/tools/v_demo.js', ...packRun(res, {resolution: DEMO_SPEC.resolution, sig: DEMO_SPEC.sig})};
  writeNew(file, JSON.stringify(packed));
  console.log(`done ${demoFile(rung)} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

export function writeIndex() {
  const runs = DEMO_RUNGS.map(rung => {
    const file = demoFile(rung), text = readFileSync(join(DEMO_DIR, file), 'utf8'), d = JSON.parse(text);
    return {rung, file, scenario: d.scenario, controller: d.config.controller, seed: d.config.seed, topology: d.config.topology ?? null,
      allocator: d.config.allocator, budgetMargin: d.config.budgetMargin, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')};
  });
  writeNew(join(DEMO_DIR, 'index.json'), JSON.stringify({format: 'homeosim-v3-demo-index-1', spec: DEMO_SPEC, runs,
    study: {source: 'results/v3/study_01', files: studyFiles()}}, null, 1));
  console.log('done index.json');
}

export const studyFiles = () => ['summary.md', ...readdirSync(join(STUDY_SRC, 'figures')).filter(f => f.endsWith('.svg')).sort().map(f => `figures/${f}`)];

export function copyStudy() {
  mkdirSync(join(STUDY_COPY, 'figures'), {recursive: true});
  for (const f of studyFiles()) {
    const dst = join(STUDY_COPY, f);
    if (existsSync(dst)) throw new Error(`Refusing to overwrite ${dst}`);
    copyFileSync(join(STUDY_SRC, f), dst, constants.COPYFILE_EXCL);
  }
  console.log(`copied ${studyFiles().length} study_01 files`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === 'run') for (const r of args) { if (!DEMO_RUNGS.includes(r)) throw new Error(`Unknown rung ${r}`); runDemo(r); }
    else if (cmd === 'index') writeIndex();
    else if (cmd === 'copy') copyStudy();
    else if (cmd === 'all') { DEMO_RUNGS.forEach(runDemo); writeIndex(); copyStudy(); }
    else throw new Error('usage: v_demo.js run R0 [R1 …] | index | copy | all');
  } catch (e) { console.error(e.message); process.exit(1); }
}
