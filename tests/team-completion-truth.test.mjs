import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=(name,args)=>({function:{name,arguments:args}});
const python=process.platform==='win32'?spawnSync('py.exe',['-3','-c','pass'],{windowsHide:true}):spawnSync('python3',['-c','pass']);
const pythonOptions={skip:python.status===0?false:'Python 3 is required for the actual safe CLI fixtures.'};
const main='import argparse\nfrom pathlib import Path\np=argparse.ArgumentParser()\np.add_argument("--site",required=True)\na=p.parse_args()\nPath("ran.txt").write_text(a.site)\n';

async function fixture(t,{browser=false,browserScreenshotRecovery=false,seedTasks=[]}={}){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-team-truth-'));
  for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
  for(const directory of ['public','tools'])await cp(path.join(sourceRoot,directory),path.join(root,directory),{recursive:true});
  if(seedTasks.length){await mkdir(path.join(root,'data'),{recursive:true});await writeFile(path.join(root,'data/agent-teams.json'),JSON.stringify({tasks:seedTasks}));}
  let plan=()=>[],logs='';const requests=[];
  const model=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b'}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.writeHead(404);return res.end('{}');}
    let raw='';for await(const chunk of req)raw+=chunk;
    const payload=JSON.parse(raw);requests.push(payload);
    const system=payload.messages.find(message=>message.role==='system')?.content||'';
    const role=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'].find(role=>system.includes('Your role is '+role+'.'))||'Direct';
    const results=payload.messages.filter(message=>message.role==='tool').map(message=>({tool:message.tool_name,value:JSON.parse(message.content)}));
    const calls=await plan(role,results,payload)||[];
    res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:calls.length?'':'Summarized the actual fixture results.',...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
  });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  let browserWorker;
  if(browser){
    browserWorker=path.join(root,'fake-browser.mjs');
    // This worker is a deterministic IPC fixture: no browser or target website is opened.
    await writeFile(browserWorker,`import readline from 'node:readline';import path from 'node:path';import {existsSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
if(!process.argv.includes('--session')){let raw='';for await(const chunk of process.stdin)raw+=chunk;
console.log(JSON.stringify(existsSync('projects/sitecheck-fixed/browser-ready.txt')?{ok:true,result:{errors:[],issues:[],failedRequests:0}}:{ok:false,error:'Fixture browser executable is unavailable.'}));process.exit(0);}
const screenshotRecovery=${JSON.stringify(browserScreenshotRecovery)},image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=','base64');
let serial=0;const control=()=>({ref:'save-'+serial,id:'save',selector:'#save',role:'button',text:'Save',label:'Save',index:0});
for await(const line of readline.createInterface({input:process.stdin})){const request=JSON.parse(line),action=request.action;serial++;
const failed=!screenshotRecovery&&action.steps?.some(step=>step.selector==='#missing'||step.selector==='#save'&&serial===2);
const result={url:action.url,title:'Offline IPC fixture',snapshotId:'snapshot-'+serial,documentId:'doc1',controls:[control(),{ref:'finish-'+serial,id:'finish',selector:'#finish',role:'button',text:'Finish',label:'Finish',index:1}],status:failed?'needs_target':'completed',success:!failed,recoverable:failed,steps:(action.steps||[]).map((step,index)=>({index,kind:step.kind,status:failed?'not_performed':'completed'})),...(failed?{failedStep:{index:0,kind:'click',code:'missing_target',message:'The fixture target was absent.'},guidance:'Choose the actual current target.'}:{})};
if(screenshotRecovery){for(const step of action.steps||[])appendFileSync('browser-effects.jsonl',JSON.stringify({kind:step.kind,selector:step.selector,ref:step.ref})+'\\n');const captured=serial>1;if(captured){mkdirSync(path.dirname(action.output),{recursive:true});writeFileSync(action.output,image);}Object.assign(result,{screenshotCaptured:captured,screenshot:captured?action.output:null,imageBase64:captured?image.toString('base64'):null,imageBytes:captured?image.length:0,snapshotId:captured?'snapshot-'+serial:null,completedSteps:result.steps.length,...(!captured?{status:'needs_snapshot',success:false,recoverable:true,code:'screenshot_failed',screenshotError:'Fixture capture failed after the completed input.',message:'Completed input is retained; take a fresh observation without replay.'}:{})});}
console.log(JSON.stringify({id:request.id,ok:true,result}));}`);
  }
  let app,identity,base;
  const start=()=>{app=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:'',...(browserWorker?{VANTA_BROWSER_WORKER:browserWorker}:{})}});app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);};
  const stop=async()=>{if(app.exitCode===null){app.kill();await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(2500)]);}};
  const ready=async()=>{identity=null;for(let index=0;index<150;index++){try{const value=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));if(value.status==='ready'&&value.pid===app.pid){identity=value;break;}}catch{}await wait(50);}assert.ok(identity,'Fixture did not start: '+logs);base='http://127.0.0.1:'+identity.port;};
  start();await ready();
  async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{}assert.ok(response.ok,route+' '+text);return {data,text};}
  t.after(async()=>{
    await stop();
    model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
    assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-team-truth-'));assert.equal((await lstat(root)).isSymbolicLink(),false);
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  async function project(name,files,type='python'){
    const folder=path.join(root,'projects',name);await mkdir(folder,{recursive:true});
    await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:type}));
    for(const [file,content] of Object.entries(files)){await mkdir(path.dirname(path.join(folder,file)),{recursive:true});await writeFile(path.join(folder,file),content);}
    return folder;
  }
  async function task(name,objective,run=true,workflowMode='adaptive'){
    const created=await api('/api/teams',{type:'project',project:name,objective,run,workflowMode,web:false,model:'qwen3:14b',cloudMode:'local'});
    for(let index=0;index<2000;index++){const task=(await api('/api/teams/'+created.data.task.id)).data.task;if(!['running','queued'].includes(task.status))return task;await wait(50);}
    throw Error('Team never finished: '+logs);
  }
  return {root,api,project,task,requests,setPlan:value=>{plan=value;},restart:async()=>{await stop();start();await ready();}};
}

