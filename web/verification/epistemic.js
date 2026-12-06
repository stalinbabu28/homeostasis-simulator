import {AGENT_SPECS} from '../core/contracts.js';
import {observe} from '../agents/policies.js';
import {derive} from '../environment/dynamics.js';

const AGENT_IDS=AGENT_SPECS.map(spec=>spec.id),SPEC_BY_ID=new Map(AGENT_SPECS.map(spec=>[spec.id,spec]));
const roundInformation=value=>Math.round(value*1e6)/1e6;

export const PHYSIOLOGICAL_PROPOSITIONS=Object.freeze(['oxygen_unsafe','temperature_high','hydration_low','perfusion_low']);
export const INFORMATION_ROUNDING_DIGITS=6;

// Finite educational abstraction. Four independent status bits yield 16 worlds.
// Hemoglobin is varied as a hidden confounder and adjusted so oxygen delivery
// alone cannot be treated as an exact oxygen-state sensor for cardiovascular.
export function buildPhysiologicalWorlds(actualState,{messages=[],time=0}={}){
  if(!actualState||typeof actualState!=='object'||!Number.isFinite(actualState.paO2)||!Number.isFinite(actualState.temperature)||!Number.isFinite(actualState.hydration)||!Number.isFinite(actualState.perfusion))throw new Error('Actual state is missing values needed for the physiological abstraction');
  if(!Array.isArray(messages))throw new Error('Delivered message evidence must be an array');
  const baseline={...actualState};
  const actualDerived=derive(actualState),actualValuation={oxygen_unsafe:actualDerived.spo2<94,temperature_high:actualState.temperature>39,hydration_low:actualState.hydration<.96,perfusion_low:actualState.perfusion<.9};
  const worlds=[];
  for(const oxygenUnsafe of [false,true])for(const temperatureHigh of [false,true])for(const hydrationLow of [false,true])for(const perfusionLow of [false,true]){
    const state={...baseline,
      paO2:oxygenUnsafe===actualValuation.oxygen_unsafe?actualState.paO2:(oxygenUnsafe?65:100),
      temperature:temperatureHigh===actualValuation.temperature_high?actualState.temperature:(temperatureHigh?40:37),
      hydration:hydrationLow===actualValuation.hydration_low?actualState.hydration:(hydrationLow ? .9 : 1),
      perfusion:perfusionLow===actualValuation.perfusion_low?actualState.perfusion:(perfusionLow ? .8 : 1)};
    // Maintain the same oxygen-delivery observation across the oxygen bit when
    // possible by adjusting hidden hemoglobin; this is an explicit confounder,
    // not a claim about physiology. It prevents the monitor assuming Hb fixed.
    if(Number.isFinite(actualState.hemoglobin)){
      const actualDerived=derive(actualState),targetContent=actualDerived.oxygenContent*state.perfusion/actualState.perfusion;
      const saturation=derive(state).spo2/100;
      if(saturation>0)state.hemoglobin=Math.max(5,Math.min(20,(targetContent-.003*state.paO2)/(1.34*saturation)));
    }
    Object.assign(state,derive(state));
    const valuation={oxygen_unsafe:derive(state).spo2<94,temperature_high:state.temperature>39,hydration_low:state.hydration<.96,perfusion_low:state.perfusion<.9};
    const worldMessages=messages.map((message,index)=>{
      if(!message||!AGENT_IDS.includes(message.from)||!AGENT_IDS.includes(message.to)||message.status!=='delivered')throw new Error('World construction accepts only delivered messages with known agents');
      const isContemporaneous=message.sentAt===time&&message.deliveredAt===time;
      return {...message,id:message.id||`evidence-${index}`,payload:{urgency:message.payload?.urgency??0,observation:isContemporaneous?observe(message.from,state):structuredClone(message.payload?.observation||{})}};
    });
    worlds.push({id:`o${+oxygenUnsafe}-t${+temperatureHigh}-h${+hydrationLow}-p${+perfusionLow}`,state,valuation,messages:worldMessages});
  }
  const actual={...actualState,spo2:actualDerived.spo2,oxygenDelivery:Number.isFinite(actualState.oxygenDelivery)?actualState.oxygenDelivery:actualDerived.oxygenDelivery};
  const actualKey=Object.keys(actualValuation).map(key=>`${key}:${+actualValuation[key]}`).join(',');
  const actualWorld=worlds.find(world=>Object.keys(world.valuation).map(key=>`${key}:${+world.valuation[key]}`).join(',')===actualKey);
  if(!actualWorld)throw new Error('Actual state lies outside the finite abstraction; no matching actual world');
  // Preserve the actual monitor-only state on the matching status world. Local
  // signatures still project through AGENT_SPECS, never the global state.
  actualWorld.state={...actualWorld.state,...actual};
  return {worlds,actualWorldId:actualWorld.id,propositions:[...PHYSIOLOGICAL_PROPOSITIONS],time};
}

