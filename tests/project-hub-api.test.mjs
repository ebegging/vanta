import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,cp,rm,lstat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import http from 'node:http';
import net from 'node:net';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(tmpdir(),'vanta-project-hub-tests');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=value=>createHash('sha256').update(value).digest('hex');

test('Project hub API exports recorded evidence, isolates broken projects and performs no project execution', {timeout:180000},async t=>{
  await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'api-')),home=path.join(base,'vanta');
  for(const name of ['desktop-app','python-app','software-app','broken-app'])await mkdir(path.join(home,'projects',name),{recursive:true});
  await mkdir(path.join(home,'data'),{recursive:true});
  await writeFile(path.join(home,'projects/desktop-app/vanta.project.json'),JSON.stringify({version:1,projectType:'desktop'}));
  await writeFile(path.join(home,'projects/desktop-app/main.cjs'),'throw Error("Project hub must never execute project code");\n');
  await writeFile(path.join(home,'projects/python-app/vanta.project.json'),JSON.stringify({version:1,projectType:'python'}));
  await writeFile(path.join(home,'projects/python-app/main.py'),'raise RuntimeError("Project hub must never import application code")\n');
  await mkdir(path.join(home,'projects/software-app/public'),{recursive:true});
  await writeFile(path.join(home,'projects/software-app/package.json'),JSON.stringify({name:'software-app',type:'module',main:'server.mjs',scripts:{start:'node server.mjs'}}));
  await writeFile(path.join(home,'projects/software-app/server.mjs'),'throw Error("Project hub must never start application servers");\n');
  await writeFile(path.join(home,'projects/software-app/public/index.html'),'<h1>Application interface</h1>');
  await writeFile(path.join(home,'projects/broken-app/vanta.project.json'),'{broken');
  const at='2026-11-13T20:00:00Z',project='desktop-app',sessionId='11111111-1111-4111-8111-111111111111',messageId='22222222-2222-4222-8222-222222222222';
  const sessions={sessions:[{id:sessionId,title:'PRIVATE_PROMPT_MARKER',model:'qwen3:14b',createdAt:at,updatedAt:at,messages:[{id:messageId,role:'assistant',content:'PRIVATE_RESPONSE_MARKER',createdAt:at,responseState:'completed',actions:[
    {tool:'site_write',kind:'write',project,file:'main.cjs',savedTo:'projects/desktop-app/main.cjs',success:true},
    {tool:'site_task',kind:'command',project,script:'test',success:false,exitCode:1,error:'PRIVATE_ERROR_MARKER',output:'PRIVATE_OUTPUT_MARKER',testReport:{status:'failed',framework:'unittest',testsRun:2,executed:2,passed:1,failed:1,errors:0,skipped:0}}
  ]}]}]};
  const sessionFile=path.join(home,'data/sessions.json');await writeFile(sessionFile,JSON.stringify(sessions));const sessionHash=hash(await readFile(sessionFile));
  const packaged=process.env.VANTA_TEST_EXE;
  if(!packaged)for(const name of ['server.mjs','package.json','tools','public','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,name),path.join(home,name),{recursive:true});
  let modelCalls=0;
  const ollama=http.createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/api/chat')modelCalls++;res.end(req.url==='/api/tags'||req.url==='/api/ps'?' {"models":[]}':'{}');});
  await new Promise(resolve=>ollama.listen(0,'127.0.0.1',resolve));const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const env={...process.env,VANTA_HOME:home,PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+ollama.address().port,OPENAI_API_KEY:''};
  for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_RUNTIME_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID'])delete env[key];
  const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);const origin='http://127.0.0.1:'+port;
  const api=route=>fetch(origin+route,{signal:AbortSignal.timeout(10000)});
  t.after(async()=>{
    if(child.exitCode===null){try{const saved=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(origin+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+saved.controlToken,'content-type':'application/json'},body:'{}'});}catch{}await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3500)]);if(child.exitCode===null)child.kill();}
    ollama.closeAllConnections();await new Promise(resolve=>ollama.close(resolve));assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:50});
  });
  let ready=false;const deadline=Date.now()+(packaged?120000:15000);
  while(Date.now()<deadline){try{const response=await api('/api/instance');if(response.ok){const value=await response.json();if(process.env.VANTA_TEST_BUILD_ID)assert.equal(value.buildId,process.env.VANTA_TEST_BUILD_ID);ready=true;break;}}catch{}if(child.exitCode!==null)throw Error(logs);await wait(50);}assert.ok(ready,logs);
  const inventoryResponse=await api('/api/project-hub');assert.equal(inventoryResponse.status,200);const inventory=await inventoryResponse.json();assert.equal(inventory.projects.length,4);
  const desktop=inventory.projects.find(item=>item.project===project);assert.equal(desktop.type,'desktop');assert.equal(desktop.runtime.running,false);assert.equal(desktop.counts.files,1);assert.equal(desktop.counts.failedChecks,1);
  assert.ok(inventory.projects.find(item=>item.project==='broken-app').error);
  const application=inventory.projects.find(item=>item.project==='software-app');assert.equal(application.type,'application','Browser interface files do not turn a Node application into a website.');assert.equal(application.runtime.running,false);
  const applicationDetail=await(await api('/api/project-hub?project=software-app')).json();assert.equal(applicationDetail.type,'application');assert.equal(applicationDetail.project,'software-app');assert.equal(applicationDetail.runtime.running,false);
  const applicationExport=await api('/api/project-hub/export?project=software-app');assert.equal(applicationExport.status,200);assert.equal((await applicationExport.json()).type,'application');
  const detailResponse=await api('/api/project-hub?project='+project);assert.equal(detailResponse.status,200);const detail=await detailResponse.json();assert.equal(detail.filesSaved.length,1);assert.equal(detail.checks[0].success,false);assert.equal(detail.filesSaved[0].reveal.sessionId,sessionId);assert.equal(detail.filesSaved[0].reveal.actionIndex,0);
  const exported=await api('/api/project-hub/export?project='+project);assert.equal(exported.status,200);assert.match(exported.headers.get('content-disposition'),/desktop-app-handoff\.json/);const text=await exported.text();for(const marker of ['PRIVATE_PROMPT_MARKER','PRIVATE_RESPONSE_MARKER','PRIVATE_ERROR_MARKER','PRIVATE_OUTPUT_MARKER'])assert.equal(text.includes(marker),false);assert.equal(JSON.parse(text).project,project);
  assert.equal((await api('/api/project-hub?project=..%2Fprivate')).status,400);assert.equal((await api('/api/project-hub/export?project=unknown-app')).status,404);
  const invalidReveal=await fetch(origin+'/api/project-hub/reveal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({project:'../private'})});assert.equal(invalidReveal.status,400);
  for(const asset of ['project-hub.js','project-hub.css']){const response=await api('/'+asset);assert.equal(response.status,200);assert.equal(hash(Buffer.from(await response.arrayBuffer())),hash(await readFile(path.join(source,'public',asset))));}
  assert.equal(modelCalls,0);assert.equal(hash(await readFile(sessionFile)),sessionHash);const instance=await(await api('/api/instance')).json();for(const count of Object.values(instance.busy))assert.equal(count,0);
});
