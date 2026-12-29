import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {atomicWriteFile,atomicWriteJson} from '../tools/atomic-file.mjs';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(tmpdir(),'vanta-atomic-'));
  t.after(async()=>{t.mock.restoreAll();assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-atomic-/);await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  return {root,file:path.join(root,'value.json')};
}

test('parent creation is opt-in; JSON bytes, encoding, binary bytes and modes are preserved',async t=>{
  const {root,file}=await fixture(t),nested=path.join(root,'nested','data.json'),value={text:'你好',values:[0,false,null]};
  await assert.rejects(atomicWriteJson(nested,value),{code:'ENOENT'});assert.deepEqual(await fs.readdir(root),[]);
  await atomicWriteJson(nested,value,{createParents:true,mode:0o600});assert.equal(await fs.readFile(nested,'utf8'),JSON.stringify(value,null,2)+'\n');
  if(process.platform!=='win32')assert.equal((await fs.stat(nested)).mode&0o777,0o600);
  await atomicWriteJson(nested,value,{space:0,newline:false});assert.equal(await fs.readFile(nested,'utf8'),JSON.stringify(value));
  await atomicWriteFile(file,'é',{encoding:'utf16le'});assert.deepEqual(await fs.readFile(file),Buffer.from('é','utf16le'));
  const bytes=Buffer.from([0,255,128,13,10]);await atomicWriteFile(file,bytes);assert.deepEqual(await fs.readFile(file),bytes);
  const circular={};circular.self=circular;await assert.rejects(atomicWriteJson(file,circular),/circular/i);assert.deepEqual(await fs.readFile(file),bytes);
});

test('concurrent writes own distinct PID/UUID temp files and publish only complete snapshots',async t=>{
  const {root,file}=await fixture(t),rename=fs.rename,temporary=[],observed=[];
  t.mock.method(fs,'rename',async(from,to)=>{temporary.push(from);observed.push(await fs.readFile(from,'utf8'));assert.equal(path.dirname(from),root);assert.equal(to,file);return rename(from,to);});
  const payloads=Array.from({length:24},(_,index)=>JSON.stringify({index,text:String(index).repeat(4096)}));
  await Promise.all(payloads.map(text=>atomicWriteFile(file,text)));
  assert.equal(new Set(temporary).size,24);assert.equal(temporary.length,24);
  for(const filename of temporary)assert.match(path.basename(filename),new RegExp('^\\.vanta-write-'+process.pid+'-[a-f0-9-]{36}\\.tmp$'));
  assert.deepEqual(new Set(observed),new Set(payloads));assert.ok(payloads.includes(await fs.readFile(file,'utf8')));assert.deepEqual(await fs.readdir(root),['value.json']);
});

test('long valid destination names do not lengthen the temporary basename',async t=>{
  const {root}=await fixture(t),file=path.join(root,'a'.repeat(220)+'.json');
  await fs.writeFile(file,'original');await atomicWriteFile(file,'replacement');
  assert.equal(await fs.readFile(file,'utf8'),'replacement');assert.deepEqual(await fs.readdir(root),[path.basename(file)]);
});

test('rename errors retain original destination and remove the owned temp file',async t=>{
  const {root,file}=await fixture(t);await fs.writeFile(file,'original');
  const failure=Object.assign(Error('disk operation failed'),{code:'EIO'});let attempts=0;
  t.mock.method(fs,'rename',async()=>{attempts++;throw failure;});
  await assert.rejects(atomicWriteFile(file,'replacement',{renameRetries:14}),error=>error===failure);
  assert.equal(attempts,1);assert.equal(await fs.readFile(file,'utf8'),'original');assert.deepEqual(await fs.readdir(root),['value.json']);
});

test('a failed destination commit releases its queue and does not block other paths',async t=>{
  const {root,file}=await fixture(t),other=path.join(root,'other.json'),rename=fs.rename;
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  t.mock.method(fs,'rename',async(from,to)=>{if(to===file&&(await fs.readFile(from,'utf8'))==='first'){entered();await gate;throw Object.assign(Error('first failed'),{code:'EIO'});}return rename(from,to);});
  const first=assert.rejects(atomicWriteFile(file,'first'),{code:'EIO'});await started;
  const second=atomicWriteFile(file,'second');
  await atomicWriteFile(other,'independent');assert.equal(await fs.readFile(other,'utf8'),'independent');
  release();await Promise.all([first,second]);assert.equal(await fs.readFile(file,'utf8'),'second');assert.deepEqual((await fs.readdir(root)).sort(),['other.json','value.json']);
});

