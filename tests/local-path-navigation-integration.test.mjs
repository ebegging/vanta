import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,lstat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent=path.join(os.tmpdir(),'vanta-navigation-api-tests');
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
const names=body=>(body.tools||[]).map(item=>item.function.name);
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}

async function fixture(t){
 await mkdir(temporaryParent,{recursive:true});
 const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'selected'),outside=path.join(base,'outside');
 await Promise.all([mkdir(home),mkdir(originals),mkdir(outside)]);
 const original=path.join(originals,'main.txt'),external=path.join(outside,'reference.txt');
 await writeFile(original,'Selected source.\n');await writeFile(external,'Unselected reference.\n');
 const packaged=process.env.VANTA_TEST_EXE;
 if(!packaged)for(const file of ['server.mjs','package.json','public','tools'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
 let plan=()=>[],calls=[];const errors=[];
 const model=http.createServer(async(req,res)=>{
  try{
   res.setHeader('content-type','application/json');
   if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
   if(req.url==='/api/ps')return res.end('{"models":[]}');
   if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
   let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
   const system=body.messages.filter(message=>message.role==='system').map(message=>message.content).join('\n');
   const role=roles.find(name=>system.includes(`Your role is ${name}.`))||'Direct';calls.push({body,role});
   const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
   const generated=await plan({body,results,role,index:calls.length});
   res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:generated.length?'':role+': inspected recorded local evidence; no files changed.',...(generated.length?{tool_calls:generated}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
  }catch(error){errors.push(String(error.stack||error));res.statusCode=500;res.end(JSON.stringify({error:'Isolated navigation model plan failed.'}));}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(url).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[key];
 if(packaged)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';
 child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);const closed=new Promise(resolve=>child.once('close',resolve));
 const waitClosed=async milliseconds=>{let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,milliseconds))]);}finally{clearTimeout(timer);}};
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await waitClosed(3500);
   if(child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');
    await waitClosed(3000);
   }
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.ok(child.exitCode!==null||child.signalCode!==null,'Only the isolated fixture can be stopped and removed.');
  assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.match(path.basename(base),/^case-[a-zA-Z0-9]+$/);assert.equal((await lstat(base)).isSymbolicLink(),false);
  await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 const deadline=Date.now()+(packaged?120000:15000);for(;;){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200)break;}catch{}assert.ok(Date.now()<deadline,'Navigation server startup: '+logs);await wait(40);}
 if(process.env.VANTA_TEST_BUILD_ID){const instance=await api('/api/instance');assert.equal(instance.status,200,instance.text);assert.equal(instance.data.buildId,process.env.VANTA_TEST_BUILD_ID);}
 const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const sessionId=created.data.session.id;
 const selection=await api('/api/local-files/select',{paths:[original],sessionId});assert.equal(selection.status,200,selection.text);const item=selection.data.items[0];
 const options={model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:[item.id],profile:'balanced',options:{num_ctx:4096,think:false}};
 async function message(content,overrides={}){
  calls=[];const response=await api(`/api/sessions/${sessionId}/messages`,{...options,systemInstructions:'Use a single agent for this request.',...overrides,content});assert.equal(response.status,200,response.text);
  const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,response.text);
  const saved=await api('/api/sessions/'+sessionId);assert.equal(saved.status,200,saved.text);return {session:saved.data.session,message:saved.data.session.messages.at(-1),done};
 }
 async function task(id){const deadline=Date.now()+20000;for(;;){const result=await api('/api/teams/'+id);assert.equal(result.status,200,result.text);if(!['queued','running'].includes(result.data.task.status))return result.data.task;assert.ok(Date.now()<deadline,'Team stalled: '+logs);await wait(40);}}
 return {base,home,originals,original,outside,external,sessionId,item,options,api,message,task,setPlan:fn=>plan=fn,calls:()=>calls,errors};
}

function assertNavigationReceipt(action,full,type){
 assert.ok(action);assert.equal(action.success,true);assert.equal(action.kind,'read');assert.equal(action.scope,'local_computer');assert.equal(action.file,full);assert.equal(action.resultType,type);
 assert.equal(action.read,type==='text');assert.equal(action.contentAvailable,type==='text');assert.equal(action.written,false);assert.equal(action.patched,false);assert.notEqual(action.original,true);assert.equal(action.selectionId,undefined);assert.equal(action.localFiles,undefined);
}

