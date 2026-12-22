import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {createCodexChatRelay} from '../tools/codex-chat-relay.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const targetId='codex-window-42',identity='codex-conversation-A',chatTitle='Existing mod architecture chat';
const plan=(status='continue')=>({status,phase:'BUGFIX',feature_name:'Repair the observed startup failure',reasoning:'The completed response reported a concrete startup failure.',codex_prompt:status==='continue'?'Fix the reported startup failure and run the relevant tests. Preserve existing features.':''});
const observed=overrides=>({targetId,identity,chatTitle,phase:'idle',transcript:'User: Implement the module.\nAssistant: Initial work finished.',fingerprint:'view-initial',assistantFingerprint:'assistant-initial',latestAssistant:'Initial work finished.',latestUser:'Implement the module.',draft:'',sendAvailable:true,observationId:'observation-initial',hasQuestion:false,...overrides});
async function until(predicate,message='Expected relay condition',timeout=5000){const end=Date.now()+timeout;while(!await predicate()&&Date.now()<end)await pause(5);assert.ok(await predicate(),message);}

async function fixture(t,{initial=observed(),planner=async()=>plan(),send,observe,dismissNotice,refreshObservation,staleObservationMs,clockNow}={}){
 const base=await mkdtemp(path.join(tmpdir(),'vanta-chat-relay-')),home=path.join(base,'vanta');await mkdir(home);const untouched=path.join(base,'original-project.cs');await writeFile(untouched,'PRIVATE_ORIGINAL_SOURCE_MUST_NOT_BE_COPIED\n');
 let state=structuredClone(initial),observations=0,plannerCalls=0,destructiveCalls=0;const sends=[],engines=[],recoveries=[],refreshes=[];
 const driver={status:async()=>({available:true,targets:[{targetId,identity,chatTitle}],message:'Fixture Codex is visible.'}),listTargets:async()=>[{targetId,identity,chatTitle}],observe:async options=>{observations++;if(observe)return observe(options,state);return structuredClone(state);},send:async options=>{sends.push(options);if(send)return send(options,{get:()=>state,set:value=>{state=value;},home,sends});
   const folder=path.join(home,'data/codex-chat-relay/runs');const runIds=await readdir(folder);const pending=JSON.parse(await readFile(path.join(folder,runIds.at(-1),'state.json'),'utf8'));assert.ok(JSON.stringify(pending.pendingDispatch).includes(options.dispatchId),'Dispatch must be persisted before native send');
   const text='[Vanta task: '+options.dispatchId+']\n\n'+options.prompt.trim();state={...state,phase:'running',sendAvailable:false,draft:'',latestUser:text,transcript:state.transcript+'\nUser: '+text,fingerprint:'view-sent-'+sends.length,observationId:'observation-sent-'+sends.length};return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),userMessageFingerprint:hash(text),promptFingerprint:hash(text),observation:structuredClone(state)};
  },cancel:()=>{destructiveCalls++;throw Error('Must not cancel existing Codex work');},kill:()=>{destructiveCalls++;throw Error('Must not kill Codex');},close:()=>{destructiveCalls++;throw Error('Must not close Codex');}};
 if(dismissNotice)driver.dismissNotice=async options=>{recoveries.push(options);return await dismissNotice(options,{get:()=>state,set:value=>{state=value;},home,recoveries});};
 if(refreshObservation)driver.refreshObservation=async options=>{refreshes.push(options);return await refreshObservation(options,{get:()=>state,set:value=>{state=value;},home,refreshes});};
 const create=async()=>{const engine=await createCodexChatRelay({home,driver,planner:async options=>{plannerCalls++;return planner(options);},pollIntervalMs:10,...(staleObservationMs!==undefined?{staleObservationMs}:{}),...(clockNow?{clockNow}:{})});engines.push(engine);return engine;};const engine=await create();
 t.after(async()=>{for(const item of engines)await item.shutdown();const resolved=path.resolve(base);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-chat-relay-[a-z0-9]+$/i);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 const start=(chosen=engine)=>chosen.start({targetId,planningMode:'local',objective:'Continue the existing mod project by fixing observed errors first.',plannerModel:'qwen3:14b',plannerInstructions:'Generate one next task from the actual visible conversation.'});
 return {base,home,untouched,driver,engine,create,start,sends,recoveries,refreshes,get:()=>state,set:value=>{state=value;},observations:()=>observations,plannerCalls:()=>plannerCalls,destructiveCalls:()=>destructiveCalls};
}
async function done(engine){await until(()=>!engine.busy(),'Relay must reach a terminal state');return (await engine.status()).run;}

test('waits for the existing unfinished turn and only plans again after a genuinely new assistant completion',async t=>{
 let planned=0;const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false}),planner:async()=>++planned===1?plan():plan('complete')});await f.start();await until(()=>f.observations()>=3);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);
 f.set({...f.get(),phase:'idle',sendAvailable:true,latestAssistant:'Initial task now finished.',assistantFingerprint:'assistant-complete-initial',transcript:f.get().transcript+'\nAssistant: Initial task now finished.',fingerprint:'view-complete-initial',observationId:'observation-complete-initial'});await until(()=>f.sends.length===1,'Completion should produce one follow-up');await until(async()=>(await f.engine.status()).run.turns===1,'Acknowledged send should be counted');
 f.set({...f.get(),phase:'idle',sendAvailable:true,fingerprint:'rerender-only',assistantFingerprint:'rerender-assistant-id',observationId:'rerender-observation'});const before=f.observations();await until(()=>f.observations()>=before+4);assert.equal(planned,1,'A rerender with unchanged assistant text is not a completed new response');assert.equal(f.sends.length,1);
 f.set({...f.get(),latestAssistant:'The startup failure was fixed; its tests passed.',assistantFingerprint:'assistant-new-result',transcript:f.get().transcript+'\nAssistant: The startup failure was fixed; its tests passed.',fingerprint:'view-new-result',observationId:'observation-new-result'});const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(run.turns,1);assert.equal(run.sentCount,1);assert.equal(planned,2);assert.equal(f.sends.length,1);assert.equal(f.destructiveCalls(),0);
});

