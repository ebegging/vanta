import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,readdir,rm,symlink} from 'node:fs/promises';
import {createCodexContinuation,runCodexProcess} from '../tools/codex-continuation.mjs';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const auth={exitCode:0,stderr:'Logged in using ChatGPT\n',stdout:''};
const report=(status='continue',summary='Fixed a verified issue')=>({summary,status,evidence:['node --test tests/sample.test.mjs passed'],next_task:status==='continue'?'Fix the next verified issue':''});
function events(options,{thread=randomUUID(),final=report(),failure,invalid=false,usage={input_tokens:100,cached_input_tokens:20,output_tokens:30},commands=true}={}){
 const emit=value=>options.onLine(JSON.stringify(value),'stdout');
 emit({type:'thread.started',thread_id:thread});emit({type:'turn.started'});
 if(commands)emit({type:'item.completed',item:{id:'cmd-'+randomUUID(),type:'command_execution',command:'node --test tests/sample.test.mjs',status:'completed',exit_code:0,aggregated_output:'1 test passed'}});
 if(failure){emit({type:'turn.failed',error:{message:failure}});return;}
 emit({type:'item.completed',item:{id:'answer',type:'agent_message',text:invalid?'not JSON':JSON.stringify(final)}});emit({type:'turn.completed',usage});
}
async function fixture(t){
 const base=await mkdtemp(path.join(tmpdir(),'vanta-codex-continuation-')),home=path.join(base,'home'),source=path.join(base,'source');await mkdir(home);await mkdir(source);
 for(const name of ['tools','public','tests'])await mkdir(path.join(source,name));
 await writeFile(path.join(source,'server.mjs'),'export const version=1;\n');await writeFile(path.join(source,'tools/helper.mjs'),'export const helper=true;\n');await writeFile(path.join(source,'tests/sample.test.mjs'),"import {test} from 'node:test'; test('sample',()=>{});\n");await writeFile(path.join(source,'public/app.js'),'window.app=true;\n');await writeFile(path.join(source,'package.json'),'{"type":"module"}');
 const controllers=[];t.after(async()=>{for(const engine of controllers)await engine.shutdown();const resolved=path.resolve(base);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-codex-continuation-[a-z0-9]+$/i);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 async function engine(runner,extra={}){const wrapped=(binary,args,options)=>args[0]==='sandbox'?{exitCode:0,stdout:'VANTA_CODEX_SANDBOX_OK'}:runner(binary,args,options);const value=await createCodexContinuation({home,sourceRoot:source,nodeBinary:process.execPath,runtimeRoot:path.join(base,'runtime'),executable:path.join(base,process.platform==='win32'?'codex.exe':'codex'),runner:wrapped,...extra});controllers.push(value);return value;}
 return {base,home,source,engine};
}
async function finish(engine){const deadline=Date.now()+10000;while(engine.busy()&&Date.now()<deadline)await pause(10);assert.equal(engine.busy(),false,'controller must finish');return (await engine.status()).run;}

test('stages source without user data, records real changes, resumes only the owned thread and keeps production untouched',async t=>{
 const f=await fixture(t),thread=randomUUID(),calls=[];
 for(const name of ['data','projects','imports','preserved','node_modules','.git','.vanta-runtime']){await mkdir(path.join(f.source,name));await writeFile(path.join(f.source,name,'private.json'),'DO-NOT-COPY');}
 await writeFile(path.join(f.source,'.env'),'KEY=PRIVATE');await writeFile(path.join(f.source,'config.json'),'PRIVATE-CONFIG');await writeFile(path.join(f.source,'runtime.pack.gz'),'packed');await writeFile(path.join(f.source,'Vanta Unified.exe'),'exe');
 let pass=0;const engine=await f.engine(async(binary,args,options)=>{
  if(args[0]==='login')return auth;calls.push({binary,args,input:options.input,env:options.env});pass++;
  assert.equal(await readFile(path.join(options.cwd,'tests/sample.test.mjs'),'utf8'),await readFile(path.join(f.source,'tests/sample.test.mjs'),'utf8'));
  for(const name of ['data','projects','imports','preserved','node_modules','.git','.vanta-runtime','.env','config.json','runtime.pack.gz','Vanta Unified.exe'])await assert.rejects(readFile(path.join(options.cwd,name)),error=>error.code==='ENOENT');
  if(pass===1)await writeFile(path.join(options.cwd,'server.mjs'),'export const version=2;\n');else await writeFile(path.join(options.cwd,'tools/helper.mjs'),'export const helper="fixed";\n');events(options,{thread,final:report(pass===1?'continue':'complete')});return {exitCode:0};
 });
 await engine.start({objective:'Improve Vanta and fix verified issues'});const run=await finish(engine);assert.equal(run.status,'complete');assert.equal(run.turns,2);assert.equal(run.threadId,thread);assert.equal(run.installed,false);assert.equal(run.changedFileCount,2);assert.deepEqual(run.changes.map(change=>change.path),['server.mjs','tools/helper.mjs']);assert.equal(run.reports.length,2);assert.deepEqual(run.usage,{input_tokens:200,cached_input_tokens:40,output_tokens:60});
 assert.ok(!calls[0].args.includes('resume'));assert.ok(calls[1].args.includes('resume'));assert.equal(calls[1].args.at(-2),thread);assert.ok(!calls.flatMap(call=>call.args).includes('--last'));assert.ok(calls.every(call=>call.args.includes('forced_login_method="chatgpt"')&&call.args.includes('model_provider="openai"')&&call.args.includes('workspace-write')));assert.ok(calls.every(call=>!call.args.some(arg=>/bypass|trust|danger-full/.test(arg))));assert.match(calls[0].input,/Do not.*restart production/);
 assert.equal(await readFile(path.join(f.source,'server.mjs'),'utf8'),'export const version=1;\n');const folder=path.dirname(run.workspace),change=JSON.parse(await readFile(path.join(folder,'turn-1-changes.json'),'utf8'));assert.equal(change.changes[0].before,'export const version=1;\n');assert.equal(change.changes[0].after,'export const version=2;\n');const command=JSON.parse(await readFile(path.join(folder,'turn-1-commands.json'),'utf8'));assert.equal(command.commands[0].exitCode,0);assert.equal(command.independentlyReexecuted,false);assert.match(run.reports[0].verification,/reported/);
});

test('requires ChatGPT authentication and caches read-only readiness checks',async t=>{
 const f=await fixture(t);let logins=0,modelCalls=0;const engine=await f.engine(async(binary,args)=>{if(args[0]==='login'){logins++;return {exitCode:0,stderr:'Logged in using an API key'};}modelCalls++;return {exitCode:0};});
 for(let i=0;i<5;i++){const state=await engine.status();assert.equal(state.available,false);assert.equal(state.authMode,'api_key');}assert.equal(logins,1);
 await assert.rejects(engine.start({objective:'fix it'}),/API key/);assert.equal(modelCalls,0);assert.equal((await engine.status()).run,null);
});

test('strips API overrides, uses saved login and never copies credential files',async t=>{
 const f=await fixture(t),names=['OPENAI_API_KEY','CODEX_API_KEY','OPENAI_BASE_URL','VANTA_API_TOKEN','VANTA_PUBLIC_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_LAUNCHER_PID','CODEX_THREAD_ID','CODEX_PARENT_THREAD_ID','CODEX_INTERNAL_TEST','CODEX_APP_SERVER_TEST','CODEX_REMOTE_TEST','CODEX_WINDOWS_REGISTERED_CORE','CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY','CODEX_APP_TOOLS_PIPE_PATH','CODEX_APP_RUNTIME_CLI_PATH','CODEX_SESSION_ID','CODEX_TOOL_CALL_ID','CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY','CODEX_PERMISSION_PROFILE','BROWSER_USE_ACCESS_PIPE_PATH','BROWSER_USE_ACCESS_EXECUTOR_ID'];const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));for(const name of names)process.env[name]='secret-not-in-child';t.after(()=>{for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}});
 const engine=await f.engine(async(binary,args,options)=>{for(const name of names)assert.equal(options.env[name],undefined);if(args[0]==='login')return auth;events(options,{final:report('complete')});return {exitCode:0};});await engine.start({objective:'Audit Vanta'});assert.equal((await finish(engine)).status,'complete');
});

