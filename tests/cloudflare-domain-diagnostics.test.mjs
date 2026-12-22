import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {inspectPublicDNS,inspectRegistration,migrationSummary} from '../tools/cloudflare-domain-diagnostics.mjs';
import {createCloudflareAgent} from '../tools/cloudflare-agent.mjs';
const ACCOUNT='a'.repeat(32),ZONE='b'.repeat(32),TOKEN='fixture-diagnostic-test-token-secret';
const assigned=['elsa.ns.cloudflare.com','major.ns.cloudflare.com'],old=['etta.ns.cloudflare.com','rohin.ns.cloudflare.com'];
const types={A:1,NS:2,CNAME:5,SOA:6,MX:15,TXT:16,AAAA:28,DS:43,CAA:257};
const zone={id:ZONE,name:'example.com',status:'pending',name_servers:assigned,account:{id:ACCOUNT}};
function apiJSON(result,status=200){return new Response(JSON.stringify({success:status<400,result,...(status>=400?{errors:[{code:10000,message:'Denied '+TOKEN}]}:{})}),{status});}
function publicFetch({failure=false,ds=[],cdSuccess=false,registryNS=assigned,wrongIdentity=false,calls=[]}={}){
 return async(raw,options)=>{
  const url=new URL(raw);calls.push({url:raw,options});assert.equal(options.headers.Authorization,undefined);assert.equal(options.redirect,'error');
  if(url.origin==='https://rdap.verisign.com')return new Response(JSON.stringify({ldhName:wrongIdentity?'other.com':'EXAMPLE.COM',nameservers:registryNS.map(ldhName=>({ldhName})),status:['client transfer prohibited','client update prohibited'],secureDNS:{delegationSigned:false},entities:[{roles:['registrar'],publicIds:[{type:'IANA Registrar ID',identifier:'146'}],vcardArray:['vcard',[['fn',{},'text','GoDaddy.com, LLC'],['email',{},'text','not-returned@example.invalid']]]}]}));
  assert.equal(url.origin,'https://cloudflare-dns.com');assert.equal(url.pathname,'/dns-query');assert.equal(options.headers.Accept,'application/dns-json');assert.equal(url.searchParams.get('name'),'example.com');
  const type=url.searchParams.get('type'),checkingDisabled=url.searchParams.get('cd')==='true',bad=failure&&!(checkingDisabled&&cdSuccess)&&type!=='DS';
  const data=type==='NS'?assigned:type==='A'?['192.0.2.1']:type==='MX'?['10 mail.example.com.']:type==='TXT'?['"v=spf1 -all"']:type==='DS'?ds:[];
  return new Response(JSON.stringify({Status:bad?2:0,AD:false,Answer:bad?[]:data.map(data=>({name:'example.com.',type:types[type],TTL:300,data}))}));
 };
}
async function fixture(t,{connected=true,recordsDenied=false,zoneStatus='pending',publicOptions={},delayRecords}={}){
 const home=await mkdtemp(path.join(os.tmpdir(),'vanta-cf-diagnostics-'));t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await mkdir(path.join(home,'data'));
 if(connected)await writeFile(path.join(home,'data/credentials.cloudflare.json'),JSON.stringify({enabled:true,accountId:ACCOUNT,encryptedToken:'encrypted-fixture',verifiedAt:'2026-11-07T00:00:00Z',permissions:{pages:true,zones:true}}));
 const calls=[],dnsCalls=[];
 const fetchImpl=async(raw,options)=>{
  const url=new URL(raw);calls.push({url:raw,method:options.method,body:options.body?JSON.parse(options.body):null});assert.equal(url.origin,'https://api.cloudflare.com');assert.equal(options.headers.Authorization,'Bearer '+TOKEN);
  if(url.pathname==='/client/v4/zones')return apiJSON([{...zone,status:zoneStatus}]);
  if(url.pathname.endsWith('/dns_records')){if(delayRecords)await delayRecords;return recordsDenied?apiJSON(null,403):apiJSON([{id:'mail',type:'MX',name:'example.com',content:'mail.example.com',priority:10}]);}
  if(url.pathname.endsWith('/dnssec'))return apiJSON({status:'disabled'});
  if(url.pathname==='/client/v4/zones/'+ZONE)return apiJSON({...zone,status:zoneStatus});
  if(url.pathname.endsWith('/registrar/domain-transfer-check'))return apiJSON({domains:{'example.com':{transferable:false,reasons:['domain_locked'],pricing:{transfer_cost:'12.00'}}}});
  if(url.pathname.endsWith('/transfer-in-status'))return apiJSON({state:'blocked',status:'pending approval'});
  if(url.pathname.endsWith('/activation_check'))return apiJSON({id:ZONE});
  if(url.pathname.includes('/pages/projects'))return apiJSON([]);
  throw Error('Unexpected fixture endpoint '+url.pathname);
 };
 const agent=createCloudflareAgent({home,nodeBinary:process.execPath,protect:async()=> 'encrypted-fixture',unprotect:async()=>TOKEN,resolveProject:async()=>home,resolveWorkspace:async()=>home,fetchImpl,dnsFetchImpl:publicFetch({...publicOptions,calls:dnsCalls})});
 return {agent,home,calls,dnsCalls};
}

