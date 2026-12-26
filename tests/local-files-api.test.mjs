import {test} from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import net from 'node:net';import path from 'node:path';
import {fileURLToPath} from 'node:url';import {spawn} from 'node:child_process';
import os from 'node:os';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,lstat,rename,rm} from 'node:fs/promises';
const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url))),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const temporaryParent=path.join(os.tmpdir(),'vanta-local-api-tests');
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
const tool=(name,args)=>({function:{name,arguments:args}});
const projectEntries=home=>readdir(path.join(home,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
async function fixture(t,{prepare}={}){
 await mkdir(temporaryParent,{recursive:true});const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'real-originals');await mkdir(home);await mkdir(originals);
 const packaged=process.env.VANTA_TEST_EXE;
 if(!packaged){
  for(const file of ['server.mjs','package.json','public','tools','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
  // The server stays real; replace only its OS reveal adapter in this private copy.
  const serverFile=path.join(home,'server.mjs'),body=await readFile(serverFile,'utf8'),original='createLocalFiles({home:root})';
  assert.equal(body.split(original).length-1,1,'The isolated reveal adapter must match one registry constructor.');
  await writeFile(serverFile,body.replace(original,"createLocalFiles({home:root,revealImpl:async(full,kind)=>{await writeFile(path.join(root,'reveal-test.json'),JSON.stringify({full,kind}));}})"));
 }
 await prepare?.({home,originals});
 let plan=()=>[],calls=[];
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);calls.push(body);
  const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
  const generated=await plan({body,results,index:calls.length});
  res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:generated.length?'':'The recorded original-file operation is complete.',...(generated.length?{tool_calls:generated}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(url).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[key];
 if(packaged)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
 t.after(async()=>{
  if(child.exitCode===null){
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3500)]);
   if(child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');
    await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3000)]);
   }
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.ok(path.basename(base).startsWith('case-'));assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:50});
 });
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 let ready=false;const startupDeadline=Date.now()+(packaged?120000:10000);while(Date.now()<startupDeadline){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200){ready=true;break;}}catch{}await wait(50);}assert.ok(ready,logs);
 if(process.env.VANTA_TEST_BUILD_ID){const instance=await api('/api/instance');assert.equal(instance.status,200,instance.text);assert.equal(instance.data.buildId,process.env.VANTA_TEST_BUILD_ID,'The API fixture must execute the expected packaged build.');}
 async function create(){const response=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(response.status,201,response.text);return response.data.session.id;}
 async function message(id,ids,content='Change the title text in the selected original file.'){
  calls=[];const response=await api('/api/sessions/'+id+'/messages',{content,model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:ids,systemInstructions:'Use a single agent for this request.'});assert.equal(response.status,200,response.text);
  const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,response.text);
  const saved=(await api('/api/sessions/'+id)).data.session;return {session:saved,message:saved.messages.at(-1),done,calls:[...calls]};
 }
 async function select(paths,sessionId){const result=await api('/api/local-files/select',{paths,...(sessionId?{sessionId}:{})});assert.equal(result.status,200,result.text);return result.data.items;}
 return {base,home,originals,api,create,select,message,getCalls:()=>calls,setPlan:fn=>plan=fn,revealed:async()=>JSON.parse(await readFile(path.join(home,'reveal-test.json'),'utf8'))};
}

test('selected-file chat edits the actual original and retains its selection without creating a project copy',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'my program.txt');await writeFile(file,'Original title\nKeep this line.\n');const sessionId=await f.create(),[item]=await f.select([file],sessionId);
 f.setPlan(({results,body})=>{
  const names=(body.tools||[]).map(item=>item.function.name);assert.ok(names.includes('local_file_open'));assert.ok(!names.includes('local_file_read'));assert.ok(names.includes('local_file_patch'));assert.ok(names.includes('local_file_inspect'));assert.ok(names.includes('local_file_archive_list'));assert.ok(!names.some(name=>name.startsWith('site_')||/^file_(?:read|write|list)$/.test(name)),'Selected originals must not be routed into a duplicate project workspace.');
  if(!results.length)return [tool('local_file_open',{id:item.id})];
  if(results.length===1){assert.equal(results[0].value.content,'Original title\nKeep this line.\n');return [tool('local_file_patch',{id:item.id,search:'Original title',replacement:'Updated title',expectedSha256:results[0].value.sha256})];}
  return [];
 });
 const result=await f.message(sessionId,[item.id]);assert.equal(result.done.complete,true,result.done.message.error);
 assert.equal(await readFile(file,'utf8'),'Updated title\nKeep this line.\n');assert.deepEqual(await readdir(f.originals),['my program.txt']);
 assert.equal((await projectEntries(f.home)).length,0,'No duplicate/scaffold project may be created.');
 assert.ok(result.session.localFiles.some(selected=>selected.id===item.id&&selected.path===file));
 const action=result.message.actions.find(action=>action.tool==='local_file_patch');assert.equal(action.success,true);assert.equal(action.original,true);assert.equal(action.savedTo,file);assert.equal(action.selectionId,item.id);
 const again=(await f.api('/api/sessions/'+sessionId)).data.session;assert.deepEqual(again.localFiles,result.session.localFiles);assert.equal(again.messages.at(-1).actions.find(action=>action.tool==='local_file_patch').savedTo,file);
});

