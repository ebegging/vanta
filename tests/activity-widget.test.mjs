import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {readFile,readdir,stat,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import http from 'node:http';
import {explainRun} from '../tools/run-outcome.mjs';
import {retentionMemoryAudit} from '../tools/resource-feasibility.mjs';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(root,'public/activity.js'),'utf8'),context={window:{},Date,Intl,Map,Set,WeakMap,setInterval,clearInterval};
vm.runInNewContext(source,context);const derive=context.window.VantaActivity.derive;
const plain=value=>JSON.parse(JSON.stringify(value));

test('historical actions remain recorded outcomes without fabricated phase or time',()=>{
 const result=derive({actions:[{tool:'site_read',success:true,file:'src/main.js'}]});
 assert.equal(result.phase,'recorded');assert.equal(result.recordedOnly,true);assert.equal(result.startedAt,null);assert.equal(result.timeline[0].at,null);assert.equal(result.counts.completed,1);assert.equal(result.counts.files,0);
});

test('local project inspection and source search have software-oriented activity labels',()=>{
 const result=derive({actions:[{tool:'site_inspect',success:true},{tool:'site_search',success:true},{tool:'site_command_logs',success:true}]});
 assert.deepEqual(plain(result.timeline.map(item=>item.label)),['Inspecting project','Searching project source','Reading command logs']);
 assert.equal(result.counts.files,0);
});

test('recorded timing totals deduplicate operations, exclude enclosing roles and keep missing evidence unknown',()=>{
 const at=ms=>new Date(1700000000000+ms).toISOString();
 const result=derive({active:false,events:[
  {id:'role',type:'role',status:'completed',durationMs:90000},
  {id:'phase',type:'phase',status:'completed',durationMs:90000},
  {id:'model',type:'model',status:'started',durationMs:5000},
  {id:'model',type:'model',status:'completed',durationMs:3000,at:at(0),endedAt:at(4000)},
  {id:'tool',type:'tool',status:'failed',at:at(1000),endedAt:at(3000)},
  {id:'zero',type:'tool',status:'needs_context',durationMs:0},
  {id:'no-duration',type:'tool',status:'completed'},
  {id:'bad-dates',type:'model',status:'completed',at:at(3000),endedAt:at(2000)},
  {id:'waiting',type:'model',status:'waiting',durationMs:10000},
  {id:'paused',type:'model',status:'paused',durationMs:20000},
  {id:'working',type:'tool',status:'started',at:at(1000),endedAt:at(4000)},
 ]});
 assert.deepEqual(plain(result.timings.model),{durationMs:3000,count:1});assert.deepEqual(plain(result.timings.tools),{durationMs:2000,count:2});assert.equal(result.timings.unmeasured,2);assert.equal(result.timings.pending,3);assert.deepEqual(plain(result.timings.longest.map(item=>item.id)),['model','tool','zero']);assert.equal(result.counts.failed,1);
 const legacy=derive({actions:[{tool:'site_task',success:false,durationMs:NaN},{tool:'site_read',success:true,durationMs:100}]});assert.equal(legacy.timings.tools.durationMs,100);assert.equal(legacy.timings.unmeasured,1);
});

