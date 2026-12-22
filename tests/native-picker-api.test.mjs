import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,lstat,stat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent=path.join(os.tmpdir(),'vanta-native-picker-api-tests');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function eventually(check,message,timeout=5000){
 const deadline=Date.now()+timeout;let last;
 do{last=await check();if(last)return last;await wait(25);}while(Date.now()<deadline);
 assert.fail(message);
}
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function descriptor(full){const info=await stat(full);return {name:path.basename(full),size:info.size,lastModified:Math.trunc(info.mtimeMs),sha256:createHash('sha256').update(await readFile(full)).digest('hex')};}

// The process adapter alone is replaced inside a private server copy. The real
// native picker state machine, HTTP routes, cancellation and registry still run.
const nativeFixture=String.raw`
import {EventEmitter} from 'node:events';
import {readFileSync,appendFileSync} from 'node:fs';
import {createNativePicker} from './native-picker.real.mjs';
export * from './native-picker.real.mjs';
const config=new URL('../native-picker-fixture.json',import.meta.url);
const calls=new URL('../native-picker-calls.jsonl',import.meta.url);
const release=new URL('../native-picker-release.json',import.meta.url);
const initial=JSON.parse(readFileSync(config,'utf8'));
let sequence=0;
function spawnImpl(command,args,options){
 const selected=JSON.parse(readFileSync(config,'utf8')),number=++sequence;
 const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.pid=2000000000+number;
 child.exitCode=null;child.signalCode=null;let closed=false,poll,timer;
 const record=event=>appendFileSync(calls,JSON.stringify({event,sequence:number})+'\n');
 const output=value=>child.stdout.emit('data',Buffer.from(JSON.stringify(value)+'\n'));
 function close(code=0,signal=null){if(closed)return;closed=true;clearTimeout(timer);clearInterval(poll);child.exitCode=code;child.signalCode=signal;record('close');child.emit('close',code,signal);}
 function result(){if(closed)return;output({event:'result',paths:selected.paths||[]});close();}
 child.kill=()=>{record('kill');clearTimeout(timer);clearInterval(poll);timer=setTimeout(()=>{if(selected.lateResult)output({event:'result',paths:selected.paths||[]});close(0);},selected.killDelayMs||20);return true;};
 record('spawn');
 queueMicrotask(()=>{
  if(selected.mode==='no-ready')return;
  output({event:'ready'});
  if(selected.mode==='malformed'){output({event:'result',paths:['not-an-absolute-path']});return;}
  if(selected.mode==='exit-error'){child.stderr.emit('data',Buffer.from('Fixture dialog failure'));close(1);return;}
  if(selected.mode==='hold'){
   poll=setInterval(()=>{try{if(JSON.parse(readFileSync(release,'utf8')).sequence===number)result();}catch{}},15);
   return;
  }
  timer=setTimeout(result,selected.delayMs||20);
 });
 return child;
}
const picker=createNativePicker({spawnImpl,platform:'win32',timeoutMs:initial.timeoutMs||10000,startupTimeoutMs:initial.startupTimeoutMs||3000,stopTimeoutMs:1000});
export const pickNativeOriginals=options=>picker.pick(options);
export const cancelNativePicker=id=>picker.cancel(id);
export const nativePickerStatus=()=>picker.status();
`;