test('identity or draft changes during local planning prevent any native send',async t=>{
 for(const changed of ['identity','draft','running']){
  let f;f=await fixture(t,{planner:async()=>{f.set({...f.get(),...(changed==='identity'?{identity:'different-conversation',chatTitle:'Unrelated chat'}:changed==='draft'?{draft:'User has an unsent message'}:{phase:'running',sendAvailable:false}),fingerprint:'changed-during-planning'});return plan();}});await f.start();let run;if(changed==='running'){await until(()=>f.observations()>=3);run=(await f.engine.status()).run;assert.equal(f.sends.length,0);await f.engine.stop();}else run=await done(f.engine);assert.equal(f.sends.length,0);assert.equal(run.turns,0);assert.notEqual(run.status,'complete');assert.match(run.message,/changed|draft|running|busy|conversation|target|input|wait/i);assert.equal(f.destructiveCalls(),0);
 }
});

test('a native final-check refusal is retained and never automatically retried',async t=>{
 const f=await fixture(t,{send:async(options,{set,get})=>{assert.equal(options.expectedObservation.identity,identity);assert.equal(options.expectedObservation.fingerprint,get().fingerprint);set({...get(),fingerprint:'rerender-after-final-observation',draft:'New user draft'});return {acknowledged:false,notSent:true,dispatchId:options.dispatchId,identity,message:'Codex view changed before sending.'};}});await f.start();const run=await done(f.engine);assert.equal(run.turns,0);assert.equal(f.sends.length,1);assert.notEqual(run.status,'complete');assert.match(run.message,/changed|send|draft|confirm/i);await pause(40);assert.equal(f.sends.length,1);
});

test('one acknowledged send is durable and Stop leaves the ongoing Codex turn alone',async t=>{
 const f=await fixture(t);await f.start();await until(async()=>(await f.engine.status()).run?.turns===1);const active=(await f.engine.status()).run;assert.equal(f.sends.length,1);assert.equal(active.pendingDispatch,null);const stopped=await f.engine.stop();assert.equal(stopped.run.status,'stopped');assert.equal(f.engine.busy(),false);assert.equal(f.get().phase,'running','Stop must leave Codex doing its current work');assert.equal(f.destructiveCalls(),0);await pause(40);assert.equal(f.sends.length,1);
 const folder=path.join(f.home,'data/codex-chat-relay/runs',active.id);const files=await readdir(folder);assert.ok(files.some(file=>/^dispatch-.*\.json$/.test(file)));const saved=JSON.parse(await readFile(path.join(folder,'state.json'),'utf8'));assert.equal(saved.turns,1);assert.equal(saved.pendingDispatch,null);assert.equal(await readFile(f.untouched,'utf8'),'PRIVATE_ORIGINAL_SOURCE_MUST_NOT_BE_COPIED\n');assert.equal(files.includes('workspace'),false);assert.equal((await readdir(f.home)).includes('.vanta-runtime'),false);
});

test('an uncertain send and recovered crash checkpoint never replay the prompt',async t=>{
 const f=await fixture(t,{send:async(options,{set,get})=>{set({...get(),phase:'running',sendAvailable:false,transcript:get().transcript+'\nUser: '+options.prompt});throw Error('Native send receipt was lost after the action.');}});await f.start();const first=await done(f.engine);assert.equal(first.status,'uncertain');assert.ok(first.pendingDispatch);assert.equal(f.sends.length,1);const file=path.join(f.home,'data/codex-chat-relay/runs',first.id,'state.json'),saved=JSON.parse(await readFile(file,'utf8'));assert.ok(saved.pendingDispatch);saved.status='running';await writeFile(file,JSON.stringify(saved));
 const recovered=await f.create();const current=(await recovered.status()).run;assert.equal(current.status,'uncertain');assert.ok(current.pendingDispatch);assert.equal(f.sends.length,1);await assert.rejects(f.start(recovered),/uncertain|unconfirmed|receipt|reconcile|review/i);assert.equal(f.sends.length,1);assert.equal(f.plannerCalls(),1);assert.equal(f.destructiveCalls(),0);
});

test('quota, provider errors, required human input and an unavailable chat stop follow-ups without trying a workaround',async t=>{
 for(const phase of ['usage_exhausted','provider_error','needs_input','unavailable']){
  const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false})});await f.start();await until(()=>f.observations()>=2);f.set({...f.get(),phase,latestAssistant:'The current task requires external attention.',hasQuestion:phase==='needs_input',fingerprint:'blocked-'+phase});const run=await done(f.engine);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);if(phase==='usage_exhausted')assert.equal(run.status,'usage_exhausted');else assert.ok(['blocked','failed','needs_input','unavailable','provider_error'].includes(run.status));assert.equal(f.destructiveCalls(),0);
 }
});

