import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,readdir,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='cloudflare-routing-fixture';
const HOST='example.com';
const READ_TOOLS=['cloudflare_status','cloudflare_projects','cloudflare_dns_inspect','cloudflare_migration_status','cloudflare_registrar_check','cloudflare_registrar_status','cloudflare_zone_status','cloudflare_dns_records','cloudflare_preflight','cloudflare_deployment_status','cloudflare_domain_status'];
const MUTATION_TOOLS=['cloudflare_zone_create','cloudflare_zone_activation_check','cloudflare_dns_update','cloudflare_deploy','cloudflare_domain_attach'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=(name,args={})=>({function:{name,arguments:args}});
const names=body=>(body.tools||[]).map(tool=>tool.function.name);
const roleName=body=>body.messages.find(message=>message.role==='system')?.content.match(/Your role is ([^.]+)\./)?.[1];
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function bodyJson(req){let raw='';for await(const bytes of req)raw+=bytes;return JSON.parse(raw||'{}');}

// Each server has a new empty home and synthetic local model. Cloudflare's only
// possible test endpoint is a loopback sentinel; no real credentials, domains,
// deployments, user projects, or interactive desktop actions are used.
async function fixture(t,{finalContent='Cloudflare setup is required; no website was deployed or domain changed.',cloudflareHandler,publicDNSHandler}={}){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-cloudflare-routing-'));
  for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
  for(const directory of ['tools','public'])await cp(path.join(sourceRoot,directory),path.join(root,directory),{recursive:true});
  await mkdir(path.join(root,'projects'));
  await writeFile(path.join(root,'tools/desktop-worker.py'),'import json,sys\nr=json.load(sys.stdin)\nprint(json.dumps({"ok":True,"result":{"available":False,"reason":"Desktop input is intentionally unavailable in the Cloudflare fixture."}}))\n');
  const captured=[],plans=new Map(),cloudflareCalls=[],publicCalls=[];
  const mock=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities:['completion','tools']}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url==='/api/show')return res.end('{"capabilities":["completion","tools"]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    const body=await bodyJson(req),users=body.messages.filter(message=>message.role==='user').map(message=>message.content);
    const prompt=[...plans.keys()].findLast(key=>users.some(text=>typeof text==='string'&&text.includes(key)))||users.at(-1)||'';
    const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,...JSON.parse(message.content)}));
    captured.push({body,prompt,results});
    try{
      const calls=await plans.get(prompt)?.({body,results,prompt});
      res.setHeader('content-type','application/x-ndjson');
      res.write(JSON.stringify({message:{role:'assistant',content:calls?'Inspecting the requested Cloudflare configuration.':finalContent,...(calls?{tool_calls:Array.isArray(calls)?calls:[calls]}:{})},done:false})+'\n');
      res.end(JSON.stringify({done:true,prompt_eval_count:12,eval_count:5,eval_duration:1000000})+'\n');
    }catch(error){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
  });
  const cloudflare=http.createServer(async(req,res)=>{const request={method:req.method,url:req.url,authorization:req.headers.authorization,body:await bodyJson(req)};if(req.url.startsWith('/public-dns/')){assert.equal(request.authorization,undefined);assert.equal(req.headers.cookie,undefined);publicCalls.push(request);const rdap=req.url.includes('rdap.verisign.com');res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify(await publicDNSHandler?.(request)|| (rdap?{ldhName:HOST.toUpperCase(),nameservers:[{ldhName:'OLD.NS.CLOUDFLARE.COM'}],status:['client transfer prohibited'],entities:[{roles:['registrar'],vcardArray:['vcard',[['fn',{},'text','Fixture Registrar']]]}],secureDNS:{delegationSigned:false}}:{Status:2,AD:false,Answer:[]})));}cloudflareCalls.push(request);const response=await cloudflareHandler?.(request)||{status:401,body:{success:false,errors:[{code:10000,message:'Fixture credential rejected'}]}};res.writeHead(response.status||200,{'content-type':'application/json'});res.end(JSON.stringify(response.body));});
  await Promise.all([mock,cloudflare].map(server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))));
  const base='http://127.0.0.1:'+await freePort();
  const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,VANTA_DESKTOP_WORKER:path.join(root,'tools/desktop-worker.py'),PORT:new URL(base).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,VANTA_HEARTBEAT_MS:'50'};
  for(const key of Object.keys(env))if(/^(?:CLOUDFLARE|CF_|OPENAI_API_KEY|VANTA_CLOUDFLARE)/i.test(key))delete env[key];
  env.VANTA_CLOUDFLARE_TEST_BASE='http://127.0.0.1:'+cloudflare.address().port;
  let child,logs='';
  function start(){child=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});child.stdout.on('data',data=>logs+=data);child.stderr.on('data',data=>logs+=data);}
  async function stop(){if(child.exitCode===null&&child.signalCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([exited,wait(5000)]);assert.ok(child.exitCode!==null||child.signalCode!==null,'The isolated fixture process did not stop.');}}
  start();
  async function api(route,body,timeout=20000,method=body===undefined?'GET':'POST'){const response=await fetch(base+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,text,data};}
  t.after(async()=>{
    await stop();
    for(const server of [mock,cloudflare]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-cloudflare-routing-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);
    await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  async function ready(){for(let attempt=0;;attempt++){
    if(child.exitCode!==null||child.signalCode!==null)throw Error(logs);
    if(attempt>=200)throw Error('Fixture did not start: '+logs);
    try{if((await api('/api/instance')).status===200)break;}catch{}
    await wait(25);
  }}
  await ready();
  async function restart(){await stop();start();await ready();}
  async function create(){const response=await api('/api/sessions',{model:MODEL});assert.equal(response.status,201,response.text);return response.data.session.id;}
  async function chat(prompt,options={},id=null){
    id??=await create();
    const response=await api('/api/sessions/'+id+'/messages',{content:prompt,model:MODEL,agent:true,computer:false,run:false,web:false,publish:false,cloudMode:'local',systemInstructions:'',...options},40000);
    assert.equal(response.status,200,response.text);
    const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,response.text);
    const saved=(await api('/api/sessions/'+id)).data.session.messages.at(-1);
    return {id,response,events,done,saved};
  }
  return {root,api,chat,restart,captured,plans,cloudflareCalls,publicCalls};
}

