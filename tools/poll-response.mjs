import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';

function encodeJson(value){
 const text=JSON.stringify(value);
 if(typeof text!=='string')throw new TypeError('The polling response must be JSON serializable.');
 return {text,bytes:Buffer.byteLength(text),etag:'"'+createHash('sha256').update(text).digest('hex')+'"'};
}
function sendJson(req,res,encoded){
 const {text,bytes,etag}=encoded;
 const headers={'ETag':etag,'Cache-Control':'private, no-cache','Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'};
 const matches=String(req.headers['if-none-match']||'').split(',').map(x=>x.trim().replace(/^W\//,''));
 if(matches.includes(etag)||matches.includes('*')){res.writeHead(304,headers);res.end();return;}
 res.writeHead(200,{...headers,'Content-Length':bytes});res.end(text);
}
export function conditionalJson(req,res,value){sendJson(req,res,encodeJson(value));}

/** One bounded response per endpoint/security scope, never a global URL cache.
 * Call invalidate synchronously when visible state changes, including deferred
 * saves. The revision also covers runtime state which is not persisted.
 */
export function createConditionalJsonCache({maxAgeMs=30000,maxBytes=8*1024*1024,now=Date.now}={}){
 if(!Number.isFinite(maxAgeMs)||maxAgeMs<0||!Number.isSafeInteger(maxBytes)||maxBytes<0)throw new TypeError('Invalid polling cache bounds.');
 let cached=null;
 return Object.freeze({
  invalidate(){cached=null;},
  send(req,res,revision,build){
   const at=now();let encoded;
   if(cached&&Object.is(cached.revision,revision)&&at>=cached.at&&at-cached.at<maxAgeMs)encoded=cached.encoded;
   else{
    // Drop the old entry before building: an exception must not serve stale success.
    cached=null;encoded=encodeJson(build());
    if(encoded.bytes<=maxBytes)cached={revision,at,encoded};
   }
   sendJson(req,res,encoded);
  }
 });
}

/** Check file identities without opening/parsing unchanged update records.
 * Atomic replacement, creation, removal and in-place writes all change this
 * revision. lstat errors other than absence are propagated, not cached away.
 */
export function createFilePollRevision(filenames,{stat=lstat}={}){
 const paths=[...filenames];
 return async()=>JSON.stringify(await Promise.all(paths.map(async filename=>{
  try{
   const info=await stat(filename,{bigint:true});
   return ['present',info.dev,info.ino,info.mode,info.size,info.mtimeNs,info.ctimeNs,info.isSymbolicLink()].map(value=>String(value));
  }catch(error){if(error.code==='ENOENT')return ['missing'];throw error;}
 })));
}

// Poll-only coalescing. Explicit update/install requests still bypass this helper.
// A metadata revision change refreshes immediately, even within the TTL.
export function coalescePoll(operation,ttl=10000,{revision=()=>null,cacheResult=()=>true,now=Date.now}={}){
 if(!Number.isFinite(ttl)||ttl<0)throw new TypeError('Invalid poll cache lifetime.');
 let pending=null,completedAt=-Infinity,completedRevision,value,generation=0;
 const poll=()=>{
  if(pending)return pending;
  const startedGeneration=generation;
  pending=Promise.resolve().then(async()=>{
   const currentRevision=await revision(),at=now();
   if(at>=completedAt&&at-completedAt<ttl&&Object.is(currentRevision,completedRevision))return value;
   completedAt=-Infinity;
   const result=await operation();
   if(startedGeneration===generation&&cacheResult(result)){
    value=result;completedRevision=currentRevision;completedAt=now();
   }
   return result;
  }).finally(()=>{pending=null;});
  return pending;
 };
 poll.invalidate=()=>{generation++;completedAt=-Infinity;value=undefined;};
 return poll;
}