test('a question in the completed chat and malformed local plans never become outgoing messages',async t=>{
 const question=await fixture(t,{initial:observed({phase:'running',sendAvailable:false})});await question.start();await until(()=>question.observations()>=2);question.set({...question.get(),phase:'idle',sendAvailable:true,hasQuestion:true,latestAssistant:'Which folder should I use?',assistantFingerprint:'question',fingerprint:'question'});await done(question.engine);assert.equal(question.sends.length,0);assert.equal(question.plannerCalls(),0);
 const invalid=await fixture(t,{planner:async()=>({status:'continue',phase:'BUGFIX',codex_prompt:''})});await invalid.start();const run=await done(invalid.engine);assert.equal(invalid.sends.length,0);assert.equal(invalid.plannerCalls(),1);assert.ok(['blocked','failed'].includes(run.status));assert.match(run.message,/plan|JSON|schema|prompt/i);
});

test('concurrent starts have one owner and Stop during local planning cannot send afterwards',async t=>{
 let entered=false,cleaned=false;const f=await fixture(t,{planner:async({signal})=>{entered=true;await new Promise(resolve=>signal.addEventListener('abort',async()=>{await pause(25);cleaned=true;resolve();},{once:true}));return plan();}});await f.start();await until(()=>entered);await assert.rejects(f.start(),/active|running|already/i);const stopped=await f.engine.stop();assert.equal(stopped.run.status,'stopped');assert.equal(cleaned,true);assert.equal(f.sends.length,0);assert.equal(f.destructiveCalls(),0);
});

test('initial drafts and human questions are refused without creating or sending a relay task',async t=>{
 for(const change of [{draft:'USER_DRAFT_MUST_STAY'},{hasQuestion:true,latestAssistant:'Which folder should I use?'}]){
  const f=await fixture(t,{initial:observed(change)});await assert.rejects(f.start(),/draft|input|question|approval/i);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);assert.equal((await f.engine.status()).run,null);assert.equal(f.get().draft,change.draft||'');
 }
});

test('a nominal send acknowledgement without a new matching visible user message remains uncertain',async t=>{
 for(const kind of ['missing-marker','unchanged-transcript']){
  const f=await fixture(t,{send:async(options,{get})=>{const text='[Vanta task: '+options.dispatchId+']\n\n'+options.prompt.trim(),after={...get(),latestUser:kind==='missing-marker'?'unrelated user message':text};return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),userMessageFingerprint:hash(after.latestUser),promptFingerprint:hash(text),observation:after};}});await f.start();const run=await done(f.engine);assert.equal(run.status,'uncertain');assert.equal(run.turns,0);assert.equal(f.sends.length,1);assert.ok(run.pendingDispatch);
 }
});

test('explicit uncertain-send disposition records the user report without replaying or fabricating a receipt',async t=>{
 for(const outcome of ['sent','not_sent']){
  const f=await fixture(t,{send:async()=>{throw Error('Native receipt lost after input');}});await f.start();const uncertain=await done(f.engine);assert.equal(uncertain.status,'uncertain');const dispatchId=uncertain.pendingDispatch.dispatchId,folder=path.join(f.home,'data/codex-chat-relay/runs',uncertain.id),errorFile=path.join(folder,'dispatch-'+dispatchId+'-error.json'),before=await readFile(errorFile);
  await assert.rejects(f.engine.acknowledgeUncertain({outcome:'guess'}),/sent|outcome|disposition/i);assert.equal((await f.engine.status()).run.status,'uncertain');
  const resolved=await f.engine.acknowledgeUncertain({outcome});assert.equal(resolved.run.status,'stopped');assert.equal(resolved.run.pendingDispatch,null);assert.equal(resolved.run.turns,0);assert.equal(resolved.run.sentCount,0);assert.equal(f.sends.length,1);assert.equal(f.plannerCalls(),1);assert.deepEqual(await readFile(errorFile),before,'Original uncertain evidence must remain unchanged');const report=JSON.parse(await readFile(path.join(folder,'dispatch-'+dispatchId+'-user-disposition.json'),'utf8'));assert.equal(report.outcome,outcome);assert.equal(report.independentlyVerified,false);await pause(40);assert.equal(f.sends.length,1);assert.equal(f.destructiveCalls(),0);
 }
 const active=await fixture(t,{initial:observed({phase:'running',sendAvailable:false})});await active.start();await assert.rejects(active.engine.acknowledgeUncertain({outcome:'not_sent'}),/active|running|uncertain|stop/i);assert.equal(active.sends.length,0);await active.engine.stop();
});

test('an attached running turn can finish after its final response text was already rendered',async t=>{
 const initial=observed({phase:'running',sendAvailable:false,latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:hash('Implement the module.')});const f=await fixture(t,{initial,planner:async()=>plan('complete')});await f.start();await until(()=>f.observations()>=3);assert.equal(f.plannerCalls(),0);f.set({...f.get(),phase:'idle',sendAvailable:true});const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(f.plannerCalls(),1);assert.equal(f.sends.length,0);assert.equal(run.reports.length,0,'Existing work is not attributed to a Vanta dispatch');
});

