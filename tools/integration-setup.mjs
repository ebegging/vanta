import path from 'node:path';
import os from 'node:os';
import {readFile,writeFile,mkdir,rename,unlink,readdir,lstat,realpath,open} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {createSetupPlatform,scrubSetup,setupError} from './integration-setup-platform.mjs';
import {installCoding} from './integration-setup-coding.mjs';
import {installService} from './integration-setup-services.mjs';

export const SETUP_COMPONENTS=Object.freeze([
 {id:'core',label:'Vanta bundled runtime'}, {id:'ollama',label:'Ollama'},
 {id:'lmstudio',label:'LM Studio'}, {id:'bionic',label:'LM Studio Bionic'},
 {id:'cline',label:'Cline coding agent'}, {id:'openhands',label:'OpenHands coding agent'},
 {id:'knowledge',label:'Open WebUI document search'}, {id:'noca',label:'NVIDIA NOCA computer tools'}
]);
const configFiles=['coding-harnesses.json','local-provider-runtime.json','local-provider.json','knowledge-services.json','noca.json'];
const activeStates=new Set(['queued','running','cancelling']);
const digest=value=>value===null?null:createHash('sha256').update(value).digest('hex');
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const clone=value=>JSON.parse(JSON.stringify(value));
const inside=(root,target)=>{const relative=path.relative(root,target);return !relative||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
async function bytes(file){try{const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink())throw setupError('SETUP_CONFIG_TYPE','Setup configuration must be an ordinary file.');return await readFile(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function atomic(file,value){await mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp',handle=await open(temp,'wx');try{await handle.writeFile(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n');await handle.sync();}finally{await handle.close();}await rename(temp,file);}
function parse(value,name){if(value===null)return null;try{const result=JSON.parse(value);if(!object(result))throw Error();return result;}catch{throw setupError('SETUP_CONFIG_INVALID',name+' is not valid configuration. Repair its syntax before setup; its contents were preserved.');}}
function merge(left,right){if(!object(right))return clone(right);const result=object(left)?clone(left):{};for(const [key,value] of Object.entries(right)){if(['__proto__','constructor','prototype'].includes(key))throw setupError('SETUP_PATCH','Invalid configuration field.');result[key]=object(value)?merge(result[key],value):clone(value);}return result;}
function patchValue(previous,patch){if(!configFiles.includes(patch.file)||!Array.isArray(patch.path)||patch.path.some(part=>typeof part!=='string'||!part||['__proto__','constructor','prototype'].includes(part))||!object(patch.value))throw setupError('SETUP_PATCH','Installer returned an invalid configuration patch.');let result=clone(previous||{}),target=result;if(!patch.path.length)return merge(result,patch.value);for(const key of patch.path.slice(0,-1)){target[key]=object(target[key])?target[key]:{};target=target[key];}const last=patch.path.at(-1);target[last]=merge(target[last],patch.value);return result;}

/** Resolve new folders through their existing parent; no drive-root or application-source installs. */
export async function validateSetupRoot(value,{home,sourceRoot}={}){
 if(typeof value!=='string'||!path.isAbsolute(value)||value.includes('\0'))throw setupError('SETUP_RUNTIME_ROOT','Choose an absolute local runtime folder.');
 const resolved=path.resolve(value);if(resolved===path.parse(resolved).root||/^\\\\/.test(resolved))throw setupError('SETUP_RUNTIME_ROOT','Choose a local subfolder, not a drive root or network share.');
 let parent=resolved;const tail=[];while(!await lstat(parent).catch(error=>{if(error.code==='ENOENT')return null;throw error;})){tail.unshift(path.basename(parent));const next=path.dirname(parent);if(next===parent)throw setupError('SETUP_RUNTIME_ROOT','The selected drive is unavailable.');parent=next;}
 if(!(await lstat(parent)).isDirectory())throw setupError('SETUP_RUNTIME_ROOT','The selected location is not a folder.');
 const canonical=path.join(await realpath(parent),...tail);
 for(const location of [home,sourceRoot].filter(Boolean)){const base=await realpath(location).catch(()=>path.resolve(location));if(inside(base,canonical)||inside(canonical,base))throw setupError('SETUP_RUNTIME_ROOT','Use a separate runtime folder outside Vanta source and saved data.');}
 return canonical;
}
export async function readSetupConfigs(home){const result={};for(const name of configFiles)result[name]=parse(await bytes(path.join(home,'data',name)),name);return result;}
function defaultRoot(configs){
 const candidates=[configs['coding-harnesses.json']?.engines?.cline?.worker,configs['knowledge-services.json']?.cwd,configs['noca.json']?.cwd];
 for(const candidate of candidates.filter(value=>typeof value==='string'&&path.isAbsolute(value))){const parts=candidate.split(path.sep),at=parts.findIndex(part=>/^VantaBuildTools$/i.test(part));if(at>=0)return parts.slice(0,at+1).join(path.sep);}
 return path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'Vanta','runtimes');
}

