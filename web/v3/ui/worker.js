// Live runs of the fast controllers (R0–R2) in a Web Worker. Message {opts} → {run} | {error}. R3/R4 take minutes per
// run and are played back from saved runs; they are rejected here. `scenario` may be a named id or a scenario object
// built from existing event types (modes.js).
import {runScenario} from '../simulation/engine.js';
import {packRun} from './pack.js';

export const LIVE_RUNGS = Object.freeze(['R0', 'R1', 'R2']);

export function liveOptions({scenario, controller, seed, topology, budgetMargin, allocator}) {
  if (!LIVE_RUNGS.includes(controller)) throw new Error(`Live mode runs R0–R2 only (got ${controller}); R3/R4 are replayed from saved runs.`);
  if (!Number.isInteger(seed) || seed < 1) throw new Error('Seed must be a positive integer.');
  // Topology, allocator and budget margin only matter where consensus / B̂ allocation run (R2).
  const opts = {scenario, controller, seed, record: {admmPrice: true, knowledge: true}};
  if (controller === 'R2') {
    opts.topology = topology;
    if (allocator !== undefined) { if (!['admm', 'independent'].includes(allocator)) throw new Error(`Unknown live allocator ${allocator}`); opts.allocator = allocator; }
    opts.budgetMargin = budgetMargin;
  }
  return opts;
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = ({data}) => {
    try {
      const t0 = Date.now();
      const res = runScenario(liveOptions(data.opts));
      const scenarioObject = typeof data.opts.scenario === 'object' ? data.opts.scenario : null;
      self.postMessage({run: packRun(res, {resolution: 1, scenarioObject}), wallClockMs: Date.now() - t0, tag: data.tag ?? null});
    } catch (e) { self.postMessage({error: e.message, tag: data.tag ?? null}); }
  };
}