test('a sent task completing with identical text requires a reply bound to its acknowledged user message',async t=>{
 let plans=0;const initial=observed({latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:hash('Implement the module.')});const f=await fixture(t,{initial,planner:async()=>++plans===1?plan():plan('complete')});await f.start();await until(async()=>(await f.engine.status()).run?.turns===1);const sentUser=f.get().latestUser,expected=hash(sentUser),oldBinding=initial.assistantReplyToFingerprint;
 for(const change of [{latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:oldBinding},{latestAssistant:'Unrelated old response changed',assistantFingerprint:hash('Unrelated old response changed'),assistantReplyToFingerprint:oldBinding},{assistantReplyToFingerprint:''},{assistantReplyToFingerprint:undefined}]){
  f.set({...f.get(),phase:'idle',sendAvailable:true,...change,fingerprint:'rerender-'+randomUUID()});const before=f.observations();await until(()=>f.observations()>=before+3);assert.equal(plans,1,'An old or unbound assistant response must not finish the sent task');assert.equal(f.sends.length,1);assert.equal((await f.engine.status()).run.reports.length,0);
 }
 f.set({...f.get(),latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:expected,transcript:f.get().transcript+'\nAssistant: Done',fingerprint:'new-associated-response'});const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(plans,2);assert.equal(f.sends.length,1);assert.equal(run.reports.length,1);assert.equal(run.turns,1);
});

test('a stable dispatch key binds a reply when native user-message metadata changes from Thinking to a timestamp',async t=>{
 let plans=0;const f=await fixture(t,{initial:observed({assistantReplyToFingerprint:hash('Implement the module.')}),planner:async()=>++plans===1?plan():plan('complete'),send:async(options,{get,set})=>{const text='[Vanta task: '+options.dispatchId+']\n\n'+options.prompt.trim(),raw=text+'\nThinking',key=hash('vanta-dispatch:'+options.dispatchId),after={...get(),latestUser:raw,latestUserMessageKeyFingerprint:key,transcript:get().transcript+'\nUser: '+raw,fingerprint:hash(raw),phase:'running',sendAvailable:false};set(after);return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),userMessageFingerprint:hash(raw),userMessageKeyFingerprint:key,promptFingerprint:hash(text),observation:after};}});await f.start();await until(async()=>(await f.engine.status()).run?.turns===1);const key=f.get().latestUserMessageKeyFingerprint,originalRaw=f.get().latestUser;f.set({...f.get(),phase:'idle',sendAvailable:true,latestUser:originalRaw.replace(/Thinking$/,'2:37'),latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:hash('unrelated task'),fingerprint:'unrelated-completion'});const before=f.observations();await until(()=>f.observations()>=before+3);assert.equal(plans,1);assert.equal(f.sends.length,1);assert.notEqual(hash(f.get().latestUser),hash(originalRaw));f.set({...f.get(),assistantReplyToFingerprint:key,fingerprint:'stable-dispatch-completion'});const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(run.reports.length,1);assert.equal(run.reports[0].assistantReplyToFingerprint,key);assert.equal(plans,2);assert.equal(f.sends.length,1);
});

test('a receipt with a forged stable dispatch key remains uncertain and never counts as sent',async t=>{
 const f=await fixture(t,{send:async(options,{get})=>{const text='[Vanta task: '+options.dispatchId+']\n\n'+options.prompt.trim(),key=hash('vanta-dispatch:'+randomUUID()),after={...get(),latestUser:text,latestUserMessageKeyFingerprint:key,transcript:get().transcript+'\nUser: '+text,fingerprint:hash(text),phase:'running',sendAvailable:false};return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),userMessageFingerprint:hash(text),userMessageKeyFingerprint:key,promptFingerprint:hash(text),observation:after};}});await f.start();const run=await done(f.engine);assert.equal(run.status,'uncertain');assert.equal(run.turns,0);assert.equal(run.sentCount,0);assert.equal(f.sends.length,1);assert.ok(run.pendingDispatch);assert.equal(run.reports.length,0);
});

test('changed idle conversation context discards the old plan and replans before sending once',async t=>{
 let calls=0,f;const contexts=[];f=await fixture(t,{planner:async context=>{calls++;contexts.push(context.transcript);if(calls===1){f.set({...f.get(),latestAssistant:'Revised completed response with corrected details.',assistantFingerprint:hash('Revised completed response with corrected details.'),transcript:f.get().transcript+'\nAssistant: Revised completed response with corrected details.',fingerprint:'revised-idle-context'});return {...plan(),codex_prompt:'OLD STALE PROMPT MUST NEVER SEND'};}assert.match(context.transcript,/Revised completed response with corrected details/);return {...plan(),codex_prompt:'NEW PROMPT USING THE REVISED CONTEXT'};}});await f.start();await until(async()=>(await f.engine.status()).run?.turns===1);assert.equal(calls,2);assert.equal(f.sends.length,1);assert.equal(f.sends[0].prompt,'NEW PROMPT USING THE REVISED CONTEXT');assert.notEqual(contexts[0],contexts[1]);const active=(await f.engine.status()).run;assert.equal(active.plans.length,2);const events=await readFile(path.join(f.home,'data/codex-chat-relay/runs',active.id,'events.jsonl'),'utf8');assert.match(events,/plan.discarded/);await f.engine.stop();assert.equal(f.sends.length,1);assert.equal(f.destructiveCalls(),0);
});

