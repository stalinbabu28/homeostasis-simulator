import {proposition,knows,elNot,elAnd,elOr,evaluateEpistemicFormula,summarizeKnowledge} from './epistemic.js';

export const EPISTEMIC_PROPERTIES=Object.freeze([
  {id:'respiratory_oxygen_knowledge',name:'Respiratory knows oxygen status',agent:'respiratory',proposition:'oxygen_unsafe',formula:elOr(knows('respiratory',proposition('oxygen_unsafe')),knows('respiratory',elNot(proposition('oxygen_unsafe')))),explanation:'PaO2 is directly observed and the abstraction aligns oxygen_unsafe with derived SpO2 < 94%; the formula allows knowing either true or false.'},
  {id:'respiratory_temperature_ignorance',name:'Respiratory cannot determine high temperature',agent:'respiratory',proposition:'temperature_high',formula:elAnd(elNot(knows('respiratory',proposition('temperature_high'))),elNot(knows('respiratory',elNot(proposition('temperature_high'))))),explanation:'Respiratory observation fields do not include temperature; worlds may agree on respiratory observations and differ on temperature, so neither the proposition nor its negation is known.'},
  {id:'nervous_temperature_knowledge',name:'Nervous knows temperature status',agent:'nervous',proposition:'temperature_high',formula:elOr(knows('nervous',proposition('temperature_high')),knows('nervous',elNot(proposition('temperature_high')))),explanation:'Temperature is directly observed; the abstraction aligns temperature_high with temperature > 39 °C.'},
  {id:'renal_hydration_knowledge',name:'Renal knows hydration status',agent:'renal',proposition:'hydration_low',formula:elOr(knows('renal',proposition('hydration_low')),knows('renal',elNot(proposition('hydration_low')))),explanation:'Hydration is directly observed and the threshold is target minus the model tolerance (0.96).'},
  {id:'cardiovascular_perfusion_knowledge',name:'Cardiovascular knows perfusion status',agent:'cardiovascular',proposition:'perfusion_low',formula:elOr(knows('cardiovascular',proposition('perfusion_low')),knows('cardiovascular',elNot(proposition('perfusion_low')))),explanation:'Perfusion is directly observed; the abstraction threshold is target minus tolerance (0.9).'},
  {id:'nervous_renal_report_knowledge',name:'Nervous knows hydration status from renal report',agent:'nervous',proposition:'hydration_low',formula:elOr(knows('nervous',proposition('hydration_low')),knows('nervous',elNot(proposition('hydration_low')))),explanation:'Nervous does not observe hydration directly. This formula is justified only when a fresh delivered Renal summary includes its declared hydration observation; urgency alone is not the assertion.'},
  {id:'nervous_oxygen_unknown',name:'Nervous cannot determine oxygen status',agent:'nervous',proposition:'oxygen_unsafe',formula:elAnd(elNot(knows('nervous',proposition('oxygen_unsafe'))),elNot(knows('nervous',elNot(proposition('oxygen_unsafe'))))),explanation:'Oxygen is not in the nervous observation contract; absent a delivered proposition-bearing report, it cannot determine either the true or false status.'},
]);

export function evaluateEpistemicPropertyLibrary(model,worldId){
  return EPISTEMIC_PROPERTIES.map(spec=>{
    const result=evaluateEpistemicFormula(model,worldId,spec.formula),summary=summarizeKnowledge(model,worldId,spec.agent,spec.proposition);
    return {propertyId:spec.id,name:spec.name,agent:spec.agent,proposition:spec.proposition,formula:spec.formula,truth:result.truth,status:summary.status,actualTruth:summary.actualTruth,compatibleWorldIds:summary.compatibleWorldIds,compatibleWorldCount:summary.compatibleWorldCount,explanation:spec.explanation};
  });
}
