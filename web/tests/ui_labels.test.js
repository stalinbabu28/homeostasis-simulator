// Milestone UI: no visible UI string carries a version label, milestone name, controller code or study id.
// Renders every page with every saved run (and several UI states) and scans the visible text: text nodes plus the
// title / aria-label / alt / placeholder attributes. ids, classes and file names are not visible and not scanned.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DEMO_DIR, STUDY_COPY, DEMO_RUNGS, demoFile} from '../v3/tools/v_demo.js';
import {VIEWS, resultsView, figureRefs, runSummary} from '../v3/ui/views.js';
import {PAGES, navLinks, pageById} from '../v3/ui/routes.js';
import {pageHeader, aboutPage, simulateShell, compareShell, modelPage, mathsSnippet} from '../v3/ui/pages.js';
import {glossaryPage, GLOSSARY} from '../v3/ui/glossary.js';
import {MODES, SITUATIONS} from '../v3/ui/modes.js';
import {narrate} from '../v3/ui/narration.js';
import {bodySvg, statusLights, bigNumbers} from '../v3/ui/bodyview.js';
import {verdict} from '../v3/ui/verdict.js';
import {CONTROLLERS, SCENARIO_LABELS, SCENARIO_ORDER, relabelText, relabelSvg, controllerName} from '../v3/ui/labels.js';
import {SCENARIO_NAMES} from '../v3/core/contract.js';

const FORBIDDEN = /v2\.1|\bv3\b|\bV3\b|\bR[0-4]\b|study_01|\bM[0-9]+\b/;
const ENGINE_IDS = /\b(headline_mc\w*|exercise_heat_dehydration|exercise_only|heat_only|original_sym)\b/;

export function visibleText(html) {
  const attrs = [...html.matchAll(/\s(?:title|aria-label|alt|placeholder)="([^"]*)"/g)].map(m => m[1]);
  const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, '\n');
  return [...text.split('\n'), ...attrs].map(s => s.trim()).filter(Boolean);
}
const check = (where, html) => {
  for (const s of visibleText(html)) {
    assert.doesNotMatch(s, FORBIDDEN, `${where}: "${s.slice(0, 120)}"`);
    assert.doesNotMatch(s, ENGINE_IDS, `${where}: engine id in "${s.slice(0, 120)}"`);
  }
};

const demos = Object.fromEntries(DEMO_RUNGS.map(r => [r, JSON.parse(readFileSync(join(DEMO_DIR, demoFile(r)), 'utf8'))]));
const index = JSON.parse(readFileSync(join(DEMO_DIR, 'index.json'), 'utf8'));

test('the scanner catches what it should (sanity)', () => {
  for (const bad of ['<p>v3 results</p>', '<h1>HomeoSim V3</h1>', '<td>R2</td>', '<a title="v2.1 page">x</a>', '<span>study_01</span>', '<b>M7 final</b>', '<svg aria-label="R4 run"></svg>'])
    assert.throws(() => check('sample', bad), bad);
  assert.doesNotThrow(() => check('sample', '<div id="v3-est-agent" class="v3-strip" data-v3-na="1"><img src="headline_mc_R0.json">ok</div>'));
});

test('index.html and the sidebar contain no version labels', () => {
  check('index.html', readFileSync(new URL('../index.html', import.meta.url), 'utf8'));
  for (const p of PAGES) { check(`nav ${p.id}`, navLinks(p.id)); check(`header ${p.id}`, pageHeader(p)); }
  check('document titles', PAGES.map(p => `<title>${p.title} · Homeostasis Simulator</title>`).join(''));
});

test('main screen, compare, about, glossary and model pages contain no version labels', () => {
  check('about', aboutPage()); check('model', modelPage()); check('glossary', glossaryPage()); check('maths', mathsSnippet());
  for (const g of GLOSSARY) check(`glossary ${g.id}`, `<p>${g.term} ${g.def}</p>`);
  const adv = {seed: 3, topology: 'ring', budgetMargin: 'sigma'};
  for (const m of MODES) for (const sit of SITUATIONS) for (const busy of [false, true]) {
    const sel = {settings: {...sit.settings}, mode: m.id, adv};
    check(`simulate ${m.id} ${sit.id}`, simulateShell(sel, {playing: busy, speed: 60, busy, stale: !busy, tEnd: 4500, exercise: {start: 300, end: 3900}}));
  }
  for (const a of MODES) for (const b of MODES) check(`compare ${a.id} ${b.id}`, compareShell({settings: {...SITUATIONS[0].settings}, a: a.id, b: b.id}, {playing: false, speed: 60, busy: false, stale: false, tEnd: 0, exercise: null}));
});

