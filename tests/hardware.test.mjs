import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {mkdtemp,cp,mkdir,rm,readFile} from 'node:fs/promises';

const sourceRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = ['server.mjs','public/index.html','public/app.js','public/styles.css','public/favicon.svg','public/teams.js','tools/browser-worker.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){
  const s=net.createServer();
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  const n=s.address().port;
  await new Promise(resolve=>s.close(resolve));
  return n;
}
async function testFixture({sleepMs=130,inferenceSlots='',teamParallel=''}={}){
  const folder=await mkdtemp(path.join(tmpdir(),'vanta-hardware-test-'));
  for(const f of files){const dest=path.join(folder,f);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,f),dest);}
  const captured=[];
  let active=0,maxActive=0;
  const mock=http.createServer(async (req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/tags'){res.end(JSON.stringify({models:[{name:'qwen3:14b'},{name:'qwen3.8:27b'},{name:'qwen2.5:72b'},{name:'llama3.3:70b'}]}));return;}
    if(req.url==='/api/ps'){res.end('{"models":[]}');return;}
    if(req.url!=='/api/chat'){res.writeHead(404);res.end('{}');return;}
    let data='';for await(const chunk of req)data+=chunk;
    const payload=JSON.parse(data);captured.push(payload);
    active++;maxActive=Math.max(maxActive,active);
    await delay(sleepMs);
    res.setHeader('Content-Type','application/x-ndjson');
    res.end(JSON.stringify({message:{role:'assistant',content:'Mock generation completed.'},done:true,prompt_eval_count:30,eval_count:8,total_duration:100000000})+'\n');
    active--;
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const port=await freePort();
  const app=spawn(process.execPath,['server.mjs','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'],{cwd:folder,env:{...process.env,PORT:String(port),OLLAMA_BASE:`http://127.0.0.1:${mock.address().port}`,OPEN_BROWSER:'0',VANTA_INFERENCE_SLOTS:String(inferenceSlots),VANTA_TEAM_PARALLEL:String(teamParallel)},stdio:['ignore','pipe','pipe']});
  let log='';for(const stream of [app.stderr,app.stdout])stream.on('data',chunk=>log+=String(chunk));
  const base=`http://127.0.0.1:${port}`;
  async function call(p,method='GET',body){const r=await fetch(base+p,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12000)});const text=await r.text();let parsed;try{parsed=JSON.parse(text);}catch{parsed=text;}return {status:r.status,body:parsed};}
  for(let i=0;i<100;i++){try{if((await call('/api/teams')).status===200)break;}catch{}await delay(50);if(i===99)throw new Error('App not started:\n'+log);}
  async function cleanup(){app.kill('SIGTERM');await new Promise(resolve=>{if(app.exitCode!==null)return resolve();app.once('exit',resolve);setTimeout(resolve,2500);});await new Promise(resolve=>mock.close(resolve));await rm(folder,{recursive:true,force:true});}
  return {base,call,folder,captured,getMax:()=>maxActive,cleanup,logs:()=>log};
}
async function sendMessage(f,model='qwen3:14b',extra={}){
  const created=await f.call('/api/sessions','POST',{model});assert.equal(created.status,201);
  const r=await f.call(`/api/sessions/${created.body.session.id}/messages`,'POST',{content:'Confirm you are configured.',model,...extra});
  assert.equal(r.status,200,typeof r.body==='string'?r.body.slice(0,1000):JSON.stringify(r.body));
  return r;
}
async function waitForTasks(f,ids){
 for(let i=0;i<200;i++){
   const all=await Promise.all(ids.map(id=>f.call(`/api/teams/${id}`)));
   if(all.every(r=>['completed','needs_fixes','failed'].includes(r.body.task?.status)))return all.map(r=>r.body.task);
   await delay(80);
 }
 throw Error('Team completion timed out. '+f.logs());
}

