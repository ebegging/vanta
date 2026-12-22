import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,stat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function fixture(t){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-startup-')),children=[];
  for(const file of ['server.mjs','public/index.html','public/app.js','public/styles.css','public/teams.js','public/favicon.svg','tools/browser-worker.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs']){const dest=path.join(dir,file);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,file),dest);}
  const instanceFile=path.join(dir,'.vanta-runtime','instance.json');
  async function stop(child,signal='SIGTERM'){if(child.process.exitCode!==null||child.process.signalCode!==null)return;if(signal==='SIGTERM'&&child.process.connected)child.process.send({type:'vanta-shutdown'});else child.process.kill(signal);await Promise.race([child.exited,wait(3000)]);}
  t.after(async()=>{await Promise.all(children.map(child=>stop(child)));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  function launch(port,extra={}){
    const child={logs:'',process:null,exited:null};
    child.process=spawn(process.execPath,[path.join(dir,'server.mjs')],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_NODE_BINARY:process.execPath,VANTA_BUILD_ID:'startup-test-build',OPEN_BROWSER:'0',OPENAI_API_KEY:'',PORT:String(port),OLLAMA_BASE:'http://127.0.0.1:1',...extra},stdio:['ignore','pipe','pipe','ipc']});
    child.process.stdout.on('data',chunk=>child.logs+=chunk);child.process.stderr.on('data',chunk=>child.logs+=chunk);
    child.exited=new Promise(resolve=>child.process.once('exit',(code,signal)=>resolve({code,signal})));
    children.push(child);return child;
  }
  async function ready(){
    for(let i=0;i<160;i++){
      try{const record=JSON.parse(await readFile(instanceFile,'utf8'));if(record.status==='ready'){const response=await fetch(`http://127.0.0.1:${record.port}/api/instance`,{signal:AbortSignal.timeout(700)});const served=await response.json();if(served.instanceId===record.instanceId&&served.status==='ready')return served;}}catch{}
      if(children.length&&children.every(child=>child.process.exitCode!==null))throw Error(children.map(child=>child.logs).join('\n'));
      await wait(40);
    }
    throw Error('Instance did not become ready: '+children.map(child=>child.logs).join('\n'));
  }
  async function exited(child){const result=await Promise.race([child.exited,wait(6000).then(()=>null)]);assert.ok(result,'Duplicate did not exit: '+child.logs);return result;}
  return {dir,instanceFile,children,launch,ready,stop,exited};
}

test('duplicate startup verifies the existing workspace and exits without loading or rewriting saved data',async t=>{
  const f=await fixture(t),port=await freePort(),first=f.launch(port),owner=await f.ready();
  assert.equal(owner.pid,first.process.pid);assert.equal(owner.port,port);assert.equal(owner.buildId,'startup-test-build');assert.equal(owner.protocol,'vanta-local-instance-v1');assert.equal(owner.workspaceHash.length,64);
  // A live owner must remain the sole writer. A duplicate that loaded this
  // synthetic running task would incorrectly mark it interrupted at startup.
  const teamFile=path.join(f.dir,'data','agent-teams.json'),sessionFile=path.join(f.dir,'data','sessions.json');
  const teams=JSON.stringify({tasks:[{id:'existing-live-task',status:'running',events:[]}]}),sessions=JSON.stringify({sessions:[{id:'sentinel',messages:[]}]});
  await writeFile(teamFile,teams);await writeFile(sessionFile,sessions);
  const before=await Promise.all([teamFile,sessionFile,f.instanceFile].map(async file=>({file,bytes:await readFile(file,'utf8'),mtime:(await stat(file)).mtimeMs})));
  const duplicate=f.launch(port,{VANTA_BUILD_ID:'different-new-build'}),exit=await f.exited(duplicate);
  assert.equal(exit.code,0,duplicate.logs);assert.match(duplicate.logs,/already running.*existing workspace/);
  assert.equal(first.process.exitCode,null);assert.equal((await f.ready()).instanceId,owner.instanceId);
  for(const file of before){assert.equal(await readFile(file.file,'utf8'),file.bytes);assert.equal((await stat(file.file)).mtimeMs,file.mtime,'Duplicate changed '+file.file);}
});

