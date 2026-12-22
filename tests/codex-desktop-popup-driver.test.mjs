import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createCodexDesktopDriver} from '../tools/codex-desktop-driver.mjs';

const targetId='codex-ui:popup-fixture';
const interruption=(changes={})=>({id:'notice-1',kind:'informational',title:'Information',text:'A recognized informational notice.',controls:[{name:'Close',role:'Button',enabled:true}],recovery:'dismiss',blocking:true,...changes});
const observation=(changes={})=>({targetId,identity:targetId,chatTitle:'Selected chat',chatIdentityVerified:true,phase:'needs_input',transcript:'User: Task\nAssistant: Done',fingerprint:'chat-transcript',assistantFingerprint:'assistant-reply',latestAssistant:'Done',latestUser:'Task',draft:'',sendAvailable:false,hasQuestion:false,interruption:interruption(),...changes});
const cleared=()=>observation({phase:'idle',sendAvailable:true,interruption:null});
const receipt=(request,after=cleared())=>({completed:true,action:'dismiss_notice',interruptionId:request.expected.interruptionId,identity:targetId,observation:after});
const args=changes=>({targetId,expectedObservation:observation(),...changes});

test('popup driver dismisses only a freshly verified informational notice and never sends a prompt',async()=>{
 const requests=[],controller=new AbortController(),driver=createCodexDesktopDriver({runNative:async(request,options)=>{requests.push(request);assert.equal(options.signal,controller.signal);return request.action==='observe'?observation():receipt(request);}});
 const result=await driver.dismissNotice(args({signal:controller.signal}));assert.equal(result.completed,true);assert.deepEqual(requests.map(item=>item.action),['observe','dismiss_notice']);assert.deepEqual(requests[1],{action:'dismiss_notice',targetId,expected:{identity:targetId,interruptionId:'notice-1'}});assert.equal(requests.some(item=>item.action==='send'),false);
});

test('popup driver rejects questions approvals unknown dialogs and unverified identities without invoking controls',async()=>{
 for(const change of [{interruption:interruption({kind:'question'})},{interruption:interruption({kind:'approval'})},{interruption:interruption({kind:'unknown_dialog'})},{interruption:interruption({recovery:'wait'})},{interruption:interruption({blocking:false})},{interruption:interruption({id:''})},{chatIdentityVerified:false},{chatIdentityVerified:undefined},{draft:'A user draft'},{hasQuestion:true},{phase:'idle'},{identity:'different-chat'}]){
  const requests=[],driver=createCodexDesktopDriver({runNative:async request=>{requests.push(request);return observation();}});await assert.rejects(driver.dismissNotice(args({expectedObservation:observation(change)})),error=>error.uncertain===false&&error.notActed===true);assert.equal(requests.length,0);
 }
});

test('popup driver rechecks the notice and rejects a changed target or popup before input',async()=>{
 for(const change of [{identity:'different-chat'},{targetId:'codex-ui:other'},{interruption:interruption({id:'new-notice'})},{interruption:interruption({kind:'approval'})},{chatIdentityVerified:false},{draft:'New user draft'},{interruption:null,phase:'idle'}]){
  const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);return observation(change);}});await assert.rejects(driver.dismissNotice(args()),error=>error.notActed===true&&error.uncertain===false);assert.deepEqual(actions,['observe']);
 }
});

test('popup driver requires a verified dismissal receipt and never retries ambiguous results',async()=>{
 for(const mode of ['no-completion','wrong-action','wrong-id','wrong-identity','same-notice','hidden-chat','changed-chat','draft','missing-observation']){
  const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);if(request.action==='observe')return observation();const value=receipt(request);if(mode==='no-completion')value.completed=false;if(mode==='wrong-action')value.action='send';if(mode==='wrong-id')value.interruptionId='another';if(mode==='wrong-identity')value.identity='codex-ui:other';if(mode==='same-notice')value.observation=observation();if(mode==='hidden-chat')value.observation.chatIdentityVerified=false;if(mode==='changed-chat')value.observation.identity='codex-ui:other';if(mode==='draft')value.observation.draft='new draft';if(mode==='missing-observation')delete value.observation;return value;}});
  await assert.rejects(driver.dismissNotice(args()),error=>error.uncertain===true);assert.deepEqual(actions,['observe','dismiss_notice']);
 }
});

test('popup driver preserves an uncertain native error and cancellation never creates a dismissal retry',async()=>{
 const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);if(request.action==='observe')return observation();throw Object.assign(Error('Native dismissal receipt was lost'),{uncertain:true});}});await assert.rejects(driver.dismissNotice(args()),error=>error.uncertain===true&&/receipt was lost/.test(error.message));assert.deepEqual(actions,['observe','dismiss_notice']);
 const controller=new AbortController();controller.abort();await assert.rejects(driver.dismissNotice(args({signal:controller.signal})),error=>error.name==='AbortError');assert.deepEqual(actions,['observe','dismiss_notice']);
});

test('popup driver returns a proven pre-input interruption for the relay without invoking Send',async()=>{
 const actions=[],current=observation({interruption:interruption({kind:'approval',recovery:'wait'}),hasQuestion:true}),driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);return current;}});await assert.rejects(driver.send({targetId,expectedObservation:cleared(),prompt:'Must not be typed',dispatchId:randomUUID()}),error=>error.notSent===true&&error.uncertain===false&&error.observation===current);assert.deepEqual(actions,['observe']);
 const blocked=observation({phase:'idle',sendAvailable:true});await assert.rejects(driver.send({targetId,expectedObservation:blocked,prompt:'Must not be typed',dispatchId:randomUUID()}),error=>error.notSent===true);assert.deepEqual(actions,['observe']);
});
