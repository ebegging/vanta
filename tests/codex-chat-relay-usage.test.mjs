import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,rm,readFile,unlink,mkdir} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {createCodexChatRelay} from '../tools/codex-chat-relay.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex'),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const targetId='usage-target',identity='usage-chat',plan=status=>({status:status||'continue',phase:'BUGFIX',feature_name:'Verified next task',reasoning:'The previous response identified one issue.',codex_prompt:status==='complete'?'':'Fix the issue and verify it.'});
const observation=overrides=>({targetId,identity,chatTitle:'Existing project',phase:'idle',transcript:'User: Build project\nAssistant: Ready',fingerprint:'initial-view',assistantFingerprint:hash('Ready'),latestAssistant:'Ready',latestUser:'Build project',draft:'',sendAvailable:true,hasQuestion:false,chatIdentityVerified:true,...overrides});
const allowed=()=>({stop:false,status:'armed',message:'Ordinary usage remains available.'});
const stopped=status=>({stop:true,status:status||'reset_completed',message:'Selected reset applied; future prompts stopped; existing Codex work left alone.'});
async function until(predicate,message='Expected relay condition'){const end=Date.now()+5000;while(!await predicate()&&Date.now()<end)await pause(5);assert.ok(await predicate(),message);}
async function fixture(t,{initial=observation(),check=async()=>allowed(),planner=async()=>plan(),observe}={}){
 const home=await mkdtemp(path.join(tmpdir(),'vanta-relay-usage-'));let current=structuredClone(initial),plans=0,observations=0,statusReads=0,destructive=0;const checks=[],sends=[];
 const driver={status:async()=>({available:true,targets:[{targetId,identity,chatTitle:'Existing project'}]}),observe:async()=>{observations++;if(observe)current=await observe(current,observations);return structuredClone(current);},send:async options=>{sends.push(options);const text='[Vanta task: '+options.dispatchId+']\n\n'+options.prompt.trim();current={...current,phase:'running',sendAvailable:false,latestUser:text,transcript:current.transcript+'\nUser: '+text,fingerprint:'sent-'+sends.length};return {acknowledged:true,dispatchId:options.dispatchId,identity,receiptId:randomUUID(),userMessageFingerprint:hash(text),promptFingerprint:hash(text),observation:structuredClone(current)};},cancel:()=>{destructive++;},kill:()=>{destructive++;},close:()=>{destructive++;}};
 const policy={status:async options=>{assert.equal(options.refresh,false);statusReads++;return {available:true,snapshot:{remainingPercent:50},policy:{enabled:true,status:'armed'}};},check:async options=>{checks.push({force:options.force,signal:options.signal});return check(options,{plans,observations,sends,current,checks});}};
 const engine=await createCodexChatRelay({home,driver,usagePolicy:policy,usagePollIntervalMs:15,pollIntervalMs:5,planner:async context=>{plans++;return planner(context);}});
 t.after(async()=>{await engine.shutdown();const resolved=path.resolve(home);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-relay-usage-/);await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:30});});
 return {home,engine,checks,sends,plans:()=>plans,observations:()=>observations,statusReads:()=>statusReads,destructive:()=>destructive,get:()=>current,start:()=>engine.start({targetId,planningMode:'local',objective:'Continue this project.',plannerModel:'qwen3:8b'})};
}
async function done(f){await until(()=>!f.engine.busy());return (await f.engine.status()).run;}

test('relay usage status is cached and a terminal selected-reset latch rejects a new Start without creating a run',async t=>{
 const f=await fixture(t,{check:async()=>stopped()});const status=await f.engine.status();assert.equal(status.usage.snapshot.remainingPercent,50);assert.equal(f.checks.length,0);await assert.rejects(f.start(),/future prompts stopped/);assert.equal((await f.engine.status()).run,null);assert.equal(f.plans(),0);assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});
