import {TARGETS,VARIABLES,ENVIRONMENTS,clamp} from '../core/contracts.js';
const saturation=p=>1/(1+(26.8/p)**2.7);
const referenceContent=1.34*14*saturation(95)+.003*95;
export function derive(s){
  const spo2=100*saturation(s.paO2), oxygenContent=1.34*s.hemoglobin*spo2/100+.003*s.paO2;
  return {...s,spo2,oxygenContent,oxygenDelivery:s.perfusion*oxygenContent/referenceContent};
}
export function inputsAt(time,schedule,environment){
  const input={exercise:0,oxygen_fault:0,fluid_loss:0,glucose_drain:0,heat:0,hemoglobin_loss:0,meal:0,drink:0,impairments:{},environment:{...ENVIRONMENTS[environment]}};
  for(const e of schedule) if(time>=e.start&&time<e.end){
    if(e.type==='environment') input.environment={...ENVIRONMENTS[e.environment]};
    else if(e.type==='agent_impairment')input.impairments[e.agent]=clamp((input.impairments[e.agent]||0)+e.magnitude);
    else input[e.type]+=e.magnitude;
  }
  return input;
}
export class Environment {
  #state;
  constructor(initial=TARGETS){this.#state={...initial};}
  snapshot(){return derive(this.#state);}
  advance(a,input,dt){
    const s=this.#state,d=derive(s),e=input.environment,load=input.exercise;
    const deficit=Math.max(0,1+.25*load-d.oxygenDelivery);
    const efficiency=clamp((1-e.humidity+e.wind)/.75,.1,2);
    // Every RHS uses the pre-step state; derivatives are state units/minute.
    const rates={
      paO2:.35*(95-s.paO2)+9*a.ventilation-10*input.oxygen_fault-25*(1-e.oxygen)-3*load,
      co2:.4*(40-s.co2)+6*load-7*a.ventilation,
      heartRate:.8*(72+30*load+18*a.cardiac+6*a.autonomicDrive-s.heartRate),
      perfusion:.6*(1+.55*a.cardiac+.2*(s.heartRate/72-1)+.8*(s.hydration-1)-.12*a.cooling-s.perfusion),
      glucose:.12*(92-s.glucose)+14*input.meal-8*input.glucose_drain-4*load+10*a.glucagon-12*s.insulinEffect,
      insulinEffect:.5*(a.insulin-s.insulinEffect),
      hydration:.08*(1-s.hydration)+.015*a.retention+.03*input.drink-.025*input.fluid_loss-.004*load-.012*a.cooling*efficiency,
      temperature:.18*(37-s.temperature)+.018*(e.ambient-22)*(1+e.wind)+.25*load+.35*input.heat-.45*a.cooling*efficiency+.3*a.warming,
      lactate:.4*(1-s.lactate)+1.8*deficit+.2*load,
      hemoglobin:.5*(14-5*input.hemoglobin_loss-s.hemoglobin),
      respiratoryRate:.8*(14+12*a.ventilation-s.respiratoryRate),
    };
    const next={},clipped=[];
    for(const [k,rate] of Object.entries(rates)){
      const raw=s[k]+rate*dt/60; next[k]=clamp(raw,VARIABLES[k][3],VARIABLES[k][4]);
      if(next[k]!==raw) clipped.push(k);
    }
    this.#state=next; return {state:this.snapshot(),clipped};
  }
}