test('sandbox startup must succeed before a paid prompt and failed sign-in readiness does not imply usable tools',async t=>{
 for(const failure of ['exit','missing-marker','throw']){
  const f=await fixture(t);let prompts=0,probes=0;const runner=async(binary,args,options)=>{if(args[0]==='login')return auth;if(args[0]==='sandbox'){probes++;assert.ok(args.includes(':read-only'));assert.ok(args.includes('--include-managed-config'));assert.equal(args.at(-1),"process.stdout.write('VANTA_CODEX_SANDBOX_OK')");if(failure==='throw')throw Error('Sandbox unavailable');return failure==='exit'?{exitCode:1,stderr:'registered Core process has no package identity'}:{exitCode:0,stdout:'not the marker'};}prompts++;return {exitCode:0};};
  const engine=await f.engine(runner,{runner});const state=await engine.status();assert.equal(state.authMode,'chatgpt');assert.equal(state.sandboxReady,false);assert.equal(state.available,false);assert.match(state.readinessMessage,/sandbox tools could not start/);await engine.status();assert.equal(probes,1);await assert.rejects(engine.start({objective:'Fix Vanta'}),/sandbox tools could not start/);assert.equal(prompts,0);assert.equal((await engine.status()).run,null);
 }
});

test('prioritizes the app-owned official native CLI installation ahead of desktop PATH discovery',async t=>{
 const f=await fixture(t);if(process.platform!=='win32')return;
 const arch=process.arch==='arm64'?'arm64':'x64',target=arch==='arm64'?'aarch64-pc-windows-msvc':'x86_64-pc-windows-msvc',binary=path.join(f.home,'.vanta-runtime/codex-cli/node_modules/@openai','codex-win32-'+arch,'vendor',target,'bin/codex.exe');await mkdir(path.dirname(binary),{recursive:true});await writeFile(binary,'fixture executable selected by injected runner');const selected=[];
 const runner=async(command,args)=>{selected.push(command);if(args[0]==='login')return auth;if(args[0]==='sandbox')return {exitCode:0,stdout:'VANTA_CODEX_SANDBOX_OK'};throw Error('No model invocation expected');};const engine=await f.engine(runner,{executable:null,runner});const state=await engine.status();assert.equal(state.executable,binary);assert.equal(state.sandboxReady,true);assert.equal(state.available,true);assert.deepEqual(selected,[binary,binary]);
});