test('public DNS diagnostics use bounded fixed-origin requests without API credentials and retain actual record types',async()=>{
 const calls=[],result=await inspectPublicDNS('Example.COM.',{fetchImpl:publicFetch({calls})});assert.equal(calls.length,9);assert.deepEqual(result.answers.NS,assigned);assert.deepEqual(result.answers.A,['192.0.2.1']);assert.equal(result.answers.MX[0].exchange,'mail.example.com');assert.ok(Object.hasOwn(result.answers,'DS'));assert.equal(result.resolves,true);assert.match(result.message,/not a complete registrar DNS export/);assert.equal(JSON.stringify(calls).includes(TOKEN),false);
});

test('SERVFAIL and registry nameserver mismatch remain exact evidence without fabricated DNSSEC or expiry causes',async()=>{
 const fetchImpl=publicFetch({failure:true,registryNS:old}),publicDNS=await inspectPublicDNS('example.com',{fetchImpl}),registration=await inspectRegistration('example.com',{fetchImpl});
 assert.equal(publicDNS.errors.NS.code,'DNS_SERVFAIL');assert.equal(publicDNS.dnssecValidationContrast.checkingDisabledStatus,2);assert.deepEqual(publicDNS.answers.DS,[]);
 const result=migrationSummary({hostname:'example.com',publicDNS,registration,zone:{success:true,active:false,nameservers:assigned},dnsRecords:{success:false,status:'needs_permission',httpStatus:403,message:'DNS record scope denied'},dnssec:{success:false,status:'needs_permission',message:'DNSSEC unavailable'}});
 assert.equal(result.status,'needs_permission');assert.deepEqual(result.delegation.registryNameservers,old);assert.equal(result.delegation.verified,false);assert.equal(result.delegation.observationAvailable,false);assert.equal(result.delegation.registryMatches,false);assert.ok(result.blockers.some(b=>b.code==='registry_nameservers_mismatch'));assert.ok(!result.blockers.some(b=>b.code.startsWith('dnssec_')));assert.equal(result.registration.registrarName,'GoDaddy.com, LLC');assert.equal(result.registration.transferLocked,true);assert.equal(result.hostingVerified,false);assert.equal(result.registrarTransferVerified,false);
});

test('DNSSEC mismatch is identified as likely only with DS and validating versus checking-disabled evidence',async()=>{
 const publicDNS=await inspectPublicDNS('example.com',{fetchImpl:publicFetch({failure:true,cdSuccess:true,ds:['12345 13 2 DEADBEEF']})});
 const result=migrationSummary({hostname:'example.com',publicDNS,zone:{success:true,active:false,nameservers:assigned},dnsRecords:{success:true,records:[]},dnssec:{success:true,dnssec:{status:'disabled'}}});assert.equal(publicDNS.dnssecValidationContrast.possibleValidationFailure,true);assert.ok(result.blockers.some(b=>b.code==='dnssec_validation_failure_likely'));assert.equal(result.delegation.verified,false);assert.ok(result.nextSteps.every(step=>!step.includes('automatically remove')));
});

test('DNS requests enforce size and timeout limits and cancellation remains cancellation',async()=>{
 const oversized=await inspectPublicDNS('example.com',{fetchImpl:async()=>new Response('x'.repeat(256001))});assert.equal(oversized.answers.NS,undefined);assert.match(oversized.errors.NS.message,/size limit/);
 const pending=async(url,{signal})=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Fixture request did not receive cancellation.')),1000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});});
 const timeout=await inspectPublicDNS('example.com',{fetchImpl:pending,timeoutMs:20});assert.equal(timeout.errors.NS.code,'DNS_TIMEOUT');
 const controller=new AbortController(),cancelled=inspectPublicDNS('example.com',{fetchImpl:pending,signal:controller.signal});controller.abort();await assert.rejects(cancelled,error=>error.name==='AbortError');
 let invoked=false;await assert.rejects(inspectPublicDNS('https://example.com/path',{fetchImpl:async()=>{invoked=true;}}),/exact hostname/);assert.equal(invoked,false);
});

test('RDAP fallback validates exact registry identity and never exposes registrant contact data or guesses unsupported TLDs',async()=>{
 const calls=[],result=await inspectRegistration('example.com',{fetchImpl:publicFetch({calls})});assert.equal(result.provenanceURL,'https://rdap.verisign.com/com/v1/domain/example.com');assert.equal(result.registrarId,'146');assert.equal(result.dnsResolutionVerified,false);assert.equal(result.delegationSigned,false);assert.equal(JSON.stringify(result).includes('not-returned'),false);
 assert.equal((await inspectRegistration('example.com',{fetchImpl:publicFetch({wrongIdentity:true})})).success,false);
 let invoked=false;const unsupported=await inspectRegistration('example.org',{fetchImpl:async()=>{invoked=true;}});assert.equal(unsupported.status,'unsupported');assert.equal(invoked,false);
});

