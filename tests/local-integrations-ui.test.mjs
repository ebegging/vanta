import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url))),sourceRoot=process.env.VANTA_CANDIDATE_ROOT||root;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const {JSDOM}=createRequire(path.join(runtime||root,'package.json'))('jsdom');
const [source,html]=await Promise.all(['integrations.js','index.html'].map(name=>readFile(path.join(sourceRoot,'public',name),'utf8')));
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));
test('Basalt settings submit only its own loopback connection and show observed readiness',async t=>{
 const f=await fixture(t,[],{statusReply:async()=>({providers:{enabled:false,basalt:{enabled:true,baseUrl:'http://127.0.0.1:8080',online:true,models:[{name:'basalt::test'}]}},coding:{engines:{}},knowledge:{ready:false}})});
 assert.equal(f.document.querySelector('#basalt-enabled').checked,true);assert.match(f.document.querySelector('#basalt-status').textContent,/1 Basalt model/);
 f.document.querySelector('#basalt-url').value='http://127.0.0.1:8081';f.document.querySelector('#basalt-settings').dispatchEvent(new f.window.Event('submit',{bubbles:true,cancelable:true}));await settle();
 const saved=f.requests.find(r=>r.url==='/api/local-integrations/basalt/config');assert.ok(saved);assert.deepEqual(JSON.parse(saved.options.body),{enabled:true,baseUrl:'http://127.0.0.1:8081'});assert.equal(f.requests.some(r=>r.url==='/api/local-integrations/provider/config'),false);
});
const stalled=(overrides={})=>({id:'job-original',engine:'cline',objective:'Implement the parser',status:'stalled',workspace:'C:\\fixture\\project',error:'No meaningful progress before the worker deadline.',health:{phase:'model',lastProgressAt:new Date(Date.now()-125000).toISOString(),lastHeartbeatAt:new Date().toISOString()},recovery:{canResume:true,reason:'Recorded files will be verified before starting a new job.',completedSteps:2,pendingSteps:0},...overrides});

async function fixture(t,initial,{statusReply}={}){
 const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'outside-only'});t.after(()=>dom.window.close());
 const {window}=dom,document=window.document,panel=document.querySelector('#settings-integrations'),requests=[],intervals=new Map();let items=initial,resumeReply=null,jobsReply=null,nextTimer=0;
 window.setInterval=(fn,delay)=>{const id=++nextTimer;intervals.set(id,{fn,delay});return id;};window.clearInterval=id=>intervals.delete(id);
 window.fetch=async(url,options={})=>{
  requests.push({url,options});let data={success:true},ok=true;
  if(url==='/api/local-integrations')data=statusReply?await statusReply():{providers:{enabled:false},coding:{engines:{}},knowledge:{ready:false}};
  else if(url==='/api/local-integrations/jobs')data=jobsReply?await jobsReply():{success:true,jobs:items};
  else if(url.endsWith('/resume')){data=resumeReply?await resumeReply():{success:false,error:'Checkpoint changed after the last update.'};ok=data.success!==false;}
  else if(url.startsWith('/api/local-integrations/jobs/'))data={success:true,job:items.find(item=>url.endsWith('/'+item.id))};
  return {ok,json:async()=>data};
 };
 window.eval(source);panel.open=true;await settle();
 return {window,document,panel,requests,intervals,setItems:value=>{items=value;},onResume:fn=>{resumeReply=fn;},onJobs:fn=>{jobsReply=fn;},refresh:async()=>{[...intervals.values()][0].fn();await settle();},card:id=>document.querySelector(`[data-job-id="${id}"]`)};
}

test('stalled job preserves the failure and shows meaningful progress separately from heartbeat and checkpoint',async t=>{
 const f=await fixture(t,[stalled()]),card=f.card('job-original');
 assert.match(card.querySelector('summary').textContent,/cline · stalled/);
 assert.match(card.querySelector('.integration-output').textContent,/No meaningful progress before the worker deadline/);
 assert.match(card.querySelector('.integration-job-health').textContent,/Phase: model · Last meaningful progress 2m \d+s ago/);
 assert.match(card.textContent,/heartbeat .* does not confirm task progress/);
 assert.match(card.querySelector('.integration-job-checkpoint').textContent,/2 completed operation\(s\), 0 unfinished/);
 assert.equal(card.querySelector('[data-job-action="resume"]').disabled,false);
 assert.equal([...f.intervals.values()][0].delay,5000);
});

test('unsafe recovery remains unavailable and cancelling remains disabled after refresh re-enables other controls',async t=>{
 const blocked=stalled({recovery:{canResume:false,reason:'An unfinished command has an uncertain outcome.',completedSteps:1,pendingSteps:1}}),stopping=stalled({id:'job-stopping',status:'cancelling',terminationError:'The owned worker is still alive.'});
 const f=await fixture(t,[blocked,stopping]);
 assert.equal(f.card(blocked.id).querySelector('[data-job-action="resume"]'),null);
 assert.match(f.card(blocked.id).querySelector('.integration-job-recovery').textContent,/unfinished command has an uncertain outcome/);
 assert.equal(f.card(stopping.id).querySelector('[data-job-action="cancel"]').disabled,true);
 assert.match(f.card(stopping.id).querySelector('.integration-output').textContent,/Worker stop failed: The owned worker is still alive/);
 await f.refresh();
 assert.equal(f.card(stopping.id).querySelector('[data-job-action="cancel"]').disabled,true);
 assert.equal(f.document.querySelector('#integrations-refresh').disabled,false);
 assert.equal(f.card(blocked.id).querySelector('[data-job-action="resume"]'),null);
});