test('quota stops once without API fallback or further prompts; plain 429 remains a failure',async t=>{
 for(const [message,expected] of [['usage_limit_reached: try again later','usage_exhausted'],['HTTP 429 too many requests','failed']]){
  const f=await fixture(t);let passes=0;const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;passes++;events(options,{failure:message});return {exitCode:1,stderr:message};});await engine.start({objective:'Fix Vanta'});const run=await finish(engine);assert.equal(run.status,expected);assert.equal(passes,1);assert.equal(run.message,message);assert.equal(run.reports.length,0);
 }
});

test('missing final protocol, nonzero exit and changed thread IDs cannot masquerade as completed work',async t=>{
 for(const kind of ['invalid-final','missing-completion','nonzero','changed-thread']){
  const f=await fixture(t),thread=randomUUID();let passes=0;const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;passes++;await writeFile(path.join(options.cwd,'server.mjs'),`export const version=${passes+1};`);
   if(kind==='missing-completion'){options.onLine(JSON.stringify({type:'thread.started',thread_id:thread}),'stdout');return {exitCode:0};}
   events(options,{thread:kind==='changed-thread'&&passes===2?randomUUID():thread,invalid:kind==='invalid-final',final:report('continue')});return {exitCode:kind==='nonzero'?7:0};
  });await engine.start({objective:'Fix Vanta'});const run=await finish(engine);assert.equal(run.status,kind==='nonzero'?'failed':'blocked');assert.equal(passes,kind==='changed-thread'?2:1);
 }
});

test('allows one investigation pass then stops unchanged follow-ups and detects an edit cycle',async t=>{
 for(const mode of ['no-change','cycle']){
  const f=await fixture(t),thread=randomUUID();let passes=0;const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;passes++;if(mode==='cycle')await writeFile(path.join(options.cwd,'server.mjs'),`export const version=${passes===1?2:1};\n`);events(options,{thread});return {exitCode:0};});await engine.start({objective:'Find verified issues'});const run=await finish(engine);assert.equal(run.status,'blocked');assert.equal(passes,2);assert.match(run.message,mode==='cycle'?/earlier state/:/No source changes/);
 }
});

