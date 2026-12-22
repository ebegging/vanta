import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,writeFile,readFile,readdir,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
async function bundledRuntime(){
  const runtimeDirs=await readdir(path.join(sourceRoot,'.vanta-runtime')).catch(()=>[]);
  for(const folder of [path.dirname(process.execPath),...runtimeDirs.map(name=>path.join(sourceRoot,'.vanta-runtime',name))]){
    const node=path.join(folder,process.platform==='win32'?'node.exe':'node'),npm=path.join(folder,'node_modules','npm','bin','npm-cli.js');
    if((await lstat(node).catch(()=>null))?.isFile()&&(await lstat(npm).catch(()=>null))?.isFile())return {folder,node,npm,gyp:path.join(folder,'node_modules','npm','node_modules','node-gyp')};
  }
  return null;
}
const runtime=await bundledRuntime();
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function fixture(t,jobsKey){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-npm-runner-'));
  for(const file of ['server.mjs','public/index.html','public/app.js','public/styles.css','public/teams.js','public/favicon.svg','tools/browser-worker.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs']){const dest=path.join(dir,file);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,file),dest);}
  let planned=[];const requests=[];
  const mock=http.createServer(async(req,res)=>{
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b'}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);
    const calls=body.messages.some(item=>item.role==='tool')?[]:planned;
    res.setHeader('Content-Type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:calls.length?'':'The commands returned their actual results.',...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));const port=await freePort(),base=`http://127.0.0.1:${port}`;
  const changedNames=new Set(['path','npm_config_jobs','npm_package_config_node_gyp_jobs','uv_threadpool_size','vanta_cpu_workers','cmake_build_parallel_level','node_test_context']);
  const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>!changedNames.has(key.toLowerCase())));
  const inheritedPath=Object.entries(process.env).find(([key])=>key.toLowerCase()==='path')?.[1]||'';
  const env={...inherited,[process.platform==='win32'?'Path':'PATH']:runtime.folder+path.delimiter+inheritedPath,[jobsKey]:'99',NPM_PACKAGE_CONFIG_NODE_GYP_JOBS:'99',uv_threadpool_size:'7',vanta_cpu_workers:'99',cmake_build_parallel_level:'99',VANTA_BUILD_WORKERS:'3',VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_NODE_BINARY:runtime.node,VANTA_NPM_CLI:runtime.npm,OPEN_BROWSER:'0',OPENAI_API_KEY:'',PORT:String(port),OLLAMA_BASE:`http://127.0.0.1:${mock.address().port}`};
  let logs='';const app=spawn(runtime.node,[path.join(dir,'server.mjs')],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{if(app.exitCode===null){app.kill('SIGTERM');await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(2500)]);}mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});});
  async function api(route,method='GET',body){
    // Runner fixtures inspect direct command semantics independently of automatic delegation.
    if(method==='POST'&&/\/api\/sessions\/[^/]+\/(?:messages|regenerate)$/.test(route)&&body?.agent===true)body={...body,systemInstructions:[body.systemInstructions,'Use a single agent for this request.'].filter(Boolean).join('\n')};
    // Real npm startup/install can exceed the fixture's former 20-second HTTP
    // budget while another local model is using the workstation. This affects
    // transport only; production command timeouts and exit-code checks remain.
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(60000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=null;}return {status:response.status,text,data};}
  let ready=false;for(let i=0;i<100;i++){try{if((await api('/api/teams')).status===200){ready=true;break;}}catch{}if(app.exitCode!==null)throw Error('Temporary server exited: '+logs);await wait(50);}assert.ok(ready,logs);
  async function project(name,scripts,files,type='website'){
    const folder=path.join(dir,'projects',name);await mkdir(folder,{recursive:true});
    await writeFile(path.join(folder,'package.json'),JSON.stringify({name,private:true,type:'module',scripts}));
    await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:type}));
    for(const [file,source] of Object.entries(files))await writeFile(path.join(folder,file),source);
    return folder;
  }
  async function chat(calls,permissions={}){
    planned=calls;requests.length=0;const created=await api('/api/sessions','POST',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);
    const id=created.data.session.id,response=await api(`/api/sessions/${id}/messages`,'POST',{model:'qwen3:14b',content:'Inspect the runner fixture results.',agent:true,run:true,web:false,computer:false,cloudMode:'local',...permissions});assert.equal(response.status,200,response.text);
    const saved=(await api(`/api/sessions/${id}`)).data.session.messages.at(-1);
    const results=requests.at(-1).messages.filter(item=>item.role==='tool').map(item=>({name:item.tool_name,value:JSON.parse(item.content)}));
    return {results,saved,requests:[...requests]};
  }
  return {dir,api,project,chat};
}
function probeSource(){
  return `import {createRequire} from 'node:module';
const gyp=createRequire(import.meta.url)(${JSON.stringify(runtime.gyp)})();gyp.parseArgv(['node','node-gyp','build']);
console.log('VANTA_RUNNER_ENV='+JSON.stringify({legacyJobs:Object.keys(process.env).filter(key=>key.toLowerCase()==='npm_config_jobs'),jobs:process.env.npm_package_config_node_gyp_jobs,gypJobs:gyp.opts.jobs,uv:process.env.UV_THREADPOOL_SIZE,workers:process.env.VANTA_CPU_WORKERS,cmake:process.env.CMAKE_BUILD_PARALLEL_LEVEL,ci:process.env.CI}));
console.error('RUNNER_STDERR_MARKER');
`;
}
function assertEnvironment(output){
  assert.doesNotMatch(output,/Unknown env config ["']?jobs/i);
  assert.match(output,/RUNNER_STDERR_MARKER/,'Unrelated stderr must remain visible.');
  const payload=output.match(/VANTA_RUNNER_ENV=(\{[^\r\n]+\})/);assert.ok(payload,output);
  const env=JSON.parse(payload[1]);assert.deepEqual(env.legacyJobs,[]);
  for(const key of ['jobs','gypJobs','uv','workers','cmake'])assert.equal(String(env[key]),'3',`${key}: ${output}`);
  return env;
}

test('site_task uses supported parallel settings with real bundled npm and removes inherited jobs casing variants',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  for(const jobsKey of ['npm_config_jobs','NpM_CoNfIg_JoBs']){
    const f=await fixture(t,jobsKey);await f.project('runner-success',{check:'node probe.mjs'},{'probe.mjs':probeSource()});
    const result=await f.chat([tool('site_task',{project:'runner-success',script:'check'})]);
    const command=result.results[0].value;assert.equal(command.success,true,JSON.stringify(command));assert.equal(command.exitCode,0);
    assert.equal(assertEnvironment(command.output).ci,'1');
    const action=result.saved.actions.find(item=>item.tool==='site_task');assert.equal(action.success,true);assert.equal(action.exitCode,0);
    assert.match(result.requests[0].messages.find(item=>item.role==='system').content,/Do not weaken, delete, or skip assertions/);
  }
});

test('real failed npm tests remain failures and retain their assertion diagnostics',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const source="import {test} from 'node:test';import assert from 'node:assert/strict';test('intentional monetary mismatch',()=>{assert.strictEqual(60.00000000000001,60);});\n";
  const folder=await f.project('runner-failure',{test:'node --test failing.test.mjs'},{'failing.test.mjs':source});
  const result=await f.chat([tool('site_task',{project:'runner-failure',script:'test'})]);
  const command=result.results[0].value;assert.ok(command.error,JSON.stringify(command));assert.match(command.error,/Project command failed/);assert.match(command.error,/60\.00000000000001/);assert.match(command.error,/AssertionError|ERR_ASSERTION|strictEqual/);
  assert.doesNotMatch(command.error,/Unknown env config ["']?jobs/i);
  const action=result.saved.actions.find(item=>item.tool==='site_task');assert.equal(action.success,false);assert.equal(action.exitCode,1);
  assert.equal(await readFile(path.join(folder,'failing.test.mjs'),'utf8'),source,'A failure must not rewrite its test to force a pass.');
});

test('site_task install installs dependencies without a package install script and retains canonical evidence',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const folder=await f.project('runner-install',{},{});
  const result=await f.chat([tool('site_task',{project:'runner-install',script:'install'})]);
  const command=result.results[0].value;
  assert.equal(command.success,true,JSON.stringify(command));
  assert.equal(command.exitCode,0);
  assert.equal(command.action,'npm install');
  assert.equal(command.script,'install');
  const lock=JSON.parse(await readFile(path.join(folder,'package-lock.json'),'utf8'));
  assert.equal(lock.packages[''].name,'runner-install','Real npm install must create its dependency lockfile.');
  const action=result.saved.actions.find(item=>item.tool==='site_task');
  assert.equal(action.success,true);assert.equal(action.script,'install');
  assert.doesNotMatch(command.output,/Script install is not defined/);
});

test('site_task install cannot execute when Run permission is off',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const folder=await f.project('runner-install-off',{},{});
  const result=await f.chat([tool('site_task',{project:'runner-install-off',script:'install'})],{run:false});
  assert.match(result.results[0].value.error,/not enabled|Run permission/i);
  assert.equal(await lstat(path.join(folder,'package-lock.json')).catch(()=>null),null);
  const action=result.saved.actions.find(item=>item.tool==='site_task');
  assert.equal(action.success,false);
  assert.equal(action.exitCode,null,'No command was started.');
});

