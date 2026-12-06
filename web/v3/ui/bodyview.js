// Body view for the main screen: a schematic body with the five organ agents, blood flow from the heart to muscle,
// skin and kidneys (line width ∝ flow), message arrows from the logs, and the shared blood budget as a bar.
// Pure (run + sample index → SVG string). Schematic; not an anatomical model.
import {escapeHTML as esc} from '../../visualization/charts.js';
import {SPECS} from '../core/contract.js';
import {TOPOLOGY_EDGES} from '../estimation/graphs.js';
import {activityAt, statusAt} from './narration.js';

const num = v => (v === null || v === undefined || !Number.isFinite(v) ? 0 : v);
const at = (run, k, i) => num(run.trajectory[k]?.[i]);
export const FLOW_COLORS = Object.freeze({muscle: '#167447', skin: '#b08a3e', kidney: '#387f9a'});
// Organ anchor points (viewBox 0 0 420 470).
export const ORGANS = Object.freeze({
  nervous: {x: 210, y: 58, name: 'Nervous system', part: 'brain', side: 'left', ly: 58},
  respiratory: {x: 232, y: 150, name: 'Respiratory', part: 'lungs', side: 'right', ly: 140},
  cardiovascular: {x: 196, y: 168, name: 'Cardiovascular', part: 'heart', side: 'left', ly: 170},
  metabolic: {x: 224, y: 214, name: 'Metabolic', part: 'liver', side: 'right', ly: 205},
  renal: {x: 210, y: 252, name: 'Renal', part: 'kidneys', side: 'left', ly: 262},
});
const SILHOUETTE = 'M280 125 L340 125 L398 160 L452 325 Q455 347 435 348 L384 240 L375 390 L367 552 Q363 574 343 552 L313 423 L283 552 Q263 574 259 552 L250 390 L240 240 L189 348 Q170 347 173 325 L226 160Z';
const width = q => (2 + 3.2 * Math.sqrt(Math.max(0, q))).toFixed(1);
const toneColor = s => ({ok: '#23794b', warn: '#b08a3e', bad: '#b33b35', wait: '#8a978f', na: '#8a978f'})[s] ?? '#23794b';

