import {mkdir,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';

async function replaceJson(filename,text){
  await mkdir(path.dirname(filename),{recursive:true});
  const temporary=filename+'.'+process.pid+'.tmp';
  await writeFile(temporary,text,'utf8');
  await rename(temporary,filename);
}

/** One writer per store. Awaited saves remain durable; overlapping saves share
 * the latest full snapshot. No timer, data pruning or background acknowledgement.
 * Only whitespace is removed from JSON. Originals remain intact if a write fails.
 */
export function createJsonSnapshotStore({filename,snapshot,replace=replaceJson}){
  let pending=[],running=false,lastError=null;
  const flushWaiters=[];
  async function drain(){
    while(pending.length){
      const batch=pending;pending=[];
      try{
        // Freeze the batch's bytes before yielding, so later mutations belong
        // to a later save and cannot change an in-flight disk write.
        const text=JSON.stringify(snapshot());
        if(typeof text!=='string')throw new TypeError('The saved store must be JSON serializable.');
        await replace(filename,text);
        lastError=null;
        for(const waiter of batch)waiter.resolve();
      }catch(error){
        lastError=error;
        for(const waiter of batch)waiter.reject(error);
      }
    }
    running=false;
    for(const waiter of flushWaiters.splice(0))lastError?waiter.reject(lastError):waiter.resolve();
  }
  function save(){
    const promise=new Promise((resolve,reject)=>pending.push({resolve,reject}));
    if(!running){running=true;queueMicrotask(drain);}
    return promise;
  }
  function flush(){
    if(!running)return lastError?Promise.reject(lastError):Promise.resolve();
    return new Promise((resolve,reject)=>flushWaiters.push({resolve,reject}));
  }
  return Object.freeze({save,flush});
}
