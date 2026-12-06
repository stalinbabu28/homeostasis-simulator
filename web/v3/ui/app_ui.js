// DOM controller: selections, computing runs (fast modes in a Web Worker, slow modes from saved runs) and playback.
// A run is computed in full first, then played back on a timeline; painting only touches the body view, lights,
// numbers, clock and narration. All rendering is done by the pure modules.
import {escapeHTML as esc} from '../../visualization/charts.js';
import {pageById, href} from './routes.js';
import {VIEWS, resultsView, figureRefs, runSummary, bodyView} from './views.js';
import {pageHeader, aboutPage, simulateShell, compareShell, modelPage, clockHMS} from './pages.js';
import {glossaryPage} from './glossary.js';
import {modeById, situationById, STANDARD_SITUATION, runOptions} from './modes.js';
import {narrate, indexAt} from './narration.js';
import {verdict} from './verdict.js';
import {explain} from './explain.js';
import {bodySvg, statusLights, bigNumbers} from './bodyview.js';
import {plot, key, COLORS} from './plot.js';

const base = new URL('../', import.meta.url); // web/v3/
const STD = () => ({...situationById(STANDARD_SITUATION).settings});
const ADV = () => ({seed: 1, topology: 'full', budgetMargin: 'sigma'});
const state = {
  sim: {settings: STD(), mode: 'cooperating', adv: ADV(), advOpen: false, run: null, key: null, busy: false, error: null},
  cmp: {settings: STD(), a: 'cooperating', b: 'predictive', runs: null, key: null, busy: false, error: null},
  play: {t: 0, playing: false, speed: 60, last: 0},
  index: null, cache: {}, ui: {}, study: null,
};
let container = null, currentPage = null, raf = null;
let explanation = '', explainRequest = null;
function clearExplanation() {
  explainRequest?.abort();
  explainRequest = null;
  explanation = '';
}

// ---- Computing runs ---------------------------------------------------------------------------------------------
async function loadIndex() {
  if (state.index) return state.index;
  const r = await fetch(new URL('demo/index.json', base)); if (!r.ok) throw new Error(`saved-run list: HTTP ${r.status}`);
  return (state.index = await r.json());
}
async function loadSaved(controller) {
  await loadIndex();
  const entry = state.index.runs.find(r => r.rung === controller); if (!entry) throw new Error('no saved run for this mode');
  if (!state.cache[entry.file]) { const r = await fetch(new URL(`demo/${entry.file}`, base)); if (!r.ok) throw new Error(`saved run: HTTP ${r.status}`); state.cache[entry.file] = await r.json(); }
  return state.cache[entry.file];
}
function computeLive(opts) {
  const k = JSON.stringify(opts); if (state.cache[k]) return Promise.resolve(state.cache[k]);
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('worker.js', import.meta.url), {type: 'module'});
    w.onmessage = ({data}) => { w.terminate(); if (data.error) reject(new Error(data.error)); else resolve(state.cache[k] = data.run); };
    w.onerror = e => { w.terminate(); reject(new Error(e.message ?? 'worker error')); };
    w.postMessage({opts});
  });
}
// A run for (mode, settings, adv): slow modes always use the saved standard run.
const runFor = (modeId, settings, adv) => (modeById(modeId).live ? computeLive(runOptions(modeId, settings, adv)) : loadSaved(modeById(modeId).controller));
const simKey = s => JSON.stringify([s.mode, s.settings, modeById(s.mode).live ? s.adv : null]);
const cmpKey = c => JSON.stringify([c.a, c.b, c.settings]);
const prepare = run => { if (run && !run._narration) Object.defineProperty(run, '_narration', {value: narrate(run), enumerable: false}); return run; };

async function computeSim() {
  const requestedKey = simKey(state.sim);
  clearExplanation();
  const s = state.sim; s.busy = true; s.error = null; stop(); refresh();
  try { s.run = prepare(await runFor(s.mode, s.settings, s.adv)); s.key = requestedKey; state.play.t = 0; }
  catch (e) { s.error = `Could not run this: ${e.message}`; }
  s.busy = false; refresh();
}
async function computeCmp() {
  const c = state.cmp; c.busy = true; c.error = null; stop(); refresh();
  try {
    const [a, b] = await Promise.all([runFor(c.a, c.settings, ADV()), runFor(c.b, c.settings, ADV())]);
    c.runs = {a: prepare(a), b: prepare(b)}; c.key = cmpKey(c); state.play.t = 0;
  } catch (e) { c.error = `Could not run this: ${e.message}`; }
  c.busy = false; refresh();
}
// The run behind the "Under the hood" pages: the Simulate run (computed with the defaults on first visit).
async function ensureSimRun() { if (!state.sim.run && !state.sim.busy) await computeSim(); }

