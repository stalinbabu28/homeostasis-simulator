import {AGENT_SPECS,clamp} from '../core/contracts.js';
import {Capability} from './capability.js';
export function observe(id,state){
  const spec=AGENT_SPECS.find(a=>a.id===id); if(!spec) throw new Error('Unknown agent');
  return Object.freeze(Object.fromEntries(spec.observes.map(k=>[k,state[k]])));
}
export class Agent {
  constructor(id){this.id=id;this.belief=0;this.observation={};this.action={};this.peer=0;this.capability=new Capability();this.reason='No decision yet';}
  sense(observation,interval,memory=true){
    this.observation={...observation}; const o=observation;
    const error={respiratory:()=>Math.max((95-o.paO2)/20,(o.co2-40)/15),
      cardiovascular:()=>Math.max((1-o.perfusion)/.3,(1-o.oxygenDelivery)/.3),
      metabolic:()=>Math.max(Math.abs(o.glucose-92)/35,(o.lactate-1)/3),
      renal:()=>(1-o.hydration)/.15,nervous:()=>Math.abs(o.temperature-37)/1.5}[this.id]();
    this.belief+=(memory?1-Math.exp(-interval/20):1)*(clamp(error)-this.belief);
  }
  summary(){return {urgency:this.belief,observation:{...this.observation},capability:this.capability.snapshot()};}
  offerAssistance(amount){
    const localDemand=this.belief;
    const spare=Math.max(0,this.capability.available-localDemand);
    const offered=localDemand>.7?0:Math.min(amount,spare*.5);
    return {amount:offered,reason:localDemand>.7?'Own local urgency exceeds the assistance threshold.':offered<amount?'Only half of spare capacity is offered; retain a local reserve.':'Requested assistance fits within the local reserve policy.'};
  }
  acceptsAssistance(){return this.belief>.05;}
  decide(messages,{negotiated=false,assistance=0}={}){
    const from=id=>messages.filter(m=>m.from===id&&(!m.kind||m.kind==='summary')).reduce((v,m)=>Math.max(v,m.payload.urgency),0);
    const b=this.belief,o=this.observation;
    this.peer=this.id==='cardiovascular'?from('respiratory'):this.id==='respiratory'?from('cardiovascular'):this.id==='nervous'?from('renal'):0;
    if(this.id==='respiratory') this.action={ventilation:clamp(b+.35*this.peer)};
    if(this.id==='cardiovascular') this.action={cardiac:clamp(b+(negotiated?assistance:.45*this.peer))};
    if(this.id==='metabolic') this.action={insulin:o.glucose>92?clamp((o.glucose-92)/35):0,glucagon:o.glucose<92?clamp((92-o.glucose)/35):0};
    if(this.id==='renal') this.action={retention:b};
    if(this.id==='nervous') this.action={cooling:o.temperature>37?clamp(b*(1-.7*this.peer)):0,warming:o.temperature<37?b:0,
      autonomicDrive:clamp(Math.max(0,(o.temperature-37)/1.5)+Math.max(0,(72-o.heartRate)/30))};
    return {...this.action};
  }
  snapshot(){return structuredClone({id:this.id,observation:this.observation,belief:this.belief,peer:this.peer,action:this.action,reason:this.reason,capability:this.capability.snapshot()});}
}