test('parallel original directory requests resolve a nested project and persist the actual paths and timeline explanation',async t=>{
 const f=await fixture(t);
 for(const file of ['src','dashboard']){await mkdir(path.join(f.originals,'MERGED_PROJECT',file),{recursive:true});await writeFile(path.join(f.originals,'MERGED_PROJECT',file,'fixture.txt'),'Private fixture source.');}
 await writeFile(path.join(f.originals,'MERGED_PROJECT/package.json'),'{"name":"navigation-fixture"}');
 const selection=await f.api('/api/local-files/select',{paths:[f.originals],sessionId:f.sessionId});assert.equal(selection.status,200,selection.text);const selected=selection.data.items[0];
 f.setPlan(({body,results})=>{
  if(!results.length)return ['src','dashboard'].map(file=>tool('local_file_list',{id:selected.id,file}));
  assert.equal(results.length,2);
  for(const [index,result] of results.entries()){
   const file=['src','dashboard'][index],value=result.value;
   assert.equal(value.success,true);assert.equal(value.relative,'MERGED_PROJECT/'+file);assert.equal(value.pathCorrection.requestedFile,file);assert.equal(value.pathCorrection.requestedExists,false);
   assert.equal(value.read,false);assert.equal(value.content,null);assert.ok(value.entries.every(entry=>entry.path.startsWith('MERGED_PROJECT/'+file+'/')));
  }
  return [];
 });
 const result=await f.message('List the source and dashboard directories in this selected project. Do not change any files.',{localFiles:[selected.id]});
 assert.deepEqual(f.errors,[]);assert.equal(result.done.complete,true,result.message.error);
 const actions=result.message.actions.filter(action=>action.tool==='local_file_list');assert.equal(actions.length,2);assert.ok(actions.every(action=>action.success===true));
 for(const [index,action] of actions.entries()){
  const file=['src','dashboard'][index],full=path.join(f.originals,'MERGED_PROJECT',file);
  assert.equal(action.path,full);assert.equal(action.relativeFile,'MERGED_PROJECT/'+file);assert.equal(action.pathCorrection.requestedFile,file);
  const event=result.message.activity.events.find(event=>event.path===full);assert.ok(event,JSON.stringify(result.message.activity));assert.equal(event.status,'completed');assert.match(event.summary,/Resolved project directory/);assert.match(event.summary,/requested path does not exist/);
  assert.equal(await lstat(path.join(f.originals,file)).catch(()=>null),null);assert.equal(await readFile(path.join(full,'fixture.txt'),'utf8'),'Private fixture source.');
 }
});

test('attached-original chat browses outside folders and reads actual text without expanding original write scope',async t=>{
 const f=await fixture(t);
 f.setPlan(({body,results})=>{
  for(const name of ['local_fs_list','local_fs_open','local_file_patch'])assert.ok(names(body).includes(name),name+' must be exposed');
  assert.ok(!names(body).includes('file_read'),'Project-relative file tools stay excluded with original attachments');
  if(!results.length)return [tool('local_fs_list',{path:f.outside+path.sep})];
  assert.equal(results[0].value.success,true,JSON.stringify(results[0].value));assert.equal(results[0].value.path,f.outside);assert.equal(results[0].value.resultType,'directory_inventory');
  const entry=results[0].value.entries.find(entry=>entry.name==='reference.txt');assert.equal(entry.path,f.external);
  if(results.length===1)return [tool('local_fs_open',{path:entry.path})];
  const opened=results[1].value;assert.equal(opened.success,true,JSON.stringify(opened));assert.equal(opened.content,'Unselected reference.\n');assert.equal(opened.resultType,'text');assert.match(opened.sha256,/^[a-f0-9]{64}$/);
  if(results.length===2)return [tool('local_file_write',{id:f.item.id,file:f.external,content:'Must not replace outside reference.',expectedSha256:opened.sha256})];
  assert.equal(results[2].value.success,false,'Read-only browsing cannot silently authorize original writes outside the attachment');return [];
 });
 const result=await f.message('Change the title text in the selected original file using the local reference in '+f.outside+'.');
 assert.deepEqual(f.errors,[]);assert.equal(result.message.actions.length,3);assertNavigationReceipt(result.message.actions[0],f.outside,'directory_inventory');assertNavigationReceipt(result.message.actions[1],f.external,'text');assert.equal(result.message.actions[2].success,false);
 assert.deepEqual(result.session.localFiles.map(item=>item.id),[f.item.id]);assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');assert.equal(await readFile(f.external,'utf8'),'Unselected reference.\n');
 const selected=await f.api('/api/local-files');assert.deepEqual(selected.data.items.map(item=>item.id),[f.item.id]);
 const persisted=(await f.api('/api/sessions/'+f.sessionId)).data.session.messages.at(-1);assertNavigationReceipt(persisted.actions[1],f.external,'text');
});