test('single active run rejects duplicate starts and Stop waits for owned worker cleanup',async t=>{
 const f=await fixture(t);let release,entered=false,cleanup=false,passes=0;const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;passes++;entered=true;await new Promise(resolve=>{release=resolve;options.signal.addEventListener('abort',async()=>{await pause(60);cleanup=true;resolve();},{once:true});});return {exitCode:null,aborted:true};});
 await engine.start({objective:'Fix Vanta'});while(!entered)await pause(5);await assert.rejects(engine.start({objective:'Duplicate'}),/already active/);const stopped=await engine.stop();assert.equal(cleanup,true);assert.equal(stopped.run.status,'stopped');assert.equal(passes,1);assert.equal(engine.busy(),false);release();
});

test('crashed state becomes interrupted without invoking Codex and the next run preserves old work',async t=>{
 const f=await fixture(t);let models=0;const runner=async(binary,args,options)=>{if(args[0]==='login')return auth;models++;events(options,{final:report('complete')});return {exitCode:0};};const first=await f.engine(runner);await first.start({objective:'Inspect'});const saved=await finish(first),stateFile=path.join(path.dirname(saved.workspace),'state.json');const crashed=JSON.parse(await readFile(stateFile,'utf8'));crashed.status='running';crashed.workerPid=null;await writeFile(stateFile,JSON.stringify(crashed));
 const second=await f.engine(runner),recovered=await second.status();assert.equal(recovered.run.status,'interrupted');assert.equal(models,1);await second.start({objective:'New explicit run'});const next=await finish(second);assert.notEqual(next.id,saved.id);assert.equal(models,2);assert.equal(await readFile(path.join(saved.workspace,'server.mjs'),'utf8'),'export const version=1;\n');
});

test('shutdown during preparation waits for preparation and never launches a model request',async t=>{
 const f=await fixture(t);let release,authEntered=false,models=0;const engine=await f.engine(async(binary,args)=>{if(args[0]==='login'){authEntered=true;await new Promise(resolve=>{release=resolve;});return auth;}models++;return {exitCode:0};});
 const starting=engine.start({objective:'Fix Vanta'});while(!authEntered)await pause(5);let shutdownDone=false;const stopping=engine.shutdown().then(()=>{shutdownDone=true;});await pause(25);assert.equal(shutdownDone,false);release();await Promise.all([starting,stopping]);assert.equal(models,0);assert.equal(engine.busy(),false);assert.equal((await engine.status()).run.status,'interrupted');
});

test('a surviving saved worker blocks a new run without terminating an unverified PID',async t=>{
 const f=await fixture(t);let models=0;const runner=async(binary,args,options)=>{if(args[0]==='login')return auth;models++;events(options,{final:report('complete')});return {exitCode:0};};const first=await f.engine(runner);await first.start({objective:'Inspect'});const saved=await finish(first),stateFile=path.join(path.dirname(saved.workspace),'state.json'),data=JSON.parse(await readFile(stateFile,'utf8'));data.status='running';data.workerPid=process.pid;await writeFile(stateFile,JSON.stringify(data));
 const recovered=await f.engine(runner);assert.equal((await recovered.status()).run.status,'interrupted');await assert.rejects(recovered.start({objective:'Must not duplicate'}),/still running/);assert.equal(models,1);assert.equal((await recovered.status()).run.workerPid,process.pid);
});

test('another controller cannot start or mark a live owned run interrupted',async t=>{
 const f=await fixture(t);let entered=false;const runner=async(binary,args,options)=>{if(args[0]==='login')return auth;entered=true;await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));return {exitCode:null};};const first=await f.engine(runner);await first.start({objective:'Fix Vanta'});while(!entered)await pause(5);
 const second=await f.engine(runner);assert.equal((await second.status()).run.status,'running');await assert.rejects(second.start({objective:'Duplicate'}),/already active/);await first.stop();assert.equal((await second.status()).run.status,'stopped');assert.equal(second.busy(),false);
});

