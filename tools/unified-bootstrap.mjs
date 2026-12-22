import {getAsset,isSea} from 'node:sea';
import {mkdir,readFile,writeFile,rename,rm,stat,readdir,lstat,realpath,open} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createServer,createConnection} from 'node:net';
const run=promisify(execFile),sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function safeFile(base,relative){
  if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.split('/').some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw Error('Invalid embedded path.');
  const target=path.resolve(base,...relative.split('/'));
  if(!target.startsWith(path.resolve(base)+path.sep))throw Error('Embedded path escapes its destination.');
  return target;
}
async function ready(folder,id){try{const directory=await lstat(folder),marker=await lstat(path.join(folder,'.ready'));return directory.isDirectory()&&!directory.isSymbolicLink()&&marker.isFile()&&!marker.isSymbolicLink()&&marker.size===Buffer.byteLength(id)&&(await readFile(path.join(folder,'.ready'),'utf8'))===id;}catch{return false;}}
export async function sourceCacheReady(folder,id,files,{verifyFiles=false}={}){
  if(!await ready(folder,id))return false;
  // Exported source is intentionally editable for --rebuild. Execution copies
  // opt in to checking every expected small source asset before they are reused.
  if(!verifyFiles)return true;
  if(!Array.isArray(files)||!files.length)return false;
  try{
    for(const file of files){
      if(!/^[a-f0-9]{64}$/.test(file.sha256||''))return false;
      const target=safeFile(folder,file.path);let current=folder;
      for(const segment of file.path.split('/')){current=path.join(current,segment);const info=await lstat(current);if(info.isSymbolicLink()||current!==target&&!info.isDirectory()||current===target&&!info.isFile())return false;}
      if(sha(await readFile(target))!==file.sha256)return false;
    }
    return true;
  }catch{return false;}
}
async function writeReady(folder,id){
  const temporary=path.join(folder,'.ready.'+randomUUID()+'.tmp'),handle=await open(temporary,'wx');
  try{await handle.writeFile(id,'utf8');await handle.sync();}finally{await handle.close();}
  await rename(temporary,path.join(folder,'.ready'));
}
function ownedAddress(prefix,key){return process.platform==='win32'?{path:'\\\\.\\pipe\\'+prefix+key}:process.platform==='linux'?{path:'\0'+prefix+key}:{host:'127.0.0.1',port:49152+Number.parseInt(key.slice(0,4),16)%16384};}
async function promotionLock(destination){
  const canonical=path.join(await realpath(path.dirname(destination)),path.basename(destination)),key=sha(process.platform==='win32'?canonical.toLowerCase():canonical),server=createServer(socket=>socket.destroy());server.unref();
  const error=await new Promise(resolve=>{server.once('error',resolve);server.listen(ownedAddress('vanta-extract-',key),()=>resolve(null));});
  if(error){if(['EADDRINUSE','EACCES'].includes(error.code))return null;throw error;}
  return ()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
}
async function workspaceCacheInUse(destination){
  const cache=path.dirname(destination);if(path.basename(cache)!=='.vanta-runtime')return false;
  const home=await realpath(path.dirname(cache)),key=sha(process.platform==='win32'?home.toLowerCase():home);
  // The live server owns this OS mutex even if its on-disk instance record was
  // damaged. Never relocate a cache while that workspace is running.
  return await new Promise(resolve=>{const socket=createConnection(ownedAddress('vanta-workspace-',key));let done=false;const finish=value=>{if(done)return;done=true;socket.destroy();resolve(value);};socket.setTimeout(700,()=>finish(true));socket.once('connect',()=>finish(true));socket.once('error',error=>finish(!['ENOENT','ECONNREFUSED'].includes(error.code)));});
}
const sharingError=error=>['EPERM','EACCES','EBUSY','EEXIST','ENOTEMPTY'].includes(error.code);
export async function promoteExtraction(temporary,destination,id,{move=rename,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),attempts=40,isReady=ready,onQuarantine=folder=>console.warn('Preserved an invalid Vanta cache at '+folder)}={}){
  temporary=path.resolve(temporary);destination=path.resolve(destination);
  if(typeof id!=='string'||!id||typeof isReady!=='function'||!Number.isSafeInteger(attempts)||attempts<1||path.dirname(temporary)!==path.dirname(destination)||!path.basename(temporary).startsWith(path.basename(destination)+'.extract-'))throw Error('Invalid verified extraction promotion target.');
  if(!await isReady(temporary,id))throw Object.assign(Error('The extraction is incomplete or its verified files do not match. Its temporary files were preserved at '+temporary+'.'),{code:'CACHE_EXTRACTION_INCOMPLETE',temporary});
  let release=null,quarantine=null;
  for(let attempt=0;attempt<attempts;attempt++){
    release=await promotionLock(destination);if(release)break;
    if(await isReady(destination,id))return {promoted:false,reused:true,destination,quarantine:null};
    if(attempt+1===attempts)throw Object.assign(Error('Another launcher owns cache promotion for '+destination+'. No cache was moved; the verified extraction remains at '+temporary+'. Retry after that launcher finishes.'),{code:'CACHE_PROMOTION_BUSY',temporary,destination});
    await pause(Math.min(1000,100*(attempt+1)));
  }
  try{
    if(await isReady(destination,id))return {promoted:false,reused:true,destination,quarantine:null};
    const info=await lstat(destination).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(info){
      if(!info.isDirectory()||info.isSymbolicLink())throw Object.assign(Error('The cache destination is not a regular directory. Nothing was replaced: '+destination),{code:'CACHE_DESTINATION_UNSAFE',temporary,destination});
      const cache=path.dirname(destination),cacheInfo=await lstat(cache);
      if(path.basename(cache)!=='.vanta-runtime'||!cacheInfo.isDirectory()||cacheInfo.isSymbolicLink()||!/^(?:runtime|source|run)-[a-f0-9]{20}$/.test(path.basename(destination)))throw Object.assign(Error('Automatic recovery is limited to versioned Vanta extraction caches. The existing folder was left untouched: '+destination),{code:'CACHE_RECOVERY_UNTRUSTED',temporary,destination});
      if(await workspaceCacheInUse(destination))throw Object.assign(Error('The existing Vanta workspace is running. Its invalid cache was left in place at '+destination+'; the verified replacement remains at '+temporary+'. Finish the current work and close Vanta before retrying cache recovery.'),{code:'CACHE_RECOVERY_ACTIVE_WORKSPACE',temporary,destination});
      quarantine=destination+'.quarantine-'+randomUUID();
      for(let attempt=0;;attempt++)try{
        // Recheck under the promotion lock immediately before relocation. Every
        // cooperating launcher uses this lock, so a ready winner is retained.
        if(await isReady(destination,id))return {promoted:false,reused:true,destination,quarantine:null};
        await move(destination,quarantine);onQuarantine?.(quarantine);break;
      }catch(error){if(await isReady(destination,id))return {promoted:false,reused:true,destination,quarantine:null};if(!sharingError(error)||attempt+1>=attempts)throw error;await pause(Math.min(1000,100*(attempt+1)));}
    }
    for(let attempt=0;;attempt++)try{await move(temporary,destination);return {promoted:true,reused:false,destination,quarantine};}
    catch(error){if(await isReady(destination,id))return {promoted:false,reused:true,destination,quarantine};if(!sharingError(error)||attempt+1>=attempts)throw error;await pause(Math.min(1000,100*(attempt+1)));}
  }catch(error){
    if(error.code?.startsWith('CACHE_'))throw error;
    throw Object.assign(Error('Vanta cache promotion could not complete: '+error.message+'. The verified extraction was preserved at '+temporary+'.'+(quarantine?' The previous cache was preserved at '+quarantine+'.':' The existing cache was not replaced.')),{code:'CACHE_PROMOTION_FAILED',cause:error,temporary,destination,quarantine});
  }finally{await release();}
}
export const RUNTIME_CRITICAL_FILES=Object.freeze(['node.exe','browser/chrome-win/headless_shell.exe','node_modules/playwright/package.json','node_modules/npm/bin/npm-cli.js','cloudflared.exe']);
export function decodeRuntimePack(packed,hash){
  if(!/^[a-f0-9]{64}$/.test(hash||'')||sha(packed)!==hash)throw Error('The embedded runtime checksum failed.');
  const unpacked=gunzipSync(packed);if(unpacked.length<4)throw Error('Invalid runtime archive.');
  const length=unpacked.readUInt32LE(0);if(length<2||length>unpacked.length-4)throw Error('Invalid runtime manifest length.');
  const manifest=JSON.parse(unpacked.toString('utf8',4,4+length));
  if(manifest.format!=='VANTA_RUNTIME_1'||!Array.isArray(manifest.files)||!manifest.files.length)throw Error('Invalid runtime archive.');
  const paths=new Set();
  for(const file of manifest.files){
    safeFile(path.resolve('.'),file.path);const key=file.path.toLowerCase();
    if(paths.has(key)||!Number.isSafeInteger(file.offset)||file.offset<0||!Number.isSafeInteger(file.size)||file.size<0||!Number.isSafeInteger(4+length+file.offset+file.size)||4+length+file.offset+file.size>unpacked.length||!/^[a-f0-9]{64}$/.test(file.sha256||''))throw Error('Invalid runtime file metadata.');
    paths.add(key);
  }
  if(RUNTIME_CRITICAL_FILES.some(file=>!paths.has(file)))throw Error('Runtime archive is missing a required tool.');
  return {unpacked,length,manifest};
}
export async function readRuntimeRepairRequest(filename,hash){
  let info;try{info=await lstat(filename);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(!info.isFile()||info.isSymbolicLink()||info.size>4096)throw Object.assign(Error('Runtime repair request is not a small regular file; it was preserved.'),{code:'RUNTIME_REPAIR_REQUEST'});
  const raw=await readFile(filename,'utf8');let request;try{request=JSON.parse(raw);}catch{throw Object.assign(Error('Runtime repair request is malformed; it was preserved.'),{code:'RUNTIME_REPAIR_REQUEST'});}
  if(request.version!==1||request.runtimeSha256!==hash||!Number.isFinite(Date.parse(request.requestedAt))||Object.keys(request).some(key=>!['version','runtimeSha256','requestedAt'].includes(key)))throw Object.assign(Error('Runtime repair request does not match this launcher; it was preserved. Launch the version that requested the repair.'),{code:'RUNTIME_REPAIR_MISMATCH'});
  return {request,raw};
}
export async function extractRuntime(destination,hash,{packed=Buffer.from(getAsset('runtime.pack.gz')),repairFile=path.join(path.dirname(destination),'repair-runtime.json')}={}){
  const repair=await readRuntimeRepairRequest(repairFile,hash),{unpacked,length,manifest}=decodeRuntimePack(packed,hash);
  const files=repair?manifest.files:manifest.files.filter(file=>RUNTIME_CRITICAL_FILES.includes(file.path));
  const isReady=(folder,id)=>sourceCacheReady(folder,id,files,{verifyFiles:true});
  const finishRepair=async()=>{if(!repair)return;const current=await readRuntimeRepairRequest(repairFile,hash);if(!current)return;if(current.raw!==repair.raw)throw Object.assign(Error('Runtime repair request changed during verification and was preserved.'),{code:'RUNTIME_REPAIR_CHANGED'});await rm(repairFile,{force:true});};
  if(await isReady(destination,hash)){await finishRepair();return {reused:true,repaired:false};}
  console.log('Preparing verified Vanta browser and development tools…');
  const temporary=destination+'.extract-'+randomUUID();await mkdir(temporary,{recursive:true});let completed=false;
  try{
    for(const file of manifest.files){
      const start=4+length+file.offset,end=start+file.size;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<4+length||end>unpacked.length)throw Error('Invalid embedded file bounds.');
      const bytes=unpacked.subarray(start,end);if(sha(bytes)!==file.sha256)throw Error('Runtime file checksum failed: '+file.path);
      const target=safeFile(temporary,file.path);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes);
    }
    await writeReady(temporary,hash);
    const result=await promoteExtraction(temporary,destination,hash,{isReady});
    if(!await isReady(destination,hash))throw Error('Runtime verification failed after extraction.');
    await finishRepair();completed=true;return {...result,repaired:true};
  }finally{
    if(completed&&temporary.startsWith(destination+'.extract-'))await rm(temporary,{recursive:true,force:true}).catch(()=>{});
  }
}
async function extractSources(destination,buildId,files,{verifyExisting=false}={}){
  const isReady=(folder,id)=>sourceCacheReady(folder,id,files,{verifyFiles:verifyExisting});
  if(await isReady(destination,buildId))return;
  const temporary=destination+'.extract-'+randomUUID();await mkdir(temporary,{recursive:true});let completed=false;
  try{
    for(const file of files){
      const target=safeFile(temporary,file.path),bytes=Buffer.from(getAsset('source/'+file.path));
      if(sha(bytes)!==file.sha256)throw Error('Source checksum failed: '+file.path);
      await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes);
    }
    await writeReady(temporary,buildId);
    await promoteExtraction(temporary,destination,buildId,{isReady});completed=true;
  }finally{
    if(completed&&temporary.startsWith(destination+'.extract-'))await rm(temporary,{recursive:true,force:true}).catch(()=>{});
  }
}
async function materializeRuntimePack(cache,manifest){
  const target=path.join(cache,'runtime-'+manifest.runtimeSha256.slice(0,20)+'.pack.gz');
  if(!await stat(target).catch(()=>null)){
    const bytes=Buffer.from(getAsset('runtime.pack.gz'));
    if(sha(bytes)!==manifest.runtimeSha256)throw Error('The embedded runtime checksum failed.');
    const temporary=target+'.'+randomUUID()+'.tmp';await writeFile(temporary,bytes);
    try{await rename(temporary,target);}catch(error){if(!await stat(target).catch(()=>null))throw error;await rm(temporary,{force:true}).catch(()=>{});}
  }
  return target;
}
export async function handOffApprovedUpdate(home,manifest,runRoot){
  const pendingFile=path.join(home,'.vanta-runtime','updates','pending.json');
  let pending;
  try{const info=await stat(pendingFile);if(info.size>65536)throw Error('Update metadata is too large.');pending=JSON.parse(await readFile(pendingFile,'utf8'));}
  catch(error){if(error.code!=='ENOENT')console.error('The approved update could not be read:',error.message);return false;}
  if(pending?.recoveryBlocked?.code==='installed-target-provenance')throw Error('Startup is blocked because the installed approved update or its recovery record could not be verified. Restore the verified previous executable through update recovery, or repair the recovery evidence and rerun the updater. A new approved update can replace this blocked update. Recovery files: '+path.join(home,'.vanta-runtime','updates',pending.updateId));
  if(!['pending','applying'].includes(pending?.status))return false;
  // The updater deliberately starts the verified replacement once. A fresh
  // manual launch has no handoff marker and can recover an interrupted update.
  if(process.env.VANTA_UPDATE_HANDOFF_ID===pending.updateId&&manifest.buildId===pending.toBuildId)return false;
  const helper=path.join(runRoot,'tools','apply-approved-update.mjs');
  const child=spawn(process.env.VANTA_NODE_BINARY,[helper,'--home',home,'--launcher-path',process.execPath,'--launcher-pid',String(process.pid),'--build-id',manifest.buildId],{cwd:home,env:process.env,windowsHide:true,detached:true,stdio:['ignore','ignore','ignore','ipc']});
  return await new Promise(resolve=>{
    let settled=false;
    const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);if(child.connected)child.disconnect();child.unref();resolve(value);};
    const timer=setTimeout(()=>{console.error('The update verifier did not respond. Starting the current version.');finish(false);},120000);
    child.once('error',error=>{console.error('The update verifier could not start:',error.message);finish(false);});
    child.once('exit',()=>finish(false));
    child.on('message',message=>{
      if(message?.type==='update-handoff'){console.log(message.message||'Applying the approved Vanta update.');finish(true);}
      else if(message?.type==='update-continue'){if(message.error)console.error('Vanta update:',message.error);else if(message.message)console.log(message.message);finish(false);}
    });
  });
}