test('cooldown and capture failures retain terminal failure counts without being mislabeled as context requests',()=>{
 const result=derive({events:[{id:'cooldown',type:'tool',status:'needs_context',actionIndex:0,error:'\u001b[31mOriginal cooldown error\u001b[0m'},{id:'capture',type:'tool',status:'needs_snapshot',actionIndex:1,error:'page.screenshot timed out'}],actions:[{tool:'research_scrape',status:'rate_limited',success:false,recoverable:true},{tool:'browser_automate',status:'needs_snapshot',success:false,recoverable:true,screenshotCaptured:false}]});
 assert.deepEqual(plain(result.timeline.map(item=>item.status)),['rate_limited','needs_snapshot']);assert.equal(result.counts.failed,2);assert.equal(result.counts.needsContext,0);assert.equal(result.counts.completed,0);assert.equal(result.timeline[0].error,'Original cooldown error');
});
test('authoritative operations count a stopped tool correctly even when its old action reports an abort failure',()=>{
 const result=derive({active:false,phase:'stopped',events:[{id:'operation-1',type:'tool',status:'stopped',tool:'python_run',label:'Running Python'}],actions:[{tool:'python_run',success:false,error:'Aborted.'}]});
 assert.equal(result.timeline.length,1);assert.equal(result.timeline[0].status,'stopped');assert.equal(result.counts.failed,0);assert.equal(result.counts.tools,1);assert.equal(result.phase,'stopped');
});
test('a stopped tool retains cancellation diagnostics without counting them as a failed execution',()=>{
 const result=derive({active:false,phase:'stopped',events:[{id:'stop-result',type:'tool',status:'stopped',tool:'python_run',label:'Running Python',error:'Generation cancelled.'},{id:'real-failure',type:'tool',status:'failed',tool:'site_task',label:'Running tests',error:'The assertion failed before Stop.'}]});
 assert.equal(result.counts.failed,1);assert.equal(result.counts.tools,2);assert.equal(result.counts.completed,0);assert.equal(result.timeline[0].status,'stopped');assert.equal(result.timeline[0].error,'Generation cancelled.');assert.equal(result.timeline[1].status,'failed');
});
test('saved outputs count actual changed files and artifacts but do not invent writes from reads or folders',()=>{
 const result=derive({actions:[{tool:'site_create',success:true,kind:'write',project:'my-app',savedTo:'projects/my-app'},{tool:'local_file_read',success:true,path:'E:/Original/main.js',savedTo:'E:/Original/main.js'},{tool:'local_file_patch',success:true,kind:'write',original:true,savedTo:'E:/Original/main.js'},{tool:'local_file_write',success:true,kind:'write',original:true,savedTo:'E:/Original/main.js'},{tool:'site_write',success:false,file:'invalid.js',savedTo:'projects/my-app/invalid.js'},{tool:'site_task',success:true,artifacts:[{savedTo:'projects/my-app/dist/App.exe'}]},{tool:'file_write',success:true,noOp:true,savedTo:'E:/Unchanged.txt'}]});
 assert.equal(result.counts.files,2);assert.equal(result.outputs.length,3);assert.equal(result.outputs.filter(item=>item.original).length,1);assert.ok(!result.outputs.some(item=>/invalid|Unchanged/.test(item.path)));
});
test('recoverable requests for context remain separate from actual failed commands',()=>{
 const result=derive({actions:[{tool:'local_file_patch',success:false,recoverable:true,status:'needs_context',file:'main.js',message:'Inspect exact text.'},{tool:'site_task',success:false,error:'The test assertion failed.'}]});
 assert.equal(result.counts.needsContext,1);assert.equal(result.counts.failed,1);assert.equal(result.counts.completed,0);assert.equal(result.timeline[0].status,'needs_context');assert.equal(result.timeline[1].status,'failed');
});
test('handoffs and argument corrections retain their actual status; saved check reads are not new executions',()=>{
 const result=derive({actions:[{tool:'file_write',success:false,status:'needs_handoff',recoverable:true},{tool:'file_write',success:false,status:'needs_correction',recoverable:true},{tool:'site_task',script:'test',success:true,executed:false,evidenceReuse:{receiptId:'saved'},message:'No command was rerun.'}]});
 assert.deepEqual(plain(result.timeline.map(item=>item.status)),['needs_handoff','needs_correction','recorded']);
 assert.equal(result.timeline[2].label,'Reading saved check · test');assert.equal(result.timeline[2].summary,'No command was rerun.');assert.equal(result.counts.completed,0);
});
test('tool/model events are updated by stable operation identity rather than counted as repeated actions',()=>{
 const result=derive({active:true,phase:'model',waiting:{status:'waiting'},events:[{id:'tool-1',type:'tool',status:'started',label:'Writing source'},{id:'tool-1',type:'tool',status:'completed',label:'Writing source'},{id:'model-2',type:'model',status:'started',label:'Requesting model response'}]});
 assert.equal(result.timeline.length,2);assert.equal(result.counts.tools,1);assert.equal(result.counts.completed,1);assert.equal(result.phase,'model','The current phase overrides stale waiting metadata.');
});
test('display metadata redacts common credential shapes and never inspects reasoning or source code fields',()=>{
 const result=derive({model:'qwen3:14b',thinking:'Do not render this reasoning.',code:'Do not render this source.',events:[{id:'error',type:'tool',status:'failed',label:'Call failed',error:'Bearer private-secret-token api_key=private123 sk-abcdefgh123456'}]});
 const serialized=JSON.stringify(result);assert.doesNotMatch(serialized,/private-secret-token|private123|sk-abcdefgh123456|Do not render/);assert.match(serialized,/redacted/);
});

