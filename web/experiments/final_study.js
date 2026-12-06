import {mkdir,writeFile,readFile,access} from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import {dirname,resolve,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Simulation} from '../simulation/engine.js';
import {VERSION,VARIABLES,PRESETS,TARGETS} from '../core/contracts.js';
import {evaluatePropertyLibrary} from '../verification/properties.js';
import {compareEpistemicStudy} from './runner.js';
import {evaluateEpistemicPropertyLibrary} from '../verification/epistemic_properties.js';
import {buildPhysiologicalWorlds,createEpistemicModel,distributedKnowledge,evaluateEpistemicFormula,epistemicMetrics,indistinguishableWorlds,knows,observationSignature,proposition,summarizeKnowledge} from '../verification/epistemic.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const DEFAULT_OUTPUT=resolve(root,'results/final_experiments');
const BASELINE=Object.freeze({dt:1,environment:'temperate',mode:'cooperative',topology:'original',messageDelay:0,messageTTL:30,memory:true,messages:true,coordination:true,capacity:1,allocationStrategy:'greedy'});
const STUDY_SCENARIOS=Object.freeze([
  {id:'neutral_baseline',label:'Neutral baseline',schedule:[]},
  {id:'exercise',label:'Exercise',schedule:PRESETS.exercise},
  {id:'heat',label:'Heat exposure',schedule:PRESETS.fever},
  {id:'low_oxygen_environment',label:'Low-oxygen environment',schedule:[{type:'environment',start:60,end:360,environment:'low_oxygen'}]},
  {id:'exercise_heat',label:'Combined exercise and heat',schedule:PRESETS.conflict},
  {id:'fluid_loss',label:'Dehydration / fluid loss',schedule:PRESETS.dehydration},
  {id:'glucose_disturbance',label:'Glucose disturbance',schedule:PRESETS.glucose_drop},
]);
const TOPOLOGIES=['original','no_communication','bidirectional_ring','fully_connected'];
const CAPACITIES=[1,.5,.3];
const COLORS=['#286a8a','#b26a3f','#678a56','#8c69a6','#c09532','#49609b','#a64f5d'];
const VARIABLE_UNITS={heartRate:'bpm',temperature:'°C',spo2:'%',glucose:'mg/dL',hydration:'relative',perfusion:'relative',paO2:'mmHg',co2:'mmHg',lactate:'mmol/L',hemoglobin:'g/dL',insulinEffect:'relative',respiratoryRate:'/min',oxygenDelivery:'relative',oxygenContent:'relative'};

function runSimulation(options,duration,{captureTrajectory=false,traceEvery=30,actionEvery=5,record=false}={}){
  const sim=new Simulation({...BASELINE,scenario:'baseline',...options,record,recordEvery:1});
  const trajectory=captureTrajectory?[{time:sim.time,state:sim.snapshot().state}]:[];
  const trace=[{time:sim.time,state:sim.snapshot().state}],actionTrace=[];
  while(sim.time<duration){
    const state=sim.step(),time=sim.time;
    if(captureTrajectory)trajectory.push({time,state});
    if(time%traceEvery===0||time===duration)trace.push({time,state});
    if(time%actionEvery===0||time===duration){
      const sample=sim.snapshot();
      actionTrace.push({time,applied:sample.actions,requests:sample.requests,agents:sample.agents.map(agent=>({id:agent.id,observation:agent.observation,belief:agent.belief,peerUrgency:agent.peer,requestedAction:agent.action}))});
    }
  }
  return {sim,trajectory,trace,actionTrace};
}

function extrema(trajectory){
  const keys=[...Object.keys(VARIABLES),'spo2','oxygenDelivery','oxygenContent'];
  return Object.fromEntries(keys.map(key=>{
    const values=trajectory.map(point=>point.state[key]).filter(Number.isFinite);
    return [key,{minimum:Math.min(...values),minimumAt:trajectory.find(point=>point.state[key]===Math.min(...values))?.time??null,maximum:Math.max(...values),maximumAt:trajectory.find(point=>point.state[key]===Math.max(...values))?.time??null,unit:VARIABLE_UNITS[key]||'relative'}];
  }));
}
function propertyInputs(sim){return {schedule:sim.config.schedule,environment:sim.config.environment};}
function stateRows(metrics){return Object.fromEntries(Object.entries(metrics.variables).map(([key,value])=>[key,{...value,unit:VARIABLE_UNITS[key]||'relative'}]));}
function runSummary(run,trajectory,stl){
  const metrics=run.sim.metrics.snapshot();
  return {configuration:run.sim.config,durationSeconds:run.sim.time,scoring:'Mean IAE is the existing fixed-resting-reference metric across 11 model states; it is not a clinical score.',metrics:{...metrics,variables:stateRows(metrics)},communication:run.sim.communicationSnapshot(),stl,extrema:extrema(trajectory),finalState:run.sim.snapshot().state,trajectory,trace:run.trace,actionTrace:run.actionTrace};
}

function experimentA(){
  const scenarios=STUDY_SCENARIOS.map(scenario=>{
    const run=runSimulation({...BASELINE,schedule:scenario.schedule},900,{captureTrajectory:true,traceEvery:15,actionEvery:30});
    const stl=evaluatePropertyLibrary(run.trajectory,propertyInputs(run.sim));
    return {id:scenario.id,label:scenario.label,inputs:scenario.schedule,run:runSummary(run,run.trajectory,stl)};
  });
  return {version:VERSION,id:'M7A-A',name:'Physiological disturbance study',durationSeconds:900,canonicalConfiguration:BASELINE,scoring:'Fixed-resting-reference mean and per-variable IAE; recovery fields preserve the engine’s tolerance and 30-second settling definition.',scenarios};
}

