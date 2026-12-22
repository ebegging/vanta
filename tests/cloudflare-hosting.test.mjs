import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,open} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createCloudflareHosting,WRANGLER_VERSION,WRANGLER_INTEGRITY} from '../tools/cloudflare-hosting.mjs';

const TOKEN='fixture-vanta-cf-test-token',ACCOUNT='a'.repeat(32),ZONE='b'.repeat(32),ID='11111111-2222-4333-8444-555555555555';
const creds={token:TOKEN,accountId:ACCOUNT};
const json=(result,status=200)=>new Response(JSON.stringify({success:status<400,result,...(status>=400?{errors:[{code:1000,message:'denied '+TOKEN}]}:{})}),{status});
const done=marker=>({id:ID,url:'https://verified-fixture.pages.dev',latest_stage:{name:'deploy',status:'success'},deployment_trigger:{metadata:{commit_message:marker}},environment:'production'});
async function fixture(t,{installed=true,api,command}={}){
 const home=await mkdtemp(path.join(os.tmpdir(),'vanta-cf-hosting-')),project=path.join(home,'project');await mkdir(path.join(project,'dist'),{recursive:true});await writeFile(path.join(project,'dist/index.html'),'<!doctype html><title>Hosting fixture</title>');await writeFile(path.join(project,'dist/app.js'),'document.title="Verified asset";');
 const calls=[],commands=[];const toolRoot=path.join(home,'.vanta-runtime/cloudflare-tools/wrangler-'+WRANGLER_VERSION);
 async function install(){await mkdir(path.join(toolRoot,'node_modules/wrangler/bin'),{recursive:true});await writeFile(path.join(toolRoot,'package-lock.json'),JSON.stringify({packages:{'node_modules/wrangler':{version:WRANGLER_VERSION,integrity:WRANGLER_INTEGRITY}}}));await writeFile(path.join(toolRoot,'node_modules/wrangler/package.json'),JSON.stringify({name:'wrangler',version:WRANGLER_VERSION}));await writeFile(path.join(toolRoot,'node_modules/wrangler/bin/wrangler.js'),'// Test adapter; this file is never executed.\n');}
 if(installed)await install();
 const options={home,nodeBinary:process.execPath,npmCli:path.join(home,'npm-cli.js'),fetchImpl:async(url,options)=>{calls.push({url,method:options.method,body:options.body?JSON.parse(options.body):null});assert.equal(new URL(url).origin,'https://api.cloudflare.com');assert.equal(options.headers.Authorization,'Bearer '+TOKEN);assert.equal(options.redirect,'error');return api?api(url,options):json([]);},runCommand:async(executable,args,options)=>{commands.push({executable,args,options});assert.equal(executable,process.execPath);if(args[0]===path.join(home,'npm-cli.js')){await install();return {exitCode:0,stdout:'installed',stderr:''};}if(args.includes('--version'))return {exitCode:0,stdout:WRANGLER_VERSION+'\n',stderr:''};return command?command(executable,args,options):{exitCode:0,stdout:'https://unverified.pages.dev',stderr:''};}};
 const hosting=createCloudflareHosting(options);
 return {home,project,hosting,calls,commands,toolRoot,install,reopen:()=>createCloudflareHosting(options)};
}

test('missing Cloudflare credentials and missing runtime are truthful setup results without network or installation',async t=>{
 const f=await fixture(t,{installed:false});const result=await f.hosting.status({});assert.equal(result.success,false);assert.equal(result.status,'needs_setup');assert.match(result.message,/OpenAI API key/);assert.equal(result.runtime.ready,false);assert.equal(f.calls.length,0);assert.equal(f.commands.length,0);
 assert.equal((await f.hosting.localRuntimeStatus()).ready,false);assert.equal(f.calls.length,0);
 const setup=await f.hosting.setup({installAllowed:false});assert.equal(setup.status,'needs_setup');assert.equal(f.commands.length,0);
});

test('verification distinguishes Pages and DNS token permissions and never returns token material',async t=>{
 const f=await fixture(t,{api:url=>url.includes('/pages/')?json(null,403):json([{id:ZONE}])});const result=await f.hosting.status(creds);assert.equal(result.accepted,true);assert.equal(result.pagesAccessible,false);assert.equal(result.zonesAccessible,true);assert.equal(result.permissionErrors.pages.httpStatus,403);assert.ok(!JSON.stringify(result).includes(TOKEN));
 const denied=await fixture(t,{api:()=>json(null,403)});await assert.rejects(denied.hosting.status(creds),error=>error.code==='CLOUDFLARE_AUTH_REQUIRED'&&!error.message.includes(TOKEN));
});