test('fresh isolated focus timer workflow verifies actual unit, browser and ZIP evidence with selective recovery and reload', {timeout:120000},async t=>{
 const f=await fixture(t),name='fresh-focus-timer',folder=await f.project(name,{},'website');await cp(path.join(sourceRoot,'tests/fixtures/focus-timer'),folder,{recursive:true});
 const roles=new Set();f.setPlan((role,results,payload)=>{
  roles.add(role);assert.equal(payload.tools.some(tool=>tool.function.name==='python_build'),false,'A website must not advertise Python build tools');
  if(role==='Researcher'&&!results.length)return [call('site_files',{project:name})];
  if(role==='Coding agent'&&!results.length)return [call('python_project',{project:name,action:'inspect'}),call('site_task',{project:name,script:'node',args:['--test','timer.test.mjs']}),call('site_write',{project:name,file:'README.md',content:'Isolated workflow: actual exported timer and controlled-clock browser verification.'})];
  if(role==='Testing agent'&&!results.length)return [call('site_task',{project:name,script:'test-timer'}),call('site_behavior_test',{project:name,profile:'focus_timer'})];
  if(role==='Improvement agent'&&!results.length)return [call('site_package',{project:name,file:'delivery.zip'})];
  if(role==='Improvement agent'&&results.length===1)return [call('site_package_verify',{project:name,file:'delivery.zip'})];
  return [];
 });
 const task=await f.task(name,'Verify the actual focus timer unit tests, browser behavior, and generate and verify a ZIP.',true,'full');
 assert.equal(task.status,'completed',JSON.stringify(task.validation));assert.equal(roles.size,6);assert.equal(task.projectIdentity.projectType,'website');assert.equal(task.validation.functionalityVerified,true);assert.equal(task.validation.evidence.categories.every(x=>x.status==='verified'),true);
 const wrong=task.actions.find(a=>a.executionEvidence?.code==='PROJECT_TOOL_INELIGIBLE'),schema=task.actions.find(a=>a.executionEvidence?.code==='PROJECT_COMMAND_SCHEMA');assert.ok(wrong);assert.ok(schema);assert.equal(wrong.success,false);assert.equal(wrong.recovery.classification,'irrelevant_route');assert.equal(schema.recovery.classification,'same_operation');assert.ok(schema.recovery.byActionId);assert.equal(task.pendingToolActions.length,0);assert.ok(task.steps.every(step=>!step.output.includes('Summarized the actual')));
 assert.equal(task.actions.find(a=>a.tool==='site_package').verified,false);assert.match(task.result,/Application behavior: verified/);assert.match(task.result,/not a production-readiness/);
 const receipts=task.evidenceReceipts;await f.restart();const loaded=(await f.api('/api/teams/'+task.id)).data.task;assert.deepEqual(loaded.projectIdentity,task.projectIdentity);assert.deepEqual(loaded.evidenceReceipts,receipts);assert.deepEqual(loaded.actions.find(a=>a.id===schema.id).recovery,schema.recovery);
 if(process.env.VANTA_DEMO_EVIDENCE)await writeFile(process.env.VANTA_DEMO_EVIDENCE,JSON.stringify({mode:'scripted role decisions; real dispatcher, Node tests, Chromium interactions and ZIP verification',task},null,2));
});

