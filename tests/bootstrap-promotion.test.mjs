import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rename,readFile,rm,lstat,readdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';
import {createHash} from 'node:crypto';
import {promoteExtraction,sourceCacheReady} from '../tools/unified-bootstrap.mjs';

async function fixture(t,kind='runtime'){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-promotion-'));
  t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-promotion-/);await rm(root,{recursive:true,force:true});});
  const cache=path.join(root,'.vanta-runtime');await mkdir(cache);
  const destination=path.join(cache,kind+'-aaaaaaaaaaaaaaaaaaaa'),temporary=destination+'.extract-test';
  await mkdir(temporary);await writeFile(path.join(temporary,'.ready'),'verified-id');await writeFile(path.join(temporary,'file.txt'),'verified contents');
  return {root,cache,temporary,destination};
}
test('runtime/source promotion survives transient Windows sharing failures',async t=>{
  const f=await fixture(t);let calls=0;const pauses=[];
  await promoteExtraction(f.temporary,f.destination,'verified-id',{move:async(a,b)=>{calls++;if(calls<4)throw Object.assign(Error('scanner sharing lock'),{code:['EPERM','EACCES','EBUSY'][calls-1]});await rename(a,b);},pause:async ms=>pauses.push(ms)});
  assert.equal(calls,4);assert.deepEqual(pauses,[100,200,300]);assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'verified contents');
});
test('another complete extractor winning is accepted without replacing its cache',async t=>{
  const f=await fixture(t);await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'verified-id');await writeFile(path.join(f.destination,'winner'),'kept');
  await promoteExtraction(f.temporary,f.destination,'verified-id',{move:async()=>{throw Object.assign(Error('exists'),{code:'EEXIST'});},pause:async()=>assert.fail('winner needs no retry')});
  assert.equal(await readFile(path.join(f.destination,'winner'),'utf8'),'kept');
});
test('persistent locks fail within the bounded retry budget and preserve both copies',async t=>{
  const f=await fixture(t);await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'other-build');let calls=0;
  await assert.rejects(promoteExtraction(f.temporary,f.destination,'verified-id',{attempts:3,move:async()=>{calls++;throw Object.assign(Error('still locked'),{code:'EPERM'});},pause:async()=>{}}),/still locked/);
  assert.equal(calls,3);assert.equal(await readFile(path.join(f.temporary,'file.txt'),'utf8'),'verified contents');assert.equal(await readFile(path.join(f.destination,'.ready'),'utf8'),'other-build');
});
test('a zero-filled marker is recovered by preserving its invalid cache in a separate quarantine',async t=>{
  const f=await fixture(t);await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),Buffer.alloc(11));await writeFile(path.join(f.destination,'file.txt'),'damaged previous bytes');const notices=[];
  const result=await promoteExtraction(f.temporary,f.destination,'verified-id',{onQuarantine:folder=>notices.push(folder)});
  assert.equal(result.promoted,true);assert.equal(result.reused,false);assert.equal(notices.length,1);assert.equal(result.quarantine,notices[0]);assert.equal(path.dirname(result.quarantine),f.cache);assert.ok(result.quarantine.startsWith(f.destination+'.quarantine-'));
  assert.equal(await readFile(path.join(result.quarantine,'file.txt'),'utf8'),'damaged previous bytes');assert.deepEqual(await readFile(path.join(result.quarantine,'.ready')),Buffer.alloc(11));
  assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'verified contents');assert.equal(await readFile(path.join(f.destination,'.ready'),'utf8'),'verified-id');assert.equal(await lstat(f.temporary).catch(()=>null),null);
});
test('concurrent promotions serialize and the completed winner is never quarantined by its peer',async t=>{
  const f=await fixture(t);await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'invalid');await writeFile(path.join(f.destination,'previous'),'preserved');
  const peer=f.destination+'.extract-peer';await mkdir(peer);await writeFile(path.join(peer,'.ready'),'verified-id');await writeFile(path.join(peer,'file.txt'),'peer contents');
  let unlock;const gate=new Promise(resolve=>unlock=resolve);let entered;const ownerEntered=new Promise(resolve=>entered=resolve);const notices=[];
  const owner=promoteExtraction(f.temporary,f.destination,'verified-id',{move:async(a,b)=>{if(a===f.temporary){entered();await gate;}await rename(a,b);},onQuarantine:folder=>notices.push(folder)});
  await ownerEntered;
  const other=await promoteExtraction(peer,f.destination,'verified-id',{attempts:3,pause:async()=>{unlock();await owner;},onQuarantine:()=>assert.fail('the ready winner must not be quarantined')});
  await owner;assert.equal(other.reused,true);assert.equal(other.promoted,false);assert.equal(notices.length,1);assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'verified contents');assert.equal(await readFile(path.join(peer,'file.txt'),'utf8'),'peer contents');assert.equal((await readdir(f.cache)).filter(name=>name.includes('.quarantine-')).length,1);
});
test('an occupied OS promotion lock fails within its budget without moving either extraction',async t=>{
  const f=await fixture(t),peer=f.destination+'.extract-peer';await mkdir(peer);await writeFile(path.join(peer,'.ready'),'verified-id');await writeFile(path.join(peer,'file.txt'),'peer contents');
  let unlock;const gate=new Promise(resolve=>unlock=resolve);let entered;const ownerEntered=new Promise(resolve=>entered=resolve);
  const owner=promoteExtraction(f.temporary,f.destination,'verified-id',{move:async(a,b)=>{entered();await gate;await rename(a,b);}});await ownerEntered;const pauses=[];
  try{await assert.rejects(promoteExtraction(peer,f.destination,'verified-id',{attempts:2,pause:async ms=>pauses.push(ms)}),error=>error.code==='CACHE_PROMOTION_BUSY'&&error.message.includes(peer));assert.deepEqual(pauses,[100]);assert.equal(await readFile(path.join(f.temporary,'file.txt'),'utf8'),'verified contents');assert.equal(await readFile(path.join(peer,'file.txt'),'utf8'),'peer contents');assert.equal(await lstat(f.destination).catch(()=>null),null);}finally{unlock();await owner;}
  assert.equal(await readFile(path.join(f.destination,'.ready'),'utf8'),'verified-id');
});
test('a promotion failure after quarantine preserves the old cache and the verified replacement',async t=>{
  const f=await fixture(t);await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'damaged');await writeFile(path.join(f.destination,'previous'),'old evidence');let quarantined,calls=0;
  await assert.rejects(promoteExtraction(f.temporary,f.destination,'verified-id',{attempts:2,pause:async()=>{},onQuarantine:folder=>quarantined=folder,move:async(a,b)=>{if(a===f.temporary){calls++;throw Object.assign(Error('replacement is held by scanner'),{code:'EPERM'});}await rename(a,b);}}),error=>error.code==='CACHE_PROMOTION_FAILED'&&error.message.includes('held by scanner')&&error.temporary===f.temporary&&error.quarantine===quarantined);
  assert.equal(calls,2);assert.equal(await readFile(path.join(quarantined,'previous'),'utf8'),'old evidence');assert.equal(await readFile(path.join(f.temporary,'file.txt'),'utf8'),'verified contents');assert.equal(await lstat(f.destination).catch(()=>null),null);
  const retried=await promoteExtraction(f.temporary,f.destination,'verified-id');assert.equal(retried.promoted,true);assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'verified contents');assert.equal(await readFile(path.join(quarantined,'previous'),'utf8'),'old evidence');
});
test('a live workspace mutex prevents invalid cache relocation even without an instance record',async t=>{
  const f=await fixture(t);await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'damaged');const home=await realpath(f.root),key=createHash('sha256').update(process.platform==='win32'?home.toLowerCase():home).digest('hex');
  const address=process.platform==='win32'?{path:'\\\\.\\pipe\\vanta-workspace-'+key}:process.platform==='linux'?{path:'\0vanta-workspace-'+key}:{host:'127.0.0.1',port:49152+Number.parseInt(key.slice(0,4),16)%16384};
  const owner=createServer(socket=>socket.destroy());await new Promise((resolve,reject)=>{owner.once('error',reject);owner.listen(address,resolve);});
  try{await assert.rejects(promoteExtraction(f.temporary,f.destination,'verified-id',{move:async()=>assert.fail('active workspace must not be moved')}),error=>error.code==='CACHE_RECOVERY_ACTIVE_WORKSPACE');assert.equal(await readFile(path.join(f.destination,'.ready'),'utf8'),'damaged');assert.equal(await readFile(path.join(f.temporary,'file.txt'),'utf8'),'verified contents');assert.equal((await readdir(f.cache)).some(name=>name.includes('.quarantine-')),false);}finally{await new Promise(resolve=>owner.close(resolve));}
});
test('automatic quarantine refuses ordinary folders outside the versioned extraction cache',async t=>{
  const f=await fixture(t),destination=path.join(f.root,'my-project'),temporary=destination+'.extract-complete';await mkdir(destination);await writeFile(path.join(destination,'source.py'),'original project');await mkdir(temporary);await writeFile(path.join(temporary,'.ready'),'verified-id');
  await assert.rejects(promoteExtraction(temporary,destination,'verified-id',{move:async()=>assert.fail('original project must not be moved')}),error=>error.code==='CACHE_RECOVERY_UNTRUSTED');assert.equal(await readFile(path.join(destination,'source.py'),'utf8'),'original project');assert.equal(await readFile(path.join(temporary,'.ready'),'utf8'),'verified-id');
});
test('a valid marker cannot hide damaged execution-cache source assets during promotion',async t=>{
  const f=await fixture(t,'run'),files=[{path:'file.txt',sha256:createHash('sha256').update('verified contents').digest('hex')}];
  await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'verified-id');await writeFile(path.join(f.destination,'file.txt'),Buffer.alloc(17));
  const isReady=(folder,id)=>sourceCacheReady(folder,id,files,{verifyFiles:true});assert.equal(await isReady(f.destination,'verified-id'),false);
  const result=await promoteExtraction(f.temporary,f.destination,'verified-id',{isReady,onQuarantine:()=>{}});
  assert.equal(result.promoted,true);assert.ok(result.quarantine);assert.equal(await readFile(path.join(result.quarantine,'.ready'),'utf8'),'verified-id');assert.deepEqual(await readFile(path.join(result.quarantine,'file.txt')),Buffer.alloc(17));assert.equal(await isReady(f.destination,'verified-id'),true);assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'verified contents');
});
test('an execution cache with matching manifest hashes remains in place without quarantine',async t=>{
  const f=await fixture(t,'run'),files=[{path:'file.txt',sha256:createHash('sha256').update('verified contents').digest('hex')}];
  await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'verified-id');await writeFile(path.join(f.destination,'file.txt'),'verified contents');await writeFile(path.join(f.destination,'winner'),'keep original directory');
  const isReady=(folder,id)=>sourceCacheReady(folder,id,files,{verifyFiles:true});assert.equal(await isReady(f.destination,'verified-id'),true);
  const result=await promoteExtraction(f.temporary,f.destination,'verified-id',{isReady,move:async()=>assert.fail('healthy execution cache must not be moved'),onQuarantine:()=>assert.fail('healthy execution cache must not be quarantined')});
  assert.equal(result.reused,true);assert.equal(await readFile(path.join(f.destination,'winner'),'utf8'),'keep original directory');assert.equal(await readFile(path.join(f.temporary,'file.txt'),'utf8'),'verified contents');
});
test('ordinary ready source exports retain intentional rebuild edits instead of enforcing execution hashes',async t=>{
  const f=await fixture(t,'source'),files=[{path:'file.txt',sha256:createHash('sha256').update('verified contents').digest('hex')}];
  await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'verified-id');await writeFile(path.join(f.destination,'file.txt'),'intentional source edit for rebuild');
  assert.equal(await sourceCacheReady(f.destination,'verified-id',files),true);assert.equal(await sourceCacheReady(f.destination,'verified-id',files,{verifyFiles:true}),false);
  const result=await promoteExtraction(f.temporary,f.destination,'verified-id',{isReady:(folder,id)=>sourceCacheReady(folder,id,files),move:async()=>assert.fail('ready exported source edits must stay in place'),onQuarantine:()=>assert.fail('ready exported source edits must not be quarantined')});
  assert.equal(result.reused,true);assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'intentional source edit for rebuild');assert.equal((await readdir(f.cache)).some(name=>name.includes('.quarantine-')),false);
});
test('execution-cache verification rejects missing assets and an incomplete fresh replacement without moving evidence',async t=>{
  const f=await fixture(t,'run'),files=[{path:'missing.mjs',sha256:createHash('sha256').update('expected source').digest('hex')}];
  await mkdir(f.destination);await writeFile(path.join(f.destination,'.ready'),'verified-id');await writeFile(path.join(f.destination,'file.txt'),'existing evidence');
  const isReady=(folder,id)=>sourceCacheReady(folder,id,files,{verifyFiles:true});assert.equal(await isReady(f.destination,'verified-id'),false);
  await assert.rejects(promoteExtraction(f.temporary,f.destination,'verified-id',{isReady,move:async()=>assert.fail('unverified replacement must not be promoted')}),error=>error.code==='CACHE_EXTRACTION_INCOMPLETE');assert.equal(await readFile(path.join(f.destination,'file.txt'),'utf8'),'existing evidence');assert.equal(await readFile(path.join(f.temporary,'file.txt'),'utf8'),'verified contents');
});
