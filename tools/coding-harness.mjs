import {isOllamaCloudModel} from './model-classification.mjs';
import path from 'node:path';
import {readFile,mkdir,writeFile,rename,readdir,stat,realpath} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {checkpointDocument,checkpointSafety,verifyCheckpointFiles} from './coding-job-recovery.mjs';
import {createChangeReports} from './change-reports.mjs';
const ENGINES=['cline','openhands','bionic'];
const activeStates=new Set(['queued','running','cancelling']);
const scrub=value=>String(value||'').replace(/\bBearer\s+[^\s"',;]+/gi,'Bearer [redacted]').replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g,'[redacted]');
export function localHarnessEndpoint(value){const url=new URL(value||'http://127.0.0.1:11434/v1');if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!['/v1','/v1/'].includes(url.pathname))throw Error('Coding harness inference requires a numeric loopback /v1 endpoint.');return url.href.replace(/\/$/,'');}
export function createCodingHarnesses({home,nodeBinary=process.execPath,configPath=path.join(home,'data','coding-harnesses.json'),spawnProcess=spawn,acquireSlot=async()=>()=>{},prepareJob=async input=>({input}),builtinWorkers={},watchdog={},now=()=>new Date().toISOString()}={}){
 const changes=createChangeReports({directory:path.join(home,'data','change-reports')});
 const directory=path.join(home,'data','coding-harness-jobs'),jobs=new Map(),processes=new Map(),controllers=new Map(),tasks=new Map(),probes=new Map(),terminations=new WeakMap(),writes=new Map(),resumeReservations=new Set(),pendingCleanups=new Map();let closed=false;
 const positive=(value,fallback)=>Number.isFinite(value)&&value>0?value:fallback;
 const limits={idleTimeoutMs:positive(watchdog.idleTimeoutMs,300000),toolIdleTimeoutMs:positive(watchdog.toolIdleTimeoutMs,900000),pollIntervalMs:positive(watchdog.pollIntervalMs,1000)};
 const pidAlive=pid=>{if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}};
 async function loadCheckpoint(item){try{const value=checkpointDocument(JSON.parse(await readFile(path.join(directory,item.id,'checkpoint.json'),'utf8')),item);if(!item.checkpoint||value.sequence>=item.checkpoint.sequence){item.checkpoint=value;delete item.checkpointError;}}catch(error){if(error.code!=='ENOENT')item.checkpointError='The durable worker checkpoint could not be validated: '+scrub(error.message);}}
 const ready=(async()=>{
  for(const name of await readdir(directory).catch(error=>{if(error.code==='ENOENT')return [];throw error;})){
   if(!/^[a-f0-9-]{36}\.json$/.test(name))continue;let item;try{item=JSON.parse(await readFile(path.join(directory,name),'utf8'));}catch{continue;}if(item.id+'.json'!==name)continue;
   if(item.checkpoint)try{item.checkpoint=checkpointDocument(item.checkpoint,item);}catch(error){delete item.checkpoint;item.checkpointError=scrub(error.message);}
   if(activeStates.has(item.status)){Object.assign(item,{status:'interrupted',success:false,error:'Vanta restarted before this job produced a confirmed result. Saved tool outcomes must be verified before resuming.',endedAt:now(),workerUncertain:pidAlive(item.workerPid)});await loadCheckpoint(item);await persist(item);}jobs.set(item.id,item);
  }
  for(const item of jobs.values()){
   const previous=jobs.get(item.previousJobId);if(!previous)continue;
   // A crash between the successor record and predecessor link must not allow a second branch.
   if(!previous.resumedJobId){previous.resumedJobId=item.id;await persist(previous);}
   if(!item.checkpoint&&!item.workerPid&&previous.checkpoint){item.checkpoint={...structuredClone(previous.checkpoint),jobId:item.id,sequence:0};await persist(item);}
  }
 })();
 function publicJob(item){if(!item)return null;const {checkpoint,operations,...view}=item;let recovery=checkpointSafety(item);if(item.workerUncertain&&pidAlive(item.workerPid))recovery={...recovery,canResume:false,reason:'The previous worker PID is still alive and its identity cannot be verified after restart. Close that worker before resuming.'};else if(controllers.has(item.id)||activeStates.has(item.status)||item.status==='completed'||item.resumedJobId)recovery={...recovery,canResume:false,reason:item.resumedJobId?'This job already has a resumed successor.':'This job is active or completed.'};return structuredClone({...view,recovery,...(controllers.has(item.id)&&!activeStates.has(item.status)?{status:'running',success:null}:{})});}
 async function persist(item){const snapshot=JSON.stringify(item,null,2)+'\n';const previous=writes.get(item.id)||Promise.resolve();const writing=previous.catch(()=>{}).then(async()=>{await mkdir(directory,{recursive:true});const file=path.join(directory,item.id+'.json'),tmp=file+'.tmp';await writeFile(tmp,snapshot,{flush:true});await rename(tmp,file);});writes.set(item.id,writing);try{await writing;}finally{if(writes.get(item.id)===writing)writes.delete(item.id);}}
 async function config(){try{const value=JSON.parse(await readFile(configPath,'utf8'));for(const engine of ENGINES)if(value.engines?.[engine]&&builtinWorkers[engine])value.engines[engine]={...value.engines[engine],worker:builtinWorkers[engine]};return value;}catch(error){if(error.code==='ENOENT')return {engines:{}};throw error;}}
 async function engineReady(entry){return Boolean(entry&&path.isAbsolute(entry.executable||'')&&path.isAbsolute(entry.worker||'')&&(await stat(entry.executable).catch(()=>null))?.isFile()&&(await stat(entry.worker).catch(()=>null))?.isFile());}
 async function probe(entry){const key=JSON.stringify(entry),cached=probes.get(key);if(cached&&Date.now()-cached.at<30000)return cached.value;const value=await new Promise(resolve=>{let output='',err='';const child=spawnProcess(entry.executable,[...(entry.args||[]),entry.worker,'--probe',...(entry.runtimeConfig?[entry.runtimeConfig]:[])],{env:environment(path.dirname(entry.worker)),windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});const timer=setTimeout(()=>{void terminate(child).then(()=>resolve({ready:false,error:'SDK probe timed out.'}),error=>resolve({ready:false,error:'SDK probe timed out and its process could not be stopped: '+scrub(error.message)}));},30000);child.stdout?.on('data',data=>{output=(output+data).slice(-20000);});child.stderr?.on('data',data=>{err=(err+data).slice(-2000);});child.once('error',error=>{clearTimeout(timer);resolve({ready:false,error:scrub(error.message)});});child.once('close',code=>{clearTimeout(timer);let result;for(const line of output.split(/\r?\n/)){try{const row=JSON.parse(line);if(row.ready===true)result=row;}catch{}}resolve(code===0&&result?result:{ready:false,error:scrub(err||'SDK probe failed.')});});});probes.set(key,{at:Date.now(),value});return value;}
 async function status(){await ready;let cfg;try{cfg=await config();}catch(error){return {success:false,error:scrub(error.message),engines:{},busy:busy()};}const engines={};await Promise.all(ENGINES.map(async engine=>{const entry=cfg.engines?.[engine],installed=await engineReady(entry),check=installed?await probe(entry):null;engines[engine]={installed,ready:check?.ready===true,version:check?.version||entry?.version||null,mode:'local',message:check?.ready?(engine==='bionic'?'Application available. The local agent API is checked when a task starts.':'SDK imports verified. Model availability is checked when a task starts.'):check?.error||'SDK worker is not installed or configured.'};}));return {success:true,engines,busy:busy()};}
 const externalUncertain=item=>item.checkpoint?.externalExecution&&!item.checkpoint.externalStopped;
 function busy(){return controllers.size+[...jobs.values()].filter(item=>item.workerUncertain&&pidAlive(item.workerPid)&&!controllers.has(item.id)).length;}
 async function emit(item,event,onEvent){const clean={at:now(),...event};if(clean.message)clean.message=scrub(clean.message);item.lastEvent=clean;item.updatedAt=now();item.events.push(clean);if(item.events.length>100)item.events.shift();try{onEvent?.(structuredClone(clean),publicJob(item));}catch{}}
 function environment(stateDir){const env={};for(const name of ['PATH','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','SystemDrive','SYSTEMDRIVE','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)','ProgramData'])if(process.env[name])env[name]=process.env[name];return {...env,CLINE_DIR:path.join(stateDir,'cline'),CLINE_DATA_DIR:path.join(stateDir,'cline-data'),CLINE_TELEMETRY_DISABLED:'1',OTEL_SDK_DISABLED:'true',DO_NOT_TRACK:'1',ANONYMIZED_TELEMETRY:'false',HF_HUB_OFFLINE:'1',LITELLM_LOCAL_MODEL_COST_MAP:'true',OPENHANDS_SUPPRESS_BANNER:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1',TEMP:path.join(stateDir,'temp'),TMP:path.join(stateDir,'temp')};}
 function terminate(child){
  if(!child)return Promise.resolve();const existing=terminations.get(child);if(existing)return existing;
  const hasExited=()=>{if(child.exitCode!=null||child.signalCode!=null)return true;if(!Number.isInteger(child.pid)||child.pid<=0)return false;try{process.kill(child.pid,0);return false;}catch(error){return error.code==='ESRCH';}};
  // Abort and shutdown can arrive together. Share one termination attempt per owned child.
  const stopping=Promise.resolve().then(async()=>{if(hasExited())return;if(process.platform==='win32'&&child.pid){await new Promise((resolve,reject)=>{const killer=spawnProcess('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});killer.once('error',error=>hasExited()?resolve():reject(error));killer.once('close',code=>code===0||hasExited()?resolve():reject(Error('Owned worker process tree did not stop.')));});}else if(!child.kill('SIGTERM')&&!hasExited())throw Error('Owned worker process did not stop.');});
  terminations.set(child,stopping);return stopping;
 }
 async function verifyArtifacts(items,workspace){const result=[];for(const item of Array.isArray(items)?items:[]){const raw=typeof item==='string'?item:item?.path;if(typeof raw!=='string')continue;const full=path.resolve(workspace,raw),relative=path.relative(workspace,full);if(relative.startsWith('..')||path.isAbsolute(relative))continue;try{const actual=await realpath(full);if(actual!==workspace&&!actual.startsWith(workspace+path.sep))continue;const info=await stat(actual);if(!info.isFile())continue;result.push({path:actual,relativePath:relative.replaceAll(path.sep,'/'),size:info.size,sha256:createHash('sha256').update(await readFile(actual)).digest('hex')});}catch{}}return result;}
 async function launch(item,entry,input,controller,onEvent){let release,dispose,child,exited,watchTimer,eventWork=Promise.resolve(),exitObserved=false,releaseTransferred=false;try{
  const releaseSlot=await acquireSlot(controller.signal,input);let released=false;release=()=>{if(!released){released=true;releaseSlot();}};controller.signal.throwIfAborted();const prepared=await prepareJob(input,{signal:controller.signal,job:publicJob(item)});dispose=prepared?.dispose;if(dispose!==undefined&&typeof dispose!=='function')throw Error('Invalid coding job cleanup hook.');if(!prepared?.input||typeof prepared.input!=='object')throw Error('Coding job preparation returned no worker input.');input=prepared.input;localHarnessEndpoint(input.baseUrl);controller.signal.throwIfAborted();
  if(input.recovery)await verifyCheckpointFiles(input.recovery.checkpoint,item.workspace);
  try{item.changeReport=await changes.begin([item.workspace]);}catch(error){item.changeReport={status:'unavailable',error:'Change capture failed: '+scrub(error.message)};}
  const stateDir=path.join(directory,item.id);await mkdir(path.join(stateDir,'temp'),{recursive:true});const requestPath=path.join(stateDir,'request.json');await writeFile(requestPath,JSON.stringify({...input,stateDir,id:item.id,...(entry.runtimeConfig?{runtimeConfig:entry.runtimeConfig}:{})}),{flag:'wx'});
  const args=[...(entry.args||[]),entry.worker,requestPath];child=spawnProcess(entry.executable||nodeBinary,args,{cwd:item.workspace,env:environment(stateDir),windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});processes.set(item.id,child);item.status='running';item.workerPid=child.pid||null;
  exited=new Promise(resolve=>{child.once('error',error=>{item.workerError=scrub(error.message);if(!child.pid){exitObserved=true;resolve({code:null,error});}});child.once('close',(code,signal)=>{exitObserved=true;resolve({code,signal});});});
  let pending='',stderr='',receipt=null,protocolError=null;
  let lastProgress=Date.now(),toolRunning=false,checkpointFingerprint='';const seenProgress=new Set();
  item.health={lastProgressAt:now(),lastHeartbeatAt:null,phase:'model',...item.watchdog};
  const meaningful=()=>{lastProgress=Date.now();item.health.lastProgressAt=now();};
  const stopOwned=()=>{void terminate(child).catch(error=>{item.terminationError=scrub(error.message);void persist(item).catch(()=>{});});};
  const handle=async value=>{
   if(value.type==='result'){if(receipt){protocolError='Worker returned multiple final results.';return;}receipt=value;return;}
   if(value.type==='checkpoint'){
    const checkpoint=checkpointDocument(value.checkpoint,item);
    if(item.checkpoint&&checkpoint.sequence<=item.checkpoint.sequence)return;
    item.checkpoint=checkpoint;const fingerprint=JSON.stringify([checkpoint.completed,checkpoint.pending,checkpoint.files]);
    if(fingerprint!==checkpointFingerprint){checkpointFingerprint=fingerprint;meaningful();}
    toolRunning=checkpoint.pending.length>0;item.health.phase=toolRunning?'tool':'model';
    await emit(item,{type:'checkpoint',sequence:checkpoint.sequence,completedSteps:checkpoint.completed.length,pendingSteps:checkpoint.pending.length,message:'Worker checkpoint saved.'},onEvent);await persist(item);return;
   }
   if(value.type==='heartbeat'){item.health.lastHeartbeatAt=now();return;}
   if(!['progress','tool'].includes(value.type))return;
   if(value.type==='tool'){
    const key=String(value.operationId||'legacy-'+(value.name||'tool'));item.operations||={};const previous=item.operations[key];
    const operation={operationId:key,name:String(value.name||'tool'),effect:['read','write','command','unknown'].includes(value.effect)?value.effect:'unknown',status:value.status||'running'};
    item.operations[key]=operation;if(!previous||previous.status!==operation.status)meaningful();
    toolRunning=Object.values(item.operations).some(row=>row.status==='running');item.health.phase=toolRunning?'tool':'model';
   }else{
    const fingerprint=JSON.stringify([value.phase,value.message,value.sequence,value.delta]);
    if(value.kind!=='heartbeat'&&value.heartbeat!==true&&!seenProgress.has(fingerprint)){seenProgress.add(fingerprint);meaningful();}
   }
   await emit(item,{...value,message:scrub(value.message)},onEvent);await persist(item);
  };
  const processLine=line=>{if(!line.trim())return;let value;try{value=JSON.parse(line);}catch{stderr=(stderr+'\n'+line).slice(-12000);return;}eventWork=eventWork.then(()=>handle(value)).catch(error=>{protocolError='Worker event/checkpoint failure: '+scrub(error.message);stopOwned();});};
  child.stdout?.on('data',chunk=>{pending+=chunk.toString();if(pending.length>4_000_000){protocolError='Worker emitted an oversized protocol record.';pending='';stopOwned();return;}const lines=pending.split(/\r?\n/);pending=lines.pop();for(const line of lines)processLine(line);});
  child.stderr?.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-12000);});
  const onAbort=()=>{item.status='cancelling';stopOwned();};controller.signal.addEventListener('abort',onAbort,{once:true});if(controller.signal.aborted)onAbort();
  watchTimer=setInterval(()=>{
   if(exitObserved||controller.signal.aborted)return;const timeout=toolRunning?item.watchdog.toolIdleTimeoutMs:item.watchdog.idleTimeoutMs;
   if(Date.now()-lastProgress<timeout)return;
   item.failureCode='HARNESS_STALLED';item.failureCause=`The ${toolRunning?'tool':'model'} worker made no meaningful progress for ${Math.round(timeout/1000)} seconds.`;
   controller.abort(Error(item.failureCause));
   void emit(item,{type:'status',status:'cancelling',message:item.failureCause+' Stopping the owned worker before releasing its workspace.'},onEvent).then(()=>persist(item)).catch(()=>{});
  },limits.pollIntervalMs);watchTimer.unref?.();
  await emit(item,{type:'progress',message:'Running '+item.engine+' against the local model.'},onEvent);await persist(item);
  const exit=await exited;clearInterval(watchTimer);controller.signal.removeEventListener('abort',onAbort);if(pending.trim())processLine(pending);await eventWork;await loadCheckpoint(item);if(exit.error)throw exit.error;processes.delete(item.id);
  item.exitCode=exit.code;item.exitSignal=exit.signal||null;item.endedAt=now();item.diagnostics=scrub(stderr);
  if(item.failureCode==='HARNESS_STALLED'){item.status='stalled';item.success=false;item.error=item.failureCause+' The local worker was stopped; completed changes remain.';}
  else if(controller.signal.aborted){item.status='cancelled';item.success=false;item.error='Cancelled. Completed file changes remain; inspect them before restarting.';}
  else if(exit.code!==0||!receipt||receipt.success!==true||protocolError||externalUncertain(item)){item.status='failed';item.success=false;item.error=scrub(protocolError||receipt?.error||(externalUncertain(item)?'The external application has not confirmed task completion.':!receipt?'Worker exited without a confirmed SDK result.':`Worker exited with code ${exit.code}.`));}
  else{item.status='completed';item.success=true;item.summary=scrub(receipt.summary);item.artifacts=await verifyArtifacts(receipt.artifacts,item.workspace);item.usage=receipt.usage||null;}
  await emit(item,{type:'status',status:item.status,message:item.error||item.summary||'SDK task completed.'},onEvent);await persist(item);
 }catch(error){
  if(child&&!exitObserved){try{await terminate(child);}catch(stopping){item.terminationError=scrub(stopping.message);}await exited;await eventWork;}
  processes.delete(item.id);item.status=item.failureCode==='HARNESS_STALLED'?'stalled':controller.signal.aborted?'cancelled':'failed';item.success=false;item.error=scrub(item.failureCause||error.message);item.failureCode||=error.code;item.endedAt=now();await emit(item,{type:'status',status:item.status,message:item.error},onEvent);await persist(item);
 }finally{clearInterval(watchTimer);try{if(dispose)await dispose();}catch(error){item.status='cancelling';item.success=false;item.cleanupError=scrub(error.message);item.error=(item.error?item.error+' ':'')+'Coding job cleanup failed: '+item.cleanupError;
   // Transfer ownership before notifying observers: a retry can finish during the persistence below.
   // Map membership is not ownership; the retry may already have removed its completed entry.
   releaseTransferred=true;pendingCleanups.set(item.id,{dispose,release});await emit(item,{type:'status',status:item.status,message:item.error},onEvent);await persist(item);
  }finally{try{if(item.changeReport?.id)try{item.changeReport=await changes.finish(item.changeReport.id,{owner:{error:item.error,actions:[]},pendingJobs:releaseTransferred?[item.id]:[]});await persist(item);}catch(error){item.changeReport={...item.changeReport,status:'unavailable',error:scrub(error.message)};await persist(item);}}finally{if(!releaseTransferred){controllers.delete(item.id);if(release)release();}}}}}
 async function retryCleanup(id){const entry=pendingCleanups.get(id);if(!entry)return;if(!entry.promise)entry.promise=(async()=>{await entry.dispose();pendingCleanups.delete(id);controllers.delete(id);entry.release?.();const item=jobs.get(id);item.status=item.failureCode==='HARNESS_STALLED'?'stalled':'failed';item.success=false;item.cleanupRecoveredAt=now();await persist(item);})().catch(error=>{entry.promise=null;throw error;});await entry.promise;}
 async function start(input,{signal,runEnabled=false,readOnly=false,onEvent}={},resumeSource=null){await ready;try{
  if(closed)throw Error('Coding harness service is closing.');if(!ENGINES.includes(input?.engine))throw Error('Choose cline, openhands or bionic.');if(input.engine==='bionic'&&(!runEnabled||readOnly))throw Object.assign(Error('Bionic requires Run permission and a writable role.'),{code:'HARNESS_RUN_REQUIRED'});if(!path.isAbsolute(input.workspace||''))throw Error('Choose an absolute existing workspace.');const workspace=await realpath(input.workspace);if(!(await stat(workspace)).isDirectory())throw Error('The coding workspace must be a folder.');
  if(typeof input.objective!=='string'||!input.objective.trim())throw Error('Provide a concrete coding objective.');if(typeof input.model!=='string'||!input.model.trim()||isOllamaCloudModel(input.model))throw Error('Choose an installed local model, not a cloud model.');
  const baseUrl=localHarnessEndpoint(input.baseUrl),cfg=await config(),entry=cfg.engines?.[input.engine];if(!await engineReady(entry))throw Error(input.engine+' SDK worker is not installed.');if(entry.args&&!Array.isArray(entry.args))throw Error('Invalid worker launch arguments.');
  for(const existing of jobs.values())if((controllers.has(existing.id)||activeStates.has(existing.status)||(existing.workerUncertain&&pidAlive(existing.workerPid))||externalUncertain(existing))&&existing.workspace&&(workspace.toLowerCase()===existing.workspace.toLowerCase()||workspace.toLowerCase().startsWith(existing.workspace.toLowerCase()+path.sep)||existing.workspace.toLowerCase().startsWith(workspace.toLowerCase()+path.sep)))throw Object.assign(Error('Another coding harness is using this workspace or has an unconfirmed external task. Wait for confirmed completion before starting more work.'),{code:'WORKSPACE_BUSY'});
  signal?.throwIfAborted();const controller=new AbortController();if(signal)signal.addEventListener('abort',()=>controller.abort(signal.reason),{once:true});
  const item={id:randomUUID(),engine:input.engine,workspace,ownerId:typeof input.ownerId==='string'?input.ownerId:null,project:typeof input.project==='string'?input.project:null,selectionId:typeof input.selectionId==='string'?input.selectionId:null,objective:input.objective,model:input.model,baseUrl,runEnabled:Boolean(runEnabled),readOnly:Boolean(readOnly),watchdog:{idleTimeoutMs:positive(cfg.watchdog?.idleTimeoutMs,limits.idleTimeoutMs),toolIdleTimeoutMs:positive(cfg.watchdog?.toolIdleTimeoutMs,limits.toolIdleTimeoutMs)},configFingerprint:createHash('sha256').update(JSON.stringify(entry)).digest('hex'),status:'queued',success:null,createdAt:now(),updatedAt:now(),events:[],artifacts:[],...(resumeSource?{previousJobId:resumeSource.id}:{})};jobs.set(item.id,item);controllers.set(item.id,controller);try{await persist(item);}catch(error){controllers.delete(item.id);jobs.delete(item.id);throw error;}
  if(resumeSource){try{item.checkpoint={...structuredClone(resumeSource.checkpoint),jobId:item.id,sequence:0};await persist(item);resumeSource.resumedJobId=item.id;resumeSource.updatedAt=now();await persist(resumeSource);}catch(error){controllers.delete(item.id);item.status='failed';item.success=false;item.error='Could not save the recovery link: '+scrub(error.message);await persist(item);throw error;}}
  const work=launch(item,entry,{engine:item.engine,workspace,objective:item.objective,model:item.model,baseUrl,runEnabled:item.runEnabled,readOnly:item.readOnly,...(resumeSource?{recovery:{previousJobId:resumeSource.id,checkpoint:structuredClone(resumeSource.checkpoint)}}:{})},controller,onEvent).catch(error=>{item.status='failed';item.success=false;item.error=(item.error?item.error+' ':'')+'Could not persist coding job result: '+scrub(error.message);}).finally(()=>tasks.delete(item.id));tasks.set(item.id,work);return {success:true,job:publicJob(item)};
 }catch(error){return {success:false,code:error.code||'HARNESS_START_FAILED',error:scrub(error.message)};}}
 async function job(id){await ready;return publicJob(jobs.get(id));}
 async function list(){await ready;return [...jobs.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(publicJob);}
 async function resume(id,{ownerId,signal,runEnabled=false,readOnly=false,onEvent}={}){await ready;const previous=jobs.get(id);let ownsReservation=false;try{
  if(!previous)throw Object.assign(Error('Coding job not found.'),{code:'HARNESS_NOT_FOUND'});
  if(!ownerId||ownerId!==previous.ownerId)throw Object.assign(Error('This coding job belongs to a different owner.'),{code:'HARNESS_OWNER_MISMATCH'});
  if(resumeReservations.has(id)||previous.resumedJobId)throw Object.assign(Error('This job already has a resumed successor.'),{code:'HARNESS_ALREADY_RESUMED'});
  if(activeStates.has(previous.status)||controllers.has(id)||(previous.workerUncertain&&pidAlive(previous.workerPid)))throw Object.assign(Error('The previous worker has not been confirmed stopped.'),{code:'HARNESS_WORKER_ACTIVE'});
  if(previous.status==='completed')throw Object.assign(Error('Completed jobs do not need resuming.'),{code:'HARNESS_RESUME_UNSAFE'});
  if(previous.runEnabled&&!runEnabled||!previous.readOnly&&readOnly)throw Object.assign(Error('The original coding permissions are no longer available.'),{code:'HARNESS_RUN_REQUIRED'});
  resumeReservations.add(id);ownsReservation=true;await loadCheckpoint(previous);const safety=checkpointSafety(previous);if(!safety.canResume)throw Object.assign(Error(safety.reason),{code:'HARNESS_RESUME_UNSAFE'});
  const workspace=await realpath(previous.workspace);if(workspace!==previous.workspace)throw Object.assign(Error('The workspace location changed.'),{code:'HARNESS_CHECKPOINT_CONFLICT'});
  const entry=(await config()).engines?.[previous.engine];if(!entry||createHash('sha256').update(JSON.stringify(entry)).digest('hex')!==previous.configFingerprint)throw Object.assign(Error('The configured coding worker changed since this checkpoint.'),{code:'HARNESS_CONFIG_CHANGED'});
  await verifyCheckpointFiles(previous.checkpoint,workspace);
  const result=await start(previous,{signal,runEnabled:previous.runEnabled,readOnly:previous.readOnly,onEvent},previous);
  return result;
 }catch(error){return {success:false,code:error.code||'HARNESS_RESUME_FAILED',error:scrub(error.message)};}finally{if(ownsReservation)resumeReservations.delete(id);}}
 async function cancel(id){await ready;const item=jobs.get(id);if(!item)return {success:false,error:'Coding job not found.'};if(pendingCleanups.has(id)){try{await retryCleanup(id);}catch(error){return {success:false,error:'Coding job cleanup still failed: '+scrub(error.message),job:publicJob(item)};}}if(!activeStates.has(item.status))return {success:true,job:publicJob(item)};controllers.get(id)?.abort(Error('Cancelled by user.'));return {success:true,job:publicJob(item)};}
 async function shutdown(){closed=true;await ready;for(const controller of controllers.values())controller.abort(Error('Vanta is closing.'));for(const child of processes.values())await terminate(child);await Promise.allSettled([...tasks.values()]);for(const id of pendingCleanups.keys())await retryCleanup(id);}
 return {status,start,resume,job,list,cancel,busy,shutdown,clearProbeCache:()=>probes.clear()};
}
