// Centralized resource allocation. The optimal option solves a convex two-control problem; it is not distributed optimization.
const CONTROLS=['cardiac','cooling'];
const TOLERANCE=1e-12;

export function priorityToWeight(priority){
  if(!Number.isFinite(priority)||priority<0)throw new Error('Priority must be finite and nonnegative');
  return 1+9*(priority/(1+priority));
}

function normalizeProblem(requests,capacity,weights){
  if(!Array.isArray(requests))throw new Error('Optimization requests must be an array');
  if(!Number.isFinite(capacity)||capacity<0)throw new Error('Capacity must be finite and nonnegative');
  const requestByControl={};
  for(const request of requests){
    if(!request||!CONTROLS.includes(request.control))throw new Error('Optimization supports cardiac and cooling requests only');
    if(request.control in requestByControl)throw new Error(`Duplicate request for ${request.control}`);
    if(!Number.isFinite(request.amount)||request.amount<0||request.amount>1)throw new Error('Requests must be finite and within [0,1]');
    if(!Number.isFinite(request.priority)||request.priority<0)throw new Error('Priority must be finite and nonnegative');
    requestByControl[request.control]=request;
  }
  if(CONTROLS.some(control=>!requestByControl[control]))throw new Error('Both cardiac and cooling requests are required');
  const requestAmounts=Object.fromEntries(CONTROLS.map(control=>[control,requestByControl[control].amount]));
  const resolvedWeights=weights===undefined?Object.fromEntries(CONTROLS.map(control=>[control,priorityToWeight(requestByControl[control].priority)])):weights;
  if(!resolvedWeights||CONTROLS.some(control=>!Number.isFinite(resolvedWeights[control])||resolvedWeights[control]<=0))throw new Error('Optimization weights must be finite and strictly positive');
  return {requestByControl,requestAmounts,weights:Object.fromEntries(CONTROLS.map(control=>[control,resolvedWeights[control]]))};
}

export function weightedAllocationObjective(requests,grants,weights){
  const {requestAmounts,weights:resolvedWeights}=normalizeProblem(requests,0,weights);
  return CONTROLS.reduce((sum,control)=>{
    const grant=grants?.[control];
    if(!Number.isFinite(grant)||grant<0||grant>requestAmounts[control])throw new Error(`Invalid ${control} grant`);
    const unmet=requestAmounts[control]-grant;
    return sum+resolvedWeights[control]*unmet*unmet;
  },0);
}

export function solveOptimalAllocation(requests,capacity,weights){
  const {requestAmounts,weights:resolvedWeights}=normalizeProblem(requests,capacity,weights);
  const total=requestAmounts.cardiac+requestAmounts.cooling;
  if(total<=capacity)return {grants:{...requestAmounts},weights:resolvedWeights,objective:weightedAllocationObjective(requests,requestAmounts,resolvedWeights)};
  if(capacity===0)return {grants:{cardiac:0,cooling:0},weights:resolvedWeights,objective:weightedAllocationObjective(requests,{cardiac:0,cooling:0},resolvedWeights)};

  // KKT in unmet-request variables x_i=r_i-u_i: x_i=lambda/(2w_i).
  // Scale inverse weights by the smallest active weight so 1/w cannot overflow.
  let shortage=total-capacity;
  const unmet={cardiac:0,cooling:0};
  let active=CONTROLS.filter(control=>requestAmounts[control]>0);
  while(active.length&&shortage>0){
    const minWeight=Math.min(...active.map(control=>resolvedWeights[control]));
    const inverseScaled=Object.fromEntries(active.map(control=>[control,minWeight/resolvedWeights[control]]));
    const inverseSum=active.reduce((sum,control)=>sum+inverseScaled[control],0);
    const proposed=Object.fromEntries(active.map(control=>[control,shortage*inverseScaled[control]/inverseSum]));
    const saturated=active.filter(control=>proposed[control]>requestAmounts[control]);
    if(!saturated.length){for(const control of active)unmet[control]=proposed[control];shortage=0;break;}
    for(const control of saturated){unmet[control]=requestAmounts[control];shortage-=requestAmounts[control];}
    active=active.filter(control=>!saturated.includes(control));
  }
  const grants=Object.fromEntries(CONTROLS.map(control=>[control,Math.max(0,requestAmounts[control]-unmet[control])]));
  let granted=grants.cardiac+grants.cooling;
  if(granted>capacity){
    let excess=granted-capacity;
    for(const control of [...CONTROLS].reverse())if(grants[control]>0){const reduction=Math.min(grants[control],excess);grants[control]-=reduction;excess-=reduction;if(excess===0)break;}
    granted=grants.cardiac+grants.cooling;
  }
  if(granted>capacity+TOLERANCE)throw new Error('Optimal allocation failed the capacity constraint');
  return {grants,weights:resolvedWeights,objective:weightedAllocationObjective(requests,grants,resolvedWeights)};
}

