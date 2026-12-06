// Dependency-free SVG figure helpers (M7). Static figures for the study report: light surface, recessive grid, 2 px
// lines, thin bars with CI whiskers, native <title> tooltips on marks, a legend whenever ≥ 2 series.
export const COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948']; // fixed order
const INK = '#0b0b0b', INK2 = '#52514e', GRID = '#e4e3df', SURFACE = '#fcfcfb', FONT = 'font-family="system-ui, -apple-system, Segoe UI, sans-serif"';
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const r2 = v => Math.round(v * 100) / 100;

export function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= raw);
  const ticks = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 * step; v += step) ticks.push(Number(v.toPrecision(10)));
  return ticks;
}
const fmtTick = v => Math.abs(v) >= 1000 ? String(Math.round(v)) : String(Number(v.toPrecision(4)));

export function doc(width, height, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${FONT} font-size="12">\n` +
    `<rect width="100%" height="100%" fill="${SURFACE}"/>\n<text x="16" y="24" font-size="15" font-weight="600" fill="${INK}">${esc(title)}</text>\n${body}</svg>\n`;
}

function legend(x, y, items) {
  let out = '', cx = x;
  for (const it of items) {
    out += `<rect x="${cx}" y="${y - 9}" width="12" height="12" rx="2" fill="${it.color}"/><text x="${cx + 16}" y="${y + 1}" fill="${INK2}">${esc(it.name)}</text>`;
    cx += 34 + 7.5 * [...it.name].length;
  }
  return `<g>${out}</g>\n`;
}

// Axes frame: returns {g, sx, sy} for a panel at (x, y, w, h) with data ranges.
function frame({x, y, w, h, xr, yr, xLabel, yLabel, title, xTicks, yTicks}) {
  const sx = v => x + (v - xr[0]) / (xr[1] - xr[0]) * w, sy = v => y + h - (v - yr[0]) / (yr[1] - yr[0]) * h;
  let g = title ? `<text x="${x}" y="${y - 8}" font-weight="600" fill="${INK}">${esc(title)}</text>` : '';
  for (const t of yTicks ?? niceTicks(yr[0], yr[1])) if (t >= yr[0] && t <= yr[1])
    g += `<line x1="${x}" x2="${x + w}" y1="${r2(sy(t))}" y2="${r2(sy(t))}" stroke="${GRID}"/><text x="${x - 6}" y="${r2(sy(t)) + 4}" text-anchor="end" fill="${INK2}">${fmtTick(t)}</text>`;
  if (xTicks !== null) for (const t of xTicks ?? niceTicks(xr[0], xr[1])) if (t >= xr[0] && t <= xr[1])
    g += `<text x="${r2(sx(t))}" y="${y + h + 16}" text-anchor="middle" fill="${INK2}">${fmtTick(t)}</text>`;
  g += `<line x1="${x}" x2="${x + w}" y1="${y + h}" y2="${y + h}" stroke="${INK2}"/>`;
  if (xLabel) g += `<text x="${x + w / 2}" y="${y + h + 34}" text-anchor="middle" fill="${INK2}">${esc(xLabel)}</text>`;
  if (yLabel) g += `<text transform="translate(${x - 44},${y + h / 2}) rotate(-90)" text-anchor="middle" fill="${INK2}">${esc(yLabel)}</text>`;
  return {g, sx, sy};
}

const range = (vals, pad = 0.05) => {
  const v = vals.filter(Number.isFinite); let lo = Math.min(...v), hi = Math.max(...v);
  if (lo === hi) { lo -= 1; hi += 1; } const d = (hi - lo) * pad; return [lo - d, hi + d];
};

// Line chart with mean ± band per series. series: [{name, color, x[], mean[], lo[], hi[]}]; refs: [{y, label}].
export function linePanel({x, y, w, h, series, title, xLabel, yLabel, refs = [], yr}) {
  const xs = series[0].x, yr0 = yr ?? range([...series.flatMap(s => [...s.lo, ...s.hi]), ...refs.map(r => r.y)]);
  const f = frame({x, y, w, h, xr: [xs[0], xs.at(-1)], yr: yr0, xLabel, yLabel, title});
  let g = f.g;
  for (const r of refs) g += `<line x1="${x}" x2="${x + w}" y1="${r2(f.sy(r.y))}" y2="${r2(f.sy(r.y))}" stroke="${INK2}" stroke-dasharray="4 3"/><text x="${x + w - 4}" y="${r2(f.sy(r.y)) - 4}" text-anchor="end" fill="${INK2}">${esc(r.label)}</text>`;
  for (const s of series) {
    const up = s.x.map((t, i) => `${r2(f.sx(t))},${r2(f.sy(s.hi[i]))}`), dn = s.x.map((t, i) => `${r2(f.sx(t))},${r2(f.sy(s.lo[i]))}`).reverse();
    g += `<polygon points="${[...up, ...dn].join(' ')}" fill="${s.color}" fill-opacity="0.15" stroke="none"/>`;
    g += `<polyline points="${s.x.map((t, i) => `${r2(f.sx(t))},${r2(f.sy(s.mean[i]))}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="2"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}><title>${esc(s.name)}</title></polyline>`;
  }
  return g + '\n';
}

