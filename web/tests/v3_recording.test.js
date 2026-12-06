// Milestone V: opt-in recording for the web views (ADMM price, MPC plans, per-agent knowledge).
import test from 'node:test';
import assert from 'node:assert/strict';
import {runScenario, normalizeRecord, RECORD_KEYS} from '../v3/simulation/engine.js';
import {PARAMS as P, SPECS, ACTION_SPEC, clamp} from '../v3/core/contract.js';
import {compactPlanGroups, expandPlanGroup, packRun, roundDeep} from '../v3/ui/pack.js';

const SHORT = {id: 'short_headline', bloodVolume0: 4.6, environment: 'hot_35', schedule: [{type: 'exercise', start: 30, end: 150, magnitude: 0.7}], tEnd: 200, tExerciseEnd: 150, tExerciseStart: 30};
// Everything except the opt-in `recording` block and the wall-clock MPC solve times (non-deterministic by design).
const canonical = res => { const {recording, ...rest} = res; return JSON.stringify(rest, (k, v) => (k === 'solveMs' ? undefined : v)); };

const cache = new Map();
const run = (opts) => { const k = JSON.stringify(opts); if (!cache.has(k)) cache.set(k, runScenario(opts)); return cache.get(k); };

test('recording on vs off: results are byte-identical apart from the opt-in block (R0–R4)', () => {
  for (const controller of ['R0', 'R1', 'R2', 'R3', 'R4']) {
    const opts = {scenario: SHORT, controller, seed: 3, ...(controller === 'R0' || controller === 'R1' ? {} : {topology: 'ring'})};
    const off = run(opts), on = run({...opts, record: true});
    assert.equal(off.recording, undefined, `${controller}: no recording block by default`);
    assert.ok(on.recording, `${controller}: recording block present when requested`);
    assert.equal('record' in off.config || 'record' in on.config, false, 'record is not part of config');
    assert.equal(canonical(on), canonical(off), `${controller}: recording changed the result`);
  }
  // Partial recording options are also neutral.
  const base = run({scenario: SHORT, controller: 'R4', seed: 3, topology: 'ring'});
  assert.equal(canonical(run({scenario: SHORT, controller: 'R4', seed: 3, topology: 'ring', record: {mpcPlans: true}})), canonical(base));
});

test('record option parsing', () => {
  assert.equal(normalizeRecord(undefined), null); assert.equal(normalizeRecord(false), null); assert.equal(normalizeRecord({}), null);
  assert.deepEqual(normalizeRecord(true), Object.fromEntries(RECORD_KEYS.map(k => [k, true])));
  assert.deepEqual(normalizeRecord({knowledge: true}), {admmPrice: false, mpcPlans: false, knowledge: true});
  assert.throws(() => normalizeRecord({bogus: true}), /Unknown record option/);
  assert.throws(() => normalizeRecord('yes'), /boolean or an object/);
});

test('recorded ADMM price: stationarity 2w(r − Q) = λ on binding calls, λ = 0 when the budget is slack', () => {
  // Old dehydrated headline: the budget binds on many calls (headline_mc binds on few).
  const res = run({scenario: 'exercise_heat_dehydration', controller: 'R2', seed: 1, topology: 'full', record: {admmPrice: true}});
  const tr = res.trajectory, rec = res.recording.admm;
  assert.equal(rec.length, res.allocationLog.length); assert.deepEqual(rec.map(e => e.t), res.allocationLog.map(e => e.t));
  let checked = 0, worst = 0;
  for (const [j, e] of res.allocationLog.entries()) {
    if (!e.budgetKnown || !e.converged || e.repaired > 0) continue;
    const lam = rec[j].lambda; assert.ok(Number.isFinite(lam) && lam >= -1e-9, `λ at ${e.t}`);
    if (e.budgetUsed - e.sumQcmd > 1e-3) { assert.ok(lam < 1e-6, `complementary slackness at ${e.t}: λ = ${lam}`); continue; } // budget slack
    const i = tr.t.indexOf(e.t);
    for (const f of ['m', 's', 'k']) {
      const r = clamp(tr[`r_${f}`][i], P.qMin[f], P.qMax[f]), Q = tr[`Qcmd_${f}`][i], w = tr[`w_${f}`][i];
      if (Q <= P.qMin[f] + 1e-6 || Q >= P.qMax[f] - 1e-6) continue; // bound active: stationarity has a bound multiplier
      worst = Math.max(worst, Math.abs(2 * w * (r - Q) - lam)); checked++;
    }
  }
  assert.ok(checked > 100, `enough binding interior checks (${checked})`);
  // ADMM stops at primal/dual residual 1e-4 L/min (measured worst 1.4e-5).
  assert.ok(worst < 1e-4, `max |2w(r − Q) − λ| = ${worst}`);
});

