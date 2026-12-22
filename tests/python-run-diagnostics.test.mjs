import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sha=text=>createHash('sha256').update(text).digest('hex');
const normalized=text=>String(text||'').replaceAll('\r\n','\n');
async function port(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const value=socket.address().port;await new Promise(resolve=>socket.close(resolve));return value;}
async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-python-diagnostics-'));
 for(const file of ['server.mjs','package.json','public','tools','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,file),path.join(root,file),{recursive:true});
 let code='',inferences=0;
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);inferences++;
  const hadTool=body.messages.some(message=>message.role==='tool');
  const calls=hadTool?[]:[{function:{name:'python_run',arguments:{code}}}];
  res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:hadTool?'The actual process result is recorded.':'',...(calls.length?{tool_calls:calls}:{})},done:true})+'\n');
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await port();
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(base).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_OPENAI_TEST_BASE','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER'])delete env[key];
 const child=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
 t.after(async()=>{
  if(child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3000)]);}
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-python-diagnostics-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 });
 async function api(route,body){const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await r.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:r.status,text,data};}
 let ready=false;for(let attempt=0;attempt<100;attempt++){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200){ready=true;break;}}catch{}await wait(50);}assert.ok(ready,logs);
 async function run(sourceCode){
  code=sourceCode;inferences=0;const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const id=created.data.session.id;
  const response=await api('/api/sessions/'+id+'/messages',{content:'Inspect this isolated Python process result.',model:'qwen3:14b',agent:true,computer:true,web:false,run:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});assert.equal(response.status,200,response.text);
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,response.text);
  const saved=(await api('/api/sessions/'+id)).data.session.messages.at(-1),action=saved.actions.find(item=>item.tool==='python_run');assert.ok(action,JSON.stringify(saved));
  assert.deepEqual(action,done.message.actions.find(item=>item.tool==='python_run'),'Reload must preserve the authoritative process diagnostics.');
  return {id,action,saved,inferences};
 }
 return {root,run};
}

test('a real Python assertion preserves traceback, source identity and failure after reload',async t=>{
 const f=await fixture(t),code='assert False, "fixture modal title was not ready"\n';
 const {action,inferences}=await f.run(code);
 assert.equal(action.success,false);assert.equal(action.exitCode,1);assert.match(action.stderr,/Traceback/);assert.match(action.stderr,/AssertionError: fixture modal title was not ready/);
 assert.match(action.error,/fixture modal title was not ready/);assert.match(action.diagnostics,/AssertionError/);
 assert.equal(action.codeSha256,sha(code));assert.ok(action.workspaceIntent);assert.equal(typeof action.workspace,'string');assert.match(action.command,/-I -X utf8 -u -$/);assert.equal(action.outputTruncated,false);assert.equal(inferences,2);
});

test('a Python process that reports its failure only on stdout retains that explanation',async t=>{
 const f=await fixture(t);const {action}=await f.run('import sys\nprint("Missing required local configuration.")\nsys.exit(3)\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,3);assert.equal(action.stderr,'');assert.match(action.stdout,/Missing required local configuration/);assert.match(action.error,/Missing required local configuration/);assert.match(action.diagnostics,/Missing required local configuration/);
});

test('a genuinely silent nonzero Python exit reports the lack of diagnostic output explicitly',async t=>{
 const f=await fixture(t);const {action}=await f.run('import sys\nsys.exit(1)\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,1);assert.equal(action.stdout,'');assert.equal(action.stderr,'');assert.match(action.error,/no diagnostic output/i);assert.match(action.diagnostics,/no diagnostic output/i);
});

test('Python process output uses UTF-8 and preserves non-ASCII diagnostics',async t=>{
 const f=await fixture(t);const {action}=await f.run('import sys\nprint("Pokémon ✓ — 日本語")\nprint("Échec: données manquantes", file=sys.stderr)\nsys.exit(2)\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,2);assert.equal(normalized(action.stdout),'Pokémon ✓ — 日本語\n');assert.equal(normalized(action.stderr),'Échec: données manquantes\n');assert.match(action.error,/Échec: données manquantes/);
});

test('successful Python output remains a success without an invented error',async t=>{
 const f=await fixture(t);const {action,inferences}=await f.run('print("Process completed successfully.")\n');
 assert.equal(action.success,true);assert.equal(action.exitCode,0);assert.equal(normalized(action.stdout),'Process completed successfully.\n');assert.equal(action.stderr,'');assert.ok(!action.error);assert.equal(inferences,2);
});

test('a failed Python process is executed once and its side effect is not replayed automatically',async t=>{
 const f=await fixture(t);const code='from pathlib import Path\nwith Path("python-execution-count.txt").open("a", encoding="utf-8") as out:\n out.write("ran\\n")\nassert False, "failure after recorded side effect"\n';
 const {action,saved,inferences}=await f.run(code);
 assert.equal(action.success,false);assert.equal(saved.actions.filter(item=>item.tool==='python_run').length,1);assert.equal(inferences,2);assert.equal(normalized(await readFile(path.join(f.root,'projects/python-execution-count.txt'),'utf8')),'ran\n');assert.match(action.error,/failure after recorded side effect/);
});
