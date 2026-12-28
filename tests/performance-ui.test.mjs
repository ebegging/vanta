import {revealControl} from './helpers/ui-controls.mjs';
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
const options={skip:runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()?false:'Bundled Chromium required',timeout:30000};
const SESSION='77777777-7777-4777-8777-777777777777',MODEL='qwen3.8:27b',GIB=1073741824;
const measured={available:true,hardwareMatched:true,models:{[MODEL]:{num_thread:12,num_batch:256,measuredAt:'2026-11-07T22:00:00Z'}},context:{default:4096,agentMin:16384,max:131072}};
async function fixture(t,{saved={},tuning=measured,loaded=[]}={}){
 const status={ollama:{online:true,models:[{name:MODEL,size:17*GIB,capabilities:['completion','tools','vision'],details:{parameter_size:'27B',quantization_level:'Q4_K_M'}},{name:'qwen3:14b',capabilities:['completion','tools']}],loaded},gpu:null,performance:{detected:{cpu:'Fixture CPU',logicalCpuThreads:32,totalRamGb:128,gpu:'Fixture GPU',vramGb:16},profiles:{'rtx-4k':{num_thread:16}},inference:{active:0,max:1},teamParallel:1,buildWorkers:32,...(tuning?{tuning}:{})},capabilities:{}};
 const session={id:SESSION,title:'Performance fixture',model:MODEL,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[]};
 const calls=[],chatBodies=[],errors=[],external=[];let created=false;
 const server=http.createServer(async(req,res)=>{
  calls.push({method:req.method,url:req.url});const json=(value,code=200)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(req.url==='/api/status')return json(status);
  if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
  if(req.url==='/api/hosting/cloudflare')return json({enabled:false,hasToken:false,accountId:'',status:'unconfigured',wrangler:{installed:false}});
  if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
  if(req.url==='/api/speculative')return json({enabled:false,config:{}});
  if(req.url==='/api/teams')return json({tasks:[]});
  if(req.url==='/api/sessions'&&req.method==='POST'){for await(const chunk of req){}created=true;return json({session},201);}
  if(req.url==='/api/sessions')return json({sessions:created?[session]:[]});
  if(req.url==='/api/sessions/'+SESSION)return json({session});
  if(req.url==='/api/sessions/'+SESSION+'/messages'){
   let raw='';for await(const bytes of req)raw+=bytes;chatBodies.push(JSON.parse(raw));
   const message={id:'performance-response-'+chatBodies.length,role:'assistant',model:MODEL,content:'Offline request captured.',responseState:'completed',createdAt:new Date().toISOString()};
   res.writeHead(200,{'content-type':'application/x-ndjson'});res.end(JSON.stringify({type:'delta',content:message.content})+'\n'+JSON.stringify({type:'done',message,stats:{}})+'\n');return;
  }
  if(req.url?.startsWith('/api/'))return json({ok:true});
  const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
  if(!file){res.writeHead(404);return res.end();}res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',file)));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1920,height:1080}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 const origin='http://127.0.0.1:'+server.address().port;
 await page.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){external.push(route.request().url());return route.abort();}return route.continue();});
 await page.addInitScript(value=>{if(!localStorage.getItem('vanta.settings.v1'))localStorage.setItem('vanta.settings.v1',JSON.stringify(value));},{model:MODEL,capabilityDefaultsVersion:1,...saved});
 await page.goto(origin);await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3.8:27b'&&document.querySelector('#performance-hint')?.textContent.toLowerCase().includes('context'));
 async function refresh(){const response=page.waitForResponse(item=>item.url().endsWith('/api/status'));await (await revealControl(page,'#sidebar-refresh')).click();await response;}
 async function send(){const response=page.waitForResponse(item=>item.url().endsWith('/messages')&&item.request().method()==='POST');await (await revealControl(page,'#message-input')).fill('Say one word.');await (await revealControl(page,'#send-button')).click();await response;await page.waitForFunction(()=>!document.querySelector('#send-button')?.hidden&&document.querySelector('#message-input')?.disabled!==true);return chatBodies.at(-1);}
 return {page,status,session,calls,chatBodies,errors,external,refresh,send};
}