test('Resume sends one request and shows the linked new job without converting the original failure to success',async t=>{
 const original=stalled(),f=await fixture(t,[original]);let resolveResume;
 f.onResume(()=>new Promise(resolve=>{resolveResume=()=>{const next=stalled({id:'job-recovery',status:'queued',previousJobId:original.id,error:null,health:{phase:'queue'},recovery:{canResume:false,completedSteps:2,pendingSteps:0}});f.setItems([{...original,resumedJobId:next.id,recovery:{...original.recovery,canResume:false,reason:'Recovery already started.'}},next]);resolve({success:true,job:next});};}));
 const button=f.card(original.id).querySelector('[data-job-action="resume"]');button.click();button.click();
 assert.equal(f.requests.filter(item=>item.url.endsWith('/resume')).length,1);
 assert.equal(button.disabled,true);resolveResume();await settle();
 const request=f.requests.find(item=>item.url.endsWith('/resume'));
 assert.equal(request.url,'/api/local-integrations/jobs/job-original/resume');assert.equal(request.options.method,'POST');assert.equal(request.options.body,'{}');
 assert.match(f.card(original.id).querySelector('summary').textContent,/stalled/);
 assert.match(f.card(original.id).textContent,/No meaningful progress before the worker deadline/);
 assert.match(f.card(original.id).textContent,/Continued in new job job-recovery/);
 assert.match(f.card('job-recovery').textContent,/Recovery job continuing job-original/);
 assert.match(f.document.querySelector('#integrations-notice').textContent,/Created recovery job job-recovery \(queued\). The original result remains recorded/);
});

test('a recovery conflict stays visible and untrusted diagnostics render as plain text',async t=>{
 const f=await fixture(t,[stalled({error:'<img src=x onerror="alert(1)"> Actual worker error'})]);
 f.card('job-original').querySelector('[data-job-action="resume"]').click();await settle();
 assert.match(f.document.querySelector('#integrations-notice').textContent,/Checkpoint changed after the last update/);
 assert.equal(f.card('job-original').querySelector('img'),null);
 assert.match(f.card('job-original').textContent,/<img src=x/);
 assert.match(f.card('job-original').querySelector('summary').textContent,/stalled/);
});

test('polling preserves open details, refreshes phase, and stops when the settings panel closes',async t=>{
 const f=await fixture(t,[stalled({status:'running',health:{phase:'model'}})]);
 f.card('job-original').open=true;await settle();
 f.setItems([stalled({status:'running',health:{phase:'tool',lastProgressAt:new Date().toISOString()}})]);await f.refresh();
 assert.equal(f.card('job-original').open,true);
 assert.match(f.card('job-original').querySelector('.integration-job-health').textContent,/Phase: tool/);
 f.panel.open=false;await settle();assert.equal(f.intervals.size,0);
});

test('slow provider probes do not delay jobs, periodic polling, or Stop and Resume controls',async t=>{
 const statusReply=()=>new Promise(()=>{}),f=await fixture(t,[stalled(),stalled({id:'job-running',status:'running'})],{statusReply});
 assert.ok(f.card('job-original'));assert.equal(f.card('job-original').querySelector('[data-job-action="resume"]').disabled,false);
 assert.equal(f.card('job-running').querySelector('[data-job-action="cancel"]').disabled,false);
 const count=f.requests.filter(item=>item.url==='/api/local-integrations').length;
 await f.refresh();assert.equal(f.requests.filter(item=>item.url==='/api/local-integrations').length,count);
 f.card('job-running').querySelector('[data-job-action="cancel"]').click();await settle();
 assert.equal(f.requests.filter(item=>item.url.endsWith('/job-running/cancel')).length,1);
 assert.equal(f.card('job-original').querySelector('[data-job-action="resume"]').disabled,false);
});

test('provider failures do not hide jobs or prevent retrying actual cleanup',async t=>{
 const f=await fixture(t,[stalled({status:'cancelling',cleanupError:'Could not close the local model bridge.'})],{statusReply:async()=>{throw Error('Probe unavailable.');}});
 const button=f.card('job-original').querySelector('[data-job-action="cancel"]');
 assert.equal(button.textContent,'Retry cleanup');assert.equal(button.disabled,false);
 assert.match(f.card('job-original').textContent,/Cleanup failed: Could not close/);
 button.click();await settle();assert.equal(f.requests.filter(item=>item.url.endsWith('/job-original/cancel')).length,1);
});

test('a stale poll cannot replace controls during an in-flight resume mutation',async t=>{
 const original=stalled(),f=await fixture(t,[original]);let resolvePoll,resolveResume;
 f.onJobs(()=>new Promise(resolve=>{resolvePoll=()=>resolve({success:true,jobs:[original]});}));
 const polling=f.refresh();await settle();
 f.onResume(()=>new Promise(resolve=>{resolveResume=()=>resolve({success:false,error:'Verified conflict.'});}));
 const button=f.card(original.id).querySelector('[data-job-action="resume"]');button.click();resolvePoll();await polling;
 assert.equal(button.isConnected,true);assert.equal(button.disabled,true);
 f.onJobs(null);resolveResume();await settle();assert.match(f.document.querySelector('#integrations-notice').textContent,/Verified conflict/);
});
