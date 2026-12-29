import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,readdir,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const item=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(entry=>entry.isDirectory()&&entry.name.startsWith('runtime-'));if(item)runtime=path.join(root,'.vanta-runtime',item.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const options={skip:runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()?false:'Bundled Chromium required',timeout:35000};
const MODEL='fixture-local:8b',CLOUD='fixture-cloud:cloud',ID='77777777-7777-4777-8777-777777777777';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const blankMetrics={wallMs:null,firstOutputMs:null,firstAnswerMs:null,loadMs:null,promptEvalMs:null,evalMs:null,promptTokens:null,outputTokens:null,tokensPerSecond:null};
function report(){return {schema:1,id:ID,status:'running',model:MODEL,modelDigest:'fixture-digest',startedAt:'2026-01-01T12:00:00.000Z',endedAt:null,contextTokens:16384,repetitions:2,plannedTrials:12,currentTrial:{caseId:'inventory',phase:'warm',repetition:1},trials:[{id:'one',caseId:'extraction',caseName:'Structured extraction',phase:'cold',repetition:1,status:'failed',correct:false,error:'Fixture answer did not match',complete:false,doneReason:null,metrics:{...blankMetrics,wallMs:1234},resources:{samples:[{at:'2026-01-01T12:00:00.000Z'},{at:'2026-01-01T12:00:01.000Z'},{at:'2026-01-01T12:00:02.000Z'}],peakSystemRamUsedBytes:8*1073741824,peakGpuMemoryUsedMb:1024,peakGpuUtilizationPercent:37}}],summary:{completedTrials:1,passedTrials:0,failedTrials:1,phases:{cold:{total:1,passed:0,medians:{...blankMetrics}},warm:{total:0,passed:0,medians:{...blankMetrics}}}}};}

async function fixture(t,{initial=[],savedDefault='',models=[{name:MODEL,capabilities:['completion','tools']},{name:CLOUD,capabilities:['completion','tools']}]}={}){
 const state={runs:initial,writes:[],reads:0,inflight:0,maxInflight:0,listDelay:0,rejectStart:null};
 const errors=[],external=[];
 const server=http.createServer(async(req,res)=>{
  try{
   const json=(payload,code=200)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(payload));};
   if(req.url==='/api/performance-benchmarks'&&req.method==='GET'){
    state.reads++;state.inflight++;state.maxInflight=Math.max(state.maxInflight,state.inflight);
    if(state.listDelay)await wait(state.listDelay);
    state.inflight--;return json({runs:state.runs,tuning:state.tuning||null,active:state.runs.find(run=>['validating','running','stopping'].includes(run.status))?.id||null});
   }
   if(req.url?.startsWith('/api/performance-benchmarks')&&req.method==='POST'){
    let raw='';for await(const bytes of req)raw+=bytes;const body=JSON.parse(raw||'{}');state.writes.push({url:req.url,body});
    if(req.url.endsWith('/stop')){state.runs[0].status='cancelled';state.runs[0].currentTrial=null;return json({stopping:true,id:ID});}
    const saveMatch=req.url.match(/^\/api\/performance-benchmarks\/([a-f0-9-]{36})\/save-tuning$/i);
    if(saveMatch){
     if(state.rejectSave)return json({error:state.rejectSave},409);
     const target=state.runs.find(run=>run.id===saveMatch[1]);
     state.tuning={available:true,hardwareMatched:true,models:{...(state.tuning?.models||{}),[target.model]:{num_thread:8,modelDigest:target.modelDigest,benchmarkId:target.id}}};
     return json({saved:true,model:target.model,benchmarkId:target.id,tuning:state.tuning});
    }
    if(state.rejectStart)return json({error:state.rejectStart},409);
    const run={...report(),...body};state.runs=[run];return json({run},202);
   }
   if(req.url==='/api/status')return json({ollama:{online:true,models,loaded:[]},capabilities:{}});
   if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
   if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
   if(req.url==='/api/sessions')return json({sessions:[]});
   if(req.url==='/api/teams')return json({tasks:[]});
   if(req.url==='/api/workflow-evaluations')return json({runs:[]});
   if(req.url?.startsWith('/api/'))return json({ok:true});
   const name=req.url==='/'?'index.html':req.url.slice(1);
   if(!/^[\w.-]+$/.test(name)){res.writeHead(404);return res.end();}
   const content=await readFile(path.join(root,'public',name)).catch(()=>null);
   if(!content){res.writeHead(404);return res.end();}
   res.setHeader('content-type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.svg')?'image/svg+xml':'text/html');res.end(content);
  }catch(error){res.writeHead(500);res.end(error.message);}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
 const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1080}});page.setDefaultTimeout(6000);
 page.on('pageerror',error=>errors.push(error.message));
 const origin='http://127.0.0.1:'+server.address().port;
 await page.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){external.push(route.request().url());return route.abort();}return route.continue();});
 await page.addInitScript(({model,defaultModel})=>localStorage.setItem('vanta.settings.v1',JSON.stringify({model,defaultModel,num_ctx:8192,think:true,automaticPerformanceVersion:1,automaticPerformance:false})),{model:MODEL,defaultModel:savedDefault});
 await page.goto(origin);
 await page.waitForFunction(model=>document.querySelector('#composer-model')?.value===model,MODEL);
 const saved=await page.evaluate(()=>localStorage.getItem('vanta.settings.v1'));
 async function enter(){await page.locator('#teams-nav').click();await page.locator('#performance-benchmark-start').scrollIntoViewIfNeeded();await page.waitForFunction(()=>document.querySelector('#performance-benchmark-status').textContent!=='No benchmark loaded.');}
 async function refresh(){const response=page.waitForResponse(item=>item.url().endsWith('/api/performance-benchmarks')&&item.request().method()==='GET');await page.locator('#performance-benchmark-refresh').click();await response;await page.waitForFunction(()=>!document.querySelector('#performance-benchmark-refresh').disabled);}
 return {state,page,errors,external,saved,enter,refresh};
}