test('official Wrangler installation pins registry/version and verifies the actual CLI response once',async t=>{
 const f=await fixture(t,{installed:false});const result=await f.hosting.setup({installAllowed:true});assert.equal(result.ready,true);const install=f.commands.find(call=>call.args.includes('install'));assert.ok(install);assert.ok(install.args.includes('wrangler@'+WRANGLER_VERSION));assert.ok(install.args.includes('--registry=https://registry.npmjs.org'));assert.ok(f.commands.some(call=>call.args.includes('--version')));assert.equal(f.calls.length,0);
});

test('preflight uses actual public output and reports ambiguity, missing builds and source/runtime incompatibility',async t=>{
 const f=await fixture(t);const ready=await f.hosting.preflight({projectRoot:f.project});assert.equal(ready.success,true);assert.equal(ready.directory,'dist');assert.equal(ready.fileCount,2);assert.equal(ready.manifest[0].sha256.length,64);
 await mkdir(path.join(f.project,'public'));await writeFile(path.join(f.project,'public/index.html'),'other output');assert.equal((await f.hosting.preflight({projectRoot:f.project})).status,'needs_input');assert.equal((await f.hosting.preflight({projectRoot:f.project,directory:'../outside'})).status,'needs_input');
 await mkdir(path.join(f.project,'functions'));const functions=await f.hosting.preflight({projectRoot:f.project,directory:'dist'});assert.equal(functions.unsupportedRuntime,true);assert.equal(f.commands.length,0);assert.equal(f.calls.length,0);
});

test('preflight rejects credentials, symlinks and oversized assets without hiding or uploading them',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.project,'dist/.env'),'PRIVATE=must-not-upload');const secret=await f.hosting.preflight({projectRoot:f.project,directory:'dist'});assert.equal(secret.success,false);assert.match(secret.message,/credential\/private/);assert.ok(!JSON.stringify(secret).includes('must-not-upload'));
 const link=await fixture(t);await symlink(path.join(link.project,'dist'),path.join(link.project,'linked'),'junction');const symlinked=await link.hosting.preflight({projectRoot:link.project,directory:'linked'});assert.equal(symlinked.success,false);assert.match(symlinked.message,/symlink/);
 const big=await fixture(t),file=await open(path.join(big.project,'dist/too-big.mp4'),'w');await file.truncate(26*1024*1024);await file.close();const oversized=await big.hosting.preflight({projectRoot:big.project,directory:'dist'});assert.equal(oversized.success,false);assert.match(oversized.message,/25 MiB/);
 assert.equal(f.calls.length+link.calls.length+big.calls.length,0);
});

test('plain HTML project staging explicitly omits development metadata while keeping actual public assets',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.project,'index.html'),'root');await writeFile(path.join(f.project,'package.json'),'{}');await writeFile(path.join(f.project,'vanta.project.json'),'{}');await writeFile(path.join(f.project,'README.md'),'developer documentation');const result=await f.hosting.preflight({projectRoot:f.project,directory:'.'});assert.equal(result.success,true);assert.ok(result.excluded.some(file=>file.path==='package.json'));assert.ok(result.manifest.some(file=>file.path==='index.html'));assert.ok(!result.manifest.some(file=>file.path==='package.json'));
});

test('deploy stages validated assets outside source, uses literal command args, and requires API-confirmed deployment',async t=>{
 let marker,commandStage;const f=await fixture(t,{api:url=>{if(url.includes('/deployments/'+ID))return json(done(marker));if(url.includes('/deployments?'))return json([done(marker)]);return json({name:'fixture',production_branch:'main'});},command:async(executable,args,options)=>{marker=args[args.indexOf('--commit-message')+1];commandStage=options.cwd;assert.equal(options.env.CLOUDFLARE_API_TOKEN,TOKEN);assert.equal(options.env.CLOUDFLARE_ACCOUNT_ID,ACCOUNT);assert.ok(!options.env.OPENAI_API_KEY);assert.ok(!options.cwd.includes(path.sep+'project'+path.sep));const config=JSON.parse(await readFile(args[args.indexOf('--config')+1],'utf8'));assert.equal(config.pages_build_output_dir,'./public');assert.deepEqual((await readdir(path.join(options.cwd,'public'))).sort(),['app.js','index.html']);return {exitCode:0,stdout:'an unrelated https://made-up.pages.dev URL',stderr:''};}});
 const result=await f.hosting.deploy({...creds,projectRoot:f.project,projectName:'fixture',directory:'dist'});assert.equal(result.status,'deployed');assert.equal(result.verified,true);assert.equal(result.url,'https://verified-fixture.pages.dev/');assert.equal(result.temporary,false);assert.ok(commandStage);assert.ok(f.calls.some(call=>call.url.includes('/deployments?')));assert.ok(!JSON.stringify(result).includes(TOKEN));assert.equal(f.commands.filter(call=>call.args.includes('deploy')).length,1);
 const jobs=await readdir(path.join(f.home,'data/cloudflare-hosting/jobs'));assert.equal(jobs.length,1);assert.ok(!(await readFile(path.join(f.home,'data/cloudflare-hosting/jobs',jobs[0]),'utf8')).includes(TOKEN));
});

