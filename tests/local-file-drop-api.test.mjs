import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,lstat,stat,utimes,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent=path.join(os.tmpdir(),'vanta-file-drop-api-tests');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const tool=(name,args)=>({function:{name,arguments:args}});
async function descriptor(full,{hash=true}={}){
 const info=await stat(full),bytes=hash?await readFile(full):null;
 return {name:path.basename(full),size:info.size,lastModified:Math.trunc(info.mtimeMs),...(hash?{sha256:sha(bytes)}:{})};
}
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function fixture(t){
 // Only the native adapters are mocked. The real HTTP server, drop resolver,
 // registry and selected-original editing tools run in a private home.
 await readFile(path.join(source,'tools/local-file-drop.mjs'));
 await mkdir(temporaryParent,{recursive:true});
 const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'originals');
 await mkdir(home);await mkdir(originals);
 for(const filename of ['server.mjs','package.json','public','tools'])await cp(path.join(source,filename),path.join(home,filename),{recursive:true});
 await cp(path.join(home,'tools/local-file-drop.mjs'),path.join(home,'tools/local-file-drop.real.mjs'));
 await writeFile(path.join(home,'tools/local-file-drop.mjs'),[
  "import {readFile,appendFile} from 'node:fs/promises';",
  "import {createLocalFileDrop as realFactory} from './local-file-drop.real.mjs';",
  "const config=new URL('../drop-native-fixture.json',import.meta.url),calls=new URL('../drop-native-calls.jsonl',import.meta.url);",
  "async function selected(kind,files){const data=JSON.parse(await readFile(config,'utf8'));await appendFile(calls,JSON.stringify({kind,files:files||null})+'\\n');if(data[kind+'Error'])throw Error(data[kind+'Error']);return data[kind+'Paths']||[];}",
  "export const createLocalFileDrop=options=>realFactory({...options,explorerSelectionImpl:()=>selected('explorer'),pickImpl:files=>selected('picker',files)});",
 ].join('\n'));
 const nativeFile=path.join(home,'drop-native-fixture.json');
 await writeFile(nativeFile,JSON.stringify({explorerPaths:[],pickerPaths:[]}));
 let plan=()=>[],modelCalls=[];
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);modelCalls.push(body);
  const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
  const generated=await plan({body,results,index:modelCalls.length});
  res.setHeader('content-type','application/x-ndjson');
  res.end(JSON.stringify({message:{role:'assistant',content:generated.length?'':'The recorded original-file operation is complete.',...(generated.length?{tool_calls:generated}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+await freePort();
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('VANTA_')||key.startsWith('NODE_TEST_'))delete env[key];
 Object.assign(env,{VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(url).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''});
 const child=spawn(process.execPath,[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   try{const owner=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+owner.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   if(child.exitCode===null&&child.signalCode===null)await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3500)]);
   if(child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');
    if(child.exitCode===null&&child.signalCode===null)await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3000)]);
   }
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.ok(path.basename(base).startsWith('case-'));assert.equal((await lstat(base)).isSymbolicLink(),false);
  await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:50});
 });
 async function api(route,body,{origin,method}={}){
  const response=await fetch(url+route,{method:method||(body===undefined?'GET':'POST'),headers:{'content-type':'application/json',...(origin?{origin}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};
 }
 let ready=false;const deadline=Date.now()+10000;
 while(Date.now()<deadline){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/instance')).status===200){ready=true;break;}}catch{}await wait(50);}assert.ok(ready,logs);
 const originalsList=()=>readdir(originals);
 const registry=async()=>{const result=await api('/api/local-files');assert.equal(result.status,200,result.text);return result.data.items;};
 const native=async config=>writeFile(nativeFile,JSON.stringify({explorerPaths:[],pickerPaths:[],...config}));
 const nativeCalls=async()=>{const text=await readFile(path.join(home,'drop-native-calls.jsonl'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});return text.trim()?text.trim().split('\n').map(JSON.parse):[];};
 const projectEntries=()=>readdir(path.join(home,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
 async function editOriginal(item){
  const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const id=created.data.session.id;
  plan=({results,body})=>{
   const names=(body.tools||[]).map(value=>value.function.name);assert.ok(names.includes('local_file_open'));assert.ok(names.includes('local_file_write'));assert.ok(!names.includes('site_write'),'A dropped original must not be sent to a copied project.');
   if(!results.length)return [tool('local_file_open',{id:item.id})];
   if(results.length===1){assert.equal(results[0].value.content,'Original title\nKeep this line.\n');return [tool('local_file_write',{id:item.id,content:'Updated title\nKeep this line.\n',expectedSha256:results[0].value.sha256})];}
   return [];
  };
  const response=await api('/api/sessions/'+id+'/messages',{content:'Change the title text in the selected original file.',model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:[item.id],systemInstructions:'Use a single agent for this request.'});
  assert.equal(response.status,200,response.text);
  const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,response.text);assert.equal(done.complete,true,response.text);
  const saved=(await api('/api/sessions/'+id)).data.session;return {session:saved,message:saved.messages.at(-1)};
 }
 return {home,originals,api,registry,native,nativeCalls,originalsList,projectEntries,editOriginal,get modelCalls(){return modelCalls;}};
}

test('a dropped Explorer candidate is confirmed, deduplicated and edited in place through the real chat tools',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'drop original.txt');await writeFile(full,'Original title\nKeep this line.\n');const file=await descriptor(full);
 await f.native({explorerPaths:[full]});
 const resolved=await f.api('/api/local-files/drop/resolve',{files:[file]});assert.equal(resolved.status,200,resolved.text);assert.equal(resolved.data.status,'needs_confirmation');assert.deepEqual(resolved.data.items,[]);assert.deepEqual(resolved.data.candidates,[{path:full,name:file.name}]);assert.deepEqual(await f.registry(),[],'A candidate match does not identify the actual dragged original.');
 const confirmed=await f.api('/api/local-files/drop/confirm',{files:[file],paths:resolved.data.candidates.map(item=>item.path)});assert.equal(confirmed.status,200,confirmed.text);assert.equal(confirmed.data.status,'resolved');assert.equal(confirmed.data.items.length,1);
 const item=confirmed.data.items[0];assert.equal(item.path,full);assert.equal(item.kind,'file');assert.equal('content' in item,false);assert.equal(f.modelCalls.length,0,'Dropping and confirming a file must not start inference.');
 const repeated=await f.api('/api/local-files/drop/resolve',{files:[file]});assert.equal(repeated.status,200,repeated.text);assert.equal(repeated.data.status,'needs_confirmation');assert.deepEqual(repeated.data.items,[]);assert.deepEqual(await f.registry(),[item]);
 const confirmedAgain=await f.api('/api/local-files/drop/confirm',{files:[file],paths:[full]});assert.equal(confirmedAgain.status,200,confirmedAgain.text);assert.equal(confirmedAgain.data.status,'resolved');assert.deepEqual(confirmedAgain.data.items,[item]);assert.deepEqual(await f.registry(),[item]);
 const result=await f.editOriginal(item);assert.equal(await readFile(full,'utf8'),'Updated title\nKeep this line.\n');assert.deepEqual(await f.originalsList(),['drop original.txt']);assert.deepEqual(await f.projectEntries(),[]);
 const write=result.message.actions.find(action=>action.tool==='local_file_write');assert.equal(write.success,true);assert.equal(write.original,true);assert.equal(write.savedTo,full);assert.equal(write.selectionId,item.id);assert.deepEqual(result.session.localFiles,[item]);
 const dataFiles=await readdir(path.join(f.home,'data'));assert.ok(!dataFiles.some(name=>/upload|attachment/i.test(name)),'Selection may not create an upload store.');
});

test('an unseen identical copy cannot authorize the only visible Explorer candidate without explicit path confirmation',async t=>{
 const f=await fixture(t),visible=path.join(f.originals,'visible'),unseen=path.join(f.originals,'unseen');await mkdir(visible);await mkdir(unseen);const candidate=path.join(visible,'same.txt'),actualDropped=path.join(unseen,'same.txt');
 await writeFile(candidate,'Byte-identical copies');await writeFile(actualDropped,'Byte-identical copies');const when=new Date('2026-12-01T12:00:00.000Z');await utimes(candidate,when,when);await utimes(actualDropped,when,when);
 const files=[await descriptor(actualDropped)];await f.native({explorerPaths:[candidate],pickerPaths:[actualDropped]});
 const pending=await f.api('/api/local-files/drop/resolve',{files});assert.equal(pending.status,200,pending.text);assert.equal(pending.data.status,'needs_confirmation');assert.deepEqual(pending.data.items,[]);assert.deepEqual(pending.data.candidates,[{path:candidate,name:'same.txt'}]);assert.deepEqual(await f.registry(),[]);assert.equal(f.modelCalls.length,0);
 const chosen=await f.api('/api/local-files/drop/pick',{files});assert.equal(chosen.status,200,chosen.text);assert.equal(chosen.data.status,'resolved');assert.equal(chosen.data.items[0].path,actualDropped);assert.equal((await f.registry()).some(item=>item.path===candidate),false);assert.equal(await readFile(candidate,'utf8'),'Byte-identical copies');assert.equal(await readFile(actualDropped,'utf8'),'Byte-identical copies');
});

test('confirm rechecks the full batch after preview and cannot attach a file that changed before the click',async t=>{
 const f=await fixture(t),one=path.join(f.originals,'one.txt'),two=path.join(f.originals,'two.txt');await writeFile(one,'First original.');await writeFile(two,'Original content.');const files=[await descriptor(one),await descriptor(two)];
 await f.native({explorerPaths:[one,two]});const pending=await f.api('/api/local-files/drop/resolve',{files});assert.equal(pending.status,200,pending.text);assert.equal(pending.data.status,'needs_confirmation');assert.deepEqual(await f.registry(),[]);
 await writeFile(two,'Modified content.');const recordedTime=new Date(files[1].lastModified);await utimes(two,recordedTime,recordedTime);assert.equal((await stat(two)).size,files[1].size,'Changed bytes keep the displayed size and modification time.');
 const mismatch=await f.api('/api/local-files/drop/confirm',{files,paths:[one,two]});assert.equal(mismatch.status,409,mismatch.text);assert.deepEqual(await f.registry(),[],'One changed original must not partially attach the rest.');assert.equal(await readFile(one,'utf8'),'First original.');assert.equal(await readFile(two,'utf8'),'Modified content.');assert.equal((await f.nativeCalls()).some(call=>call.kind==='picker'),false);assert.equal(f.modelCalls.length,0);
});

test('mixed resolved and unknown drops register nothing until every original is explicitly verified',async t=>{
 const f=await fixture(t),one=path.join(f.originals,'one.txt'),two=path.join(f.originals,'two.txt'),wrong=path.join(f.originals,'wrong.txt');
 await writeFile(one,'First original');await writeFile(two,'Second original');await writeFile(wrong,'Unrelated source');const files=[await descriptor(one),await descriptor(two)];
 await f.native({explorerPaths:[one],pickerPaths:[one,wrong]});
 const unresolved=await f.api('/api/local-files/drop/resolve',{files});assert.equal(unresolved.status,200,unresolved.text);assert.equal(unresolved.data.status,'needs_location');assert.deepEqual(unresolved.data.items,[]);assert.ok(unresolved.data.unresolved.some(item=>item.name==='two.txt'));assert.deepEqual(await f.registry(),[]);
 const mismatch=await f.api('/api/local-files/drop/pick',{files});assert.equal(mismatch.status,409,mismatch.text);assert.ok(mismatch.data.error);assert.deepEqual(await f.registry(),[]);assert.equal(await readFile(one,'utf8'),'First original');assert.equal(await readFile(wrong,'utf8'),'Unrelated source');
 await f.native({pickerPaths:[two,one]});const picked=await f.api('/api/local-files/drop/pick',{files});assert.equal(picked.status,200,picked.text);assert.equal(picked.data.status,'resolved');assert.deepEqual(picked.data.items.map(item=>item.path).sort(),[one,two].sort());assert.equal((await f.registry()).length,2);assert.equal(f.modelCalls.length,0);assert.deepEqual(await f.projectEntries(),[]);
});

test('identical copies remain ambiguous until the user chooses the original path',async t=>{
 const f=await fixture(t),left=path.join(f.originals,'left'),right=path.join(f.originals,'right');await mkdir(left);await mkdir(right);const a=path.join(left,'same.txt'),b=path.join(right,'same.txt');
 await writeFile(a,'Identical fixture bytes');await writeFile(b,'Identical fixture bytes');const when=new Date('2026-12-01T12:00:00.000Z');await utimes(a,when,when);await utimes(b,when,when);const files=[await descriptor(a)];
 await f.native({explorerPaths:[a,b],pickerPaths:[b]});const result=await f.api('/api/local-files/drop/resolve',{files});assert.equal(result.status,200,result.text);assert.equal(result.data.status,'needs_location');assert.deepEqual(await f.registry(),[]);
 const picked=await f.api('/api/local-files/drop/pick',{files});assert.equal(picked.status,200,picked.text);assert.equal(picked.data.status,'resolved');assert.equal(picked.data.items[0].path,b);assert.deepEqual(await f.registry(),picked.data.items);assert.equal(await readFile(a,'utf8'),'Identical fixture bytes');assert.equal(await readFile(b,'utf8'),'Identical fixture bytes');assert.equal(f.modelCalls.length,0);
});

test('unhashed drops require the native picker and cancellation does not register or copy a file',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'large-style.bin');await writeFile(full,Buffer.from([0,1,2,3,255]));const files=[await descriptor(full,{hash:false})];
 await f.native({explorerPaths:[full],pickerPaths:[]});const pending=await f.api('/api/local-files/drop/resolve',{files});assert.equal(pending.status,200,pending.text);assert.equal(pending.data.status,'needs_location');assert.deepEqual(await f.registry(),[]);
 const cancelled=await f.api('/api/local-files/drop/pick',{files});assert.equal(cancelled.status,200,cancelled.text);assert.equal(cancelled.data.status,'cancelled');assert.deepEqual(cancelled.data.items,[]);assert.deepEqual(await f.registry(),[]);
 await f.native({pickerPaths:[full]});const picked=await f.api('/api/local-files/drop/pick',{files});assert.equal(picked.status,200,picked.text);assert.equal(picked.data.status,'resolved');assert.equal(picked.data.items[0].path,full);assert.deepEqual(await readFile(full),Buffer.from([0,1,2,3,255]));assert.deepEqual(await f.originalsList(),['large-style.bin']);assert.equal(f.modelCalls.length,0);
});

