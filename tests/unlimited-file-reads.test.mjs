import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,lstat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(tmpdir(),'vanta-unlimited-file-read-tests');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=(name,args)=>({function:{name,arguments:args}});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const largeText='START_LARGE_UTF8_ORIGINAL\n'+('row: café 漢字 😀 '+'x'.repeat(64)+'\n').repeat(16000)+'TAIL_LARGE_UTF8_ORIGINAL_62497\n';
assert.ok(Buffer.byteLength(largeText,'utf8')>1_000_000,'The read fixture must exceed every former application read cap.');
const roleNames=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
function completeText(value,expected=largeText){
 assert.equal(typeof value.content,'string','The tool must return actual source text.');
 assert.equal(Buffer.byteLength(value.content,'utf8'),Buffer.byteLength(expected,'utf8'),'The returned source must preserve the entire UTF-8 byte length.');
 assert.equal(hash(Buffer.from(value.content,'utf8')),hash(Buffer.from(expected,'utf8')),'The returned source must contain the actual entire file, including its tail.');
 assert.ok(value.content.endsWith(expected.slice(-80)),'The final source characters must not be truncated.');
}

async function fixture(t,{prepare}={}){
 await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'case-')),home=path.join(base,'app'),originals=path.join(base,'originals');await mkdir(home);await mkdir(originals);
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const name of ['server.mjs','package.json','public','tools','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,name),path.join(home,name),{recursive:true});
 await mkdir(path.join(home,'projects/read-fixture'),{recursive:true});
 await writeFile(path.join(home,'projects/read-fixture/index.html'),'<h1>Existing read fixture</h1>\n');
 await writeFile(path.join(home,'projects/read-fixture/large.txt'),largeText,'utf8');
 await prepare?.({home,originals});
 let plan=()=>[],failure=null;const submissions=[],sessions=new Set();
 const mock=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show'){for await(const chunk of req){}return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  try{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));submissions.push(body);
   const system=body.messages.find(message=>message.role==='system')?.content||'',role=roleNames.find(name=>system.includes('Your role is '+name+'.'))||'Direct';
   const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
   const calls=await plan({body,results,role,index:submissions.length})||[];
   res.setHeader('content-type','application/x-ndjson');return res.end(JSON.stringify({message:{role:'assistant',content:calls.length?'':'Read the actual fixture without changing its files.',...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:10,eval_count:5})+'\n');
  }catch(error){failure=error;res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({error:'Fixture assertion failed: '+error.message})+'\n');}
 });
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,OPEN_BROWSER:'0',PORT:new URL(url).port,OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPENAI_API_KEY:''};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE','VANTA_MODEL_IDLE_TIMEOUT_MS'])delete env[key];
 if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(executable||process.execPath,executable?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);
 const closed=new Promise(resolve=>child.once('close',resolve));
 async function closeWithin(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,ms))]);}finally{clearTimeout(timer);}}
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   for(const id of sessions)await api('/api/sessions/'+id+'/stop',{}).catch(()=>{});
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await closeWithin(3500);
   if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await closeWithin(3000);}
  }
  mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
  assert.ok(child.exitCode!==null||child.signalCode!==null,'Fixture must exit before deleting its working directory.');
  assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.match(path.basename(base),/^case-/);assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  if(failure)throw failure;
 });
 const deadline=Date.now()+(executable?120000:12000);for(;;){if(child.exitCode!==null)throw Error(output);try{if((await api('/api/teams')).status===200)break;}catch{}if(Date.now()>deadline)throw Error('Fixture failed to start: '+output);await pause(40);}
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 async function session(){const response=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(response.status,201,response.text);sessions.add(response.data.session.id);return response.data.session.id;}
 async function chat(overrides={}){
  const id=await session(),response=await api('/api/sessions/'+id+'/messages',{model:'qwen3:14b',content:'Inspect the supplied fixture using the available read tools.',agent:true,computer:false,run:false,web:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.',...overrides});
  assert.equal(response.status,200,response.text);const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,'The request must send its real terminal record.');
  if(failure)throw failure;return {id,done,message:(await api('/api/sessions/'+id)).data.session.messages.at(-1),events};
 }
 return {home,originals,api,chat,submissions,setPlan:handler=>{plan=handler;},check:()=>{if(failure)throw failure;}};
}

