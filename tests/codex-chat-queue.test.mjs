import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCodexChatRelay} from '../tools/codex-chat-relay.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const targetId='queue-target',identity='queue-chat';
const tempRoot=path.resolve(process.env.VANTA_QUEUE_TEST_TEMP||tmpdir());
const initialTime=Date.parse('2030-01-15T13:00:00.000Z');
const item=(id,text,notBefore=null)=>({id,text,notBefore});
const observation=changes=>({targetId,identity,chatTitle:'Selected queue conversation',phase:'idle',transcript:'User: Prior task\nAssistant: Ready',latestUser:'Prior task',latestUserMessageKeyFingerprint:hash('Prior task'),latestAssistant:'Ready',assistantFingerprint:hash('Ready'),assistantReplyToFingerprint:hash('Prior task'),fingerprint:'initial-view',draft:'',sendAvailable:true,hasQuestion:false,chatIdentityVerified:true,...changes});
async function until(predicate,message='Expected queue condition'){
 const deadline=Date.now()+10000;
 while(!await predicate()&&Date.now()<deadline)await pause(5);
 assert.ok(await predicate(),message);
}
async function fixture(t,{initial=observation(),observe,send,usagePolicy,withPlanner=true,redact}={}){
 await mkdir(tempRoot,{recursive:true});const home=await mkdtemp(path.join(tempRoot,'vanta-queue-'));
 let state=structuredClone(initial),clock=initialTime,observations=0,plannerCalls=0,destructive=0,revision=0;
 const sends=[],engines=[];
 function acknowledge(options,{text=options.prompt,preserve=true}={}){
  const submitted='[Vanta task: '+options.dispatchId+']\n\n'+(preserve?text:text.trim()),key=hash('vanta-dispatch:'+options.dispatchId);
  state={...state,phase:'running',sendAvailable:false,draft:'',latestUser:submitted,latestUserMessageKeyFingerprint:key,transcript:state.transcript+'\nUser: '+submitted,fingerprint:'sent-'+(++revision)};
  return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),userMessageFingerprint:hash(submitted),userMessageKeyFingerprint:key,promptFingerprint:hash(submitted),observation:structuredClone(state)};
 }
 const driver={
  status:async()=>({available:true,targets:[{id:targetId,identity,chatTitle:state.chatTitle}]}),
  observe:async options=>{observations++;if(observe)state=await observe(state,observations,{home,options});return structuredClone(state);},
  send:async options=>{sends.push(options);return send?await send(options,{home,state,acknowledge}):acknowledge(options);},
  cancel:()=>{destructive++;},kill:()=>{destructive++;},close:()=>{destructive++;}
 };
 const create=async()=>{
  const engine=await createCodexChatRelay({home,driver,usagePolicy,pollIntervalMs:5,clockNow:()=>clock,...(redact?{redact}:{}),...(withPlanner?{planner:async()=>{plannerCalls++;throw Error('A prompt queue must not invoke a local planner');}}:{})});
  engines.push(engine);return engine;
 };
 const engine=await create();
 t.after(async()=>{for(const current of engines)await current.shutdown();const resolved=path.resolve(home);assert.equal(path.dirname(resolved).toLowerCase(),tempRoot.toLowerCase());assert.match(path.basename(resolved),/^vanta-queue-/);await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:30});});
 return {home,engine,create,sends,observations:()=>observations,plannerCalls:()=>plannerCalls,destructive:()=>destructive,get:()=>state,set:value=>{state=structuredClone(value);},clock:()=>clock,setClock:value=>{clock=value;},start:(promptQueue=[item('one','First exact prompt')],options={})=>engine.start({targetId,planningMode:'queue',promptQueue,...options}),reply:(text,changes={})=>{state={...state,phase:'idle',sendAvailable:true,latestAssistant:text,assistantFingerprint:hash(text),assistantReplyToFingerprint:state.latestUserMessageKeyFingerprint,transcript:state.transcript+'\nAssistant: '+text,fingerprint:'reply-'+(++revision),...changes};}};
}
async function sent(f,count=1){await until(async()=>(await f.engine.status()).run?.sentCount===count);return (await f.engine.status()).run;}
async function done(f){await until(()=>!f.engine.busy());return (await f.engine.status()).run;}
async function stage(f,value){await until(async()=>(await f.engine.status()).run?.stage===value);return (await f.engine.status()).run;}
const stateFile=(f,run)=>path.join(f.home,'data/codex-chat-relay/runs',run.id,'state.json');