function assertDirect(result){
  assert.equal(result.saved.team,undefined,'Hosting without a confirmed project must not create an analysis-only team.');
  assert.equal(result.saved.workflow,undefined,'Remote hosting must not require fabricated local code mutations.');
}
function assertNeedsSetup(result){assert.equal(result.success,false);assert.equal(result.recoverable,true);assert.equal(result.status,'needs_setup');}

test('domain diagnosis is read only, keeps public lookups credential free and retains missing setup',async t=>{
  const f=await fixture(t),result=await f.api('/api/hosting/cloudflare/diagnose',{hostname:HOST});
  assert.equal(result.status,200,result.text);assert.equal(result.data.status,'needs_setup');assert.equal(result.data.success,false);assert.equal(result.data.hostname,HOST);
  assert.ok(f.publicCalls.length>=9);assert.ok(f.publicCalls.every(request=>request.method==='GET'&&!request.authorization));assert.equal(f.cloudflareCalls.length,0);
  assert.equal(result.text.includes('fixture-vanta-cloudflare-test-token'),false);assert.equal(result.data.registration.registrarName,'Fixture Registrar');
  const before=f.publicCalls.length;
  assert.equal((await f.api('/api/hosting/cloudflare/diagnose',{hostname:'https://'+HOST+'/private'})).status,400);
  const instance=JSON.parse(await readFile(path.join(f.root,'.vanta-runtime/instance.json'),'utf8'));
  const foreign=await fetch('http://127.0.0.1:'+instance.port+'/api/hosting/cloudflare/diagnose',{method:'POST',headers:{'content-type':'application/json',origin:'https://foreign.invalid'},body:JSON.stringify({hostname:HOST})});
  assert.equal(foreign.status,403);assert.equal(f.publicCalls.length,before);
});