test('current-run progress excludes historical replies and discarded plans and binds completed reports to acknowledged dispatches',async t=>{
 let f,calls=0;const contexts=[],history='User: An earlier run.\nAssistant: ACK 1\nUser: Begin a new run.\nAssistant: READY';
 f=await fixture(t,{initial:observed({transcript:history,latestAssistant:'READY',fingerprint:hash(history),assistantFingerprint:hash('READY')}),planner:async context=>{
  contexts.push(structuredClone({...context,signal:undefined}));calls++;
  if(calls===1){f.set({...f.get(),transcript:history+'\nUpdated context',fingerprint:'updated-history'});return {...plan(),codex_prompt:'DISCARDED PLAN'};}
  if(calls===2)return {...plan(),codex_prompt:'CURRENT RUN TASK'};
  return plan('complete');
 }});
 await f.start();await until(async()=>(await f.engine.status()).run?.turns===1);const active=(await f.engine.status()).run;
 for(const context of contexts){assert.equal(context.currentRun.id,active.id);assert.equal(context.currentRun.startedAt,active.createdAt);assert.equal(context.currentRun.acknowledgedSendCount,0);assert.equal(context.currentRun.completedResponseCount,0);assert.deepEqual(context.currentRun.acknowledgedPrompts,[]);assert.deepEqual(context.currentRun.completedResponses,[]);assert.match(context.transcript,/ACK 1/);}
 assert.equal(active.plans.length,2);assert.equal(active.acknowledgedPrompts.length,1);assert.equal(active.acknowledgedPrompts[0].prompt,'CURRENT RUN TASK');assert.equal(active.acknowledgedPrompts[0].dispatchId,f.sends[0].dispatchId);
 f.set({...f.get(),phase:'idle',sendAvailable:true,latestAssistant:'Current task finished.',assistantFingerprint:hash('Current task finished.'),transcript:f.get().transcript+'\nAssistant: Current task finished.',fingerprint:'current-task-complete'});
 const run=await done(f.engine),last=contexts.at(-1).currentRun;assert.equal(run.status,'complete');assert.equal(calls,3);assert.equal(last.acknowledgedSendCount,1);assert.equal(last.completedResponseCount,1);assert.equal(last.completedResponses[0].dispatchId,last.acknowledgedPrompts[0].dispatchId);assert.equal(last.completedResponses[0].dispatchId,f.sends[0].dispatchId);assert.equal(last.completedResponses[0].text,'Current task finished.');
 const saved=JSON.parse(await readFile(path.join(f.home,'data/codex-chat-relay/runs',run.id,'state.json'),'utf8'));assert.equal(saved.acknowledgedPrompts.length,1);assert.equal(saved.reports[0].dispatchId,saved.acknowledgedPrompts[0].dispatchId);
});

test('uncertain submissions never enter the confirmed current-run ledger and legacy records remain readable',async t=>{
 let context;const f=await fixture(t,{planner:async value=>{context=value;return plan();},send:async()=>{throw Error('Receipt unavailable after input');}});await f.start();const run=await done(f.engine);assert.equal(run.status,'uncertain');assert.equal(context.currentRun.acknowledgedSendCount,0);assert.deepEqual(run.acknowledgedPrompts,[]);assert.equal(run.plans.length,1);assert.equal(run.reports.length,0);
 const file=path.join(f.home,'data/codex-chat-relay/runs',run.id,'state.json'),saved=JSON.parse(await readFile(file,'utf8'));delete saved.acknowledgedPrompts;await writeFile(file,JSON.stringify(saved));const reloaded=await f.create();assert.equal((await reloaded.status()).run.status,'uncertain');assert.equal(f.sends.length,1);assert.equal(f.plannerCalls(),1);
});

const interruption=(kind='question',changes={})=>({id:'fixture-'+kind,kind,title:'Codex notice',text:'This interruption needs attention.',controls:[{name:kind==='approval'?'Allow once':kind==='informational'?'Close':'Answer',role:'Button',enabled:true}],recovery:kind==='informational'?'dismiss':'wait',blocking:true,...changes});
const interrupted=(item=interruption(),changes={})=>observed({phase:'needs_input',hasQuestion:item.kind==='question'||item.kind==='approval',sendAvailable:false,chatIdentityVerified:true,interruption:item,...changes});
const clearInterruption=value=>({...value,phase:'idle',hasQuestion:false,sendAvailable:true,chatIdentityVerified:true,interruption:null});

test('popup questions approvals and unknown dialogs wait without input and resume only after a verified clear chat',async t=>{
 for(const kind of ['question','approval','unknown_dialog']){
  const f=await fixture(t,{initial:interrupted(interruption(kind,{recovery:'dismiss'})),planner:async()=>plan('complete'),dismissNotice:async()=>{throw Error('A human decision must never be dismissed');}});await f.start();await until(async()=>(await f.engine.status()).run?.stage==='awaiting_input');assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);assert.equal(f.recoveries.length,0);assert.equal(f.engine.busy(),true);
  f.set({...clearInterruption(f.get()),chatIdentityVerified:false});const before=f.observations();await until(()=>f.observations()>=before+3);assert.equal(f.plannerCalls(),0,'An obscured or unverified chat cannot resume');
  f.set({...f.get(),chatIdentityVerified:true});const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(f.plannerCalls(),1);assert.equal(run.currentInterruption,null);assert.ok(run.recoveryHistory.some(item=>item.type==='interruption.cleared'));assert.equal(f.recoveries.length,0);assert.equal(f.destructiveCalls(),0);
 }
 const hidden=await fixture(t,{initial:interrupted(interruption(),{chatIdentityVerified:false})});await assert.rejects(hidden.start(),/verified/i);assert.equal(hidden.plannerCalls(),0);
});

