import path from 'node:path';
import {readFile} from 'node:fs/promises';

const fault=(code,message)=>Object.assign(new Error(message),{code});
const offline=e=>['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH'].includes(e?.cause?.code||e?.code);
function origin(value){const u=new URL(value);if(u.hostname==='localhost')u.hostname='127.0.0.1';if(u.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(u.hostname)||u.username||u.password||u.search||u.hash||!['/','/v1','/v1/'].includes(u.pathname))throw fault('GPU_HANDOFF_CONFIG','GPU handoff requires a configured loopback HTTP runtime.');return u.origin;}
const delay=(ms,signal)=>new Promise((resolve,reject)=>{if(signal?.aborted)return reject(signal.reason);const timer=setTimeout(done,ms);function done(){signal?.removeEventListener('abort',cancel);resolve();}function cancel(){clearTimeout(timer);signal.removeEventListener('abort',cancel);reject(signal.reason);}signal?.addEventListener('abort',cancel,{once:true});});

/** One runtime owns the GPU lease. Same-model parallelism is retained; switches drain all leases. */
export function createLocalGpuHandoff({home,ollamaBase='http://127.0.0.1:11434',fetchImpl=fetch,read=readFile,capacity=1,timeoutMs=120000,pollMs=500,now=Date.now}={}){
 const queue=[];let active=0,key=null,preparing=false,last=null;
 const status=()=>({active,queued:queue.length,preparing,target:key,last});
 async function configuration(){
  const entries=[];try{entries.push({provider:'ollama',baseUrl:origin(ollamaBase)});}catch{/* A remote Ollama server does not consume this PC's GPU. */}
  for(const [provider,name] of [['lmstudio','local-provider.json'],['basalt','basalt-provider.json']]){
   let c;try{c=JSON.parse(await read(path.join(home,'data',name),'utf8'));}catch(e){if(e.code==='ENOENT')continue;throw fault('GPU_HANDOFF_CONFIG','Cannot read '+provider+' configuration.');}
   if(c.enabled)entries.push({provider,baseUrl:origin(c.baseUrl),tokenFile:c.tokenFile});
  }
  let backends;try{backends=JSON.parse(await read(path.join(home,'data/local-backends.json'),'utf8')).backends;}catch(e){if(e.code!=='ENOENT')throw fault('GPU_HANDOFF_CONFIG','Cannot read local backend configuration.');}
  for(const c of backends||[])if(c.enabled&&c.provider==='strata')entries.push({provider:'strata',baseUrl:origin(c.baseUrl)});
  let knowledge;try{knowledge=JSON.parse(await read(path.join(home,'data/knowledge-services.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw fault('GPU_HANDOFF_CONFIG','Cannot read knowledge runtime configuration.');}
  if(knowledge?.enabled&&knowledge.embedding?.baseUrl)entries.push({provider:'ollama',baseUrl:origin(knowledge.embedding.baseUrl)});
  const seen=new Map();for(const e of entries){if(seen.has(e.baseUrl)&&seen.get(e.baseUrl)!==e.provider)throw fault('GPU_HANDOFF_CONFIG','Two different runtimes share one configured endpoint.');seen.set(e.baseUrl,e.provider);}
  return entries.filter((e,i)=>entries.findIndex(x=>x.baseUrl===e.baseUrl)===i);
 }
 async function request(entry,route,{body,signal}={}){
  const headers={};if(entry.tokenFile){if(!path.isAbsolute(entry.tokenFile))throw fault('GPU_HANDOFF_CONFIG','The local runtime token file must be absolute.');const token=(await read(entry.tokenFile,'utf8')).trim();if(!token||/[\r\n]/.test(token))throw fault('GPU_HANDOFF_AUTH','The local runtime token is invalid.');headers.Authorization='Bearer '+token;}
  if(body!==undefined)headers['Content-Type']='application/json';
  let r;try{r=await fetchImpl(entry.baseUrl+route,{method:body===undefined?'GET':'POST',headers,...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal});}catch(e){if(signal?.aborted)throw signal.reason;if(offline(e))throw Object.assign(fault('GPU_RUNTIME_OFFLINE',entry.provider+' is offline.'),{offline:true});throw fault('GPU_HANDOFF_CONNECTION','Could not confirm '+entry.provider+' state. No next inference was dispatched.');}
  if(r.status===409||r.status===503)throw fault('GPU_RUNTIME_BUSY',entry.provider+' is still busy or loading.');
  if(!r.ok)throw fault('GPU_HANDOFF_HTTP',entry.provider+' lifecycle API returned HTTP '+r.status+'. No next inference was dispatched.');
  try{return await r.json();}catch{throw fault('GPU_HANDOFF_PROTOCOL',entry.provider+' returned invalid lifecycle JSON.');}
 }
 async function residents(entry,signal){
  if(entry.provider==='ollama'){const r=await request(entry,'/api/ps',{signal});if(!Array.isArray(r.models))throw fault('GPU_HANDOFF_PROTOCOL','Ollama returned no resident-model inventory.');return r.models.map(m=>m.name||m.model).filter(Boolean);}
  if(entry.provider==='lmstudio'){const r=await request(entry,'/api/v1/models',{signal});if(!Array.isArray(r.models))throw fault('GPU_HANDOFF_PROTOCOL','LM Studio returned no instance inventory.');return r.models.flatMap(m=>(m.loaded_instances||[]).map(i=>i.id)).filter(Boolean);}
  if(entry.provider==='basalt'){const r=await request(entry,'/v1/models',{signal});if(!Array.isArray(r.data))throw fault('GPU_HANDOFF_PROTOCOL','Basalt returned no model inventory.');if(r.data.some(m=>['loading','starting'].includes(m.status?.value)))throw fault('GPU_RUNTIME_BUSY','Basalt is loading a model.');return r.data.filter(m=>m.status?.value!=='unloaded').map(m=>m.id).filter(Boolean);}
  const r=await request(entry,'/health',{signal});if(typeof r.loaded!=='boolean')throw fault('GPU_HANDOFF_PROTOCOL','Strata returned no loaded-model state.');return r.loaded?['strata']:[];
 }
 async function releaseRuntime(entry,signal,onEvent){
  let names;try{names=await residents(entry,signal);}catch(e){if(e.offline)return {provider:entry.provider,status:'offline'};throw e;}
  if(!names.length)return {provider:entry.provider,status:'already_unloaded'};
  await onEvent?.({phase:'unloading',provider:entry.provider,message:'Releasing idle '+entry.provider+' models before switching local runtimes.'});
  for(const name of names){
   if(entry.provider==='ollama')await request(entry,'/api/generate',{signal,body:{model:name,stream:false,keep_alive:0}});
   else if(entry.provider==='lmstudio')await request(entry,'/api/v1/models/unload',{signal,body:{instance_id:name}});
   else if(entry.provider==='basalt')await request(entry,'/v1/unload',{signal,body:{model:name}});
   else {const result=await request(entry,'/unload',{signal,body:{}});if(result.status==='busy')throw fault('GPU_RUNTIME_BUSY','Strata is still running a request.');}
  }
  if((await residents(entry,signal)).length)throw fault('GPU_RUNTIME_BUSY',entry.provider+' has not finished releasing its models.');
  return {provider:entry.provider,status:'unloaded',models:names};
 }
 async function prepare(target,signal,onEvent){
  const started=now(),entries=await configuration();let selected=target.provider?entries.find(e=>e.provider===target.provider):entries.find(e=>e.baseUrl===origin(target.baseUrl));
  if(!selected)throw fault('GPU_HANDOFF_CONFIG','The requested local runtime is not registered for GPU handoff.');
  const combined=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs),receipts=[];
  // Do not evict a working runtime for an unavailable destination.
  await request(selected,selected.provider==='ollama'?'/api/tags':selected.provider==='lmstudio'?'/api/v1/models':'/v1/models',{signal:combined});
  for(const entry of entries){if(entry.baseUrl===selected.baseUrl)continue;
   for(;;){combined.throwIfAborted();try{receipts.push(await releaseRuntime(entry,combined,onEvent));break;}catch(e){if(e.code!=='GPU_RUNTIME_BUSY')throw e;await onEvent?.({phase:'waiting',provider:entry.provider,message:'Waiting for '+entry.provider+' to finish before GPU handoff.'});await delay(pollMs,combined);}}
  }
  last={target:selected.provider,model:target.model||null,receipts,elapsedMs:now()-started,verifiedAt:new Date().toISOString()};
  if(receipts.some(r=>r.status==='unloaded'))await onEvent?.({phase:'ready',provider:selected.provider,message:'GPU handoff verified. Starting '+selected.provider+' inference.'});return last;
 }
 function grant(item){active++;key=item.key;item.signal?.removeEventListener('abort',item.cancel);let released=false;item.resolve(()=>{if(released)return;released=true;active--;void pump();});}
 async function pump(){if(preparing)return;
  while(queue.length&&queue[0].signal?.aborted){const item=queue.shift();item.signal.removeEventListener('abort',item.cancel);item.reject(item.signal.reason);}
  if(!queue.length)return;if(active){while(queue.length&&queue[0].key===key&&active<capacity)grant(queue.shift());return;}
  const item=queue.shift();preparing=true;
  try{await prepare(item.target,item.signal,item.onEvent);item.signal?.throwIfAborted();grant(item);}catch(e){item.signal?.removeEventListener('abort',item.cancel);last={target:item.target.provider||'local',error:e.message,code:e.code||'GPU_HANDOFF_FAILED',at:new Date().toISOString()};item.reject(e);}finally{preparing=false;void pump();}
 }
 function acquire(target,{signal,onEvent}={}){if(signal?.aborted)return Promise.reject(signal.reason);return new Promise((resolve,reject)=>{const item={target,key:JSON.stringify([target.provider||target.baseUrl,target.model||'']),signal,onEvent,resolve,reject};item.cancel=()=>{const i=queue.indexOf(item);if(i>=0){queue.splice(i,1);reject(signal.reason);}};signal?.addEventListener('abort',item.cancel,{once:true});queue.push(item);void pump();});}
 return {acquire,status};
}
