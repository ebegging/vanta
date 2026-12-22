import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {lstat,mkdir,open,readFile,realpath,rename,unlink} from 'node:fs/promises';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const OUTCOMES=new Set(['reset','alreadyRedeemed','nothingToReset','noCredit']);
const problem=(message,status=409)=>Object.assign(Error(message),{status});
const clone=value=>structuredClone(value);
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}};
const validId=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<512&&!/[\r\n\0]/.test(value);
const expiry=value=>Number.isSafeInteger(value)&&value>0;

/** Account-scoped, single-credit reset-then-stop policy. Status never redeems.
 * A durable attempt is written before the one consumption call. Uncertain or
 * completed attempts are retained across restarts and are never replayed. */
export async function createCodexUsagePolicy({home,client,clockNow=Date.now,refreshIntervalMs=15000,maxSnapshotAgeMs=30000}={}){
 if(typeof home!=='string'||!path.isAbsolute(home)||typeof client?.read!=='function'||typeof client?.consumeReset!=='function'||typeof clockNow!=='function'||!Number.isFinite(refreshIntervalMs)||refreshIntervalMs<0||!Number.isFinite(maxSnapshotAgeMs)||maxSnapshotAgeMs<=0)throw problem('A policy home, usage client and valid observation timing are required.',400);
 const homeRoot=await realpath(home),data=path.join(homeRoot,'data'),file=path.join(data,'codex-usage-policy.json'),lockFile=path.join(data,'codex-usage-policy.lock');
 const stamp=()=>new Date(clockNow()).toISOString();
 let record={schema:1,enabled:false,accountId:null,creditId:null,expiresAt:null,status:'disabled',message:'The selected reset policy is disabled.',attempt:null,terminal:null,journal:[],updatedAt:null};
 let snapshot=null,available=false,message='Refresh usage to read the signed-in Codex account.',lastCheckMs=null,lastDecision=null,serial=Promise.resolve(),ownedLock=null;
 async function safeFile(name,missing=true){const info=await lstat(name).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!info){if(missing)return;throw problem('The usage-policy record is missing.');}if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)throw problem('Usage-policy records must be ordinary unlinked files.');}
 const info=await lstat(data).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!info)await mkdir(data);else if(!info.isDirectory()||info.isSymbolicLink()||await realpath(data)!==data)throw problem('Usage-policy data must remain in Vanta.');
 async function load(){await safeFile(file);const raw=await readFile(file,'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(raw===null)return;let saved;try{saved=JSON.parse(raw);}catch{throw problem('The usage-policy journal is damaged; original bytes were preserved.');}if(saved?.schema!==1||typeof saved.enabled!=='boolean'||!Array.isArray(saved.journal)||typeof saved.status!=='string'||typeof saved.message!=='string'||saved.enabled&&(!validId(saved.accountId)||!validId(saved.creditId)||!expiry(saved.expiresAt))||saved.attempt&&(!UUID.test(saved.attempt.idempotencyKey||'')||saved.attempt.accountId!==saved.accountId||saved.attempt.creditId!==saved.creditId||saved.attempt.expiresAt!==saved.expiresAt||!expiry(saved.attempt.expiresAt)))throw problem('The usage-policy journal is invalid; original bytes were preserved.');record=saved;}
 async function persist(){record.updatedAt=stamp();await safeFile(file);const temporary=file+'.'+randomUUID()+'.tmp',handle=await open(temporary,'wx');try{await handle.writeFile(JSON.stringify(record,null,2));await handle.sync();}finally{await handle.close();}try{await safeFile(file);await rename(temporary,file);}catch(error){await unlink(temporary).catch(()=>{});throw error;}}
 function log(type,details={}){record.journal.push({at:stamp(),type,...clone(details)});}
 async function lock(){await safeFile(lockFile);for(let count=0;count<2;count++){try{const token={pid:process.pid,id:randomUUID()},handle=await open(lockFile,'wx');try{await handle.writeFile(JSON.stringify(token));await handle.sync();}finally{await handle.close();}ownedLock=token;return;}catch(error){if(error.code!=='EEXIST')throw error;await safeFile(lockFile,false);const saved=JSON.parse(await readFile(lockFile,'utf8'));if(!Number.isSafeInteger(saved.pid)||saved.pid<1||!UUID.test(saved.id||'')||alive(saved.pid))throw problem('Another usage-policy operation is active; no reset was requested.');const latest=JSON.parse(await readFile(lockFile,'utf8'));if(latest.id!==saved.id)throw problem('The usage-policy owner changed; no reset was requested.');await unlink(lockFile);}}throw problem('The usage-policy controller could not claim its journal.');}
 async function unlock(){if(!ownedLock)return;await safeFile(lockFile);const saved=await readFile(lockFile,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(saved?.id===ownedLock.id)await unlink(lockFile);ownedLock=null;}
 const sequence=operation=>{const next=serial.then(operation,operation);serial=next.catch(()=>{});return next;};
 async function transaction(operation){await lock();try{await load();if(record.attempt?.status==='prepared'){record.attempt.status='uncertain';record.terminal='reset_uncertain';record.status='reset_uncertain';record.message='Vanta restarted with an unconfirmed reset request. It will not retry or send further prompts.';log('reset.recovered_uncertain',{idempotencyKey:record.attempt.idempotencyKey});await persist();}return await operation();}finally{await unlock();}}
 await load();
 function policyView(){const value=clone(record);delete value.journal;delete value.schema;if(value.attempt?.status==='prepared'){value.status='reset_uncertain';value.message='A reset request was prepared without a final receipt. It will not be retried.';}return value;}
 function view(){return {available,snapshot:clone(snapshot),policy:policyView(),message};}
 function decision(stop,status,text){lastCheckMs=clockNow();lastDecision={stop,status,message:text,usage:view()};return clone(lastDecision);}
 function normalize(raw,expectedAccountId){
  if(!raw||raw.source!=='codex-app-server'||!validId(raw.accountId)||expectedAccountId&&raw.accountId!==expectedAccountId)throw problem('The signed-in Codex account does not match the selected reset policy.');
  const time=Date.parse(raw.observedAt);if(!Number.isFinite(time)||time>clockNow()+5000||clockNow()-time>maxSnapshotAgeMs)throw problem('The Codex usage observation is not fresh enough to authorize a reset.');
  const mapped=raw.rateLimitsByLimitId?.codex,main=mapped&&(!mapped.limitId||mapped.limitId==='codex')?mapped:raw.rateLimits?.limitId==='codex'?raw.rateLimits:null;
  const windows=main?[main.primary,main.secondary].filter(value=>value!=null):[],known=windows.map(value=>value.usedPercent),valid=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
  const remainingPercent=known.some(value=>valid(value)&&value>=100)?0:known.length&&known.every(valid)?100-Math.max(...known):null;
  return {...clone(raw),ordinaryUsageAllowed:typeof raw.ordinaryUsageAllowed==='boolean'?raw.ordinaryUsageAllowed:null,remainingPercent};
 }
 async function read(expectedAccountId,signal){if(signal?.aborted)throw problem('Usage verification was cancelled.');try{snapshot=normalize(await client.read({...(expectedAccountId?{expectedAccountId}:{}),signal}),expectedAccountId);available=true;message='Codex account usage was read from its local app server.';return snapshot;}catch(error){available=false;message=String(error.message||error);throw error;}}
 const matchingCredit=value=>{const credits=value?.rateLimitResetCredits?.credits;if(!Array.isArray(credits))return null;const matches=credits.filter(item=>item?.id===record.creditId);return matches.length===1?matches[0]:null;};
 async function status({refresh=false}={}){return sequence(async()=>{await load();if(refresh)try{await read(record.enabled?record.accountId:undefined);}catch{}return view();});}
 async function configure({enabled,accountId,creditId}={}){return sequence(()=>transaction(async()=>{
  if(typeof enabled!=='boolean'||enabled&&(!validId(accountId)||!validId(creditId)))throw problem('Enabling the policy requires an exact Codex account ID and reset-credit ID.',400);
  if(!enabled){record.enabled=false;record.status='disabled';record.message='The reset policy was explicitly disabled. Its prior reset journal remains preserved.';log('policy.disabled');await persist();lastDecision=null;return view();}
  if(record.attempt||record.terminal)throw problem('This selected reset policy has already stopped. Its reset attempt cannot be cleared or re-armed automatically.');
  const fresh=await read(accountId),credits=fresh.rateLimitResetCredits?.credits,selected=Array.isArray(credits)?credits.filter(item=>item?.id===creditId):[];
  if(selected.length!==1||selected[0].resetType!=='codexRateLimits'||selected[0].status!=='available'||!expiry(selected[0].expiresAt)||selected[0].expiresAt*1000<=clockNow())throw problem('Select one available, unexpired Codex rate-limit reset credit from the verified account.',400);
  record={...record,enabled:true,accountId,creditId,expiresAt:selected[0].expiresAt,status:'armed',message:'The selected reset will be used only at verified zero remaining usage; future prompts will then stop.'};log('policy.armed',{accountId,creditId,expiresAt:record.expiresAt});await persist();lastDecision=null;return view();
 }));}
 async function check({force=false,signal}={}){return sequence(async()=>{
  try{return await transaction(async()=>{
   if(!record.enabled)return decision(false,'disabled',record.message);
   if(record.terminal||record.attempt)return decision(true,record.terminal||'reset_uncertain',record.message);
   if(!force&&lastDecision&&lastCheckMs!==null&&clockNow()-lastCheckMs<refreshIntervalMs)return {...clone(lastDecision),usage:view()};
   let fresh;try{fresh=await read(record.accountId,signal);}catch(error){record.status='verification_failed';record.message='Usage could not be verified for the selected account. Future prompts stopped. '+String(error.message||error);log('usage.verification_failed',{message:record.message});await persist();return decision(true,record.status,record.message);}
   if(signal?.aborted)return decision(true,'cancelled','Usage verification was cancelled; no reset was requested.');
   if(fresh.remainingPercent!==0||fresh.ordinaryUsageAllowed!==false){
    if(fresh.remainingPercent!==null&&fresh.remainingPercent>0&&fresh.ordinaryUsageAllowed===true){record.status='armed';record.message='Ordinary Codex usage remains available. The selected reset has not been used.';await persist();return decision(false,record.status,record.message);}
    record.status='verification_failed';record.message='The main Codex usage limit is unknown or inconsistent. No reset was requested; future prompts stopped.';log('usage.unverified');await persist();return decision(true,record.status,record.message);
   }
   const credit=matchingCredit(fresh);
   if(!credit||credit.resetType!=='codexRateLimits'||credit.status!=='available'||credit.expiresAt!==record.expiresAt||!expiry(credit.expiresAt)||credit.expiresAt*1000<=clockNow()){
    record.terminal='exhausted';record.status='exhausted';record.message='Codex usage is exhausted, but the selected reset is missing, changed, expired or unavailable. No other credit was used; future prompts stopped.';log('usage.exhausted_selected_credit_unavailable',{accountId:record.accountId,creditId:record.creditId,expiresAt:record.expiresAt});await persist();return decision(true,record.status,record.message);
   }
   record.attempt={status:'prepared',idempotencyKey:randomUUID(),accountId:record.accountId,creditId:record.creditId,expiresAt:record.expiresAt,preparedAt:stamp(),usageObservedAt:fresh.observedAt,remainingPercent:0,ordinaryUsageAllowed:false};record.status='reset_prepared';record.message='The selected reset request is durably recorded. Future prompts are stopped.';log('reset.prepared',record.attempt);await persist();
   let receipt;try{
    receipt=await client.consumeReset({expectedAccountId:record.accountId,creditId:record.creditId,idempotencyKey:record.attempt.idempotencyKey,signal});
    if(!receipt||!OUTCOMES.has(receipt.outcome)||receipt.accountId!==record.accountId||receipt.creditId!==record.creditId||receipt.idempotencyKey!==record.attempt.idempotencyKey)throw problem('The reset receipt does not match the selected account, credit and request.');
    record.attempt={...record.attempt,status:'completed',completedAt:stamp(),outcome:receipt.outcome,receipt:clone(receipt)};record.terminal=['reset','alreadyRedeemed'].includes(receipt.outcome)?'reset_completed':'exhausted';record.status=record.terminal;
    record.message=receipt.outcome==='reset'?'The selected free reset was applied. Future prompts are stopped; ongoing Codex work was left alone.':receipt.outcome==='alreadyRedeemed'?'The selected credit was already redeemed. No substitute credit was used; future prompts stopped.':'The selected reset was not applied ('+receipt.outcome+'). No substitute credit was used; future prompts stopped.';
    if(receipt.after)try{snapshot=normalize(receipt.after,record.accountId);}catch{}
    log('reset.result',{outcome:receipt.outcome,idempotencyKey:record.attempt.idempotencyKey,confirmationError:receipt.confirmationError??null});
   }catch(error){record.attempt={...record.attempt,status:error.uncertain===false?'failed':'uncertain',endedAt:stamp(),error:String(error.message||error)};record.terminal=record.attempt.status==='failed'?'reset_failed':'reset_uncertain';record.status=record.terminal;record.message='The selected reset '+(record.attempt.status==='failed'?'was not requested successfully':'could not be confirmed')+'. It will not be retried or replaced; future prompts stopped. '+record.attempt.error;log('reset.'+record.attempt.status,{idempotencyKey:record.attempt.idempotencyKey,error:record.attempt.error});}
   await persist();return decision(true,record.status,record.message);
  });}catch(error){available=false;message=String(error.message||error);return decision(true,'policy_error','The reset-policy journal could not be safely verified. No further prompt is authorized. '+message);}
 });}
 return {status,configure,check};
}
