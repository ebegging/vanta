import path from 'node:path';
import {lstat,readFile,open,rename,rm,realpath} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {decodeRuntimePack,readRuntimeRepairRequest,sourceCacheReady} from './unified-bootstrap.mjs';
import {runSetupProcess,setupError,scrubSetup} from './integration-setup-platform.mjs';

const samePath=(left,right)=>process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
async function runtimeIdentity(ctx){
 const home=await realpath(ctx.home),cache=path.join(home,'.vanta-runtime'),runtime=ctx.coreRuntimeRoot||process.env.VANTA_RUNTIME_ROOT;
 if(!runtime)throw setupError('SETUP_CORE_SOURCE_MODE','This source launch has no bundled runtime to repair. Start the installed Vanta executable to repair its bundled tools.');
 const folder=path.resolve(runtime),marker=path.join(folder,'.ready');
 for(const target of [cache,folder,marker]){const info=await lstat(target);if(info.isSymbolicLink()||(target===marker?!info.isFile()||info.size!==64:!info.isDirectory()))throw setupError('SETUP_CORE_PROVENANCE','The core runtime uses an unexpected file or directory link.');}
 const hash=await readFile(marker,'utf8');
 if(!/^[a-f0-9]{64}$/.test(hash)||!samePath(folder,path.join(cache,'runtime-'+hash.slice(0,20)))||(ctx.runtimeSha256||process.env.VANTA_RUNTIME_SHA256)&&(ctx.runtimeSha256||process.env.VANTA_RUNTIME_SHA256)!==hash)throw setupError('SETUP_CORE_PROVENANCE','The active runtime identity does not match its versioned cache. Relaunch the installed executable for startup recovery.');
 const pack=path.join(cache,'runtime-'+hash.slice(0,20)+'.pack.gz'),configured=ctx.runtimePack||process.env.VANTA_RUNTIME_PACK;
 if(configured&&!samePath(path.resolve(configured),pack))throw setupError('SETUP_CORE_PROVENANCE','The bundled runtime archive is not the active versioned archive.');
 return {home,cache,folder,hash,pack,repairFile:path.join(cache,'repair-runtime.json')};
}

export async function inspectCore(ctx){
 try{
  const identity=await runtimeIdentity(ctx),pending=await readRuntimeRepairRequest(identity.repairFile,identity.hash);
  if(pending&&!ctx.ignorePending)return {status:'restart_required',managed:true,canInstall:false,canRepair:true,detail:'A verified runtime repair is queued. Finish active work, close Vanta, and launch the installed executable again.'};
  const runner=ctx.run||ctx.platform?.run||((command,args,options)=>runSetupProcess(command,args,{...options,signal:ctx.signal,emit:ctx.emit}));
  const checks=[['Node',ctx.nodeBinary||path.join(identity.folder,'node.exe'),['--version']],['npm',ctx.nodeBinary||path.join(identity.folder,'node.exe'),[ctx.npmCli||path.join(identity.folder,'node_modules/npm/bin/npm-cli.js'),'--version']],['browser',ctx.browserPath||path.join(identity.folder,'browser/chrome-win/headless_shell.exe'),['--version']]];
  const results=await Promise.allSettled(checks.map(async([label,command,args])=>{const result=await runner(command,args,{label:'Verify core '+label,timeoutMs:15000});if(result.code!==0||!String(result.stdout||result.stderr||'').trim())throw Error(label+' did not report its version.');return label+' launch verified.';}));
  const uncertain=results.find(item=>item.status==='rejected'&&item.reason?.cleanupUncertain);if(uncertain)throw uncertain.reason;
  const failures=results.flatMap((item,index)=>item.status==='rejected'?[checks[index][0]+': '+scrubSetup(item.reason?.message)]:[]);
  if(failures.length)return {status:'failed',managed:true,canInstall:false,canRepair:true,detail:failures.join(' ')};
  return {status:'ready',managed:true,canInstall:false,canRepair:true,detail:'Node, npm, and browser launch verified. Repair additionally verifies every bundled file.',checks:results.map(item=>item.value)};
 }catch(error){if(error.cleanupUncertain)throw error;return {status:'failed',managed:true,canInstall:false,canRepair:true,detail:scrubSetup(error.message),code:error.code||'SETUP_CORE_PROBE'};}
}

export async function installCore(id,ctx){
 if(id!=='core')throw setupError('SETUP_COMPONENT','Choose the bundled core runtime.');
 ctx.signal?.throwIfAborted();const identity=await runtimeIdentity(ctx),existing=await readRuntimeRepairRequest(identity.repairFile,identity.hash);
 const info=await lstat(identity.pack);if(!info.isFile()||info.isSymbolicLink())throw setupError('SETUP_CORE_ARCHIVE','The runtime archive is not a regular file.');
 ctx.emit?.({type:'status',message:'Verifying the bundled runtime archive and every installed file.'});
 const {manifest}=decodeRuntimePack(await readFile(identity.pack),identity.hash);ctx.signal?.throwIfAborted();
 const healthy=await sourceCacheReady(identity.folder,identity.hash,manifest.files,{verifyFiles:true});ctx.signal?.throwIfAborted();
 if(healthy){
  const state=await inspectCore({...ctx,coreRuntimeRoot:identity.folder,ignorePending:true});
  if(state.status==='failed')throw setupError('SETUP_CORE_LAUNCH','Bundled file hashes are intact, but a launch check failed. Reinstalling identical files would not fix it: '+state.detail);
  if(existing){const current=await readRuntimeRepairRequest(identity.repairFile,identity.hash);if(current?.raw!==existing.raw)throw setupError('RUNTIME_REPAIR_CHANGED','The runtime repair request changed; it was preserved.');await rm(identity.repairFile);}
  return {status:'installed',detail:'Every bundled runtime file matches its verified archive. No replacement was necessary.',checks:['Runtime archive checksum verified.','All '+manifest.files.length+' bundled file hashes verified.']};
 }
 if(!existing){
  const temporary=identity.repairFile+'.'+randomUUID()+'.tmp',file=await open(temporary,'wx');let saved=false;
  try{await file.writeFile(JSON.stringify({version:1,runtimeSha256:identity.hash,requestedAt:new Date().toISOString()}));await file.sync();await file.close();ctx.signal?.throwIfAborted();await rename(temporary,identity.repairFile);saved=true;}
  finally{await file.close().catch(()=>{});if(!saved)await rm(temporary,{force:true});}
 }
 return {status:'restart_required',detail:'A damaged bundled runtime was found. Verified repair is queued for the next launch. Finish current work, close Vanta, then launch the installed executable; the damaged cache will be preserved for recovery.',checks:['Runtime archive checksum verified.','Installed runtime differs from the verified archive.','Repair queued; active files were not moved or replaced.']};
}
