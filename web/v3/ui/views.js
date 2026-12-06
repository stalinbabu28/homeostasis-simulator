// Analysis-page renderers (Milestone V; relabelled in milestone UI). Pure functions (packed run + UI state → HTML
// string); tested in Node. Every number shown is read from the run (trajectory, logs, metrics) or the copied study
// files; nothing is recomputed
// except display transforms (stacking, log10 of residuals, violation intervals on the stored sample grid).
import {chart, escapeHTML as esc, format, clock} from '../../visualization/charts.js';
import {AGENTS, SPECS} from '../core/contract.js';
import {TOPOLOGY_EDGES} from '../estimation/graphs.js';
import {MPC_PARAMS} from '../control/mpc_agents.js';
import {plot, strip, key, intervals, COLORS} from './plot.js';
import {expandPlanGroup} from './pack.js';
import {modeOfConfig} from './modes.js';
import {scenarioLabel, graphLabel, marginLabel, allocatorLabel, SPEC_LABELS, relabelText, relabelCell, relabelSvg} from './labels.js';

export const SHORT = Object.freeze({respiratory: 'resp', cardiovascular: 'cv', metabolic: 'met', renal: 'ren', nervous: 'nerv'});
export const AGENT_LABEL = Object.freeze({respiratory: 'Respiratory', cardiovascular: 'Cardiovascular', metabolic: 'Metabolic', renal: 'Renal', nervous: 'Nervous'});
export const EST_QUANTITIES = Object.freeze([['CO', 'Cardiac output', 'L/min'], ['CaO2', 'Arterial O₂ content', 'mL O₂/L'], ['BV', 'Blood volume', 'L'], ['Qm', 'Muscle flow Q_m', 'L/min']]);
const PLAN_GROUPS = Object.freeze({cardiovascular: [['S1', 'Predicted g_O2 (S1: g_O2 ≥ 0)', 'mL O₂/min'], ['S5', 'Predicted budget margin B̂ − Σr (S5 row)', 'L/min']],
  nervous: [['S2', `Predicted core temperature (S2: T ≤ ${SPECS.Tmax} °C)`, '°C']], renal: [['S3', `Predicted kidney flow (S3: Q_k ≥ ${SPECS.QkMin} L/min)`, 'L/min']]});

