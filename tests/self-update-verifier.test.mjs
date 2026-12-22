import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifySelfUpdate,SELF_UPDATE_PUBLIC_FILES} from '../tools/verify-self-update.mjs';

const buildId='1234567890abcdef1234',runtimeHash='a'.repeat(64),hash=value=>createHash('sha256').update(value).digest('hex');
const assets=Object.fromEntries(SELF_UPDATE_PUBLIC_FILES.map(file=>[file,file==='public/index.html'?'<html><head><title>Verified candidate</title></head><body>Local fixture</body></html>':'/* '+file+' fixture */\n']));
const expectedSources=Object.entries(assets).map(([file,bytes])=>({path:file,sha256:hash(bytes)}));
const runtimeTool='// Trusted runtime tool fixture\n';
const fixtureSource=`
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,writeFile,appendFile,realpath} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const home=process.env.VANTA_HOME,scenario=process.argv[2],assets=${JSON.stringify(assets)};
if(!process.argv.includes('--server')){
  await writeFile(path.join(home,'fixture-environment.json'),JSON.stringify(process.env));
  if(scenario==='crash')process.exit(9);
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),scenario,'--server'],{env:{...process.env,FIXTURE_LAUNCHER_PID:String(process.pid)},stdio:['ignore','inherit','inherit','ipc']});
  child.once('exit',code=>process.exit(code??1));
  process.on('SIGTERM',()=>{if(child.connected)child.send('stop');});
  process.on('SIGINT',()=>{if(child.connected)child.send('stop');});
}else{
  const canonical=await realpath(home),token=randomUUID()+randomUUID();
  const record={app:'Vanta',protocol:'vanta-local-instance-v1',workspaceHash:createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical).digest('hex'),instanceId:randomUUID(),pid:process.pid,launcherPid:Number(process.env.FIXTURE_LAUNCHER_PID),buildId:scenario==='wrong-build'?'b'.repeat(20):'${buildId}',status:scenario==='never-ready'?'starting':'ready',controlToken:token};
  if(scenario==='wrong-owner')record.launcherPid++;
  const server=createServer(async(req,res)=>{
    await appendFile(path.join(home,'fixture-requests.jsonl'),JSON.stringify({method:req.method,url:req.url})+'\\n');
    if(req.url==='/api/instance'){
      const {controlToken,...publicRecord}=record;res.setHeader('Content-Type','application/json');res.writeHead(scenario==='never-ready'?503:200);res.end(JSON.stringify(publicRecord));return;
    }
    if(req.url==='/api/instance/shutdown'){
      const authorized=req.headers.authorization==='Bearer '+token;
      await writeFile(path.join(home,'fixture-shutdown.json'),JSON.stringify({authorized,instanceId:record.instanceId}));
      res.setHeader('Content-Type','application/json');res.writeHead(authorized?200:403);res.end(JSON.stringify({ok:authorized,instanceId:record.instanceId}));
      if(authorized)setTimeout(()=>server.close(()=>process.exit(0)),20);return;
    }
    const file=req.url==='/'?'public/index.html':'public'+req.url;
    if(scenario==='bad-dashboard'&&req.url==='/'){res.writeHead(500);res.end('failed');return;}
    if(scenario==='missing-asset'&&req.url==='/app.js'){res.writeHead(404);res.end('missing');return;}
    if(scenario==='changed-asset'&&req.url==='/app.js'){res.writeHead(200);res.end('unapproved bytes');return;}
    res.writeHead(Object.hasOwn(assets,file)?200:404);res.end(assets[file]||'missing');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));record.port=server.address().port;
  await mkdir(path.join(home,'.vanta-runtime'));
  if(scenario.startsWith('tool-')&&scenario!=='tool-missing'){const folder=path.join(home,'.vanta-runtime','run-${buildId}','tools');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'fixture.mjs'),scenario==='tool-changed'?'unreviewed runtime bytes':${JSON.stringify(runtimeTool)});}
  await writeFile(path.join(home,'.vanta-runtime','instance.json'),JSON.stringify(record));
  process.on('message',()=>server.close(()=>process.exit(0)));
  process.on('disconnect',()=>process.exit(0));
}
`;

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-verifier-')),home=path.join(root,'isolated'),launcher=path.join(root,'fixture-launcher.mjs');
  await mkdir(home);await writeFile(launcher,fixtureSource);
  t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-verifier-/);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const run=(scenario='pass',overrides={})=>verifySelfUpdate({executable:process.execPath,args:[launcher,scenario],home,expectedBuildId:buildId,expectedSources,expectedRuntimeSha256:runtimeHash,timeoutMs:5000,...overrides});
  return {root,home,run};
}

