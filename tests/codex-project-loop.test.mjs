import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {createCodexContinuation} from '../tools/codex-continuation.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const auth={exitCode:0,stderr:'Logged in using ChatGPT\n',stdout:''};
const instructions='Act as the project architect. Inspect real source and command evidence. Fix errors first, then choose the next bounded implementation task.';
const plan=(feature,status='continue',phase='BUGFIX')=>({status,phase,feature_name:feature,reasoning:'Choose the next task from actual source and recorded command evidence.',codex_prompt:status==='continue'?'Implement '+feature+' in the staged project and run its relevant checks.':''});
function emitTurn(options,{thread,exitCode=0,failure=null,reportStatus='complete',command='dotnet test --no-restore'}={}){
 const emit=value=>options.onLine(JSON.stringify(value),'stdout');emit({type:'thread.started',thread_id:thread});emit({type:'turn.started'});
 if(failure){emit({type:'turn.failed',error:{message:failure}});return;}
 emit({type:'item.completed',item:{id:randomUUID(),type:'command_execution',command,status:exitCode===0?'completed':'failed',exit_code:exitCode,aggregated_output:exitCode===0?'Passed: 2, Failed: 0':'FAILED: startup initialization test'}});
 emit({type:'item.completed',item:{id:randomUUID(),type:'agent_message',text:JSON.stringify({summary:'Inspected and corrected the staged source.',status:reportStatus,evidence:[exitCode===0?'dotnet test: two tests passed':'dotnet test: startup initialization failed'],next_task:reportStatus==='continue'?'Continue from actual evidence':''})}});emit({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:2,output_tokens:5}});
}
async function fixture(t){
 const base=await mkdtemp(path.join(tmpdir(),'vanta-project-loop-')),home=path.join(base,'vanta'),sourceRoot=path.join(base,'vanta-source'),project=path.join(base,'GameMod');for(const folder of [home,sourceRoot,project])await mkdir(folder);
 await writeFile(path.join(sourceRoot,'server.mjs'),'export const vanta=true;\n');await writeFile(path.join(sourceRoot,'package.json'),'{"type":"module"}');
 const files={'GameMod.sln':'Microsoft Visual Studio Solution File, Format Version 12.00\n','src/GameMod.csproj':'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>','src/Program.cs':'namespace GameMod; public static class Program { public const int Version=1; }\n','native/Mod.cpp':'#include "Mod.hpp"\nint version() { return 1; }\n','native/Mod.hpp':'#pragma once\nint version();\n','CMakeLists.txt':'cmake_minimum_required(VERSION 3.20)\nproject(GameMod)\n','native/Mod.vcxproj':'<Project DefaultTargets="Build"/>','data/defaults.json':'{"featureEnabled":true}','assets/icon.png':Buffer.from([137,80,78,71,13,10,26,10,0,1,2,3])};
 for(const [name,content]of Object.entries(files)){await mkdir(path.dirname(path.join(project,name)),{recursive:true});await writeFile(path.join(project,name),content);}
 const engines=[];t.after(async()=>{for(const engine of engines)await engine.shutdown();const resolved=path.resolve(base);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-project-loop-[a-z0-9]+$/i);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 async function engine(planNext,execute,extra={}){const runner=async(binary,args,options)=>{if(args[0]==='login')return auth;if(args[0]==='sandbox')return {exitCode:0,stdout:'VANTA_CODEX_SANDBOX_OK'};return execute(binary,args,options);};const engine=await createCodexContinuation({home,sourceRoot,nodeBinary:process.execPath,executable:path.join(base,process.platform==='win32'?'codex.exe':'codex'),runner,planNext,...extra});engines.push(engine);return engine;}
 const start=engine=>engine.start({mode:'project',projectPath:project,objective:'Develop the existing game mod using real project evidence.',plannerModel:'qwen3:14b',plannerInstructions:instructions});
 return {base,home,sourceRoot,project,files,engine,start};
}
async function finish(engine){const deadline=Date.now()+15000;while(engine.busy()&&Date.now()<deadline)await wait(10);assert.equal(engine.busy(),false,'The project loop must reach a terminal state');return (await engine.status()).run;}

test('stages complete C#/C++ source and safe assets, feeds real command failures to the next local plan, and never writes originals',async t=>{
 const f=await fixture(t),thread=randomUUID(),plans=[],calls=[];
 for(const name of ['.env','bin/GameMod.exe','obj/generated.cs','node_modules/private.js']){await mkdir(path.dirname(path.join(f.project,name)),{recursive:true});await writeFile(path.join(f.project,name),'PRIVATE_BUILD_OR_SECRET');}
 const engine=await f.engine(async options=>{
  plans.push(options);assert.equal(options.objective,'Develop the existing game mod using real project evidence.');assert.equal(options.model,'qwen3:14b');assert.equal(options.instructions,instructions);assert.notEqual(options.workspace,f.project);
  const paths=[...options.files,...(options.assets||[])].map(file=>file.path);for(const name of Object.keys(f.files))assert.ok(paths.includes(name),'Source/asset inventory must retain '+name);const asset=options.assets?.find(file=>file.path==='assets/icon.png');assert.ok(asset,'Binary assets must remain in the separate metadata inventory');assert.ok(asset.content===undefined||asset.content===null,'Binary bytes must not be passed to a text planner');assert.doesNotMatch(JSON.stringify(options.files),/PRIVATE_BUILD_OR_SECRET/);
  if(plans.length===1){assert.equal(options.previousReport,null);return plan('repair native initialization');}
  if(plans.length===2){assert.ok(options.previousReport);assert.ok(options.commandEvidence.some(command=>command.exitCode===1),'Recorded failing command must reach next planner');assert.match(JSON.stringify(options.commandEvidence),/startup initialization test/);return plan('repair managed startup tests','continue','TEST');}
  assert.ok(options.commandEvidence.some(command=>command.exitCode===0));return plan('verified requested work complete','complete','TEST');
 },async(binary,args,options)=>{
  calls.push({args,input:options.input});for(const [name,content]of Object.entries(f.files))if(calls.length===1)assert.deepEqual(await readFile(path.join(options.cwd,name)),Buffer.from(content));
  for(const name of ['.env','bin/GameMod.exe','obj/generated.cs','node_modules/private.js'])await assert.rejects(readFile(path.join(options.cwd,name)),error=>error.code==='ENOENT');
  if(calls.length===1){await writeFile(path.join(options.cwd,'native/Mod.cpp'),'#include "Mod.hpp"\nint version() { return 2; }\n');await writeFile(path.join(f.project,'src/Program.cs'),'USER_EDIT_DURING_RUN\n');}
  else await writeFile(path.join(options.cwd,'src/Program.cs'),'namespace GameMod; public static class Program { public const int Version=2; }\n');
  emitTurn(options,{thread,exitCode:calls.length===1?1:0});return {exitCode:0};
 });
 await f.start(engine);const run=await finish(engine);assert.equal(run.mode,'project');assert.equal(run.sourceProject,f.project);assert.equal(run.plannerModel,'qwen3:14b');assert.equal(run.status,'complete');assert.equal(run.turns,2);assert.equal(plans.length,3);assert.equal(calls.length,2);assert.equal(run.plans.length,3);assert.equal(run.installed,false);assert.ok(calls[1].args.includes('resume'));assert.equal(calls[1].args.at(-2),thread);assert.match(calls[0].input,/repair native initialization/);assert.match(calls[1].input,/repair managed startup tests/);
 assert.equal(await readFile(path.join(f.project,'src/Program.cs'),'utf8'),'USER_EDIT_DURING_RUN\n');for(const [name,content]of Object.entries(f.files))if(name!=='src/Program.cs')assert.deepEqual(await readFile(path.join(f.project,name)),Buffer.from(content));assert.equal(await readFile(path.join(f.sourceRoot,'server.mjs'),'utf8'),'export const vanta=true;\n');
 const records=path.dirname(run.workspace);for(let i=1;i<=3;i++){const saved=JSON.parse(await readFile(path.join(records,'plan-'+i+'.json'),'utf8'));assert.equal(saved.turn,i);assert.equal(saved.feature_name,run.plans[i-1].feature_name);assert.match(saved.verification,/not verified execution/);}assert.ok(run.changes.some(change=>change.path==='native/Mod.cpp'));assert.ok(run.changes.some(change=>change.path==='src/Program.cs'));assert.match(JSON.stringify(run.omittedFiles),/\.env/);
});

test('invalid local planner results never reach Codex',async t=>{
 for(const invalid of ['not JSON',{phase:'BUGFIX',feature_name:'Missing fields'},plan('empty prompt'),{...plan('extra key'),extra:'unexpected'}]){
  const f=await fixture(t);if(typeof invalid==='object'&&invalid?.feature_name==='empty prompt')invalid.codex_prompt='';let calls=0;const engine=await f.engine(async()=>invalid,async()=>{calls++;throw Error('Codex must not be called');});await f.start(engine);const run=await finish(engine);assert.equal(calls,0);assert.equal(run.status,'blocked');assert.match(run.message,/plan|JSON|prompt|schema|invalid/i);assert.equal(run.turns,0);
 }
});

test('quota exhaustion and provider rejection stop after one Codex request without asking the planner to evade it',async t=>{
 for(const [failure,status]of [['usage_limit_reached: try again later','usage_exhausted'],['The request was rejected by the provider safety system.','failed']]){
  const f=await fixture(t);let plans=0,calls=0;const engine=await f.engine(async()=>{plans++;return plan('fix existing startup');},async(binary,args,options)=>{calls++;emitTurn(options,{thread:randomUUID(),failure});return {exitCode:1,stderr:failure};});await f.start(engine);const run=await finish(engine);assert.equal(run.status,status);assert.equal(run.message,failure);assert.equal(plans,1);assert.equal(calls,1);assert.equal(run.reports.length,0);
 }
});

test('Stop during local planning aborts the planner and sends no Codex request',async t=>{
 const f=await fixture(t);let entered=false,cleaned=false,calls=0;const engine=await f.engine(async({signal})=>{entered=true;await new Promise(resolve=>signal.addEventListener('abort',async()=>{await wait(35);cleaned=true;resolve();},{once:true}));return plan('must not execute');},async()=>{calls++;throw Error('Must not execute after cancellation');});await f.start(engine);const deadline=Date.now()+5000;while(!entered&&Date.now()<deadline)await wait(5);assert.equal(entered,true);const stopped=await engine.stop();assert.equal(cleaned,true);assert.equal(stopped.run.status,'stopped');assert.equal(calls,0);assert.equal(engine.busy(),false);
});

test('unchanged repeated executor turns stop instead of spending allowance forever',async t=>{
 const f=await fixture(t),thread=randomUUID();let plans=0,calls=0;const engine=await f.engine(async()=>{plans++;return plan('investigate current issue '+plans,plans>4?'blocked':'continue');},async(binary,args,options)=>{calls++;emitTurn(options,{thread,reportStatus:'continue'});return {exitCode:0};});await f.start(engine);const run=await finish(engine);assert.equal(run.status,'blocked');assert.match(run.message,/No source changes|progress/i);assert.equal(calls,2);assert.equal(plans,2);assert.equal(await readFile(path.join(f.project,'native/Mod.cpp'),'utf8'),f.files['native/Mod.cpp']);
});

test('a distinct successful validation pass without source edits is progress before the next planned feature',async t=>{
 const f=await fixture(t),thread=randomUUID();let plans=0,calls=0;
 const engine=await f.engine(async options=>{plans++;if(plans===1)return plan('repair initialization');if(plans===2){assert.ok(options.commandEvidence.some(item=>item.command==='dotnet build --no-restore'&&item.exitCode===0));return plan('verify startup behavior','continue','TEST');}if(plans===3){assert.ok(options.commandEvidence.some(item=>item.command==='dotnet test --no-restore'&&item.exitCode===0));return plan('add next feature','continue','FEATURE');}return plan('objective verified','complete','TEST');},async(binary,args,options)=>{calls++;if(calls===1)await writeFile(path.join(options.cwd,'src/Program.cs'),'fixed initialization\n');if(calls===3)await writeFile(path.join(options.cwd,'native/Mod.cpp'),'implemented next feature\n');emitTurn(options,{thread,command:calls===1?'dotnet build --no-restore':'dotnet test --no-restore'});return {exitCode:0};});
 await f.start(engine);const run=await finish(engine);assert.equal(run.status,'complete');assert.equal(calls,3);assert.equal(plans,4);assert.equal(run.turns,3);assert.equal(await readFile(path.join(f.project,'src/Program.cs'),'utf8'),f.files['src/Program.cs']);
});

test('a local plan cannot ignore recorded failed checks by moving to a new feature',async t=>{
 const f=await fixture(t);let plans=0,calls=0;const engine=await f.engine(async()=>++plans===1?plan('fix startup'):plan('unrelated feature','continue','FEATURE'),async(binary,args,options)=>{calls++;await writeFile(path.join(options.cwd,'src/Program.cs'),'changed once\n');emitTurn(options,{thread:randomUUID(),exitCode:1});return {exitCode:0};});await f.start(engine);const run=await finish(engine);assert.equal(run.status,'blocked');assert.equal(plans,2);assert.equal(calls,1);assert.match(run.message,/BUGFIX|TEST|fail|error/i);
});

test('temporary keep-awake lease is released after completion, provider failure, and planning cancellation',async t=>{
 for(const outcome of ['complete','provider-failure','cancel']){
  const f=await fixture(t);let acquired=0,released=0,planning=false;
  const engine=await f.engine(async({signal})=>{planning=true;if(outcome==='cancel'){await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return plan('cancelled task');}return outcome==='complete'?plan('nothing further required','complete','TEST'):plan('bounded task');},async(binary,args,options)=>{emitTurn(options,{thread:randomUUID(),failure:'Provider rejected this request.'});return {exitCode:1};},{keepAwake:async({runId,signal})=>{assert.match(runId,/^[a-f0-9-]{36}$/i);assert.ok(signal);acquired++;return {active:true,message:'Fixture temporary lease',release:async()=>{released++;}};}});
  await f.start(engine);if(outcome==='cancel'){const deadline=Date.now()+5000;while(!planning&&Date.now()<deadline)await wait(5);assert.ok(planning);await engine.stop();}else await finish(engine);
  assert.equal(acquired,1);assert.equal(released,1,'Every terminal path must restore the prior power behavior');await engine.shutdown();assert.equal(released,1,'Release must not be duplicated on later shutdown');
 }
});

test('source changing during staging is detected before planning and both original and staged evidence are preserved',async t=>{
 const f=await fixture(t),relative='src/Program.cs',initial=f.files[relative],digest=createHash('sha256').update(initial).digest('hex');let mutated=false,plans=0,executions=0;
 const engine=await f.engine(async()=>{plans++;return plan('must not plan inconsistent source');},async()=>{executions++;throw Error('Must not execute inconsistent source');},{redact:value=>{if(value===digest&&!mutated){mutated=true;writeFileSync(path.join(f.project,relative),'USER_EDIT_AFTER_STAGED_COPY\n');}return String(value);}});
 await assert.rejects(f.start(engine),/changed|snapshot|staging|consistent/i);const run=(await engine.status()).run;assert.equal(mutated,true,'The fixture must mutate only after the source hash reaches baseline persistence');assert.equal(run.status,'failed');assert.equal(run.turns,0);assert.equal(plans,0);assert.equal(executions,0);assert.equal(await readFile(path.join(f.project,relative),'utf8'),'USER_EDIT_AFTER_STAGED_COPY\n');assert.equal(await readFile(path.join(run.workspace,relative),'utf8'),initial);assert.ok(JSON.parse(await readFile(path.join(path.dirname(run.workspace),'baseline.json'),'utf8')).files[relative]);
});

test('safe environment templates remain editable project source while real environment secrets are omitted',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.project,'.env.example'),'MOD_FEATURE=true\n');await writeFile(path.join(f.project,'.env.sample'),'MOD_COLOR=blue\n');await writeFile(path.join(f.project,'.env'),'SECRET_VALUE=PRIVATE_REAL_ENV\n');await writeFile(path.join(f.project,'.env.local'),'SECRET_VALUE=PRIVATE_LOCAL_ENV\n');let executions=0;
 const engine=await f.engine(async({files,workspace})=>{for(const name of ['.env.example','.env.sample']){assert.ok(files.some(file=>file.path===name));assert.equal(await readFile(path.join(workspace,name),'utf8'),await readFile(path.join(f.project,name),'utf8'));}for(const name of ['.env','.env.local']){assert.equal(files.some(file=>file.path===name),false);await assert.rejects(readFile(path.join(workspace,name)),error=>error.code==='ENOENT');}assert.doesNotMatch(JSON.stringify(files),/PRIVATE_REAL_ENV|PRIVATE_LOCAL_ENV/);return plan('template inventory checked','complete','TEST');},async()=>{executions++;throw Error('No executor task was requested');});
 await f.start(engine);const run=await finish(engine);assert.equal(run.status,'complete');assert.equal(executions,0);assert.equal(await readFile(path.join(f.project,'.env'),'utf8'),'SECRET_VALUE=PRIVATE_REAL_ENV\n');
});