test('site_task start manages a persistent non-HTTP Node service without waiting for its exit',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  await f.project('managed-service',{start:'node daemon.mjs'},{'daemon.mjs':"console.log('MANAGED_SERVICE_STARTED');setInterval(()=>{},1000);setTimeout(()=>process.exit(0),12000).unref();\n"});
  const result=await f.chat([
    tool('site_task',{project:'managed-service',script:'start'}),
    tool('site_dev_status',{project:'managed-service'}),
    tool('site_task',{project:'managed-service',script:'start'}),
    tool('site_dev_stop',{project:'managed-service'})
  ]);
  const first=result.results[0].value,again=result.results[2].value;
  assert.equal(first.running,true,JSON.stringify(result.results));
  assert.equal(first.launchManaged,true);assert.equal(first.launched,true);
  assert.equal(first.functionalityVerified,false);assert.equal(first.previewReady,false);assert.equal(first.url,null);
  assert.equal(first.exitCode,null);assert.equal(first.script,'start');
  assert.match(first.output,/MANAGED_SERVICE_STARTED/);
  assert.equal(result.results[1].value.pid,first.pid);
  assert.equal(again.pid,first.pid,'A repeated start reuses the managed process.');
  assert.equal((again.logs.match(/MANAGED_SERVICE_STARTED/g)||[]).length,1);
  assert.equal(result.results[3].value.running,false);
  assert.ok(result.saved.actions.filter(action=>action.tool==='site_task').every(action=>action.success));
});