test('select API deduplicates the same original and does not upload or duplicate its bytes',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'source.txt');await writeFile(file,'A single original.');const first=await f.select([file,file]),second=await f.select([file]);
 assert.equal(first.length,1);assert.equal(second.length,1);assert.equal(first[0].id,second[0].id);
 const listing=await f.api('/api/local-files');assert.equal(listing.status,200,listing.text);assert.equal(listing.data.items.filter(item=>item.id===first[0].id).length,1);assert.equal('content' in listing.data.items[0],false);
 assert.deepEqual(await readdir(f.originals),['source.txt']);assert.equal(await readFile(file,'utf8'),'A single original.');
});

test('selected-folder chat opens root and nested inventories then reads and edits an exact returned child',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.originals,'src'));const child=path.join(f.originals,'src','notes.txt');await writeFile(child,'Original folder source.\n');await writeFile(path.join(f.originals,'keep.txt'),'Keep this original.\n');
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({results,body})=>{
  assert.ok(body.tools.some(tool=>tool.function.name==='local_file_open'));
  if(!results.length)return [tool('local_file_open',{id:item.id})];
  const root=results[0].value;assert.equal(root.success,true,JSON.stringify(root));assert.equal(root.resultType,'directory_inventory');assert.equal(root.executedTool,'local_file_list');assert.equal(root.path,f.originals);assert.equal(root.read,false);assert.equal(root.content,null);assert.equal(root.contentAvailable,false);assert.equal(root.written,false);assert.equal(root.patched,false);assert.equal(root.automaticRecovery,undefined);
  const src=root.entries.find(entry=>entry.name==='src');assert.deepEqual(src,{name:'src',path:'src',kind:'folder'});
  if(results.length===1)return [tool('local_file_open',{id:item.id,file:src.path})];
  const nested=results[1].value;assert.equal(nested.success,true,JSON.stringify(nested));assert.equal(nested.resultType,'directory_inventory');assert.equal(nested.path,path.join(f.originals,'src'));assert.equal(nested.file,'src');assert.equal(nested.read,false);assert.equal(nested.content,null);assert.deepEqual(nested.entries,[{name:'notes.txt',path:'src/notes.txt',kind:'file'}]);
  if(results.length===2)return [tool('local_file_open',{id:item.id,file:nested.entries[0].path})];
  const text=results[2].value;assert.equal(text.success,true);assert.equal(text.resultType,'text');assert.equal(text.read,true);assert.equal(text.content,'Original folder source.\n');assert.match(text.sha256,/^[a-f0-9]{64}$/);
  if(results.length===3)return [tool('local_file_patch',{id:item.id,file:nested.entries[0].path,search:'Original folder source.',replacement:'Updated folder source.',expectedSha256:text.sha256})];
  assert.equal(results[3].value.success,true,JSON.stringify(results[3].value));return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected original folder and its src folder, then change notes.txt from Original folder source. to Updated folder source. Keep all other files.');
 assert.equal(result.done.complete,true,result.done.message.error);assert.equal(result.message.actions.length,4);assert.ok(result.message.actions.every(action=>action.success===true));assert.ok(result.message.actions.every(action=>action.origin!=='controller-recovery'));
 for(const [index,relative] of ['', 'src'].entries()){
  const action=result.message.actions[index];assert.equal(action.tool,'local_file_open');assert.equal(action.resultType,'directory_inventory');assert.equal(action.executedTool,'local_file_list');assert.equal(action.read,false);assert.equal(action.contentAvailable,false);assert.equal(action.relativeFile,relative);assert.ok(Array.isArray(action.entries));assert.equal(action.code,undefined);assert.doesNotMatch(action.message||'',/opened source text/i);
 }
 assert.equal(result.message.actions[2].resultType,'text');assert.equal(result.message.actions[2].read,true);assert.equal(await readFile(child,'utf8'),'Updated folder source.\n');assert.equal(await readFile(path.join(f.originals,'keep.txt'),'utf8'),'Keep this original.\n');assert.equal((await projectEntries(f.home)).length,0);
 const saved=(await f.api('/api/sessions/'+sessionId)).data.session.messages.at(-1);assert.equal(saved.actions[0].resultType,'directory_inventory');assert.deepEqual(saved.actions[1].entries,[{name:'notes.txt',path:'src/notes.txt',kind:'file'}]);
});

