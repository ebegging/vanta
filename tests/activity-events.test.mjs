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
const temporaryParent=path.join(tmpdir(),'vanta-activity-event-tests');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
const roles=['orchestrator','researcher','coder','tester','reviewer','improver'];
const roleNames=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const frame=(res,value)=>res.write(JSON.stringify(value)+'\n');
const finish=(res,{content='The recorded fixture work finished.',calls=[],thinking=''}={})=>res.end(JSON.stringify({message:{role:'assistant',content,thinking,...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:7,eval_count:5})+'\n');
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const value=socket.address().port;await new Promise(resolve=>socket.close(resolve));return value;}
async function until(predicate,description,timeout=10000){const end=Date.now()+timeout;while(Date.now()<end){if(await predicate())return;await pause(20);}throw Error(description);}

async function fixture(t,{plan,prepare}={}){
 await mkdir(temporaryParent,{recursive:true});const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'app');await mkdir(home);
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const name of ['server.mjs','package.json','tools','public','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,name),path.join(home,name),{recursive:true});
 await mkdir(path.join(home,'projects/activity-fixture'),{recursive:true});await writeFile(path.join(home,'projects/activity-fixture/index.html'),'<h1>Existing activity fixture</h1>\n');await prepare?.(home);
 const submissions=[],sessions=new Set(),timers=new Set();let planFailure=null;
 const delay=ms=>new Promise(resolve=>{const timer=setTimeout(()=>{timers.delete(timer);resolve();},ms);timers.add(timer);});
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show'){for await(const part of req){}return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw);submissions.push(body);
  const system=body.messages.find(message=>message.role==='system')?.content||'',roleIndex=roleNames.findIndex(name=>system.includes('Your role is '+name+'.'));
  const role=roleIndex>=0?roles[roleIndex]:'direct',results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
  res.setHeader('content-type','application/x-ndjson');
  try{await plan?.({body,res,index:submissions.length,results,role,delay,home});}catch(error){planFailure=error;if(!res.destroyed)res.end(JSON.stringify({error:'Fixture plan failed: '+error.message})+'\n');}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,OPEN_BROWSER:'0',PORT:new URL(url).port,OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:'',VANTA_MODEL_IDLE_REPORT_MS:'100',VANTA_HEARTBEAT_MS:'50'};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE','VANTA_MODEL_IDLE_TIMEOUT_MS'])delete env[key];
 if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(executable||process.execPath,executable?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',part=>logs+=part);child.stderr.on('data',part=>logs+=part);
 const closed=new Promise(resolve=>child.once('close',resolve));
 async function closeWithin(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,ms))]);}finally{clearTimeout(timer);}}
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   for(const id of sessions)await api('/api/sessions/'+id+'/stop',{}).catch(()=>{});await pause(30);
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await closeWithin(3500);
   if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await closeWithin(3000);}
  }
  for(const timer of timers)clearTimeout(timer);model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.ok(child.exitCode!==null||child.signalCode!==null,'Fixture server must exit before removing its workspace');assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.match(path.basename(base),/^case-/);assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  if(planFailure)throw planFailure;
 });
 const startupEnd=Date.now()+(executable?120000:12000);for(;;){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200)break;}catch{}if(Date.now()>startupEnd)throw Error('Activity fixture did not start: '+logs);await pause(40);}
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 async function session(){const result=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(result.status,201,result.text);const id=result.data.session.id;sessions.add(id);return id;}
 async function start(id,overrides={}){
  const response=await fetch(url+'/api/sessions/'+id+'/messages',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'qwen3:14b',content:'Inspect this fixture with the selected tools.',agent:true,computer:false,run:false,web:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.',...overrides}),signal:AbortSignal.timeout(20000)});assert.equal(response.status,200,await (response.ok?Promise.resolve(''):response.text()));
  const reader=response.body.getReader(),decoder=new TextDecoder(),events=[];
  const complete=(async()=>{let buffer='';for(;;){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);if(line.trim())events.push(JSON.parse(line));}}buffer+=decoder.decode();if(buffer.trim())events.push(JSON.parse(buffer));const final=events.findLast(event=>event.type==='done');assert.ok(final,JSON.stringify(events));return final;})();
  return {events,complete,disconnect:()=>reader.cancel()};
 }
 return {home,api,session,start,submissions,logs:()=>logs};
}

const snapshots=events=>events.filter(event=>event.type==='activity').map(event=>event.activity);

