import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(tmpdir(),'vanta-model-idle-tests');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function until(predicate,message,timeout=6000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await predicate())return;await pause(20);}throw Error(message);}
const frame=(res,part)=>res.write(JSON.stringify(part)+'\n');
const finish=(res,content='The actual model response arrived.')=>res.end(JSON.stringify({message:{role:'assistant',content},done:true,prompt_eval_count:5,eval_count:5})+'\n');
const reportedModelStates=events=>events.filter(event=>event.type==='model_waiting'||event.waiting).map(event=>event.waiting||event);
const waitingEvents=events=>reportedModelStates(events).filter(record=>record.status==='waiting');

async function fixture(t,{idleTimeout,plan,prepare}={}){
 await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'case-')),home=path.join(base,'app');await mkdir(home);
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const entry of ['server.mjs','package.json','tools','public','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,entry),path.join(home,entry),{recursive:true});
 await prepare?.(home);
 const submissions=[],timers=new Set(),sessions=new Set();
 const delay=ms=>new Promise(resolve=>{const timer=setTimeout(()=>{timers.delete(timer);resolve();},ms);timers.add(timer);});
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show'){for await(const part of req){}return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);submissions.push(body);
  res.setHeader('content-type','application/x-ndjson');
  try{await plan?.({body,res,index:submissions.length,delay,home});}catch(error){if(!res.destroyed){res.statusCode=500;res.end(JSON.stringify({error:error.message})+'\n');}}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,OPEN_BROWSER:'0',PORT:new URL(url).port,OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:'',VANTA_MODEL_IDLE_REPORT_MS:'100',VANTA_HEARTBEAT_MS:'50'};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE','VANTA_MODEL_IDLE_TIMEOUT_MS'])delete env[key];
 if(idleTimeout!==undefined)env.VANTA_MODEL_IDLE_TIMEOUT_MS=String(idleTimeout);
 if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(executable||process.execPath,executable?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
 const closed=new Promise(resolve=>child.once('close',resolve));
 async function closeWithin(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,ms))]);}finally{clearTimeout(timer);}}
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   for(const id of sessions)await api('/api/sessions/'+id+'/stop',{}).catch(()=>{});
   await pause(40);
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await closeWithin(3500);
   if(child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');
    await closeWithin(3000);
   }
  }
  for(const timer of timers)clearTimeout(timer);timers.clear();model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.match(path.basename(base),/^case-/);assert.equal((await lstat(base)).isSymbolicLink(),false);assert.ok(child.exitCode!==null||child.signalCode!==null,'Fixture process must stop before cleanup');await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 const deadline=Date.now()+(executable?120000:12000);for(;;){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200)break;}catch{}if(Date.now()>deadline)throw Error('Fixture startup failed: '+logs);await pause(40);}
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 async function session(){const result=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(result.status,201,result.text);const id=result.data.session.id;sessions.add(id);return id;}
 async function start(id,{agent=false,computer=false,run=false,content='Inspect this local waiting fixture.'}={}){
  const response=await fetch(url+'/api/sessions/'+id+'/messages',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'qwen3:14b',content,agent,computer,run,web:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'}),signal:AbortSignal.timeout(20000)});assert.equal(response.status,200);
  const events=[],reader=response.body.getReader(),decoder=new TextDecoder();
  const complete=(async()=>{let buffer='';for(;;){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);if(line)events.push(JSON.parse(line));}}buffer+=decoder.decode();if(buffer.trim())events.push(JSON.parse(buffer));const final=events.findLast(event=>event.type==='done');assert.ok(final,JSON.stringify(events));return final;})();
  return {events,complete};
 }
 return {home,url,api,session,start,submissions,logs:()=>logs};
}