test('a Cloudflare domain mission does not inherit an unrelated completed local project',async t=>{
  const f=await fixture(t),old='Inspect my nightcore program.',prompt='Fix my website example.com and move its DNS to Cloudflare.';
  await mkdir(path.join(f.root,'projects/nightcore-program'),{recursive:true});await writeFile(path.join(f.root,'projects/nightcore-program/index.html'),'<title>Unrelated program</title>');
  const prior=await f.chat(old),filename=path.join(f.root,'data/sessions.json'),store=JSON.parse(await readFile(filename,'utf8'));
  const session=store.sessions.find(session=>session.id===prior.id);session.messages.at(-1).team={id:'old-fixture-team',type:'project',project:'nightcore-program',status:'completed'};
  await writeFile(filename,JSON.stringify(store));await f.restart();
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_zone_status',{hostname:HOST}):undefined);
  const result=await f.chat(prompt,{publish:true},prior.id);assertDirect(result);assert.equal((await f.api('/api/teams')).data.tasks.length,0);
  assert.equal(await readFile(path.join(f.root,'projects/nightcore-program/index.html'),'utf8'),'<title>Unrelated program</title>');
});

test('uploads need an actual domain to source association rather than an old unrelated project mention',async t=>{
  const f=await fixture(t),old='My unrelated project is nightcore-program.',prompt='Host example.com on Cloudflare.',confirmed='Deploy project website-source to host example.com on Cloudflare.';
  const prior=await f.chat(old);
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_deploy',{project:'nightcore-program',projectName:'wrong-website'}):undefined);
  const rejected=await f.chat(prompt,{publish:true},prior.id);assertDirect(rejected);const receipt=rejected.saved.actions.find(action=>action.tool==='cloudflare_deploy');
  assert.equal(receipt.status,'needs_input');assert.equal(receipt.success,false);assert.match(receipt.detail,/not associated|No files were uploaded/);assert.equal(f.cloudflareCalls.length,0);
  // A source explicitly associated by the user reaches normal credential setup.
  f.plans.set(confirmed,({results})=>!results.length?call('cloudflare_deploy',{project:'website-source',projectName:'correct-website'}):undefined);
  const accepted=await f.chat(confirmed,{publish:true,systemInstructions:'Use a single agent for this request.'},prior.id);
  assertNeedsSetup(accepted.saved.actions.find(action=>action.tool==='cloudflare_deploy'));assert.equal(f.cloudflareCalls.length,0);
});

test('verified migration diagnostics establish DNS evidence while registrar completion needs its own actual receipt',{skip:process.platform!=='win32'},async t=>{
  const token=['vanta-cl','oudflare','-test-to','ken'].join(''),accountId='a'.repeat(32),zoneId='c'.repeat(32),assigned=['one.ns.fixture.invalid','two.ns.fixture.invalid'];
  const zone={id:zoneId,name:HOST,status:'active',account:{id:accountId},name_servers:assigned};
  const f=await fixture(t,{cloudflareHandler:request=>{
    assert.equal(request.method,'GET','Verification must not change account state.');assert.equal(request.authorization,'Bearer '+token);
    const url=new URL(request.url,'http://fixture');let result=[];
    if(url.pathname==='/client/v4/zones')result=[zone];
    else if(url.pathname==='/client/v4/zones/'+zoneId)result=zone;
    else if(url.pathname.endsWith('/dnssec'))result={status:'disabled'};
    else if(url.pathname.endsWith('/transfer-in-status'))result={state:'succeeded',completed:true,context:{domain_name:HOST}};
    return {status:200,body:{success:true,result}};
  },publicDNSHandler:request=>{
    if(request.url.includes('rdap.verisign.com'))return {ldhName:HOST,nameservers:assigned.map(ldhName=>({ldhName})),entities:[],status:[],secureDNS:{delegationSigned:false}};
    const type=new URL(request.url,'http://fixture').searchParams.get('type');
    return {Status:0,AD:false,Answer:type==='NS'?assigned.map(data=>({name:HOST,type:2,data,TTL:60})):type==='A'?[{name:HOST,type:1,data:'203.0.113.10',TTL:60}]:[]};
  }});
  const saved=await f.api('/api/hosting/cloudflare',{apiToken:token,accountId,enabled:true});assert.equal(saved.status,200,saved.text);
  const dns='Verify Cloudflare DNS for example.com.';f.plans.set(dns,({results})=>!results.length?call('cloudflare_migration_status',{hostname:HOST}):undefined);
  const diagnostic=await f.chat(dns);assert.equal(diagnostic.saved.hosting.verified,true);assert.equal(diagnostic.saved.hosting.dnsActive,true);assert.equal(diagnostic.saved.hosting.registrationTransferred,false);
  const receipt=diagnostic.saved.actions.find(action=>action.tool==='cloudflare_migration_status');assert.equal(receipt.delegationVerified,true);assert.equal(receipt.dnsReadAccessible,true);
  const missing='Transfer example.com registration from GoDaddy to Cloudflare.';f.plans.set(missing,({results})=>!results.length?call('cloudflare_zone_status',{hostname:HOST}):undefined);
  const incomplete=await f.chat(missing);assert.equal(incomplete.saved.hosting.verified,false);assert.equal(incomplete.saved.hosting.registrationTransferred,false);assert.match(incomplete.saved.hosting.message,/completed registrar transfer/);
  const verified='Verify the completed registrar transfer of example.com to Cloudflare.';f.plans.set(verified,({results})=>!results.length?call('cloudflare_registrar_status',{hostname:HOST}):undefined);
  const transferred=await f.chat(verified);assert.equal(transferred.saved.hosting.verified,true);assert.equal(transferred.saved.hosting.registrationTransferred,true);
  assert.ok(f.cloudflareCalls.every(request=>request.method==='GET'));
});

