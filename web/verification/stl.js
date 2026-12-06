// Bounded discrete-time STL monitor over recorded state samples.
const TIME_EPSILON=1e-9;
const COMPARISONS=new Set(['>=','<=','>','<']);
const temporal=(op,a,b,childOrLeft,childOrRight)=>({op,interval:[a,b],...(op==='until'?{left:childOrLeft,right:childOrRight}:{child:childOrLeft})});

export const predicate=(signal,comparison,value)=>({op:'predicate',signal,comparison,value});
export const not=child=>({op:'not',child});
export const and=(left,right)=>({op:'and',left,right});
export const or=(left,right)=>({op:'or',left,right});
export const always=(a,b,child)=>temporal('always',a,b,child);
export const eventually=(a,b,child)=>temporal('eventually',a,b,child);
export const until=(a,b,left,right)=>temporal('until',a,b,left,right);

export function validateFormula(formula){
  if(!formula||typeof formula!=='object'||Array.isArray(formula))throw new Error('STL formula must be an object');
  switch(formula.op){
    case 'predicate':
      if(typeof formula.signal!=='string'||!formula.signal.trim()||!COMPARISONS.has(formula.comparison)||!Number.isFinite(formula.value))throw new Error('Invalid STL predicate');
      break;
    case 'not':validateFormula(formula.child);break;
    case 'and':case 'or':validateFormula(formula.left);validateFormula(formula.right);break;
    case 'always':case 'eventually':case 'until':{
      if(!Array.isArray(formula.interval)||formula.interval.length!==2)throw new Error(`Invalid ${formula.op} interval; expected [a,b]`);
      const [a,b]=formula.interval||[];
      if(!Number.isFinite(a)||!Number.isFinite(b)||a<0||b<a)throw new Error(`Invalid ${formula.op} interval; require 0 <= a <= b`);
      if(formula.op==='until'){validateFormula(formula.left);validateFormula(formula.right);}
      else validateFormula(formula.child);
      break;
    }
    default:throw new Error(`Unsupported STL operator: ${String(formula.op)}`);
  }
  return formula;
}

export function formulaHorizonSeconds(formula){
  validateFormula(formula);
  switch(formula.op){
    case 'predicate':return 0;
    case 'not':return formulaHorizonSeconds(formula.child);
    case 'and':case 'or':return Math.max(formulaHorizonSeconds(formula.left),formulaHorizonSeconds(formula.right));
    case 'always':case 'eventually':return formula.interval[1]+formulaHorizonSeconds(formula.child);
    case 'until':return formula.interval[1]+Math.max(formulaHorizonSeconds(formula.left),formulaHorizonSeconds(formula.right));
  }
}

