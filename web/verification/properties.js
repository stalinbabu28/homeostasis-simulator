import {and,always,eventually,predicate,until,evaluateFormula} from './stl.js';
import {ENVIRONMENTS} from '../core/contracts.js';

export const RECOVERY_WINDOW_SECONDS=180;
const band=(signal,low,high)=>and(predicate(signal,'>=',low),predicate(signal,'<=',high));

export const PHYSIOLOGICAL_PROPERTIES=Object.freeze([
  {id:'oxygen_safety',name:'Oxygen safety',explanation:'Oxygen saturation remains at or above 94% throughout the recorded run.',signal:'spo2',robustnessKind:'minimum',build:({duration})=>always(0,duration,predicate('spo2','>=',94))},
  {id:'temperature_safety',name:'Temperature safety',explanation:'Core temperature remains within the illustrative 35–39 °C monitoring envelope throughout the run.',signal:'temperature',robustnessKind:'minimum',build:({duration})=>always(0,duration,band('temperature',35,39))},
  {id:'heart_rate_safety',name:'Heart-rate safety',explanation:'Heart rate remains within the illustrative 45–130 bpm monitoring envelope throughout the run.',signal:'heartRate',robustnessKind:'minimum',build:({duration})=>always(0,duration,band('heartRate',45,130))},
  {id:'temperature_recovery',name:'Temperature recovery',explanation:'At least once within 180 seconds after the latest scheduled temperature-relevant disturbance ends, temperature is within 36.5–37.5 °C.',signal:'temperature',robustnessKind:'maximum',anchorKind:'temperature',build:()=>eventually(0,RECOVERY_WINDOW_SECONDS,band('temperature',36.5,37.5))},
  {id:'oxygen_recovery',name:'Oxygen recovery',explanation:'At least once within 180 seconds after the latest scheduled oxygen-relevant disturbance ends, SpO2 reaches 95%.',signal:'spo2',robustnessKind:'maximum',anchorKind:'oxygen',build:()=>eventually(0,RECOVERY_WINDOW_SECONDS,predicate('spo2','>=',95))},
  {id:'temperature_until_recovery',name:'Temperature until recovery',explanation:'From the temperature recovery anchor, temperature stays at or below 39 °C through and including a sample where it is at or below 37.5 °C, within 180 seconds.',signal:'temperature',robustnessKind:'until',anchorKind:'temperature',build:()=>until(0,RECOVERY_WINDOW_SECONDS,predicate('temperature','<=',39),predicate('temperature','<=',37.5))},
]);

function relevantTo(event,kind,baseEnvironment){
  if(kind==='temperature')return ['exercise','heat','fluid_loss'].includes(event.type)||(event.type==='environment'&&['ambient','humidity','wind'].some(key=>ENVIRONMENTS[event.environment]?.[key]!==ENVIRONMENTS[baseEnvironment]?.[key]));
  return ['exercise','oxygen_fault','hemoglobin_loss'].includes(event.type)||(event.type==='environment'&&ENVIRONMENTS[event.environment]?.oxygen!==ENVIRONMENTS[baseEnvironment]?.oxygen);
}
function lastRelevantEnd(schedule,kind,baseEnvironment){
  const events=(schedule||[]).filter(event=>relevantTo(event,kind,baseEnvironment));
  return events.length?Math.max(...events.map(event=>event.end)):null;
}
const formulaText=formula=>{
  switch(formula.op){
    case 'predicate':return `${formula.signal} ${formula.comparison} ${formula.value}`;
    case 'not':return `NOT (${formulaText(formula.child)})`;
    case 'and':return `(${formulaText(formula.left)} AND ${formulaText(formula.right)})`;
    case 'or':return `(${formulaText(formula.left)} OR ${formulaText(formula.right)})`;
    case 'always':return `G_[${formula.interval[0]},${formula.interval[1]}] (${formulaText(formula.child)})`;
    case 'eventually':return `F_[${formula.interval[0]},${formula.interval[1]}] (${formulaText(formula.child)})`;
    case 'until':return `(${formulaText(formula.left)}) U_[${formula.interval[0]},${formula.interval[1]}] (${formulaText(formula.right)})`;
  }
};
function unavailable(spec,reason,formula=null,evaluationTimestamp=null,requiredHorizon=null){
  return {propertyId:spec.id,name:spec.name,formula,formulaText:formula?formulaText(formula):null,evaluationTimestamp,requiredHorizon,status:'unknown',satisfied:null,robustness:null,criticalTimestamp:null,criticalSampleTimestamp:null,witnessTimestamp:null,explanation:spec.explanation,reason,robustnessKind:spec.robustnessKind,minimumMargin:null,maximumAchievedMargin:null};
}

export function evaluatePropertyLibrary(trajectory,{schedule=[],environment='temperate'}={}){
  if(!Array.isArray(trajectory))throw new Error('Property evaluation requires a trajectory array');
  const first=trajectory.length?(trajectory[0].time??trajectory[0].t):null,last=trajectory.length?(trajectory.at(-1).time??trajectory.at(-1).t):null;
  const duration=first===null?0:last-first;
  return PHYSIOLOGICAL_PROPERTIES.map(spec=>{
    const recovery=Boolean(spec.anchorKind),anchor=recovery?lastRelevantEnd(schedule,spec.anchorKind,environment):first;
    const formula=spec.build({duration}),evaluationTimestamp=anchor;
    if(recovery&&anchor===null)return unavailable(spec,'No scheduled disturbance relevant to this signal provides a recovery anchor.',formula,null,null);
    if(first===null)return unavailable(spec,'No trajectory samples are available.',formula,evaluationTimestamp,null);
    const result=evaluateFormula(trajectory,formula,evaluationTimestamp);
    return {propertyId:spec.id,name:spec.name,formula,formulaText:formulaText(formula),evaluationTimestamp,requiredHorizon:result.requiredHorizon,
      status:result.status,satisfied:result.satisfied,robustness:result.robustness,criticalTimestamp:result.criticalTimestamp,criticalSampleTimestamp:result.criticalSampleTimestamp,witnessTimestamp:result.witnessTimestamp,
      explanation:spec.explanation,reason:result.reason||null,robustnessKind:spec.robustnessKind,minimumMargin:spec.robustnessKind==='minimum'?result.robustness:null,maximumAchievedMargin:spec.robustnessKind==='maximum'?result.robustness:null};
  });
}