test('partial-write failure closes before cleanup and preserves the actual error',async t=>{
  const {root,file}=await fixture(t);await fs.writeFile(file,'original');
  const open=fs.open,unlink=fs.unlink,failure=Object.assign(Error('storage full'),{code:'ENOSPC'});let closed=false,renamed=false;
  t.mock.method(fs,'open',async(...args)=>{const handle=await open(...args);return {async writeFile(){await handle.writeFile('partial');throw failure;},async close(){await handle.close();closed=true;}};});
  t.mock.method(fs,'unlink',async filename=>{assert.equal(closed,true);return unlink(filename);});
  t.mock.method(fs,'rename',async()=>{renamed=true;});
  await assert.rejects(atomicWriteFile(file,'replacement'),error=>error===failure);assert.equal(renamed,false);
  assert.equal(await fs.readFile(file,'utf8'),'original');assert.deepEqual(await fs.readdir(root),['value.json']);
});

test('Windows sharing locks use only the requested rename retries, without rewriting temp bytes',async t=>{
  const {root,file}=await fixture(t),rename=fs.rename,open=fs.open,delays=[];let attempts=0,opens=0;
  t.mock.method(fs,'open',async(...args)=>{opens++;assert.equal(args[1],'wx');assert.equal(args[2],0o600);return open(...args);});
  t.mock.method(fs,'rename',async(...args)=>{if(attempts++<3)throw Object.assign(Error('sharing violation'),{code:['EPERM','EACCES','EBUSY'][attempts-1]});return rename(...args);});
  await atomicWriteFile(file,'saved',{mode:0o600,renameRetries:3,renameRetryDelay:attempt=>{delays.push(attempt);return 0;}});
  assert.equal(opens,1);assert.equal(attempts,4);assert.deepEqual(delays,[0,1,2]);assert.equal(await fs.readFile(file,'utf8'),'saved');assert.deepEqual(await fs.readdir(root),['value.json']);
});

test('exhausted sharing-lock retries still fail and cleanup retries transient unlink locks',async t=>{
  const {root,file}=await fixture(t);await fs.writeFile(file,'original');const unlink=fs.unlink;
  const failure=Object.assign(Error('locked'),{code:'EPERM'});let renames=0,unlinks=0;
  t.mock.method(fs,'rename',async()=>{renames++;throw failure;});
  t.mock.method(fs,'unlink',async filename=>{if(unlinks++===0)throw Object.assign(Error('temporarily locked'),{code:'EBUSY'});return unlink(filename);});
  await assert.rejects(atomicWriteFile(file,'new',{renameRetries:2}),error=>error===failure);
  assert.equal(renames,3);assert.equal(unlinks,2);assert.equal(await fs.readFile(file,'utf8'),'original');assert.deepEqual(await fs.readdir(root),['value.json']);
});

test('cleanup errors remain visible without replacing the primary failure',async t=>{
  const {file}=await fixture(t),failure=Object.assign(Error('rename failed'),{code:'EIO'}),cleanup=Object.assign(Error('unlink failed'),{code:'EIO'});
  t.mock.method(fs,'rename',async()=>{throw failure;});t.mock.method(fs,'unlink',async()=>{throw cleanup;});
  await assert.rejects(atomicWriteFile(file,'new'),error=>error===failure&&error.cleanupError===cleanup);
});

test('a failed exclusive temp open never removes another writer’s file',async t=>{
  const {file}=await fixture(t),open=fs.open;let collided;
  t.mock.method(fs,'open',async(filename,...args)=>{collided=filename;await fs.writeFile(filename,'other writer');return open(filename,...args);});
  await assert.rejects(atomicWriteFile(file,'new'),{code:'EEXIST'});assert.equal(await fs.readFile(collided,'utf8'),'other writer');
});

test('a real directory target is preserved and leaves no temporary file on failed rename',async t=>{
  const {root,file}=await fixture(t);await fs.mkdir(file);await fs.writeFile(path.join(file,'keep'),'original');
  await assert.rejects(atomicWriteFile(file,'replacement'));
  assert.equal(await fs.readFile(path.join(file,'keep'),'utf8'),'original');assert.deepEqual(await fs.readdir(root),['value.json']);
});
