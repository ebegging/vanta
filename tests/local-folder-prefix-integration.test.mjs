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
const temporaryParent=path.join(os.tmpdir(),'vanta-folder-prefix-api-tests');
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
const names=body=>(body.tools||[]).map(item=>item.function.name);
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}

async function fixture(t,{withArchive=false}={}){
 await mkdir(temporaryParent,{recursive:true});
 const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'selected-project'),outside=path.join(base,'outside');
 await Promise.all([mkdir(home),mkdir(originals),mkdir(outside)]);
 await mkdir(path.join(originals,'src'));
 const original=path.join(originals,'src','main.txt'),external=path.join(outside,'reference.txt');
 await writeFile(original,'Selected source.\n');await writeFile(external,'Unselected reference.\n');
 const archive=path.join(base,'Windows.zip'),archiveBytes=Buffer.from('504b0506000000000000000000000000000000000000','hex');
 if(withArchive)await writeFile(archive,archiveBytes);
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
  }catch(error){errors.push(String(error.stack||error));res.statusCode=500;res.end(JSON.stringify({error:'Isolated folder-prefix model plan failed.'}));}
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
 const deadline=Date.now()+(packaged?120000:15000);for(;;){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200)break;}catch{}assert.ok(Date.now()<deadline,'Folder-prefix server startup: '+logs);await wait(40);}
 if(process.env.VANTA_TEST_BUILD_ID){const instance=await api('/api/instance');assert.equal(instance.status,200,instance.text);assert.equal(instance.data.buildId,process.env.VANTA_TEST_BUILD_ID);}
 const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const sessionId=created.data.session.id;
 const selection=await api('/api/local-files/select',{paths:[originals,...(withArchive?[archive]:[])],sessionId});assert.equal(selection.status,200,selection.text);const item=selection.data.items.find(item=>item.path===originals),archiveItem=selection.data.items.find(item=>item.path===archive);assert.ok(item);
 const options={model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:selection.data.items.map(item=>item.id),profile:'balanced',options:{num_ctx:4096,think:false}};
 async function message(content,overrides={}){
  calls=[];const response=await api(`/api/sessions/${sessionId}/messages`,{...options,systemInstructions:'Use a single agent for this request.',...overrides,content});assert.equal(response.status,200,response.text);
  const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,response.text);
  const saved=await api('/api/sessions/'+sessionId);assert.equal(saved.status,200,saved.text);return {session:saved.data.session,message:saved.data.session.messages.at(-1),done};
 }
 async function task(id){const deadline=Date.now()+20000;for(;;){const result=await api('/api/teams/'+id);assert.equal(result.status,200,result.text);if(!['queued','running'].includes(result.data.task.status))return result.data.task;assert.ok(Date.now()<deadline,'Team stalled: '+logs);await wait(40);}}
 return {base,home,originals,original,outside,external,archive,archiveBytes,archiveItem,sessionId,item,options,api,message,task,setPlan:fn=>plan=fn,calls:()=>calls,errors};
}

function assertCorrectedReceipt(action,f,{file='',requested=path.basename(f.originals),requestedId=f.item.id,type='directory_inventory'}={}){
 assert.ok(action);assert.equal(action.success,true);assert.equal(action.kind,'read');assert.equal(action.original,true);assert.equal(action.selectionId,f.item.id);
 assert.equal(action.path,file?path.join(f.originals,...file.split('/')):f.originals);assert.equal(action.relativeFile,file);
 assert.equal(action.originalArguments.id,requestedId);assert.equal(action.originalArguments.file,requested);
 assert.equal(action.effectiveArguments.id,f.item.id);assert.equal(action.effectiveArguments.file,file);assert.ok(action.pathCorrection,'The canonicalization must be recorded explicitly');
 assert.notEqual(action.written,true);assert.notEqual(action.patched,true);
 if(type==='text'){assert.equal(action.resultType,'text');assert.equal(action.read,true);assert.equal(action.contentAvailable,true);}
 if(requestedId!==f.item.id)assert.ok(action.selectionCorrection,'The change of attachment must remain explicit in the saved receipt');
}

