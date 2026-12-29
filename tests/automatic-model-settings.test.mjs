import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QWEN='qwen3.8:27b',SMALL='qwen3.5:4b',MID='small-window:latest',LARGE='qwen2.5:72b',CLOUD='kimi-k3.1-pro:cloud',UNKNOWN='unknown-local:latest';
const DIGEST='a'.repeat(64),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const parseEvents=text=>text.trim().split('\n').filter(Boolean).map(JSON.parse);
const models=[
 {name:QWEN,digest:DIGEST,size:17741872154,details:{family:'qwen35',parameter_size:'27.3B',quantization_level:'Q4_K_M'},capabilities:['completion','vision','thinking','tools']},
 {name:SMALL,digest:'b'.repeat(64),size:3324173934,details:{family:'qwen35',parameter_size:'4.0B',quantization_level:'Q4_K_M'},capabilities:['completion','vision','thinking','tools']},
 {name:LARGE,digest:'c'.repeat(64),size:44500000000,details:{family:'qwen2',parameter_size:'72B',quantization_level:'Q4_K_M'},capabilities:['completion','tools']},
 {name:CLOUD,digest:'d'.repeat(64),size:320,remote_host:'https://ollama.com',remote_model:'kimi-k3.1-pro',capabilities:['completion','vision','thinking','tools']},
 {name:UNKNOWN,digest:'e'.repeat(64),size:0,capabilities:['completion']},
 {name:MID,digest:'1'.repeat(64),size:1400000000,details:{family:'smallwindow',parameter_size:'1B'},capabilities:['completion','tools']},
];
const shows={
 [QWEN]:{details:models[0].details,capabilities:models[0].capabilities,model_info:{'general.architecture':'qwen35','qwen35.context_length':262144,'general.parameter_count':27320697856}},
 [SMALL]:{details:models[1].details,capabilities:models[1].capabilities,model_info:{'general.architecture':'qwen35','qwen35.context_length':8192,'general.parameter_count':4000000000}},
 [LARGE]:{details:models[2].details,capabilities:models[2].capabilities,model_info:{'general.architecture':'qwen2','qwen2.context_length':32768,'general.parameter_count':72000000000}},
 [UNKNOWN]:{model_info:{},capabilities:['completion']},
 [MID]:{details:models[5].details,capabilities:models[5].capabilities,model_info:{'general.architecture':'smallwindow','smallwindow.context_length':6144,'clip.context_length':1024}},
};
async function freePort(){const s=net.createServer();await new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve));const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
async function until(check,message){for(let i=0;i<300;i++){if(await check())return;await wait(50);}throw Error(message);}
async function fixture(t,{delayMs=0,failRoleOnce=null}={}){
 const advertisedModels=structuredClone(models),metadata=structuredClone(shows);
 const home=await mkdtemp(path.join(os.tmpdir(),'vanta-auto-model-settings-'));
 for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,file),path.join(home,file));
 for(const folder of ['public','tools'])await cp(path.join(source,folder),path.join(home,folder),{recursive:true});
 await mkdir(path.join(home,'data'),{recursive:true});await mkdir(path.join(home,'projects'),{recursive:true});
 const calls=[],requests=[],showCalls=[];let active=0,maximum=0;
 const mock=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');requests.push({method:req.method,url:req.url});
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:advertisedModels}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/version')return res.end('{"version":"0.40.15"}');
  let text='';for await(const part of req)text+=part;const body=text?JSON.parse(text):{};
  if(req.url==='/api/show'){const model=body.model||body.name;showCalls.push(model);if(metadata[model])return res.end(JSON.stringify(metadata[model]));res.statusCode=404;return res.end('{"error":"Unknown fixture model metadata"}');}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{"error":"No fixture endpoint"}');}
  calls.push(body);active++;maximum=Math.max(maximum,active);
  try{if(delayMs)await wait(delayMs);res.setHeader('content-type','application/x-ndjson');const role=body.messages.find(message=>message.role==='system')?.content.match(/Your role is ([^.]+)\./)?.[1];if(failRoleOnce&&role===failRoleOnce){failRoleOnce=null;res.end(JSON.stringify({error:'Deliberate isolated Review inference failure for retry verification.'})+'\n');return;}res.end(JSON.stringify({message:{role:'assistant',content:'Isolated model settings check complete.'},done:true,prompt_eval_count:32,eval_count:8,eval_duration:1000000,total_duration:2000000})+'\n');}finally{active--;}
 });
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));const port=await freePort(),base='http://127.0.0.1:'+port;
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(port),OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:'',VANTA_INFERENCE_SLOTS:'1',VANTA_TEAM_PARALLEL:'1',VANTA_HEARTBEAT_MS:'50'};
 for(const name of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE','VANTA_CLOUDFLARE_TEST_BASE'])delete env[name];
 const child=spawn(process.execPath,[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='';child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);
 t.after(async()=>{if(child.exitCode===null&&!child.signalCode){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3000)]);}mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));assert.equal(path.dirname(path.resolve(home)),path.resolve(os.tmpdir()));assert.ok(path.basename(home).startsWith('vanta-auto-model-settings-'));await rm(home,{recursive:true,force:true});});
 async function api(route,method='GET',body){const response=await fetch(base+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 await until(async()=>{if(child.exitCode!==null||child.signalCode)throw Error(log);try{return (await api('/api/teams')).status===200;}catch{return false;}},'Automatic-model fixture did not start. '+log);
 async function chat({model=QWEN,performance_mode='auto',legacy=false,content='Give a short greeting.',options={},sessionId,expectCompleted=true,...extra}={}){
  const id=sessionId||(await api('/api/sessions','POST',{model})).data.session.id;
  const body={content,model,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:model===CLOUD?'auto':'local',...extra,options:{think:false,...options}};
  if(!legacy&&performance_mode!==undefined)body.performance_mode=performance_mode;
  const response=await api('/api/sessions/'+id+'/messages','POST',body);assert.equal(response.status,200,response.text);const events=parseEvents(response.text),done=events.findLast(e=>e.type==='done');assert.ok(done,response.text);if(expectCompleted)assert.equal(done.message.responseState,'completed',response.text);return {id,done,events};
 }
 async function calibrate({match=true,digest=DIGEST}={}){const status=await api('/api/status');assert.equal(status.status,200,status.text);await writeFile(path.join(home,'data/model-tuning.json'),JSON.stringify({schema:1,hardwareFingerprint:match?status.data.performance.hardwareFingerprint:'0'.repeat(64),models:{[QWEN]:{num_thread:8,num_batch:512,modelDigest:digest,measuredAt:'2026-11-07T00:00:00Z'}}}));return (await api('/api/status')).data;}
 return {home,api,chat,calibrate,calls,requests,showCalls,models:advertisedModels,metadata,max:()=>maximum,logs:()=>log};
}

test('automatic hardware preserves explicit numeric context, thinking and temperature while selecting CPU and GPU settings',async t=>{
 const f=await fixture(t);await f.calibrate();
 const result=await f.chat({options:{num_ctx:131072,num_thread:32,num_gpu:0,num_batch:2048,temperature:0.35,think:true},keep_alive:-1});
 const sent=f.calls.at(-1);assert.equal(sent.model,QWEN);assert.equal(sent.options.num_thread,8);assert.equal(sent.options.num_batch,512);assert.equal(sent.options.num_ctx,131072);assert.equal('num_gpu' in sent.options,false);assert.equal(sent.think,true);assert.equal(sent.options.temperature,0.35);assert.equal(sent.keep_alive,'1h');
 assert.equal(result.done.message.inferencePerformance.contextMode,'manual');assert.equal(result.done.message.inferencePerformance.contextPreference,131072);assert.ok(Object.keys(sent).every(k=>!k.startsWith('_')));assert.equal('performance_mode' in sent,false);
});

test('explicit manual mode and legacy API callers preserve deliberate numeric overrides',async t=>{
 const f=await fixture(t);await f.calibrate();
 for(const mode of [{performance_mode:'manual'},{legacy:true}]){await f.chat({...mode,options:{num_ctx:65536,num_thread:12,num_gpu:16,num_batch:256,think:true},keep_alive:-1});const sent=f.calls.at(-1);assert.equal(sent.options.num_ctx,65536);assert.equal(sent.options.num_thread,12);assert.equal(sent.options.num_gpu,16);assert.equal(sent.options.num_batch,256);assert.equal(sent.keep_alive,-1);assert.equal(sent.think,true);}
});

test('chat defaults to task-sized adaptive context while maximum, Auto fit, numeric and explicit profiles remain available',async t=>{
 const f=await fixture(t);
 const first=await f.chat(),inference=first.done.message.inferencePerformance,sent=f.calls.at(-1);
 assert.equal(sent.options.num_ctx,8192);assert.equal(inference.contextMode,'adaptive');assert.equal(inference.contextPreference,'adaptive');assert.equal(inference.modelContextLimit,262144);assert.equal(inference.context,8192);assert.equal(inference.reservedOutputTokens,4096);assert.ok(inference.estimatedInputTokens+inference.reservedOutputTokens<=inference.context);assert.ok(sent.options.num_predict>0&&sent.options.num_predict<=inference.context-inference.estimatedInputTokens,'Adaptive output segments must fit beside the retained prompt.');
 const legacy=await f.chat({legacy:true});assert.equal(f.calls.at(-1).options.num_ctx,8192);assert.equal(legacy.done.message.inferencePerformance.contextMode,'adaptive');
 const hardware=await f.chat({performance_mode:'manual',options:{num_thread:12}});assert.equal(f.calls.at(-1).options.num_ctx,8192);assert.equal(f.calls.at(-1).options.num_thread,12);assert.equal(hardware.done.message.inferencePerformance.contextMode,'adaptive');
 const fit=await f.chat({options:{num_ctx:'auto'}}),fitInference=fit.done.message.inferencePerformance;assert.equal(f.calls.at(-1).options.num_ctx,8192);assert.equal(fitInference.contextMode,'auto');assert.equal(fitInference.reservedOutputTokens,1024);assert.ok(fitInference.estimatedInputTokens+fitInference.reservedOutputTokens>4096,'The current system prompt and output reserve do not fit the old 4K expectation.');assert.ok(fitInference.estimatedInputTokens+fitInference.reservedOutputTokens<=8192);assert.equal(fitInference.contextLimit,fitInference.autoContextLimit);
 const maximum=await f.chat({options:{num_ctx:'max'}});assert.equal(f.calls.at(-1).options.num_ctx,262144);assert.equal(f.calls.at(-1).options.num_predict,-1);assert.equal(maximum.done.message.inferencePerformance.contextMode,'max');assert.equal(maximum.done.message.inferencePerformance.contextDecision,'model-maximum');
 const numeric=await f.chat({options:{num_ctx:262144}});assert.equal(f.calls.at(-1).options.num_ctx,262144);assert.equal(numeric.done.message.inferencePerformance.contextMode,'manual');
 const profile=await f.chat({performance_mode:'manual',profile:'rtx-8k'});assert.equal(f.calls.at(-1).options.num_ctx,8192);assert.equal(profile.done.message.inferencePerformance.contextPreference,8192);
 const profileMaximum=await f.chat({performance_mode:'manual',profile:'rtx-8k',options:{num_ctx:'max'}});assert.equal(f.calls.at(-1).options.num_ctx,262144);assert.equal(profileMaximum.done.message.inferencePerformance.contextMode,'max');
 const unknown=await f.chat({model:UNKNOWN});assert.equal(unknown.done.message.inferencePerformance.contextMode,'adaptive');assert.equal(unknown.done.message.inferencePerformance.contextFallback,'model-context-unavailable');assert.equal(unknown.done.message.inferencePerformance.contextLimitKnown,false);
 const unknownMaximum=await f.chat({model:UNKNOWN,options:{num_ctx:'max'}}),fallback=unknownMaximum.done.message.inferencePerformance;assert.equal(fallback.contextMode,'max');assert.equal(fallback.contextFallback,'model-context-unavailable');assert.equal(fallback.contextDecision,'maximum-unavailable-adaptive-fallback');assert.equal(fallback.contextLimitKnown,false);assert.equal(f.calls.at(-1).options.num_ctx,8192);assert.ok(fallback.estimatedInputTokens+fallback.reservedOutputTokens>4096);assert.ok(fallback.estimatedInputTokens+fallback.reservedOutputTokens<=fallback.context);assert.equal(fallback.modelContextLimit,null);
});

test('a changed model digest refreshes nonstandard maximum context and reports numeric model-cap adjustments',async t=>{
 const f=await fixture(t),first=await f.chat({options:{num_ctx:'max'}});assert.equal(f.calls.at(-1).options.num_ctx,262144);const reads=f.showCalls.length;
 f.models.find(model=>model.name===QWEN).digest='f'.repeat(64);f.metadata[QWEN].model_info['qwen35.context_length']=393216;await f.api('/api/status');
 const maximum=await f.chat({sessionId:first.id,options:{num_ctx:'max'}});assert.equal(f.calls.at(-1).options.num_ctx,393216);assert.equal(maximum.done.message.inferencePerformance.contextMode,'max');assert.equal(maximum.done.message.inferencePerformance.modelContextLimit,393216);assert.ok(f.showCalls.length>reads);
 const manual=await f.chat({options:{num_ctx:524288}});assert.equal(f.calls.at(-1).options.num_ctx,393216);assert.equal(manual.done.message.inferencePerformance.contextPreference,524288);assert.equal(manual.done.message.inferencePerformance.contextDecision,'manual-model-limit');
});

test('switching models does not carry Qwen calibration or stale manual offload into other automatic models',async t=>{
 const f=await fixture(t);await f.calibrate();const first=await f.chat();assert.equal(f.calls.at(-1).options.num_thread,8);
 await f.chat({model:SMALL,sessionId:first.id,options:{num_ctx:131072,num_thread:32,num_gpu:0}});const small=f.calls.at(-1);assert.equal(small.model,SMALL);assert.equal('num_gpu' in small.options,false);assert.ok(small.options.num_ctx<=8192);assert.equal('num_thread' in small.options,false);assert.equal('num_batch' in small.options,false);
 await f.chat({model:LARGE,sessionId:first.id,options:{num_ctx:131072,num_thread:32,num_gpu:0}});const large=f.calls.at(-1);assert.equal(large.model,LARGE);assert.equal('num_gpu' in large.options,false);assert.ok(large.options.num_ctx<=32768);
 await f.chat({model:QWEN,sessionId:first.id});assert.equal(f.calls.at(-1).options.num_thread,8);
 assert.ok(f.requests.every(r=>['/api/tags','/api/ps','/api/show','/api/chat','/api/version'].includes(r.url)),'Switches must not download models, issue keep_alive:0, or invoke another endpoint.');
 assert.ok(f.calls.every(call=>call.keep_alive!==0));
});

test('automatic context refuses tool schemas that exceed the advertised smaller model window before inference',async t=>{
 const f=await fixture(t);
 for(const [model,limit] of [[SMALL,8192],[MID,6144]]){
  const result=await f.chat({model,agent:true,systemInstructions:'Use a single agent for this request.',content:'Inspect the available tools and explain what you can do.',expectCompleted:false});
  assert.equal(result.done.complete,false);assert.equal(result.done.message.errorCode,'MODEL_CONTEXT_BUDGET');assert.equal(result.done.message.inferencePerformance.contextEstimateExceedsLimit,true);assert.equal(result.done.message.inferencePerformance.contextLimit,limit);assert.equal(result.done.message.inferencePerformance.dispatched,false);
 }
 assert.equal(f.calls.length,0,'An oversized tool catalog must not rely on runtime truncation.');
});

test('the automatic inventory distinguishes measured, estimated and provider-managed settings without inventing an optimum',async t=>{
 const f=await fixture(t);await f.calibrate();await f.chat({model:QWEN});await f.chat({model:SMALL});await f.chat({model:UNKNOWN});
 const status=await f.api('/api/status');assert.equal(status.data.performance.defaultMode,'auto');const automatic=status.data.performance.automatic.models;
 assert.equal(automatic[QWEN].source,'measured');assert.equal(automatic[QWEN].num_thread,8);assert.equal(automatic[QWEN].contextLimitKnown,true);assert.equal(automatic[QWEN].modelContextLimit,262144);assert.ok([16384,32768,65536].includes(automatic[QWEN].autoContextLimit));assert.equal(automatic[QWEN].contextLimit,262144);assert.equal(automatic[QWEN].contextMode,'adaptive');assert.equal(status.data.performance.defaultContextMode,'adaptive');assert.match(status.data.performance.ollamaInstructions,/defaults to adaptive/);
 assert.equal(automatic[SMALL].source,'estimated');assert.equal('num_thread' in automatic[SMALL],false);assert.equal(automatic[SMALL].contextLimit,8192);assert.equal(automatic[SMALL].gpu,'auto');
 assert.equal(automatic[UNKNOWN].source,'estimated');assert.equal(automatic[UNKNOWN].contextLimitKnown,false);assert.ok([16384,32768].includes(automatic[UNKNOWN].contextLimit));assert.equal(automatic[UNKNOWN].modelContextLimit,null);assert.equal(automatic[UNKNOWN].metadataStatus,'unknown');assert.equal(automatic[UNKNOWN].contextMode,'adaptive');assert.equal(automatic[UNKNOWN].contextFallback,'model-context-unavailable');assert.match(automatic[UNKNOWN].contextSummary,/Sizes context to each request/);assert.equal('num_thread' in automatic[UNKNOWN],false);
 assert.equal(automatic[CLOUD].source,'provider-managed');assert.equal(automatic[CLOUD].provider,'ollama-cloud');assert.equal('num_thread' in automatic[CLOUD],false);assert.equal('gpu' in automatic[CLOUD],false);
});

test('oversized unique user input reports a context recovery requirement without dispatch or text loss',async t=>{
 const f=await fixture(t),content='Preserve this complete user-provided document.\n'+'a'.repeat(90000);
 const result=await f.chat({model:SMALL,content,expectCompleted:false});
 assert.equal(result.done.complete,false);assert.equal(result.done.message.errorCode,'MODEL_CONTEXT_BUDGET');assert.equal(f.calls.length,0);
 assert.ok(result.done.message.inferencePerformance.estimatedInputTokens>8192);assert.equal(result.done.message.inferencePerformance.contextLimitKnown,true);
 const saved=(await f.api('/api/sessions/'+result.id)).data.session;assert.equal(saved.messages.find(message=>message.role==='user').content,content);
});

test('metadata is cached when switching back to a model rather than loading or downloading it',async t=>{
 const f=await fixture(t);await f.chat({model:SMALL});const afterFirst=f.showCalls.filter(m=>m===SMALL).length;assert.ok(afterFirst>=1,'Context metadata must come from the selected runtime model.');
 await f.chat({model:LARGE});await f.chat({model:SMALL});await f.api('/api/status');assert.equal(f.showCalls.filter(m=>m===SMALL).length,afterFirst);
 assert.equal(f.requests.some(r=>/pull|create|delete|generate/.test(r.url)),false);
});

test('cloud models use provider-managed inference without local hardware fields or a silent model switch',async t=>{
 const f=await fixture(t);await f.chat({model:CLOUD,options:{num_ctx:131072,num_thread:32,num_gpu:0,num_batch:2048,temperature:0.2}});
 const sent=f.calls.at(-1);assert.equal(sent.model,CLOUD);for(const key of ['num_ctx','num_thread','num_gpu','num_batch'])assert.equal(key in sent.options,false,key+' must not be imposed on a cloud provider.');assert.equal(sent.options.temperature,0.2);
});

test('a changed model digest or different hardware cannot be described as measured Qwen tuning',async t=>{
 const f=await fixture(t);let status=await f.calibrate({digest:'f'.repeat(64)});let reply=await f.chat();assert.equal(reply.done.message.inferencePerformance.calibrated,false,'Stale model measurements must not be labeled as active measured tuning.');
 status=await f.calibrate({match:false});reply=await f.chat();assert.equal(status.performance.tuning.hardwareMatched,false);assert.equal(reply.done.message.inferencePerformance.calibrated,false);
});

test('adaptive context defaults and automatic hardware are inherited by all six roles',async t=>{
 const f=await fixture(t);await f.calibrate();
 const made=await f.api('/api/teams','POST',{type:'project',project:'automatic-model-team',objective:'Build the requested local project and report actual checks.',model:QWEN,performance_mode:'auto',profile:'ram-70b',run:false,web:false,computer:false,publish:false,options:{num_thread:32,num_gpu:0,num_batch:2048,think:false}});assert.equal(made.status,201,made.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+made.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Automatic team did not finish. '+f.logs());
 assert.equal(task.steps.length,6);assert.ok(task.steps.every(s=>s.status==='completed'));
 assert.equal(task.performance.contextPreference,'adaptive');assert.equal(task.performance.contextMode,'adaptive');assertAutomaticRoleRequests(f.calls,{adaptiveSteps:task.steps});
 for(const call of f.calls){const system=call.messages.find(message=>message.role==='system')?.content||'';if(/Your role is/.test(system)&&!/Your role is Orchestrator\./.test(system)){assert.match(system,/context preference adaptive; model-reported maximum 262144 tokens; actual context is selected for each inference/);assert.doesNotMatch(system,/; context 4096;/);}}
});

async function finishedTask(f,id){let task;await until(async()=>{task=(await f.api('/api/teams/'+id)).data.task;return !['queued','running'].includes(task.status);},'Retry fixture team did not finish. '+f.logs());return task;}
function assertAutomaticRoleRequests(calls,{context=262144,adaptiveSteps=null}={}){
 const roles=calls.filter(call=>call.messages.some(message=>message.role==='system'&&/Your role is/.test(message.content)));assert.equal(roles.length,6);
 for(const [index,call] of roles.entries()){
  assert.equal(call.model,QWEN);assert.equal(call.options.num_thread,8);assert.equal(call.options.num_batch,512);assert.equal('num_gpu' in call.options,false);assert.equal(call.keep_alive,'1h');assert.equal(call.think,false);assert.ok(Object.keys(call).every(key=>!key.startsWith('_')));
  const planner=call.messages.some(message=>message.role==='system'&&/Your role is Orchestrator\./.test(message.content));
  if(adaptiveSteps){const inference=adaptiveSteps[index].inferencePerformance;assert.equal(inference.contextMode,'adaptive');assert.equal(inference.contextPreference,'adaptive');assert.equal(inference.modelContextLimit,262144);assert.equal(call.options.num_ctx,inference.context);assert.ok([16384,32768,65536,131072].includes(call.options.num_ctx),'Small tool-enabled fixtures must use a bounded adaptive tier below the model maximum.');assert.ok(inference.estimatedInputTokens+inference.reservedOutputTokens<=inference.context);assert.ok(call.options.num_predict>0&&call.options.num_predict<=inference.context-inference.estimatedInputTokens);}
  else assert.equal(call.options.num_ctx,context);
  if(planner){assert.equal(call.options.num_predict,1536,'Brief planning has a finite handoff budget even when task tools are available.');assert.ok(call.tools?.some(tool=>tool.function.name==='site_read'),'Tool-enabled Planning retains task capabilities under automatic hardware settings');}
  else if(!adaptiveSteps)assert.equal(call.options.num_predict,-1,'Explicit maximum/numeric contexts retain unrestricted non-planning generation.');
 }
}

test('retrying a failed old Manual task with explicit Auto discards its stale hardware settings',async t=>{
 const f=await fixture(t,{failRoleOnce:'Review agent'});await f.calibrate();
 const made=await f.api('/api/teams','POST',{type:'project',project:'manual-retry-team',objective:'Build the requested local project and report its actual checks.',model:QWEN,performance_mode:'manual',profile:'ram-70b',run:false,web:false,computer:false,publish:false,keep_alive:-1,options:{num_ctx:131072,num_thread:32,num_gpu:0,num_batch:2048,think:false}});assert.equal(made.status,201,made.text);
 const original=await finishedTask(f,made.data.task.id);assert.equal(original.status,'failed');assert.equal(original.performance.mode,'manual');assert.equal(original.performance.options.num_ctx,131072);assert.equal(original.performance.options.num_thread,32);assert.equal(original.performance.options.num_gpu,0);assert.equal(original.steps.find(step=>step.id==='reviewer').status,'failed');
 const before=f.calls.length,retried=await f.api('/api/teams/'+original.id+'/retry','POST',{performance_mode:'auto'});assert.equal(retried.status,201,retried.text);assert.notEqual(retried.data.task.id,original.id);assert.equal(retried.data.task.model,QWEN);assert.equal(retried.data.task.project,original.project);
 const current=await finishedTask(f,retried.data.task.id);assert.equal(current.performance.mode,'auto');assert.equal(current.performance.autoContext,false);assert.equal(current.performance.contextPreference,131072);assert.equal(current.status,'completed');assert.ok(current.steps.every(step=>step.status==='completed'));assertAutomaticRoleRequests(f.calls.slice(before),{context:131072});
 const retained=(await f.api('/api/teams/'+original.id)).data.task;assert.equal(retained.status,'failed');assert.equal(retained.performance.mode,'manual');assert.equal(retained.performance.options.num_thread,32,'Retry must not rewrite the historical failed task.');
});

test('retrying a failed Auto task without a new mode retains automatic settings for all six roles',async t=>{
 const f=await fixture(t,{failRoleOnce:'Review agent'});await f.calibrate();
 const made=await f.api('/api/teams','POST',{type:'project',project:'auto-retry-team',objective:'Build the requested local project and report its actual checks.',model:QWEN,performance_mode:'auto',profile:'ram-70b',run:false,web:false,computer:false,publish:false,options:{num_ctx:'max',num_thread:32,num_gpu:0,num_batch:2048,think:false}});assert.equal(made.status,201,made.text);
 const original=await finishedTask(f,made.data.task.id);assert.equal(original.status,'failed');assert.equal(original.performance.mode,'auto');assert.equal(original.performance.options.num_thread,8);
 const before=f.calls.length,retried=await f.api('/api/teams/'+original.id+'/retry','POST',{options:{temperature:0.4}});assert.equal(retried.status,201,retried.text);assert.notEqual(retried.data.task.id,original.id);
 const current=await finishedTask(f,retried.data.task.id);assert.equal(current.performance.mode,'auto');assert.equal(current.performance.autoContext,true);assert.equal(current.performance.contextPreference,'max');assert.equal(current.status,'completed');assert.ok(current.steps.every(step=>step.status==='completed'));assertAutomaticRoleRequests(f.calls.slice(before));
});

test('automatic model choices retain the single shared inference slot',async t=>{
 const f=await fixture(t,{delayMs:120});await f.calibrate();await Promise.all([f.chat({model:QWEN}),f.chat({model:SMALL}),f.chat({model:LARGE})]);assert.equal(f.max(),1);
 const status=await f.api('/api/status');assert.equal(status.data.performance.inference.max,1);assert.equal(status.data.performance.inference.active,0);
});
