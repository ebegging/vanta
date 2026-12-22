import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const MODEL='hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M';

test('AtomicChat banner diagnoses stale resource waits and model selector recovers the real Ollama inventory',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const total=240271314189,staleAt=new Date(Date.now()-121000).toISOString();
  const atomic={name:MODEL,provider:'strata',backendOnline:false,details:{quantization_level:'IQ1_M'},setup:{phase:'waiting_for_resources',updatedAt:staleAt,downloadedBytes:total,totalBytes:total,message:'Waiting for another model to unload.'}};
  const status={ollama:{online:false,models:[atomic],loaded:[]},gpu:null};let statusRequests=0;const inference=[];
  const server=http.createServer(async(req,res)=>{
    const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
    if(req.url==='/api/status'){statusRequests++;return json(status);}
    if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
    if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
    if(req.url==='/api/speculative')return json({enabled:false,config:{}});
    if(req.url==='/api/sessions')return json({sessions:[]});
    if(req.url==='/api/teams')return json({tasks:[]});
    if(req.url?.includes('/messages')||req.url?.includes('/chat'))inference.push(req.url);
    if(req.url?.startsWith('/api/'))return json({ok:true});
    const files={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'},file=files[req.url];
    if(!file){res.writeHead(404);return res.end();}res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',file)));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[];page.setDefaultTimeout(6000);page.setDefaultNavigationTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(model=>localStorage.setItem('vanta.settings.v1',JSON.stringify({model})),MODEL);
  await page.goto('http://127.0.0.1:'+server.address().port);
  const banner=page.locator('#offline-banner');await page.waitForFunction(()=>document.querySelector('#model-loaded-state').textContent==='Setup interrupted');
  assert.match(await banner.textContent(),/AtomicChat · setup interrupted/);assert.match(await banner.textContent(),/resource-wait status is stale/);assert.match(await banner.textContent(),/Existing model files are kept/);assert.equal(await page.locator('#model-size').textContent(),'240.3 / 240.3 GB');assert.equal(await page.locator('#send-button').isDisabled(),true);
  async function refresh(){const before=statusRequests;const response=page.waitForResponse(item=>item.url().endsWith('/api/status')&&item.request().method()==='GET');await page.locator('#sidebar-refresh').click();await response;assert.ok(statusRequests>before,'Refresh must request current runtime status');}
  atomic.setup.updatedAt=new Date().toISOString();await refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state').textContent==='Waiting for resources');assert.match(await banner.textContent(),/Waiting for another model to unload/);assert.equal(await page.locator('#send-button').isDisabled(),true);
  atomic.setup={...atomic.setup,phase:'interrupted',interruptedPhase:'waiting_for_resources',heartbeatStale:true,updatedAt:staleAt};await refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state').textContent==='Setup interrupted');
  atomic.setup={phase:'starting',updatedAt:staleAt,message:'Long verification still in progress.'};await refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state').textContent==='Preparing');assert.match(await banner.textContent(),/Long verification still in progress/);assert.doesNotMatch(await banner.textContent(),/interrupted/);
  atomic.setup={phase:'failed',updatedAt:staleAt,error:'Original setup failure'};await refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state').textContent==='Setup failed');assert.match(await banner.textContent(),/Original setup failure/);
  atomic.setup={phase:'ready',updatedAt:staleAt};status.ollama.online=true;await refresh();await page.waitForFunction(()=>document.querySelector('#model-loaded-state').textContent==='Start local model');assert.equal(await page.locator('#composer-model option').count(),1);assert.equal(await page.locator('#send-button').isDisabled(),true);
  const names=['qwen3:14b','qwen3:8b','qwen3.5:4b','qwen3.8:27b','gemma4:12b-it-q4_K_M','deepseek-v4.1-flash:1017-cloud','huihui_ai/qwen3-abliterated:14b','huihui_ai/qwen3.5-abliterated:9b','huihui_ai/Qwen3.8-abliterated:27b-q4_K_M'];
  status.ollama.models=[...names.map(name=>({name})),atomic];await refresh();await page.waitForFunction(()=>document.querySelector('#composer-model').options.length===10);
  assert.deepEqual(await page.locator('#composer-model option').evaluateAll(options=>options.map(option=>option.value)),[...names,MODEL]);assert.equal(await page.locator('#composer-model').inputValue(),MODEL,'Runtime recovery must not silently switch an explicit AtomicChat choice');
  await page.locator('#composer-model').selectOption('qwen3:14b');await page.waitForFunction(()=>document.querySelector('#offline-banner').hidden);assert.equal(await page.locator('#send-button').isDisabled(),false);assert.equal(await page.locator('#sidebar-status-text').textContent(),'Ollama connected');
  assert.deepEqual(inference,[],'Status checks must not launch a model or inference request');assert.deepEqual(errors,[]);
});
