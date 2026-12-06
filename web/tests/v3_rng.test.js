import test from 'node:test';
import assert from 'node:assert/strict';
import {mulberry32, GaussianStream, streamSeeds, createNoiseStreams} from '../v3/core/rng.js';

// Independent reference: mulberry32 written with BigInt modular arithmetic (no Math.imul, no >>> tricks).
function mulberry32Reference(seed) {
  const M = 2n ** 32n, mask = x => ((x % M) + M) % M;
  const mul = (x, y) => mask(x * y), shr = (x, n) => x >> BigInt(n);
  let a = mask(BigInt(seed));
  return () => {
    a = mask(a + 0x6D2B79F5n);
    let t = a;
    t = mul(t ^ shr(t, 15), t | 1n);
    t = t ^ mask(t + mul(t ^ shr(t, 7), t | 61n));
    return Number(mask(t ^ shr(t, 14))) / 4294967296;
  };
}

test('mulberry32 matches an independent BigInt reference implementation', () => {
  for (const seed of [0, 1, 42, 123456789, 0xFFFFFFFF]) {
    const a = mulberry32(seed), b = mulberry32Reference(seed);
    for (let i = 0; i < 2000; i++) assert.equal(a(), b(), `seed ${seed} draw ${i}`);
  }
});

test('uniform outputs lie in [0,1) and are reproducible per seed', () => {
  const a = mulberry32(7), b = mulberry32(7), c = mulberry32(8);
  let differs = false;
  for (let i = 0; i < 10000; i++) { const x = a(); assert.ok(x >= 0 && x < 1); assert.equal(x, b()); if (x !== c()) differs = true; }
  assert.ok(differs);
});

test('Box–Muller pair matches the formula on the underlying uniforms (u1 mapped to (0,1])', () => {
  const g = new GaussianStream(99), u = mulberry32(99);
  for (let k = 0; k < 500; k++) {
    const u1 = 1 - u(), u2 = u();
    const r = Math.sqrt(-2 * Math.log(u1));
    assert.equal(g.next(), r * Math.cos(2 * Math.PI * u2));
    assert.equal(g.next(), r * Math.sin(2 * Math.PI * u2)); // cached second variate
  }
});

test('Gaussian moments are close to N(0,1) over 200000 draws', () => {
  const g = new GaussianStream(2024); const n = 200000; let s = 0, s2 = 0, s4 = 0;
  for (let i = 0; i < n; i++) { const z = g.next(); s += z; s2 += z * z; s4 += z ** 4; }
  const mean = s / n, v = s2 / n - mean * mean;
  assert.ok(Math.abs(mean) < 0.01, `mean ${mean}`);      // SE ≈ 0.0022
  assert.ok(Math.abs(v - 1) < 0.015, `var ${v}`);         // SE ≈ 0.0032
  assert.ok(Math.abs(s4 / n - 3) < 0.1, `kurt ${s4 / n}`);
});

test('stream seeds follow contract §4 and streams are independent and deterministic', () => {
  assert.deepEqual(streamSeeds(0), {sensor: 0x9E3779B9, process: (2 * 0x9E3779B9) >>> 0});
  assert.deepEqual(streamSeeds(5), {sensor: (5 + 0x9E3779B9) >>> 0, process: (5 + 2 * 0x9E3779B9) >>> 0});
  assert.throws(() => streamSeeds(-1)); assert.throws(() => streamSeeds(1.5));
  const a = createNoiseStreams(11), b = createNoiseStreams(11);
  const sa = Array.from({length: 50}, () => a.sensor.next()), pa = Array.from({length: 50}, () => a.process.next());
  assert.deepEqual(sa, Array.from({length: 50}, () => b.sensor.next()));
  assert.deepEqual(pa, Array.from({length: 50}, () => b.process.next()));
  assert.notDeepEqual(sa, pa);
});