test('recorded MPC plans: margins match bounds, first decision equals the applied action', () => {
  const res = run({scenario: SHORT, controller: 'R4', seed: 3, topology: 'ring', record: true});
  const plans = res.recording.mpcPlans, tr = res.trajectory;
  assert.equal(plans.length, res.mpcLog.length);
  const actionOf = {cardiovascular: 'cardiac', nervous: 'sweat', renal: 'retention'}, groupOf = {cardiovascular: 'S1', nervous: 'S2', renal: 'S3'};
  for (const d of plans) {
    const g = d.groups[groupOf[d.agent]]; assert.ok(g, `${d.agent} has its spec rows`);
    assert.deepEqual(g.k, Array.from({length: 12}, (_, i) => i + 1));
    for (let i = 0; i < g.k.length; i++) {
      const expect = d.agent === 'nervous' ? g.bound[i] - g.value[i] : g.value[i] - g.bound[i];
      assert.ok(Math.abs(g.margin[i] - expect) < 1e-9, 'margin = value − bound (or bound − value for S2)');
      assert.ok(g.slack[i] >= -1e-12);
    }
    if (d.agent === 'nervous') assert.ok(g.bound.every(b => b === SPECS.Tmax));
    if (d.agent === 'renal') assert.ok(g.bound.every(b => b === SPECS.QkMin));
    if (d.agent === 'cardiovascular') assert.ok(g.bound.every(b => b === 0));
    const i = tr.t.indexOf(d.t), a = actionOf[d.agent];
    assert.ok(Math.abs(tr[`a_${a}`][i] - clamp(d.u0[0], ACTION_SPEC[a][0], ACTION_SPEC[a][1])) < 1e-12, `${d.agent} u0 applied at ${d.t}`);
  }
  // Compaction used for saved files round-trips exactly for the view groups.
  for (const d of plans.slice(0, 30)) {
    const c = compactPlanGroups(d.groups);
    for (const [name, g] of Object.entries(c)) {
      const e = expandPlanGroup(name, g), o = d.groups[name];
      assert.deepEqual(e.k, o.k); assert.deepEqual(e.value, o.value); assert.deepEqual(e.slack, o.slack); assert.deepEqual(e.bound, o.bound);
      e.margin.forEach((m, i) => assert.ok(Math.abs(m - o.margin[i]) < 1e-9));
    }
    assert.equal(c.S1target, undefined);
  }
});

test('recorded knowledge matches the engine nervous column and the interval rule (lo ≥ 0 knows, hi < 0 knows-not)', () => {
  const res = run({scenario: SHORT, controller: 'R4', seed: 3, topology: 'ring', record: true});
  const k = res.recording.trajectory, tr = res.trajectory;
  assert.deepEqual(k.t, tr.t);
  for (let i = 0; i < tr.t.length; i++) {
    assert.equal(k.ep_nerv[i], tr.ep_nerv[i]);
    assert.ok(Object.is(k.ep_nerv_lo[i], tr.ep_nerv_lo[i]) && Object.is(k.ep_nerv_hi[i], tr.ep_nerv_hi[i]));
    for (const s of ['resp', 'cv', 'met', 'ren', 'nerv']) {
      const lo = k[`ep_${s}_lo`][i], hi = k[`ep_${s}_hi`][i], st = k[`ep_${s}`][i];
      if (Number.isNaN(lo)) { assert.equal(st, 0); continue; }
      assert.ok(lo <= hi); assert.equal(st, lo >= 0 ? 1 : hi < 0 ? -1 : 0);
    }
  }
  // Per-agent knows / knows-not / unknown counts agree with the monitor metrics.
  for (const [id, s] of Object.entries({respiratory: 'resp', cardiovascular: 'cv', metabolic: 'met', renal: 'ren', nervous: 'nerv'})) {
    const m = res.metrics.epistemic.agents[id], col = k[`ep_${s}`];
    assert.equal(col.filter(v => v === 1).length, m.knows); assert.equal(col.filter(v => v === -1).length, m.knowsNot); assert.equal(col.filter(v => v === 0).length, m.unknown);
  }
});

test('packRun keeps logs aligned and rounding only touches finite numbers', () => {
  assert.deepEqual(roundDeep({a: 1.23456789, b: [NaN, Infinity, 0, -2.5e-12], c: 'x', d: null}, 3), {a: 1.23, b: [NaN, Infinity, 0, -2.5e-12], c: 'x', d: null});
  const res = run({scenario: SHORT, controller: 'R2', seed: 3, topology: 'ring', record: {admmPrice: true, knowledge: true}});
  const p = packRun(res, {resolution: 5});
  assert.equal(p.allocationLog.length, res.allocationLog.length);
  assert.deepEqual(p.allocationLog.map(e => e.lambda), res.recording.admm.map(e => e.lambda));
  assert.deepEqual(p.trajectory.t, res.trajectory.t.filter((t, i) => t % 5 === 0 || i === res.trajectory.t.length - 1));
  assert.deepEqual(p.knowledge.t, p.trajectory.t);
  assert.equal(p.mpcPlans, null);
  assert.equal(packRun(run({scenario: SHORT, controller: 'R0', seed: 3}), {}).knowledge, null);
});