function experimentB(){
  const scenarios=STUDY_SCENARIOS.slice(0,5).map(scenario=>({id:scenario.id,label:scenario.label,inputs:scenario.schedule,results:TOPOLOGIES.map(topology=>{
    const run=runSimulation({...BASELINE,mode:'communicating',messages:true,coordination:false,topology,schedule:scenario.schedule},900,{captureTrajectory:true,traceEvery:30,actionEvery:5});
    const stl=evaluatePropertyLibrary(run.trajectory,propertyInputs(run.sim));
    const output=runSummary(run,run.trajectory,stl);
    // B stores the complete 1-second trace plus the 5-second decision context.
    return {topology,metrics:output.metrics,communication:output.communication.messages,stl:output.stl,extrema:output.extrema,finalState:output.finalState,trajectory:output.trajectory,actionTrace:output.actionTrace,configuration:output.configuration};
  })}));
  return {version:VERSION,id:'M7A-B',name:'Matched communication topology comparison',durationSeconds:900,conditions:{mode:'communicating',coordination:false,messages:true,topologies:TOPOLOGIES,allOtherInputsMatched:true},scenarios};
}

function allocationDecisionMetrics(records){
  const decisions=records.length,binding=records.filter(record=>record.binding).length;
  return {decisionCount:decisions,bindingDecisionCount:binding,bindingDecisionFraction:decisions?binding/decisions:0,bindingSimulatedSeconds:binding*5,
    totalUnmetRequests:records.reduce((sum,record)=>sum+record.totalUnmetRequests,0),meanCapacityUtilization:decisions?records.reduce((sum,record)=>sum+record.capacityUtilization,0)/decisions:null,
    sumObjectiveOnSelectedRunRequests:records.reduce((sum,record)=>sum+record.weightedObjective,0),sumGreedyObjectiveSameInstances:records.reduce((sum,record)=>sum+record.greedyObjective,0),sumOptimalObjectiveSameInstances:records.reduce((sum,record)=>sum+record.optimalObjective,0),sumOptimalityGap:records.reduce((sum,record)=>sum+record.optimalityGap,0),maximumPerDecisionGap:Math.max(0,...records.map(record=>record.optimalityGap)),nonnegativeGapWithinTolerance:records.every(record=>record.optimalityGap>=-1e-10)};
}
function experimentC(){
  const scenarios=STUDY_SCENARIOS.filter(scenario=>['neutral_baseline','exercise','heat','exercise_heat'].includes(scenario.id)).map(scenario=>({id:scenario.id,label:scenario.label,inputs:scenario.schedule,capacities:CAPACITIES.map(capacity=>({capacity,results:['greedy','optimal'].map(allocationStrategy=>{
    const run=runSimulation({...BASELINE,mode:'cooperative',coordination:true,capacity,allocationStrategy,schedule:scenario.schedule},900,{captureTrajectory:true,traceEvery:30,actionEvery:5});
    const stl=evaluatePropertyLibrary(run.trajectory,propertyInputs(run.sim)),metrics=run.sim.metrics.snapshot(),records=metrics.allocation.records;
    return {allocationStrategy,configuration:run.sim.config,metrics:{...metrics,variables:stateRows(metrics),allocation:allocationDecisionMetrics(records)},allocationDecisions:records,stl,extrema:extrema(run.trajectory),finalState:run.sim.snapshot().state,trajectory:run.trace};
  })}))}));
  return {version:VERSION,id:'M7A-C',name:'Matched greedy versus optimal resource allocation',durationSeconds:900,conditions:{mode:'cooperative',strategies:['greedy','optimal'],capacities:CAPACITIES,topology:'original',sameInitialStateAndSchedules:true},objective:'At each allocation decision, J=wc(uc-rc)^2+wt(ut-rt)^2 subject to 0<=uc<=rc, 0<=ut<=rt, uc+ut<=K. Per-decision greedy and optimal reference objectives use identical requests, weights and capacity; sums across separate runs use each run’s own changing requests.',scenarios};
}

function stressGrid(){
  const grid=[];
  const magnitudes=[.5,1],ends=[300,600,900];
  for(const type of ['exercise','oxygen_fault','fluid_loss','glucose_drain','heat','hemoglobin_loss'])for(const magnitude of magnitudes)for(const end of ends)grid.push({id:`${type}_m${magnitude}_e${end}`,schedule:[{type,start:60,end,magnitude}]});
  for(const environment of ['hot_humid','cold_windy','low_oxygen'])for(const end of ends)grid.push({id:`environment_${environment}_e${end}`,schedule:[{type:'environment',start:60,end,environment}]});
  const interactions=[
    ['exercise_heat',[{type:'exercise',start:60,end:600,magnitude:1},{type:'heat',start:60,end:600,magnitude:1}]],
    ['exercise_oxygen_fault',[{type:'exercise',start:60,end:600,magnitude:1},{type:'oxygen_fault',start:60,end:600,magnitude:1}]],
    ['heat_fluid_loss',[{type:'heat',start:60,end:600,magnitude:1},{type:'fluid_loss',start:60,end:600,magnitude:1}]],
    ['oxygen_fault_low_oxygen',[{type:'oxygen_fault',start:60,end:600,magnitude:1},{type:'environment',start:60,end:600,environment:'low_oxygen'}]],
  ];
  for(const [id,schedule] of interactions)grid.push({id,schedule});
  return grid;
}
function experimentD(){
  const runs=[],violations=[];
  for(const condition of stressGrid())for(const mode of ['neutral','cooperative']){
    const run=runSimulation({...BASELINE,mode,coordination:mode==='cooperative',schedule:condition.schedule},900,{captureTrajectory:true,traceEvery:30,actionEvery:30});
    const properties=evaluatePropertyLibrary(run.trajectory,propertyInputs(run.sim));
    const violated=properties.filter(property=>property.status==='violated'),unknown=properties.filter(property=>property.status==='unknown');
    const stressMetrics=run.sim.metrics.snapshot();
    const entry={id:condition.id,mode,schedule:condition.schedule,durationSeconds:900,metrics:{meanIAE:stressMetrics.meanIAE,variables:stateRows(stressMetrics)},extrema:extrema(run.trajectory),properties,violatedPropertyIds:violated.map(property=>property.propertyId),unknownPropertyIds:unknown.map(property=>property.propertyId)};
    if(violated.length){entry.trajectory=run.trajectory;violations.push(entry);}
    runs.push(entry);
  }
  return {version:VERSION,id:'M7A-D',name:'STL bounded disturbance stress search',search:{durationSeconds:900,disturbanceStartSeconds:60,magnitudes:[.5,1],eventEndsSeconds:[300,600,900],singleEvents:['exercise','oxygen_fault','fluid_loss','glucose_drain','heat','hemoglobin_loss'],environmentEvents:['hot_humid','cold_windy','low_oxygen'],interactionCases:4,modes:['neutral','cooperative'],validatedBySimulationConstructor:true,modelEquationsAndThresholdsChanged:false},runCount:runs.length,violatingRunCount:violations.length,unknownPropertyCount:runs.reduce((sum,run)=>sum+run.unknownPropertyIds.length,0),runs,violations,conclusion:violations.length?'At least one valid stress configuration produced a negative robustness violation; see exact schedules and trajectories in violations.':'No violations found in the documented finite search; this does not prove properties for unsearched inputs.'};
}