test('a CLI URL alone is not a deployment proof and repeated calls reconcile without replaying an uncertain upload',async t=>{
 let marker,visible=false;const f=await fixture(t,{api:url=>url.includes('/deployments/'+ID)?json(done(marker)):url.includes('/deployments?')?json(visible?[done(marker)]:[]):json({name:'fixture',production_branch:'main'}),command:async(executable,args)=>{marker=args[args.indexOf('--commit-message')+1];return {exitCode:0,stdout:'Success https://pretend.pages.dev',stderr:''};}});
 const options={...creds,projectRoot:f.project,projectName:'fixture',directory:'dist'},first=await f.hosting.deploy(options);assert.equal(first.status,'pending');assert.equal(first.uncertain,true);assert.ok(first.jobId);assert.ok(!first.url);
 const second=await f.hosting.deploy(options);assert.equal(second.status,'pending');assert.equal(f.commands.filter(call=>call.args.includes('deploy')).length,1);
 visible=true;const verified=await f.hosting.deployment({...creds,jobId:first.jobId});assert.equal(verified.success,true);assert.equal(f.commands.filter(call=>call.args.includes('deploy')).length,1);
});

test('real command failures stay failures, scrub credentials, and cannot blindly replay the attempted upload',async t=>{
 const f=await fixture(t,{api:url=>url.includes('/deployments?')?json([]):json({name:'fixture',production_branch:'main'}),command:async()=>({exitCode:7,stdout:'',stderr:'failure credential '+TOKEN})});const options={...creds,projectRoot:f.project,projectName:'fixture',directory:'dist'};
 await assert.rejects(f.hosting.deploy(options),error=>error.code==='CLOUDFLARE_COMMAND_FAILED'&&error.message.includes('exited 7')&&!error.message.includes(TOKEN)&&Boolean(error.commandResult.jobId));
 const check=await f.hosting.deploy(options);assert.equal(check.status,'pending');assert.equal(check.commandExitCode,7);assert.equal(f.commands.filter(call=>call.args.includes('deploy')).length,1);
});

test('a deployment timeout remains pending and a server-side failed deployment remains failed',async t=>{
 const f=await fixture(t,{api:url=>url.includes('/deployments?')?json([]):json({name:'fixture',production_branch:'main'}),command:async()=>({exitCode:null,timedOut:true,stdout:'',stderr:'timeout'})});const result=await f.hosting.deploy({...creds,projectRoot:f.project,projectName:'fixture',directory:'dist'});assert.equal(result.status,'pending');assert.equal(result.uncertain,true);
 const failed=await fixture(t,{api:()=>json({...done('x'),latest_stage:{name:'deploy',status:'failure'}})});await assert.rejects(failed.hosting.deployment({...creds,projectName:'fixture',id:ID}),error=>error.code==='CLOUDFLARE_DEPLOYMENT_FAILED');
});

test('creating a remote Pages project requires allowCreate and read-only discovery never creates it',async t=>{
 let marker;const f=await fixture(t,{api:(url,options)=>{if(url.includes('/deployments/'+ID))return json(done(marker));if(url.includes('/deployments?'))return json([done(marker)]);if(options.method==='POST')return json({name:'new-fixture',production_branch:'main'});return json(null,404);},command:async(executable,args)=>{marker=args[args.indexOf('--commit-message')+1];return {exitCode:0,stdout:'',stderr:''};}});
 const options={...creds,projectRoot:f.project,projectName:'new-fixture',directory:'dist'};assert.equal((await f.hosting.deploy(options)).status,'needs_input');assert.equal(f.calls.filter(call=>call.method==='POST').length,0);
 assert.equal((await f.hosting.deploy({...options,allowCreate:true})).success,true);assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});