// One plain sentence per chart saying what to look for (matched on the panel title when no takeaway is passed).
export const TAKEAWAYS = Object.freeze([
  [/^Flows vs budget/, 'When the coloured flows reach the dashed budget line, the organs are competing for blood.'],
  [/^Heart rate/, 'Heart rate jumps when exercise starts and drifts up as the body heats and loses water.'],
  [/^Cardiac output/, 'Cardiac output sets the size of the budget: the more the heart pumps, the more blood there is to share.'],
  [/^Safety rules/, 'Red rows are rules broken at some point; robustness says by how much (negative means broken).'],
  [/^Core temperature/, 'The red dashed line is the 39 °C limit; after exercise the temperature should drop into the purple recovery band.'],
  [/^Muscle O₂ margin/, 'Below zero, the muscles use more oxygen than the blood brings.'],
  [/^Kidney flow/, 'Dips under the dashed line are moments when the kidneys were squeezed.'],
  [/^Budget margin/, 'Below the dashed line, more blood was promised than the heart supplies.'],
  [/^Communication graph/, 'More links means readings spread faster between organs.'],
  [/^Budget shadow price/, 'The price rises when blood is scarce; zero means everyone got what they asked for.'],
  [/^Primal and dual residuals/, 'Lower is better: how closely each negotiation had settled when it stopped.'],
  [/^Iterations per call/, 'How many rounds of offers each negotiation needed.'],
  [/^Budget used vs true budget/, 'The negotiated total (green) stays under the budget the heart believes it has (orange).'],
  [/^ADMM summary/, 'One negotiation every 5 s; the heart is the hub that collects requests and sets a price.'],
  [/^Predicted/, 'Blue dots are the plan for the next minute, grey is what really happened; the plan should stay on the safe side of the red line.'],
  [/^Slack used per decision/, 'Spikes mark decisions where the plan could not fully keep its safety rule.'],
  [/^Knowledge of/, 'Green: the organ knows the muscles are safe; amber: it is not sure; red: it knows they are not.'],
  [/g_O2 interval vs 0$/, 'An organ “knows” the muscles are safe only while the whole orange band stays above zero.'],
  [/^Per-agent knowledge seconds/, 'How long each organ knew, was unsure, or knew the opposite; factivity violations should be 0.'],
]);
const takeawayFor = title => TAKEAWAYS.find(([re]) => re.test(title))?.[1] ?? '';
const panel = (title, body, note = '', takeaway = takeawayFor(title)) => `<section class="panel"><div class="panel-header"><h3>${esc(title)}</h3>${note ? `<small>${note}</small>` : ''}</div>${takeaway ? `<p class="takeaway">${esc(takeaway)}</p>` : ''}${body}</section>`;
const modeName = run => modeOfConfig(run?.config ?? {})?.name ?? 'selected';
export const notAvailable = (what, run, why) => `<section class="panel v3-na" data-v3-na="1"><h3>${esc(what)}: not available in the ${esc(modeName(run))} mode</h3><p>This mode ${esc(why)} Pick another mode on the <a href="#/simulate">Simulate</a> page.</p></section>`;
const stat = (label, value, unit, caption = '') => `<div class="stat"><div class="label">${esc(label)}</div><strong>${value}<small>${esc(unit)}</small></strong><span class="caption">${esc(caption)}</span></div>`;
const tbl = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const num = v => (v === null || v === undefined ? NaN : v); // JSON null (NaN/∞ in the engine) → NaN
const col = (run, k) => (run.trajectory[k] ?? []).map(num);
// v2.1 chart() draws every point it is given, so samples without a value (e.g. no estimate yet) are left out here.
const pts = (t, y) => t.map((tt, i) => ({t: tt, y: y[i]})).filter(p => Number.isFinite(p.y));
const scheduleMarkers = run => (run.scenarioInfo?.schedule ?? []).flatMap(e => [{t: e.start}, {t: e.end}]);
const scheduleEvents = run => (run.scenarioInfo?.schedule ?? []).map(e => ({start: e.start, end: e.end}));

export function runSummary(run) {
  const c = run.config;
  const bits = [['Scenario', scenarioLabel(c.scenario)], ['Mode', modeName(run)], ['Seed', String(c.seed)],
    ['Communication graph', c.topology ? graphLabel(c.topology) : 'none (no estimate sharing)'], ['Flow split', allocatorLabel(c.allocator)], ['Uncertainty margin', marginLabel(c.budgetMargin)],
    ['Samples', `every ${run.trajectoryResolutionSeconds} s`]];
  return `<div class="run-summary" aria-label="Selected run">${bits.map(([k, v]) => `<span><b>${esc(k)}</b> ${esc(v)}</span>`).join('')}<span class="badge">${run.demo ? 'saved run' : 'computed in your browser'}</span></div>`;
}

// 1. Body & flows -----------------------------------------------------------------------------------------------
export function bodyView(run) {
  const t = run.trajectory.t, m = run.metrics;
  const qm = col(run, 'qMusclePhys'), qs = col(run, 'qSkinPhys'), qk = col(run, 'qKidneyPhys'), res = col(run, 'qResidual'), B = col(run, 'budget');
  const flows = plot({t, title: 'Muscle, skin and kidney flow and residual vs budget B', unit: 'L/min', markers: scheduleMarkers(run),
    stacks: [{y: qm, color: COLORS.green, label: 'Q_muscle'}, {y: qs, color: COLORS.amber, label: 'Q_skin'}, {y: qk, color: COLORS.blue, label: 'Q_kidney'},
      {y: res.map(v => Math.max(0, v)), color: '#cfd8d2', label: 'residual B − ΣQ (≥ 0 part)', opacity: 0.9}],
    series: [{y: B, color: COLORS.ink, dash: '5 4', width: 1.5}],
    shade: intervals(t, i => res[i] < 0), shadeLabel: 'ΣQ above budget (fallback)'});
  const hr = chart([{points: pts(t, col(run, 'heartRate')), color: COLORS.red}], {title: 'Heart rate', unit: 'bpm', events: scheduleEvents(run)});
  const co = chart([{points: pts(t, col(run, 'cardiacOutput')), color: COLORS.blue}], {title: 'Cardiac output', unit: 'L/min', events: scheduleEvents(run)});
  return `<div class="cards">${stat('Peak heart rate', format(m.peakHeartRate, 1), 'bpm')}${stat('Peak cardiac output', format(m.peakCardiacOutput, 2), 'L/min')}${stat('Minimum budget B', format(m.minBudget, 2), 'L/min')}${stat('Fallback', format(m.fallbackSeconds, 0), 's', 'seconds with ΣQ > B (1 s trace)')}</div>` +
    panel('Flows vs budget', flows + key([[COLORS.green, 'Q_muscle'], [COLORS.amber, 'Q_skin'], [COLORS.blue, 'Q_kidney'], ['#cfd8d2', 'residual B − ΣQ'], [COLORS.ink, 'budget B', true], ['#f3c9c4', 'ΣQ > B (shaded)']]),
      'physical flows (true state); B = (1 − f_cor)·CO − Q_brain − Q_spl') +
    `<div class="chart-grid">${panel('Heart rate', hr, 'bpm')}${panel('Cardiac output', co, 'L/min')}</div>`;
}

