import path from 'node:path';
import {spawn} from 'node:child_process';
import {lstat,realpath} from 'node:fs/promises';
import {StringDecoder} from 'node:string_decoder';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const METHODS=new Set(['initialize','account/read','account/rateLimits/read','account/rateLimitResetCredit/consume']);
const OUTCOMES=new Set(['reset','alreadyRedeemed','nothingToReset','noCredit']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const problem=(message,code='CODEX_USAGE_INVALID')=>Object.assign(Error(message),{code,uncertain:false,resetRequested:false});
const aborted=()=>Object.assign(problem('Codex usage request cancelled.','ABORT_ERR'),{name:'AbortError'});
const basicRedact=value=>String(value).replace(/\bBearer\s+[^\s,;"']+/gi,'Bearer [redacted]').replace(/\b(?:sk-|hf_)[A-Za-z0-9_-]{8,}\b/g,'[redacted]').replace(/\b(access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|password|secret)(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,'$1$2[redacted]');

/** Preserve the normal Codex home/auth store, but never inherit a desktop
 * session's control identity or silently select API-key authentication. */
export function codexUsageEnvironment(source=process.env){
 const env={...source};
 for(const key of Object.keys(env))if(/^(?:VANTA_|OPENAI_|AZURE_OPENAI_|BROWSER_USE_ACCESS_|CODEX_(?:APP_|INTERNAL_|REMOTE_|WINDOWS_|THREAD_ID$|PARENT_THREAD_ID$|SESSION_ID$|TOOL_CALL_ID$|TASK_WORKSPACE_VERIFYING_IDENTITY$|PERMISSION_PROFILE$|API_KEY$|ACCESS_TOKEN$|AUTH_TOKEN$))/i.test(key)||/(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|SECRET)$/i.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 return env;
}

async function discover(home){
 if(process.platform==='win32'){
  const arch=process.arch==='arm64'?'arm64':'x64',target=arch==='arm64'?'aarch64-pc-windows-msvc':'x86_64-pc-windows-msvc';
  for(const pkg of ['codex-win32-'+arch,'codex'])for(const folder of ['bin','codex']){
   const candidate=path.join(home,'.vanta-runtime','codex-cli','node_modules','@openai',pkg,'vendor',target,folder,'codex.exe');
   if(await lstat(candidate).then(info=>info.isFile()&&!info.isSymbolicLink()).catch(()=>false))return candidate;
  }
 }
 for(const folder of (process.env.PATH||process.env.Path||'').split(path.delimiter)){
  if(!folder)continue;const candidate=path.resolve(folder.replace(/^"|"$/g,''),process.platform==='win32'?'codex.exe':'codex');
  if(await lstat(candidate).then(info=>info.isFile()&&!info.isSymbolicLink()).catch(()=>false))return candidate;
 }
 throw problem('The official Codex CLI was not found. Install it in Vanta’s runtime or PATH.','CODEX_USAGE_UNAVAILABLE');
}

function optionalString(value,name){if(value==null)return null;if(typeof value!=='string')throw problem('Codex returned an invalid '+name+'.');return value;}
function seconds(value,name){if(value==null)return null;if(!Number.isSafeInteger(value)||value<0)throw problem('Codex returned an invalid '+name+'.');return value;}
function nullableBoolean(value,name){if(value==null)return null;if(typeof value!=='boolean')throw problem('Codex returned an invalid '+name+'.');return value;}
function windowSnapshot(value){
 if(value==null)return null;
 if(!object(value)||!Number.isSafeInteger(value.usedPercent)||value.usedPercent<0)throw problem('Codex returned an invalid usage percentage. Unknown usage cannot authorize a reset.');
 return {usedPercent:value.usedPercent,windowDurationMins:seconds(value.windowDurationMins,'window duration'),resetsAt:seconds(value.resetsAt,'window reset time')};
}
function bucketSnapshot(value){
 if(!object(value))throw problem('Codex returned an invalid usage bucket.');
 const result={limitId:optionalString(value.limitId,'limit ID'),limitName:optionalString(value.limitName,'limit name'),normalModelSlug:optionalString(value.normalModelSlug,'model slug'),primary:windowSnapshot(value.primary),secondary:windowSnapshot(value.secondary),planType:optionalString(value.planType,'plan type'),rateLimitReachedType:optionalString(value.rateLimitReachedType,'limit state'),spendControlReached:nullableBoolean(value.spendControlReached,'spend control state'),credits:null,individualLimit:null};
 if(value.credits!=null){if(!object(value.credits)||typeof value.credits.hasCredits!=='boolean'||typeof value.credits.unlimited!=='boolean')throw problem('Codex returned invalid credit balance details.');result.credits={hasCredits:value.credits.hasCredits,unlimited:value.credits.unlimited,balance:optionalString(value.credits.balance,'credit balance')};}
 if(value.individualLimit!=null){const item=value.individualLimit;if(!object(item)||!Number.isSafeInteger(item.remainingPercent)||typeof item.limit!=='string'||typeof item.used!=='string')throw problem('Codex returned an invalid individual limit.');result.individualLimit={limit:item.limit,used:item.used,remainingPercent:item.remainingPercent,resetsAt:seconds(item.resetsAt,'individual reset time')};}
 return result;
}
function resetCredits(value){
 if(value==null)return null;
 if(!object(value)||!Number.isSafeInteger(value.availableCount)||value.availableCount<0||value.credits!=null&&!Array.isArray(value.credits))throw problem('Codex returned invalid reset-credit details.');
 return {availableCount:value.availableCount,credits:value.credits==null?null:value.credits.map(item=>{
  if(!object(item)||typeof item.id!=='string'||!item.id||!['codexRateLimits','unknown'].includes(item.resetType)||!['available','redeeming','redeemed','unknown'].includes(item.status)||!Number.isSafeInteger(item.grantedAt)||item.grantedAt<0)throw problem('Codex returned an invalid reset-credit record.');
  return {id:item.id,resetType:item.resetType,status:item.status,grantedAt:item.grantedAt,expiresAt:seconds(item.expiresAt,'credit expiry'),title:optionalString(item.title,'credit title'),description:optionalString(item.description,'credit description')};
 })};
}

/** A private finite stdio session. There is deliberately no general request API
 * exposed to callers and no thread, turn, login, logout or account-switch method. */
function session({executable,home,spawnProcess,env,signal,timeoutMs,closeTimeoutMs,maxOutputBytes,clean}){
 if(signal?.aborted)throw aborted();
 let child;try{child=spawnProcess(executable,['app-server','--stdio','-c','forced_login_method="chatgpt"','-c','model_provider="openai"'],{cwd:home,env,windowsHide:true,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});}catch(error){throw problem('Could not start the Codex usage client: '+clean(error.message),'CODEX_USAGE_UNAVAILABLE');}
 let sequence=0,pendingText='',outputBytes=0,stderr='',closed=false,fatal=null,closing=false;
 const pending=new Map(),decoder=new StringDecoder('utf8');
 let resolveClosed;const closedPromise=new Promise(resolve=>{resolveClosed=resolve;});
 function fail(error){if(fatal)return;fatal=error;for(const entry of pending.values())entry.reject(error);pending.clear();}
 function write(value){if(signal?.aborted)throw aborted();if(fatal)throw fatal;if(closed||closing)throw problem('The Codex usage connection is closed.','CODEX_USAGE_CLOSED');child.stdin.write(JSON.stringify(value)+'\n');}
 function line(text){
  if(!text.trim())return;let value;try{value=JSON.parse(text);}catch{fail(problem('Codex usage returned malformed JSON.','CODEX_USAGE_PROTOCOL'));return;}
  if(!object(value)){fail(problem('Codex usage returned an invalid protocol message.','CODEX_USAGE_PROTOCOL'));return;}
  if(value.method){
   // A usage-only client never services approvals, auth-token requests or tools.
   if(value.id!==undefined)try{write({id:value.id,error:{code:-32601,message:'This client only reads usage and redeems an explicitly selected earned reset.'}});}catch(error){fail(error);}
   return;
  }
  const entry=pending.get(value.id);if(!entry)return;
  pending.delete(value.id);
  if(value.error){entry.reject(problem('Codex '+entry.method+' failed: '+clean(value.error.message||'protocol error'),'CODEX_USAGE_RPC'));return;}
  if(!Object.hasOwn(value,'result')){entry.reject(problem('Codex returned no result for '+entry.method+'.','CODEX_USAGE_PROTOCOL'));return;}
  entry.resolve(value.result);
 }
 child.stdout.on('data',chunk=>{outputBytes+=Buffer.byteLength(chunk);if(outputBytes>maxOutputBytes){fail(problem('Codex usage response exceeded its protocol size limit.','CODEX_USAGE_PROTOCOL'));return;}pendingText+=decoder.write(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));let at;while((at=pendingText.indexOf('\n'))>=0){line(pendingText.slice(0,at));pendingText=pendingText.slice(at+1);}});
 child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-16000);});
 child.stdin.on('error',error=>fail(problem('Codex usage input closed: '+clean(error.message),'CODEX_USAGE_CLOSED')));
 child.once('error',error=>fail(problem('Could not run Codex usage client: '+clean(error.message),'CODEX_USAGE_UNAVAILABLE')));
 child.once('close',(code)=>{closed=true;pendingText+=decoder.end();if(pendingText)line(pendingText);clearTimeout(timer);signal?.removeEventListener('abort',onAbort);if(pending.size)fail(problem('Codex usage client exited before replying'+(code==null?'':` (exit ${code})`)+(stderr.trim()?': '+clean(stderr.trim()):'.'),'CODEX_USAGE_CLOSED'));resolveClosed();});
 const onAbort=()=>fail(aborted());signal?.addEventListener('abort',onAbort,{once:true});
 const timer=setTimeout(()=>fail(problem('Codex usage request exceeded its deadline.','CODEX_USAGE_TIMEOUT')),timeoutMs);
 async function request(method,params,onDispatch){
  if(!METHODS.has(method))throw problem('Unsupported Codex usage method.');
  if(signal?.aborted)throw aborted();if(fatal)throw fatal;
  const id=++sequence;
  return await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject,method});try{onDispatch?.();write({id,method,params});}catch(error){pending.delete(id);reject(error);}});
 }
 async function waitClose(milliseconds){let waitTimer;try{return await Promise.race([closedPromise.then(()=>true),new Promise(resolve=>{waitTimer=setTimeout(()=>resolve(false),milliseconds);})]);}finally{clearTimeout(waitTimer);}}
 async function close(){
  closing=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);
  if(closed)return;
  try{child.stdin.end();}catch{}
  if(await waitClose(closeTimeoutMs))return;
  if(process.platform==='win32'&&Number.isSafeInteger(child.pid)&&child.pid>0){
   await new Promise(resolve=>{let settled=false;const done=()=>{if(!settled){settled=true;clearTimeout(killTimer);resolve();}};const killer=spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});const killTimer=setTimeout(()=>{try{killer.kill();}catch{}done();},closeTimeoutMs);killer.once('error',done);killer.once('close',done);});
  }else if(child.pid&&process.platform!=='win32'){try{process.kill(-child.pid,'SIGTERM');}catch{try{child.kill();}catch{}}}
  else try{child.kill();}catch{}
  if(!await waitClose(closeTimeoutMs))throw problem('Codex usage helper termination could not be confirmed.','CODEX_USAGE_CLOSE');
 }
 return {request,notify:(method,params)=>{if(method!=='initialized')throw problem('Unsupported Codex usage notification.');write({method,params});},close};
}

