import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const sharingErrors=new Set(['EPERM','EACCES','EBUSY']);
const renames=new Map();

async function replace(temporary,filename,retries,retryDelay){
  const absolute=path.resolve(filename),key=process.platform==='win32'?absolute.toLowerCase():absolute;
  // Avoid self-inflicted sharing violations when this process replaces the same
  // Windows path concurrently. External locks still follow the caller's policy.
  const work=(renames.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
    for(let attempt=0;;attempt++)try{await fs.rename(temporary,filename);return;}
    catch(error){
      if(!sharingErrors.has(error.code)||attempt>=retries)throw error;
      await delay(retryDelay(attempt));
    }
  });
  renames.set(key,work);
  try{await work;}finally{if(renames.get(key)===work)renames.delete(key);}
}

/** Replace one file, never deleting the destination to work around a Windows
 * sharing lock. Callers retain their own ordering/queues and retry policy.
 * Like writeFile + rename, this is atomic visibility, not an fsync guarantee.
 */
export async function atomicWriteFile(filename,data,{createParents=false,encoding='utf8',mode=0o666,signal,renameRetries=0,renameRetryDelay=()=>0}={}){
  if(!Number.isInteger(renameRetries)||renameRetries<0||typeof renameRetryDelay!=='function')throw new TypeError('Invalid atomic rename retry policy.');
  // Keep the temp basename short even when the destination uses the filesystem's
  // maximum filename length. Both names still live on the same filesystem.
  const temporary=path.join(path.dirname(filename),'.vanta-write-'+process.pid+'-'+randomUUID()+'.tmp');
  let handle,created=false;
  try{
    if(createParents)await fs.mkdir(path.dirname(filename),{recursive:true});
    handle=await fs.open(temporary,'wx',mode);created=true;
    await handle.writeFile(data,{encoding,signal});
    await handle.close();handle=null;
    await replace(temporary,filename,renameRetries,renameRetryDelay);
  }catch(error){
    // Close before unlinking on Windows. Keep the original I/O error if cleanup
    // also fails, and retain that secondary diagnostic rather than hiding it.
    if(handle)try{await handle.close();}catch(closeError){error.closeError=closeError;}
    if(created)try{
      for(let attempt=0;;attempt++)try{await fs.unlink(temporary);break;}
      catch(cleanupError){
        if(cleanupError.code==='ENOENT')break;
        if(!sharingErrors.has(cleanupError.code)||attempt>=10)throw cleanupError;
        await delay(20*(attempt+1));
      }
    }catch(cleanupError){error.cleanupError=cleanupError;}
    throw error;
  }
}

export async function atomicWriteJson(filename,value,{space=2,newline=true,...options}={}){
  const text=JSON.stringify(value,null,space);
  await atomicWriteFile(filename,newline?text+'\n':text,options);
}
