// Display names for the web UI. Engine identifiers (controller codes, scenario ids, graph names) never appear in
// page text; every visible label goes through this module. Pure; tested in Node.
import {SCENARIO_NAMES} from '../core/contract.js';

// Controllers in ladder order. `live`: fast enough to run in the browser (< 1 s); the predictive ones take minutes
// per run and are shown from saved runs.
// Names follow the main screen's modes (modes.js). R2 in the study is consensus + negotiated (ADMM) allocation, i.e.
// "Cooperating"; R2 with the independent allocator ("Communicating") is named from the run config (modes.js).
export const CONTROLLERS = Object.freeze([
  Object.freeze({id: 'R0', name: 'Passive', short: 'Passive', live: true}),
  Object.freeze({id: 'R1', name: 'Independent', short: 'Independent', live: true}),
  Object.freeze({id: 'R2', name: 'Cooperating', short: 'Cooperating', live: true}),
  Object.freeze({id: 'R3', name: 'Predictive', short: 'Predictive', live: false}),
  Object.freeze({id: 'R4', name: 'Knowledge-aware', short: 'Knowledge-aware', live: false}),
]);
const BY_ID = Object.fromEntries(CONTROLLERS.map(c => [c.id, c]));
export const controllerName = id => BY_ID[id]?.name ?? 'Unknown controller';
export const controllerShort = id => BY_ID[id]?.short ?? 'Unknown';
export const isLiveController = id => Boolean(BY_ID[id]?.live);

export const SCENARIO_LABELS = Object.freeze({
  headline_mc: 'Exercise in heat, no drinking',
  headline_mc_drink50: 'Exercise in heat, 50% fluid replacement',
  exercise_only: 'Exercise, temperate',
  heat_only: 'Heat at rest',
  exercise_heat_dehydration: 'Exercise in heat, dehydrated start',
});
// Order shown in the scenario selector (the main scenario first).
export const SCENARIO_ORDER = Object.freeze(['headline_mc', 'headline_mc_drink50', 'exercise_only', 'heat_only', 'exercise_heat_dehydration']
  .filter(s => SCENARIO_NAMES.includes(s)));
export const scenarioLabel = id => SCENARIO_LABELS[id] ?? 'Custom scenario';

export const GRAPH_LABELS = Object.freeze({full: 'Fully connected', ring: 'Ring', original_sym: 'Original sparse'});
// The same names inside sentences ("on the ring graph").
const GRAPH_IN_TEXT = Object.freeze({full: 'fully connected', ring: 'ring', original_sym: 'original sparse'});
const GRAPH_ID = '(full|ring|original_sym)';
export const graphLabel = id => (id ? GRAPH_LABELS[id] ?? 'Custom graph' : 'No communication graph');
export const MARGIN_LABELS = Object.freeze({none: 'None (use the estimate as is)', sigma: 'Two standard deviations (2σ)'});
export const marginLabel = id => MARGIN_LABELS[id] ?? 'Unknown';
export const ALLOCATOR_LABELS = Object.freeze({independent: 'Each organ takes what it asks for', admm: 'Negotiated (hub-based ADMM)', centralized: 'Central solver', oracle: 'Central solver on the true budget'});
export const allocatorLabel = id => ALLOCATOR_LABELS[id] ?? 'Other allocator';

export const SPEC_LABELS = Object.freeze({S1: 'S1 muscle oxygen', S2: 'S2 core temperature', S3: 'S3 kidney flow', S4: 'S4 thermal recovery', S5: 'S5 blood-flow budget'});