test('queued prompts preserve exact authored Unicode and whitespace, use no planner, and finish after the final bound response',async t=>{
 const prompts=[item('one','  Inspect Café 日本語.\r\n\tKeep this second line.\r\n'),item('two','Then apply the requested change.  '),item('three','Verify the completed work.\n')];
 const f=await fixture(t,{send:async(options,{home,acknowledge})=>{
  const latest=JSON.parse(await readFile(path.join(home,'data/codex-chat-relay/latest.json'),'utf8'));
  const saved=JSON.parse(await readFile(path.join(home,'data/codex-chat-relay/runs',latest.id,'state.json'),'utf8'));
  assert.equal(saved.pendingDispatch.status,'prepared');assert.equal(saved.pendingDispatch.prompt,options.prompt);assert.equal(saved.pendingDispatch.preservePrompt,true);assert.equal(saved.pendingDispatch.submittedText,'[Vanta task: '+options.dispatchId+']\n\n'+options.prompt);
  return acknowledge(options);
 }});
 await f.start(prompts,{objective:'This unused objective must not be sent.',plannerInstructions:'This unused legacy planner instruction must not be sent.',plannerModel:'not-installed:cloud'});
 for(let index=0;index<prompts.length;index++){
  const run=await sent(f,index+1);assert.equal(f.sends[index].prompt,prompts[index].text);assert.equal(f.sends[index].preservePrompt,true);assert.equal(run.plannerModel,null);assert.equal(run.plannerInstructions,'');assert.equal(run.currentPlan.source,'authored_queue');assert.equal(run.queueProgress.completedCount,index);assert.equal(run.promptQueue[index].status,'sent');assert.equal(run.reports.length,index);assert.equal(f.sends[index].prompt.includes('VANTA_DIRECT_'),false);
  // Repeated ACK text is a valid reply to different queued prompts; only its
  // receipt association advances the queue, never content novelty or a model.
  f.reply('ACK');
 }
 const run=await done(f);assert.equal(run.status,'complete');assert.deepEqual(run.promptQueue.map(entry=>entry.text),prompts.map(entry=>entry.text));assert.deepEqual(run.promptQueue.map(entry=>entry.status),['completed','completed','completed']);assert.equal(run.queueProgress.completedCount,3);assert.equal(run.queueProgress.currentIndex,3);assert.equal(run.queueProgress.currentItemId,null);assert.equal(run.pendingDispatch,null);assert.equal(run.inFlight,null);assert.equal(run.reports.length,3);assert.equal(f.sends.length,3);assert.equal(f.plannerCalls(),0);assert.equal(f.destructive(),0);assert.match(run.message,/not independently verified/);
 const saved=JSON.parse(await readFile(stateFile(f,run),'utf8'));assert.deepEqual(saved.promptQueue.map(entry=>entry.text),prompts.map(entry=>entry.text));assert.ok(saved.plans.every(plan=>plan.source==='authored_queue'));
});

test('a prompt queue needs no objective planner callback or installed model and assigns stable omitted IDs',async t=>{
 const f=await fixture(t,{withPlanner:false});await f.start([{text:'A user authored prompt',notBefore:'2030-01-15T08:00:00-05:00'}]);const run=await sent(f);assert.match(run.promptQueue[0].id,/^[a-f0-9-]{36}$/i);assert.equal(run.promptQueue[0].notBefore,'2030-01-15T13:00:00.000Z');assert.equal(run.plannerModel,null);assert.equal(f.sends[0].prompt,'A user authored prompt');f.reply('Completed.');assert.equal((await done(f)).status,'complete');
});

