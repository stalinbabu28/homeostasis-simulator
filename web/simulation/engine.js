import {VERSION,AGENT_SPECS,PRESETS,ENVIRONMENTS,validateSchedule} from '../core/contracts.js';
import {Environment,inputsAt} from '../environment/dynamics.js';
import {Agent,observe} from '../agents/policies.js';
import {MessageBus} from '../communication/bus.js';
import {createTopology,graphMetrics,TOPOLOGY_NAMES} from '../communication/topology.js';
import {Allocator} from '../coordination/allocator.js';
import {AssistanceExchange} from '../coordination/assistance.js';
import {Metrics} from '../experiments/metrics.js';
const zero=()=>({ventilation:0,cardiac:0,insulin:0,glucagon:0,retention:0,cooling:0,warming:0,autonomicDrive:0});
const AGENT_CONTROLS=Object.freeze({respiratory:['ventilation'],cardiovascular:['cardiac'],metabolic:['insulin','glucagon'],renal:['retention'],nervous:['cooling','warming','autonomicDrive']});
export class Simulation {
  constructor(options={}){
    const config={mode:'cooperative',dt:1,messageDelay:0,messageTTL:30,environment:'temperate',scenario:'exercise',memory:true,messages:true,coordination:true,assistance:true,fatigue:true,capacity:1,allocationStrategy:'greedy',topology:'original',disabledAgent:null,recordEvery:5,record:true,...options};
    if(['memory','messages','coordination','assistance','fatigue','record'].some(k=>typeof config[k]!=='boolean'))throw new Error('Ablation and recording flags must be boolean');
    if(!['neutral','independent','communicating','cooperative'].includes(config.mode)||![1,.5,.25].includes(config.dt)||!ENVIRONMENTS[config.environment]||!Number.isFinite(config.messageDelay)||config.messageDelay<0||config.messageDelay>120||!Number.isFinite(config.messageTTL)||config.messageTTL<=0||!Number.isFinite(config.capacity)||config.capacity<0||config.capacity>2||!['greedy','optimal'].includes(config.allocationStrategy)||!TOPOLOGY_NAMES.includes(config.topology)||!Number.isInteger(config.recordEvery)||config.recordEvery<1||!(config.disabledAgent===null||AGENT_CONTROLS[config.disabledAgent]))throw new Error('Invalid simulation configuration');
    if(!options.schedule&&!PRESETS[config.scenario])throw new Error('Unknown scenario');
    this.topology=createTopology(config.topology,config.topologyEdges);
    if(config.topology==='custom')config.topologyEdges=Object.freeze(this.topology.edges.map(edge=>Object.freeze([...edge])));else delete config.topologyEdges;
    this.network=graphMetrics(this.topology);
    config.schedule=validateSchedule(options.schedule??PRESETS[config.scenario]);
    this.config=Object.freeze({...config,schedule:Object.freeze(config.schedule.map(e=>Object.freeze(e)))});
    this.environment=new Environment();this.agents=AGENT_SPECS.map(s=>new Agent(s.id));this.bus=new MessageBus(config.messageDelay,config.messageTTL);this.allocator=new Allocator(config.capacity);this.assistance=new AssistanceExchange();
    this.time=0;this.ticks=0;this.actions=zero();this.allocated=zero();this.requests=[];this.activeAllocation=null;this.inputs=inputsAt(0,config.schedule,config.environment);
    this.metrics=new Metrics(Math.max(0,...config.schedule.map(e=>e.end)));this.history=[];this.events=[];this.recentEvents=[];
    if(config.disabledAgent){const disabled=this.agents.find(a=>a.id===config.disabledAgent);disabled.action=Object.fromEntries(AGENT_CONTROLS[config.disabledAgent].map(control=>[control,0]));disabled.capability.applied={...disabled.action};}
    this.agents.filter(a=>a.id!==config.disabledAgent).forEach(a=>a.sense(observe(a.id,this.environment.snapshot()),1,config.memory));
    if(config.record)this.history.push(this.snapshot());
  }
  log(events){for(const e of events){this.metrics.event(e);if(this.config.record)this.events.push(e);this.recentEvents.push(e);}this.recentEvents=this.recentEvents.slice(-80);}
  step(){
    if(this.time>=86400)throw new Error('One-day run limit reached; export and reset');
    const c=this.config,t=this.time;
    const protocolMode=c.mode==='cooperative'&&c.coordination;
    const negotiate=protocolMode&&c.messages&&c.assistance&&!['respiratory','cardiovascular'].includes(c.disabledAgent);
    this.inputs=inputsAt(t,c.schedule,c.environment);
    this.agents.filter(a=>a.id!==c.disabledAgent).forEach(a=>a.capability.setImpairment(this.inputs.impairments[a.id]||0));
    for(const [index,e] of c.schedule.entries()){
      if(t<=e.start&&t+c.dt>e.start)this.log([{type:'disturbance-start',time:e.start,index,event:e}]);
      if(t<=e.end&&t+c.dt>e.end)this.log([{type:'disturbance-end',time:e.end,index,event:e}]);
    }
    // Decision cadence is 1 simulated second, independent of the physics dt.
    const decision=Number.isInteger(t);
    if(decision){
      const state=this.environment.snapshot();this.agents.filter(a=>a.id!==c.disabledAgent).forEach(a=>a.sense(observe(a.id,state),1,c.memory));
      if(c.messages&&['communicating','cooperative'].includes(c.mode)&&t%5===0){
        for(const [from,to] of this.topology.edges.filter(([from,to])=>from!==c.disabledAgent&&to!==c.disabledAgent)){
          this.log([this.bus.send(from,to,this.agents.find(a=>a.id===from).summary(),t)]);
        }
      }
    }
    // Publication precedes delivery: zero delay means same-time visibility.
    if(negotiate&&decision)this.log(this.assistance.begin(t,this.agents[0],this.agents[1],this.bus));
    // At zero delay, complete at most the three handshake legs at this boundary.
    // Positive delays remain queued; no future delivery is pulled forward.
    for(let round=0;round<4;round++){
      const delivered=this.bus.deliver(t);this.log(delivered);
      if(negotiate)this.log(this.assistance.handle(delivered,t,this.agents[0],this.agents[1],this.bus));
      if(delivered.length===0)break;
    }
    if(decision){
      const proposed=Object.assign(zero(),...this.agents.map(a=>{
        if(a.id===c.disabledAgent)return a.action;
        const inbox=c.messages&&c.mode!=='independent'&&c.mode!=='neutral'?this.bus.receive(a.id,t):[];
        return a.decide(inbox,{negotiated:negotiate,assistance:this.assistance.active?.amount||0});
      }));
      this.requests=[{agent:'cardiovascular',control:'cardiac',amount:proposed.cardiac,priority:this.agents[1].belief+this.agents[1].peer*.45},
        {agent:'nervous',control:'cooling',amount:proposed.cooling,priority:this.agents[4].belief}].filter(request=>request.agent!==c.disabledAgent);
      const allocation=this.allocator.allocate(this.requests,t,c.mode==='cooperative'&&c.coordination,c.allocationStrategy);
      this.log(allocation.events);if(allocation.optimization){this.activeAllocation=allocation.optimization;this.metrics.recordAllocation(allocation.optimization);}
      if(!(c.mode==='cooperative'&&c.coordination))this.activeAllocation=null;
      this.allocated=c.mode==='neutral'?zero():{...proposed,...allocation.grants};
    }
    // Capacity is applied every physics tick, including impairment boundaries
    // between decisions. The environment receives only achievable controls.
    this.actions=Object.assign(zero(),...this.agents.map(a=>a.id===c.disabledAgent?Object.fromEntries(AGENT_CONTROLS[a.id].map(control=>[control,0])):a.capability.apply(a.action,this.allocated||zero())));
    if(c.disabledAgent){for(const control of AGENT_CONTROLS[c.disabledAgent])this.actions[control]=0;}
    this.allocator.account(this.actions,c.dt);
    this.assistance.account(this.actions.cardiac,this.agents[1].belief,c.dt);
    this.agents.filter(a=>a.id!==c.disabledAgent).forEach(a=>a.capability.advance(c.dt,c.fatigue));this.metrics.recordCapabilities(this.agents,c.dt);
    const result=this.environment.advance(this.actions,this.inputs,c.dt);
    this.time=++this.ticks*c.dt;this.metrics.update(result.state,this.actions,this.time,c.dt,result.clipped,Boolean(this.activeAllocation?.binding));
    if(result.clipped.length)this.log([{type:'clipped',time:this.time,variables:result.clipped}]);
    if(c.record&&this.time%c.recordEvery===0)this.history.push(this.snapshot());
    return result.state;
  }
  advance(seconds){
    if(!Number.isFinite(seconds)||seconds<0||!Number.isInteger(seconds/this.config.dt)||this.time+seconds>86400)throw new Error('Advance must contain whole ticks within one day');
    for(let n=0;n<seconds/this.config.dt;n++)this.step();return this.snapshot();
  }
  communicationSnapshot(){
    return {topology:structuredClone(this.topology),graph:structuredClone(this.network),messages:{sent:this.metrics.events.sent,delivered:this.metrics.events.delivered,expired:this.metrics.events.expired,pending:this.bus.queue.length,averageDeliveryLatencySeconds:this.metrics.events.delivered?this.metrics.age/this.metrics.events.delivered:null}};
  }
  snapshot(){return {time:this.time,state:this.environment.snapshot(),actions:{...this.actions},agents:this.agents.map(a=>a.snapshot()),inputs:structuredClone(this.inputs),requests:structuredClone(this.requests),commitment:structuredClone(this.allocator.commitment),allocation:structuredClone(this.activeAllocation),communication:this.communicationSnapshot()};}
  export(){return {version:VERSION,configuration:structuredClone(this.config),decisionIntervalSeconds:1,messageIntervalSeconds:5,recording:'sampled state and decision context; complete lifecycle events; metrics integrated every physics tick',final:this.snapshot(),metrics:this.metrics.snapshot(),communication:this.communicationSnapshot(),history:structuredClone(this.history),events:structuredClone(this.events)};}
}