// ---- Relabelling of copied study text (summary tables, figure SVG text). The copied files are never edited. ----
const DESCRIBED = [
  [/\bR4 guard\+query\b/g, 'R4'], [/\bR4[ -]guard-only\b/g, '@GUARDONLY@'], [/\bR4[ -]guard\b(?![+-])/g, '@GUARDONLY@'],
  [/\bR3 DMPC-STL\b/g, 'R3'], [/\bR2 consensus\+ADMM\b/g, 'R2'], [/\bR1 rules\b/g, 'R1'], [/\bR0 passive\b/g, 'R0'],
];
const WORDS = [
  [/\bheadline_mc_drink50\b/g, SCENARIO_LABELS.headline_mc_drink50], [/\bheadline_mc\b/g, SCENARIO_LABELS.headline_mc],
  [/\bexercise_heat_dehydration\b/g, SCENARIO_LABELS.exercise_heat_dehydration], [/\bexercise_only\b/g, SCENARIO_LABELS.exercise_only],
  [/\bheat_only\b/g, SCENARIO_LABELS.heat_only],
  // Graph names in sentences: "(full, ring, original_sym)", "on full", "| ring: none", then any remaining original_sym.
  [/\(full, ring, original_sym\)/g, '(fully connected, ring and original sparse graphs)'],
  [new RegExp(`\\b([Oo])n ${GRAPH_ID}\\b`, 'g'), (_, o, g) => `${o}n the ${GRAPH_IN_TEXT[g]} graph`],
  [new RegExp(`(\\| |\\): |^)${GRAPH_ID}: `, 'g'), (_, pre, g) => `${pre}${GRAPH_LABELS[g]} graph: `],
  [/\boriginal_sym\b/g, 'the original sparse graph'],
  [/\bstudy_01\w*/g, 'this study'], [/\bM5 reported\b/g, 'Earlier development runs reported'], [/\bthe M\d+ review\b/g, 'the study review'],
  [/\binherited from v2\.1\b/g, 'inherited from an earlier, ungrounded model'], [/\bmilestones P\/P2\b/g, 'the model-grounding checks'],
  [/\bH1b\b/g, 'the dehydrated-start graph comparison'], [/\bH1\b/g, 'the graph comparison'], [/\bH2\b/g, 'the allocation comparison'],
  [/\bH3\b/g, 'the controller comparison'], [/\bH4\b/g, 'the knowledge analysis'], [/\bH5\b/g, 'the sensitivity analysis'],
  [/\bv2\.1\b/gi, 'the earlier model'], [/\bHomeoSim v3\b/gi, 'HomeoSim'], [/\bv3\b/gi, ''], [/\bM\d+\b/g, 'development'],
];
// Rewrite controller codes, scenario ids and version words in a plain-text string. short: figure legends.
export function relabelText(s, {short = false} = {}) {
  let out = String(s);
  for (const [re, to] of DESCRIBED) out = out.replace(re, to);
  out = out.replace(/\bR([0-4])\b/g, (_, d) => (short ? controllerShort(`R${d}`) : controllerName(`R${d}`)));
  out = out.replace(/@GUARDONLY@/g, short ? 'Guard only' : 'Knowledge-aware predictive, guard only (no query)');
  for (const [re, to] of WORDS) out = out.replace(re, to);
  return out;
}
// Table cells that hold exactly an engine identifier (graph, allocator or margin name).
export const CELL_LABELS = Object.freeze({...GRAPH_LABELS, independent: 'Independent (no negotiation)', centralized_oracle: 'Central solver, true budget',
  centralized_estimated: 'Central solver, estimated budget', admm: 'Negotiated (hub-based ADMM)', sigma: '2σ'});
export const relabelCell = s => CELL_LABELS[String(s).trim()] ?? relabelText(s);
// Relabel only the text content of an SVG string (between tags); attribute values are untouched. Exact topology
// names used as tick labels are mapped as whole text nodes.
export function relabelSvg(svg) {
  return svg.replace(/>([^<>]+)</g, (m, text) => {
    const trimmed = text.trim();
    if (GRAPH_LABELS[trimmed]) return `>${GRAPH_LABELS[trimmed]}<`;
    // Figure titles start with the study's question code ("H3: …"); the page heading already names the question.
    const t = text.replace(/^(\s*)H\d+b?:\s*/, '$1').replace(/\b(R[0-4]) (headline_mc\w*|exercise_\w+|heat_only)\b/g, '$1, $2');
    return `>${relabelText(t, {short: true})}<`;
  });
}