let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const browserAvailable=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());

test('early feasibility finding stays visible during generation and when the timeline is collapsed',{skip:browserAvailable?false:'Bundled Chromium required',timeout:20000},async t=>{
 const require=createRequire(path.join(runtime,'package.json')),{chromium}=require('playwright');const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:1100}});await page.setContent('<main id="host"></main>');await page.addScriptTag({content:source});await page.addStyleTag({content:await readFile(path.join(root,'public/activity.css'),'utf8')});
 const feasibility=retentionMemoryAudit('Throughput: sustain 250 events per second.\nMemory limit: 64 MiB RAM.\nStore the full raw JSON payload (average 1.5 KB each) of every event from the last 3 days in an in-memory dictionary.');
 const input={active:true,phase:'model',feasibility};await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),input);
 await page.locator('details.vanta-activity > summary').click();assert.equal(await page.locator('.activity-feasibility').isVisible(),true);assert.match(await page.locator('.activity-feasibility').innerText(),/97\.2 GB/);assert.match(await page.locator('.activity-feasibility').innerText(),/does not cancel/);assert.equal(await page.locator('.activity-outcome').isVisible(),false);
 await page.locator('.activity-feasibility summary').click();await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),input);assert.equal(await page.locator('.activity-feasibility details').evaluate(n=>n.open),true);assert.match(await page.locator('.activity-feasibility').innerText(),/requires measurement/);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),{...value,active:false,phase:'completed'}),input);assert.equal(await page.locator('.activity-feasibility').isVisible(),true);
 await page.evaluate(()=>window.VantaActivity.update(document.querySelector('#host'),{active:true,phase:'model'}));assert.equal(await page.locator('.activity-feasibility').isVisible(),false,'An unrelated task must not inherit the old finding');
});
test('termination explanation stays visible outside collapsed activity and renders evidence as text',{skip:browserAvailable?false:'Bundled Chromium required',timeout:20000},async t=>{
 const require=createRequire(path.join(runtime,'package.json')),{chromium}=require('playwright');const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:1100}});await page.setContent('<main id="host"></main>');await page.addScriptTag({content:source});await page.addStyleTag({content:await readFile(path.join(root,'public/activity.css'),'utf8')});
 const outcome=explainRun({status:'cancelled',error:'<img src=x onerror=window.injected=true>',steps:[{id:'orchestrator',status:'completed'},{id:'coder',status:'pending'}]},{historical:true}),input={active:false,phase:'stopped',outcome};
 await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),input);
 assert.equal(await page.locator('.activity-outcome').isVisible(),true);assert.equal(await page.locator('details.vanta-activity').evaluate(n=>n.open),false);assert.match(await page.locator('.activity-outcome').innerText(),/initiating cause was not recorded/);assert.match(await page.locator('.activity-outcome').innerText(),/Coding: pending/);assert.match(await page.locator('.activity-outcome').innerText(),/Missing historical causes cannot be reconstructed/);assert.equal(await page.locator('#host img').count(),0);assert.equal(await page.evaluate(()=>window.injected),undefined);
 await page.locator('.activity-outcome summary').click();await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),input);assert.equal(await page.locator('.activity-outcome details').evaluate(n=>n.open),false);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),{...value,active:true,control:{state:'paused'}}),input);assert.equal(await page.locator('.activity-outcome').isVisible(),false,'Pause is not an ended run');
});
test('generation panel distinguishes output, waiting, stale transport, pause and completed receipts',{skip:browserAvailable?false:'Bundled Chromium required',timeout:20000},async t=>{
 const require=createRequire(path.join(runtime,'package.json')),{chromium}=require('playwright');const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:1000}});await page.setContent('<main id="host"></main>');await page.addScriptTag({content:source});await page.addStyleTag({content:await readFile(path.join(root,'public/activity.css'),'utf8')});
 const now=Date.now(),g={status:'receiving',startedAt:new Date(now-200000).toISOString(),observedAt:new Date(now).toISOString(),lastOutputAt:new Date(now).toISOString(),answerCharacters:12,reasoningCharacters:345,outputChunks:9,elapsedMs:200000,idleMs:0,longGeneration:true,quietAfterMs:30000};
 const update=async(value,extra={})=>{await page.evaluate(({generation,extra})=>window.VantaActivity.update(document.querySelector('#host'),{active:true,phase:'model',startedAt:generation.startedAt,generation,...extra}),{generation:value,extra});return page.locator('.activity-generation').innerText();};
 assert.match(await update(g),/Receiving model output/);assert.match(await page.locator('.activity-generation').innerText(),/12 answer characters · 345 reasoning characters · 9 output chunks/);assert.match(await page.locator('.activity-generation').innerText(),/Job ETA: unknown/);assert.match(await page.locator('.activity-generation').innerText(),/does not prove useful task progress/);
 assert.match(await update({...g,startedAt:new Date(now).toISOString(),lastOutputAt:null,answerCharacters:0,reasoningCharacters:0,outputChunks:0,longGeneration:false}),/Waiting for first model output/);
 assert.match(await update({...g,lastOutputAt:new Date(now-40000).toISOString(),idleMs:40000}),/No new model output/);
 assert.match(await update({...g,observedAt:new Date(now-20000).toISOString()}),/Live status is stale/);
 assert.match(await update(g,{control:{state:'pause_requested'}}),/Pausing generation or finishing the current tool/);
 assert.match(await update({...g,status:'paused'},{control:{state:'paused'}}),/Workflow paused/);assert.equal(await page.locator('.activity-badge').innerText(),'Paused');
 const pausedTime=await page.locator('.activity-generation-last').innerText();await page.waitForTimeout(1100);assert.equal(await page.locator('.activity-generation-last').innerText(),pausedTime);assert.match(pausedTime,/Request active time.*Output paused/);
 assert.match(await update({...g,status:'completed',endedAt:new Date(now).toISOString()},{active:false,phase:'completed'}),/Model response received/);assert.doesNotMatch(await page.locator('.activity-generation').innerText(),/Job ETA|Last output.*ago/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});