test('zone onboarding reports actual assigned nameservers and pending activation without claiming DNS import or registrar changes',async t=>{
 let exists=false;const zone={id:ZONE,name:'example.com',status:'pending',type:'full',name_servers:['ada.ns.cloudflare.com','bob.ns.cloudflare.com'],account:{id:ACCOUNT}};
 const f=await fixture(t,{api:(url,options)=>{if(options.method==='POST'){exists=true;assert.deepEqual(JSON.parse(options.body),{account:{id:ACCOUNT},name:'example.com',type:'full'});return json(zone);}return json(exists?[zone]:[]);}});
 const options={...creds,hostname:'example.com'};assert.equal((await f.hosting.zone(options)).status,'needs_input');assert.equal(f.calls.filter(call=>call.method==='POST').length,0);
 const added=await f.hosting.zone({...options,create:true});assert.equal(added.created,true);assert.equal(added.active,false);assert.deepEqual(added.nameservers,zone.name_servers);assert.equal(added.nameserversChanged,false);assert.equal(added.dnsRecordsVerified,false);
 assert.equal((await f.hosting.zone({...options,create:true})).created,false);assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});

test('an empty scoped zone listing does not prove absence or authorize duplicate onboarding',async t=>{
 const f=await fixture(t,{api:()=>json([])});const result=await f.hosting.zone({...creds,hostname:'example.com'});
 assert.equal(result.success,false);assert.equal(result.status,'needs_input');assert.equal(result.reason,'zone_not_visible');assert.equal(result.existenceVerified,false);
 assert.match(result.message,/visible.*token|token.*scope/i);assert.match(result.message,/different account|account ID/);assert.doesNotMatch(result.message,/domain is not yet|does not exist|not registered/i);
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].method,'GET');assert.match(f.calls[0].url,/account\.id=/);assert.equal(f.commands.length,0);
});

test('DNS record reads preserve actual mail and website records and enforce zone scope',async t=>{
 const records=[{id:'mail',type:'MX',name:'example.com',content:'mail.example.com',priority:10,ttl:3600},{id:'web',type:'A',name:'www.example.com',content:'192.0.2.1',ttl:1,proxied:true}];const f=await fixture(t,{api:url=>json(url.includes('/dns_records')?records:{id:ZONE,name:'example.com',status:'active'})});
 const result=await f.hosting.dnsRecords({token:TOKEN,zoneId:ZONE});assert.deepEqual(result.records.map(record=>record.type),['MX','A']);assert.equal(result.records[0].priority,10);assert.equal(result.zone.active,true);assert.equal(result.truncated,false);
 await assert.rejects(f.hosting.dnsRecords({token:TOKEN,zoneId:ZONE,hostname:'outside.test'}),/outside this zone/);assert.equal(f.calls.filter(call=>call.method!=='GET').length,0);
});

test('DNS changes require explicit unique replacement, back up originals, and verify the actual resulting record',async t=>{
 let record={id:'existing',type:'A',name:'www.example.com',content:'192.0.2.1',ttl:1,proxied:false};const f=await fixture(t,{api:(url,options)=>{if(url.endsWith('/dns_records/existing')&&options.method==='PUT'){record={id:'existing',...JSON.parse(options.body)};return json(record);}if(url.endsWith('/dns_records/existing'))return json(record);if(url.includes('/dns_records?'))return json([record]);return json({id:ZONE,name:'example.com',status:'active'});}});
 const options={token:TOKEN,zoneId:ZONE,type:'A',name:'www.example.com',content:'192.0.2.2'};const blocked=await f.hosting.configureDNS(options);assert.equal(blocked.status,'needs_input');assert.equal(f.calls.filter(call=>call.method==='PUT').length,0);
 const changed=await f.hosting.configureDNS({...options,replace:true,recordId:'existing'});assert.equal(changed.success,true);assert.equal(changed.record.content,'192.0.2.2');assert.equal(changed.delegationVerified,false);const backup=JSON.parse(await readFile(changed.backupFile,'utf8'));assert.equal(backup.before[0].content,'192.0.2.1');assert.ok(!JSON.stringify(backup).includes(TOKEN));
 const same=await f.hosting.configureDNS(options);assert.equal(same.changed,false);assert.equal(same.status,'unchanged');assert.equal(f.calls.filter(call=>call.method==='PUT').length,1);
});

