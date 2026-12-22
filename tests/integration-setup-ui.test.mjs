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
const [source,html]=await Promise.all(['integration-setup.js','index.html'].map(name=>readFile(path.join(sourceRoot,'public',name),'utf8')));
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));
const component=(id,values={})=>({id,label:id==='cline'?'Cline':'OpenHands',status:'missing',canInstall:true,canRepair:false,selectedByDefault:true,detail:'Not configured',...values});
const job=(values={})=>({id:'setup-one',status:'running',phase:'Installing dependencies',message:'Checking the installed packages',components:[{id:'cline',status:'running'}],events:[{at:'2026-01-01T00:00:00Z',message:'Started installation'}],updatedAt:'2026-01-01T00:00:00Z',...values});

async function fixture(t,{components=[component('cline'),component('openhands')],initialJob=null,open=true}={}){
 const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'outside-only'});t.after(()=>dom.window.close());
 const {window}=dom,document=window.document,panel=document.getElementById('settings-integration-setup'),requests=[],intervals=new Map(),replies=new Map();let timer=0,inventory={success:true,runtimeRoot:'C:\\fixture\\runtimes',components,job:initialJob},current=initialJob;
 window.setInterval=(fn,delay)=>{const id=++timer;intervals.set(id,{fn,delay});return id;};window.clearInterval=id=>intervals.delete(id);
 window.fetch=async(url,options={})=>{
  const method=options.method||'GET';requests.push({url,method,body:options.body});const key=method+' '+url;
  let data;if(replies.has(key))data=await replies.get(key)({url,method,options});
  else if(url.endsWith('/cancel')){current={...current,status:'cancelled',updatedAt:'2026-01-01T00:02:00Z'};inventory={...inventory,job:current};data={success:true,job:current};}
  else if(method==='POST'){current=job({status:'queued'});inventory={...inventory,job:current};data={success:true,job:current};}
  else if(url.includes('/jobs/'))data={success:true,job:current};
  else data=inventory;
  return {ok:data?.success!==false,json:async()=>data};
 };
 window.eval(source);if(open){panel.open=true;await settle();}
 return {window,document,panel,requests,intervals,byId:id=>document.getElementById('integration-setup-'+id),check:id=>document.querySelector(`[data-component-id="${id}"] input`),row:id=>document.querySelector(`[data-component-id="${id}"]`),on:(key,callback)=>replies.set(key,callback),off:key=>replies.delete(key),setInventory:value=>{inventory={...inventory,...value};},setJob:value=>{current=value;inventory={...inventory,job:value};},tick:async()=>{for(const entry of intervals.values())entry.fn();await settle();},refresh:async()=>{document.getElementById('integration-setup-refresh').click();await settle();}};
}

test('setup is a separate section and opening it only inspects availability',async t=>{
 const f=await fixture(t,{open:false});assert.equal(f.requests.length,0);assert.equal(f.panel.closest('#settings-integrations'),null);
 assert.ok(f.document.querySelector('script[src="/integration-setup.js"]'));assert.ok(f.document.querySelector('link[href="/integration-setup.css"]'));
 assert.equal(f.document.querySelector('[data-settings-jump="settings-integration-setup"]').textContent,'Setup');
 f.panel.open=true;await settle();assert.deepEqual(f.requests.map(item=>item.method),['GET']);assert.equal(f.byId('root').value,'C:\\fixture\\runtimes');
 assert.equal(f.byId('install').disabled,false);assert.equal(f.byId('repair').disabled,true);assert.equal(f.byId('job').hidden,true);assert.equal([...f.intervals.values()][0].delay,2000);
});

test('component states remain distinct and external diagnostics render as text',async t=>{
 const f=await fixture(t,{components:[component('cline',{status:'installed',detail:'<img src=x onerror="bad()"> Readiness unverified',actionUrl:'javascript:alert(1)'}),component('openhands',{status:'ready',canInstall:false,canRepair:true}),component('bionic',{label:'Bionic',status:'manual_step',detail:'Complete the official setup',canInstall:false,canRepair:false,actionUrl:'https://lmstudio.ai/docs/bionic'})]});
 assert.match(f.row('cline').textContent,/Installed · readiness not verified/);assert.match(f.row('cline').textContent,/<img src=x/);assert.equal(f.row('cline').querySelector('img'),null);assert.equal(f.row('cline').querySelector('a'),null);
 assert.match(f.row('openhands').textContent,/Ready/);assert.match(f.row('bionic').textContent,/Action needed/);assert.equal(f.check('bionic').disabled,true);
 const link=f.row('bionic').querySelector('a');assert.equal(link.href,'https://lmstudio.ai/docs/bionic');assert.equal(link.rel,'noopener noreferrer');
});

