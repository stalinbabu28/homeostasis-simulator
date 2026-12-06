import test from 'node:test';
import assert from 'node:assert/strict';
import {Capability} from '../agents/capability.js';
import {Agent} from '../agents/policies.js';
import {Simulation} from '../simulation/engine.js';
import {Allocator} from '../coordination/allocator.js';
import {bodyView} from '../visualization/body.js';
const run=options=>{const s=new Simulation({scenario:'agent_impairment',...options});s.advance(600);return s;};

test('capability limits delivered control and fatigue recovers at rest',()=>{
  const c=new Capability();c.setImpairment(.8);assert.ok(c.apply({ventilation:1},{ventilation:1}).ventilation<=.2);
  c.setImpairment(0);
  for(let t=0;t<600;t++){c.apply({ventilation:1},{ventilation:1});c.advance(1);}
  const fatigue=c.fatigue;assert.ok(fatigue>0);assert.ok(c.available<1);
  c.apply({ventilation:0},{ventilation:0});for(let t=0;t<600;t++)c.advance(1);
  assert.ok(c.fatigue<fatigue);
});
test('impairment changes achievable actuation without removing perception',()=>{
  const impaired=new Simulation({scenario:'agent_impairment'});impaired.advance(240);
  const a=impaired.snapshot().agents[0];assert.ok(a.belief>0);assert.equal(a.capability.impairment,.85);
  assert.ok(impaired.actions.ventilation<=.15);assert.ok(a.capability.unmet>0);
  const healthy=new Simulation({schedule:[{type:'exercise',start:60,end:360,magnitude:.8}]});healthy.advance(240);
  assert.notEqual(healthy.snapshot().state.co2,impaired.snapshot().state.co2);
  impaired.advance(121);assert.equal(impaired.snapshot().agents[0].capability.impairment,0);
});
test('fatigue ablation changes state and is included in provenance',()=>{
  const on=run({}),off=run({fatigue:false});
  assert.ok(on.metrics.capability.peakFatigue>0);assert.equal(off.metrics.capability.peakFatigue,0);
  assert.equal(off.export().configuration.fatigue,false);
});
test('cooperative assistance requires request, offer and delivered acceptance',()=>{
  const s=run({messageDelay:2});
  const accepted=s.events.find(e=>e.type==='assistance-accepted');assert.ok(accepted);
  const request=s.events.find(e=>e.type==='assistance-request'&&e.requestId===accepted.contract.id);
  assert.ok(accepted.time-request.time>=6);
  const delivered=s.events.filter(e=>e.type==='delivered'&&e.message.payload.id===accepted.contract.id).map(e=>e.message.kind);
  assert.deepEqual(delivered,['help-request','help-offer','help-answer']);
  assert.ok(s.events.some(e=>e.type==='assistance-completed'&&Number.isFinite(e.deliveryFraction)));
});
test('disabling handshake causally changes cardiac response and trajectory',()=>{
  const on=run({}),off=run({assistance:false});
  assert.ok(on.metrics.events['assistance-accepted']>0);assert.equal(off.metrics.events['assistance-accepted'],0);
  assert.notEqual(on.metrics.variables.perfusion.iae,off.metrics.variables.perfusion.iae);
});
test('expired assistance does not silently activate support',()=>{
  const s=run({messageDelay:40});assert.equal(s.metrics.events['assistance-accepted'],0);
  assert.ok(s.metrics.events['assistance-expired']>0);assert.ok(s.metrics.events.expired>0);
});
test('provider can reject assistance based on own urgency or capacity',()=>{
  const a=new Agent('cardiovascular');a.belief=.9;assert.equal(a.offerAssistance(.5).amount,0);
  a.belief=.2;a.capability.setImpairment(1);assert.equal(a.offerAssistance(.5).amount,0);
  a.capability.setImpairment(0);const offer=a.offerAssistance(.9);assert.ok(offer.amount>0&&offer.amount<.9);
});
test('undeliverable resource commitment is breached, not fulfilled',()=>{
  const a=new Allocator();a.allocate([{control:'cardiac',amount:1,priority:1}],0,true);a.account({cardiac:.2},5);
  const next=a.allocate([],5,true);assert.equal(next.events[0].type,'breached');assert.equal(next.events[0].commitment.shortfall,4);
});
test('body graph only highlights delivered messages in its recorded time window',()=>{
  const s=new Simulation();s.advance(1);const state=s.snapshot();
  const sent=bodyView(state,s.events.filter(e=>e.type==='sent'));assert.doesNotMatch(sent,/body-edge delivered/);
  assert.match(bodyView(state,s.events),/body-edge delivered/);
  assert.doesNotMatch(bodyView({...state,time:100},s.events),/body-edge delivered/);
  for(const a of state.agents)assert.ok(bodyView(state,[]).includes(`href="#system/${a.id}"`));
});
test('body graph follows the selected communication topology',()=>{
  const empty=new Simulation({topology:'no_communication'}).snapshot();
  const ring=new Simulation({topology:'bidirectional_ring'}).snapshot();
  assert.equal((bodyView(empty,[]).match(/class="body-edge/g)||[]).length,0);
  assert.equal((bodyView(ring,[]).match(/class="body-edge/g)||[]).length,10);
});