test('managed start retains an immediate failure and its exit code for later status inspection',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  await f.project('managed-failure',{start:'node crash.mjs'},{'crash.mjs':"console.error('SPECIFIC_STARTUP_FAILURE');process.exit(7);\n"},'desktop');
  const result=await f.chat([
    tool('site_task',{project:'managed-failure',script:'start'}),
    tool('site_dev_status',{project:'managed-failure'})
  ]);
  assert.match(result.results[0].value.error,/Project startup failed/);
  assert.match(result.results[0].value.error,/SPECIFIC_STARTUP_FAILURE/);
  const status=result.results[1].value;
  assert.equal(status.running,false);assert.equal(status.status,'failed');assert.equal(status.exitCode,7);
  assert.match(status.logs,/SPECIFIC_STARTUP_FAILURE/);
  const action=result.saved.actions.find(item=>item.tool==='site_task');
  assert.equal(action.success,false);assert.equal(action.exitCode,7);
});

test('finite start commands complete normally and an explicit native dev script is preserved',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  await f.project('managed-finite',{start:'node start.mjs',dev:'node dev.mjs'},{'start.mjs':"console.log('FINITE_START_COMPLETE');\n",'dev.mjs':"console.log('EXPLICIT_DEV_COMPLETE');\n"},'desktop');
  async function complete(script){
    const started=await f.chat([tool('site_task',{project:'managed-finite',script})]);
    let value=started.results[0].value;
    assert.equal(value.success,true,JSON.stringify(value));assert.equal(value.script,script);
    // The managed launcher is allowed to return a running process. Observe its
    // actual terminal status before asserting a short command has completed,
    // and before starting a different script in the same project.
    const deadline=Date.now()+20000;
    while(value.running&&Date.now()<deadline){
      await wait(50);
      const status=await f.chat([tool('site_dev_status',{project:'managed-finite'})]);
      value={...value,...status.results[0].value};
    }
    assert.equal(value.success,true,JSON.stringify(value));assert.equal(value.running,false);assert.equal(value.completed,true);assert.equal(value.exitCode,0);assert.equal(value.functionalityVerified,false);
    return value;
  }
  const start=await complete('start');assert.match(start.logs||start.output,/FINITE_START_COMPLETE/);
  const dev=await complete('dev');assert.equal(dev.script,'dev');assert.match(dev.logs||dev.output,/EXPLICIT_DEV_COMPLETE/);
});

