import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(root,'server.mjs'),'utf8');
function observation(read){const start=source.indexOf('async function browserToolObservation('),end=source.indexOf('\nasync function executeComputerTool(',start);assert.ok(start>=0&&end>start);const context=vm.createContext({readFile:read,URL});vm.runInContext(source.slice(start,end)+'\nglobalThis.observe=browserToolObservation;',context);return context.observe;}
const steps=[{kind:'click',status:'completed',target:'fixture button'}],shot={full:'unused.png',url:'/api/screenshot/unused.png'};

function browserProtocol(){
  const actions=[],effects=[],url='http://127.0.0.1:12345/current';let serial=0,artifact='missing',workerStatus='completed',reads=0;
  const entry={id:'browser-fixture',key:'fixture',snapshot:null,lastUrl:url,pending:null,idleTimer:null};
  entry.child={stdin:{write(line){const {action}=JSON.parse(line);actions.push(action);for(const step of action.steps||[])effects.push(step.selector);const number=++serial;queueMicrotask(()=>entry.finish(null,{url:action.url,status:workerStatus,success:workerStatus==='completed',recoverable:workerStatus!=='completed',browserMode:'isolated',screenshotCaptured:true,snapshotId:'snapshot-'+number,documentId:'document-one',controls:[{ref:'control-'+number,selector:'#count'}],steps:(action.steps||[]).map((step,index)=>({index,kind:step.kind,status:'completed'})),completedSteps:(action.steps||[]).length,...(workerStatus==='blocked'?{httpStatus:429,retryAfter:'120'}:{}),...(workerStatus==='needs_login'?{authCheckpoint:{required:true,kind:'manual_sign_in'}}:{})}));}}};
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=','base64');
  const context=vm.createContext({URL,setTimeout,clearTimeout,randomUUID:()=> 'request-'+serial,openInteractiveBrowser:()=>entry,interactiveBrowsers:new Map([['fixture',entry]]),idleInteractiveBrowser:()=>{},closeInteractiveBrowser:()=>{throw Error('Fixture manager must not close its worker');},readFile:async()=>{reads++;if(artifact==='missing')throw Object.assign(Error('Fixture image unavailable'),{code:'ENOENT'});if(artifact==='oversize')return Buffer.alloc(14_000_001);return png;}});
  const managerStart=source.indexOf('async function interactiveBrowserJob('),managerEnd=source.indexOf('\nconst speculativeConfigFile',managerStart),observationStart=source.indexOf('async function browserToolObservation('),observationEnd=source.indexOf('\nasync function executeComputerTool(',observationStart);
  assert.ok(managerStart>=0&&managerEnd>managerStart&&observationStart>=0&&observationEnd>observationStart);
  vm.runInContext(source.slice(managerStart,managerEnd)+'\n'+source.slice(observationStart,observationEnd)+'\nglobalThis.job=interactiveBrowserJob;globalThis.observe=browserToolObservation;',context);
  return {entry,actions,effects,url,reads:()=>reads,artifact:value=>{artifact=value;},status:value=>{workerStatus=value;},async run(requested=[],extra={},vision=true){const result=await context.job('fixture',{url,steps:requested,output:shot.full,...extra},undefined,entry.id);return context.observe(result,shot,vision,{browserMode:'isolated'},entry);}};
}

test('failed worker screenshot preserves completed steps without reading or attaching a nonexistent image',async()=>{
  const observe=observation(()=>{throw Error('No image read is allowed');});
  const result=await observe({success:false,status:'needs_snapshot',recoverable:true,screenshotCaptured:false,screenshotError:'page.screenshot timed out',steps,completedSteps:1,imageBase64:'STALE'},shot,true,{browserMode:'isolated'});
  assert.equal(result.success,false);assert.equal(result.status,'needs_snapshot');assert.equal(result.screenshotUrl,null);assert.equal(result.modelCanSeeScreenshot,false);assert.equal(result.imageBase64,undefined);assert.deepEqual(result.steps,steps);assert.equal(result.completedSteps,1);assert.equal(result.screenshotError,'page.screenshot timed out');
});

test('unreadable screenshot artifact retains actions and existing blocked or login status',async()=>{
  const observe=observation(async()=>{throw Object.assign(Error('Fixture image unavailable'),{code:'ENOENT'});});
  for(const status of ['completed','blocked','needs_login']){
    const result=await observe({success:status==='completed',status,steps,completedSteps:1,screenshotCaptured:true,httpStatus:status==='blocked'?429:undefined},shot,true,{browserMode:'isolated'});
    assert.equal(result.success,false);assert.equal(result.status,status==='completed'?'needs_snapshot':status);assert.equal(result.screenshotCaptured,false);assert.equal(result.screenshotUrl,null);assert.equal(result.modelCanSeeScreenshot,false);assert.equal(result.imageBase64,undefined);assert.equal(result.completedSteps,1);assert.equal(result.snapshotId,null);assert.match(result.guidance,/steps:\[\].*do not repeat completed clicks/);
  }
});

