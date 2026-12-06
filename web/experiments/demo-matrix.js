import {compare} from './runner.js';
import {writeFile} from 'node:fs/promises';
import {VERSION} from '../core/contracts.js';
const scenarios=[{name:'Exercise',scenario:'exercise',messageDelay:0},{name:'Respiratory impairment',scenario:'agent_impairment',messageDelay:0},{name:'Delayed assistance',scenario:'agent_impairment',messageDelay:8}];
const report={version:VERSION,duration:900,description:'Three controlled demonstrations; seven matched conditions each; no stochastic inference.',cases:scenarios.map(({name,...options})=>({name,...compare({...options,capacity:.3},900)}))};
console.table(report.cases.flatMap(c=>c.results.filter(r=>['independent','communicating','cooperative'].includes(r.name)).map(r=>({case:c.name,mode:r.name,meanIAE:r.metrics.meanIAE.toFixed(3),unmet:r.metrics.capability.unmetControlSeconds.toFixed(3),accepted:r.metrics.events['assistance-accepted'],breached:r.metrics.events.breached,clipping:r.metrics.clipping}))));
if(process.argv[2]){await writeFile(process.argv[2],JSON.stringify(report,null,2),{flag:'wx'});console.log(`Saved ${process.argv[2]}`);}