test('default opener returns a real typed archive inventory without invoking the text reader or fabricating recovery',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({results})=>{
  if(!results.length)return [tool('local_file_open',{id:item.id,file:'base.apk'})];
  assert.equal(results.length,1,'No invented model tool call is inserted');
  const value=results[0].value;assert.equal(value.success,true);assert.equal(value.resultType,'archive_inventory');assert.equal(value.executedTool,'local_file_archive_list');assert.equal(value.read,false);assert.equal(value.content,null);assert.equal(value.contentAvailable,false);
  assert.equal(value.automaticRecovery,undefined);assert.equal(value.inventoryOnly,true);assert.equal(value.memberPayloadsOpened,false);assert.equal(value.memberPayloadsDecoded,false);assert.deepEqual(value.entries,[]);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected package format and its archive inventory.');assert.equal(result.done.complete,true,result.done.message.error);
 assert.equal(result.calls.length,2);assert.equal(result.message.actions.length,1);
 const opened=result.message.actions[0];assert.equal(opened.success,true);assert.equal(opened.tool,'local_file_open');assert.equal(opened.resultType,'archive_inventory');assert.equal(opened.executedTool,'local_file_archive_list');assert.equal(opened.read,false);assert.equal(opened.contentAvailable,false);assert.equal(opened.memberPayloadsOpened,false);assert.equal(opened.origin,undefined);
 const saved=(await f.api('/api/sessions/'+sessionId)).data.session.messages.at(-1);assert.deepEqual(saved.actions,result.message.actions);
 assert.deepEqual(await readFile(file),bytes);assert.deepEqual(await readdir(f.originals),['base.apk']);assert.equal((await projectEntries(f.home)).length,0);
});

