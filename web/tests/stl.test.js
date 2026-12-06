import test from 'node:test';
import assert from 'node:assert/strict';
import {always,and,evaluateFormula,eventually,not,or,predicate,until,validateFormula} from '../verification/stl.js';
import {evaluatePropertyLibrary,PHYSIOLOGICAL_PROPERTIES} from '../verification/properties.js';
import {Simulation} from '../simulation/engine.js';
import {compare,compareSTLStudy} from '../experiments/runner.js';

const trace=[
  {time:0,state:{x:5,y:2}},
  {time:2,state:{x:4,y:4}},
  {time:5,state:{x:8,y:1}},
];
const eq=(formula,time=0,trajectory=trace)=>evaluateFormula(trajectory,formula,time);

test('atomic predicate signed robustness handles positive, negative, boundary and both comparison directions',()=>{
  assert.equal(eq(predicate('x','>=',4)).robustness,1);
  assert.equal(eq(predicate('y','>=',4)).robustness,-2);
  assert.equal(eq(predicate('x','<=',5)).robustness,0);
  assert.equal(eq(predicate('x','<=',4),2).robustness,0);
  assert.equal(eq(predicate('x','>',4),2).status,'boundary');assert.equal(eq(predicate('x','>',4),2).satisfied,false);
  assert.equal(eq(predicate('x','>=',4),2).satisfied,true);
});
test('missing and non-finite signal values return unknown rather than pass or fail',()=>{
  const missing=evaluateFormula([{time:0,state:{y:2}}],predicate('x','>=',0),0);assert.equal(missing.status,'unknown');assert.equal(missing.robustness,null);
  const nan=evaluateFormula([{time:0,state:{x:NaN}}],predicate('x','>=',0),0);assert.equal(nan.status,'unknown');
});
test('NOT, AND, OR and nested formulas use quantitative min/max semantics',()=>{
  assert.equal(eq(not(predicate('x','>=',4))).robustness,-1);
  assert.equal(eq(and(predicate('x','>=',4),predicate('y','>=',3))).robustness,-1);
  assert.equal(eq(or(predicate('x','>=',4),predicate('y','>=',3))).robustness,1);
  const nested=always(0,5,or(predicate('x','>=',4),predicate('y','>=',3)));
  assert.equal(eq(nested).robustness,1);assert.equal(eq(nested).criticalSampleTimestamp,0);
});
test('Always includes closed endpoints and reports the minimum-margin sample',()=>{
  const all=eq(always(0,5,predicate('x','>=',4)));assert.equal(all.status,'boundary');assert.equal(all.satisfied,true);assert.equal(all.robustness,0);assert.equal(all.criticalSampleTimestamp,2);
  const violation=eq(always(0,5,predicate('y','>=',2)));assert.equal(violation.status,'violated');assert.equal(violation.criticalSampleTimestamp,5);
});
test('Eventually reports the largest margin and witness on a nonuniform trace',()=>{
  const result=eq(eventually(1,5,predicate('x','>=',7)));
  assert.equal(result.robustness,1);assert.equal(result.witnessTimestamp,5);assert.equal(result.satisfied,true);
  assert.equal(eq(eventually(0,5,predicate('x','>=',9))).status,'violated');
});
test('Until uses a closed prefix and requires its left formula through the witness sample',()=>{
  const valid=eq(until(0,5,predicate('x','>=',4),predicate('x','>=',8)));
  assert.equal(valid.robustness,0);assert.equal(valid.witnessTimestamp,5);assert.equal(valid.satisfied,true);
  const leftFails=eq(until(0,5,predicate('x','>=',5),predicate('x','>=',8)));
  assert.equal(leftFails.robustness,-1);assert.equal(leftFails.status,'violated');assert.equal(leftFails.witnessTimestamp,5);
  const leftFailsAtWitness=eq(until(0,5,predicate('x','<=',5),predicate('x','>=',8)));
  assert.equal(leftFailsAtWitness.robustness,-3);assert.equal(leftFailsAtWitness.satisfied,false);
  const noRight=eq(until(0,5,predicate('x','>=',4),predicate('x','>=',9)));
  assert.equal(noRight.status,'violated');assert.equal(noRight.satisfied,false);
});
test('nested temporal operators evaluate recursively',()=>{
  const formula=always(0,2,eventually(0,3,predicate('x','>=',4)));
  assert.equal(eq(formula).robustness,1);assert.equal(eq(formula).satisfied,true);
});
test('temporal operators use seconds, closed endpoints, nonzero anchors and real nonuniform timestamps',()=>{
  assert.equal(eq(always(2,2,predicate('x','>=',4))).robustness,0);
  assert.equal(eq(eventually(2,5,predicate('x','>=',8))).witnessTimestamp,5);
  const exactEnd=eq(always(0,5,predicate('x','<=',8)));assert.equal(exactEnd.criticalSampleTimestamp,5);
  const nonzero=evaluateFormula(trace,always(0,3,predicate('x','>=',4)),2);assert.equal(nonzero.robustness,0);assert.equal(nonzero.requiredHorizon,5);
  assert.equal(evaluateFormula(trace,predicate('x','>=',0),1).status,'unknown');
});
test('incomplete horizons and empty recorded windows are explicit unknown results',()=>{
  const incomplete=evaluateFormula(trace,always(0,6,predicate('x','>=',0)),0);assert.equal(incomplete.status,'unknown');assert.equal(incomplete.requiredHorizon,6);
  const noSamples=evaluateFormula([{time:0,state:{x:1}},{time:5,state:{x:1}}],always(1,4,predicate('x','>=',0)),0);
  assert.equal(noSamples.status,'unknown');assert.match(noSamples.reason,/no recorded samples/);
  assert.equal(evaluateFormula([],predicate('x','>=',0),0).status,'unknown');
});
test('invalid intervals, unsupported operators and malformed trajectories fail clearly',()=>{
  assert.throws(()=>validateFormula(always(-1,2,predicate('x','>=',0))),/interval/);
  assert.throws(()=>validateFormula(eventually(3,2,predicate('x','>=',0))),/interval/);
  assert.throws(()=>validateFormula({op:'implies'}),/Unsupported/);
  assert.throws(()=>evaluateFormula([{time:2,state:{}},{time:1,state:{}}],predicate('x','>=',0),2),/strictly increasing/);
  assert.throws(()=>evaluateFormula(trace,predicate('x','>=',0),Infinity),/timestamp/);
});
test('physiological property library uses named recorded signals and recovery anchors',()=>{
  assert.equal(PHYSIOLOGICAL_PROPERTIES.length,6);
  const samples=Array.from({length:901},(_,time)=>({time,state:{temperature:time<360?35:37,spo2:time<360?92:96,heartRate:72}}));
  const properties=evaluatePropertyLibrary(samples,{schedule:[{type:'heat',start:60,end:360,magnitude:.8}]});
  const temp=properties.find(p=>p.propertyId==='temperature_recovery');assert.equal(temp.evaluationTimestamp,360);assert.equal(temp.requiredHorizon,540);assert.equal(temp.status,'satisfied');
  const untilResult=properties.find(p=>p.propertyId==='temperature_until_recovery');assert.equal(untilResult.evaluationTimestamp,360);assert.equal(untilResult.status,'satisfied');
  const noAnchor=evaluatePropertyLibrary(samples,{schedule:[]}).find(p=>p.propertyId==='temperature_recovery');assert.equal(noAnchor.status,'unknown');assert.match(noAnchor.reason,/No scheduled disturbance/);
  const short=evaluatePropertyLibrary(samples.slice(0,501),{schedule:[{type:'heat',start:60,end:360,magnitude:.8}]}).find(p=>p.propertyId==='temperature_recovery');assert.equal(short.status,'unknown');
});
test('STL study is deterministic, evaluates five matched scenarios, and documents incomplete recoveries',()=>{
  const a=compareSTLStudy(900),b=compareSTLStudy(900);assert.deepEqual(a,b);assert.equal(a.scenarios.length,5);
  assert.ok(a.scenarios.every(s=>s.configuration.dt===1&&s.configuration.topology==='original'));
  assert.ok(a.scenarios.every(s=>s.properties.length===6&&Number.isFinite(s.meanIAE)));
  const neutral=a.scenarios.find(s=>s.id==='neutral_baseline');assert.ok(neutral.properties.filter(p=>p.propertyId.includes('recovery')||p.propertyId.includes('until')).every(p=>p.status==='unknown'));
  const low=a.scenarios.find(s=>s.id==='low_oxygen_environment');assert.equal(low.properties.find(p=>p.propertyId==='oxygen_recovery').evaluationTimestamp,360);
  assert.ok(a.scenarios.every(s=>s.properties.filter(p=>p.status!=='unknown').every(p=>Number.isFinite(p.robustness))));
});
test('post-run STL monitoring does not change simulation trajectories or legacy metrics',()=>{
  const schedule=[{type:'heat',start:0,end:10,magnitude:.5}],direct=new Simulation({scenario:'baseline',schedule,record:false});direct.advance(300);
  const comparison=compare({scenario:'baseline',schedule},300),cooperative=comparison.results.find(r=>r.name==='cooperative');
  assert.deepEqual(cooperative.final,direct.snapshot().state);assert.equal(cooperative.metrics.meanIAE,direct.metrics.snapshot().meanIAE);
  assert.equal(cooperative.stl.length,6);assert.equal(cooperative.stl.find(p=>p.propertyId==='temperature_recovery').status,'satisfied');
});
