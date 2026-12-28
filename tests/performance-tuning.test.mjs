import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='qwen3.8:27b',OTHER='qwen3:14b',TIERS=[4096,8192,16384,32768,65536,131072];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const events=text=>text.trim().split('\n').filter(Boolean).map(JSON.parse);
async function freePort(){const s=net.createServer();await new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve));const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
async function until(check,message){for(let i=0;i<300;i++){if(await check())return;await wait(50);}throw Error(message);}

// This worker writes a synthetic 1x1 PNG and fixed metadata. It never calls a
// native UI API, captures a user's desktop, launches an application or injects input.
const syntheticDesktop=String.raw`import json,sys,base64
from pathlib import Path
r=json.load(sys.stdin)
if r.get('action')=='capabilities':v={'available':True,'inputAbiBytes':40}
elif r.get('action')=='snapshot':
    output=Path(r['output']);output.parent.mkdir(parents=True,exist_ok=True)
    data=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=')
    output.write_bytes(data)
    v={'width':1,'height':1,'region':{'left':0,'top':0,'width':1,'height':1},'desktop':{'left':0,'top':0,'width':1,'height':1}}
else:raise RuntimeError('The fixture implements read-only synthetic snapshots only')
print(json.dumps({'ok':True,'result':v}))
`;

