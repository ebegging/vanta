import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent=path.join(os.tmpdir(),'vanta-patch-diagnostics-tests');
const roleNames=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=text=>createHash('sha256').update(text).digest('hex');
const proposal=(search,replacement)=>({function:{name:'site_patch',arguments:{project:'patch-fixture',file:'main.js',search,replacement}}});
const duplicateSource=['function alpha() {','  const value = "same";','  return value;','}','','function beta() {','  const value = "same";','  return value;','}','','function gamma() {','  const value = "same";','  return value;','}',''].join('\n');
const staleSource=['const unrelated = true;','','// Existing settings module.','export function settings() {','  const sampleCount = 5;','  return sampleCount;','}',''].join('\n');
const exactContext=context=>context.lines.split('\n').map(line=>{assert.match(line,/^\d+: /);return line.replace(/^\d+: /,'');}).join('\n');
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function until(check,description,timeout=20000){const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await pause(25);}throw Error(description());}

async function fixture(t,{team=false,stale=false,crlf=false}={}){
 await mkdir(temporaryParent,{recursive:true});const root=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(root,'app');await mkdir(home);
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const item of ['server.mjs','package.json','tools','public'])await cp(path.join(sourceRoot,item),path.join(home,item),{recursive:true});
 const project=path.join(home,'projects/patch-fixture');await mkdir(project,{recursive:true});
 const original=(stale?staleSource:duplicateSource).replaceAll('\n',crlf?'\r\n':'\n'),filename=path.join(project,'main.js');await writeFile(filename,original);
 const failures=[],requests=[],patches=[];let diagnostic,correctedSearch,expected=original;
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show'){for await(const part of req){}return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const part of req)raw+=part;
  try{
   const request=JSON.parse(raw),system=request.messages.find(item=>item.role==='system')?.content||'',role=roleNames.find(name=>system.includes('Your role is '+name+'.'))||'Direct';requests.push({role,request});
   let toolCalls=[];
   if(role===(team?'Coding agent':'Direct')){
    assert.ok(request.tools?.some(item=>item.function.name==='site_patch'),'The editing role must receive the actual patch tool.');
    const results=request.messages.filter(item=>item.role==='tool'&&item.tool_name==='site_patch').map(item=>JSON.parse(item.content));
    if(results.length===0){
     const search=stale?'const sampleCount = 1;':crlf?'  const value = "same";\n  return value;':'const value = "same";';
     toolCalls=[proposal(search,stale?'const sampleCount = 9;':'const value = "wrong broad edit";')];
    }else if(results.length===1){
     diagnostic=results[0];
     assert.equal(diagnostic.success,false);assert.equal(diagnostic.status,'needs_context');assert.equal(diagnostic.patched,false);assert.equal(diagnostic.written,false);
     assert.equal(diagnostic.fileSha256,hash(original));assert.equal(await readFile(filename,'utf8'),original,'An ambiguous or stale patch must leave every original byte intact.');
     assert.equal(diagnostic.reason,stale?'search_not_found':'ambiguous_search');
     assert.equal(diagnostic.matchCount,stale?0:3);assert.equal(diagnostic.matchingMode,stale?'none':crlf?'line_endings':'exact');
     assert.equal(diagnostic.matchesTruncated,false);
     if(stale){assert.equal(diagnostic.nearest.basis,'shared_tokens');assert.match(diagnostic.context.lines,/sampleCount = 5/);}
     else{
      assert.deepEqual(diagnostic.matches.map(item=>item.startLine),[2,7,12]);
      const match=diagnostic.matches[1];assert.equal(match.endLine,crlf?8:7);assert.equal(match.context.from,5);assert.equal(match.context.to,crlf?10:9);assert.equal(match.context.truncated,false);
      assert.match(match.context.lines,/6: function beta\(\)/);
     }
     assert.equal(diagnostic.nextTool.name,'site_excerpt');assert.equal(diagnostic.nextTool.arguments.project,'patch-fixture');assert.equal(diagnostic.nextTool.arguments.file,'main.js');
     assert.ok(Number.isSafeInteger(diagnostic.nextTool.arguments.start)&&diagnostic.nextTool.arguments.start>0);assert.ok(diagnostic.nextTool.arguments.count>0);
     const context=stale?diagnostic.context:diagnostic.matches[1].context;
     correctedSearch=exactContext(context);assert.ok(correctedSearch.length);assert.equal(context.truncated,false);
     const replacement=correctedSearch.replace(stale?'sampleCount = 5':'"same"',stale?'sampleCount = 9':'"fixed"');assert.notEqual(replacement,correctedSearch);
     const actualSearch=correctedSearch.replaceAll('\n',crlf?'\r\n':'\n'),actualReplacement=replacement.replaceAll('\n',crlf?'\r\n':'\n');
     assert.ok(original.includes(actualSearch),'The returned context must be actual source text after removing its line labels.');
     assert.equal(original.indexOf(actualSearch),original.lastIndexOf(actualSearch),'The returned context must support a new unique exact search.');
     expected=original.replace(actualSearch,actualReplacement);toolCalls=[proposal(correctedSearch,replacement)];
    }else{
     assert.equal(results.length,2,'A diagnostic-driven correction must not repeat the failed call.');assert.equal(results[1].patched,true,JSON.stringify(results[1]));assert.equal(await readFile(filename,'utf8'),expected);
    }
   }
   patches.push(...toolCalls);
   res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:toolCalls.length?'':'The exact source change is recorded. No runtime test was run.',...(toolCalls.length?{tool_calls:toolCalls}:{})},done:true,prompt_eval_count:20,eval_count:10})+'\n');
  }catch(error){failures.push(error);res.statusCode=500;res.end(JSON.stringify({error:'Patch diagnostics fixture assertion failed.'}));}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,OPENAI_API_KEY:'',PORT:new URL(base).port,OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0'};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[key];
 if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(executable||process.execPath,executable?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',part=>logs+=part);child.stderr.on('data',part=>logs+=part);const closed=new Promise(resolve=>child.once('close',resolve));
 async function waitClosed(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,ms))]);}finally{clearTimeout(timer);}}
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   try{const tasks=(await api('/api/teams')).data.tasks||[];for(const task of tasks)if(['queued','running'].includes(task.status))await api('/api/teams/'+task.id+'/stop',{});}catch{}
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await waitClosed(3500);
   if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await waitClosed(3000);}
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));assert.ok(child.exitCode!==null||child.signalCode!==null);
  assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.match(path.basename(root),/^case-/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  if(failures.length)throw failures[0];
 });
 await until(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await api('/api/teams')).status===200;}catch{return false;}},()=>logs,executable?120000:15000);
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 async function run(){
  const objective=stale?'Change the existing sampleCount declaration from 5 to 9 in patch-fixture/main.js. Only edit source; do not run code.':'Change only the value in function beta from same to fixed in patch-fixture/main.js. Only edit source; do not run code.';
  let actions;
  if(team){
   const created=await api('/api/teams',{workflowMode:'full',type:'project',project:'patch-fixture',projectType:'application',objective,model:'qwen3:14b',run:false,web:false,publish:false,cloudMode:'local',options:{num_ctx:4096,think:false}});assert.equal(created.status,201,created.text);let task;
   await until(async()=>{if(failures.length)throw failures[0];task=(await api('/api/teams/'+created.data.task.id)).data.task;return !['running','queued'].includes(task.status);},()=>logs);actions=task.actions;
  }else{
   const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const id=created.data.session.id;
   const response=await api('/api/sessions/'+id+'/messages',{content:objective,model:'qwen3:14b',agent:true,computer:false,run:false,web:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});assert.equal(response.status,200,response.text);
   if(failures.length)throw failures[0];actions=(await api('/api/sessions/'+id)).data.session.messages.at(-1).actions;
  }
  assert.deepEqual(failures,[]);assert.equal(patches.length,2);assert.notEqual(patches[0].function.arguments.search,patches[1].function.arguments.search);assert.equal(patches[1].function.arguments.search,correctedSearch);assert.equal(await readFile(filename,'utf8'),expected);
  const saved=actions.filter(item=>item.tool==='site_patch');assert.equal(saved.length,2);assert.equal(saved[0].success,false);assert.equal(saved[0].reason,diagnostic.reason);assert.equal(saved[0].matchCount,diagnostic.matchCount);assert.equal(saved[0].fileSha256,diagnostic.fileSha256);assert.deepEqual(saved[0].matches,diagnostic.matches);assert.deepEqual(saved[0].nextTool,diagnostic.nextTool);assert.equal(saved[1].success,true);assert.equal(saved[1].patched,true);
 }
 return {run};
}

for(const team of [false,true])for(const stale of [false,true])test((team?'Coding role':'Direct chat')+' corrects an '+(stale?'absent':'ambiguous')+' patch using returned context on the next turn',async t=>{
 const f=await fixture(t,{team,stale});await f.run();
});

test('duplicate CRLF-normalized matches return precise ambiguity diagnostics and a unique retry works',async t=>{
 const f=await fixture(t,{crlf:true});await f.run();
});