test('inactive interrupted history keeps the last started event unknown without a working spinner or ticking duration',{skip:browserAvailable?false:'Bundled Chromium required',timeout:10000},async t=>{
 const require=createRequire(path.join(runtime,'package.json')),{chromium}=require('playwright');const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());const page=await browser.newPage();await page.setContent('<main id="host"></main>');await page.addStyleTag({path:path.join(root,'public/activity.css')});await page.addScriptTag({path:path.join(root,'public/activity.js')});
 const result=await page.evaluate(()=>{const input={id:'interrupted-history',active:false,phase:'failed',startedAt:'2026-11-08T12:00:00Z',endedAt:'2026-11-08T12:01:00Z',events:[{id:'unfinished',at:'2026-11-08T12:00:15Z',type:'tool',status:'started',tool:'python_run',label:'Running project tests'}]},host=document.querySelector('#host');window.VantaActivity.update(host,input);host.querySelector('details').open=true;const row=host.querySelector('.activity-event');return {title:host.querySelector('.activity-current-copy>strong').textContent,badge:host.querySelector('.activity-badge').textContent,state:row.querySelector('.activity-event-state').textContent,details:row.querySelector('pre').textContent,duration:row.querySelector('.activity-event-duration').textContent,style:getComputedStyle(row.querySelector('.activity-event-dot')).animationName,displayStatus:row.dataset.status,recordedStatus:row.dataset.recordedStatus,actualStatus:input.events[0].status,counts:window.VantaActivity.derive(input).counts};});
 assert.equal(result.title,'Needs attention');assert.equal(result.badge,'Needs attention');assert.equal(result.state,'No terminal result recorded');assert.match(result.details,/Last recorded state: Working/);assert.equal(result.duration,'Duration not recorded');assert.equal(result.style,'none');assert.equal(result.displayStatus,'unresolved');assert.equal(result.recordedStatus,'started');assert.equal(result.actualStatus,'started');assert.equal(result.counts.completed,0);assert.equal(result.counts.failed,0);await page.waitForTimeout(1100);assert.equal(await page.locator('.activity-event-duration').textContent(),result.duration);assert.equal(await page.locator('.activity-elapsed').textContent(),'1m 0s');
});
test('timeline search and attention filters preserve live receipts and copy a counts-only status summary',{skip:browserAvailable?false:'Bundled Chromium required',timeout:20000},async t=>{
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.setContent('<main id="host"></main>');await page.addStyleTag({path:path.join(root,'public/activity.css')});await page.addScriptTag({content:source});
 const events=[...Array.from({length:7},(_,index)=>({id:'read-'+index,type:'tool',status:'completed',tool:'site_read',label:'Reading source',path:index?'src/module-'+index+'.js':'src/old-source.js',role:'researcher'})),
  {id:'failed',type:'tool',status:'failed',tool:'site_task',label:'Running checks',path:'private-project-path',error:'Private diagnostic fixture',role:'tester'},
  {id:'context',type:'tool',status:'needs_context',tool:'site_patch',label:'Inspect current source',summary:'Current source has changed',role:'coder'},
  {id:'wait',type:'model',status:'waiting',label:'Waiting for model',role:'coder'},
  {id:'unfinished',type:'tool',status:'started',label:'Running command',role:'coder'},
  {id:'stop',type:'tool',status:'stopped',label:'Stopped command',error:'Cancelled by user'}];
 const data={id:'filters',active:true,phase:'waiting',events,thinking:'Private reasoning fixture',prompt:'Private prompt fixture'};
 const update=value=>page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),value);await update(data);
 const counts=await page.locator('.activity-metrics').innerText(),search=page.getByRole('searchbox',{name:'Search timeline'}),filter=page.getByRole('combobox',{name:'Timeline filter'});
 await search.fill('OLD-SOURCE');assert.equal(await page.locator('.activity-event').count(),1);assert.match(await page.locator('.activity-event-path').innerText(),/old-source/);assert.equal(await page.locator('.activity-show-all').isVisible(),false);
 await search.fill('');await filter.selectOption('attention');assert.equal(await page.locator('.activity-event').count(),3);assert.equal(await page.locator('.activity-event[data-status=stopped]').count(),0);
 await page.locator('.activity-event[data-status=failed] summary').click();await search.fill('Running checks');assert.equal(await page.locator('.activity-event').count(),1);await search.fill('');assert.equal(await page.locator('.activity-event[data-status=failed] details').evaluate(node=>node.open),true);
 await update({...data,events:[...events,{id:'new-failure',type:'tool',status:'failed',label:'New failure',error:'<img src=x onerror=window.injected=true>'}]});assert.equal(await filter.inputValue(),'attention');assert.equal(await page.locator('.activity-event').count(),4);assert.equal(await page.locator('#host img').count(),0);assert.equal(await page.evaluate(()=>window.injected),undefined);
 await update({...data,active:false,phase:'failed'});assert.equal(await page.locator('.activity-event').count(),4,'An unfinished operation in ended history also needs attention');assert.equal(await page.locator('.activity-event[data-status=unresolved]').count(),2,'Both the waiting model and the unfinished tool lack terminal receipts');assert.equal(await page.locator('.activity-metrics').innerText(),counts);
 await search.fill('no-match');assert.equal(await page.locator('.activity-event').count(),0);assert.match(await page.locator('.activity-empty').innerText(),/does not establish task completion/);await search.fill('');
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.copiedStatus=value;}}}));
 await page.getByRole('button',{name:'Copy status summary'}).click();await page.waitForFunction(()=>document.querySelector('.activity-copy-status').textContent.startsWith('Copied'));
 const copied=await page.evaluate(()=>window.copiedStatus);assert.match(copied,/State: Needs attention/);assert.match(copied,/Tool actions: 11; completed: 7; recorded failures: 1; context requests: 1/);assert.match(copied,/Timeline entries needing attention: 4/);assert.match(copied,/not proof of task completion/);assert.doesNotMatch(copied,/private|old-source|Current source|qwen|<img/i);
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('Unavailable');}}}));await page.getByRole('button',{name:'Copy status summary'}).click();await page.waitForFunction(()=>document.querySelector('.activity-copy-status').textContent.startsWith('Clipboard unavailable'));assert.equal(await page.getByRole('button',{name:'Copy status summary'}).isDisabled(),false);
 await filter.selectOption('all');await page.locator('.activity-show-all').click();assert.equal(await page.locator('.activity-event').count(),12);await search.fill('Researcher');assert.equal(await page.locator('.activity-event').count(),7);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 const destination=process.env.VANTA_ACTIVITY_SCREENSHOT_DIR||path.join(tmpdir(),'vanta-activity-widget-review');await mkdir(destination,{recursive:true});await page.screenshot({path:path.join(destination,'activity-filters-mobile.png'),fullPage:true});assert.deepEqual(errors,[]);
});

