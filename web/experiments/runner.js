import {Simulation} from '../simulation/engine.js';
import {VERSION} from '../core/contracts.js';
import {PRESETS} from '../core/contracts.js';
import {TOPOLOGY_NAMES} from '../communication/topology.js';
import {evaluatePropertyLibrary} from '../verification/properties.js';
import {buildPhysiologicalWorlds,createEpistemicModel,epistemicMetrics,indistinguishableWorlds,observationSignature,summarizeKnowledge} from '../verification/epistemic.js';
import {evaluateEpistemicPropertyLibrary} from '../verification/epistemic_properties.js';
function runWithTrajectory(sim,duration){
  const initial=sim.snapshot().state,trajectory=[{time:sim.time,state:initial}],trace=[{time:sim.time,state:initial}];
  while(sim.time<duration){const state=sim.step();trajectory.push({time:sim.time,state});if(sim.time%30===0)trace.push({time:sim.time,state});}
  return {trajectory,trace};
}
export function compare(options={},duration=900){
  const dt=options.dt??1;
  if(!Number.isFinite(duration)||duration<=0||duration>86400||!Number.isInteger(duration/dt))throw new Error('Comparison duration must contain whole ticks within one day');
  const conditions=[['neutral',{}],['independent',{}],['communicating',{}],['cooperative',{}],['no memory',{mode:'cooperative',memory:false}],['no messages',{mode:'cooperative',messages:false}],['no allocator',{mode:'cooperative',coordination:false}]];
  return {version:VERSION,duration,results:conditions.map(([name,ablation])=>{
    const sim=new Simulation({...options,mode:name.includes(' ')?'cooperative':name,...ablation,record:false});
    const {trajectory,trace}=runWithTrajectory(sim,duration);
    return {name,configuration:sim.config,metrics:sim.metrics.snapshot(),communication:sim.communicationSnapshot(),stl:evaluatePropertyLibrary(trajectory,{schedule:sim.config.schedule,environment:sim.config.environment}),final:sim.snapshot().state,trace};
  })};
}

const TOPOLOGY_STUDY_SCENARIOS=[
  {id:'neutral_baseline',label:'Neutral baseline',schedule:[]},
  {id:'exercise',label:'Exercise',schedule:PRESETS.exercise},
  {id:'heat',label:'Heat exposure',schedule:PRESETS.fever},
  {id:'exercise_heat',label:'Exercise + heat',schedule:PRESETS.conflict},
];
export function compareTopologies(options={},duration=900,topologies=['original','no_communication','bidirectional_ring','fully_connected']){
  const dt=options.dt??1;
  if(!Number.isFinite(duration)||duration<=0||duration>86400||!Number.isInteger(duration/dt))throw new Error('Topology study duration must contain whole ticks within one day');
  if(!Array.isArray(topologies)||!topologies.length||topologies.some(name=>!TOPOLOGY_NAMES.includes(name)||name==='custom'))throw new Error('Topology study requires one or more predefined topologies');
  const {topologyEdges,...baseOptions}=options;
  return {version:VERSION,label:'HomeoSim browser v2.1 / Milestone 3 topology study',experiment:'milestone3-network-topology-v1',scoring:'Mean IAE is a fixed-resting-reference metric; inspect per-variable metrics.',duration,
    conditions:{mode:'communicating',messages:true,coordination:false,topologies:[...topologies]},
    scenarios:TOPOLOGY_STUDY_SCENARIOS.map(scenario=>({id:scenario.id,label:scenario.label,results:topologies.map(topology=>{
      const sim=new Simulation({...baseOptions,mode:'communicating',messages:true,coordination:false,scenario:'baseline',schedule:scenario.schedule,topology,record:false});
      const {trajectory}=runWithTrajectory(sim,duration);
      return {topology,configuration:sim.config,metrics:sim.metrics.snapshot(),communication:sim.communicationSnapshot(),stl:evaluatePropertyLibrary(trajectory,{schedule:sim.config.schedule,environment:sim.config.environment}),final:sim.snapshot().state};
    })}))};
}