test('attached-folder chat corrects duplicate root prefixes and saves real root and source receipts',async t=>{
 const f=await fixture(t),prefix=path.basename(f.originals),calls=[];
 f.setPlan(({body,results})=>{
  assert.ok(names(body).includes('local_file_list'));assert.ok(names(body).includes('local_file_open'));
  if(!results.length){calls.push('list');return [tool('local_file_list',{id:f.item.id,file:prefix})];}
  const listing=results[0].value;assert.equal(listing.success,true,JSON.stringify(listing));assert.equal(listing.path,f.originals);assert.equal(listing.relative,'');assert.deepEqual(listing.entries.map(entry=>entry.path),['src']);assert.ok(listing.pathCorrection);assert.deepEqual(listing.originalArguments,{id:f.item.id,file:prefix});assert.deepEqual(listing.effectiveArguments,{id:f.item.id,file:''});
  if(results.length===1){calls.push('open');return [tool('local_file_open',{id:f.item.id,file:prefix+'/src/main.txt'})];}
  const opened=results[1].value;assert.equal(opened.success,true,JSON.stringify(opened));assert.equal(opened.path,f.original);assert.equal(opened.file,'src/main.txt');assert.equal(opened.content,'Selected source.\n');assert.equal(opened.resultType,'text');assert.match(opened.sha256,/^[a-f0-9]{64}$/);assert.ok(opened.pathCorrection);return [];
 });
 const result=await f.message('Inspect the selected project folder and its source file. Report its current contents without changing anything.');
 assert.deepEqual(f.errors,[]);assert.deepEqual(calls,['list','open']);assert.equal(result.done.complete,true,result.message.error);assert.equal(result.message.actions.length,2);
 assertCorrectedReceipt(result.message.actions[0],f);assertCorrectedReceipt(result.message.actions[1],f,{file:'src/main.txt',requested:prefix+'/src/main.txt',type:'text'});
 assert.deepEqual(result.session.localFiles.map(item=>item.id),[f.item.id]);assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');assert.deepEqual(await readdir(f.originals),['src']);assert.equal(await lstat(path.join(f.originals,prefix)).catch(error=>{if(error.code==='ENOENT')return null;throw error;}),null);
 const saved=(await f.api('/api/sessions/'+f.sessionId)).data.session.messages.at(-1);assertCorrectedReceipt(saved.actions[0],f);assertCorrectedReceipt(saved.actions[1],f,{file:'src/main.txt',requested:prefix+'/src/main.txt',type:'text'});
});

test('local-edit team resolves a duplicated folder prefix and preserves correction evidence across roles',async t=>{
 const f=await fixture(t),prefix=path.basename(f.originals);
 f.setPlan(({body,role,results})=>{
  if(role==='Researcher'){
   assert.ok(names(body).includes('local_file_list'));
   if(!results.length)return [tool('local_file_list',{id:f.item.id,file:prefix+path.sep})];
   const listing=results[0].value;assert.equal(listing.success,true,JSON.stringify(listing));assert.equal(listing.path,f.originals);assert.equal(listing.relative,'');assert.deepEqual(listing.entries.map(entry=>entry.path),['src']);assert.ok(listing.pathCorrection);
  }
  if(role==='Coding agent'){
   assert.ok(names(body).includes('local_file_open'));
   if(!results.length)return [tool('local_file_open',{id:f.item.id,file:prefix+'/src/main.txt'})];
   assert.equal(results[0].value.content,'Selected source.\n');assert.equal(results[0].value.read,true);assert.ok(results[0].value.pathCorrection);
  }
  return [];
 });
 const created=await f.api('/api/teams',{...f.options,type:'local-edit',objective:'Use six roles to inspect the selected original project and report its source contents. Preserve all files without edits.'});
 assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);assert.deepEqual(f.errors,[]);assert.equal(task.status,'completed',JSON.stringify({error:task.error,validation:task.validation,steps:task.steps}));
 assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));assert.deepEqual(f.calls().map(call=>call.role).filter((role,index,all)=>index===0||role!==all[index-1]),roles);
 const listed=task.actions.find(action=>action.tool==='local_file_list'),opened=task.actions.find(action=>action.tool==='local_file_open');assertCorrectedReceipt(listed,f,{requested:prefix+path.sep});assert.equal(listed.agentRole,'researcher');assertCorrectedReceipt(opened,f,{file:'src/main.txt',requested:prefix+'/src/main.txt',type:'text'});
 assert.deepEqual(task.localFiles.map(item=>item.id),[f.item.id]);assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');assert.deepEqual(await readdir(f.originals),['src']);
 const saved=(await f.api('/api/teams/'+task.id)).data.task;assertCorrectedReceipt(saved.actions.find(action=>action.tool==='local_file_list'),f,{requested:prefix+path.sep});
});

