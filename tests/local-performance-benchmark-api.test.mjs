import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,cp,writeFile,readFile,rm,lstat} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(import.meta.dirname);
const MODEL='fixture-benchmark:local',REMOTE='fixture-benchmark:cloud',ROUTE='/api/performance-benchmarks';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=value=>createHash('sha256').update(value).digest('hex');
async function eventually(check,message,timeout=30000){const deadline=Date.now()+timeout;while(Date.now()<deadline){const value=await check();if(value)return value;await wait(30);}assert.fail(typeof message==='function'?message():message);}
async function listen(server){await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;}

// Every inference request is served by this synthetic loopback runtime. Nothing
// here loads a model, changes a real provider, or reads the user's saved data.
async function fixture(t){
 const parent=path.join(os.tmpdir(),'vanta-benchmark-api');await mkdir(parent,{recursive:true});
 const root=await mkdtemp(path.join(parent,'case-')),home=path.join(root,'app');await mkdir(home);
 const packaged=process.env.VANTA_TEST_EXE;
 if(!packaged)for(const file of ['server.mjs','package.json','tools','public'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
 await mkdir(path.join(home,'data'),{recursive:true});
 const preferences=JSON.stringify({schema:1,models:{},fixture:'retained'});
 await writeFile(path.join(home,'data/model-tuning.json'),preferences);
 const requests=[],pending=new Set(),errors=[];let mode='hold',loaded=false;
 const model=http.createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};
  requests.push({route:req.url,body});res.setHeader('content-type','application/json');
  const json=value=>res.end(JSON.stringify(value));
  if(req.url==='/api/tags')return json({models:[{name:MODEL,model:MODEL,digest:'a'.repeat(64),size:1000000,capabilities:['completion','tools']},{name:REMOTE,model:REMOTE,digest:'b'.repeat(64),remote_host:'https://example.invalid',remote_model:'fixture-remote'}]});
  if(req.url==='/api/show')return json({capabilities:['completion','tools'],model_info:{'general.architecture':'qwen3','qwen3.context_length':32768},details:{family:'qwen3',quantization_level:'Q4_K_M'}});
  if(req.url==='/api/version')return json({version:'0.0.0-fixture'});
  if(req.url==='/api/ps')return json({models:loaded?[{name:MODEL,model:MODEL,digest:'a'.repeat(64),size:1000000,size_vram:1000000,context_length:4096}]:[]});
  if(req.url==='/api/generate'&&body.keep_alive===0&&!body.prompt){loaded=false;return json({model:MODEL,done:true});}
  if(['/api/chat','/api/generate'].includes(req.url)){
   assert.equal(body.model,MODEL,'Only the fixture local model may receive inference');loaded=true;
   res.setHeader('content-type','application/x-ndjson');
   if(mode==='hold'){pending.add(res);res.on('close',()=>pending.delete(res));res.flushHeaders();return;}
   return res.end(JSON.stringify({model:MODEL,message:{role:'assistant',content:'BENCHMARK_QUEUE_RELEASED'},response:'BENCHMARK_QUEUE_RELEASED',done:true,done_reason:'stop',prompt_eval_count:10,prompt_eval_duration:1000000,eval_count:4,eval_duration:1000000,total_duration:3000000,load_duration:100000})+'\n');
  }
  res.statusCode=404;json({error:'Unsupported synthetic runtime endpoint'});
 }catch(error){errors.push(error.message);res.statusCode=500;res.end(JSON.stringify({error:error.message}));}});
 const ollama=await listen(model),reservation=http.createServer(),origin=await listen(reservation);await new Promise(resolve=>reservation.close(resolve));
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('VANTA_')||/API_KEY|TOKEN|PASSWORD|SECRET/.test(key))delete env[key];
 Object.assign(env,{VANTA_HOME:home,PORT:new URL(origin).port,OLLAMA_BASE:ollama,OPEN_BROWSER:'0',OPENAI_API_KEY:'',VANTA_INFERENCE_SLOTS:'2'});
 if(!packaged)Object.assign(env,{VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath});
 const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';
 for(const pipe of [child.stdout,child.stderr])pipe.on('data',chunk=>{logs+=chunk;});
 const closed=new Promise(resolve=>child.once('close',resolve));
 async function api(route,{method='GET',body,raw,headers={}}={}){const response=await fetch(origin+route,{method,headers:{...(body!==undefined||raw!==undefined?{'content-type':'application/json'}:{}),...headers},body:raw??(body===undefined?undefined:JSON.stringify(body)),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 async function stopRuns(){const state=await api(ROUTE);for(const run of state.data.runs||[])if(['queued','validating','running','stopping','cancelling'].includes(run.status))await api(ROUTE+'/'+run.id+'/stop',{method:'POST',body:{}});}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){try{await stopRuns();await eventually(async()=>!(await api('/api/instance')).data.busy.performanceBenchmarks,()=>logs,5000);const state=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await api('/api/instance/shutdown',{method:'POST',body:{},headers:{authorization:'Bearer '+state.controlToken}});}catch{}
   let timer;try{await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(resolve,4000);})]);}finally{clearTimeout(timer);}
   if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await closed;}
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.equal(path.dirname(root),parent);assert.match(path.basename(root),/^case-[\w]+$/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 await eventually(async()=>{if(child.exitCode!==null||child.signalCode)throw Error(logs);try{return (await api('/api/instance')).status===200;}catch{return false;}},()=>logs,packaged?120000:30000);
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 return {api,home,requests,pending,errors,preferences,mode:value=>{mode=value;},inferences:()=>requests.filter(({route,body})=>route==='/api/chat'||route==='/api/generate'&&Boolean(body.prompt)),logs:()=>logs,packaged};
}

