export const VERSION = 'homeosim-web-2.1';
// target, error scale, tolerance, lower bound, upper bound, unit
export const VARIABLES = Object.freeze({
  paO2:[95,20,5,30,140,'mmHg'], co2:[40,15,4,20,80,'mmHg'],
  heartRate:[72,30,10,40,190,'bpm'], perfusion:[1,.3,.1,.2,2,'relative'],
  glucose:[92,35,10,35,250,'mg/dL'], hydration:[1,.15,.04,.5,1.2,'relative'],
  temperature:[37,1.5,.3,33,42,'°C'], lactate:[1,3,.5,.3,12,'mmol/L'],
  hemoglobin:[14,5,1,5,20,'g/dL'], insulinEffect:[0,1,.1,0,1,'relative'],
  respiratoryRate:[14,10,4,6,45,'/min'],
});
export const TARGETS=Object.freeze(Object.fromEntries(Object.entries(VARIABLES).map(([k,v])=>[k,v[0]])));
export const AGENT_SPECS=Object.freeze([
  {id:'respiratory',label:'Respiratory',observes:['paO2','co2'],charts:['paO2','co2','respiratoryRate','spo2']},
  {id:'cardiovascular',label:'Cardiovascular',observes:['perfusion','oxygenDelivery'],charts:['perfusion','heartRate','oxygenDelivery','hemoglobin']},
  {id:'metabolic',label:'Metabolic',observes:['glucose','lactate'],charts:['glucose','insulinEffect','lactate']},
  {id:'renal',label:'Renal / fluid',observes:['hydration'],charts:['hydration']},
  {id:'nervous',label:'Nervous / autonomic',observes:['temperature','heartRate'],charts:['temperature','heartRate']},
]);
export const clamp=(v,lo=0,hi=1)=>Math.max(lo,Math.min(hi,v));
export const ENVIRONMENTS=Object.freeze({
  temperate:{ambient:22,humidity:.45,wind:.2,oxygen:1}, hot_humid:{ambient:34,humidity:.82,wind:.08,oxygen:1},
  cold_windy:{ambient:5,humidity:.45,wind:.8,oxygen:1}, low_oxygen:{ambient:22,humidity:.45,wind:.2,oxygen:.82},
});
export const PRESETS={
  baseline:[], exercise:[{type:'exercise',start:60,end:360,magnitude:.7}],
  oxygen_fault:[{type:'oxygen_fault',start:60,end:360,magnitude:.6}],
  dehydration:[{type:'fluid_loss',start:60,end:360,magnitude:.8}],
  glucose_drop:[{type:'glucose_drain',start:60,end:360,magnitude:1}],
  fever:[{type:'heat',start:60,end:360,magnitude:.8}],
  low_hemoglobin:[{type:'hemoglobin_loss',start:60,end:360,magnitude:1}],
  conflict:[{type:'exercise',start:60,end:360,magnitude:.8},{type:'heat',start:60,end:360,magnitude:1}],
  agent_impairment:[{type:'exercise',start:60,end:360,magnitude:.8},{type:'agent_impairment',agent:'respiratory',start:90,end:360,magnitude:.85}],
  day:[{type:'meal',start:1800,end:5400,magnitude:.7},{type:'exercise',start:7200,end:9000,magnitude:.6},
    {type:'drink',start:9000,end:9600,magnitude:.5},{type:'meal',start:21600,end:25200,magnitude:.8},
    {type:'environment',start:25200,end:32400,environment:'hot_humid'},
    {type:'drink',start:28800,end:29400,magnitude:.6},{type:'meal',start:43200,end:46800,magnitude:.7}],
};
export const EVENT_TYPES=['exercise','oxygen_fault','fluid_loss','glucose_drain','heat','hemoglobin_loss','meal','drink','environment','agent_impairment'];
export function validateSchedule(events){
  if(!Array.isArray(events)) throw new Error('Schedule must be an array');
  return events.map((e,i)=>{
    if(!e) throw new Error(`Invalid schedule event ${i+1}`);
    const validMagnitude=e.type==='environment'
      ? e.magnitude===undefined||(Number.isFinite(e.magnitude)&&e.magnitude>=0&&e.magnitude<=1)
      : Number.isFinite(e.magnitude)&&e.magnitude>=0&&e.magnitude<=1;
    if(!e||!EVENT_TYPES.includes(e.type)||!Number.isFinite(e.start)||!Number.isFinite(e.end)||e.start<0||e.end<=e.start||e.end>86400||!validMagnitude||(e.type==='environment'&&!ENVIRONMENTS[e.environment])) throw new Error(`Invalid schedule event ${i+1}`);
    return {...e};
  });
}