test('archive member lookup distinguishes exact, missing and duplicate names without filesystem reads or payload access',async t=>{
 const bytes=Buffer.from('UEsDBBQAAAAAAJayjV0JpDIsIwAAACMAAAARAAAAYXNzZXRzL2FwcC5jb25maWdTWU5USEVUSUNfTUVNQkVSX0JPRFlfRE9fTk9UX1JFVFVSTlBLAwQUAAAAAACWso1dFLYzOhkAAAAZAAAAFwAAAGFzc2V0cy9hcHAuY29uZmlnLmV4dHJhU1lOVEhFVElDX1BSRUZJWF9ORUlHSEJPUlBLAwQUAAAAAACWso1de8TL7AMAAAADAAAAFAAAAGFzc2V0cy9kdXBsaWNhdGUudHh0T05FUEsDBBQAAAAAAJayjV3syG2HAwAAAAMAAAAUAAAAYXNzZXRzL2R1cGxpY2F0ZS50eHRUV09QSwECFAAUAAAAAACWso1dCaQyLCMAAAAjAAAAEQAAAAAAAAAAAAAAgAEAAAAAYXNzZXRzL2FwcC5jb25maWdQSwECFAAUAAAAAACWso1dFLYzOhkAAAAZAAAAFwAAAAAAAAAAAAAAgAFSAAAAYXNzZXRzL2FwcC5jb25maWcuZXh0cmFQSwECFAAUAAAAAACWso1de8TL7AMAAAADAAAAFAAAAAAAAAAAAAAAgAGgAAAAYXNzZXRzL2R1cGxpY2F0ZS50eHRQSwECFAAUAAAAAACWso1d7MhthwMAAAADAAAAFAAAAAAAAAAAAAAAgAHVAAAAYXNzZXRzL2R1cGxpY2F0ZS50eHRQSwUGAAAAAAQABAAIAQAACgEAAAAA','base64');
 const f=await fixture(t),archive=path.join(f.originals,'base.apk');await writeFile(archive,bytes);await writeFile(path.join(f.originals,'notes.txt'),'Actual ordinary source fixture.\n');
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 const entries=['assets/app.config','assets/missing.json','assets/duplicate.txt'];
 f.setPlan(({body,results})=>{
  assert.ok(body.tools.some(tool=>tool.function.name==='local_file_archive_find'),'The read-only chat must advertise exact archive-member lookup.');
  if(results.length<entries.length)return [tool('local_file_archive_find',{id:item.id,file:'base.apk',entry:entries[results.length]})];
  for(const [index,{name,value}] of results.slice(0,3).entries()){
   assert.equal(name,'local_file_archive_find');assert.equal(value.success,true,JSON.stringify(value));assert.equal(value.entry,entries[index]);assert.equal(value.metadataOnly,true);assert.equal(value.inventoryOnly,true);
   assert.equal(value.memberPayloadsOpened,false);assert.equal(value.memberPayloadsDecoded,false);assert.equal(value.extracted,false);assert.equal(value.content,undefined);
   assert.equal(value.path,archive);assert.deepEqual(value.archiveReference,{selectionId:item.id,file:'base.apk',entry:entries[index],filesystemPath:null});
  }
  const [found,missing,duplicate]=results.map(result=>result.value);
  assert.equal(found.locationKind,'archive_entry');assert.equal(found.exists,true);assert.equal(found.unique,true);assert.equal(found.matchedEntries,1);assert.equal(found.entries[0].name,entries[0]);
  assert.equal(missing.locationKind,'missing_archive_entry');assert.equal(missing.exists,false);assert.equal(missing.matchedEntries,0);assert.deepEqual(missing.entries,[]);
  assert.equal(duplicate.locationKind,'ambiguous_archive_entry');assert.equal(duplicate.exists,true);assert.equal(duplicate.unique,false);assert.equal(duplicate.matchedEntries,2);assert.equal(duplicate.code,'LOCAL_ARCHIVE_ENTRY_AMBIGUOUS');
  assert.doesNotMatch(JSON.stringify(results),/SYNTHETIC_MEMBER_BODY_DO_NOT_RETURN|SYNTHETIC_PREFIX_NEIGHBOR/);
  if(results.length===3)return [tool('local_file_open',{id:item.id,file:'notes.txt'})];
  assert.equal(results[3].value.content,'Actual ordinary source fixture.\n');return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected package metadata for the three exact entry names and read notes.txt. Do not edit or extract any originals.');
 assert.equal(result.message.responseState,'completed',result.message.error);assert.equal(result.message.errorCode,undefined,result.message.error);assert.equal(result.calls.length,5);
 assert.equal(result.message.actions.filter(action=>action.tool==='local_file_archive_find').length,3);
 assert.ok(result.message.actions.some(action=>action.tool==='local_file_open'&&action.relativeFile==='notes.txt'&&action.success===true));
 assert.deepEqual(await readFile(archive),bytes);assert.deepEqual((await readdir(f.originals)).sort(),['base.apk','notes.txt']);assert.equal((await projectEntries(f.home)).length,0);
});

test('a damaged archive remains a real inventory failure and is never reported as readable text',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'broken.apk'),bytes=Buffer.from('504b03040000','hex');await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([file],sessionId);
 f.setPlan(({results})=>{
  if(!results.length)return [tool('local_file_open',{id:item.id})];
  assert.equal(results.length,1);const value=results[0].value;assert.equal(value.success,false);assert.equal(value.content,null);assert.equal(value.read,false);assert.equal(value.contentAvailable,false);assert.equal(value.executedTool,'local_file_archive_list');assert.ok(value.code||value.error||value.message);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected archive metadata and report any damage. Do not modify it.');
 assert.equal(result.message.actions.length,1);const action=result.message.actions[0];assert.equal(action.tool,'local_file_open');assert.equal(action.success,false);assert.equal(action.read,false);assert.equal(action.contentAvailable,false);assert.notEqual(action.resultType,'text');assert.notEqual(action.code,'LOCAL_FILE_TEXT_FORMAT');assert.deepEqual(await readFile(file),bytes);
});

test('selected folder creates a requested descendant at the original path without a workspace copy',async t=>{
 const f=await fixture(t),sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({results})=>!results.length?[tool('local_file_open',{id:item.id,file:'src/new.css'})]:results.length===1?[tool('local_file_write',{id:item.id,file:'src/new.css',content:'body { color: blue; }\n',expectedSha256:null})]:[]);
 const result=await f.message(sessionId,[item.id],'Save the requested source file inside the selected original folder.');assert.equal(result.done.complete,true);
 const created=path.join(f.originals,'src/new.css');assert.equal(await readFile(created,'utf8'),'body { color: blue; }\n');assert.equal((await projectEntries(f.home)).length,0);
 const write=result.message.actions.find(action=>action.tool==='local_file_write');assert.equal(write.success,true);assert.equal(write.savedTo,created);assert.equal(write.original,true);
});

test('same-batch incompatible patch and remaining write are not executed after a typed archive open',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId),target={id:item.id,file:'base.apk'};
 f.setPlan(({results})=>{
  if(!results.length)return [tool('local_file_open',target),tool('local_file_patch',{...target,search:'PK',replacement:'not binary text'}),tool('local_file_write',{...target,content:'must not replace APK',expectedSha256:null})];
  assert.fail('The same-batch repeat must be blocked before another model request');
 });
 const result=await f.message(sessionId,[item.id],'Edit the selected fixture files as UTF-8 text where compatible, and inspect unsupported formats.');assert.equal(result.done.complete,false);assert.equal(result.calls.length,1);
 assert.equal(result.message.errorCode,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_FILE_TEXT_FORMAT').length,0);
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,0);assert.equal(result.message.actions.length,1);assert.equal(result.message.actions[0].resultType,'archive_inventory');assert.equal(result.message.actions[0].read,false);
 assert.equal(result.message.actions.filter(action=>['local_file_write','local_file_patch'].includes(action.tool)).length,0,'Unexecuted proposals must not become failed or successful action receipts');
 assert.equal(result.message.workProgress.blockedProposal.tool,'local_file_patch');assert.equal(result.message.workProgress.blockedProposal.executed,false);assert.equal(result.message.workProgress.blockedProposal.reason,'known_incompatible_format');assert.equal(result.message.workProgress.blockedProposal.arguments.file,'base.apk');
 const saved=JSON.parse(await readFile(path.join(f.home,result.message.workProgress.checkpointPath),'utf8')),pending=saved.partialTurn.notExecutedToolCalls;
 assert.deepEqual(pending.map(item=>item.tool),['local_file_patch','local_file_write']);assert.ok(pending.every(item=>item.executed===false));assert.deepEqual(pending.map(item=>item.reason),['known_incompatible_format','batch_stopped_before_execution']);
 const unexecuted=saved.messages.filter(message=>message.role==='tool').map(message=>JSON.parse(message.content)).filter(value=>value.status==='not_executed');assert.equal(unexecuted.length,2);assert.ok(unexecuted.every(value=>value.success===false&&value.executed===false&&value.code==='LOCAL_FILE_CAPABILITY_REQUIRED'));
 assert.deepEqual(await readFile(file),bytes);assert.deepEqual(await readdir(f.originals),['base.apk']);assert.equal((await projectEntries(f.home)).length,0);
});

