import {AGENT_SPECS} from '../core/contracts.js';
import {escapeHTML as esc,format} from './charts.js';
const locations={nervous:[300,74],respiratory:[360,190],cardiovascular:[260,235],metabolic:[300,330],renal:[365,385]};
export function bodyView(snapshot,events){
  const recent=events.filter(e=>e.type==='delivered'&&e.time<=snapshot.time&&snapshot.time-e.time<=5);
  const edges=snapshot.communication.topology.edges;
  return `<svg class="body-map" viewBox="0 0 650 600" role="group" aria-label="Body schematic with five agents and delivered communication paths">
    <defs><marker id="message-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10Z" fill="currentColor"/></marker></defs>
    <circle cx="310" cy="74" r="49" fill="#f1f5f0" stroke="#c8d5c9"/>
    <path d="M280 125 L340 125 L398 160 L452 325 Q455 347 435 348 L384 240 L375 390 L367 552 Q363 574 343 552 L313 423 L283 552 Q263 574 259 552 L250 390 L240 240 L189 348 Q170 347 173 325 L226 160Z" fill="#f1f5f0" stroke="#c8d5c9" stroke-width="2"/>
    ${edges.map(([from,to])=>{const [x,y]=locations[from],[tx,ty]=locations[to],active=recent.some(e=>e.message.from===from&&e.message.to===to);return `<path class="body-edge ${active?'delivered':''}" data-from="${from}" data-to="${to}" d="M${x} ${y} Q${from==='renal'?520:190} ${(y+ty)/2} ${tx} ${ty}" marker-end="url(#message-arrow)"><title>${from} to ${to}: ${active?'delivered within last 5 simulated seconds':'no recent delivery'}</title></path>`;}).join('')}
    ${AGENT_SPECS.map(spec=>{const a=snapshot.agents.find(a=>a.id===spec.id),[x,y]=locations[spec.id],left=['cardiovascular','metabolic','nervous'].includes(spec.id),lx=left?20:455,anchor=left?205:445;return `<a href="#system/${spec.id}" aria-label="Inspect ${spec.label}"><rect x="${left?20:x-20}" y="${y-22}" width="${left?x:650-x}" height="44" fill="transparent" pointer-events="all"/><line x1="${x}" y1="${y}" x2="${anchor}" y2="${y}" stroke="#a8b9ab"/><circle cx="${x}" cy="${y}" r="17" fill="${a.capability.impairment>0?'#b07530':'#23794b'}"/><text x="${x}" y="${y+4}" text-anchor="middle" fill="white" font-size="10">${format(a.belief)}</text><text x="${lx}" y="${y-8}" class="body-label">${esc(spec.label)}</text><text x="${lx}" y="${y+12}" class="body-detail">Capacity ${format(a.capability.available)} · Fatigue ${format(a.capability.fatigue)}</text></a>`;}).join('')}
    <text x="325" y="593" text-anchor="middle" class="body-detail">Schematic locations; not an anatomical model.</text></svg>`;
}