function distributedExample(){
  const state=(hydration,glucose)=>({paO2:95,co2:40,perfusion:1,oxygenDelivery:1,glucose,lactate:1,hydration,temperature:37,heartRate:72,hemoglobin:14});
  const model=createEpistemicModel({time:0,propositions:['p','q'],worlds:[
    {id:'w00',state:state(1,90),valuation:{p:false,q:true}},{id:'w01',state:state(1,100),valuation:{p:false,q:true}},
    {id:'w10',state:state(.9,90),valuation:{p:false,q:true}},{id:'w11',state:state(.9,100),valuation:{p:true,q:true}},
  ]});
  const formula=distributedKnowledge(['renal','metabolic'],proposition('p'));
  return {assumption:'Synthetic finite example only: renal sees hydration and metabolic sees glucose; neither individual class isolates p, but their combined information does. This is not a message protocol or implemented agent action.',actualWorldId:'w11',valuation:model.worldById.get('w11').valuation,renalCompatibleWorlds:indistinguishableWorlds(model,'w11','renal').map(world=>world.id),metabolicCompatibleWorlds:indistinguishableWorlds(model,'w11','metabolic').map(world=>world.id),renalKnowsP:evaluateEpistemicFormula(model,'w11',knows('renal',proposition('p'))).truth,metabolicKnowsP:evaluateEpistemicFormula(model,'w11',knows('metabolic',proposition('p'))).truth,distributedFormula:formula,distributedKnowledgeP:evaluateEpistemicFormula(model,'w11',formula).truth,metrics:epistemicMetrics(model,'w11')};
}
function experimentE(){
  const result=compareEpistemicStudy();
  return {...result,id:'M7A-E',name:'Epistemic information and topology study',individualAndDistributedKnowledgeExample:distributedExample(),researchNote:'Topology results use matched actual state at t=5 and delivered zero-delay message evidence. Historical/delayed messages are not treated as current assertions; urgency remains non-propositional.'};
}

function experimentF(){
  const schedule=PRESETS.conflict,options={...BASELINE,mode:'cooperative',coordination:true,topology:'original',capacity:.5,allocationStrategy:'optimal',schedule};
  const run=runSimulation(options,900,{captureTrajectory:true,traceEvery:5,actionEvery:1,record:true});
  const stl=evaluatePropertyLibrary(run.trajectory,propertyInputs(run.sim)),exported=run.sim.export(),analysisTime=895;
  const snapshot=run.sim.history.find(row=>row.time===analysisTime),messageEvidence=run.sim.events.filter(event=>event.type==='delivered'&&event.time<=analysisTime&&analysisTime<=event.message.expiresAt).map(event=>({...event.message,status:'delivered',deliveredAt:event.time}));
  const built=buildPhysiologicalWorlds(snapshot.state,{time:analysisTime,messages:messageEvidence}),model=createEpistemicModel(built),actualWorld=model.worldById.get(built.actualWorldId);
  const allocation=run.sim.metrics.snapshot().allocation;
  return {version:VERSION,id:'M7A-F',name:'Integrated six-concept run',purpose:'One combined exercise/heat run traces decentralized observations and actions, directed messages, centralized constrained grants, shared-state updates, and offline STL and epistemic analysis.',configuration:run.sim.config,durationSeconds:900,onlineControl:{agents:exported.history,communicationEvents:exported.events.filter(event=>['sent','delivered','expired'].includes(event.type)),resourceAllocationDecisions:allocation.records,resourceSummary:allocation},offlineAnalysis:{stl:evaluatePropertyLibrary(run.trajectory,propertyInputs(run.sim)),epistemic:{evaluationTimestamp:analysisTime,actualWorldId:built.actualWorldId,actualStateObserverView:structuredClone(snapshot.state),label:'Global actual values are monitor-only; no analysis output feeds the controller.',agentSummaries:Object.fromEntries(model.agents.map(agent=>{const signature=observationSignature(model,built.actualWorldId,agent),compatible=indistinguishableWorlds(model,built.actualWorldId,agent);return [agent,{signature,compatibleWorldIds:compatible.map(world=>world.id),compatibleWorldCount:compatible.length,knowledge:Object.fromEntries(model.propositions.map(name=>[name,summarizeKnowledge(model,built.actualWorldId,agent,name).status]))}]})),metrics:epistemicMetrics(model,built.actualWorldId),properties:evaluateEpistemicPropertyLibrary(model,built.actualWorldId)}},finalMetrics:run.sim.metrics.snapshot(),finalState:run.sim.snapshot().state,trajectory:run.trajectory};
}