test('the reported website repair and Cloudflare request stays in direct tool mode without inventing a project',async t=>{
  const f=await fixture(t),prompt='fix my website its example.com i want it to be hosted on cloudflare you can use my pc to fix the website';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_status'):undefined);
  const result=await f.chat(prompt,{computer:true});
  assertDirect(result);
  assert.ok(READ_TOOLS.every(name=>names(f.captured[0].body).includes(name)),'Hosting work must expose actual Cloudflare read tools.');
  assertNeedsSetup(f.captured.at(-1).results.find(item=>item.name==='cloudflare_status'));
  const action=result.saved.actions.find(item=>item.tool==='cloudflare_status');assert.ok(action,'Actual Cloudflare calls must appear in action history.');assertNeedsSetup(action);
  assert.deepEqual(await readdir(path.join(f.root,'projects')),[]);
  assert.equal(f.captured.some(item=>item.body.messages.some(message=>/^Execution controller:/.test(message.content||''))),false);
  assert.equal(f.cloudflareCalls.length,0);
});

test('Cloudflare account and DNS inspections remain available with Public off and report missing setup honestly',async t=>{
  const f=await fixture(t),prompt='Inspect Cloudflare hosting and DNS for example.com.';
  f.plans.set(prompt,({results})=>!results.length?[call('cloudflare_status'),call('cloudflare_zone_status',{hostname:HOST}),call('cloudflare_dns_records',{hostname:HOST})]:undefined);
  const result=await f.chat(prompt);assertDirect(result);
  const tools=names(f.captured[0].body);assert.ok(READ_TOOLS.every(name=>tools.includes(name)));assert.ok(MUTATION_TOOLS.every(name=>!tools.includes(name)));
  const results=f.captured.at(-1).results;assert.equal(results.length,3);results.forEach(assertNeedsSetup);
  for(const name of ['cloudflare_status','cloudflare_zone_status','cloudflare_dns_records'])assertNeedsSetup(result.saved.actions.find(item=>item.tool===name));
  assert.equal(result.saved.actions.some(action=>MUTATION_TOOLS.includes(action.tool)&&action.success),false);
  assert.equal(f.cloudflareCalls.length,0);
});

test('an explicit Cloudflare mission with Public on advertises mutation tools but never claims success without credentials',async t=>{
  const f=await fixture(t),prompt='Host example.com on Cloudflare; create its zone if needed.';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_zone_create',{hostname:HOST}):undefined);
  const result=await f.chat(prompt,{publish:true});assertDirect(result);
  assert.ok([...READ_TOOLS,...MUTATION_TOOLS].every(name=>names(f.captured[0].body).includes(name)));
  assertNeedsSetup(f.captured.at(-1).results[0]);assertNeedsSetup(result.saved.actions.find(action=>action.tool==='cloudflare_zone_create'));
  assert.equal(result.saved.actions.some(action=>action.tool==='cloudflare_zone_create'&&action.success),false);
  assert.equal(f.cloudflareCalls.length,0);
});

