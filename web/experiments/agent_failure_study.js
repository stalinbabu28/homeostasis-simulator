import {access,mkdir,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Simulation} from '../simulation/engine.js';
import {VERSION,VARIABLES} from '../core/contracts.js';
import {evaluatePropertyLibrary} from '../verification/properties.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const outputDir=resolve(root,'results/agent_failure');
const SCENARIOS=Object.freeze([
  {id:'respiratory_low_oxygen_fault',disabledAgent:'respiratory',label:'Low oxygen fault',schedule:[{type:'oxygen_fault',start:60,end:360,magnitude:.6}],focus:'spo2',iaeVariable:'paO2'},
  {id:'cardiovascular_exercise',disabledAgent:'cardiovascular',label:'Exercise',schedule:[{type:'exercise',start:60,end:360,magnitude:.7}],focus:'perfusion'},
  {id:'metabolic_glucose_drain',disabledAgent:'metabolic',label:'Glucose drain',schedule:[{type:'glucose_drain',start:60,end:360,magnitude:1}],focus:'glucose'},
  {id:'renal_fluid_loss',disabledAgent:'renal',label:'Fluid loss',schedule:[{type:'fluid_loss',start:60,end:360,magnitude:.8}],focus:'hydration'},
  {id:'nervous_heat',disabledAgent:'nervous',label:'Heat exposure',schedule:[{type:'heat',start:60,end:360,magnitude:.8}],focus:'temperature'},
]);
const DURATION=900;
const BASELINE=Object.freeze({mode:'cooperative',dt:1,environment:'temperate',scenario:'baseline',memory:true,messages:true,coordination:true,assistance:true,fatigue:true,topology:'original',messageDelay:0,messageTTL:30,allocationStrategy:'greedy',capacity:1,record:true,recordEvery:1});
const DISPLAY=Object.freeze({heartRate:['Heart rate','bpm'],temperature:['Body temperature','°C'],spo2:['Oxygen saturation','%'],glucose:['Blood glucose','mg/dL'],hydration:['Hydration','relative'],perfusion:['Perfusion','relative']});

function extrema(samples,key){const vals=samples.map(p=>p.state[key]);return {minimum:Math.min(...vals),maximum:Math.max(...vals)};}
function summarizeAgentControls(samples){
  return Object.fromEntries(samples[0].agents.map(({id})=>{
    const keys=[...new Set(samples.flatMap(p=>Object.keys(p.agents.find(a=>a.id===id).action)))];
    const controls=Object.fromEntries(keys.map(key=>[key,{maximumRequested:Math.max(...samples.map(p=>p.agents.find(a=>a.id===id).action[key]||0)),maximumApplied:Math.max(...samples.map(p=>p.actions[key]||0)),finalRequested:samples.at(-1).agents.find(a=>a.id===id).action[key]||0}]));
    return [id,controls];
  }));
}
function runOne(configuration){
  const sim=new Simulation({...configuration,record:true,recordEvery:1});sim.advance(DURATION);
  const exported=sim.export(),trajectory=exported.history.map(frame=>({time:frame.time,state:frame.state,actions:frame.actions,agentActions:Object.fromEntries(frame.agents.map(a=>[a.id,{action:a.action,belief:a.belief,peer:a.peer}]))}));
  const focused=SCENARIOS.find(s=>s.disabledAgent===configuration.disabledAgent&&s.schedule.length===configuration.schedule.length&&s.schedule[0]?.type===configuration.schedule[0]?.type);
  return {configuration:exported.configuration,durationSeconds:DURATION,metrics:exported.metrics,communication:exported.communication,finalState:exported.final.state,extrema:Object.fromEntries(Object.keys(DISPLAY).map(key=>[key,extrema(trajectory,key)])),agentControls:summarizeAgentControls(exported.history),stl:evaluatePropertyLibrary(exported.history,{schedule:exported.configuration.schedule,environment:exported.configuration.environment}),trajectory,focus:focused?.focus||null};
}
const runConfig=(disabledAgent,schedule)=>({...BASELINE,disabledAgent,schedule});

