import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,copyFile,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {readFileSync,unlinkSync,mkdirSync,rmdirSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {validatePending,verifyCandidate,verifyInstalledCandidate,installCandidate,restorePrevious,fileSha,atomicJson,verifiedOwner,launchCanonical,stopFailedCandidate,performUpdate} from '../tools/apply-approved-update.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const helper=fileURLToPath(new URL('../tools/apply-approved-update.mjs',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitUntil(check,timeout=5000){const deadline=Date.now()+timeout;while(Date.now()<deadline){const value=await check();if(value)return value;await pause(20);}throw Error('Fixture did not reach the expected state.');}
async function stopFixturePid(pid){
  if(!pid||pid===process.pid)return;
  try{process.kill(pid);}catch(error){if(error.code==='ESRCH')return;throw error;}
  await waitUntil(()=>{try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}});
}
async function ownerFixture(t,f,{status='starting',buildId=f.record.toBuildId,launcherPid=null,busy=false}={}){
  const script=`const http=require('node:http'),fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
    const config=JSON.parse(process.argv[1]),home=fs.realpathSync(config.home);let owner;
    const server=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');if(req.method==='POST'){process.send?.({type:'shutdown'});res.statusCode=config.busy?409:200;res.end(JSON.stringify({ok:!config.busy}));if(!config.busy)setTimeout(()=>process.exit(0),25);}else res.end(JSON.stringify(owner));});
    server.listen(0,'127.0.0.1',()=>{owner={app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash:crypto.createHash('sha256').update(process.platform==='win32'?home.toLowerCase():home).digest('hex'),instanceId:crypto.randomUUID(),pid:process.pid,port:server.address().port,launcherPid:config.launcherPid||process.pid,buildId:config.buildId,status:config.status,controlToken:'x'.repeat(64)};fs.writeFileSync(path.join(home,'.vanta-runtime','instance.json'),JSON.stringify(owner));process.send(owner);});`;
  const child=spawn(process.execPath,['-e',script,JSON.stringify({home:f.home,status,buildId,launcherPid,busy})],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>stopFixturePid(child.pid));
  const identity=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Fixture owner did not start.')),5000);child.once('message',value=>{clearTimeout(timer);resolve(value);});child.once('error',reject);});
  return {child,identity};
}
async function fixture(t){
  const home=await mkdtemp(path.join(tmpdir(),'vanta-updater-'));
  t.after(async()=>{assert.equal(path.dirname(path.resolve(home)),path.resolve(tmpdir()));assert.match(path.basename(home),/^vanta-updater-/);await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const updateId=randomUUID(),folder=path.join(home,'.vanta-runtime','updates',updateId),canonical=path.join(home,'Vanta Unified.exe');
  await mkdir(folder,{recursive:true});await mkdir(path.join(home,'data'));await writeFile(path.join(home,'data','sessions.json'),'USER CHAT DATA');
  await writeFile(canonical,'ORIGINAL EXECUTABLE');const bytes=Buffer.from('APPROVED EXECUTABLE');await writeFile(path.join(folder,'Vanta Unified.exe'),bytes);
  const record={schema:1,status:'pending',updateId,createdAt:new Date().toISOString(),fromBuildId:'a'.repeat(20),toBuildId:'b'.repeat(20),exeRelative:`updates/${updateId}/Vanta Unified.exe`,sha256:hash(bytes),size:bytes.length,approvedTaskId:randomUUID()};
  await atomicJson(path.join(home,'.vanta-runtime','updates','pending.json'),record);
  return {home,folder,canonical,record};
}
test('only the approved per-update executable path and complete identity are accepted',async t=>{
  const f=await fixture(t);assert.equal(validatePending(f.record),f.record);
  for(const patch of [{exeRelative:'../Vanta Unified.exe'},{exeRelative:'updates/Vanta Unified.exe'},{sha256:'x'.repeat(64)},{approvedTaskId:''},{size:0},{status:'active'}])assert.throws(()=>validatePending({...f.record,...patch}));
  assert.equal(await verifyCandidate(f.home,f.record),path.join(f.folder,'Vanta Unified.exe'));
});
test('a changed candidate fails verification without changing the canonical executable',async t=>{
  const f=await fixture(t);await writeFile(path.join(f.folder,'Vanta Unified.exe'),'CORRUPTED');
  await assert.rejects(installCandidate(f.home,f.record),/SHA-256/);
  assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
});
test('atomic install and verified rollback preserve chats and the only root executable',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);
  assert.equal(await readFile(f.canonical,'utf8'),'APPROVED EXECUTABLE');
  assert.equal(await readFile(path.join(f.folder,'previous.exe'),'utf8'),'ORIGINAL EXECUTABLE');
  await restorePrevious(f.home,f.record);
  assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
  assert.equal(await readFile(path.join(f.home,'data','sessions.json'),'utf8'),'USER CHAT DATA');
});
test('an interrupted journal write after replacement does not overwrite the old backup',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);
  const journal=path.join(f.folder,'install-journal.json'),info=JSON.parse(await readFile(journal));
  await atomicJson(journal,{...info,state:'prepared'});
  await installCandidate(f.home,f.record);
  assert.equal(await readFile(path.join(f.folder,'previous.exe'),'utf8'),'ORIGINAL EXECUTABLE');
  assert.equal(JSON.parse(await readFile(journal)).state,'installed');
  await restorePrevious(f.home,f.record);assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
});
test('an interrupted install validates canonical provenance without its staged copy',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);await rm(path.join(f.folder,'Vanta Unified.exe'));
  const resumed=await installCandidate(f.home,f.record);assert.equal(resumed.toBuildId,f.record.toBuildId);
  assert.equal(await readFile(path.join(f.folder,'previous.exe'),'utf8'),'ORIGINAL EXECUTABLE');
  await restorePrevious(f.home,f.record);assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
});

