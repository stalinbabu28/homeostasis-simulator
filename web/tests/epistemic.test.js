import test from 'node:test';
import assert from 'node:assert/strict';
import {createEpistemicModel,buildPhysiologicalWorlds,proposition,elNot,elAnd,elOr,knows,everyoneKnows,distributedKnowledge,evaluateEpistemicFormula,indistinguishableWorlds,indistinguishabilityClasses,observationSignature,summarizeKnowledge,epistemicMetrics} from '../verification/epistemic.js';
import {Simulation} from '../simulation/engine.js';
import {AGENT_SPECS} from '../core/contracts.js';
import {compareEpistemicStudy} from '../experiments/runner.js';
import {evaluateEpistemicPropertyLibrary} from '../verification/epistemic_properties.js';

const state=(overrides={})=>({paO2:95,co2:40,perfusion:1,oxygenDelivery:1,glucose:92,lactate:1,hydration:1,temperature:37,heartRate:72,hemoglobin:14,...overrides});
const worlds=()=>[
  {id:'n0',state:state(),valuation:{p:false,q:true}},
  {id:'n1',state:state(),valuation:{p:true,q:false}},
  {id:'seen-p',state:state({paO2:60}),valuation:{p:true,q:true}},
];
const modelFor=(list=worlds(),time=0)=>createEpistemicModel({worlds:list,propositions:['p','q'],time});

test('atomic, Boolean and nested knowledge operators have standard truth semantics',()=>{
  const model=modelFor();
  assert.equal(evaluateEpistemicFormula(model,'n0',proposition('p')).truth,false);
  assert.equal(evaluateEpistemicFormula(model,'n0',elNot(proposition('p'))).truth,true);
  assert.equal(evaluateEpistemicFormula(model,'n0',elAnd(proposition('q'),elNot(proposition('p')))).truth,true);
  assert.equal(evaluateEpistemicFormula(model,'n0',elOr(proposition('p'),proposition('q'))).truth,true);
  assert.equal(evaluateEpistemicFormula(model,'seen-p',knows('respiratory',proposition('p'))).truth,true);
  assert.equal(evaluateEpistemicFormula(model,'n0',knows('respiratory',proposition('p'))).truth,false);
  assert.equal(evaluateEpistemicFormula(model,'n0',knows('respiratory',knows('renal',proposition('p')))).truth,false);
  assert.equal(evaluateEpistemicFormula(model,'n0',everyoneKnows(['renal','metabolic'],proposition('q'))).truth,false);
  assert.equal(evaluateEpistemicFormula(model,'n0',distributedKnowledge(['renal','metabolic'],proposition('p'))).truth,false);
  const joint=createEpistemicModel({propositions:['p','q'],time:0,worlds:[
    {id:'00',state:state({hydration:1,glucose:90}),valuation:{p:false,q:true}},
    {id:'01',state:state({hydration:1,glucose:100}),valuation:{p:false,q:true}},
    {id:'10',state:state({hydration:.9,glucose:90}),valuation:{p:false,q:true}},
    {id:'11',state:state({hydration:.9,glucose:100}),valuation:{p:true,q:true}},
  ]});
  assert.equal(evaluateEpistemicFormula(joint,'11',knows('renal',proposition('p'))).truth,false);
  assert.equal(evaluateEpistemicFormula(joint,'11',knows('metabolic',proposition('p'))).truth,false);
  assert.equal(evaluateEpistemicFormula(joint,'11',distributedKnowledge(['renal','metabolic'],proposition('p'))).truth,true);
});

test('possible worlds with identical local observations remain indistinguishable; truth alone is not knowledge',()=>{
  const model=modelFor();const classIds=indistinguishableWorlds(model,'n0','respiratory').map(w=>w.id);
  assert.deepEqual(classIds,['n0','n1']);assert.equal(summarizeKnowledge(model,'n0','respiratory','p').status,'unknown');
  assert.equal(summarizeKnowledge(model,'n0','respiratory','q').status,'unknown');
  assert.deepEqual(observationSignature(model,'n0','respiratory'),observationSignature(model,'n1','respiratory'));
  assert.equal(summarizeKnowledge(model,'seen-p','respiratory','p').status,'known_true');
  assert.equal(summarizeKnowledge(model,'n0','respiratory','p').knowsNegation,false);
});

test('indistinguishability classes form deterministic equivalence relations',()=>{
  const model=modelFor(),ids=model.worlds.map(world=>world.id),related=(a,b)=>indistinguishableWorlds(model,a,'renal').some(world=>world.id===b);
  for(const a of ids){assert.equal(related(a,a),true);for(const b of ids)assert.equal(related(a,b),related(b,a));}
  for(const a of ids)for(const b of ids)for(const c of ids)if(related(a,b)&&related(b,c))assert.equal(related(a,c),true);
  assert.deepEqual(indistinguishabilityClasses(modelFor(),'renal'),indistinguishabilityClasses(modelFor(),'renal'));
});

