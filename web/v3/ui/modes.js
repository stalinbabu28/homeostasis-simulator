// Modes, situations and run settings for the main screen. Pure; tested in Node.
// Custom situations are built ONLY from existing scenario fields and event types (exercise, drink_sweat_fraction,
// environment presets, initial water deficit); no equation or parameter changes. The situation cards reproduce the
// named contract scenarios exactly (tested).
import {SCENARIOS, ENVIRONMENTS} from '../core/contract.js';

// The proposal's three configurations are Independent, Communicating and Cooperating; Passive is the no-control
// baseline and Predictive / Knowledge-aware are the extensions.
export const MODES = Object.freeze([
  {id: 'passive', name: 'Passive', line: 'Organs don’t react.', controller: 'R0', allocator: null, live: true, shares: false, negotiates: false},
  {id: 'independent', name: 'Independent', line: 'Each organ reacts on its own.', controller: 'R1', allocator: null, live: true, shares: false, negotiates: false},
  {id: 'communicating', name: 'Communicating', line: 'Organs share readings with each other but don’t negotiate blood flow.', controller: 'R2', allocator: 'independent', live: true, shares: true, negotiates: false},
  {id: 'cooperating', name: 'Cooperating', line: 'Organs share readings and negotiate how to split the blood.', controller: 'R2', allocator: 'admm', live: true, shares: true, negotiates: true},
  {id: 'predictive', name: 'Predictive', line: 'Organs plan the next minute with safety rules.', controller: 'R3', allocator: 'admm', live: false, shares: true, negotiates: true},
  {id: 'knowledge', name: 'Knowledge-aware', line: 'Organs only take risky actions when they know it’s safe.', controller: 'R4', allocator: 'admm', live: false, shares: true, negotiates: true},
].map(m => Object.freeze(m)));
export const modeById = id => MODES.find(m => m.id === id) ?? null;
// The mode a run was made with (from its engine config).
export function modeOfConfig(c) {
  if (c.controller === 'R2') return modeById(c.allocator === 'independent' ? 'communicating' : 'cooperating');
  return MODES.find(m => m.controller === c.controller) ?? null;
}

export const DURATIONS = Object.freeze([{v: 0, label: 'No exercise (rest)'}, {v: 15, label: '15 min'}, {v: 30, label: '30 min'}, {v: 60, label: '60 min'}, {v: 90, label: '90 min'}]);
// E = fraction of VO2 reserve. 0.62 and 0.70 are the intensities of the named scenarios.
export const INTENSITIES = Object.freeze([{v: 0.3, label: 'Easy'}, {v: 0.5, label: 'Moderate'}, {v: 0.62, label: 'Hard'}, {v: 0.7, label: 'Very hard'}]);
export const WEATHER = Object.freeze([{v: 'temperate', label: 'Mild 22 °C'}, {v: 'hot_33_rh50', label: 'Hot 33 °C'}, {v: 'hot_35', label: 'Very hot 35 °C'}, {v: 'hot_humid', label: 'Hot & humid 34 °C'}]);
export const DRINKING = Object.freeze([{v: 0, label: 'None'}, {v: 0.5, label: 'Half of the sweat'}, {v: 1, label: 'All of the sweat'}]);
export const DEHYDRATED_W0 = 4.0; // L, as in the dehydrated named scenario

export const EXERCISE_START = 300, RECOVERY = 600, REST_RUN = 2700; // s