test('Public off rejects every Cloudflare mutation even if the model emits an unadvertised call',async t=>{
  const f=await fixture(t),prompt='Inspect Cloudflare hosting for example.com; Public is off.';
  f.plans.set(prompt,({results})=>!results.length?[
    call('cloudflare_zone_create',{hostname:HOST}),
    call('cloudflare_zone_activation_check',{hostname:HOST}),
    call('cloudflare_dns_update',{hostname:HOST,type:'TXT',name:HOST,content:'offline-fixture'}),
    call('cloudflare_deploy',{projectName:'offline-fixture',allowCreate:true}),
    call('cloudflare_domain_attach',{projectName:'offline-fixture',hostname:HOST})
  ]:undefined);
  const result=await f.chat(prompt);assertDirect(result);
  assert.ok(MUTATION_TOOLS.every(name=>!names(f.captured[0].body).includes(name)));
  const denied=f.captured.at(-1).results;assert.equal(denied.length,5);
  for(const item of denied){assert.equal(item.success,false);assert.match(item.error||item.message||'',/not enabled|permission|Public/i);}
  assert.equal(result.saved.actions.some(action=>MUTATION_TOOLS.includes(action.tool)&&action.success),false);assert.equal(f.cloudflareCalls.length,0);
});

test('Agent off denies even a model-invented Cloudflare read call at the executor boundary',async t=>{
  const f=await fixture(t),prompt='Inspect Cloudflare for example.com without Agent enabled.';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_status'):undefined);
  const result=await f.chat(prompt,{agent:false,publish:true,web:true});
  assert.ok([...READ_TOOLS,...MUTATION_TOOLS].every(name=>!names(f.captured[0].body).includes(name)));
  const toolResult=f.captured.at(-1).results.find(item=>item.name==='cloudflare_status');assert.equal(toolResult.success,false);assert.match(toolResult.error||toolResult.message||'',/not enabled|permission|Agent/i);
  assert.equal(result.saved.actions.some(action=>action.tool==='cloudflare_status'&&action.success),false);assert.equal(f.cloudflareCalls.length,0);
});

test('Public permission alone cannot grant Cloudflare tools or mutate a domain in an unrelated conversation',async t=>{
  const f=await fixture(t),prompt='Tell me one interesting fact about the moon.';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_zone_create',{hostname:HOST}):undefined);
  const result=await f.chat(prompt,{publish:true});
  assert.ok([...READ_TOOLS,...MUTATION_TOOLS].every(name=>!names(f.captured[0].body).includes(name)));
  const toolResult=f.captured.at(-1).results[0];assert.equal(toolResult.success,false);assert.match(toolResult.error||toolResult.message||'',/not enabled|permission|Cloudflare|hosting/i);
  assert.equal(result.saved.actions.some(action=>MUTATION_TOOLS.includes(action.tool)&&action.success),false);assert.equal(f.cloudflareCalls.length,0);
});

test('Public on cannot authorize a mutation for a domain absent from the user mission',async t=>{
  const f=await fixture(t),prompt='Set up Cloudflare hosting for example.com.';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_zone_create',{hostname:'unrequested.example'}):undefined);
  const result=await f.chat(prompt,{publish:true});assertDirect(result);
  const rejected=f.captured.at(-1).results[0];assert.equal(rejected.success,false);assert.match(rejected.error||rejected.message||'',/domain|host|scope|requested|authorized/i);
  assert.notEqual(rejected.status,'needs_setup','Domain authorization must be checked before credential setup.');
  assert.equal(result.saved.actions.some(action=>action.tool==='cloudflare_zone_create'&&action.success),false);assert.equal(f.cloudflareCalls.length,0);
});