const ALLOCATION_SCENARIOS=[
  {id:'neutral_baseline',label:'Neutral baseline',schedule:[]},
  {id:'exercise',label:'Exercise',schedule:PRESETS.exercise},
  {id:'heat',label:'Heat exposure',schedule:PRESETS.fever},
  {id:'exercise_heat',label:'Exercise + heat',schedule:PRESETS.conflict},
];
export function compareAllocationStrategies(options={},duration=900,capacities=[1,.5,.3]){
  const dt=options.dt??1;
  if(!Number.isFinite(duration)||duration<=0||duration>86400||!Number.isInteger(duration/dt))throw new Error('Allocation study duration must contain whole ticks within one day');
  if(!Array.isArray(capacities)||!capacities.length||capacities.some(k=>!Number.isFinite(k)||k<0||k>2))throw new Error('Allocation capacities must be finite values in [0,2]');
  const baseOptions=options;
  return {version:VERSION,label:'HomeoSim browser v2.1 / Milestone 4 constrained optimization',experiment:'milestone4-resource-optimization-v1',scoring:'Mean IAE is a fixed-resting-reference metric; the optimizer minimizes weighted unmet requests, not physiological IAE.',duration,
    conditions:{mode:'cooperative',strategies:['greedy','optimal'],capacities:[...capacities],samePoliciesTopologyEnvironmentAndSchedule:true},
    scenarios:ALLOCATION_SCENARIOS.map(scenario=>({id:scenario.id,label:scenario.label,capacities:capacities.map(capacity=>({capacity,results:['greedy','optimal'].map(allocationStrategy=>{
      const sim=new Simulation({...baseOptions,mode:'cooperative',coordination:true,scenario:'baseline',schedule:scenario.schedule,capacity,allocationStrategy,record:false});
      const {trajectory,trace}=runWithTrajectory(sim,duration);
      return {allocationStrategy,configuration:sim.config,metrics:sim.metrics.snapshot(),communication:sim.communicationSnapshot(),stl:evaluatePropertyLibrary(trajectory,{schedule:sim.config.schedule,environment:sim.config.environment}),final:sim.snapshot().state,trace};
    })}))}))};
}

const STL_STUDY_SCENARIOS=[
  {id:'neutral_baseline',label:'Neutral baseline',schedule:[]},
  {id:'exercise',label:'Exercise',schedule:PRESETS.exercise},
  {id:'heat',label:'Heat exposure',schedule:PRESETS.fever},
  {id:'low_oxygen_environment',label:'Low-oxygen environment',schedule:[{type:'environment',start:60,end:360,environment:'low_oxygen'}]},
  {id:'exercise_heat',label:'Combined exercise and heat',schedule:PRESETS.conflict},
];
export function compareSTLStudy(duration=900){
  const dt=1;
  if(!Number.isFinite(duration)||duration<=0||duration>86400||!Number.isInteger(duration/dt))throw new Error('STL study duration must contain whole one-second ticks within one day');
  const baseline={mode:'cooperative',dt:1,messageDelay:0,messageTTL:30,environment:'temperate',memory:true,messages:true,coordination:true,capacity:1,allocationStrategy:'greedy',topology:'original',record:false};
  return {version:VERSION,label:'HomeoSim browser v2.1 / Milestone 5 STL robustness study',experiment:'milestone5-stl-monitoring-v1',duration,trajectorySampling:'Initial state and every physics tick; timestamp is simulated seconds.',baseline,
    scoring:'STL robustness is property-specific margin, not IAE, recovery time, an allocation objective or a clinical score.',scenarios:STL_STUDY_SCENARIOS.map(scenario=>{
      const sim=new Simulation({...baseline,scenario:'baseline',schedule:scenario.schedule});const {trajectory}=runWithTrajectory(sim,duration);
      return {id:scenario.id,label:scenario.label,configuration:sim.config,meanIAE:sim.metrics.snapshot().meanIAE,metrics:sim.metrics.snapshot(),properties:evaluatePropertyLibrary(trajectory,{schedule:scenario.schedule,environment:baseline.environment}),final:sim.snapshot().state};
    })};
}

const EPISTEMIC_STUDY_SCENARIOS=[
  {id:'baseline',label:'Neutral baseline',schedule:[],time:0,mode:'neutral'},
  {id:'temperature_disturbance',label:'Combined exercise and heat',schedule:[{type:'exercise',start:60,end:600,magnitude:1},{type:'heat',start:60,end:600,magnitude:1}],time:600,mode:'neutral'},
  {id:'oxygen_disturbance',label:'Oxygen fault',schedule:[{type:'oxygen_fault',start:60,end:360,magnitude:1}],time:300,mode:'neutral'},
  {id:'hydration_disturbance',label:'Fluid loss',schedule:[{type:'fluid_loss',start:60,end:360,magnitude:1}],time:180,mode:'neutral'},
];

