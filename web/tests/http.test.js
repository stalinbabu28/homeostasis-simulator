import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

test('local HTTP contract serves the dashboard, every module and methods; rejects missing and escaped paths',async t=>{
  const root=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,HOMEOSIM_PORT:'0'},stdio:['ignore','pipe','pipe']});
  t.after(()=>child.kill());
  const base=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('Server readiness timed out')),5000);
    let output='';
    child.stdout.on('data',chunk=>{output+=chunk;const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timeout);resolve(match[0]);}});
    child.on('error',error=>{clearTimeout(timeout);reject(error);});
    child.on('exit',code=>{clearTimeout(timeout);reject(new Error(`Server exited: ${code}`));});
  });
  const index=await fetch(base+'/');assert.equal(index.status,200);assert.match(await index.text(),/<title>Homeostasis Simulator<\/title>/);
  const entries=await readdir(root,{recursive:true});
  const modules=entries.filter(p=>p.endsWith('.js')&&!p.startsWith('tests')&&p!=='server.js'&&p!=='experiments/cli.js'&&p!=='experiments\\cli.js');
  for(const path of modules){
    const response=await fetch(base+'/'+path.replaceAll('\\','/'));
    assert.equal(response.status,200,path);assert.match(response.headers.get('content-type'),/javascript/,path);
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.ok((await response.text()).length>0);
  }
  // Milestone V: v3 stylesheet, demo runs, manifest and study_01 copies are served statically.
  // Milestone UI: the stylesheets were merged into styles.css (checked below); v3.css no longer exists.
  assert.equal((await fetch(base+'/v3/ui/v3.css')).status,404);
  const demoIndex=await fetch(base+'/v3/demo/index.json');assert.equal(demoIndex.status,200);assert.match(demoIndex.headers.get('content-type'),/application\/json/);
  const manifest=await demoIndex.json();assert.equal(manifest.runs.length,5);
  for(const run of manifest.runs){const r=await fetch(base+'/v3/demo/'+run.file);assert.equal(r.status,200,run.file);assert.match(r.headers.get('content-type'),/application\/json/);const d=await r.json();assert.equal(d.config.controller,run.rung);}
  const summary=await fetch(base+'/v3/demo/study_01/summary.md');assert.equal(summary.status,200);assert.match(await summary.text(),/M7 final study/);
  for(const f of manifest.study.files.filter(f=>f.endsWith('.svg'))){const r=await fetch(base+'/v3/demo/study_01/'+f);assert.equal(r.status,200,f);assert.match(await r.text(),/<svg/);}
  // results/ itself stays outside the served root.
  assert.equal((await fetch(base+'/results/v3/study_01/summary.md')).status,404);
  assert.equal((await fetch(base+'/%2e%2e%5cresults%5cv3%5cstudy_01%5csummary.md')).status,403);
  const css=await fetch(base+'/styles.css');assert.equal(css.status,200);assert.match(css.headers.get('content-type'),/text\/css/);
  const methods=await fetch(base+'/methods.md');assert.equal(methods.status,200);assert.match(await methods.text(),/interface contract/);
  assert.equal((await fetch(base+'/missing-resource')).status,404);
  assert.equal((await fetch(base+'/%2e%2e%5cAGENTS.md')).status,403);
  // There is deliberately no backend simulation API: simulation runs locally.
  assert.equal((await fetch(base+'/api/simulate')).status,404);
});