// 2. Safety -----------------------------------------------------------------------------------------------------
export function safetyView(run) {
  const t = run.trajectory.t, T = col(run, 'temperature'), g = col(run, 'gO2'), qk = col(run, 'qKidneyPhys'), bm = col(run, 'budgetMargin');
  const sc = run.scenarioInfo ?? {}, mk = scheduleMarkers(run);
  const s4 = sc.tExerciseEnd !== null && sc.tExerciseEnd !== undefined ? [{t0: sc.tExerciseEnd, t1: sc.tExerciseEnd + SPECS.recoveryWindow, y: SPECS.recoveryHi, label: 'S4 band', color: COLORS.purple}, {t0: sc.tExerciseEnd, t1: sc.tExerciseEnd + SPECS.recoveryWindow, y: SPECS.recoveryLo, color: COLORS.purple}] : [];
  const charts = [
    ['Core temperature', plot({t, series: [{y: T, color: COLORS.red}], hlines: [{y: SPECS.Tmax, label: `S2: T ≤ ${SPECS.Tmax} °C`}], segments: s4, shade: intervals(t, i => T[i] > SPECS.Tmax), markers: mk, unit: '°C', title: 'Core temperature with S2 and S4'}), '°C; S4: T within [36.5, 37.5] °C at some time in 600 s after exercise'],
    ['Muscle O₂ margin g_O2', plot({t, series: [{y: g, color: COLORS.green}], hlines: [{y: 0, label: 'S1: g_O2 ≥ 0'}], shade: intervals(t, i => g[i] < 0), markers: mk, unit: 'mL O₂/min', title: 'g_O2 with S1'}), 'g_O2 = E_max·CaO2·Q_m − VO2_muscle'],
    ['Kidney flow', plot({t, series: [{y: qk, color: COLORS.blue}], hlines: [{y: SPECS.QkMin, label: `S3: Q_k ≥ ${SPECS.QkMin}`}], shade: intervals(t, i => qk[i] < SPECS.QkMin), markers: mk, unit: 'L/min', title: 'Kidney flow with S3'}), 'L/min'],
    ['Budget margin B − ΣQ_cmd', plot({t, series: [{y: bm, color: COLORS.ink}], hlines: [{y: -SPECS.epsS5, label: `S5: ≥ −${SPECS.epsS5}`}], shade: intervals(t, i => bm[i] < -SPECS.epsS5), markers: mk, unit: 'L/min', title: 'Budget margin with S5'}), 'L/min'],
  ];
  const stl = run.metrics.stl, vs = run.metrics.violationSeconds;
  const rows = ['S1', 'S2', 'S3', 'S4', 'S5'].map(s => [esc(SPEC_LABELS[s]), `<span class="stl-badge stl-${stl[s].satisfied === true ? 'satisfied' : stl[s].satisfied === false ? 'violated' : 'unknown'}">${esc(stl[s].status)}</span>`,
    stl[s].robustness === null ? '–' : format(stl[s].robustness, 3), vs[s] === undefined ? '–' : String(vs[s])]);
  return panel('Safety rules (signal temporal logic)', tbl(['Rule', 'Status', 'Robustness', 'Seconds violated (1 s trace)'], rows), 'thresholds are educational-model assumptions') +
    `<p class="shared-legend">Shading: violation on the stored ${run.trajectoryResolutionSeconds} s grid (the table counts seconds on the 1 s trace). Dashed: STL thresholds. Amber markers: exercise start/end.</p>` +
    `<div class="chart-grid">${charts.map(([h, c, n]) => panel(h, c, n)).join('')}</div>`;
}

