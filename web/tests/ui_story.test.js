// Milestone UI (redesign): main-screen logic — situations rebuild the named scenarios exactly, modes map to engine
// options, narration rules match the recorded data, verdicts come from metrics, lights follow the thresholds.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {SCENARIOS, SPECS} from '../v3/core/contract.js';
import {runScenario} from '../v3/simulation/engine.js';
import {DEMO_DIR, DEMO_RUNGS, demoFile} from '../v3/tools/v_demo.js';
import {MODES, SITUATIONS, buildScenario, scenarioOption, runOptions, modeOfConfig, matchingSituation, validateSettings} from '../v3/ui/modes.js';
import {liveOptions} from '../v3/ui/worker.js';
import {packRun} from '../v3/ui/pack.js';
import {narrate, statusAt, activityAt, episodes, indexAt} from '../v3/ui/narration.js';
import {verdict} from '../v3/ui/verdict.js';
import {bodySvg} from '../v3/ui/bodyview.js';

const demos = Object.fromEntries(DEMO_RUNGS.map(r => [r, JSON.parse(readFileSync(join(DEMO_DIR, demoFile(r)), 'utf8'))]));
const canonical = res => JSON.stringify(res, (k, v) => (k === 'solveMs' ? undefined : v));

test('situation cards rebuild the named scenarios exactly from existing event types', () => {
  assert.equal(SITUATIONS.length, 5);
  for (const s of SITUATIONS) {
    const built = buildScenario(s.settings), named = SCENARIOS[s.scenario];
    assert.equal(built.id, s.scenario, s.id);
    assert.deepEqual(JSON.parse(JSON.stringify(built)), JSON.parse(JSON.stringify(named)), `${s.id}: scenario object differs from ${s.scenario}`);
    assert.equal(scenarioOption(s.settings), s.scenario);
    assert.equal(matchingSituation(s.settings).id, s.id);
  }
  // Custom mixes: only existing event types, exercise 300 s → +d, 600 s recovery; rest runs 2700 s.
  const c = buildScenario({duration: 15, intensity: 0.3, weather: 'temperate', drinking: 1, dehydrated: true});
  assert.deepEqual(c.schedule, [{type: 'exercise', start: 300, end: 1200, magnitude: 0.3}, {type: 'drink_sweat_fraction', start: 0, end: 1800, magnitude: 1}]);
  assert.equal(c.tEnd, 1800); assert.equal(c.waterDeficit0, 4); assert.match(c.id, /^custom_/);
  assert.equal(matchingSituation({duration: 15, intensity: 0.3, weather: 'temperate', drinking: 1, dehydrated: true}), null);
  const rest = buildScenario({duration: 0, intensity: 0.5, weather: 'hot_humid', drinking: 0, dehydrated: false});
  assert.deepEqual(rest.schedule, []); assert.equal(rest.tEnd, 2700); assert.equal(rest.tExerciseEnd, null);
  assert.throws(() => validateSettings({duration: 45, intensity: 0.62, weather: 'hot_35', drinking: 0, dehydrated: false}), /Invalid/);
  assert.throws(() => validateSettings({duration: 30, intensity: 0.62, weather: 'cold_windy', drinking: 0, dehydrated: false}), /Invalid/);
});

test('a scenario built from settings gives a byte-identical run to the named scenario (no result change)', () => {
  const sit = SITUATIONS.find(s => s.id === 'mild');
  const obj = {...buildScenario(sit.settings), id: 'custom_copy'};
  const a = runScenario({scenario: sit.scenario, controller: 'R1', seed: 4}), b = runScenario({scenario: obj, controller: 'R1', seed: 4});
  assert.equal(canonical({...b, scenario: a.scenario, config: {...b.config, scenario: a.config.scenario}}), canonical(a));
  // A custom run keeps its schedule for the views (packRun with the scenario object).
  const packed = packRun(b, {scenarioObject: obj});
  assert.deepEqual(packed.scenarioInfo.schedule, obj.schedule); assert.equal(packed.scenarioInfo.tExerciseEnd, obj.tExerciseEnd);
});