test('missing inspection automatically obtains exact actual inventory without guessing or creating a file',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({results})=>{
  if(!results.length)return [tool('local_file_inspect',{id:item.id,file:'guessed-app.apk'})];
  if(results.length===1){const value=results[0].value;assert.equal(value.success,false);assert.equal(value.code,'LOCAL_FILE_MISSING');assert.equal(value.exists,false);const recovery=value.automaticRecovery;assert.equal(recovery.result.success,true);assert.deepEqual(recovery.nextTool,{name:'local_file_list',arguments:{id:item.id,file:''}});assert.deepEqual(recovery.result.entries.map(entry=>entry.path),['base.apk']);return [tool('local_file_inspect',{id:item.id,file:recovery.result.entries[0].path})];}
  assert.equal(results.length,2);assert.equal(results[1].value.success,true);assert.equal(results[1].value.format,'zip');return [];
 });
 const result=await f.message(sessionId,[item.id],'Identify the selected synthetic package from its actual folder inventory.');assert.equal(result.done.complete,true,result.done.message.error);
 const failed=result.message.actions.find(action=>action.code==='LOCAL_FILE_MISSING');assert.equal(failed.success,false);assert.equal(failed.written,false);
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,1);
 assert.deepEqual(await readdir(f.originals),['base.apk']);assert.deepEqual(await readFile(file),bytes);assert.equal((await projectEntries(f.home)).length,0);
});

test('repeated missing folder proposals replan once without another failed listing and can use verified nested paths',async t=>{
 const f=await fixture(t,{prepare:async({originals})=>{await mkdir(path.join(originals,'MERGED_PROJECT/src'),{recursive:true});await mkdir(path.join(originals,'MERGED_PROJECT/scripts'));await writeFile(path.join(originals,'MERGED_PROJECT/src/main.txt'),'Verified fixture source.');}});
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({index,results})=>{
  assert.ok(index<=4,'The missing-directory recovery must converge on actual paths');
  if(index===1)return [tool('local_file_list',{id:item.id,file:'src'})];
  if(index===2){assert.equal(results[0].value.code,'LOCAL_DIRECTORY_MISSING');assert.equal(results[0].value.success,false);assert.equal(results[0].value.automaticRecovery.result.success,true);return [tool('local_file_list',{id:item.id,file:'src/'}),tool('local_file_list',{id:item.id,file:'scripts'})];}
  if(index===3){const pending=results.filter(entry=>entry.value.status==='not_executed');assert.equal(pending.length,2);assert.ok(pending.every(entry=>entry.value.executed===false&&entry.value.success===false));return [tool('local_file_list',{id:item.id,file:'MERGED_PROJECT/src'}),tool('local_file_list',{id:item.id,file:'MERGED_PROJECT/scripts'})];}
  return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the real source and script folder names without editing them.');
 assert.equal(result.done.complete,true,result.message.error);assert.equal(result.message.actions.filter(action=>action.success===false).length,1);
 const failure=result.message.actions.find(action=>action.code==='LOCAL_DIRECTORY_MISSING');assert.equal(failure.success,false);assert.equal(failure.relativeFile,'src');
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,1);
 for(const relative of ['MERGED_PROJECT/src','MERGED_PROJECT/scripts'])assert.ok(result.message.actions.some(action=>action.tool==='local_file_list'&&action.success===true&&action.relativeFile===relative));
 assert.equal(await lstat(path.join(f.originals,'src')).catch(()=>null),null);assert.equal(await lstat(path.join(f.originals,'scripts')).catch(()=>null),null);
 assert.equal(await readFile(path.join(f.originals,'MERGED_PROJECT/src/main.txt'),'utf8'),'Verified fixture source.');
});