// phase: dash offset of the flow lines (0–36, advanced by the playback loop); pulse: 0–1 for the sharing rings.
export function bodySvg(run, i, {compact = false, phase = 0, pulse = 0.5} = {}) {
  const now = run.trajectory.t[i], st = statusAt(run, i), act = activityAt(run, now);
  const qm = at(run, 'qMusclePhys', i), qs = at(run, 'qSkinPhys', i), qk = at(run, 'qKidneyPhys', i), B = at(run, 'budget', i), req = at(run, 'sumRequest', i);
  const guard = at(run, 'guardActive', i) > 0;
  const organTone = {nervous: st.temperature.state, cardiovascular: st.muscle.state, renal: st.kidney.state, respiratory: 'ok', metabolic: 'ok'};
  const H = ORGANS.cardiovascular;
  // Blood paths from the heart (dash animation shows flow direction; width shows amount).
  const flows = [
    ['muscle', `M${H.x} ${H.y + 8} C 200 260, 182 300, 186 360`, qm, `Muscles ${qm.toFixed(1)} L/min`],
    ['muscle', `M${H.x + 6} ${H.y + 8} C 214 260, 232 300, 228 360`, qm, ''],
    ['skin', `M${H.x - 8} ${H.y} C 160 168, 130 200, 112 250`, qs, `Skin ${qs.toFixed(1)} L/min`],
    ['kidney', `M${H.x + 4} ${H.y + 10} C 204 210, 212 230, ${ORGANS.renal.x} ${ORGANS.renal.y - 8}`, qk, `Kidneys ${qk.toFixed(1)} L/min`],
  ].map(([k, d, q]) => `<path class="flow flow-${k}" d="${d}" stroke="${FLOW_COLORS[k]}" stroke-width="${width(q)}" style="stroke-dashoffset:${(-phase).toFixed(1)}"><title>${esc(k)} blood flow ${q.toFixed(2)} L/min</title></path>`).join('');
  // Messages: sharing links (dashed, pulse every 5 s), negotiation (heart ↔ flow owners), questions (nervous → heart).
  const ids = Object.keys(ORGANS), links = [];
  // Sharing readings: every organ that has a link on the communication graph pulses a ring each 5 s message period.
  const linked = new Set((TOPOLOGY_EDGES[run.config.topology] ?? []).flat());
  if (act.sharing && act.sharingPulse) for (const id of ids) if (linked.has(id)) links.push(`<circle class="msg-share-ring" cx="${ORGANS[id].x}" cy="${ORGANS[id].y}" r="${(12 + 12 * pulse).toFixed(1)}" style="opacity:${(0.8 * (1 - pulse)).toFixed(2)}"/>`);
  if (act.negotiation) {
    links.push(`<path class="msg-negotiate" d="M${H.x - 12} ${H.y - 6} C 150 130, 160 80, ${ORGANS.nervous.x - 12} ${ORGANS.nervous.y + 8}" marker-end="url(#m-arrow-n)" marker-start="url(#m-arrow-n-r)"/>`);
    links.push(`<path class="msg-negotiate" d="M${H.x - 12} ${H.y + 8} C 150 200, 160 240, ${ORGANS.renal.x - 22} ${ORGANS.renal.y - 6}" marker-end="url(#m-arrow-n)" marker-start="url(#m-arrow-n-r)"/>`);
    links.push('<text class="msg-label neg" x="96" y="112">negotiating</text>');
  }
  if (act.ask) links.push(`<line class="msg-ask" x1="${ORGANS.nervous.x - 6}" y1="${ORGANS.nervous.y + 14}" x2="${H.x - 6}" y2="${H.y - 12}" marker-end="url(#m-arrow-a)"/><text class="msg-label" x="150" y="112">asks the heart</text>`);
  if (act.reply) links.push(`<line class="msg-reply" x1="${H.x + 8}" y1="${H.y - 12}" x2="${ORGANS.nervous.x + 8}" y2="${ORGANS.nervous.y + 14}" marker-end="url(#m-arrow-r)"/>`);
  const organs = ids.map(id => {
    const o = ORGANS[id], left = o.side === 'left', lx = left ? 14 : 406, c = toneColor(organTone[id]);
    return `<g class="organ" data-organ="${id}"><line x1="${o.x}" y1="${o.y}" x2="${left ? 120 : 300}" y2="${o.ly}" class="leader"/><circle cx="${o.x}" cy="${o.y}" r="${id === 'renal' ? 9 : 11}" fill="${c}" stroke="#fff" stroke-width="2"/>${id === 'renal' ? `<circle cx="${o.x - 18}" cy="${o.y}" r="7" fill="${c}" stroke="#fff" stroke-width="2"/>` : ''}
      <text x="${lx}" y="${o.ly - 3}" text-anchor="${left ? 'start' : 'end'}" class="organ-name">${esc(o.name)}</text><text x="${lx}" y="${o.ly + 12}" text-anchor="${left ? 'start' : 'end'}" class="organ-part">${esc(o.part)}</text></g>`;
  }).join('');
  const guardTag = guard ? `<g class="guard-tag"><rect x="236" y="40" width="170" height="34" rx="6"/><text x="321" y="54" text-anchor="middle">Not sure muscles are safe:</text><text x="321" y="67" text-anchor="middle">holding back skin blood</text></g>` : '';
  const skinGlow = Math.min(1, qs / 2.5).toFixed(2);
  // Budget bar: physical flows inside the budget B; a red tick where the organs' requests end if they exceed B.
  const maxB = Math.max(1, ...run.trajectory.budget.map(num), ...(run.trajectory.sumRequest ?? []).map(num)) * 1.02;
  const X0 = 20, X1 = 400, sx = v => X0 + Math.max(0, v) / maxB * (X1 - X0);
  let x = X0;
  const seg = [['muscle', qm], ['skin', qs], ['kidney', qk]].map(([k, q]) => { const w = sx(q) - X0, r = `<rect x="${x.toFixed(1)}" y="410" width="${Math.max(0, w).toFixed(1)}" height="18" fill="${FLOW_COLORS[k]}"/>`; x += w; return r; }).join('');
  const bud = `<rect x="${X0}" y="410" width="${(sx(B) - X0).toFixed(1)}" height="18" fill="#e9efe9" stroke="#203d31" stroke-dasharray="4 3"/>${seg}`
    + (req > B ? `<line x1="${sx(req).toFixed(1)}" x2="${sx(req).toFixed(1)}" y1="404" y2="434" stroke="#b33b35" stroke-width="2"/><text x="${Math.min(X1, sx(req)).toFixed(1)}" y="447" text-anchor="end" class="budget-note bad">organs ask for ${req.toFixed(1)}</text>` : '')
    + `<text x="${X0}" y="402" class="budget-title">Blood budget ${B.toFixed(1)} L/min (what the heart can share)</text><text x="${X0}" y="447" class="budget-note">muscle · skin · kidney</text>`;
  return `<svg class="body-view${compact ? ' compact' : ''}" viewBox="0 0 420 455" role="img" aria-label="Body: blood flow to muscles ${qm.toFixed(1)}, skin ${qs.toFixed(1)}, kidneys ${qk.toFixed(1)} L/min; ${esc(st.temperature.text)}, ${esc(st.muscle.text)}, ${esc(st.kidney.text)}">
  <defs><marker id="m-arrow-n" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10Z" fill="#7d6aa2"/></marker>
  <marker id="m-arrow-n-r" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M10 0L0 5L10 10Z" fill="#7d6aa2"/></marker>
  <marker id="m-arrow-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10Z" fill="#387f9a"/></marker>
  <marker id="m-arrow-r" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10Z" fill="#167447"/></marker></defs>
  <g transform="translate(210 0) scale(0.7) translate(-310 0)"><circle cx="310" cy="74" r="49" class="skin" style="stroke-opacity:${(0.3 + 0.7 * skinGlow).toFixed(2)}"/><path d="${SILHOUETTE}" class="skin" style="stroke-opacity:${(0.3 + 0.7 * skinGlow).toFixed(2)}"/></g>
  ${flows}${links.join('')}${organs}${guardTag}
  <text x="244" y="372" class="flow-label" fill="${FLOW_COLORS.muscle}">Muscles ${qm.toFixed(1)} L/min</text><text x="70" y="306" class="flow-label" fill="${FLOW_COLORS.skin}">Skin ${qs.toFixed(1)}</text><text x="240" y="268" class="flow-label" fill="${FLOW_COLORS.kidney}">Kidneys ${qk.toFixed(1)}</text>
  ${bud}</svg>`;
}