test('site_read returns a complete UTF-8 source larger than one megabyte without changing it',async t=>{
 const f=await fixture(t);let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('site_read',{project:'read-fixture',file:'large.txt'})];completeText(results[0].value);received=true;return [];});
 const result=await f.chat();assert.equal(received,true);assert.equal(result.done.complete,true);assert.equal(result.message.actions.find(action=>action.tool==='site_read').success,true);
 assert.equal(hash(await readFile(path.join(f.home,'projects/read-fixture/large.txt'))),hash(Buffer.from(largeText)));assert.equal(result.message.actions.some(action=>action.kind==='write'),false);
});

test('computer file_read can resolve and completely read a large uniquely named source at its canonical path',async t=>{
 const f=await fixture(t);let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('file_read',{file:'read-fixture/stale-folder/large.txt'})];completeText(results[0].value);assert.equal(results[0].value.file,'read-fixture/large.txt');received=true;return [];});
 const result=await f.chat({computer:true});assert.equal(received,true);assert.equal(result.done.complete,true);assert.equal(result.message.actions.find(action=>action.tool==='file_read').success,true);
 assert.equal(hash(await readFile(path.join(f.home,'projects/read-fixture/large.txt'))),hash(Buffer.from(largeText)));
});

test('site_excerpt returns the explicitly requested line range beyond former line and character caps',async t=>{
 const lines=Array.from({length:300},(_,i)=>'LINE_'+String(i+1).padStart(3,'0')+'_'+('漢éZ'.repeat(90))),content=lines.join('\n');
 const f=await fixture(t,{prepare:async({home})=>writeFile(path.join(home,'projects/read-fixture/excerpt.txt'),content)});let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('site_excerpt',{project:'read-fixture',file:'excerpt.txt',start:11,count:240})];const value=results[0].value;assert.equal(value.from,11);assert.equal(value.totalLines,300);assert.equal(value.lines.split('\n').length,240);assert.ok(value.lines.startsWith('11: '+lines[10]));assert.ok(value.lines.endsWith('250: '+lines[249]));assert.ok(value.lines.length>12000);received=true;return [];});
 const result=await f.chat();assert.equal(received,true);assert.equal(result.done.complete,true);assert.equal(await readFile(path.join(f.home,'projects/read-fixture/excerpt.txt'),'utf8'),content);
});

test('site_grep returns every matching full line beyond the former match and line-length caps',async t=>{
 const lines=Array.from({length:70},(_,i)=>'READ_MATCH_'+i+'_'+('source text '.repeat(55))+'_LINE_TAIL_'+i),content=lines.join('\n');
 const f=await fixture(t,{prepare:async({home})=>writeFile(path.join(home,'projects/read-fixture/grep.txt'),content)});let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('site_grep',{project:'read-fixture',file:'grep.txt',query:'READ_MATCH_'})];const value=results[0].value;assert.equal(value.matches.length,70);for(let i=0;i<70;i++){assert.equal(value.matches[i].line,i+1);assert.equal(value.matches[i].text,lines[i]);}assert.equal(value.truncated,false);received=true;return [];});
 const result=await f.chat();assert.equal(received,true);assert.equal(result.done.complete,true);
});