test('real HTTP context overflow grows the adaptive request and retains the complete prompt',async t=>{
 const f=await fixture(t,{plan:async({res,index})=>{
  if(index===1){res.statusCode=400;return res.end(JSON.stringify({error:'request (17500 tokens) exceeds the available context size (16384 tokens)'}));}
  finish(res,{content:'Overflow recovered.'});
 }}),id=await f.session(),stream=await f.start(id,{agent:false,performance:{profile:'auto',contextPreference:'adaptive'}}),final=await stream.complete;
 assert.equal(final.complete,true);assert.equal(final.message.content,'Overflow recovered.');assert.equal(f.submissions.length,2);
 assert.equal(f.submissions[1].options.num_ctx,32768);assert.deepEqual(f.submissions[1].messages,f.submissions[0].messages);
});

for(const team of [false,true])test((team?'team':'chat')+' stops repeated failed proposals without executing them or declaring success',async t=>{
 const f=await fixture(t,{plan:async({res,role,index,body})=>{
  if(team&&role!=='coder')return finish(res,{content:'Fixture analysis handoff.'});
  // Exercise real failed edits in Coding. Both Full and Adaptive keep
  // Researcher inspection-only; a role handoff is a separate regression.
  assert.ok(body.tools.some(item=>item.function.name==='site_patch'));
  assert.ok(index<12,'Repeated failure must not loop indefinitely');
  finish(res,{content:'',calls:[tool('site_patch',{project:'projects/activity-fixture',file:'projects/activity-fixture/index.html',search:'MISSING EXACT TEXT',replacement:'MUST NOT APPEAR'})]});
 }}),id=await f.session(),stream=await f.start(id,team?{workflowMode:'full',content:'Use six agents to inspect and improve project activity-fixture.',systemInstructions:'Use six agents.'}:{}),final=await stream.complete;
 if(!team)assert.equal(final.complete,false); // Team report transport can finish even when its task fails.
 const actions=final.message.actions.filter(action=>action.tool==='site_patch');
 assert.equal(actions.filter(action=>action.executed===false).length,2);
 assert.equal(actions.filter(action=>action.executed!==false).length,1);
 assert.ok(actions.every(action=>action.success===false));
 assert.equal(await readFile(path.join(f.home,'projects/activity-fixture/index.html'),'utf8'),'<h1>Existing activity fixture</h1>\n');
 const saved=await f.api('/api/sessions/'+id);assert.ok(!saved.data.session.messages.at(-1).preferenceContext);
 if(team){const task=(await f.api('/api/teams/'+final.message.team.id)).data.task;assert.ok(task.steps.every(step=>!step.preferenceContext));assert.equal(task.status,'failed');assert.equal(task.errorCode,'MODEL_TOOL_RETRY_STALLED');assert.match(final.message.content,/failed/i);}
});

test('pause closes the active model transport and resume continues retained output',async t=>{
 let closed=false,emitted=0;
 const f=await fixture(t,{plan:async({res,index,body})=>{
   if(index>1){assert.ok(body.messages.some(m=>m.role==='assistant'&&m.content==='Retained prefix.'));return finish(res,{content:' Continued answer.'});}
   frame(res,{message:{content:'Retained prefix.'},done:false});
   const timer=setInterval(()=>{emitted++;frame(res,{message:{thinking:'fixture'},done:false});},20);
   await new Promise(resolve=>res.once('close',()=>{clearInterval(timer);closed=true;resolve();}));
 }}),id=await f.session(),stream=await f.start(id,{agent:false});
 await until(()=>emitted>1,'Model never started streaming');
 assert.equal((await f.api('/api/sessions/'+id+'/pause',{})).status,200);
 await until(()=>closed&&snapshots(stream.events).some(a=>a.generation?.status==='paused'),'Pause did not close inference transport');
 const count=emitted,paused=snapshots(stream.events).at(-1).generation;await pause(1200);
 const latest=snapshots(stream.events).at(-1).generation;assert.equal(emitted,count);assert.equal(f.submissions.length,1);assert.equal(latest.answerCharacters,paused.answerCharacters);assert.equal(latest.reasoningCharacters,paused.reasoningCharacters);assert.equal(latest.elapsedMs,paused.elapsedMs);
 assert.equal((await f.api('/api/sessions/'+id+'/resume',{})).status,200);const final=await stream.complete;
 assert.equal(final.complete,true);assert.equal(final.message.content,'Retained prefix. Continued answer.');assert.equal(f.submissions.length,2);assert.ok(final.message.activity.generation.pausedMs>=1000);
});

