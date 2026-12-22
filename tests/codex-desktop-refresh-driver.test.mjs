import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createCodexDesktopDriver} from '../tools/codex-desktop-driver.mjs';

const targetId='codex-ui:refresh-fixture';
const observation=(changes={})=>({targetId,identity:targetId,chatTitle:'Selected chat',chatIdentityVerified:true,phase:'running',transcript:'User: Task\nAssistant: Working',fingerprint:'current-view',assistantFingerprint:'current-assistant',latestAssistant:'Working',latestUser:'Task',draft:'',sendAvailable:false,hasQuestion:false,interruption:null,observationId:'view-identity',...changes});
const receipt=(changes={})=>({completed:true,action:'refresh_observation',identity:targetId,refreshed:true,reason:'Selected stale view was refreshed.',observation:observation({phase:'idle',sendAvailable:true}),...changes});
const args=(changes={})=>({targetId,expectedObservation:observation(),...changes});

test('stale-view driver requests only the verified window refresh and preserves deferred outcomes',async()=>{
 for(const refreshed of [true,false]){const actions=[],controller=new AbortController(),driver=createCodexDesktopDriver({runNative:async(request,{signal})=>{actions.push(request);assert.equal(signal,controller.signal);return receipt({refreshed,reason:refreshed?'Window refreshed.':'User is active; focus was not changed.',observation:observation()});}});const result=await driver.refreshObservation(args({signal:controller.signal}));assert.equal(result.refreshed,refreshed);assert.deepEqual(actions,[{action:'refresh_observation',targetId,expected:{identity:targetId,observationId:'view-identity'}}]);assert.equal(result.observation.phase,'running');}
});

test('stale-view driver refuses drafts questions popups and unverified targets before any native action',async()=>{
 for(const change of [{draft:'User typing'},{hasQuestion:true},{interruption:{blocking:true}},{chatIdentityVerified:false},{chatIdentityVerified:undefined},{phase:'idle'},{phase:'needs_input'},{identity:'other'},{targetId:'other'},{observationId:''},{observationId:undefined}]){let calls=0;const driver=createCodexDesktopDriver({runNative:async()=>{calls++;return receipt();}});await assert.rejects(driver.refreshObservation(args({expectedObservation:observation(change)})),error=>error.notActed===true&&error.notSent===true);assert.equal(calls,0);}
});

test('stale-view driver rejects mismatched or malformed refresh receipts without retrying or sending',async()=>{
 for(const change of [{completed:false},{action:'send'},{identity:'other'},{refreshed:'yes'},{reason:''},{observation:observation({identity:'other'})},{observation:observation({targetId:'other'})},{observation:observation({chatIdentityVerified:undefined})},{observation:observation({phase:'unknown'})},{observation:observation({draft:undefined})},{observation:observation({fingerprint:''})},{observation:null}]){const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);return receipt(change);}});await assert.rejects(driver.refreshObservation(args()),error=>error.notSent===true);assert.deepEqual(actions,['refresh_observation']);}
});

test('stale-view driver cancellation and native failures never initiate a prompt or blind retry',async()=>{
 const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);throw Error('Window identity no longer matches');}});await assert.rejects(driver.refreshObservation(args()),/identity no longer matches/);assert.deepEqual(actions,['refresh_observation']);const controller=new AbortController();controller.abort();await assert.rejects(driver.refreshObservation(args({signal:controller.signal})),error=>error.name==='AbortError');assert.deepEqual(actions,['refresh_observation']);
});

test('stale-view Python worker cancellation waits for its cleanup before rejecting without UI input', {skip:process.platform!=='win32'},async t=>{
 const folder=await mkdtemp(path.join(tmpdir(),'vanta-view-refresh-')),workerPath=path.join(folder,'worker.py'),started=path.join(folder,'started'),cleaned=path.join(folder,'cleaned');t.after(async()=>{const resolved=path.resolve(folder);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-view-refresh-[a-z0-9]+$/i);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 await writeFile(workerPath,"import json, sys, time\nfrom pathlib import Path\nrequest=json.loads(sys.stdin.read())\nassert request['action']=='refresh_observation'\nPath(__file__).with_name('started').write_text('ready')\ntry:\n time.sleep(.2)\nfinally:\n Path(__file__).with_name('cleaned').write_text('cleanup complete')\nprint(json.dumps({'ok':True,'result':{'completed':True}}))\n");
 const controller=new AbortController(),driver=createCodexDesktopDriver({workerPath}),pending=driver.refreshObservation(args({signal:controller.signal}));const outcome=pending.then(value=>({value}),error=>({error}));let began=false;const deadline=Date.now()+5000;while(Date.now()<deadline&&!began){began=await readFile(started,'utf8').then(()=>true).catch(()=>false);if(!began)await new Promise(resolve=>setTimeout(resolve,5));}assert.equal(began,true);controller.abort();const result=await outcome;assert.equal(result.error?.name,'AbortError');assert.match(result.error.message,/worker closed/);assert.equal(await readFile(cleaned,'utf8'),'cleanup complete');
});