// ---- Playback ---------------------------------------------------------------------------------------------------
const activeRuns = () => (currentPage === 'compare' ? (state.cmp.runs ? [['a', state.cmp.runs.a], ['b', state.cmp.runs.b]] : []) : currentPage === 'simulate' && state.sim.run ? [['a', state.sim.run]] : []);
const tEndOf = () => Math.max(0, ...activeRuns().map(([, r]) => r.trajectory.t.at(-1)));
const exerciseOf = run => (run?.scenarioInfo?.schedule ?? []).find(e => e.type === 'exercise') ?? null;
function stop() { state.play.playing = false; if (raf) cancelAnimationFrame(raf); raf = null; }
function loop(now) {
  const p = state.play, tEnd = tEndOf();
  const dt = Math.min(0.25, (now - p.last) / 1000); p.last = now;
  p.t = Math.min(tEnd, p.t + dt * p.speed);
  paint();
  if (p.t >= tEnd) { stop(); updateTransport(); return; }
  raf = requestAnimationFrame(loop);
}
function play() { const p = state.play; if (p.t >= tEndOf()) p.t = 0; p.playing = true; p.last = performance.now(); raf = requestAnimationFrame(loop); updateTransport(); }

// Flow motion follows wall-clock time while playing (still when paused or with reduced motion).
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function motion() {
  if (!state.play.playing || reduced()) return {phase: 0, pulse: 0.5};
  const ms = performance.now();
  return {phase: (ms / 30) % 36, pulse: (ms % 1200) / 1200};
}
function paint() {
  const $ = id => document.getElementById(id), t = state.play.t;
  if ($('tp-clock')) $('tp-clock').textContent = clockHMS(t);
  if ($('tp-scrub') && document.activeElement !== $('tp-scrub')) $('tp-scrub').value = String(Math.round(t));
  for (const [k, run] of activeRuns()) {
    const i = indexAt(run.trajectory.t, t);
    if ($(`body-${k}`)) $(`body-${k}`).innerHTML = bodySvg(run, i, {compact: currentPage === 'compare', ...motion()});
    if ($(`lights-${k}`)) $(`lights-${k}`).innerHTML = statusLights(run, i);
    if ($(`bigs-${k}`)) $(`bigs-${k}`).innerHTML = bigNumbers(run, i);
  }
  const list = $('narration');
  if (list) {
    let lastPast = null;
    for (const li of list.children) { const past = Number(li.dataset.t) <= t; li.classList.toggle('past', past); li.classList.remove('now'); if (past) lastPast = li; }
    if (lastPast) {
      lastPast.classList.add('now');
      const line = $('now-line'), text = lastPast.querySelector('.ev-text').textContent;
      if (line.textContent !== text) line.textContent = text;
      const top = lastPast.offsetTop - list.offsetTop - list.clientHeight / 2;
      if (Math.abs(list.scrollTop - top) > 40) list.scrollTop = Math.max(0, top);
    }
  }
}
function updateTransport() {
  const btn = document.getElementById('tp-play'); if (!btn) return;
  const ctx = currentPage === 'compare' ? state.cmp : state.sim;
  btn.disabled = ctx.busy; btn.textContent = ctx.busy ? 'Computing…' : state.play.playing ? '❚❚ Pause' : '▶ Start';
}

// ---- Rendering --------------------------------------------------------------------------------------------------
const errorBox = msg => (msg ? `<section class="panel notice-panel" role="alert"><p>${esc(msg)}</p></section>` : '');
function narrationList(run) {
  return run._narration.map(e => `<li data-t="${e.t}" class="ev ev-${e.tone}"><button type="button" class="ev-time" data-seek="${e.t}" aria-label="Jump to ${clockHMS(e.t)}">${clockHMS(e.t)}</button><span class="ev-text">${esc(e.text)}</span></li>`).join('');
}
function compareCharts(a, b, na, nb) {
  const series = (k, r) => r.trajectory[k].map(v => (v === null ? NaN : v));
  const fig = (title, k, unit, takeaway) => `<section class="panel"><div class="panel-header"><h3>${esc(title)}</h3></div><p class="takeaway">${esc(takeaway)}</p>${plot({series: [{t: a.trajectory.t, y: series(k, a), color: COLORS.blue}, {t: b.trajectory.t, y: series(k, b), color: COLORS.red}], unit, title})}${key([[COLORS.blue, `A: ${na}`], [COLORS.red, `B: ${nb}`]])}</section>`;
  return `<div class="chart-grid">${fig('Core temperature', 'temperature', '°C', 'Lower is safer; the limit is 39 °C.')}${fig('Muscle-oxygen margin', 'gO2', 'mL O₂/min', 'Below zero the muscles are short of oxygen.')}${fig('Kidney blood flow', 'qKidneyPhys', 'L/min', 'Below 0.6 L/min the kidneys are squeezed.')}${fig('Water lost', 'waterDeficit', 'L', 'Sweat lost minus what was drunk.')}</div>`;
}

