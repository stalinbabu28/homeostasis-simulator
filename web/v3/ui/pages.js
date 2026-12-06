// Page renderers: main screen (Simulate), Compare, About, and the model sheet. Pure (state → HTML string); tested in
// Node. Numbers shown are read from runs or live from contract.js; nothing is typed in by hand.
import {escapeHTML as esc} from '../../visualization/charts.js';
import {AGENTS, PARAMS, SPECS} from '../core/contract.js';
import {PARAM_META, SPEC_META, GROUPS, EQUATIONS, REFERENCES, CLASS_LABEL, PARAM_CLASSES} from '../core/param_meta.js';
import {TOPOLOGY_NAMES_V3} from '../estimation/graphs.js';
import {graphLabel} from './labels.js';
import {PAGES, href} from './routes.js';
import {AGENT_LABEL, runSummary} from './views.js';
import {withTerms} from './glossary.js';
import {MODES, SITUATIONS, DURATIONS, INTENSITIES, WEATHER, DRINKING, modeById, situationById, STANDARD_SITUATION, matchingSituation} from './modes.js';

export const pageHeader = page => `<header class="page-heading"><h1>${esc(page.title)}</h1><p class="intro">${withTerms(page.intro)}</p></header>`;
const panel = (title, body, cls = '') => `<section class="panel${cls ? ' ' + cls : ''}"><h2>${esc(title)}</h2>${body}</section>`;
const optList = (items, sel) => items.map(({v, label}) => `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(label)}</option>`).join('');

// ---- Icons (inline SVG, stroke = currentColor) ------------------------------------------------------------------
const svgIcon = (body, label) => `<svg class="icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false"${label ? ` data-icon="${label}"` : ''}>${body}</svg>`;
const BIKE = '<circle cx="13" cy="33" r="7"/><circle cx="35" cy="33" r="7"/><path d="M13 33 L20 21 L30 21 L35 33 M20 21 L25 33 L30 21 M18 17 h5 M28 17 l2 4"/>';
const SUN_SMALL = '<circle cx="38" cy="10" r="4"/><path d="M38 2v2 M38 16v2 M30 10h2 M44 10h2 M32.5 4.5l1.4 1.4 M42.1 14.1l1.4 1.4 M32.5 15.5l1.4-1.4 M42.1 5.9l1.4-1.4"/>';
const DROP_SMALL = '<path d="M9 4 C 13 10, 15 12, 15 15 a6 6 0 0 1 -12 0 c0 -3 2 -5 6 -11z"/>';
export const ICONS = Object.freeze({
  'bike-sun': svgIcon(BIKE + SUN_SMALL, 'bike-sun'),
  'bike-drop': svgIcon(BIKE + SUN_SMALL + DROP_SMALL, 'bike-drop'),
  bike: svgIcon(BIKE, 'bike'),
  sun: svgIcon('<circle cx="24" cy="24" r="8"/><path d="M24 6v6 M24 36v6 M6 24h6 M36 24h6 M11 11l4 4 M33 33l4 4 M11 37l4-4 M33 15l4-4"/>', 'sun'),
  'bike-desert': svgIcon(BIKE + SUN_SMALL + DROP_SMALL + '<path d="M3 3 L16 18"/>', 'bike-desert'),
  passive: svgIcon('<circle cx="12" cy="14" r="4"/><circle cx="36" cy="14" r="4"/><circle cx="24" cy="24" r="4"/><circle cx="12" cy="36" r="4"/><circle cx="36" cy="36" r="4"/><path d="M6 44 L42 4" class="faint"/>', 'passive'),
  independent: svgIcon('<circle cx="12" cy="14" r="4"/><circle cx="36" cy="14" r="4"/><circle cx="24" cy="24" r="4"/><circle cx="12" cy="36" r="4"/><circle cx="36" cy="36" r="4"/>', 'independent'),
  communicating: svgIcon('<circle cx="12" cy="14" r="4"/><circle cx="36" cy="14" r="4"/><circle cx="24" cy="24" r="4"/><circle cx="12" cy="36" r="4"/><circle cx="36" cy="36" r="4"/><path d="M15 16 L21 22 M33 16 L27 22 M15 34 L21 26 M33 34 L27 26 M16 14 H32" stroke-dasharray="3 3"/>', 'communicating'),
  cooperating: svgIcon('<circle cx="12" cy="14" r="4"/><circle cx="36" cy="14" r="4"/><circle cx="24" cy="24" r="5"/><circle cx="12" cy="36" r="4"/><circle cx="36" cy="36" r="4"/><path d="M15 16 L20 21 M33 16 L28 21 M15 34 L20 27 M33 34 L28 27"/><path d="M21 44 h6" />', 'cooperating'),
  predictive: svgIcon('<circle cx="22" cy="24" r="14"/><path d="M22 14 V24 L29 28 M38 24 h8 M42 20 l4 4 -4 4"/>', 'predictive'),
  knowledge: svgIcon('<path d="M4 24 C 12 12, 36 12, 44 24 C 36 36, 12 36, 4 24 Z"/><circle cx="24" cy="24" r="6"/><path d="M24 22 v1 M24 26 v1"/>', 'knowledge'),
});

