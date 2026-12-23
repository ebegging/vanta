import {revealControl,closeSettings} from './helpers/ui-controls.mjs';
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
const SESSION='77777777-7777-4777-8777-777777777777',TEAM='88888888-8888-4888-8888-888888888888';
const MODEL='qwen3.8:27b',OTHER='qwen3:14b',CLOUD='kimi-k3.1-pro:cloud',STRATA='AtomicChat-fixture:IQ1_M',GIB=1073741824;
const AUTO={profile:'rtx-4k',num_ctx:'max',num_thread:'auto',num_gpu:'auto',keep_alive:'1h',performance_mode:'auto'};
const LEGACY={profile:'long-64k',num_ctx:131072,num_thread:32,num_gpu:'32',keep_alive:'4h'};

async function fixture(t,{saved={},restoreModel=null,tuning=null}={}){
 const automatic={models:{
  [MODEL]:{provider:'ollama',source:'measured',num_thread:12,num_batch:256,gpu:'auto',contextMode:'max',modelContextLimit:262144,contextLimit:262144,autoContextLimit:131072,contextLimitKnown:true,summary:'Measured for this model and hardware.'},
  [OTHER]:{provider:'ollama',source:'estimated',gpu:'auto',contextMode:'max',modelContextLimit:null,contextLimit:32768,autoContextLimit:32768,contextLimitKnown:false,contextFallback:'model-context-unavailable',summary:'Runtime-selected settings until a matching measurement is available.'},
  [CLOUD]:{provider:'ollama-cloud',source:'provider-managed',gpu:'auto',contextLimit:131072,summary:'Cloud provider manages inference.'},
  [STRATA]:{provider:'strata',source:'provider-managed',gpu:'auto',contextLimit:131072,summary:'Dedicated runner manages inference.'}
 }};
 const status={ollama:{online:true,models:[{name:MODEL,size:17*GIB,capabilities:['completion','tools','vision']},{name:OTHER,capabilities:['completion','tools']},{name:CLOUD,capabilities:['completion','tools']},{name:STRATA,provider:'strata',backendOnline:true,capabilities:['completion','tools']}],loaded:[]},gpu:null,performance:{detected:{cpu:'Fixture CPU',logicalCpuThreads:32,totalRamGb:128,gpu:'Fixture GPU',vramGb:16},profiles:{'rtx-4k':{num_thread:16}},automatic,...(tuning?{tuning}:{}),inference:{active:0,max:1},teamParallel:1,buildWorkers:32},capabilities:{}};
 const session={id:SESSION,title:'Automatic settings fixture',model:restoreModel||MODEL,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[]};
 const task={id:TEAM,type:'project',project:'fixture-project',projectType:'website',objective:'Offline fixture task',model:MODEL,status:'failed',steps:[],events:[],actions:[],validation:{passed:false,checks:[],failures:[],skipped:[]},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 const chatBodies=[],teamBodies=[],retryBodies=[],errors=[],external=[];let created=Boolean(restoreModel),hasTask=false;
 async function body(req){let raw='';for await(const bytes of req)raw+=bytes;return raw?JSON.parse(raw):{};}
 const server=http.createServer(async(req,res)=>{
  const json=(value,code=200)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(req.url==='/api/status')return json(status);
  if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
  if(req.url==='/api/hosting/cloudflare')return json({enabled:false,hasToken:false,status:'unconfigured',wrangler:{installed:false}});
  if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
  if(req.url==='/api/speculative')return json({enabled:false,config:{}});
  if(req.url==='/api/teams'&&req.method==='POST'){teamBodies.push(await body(req));hasTask=true;return json({task},201);}
  if(req.url==='/api/teams')return json({tasks:hasTask?[task]:[]});
  if(req.url==='/api/teams/'+TEAM+'/retry'){retryBodies.push(await body(req));return json({task});}
  if(req.url==='/api/teams/'+TEAM)return json({task});
  if(req.url?.startsWith('/api/team-memory'))return json({entries:[]});
  if(req.url==='/api/sessions'&&req.method==='POST'){await body(req);created=true;return json({session},201);}
  if(req.url==='/api/sessions')return json({sessions:created?[session]:[]});
  if(req.url==='/api/sessions/'+SESSION)return json({session});
  if(req.url==='/api/sessions/'+SESSION+'/messages'||req.url==='/api/sessions/'+SESSION+'/regenerate'){
   const payload=await body(req);session.model=payload.model;chatBodies.push({endpoint:req.url.split('/').at(-1),...payload});
   const message={id:'automatic-response-'+chatBodies.length,role:'assistant',model:payload.model,content:'Offline request captured.',responseState:'completed',createdAt:new Date().toISOString()};
   if(req.url.endsWith('/regenerate')){if(session.messages.at(-1)?.role==='assistant')session.messages.pop();}
   else session.messages.push({id:'automatic-user-'+chatBodies.length,role:'user',content:payload.content,createdAt:new Date().toISOString()});
   session.messages.push(message);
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
 await page.addInitScript(({value,restore})=>{if(!localStorage.getItem('vanta.settings.v1')){localStorage.setItem('vanta.settings.v1',JSON.stringify(value));if(restore)localStorage.setItem('vanta.lastSession.v1',restore);}},{value:{model:MODEL,capabilityDefaultsVersion:1,...saved},restore:restoreModel?SESSION:null});
 await page.goto(origin);await page.waitForFunction(model=>document.querySelector('#composer-model')?.value===model&&document.querySelector('#performance-hint')?.textContent.trim(),restoreModel||saved.model||MODEL);
 async function refresh(){const response=page.waitForResponse(item=>item.url().endsWith('/api/status'));await (await revealControl(page,'#sidebar-refresh')).click();await response;}
 async function send(){const response=page.waitForResponse(item=>item.url().endsWith('/messages')&&item.request().method()==='POST');await (await revealControl(page,'#message-input')).fill('Say one word.');await (await revealControl(page,'#send-button')).click();await response;await page.waitForFunction(()=>!document.querySelector('#send-button')?.hidden&&document.querySelector('#message-input')?.disabled!==true);return chatBodies.at(-1);}
 const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')));
 const effective=()=>page.evaluate(()=>window.VantaHardware.getSettings());
 return {page,status,session,task,chatBodies,teamBodies,retryBodies,errors,external,refresh,send,stored,effective};
}

function assertAutoBody(body,context='max'){assert.equal(body.performance_mode,'auto');assert.equal(body.profile,'rtx-4k');assert.equal(body.keep_alive,'1h');assert.deepEqual({num_ctx:body.options.num_ctx,num_thread:body.options.num_thread,num_gpu:body.options.num_gpu},{num_ctx:context,num_thread:'auto',num_gpu:'auto'});}
function assertClean(f){assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);}

test('legacy explicit context survives automatic hardware migration and manual overrides remain recoverable',options,async t=>{
 const f=await fixture(t,{saved:{...LEGACY,think:false,temperature:0.4,web:false,agent:true,run:false,computer:false,publish:false}}),{page}=f;
 assert.deepEqual(await f.effective(),{...AUTO,num_ctx:131072});assert.equal(await page.locator('#automatic-performance').isChecked(),true);assert.match(await page.locator('#hardware-profile option:checked').textContent(),/Automatic/);
 assert.equal(await page.locator('#context-size').isDisabled(),false);
 for(const id of ['cpu-threads','gpu-layers','hardware-profile','model-keep-alive'])assert.equal(await page.locator('#'+id).isDisabled(),true);
 const saved=await f.stored();assert.equal(saved.automaticPerformanceVersion,1);assert.equal(saved.automaticPerformance,true);assert.deepEqual(saved.manualPerformanceByModel[MODEL],LEGACY);
 assert.equal(await page.locator('#composer-model').inputValue(),MODEL);assert.equal(await page.locator('#thinking-mode').isChecked(),false);
 const body=await f.send();assertAutoBody(body,131072);assert.equal(body.model,MODEL);assert.equal(body.options.think,false);assert.equal(body.options.temperature,0.4);assert.equal(body.web,false);assert.equal(body.run,false);assert.equal(body.computer,false);assert.equal(body.publish,false);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#automatic-performance')?.checked);assert.deepEqual(await f.effective(),{...AUTO,num_ctx:131072});
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.deepEqual(await f.effective(),{...LEGACY,performance_mode:'manual'});assert.equal(await page.locator('#context-size').inputValue(),'131072');assert.equal(await page.locator('#cpu-threads').inputValue(),'32');
 assertClean(f);
});

test('every model switch uses Automatic settings and honest model-specific provider hints',options,async t=>{
 const f=await fixture(t),{page}=f;
 assert.match(await page.locator('#performance-hint').textContent(),/Measured CPU setting: 12.*Prompt batch setting: 256.*reported limit: 262,144/);
 await (await revealControl(page,'#composer-model')).selectOption(OTHER);assert.deepEqual(await f.effective(),AUTO);assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/runtime selected/);
 assert.match(await page.locator('#performance-hint').textContent(),/no matching benchmark is assumed/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU|16 threads|reported limit: 262,144/);
 assertAutoBody(await f.send());
 Object.assign(f.status.performance.automatic.models[OTHER],{num_thread:8,num_batch:128});await f.refresh();await page.waitForFunction(()=>document.querySelector('#performance-hint')?.textContent.includes('Estimated CPU setting: 8'));
 assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/estimated 8 threads/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU setting/);
 await (await revealControl(page,'#composer-model')).selectOption(CLOUD);assert.deepEqual(await f.effective(),AUTO);assert.match(await page.locator('#performance-hint').textContent(),/cloud provider manages inference resources/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU|GPU placement is automatic|Prompt batch/);
 assert.equal(await page.locator('#cloud-route').inputValue(),'local');assert.equal(await page.locator('#send-button').isDisabled(),true);await (await revealControl(page,'#cloud-route')).selectOption('auto');
 const cloud=await f.send();assertAutoBody(cloud);assert.equal(cloud.model,CLOUD);
 await (await revealControl(page,'#cloud-route')).selectOption('local');
 await (await revealControl(page,'#composer-model')).selectOption(STRATA);assert.deepEqual(await f.effective(),AUTO);assert.match(await page.locator('#performance-hint').textContent(),/Strata backend manages its runner resources/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU|GPU placement is automatic|Prompt batch/);
 await (await revealControl(page,'#composer-model')).selectOption(MODEL);assert.match(await page.locator('#performance-hint').textContent(),/Measured CPU setting: 12/);
 await (await revealControl(page,'#new-chat')).click();assert.deepEqual(await f.effective(),AUTO);assert.equal(await page.locator('#thinking-mode').isChecked(),true);
 f.status.ollama.models=f.status.ollama.models.filter(item=>item.name!==MODEL);await f.refresh();await page.waitForFunction(model=>document.querySelector('#composer-model')?.value===model,OTHER);assert.deepEqual(await f.effective(),AUTO);
 assertClean(f);
});

test('the prior automatic context default migrates once while new Auto fit and numeric choices keep automatic hardware',options,async t=>{
 const f=await fixture(t,{saved:{automaticPerformanceVersion:1,automaticPerformance:true,num_ctx:'auto',manualPerformanceByModel:{[MODEL]:LEGACY}}}),{page}=f;
 assert.deepEqual(await f.effective(),AUTO);assert.equal(await page.locator('#context-value').textContent(),'Maximum · 262,144 tokens');assert.equal(await page.locator('#context-size').isDisabled(),false);
 let saved=await f.stored();assert.equal(saved.contextDefaultsVersion,1);assert.equal(saved.automaticContext,'max');assert.deepEqual(saved.manualPerformanceByModel[MODEL],LEGACY);
 await (await revealControl(page,'#context-size')).selectOption('auto');assert.equal(await page.locator('#automatic-performance').isChecked(),true);assert.equal(await page.locator('#cpu-threads').isDisabled(),true);assert.deepEqual(await f.effective(),{...AUTO,num_ctx:'auto'});assertAutoBody(await f.send(),'auto');
 await (await revealControl(page,'#composer-model')).selectOption(OTHER);assert.deepEqual(await f.effective(),{...AUTO,num_ctx:'auto'});assert.match(await page.locator('#performance-hint').textContent(),/Auto context fits.*Auto fit context cap: 32,768/);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#context-size')?.value==='auto');assert.deepEqual(await f.effective(),{...AUTO,num_ctx:'auto'});
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#context-size').inputValue(),'auto');assert.deepEqual(await f.effective(),{...AUTO,num_ctx:'auto'});
 await (await revealControl(page,'#context-size')).selectOption('2048');await (await revealControl(page,'#agent-toggle')).click();await (await revealControl(page,'#agent-toggle')).click();assert.deepEqual(await f.effective(),{...AUTO,num_ctx:2048});assertAutoBody(await f.send(),2048);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#context-size')?.value==='2048');assert.deepEqual(await f.effective(),{...AUTO,num_ctx:2048});
 await (await revealControl(page,'#composer-model')).selectOption(MODEL);assert.deepEqual(await f.effective(),{...AUTO,num_ctx:2048});saved=await f.stored();assert.deepEqual(saved.manualPerformanceByModel[MODEL],LEGACY);
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.deepEqual(await f.effective(),{...LEGACY,performance_mode:'manual'});
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.deepEqual(await f.effective(),{...AUTO,num_ctx:2048});
 await (await revealControl(page,'#context-size')).selectOption('max');assert.equal(await page.locator('#context-value').textContent(),'Maximum · 262,144 tokens');
 await (await revealControl(page,'#composer-model')).selectOption(OTHER);assert.equal(await page.locator('#context-value').textContent(),'Maximum · model limit');assert.match(await page.locator('#performance-hint').textContent(),/model limit is not reported.*fallback context/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/262,144/);assertAutoBody(await f.send());
 assertClean(f);
});

test('an existing manual Auto fit choice survives default migration and per-model restoration',options,async t=>{
 const manual={profile:'rtx-4k',num_ctx:'auto',num_thread:8,num_gpu:'32',keep_alive:'4h'},f=await fixture(t,{saved:{...manual,automaticPerformanceVersion:1,automaticPerformance:false,think:false}}),{page}=f;
 assert.deepEqual(await f.effective(),{...manual,performance_mode:'manual'});assert.equal(await page.locator('#context-size').inputValue(),'auto');
 await (await revealControl(page,'#composer-model')).selectOption(OTHER);assert.equal((await f.effective()).num_ctx,'max');
 await (await revealControl(page,'#composer-model')).selectOption(MODEL);assert.deepEqual(await f.effective(),{...manual,performance_mode:'manual'});
 await page.reload();await page.waitForFunction(()=>document.querySelector('#context-size')?.value==='auto'&&document.querySelector('#automatic-performance')?.checked===false);assert.deepEqual(await f.effective(),{...manual,performance_mode:'manual'});
 const body=await f.send();assert.equal(body.performance_mode,'manual');assert.equal(body.options.num_ctx,'auto');assert.equal(body.options.num_thread,8);assert.equal(body.options.num_gpu,'32');assert.equal(body.options.think,false);assertClean(f);
});

test('Manual is explicit, persists globally, and restores independent choices for each model',options,async t=>{
 const f=await fixture(t,{saved:{...LEGACY,think:false}}),{page}=f;
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.deepEqual(await f.effective(),{...LEGACY,performance_mode:'manual'});
 await (await revealControl(page,'#composer-model')).selectOption(OTHER);assert.deepEqual(await f.effective(),{profile:'rtx-4k',num_ctx:'max',num_thread:'auto',num_gpu:'auto',keep_alive:'1h',performance_mode:'manual'});
 await (await revealControl(page,'#context-size')).selectOption('8192');await (await revealControl(page,'#cpu-threads')).selectOption('8');await (await revealControl(page,'#gpu-layers')).selectOption('16');await (await revealControl(page,'#model-keep-alive')).selectOption('30m');
 const other={profile:'rtx-4k',num_ctx:8192,num_thread:8,num_gpu:'16',keep_alive:'30m',performance_mode:'manual'};assert.deepEqual(await f.effective(),other);
 await (await revealControl(page,'#composer-model')).selectOption(MODEL);assert.deepEqual(await f.effective(),{...LEGACY,performance_mode:'manual'});
 await (await revealControl(page,'#composer-model')).selectOption(OTHER);assert.deepEqual(await f.effective(),other);
 const body=await f.send();assert.equal(body.performance_mode,'manual');assert.equal(body.options.num_ctx,8192);assert.equal(body.options.num_thread,8);assert.equal(body.options.num_gpu,'16');assert.equal(body.options.think,false);
 await page.reload();await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3:14b'&&document.querySelector('#automatic-performance')?.checked===false);assert.deepEqual(await f.effective(),other);
 await (await revealControl(page,'label[for="automatic-performance"]')).click();await (await revealControl(page,'#composer-model')).selectOption(MODEL);assert.deepEqual(await f.effective(),{...AUTO,num_ctx:131072});
 const saved=await f.stored();assert.deepEqual(saved.manualPerformanceByModel[MODEL],LEGACY);assert.deepEqual(saved.manualPerformanceByModel[OTHER],{profile:'rtx-4k',num_ctx:8192,num_thread:8,num_gpu:'16',keep_alive:'30m'});
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.deepEqual(await f.effective(),{...LEGACY,performance_mode:'manual'});assertClean(f);
});

test('restoring a chat model and regenerating a response preserve Automatic routing',options,async t=>{
 const f=await fixture(t,{saved:{...LEGACY,think:false},restoreModel:OTHER}),{page}=f;
 assert.equal(await page.locator('#composer-model').inputValue(),OTHER);assert.deepEqual(await f.effective(),{...AUTO,num_ctx:131072});assertAutoBody(await f.send(),131072);
 const response=page.waitForResponse(item=>item.url().endsWith('/regenerate'));await page.getByRole('button',{name:'Regenerate',exact:true}).click();await response;await page.waitForFunction(()=>document.querySelector('#message-input')?.disabled!==true);
 const body=f.chatBodies.at(-1);assert.equal(body.endpoint,'regenerate');assert.equal(body.model,OTHER);assert.equal(body.options.think,false);assertAutoBody(body,131072);assertClean(f);
});

test('Manual and Auto hints cannot revive a stale measurement rejected by current model metadata',options,async t=>{
 const tuning={available:true,hardwareMatched:true,models:{[OTHER]:{num_thread:12,num_batch:256}},context:{default:4096,agentMin:16384}};
 const f=await fixture(t,{saved:{model:OTHER,automaticPerformanceVersion:1,automaticPerformance:false,num_ctx:8192,num_thread:'auto',num_gpu:'auto'},tuning}),{page}=f;
 assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/Detected default \(16 threads\)/);
 assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/measured|Prompt batch setting/);assert.equal(await page.locator('#automatic-performance').isChecked(),false);
 Object.assign(f.status.performance.automatic.models[OTHER],{source:'measured',num_thread:8,num_batch:128});await f.refresh();await page.waitForFunction(()=>document.querySelector('#performance-hint')?.textContent.includes('measured 8-thread'));
 assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/measured 8 threads/);assert.match(await page.locator('#performance-hint').textContent(),/Prompt batch setting: 128/);
 delete f.status.performance.automatic.models[OTHER];await f.refresh();await page.waitForFunction(()=>document.querySelector('#cpu-threads option[value="auto"]')?.textContent.includes('Detected default'));
 assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/measured|Prompt batch setting/);
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.match(await page.locator('#cpu-threads option[value="auto"]').textContent(),/runtime selected/);assert.doesNotMatch(await page.locator('#performance-hint').textContent(),/Measured CPU setting|Prompt batch setting/);
 assertAutoBody(await f.send());assertClean(f);
});