async function fixture(t,{plan=()=>null,sleepMs=0}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'vanta-performance-tuning-'));
 for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
 for(const folder of ['public','tools'])await cp(path.join(sourceRoot,folder),path.join(root,folder),{recursive:true});
 await mkdir(path.join(root,'data'),{recursive:true});await mkdir(path.join(root,'projects'),{recursive:true});
 await writeFile(path.join(root,'tools/desktop-worker.py'),syntheticDesktop);
 const calls=[];let inFlight=0,maxInFlight=0;
 const mock=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities:['completion','tools','vision','thinking']},{name:OTHER,capabilities:['completion','tools','thinking']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const part of req)raw+=part;const payload=JSON.parse(raw);
  const toolResults=payload.messages.filter(m=>m.role==='tool').map(m=>{try{return JSON.parse(m.content);}catch{return null;}});
  calls.push(payload);inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);
  try{
   if(sleepMs)await wait(sleepMs);
   const call=await plan({payload,toolResults,calls,root});
   res.setHeader('content-type','application/x-ndjson');
   res.end(JSON.stringify({message:{role:'assistant',content:call?'':'Mock inference completed.',...(call?{tool_calls:[call]}:{})},done:true,prompt_eval_count:32,eval_count:8,eval_duration:1000000,total_duration:2000000})+'\n');
  }catch(error){res.end(JSON.stringify({error:error.message})+'\n');}
  finally{inFlight--;}
 });
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
 const port=await freePort(),base='http://127.0.0.1:'+port;
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(port),OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:'',VANTA_INFERENCE_SLOTS:'1',VANTA_TEAM_PARALLEL:'1',VANTA_HEARTBEAT_MS:'50'};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_DESKTOP_WORKER','VANTA_CLOUDFLARE_TEST_BASE','VANTA_OPENAI_TEST_BASE'])delete env[key];
 const app=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';app.stdout.on('data',d=>logs+=d);app.stderr.on('data',d=>logs+=d);
 t.after(async()=>{
  if(app.exitCode===null&&!app.signalCode){app.kill('SIGTERM');await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(3000)]);}
  mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
  assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('vanta-performance-tuning-'));
  await rm(root,{recursive:true,force:true});
 });
 async function api(route,method='GET',body){const response=await fetch(base+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 await until(async()=>{if(app.exitCode!==null||app.signalCode)throw Error(logs);try{return (await api('/api/teams')).status===200;}catch{return false;}},'Performance fixture did not start. '+logs);
 async function chat(content='Give a concise greeting.',extra={}){
  const {expectCompleted=true,...settings}=extra;
  const made=await api('/api/sessions','POST',{model:MODEL});assert.equal(made.status,201,made.text);
  const response=await api('/api/sessions/'+made.data.session.id+'/messages','POST',{content,model:MODEL,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{num_ctx:'auto',num_thread:'auto',think:false},...settings});assert.equal(response.status,200,response.text);
  const result=events(response.text),done=result.findLast(e=>e.type==='done');assert.ok(done,response.text);if(expectCompleted)assert.equal(done.message.responseState,'completed',response.text);
  return {done,events:result};
 }
 async function calibrate({match=true,model=MODEL,num_thread=8,num_batch=512}={}){
  const status=await api('/api/status');assert.equal(status.status,200,status.text);const fingerprint=status.data.performance.hardwareFingerprint;assert.equal(typeof fingerprint,'string');assert.match(fingerprint,/^[a-f0-9]{64}$/i);
  const data={schema:1,hardwareFingerprint:match?fingerprint:'0'.repeat(64),models:{[model]:{num_thread,num_batch,measuredAt:'2026-11-07T23:00:00.000Z',summary:'Isolated fixture measurements'}}};
  await writeFile(path.join(root,'data/model-tuning.json'),JSON.stringify(data));
  return (await api('/api/status')).data.performance.tuning;
 }
 return {root,api,chat,calibrate,calls,max:()=>maxInFlight,logs:()=>logs};
}
const tool=(name,args={})=>({function:{name,arguments:args}});

test('default adaptive context keeps a short plain chat small with output space and reports unconfigured tuning truthfully',async t=>{
 const f=await fixture(t);const status=await f.api('/api/status');assert.equal(status.status,200,status.text);
 const tuning=status.data.performance.tuning;assert.equal(tuning.available,false);assert.equal(tuning.hardwareMatched,false);assert.deepEqual(tuning.models,{});assert.deepEqual(tuning.context,{default:4096,agentMin:16384,max:131072});
 await f.chat();const sent=f.calls.at(-1);assert.equal(sent.options.num_ctx,8192);assert.equal(sent.model,MODEL);assert.equal('num_gpu' in sent.options,false);
 assert.ok(Object.keys(sent).every(key=>!key.startsWith('_')),'Internal tuning metadata must not reach Ollama.');
});

test('Auto context includes tool instructions and preserves an oversized unique user request without dispatch',async t=>{
 const f=await fixture(t);await f.chat('Inspect the available tools and answer briefly.',{agent:true,systemInstructions:'Use a single agent for this request.'});
 assert.ok(f.calls.at(-1).tools?.length);assert.ok(f.calls.at(-1).options.num_ctx>=16384);
 const content='Explain the following synthetic document.\n'+('The sample service stores normalized events and validates each input before use.\n'.repeat(1100)),before=f.calls.length;
 const result=await f.chat(content,{expectCompleted:false});assert.equal(result.done.complete,false);assert.equal(result.done.message.errorCode,'MODEL_CONTEXT_BUDGET');assert.equal(f.calls.length,before,'The over-budget request must never be dispatched or silently truncated.');
 assert.equal(result.done.message.workProgress.status,'blocked');const checkpoint=JSON.parse(await readFile(path.join(f.root,result.done.message.workProgress.checkpointPath),'utf8'));assert.ok(checkpoint.messages.some(message=>message.role==='user'&&message.content===content.trim()));
});

test('Auto context archives a large tool read before resuming inside the allocation ceiling',async t=>{
 const f=await fixture(t,{plan:({toolResults})=>!toolResults.length?tool('file_read',{file:'large.txt'}):toolResults.length===1?tool('file_list',{path:''}):null});
 await writeFile(path.join(f.root,'projects/large.txt'),'Synthetic test data: independent event records with descriptive fields.\n'.repeat(1500));
 const result=await f.chat('Inspect the synthetic fixture text and summarize it.',{agent:true,computer:true,systemInstructions:'Use a single agent for this request.'});
 assert.equal(f.calls.length,3);const contexts=f.calls.map(c=>c.options.num_ctx);assert.ok(contexts.every(n=>TIERS.includes(n)&&n<=32768));assert.ok(contexts[0]>=16384);
 assert.equal(result.done.message.workProgress.reason,'MODEL_CONTEXT_BUDGET');assert.ok(f.calls[1].messages.some(m=>m.role==='system'&&m.content.includes('LOCAL_CONTEXT_REPLAN')));
 const checkpoint=JSON.parse(await readFile(path.join(f.root,result.done.message.workProgress.checkpointPath),'utf8'));assert.ok(checkpoint.messages.some(m=>m.role==='tool'&&m.content.includes('Synthetic test data')),'The full evidence must be saved before an inference archive receipt replaces it.');assert.equal(result.done.message.actions.filter(action=>action.tool==='file_read'&&action.success).length,1,'Context recovery must not repeat the completed read.');
});

test('manual numeric context, thread, batch, GPU, thinking and keep-alive choices survive tuning',async t=>{
 const f=await fixture(t);await f.calibrate();
 await f.chat('Confirm the explicit configuration.',{keep_alive:-1,options:{num_ctx:8192,num_thread:12,num_batch:256,num_gpu:0,temperature:0.25,think:true}});
 const sent=f.calls.at(-1);assert.equal(sent.options.num_ctx,8192);assert.equal(sent.options.num_thread,12);assert.equal(sent.options.num_batch,256);assert.equal(sent.options.num_gpu,0);assert.equal(sent.options.temperature,0.25);assert.equal(sent.keep_alive,-1);assert.equal(sent.think,true);
 await f.chat('Inspect without enlarging my explicitly selected context.',{agent:true,computer:true,systemInstructions:'Use a single agent for this request.',options:{num_ctx:4096,num_thread:16,num_gpu:16,think:false}});
 assert.equal(f.calls.at(-1).options.num_ctx,4096);assert.equal(f.calls.at(-1).options.num_thread,16);assert.equal(f.calls.at(-1).options.num_gpu,16);
 await f.chat('Use my deliberate CPU-only configuration.',{options:{num_ctx:8192,num_thread:'auto',num_gpu:0,think:false}});
 const status=await f.api('/api/status'),cpuOnly=f.calls.at(-1);assert.equal(cpuOnly.options.num_gpu,0);assert.equal(cpuOnly.options.num_thread,status.data.performance.profiles['rtx-4k'].num_thread);assert.equal('num_batch' in cpuOnly.options,false,'GPU/RAM calibration must not be applied to an explicit CPU-only choice.');
});

test('measured Auto CPU/batch defaults match exact model and hardware rather than every model',async t=>{
 const f=await fixture(t),tuning=await f.calibrate();assert.equal(tuning.available,true);assert.equal(tuning.hardwareMatched,true);assert.equal(tuning.models[MODEL].num_thread,8);
 await f.chat();assert.equal(f.calls.at(-1).options.num_thread,8);assert.equal(f.calls.at(-1).options.num_batch,512);assert.equal('num_gpu' in f.calls.at(-1).options,false);
 await f.chat('Confirm the other model configuration.',{model:OTHER});const status=await f.api('/api/status');assert.equal(f.calls.at(-1).options.num_thread,status.data.performance.profiles['rtx-4k'].num_thread);
});

test('a calibration for another machine is reported but not applied',async t=>{
 const f=await fixture(t),tuning=await f.calibrate({match:false});assert.equal(tuning.available,true);assert.equal(tuning.hardwareMatched,false);assert.deepEqual(tuning.models,{});
 await f.chat();const status=await f.api('/api/status');assert.equal(f.calls.at(-1).options.num_thread,status.data.performance.profiles['rtx-4k'].num_thread);
 assert.equal('num_batch' in f.calls.at(-1).options,false);
});

test('chat and all six team roles use the same calibrated model settings while manual profiles remain available',async t=>{
 const f=await fixture(t);await f.calibrate();await f.chat();const chat=f.calls.at(-1);
 const created=await f.api('/api/teams','POST',{type:'project',project:'performance-team',objective:'Build the requested project and report actual results.',model:MODEL,run:false,web:false,computer:false,publish:false,profile:'rtx-8k',options:{num_ctx:'auto',num_thread:'auto',think:false}});assert.equal(created.status,201,created.text);
 const id=created.data.task.id;let task;await until(async()=>{task=(await f.api('/api/teams/'+id)).data.task;return !['queued','running'].includes(task.status);},'Team did not finish: '+f.logs());
 assert.equal(task.steps.length,6);assert.ok(task.steps.every(s=>s.status==='completed'));
 const roles=f.calls.filter(c=>c.messages.some(m=>m.role==='system'&&/Your role is/.test(m.content)));assert.equal(roles.length,6);for(const call of roles){assert.equal(call.options.num_thread,chat.options.num_thread);assert.equal(call.options.num_batch,chat.options.num_batch);assert.ok(TIERS.includes(call.options.num_ctx));assert.ok(Object.keys(call).every(key=>!key.startsWith('_')));}
 await f.chat('Keep the explicit large-model profile.',{profile:'ram-70b',options:{num_ctx:32768,think:false}});assert.equal(f.calls.at(-1).options.num_thread,32);assert.equal(f.calls.at(-1).options.num_ctx,32768);
});

test('automatic tuning preserves the single local inference slot',async t=>{
 const f=await fixture(t,{sleepMs:150});await f.calibrate();await Promise.all(Array.from({length:4},()=>f.chat()));assert.equal(f.max(),1);
 const status=await f.api('/api/status');assert.equal(status.data.performance.inference.max,1);assert.equal(status.data.performance.inference.active,0);assert.equal(status.data.performance.inference.waiting,0);
});

test('Auto context retains actual tool screenshot evidence and stops before overflowing its image budget',{skip:process.platform!=='win32'?'Synthetic Windows worker contract required':false},async t=>{
 // Tool schemas and system guidance also consume context, so the number of
 // screenshots that fit is not a fixed six. Drive beyond the image ceiling
 // and verify the actual boundary and retained evidence instead.
 const requestedSnapshots=20,f=await fixture(t,{plan:({toolResults})=>toolResults.length<requestedSnapshots?tool('desktop_snapshot'):null});
 const result=await f.chat('Inspect the synthetic test screenshots and summarize what is visible.',{agent:true,computer:true,systemInstructions:'Use a single agent for this request.',expectCompleted:false});
 assert.equal(result.done.complete,false);assert.equal(result.done.message.errorCode,'MODEL_CONTEXT_BUDGET');
 const snapshots=result.done.message.actions.filter(action=>action.tool==='desktop_snapshot'&&action.success);assert.ok(snapshots.length>1&&snapshots.length<requestedSnapshots,'The test must reach the context boundary after accumulating real synthetic screenshots.');assert.equal(f.calls.length,snapshots.length,'Do not dispatch another model request after its protected image evidence exceeds the budget.');
 const checkpoint=JSON.parse(await readFile(path.join(f.root,result.done.message.workProgress.checkpointPath),'utf8')),images=messages=>messages.flatMap(message=>message.images||[]),savedImages=images(checkpoint.messages);
 const expectedImage='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=';
 assert.deepEqual(savedImages,Array(snapshots.length).fill(expectedImage),'Every completed screenshot must retain the exact synthetic worker PNG, not a placeholder, path or summary.');
 const estimatedInput=request=>Math.ceil((request.messages.reduce((sum,message)=>sum+JSON.stringify({...message,images:undefined}).length,0)+JSON.stringify(request.tools||[]).length+JSON.stringify(request.format||'').length)/3)+images(request.messages).length*2048;
 for(const [index,call] of f.calls.entries()){
  assert.ok(TIERS.includes(call.options.num_ctx)&&call.options.num_ctx<=32768);assert.deepEqual(images(call.messages),savedImages.slice(0,index),'Each fitting request must carry all prior screenshot image arrays.');
  assert.ok(estimatedInput(call)+4096<=call.options.num_ctx,'Dispatched input and reserved generation must fit the allocated context.');
 }
 assert.ok(estimatedInput(checkpoint)+4096>32768,'The saved request must actually exceed the automatic ceiling, not stop at an arbitrary screenshot count.');
});
