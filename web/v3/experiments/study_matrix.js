// M7 study matrix: a compact spec (saved as configs/canonical.json) expands to a list of runs. Each run has a canonical,
// fully explicit engine configuration (all switches filled in, parameter overrides included) and an id = SHA-256 of
// that configuration, so identical runs requested by several blocks are run and stored once, and perturbed runs can
// never collide with baseline runs (their overrides are part of the hashed configuration).
import {createHash} from 'node:crypto';
import {PARAM_DEFAULTS} from '../core/contract.js';

// Rung / variant → engine options (topology and budgetMargin filled in by `canonicalOpts`).
export const VARIANTS = Object.freeze({
  R0: {controller: 'R0'},
  R1: {controller: 'R1'},
  R2: {controller: 'R2'},
  R3: {controller: 'R3'},
  R4: {controller: 'R4', guard: true, infoAction: true},          // R4 = guard + query
  'R4-guard': {controller: 'R4', guard: true, infoAction: false}, // guard-only
});
const DEFAULT_ALLOCATOR = {R0: 'independent', R1: 'independent', R2: 'admm', R3: 'admm', R4: 'admm'};
const HUB_ALLOCATORS = ['centralized_estimated', 'admm'];

// The M7 study (approved plan, 2026-11-11). Seeds are 1…n.
export const M7_SPEC = Object.freeze({
  study: 'study_01', noise: true, defaultTopology: 'full', defaultMargin: 'sigma', trajectoryResolutionSeconds: 5,
  H3: {cells: [
    {scenario: 'headline_mc', seeds: {R0: 10, R1: 10, R2: 10, R3: 10, R4: 10}},
    {scenario: 'headline_mc_drink50', seeds: {R0: 10, R1: 10, R2: 10, R3: 10, R4: 10}},
    {scenario: 'exercise_only', seeds: {R0: 10, R1: 10, R2: 10, R3: 5, R4: 5}},
    {scenario: 'heat_only', seeds: {R0: 10, R1: 10, R2: 10, R3: 5, R4: 5}},
  ]},
  H1: {scenario: 'headline_mc', variant: 'R2', topologies: ['original_sym', 'ring', 'full'], seeds: 10},
  H2: {scenario: 'headline_mc', variant: 'R2', seeds: 10, cells: [
    {allocator: 'independent', budgetMargin: 'none'}, {allocator: 'centralized_oracle', budgetMargin: 'none'},
    {allocator: 'centralized_estimated', budgetMargin: 'none'}, {allocator: 'centralized_estimated', budgetMargin: 'sigma'},
    {allocator: 'admm', budgetMargin: 'none'}, {allocator: 'admm', budgetMargin: 'sigma'}]},
  H4: {scenario: 'headline_mc', variants: ['R3', 'R4-guard', 'R4'], seeds: 10},
  H5: {scenario: 'headline_mc', params: ['aSV', 'kC', 'QskinSat', 'Emax', 'kT'], factors: [0.75, 1.25], seeds: {R1: 10, R2: 10, R3: 5},
    metrics: ['peakTemperature', 'viol_S1', 'viol_S3']},
  validation: {p: 'p_check', p2: 'p2_check'},
});

const seedList = n => Array.from({length: n}, (_, i) => i + 1);
// Perturbed value, rounded to 12 significant digits so 0.2·0.75 is stored as 0.15 (not 0.15000000000000002).
export const perturbedValue = (param, factor) => Number((PARAM_DEFAULTS[param] * factor).toPrecision(12));

// Fully explicit engine options. Topology only where consensus runs (R2–R4 or a B̂-based allocator).
export function canonicalOpts({scenario, variant, seed, noise = true, allocator = null, topology = null, budgetMargin = null, paramOverrides = {}}, spec = M7_SPEC) {
  const v = VARIANTS[variant];
  if (!v) throw new Error(`Unknown variant ${variant}`);
  const alloc = allocator ?? DEFAULT_ALLOCATOR[v.controller];
  const consensus = ['R2', 'R3', 'R4'].includes(v.controller) || HUB_ALLOCATORS.includes(alloc);
  const margin = budgetMargin ?? (['R2', 'R3', 'R4'].includes(v.controller) && HUB_ALLOCATORS.includes(alloc) ? spec.defaultMargin : 'none');
  return {scenario, controller: v.controller, seed, noise, allocator: alloc, topology: consensus ? (topology ?? spec.defaultTopology) : null,
    budgetMargin: margin, guard: v.controller === 'R4' ? v.guard : false, infoAction: v.controller === 'R4' ? v.infoAction : false,
    paramOverrides: Object.fromEntries(Object.entries(paramOverrides).sort(([a], [b]) => a.localeCompare(b)))};
}

