import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {summarize} from '../v3/ui/explain.js';
import {runScenario} from '../v3/simulation/engine.js';
import {packRun} from '../v3/ui/pack.js';

test('saved and worker-format live runs produce bounded summaries with original measurements', async () => {
  const saved = JSON.parse(await readFile(new URL('../v3/demo/headline_mc_R2_seed1_full.json', import.meta.url)));
  const live = packRun(runScenario({controller: 'R1', scenario: 'exercise_only', seed: 2}));
  for (const run of [saved, live]) {
    const summary = summarize(run);
    assert.equal(summary.scenario, run.scenario);
    assert.equal(summary.metrics.minGO2, run.metrics.minGO2);
    assert.equal(summary.satisfied.S1, run.metrics.stl.S1.satisfied);
    assert.equal(summary.seconds.S2, run.metrics.violationSeconds.S2);
    assert.ok(JSON.stringify(summary).length < 4096);
    assert.equal(summary.trajectory, undefined);
  }
});