test('text reads still reject binary originals explicitly and leave the bytes untouched',async t=>{
 const bytes=Buffer.from([1,0,255,12,80,78,71]);const f=await fixture(t,{prepare:async({home})=>writeFile(path.join(home,'projects/read-fixture/binary.dat'),bytes)});let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('site_read',{project:'read-fixture',file:'binary.dat'}),call('file_read',{file:'read-fixture/binary.dat'})];assert.equal(results.length,2);for(const result of results){assert.equal(result.value.success,false);assert.match(result.value.error,/binary|UTF-8|text files/i);}received=true;return [];});
 const result=await f.chat({computer:true});assert.equal(received,true);assert.equal(result.message.actions.filter(action=>action.success===false).length,2);assert.deepEqual(await readFile(path.join(f.home,'projects/read-fixture/binary.dat')),bytes);
});

test('selected-original reads retain complete large text and cannot widen their scope to another file',async t=>{
 const f=await fixture(t),original=path.join(f.originals,'original.txt'),outside=path.join(f.originals,'outside.txt');await writeFile(original,largeText);await writeFile(outside,'PRIVATE_OUTSIDE_SELECTION_747');
 const selected=await f.api('/api/local-files/select',{paths:[original]});assert.equal(selected.status,200,selected.text);const id=selected.data.items[0].id;let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('local_file_open',{id})];if(results.length===1){completeText(results[0].value);assert.equal(results[0].value.sha256,hash(Buffer.from(largeText)));received=true;return [call('local_file_open',{id,file:'../outside.txt'})];}assert.equal(results.at(-1).value.success,false);assert.ok(!JSON.stringify(results.at(-1).value).includes('PRIVATE_OUTSIDE_SELECTION_747'));return [];});
 const result=await f.chat({computer:true,localFiles:[id]});assert.equal(received,true);assert.equal(result.done.complete,true);assert.deepEqual((await readdir(f.originals)).sort(),['original.txt','outside.txt']);assert.equal(hash(await readFile(original)),hash(Buffer.from(largeText)));assert.equal(await readFile(outside,'utf8'),'PRIVATE_OUTSIDE_SELECTION_747');
});

test('all local source readers support an explicit line range while retaining the full-file hash and continuation metadata',async t=>{
 const lines=Array.from({length:320},(_,i)=>'RANGE_ROW_'+String(i+1).padStart(3,'0')+'_café_漢字_😀'),content=lines.map(line=>line+'\r\n').join('');
 const f=await fixture(t,{prepare:async({home,originals})=>{await writeFile(path.join(home,'projects/read-fixture/ranges.txt'),content);await writeFile(path.join(originals,'ranges.txt'),content);}});
 const selected=await f.api('/api/local-files/select',{paths:[path.join(f.originals,'ranges.txt')]});assert.equal(selected.status,200,selected.text);const id=selected.data.items[0].id;
 for(const mode of [
  {name:'site_read',args:{project:'read-fixture',file:'ranges.txt'},body:{}},
  {name:'file_read',args:{file:'read-fixture/ranges.txt'},body:{computer:true}},
  {name:'local_file_open',args:{id},body:{computer:true,localFiles:[id]}}
 ]){
  let received=false;
  f.setPlan(({results})=>{if(!results.length)return [call(mode.name,{...mode.args,start:175,count:25})];const value=results[0].value;
   assert.equal(value.content,lines.slice(174,199).map(line=>line+'\r\n').join(''),mode.name+' must return the selected complete lines with their actual CRLF endings.');
   assert.equal(value.sha256,hash(Buffer.from(content)));assert.equal(value.fullFileSha256,hash(Buffer.from(content)));assert.equal(value.bytes,Buffer.byteLength(content));assert.equal(value.returnedBytes,Buffer.byteLength(value.content));
   assert.equal(value.complete,false);assert.equal(value.truncated,false);assert.equal(value.hasMore,true);assert.equal(value.totalLines,320);
   for(const [key,expected] of Object.entries({start:175,count:25,end:199,totalLines:320,complete:false,hasMore:true,nextStart:200}))assert.equal(value.range?.[key],expected,mode.name+' range.'+key);received=true;return [];
  });
  const result=await f.chat(mode.body);assert.equal(received,true,mode.name);assert.equal(result.done.complete,true,result.message.error);
 }
 assert.equal(hash(await readFile(path.join(f.home,'projects/read-fixture/ranges.txt'))),hash(Buffer.from(content)));assert.equal(hash(await readFile(path.join(f.originals,'ranges.txt'))),hash(Buffer.from(content)));
});