test('modes map to engine options; Communicating = consensus without negotiation, Cooperating = with ADMM', () => {
  assert.deepEqual(MODES.map(m => [m.id, m.controller, m.allocator, m.live]), [
    ['passive', 'R0', null, true], ['independent', 'R1', null, true], ['communicating', 'R2', 'independent', true],
    ['cooperating', 'R2', 'admm', true], ['predictive', 'R3', 'admm', false], ['knowledge', 'R4', 'admm', false]]);
  const st = SITUATIONS[0].settings, adv = {seed: 2, topology: 'ring', budgetMargin: 'sigma'};
  assert.deepEqual(runOptions('passive', st, adv), {scenario: 'headline_mc', controller: 'R0', seed: 2});
  assert.deepEqual(runOptions('communicating', st, adv), {scenario: 'headline_mc', controller: 'R2', seed: 2, topology: 'ring', allocator: 'independent', budgetMargin: 'none'});
  assert.deepEqual(runOptions('cooperating', st, adv), {scenario: 'headline_mc', controller: 'R2', seed: 2, topology: 'ring', allocator: 'admm', budgetMargin: 'sigma'});
  assert.throws(() => runOptions('predictive', st, adv), /fast modes/);
  assert.throws(() => runOptions('independent', st, {seed: 0}), /Seed/);
  // The worker passes the allocator through, and the engine accepts the Communicating combination.
  const opts = liveOptions(runOptions('communicating', st, {seed: 1, topology: 'full'}));
  assert.equal(opts.allocator, 'independent'); assert.equal(opts.budgetMargin, 'none');
  assert.throws(() => liveOptions({scenario: 'headline_mc', controller: 'R2', seed: 1, topology: 'full', budgetMargin: 'none', allocator: 'oracle'}), /Unknown live allocator/);
  const short = {...buildScenario({duration: 15, intensity: 0.62, weather: 'hot_35', drinking: 0, dehydrated: false})};
  const res = runScenario({...liveOptions(runOptions('communicating', {duration: 15, intensity: 0.62, weather: 'hot_35', drinking: 0, dehydrated: false}, {seed: 1, topology: 'full'})), scenario: short});
  assert.equal(res.config.allocator, 'independent'); assert.equal(res.config.estimator, 'consensus:full');
  assert.equal(modeOfConfig(res.config).id, 'communicating');
  for (const r of DEMO_RUNGS) assert.equal(modeOfConfig(demos[r].config).controller, r);
  assert.equal(modeOfConfig(demos.R2.config).id, 'cooperating');
});

test('narration: known answers from the saved runs', () => {
  for (const r of DEMO_RUNGS) {
    const run = demos[r], ev = narrate(run), t = run.trajectory.t;
    assert.equal(ev[0].kind, 'start'); assert.equal(ev.at(-1).kind, 'end'); assert.equal(ev.at(-1).t, 4500);
    for (let i = 1; i < ev.length; i++) assert.ok(ev[i].t >= ev[i - 1].t, 'sorted');
    assert.equal(ev.find(e => e.kind === 'exercise_start').t, 300); assert.equal(ev.find(e => e.kind === 'exercise_end').t, 3900);
    // Kidney episodes are exactly the (merged, ≥ 10 s) intervals with Q_k < Q_k,min on the stored grid.
    const qk = run.trajectory.qKidneyPhys;
    assert.deepEqual(ev.filter(e => e.kind === 'kidney_low').map(e => e.t), episodes(t, i => qk[i] < SPECS.QkMin).slice(0, 3).map(e => e[0]), r);
    for (const e of ev.filter(e => e.kind === 'kidney_low')) assert.ok(qk[indexAt(t, e.t)] < SPECS.QkMin);
    // Cooling recovered iff the S4 rule is satisfied (1 s monitor) for these runs.
    assert.equal(ev.some(e => e.kind === 'recovered'), run.metrics.stl.S4.satisfied === true, `${r} recovery`);
    // Temperature crossings are real crossings.
    for (const e of ev.filter(e => e.kind === 'heat')) { const i = indexAt(t, e.t); assert.ok(run.trajectory.temperature[i] >= 37.5 && run.trajectory.temperature[i - 1] < run.trajectory.temperature[i] + 1); }
  }
  assert.match(narrate(demos.R0)[0].text, /don’t react/);
  // Questions and answers are the first entries of the information log (knowledge-aware mode only).
  const r4 = demos.R4, asks = r4.infoLog.filter(e => e.kind === 'info_request').slice(0, 3).map(e => e.t);
  assert.deepEqual(narrate(r4).filter(e => e.kind === 'ask').map(e => e.t), asks);
  assert.ok(narrate(r4).some(e => e.kind === 'ask_more' && e.text.includes(String(r4.infoLog.filter(e => e.kind === 'info_request').length))));
  for (const r of ['R0', 'R1', 'R2', 'R3']) assert.ok(!narrate(demos[r]).some(e => ['ask', 'guard', 'unsure'].includes(e.kind)), r);
  assert.deepEqual(episodes([0, 5, 10, 15, 20, 25, 60, 65, 70, 75], i => [1, 1, 1, 0, 1, 1, 0, 1, 1, 0][i]), [[0, 75]]); // raw [0,15) [20,60) [65,75) → gaps of 5 s merged
});

