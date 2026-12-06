import test from 'node:test';
import assert from 'node:assert/strict';
import {Allocator,priorityToWeight,solveOptimalAllocation,weightedAllocationObjective} from '../coordination/allocator.js';
import {Simulation} from '../simulation/engine.js';
import {compareAllocationStrategies} from '../experiments/runner.js';

const req=(cardiac,cooling,pc=1,pt=1)=>[{agent:'cardiovascular',control:'cardiac',amount:cardiac,priority:pc},{agent:'nervous',control:'cooling',amount:cooling,priority:pt}];
const close=(a,b,tol=1e-10)=>assert.ok(Math.abs(a-b)<=tol,`${a} != ${b}`);

test('priority weights are positive, bounded and monotonic',()=>{
  assert.equal(priorityToWeight(0),1);assert.ok(priorityToWeight(10)>priorityToWeight(1));
  assert.ok(priorityToWeight(Number.MAX_VALUE)<=10);assert.ok(priorityToWeight(0)>0);
});
test('solver handles zero, sufficient, exact and zero-capacity cases',()=>{
  assert.deepEqual(solveOptimalAllocation(req(0,0),0).grants,{cardiac:0,cooling:0});
  assert.deepEqual(solveOptimalAllocation(req(.4,.6),1).grants,{cardiac:.4,cooling:.6});
  assert.deepEqual(solveOptimalAllocation(req(.4,.6),0).grants,{cardiac:0,cooling:0});
  const binding=solveOptimalAllocation(req(.4,.6),.4).grants;close(binding.cardiac,.1);close(binding.cooling,.3);
});
test('equal requests and weights split binding capacity evenly',()=>{
  const result=solveOptimalAllocation(req(.8,.8),.8);close(result.grants.cardiac,.4);close(result.grants.cooling,.4);
});
test('unequal weights allocate more grant to the higher-weight request',()=>{
  const result=solveOptimalAllocation(req(.8,.8,0,9),.8);assert.ok(result.grants.cooling>result.grants.cardiac);
  const shortageC=.8-result.grants.cardiac,shortageT=.8-result.grants.cooling;
  close(shortageC/shortageT,9.1,1e-9); // unmet ratio is inverse to weights
});
test('very small and very large positive weights remain stable',()=>{
  const result=solveOptimalAllocation(req(.8,.8),.8,{cardiac:1e-300,cooling:1e300});
  close(result.grants.cardiac,0);close(result.grants.cooling,.8);
});
test('zero request and near-boundary capacities remain feasible',()=>{
  const one=solveOptimalAllocation(req(0,.75),.2).grants;close(one.cardiac,0);close(one.cooling,.2);
  const tiny=solveOptimalAllocation(req(1e-14,1e-14),1.5e-14);
  assert.ok(tiny.grants.cardiac>=0&&tiny.grants.cooling>=0);assert.ok(tiny.grants.cardiac+tiny.grants.cooling<=1.5e-14+1e-28);
});
test('invalid requests, capacities and weights are rejected; zero capacity runs in the engine',()=>{
  assert.throws(()=>solveOptimalAllocation(req(1.1,.2),.5));assert.throws(()=>solveOptimalAllocation(req(.2,.2),-1));
  assert.throws(()=>solveOptimalAllocation(req(.2,.2),.5,{cardiac:0,cooling:1}));
  assert.throws(()=>solveOptimalAllocation(req(.2,.2),Infinity));
  const sim=new Simulation({capacity:0,allocationStrategy:'optimal',scenario:'exercise',record:false});sim.advance(10);
  assert.equal(sim.actions.cardiac,0);assert.equal(sim.actions.cooling,0);
});
test('optimal objective is no worse than greedy and agrees with a grid reference',()=>{
  const requests=req(.8,.6,0,4),weights={cardiac:priorityToWeight(0),cooling:priorityToWeight(4)},capacity=.7;
  const optimum=solveOptimalAllocation(requests,capacity,weights),allocator=new Allocator(capacity),greedy=allocator.allocate(requests,0,true,'greedy').grants;
  const greedyJ=weightedAllocationObjective(requests,greedy,weights);assert.ok(optimum.objective<=greedyJ+1e-12);
  let best=Infinity;for(let c=0;c<=80;c++)for(let t=0;t<=60;t++){const uc=c/100,ut=t/100;if(uc<=.8&&ut<=.6&&uc+ut<=capacity)best=Math.min(best,weightedAllocationObjective(requests,{cardiac:uc,cooling:ut},weights));}
  assert.ok(optimum.objective<=best+1e-3);
  assert.ok(optimum.grants.cardiac>=0&&optimum.grants.cardiac<=.8);assert.ok(optimum.grants.cooling>=0&&optimum.grants.cooling<=.6);assert.ok(optimum.grants.cardiac+optimum.grants.cooling<=capacity+1e-12);
});
test('default remains greedy, held grants are unchanged, and decisions are measured at commitment time',()=>{
  const s=new Simulation({scenario:'exercise',record:false});assert.equal(s.config.allocationStrategy,'greedy');s.step();
  const first=structuredClone(s.snapshot().commitment),firstRecord=structuredClone(s.snapshot().allocation);assert.equal(first.until,5);assert.equal(first.optimization.strategy,'greedy');
  s.advance(1);assert.deepEqual(s.snapshot().commitment,first);assert.deepEqual(s.snapshot().allocation,firstRecord);assert.equal(s.metrics.allocation.decisions,1);
});
test('greedy exercise trajectory matches the pre-assistance v2.1 reference',()=>{
  // The saved reference predates the bilateral assistance handshake. Keep the
  // old policy path explicit while the separate default-strategy test covers
  // the current defaults.
  const s=new Simulation({scenario:'exercise',assistance:false,record:false});s.advance(900);const state=s.snapshot().state;
  close(state.heartRate,72.14660137198999,1e-12);close(state.perfusion,.9986216365577322,1e-12);
  close(state.temperature,37.00296316207309,1e-12);close(s.metrics.snapshot().meanIAE,81.1997984500566,1e-12);
});
test('optimal strategy is feasible across supported communication topologies and deterministic',()=>{
  for(const topology of ['original','no_communication','bidirectional_ring','fully_connected']){
    const a=new Simulation({topology,allocationStrategy:'optimal',capacity:.3,scenario:'conflict',record:false});const b=new Simulation({topology,allocationStrategy:'optimal',capacity:.3,scenario:'conflict',record:false});
    a.advance(30);b.advance(30);assert.deepEqual(a.snapshot().state,b.snapshot().state);assert.ok(a.actions.cardiac+a.actions.cooling<=.3+1e-12);assert.equal(a.metrics.allocation.strategy,'optimal');
    assert.ok(a.metrics.allocation.optimalityGapSum<1e-10);
  }
});
test('independent and communicating modes ignore the cooperative allocator selector',()=>{
  for(const mode of ['independent','communicating']){
    const a=new Simulation({mode,allocationStrategy:'greedy',scenario:'conflict',record:false}),b=new Simulation({mode,allocationStrategy:'optimal',scenario:'conflict',record:false});
    a.advance(60);b.advance(60);assert.deepEqual(a.snapshot().state,b.snapshot().state);assert.equal(b.metrics.allocation.decisions,0);
  }
});
test('matched allocation studies vary only strategy and reproduce deterministically',()=>{
  const a=compareAllocationStrategies({topology:'original'},900,[1,.5,.3]),b=compareAllocationStrategies({topology:'original'},900,[1,.5,.3]);
  assert.deepEqual(a,b);assert.equal(a.scenarios.length,4);assert.equal(a.scenarios[0].capacities.length,3);
  const scarce=a.scenarios.find(s=>s.id==='exercise').capacities.find(c=>c.capacity===.3);
  assert.ok(scarce.results[0].metrics.allocation.bindingDecisions>0);assert.equal(scarce.results[1].metrics.allocation.optimalityGapSum,0);
});
