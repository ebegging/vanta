import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='qwen3:14b',PROJECT='loop-fixture',GOAL='GOAL-KEEP-ORIGINAL-REQUEST';
const original='<!doctype html><html><head><title>Loop fixture</title></head><body><h1>Before</h1><p>'+('Unique source evidence. '.repeat(90))+'</p></body></html>\n';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
const read=()=>tool('site_read',{project:PROJECT,file:'index.html'});
const grep=()=>tool('site_grep',{project:PROJECT,file:'index.html',query:'Before'});
const patch=()=>tool('site_patch',{project:PROJECT,file:'index.html',search:'<h1>Before</h1>',replacement:'<h1>After</h1>'});
const recovery=body=>body.messages.some(message=>message.role==='system'&&String(message.content).includes('LOCAL_WORK_REPLAN'));
function assertPairedMessages(messages){
  for(let index=0;index<messages.length;index++){
    const message=messages[index];
    assert.notEqual(message.role,'tool','A tool result cannot be detached from its assistant call');
    if(!message.tool_calls?.length)continue;
    assert.equal(message.role,'assistant');
    for(const call of message.tool_calls){const result=messages[++index];assert.equal(result?.role,'tool','Each assistant tool call keeps its result');assert.equal(result.tool_name,call.function.name);if(call.id)assert.equal(result.tool_call_id,call.id);}
  }
}
async function assertCheckpoint(f,progress){
  assert.match(progress?.checkpointPath||'',/^data\/model-checkpoints\/[a-f0-9-]{36}\.json$/i);
  const absolute=path.resolve(f.root,...progress.checkpointPath.split('/'));assert.ok(absolute.startsWith(path.resolve(f.root)+path.sep));
  const bytes=await readFile(absolute);assert.equal(createHash('sha256').update(bytes).digest('hex'),progress.checkpointSha256);assert.equal(bytes.length,progress.checkpointBytes);
  const saved=JSON.parse(bytes);assert.equal(saved.schema,1);assert.equal(saved.model,MODEL);assert.ok(saved.messages.some(message=>message.role==='user'&&String(message.content).includes(GOAL)));assertPairedMessages(saved.messages);
  return saved;
}
async function until(predicate,message,timeout=10000){const end=Date.now()+timeout;while(Date.now()<end){if(await predicate())return;await pause(20);}throw Error(message);}