async function fixture(t,deadlines={}){
 await readFile(path.join(source,'tools/native-picker.mjs'));
 // Fail closed if an adapter regresses to launching its own native dialog.
 // This suite must never open Windows UI while running unattended.
 for(const adapter of ['local-files.mjs','local-file-drop.mjs'])assert.match(await readFile(path.join(source,'tools',adapter),'utf8'),/from\s+['"]\.\/native-picker\.mjs['"]/,'The picker adapter must use the mockable shared native controller.');
 await mkdir(temporaryParent,{recursive:true});
 const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'originals');
 await mkdir(home);await mkdir(originals);
 for(const filename of ['server.mjs','package.json','public','tools'])await cp(path.join(source,filename),path.join(home,filename),{recursive:true});
 await cp(path.join(home,'tools/native-picker.mjs'),path.join(home,'tools/native-picker.real.mjs'));
 await writeFile(path.join(home,'tools/native-picker.mjs'),nativeFixture);
 const config=path.join(home,'native-picker-fixture.json');
 await writeFile(config,JSON.stringify({mode:'complete',paths:[],...deadlines}));
 let modelCalls=0;
 const model=http.createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end('{"models":[{"name":"qwen3:14b","capabilities":["completion","tools"]}]}');
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/chat')modelCalls++;
  res.statusCode=404;res.end('{}');
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+await freePort(),env={...process.env};
 for(const key of Object.keys(env))if(key.startsWith('VANTA_')||key.startsWith('NODE_TEST_'))delete env[key];
 Object.assign(env,{VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(url).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''});
 const child=spawn(process.execPath,[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   try{const active=await api('/api/local-files/picker/status');if(active.data.active)await api('/api/local-files/picker/cancel',{pickerId:active.data.requestId});}catch{}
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
  assert.equal(modelCalls,0,'Picking originals must not invoke model inference.');
 });
 async function api(route,body,{origin,signal}={}){
  const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(origin?{origin}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:signal||AbortSignal.timeout(15000)});
  const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};
 }
 await eventually(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await api('/api/instance')).status===200;}catch{return false;}},'Isolated Vanta server did not start: '+logs,10000);
 const registry=async()=>{const value=await api('/api/local-files');assert.equal(value.status,200,value.text);return value.data.items;};
 const native=options=>writeFile(config,JSON.stringify({mode:'complete',paths:[],...deadlines,...options}));
 const calls=async()=>{const text=await readFile(path.join(home,'native-picker-calls.jsonl'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});return text.trim()?text.trim().split('\n').map(JSON.parse):[];};
 const active=async id=>{const value=await eventually(async()=>{const result=await api('/api/local-files/picker/status');return result.status===200&&result.data.active&&result.data.requestId===id&&result.data.stage==='choosing'&&result.data;},'Picker did not become active for its request ID.');const instance=await api('/api/instance');assert.equal(instance.data.busy.pickers,1,'A live picker must prevent an idle shutdown or update.');return value;};
 const idle=async()=>eventually(async()=>{const status=await api('/api/local-files/picker/status'),instance=await api('/api/instance');return status.data.active===false&&instance.data.busy.requests===0&&instance.data.busy.pickers===0;},'Picker and API busy counters did not return to idle.');
 const begin=(route,body,options)=>api(route,body,options).then(value=>({value}),error=>({error}));
 const release=sequence=>writeFile(path.join(home,'native-picker-release.json'),JSON.stringify({sequence}));
 return {home,originals,api,registry,native,calls,active,idle,begin,release};
}

test('native folder and dropped-file picks return exact originals, deduplicate, and do not copy or run models',async t=>{
 const f=await fixture(t),folder=path.join(f.originals,'Chosen folder'),full=path.join(f.originals,'original.txt');await mkdir(folder);await writeFile(full,'Keep the original bytes.');
 await f.native({paths:[folder]});
 const picked=await f.api('/api/local-files/pick',{kind:'folder',pickerId:randomUUID()});assert.equal(picked.status,200,picked.text);assert.equal(picked.data.cancelled,false);assert.equal(picked.data.items[0].path,folder);assert.equal(picked.data.items[0].kind,'folder');
 const again=await f.api('/api/local-files/pick',{kind:'folder'});assert.equal(again.status,200,again.text);assert.deepEqual(again.data.items,picked.data.items,'Legacy clients without an ID still choose and deduplicate originals.');
 await f.native({paths:[full]});
 const dropped=await f.api('/api/local-files/drop/pick',{files:[await descriptor(full)],pickerId:randomUUID()});assert.equal(dropped.status,200,dropped.text);assert.equal(dropped.data.status,'resolved');assert.equal(dropped.data.items[0].path,full);
 assert.equal((await f.registry()).length,2);assert.equal(await readFile(full,'utf8'),'Keep the original bytes.');assert.deepEqual((await readdir(f.originals)).sort(),['Chosen folder','original.txt'].sort());
 assert.deepEqual(await readdir(path.join(f.home,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;}),[]);assert.ok(!(await readdir(path.join(f.home,'data'))).some(name=>/upload|attachment/i.test(name)));
 await f.native({paths:[]});const cancelled=await f.api('/api/local-files/pick',{kind:'files',pickerId:randomUUID()});assert.equal(cancelled.status,200,cancelled.text);assert.equal(cancelled.data.cancelled,true);assert.deepEqual(cancelled.data.items,[]);assert.equal((await f.registry()).length,2);
 await f.idle();
});