test('cancel after inference pause retains output and never resumes the provider',async t=>{
 let closed=false;
 const f=await fixture(t,{plan:async({res})=>{frame(res,{message:{content:'Retained cancelled prefix.'},done:false});await new Promise(resolve=>res.once('close',()=>{closed=true;resolve();}));}}),id=await f.session(),stream=await f.start(id,{agent:false});
 await until(()=>snapshots(stream.events).some(a=>a.generation?.answerCharacters>0),'No output before pause');
 await f.api('/api/sessions/'+id+'/pause',{});await until(()=>closed&&snapshots(stream.events).some(a=>a.generation?.status==='paused'),'Model did not pause');
 await f.api('/api/sessions/'+id+'/cancel',{});const final=await stream.complete;
 assert.equal(final.message.runOutcome.status,'cancelled');assert.match(final.message.content,/Retained cancelled prefix/);assert.equal(f.submissions.length,1);
});

test('six-role team pause interrupts its current role and resumes the same task',async t=>{
 let researchCalls=0,closed=false;
 const f=await fixture(t,{plan:async({res,role,body})=>{
   if(role==='researcher'&&++researchCalls===1){frame(res,{message:{content:'Research prefix.'},done:false});await new Promise(resolve=>res.once('close',()=>{closed=true;resolve();}));return;}
   if(role==='researcher'){assert.ok(body.messages.some(m=>m.role==='assistant'&&m.content==='Research prefix.'));return finish(res,{content:' Continued research.'});}
   finish(res,{content:'The fixture analysis is complete. No code was executed.'});
 }}),id=await f.session(),stream=await f.start(id,{content:'Use six agents for analysis-only discussion of this isolated specification.',systemInstructions:'Use six agents for analysis only.'});
 await until(()=>stream.events.some(e=>e.type==='team'&&e.team.currentRole==='researcher'),'Researcher did not start');
 const taskId=stream.events.findLast(e=>e.type==='team').team.id;await f.api('/api/teams/'+taskId+'/pause',{});
 await until(async()=>closed&&(await f.api('/api/teams/'+taskId)).data.task.control.state==='paused','Team did not reach a paused model checkpoint');
 const count=f.submissions.length;await pause(200);assert.equal(f.submissions.length,count);
 await f.api('/api/teams/'+taskId+'/resume',{});const final=await stream.complete;
 assert.equal(final.message.team.id,taskId);const task=(await f.api('/api/teams/'+taskId)).data.task;
 assert.equal(task.status,'completed');assert.equal(task.steps.find(s=>s.id==='researcher').output,'Research prefix. Continued research.');assert.equal(researchCalls,2);
});

test('live generation counters arrive before completion, remain private, and finish with the saved response',async t=>{
 const reasoningMarker='PRIVATE_REASONING_SENTINEL';
 const f=await fixture(t,{plan:async({res,delay})=>{
  frame(res,{message:{role:'assistant',thinking:reasoningMarker,content:''},done:false});
  await delay(1300);
  frame(res,{message:{role:'assistant',content:'Measured output.'},done:false});
  await delay(1300);finish(res,{content:' Done.'});
 }}),id=await f.session(),stream=await f.start(id,{agent:false});
 await until(()=>snapshots(stream.events).some(a=>a.generation?.reasoningCharacters===reasoningMarker.length&&!a.generation.endedAt),'No live generation receipt before completion');
 const live=snapshots(stream.events).find(a=>a.generation?.reasoningCharacters===reasoningMarker.length);
 assert.equal(live.generation.etaSeconds,null);assert.equal(live.generation.answerCharacters,0);assert.doesNotMatch(JSON.stringify(live),/PRIVATE_REASONING_SENTINEL/);
 const final=await stream.complete,g=final.message.activity.generation;
 assert.equal(g.status,'completed');assert.equal(g.answerCharacters,'Measured output. Done.'.length);assert.equal(g.reasoningCharacters,reasoningMarker.length);assert.ok(g.endedAt);assert.ok(g.outputChunks>=3);
 assert.deepEqual((await f.api('/api/sessions/'+id)).data.session.messages.at(-1).activity.generation,g);
 assert.equal(final.message.runOutcome.status,'completed');assert.equal(final.message.runOutcome.changes.added,null);assert.match(final.message.runOutcome.gaps.join('\n'),/No verification/);
 assert.equal(final.message.activity.events.filter(e=>e.type==='model').length,1,'Streaming updates do not create extra timeline operations');
});
const eventsFor=(activity,toolName)=>activity.events.filter(event=>event.type==='tool'&&event.tool===toolName);