test('server-rejected artifacts hold the browser guard until a fresh image is accepted without replay or navigation',async()=>{
  for(const reason of ['missing','oversize']){
    const f=browserProtocol();f.artifact(reason);
    const failed=await f.run([{kind:'click',selector:'#count'}]);
    assert.equal(failed.status,'needs_snapshot');assert.equal(failed.completedSteps,1);assert.equal(failed.screenshotUrl,null);assert.equal(f.entry.snapshot,null);assert.equal(f.entry.observationPending.completedSteps,1);assert.deepEqual(f.effects,['#count']);
    const repeated=await f.run([{kind:'click',selector:'#count'}],{url:'http://127.0.0.1:12345/must-not-navigate'});
    assert.equal(repeated.status,'needs_snapshot');assert.equal(repeated.priorCompletedSteps,1);assert.equal(repeated.stepsReplayed,false);assert.deepEqual(f.actions[1].steps,[]);assert.equal(f.actions[1].url,f.url);assert.deepEqual(f.effects,['#count']);assert.equal(f.entry.snapshot,null);
    f.artifact('valid');const before=f.reads(),accepted=await f.run([{kind:'click',selector:'#count'}],{},false);
    assert.equal(f.reads(),before+1,'The pending artifact must be validated even when the next model has no vision');assert.equal(accepted.status,'needs_target');assert.equal(accepted.code,'observation_required');assert.equal(accepted.success,false);assert.equal(accepted.screenshotCaptured,true);assert.equal(accepted.priorCompletedSteps,1);assert.equal(accepted.stepsReplayed,false);assert.deepEqual(f.effects,['#count']);assert.equal(f.entry.observationPending,null);assert.ok(f.entry.snapshot.snapshotId);
    const continued=await f.run([{kind:'click',selector:'#tail'}]);assert.equal(continued.status,'completed');assert.equal(continued.success,true);assert.deepEqual(f.effects,['#count','#tail']);
  }
});

test('capture-only server recovery preserves HTTP and login states and empty observation clears the image guard',async()=>{
  for(const status of ['blocked','needs_login']){
    const f=browserProtocol();await f.run([{kind:'click',selector:'#count'}]);f.status(status);f.artifact('valid');
    const result=await f.run([{kind:'click',selector:'#tail'}]);
    assert.equal(result.status,status);assert.equal(result.success,false);assert.equal(result.screenshotCaptured,true);assert.equal(result.priorCompletedSteps,1);assert.equal(result.stepsReplayed,false);assert.deepEqual(f.effects,['#count']);assert.equal(f.entry.observationPending,null);
    if(status==='blocked'){assert.equal(result.httpStatus,429);assert.equal(result.retryAfter,'120');}else assert.equal(result.authCheckpoint.required,true);
  }
  const f=browserProtocol();await f.run([{kind:'click',selector:'#count'}]);f.artifact('valid');
  const observed=await f.run([]);assert.equal(observed.status,'completed');assert.equal(observed.success,true);assert.equal(observed.screenshotCaptured,true);assert.equal(observed.completedSteps,0);assert.equal(observed.priorCompletedSteps,1);assert.deepEqual(f.effects,['#count']);assert.equal(f.entry.observationPending,null);
});

test('activity retains cooldown and screenshot statuses with the real error and retry evidence',()=>{
  const start=source.indexOf('function activityToolResult('),end=source.indexOf('\nfunction activityFinish(',start);assert.ok(start>=0&&end>start);
  const context=vm.createContext({activityEnd:(_ctx,event,fields)=>Object.assign(event,fields),activityToolPath:()=>null,publishActivity:()=>{}});
  vm.runInContext(source.slice(start,end)+'\nglobalThis.record=activityToolResult;',context);
  for(const status of ['rate_limited','needs_snapshot']){
    const event={},value={success:false,recoverable:true,status,whatHappened:'The operation did not complete.',retryAt:123456,automaticRetryScheduled:false,networkRequested:false,rateLimitSource:'local_interval',screenshotCaptured:false,completedSteps:1};
    context.record({},event,{},value,Error('Original failure'));
    assert.equal(event.status,status);assert.equal(event.error,'Original failure');assert.equal(event.summary,value.whatHappened);assert.equal(event.retryAt,123456);assert.equal(event.automaticRetryScheduled,false);assert.equal(event.completedSteps,1);
  }
});
