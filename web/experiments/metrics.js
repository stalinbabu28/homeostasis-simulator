import {VARIABLES} from '../core/contracts.js';
export class Metrics {
  constructor(lastDisturbanceEnd=0){
    this.end=lastDisturbanceEnd;this.variables=Object.fromEntries(Object.keys(VARIABLES).map(k=>[k,{iae:0,peak:0,residual:0,outsideSeconds:0,above:0,below:0,crossings:0,settlingSeconds:null,stableSince:null,lastSign:0}]));
    this.effort=0;this.variation=0;this.saturationSeconds=0;this.clipping=0;this.previous={};
    this.capability={unmetControlSeconds:0,peakFatigue:0};
    this.events={sent:0,delivered:0,expired:0,accepted:0,partial:0,rejected:0,fulfilled:0,'assistance-request':0,'assistance-offer':0,'assistance-rejected':0,'assistance-expired':0,'assistance-accepted':0,'assistance-completed':0};this.age=0;
    this.allocation={strategy:null,decisions:0,bindingDecisions:0,bindingSeconds:0,weightedObjectiveSum:0,greedyObjectiveSum:0,optimalObjectiveSum:0,optimalityGapSum:0,totalUnmetRequests:0,capacityUtilizationSum:0,records:[]};
  }
  recordCapabilities(agents,dt){for(const a of agents){this.capability.unmetControlSeconds+=a.capability.unmet*dt;this.capability.peakFatigue=Math.max(this.capability.peakFatigue,a.capability.fatigue);}}
  event(e){if(e.type in this.events)this.events[e.type]++;if(e.type==='delivered')this.age+=e.age;}
  recordAllocation(record){
    const a=this.allocation;a.strategy=record.strategy;a.decisions++;if(record.binding)a.bindingDecisions++;
    a.weightedObjectiveSum+=record.weightedObjective;a.greedyObjectiveSum+=record.greedyObjective;a.optimalObjectiveSum+=record.optimalObjective;
    a.optimalityGapSum+=record.optimalityGap;a.totalUnmetRequests+=record.totalUnmetRequests;a.capacityUtilizationSum+=record.capacityUtilization;a.records.push(structuredClone(record));
  }
  update(state,actions,time,dt,clipped,bindingAllocation=false){
    if(bindingAllocation)this.allocation.bindingSeconds+=dt;
    for(const [k,[target,scale,tolerance]] of Object.entries(VARIABLES)){
      const m=this.variables[k],delta=state[k]-target,error=delta/scale,sign=Math.abs(delta)>tolerance?Math.sign(delta):0;
      m.iae+=Math.abs(error)*dt;m.peak=Math.max(m.peak,Math.abs(error));m.residual=error;
      m.above=Math.max(m.above,delta);m.below=Math.max(m.below,-delta);
      if(sign&&m.lastSign&&sign!==m.lastSign)m.crossings++;if(sign)m.lastSign=sign;
      if(Math.abs(delta)>tolerance){m.outsideSeconds+=dt;m.stableSince=null;m.settlingSeconds=null;}
      else if(time>=this.end){
        if(m.stableSince===null)m.stableSince=Math.max(this.end,time-dt);
        if(time-m.stableSince>=30)m.settlingSeconds=m.stableSince-this.end;
      }
    }
    for(const [k,v] of Object.entries(actions)){
      this.effort+=v*dt;this.variation+=Math.abs(v-(this.previous[k]||0));
      if(v>=1-1e-9)this.saturationSeconds+=dt;
    }
    this.previous={...actions};this.clipping+=clipped.length;
  }
  snapshot(){
    return {variables:structuredClone(this.variables),meanIAE:Object.values(this.variables).reduce((s,m)=>s+m.iae,0)/Object.keys(this.variables).length,
      effort:this.effort,variation:this.variation,saturationSeconds:this.saturationSeconds,clipping:this.clipping,capability:{...this.capability},events:{...this.events},meanMessageAge:this.events.delivered?this.age/this.events.delivered:null,
      allocation:{...this.allocation,meanCapacityUtilization:this.allocation.decisions?this.allocation.capacityUtilizationSum/this.allocation.decisions:null,records:structuredClone(this.allocation.records)}};
  }
}