test('two indistinguishable dropped descriptors are not silently collapsed into one selected file',async t=>{
 const f=await fixture(t),left=path.join(f.originals,'left'),right=path.join(f.originals,'right');await mkdir(left);await mkdir(right);const a=path.join(left,'same.txt'),b=path.join(right,'same.txt');
 await writeFile(a,'Identical originals');await writeFile(b,'Identical originals');const when=new Date('2026-12-01T12:00:00.000Z');await utimes(a,when,when);await utimes(b,when,when);const file=await descriptor(a),files=[file,file];
 await f.native({explorerPaths:[a],pickerPaths:[a]});const pending=await f.api('/api/local-files/drop/resolve',{files});assert.equal(pending.status,200,pending.text);assert.equal(pending.data.status,'needs_location');assert.deepEqual(await f.registry(),[]);
 const incomplete=await f.api('/api/local-files/drop/pick',{files});assert.equal(incomplete.status,409,incomplete.text);assert.deepEqual(await f.registry(),[]);
 await f.native({pickerPaths:[a,b]});const chosen=await f.api('/api/local-files/drop/pick',{files});assert.equal(chosen.status,200,chosen.text);assert.equal(chosen.data.status,'resolved');assert.deepEqual(chosen.data.items.map(item=>item.path).sort(),[a,b].sort());assert.equal((await f.registry()).length,2);assert.equal(f.modelCalls.length,0);
});