test('detected hardware and balanced 4K defaults retain opt-in 8K, large-model and offload profiles',async t=>{
  const f=await testFixture();t.after(f.cleanup);
  const status=await f.call('/api/status');assert.equal(status.status,200);
  assert.equal(status.body.ollama.preferredModel,'qwen3:14b','Routine local work should prefer the requested 14B model while retaining the installed 27B option.');
  assert.equal(status.body.performance.defaultProfile,'rtx-4k');
  assert.equal(status.body.performance.inference.max,1);
  assert.equal(status.body.performance.teamParallel,1);
  assert.ok(status.body.performance.buildWorkers>=1 && status.body.performance.buildWorkers<=32);
  assert.equal(status.body.performance.detected.source,'detected');
  assert.ok(status.body.performance.detected.cpu.length>0);
  assert.ok(status.body.performance.detected.logicalCpuThreads>=1);
  assert.ok(status.body.performance.detected.totalRamGb>0);
  await sendMessage(f);
  let last=f.captured.at(-1);
  assert.equal(last.options.num_ctx,4096);
  assert.equal(last.options.num_thread,status.body.performance.profiles['rtx-4k'].num_thread);
  assert.equal(last.keep_alive,'1h');
  assert.equal('num_gpu' in last.options,false,'Automatic offload should let Ollama select layers');
  await sendMessage(f,'qwen3:14b',{profile:'rtx-8k',options:{num_thread:'auto'}});
  last=f.captured.at(-1);
  assert.equal(last.options.num_ctx,8192);
  assert.equal(last.options.num_thread,status.body.performance.profiles['rtx-8k'].num_thread);
  await sendMessage(f,'qwen3:14b',{profile:'rtx-32k'});
  assert.equal(f.captured.at(-1).options.num_ctx,32768);
  await sendMessage(f,'qwen2.5:72b',{profile:'ram-70b'});
  last=f.captured.at(-1);
  assert.equal(last.options.num_ctx,32768);
  assert.equal(last.options.num_thread,32);
  assert.equal(last.keep_alive,'1h');
  assert.equal(last.model,'qwen2.5:72b');
  assert.equal('num_gpu' in last.options,false);
  await sendMessage(f,'llama3.3:70b',{profile:'ram-70b',keep_alive:-1,options:{num_ctx:65536,num_thread:32,num_gpu:16}});
  last=f.captured.at(-1);
  assert.equal(last.options.num_ctx,65536);
  assert.equal(last.options.num_gpu,16);
  assert.equal(last.keep_alive,-1);
  const page=await readFile(path.join(f.folder,'public','index.html'),'utf8');
  assert.match(page,/id="hardware-profile"/);
  assert.match(page,/id="model-keep-alive"/);
  assert.match(page,/value="131072"/);
  assert.match(page,/id="hardware-summary"/);
  assert.match(page,/value="rtx-4k"/);
  assert.match(page,/value="rtx-8k"/);
});

test('global inference scheduler enables four requests and queues the fifth',async t=>{
  const f=await testFixture({sleepMs:350,inferenceSlots:4,teamParallel:4});t.after(f.cleanup);
  await Promise.all(Array.from({length:6},()=>sendMessage(f)));
  assert.equal(f.getMax(),4,'The local Vanta scheduler should forward four concurrent requests, never five');
  const status=await f.call('/api/status');assert.equal(status.body.performance.inference.active,0);
  assert.equal(status.body.performance.inference.waiting,0);
});

test('four independent team jobs run concurrently, each retaining six ordered roles',async t=>{
  const f=await testFixture({sleepMs:120,inferenceSlots:4,teamParallel:4});t.after(f.cleanup);
  const ids=[];
  for(let i=0;i<5;i++){
    const created=await f.call('/api/teams','POST',{objective:`Build project number ${i} and run all six roles.`,project:`project-${i}`,type:'project',model:'qwen3:14b',profile:i===0?'ram-70b':'rtx-32k'});
    assert.equal(created.status,201,JSON.stringify(created.body));ids.push(created.body.task.id);
  }
  const active=await f.call('/api/teams');
  assert.ok(active.body.running<=4);
  const tasks=await waitForTasks(f,ids);
  assert.ok(tasks.every(task=>task.status==='completed'),tasks.map(task=>[task.status,task.events?.at(-1)]));
  assert.ok(tasks.every(task=>task.steps.length===6 && task.steps.every(step=>step.status==='completed')));
  assert.ok(f.getMax()>=2,'Independent tasks should really overlap');
  assert.ok(f.getMax()<=4);
  assert.equal(f.captured.find(c=>c.options.num_thread===32)?.options.num_ctx,32768);
});