export function runAgentFailureStudy(){
  const neutral=runOne(runConfig(null,[]));
  const matched=SCENARIOS.map(scenario=>{
    const allEnabled=runOne(runConfig(null,scenario.schedule));
    const disabled=runOne(runConfig(scenario.disabledAgent,scenario.schedule));
    const key=scenario.focus,iaeKey=scenario.iaeVariable||key;
    return {id:scenario.id,label:scenario.label,disabledAgent:scenario.disabledAgent,disturbance:scenario.schedule[0],focusVariable:key,iaeVariable:iaeKey,allEnabled,disabled,delta:{meanIAE:disabled.metrics.meanIAE-allEnabled.metrics.meanIAE,focusIAE:disabled.metrics.variables[iaeKey].iae-allEnabled.metrics.variables[iaeKey].iae,focusFinal:disabled.finalState[key]-allEnabled.finalState[key],focusMinimum:disabled.extrema[key].minimum-allEnabled.extrema[key].minimum,focusMaximum:disabled.extrema[key].maximum-allEnabled.extrema[key].maximum,perVariableIAE:Object.fromEntries(Object.keys(VARIABLES).map(variable=>[variable,disabled.metrics.variables[variable].iae-allEnabled.metrics.variables[variable].iae])),finalState:Object.fromEntries(Object.keys(disabled.finalState).map(variable=>[variable,disabled.finalState[variable]-allEnabled.finalState[variable]])),extrema:Object.fromEntries(Object.keys(DISPLAY).map(variable=>[variable,{minimum:disabled.extrema[variable].minimum-allEnabled.extrema[variable].minimum,maximum:disabled.extrema[variable].maximum-allEnabled.extrema[variable].maximum}])),settlingSeconds:Object.fromEntries(Object.keys(VARIABLES).map(variable=>{const on=allEnabled.metrics.variables[variable].settlingSeconds,off=disabled.metrics.variables[variable].settlingSeconds;return [variable,on===null||off===null?null:off-on];})),stl:Object.fromEntries(allEnabled.stl.map(property=>[property.propertyId,{disabledStatus:disabled.stl.find(p=>p.propertyId===property.propertyId).status,disabledRobustness:disabled.stl.find(p=>p.propertyId===property.propertyId).robustness,deltaRobustness:disabled.stl.find(p=>p.propertyId===property.propertyId).robustness===null||property.robustness===null?null:disabled.stl.find(p=>p.propertyId===property.propertyId).robustness-property.robustness}]))}};
  });
  return {version:VERSION,label:'HomeoSim controller ablation / agent failure study v1',experiment:'agent-controller-ablation-v1',interpretation:'Controller unavailability from simulation start. Physiological processes remain active in unchanged environment equations; this does not model biological organ failure.',comparison:'For every metric delta, disabled-agent run minus matched all-enabled run.',durationSeconds:DURATION,baselineConfiguration:BASELINE,neutralAllEnabled:neutral,scenarios:matched};
}

