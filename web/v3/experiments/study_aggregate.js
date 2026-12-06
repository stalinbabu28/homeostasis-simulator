// M7 aggregation: run files → aggregate (deterministic: no paths, no timestamps, no wall-clock values), trajectory
// bands for the figures, and a separate timing file (wall-clock run and MPC solve times, non-deterministic).
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {describe} from './study_stats.js';
import {stableStringify} from './study_matrix.js';
import {ESTIMATED_QUANTITIES} from '../estimation/consensus.js';
import {AGENT_IDS, PARAM_DEFAULTS} from '../core/contract.js';

const SPECS = ['S1', 'S2', 'S3', 'S4', 'S5'];
const BODY_MASS = PARAM_DEFAULTS.bodyMass;
const nn = v => v === undefined || v === null || Number.isNaN(v) ? null : v;

// Scalar metrics of one run (keys absent when the run has no such metric, e.g. no MPC in R1).
export function runScalars(r) {
  const m = r.metrics, s = {};
  for (const k of SPECS) {
    if (k !== 'S4') s[`viol_${k}`] = m.violationSeconds[k];
    s[`rob_${k}`] = nn(m.stl[k].robustness);
    s[`sat_${k}`] = m.stl[k].satisfied === null ? null : m.stl[k].satisfied ? 1 : 0;
  }
  Object.assign(s, {viol_S5_preExercise: m.violationSeconds.S5_preExercise, peakTemperature: m.peakTemperature, minGO2: m.minGO2,
    finalWaterDeficit: m.finalWaterDeficit, finalWaterDeficitPctBM: 100 * m.finalWaterDeficit / BODY_MASS, finalBloodVolume: m.finalBloodVolume,
    peakHeartRate: m.peakHeartRate, controlEffort: m.controlEffort, fallbackSeconds: m.fallbackSeconds, fallbackPreExercise: m.fallbackSecondsPreExercise,
    conflictSecondsExercise: m.conflictSecondsExercise, overshootIntegralL: m.overshootIntegralL});
  let total = 0;
  for (const [k, v] of Object.entries(m.messages)) { if (k === 'summary') continue; s[`msg_${k}`] = v; total += v; }
  s.msg_total = total;
  const a = m.allocation;
  Object.assign(s, {alloc_calls: a.calls, alloc_budgetUnknownCalls: a.budgetUnknownCalls, alloc_infeasibleCalls: a.infeasibleCalls,
    alloc_iterationsMean: nn(a.iterations.mean), alloc_iterationsMax: nn(a.iterations.max), alloc_notConverged: a.notConverged, alloc_repairedCalls: a.repairedCalls,
    alloc_gapMean: nn(a.gap.mean), alloc_gapBindingMean: nn(a.gapBinding.mean), alloc_gapAbsMean: nn(a.gapAbs.mean), alloc_maxDeviationMean: nn(a.maxDeviation.mean),
    alloc_budgetCoverage: a.budgetCoverage ? a.budgetCoverage.fraction : null, alloc_budgetErrorRmse: a.budgetError ? a.budgetError.rmse : null,
    alloc_budgetErrorMean: a.budgetError ? a.budgetError.mean : null});
  if (m.estimation) {
    const e = m.estimation; s.lambda2L = e.lambda2L; s.spectralGapW = e.spectralGapW;
    for (const q of ESTIMATED_QUANTITIES) {
      const vals = AGENT_IDS.map(id => e.rmse[q][id]).filter(v => v !== null);
      s[`rmse_${q}`] = vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null; // mean over agents with an estimate
      s[`agentsWithEstimate_${q}`] = vals.length;
      for (const id of AGENT_IDS) { s[`rmse_${q}_${id}`] = e.rmse[q][id]; s[`missing_${q}_${id}`] = e.missingSeconds[q][id]; }
    }
  }
  if (m.epistemic) {
    const ag = m.epistemic.agents, n = ag.nervous;
    Object.assign(s, {ep_nervKnows: n.knows, ep_nervKnowsNot: n.knowsNot, ep_nervNotKnowWhether: n.unknown - n.noEstimate, ep_nervNoEstimate: n.noEstimate,
      ep_factivityTotal: AGENT_IDS.reduce((t, id) => t + ag[id].factivityViolations, 0), ep_knowsNotViolTotal: AGENT_IDS.reduce((t, id) => t + ag[id].knowsNotViolations, 0)});
    for (const id of AGENT_IDS) { s[`ep_coverage_${id}`] = ag[id].coverage; s[`ep_factivity_${id}`] = ag[id].factivityViolations; }
    if (m.epistemic.guard) Object.assign(s, {ep_guardActiveSeconds: m.epistemic.guard.activeSeconds, ep_guardBlockedDecisions: m.epistemic.guard.blockedDecisions,
      ep_guardDecisions: m.epistemic.guard.decisions});
  }
  if (m.mpc) {
    let maxIter = 0, notSolved = 0, decisions = 0;
    for (const x of Object.values(m.mpc)) { decisions += x.decisions; maxIter += x.status.max_iter ?? 0; notSolved += x.decisions - (x.status.solved ?? 0); }
    const s2 = m.mpc.nervous?.groups?.S2;
    Object.assign(s, {mpc_decisions: decisions, mpc_maxIterDecisions: maxIter, mpc_notSolvedDecisions: notSolved, mpc_S2RowActiveDecisions: s2 ? s2.dual + s2.slack : null});
  }
  return s;
}