// ---- Main screen ------------------------------------------------------------------------------------------------
// sel: {situation, settings, mode, adv: {seed, topology, budgetMargin}}.
export function situationCards(sel, {lockedTo = null, name = 'situation'} = {}) {
  const active = matchingSituation(sel.settings)?.id ?? null;
  return `<div class="card-row" role="group" aria-label="Situation">${SITUATIONS.map(s => {
    const locked = lockedTo && s.id !== lockedTo;
    return `<button type="button" class="card situation-card${s.id === active ? ' selected' : ''}" data-${name}="${s.id}" aria-pressed="${s.id === active}"${locked ? ' disabled title="The pre-computed modes are only available for the standard situation."' : ''}>${ICONS[s.icon]}<b>${esc(s.title)}</b><span>${esc(s.line)}</span></button>`;
  }).join('')}</div>`;
}
export function modeCards(selected, {attr = 'mode'} = {}) {
  return `<div class="card-row modes" role="group" aria-label="How the organs work together">${MODES.map(m => `<button type="button" class="card mode-card${m.id === selected ? ' selected' : ''}" data-${attr}="${m.id}" aria-pressed="${m.id === selected}">${ICONS[m.id]}<b>${esc(m.name)}${m.live ? '' : ' <em class="pre">pre-computed</em>'}</b><span>${esc(m.line)}</span></button>`).join('')}</div>`;
}
export const SLOW_NOTE = 'Predictive and Knowledge-aware take minutes to compute, so they are pre-computed for the standard situation (cycling in the heat without drinking) and played back with the same controls.';
export function settingsPanel(sel) {
  const m = modeById(sel.mode), lock = m.live ? '' : ' disabled', s = sel.settings, a = sel.adv;
  const shares = m.shares, negotiates = m.negotiates;
  return `<div class="settings">
    <label>Exercise<select id="set-duration"${lock}>${optList(DURATIONS, s.duration)}</select></label>
    <label>Intensity<select id="set-intensity"${lock || (s.duration === 0 ? ' disabled' : '')}>${optList(INTENSITIES, s.intensity)}</select></label>
    <label>Weather<select id="set-weather"${lock}>${optList(WEATHER, s.weather)}</select></label>
    <label>Drinking<select id="set-drinking"${lock}>${optList(DRINKING, s.drinking)}</select></label>
    <label class="check"><input id="set-dehydrated" type="checkbox"${s.dehydrated ? ' checked' : ''}${lock}> Start already dehydrated (4 L lost)</label>
  </div>
  <details class="advanced"${sel.advOpen ? ' open' : ''}><summary>Advanced</summary><div class="settings">
    <label>Random ${withTerms('[[seed]]')}<input id="adv-seed" type="number" min="1" step="1" value="${esc(a.seed)}"${lock}></label>
    <label>${withTerms('[[graph|Communication graph]]')}<select id="adv-topology"${lock || (shares ? '' : ' disabled')}>${shares ? TOPOLOGY_NAMES_V3.map(t => `<option value="${t}"${t === a.topology ? ' selected' : ''}>${esc(graphLabel(t))}</option>`).join('') : '<option>Not used in this mode</option>'}</select></label>
    <label>${withTerms('[[margin|Uncertainty margin]]')}<select id="adv-margin"${lock || (negotiates ? '' : ' disabled')}>${negotiates ? [['sigma', 'Two standard deviations'], ['none', 'None']].map(([v, l]) => `<option value="${v}"${v === a.budgetMargin ? ' selected' : ''}>${l}</option>`).join('') : '<option>Not used in this mode</option>'}</select></label>
  </div></details>`;
}
export const SPEEDS = Object.freeze([1, 10, 60, 300]);
export function transport({playing = false, speed = 60, busy = false, stale = false, tEnd = 0, exercise = null, idPrefix = 'tp'} = {}) {
  const band = exercise && tEnd > 0 ? `<span class="ex-band" style="left:${(100 * exercise.start / tEnd).toFixed(2)}%;width:${(100 * (exercise.end - exercise.start) / tEnd).toFixed(2)}%" title="exercise"></span>` : '';
  return `<section class="transport-bar" aria-label="Playback">
    <div class="tp-buttons"><button id="${idPrefix}-play" class="primary"${busy ? ' disabled' : ''}>${busy ? 'Computing…' : playing ? '❚❚ Pause' : stale ? '▶ Start' : '▶ Start'}</button><button id="${idPrefix}-reset"${busy ? ' disabled' : ''}>↺ Reset</button></div>
    <div class="tp-speed" role="group" aria-label="Playback speed"><span>Speed</span>${SPEEDS.map(s => `<button type="button" data-speed="${s}" class="${s === speed ? 'selected' : ''}" aria-pressed="${s === speed}">${s}×</button>`).join('')}</div>
    <div class="tp-clock"><strong id="${idPrefix}-clock">00:00:00</strong><span id="${idPrefix}-total"> / ${clockHMS(tEnd)}</span></div>
    <div class="tp-scrub"><div class="scrub-track">${band}</div><input id="${idPrefix}-scrub" type="range" min="0" max="${tEnd}" step="1" value="0" aria-label="Timeline"${tEnd ? '' : ' disabled'}></div>
    ${stale ? '<p class="tp-note">Settings changed — press Start to run them.</p>' : ''}</section>`;
}
export const clockHMS = s => { s = Math.max(0, Math.round(s)); return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

export function simulateShell(sel, {playing, speed, busy, stale, tEnd, exercise}) {
  const m = modeById(sel.mode);
  return `<section class="panel setup">
    <h2 class="step"><span>1</span>Situation</h2>${situationCards(sel, {lockedTo: m.live ? null : STANDARD_SITUATION})}
    <h2 class="step"><span>2</span>How the organs work together</h2>${modeCards(sel.mode)}
    ${m.live ? '' : `<p class="slow-note">${esc(SLOW_NOTE)}</p>`}
    <h2 class="step"><span>3</span>Settings</h2>${settingsPanel(sel)}</section>
    ${transport({playing, speed, busy, stale, tEnd, exercise})}
    <div id="sim-error"></div>
    <div class="stage"><section class="panel body-panel"><div id="body-a" class="body-wrap"></div></section>
      <section class="panel narration-panel"><h2>What’s happening</h2><p id="now-line" class="now-line" aria-live="polite"></p><ol id="narration" class="narration"></ol></section></div>
    <section class="panel status-panel"><ul class="lights" id="lights-a"></ul><div class="bigs" id="bigs-a"></div></section>
    <details class="more" id="more-charts"><summary>Show the charts</summary><div id="charts"></div></details>
    <details class="more"><summary>Show the maths</summary>${mathsSnippet()}</details>`;
}
export function mathsSnippet() {
  return `<p>The blood budget and the heat balance in one place; every equation and parameter is on <a href="${href('model')}">The maths</a> page.</p><pre class="equations">${[...EQUATIONS.flows, '', ...EQUATIONS.heat].map(esc).join('\n')}</pre>`;
}

// ---- Compare ----------------------------------------------------------------------------------------------------
export function modeSelect(id, selected) {
  return `<select id="${id}">${MODES.map(m => `<option value="${m.id}"${m.id === selected ? ' selected' : ''}>${esc(m.name)}${m.live ? '' : ' (pre-computed)'}</option>`).join('')}</select>`;
}
export function compareShell(cmp, {playing, speed, busy, stale, tEnd, exercise}) {
  const anySlow = !modeById(cmp.a).live || !modeById(cmp.b).live;
  return `<section class="panel setup">
    <h2 class="step"><span>1</span>Situation</h2>${situationCards(cmp, {lockedTo: anySlow ? STANDARD_SITUATION : null, name: 'csituation'})}
    <h2 class="step"><span>2</span>Two ways of working</h2>
    <div class="vs"><label>Mode A${modeSelect('cmp-a', cmp.a)}<small>${esc(modeById(cmp.a).line)}</small></label><span class="vs-word">vs</span>
      <label>Mode B${modeSelect('cmp-b', cmp.b)}<small>${esc(modeById(cmp.b).line)}</small></label></div>
    ${anySlow ? `<p class="slow-note">${esc(SLOW_NOTE)} Both modes therefore run on that situation.</p>` : ''}</section>
    ${transport({playing, speed, busy, stale, tEnd, exercise})}
    <div id="sim-error"></div>
    <section class="panel verdict-panel"><h2>Verdict</h2><p id="verdict" class="verdict">Press Start to run both modes.</p></section>
    <div class="compare-grid">${['a', 'b'].map(k => `<section class="panel side"><h2>${k.toUpperCase()}: ${esc(modeById(cmp[k]).name)}</h2><div id="body-${k}" class="body-wrap"></div><ul class="lights" id="lights-${k}"></ul><div class="bigs" id="bigs-${k}"></div></section>`).join('')}</div>
    <details class="more" id="more-charts"><summary>Show the charts</summary><div id="charts"></div></details>`;
}

// ---- About ------------------------------------------------------------------------------------------------------

// ---- Overview --------------------------------------------------------------------------------------------------
const OBS_WORDS = Object.freeze({paO2: 'blood oxygen', co2: 'blood CO₂', heartRate: 'heart rate', qMuscle: 'muscle blood flow', glucose: 'glucose',
  lactate: 'lactate', hydration: 'hydration', qKidney: 'kidney blood flow', temperature: 'core temperature', qSkin: 'skin blood flow'});
const ACT_WORDS = Object.freeze({ventilation: 'breathing', cardiac: 'cardiac support', insulin: 'insulin', glucagon: 'glucagon', retention: 'water retention',
  sweat: 'sweating', autonomicDrive: 'autonomic drive (no physical effect)'});
const FLOW_WORDS = Object.freeze({m: 'muscle', s: 'skin', k: 'kidney'});
export const agentRoles = () => AGENTS.map(a => ({id: a.id, name: AGENT_LABEL[a.id], senses: a.observes.map(o => OBS_WORDS[o] ?? o),
  acts: a.actions.map(x => ACT_WORDS[x] ?? x), flow: a.flow ? FLOW_WORDS[a.flow] : null}));

// Schematic: the heart's output minus fixed beds is the budget B, split between three requesting organs.
export function budgetDiagram() {
  const flows = [['muscle', 'Cardiovascular agent', '#167447'], ['skin', 'Nervous agent', '#b08a3e'], ['kidney', 'Renal agent', '#387f9a']];
  const req = flows.map(([f, who, c], i) => {
    const y = 40 + i * 70;
    return `<g><rect x="430" y="${y}" width="200" height="50" rx="8" fill="#fff" stroke="${c}" stroke-width="2"/><text x="530" y="${y + 21}" text-anchor="middle" class="d-strong">${esc(f)} flow</text><text x="530" y="${y + 38}" text-anchor="middle">requested by ${esc(who.replace(' agent', ''))}</text>
      <path d="M330 ${115 + (i - 1) * 18} C380 ${115 + (i - 1) * 18} 380 ${y + 25} 428 ${y + 25}" fill="none" stroke="${c}" stroke-width="3" marker-end="url(#d-arrow)"/></g>`;
  }).join('');
  return `<svg class="diagram" viewBox="0 0 650 300" role="img" aria-label="Blood-flow budget: the heart's output, minus brain, heart muscle and gut flow, is shared by muscle, skin and kidney">
  <defs><marker id="d-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10Z" fill="#6b7c73"/></marker></defs>
  <rect x="20" y="85" width="120" height="60" rx="8" fill="#edf5ee" stroke="#167447" stroke-width="2"/><text x="80" y="111" text-anchor="middle" class="d-strong">Heart</text><text x="80" y="128" text-anchor="middle">cardiac output CO</text>
  <path d="M142 115 L208 115" stroke="#6b7c73" stroke-width="3" marker-end="url(#d-arrow)"/>
  <rect x="210" y="70" width="120" height="90" rx="8" fill="#fff" stroke="#203d31" stroke-width="2" stroke-dasharray="6 4"/><text x="270" y="104" text-anchor="middle" class="d-strong">Budget B</text><text x="270" y="121" text-anchor="middle">shared, limited</text><text x="270" y="138" text-anchor="middle">ΣQ ≤ B</text>
  <path d="M80 147 L80 215" stroke="#8a978f" stroke-width="2" marker-end="url(#d-arrow)"/><rect x="10" y="218" width="150" height="46" rx="8" fill="#f5f7f5" stroke="#cbd9d0"/><text x="85" y="237" text-anchor="middle">brain, heart muscle, gut</text><text x="85" y="253" text-anchor="middle">(taken first)</text>
  ${req}
  <rect x="190" y="235" width="220" height="44" rx="8" fill="#f5f7f5" stroke="#cbd9d0"/><text x="300" y="254" text-anchor="middle">Respiratory and metabolic agents</text><text x="300" y="270" text-anchor="middle">request no blood flow</text>
  </svg>`;
}


export function aboutPage() {
  const roles = agentRoles().map(r => `<div class="agent-card"><h3>${esc(r.name)}</h3><p><b>Senses</b> ${esc(r.senses.join(', '))}</p><p><b>Acts on</b> ${esc(r.acts.join(', '))}</p><p><b>Blood flow</b> ${r.flow ? `requests ${esc(r.flow)} flow` : 'requests none'}</p></div>`).join('');
  const modes = MODES.map(m => `<li>${ICONS[m.id]}<div><b>${esc(m.name)}</b> — ${esc(m.line)}${m.live ? '' : ' <em class="pre">pre-computed</em>'}</div></li>`).join('');
  const steps = [
    ['simulate', 'Pick a situation and a mode, press Start, and watch the body and the “What’s happening” panel.'],
    ['simulate', 'Change exercise, intensity, weather or drinking and press Start again.'],
    ['compare', 'Run two modes side by side and read the verdict.'],
    ['glossary', 'Look up a term (or hover over a dotted-underlined word). The “Under the hood” pages show the details.'],
  ].map(([id, t]) => `<li><a href="${href(id)}">${esc(PAGES.find(p => p.id === id).title)}</a> — ${esc(t)}</li>`).join('');
  return panel('What this project is', `<p>Five software agents each look after one organ system of a simulated adult exercising in the heat. They sense only part of the body, may talk to each other, and must share one limited resource: the blood the heart can pump. Muscles need blood for oxygen, skin needs blood to lose heat, and kidneys need a minimum flow — together they cannot all get what they want.</p>`) +
    panel('Research question', `<p class="question">When organ agents share a limited blood-flow budget during exercise in the heat, how much do communication, negotiation, planning ahead and reasoning about uncertainty improve safety compared with organs that act on their own?</p>`) +
    panel('The six modes', `<ul class="mode-list">${modes}</ul><p class="mapping">In the original proposal’s terms: <b>Independent</b> is the independent configuration, <b>Communicating</b> the communicating configuration and <b>Cooperating</b> the cooperating configuration; Passive is the no-control baseline, and Predictive and Knowledge-aware extend Cooperating.</p>`) +
    panel('The shared blood budget', `<div class="diagram-wrap">${budgetDiagram()}</div><p>The ${withTerms('[[budget|blood budget]]')} is what the heart pumps minus what the brain, heart muscle and gut take first. When muscle, skin and kidney together ask for more, someone must give way; how that conflict is resolved is what the modes differ in.</p>`) +
    panel('The five organ agents', `<div class="agent-grid">${roles}</div>`) +
    panel('How to use this app', `<ol class="steps">${steps}</ol>`) +
    '<p class="disclaimer">Educational model. Thresholds, gains and parameters are model assumptions or simplified literature values; nothing here is a clinical claim.</p>';
}

// ---- Model sheet -----------------------------------------------------------------------------------------------
const FLOW_NAMES = {m: 'muscle', s: 'skin', k: 'kidney'};
export function formatParam(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(4)));
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => `${FLOW_NAMES[k] ?? k} ${formatParam(x)}`).join(' · ');
  return String(v);
}
const sourceText = meta => [...meta.sources.map(k => REFERENCES[k].label), ...(meta.note ? [meta.note] : [])].join('; ') || '–';
export function modelPage(params = PARAMS, specs = SPECS) {
  const all = [...Object.entries(PARAM_META).map(([k, meta]) => ({key: k, meta, value: params[k]})), ...Object.entries(SPEC_META).map(([k, meta]) => ({key: k, meta, value: specs[k]}))];
  const counts = PARAM_CLASSES.map(c => `<span class="class-chip class-${c}">${esc(CLASS_LABEL[c])} <b>${all.filter(e => e.meta.cls === c).length}</b></span>`).join('');
  const groups = GROUPS.map(g => {
    const rows = all.filter(e => e.meta.group === g.id).map(e => `<tr><td>${esc(e.meta.symbol)}</td><td class="num">${esc(formatParam(e.value))}</td><td>${esc(e.meta.unit)}</td><td><span class="class-chip class-${e.meta.cls}">${esc(CLASS_LABEL[e.meta.cls])}</span></td><td>${esc(sourceText(e.meta))}</td></tr>`).join('');
    return `<section class="panel model-group" id="model-${g.id}"><h2>${esc(g.title)}</h2><pre class="equations">${EQUATIONS[g.id].map(esc).join('\n')}</pre>${rows ? `<div class="table-wrap"><table><thead><tr><th>Parameter</th><th>Value</th><th>Unit</th><th>Class</th><th>Source / note</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}</section>`;
  }).join('');
  const toc = `<nav class="toc" aria-label="Subsystems">${GROUPS.map(g => `<a href="#/model" data-target="model-${g.id}">${esc(g.title)}</a>`).join('')}</nav>`;
  return `<section class="panel"><p>Values are read live from the model code. Classes: <b>literature-sourced</b> values come from the references below (used in a reduced-order model, so still not validated); <b>assumptions</b> have no source; <b>inherited</b> values were carried over from an earlier version of the model; <b>design thresholds</b> define the safety rules.</p><div class="class-summary">${counts}</div>${toc}</section>` +
    groups + panel('References', `<ul class="refs">${Object.values(REFERENCES).map(r => `<li>${esc(r.label)}</li>`).join('')}</ul>`);
}
