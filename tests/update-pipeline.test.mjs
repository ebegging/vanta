import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {mkdtemp,mkdir,readFile,writeFile,cp,rm,lstat,readdir} from 'node:fs/promises';
import {collectSelfUpdateSources} from '../tools/self-update-sources.mjs';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const trustedFiles=['tools/build-unified.mjs','tools/unified-bootstrap.mjs','tools/apply-approved-update.mjs','tools/atomic-file.mjs','tools/verify-self-update.mjs','tools/self-update-sources.mjs'];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const diagnosticBootstrap="import {getAsset} from 'node:sea';const manifest=JSON.parse(getAsset('source-manifest.json','utf8'));console.log(JSON.stringify({...manifest,checks:{node:true,npm:true,chromium:true,cloudflared:true}}));\n";
const runtimeHashes=new Map();
async function fileHash(filename){const digest=createHash('sha256');for await(const chunk of createReadStream(filename))digest.update(chunk);return digest.digest('hex');}
async function runtimePack(){
  const candidates=[process.env.VANTA_RUNTIME_PACK,process.env.VANTA_RUNTIME_ROOT?process.env.VANTA_RUNTIME_ROOT+'.pack.gz':null,path.join(sourceRoot,'runtime.pack.gz')];
  for(const entry of await readdir(path.join(sourceRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[]))if(entry.isFile()&&/^runtime-[a-f0-9]+\.pack\.gz$/i.test(entry.name))candidates.push(path.join(sourceRoot,'.vanta-runtime',entry.name));
  for(const file of candidates.filter(Boolean)){
    const info=await lstat(file).catch(()=>null);if(!info?.isFile()||info.isSymbolicLink())continue;
    if(!runtimeHashes.has(file))runtimeHashes.set(file,await fileHash(file));const sha256=runtimeHashes.get(file);
    const nodes=[process.env.VANTA_NODE_BINARY,process.env.VANTA_RUNTIME_ROOT&&path.join(process.env.VANTA_RUNTIME_ROOT,'node.exe'),path.join(file.replace(/\.pack\.gz$/i,''),'node.exe'),path.join(sourceRoot,'.vanta-runtime','runtime-'+sha256.slice(0,20),'node.exe')].filter(Boolean);
    for(const node of nodes){const entry=await lstat(node).catch(()=>null);if(entry?.isFile()&&!entry.isSymbolicLink())return {file,sha256,node};}
    throw Error('Packaged update tests require the runtime Node executable (with --build-sea support). Set VANTA_NODE_BINARY or extract the matching runtime archive.');
  }
  throw Error('The real packaged-update tests require a Vanta runtime archive: set VANTA_RUNTIME_PACK or provide .vanta-runtime/runtime-<hash>.pack.gz.');
}
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
function createFixtureTransport(base){
  // Fixtures deliberately restart on the same origin. Own their connections so no
  // global fetch pool can retain sockets from a previous server or idle interval.
  // No request is retried: a reset, including after a mutation, remains a failure.
  const agent=new http.Agent({keepAlive:false});let closed=false;
  return {
    close(){closed=true;agent.destroy();},
    request(route,method='GET',body,headers={}){
      if(closed)return Promise.reject(Object.assign(Error('Fixture transport is closed.'),{code:'FIXTURE_TRANSPORT_CLOSED'}));
      return new Promise((resolve,reject)=>{
        const payload=body===undefined?undefined:JSON.stringify(body);
        const request=http.request(new URL(route,base),{method,agent,headers:{'Content-Type':'application/json',...(payload===undefined?{}:{'Content-Length':Buffer.byteLength(payload)}),...headers},signal:AbortSignal.timeout(120000)},response=>{
          const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.once('error',reject);
          response.once('end',()=>resolve({status:response.statusCode,text:Buffer.concat(chunks).toString('utf8')}));
        });
        request.once('error',reject);request.end(payload);
      });
    }
  };
}

test('fixture transport uses fresh owned connections and closes its server generation',async t=>{
  const sockets=new Set(),server=http.createServer((req,res)=>{sockets.add(req.socket);res.end('ok');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port,base='http://127.0.0.1:'+port,first=createFixtureTransport(base);let second;
  t.after(async()=>{first.close();second?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  assert.equal((await first.request('/first')).status,200);assert.equal((await first.request('/second','POST',{value:'fixture'})).status,200);
  assert.equal(sockets.size,2,'Sequential requests must not reuse an idle socket.');first.close();
  await assert.rejects(first.request('/closed'),{code:'FIXTURE_TRANSPORT_CLOSED'});
  await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  second=createFixtureTransport(base);assert.equal((await second.request('/next-generation')).status,200);assert.equal(sockets.size,3);
});

test('fixture transport reports resets without retrying GET or POST requests',async t=>{
  const calls=[],server=http.createServer((req,res)=>{calls.push(req.method+' '+req.url);req.resume();req.once('end',()=>{if(req.url==='/partial'){res.writeHead(200,{'Content-Length':100});res.write('incomplete');setImmediate(()=>req.socket.destroy());}else req.socket.destroy();});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const transport=createFixtureTransport('http://127.0.0.1:'+server.address().port);
  t.after(async()=>{transport.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  await assert.rejects(transport.request('/reset'),{code:'ECONNRESET'});
  await assert.rejects(transport.request('/reset','POST',{mutation:'received once'}),{code:'ECONNRESET'});
  await assert.rejects(transport.request('/partial'),{code:'ECONNRESET'});
  await assert.rejects(transport.request('/partial','POST',{mutation:'received once'}),{code:'ECONNRESET'});
  assert.deepEqual(calls,['GET /reset','POST /reset','GET /partial','POST /partial'],'Neither a read nor a mutation may be silently retried; truncated responses must fail.');
});
async function fixture(t,{packaged=false,builderFailure=false,legacyApplied=false,missingManifest=false,failedCore=false,installFixture=false}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-update-pipeline-')),editable=path.join(dir,'home'),source=path.join(editable,'.vanta-runtime','source-fixture'),trusted=path.join(editable,'.vanta-runtime','run-fixture');
  let app,exited,transport,logs='',buildId='0123456789abcdef0123',generation=0,phase='fixture startup';
  const requests=[];
  async function stop(){transport?.close();if(app?.exitCode===null){if(app.connected)app.send({type:'vanta-shutdown'});else app.kill();await Promise.race([exited,wait(5000)]);if(app.exitCode===null){app.kill();await Promise.race([exited,wait(5000)]);}}}
  t.after(async()=>{await stop();assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));assert.match(path.basename(dir),/^vanta-update-pipeline-/);await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});});
  await mkdir(path.join(editable,'data'),{recursive:true});
  for(const file of ['server.mjs','package.json'])await cp(path.join(sourceRoot,file),path.join(editable,file));
  for(const folder of ['public','tools','tests'])await cp(path.join(sourceRoot,folder),path.join(editable,folder),{recursive:true});
  const snapshotManifest=await collectSelfUpdateSources(editable,{copyTo:source});await collectSelfUpdateSources(source,{copyTo:trusted});
  const originals={},baseline={};for(const item of snapshotManifest){originals[item.path]=await readFile(path.join(source,...item.path.split('/')));baseline[item.path]=item.sha256;}
  const realBuilder=originals['tools/build-unified.mjs'].toString('utf8'),realBootstrap=originals['tools/unified-bootstrap.mjs'].toString('utf8');
  const builderPath=path.join(trusted,'tools','build-unified.mjs');if(builderFailure)await writeFile(builderPath,"await new Promise(resolve=>setTimeout(resolve,1500));throw Error('Fixture compiler failed deliberately');\n");
  let pack,packHash,nodeBinary=process.execPath;if(packaged){const runtime=await runtimePack();pack=runtime.file;packHash=runtime.sha256;nodeBinary=runtime.node;}else{pack=path.join(dir,'unused-runtime.pack.gz');await writeFile(pack,'Source-only fixture; never built.');packHash=await fileHash(pack);}
  const tasks=[];
  for(let index=0;index<2;index++){
    const id=randomUUID(),project='vanta-upgrade-fixture-'+id.slice(0,8),folder=path.join(editable,'projects',project);
    await collectSelfUpdateSources(source,{copyTo:folder});
    const candidate=Buffer.from(originals['public/index.html'].toString().replace(/<title>[^<]*<\/title>/,`<title>Approved fixture title ${index}</title>`));await writeFile(path.join(folder,'public','index.html'),candidate);
    const changes=[{file:'public/index.html',from:baseline['public/index.html'].slice(0,12),to:hash(candidate).slice(0,12),fromSha256:baseline['public/index.html'],toSha256:hash(candidate)}];
    if(failedCore){const broken=originals['server.mjs'].toString().replace('roles:TEAM_ROLES.length','roles:7319');assert.notEqual(broken,originals['server.mjs'].toString(),'Fixture must change the API contract checked by the trusted test.');await writeFile(path.join(folder,'server.mjs'),broken);changes.push({file:'server.mjs',from:baseline['server.mjs'].slice(0,12),to:hash(broken).slice(0,12),fromSha256:baseline['server.mjs'],toSha256:hash(broken)});}
    const now=new Date().toISOString();const task={id,type:'self-improve',status:legacyApplied&&index===0?'applied':'awaiting_approval',project,objective:'Update the fixture title.',model:'qwen3:14b',run:false,baseline:{...baseline},...(!missingManifest?{snapshotManifest}:{}),proposal:{changes},validation:{passed:true,checks:['Fixture source snapshot staged for required approval checks.'],failures:[],skipped:[]},steps:[],events:[],createdAt:now,updatedAt:now,completionAuditVersion:1};tasks.push(task);
    if(legacyApplied&&index===0){delete task.snapshotManifest;await writeFile(path.join(source,'public','index.html'),candidate);const backup=path.join(editable,'data','upgrade-backups',id,'public');await mkdir(backup,{recursive:true});await writeFile(path.join(backup,'index.html'),originals['public/index.html']);}
  }
  if(installFixture){
    // This route fixture launches a real harmless Node receipt writer. Only the
    // canonical spawn is intercepted; actual SEA startup is tested separately.
    const canonical=path.join(editable,'Vanta Unified.exe'),receiptWriter=path.join(dir,'install-receipt.mjs');
    await writeFile(canonical,'Harmless canonical fixture; execution is intercepted only in the trusted test server.');
    await writeFile(receiptWriter,"import {appendFile} from 'node:fs/promises';import path from 'node:path';const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.startsWith('VANTA_')||key==='OPEN_BROWSER'));await appendFile(path.join(process.env.VANTA_HOME,'install-receipts.jsonl'),JSON.stringify({pid:process.pid,cwd:process.cwd(),env,request:JSON.parse(process.argv[2])})+'\\n');\n");
    const original=await readFile(path.join(trusted,'server.mjs'),'utf8'),importText="import { execFile, spawn } from 'node:child_process';";
    assert.ok(original.includes(importText),'Fixture must intercept only the known child-process import.');
    const wrapper="import { execFile, spawn as fixtureRealSpawn } from 'node:child_process';\nconst spawn=(file,args,options)=>file==="+JSON.stringify(canonical)+"?fixtureRealSpawn("+JSON.stringify(process.execPath)+",["+JSON.stringify(receiptWriter)+",JSON.stringify({executable:file,args,windowsHide:options.windowsHide,detached:options.detached})],options):fixtureRealSpawn(file,args,options);";
    await writeFile(path.join(trusted,'server.mjs'),original.replace(importText,wrapper));
    const task=tasks[0],updateId=randomUUID(),candidateFolder=path.join(editable,'.vanta-runtime','updates',updateId),candidate=Buffer.from('Checksum-valid pending fixture; never executed by this route test.');
    await mkdir(candidateFolder,{recursive:true});await writeFile(path.join(candidateFolder,'Vanta Unified.exe'),candidate);
    const pending={schema:1,status:'pending',updateId,approvedTaskId:task.id,fromBuildId:buildId,toBuildId:'b'.repeat(20),exeRelative:`updates/${updateId}/Vanta Unified.exe`,sha256:hash(candidate),size:candidate.length};
    await writeFile(path.join(editable,'.vanta-runtime','updates','pending.json'),JSON.stringify(pending));
    task.status='applied';task.update={state:'ready_for_restart',mode:'packaged',canRebuild:true,canInstall:true,updateId,fromBuildId:pending.fromBuildId,toBuildId:pending.toBuildId,verification:{passed:true}};
  }
  await writeFile(path.join(editable,'data','agent-teams.json'),JSON.stringify({tasks}));
  const port=await freePort(),base=`http://127.0.0.1:${port}`;
  async function api(route,method='GET',body,headers={}){
    const request={method,route,phase,generation,at:new Date().toISOString()};requests.push(request);if(requests.length>12)requests.shift();
    try{const response=await transport.request(route,method,body,headers);request.status=response.status;const text=response.text;let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
    catch(error){request.error=error.message;const cause=error.cause||error;throw new Error(`Fixture API ${method} ${route} failed during ${phase} (generation ${generation}, pid ${app?.pid}, exit ${app?.exitCode}, signal ${app?.signalCode}): ${error.message}; cause ${cause?.code||cause?.name||'none'}: ${cause?.message||''}\nRequests: ${JSON.stringify(requests)}\nServer output:\n${logs.slice(-12000)}`,{cause:error});}
  }
  async function start(){
    generation++;transport=createFixtureTransport(base);
    const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('VANTA_'))delete env[key];
    Object.assign(env,{VANTA_HOME:editable,VANTA_SOURCE_ROOT:source,VANTA_PUBLIC_ROOT:path.join(trusted,'public'),VANTA_NODE_BINARY:nodeBinary,VANTA_BUILD_ID:buildId,VANTA_RUNNING_EXE:packaged?path.join(editable,'Vanta Unified.exe'):'',VANTA_TRUSTED_BUILD_ROOT:trusted,VANTA_RUNTIME_PACK:pack,VANTA_RUNTIME_SHA256:packHash,PORT:String(port),OPEN_BROWSER:'0',OPENAI_API_KEY:'',OLLAMA_BASE:'http://127.0.0.1:1'});
    app=spawn(process.execPath,[path.join(trusted,'server.mjs')],{cwd:editable,windowsHide:true,env,stdio:['ignore','pipe','pipe','ipc']});
    app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);exited=new Promise(resolve=>app.once('exit',resolve));
    for(let i=0;i<200;i++){try{if((await api('/api/instance')).status===200)return;}catch{}if(app.exitCode!==null)throw Error(logs);await wait(50);}throw Error('Fixture failed to start: '+logs);
  }
  await start();
  async function task(index=0){return (await api(`/api/teams/${tasks[index].id}`)).data.task;}
  async function until(states,index=0){const deadline=Date.now()+240000;while(Date.now()<deadline){const value=await task(index);if(states.includes(value.update?.state))return value;await wait(150);}throw Error('Update did not finish: '+JSON.stringify(await task(index))+'\n'+logs);}
  async function buildSources(){const manifest=await collectSelfUpdateSources(source);for(const file of trustedFiles){const entry=manifest.find(item=>item.path===file);assert.ok(entry,'Trusted build source is present: '+file);entry.sha256=hash(await readFile(path.join(trusted,...file.split('/'))));}return manifest;}
  return {dir,editable,source,trusted,pack,packHash,originals,baseline,snapshotManifest,tasks,api,task,until,builderPath,realBuilder,realBootstrap,buildSources,phase:value=>{phase=value;},approve:()=>api(`/api/teams/${tasks[0].id}/approve`,'POST',{}),rollback:()=>api(`/api/teams/${tasks[0].id}/rollback`,'POST',{}),install:()=>api(`/api/teams/${tasks[0].id}/install`,'POST',{}),restart:async id=>{await stop();buildId=id;await start();}};
}

test('source approval runs real core tests with Run off, synchronizes copies and blocks unverifiable old tasks',async t=>{
  const f=await fixture(t);const approved=await f.approve();assert.equal(approved.status,200,approved.text);assert.equal(approved.data.update.state,'source_applied');assert.equal(approved.data.update.canRebuild,false);
  const reviewed=await f.task();assert.ok(reviewed.validation.checks.some(value=>/integration.*passed/i.test(value)),JSON.stringify(reviewed.validation));assert.equal(reviewed.sourceManifest.length,f.snapshotManifest.length);
  assert.deepEqual(await readFile(path.join(f.source,'public','index.html')),await readFile(path.join(f.editable,'public','index.html')));
  assert.deepEqual(await readFile(path.join(f.editable,'data','upgrade-backups',f.tasks[0].id,'public','index.html')),f.originals['public/index.html']);
  const rolledBack=await f.rollback();assert.equal(rolledBack.status,200,rolledBack.text);assert.equal(rolledBack.data.update.direction,'rollback');
  for(const folder of [f.source,f.editable])assert.deepEqual(await readFile(path.join(folder,'public','index.html')),f.originals['public/index.html']);
  const legacy=await fixture(t,{legacyApplied:true});const newer=Buffer.from('/* independently edited newer styles */\n');await writeFile(path.join(legacy.source,'public','styles.css'),newer);
  const rejected=await legacy.approve();assert.equal(rejected.status,409,rejected.text);assert.match(rejected.text,/manifest|snapshot|new self-improvement|new improvement/i);assert.deepEqual(await readFile(path.join(legacy.source,'public','styles.css')),newer);
});

test('staged patches without a complete manifest require fresh review without production writes',async t=>{
  const f=await fixture(t,{missingManifest:true}),rejected=await f.approve();assert.equal(rejected.status,409,rejected.text);assert.match(rejected.text,/manifest|snapshot|new self-improvement|new improvement/i);
  assert.deepEqual(await readFile(path.join(f.source,'public','index.html')),f.originals['public/index.html']);
});

test('install requests launch one isolated canonical handoff with clean runtime environment, including concurrent retries',async t=>{
  const f=await fixture(t,{packaged:true,installFixture:true});
  const responses=await Promise.all([f.install(),f.install(),f.install()]);
  for(const response of responses){assert.equal(response.status,200,response.text);assert.equal(response.data.update.state,'waiting_for_idle');assert.equal(response.data.update.canInstall,false);assert.equal(response.data.update.runningBuildId,'0123456789abcdef0123');}
  assert.equal((await f.install()).status,200,'A later retry should reuse the accepted handoff.');
  const receiptFile=path.join(f.editable,'install-receipts.jsonl');let receipts=[];
  for(let attempt=0;attempt<60;attempt++){const text=await readFile(receiptFile,'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});receipts=text.trim()?text.trim().split('\n').map(line=>JSON.parse(line)):[];if(receipts.length)break;await wait(50);}
  await wait(150);receipts=(await readFile(receiptFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));assert.equal(receipts.length,1,'Concurrent and sequential retries must launch exactly one child.');
  const receipt=receipts[0];assert.equal(path.resolve(receipt.cwd),path.resolve(f.editable));assert.equal(receipt.env.VANTA_HOME,f.editable);assert.equal(receipt.env.OPEN_BROWSER,'0');assert.deepEqual(Object.keys(receipt.env).sort(),['OPEN_BROWSER','VANTA_HOME']);
  assert.equal(receipt.request.executable,path.join(f.editable,'Vanta Unified.exe'));assert.deepEqual(receipt.request.args,[]);assert.equal(receipt.request.windowsHide,true);assert.equal(receipt.request.detached,true);
  assert.equal((await f.task()).update.state,'waiting_for_idle');
});

test('root copy conflicts and modified validated candidates are rejected before any source write',async t=>{
  const f=await fixture(t);const changed='/* keep the user root edit */\n';await writeFile(path.join(f.editable,'public','styles.css'),changed);
  assert.match((await f.task()).approvalConflict,/Editable root copy/);
  const result=await f.approve();assert.equal(result.status,409,result.text);assert.match(result.text,/Editable root copy/);assert.deepEqual(await readFile(path.join(f.source,'public','index.html')),f.originals['public/index.html']);
  await writeFile(path.join(f.editable,'public','styles.css'),f.originals['public/styles.css']);
  await writeFile(path.join(f.editable,'projects',f.tasks[0].project,'public','index.html'),'changed after validation');
  const candidate=await f.approve();assert.equal(candidate.status,409,candidate.text);assert.match(candidate.text,/Candidate changed after validation/);
  assert.deepEqual(await readFile(path.join(f.source,'public','index.html')),f.originals['public/index.html']);
});

test('failed packaged builds keep source backups, serialize approvals, and block authenticated shutdown while rebuilding',async t=>{
  const f=await fixture(t,{packaged:true,builderFailure:true});
  const record=JSON.parse(await readFile(path.join(f.editable,'.vanta-runtime','instance.json'),'utf8'));assert.ok(record.controlToken);
  const exposed=(await f.api('/api/instance')).data;assert.equal(exposed.controlToken,undefined);
  assert.equal((await f.api('/api/instance/shutdown','POST',{}, {Authorization:'Bearer wrong'})).status,403);
  const first=await f.approve();assert.equal(first.status,200,first.text);assert.equal(first.data.update.state,'rebuilding');
  const other=await f.api(`/api/teams/${f.tasks[1].id}/approve`,'POST',{});assert.equal(other.status,409,other.text);
  assert.equal((await f.api('/api/instance/shutdown','POST',{}, {Authorization:'Bearer '+record.controlToken})).status,409);
  const failed=await f.until(['failed']);assert.match(failed.update.error,/Fixture compiler failed/);assert.equal(failed.status,'applied');
  assert.deepEqual(await readFile(path.join(f.editable,'data','upgrade-backups',f.tasks[0].id,'public','index.html')),f.originals['public/index.html']);
  assert.equal(await lstat(path.join(f.editable,'.vanta-runtime','updates','pending.json')).catch(()=>null),null);
});

test('read-only candidate tests and production runtime dependencies are covered by snapshot conflicts',async t=>{
  const f=await fixture(t),testFile=path.join(f.editable,'projects',f.tasks[0].project,'tests','agent-teams.test.mjs');
  await writeFile(testFile,Buffer.concat([f.originals['tests/agent-teams.test.mjs'],Buffer.from('\n// Unreviewed test change\n')]));
  const candidate=await f.approve();assert.equal(candidate.status,409,candidate.text);assert.match(candidate.text,/snapshot|read-only|changed/i);
  await writeFile(testFile,f.originals['tests/agent-teams.test.mjs']);
  const dependency=path.join(f.source,'tools','cloudflare-agent.mjs'),newer=Buffer.concat([f.originals['tools/cloudflare-agent.mjs'],Buffer.from('\n// Preserve newer dependency work\n')]);await writeFile(dependency,newer);
  const source=await f.approve();assert.equal(source.status,409,source.text);assert.match(source.text,/snapshot|newer|changed/i);assert.deepEqual(await readFile(dependency),newer);
  assert.deepEqual(await readFile(path.join(f.source,'public','index.html')),f.originals['public/index.html']);
});

test('failed real core assertions retain stdout evidence and prevent every production source write',async t=>{
  const f=await fixture(t,{failedCore:true}),result=await f.approve();assert.equal(result.status,409,result.text);
  const task=await f.task();assert.equal(task.validation.passed,false);assert.match(JSON.stringify(task.validation)+result.text,/7319/,'The failing assertion from actual test stdout must be retained.');
  for(const file of ['server.mjs','public/index.html'])assert.deepEqual(await readFile(path.join(f.source,...file.split('/'))),f.originals[file]);
  assert.equal(await lstat(path.join(f.editable,'data','upgrade-backups',f.tasks[0].id)).catch(()=>null),null);
});

test('diagnostics-only executable is rejected before it can become a pending update',async t=>{
  if(process.platform!=='win32')return t.skip('This integration builds the Windows SEA distribution.');
  const f=await fixture(t,{packaged:true});await writeFile(path.join(f.trusted,'tools','unified-bootstrap.mjs'),diagnosticBootstrap);
  const response=await f.approve();assert.equal(response.status,200,response.text);const failed=await f.until(['failed','ready_for_restart']);
  assert.equal(failed.update.state,'failed',JSON.stringify(failed.update));assert.match(failed.update.error,/runtime verification|exited before becoming ready|candidate/i);
  assert.equal(await lstat(path.join(f.editable,'.vanta-runtime','updates','pending.json')).catch(()=>null),null);
});

test('a real SEA rebuild verifies exact sources, retries approved work, reconciles activation, and rebuilds rollback',async t=>{
  if(process.platform!=='win32')return t.skip('This packaged executable integration targets the Windows SEA distribution.');
  const f=await fixture(t,{packaged:true,builderFailure:true});f.phase('deliberate builder failure');await f.approve();await f.until(['failed']);
  await writeFile(f.builderPath,f.realBuilder);
  await writeFile(path.join(f.trusted,'tools','unified-bootstrap.mjs'),diagnosticBootstrap.replace('...manifest,checks','...manifest,sources:[],checks'));
  f.phase('mismatched executable diagnostics');await f.approve();const mismatch=await f.until(['failed']);assert.match(mismatch.update.error,/diagnostics do not match/);assert.equal(await lstat(path.join(f.editable,'.vanta-runtime','updates','pending.json')).catch(()=>null),null);
  await writeFile(path.join(f.trusted,'tools','unified-bootstrap.mjs'),f.realBootstrap);
  f.phase('verified executable rebuild');const retry=await f.approve();assert.equal(retry.status,200,retry.text);
  let ready=await f.until(['ready_for_restart','failed']);assert.equal(ready.update.state,'ready_for_restart',JSON.stringify(ready.update));
  assert.equal(ready.update.verification?.passed,true,JSON.stringify(ready.update));assert.ok(ready.update.verification.checks.some(value=>/shutdown.*exited/i.test(value)));
  const pendingFile=path.join(f.editable,'.vanta-runtime','updates','pending.json'),pending=JSON.parse(await readFile(pendingFile,'utf8'));
  assert.equal(pending.approvedTaskId,f.tasks[0].id);assert.equal(pending.toBuildId,ready.update.toBuildId);
  const artifact=path.join(f.editable,'.vanta-runtime',...pending.exeRelative.split('/'));assert.equal(await fileHash(artifact),pending.sha256);assert.equal((await lstat(artifact)).size,pending.size);
  const missingCanonical=await f.install();assert.equal(missingCanonical.status,409,missingCanonical.text);assert.match(missingCanonical.text,/canonical|executable|ENOENT/i);
  assert.equal((await f.rollback()).status,409,'Rollback cannot race an already pending executable install.');
  const before=ready.updatedAt;await wait(5);await writeFile(path.join(f.editable,'.vanta-runtime','updates','status.json'),JSON.stringify({schema:1,updateId:pending.updateId,approvedTaskId:f.tasks[0].id,state:'waiting_for_idle',fromBuildId:pending.fromBuildId,toBuildId:pending.toBuildId,updatedAt:new Date().toISOString(),message:'Waiting for active work.'}));
  ready=await f.task();assert.equal(ready.update.updaterState,'waiting_for_idle');assert.notEqual(ready.updatedAt,before);assert.equal(ready.update.state,'waiting_for_idle');
  await writeFile(pendingFile,JSON.stringify({...pending,status:'active'}));await writeFile(path.join(f.editable,'.vanta-runtime','updates','status.json'),JSON.stringify({schema:1,updateId:pending.updateId,approvedTaskId:f.tasks[0].id,state:'active',fromBuildId:pending.fromBuildId,toBuildId:pending.toBuildId,updatedAt:new Date().toISOString(),message:'Approved executable is active.'}));
  assert.equal((await f.task()).update.state,'waiting_for_idle','An old running process cannot claim the new build is active.');
  f.phase('restarting verified build');await f.restart(pending.toBuildId);assert.equal((await f.task()).update.state,'active');
  f.phase('verified rollback rebuild');const rollback=await f.rollback();assert.equal(rollback.status,200,rollback.text);const reversed=await f.until(['ready_for_restart','failed']);assert.equal(reversed.update.state,'ready_for_restart',JSON.stringify(reversed.update));assert.equal(reversed.update.direction,'rollback');assert.equal(reversed.status,'rolled_back');assert.equal(reversed.update.verification?.passed,true);
  for(const folder of [f.source,f.editable])assert.deepEqual(await readFile(path.join(folder,'public','index.html')),f.originals['public/index.html']);
  const reversePending=JSON.parse(await readFile(pendingFile,'utf8'));assert.notEqual(reversePending.updateId,pending.updateId);assert.equal(reversePending.fromBuildId,pending.toBuildId);
});

test('rollback after a failed candidate activates matching restored source without a redundant executable install',async t=>{
  if(process.platform!=='win32')return t.skip('This packaged executable integration targets the Windows SEA distribution.');
  const f=await fixture(t,{packaged:true});
  const originalBuildId=hash(JSON.stringify(await f.buildSources())+f.packHash).slice(0,20);
  await f.restart(originalBuildId);
  await f.approve();const prepared=await f.until(['ready_for_restart','failed']);assert.equal(prepared.update.state,'ready_for_restart',JSON.stringify(prepared.update));
  const pendingFile=path.join(f.editable,'.vanta-runtime','updates','pending.json'),pending=JSON.parse(await readFile(pendingFile,'utf8'));
  assert.notEqual(pending.toBuildId,originalBuildId);
  // The updater restored the original executable after the candidate failed.
  // Saved approved source deliberately remains available for repair/rollback.
  await writeFile(pendingFile,JSON.stringify({...pending,status:'rolled_back'}));
  await writeFile(path.join(f.editable,'.vanta-runtime','updates','status.json'),JSON.stringify({schema:1,updateId:pending.updateId,approvedTaskId:f.tasks[0].id,state:'rolled_back',fromBuildId:originalBuildId,toBuildId:pending.toBuildId,updatedAt:new Date().toISOString(),message:'Candidate startup failed; original executable restored.'}));
  assert.equal((await f.task()).update.state,'failed');
  const response=await f.rollback();assert.equal(response.status,200,response.text);
  const restored=await f.until(['active','failed','ready_for_restart']);
  assert.equal(restored.status,'rolled_back');assert.equal(restored.update.state,'active',JSON.stringify(restored.update));assert.equal(restored.update.toBuildId,originalBuildId);assert.equal(restored.update.verification?.passed,true);
  assert.match(restored.update.message,/match the running executable.*No executable replacement or restart/i);
  assert.equal(JSON.parse(await readFile(pendingFile,'utf8')).updateId,pending.updateId,'A matching build must not publish another pending install.');
  for(const folder of [f.source,f.editable])assert.deepEqual(await readFile(path.join(folder,'public','index.html')),f.originals['public/index.html']);
});