test('source inventories include every visible scoped file and directory beyond former count and depth caps',async t=>{
 const names=Array.from({length:230},(_,i)=>'file-'+String(i).padStart(3,'0')+'.txt'),deep='nested/one/two/three/four/five/six/seven/tail.txt';
 const f=await fixture(t,{prepare:async({home})=>{const folder=path.join(home,'projects/read-fixture');await Promise.all(names.map(name=>writeFile(path.join(folder,name),'Fixture source.')));await mkdir(path.dirname(path.join(folder,deep)),{recursive:true});await writeFile(path.join(folder,deep),'DEEP_SOURCE_TAIL');}});let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('site_files',{project:'read-fixture'}),call('file_list',{path:'read-fixture'})];assert.equal(results.length,2);
  const project=results.find(item=>item.name==='site_files').value,computer=results.find(item=>item.name==='file_list').value;
  assert.equal(project.files.length,233);for(const name of [...names,'index.html','large.txt',deep])assert.ok(project.files.includes(name),'The project inventory must include '+name);
  assert.equal(computer.entries.length,233);assert.notEqual(computer.truncated,true);for(const name of [...names,'index.html','large.txt','nested'])assert.ok(computer.entries.some(entry=>entry.name===name),'The directory listing must include '+name);
  received=true;return [];
 });
 const result=await f.chat({computer:true});assert.equal(received,true);assert.equal(result.done.complete,true);
});

test('a small exact patch can inspect and update the tail of an existing source beyond the former patch read cap',async t=>{
 const f=await fixture(t),expected=largeText.replace('TAIL_LARGE_UTF8_ORIGINAL_62497','TAIL_LARGE_UTF8_PATCHED_62497');let received=false;
 f.setPlan(({results})=>{if(!results.length)return [call('site_patch',{project:'read-fixture',file:'large.txt',search:'TAIL_LARGE_UTF8_ORIGINAL_62497',replacement:'TAIL_LARGE_UTF8_PATCHED_62497'})];assert.equal(results[0].value.patched,true);assert.notEqual(results[0].value.success,false);received=true;return [];});
 const result=await f.chat();assert.equal(received,true);assert.equal(result.done.complete,true);assert.equal(hash(await readFile(path.join(f.home,'projects/read-fixture/large.txt'))),hash(Buffer.from(expected)));
});

test('read-only six-role teams receive complete parseable source JSON rather than a cut-off tool payload',async t=>{
 const f=await fixture(t);let received=false;
 f.setPlan(({body,role,results})=>{
  assert.ok(!(body.tools||[]).some(tool=>['site_write','site_patch','file_write','local_file_write','local_file_patch'].includes(tool.function.name)),'A read-only role cannot gain writing tools when read limits are removed.');
  if(role==='Researcher'&&!results.length)return [call('site_read',{project:'read-fixture',file:'large.txt'})];
  if(role==='Researcher'){assert.equal(results.length,1);completeText(results[0].value);received=true;}return [];
 });
 const result=await f.chat({content:'Use the six-role agent team to review project "read-fixture" read-only. Inspect large.txt and report actual facts.',systemInstructions:''});
 assert.equal(received,true);assert.equal(result.done.complete,true);assert.ok(result.message.team,'The chat must retain its real team context.');
 const task=(await f.api('/api/teams/'+result.message.team.id)).data.task;assert.equal(task.readOnly,true);assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));assert.equal(task.actions.some(action=>action.kind==='write'),false);assert.equal(hash(await readFile(path.join(f.home,'projects/read-fixture/large.txt'))),hash(Buffer.from(largeText)));
});