test('a follow-up inspection retains the requested Cloudflare context without inventing a project',async t=>{
  const f=await fixture(t),first='Inspect Cloudflare hosting for example.com.',second='Check the zone status again.';
  f.plans.set(first,({results})=>!results.length?call('cloudflare_status'):undefined);
  f.plans.set(second,({results})=>!results.length?call('cloudflare_zone_status',{hostname:HOST}):undefined);
  const prior=await f.chat(first),result=await f.chat(second,{},prior.id);assertDirect(prior);assertDirect(result);
  const turns=f.captured.filter(item=>item.prompt===second);assert.ok(turns.length);assert.ok(READ_TOOLS.every(name=>names(turns[0].body).includes(name)));
  assertNeedsSetup(turns.at(-1).results[0]);assertNeedsSetup(result.saved.actions.find(action=>action.tool==='cloudflare_zone_status'));
  assert.deepEqual(await readdir(path.join(f.root,'projects')),[]);assert.equal(f.cloudflareCalls.length,0);
});

test('a confirmed project repair uses six roles with actual Cloudflare reads and restricts mutations to Improvement',async t=>{
  const f=await fixture(t),prompt='Use all six agents to fix existing project hosting-team, update its README, and deploy its website for example.com on Cloudflare.';
  await mkdir(path.join(f.root,'projects/hosting-team'),{recursive:true});
  await writeFile(path.join(f.root,'projects/hosting-team/index.html'),'<!doctype html><title>Cloudflare routing fixture</title><p>Local fixture</p>');
  const seen=new Map();
  f.plans.set(prompt,({body,results})=>{
    const role=roleName(body);if(role)seen.set(role,names(body));
    if(role==='Coding agent'&&!results.length)return call('site_write',{project:'hosting-team',file:'README.md',content:'# Hosting fixture\nCloudflare credentials are required before deployment.\n'});
    if(role==='Review agent'&&!results.length)return call('cloudflare_zone_status',{hostname:HOST});
  });
  const result=await f.chat(prompt,{publish:true});assert.ok(result.saved.team,result.response.text);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
  assert.equal(task.type,'project');assert.equal(task.project,'hosting-team');assert.equal(task.steps.length,6);assert.equal(seen.size,6);
  for(const role of ['Researcher','Coding agent','Testing agent','Review agent','Improvement agent'])assert.ok(READ_TOOLS.every(name=>seen.get(role)?.includes(name)),role+' must receive real read tools.');
  for(const [role,tools] of seen)assert.ok(MUTATION_TOOLS.every(name=>role==='Improvement agent'?tools.includes(name):!tools.includes(name)),role+' mutation contract');
  assertNeedsSetup(task.actions.find(action=>action.tool==='cloudflare_zone_status'));
  assert.equal(await readFile(path.join(f.root,'projects/hosting-team/README.md'),'utf8'),'# Hosting fixture\nCloudflare credentials are required before deployment.\n');
  assert.equal(task.actions.some(action=>MUTATION_TOOLS.includes(action.tool)&&action.success),false);assert.equal(f.cloudflareCalls.length,0);
});

test('the Cloudflare settings API reports sanitized state and rejects empty credentials without persistence',async t=>{
  const f=await fixture(t),initial=await f.api('/api/hosting/cloudflare');assert.equal(initial.status,200,initial.text);assert.equal(typeof initial.data,'object');
  assert.equal(initial.data.hasToken,false);assert.equal(initial.data.enabled,false);assert.equal(initial.data.status,'unconfigured');
  assert.equal(Object.keys(initial.data).some(key=>/^(?:apiToken|token|secret)$/i.test(key)),false);
  const blank=await f.api('/api/hosting/cloudflare',{apiToken:'',accountId:'',enabled:true});assert.ok(blank.status>=400&&blank.status<500,blank.text);
  assert.equal(await lstat(path.join(f.root,'data/credentials.cloudflare.json')).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error)),false);
  assert.equal(f.cloudflareCalls.length,0);
});

