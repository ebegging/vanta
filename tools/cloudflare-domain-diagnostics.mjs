const TYPES={A:1,NS:2,CNAME:5,SOA:6,MX:15,TXT:16,AAAA:28,DS:43,CAA:257};
const CODES={1:'DNS_FORMERR',2:'DNS_SERVFAIL',3:'DNS_NXDOMAIN',4:'DNS_NOTIMP',5:'DNS_REFUSED'};
export function exactHostname(value){
 const name=String(value||'').trim().toLowerCase().replace(/\.$/,'');
 if(name.length>253||!name.includes('.')||!name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))throw Object.assign(Error('Use an exact hostname without a URL, wildcard or path.'),{status:400});
 return name;
}
const ns=value=>String(value||'').trim().toLowerCase().replace(/\.$/,'');
async function boundedJSON(response,limit){
 if(Number(response.headers?.get('content-length'))>limit)throw Error('DNS response exceeded the size limit.');
 if(!response.body?.getReader){const text=await response.text();if(Buffer.byteLength(text)>limit)throw Error('DNS response exceeded the size limit.');return JSON.parse(text);}
 const reader=response.body.getReader(),parts=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw Error('DNS response exceeded the size limit.');}parts.push(value);}}finally{reader.releaseLock();}
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
export async function inspectPublicDNS(value,{signal,fetchImpl=globalThis.fetch,timeoutMs=5000}={}){
 const hostname=exactHostname(value),answers={},errors={},queries={};
 async function query(type,checkingDisabled=false){
  signal?.throwIfAborted();
  const url=new URL('https://cloudflare-dns.com/dns-query');url.searchParams.set('name',hostname);url.searchParams.set('type',type);url.searchParams.set('do','true');if(checkingDisabled)url.searchParams.set('cd','true');
  try{
   const response=await fetchImpl(url.href,{method:'GET',headers:{Accept:'application/dns-json'},redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)});
   if(!response.ok)throw Error('Public DNS resolver HTTP '+response.status);
   const body=await boundedJSON(response,256000);if(!Number.isInteger(body.Status)||body.Status<0||body.Status>15)throw Error('Public DNS resolver returned an invalid status.');
   const records=(Array.isArray(body.Answer)?body.Answer:[]).filter(record=>record.type===TYPES[type]&&typeof record.data==='string'&&ns(record.name)===hostname).slice(0,200).map(record=>({name:ns(record.name),type,ttl:Number.isSafeInteger(record.TTL)?record.TTL:null,data:record.data.slice(0,8192)}));
   return {status:body.Status,authenticated:body.AD===true,checkingDisabled,records};
  }catch(error){if(signal?.aborted)throw signal.reason||error;return {status:null,checkingDisabled,records:[],error:{code:error.name==='TimeoutError'||error.name==='AbortError'?'DNS_TIMEOUT':'DNS_QUERY_ERROR',message:String(error.message).slice(0,250)}};}
 }
 await Promise.all(Object.keys(TYPES).map(async type=>{
  const result=await query(type);queries[type]=result;
  if(result.error){errors[type]=result.error;return;}
  if(result.status!==0){errors[type]={code:CODES[result.status]||'DNS_STATUS_'+result.status,status:result.status,message:'Public DNS resolver returned '+(CODES[result.status]||result.status)+' for '+type+'.'};return;}
  answers[type]=result.records.map(record=>['NS','CNAME'].includes(type)?ns(record.data):type==='MX'?{priority:Number(record.data.split(/\s+/)[0]),exchange:ns(record.data.split(/\s+/).slice(1).join(' '))}:type==='TXT'?[record.data]:record.data);
 }));
 let dnssecValidationContrast=null;
 if(queries.NS?.status===2){const unsigned=await query('NS',true);dnssecValidationContrast={validatingStatus:2,checkingDisabledStatus:unsigned.status,checkingDisabledRecords:unsigned.records.map(record=>ns(record.data)),error:unsigned.error||null,possibleValidationFailure:unsigned.status===0&&unsigned.records.length>0};}
 return {success:true,status:'observed',hostname,resolver:'https://cloudflare-dns.com/dns-query',answers,errors,queries,dnssecValidationContrast,resolves:Boolean(answers.A?.length||answers.AAAA?.length||answers.CNAME?.length),observedAt:new Date().toISOString(),message:'These are bounded public DNS observations, not a complete registrar DNS export. SERVFAIL is a resolver/validation failure, not evidence of expiry or completed Cloudflare hosting.'};
}
export async function inspectRegistration(value,{signal,fetchImpl=globalThis.fetch,timeoutMs=5000}={}){
 const hostname=exactHostname(value),tld=hostname.split('.').at(-1);
 if(!['com','net'].includes(tld))return {success:false,status:'unsupported',hostname,message:'Registry RDAP fallback is available for .com and .net domains; no registrar or registration state was inferred.'};
 const url='https://rdap.verisign.com/'+tld+'/v1/domain/'+encodeURIComponent(hostname);
 try{
  signal?.throwIfAborted();const response=await fetchImpl(url,{method:'GET',headers:{Accept:'application/rdap+json, application/json'},redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)});
  if(!response.ok)throw Error('Registry RDAP HTTP '+response.status);
  const body=await boundedJSON(response,512000);if(ns(body.ldhName)!==hostname)throw Error('Registry RDAP returned an unexpected domain identity.');
  const entity=(body.entities||[]).find(item=>Array.isArray(item.roles)&&item.roles.includes('registrar'));
  const registrarName=entity?.vcardArray?.[1]?.find(item=>Array.isArray(item)&&['fn','org'].includes(item[0])&&typeof item[3]==='string')?.[3]?.slice(0,200)||null;
  const statuses=(body.status||[]).filter(item=>typeof item==='string').slice(0,30),transferLocked=statuses.some(item=>item.toLowerCase().replace(/[\s_-]/g,'')==='clienttransferprohibited');
  return {success:true,status:'observed',hostname,registrarName,registrarId:(entity?.publicIds||[]).find(item=>/iana registrar id/i.test(item.type||''))?.identifier||null,nameservers:[...new Set((body.nameservers||[]).map(item=>ns(item.ldhName)).filter(Boolean))].sort(),statuses,transferLocked,delegationSigned:typeof body.secureDNS?.delegationSigned==='boolean'?body.secureDNS.delegationSigned:null,provenanceURL:url,dnsResolutionVerified:false,message:'Registry RDAP records identify the registrar and registered nameservers. This is separate from successful public DNS resolution and does not establish Cloudflare zone activation.'};
 }catch(error){if(signal?.aborted)throw signal.reason||error;return {success:false,status:'unavailable',hostname,provenanceURL:url,error:String(error.message).slice(0,250),message:'Registry RDAP information could not be verified; no registrar state was inferred.'};}
}
export function migrationSummary({hostname,zone,publicDNS,dnsRecords,dnssec,registrar,registration,setup}={}){
 const assigned=[...new Set((zone?.nameservers||zone?.zone?.nameservers||[]).map(ns))].sort(),observed=[...new Set((publicDNS?.answers?.NS||[]).map(ns))].sort();
 const knownNS=publicDNS?.queries?.NS?.status===0,matches=knownNS&&assigned.length>0&&assigned.length===observed.length&&assigned.every((name,index)=>name===observed[index]);
 const registryNameservers=registration?.success===true?registration.nameservers||[]:[],registryMatches=registryNameservers.length>0&&assigned.length>0&&registryNameservers.length===assigned.length&&registryNameservers.every((name,index)=>name===assigned[index]);
 const delegation={observed,assigned,matches,verified:matches&&zone?.active===true,observationAvailable:knownNS,registryNameservers,registryMatches,registryDNSResolutionVerified:false};
 const accessible=dnsRecords?.success===true?true:dnsRecords?.status==='needs_permission'&&[401,403].includes(dnsRecords.httpStatus)?false:null,blockers=[],nextSteps=[],warnings=[];
 const block=(code,message,extra={})=>blockers.push({code,message,...extra});
 if(setup)block('cloudflare_connection_required',setup.message);
 else if(zone?.success===false)block(zone.status==='needs_permission'?'zone_permission_required':'zone_not_available',zone.message||zone.error||'The exact Cloudflare zone could not be inspected.',{requiredPermission:zone.requiredPermission});
 else if(!assigned.length)block('assigned_nameservers_unknown','Cloudflare has not returned the assigned nameservers for this exact zone.');
 else if(!knownNS)block('public_dns_unverified','Public NS lookup did not return a successful answer. Inspect its exact resolver status before changing DNS.',{resolverError:publicDNS?.errors?.NS||null});
 else if(!matches)block('nameservers_mismatch','The observed public nameservers do not match this account’s assigned Cloudflare nameservers. Change the delegation at the current registrar only after reviewing the existing DNS inventory.');
 else if(!zone?.active)block('cloudflare_zone_pending','The assigned nameservers are observed, but Cloudflare still reports the zone pending. Request an activation recheck, then inspect its status.');
 if(assigned.length&&registryNameservers.length&&!registryMatches)block('registry_nameservers_mismatch','The registry records still delegate this domain to '+registryNameservers.join(' and ')+', which differ from this account’s assigned Cloudflare nameservers. Update the delegation at '+(registration.registrarName||'the current registrar')+' after reviewing the DNS inventory. Registry information does not establish successful DNS resolution.');
 if(!setup&&!accessible)block(dnsRecords?.status==='needs_permission'?'dns_records_permission_required':'dns_records_unverified',dnsRecords?.message||dnsRecords?.error||'Cloudflare DNS records could not be inspected.',{requiredPermission:dnsRecords?.requiredPermission||'Zone → DNS → Read (or Edit), scoped to this domain',httpStatus:dnsRecords?.httpStatus||null});
 const ds=publicDNS?.answers?.DS||[],contrast=publicDNS?.dnssecValidationContrast;
 if(ds.length&&contrast?.possibleValidationFailure)block('dnssec_validation_failure_likely','Validating NS lookup fails, a checking-disabled lookup succeeds, and public DS records exist. This is evidence of a DNSSEC delegation mismatch; review the old registrar DS records and current signing keys before changing them.');
 else if(ds.length&&dnssec?.success===true&&dnssec.dnssec?.status==='disabled')block('dnssec_review_required','Public DS records exist while this Cloudflare zone reports DNSSEC disabled. Review the registrar’s DS delegation before nameserver changes; do not remove records automatically.');
 if(dnssec?.success===false)warnings.push({code:'cloudflare_dnssec_unverified',message:dnssec.message||dnssec.error||'Cloudflare DNSSEC settings could not be read.',requiredPermission:dnssec.requiredPermission||null});
 if(registrar?.success===false)warnings.push({code:'registrar_eligibility_unverified',message:registrar.message||registrar.error||'Registrar transfer eligibility is not available.'});
 if(!publicDNS?.resolves)warnings.push({code:'website_address_unverified',message:'No successful A/AAAA/CNAME answer was observed. This alone does not identify the website host or prove the site expired.'});
 if(dnsRecords?.truncated)block('dns_inventory_incomplete','The Cloudflare DNS listing is truncated. Inspect a narrowed inventory before migrating records.');
 nextSteps.push('Review/export the current registrar’s complete DNS inventory, including mail, verification and subdomain records, before changing nameservers. Public queries do not enumerate every record.');
 if(blockers.some(item=>/permission/.test(item.code)))nextSteps.push('Update the saved Cloudflare token’s account/zone scope and required permissions in Settings, then Save & verify; do not paste the token into chat.');
 if(assigned.length&&!delegation.verified)nextSteps.push('At the current registrar, compare the domain’s nameservers with '+assigned.join(' and ')+'. Cloudflare API tools cannot change an external registrar’s nameservers.');
 if(blockers.some(item=>item.code.startsWith('dnssec_')))nextSteps.push('Inspect registrar DS/DNSSEC configuration and the matching DNSKEY/DS values. Preserve the original settings and verify the intended change before editing them.');
 nextSteps.push('Re-run migration status after delegation changes. Cloudflare DNS activation, registrar registration transfer, Pages hosting and actual website behavior require separate evidence.');
 const permission=blockers.some(item=>/permission/.test(item.code)),success=blockers.length===0;
 return {success,recoverable:!success,status:setup?'needs_setup':success?'ready':permission?'needs_permission':blockers.some(item=>item.code.endsWith('nameservers_mismatch'))?'needs_nameservers':'needs_attention',hostname,zone:zone||null,publicDNS,delegation,dnsRecords:{...(dnsRecords||{}),accessible},dnssec:dnssec||null,registrar:registrar||null,registration:registration||null,blockers,warnings,nextSteps,dnsInventoryComplete:false,hostingVerified:false,registrarTransferVerified:false,message:success?'Cloudflare DNS reads and public delegation are verified. Website hosting and registrar registration transfer remain separate and unverified by this diagnostic.':'Cloudflare migration diagnostics found '+blockers.length+' blocking check'+(blockers.length===1?'':'s')+'. '+blockers.map(item=>item.message).join(' ')};
}