test('conflicting DNS RRsets are not deleted or guessed, and invalid address/name writes never occur',async t=>{
 const records=[{id:'one',type:'A',name:'www.example.com',content:'192.0.2.1',ttl:1},{id:'two',type:'AAAA',name:'www.example.com',content:'2001:db8::1',ttl:1}];const f=await fixture(t,{api:url=>json(url.includes('/dns_records?')?records:{id:ZONE,name:'example.com',status:'active'})});
 const options={token:TOKEN,zoneId:ZONE,type:'CNAME',name:'www.example.com',content:'fixture.pages.dev',replace:true,recordId:'one'};const conflict=await f.hosting.configureDNS(options);assert.equal(conflict.status,'needs_input');assert.match(conflict.message,/Multiple or conflicting/);
 assert.equal((await f.hosting.configureDNS({...options,type:'A',content:'not-an-ip'})).status,'needs_input');assert.equal((await f.hosting.configureDNS({...options,name:'outside.test'})).status,'needs_input');assert.equal(f.calls.filter(call=>call.method!=='GET').length,0);
});

test('adding a verification TXT value preserves existing SPF/mail records instead of replacing the first value',async t=>{
 let added;const existing={id:'spf',type:'TXT',name:'example.com',content:'v=spf1 include:mail.example.com ~all',ttl:3600};const f=await fixture(t,{api:(url,options)=>{if(options.method==='POST'){added={id:'verification',...JSON.parse(options.body)};return json(added);}if(url.endsWith('/dns_records/verification'))return json(added);if(url.includes('/dns_records?'))return json([existing]);return json({id:ZONE,name:'example.com',status:'active'});}});
 const result=await f.hosting.configureDNS({token:TOKEN,zoneId:ZONE,type:'TXT',name:'@',content:'cloudflare-verification=exact-user-value'});assert.equal(result.success,true);assert.equal(f.calls.filter(call=>call.method==='PUT').length,0);assert.equal(f.calls.filter(call=>call.method==='POST').length,1);assert.equal(existing.content,'v=spf1 include:mail.example.com ~all');const backup=JSON.parse(await readFile(result.backupFile,'utf8'));assert.equal(backup.before[0].id,'spf');
});

test('custom domain attachment is explicit and pending validation is not reported as an active site',async t=>{
 let attached=false;const domain={name:'www.example.com',status:'pending',validation_data:{status:'pending',error_message:'DNS not set'}};const f=await fixture(t,{api:(url,options)=>{if(options.method==='POST'){attached=true;assert.deepEqual(JSON.parse(options.body),{name:'www.example.com'});return json(domain);}return attached?json(domain):json(null,404);}});
 const options={...creds,projectName:'fixture',hostname:'www.example.com'};assert.equal((await f.hosting.domain(options)).status,'needs_input');assert.equal(f.calls.filter(call=>call.method==='POST').length,0);
 const result=await f.hosting.domain({...options,attach:true});assert.equal(result.status,'pending');assert.equal(result.success,false);assert.equal(result.validation.error_message,'DNS not set');await f.hosting.domain({...options,attach:true});assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});

test('Pages project lists use the live-validated page size and preserve every page plus pagination metadata',async t=>{
 const f=await fixture(t,{api:url=>{const parsed=new URL(url);assert.equal(parsed.searchParams.get('per_page'),'10');const page=Number(parsed.searchParams.get('page'));assert.ok([1,2].includes(page));const result=Array.from({length:page===1?10:3},(_,index)=>({name:'project-'+((page-1)*10+index)}));return new Response(JSON.stringify({success:true,result,result_info:{page,per_page:10,count:result.length,total_pages:2,total_count:13}}));}});
 const result=await f.hosting.projects(creds);assert.equal(result.projects.length,13);assert.equal(result.projects.at(-1).name,'project-12');assert.equal(result.pagination.pagesRead,2);assert.equal(result.pagination.resultInfo.total_count,13);assert.equal(result.truncated,false);assert.equal(f.calls.length,2);
});

