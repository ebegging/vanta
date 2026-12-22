import path from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';

export function createProjectPreview({home,sourceRoot,pythonCommand,listProjects,projectType,managedStatus,start,staticPreview,staticStatus,ownPort,captureImpl}={}){
 const captures=new Map(),pending=new Map();
 const slug=value=>{if(typeof value!=='string'||!/^[a-z0-9][a-z0-9-]{0,49}$/.test(value))throw Object.assign(Error('Choose an existing project.'),{status:400});return value;};
 async function inventory(){const values=await listProjects();return {projects:await Promise.all(values.map(async project=>{try{return {project,type:await projectType(project),running:managedStatus(project).running===true||Boolean(staticStatus(project))};}catch(error){return {project,type:'unknown',running:false,status:'needs_setup',error:error.message};}}))};}
 async function nativeCapture(pid,output,signal,windowId){
  if(captureImpl)return await captureImpl({pid,output,signal,windowId});
  const [command,args]=pythonCommand([path.join(sourceRoot,'tools/project-preview-native.py')]);
  return await new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd:home,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});let out='',err='',done=false;
   const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
   const abort=()=>{child.kill();finish(Object.assign(Error('Preview capture cancelled.'),{name:'AbortError'}));};
   const timer=setTimeout(()=>{child.kill();finish(Error('The application did not provide a preview frame in time.'));},8000);
   child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stdout.on('data',value=>out+=value);child.stderr.on('data',value=>err+=value);
   child.on('error',error=>finish(error));child.on('close',()=>{try{finish(null,JSON.parse(out));}catch{finish(Error(err||'Preview worker returned no valid result.'));}});
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)return abort();child.stdin.end(JSON.stringify({pid,output,...(windowId?{windowId}:{})}));
  });
 }
 async function inspect(project,{signal,windowId}={}){
  if(windowId!==undefined&&(!Number.isSafeInteger(windowId)||windowId<=0))throw Object.assign(Error('Choose a listed application window.'),{status:400});
  project=slug(project);const type=await projectType(project),run=managedStatus(project),url=run.running&&run.previewReady?run.url:staticStatus(project),base={project,type,running:run.running===true,functionalityVerified:false,logs:run.logs||''};
  if(url){const target=new URL(url);if(target.protocol!=='http:'||!['127.0.0.1','localhost'].includes(target.hostname)||Number(target.port)===ownPort())throw Error('Project preview must use its own managed localhost server.');return {...base,kind:'web',status:'ready',url:target.href,message:'Live local application preview. Displaying it does not verify its behavior.'};}
  if(!run.running||!Number.isInteger(run.pid))return {...base,kind:type==='website'?'web':'console',status:run.status==='failed'?'failed':'not_running',message:run.error||'The project has no running preview yet. Start it to see its actual output.',requiresRun:type!=='website'};
  const captureKey=project+':'+run.pid+':'+(windowId||0);
  if(pending.has(captureKey))return await pending.get(captureKey);
  const operation=(async()=>{
   const output=path.join(home,'data/project-previews',project+'-'+run.pid+'-'+(windowId||0)+'.png');await mkdir(path.dirname(output),{recursive:true});let value;
   try{value=await nativeCapture(run.pid,output,signal,windowId);}catch(error){if(signal?.aborted)throw error;value={success:false,status:'unsupported',message:error.message};}
   const current=managedStatus(project);if(!current.running||current.pid!==run.pid)return {...base,running:current.running===true,kind:'desktop',status:'process_changed',fresh:false,message:'The managed application changed during capture. Refresh to observe its current process.'};
   if(value.success===true&&value.fresh!==false){const png=await readFile(output);if(!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('The project window did not produce a valid PNG frame.');const frame={screenshotUrl:'/api/project-preview/image?project='+project,capturedAt:value.capturedAt||new Date().toISOString(),width:value.width,height:value.height,window:value.window,fresh:true};captures.set(project,{...frame,pid:run.pid,output});return {...base,...frame,kind:'desktop',status:'ready',message:'Live capture of this managed application window; no desktop input was sent.'};}
   const previous=captures.get(project),frame=previous?.pid===run.pid?{screenshotUrl:previous.screenshotUrl,capturedAt:previous.capturedAt,fresh:false}:{};
   return {...base,...frame,kind:frame.screenshotUrl||value.status==='needs_target'?'desktop':'console',status:value.status||'unsupported',candidates:value.candidates||[],message:value.message||'No capturable graphical window is available. Console output is shown instead.'};
  })();pending.set(captureKey,operation);try{return await operation;}finally{pending.delete(captureKey);}
 }
 async function execute({project,action='inspect',run=false,script,windowId}={},options={}){
  project=slug(project);if(!['inspect','refresh','start'].includes(action))throw Error('Choose inspect, refresh or start.');
  if(action==='start'){
   const type=await projectType(project);
   if(type==='website'&&!script)await staticPreview(project);
   else{if(!run)return {project,type,status:'needs_setup',kind:'console',requiresRun:true,message:'Run is off. Enable it before starting executable application code.'};const started=await start(project,script||'dev',options.signal);if(started.success===false||started.recoverable)return {...started,kind:'console',status:started.status||'failed',message:started.message||started.error||'The application did not start.'};}
  }
  return await inspect(project,{...options,windowId});
 }
 async function image(project){const item=captures.get(slug(project)),run=managedStatus(project);if(!item||!run.running||run.pid!==item.pid)throw Object.assign(Error('No recorded frame exists for the current application process.'),{status:404});return await readFile(item.output);}
 return {inventory,execute,image};
}