export function runTiming(r) {
  const t = {wallClockSeconds: r.wallClockMs / 1000};
  if (r.metrics.mpc) {
    let sum = 0, n = 0, max = 0;
    for (const x of Object.values(r.metrics.mpc)) { sum += x.solveMs.mean * x.decisions; n += x.decisions; max = Math.max(max, x.solveMs.max); }
    Object.assign(t, {mpcSolveMsMean: sum / n, mpcSolveMsMax: max});
  }
  return t;
}

// Validates a saved run file against its expected run; returns the parsed run or null.
export function readValidRun(path, run) {
  try {
    const r = JSON.parse(readFileSync(path, 'utf8'));
    return r && r.complete === true && r.studyRunId === run.id && stableStringify(r.studyOpts) === stableStringify(run.opts) && r.metrics && r.trajectory ? r : null;
  } catch { return null; }
}

const statsOf = (runs, key) => describe(runs.map(r => r.scalars[key] ?? null));
const keysOf = runs => [...new Set(runs.flatMap(r => Object.keys(r.scalars)))].sort();
function cellSummary(runs) {
  const keys = keysOf(runs), stats = {}, values = {};
  for (const k of keys) { stats[k] = statsOf(runs, k); values[k] = runs.map(r => r.scalars[k] ?? null); }
  return {seeds: runs.map(r => r.opts.seed), n: runs.length, stats, values};
}
// Paired (same seed) difference a − b over the common seeds.
function pairedDiff(a, b, key) {
  const bySeed = new Map(b.map(r => [r.opts.seed, r.scalars[key]]));
  const d = a.filter(r => bySeed.has(r.opts.seed)).map(r => (r.scalars[key] ?? null) === null || (bySeed.get(r.opts.seed) ?? null) === null ? null : r.scalars[key] - bySeed.get(r.opts.seed));
  return describe(d);
}
// Ranking (lower is better) by mean; ties only for exactly equal means. Returns e.g. "R3 < R2 < R1".
export function ranking(means) {
  const e = Object.entries(means).sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]));
  return e.map(([k], i) => (i === 0 ? '' : e[i - 1][1] === e[i][1] ? ' = ' : ' < ') + k).join('');
}