test('named-script recovery does not clear an unrelated failing command',async t=>{
 const f=await fixture(t),name='selective-recovery';await f.project(name,{'package.json':JSON.stringify({type:'module',scripts:{'test-unit':'node --test unit.test.mjs',diagnose:'node fail.mjs'}}),'unit.test.mjs':'import {test} from "node:test"; test("actual assertion",()=>{});','fail.mjs':'process.exitCode=9;'},'application');
 f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_task',{project:name,script:'node',args:['--test','unit.test.mjs']}),call('site_task',{project:name,script:'diagnose'}),call('site_task',{project:name,script:'test-unit'})]);
 const task=await f.task(name,'Execute unit tests and the diagnostic command.');assert.equal(task.status,'needs_fixes',JSON.stringify(task.validation));assert.equal(task.pendingToolActions.length,1);assert.equal(task.pendingToolActions[0].script,'diagnose');assert.equal(task.actions[0].recovery.classification,'same_operation');assert.equal(task.actions[1].recovery.status,'open');
});

test('team retains missing-input diagnostics and cannot complete after help instead of the requested run',pythonOptions,async t=>{
  const f=await fixture(t),folder=await f.project('input-blocked',{'main.py':main});
  f.setPlan((role,results)=>role!=='Coding agent'?[]:results.length===0?[call('site_task',{project:'input-blocked',script:'run'})]:results.length===1?[call('site_task',{project:'input-blocked',script:'run',args:['--help']})]:[]);
  const task=await f.task('input-blocked','Inspect the safe Python fixture and run it with the required input.');
  assert.equal(task.status,'needs_fixes');assert.equal(task.validation.passed,false);assert.equal(task.validation.functionalityVerified,false);
  assert.equal(task.pendingToolActions.length,1);const pending=task.pendingToolActions[0];
  assert.equal(pending.status,'needs_input');assert.equal(pending.launched,false);assert.match(JSON.stringify(pending.requiredArguments),/--site/);assert.match(pending.guidance,/args/);
  assert.match(task.validation.failures.join('\n'),/Unresolved site_task/);
  assert.equal(task.actions[1].informational,true);assert.equal(await lstat(path.join(folder,'ran.txt')).catch(()=>null),null);
});

test('all six roles inspect archives while execution roles package; a failed package remains an actual blocker',async t=>{
 const f=await fixture(t);await f.project('archive-team',{'main.js':'console.log("fixture");\n','already.zip':'existing artifact'},'application');const roles=new Set();
 f.setPlan((role,results,payload)=>{roles.add(role);assert.ok(payload.tools.some(item=>item.function.name==='site_archive_list'),role+' missing archive inspection');const inspection=['Orchestrator','Researcher','Review agent'].includes(role);for(const name of ['site_task','site_package'])assert.equal(payload.tools.some(item=>item.function.name===name),!inspection,role+' capability '+name);return role==='Coding agent'&&!results.length?[call('site_package',{project:'archive-team',file:'already.zip'})]:[];});
 const task=await f.task('archive-team','Inspect the existing project and package its source as a local ZIP.',true,'full');assert.equal(roles.size,6);assert.equal(task.status,'needs_fixes');assert.ok(task.pendingToolActions.some(action=>action.tool==='site_package'));assert.equal(await readFile(path.join(f.root,'projects/archive-team/already.zip'),'utf8'),'existing artifact');
});

test('a real successful same-command run with supplied input resolves the historical team blocker',pythonOptions,async t=>{
  const f=await fixture(t),folder=await f.project('input-fixed',{'main.py':main});
  f.setPlan((role,results)=>role!=='Coding agent'?[]:results.length===0?[call('site_task',{project:'input-fixed',script:'run'})]:results.length===1?[call('site_task',{project:'input-fixed',script:'run',args:['--site','selected.json']})]:[]);
  const task=await f.task('input-fixed','Run the safe Python fixture using the selected.json argument.');
  assert.equal(task.status,'completed');assert.equal(task.validation.passed,true);assert.deepEqual(task.pendingToolActions,[]);
  assert.equal(task.actions[0].success,false);assert.equal(task.actions[0].status,'needs_input');assert.equal(task.actions[1].success,true);assert.equal(task.actions[1].launched,true);
  assert.equal(await readFile(path.join(folder,'ran.txt'),'utf8'),'selected.json');assert.equal(task.projectAuditVersion,2);assert.equal(task.validation.functionalityVerified,false);assert.equal(task.actions[0].recovery.classification,'supplied_required_input');assert.match(task.validation.evidence.sourceRevision,/^[a-f0-9]{64}$/);
});