// 3. Estimation -------------------------------------------------------------------------------------------------
export function topologySvg(name) {
  const ids = AGENTS.map(a => a.id), edges = TOPOLOGY_EDGES[name] ?? [];
  const pos = Object.fromEntries(ids.map((id, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / ids.length; return [id, [150 + 95 * Math.cos(a), 120 + 95 * Math.sin(a)]]; }));
  return `<svg class="v3-topology" viewBox="0 0 300 240" role="img" aria-label="Communication graph: ${esc(graphLabel(name))}"><title>Communication graph: ${esc(graphLabel(name))}</title>${edges.map(([a, b]) => `<line x1="${pos[a][0]}" y1="${pos[a][1]}" x2="${pos[b][0]}" y2="${pos[b][1]}" stroke="#9fb7a7" stroke-width="2"/>`).join('')}${ids.map(id => `<g><circle cx="${pos[id][0]}" cy="${pos[id][1]}" r="20" fill="${COLORS.green}"/><text x="${pos[id][0]}" y="${pos[id][1] + 4}" text-anchor="middle" fill="#fff" font-size="10">${SHORT[id]}</text></g>`).join('')}</svg>`;
}
export function estimationView(run, ui = {}) {
  if (!run.trajectory.true_CO) return notAvailable('Estimation', run, 'shares no estimates (each organ uses only its own sensors).');
  const agent = ui.estAgent ?? 'cardiovascular', s = SHORT[agent], t = run.trajectory.t, e = run.metrics.estimation ?? {};
  const charts = EST_QUANTITIES.map(([q, label, unit]) => {
    const est = col(run, `est_${s}_${q}`), tru = col(run, `true_${q}`), rmse = e.rmse?.[q]?.[agent], miss = e.missingSeconds?.[q]?.[agent];
    const have = est.some(Number.isFinite);
    return panel(label, have ? chart([{points: pts(t, tru), color: COLORS.ink}, {points: pts(t, est), color: COLORS.amber}], {title: `${label}: estimate vs truth`, unit, events: scheduleEvents(run)})
      : `<p class="empty">${esc(AGENT_LABEL[agent])} never holds a ${esc(q)} estimate on this graph.</p>`,
      `${unit} · RMSE ${rmse === null || rmse === undefined ? '–' : format(rmse, 4)} · no estimate ${miss ?? '–'} s`,
      'The closer the orange estimate follows the black truth, the better this organ knows the shared quantity.');
  }).join('');
  const sel = `<label>Agent <select id="v3-est-agent">${AGENTS.map(a => `<option value="${a.id}"${a.id === agent ? ' selected' : ''}>${AGENT_LABEL[a.id]}</option>`).join('')}</select></label>`;
  const topo = `<div class="v3-topo-wrap">${topologySvg(run.config.topology)}<div>${tbl(['Graph', 'λ₂(L)', 'Spectral gap of W', 'Edges', 'Components'], [[esc(graphLabel(run.config.topology)), format(e.lambda2L, 3), format(e.spectralGapW, 3), String(e.edges ?? '–'), String(Array.isArray(e.components) ? e.components.length : e.components ?? '–')]])}<p>λ₂ is the algebraic connectivity of the graph Laplacian (0 iff disconnected); the spectral gap of the Metropolis weight matrix W sets the per-round contraction of pure consensus.</p></div></div>`;
  return panel('Communication graph', topo) + `<div class="comparison-controls">${sel}${key([[COLORS.ink, 'truth (observation time)'], [COLORS.amber, 'agent estimate']])}</div><div class="chart-grid">${charts}</div>`;
}

