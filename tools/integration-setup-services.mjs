import path from 'node:path';
import net from 'node:net';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,copyFile,lstat,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createSetupPlatform,setupEnvironment,scrubSetup} from './integration-setup-platform.mjs';

export const NOCA_SOURCE=Object.freeze({commit:'1bcba6019da8d70424b801c494d4e33d4993fc68',url:'https://codeload.github.com/NVIDIA/NOCA/zip/1bcba6019da8d70424b801c494d4e33d4993fc68',sha256:'f386a4ef5ebd5c9758ce222a203132eb91a0acc484ee8d39645f5baac3b8f46a',maxBytes:80*1024*1024});
const issue=(message,code='SETUP_SERVICE_CONFIG')=>Object.assign(Error(message),{code});
const manual=(detail,checks=[])=>({status:'manual_step',detail,checks,patches:[]});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const regular=async file=>{const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink())throw issue('Service input is not a regular file: '+path.basename(file));return file;};
const directory=async folder=>{if(!path.isAbsolute(folder||''))throw issue('Service state requires an absolute directory.');const info=await lstat(folder);if(!info.isDirectory()||info.isSymbolicLink())throw issue('Service state must be an ordinary directory.');return folder;};
const json=async file=>JSON.parse(await readFile(await regular(file),'utf8'));
const exists=async file=>{try{await lstat(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
function origin(value){const url=new URL(value);if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw issue('Service requires a plain local HTTP origin.');return url.origin;}
async function copySources(ctx,component,generation,names){for(const name of names){const source=await regular(path.join(ctx.sourceRoot,'tools/integration-workers',component,name));await copyFile(source,path.join(generation,name));}}
async function protect(folder,platform){await mkdir(folder,{recursive:true});await directory(folder);const who=await platform.run('whoami.exe',['/user','/fo','csv','/nh'],{label:'Identify credential owner'});const sid=who.stdout.match(/S-1-5-\d+(?:-\d+)+/)?.[0];if(!sid)throw issue('Could not identify the credential owner.');await platform.run('icacls.exe',[folder,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F'],{label:'Protect local service credentials'});}
async function managedState(ctx,name){
 const folder=path.join(ctx.runtimeRoot,'state',name),marker=path.join(folder,'vanta-managed-state.json');await mkdir(path.dirname(folder),{recursive:true});
 if(!await exists(folder))await mkdir(folder);await directory(folder);
 if(await exists(marker)){const value=await json(marker);if(value.schema!==1||value.component!==name)throw issue('This service state belongs to another setup.');}
 else{if((await readdir(folder)).length)throw issue('The service state folder contains unrecognized existing files.');await writeFile(marker,JSON.stringify({schema:1,component:name})+'\n',{flag:'wx'});}
 return folder;
}
async function fingerprints(files){const values=[];for(const file of files)values.push({file,sha256:await exists(file)?hash(await readFile(await regular(file))):null});return async()=>{for(const item of values){const current=await exists(item.file)?hash(await readFile(await regular(item.file))):null;if(current!==item.sha256)throw issue('Service configuration or credentials changed during setup. Existing settings were retained.','SETUP_SERVICE_CONFLICT');}};}
async function preparedRepair(ctx,name,config){const prepare=ctx.services?.[name==='knowledge'?'prepareKnowledgeRepair':'prepareNocaRepair'];if(!prepare)return manual('Stop the existing '+name+' service through Vanta before repairing its environment.');const result=await prepare(config);if(result===false||result?.success===false)return manual(result?.error||result?.message||'The existing service is not available for repair.');return null;}

async function portAvailable(base){const endpoint=new URL(base),server=net.createServer();await new Promise((resolve,reject)=>{server.once('error',()=>reject(issue('The local service port is occupied. Stop its existing owner before installation.','SETUP_SERVICE_PORT_BUSY')));server.listen(Number(endpoint.port||80),'127.0.0.1',resolve);});await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
export async function verifyKnowledgeSetup(config,ctx,platform){
 await portAvailable(config.baseUrl);ctx.signal?.throwIfAborted();
 const emit=event=>{try{ctx.emit?.(event);}catch{}},label='Verify local knowledge readiness';
 let stderr='',spawnError=null,exited=false;const child=(ctx.spawnProcess||spawn)(config.pythonPath,[config.scriptPath,'--state-root',config.stateRoot],{cwd:config.stateRoot,env:setupEnvironment(),windowsHide:true,shell:false,stdio:['ignore','ignore','pipe']});
 const closed=new Promise(resolve=>{child.once('spawn',()=>emit({type:'process-start',pid:child.pid,label}));child.once('error',error=>{spawnError=error;exited=true;resolve();});child.once('close',()=>{exited=true;emit({type:'process-end',pid:child.pid,label});resolve();});});
 child.stderr?.on('data',chunk=>{stderr=(stderr+scrubSetup(chunk.toString())).slice(-2000);});
 try{
  const deadline=Date.now()+(ctx.startupTimeoutMs||120000);let ready=false;
  while(Date.now()<deadline){ctx.signal?.throwIfAborted();if(exited)throw issue('Knowledge service exited during startup: '+(spawnError?.code||stderr||'no diagnostic output'),'SETUP_SERVICE_START');
   try{const response=await(ctx.fetcher||fetch)(config.baseUrl+'/health',{redirect:'error',signal:ctx.signal?AbortSignal.any([ctx.signal,AbortSignal.timeout(2000)]):AbortSignal.timeout(2000)});ready=response.ok&&(await response.json()).status===true;}catch{}if(ready)break;await wait(500);
  }
  if(!ready)throw issue('Knowledge service did not become healthy before the startup deadline.','SETUP_SERVICE_START');
  await platform.run(ctx.nodeBinary,[path.join(path.dirname(config.scriptPath),'bootstrap-auth.mjs'),'--state-root',config.stateRoot,'--base-url',config.baseUrl],{cwd:config.stateRoot,label:'Verify private local knowledge authentication',timeoutMs:60000});
  if(exited)throw issue('Knowledge service exited before verification completed.');
  return ['Local knowledge service started and authenticated with its private key.'];
 }finally{
  try{
   if(!exited&&child.pid){if(ctx.terminateProcess)await ctx.terminateProcess(child);else if(process.platform==='win32')await promisify(execFile)('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,timeout:10000}).catch(error=>{if(!exited)throw error;});else child.kill('SIGTERM');}
   let timer;try{await Promise.race([closed,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('The owned service did not exit.')),10000);})]);}finally{clearTimeout(timer);}
  }catch{throw Object.assign(issue('Could not confirm that the installer-owned knowledge service stopped.','SETUP_CLEANUP_UNCERTAIN'),{cleanupUncertain:true,ownedPid:child.pid});}
 }
}

async function installKnowledge(ctx,platform){
 const old=ctx.existingConfig;let state,settings,config,unchanged=async()=>{};
 try{
  if(old){state=await directory(old.stateRoot||old.cwd);settings=await json(path.join(state,'runtime.json'));if(settings.version!=='0.14.3'||old.version&&old.version!=='0.14.3')return manual('This knowledge installation uses a different version. Keep its database and use its supported migration procedure.');
   if(path.resolve(old.apiKeyFile||'')!==path.join(state,'credentials/api-key.txt'))return manual('This knowledge installation uses a custom credential layout. Its existing key and configuration were preserved.');
   if(origin(old.baseUrl)!==origin(settings.environment?.WEBUI_URL))return manual('Knowledge runtime and Vanta use different service addresses. Resolve that configuration explicitly.');
   if(path.basename(old.scriptPath||'')!=='run-server.py')return manual('This knowledge installation uses a custom launcher. Its existing launch settings were preserved.');
   await regular(path.join(state,'credentials/admin.json'));const existingKey=(await readFile(await regular(old.apiKeyFile),'utf8')).trim();if(!existingKey||/[\r\n]/.test(existingKey))return manual('Existing knowledge authentication is incomplete. No saved key was replaced.');const blocked=await preparedRepair(ctx,'knowledge',old);if(blocked)return blocked;
   unchanged=await fingerprints([path.join(state,'runtime.json'),path.join(state,'credentials/admin.json'),old.apiKeyFile]);config={...old};
  }else state=await managedState(ctx,'knowledge');
 }catch(error){if(error.cleanupUncertain||ctx.signal?.aborted)throw error;return manual(error.message);}
 const generation=await platform.createGeneration('knowledge');await copySources(ctx,'knowledge',generation,['run-server.py','prepare.mjs','bootstrap-auth.mjs','requirements.lock.txt']);
 const python=await platform.installPythonEnvironment(path.join(generation,'requirements.lock.txt'),generation);
 const probe=await platform.run(python,['-I','-c','import importlib.metadata,json; import open_webui; print(json.dumps({"version":importlib.metadata.version("open-webui")}))'],{cwd:generation,label:'Verify Open WebUI imports'});
 if(JSON.parse(probe.stdout.trim().split(/\r?\n/).at(-1)).version!=='0.14.3')throw issue('Installed Open WebUI version differs from its pinned lock.');
 if(!old){await protect(path.join(state,'credentials'),platform);if(!await exists(path.join(state,'runtime.json')))await platform.run(ctx.nodeBinary,[path.join(generation,'prepare.mjs'),'--state-root',state,...(ctx.knowledgeBaseUrl?['--base-url',origin(ctx.knowledgeBaseUrl)]:[])],{cwd:state,label:'Prepare private local knowledge state'});config=await json(path.join(state,'knowledge-services.json'));settings=await json(path.join(state,'runtime.json'));if(settings.version!=='0.14.3')throw issue('Prepared knowledge state has a different version.');}
 config={...config,pythonPath:python,scriptPath:path.join(generation,'run-server.py'),stateRoot:state,cwd:state};origin(config.baseUrl);
 const checks=['Open WebUI 0.14.3 locked environment installed and imported.'];
 checks.push(...await(ctx.services?.bootstrapKnowledge||verifyKnowledgeSetup)(config,ctx,platform));
 let embedding;try{embedding=ctx.services?.ensureEmbedding?await ctx.services.ensureEmbedding(config,ctx):{ready:false,detail:'Local embedding-model readiness has not been verified.'};}catch(error){if(error.cleanupUncertain||ctx.signal?.aborted)throw error;embedding={ready:false,failed:true,detail:'Local embedding setup still needs attention: '+scrubSetup(error.message)};}checks.push(...(embedding.checks||[]));
 await unchanged();
 return {status:embedding.failed?'manual_step':'installed',patches:[{file:'knowledge-services.json',path:[],value:old?{pythonPath:config.pythonPath,scriptPath:config.scriptPath,stateRoot:state,cwd:state}:config,merge:true}],detail:(old?'Knowledge environment repaired and local authentication verified. Existing documents, credentials, model and service settings were preserved.':'Knowledge installed and local authentication verified.')+(embedding.detail||embedding.message?' '+(embedding.detail||embedding.message):''),checks,requiresStart:true,embedding:{...config.embedding,ready:embedding.ready===true}};
}

async function installNoca(ctx,platform){
 const old=ctx.existingConfig;let state,runtime,source,browser,config,unchanged=async()=>{};
 try{
  if(old){state=await directory(old.stateRoot||old.cwd);runtime=await json(path.join(state,'runtime.json'));source=await directory(runtime.sourceRoot);if(runtime.sourceCommit!==NOCA_SOURCE.commit||old.sourceCommit&&old.sourceCommit!==NOCA_SOURCE.commit)return manual('Existing NOCA source uses a different revision. No runtime or credentials were replaced.');
   await directory(path.join(source,'controllers'));browser=await regular(runtime.environment?.BROWSER_EXECUTABLE_PATH);
   const files=[old.auth?.tokenFile,old.tls?.caFile,old.tls?.certFile,old.tls?.keyFile];if(files.some(file=>!path.isAbsolute(file||'')))return manual('NOCA credentials are incomplete; repair their configuration explicitly.');for(const file of files)await regular(file);
   const keys=['NOCA_SERVICE_AUTH_TOKEN_FILE','NOCA_SERVICE_TLS_CA_FILE','NOCA_SERVICE_TLS_CERT_FILE','NOCA_SERVICE_TLS_KEY_FILE'];if(keys.some((key,index)=>path.resolve(runtime.environment?.[key]||'')!==path.resolve(files[index])))return manual('NOCA client and controller credential paths differ. Existing credentials were preserved.');
   const ports=new Set();for(const name of ['computer','browser','terminal']){const item=old.controllers?.[name];if(!Number.isInteger(item?.port)||item.port<1024||item.port>65535||item.host&&item.host!=='127.0.0.1'||ports.has(item.port))return manual('Existing NOCA controller ports need explicit repair.');ports.add(item.port);
    const args=item.args||[name];if(path.basename(item.path||'')!=='run-controller.py'||args[0]!==name)return manual('Existing NOCA uses a custom controller launcher. Its launch settings were preserved.');
    for(let index=1;index<args.length;index+=2)if(!['--state-root','--port'].includes(args[index])||args[index]==='--state-root'&&path.resolve(args[index+1]||'')!==state||args[index]==='--port'&&Number(args[index+1])!==item.port)return manual('Existing NOCA uses custom controller arguments. Its launch settings were preserved.');
   }
   const blocked=await preparedRepair(ctx,'noca',old);if(blocked)return blocked;unchanged=await fingerprints([path.join(state,'runtime.json'),...new Set(files),path.join(state,'browser-safe.toml')]);config={...old};
  }else{const executable=ctx.browserPath||process.env.VANTA_CHROMIUM_EXECUTABLE;if(!executable)return manual('Install or configure a local Chromium executable before setting up NOCA.');browser=await regular(executable);state=await managedState(ctx,'noca');}
 }catch(error){if(error.cleanupUncertain||ctx.signal?.aborted)throw error;return manual(error.message||'A Chromium executable is required for NOCA.');}
 const generation=await platform.createGeneration('noca');await copySources(ctx,'noca',generation,['run-controller.py','initialize-runtime.py','browser-safe.toml','requirements-windows.lock']);
 const python=await platform.installPythonEnvironment(path.join(generation,'requirements-windows.lock'),generation);
 await platform.run(python,['-I','-c','import fastapi,uvicorn,cryptography,browser_use,pyautogui; print("NOCA dependencies imported")'],{cwd:generation,env:{ANONYMIZED_TELEMETRY:'false',BROWSER_USE_CLOUD_SYNC:'false'},label:'Verify NOCA controller dependencies'});
 if(!old){const archive=await platform.download({...NOCA_SOURCE,filename:'noca-'+NOCA_SOURCE.commit+'.zip'}),unpacked=path.join(generation,'source');await mkdir(unpacked);await platform.extractZip(archive,unpacked);source=await directory(path.join(unpacked,'NOCA-'+NOCA_SOURCE.commit));await protect(path.join(state,'credentials'),platform);
  if(!await exists(path.join(state,'browser-safe.toml')))await copyFile(path.join(generation,'browser-safe.toml'),path.join(state,'browser-safe.toml'));
  if(await exists(path.join(state,'runtime.json'))||await exists(path.join(state,'noca.config.json')))return manual('A previous NOCA setup left state to review. Existing credentials were preserved; no configuration was published.');
  await platform.run(python,[path.join(generation,'initialize-runtime.py'),'--browser',browser,'--source',source,'--state-root',state,'--archive',archive,...(ctx.nocaBasePort?['--base-port',String(ctx.nocaBasePort)]:[])],{cwd:state,label:'Create private NOCA credentials and source receipt'});config=await json(path.join(state,'noca.config.json'));
 }
 const controllers=Object.fromEntries(['computer','browser','terminal'].map(name=>[name,{...config.controllers[name],path:path.join(generation,'run-controller.py'),args:[name,'--state-root',state,'--port',String(config.controllers[name].port)]}]));
 await unchanged();
 return {status:'installed',patches:[{file:'noca.json',path:[],value:old?{pythonPath:python,stateRoot:state,controllers}:{...config,pythonPath:python,stateRoot:state,controllers},merge:true}],checks:['Pinned NOCA dependency environment installed and imports verified.',old?'Existing source, credentials, browser profile and ports retained.':'Official NOCA source archive checksum and extracted source verified.'],detail:'NOCA dependencies installed. Start the controllers to verify their actual local HTTPS readiness and desktop access.',requiresStart:true};
}

export async function installService(id,ctx){
 const platform=ctx.platform||createSetupPlatform(ctx);ctx.signal?.throwIfAborted();
 if(['openwebui','open-webui','knowledge'].includes(id))return installKnowledge(ctx,platform);
 if(id==='noca')return installNoca(ctx,platform);
 throw issue('Unknown service installation recipe.');
}