function greedyGrants(requests,capacity){
  let remaining=capacity;const grants={};
  for(const request of [...requests].sort((a,b)=>b.priority-a.priority||a.control.localeCompare(b.control))){
    const grant=Math.min(remaining,request.amount);remaining-=grant;grants[request.control]=grant;
  }
  return grants;
}

function allocationRecord(requests,grants,capacity,strategy){
  const {requestAmounts,weights}=normalizeProblem(requests,capacity);
  const greedy=greedyGrants(requests,capacity),optimal=solveOptimalAllocation(requests,capacity,weights).grants;
  const objective=weightedAllocationObjective(requests,grants,weights),greedyObjective=weightedAllocationObjective(requests,greedy,weights),optimalObjective=weightedAllocationObjective(requests,optimal,weights);
  const totalRequested=requestAmounts.cardiac+requestAmounts.cooling,totalGranted=grants.cardiac+grants.cooling;
  return {time:null,strategy,capacity,requests:{...requestAmounts},priorities:Object.fromEntries(CONTROLS.map(control=>[control,requests.find(r=>r.control===control).priority])),weights,
    grants:{cardiac:grants.cardiac,cooling:grants.cooling},binding:totalRequested>capacity,weightedObjective:objective,greedyObjective,optimalObjective,
    optimalityGap:objective-optimalObjective,unmetRequests:Object.fromEntries(CONTROLS.map(control=>[control,Math.max(0,requestAmounts[control]-grants[control])])),
    totalUnmetRequests:Math.max(0,totalRequested-totalGranted),capacityUtilization:capacity===0?0:Math.min(1,totalGranted/capacity)};
}

export class Allocator {
  constructor(capacity=1){this.capacity=capacity;this.commitment=null;this.serial=0;}
  allocate(requests,time,cooperative,strategy='greedy'){
    const events=[];
    if(!Array.isArray(requests))throw new Error('Allocation requests must be an array');
    const normalized=CONTROLS.map(control=>requests.find(request=>request.control===control)||{agent:control==='cardiac'?'cardiovascular':'nervous',control,amount:0,priority:0});
    if(this.commitment&&time>=this.commitment.until){events.push({type:this.commitment.shortfall>1e-8?'breached':'fulfilled',time,commitment:structuredClone(this.commitment),reason:this.commitment.shortfall>1e-8?'Actuator capability could not deliver the full reserved grant.':'Reserved controls were delivered throughout the interval.'});this.commitment=null;}
    if(!cooperative){const total=normalized.reduce((s,r)=>s+r.amount,0);return {grants:Object.fromEntries(normalized.map(r=>[r.control,r.amount*Math.min(1,this.capacity/(total||1))])),events};}
    if(!['greedy','optimal'].includes(strategy))throw new Error('Unknown allocation strategy');
    let optimization=null;
    if(!this.commitment){
      const grants=strategy==='optimal'?solveOptimalAllocation(normalized,this.capacity).grants:greedyGrants(normalized,this.capacity);
      optimization=allocationRecord(normalized,grants,this.capacity,strategy);
      optimization.time=time;
      for(const request of normalized){const grant=grants[request.control]??0;if(request.amount>0)events.push({type:grant===request.amount?'accepted':grant>0?'partial':'rejected',time,request:{...request},grant});}
      this.commitment={id:`c${++this.serial}`,start:time,until:time+5,grants,shortfall:0,optimization:structuredClone(optimization)};
    }
    return {grants:{...this.commitment.grants},events,optimization};
  }
  account(applied,dt){
    if(!this.commitment)return;
    this.commitment.shortfall+=(Object.entries(this.commitment.grants).reduce((sum,[control,grant])=>sum+Math.max(0,grant-(applied[control]||0)),0))*dt;
  }
}