// 4. Negotiation (ADMM) -----------------------------------------------------------------------------------------
export function negotiationView(run) {
  if (run.config.allocator !== 'admm') return notAvailable('Negotiation', run, `does not negotiate: ${allocatorLabel(run.config.allocator).toLowerCase()}.`);
  const log = run.allocationLog.filter(e => e.budgetKnown && e.iterations !== null);
  if (!log.length) return notAvailable('Negotiation', run, 'has no ADMM call with a known budget.');
  const t = log.map(e => e.t), lg = v => (Number.isFinite(num(v)) && v > 0 ? Math.log10(v) : NaN);
  const lam = log.map(e => num(e.lambda));
  const lamPanel = run.admmPriceRecorded ? panel('Budget shadow price λ = ρ·u', plot({t, series: [{y: lam, color: COLORS.purple}], unit: 'objective units per L/min', title: 'ADMM shadow price', markers: scheduleMarkers(run)}), 'λ > 0 when the budget binds')
    : panel('Budget shadow price', '<p class="empty">λ was not recorded for this run (opt-in recording off).</p>');
  const res = panel('Primal and dual residuals at stop (log₁₀)', plot({t, series: [{y: log.map(e => lg(e.primal)), color: COLORS.blue}, {y: log.map(e => lg(e.dual)), color: COLORS.amber}], unit: 'log₁₀ L/min', title: 'ADMM residuals'}) +
    key([[COLORS.blue, 'primal ‖x − z‖'], [COLORS.amber, 'dual ρ‖Δz‖']]), 'per allocation call');
  const it = panel('Iterations per call', plot({t, series: [{y: log.map(e => e.iterations), color: COLORS.green, dots: true}], unit: 'iterations', title: 'ADMM iterations'}), `max ${Math.max(...log.map(e => e.iterations))}`);
  const bud = panel('Budget used vs true budget', plot({t, series: [{y: log.map(e => num(e.budgetTrue)), color: COLORS.ink}, {y: log.map(e => num(e.budgetUsed)), color: COLORS.amber}, {y: log.map(e => num(e.sumQcmd)), color: COLORS.green, dash: '3 3'}], unit: 'L/min', title: 'Budget used'}) +
    key([[COLORS.ink, 'true B'], [COLORS.amber, 'budget allocated (B̂ or B̂ − z·σ_B)'], [COLORS.green, 'ΣQ_cmd', true]]));
  const a = run.metrics.allocation;
  const summary = tbl(['Calls', 'Budget unknown', 'Not converged', 'Iterations mean / max', 'Messages', 'Relative gap (binding) mean'],
    [[String(a.calls), String(a.budgetUnknownCalls), String(a.notConverged), `${format(a.iterations.mean, 2)} / ${a.iterations.max ?? '–'}`, String(a.messages), a.gapBinding?.mean === null || a.gapBinding?.mean === undefined ? '–' : format(a.gapBinding.mean, 4)]]);
  return panel('ADMM summary (hub-based, server–worker; not peer-to-peer)', summary, 'one call every 5 s') + `<div class="chart-grid">${lamPanel}${res}${it}${bud}</div>`;
}