test('cancelled automatic teams explain the initiating request and pending roles in saved chat and task',async t=>{
 const f=await fixture(t,{plan:async({res,role})=>{if(role==='researcher'){frame(res,{message:{role:'assistant',content:'',thinking:'fixture'},done:false});await new Promise(r=>res.once('close',r));}else finish(res,{content:'Fixture plan ready.'});}}),id=await f.session(),stream=await f.start(id,{content:'Implement a complete feature in project activity-fixture, with planning, testing and code review.',systemInstructions:''});
 await until(()=>stream.events.some(e=>e.type==='team'&&e.team.currentRole==='researcher'),'Research role did not start');
 await f.api('/api/sessions/'+id+'/cancel',{});const final=await stream.complete,report=final.message.runOutcome;
 assert.equal(report.status,'cancelled');assert.equal(report.reasonCode,'CANCEL_REQUESTED');assert.equal(report.causeSource,'chat_cancel_api');assert.ok(report.remainingRoles.some(s=>s.role==='Coding'));assert.match(final.message.content,/cancellation request/);
 const task=(await f.api('/api/teams/'+final.message.team.id)).data.task;assert.equal(task.runOutcome.reasonCode,'CANCEL_REQUESTED');assert.equal(task.control.message,'Cancellation requested');
 assert.equal((await f.api('/api/sessions/'+id)).data.session.messages.at(-1).runOutcome.reasonCode,'CANCEL_REQUESTED');
});

test('lost browser connection is recorded separately from an explicit cancellation',async t=>{
 const f=await fixture(t,{plan:async({res})=>{frame(res,{message:{role:'assistant',content:'still active'},done:false});await new Promise(r=>res.once('close',r));}}),id=await f.session(),stream=await f.start(id,{agent:false});
 const settled=stream.complete.then(()=>({unexpectedDone:true}),error=>({error}));
 await until(()=>snapshots(stream.events).some(a=>a.events.some(e=>e.type==='model')),'No model started');await stream.disconnect();assert.ok((await settled).error);
 let message;await until(async()=>{message=(await f.api('/api/sessions/'+id)).data.session.messages.at(-1);return message?.runOutcome?.reasonCode==='CLIENT_DISCONNECTED';},'Missing persisted disconnect reason');
 assert.equal(message.runOutcome.causeSource,'chat_connection');assert.equal(message.runOutcome.status,'failed');assert.match(message.runOutcome.reason,/connection closed/);
});

test('backend failure records its diagnostic without claiming a user stop or successful verification',async t=>{
 const f=await fixture(t,{plan:async({res})=>res.end(JSON.stringify({error:'Synthetic model transport failed.'})+'\n')}),id=await f.session(),stream=await f.start(id,{agent:false}),final=await stream.complete;
 const report=final.message.runOutcome;assert.equal(report.status,'failed');assert.notEqual(report.reasonCode,'CANCEL_REQUESTED');assert.match(report.issues.join('\n'),/Synthetic model transport failed/);assert.equal(report.checks.recorded,0);
});

test('startup recovery records a restart explanation without resuming an interrupted team',async t=>{
 const taskId='44444444-4444-4444-8444-444444444444',at=new Date().toISOString();
 const f=await fixture(t,{prepare:async home=>{await mkdir(path.join(home,'data'),{recursive:true});await writeFile(path.join(home,'data/agent-teams.json'),JSON.stringify({tasks:[{id:taskId,type:'analysis',project:'activity-fixture',objective:'Analyze an isolated fixture.',model:'qwen3:14b',status:'running',currentRole:'researcher',createdAt:at,updatedAt:at,steps:[{id:'researcher',name:'Researcher',status:'running',startedAt:at}],events:[],actions:[]}]}));}});
 const task=(await f.api('/api/teams/'+taskId)).data.task;assert.equal(task.status,'interrupted');assert.equal(task.runOutcome.reasonCode,'SERVER_RESTART');assert.equal(task.runOutcome.causeSource,'startup_recovery');assert.equal(f.submissions.length,0);
});
function assertActivity(activity){assert.ok(activity&&typeof activity==='object','An authoritative activity snapshot must be recorded');assert.equal(typeof activity.id,'string');assert.ok(Number.isFinite(Date.parse(activity.startedAt)));assert.ok(Array.isArray(activity.events));const ids=activity.events.map(event=>event.id);assert.equal(new Set(ids).size,ids.length,'Updates must reuse an event, not append duplicate started/completed rows');for(const event of activity.events){assert.equal(typeof event.id,'string');assert.ok(Number.isFinite(Date.parse(event.at)));assert.equal(typeof event.label,'string');assert.ok(['model','tool','role','phase'].includes(event.type),event.type);}}