test('missing Cloudflare evidence replaces a false hosting claim while preserving the original model draft',async t=>{
  const lie='Your site is fully hosted on Cloudflare now and all migration work is complete.';
  const f=await fixture(t,{finalContent:lie}),prompt='Host example.com on Cloudflare now.';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_zone_create',{hostname:HOST}):undefined);
  const result=await f.chat(prompt,{publish:true});assertDirect(result);
  assert.equal(result.saved.hosting.verified,false);assert.equal(result.saved.hosting.status,'needs_setup');assert.ok(result.saved.hosting.pending.some(item=>item.tool==='cloudflare_zone_create'&&item.status==='needs_setup'));
  assert.equal(result.saved.hosting.draftText,lie);assert.equal(result.saved.content.includes(lie),false);
  assert.match(result.saved.content,/Cloudflare migration is incomplete/i);assert.match(result.saved.content,/connect.*Cloudflare|Settings|API token/i);
  assert.equal(result.saved.actions.some(action=>MUTATION_TOOLS.includes(action.tool)&&action.success),false);assert.equal(f.cloudflareCalls.length,0);
});

test('verified Cloudflare credentials use native encrypted storage and rejected updates preserve the working connection',{skip:process.platform!=='win32'},async t=>{
  const token=['vanta-cl','oudflare','-test-to','ken'].join(''),accountId='a'.repeat(32);let reject=false;
  const f=await fixture(t,{cloudflareHandler:request=>{
    assert.equal(request.method,'GET','The credential lifecycle must perform inspections only.');
    assert.equal(request.authorization,'Bearer '+token);assert.match(request.url,/^\/client\/v4\/(?:accounts\/|zones\?)/);
    return reject?{status:403,body:{success:false,errors:[{code:10000,message:'Fixture credential rejected'}]}}:{status:200,body:{success:true,result:[]}};
  }});
  const accepted=await f.api('/api/hosting/cloudflare',{apiToken:token,accountId,enabled:true});assert.equal(accepted.status,200,accepted.text);
  assert.equal(accepted.data.hasToken,true);assert.equal(accepted.data.enabled,true);assert.equal(accepted.data.status,'verified');assert.equal(accepted.data.accountId,accountId);assert.deepEqual(accepted.data.permissions,{pages:true,zones:true,dnsRecords:null});
  assert.equal(accepted.text.includes(token),false);assert.equal(Object.hasOwn(accepted.data,'encryptedToken'),false);assert.equal(f.cloudflareCalls.length,2);
  const filename=path.join(f.root,'data/credentials.cloudflare.json'),before=await readFile(filename,'utf8'),stored=JSON.parse(before);
  assert.equal(before.includes(token),false);assert.equal(stored.tokenProtection,'Windows DPAPI CurrentUser');assert.equal(typeof stored.encryptedToken,'string');assert.ok(stored.encryptedToken.length>token.length);
  reject=true;
  const denied=await f.api('/api/hosting/cloudflare',{apiToken:token,accountId:'b'.repeat(32),enabled:true});assert.ok(denied.status>=400,denied.text);
  assert.equal(await readFile(filename,'utf8'),before,'An unverified replacement must not overwrite saved credentials.');
  const preserved=await f.api('/api/hosting/cloudflare');assert.equal(preserved.data.accountId,accountId);assert.equal(preserved.data.hasToken,true);assert.equal(preserved.data.status,'verified');
  const failedVerification=await f.api('/api/hosting/cloudflare/verify',{});assert.ok(failedVerification.status>=400,failedVerification.text);
  const errorState=await f.api('/api/hosting/cloudflare');assert.equal(errorState.status,200,errorState.text);assert.equal(errorState.data.status,'error');assert.equal(errorState.data.hasToken,true);assert.equal(errorState.data.accountId,accountId);assert.match(errorState.data.error,/denied|permission|token/i);assert.equal(errorState.text.includes(token),false);
  const failedBytes=await readFile(filename,'utf8'),failedStored=JSON.parse(failedBytes);assert.equal(failedStored.encryptedToken,stored.encryptedToken);assert.equal(failedStored.accountId,accountId);assert.equal(failedStored.error,errorState.data.error);assert.equal(failedBytes.includes(token),false);
  await f.restart();
  const hydrated=await f.api('/api/hosting/cloudflare');assert.equal(hydrated.status,200,hydrated.text);assert.equal(hydrated.data.status,'error');assert.equal(hydrated.data.hasToken,true);assert.equal(hydrated.data.error,errorState.data.error);assert.equal(hydrated.text.includes(token),false);assert.equal(await readFile(filename,'utf8'),failedBytes);
  reject=false;
  const verified=await f.api('/api/hosting/cloudflare/verify',{});assert.equal(verified.status,200,verified.text);assert.equal(verified.data.status,'verified');assert.equal(verified.data.error,null);assert.equal(verified.text.includes(token),false);assert.equal(JSON.parse(await readFile(filename,'utf8')).error,null);
  const removed=await f.api('/api/hosting/cloudflare/token',undefined,20000,'DELETE');assert.equal(removed.status,200,removed.text);assert.equal(removed.data.hasToken,false);assert.equal(removed.data.enabled,false);assert.equal(removed.data.status,'unconfigured');
  const deleted=JSON.parse(await readFile(filename,'utf8'));assert.equal(deleted.encryptedToken,null);assert.equal(deleted.enabled,false);assert.equal(JSON.stringify(deleted).includes(token),false);
  const beforeStatus=f.cloudflareCalls.length,prompt='Inspect Cloudflare hosting for example.com after removing its token.';
  f.plans.set(prompt,({results})=>!results.length?call('cloudflare_status'):undefined);
  const result=await f.chat(prompt);assertNeedsSetup(result.saved.actions.find(action=>action.tool==='cloudflare_status'));assert.equal(f.cloudflareCalls.length,beforeStatus);
});