// 5. Planning (MPC) ---------------------------------------------------------------------------------------------
export function planningView(run, ui = {}) {
  if (!run.mpcPlans) return notAvailable('Planning', run, run.mpcLog ? 'was saved without MPC plan recording.' : 'does not plan ahead (only the predictive controllers do).');
  const agent = ui.planAgent ?? 'cardiovascular', decisions = run.mpcPlans.filter(d => d.agent === agent);
  if (!decisions.length) return notAvailable('Planning', run, `has no decisions for ${agent}.`);
  const idx = Math.min(decisions.length - 1, Math.max(0, ui.planIndex ?? Math.floor(decisions.length / 2))), d = decisions[idx], delta = MPC_PARAMS.delta;
  const t = run.trajectory.t;
  const actual = {S1: 'gO2', S2: 'temperature', S3: 'qKidneyPhys', S5: 'budgetMargin'};
  const value0 = {S1: d.margin0, S2: SPECS.Tmax - d.margin0, S3: d.margin0 + SPECS.QkMin};
  const panels = PLAN_GROUPS[agent].map(([gname, title, unit]) => {
    const g = expandPlanGroup(gname, d.groups[gname]); if (!g) return panel(title, '<p class="empty">No rows of this group in this decision (e.g. no B̂ yet).</p>');
    const tk = g.k.map(k => d.t + k * delta), withStart = value0[gname] !== undefined && Number.isFinite(num(value0[gname]));
    const pt = withStart ? [d.t, ...tk] : tk, pv = withStart ? [value0[gname], ...g.value.map(num)] : g.value.map(num);
    const t1 = d.t + (MPC_PARAMS.H + 1) * delta, win = t.map((tt, i) => (tt >= d.t - 60 && tt <= t1 ? i : -1)).filter(i => i >= 0);
    const series = [{t: win.map(i => t[i]), y: win.map(i => num(run.trajectory[actual[gname]][i])), color: COLORS.grey, width: 1.5}, {t: pt, y: pv, color: COLORS.blue, dots: true}];
    const slackPts = g.k.filter((_, i) => g.slack[i] > MPC_PARAMS.slackActive).map(k => ({t: d.t + k * delta, color: COLORS.red}));
    const svg = plot({series, segments: [{t0: d.t, t1, y: g.bound[0], color: COLORS.red, label: 'constraint'}], markers: slackPts, cursor: d.t, xRange: [d.t - 60, t1], unit, title,
      timeLabel: clock});
    const slackSum = g.slack.reduce((s, v) => s + num(v), 0);
    return panel(title, svg + key([[COLORS.blue, 'MPC prediction (k = 0…H)'], [COLORS.grey, 'realized (true state)'], [COLORS.red, 'constraint bound', true]]) +
      tbl(['k', 'time', 'predicted', 'bound', 'margin', 'slack'], g.k.map((k, i) => [String(k), clock(d.t + k * delta), format(num(g.value[i]), 3), format(num(g.bound[i]), 3), format(num(g.margin[i]), 3), num(g.slack[i]) > MPC_PARAMS.slackActive ? `<strong>${format(num(g.slack[i]), 4)}</strong>` : format(num(g.slack[i]), 4)])),
      `slack used Σ ${format(slackSum, 4)} ${unit}`);
  }).join('');
  const [own, , ownUnit] = PLAN_GROUPS[agent][0];
  const slackT = decisions.map(x => x.t), slackY = decisions.map(x => (x.groups[own]?.slack ?? []).reduce((s, v) => s + num(v), 0));
  const timeline = panel(`Slack used per decision (${own})`, plot({t: slackT, series: [{y: slackY, color: COLORS.red}], cursor: d.t, unit: ownUnit, title: 'Slack per decision', markers: scheduleMarkers(run)}), 'select a decision below');
  const ctl = `<div class="comparison-controls"><label>MPC agent <select id="v3-plan-agent">${Object.keys(PLAN_GROUPS).map(a => `<option value="${a}"${a === agent ? ' selected' : ''}>${AGENT_LABEL[a]}</option>`).join('')}</select></label>
    <label class="v3-grow">Decision <input id="v3-plan-index" type="range" min="0" max="${decisions.length - 1}" value="${idx}"></label><output>t = ${clock(d.t)} · status ${esc(d.status)} · ${d.iterations} QP iterations · urgency ${format(d.urgency, 3)}${d.guard ? ` · guard ${d.guard.blocked ? 'blocks r_s ≤ ' + format(d.guard.bound, 2) : 'inactive'}` : ''}</output></div>`;
  return ctl + `<div class="chart-grid">${panels}${timeline}</div><p class="shared-legend">Horizon H = ${MPC_PARAMS.H} steps of ${delta} s. k = 0 is the agent's current estimated state. Decisions applied: ${esc(JSON.stringify((d.u0 ?? []).map(v => +format(num(v), 3))))} (own action, flow request).</p>`;
}