export const proposition=name=>({op:'proposition',name});
export const elNot=child=>({op:'not',child});
export const elAnd=(left,right)=>({op:'and',left,right});
export const elOr=(left,right)=>({op:'or',left,right});
export const knows=(agent,child)=>({op:'knows',agent,child});
export const everyoneKnows=(group,child)=>({op:'everyone',group:[...group],child});
export const distributedKnowledge=(group,child)=>({op:'distributed',group:[...group],child});

function validateObservation(agentId,observation,label){
  const spec=SPEC_BY_ID.get(agentId);if(!spec)throw new Error(`Unknown agent: ${String(agentId)}`);
  if(!observation||typeof observation!=='object'||Array.isArray(observation))throw new Error(`${label} must be an observation object`);
  const keys=Object.keys(observation);
  if(keys.length!==spec.observes.length||spec.observes.some(key=>!Object.hasOwn(observation,key)))throw new Error(`${label} must contain exactly the declared observations for ${agentId}`);
  for(const key of spec.observes)if(!Number.isFinite(observation[key]))throw new Error(`${label}.${key} must be finite`);
  return Object.fromEntries(spec.observes.map(key=>[key,observation[key]]));
}

function validateMessage(message,worldId){
  if(!message||typeof message!=='object'||Array.isArray(message))throw new Error(`Invalid message in world ${worldId}`);
  if(typeof message.id!=='string'||!message.id||!AGENT_IDS.includes(message.from)||!AGENT_IDS.includes(message.to))throw new Error(`Invalid message identity in world ${worldId}`);
  if(!['queued','delivered','expired'].includes(message.status))throw new Error(`Invalid message status in world ${worldId}`);
  if(!Number.isFinite(message.sentAt)||!Number.isFinite(message.deliverAt)||!Number.isFinite(message.expiresAt)||message.deliverAt<message.sentAt||message.expiresAt<message.sentAt)throw new Error(`Invalid message timestamps in world ${worldId}`);
  if(message.status==='delivered'&&(!Number.isFinite(message.deliveredAt)||message.deliveredAt<message.deliverAt||message.deliveredAt>message.expiresAt))throw new Error(`Delivered message has invalid delivery time in world ${worldId}`);
  if(message.status!=='delivered'&&message.deliveredAt!==undefined&&message.deliveredAt!==null)throw new Error(`Undelivered message has a delivery time in world ${worldId}`);
  const payload=message.payload;
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||!Number.isFinite(payload.urgency)||payload.urgency<0||payload.urgency>1)throw new Error(`Invalid urgency payload in world ${worldId}`);
  const senderObservation=validateObservation(message.from,payload.observation,`Message ${message.id} observation`);
  return {...message,payload:{urgency:payload.urgency,observation:senderObservation}};
}

function normalizeWorld(world,propositions,time){
  if(!world||typeof world!=='object'||Array.isArray(world)||typeof world.id!=='string'||!world.id.trim())throw new Error('Every world needs a nonempty string identifier');
  const valuation=world.valuation;
  if(!valuation||typeof valuation!=='object'||Array.isArray(valuation))throw new Error(`World ${world.id} needs a valuation object`);
  const keys=Object.keys(valuation);
  if(keys.length!==propositions.length||propositions.some(prop=>!Object.hasOwn(valuation,prop))||keys.some(key=>!propositions.includes(key)))throw new Error(`World ${world.id} must define exactly the supported propositions`);
  for(const prop of propositions)if(typeof valuation[prop]!=='boolean')throw new Error(`World ${world.id} proposition ${prop} must be boolean`);
  if(!world.state||typeof world.state!=='object'||Array.isArray(world.state))throw new Error(`World ${world.id} needs a physiological state object`);
  const state=structuredClone(world.state);
  for(const agentId of AGENT_IDS)observe(agentId,state);
  for(const spec of AGENT_SPECS)for(const field of spec.observes)if(!Number.isFinite(state[field]))throw new Error(`World ${world.id} has a missing or non-finite ${field} observation`);
  const messages=world.messages??[];if(!Array.isArray(messages))throw new Error(`World ${world.id} messages must be an array`);
  return {id:world.id,state,valuation:Object.fromEntries(propositions.map(prop=>[prop,valuation[prop]])),messages:messages.map(message=>validateMessage(message,world.id)),time};
}