test('explicit cancellation closes the matching helper and cannot register its late successful result',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'late.txt');await writeFile(full,'Do not attach after cancellation.');await f.native({mode:'hold',paths:[full],lateResult:true,killDelayMs:75});
 const pickerId=randomUUID(),pending=f.begin('/api/local-files/pick',{kind:'files',pickerId});await f.active(pickerId);
 const cancelled=await f.api('/api/local-files/picker/cancel',{pickerId});assert.equal(cancelled.status,200,cancelled.text);assert.equal(cancelled.data.closed,true);assert.equal(cancelled.data.cancelled,true);assert.equal(cancelled.data.requestId,pickerId);
 assert.ok((await f.calls()).some(call=>call.event==='close'),'Cancellation must wait for native closure.');
 const result=await pending;assert.ifError(result.error);assert.equal(result.value.status,499,result.value.text);assert.equal(result.value.data.code,'LOCAL_PICKER_CANCELLED');
 await f.idle();assert.deepEqual(await f.registry(),[]);assert.equal(await readFile(full,'utf8'),'Do not attach after cancellation.');
});

test('disconnecting either picker HTTP request closes its helper and prevents late registry writes',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'disconnected.txt');await writeFile(full,'The disconnected selection stays unattached.');const files=[await descriptor(full)];
 for(const route of ['/api/local-files/pick','/api/local-files/drop/pick']){
  await f.native({mode:'hold',paths:[full],lateResult:true,killDelayMs:35});const pickerId=randomUUID(),controller=new AbortController();
  const pending=f.begin(route,{kind:'files',files,pickerId},{signal:controller.signal});await f.active(pickerId);controller.abort();const result=await pending;assert.ok(result.error,'The caller observes its aborted request.');
  await f.idle();assert.deepEqual(await f.registry(),[]);
 }
 assert.equal((await f.calls()).filter(call=>call.event==='spawn').length,2);assert.equal((await f.calls()).filter(call=>call.event==='kill').length,2);assert.equal((await f.calls()).filter(call=>call.event==='close').length,2);
});

