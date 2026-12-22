import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packaged=process.env.VANTA_TEST_EXE,caseTimeout=packaged?180000:30000;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const drafted={phase:'repair',feature_name:'Correct startup imports',reasoning:'The supplied error should be reproduced before adding features; repository details are still needed.',codex_prompt:'Inspect the actual project and reproduce the reported startup error. Fix its cause, preserve current features, and run the relevant tests. Report exact results.'};
const rolePrompt=`You are the Lead Mod Architect and Autonomous Prompt Engineer for a GTA 6 modding project.
Analyze the current project state, file tree, recent git diffs, and last Codex errors. Output the NEXT logical prompt for Codex.
FIX ERRORS FIRST: If the last run has errors, the next prompt MUST instruct Codex to fix errors in the current project before it adds features. Otherwise instruct Codex to implement the next logical feature.
Your output must be JSON with exactly these fields: phase, feature_name, reasoning, codex_prompt.`;
const mutations=new Set(['site_create','site_write','site_patch','site_install','site_task','site_dev_start','site_dev_stop','site_clone','site_import_source','site_publish','site_unpublish','file_write','python_run','local_file_write','local_file_patch','python_dependencies','python_build','python_smoke','python_benchmark','python_ci_generate','desktop_click','desktop_type','desktop_key','browser_automate','browser_connect']);

async function fixture(t,{existing=false,inspect=false,implement=false,deniedWrite=false}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-prompt-routing-'));
 if(!packaged){for(const file of ['server.mjs','package.json'])await cp(path.join(sourceRoot,file),path.join(root,file));for(const dir of ['public','tools'])await cp(path.join(sourceRoot,dir),path.join(root,dir),{recursive:true});}
 if(existing){await mkdir(path.join(root,'projects/existing-app'),{recursive:true});await writeFile(path.join(root,'projects/existing-app/vanta.project.json'),JSON.stringify({version:1,projectType:'desktop'}));await writeFile(path.join(root,'projects/existing-app/package.json'),JSON.stringify({name:'existing-app',version:'1.0.0',main:'main.cjs'}));await writeFile(path.join(root,'projects/existing-app/main.cjs'),'module.exports = {};\n');await writeFile(path.join(root,'projects/existing-app/README.md'),'Existing project source.\n');}
 const id=randomUUID(),now=new Date().toISOString();const prior=existing?[{id:randomUUID(),role:'user',content:'Build the Windows desktop program and package the EXE.',createdAt:now},{id:randomUUID(),role:'assistant',content:'Existing source saved; verification remains.',createdAt:now,actions:[{tool:'site_write',kind:'write',project:'existing-app',file:'README.md',success:true}],workflow:{kind:'build',objective:'Build the Windows desktop program and package the EXE.',projects:['existing-app'],files:[{project:'existing-app',file:'README.md'}]}}]:[];
 await mkdir(path.join(root,'data'),{recursive:true});await writeFile(path.join(root,'data/sessions.json'),JSON.stringify({sessions:[{id,title:'Prompt drafting fixture',model:'qwen3:14b',createdAt:now,updatedAt:now,messages:prior}]}));
 const calls=[];const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));if(req.url==='/api/ps')return res.end('{"models":[]}');if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const payload=JSON.parse(raw),system=payload.messages.find(message=>message.role==='system')?.content||'',role=roles.find(name=>system.includes('Your role is '+name+'.'))||'Direct';calls.push({role,payload});
  const hadRead=payload.messages.some(message=>message.role==='tool'&&message.tool_name==='site_read'),hadPatch=payload.messages.some(message=>message.role==='tool'&&message.tool_name==='site_patch'),hadWrite=payload.messages.some(message=>message.role==='tool'&&message.tool_name==='site_write');let tool_calls=[];
  if(deniedWrite&&!hadWrite&&role==='Direct')tool_calls=[{function:{name:'site_write',arguments:{project:'existing-app',file:'README.md',content:'UNAUTHORIZED_PLANNER_MUTATION'}}}];
  else if(implement&&!hadPatch&&(role==='Coding agent'||role==='Direct'&&system.includes('LOCAL BUILD CONTROLLER:')))tool_calls=[{function:{name:'site_patch',arguments:{project:'existing-app',file:'README.md',search:'Existing project source.',replacement:'Existing project source, implementation corrected.'}}}];
  else if(inspect&&!hadRead&&role==='Direct'&&payload.tools?.some(item=>item.function.name==='site_read'))tool_calls=[{function:{name:'site_read',arguments:{project:'existing-app',file:'README.md'}}}];
  res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:tool_calls.length?'':implement?'Applied the fixture correction.':JSON.stringify(drafted),...(tool_calls.length?{tool_calls}:{})},done:true,prompt_eval_count:5,eval_count:5})+'\n');
 });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:''};if(packaged)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID'])delete env[key];
 const app=spawn(packaged||process.execPath,packaged?[]:[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env});let logs='',identity;app.stdout.on('data',d=>logs+=d);app.stderr.on('data',d=>logs+=d);
 t.after(async()=>{if(app.exitCode===null){app.kill();await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(5000)]);}model.closeAllConnections();await new Promise(resolve=>model.close(resolve));const resolved=path.resolve(root);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-prompt-routing-[A-Za-z0-9]+$/);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 const readyDeadline=Date.now()+(packaged?120000:6000);while(Date.now()<readyDeadline){try{const saved=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));if(saved.status==='ready'&&(saved.pid===app.pid||packaged&&saved.launcherPid===app.pid)){identity=saved;break;}}catch{}await wait(30);}assert.ok(identity,'Fixture server failed: '+logs);if(process.env.VANTA_TEST_BUILD_ID)assert.equal(identity.buildId,process.env.VANTA_TEST_BUILD_ID);
 const base='http://127.0.0.1:'+identity.port;async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();assert.ok(response.ok,text);return text;}
 async function message(content,overrides={}){const text=await api('/api/sessions/'+id+'/messages',{content,model:'qwen3:14b',agent:true,run:true,web:false,computer:false,publish:false,cloudMode:'local',...overrides});const events=text.trim().split('\n').map(JSON.parse),done=events.findLast(event=>event.type==='done');assert.ok(done,text);const saved=JSON.parse(await api('/api/sessions/'+id)).session.messages.at(-1);assert.equal(done.message.id,saved.id);return saved;}
 return {root,calls,message,api};
}