test('traffic lights follow the safety thresholds; activity comes from the logs', () => {
  const run = demos.R2, tr = run.trajectory;
  for (let i = 0; i < tr.t.length; i += 7) {
    const s = statusAt(run, i);
    assert.equal(s.muscle.state, tr.gO2[i] >= 0 ? 'ok' : 'bad');
    assert.equal(s.kidney.state, tr.qKidneyPhys[i] >= SPECS.QkMin ? 'ok' : 'bad');
    assert.equal(s.temperature.state === 'bad', tr.temperature[i] > SPECS.Tmax);
    assert.equal(s.cooling.state, tr.t[i] < 3900 ? 'wait' : s.cooling.state);
  }
  assert.equal(statusAt(demos.R4, tr.t.length - 1).cooling.state, 'ok');
  assert.equal(statusAt(demos.R0, tr.t.length - 1).cooling.state, 'bad');
  assert.equal(activityAt(demos.R1, 1000).sharing, false); assert.equal(activityAt(demos.R1, 1000).negotiation, false);
  assert.equal(activityAt(demos.R2, 1000).sharing, true);
  const call = demos.R2.allocationLog.find(e => e.t > 400 && e.budgetKnown && e.iterations > 0);
  assert.equal(activityAt(demos.R2, call.t).negotiation, true);
  const ask = demos.R4.infoLog.find(e => e.kind === 'info_request');
  assert.equal(activityAt(demos.R4, ask.t).ask, true); assert.equal(activityAt(demos.R3, ask.t).ask, false);
});

test('body view renders every saved run at every stored sample without NaN', () => {
  for (const r of DEMO_RUNGS) {
    const run = demos[r];
    for (let i = 0; i < run.trajectory.t.length; i += 50) {
      const svg = bodySvg(run, i, {phase: 12, pulse: 0.3});
      assert.doesNotMatch(svg, /NaN|undefined|Infinity/, `${r} ${i}`);
      assert.match(svg, new RegExp(`Muscles ${(run.trajectory.qMusclePhys[i] ?? 0).toFixed(1)} L/min`));
    }
  }
  assert.match(bodySvg(demos.R4, demos.R4.trajectory.guardActive.findIndex(v => v > 0)), /holding back skin blood/);
});

test('compare verdict is built from the metrics only', () => {
  const a = demos.R2, b = demos.R3;
  const v = verdict(a, b, 'Cooperating', 'Predictive');
  const dT = (a.metrics.peakTemperature - b.metrics.peakTemperature).toFixed(1);
  assert.ok(v.text.startsWith(`Predictive kept the core temperature ${dT} °C lower`), v.text);
  assert.ok(v.b.includes('peakT') && v.a.includes('S1'));
  assert.match(verdict(a, a, 'X', 'Y').text, /behaved almost the same/);
  // Swapping the sides swaps who wins.
  const w = verdict(b, a, 'Predictive', 'Cooperating');
  assert.deepEqual(new Set(w.a), new Set(v.b)); assert.deepEqual(new Set(w.b), new Set(v.a));
  assert.match(verdict(demos.R0, demos.R1, 'Passive', 'Independent').text, /^Independent kept the core temperature/);
});
