// Glossary of the terms used in the app; `withTerms` turns [[id]] / [[id|text]] markers into links with a tooltip.
import {escapeHTML as esc} from '../../visualization/charts.js';

export const GLOSSARY = Object.freeze([
  {id: 'budget', term: 'Blood budget', def: 'The blood the heart pumps per minute minus what the brain, heart muscle and gut take first. Muscles, skin and kidneys must share it.'},
  {id: 'cardiac', term: 'Cardiac output', def: 'How much blood the heart pumps per minute (heart rate × blood per beat).'},
  {id: 'gO2', term: 'Muscle-oxygen margin', def: 'Oxygen the blood brings to the muscles minus the oxygen they use. Below zero the muscles are short of oxygen.'},
  {id: 'consensus', term: 'Consensus', def: 'Organs repeatedly average their estimates with their neighbours so that everyone ends up with a similar picture.'},
  {id: 'graph', term: 'Communication graph', def: 'Which organs can send readings to which. Fully connected: everyone talks to everyone; ring: each organ talks to two neighbours.'},
  {id: 'admm', term: 'ADMM (negotiation)', def: 'A step-by-step negotiation: the heart (hub) collects blood requests, announces a price, and organs adjust until the total fits the budget. Server–worker, not peer-to-peer.'},
  {id: 'price', term: 'Shadow price', def: 'The negotiation’s price of blood: high when blood is scarce, zero when everyone gets what they ask for.'},
  {id: 'mpc', term: 'MPC (planning ahead)', def: 'Model predictive control: each organ predicts the next minute with a simplified model, picks the best plan that respects its safety rule, applies the first step and re-plans 5 s later.'},
  {id: 'stl', term: 'Safety rules (STL)', def: 'Signal temporal logic: precise rules over time such as “always below 39 °C” or “within 10 minutes after exercise, back to normal”. Checked over the whole run.'},
  {id: 'robustness', term: 'Robustness', def: 'How far a run stayed from breaking a safety rule: positive means kept with room to spare, negative means broken by that much.'},
  {id: 'knows', term: 'Knows', def: 'An organ knows the muscles are safe only when its whole uncertainty interval for the muscle-oxygen margin is above zero; if the interval straddles zero it does not know.'},
  {id: 'guard', term: 'Epistemic guard', def: 'In the Knowledge-aware mode: the nervous system holds back extra skin blood (a risky action for the muscles) while it does not know the muscles are safe.'},
  {id: 'margin', term: 'Uncertainty margin', def: 'A safety cushion: the hub plans with its budget estimate minus two standard deviations of its uncertainty.'},
  {id: 'seed', term: 'Random seed', def: 'Sensors are noisy; the seed fixes the noise so the same seed always gives exactly the same run.'},
  {id: 'hub', term: 'Hub', def: 'The heart (cardiovascular agent) in the negotiation: it collects requests and announces the price.'},
].map(g => Object.freeze(g)));
const BY_ID = Object.fromEntries(GLOSSARY.map(g => [g.id, g]));

// Escape `text`, then turn [[id]] / [[id|label]] into glossary links (title = definition for a hover tooltip).
export function withTerms(text) {
  return esc(text).replace(/\[\[([a-zA-Z0-9]+)(?:\|([^\]]+))?\]\]/g, (m, id, label) => {
    const g = BY_ID[id]; if (!g) return label ?? id;
    return `<a class="term" href="#/glossary" data-term="${id}" title="${esc(g.def)}">${label ?? g.term}</a>`;
  });
}
export const stripTerms = text => String(text).replace(/\[\[([a-zA-Z0-9]+)(?:\|([^\]]+))?\]\]/g, (m, id, label) => label ?? BY_ID[id]?.term ?? id);
export const glossaryPage = () => `<section class="panel"><dl class="glossary">${GLOSSARY.map(g => `<div id="term-${g.id}"><dt>${esc(g.term)}</dt><dd>${esc(g.def)}</dd></div>`).join('')}</dl></section>`;