test('team creation and retry send Automatic options with an accurate disabled profile selector',options,async t=>{
 const f=await fixture(t),{page}=f;
 await (await revealControl(page,'#teams-nav')).click();assert.equal(await page.locator('#team-hardware-profile').isDisabled(),true);assert.equal(await page.locator('#team-hardware-profile').inputValue(),'auto');assert.match(await page.locator('#team-hardware-profile option:checked').textContent(),/Automatic/);
 await (await revealControl(page,'#team-project-type')).selectOption('website');await (await revealControl(page,'#team-objective')).fill('Build an offline fixture project.');
 const submitted=page.waitForResponse(item=>item.url().endsWith('/api/teams')&&item.request().method()==='POST');await (await revealControl(page,'#team-submit')).click();await submitted;assertAutoBody(f.teamBodies.at(-1));assert.equal(f.teamBodies.at(-1).model,MODEL);assert.equal(f.teamBodies.at(-1).options.think,true);
 await page.getByRole('button',{name:'Retry as new task',exact:true}).waitFor();const retried=page.waitForResponse(item=>item.url().endsWith('/retry'));await page.getByRole('button',{name:'Retry as new task',exact:true}).click();await retried;assertAutoBody(f.retryBodies.at(-1));
 await (await revealControl(page,'label[for="automatic-performance"]')).click();assert.equal(await page.locator('#team-hardware-profile').isDisabled(),false);assert.notEqual(await page.locator('#team-hardware-profile').inputValue(),'auto');
 await closeSettings(page);const manualRetry=page.waitForResponse(item=>item.url().endsWith('/retry'));await page.getByRole('button',{name:'Retry as new task',exact:true}).click();await manualRetry;assert.deepEqual(f.retryBodies.at(-1),{performance_mode:'manual'});
 assertClean(f);
});