test('recorded timings retain their disclosure during live updates and never turn missing durations into zero', {skip:browserAvailable?false:'Bundled Chromium required',timeout:20000},async t=>{
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:1100}});await page.setContent('<main id="host"></main>');await page.addScriptTag({content:source});await page.addStyleTag({path:path.join(root,'public/activity.css')});
 const input={active:true,phase:'model',events:[{id:'model',type:'model',status:'waiting',label:'Waiting for output'}]},update=data=>page.evaluate(data=>window.VantaActivity.update(document.querySelector('#host'),data),data);
 await update(input);await page.locator('.activity-timings>summary').click();assert.equal(await page.getByText('Not measured',{exact:true}).count(),2);assert.match(await page.locator('.activity-timing-body').innerText(),/1 operation\(s\) lack a terminal result/);
 const finished={...input,events:[{id:'model',type:'model',status:'completed',durationMs:12000,label:'Model response',role:'coder'},{id:'tool',type:'tool',status:'failed',durationMs:4000,label:'<img src=x onerror=window.injected=true>',role:'tester'},{id:'read',type:'tool',status:'completed',label:'Read without timing'}]};
 await update(finished);assert.equal(await page.locator('.activity-timings').evaluate(node=>node.open),true);assert.match(await page.locator('.activity-timing-totals').innerText(),/12s.*Model requests/s);assert.match(await page.locator('.activity-timing-totals').innerText(),/4s.*Tool calls/s);assert.match(await page.locator('.activity-timing-body').innerText(),/1 other operation\(s\) lack a valid duration/);assert.equal(await page.locator('.activity-timing-body li').count(),2);assert.match(await page.locator('.activity-timing-body li').first().innerText(),/Model response.*Coding agent/);assert.match(await page.locator('.activity-timing-scope').innerText(),/overlap.*may exceed elapsed run time/);assert.equal(await page.locator('#host img').count(),0);assert.equal(await page.evaluate(()=>window.injected),undefined);
 await page.getByRole('combobox',{name:'Timeline filter'}).selectOption('attention');assert.match(await page.locator('.activity-timing-totals').innerText(),/12s/,'Timeline filtering must not change timing totals');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 const destination=process.env.VANTA_ACTIVITY_SCREENSHOT_DIR||path.join(tmpdir(),'vanta-activity-widget-review');await mkdir(destination,{recursive:true});await page.screenshot({path:path.join(destination,'recorded-timings-mobile.png'),fullPage:true});
});