test('a missing original folder created later is freshly listed instead of being blocked by stale evidence',async t=>{
 const f=await fixture(t),sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(async({index,results})=>{
  if(index===1)return [tool('local_file_list',{id:item.id,file:'src'})];
  if(index===2){assert.equal(results[0].value.code,'LOCAL_DIRECTORY_MISSING');await mkdir(path.join(f.originals,'src'));await writeFile(path.join(f.originals,'src/created.txt'),'Created between attempts.');return [tool('local_file_list',{id:item.id,file:'src/'})];}
  assert.equal(index,3);assert.equal(results.at(-1).value.success,true);assert.deepEqual(results.at(-1).value.entries.map(entry=>entry.path),['src/created.txt']);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected source folder if it exists; do not create replacement files.');
 assert.equal(result.done.complete,true,result.message.error);assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_DIRECTORY_MISSING').length,1);
 assert.ok(result.message.actions.some(action=>action.tool==='local_file_list'&&action.relativeFile==='src/'&&action.success===true));
 assert.equal(result.calls.flatMap(call=>call.messages).some(message=>message.role==='tool'&&JSON.parse(message.content).status==='not_executed'),false);
});

test('replaced selected-root identity produces a real access error instead of cached missing-folder success',async t=>{
 const f=await fixture(t),sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(async({index,results})=>{
  if(index===1)return [tool('local_file_list',{id:item.id,file:'src'})];
  if(index===2){assert.equal(results[0].value.code,'LOCAL_DIRECTORY_MISSING');await rename(f.originals,f.originals+'-retained');await mkdir(f.originals);await mkdir(path.join(f.originals,'src'));return [tool('local_file_list',{id:item.id,file:'src'})];}
  assert.equal(index,3);const value=results.at(-1).value;assert.equal(value.success,false);assert.match(value.error,/identity|moved|select.*again/i);assert.equal(value.automaticRecovery,undefined);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected original source folder without modifying it.');
 assert.equal(result.message.actions.filter(action=>action.success===false).length,2);
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,1);
 assert.ok(result.message.actions.some(action=>action.success===false&&/identity|moved|select.*again/i.test(action.error||'')));
});

test('reselecting a replacement root at the same path refreshes missing-folder inventory even when the id is reused',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'old-root.txt'),'Old root marker.');
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);let firstVersion;
 f.setPlan(async({index,results})=>{
  if(index===1)return [tool('local_file_list',{id:item.id,file:'src'})];
  if(index===2){firstVersion=results[0].value.selectionVersion;assert.equal(typeof firstVersion,'string');await rename(f.originals,f.originals+'-retained');await mkdir(f.originals);await writeFile(path.join(f.originals,'new-root.txt'),'New root marker.');const [selected]=await f.select([f.originals],sessionId);assert.equal(selected.id,item.id);return [tool('local_file_list',{id:item.id,file:'src'})];}
  assert.equal(index,3);const value=results.at(-1).value;assert.equal(value.code,'LOCAL_DIRECTORY_MISSING');assert.notEqual(value.selectionVersion,firstVersion);assert.equal(value.automaticRecovery.reused,false);assert.deepEqual(value.automaticRecovery.result.entries.map(entry=>entry.path),['new-root.txt']);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected original source folder without changing it.');
 assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_DIRECTORY_MISSING').length,2,'Both misses happened on different actual roots and remain recorded');
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,2);
});

test('ignoring a missing-directory replan stops with unexecuted proposals and retains the one real failure',async t=>{
 const f=await fixture(t),sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({index})=>{assert.ok(index<=3,'An unchanged missing folder must not loop forever');return [tool('local_file_list',{id:item.id,file:index===1?'src':'src/'})];});
 const result=await f.message(sessionId,[item.id],'Inspect the selected original source folder without creating it.');
 assert.equal(result.done.complete,false);assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_DIRECTORY_MISSING').length,1);assert.equal(result.message.actions.filter(action=>action.success===false).length,1);
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,1);
 assert.equal(result.message.workProgress.blockedProposal.executed,false);assert.equal(result.message.workProgress.blockedProposal.reason,'known_missing_directory');
 const checkpoint=JSON.parse(await readFile(path.join(f.home,result.message.workProgress.checkpointPath),'utf8'));
 assert.ok(checkpoint.messages.some(message=>message.role==='tool'&&JSON.parse(message.content).code==='LOCAL_DIRECTORY_MISSING'));
 assert.ok(checkpoint.partialTurn.notExecutedToolCalls.every(call=>call.executed===false));
 assert.equal(await lstat(path.join(f.originals,'src')).catch(()=>null),null);
});

test('archive child filesystem path recovers exact metadata without claiming the member exists',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({results})=>{
  if(!results.length)return [tool('local_file_inspect',{id:item.id,file:'base.apk/assets/app.config'})];
  assert.equal(results.length,1);const value=results[0].value;assert.equal(value.success,false);assert.equal(value.code,'LOCAL_FILE_PATH_ANCESTOR');assert.equal(value.virtualEntryVerified,false);assert.equal(value.ancestor.file,'base.apk');assert.equal(value.requestedSuffix,'assets/app.config');
  assert.deepEqual(value.automaticRecovery.nextTool,{name:'local_file_archive_list',arguments:{id:item.id,file:'base.apk',prefix:'assets/app.config'}});assert.equal(value.automaticRecovery.result.success,true);assert.deepEqual(value.automaticRecovery.result.entries,[]);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the synthetic package metadata.');assert.equal(result.done.complete,true,result.done.message.error);
 assert.equal(result.message.actions[0].success,false);assert.equal(result.message.actions[1].origin,'controller-recovery');assert.deepEqual(await readFile(file),bytes);assert.deepEqual(await readdir(f.originals),['base.apk']);
});