function activeDelivered(events,time){
  const latest=new Map();
  for(const event of events){
    if(event.type!=='delivered'||event.time>time||time>event.message.expiresAt)continue;
    const key=`${event.message.to}:${event.message.from}`,prior=latest.get(key);
    if(!prior||event.time>prior.time)latest.set(key,event);
  }
  return [...latest.values()].map(event=>({...event.message,status:'delivered',deliveredAt:event.time}));
}

function describeActualAnalysis({sim,analysisTime,topology,scenario,scenarioLabel=scenario}){
  const snapshot=sim.history.find(row=>row.time===analysisTime);
  if(!snapshot)throw new Error(`Missing recorded state at epistemic analysis time ${analysisTime}`);
  const messages=activeDelivered(sim.events,analysisTime),built=buildPhysiologicalWorlds(snapshot.state,{messages,time:analysisTime});
  const model=createEpistemicModel(built),actualWorld=model.worldById.get(built.actualWorldId);
  return {scenario,scenarioLabel,topology,configuration:sim.config,analysisTimeSeconds:analysisTime,actualWorldId:built.actualWorldId,actualStateObserverView:structuredClone(snapshot.state),label:'Global values are monitor-only observer/debug data; not supplied to policies.',actualStatePropositions:actualWorld.valuation,
    agents:Object.fromEntries(model.agents.map(agent=>{
      const signature=observationSignature(model,built.actualWorldId,agent),compatible=indistinguishableWorlds(model,built.actualWorldId,agent);
      return [agent,{permittedObservations:signature.observations,activeDeliveredMessages:signature.messages,compatibleWorldIds:compatible.map(world=>world.id),compatibleWorldCount:compatible.length,knowledge:Object.fromEntries(model.propositions.map(prop=>[prop,summarizeKnowledge(model,built.actualWorldId,agent,prop).status]))}];
    })),
    metrics:epistemicMetrics(model,built.actualWorldId),properties:evaluateEpistemicPropertyLibrary(model,built.actualWorldId),activeDeliveredMessageCount:messages.length};
}

export function compareEpistemicStudy(){
  const baseline={dt:1,messageDelay:0,messageTTL:30,environment:'temperate',memory:true,messages:true,coordination:true,capacity:1,allocationStrategy:'greedy',record:true,recordEvery:1};
  const scenarios=EPISTEMIC_STUDY_SCENARIOS.map(spec=>{
    const sim=new Simulation({...baseline,mode:spec.mode,topology:'original',schedule:spec.schedule,scenario:'baseline'});
    sim.advance(spec.time);
    return describeActualAnalysis({sim,analysisTime:spec.time,topology:'original',scenario:spec.id,scenarioLabel:spec.label});
  });
  const topologies=['original','no_communication','bidirectional_ring','fully_connected'];
  const topologyResults=topologies.map(topology=>{
    const sim=new Simulation({...baseline,mode:'communicating',topology,schedule:[],scenario:'baseline'});
    sim.advance(6);
    return describeActualAnalysis({sim,analysisTime:5,topology,scenario:'same neutral actual world'});
  });
  const statuses=topologyResults.map(item=>JSON.stringify(item.actualStatePropositions)),stateSnapshots=topologyResults.map(item=>JSON.stringify(item.actualStateObserverView));
  return {version:VERSION,label:'HomeoSim browser v2.1 / Milestone 6 epistemic study',experiment:'milestone6-epistemic-analysis-v2',model:{worldConstruction:'16 worlds from four binary physiological status propositions; the engine state selects actual status; each agent equivalence class uses only its AGENT_SPECS observation fields and active delivered sender summaries.',informationRoundingDigits:6,messageInterpretation:'urgency is copied but not interpreted as a proposition; delivered sender observations are treated as truthful reports of the sender local observation at send time. The topology comparison is at time 5 with zero delay and the same neutral actual world.',scenarioMode:'Neutral mode applies zero controls in disturbance examples so changes reflect scheduled inputs, not control actions.',knowledgeVersusBelief:'Agent urgency variables remain heuristic controller memory, separate from S5 knowledge.'},scenarios,topologyComparison:{topologies:topologyResults,actualWorldStatusSameAcrossTopologies:statuses.every(value=>value===statuses[0]),actualStateIdenticalAcrossTopologies:stateSnapshots.every(value=>value===stateSnapshots[0]),finding:'Topology effects arise only from messages actually sent and delivered; an edge without a delivery adds no information. Additional delivered sender-local observations can refine information classes without changing physiology or being consumed by policies.'}};
}
