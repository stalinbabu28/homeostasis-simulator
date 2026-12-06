// Milestone UI: parameter metadata for the Model page (web/v3/core/param_meta.js) covers every parameter and
// threshold, uses only the four classes, and cites only entries of the contract's References list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PARAM_DEFAULTS, PARAMS, SPECS} from '../v3/core/contract.js';
import {PARAM_META, SPEC_META, PARAM_CLASSES, CLASS_LABEL, REFERENCES, GROUPS, EQUATIONS} from '../v3/core/param_meta.js';
import {modelPage, formatParam} from '../v3/ui/pages.js';

const contract = readFileSync(new URL('../../docs/V3_MODEL_CONTRACT.md', import.meta.url), 'utf8');
const refLines = contract.slice(contract.indexOf('## References')).split('\n').filter(l => l.startsWith('- '));
const allMeta = {...PARAM_META, ...SPEC_META};

test('every PARAM_DEFAULTS and SPECS key has metadata, and no metadata key is stale', () => {
  assert.deepEqual(Object.keys(PARAM_META).sort(), Object.keys(PARAM_DEFAULTS).sort());
  assert.deepEqual(Object.keys(SPEC_META).sort(), Object.keys(SPECS).sort());
});

test('classes, groups and units are well-formed; metadata holds no values', () => {
  assert.deepEqual(PARAM_CLASSES, ['literature', 'assumption', 'inherited', 'design']);
  for (const c of PARAM_CLASSES) assert.ok(CLASS_LABEL[c]);
  const groups = new Set(GROUPS.map(g => g.id));
  for (const g of GROUPS) assert.ok(Array.isArray(EQUATIONS[g.id]) && EQUATIONS[g.id].length > 0, g.id);
  for (const [k, m] of Object.entries(allMeta)) {
    assert.ok(PARAM_CLASSES.includes(m.cls), `${k}: class ${m.cls}`);
    assert.ok(groups.has(m.group), `${k}: group ${m.group}`);
    assert.ok(m.symbol && m.unit, `${k}: symbol/unit`);
    assert.ok(!('value' in m), `${k}: metadata must not hold a value`);
  }
  for (const k of Object.keys(SPEC_META)) assert.equal(SPEC_META[k].cls, 'design', k);
});

test('sources: literature-sourced parameters cite ≥ 1 reference; every non-assumption source matches exactly one contract reference', () => {
  assert.ok(refLines.length >= 18, 'contract References list found');
  for (const [key, r] of Object.entries(REFERENCES)) {
    const hits = refLines.filter(l => l.includes(r.match));
    assert.equal(hits.length, 1, `reference ${key} ("${r.match}") must match exactly one References entry, got ${hits.length}`);
    assert.ok(r.label, key);
  }
  for (const [k, m] of Object.entries(allMeta)) {
    if (m.cls === 'literature') assert.ok(m.sources.length >= 1, `${k}: literature-sourced without a source`);
    for (const s of m.sources) assert.ok(REFERENCES[s], `${k}: unknown source ${s}`);
    if (m.cls === 'assumption') assert.equal(m.sources.length, 0, `${k}: an assumption has no source`);
  }
});

test('model page shows every parameter with its live value, class and source', () => {
  const html = modelPage();
  for (const [k, m] of Object.entries(PARAM_META)) {
    const row = `<tr><td>${m.symbol.replaceAll('&', '&amp;')}</td><td class="num">${formatParam(PARAMS[k])}</td>`;
    assert.ok(html.includes(row), `${k}: ${row}`);
  }
  for (const [k, m] of Object.entries(SPEC_META)) assert.ok(html.includes(`<td>${m.symbol}</td><td class="num">${formatParam(SPECS[k])}</td>`), k);
  for (const g of GROUPS) assert.ok(html.includes(`id="model-${g.id}"`), g.id);
  // Values follow PARAMS (an override would show up), not a copy.
  assert.match(modelPage({...PARAMS, kT: 12.5}), /<td>k_T<\/td><td class="num">12\.5<\/td>/);
  assert.equal(formatParam({m: 0.3, s: 0.1, k: 0.3}), 'muscle 0.3 · skin 0.1 · kidney 0.3');
  assert.equal(formatParam(87.08333333), '87.08');
});