test('popup waiting preserves the acknowledged in-flight task and records its response only once',async t=>{
 let calls=0;const f=await fixture(t,{initial:observed({chatIdentityVerified:true,assistantReplyToFingerprint:hash('Implement the module.')}),planner:async()=>++calls===1?plan():plan('complete')});await f.start();await until(async()=>(await f.engine.status()).run?.turns===1);const dispatch=(await f.engine.status()).run.inFlight.dispatchId;
 f.set({...f.get(),phase:'needs_input',hasQuestion:true,sendAvailable:false,interruption:interruption('approval')});await until(async()=>(await f.engine.status()).run?.stage==='awaiting_input');assert.equal((await f.engine.status()).run.inFlight.dispatchId,dispatch);assert.equal(calls,1);assert.equal(f.sends.length,1);
 f.set({...clearInterruption(f.get()),phase:'running',sendAvailable:false});await until(async()=>(await f.engine.status()).run?.currentInterruption===null);assert.equal(calls,1);assert.equal((await f.engine.status()).run.reports.length,0);
 f.set({...clearInterruption(f.get()),latestAssistant:'The task is verified.',assistantFingerprint:hash('The task is verified.'),assistantReplyToFingerprint:hash(f.get().latestUser),transcript:f.get().transcript+'\nAssistant: The task is verified.',fingerprint:'verified-after-popup'});const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(run.reports.length,1);assert.equal(run.reports[0].dispatchId,dispatch);assert.equal(f.sends.length,1);assert.equal(run.inFlight,null);
});

test('popup informational dismissal is checkpointed once before input and reobserved before planning',async t=>{
 const item=interruption('informational');const f=await fixture(t,{initial:interrupted(item),planner:async()=>plan('complete'),dismissNotice:async(options,{get,set,home})=>{
  const latest=JSON.parse(await readFile(path.join(home,'data/codex-chat-relay/latest.json'),'utf8')),saved=JSON.parse(await readFile(path.join(home,'data/codex-chat-relay/runs',latest.id,'state.json'),'utf8'));assert.deepEqual(saved.attemptedInterruptionIds,[item.id]);assert.equal(saved.stage,'recovering');assert.equal(saved.currentInterruption.recoveryStatus,'attempting');const after=clearInterruption(get());set(after);return {completed:true,action:'dismiss_notice',interruptionId:item.id,identity,observation:after};
 }});await f.start();const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(f.recoveries.length,1);assert.equal(f.plannerCalls(),1);assert.equal(f.sends.length,0);assert.equal(run.currentInterruption,null);assert.ok(run.recoveryHistory.some(entry=>entry.type==='interruption.dismissed'));assert.ok(f.observations()>=2);
});

test('popup uncertain dismissal stays visible and never retries the same interruption',async t=>{
 for(const failure of ['throw','forged-receipt']){
  const item=interruption('informational'),f=await fixture(t,{initial:interrupted(item),planner:async()=>plan('complete'),dismissNotice:async()=>{if(failure==='throw')throw Object.assign(Error('Receipt was lost'),{uncertain:true});return {completed:true,action:'dismiss_notice',interruptionId:item.id,identity,observation:interrupted(item)};}});await f.start();await until(async()=>(await f.engine.status()).run?.currentInterruption?.recoveryStatus==='uncertain');const before=f.observations();await until(()=>f.observations()>=before+4);assert.equal(f.recoveries.length,1);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);assert.equal(f.engine.busy(),true);assert.equal((await f.engine.status()).run.stage,'awaiting_input');
  f.set(clearInterruption(f.get()));const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(f.recoveries.length,1);assert.ok(run.recoveryHistory.some(entry=>entry.type==='interruption.dismiss_failed'&&entry.uncertain));
 }
});

test('popup appearing while planning discards the stale prompt and replans after human resolution',async t=>{
 let f,calls=0;f=await fixture(t,{initial:observed({chatIdentityVerified:true}),planner:async context=>{calls++;if(calls===1){f.set({...f.get(),phase:'needs_input',hasQuestion:true,sendAvailable:false,interruption:interruption()});return {...plan(),codex_prompt:'STALE BEFORE QUESTION'};}assert.match(context.transcript,/Resolved user choice/);return {...plan(),codex_prompt:'FRESH AFTER QUESTION'};}});await f.start();await until(async()=>(await f.engine.status()).run?.stage==='awaiting_input');assert.equal(f.sends.length,0);assert.equal(calls,1);f.set({...clearInterruption(f.get()),transcript:f.get().transcript+'\nResolved user choice',fingerprint:'choice-resolved'});await until(async()=>(await f.engine.status()).run?.turns===1);assert.equal(calls,2);assert.equal(f.sends.length,1);assert.equal(f.sends[0].prompt,'FRESH AFTER QUESTION');await f.engine.stop();assert.equal(f.destructiveCalls(),0);
});

