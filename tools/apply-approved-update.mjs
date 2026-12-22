import {readFile,writeFile,mkdir,rename,copyFile,stat,lstat,realpath,open} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const BUILD=/^[a-f0-9]{20}$/i,SHA=/^[a-f0-9]{64}$/i;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const iso=()=>new Date().toISOString();
const equalPath=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const exists=file=>stat(file).then(()=>true).catch(()=>false);
export async function fileSha(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
export async function atomicJson(file,value){
  await mkdir(path.dirname(file),{recursive:true});const temporary=file+'.'+randomUUID()+'.tmp';
  await writeFile(temporary,JSON.stringify(value,null,2)+'\n');
  for(let attempt=0;;attempt++)try{await rename(temporary,file);return;}catch(error){if(!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt===14)throw error;await sleep(50+attempt*20);}
}
async function readJson(file){const info=await stat(file);if(info.size>65536)throw Error('Update metadata is too large.');return JSON.parse(await readFile(file,'utf8'));}
function locations(home){const cache=path.join(home,'.vanta-runtime');return {cache,pending:path.join(cache,'updates','pending.json'),status:path.join(cache,'updates','status.json'),instance:path.join(cache,'instance.json'),canonical:path.join(home,'Vanta Unified.exe')};}
export function validatePending(record){
  if(!record||record.schema!==1||!UUID.test(record.updateId||'')||!UUID.test(record.approvedTaskId||'')||!BUILD.test(record.fromBuildId||'')||!BUILD.test(record.toBuildId||'')||!SHA.test(record.sha256||'')||!Number.isSafeInteger(record.size)||record.size<1||record.size>16*1024**3)throw Error('Invalid approved update metadata.');
  if(!['pending','applying'].includes(record.status))throw Error('This approved update is not pending.');
  if(record.exeRelative!==`updates/${record.updateId}/Vanta Unified.exe`)throw Error('The pending executable is outside its approved update folder.');
  return record;
}
async function noLinks(root,relative){
  if((await lstat(root)).isSymbolicLink())throw Error('The update cache must not be a symbolic link or junction.');
  let current=root;
  for(const part of relative.split('/')){current=path.join(current,part);const info=await lstat(current);if(info.isSymbolicLink())throw Error('An update path must not contain symbolic links or junctions.');}
  const [base,resolved]=await Promise.all([realpath(root),realpath(current)]);
  if(!resolved.toLowerCase().startsWith(base.toLowerCase()+path.sep))throw Error('The update path leaves its workspace.');
  return current;
}
export async function verifyCandidate(home,record){
  validatePending(record);const loc=locations(home);
  const file=await noLinks(loc.cache,record.exeRelative);const info=await stat(file);
  if(!info.isFile()||info.size!==record.size||await fileSha(file)!==record.sha256.toLowerCase())throw Error('The approved executable failed its size or SHA-256 check. Rebuild the approved update.');
  return file;
}
export async function verifyInstalledCandidate(home,record){
  validatePending(record);const loc=locations(home),canonical=await noLinks(home,'Vanta Unified.exe'),info=await stat(canonical);
  if(!info.isFile()||info.size!==record.size||await fileSha(canonical)!==record.sha256.toLowerCase())throw Error('The installed executable does not match the approved update. Automatic startup was stopped.');
  let journal;
  try{journal=await readJson(await noLinks(loc.cache,`updates/${record.updateId}/install-journal.json`));}catch{throw Error('The installed update recovery record is missing or invalid. Automatic startup was stopped.');}
  if(!journal||journal.schema!==1||journal.updateId!==record.updateId||journal.fromBuildId!==record.fromBuildId||journal.toBuildId!==record.toBuildId||!['prepared','installed'].includes(journal.state)||!SHA.test(journal.newSha256||'')||journal.newSha256.toLowerCase()!==record.sha256.toLowerCase()||!SHA.test(journal.oldSha256||'')||journal.backupRelative!==`updates/${record.updateId}/previous.exe`)throw Error('The installed update recovery record does not match the approved update. Automatic startup was stopped.');
  const backup=await noLinks(loc.cache,journal.backupRelative);if(!(await stat(backup)).isFile()||await fileSha(backup)!==journal.oldSha256.toLowerCase())throw Error('The installed update recovery executable failed its checksum check. Automatic startup was stopped.');
  return journal;
}
async function updateStatus(home,record,state,message,error){
  const value={schema:1,updateId:record.updateId,approvedTaskId:record.approvedTaskId,fromBuildId:record.fromBuildId,toBuildId:record.toBuildId,state,message,updatedAt:iso(),...(error?{error:String(error).slice(0,1200)}:{})};
  await atomicJson(locations(home).status,value);return value;
}
async function finishPending(home,record,status,error,{recoveryBlocked}={}){
  const file=locations(home).pending;const current=await readJson(file).catch(()=>null);
  if(current?.updateId===record.updateId){
    const value={...current,status,completedAt:iso(),...(error?{error:String(error).slice(0,1200)}:{})};
    if(recoveryBlocked)value.recoveryBlocked=recoveryBlocked;
    if(['active','rolled_back'].includes(status))delete value.recoveryBlocked;
    await atomicJson(file,value);
  }
}
async function resumeVerifiedPending(home,record){
  const file=locations(home).pending,current=await readJson(file);
  if(current.updateId!==record.updateId)throw Error('A newer approved update replaced this recovery. Launch Vanta again to use it.');
  const value={...current,status:'applying',applyingAt:iso()};delete value.recoveryBlocked;delete value.completedAt;delete value.error;
  await atomicJson(file,value);
}
async function jsonFetch(url,options={}){
  const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(2500)});let size=0;const chunks=[];
  for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw Error('Unexpected oversized local control response.');chunks.push(Buffer.from(chunk));}
  let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('The local process did not return a Vanta control response.');}
  return {status:response.status,data};
}
async function workspaceHash(home){const canonical=await realpath(home);return createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical).digest('hex');}
export async function verifiedOwner(home){
  const saved=await readJson(locations(home).instance).catch(()=>null);if(!saved)return null;
  if(saved.app!=='Vanta'||saved.protocol!=='vanta-local-instance-v1'||saved.workspaceHash!==await workspaceHash(home)||!Number.isInteger(saved.pid)||saved.pid<1||!Number.isInteger(saved.port)||saved.port<1||saved.port>65535||!UUID.test(saved.instanceId||''))throw Error('The workspace instance record is not a valid Vanta owner.');
  if(!processAlive(saved.pid))return null;
  let probe;try{probe=await jsonFetch(`http://127.0.0.1:${saved.port}/api/instance`);}catch{return {saved,reachable:false};}
  if(probe.status===503)return {saved,reachable:false};
  const peer=probe.data;
  if(probe.status!==200||peer.app!=='Vanta'||peer.protocol!==saved.protocol||peer.workspaceHash!==saved.workspaceHash||peer.instanceId!==saved.instanceId||peer.pid!==saved.pid||peer.port!==saved.port)throw Error('The process on the saved port does not match this Vanta workspace.');
  return {saved,peer,reachable:true};
}
async function claimUpdateLock(home){
  const hash=await workspaceHash(home),server=createServer(socket=>socket.end('Vanta update in progress.\n'));
  const address=process.platform==='win32'?{path:'\\\\.\\pipe\\vanta-update-'+hash}:process.platform==='linux'?{path:'\0vanta-update-'+hash}:{host:'127.0.0.1',port:49152+parseInt(hash.slice(0,4),16)%16384};
  const error=await new Promise(resolve=>{server.once('error',resolve);server.listen(address,()=>resolve(null));});
  if(error){server.close(()=>{});if(['EADDRINUSE','EACCES'].includes(error.code))return null;throw error;}
  return server;
}
function processAlive(pid){if(!Number.isInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}}
async function waitForPid(pid,timeout=30000){const end=Date.now()+timeout;while(processAlive(pid)&&Date.now()<end)await sleep(100);if(processAlive(pid))throw Error('A Vanta launcher is still using the main executable; the update remains queued.');}
async function askIdleOwnerToStop(home,record,{expectedOwner=null,timeout=Infinity,pollInterval=1500,exitTimeout=30000}={}){
  let unavailableSince=null;const deadline=Date.now()+timeout;
  for(;;){
    const owner=await verifiedOwner(home);if(!owner)return;
    if(expectedOwner&&(owner.saved.instanceId!==expectedOwner.instanceId||owner.saved.pid!==expectedOwner.pid||owner.saved.launcherPid!==expectedOwner.launcherPid||owner.reachable&&owner.peer.buildId!==record.toBuildId))throw Error('Another Vanta process is running; recovery is waiting so its work is not interrupted.');
    if(Date.now()>=deadline)throw Error('The candidate is still running or busy; automatic recovery will not interrupt its work.');
    if(!owner.reachable){
      if(!processAlive(owner.saved.pid))return;
      unavailableSince??=Date.now();
      if(Date.now()-unavailableSince>60000)throw Error('The saved Vanta process did not answer its identity endpoint. No process was stopped; close the old Vanta window after its work finishes and launch again.');
      await updateStatus(home,record,'waiting_for_idle','Waiting for the current Vanta process to finish starting or exit.');await sleep(1500);continue;
    }
    if(owner.peer.status!=='ready'){unavailableSince??=Date.now();if(Date.now()-unavailableSince>180000)throw Error('The current Vanta process did not become ready for an update handoff.');await sleep(1000);continue;}
    unavailableSince=null;
    if(typeof owner.saved.controlToken!=='string'||owner.saved.controlToken.length<32)throw Error('The running Vanta version cannot accept a verified update handoff. Close its window after your current task finishes, then launch Vanta again.');
    const reply=await jsonFetch(`http://127.0.0.1:${owner.saved.port}/api/instance/shutdown`,{method:'POST',headers:{Authorization:'Bearer '+owner.saved.controlToken,'Content-Type':'application/json'},body:JSON.stringify({reason:'approved-update',updateId:record.updateId})});
    if(reply.status===409){await updateStatus(home,record,'waiting_for_idle','The approved update is queued. Current chats and agent tasks will finish first.');await sleep(pollInterval);continue;}
    if(reply.status!==200)throw Error('Vanta declined the authenticated update shutdown.');
    await waitForPid(owner.saved.pid,exitTimeout);
    if(Number.isInteger(owner.saved.launcherPid))await waitForPid(owner.saved.launcherPid,exitTimeout);
  }
}
async function replaceWithRetry(source,destination,timeout=30000){
  const until=Date.now()+timeout;
  for(;;)try{await rename(source,destination);return;}catch(error){if(!['EPERM','EACCES','EBUSY'].includes(error.code)||Date.now()>=until)throw error;await sleep(150);}
}
export async function installCandidate(home,record,{onReplaced}={}){
  validatePending(record);const loc=locations(home);
  if((await lstat(loc.canonical)).isSymbolicLink())throw Error('The canonical executable must not be a symbolic link.');
  const folder=path.join(loc.cache,'updates',record.updateId),stage=path.join(folder,'install-stage.exe'),backup=path.join(folder,'previous.exe'),journal=path.join(folder,'install-journal.json');
  const oldSha=await fileSha(loc.canonical);
  if(oldSha===record.sha256.toLowerCase()){
    const previous=await verifyInstalledCandidate(home,record);
    onReplaced?.();
    await atomicJson(journal,{...previous,state:'installed'});return previous;
  }
  const candidate=await verifyCandidate(home,record);
  await copyFile(loc.canonical,backup);if(await fileSha(backup)!==oldSha)throw Error('The recovery copy could not be verified.');
  await copyFile(candidate,stage);if(await fileSha(stage)!==record.sha256.toLowerCase())throw Error('The install copy could not be verified.');
  const info={schema:1,updateId:record.updateId,state:'prepared',fromBuildId:record.fromBuildId,toBuildId:record.toBuildId,oldSha256:oldSha,newSha256:record.sha256,backupRelative:`updates/${record.updateId}/previous.exe`,createdAt:iso()};
  await atomicJson(journal,info);
  // Both files are on the workspace volume. Windows rename replaces the target
  // atomically; never delete or rename away the only canonical executable first.
  await replaceWithRetry(stage,loc.canonical);onReplaced?.();info.state='installed';info.installedAt=iso();await atomicJson(journal,info);return info;
}
export async function restorePrevious(home,record){
  validatePending({...record,status:'applying'});
  const loc=locations(home),folder=path.join(loc.cache,'updates',record.updateId),journal=path.join(folder,'install-journal.json'),info=await readJson(journal);
  if(info.schema!==1||info.updateId!==record.updateId||info.fromBuildId!==record.fromBuildId||info.toBuildId!==record.toBuildId||!['prepared','installed','rolled_back'].includes(info.state)||info.backupRelative!==`updates/${record.updateId}/previous.exe`||!SHA.test(info.oldSha256||'')||!SHA.test(info.newSha256||'')||info.newSha256.toLowerCase()!==record.sha256.toLowerCase())throw Error('The recovery record is invalid.');
  const backup=await noLinks(loc.cache,info.backupRelative);if(await fileSha(backup)!==info.oldSha256)throw Error('The recovery executable failed its checksum check.');
  const stage=path.join(folder,'restore-stage.exe');await copyFile(backup,stage);if(await fileSha(stage)!==info.oldSha256)throw Error('The recovery copy failed its checksum check.');
  await replaceWithRetry(stage,loc.canonical);await atomicJson(journal,{...info,state:'rolled_back',rolledBackAt:iso()});
  await finishPending(home,record,'rolled_back');
}
function cleanLaunchEnv(home){
  const env={...process.env,VANTA_HOME:home};
  for(const key of ['VANTA_SOURCE_ROOT','VANTA_RUNTIME_ROOT','VANTA_BUILD_ID','VANTA_PUBLIC_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_NODE_BINARY','VANTA_NPM_CLI','VANTA_CHROMIUM_EXECUTABLE','VANTA_RUNNING_EXE','VANTA_LAUNCHER_PID','VANTA_TRUSTED_BUILD_ROOT','VANTA_RUNTIME_PACK'])delete env[key];
  return env;
}
export async function launchCanonical(home,record,kind='new'){
  const folder=path.join(locations(home).cache,'updates',record.updateId);await mkdir(folder,{recursive:true});
  const stdout=await open(path.join(folder,kind+'-startup.log'),'a'),stderr=await open(path.join(folder,kind+'-startup-error.log'),'a');
  let child,spawned;
  try{
    child=spawn(locations(home).canonical,[],{cwd:home,env:{...cleanLaunchEnv(home),VANTA_UPDATE_HANDOFF_ID:record.updateId},windowsHide:true,detached:true,stdio:['ignore',stdout.fd,stderr.fd]});
    // Attach before closing either log handle: spawn/error can fire while an
    // awaited close is pending, particularly for a process that exits quickly.
    spawned=new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    await spawned;
  }finally{await stdout.close();await stderr.close();}
  child.unref();return child;
}
async function waitForBuild(home,buildId,launcherPid,timeout=180000,child=null){
  const until=Date.now()+timeout;
  while(Date.now()<until){
    const owner=await verifiedOwner(home).catch(()=>null);
    if(owner?.reachable&&owner.peer.status==='ready'){
      if(owner.peer.buildId!==buildId)throw Error('A different Vanta build started in this workspace.');
      if(owner.saved.launcherPid&&launcherPid&&owner.saved.launcherPid!==launcherPid)throw Error('Another launcher started this Vanta build.');
      return owner;
    }
    if(child&&(child.exitCode!==null||child.signalCode!==null)||launcherPid&&!processAlive(launcherPid))throw Error('The new Vanta executable exited before becoming ready.');
    await sleep(250);
  }
  throw Error('The new Vanta build did not become ready before the startup deadline.');
}
export async function stopFailedCandidate(home,record,child,{exitTimeout=30000,idleTimeout=180000,pollInterval=1500,mayTerminate=true}={}){
  const owner=await verifiedOwner(home);
  if(owner){
    if(owner.saved.launcherPid!==child?.pid||owner.saved.buildId!==record.toBuildId||owner.reachable&&owner.peer.buildId!==record.toBuildId)throw Error('Another Vanta process is running; recovery is waiting so its work is not interrupted.');
    if(owner.reachable&&owner.peer.status==='ready'){
      await askIdleOwnerToStop(home,record,{expectedOwner:owner.saved,timeout:idleTimeout,pollInterval,exitTimeout});return;
    }
  }
  // A failed candidate can answer its identity endpoint while stuck in starting.
  // Stop only our never-ready launcher; its IPC-linked server exits on disconnect.
  // A ready candidate always takes the authenticated, idle-only path above.
  if(!mayTerminate&&processAlive(child?.pid))throw Error('The candidate was already ready; recovery will not force-close a possible active session.');
  if(child&&processAlive(child.pid)){child.kill();await waitForPid(child.pid,exitTimeout);}
  if(owner?.saved?.pid&&processAlive(owner.saved.pid))await waitForPid(owner.saved.pid,exitTimeout);
}
function reply(type,details={}){if(process.connected)process.send({type,...details});}
export async function performUpdate({home,launcherPath,launcherPid,buildId,readyTimeout=180000}){
  home=await realpath(home);const loc=locations(home);let record,lock,child,installed=false,handedOff=false,candidateReady=false,installedTarget=false;
  try{
    const pending=await readJson(loc.pending),retryBlocked=pending?.status==='failed'&&pending.recoveryBlocked?.code==='installed-target-provenance'&&pending.recoveryBlocked.updateId===pending.updateId;
    record=validatePending(retryBlocked?{...pending,status:'applying'}:pending);
    if(!equalPath(launcherPath,loc.canonical))throw Error('Launch the canonical Vanta Unified.exe to apply this approved update.');
    if(buildId!==record.fromBuildId&&buildId!==record.toBuildId)throw Error('This update was prepared for another Vanta build. Rebuild it from the current version.');
    lock=await claimUpdateLock(home);if(!lock){reply('update-handoff',{message:'Another launcher is already applying this approved update.'});return;}
    installedTarget=buildId===record.toBuildId;
    if(installedTarget){
      // Recover a helper interruption after the atomic replacement: this
      // launcher already contains the new build. Its canonical checksum and
      // recovery provenance are authoritative even if staging was cleaned up.
      await verifyInstalledCandidate(home,record);
      if(record.recoveryBlocked)await resumeVerifiedPending(home,record);
      installed=true;child={pid:launcherPid,kill:()=>process.kill(launcherPid)};
      reply('update-continue',{message:'Verifying the installed approved update.'});
      if(process.connected)process.disconnect();
      const owner=await waitForBuild(home,record.toBuildId,launcherPid,readyTimeout);
      candidateReady=true;
      await finishPending(home,record,'active');await updateStatus(home,record,'active','The approved update is running.');return owner;
    }
    await verifyCandidate(home,record);
    await updateStatus(home,record,'waiting_for_idle','The approved update is queued until current Vanta tasks finish.');
    reply('update-handoff',{message:'The approved update will start after current tasks finish.'});
    handedOff=true;
    if(process.connected)process.disconnect();
    await waitForPid(launcherPid,30000);
    await askIdleOwnerToStop(home,record);
    // Recheck after waiting: a new approval must never be overwritten by an old helper.
    const latest=await readJson(loc.pending);if(latest.updateId!==record.updateId)throw Error('A newer approved update replaced this pending update. Launch Vanta again to use it.');
    await atomicJson(loc.pending,{...record,status:'applying',applyingAt:iso()});
    await updateStatus(home,record,'applying','Installing the approved executable and keeping a verified recovery copy.');
    await installCandidate(home,record,{onReplaced:()=>{installed=true;}});
    child=await launchCanonical(home,record);
    await waitForBuild(home,record.toBuildId,child.pid,readyTimeout,child);
    candidateReady=true;
    await finishPending(home,record,'active');await updateStatus(home,record,'active','The approved update is running.');
  }catch(error){
    if(installed&&record){
      try{
        if(child)await stopFailedCandidate(home,record,child,{mayTerminate:!candidateReady});
        await restorePrevious(home,record);await finishPending(home,record,'rolled_back',error.message);
        await updateStatus(home,record,'applying','The previous executable was restored. Checking its startup before completing recovery.',error.message);
        const recovered=await launchCanonical(home,record,'recovered');
        await waitForBuild(home,record.fromBuildId,recovered.pid,readyTimeout,recovered);
        await updateStatus(home,record,'rolled_back','The new build could not start. The previous executable is running again; saved chats and projects were preserved.',error.message);
      }catch(recovery){const detail=error.message+' Recovery: '+recovery.message;await finishPending(home,record,'failed',detail);await updateStatus(home,record,'failed','Automatic recovery needs attention. The verified previous executable remains in the hidden update folder.',detail);}
    }else{
      if(record){
        const recoveryBlocked=installedTarget?{schema:1,code:'installed-target-provenance',updateId:record.updateId,toBuildId:record.toBuildId,blockedAt:iso()}:undefined;
        await finishPending(home,record,'failed',error.message,{recoveryBlocked}).catch(()=>{});
        await updateStatus(home,record,'failed',installedTarget?'Startup is blocked because the installed update or its recovery evidence could not be verified. Restore the verified previous executable or prepare a new approved update.':'The update could not be applied. The current executable was preserved.',error.message).catch(()=>{});
      }
      if(installedTarget)reply('update-handoff',{message:'The installed approved update could not be verified. Startup stopped: '+error.message});
      else reply('update-continue',{error:error.message});
      console.error('Vanta update:',error.message);
      if(handedOff&&record)await launchCanonical(home,record,'unchanged').catch(()=>{});
    }
  }finally{lock?.close(()=>{});}
}
if(process.argv[1]&&equalPath(fileURLToPath(import.meta.url),process.argv[1])){
  const value=name=>{const index=process.argv.indexOf(name);return index<0?'':process.argv[index+1];};
  const home=value('--home'),launcherPath=value('--launcher-path'),buildId=value('--build-id'),launcherPid=Number(value('--launcher-pid'));
  if(!home||!launcherPath||!BUILD.test(buildId)||!Number.isInteger(launcherPid)||launcherPid<1){reply('update-continue',{error:'Invalid updater launch arguments.'});process.exitCode=1;}
  else await performUpdate({home,launcherPath,launcherPid,buildId});
}