function body(page) {
  const s = state.sim, c = state.cmp, p = state.play;
  if (page.id === 'simulate') {
    const stale = s.run && s.key !== simKey(s);
    const shell = simulateShell(s, {playing: p.playing, speed: p.speed, busy: s.busy, stale, tEnd: s.run?.trajectory.t.at(-1) ?? 0, exercise: exerciseOf(s.run)});
    return shell + (s.run && !s.busy && !stale && !s.error ? `<section class="panel"><button type="button" id="explain-run" ${explainRequest ? 'disabled' : ''}>Explain this run</button><p role="status">${esc(explanation)}</p></section>` : '');
  }
  if (page.id === 'compare') {
    const stale = c.runs && c.key !== cmpKey(c);
    return compareShell(c, {playing: p.playing, speed: p.speed, busy: c.busy, stale, tEnd: c.runs ? tEndOf() : 0, exercise: exerciseOf(c.runs?.a)});
  }
  if (page.id === 'about') return aboutPage();
  if (page.id === 'model') return modelPage();
  if (page.id === 'glossary') return glossaryPage();
  if (page.id === 'results') return state.study?.error ? errorBox(`Could not load the study results (${state.study.error}).`) : resultsView(state.study?.md ?? null, state.study?.svgs ?? {});
  // Under the hood: the Simulate run.
  if (s.error) return errorBox(s.error);
  if (!s.run) return '<section class="panel"><p class="empty" role="status">Computing the run…</p></section>';
  return `<div class="run-strip">${runSummary(s.run)}<a href="${href('simulate')}">Change run</a></div>` + VIEWS[page.view](s.run, state.ui);
}
function fillDynamic(page) {
  const $ = id => document.getElementById(id);
  if (page.id === 'simulate') {
    const s = state.sim;
    $('sim-error').innerHTML = errorBox(s.error);
    if (s.run) { $('narration').innerHTML = narrationList(s.run); $('charts').innerHTML = bodyView(s.run); }
    else $('body-a').innerHTML = `<p class="empty">${s.busy ? 'Computing…' : 'Press Start to run.'}</p>`;
  }
  if (page.id === 'compare') {
    const c = state.cmp;
    $('sim-error').innerHTML = errorBox(c.error);
    if (c.runs) {
      const na = modeById(c.a).name, nb = modeById(c.b).name;
      $('verdict').textContent = verdict(c.runs.a, c.runs.b, na, nb).text;
      $('charts').innerHTML = compareCharts(c.runs.a, c.runs.b, na, nb);
    }
  }
  paint();
}

