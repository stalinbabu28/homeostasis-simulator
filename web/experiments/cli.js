import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {compare} from './runner.js';
const [scenario='conflict',durationText='900',output]=process.argv.slice(2);
const duration=Number(durationText);
if(!Number.isInteger(duration)||duration<1||duration>86400)throw new Error('Duration must be an integer between 1 and 86400 seconds');
const result=compare({scenario},duration);
console.table(result.results.map(r=>({condition:r.name,meanIAE:r.metrics.meanIAE.toFixed(3),effort:r.metrics.effort.toFixed(3),sent:r.metrics.events.sent,clipping:r.metrics.clipping})));
if(output){await writeFile(resolve(output),JSON.stringify(result,null,2),{flag:'wx'});console.log(`Saved ${resolve(output)} (existing files are never overwritten)`);}