test('scheduled queue preserves order and requires both not-before time and completion of the existing Codex turn',async t=>{
 const f=await fixture(t,{initial:observation({phase:'running',sendAvailable:false})});const firstAt=initialTime+60_000,thirdAt=initialTime+120_000;
 await f.start([item('one','First scheduled prompt',new Date(firstAt).toISOString()),item('two','Second immediate prompt'),item('three','Third scheduled prompt',new Date(thirdAt).toISOString())]);
 await stage(f,'waiting');f.setClock(firstAt);await until(()=>f.observations()>2);assert.equal(f.sends.length,0,'A scheduled time never completes an ongoing Codex turn');
 f.reply('The previous manual task completed.');await sent(f,1);assert.equal(f.sends[0].prompt,'First scheduled prompt');assert.equal((await f.engine.status()).run.reports.length,0,'Existing manual work is not a queued completion');
 f.reply('First response.');await sent(f,2);assert.equal(f.sends[1].prompt,'Second immediate prompt');
 f.reply('Second response.');let run=await stage(f,'waiting_schedule');assert.equal(run.queueProgress.completedCount,2);assert.equal(run.queueProgress.currentItemId,'three');assert.equal(run.queueProgress.nextNotBefore,new Date(thirdAt).toISOString());assert.equal(f.sends.length,2);
 f.setClock(thirdAt-1);await until(()=>f.observations()>8);assert.equal(f.sends.length,2);f.setClock(thirdAt);await sent(f,3);f.reply('Third response.');run=await done(f);assert.equal(run.status,'complete');assert.equal(f.plannerCalls(),0);
});

test('a future first prompt prevents later unscheduled prompts overtaking it and Stop leaves the queue unsent',async t=>{
 const f=await fixture(t);await f.start([item('later','Run at the scheduled time',new Date(initialTime+86_400_000).toISOString()),item('now','Run second after the first')]);const run=await stage(f,'waiting_schedule');assert.equal(run.queueProgress.currentIndex,0);assert.equal(f.sends.length,0);const stopped=await f.engine.stop();assert.equal(stopped.run.status,'stopped');assert.deepEqual(stopped.run.promptQueue.map(entry=>entry.status),['pending','pending']);f.setClock(initialTime+172_800_000);await pause(25);assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});

test('queue advancement requires the response linked to the acknowledged submission, not an unrelated idle reply',async t=>{
 const f=await fixture(t);await f.start([item('one','First'),item('two','Second')]);const first=await sent(f);const originalKey=f.get().latestUserMessageKeyFingerprint,checks=f.observations();f.reply('A different task completed.',{assistantReplyToFingerprint:hash('another-user-message')});await until(()=>f.observations()>=checks+3);let run=(await f.engine.status()).run;assert.equal(f.sends.length,1);assert.equal(run.reports.length,0);assert.equal(run.promptQueue[0].status,'sent');assert.equal(run.inFlight.dispatchId,first.inFlight.dispatchId);
 f.reply('The owned task completed.',{assistantReplyToFingerprint:originalKey});await sent(f,2);assert.equal((await f.engine.status()).run.reports.length,1);f.reply('Second completed.');assert.equal((await done(f)).status,'complete');
});

test('queue mode never uses legacy changed-text completion when reply association is missing',async t=>{
 const initial=observation();delete initial.assistantReplyToFingerprint;const f=await fixture(t,{initial});await f.start([item('one','First'),item('two','Second')]);await sent(f);const key=f.get().latestUserMessageKeyFingerprint,checks=f.observations();f.reply('Unbound changed assistant output.',{assistantReplyToFingerprint:undefined});await until(()=>f.observations()>=checks+3);assert.equal(f.sends.length,1);assert.equal((await f.engine.status()).run.reports.length,0);
 f.reply('Now linked to the actual submitted prompt.',{assistantReplyToFingerprint:key});await sent(f,2);f.reply('Second complete.');assert.equal((await done(f)).status,'complete');
});

test('a completed final queued reply finishes even if Codex has no enabled Send control',async t=>{
 const f=await fixture(t);await f.start();await sent(f);f.reply('The last queued task is complete.',{sendAvailable:false});const run=await done(f);assert.equal(run.status,'complete');assert.equal(run.queueProgress.completedCount,1);assert.equal(run.inFlight,null);assert.equal(f.sends.length,1);assert.equal(f.destructive(),0);
});

test('queue validation rejects empty malformed redacted duplicate and invalid scheduled inputs before native observation',async t=>{
 const f=await fixture(t);
 const invalid=[undefined,[],[null],[{text:' \n\t'}],[{text:'NUL\0value'}],[item('duplicate','One'),item('duplicate','Two')],[item(' padded ','One')],[item('password=private-value','One')],[item('one','api_key=private-value')],[item('one','Bearer private-value')],[item('one','Time','2030-02-30T13:00:00Z')],[item('one','Time','2030-01-15T25:00:00Z')],[item('one','Time','2030-01-15T13:00')],[item('one','Time','2030-01-15T13:00:00+99:00')]];
 for(const promptQueue of invalid)await assert.rejects(f.engine.start({targetId,planningMode:'queue',promptQueue}),error=>error.status===400);
 assert.equal(f.observations(),0);assert.equal(f.sends.length,0);assert.equal(f.plannerCalls(),0);assert.deepEqual(await readdir(path.join(f.home,'data/codex-chat-relay/runs')),[]);
});

