import {clamp} from '../core/contracts.js';

// Educational actuator model. Rates are per simulated minute, not fitted physiology.
export class Capability {
  constructor(){this.fatigue=0;this.impairment=0;this.effort=0;this.applied={};this.unmet=0;}
  get available(){return (1-this.impairment)*(1-.6*this.fatigue);}
  setImpairment(value){this.impairment=clamp(value);}
  apply(requested,allocated){
    this.applied=Object.fromEntries(Object.keys(requested).map(k=>[k,Math.min(allocated[k]??0,this.available)]));
    this.effort=Math.max(0,...Object.values(this.applied));
    this.unmet=Object.keys(requested).reduce((sum,k)=>sum+Math.max(0,requested[k]-this.applied[k]),0);
    return {...this.applied};
  }
  advance(dt,enabled=true){
    this.fatigue=enabled?clamp(this.fatigue+dt/60*(.08*this.effort**2-.04*(1-this.effort)*this.fatigue)):0;
  }
  snapshot(){return {fatigue:this.fatigue,impairment:this.impairment,available:this.available,effort:this.effort,unmet:this.unmet,applied:{...this.applied}};}
}
