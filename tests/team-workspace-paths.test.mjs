import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, cp, readFile, writeFile, lstat, rm } from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
const project='team-paths';
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}

// These are full team/Computer-controller regressions. Every model response and
// file belongs to this isolated loopback fixture; no live model or user data is used.
async function fixture(t,plan){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-team-paths-'));
  for(const item of ['server.mjs','package.json','public','tools'])await cp(path.join(sourceRoot,item),path.join(root,item),{recursive:true});
  const folder=path.join(root,'projects',project);await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'main.py'),'value = "original"\n');
  await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'python'}));
  const requests=[];
  const mock=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw),system=body.messages.find(item=>item.role==='system')?.content||'';
    const role=system.match(/Your role is ([^.]+)\./)?.[1]||'Direct';requests.push({role,body});
    const calls=body.messages.some(item=>item.role==='tool')?[]:plan[role]||[];
    res.setHeader('content-type','application/x-ndjson');
    res.write(JSON.stringify({message:{role:'assistant',content:calls.length?'':'Fixture role completed with recorded tool evidence.',...(calls.length?{tool_calls:calls}:{})},done:false})+'\n');
    res.end(JSON.stringify({done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000})+'\n');
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${await freePort()}`;
  const app=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,env:{...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(base).port,OLLAMA_BASE:`http://127.0.0.1:${mock.address().port}`,OPEN_BROWSER:'0',OPENAI_API_KEY:''},stdio:['ignore','pipe','pipe']});
  const closed=new Promise(resolve=>app.once('close',resolve));let logs='';app.stdout.on('data',data=>logs+=data);app.stderr.on('data',data=>logs+=data);
  t.after(async()=>{
    if(app.exitCode===null&&app.signalCode===null)app.kill('SIGTERM');
    await Promise.race([closed,wait(5000)]);
    mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
    assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-team-paths-/);
    await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  });
  async function api(url,method='GET',body){const response=await fetch(base+url,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=null;}assert.ok(response.ok,`${response.status}: ${text}`);return {data,text};}
  let ready=false;for(let i=0;i<100;i++){try{await api('/api/teams');ready=true;break;}catch{}await wait(50);}assert.ok(ready,logs);
  async function run(){
    const {data}=await api('/api/sessions','POST',{model:'qwen3:14b'});
    const response=await api(`/api/sessions/${data.session.id}/messages`,'POST',{content:`Use six agents to improve the existing Python program in projects/${project}, inspect its files, and verify the requested edits.`,model:'qwen3:14b',agent:true,computer:true,web:false,run:false,publish:false,vision:false,cloudMode:'local',options:{think:false,num_ctx:4096}});
    const tasks=(await api('/api/teams')).data.tasks;assert.equal(tasks.length,1,response.text);const task=(await api('/api/teams/'+tasks[0].id)).data.task;
    assert.equal(task.computer,true);assert.ok(!['queued','running'].includes(task.status),JSON.stringify({status:task.status,events:task.events}));
    const results=role=>requests.filter(item=>item.role===role).at(-1)?.body.messages.filter(item=>item.role==='tool').map(item=>({name:item.tool_name,value:JSON.parse(item.content)}))||[];
    return {task,results,requests};
  }
  return {root,folder,run};
}

