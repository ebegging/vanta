import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const hash=value=>createHash('sha256').update(value).digest('hex');
const idleObservation=(value,id)=>!!value&&value.targetId===id&&value.identity===id&&value.chatIdentityVerified!==false&&!value.interruption?.blocking&&value.phase==='idle'&&value.hasQuestion===false&&typeof value.fingerprint==='string'&&!!value.fingerprint&&typeof value.assistantFingerprint==='string'&&!!value.assistantFingerprint&&typeof value.transcript==='string'&&typeof value.draft==='string'&&!value.draft&&value.sendAvailable===true;
const dismissableObservation=(value,id)=>!!value&&value.targetId===id&&value.identity===id&&value.chatIdentityVerified===true&&value.phase==='needs_input'&&value.hasQuestion===false&&value.draft===''&&value.interruption?.blocking===true&&value.interruption.kind==='informational'&&value.interruption.recovery==='dismiss'&&typeof value.interruption.id==='string'&&!!value.interruption.id;

export function createCodexDesktopDriver({workerPath=fileURLToPath(new URL('./codex-chat-native.py',import.meta.url)),python='py.exe',runNative,readRetryDelayMs=500}={}){
 if(!Number.isFinite(readRetryDelayMs)||readRetryDelayMs<0||readRetryDelayMs>5000)throw TypeError('The accessibility read retry delay is invalid.');
 async function invoke(request,signal){
  signal?.throwIfAborted();
  if(runNative)return await runNative(request,{signal});
  if(process.platform!=='win32')throw Error('Existing Codex chat control is available on Windows only.');
  return await new Promise((resolve,reject)=>{
   const child=spawn(python,['-3',workerPath],{cwd:path.dirname(workerPath),env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'},windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});
   child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
   let out='',err='',settled=false,requestSent=false,refreshCancelled=false,childClosed=false;const input=request.action==='send'||request.action==='dismiss_notice';
   const done=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(refreshCancelled)error=Object.assign(Error(childClosed?'Codex view refresh cancelled after its worker closed.':'Codex view refresh cancelled; worker cleanup and focus restoration could not be confirmed. '+(error?.message||'')),{name:'AbortError',uncertain:false});if(error)reject(Object.assign(error,{uncertain:input&&(error.uncertain!==false),...(!input||error.uncertain===false?{notSent:true}:{})}));else resolve(value);};
   const abort=()=>{if(request.action==='refresh_observation'&&requestSent){refreshCancelled=true;return;}child.kill();done(Object.assign(Error('Codex chat control cancelled. Inspect the conversation before any retry.'),{name:'AbortError',uncertain:input}));};
   const timer=setTimeout(()=>{child.kill();done(Object.assign(Error('Codex chat control timed out. No automatic retry will be sent.'),{uncertain:input}));},input?45000:20000);
   signal?.addEventListener('abort',abort,{once:true});
   child.once('error',error=>done(Object.assign(error,{uncertain:false})));child.stdin.on('error',()=>{});
   child.stdout.on('data',chunk=>{out+=chunk;if(out.length>4_000_000){child.kill();done(Error('Codex accessibility response is too large to verify.'));}});child.stderr.on('data',chunk=>{err=(err+chunk).slice(-2000);});
   child.once('close',code=>{childClosed=true;let value;try{value=JSON.parse(out);}catch{}if(value?.ok)return done(null,value.result);done(Object.assign(Error(value?.error||'Codex desktop inspection failed ('+code+'): '+err),{uncertain:value?.uncertain??input,...(value?.uncertain===false&&value?.observation?{observation:value.observation}:{})}));});
   if(signal?.aborted)return abort();requestSent=true;child.stdin.end(JSON.stringify(request));
  });
 }
 async function status(){try{return await invoke({action:'discover'});}catch(error){return {available:false,targets:[],message:error.message};}}
 async function observe({targetId,signal}={}){
  if(typeof targetId!=='string'||!targetId.startsWith('codex-ui:'))throw Error('Choose the currently open Codex conversation first.');
  const startedAt=new Date().toISOString();let firstError;
  try{return await invoke({action:'observe',targetId},signal);}catch(error){if(signal?.aborted||error?.name==='AbortError'||! /\bHRESULT 0x80040201\b/i.test(String(error?.message||error)))throw error;firstError=error;}
  // Native inspection already rebuilds stale elements. Only one additional
  // read-only worker may recover a longer renderer transition; input actions
  // are never replayed and no cached observation substitutes for a fresh read.
  const recovery={action:'observe',recovered:false,attempts:1,retryDelayMs:readRetryDelayMs,startedAt,failures:[{attempt:1,error:String(firstError.message||firstError),at:new Date().toISOString()}],noInputRetried:true};
  try{
   await new Promise((resolve,reject)=>{let timer;const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(Object.assign(Error('Codex accessibility read cancelled after a stale snapshot.'),{name:'AbortError'}));};if(signal?.aborted)return abort();timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},readRetryDelayMs);signal?.addEventListener('abort',abort,{once:true});});
   signal?.throwIfAborted();recovery.attempts=2;
   const fresh=await invoke({action:'observe',targetId},signal);
   if(!fresh||fresh.targetId!==targetId||fresh.identity!==targetId)throw Error('The selected Codex conversation identity changed during the fresh accessibility read.');
   return {...fresh,readRecovery:{...recovery,recovered:true,completedAt:new Date().toISOString()}};
  }catch(error){
   const cancelled=signal?.aborted||error?.name==='AbortError';if(recovery.attempts===2)recovery.failures.push({attempt:2,error:String(error.message||error),at:new Date().toISOString()});
   throw Object.assign(Error(cancelled?'Codex accessibility read cancelled; no input was retried.':`Codex accessibility read failed after ${recovery.attempts} worker attempts. First error: ${firstError.message}. Final error: ${error.message}. No input was retried.`),{name:cancelled?'AbortError':'Error',uncertain:false,notSent:true,readRecovery:{...recovery,completedAt:new Date().toISOString(),...(cancelled?{cancelled:true}:{})}});
  }
 }
 async function send({targetId,expectedObservation,prompt,dispatchId,signal,preservePrompt=false}={}){
  if(!idleObservation(expectedObservation,targetId))throw Object.assign(Error('A fresh idle Codex observation with an empty composer is required.'),{uncertain:false,notSent:true});
  if(typeof preservePrompt!=='boolean')throw Object.assign(Error('preservePrompt must be a boolean.'),{uncertain:false,notSent:true});
  if(typeof prompt!=='string'||!prompt.trim()||typeof dispatchId!=='string'||!/^[a-f0-9-]{36}$/i.test(dispatchId))throw Object.assign(Error('A concrete prompt and unique dispatch ID are required.'),{uncertain:false,notSent:true});
  const current=await observe({targetId,signal});
  if(current?.targetId===targetId&&current.identity===targetId&&current.interruption?.blocking===true)throw Object.assign(Error('A Codex interruption appeared before sending. No prompt was typed.'),{uncertain:false,notSent:true,observation:current});
  if(!idleObservation(current,targetId)||current.fingerprint!==expectedObservation.fingerprint||current.assistantFingerprint!==expectedObservation.assistantFingerprint||current.transcript!==expectedObservation.transcript)throw Object.assign(Error('The selected chat changed before sending. No prompt was typed.'),{uncertain:false,notSent:true});
  const receipt=await invoke({action:'send',targetId,expected:{identity:current.identity,fingerprint:current.fingerprint},prompt,dispatchId,...(preservePrompt?{preservePrompt:true}:{})},signal);
  const after=receipt?.observation,marker='[Vanta task: '+dispatchId+']',submitted=marker+'\n\n'+(preservePrompt?prompt:prompt.trim());
  if(receipt&&'userMessageKeyFingerprint'in receipt&&(receipt.userMessageKeyFingerprint!==hash('vanta-dispatch:'+dispatchId)||after?.latestUserMessageKeyFingerprint!==receipt.userMessageKeyFingerprint))throw Object.assign(Error('The submitted message identity does not match this dispatch. Check Codex; it will not be resent automatically.'),{uncertain:true});
  if(receipt?.acknowledged!==true||receipt.dispatchId!==dispatchId||receipt.identity!==targetId||typeof receipt.receiptId!=='string'||!receipt.receiptId||typeof receipt.userMessageFingerprint!=='string'||!receipt.userMessageFingerprint||receipt.promptFingerprint!==hash(submitted)||!after||after.identity!==targetId||after.targetId!==targetId||after.draft!==''||after.fingerprint===current.fingerprint||after.transcript===current.transcript||typeof after.latestUser!=='string'||!after.latestUser.includes(marker)||receipt.userMessageFingerprint!==hash(after.latestUser))throw Object.assign(Error('Prompt submission could not be confirmed. Check Codex; it will not be resent automatically.'),{uncertain:true});
  return receipt;
 }
 async function dismissNotice({targetId,expectedObservation,signal}={}){
  if(!dismissableObservation(expectedObservation,targetId))throw Object.assign(Error('Only a verified informational Codex notice can be dismissed automatically.'),{uncertain:false,notActed:true});
  const current=await observe({targetId,signal});
  if(!dismissableObservation(current,targetId)||current.interruption.id!==expectedObservation.interruption.id)throw Object.assign(Error('The Codex notice changed before dismissal. No control was invoked.'),{uncertain:false,notActed:true});
  const interruptionId=current.interruption.id,receipt=await invoke({action:'dismiss_notice',targetId,expected:{identity:current.identity,interruptionId}},signal),after=receipt?.observation;
  if(receipt?.completed!==true||receipt.action!=='dismiss_notice'||receipt.interruptionId!==interruptionId||receipt.identity!==targetId||!after||after.targetId!==targetId||after.identity!==targetId||after.chatIdentityVerified!==true||typeof after.draft!=='string'||after.draft!==''||!['idle','running','needs_input','usage_exhausted','provider_error','unavailable'].includes(after.phase)||typeof after.transcript!=='string'||typeof after.fingerprint!=='string'||!after.fingerprint||after.interruption?.id===interruptionId)throw Object.assign(Error('The notice dismissal could not be verified. It will not be attempted again automatically.'),{uncertain:true});
  return receipt;
 }
 async function refreshObservation({targetId,expectedObservation,signal}={}){
  const before=expectedObservation;
  if(!before||before.targetId!==targetId||before.identity!==targetId||before.chatIdentityVerified!==true||before.phase!=='running'||before.draft!==''||before.hasQuestion!==false||before.interruption||typeof before.observationId!=='string'||!before.observationId)throw Object.assign(Error('A verified running Codex view with an empty composer is required before refreshing it.'),{notActed:true,notSent:true,uncertain:false});
  const receipt=await invoke({action:'refresh_observation',targetId,expected:{identity:before.identity,observationId:before.observationId}},signal),after=receipt?.observation;
  if(receipt?.completed!==true||receipt.action!=='refresh_observation'||receipt.identity!==targetId||typeof receipt.refreshed!=='boolean'||typeof receipt.reason!=='string'||!receipt.reason.trim()||!after||after.targetId!==targetId||after.identity!==targetId||typeof after.chatTitle!=='string'||!after.chatTitle||typeof after.chatIdentityVerified!=='boolean'||!['idle','running','needs_input','usage_exhausted','provider_error','unavailable'].includes(after.phase)||typeof after.transcript!=='string'||typeof after.fingerprint!=='string'||!after.fingerprint||typeof after.assistantFingerprint!=='string'||typeof after.latestAssistant!=='string'||typeof after.draft!=='string'||typeof after.sendAvailable!=='boolean'||typeof after.hasQuestion!=='boolean')throw Object.assign(Error('The refreshed Codex view could not be verified. No prompt was sent.'),{notSent:true,uncertain:false});
  return receipt;
 }
 return {status,listTargets:async()=>(await status()).targets,observe,send,dismissNotice,refreshObservation};
}