function xml(value){return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');}
function lineFigure(title,key,comparison){
  const [label,unit]=DISPLAY[key],w=1000,h=540,left=105,right=35,top=75,bottom=80,innerW=w-left-right,innerH=h-top-bottom;
  const normal=comparison.allEnabled.trajectory,failed=comparison.disabled.trajectory,values=[...normal.map(p=>p.state[key]),...failed.map(p=>p.state[key])],lo=Math.min(...values),hi=Math.max(...values),pad=(hi-lo||1)*.12,min=lo-pad,max=hi+pad;
  const x=t=>left+t/DURATION*innerW,y=v=>top+(max-v)/(max-min)*innerH;
  const path=data=>data.map((p,i)=>`${i?'L':'M'}${x(p.time).toFixed(2)},${y(p.state[key]).toFixed(2)}`).join(' ');
  const ticks=Array.from({length:6},(_,i)=>{const val=min+(max-min)*i/5,yy=y(val);return `<line x1="${left}" y1="${yy}" x2="${w-right}" y2="${yy}" stroke="#e1e5e5"/><text x="${left-12}" y="${yy+5}" text-anchor="end" font-size="14" fill="#334">${val.toFixed(key==='hydration'?3:2)}</text>`;}).join('');
  const xTicks=[0,60,180,360,600,900].map(t=>`<text x="${x(t)}" y="${h-bottom+28}" text-anchor="middle" font-size="14" fill="#334">${t}</text>`).join('');
  const start=x(comparison.disturbance.start),end=x(comparison.disturbance.end);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fff"/><text x="${w/2}" y="32" text-anchor="middle" font-size="22" font-weight="700" fill="#172b32">${xml(title)}</text><rect x="${start}" y="${top}" width="${end-start}" height="${innerH}" fill="#f2e1c7" opacity=".62"/><text x="${(start+end)/2}" y="${top+18}" text-anchor="middle" font-size="12" fill="#694e2c">disturbance</text>${ticks}<line x1="${left}" y1="${top+innerH}" x2="${w-right}" y2="${top+innerH}" stroke="#293b40"/><line x1="${left}" y1="${top}" x2="${left}" y2="${top+innerH}" stroke="#293b40"/><path d="${path(normal)}" fill="none" stroke="#287e70" stroke-width="3"/><path d="${path(failed)}" fill="none" stroke="#bf5c4c" stroke-width="3"/><text x="${w/2}" y="${h-18}" text-anchor="middle" font-size="16" fill="#26373d">Simulated time (seconds)</text><text transform="translate(25 ${h/2}) rotate(-90)" text-anchor="middle" font-size="16" fill="#26373d">${xml(label)} (${xml(unit)})</text>${xTicks}<line x1="${w-350}" y1="48" x2="${w-315}" y2="48" stroke="#287e70" stroke-width="3"/><text x="${w-305}" y="53" font-size="14" fill="#26373d">All enabled</text><line x1="${w-200}" y1="48" x2="${w-165}" y2="48" stroke="#bf5c4c" stroke-width="3"/><text x="${w-155}" y="53" font-size="14" fill="#26373d">${xml(comparison.disabledAgent)} disabled</text></svg>`;
}
export function summaryFigure(study){
  const w=1000,h=480,left=95,top=90,barW=92,gap=85,baseY=270,vals=study.scenarios.map(s=>s.delta.meanIAE),max=Math.max(1,...vals.map(Math.abs)),scale=150/max;
  const bars=study.scenarios.map((s,i)=>{const x=left+i*(barW+gap),v=s.delta.meanIAE,barH=Math.abs(v)*scale,y=v>=0?baseY-barH:baseY;return `<rect x="${x}" y="${y}" width="${barW}" height="${barH}" fill="${v>=0?'#bb6252':'#398576'}"/><text x="${x+barW/2}" y="${v>=0?y-10:y+barH+20}" text-anchor="middle" font-size="15" fill="#26373d">${v.toFixed(2)}</text><text x="${x+barW/2}" y="${baseY+35}" text-anchor="middle" font-size="13" fill="#26373d">${xml(s.disabledAgent)}</text>`;}).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="white"/><text x="${w/2}" y="34" text-anchor="middle" font-size="21" font-weight="700" fill="#172b32">Change in fixed-reference mean IAE (disabled − all enabled)</text><text x="${w/2}" y="60" text-anchor="middle" font-size="13" fill="#58666b">Positive means more deviation from resting targets; not a clinical score</text><line x1="${left-15}" y1="${baseY}" x2="${w-40}" y2="${baseY}" stroke="#35474c"/>${bars}<text x="${w/2}" y="430" text-anchor="middle" font-size="14" fill="#26373d">Agent disabled</text><text x="${left-35}" y="${baseY-8}" text-anchor="end" font-size="13" fill="#26373d">0</text><text transform="translate(25 230) rotate(-90)" text-anchor="middle" font-size="13" fill="#26373d">Δ mean IAE (normalized error × seconds)</text></svg>`;
}
function summaryMarkdown(study){
  const rows=study.scenarios.map(s=>`| ${s.label} | ${s.disabledAgent} | ${s.iaeVariable} IAE: ${s.allEnabled.metrics.variables[s.iaeVariable].iae.toFixed(4)} → ${s.disabled.metrics.variables[s.iaeVariable].iae.toFixed(4)} (${s.delta.focusIAE>=0?'+':''}${s.delta.focusIAE.toFixed(4)}) | ${s.delta.meanIAE>=0?'+':''}${s.delta.meanIAE.toFixed(4)} | ${s.disabled.stl.filter(p=>p.status==='violated').length} | ${s.disabled.stl.filter(p=>p.status==='unknown').length} |`).join('\n');
  return `# Controller failure / agent ablation results\n\nStudy: ${study.experiment} · model ${study.version} · ${study.durationSeconds} simulated seconds. Failure means the selected controller is unavailable from t=0; the environment equations and physiological processes remain active.\n\n## Matched comparisons\n\n| Disturbance | Disabled controller | Focus-variable IAE (normal → disabled; Δ) | Mean IAE Δ | Disabled-run STL violations | Disabled-run STL unknown |\n|---|---|---|---:|---:|---:|\n${rows}\n\nMean IAE is a fixed-resting-reference comparison metric. Positive values indicate greater deviation from model resting targets, not clinical harm. STL unknown results are incomplete or lack a valid anchor and are not violations. For full trajectories, extrema, communication, request/grant records and STL margins, see [study_v1.json](study_v1.json).\n\n## Reproduction\n\nFrom the repository root, run \`node web/experiments/agent_failure_study.js\`. The script refuses to overwrite any existing output in this directory. It runs one all-enabled neutral regression and five matched pairs with deterministic 900-second, 1-second-step configurations.\n`;
}
export async function writeAgentFailureStudy(study=runAgentFailureStudy(),directory=outputDir){
  const destination=resolve(directory),figuresDir=resolve(destination,'figures'),configsDir=resolve(destination,'configurations');
  await mkdir(figuresDir,{recursive:true});await mkdir(configsDir,{recursive:true});
  const files=[['study_v1.json',JSON.stringify(study,null,2)+'\n'],['summary.md',summaryMarkdown(study)],['configurations/canonical_v1.json',JSON.stringify({version:study.version,durationSeconds:DURATION,baseline:BASELINE,neutralRegression:{disabledAgent:null,schedule:[]},matchedScenarios:SCENARIOS,disturbanceSemantics:'Scheduled events use existing half-open [start,end) semantics.',failureSemantics:'One controller disabled from simulation start; it neither observes, decides, sends nor receives; underlying physiology is unchanged.'},null,2)+'\n'],...study.scenarios.flatMap(s=>[[`figures/${s.id}_${s.focusVariable}.svg`,lineFigure(`${s.label}: ${DISPLAY[s.focusVariable][0]}`,s.focusVariable,s)]]),['figures/summary_mean_iae_delta.svg',summaryFigure(study)]];
  for(const [relative] of files){const target=resolve(destination,relative);try{await access(target);throw new Error(`Refusing to overwrite existing output: ${target}`);}catch(error){if(error.code!=='ENOENT')throw error;}}
  for(const [relative,content] of files){try{await writeFile(resolve(destination,relative),content,{flag:'wx'});}catch(error){if(error.code==='EEXIST')throw new Error(`Refusing to overwrite existing output: ${resolve(destination,relative)}`);throw error;}}
  return files.map(([relative])=>relative);
}

const isMain=process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url;
if(isMain){const study=runAgentFailureStudy();const destination=process.argv[2]?resolve(process.argv[2]):outputDir;const files=await writeAgentFailureStudy(study,destination);console.log(JSON.stringify({experiment:study.experiment,runCount:1+study.scenarios.length*2,outputDirectory:destination,files,summary:study.scenarios.map(s=>({agent:s.disabledAgent,scenario:s.label,meanIAEDelta:s.delta.meanIAE,focusIaeDelta:s.delta.focusIAE,stl:s.disabled.stl.map(p=>({id:p.propertyId,status:p.status,robustness:p.robustness}))}))},null,2));}