test('real isolated candidate verifies public bytes and authenticated shutdown of launcher and server',async t=>{
  const f=await fixture(t),report=await f.run();
  assert.equal(report.passed,true);assert.equal(report.buildId,buildId);assert.equal(report.runtimeArchiveVerified,false);
  assert.equal(report.runtimeToolFilesVerified,0,'A public-only fixture must not claim runtime tool coverage.');
  assert.equal(report.checks.length,SELF_UPDATE_PUBLIC_FILES.length+2);assert.ok(report.startedAt<=report.endedAt);
  const owner=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','instance.json'),'utf8'));
  assert.notEqual(owner.pid,owner.launcherPid);for(const pid of [owner.pid,owner.launcherPid])assert.throws(()=>process.kill(pid,0));
  assert.equal(JSON.parse(await readFile(path.join(f.home,'fixture-shutdown.json'),'utf8')).authorized,true);
  const requests=(await readFile(path.join(f.home,'fixture-requests.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(requests.every(item=>item.url==='/api/instance'||item.url==='/api/instance/shutdown'||item.url==='/'||SELF_UPDATE_PUBLIC_FILES.includes('public'+item.url)));
  for(const file of ['verification-report.json','verification-stdout.log','verification-stderr.log'])assert.ok(!(await readFile(path.join(f.home,file),'utf8')).includes(owner.controlToken));
});

for(const [scenario,message] of [['wrong-build',/different build/],['bad-dashboard',/HTTP 500/],['missing-asset',/HTTP 404/],['changed-asset',/approved source/]]){
  test('rejects '+scenario+' and still shuts down only the owned candidate',async t=>{
    const f=await fixture(t);await assert.rejects(f.run(scenario),error=>{assert.equal(error.code,'SELF_UPDATE_VERIFICATION_FAILED');assert.equal(error.verification.passed,false);assert.match(error.message,message);return true;});
    assert.equal(JSON.parse(await readFile(path.join(f.home,'fixture-shutdown.json'),'utf8')).authorized,true);
    const owner=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','instance.json'),'utf8'));
    for(const pid of [owner.pid,owner.launcherPid])assert.throws(()=>process.kill(pid,0));
  });
}

test('never-ready candidate has a bounded deadline and known launcher cleanup',async t=>{
  const f=await fixture(t),start=Date.now();await assert.rejects(f.run('never-ready',{timeoutMs:700}),/verification deadline/);assert.ok(Date.now()-start<12000);
  const owner=JSON.parse(await readFile(path.join(f.home,'.vanta-runtime','instance.json'),'utf8'));
  for(const pid of [owner.pid,owner.launcherPid])assert.throws(()=>process.kill(pid,0));
});

test('early launcher crash remains a failed check with its actual exit code',async t=>{
  const f=await fixture(t);await assert.rejects(f.run('crash'),error=>{assert.match(error.message,/exited before becoming ready/);assert.equal(error.verification.exitCode,9);return true;});
});

test('wrong launcher identity is rejected before any endpoint is contacted',async t=>{
  const f=await fixture(t);await assert.rejects(f.run('wrong-owner'),/does not match its isolated launcher/);
  assert.equal(await readFile(path.join(f.home,'fixture-requests.jsonl'),'utf8').catch(error=>error.code==='ENOENT'?null:Promise.reject(error)),null);
});

test('candidate cannot inherit live provider configuration or caller VANTA paths',async t=>{
  const f=await fixture(t),keys={VANTA_SOURCE_ROOT:'C:/live/source',VANTA_RUNTIME_ROOT:'C:/live/runtime',VANTA_BUILD_ID:'live-build',VANTA_BROWSER_WORKER:'C:/live/browser.mjs',OLLAMA_BASE:'https://provider.invalid',OPENAI_API_KEY:'fixture-sensitive-fixture-key',ANTHROPIC_API_KEY:'fixture-another-sensitive-fixture-key',NODE_OPTIONS:'--trace-warnings'};
  const before=Object.fromEntries(Object.keys(keys).map(key=>[key,process.env[key]]));
  try{Object.assign(process.env,keys);await f.run();}finally{for(const [key,value] of Object.entries(before))if(value===undefined)delete process.env[key];else process.env[key]=value;}
  const env=JSON.parse(await readFile(path.join(f.home,'fixture-environment.json'),'utf8'));
  for(const key of ['VANTA_SOURCE_ROOT','VANTA_RUNTIME_ROOT','VANTA_BUILD_ID','VANTA_BROWSER_WORKER','ANTHROPIC_API_KEY','NODE_OPTIONS'])assert.equal(env[key],undefined);
  assert.equal(env.OPENAI_API_KEY,'');assert.equal(env.OLLAMA_BASE,'http://127.0.0.1:1');assert.equal(env.PORT,'0');assert.equal(env.OPEN_BROWSER,'0');
  for(const key of ['VANTA_HOME','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])assert.ok(path.resolve(env[key])===path.resolve(f.home)||path.resolve(env[key]).startsWith(path.resolve(f.home)+path.sep));
});

test('nonempty workspace is refused without changing existing data or spawning a process',async t=>{
  const f=await fixture(t),file=path.join(f.home,'existing-data.json');await writeFile(file,'preserved');await assert.rejects(f.run(),/existing empty regular directory/);assert.equal(await readFile(file,'utf8'),'preserved');
  assert.equal(await readFile(path.join(f.home,'fixture-environment.json')).catch(error=>error.code==='ENOENT'?null:Promise.reject(error)),null);
});

test('every expected runtime tool must be a present regular file with approved bytes',async t=>{
  const manifest=[...expectedSources,{path:'tools/fixture.mjs',sha256:hash(runtimeTool)}];
  const good=await fixture(t),report=await good.run('tool-pass',{expectedSources:manifest});assert.equal(report.runtimeToolFilesVerified,1);assert.ok(report.checks.some(value=>/runtime tools: 1 regular files/.test(value)));
  for(const [scenario,message] of [['tool-missing',/runtime tool is missing/],['tool-changed',/runtime tool does not match/]]){
    const f=await fixture(t);await assert.rejects(f.run(scenario,{expectedSources:manifest}),message);assert.equal(JSON.parse(await readFile(path.join(f.home,'fixture-shutdown.json'),'utf8')).authorized,true);
  }
});
