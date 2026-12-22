import path from 'node:path';
import {mkdir,readFile,rename,lstat,realpath,open,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';

// Digests obtained from the official release metadata, not from downloaded executables.
export const SETUP_ARTIFACTS=Object.freeze({
 uv:{version:'0.14.0',url:'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip',filename:'uv-0.14.0-win-x64.zip',sha256:'4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f',maxBytes:25000000},
 node:{version:'24.24.0',url:'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip',filename:'node-v24.24.0-win-x64.zip',sha256:'97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',maxBytes:100000000}
});
export const SETUP_PYTHON_VERSION='3.12.16';
export const setupError=(code,message,extra={})=>Object.assign(new Error(message),{code,...extra});
export const scrubSetup=value=>String(value||'').replace(/\bBearer\s+[^\s"',;]+/gi,'Bearer [redacted]').replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}/g,'[redacted]').replace(/((?:password|token|api[_-]?key|secret)\s*[=:]\s*)[^\s,;]+/gi,'$1[redacted]').replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[redacted]@');
export function setupEnvironment(extra={}){
 const env={};for(const [name,value] of Object.entries(process.env))if(/^(?:path|systemroot|windir|comspec|pathext|systemdrive|programfiles(?:\(x86\))?|programw6432|programdata|userprofile|appdata|localappdata|temp|tmp)$/i.test(name))env[name]=value;
 return {...env,DO_NOT_TRACK:'1',UV_NO_MODIFY_PATH:'1',UV_NO_PROGRESS:'1',PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',PIP_DISABLE_PIP_VERSION_CHECK:'1',...extra};
}
async function terminateOwned(child,{platform,spawnProcess}){
 if(child.exitCode!==null||child.signalCode)return;
 if(platform==='win32'){
  const killer=spawnProcess(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Process-tree cleanup did not return.')),10000);killer.once('error',e=>{clearTimeout(timer);reject(e);});killer.once('close',code=>{clearTimeout(timer);code===0?resolve():reject(Error('Process-tree cleanup returned '+code+'.'));});});
 }else{try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}
}
export async function runSetupProcess(command,args=[],{cwd,env={},label=path.basename(command),signal,timeoutMs=1800000,maxOutputBytes=128000,emit=()=>{},spawnProcess=spawn,platform=process.platform,terminate=terminateOwned}={}){
 signal?.throwIfAborted();if(typeof command!=='string'||!Array.isArray(args)||args.some(value=>typeof value!=='string'))throw setupError('SETUP_COMMAND','Invalid installer command.');
 let stdout='',stderr='',aborted=null,notifyAbort,timer,child;
 const emitSafe=event=>{try{emit(event);}catch{}};
 const abortSignal=new Promise(resolve=>notifyAbort=resolve);
 const abort=reason=>{if(!aborted){aborted=reason;notifyAbort();}};
 const onAbort=()=>abort(setupError('SETUP_CANCELLED','Setup was cancelled.'));
 child=spawnProcess(command,args,{cwd,env:setupEnvironment(env),shell:false,windowsHide:true,detached:platform!=='win32',stdio:['ignore','pipe','pipe']});
 const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('spawn',()=>emitSafe({type:'process-start',pid:child.pid,label}));child.once('close',(code,kind)=>{emitSafe({type:'process-end',pid:child.pid,label});resolve({code,signal:kind});});});
 for(const stream of ['stdout','stderr'])child[stream]?.on('data',chunk=>{const text=scrubSetup(chunk.toString());if(stream==='stdout')stdout=(stdout+text).slice(-maxOutputBytes);else stderr=(stderr+text).slice(-maxOutputBytes);emitSafe({type:'output',message:text.slice(-4000),label});});
 signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)onAbort();
 timer=setTimeout(()=>abort(setupError('SETUP_PROCESS_TIMEOUT',label+' exceeded its installation time allowance.')),timeoutMs);
 const stopping=abortSignal.then(async()=>{
  try{await terminate(child,{platform,spawnProcess});let exitTimer;try{await Promise.race([closed,new Promise((resolve,reject)=>{exitTimer=setTimeout(()=>reject(Error('The owned installer did not exit.')),10000);})]);}finally{clearTimeout(exitTimer);}}
  catch(error){throw setupError('SETUP_CLEANUP_UNCERTAIN','Could not confirm installer cleanup: '+scrubSetup(error.message),{cleanupUncertain:true,ownedPid:child.pid});}
  throw aborted;
 });
 try{
  const result=await Promise.race([closed,stopping]);if(aborted)await stopping;
  if(result.code!==0)throw setupError('SETUP_PROCESS_FAILED',label+' failed (exit '+result.code+'): '+scrubSetup(stderr||stdout||'No diagnostic output.'),{exitCode:result.code});
  return {...result,stdout,stderr};
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
}
const allowedHosts=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','nodejs.org','codeload.github.com']);
function approvedURL(value){const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||!allowedHosts.has(url.hostname))throw setupError('SETUP_DOWNLOAD_ORIGIN','The installer download is not from a supported official origin.');return url;}
export async function downloadSetupArtifact(spec,destination,{fetcher=globalThis.fetch,signal,emit=()=>{}}={}){
 if(!/^[a-f0-9]{64}$/.test(spec.sha256||'')||!Number.isSafeInteger(spec.maxBytes)||spec.maxBytes<1)throw setupError('SETUP_DOWNLOAD_METADATA','A pinned checksum and size allowance are required.');
 let url=approvedURL(spec.url),response;const combined=signal?AbortSignal.any([signal,AbortSignal.timeout(600000)]):AbortSignal.timeout(600000);
 for(let hop=0;hop<6;hop++){
  response=await fetcher(url,{redirect:'manual',signal:combined,headers:{'User-Agent':'Vanta-Setup','Accept':'application/octet-stream'}});
  if([301,302,303,307,308].includes(response.status)){const location=response.headers.get('location');await response.body?.cancel();if(!location)throw setupError('SETUP_DOWNLOAD_REDIRECT','Installer redirect is missing its target.');url=approvedURL(new URL(location,url));continue;}break;
 }
 if(!response?.ok)throw setupError('SETUP_DOWNLOAD_HTTP','Installer download returned HTTP '+response?.status+'.');
 if(Number(response.headers.get('content-length'))>spec.maxBytes){await response.body?.cancel();throw setupError('SETUP_DOWNLOAD_SIZE','Installer exceeds its expected download size.');}
 const temporary=destination+'.'+randomUUID()+'.partial',file=await open(temporary,'wx'),hash=createHash('sha256');let total=0,last=0,verified=false;
 try{
  for await(const chunk of response.body){combined.throwIfAborted();total+=chunk.length;if(total>spec.maxBytes)throw setupError('SETUP_DOWNLOAD_SIZE','Installer exceeds its expected download size.');hash.update(chunk);await file.write(chunk);if(Date.now()-last>1000){emit({type:'download',message:'Downloaded '+Math.ceil(total/1048576)+' MB.',bytes:total});last=Date.now();}}
  await file.sync();if(hash.digest('hex')!==spec.sha256)throw setupError('SETUP_CHECKSUM','Installer checksum did not match the reviewed release. Nothing was executed.');verified=true;
 }finally{await file.close();if(!verified)await rm(temporary,{force:true});}
 await rename(temporary,destination);return destination;
}
const extractionScript=String.raw`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archiveRoot=[IO.Path]::GetFullPath($env:VANTA_SETUP_DESTINATION)
$archive=[IO.Compression.ZipFile]::OpenRead($env:VANTA_SETUP_ARCHIVE)
try {
 $total=0L
 foreach($entry in $archive.Entries) {
  $target=[IO.Path]::GetFullPath([IO.Path]::Combine($archiveRoot,$entry.FullName))
  if (-not $target.StartsWith($archiveRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Archive entry leaves its destination.' }
  if ((($entry.ExternalAttributes -shr 16) -band 61440) -eq 40960) { throw 'Archive links are not supported.' }
  $total+=$entry.Length
  if($total -gt 2147483648) { throw 'Archive expansion exceeds the installation budget.' }
 }
} finally { $archive.Dispose() }
[IO.Compression.ZipFile]::ExtractToDirectory($env:VANTA_SETUP_ARCHIVE,$archiveRoot)
`;
export function createSetupPlatform(ctx){
 const {runtimeRoot,sourceRoot,signal,emit=()=>{}}=ctx;
 if(!path.isAbsolute(runtimeRoot||''))throw setupError('SETUP_RUNTIME_ROOT','Choose an absolute runtime folder.');
 let rootPromise;const rootReady=()=>rootPromise||=(async()=>{await mkdir(runtimeRoot,{recursive:true});if((await lstat(runtimeRoot)).isSymbolicLink())throw setupError('SETUP_RUNTIME_ROOT','Use the actual runtime folder rather than a link.');return realpath(runtimeRoot);})();
 const run=async(command,args,options={})=>{
  const settings={...options,signal:options.signal||signal,emit};
  const result=ctx.run?await ctx.run(command,args,settings):await runSetupProcess(command,args,settings);
  if(result?.code!==0)throw setupError('SETUP_PROCESS_FAILED',(options.label||path.basename(command))+' failed (exit '+result?.code+'): '+scrubSetup(result?.stderr||result?.stdout||'No output.'));
  return result;
 };
 async function directory(...parts){const root=await rootReady();let current=root;for(const part of parts){if(!/^[\w.-]+$/.test(part)||part==='.'||part==='..')throw setupError('SETUP_PATH','Invalid managed directory.');current=path.join(current,part);await mkdir(current,{recursive:true});const relative=path.relative(root,await realpath(current));if((await lstat(current)).isSymbolicLink()||relative.startsWith('..')||path.isAbsolute(relative))throw setupError('SETUP_PATH','Managed runtime paths must not redirect.');}return current;}
 async function createGeneration(component){if(!/^[a-z][a-z0-9-]+$/.test(component))throw setupError('SETUP_COMPONENT','Invalid component.');return directory('generations',component+'-'+randomUUID());}
 async function download(spec){if(!/^[\w.-]+$/.test(spec.filename||''))throw setupError('SETUP_DOWNLOAD_METADATA','Invalid download filename.');const folder=await directory('downloads'),target=path.join(folder,spec.filename);const info=await lstat(target).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(info){if(!info.isFile()||info.isSymbolicLink())throw setupError('SETUP_DOWNLOAD_METADATA','Download cache is not a regular file.');if(info.size<=spec.maxBytes&&createHash('sha256').update(await readFile(target)).digest('hex')===spec.sha256)return target;await rename(target,target+'.invalid-'+randomUUID());}return (ctx.download||downloadSetupArtifact)(spec,target,{signal,emit});}
 async function extractZip(archive,destination){if(ctx.extractZip)return ctx.extractZip(archive,destination);return run(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',extractionScript],{cwd:destination,env:{VANTA_SETUP_ARCHIVE:archive,VANTA_SETUP_DESTINATION:destination},label:'Extract verified runtime'});}
 let uvPromise,nodePromise,pythonPromise;
 function ensureUv(){return uvPromise||=(async()=>{const folder=await createGeneration('uv'),archive=await download(SETUP_ARTIFACTS.uv);await extractZip(archive,folder);const executable=path.join(folder,'uv.exe'),probe=await run(executable,['--version'],{label:'Verify uv'});if(probe.stdout.trim().split(/\s+/).slice(0,2).join(' ')!=='uv '+SETUP_ARTIFACTS.uv.version)throw setupError('SETUP_UV_VERSION','Downloaded uv version differs from the reviewed version.');return executable;})();}
 function ensureNode(){return nodePromise||=(async()=>{
  if(ctx.nodeBinary&&ctx.npmCli&&path.isAbsolute(ctx.nodeBinary)&&path.isAbsolute(ctx.npmCli)&&(await lstat(ctx.npmCli).catch(()=>null))?.isFile()){
   try{const version=await run(ctx.nodeBinary,['--version'],{label:'Check bundled Node'});if(/^v(?:24|25|26)\./.test(version.stdout.trim())){await run(ctx.nodeBinary,[ctx.npmCli,'--version'],{label:'Check bundled npm'});return {executable:ctx.nodeBinary,npmCli:ctx.npmCli};}}catch(error){signal?.throwIfAborted();if(error.cleanupUncertain)throw error;emit({type:'status',message:'Bundled Node is unavailable; installing the reviewed standalone runtime.'});}
  }
  const folder=await createGeneration('node'),archive=await download(SETUP_ARTIFACTS.node);await extractZip(archive,folder);const base=path.join(folder,'node-v'+SETUP_ARTIFACTS.node.version+'-win-x64'),executable=path.join(base,'node.exe'),npmCli=path.join(base,'node_modules/npm/bin/npm-cli.js');const probe=await run(executable,['--version'],{label:'Verify Node'});if(probe.stdout.trim()!=='v'+SETUP_ARTIFACTS.node.version)throw setupError('SETUP_NODE_VERSION','Downloaded Node version differs from the reviewed version.');return {executable,npmCli};
 })();}
 async function pythonEnvironment(){return {UV_PYTHON_INSTALL_DIR:await directory('python'),UV_CACHE_DIR:await directory('package-cache'),TEMP:await directory('temp'),TMP:await directory('temp'),UV_NO_CONFIG:'1',UV_PYTHON_INSTALL_BIN:'0'};}
 function ensurePython(){return pythonPromise||=(async()=>{const uv=await ensureUv(),env=await pythonEnvironment();await run(uv,['python','install',SETUP_PYTHON_VERSION,'--no-bin'],{env,label:'Install managed Python '+SETUP_PYTHON_VERSION});const result=await run(uv,['python','find','--managed-python',SETUP_PYTHON_VERSION],{env,label:'Locate managed Python'}),executable=result.stdout.trim();const root=await realpath(env.UV_PYTHON_INSTALL_DIR),actual=await realpath(executable),relative=path.relative(root,actual);if(!path.isAbsolute(executable)||relative.startsWith('..')||path.isAbsolute(relative))throw setupError('SETUP_PYTHON_PATH','Managed Python was not installed in the chosen runtime folder.');const version=await run(actual,['-I','--version'],{label:'Verify Python'});if(version.stdout.trim()!=='Python '+SETUP_PYTHON_VERSION)throw setupError('SETUP_PYTHON_VERSION','Managed Python version differs from the reviewed version.');return actual;})();}
 async function installPythonEnvironment(requirements,folder){const uv=await ensureUv(),python=await ensurePython(),env=await pythonEnvironment();await run(uv,['venv','--python',python,path.join(folder,'venv')],{cwd:folder,env,label:'Create isolated Python environment'});const executable=path.join(folder,'venv/Scripts/python.exe');await run(uv,['pip','install','--python',executable,'--requirement',requirements,'--index-url','https://pypi.org/simple'],{cwd:folder,env,label:'Install pinned Python dependencies'});await run(uv,['pip','check','--python',executable],{cwd:folder,env,label:'Check Python dependencies'});return executable;}
 return {run,download,extractZip,ensureUv,ensureNode,ensurePython,installPythonEnvironment,createGeneration,directory,sourceRoot};
}