test('a changed digest or unavailable native lookup cannot authorize a guessed file',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'changed.txt');await writeFile(full,'Stable fixture contents');const file=await descriptor(full),bad={...file,sha256:'0'.repeat(64)};
 await f.native({explorerPaths:[full],pickerPaths:[full]});
 const pending=await f.api('/api/local-files/drop/resolve',{files:[bad]});assert.equal(pending.status,200,pending.text);assert.equal(pending.data.status,'needs_location');assert.deepEqual(await f.registry(),[]);
 const mismatch=await f.api('/api/local-files/drop/pick',{files:[bad]});assert.equal(mismatch.status,409,mismatch.text);assert.deepEqual(await f.registry(),[]);
 await f.native({explorerError:'Fixture native desktop is unavailable'});const unavailable=await f.api('/api/local-files/drop/resolve',{files:[file]});assert.equal(unavailable.status,200,unavailable.text);assert.equal(unavailable.data.status,'needs_location');assert.ok(unavailable.data.message);assert.deepEqual(await f.registry(),[]);assert.equal(await readFile(full,'utf8'),'Stable fixture contents');assert.equal(f.modelCalls.length,0);
});

test('drop endpoints reject foreign origins and invalid descriptors before native input or registration',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'private fixture.txt');await writeFile(full,'Fixture stays local');const file=await descriptor(full);
 await f.native({explorerPaths:[full],pickerPaths:[full]});
 for(const route of ['/api/local-files/drop/resolve','/api/local-files/drop/pick','/api/local-files/drop/confirm']){
  const extra=route.endsWith('/confirm')?{paths:[full]}:{};
  const denied=await f.api(route,{files:[file],...extra},{origin:'https://untrusted.example'});assert.equal(denied.status,403,denied.text);
  for(const body of [{files:[{...file,name:'../private fixture.txt'}]},{files:[{...file,size:-1}]},{files:[{...file,sha256:'not-a-digest'}]},{files:[{...file,content:'Unaccepted content payload'}]},{files:'wrong-shape'}]){const invalid=await f.api(route,{...body,...extra});assert.equal(invalid.status,400,invalid.text);}
 }
 assert.deepEqual(await f.nativeCalls(),[]);assert.deepEqual(await f.registry(),[]);assert.equal(await readFile(full,'utf8'),'Fixture stays local');assert.equal(f.modelCalls.length,0);assert.deepEqual(await f.projectEntries(),[]);
});