// Situation cards → settings. Each reproduces one named scenario.
export const SITUATIONS = Object.freeze([
  {id: 'heat_nodrink', scenario: 'headline_mc', icon: 'bike-sun', title: 'Cycling in the heat without drinking', line: 'An hour of hard cycling at 33 °C with no water. The main test case.',
    settings: {duration: 60, intensity: 0.62, weather: 'hot_33_rh50', drinking: 0, dehydrated: false}},
  {id: 'heat_drink', scenario: 'headline_mc_drink50', icon: 'bike-drop', title: 'Cycling in the heat, drinking half of the sweat', line: 'The same ride, replacing half of the water lost as sweat.',
    settings: {duration: 60, intensity: 0.62, weather: 'hot_33_rh50', drinking: 0.5, dehydrated: false}},
  {id: 'mild', scenario: 'exercise_only', icon: 'bike', title: 'Cycling on a mild day', line: 'Half an hour of very hard cycling at 22 °C: blood is needed, heat is not a problem.',
    settings: {duration: 30, intensity: 0.7, weather: 'temperate', drinking: 0, dehydrated: false}},
  {id: 'heat_rest', scenario: 'heat_only', icon: 'sun', title: 'Resting in the heat', line: '45 minutes sitting at 35 °C: only cooling is needed.',
    settings: {duration: 0, intensity: 0.62, weather: 'hot_35', drinking: 0, dehydrated: false}},
  {id: 'dehydrated', scenario: 'exercise_heat_dehydration', icon: 'bike-desert', title: 'Cycling in the heat, starting dehydrated', line: 'Half an hour of very hard cycling at 35 °C after already losing 4 L of water.',
    settings: {duration: 30, intensity: 0.7, weather: 'hot_35', drinking: 0, dehydrated: true}},
].map(s => Object.freeze({...s, settings: Object.freeze(s.settings)})));
export const STANDARD_SITUATION = 'heat_nodrink';
export const situationById = id => SITUATIONS.find(s => s.id === id) ?? null;

const sameSettings = (a, b) => ['duration', 'intensity', 'weather', 'drinking', 'dehydrated'].every(k => a[k] === b[k]);
// The situation card whose settings equal `settings` (or null for a custom mix).
export const matchingSituation = settings => SITUATIONS.find(s => sameSettings(s.settings, settings)) ?? null;

export function validateSettings(s) {
  const ok = DURATIONS.some(d => d.v === s.duration) && INTENSITIES.some(i => i.v === s.intensity) && WEATHER.some(w => w.v === s.weather) &&
    DRINKING.some(d => d.v === s.drinking) && typeof s.dehydrated === 'boolean' && ENVIRONMENTS[s.weather];
  if (!ok) throw new Error('Invalid run settings');
  return s;
}

// Build the scenario object from settings, using only existing scenario fields and event types.
export function buildScenario(settings) {
  const s = validateSettings(settings);
  const exercising = s.duration > 0, tExerciseEnd = exercising ? EXERCISE_START + 60 * s.duration : null;
  const tEnd = exercising ? tExerciseEnd + RECOVERY : REST_RUN;
  const schedule = [];
  if (exercising) schedule.push({type: 'exercise', start: EXERCISE_START, end: tExerciseEnd, magnitude: s.intensity});
  if (s.drinking > 0) schedule.push({type: 'drink_sweat_fraction', start: 0, end: tEnd, magnitude: s.drinking});
  const id = matchingSituation(s)?.scenario ?? `custom_${s.duration}min_E${s.intensity}_${s.weather}_drink${s.drinking}${s.dehydrated ? '_dehydrated' : ''}`;
  return {id, waterDeficit0: s.dehydrated ? DEHYDRATED_W0 : 0, environment: s.weather, schedule, tEnd, tExerciseEnd, tExerciseStart: exercising ? EXERCISE_START : null};
}
// Scenario option for the engine: the named id when the settings match a card (identical object), else the object.
export function scenarioOption(settings) {
  const sc = buildScenario(settings);
  return SCENARIOS[sc.id] ? sc.id : sc;
}

// Engine options for a live run (fast modes). Advanced: {seed, topology, budgetMargin}.
export function runOptions(modeId, settings, advanced = {}) {
  const m = modeById(modeId);
  if (!m || !m.live) throw new Error('Only the fast modes run live.');
  const seed = advanced.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 1) throw new Error('Seed must be a whole number of at least 1.');
  const opts = {scenario: scenarioOption(settings), controller: m.controller, seed};
  if (m.controller === 'R2') {
    opts.topology = advanced.topology ?? 'full';
    opts.allocator = m.allocator;
    opts.budgetMargin = m.allocator === 'independent' ? 'none' : advanced.budgetMargin ?? 'sigma';
  }
  return opts;
}
