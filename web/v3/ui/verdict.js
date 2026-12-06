// Plain verdict for compare mode, built only from the two runs' metrics (1 s trace). Pure; tested in Node.
// Each criterion: a difference counts when it exceeds a display threshold; the verdict names B's advantages first,
// then A's ("…, but …").
const num = v => (v === null || v === undefined ? NaN : v);

export const CRITERIA = Object.freeze([
  {id: 'peakT', better: 'lower', min: 0.1, get: m => m.peakTemperature,
    phrase: (d) => `kept the core temperature ${d.toFixed(1)} °C lower`},
  {id: 'S2', better: 'lower', min: 5, get: m => m.violationSeconds?.S2,
    phrase: (d) => `spent ${fmtS(d)} less above the 39 °C limit`},
  {id: 'S1', better: 'lower', min: 5, get: m => m.violationSeconds?.S1,
    phrase: (d) => `left the muscles short of oxygen for ${fmtS(d)} less`},
  {id: 'minG', better: 'higher', min: 10, get: m => m.minGO2,
    phrase: () => 'stayed further from the muscle-oxygen limit'},
  {id: 'S3', better: 'lower', min: 5, get: m => m.violationSeconds?.S3,
    phrase: (d) => `squeezed the kidneys for ${fmtS(d)} less`},
  {id: 'S5', better: 'lower', min: 5, get: m => m.violationSeconds?.S5,
    phrase: (d) => `overspent the blood budget for ${fmtS(d)} less`},
  {id: 'S4', better: 'higher', min: 0.5, get: m => (m.stl?.S4?.satisfied === true ? 1 : m.stl?.S4?.satisfied === false ? 0 : NaN),
    phrase: () => 'cooled back down after exercise'},
  {id: 'water', better: 'lower', min: 0.1, get: m => m.finalWaterDeficit,
    phrase: (d) => `lost ${d.toFixed(1)} L less water`},
]);
function fmtS(s) { return s >= 120 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`; }
const join = parts => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

// Returns {text, b: [criterion ids where B is better], a: [... where A is better], rows: [{id, a, b}]}.
export function verdict(runA, runB, nameA, nameB) {
  const rows = [], aWins = [], bWins = [];
  for (const c of CRITERIA) {
    const va = num(c.get(runA.metrics)), vb = num(c.get(runB.metrics));
    rows.push({id: c.id, a: va, b: vb});
    if (!Number.isFinite(va) || !Number.isFinite(vb)) continue;
    const d = c.better === 'lower' ? va - vb : vb - va; // > 0: B better
    if (Math.abs(d) < c.min) continue;
    (d > 0 ? bWins : aWins).push({c, d: Math.abs(d)});
  }
  // Keep the verdict short: at most two advantages per side.
  const bp = bWins.slice(0, 2).map(x => x.c.phrase(x.d)), ap = aWins.slice(0, 2).map(x => x.c.phrase(x.d));
  let text;
  if (!bp.length && !ap.length) text = `${nameA} and ${nameB} behaved almost the same in this situation.`;
  else if (bp.length && ap.length) text = `${nameB} ${join(bp)}, but ${nameA} ${join(ap)}.`;
  else if (bp.length) text = `${nameB} did better: it ${join(bp)}.`;
  else text = `${nameA} did better: it ${join(ap)}.`;
  return {text, b: bWins.map(x => x.c.id), a: aWins.map(x => x.c.id), rows};
}