test('benchmark HTTP controls use the real local inference lease, enforce idle operation, and release it on Stop',{timeout:180000},async t=>{
 const f=await fixture(t);
 const payload={model:MODEL,contextTokens:4096,repetitions:1};
 await t.test('passive inventory and assets preserve local data without inference',async()=>{
  const state=await f.api(ROUTE);assert.equal(state.status,200,state.text);assert.deepEqual(state.data.runs,[]);assert.equal(f.inferences().length,0);
  const asset=await f.api('/local-performance-benchmark.js');assert.equal(asset.status,200,asset.text);assert.equal(hash(Buffer.from(asset.text)),hash(await readFile(path.join(source,'public/local-performance-benchmark.js'))));
  assert.ok((await f.api('/')).text.includes('/local-performance-benchmark.js'));assert.equal((await f.api('/api/sessions')).status,200);assert.equal((await f.api('/api/teams')).status,200);
  if(f.packaged){const buildId=(await f.api('/api/instance')).data.buildId;assert.equal(hash(await readFile(path.join(f.home,'.vanta-runtime','run-'+buildId,'tools/local-performance-benchmark.mjs'))),hash(await readFile(path.join(source,'tools/local-performance-benchmark.mjs'))));}
  assert.equal(await readFile(path.join(f.home,'data/model-tuning.json'),'utf8'),f.preferences);
 });
 await t.test('bad requests and cloud models cannot dispatch work',async()=>{
  assert.equal((await f.api(ROUTE,{method:'POST',body:payload,headers:{origin:'https://untrusted.example'}})).status,403);
  assert.equal((await f.api(ROUTE,{method:'POST',raw:'{}',headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await f.api(ROUTE,{method:'POST',raw:'{'})).status,400);
  const remote=await f.api(ROUTE,{method:'POST',body:{...payload,model:REMOTE}});assert.equal(remote.status,400,remote.text);
  const missing=await f.api(ROUTE,{method:'POST',body:{...payload,model:'not-installed:local'}});assert.equal(missing.status,400,missing.text);
  assert.equal(f.inferences().length,0);const reports=(await f.api(ROUTE)).data.runs;assert.ok(reports.every(run=>run.status==='failed'&&run.trials.length===0),'Rejected model validation may retain failed diagnostics, never completed trials');
 });
 await t.test('an active ordinary chat blocks benchmark startup without unloading its model',async()=>{
  const created=await f.api('/api/sessions',{method:'POST',body:{model:MODEL}});assert.equal(created.status,201,created.text);
  const reply=f.api('/api/sessions/'+created.data.session.id+'/messages',{method:'POST',body:{content:'Wait until this fixture is cancelled.',model:MODEL,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{num_ctx:4096,think:false}}});
  try{
   await eventually(()=>f.pending.size===1,()=>f.logs());const calls=f.requests.length,reports=(await f.api(ROUTE)).data.runs.map(run=>run.id);
   const refused=await f.api(ROUTE,{method:'POST',body:payload});assert.equal(refused.status,409,refused.text);assert.deepEqual((await f.api(ROUTE)).data.runs.map(run=>run.id),reports);
   assert.equal(f.requests.slice(calls).some(({route})=>route==='/api/generate'),false,'Rejected benchmark must not unload the active model');
  }finally{const stopped=await f.api('/api/sessions/'+created.data.session.id+'/stop',{method:'POST',body:{}});assert.equal(stopped.status,200,stopped.text);assert.equal((await reply).status,200);}
  await eventually(async()=>!(await f.api('/api/instance')).data.busy.chats&&f.pending.size===0,()=>f.logs());
 });
 await t.test('active benchmark prevents unrelated work and updater shutdown until cancellation settles',async()=>{
  const prior=f.inferences().length;
  const started=await f.api(ROUTE,{method:'POST',body:payload});assert.equal(started.status,201,started.text);const id=started.data.run.id;assert.match(id,/^[a-f0-9-]{36}$/);
  await eventually(()=>f.inferences().length===prior+1,()=>JSON.stringify({state:started.data,errors:f.errors,logs:f.logs()}));
  assert.equal((await f.api('/api/instance')).data.busy.performanceBenchmarks,1);assert.equal(f.pending.size,1);
  const duplicate=await f.api(ROUTE,{method:'POST',body:payload});assert.equal(duplicate.status,409,duplicate.text);
  const chat=await f.api('/api/sessions',{method:'POST',body:{model:MODEL}});assert.equal(chat.status,409,chat.text);
  assert.equal((await f.api('/api/models/default',{method:'POST',body:{model:MODEL}})).status,409);
  const instance=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime/instance.json'),'utf8'));
  const shutdown=await f.api('/api/instance/shutdown',{method:'POST',body:{},headers:{authorization:'Bearer '+instance.controlToken}});assert.equal(shutdown.status,409,shutdown.text);assert.equal(shutdown.data.busy.performanceBenchmarks,1);
  assert.equal((await f.api(ROUTE+'/'+id+'/stop',{method:'POST',raw:'{'})).status,400);assert.equal(f.pending.size,1);
  const stopped=await f.api(ROUTE+'/'+id+'/stop',{method:'POST',body:{}});assert.equal(stopped.status,200,stopped.text);
  await eventually(async()=>{const state=(await f.api(ROUTE)).data;return state.runs.find(run=>run.id===id)?.status==='cancelled';},()=>JSON.stringify(f.errors));
  await eventually(async()=>!(await f.api('/api/instance')).data.busy.performanceBenchmarks&&f.pending.size===0,()=>f.logs());
  assert.equal(f.inferences().length,prior+1,'Stop must abort the current request and prevent later trials');
  assert.equal(await readFile(path.join(f.home,'data/model-tuning.json'),'utf8'),f.preferences,'Benchmark must not apply inferred tuning settings');
 });
 await t.test('ordinary local chat completes after Stop, proving the lease was released',async()=>{
  const prior=f.inferences().length;
  f.mode('complete');const created=await f.api('/api/sessions',{method:'POST',body:{model:MODEL}});assert.equal(created.status,201,created.text);
  const reply=await f.api('/api/sessions/'+created.data.session.id+'/messages',{method:'POST',body:{content:'Reply with BENCHMARK_QUEUE_RELEASED.',model:MODEL,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{num_ctx:4096,think:false}}});assert.equal(reply.status,200,reply.text);
  const events=reply.text.trim().split('\n').map(JSON.parse);assert.ok(events.some(event=>event.type==='done'),reply.text);assert.equal(events.some(event=>event.type==='error'),false,reply.text);assert.match(reply.text,/BENCHMARK_QUEUE_RELEASED/);
  assert.equal(f.inferences().length,prior+1);assert.deepEqual(f.errors,[]);
 });
});