function validation(resultsRoot, spec) {
  const load = dir => readdirSync(dir).filter(f => f.endsWith('.json') && !f.endsWith('diagnostics.json')).sort().map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')));
  const pDir = join(resultsRoot, spec.p), p2Dir = join(resultsRoot, spec.p2);
  if (!existsSync(pDir) || !existsSync(p2Dir)) return null;
  const P = load(pDir), P2 = load(p2Dir), D = JSON.parse(readFileSync(join(pDir, 'p_diagnostics.json'), 'utf8')), g = D.design;
  const find = (runs, sc, ctl) => runs.find(r => r.scenario === sc && r.config.controller === ctl && r.config.noise === true && r.config.allocator !== 'centralized' && !r.config.requestOverride);
  const T = r => r.trajectory, at = (r, t) => T(r).t.indexOf(t);
  const win = (r, k, t0, t1) => T(r)[k].filter((_, i) => T(r).t[i] >= t0 && T(r).t[i] < t1);
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  // As in p_report.js: end of exercise = last saved sample before 3900 s; VO2 increment over rest (VO2_rest 0.25 L/min).
  const tEndEx = 3895, vo2Inc = g.vo2TotalE062 - PARAM_DEFAULTS.VO2rest;
  const rows = [];
  for (const ctl of ['R1', 'R2', 'R3', 'R4']) {
    const a = find(P, 'headline_mc', ctl), b = find(P, 'headline_mc_drink50', ctl), c = find(P2, 'headline_mc', ctl);
    if (!a || !b) continue;
    const ia = at(a, tEndEx), ib = at(b, tEndEx);
    const dW = 100 * (T(a).waterDeficit[ia] - T(b).waterDeficit[ib]) / BODY_MASS, dT = T(a).temperature[ia] - T(b).temperature[ib], dHR = T(a).heartRate[ia] - T(b).heartRate[ib];
    rows.push({variant: ctl, coPerVo2: (mean(win(a, 'cardiacOutput', 3600, 3900)) - mean(win(a, 'cardiacOutput', 200, 300))) / vo2Inc,
      hrEndExercise: T(a).heartRate[ia], dWaterPctBM: dW, dTemperature: dT, dTperPctBM: dT / dW, dHeartRate: dHR, dHRperPctBM: dHR / dW,
      paco2ExerciseMean: c ? mean(win(c, 'co2', 600, 3900)) : null, paco2ExerciseMin: c ? Math.min(...win(c, 'co2', 600, 3900)) : null,
      paco2ExerciseMax: c ? Math.max(...win(c, 'co2', 600, 3900)) : null, paO2ExerciseMean: c ? mean(win(c, 'paO2', 600, 3900)) : null,
      veVco2ExerciseMean: c ? mean(win(c, 'veVco2', 600, 3900)) : null});
  }
  return {source: `results/v3/${spec.p} and results/v3/${spec.p2}`, seeds: 1, topology: 'ring', noise: 'on',
    design: {coPerVo2Analytic: g.coPerVo2AnalyticE062, hrrPrediction: g.hrrPredictionE062, vo2TotalE062: g.vo2TotalE062},
    // Literature ranges and sources as recorded in the P / P2 progress entries (reported, not tuned).
    literature: {coPerVo2: {lo: 5, hi: 6, source: 'NEJM Evidence, doi:10.1056/EVIDra2400363'},
      dTperPctBM: {lo: 0.12, hi: 0.25, source: 'PMC2838466'}, dHRperPctBM: {lo: 3, hi: 5, source: 'PMC2838466'},
      paco2: {value: 40, source: 'West, Respiratory Physiology (isocapnia in moderate exercise)'},
      veVco2: {lo: 25, hi: 30, source: 'typical range, unverified (no source)'}},
    rows};
}

