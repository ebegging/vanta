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
const SESSION='77777777-7777-4777-8777-777777777777',OLD='qwen3.8:27b',FLASH='qwen3.8-flash-next:125b-a6b-q4_K_M',QWEN4='qwen4:35b-a3b-q4_K_M',CLOUD='fixture:cloud',REMOTE='remote-alias:latest';
const model=name=>({name,capabilities:['completion','tools','vision'],details:{quantization_level:'Q4_K_M'}});

async function fixture(t,{saved={},restore=false,installation='',models=[model(OLD),model(FLASH),model(QWEN4),{...model(CLOUD),remote_model:'fixture'}],expected=restore?OLD:saved.defaultModel||installation||OLD}={}){
 const status={ollama:{online:true,models,loaded:[],configuredDefaultModel:installation},gpu:null,performance:{detected:{cpu:'Fixture CPU',logicalCpuThreads:32,totalRamGb:128,gpu:'Fixture GPU',vramGb:16},profiles:{'rtx-4k':{num_thread:16}},inference:{active:0,max:1},teamParallel:1,buildWorkers:32},capabilities:{}};
 const session={id:SESSION,title:'Saved conversation',model:OLD,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[]};
 const chatBodies=[],errors=[],external=[];let created=restore;
 const server=http.createServer(async(req,res)=>{
  const json=(value,code=200)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(req.url==='/api/status')return json(status);
  if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
  if(req.url==='/api/hosting/cloudflare')return json({enabled:false,hasToken:false,accountId:'',status:'unconfigured',wrangler:{installed:false}});
  if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
  if(req.url==='/api/speculative')return json({enabled:false,config:{}});
  if(req.url==='/api/teams')return json({tasks:[]});
  if(req.url==='/api/sessions'&&req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);created=true;session.model=body.model;return json({session},201);}
  if(req.url==='/api/sessions')return json({sessions:created?[session]:[]});
  if(req.url==='/api/sessions/'+SESSION)return json({session});
  if(req.url==='/api/sessions/'+SESSION+'/messages'){
   let raw='';for await(const bytes of req)raw+=bytes;chatBodies.push(JSON.parse(raw));
   const message={id:'default-response-'+chatBodies.length,role:'assistant',model:chatBodies.at(-1).model,content:'Isolated request captured.',responseState:'completed',createdAt:new Date().toISOString()};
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
 await page.addInitScript(({value,restore,id})=>{if(!localStorage.getItem('vanta.settings.v1')){localStorage.setItem('vanta.settings.v1',JSON.stringify(value));if(restore)localStorage.setItem('vanta.lastSession.v1',id);}},{value:{model:OLD,capabilityDefaultsVersion:1,...saved},restore,id:SESSION});
 await page.goto(origin);await page.waitForFunction(value=>document.querySelector('#composer-model')?.value===value&&document.querySelector('#default-model')?.options.length>1,expected);
 async function refresh(){const response=page.waitForResponse(item=>item.url().endsWith('/api/status'));await (await revealControl(page,'#sidebar-refresh')).click();await response;}
 async function send(){const response=page.waitForResponse(item=>item.url().endsWith('/messages')&&item.request().method()==='POST');await (await revealControl(page,'#message-input')).fill('Say one word.');await (await revealControl(page,'#send-button')).click();await response;await page.waitForFunction(()=>!document.querySelector('#send-button')?.hidden&&document.querySelector('#message-input')?.disabled!==true);return chatBodies.at(-1);}
 const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')));
 return {page,status,session,chatBodies,errors,external,refresh,send,stored};
}
function clean(f){assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);}

test('Basalt remains selectable with Ollama offline and sends through local-only routing',options,async t=>{
 const name='basalt::fixture-qwen',f=await fixture(t),{page}=f;
 const entry={name,displayName:'Fixture Qwen',provider:'basalt',backendOnline:true,loaded:true,capabilities:['completion','tools'],contextLength:16384};
 f.status.ollama.online=false;f.status.ollama.models=[entry];
 f.status.localProviders={lmstudio:{online:false,models:[]},basalt:{configured:true,enabled:true,online:true,models:[entry]}};
 await f.refresh();await (await revealControl(page,'#composer-model')).selectOption(name);
 assert.match(await page.locator('#model-display-name').textContent(),/Basalt/);
 assert.equal(await page.locator('#routing-badge').textContent(),'LOCAL BASALT');
 assert.equal(await page.locator('#default-model').evaluate((select,name)=>Array.from(select.options).some(option=>option.value===name),name),false);
 const body=await f.send();assert.equal(body.model,name);assert.equal(body.cloudMode,'local');
 assert.equal((await f.stored()).model,name);clean(f);
});

test('configured local default wins over stale last selection at startup and new chat without overriding a manual chat choice',options,async t=>{
 const f=await fixture(t,{saved:{defaultModel:FLASH}}),{page}=f;
 assert.equal(await page.locator('#default-model').inputValue(),FLASH);assert.equal(await page.locator('#context-size').inputValue(),'max');assert.equal(await page.locator('#cloud-route').inputValue(),'local');
 assert.match(await page.locator('#model-display-name').textContent(),/Qwen3\.8 Flash-Next 125B-A6B.*Q4_K_M.*Local/);
 await (await revealControl(page,'#composer-model')).selectOption(QWEN4);await f.refresh();assert.equal(await page.locator('#composer-model').inputValue(),QWEN4);assert.equal((await f.stored()).defaultModel,FLASH);
 assert.match(await page.locator('#model-display-name').textContent(),/Qwen4 35B-A3B.*Q4_K_M.*Local/);
 const body=await f.send();assert.equal(body.model,QWEN4);assert.equal(body.options.num_ctx,'max');assert.equal(body.cloudMode,'local');
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),FLASH);assert.equal(await page.locator('#cloud-route').inputValue(),'local');
 await page.reload();await page.waitForFunction(value=>document.querySelector('#composer-model')?.value===value,FLASH);assert.equal((await f.stored()).defaultModel,FLASH);clean(f);
});

