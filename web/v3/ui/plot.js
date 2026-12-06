// Milestone V: SVG time plot for the v3 views. Extends the v2.1 chart style (same viewBox, classes and helpers from
// visualization/charts.js) with what the v3 views need: threshold lines, shaded intervals, stacked areas, interval
// bands and status strips. Pure string output; no DOM.
import {escapeHTML as esc, format, clock} from '../../visualization/charts.js';

export const COLORS = Object.freeze({green: '#167447', amber: '#b08a3e', purple: '#7d6aa2', blue: '#387f9a', red: '#b33b35', grey: '#8a978f', teal: '#2f8f83', ink: '#203d31'});
const W = 580, X0 = 52, X1 = 560, Y0 = 22, Y1 = 175;

const finite = v => typeof v === 'number' && Number.isFinite(v);
// Stride-decimate long series for display only (keeps first/last and min/max per bucket).
function thinIdx(n, max = 900) {
  if (n <= max) return [...Array(n).keys()];
  const size = Math.ceil(n / max), out = [];
  for (let i = 0; i < n; i += size) out.push(i);
  if (out.at(-1) !== n - 1) out.push(n - 1);
  return out;
}

// Contiguous [t0, t1] intervals where pred(i) holds, on the sample grid (each sample covers [t_i, t_{i+1})).
export function intervals(t, pred) {
  const out = []; let start = null;
  for (let i = 0; i < t.length; i++) {
    if (pred(i)) { if (start === null) start = t[i]; }
    else if (start !== null) { out.push([start, t[i]]); start = null; }
  }
  if (start !== null) out.push([start, t.at(-1)]);
  return out;
}

/**
 * plot({t, series, stacks, bands, hlines, segments, shade, markers, yRange, unit, title, cursor})
 *  series:  [{y, color, dash, t?}]   lines (own t optional)
 *  stacks:  [{y, color}]             stacked areas from 0 (in order)
 *  bands:   [{lo, hi, color, t?}]    filled interval between two series
 *  hlines:  [{y, color, label}]      horizontal threshold lines across the plot
 *  segments:[{t0, t1, y, color, label}] horizontal threshold over a time window
 *  shade:   [[t0, t1], …]            shaded time intervals (violations), shadeColor
 *  markers: [{t, color}]             vertical lines (events)
 */