test('Pages pagination remains bounded and never labels a partial first-page inventory complete',async t=>{
 const f=await fixture(t,{api:url=>{const page=Number(new URL(url).searchParams.get('page'));return new Response(JSON.stringify({success:true,result:Array.from({length:10},(_,i)=>({name:'bounded-'+page+'-'+i})),result_info:{page,per_page:10,total_pages:21,total_count:210}}));}});
 const partial=await f.hosting.projects(creds);assert.equal(partial.projects.length,200);assert.equal(partial.pagination.pagesRead,20);assert.equal(partial.truncated,true);assert.match(partial.message,/incomplete/);assert.equal(f.calls.length,20);
 const noInfo=await fixture(t,{api:url=>json(Array.from({length:new URL(url).searchParams.get('page')==='1'?10:1},(_,i)=>({name:'without-info-'+i})))});const complete=await noInfo.hosting.projects(creds);assert.equal(complete.projects.length,11);assert.equal(complete.pagination.pagesRead,2);assert.equal(complete.truncated,false);
});

test('deployment reconciliation uses valid pagination and finds its actual marker beyond the first page without another upload',async t=>{
 let marker;const f=await fixture(t,{api:url=>{if(url.includes('/deployments/'+ID))return json(done(marker));if(url.includes('/deployments?')){const query=new URL(url).searchParams;assert.equal(query.get('per_page'),'10');const page=Number(query.get('page'));return new Response(JSON.stringify({success:true,result:page===1?Array.from({length:10},(_,i)=>({id:'unrelated-'+i})): [done(marker)],result_info:{page,per_page:10,total_pages:2,total_count:11}}));}return json({name:'fixture',production_branch:'main'});},command:async(executable,args)=>{marker=args[args.indexOf('--commit-message')+1];return {exitCode:0,stdout:'No invented URL proof',stderr:''};}});
 const result=await f.hosting.deploy({...creds,projectRoot:f.project,projectName:'fixture',directory:'dist'});assert.equal(result.verified,true);assert.equal(f.commands.filter(call=>call.args.includes('deploy')).length,1);assert.ok(f.calls.some(call=>new URL(call.url).searchParams.get('page')==='2'));
});

const zoneData=(extra={})=>({id:ZONE,name:'example.com',status:'pending',type:'full',name_servers:['elsa.ns.cloudflare.com','major.ns.cloudflare.com'],account:{id:ACCOUNT},plan:{name:'Free Website'},...extra});
const deniedDNS=()=>new Response(JSON.stringify({success:false,result:null,errors:[{code:10000,message:'Authentication error '+TOKEN}]}),{status:403});

test('accepted Pages and zone access cannot falsely establish DNS record permission for the intended zone',async t=>{
 const f=await fixture(t,{api:url=>url.includes('/dns_records')?deniedDNS():url.includes('/pages/')?json([]):json([zoneData()])});
 const result=await f.hosting.status({...creds,hostname:'example.com'});assert.equal(result.accepted,true);assert.equal(result.status,'partial');assert.deepEqual(result.permissions,{pages:true,zones:true,dnsRecords:false});assert.equal(result.dnsRecordsAccessible,false);assert.equal(result.dnsRecordsScope.hostname,'example.com');assert.equal(result.dnsRecordsScope.zoneId,ZONE);assert.equal(result.capabilityErrors.dnsRecords.httpStatus,403);assert.equal(result.capabilityErrors.dnsRecords.apiErrors[0].code,10000);assert.equal(result.capabilityErrors.dnsRecords.requiredPermission,'Zone → DNS → Read or Edit');assert.equal(JSON.stringify(result).includes(TOKEN),false);assert.ok(f.calls.every(call=>call.method==='GET'));assert.ok(f.calls.some(call=>new URL(call.url).searchParams.get('name')==='example.com'));
});

test('DNS permission is unknown without a matching readable zone and scoped probes do not claim access to unrelated zones',async t=>{
 const f=await fixture(t,{api:url=>json([])});const unknown=await f.hosting.status({...creds,hostname:'example.com'});assert.equal(unknown.permissions.dnsRecords,null);assert.equal(unknown.dnsRecordsScope.probed,false);assert.equal(f.calls.some(call=>call.url.includes('/dns_records')),false);
 const second='c'.repeat(32);const scoped=await fixture(t,{api:url=>url.includes('/pages/')?json([]):url.includes('/dns_records')?json([]):json([zoneData({id:second,name:'unrelated.test'}),zoneData()])});const observed=await scoped.hosting.status({...creds,hostname:'example.com'});assert.equal(observed.permissions.dnsRecords,true);assert.equal(observed.dnsRecordsScope.hostname,'example.com');assert.equal(scoped.calls.filter(call=>call.url.includes('/dns_records')).length,1);assert.ok(!scoped.calls.some(call=>call.url.includes('/zones/'+second+'/dns_records')));
});