test('chat composes wrong file selection and exact attached-folder prefix with persisted canonical receipts',async t=>{
 const f=await fixture(t,{withArchive:true}),prefix=path.basename(f.originals),requestedId=f.archiveItem.id;
 f.setPlan(({body,results})=>{
  assert.ok(names(body).includes('local_file_open'));
  if(!results.length)return [tool('local_file_open',{id:requestedId,file:prefix+'/'})];
  const root=results[0].value;assert.equal(root.success,true,JSON.stringify(root));assert.equal(root.path,f.originals);assert.equal(root.file,'');assert.equal(root.resultType,'directory_inventory');assert.equal(root.read,false);assert.equal(root.content,null);assert.deepEqual(root.entries.map(entry=>entry.path),['src']);assert.ok(root.selectionCorrection);assert.ok(root.pathCorrection);
  assert.deepEqual(root.originalArguments,{id:requestedId,file:prefix+'/'});assert.deepEqual(root.effectiveArguments,{id:f.item.id,file:''});
  if(results.length===1)return [tool('local_file_open',{id:requestedId,file:prefix+'/src/main.txt'})];
  const opened=results[1].value;assert.equal(opened.success,true,JSON.stringify(opened));assert.equal(opened.path,f.original);assert.equal(opened.file,'src/main.txt');assert.equal(opened.content,'Selected source.\n');assert.equal(opened.resultType,'text');assert.match(opened.sha256,/^[a-f0-9]{64}$/);assert.ok(opened.selectionCorrection);assert.ok(opened.pathCorrection);return [];
 });
 const result=await f.message('Inspect the attached project folder and its source file. Preserve the attached ZIP and all originals without edits.');
 assert.deepEqual(f.errors,[]);assert.equal(result.done.complete,true,result.message.error);assert.equal(result.message.actions.length,2);
 assertCorrectedReceipt(result.message.actions[0],f,{requested:prefix+'/',requestedId});assertCorrectedReceipt(result.message.actions[1],f,{file:'src/main.txt',requested:prefix+'/src/main.txt',requestedId,type:'text'});
 assert.deepEqual(result.session.localFiles.map(item=>item.id).sort(),[f.item.id,f.archiveItem.id].sort());assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');assert.deepEqual(await readFile(f.archive),f.archiveBytes);assert.deepEqual(await readdir(f.originals),['src']);
 const saved=(await f.api('/api/sessions/'+f.sessionId)).data.session.messages.at(-1);assertCorrectedReceipt(saved.actions[0],f,{requested:prefix+'/',requestedId});assertCorrectedReceipt(saved.actions[1],f,{file:'src/main.txt',requested:prefix+'/src/main.txt',requestedId,type:'text'});
});

test('six-role task composes attachment and folder corrections without writing or substituting originals',async t=>{
 const f=await fixture(t,{withArchive:true}),prefix=path.basename(f.originals),requestedId=f.archiveItem.id;
 f.setPlan(({body,role,results})=>{
  if(role==='Researcher'){
   assert.ok(names(body).includes('local_file_open'));
   if(!results.length)return [tool('local_file_open',{id:requestedId,file:prefix+path.sep})];
   const root=results[0].value;assert.equal(root.success,true,JSON.stringify(root));assert.equal(root.path,f.originals);assert.equal(root.file,'');assert.equal(root.resultType,'directory_inventory');assert.equal(root.read,false);assert.equal(root.content,null);assert.deepEqual(root.entries.map(entry=>entry.path),['src']);assert.ok(root.selectionCorrection);assert.ok(root.pathCorrection);
  }
  if(role==='Coding agent'){
   assert.ok(names(body).includes('local_file_open'));
   if(!results.length)return [tool('local_file_open',{id:requestedId,file:prefix+'/src/main.txt'})];
   const opened=results[0].value;assert.equal(opened.success,true,JSON.stringify(opened));assert.equal(opened.content,'Selected source.\n');assert.equal(opened.path,f.original);assert.equal(opened.read,true);assert.ok(opened.selectionCorrection);assert.ok(opened.pathCorrection);
  }
  return [];
 });
 const created=await f.api('/api/teams',{...f.options,type:'local-edit',objective:'Use six roles to inspect the attached original project folder and report its source contents. Preserve all originals and the attached archive without edits.'});
 assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);assert.deepEqual(f.errors,[]);assert.equal(task.status,'completed',JSON.stringify({error:task.error,validation:task.validation,steps:task.steps}));
 assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));assert.deepEqual(f.calls().map(call=>call.role).filter((role,index,all)=>index===0||role!==all[index-1]),roles);
 const listed=task.actions.find(action=>action.agentRole==='researcher'),opened=task.actions.find(action=>action.agentRole==='coder');assert.equal(task.actions.length,2);assertCorrectedReceipt(listed,f,{requested:prefix+path.sep,requestedId});assertCorrectedReceipt(opened,f,{file:'src/main.txt',requested:prefix+'/src/main.txt',requestedId,type:'text'});
 assert.deepEqual(task.localFiles.map(item=>item.id).sort(),[f.item.id,f.archiveItem.id].sort());assert.equal(await readFile(f.original,'utf8'),'Selected source.\n');assert.deepEqual(await readFile(f.archive),f.archiveBytes);assert.deepEqual(await readdir(f.originals),['src']);
 const saved=(await f.api('/api/teams/'+task.id)).data.task;assertCorrectedReceipt(saved.actions.find(action=>action.agentRole==='researcher'),f,{requested:prefix+path.sep,requestedId});assertCorrectedReceipt(saved.actions.find(action=>action.agentRole==='coder'),f,{file:'src/main.txt',requested:prefix+'/src/main.txt',requestedId,type:'text'});
});