// All inference responses and files are disposable local fixtures. This suite
// never contacts a real model, starts a browser, or requests an external site.
async function fixture(t,{plan}={}){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-work-progress-'));
  for(const item of ['server.mjs','package.json','tools','public'])await cp(path.join(source,item),path.join(root,item),{recursive:true});
  const folder=path.join(root,'projects',PROJECT);await mkdir(folder,{recursive:true});
  const filename=path.join(folder,'index.html');await writeFile(filename,original);
  await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'website'}));
  const requests=[],unexpected=[],held=new Set(),sessions=new Set();let planError=null;
  const model=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities:['completion','tools']}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url==='/api/show')return res.end(JSON.stringify({capabilities:['completion','tools'],details:{parameter_size:'14B',quantization_level:'Q4_K_M'},model_info:{'general.architecture':'qwen3','qwen3.context_length':262144}}));
    if(req.url==='/api/embed'){res.statusCode=503;return res.end('{"error":"Embeddings unavailable in this offline fixture"}');}
    if(req.url!=='/api/chat'){unexpected.push(req.url);res.statusCode=404;return res.end('{}');}
    try{
      let raw='';for await(const bytes of req)raw+=bytes;const body=JSON.parse(raw);
      assertPairedMessages(body.messages);
      const system=body.messages.find(message=>message.role==='system')?.content||'';
      const role=system.match(/Your role is ([^.]+)\./)?.[1]||'Direct';
      const item={body,role};requests.push(item);
      const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
      const value=await plan({body,role,requests,results,filename,hold:()=>{held.add(res);res.once('close',()=>held.delete(res));return {hold:true};}})||{};
      if(value.hold)return;
      res.setHeader('content-type','application/x-ndjson');
      const calls=value.calls||[];
      res.end(JSON.stringify({message:{role:'assistant',content:value.content??(calls.length?'':'Reported the actual fixture results.'),...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:25,eval_count:5})+'\n');
    }catch(error){planError=error;res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
  });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:'',VANTA_HEARTBEAT_MS:'50'};
  for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE','VANTA_MODEL_IDLE_TIMEOUT_MS'])delete env[key];
  const executable=process.env.VANTA_TEST_EXE;
  if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
  const app=spawn(executable||process.execPath,executable?[]:[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  const closed=new Promise(resolve=>app.once('close',resolve));let logs='',identity;
  app.stdout.on('data',bytes=>logs+=bytes);app.stderr.on('data',bytes=>logs+=bytes);
  t.after(async()=>{
    if(identity&&app.exitCode===null&&app.signalCode===null){
      for(const id of sessions)await fetch(`http://127.0.0.1:${identity.port}/api/sessions/${id}/stop`,{method:'POST',headers:{'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(2500)}).catch(()=>{});
      await pause(20);
      await fetch(`http://127.0.0.1:${identity.port}/api/instance/shutdown`,{method:'POST',headers:{authorization:'Bearer '+identity.controlToken,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(2500)}).catch(()=>{});
      await Promise.race([closed,pause(2000)]);
    }
    if(app.exitCode===null&&app.signalCode===null){app.kill();await Promise.race([closed,pause(5000)]);}
    for(const response of held)response.destroy();model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
    const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(absolute),/^vanta-work-progress-[A-Za-z0-9]+$/);assert.equal((await lstat(absolute)).isSymbolicLink(),false);
    await rm(absolute,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  });
  await until(async()=>{if(app.exitCode!==null)throw Error(logs);try{const saved=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));if(saved.status==='ready'&&(saved.pid===app.pid||saved.launcherPid===app.pid)){identity=saved;return true;}}catch{}return false;},'Fixture server failed to become ready',executable?45000:10000);
  async function api(route,body){const response=await fetch(`http://127.0.0.1:${identity.port}`+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{}assert.ok(response.ok,route+' '+text);return {text,data};}
  async function create(){const id=(await api('/api/sessions',{model:MODEL})).data.session.id;sessions.add(id);return id;}
  async function chat(id,{context='auto'}={}){const content=`In the existing ${PROJECT} project, change <h1>Before</h1> to <h1>After</h1> in index.html. ${GOAL}. Use a single agent.`;const response=await api('/api/sessions/'+id+'/messages',{content,model:MODEL,agent:true,computer:false,web:false,run:false,publish:false,cloudMode:'local',options:{think:false,num_ctx:context},performance_mode:'auto'});assert.ok(response.text.split('\n').filter(Boolean).map(JSON.parse).some(event=>event.type==='done'));const message=(await api('/api/sessions/'+id)).data.session.messages.at(-1);return message;}
  async function team(){const task=(await api('/api/teams',{type:'project',project:PROJECT,objective:`Change <h1>Before</h1> to <h1>After</h1> in index.html. ${GOAL}.`,model:MODEL,run:false,web:false,computer:false,vision:false,cloudMode:'local',options:{think:false}})).data.task;let result;await until(async()=>{result=(await api('/api/teams/'+task.id)).data.task;return !['running','queued'].includes(result.status);},'Team did not finish within the fixture budget',20000);return result;}
  function verify(){assert.equal(planError,null,planError?.stack);assert.deepEqual(unexpected,[]);assert.ok(requests.length);for(const {body} of requests){assert.ok(body.messages.some(message=>message.role==='user'&&String(message.content).includes(GOAL)),'Original goal survives recovery');assertPairedMessages(body.messages);}}
  return {root,filename,requests,api,create,chat,team,verify,held};
}

function loopingPlan({recoverWithPatch=false,team=false,holdRecovery=false}={}){
  let count=0,patched=false,watchdog=false;
  const plan=async({body,role,hold})=>{
    if(team&&role!=='Coding agent')return {};
    count++;
    if(count>18){watchdog=true;return {content:'Fixture watchdog terminated an unbounded loop.'};}
    if(recovery(body)){
      if(holdRecovery)return hold();
      if(recoverWithPatch&&!patched){patched=true;return {calls:[patch()]};}
      if(recoverWithPatch&&patched)return {};
    }
    return {calls:[count%2?read():grep()]};
  };
  return {plan,count:()=>count,watchdog:()=>watchdog};
}

test('direct chat replans an unchanged read/search loop and completes one real edit', {timeout:45000}, async t=>{
  const scenario=loopingPlan({recoverWithPatch:true}),f=await fixture(t,{plan:scenario.plan}),id=await f.create(),answer=await f.chat(id);
  f.verify();assert.equal(scenario.watchdog(),false);assert.ok(scenario.count()<15);assert.ok(f.requests.some(item=>recovery(item.body)));
  assert.equal(answer.errorCode,undefined,answer.error);assert.equal(answer.responseState,'completed');assert.equal(await readFile(f.filename,'utf8'),original.replace('<h1>Before</h1>','<h1>After</h1>'));
  assert.equal(answer.actions.filter(action=>action.tool==='site_patch'&&action.success).length,1);
  assert.ok(f.requests.filter(item=>recovery(item.body)).every(item=>item.body.options.num_ctx<=32768),'Recovery does not allocate a giant automatic context');
  const saved=await assertCheckpoint(f,answer.workProgress),replanned=f.requests.find(item=>recovery(item.body)).body;
  assert.ok(saved.messages.length>replanned.messages.length,'The complete checkpoint retains repeated history omitted from the smaller inference request');
  assert.ok(saved.messages.filter(message=>message.role==='tool').length>=5);
});

test('direct recovery preserves an explicitly selected model maximum context',async t=>{
 const scenario=loopingPlan({recoverWithPatch:true}),f=await fixture(t,{plan:scenario.plan}),id=await f.create(),answer=await f.chat(id,{context:'max'});
 f.verify();assert.equal(scenario.watchdog(),false);assert.equal(answer.responseState,'completed',answer.error);assert.equal(answer.actions.filter(action=>action.tool==='site_patch'&&action.success).length,1);
 const replanned=f.requests.filter(item=>recovery(item.body));assert.ok(replanned.length);assert.ok(replanned.every(item=>item.body.options.num_ctx===262144),'Recovery must preserve the explicit model maximum');
 assert.equal(await readFile(f.filename,'utf8'),original.replace('<h1>Before</h1>','<h1>After</h1>'));await assertCheckpoint(f,answer.workProgress);
});

test('direct chat stops honestly when the same local inspection loop continues after replanning', {timeout:45000}, async t=>{
  const scenario=loopingPlan(),f=await fixture(t,{plan:scenario.plan}),answer=await f.chat(await f.create());
  f.verify();assert.equal(scenario.watchdog(),false);assert.ok(scenario.count()<15);assert.ok(f.requests.some(item=>recovery(item.body)));
  assert.equal(answer.errorCode,'MODEL_WORK_STALLED');assert.notEqual(answer.responseState,'completed');assert.equal(await readFile(f.filename,'utf8'),original);
  assert.equal(answer.actions.filter(action=>action.kind==='write'&&action.success).length,0);assert.ok(answer.actions.some(action=>action.tool==='site_read'&&action.success));
  await assertCheckpoint(f,answer.workProgress);
});

test('six-role work replans a repeated inspection loop and retains the real successful patch', {timeout:45000}, async t=>{
  const scenario=loopingPlan({recoverWithPatch:true,team:true}),f=await fixture(t,{plan:scenario.plan}),task=await f.team();
  f.verify();assert.equal(scenario.watchdog(),false);assert.ok(scenario.count()<15);assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));
  assert.equal(task.validation.passed,true);assert.equal(await readFile(f.filename,'utf8'),original.replace('<h1>Before</h1>','<h1>After</h1>'));assert.equal(task.actions.filter(action=>action.tool==='site_patch'&&action.success).length,1);
  assert.ok(f.requests.some(item=>item.role==='Coding agent'&&recovery(item.body)));
  await assertCheckpoint(f,task.workProgress);
});

test('six-role work cannot claim completion after its inspection recovery also stalls', {timeout:45000}, async t=>{
  const scenario=loopingPlan({team:true}),f=await fixture(t,{plan:scenario.plan}),task=await f.team();
  f.verify();assert.equal(scenario.watchdog(),false);assert.ok(scenario.count()<15);assert.notEqual(task.status,'completed');assert.equal(task.errorCode,'MODEL_WORK_STALLED');
  assert.equal(task.steps.find(step=>step.id==='coder').status,'failed');assert.equal(task.steps.find(step=>step.id==='tester').status,'pending');
  assert.equal(await readFile(f.filename,'utf8'),original);assert.equal(task.actions.filter(action=>action.kind==='write'&&action.success).length,0);
  await assertCheckpoint(f,task.workProgress);
});

test('Stop cancels an in-flight replanning request without treating the loop as completed work', {timeout:45000}, async t=>{
  const scenario=loopingPlan({holdRecovery:true}),f=await fixture(t,{plan:scenario.plan}),id=await f.create();
  const pending=f.chat(id);await until(()=>f.held.size===1,'Replanning did not reach the held mock response');
  const stopped=await f.api('/api/sessions/'+id+'/stop',{});assert.equal(stopped.data.stopped,true);
  const answer=await pending;f.verify();assert.equal(answer.responseState,'stopped');assert.equal(await readFile(f.filename,'utf8'),original);assert.equal(scenario.watchdog(),false);
  await until(()=>f.held.size===0,'Cancellation left the model response connected');
});

test('fresh source evidence prevents identical read arguments from being mistaken for a stalled loop', {timeout:45000}, async t=>{
  let count=0;
  const f=await fixture(t,{plan:async({body,filename})=>{
    count++;assert.equal(recovery(body),false,'Changed file evidence is real inspection progress');
    if(count<=8){await writeFile(filename,original.replace('Unique source evidence.','Unique source evidence version '+count+'.'));return {calls:[read()]};}
    return {content:'The fixture observed each recorded source version; no requested edit was performed.'};
  }});
  const answer=await f.chat(await f.create());f.verify();assert.equal(answer.errorCode,undefined,answer.error);assert.equal(answer.responseState,'completed');assert.equal(count,9);
  assert.equal(answer.actions.filter(action=>action.tool==='site_read'&&action.success).length,8);assert.equal(answer.actions.filter(action=>action.kind==='write').length,0);
});

test('a repeated multi-call inspection batch keeps every tool result paired during recovery', {timeout:45000}, async t=>{
  let count=0,patched=false,watchdog=false;
  const f=await fixture(t,{plan:async({body})=>{
    if(++count>12){watchdog=true;return {content:'Fixture watchdog terminated unbounded repeated batches.'};}
    if(recovery(body)){if(patched)return {};patched=true;return {calls:[patch()]};}
    return {calls:[read(),grep()]};
  }});
  const answer=await f.chat(await f.create());f.verify();assert.equal(watchdog,false);assert.ok(count<10);
  assert.equal(answer.errorCode,undefined,answer.error);assert.equal(answer.responseState,'completed');assert.equal(await readFile(f.filename,'utf8'),original.replace('<h1>Before</h1>','<h1>After</h1>'));
  assert.equal(answer.actions.filter(action=>action.tool==='site_patch'&&action.success).length,1);
});