// 6. Knowledge ---------------------------------------------------------------------------------------------------
export const STATUS_COLORS = Object.freeze({'1': '#5aa874', '-1': '#c8574f', '0': '#e1b65c'});
export function knowledgeView(run, ui = {}) {
  if (!run.knowledge?.t) return notAvailable('Knowledge', run, run.config.estimator === 'none' ? 'shares no estimates, so no organ holds an interval for the muscle oxygen margin.' : 'was saved without knowledge recording.');
  const k = run.knowledge, t = k.t;
  const guard = (run.mpcLog ?? []).filter(e => e.agent === 'nervous' && e.guard?.blocked).map(e => ({t: e.t, color: '#3d2f6b', title: `guard blocks r_s at ${clock(e.t)}`}));
  const reqs = (run.infoLog ?? []).filter(e => e.kind === 'info_request').map(e => ({t: e.t, color: COLORS.blue, top: true, title: `info_request at ${clock(e.t)}`}));
  // Organ names sit in an HTML column (full name; the short form only on narrow screens, via CSS).
  const strips = `<div class="k-strips">${AGENTS.map(a => `<div class="k-row"><span class="k-label"><span class="k-full">${esc(AGENT_LABEL[a.id])}</span><span class="k-abbr" aria-hidden="true">${esc(SHORT[a.id])}</span></span>${strip({t, values: k[`ep_${SHORT[a.id]}`], colors: STATUS_COLORS, label: `${AGENT_LABEL[a.id]} knowledge over time`, xRange: [t[0], t.at(-1)], marks: a.id === 'nervous' ? [...guard, ...reqs] : [], showLabel: false})}</div>`).join('')}</div>`;
  const agent = ui.kAgent ?? 'nervous', s = SHORT[agent];
  const lo = k[`ep_${s}_lo`].map(num), hi = k[`ep_${s}_hi`].map(num);
  const interval = plot({t, bands: [{lo, hi, color: COLORS.amber, opacity: 0.35}], series: [{t: run.trajectory.t, y: col(run, 'gO2'), color: COLORS.ink, width: 1.3}], hlines: [{y: 0, label: 'g_O2 = 0'}],
    unit: 'mL O₂/min', title: `${AGENT_LABEL[agent]}: g_O2 interval`, markers: agent === 'nervous' ? reqs : []});
  const ep = run.metrics.epistemic?.agents ?? {};
  const rows = AGENTS.map(a => { const m = ep[a.id] ?? {}; return [AGENT_LABEL[a.id], String(m.knows ?? '–'), String(m.knowsNot ?? '–'), String(m.unknown ?? '–'), String(m.noEstimate ?? '–'), m.coverage === null || m.coverage === undefined ? '–' : format(m.coverage, 3), String(m.factivityViolations ?? '–')]; });
  const g = run.metrics.epistemic?.guard, info = run.metrics.epistemic?.info;
  const sel = `<label>Interval of <select id="v3-k-agent">${AGENTS.map(a => `<option value="${a.id}"${a.id === agent ? ' selected' : ''}>${AGENT_LABEL[a.id]}</option>`).join('')}</select></label>`;
  return panel('Knowledge of muscleO2Safe (g_O2 ≥ 0) per agent', strips + `<div class="chart-key"><span><span class="legend-dot" style="background:${STATUS_COLORS['1']}"></span>knows</span><span><span class="legend-dot" style="background:${STATUS_COLORS['-1']}"></span>knows not</span><span><span class="legend-dot" style="background:${STATUS_COLORS['0']}"></span>does not know whether</span>${guard.length ? '<span><span class="key-line" style="background:#3d2f6b"></span>guard blocks (nervous, lower half)</span>' : ''}${reqs.length ? `<span><span class="key-line" style="background:${COLORS.blue}"></span>info_request (nervous, upper half)</span>` : ''}</div>`,
    `interval ĝ ± ${run.metrics.epistemic?.z ?? 2}σ̂; confidence-based knowledge, not exact`) +
    `<div class="comparison-controls">${sel}</div>` + panel(`${AGENT_LABEL[agent]}: g_O2 interval vs 0`, interval + key([[COLORS.amber, 'interval [ĝ − zσ̂, ĝ + zσ̂]'], [COLORS.ink, 'true g_O2 (recorded trajectory)'], [COLORS.red, 'g_O2 = 0', true]])) +
    panel('Per-agent knowledge seconds (1 s monitor)', tbl(['Agent', 'Knows s', 'Knows-not s', 'Does not know s', 'No estimate s', 'Coverage', 'Factivity violations'], rows),
      g ? `guard active ${g.activeSeconds} s · blocked decisions ${g.blockedDecisions}${info ? ` · info_request ${info.info_request} · info_reply ${info.info_reply}` : ''}` : 'no epistemic guard in this controller');
}

