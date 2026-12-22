import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,stat,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createNativePicker,nativePickerScript} from '../tools/native-picker.mjs';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalFileDrop} from '../tools/local-file-drop.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness(options={}){
 const children=[];
 const manager=createNativePicker({platform:'win32',timeoutMs:5000,startupTimeoutMs:1000,stopTimeoutMs:100,...options,spawnImpl:()=>{
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kills=0;
  child.send=value=>child.stdout.write(JSON.stringify(value)+'\n');child.close=(code=0)=>child.emit('close',code);
  child.kill=()=>{child.kills++;return true;};children.push(child);return child;
 }});
 return {manager,children};
}
const checked=p=>{p.catch(()=>{});return p;};

test('picker reports opening/choosing but accepts paths only after a clean child exit',async()=>{
 const {manager,children}=harness(),requestId=randomUUID(),result=checked(manager.pick({kind:'folder',requestId}));
 assert.equal(manager.status().stage,'opening');const child=children[0];child.send({event:'ready'});assert.equal(manager.status().stage,'choosing');
 let finished=false;result.then(()=>finished=true);const selected=path.resolve('originals');child.send({event:'result',paths:[selected]});await tick();assert.equal(finished,false);
 child.close();assert.deepEqual(await result,[selected]);assert.deepEqual(manager.status(),{active:false});
});

test('singleton rejects overlapping requests, cancellation waits for exit and ignores late success',async()=>{
 const {manager,children}=harness(),id=randomUUID(),result=checked(manager.pick({requestId:id}));
 await assert.rejects(manager.pick({requestId:randomUUID()}),{code:'LOCAL_PICKER_BUSY'});assert.equal(children.length,1);
 const child=children[0],cancel=manager.cancel(id);await assert.rejects(result,{code:'LOCAL_PICKER_CANCELLED'});
 let closed=false;cancel.then(()=>closed=true);await tick();assert.equal(closed,false);assert.equal(manager.status().active,true);
 child.send({event:'result',paths:[path.resolve('late.txt')]});child.close();assert.deepEqual(await cancel,{requestId:id,closed:true,cancelled:true});assert.equal(manager.status().active,false);
});

test('cancel-before-open tombstone prevents a delayed POST without cancelling another active ID',async()=>{
 const {manager,children}=harness(),a=randomUUID(),b=randomUUID(),result=checked(manager.pick({requestId:b}));
 assert.deepEqual(await manager.cancel(a),{requestId:a,closed:true,cancelled:false});assert.equal(children[0].kills,0);
 await assert.rejects(manager.pick({requestId:a}),{code:'LOCAL_PICKER_CANCELLED'});assert.equal(children.length,1);
 children[0].send({event:'result',paths:[]});children[0].close();assert.deepEqual(await result,[]);
 await assert.rejects(manager.pick({requestId:a}),{code:'LOCAL_PICKER_CANCELLED'});assert.equal(children.length,1);
});

test('retry cancellation retries termination after a failed kill and retains the lock until exit',async()=>{
 const {manager,children}=harness({stopTimeoutMs:20}),id=randomUUID(),result=checked(manager.pick({requestId:id})),child=children[0];
 child.kill=()=>{child.kills++;if(child.kills===1)throw Error('transient process termination failure');queueMicrotask(()=>child.close());return true;};
 await assert.rejects(manager.cancel(id),{code:'LOCAL_PICKER_STOP_FAILED'});await assert.rejects(result,{code:'LOCAL_PICKER_CANCELLED'});assert.equal(manager.status().active,true);
 await assert.rejects(manager.pick({requestId:randomUUID()}),{code:'LOCAL_PICKER_BUSY'});
 assert.equal((await manager.cancel(id)).closed,true);assert.equal(child.kills,2);assert.equal(manager.status().active,false);
});

test('abort signal kills the matching child and never accepts its late selection',async()=>{
 const {manager,children}=harness(),controller=new AbortController(),result=checked(manager.pick({signal:controller.signal}));
 controller.abort();await assert.rejects(result,{code:'LOCAL_PICKER_CANCELLED'});assert.equal(children[0].kills,1);
 children[0].send({event:'result',paths:[path.resolve('late.txt')]});children[0].close();assert.equal(manager.status().active,false);
 await assert.rejects(manager.pick({signal:controller.signal}),{code:'LOCAL_PICKER_CANCELLED'});assert.equal(children.length,1);
});

