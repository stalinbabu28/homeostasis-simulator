// Milestone UI (redesign): main pages + 'Under the hood' pages under '#/<id>' (Decision 51; UI test changes approved).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {PAGES, NAV_GROUPS, DEFAULT_PAGE, ALIASES, pageFromHash, pageById, href, navLinks} from '../v3/ui/routes.js';
import {withTerms, GLOSSARY} from '../v3/ui/glossary.js';
import {VIEWS} from '../v3/ui/views.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('page map: main pages first, then the under-the-hood pages, each with a title and a plain-language intro', () => {
  assert.deepEqual(PAGES.map(p => p.id), ['simulate', 'compare', 'about', 'safety', 'estimation', 'negotiation', 'planning', 'knowledge', 'results', 'model', 'glossary']);
  assert.deepEqual(PAGES.filter(p => p.group === 'main').map(p => p.id), ['simulate', 'compare', 'about']);
  // Glossary markers in intros resolve to known terms.
  for (const p of PAGES) for (const m of p.intro.matchAll(/\[\[([a-zA-Z0-9]+)/g)) assert.ok(GLOSSARY.some(g => g.id === m[1]), `${p.id}: ${m[1]}`);
  assert.match(withTerms('the [[budget|blood budget]] & [[mpc]]'), /^the <a class="term" href="#\/glossary" data-term="budget" title="[^"]+">blood budget<\/a> &amp; <a class="term"[^>]*>MPC \(planning ahead\)<\/a>$/);
  for (const p of PAGES) {
    assert.ok(p.title && p.intro.length > 40, p.id);
    assert.ok(NAV_GROUPS.some(g => g.id === p.group), p.id);
    if (p.view) assert.equal(typeof VIEWS[p.view], 'function', `${p.id} → ${p.view}`);
  }
  assert.deepEqual(PAGES.filter(p => p.view).map(p => p.view), ['safety', 'estimation', 'negotiation', 'planning', 'knowledge']);
});

test('routes: #/<id> resolves; old names are aliased; empty and unknown hashes fall back to Simulate', () => {
  assert.equal(DEFAULT_PAGE, 'simulate');
  assert.deepEqual({...ALIASES}, {overview: 'about', simulation: 'simulate', circulation: 'simulate'});
  for (const [from, to] of Object.entries(ALIASES)) assert.equal(pageFromHash(`#/${from}`).id, to);
  for (const p of PAGES) {
    assert.equal(href(p.id), `#/${p.id}`);
    for (const h of [`#/${p.id}`, `#${p.id}`, `/${p.id}`, p.id, `#/${p.id}/`]) assert.equal(pageFromHash(h).id, p.id, h);
  }
  for (const h of ['', '#', '#/', undefined, null, '#/bogus', '#v3/body', '#/v3/safety', '#system/renal', '#methods']) assert.equal(pageFromHash(h).id, 'simulate', String(h));
  assert.equal(pageById('nope'), null);
});

test('index.html sidebar links every page once, grouped as in NAV_GROUPS, and loads one stylesheet and app.js', () => {
  for (const p of PAGES) assert.equal(html.split(`href="#/${p.id}"`).length - 1, p.id === 'simulate' ? 2 : 1, p.id); // simulate: brand + nav
  const links = [...html.matchAll(/<nav[^>]*>([\s\S]*?)<\/nav>/g)].flatMap(m => [...m[1].matchAll(/href="#\/(\w+)"/g)].map(x => x[1]));
  assert.deepEqual(links, PAGES.map(p => p.id));
  for (const g of NAV_GROUPS) assert.ok(html.includes(`<div class="nav-label">${g.label}</div>`), g.label);
  assert.deepEqual([...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(m => m[1]), ['styles.css']);
  assert.match(html, /<script type="module" src="app\.js"><\/script>/);
  // Inline SVG favicon: no request for /favicon.ico.
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,%3Csvg[^"]+%3C\/svg%3E">/);
  // The generated nav (navLinks) and the static sidebar agree.
  const gen = [...navLinks('safety').matchAll(/href="#\/(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(gen, links);
  assert.match(navLinks('safety'), /href="#\/safety" class="active" aria-current="page"/);
});

test('app.js: hash navigation resets scroll before rendering and resolves routes through the page map', () => {
  assert.match(app, /hashchange', \(\) => \{ window\.scrollTo\(0, 0\); show\(\); \}/);
  assert.match(app, /pageFromHash\(location\.hash\)/);
  assert.match(app, /import \{render\} from '\.\/v3\/ui\/app_ui\.js'/);
});

test('removed UI-only files stay removed and nothing in the app imports them', () => {
  for (const f of ['../visualization/navigation.js', '../visualization/run-controls.js', '../experiments/worker.js', '../v3/ui/sections.js', '../v3/ui/v3.css', '../v3/ui/app_v3.js'])
    assert.equal(existsSync(new URL(f, import.meta.url)), false, f);
  for (const f of ['../app.js', '../v3/ui/app_ui.js', '../v3/ui/pages.js', '../v3/ui/views.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /navigation\.js|run-controls\.js|sections\.js|app_v3\.js|simulator\.js/, f);
  }
});