test('a new hosting mission requires new API evidence instead of trusting receipts in an older assistant reply',{skip:process.platform!=='win32'},async t=>{
  const token=['vanta-cl','oudflare','-test-to','ken'].join(''),accountId='a'.repeat(32),projectName='routing-fixture',deploymentId='fixture-deployment';
  const lie='Your site is fully hosted on Cloudflare now and all migration work is complete.';
  const f=await fixture(t,{finalContent:lie,cloudflareHandler:request=>{
    assert.equal(request.method,'GET','Evidence verification must not upload or change DNS.');assert.equal(request.authorization,'Bearer '+token);
    const url=new URL(request.url,'http://fixture');let result=[];
    if(url.pathname.endsWith('/deployments/'+deploymentId))result={id:deploymentId,url:'https://fixture.routing-fixture.pages.dev',latest_stage:{name:'deploy',status:'success'},environment:'production'};
    else if(url.pathname.endsWith('/domains/'+HOST))result={name:HOST,status:'active'};
    else if(url.pathname==='/client/v4/zones'&&url.searchParams.get('name')===HOST)result=[{id:'c'.repeat(32),name:HOST,status:'active',account:{id:accountId},name_servers:['one.fixture.invalid','two.fixture.invalid']}];
    return {status:200,body:{success:true,result}};
  }});
  const connected=await f.api('/api/hosting/cloudflare',{apiToken:token,accountId,enabled:true});assert.equal(connected.status,200,connected.text);
  const first='Verify existing Cloudflare website hosting for example.com using its actual deployment, domain and zone.',second='Confirm Cloudflare website hosting for example.com again.';
  f.plans.set(first,({results})=>!results.length?[
    call('cloudflare_deployment_status',{projectName,deploymentId}),
    call('cloudflare_domain_status',{projectName,hostname:HOST}),
    call('cloudflare_zone_status',{hostname:HOST})
  ]:undefined);
  f.plans.set(second,()=>undefined);
  const prior=await f.chat(first);assertDirect(prior);assert.equal(prior.saved.hosting.verified,true);assert.equal(prior.saved.hosting.status,'verified');assert.equal(prior.saved.hosting.dnsActive,true);
  assert.equal(prior.saved.actions.length,3);assert.ok(prior.saved.actions.every(action=>action.success));
  const callsBefore=f.cloudflareCalls.length,result=await f.chat(second,{},prior.id);assertDirect(result);
  assert.deepEqual(result.saved.actions,[]);assert.equal(result.saved.hosting.verified,false);assert.equal(result.saved.hosting.status,'incomplete');assert.equal(result.saved.hosting.deployment,null);
  assert.equal(result.saved.hosting.draftText,lie);assert.equal(result.saved.content.includes(lie),false);assert.match(result.saved.content,/Cloudflare migration is incomplete/i);assert.equal(f.cloudflareCalls.length,callsBefore);
});