test('installed-target verification binds the canonical file and backup to the approved journal',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);const journal=path.join(f.folder,'install-journal.json'),original=JSON.parse(await readFile(journal));
  for(const patch of [{schema:2},{updateId:randomUUID()},{fromBuildId:'c'.repeat(20)},{toBuildId:'c'.repeat(20)},{newSha256:'c'.repeat(64)},{state:'rolled_back'},{backupRelative:'updates/other/previous.exe'}]){
    await atomicJson(journal,{...original,...patch});await assert.rejects(verifyInstalledCandidate(f.home,f.record),/recovery record/);
  }
  await atomicJson(journal,original);await writeFile(path.join(f.folder,'previous.exe'),'INVALID BACKUP');await assert.rejects(verifyInstalledCandidate(f.home,f.record),/checksum/);
  await writeFile(f.canonical,'UNKNOWN EXECUTABLE');await assert.rejects(verifyInstalledCandidate(f.home,f.record),/installed executable does not match/);
});

test('corrupt backup and journal are refused without removing the installed executable',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);
  await writeFile(path.join(f.folder,'previous.exe'),'BAD BACKUP');
  await assert.rejects(restorePrevious(f.home,f.record),/checksum/);
  const before=await fileSha(f.canonical);await writeFile(path.join(f.folder,'install-journal.json'),'{broken');
  await assert.rejects(installCandidate(f.home,f.record),/recovery record/);
  assert.equal(await fileSha(f.canonical),before);
});
test('replacement is reported before a post-swap journal failure so callers recover it',async t=>{
  const f=await fixture(t),journal=path.join(f.folder,'install-journal.json');let replaced=false,prepared;
  await assert.rejects(installCandidate(f.home,f.record,{onReplaced:()=>{replaced=true;prepared=readFileSync(journal);unlinkSync(journal);mkdirSync(journal);}}));
  assert.equal(replaced,true);assert.equal(await readFile(f.canonical,'utf8'),'APPROVED EXECUTABLE');
  rmdirSync(journal);await writeFile(journal,prepared);await restorePrevious(f.home,f.record);
  assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
});
test('an immediate spawn error rejects instead of waiting for a missed event',async t=>{
  const f=await fixture(t);await rm(f.canonical);
  await assert.rejects(Promise.race([launchCanonical(f.home,f.record),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('missed spawn event')),3000);timer.unref();})]),error=>error.code==='ENOENT');
});
test('an unrelated loopback service cannot act as a matching workspace owner',async t=>{
  const f=await fixture(t),server=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({app:'Other application'}));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const workspaceHash=hash(process.platform==='win32'?f.home.toLowerCase():f.home);
  await atomicJson(path.join(f.home,'.vanta-runtime','instance.json'),{app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash,instanceId:randomUUID(),pid:process.pid,port:server.address().port,status:'ready'});
  await assert.rejects(verifiedOwner(f.home),/does not match/);
});
test('a live owner returning startup 503 is waited on without accepting it as ready',async t=>{
  const f=await fixture(t),server=http.createServer((req,res)=>{res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Vanta is starting.'}));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const workspaceHash=hash(process.platform==='win32'?f.home.toLowerCase():f.home);
  await atomicJson(path.join(f.home,'.vanta-runtime','instance.json'),{app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash,instanceId:randomUUID(),pid:process.pid,port:server.address().port,status:'starting'});
  const owner=await verifiedOwner(f.home);assert.equal(owner.reachable,false);assert.equal(owner.saved.pid,process.pid);
});
test('recovery stops its reachable never-ready candidate without waiting for ready',async t=>{
  const f=await fixture(t),{child}=await ownerFixture(t,f);let forced=0;
  await stopFailedCandidate(f.home,f.record,{pid:child.pid,kill:()=>{forced++;child.kill();}},{exitTimeout:3000});
  assert.equal(forced,1);await waitUntil(()=>child.exitCode!==null||child.signalCode!==null);
});

test('recovery refuses a starting owner with a different launcher or build',async t=>{
  for(const mismatch of [{launcherPid:process.pid},{buildId:'c'.repeat(20)}]){
    const f=await fixture(t),{child}=await ownerFixture(t,f,mismatch);let forced=0,shutdowns=0;
    child.on('message',message=>{if(message.type==='shutdown')shutdowns++;});
    await assert.rejects(stopFailedCandidate(f.home,f.record,{pid:child.pid,kill:()=>{forced++;child.kill();}},{exitTimeout:300}),/Another Vanta process/);
    assert.equal(forced,0);assert.equal(shutdowns,0);assert.equal((await verifiedOwner(f.home)).reachable,true);
  }
});

test('recovery never force-stops a ready candidate with active work',async t=>{
  const f=await fixture(t),{child}=await ownerFixture(t,f,{status:'ready',busy:true});let forced=0,shutdowns=0;
  child.on('message',message=>{if(message.type==='shutdown')shutdowns++;});
  await assert.rejects(stopFailedCandidate(f.home,f.record,{pid:child.pid,kill:()=>{forced++;child.kill();}},{idleTimeout:100,pollInterval:20,exitTimeout:300}),/will not interrupt/);
  assert.equal(forced,0);assert.ok(shutdowns>0);assert.equal((await verifiedOwner(f.home)).peer.status,'ready');
});

test('a recovery ownership conflict ends applying without stopping the other owner',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);
  await atomicJson(path.join(f.home,'.vanta-runtime','updates','pending.json'),{...f.record,status:'applying'});
  const {child}=await ownerFixture(t,f,{launcherPid:process.pid});let shutdowns=0;
  child.on('message',message=>{if(message.type==='shutdown')shutdowns++;});
  await performUpdate({home:f.home,launcherPath:f.canonical,launcherPid:child.pid,buildId:f.record.toBuildId,readyTimeout:1});
  const pending=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','pending.json')));assert.equal(pending.status,'failed');assert.equal(pending.recoveryBlocked,undefined);
  const status=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','status.json')));assert.equal(status.state,'failed');assert.match(status.error,/Another Vanta process/);
  assert.equal(shutdowns,0);assert.equal((await verifiedOwner(f.home)).reachable,true);
  assert.equal(await readFile(f.canonical,'utf8'),'APPROVED EXECUTABLE');assert.equal(await readFile(path.join(f.folder,'previous.exe'),'utf8'),'ORIGINAL EXECUTABLE');
});