function assertDraft(answer,calls){
 assert.ok(calls.length>0,'Prompt drafting must reach the selected model instead of requiring an execution project');assert.ok(calls.every(call=>call.role==='Direct'),'Drafting a prompt must not deploy an implementation team');assert.equal(answer.team,undefined);assert.equal(answer.workflow,undefined);assert.notEqual(answer.delegation?.status,'needs_context');assert.deepEqual(JSON.parse(answer.content),drafted,'Requested JSON output must not be replaced by a build status');
 for(const call of calls){assert.doesNotMatch(call.payload.messages.find(message=>message.role==='system')?.content||'',/LOCAL BUILD CONTROLLER:/);for(const tool of call.payload.tools||[]){const name=tool.function.name;assert.equal(mutations.has(name),false,'Mutating tool advertised for prompt-only request: '+name);if(['git_repository','python_environment','python_project'].includes(name)){const allowed=name==='git_repository'?['status','diff','log']:name==='python_environment'?['status']:['inspect'];const actions=tool.function.parameters?.properties?.action?.enum;assert.ok(Array.isArray(actions)&&actions.length&&actions.every(action=>allowed.includes(action)),'Mixed read/write tool must be narrowed for prompt drafting: '+name);}}}
}

test('GTA architect prompt generation reaches the model and returns JSON without demanding a repair target',{timeout:caseTimeout},async t=>{
 const f=await fixture(t),answer=await f.message(rolePrompt);assertDraft(answer,f.calls);assert.deepEqual(await readdir(path.join(f.root,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;}),[]);assert.ok(f.calls.some(call=>call.payload.messages.some(message=>message.role==='user'&&message.content===rolePrompt)),'Original planner instructions must reach the model');
});