test('prompt authoring may inspect an absolute local reference while mutation tools remain absent',async t=>{
 const f=await fixture(t);
 f.setPlan(({body,results})=>{
  assert.ok(names(body).includes('local_fs_open'));assert.ok(names(body).includes('local_fs_list'));
  for(const forbidden of ['local_file_write','local_file_patch','file_write','python_run','desktop_click'])assert.ok(!names(body).includes(forbidden),'Prompt authoring must not expose '+forbidden);
  if(!results.length)return [tool('local_fs_open',{path:f.external})];
  assert.equal(results[0].value.content,'Unselected reference.\n');return [];
 });
 const result=await f.message('Draft a prompt for Codex based on the reference file '+f.external+'. Do not execute the generated prompt.');
 assert.deepEqual(f.errors,[]);assert.equal(result.done.complete,true,result.message.error);assert.equal(result.message.actions.length,1);assertNavigationReceipt(result.message.actions[0],f.external,'text');assert.equal(result.message.team,undefined);assert.equal(await readFile(f.external,'utf8'),'Unselected reference.\n');
});

test('Computer off hides local path navigation and rejects an injected call without reading the target',async t=>{
 const f=await fixture(t);
 f.setPlan(({body,results})=>{
  assert.ok(!names(body).includes('local_fs_open'));assert.ok(!names(body).includes('local_fs_list'));
  if(!results.length)return [tool('local_fs_open',{path:f.external})];
  assert.equal(results[0].value.success,false);assert.doesNotMatch(JSON.stringify(results),/Unselected reference/);return [];
 });
 const result=await f.message('Describe the available tools briefly.',{computer:false});
 assert.deepEqual(f.errors,[]);assert.ok(!result.message.actions.some(action=>action.tool==='local_fs_open'&&action.success===true));assert.doesNotMatch(JSON.stringify(result.session.messages),/Unselected reference/);assert.equal(await readFile(f.external,'utf8'),'Unselected reference.\n');
});

test('planning inspection transitions to a complete handoff and all six local-edit roles',async t=>{
 const f=await fixture(t);
 f.setPlan(({body,role})=>{
  if(role==='Orchestrator'&&body.tools?.length)return [tool('local_file_open',{id:f.item.id,file:''})];
  return [];
 });
 const created=await f.api('/api/teams',{...f.options,type:'local-edit',objective:'Use six roles to inspect the selected original and report the evidence. Preserve all files; no edits are requested.'});
 assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);
 assert.deepEqual(f.errors,[]);assert.equal(task.status,'completed',JSON.stringify({error:task.error,validation:task.validation}));
 const planner=f.calls().filter(call=>call.role==='Orchestrator');assert.equal(planner.length,4);
 assert.ok(planner.slice(0,3).every(call=>names(call.body).includes('local_file_open')));
 assert.equal(planner[3].body.tools,undefined);assert.equal(planner[3].body.think,false);
 assert.ok(planner.every(call=>call.body.options.num_predict>0));assert.equal(task.steps[0].planning.handoff.status,'completed');
 assert.deepEqual(f.calls().map(call=>call.role).filter((role,index,all)=>index===0||role!==all[index-1]),roles);
 assert.ok(task.steps.every(step=>step.status==='completed'));assert.equal(task.actions.length,3);assert.ok(task.actions.every(action=>action.success===true));
 assert.ok(f.calls().filter(call=>call.role!=='Orchestrator').every(call=>names(call.body).includes('local_file_open')));
 assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');
});

test('all read-capable local-edit team roles can navigate without falsely attaching external paths',async t=>{
 const f=await fixture(t);
 f.setPlan(({body,role,results})=>{
  if(role==='Orchestrator')return [];
  assert.ok(names(body).includes('local_fs_list'),role+' needs directory navigation');assert.ok(names(body).includes('local_fs_open'),role+' needs typed file opening');
  if(role==='Researcher'&&!results.length)return [tool('local_fs_list',{path:f.outside})];
  if(role==='Coding agent'&&!results.length)return [tool('local_fs_open',{path:f.external})];
  if(results.length)assert.equal(results.at(-1).value.success,true,JSON.stringify(results));
  return [];
 });
 const created=await f.api('/api/teams',{...f.options,type:'local-edit',objective:'Use six roles to inspect the selected original and compare its local reference at '+f.external+'. Preserve all files; report the evidence without edits.'});
 assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);assert.deepEqual(f.errors,[]);assert.equal(task.status,'completed',JSON.stringify({error:task.error,validation:task.validation,steps:task.steps}));
 assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));assert.deepEqual(f.calls().map(call=>call.role).filter((role,index,all)=>index===0||role!==all[index-1]),roles);
 assertNavigationReceipt(task.actions.find(action=>action.tool==='local_fs_list'),f.outside,'directory_inventory');assertNavigationReceipt(task.actions.find(action=>action.tool==='local_fs_open'),f.external,'text');assert.deepEqual(task.localFiles.map(item=>item.id),[f.item.id]);
 assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');assert.equal(await readFile(f.external,'utf8'),'Unselected reference.\n');assert.deepEqual(await readdir(f.outside),['reference.txt']);
});