test('live widget preserves disclosure, exposes real errors, stays within mobile width and renders metadata as text', {skip:browserAvailable?false:'Bundled Chromium required',timeout:20000},async t=>{
 const fixture=http.createServer(async(req,res)=>{
  const files={'/activity.js':'activity.js','/activity.css':'activity.css','/styles.css':'styles.css'};
  if(files[req.url]){res.setHeader('content-type',req.url.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8');return res.end(await readFile(path.join(root,'public',files[req.url])));}
  res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/activity.css"><style>body{height:auto;padding:20px}main{max-width:760px;margin:auto}</style></head><body><main id="host"></main><script src="/activity.js"></script></body></html>');
 });await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
 const require=createRequire(path.join(runtime,'package.json')),{chromium}=require('playwright');const browser=await chromium.launch({headless:true,executablePath:executable});t.after(async()=>{await browser.close();fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));});
 const page=await browser.newPage({viewport:{width:1000,height:1000},reducedMotion:'reduce'});await page.goto('http://127.0.0.1:'+fixture.address().port);
 const began=new Date(Date.now()-145000).toISOString(),at=offset=>new Date(Date.parse(began)+offset).toISOString();
 const data={id:'fixture',active:true,phase:'waiting',model:'qwen3.8:27b',agentRole:'coder',startedAt:began,waiting:{status:'waiting'},events:[{id:'queue',at:at(0),type:'phase',status:'completed',label:'Request queued'},{id:'role',at:at(1000),type:'role',status:'completed',role:'orchestrator',label:'Plan recorded'},{id:'read',at:at(3000),type:'tool',status:'completed',tool:'local_file_read',label:'Reading original',path:'E:\\Vanta projects\\scanner\\src\\monitor.js',durationMs:32},{id:'write',at:at(10000),type:'tool',status:'completed',tool:'local_file_patch',label:'Saving original',path:'E:\\Vanta projects\\scanner\\src\\monitor.js',durationMs:67},{id:'test',at:at(11000),type:'tool',status:'failed',tool:'python_run',label:'Running checks',durationMs:1370,error:'One assertion failed: expected the current visible title. Failed checks remain recorded.'},{id:'context',at:at(20000),type:'tool',status:'needs_context',label:'Inspecting current text',summary:'The source changed outside Vanta. Read the current original before saving.'},{id:'model',at:at(30000),type:'model',status:'waiting',label:'Waiting for model network data',role:'coder',summary:'Progress is unverified. Stop remains available.'}],actions:[{tool:'local_file_patch',success:true,kind:'write',original:true,savedTo:'E:\\Vanta projects\\scanner\\src\\monitor.js'}]};
 await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),data);
 assert.equal(await page.locator('details.vanta-activity').evaluate(node=>node.open),true);assert.match(await page.locator('#host').innerText(),/Computation progress is unverified; Stop remains available/);assert.equal(await page.locator('.activity-event[data-status=failed]').count(),1);assert.match(await page.locator('.activity-metric[data-kind=files]').innerText(),/^1\s+Files saved$/);
 await page.locator('.activity-heading').click();await page.evaluate(value=>window.VantaActivity.update(document.querySelector('#host'),value),{...data,events:[...data.events,{id:'later',type:'model',status:'started',label:'<img src=x onerror=window.widgetInjected=true>'}]});assert.equal(await page.locator('details.vanta-activity').evaluate(node=>node.open),false);assert.equal(await page.evaluate(()=>window.widgetInjected),undefined);assert.equal(await page.locator('#host img').count(),0);
 await page.locator('.activity-heading').click();assert.equal(await page.locator('.activity-event[data-status=failed]').count(),1,'Concise mode must keep the earlier failed event visible.');await page.locator('.activity-show-all').click();assert.equal(await page.locator('.activity-event').count(),8);
 const destination=process.env.VANTA_ACTIVITY_SCREENSHOT_DIR||path.join(tmpdir(),'vanta-activity-widget-review');await mkdir(destination,{recursive:true});await page.screenshot({path:path.join(destination,'activity-desktop.png'),fullPage:true});await page.setViewportSize({width:390,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(destination,'activity-mobile.png'),fullPage:true});
 const result=await page.evaluate(()=>{const host=document.querySelector('#host');window.VantaActivity.update(host,{id:'fixture',active:false,phase:'stopped',startedAt:new Date(Date.now()-3000).toISOString(),endedAt:new Date().toISOString(),events:[{id:'model',type:'model',status:'stopped',label:'Request stopped'}]});return {badge:host.querySelector('.activity-badge').textContent,rate:host.querySelector('.activity-speed').textContent,open:host.querySelector('details').open};});assert.equal(result.badge,'Stopped');assert.equal(result.rate,'Token rate —');assert.equal(result.open,true);
});
