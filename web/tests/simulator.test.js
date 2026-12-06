import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation,TARGETS,AGENT_SPECS,VARIABLES} from '../simulator.js';
import {Agent,observe} from '../agents/policies.js';
import {MessageBus} from '../communication/bus.js';
import {Allocator} from '../coordination/allocator.js';
import {compare,compareTopologies} from '../experiments/runner.js';
import {NODE_ORDER,TOPOLOGY_NAMES,createTopology,validateTopology,adjacencyMatrix,degreeMetrics,reachableFrom,weaklyConnectedComponents,stronglyConnectedComponents,graphMetrics} from '../communication/topology.js';
import {Metrics} from '../experiments/metrics.js';
import {Environment,inputsAt} from '../environment/dynamics.js';
import {csvRun} from '../visualization/charts.js';
const run=(options={},seconds=900)=>{const s=new Simulation({record:false,...options});s.advance(seconds);return s;};

test('all four modes preserve the neutral equilibrium without clipping',()=>{
  for(const mode of ['neutral','independent','communicating','cooperative']){
    const s=run({mode,scenario:'baseline'},3600);
    for(const [k,v] of Object.entries(TARGETS))assert.ok(Math.abs(s.snapshot().state[k]-v)<1e-10,k);
    assert.equal(s.metrics.clipping,0);
  }
});
test('original topology preserves the v2.1 default graph and numerical trajectory',()=>{
  const graph=createTopology();assert.deepEqual(graph.edges,[['respiratory','cardiovascular'],['cardiovascular','respiratory'],['renal','nervous']]);
  const s=run({mode:'communicating',scenario:'exercise'},900).snapshot().state;
  assert.ok(Math.abs(s.paO2-95.31320048970657)<1e-12);
  assert.ok(Math.abs(s.heartRate-72.14731502397892)<1e-12);
  assert.ok(Math.abs(s.perfusion-.9986103250927502)<1e-12);
  assert.ok(Math.abs(s.temperature-37.003141889333236)<1e-12);
  assert.ok(Math.abs(s.hydration-.9953250391397326)<1e-12);
  assert.ok(Math.abs(s.lactate-1.0228937564544007)<1e-12);
});
test('topology graph metrics distinguish direction, weak connectivity and strong connectivity',()=>{
  const original=createTopology('original'),m=graphMetrics(original);
  assert.deepEqual(m.nodeOrder,NODE_ORDER);assert.deepEqual(m.adjacencyMatrix,[[0,1,0,0,0],[1,0,0,0,0],[0,0,0,0,0],[0,0,0,0,1],[0,0,0,0,0]]);
  assert.deepEqual(degreeMetrics(original).inDegree,{respiratory:1,cardiovascular:1,metabolic:0,renal:0,nervous:1});
  assert.deepEqual(degreeMetrics(original).outDegree,{respiratory:1,cardiovascular:1,metabolic:0,renal:1,nervous:0});
  assert.deepEqual(reachableFrom(original,'respiratory'),['respiratory','cardiovascular']);
  assert.deepEqual(reachableFrom(original,'renal'),['renal','nervous']);
  assert.equal(m.weaklyConnectedComponents.length,3);assert.equal(m.stronglyConnectedComponents.length,4);
  assert.equal(m.weaklyConnected,false);assert.equal(m.stronglyConnected,false);assert.deepEqual(m.isolatedAgentIds,['metabolic']);
  const chain=validateTopology({nodes:NODE_ORDER,edges:[['respiratory','cardiovascular'],['cardiovascular','metabolic']]});
  assert.deepEqual(weaklyConnectedComponents(chain),[['respiratory','cardiovascular','metabolic'],['renal'],['nervous']]);
  assert.equal(stronglyConnectedComponents(chain).length,5);
});
test('predefined topologies have expected matrices, degrees and connectivity',()=>{
  const none=graphMetrics(createTopology('no_communication'));
  assert.equal(none.edgeCount,0);assert.equal(none.density,0);assert.equal(none.isolatedNodes,5);assert.equal(none.weaklyConnectedComponents.length,5);
  const ring=createTopology('bidirectional_ring'),rm=graphMetrics(ring);
  assert.equal(rm.edgeCount,10);assert.equal(rm.density,.5);assert.equal(rm.weaklyConnected,true);assert.equal(rm.stronglyConnected,true);
  assert.ok(Object.values(rm.inDegree).every(v=>v===2));assert.ok(Object.values(rm.outDegree).every(v=>v===2));assert.equal(reachableFrom(ring,'metabolic').length,5);
  const complete=graphMetrics(createTopology('fully_connected'));
  assert.equal(complete.edgeCount,20);assert.equal(complete.density,1);assert.equal(complete.stronglyConnectedComponents.length,1);
  assert.ok(Object.values(complete.inDegree).every(v=>v===4));assert.ok(Object.values(complete.outDegree).every(v=>v===4));
  assert.deepEqual(TOPOLOGY_NAMES,['original','no_communication','bidirectional_ring','fully_connected','custom']);
});
test('invalid topology definitions reject unknown, duplicate, self and malformed edges',()=>{
  for(const edges of [[['mystery','renal']],[['renal','renal']],[['renal','nervous'],['renal','nervous']],[['renal']]])
    assert.throws(()=>validateTopology({nodes:NODE_ORDER,edges}));
  assert.throws(()=>validateTopology({nodes:NODE_ORDER.slice(1),edges:[]}));
  assert.throws(()=>createTopology('unknown'));
});
test('message zero delay is same time, delay one waits, expiry is a distinct event',()=>{
  const zero=new MessageBus(0),one=new MessageBus(1),expired=new MessageBus(5,2);
  for(const bus of [zero,one,expired])bus.send('a','b',{urgency:.8},0);
  assert.equal(zero.deliver(0)[0].type,'delivered');assert.equal(one.deliver(0).length,0);
  assert.equal(one.deliver(1)[0].age,1);assert.equal(expired.deliver(3)[0].type,'expired');
  assert.equal(expired.receive('b',5).length,0);assert.equal(zero.receive('b',31).length,0);
});
test('observation interfaces omit unrelated state and snapshots cannot mutate environment',()=>{
  const s=new Simulation();
  for(const spec of AGENT_SPECS)assert.deepEqual(Object.keys(observe(spec.id,s.snapshot().state)),spec.observes);
  assert.deepEqual(AGENT_SPECS.find(a=>a.id==='nervous').observes,['temperature','heartRate']);
  assert.ok(!Object.keys(observe('nervous',s.snapshot().state)).includes('oxygenDelivery'));
  const copy=s.snapshot();copy.state.glucose=1000;copy.agents[0].observation.paO2=0;
  assert.equal(s.snapshot().state.glucose,92);assert.equal(s.snapshot().agents[0].observation.paO2,95);
});
test('agent actions cannot directly mutate environment-owned state',()=>{
  const s=new Simulation(),before=s.snapshot().state,a=new Agent('nervous');
  a.sense(observe('nervous',before),1);const action=a.decide([]);action.autonomicDrive=1;action.cooling=1;
  assert.deepEqual(s.snapshot().state,before);
});
test('nervous agent uses bounded low-heart-rate autonomic correction',()=>{
  const a=new Agent('nervous');a.sense({temperature:37,heartRate:42},1);const low=a.decide([]);
  assert.equal(low.autonomicDrive,1);assert.equal(low.cooling,0);assert.equal(low.warming,0);
  a.sense({temperature:37,heartRate:72},1);assert.equal(a.decide([]).autonomicDrive,0);
  a.sense({temperature:37,heartRate:100},1);assert.equal(a.decide([]).autonomicDrive,0);
  a.sense({temperature:38.5,heartRate:72},1);assert.equal(a.decide([]).autonomicDrive,1);
  const base={ventilation:0,cardiac:0,insulin:0,glucagon:0,retention:0,cooling:0,warming:0,autonomicDrive:0};
  const supported=new Environment({...TARGETS,heartRate:60}),unsupported=new Environment({...TARGETS,heartRate:60});
  const input=inputsAt(0,[],'temperate');
  const withDrive=supported.advance({...base,autonomicDrive:1},input,1).state.heartRate;
  const withoutDrive=unsupported.advance(base,input,1).state.heartRate;
  assert.ok(withDrive>withoutDrive);assert.ok(withDrive<72);
});
test('low glucose stimulates glucagon, not insulin',()=>{
  const a=new Agent('metabolic');a.sense({glucose:60,lactate:1},1);a.decide([]);
  assert.equal(a.action.insulin,0);assert.ok(a.action.glucagon>0);
  a.sense({glucose:130,lactate:1},1);a.decide([]);assert.ok(a.action.insulin>0);assert.equal(a.action.glucagon,0);
});
test('delivered respiratory message causally changes cardiac action and outcome',()=>{
  const options={scenario:'oxygen_fault',mode:'communicating'};
  const enabled=run(options,240),disabled=run({...options,messages:false},240),delayed=run({...options,messageDelay:120},240);
  assert.notEqual(enabled.actions.cardiac,disabled.actions.cardiac);
  assert.notEqual(enabled.snapshot().state.perfusion,disabled.snapshot().state.perfusion);
  assert.equal(delayed.actions.cardiac,disabled.actions.cardiac);
  assert.ok(delayed.metrics.events.expired>0);
});
test('selected topology controls bus edges without bypassing local observations',()=>{
  const none=run({mode:'communicating',topology:'no_communication',scenario:'exercise'},120);
  assert.equal(none.metrics.events.sent,0);assert.equal(none.metrics.events.delivered,0);
  const ring=run({mode:'communicating',topology:'bidirectional_ring',scenario:'exercise'},30);
  assert.equal(ring.metrics.events.sent,60);assert.equal(ring.metrics.events.delivered,60);
  for(const spec of AGENT_SPECS)assert.deepEqual(Object.keys(observe(spec.id,ring.snapshot().state)),spec.observes);
  assert.deepEqual(ring.bus.queue,[]);
});
test('communication snapshot counts delivery, expiry, latency and pending separately',()=>{
  const delayed=new Simulation({mode:'communicating',messageDelay:1,record:false});delayed.advance(12);
  const d=delayed.communicationSnapshot();assert.equal(d.messages.sent,9);assert.equal(d.messages.delivered,9);assert.equal(d.messages.expired,0);assert.equal(d.messages.pending,0);assert.equal(d.messages.averageDeliveryLatencySeconds,1);
  const waiting=new Simulation({mode:'communicating',messageDelay:120,record:false});waiting.advance(1);
  const w=waiting.communicationSnapshot();assert.equal(w.messages.sent,3);assert.equal(w.messages.delivered,0);assert.equal(w.messages.expired,0);assert.equal(w.messages.pending,3);assert.equal(w.messages.averageDeliveryLatencySeconds,null);
  const expiry=new Simulation({mode:'communicating',messageDelay:10,messageTTL:2,record:false});expiry.advance(4);
  const e=expiry.communicationSnapshot();assert.equal(e.messages.sent,3);assert.equal(e.messages.expired,3);assert.equal(e.messages.delivered,0);assert.equal(e.messages.pending,0);
});
test('identical custom-topology configurations replay deterministically',()=>{
  const config={mode:'communicating',topology:'custom',topologyEdges:[['respiratory','metabolic'],['metabolic','nervous']],scenario:'exercise'};
  const a=new Simulation({...config,record:false}),b=new Simulation({...config,record:false});a.advance(300);b.advance(300);
  assert.deepEqual(a.snapshot(),b.snapshot());assert.deepEqual(a.communicationSnapshot(),b.communicationSnapshot());
});
test('renal urgency reduces nervous cooling and expired messages stop affecting decisions',()=>{
  const a=new Agent('nervous');a.sense({temperature:38,heartRate:72},1);
  const local=a.decide([]).cooling;
  const bus=new MessageBus(0,2);bus.send('renal','nervous',{urgency:1},0);bus.deliver(0);
  const fresh=a.decide(bus.receive('nervous',1)).cooling;
  assert.ok(fresh<local);
  assert.equal(bus.receive('nervous',2).length,1);
  assert.equal(bus.receive('nervous',3).length,0);
  const stale=a.decide(bus.receive('nervous',3)).cooling;
  assert.equal(stale,local);
});
test('memory ablation changes trajectory',()=>{
  assert.notEqual(run({memory:true},240).snapshot().state.paO2,run({memory:false},240).snapshot().state.paO2);
});
test('allocator has bounded, accepted/rejected, time-bound, consequential commitments',()=>{
  const allocator=new Allocator(1),requests=[{control:'cardiac',amount:1,priority:1},{control:'cooling',amount:1,priority:.5}];
  const first=allocator.allocate(requests,0,true);
  assert.deepEqual(first.grants,{cardiac:1,cooling:0});assert.deepEqual(first.events.map(e=>e.type),['accepted','rejected']);
  assert.deepEqual(allocator.allocate([{control:'cooling',amount:1,priority:2}],1,true).grants,first.grants);
  assert.equal(allocator.allocate(requests,5,true).events[0].type,'fulfilled');
  assert.deepEqual(new Allocator(1).allocate(requests,0,false).grants,{cardiac:.5,cooling:.5});
});
test('cooperative allocation changes outcomes rather than just labels',()=>{
  const on=run({scenario:'conflict',capacity:.25},300),off=run({scenario:'conflict',capacity:.25,coordination:false},300);
  assert.notEqual(on.snapshot().state.temperature,off.snapshot().state.temperature);
  assert.ok(on.metrics.events.partial+on.metrics.events.rejected>0);
  assert.ok(on.actions.cardiac+on.actions.cooling<=.25+1e-12);
});
test('hemoglobin feeds oxygen delivery, tissue deficit and agent response',()=>{
  const low=run({scenario:'low_hemoglobin'},300),base=run({scenario:'baseline'},300);
  assert.ok(low.snapshot().state.oxygenDelivery<base.snapshot().state.oxygenDelivery);
  assert.ok(low.snapshot().state.lactate>base.snapshot().state.lactate);
  assert.ok(low.agents[1].belief>0);
});
test('environmental heat/humidity and exercise have causal state effects',()=>{
  const base=run({scenario:'baseline'}),hot=run({scenario:'baseline',environment:'hot_humid'});
  assert.ok(hot.snapshot().state.temperature>base.snapshot().state.temperature);
  assert.ok(hot.snapshot().state.hydration<base.snapshot().state.hydration);
  assert.ok(run({},300).snapshot().state.heartRate>base.snapshot().state.heartRate);
});
test('fixed-step batching, snapshot replay and export are deterministic and isolated',()=>{
  const a=new Simulation(),b=new Simulation();a.advance(300);for(let i=0;i<30;i++)b.advance(10);
  assert.deepEqual(a.export(),b.export());const out=a.export();out.history[0].state.paO2=0;
  assert.equal(a.history[0].state.paO2,95);assert.equal(a.time,300);
  const fresh=new Simulation({mode:'independent'});assert.equal(fresh.bus.queue.length,0);assert.equal(fresh.time,0);
});
test('dt refinement converges over matched wall-independent decision times',()=>{
  const coarse=run({dt:1}),half=run({dt:.5}),fine=run({dt:.25});
  const distance=(a,b)=>Object.entries(TARGETS).reduce((sum,[k])=>sum+Math.abs(a.snapshot().state[k]-b.snapshot().state[k]),0);
  assert.ok(distance(half,fine)<distance(coarse,fine));assert.ok(distance(coarse,fine)<.1);
});
test('invalid config/schedules cannot silently mutate a running configuration',()=>{
  assert.throws(()=>new Simulation({dt:2}));assert.throws(()=>new Simulation({messageDelay:-1}));
  assert.throws(()=>new Simulation({schedule:[{type:'meal',start:10,end:1,magnitude:1}]}));
  const s=new Simulation();assert.throws(()=>{s.config.mode='independent';});assert.throws(()=>s.advance(.3));
});
test('environment schedule events need no intensity and still accept legacy magnitude',()=>{
  const without=[{type:'environment',start:1,end:3,environment:'hot_humid'}];
  const legacy=[{...without[0],magnitude:1}];
  assert.equal(new Simulation({schedule:without}).config.schedule[0].magnitude,undefined);
  assert.equal(new Simulation({schedule:legacy}).config.schedule[0].magnitude,1);
  assert.throws(()=>new Simulation({schedule:[{...without[0],magnitude:2}]}));
  assert.throws(()=>new Simulation({schedule:[{type:'meal',start:1,end:3,environment:'hot_humid'}]}));
  assert.equal(inputsAt(1,without,'temperate').environment.ambient,34);
});
test('metrics use seconds, explicit bands and null for unrecovered state',()=>{
  const m=new Metrics(0),state={...TARGETS,glucose:127};
  for(let i=1;i<=40;i++)m.update(state,{},i,1,[]);
  assert.equal(m.variables.glucose.iae,40);assert.equal(m.variables.glucose.outsideSeconds,40);assert.equal(m.variables.glucose.settlingSeconds,null);
  for(let i=41;i<=70;i++)m.update(TARGETS,{},i,1,[]);
  assert.equal(m.variables.glucose.settlingSeconds,40);
});
test('matched comparison includes neutral and ablations with shared schedules',()=>{
  const report=compare({},120);assert.equal(report.results.length,7);
  for(const r of report.results)assert.deepEqual(r.configuration.schedule,report.results[0].configuration.schedule);
  assert.equal(report.results[0].metrics.effort,0);assert.equal(report.results[1].metrics.events.sent,0);
});
test('topology study matches configurations and covers required scenarios',()=>{
  const a=compareTopologies({},120),b=compareTopologies({},120);
  assert.equal(a.experiment,'milestone3-network-topology-v1');assert.equal(a.scenarios.length,4);
  assert.deepEqual(a,b);assert.deepEqual(a.scenarios.map(s=>s.id),['neutral_baseline','exercise','heat','exercise_heat']);
  for(const scenario of a.scenarios){assert.equal(scenario.results.length,4);for(const result of scenario.results){assert.equal(result.configuration.mode,'communicating');assert.equal(result.configuration.coordination,false);assert.equal(result.configuration.schedule.length,scenario.id==='neutral_baseline'?0:scenario.id==='exercise_heat'?2:1);}}
  const exercise=a.scenarios.find(s=>s.id==='exercise').results,original=exercise.find(r=>r.topology==='original').final;
  assert.deepEqual(exercise.find(r=>r.topology==='bidirectional_ring').final,original);assert.deepEqual(exercise.find(r=>r.topology==='fully_connected').final,original);
  assert.notDeepEqual(exercise.find(r=>r.topology==='no_communication').final,original);
  const fromCustom=compareTopologies({topology:'custom',topologyEdges:[['metabolic','renal']]},30);
  assert.equal(fromCustom.scenarios[0].results[0].configuration.topology,'original');
});
test('one-day scenario remains finite with bounded controls and no clipping',()=>{
  const s=run({scenario:'day'},86400);assert.equal(s.time,86400);
  assert.ok(Object.values(s.snapshot().state).every(Number.isFinite));assert.equal(s.metrics.clipping,0);
  assert.throws(()=>s.step());
});
test('environment presets and representative disturbances stay finite and within state/action bounds',()=>{
  const cases=[
    ['baseline',{},[]],['exercise',{},[{type:'exercise',start:60,end:360,magnitude:.7}]],
    ['heat',{},[{type:'heat',start:60,end:360,magnitude:.8}]],['cold',{environment:'cold_windy'},[]],
    ['hot humid',{environment:'hot_humid'},[]],['low oxygen',{environment:'low_oxygen'},[]],
    ['exercise and heat',{},[{type:'exercise',start:60,end:360,magnitude:.7},{type:'heat',start:60,end:360,magnitude:.8}]],
  ];
  for(const [name,options,schedule] of cases){
    const s=run({...options,schedule,record:true},900),snapshot=s.snapshot();
    assert.ok(Object.values(snapshot.state).every(Number.isFinite),name);
    for(const [key,value] of Object.entries(snapshot.state)){
      if(VARIABLES[key])assert.ok(value>=VARIABLES[key][3]&&value<=VARIABLES[key][4],`${name}: ${key}`);
    }
    for(const value of Object.values(snapshot.actions))assert.ok(value>=0&&value<=1,`${name}: action bound`);
    assert.equal(s.metrics.clipping,0,`${name}: unexpected state clipping`);
    assert.ok(s.history.every(frame=>Object.values(frame.state).every(Number.isFinite)),`${name}: trajectory`);
    const autonomicMax=Math.max(...s.history.map(frame=>frame.actions.autonomicDrive));assert.ok(autonomicMax<1,`${name}: autonomic saturation`);
    const signs=s.history.slice(1).map((frame,i)=>Math.sign(frame.state.heartRate-s.history[i].state.heartRate)).filter(Boolean);
    const reversals=signs.slice(1).filter((sign,i)=>sign!==signs[i]).length;assert.ok(reversals<=2,`${name}: heart-rate oscillation`);
    if(name==='heat'||name==='hot humid'||name==='exercise and heat')assert.ok(s.history.some(frame=>frame.actions.autonomicDrive>0),`${name}: autonomic response`);
  }
  const baseline=run({scenario:'baseline'},900);
  assert.ok(run({scenario:'baseline',environment:'cold_windy'},900).snapshot().state.temperature<baseline.snapshot().state.temperature);
  assert.ok(run({scenario:'baseline',environment:'hot_humid'},900).snapshot().state.temperature>baseline.snapshot().state.temperature);
  assert.ok(run({scenario:'baseline',environment:'low_oxygen'},900).snapshot().state.paO2<baseline.snapshot().state.paO2);
});