/** Uses existing ChatGPT authentication. The caller owns policy, durable reset
 * intent/idempotency and the reset-then-stop decision; this module never retries. */
export async function createCodexUsageClient({home,executable,spawnProcess=spawn,redact=value=>String(value),timeoutMs=20000,closeTimeoutMs=1500,maxOutputBytes=4*1024*1024,clockNow=Date.now,environment=process.env}={}){
 if(typeof home!=='string'||!path.isAbsolute(home)||typeof spawnProcess!=='function'||typeof redact!=='function'||typeof clockNow!=='function'||!Number.isFinite(timeoutMs)||timeoutMs<1||!Number.isFinite(closeTimeoutMs)||closeTimeoutMs<1||!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<256)throw problem('Invalid Codex usage client configuration.');
 const root=await realpath(home),clean=value=>basicRedact(redact(String(value)));
 if(executable!==undefined&&(typeof executable!=='string'||!path.isAbsolute(executable)))throw problem('An absolute Codex executable path is required.');
 let binary=executable;
 let busy=false,cleanupFailed=false;
 const stamp=()=>new Date(clockNow()).toISOString();
 async function account(connection,expectedAccountId){
  const result=await connection.request('account/read',{refreshToken:false});
  if(!object(result)||result.account?.type!=='chatgpt')throw problem('Codex usage requires the existing ChatGPT sign-in. No API key fallback or account switch was attempted.','CODEX_USAGE_AUTH');
  const accountId=result.workspaceRouting?.chatgptAccountId;
  if(typeof accountId!=='string'||!accountId.trim())throw problem('Codex did not identify the active ChatGPT account.','CODEX_USAGE_ACCOUNT');
  if(expectedAccountId&&accountId!==expectedAccountId)throw problem('The Codex ChatGPT account changed or does not match the selected desktop account.','CODEX_USAGE_ACCOUNT');
  return {accountId,planType:optionalString(result.account.planType,'account plan')};
 }
 async function readSnapshot(connection,{expectedAccountId,includeResetDetails=true}={}){
  const active=await account(connection,expectedAccountId),value=await connection.request('account/rateLimits/read',{excludeResetCreditDetails:!includeResetDetails});
  if(!object(value)||value.accountId!==active.accountId)throw problem('The usage response is not bound to the active ChatGPT account.','CODEX_USAGE_ACCOUNT');
  let byId=null;if(value.rateLimitsByLimitId!=null){if(!object(value.rateLimitsByLimitId))throw problem('Codex returned invalid usage buckets.');byId=Object.fromEntries(Object.entries(value.rateLimitsByLimitId).map(([key,bucket])=>[key,bucketSnapshot(bucket)]));}
  const result={source:'codex-app-server',observedAt:stamp(),...active,ordinaryUsageAllowed:nullableBoolean(value.ordinaryUsageAllowed,'ordinary usage permission'),rateLimits:bucketSnapshot(value.rateLimits),rateLimitsByLimitId:byId,rateLimitResetCredits:resetCredits(value.rateLimitResetCredits)};
  await account(connection,active.accountId);return result;
 }
 async function transact(work,{signal,state={sent:false,known:false}}={}){
  if(busy)throw problem('A Codex usage request is already in progress.','CODEX_USAGE_BUSY');
  if(cleanupFailed)throw problem('The previous Codex usage helper termination was not confirmed. No new request was started.','CODEX_USAGE_CLOSE');
  if(signal?.aborted)throw aborted();busy=true;let connection,result,error;
  try{
   binary??=await discover(root);
   if(signal?.aborted)throw aborted();
   if(spawnProcess===spawn&&!await lstat(binary).then(info=>info.isFile()&&!info.isSymbolicLink()).catch(()=>false))throw problem('The Codex usage executable is missing.','CODEX_USAGE_UNAVAILABLE');
   connection=session({executable:binary,home:root,spawnProcess,env:codexUsageEnvironment(environment),signal,timeoutMs,closeTimeoutMs,maxOutputBytes,clean});
   await connection.request('initialize',{clientInfo:{name:'vanta_usage_client',title:'Vanta usage monitor',version:'1.0.0'},capabilities:{experimentalApi:true}});connection.notify('initialized',{});
   result=await work(connection);
  }catch(cause){error=Object.assign(Error(clean(cause?.message||cause)),{name:cause?.name||'Error',code:cause?.code||'CODEX_USAGE_FAILED',uncertain:state.sent&&!state.known,resetRequested:state.sent});if(state.known)error.resetOutcome=state.outcome;}
  finally{try{await connection?.close();}catch(cause){cleanupFailed=true;if(error)error.cleanupError=clean(cause.message);else if(state.known&&result)result={...result,cleanupWarning:clean(cause.message)};else error=Object.assign(problem(clean(cause.message),cause.code),{uncertain:state.sent&&!state.known,resetRequested:state.sent,...(state.known?{resetOutcome:state.outcome}:{})});}busy=false;}
  if(error)throw error;return result;
 }
 function expected(value,required=false){if(value===undefined&&!required)return;if(typeof value!=='string'||!value.trim()||value!==value.trim())throw problem('The exact expected Codex account ID is required.','CODEX_USAGE_ACCOUNT');}
 return {
  read:async({expectedAccountId,signal,includeResetDetails=true}={})=>{expected(expectedAccountId);if(typeof includeResetDetails!=='boolean')throw problem('includeResetDetails must be a boolean.');return await transact(connection=>readSnapshot(connection,{expectedAccountId,includeResetDetails}),{signal});},
  consumeReset:async({expectedAccountId,creditId,idempotencyKey,signal}={})=>{
   expected(expectedAccountId,true);
   if(typeof creditId!=='string'||!creditId.trim()||creditId!==creditId.trim())throw problem('An exact reset credit ID is required.');
   if(typeof idempotencyKey!=='string'||!UUID.test(idempotencyKey))throw problem('A persisted UUID idempotency key is required for this reset attempt.');
   const state={sent:false,known:false};
   return await transact(async connection=>{
    const before=await readSnapshot(connection,{expectedAccountId,includeResetDetails:true});
    const codex=before.rateLimitsByLimitId?.codex||(before.rateLimits.limitId==='codex'?before.rateLimits:null);
    if(!codex||(codex.limitId!==null&&codex.limitId!=='codex')||before.ordinaryUsageAllowed!==false||![codex.primary,codex.secondary].some(window=>window!==null&&Number.isSafeInteger(window.usedPercent)&&window.usedPercent>=100))throw problem('A reset requires a fresh, account-verified Codex limit at zero remaining and ordinaryUsageAllowed=false.','CODEX_USAGE_NOT_EXHAUSTED');
    const matches=before.rateLimitResetCredits?.credits?.filter(item=>item.id===creditId)||[];
    if(matches.length!==1||before.rateLimitResetCredits.availableCount<1)throw problem('The exact selected reset credit was not found uniquely in the fresh account response.','CODEX_USAGE_CREDIT');
    const credit=matches[0];
    if(credit.status!=='available'||credit.resetType!=='codexRateLimits'||credit.expiresAt!==null&&credit.expiresAt*1000<=clockNow())throw problem('The selected reset credit is unavailable, expired or not a Codex reset. No substitute credit was selected.','CODEX_USAGE_CREDIT');
    if(signal?.aborted)throw aborted();
    const response=await connection.request('account/rateLimitResetCredit/consume',{idempotencyKey,creditId},()=>{state.sent=true;});
    if(!object(response)||!OUTCOMES.has(response.outcome))throw problem('Codex did not return a recognized reset outcome.','CODEX_USAGE_PROTOCOL');
    state.known=true;state.outcome=response.outcome;
    let after=null,confirmationError=null;
    try{after=await readSnapshot(connection,{expectedAccountId,includeResetDetails:true});}catch(error){confirmationError=clean(error.message);}
    return {outcome:response.outcome,accountId:expectedAccountId,creditId,idempotencyKey,observedAt:stamp(),before,after,...(confirmationError?{confirmationError}:{})};
   },{signal,state});
  }
 };
}