test('every analysis view, run summary and snapshot is clean for every saved run', () => {
  for (const r of DEMO_RUNGS) {
    const run = demos[r];
    check(`${r} summary`, runSummary(run));
    check(`${r} narration`, narrate(run).map(e => `<li>${e.text}</li>`).join(''));
    for (const i of [0, 60, 200, 500, run.trajectory.t.length - 1]) check(`${r} body ${i}`, bodySvg(run, i) + statusLights(run, i) + bigNumbers(run, i));
    for (const o of DEMO_RUNGS) check(`${r} vs ${o} verdict`, `<p>${verdict(run, demos[o], 'A', 'B').text}</p>`);
    for (const p of PAGES.filter(p => p.view)) for (const ui of [{}, {estAgent: 'nervous', planAgent: 'nervous', kAgent: 'renal', planIndex: 0}, {planAgent: 'renal', planIndex: 1e9}])
      check(`${r} ${p.id}`, VIEWS[p.view](run, ui));
  }
  // Knowledge strips: full organ names in the label column (the short form only as a CSS-switched narrow-screen label).
  const know = VIEWS.knowledge(demos.R4, {});
  for (const name of ['Respiratory', 'Cardiovascular', 'Metabolic', 'Renal', 'Nervous']) assert.ok(know.includes(`<span class="k-full">${name}</span>`), name);
  assert.doesNotMatch(know, /<svg class="chart v3-strip"[^>]*>(?:(?!<\/svg>)[\s\S])*<text/, 'no in-SVG strip labels');
  // A live (non-demo) run summary uses the other badge text.
  check('live summary', runSummary({...demos.R2, demo: undefined}));
});

test('results page: tables, prose and inlined study figures are relabelled', () => {
  const md = readFileSync(join(STUDY_COPY, 'summary.md'), 'utf8');
  const svgs = Object.fromEntries(figureRefs(md).map(s => [s, readFileSync(join(STUDY_COPY, s), 'utf8')]));
  const html = resultsView(md, svgs);
  check('results', html);
  assert.doesNotMatch(html, /<td>(ring|full|independent|admm|centralized_\w+|sigma)<\/td>/, 'engine ids in table cells');
  assert.ok(html.includes('<td>Fully connected</td>') && html.includes('<td>Central solver, estimated budget</td>'));
  // Graph names inside sentences use the same names as the tables.
  const prose = [...html.matchAll(/<(p|li)>([\s\S]*?)<\/\1>/g)].map(m => m[2].replace(/<[^>]+>/g, '')).join('\n');
  assert.doesNotMatch(prose, /\b[Oo]n (full|ring)\b|\((full|ring), |\| (full|ring): |\boriginal_sym\b|All-to-all|Sparse \(original links\)/, 'graph ids in sentences');
  for (const s of ['on the fully connected graph', 'on the ring graph', 'on the original sparse graph', '(fully connected, ring and original sparse graphs)', '| Ring graph: none | Fully connected graph: none'])
    assert.ok(prose.includes(s), s);
  assert.equal(relabelText('lasts 1 s on full, 2 s on ring and 3 s on original_sym'), 'lasts 1 s on the fully connected graph, 2 s on the ring graph and 3 s on the original sparse graph');
  check('results loading', resultsView(null));
  // Figures keep their drawing: only text nodes change, and every <text> element survives.
  for (const [src, svg] of Object.entries(svgs)) {
    const out = relabelSvg(svg);
    assert.equal((out.match(/<text/g) ?? []).length, (svg.match(/<text/g) ?? []).length, src);
    assert.equal(out.replace(/>[^<>]*</g, '><'), svg.replace(/>[^<>]*</g, '><'), `${src}: markup changed`);
  }
});

test('plain mode and scenario names', () => {
  assert.deepEqual(CONTROLLERS.map(c => c.name), ['Passive', 'Independent', 'Cooperating', 'Predictive', 'Knowledge-aware']);
  assert.deepEqual(MODES.map(m => m.name), ['Passive', 'Independent', 'Communicating', 'Cooperating', 'Predictive', 'Knowledge-aware']);
  assert.deepEqual(CONTROLLERS.filter(c => c.live).map(c => c.id), ['R0', 'R1', 'R2']);
  assert.deepEqual(SCENARIO_LABELS, {headline_mc: 'Exercise in heat, no drinking', headline_mc_drink50: 'Exercise in heat, 50% fluid replacement',
    exercise_only: 'Exercise, temperate', heat_only: 'Heat at rest', exercise_heat_dehydration: 'Exercise in heat, dehydrated start'});
  assert.deepEqual([...SCENARIO_ORDER].sort(), [...SCENARIO_NAMES].sort());
  assert.equal(relabelText('R3 DMPC-STL vs R4 guard+query on headline_mc_drink50'), `${controllerName('R3')} vs ${controllerName('R4')} on Exercise in heat, 50% fluid replacement`);
  assert.equal(relabelText('R0 passive', {short: true}), 'Passive');
  assert.equal(relabelText('S1 s 3738.4 ± 0.4'), 'S1 s 3738.4 ± 0.4');
  assert.ok(pageById('results'));
});
