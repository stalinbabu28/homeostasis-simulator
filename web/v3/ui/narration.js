// Plain-language narration of a run, detected by rules over the recorded trajectory and logs (no recomputation of
// physiology). Also: per-sample traffic-light status and message activity for the body view. Pure; tested in Node.
import {SPECS} from '../core/contract.js';
import {modeOfConfig} from './modes.js';

const num = v => (v === null || v === undefined ? NaN : v);
const col = (run, k) => (run.trajectory[k] ?? []).map(num);
export const MIN_EPISODE = 10, MERGE_GAP = 30; // s

// Index of the last sample with t_i ≤ t (binary search; 0 before the first sample).
export function indexAt(t, time) {
  let lo = 0, hi = t.length - 1;
  if (!(time >= t[0])) return 0;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (t[mid] <= time) lo = mid; else hi = mid - 1; }
  return lo;
}
// Episodes [t0, t1) where pred holds on the sample grid; gaps < mergeGap merged, episodes shorter than minDur dropped.
export function episodes(t, pred, {minDur = MIN_EPISODE, mergeGap = MERGE_GAP} = {}) {
  const raw = []; let start = null;
  for (let i = 0; i < t.length; i++) {
    const on = pred(i);
    if (on && start === null) start = t[i];
    if (!on && start !== null) { raw.push([start, t[i]]); start = null; }
  }
  if (start !== null) raw.push([start, t.at(-1)]);
  const merged = [];
  for (const e of raw) { const last = merged.at(-1); if (last && e[0] - last[1] < mergeGap) last[1] = e[1]; else merged.push([...e]); }
  return merged.filter(([a, b]) => b - a >= minDur);
}
// First time ≥ from where pred(i) holds (or null).
const first = (t, pred, from = -Infinity) => { for (let i = 0; i < t.length; i++) if (t[i] >= from && pred(i)) return t[i]; return null; };
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');
const exerciseOf = run => (run.scenarioInfo?.schedule ?? []).find(e => e.type === 'exercise') ?? null;

/**
 * narrate(run) → [{t, kind, organ, tone, text}] sorted by time. tone: 'info' | 'good' | 'warn' | 'bad'.
 * Rules (thresholds are the model's safety thresholds or stated display thresholds):
 *  start / exercise start / end (schedule) · muscle request +50 % (60 s after start) · cardiac output +25 % on the
 *  pre-exercise value · cardiac support > 0.2 · temperature crossings 37.5 / 38 / 38.5 °C · sweat > 0.2 · skin request
 *  +50 % · requests > budget · kidney flow < Q_k,min · g_O2 < 0 · T > T_max · budget margin < −ε · water lost 1/2/3 %
 *  · nervous "does not know" · guard active · info_request / info_reply · thermal recovery within the S4 window.
 */