test('a model that repeats unchanged archive metadata stops with precise capability evidence rather than a fake text failure',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(({results})=>{assert.ok(results.length<8,'Repeated metadata operations must not continue indefinitely');return [tool('local_file_open',{id:item.id,file:'base.apk'})];});
 const result=await f.message(sessionId,[item.id],'Inspect the synthetic package inventory.');
 assert.equal(result.done.complete,false);assert.match(result.done.message.error,/unchanged|repeated|recovery/i);
 assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_FILE_TEXT_FORMAT').length,0);
 assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,0);assert.ok(result.message.actions.length>1);assert.ok(result.message.actions.every(action=>action.tool==='local_file_open'&&action.success===true&&action.resultType==='archive_inventory'&&action.read===false));
 assert.equal(result.message.errorCode,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(result.message.workProgress.reason,'LOCAL_FILE_CAPABILITY_REQUIRED');
 assert.equal(result.message.workProgress.capability.selectionId,item.id);assert.equal(result.message.workProgress.capability.file,'base.apk');assert.equal(result.message.workProgress.capability.inspectionTool,'local_file_archive_list');assert.equal(result.message.workProgress.capability.inventoryOnly,true);
 assert.match(result.message.error,/already completed.*archive metadata/i);assert.deepEqual(await readFile(file),bytes);
});

test('an individually selected archive cannot bypass the known-format guard by changing to its basename',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const sessionId=await f.create(),[item]=await f.select([file],sessionId);
 f.setPlan(({results})=>{assert.ok(results.length<2,'Known incompatible patch must not execute');return results.length?[tool('local_file_patch',{id:item.id,file:'base.apk',search:'PK',replacement:'not source'})]:[tool('local_file_open',{id:item.id})];});
 const result=await f.message(sessionId,[item.id],'Edit the selected original only when it supports text edits; inspect its format first.');
 assert.equal(result.message.errorCode,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_FILE_TEXT_FORMAT').length,0);assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,0);assert.equal(result.message.actions.length,1);assert.equal(result.message.actions[0].resultType,'archive_inventory');
 assert.equal(result.message.workProgress.blockedProposal.executed,false);assert.equal(result.message.workProgress.blockedProposal.arguments.file,'base.apk');assert.deepEqual(await readFile(file),bytes);
});

test('a freshly changed selected file version is checked again and can become readable source',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(file,bytes);
 const source='External fixture replaced this original with compatible UTF-8 source.\n',sessionId=await f.create(),[item]=await f.select([f.originals],sessionId);
 f.setPlan(async({results})=>{
  if(!results.length)return [tool('local_file_open',{id:item.id,file:'base.apk'})];
  if(results.length===1){assert.equal(results[0].value.resultType,'archive_inventory');assert.equal(results[0].value.read,false);await writeFile(file,source);return [tool('local_file_open',{id:item.id,file:'base.apk'})];}
  assert.equal(results.length,2);assert.equal(results[1].value.success,true);assert.equal(results[1].value.content,source);assert.equal(results[1].value.resultType,'text');assert.equal(results[1].value.read,true);return [];
 });
 const result=await f.message(sessionId,[item.id],'Inspect the selected original and report its current readable contents if available. Preserve it without edits.');
 assert.equal(result.message.responseState,'completed',result.message.error);assert.equal(result.message.errorCode,undefined,result.message.error);assert.equal(result.calls.length,3);
 assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_FILE_TEXT_FORMAT').length,0);assert.equal(result.message.actions.filter(action=>action.tool==='local_file_open'&&action.success===true).length,2);assert.ok(!result.message.actions.some(action=>action.kind==='write'));
 assert.equal(await readFile(file,'utf8'),source);
});

test('moved originals stay failed and are never silently recreated at their old path',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'source.txt'),moved=path.join(f.originals,'moved.txt');await writeFile(file,'Original.');const sessionId=await f.create(),[item]=await f.select([file],sessionId);await rename(file,moved);
 f.setPlan(({results})=>results.length?[]:[tool('local_file_open',{id:item.id})]);
 const response=await f.api('/api/sessions/'+sessionId+'/messages',{content:'Inspect the selected original file.',model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:[item.id],systemInstructions:'Use a single agent for this request.'});assert.equal(response.status,409,response.text);assert.match(response.data.error,/moved|deleted|identity|unavailable/i);assert.equal(f.getCalls().length,0,'A stale original must be rejected before inference.');
 assert.equal(await readFile(moved,'utf8'),'Original.');assert.deepEqual(await readdir(f.originals),['moved.txt']);
});

test('selecting a nonexistent original returns 404 without registering or creating a replacement',async t=>{
 const f=await fixture(t),missing=path.join(f.originals,'missing.txt');
 const selected=await f.api('/api/local-files/select',{paths:[missing]});assert.equal(selected.status,404,selected.text);assert.match(selected.data.error,/unavailable|exist/i);
 assert.deepEqual((await f.api('/api/local-files')).data.items,[]);assert.deepEqual(await readdir(f.originals),[]);assert.equal(f.getCalls().length,0);
});

test('forged Explorer reveal requests are rejected without accepting a caller-supplied executable or path',async t=>{
 const f=await fixture(t),sessionId=await f.create();
 const forged=await f.api('/api/local-files/reveal',{sessionId,messageId:'00000000-0000-4000-8000-000000000000',actionIndex:999,path:'C:\\Windows\\System32\\cmd.exe'});assert.ok(forged.status>=400&&forged.status<500,forged.text);
 const raw=await f.api('/api/local-files/reveal',{path:'C:\\Windows\\System32\\cmd.exe'});assert.ok(raw.status>=400&&raw.status<500,raw.text);
 const unknown=await f.api('/api/local-files/reveal',{selectionId:'local-000000000000000000000000'});assert.ok(unknown.status>=400&&unknown.status<500,unknown.text);
});