test('model validation rejects incomplete valuations, duplicate IDs, bad formulas and unknown agents',()=>{
  assert.throws(()=>createEpistemicModel({worlds:[{id:'x',state:state(),valuation:{p:true}}],propositions:['p','q'],time:0}),/exactly the supported propositions/);
  assert.throws(()=>createEpistemicModel({worlds:[...worlds().slice(0,1),{...worlds()[0]}],propositions:['p','q'],time:0}),/unique/);
  const model=modelFor();assert.throws(()=>evaluateEpistemicFormula(model,'n0',{op:'knows',agent:'doctor',child:proposition('p')}),/Unknown agent/);
  assert.throws(()=>evaluateEpistemicFormula(model,'n0',proposition('secret')),/Unknown proposition/);
  assert.throws(()=>evaluateEpistemicFormula(model,'n0',{op:'common',child:proposition('p')}),/Unsupported/);
});

test('observation partitions use only declared fields and establish direct-observation knowledge',()=>{
  const built=buildPhysiologicalWorlds(state(),{time:0}),model=createEpistemicModel(built);
  assert.equal(built.worlds.length,16);
  assert.deepEqual(Object.keys(observationSignature(model,built.actualWorldId,'respiratory').observations),['paO2','co2']);
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'respiratory','oxygen_unsafe').status,'known_false');
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'respiratory','temperature_high').status,'unknown');
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'nervous','temperature_high').status,'known_false');
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'renal','hydration_low').status,'known_false');
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'cardiovascular','perfusion_low').status,'known_false');
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'cardiovascular','oxygen_unsafe').status,'unknown');
  assert.equal(summarizeKnowledge(model,built.actualWorldId,'metabolic','temperature_high').status,'unknown');
  assert.equal(observationSignature(model,built.actualWorldId,'respiratory').observations.temperature,undefined);
  assert.deepEqual(Object.keys(observationSignature(model,built.actualWorldId,'nervous').observations),['temperature','heartRate']);
  for(const spec of AGENT_SPECS)assert.deepEqual(Object.keys(observationSignature(model,built.actualWorldId,spec.id).observations),spec.observes);
  const properties=evaluateEpistemicPropertyLibrary(model,built.actualWorldId);
  assert.equal(properties.find(item=>item.propertyId==='respiratory_oxygen_knowledge').truth,true);
  assert.equal(properties.find(item=>item.propertyId==='respiratory_temperature_ignorance').truth,true);
  assert.equal(properties.find(item=>item.propertyId==='nervous_renal_report_knowledge').truth,false);
});

test('queued, expired and stale messages add no information; delivered reported observations can reduce uncertainty',()=>{
  const base=worlds();
  const message={id:'m1',from:'nervous',to:'respiratory',status:'delivered',sentAt:0,deliverAt:0,deliveredAt:0,expiresAt:5,payload:{urgency:.9,observation:{temperature:40,heartRate:72}}};
  const withMessage=base.map(w=>({...w,messages:[{...message,payload:{...message.payload,observation:{temperature:w.valuation.p?40:37,heartRate:72}}}]}));
  const model=createEpistemicModel({worlds:withMessage,propositions:['p','q'],time:0});
  assert.equal(summarizeKnowledge(model,'n0','respiratory','p').status,'known_false');
  assert.equal(epistemicMetrics(model,'n0').agents.respiratory.worldsEliminatedByDeliveredMessages,1);
  assert.equal(summarizeKnowledge(createEpistemicModel({worlds:withMessage,propositions:['p','q'],time:5}),'n0','respiratory','p').status,'known_false');
  assert.equal(summarizeKnowledge(createEpistemicModel({worlds:withMessage,propositions:['p','q'],time:6}),'n0','respiratory','p').status,'unknown');
  for(const status of ['queued','expired']){
    const nonDelivered=withMessage.map(w=>({...w,messages:[{...w.messages[0],status,deliveredAt:undefined}]}));
    const m=createEpistemicModel({worlds:nonDelivered,propositions:['p','q'],time:0});
    assert.equal(summarizeKnowledge(m,'n0','respiratory','p').status,'unknown');
  }
  const urgencyOnly=base.map(w=>({...w,messages:[{...message,payload:{urgency:1,observation:{temperature:37,heartRate:72}}}]}));
  assert.equal(summarizeKnowledge(createEpistemicModel({worlds:urgencyOnly,propositions:['p','q'],time:0}),'n0','respiratory','p').status,'unknown');
  assert.throws(()=>createEpistemicModel({worlds:base.map(w=>({...w,messages:[{...message,status:'queued'}]})),propositions:['p','q'],time:0}),/Undelivered message has a delivery time/);
});