function assertWaiting(events,phase){
 const waits=waitingEvents(events);assert.ok(waits.length>=2,'Silent inference must report actual waiting repeatedly.');
 for(const record of waits){assert.equal(record.status,'waiting');assert.equal(record.progressVerified,false,'Transport silence must not be presented as verified computation progress.');assert.equal(record.policy,'wait-until-stop');assert.equal(record.backend,'Ollama');assert.equal(record.model,'qwen3:14b');assert.ok(record.idleMs>=100);assert.equal(typeof record.message,'string');}
 assert.ok(waits.some(record=>record.phase===phase),'Expected waiting phase '+phase);return waits;
}

test('default local inference waits through silent pre-header processing and reports unverified waiting without resubmission',async t=>{
 const f=await fixture(t,{plan:async({res,delay})=>{await delay(1500);if(!res.destroyed)finish(res);}}),id=await f.session();
 const inference=(await f.api('/api/status')).data.performance.inference;assert.equal(inference.localIdleTimeoutMs,0);assert.equal(inference.localWaitPolicy,'wait-until-stop');assert.equal(inference.idleReportMs,100);
 const started=Date.now(),stream=await f.start(id);
 const final=await stream.complete;assert.ok(Date.now()-started>=1400);assertWaiting(stream.events,'awaiting_headers');assert.equal(final.complete,true);assert.equal(final.message.responseState,'completed');assert.equal(final.message.content,'The actual model response arrived.');assert.ok(!final.message.error);assert.equal(f.submissions.length,1);
});

test('default local inference preserves partial text through a silent stream pause and finishes once actual output resumes',async t=>{
 const f=await fixture(t,{plan:async({res,delay})=>{frame(res,{message:{role:'assistant',content:'Before the pause. '},done:false});await delay(1500);if(!res.destroyed)finish(res,'After the pause.');}}),id=await f.session(),stream=await f.start(id),final=await stream.complete;
 assertWaiting(stream.events,'streaming');assert.equal(final.complete,true);assert.equal(final.message.content,'Before the pause. After the pause.');assert.ok(!final.message.error);assert.equal(f.submissions.length,1);
 const saved=(await f.api('/api/sessions/'+id)).data.session.messages.at(-1);assert.equal(saved.content,final.message.content);assert.equal(saved.responseState,'completed');
});

test('an explicitly configured finite idle deadline still fails honestly and retains partial output',async t=>{
 const f=await fixture(t,{idleTimeout:1000,plan:async({res,delay})=>{frame(res,{message:{role:'assistant',content:'Actual partial output.'},done:false});await delay(1800);if(!res.destroyed)finish(res);}}),id=await f.session(),stream=await f.start(id),final=await stream.complete;
 assert.equal(final.complete,false);assert.equal(final.message.responseState,'interrupted');assert.equal(final.message.errorCode,'MODEL_IDLE_TIMEOUT');assert.match(final.message.error,/no data|idle|inactiv/i);assert.match(final.message.content,/Actual partial output/);assert.equal(f.submissions.length,1);
 assert.ok(waitingEvents(stream.events).length);assert.ok(waitingEvents(stream.events).every(record=>record.policy==='configured-timeout'));const inference=(await f.api('/api/status')).data.performance.inference;assert.equal(inference.localIdleTimeoutMs,1000);assert.equal(inference.localWaitPolicy,'configured-timeout');
});

test('an explicit zero idle deadline keeps the local wait-until-Stop policy',async t=>{
 const f=await fixture(t,{idleTimeout:0,plan:async({res,delay})=>{await delay(450);if(!res.destroyed)finish(res,'Explicit zero completed normally.');}}),id=await f.session(),stream=await f.start(id),final=await stream.complete;
 assertWaiting(stream.events,'awaiting_headers');assert.equal(final.complete,true);assert.equal(final.message.content,'Explicit zero completed normally.');assert.ok(!final.message.error);assert.equal(f.submissions.length,1);const inference=(await f.api('/api/status')).data.performance.inference;assert.equal(inference.localIdleTimeoutMs,0);assert.equal(inference.localWaitPolicy,'wait-until-stop');
});