test('a blocked patch remains incomplete after an unrelated write and resolves only on the same file',pythonOptions,async t=>{
  const f=await fixture(t);await f.project('patch-blocked',{'main.py':'print("original")\n'});
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_patch',{project:'patch-blocked',file:'main.py',search:'nonexistent text',replacement:'changed'}),call('site_write',{project:'patch-blocked',file:'README.md',content:'An unrelated file was saved.'})]);
  const blocked=await f.task('patch-blocked','Repair the source patch.');assert.equal(blocked.status,'needs_fixes');assert.equal(blocked.pendingToolActions[0].status,'needs_context');assert.match(blocked.pendingToolActions[0].detail,/No edit|Search|match|text/i);
  await f.project('patch-fixed',{'main.py':'print("original")\n'});
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_patch',{project:'patch-fixed',file:'main.py',search:'nonexistent text',replacement:'changed'}),call('site_patch',{project:'patch-fixed',file:'main.py',search:'print("original")',replacement:'print("corrected")'})]);
  const fixed=await f.task('patch-fixed','Repair the source patch.');assert.equal(fixed.status,'completed');assert.deepEqual(fixed.pendingToolActions,[]);assert.equal(fixed.actions[0].success,false);assert.equal(fixed.actions[1].patched,true);
});

test('invalid Python API edits keep their diagnostics and cannot complete a team without correction',pythonOptions,async t=>{
  const f=await fixture(t),folder=await f.project('edit-blocked',{'main.py':'print("valid")\n'});
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_write',{project:'edit-blocked',file:'main.py',content:'from playwright.sync_api import Playwright\npw=Playwright().start()\n'})]);
  const task=await f.task('edit-blocked','Improve the Python browser entry.');
  assert.equal(task.status,'needs_fixes');assert.equal(task.pendingToolActions[0].status,'needs_correction');assert.match(task.pendingToolActions[0].diagnostics,/impl_obj|sync_playwright/);assert.match(task.pendingToolActions[0].guidance,/correct/i);assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),'print("valid")\n');
});

test('final automated test evidence resolves an earlier failed test command after an actual source repair',pythonOptions,async t=>{
  const f=await fixture(t);await f.project('test-fixed',{'main.py':'pass\n','test_app.py':'import unittest\nclass T(unittest.TestCase):\n def test_result(self): self.assertEqual(1,2)\n'});
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_task',{project:'test-fixed',script:'test'}),call('site_write',{project:'test-fixed',file:'test_app.py',content:'import unittest\nclass T(unittest.TestCase):\n def test_result(self): self.assertEqual(1+1,2)\n'})]);
  const task=await f.task('test-fixed','Repair the local calculation and run tests.');assert.equal(task.status,'completed');assert.deepEqual(task.pendingToolActions,[]);assert.equal(task.actions[0].success,false);assert.match(task.validation.checks.join('\n'),/Python test: passed/);
});

test('a browser failure retains its snapshot and a successful inspection does not resolve the incomplete click',async t=>{
  const f=await fixture(t,{browser:true});await f.project('browser-blocked',{'index.html':'<!doctype html><h1>Fixture</h1>'},'website');
  f.setPlan((role,results)=>role!=='Coding agent'?[]:results.length===0?[call('browser_automate',{url:'http://127.0.0.1:12345/fixture',steps:[{kind:'click',selector:'#missing'}]})]:results.length===1?[call('browser_automate',{browserSessionId:results[0].value.browserSessionId,steps:[]})]:[]);
  const session=(await f.api('/api/sessions',{model:'qwen3:14b'})).data.session;
  const response=await f.api('/api/sessions/'+session.id+'/messages',{content:'Build and improve the existing website project browser-blocked with its browser controls.',model:'qwen3:14b',agent:true,computer:true,run:false,web:false,cloudMode:'local'});
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done, response.text);
  const id=done.message.team?.id;assert.ok(id,JSON.stringify(done.message));
  const task=(await f.api('/api/teams/'+id)).data.task;assert.equal(task.status,'needs_fixes');
  const pending=task.pendingToolActions.find(action=>action.tool==='browser_automate');assert.ok(pending,JSON.stringify(task.actions));assert.equal(pending.failedStep.code,'missing_target');assert.ok(pending.screenshotUrl);assert.ok(pending.snapshotId);assert.equal(pending.controls[0].id,'save');assert.equal(task.actions.filter(action=>action.tool==='browser_automate').length,2);
});