test('a successful original patch reveals exactly its recorded original through the Explorer adapter',{skip:!!process.env.VANTA_TEST_EXE},async t=>{
 const f=await fixture(t),file=path.join(f.originals,'original title.txt');await writeFile(file,'Original title\n');const sessionId=await f.create(),[item]=await f.select([file],sessionId);
 f.setPlan(({results})=>!results.length?[tool('local_file_open',{id:item.id})]:results.length===1?[tool('local_file_patch',{id:item.id,search:'Original title',replacement:'Updated title',expectedSha256:results[0].value.sha256})]:[]);
 const result=await f.message(sessionId,[item.id]),actionIndex=result.message.actions.findIndex(action=>action.tool==='local_file_patch');assert.ok(actionIndex>=0);assert.equal(result.message.actions[actionIndex].success,true);
 const response=await f.api('/api/local-files/reveal',{sessionId,messageId:result.message.id,actionIndex});assert.equal(response.status,200,response.text);assert.deepEqual(await f.revealed(),{full:file,kind:'file'});assert.equal(response.data.path,file);assert.equal(response.data.kind,'file');assert.equal(await readFile(file,'utf8'),'Updated title\n');
});

test('recorded project writes and file-null packaged artifacts reveal their canonical files without executing them',{skip:!!process.env.VANTA_TEST_EXE},async t=>{
 const sessionId='11111111-1111-4111-8111-111111111111',messageId='22222222-2222-4222-8222-222222222222',project='reveal-project';
 const f=await fixture(t,{prepare:async({home})=>{
  const folder=path.join(home,'projects',project),now=new Date().toISOString();await mkdir(path.join(folder,'dist'),{recursive:true});await mkdir(path.join(home,'data'),{recursive:true});await writeFile(path.join(folder,'index.html'),'<h1>Saved original project file</h1>');await writeFile(path.join(folder,'dist','App.exe'),Buffer.from('MZ fixture artifact; never execute'));
  const actions=[{tool:'site_write',kind:'write',success:true,project,file:'index.html',savedTo:'projects/'+project+'/index.html'},{tool:'site_task',kind:'command',success:true,project,file:null,savedTo:'projects/'+project+'/dist/App.exe',artifacts:[{file:'dist/App.exe',savedTo:'projects/'+project+'/dist/App.exe'}]}];
  await writeFile(path.join(home,'data/sessions.json'),JSON.stringify({sessions:[{id:sessionId,title:'Recorded output fixture',model:'qwen3:14b',createdAt:now,updatedAt:now,messages:[{id:messageId,role:'assistant',content:'Created recorded files.',createdAt:now,actions}]}]}));
 }});
 for(const [actionIndex,relative] of [[0,'index.html'],[1,'dist/App.exe']]){
  const response=await f.api('/api/local-files/reveal',{sessionId,messageId,actionIndex}),expected=path.join(f.home,'projects',project,...relative.split('/'));assert.equal(response.status,200,response.text);assert.deepEqual(await f.revealed(),{full:expected,kind:'file'});assert.equal(response.data.path,expected);assert.equal(response.data.opened,true);
 }
 assert.equal(f.getCalls().length,0);assert.equal(await readFile(path.join(f.home,'projects',project,'dist/App.exe'),'utf8'),'MZ fixture artifact; never execute');
});

test('another chat cannot overlap an active original edit or overwrite it while its model response is pending',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'title.txt');await writeFile(file,'Original title\n');const firstSession=await f.create(),secondSession=await f.create(),[item]=await f.select([file],firstSession),[folder]=await f.select([f.originals],secondSession);
 let release,started;const pending=new Promise(resolve=>release=resolve),begun=new Promise(resolve=>started=resolve);t.after(()=>release());
 f.setPlan(async({results})=>{
  if(!results.length){started();await pending;return [tool('local_file_open',{id:item.id})];}
  return results.length===1?[tool('local_file_patch',{id:item.id,search:'Original title',replacement:'First chat title',expectedSha256:results[0].value.sha256})]:[];
 });
 const first=f.message(firstSession,[item.id]);await Promise.race([begun,wait(5000).then(()=>{throw Error('The first mock model did not begin.');})]);
 const conflict=await f.api('/api/sessions/'+secondSession+'/messages',{content:'Change title text in the selected original folder.',model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:[folder.id],systemInstructions:'Use a single agent for this request.'});
 assert.equal(conflict.status,409,conflict.text);assert.match(conflict.data.error,/another chat|working|editing|wait/i);assert.equal(f.getCalls().length,1,'The overlapping request must be rejected before it calls a model.');assert.equal(await readFile(file,'utf8'),'Original title\n');
 release();const result=await first;assert.equal(result.done.complete,true,result.done.message.error);assert.equal(await readFile(file,'utf8'),'First chat title\n');assert.deepEqual(await readdir(f.originals),['title.txt']);assert.equal((await projectEntries(f.home)).length,0);
});