test('an unrelated occupied preferred port gets a new loopback port, reused even after the preferred port is freed',async t=>{
  const occupied=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash:'wrong-workspace',instanceId:'unrelated-service',pid:process.pid,status:'ready'}));});
  await new Promise(resolve=>occupied.listen(0,'127.0.0.1',resolve));const preferred=occupied.address().port;
  t.after(async()=>{occupied.closeAllConnections();if(occupied.listening)await new Promise(resolve=>occupied.close(resolve));});
  const f=await fixture(t),first=f.launch(preferred),owner=await f.ready();
  assert.notEqual(owner.port,preferred);assert.equal(owner.pid,first.process.pid);assert.match(first.logs,/occupied; choosing another local dashboard port/);
  assert.equal((await fetch(`http://127.0.0.1:${preferred}/api/instance`).then(response=>response.json())).instanceId,'unrelated-service');
  const foreign=await fetch(`http://127.0.0.1:${owner.port}/api/sessions`,{method:'POST',headers:{'Content-Type':'application/json',Origin:`http://127.0.0.1:${preferred}`},body:'{}'});assert.equal(foreign.status,403);
  const local=await fetch(`http://127.0.0.1:${owner.port}/api/sessions`,{method:'POST',headers:{'Content-Type':'application/json',Origin:`http://127.0.0.1:${owner.port}`},body:JSON.stringify({model:'qwen3:14b'})});assert.equal(local.status,201);
  occupied.closeAllConnections();await new Promise(resolve=>occupied.close(resolve));
  const duplicate=f.launch(preferred);assert.equal((await f.exited(duplicate)).code,0,duplicate.logs);assert.equal((await f.ready()).instanceId,owner.instanceId);
  await assert.rejects(fetch(`http://127.0.0.1:${preferred}/api/instance`,{signal:AbortSignal.timeout(500)}));
});

test('simultaneous launches elect exactly one workspace owner and all duplicates exit successfully',async t=>{
  const f=await fixture(t),ports=await Promise.all(Array.from({length:5},()=>freePort()));const launched=ports.map(port=>f.launch(port));
  const owner=await f.ready(),winner=launched.find(child=>child.process.pid===owner.pid);assert.ok(winner);
  for(const child of launched.filter(child=>child!==winner)){const result=await f.exited(child);assert.equal(result.code,0,child.logs);assert.match(child.logs,/already running/);}
  assert.equal(launched.filter(child=>child.process.exitCode===null).length,1);assert.equal((await f.ready()).instanceId,owner.instanceId);
});

test('an early launcher IPC disconnect exits before loading saved state and releases ownership',async t=>{
  const f=await fixture(t),port=await freePort(),child=f.launch(port);child.process.disconnect();
  assert.equal((await f.exited(child)).code,0,child.logs);
  await assert.rejects(stat(path.join(f.dir,'data')),{code:'ENOENT'});
  const next=f.launch(port),owner=await f.ready();assert.equal(owner.pid,next.process.pid);assert.equal(owner.port,port);
});

test('stale runtime metadata and a crashed owner recover without taking another workspace or port',async t=>{
  const f=await fixture(t),port=await freePort();await mkdir(path.dirname(f.instanceFile),{recursive:true});
  await writeFile(f.instanceFile,JSON.stringify({app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash:'stale',instanceId:'stale',pid:99999999,port,status:'ready'}));
  const first=f.launch(port),old=await f.ready();assert.notEqual(old.instanceId,'stale');
  await f.stop(first,'SIGKILL');
  // Restore the old record if this platform cleaned it on forced termination.
  await writeFile(f.instanceFile,JSON.stringify(old));
  const second=f.launch(port),current=await f.ready();assert.equal(current.pid,second.process.pid);assert.notEqual(current.instanceId,old.instanceId);assert.equal(current.workspaceHash,old.workspaceHash);assert.equal(current.port,port);
  await f.stop(second);await assert.rejects(readFile(f.instanceFile,'utf8'),{code:'ENOENT'});
});

test('different workspaces sharing a preferred port remain independent instances',async t=>{
  const a=await fixture(t),b=await fixture(t),port=await freePort();a.launch(port);const first=await a.ready();b.launch(port);const second=await b.ready();
  assert.notEqual(first.workspaceHash,second.workspaceHash);assert.notEqual(first.pid,second.pid);assert.notEqual(first.port,second.port);assert.equal(first.port,port);
  assert.equal((await a.ready()).instanceId,first.instanceId);assert.equal((await b.ready()).instanceId,second.instanceId);
});
