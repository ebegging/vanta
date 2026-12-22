import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {createCloudflareHosting} from './cloudflare-hosting.mjs';
import {inspectPublicDNS,inspectRegistration,migrationSummary} from './cloudflare-domain-diagnostics.mjs';

const needs=(status,message,extra={})=>({success:false,recoverable:true,status,message,...extra});
function hostname(value){const name=String(value||'').toLowerCase().replace(/\.$/,'');if(name.length>253||!name.includes('.')||!name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))throw Error('Use an exact hostname without a URL, wildcard or path.');return name;}
export function createCloudflareAgent({home,nodeBinary,npmCli,protect,unprotect,resolveProject,resolveWorkspace,fetchImpl=fetch,dnsFetchImpl=globalThis.fetch}={}){
 const filename=path.join(home,'data','credentials.cloudflare.json');
 const api=createCloudflareHosting({home,nodeBinary,npmCli,fetchImpl});
 let config=null,keyCache=null,queue=Promise.resolve();
 const clean=text=>String(text||'').split(keyCache||'\0no-key\0').join('[REDACTED]').replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]').slice(0,1500);
 async function load(){if(config)return;try{const saved=JSON.parse(await readFile(filename,'utf8'));config={enabled:saved.enabled===true,accountId:/^[a-f0-9]{32}$/i.test(saved.accountId||'')?saved.accountId:'',encryptedToken:typeof saved.encryptedToken==='string'?saved.encryptedToken:null,verifiedAt:saved.verifiedAt||null,permissions:saved.permissions||{},capabilityErrors:saved.capabilityErrors||{},dnsRecordsScope:saved.dnsRecordsScope||null,projectCount:saved.projectCount??null,error:typeof saved.error==='string'?saved.error:null};}catch(error){if(error.code!=='ENOENT')throw Error('Cloudflare connection settings could not be read; they were preserved.');config={enabled:false,accountId:'',encryptedToken:null,verifiedAt:null,permissions:{},capabilityErrors:{},dnsRecordsScope:null,projectCount:null,error:null};}}
 async function key(){await load();if(config.encryptedToken&&!keyCache)keyCache=await unprotect(config.encryptedToken);return keyCache||'';}
 async function save(next){await mkdir(path.dirname(filename),{recursive:true});const temp=filename+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify({...next,tokenProtection:'Windows DPAPI CurrentUser'},null,2),{mode:0o600});await rename(temp,filename);config=next;}
 async function state(){await load();const runner=await (api.runtimeStatus?api.runtimeStatus():api.runtime());return {enabled:config.enabled,hasToken:Boolean(config.encryptedToken),accountId:config.accountId,status:config.error?'error':config.encryptedToken&&config.verifiedAt?'verified':'unconfigured',error:config.error,verifiedAt:config.verifiedAt,permissions:config.permissions,capabilityErrors:config.capabilityErrors,dnsRecordsScope:config.dnsRecordsScope,projectCount:config.projectCount,wrangler:{installed:runner.ready===true,version:runner.version||runner.pinnedVersion||null,reason:runner.reason||null},storage:'Windows DPAPI CurrentUser',supported:'Cloudflare DNS and Pages',domainHint:'example.com'};}
 function accessFields(result){return {permissions:{pages:result.pagesAccessible===true,zones:result.zonesAccessible===true,dnsRecords:typeof result.dnsRecordsAccessible==='boolean'?result.dnsRecordsAccessible:null},capabilityErrors:result.capabilityErrors||result.permissionErrors||{},dnsRecordsScope:result.dnsRecordsScope||null};}
 async function verify(token,accountId){if(!/^[a-f0-9]{32}$/i.test(accountId||''))throw Object.assign(Error('Enter the 32-character Cloudflare Account ID.'),{status:400});if(!token)throw Object.assign(Error('Enter a Cloudflare API token. The OpenAI API key is a separate credential.'),{status:400});const result=await api.status({token,accountId});if(result.success!==true)throw Object.assign(Error(result.message||'Cloudflare did not accept this connection.'),{status:400});return result;}
 async function update(body){const job=queue.catch(()=>{}).then(async()=>{await load();if(!body||typeof body!=='object'||Array.isArray(body))throw Object.assign(Error('Cloudflare settings must be an object.'),{status:400});const next={...config};if(Object.hasOwn(body,'enabled'))next.enabled=body.enabled===true;if(Object.hasOwn(body,'accountId'))next.accountId=String(body.accountId||'').trim();const supplied=typeof body.apiToken==='string'?body.apiToken.trim():'';if(supplied&&(supplied.length<8||supplied.length>4096||/\s/.test(supplied)))throw Object.assign(Error('Enter a Cloudflare API token without whitespace.'),{status:400});const token=supplied||await key();if(token){const result=await verify(token,next.accountId);next.error=null;next.verifiedAt=new Date().toISOString();Object.assign(next,accessFields(result));next.projectCount=result.projectCountObserved??null;if(supplied)next.encryptedToken=await protect(supplied);}else if(next.enabled)throw Object.assign(Error('Enter the Cloudflare Account ID and API token before enabling Cloudflare tools.'),{status:400});await save(next);if(supplied)keyCache=supplied;return state();});queue=job;return job;}
 async function verifySaved(){const job=queue.catch(()=>{}).then(async()=>{await load();try{const result=await verify(await key(),config.accountId);await save({...config,error:null,verifiedAt:new Date().toISOString(),...accessFields(result),projectCount:result.projectCountObserved??null});return state();}catch(error){if(config.encryptedToken)await save({...config,error:clean(error.message)});throw error;}});queue=job;return job;}
 async function removeToken(){const job=queue.catch(()=>{}).then(async()=>{await load();await save({...config,enabled:false,encryptedToken:null,verifiedAt:null,permissions:{},capabilityErrors:{},dnsRecordsScope:null,projectCount:null,error:null});keyCache=null;return state();});queue=job;return job;}
 async function credentials(){await load();if(!config.enabled||!config.encryptedToken)return needs('needs_setup','Connect your Cloudflare account in Settings → Cloudflare connection, save and verify its Account ID/API token, and enable Cloudflare tools. No account change or deployment was made.');return {token:await key(),accountId:config.accountId};}
 const dnsInspect=(raw,signal)=>inspectPublicDNS(raw,{signal,fetchImpl:dnsFetchImpl});
 async function observeAccess(auth,result){
  const job=queue.catch(()=>{}).then(async()=>{await load();if(config.accountId!==auth.accountId||await key()!==auth.token)return;await save({...config,...accessFields(result),verifiedAt:new Date().toISOString(),error:null});});queue=job;await job;
 }
 async function observeDNS(auth,result,scope){
  if(result.success!==true&&result.status!=='needs_permission')return;
  const job=queue.catch(()=>{}).then(async()=>{await load();if(config.accountId!==auth.accountId||await key()!==auth.token)return;
   const capabilityErrors={...config.capabilityErrors};if(result.success===true)delete capabilityErrors.dnsRecords;else capabilityErrors.dnsRecords={message:clean(result.message||result.error),httpStatus:result.httpStatus||null,code:result.code||null,requiredPermission:result.requiredPermission||'Zone → DNS → Read (or Edit), scoped to this domain'};
   await save({...config,permissions:{...config.permissions,dnsRecords:result.success===true},capabilityErrors,dnsRecordsScope:{probed:true,...scope}});
  });queue=job;await job;
 }
 async function readOperation(action,signal){try{return await action();}catch(error){if(signal?.aborted)throw signal.reason||error;return needs([401,403].includes(error.httpStatus)?'needs_permission':'needs_attention',clean(error.message),{error:clean(error.message),httpStatus:error.httpStatus||null,code:error.code||null,requiredPermission:error.requiredPermission||null});}}
 async function diagnose(raw,signal){
  const name=hostname(raw),publicReads=Promise.all([dnsInspect(name,signal),inspectRegistration(name,{signal,fetchImpl:dnsFetchImpl})]);
  publicReads.catch(()=>{}); // An early cancellation still propagates when awaited below.
  // Public observations never receive the saved Cloudflare account credential.
  const auth=await credentials();
  if(auth.success===false){const [publicDNS,registration]=await publicReads;return migrationSummary({hostname:name,publicDNS,registration,setup:auth});}
  const zone=await readOperation(()=>api.zone({...auth,hostname:name,signal}),signal);
  let records,dnssec;
  if(zone.success===true&&zone.zoneId){
   [records,dnssec]=await Promise.all([
    readOperation(()=>api.dnsRecords({...auth,zoneId:zone.zoneId,signal}),signal),
    readOperation(()=>api.dnssec({...auth,hostname:name,signal}),signal)
   ]);
   await observeDNS(auth,records,{hostname:name,zoneId:zone.zoneId});
  }
  const [publicDNS,registration]=await publicReads;
  return migrationSummary({hostname:name,zone,publicDNS,registration,dnsRecords:records,dnssec});
 }
 async function execute(name,args,{signal,workspace,runEnabled=false,allowDNSReplace=false}={}){
  try{
   if(name==='cloudflare_dns_inspect')return await dnsInspect(args.hostname,signal);
   if(name==='cloudflare_migration_status')return await diagnose(args.hostname,signal);
   if(name==='cloudflare_preflight')return await api.preflight({projectRoot:args.project?await resolveProject(args.project):await resolveWorkspace(workspace),directory:args.directory});
   const auth=await credentials();if(auth.success===false)return auth;
   if(name==='cloudflare_status'){const result=await api.status({...auth,hostname:args.hostname,signal});if(result.success===true)await observeAccess(auth,result);return {...result,hasToken:true,enabled:config.enabled};}
   if(name==='cloudflare_registrar_check')return await api.registrarCheck({...auth,hostname:hostname(args.hostname),signal});
   if(name==='cloudflare_registrar_status')return await api.registrarStatus({...auth,hostname:hostname(args.hostname),signal});
   if(name==='cloudflare_zone_activation_check')return await api.activationCheck({...auth,hostname:hostname(args.hostname),signal});
   if(name==='cloudflare_projects')return await api.projects({...auth,signal});
   if(name==='cloudflare_deploy')return await api.deploy({...auth,signal,projectRoot:args.project?await resolveProject(args.project):await resolveWorkspace(workspace),projectName:args.projectName,directory:args.directory,branch:args.branch||'main',allowCreate:args.allowCreate===true,installAllowed:runEnabled});
   if(name==='cloudflare_deployment_status')return await api.deployment({...auth,signal,projectName:args.projectName,id:args.deploymentId,jobId:args.jobId});
   if(['cloudflare_domain_status','cloudflare_domain_attach'].includes(name))return await api.domain({...auth,signal,projectName:args.projectName,hostname:args.hostname,attach:name==='cloudflare_domain_attach'});
   if(['cloudflare_zone_status','cloudflare_zone_create','cloudflare_dns_records','cloudflare_dns_update'].includes(name)){
    const domain=hostname(args.hostname);const result=await api.zone({...auth,signal,hostname:domain,create:name==='cloudflare_zone_create'});
    if(name==='cloudflare_zone_status'||name==='cloudflare_zone_create'||result.success===false)return result;
    const zone=result.zone||result;const zoneId=zone.zoneId||zone.id||result.zoneId;
    if(!zoneId)return needs('needs_input','Cloudflare has not returned a zone for this hostname. Inspect zone status before changing records.');
    if(name==='cloudflare_dns_records'){const records=await api.dnsRecords({...auth,signal,zoneId});await observeDNS(auth,records,{hostname:domain,zoneId});return records;}
    const recordName=String(args.name==='@'?domain:args.name||'').toLowerCase().replace(/\.$/,'');if(recordName.length>253||!recordName.split('.').every((label,index)=>label==='*'&&index===0||/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))||recordName!==domain&&!recordName.endsWith('.'+domain))throw Error('The DNS record name must belong to the explicitly requested zone.');
    if(args.replace===true&&!allowDNSReplace)return needs('needs_input','Replacing an existing DNS record requires an explicit replacement instruction for this exact record and value. Inspect the existing records and request the intended change.',{hostname:domain,recordName});
    return await api.configureDNS({...auth,signal,zoneId,type:args.type,name:recordName,content:args.content,ttl:args.ttl??1,priority:args.priority,proxied:args.proxied,replace:args.replace===true&&allowDNSReplace});
   }
   throw Error('Unknown Cloudflare tool.');
  }catch(error){error.message=clean(error.message);throw error;}
 }
 return {state,update,verifySaved,removeToken,execute,diagnose};
}