test('real message payloads are urgency heuristics and topology edges alone do not create delivered evidence',()=>{
  for(const topology of ['no_communication','original','bidirectional_ring','fully_connected']){
    const sim=new Simulation({mode:'communicating',topology,scenario:'baseline',record:true,recordEvery:1});
    sim.advance(6);
    const atFive=sim.history.find(row=>row.time===5),events=sim.events.filter(event=>event.type==='delivered'&&event.time===5);
    const built=buildPhysiologicalWorlds(atFive.state,{time:5,messages:events.map(event=>({...event.message,status:'delivered',deliveredAt:event.time}))});
    const model=createEpistemicModel(built);
    for(const spec of AGENT_SPECS)assert.deepEqual(Object.keys(observationSignature(model,built.actualWorldId,spec.id).observations),spec.observes);
    const respiratory=observationSignature(model,built.actualWorldId,'respiratory');
    assert.ok(!respiratory.observations.temperature);
    assert.equal(events.some(event=>event.message.from==='nervous'&&event.message.to==='respiratory'),['bidirectional_ring','fully_connected'].includes(topology));
  }
  const sim=new Simulation({mode:'communicating',topology:'no_communication',scenario:'baseline',record:true});sim.advance(6);
  assert.equal(sim.events.some(event=>event.type==='delivered'),false);
  const extraEdgesWithoutMessages=new Simulation({mode:'communicating',topology:'fully_connected',messages:false,scenario:'baseline',record:true});extraEdgesWithoutMessages.advance(6);
  const noPayloadWorlds=buildPhysiologicalWorlds(extraEdgesWithoutMessages.history.find(row=>row.time===5).state,{time:5});
  assert.equal(summarizeKnowledge(createEpistemicModel(noPayloadWorlds),noPayloadWorlds.actualWorldId,'nervous','oxygen_unsafe').status,'unknown');
});

test('epistemic study is deterministic and isolates topology effects in one actual world',()=>{
  const first=compareEpistemicStudy(),second=compareEpistemicStudy();
  assert.deepEqual(first,second);
  assert.equal(first.scenarios.length,4);
  assert.equal(first.topologyComparison.topologies.length,4);
  assert.equal(first.topologyComparison.actualWorldStatusSameAcrossTopologies,true);
  assert.equal(first.topologyComparison.actualStateIdenticalAcrossTopologies,true);
  const [original,none,ring,complete]=first.topologyComparison.topologies;
  assert.equal(none.agents.cardiovascular.knowledge.oxygen_unsafe,'unknown');
  assert.equal(original.agents.cardiovascular.knowledge.oxygen_unsafe,'known_false');
  assert.equal(ring.agents.cardiovascular.knowledge.oxygen_unsafe,'known_false');
  assert.equal(complete.agents.nervous.knowledge.oxygen_unsafe,'known_false');
  assert.equal(none.agents.nervous.knowledge.hydration_low,'unknown');
  assert.equal(original.agents.nervous.knowledge.hydration_low,'known_false');
  assert.equal(none.properties.find(item=>item.propertyId==='nervous_renal_report_knowledge').truth,false);
  assert.equal(original.properties.find(item=>item.propertyId==='nervous_renal_report_knowledge').truth,true);
  assert.equal(first.scenarios[1].scenario,'temperature_disturbance');
  assert.equal(first.scenarios[2].scenario,'oxygen_disturbance');
  assert.equal(first.scenarios[3].scenario,'hydration_disturbance');
  assert.equal(first.scenarios[1].actualStatePropositions.temperature_high,true);
  assert.equal(first.scenarios[2].actualStatePropositions.oxygen_unsafe,true);
  assert.equal(first.scenarios[3].actualStatePropositions.hydration_low,true);
  assert.equal(first.scenarios[2].agents.respiratory.knowledge.oxygen_unsafe,'known_true');
  assert.equal(first.scenarios[3].agents.renal.knowledge.hydration_low,'known_true');
});

test('offline epistemic analysis does not alter simulation trajectories, decisions, messages or metrics',()=>{
  const left=new Simulation({mode:'communicating',topology:'original',schedule:[{type:'heat',start:2,end:8,magnitude:.8}],record:true,recordEvery:1});
  const right=new Simulation({mode:'communicating',topology:'original',schedule:[{type:'heat',start:2,end:8,magnitude:.8}],record:true,recordEvery:1});
  left.advance(12);right.advance(12);
  const snapshot=right.history.find(row=>row.time===5),messages=right.events.filter(event=>event.type==='delivered'&&event.time===5).map(event=>({...event.message,status:'delivered',deliveredAt:event.time}));
  const built=buildPhysiologicalWorlds(snapshot.state,{messages,time:5});createEpistemicModel(built);
  assert.deepEqual(left.export(),right.export());
});

