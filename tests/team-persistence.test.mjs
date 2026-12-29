import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';
import {createJsonSnapshotStore} from '../tools/json-snapshot-store.mjs';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(sourceRoot,'server.mjs'),'utf8');
const temporaryParent=path.join(os.tmpdir(),'vanta-team-persistence-tests');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
function section(start,end){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,'Expected source section: '+start);return source.slice(a,b);}
const gate=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function until(check,description,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await pause(20);}throw Error(description);}

async function fixture(t,{missing=false}={}){
 await mkdir(temporaryParent,{recursive:true});const root=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(root,'app');await mkdir(home);
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const item of ['server.mjs','package.json','public','tools'])await cp(path.join(sourceRoot,item),path.join(home,item),{recursive:true});
 const project=path.join(home,'projects/persistence-fixture');await mkdir(project,{recursive:true});await writeFile(path.join(project,'main.js'),'export const observed = 7;\n');
 const calls=[],failures=[];let observedReceipt=false;
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show'){for await(const part of req){}return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const part of req)raw+=part;
  try{
   const request=JSON.parse(raw),system=request.messages.find(item=>item.role==='system')?.content||'',role=roles.find(name=>system.includes('Your role is '+name+'.'))||'Unknown';calls.push(role);
   const results=request.messages.filter(item=>item.role==='tool');let toolCalls=[];
   if(role==='Researcher'&&!results.length){assert.ok(request.tools.some(tool=>tool.function.name==='site_read'));toolCalls=[{function:{name:'site_read',arguments:{project:'persistence-fixture',file:missing?'absent-fixture.js':'main.js'}}}];}
   else if(role==='Researcher'){
    assert.equal(results.length,1);
    const saved=JSON.parse(await readFile(path.join(home,'data/agent-teams.json'),'utf8')),task=saved.tasks.find(item=>item.project==='persistence-fixture');
    assert.ok(task,'The current team must exist on disk before its next model request.');
    const action=task.actions.findLast(item=>item.tool==='site_read');
    assert.ok(action,'The actual tool action must be durable before the next model request.');
    assert.equal(action.agentRole,'researcher');assert.equal(action.success,!missing);
    if(missing)assert.ok(action.error,'A failed read must retain its diagnostic.');
    const activity=task.activity.events.findLast(item=>item.tool==='site_read');
    assert.ok(activity,'The tool activity must be durable with its receipt.');assert.equal(activity.status,missing?'failed':'completed');
    assert.equal(task.steps.find(item=>item.id==='researcher').calls,1);observedReceipt=true;
   }
   res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:toolCalls.length?'':'The fixture report uses only recorded observations.',...(toolCalls.length?{tool_calls:toolCalls}:{})},done:true,prompt_eval_count:20,eval_count:10})+'\n');
  }catch(error){failures.push(error);res.statusCode=500;res.end(JSON.stringify({error:'Persistence fixture assertion failed.'}));}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,OPENAI_API_KEY:'',PORT:new URL(base).port,OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0'};
 for(const name of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[name];
 if(executable)for(const name of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[name];
 const app=spawn(executable||process.execPath,executable?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';app.stdout.on('data',part=>logs+=part);app.stderr.on('data',part=>logs+=part);const closed=new Promise(resolve=>app.once('close',resolve));
 async function waitClosed(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,ms))]);}finally{clearTimeout(timer);}}
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(app.exitCode===null&&app.signalCode===null){
   try{const tasks=(await api('/api/teams')).data.tasks||[];for(const task of tasks)if(['queued','running'].includes(task.status))await api('/api/teams/'+task.id+'/stop',{});}catch{}
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await waitClosed(3500);
   if(app.exitCode===null&&app.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(app.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else app.kill('SIGTERM');await waitClosed(3000);}
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));assert.ok(app.exitCode!==null||app.signalCode!==null);
  assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.match(path.basename(root),/^case-/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 await until(async()=>{if(app.exitCode!==null)throw Error(logs);try{return (await api('/api/teams')).status===200;}catch{return false;}},'Persistence fixture startup failed: '+logs,executable?120000:15000);
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 return {api,calls,failures,observedReceipt:()=>observedReceipt};
}