test('half-open schedules have timed absorption, override precedence, and no instantaneous meal jump',()=>{
  const schedule=[{type:'meal',start:1,end:3,magnitude:.5},{type:'environment',start:1,end:4,magnitude:1,environment:'hot_humid'},{type:'environment',start:2,end:3,magnitude:1,environment:'cold_windy'}];
  assert.equal(inputsAt(0,schedule,'temperate').meal,0);assert.equal(inputsAt(1,schedule,'temperate').meal,.5);assert.equal(inputsAt(3,schedule,'temperate').meal,0);
  assert.equal(inputsAt(2,schedule,'temperate').environment.ambient,5);assert.equal(inputsAt(3,schedule,'temperate').environment.ambient,34);
  const s=new Simulation({schedule});s.advance(1);assert.equal(s.snapshot().state.glucose,92);s.advance(1);assert.ok(s.snapshot().state.glucose>92&&s.snapshot().state.glucose<93);
});
test('Euler transition reads old state consistently, including insulin and glucose',()=>{
  const e=new Environment(),actions={ventilation:0,cardiac:0,insulin:1,glucagon:0,retention:0,cooling:0,warming:0};
  const result=e.advance(actions,inputsAt(0,[],'temperate'),1);
  assert.equal(result.state.glucose,92);assert.equal(result.state.insulinEffect,.5/60);
  assert.ok(e.advance(actions,inputsAt(1,[],'temperate'),1).state.glucose<92);
});
test('engine records same-time versus delayed delivery and neutral never applies controls',()=>{
  const zero=new Simulation({messageDelay:0}),one=new Simulation({messageDelay:1});zero.step();one.step();
  assert.equal(zero.events.find(e=>e.type==='delivered').time,0);assert.equal(one.events.filter(e=>e.type==='delivered').length,0);one.step();assert.equal(one.events.find(e=>e.type==='delivered').time,1);
  const neutral=run({mode:'neutral'},300);assert.ok(Object.values(neutral.actions).every(v=>v===0));
});
test('no-allocator cooperative ablation is operationally identical to communicating',()=>{
  const a=run({mode:'communicating',scenario:'conflict',capacity:.3}),b=run({mode:'cooperative',coordination:false,scenario:'conflict',capacity:.3});
  assert.deepEqual(a.snapshot().state,b.snapshot().state);assert.deepEqual(a.actions,b.actions);
});
test('exports distinguish sampled context, full events and integrated metrics',()=>{
  const s=new Simulation();s.advance(12);const exported=s.export();assert.deepEqual(exported.history.map(r=>r.time),[0,5,10]);assert.equal(exported.final.time,12);
  assert.equal(csvRun(exported).split('\n').length,4);assert.ok(exported.events.some(e=>e.type==='sent'));
  assert.throws(()=>compare({},.1));assert.throws(()=>new Simulation({memory:'false'}));assert.throws(()=>new Simulation({schedule:[null]}));
});