test('healthy DNS diagnostics distinguish verified delegation from unverified hosting and registrar transfer',async()=>{
 const publicDNS=await inspectPublicDNS('example.com',{fetchImpl:publicFetch()}),registration=await inspectRegistration('example.com',{fetchImpl:publicFetch()});
 const result=migrationSummary({hostname:'example.com',publicDNS,registration,zone:{success:true,active:true,nameservers:assigned},dnsRecords:{success:true,records:[]},dnssec:{success:true,dnssec:{status:'disabled'}}});assert.equal(result.success,true);assert.equal(result.status,'ready');assert.equal(result.delegation.verified,true);assert.equal(result.registration.transferLocked,true,'A registrar transfer lock does not block DNS diagnostics');assert.equal(result.hostingVerified,false);assert.equal(result.registrarTransferVerified,false);assert.equal(result.dnsInventoryComplete,false);
 const unavailable=migrationSummary({hostname:'example.com',publicDNS,zone:{success:true,active:true,nameservers:assigned},dnsRecords:{success:false,status:'needs_attention',message:'Network read failed.'}});assert.equal(unavailable.dnsRecords.accessible,null);assert.equal(unavailable.blockers.find(item=>item.code==='dns_records_unverified').message,'Network read failed.');assert.ok(!unavailable.blockers.some(item=>item.code==='dns_records_permission_required'));
});

test('disconnected migration diagnostics still inspect public DNS without account requests or credentials',async t=>{
 const f=await fixture(t,{connected:false});const result=await f.agent.diagnose('example.com');assert.equal(result.status,'needs_setup');assert.equal(result.dnsRecords.accessible,null,'An unattempted DNS read is unknown, not denied');assert.equal(result.publicDNS.resolves,true);assert.equal(f.calls.length,0);assert.equal(f.dnsCalls.length,10);assert.equal(JSON.stringify(result).includes(TOKEN),false);
});

test('exact-domain DNS permission failure persists scoped capability evidence without leaking the token or pretending missing records',async t=>{
 const f=await fixture(t,{recordsDenied:true,publicOptions:{failure:true,registryNS:old}}),result=await f.agent.diagnose('example.com');assert.equal(result.status,'needs_permission');assert.equal(result.dnsRecords.accessible,false);assert.equal(result.dnsRecords.httpStatus,403);assert.ok(!Array.isArray(result.dnsRecords.records));assert.equal(JSON.stringify(result).includes(TOKEN),false);assert.equal(f.calls.some(c=>c.url.includes('/registrar/')),false,'DNS diagnosis must not require registrar API permission');assert.ok(f.calls.every(c=>c.method==='GET'),'Diagnostics never mutate account state');
 const config=JSON.parse(await readFile(path.join(f.home,'data/credentials.cloudflare.json'),'utf8'));assert.equal(config.permissions.dnsRecords,false);assert.equal(config.dnsRecordsScope.hostname,'example.com');assert.equal(config.dnsRecordsScope.zoneId,ZONE);assert.equal(config.encryptedToken,'encrypted-fixture');assert.match(config.capabilityErrors.dnsRecords.requiredPermission,/DNS/);assert.equal(JSON.stringify(config).includes(TOKEN),false);
});

test('late diagnostics cannot restore old access after saved credentials are removed',async t=>{
 let release;const delayed=new Promise(resolve=>release=resolve),f=await fixture(t,{delayRecords:delayed});const pending=f.agent.diagnose('example.com');
 while(!f.calls.some(c=>c.url.includes('/dns_records')))await new Promise(resolve=>setTimeout(resolve,5));await f.agent.removeToken();release();await pending;
 const config=JSON.parse(await readFile(path.join(f.home,'data/credentials.cloudflare.json'),'utf8'));assert.equal(config.encryptedToken,null);assert.equal(config.enabled,false);assert.deepEqual(config.permissions,{});assert.equal(config.dnsRecordsScope,null);
});

test('standalone eligibility/status and activation dispatch use dedicated APIs without initiating a transfer or changing DNS',async t=>{
 const f=await fixture(t);const eligibility=await f.agent.execute('cloudflare_registrar_check',{hostname:'example.com'});assert.equal(eligibility.transferable,false);assert.ok(f.calls.some(c=>c.method==='POST'&&c.url.endsWith('/domain-transfer-check')));
 const status=await f.agent.execute('cloudflare_registrar_status',{hostname:'example.com'});assert.equal(status.completed,false);
 const activation=await f.agent.execute('cloudflare_zone_activation_check',{hostname:'example.com'});assert.equal(activation.status,'check_requested');assert.ok(!f.calls.some(c=>c.url.endsWith('/transfer-in')));assert.ok(!f.calls.some(c=>c.method!=='GET'&&c.url.includes('/dns_records')));
});
