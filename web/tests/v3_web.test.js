// Milestone V: v3 web views — demo set, study_01 copies, view availability per rung, live-worker options.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {DEMO_DIR, STUDY_SRC, STUDY_COPY, DEMO_RUNGS, DEMO_SPEC, demoFile, studyFiles, runDemo, copyStudy, writeIndex} from '../v3/tools/v_demo.js';
import {VIEWS, resultsView, figureRefs, parseMarkdown} from '../v3/ui/views.js';
import {VIEW_FORMAT} from '../v3/ui/pack.js';
import {liveOptions, LIVE_RUNGS} from '../v3/ui/worker.js';
import {SPEC_LABELS, relabelText} from '../v3/ui/labels.js';

const index = JSON.parse(readFileSync(join(DEMO_DIR, 'index.json'), 'utf8'));
const demos = Object.fromEntries(DEMO_RUNGS.map(r => [r, JSON.parse(readFileSync(join(DEMO_DIR, demoFile(r)), 'utf8'))]));

test('demo index lists one run per rung; files match their hash, size and configuration', () => {
  assert.deepEqual(index.runs.map(r => r.rung), DEMO_RUNGS);
  assert.deepEqual(index.spec, {...DEMO_SPEC});
  for (const e of index.runs) {
    const text = readFileSync(join(DEMO_DIR, e.file), 'utf8'), d = JSON.parse(text);
    assert.equal(e.file, demoFile(e.rung));
    assert.equal(Buffer.byteLength(text), e.bytes); assert.equal(createHash('sha256').update(text).digest('hex'), e.sha256);
    assert.equal(d.format, VIEW_FORMAT); assert.equal(d.demo, true);
    assert.equal(d.scenario, 'headline_mc'); assert.equal(d.config.scenario, e.scenario);
    assert.equal(d.config.controller, e.rung); assert.equal(d.config.seed, 1); assert.equal(e.seed, 1);
    assert.equal(d.config.allocator, e.allocator); assert.equal(d.config.budgetMargin, e.budgetMargin);
    // Consensus (and hence a topology) runs from R2 on; it is 'full' there.
    assert.equal(d.config.topology ?? null, e.topology);
    if (['R2', 'R3', 'R4'].includes(e.rung)) assert.equal(e.topology, 'full');
    assert.deepEqual(d.recordingOptions, {admmPrice: true, mpcPlans: true, knowledge: true});
    assert.equal(d.trajectoryResolutionSeconds, 5); assert.equal(d.trajectory.t.length, 901); assert.equal(d.trajectory.t.at(-1), 4500);
  }
});

test('demo set keeps the expected size (≤ 8 MB in total)', () => {
  const total = index.runs.reduce((s, r) => s + r.bytes, 0);
  assert.ok(total < 8e6, `demo runs ${total} bytes`);
});

test('study_01 copies are byte-identical to results/v3/study_01 and cover every referenced figure', () => {
  assert.deepEqual(index.study.files, studyFiles());
  for (const f of studyFiles()) {
    const a = readFileSync(join(STUDY_SRC, f)), b = readFileSync(join(STUDY_COPY, f));
    assert.ok(a.equals(b), `${f} drifted from results/v3/study_01`);
  }
  const md = readFileSync(join(STUDY_COPY, 'summary.md'), 'utf8');
  for (const src of figureRefs(md)) assert.ok(existsSync(join(STUDY_COPY, src)), src);
});

test('demo script refuses to overwrite existing files', () => {
  assert.throws(() => runDemo('R0'), /Refusing to overwrite/);
  assert.throws(() => writeIndex(), /Refusing to overwrite/);
  assert.throws(() => copyStudy(), /Refusing to overwrite/);
});

test('every view renders on every demo rung; unavailable views say so (no NaN / undefined in output)', () => {
  const expectNA = {R0: ['estimation', 'negotiation', 'planning', 'knowledge'], R1: ['estimation', 'negotiation', 'planning', 'knowledge'], R2: ['planning'], R3: [], R4: []};
  for (const r of DEMO_RUNGS) {
    for (const [name, view] of Object.entries(VIEWS)) {
      for (const ui of [{}, {estAgent: 'nervous', planAgent: 'nervous', kAgent: 'renal', planIndex: 0}, {planAgent: 'renal', planIndex: 1e9}]) {
        const html = view(demos[r], ui);
        assert.equal(html.includes('data-v3-na'), expectNA[r].includes(name), `${r} ${name} availability`);
        if (expectNA[r].includes(name)) assert.match(html, /not available in the .+ mode/);
        assert.doesNotMatch(html, /NaN|undefined/, `${r} ${name}`);
      }
    }
  }
});