test('an installed candidate with missing staging rolls back to a verified running old build',async t=>{
  const f=await fixture(t),candidateFile=path.join(f.folder,'Vanta Unified.exe'),preload=path.join(f.home,'fixture-owner.mjs');
  await copyFile(process.execPath,f.canonical);const originalSha=await fileSha(f.canonical);
  await copyFile(process.execPath,candidateFile);await appendFile(candidateFile,'\nVANTA_UPDATER_STARTING_FIXTURE\n');
  f.record.sha256=await fileSha(candidateFile);f.record.size=(await stat(candidateFile)).size;
  await atomicJson(path.join(f.home,'.vanta-runtime','updates','pending.json'),{...f.record,status:'applying'});
  await writeFile(preload,`import http from 'node:http';import {readFileSync,writeFileSync,realpathSync} from 'node:fs';import {createHash,randomUUID} from 'node:crypto';import path from 'node:path';
    const home=realpathSync(process.env.VANTA_HOME),old=createHash('sha256').update(readFileSync(process.execPath)).digest('hex')===${JSON.stringify(originalSha)};let owner;
    const server=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');if(req.method==='POST'){res.end(JSON.stringify({ok:true}));setTimeout(()=>process.exit(0),25);}else res.end(JSON.stringify(owner));});
    server.listen(0,'127.0.0.1',()=>{owner={app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash:createHash('sha256').update(process.platform==='win32'?home.toLowerCase():home).digest('hex'),instanceId:randomUUID(),pid:process.pid,port:server.address().port,launcherPid:process.pid,buildId:old?${JSON.stringify(f.record.fromBuildId)}:${JSON.stringify(f.record.toBuildId)},status:old?'ready':'starting',controlToken:'x'.repeat(64)};writeFileSync(path.join(home,'.vanta-runtime','instance.json'),JSON.stringify(owner));});`);
  const oldNodeOptions=process.env.NODE_OPTIONS;let candidate;
  try{
    process.env.NODE_OPTIONS='--import='+pathToFileURL(preload).href;
    await installCandidate(f.home,f.record);await rm(candidateFile);candidate=await launchCanonical(f.home,f.record);
    await waitUntil(async()=>{const owner=await verifiedOwner(f.home);return owner?.reachable&&owner.saved.launcherPid===candidate.pid&&owner.peer.status==='starting';});
    await performUpdate({home:f.home,launcherPath:f.canonical,launcherPid:candidate.pid,buildId:f.record.toBuildId,readyTimeout:1500});
    assert.equal(await fileSha(f.canonical),originalSha);
    assert.equal(JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','pending.json'))).status,'rolled_back');
    assert.equal(JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','status.json'))).state,'rolled_back');
    const recovered=await verifiedOwner(f.home);assert.equal(recovered.peer.status,'ready');assert.equal(recovered.peer.buildId,f.record.fromBuildId);assert.notEqual(recovered.saved.launcherPid,candidate.pid);
    assert.equal(await readFile(path.join(f.home,'data','sessions.json'),'utf8'),'USER CHAT DATA');
  }finally{
    if(oldNodeOptions===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=oldNodeOptions;
    if(candidate)await stopFixturePid(candidate.pid);
    const saved=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','instance.json')).catch(()=>Buffer.from('{}')));
    if(saved.pid&&saved.pid!==candidate?.pid)await stopFixturePid(saved.pid);
  }
});

test('a healthy installed target is verified even when the staged copy is corrupt',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);await writeFile(path.join(f.folder,'Vanta Unified.exe'),'CORRUPT STAGING');
  const {child}=await ownerFixture(t,f,{status:'ready'});
  await performUpdate({home:f.home,launcherPath:f.canonical,launcherPid:child.pid,buildId:f.record.toBuildId,readyTimeout:1000});
  assert.equal(JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','pending.json'))).status,'active');
  assert.equal(JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','status.json'))).state,'active');
  assert.equal((await verifiedOwner(f.home)).saved.launcherPid,child.pid);assert.equal(await readFile(path.join(f.folder,'previous.exe'),'utf8'),'ORIGINAL EXECUTABLE');
});

test('an unknown installed hash or corrupt recovery journal cannot continue startup',async t=>{
  for(const corrupt of ['canonical','journal']){
    const f=await fixture(t);await installCandidate(f.home,f.record);
    await writeFile(corrupt==='canonical'?f.canonical:path.join(f.folder,'install-journal.json'),'CORRUPTED');
    const child=spawn(process.execPath,[helper,'--home',f.home,'--launcher-path',f.canonical,'--launcher-pid',String(process.pid),'--build-id',f.record.toBuildId],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
    t.after(()=>{if(child.exitCode===null)child.kill();});
    const reply=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('no IPC reply')),5000);child.once('message',value=>{clearTimeout(timer);resolve(value);});child.once('error',reject);});
    assert.equal(reply.type,'update-handoff');assert.match(reply.message,/Startup stopped/);if(child.connected)child.disconnect();
    await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});
    const pending=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','pending.json')));assert.equal(pending.status,'failed');assert.equal(pending.recoveryBlocked.code,'installed-target-provenance');assert.equal(pending.recoveryBlocked.updateId,f.record.updateId);
    assert.equal(await readFile(path.join(f.folder,'previous.exe'),'utf8'),'ORIGINAL EXECUTABLE');
  }
});