test('queue rejects application-specific redaction instead of altering user text or queue identity',async t=>{
 const f=await fixture(t,{redact:text=>text.replaceAll('PRIVATE_CONFIG_VALUE','[redacted]')});for(const promptQueue of [[item('one','Use PRIVATE_CONFIG_VALUE')],[item('PRIVATE_CONFIG_VALUE','Safe task text')]])await assert.rejects(f.start(promptQueue),error=>error.status===400);assert.equal(f.sends.length,0);assert.equal(f.observations(),0);
});

test('an uncertain queued submission is retained without advancing or replaying after restart',async t=>{
 const prompt='  Exact pending prompt\n';const f=await fixture(t,{send:async()=>{throw Error('Receipt missing after possible submission');}});await f.start([item('one',prompt),item('two','Must not be sent')]);const run=await done(f);assert.equal(run.status,'uncertain');assert.equal(run.pendingDispatch.prompt,prompt);assert.equal(run.pendingDispatch.queueItemId,'one');assert.equal(run.queueProgress.sentCount,0);assert.equal(run.queueProgress.completedCount,0);assert.equal(f.sends.length,1);
 const restarted=await f.create();await assert.rejects(restarted.start({targetId,planningMode:'queue',promptQueue:[item('one',prompt)]}),/uncertain/);assert.equal(f.sends.length,1);assert.equal((await restarted.status()).run.pendingDispatch.prompt,prompt);
});

test('a receipt for trimmed queue text is uncertain rather than counted as an exact successful submission',async t=>{
 const f=await fixture(t,{send:async(options,{acknowledge})=>acknowledge(options,{preserve:false})});await f.start([item('one','  Preserve these spaces.\n')]);const run=await done(f);assert.equal(run.status,'uncertain');assert.equal(run.sentCount,0);assert.equal(run.queueProgress.completedCount,0);assert.equal(run.pendingDispatch.prompt,'  Preserve these spaces.\n');assert.equal(f.sends.length,1);
});

test('a proven not-sent queue failure remains visible and never skips or automatically retries the item',async t=>{
 const f=await fixture(t,{send:async()=>{throw Object.assign(Error('Composer became unavailable before input'),{notSent:true,uncertain:false});}});await f.start([item('one','First'),item('two','Second')]);const run=await done(f);assert.equal(run.status,'blocked');assert.match(run.message,/did not receive|unavailable/);assert.equal(run.pendingDispatch,null);assert.deepEqual(run.promptQueue.map(entry=>entry.status),['pending','pending']);assert.equal(f.sends.length,1);assert.equal(run.sentCount,0);assert.equal(run.reports.length,0);
});

test('queued follow-ups retain draft identity question refusal provider and native usage blockers',async t=>{
 for(const changes of [{draft:'Unsent user text'},{identity:'different-chat'},{phase:'needs_input',hasQuestion:true},{phase:'provider_error'},{phase:'usage_exhausted'},{latestAssistant:"I cannot help with this request."}]){
  const f=await fixture(t);await f.start([item('one','First'),item('two','Second')]);await sent(f);f.reply('An observed result is available.',changes);const run=await done(f);assert.ok(['blocked','failed','usage_exhausted'].includes(run.status));assert.equal(f.sends.length,1);assert.equal(run.queueProgress.completedCount,0);assert.equal(f.plannerCalls(),0);assert.equal(f.destructive(),0);if(changes.draft)assert.equal(f.get().draft,changes.draft);
 }
 const draft=await fixture(t,{initial:observation({draft:'Already typed by the user'})});await assert.rejects(draft.start(),/unsent draft/);assert.equal(draft.sends.length,0);assert.equal((await draft.engine.status()).run,null);
});