test('corrected browser interactions resolve only after all matching remaining steps actually complete across calls',async t=>{
  const f=await fixture(t,{browser:true});await f.project('browser-fixed',{'index.html':'<!doctype html><h1>Fixture</h1>'},'website');
  f.setPlan((role,results)=>role!=='Coding agent'?[]:results.length===0?[call('site_patch',{project:'browser-fixed',file:'index.html',search:'Fixture',replacement:'Repaired fixture'}),call('browser_automate',{url:'http://127.0.0.1:12345/fixture',steps:[]})]:results.length===2?[call('browser_automate',{browserSessionId:results.at(-1).value.browserSessionId,steps:[{kind:'click',selector:'#save'},{kind:'click',selector:'#finish'}]})]:results.length===3?[call('browser_automate',{browserSessionId:results.at(-1).value.browserSessionId,steps:[{kind:'click',ref:results.at(-1).value.controls[0].ref}]})]:results.length===4?[call('browser_automate',{browserSessionId:results.at(-1).value.browserSessionId,steps:[{kind:'click',ref:results.at(-1).value.controls[1].ref}]})]:[]);
  const session=(await f.api('/api/sessions',{model:'qwen3:14b'})).data.session;
  const response=await f.api('/api/sessions/'+session.id+'/messages',{content:'Build and improve the existing website project browser-fixed with its browser controls.',model:'qwen3:14b',agent:true,computer:true,run:false,web:false,cloudMode:'local'});
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done'),id=done?.message.team?.id;assert.ok(id,response.text);
  const task=(await f.api('/api/teams/'+id)).data.task;assert.equal(task.status,'completed',JSON.stringify(task.validation));assert.deepEqual(task.pendingToolActions,[]);
  const actions=task.actions.filter(action=>action.tool==='browser_automate');assert.equal(actions.length,4);assert.equal(actions[1].success,false);assert.equal(actions[2].steps[0].status,'completed');assert.equal(actions[3].steps[0].status,'completed');
});