test('startup deadline differs from user selection deadline and neither leaves a reusable live picker',async()=>{
 const first=harness({startupTimeoutMs:15,timeoutMs:100}),opening=checked(first.manager.pick());
 await assert.rejects(opening,{code:'LOCAL_PICKER_STARTUP'});assert.equal(first.children[0].kills,1);assert.equal(first.manager.status().stage,'cancelling');first.children[0].close();
 const second=harness({startupTimeoutMs:15,timeoutMs:40}),choosing=checked(second.manager.pick());second.children[0].send({event:'ready'});
 await assert.rejects(choosing,{code:'LOCAL_PICKER_TIMEOUT'});assert.equal(second.children[0].kills,1);second.children[0].close();
});

test('native cancellation, bad protocol and nonzero exit remain distinct outcomes',async()=>{
 const {manager,children}=harness();let result=checked(manager.pick());children[0].send({event:'result',paths:[]});children[0].close();assert.deepEqual(await result,[]);
 result=checked(manager.pick());children[1].stdout.write('not json\n');await assert.rejects(result,{code:'LOCAL_PICKER_PROTOCOL'});children[1].close();
 result=checked(manager.pick());children[2].stderr.write('Native failure');children[2].close(1);await assert.rejects(result,error=>error.code==='LOCAL_PICKER_FAILED'&&error.message.includes('Native failure'));
 result=checked(manager.pick());children[3].close();await assert.rejects(result,{code:'LOCAL_PICKER_PROTOCOL'});
});

test('native script uses a recoverable visible owner and filesystem Common Item Dialog',()=>{
 const script=nativePickerScript({kind:'folder'});assert.match(script,/\$owner\.ShowInTaskbar=\$true/);assert.doesNotMatch(script,/Opacity=0|FolderBrowserDialog/);
 assert.match(script,/dialog\.Show\(owner\)/);assert.match(script,/AssertInteractiveDesktop/);assert.match(script,/VisibleDialog\(\$owner.Handle\)/);assert.match(script,/GetDisplayName\(0x80058000/);
 const name="literal $(Write-Output bad).txt",files=nativePickerScript({names:[name]});assert.equal(files.includes(name),false);assert.match(files,/FromBase64String/);
});

async function fixture(t){
 const base=await mkdtemp(path.join(os.tmpdir(),'vanta-picker-test-'));t.after(async()=>{const full=path.resolve(base);assert.equal(path.dirname(full),path.resolve(os.tmpdir()));assert.match(path.basename(full),/^vanta-picker-test-/);await rm(full,{recursive:true,force:true});});
 const home=path.join(base,'home'),original=path.join(base,'original.txt');await mkdir(home);await writeFile(original,'original data');return {base,home,original};
}

test('registry rejects a late picker result after cancellation without persisting or copying originals',async t=>{
 const {home,original}=await fixture(t),controller=new AbortController();let release;
 const registry=createLocalFiles({home,pickImpl:()=>new Promise(resolve=>release=resolve)}),result=checked(registry.pick('files',{signal:controller.signal,requestId:randomUUID()}));
 controller.abort();release([original]);await assert.rejects(result,{code:'LOCAL_PICKER_CANCELLED'});assert.deepEqual(await registry.list(),{items:[]});
 await assert.rejects(readFile(path.join(home,'data/local-files.json')),{code:'ENOENT'});assert.equal(await readFile(original,'utf8'),'original data');
});

test('drop adapter rejects late native paths and cancellation during verification before registry select',async t=>{
 const {home,original}=await fixture(t),info=await stat(original),files=[{name:path.basename(original),size:info.size,lastModified:Math.trunc(info.mtimeMs)}];
 const controller=new AbortController();let release;const registry=createLocalFiles({home});
 const drop=createLocalFileDrop({registry,pickImpl:()=>new Promise(resolve=>release=resolve)}),result=checked(drop.pick({files},{signal:controller.signal}));
 controller.abort();release([original]);await assert.rejects(result,{code:'LOCAL_PICKER_CANCELLED'});assert.deepEqual(await registry.list(),{items:[]});
 const second=new AbortController(),during=createLocalFileDrop({registry:{list:registry.list,select:(paths,options)=>{second.abort();return registry.select(paths,options);}},pickImpl:async()=>[original]});
 await assert.rejects(during.pick({files},{signal:second.signal}),{code:'LOCAL_PICKER_CANCELLED'});assert.deepEqual(await registry.list(),{items:[]});
});

test('an already aborted direct selection is transactional and leaves existing selections unchanged',async t=>{
 const {home,original,base}=await fixture(t),registry=createLocalFiles({home});await registry.select([original]);const before=await registry.list();
 const another=path.join(base,'another.txt');await writeFile(another,'another');const controller=new AbortController();controller.abort();
 await assert.rejects(registry.select([another],{signal:controller.signal}),{code:'LOCAL_PICKER_CANCELLED'});assert.deepEqual(await registry.list(),before);
 assert.deepEqual(await createLocalFiles({home}).list(),before);
});