test('queue schedule waiting honors a selected usage-policy stop without submitting or cancelling anything',async t=>{
 let shouldStop=false;const policy={status:async()=>({available:true,policy:{enabled:true,status:shouldStop?'reset_completed':'armed'}}),check:async()=>shouldStop?{stop:true,status:'reset_completed',message:'Selected reset consumed once; future prompting stopped.'}:{stop:false,status:'armed',message:'Usage remains.'}};
 const f=await fixture(t,{usagePolicy:policy});await f.start([item('one','Scheduled task',new Date(initialTime+60_000).toISOString())]);await stage(f,'waiting_schedule');shouldStop=true;const run=await done(f);assert.equal(run.status,'stopped');assert.equal(run.usagePolicy.status,'reset_completed');assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);await assert.rejects(f.start(),/future prompting stopped/);
});

test('a usage stop after queue acknowledgement preserves the unfinished response and never advances to the next item',async t=>{
 let f;const policy={status:async()=>({available:true,policy:{enabled:true}}),check:async()=>f?.sends.length?{stop:true,status:'reset_completed',message:'Selected reset applied; stop prompting.'}:{stop:false,status:'armed',message:'Usage remains.'}};f=await fixture(t,{usagePolicy:policy});await f.start([item('one','First'),item('two','Second')]);const run=await done(f);assert.equal(run.status,'stopped');assert.equal(run.promptQueue[0].status,'sent');assert.equal(run.promptQueue[1].status,'pending');assert.equal(run.queueProgress.completedCount,0);assert.equal(run.queueProgress.sentCount,1);assert.equal(run.reports.length,0);assert.ok(run.inFlight);assert.equal(f.get().phase,'running');assert.equal(f.sends.length,1);assert.equal(f.destructive(),0);
});

test('read-only accessibility recovery is persisted once without fabricating a queue completion',async t=>{
 const recovery={action:'observe',recovered:true,attempts:2,noInputRetried:true,failures:['Windows UI Automation returned HRESULT 0x80040201.'],startedAt:'2030-01-15T13:00:00Z',completedAt:'2030-01-15T13:00:01Z'};
 const f=await fixture(t,{initial:observation({phase:'running',sendAvailable:false,readRecovery:recovery})});await f.start();await until(()=>f.observations()>=3);const stopped=await f.engine.stop(),run=stopped.run;assert.equal(run.recentEvents.filter(event=>event.type==='observation.read_recovered').length,1);assert.deepEqual(run.observationStatus.readRecovery,recovery);assert.equal(run.reports.length,0);assert.equal(f.sends.length,0);
 const saved=JSON.parse(await readFile(stateFile(f,run),'utf8'));assert.deepEqual(saved.observationStatus.readRecovery,recovery);
});

test('a persistent accessibility read failure remains visible and preserves the uncompleted queue item',async t=>{
 const recovery={action:'observe',recovered:false,attempts:2,noInputRetried:true,failures:['Windows UI Automation returned HRESULT 0x80040201.']};
 const f=await fixture(t,{initial:observation({phase:'running',sendAvailable:false}),observe:async(value,count)=>{if(count>1)throw Object.assign(Error('Codex accessibility read failed after 2 worker attempts.'),{readRecovery:recovery});return value;}});await f.start();const run=await done(f);assert.equal(run.status,'blocked');assert.match(run.message,/failed after 2 worker attempts/);assert.deepEqual(run.observationStatus.readRecovery,recovery);assert.equal(run.recentEvents.filter(event=>event.type==='observation.read_recovery_failed').length,1);assert.equal(run.promptQueue[0].status,'pending');assert.equal(run.reports.length,0);assert.equal(f.sends.length,0);
});

test('restarting a queued run records interruption and does not silently resume scheduled or sent items',async t=>{
 const f=await fixture(t);await f.start([item('one','Scheduled',new Date(initialTime+60_000).toISOString())]);const run=await stage(f,'waiting_schedule');await f.engine.stop();const file=stateFile(f,run),saved=JSON.parse(await readFile(file,'utf8'));saved.status='running';saved.stage='waiting_schedule';await writeFile(file,JSON.stringify(saved));const restarted=await f.create(),state=(await restarted.status()).run;assert.equal(state.status,'interrupted');assert.equal(state.promptQueue[0].status,'pending');assert.equal(state.queueProgress.completedCount,0);f.setClock(initialTime+120_000);await pause(25);assert.equal(f.sends.length,0);
});