test('site_task start retains the Run permission gate before launching a process',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const folder=await f.project('managed-off',{start:'node start.mjs'},{'start.mjs':"import {writeFileSync} from 'node:fs';writeFileSync('must-not-run.txt','bad');\n"});
  const result=await f.chat([tool('site_task',{project:'managed-off',script:'start'})],{run:false});
  assert.match(result.results[0].value.error,/not enabled|Run permission/i);
  assert.equal(await lstat(path.join(folder,'must-not-run.txt')).catch(()=>null),null);
});

test('site_task start returns an HTTP URL only after the managed server responds',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  await f.project('managed-web',{start:'node server.mjs'},{'server.mjs':"import http from 'node:http';http.createServer((req,res)=>res.end('fixture ready')).listen(Number(process.env.PORT),'127.0.0.1');setTimeout(()=>process.exit(0),10000).unref();\n"});
  const result=await f.chat([tool('site_task',{project:'managed-web',script:'start'}),tool('site_dev_stop',{project:'managed-web'})]);
  const started=result.results[0].value;
  assert.equal(started.running,true,JSON.stringify(result.results));assert.equal(started.previewReady,true);
  assert.match(started.url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(started.functionalityVerified,false,'An HTTP answer does not verify application features.');
});

test('launch preflight blocks a missing declared winston dependency and accepts its import-only package after setup',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const folder=await f.project('preflight-dependency',{start:'node service.mjs'},{'service.mjs':"import winston from 'winston';import {writeFileSync} from 'node:fs';writeFileSync('started.txt',winston.message);\n"},'desktop');
  const manifestFile=path.join(folder,'package.json'),manifest=JSON.parse(await readFile(manifestFile,'utf8'));
  manifest.dependencies={winston:'1.0.0'};await writeFile(manifestFile,JSON.stringify(manifest));
  const blocked=await f.chat([tool('site_task',{project:'preflight-dependency',script:'start'})]);
  const setup=blocked.results[0].value;
  assert.equal(setup.status,'needs_setup',JSON.stringify(setup));assert.equal(setup.recoverable,true);assert.equal(setup.launched,false);assert.equal(setup.running,false);
  assert.deepEqual(setup.missingDependencies,['winston']);assert.equal(typeof setup.diagnostics,'string');assert.match(setup.diagnostics,/winston/);
  assert.equal(await lstat(path.join(folder,'started.txt')).catch(()=>null),null,'The application must not execute during preflight.');
  assert.equal(await lstat(path.join(folder,'package-lock.json')).catch(()=>null),null,'Preflight must not install dependencies automatically.');
  const dependency=path.join(folder,'node_modules','winston');await mkdir(dependency,{recursive:true});
  await writeFile(path.join(dependency,'package.json'),JSON.stringify({name:'winston',version:'1.0.0',type:'module',exports:{import:'./index.mjs'}}));
  await writeFile(path.join(dependency,'index.mjs'),"export default {message:'dependency-ready'};\n");
  const corrected=await f.chat([tool('site_task',{project:'preflight-dependency',script:'start'})]);
  assert.equal(corrected.results[0].value.completed,true,JSON.stringify(corrected.results));
  assert.equal(await readFile(path.join(folder,'started.txt'),'utf8'),'dependency-ready');
});