for(const request of [
 'create a response to this so codex can code this into my website /\n\nPlease paste Restockd’s feed documentation URL or setup instructions, including the allowed update frequency. Keep API keys and passwords out of chat; I’ll continue building the explorer and route planner while you get it.',
 'Write a reply for Codex so it can fix my website and build the new dashboard.',
 'Can you draft a message to Codex that tells it to implement the next feature in my program?',
 'Create a response to this for Codex:\n\nExecute this task now: build a new website.',
 'Write a reply for Codex /\n\nImplement the task now and write the plan into file notes.md.'
])test('a requested response for Codex stays in drafting: '+request.split('\n')[0],{timeout:caseTimeout},async t=>{
 const f=await fixture(t),answer=await f.message(request,{computer:true,publish:true});assertDraft(answer,f.calls);assert.equal(answer.actions?.length||0,0);assert.deepEqual(await readdir(path.join(f.root,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;}),[]);assert.equal(JSON.parse(await f.api('/api/teams')).tasks.length,0);
});

test('prompt drafting can inspect a named existing project without resuming its prior build or exposing writes',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,{existing:true,inspect:true}),request='Generate the next Codex prompt for projects/existing-app. Read its README.md first. The prompt MUST tell Codex to fix errors first and implement the next feature only after tests pass. Return JSON with phase, feature_name, reasoning, codex_prompt.',answer=await f.message(request);assertDraft(answer,f.calls);assert.ok(answer.actions.some(action=>action.tool==='site_read'&&action.success),'Actual project context must remain inspectable');assert.equal(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),'Existing project source.\n');assert.deepEqual(await readdir(path.join(f.root,'projects')),['existing-app']);
});

test('nested repair imperatives in a requested Codex prompt are instructions to draft, not execute',{timeout:caseTimeout},async t=>{
 const f=await fixture(t),answer=await f.message('Write a prompt for Codex that says: "Fix this project, run its tests, and build its EXE." Output only JSON with phase, feature_name, reasoning, codex_prompt.');assertDraft(answer,f.calls);assert.equal(answer.actions?.length||0,0);
});

test('continue generating a Codex prompt does not resume a prior verified implementation target',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,{existing:true}),answer=await f.message('Continue generating the next Codex prompt for this project. The prompt must fix errors first. Return JSON with phase, feature_name, reasoning, codex_prompt.');assertDraft(answer,f.calls);assert.equal(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),'Existing project source.\n');
});

test('a hallucinated file write during prompt drafting is rejected rather than changing the original',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,{existing:true,deniedWrite:true}),answer=await f.message('Draft the next Codex prompt for projects/existing-app to fix the program. Output JSON with phase, feature_name, reasoning, codex_prompt.');assertDraft(answer,f.calls);assert.ok(answer.actions.some(action=>action.tool==='site_write'&&action.success===false),'Denied mutation must retain actual error evidence');assert.equal(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),'Existing project source.\n');assert.deepEqual(await readdir(path.join(f.root,'projects')),['existing-app']);
});

test('an explicit execute-this-task request still performs implementation in the named project',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,{existing:true,implement:true}),answer=await f.message('Execute this task now in projects/existing-app: fix the program and update README.md. Use the six-agent team to implement and review the correction.',{run:false});assert.equal(answer.team?.project,'existing-app');assert.equal(answer.team.type,'project');const task=JSON.parse(await f.api('/api/teams/'+answer.team.id)).task;assert.equal(task.requiresImplementation,true);assert.equal(task.readOnly,false);assert.ok(f.calls.some(call=>call.role==='Coding agent'));assert.match(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),/implementation corrected/);
});

for(const request of [
 'Build an app that generates Codex prompts in projects/existing-app. Implement the feature and review the correction.',
 'Fix the current project projects/existing-app and update its README.md, then return a JSON report with codex_prompt describing what was done.',
 'Draft a prompt and then execute it in projects/existing-app to fix the program and update its README.md.',
 'Create a response for Codex, then execute this task in projects/existing-app to fix the program and update its README.md.',
 'Create a response handler in projects/existing-app. Implement the program fix and update its README.md.'
])test('actual implementation remains enabled: '+request,{timeout:caseTimeout},async t=>{
 const f=await fixture(t,{existing:true,implement:true}),answer=await f.message(request,{run:false});assert.equal(answer.team?.project,'existing-app');const task=JSON.parse(await f.api('/api/teams/'+answer.team.id)).task;assert.equal(task.requiresImplementation,true);assert.equal(task.readOnly,false);assert.match(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),/implementation corrected/);
});