/** Private, reversible config publication. A durable journal permits conflict-aware recovery. */
export async function publishSetupPatches({home,jobDirectory,patches,before,onWrite=async()=>{}}){
 if(!patches.length)return null;await mkdir(jobDirectory,{recursive:true});const grouped=new Map();
 for(const patch of patches){if(!configFiles.includes(patch.file))throw setupError('SETUP_PATCH','Invalid installer configuration target.');const original=before[patch.file]??null;const next=patchValue(grouped.has(patch.file)?grouped.get(patch.file).next:parse(original,patch.file),patch);grouped.set(patch.file,{name:patch.file,original,next});}
 const entries=[];
 for(const item of grouped.values()){
  const file=path.join(home,'data',item.name);if(digest(await bytes(file))!==digest(item.original))throw setupError('SETUP_CONFIG_CONFLICT','Settings changed during setup. The prepared runtime was retained, but newer settings were not overwritten.');
  const backup=item.original===null?null:randomUUID()+'.backup';if(backup)await atomic(path.join(jobDirectory,backup),item.original);
  const content=JSON.stringify(item.next,null,2)+'\n';entries.push({name:item.name,backup,before:digest(item.original),after:digest(content),content});
 }
 const journalFile=path.join(jobDirectory,'transaction-'+randomUUID()+'.json'),journal={version:1,status:'pending',entries:entries.map(({content,...entry})=>entry)};await atomic(journalFile,journal);
 try{
  for(const entry of entries){const file=path.join(home,'data',entry.name);if(digest(await bytes(file))!==entry.before)throw setupError('SETUP_CONFIG_CONFLICT','Settings changed immediately before activation.');await atomic(file,entry.content);await onWrite(entry.name);}
  journal.status='committed';await atomic(journalFile,journal);return journalFile;
 }catch(error){await recoverSetupTransaction({home,jobDirectory,journalFile});throw error;}
}
export async function recoverSetupTransaction({home,jobDirectory,journalFile}){
 const journal=parse(await bytes(journalFile),'Setup transaction');
 if(journal?.status==='conflict')throw setupError('SETUP_RECOVERY_CONFLICT','An interrupted activation has unresolved external edits. Review the private setup transaction before retrying.');
 if(journal?.status!=='pending')return false;
 if(journal.version!==1||!Array.isArray(journal.entries))throw setupError('SETUP_RECOVERY','Setup recovery metadata is invalid.');
 let conflict=false;
 for(const entry of journal.entries){if(!configFiles.includes(entry.name)||entry.backup&&(!/^[a-f0-9-]+\.backup$/.test(entry.backup)))throw setupError('SETUP_RECOVERY','Setup recovery target is invalid.');const file=path.join(home,'data',entry.name),current=digest(await bytes(file));if(current===entry.before)continue;if(current!==entry.after){conflict=true;continue;}if(entry.backup){const original=await bytes(path.join(jobDirectory,entry.backup));if(digest(original)!==entry.before)throw setupError('SETUP_RECOVERY','Setup backup did not verify.');await atomic(file,original);}else await unlink(file);}
 journal.status=conflict?'conflict':'rolled_back';await atomic(journalFile,journal);if(conflict)throw setupError('SETUP_RECOVERY_CONFLICT','An interrupted activation has newer external edits. They were preserved; inspect the private setup transaction before retrying.');return true;
}

