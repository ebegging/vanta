import {mkdir,open,readFile,rename,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';

const digest=text=>createHash('sha256').update(text).digest('hex');
const failure=(message,code)=>Object.assign(Error(message),{code,status:409});
export function createPreferenceContextStore(directory){
 const pending=new Map();
 async function externalize(context){
  if(!context||context.kind==='preference_context_reference')return context;
  const text=JSON.stringify(context),sha256=digest(text),filename=path.join(directory,sha256+'.json');
  if(!pending.has(sha256)){
   const job=(async()=>{
    await mkdir(directory,{recursive:true});
    const existing=await readFile(filename,'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(existing!==null){if(digest(existing)!==sha256)throw failure('Saved preference context failed its integrity check.','PREFERENCE_CONTEXT_INVALID');return;}
    const temporary=filename+'.'+randomUUID()+'.tmp';
    try{const handle=await open(temporary,'wx');try{await handle.writeFile(text);await handle.sync();}finally{await handle.close();}await rename(temporary,filename);}finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
   })();pending.set(sha256,job);job.finally(()=>pending.delete(sha256)).catch(()=>{});
  }
  await pending.get(sha256);
  return {kind:'preference_context_reference',sha256,bytes:Buffer.byteLength(text)};
 }
 async function hydrate(context){
  if(context?.kind!=='preference_context_reference')return context;
  if(!/^[a-f0-9]{64}$/.test(context.sha256||''))throw failure('Saved preference context reference is invalid.','PREFERENCE_CONTEXT_INVALID');
  const text=await readFile(path.join(directory,context.sha256+'.json'),'utf8').catch(()=>{throw failure('The exact saved preference context is unavailable. Feedback was not recorded with incomplete context.','PREFERENCE_CONTEXT_MISSING');});
  if(digest(text)!==context.sha256||Buffer.byteLength(text)!==context.bytes)throw failure('Saved preference context failed its integrity check.','PREFERENCE_CONTEXT_INVALID');
  const value=JSON.parse(text);if(!value?.request||typeof value.request!=='object')throw failure('Saved preference context has no request payload.','PREFERENCE_CONTEXT_INVALID');
  return value;
 }
 async function prepare(owners){
  let changed=false;
  for(const owner of owners){const original=owner?.preferenceContext;if(!original||original.kind==='preference_context_reference')continue;
   const reference=await externalize(original);
   // A later model request may have replaced this context during the disk write.
   if(owner.preferenceContext===original){owner.preferenceContext=reference;changed=true;}
  }
  return changed;
 }
 // Read the current owners immediately before a snapshot. An asynchronous
 // preparation pass may have raced a newer request or newly added response.
 function isPrepared(owners){
  for(const owner of owners){const context=owner?.preferenceContext;if(context&&context.kind!=='preference_context_reference')return false;}
  return true;
 }
 return {externalize,hydrate,prepare,isPrepared};
}