export function narrate(run) {
  const t = run.trajectory.t, ev = [], mode = modeOfConfig(run.config);
  const add = (time, kind, organ, tone, text) => ev.push({t: time, kind, organ, tone, text});
  const ex = exerciseOf(run), tEnd = t.at(-1);
  const sched = run.scenarioInfo?.schedule ?? [];
  const drink = sched.find(e => e.type === 'drink_sweat_fraction');
  add(t[0], 'start', null, 'info', mode?.id === 'passive' ? 'Run starts. In this mode the organs don’t react — watch what happens without any control.'
    : `Run starts with the body at rest.${drink ? ` The rider drinks to replace ${Math.round(drink.magnitude * 100)} % of the sweat.` : ' No drinking.'}`);
  const preIdx = ex ? Math.max(0, indexAt(t, ex.start - 1)) : 0;

  if (ex) {
    add(ex.start, 'exercise_start', 'muscle', 'info', 'Exercise started — the muscles need much more blood and oxygen.');
    add(ex.end, 'exercise_end', 'muscle', 'info', 'Exercise ended — recovery begins; the muscles need less blood now.');
    const rm = col(run, 'r_m'), r0 = rm[preIdx];
    const tr = first(t, i => rm[i] > 1.5 * r0, ex.start);
    if (tr !== null && tr <= ex.start + 60) add(tr, 'muscle_request', 'cardiovascular', 'info', 'Cardiovascular system asks for much more blood to the muscles.');
    const co = col(run, 'cardiacOutput'), co0 = co[preIdx];
    const tc = first(t, i => co[i] > 1.25 * co0, ex.start);
    if (tc !== null) add(tc, 'heart_up', 'cardiovascular', 'info', `Heart pumps harder: output up from ${fmt(co0)} to ${fmt(co[indexAt(t, tc)])} L/min.`);
  }
  const ac = col(run, 'a_cardiac'), ta = first(t, i => ac[i] > 0.2);
  if (ta !== null) add(ta, 'heart_support', 'cardiovascular', 'info', 'Heart adds extra support (beats faster) to get more blood around.');

  const T = col(run, 'temperature');
  for (const th of [37.5, 38, 38.5]) {
    const i = T.findIndex((v, j) => j > 0 && v >= th && T[j - 1] < th);
    if (i > 0) add(t[i], 'heat', 'nervous', th >= 38.5 ? 'warn' : 'info', `Body heating up: core temperature ${fmt(th)} °C.`);
  }
  const sw = col(run, 'a_sweat'), tsw = first(t, i => sw[i] > 0.2);
  if (tsw !== null) add(tsw, 'sweat', 'nervous', 'info', 'Nervous system starts sweating to cool the body.');
  const rs = col(run, 'r_s'), rs0 = rs[preIdx];
  const trs = first(t, i => rs[i] > 1.5 * rs0);
  if (trs !== null) add(trs, 'skin_request', 'nervous', 'info', 'Nervous system wants more blood to the skin to cool down.');

  const B = col(run, 'budget'), req = col(run, 'sumRequest');
  for (const [a] of episodes(t, i => req[i] > B[i]).slice(0, 3))
    add(a, 'conflict', null, 'warn', 'Not enough blood for everyone — together the organs ask for more than the heart can supply.');
  const qk = col(run, 'qKidneyPhys');
  for (const [a, b] of episodes(t, i => qk[i] < SPECS.QkMin).slice(0, 3)) {
    add(a, 'kidney_low', 'renal', 'bad', `Kidneys get squeezed: kidney blood flow below the safe ${SPECS.QkMin} L/min.`);
    if (b < tEnd) add(b, 'kidney_ok', 'renal', 'good', 'Kidney blood flow back to safe.');
  }
  const g = col(run, 'gO2');
  for (const [a, b] of episodes(t, i => g[i] < 0).slice(0, 3)) {
    add(a, 'oxygen_low', 'muscle', 'bad', 'Muscles short of oxygen: they need more blood than they get.');
    if (b < tEnd) add(b, 'oxygen_ok', 'muscle', 'good', 'Muscles have enough oxygen again.');
  }
  for (const [a] of episodes(t, i => T[i] > SPECS.Tmax).slice(0, 2)) add(a, 'too_hot', 'nervous', 'bad', `Core temperature over the ${SPECS.Tmax} °C safety limit.`);
  const bm = col(run, 'budgetMargin');
  for (const [a] of episodes(t, i => bm[i] < -SPECS.epsS5).slice(0, 2)) add(a, 'overbudget', null, 'bad', 'More blood promised to the organs than the heart supplies.');
  const wp = col(run, 'waterDeficitPct'), w = col(run, 'waterDeficit');
  for (const p of [1, 2, 3]) {
    const i = wp.findIndex((v, j) => j > 0 && v >= p && wp[j - 1] < p);
    if (i > 0) add(t[i], 'water', 'renal', p >= 2 ? 'warn' : 'info', `Water lost: ${p} % of body weight (${fmt(w[i])} L).`);
  }

  if (run.config.controller === 'R4') {
    const kt = run.knowledge?.t ?? t, ep = (run.knowledge?.ep_nerv ?? run.trajectory.ep_nerv ?? []).map(num);
    for (const [a] of episodes(kt, i => ep[i] === 0).slice(0, 3)) add(a, 'unsure', 'nervous', 'warn', 'Nervous system doesn’t know whether the muscles have enough oxygen.');
    const ga = col(run, 'guardActive');
    for (const [a] of episodes(t, i => ga[i] > 0).slice(0, 3)) add(a, 'guard', 'nervous', 'info', '…so it holds back extra blood to the skin until it knows the muscles are safe.');
    const asks = (run.infoLog ?? []).filter(e => e.kind === 'info_request'), replies = (run.infoLog ?? []).filter(e => e.kind === 'info_reply');
    for (const e of asks.slice(0, 3)) add(e.t, 'ask', 'nervous', 'info', 'Nervous system asks the heart for a fresh muscle-oxygen reading.');
    for (const e of replies.slice(0, 3)) add(e.t, 'reply', 'cardiovascular', 'good', 'Heart answers with its latest reading.');
    if (asks.length > 3) add(asks[3].t, 'ask_more', 'nervous', 'info', `(It keeps asking when unsure: ${asks.length} questions in this run.)`);
  }

  if (ex) {
    const win = ex.end + SPECS.recoveryWindow;
    const tr = first(t, i => t[i] <= win && T[i] >= SPECS.recoveryLo && T[i] <= SPECS.recoveryHi, ex.end);
    if (tr !== null) add(tr, 'recovered', 'nervous', 'good', 'Cooling recovered: core temperature back to normal after exercise.');
    else if (win <= tEnd) add(win, 'not_recovered', 'nervous', 'warn', 'Not cooled down within 10 minutes after exercise.');
  }
  add(tEnd, 'end', null, 'info', 'Run finished.');
  const order = {start: 0, end: 2};
  return ev.sort((a, b) => a.t - b.t || (order[a.kind] ?? 1) - (order[b.kind] ?? 1));
}