test('DNS record 403 returns precise permission recovery and cannot become an empty inventory or blind write',async t=>{
 const f=await fixture(t,{api:url=>url.includes('/dns_records')?deniedDNS():json(zoneData())});const result=await f.hosting.dnsRecords({token:TOKEN,zoneId:ZONE});assert.equal(result.success,false);assert.equal(result.status,'needs_permission');assert.equal(result.httpStatus,403);assert.equal(result.apiErrors[0].code,10000);assert.equal(result.records,undefined);assert.equal(result.hostname,'example.com');assert.match(result.message,/Zone → DNS → Read or Edit/);assert.equal(JSON.stringify(result).includes(TOKEN),false);
 const update=await f.hosting.configureDNS({token:TOKEN,zoneId:ZONE,type:'TXT',name:'@',content:'intended-exact-value'});assert.equal(update.status,'needs_permission');assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('read permission never implies DNS write permission and rejected writes retain their exact required capability',async t=>{
 const f=await fixture(t,{api:(url,options)=>options.method==='POST'?deniedDNS():url.includes('/dns_records?')?json([]):json(zoneData())});const result=await f.hosting.configureDNS({token:TOKEN,zoneId:ZONE,type:'TXT',name:'@',content:'precise-verified-value'});assert.equal(result.status,'needs_permission');assert.equal(result.capability,'dnsWrite');assert.equal(result.requiredPermission,'Zone → DNS → Edit');assert.equal(result.changed,false);assert.equal(result.httpStatus,403);assert.ok(result.backupFile);assert.equal(f.calls.filter(call=>call.method==='POST').length,1);assert.equal(f.calls.some(call=>call.method==='PUT'),false);
});

test('DNSSEC inspection reports actual Cloudflare state and permission denial without claiming the parent DS state',async t=>{
 let allow=true;const f=await fixture(t,{api:url=>url.endsWith('/dnssec')?allow?json({status:'disabled',ds:'returned-provider-value'}):deniedDNS():url.includes('?')?json([zoneData()]):json(zoneData())});const observed=await f.hosting.dnssec({...creds,hostname:'example.com'});assert.equal(observed.dnssec.status,'disabled');assert.equal(observed.delegationVerified,false);assert.match(observed.message,/parent registry/);allow=false;const denied=await f.hosting.dnssec({...creds,hostname:'example.com'});assert.equal(denied.status,'needs_permission');assert.equal(denied.capability,'dnssec');assert.equal(denied.apiErrors[0].code,10000);assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('activation checks serialize concurrent requests and preserve the Free-zone cooldown across a backend restart',async t=>{
 const f=await fixture(t,{api:(url,options)=>options.method==='PUT'?json({id:ZONE}):url.includes('?')?json([zoneData()]):json(zoneData())});const results=await Promise.all([f.hosting.activationCheck({...creds,hostname:'example.com'}),f.hosting.activationCheck({...creds,hostname:'example.com'})]);assert.equal(results[0].status,'check_requested');assert.equal(results[0].active,false);assert.equal(results[0].nameserversChanged,false);assert.equal(results[0].intervalMs,3600000);assert.equal(results[1].status,'cooldown');assert.equal(f.calls.filter(call=>call.method==='PUT').length,1);
 const restarted=f.reopen(),later=await restarted.activationCheck({...creds,hostname:'example.com'});assert.equal(later.status,'cooldown');assert.ok(later.retryAfterMs>3500000);assert.equal(f.calls.filter(call=>call.method==='PUT').length,1);const saved=await readFile(path.join(f.home,'data/cloudflare-hosting/activation-checks',ZONE+'.json'),'utf8');assert.equal(saved.includes(TOKEN),false);
});

test('activation respects paid-zone cadence and does not submit for active or mismatched zones',async t=>{
 const f=await fixture(t,{api:(url,options)=>options.method==='PUT'?json({id:ZONE}):url.includes('?')?json([zoneData({plan:{name:'Pro Website'}})]):json(zoneData({plan:{name:'Pro Website'}}))});assert.equal((await f.hosting.activationCheck({...creds,hostname:'example.com'})).intervalMs,300000);
 const active=await fixture(t,{api:url=>json(url.includes('?')?[zoneData({status:'active'})]:zoneData({status:'active'}))});assert.equal((await active.hosting.activationCheck({...creds,hostname:'example.com'})).status,'active');assert.equal(active.calls.some(call=>call.method==='PUT'),false);
 const mismatched=await fixture(t,{api:url=>json(url.includes('?')?[zoneData()]:zoneData({name:'unexpected.test'}))});await assert.rejects(mismatched.hosting.activationCheck({...creds,hostname:'example.com'}),/identity changed/);assert.equal(mismatched.calls.some(call=>call.method==='PUT'),false);
});

test('an uncertain activation check retains its cooldown while a real 403 exposes the exact missing Zone permission',async t=>{
 const uncertain=await fixture(t,{api:(url,options)=>{if(options.method==='PUT')throw Error('network stopped after submission');return json(url.includes('?')?[zoneData()]:zoneData());}});await assert.rejects(uncertain.hosting.activationCheck({...creds,hostname:'example.com'}),error=>error.commandResult?.uncertain===true);assert.equal((await uncertain.hosting.activationCheck({...creds,hostname:'example.com'})).status,'cooldown');assert.equal(uncertain.calls.filter(call=>call.method==='PUT').length,1);
 const denied=await fixture(t,{api:(url,options)=>options.method==='PUT'?deniedDNS():json(url.includes('?')?[zoneData()]:zoneData())});const result=await denied.hosting.activationCheck({...creds,hostname:'example.com'});assert.equal(result.status,'needs_permission');assert.equal(result.requiredPermission,'Zone → Zone → Edit');assert.equal(result.httpStatus,403);
});

test('registrar eligibility sends only a read-only domain check, preserves exact decimal pricing and real blockers, and never sends an EPP code',async t=>{
 let transferable=false;const f=await fixture(t,{api:(url,options)=>{assert.ok(url.endsWith('/registrar/domain-transfer-check'));assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),{domains:[{domain_name:'example.com'}]});return json({domains:{'example.com':{name:'example.com',transferable,...(transferable?{pricing:{currency:'USD',transfer_cost:'10.11',renewal_cost:'10.21'}}:{reasons:[{code:'domain_locked'},{code:'dnssec_enabled'}]})}}});}});const blocked=await f.hosting.registrarCheck({...creds,hostname:'example.com'});assert.equal(blocked.status,'observed');assert.equal(blocked.transferable,false);assert.deepEqual(blocked.reasons.map(reason=>reason.code),['domain_locked','dnssec_enabled']);assert.equal(blocked.authCodeRequired,true);assert.equal(blocked.authCodeSent,false);assert.equal(blocked.transferInitiated,false);transferable=true;const ready=await f.hosting.registrarCheck({...creds,hostname:'example.com'});assert.equal(ready.pricing.transfer_cost,'10.11');assert.equal(ready.transferable,true);assert.equal(f.commands.length,0);assert.equal(f.calls.some(call=>call.url.includes('/transfer-in')),false);
});

test('registrar transfer status distinguishes external waiting, user action, actual failure and verified completion without initiating another transfer',async t=>{
 let state='blocked';const f=await fixture(t,{api:(url,options)=>{assert.ok(url.endsWith('/registrar/registrations/example.com/transfer-in-status'));assert.equal(options.method,'GET');return json({state,completed:['failed','succeeded'].includes(state),context:{domain_name:'example.com',transfer_status:'awaiting_approval'},...(state==='failed'?{error:{code:'transfer_rejected',message:'Losing registrar rejected the transfer'}}:{})});}});const waiting=await f.hosting.registrarStatus({...creds,hostname:'example.com'});assert.equal(waiting.status,'pending');assert.equal(waiting.state,'blocked');assert.equal(waiting.pollAfterMs,1800000);assert.equal(waiting.transferVerified,false);assert.match(waiting.message,/waiting/);state='action_required';assert.equal((await f.hosting.registrarStatus({...creds,hostname:'example.com'})).status,'needs_input');state='failed';const failed=await f.hosting.registrarStatus({...creds,hostname:'example.com'});assert.equal(failed.status,'failed');assert.match(failed.workflowError.message,/rejected/);state='succeeded';const success=await f.hosting.registrarStatus({...creds,hostname:'example.com'});assert.equal(success.transferVerified,true);assert.equal(success.status,'transferred');assert.ok(f.calls.every(call=>call.method==='GET'));
 const denied=await fixture(t,{api:()=>deniedDNS()});assert.equal((await denied.hosting.registrarCheck({...creds,hostname:'example.com'})).status,'needs_permission');const absent=await fixture(t,{api:()=>json(null,404)});assert.equal((await absent.hosting.registrarStatus({...creds,hostname:'example.com'})).transferVerified,false);
});