// Builds {aggregate, trajectories, timing}. `runsById`: id → parsed run file.
export function buildAggregate({canonical, runsById, resultsRoot}) {
  const {spec, runs, cells} = canonical;
  const R = new Map(runs.map(run => [run.id, {id: run.id, opts: run.opts, scalars: runScalars(runsById.get(run.id)), timing: runTiming(runsById.get(run.id))}]));
  const cellRuns = key => cells[key].ids.map(id => R.get(id)).sort((a, b) => a.opts.seed - b.opts.seed);
  const outCells = {}, timing = {};
  for (const [key, c] of Object.entries(cells)) {
    const {ids, ...meta} = c, cr = cellRuns(key);
    outCells[key] = {...meta, runIds: cr.map(r => r.id), ...cellSummary(cr)};
    const tk = [...new Set(cr.flatMap(r => Object.keys(r.timing)))].sort();
    timing[key] = Object.fromEntries(tk.map(k => [k, describe(cr.map(r => r.timing[k] ?? null))]));
  }
  const blocks = {};
  const mean = (key, metric) => outCells[key]?.stats[metric]?.mean ?? null;

  if (spec.H1) blocks.H1 = {rows: spec.H1.topologies.map(topology => {
    const key = `H1|${topology}`, first = R.get(cells[key].ids[0]).scalars;
    return {topology, cell: key, lambda2L: first.lambda2L, spectralGapW: first.spectralGapW};
  }), quantities: [...ESTIMATED_QUANTITIES]};

  if (spec.H2) {
    const k = (a, m) => `H2|${a}|${m}`, metrics = ['peakTemperature', 'viol_S1', 'viol_S3', 'viol_S5', 'minGO2', 'alloc_budgetErrorMean'];
    const cmp = (a, b) => cells[a] && cells[b] ? Object.fromEntries(metrics.map(m => [m, pairedDiff(cellRuns(a), cellRuns(b), m)])) : null;
    blocks.H2 = {rows: spec.H2.cells.map(c => ({...c, cell: k(c.allocator, c.budgetMargin)})),
      costOfEstimation: {none: cmp(k('centralized_estimated', 'none'), k('centralized_oracle', 'none')), sigma: cmp(k('centralized_estimated', 'sigma'), k('centralized_oracle', 'none'))},
      costOfDistribution: {none: cmp(k('admm', 'none'), k('centralized_estimated', 'none')), sigma: cmp(k('admm', 'sigma'), k('centralized_estimated', 'sigma'))}};
  }

  if (spec.H3) blocks.H3 = {rows: spec.H3.cells.flatMap(c => Object.keys(c.seeds).map(variant => ({scenario: c.scenario, variant, cell: `H3|${c.scenario}|${variant}`})))};

  if (spec.H4) {
    const all = spec.H4.variants.flatMap(v => cellRuns(`H4|${v}`));
    blocks.H4 = {rows: spec.H4.variants.map(variant => ({variant, cell: `H4|${variant}`})),
      factivityKpTotal: all.reduce((s, r) => s + (r.scalars.ep_factivityTotal ?? 0), 0), runs: all.length,
      factivityKpByAgent: Object.fromEntries(AGENT_IDS.map(id => [id, all.reduce((s, r) => s + (r.scalars[`ep_factivity_${id}`] ?? 0), 0)])),
      guardVsQuery: Object.fromEntries(['ep_nervNotKnowWhether', 'ep_guardActiveSeconds', 'rob_S4', 'peakTemperature', 'msg_info_request']
        .map(m => [m, cells['H4|R4'] && cells['H4|R4-guard'] ? pairedDiff(cellRuns('H4|R4'), cellRuns('H4|R4-guard'), m) : null]))};
  }

  if (spec.H5) {
    const variants = Object.keys(spec.H5.seeds), metrics = spec.H5.metrics;
    const baseRank = Object.fromEntries(metrics.map(m => [m, ranking(Object.fromEntries(variants.map(v => [v, mean(`H5|baseline|${v}`, m)])))]));
    const h3Rank = spec.H3 ? Object.fromEntries(metrics.map(m => [m, ranking(Object.fromEntries(variants.map(v => [v, mean(`H3|${spec.H5.scenario}|${v}`, m)])))])) : null;
    const rows = [];
    for (const param of spec.H5.params) for (const factor of spec.H5.factors) {
      const row = {param, factor, value: cells[`H5|${param}|${factor}|${variants[0]}`].value, defaultValue: PARAM_DEFAULTS[param], metrics: {}};
      for (const m of metrics) {
        const means = Object.fromEntries(variants.map(v => [v, mean(`H5|${param}|${factor}|${v}`, m)]));
        const rank = ranking(means), deltas = Object.fromEntries(variants.map(v => [v, pairedDiff(cellRuns(`H5|${param}|${factor}|${v}`), cellRuns(`H5|baseline|${v}`), m)]));
        const flips = [];
        for (let i = 0; i < variants.length; i++) for (let j = i + 1; j < variants.length; j++) {
          const [a, b] = [variants[i], variants[j]], sb = Math.sign(mean(`H5|baseline|${a}`, m) - mean(`H5|baseline|${b}`, m)), sp = Math.sign(means[a] - means[b]);
          if (sb !== sp) {
            const ca = outCells[`H5|${param}|${factor}|${a}`].stats[m].ci95, cb = outCells[`H5|${param}|${factor}|${b}`].stats[m].ci95;
            flips.push({pair: `${a}/${b}`, cisOverlap: !ca || !cb ? null : ca[0] <= cb[1] && cb[0] <= ca[1]});
          }
        }
        row.metrics[m] = {means, ranking: rank, preserved: rank === baseRank[m], flips, deltas};
      }
      // "Largely infeasible": every controller averages ≥ 360 s (10 % of the exercise window, §13.1 threshold) of S1 or S3 violation.
      row.largelyInfeasible = variants.every(v => (mean(`H5|${param}|${factor}|${v}`, 'viol_S1') ?? 0) >= 360 || (mean(`H5|${param}|${factor}|${v}`, 'viol_S3') ?? 0) >= 360);
      rows.push(row);
    }
    blocks.H5 = {variants, metrics, baselineRanking: baseRank, h3Ranking: h3Rank, rows,
      preservedCount: rows.reduce((s, r) => s + metrics.filter(m => r.metrics[m].preserved).length, 0), comparisons: rows.length * metrics.length,
      infeasibleCount: rows.filter(r => r.largelyInfeasible).length};
  }

  // Trajectory bands (mean ± std over seeds) for the H3 cells on the primary scenario.
  const TRAJ_KEYS = ['temperature', 'gO2', 'budget', 'sumQcmd', 'Qcmd_m', 'Qcmd_s', 'Qcmd_k', 'qKidneyPhys'];
  const trajectories = {};
  for (const [key, c] of Object.entries(cells)) {
    if (!(c.block === 'H3' && c.scenario === 'headline_mc')) continue;
    const files = cellRuns(key).map(r => runsById.get(r.id).trajectory);
    const t = files[0].t, band = {};
    for (const k of TRAJ_KEYS) {
      const mean = t.map((_, i) => files.reduce((s, f) => s + f[k][i], 0) / files.length);
      const std = t.map((_, i) => files.length < 2 ? 0 : Math.sqrt(files.reduce((s, f) => s + (f[k][i] - mean[i]) ** 2, 0) / (files.length - 1)));
      band[k] = {mean, std};
    }
    trajectories[key] = {t, n: files.length, ...band};
  }

  const aggregate = {study: spec.study, version: runsById.get(runs[0].id).version, spec, runCount: runs.length,
    requestedRuns: Object.values(cells).reduce((s, c) => s + c.ids.length, 0), cells: outCells, blocks,
    validation: spec.validation ? validation(resultsRoot, spec.validation) : null,
    caps: {admmNotConvergedCalls: [...R.values()].reduce((s, r) => s + (r.scalars.alloc_notConverged ?? 0), 0),
      admmRunsWithNotConverged: [...R.values()].filter(r => (r.scalars.alloc_notConverged ?? 0) > 0).length,
      mpcMaxIterDecisions: [...R.values()].reduce((s, r) => s + (r.scalars.mpc_maxIterDecisions ?? 0), 0),
      mpcRunsWithMaxIter: [...R.values()].filter(r => (r.scalars.mpc_maxIterDecisions ?? 0) > 0).length,
      mpcDecisions: [...R.values()].reduce((s, r) => s + (r.scalars.mpc_decisions ?? 0), 0),
      mpcS2RowActiveDecisions: [...R.values()].reduce((s, r) => s + (r.scalars.mpc_S2RowActiveDecisions ?? 0), 0)}};
  const totalWall = [...R.values()].reduce((s, r) => s + r.timing.wallClockSeconds, 0);
  return {aggregate, trajectories, timing: {note: 'Wall-clock, non-deterministic (machine load, 6 parallel processes).', cpuSecondsTotal: totalWall, cells: timing}};
}
