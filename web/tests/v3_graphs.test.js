import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraph, laplacian, metropolisWeights, components, isConnected, lambda2, spectralGap, TOPOLOGY_EDGES} from '../v3/estimation/graphs.js';
import {AGENT_IDS} from '../v3/core/contract.js';

const close = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);
const ALL = Object.keys(TOPOLOGY_EDGES);

test('topologies have the contract edge counts and components (§6)', () => {
  assert.equal(createGraph('original_sym').edges.length, 2);
  assert.equal(createGraph('ring').edges.length, 5);
  assert.equal(createGraph('full').edges.length, 10);
  assert.deepEqual(components(createGraph('original_sym')), [['respiratory', 'cardiovascular'], ['metabolic'], ['renal', 'nervous']]);
  for (const t of ['ring', 'full', 'path']) assert.ok(isConnected(createGraph(t)), t);
  assert.equal(isConnected(createGraph('original_sym')), false);
  assert.deepEqual(createGraph('ring').neighbors.metabolic, ['cardiovascular', 'renal']);
});

test('graph validation rejects bad edges', () => {
  assert.throws(() => createGraph([['respiratory', 'respiratory']]), /Self-loops/);
  assert.throws(() => createGraph([['respiratory', 'renal'], ['renal', 'respiratory']]), /Duplicate/);
  assert.throws(() => createGraph([['respiratory', 'heart']]), /Unknown node/);
  assert.throws(() => createGraph('star'), /Unknown topology/);
});

test('Laplacian rows sum to 0 and λ2 matches closed forms (cycle, complete, path, disconnected)', () => {
  for (const t of ALL) for (const row of laplacian(createGraph(t))) close(row.reduce((s, v) => s + v, 0), 0, 0);
  close(lambda2(createGraph('ring')), 2 - 2 * Math.cos(2 * Math.PI / 5), 1e-12, 'C5');
  close(lambda2(createGraph('full')), 5, 1e-12, 'K5');
  close(lambda2(createGraph('path')), 2 - 2 * Math.cos(Math.PI / 5), 1e-12, 'P5');
  close(lambda2(createGraph('original_sym')), 0, 1e-12, 'disconnected');
});

test('Metropolis–Hastings W is symmetric, nonnegative and doubly stochastic on every topology', () => {
  for (const t of ALL) {
    const W = metropolisWeights(createGraph(t)), n = W.length;
    for (let i = 0; i < n; i++) {
      close(W[i].reduce((s, v) => s + v, 0), 1, 1e-15, `${t} row ${i}`);
      close(W.reduce((s, r) => s + r[i], 0), 1, 1e-15, `${t} col ${i}`);
      for (let j = 0; j < n; j++) { assert.ok(W[i][j] >= 0, `${t} W[${i}][${j}] ≥ 0`); assert.equal(W[i][j], W[j][i]); }
    }
  }
  // Hand values: full → every entry 1/5; ring → 1/3 on edges and diagonal.
  for (const row of metropolisWeights(createGraph('full'))) for (const v of row) close(v, 0.2, 1e-15);
  const Wr = metropolisWeights(createGraph('ring'));
  close(Wr[0][0], 1 / 3, 1e-15); close(Wr[0][1], 1 / 3, 1e-15); close(Wr[0][4], 1 / 3, 1e-15); assert.equal(Wr[0][2], 0);
});

test('spectral gap of W matches closed forms and orders full > ring > path > original_sym', () => {
  const gap = t => spectralGap(metropolisWeights(createGraph(t)));
  close(gap('full'), 1, 1e-12);                                                  // W = J/5
  close(gap('ring'), 1 - (1 / 3 + 2 / 3 * Math.cos(2 * Math.PI / 5)), 1e-12);    // C5, all weights 1/3
  close(gap('path'), (2 - 2 * Math.cos(Math.PI / 5)) / 3, 1e-12);                // P5: W = I − L/3
  close(gap('original_sym'), 0, 1e-12);
  assert.ok(gap('full') > gap('ring') && gap('ring') > gap('path') && gap('path') > gap('original_sym'));
  assert.equal(createGraph('ring').nodes.join(), AGENT_IDS.join());
});