function activeMessages(world,agentId,time){
  const latest=new Map();
  for(const message of world.messages){
    if(message.to!==agentId||message.status!=='delivered'||message.deliveredAt>time||time>message.expiresAt)continue;
    const previous=latest.get(message.from);
    if(!previous||message.deliveredAt>previous.deliveredAt||(message.deliveredAt===previous.deliveredAt&&message.sentAt>previous.sentAt))latest.set(message.from,message);
  }
  return AGENT_IDS.filter(from=>latest.has(from)).map(from=>latest.get(from)).map(message=>({
    id:message.id,from:message.from,to:message.to,sentAt:roundInformation(message.sentAt),deliveredAt:roundInformation(message.deliveredAt),expiresAt:roundInformation(message.expiresAt),
    payload:{urgency:roundInformation(message.payload.urgency),observation:Object.fromEntries(SPEC_BY_ID.get(message.from).observes.map(key=>[key,roundInformation(message.payload.observation[key])]))},
  }));
}

function signatureForWorld(world,agentId,time,includeMessages=true){
  const local=observe(agentId,world.state),observations=Object.fromEntries(SPEC_BY_ID.get(agentId).observes.map(key=>[key,roundInformation(local[key])]));
  const messages=includeMessages?activeMessages(world,agentId,time):[];
  return {observations,messages};
}
const signatureKey=signature=>JSON.stringify(signature);

export function createEpistemicModel({worlds,propositions,time,agents=AGENT_IDS}){
  if(!Array.isArray(propositions)||!propositions.length||propositions.some(prop=>typeof prop!=='string'||!prop.trim())||new Set(propositions).size!==propositions.length)throw new Error('Supported propositions must be unique nonempty strings');
  if(!Array.isArray(agents)||!agents.length||new Set(agents).size!==agents.length||agents.some(id=>!AGENT_IDS.includes(id)))throw new Error('Model agents must be unique known agent IDs');
  if(!Array.isArray(worlds)||!worlds.length)throw new Error('Epistemic model needs at least one possible world');
  if(!Number.isFinite(time)||time<0)throw new Error('Epistemic evaluation time must be finite nonnegative simulated seconds');
  const normalized=worlds.map(world=>normalizeWorld(world,propositions,time)),worldIds=new Set(normalized.map(world=>world.id));
  if(worldIds.size!==normalized.length)throw new Error('Possible-world identifiers must be unique');
  const byId=new Map(normalized.map(world=>[world.id,world])),signatures=new Map(),classes=new Map();
  for(const agent of agents){
    const signatureMap=new Map(),groups=new Map();
    for(const world of normalized){const signature=signatureForWorld(world,agent,time,true);signatureMap.set(world.id,signature);const key=signatureKey(signature);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(world.id);}
    signatures.set(agent,signatureMap);classes.set(agent,groups);
  }
  return {worlds:normalized,propositions:[...propositions],agents:[...agents],time,worldById:byId,signatures,classes};
}

function getWorld(model,worldId){const world=model.worldById.get(worldId);if(!world)throw new Error(`Unknown world: ${String(worldId)}`);return world;}
function getAgent(model,agentId){if(!model.agents.includes(agentId))throw new Error(`Unknown agent: ${String(agentId)}`);return agentId;}
function groupWorlds(model,world,group){
  return model.worlds.filter(candidate=>group.every(agent=>signatureKey(model.signatures.get(agent).get(candidate.id))===signatureKey(model.signatures.get(agent).get(world.id))));
}