test('real benchmark panel sends explicit local choices, exposes failed and missing evidence, and cancels without changing settings',options,async t=>{
 const f=await fixture(t),{page,state}=f;
 assert.equal(state.reads,0);assert.deepEqual(state.writes,[]);
 await f.enter();assert.equal(await page.locator('#performance-benchmark-context').inputValue(),'16384');assert.equal(await page.locator('#performance-benchmark-repetitions').inputValue(),'2');
 await page.locator('#performance-benchmark-context').selectOption('8192');await page.locator('#performance-benchmark-repetitions').selectOption('1');
 await page.locator('#performance-benchmark-start').click();await page.waitForFunction(()=>document.querySelector('#performance-benchmark-status').textContent.includes('1/12 completed'));
 assert.deepEqual(state.writes,[{url:'/api/performance-benchmarks',body:{model:MODEL,contextTokens:8192,repetitions:1}}]);
 assert.match(await page.locator('#performance-benchmark-status').textContent(),/0 passed · 1 failed.*Current: inventory · warm/);
 const report=page.locator(`details[data-benchmark-key="${ID}"]`),trial=page.locator(`details[data-benchmark-key="${ID}:trial:one"]`);
 assert.equal(await report.evaluate(element=>element.open),true);
 assert.match(await trial.locator('summary').textContent(),/Failed · incorrect · Fixture answer did not match/);
 await trial.locator('summary').click();
 const row=label=>trial.locator('.team-detail-line').filter({has:page.locator('strong',{hasText:label})}).locator('span');
 assert.equal(await row('Time to first answer').textContent(),'n/a');assert.equal(await row('Generated tokens / second').textContent(),'n/a');
 assert.equal(await row('Wall time').textContent(),'1.23 s');assert.equal(await row('Observed system RAM used').textContent(),'8 GiB');assert.equal(await row('Observed GPU memory used').textContent(),'1,024 MiB');
 assert.equal(await row('Resource samples').textContent(),'3');
 assert.match(await report.textContent(),/sampled whole-system observations, not exact process peaks/);
 state.runs[0].trials[0].metrics.wallMs=2345;await f.refresh();assert.equal(await trial.evaluate(element=>element.open),true);assert.equal(await row('Wall time').textContent(),'2.35 s');
 const downloadEvent=page.waitForEvent('download');await report.getByRole('button',{name:'Download report JSON'}).click();const download=await downloadEvent;
 const stream=await download.createReadStream(),chunks=[];for await(const chunk of stream)chunks.push(chunk);const savedReport=JSON.parse(Buffer.concat(chunks).toString());
 assert.equal(savedReport.id,ID);assert.equal(savedReport.trials[0].metrics.firstAnswerMs,null);assert.match(download.suggestedFilename(),/^vanta-benchmark-[a-f0-9-]+\.json$/);
 await page.locator('#performance-benchmark-stop').click();await page.waitForFunction(()=>document.querySelector('#performance-benchmark-status').textContent.startsWith('Cancelled'));
 assert.equal(state.writes.at(-1).url,`/api/performance-benchmarks/${ID}/stop`);assert.equal(await page.locator('#performance-benchmark-stop').isHidden(),true);
 assert.equal(await page.evaluate(()=>localStorage.getItem('vanta.settings.v1')),f.saved);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('benchmark polling is visibility-aware, refreshes on return, and never overlaps slow reads',options,async t=>{
 const f=await fixture(t,{initial:[report()]}),{page,state}=f;
 await f.enter();state.listDelay=2300;
 await page.waitForResponse(item=>item.url().endsWith('/api/performance-benchmarks')&&item.request().method()==='GET',{timeout:7000});
 assert.equal(state.maxInflight,1);
 await page.locator('#teams-nav').click();
 const hiddenReads=state.reads;await wait(2400);assert.equal(state.reads,hiddenReads);
 state.listDelay=0;state.runs[0].status='completed';state.runs[0].currentTrial=null;
 await page.locator('#teams-nav').click();await page.waitForFunction(()=>document.querySelector('#performance-benchmark-status').textContent.startsWith('Completed'));
 assert.equal(state.reads,hiddenReads+1);assert.equal(state.maxInflight,1);assert.deepEqual(state.writes,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('cloud selection is blocked and a rejected start remains an honest visible error',options,async t=>{
 const f=await fixture(t),{page,state}=f;await f.enter();
 await page.evaluate(model=>{const select=document.querySelector('#composer-model');select.value=model;select.dispatchEvent(new Event('change',{bubbles:true}));},CLOUD);
 assert.equal(await page.locator('#performance-benchmark-start').isDisabled(),true);assert.match(await page.locator('#performance-benchmark-model').textContent(),/cloud models cannot/);assert.deepEqual(state.writes,[]);
 await page.evaluate(model=>{const select=document.querySelector('#composer-model');select.value=model;select.dispatchEvent(new Event('change',{bubbles:true}));},MODEL);
 state.rejectStart='Local inference is busy. Wait for it to finish.';
 await page.locator('#performance-benchmark-start').click();await page.locator('#performance-benchmark-error').waitFor();
 assert.equal(await page.locator('#performance-benchmark-error').textContent(),state.rejectStart);assert.equal(await page.locator('#performance-benchmark-start').isDisabled(),false);assert.equal(await page.locator('#performance-benchmark-results details').count(),0);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('chat, teams and benchmarks agree on cloud metadata and wait if the shared browser classifier is unavailable',options,async t=>{
 const local='cloudberry:7b',names=[{name:MODEL},{name:local},{name:'cloud-lab/local:latest'},{name:'model-cloud'},{name:'model:cloud'},
  {name:'nested-host',details:{remote_host:'https://example.invalid'}},{name:'nested-model',details:{remote_model:'remote'}},{name:'provider-alias',provider:'ollama-cloud'}];
 const f=await fixture(t,{models:names.map(item=>({...item,capabilities:['completion','tools']}))}),{page,state}=f;await f.enter();
 async function select(model){await page.evaluate(model=>{const select=document.querySelector('#composer-model');select.value=model;select.dispatchEvent(new Event('change',{bubbles:true}));},model);}
 for(const item of names){await select(item.name);const cloud=!['cloudberry:7b','cloud-lab/local:latest',MODEL].includes(item.name);
  assert.equal(await page.evaluate(name=>window.VantaModels.isCloud(name),item.name),cloud,item.name);
  assert.equal(await page.locator('#performance-benchmark-start').isDisabled(),cloud,item.name);assert.equal(await page.locator('#team-submit').isDisabled(),cloud,item.name);
  assert.equal(await page.locator('#cloud-route').inputValue(),'local');
 }
 await page.evaluate(()=>{window.VantaModels.isCloud=()=>false;});await select('model:cloud');
 assert.equal(await page.locator('#performance-benchmark-start').isDisabled(),false);assert.equal(await page.locator('#team-submit').isDisabled(),false);
 await page.evaluate(()=>{delete window.VantaModels.isCloud;});await select(local);
 assert.equal(await page.locator('#performance-benchmark-start').isDisabled(),true);assert.equal(await page.locator('#team-submit').isDisabled(),true);
 assert.match(await page.locator('#performance-benchmark-model').textContent(),/loading/);
 assert.deepEqual(state.writes,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('saved cloud defaults use the same classifier during initial settings load',options,async t=>{
 const f=await fixture(t,{savedDefault:'model-cloud'});assert.equal(await f.page.locator('#default-model').inputValue(),'');assert.equal(await f.page.locator('#cloud-route').inputValue(),'local');assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('winning benchmark runs offer explicit Save to model tuning while failed runs do not',options,async t=>{
 const WIN_FAST='88888888-8888-4888-8888-888888888888',WIN_SLOW='99999999-9999-4999-8999-999999999999';
 const winning=(id,tps,wallMs)=>({schema:1,id,settings:{options:{num_thread:8}},status:'completed',model:MODEL,modelDigest:'fixture-digest',startedAt:'2026-01-01T12:00:00.000Z',endedAt:'2026-01-01T12:01:00.000Z',contextTokens:16384,repetitions:1,plannedTrials:6,currentTrial:null,trials:[],summary:{completedTrials:6,passedTrials:6,failedTrials:0,phases:{cold:{total:3,passed:3,medians:{...blankMetrics,wallMs:wallMs+100,tokensPerSecond:tps-2}},warm:{total:3,passed:3,medians:{...blankMetrics,wallMs,tokensPerSecond:tps}}}}});
 const failing={...report(),status:'completed'};
 const f=await fixture(t,{initial:[winning(WIN_FAST,48.5,600),winning(WIN_SLOW,32.0,900),failing]}),{page,state}=f;
 await f.enter();
 assert.equal(await page.locator(`details[data-benchmark-key="${ID}"] button[data-save-tuning-id]`).count(),0,'Failed run must not expose Save to model tuning');
 const fastReport=page.locator(`details[data-benchmark-key="${WIN_FAST}"]`);
 assert.match(await fastReport.locator('summary').first().textContent(),/Fastest passing run/);
 await fastReport.locator('summary').first().click();
 const saveButton=fastReport.locator(`button[data-save-tuning-id="${WIN_FAST}"]`);
 assert.equal(await saveButton.textContent(),'Save to model tuning');
 await saveButton.click();
 await page.waitForFunction(id=>document.querySelector(`button[data-save-tuning-id="${id}"]`)?.textContent==='Saved to model tuning',WIN_FAST);
 assert.deepEqual(state.writes,[{url:`/api/performance-benchmarks/${WIN_FAST}/save-tuning`,body:{}}]);
 assert.match(await fastReport.locator('summary').first().textContent(),/Saved tuning/);
 assert.match(await page.locator('#performance-benchmark-status').textContent(),/Saved .* to data\/model-tuning\.json/);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});
