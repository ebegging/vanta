import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = ['server.mjs','public/index.html','public/app.js','public/styles.css','public/activity.js','public/activity.css','public/project-hub.js','public/project-hub.css','tools/project-hub.mjs','tools/electron-project-check.mjs','public/favicon.svg','public/teams.js','tools/browser-worker.mjs','tools/python-test-runner.py','tools/captcha-demo-worker.mjs','tools/captcha-research.mjs','tools/local-files.mjs','tools/local-edit-controller.mjs','tools/python-builder.mjs','tools/git-agent.mjs','tools/python-project-templates.mjs','tools/project-preview.mjs','tools/project-preview-native.py','tools/desktop-worker.py','public/research.js','package.json','tests/agent-teams.test.mjs','tools/project-inspector.mjs','tools/command-journal.mjs'];
function sleep(t){return new Promise(resolve=>setTimeout(resolve,t));}
async function port(){
  const server=net.createServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const value=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return value;
}
async function api(base,endpoint,{method='GET',body,timeoutMs=8000}={}){
  const r=await fetch(base+endpoint,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(timeoutMs)});
  const value=await r.json().catch(()=>({}));
  return {code:r.status,value};
}
async function waitStatus(base){
  for(let i=0;i<110;i++){
    try{const r=await api(base,'/api/teams');if(r.code===200)return;}
    catch{}
    await sleep(90);
  }
  throw Error('Local test server never became ready.');
}
async function waitTask(base,id,expected){
  for(let i=0;i<780;i++){
    const r=await api(base,`/api/teams/${id}`);
    if(r.code===200 && expected.includes(r.value.task.status))return r.value.task;
    await sleep(100);
  }
  throw Error('Timed out waiting for agent task.');
}
async function startMockOllama(titleToReplace){
  const mock=http.createServer(async (req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags'){res.end(JSON.stringify({models:[{name:'qwen3:14b'}]}));return;}
    if(req.url==='/api/ps'){res.end(JSON.stringify({models:[]}));return;}
    if(req.url!=='/api/chat'){res.writeHead(404);res.end('{}');return;}
    let body='';for await (const chunk of req)body+=chunk;
    let payload;try{payload=JSON.parse(body);}catch{res.writeHead(400);res.end('{}');return;}
    const system=payload.messages?.find(item=>item.role==='system')?.content||'';
    const role=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'].find(n=>system.includes(`Your role is ${n}.`))||'Unknown';
    const isImproving=system.includes('SELF-IMPROVEMENT:');
    const user=payload.messages?.find(item=>item.role==='user')?.content||'';
    const name=user.match(/PROJECT: ([a-z0-9-]+)/)?.[1] || 'team-site';
    const hadTool=payload.messages?.some(item=>item.role==='tool');
    const calls=[];
    if(role==='Coding agent'&&!hadTool){
      if(isImproving){
        calls.push({function:{name:'site_patch',arguments:{project:name,file:'public/index.html',search:titleToReplace,replacement:'<title>Vanta — Multi-agent Local AI Studio</title>'}}});
      }else{
        calls.push({function:{name:'site_patch',arguments:{project:name,file:'index.html',search:`<h1>${name}</h1>`,replacement:'<h1>Built by six agents</h1>'}}});
      }
    }
    // Return valid Ollama NDJSON chunks, including structured tool call metadata.
    res.setHeader('content-type','application/x-ndjson');
    if(calls.length)res.write(JSON.stringify({message:{role:'assistant',content:'',tool_calls:calls},done:false})+'\n');
    else res.write(JSON.stringify({message:{role:'assistant',content:`${role}: completed focused tasks, based on actual tool/test outputs.`},done:false})+'\n');
    res.end(JSON.stringify({done:true,prompt_eval_count:100,eval_count:32,eval_duration:1000000000,total_duration:1500000000})+'\n');
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  return {server:mock,base:`http://127.0.0.1:${mock.address().port}`};
}
async function setup(){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-agent-team-'));
  for(const file of files){
    const dest=path.join(root,file);await mkdir(path.dirname(dest),{recursive:true});
    await cp(path.join(sourceRoot,file),dest);
  }
  // Source snapshots must include actual server dependencies, including newly added tools.
  for(const folder of ['public','tools'])await cp(path.join(sourceRoot,folder),path.join(root,folder),{recursive:true});
  const originalTitle=(await readFile(path.join(root,'public','index.html'),'utf8')).match(/<title>[^<]*<\/title>/)?.[0];
  assert.ok(originalTitle,'Fixture needs a document title for its staged change.');
  const mock=await startMockOllama(originalTitle);
  const appPort=await port();
  const env={...process.env};
  // Source fixtures own their workspace even when this suite is launched from
  // an exported package or an isolated executable-verification process.
  for(const key of Object.keys(env))if(key.startsWith('VANTA_')&&!['VANTA_CANDIDATE_ROOT','VANTA_INTEGRATION_NESTED'].includes(key))delete env[key];
  Object.assign(env,{VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(appPort),OLLAMA_BASE:mock.base,OPEN_BROWSER:'0',OPENAI_API_KEY:''});
  const app=spawn(process.execPath,['server.mjs','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
  let logs='';app.stderr.on('data',chunk=>logs+=chunk.toString());app.stdout.on('data',chunk=>logs+=chunk.toString());
  const base=`http://127.0.0.1:${appPort}`;
  try {await waitStatus(base);}catch(e){throw Error(`${e.message}\n${logs}`);}
  async function cleanup(){app.kill('SIGTERM');await new Promise(resolve=>{if(app.exitCode!=null)return resolve();app.once('exit',resolve);setTimeout(resolve,2500);});await new Promise(resolve=>mock.server.close(resolve));await rm(root,{force:true,recursive:true});}
  return {root,base,cleanup,logs:()=>logs};
}

test('six-agent project flow is sequential, persists memory and retains chat API',async t=>{
  const f=await setup();t.after(f.cleanup);
  const before=await api(f.base,'/api/sessions');assert.equal(before.code,200);
  const newTask=await api(f.base,'/api/teams',{method:'POST',body:{objective:'Build a clear homepage in the test project.',project:'team-site',type:'project',model:'qwen3:14b',web:false,run:false}});
  assert.equal(newTask.code,201,JSON.stringify(newTask.value));
  const task=await waitTask(f.base,newTask.value.task.id,['completed','failed','needs_fixes']);
  assert.equal(task.status,'completed',JSON.stringify(task.events));
  assert.equal(task.steps.length,6);
  assert.ok(task.steps.every(step=>step.status==='completed'));
  assert.ok(task.steps.find(step=>step.id==='coder').calls>0);
  assert.ok(task.validation.passed);
  const html=await readFile(path.join(f.root,'projects','team-site','index.html'),'utf8');
  assert.match(html,/Built by six agents/);
  const memory=await api(f.base,'/api/team-memory?project=team-site');
  assert.equal(memory.code,200);assert.equal(memory.value.entries.length,1);
  assert.equal((await api(f.base,'/api/status')).value.teams.roles,6);
});

test('self-improvement stages edits, requires approval, backs up and rolls back source',{skip:process.env.VANTA_INTEGRATION_NESTED === '1' ? 'Nested candidate tests check the current source without assuming original title.' : false},async t=>{
  const f=await setup();t.after(f.cleanup);
  const original=await readFile(path.join(f.root,'public','index.html'),'utf8');
  const requested=await api(f.base,'/api/teams',{method:'POST',body:{objective:'Improve Vanta website title in a staged copy.',type:'self-improve',model:'qwen3:14b',run:false,web:false}});
  assert.equal(requested.code,201,JSON.stringify(requested.value));
  const id=requested.value.task.id;
  const beforeApproval=await waitTask(f.base,id,['awaiting_approval','needs_fixes','failed','completed']);
  assert.equal(beforeApproval.status,'awaiting_approval',JSON.stringify(beforeApproval.validation));
  assert.deepEqual(await readFile(path.join(f.root,'projects',beforeApproval.project,'tools','research-documents.mjs')),
    await readFile(path.join(sourceRoot,'tools','research-documents.mjs')),'Staged updates must preserve the real research reader module');
  for(const file of ['tools/python-test-runner.py','tests/agent-teams.test.mjs']){
    assert.deepEqual(await readFile(path.join(f.root,'projects',beforeApproval.project,file)),await readFile(path.join(sourceRoot,file)),`Snapshot must include required integration dependency ${file}`);
    assert.ok(beforeApproval.snapshotManifest.some(entry=>entry.path===file),`Snapshot manifest must track ${file}`);
  }
  assert.ok(beforeApproval.proposal.changes.some(change=>change.file==='public/index.html'));
  assert.equal(await readFile(path.join(f.root,'public','index.html'),'utf8'),original,'production should remain unchanged');
  // Approval and rollback hash/back up the complete source tree. Their HTTP
  // deadline must allow that disk work, including exported-package fixtures.
  const approved=await api(f.base,`/api/teams/${id}/approve`,{method:'POST',body:{},timeoutMs:30000});
  assert.equal(approved.code,200,JSON.stringify(approved.value));
  assert.equal(approved.value.update.state,'source_applied');
  assert.equal(approved.value.update.mode,'source');assert.equal(approved.value.update.canRebuild,false);
  assert.match(approved.value.note,/no executable to rebuild/);
  const changed=await readFile(path.join(f.root,'public','index.html'),'utf8');
  assert.match(changed,/Multi-agent Local AI Studio/);
  assert.notEqual(changed,original);
  const saved=await readFile(path.join(f.root,'data','upgrade-backups',id,'public','index.html'),'utf8');
  assert.equal(saved,original);
  const restored=await api(f.base,`/api/teams/${id}/rollback`,{method:'POST',body:{},timeoutMs:30000});
  assert.equal(restored.code,200,JSON.stringify(restored.value));
  assert.equal(restored.value.update.state,'source_applied');assert.equal(restored.value.update.direction,'rollback');
  assert.equal(await readFile(path.join(f.root,'public','index.html'),'utf8'),original);
});

test('Run-enabled Vanta improvement executes integration tests before staging', {skip:process.env.VANTA_INTEGRATION_NESTED === '1' ? 'Avoid recursive nested test suite.' : false}, async t=>{
  const f=await setup();t.after(f.cleanup);
  const created=await api(f.base,'/api/teams',{method:'POST',body:{objective:'Propose a small safe title update to test Run validation.',type:'self-improve',model:'qwen3:14b',web:false,run:true}});
  assert.equal(created.code,201);
  const finished=await waitTask(f.base,created.value.task.id,['awaiting_approval','needs_fixes','failed','completed']);
  assert.equal(finished.status,'awaiting_approval',JSON.stringify(finished.validation));
  assert.ok(finished.validation.checks.some(text=>text.startsWith('Vanta integration tests: passed')));
});

test('agent team API rejects unauthorized approval and invalid project slug',async t=>{
  const f=await setup();t.after(f.cleanup);
  const invalid=await api(f.base,'/api/teams',{method:'POST',body:{objective:'Build a safe test website.',type:'project',project:'../bad',model:'qwen3:14b'}});
  assert.equal(invalid.code,400);
  const created=await api(f.base,'/api/teams',{method:'POST',body:{objective:'Create another small project.',type:'project',project:'safe-site',model:'qwen3:14b'}});
  assert.equal(created.code,201);
  const rejected=await api(f.base,`/api/teams/${created.value.task.id}/approve`,{method:'POST',body:{}});
  assert.equal(rejected.code,409);
});