test('source config modules and test fixtures are preserved while root private config remains excluded',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.source,'tools/config.mjs'),'export const defaultPort=4185;');await writeFile(path.join(f.source,'tests/config.json'),'{"fixture":true}');await writeFile(path.join(f.source,'config.json'),'{"secret":"private"}');
 const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;assert.match(await readFile(path.join(options.cwd,'tools/config.mjs'),'utf8'),/defaultPort/);assert.equal(JSON.parse(await readFile(path.join(options.cwd,'tests/config.json'),'utf8')).fixture,true);await assert.rejects(readFile(path.join(options.cwd,'config.json')),error=>error.code==='ENOENT');events(options,{final:report('complete')});return {exitCode:0};});await engine.start({objective:'Inspect Vanta'});assert.equal((await finish(engine)).status,'complete');
});

test('full redacted logs retain large output while UI previews stay bounded and claims do not imply verification',async t=>{
 const f=await fixture(t),secret=['sk-test-','secret-1','23456789','01234'].join(''),large='start\n'+'payload'.repeat(20000)+'\nend';const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;options.onLine(JSON.stringify({type:'item.completed',item:{id:'cmd',type:'command_execution',command:'node --test',status:'failed',exit_code:9,aggregated_output:large+'\nAuthorization: Bearer '+secret}}),'stdout');events(options,{commands:false,final:report('blocked','A test failed')});return {exitCode:0};});await engine.start({objective:'Fix Vanta'});const run=await finish(engine);assert.equal(run.status,'blocked');assert.equal(run.commandEvidence.failed,1);const log=await readFile(path.join(path.dirname(run.workspace),'turn-1-events.jsonl'),'utf8');assert.ok(log.length>100000);assert.ok(log.includes('payload'.repeat(20000)));assert.doesNotMatch(log,new RegExp(secret));assert.match(log,/redacted/);assert.equal(run.installed,false);
});

test('linked private paths are not staged and a linked journal root is rejected',async t=>{
 const f=await fixture(t),outside=path.join(f.base,'private');await mkdir(outside);await writeFile(path.join(outside,'stolen.mjs'),'PRIVATE');await symlink(outside,path.join(f.source,'tools/private-link'),process.platform==='win32'?'junction':'dir');let seen=false;
 const engine=await f.engine(async(binary,args,options)=>{if(args[0]==='login')return auth;await assert.rejects(readFile(path.join(options.cwd,'tools/private-link/stolen.mjs')),error=>error.code==='ENOENT');seen=true;events(options,{final:report('complete')});return {exitCode:0};});await engine.start({objective:'Inspect'});await finish(engine);assert.equal(seen,true);
 const badHome=path.join(f.base,'bad-home');await mkdir(badHome);await symlink(outside,path.join(badHome,'data'),process.platform==='win32'?'junction':'dir');await assert.rejects(createCodexContinuation({home:badHome,sourceRoot:f.source,nodeBinary:process.execPath}),/linked/);assert.equal((await readdir(outside)).length,1);
});

test('real process runner preserves split UTF-8 lines and cancels its own subprocess tree',async t=>{
 const f=await fixture(t),script=path.join(f.base,'worker.cjs');await writeFile(script,"const {spawn}=require('node:child_process'); const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); process.stdout.write('child:'+child.pid+'\\n'); const bytes=Buffer.from('hello ✓ 🚀\\n'); for(const b of bytes)process.stdout.write(Buffer.from([b])); setInterval(()=>{},1000);");
 const controller=new AbortController(),lines=[];let childPid;const running=runCodexProcess(process.execPath,[script],{cwd:f.base,env:process.env,signal:controller.signal,onLine:(line,stream)=>{if(stream==='stdout'){lines.push(line);if(line.startsWith('child:'))childPid=Number(line.slice(6));if(line==='hello ✓ 🚀')controller.abort();}}});const result=await running;assert.equal(result.aborted,true);assert.ok(lines.includes('hello ✓ 🚀'));assert.ok(childPid>0);await pause(50);let alive=false;try{process.kill(childPid,0);alive=true;}catch{}assert.equal(alive,false,'owned descendant must close on cancellation');
});