function rawVariables(metrics){return Object.fromEntries(Object.entries(metrics.variables).map(([key,value])=>{const {unit,...rest}=value;return [key,rest]}));}
function m3m4m5Regression(A,B,C,previous){
  const result={checks:[],m6SavedJsonIntegrity:null};
  const m3=JSON.parse(previous['browser_v2.1_milestone3_topology_study.json']),m4=JSON.parse(previous['browser_v2.1_milestone4_resource_optimization_v2.json']),m5=JSON.parse(previous['browser_v2.1_milestone5_stl_robustness.json']);
  const equalMetric=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  for(const scenario of B.scenarios.filter(item=>['neutral_baseline','exercise','heat','exercise_heat'].includes(item.id)))for(const row of scenario.results){
    const old=m3.scenarios.find(item=>item.id===scenario.id)?.results.find(item=>item.topology===row.topology);
    result.checks.push({baseline:'Milestone 3',scenario:scenario.id,condition:row.topology,exactMeanIAE:old?.metrics.meanIAE===row.metrics.meanIAE,exactPerVariableMetrics:equalMetric(old?.metrics.variables,rawVariables(row.metrics)),exactCommunicationCounts:equalMetric(old?.communication.messages,row.communication),exactFinalState:equalMetric(old?.final,row.finalState)});
  }
  for(const scenario of A.scenarios.filter(item=>['neutral_baseline','exercise','heat','exercise_heat'].includes(item.id))){
    const old=m5.scenarios.find(item=>item.id===scenario.id);
    result.checks.push({baseline:'Milestone 5',scenario:scenario.id,condition:'canonical v2.1 cooperative baseline',exactMeanIAE:old?.meanIAE===scenario.run.metrics.meanIAE,exactPerVariableMetrics:equalMetric(old?.metrics.variables,rawVariables(scenario.run.metrics)),exactSTL:equalMetric(old?.properties,scenario.run.stl)});
  }
  for(const scenario of C.scenarios)for(const capacity of scenario.capacities)for(const row of capacity.results){
    const oldScenario=m4.scenarios.find(item=>item.id===scenario.id),old=oldScenario?.capacities.find(item=>item.capacity===capacity.capacity)?.results.find(item=>item.allocationStrategy===row.allocationStrategy);
    const previousAllocation=old?.metrics.allocation,currentAllocation=row.metrics.allocation;
    const exactAllocationMetrics=previousAllocation?.decisions===currentAllocation.decisionCount&&previousAllocation?.bindingDecisions===currentAllocation.bindingDecisionCount&&previousAllocation?.bindingSeconds===currentAllocation.bindingSimulatedSeconds&&previousAllocation?.totalUnmetRequests===currentAllocation.totalUnmetRequests&&previousAllocation?.meanCapacityUtilization===currentAllocation.meanCapacityUtilization&&previousAllocation?.weightedObjectiveSum===currentAllocation.sumObjectiveOnSelectedRunRequests&&previousAllocation?.greedyObjectiveSum===currentAllocation.sumGreedyObjectiveSameInstances&&previousAllocation?.optimalObjectiveSum===currentAllocation.sumOptimalObjectiveSameInstances&&previousAllocation?.optimalityGapSum===currentAllocation.sumOptimalityGap&&equalMetric(previousAllocation?.records,row.allocationDecisions);
    result.checks.push({baseline:'Milestone 4',scenario:scenario.id,capacity:capacity.capacity,condition:row.allocationStrategy,exactMeanIAE:old?.metrics.meanIAE===row.metrics.meanIAE,exactAllocationMetrics,exactPerVariableMetrics:equalMetric(old?.metrics.variables,rawVariables(row.metrics)),previousStudyRecordedSTL:false});
  }
  result.previousM3M5ChecksPassed=result.checks.filter(check=>check.baseline!=='Milestone 4').every(check=>Object.entries(check).filter(([key])=>key.startsWith('exact')).every(([,value])=>value===true));
  const m4checks=result.checks.filter(check=>check.baseline==='Milestone 4');result.previousM4ChecksPassed=m4checks.every(check=>Object.entries(check).filter(([key])=>key.startsWith('exact')).every(([,value])=>value===true));
  const raw=previous['browser_v2.1_milestone6_epistemic_study_v2.json'];let decoded=null;
  try{decoded=JSON.parse(raw);}catch{try{decoded=JSON.parse(raw.replace(/\\n$/,''));}catch{}}
  const currentE=compareEpistemicStudy();
  result.m6SavedJsonIntegrity={standardJsonParseValid:false,detectedTrailingLiteral:raw.endsWith('\\n'),decodedSemanticStudyMatchesCurrent:decoded?equalMetric(decoded,currentE):false,source:'Existing Milestone 6 output was read in memory only; it was not modified.'};
  return result;
}