// Traffic lights and big numbers (HTML).
export function statusLights(run, i) {
  const s = statusAt(run, i);
  return ['muscle', 'temperature', 'kidney', 'budget', 'cooling'].map(k => `<li class="light light-${s[k].state}" title="${esc(LIGHT_HELP[k])}"><span class="dot" aria-hidden="true"></span>${esc(s[k].text)}</li>`).join('');
}
export const LIGHT_HELP = Object.freeze({
  muscle: 'Green while muscles get at least as much oxygen as they use.',
  temperature: `Green below 38.5 °C, amber up to ${SPECS.Tmax} °C, red above (the safety limit).`,
  kidney: `Green while kidney blood flow is at least ${SPECS.QkMin} L/min.`,
  budget: 'Green while the blood promised to the organs fits within what the heart supplies.',
  cooling: 'After exercise: green once core temperature is back to 36.5–37.5 °C within 10 minutes.',
});
export function bigNumbers(run, i) {
  const hr = at(run, 'heartRate', i), T = at(run, 'temperature', i), w = at(run, 'waterDeficit', i);
  const stat = (label, v, unit) => `<div class="big"><span class="label">${esc(label)}</span><strong>${v}<small>${unit}</small></strong></div>`;
  return stat('Heart rate', hr.toFixed(0), 'bpm') + stat('Core temperature', T.toFixed(1), '°C') + stat('Water lost', (Math.abs(w) < 0.05 ? 0 : w).toFixed(1), 'L');
}