test('a team resolves screenshot-only failure with a same-document observation and never replays the completed click',async t=>{
  const f=await fixture(t,{browser:true,browserScreenshotRecovery:true});await f.project('browser-capture-fixed',{'index.html':'<!doctype html><h1>Fixture</h1>'},'website');
  f.setPlan((role,results)=>role!=='Coding agent'?[]:results.length===0?[call('site_patch',{project:'browser-capture-fixed',file:'index.html',search:'Fixture',replacement:'Repaired fixture'}),call('browser_automate',{url:'http://127.0.0.1:12345/fixture',steps:[{kind:'click',selector:'#save'}]})]:results.length===2?[call('browser_automate',{browserSessionId:results.at(-1).value.browserSessionId,steps:[]})]:[]);
  const session=(await f.api('/api/sessions',{model:'qwen3:14b'})).data.session;
  const response=await f.api('/api/sessions/'+session.id+'/messages',{content:'Build and improve the existing website project browser-capture-fixed with its browser controls.',model:'qwen3:14b',agent:true,computer:true,run:false,web:false,cloudMode:'local'});
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done'),id=done?.message.team?.id;assert.ok(id,response.text);
  const task=(await f.api('/api/teams/'+id)).data.task;assert.equal(task.status,'completed',JSON.stringify(task.validation));assert.equal(task.validation.passed,true);assert.deepEqual(task.pendingToolActions,[]);
  const actions=task.actions.filter(action=>action.tool==='browser_automate');assert.equal(actions.length,2);assert.equal(actions[0].status,'needs_snapshot');assert.equal(actions[0].screenshotCaptured,false);assert.equal(actions[0].screenshotUrl,null);assert.equal(actions[0].snapshotId,null);assert.equal(actions[0].completedSteps,1);assert.deepEqual(actions[0].steps,[{index:0,kind:'click',status:'completed'}]);
  assert.equal(actions[1].success,true);assert.equal(actions[1].screenshotCaptured,true);assert.ok(actions[1].snapshotId);assert.equal(actions[1].documentId,actions[0].documentId);assert.equal(actions[1].browserSessionId,actions[0].browserSessionId);assert.deepEqual(actions[1].steps,[]);
  const effects=(await readFile(path.join(f.root,'browser-effects.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert.deepEqual(effects,[{kind:'click',selector:'#save'}]);
});

test('screenshot-only recovery requires complete input evidence and a captured observation of the same document',async()=>{
  const source=await readFile(path.join(sourceRoot,'server.mjs'),'utf8'),start=source.indexOf('function sameTeamBrowserStep('),end=source.indexOf('function unresolvedTeamActions(',start);assert.ok(start>=0&&end>start,'The current team recovery functions must be present.');
  const recovered=new Function(source.slice(start,end)+'\nreturn teamBrowserRecoveryCompleted;')();
  const requested={kind:'click',target:{selector:'#save'}},completed={index:0,kind:'click',status:'completed'};
  const failure={tool:'browser_automate',project:'fixture',url:'http://127.0.0.1/fixture',browserSessionId:'session1',documentId:'doc1',status:'needs_snapshot',success:false,recoverable:true,screenshotCaptured:false,requestedSteps:[requested],steps:[completed],completedSteps:1};
  const fresh={tool:'browser_automate',project:'fixture',url:failure.url,browserSessionId:'session1',documentId:'doc1',status:'completed',success:true,recoverable:false,screenshotCaptured:true,snapshotId:'fresh-image',requestedSteps:[],steps:[],completedSteps:0};
  assert.equal(recovered(failure,[fresh]),true);
  assert.equal(recovered({...failure,requestedSteps:[],steps:[],completedSteps:0},[fresh]),true,'An observation-only capture failure can be resolved without inventing input.');
  for(const [name,changed]of [['different project',{project:'other'}],['different session',{browserSessionId:'session2'}],['different document',{documentId:'doc2'}],['different URL',{url:'http://127.0.0.1/other'}],['no captured image',{screenshotCaptured:false}],['no snapshot receipt',{snapshotId:null}],['recoverable outcome',{recoverable:true}],['failed outcome',{success:false}]])assert.equal(recovered(failure,[{...fresh,...changed}]),false,name);
  for(const [name,changed]of [['incomplete inputs',{requestedSteps:[requested,{kind:'click',target:{selector:'#finish'}}]}],['missing completion evidence',{steps:[]}],['uncertain input',{steps:[{...completed,status:'uncertain'}],failedStep:{index:0,actionMayHaveOccurred:true}}],['reported input failure',{failedStep:{index:0,actionMayHaveOccurred:false}}],['non-completed extra step',{steps:[completed,{index:1,kind:'click',status:'not_performed'}]}]])assert.equal(recovered({...failure,...changed},[fresh]),false,name);
});

test('a failed required site_check blocks team completion until the full check is actually rerun successfully',async t=>{
  const f=await fixture(t,{browser:true});await f.project('sitecheck-blocked',{'index.html':'<!doctype html><h1>Fixture</h1>'},'website');
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_check',{project:'sitecheck-blocked'})]);
  const blocked=await f.task('sitecheck-blocked','Inspect the website with the required browser check.',false);
  assert.equal(blocked.status,'needs_fixes');assert.equal(blocked.validation.passed,false);assert.match(blocked.result,/^Workflow incomplete/);
  const pending=blocked.pendingToolActions[0];assert.equal(pending.tool,'site_check');assert.equal(pending.status,'incomplete');assert.ok(pending.requiredUnavailable.length);assert.match(pending.skipped.join('\n'),/Fixture browser executable is unavailable/);
  await f.project('sitecheck-fixed',{'index.html':'<!doctype html><h1>Fixture</h1>'},'website');
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('site_check',{project:'sitecheck-fixed'}),call('site_write',{project:'sitecheck-fixed',file:'browser-ready.txt',content:'Fixture runtime is ready.'}),call('site_check',{project:'sitecheck-fixed'})]);
  const fixed=await f.task('sitecheck-fixed','Inspect the website with the repaired browser runtime.',false);
  assert.equal(fixed.status,'completed',JSON.stringify(fixed.validation));assert.deepEqual(fixed.pendingToolActions,[]);assert.equal(fixed.actions[0].success,false);assert.equal(fixed.actions[2].passed,true);assert.deepEqual(fixed.actions[2].requiredUnavailable,[]);
});

test('saved historical completion is audited once without rerunning tools or rewriting deployed history',async t=>{
  const seed=(overrides={})=>({id:randomUUID(),type:'project',project:'legacy-fixture',objective:'Historical project work.',model:'qwen3:14b',web:false,run:false,vision:false,status:'completed',createdAt:'2026-10-01T00:00:00.000Z',updatedAt:'2026-10-01T00:00:00.000Z',currentRole:null,events:[],actions:[],steps:[],validation:{passed:true,checks:['main.py: syntax OK'],failures:[],skipped:[]},result:'Original historical model summary.',...overrides});
  const input=seed({actions:[{tool:'site_task',project:'legacy-fixture',script:'run',status:'needs_input',recoverable:true,success:false,detail:'--site is required.'},{tool:'site_task',project:'legacy-fixture',script:'run',success:true,exitCode:0}]});
  const repaired=seed({actions:[{tool:'site_patch',project:'legacy-fixture',file:'main.py',status:'needs_context',recoverable:true,success:false,detail:'Search text was stale.'},{tool:'site_write',project:'legacy-fixture',file:'main.py',success:true}]});
  const deployed=seed({type:'self-improve',status:'applied',update:{state:'source_applied',direction:'apply',mode:'source'},actions:[{tool:'site_task',project:'legacy-fixture',script:'start',status:'needs_setup',recoverable:true,success:false,detail:'Browser is unavailable.'}]});
  const unknown=seed({actions:undefined,validation:{passed:true,checks:[],failures:[],skipped:[]}});
  const approval=seed({type:'self-improve',status:'awaiting_approval',actions:[{tool:'site_write',project:'legacy-fixture',file:'server.mjs',status:'needs_correction',recoverable:true,success:false,detail:'Syntax error in proposed edit.'}]});
  const f=await fixture(t,{seedTasks:[input,repaired,deployed,unknown,approval]});
  const loaded=async task=>(await f.api('/api/teams/'+task.id)).data.task;
  const corrected=await loaded(input);assert.equal(corrected.status,'needs_fixes');assert.equal(corrected.completionAuditVersion,1);assert.equal(corrected.validation.passed,false);assert.equal(corrected.pendingToolActions.length,1);assert.match(corrected.completionAudit.missingEvidence.join('\n'),/required-argument/);assert.equal(corrected.completionAudit.originalResult,input.result);assert.ok(corrected.result.endsWith(input.result));assert.match(corrected.result,/^Historical completion corrected/);
  const fixed=await loaded(repaired);assert.equal(fixed.status,'completed');assert.deepEqual(fixed.pendingToolActions,[]);assert.equal(fixed.result,repaired.result);assert.equal(fixed.validation.functionalityVerified,false);
  const installed=await loaded(deployed);assert.equal(installed.status,'applied');const {runningBuildId,...installedUpdate}=installed.update;assert.equal(typeof runningBuildId,'string');assert.ok(runningBuildId);assert.deepEqual(installedUpdate,deployed.update);assert.equal(installed.completionAudit.deploymentPreserved,true);assert.equal(installed.validation.passed,false);assert.match(installed.result,/^Historical verification requires review/);
  const unverified=await loaded(unknown);assert.equal(unverified.status,'completed');assert.equal(unverified.result,unknown.result);assert.equal(unverified.validation.scope,'historical_evidence_unverified');assert.ok(unverified.completionAudit.reviewRequired);
  const blockedApproval=await loaded(approval);assert.equal(blockedApproval.status,'needs_fixes');assert.equal(blockedApproval.validation.passed,false);
  assert.equal(f.requests.length,0,'Historical migration never asks a model or runs task tools');
  const persisted=JSON.parse(await readFile(path.join(f.root,'data/agent-teams.json'),'utf8'));assert.equal(persisted.tasks.find(task=>task.id===input.id).completionAuditVersion,1);assert.deepEqual(persisted.tasks.find(task=>task.id===deployed.id).update,deployed.update,'Runtime response metadata must not rewrite the stored deployment history.');
  await f.restart();const again=await loaded(input);assert.equal(again.result,corrected.result);assert.deepEqual(again.events,corrected.events);assert.equal(again.completionAudit.auditedAt,corrected.completionAudit.auditedAt);assert.equal(f.requests.length,0);
});

test('failed Computer Python execution cannot be cleared by another snippet and resolves only after the same operation succeeds',pythonOptions,async t=>{
  const f=await fixture(t);await f.project('python-blocked',{'main.py':'pass\n'});
  const source='from pathlib import Path\nassert Path("ready.txt").exists(), "required local fixture is missing"\nprint("verified local prerequisite")\n';
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('python_run',{code:source}),call('python_run',{code:'print("unrelated success")\n'})]);
  async function chat(project){const session=(await f.api('/api/sessions',{model:'qwen3:14b'})).data.session;const response=await f.api('/api/sessions/'+session.id+'/messages',{content:'Build and improve the existing Python project '+project+' and check the local prerequisite.',model:'qwen3:14b',agent:true,computer:true,run:true,web:false,cloudMode:'local'});const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done?.message.team?.id,response.text);return (await f.api('/api/teams/'+done.message.team.id)).data.task;}
  const blocked=await chat('python-blocked');assert.equal(blocked.status,'needs_fixes');const pending=blocked.pendingToolActions.find(action=>action.tool==='python_run');assert.ok(pending);assert.equal(pending.exitCode,1);assert.match(pending.diagnostics,/required local fixture is missing/);assert.match(pending.codeSha256,/^[a-f0-9]{64}$/);assert.equal(pending.workspaceIntent,'project:python-blocked');assert.ok(!JSON.stringify(pending).includes(source),'Full source is not duplicated in persisted action metadata');
  await f.project('python-fixed',{'main.py':'pass\n'});
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('python_run',{code:source}),call('site_write',{project:'python-fixed',file:'ready.txt',content:'ready'}),call('python_run',{code:source})]);
  const fixed=await chat('python-fixed');assert.equal(fixed.status,'completed',JSON.stringify(fixed.validation));assert.deepEqual(fixed.pendingToolActions,[]);assert.equal(fixed.actions[0].success,false);assert.equal(fixed.actions[2].success,true);assert.equal(fixed.actions[0].codeSha256,fixed.actions[2].codeSha256);
});