function svgEscape(value){return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');}
function lineChart({title,xLabel,yLabel,series,width=1120,height=680}){
  const margin={left:100,right:35,top:72,bottom:150},plotW=width-margin.left-margin.right,plotH=height-margin.top-margin.bottom;
  const points=series.flatMap(item=>item.points).filter(point=>Number.isFinite(point.x)&&Number.isFinite(point.y));
  let minX=Math.min(...points.map(point=>point.x)),maxX=Math.max(...points.map(point=>point.x)),minY=Math.min(...points.map(point=>point.y)),maxY=Math.max(...points.map(point=>point.y));
  if(minX===maxX)maxX=minX+1;if(minY===maxY){minY-=1;maxY+=1;}const padding=(maxY-minY)*.07;minY-=padding;maxY+=padding;
  const x=value=>margin.left+(value-minX)/(maxX-minX)*plotW,y=value=>margin.top+(maxY-value)/(maxY-minY)*plotH;
  const yTicks=Array.from({length:6},(_,i)=>minY+(maxY-minY)*i/5),xTicks=Array.from({length:7},(_,i)=>minX+(maxX-minX)*i/6);
  const grid=yTicks.map(value=>`<g><line x1="${margin.left}" y1="${y(value)}" x2="${margin.left+plotW}" y2="${y(value)}" stroke="#d9e0e3"/><text x="${margin.left-12}" y="${y(value)+5}" text-anchor="end" fill="#35434b" font-size="13">${value.toFixed(2)}</text></g>`).join('')+xTicks.map(value=>`<g><line x1="${x(value)}" y1="${margin.top}" x2="${x(value)}" y2="${margin.top+plotH}" stroke="#eef1f2"/><text x="${x(value)}" y="${margin.top+plotH+25}" text-anchor="middle" fill="#35434b" font-size="13">${Math.round(value)}</text></g>`).join('');
  const paths=series.map(item=>`<path d="${item.points.map((point,index)=>`${index?'L':'M'}${x(point.x).toFixed(2)},${y(point.y).toFixed(2)}`).join(' ')}" fill="none" stroke="${item.color}" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/>`).join('');
  const legendCols=3,legend=series.map((item,index)=>{const col=index%legendCols,row=Math.floor(index/legendCols),lx=margin.left+col*(plotW/legendCols),ly=height-88+row*24;return `<g><line x1="${lx}" y1="${ly}" x2="${lx+24}" y2="${ly}" stroke="${item.color}" stroke-width="3"/><text x="${lx+32}" y="${ly+5}" font-size="13" fill="#26343b">${svgEscape(item.name)}</text></g>`;}).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fff"/><text x="${width/2}" y="38" text-anchor="middle" font-size="22" font-weight="700" fill="#1d303a">${svgEscape(title)}</text>${grid}<line x1="${margin.left}" y1="${margin.top+plotH}" x2="${margin.left+plotW}" y2="${margin.top+plotH}" stroke="#26343b"/><line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top+plotH}" stroke="#26343b"/>${paths}<text x="${margin.left+plotW/2}" y="${margin.top+plotH+56}" text-anchor="middle" font-size="15" fill="#26343b">${svgEscape(xLabel)}</text><text transform="translate(26 ${margin.top+plotH/2}) rotate(-90)" text-anchor="middle" font-size="15" fill="#26343b">${svgEscape(yLabel)}</text>${legend}</svg>`;
}
function groupedBarChart({title,xLabel,yLabel,categories,series,width=1120,height=650}){
  const margin={left:105,right:35,top:72,bottom:130},plotW=width-margin.left-margin.right,plotH=height-margin.top-margin.bottom;
  const values=series.flatMap(item=>item.values).filter(Number.isFinite),max=Math.max(0,...values)*1.12||1;
  const xStep=plotW/categories.length,barW=Math.min(38,xStep/(series.length+1)),y=value=>margin.top+plotH-value/max*plotH;
  const grid=Array.from({length:6},(_,i)=>{const value=max*i/5;return `<g><line x1="${margin.left}" y1="${y(value)}" x2="${margin.left+plotW}" y2="${y(value)}" stroke="#d9e0e3"/><text x="${margin.left-12}" y="${y(value)+5}" text-anchor="end" fill="#35434b" font-size="13">${value.toFixed(2)}</text></g>`}).join('');
  const bars=categories.map((category,index)=>series.map((item,seriesIndex)=>{const value=item.values[index]||0,bx=margin.left+xStep*index+xStep/2+(seriesIndex-(series.length-1)/2)*barW,by=y(value);return `<g><rect x="${bx-barW/2}" y="${by}" width="${barW}" height="${margin.top+plotH-by}" fill="${item.color}"/><title>${svgEscape(category)} / ${svgEscape(item.name)}: ${value.toFixed(4)}</title></g>`}).join('')+`<text x="${margin.left+xStep*(index+.5)}" y="${margin.top+plotH+25}" text-anchor="middle" font-size="12" fill="#26343b">${svgEscape(category)}</text>`).join('');
  const legend=series.map((item,index)=>`<g><rect x="${margin.left+index*230}" y="${height-50}" width="16" height="16" fill="${item.color}"/><text x="${margin.left+index*230+24}" y="${height-37}" font-size="13" fill="#26343b">${svgEscape(item.name)}</text></g>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fff"/><text x="${width/2}" y="38" text-anchor="middle" font-size="22" font-weight="700" fill="#1d303a">${svgEscape(title)}</text>${grid}${bars}<line x1="${margin.left}" y1="${margin.top+plotH}" x2="${margin.left+plotW}" y2="${margin.top+plotH}" stroke="#26343b"/><text x="${margin.left+plotW/2}" y="${height-84}" text-anchor="middle" font-size="15" fill="#26343b">${svgEscape(xLabel)}</text><text transform="translate(25 ${margin.top+plotH/2}) rotate(-90)" text-anchor="middle" font-size="15" fill="#26343b">${svgEscape(yLabel)}</text>${legend}</svg>`;
}
function knowledgeHeatmap(epistemic){
  const rows=epistemic.topologyComparison.topologies,agents=['respiratory','cardiovascular','metabolic','renal','nervous'],props=['oxygen_unsafe','temperature_high','hydration_low','perfusion_low'];
  const colors={known_true:'#33865c',known_false:'#5576a8',unknown:'#d4aa4b'},width=1160,height=500,left=210,top=105,cw=44,ch=42;
  const headers=agents.flatMap((agent,j)=>props.map((prop,k)=>{const x=left+(j*props.length+k+.5)*cw;return `<text x="${x}" y="${top-16}" text-anchor="middle" font-size="9" transform="rotate(-35 ${x} ${top-16})" fill="#26343b">${prop}</text>`})).join('');
  const cells=rows.map((row,i)=>agents.map((agent,j)=>props.map((prop,k)=>{const value=row.agents[agent].knowledge[prop];const x=left+(j*props.length+k)*cw,y=top+i*ch;return `<g><rect x="${x}" y="${y}" width="${cw-3}" height="${ch-3}" rx="4" fill="${colors[value]}"/><title>${row.topology}, ${agent}, ${prop}: ${value}</title></g>`}).join('')).join('')+`<text x="${left-12}" y="${top+i*ch+25}" text-anchor="end" font-size="13" fill="#26343b">${row.topology}</text>`).join('');
  const agentLabels=agents.map((agent,j)=>`<text x="${left+(j*props.length+2)*cw}" y="${top-57}" text-anchor="middle" font-size="13" fill="#26343b">${agent}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="white"/><text x="580" y="36" text-anchor="middle" font-size="22" font-weight="700">Knowledge status by topology and agent</text>${agentLabels}${headers}${cells}<text x="${left}" y="340" font-size="13" fill="#26343b">Status colors: known true (green), known false (blue), unknown (amber). Compatible-world class size is a separate count, not entropy.</text><text x="${left}" y="380" font-size="13" fill="#26343b">Source: same neutral actual status at t=5s; only actually delivered, fresh messages are added.</text></svg>`;
}
function flowDiagram(){
  const boxes=[['Disturbance','scheduled inputs'],['Agent observations','restricted fields'],['Policies & messages','actions / summaries'],['Resource allocator','centralized grants'],['Physiological dynamics','shared state update'],['Offline monitors','STL + epistemic logic']];
  const x=30,w=150,h=92,gap=26,colors=['#efd8bf','#d4e4ed','#d8ead9','#e5d9ee','#f2e9bb','#d6e6e4'];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="230" viewBox="0 0 1120 230"><rect width="100%" height="100%" fill="white"/><text x="560" y="35" text-anchor="middle" font-size="22" font-weight="700" fill="#1d303a">Integrated control and analysis flow</text>${boxes.map((item,i)=>{const bx=x+i*(w+gap),by=76;return `<g><rect x="${bx}" y="${by}" width="${w}" height="${h}" rx="10" fill="${colors[i]}" stroke="#40525b"/><text x="${bx+w/2}" y="${by+35}" text-anchor="middle" font-weight="700" font-size="13" fill="#26343b">${item[0]}</text><text x="${bx+w/2}" y="${by+61}" text-anchor="middle" font-size="11" fill="#26343b">${item[1]}</text>${i<boxes.length-1?`<line x1="${bx+w+2}" y1="${by+h/2}" x2="${bx+w+gap-5}" y2="${by+h/2}" stroke="#40525b" stroke-width="2" marker-end="url(#arrow)"/>`:''}</g>`}).join('')}<defs><marker id="arrow" markerWidth="9" markerHeight="9" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L8,3 z" fill="#40525b"/></marker></defs><text x="560" y="205" text-anchor="middle" font-size="13" fill="#4b565c">STL and epistemic analysis are offline after each sample and do not feed back into control.</text></svg>`;
}

export function buildFigures(A,B,C,D,E,F){
  const figures={};
  const aKeys=[['heartRate','Heart rate','bpm'],['temperature','Body temperature','°C'],['spo2','Oxygen saturation','%'],['glucose','Glucose','mg/dL'],['hydration','Hydration','relative'],['perfusion','Perfusion','relative']];
  for(const [key,label,unit] of aKeys)figures[`A_${key}.svg`]=lineChart({title:`Experiment A — ${label} across physiological scenarios`,xLabel:'Simulated time (seconds)',yLabel:`${label} (${unit})`,series:A.scenarios.map((scenario,index)=>({name:scenario.label,color:COLORS[index],points:scenario.run.trace.map(point=>({x:point.time,y:point.state[key]}))}))});
  const topologyNames=TOPOLOGIES,scenarioNames=B.scenarios.map(scenario=>scenario.label);
  figures['B_mean_iae.svg']=groupedBarChart({title:'Experiment B — fixed-resting-reference mean IAE',xLabel:'Matched physiological scenario',yLabel:'Mean IAE (normalized error × seconds)',categories:scenarioNames,series:topologyNames.map((topology,index)=>({name:topology,color:COLORS[index],values:B.scenarios.map(scenario=>scenario.results.find(row=>row.topology===topology).metrics.meanIAE)}))});
  figures['B_messages_sent.svg']=groupedBarChart({title:'Experiment B — messages sent by topology',xLabel:'Matched scenario',yLabel:'Messages sent (count)',categories:scenarioNames,series:topologyNames.map((topology,index)=>({name:topology,color:COLORS[index],values:B.scenarios.map(scenario=>scenario.results.find(row=>row.topology===topology).communication.sent)}))});
  figures['B_messages_delivered.svg']=groupedBarChart({title:'Experiment B — messages delivered by topology',xLabel:'Matched scenario',yLabel:'Messages delivered (count)',categories:scenarioNames,series:topologyNames.map((topology,index)=>({name:topology,color:COLORS[index],values:B.scenarios.map(scenario=>scenario.results.find(row=>row.topology===topology).communication.delivered)}))});
  const bHeat=B.scenarios.find(scenario=>scenario.id==='heat');figures['B_temperature_heat.svg']=lineChart({title:'Experiment B — heat exposure temperature by topology',xLabel:'Simulated time (seconds)',yLabel:'Body temperature (°C)',series:bHeat.results.map((row,index)=>({name:row.topology,color:COLORS[index],points:row.trajectory.map(point=>({x:point.time,y:point.state.temperature}))}))});
  const cScenario=C.scenarios.find(scenario=>scenario.id==='exercise_heat'),cats=cScenario.capacities.map(group=>`K=${group.capacity}`);
  const cMeasure=(name,unit,get)=>figures[`C_${name}.svg`]=groupedBarChart({title:`Experiment C — ${name.replaceAll('_',' ')}`,xLabel:'Shared capacity',yLabel:unit,categories:cats,series:['greedy','optimal'].map((strategy,index)=>({name:strategy,color:COLORS[index],values:cScenario.capacities.map(group=>get(group.results.find(row=>row.allocationStrategy===strategy)))}))});
  cMeasure('mean_iae','Mean IAE (normalized error × seconds)',row=>row.metrics.meanIAE);
  const objectiveCategories=cScenario.capacities.flatMap(group=>group.results.map(row=>`${row.allocationStrategy}, K=${group.capacity}`));
  figures['C_objective_same_request_instances.svg']=groupedBarChart({title:'Experiment C — paired objective values on each run’s own allocation instances',xLabel:'Run regime and shared capacity',yLabel:'Sum of weighted quadratic objectives (same requests within each pair)',categories:objectiveCategories,series:[{name:'Greedy objective',color:COLORS[0],values:cScenario.capacities.flatMap(group=>group.results.map(row=>row.metrics.allocation.sumGreedyObjectiveSameInstances))},{name:'Optimal objective',color:COLORS[1],values:cScenario.capacities.flatMap(group=>group.results.map(row=>row.metrics.allocation.sumOptimalObjectiveSameInstances))}]});
  cMeasure('capacity_utilization','Mean capacity utilization (fraction)',row=>row.metrics.allocation.meanCapacityUtilization);cMeasure('unmet_request_sum','Cumulative unmet request (control units)',row=>row.metrics.allocation.totalUnmetRequests);
  const cTrajectory=(key,label,unit)=>figures[`C_${key}_trajectory.svg`]=lineChart({title:`Experiment C — ${label} under exercise + heat`,xLabel:'Simulated time (seconds)',yLabel:`${label} (${unit})`,series:cScenario.capacities.flatMap((group,ci)=>group.results.map((row,si)=>({name:`${row.allocationStrategy}, K=${group.capacity}`,color:COLORS[ci*2+si],points:row.trajectory.map(point=>({x:point.time,y:point.state[key]}))})))});
  cTrajectory('temperature','Body temperature','°C');cTrajectory('perfusion','Perfusion','relative');
  const counts=Object.fromEntries(['oxygen_safety','temperature_safety','heart_rate_safety','oxygen_recovery','temperature_recovery','temperature_until_recovery'].map(property=>[property,D.runs.filter(run=>run.properties.find(item=>item.propertyId===property)?.status==='violated').length]));
  figures['D_stl_violations.svg']=groupedBarChart({title:'Experiment D — violating stress runs by STL property',xLabel:'STL property',yLabel:'Violating runs (count)',categories:Object.keys(counts),series:[{name:'violations in bounded search',color:'#b34242',values:Object.values(counts)}]});
  const eRows=E.topologyComparison.topologies,agents=['respiratory','cardiovascular','metabolic','renal','nervous'];
  figures['E_information_class_size.svg']=groupedBarChart({title:'Experiment E — indistinguishable-world class size',xLabel:'Communication topology',yLabel:'Compatible worlds (count of 16)',categories:eRows.map(row=>row.topology),series:agents.map((agent,index)=>({name:agent,color:COLORS[index],values:eRows.map(row=>row.agents[agent].compatibleWorldCount)}))});
  figures['E_knowledge_status.svg']=knowledgeHeatmap(E);
  figures['F_integrated_flow.svg']=flowDiagram();
  return figures;
}

function outputSummary(A,B,C,D,E,F,regression){
  const compareRows=A.scenarios.map(scenario=>({experiment:'A',condition:scenario.label,meanIAE:scenario.run.metrics.meanIAE,stlSatisfied:scenario.run.stl.filter(property=>property.status==='satisfied').length,stlViolated:scenario.run.stl.filter(property=>property.status==='violated').length,stlUnknown:scenario.run.stl.filter(property=>property.status==='unknown').length}));
  for(const scenario of B.scenarios)for(const row of scenario.results)compareRows.push({experiment:'B',condition:`${scenario.label} / ${row.topology}`,meanIAE:row.metrics.meanIAE,messagesSent:row.communication.sent,messagesDelivered:row.communication.delivered,meanLatencySeconds:row.communication.averageDeliveryLatencySeconds});
  for(const scenario of C.scenarios)for(const capacity of scenario.capacities)for(const row of capacity.results)compareRows.push({experiment:'C',condition:`${scenario.label} / K=${capacity.capacity} / ${row.allocationStrategy}`,meanIAE:row.metrics.meanIAE,greedyObjectiveSameInstances:row.metrics.allocation.sumGreedyObjectiveSameInstances,optimalObjectiveSameInstances:row.metrics.allocation.sumOptimalObjectiveSameInstances,optimalityGap:row.metrics.allocation.sumOptimalityGap,bindingDecisions:row.metrics.allocation.bindingDecisionCount,unmet:row.metrics.allocation.totalUnmetRequests});
  return {version:VERSION,study:'HomeoSim Milestone 7A final experiments',canonicalConfiguration:BASELINE,runCounts:{A:A.scenarios.length,B:B.scenarios.reduce((sum,scenario)=>sum+scenario.results.length,0),C:C.scenarios.reduce((sum,scenario)=>sum+scenario.capacities.reduce((a,capacity)=>a+capacity.results.length,0),0),D:D.runCount,E:E.topologyComparison.topologies.length,F:1},stlStressSearch:{runs:D.runCount,violatingRuns:D.violatingRunCount,unknownPropertyEvaluations:D.unknownPropertyCount},keyFindings:{topology:'Compare per-variable outputs; edge count alone does not guarantee changed decisions. In current policies, original/ring/full retain the same interpreted paths; extra delivered messages may add overhead while being ignored.',allocation:'Optimal minimizes the stated quadratic objective per identical allocation instance; own-run objective sums and physiological IAE need not move together.',stl:D.conclusion,epistemic:'Information class size falls only when fresh delivered content distinguishes worlds; this is separate from physiological performance.',integrated:{meanIAE:F.finalMetrics.meanIAE,bindingDecisions:F.finalMetrics.allocation.bindingDecisions,optimalityGap:F.finalMetrics.allocation.optimalityGapSum,stl:F.offlineAnalysis.stl.map(property=>({id:property.propertyId,status:property.status,robustness:property.robustness}))}},regression,comparisonRows:compareRows};
}

function summaryMarkdown(summary){
  const rows=summary.comparisonRows.map(row=>`| ${row.experiment} | ${row.condition} | ${row.meanIAE?.toFixed(3)??'—'} | ${row.messagesSent??'—'} | ${row.messagesDelivered??'—'} | ${row.optimalityGap?.toFixed(6)??'—'} |`).join('\n');
  return `# HomeoSim Milestone 7A — experimental summary\n\nThis is an experiment record and analysis aid, not the final course submission. Browser model ${summary.version}; all data were generated by the deterministic JavaScript simulator.\n\n## Canonical configuration\n\n- Duration: 900 simulated seconds for A–F (stress search uses 900 seconds).\n- dt: 1 second; temperate environment; initial state from the Environment defaults / TARGETS.\n- Default condition: cooperative, original topology, message delay 0s, TTL 30s, capacity 1, greedy allocation, memory and messages enabled.\n- Baseline target and scale are fixed by the model contract; IAE is a fixed-resting-reference metric, not a health score.\n\n## Results index\n\n| Study | Runs | Output |\n| --- | ---: | --- |\n| A: physiology | ${summary.runCounts.A} | experiment_A_physiology.json |\n| B: topology | ${summary.runCounts.B} | experiment_B_topologies.json |\n| C: allocation | ${summary.runCounts.C} | experiment_C_allocation.json |\n| D: STL stress | ${summary.runCounts.D} | experiment_D_stl.json |\n| E: epistemic | ${summary.runCounts.E} topology conditions plus synthetic D example | experiment_E_epistemic.json |\n| F: integrated | 1 | experiment_F_integrated.json |\n\n## Compact comparison\n\n| Study | Condition | Mean IAE | Sent | Delivered | Same-instance objective gap |\n| --- | --- | ---: | ---: | ---: | ---: |\n${rows}\n\n## Main interpretations\n\n- Mean IAE averages normalized absolute error against fixed resting references. Exercise-related heart-rate, lactate, and glucose changes can increase it even when they are model-appropriate responses. Inspect trajectories and per-variable measures.\n- More edges increase traffic. Existing policies interpret selected urgency senders only; topology improvements are not presumed.\n- The optimal allocator is judged against greedy on each identical request/weight/capacity record. It is not guaranteed to improve physiological IAE.\n- STL unknown results are incomplete or lack a relevant recovery anchor; they are not failures. Stress search conclusions apply only to the enumerated valid inputs.\n- Epistemic class size is a world count, not entropy. Offline knowledge does not alter agent control.\n\n## Figures\n\nSee figures/*.svg. Each chart is generated from the result arrays saved with the study.\n\n## Regression and integrity\n\n${JSON.stringify(summary.regression,null,2)}\n`;
}

export async function runFinalExperimentStudy(){
  const A=experimentA(),B=experimentB(),C=experimentC(),D=experimentD(),E=experimentE(),F=experimentF();
  const previousNames=['browser_v2.1_milestone3_topology_study.json','browser_v2.1_milestone4_resource_optimization_v2.json','browser_v2.1_milestone5_stl_robustness.json','browser_v2.1_milestone6_epistemic_study_v2.json'],previous={};
  for(const name of previousNames){try{previous[name]=await readFile(resolve(root,'results',name),'utf8');}catch{previous[name]='';}}
  const regression=m3m4m5Regression(A,B,C,previous);
  const summary=outputSummary(A,B,C,D,E,F,regression);
  return {A,B,C,D,E,F,summary,figures:buildFigures(A,B,C,D,E,F)};
}

async function writeUnique(filename,content){
  await writeFile(filename,content,{flag:'wx'});
}
export async function writeFinalStudyOutputs(data,outputDirectory=DEFAULT_OUTPUT){
  const out=resolve(outputDirectory),figureDir=resolve(out,'figures'),configDir=resolve(out,'configurations');
  const files=[
    ['experiment_A_physiology.json',JSON.stringify(data.A,null,2)+'\n'],['experiment_B_topologies.json',JSON.stringify(data.B,null,2)+'\n'],['experiment_C_allocation.json',JSON.stringify(data.C,null,2)+'\n'],['experiment_D_stl.json',JSON.stringify(data.D,null,2)+'\n'],['experiment_E_epistemic.json',JSON.stringify(data.E,null,2)+'\n'],['experiment_F_integrated.json',JSON.stringify(data.F,null,2)+'\n'],['summary.json',JSON.stringify(data.summary,null,2)+'\n'],['summary.md',summaryMarkdown(data.summary)],['configurations/canonical.json',JSON.stringify({version:VERSION,durationSeconds:900,initialState:TARGETS,baseline:BASELINE,scenarios:STUDY_SCENARIOS.map(({id,label,schedule})=>({id,label,schedule})),allocationCapacities:CAPACITIES,topologies:TOPOLOGIES,stlProperties:'Existing PHYSIOLOGICAL_PROPERTIES; see docs/WEB_MODEL_CONTRACT.md.',epistemic:'Existing sixteen-world four-proposition model; see docs/WEB_MODEL_CONTRACT.md.'},null,2)+'\n'],...Object.entries(data.figures).map(([name,svg])=>[`figures/${name}`,svg])
  ];
  for(const [name] of files){try{await access(resolve(out,name),fsConstants.F_OK);throw new Error(`Refusing to overwrite existing final-study output: ${resolve(out,name)}`);}catch(error){if(error.code!=='ENOENT')throw error;}}
  await mkdir(figureDir,{recursive:true});await mkdir(configDir,{recursive:true});
  for(const [name,content] of files){const target=resolve(out,name);await mkdir(dirname(target),{recursive:true});await writeUnique(target,content);}
  return {outputDirectory:out,files:files.map(([name])=>relative(out,resolve(out,name)))};
}

const isMain=process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url;
if(isMain){
  const data=await runFinalExperimentStudy();
  const output=await writeFinalStudyOutputs(data,process.argv[2]?resolve(process.argv[2]):DEFAULT_OUTPUT);
  console.log(JSON.stringify({summary:data.summary,output},null,2));
}