test('new settings use adaptive context and measured CPU defaults without changing model or thinking',options,async t=>{
 const f=await fixture(t),{page}=f;
 assert.equal(await page.locator('#context-size').inputValue(),'adaptive');assert.equal(await page.locator('#context-value').textContent(),'Adaptive · grow when needed');assert.equal(await page.locator('#context-size').isDisabled(),false);
 assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/measured 12 threads/);
 assert.match(await page.locator('#performance-hint').textContent(),/Automatic settings follow.*Measured CPU setting: 12.*GPU placement is automatic.*Adaptive context.*/);assert.match(await page.locator('#performance-hint').textContent(),/Prompt batch setting: 256/);
 assert.equal(await page.locator('#thinking-mode').isChecked(),true);assert.equal(await page.locator('#composer-model').inputValue(),MODEL);
 const body=await f.send();assert.equal(body.options.num_ctx,'adaptive');assert.equal(body.options.num_thread,'auto');assert.equal(body.options.num_gpu,'auto');assert.equal(body.options.think,true);assert.equal(body.model,MODEL);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('saved maximum stays explicit and adaptive selection persists without changing model or thinking',options,async t=>{
 const f=await fixture(t,{saved:{automaticPerformanceVersion:1,automaticPerformance:true,automaticContext:'max',contextDefaultsVersion:1,think:true}}),{page}=f;
 assert.equal(await page.locator('#context-size').inputValue(),'max');
 await (await revealControl(page,'#context-size')).selectOption('adaptive');
 assert.equal((await f.send()).options.num_ctx,'adaptive');
 await page.reload();await page.waitForFunction(()=>document.querySelector('#context-size')?.value==='adaptive');
 assert.equal(await page.locator('#thinking-mode').isChecked(),true);assert.equal(await page.locator('#composer-model').inputValue(),MODEL);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('saved manual context, CPU, GPU and thinking choices survive initialization and reload',options,async t=>{
 const f=await fixture(t,{saved:{automaticPerformanceVersion:1,automaticPerformance:false,num_ctx:131072,num_thread:12,num_gpu:'32',think:false,keep_alive:'4h'}}),{page}=f;
 assert.equal(await page.locator('#context-size').inputValue(),'131072');assert.equal(await page.locator('#cpu-threads').inputValue(),'12');assert.equal(await page.locator('#gpu-layers').inputValue(),'32');assert.equal(await page.locator('#thinking-mode').isChecked(),false);
 assert.match(await page.locator('#performance-hint').textContent(),/Manual GPU offload.*not applied.*Manual CPU setting: 12.*Requested context: 131,072/);
 const body=await f.send();assert.deepEqual({ctx:body.options.num_ctx,cpu:body.options.num_thread,gpu:body.options.num_gpu,think:body.options.think,keep:body.keep_alive},{ctx:131072,cpu:12,gpu:'32',think:false,keep:'4h'});
 await page.reload();await page.waitForFunction(()=>document.querySelector('#performance-hint')?.textContent.includes('131,072'));assert.equal(await page.locator('#cpu-threads').inputValue(),'12');assert.equal(await page.locator('#thinking-mode').isChecked(),false);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('adaptive context can be chosen and retained while every numeric profile remains available',options,async t=>{
 const f=await fixture(t,{saved:{automaticPerformanceVersion:1,automaticPerformance:false,num_ctx:4096,num_thread:8,think:false}}),{page}=f;
 await (await revealControl(page,'#context-size')).selectOption('auto');assert.equal(await page.locator('#context-value').textContent(),'Auto · fit this task');
 let stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')));assert.equal(stored.num_ctx,'auto');assert.equal(stored.num_thread,8);assert.equal(stored.think,false);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#context-size')?.value==='auto');
 await (await revealControl(page,'#hardware-profile')).selectOption('rtx-32k');assert.equal(await page.locator('#context-size').inputValue(),'32768');assert.equal(await page.locator('#cpu-threads').inputValue(),'16');
 await (await revealControl(page,'#context-size')).selectOption('auto');await (await revealControl(page,'#cpu-threads')).selectOption('12');stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')));assert.equal(stored.num_ctx,'auto');assert.equal(stored.num_thread,12);assert.equal(stored.think,false);
 assert.deepEqual(await page.locator('#hardware-profile option').evaluateAll(items=>items.map(item=>item.value)),['rtx-4k','rtx-8k','rtx-32k','parallel-32k','ram-70b','long-64k']);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('measured CPU recommendations are model and hardware scoped and gracefully fall back',options,async t=>{
 const f=await fixture(t),{page}=f;
 await (await revealControl(page,'#composer-model')).selectOption('qwen3:14b');assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/runtime selected for this model/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU setting: 12/);
 await (await revealControl(page,'#composer-model')).selectOption(MODEL);assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/measured 12 threads/);
 f.status.performance.tuning={...measured,hardwareMatched:false};await f.refresh();await page.waitForFunction(()=>document.querySelector('#cpu-threads option[value="auto"]')?.textContent.includes('runtime selected'));
 assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU setting: 12/);assert.equal(await page.locator('#cpu-threads').inputValue(),'auto');
 delete f.status.performance.tuning;await f.refresh();assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/runtime selected/);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('model allocation reflects observed GPU plus RAM, CPU-only, GPU-resident and unknown placement',options,async t=>{
 const f=await fixture(t,{loaded:[{name:MODEL,size:18*GIB,size_vram:12*GIB,context_length:16384}]}),{page}=f;
 assert.equal(await page.locator('#model-loaded-state').textContent(),'GPU + RAM');assert.match(await page.locator('#model-allocation').textContent(),/GPU allocation 12\.0 GB.*total model allocation 18\.0 GB.*loaded context 16,384 tokens/);assert.doesNotMatch(await page.locator('#model-description').textContent(),/start with 4K/);
 f.status.ollama.loaded=[{name:MODEL,size:18*GIB,size_vram:0,context_length:8192}];await f.refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state')?.textContent==='CPU only');assert.match(await page.locator('#model-allocation').textContent(),/GPU allocation 0\.0 GB.*loaded context 8,192/);
 f.status.ollama.loaded=[{name:MODEL,size:12*GIB,size_vram:12*GIB,context_length:4096}];await f.refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state')?.textContent==='GPU resident');
 f.status.ollama.loaded=[{name:MODEL}];await f.refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state')?.textContent==='Loaded locally');assert.equal(await page.locator('#model-allocation').textContent(),'Runtime allocation details are not reported.');
 f.status.ollama.loaded=[];await f.refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state')?.textContent==='Installed');assert.equal(await page.locator('#model-allocation').isHidden(),true);
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});

test('explicit GPU offload keeps CPU Auto on the uncalibrated default and preserves manual choices',options,async t=>{
 const f=await fixture(t,{saved:{automaticPerformanceVersion:1,automaticPerformance:false,num_ctx:8192,num_thread:'auto',num_gpu:'0',think:false}}),{page}=f;
 assert.equal(await page.locator('#gpu-layers').inputValue(),'0');assert.equal(await page.locator('#cpu-threads').inputValue(),'auto');
 assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/Detected default \(16 threads\)/);
 assert.match(await page.locator('#performance-hint').textContent(),/Manual GPU offload.*not applied.*Auto CPU uses the detected 16-thread setting/);
 assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Auto CPU uses the measured|Prompt batch setting/);
 const body=await f.send();assert.equal(body.options.num_thread,'auto');assert.equal(body.options.num_gpu,'0');assert.equal(body.options.num_ctx,8192);assert.equal(body.options.think,false);
 await (await revealControl(page,'#gpu-layers')).selectOption('auto');assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/measured 12 threads/);assert.match(await page.locator('#performance-hint').textContent(),/Auto CPU uses the measured 12-thread/);
 await (await revealControl(page,'#gpu-layers')).selectOption('16');assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/Detected default \(16 threads\)/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Auto CPU uses the measured|Prompt batch setting/);
 await (await revealControl(page,'#cpu-threads')).selectOption('12');assert.match(await page.locator('#performance-hint').textContent(),/Manual CPU setting: 12/);
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')));assert.deepEqual({gpu:saved.num_gpu,cpu:saved.num_thread,ctx:saved.num_ctx,think:saved.think},{gpu:'16',cpu:12,ctx:8192,think:false});
 assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
});