test('explicit re-verification of repaired installed provenance clears its durable block',async t=>{
  const f=await fixture(t);await installCandidate(f.home,f.record);const journal=path.join(f.folder,'install-journal.json'),original=await readFile(journal);
  await writeFile(journal,'CORRUPTED');
  await performUpdate({home:f.home,launcherPath:f.canonical,launcherPid:process.pid,buildId:f.record.toBuildId,readyTimeout:1});
  const pendingFile=path.join(f.home,'.vanta-runtime','updates','pending.json');assert.equal(JSON.parse(await readFile(pendingFile)).recoveryBlocked.code,'installed-target-provenance');
  await writeFile(journal,original);const {child}=await ownerFixture(t,f,{status:'ready'});
  await performUpdate({home:f.home,launcherPath:f.canonical,launcherPid:child.pid,buildId:f.record.toBuildId,readyTimeout:1000});
  const recovered=JSON.parse(await readFile(pendingFile));assert.equal(recovered.status,'active');assert.equal(recovered.recoveryBlocked,undefined);
});

test('ordinary staged-candidate rejection does not create an installed-target startup block',async t=>{
  const f=await fixture(t);await writeFile(path.join(f.folder,'Vanta Unified.exe'),'CORRUPTED');
  await performUpdate({home:f.home,launcherPath:f.canonical,launcherPid:process.pid,buildId:f.record.fromBuildId,readyTimeout:1});
  const failed=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','updates','pending.json')));assert.equal(failed.status,'failed');assert.equal(failed.recoveryBlocked,undefined);
  assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
});

test('invalid pending metadata returns the launcher to its existing version',async t=>{
  const f=await fixture(t);await atomicJson(path.join(f.home,'.vanta-runtime','updates','pending.json'),{...f.record,exeRelative:'../outside.exe'});
  const child=spawn(process.execPath,[helper,'--home',f.home,'--launcher-path',f.canonical,'--launcher-pid',String(process.pid),'--build-id',f.record.fromBuildId],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const reply=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('no IPC reply')),5000);child.once('message',value=>{clearTimeout(timer);resolve(value);});child.once('error',reject);});
  assert.equal(reply.type,'update-continue');assert.match(reply.error,/outside/);if(child.connected)child.disconnect();
  await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});
  assert.equal(await readFile(f.canonical,'utf8'),'ORIGINAL EXECUTABLE');
  assert.equal((await stat(path.join(f.home,'data','sessions.json'))).size,14);
});