test('refresh preserves edited folder and checkbox choices while updating capabilities',async t=>{
 const f=await fixture(t);f.check('openhands').checked=false;f.check('openhands').dispatchEvent(new f.window.Event('change'));
 f.byId('root').value='D:\\Chosen runtime';f.byId('root').dispatchEvent(new f.window.Event('input'));
 f.setInventory({runtimeRoot:'C:\\other',components:[component('cline',{status:'ready',canInstall:false,canRepair:true}),component('openhands'),component('knowledge',{label:'Open WebUI',selectedByDefault:false})]});await f.refresh();
 assert.equal(f.byId('root').value,'D:\\Chosen runtime');assert.equal(f.check('openhands').checked,false);assert.equal(f.check('knowledge').checked,false);assert.equal(f.check('cline').checked,true);
 assert.equal(f.byId('install').disabled,true);assert.equal(f.byId('repair').disabled,false);
});

test('install submits selected installable components once and locks edits during setup',async t=>{
 const f=await fixture(t,{components:[component('cline'),component('openhands',{status:'ready',canInstall:false,canRepair:true})]});let complete;
 f.on('POST /api/local-integrations/setup',()=>new Promise(resolve=>{complete=()=>resolve({success:true,job:job({status:'queued'})});}));
 f.byId('install').click();f.byId('install').click();assert.equal(f.requests.filter(item=>item.method==='POST').length,1);assert.equal(f.byId('root').disabled,true);assert.equal(f.check('cline').disabled,true);
 const sent=JSON.parse(f.requests.find(item=>item.method==='POST').body);assert.deepEqual(sent,{components:['cline'],mode:'install',runtimeRoot:'C:\\fixture\\runtimes'});
 complete();await settle();assert.match(f.byId('job-title').textContent,/queued/);assert.equal(f.byId('install').disabled,true);assert.equal(f.byId('cancel').hidden,false);assert.equal(f.byId('cancel').disabled,false);
});

test('a lost start response refreshes the recorded job without retrying installation',async t=>{
 const f=await fixture(t);f.on('POST /api/local-integrations/setup',async()=>{f.setJob(job({status:'queued'}));throw Error('Network response lost');});
 f.byId('install').click();await settle();
 assert.equal(f.requests.filter(item=>item.method==='POST').length,1);assert.equal(f.requests.filter(item=>item.method==='GET'&&item.url==='/api/local-integrations/setup').length,2);
 assert.equal(f.byId('job').dataset.state,'queued');assert.equal(f.byId('install').disabled,true);assert.equal(f.byId('cancel').hidden,false);assert.match(f.byId('notice').textContent,/Network response lost/);
});

test('repair submits only selected repairable components and validates an absolute runtime path',async t=>{
 const f=await fixture(t,{components:[component('cline',{status:'needs_repair',canRepair:true}),component('openhands',{canRepair:false})]});
 f.byId('root').value='relative-folder';f.byId('repair').click();await settle();assert.equal(f.requests.filter(item=>item.method==='POST').length,0);assert.match(f.byId('notice').textContent,/absolute runtime folder/);
 f.byId('root').value='D:/Runtime files';f.byId('repair').click();await settle();const sent=JSON.parse(f.requests.find(item=>item.method==='POST').body);assert.deepEqual(sent,{components:['cline'],mode:'repair',runtimeRoot:'D:/Runtime files'});
});

test('job polling retains partial errors, activity, and explicit action-needed outcomes',async t=>{
 const f=await fixture(t,{initialJob:job()});let updates=0;f.document.addEventListener('vanta-integrations-updated',()=>updates++);
 f.setJob(job({status:'partial',phase:'Verification',message:'One component needs attention',updatedAt:'2026-01-01T00:01:00Z',error:'Existing credentials were rejected; no credentials replaced.',components:[{id:'cline',status:'completed'},{id:'openhands',status:'manual_step',detail:'Close the existing service and try repair.'}],events:[{message:'<script>unsafe</script> Package check failed'}]}));await f.tick();
 assert.equal(f.byId('job').dataset.state,'partial');assert.match(f.byId('job-title').textContent,/needs attention/);assert.match(f.byId('error').textContent,/credentials were rejected/);assert.match(f.byId('results').textContent,/Action needed/);
 assert.equal(f.byId('log').querySelector('script'),null);assert.match(f.byId('log').textContent,/<script>/);assert.equal(f.byId('progress').value,2);assert.equal(f.byId('cancel').hidden,true);assert.equal(updates,1);
 await f.refresh();assert.match(f.byId('error').textContent,/no credentials replaced/);
});