async function main(){
  if(!isSea())throw Error('Start server.mjs for source mode, or build the unified executable first.');
  const manifest=JSON.parse(getAsset('source-manifest.json','utf8'));
  const home=process.env.VANTA_HOME?path.resolve(process.env.VANTA_HOME):path.dirname(process.execPath);
  const cache=path.join(home,'.vanta-runtime'),runtime=path.join(cache,'runtime-'+manifest.runtimeSha256.slice(0,20)),source=path.join(cache,'source-'+manifest.buildId);
  await mkdir(cache,{recursive:true});await extractRuntime(runtime,manifest.runtimeSha256);
  await extractSources(source,manifest.buildId,manifest.sources);
  process.env.VANTA_HOME=home;process.env.VANTA_SOURCE_ROOT=source;process.env.VANTA_RUNTIME_ROOT=runtime;process.env.VANTA_BUILD_ID=manifest.buildId;
  process.env.VANTA_NODE_BINARY=path.join(runtime,'node.exe');process.env.VANTA_NPM_CLI=path.join(runtime,'node_modules','npm','bin','npm-cli.js');
  process.env.VANTA_BROWSER_WORKER=path.join(source,'tools','browser-worker.mjs');
  process.env.VANTA_DESKTOP_WORKER=path.join(source,'tools','desktop-worker.py');
  process.env.VANTA_CHROMIUM_EXECUTABLE=path.join(runtime,'browser','chrome-win','headless_shell.exe');
  process.env.PATH=runtime+path.delimiter+(process.env.PATH||'');
  if(process.argv.includes('--diagnostics')){
    const checks={};for(const [name,file] of Object.entries({node:process.env.VANTA_NODE_BINARY,npm:process.env.VANTA_NPM_CLI,chromium:process.env.VANTA_CHROMIUM_EXECUTABLE,cloudflared:path.join(runtime,'cloudflared.exe')}))checks[name]=(await stat(file)).isFile();
    console.log(JSON.stringify({name:manifest.name,buildId:manifest.buildId,runtimeSha256:manifest.runtimeSha256,sources:manifest.sources,home,source,runtime,checks}));return;
  }
  if(process.argv.includes('--rebuild')){
    // Prefer a complete editable source folder beside the EXE when it has been
    // updated. Agent Teams can also edit the exported embedded source folder.
    const explicit=process.argv.find(arg=>arg.startsWith('--rebuild-source='))?.slice(17);
    const required=['server.mjs','public/index.html','public/app.js','public/styles.css','tools/build-unified.mjs','tools/unified-bootstrap.mjs'];
    const complete=async folder=>(await Promise.all(required.map(file=>stat(safeFile(folder,file)).then(info=>info.isFile()).catch(()=>false)))).every(Boolean);
    const changed=async folder=>{
      const changes=[];
      for(const file of manifest.sources){
        const bytes=await readFile(safeFile(folder,file.path)).catch(()=>null);
        if(!bytes||sha(bytes)!==file.sha256)changes.push([file.path,bytes?sha(bytes):null]);
      }
      const known=new Set(manifest.sources.map(file=>file.path));
      async function extras(relative=''){
        for(const entry of await readdir(path.join(folder,relative),{withFileTypes:true}).catch(()=>[])){
          if(['data','projects','imports','preserved','node_modules','.vanta-runtime','.build'].includes(entry.name)||entry.name.startsWith('.'))continue;
          const name=relative?relative+'/'+entry.name:entry.name;
          if(entry.isDirectory())await extras(name);
          else if(entry.isFile()&&!known.has(name)&&/\.(mjs|js|css|html|svg|json|md|txt|cmd|ps1|py|yaml|yml)$|^Modelfile[.]/i.test(entry.name))changes.push([name,sha(await readFile(safeFile(folder,name)))]);
        }
      }
      await extras();
      return changes;
    };
    let rebuildSource=source;
    if(explicit){rebuildSource=path.resolve(explicit);if(!await complete(rebuildSource))throw Error('The selected rebuild source folder is incomplete.');}
    else if(home!==source&&(await stat(path.join(home,'server.mjs')).catch(()=>null))?.isFile()){
      if(!await complete(home))throw Error('Editable source beside the EXE is incomplete. Restore the build tools or choose --rebuild-source="<folder>".');
      const [homeChanges,exportChanges]=await Promise.all([changed(home),changed(source)]);
      if(homeChanges.length&&exportChanges.length){
        const conflicts=[];
        for(const name of new Set([...manifest.sources.map(file=>file.path),...homeChanges.map(([name])=>name),...exportChanges.map(([name])=>name)])){
          const [a,b]=await Promise.all([readFile(safeFile(home,name)).catch(()=>null),readFile(safeFile(source,name)).catch(()=>null)]);
          if((a?sha(a):null)!==(b?sha(b):null))conflicts.push(name);
        }
        if(conflicts.length)throw Error('Both editable source folders have changes. Rebuild with --rebuild-source="<folder>" to choose one. Conflicts: '+conflicts.slice(0,8).join(', '));
      }
      if(homeChanges.length||!exportChanges.length)rebuildSource=home;
    }
    const pack=path.join(cache,'runtime-'+manifest.runtimeSha256.slice(0,20)+'.pack.gz');
    if(!await stat(pack).catch(()=>null))await writeFile(pack,Buffer.from(getAsset('runtime.pack.gz')));
    const updates=path.join(cache,'updates');await mkdir(updates,{recursive:true});
    const output=path.join(updates,'Vanta Unified.exe');
    console.log('Building edited source: '+rebuildSource);
    const result=await run(process.env.VANTA_NODE_BINARY,[path.join(rebuildSource,'tools','build-unified.mjs'),'--node',process.env.VANTA_NODE_BINARY,'--runtime-pack',pack,'--output',output],{windowsHide:true,maxBuffer:2000000});
    console.log(result.stdout);console.log('Staged rebuilt executable: '+output);console.log('Close Vanta, then replace the main Vanta Unified.exe with this staged file.');return;
  }
  if(process.argv.includes('--export-source')){console.log('Editable source: '+source);return;}
  const tool=process.argv.find(arg=>arg.startsWith('--run-tool='))?.slice(11);
  if(tool){
    if(!['launch-self-review.mjs','generate-speculative-launcher.mjs'].includes(tool))throw Error('Unknown bundled tool.');
    const result=await run(process.env.VANTA_NODE_BINARY,[path.join(source,'tools',tool)],{cwd:home,env:process.env,windowsHide:true,maxBuffer:2000000});
    console.log(result.stdout);return;
  }
  // Node SEA's loader only imports built-ins. Run the embedded application with
  // the bundled vanilla Node binary; keep its run copy separate from staged edits.
  const runRoot=path.join(cache,'run-'+manifest.buildId);
  await extractSources(runRoot,manifest.buildId,manifest.sources.filter(file=>file.path==='server.mjs'||file.path.startsWith('public/')||file.path.startsWith('tools/')),{verifyExisting:true});
  process.env.VANTA_RUNNING_EXE=process.execPath;
  process.env.VANTA_LAUNCHER_PID=String(process.pid);
  process.env.VANTA_TRUSTED_BUILD_ROOT=runRoot;
  process.env.VANTA_RUNTIME_PACK=await materializeRuntimePack(cache,manifest);
  process.env.VANTA_RUNTIME_SHA256=manifest.runtimeSha256;
  if(await handOffApprovedUpdate(home,manifest,runRoot))return;
  process.env.VANTA_PUBLIC_ROOT=path.join(runRoot,'public');
  process.env.VANTA_BROWSER_WORKER=path.join(runRoot,'tools','browser-worker.mjs');
  process.env.VANTA_DESKTOP_WORKER=path.join(runRoot,'tools','desktop-worker.py');
  const child=spawn(process.env.VANTA_NODE_BINARY,[path.join(runRoot,'server.mjs')],{cwd:home,env:process.env,windowsHide:true,stdio:['inherit','inherit','inherit','ipc']});
  const stop=()=>{if(child.connected)child.send({type:'vanta-shutdown'});};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  process.once('exit',()=>{if(child.exitCode===null)try{child.kill();}catch{}});
  process.exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code||0));});
}
if(isSea()||(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))))await main().catch(error=>{console.error('Vanta could not start:',error.message);process.exitCode=1;});