test('ordinary and drop pickers share one flight, and stale cancellation cannot close a newer picker',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'selected.txt');await writeFile(full,'One original.');const files=[await descriptor(full)],firstId=randomUUID(),blockedId=randomUUID(),nextId=randomUUID();
 await f.native({mode:'hold',paths:[full]});const first=f.begin('/api/local-files/pick',{kind:'files',pickerId:firstId});await f.active(firstId);
 const busy=await f.api('/api/local-files/drop/pick',{files,pickerId:blockedId});assert.equal(busy.status,409,busy.text);assert.equal(busy.data.code,'LOCAL_PICKER_BUSY');assert.equal((await f.calls()).filter(call=>call.event==='spawn').length,1);
 const unknown=await f.api('/api/local-files/picker/cancel',{pickerId:blockedId});assert.equal(unknown.status,200,unknown.text);assert.equal(unknown.data.closed,true);assert.equal(unknown.data.cancelled,false);await f.active(firstId);assert.equal((await f.calls()).filter(call=>call.event==='kill').length,0);
 await f.api('/api/local-files/picker/cancel',{pickerId:firstId});assert.equal((await first).value.status,499);await f.idle();
 const preCancelled=await f.api('/api/local-files/drop/pick',{files,pickerId:blockedId});assert.equal(preCancelled.status,499,preCancelled.text);assert.equal(preCancelled.data.code,'LOCAL_PICKER_CANCELLED');assert.equal((await f.calls()).filter(call=>call.event==='spawn').length,1,'A cancelled delayed request may not open a late picker.');
 const next=f.begin('/api/local-files/drop/pick',{files,pickerId:nextId});await f.active(nextId);
 const killsBeforeStale=(await f.calls()).filter(call=>call.event==='kill').length;
 const stale=await f.api('/api/local-files/picker/cancel',{pickerId:firstId});assert.equal(stale.status,200,stale.text);assert.equal(stale.data.cancelled,false);await f.active(nextId);assert.equal((await f.calls()).filter(call=>call.event==='kill').length,killsBeforeStale,'A stale cancellation must not kill the newer helper.');
 await f.release(2);const result=await next;assert.ifError(result.error);assert.equal(result.value.status,200,result.value.text);assert.equal(result.value.data.items[0].path,full);await f.idle();
});

test('startup, selection timeout and malformed native output surface real failures and allow the next picker',async t=>{
 const f=await fixture(t,{startupTimeoutMs:150,timeoutMs:500}),full=path.join(f.originals,'recover.txt');await writeFile(full,'Recovered selection.');
 for(const [mode,status,code] of [['no-ready',503,'LOCAL_PICKER_STARTUP'],['hold',408,'LOCAL_PICKER_TIMEOUT'],['malformed',502,'LOCAL_PICKER_PROTOCOL'],['exit-error',502,'LOCAL_PICKER_FAILED']]){
  await f.native({mode,paths:[full],lateResult:true});const result=await f.api('/api/local-files/pick',{kind:'files',pickerId:randomUUID()});assert.equal(result.status,status,result.text);assert.equal(result.data.code,code);assert.ok(result.data.error);assert.equal(result.data.cancelled,undefined,'A native failure must not be masked as user cancellation.');await f.idle();assert.deepEqual(await f.registry(),[]);
 }
 await f.native({paths:[full]});const result=await f.api('/api/local-files/pick',{kind:'files',pickerId:randomUUID()});assert.equal(result.status,200,result.text);assert.equal(result.data.items[0].path,full);await f.idle();
});

test('invalid inputs and foreign origins are rejected before launching a native picker',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'private.txt');await writeFile(full,'Private original.');const files=[await descriptor(full)];await f.native({paths:[full]});
 for(const route of ['/api/local-files/pick','/api/local-files/drop/pick','/api/local-files/picker/cancel']){
  const body={kind:'files',files,pickerId:randomUUID()};const denied=await f.api(route,body,{origin:'https://untrusted.example'});assert.equal(denied.status,403,denied.text);
  for(const pickerId of ['',null,'not-a-uuid',42]){const invalid=await f.api(route,{...body,pickerId});assert.equal(invalid.status,400,invalid.text);}
 }
 const invalidKind=await f.api('/api/local-files/pick',{kind:'anything',pickerId:randomUUID()});assert.equal(invalidKind.status,400,invalidKind.text);
 const invalidDrop=await f.api('/api/local-files/drop/pick',{files:[{...files[0],name:'../private.txt'}],pickerId:randomUUID()});assert.equal(invalidDrop.status,400,invalidDrop.text);
 const noId=await f.api('/api/local-files/picker/cancel',{});assert.equal(noId.status,400,noId.text);
 const absent=await f.api('/api/local-files/picker/cancel',{pickerId:randomUUID()});assert.equal(absent.status,200,absent.text);assert.equal(absent.data.cancelled,false);
 assert.deepEqual(await f.calls(),[]);assert.deepEqual(await f.registry(),[]);assert.equal(await readFile(full,'utf8'),'Private original.');await f.idle();
});