export function observationSignature(model,worldId,agentId){
  const world=getWorld(model,worldId);getAgent(model,agentId);return structuredClone(model.signatures.get(agentId).get(world.id));
}
export function indistinguishableWorlds(model,worldId,agentId,{includeMessages=true}={}){
  const world=getWorld(model,worldId);getAgent(model,agentId);
  if(includeMessages)return model.classes.get(agentId).get(signatureKey(model.signatures.get(agentId).get(world.id))).map(id=>model.worldById.get(id));
  const key=signatureKey(signatureForWorld(world,agentId,model.time,false));
  return model.worlds.filter(candidate=>signatureKey(signatureForWorld(candidate,agentId,model.time,false))===key);
}
export function indistinguishabilityClasses(model,agentId){
  getAgent(model,agentId);return [...model.classes.get(agentId).values()].map(ids=>[...ids]);
}

export function validateEpistemicFormula(model,formula){
  if(!formula||typeof formula!=='object'||Array.isArray(formula))throw new Error('Epistemic formula must be an object');
  switch(formula.op){
    case 'proposition':if(typeof formula.name!=='string'||!model.propositions.includes(formula.name))throw new Error(`Unknown proposition: ${String(formula.name)}`);break;
    case 'not':validateEpistemicFormula(model,formula.child);break;
    case 'and':case 'or':validateEpistemicFormula(model,formula.left);validateEpistemicFormula(model,formula.right);break;
    case 'knows':getAgent(model,formula.agent);validateEpistemicFormula(model,formula.child);break;
    case 'everyone':case 'distributed':
      if(!Array.isArray(formula.group)||!formula.group.length||new Set(formula.group).size!==formula.group.length)throw new Error(`${formula.op} needs a nonempty group of unique agent IDs`);
      formula.group.forEach(agent=>getAgent(model,agent));validateEpistemicFormula(model,formula.child);break;
    default:throw new Error(`Unsupported epistemic operator: ${String(formula.op)}`);
  }
  return formula;
}

function evaluateAt(model,world,formula){
  switch(formula.op){
    case 'proposition':return world.valuation[formula.name];
    case 'not':return !evaluateAt(model,world,formula.child);
    case 'and':return evaluateAt(model,world,formula.left)&&evaluateAt(model,world,formula.right);
    case 'or':return evaluateAt(model,world,formula.left)||evaluateAt(model,world,formula.right);
    case 'knows':return indistinguishableWorlds(model,world.id,formula.agent).every(candidate=>evaluateAt(model,candidate,formula.child));
    case 'everyone':return formula.group.every(agent=>indistinguishableWorlds(model,world.id,agent).every(candidate=>evaluateAt(model,candidate,formula.child)));
    case 'distributed':return groupWorlds(model,world,formula.group).every(candidate=>evaluateAt(model,candidate,formula.child));
  }
}
export function evaluateEpistemicFormula(model,worldId,formula){
  validateEpistemicFormula(model,formula);const world=getWorld(model,worldId);
  return {worldId,formula:structuredClone(formula),truth:evaluateAt(model,world,formula)};
}

export function summarizeKnowledge(model,worldId,agentId,propositionName){
  const world=getWorld(model,worldId);getAgent(model,agentId);
  if(!model.propositions.includes(propositionName))throw new Error(`Unknown proposition: ${String(propositionName)}`);
  const compatible=indistinguishableWorlds(model,world.id,agentId),truthValues=compatible.map(candidate=>candidate.valuation[propositionName]);
  const status=truthValues.every(Boolean)?'known_true':truthValues.every(value=>!value)?'known_false':'unknown';
  return {worldId:world.id,agent:agentId,proposition:propositionName,actualTruth:world.valuation[propositionName],status,knowsProposition:status==='known_true',knowsNegation:status==='known_false',compatibleWorldIds:compatible.map(candidate=>candidate.id),compatibleWorldCount:compatible.length};
}

export function epistemicMetrics(model,worldId){
  getWorld(model,worldId);const agents={};let knownPropositionsEstablished=0;
  for(const agent of model.agents){
    const baseCount=indistinguishableWorlds(model,worldId,agent,{includeMessages:false}).length,currentCount=indistinguishableWorlds(model,worldId,agent).length;
    const known=model.propositions.map(name=>summarizeKnowledge(model,worldId,agent,name)).filter(summary=>summary.status!=='unknown');
    knownPropositionsEstablished+=known.length;
    agents[agent]={indistinguishableWorldCount:currentCount,worldsEliminatedByDeliveredMessages:baseCount-currentCount,knownPropositions:known.map(item=>({proposition:item.proposition,status:item.status}))};
  }
  return {possibleWorldCount:model.worlds.length,knownPropositionsEstablished,agents};
}