test('relay checks usage while waiting and stops future follow-ups without cancelling the existing Codex turn',async t=>{
 const f=await fixture(t,{initial:observation({phase:'running',sendAvailable:false}),check:async(options,{checks})=>checks.length>=3?stopped():allowed()});await f.start();const run=await done(f);assert.equal(run.status,'stopped');assert.equal(run.usagePolicy.status,'reset_completed');assert.equal(f.get().phase,'running');assert.equal(f.plans(),0);assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);assert.ok(f.checks.some(item=>item.force===false));
});
test('relay forces a fresh usage check before dispatch even when planning started with remaining usage',async t=>{
 const f=await fixture(t,{check:async(options,{plans,observations})=>options.force&&plans===1&&observations>=2?stopped():allowed()});await f.start();const run=await done(f);assert.equal(f.plans(),1);assert.equal(f.sends.length,0);assert.equal(run.pendingDispatch,null);assert.equal(run.status,'stopped');assert.ok(f.checks.filter(item=>item.force).length>=4);assert.equal(f.destructive(),0);
});
test('relay handles verified usage exhaustion after planning before interpreting a complete local plan',async t=>{
 let completed=false;const f=await fixture(t,{planner:async()=>{completed=true;return plan('complete');},check:async()=>completed?stopped():allowed()});await f.start();const run=await done(f);assert.equal(run.status,'stopped');assert.notEqual(run.status,'complete');assert.equal(run.usagePolicy.status,'reset_completed');assert.equal(f.sends.length,0);
});
test('relay checks selected reset policy before a fresh native usage-exhausted blocker can exit',async t=>{
 let nativeExhausted=false;const f=await fixture(t,{observe:async(value,count)=>{if(count>=2){nativeExhausted=true;return {...value,phase:'usage_exhausted',sendAvailable:false};}return value;},check:async options=>nativeExhausted&&options.force?stopped():allowed()});await f.start();const run=await done(f);assert.equal(nativeExhausted,true);assert.equal(run.status,'stopped');assert.equal(run.usagePolicy.status,'reset_completed');assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});
test('relay usage watcher stops only local planning when verified zero occurs during a slow planner',async t=>{
 let planning=false,localAborted=false;const f=await fixture(t,{planner:async({signal})=>{planning=true;await new Promise(resolve=>signal.addEventListener('abort',()=>{localAborted=true;resolve();},{once:true}));throw Object.assign(Error('Local planner cancelled by usage policy'),{name:'AbortError'});},check:async options=>planning&&!options.force?stopped():allowed()});await f.start();const run=await done(f);assert.equal(localAborted,true);assert.equal(run.status,'stopped');assert.equal(run.usagePolicy.status,'reset_completed');assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});
test('relay usage watcher persistence failure aborts only local planning and surfaces the storage error',async t=>{
 let f,planning=false,localAborted=false;f=await fixture(t,{planner:async({signal})=>{const {id}=JSON.parse(await readFile(path.join(f.home,'data/codex-chat-relay/latest.json'),'utf8')),state=path.join(f.home,'data/codex-chat-relay/runs',id,'state.json');await unlink(state);await mkdir(state);planning=true;await new Promise(resolve=>signal.addEventListener('abort',()=>{localAborted=true;resolve();},{once:true}));throw Error('Local planner aborted after storage failure');},check:async options=>planning&&!options.force?stopped():allowed()});await f.start();const run=await done(f);assert.equal(localAborted,true);assert.equal(run.status,'failed');assert.match(run.message,/record|linked|file/i);assert.match(run.persistenceWarning,/persisted/);assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});
test('relay reset stop preserves the acknowledged in-flight dispatch without fabricating completion or resending',async t=>{
 const f=await fixture(t,{check:async(options,{sends})=>sends.length?stopped():allowed()});await f.start();const run=await done(f);assert.equal(f.sends.length,1);assert.equal(run.sentCount,1);assert.equal(run.acknowledgedPrompts.length,1);assert.equal(run.reports.length,0);assert.ok(run.inFlight);assert.equal(run.pendingDispatch,null);assert.equal(f.get().phase,'running');assert.equal(f.destructive(),0);const saved=JSON.parse(await readFile(path.join(f.home,'data/codex-chat-relay/runs',run.id,'state.json'),'utf8'));assert.equal(saved.inFlight.dispatchId,f.sends[0].dispatchId);assert.equal(saved.status,'stopped');
});
test('relay fails closed on policy verification failures without retries that send a follow-up',async t=>{
 const f=await fixture(t,{initial:observation({phase:'running',sendAvailable:false}),check:async(options,{checks})=>{if(checks.length>1)throw Error('Account verification unavailable');return allowed();}});await f.start();const run=await done(f);assert.equal(run.status,'blocked');assert.match(run.message,/verification unavailable/);assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});
test('relay with explicitly disabled usage policy retains ordinary completion behavior',async t=>{
 const f=await fixture(t,{check:async()=>({stop:false,status:'disabled',message:'Explicitly disabled with history retained.'}),planner:async()=>plan('complete')});await f.start();const run=await done(f);assert.equal(run.status,'complete');assert.equal(f.plans(),1);assert.equal(f.sends.length,0);assert.equal(f.destructive(),0);
});