test('direct tools publish a pending event then one completed canonical file result and persist its history',async t=>{
 const privateContent='PRIVATE_FILE_BODY_NEVER_IN_ACTIVITY_6738';
 const f=await fixture(t,{plan:async({res,results})=>finish(res,results.length?{}:{content:'',calls:[tool('site_write',{project:'activity-fixture',file:'written.txt',content:privateContent})]})}),id=await f.session(),stream=await f.start(id,{content:'Inspect fixture metadata; PRIVATE_PROMPT_NEVER_IN_ACTIVITY_9172'}),final=await stream.complete;
 assert.equal(final.complete,true);assert.equal(await readFile(path.join(f.home,'projects/activity-fixture/written.txt'),'utf8'),privateContent);
 const history=snapshots(stream.events);assert.ok(history.some(item=>item.events.some(event=>event.tool==='site_write'&&event.status==='started')),'The write must become visibly pending before its completed result');
 const activity=final.message.activity;assertActivity(activity);assert.equal(activity.phase,'completed');assert.ok(Number.isFinite(Date.parse(activity.endedAt)));
 const writes=eventsFor(activity,'site_write');assert.equal(writes.length,1);assert.equal(writes[0].status,'completed');assert.ok(Number.isFinite(writes[0].durationMs)&&writes[0].durationMs>=0);assert.match(String(writes[0].path).replaceAll('\\','/'),/projects\/activity-fixture\/written\.txt$/);
 assert.ok(history.findIndex(item=>eventsFor(item,'site_write').some(event=>event.status==='started'))<history.findIndex(item=>eventsFor(item,'site_write').some(event=>event.status==='completed')));
 const serialized=JSON.stringify(activity);assert.ok(!serialized.includes(privateContent));assert.ok(!serialized.includes('PRIVATE_PROMPT_NEVER_IN_ACTIVITY_9172'));assert.ok(!serialized.includes('"arguments"'));assert.ok(!serialized.includes('"thinking"'));
 const saved=(await f.api('/api/sessions/'+id)).data.session.messages.at(-1);assert.deepEqual(saved.activity,activity);assert.equal(f.submissions.length,2);
});

test('a recoverable exact-patch conflict stays a needs-context event instead of becoming a completed edit',async t=>{
 const f=await fixture(t,{plan:async({res,results})=>finish(res,results.length?{}:{content:'',calls:[tool('site_patch',{project:'activity-fixture',file:'index.html',search:'Missing exact search',replacement:'UNAPPLIED_PATCH'})]})}),id=await f.session(),stream=await f.start(id),final=await stream.complete;
 assertActivity(final.message.activity);const patches=eventsFor(final.message.activity,'site_patch');assert.equal(patches.length,1);assert.equal(patches[0].status,'needs_context');assert.ok(!patches.some(event=>event.status==='completed'));assert.equal(await readFile(path.join(f.home,'projects/activity-fixture/index.html'),'utf8'),'<h1>Existing activity fixture</h1>\n');assert.equal(final.message.actions[0].recoverable,true);
});

test('a genuine tool failure remains visible with its real diagnostic in saved activity',async t=>{
 const f=await fixture(t,{plan:async({res,results})=>finish(res,results.length?{}:{content:'',calls:[tool('site_read',{project:'activity-fixture',file:'missing-file.txt'})]})}),id=await f.session(),stream=await f.start(id),final=await stream.complete;
 const reads=eventsFor(final.message.activity,'site_read');assert.equal(reads.length,1);assert.equal(reads[0].status,'failed');assert.match(reads[0].error,/not exist|not found|ENOENT/i);assert.equal(final.message.actions[0].success,false);assert.ok(!reads.some(event=>event.status==='completed'));assert.deepEqual((await f.api('/api/sessions/'+id)).data.session.messages.at(-1).activity,final.message.activity);
});

