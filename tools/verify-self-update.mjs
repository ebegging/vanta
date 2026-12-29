import {readFile,writeFile,mkdir,readdir,lstat,realpath} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';

const PROTOCOL='vanta-local-instance-v1';
const SHA=/^[a-f0-9]{64}$/i,BUILD=/^[a-f0-9]{20}$/i,UUID=/^[a-f0-9-]{36}$/i;
export const SELF_UPDATE_PUBLIC_FILES=Object.freeze(['public/index.html','public/app.js','public/styles.css','public/activity.js','public/activity.css','public/change-reports.js','public/change-reports.css','public/project-hub.js','public/project-hub.css','public/codex-continuation.js','public/codex-continuation.css','public/teams.js','public/local-performance-benchmark.js','public/research.js','public/favicon.svg']);
const hash=value=>createHash('sha256').update(value).digest('hex');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}};

function isolatedEnvironment(home){
  const environment={};
  // Do not inherit provider keys, Node injection flags, live configuration paths,
  // or any VANTA_* override from the process performing the approved build.
  const allowed=new Set(['systemroot','windir','comspec','path','pathext','systemdrive','programfiles','programfiles(x86)','programw6432','programdata','lang','lc_all']);
  for(const [key,value] of Object.entries(process.env))if(allowed.has(key.toLowerCase()))environment[key]=value;
  const profile=path.join(home,'profile'),temporary=path.join(home,'temporary');
  return {...environment,VANTA_HOME:home,PORT:'0',OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:1',OPENAI_API_KEY:'',HOME:profile,USERPROFILE:profile,APPDATA:path.join(profile,'AppData','Roaming'),LOCALAPPDATA:path.join(profile,'AppData','Local'),TEMP:temporary,TMP:temporary};
}

async function responseBytes(url,options={},timeoutMs=2000,maxBytes=4*1024*1024){
  const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(Math.max(1,Math.floor(timeoutMs)))});
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>maxBytes)throw Error('Candidate response exceeded the verification size limit.');chunks.push(chunk);}
  return {status:response.status,bytes:Buffer.concat(chunks)};
}

/** Verify an already-built executable in an existing, empty, isolated home.
 * Diagnostics/source-manifest verification belongs to the caller. No model,
 * research, browser, account, or user-workflow endpoints are called here.
 * `args` is useful for a standalone Node test launcher; packaged callers omit it.
 */