test('changing the default preserves the restored chat and its explicit hardware choices until a new chat starts',options,async t=>{
 const manual={profile:'rtx-8k',num_ctx:8192,num_thread:8,num_gpu:'16',keep_alive:'4h'},f=await fixture(t,{restore:true,saved:{...manual,defaultModel:FLASH,automaticPerformanceVersion:1,automaticPerformance:false,run:false,computer:false,publish:false,think:false}}),{page}=f;
 assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.equal(await page.locator('#context-size').inputValue(),'8192');
 await (await revealControl(page,'#default-model')).selectOption(QWEN4);assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.match(await page.locator('#default-model-status').textContent(),/does not switch the active chat/);
 assert.equal((await f.stored()).defaultModel,QWEN4);assert.deepEqual((await f.stored()).manualPerformanceByModel[OLD],manual);assert.equal(f.session.model,OLD);
 await page.reload();await page.waitForFunction(value=>document.querySelector('#composer-model')?.value===value&&document.querySelector('#context-size')?.value==='8192',OLD);assert.equal(await page.locator('#default-model').inputValue(),QWEN4);
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),QWEN4);assert.equal(f.session.model,OLD);assert.equal(await page.locator('#cloud-route').inputValue(),'local');
 const capabilities=await page.evaluate(()=>window.VantaCapabilities.getSettings());assert.deepEqual(capabilities,{run:false,computer:false,publish:false,think:false});
 await (await revealControl(page,'#composer-model')).selectOption(OLD);assert.equal(await page.locator('#context-size').inputValue(),'8192');assert.equal(await page.locator('#cpu-threads').inputValue(),'8');clean(f);
});

test('a missing configured default remains visible while only installed local models can become defaults',options,async t=>{
 const f=await fixture(t,{saved:{defaultModel:FLASH},models:[model(OLD),model(QWEN4),{...model(CLOUD),remote_model:'fixture'},{...model(REMOTE),provider:'ollama-cloud'},model('lmstudio::fixture')],expected:OLD}),{page}=f;
 assert.equal(await page.locator('#default-model').inputValue(),FLASH);assert.match(await page.locator('#default-model option:checked').textContent(),/unavailable/);assert.match(await page.locator('#default-model-status').textContent(),/Saved default is unavailable.*new chats use another installed local model/);
 for(const name of [CLOUD,REMOTE,'lmstudio::fixture'])assert.equal(await page.locator('#default-model').evaluate((select,name)=>Array.from(select.options).some(option=>option.value===name),name),false);
 await page.locator('#default-model').evaluate((select,name)=>{select.append(new Option(name,name));select.value=name;select.dispatchEvent(new Event('change',{bubbles:true}));},CLOUD);assert.equal((await f.stored()).defaultModel,FLASH);
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.equal(await page.locator('#cloud-route').inputValue(),'local');
 f.status.ollama.models.push(model(FLASH));await f.refresh();assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.doesNotMatch(await page.locator('#default-model-status').textContent(),/unavailable/);
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),FLASH);clean(f);
});

test('a remote alias cannot become the configured local default even without a cloud suffix',options,async t=>{
 const f=await fixture(t,{saved:{defaultModel:REMOTE},models:[model(OLD),{...model(REMOTE),remote_host:'https://example.invalid'}],expected:OLD});
 assert.match(await f.page.locator('#default-model-status').textContent(),/unavailable/);assert.equal(await f.page.locator('#cloud-route').inputValue(),'local');assert.equal((await f.stored()).defaultModel,REMOTE);clean(f);
});

