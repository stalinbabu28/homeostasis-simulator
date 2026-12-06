import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../simulation/engine.js';
import {evaluatePropertyLibrary} from '../verification/properties.js';

const cases=[
  ['respiratory',{type:'oxygen_fault',start:5,end:25,magnitude:.6},['ventilation']],
  ['cardiovascular',{type:'exercise',start:5,end:25,magnitude:.7},['cardiac']],
  ['metabolic',{type:'glucose_drain',start:5,end:25,magnitude:1},['insulin','glucagon']],
  ['renal',{type:'fluid_loss',start:5,end:25,magnitude:.8},['retention']],
  ['nervous',{type:'heat',start:5,end:25,magnitude:.8},['cooling','warming','autonomicDrive']],
];
const run=(options={},seconds=40)=>{const sim=new Simulation({scenario:'baseline',recordEvery:1,...options});sim.advance(seconds);return sim;};

test('all-enabled default and explicit null failure configurations are identical',()=>{
  const defaults=run({schedule:[cases[0][1]]});const explicit=run({disabledAgent:null,schedule:[cases[0][1]]});
  assert.deepEqual(explicit.export(),defaults.export());assert.equal(defaults.config.disabledAgent,null);
});

for(const [agent,event,controls] of cases){
  test(`${agent} controller failure zeroes its outputs and leaves the environment active`,()=>{
    const sim=new Simulation({disabledAgent:agent,mode:'communicating',schedule:[event],recordEvery:1});
    const initial=sim.snapshot().agents.find(a=>a.id===agent);for(const control of controls)assert.equal(initial.action[control],0);
    sim.advance(40);
    const failed=sim.snapshot().agents.find(a=>a.id===agent);
    for(const control of controls){assert.equal(failed.action[control],0);assert.equal(sim.snapshot().actions[control],0);assert.equal(failed.capability.applied[control],0);}
    assert.deepEqual(failed.observation,{});assert.equal(failed.belief,0);assert.equal(failed.peer,0);
    assert.ok(Object.values(sim.snapshot().state).every(Number.isFinite));
    assert.ok(sim.snapshot().agents.filter(a=>a.id!==agent).every(a=>Object.keys(a.observation).length>0));
    assert.equal(sim.config.disabledAgent,agent);assert.ok(sim.snapshot().requests.every(r=>r.agent!==agent));
    assert.ok(sim.bus.queue.every(m=>m.from!==agent&&m.to!==agent));
    assert.equal(sim.bus.inboxes.has(agent),false);
    assert.ok(sim.events.filter(e=>e.type==='delivered').every(e=>e.message.from!==agent&&e.message.to!==agent));
  });
}

test('disabled communication endpoints are filtered while healthy topology edges remain',()=>{
  const sim=run({disabledAgent:'renal',mode:'communicating',schedule:[]},20);
  assert.equal(sim.communicationSnapshot().topology.edges.length,3);
  assert.ok(sim.events.filter(e=>e.type==='sent').every(e=>e.message.from!=='renal'&&e.message.to!=='renal'));
  assert.ok(sim.metrics.events.sent>0);assert.ok(sim.metrics.events.delivered>0);
});

test('healthy agents continue running their existing policies during a controller ablation',()=>{
  const sim=run({disabledAgent:'cardiovascular',mode:'communicating',schedule:[{type:'exercise',start:5,end:25,magnitude:.7}]},40);
  assert.ok(sim.history.some(frame=>frame.agents.filter(a=>a.id!=='cardiovascular').some(a=>Object.values(a.action).some(value=>value>0))));
  assert.ok(sim.history.every(frame=>frame.agents.filter(a=>a.id!=='cardiovascular').every(a=>Object.keys(a.observation).length>0)));
});

test('disabled cardiovascular and nervous controllers cannot retain held grants',()=>{
  for(const [disabledAgent,schedule,control] of [
    ['cardiovascular',[{type:'exercise',start:5,end:25,magnitude:.7}],'cardiac'],
    ['nervous',[{type:'heat',start:5,end:25,magnitude:.8}],'cooling'],
  ]){
    const sim=run({disabledAgent,mode:'cooperative',schedule},40);
    assert.ok(sim.metrics.allocation.records.every(record=>record.grants[control]===0));
    assert.equal(sim.actions[control],0);
  }
});

test('failure runs are deterministic, exported configuration records the disabled controller, and STL remains usable',()=>{
  const config={disabledAgent:'nervous',schedule:[{type:'heat',start:5,end:25,magnitude:.8}]};
  const a=run(config),b=run(config);
  assert.deepEqual(a.export(),b.export());assert.equal(a.export().configuration.disabledAgent,'nervous');
  const stl=evaluatePropertyLibrary(a.history,{schedule:a.config.schedule,environment:a.config.environment});
  assert.equal(stl.find(p=>p.propertyId==='temperature_safety').status,'satisfied');
  assert.ok(stl.every(p=>['satisfied','violated','unknown'].includes(p.status)));
});

test('invalid disabled-agent IDs are rejected and failure does not alter graph or allocator configuration',()=>{
  assert.throws(()=>new Simulation({disabledAgent:'liver'}),/Invalid simulation configuration/);
  const base=run({mode:'cooperative',topology:'bidirectional_ring',allocationStrategy:'optimal',record:false});
  const failure=run({mode:'cooperative',topology:'bidirectional_ring',allocationStrategy:'optimal',disabledAgent:'metabolic',record:false});
  assert.deepEqual(failure.topology,base.topology);assert.equal(failure.config.allocationStrategy,base.config.allocationStrategy);
});