test('views read their numbers from the run: STL table, λ₂ and slack values', () => {
  const r4 = demos.R4;
  const safety = VIEWS.safety(r4);
  for (const s of ['S1', 'S2', 'S3', 'S5']) assert.ok(safety.includes(`<td>${SPEC_LABELS[s]}</td>`) && safety.includes(`<td>${r4.metrics.violationSeconds[s]}</td>`));
  const est = VIEWS.estimation(r4, {});
  assert.match(est, /<td>Fully connected<\/td><td>5\.000<\/td><td>1\.000<\/td>/); // λ₂(L) of K5 = 5, spectral gap of W = 1 (M3 known answers)
  const plan = VIEWS.planning(r4, {planAgent: 'nervous', planIndex: 0});
  assert.match(plan, /S2: T ≤ 39 °C/);
  const neg = VIEWS.negotiation(r4);
  assert.match(neg, new RegExp(`<td>${r4.metrics.allocation.calls}</td>`));
  const know = VIEWS.knowledge(r4, {});
  assert.match(know, /info_request \d+/);
});

test('results view renders summary tables and inlines the figures', () => {
  const md = readFileSync(join(STUDY_COPY, 'summary.md'), 'utf8');
  const svgs = Object.fromEntries(figureRefs(md).map(s => [s, readFileSync(join(STUDY_COPY, s), 'utf8')]));
  const html = resultsView(md, svgs);
  for (const h of ['Communication graph and estimation accuracy', 'Splitting the budget', 'Controller comparison', 'Knowledge: the cost of not knowing', 'Exercise in heat, no drinking']) assert.ok(html.includes(h), h);
  assert.equal((html.match(/<figure/g) ?? []).length, figureRefs(md).length);
  assert.ok((html.match(/<table>/g) ?? []).length >= 10);
  // A table row is copied verbatim from the summary (no recomputation); only the controller label is relabelled.
  const row = md.split('\n').find(l => l.startsWith('| R3 DMPC-STL | 10 |'));
  const cells = row.split('|').slice(1, -1).map(c => c.trim());
  assert.equal(relabelText(cells[0]), 'Predictive');
  assert.ok(html.includes(`<tr>${cells.map(c => `<td>${relabelText(c)}</td>`).join('')}</tr>`), 'row copied verbatim');
  for (const c of cells.slice(1)) assert.equal(relabelText(c), c, 'numbers are not touched');
  assert.match(resultsView(null), /Loading/);
});

test('markdown parser: headings, tables, images, paragraphs', () => {
  const b = parseMarkdown('# T\n\npara one\ncontinued\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![Fig](figures/x.svg)\n## U');
  assert.deepEqual(b.map(x => x.type), ['heading', 'paragraph', 'table', 'image', 'heading']);
  assert.equal(b[1].text, 'para one continued'); assert.deepEqual(b[2].head, ['a', 'b']); assert.deepEqual(b[2].rows, [['1', '2']]);
  assert.equal(b[3].src, 'figures/x.svg'); assert.equal(b[4].level, 2);
});

test('live worker options: R0–R2 only; topology and margin passed for R2 only; recording on', () => {
  assert.deepEqual(LIVE_RUNGS, ['R0', 'R1', 'R2']);
  assert.throws(() => liveOptions({scenario: 'headline_mc', controller: 'R3', seed: 1}), /R0–R2 only/);
  assert.throws(() => liveOptions({scenario: 'headline_mc', controller: 'R1', seed: 0}), /Seed/);
  assert.deepEqual(liveOptions({scenario: 'heat_only', controller: 'R1', seed: 2, topology: 'ring', budgetMargin: 'sigma'}),
    {scenario: 'heat_only', controller: 'R1', seed: 2, record: {admmPrice: true, knowledge: true}});
  assert.deepEqual(liveOptions({scenario: 'heat_only', controller: 'R2', seed: 2, topology: 'ring', budgetMargin: 'none'}),
    {scenario: 'heat_only', controller: 'R2', seed: 2, record: {admmPrice: true, knowledge: true}, topology: 'ring', budgetMargin: 'none'});
});