test('completed transport status does not present unresolved components as ready',async t=>{
 const f=await fixture(t,{initialJob:job({status:'completed',components:[{id:'cline',status:'installed',detail:'Packages installed; model not configured.'},{id:'openhands',status:'model_needed'}]})});
 assert.match(f.byId('job-title').textContent,/needs attention/);assert.equal(f.byId('job').dataset.state,'partial');assert.match(f.byId('results').textContent,/readiness not verified/);assert.match(f.byId('results').textContent,/Model needed/);
});

test('restart-required outcomes remain partial and pending cleanup blocks new setup until confirmed',async t=>{
 const f=await fixture(t,{initialJob:job({status:'partial',cleanupPending:true,components:[{id:'core',status:'restart_required',detail:'Repair is queued for the next launch.'}]})});
 assert.equal(f.byId('install').disabled,true);assert.equal(f.byId('cancel').hidden,true);assert.match(f.byId('results').textContent,/Restart required/);assert.match(f.byId('phase').textContent,/installer cleanup/);assert.equal(f.byId('progress').value,1);
 f.setJob(job({status:'partial',cleanupPending:false,updatedAt:'2026-01-01T00:01:00Z',components:[{id:'core',status:'restart_required'}]}));await f.tick();
 assert.equal(f.byId('install').disabled,false);assert.equal(f.byId('job').dataset.state,'partial');
});

test('successful dependency installation completes setup without claiming API readiness',async t=>{
 const f=await fixture(t,{initialJob:job({status:'completed',components:[{id:'cline',status:'installed'},{id:'openhands',status:'unchanged'}]})});
 assert.equal(f.byId('job').dataset.state,'completed');assert.equal(f.byId('progress').value,2);assert.match(f.byId('results').textContent,/readiness not verified/);assert.match(f.byId('results').textContent,/Verified · unchanged/);
});

test('cancel sends one request and old polls cannot restore the running state',async t=>{
 const f=await fixture(t,{initialJob:job()});let oldPoll,completeCancel;
 f.on('GET /api/local-integrations/setup/jobs/setup-one',()=>new Promise(resolve=>{oldPoll=()=>resolve({success:true,job:job()});}));
 const polling=f.tick();await settle();f.on('POST /api/local-integrations/setup/jobs/setup-one/cancel',()=>new Promise(resolve=>{completeCancel=()=>resolve({success:true,job:job({status:'cancelled',updatedAt:'2026-01-01T00:02:00Z'})});}));
 f.byId('cancel').click();f.byId('cancel').click();assert.equal(f.requests.filter(item=>item.method==='POST').length,1);oldPoll();await polling;assert.equal(f.byId('cancel').disabled,true);
 completeCancel();await settle();assert.equal(f.byId('job').dataset.state,'cancelled');assert.equal(f.byId('cancel').hidden,true);
});

test('failed status polling leaves setup active and error details visible',async t=>{
 const f=await fixture(t,{initialJob:job()});f.on('GET /api/local-integrations/setup/jobs/setup-one',async()=>{throw Error('Connection unavailable');});await f.tick();
 assert.equal(f.byId('job').dataset.state,'running');assert.equal(f.byId('install').disabled,true);assert.equal(f.byId('cancel').disabled,false);assert.match(f.byId('notice').textContent,/not been marked complete/);
});

test('an old inventory response cannot replace a newly accepted job or overwrite selections',async t=>{
 const f=await fixture(t);let resolveInventory;
 f.on('GET /api/local-integrations/setup',()=>new Promise(resolve=>{resolveInventory=()=>resolve({success:true,runtimeRoot:'C:\\stale',components:[],job:job({id:'old-job',status:'completed'})});}));
 const refreshing=f.refresh();await settle();f.byId('install').click();await settle();resolveInventory();await refreshing;
 assert.equal(f.byId('job').dataset.state,'queued');assert.equal(f.byId('root').value,'C:\\fixture\\runtimes');assert.ok(f.check('cline'));assert.match(f.byId('job-title').textContent,/queued/);
});

test('reopening restores recorded work while closing the section stops polling only',async t=>{
 const f=await fixture(t,{initialJob:job()});f.panel.open=false;await settle();assert.equal(f.intervals.size,0);assert.equal(f.requests.filter(item=>item.method==='POST').length,0);
 f.setJob(job({status:'interrupted',error:'Vanta closed before verification completed.'}));f.panel.open=true;await settle();assert.equal(f.intervals.size,1);assert.equal(f.byId('job').dataset.state,'interrupted');assert.match(f.byId('error').textContent,/before verification/);
});

test('failed installation submission remains visible and returns controls for correction',async t=>{
 const f=await fixture(t);f.on('POST /api/local-integrations/setup',async()=>({success:false,error:'An active coding task must finish first.'}));f.byId('install').click();await settle();
 assert.match(f.byId('notice').textContent,/active coding task/);assert.equal(f.byId('install').disabled,false);assert.equal(f.byId('root').disabled,false);assert.equal(f.byId('job').hidden,true);
});