// Bars with 95 % CI whiskers. bars: [{label, color, mean, lo, hi, tip}]
// dots: true → point + CI on a data-scaled axis (for quantities where 0 is not a meaningful baseline, e.g. peak T).
export function barPanel({x, y, w, h, bars, title, yLabel, dots = false}) {
  const vals = bars.flatMap(b => [b.mean, b.lo ?? b.mean, b.hi ?? b.mean]).filter(Number.isFinite);
  let [lo, hi] = dots ? range(vals, 0.15) : range([0, ...vals], 0.08); if (!dots && Math.min(0, ...vals) >= 0) lo = 0;
  const f = frame({x, y, w, h, xr: [0, bars.length], yr: [lo, hi], yLabel, title, xTicks: null});
  let g = f.g; const bw = Math.min(28, w / bars.length * 0.6);
  bars.forEach((b, i) => {
    const cx = f.sx(i + 0.5);
    g += `<text x="${r2(cx)}" y="${y + h + 15}" text-anchor="middle" fill="${INK2}" font-size="11">${esc(b.label)}</text>`;
    if (!Number.isFinite(b.mean)) { g += `<text x="${r2(cx)}" y="${y + h - 6}" text-anchor="middle" fill="${INK2}">n/a</text>`; return; }
    const y0 = f.sy(0), y1 = f.sy(b.mean);
    if (dots) g += `<circle cx="${r2(cx)}" cy="${r2(y1)}" r="5" fill="${b.color}"><title>${esc(b.tip ?? `${b.label}: ${b.mean}`)}</title></circle>`;
    else g += `<rect x="${r2(cx - bw / 2)}" y="${r2(Math.min(y0, y1))}" width="${r2(bw)}" height="${r2(Math.max(1, Math.abs(y1 - y0)))}" rx="2" fill="${b.color}"><title>${esc(b.tip ?? `${b.label}: ${b.mean}`)}</title></rect>`;
    if (Number.isFinite(b.lo) && Number.isFinite(b.hi))
      g += `<path d="M${r2(cx)},${r2(f.sy(b.lo))}V${r2(f.sy(b.hi))}M${r2(cx - 5)},${r2(f.sy(b.lo))}h10M${r2(cx - 5)},${r2(f.sy(b.hi))}h10" stroke="${INK}" stroke-width="1.5" fill="none"/>`;
  });
  return g + '\n';
}

// Points with vertical CI bars. pts: [{x, mean, lo, hi, label, color}]
export function pointPanel({x, y, w, h, pts, title, xLabel, yLabel}) {
  const f = frame({x, y, w, h, xr: range(pts.map(p => p.x), 0.15), yr: range(pts.flatMap(p => [p.lo ?? p.mean, p.hi ?? p.mean, p.mean])), xLabel, yLabel, title});
  let g = f.g;
  for (const p of pts) {
    if (!Number.isFinite(p.mean)) continue;
    const cx = f.sx(p.x);
    if (Number.isFinite(p.lo)) g += `<path d="M${r2(cx)},${r2(f.sy(p.lo))}V${r2(f.sy(p.hi))}" stroke="${INK2}" stroke-width="1.5"/>`;
    g += `<circle cx="${r2(cx)}" cy="${r2(f.sy(p.mean))}" r="5" fill="${p.color}" stroke="${SURFACE}" stroke-width="2"><title>${esc(p.label)}: ${p.mean}</title></circle>`;
    g += `<text x="${r2(cx + 8)}" y="${r2(f.sy(p.mean)) - 6}" fill="${INK2}" font-size="11">${esc(p.label)}</text>`;
  }
  return g + '\n';
}

// Table-style heatmap: rows × cols of {text, state: 'yes'|'no'|'warn'}.
export function gridPanel({x, y, rowLabels, colLabels, cells, cw = 150, ch = 24, lw = 150}) {
  const fill = {yes: '#d9eedf', no: '#f6d5d3', warn: '#fbe7b5'};
  let g = '';
  colLabels.forEach((c, j) => g += `<text x="${x + lw + j * cw + cw / 2}" y="${y - 8}" text-anchor="middle" font-weight="600" fill="${INK}">${esc(c)}</text>`);
  rowLabels.forEach((r, i) => {
    g += `<text x="${x + lw - 8}" y="${y + i * ch + ch / 2 + 4}" text-anchor="end" fill="${INK}">${esc(r)}</text>`;
    cells[i].forEach((c, j) => {
      g += `<rect x="${x + lw + j * cw + 1}" y="${y + i * ch + 1}" width="${cw - 2}" height="${ch - 2}" rx="2" fill="${fill[c.state] ?? SURFACE}"><title>${esc(c.tip ?? c.text)}</title></rect>`;
      g += `<text x="${x + lw + j * cw + cw / 2}" y="${y + i * ch + ch / 2 + 4}" text-anchor="middle" fill="${INK}" font-size="11">${esc(c.text)}</text>`;
    });
  });
  return g + '\n';
}

export {legend};