// 7. Results (study_01 files; parsed, never recomputed) ------------------------------------------------------------
export function parseMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n'), blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) blocks.push({type: 'heading', level: m[1].length, text: m[2]});
    else if ((m = l.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/))) blocks.push({type: 'image', alt: m[1], src: m[2]});
    else if (l.trim().startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())); i++; }
      i--;
      const body = rows.filter((r, j) => !(j === 1 && r.every(c => /^:?-+:?$/.test(c))));
      blocks.push({type: 'table', head: body[0], rows: body.slice(1)});
    } else if (/^\s*- /.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*- /.test(lines[i])) {
        let item = lines[i].replace(/^\s*- /, '');
        while (i + 1 < lines.length && lines[i + 1].trim() && !/^(\s*- |#|\||!\[)/.test(lines[i + 1])) item += ' ' + lines[++i].trim();
        items.push(item); i++;
      }
      i--;
      blocks.push({type: 'list', items});
    } else {
      let text = l;
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#|\||!\[|- )/.test(lines[i + 1].trim())) text += ' ' + lines[++i];
      blocks.push({type: 'paragraph', text});
    }
  }
  return blocks;
}
// Plain headings for the study report sections (the copied report keeps its own wording).
export const RESULT_HEADINGS = Object.freeze([
  [/^H1b\b/, 'Communication graph with a dehydrated start'], [/^H1\b/, 'Communication graph and estimation accuracy'],
  [/^H2\b/, 'Splitting the budget: estimated budget and negotiation'], [/^H3\b/, 'Controller comparison'],
  [/^H4\b/, 'Knowledge: the cost of not knowing'], [/^H5\b/, 'Sensitivity to assumed parameters'],
  [/^Validation against literature/, 'Comparison with the literature (one seed, ring graph)'], [/^Limitations/, 'Limitations'],
]);
// Report paragraphs left out of the page: provenance, method details and cross-references to other report files.
const SKIP_PARAGRAPH = /^(\*\*Method\.\*\*|Generated by|Solver caps|Read from|Sources:|H1b below|Why )/;
const inline = s => esc(relabelCell(s)).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
const heading = (level, text) => {
  if (level <= 2) { const h = RESULT_HEADINGS.find(([re]) => re.test(text)); return h ? h[1] : null; }
  return relabelText(text);
};
// svgs: {'figures/x.svg': '<svg…>'} (text of the copied study files). Sections without a plain heading (the report
// title and preamble) are left out; within sections, method/provenance paragraphs are left out.
export function resultsView(md, svgs = {}) {
  if (md === null || md === undefined) return '<section class="panel"><p class="empty">Loading the study results…</p></section>';
  const out = [];
  let open = false, skip = true;
  for (const b of parseMarkdown(md)) {
    if (b.type === 'heading' && b.level <= 2) {
      if (open) out.push('</section>');
      const h = heading(b.level, b.text); open = false; skip = !h;
      if (h) { out.push(`<section class="panel results-section"><h2>${esc(h)}</h2>`); open = true; }
      continue;
    }
    if (skip) continue;
    if (b.type === 'heading') out.push(`<h3>${esc(heading(b.level, b.text))}</h3>`);
    else if (b.type === 'table') out.push(`<div class="table-wrap"><table><thead><tr>${b.head.map(h => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    else if (b.type === 'image') out.push(svgs[b.src] ? `<figure class="study-figure" aria-label="${esc(relabelText(b.alt))}">${relabelSvg(svgs[b.src])}<figcaption>${esc(relabelText(b.alt))}</figcaption></figure>` : `<p class="empty">Figure “${esc(relabelText(b.alt))}” could not be loaded.</p>`);
    else if (b.type === 'list') out.push(`<ul>${b.items.map(it => `<li>${inline(it)}</li>`).join('')}</ul>`);
    else if (!SKIP_PARAGRAPH.test(b.text)) out.push(`<p>${inline(b.text.replace(/^\*\*Question\.\*\*\s*/, '**Question:** '))}</p>`);
  }
  if (open) out.push('</section>');
  return out.join('');
}
export const figureRefs = md => parseMarkdown(md).filter(b => b.type === 'image').map(b => b.src);

export const VIEWS = Object.freeze({body: bodyView, safety: safetyView, estimation: estimationView, negotiation: negotiationView, planning: planningView, knowledge: knowledgeView});