test('launch preflight catches duplicate declarations in imported runtime source before starting',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const folder=await f.project('preflight-syntax',{start:'node service.mjs'},{'service.mjs':"import './config.mjs';import {writeFileSync} from 'node:fs';writeFileSync('started.txt','ready');\n",'config.mjs':"const path=1;const path=2;\n"},'desktop');
  const blocked=await f.chat([tool('site_task',{project:'preflight-syntax',script:'start'})]);
  const setup=blocked.results[0].value;
  assert.equal(setup.status,'needs_setup',JSON.stringify(setup));assert.equal(setup.launched,false);assert.equal(setup.success,false);
  assert.ok(setup.syntaxFailures.some(item=>item.file==='config.mjs'));
  assert.match(setup.diagnostics,/already been declared/);
  assert.equal(await lstat(path.join(folder,'started.txt')).catch(()=>null),null);
  await writeFile(path.join(folder,'config.mjs'),'const path=1;\n');
  const corrected=await f.chat([tool('site_task',{project:'preflight-syntax',script:'start'})]);
  assert.equal(corrected.results[0].value.completed,true,JSON.stringify(corrected.results));
  assert.equal(await readFile(path.join(folder,'started.txt'),'utf8'),'ready');
});

test('long startup and bounded-command stacks retain the missing module headline',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const output="Error: Cannot find module 'specific-missing-package'\n"+'    at exampleStackFrame (C:/fixture/module.js:12:3)\n'.repeat(140);
  await f.project('startup-headline',{start:'node error.mjs',check:'node error.mjs'},{'error.mjs':`console.error(${JSON.stringify(output)});process.exit(1);\n`},'desktop');
  const result=await f.chat([tool('site_task',{project:'startup-headline',script:'start'}),tool('site_task',{project:'startup-headline',script:'check'})]);
  for(const {value} of result.results)assert.match(value.error,/Cannot find module 'specific-missing-package'/,JSON.stringify(value));
});

test('website and native npm dev processes receive the same corrected environment',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'nPm_CoNfIg_JoBs');
  // Bound fixture process lifetime even if an asynchronous Windows taskkill
  // races with npm's intermediate command shell during teardown.
  const web=probeSource()+"import http from 'node:http';http.createServer((req,res)=>res.end('ready')).listen(Number(process.env.PORT),'127.0.0.1');setTimeout(()=>process.exit(0),5000).unref();\n";
  const native=probeSource()+"setInterval(()=>{},1000);setTimeout(()=>process.exit(0),5000).unref();\n";
  for(const [name,type,script,source] of [['runner-web','website','dev',web],['runner-native','desktop','start',native]]){
    await f.project(name,{[script]:'node dev.mjs'},{'dev.mjs':source},type);
    const result=await f.chat([tool('site_dev_start',{project:name,script}),tool('site_dev_status',{project:name}),tool('site_dev_stop',{project:name})]);
    const started=result.results.find(item=>item.name==='site_dev_start').value;assert.equal(started.running,true,JSON.stringify(result.results));assertEnvironment(started.logs);
    if(type==='website')assert.equal(started.previewReady,true);else assert.equal(started.native,true);
    assert.equal(result.results.find(item=>item.name==='site_dev_stop').value.running,false);
  }
});