test('clearing the configured default restores last-selection behavior and retains the context preference',options,async t=>{
 const f=await fixture(t,{saved:{defaultModel:FLASH,contextDefaultsVersion:1,automaticPerformanceVersion:1,automaticPerformance:true,automaticContext:'auto',num_ctx:'auto'}}),{page}=f;
 await (await revealControl(page,'#default-model')).selectOption('');await (await revealControl(page,'#composer-model')).selectOption(QWEN4);await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),QWEN4);assert.equal(await page.locator('#context-size').inputValue(),'auto');
 await page.reload();await page.waitForFunction(value=>document.querySelector('#composer-model')?.value===value,QWEN4);assert.equal((await f.stored()).defaultModel,'');assert.equal(await page.locator('#context-size').inputValue(),'auto');clean(f);
});

test('a new chat started while Ollama is offline selects its configured default when the local inventory returns',options,async t=>{
 const f=await fixture(t,{saved:{defaultModel:FLASH}}),{page}=f,models=f.status.ollama.models;
 f.status.ollama.online=false;f.status.ollama.models=[];await f.refresh();await (await revealControl(page,'#new-chat')).click();assert.equal((await f.stored()).defaultModel,FLASH);
 f.status.ollama.online=true;f.status.ollama.models=models;await f.refresh();await page.waitForFunction(value=>document.querySelector('#composer-model')?.value===value,FLASH);assert.equal(await page.locator('#cloud-route').inputValue(),'local');clean(f);
});

test('the installation default applies without becoming a browser override or switching the active chat during refresh',options,async t=>{
 const f=await fixture(t,{installation:FLASH}),{page}=f;
 assert.equal(await page.locator('#default-model').inputValue(),'');assert.equal(await page.locator('#default-model option:checked').textContent(),'Use installation default');assert.match(await page.locator('#default-model-status').textContent(),/Installation default: Qwen3\.8 Flash-Next/);assert.equal((await f.stored()).defaultModel,'');
 await (await revealControl(page,'#composer-model')).selectOption(QWEN4);f.status.ollama.configuredDefaultModel=OLD;await f.refresh();assert.equal(await page.locator('#composer-model').inputValue(),QWEN4);assert.equal((await f.stored()).defaultModel,'');
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.equal(await page.locator('#cloud-route').inputValue(),'local');assert.equal(await page.locator('#context-size').inputValue(),'max');
 await (await revealControl(page,'#default-model')).selectOption(QWEN4);assert.equal(await page.locator('#composer-model').inputValue(),OLD);await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),QWEN4);
 f.status.ollama.configuredDefaultModel=FLASH;await f.refresh();await page.reload();await page.waitForFunction(value=>document.querySelector('#composer-model')?.value===value,QWEN4);assert.equal((await f.stored()).defaultModel,QWEN4);
 await (await revealControl(page,'#default-model')).selectOption('');await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),FLASH);assert.equal((await f.stored()).defaultModel,'');clean(f);
});

test('an installation default preserves a restored chat and reports an unavailable model without choosing cloud',options,async t=>{
 const f=await fixture(t,{installation:FLASH,restore:true}),{page}=f;
 assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.match(await page.locator('#default-model-status').textContent(),/Installation default: Qwen3\.8 Flash-Next/);assert.equal(f.session.model,OLD);
 f.status.ollama.configuredDefaultModel=REMOTE;f.status.ollama.models.push({...model(REMOTE),remote_host:'https://example.invalid'});await f.refresh();assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.match(await page.locator('#default-model-status').textContent(),/Installation default:.*Currently unavailable as a local Ollama model/);
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.equal(await page.locator('#cloud-route').inputValue(),'local');assert.equal(f.session.model,OLD);clean(f);
});

test('embedding-only models cannot become chat defaults and a saved embedding preference falls back to a text model',options,async t=>{
 const embedded='nomic-embed-text:latest',capabilityOnly='dictionary:latest',familyOnly='retrieval:latest';
 const models=[{name:embedded},{name:capabilityOnly,capabilities:['embedding']},{name:familyOnly,details:{families:['bert']}},model(OLD),model(FLASH)];
 const f=await fixture(t,{saved:{model:embedded,defaultModel:embedded},models,expected:OLD}),{page}=f;
 assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.equal(await page.locator('#default-model').inputValue(),embedded);assert.match(await page.locator('#default-model-status').textContent(),/unavailable/);
 for(const name of [embedded,capabilityOnly,familyOnly])assert.equal(await page.locator('#default-model').evaluate((select,name)=>Array.from(select.options).some(option=>option.value===name&&!option.disabled),name),false);
 await page.locator('#default-model').evaluate((select,name)=>{select.append(new Option(name,name));select.value=name;select.dispatchEvent(new Event('change',{bubbles:true}));},capabilityOnly);assert.equal((await f.stored()).defaultModel,embedded);
 await (await revealControl(page,'#new-chat')).click();assert.equal(await page.locator('#composer-model').inputValue(),OLD);assert.equal(await page.locator('#cloud-route').inputValue(),'local');clean(f);
 const installation=await fixture(t,{installation:embedded,models,expected:OLD});assert.equal(await installation.page.locator('#composer-model').inputValue(),OLD);assert.match(await installation.page.locator('#default-model-status').textContent(),/Currently unavailable/);clean(installation);
});