test('an outer Python success with a failed child blocks six-role completion',pythonOptions,async t=>{
  const f=await fixture(t);await f.project('child-failure',{'main.py':'pass\n'});
  const source='import subprocess, sys\nsubprocess.run([sys.executable,"-c","raise SystemExit(7)"])\nprint("VALIDATED")\n';
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('python_run',{code:source})]);
  const session=(await f.api('/api/sessions',{model:'qwen3:14b'})).data.session;
  const response=await f.api('/api/sessions/'+session.id+'/messages',{content:'Build and improve the existing Python project child-failure and run its check.',model:'qwen3:14b',agent:true,computer:true,run:true,web:false,cloudMode:'local'});
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done?.message.team?.id);
  const task=(await f.api('/api/teams/'+done.message.team.id)).data.task;
  assert.equal(task.status,'needs_fixes');assert.equal(task.validation.passed,false);
  const action=task.actions.find(a=>a.tool==='python_run');assert.equal(action.success,false);assert.equal(action.exitCode,0);assert.equal(action.childProcesses[0].exitCode,7);assert.equal(action.code,'PYTHON_SUBPROCESS_FAILED');assert.ok(task.pendingToolActions.some(a=>a.tool==='python_run'));
});

test('a checked negative-test contract does not create a false six-role blocker',pythonOptions,async t=>{
  const f=await fixture(t);await f.project('negative-contract',{'main.py':'pass\n'});
  const source='from vanta_process import run\nimport sys\nr=run([sys.executable,"-c","raise SystemExit(7)"],expected_exit_codes=[7],expected_exit_reason="Negative fixture rejects invalid input with exit 7")\nassert r.returncode == 7\n';
  f.setPlan((role,results)=>role!=='Coding agent'||results.length?[]:[call('python_run',{code:source})]);
  const session=(await f.api('/api/sessions',{model:'qwen3:14b'})).data.session;
  const response=await f.api('/api/sessions/'+session.id+'/messages',{content:'Build and improve the existing Python project negative-contract and verify its negative test.',model:'qwen3:14b',agent:true,computer:true,run:true,web:false,cloudMode:'local'});
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done?.message.team?.id);
  const task=(await f.api('/api/teams/'+done.message.team.id)).data.task;
  assert.deepEqual(task.pendingToolActions,[]);assert.equal(task.status,'needs_fixes');
  assert.deepEqual(task.validation.failures,['No requested implementation changes were produced. A starter project or written plan alone is not a completed implementation.'],'Passing a negative exit assertion must not claim unimplemented application work is complete');
  const action=task.actions.find(a=>a.tool==='python_run');assert.equal(action.success,true);assert.equal(action.childProcesses[0].exitCode,7);assert.equal(action.expectedNonzeroChildCount,1);assert.equal(action.childFailureCount,0);assert.equal(action.taskVerified,false);
});