// Deterministic JSON with sorted keys (canonical form for hashing and for byte-identical outputs).
export function stableStringify(x, indent = 0) {
  const sort = v => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
  return JSON.stringify(sort(x), null, indent);
}
export const runId = opts => createHash('sha256').update(stableStringify(opts)).digest('hex').slice(0, 16);

// Readable file name: scenario_variant_alloc_topology_margin_[params]_seedN_<id>.json
export function runFileName(opts, id) {
  const v = opts.controller === 'R4' ? (opts.infoAction ? 'R4' : 'R4-guard') : opts.controller;
  const p = Object.entries(opts.paramOverrides).map(([k, x]) => `${k}-${x}`).join('_');
  return `${opts.scenario}_${v}_${opts.allocator}_${opts.topology ?? 'none'}_${opts.budgetMargin}${p ? `_${p}` : ''}_seed${opts.seed}_${id}.json`;
}

// Expands a spec → {runs: [{id, file, opts, blocks: [cell keys]}], cells: {cellKey: {block, label, ids: [...]}}}.
// A cell is one table row (one configuration over its seeds).
export function expandSpec(spec = M7_SPEC) {
  const runs = new Map(), cells = {};
  const add = (block, cellKey, meta, base, seeds) => {
    const cell = cells[cellKey] ??= {block, ...meta, ids: []};
    for (const seed of seedList(seeds)) {
      const opts = canonicalOpts({...base, seed, noise: spec.noise}, spec), id = runId(opts);
      if (!runs.has(id)) runs.set(id, {id, file: runFileName(opts, id), opts, cells: []});
      runs.get(id).cells.push(cellKey); cell.ids.push(id);
    }
  };
  for (const c of spec.H3?.cells ?? []) for (const [variant, n] of Object.entries(c.seeds))
    add('H3', `H3|${c.scenario}|${variant}`, {scenario: c.scenario, variant}, {scenario: c.scenario, variant}, n);
  if (spec.H1) for (const topology of spec.H1.topologies)
    add('H1', `H1|${topology}`, {scenario: spec.H1.scenario, variant: spec.H1.variant, topology}, {scenario: spec.H1.scenario, variant: spec.H1.variant, topology}, spec.H1.seeds);
  if (spec.H2) for (const {allocator, budgetMargin} of spec.H2.cells)
    add('H2', `H2|${allocator}|${budgetMargin}`, {scenario: spec.H2.scenario, variant: spec.H2.variant, allocator, budgetMargin},
      {scenario: spec.H2.scenario, variant: spec.H2.variant, allocator, budgetMargin}, spec.H2.seeds);
  if (spec.H4) for (const variant of spec.H4.variants)
    add('H4', `H4|${variant}`, {scenario: spec.H4.scenario, variant}, {scenario: spec.H4.scenario, variant}, spec.H4.seeds);
  if (spec.H5) for (const [variant, n] of Object.entries(spec.H5.seeds)) {
    add('H5', `H5|baseline|${variant}`, {scenario: spec.H5.scenario, variant, param: null, factor: 1}, {scenario: spec.H5.scenario, variant}, n);
    for (const param of spec.H5.params) for (const factor of spec.H5.factors)
      add('H5', `H5|${param}|${factor}|${variant}`, {scenario: spec.H5.scenario, variant, param, factor, value: perturbedValue(param, factor)},
        {scenario: spec.H5.scenario, variant, paramOverrides: {[param]: perturbedValue(param, factor)}}, n);
  }
  return {runs: [...runs.values()], cells};
}

// Relative cost estimate (s) used only to schedule longest-first.
export function estimatedCost(opts) {
  if (!['R3', 'R4'].includes(opts.controller)) return 1;
  return {headline_mc: 120, headline_mc_drink50: 120, exercise_only: 60, heat_only: 10}[opts.scenario] ?? 60;
}

// H1b (M7 corrections, approved): H1 on the dehydrated old headline, where the pre-exercise fallback tests the
// budget-aware compensation (headline_mc starts euhydrated, so its fallback is 0 s on every graph).
export const M7_H1B_SPEC = Object.freeze({
  study: 'study_01_h1b', noise: true, defaultTopology: 'full', defaultMargin: 'sigma', trajectoryResolutionSeconds: 5,
  H1: {scenario: 'exercise_heat_dehydration', variant: 'R2', topologies: ['original_sym', 'ring', 'full'], seeds: 10},
});
