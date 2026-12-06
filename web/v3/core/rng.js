// Seeded randomness for v3 (contract §4). No Math.random anywhere in v3.

// mulberry32: 32-bit state, returns uniform floats in [0, 1).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gaussian N(0,1) via Box–Muller; u1 mapped to (0,1] to avoid log 0; second variate cached.
export class GaussianStream {
  constructor(seed) { this.uniform = mulberry32(seed); this.cached = null; this.draws = 0; }
  next() {
    this.draws++;
    if (this.cached !== null) { const z = this.cached; this.cached = null; return z; }
    const u1 = 1 - this.uniform(); // (0, 1]
    const u2 = this.uniform();
    const r = Math.sqrt(-2 * Math.log(u1)), th = 2 * Math.PI * u2;
    this.cached = r * Math.sin(th);
    return r * Math.cos(th);
  }
}

const GOLDEN = 0x9E3779B9;
export function streamSeeds(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF) throw new Error('Seed must be a uint32 integer');
  return {sensor: (seed + 1 * GOLDEN) >>> 0, process: (seed + 2 * GOLDEN) >>> 0};
}
export function createNoiseStreams(seed) {
  const s = streamSeeds(seed);
  return {sensor: new GaussianStream(s.sensor), process: new GaussianStream(s.process)};
}