test('popup proven before native prompt input enters waiting without replaying the old plan',async t=>{
 let calls=0;const f=await fixture(t,{initial:observed({chatIdentityVerified:true}),planner:async()=>({...plan(),codex_prompt:++calls===1?'OLD UNSENT PLAN':'NEW VERIFIED PLAN'}),send:async(options,{get,set,sends})=>{if(sends.length===1){const next={...get(),phase:'needs_input',hasQuestion:true,sendAvailable:false,interruption:interruption('approval')};set(next);throw Object.assign(Error('Popup before input'),{notSent:true,uncertain:false,observation:next});}const text='[Vanta task: '+options.dispatchId+']\n\n'+options.prompt.trim(),after={...get(),phase:'running',sendAvailable:false,latestUser:text,transcript:get().transcript+'\nUser: '+text,fingerprint:hash(text)};set(after);return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),promptFingerprint:hash(text),userMessageFingerprint:hash(text),observation:after};}});await f.start();await until(async()=>(await f.engine.status()).run?.stage==='awaiting_input');assert.equal((await f.engine.status()).run.turns,0);assert.equal((await f.engine.status()).run.pendingDispatch,null);f.set(clearInterruption(f.get()));await until(async()=>(await f.engine.status()).run?.turns===1);assert.equal(f.sends.length,2);assert.equal(f.sends[1].prompt,'NEW VERIFIED PLAN');assert.equal((await f.engine.status()).run.acknowledgedPrompts.length,1);await f.engine.stop();
});

test('popup waiting never resumes across a changed identity draft or terminal provider condition',async t=>{
 for(const change of [{identity:'another-chat'},{draft:'User draft after popup'},{phase:'usage_exhausted'},{phase:'provider_error'}]){
  const f=await fixture(t,{initial:interrupted(),planner:async()=>plan('complete')});await f.start();await until(async()=>(await f.engine.status()).run?.stage==='awaiting_input');f.set({...clearInterruption(f.get()),...change});const run=await done(f.engine);assert.ok(['blocked','failed','usage_exhausted'].includes(run.status));assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);
 }
});

test('popup Stop awaits a pending dismissal and leaves Codex work untouched',async t=>{
 let entered=false,cleaned=false;const f=await fixture(t,{initial:interrupted(interruption('informational')),dismissNotice:async({signal})=>{entered=true;await new Promise(resolve=>signal.addEventListener('abort',async()=>{await pause(15);cleaned=true;resolve();},{once:true}));throw Object.assign(Error('Stopped while awaiting notice receipt'),{uncertain:true});}});await f.start();await until(()=>entered);const result=await f.engine.stop();assert.equal(cleaned,true);assert.equal(result.run.status,'stopped');assert.equal(f.recoveries.length,1);assert.equal(f.sends.length,0);assert.equal(f.destructiveCalls(),0);assert.equal(result.run.currentInterruption.recoveryStatus,'uncertain');
});

test('popup informational metadata that also reports a question cannot trigger automatic dismissal',async t=>{
 const f=await fixture(t,{initial:interrupted(interruption('informational'),{hasQuestion:true}),dismissNotice:async()=>{throw Error('Contradictory question metadata must never invoke dismissal');}});await f.start();await until(async()=>(await f.engine.status()).run?.stage==='awaiting_input');const before=f.observations();await until(()=>f.observations()>=before+3);assert.equal(f.recoveries.length,0);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);await f.engine.stop();
});

const viewReceipt=(observation,refreshed=true,reason='Verified selected window was refreshed.')=>({completed:true,action:'refresh_observation',identity,refreshed,reason,observation});

test('observation heartbeat advances on unchanged successful polls without fabricating progress',async t=>{
 let tick=Date.now();const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false,chatIdentityVerified:true}),staleObservationMs:100,clockNow:()=>tick});await f.start();await until(()=>f.observations()>=2);const first=(await f.engine.status()).run.observationStatus;tick+=40;await until(async()=>(await f.engine.status()).run.observationStatus.unchangedForMs===40);const run=(await f.engine.status()).run;assert.notEqual(run.observationStatus.lastCheckedAt,first.lastCheckedAt);assert.equal(run.observationStatus.lastChangedAt,first.lastChangedAt);assert.equal(run.observationStatus.phase,'running');assert.ok(run.observationStatus.checkDurationMs>=0);assert.equal(run.recentEvents.filter(item=>item.type==='observation').length,1);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);await f.engine.stop();
});

test('stale busy view refresh is checkpointed and only a fresh idle observation permits planning',async t=>{
 let tick=Date.now();const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false,chatIdentityVerified:true}),staleObservationMs:100,clockNow:()=>tick,planner:async()=>plan('complete'),refreshObservation:async(options,{get,set,home})=>{const latest=JSON.parse(await readFile(path.join(home,'data/codex-chat-relay/latest.json'),'utf8')),saved=JSON.parse(await readFile(path.join(home,'data/codex-chat-relay/runs',latest.id,'state.json'),'utf8'));assert.equal(saved.stage,'refreshing_view');assert.equal(saved.observationStatus.refreshCount,1);assert.equal(saved.observationStatus.lastRefreshOutcome,'refreshing');assert.equal(options.expectedObservation.phase,'running');const after={...get(),phase:'idle',sendAvailable:true,latestAssistant:'Actual completed result.',assistantFingerprint:hash('Actual completed result.'),transcript:get().transcript+'\nActual completed result.',fingerprint:'actually-refreshed'};set(after);return viewReceipt(after);}});await f.start();await until(()=>f.observations()>=2);assert.equal(f.refreshes.length,0);tick+=100;const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(f.refreshes.length,1);assert.equal(f.plannerCalls(),1);assert.equal(f.sends.length,0);assert.equal(run.observationStatus.lastRefreshOutcome,'refreshed');assert.equal(run.observationStatus.phase,'idle');assert.ok(f.observations()>=3);assert.equal(run.reports.length,0);
});