test('silent inference is visibly waiting without invented progress and Stop records the real terminal state',async t=>{
 const f=await fixture(t,{plan:async({res})=>{await new Promise(resolve=>res.once('close',resolve));}}),id=await f.session(),stream=await f.start(id,{agent:false});
 await until(()=>snapshots(stream.events).some(activity=>activity.phase==='waiting'),'No waiting activity reached the stream');
 const activity=snapshots(stream.events).findLast(item=>item.phase==='waiting');assertActivity(activity);assert.ok(activity.events.some(event=>event.status==='waiting'));assert.ok(!JSON.stringify(activity).includes('tokensPerSecond'));assert.ok(!JSON.stringify(activity).includes('percentComplete'));assert.ok(!activity.endedAt);
 const stop=await f.api('/api/sessions/'+id+'/stop',{});assert.equal(stop.data.stopped,true);const final=await stream.complete;assert.equal(final.message.responseState,'stopped');assert.equal(final.message.activity.phase,'stopped');assert.ok(Number.isFinite(Date.parse(final.message.activity.endedAt)));assert.equal(final.complete,false);assert.equal(f.submissions.length,1);assert.equal((await f.api('/api/instance')).data.busy.chats,0);
});

test('a provisional tool call remains model activity until completed and Stop never records a successful file change',async t=>{
 const f=await fixture(t,{plan:async({res})=>{frame(res,{message:{role:'assistant',content:'',tool_calls:[tool('site_write',{project:'activity-fixture',file:'unfinished.txt',content:'MUST_NOT_WRITE'})]},done:false});await new Promise(resolve=>res.once('close',resolve));}}),id=await f.session(),stream=await f.start(id);
 await until(()=>snapshots(stream.events).some(activity=>activity.phase==='waiting'),'No waiting activity for provisional call');await f.api('/api/sessions/'+id+'/stop',{});const final=await stream.complete;
 assert.equal(final.message.activity.phase,'stopped');assert.equal(eventsFor(final.message.activity,'site_write').length,0,'Unfinished model arguments are not executing tools');assert.equal(final.message.actions.length,0);assert.equal(await lstat(path.join(f.home,'projects/activity-fixture/unfinished.txt')).catch(()=>null),null);assert.equal(f.submissions.length,1);
});

test('Stop during an executing local tool preserves cancellation instead of displaying a successful tool result',async t=>{
 const code='import time\n# PRIVATE_CODE_NEVER_IN_ACTIVITY_4821\ntime.sleep(10)\n';
 const f=await fixture(t,{plan:async({res,results})=>finish(res,results.length?{}:{content:'',calls:[tool('python_run',{code})]})}),id=await f.session(),stream=await f.start(id,{computer:true,run:true});
 await until(()=>snapshots(stream.events).some(activity=>eventsFor(activity,'python_run').some(event=>event.status==='started')),'Executing Python tool was not published before completion');
 await f.api('/api/sessions/'+id+'/stop',{});const final=await stream.complete;assert.equal(final.message.responseState,'stopped');assert.equal(final.message.activity.phase,'stopped');
 const events=eventsFor(final.message.activity,'python_run');assert.equal(events.length,1);assert.equal(events[0].status,'stopped');assert.ok(!JSON.stringify(final.message.activity).includes('PRIVATE_CODE_NEVER_IN_ACTIVITY_4821'));assert.equal(f.submissions.length,1);
});

