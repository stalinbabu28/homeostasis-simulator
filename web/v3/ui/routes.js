// Page map of the web app. Routes are '#/<id>'; the empty hash and unknown routes resolve to the main screen.
// Intros may contain glossary markers [[id]] / [[id|text]] (glossary.js).
export const PAGES = Object.freeze([
  {id: 'simulate', title: 'Simulate', group: 'main',
    intro: 'Pick a situation and how the organs work together, then press Start. The body shows where the blood goes; the panel on the right explains what is happening.'},
  {id: 'compare', title: 'Compare', group: 'main',
    intro: 'Run two modes on the same situation side by side and read which one kept the body safer.'},
  {id: 'about', title: 'About', group: 'main',
    intro: 'What this project is, the question it asks, and how to read the app.'},
  {id: 'safety', title: 'Safety rules', group: 'hood', view: 'safety',
    intro: 'Five safety rules are checked over the whole run using [[stl|signal temporal logic]]: the muscles must get enough oxygen, core temperature must stay below 39 °C, the kidneys need at least 0.6 L/min of blood, the organs must not be promised more blood than the heart supplies, and after exercise the body should cool back down within 10 minutes.'},
  {id: 'estimation', title: 'Sharing readings', group: 'hood', view: 'estimation',
    intro: 'Each organ senses only a few things. In the modes that share readings, organs pass their estimates to neighbours on the [[graph|communication graph]] every 5 s and average them ([[consensus]]), so every organ gets a picture of shared quantities such as [[cardiac|cardiac output]].'},
  {id: 'negotiation', title: 'Splitting the blood', group: 'hood', view: 'negotiation',
    intro: 'In the Cooperating, Predictive and Knowledge-aware modes the organs negotiate how to split the [[budget|blood budget]] every 5 s. The heart is the [[hub]]: it collects requests and returns a [[price]] that rises when blood is scarce ([[admm|ADMM]]).'},
  {id: 'planning', title: 'Planning ahead', group: 'hood', view: 'planning',
    intro: 'In the Predictive and Knowledge-aware modes each organ plans the next minute with a simplified model ([[mpc|MPC]]) and keeps its safety rule as a constraint. Pick one decision to compare the plan with what actually happened.'},
  {id: 'knowledge', title: 'What organs know', group: 'hood', view: 'knowledge',
    intro: 'An organ [[knows|knows]] the muscles are safe only when its whole uncertainty interval for the [[gO2|muscle-oxygen margin]] is above zero. In the Knowledge-aware mode the nervous system holds back extra skin blood while it is unsure ([[guard|epistemic guard]]) and may ask the heart for a fresh reading.'},
  {id: 'results', title: 'Study results', group: 'hood',
    intro: 'Key tables and figures from the full study (many seeds per setting). Numbers are copied unchanged from the generated study report; nothing is recomputed in the browser.'},
  {id: 'model', title: 'The maths', group: 'hood',
    intro: 'The equations of the simulated body, grouped by subsystem, with every parameter’s current value, classification and source.'},
  {id: 'glossary', title: 'Glossary', group: 'hood',
    intro: 'Short explanations of the terms used in this app. Dotted-underlined words elsewhere show the same explanation when you hover or tap them.'},
].map(p => Object.freeze(p)));
export const NAV_GROUPS = Object.freeze([
  {id: 'main', label: 'Main'},
  {id: 'hood', label: 'Under the hood'},
]);
export const DEFAULT_PAGE = 'simulate';
// Older route names still land somewhere sensible.
export const ALIASES = Object.freeze({overview: 'about', simulation: 'simulate', circulation: 'simulate'});
export const pageById = id => PAGES.find(p => p.id === id) ?? null;
// '#/safety', '#safety', '/safety' and 'safety' all resolve; anything else → the main screen.
export function pageFromHash(hash) {
  const id = String(hash ?? '').replace(/^#/, '').replace(/^\//, '').replace(/\/$/, '');
  return pageById(ALIASES[id] ?? id) ?? pageById(DEFAULT_PAGE);
}
export const href = id => `#/${id}`;
export const navLinks = active => NAV_GROUPS.map(g => `<div class="nav-label">${g.label}</div><nav aria-label="${g.label}">${PAGES.filter(p => p.group === g.id)
  .map(p => `<a href="${href(p.id)}"${p.id === active ? ' class="active" aria-current="page"' : ''}>${p.title}</a>`).join('')}</nav>`).join('');