test('stale busy deferred refresh honors the cooldown and elapsed time never implies completion',async t=>{
 let tick=Date.now();const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false,chatIdentityVerified:true}),staleObservationMs:100,clockNow:()=>tick,refreshObservation:async(options,{get})=>viewReceipt(get(),false,'User activity detected; focus was not changed.')});await f.start();await until(()=>f.observations()>=2);tick+=100;await until(async()=>(await f.engine.status()).run.observationStatus.lastRefreshOutcome==='deferred');const before=f.observations();tick+=99;await until(()=>f.observations()>=before+3);assert.equal(f.refreshes.length,1);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);assert.equal((await f.engine.status()).run.stage,'waiting');tick+=1;await until(()=>f.refreshes.length===2);const next=f.observations();await until(()=>f.observations()>=next+3);assert.equal(f.refreshes.length,2);assert.equal(f.plannerCalls(),0);await f.engine.stop();
});

test('stale view refresh receipt claiming idle does not replace the independent current observation',async t=>{
 let tick=Date.now();const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false,chatIdentityVerified:true}),staleObservationMs:100,clockNow:()=>tick,refreshObservation:async(options,{get})=>viewReceipt({...get(),phase:'idle',sendAvailable:true})});await f.start();await until(()=>f.observations()>=2);tick+=100;await until(()=>f.refreshes.length===1);const before=f.observations();await until(()=>f.observations()>=before+3);assert.equal(f.plannerCalls(),0);assert.equal(f.sends.length,0);assert.equal((await f.engine.status()).run.observationStatus.phase,'running');await f.engine.stop();
});

test('stale view recovery preserves the sent task binding and records only its actual completed reply',async t=>{
 let tick=Date.now(),plans=0;const f=await fixture(t,{initial:observed({chatIdentityVerified:true,latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:hash('Implement the module.')}),staleObservationMs:100,clockNow:()=>tick,planner:async()=>++plans===1?plan():plan('complete'),refreshObservation:async(options,{get,set})=>{const after={...get(),phase:'idle',sendAvailable:true,latestAssistant:'Done',assistantFingerprint:hash('Done'),assistantReplyToFingerprint:hash(get().latestUser),fingerprint:'bound-final-reply',transcript:get().transcript+'\nAssistant: Done'};set(after);return viewReceipt(after);}});await f.start();await until(async()=>(await f.engine.status()).run?.turns===1&&(await f.engine.status()).run.observationStatus.phase==='running');const dispatch=(await f.engine.status()).run.inFlight.dispatchId;tick+=100;const run=await done(f.engine);assert.equal(run.status,'complete');assert.equal(f.sends.length,1);assert.equal(f.refreshes.length,1);assert.equal(run.reports.length,1);assert.equal(run.reports[0].dispatchId,dispatch);assert.equal(plans,2);
});

test('stale view refresh rejects a changed identity and never refreshes a popup or user draft',async t=>{
 let tick=Date.now();const mismatch=await fixture(t,{initial:observed({phase:'running',sendAvailable:false,chatIdentityVerified:true}),staleObservationMs:100,clockNow:()=>tick,refreshObservation:async(options,{get})=>({...viewReceipt({...get(),identity:'other-chat'}),identity:'other-chat'})});await mismatch.start();await until(()=>mismatch.observations()>=2);tick+=100;const failed=await done(mismatch.engine);assert.equal(failed.status,'blocked');assert.equal(failed.observationStatus.lastRefreshOutcome,'failed');assert.equal(mismatch.plannerCalls(),0);assert.equal(mismatch.sends.length,0);
 const popup=await fixture(t,{initial:interrupted(),staleObservationMs:100,clockNow:()=>tick,refreshObservation:async()=>{throw Error('Popup must not be force-refreshed');}});await popup.start();await until(async()=>(await popup.engine.status()).run.stage==='awaiting_input');tick+=500;const before=popup.observations();await until(()=>popup.observations()>=before+3);assert.equal(popup.refreshes.length,0);popup.set({...clearInterruption(popup.get()),draft:'User draft'});const stopped=await done(popup.engine);assert.equal(stopped.status,'blocked');assert.equal(popup.refreshes.length,0);
});

test('stale view refresh cancellation awaits cleanup and does not send or cancel Codex work',async t=>{
 let tick=Date.now(),entered=false,cleaned=false;const f=await fixture(t,{initial:observed({phase:'running',sendAvailable:false,chatIdentityVerified:true}),staleObservationMs:100,clockNow:()=>tick,refreshObservation:async({signal})=>{entered=true;await new Promise(resolve=>signal.addEventListener('abort',async()=>{await pause(15);cleaned=true;resolve();},{once:true}));throw Object.assign(Error('View refresh cancelled'),{name:'AbortError'});}});await f.start();await until(()=>f.observations()>=2);tick+=100;await until(()=>entered);const result=await f.engine.stop();assert.equal(cleaned,true);assert.equal(result.run.status,'stopped');assert.equal(result.run.observationStatus.lastRefreshOutcome,'cancelled');assert.equal(f.refreshes.length,1);assert.equal(f.sends.length,0);assert.equal(f.destructiveCalls(),0);
});