for(const missing of [false,true])test('team '+(missing?'failed':'successful')+' tool action is durable before its next model request',async t=>{
 const f=await fixture(t,{missing});
 const result=await f.api('/api/teams',{workflowMode:'full',type:'project',project:'persistence-fixture',projectType:'application',objective:'Read main.js and report its exact content. Do not edit or execute files.',model:'qwen3:14b',computer:true,run:false,web:false,publish:false,cloudMode:'local',readOnly:true,options:{num_ctx:4096,think:false}});
 assert.equal(result.status,201,result.text);let task;
 await until(async()=>{if(f.failures.length)throw f.failures[0];task=(await f.api('/api/teams/'+result.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Persistence fixture did not finish');
 assert.deepEqual(f.failures,[]);assert.equal(f.observedReceipt(),true);assert.equal(f.calls.filter(role=>role==='Researcher').length,2);
 assert.equal(task.actions.filter(item=>item.tool==='site_read').length,1);
});

function eventFixture(){
 const writes=[],task={id:'fixture',status:'running',events:[]},teamStore={tasks:[task]};let invalidations=0;
 const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>teamStore,replace:async(_,text)=>writes.push(JSON.parse(text))});
 const context=vm.createContext({teamStore,teamSnapshotStore:writer,teamPollResponse:{invalidate(){invalidations++;}}});
 vm.runInContext(section('function saveTeams()','function saveAgentMemory()')+section('async function teamEvent(','function sha('),context);
 return {task,writes,writer,event:context.teamEvent,invalidations:()=>invalidations};
}

test('server progress events coalesce and terminal status flushes every retained event immediately',async()=>{
 const f=eventFixture();for(let i=0;i<40;i++)await f.event(f.task,'progress '+i,'researcher',{progress:true});
 assert.equal(f.writes.length,0);assert.equal(f.invalidations(),40);
 f.task.status='failed';await f.event(f.task,'Actual failure retained','researcher',{progress:true});await f.writer.flush();
 assert.equal(f.writes.length,1);const task=f.writes[0].tasks[0];assert.equal(task.status,'failed');assert.equal(task.events.length,41);assert.equal(task.events.at(-1).message,'Actual failure retained');
});

test('server durable events flush pending progress without losing failure diagnostics',async()=>{
 const f=eventFixture();await f.event(f.task,'waiting','researcher',{progress:true});await f.event(f.task,'Real tool error','researcher');
 assert.equal(f.writes.length,1);assert.deepEqual(f.writes[0].tasks[0].events.map(item=>item.message),['waiting','Real tool error']);await f.writer.flush();
});

function shutdownFixture({failure=false,serviceFailure=false}={}){
 const writes=[],state={events:['retained progress']},hold=gate();let flushStarted=false,exits=[],errors=[];
 const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>state,replace:async(_,text)=>{flushStarted=true;await hold.promise;if(failure)throw Error('snapshot disk failure');writes.push(JSON.parse(text));}});writer.saveDeferred(60000);
 const context=vm.createContext({
  chatSnapshotStore:{flush:async()=>{}},teamSnapshotStore:writer,memorySnapshotStore:{flush:async()=>{}},preferenceWriteQueue:Promise.resolve(),feedbackWriteQueue:Promise.resolve(),captchaLab:null,
  interactiveBrowsers:new Map(),closeInteractiveBrowser(){},stopSpeculative:async()=>{},unpublishAllSites(){},devServers:new Map(),killChildTree(){},nativePickerInstance:null,
  localPerformanceBenchmarkInstance:serviceFailure?{shutdown:async()=>{throw Error('service shutdown failure');}}:null,integrationSetupInstance:null,codingHarnessInstance:null,knowledgeInstance:null,nocaInstance:null,codexContinuationService:null,codexChatRelayService:null,
  console:{error(...args){errors.push(args.join(' '));}},process:{exit(code){exits.push(code);}},instanceStopping:false,shutdownHook:null,
 });
 vm.runInContext(section('async function flushSnapshotStores()','async function shutdownPower()')+section('async function shutdownPower()','shutdownHook=shutdownPower;')+'\nshutdownHook=shutdownPower;\n'+section('const stopInstance=','process.once(\'SIGINT\'' )+'\nglobalThis.stopFixture=stopInstance;',context);
 return {context,hold,writes,exits,errors,writer,flushStarted:()=>flushStarted};
}

test('graceful shutdown waits for pending snapshot writes before exiting',async()=>{
 const f=shutdownFixture(),stopping=f.context.stopFixture();await until(()=>f.flushStarted(),'Shutdown did not flush deferred progress.');assert.deepEqual(f.exits,[]);
 f.hold.resolve();await stopping;assert.deepEqual(f.writes,[{events:['retained progress']}]);assert.deepEqual(f.exits,[0]);assert.deepEqual(f.errors,[]);
 await f.context.stopFixture();assert.deepEqual(f.exits,[0],'Repeated shutdown must not restart cleanup.');
});

test('graceful shutdown reports snapshot failure and never reports a successful exit',async()=>{
 const f=shutdownFixture({failure:true}),stopping=f.context.stopFixture();await until(()=>f.flushStarted(),'Shutdown did not attempt persistence.');f.hold.resolve();await stopping;
 assert.deepEqual(f.writes,[]);assert.deepEqual(f.exits,[1]);assert.ok(f.errors.some(item=>item.includes('snapshot disk failure')));await assert.rejects(f.writer.flush(),/snapshot disk failure/);
});

test('a service shutdown failure still flushes pending team progress and remains an error',async()=>{
 const f=shutdownFixture({serviceFailure:true}),stopping=f.context.stopFixture();await until(()=>f.flushStarted(),'A service failure must not skip saving progress.');f.hold.resolve();await stopping;
 assert.deepEqual(f.writes,[{events:['retained progress']}]);assert.deepEqual(f.exits,[1]);assert.ok(f.errors.some(item=>item.includes('service shutdown failure')));await f.writer.flush();
});