export function plot(o) {
  const t = o.t ?? [];
  const allT = [...t, ...(o.series ?? []).flatMap(s => s.t ?? []), ...(o.bands ?? []).flatMap(b => b.t ?? [])].filter(finite);
  const tMin = o.xRange?.[0] ?? (allT.length ? Math.min(...allT) : 0), tMax = o.xRange?.[1] ?? (allT.length ? Math.max(tMin + 1, ...allT) : 1);
  let ys = [];
  for (const s of o.series ?? []) ys.push(...s.y.filter(finite));
  for (const b of o.bands ?? []) ys.push(...b.lo.filter(finite), ...b.hi.filter(finite));
  if (o.stacks?.length) { const tot = t.map((_, i) => o.stacks.reduce((a, s) => a + (finite(s.y[i]) ? s.y[i] : 0), 0)); ys.push(0, ...tot); }
  for (const h of o.hlines ?? []) ys.push(h.y);
  for (const h of o.segments ?? []) ys.push(h.y);
  let lo = o.yRange?.[0] ?? (ys.length ? Math.min(...ys) : 0), hi = o.yRange?.[1] ?? (ys.length ? Math.max(...ys) : 1);
  if (!o.yRange) { const pad = Math.max((hi - lo) * 0.08, 1e-6); lo -= pad; hi += pad; }
  if (hi <= lo) hi = lo + 1;
  const x = v => X0 + (v - tMin) / (tMax - tMin) * (X1 - X0), y = v => Y1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * (Y1 - Y0);
  const fx = v => x(v).toFixed(1), fy = v => y(v).toFixed(1);
  const parts = [];
  for (const f of [0, 0.5, 1]) { const v = lo + (hi - lo) * f; parts.push(`<line class="gridline" x1="${X0}" x2="${X1}" y1="${fy(v)}" y2="${fy(v)}"/><text x="${X0 - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end">${format(v, Math.abs(v) < 10 ? 2 : Math.abs(v) < 1000 ? 1 : 0)}</text>`); }
  for (const [a, b] of o.shade ?? []) parts.push(`<rect class="v3-shade" x="${fx(Math.max(a, tMin))}" y="${Y0}" width="${Math.max(1, x(Math.min(b, tMax)) - x(Math.max(a, tMin))).toFixed(1)}" height="${Y1 - Y0}" fill="${o.shadeColor ?? '#f3c9c4'}" opacity=".55"><title>${esc(o.shadeLabel ?? 'violation')} ${clock(a)}–${clock(b)}</title></rect>`);
  if (o.stacks?.length) {
    const idx = thinIdx(t.length); let base = idx.map(() => 0);
    for (const s of o.stacks) {
      const top = idx.map((i, j) => base[j] + (finite(s.y[i]) ? s.y[i] : 0));
      const d = `M${idx.map((i, j) => `${fx(t[i])},${fy(top[j])}`).join(' L')} L${[...idx].reverse().map((i, j) => `${fx(t[i])},${fy(base[idx.length - 1 - j])}`).join(' L')}Z`;
      parts.push(`<path d="${d}" fill="${s.color}" opacity="${s.opacity ?? 0.75}" stroke="none"><title>${esc(s.label ?? '')}</title></path>`);
      base = top;
    }
  }
  for (const b of o.bands ?? []) {
    const bt = b.t ?? t;
    // Split into runs of consecutive finite samples so gaps (no estimate) are not bridged.
    let run = [];
    const flush = () => { if (run.length > 1) parts.push(`<path d="M${run.map(i => `${fx(bt[i])},${fy(b.hi[i])}`).join(' L')} L${[...run].reverse().map(i => `${fx(bt[i])},${fy(b.lo[i])}`).join(' L')}Z" fill="${b.color}" opacity="${b.opacity ?? 0.3}"/>`); run = []; };
    for (const i of thinIdx(bt.length)) { if (finite(b.lo[i]) && finite(b.hi[i])) run.push(i); else flush(); }
    flush();
  }
  for (const h of o.hlines ?? []) parts.push(`<line x1="${X0}" x2="${X1}" y1="${fy(h.y)}" y2="${fy(h.y)}" stroke="${h.color ?? COLORS.red}" stroke-dasharray="5 4" stroke-width="1.3"/>${h.label ? `<text x="${X1}" y="${(y(h.y) - 4).toFixed(1)}" text-anchor="end" style="fill:${h.color ?? COLORS.red}">${esc(h.label)}</text>` : ''}`);
  for (const h of o.segments ?? []) parts.push(`<line x1="${fx(Math.max(h.t0, tMin))}" x2="${fx(Math.min(h.t1, tMax))}" y1="${fy(h.y)}" y2="${fy(h.y)}" stroke="${h.color ?? COLORS.purple}" stroke-dasharray="3 3" stroke-width="1.3"/>${h.label ? `<text x="${fx(Math.max(h.t0, tMin)) }" y="${(y(h.y) - 4).toFixed(1)}" style="fill:${h.color ?? COLORS.purple}">${esc(h.label)}</text>` : ''}`);
  for (const m of o.markers ?? []) if (m.t >= tMin && m.t <= tMax) parts.push(`<line class="event-line" x1="${fx(m.t)}" x2="${fx(m.t)}" y1="${Y0}" y2="${Y1}"${m.color ? ` style="stroke:${m.color};opacity:.9"` : ''}/>`);
  for (const s of o.series ?? []) {
    const st = s.t ?? t, idx = thinIdx(st.length); let d = '', pen = false;
    for (const i of idx) { if (finite(s.y[i]) && finite(st[i])) { d += `${pen ? 'L' : 'M'}${fx(st[i])},${fy(s.y[i])} `; pen = true; } else pen = false; }
    if (s.dots) for (const i of idx) if (finite(s.y[i])) parts.push(`<circle cx="${fx(st[i])}" cy="${fy(s.y[i])}" r="2.2" fill="${s.color ?? COLORS.green}"/>`);
    parts.push(`<path class="trace" d="${d.trim()}" style="stroke:${s.color ?? COLORS.green};${s.dash ? `stroke-dasharray:${s.dash};` : ''}${s.width ? `stroke-width:${s.width}` : ''}"/>`);
  }
  if (o.cursor !== undefined && o.cursor !== null) parts.push(`<line x1="${fx(o.cursor)}" x2="${fx(o.cursor)}" y1="${Y0}" y2="${Y1}" stroke="#364e40" stroke-dasharray="3 3"/>`);
  const tl = o.timeLabel ?? clock;
  return `<svg class="chart" viewBox="0 0 ${W} 205" role="img" aria-label="${esc(o.title ?? 'plot')}"><title>${esc(o.title ?? '')}</title>${parts.join('')}<text x="${X0}" y="197">${tl(tMin)}</text><text x="${X1}" y="197" text-anchor="end">${tl(tMax)}</text><text x="${X0}" y="12">${esc(o.unit ?? '')}</text></svg>`;
}

// Categorical status strip (e.g. knowledge state) per sample; colors: value → color. Marks: [{t, color, title}].
// showLabel = false: no label inside the SVG (the caller puts it in HTML) and the strip spans the full width.
export function strip({t, values, colors, label, marks = [], xRange, height = 18, showLabel = true}) {
  const tMin = xRange?.[0] ?? t[0] ?? 0, tMax = xRange?.[1] ?? t.at(-1) ?? 1;
  const L = showLabel ? X0 : 0, R = showLabel ? X1 : W;
  const x = v => L + (v - tMin) / Math.max(1e-9, tMax - tMin) * (R - L);
  const rects = [];
  let i = 0;
  while (i < t.length) {
    let j = i; while (j + 1 < t.length && values[j + 1] === values[i]) j++;
    const t1 = j + 1 < t.length ? t[j + 1] : t[j];
    const c = colors[String(values[i])] ?? '#e5e9e6';
    rects.push(`<rect x="${x(t[i]).toFixed(1)}" y="2" width="${Math.max(0.6, x(t1) - x(t[i])).toFixed(1)}" height="${height}" fill="${c}"/>`);
    i = j + 1;
  }
  const mk = marks.map(m => `<line x1="${x(m.t).toFixed(1)}" x2="${x(m.t).toFixed(1)}" y1="${m.top ? 0 : height / 2 + 2}" y2="${m.top ? height / 2 + 2 : height + 4}" stroke="${m.color}" stroke-width="1.2"><title>${esc(m.title ?? '')}</title></line>`).join('');
  return `<svg class="chart v3-strip" viewBox="0 0 ${W} ${height + 6}" role="img" aria-label="${esc(label)}">${showLabel ? `<text x="${X0 - 6}" y="${height / 2 + 6}" text-anchor="end">${esc(label)}</text>` : ''}${rects.join('')}${mk}</svg>`;
}

export const key = items => `<div class="chart-key">${items.map(([c, l, dash]) => `<span><span class="key-line" style="background:${dash ? 'none' : c};${dash ? `border-top:2px dashed ${c};height:0` : ''}"></span>${esc(l)}</span>`).join('')}</div>`;