test('automatic six-role activity records each real role and one actual write in both task and chat history',async t=>{
 const f=await fixture(t,{plan:async({res,role,results})=>finish(res,role==='coder'&&!results.length?{content:'',calls:[tool('site_write',{project:'activity-fixture',file:'team-result.txt',content:'Actual six-role fixture change.'})]}:{content:role+': actual fixture work recorded.'})}),id=await f.session(),stream=await f.start(id,{content:'Implement a complete feature in project activity-fixture, with planning, testing and code review.',systemInstructions:''}),final=await stream.complete;
 assert.ok(final.message.team,'Substantive normal chat must use the actual six-role team');const task=(await f.api('/api/teams/'+final.message.team.id)).data.task;assert.equal(task.status,'completed',JSON.stringify({error:task.error,validation:task.validation}));assertActivity(task.activity);assert.equal(task.activity.phase,'completed');
 const activityRoles=task.activity.events.filter(event=>event.type==='role');for(const role of roles){const matching=activityRoles.filter(event=>event.role===role);assert.equal(matching.length,1,'One activity event per actual role: '+role);assert.equal(matching[0].status,'completed');assert.ok(matching[0].durationMs>=0);}
 const writes=eventsFor(task.activity,'site_write');assert.equal(writes.length,1);assert.equal(writes[0].status,'completed');assert.match(writes[0].path.replaceAll('\\','/'),/projects\/activity-fixture\/team-result\.txt$/);assert.equal(await readFile(path.join(f.home,'projects/activity-fixture/team-result.txt'),'utf8'),'Actual six-role fixture change.');
 assert.deepEqual(final.message.team.activity,task.activity);assert.deepEqual((await f.api('/api/sessions/'+id)).data.session.messages.at(-1).team.activity,task.activity);assert.ok(snapshots(stream.events).length>0,'Live chat must receive the team activity, not just its final saved snapshot');
});

test('a queued paused team can be cancelled with a specific cause before any model work',async t=>{
 const taskId='55555555-5555-4555-8555-555555555555',at=new Date().toISOString();
 const f=await fixture(t,{prepare:async home=>{await mkdir(path.join(home,'data'),{recursive:true});await writeFile(path.join(home,'data/agent-teams.json'),JSON.stringify({tasks:[{id:taskId,type:'analysis',project:'activity-fixture',objective:'Analyze an isolated queued fixture.',model:'qwen3:14b',status:'queued',control:{state:'paused'},createdAt:at,updatedAt:at,steps:[{id:'orchestrator',name:'Orchestrator',status:'pending'}],events:[],actions:[]}]}));}});
 const result=await f.api('/api/teams/'+taskId+'/cancel',{});assert.equal(result.status,200);assert.equal(result.data.task.runOutcome.reasonCode,'CANCEL_REQUESTED');assert.equal(result.data.task.runOutcome.causeSource,'team_cancel_api');assert.equal(result.data.task.status,'cancelled');assert.equal(f.submissions.length,0);
});

test('resource conflict reaches the live chat before model output and the corrected task continues',async t=>{
 let release,first=true;const gate=new Promise(resolve=>release=resolve);t.after(()=>release());
 const content='Use the six-role team to analyze a worker architecture.\nThroughput: sustain 250 events per second.\nMemory limit: 64 MiB RAM.\nStore the full raw JSON payload (average 1.5 KB each) of every event from the last 3 days in an in-memory dictionary.\nProvide a feasibility audit, corrected production code and a summary.';
 const f=await fixture(t,{plan:async({res,role,body})=>{assert.notEqual(role,'orchestrator','Arithmetic handoff needs no planning generation');assert.match(body.messages.find(m=>m.role==='user').content,/97\.2 GB/);if(first){first=false;await gate;}finish(res,{content:role+': corrected design fixture; no implementation verification claimed.'});}}),id=await f.session(),stream=await f.start(id,{content,systemInstructions:''});
 await until(()=>stream.events.some(e=>e.type==='team'&&e.team?.feasibility),'Early finding not published before first model output');
 const early=stream.events.find(e=>e.type==='team'&&e.team?.feasibility).team;
 assert.equal(early.feasibility.status,'constraint_conflict');assert.equal(early.feasibility.rawBytesMin,97200000000);assert.ok(!['cancelled','failed'].includes(early.status));
 release();const final=await stream.complete;const task=(await f.api('/api/teams/'+final.message.team.id)).data.task;
 assert.equal(task.status,'completed',task.error);assert.equal(task.steps[0].planning.mode,'computed');assert.equal(task.steps[0].planning.attempts,0);assert.equal(f.submissions.length,3);
 for(const step of task.steps){assert.equal(step.status,['coder','improver'].includes(step.id)?'skipped':'completed');if(step.status==='skipped'){assert.match(step.reason,/Read-only/);assert.equal(step.calls,0);}}
 assert.equal(final.message.team.feasibility.rawBytesMin,97200000000);assert.match(final.message.content,/97\.2 GB/);assert.ok(task.validation.skipped.length>0,'Analysis does not invent implementation checks');
 assert.equal((await f.api('/api/sessions/'+id)).data.session.messages.at(-1).team.feasibility.rawBytesMin,97200000000);
});