function trajectoryInfo(trajectory){
  if(!Array.isArray(trajectory))throw new Error('STL trajectory must be an array');
  let previous=-Infinity;
  for(const sample of trajectory){
    const time=sample?.time??sample?.t;
    if(!Number.isFinite(time)||time<=previous)throw new Error('STL timestamps must be finite and strictly increasing simulated seconds');
    if(!sample.state||typeof sample.state!=='object')throw new Error('Each STL sample must contain a state object');
    previous=time;
  }
  return {first:trajectory.length?(trajectory[0].time??trajectory[0].t):null,last:trajectory.length?(trajectory.at(-1).time??trajectory.at(-1).t):null};
}
const sampleTime=sample=>sample.time??sample.t;
const unknown=(reason,evaluationTime,requiredHorizon)=>({known:false,robustness:null,satisfied:null,status:'unknown',reason,evaluationTime,requiredHorizon,criticalTimestamp:null,criticalSampleTimestamp:null,witnessTimestamp:null});
function statusOf(value){return value>0?'satisfied':value<0?'violated':'boundary';}
function known(value,satisfied,evaluationTime,requiredHorizon,criticalTimestamp=evaluationTime,criticalSampleTimestamp=evaluationTime,witnessTimestamp=null){
  return {known:true,robustness:value,satisfied,status:statusOf(value),evaluationTime,requiredHorizon,criticalTimestamp,criticalSampleTimestamp,witnessTimestamp};
}
function unknownFrom(child,evaluationTime,requiredHorizon){return unknown(child.reason||'A required subformula is unknown',evaluationTime,requiredHorizon);}
function exactIndex(trajectory,time){
  let low=0,high=trajectory.length;
  while(low<high){const mid=(low+high)>>1;if(sampleTime(trajectory[mid])<time-TIME_EPSILON)low=mid+1;else high=mid;}
  return low<trajectory.length&&Math.abs(sampleTime(trajectory[low])-time)<=TIME_EPSILON?low:-1;
}
function rangeIndices(trajectory,from,to){
  let low=0,high=trajectory.length;
  while(low<high){const mid=(low+high)>>1;if(sampleTime(trajectory[mid])<from-TIME_EPSILON)low=mid+1;else high=mid;}
  const start=low;high=trajectory.length;
  while(low<high){const mid=(low+high)>>1;if(sampleTime(trajectory[mid])<=to+TIME_EPSILON)low=mid+1;else high=mid;}
  return Array.from({length:low-start},(_,offset)=>start+offset);
}
function evalInternal(trajectory,formula,time,availableEnd){
  const requiredHorizon=time+formulaHorizonSeconds(formula);
  if(!trajectory.length)return unknown('No trajectory samples are available',time,requiredHorizon);
  if(time<sampleTime(trajectory[0])-TIME_EPSILON||time>availableEnd+TIME_EPSILON)return unknown('Evaluation timestamp is outside the recorded trace',time,requiredHorizon);
  const origin=exactIndex(trajectory,time);
  if(origin<0)return unknown('Evaluation timestamp has no recorded sample',time,requiredHorizon);
  if(requiredHorizon>availableEnd+TIME_EPSILON)return unknown('Required temporal horizon extends beyond the recorded trace',time,requiredHorizon);
  const sample=trajectory[origin],state=sample.state;
  switch(formula.op){
    case 'predicate':{
      const value=state[formula.signal];
      if(!Number.isFinite(value))return unknown(`Signal ${formula.signal} is missing or non-finite at ${sampleTime(sample)}s`,time,requiredHorizon);
      let robustness,satisfied;
      if(formula.comparison==='>='||formula.comparison==='>'){robustness=value-formula.value;satisfied=formula.comparison==='>='?value>=formula.value:value>formula.value;}
      else{robustness=formula.value-value;satisfied=formula.comparison==='<='?value<=formula.value:value<formula.value;}
      return known(robustness,satisfied,time,requiredHorizon,sampleTime(sample),sampleTime(sample));
    }
    case 'not':{
      const child=evalInternal(trajectory,formula.child,time,availableEnd);if(!child.known)return unknownFrom(child,time,requiredHorizon);
      return known(-child.robustness,!child.satisfied,time,requiredHorizon,child.criticalTimestamp,child.criticalSampleTimestamp);
    }
    case 'and':case 'or':{
      const left=evalInternal(trajectory,formula.left,time,availableEnd),right=evalInternal(trajectory,formula.right,time,availableEnd);
      if(!left.known)return unknownFrom(left,time,requiredHorizon);if(!right.known)return unknownFrom(right,time,requiredHorizon);
      const chooseLeft=formula.op==='and'?left.robustness<=right.robustness:left.robustness>=right.robustness;
      return known(formula.op==='and'?Math.min(left.robustness,right.robustness):Math.max(left.robustness,right.robustness),formula.op==='and'?(left.satisfied&&right.satisfied):(left.satisfied||right.satisfied),time,requiredHorizon,
        chooseLeft?left.criticalTimestamp:right.criticalTimestamp,chooseLeft?left.criticalSampleTimestamp:right.criticalSampleTimestamp);
    }
    case 'always':case 'eventually':{
      const [a,b]=formula.interval,start=time+a,end=time+b;
      if(end>availableEnd+TIME_EPSILON)return unknown('Required temporal horizon extends beyond the recorded trace',time,end+formulaHorizonSeconds(formula.child));
      const indices=rangeIndices(trajectory,start,end);if(!indices.length)return unknown('Temporal interval contains no recorded samples',time,end+formulaHorizonSeconds(formula.child));
      const values=[];for(const i of indices){const result=evalInternal(trajectory,formula.child,sampleTime(trajectory[i]),availableEnd);if(!result.known)return unknownFrom(result,time,requiredHorizon);values.push({result,sampleTime:sampleTime(trajectory[i])});}
      const isAlways=formula.op==='always';let selected=values[0];for(const item of values.slice(1))if(isAlways?item.result.robustness<selected.result.robustness:item.result.robustness>selected.result.robustness)selected=item;
      const satisfied=isAlways?values.every(v=>v.result.satisfied):values.some(v=>v.result.satisfied);
      return known(selected.result.robustness,satisfied,time,requiredHorizon,selected.result.criticalTimestamp,selected.sampleTime,isAlways?null:selected.sampleTime);
    }
    case 'until':{
      const [a,b]=formula.interval,start=time+a,end=time+b;
      if(end>availableEnd+TIME_EPSILON)return unknown('Required temporal horizon extends beyond the recorded trace',time,end+Math.max(formulaHorizonSeconds(formula.left),formulaHorizonSeconds(formula.right)));
      const witnesses=rangeIndices(trajectory,start,end);if(!witnesses.length)return unknown('Until interval contains no recorded samples',time,end);
      const prefix=rangeIndices(trajectory,time,end),candidates=[];let prefixCursor=0,prefixMinimum=null,prefixMinimumTime=null,prefixMinimumSample=null,leftHolds=true;
      for(const witnessIndex of witnesses){
        const witnessTime=sampleTime(trajectory[witnessIndex]),right=evalInternal(trajectory,formula.right,witnessTime,availableEnd);
        if(!right.known)return unknownFrom(right,time,requiredHorizon);
        // Closed-prefix convention: phi must hold at every sample from t through the witness, including the witness sample.
        while(prefixCursor<prefix.length&&sampleTime(trajectory[prefix[prefixCursor]])<=witnessTime+TIME_EPSILON){
          const index=prefix[prefixCursor++],leftResult=evalInternal(trajectory,formula.left,sampleTime(trajectory[index]),availableEnd);
          if(!leftResult.known)return unknownFrom(leftResult,time,requiredHorizon);
          leftHolds=leftHolds&&leftResult.satisfied;
          if(prefixMinimum===null||leftResult.robustness<prefixMinimum){prefixMinimum=leftResult.robustness;prefixMinimumTime=leftResult.criticalTimestamp;prefixMinimumSample=sampleTime(trajectory[index]);}
        }
        const value=Math.min(right.robustness,prefixMinimum),leftIsLimiting=prefixMinimum<=right.robustness;
        candidates.push({value,satisfied:right.satisfied&&leftHolds,witnessTime,criticalTimestamp:leftIsLimiting?prefixMinimumTime:right.criticalTimestamp,criticalSampleTimestamp:leftIsLimiting?prefixMinimumSample:witnessTime});
      }
      let selected=candidates[0];for(const candidate of candidates.slice(1))if(candidate.value>selected.value)selected=candidate;
      return known(selected.value,selected.satisfied,time,requiredHorizon,selected.criticalTimestamp,selected.criticalSampleTimestamp,selected.witnessTime);
    }
  }
  return unknown(`Unsupported STL operator: ${String(formula.op)}`,time,requiredHorizon);
}

export function evaluateFormula(trajectory,formula,evaluationTime){
  validateFormula(formula);if(!Number.isFinite(evaluationTime))throw new Error('STL evaluation timestamp must be finite seconds');
  const {last}=trajectoryInfo(trajectory),result=evalInternal(trajectory,formula,evaluationTime,last??-Infinity);
  return {...result,formula:structuredClone(formula)};
}