test('Stop cancels a waiting local request and releases its inference slot for the next response',async t=>{
 const f=await fixture(t,{plan:async({res,index})=>{if(index===1)await new Promise(resolve=>res.once('close',resolve));else finish(res,'The next request acquired the released slot.');}}),id=await f.session(),stream=await f.start(id);
 await until(()=>waitingEvents(stream.events).length>=2,'No waiting diagnostics arrived before Stop');const stop=await f.api('/api/sessions/'+id+'/stop',{});assert.equal(stop.data.stopped,true);const stopped=await stream.complete;assert.equal(stopped.message.responseState,'stopped');assert.equal(stopped.complete,false);assert.ok(!stopped.message.error);
 const next=await f.start(id),done=await next.complete;assert.equal(done.complete,true);assert.match(done.message.content,/released slot/);assert.equal(f.submissions.length,2);assert.equal((await f.api('/api/instance')).data.busy.chats,0);
});

test('real premature EOF remains an interruption rather than being disguised as a successful wait',async t=>{
 const f=await fixture(t,{plan:async({res,delay})=>{frame(res,{message:{role:'assistant',content:'Before real EOF.'},done:false});await delay(300);res.end();}}),id=await f.session(),stream=await f.start(id),final=await stream.complete;
 assert.equal(final.complete,false);assert.equal(final.message.responseState,'interrupted');assert.equal(final.message.errorCode,'MODEL_STREAM_INCOMPLETE');assert.match(final.message.content,/Before real EOF/);assert.equal(f.submissions.length,1);
});

test('Stop during a silent provisional tool turn never executes its unfinished mutation',async t=>{
 const f=await fixture(t,{prepare:async home=>{await mkdir(path.join(home,'projects/idle-fixture'),{recursive:true});await writeFile(path.join(home,'projects/idle-fixture/index.html'),'<h1>Original fixture</h1>');},plan:async({res})=>{frame(res,{message:{role:'assistant',content:'',tool_calls:[{function:{name:'site_write',arguments:{project:'idle-fixture',file:'must-not-exist.txt',content:'Unfinished tool call must never execute.'}}}]},done:false});await new Promise(resolve=>res.once('close',resolve));}}),id=await f.session(),stream=await f.start(id,{agent:true});
 await until(()=>waitingEvents(stream.events).some(record=>record.phase==='streaming'),'No waiting diagnostic arrived for the provisional stream');await f.api('/api/sessions/'+id+'/stop',{});const final=await stream.complete;
 assert.equal(final.message.responseState,'stopped');assert.equal(final.message.actions.length,0);assert.equal(await lstat(path.join(f.home,'projects/idle-fixture/must-not-exist.txt')).catch(()=>null),null);assert.equal(f.submissions.length,1);
});

test('waiting after a completed write retains its result and never replays the mutation',async t=>{
 const f=await fixture(t,{prepare:async home=>{await mkdir(path.join(home,'projects/idle-fixture'),{recursive:true});await writeFile(path.join(home,'projects/idle-fixture/index.html'),'<h1>Original fixture</h1>');},plan:async({body,res,index,delay})=>{
  if(index===1)return res.end(JSON.stringify({message:{role:'assistant',content:'',tool_calls:[{function:{name:'site_write',arguments:{project:'idle-fixture',file:'written-once.txt',content:'A committed original tool result.'}}}]},done:true})+'\n');
  assert.equal(index,2,'The wait policy must not submit inference again.');const committed=body.messages.filter(message=>message.role==='tool'&&message.tool_name==='site_write');assert.equal(committed.length,1);assert.equal(JSON.parse(committed[0].content).success!==false,true);await delay(1500);if(!res.destroyed)finish(res,'Recorded write retained.');
 }}),id=await f.session(),stream=await f.start(id,{agent:true}),final=await stream.complete;
 assertWaiting(stream.events,'awaiting_headers');assert.equal(final.complete,true);const writes=final.message.actions.filter(action=>action.tool==='site_write');assert.equal(writes.length,1);assert.equal(writes[0].success,true);assert.equal(await readFile(path.join(f.home,'projects/idle-fixture/written-once.txt'),'utf8'),'A committed original tool result.');assert.equal(f.submissions.length,2);
});
