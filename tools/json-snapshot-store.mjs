import {mkdir,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';

async function replaceJson(filename,text){
  await mkdir(path.dirname(filename),{recursive:true});
  const temporary=filename+'.'+process.pid+'.tmp';
  await writeFile(temporary,text,'utf8');
  await rename(temporary,filename);
}

/** One writer per store. Awaited saves remain durable; overlapping saves share
 * the latest full snapshot. Deferred progress writes are explicitly non-durable
 * until save/flush resolves. Originals remain intact if a write fails.
 */
export function createJsonSnapshotStore({filename,snapshot,replace=replaceJson,prepare,isPrepared,onDeferredError=()=>{}}){
  if(isPrepared&&!prepare)throw new TypeError('Snapshot readiness requires a preparation hook.');
  let pending=[],running=false,lastError=null,timer=null;
  const flushWaiters=[];
  async function drain(){
    while(pending.length){
      let batch;
      try{
        // Preparation may yield while new captures or save requests arrive.
        // Check the current owners synchronously before freezing any bytes.
        if(prepare)do{await prepare();}while(isPrepared&&!isPrepared());
        batch=pending;pending=[];
        // Progress received during preparation is included in this snapshot.
        // A timer created during the following disk write still needs a save.
        if(timer){clearTimeout(timer);timer=null;}
        // Freeze the batch's bytes before yielding, so later mutations belong
        // to a later save and cannot change an in-flight disk write.
        const text=JSON.stringify(snapshot());
        if(typeof text!=='string')throw new TypeError('The saved store must be JSON serializable.');
        await replace(filename,text);
        lastError=null;
        for(const waiter of batch)waiter.resolve();
      }catch(error){
        lastError=error;
        if(!batch){batch=pending;pending=[];}
        for(const waiter of batch)waiter.reject(error);
      }
    }
    running=false;
    for(const waiter of flushWaiters.splice(0))lastError?waiter.reject(lastError):waiter.resolve();
  }
  function save(){
    if(timer){clearTimeout(timer);timer=null;}
    const promise=new Promise((resolve,reject)=>pending.push({resolve,reject}));
    if(!running){running=true;queueMicrotask(drain);}
    return promise;
  }
  function saveDeferred(delayMs=500){
    if(timer)return;
    if(!Number.isFinite(delayMs)||delayMs<0)throw new TypeError('Deferred save delay must be nonnegative.');
    timer=setTimeout(()=>{timer=null;void save().catch(error=>{try{onDeferredError(error);}catch{}});},delayMs);
  }
  function flush(){
    if(timer){clearTimeout(timer);timer=null;return save();}
    if(!running)return lastError?Promise.reject(lastError):Promise.resolve();
    return new Promise((resolve,reject)=>flushWaiters.push({resolve,reject}));
  }
  return Object.freeze({save,saveDeferred,flush});
}