export async function verifySelfUpdate({executable,home,expectedBuildId,expectedSources,expectedRuntimeSha256,timeoutMs=90000,nodeBinary=process.execPath,args=[]}={}){
  if(typeof executable!=='string'||!path.isAbsolute(executable)||typeof home!=='string'||!path.isAbsolute(home))throw Error('Verification needs absolute executable and isolated home paths.');
  if(!BUILD.test(expectedBuildId||'')||!SHA.test(expectedRuntimeSha256||'')||!Array.isArray(expectedSources))throw Error('Verification needs the expected build, runtime checksum and source manifest.');
  if(!Number.isFinite(timeoutMs)||timeoutMs<100||timeoutMs>300000||!Array.isArray(args)||args.some(value=>typeof value!=='string'))throw Error('Invalid candidate verification timeout or launcher arguments.');
  if(typeof nodeBinary!=='string'||!path.isAbsolute(nodeBinary))throw Error('The verification Node executable must be an absolute path.');
  const sourceHashes=new Map();
  for(const entry of expectedSources){if(typeof entry?.path!=='string'||!SHA.test(entry.sha256||'')||sourceHashes.has(entry.path))throw Error('Invalid or duplicate source manifest entry.');sourceHashes.set(entry.path,entry.sha256.toLowerCase());}
  const runtimeTools=expectedSources.filter(entry=>entry.path.startsWith('tools/'));
  for(const entry of runtimeTools)if(entry.path.includes('\\')||entry.path.split('/').some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw Error('Invalid runtime tool manifest path.');
  for(const file of SELF_UPDATE_PUBLIC_FILES)if(!sourceHashes.has(file))throw Error('Verification source manifest is missing '+file+'.');
  const homeInfo=await lstat(home);
  if(!homeInfo.isDirectory()||homeInfo.isSymbolicLink()||(await readdir(home)).length)throw Error('Candidate verification requires an existing empty regular directory; a live workspace cannot be used.');
  home=await realpath(home);
  const executableInfo=await lstat(executable);if(!executableInfo.isFile()||executableInfo.isSymbolicLink())throw Error('The candidate executable must be a regular file.');
  const workspaceHash=hash(process.platform==='win32'?home.toLowerCase():home),startedAt=new Date().toISOString(),deadline=Date.now()+timeoutMs;
  const checks=[],logs={stdout:'',stderr:''},logLimit=256000;
  const report={passed:false,buildId:expectedBuildId,expectedRuntimeSha256,startedAt,checks,home,runtimeArchiveVerified:false,runtimeToolFilesVerified:0};
  let child,spawnError,owner=null,exited=false,exitCode=null,signal=null,failure=null;
  const remaining=()=>Math.max(1,Math.min(2000,deadline-Date.now()));
  const clean=text=>{let value=String(text||'');if(owner?.controlToken)value=value.replaceAll(owner.controlToken,'[redacted]');return value;};
  const matchPeer=(saved,peer)=>peer?.app==='Vanta'&&peer.protocol===PROTOCOL&&peer.workspaceHash===workspaceHash&&peer.instanceId===saved.instanceId&&peer.pid===saved.pid&&peer.port===saved.port&&peer.buildId===saved.buildId;
  async function readOwner(){
    const folder=path.join(home,'.vanta-runtime'),filename=path.join(folder,'instance.json');
    const directory=await lstat(folder).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!directory)return null;
    if(!directory.isDirectory()||directory.isSymbolicLink())throw Error('Candidate instance directory is not a regular directory.');
    const info=await lstat(filename).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!info)return null;
    if(!info.isFile()||info.isSymbolicLink()||info.size>65536)throw Error('Candidate instance record is invalid.');
    const saved=JSON.parse(await readFile(filename,'utf8'));
    if(saved.app!=='Vanta'||saved.protocol!==PROTOCOL||saved.workspaceHash!==workspaceHash||saved.launcherPid!==child.pid||!Number.isInteger(saved.pid)||saved.pid<1||saved.pid===process.pid||!Number.isInteger(saved.port)||saved.port<1||saved.port>65535||!UUID.test(saved.instanceId||'')||typeof saved.controlToken!=='string'||saved.controlToken.length<32)throw Error('Candidate instance identity does not match its isolated launcher and workspace.');
    return saved;
  }
  async function stopGracefully(){
    if(!owner)return false;
    const base=`http://127.0.0.1:${owner.port}`;
    const identity=await responseBytes(base+'/api/instance',{},1500,65536);
    if(identity.status!==200||!matchPeer(owner,JSON.parse(identity.bytes.toString('utf8'))))throw Error('Candidate identity changed before shutdown.');
    const stopped=await responseBytes(base+'/api/instance/shutdown',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+owner.controlToken},body:JSON.stringify({reason:'isolated-self-update-verification'})},2000,65536);
    const receipt=JSON.parse(stopped.bytes.toString('utf8'));
    if(stopped.status!==200||receipt.ok!==true||receipt.instanceId!==owner.instanceId)throw Error('Candidate did not accept its authenticated idle shutdown.');
    const until=Date.now()+5000;
    while((!exited||alive(owner.pid))&&Date.now()<until)await pause(40);
    if(!exited||alive(owner.pid))throw Error('Candidate launcher or server did not exit after authenticated shutdown.');
    return true;
  }
  try{
    await writeFile(path.join(home,'verification-owner.json'),JSON.stringify({verificationId:randomUUID(),startedAt,expectedBuildId})+'\n',{flag:'wx'});
    const env=isolatedEnvironment(home);
    for(const folder of [env.HOME,env.APPDATA,env.LOCALAPPDATA,env.TEMP])await mkdir(folder,{recursive:true});
    child=spawn(executable,args,{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    child.once('error',error=>{spawnError=error;exited=true;});
    child.once('exit',(code,kind)=>{exited=true;exitCode=code;signal=kind;});
    for(const name of ['stdout','stderr'])child[name].on('data',chunk=>{logs[name]=(logs[name]+chunk.toString()).slice(-logLimit);});
    let ready=false;
    while(Date.now()<deadline){
      if(spawnError)throw Error('Candidate could not be launched: '+spawnError.message);
      if(exited)throw Error(`Candidate exited before becoming ready (exit ${exitCode}, signal ${signal||'none'}).`);
      const saved=await readOwner();
      if(saved){
        // Retain an owned record for bounded cleanup even if its build is wrong.
        owner=saved;
        let response;
        try{response=await responseBytes(`http://127.0.0.1:${saved.port}/api/instance`,{},remaining(),65536);}catch{await pause(50);continue;}
        if(response.status===200){
          const peer=JSON.parse(response.bytes.toString('utf8'));
          if(!matchPeer(saved,peer))throw Error('Candidate identity endpoint disagrees with its isolated instance record.');
          if(peer.buildId!==expectedBuildId)throw Error('Candidate started a different build than the approved executable.');
          if(peer.status==='ready'){ready=true;break;}
        }
      }
      await pause(50);
    }
    if(!ready)throw Error('Candidate did not become ready before the verification deadline.');
    checks.push('Actual candidate launcher and server identities, isolated workspace, approved build and ready status verified.');
    for(const entry of runtimeTools){
      if(Date.now()>=deadline)throw Error('Candidate runtime tool checks exceeded the verification deadline.');
      const parts=['.vanta-runtime','run-'+expectedBuildId,...entry.path.split('/')];let filename=home;
      for(const [index,part] of parts.entries()){
        filename=path.join(filename,part);const info=await lstat(filename).catch(error=>{if(error.code==='ENOENT')throw Error('Candidate runtime tool is missing: '+entry.path+'.');throw error;});
        if(info.isSymbolicLink()||(index===parts.length-1?!info.isFile():!info.isDirectory()))throw Error('Candidate runtime tool is not a confined regular file: '+entry.path+'.');
      }
      if(hash(await readFile(filename))!==entry.sha256.toLowerCase())throw Error('Candidate runtime tool does not match the approved source: '+entry.path+'.');
      report.runtimeToolFilesVerified++;
    }
    if(runtimeTools.length)checks.push(`Embedded runtime tools: ${runtimeTools.length} regular files matched approved SHA-256 hashes.`);
    for(const file of SELF_UPDATE_PUBLIC_FILES){
      if(Date.now()>=deadline)throw Error('Candidate public asset checks exceeded the verification deadline.');
      const route=file==='public/index.html'?'/':'/'+file.slice('public/'.length);
      const response=await responseBytes(`http://127.0.0.1:${owner.port}${route}`,{},remaining());
      if(response.status!==200)throw Error(`Candidate ${route} returned HTTP ${response.status}.`);
      if(hash(response.bytes)!==sourceHashes.get(file))throw Error('Candidate public asset does not match the approved source: '+file+'.');
      if(file==='public/index.html'&&!/<title\b[^>]*>\s*[^<\s][^<]*<\/title>/i.test(response.bytes.toString('utf8')))throw Error('Candidate dashboard has no nonempty document title.');
      checks.push(file+': HTTP 200 and approved SHA-256 verified.');
    }
    if(!await stopGracefully())throw Error('Candidate ownership was unavailable for authenticated shutdown.');
    checks.push('Authenticated idle shutdown acknowledged; candidate launcher and server exited.');
    report.passed=true;
  }catch(error){failure=error;}
  finally{
    if(child&&(!exited||owner&&alive(owner.pid))){
      if(owner)try{await stopGracefully();}catch{/* Cleanup never turns a failed check into a pass. */}
      if(!exited){child.kill();const until=Date.now()+5000;while((!exited||owner&&alive(owner.pid))&&Date.now()<until)await pause(40);}
      if(!exited||owner&&alive(owner.pid)){failure??=Error('Candidate cleanup did not finish before its bounded deadline.');report.passed=false;}
    }
    report.endedAt=new Date().toISOString();report.exitCode=exitCode;report.exitSignal=signal;
    if(failure)report.error=clean(failure.message);
    report.logs={stdout:path.join(home,'verification-stdout.log'),stderr:path.join(home,'verification-stderr.log')};
    await writeFile(report.logs.stdout,clean(logs.stdout));await writeFile(report.logs.stderr,clean(logs.stderr));
    await writeFile(path.join(home,'verification-report.json'),JSON.stringify(report,null,2)+'\n');
  }
  if(failure){const error=Error('Candidate runtime verification failed: '+report.error);error.code='SELF_UPDATE_VERIFICATION_FAILED';error.verification=report;throw error;}
  return report;
}