function bind(page) {
  const $ = id => document.getElementById(id), s = state.sim, c = state.cmp;
  const changed = () => { clearExplanation(); stop(); refresh(); };
  if ($('explain-run')) $('explain-run').onclick = async () => {
    const request = new AbortController();
    explainRequest = request;
    explanation = 'Requesting explanation…';
    const pending = explain(s.run, request.signal);
    refresh();
    try {
      const answer = await pending;
      if (request === explainRequest) explanation = answer;
    } catch (error) {
      if (request === explainRequest) explanation = error.message;
    } finally {
      if (request === explainRequest) { explainRequest = null; refresh(); }
    }
  };
  // Simulate selections.
  for (const b of container.querySelectorAll('[data-situation]')) b.onclick = () => { s.settings = {...situationById(b.dataset.situation).settings}; changed(); };
  for (const b of container.querySelectorAll('[data-mode]')) b.onclick = () => { s.mode = b.dataset.mode; if (!modeById(s.mode).live) { s.settings = STD(); s.adv = ADV(); } changed(); };
  const setNum = (id, k, conv) => { if ($(id)) $(id).onchange = e => { s.settings[k] = conv(e.target.value); changed(); }; };
  setNum('set-duration', 'duration', Number); setNum('set-intensity', 'intensity', Number); setNum('set-weather', 'weather', String); setNum('set-drinking', 'drinking', Number);
  if ($('set-dehydrated')) $('set-dehydrated').onchange = e => { s.settings.dehydrated = e.target.checked; changed(); };
  if ($('adv-seed')) $('adv-seed').onchange = e => { const v = Number(e.target.value); if (Number.isInteger(v) && v >= 1) { s.adv.seed = v; s.error = null; } else s.error = 'Seed must be a whole number of at least 1.'; changed(); };
  if ($('adv-topology')) $('adv-topology').onchange = e => { s.adv.topology = e.target.value; changed(); };
  if ($('adv-margin')) $('adv-margin').onchange = e => { s.adv.budgetMargin = e.target.value; changed(); };
  const adv = container.querySelector('details.advanced'); if (adv) adv.ontoggle = () => { s.advOpen = adv.open; };
  // Compare selections.
  for (const b of container.querySelectorAll('[data-csituation]')) b.onclick = () => { c.settings = {...situationById(b.dataset.csituation).settings}; changed(); };
  for (const k of ['a', 'b']) if ($(`cmp-${k}`)) $(`cmp-${k}`).onchange = e => { c[k] = e.target.value; if (!modeById(c[k]).live) c.settings = STD(); changed(); };
  // Transport.
  if ($('tp-play')) $('tp-play').onclick = async () => {
    if (state.play.playing) { stop(); updateTransport(); return; }
    const ctx = page.id === 'compare' ? c : s, fresh = page.id === 'compare' ? c.runs && c.key === cmpKey(c) : s.run && s.key === simKey(s);
    if (!fresh) { await (page.id === 'compare' ? computeCmp() : computeSim()); if (ctx.error) return; }
    play();
  };
  if ($('tp-reset')) $('tp-reset').onclick = () => { stop(); state.play.t = 0; paint(); updateTransport(); };
  for (const b of container.querySelectorAll('[data-speed]')) b.onclick = () => { state.play.speed = Number(b.dataset.speed); for (const x of container.querySelectorAll('[data-speed]')) { x.classList.toggle('selected', x === b); x.setAttribute('aria-pressed', String(x === b)); } };
  if ($('tp-scrub')) $('tp-scrub').oninput = e => { stop(); state.play.t = Number(e.target.value); paint(); updateTransport(); };
  for (const b of container.querySelectorAll('[data-seek]')) b.onclick = () => { stop(); state.play.t = Number(b.dataset.seek); paint(); updateTransport(); };
  // Under-the-hood view controls.
  if ($('v3-est-agent')) $('v3-est-agent').onchange = e => { state.ui.estAgent = e.target.value; refresh(); };
  if ($('v3-k-agent')) $('v3-k-agent').onchange = e => { state.ui.kAgent = e.target.value; refresh(); };
  if ($('v3-plan-agent')) $('v3-plan-agent').onchange = e => { state.ui.planAgent = e.target.value; state.ui.planIndex = undefined; refresh(); };
  if ($('v3-plan-index')) $('v3-plan-index').oninput = e => { state.ui.planIndex = Number(e.target.value); refresh(); $('v3-plan-index')?.focus(); };
  for (const a of container.querySelectorAll('.toc a[data-target]')) a.onclick = e => { e.preventDefault(); document.getElementById(a.dataset.target)?.scrollIntoView({behavior: 'smooth'}); };
}

function refresh() { if (container && currentPage) render(currentPage, container); }
async function loadStudy() {
  if (state.study) return;
  state.study = {md: null, svgs: {}};
  try {
    const r = await fetch(new URL('demo/study_01/summary.md', base)); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const md = await r.text(), svgs = {};
    for (const src of figureRefs(md)) { const f = await fetch(new URL(`demo/study_01/${src}`, base)); if (f.ok) svgs[src] = await f.text(); }
    state.study = {md, svgs};
  } catch (e) { state.study = {md: null, svgs: {}, error: e.message}; }
  refresh();
}

// Render page `id` into `el`.
export function render(id, el) {
  if (currentPage !== id) { stop(); state.play.t = 0; }
  container = el; currentPage = id;
  const page = pageById(id);
  const open = el.querySelector('#more-charts')?.open;
  el.innerHTML = `<div class="page" data-page="${esc(page.id)}">${pageHeader(page)}${body(page)}</div>`;
  if (open && el.querySelector('#more-charts')) el.querySelector('#more-charts').open = true;
  bind(page);
  fillDynamic(page);
  updateTransport();
  if (page.id === 'results') loadStudy();
  if (page.view) ensureSimRun();
  // First visit to Simulate: compute the default run so the body is ready; the user presses Start to play.
  if (page.id === 'simulate' && !state.sim.run && !state.sim.busy && !state.sim.error) computeSim();
}
export const _state = state; // for debugging in the browser console
