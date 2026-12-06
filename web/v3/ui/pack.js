// Milestone V: one "view run" shape for the web views, built from an engine result (live worker or saved demo file).
// Pure and dependency-free (runs in Node and in a browser Worker). No numbers are computed here except the merge of
// opt-in recording into the per-call logs and the optional rounding/subsampling for saved demo files.
import {SCENARIOS} from '../core/contract.js';

export const VIEW_FORMAT = 'homeosim-v3-view-1';

const roundSig = (v, sig) => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? Number(v.toPrecision(sig)) : v);
// Recursively round every finite number to `sig` significant digits (NaN/±Infinity become null in JSON).
export function roundDeep(x, sig) {
  if (sig === null || sig === undefined) return x;
  if (typeof x === 'number') return roundSig(x, sig);
  if (Array.isArray(x)) return x.map(v => roundDeep(v, sig));
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, roundDeep(v, sig)]));
  return x;
}

function subsample(traj, resolution) {
  if (!traj || !traj.t) return traj ?? null;
  if (resolution <= 1) return traj;
  const n = traj.t.length, keep = traj.t.map((t, i) => t % resolution === 0 || i === n - 1);
  return Object.fromEntries(Object.entries(traj).map(([k, v]) => [k, v.filter((_, i) => keep[i])]));
}

// MPC plan rows for the planning view, compacted for saved files: only the STL / budget rows (S1, S2, S3, S5; the
// S1target rows are dropped), k as a start index (rows are consecutive in k), the bound as a scalar when it is constant
// over the horizon, and no margin (margin = value − bound for '>=' rows, bound − value for S2 '<=' rows).
export const PLAN_VIEW_GROUPS = Object.freeze(['S1', 'S2', 'S3', 'S5']);
export function compactPlanGroups(groups) {
  const out = {};
  for (const name of PLAN_VIEW_GROUPS) {
    const g = groups[name]; if (!g) continue;
    const consecutive = g.k.every((k, i) => k === g.k[0] + i), constBound = g.bound.every(v => v === g.bound[0]);
    out[name] = {k0: consecutive ? g.k[0] : null, ...(consecutive ? {} : {k: g.k}), value: g.value, slack: g.slack, bound: constBound ? g.bound[0] : g.bound};
  }
  return out;
}
// Inverse view of compactPlanGroups for one group: arrays k, value, bound, margin, slack.
export function expandPlanGroup(name, g) {
  if (!g) return null;
  const n = g.value.length, k = g.k ?? Array.from({length: n}, (_, i) => g.k0 + i);
  const bound = Array.isArray(g.bound) ? g.bound : Array(n).fill(g.bound);
  const margin = g.value.map((v, i) => (v === null || bound[i] === null ? null : name === 'S2' ? bound[i] - v : v - bound[i]));
  return {k, value: g.value, bound, margin, slack: g.slack};
}

// resolution: trajectory sampling in s (logs are kept per call / per decision); sig: significant digits or null.
// scenarioObject: the custom scenario a run was made with (named scenarios are looked up by id).
export function packRun(res, {resolution = 1, sig = null, scenarioObject = null} = {}) {
  const sc = scenarioObject && scenarioObject.id === res.scenario ? scenarioObject : SCENARIOS[res.scenario];
  const lambda = new Map((res.recording?.admm ?? []).map(e => [e.t, e.lambda]));
  const allocationLog = res.allocationLog.map(e => ({t: e.t, budgetKnown: e.budgetKnown, feasible: e.feasible, budgetTrue: e.budgetTrue, budgetUsed: e.budgetUsed,
    budgetHat: e.budgetHat, sigmaB: e.sigmaB, sumQcmd: e.sumQcmd, iterations: e.iterations, messages: e.messages,
    primal: e.primal ?? null, dual: e.dual ?? null, converged: e.converged ?? null, lambda: lambda.has(e.t) ? lambda.get(e.t) : null}));
  const mpcLog = res.mpcLog ? res.mpcLog.map(e => ({t: e.t, agent: e.agent, status: e.status, iterations: e.iterations, r: e.r, w: e.w,
    ...(e.guard ? {guard: e.guard} : {})})) : null;
  const {estimator, ...config} = res.config;
  const out = {
    format: VIEW_FORMAT, version: res.version, scenario: res.scenario,
    scenarioInfo: sc ? {tEnd: sc.tEnd, tExerciseStart: sc.tExerciseStart, tExerciseEnd: sc.tExerciseEnd, environment: sc.environment, schedule: sc.schedule} : null,
    config: {...config, estimator}, metrics: res.metrics, events: res.events,
    recordingOptions: res.recording?.options ?? null,
    trajectoryResolutionSeconds: resolution, metricsComputedAtResolutionSeconds: 1,
    trajectory: subsample(res.trajectory, resolution),
    knowledge: res.recording?.options?.knowledge && res.recording.trajectory.t ? subsample(res.recording.trajectory, resolution) : null,
    allocationLog, admmPriceRecorded: Boolean(res.recording?.options?.admmPrice),
    mpcLog, mpcPlans: res.recording?.options?.mpcPlans ? res.recording.mpcPlans.map(d => ({...d, groups: compactPlanGroups(d.groups)})) : null,
    infoLog: res.infoLog ?? null,
  };
  return roundDeep(out, sig);
}