test('team Computer tools resolve project/display aliases to the assigned root and advertise scoped paths',async t=>{
  const f=await fixture(t,{
    Researcher:[tool('file_list',{path:project}),tool('file_list',{path:'projects/'+project}),tool('file_read',{file:project+'/main.py'}),tool('file_read',{file:'projects/'+project+'/main.py'}),tool('file_read',{file:'main.py'})],
    'Coding agent':[tool('file_write',{file:project+'/src/created.txt',content:'one canonical file'}),tool('file_write',{file:'projects/'+project+'/src/second.txt',content:'second canonical file'}),tool('file_read',{file:'src/created.txt'})]
  });
  const r=await f.run(),reads=r.results('Researcher'),writes=r.results('Coding agent');
  assert.equal(reads.length,5);assert.equal(writes.length,3);
  for(const item of [...reads,...writes])assert.ok(!item.value.error&&item.value.success!==false,JSON.stringify(item));
  for(const item of reads.slice(0,2)){assert.equal(item.value.path,'.');assert.ok(item.value.entries.some(entry=>entry.path==='main.py'));assert.match(item.value.pathCorrection,/already is project/);assert.match(item.value.pathCorrection,/path=""/);}
  for(const item of reads.slice(2)){assert.equal(item.value.content,'value = "original"\n');assert.equal(item.value.file,'main.py');}
  assert.equal(reads[2].value.requestedFile,project+'/main.py');
  assert.equal(await readFile(path.join(f.folder,'src/created.txt'),'utf8'),'one canonical file');
  assert.equal(await readFile(path.join(f.folder,'src/second.txt'),'utf8'),'second canonical file');
  assert.equal(await lstat(path.join(f.folder,project)).catch(()=>null),null);
  assert.equal(await lstat(path.join(f.folder,'projects')).catch(()=>null),null);
  for(const request of r.requests.filter(item=>['Researcher','Coding agent'].includes(item.role))){
    for(const definition of request.body.tools.filter(item=>['file_list','file_read','file_write'].includes(item.function.name))){assert.match(definition.function.description,/workspace already is the assigned project/);assert.doesNotMatch(definition.function.description,/Default:|default workspace already is projects/);}
  }
  const action=r.task.actions.find(item=>item.tool==='file_write');assert.equal(action.file,'src/created.txt');assert.equal(action.project,project);assert.equal(action.savedTo,path.join(f.folder,'src/created.txt'));
});

test('team prefix repair leaves real nested folders and competing destinations untouched',async t=>{
  const f=await fixture(t,{Researcher:[tool('file_read',{file:project+'/main.py'}),tool('file_list',{path:project})],'Coding agent':[tool('file_write',{file:project+'/main.py',content:'must not replace either file'}),tool('file_write',{file:'projects/'+project+'/new.txt',content:'must not create'})]});
  await mkdir(path.join(f.folder,project));await writeFile(path.join(f.folder,project,'main.py'),'value = "nested"\n');await mkdir(path.join(f.folder,'projects'));
  const r=await f.run();
  for(const item of [...r.results('Researcher'),...r.results('Coding agent')]){assert.equal(item.value.success,false);assert.equal(item.value.status,'needs_context');assert.equal(item.value.reason,'ambiguous_project_prefix');}
  assert.equal(await readFile(path.join(f.folder,'main.py'),'utf8'),'value = "original"\n');assert.equal(await readFile(path.join(f.folder,project,'main.py'),'utf8'),'value = "nested"\n');assert.equal(await lstat(path.join(f.folder,'new.txt')).catch(()=>null),null);
});

test('team path aliases cannot hide traversal, cross-project prefixes, credentials or repeated prefixes',async t=>{
  const bad=[project+'/../outside.txt','projects/other-project/main.py',project+'/'+project+'/main.py','projects/'+project+'/projects/'+project+'/main.py',project+'/.env','C:/outside.txt'];
  const f=await fixture(t,{'Coding agent':bad.map(file=>tool('file_write',{file,content:'must not be written'}))});
  const r=await f.run(),results=r.results('Coding agent');assert.equal(results.length,bad.length);
  for(const item of results)assert.equal(item.value.success,false,JSON.stringify(item));
  assert.equal(results[1].value.reason,'project_path_conflict');assert.equal(results[2].value.reason,'repeated_project_prefix');assert.equal(results[3].value.reason,'repeated_project_prefix');
  assert.equal(await readFile(path.join(f.folder,'main.py'),'utf8'),'value = "original"\n');for(const name of ['outside.txt',project,'projects','.env'])assert.equal(await lstat(path.join(f.folder,name)).catch(()=>null),null);
});