export async function createIntegrationSetup(options){
 const {home,sourceRoot,nodeBinary=process.execPath,npmCli=process.env.VANTA_NPM_CLI,isBusy=()=>false,inspectComponents,refreshIntegrations=async()=>{},services={},recipes={}}=options;
 const directory=path.join(home,'data','integration-setup'),jobs=new Map(),controllers=new Map(),tasks=new Map();let reserved=false,closed=false,last=null,recoveryError=null,writes=Promise.resolve();
 const alive=options.processAlive||((pid)=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}});
 const persist=job=>{const snapshot=clone(job);writes=writes.catch(()=>{}).then(()=>atomic(path.join(directory,snapshot.id,'job.json'),snapshot));return writes;};
 await mkdir(directory,{recursive:true});
 for(const name of await readdir(directory)){if(!/^[a-f0-9-]{36}$/.test(name))continue;const folder=path.join(directory,name);try{
  const job=parse(await bytes(path.join(folder,'job.json')),'Saved setup job');if(!job||job.id!==name)continue;
  for(const file of await readdir(folder))if(/^transaction-.*\.json$/.test(file))await recoverSetupTransaction({home,jobDirectory:folder,journalFile:path.join(folder,file)});
  if(activeStates.has(job.status)){job.status='interrupted';job.message='Vanta exited during setup. Completed component activations were retained; unfinished installation was not reported as successful.';job.updatedAt=new Date().toISOString();await persist(job);}
  jobs.set(job.id,job);if(!last||job.createdAt>last.createdAt)last=job;
 }catch(error){recoveryError=scrubSetup(error.message);}}
 function busy(){return Number(reserved||[...jobs.values()].some(job=>activeStates.has(job.status)||(job.processes||[]).some(item=>alive(item.pid)))||Boolean(recoveryError));}
 function publicJob(job){if(!job)return null;const {processes,...result}=job;return clone({...result,...((processes||[]).some(item=>alive(item.pid))&&!activeStates.has(job.status)?{cleanupPending:true,message:job.message+' An installer process is still present; new setup is blocked until it exits.'}:{})});}
 async function settings(){return parse(await bytes(path.join(directory,'settings.json')),'Setup preferences')||{};}
 async function inventory(){const configs=await readSetupConfigs(home),saved=await settings(),runtimeRoot=saved.runtimeRoot||options.runtimeRoot||defaultRoot(configs);const observed=inspectComponents?await inspectComponents({configs,runtimeRoot}):{};return {success:true,runtimeRoot,components:SETUP_COMPONENTS.map(item=>({...item,status:'missing',detail:'Not installed or configured.',managed:false,canInstall:true,canRepair:true,selectedByDefault:item.id!=='core',...(observed[item.id]||{})})),job:publicJob(last),...(recoveryError?{success:false,error:recoveryError}:{})};}
 async function start(input={}){
  if(closed||busy())throw setupError('SETUP_BUSY',recoveryError||'A setup operation or its process cleanup is already active.');
  if(!['install','repair'].includes(input.mode)||!Array.isArray(input.components)||!input.components.length||input.components.length>SETUP_COMPONENTS.length||input.components.some(id=>!SETUP_COMPONENTS.some(item=>item.id===id))||new Set(input.components).size!==input.components.length)throw setupError('SETUP_ARGUMENT','Select known components and Install or Repair.');
  reserved=true;let job;
  try{
   if(await isBusy())throw setupError('SETUP_BUSY','Wait for active Vanta work to finish before changing its runtimes.');
   const state=await inventory(),runtimeRoot=await validateSetupRoot(input.runtimeRoot||state.runtimeRoot,{home,sourceRoot});
   if(state.components.some(item=>input.components.includes(item.id)&&(input.mode==='repair'?item.canRepair===false:item.canInstall===false)&&!['installed','ready'].includes(item.status)))throw setupError('SETUP_ARGUMENT','One selected component requires the manual step shown in its details.');
   if(await isBusy())throw setupError('SETUP_BUSY','Vanta started other work while setup was being prepared. Wait for it to finish.');
   job={id:randomUUID(),status:'queued',mode:input.mode,runtimeRoot,phase:'Preparing setup',message:'Preparing the selected local integrations.',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),components:SETUP_COMPONENTS.filter(item=>input.components.includes(item.id)).map(item=>({id:item.id,status:'queued',detail:''})),events:[],processes:[]};
   await persist(job);jobs.set(job.id,job);last=job;await atomic(path.join(directory,'settings.json'),{runtimeRoot});const controller=new AbortController();controllers.set(job.id,controller);
   const task=execute(job,controller,state).catch(error=>{job.status='failed';job.error=scrubSetup(error.message);recoveryError='Setup progress could not be persisted. Restart Vanta to recover its private journal.';}).finally(()=>{tasks.delete(job.id);controllers.delete(job.id);});tasks.set(job.id,task);return {success:true,job:publicJob(job)};
  }catch(error){if(job&&!tasks.has(job.id)){job.status='failed';job.error=scrubSetup(error.message);job.message='Setup could not initialize. No installer was started.';job.updatedAt=new Date().toISOString();await persist(job).catch(()=>{recoveryError='Setup initialization could not be recorded. Restart Vanta to recover its private journal.';});}throw error;}finally{reserved=false;}
 }
 async function execute(job,controller,initial){
  const signal=controller.signal;
  function emit(event){job.updatedAt=new Date().toISOString();if(event.type==='process-start'&&Number.isInteger(event.pid))job.processes.push({pid:event.pid,label:scrubSetup(event.label)});else if(event.type==='process-end')job.processes=job.processes.filter(item=>item.pid!==event.pid);else if(event.message){const message=scrubSetup(event.message).slice(-4000);job.events.push({at:job.updatedAt,message});job.events=job.events.slice(-150);if(event.type!=='output')job.message=message;}void persist(job).catch(()=>controller.abort(Error('Cannot save installation progress.')));}
  const platform=createSetupPlatform({home,sourceRoot,runtimeRoot:job.runtimeRoot,nodeBinary,npmCli,signal,emit,...(options.platformOverrides||{})});
  try{
   job.status='running';await persist(job);
   for(const item of job.components){
    signal.throwIfAborted();item.status='running';job.phase=item.id;job.message='Checking '+SETUP_COMPONENTS.find(row=>row.id===item.id).label+'.';await persist(job);
    const observed=initial.components.find(row=>row.id===item.id);
    if(observed.status==='ready'&&!(item.id==='core'&&job.mode==='repair')||job.mode==='install'&&observed.status==='installed'&&['knowledge','noca'].includes(item.id)){
     item.status='unchanged';item.detail=observed.status==='ready'?'Verified existing installation; no replacement needed.':observed.detail;await persist(job);continue;
    }
    try{
     const before={};for(const name of configFiles)before[name]=await bytes(path.join(home,'data',name));const configs=Object.fromEntries(configFiles.map(name=>[name,parse(before[name],name)]));
     const ctx={home,sourceRoot,nodeBinary,npmCli,runtimeRoot:job.runtimeRoot,mode:job.mode,signal,emit,platform,run:platform.run,configs,existingConfig:item.id==='knowledge'?configs['knowledge-services.json']:item.id==='noca'?configs['noca.json']:configs,services,browserPath:process.env.VANTA_CHROMIUM_EXECUTABLE};
     const recipe=recipes[item.id]||(item.id==='core'?(await import('./integration-setup-core.mjs')).installCore:['cline','openhands'].includes(item.id)?installCoding:['knowledge','noca'].includes(item.id)?installService:(await import('./integration-setup-apps.mjs')).installApp);
     const result=await recipe(item.id,ctx);signal.throwIfAborted();if(!['installed','manual_step','restart_required'].includes(result?.status))throw setupError('SETUP_RESULT','Installer returned no verifiable completion state.');
     const patches=result.patches|| (result.patch?[result.patch]:[]);
     if(patches.length){await publishSetupPatches({home,jobDirectory:path.join(directory,job.id),patches,before});item.activated=true;await refreshIntegrations(item.id,result);}
     item.status=result.status;item.detail=scrubSetup(result.detail);item.checks=(result.checks||[]).map(scrubSetup);if(result.generation)item.generation=result.generation;
    }catch(error){item.status=signal.aborted?'cancelled':'failed';item.detail=scrubSetup(error.message);item.code=error.code||'SETUP_FAILED';if(error.cleanupUncertain){job.error=item.detail;if(error.ownedPid&&!job.processes.some(row=>row.pid===error.ownedPid))job.processes.push({pid:error.ownedPid,label:item.id});throw error;}if(signal.aborted)throw error;}
    await persist(job);
   }
   const done=job.components.filter(item=>['installed','unchanged'].includes(item.status)).length;job.status=done===job.components.length?'completed':done||job.components.some(item=>['manual_step','restart_required'].includes(item.status))?'partial':'failed';job.message=job.status==='completed'?'Selected installations verified. Model and service readiness is shown separately in Connections.':'Some components still need attention. Verified component activations were retained; inspect the details below.';
  }catch(error){job.status=signal.aborted?'cancelled':'failed';job.error=scrubSetup(error.message);job.message=signal.aborted?'Setup cancelled. Completed installations remain; unfinished components were not activated.':'Setup stopped: '+job.error;for(const item of job.components)if(['queued','running'].includes(item.status)){item.status=signal.aborted?'cancelled':'failed';item.detail=job.error;}}
  finally{job.updatedAt=new Date().toISOString();await persist(job);}
 }
 async function job(id){const value=jobs.get(id);if(!value)throw setupError('SETUP_NOT_FOUND','Setup job not found.');return {success:true,job:publicJob(value)};}
 async function cancel(id){const value=jobs.get(id);if(!value)throw setupError('SETUP_NOT_FOUND','Setup job not found.');const controller=controllers.get(id);if(controller){value.status='cancelling';value.message='Stopping installer processes before completing cancellation.';controller.abort(Error('Setup cancelled.'));await persist(value);}return job(id);}
 async function shutdown(){closed=true;for(const controller of controllers.values())controller.abort(Error('Vanta is closing.'));await Promise.allSettled(tasks.values());await writes;if([...jobs.values()].some(job=>(job.processes||[]).some(item=>alive(item.pid))))throw setupError('SETUP_CLEANUP_UNCERTAIN','An installer process has not stopped.');}
 return {inventory,start,job,cancel,busy,shutdown,wait:async id=>{await tasks.get(id);return job(id);}};
}