// Traffic lights at sample i: {muscle, temperature, kidney, budget, cooling} each {state, text}.
// state: 'ok' | 'warn' | 'bad' | 'wait' | 'na'.
export function statusAt(run, i) {
  const tr = run.trajectory, t = tr.t, now = t[i], ex = exerciseOf(run);
  const g = num(tr.gO2[i]), T = num(tr.temperature[i]), qk = num(tr.qKidneyPhys[i]), bm = num(tr.budgetMargin[i]);
  let cooling;
  if (!ex) cooling = {state: 'na', text: 'Cooling recovered: no exercise'};
  else if (now < ex.end) cooling = {state: 'wait', text: 'Cooling recovered: after exercise'};
  else {
    const win = ex.end + SPECS.recoveryWindow;
    let rec = false;
    for (let j = indexAt(t, ex.end); j <= i && t[j] <= win; j++) { const v = num(tr.temperature[j]); if (v >= SPECS.recoveryLo && v <= SPECS.recoveryHi) { rec = true; break; } }
    cooling = rec ? {state: 'ok', text: 'Cooling recovered'} : now >= win ? {state: 'bad', text: 'Cooling not recovered'} : {state: 'wait', text: 'Cooling down…'};
  }
  return {
    muscle: g >= 0 ? {state: 'ok', text: 'Muscle oxygen OK'} : {state: 'bad', text: 'Muscle oxygen LOW'},
    temperature: T > SPECS.Tmax ? {state: 'bad', text: 'Temperature TOO HIGH'} : T > 38.5 ? {state: 'warn', text: 'Temperature high'} : {state: 'ok', text: 'Temperature OK'},
    kidney: qk >= SPECS.QkMin ? {state: 'ok', text: 'Kidney flow OK'} : {state: 'bad', text: 'Kidney flow LOW'},
    budget: !Number.isFinite(bm) || bm >= -SPECS.epsS5 ? {state: 'ok', text: 'Blood budget OK'} : {state: 'bad', text: 'Blood budget OVER'},
    cooling,
  };
}

// Message activity around time `now` (for the body view arrows), from the logs only.
export function activityAt(run, now) {
  const negotiation = run.config.allocator === 'admm' && (run.allocationLog ?? []).some(e => e.t <= now && e.t > now - 5 && e.budgetKnown && (e.iterations ?? 0) > 0);
  const ask = (run.infoLog ?? []).some(e => e.kind === 'info_request' && e.t <= now && e.t > now - 8);
  const reply = (run.infoLog ?? []).some(e => e.kind === 'info_reply' && e.t <= now && e.t > now - 8);
  const sharing = run.config.estimator && run.config.estimator !== 'none';
  return {sharing, sharingPulse: sharing && Math.floor(now / 5) % 2 === 0, negotiation, ask, reply};
}