test('execution-only launch records running evidence without inventing file edits or functional verification',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  await f.project('launch-only',{start:'node service.mjs'},{'service.mjs':"console.log('LAUNCH_ONLY_READY');setInterval(()=>{},1000);setTimeout(()=>process.exit(0),20000).unref();\n"},'desktop');
  try{
    const result=await f.chat([tool('site_task',{project:'launch-only',script:'start'})],{content:'Run the existing local app.'});
    assert.equal(result.saved.workflow.executionOnly,true);
    assert.equal(result.saved.workflow.status,'launched');
    assert.equal(result.saved.workflow.files.length,0);
    const action=result.saved.actions[0];
    assert.equal(action.launchManaged,true);assert.equal(action.launched,true);assert.equal(action.running,true);
    assert.equal(action.functionalityVerified,false);
    assert.match(result.saved.content,/functionality has not been verified/);
    assert.equal(result.requests.length,2,'A run-only request must not trigger corrective file-writing turns.');
  }finally{await f.chat([tool('site_dev_stop',{project:'launch-only'})]);}
});

test('build workflow requires a smoke check after process launch before listed checks can be verified',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  await f.project('launch-evidence',{start:'node service.mjs','verify:app':'node verify.mjs'},
    {'service.mjs':"import {writeFileSync} from 'node:fs';writeFileSync('ready.txt','ready');setInterval(()=>{},1000);setTimeout(()=>process.exit(0),25000).unref();\n",'verify.mjs':"import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';assert.equal(readFileSync('ready.txt','utf8'),'ready');console.log('App readiness fixture verified');\n"},'desktop');
  try{
    const pending=await f.chat([tool('site_write',{project:'launch-evidence',file:'README.md',content:'# Application fixture\n'}),tool('site_task',{project:'launch-evidence',script:'start'})],{content:'Update the local project file and start the app.'});
    assert.notEqual(pending.saved.workflow.status,'verified');
    assert.equal(pending.saved.workflow.pendingRuntimeChecks.length,1);
    assert.match(pending.saved.workflow.message,/functionality remains unverified/);
    const checked=await f.chat([tool('site_write',{project:'launch-evidence',file:'README.md',content:'# Verified application fixture\n'}),tool('site_task',{project:'launch-evidence',script:'start'}),tool('site_task',{project:'launch-evidence',script:'verify:app'})],{content:'Update the project file and verify the running app.'});
    assert.equal(checked.saved.workflow.pendingRuntimeChecks.length,0);
    assert.equal(checked.saved.workflow.status,'verified');
    assert.ok(checked.saved.workflow.commands.some(command=>command.script==='verify:app'&&command.success));
  }finally{await f.chat([tool('site_dev_stop',{project:'launch-evidence'})]);}
});

test('recoverable startup setup stays blocked with no child process or fake successful command',async t=>{
  if(!runtime)return t.skip('The packaged Node/npm runtime is unavailable.');
  const f=await fixture(t,'NPM_CONFIG_JOBS');
  const folder=await f.project('setup-workflow',{start:'node start.mjs'},{'start.mjs':"import {writeFileSync} from 'node:fs';writeFileSync('must-not-start.txt','bad');\n"});
  const manifest=JSON.parse(await readFile(path.join(folder,'package.json'),'utf8'));
  manifest.dependencies={winston:'^3.17.0'};await writeFile(path.join(folder,'package.json'),JSON.stringify(manifest));
  const result=await f.chat([tool('site_task',{project:'setup-workflow',script:'start'})],{content:'Run the existing local app.'});
  assert.equal(result.saved.workflow.status,'blocked');
  assert.equal(result.saved.workflow.pendingLaunches[0].script,'start');
  assert.equal(result.saved.workflow.commands.length,0);
  assert.equal(result.saved.actions[0].status,'needs_setup');
  assert.equal(result.saved.actions[0].launched,false);
  assert.match(result.saved.actions[0].diagnostics,/winston/);
  assert.equal(await lstat(path.join(folder,'must-not-start.txt')).catch(()=>null),null);
});
