import {VARIABLES} from '../core/contracts.js';
export const escapeHTML=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const format=(n,d=2)=>Number.isFinite(n)?n.toFixed(d):'—';
export const clock=t=>[Math.floor(t/3600),Math.floor(t%3600/60),Math.floor(t%60)].map(n=>String(n).padStart(2,'0')).join(':');
// Preserve min/max excursions in each display bucket; never decimate physics.
function thin(points,max=500){
  if(points.length<=max)return points;
  const out=[points[0]],size=Math.ceil(points.length/(max/2));
  for(let i=1;i<points.length-1;i+=size){
    const bucket=points.slice(i,Math.min(i+size,points.length-1));
    const min=bucket.reduce((a,b)=>a.y<b.y?a:b),max=bucket.reduce((a,b)=>a.y>b.y?a:b);
    out.push(...[min,max].sort((a,b)=>a.t-b.t));
  }
  out.push(points.at(-1));return out;
}
export function chart(series,{key,title=key,cursor=null,events=[],unit='',control=false}={}){
  const spec=VARIABLES[key],points=series.flatMap(s=>s.points).filter(p=>Number.isFinite(p.y));
  const target=spec?.[0],tolerance=spec?.[2];
  let low=Math.min(...points.map(p=>p.y),target??Infinity),high=Math.max(...points.map(p=>p.y),target??-Infinity);
  if(!Number.isFinite(low)){low=0;high=1;}
  if(spec){low=Math.min(low,target-tolerance);high=Math.max(high,target+tolerance);}
  if(control){low=0;high=1;}else{const pad=Math.max((high-low)*.15,.01);low-=pad;high+=pad;}
  const start=points.length?Math.min(...points.map(p=>p.t)):0,end=Math.max(start+60,...points.map(p=>p.t));
  const x=t=>46+(t-start)/(end-start)*510,y=v=>175-(v-low)/(high-low)*150;
  const ticks=[0,.5,1].map(f=>{const v=low+(high-low)*f;return `<line class="gridline" x1="46" x2="556" y1="${y(v)}" y2="${y(v)}"/><text x="37" y="${y(v)+3}" text-anchor="end">${format(v,Math.abs(v)<10?2:1)}</text>`;}).join('');
  const band=spec?`<rect class="band" x="46" y="${y(target+tolerance)}" width="510" height="${y(target-tolerance)-y(target+tolerance)}"/><line class="target" x1="46" x2="556" y1="${y(target)}" y2="${y(target)}"/>`:'';
  const markers=events.filter(e=>e.start<=end&&e.end>=start).flatMap(e=>[e.start,e.end]).filter(t=>t>=start&&t<=end).map(t=>`<line class="event-line" x1="${x(t)}" x2="${x(t)}" y1="25" y2="175"/>`).join('');
  const paths=series.map(s=>`<path class="trace" style="stroke:${s.color||'#167447'}" d="${thin(s.points).map((p,i)=>`${i?'L':'M'}${x(p.t).toFixed(2)},${y(p.y).toFixed(2)}`).join(' ')}"/>`).join('');
  return `<svg class="chart" viewBox="0 0 580 205" role="img" aria-label="${escapeHTML(title)} over simulated time"><title>${escapeHTML(title)}</title>${band}${ticks}${markers}${paths}${cursor===null?'':`<line x1="${x(cursor)}" x2="${x(cursor)}" y1="25" y2="175" stroke="#364e40" stroke-dasharray="3 3"/>`}<text x="46" y="197">${clock(start)}</text><text x="556" y="197" text-anchor="end">${clock(end)}</text><text x="46" y="13">${escapeHTML(unit||spec?.[5]||'relative')}</text></svg>`;
}
export function csvRun(run){
  const keys=Object.keys(run.final.state),actions=Object.keys(run.final.actions);
  return ['time_seconds,'+keys.join(',')+','+actions.map(k=>'action_'+k).join(','),...run.history.map(r=>[r.time,...keys.map(k=>r.state[k]),...actions.map(k=>r.actions[k])].join(','))].join('\n');
}