test('a managed application that crashes after the initial running probe blocks final team completion',pythonOptions,async t=>{
  const f=await fixture(t);await f.project('late-crash',{'main.py':'import time\ntime.sleep(2.7)\nraise RuntimeError("controlled late crash")\n'});
  f.setPlan(async(role,results)=>{if(role==='Testing agent')await wait(1600);return role==='Coding agent'&&!results.length?[call('site_task',{project:'late-crash',script:'start'})]:[];});
  const task=await f.task('late-crash','Start the local Python fixture and inspect its runtime state.');assert.equal(task.status,'needs_fixes');assert.equal(task.validation.passed,false);
  const action=task.actions.find(action=>action.tool==='site_task');assert.equal(action.launched,true);assert.equal(action.status,'failed');assert.equal(action.running,false);assert.equal(action.exitCode,1);assert.match(action.diagnostics,/controlled late crash/);assert.ok(action.startedAt);
  assert.ok(task.pendingToolActions.some(pending=>pending.tool==='site_task'&&pending.script==='start'));assert.match(task.result,/^Workflow incomplete/);
});

test('planner requirements persist and final execution verifies their exact contract',async t=>{
 const f=await fixture(t);await f.project('requirement-fixture',{'saved.json':'{"value":1}'},'application');
 const objective='Change the saved value to seven and verify the saved file.';
 const contract={schema:1,kind:'files',steps:[{action:'file',file:'saved.json',json:true,field:['value'],equals:7}]};
 f.setPlan((role,results,payload)=>{assert.ok(payload.tools.some(item=>item.function.name==='task_requirements'));if(results.length)return [];if(role==='Orchestrator')return [call('task_requirements',{requirements:[{id:'saved-seven',description:'Saved value is seven',quote:'saved value to seven',contract}]})];if(role==='Coding agent')return [call('site_write',{project:'requirement-fixture',file:'saved.json',content:'{"value":7}'})];if(role==='Testing agent'){const schema=payload.tools.find(item=>item.function.name==='site_behavior_test');assert.deepEqual(schema.function.parameters.properties.requirementId.enum,['saved-seven']);return [call('site_behavior_test',{project:'requirement-fixture',requirementId:'saved-seven'})];}return [];});
 const task=await f.task('requirement-fixture',objective);assert.equal(task.status,'completed',JSON.stringify(task.validation));assert.equal(task.requirements[0].source,'planner');assert.equal(task.validation.evidence.requirements[0].status,'verified');assert.equal(task.validation.evidence.requirements[0].receiptIds.length,1);
 await f.restart();const reloaded=(await f.api('/api/teams/'+task.id)).data.task;assert.deepEqual(reloaded.requirements,task.requirements);assert.deepEqual(reloaded.validation.evidence.requirements,task.validation.evidence.requirements);
});
