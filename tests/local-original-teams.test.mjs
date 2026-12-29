import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm,realpath} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent=path.join(os.tmpdir(),'vanta-original-team-tests');
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];

for(const team of [false,true])test('change report API records '+(team?'six-role':'direct chat')+' edits from actual before/after contents',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:input=>freshFixtureEdit(input,input.role)||{calls:[],content:input.role+': recorded edit.'}});
 for(const asset of ['change-reports.js','change-reports.css']){const response=await f.api('/'+asset);assert.equal(response.status,200,response.text);assert.equal(response.text,await readFile(path.join(sourceRoot,'public',asset),'utf8'));}
 let owner;
 if(team){const task=await createOriginalTask(f);for(let i=0;i<100;i++){owner=(await f.api('/api/teams/'+task.id)).data.task;if(owner.changeReport?.status==='complete')break;await pause(30);}}
 else{const session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session;owner=(await chat(f,session.id,'Add one source comment to the selected file.',{systemInstructions:'Use a single agent for this request.'})).message;}
 assert.deepEqual(f.mockErrors,[]);assert.ok(owner.changeReport?.id,JSON.stringify(owner));assert.equal(owner.changeReport.status,'complete');
 const response=await f.api('/api/change-reports/'+owner.changeReport.id);assert.equal(response.status,200,response.text);const report=response.data;assert.equal(report.changes.length,1);assert.equal(report.changes[0].path,f.original);assert.equal(report.changes[0].status,'modified');assert.ok(report.added>0);assert.equal(report.before,undefined);assert.equal(report.evidence.taskError,null);
 const saved=JSON.parse(await readFile(path.join(f.root,'data/change-reports',report.id+'.json'),'utf8'));assert.equal(saved.before.files[f.original].text,'export const original = true;\n');
});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function port(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const value=server.address().port;await new Promise(resolve=>server.close(resolve));return value;}
function fixtureCleanupTarget(full){
  assert.equal(path.dirname(path.resolve(full)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());
  assert.match(path.basename(full),/^vanta-original-team-[A-Za-z0-9]+$/);
  return full;
}
async function fixture(t,{folder=false,originalName='main.js',originalContent='export const original = true;\n',modelPlan,metadataPlan,initialMessages=[]}={}){
  assert.equal(path.basename(originalName),originalName,'Fixture originals must use a literal basename');
  assert.ok(originalName&&!['.','..'].includes(originalName)&&!/[\\/\x00-\x1f]/.test(originalName),'Fixture original names cannot leave their isolated directory');
  assert.ok(modelPlan===undefined||typeof modelPlan==='function','Fixture model plans must be explicit functions');
  await mkdir(temporaryParent,{recursive:true});
  const fixtureRoot=await mkdtemp(path.join(temporaryParent,'vanta-original-team-'));
  const root=path.join(fixtureRoot,'app'),external=path.join(fixtureRoot,'user-originals');
  await mkdir(root);await mkdir(external);
  const packaged=process.env.VANTA_TEST_EXE;
  if(!packaged){
    for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
    for(const directory of ['tools','public'])await cp(path.join(sourceRoot,directory),path.join(root,directory),{recursive:true});
  }
  const original=path.join(external,originalName);await writeFile(original,originalContent);
  const initialSession=initialMessages.length?randomUUID():null;
  if(initialSession){const now=new Date().toISOString();await mkdir(path.join(root,'data'),{recursive:true});await writeFile(path.join(root,'data/sessions.json'),JSON.stringify({sessions:[{id:initialSession,title:'Legacy original-scope fixture',model:'qwen3:14b',createdAt:now,updatedAt:now,messages:initialMessages.map(message=>({id:randomUUID(),createdAt:now,...message}))}]}));}
  let selected,metadataCalls=0;const seen=[],mockErrors=[];
  const mock=http.createServer(async(req,res)=>{
    try{
    if(req.url==='/api/tags'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));}
    if(req.url==='/api/ps'){res.setHeader('content-type','application/json');return res.end('{"models":[]}');}
    if(req.url==='/api/show'&&metadataPlan){const result=await metadataPlan(++metadataCalls);res.statusCode=result.status;res.setHeader('content-type','application/json');return res.end(JSON.stringify(result.body));}
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    let raw='';for await(const part of req)raw+=part;const payload=JSON.parse(raw);
    const system=payload.messages.find(item=>item.role==='system')?.content||'';
    const role=roles.find(name=>system.includes(`Your role is ${name}.`))||'Direct';seen.push({role,payload});
    const messages=payload.messages.filter(item=>item.role==='tool');
    let calls=[],content;
    if(modelPlan){
      const planned=await modelPlan({role,payload,messages,selected,folder,originalName});
      assert.ok(planned&&typeof planned==='object'&&Array.isArray(planned.calls),'Fixture model plan must return a calls array');
      calls=planned.calls;content=planned.content;
    }else if(role==='Researcher'&&messages.length===0){
      calls=[{function:{name:'local_file_inspect',arguments:{id:selected.id,...(folder?{file:'main.js'}:{})}}}];
    }else if(role==='Coding agent'&&messages.length===0){
      calls=[{function:{name:'local_file_open',arguments:{id:selected.id,...(folder?{file:'main.js'}:{})}}}];
    }else if(role==='Coding agent'&&messages.length===1){
      const read=JSON.parse(messages[0].content);assert.equal(read.success,true,JSON.stringify(read));
      calls=[{function:{name:'local_file_write',arguments:{id:selected.id,...(folder?{file:'main.js'}:{}),content:read.content+'export const implemented = true;\n',expectedSha256:read.sha256}}}];
    }
    res.setHeader('content-type','application/x-ndjson');
    res.write(JSON.stringify({message:{role:'assistant',content:content??(calls.length?'':`${role}: completed based on recorded actions.`),...(calls.length?{tool_calls:calls}:{})},done:false})+'\n');
    res.end(JSON.stringify({done:true,prompt_eval_count:20,eval_count:10,eval_duration:1000000,total_duration:2000000})+'\n');
    }catch(error){mockErrors.push(String(error?.stack||error));res.statusCode=500;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:'Isolated fixture model plan failed.'}));}
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${await port()}`;
  const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,OPENAI_API_KEY:'',PORT:new URL(base).port,OLLAMA_BASE:`http://127.0.0.1:${mock.address().port}`,OPEN_BROWSER:'0'};
  for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[key];
  if(packaged)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
  const app=spawn(packaged||process.execPath,packaged?[]:[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,env,stdio:['ignore','pipe','pipe']});
  let logs='';app.stdout.on('data',data=>logs+=data);app.stderr.on('data',data=>logs+=data);
  const closed=new Promise(resolve=>app.once('close',resolve));
  async function waitForClose(milliseconds){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,milliseconds))]);}finally{clearTimeout(timer);}}
  t.after(async()=>{
    if(app.exitCode===null&&app.signalCode===null){
      try{
        const instance=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));
        await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});
      }catch{}
      await waitForClose(3500);
      if(app.exitCode===null&&app.signalCode===null){
        if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(app.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});
        else app.kill('SIGTERM');
        await waitForClose(3000);
      }
    }
    mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
    assert.ok(app.exitCode!==null||app.signalCode!==null,'Fixture server must exit before cleanup');
    await rm(fixtureCleanupTarget(fixtureRoot),{recursive:true,force:true,maxRetries:8,retryDelay:100});
  });
  // These legacy regressions exercise the explicit full-role compatibility mode.
  async function api(route,method='GET',body){if(method==='POST'&&body&&(route==='/api/teams'||route.endsWith('/messages')))body={workflowMode:'full',...body};const res=await fetch(base+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await res.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:res.status,data,text};}
  const startupDeadline=Date.now()+(packaged?120000:10000);
  for(;;){
    if(app.exitCode!==null)throw Error(logs);
    try{if((await api('/api/teams')).status===200)break;}catch{}
    if(Date.now()>=startupDeadline)throw Error('Fixture startup timed out: '+logs);await pause(40);
  }
  if(process.env.VANTA_TEST_BUILD_ID){const instance=await api('/api/instance');assert.equal(instance.status,200,instance.text);assert.equal(instance.data.buildId,process.env.VANTA_TEST_BUILD_ID,'The team fixture must execute the expected packaged build.');}
  const selection=await api('/api/local-files/select','POST',{paths:[folder?external:original]});
  assert.equal(selection.status,200,selection.text);selected=selection.data.items[0];assert.ok(selected?.id,selection.text);
  const options={model:'qwen3:14b',computer:true,run:false,web:false,publish:false,cloudMode:'local',localFiles:[selected.id],profile:'balanced',options:{num_ctx:4096,think:false}};
  async function task(id){for(let index=0;index<250;index++){const response=await api('/api/teams/'+id);assert.equal(response.status,200,response.text);if(!['queued','running'].includes(response.data.task.status))return response.data.task;await pause(40);}throw Error('Local team did not finish: '+logs);}
  return {root,external,original,selected,seen,mockErrors,options,api,task,initialSession,metadataCalls:()=>metadataCalls,logs:()=>logs};
}

test('each team role can inspect its own inputs without inheriting another role read loop',async t=>{
 const f=await fixture(t,{modelPlan:({role,messages,selected})=>({
  calls:messages.length<2?[{function:{name:'local_file_open',arguments:{id:selected.id}}}]:[],
  content:messages.length<2?'':role+': reviewed the original source; no edit or behavior test was requested.'
 })});
 const task=await createOriginalTask(f,{objective:'Review the selected original using all six roles. Do not edit any files.',readOnly:true});
 assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error);
 for(const step of task.steps){assert.equal(step.status,'completed');assert.equal(step.calls,2);assert.notEqual(step.workProgress?.reason,'MODEL_WORK_STALLED');}
 assert.equal(task.actions.length,12);assert.ok(task.actions.every(action=>action.success&&action.kind==='read'));
 assert.equal(await readFile(f.original,'utf8'),'export const original = true;\n');
});

test('repeated successful research reads hand off and the next agent makes a verified original edit',async t=>{
 let researchCalls=0;
 const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected,payload})=>{
  const open={function:{name:'local_file_open',arguments:{id:selected.id,file:'main.js'}}};
  if(role==='Researcher'){researchCalls++;assert.ok(researchCalls<=3,'Do not ask the looping researcher for another identical tool round');return {calls:[open]};}
  if(role==='Coding agent'){
   const prompt=payload.messages.find(message=>message.role==='user').content;
   assert.match(prompt,/RESEARCH HANDOFF/);assert.match(prompt,/"taskComplete":false/);assert.match(prompt,/"file":"main.js"/);
   if(!messages.length)return {calls:[open]};
   if(messages.length===1){const value=JSON.parse(messages[0].content);assert.equal(value.content,'export const original = true;\n');return {calls:[{function:{name:'local_file_write',arguments:{id:selected.id,file:'main.js',expectedSha256:value.sha256,content:value.content+'export const implemented = true;\n'}}}]};}
  }
  return {calls:[],content:role+': report only the recorded checks and actions.'};
 }});
 const task=await createOriginalTask(f);assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error);assert.equal(researchCalls,3);
 const step=task.steps.find(item=>item.id==='researcher');assert.equal(step.handoff.code,'RESEARCH_INSPECTION_HANDOFF');assert.equal(step.workProgress.status,'handed_off');assert.equal(step.handoff.taskComplete,false);
 assert.equal(step.handoff.observedTargets.length,1);assert.equal(step.handoff.observedTargets[0].selectionId,f.selected.id);
 const checkpoint=await readFile(path.join(f.root,step.handoff.checkpointPath));assert.equal(createHash('sha256').update(checkpoint).digest('hex'),step.handoff.checkpointSha256);
 assert.equal(task.actions.filter(action=>action.agentRole==='researcher').length,3);assert.ok(task.actions.filter(action=>action.agentRole==='researcher').every(action=>action.success===true&&action.kind==='read'));
 assert.ok(task.actions.some(action=>action.tool==='local_file_write'&&action.success));assert.equal(await readFile(f.original,'utf8'),'export const original = true;\nexport const implemented = true;\n');
 assert.equal(task.validation.functionalityVerified,false,'A fixture source edit is not application feature verification');
 assert.ok(task.activity.events.some(event=>event.label==='Research observations handed to Coding agent'&&event.status==='completed'));
});

test('Researcher hands Python warm-up to Coding which observes real import diagnostics, repairs and verifies a worker',async t=>{
 let calls=0;
 const warm='import sys, os\nsys.path.insert(0, os.getcwd())\ntry:\n import worker_fixture\nexcept ModuleNotFoundError:\n print("worker unavailable")\nprint("All workers ready!")\n';
 const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected,payload})=>{
  if(role==='Researcher'){assert.equal(++calls,1,'The inspection role hands execution off without another model turn.');assert.ok(!payload.tools.some(tool=>tool.function.name==='python_run'));return {calls:[{function:{name:'python_run',arguments:{code:warm}}}]};}
  if(role==='Coding agent'){
   const prompt=payload.messages.find(item=>item.role==='user').content;assert.match(prompt,/TEAM_ROLE_HANDOFF/);assert.match(prompt,/python_run/);assert.match(prompt,/"executed":false/);
   if(!messages.length)return {calls:[{function:{name:'python_run',arguments:{code:warm}}}]};
   if(messages.length===1){const diagnostic=JSON.parse(messages[0].content);assert.equal(diagnostic.success,true);assert.ok(diagnostic.importErrors.some(item=>item.module==='worker_fixture'),'Printed readiness must retain the observed missing import.');return {calls:[{function:{name:'local_file_write',arguments:{id:selected.id,file:'worker_fixture.py',expectedSha256:null,content:'READY = True\n'}}}]};}
   if(messages.length===2){assert.equal(JSON.parse(messages[1].content).success,true,messages[1].content);return {calls:[{function:{name:'python_run',arguments:{code:'import sys, os\nsys.path.insert(0, os.getcwd())\nimport worker_fixture\nassert worker_fixture.READY is True\nprint("WORKER_CHECK_PASSED")\n'}}}]};}
   const check=JSON.parse(messages.at(-1).content);assert.equal(check.success,true);assert.match(check.stdout,/WORKER_CHECK_PASSED/);assert.ok(!check.importErrors.some(item=>item.module==='worker_fixture'));
  }
  return {calls:[],content:role+': retain actual execution receipts and verification scope.'};
 }});
 const task=await createOriginalTask(f,{objective:'Repair and verify the local worker in the selected folder.',run:true});assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));assert.equal(calls,1);
 const handoff=task.steps.find(step=>step.id==='researcher').handoff;assert.equal(handoff.code,'TEAM_ROLE_HANDOFF');assert.equal(handoff.executed,false);assert.equal(handoff.toRole,'coder');
 assert.equal(await readFile(path.join(f.external,'worker_fixture.py'),'utf8'),'READY = True\n');const attempts=task.actions.filter(action=>action.tool==='python_run'&&action.agentRole==='researcher');assert.equal(attempts.length,1);assert.equal(attempts[0].executed,false);assert.equal(attempts[0].success,false);
 assert.ok(task.actions.some(action=>action.agentRole==='coder'&&action.tool==='python_run'&&action.importErrors?.some(item=>item.module==='worker_fixture')));
 assert.ok(task.actions.some(action=>action.agentRole==='coder'&&action.tool==='python_run'&&action.exitCode===0&&action.stdout.includes('WORKER_CHECK_PASSED')));
});

test('research handoff preserves read-only scope and does not invent edits',async t=>{
 const f=await fixture(t,{modelPlan:({role,messages,selected,payload})=>{
  if(role==='Researcher')return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id}}}]};
  if(role==='Coding agent'){assert.match(payload.messages.find(message=>message.role==='user').content,/RESEARCH HANDOFF/);assert.ok(!(payload.tools||[]).some(item=>['local_file_write','local_file_patch'].includes(item.function.name)));}
  return {calls:[],content:role+': read-only findings handed off; no edits performed.'};
 }});
 const task=await createOriginalTask(f,{objective:'Review this source without modifying any files.',readOnly:true});assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error);
 assert.equal(task.steps.find(step=>step.id==='researcher').handoff.taskComplete,false);assert.ok(!task.actions.some(action=>action.kind==='write'));assert.equal(await readFile(f.original,'utf8'),'export const original = true;\n');
});

test('a coding read loop after research handoff still stops honestly without implementation',async t=>{
 const f=await fixture(t,{modelPlan:({role,selected})=>({calls:['Researcher','Coding agent'].includes(role)?[{function:{name:'local_file_open',arguments:{id:selected.id}}}]:[]})});
 const task=await createOriginalTask(f);assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'failed');assert.equal(task.errorCode,'MODEL_WORK_STALLED');assert.equal(task.steps.find(step=>step.id==='researcher').handoff.taskComplete,false);
 assert.ok(!task.actions.some(action=>action.kind==='write'));assert.equal(await readFile(f.original,'utf8'),'export const original = true;\n');
});

test('maximum default recovers unavailable metadata before a researcher exceeds the fallback window',async t=>{
 const content='Observed source evidence.\n'.repeat(5000);
 const f=await fixture(t,{folder:true,originalName:'evidence.txt',originalContent:content,metadataPlan:index=>index===1?{status:503,body:{error:'Fixture temporarily unavailable'}}:{status:200,body:{model_info:{'fixture.context_length':262144}}},modelPlan:({role,messages,selected,payload})=>{
  if(role==='Researcher'&&!messages.length)return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'evidence.txt'}}}]};
  if(role==='Researcher'){assert.equal(JSON.parse(messages[0].content).content,content,'Full source evidence must survive metadata recovery');assert.equal(payload.options.num_ctx,262144);}
  return {calls:[],content:role+': inspected the recorded source without edits.'};
 }});
 const task=await createOriginalTask(f,{objective:'Inspect and review the selected original; do not modify it.',performance_mode:'auto',options:{think:false,num_ctx:'max'},readOnly:true});
 assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error);assert.equal(task.performance.contextPreference,'max');assert.equal(task.performance.contextLimit,262144);assert.equal(task.steps.find(step=>step.id==='researcher').inferencePerformance.context,262144);
 assert.equal(task.actions.filter(action=>action.success===false).length,0);assert.equal(f.metadataCalls(),2);assert.equal(await readFile(f.original,'utf8'),content);
 assert.ok(!task.steps.some(step=>step.workProgress?.reason==='MODEL_CONTEXT_BUDGET'),'Metadata recovery must preserve the original full request without unnecessary compaction');
});

for(const team of [false,true])test((team?'planner team':'direct chat')+' discovers the exact nested source directory after a missing root path',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected})=>{
  if(role===(team?'Researcher':'Direct')){
   if(!messages.length)return {calls:[{function:{name:'local_file_list',arguments:{id:selected.id,file:'src'}}}]};
   const missing=JSON.parse(messages[0].content);assert.equal(missing.code,'LOCAL_DIRECTORY_MISSING');assert.equal(missing.success,false);assert.deepEqual(missing.directoryCandidates.map(item=>item.file),['MERGED_PROJECT/src']);
   if(messages.length===1)return {calls:[{function:missing.directoryCandidates[0].nextTool}]};
   const found=JSON.parse(messages.at(-1).content);assert.equal(found.success,true);assert.equal(found.relative,'MERGED_PROJECT/src');assert.ok(found.entries.some(entry=>entry.path==='MERGED_PROJECT/src/main.txt'));
  }
  return {calls:[],content:role+': root src was missing; the observed source directory is MERGED_PROJECT/src. No files changed.'};
 }});
 await mkdir(path.join(f.external,'MERGED_PROJECT/src'),{recursive:true});await writeFile(path.join(f.external,'MERGED_PROJECT/src/main.txt'),'Original evidence');
 let value;
 if(team)value=await createOriginalTask(f,{objective:'Review the actual selected project layout without changes.',readOnly:true});
 else{const id=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;value=(await chat(f,id,'Explain the selected folder layout.',{systemInstructions:'Use a single agent for this request.'})).message;}
 assert.deepEqual(f.mockErrors,[]);assert.equal(team?value.status:value.responseState,team?'needs_fixes':'completed');if(team)assert.ok(value.pendingToolActions.some(action=>action.code==='LOCAL_DIRECTORY_MISSING'));const failures=value.actions.filter(action=>action.success===false);assert.equal(failures.length,1);assert.equal(failures[0].code,'LOCAL_DIRECTORY_MISSING');assert.equal(failures[0].directoryCandidates[0].file,'MERGED_PROJECT/src');
 assert.ok(value.actions.some(action=>action.success&&action.relativeFile==='MERGED_PROJECT/src'));assert.ok(!(await readdir(f.external)).includes('src'));assert.equal(await readFile(path.join(f.external,'MERGED_PROJECT/src/main.txt'),'utf8'),'Original evidence');
});

async function assertOriginalTeam(task,f){
  assert.equal(task.type,'local-edit');assert.equal(task.status,'completed',JSON.stringify({events:task.events,validation:task.validation,error:task.error}));
  assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));
  assert.equal(task.localFiles[0].path,f.selected.path);
  const write=task.actions.find(action=>action.tool==='local_file_write'&&action.success);
  const original=await realpath(f.original);
  assert.ok(write,'Successful original write must be recorded');assert.equal(write.original,true);assert.equal(write.savedTo,original);assert.equal(write.file,original);assert.match(write.sha256,/^[a-f0-9]{64}$/);
  assert.equal(task.validation.passed,true);assert.equal(task.validation.functionalityVerified,false);
  assert.deepEqual(f.seen.filter(item=>item.role!=='Direct').map(item=>item.role).filter((role,index,all)=>index===0||role!==all[index-1]),roles);
  for(const call of f.seen.filter(item=>item.role!=='Direct')){
    const names=(call.payload.tools||[]).map(item=>item.function.name);
    assert.ok(!names.some(name=>name.startsWith('site_')||['file_read','file_write','file_list'].includes(name)),'Selected-original roles must not route to default projects');
    assert.ok(!names.includes('local_file_read'),'Strict text-only reader must not be advertised to the planner');
    if(call.role!=='Orchestrator'){assert.ok(names.includes('local_file_open'));assert.ok(names.includes('local_file_inspect'));assert.ok(names.includes('local_file_archive_list'));}
  }
  const research=task.actions.find(action=>action.tool==='local_file_inspect'&&action.agentRole==='researcher');assert.ok(research,'Researcher must be able to inspect the original format without Run');assert.equal(research.success,true);assert.equal(research.kind,'read');
}

test('six-role task edits selected individual original and records its Explorer target',async t=>{
  const f=await fixture(t);
  const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:'Implement the requested feature in this original file and review the change.'});
  assert.equal(created.status,201,created.text);
  const task=await f.task(created.data.task.id);await assertOriginalTeam(task,f);
  assert.match(await readFile(f.original,'utf8'),/implemented = true/);
  const projects=await readdir(path.join(f.root,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  assert.deepEqual(projects,[],'Selected original must not create a project copy');
});

test('normal chat automatically gives all six roles the selected original folder',async t=>{
  const f=await fixture(t,{folder:true});
  const session=await f.api('/api/sessions','POST',{model:'qwen3:14b'});assert.equal(session.status,201,session.text);
  const response=await f.api(`/api/sessions/${session.data.session.id}/messages`,'POST',{...f.options,agent:true,content:'Implement a complete new feature in the selected original folder on my PC, with a plan, testing, and a code review.'});
  assert.equal(response.status,200,response.text);
  const events=response.text.split('\n').filter(Boolean).map(line=>JSON.parse(line));const done=events.findLast(item=>item.type==='done');
  assert.ok(done,'Chat must complete authoritatively');assert.ok(done.message.team,'Chat must retain team results');
  const task=await f.task(done.message.team.id);await assertOriginalTeam(task,f);
  assert.match(await readFile(f.original,'utf8'),/implemented = true/);
  assert.match(done.message.content,/Original files:/);assert.ok(!done.message.content.includes('Project: projects/local-'));
  const projects=await readdir(path.join(f.root,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;});assert.deepEqual(projects,[]);
});

const handoffObjective='Implement a small verified source change in the selected original program, preserving existing behavior, with independent testing and review.';

for(const team of [false,true])test((team?'planner team':'direct chat')+' stops an unchanged credential denial after one corrective replan',async t=>{
 let attempts=0;
 const f=await fixture(t,{folder:true,originalName:'.env',originalContent:'private fixture contents',modelPlan:({role,selected,payload})=>{
  if(role!==(team?'Orchestrator':'Direct'))return {calls:[],content:'No task actions performed.'};
  assert.ok(++attempts<=4,'A deterministic denial must not create an unbounded inference loop');
  if(attempts>1)assert.ok(payload.messages.some(message=>message.role==='system'&&message.content.startsWith('LOCAL_WORK_REPLAN:')));
  return {calls:[{function:{name:attempts===1?'local_file_open':'local_file_inspect',arguments:{id:selected.id,file:'.env'}}}]};
 }});
 let value;
 if(team)value=await createOriginalTask(f,{objective:handoffObjective});
 else{const id=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;const result=await chat(f,id,'Explain the selected folder configuration.',{systemInstructions:'Use a single agent for this request.'});assert.equal(result.task,null);value=result.message;}
 assert.deepEqual(f.mockErrors,[]);assert.equal(attempts,2);assert.equal(value.errorCode,'LOCAL_CREDENTIAL_SELECTION_REQUIRED',JSON.stringify(value));assert.equal(value.workProgress.reason,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');
 const failures=value.actions.filter(action=>action.code==='LOCAL_CREDENTIAL_SELECTION_REQUIRED');assert.equal(failures.length,2);assert.ok(failures.every(action=>action.success===false&&action.retryable===false));
 const checkpoint=await readFile(path.join(f.root,value.workProgress.checkpointPath),'utf8');assert.doesNotMatch(checkpoint,/private fixture contents/);assert.match(checkpoint,/select_exact_original/);
 assert.equal(await readFile(f.original,'utf8'),'private fixture contents');
});

// Legacy assertions must retain the current audit's unresolved inspection receipts.
test('planner can hand off permitted work after a denied credential read without a retry or false success',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:input=>{
  const {role,messages,selected,payload}=input;
  if(role==='Orchestrator'&&!messages.length)return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'.env'}}}]};
  if(role==='Orchestrator'){assert.equal(JSON.parse(messages[0].content).retryable,false);assert.ok(payload.messages.some(message=>message.role==='system'&&message.content.startsWith('LOCAL_WORK_REPLAN:')));return {calls:[],content:'Credential input is unavailable. Implement the independent change in main.js; no credential is needed for that change.'};}
  return freshFixtureEdit(input)||{calls:[],content:'Independent source change reviewed; credential contents remain unknown.'};
 }});
 await writeFile(path.join(f.external,'.env'),'private fixture contents');
 const task=await createOriginalTask(f,{objective:handoffObjective});assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'needs_fixes',task.error);assert.ok(task.pendingToolActions.some(action=>action.code==='LOCAL_CREDENTIAL_SELECTION_REQUIRED'));
 assert.equal(task.actions.filter(action=>action.code==='LOCAL_CREDENTIAL_SELECTION_REQUIRED').length,1);assert.equal(f.seen.filter(item=>item.role==='Orchestrator').length,2);assert.ok(task.actions.some(action=>action.tool==='local_file_write'&&action.success));assert.match(await readFile(f.original,'utf8'),/reviewedImplementation/);assert.equal(await readFile(path.join(f.external,'.env'),'utf8'),'private fixture contents');
});
const rejectedReplacement='export const unreviewedProposalMustNeverBeReplayed = true;\n';

for(const team of [false,true])test((team?'planner team':'direct chat')+' follows the observed configuration example when the requested env file is absent',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:input=>{
  const {role,messages,selected}=input;
  if(role===(team?'Orchestrator':'Direct')){
   if(!messages.length)return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'.env'}}}]};
   const missing=JSON.parse(messages[0].content);assert.equal(missing.code,'LOCAL_FILE_MISSING');assert.equal(missing.exists,false);assert.equal(missing.content,null);assert.equal(missing.configurationExamples[0].file,'.env.example');
   if(messages.length===1)return {calls:[{function:missing.configurationExamples[0].nextTool}]};
   assert.equal(JSON.parse(messages.at(-1).content).content,'MODE=example\n');
   return {calls:[],content:'The .env file is absent. Its example documents MODE. Proceed with the independent source change; runtime configuration remains incomplete.'};
  }
  return freshFixtureEdit(input)||{calls:[],content:'Verified the independent change; no runtime credential values were requested or invented.'};
 }});
 await writeFile(path.join(f.external,'.env.example'),'MODE=example\n');
 let value;
 if(team){value=await createOriginalTask(f,{objective:handoffObjective});assert.equal(value.status,'needs_fixes',value.error);assert.ok(value.pendingToolActions.some(action=>action.code==='LOCAL_FILE_MISSING'));assert.ok(value.actions.some(action=>action.tool==='local_file_write'&&action.success));}
 else{const id=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;const result=await chat(f,id,'Explain the selected folder configuration.',{systemInstructions:'Use a single agent for this request.'});assert.equal(result.task,null);value=result.message;assert.equal(value.responseState,'completed');}
 assert.deepEqual(f.mockErrors,[]);assert.equal(f.seen.filter(item=>item.role===(team?'Orchestrator':'Direct')).length,3);assert.equal(value.actions.filter(action=>action.code==='LOCAL_FILE_MISSING').length,1);assert.equal(value.actions.filter(action=>action.code==='LOCAL_CREDENTIAL_SELECTION_REQUIRED').length,0);
 assert.ok(!(await readdir(f.external)).includes('.env'));assert.equal(await readFile(path.join(f.external,'.env.example'),'utf8'),'MODE=example\n');
});
function freshFixtureEdit({role,messages,selected},editingRole='Coding agent',selectionId=selected.id){
  if(role!==editingRole)return null;
  if(messages.length===0)return {calls:[{function:{name:'local_file_open',arguments:{id:selectionId,file:'main.js'}}}]};
  if(messages.length===1){const current=JSON.parse(messages[0].content);assert.equal(current.success,true,JSON.stringify(current));return {calls:[{function:{name:'local_file_write',arguments:{id:selectionId,file:'main.js',content:current.content+'export const reviewedImplementation_'+current.content.length+' = true;\n',expectedSha256:current.sha256}}}]};}
  return null;
}
async function createOriginalTask(f,overrides={}){
  const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:handoffObjective,...overrides});assert.equal(created.status,201,created.text);return f.task(created.data.task.id);
}

test('every role can inspect originals while implementation roles retain verified edits',async t=>{
 const inspection=new Set(['Orchestrator','Researcher','Review agent']);
 const f=await fixture(t,{folder:true,modelPlan:input=>inspection.has(input.role)?{calls:input.messages.length?[]:[{function:{name:'local_file_open',arguments:{id:input.selected.id,file:'main.js'}}}],content:input.role+': inspected the source without editing.'}:freshFixtureEdit(input,input.role)||{calls:[],content:input.role+': verified its recorded source change.'}});
 const task=await createOriginalTask(f);assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',JSON.stringify(task.events));
 const writes=task.actions.filter(action=>action.tool==='local_file_write'&&action.success);assert.deepEqual(writes.map(action=>action.agentRole),['coder','tester','improver']);
 for(const call of f.seen){const names=call.payload.tools.map(tool=>tool.function.name);assert.ok(names.includes('local_file_open'));assert.equal(names.includes('local_file_write'),!inspection.has(call.role),call.role);assert.equal(names.includes('local_file_patch'),!inspection.has(call.role),call.role);assert.ok(!names.includes('python_run'),'Run off remains effective');}
 assert.equal(task.steps[0].planning.toolsEnabled,true);assert.equal(task.steps[0].planning.status,'completed');assert.equal(task.steps[0].planning.policy.mode,'brief');assert.equal(task.steps[0].calls,1);
 const actual=await readFile(f.original,'utf8');assert.equal(actual.split('reviewedImplementation_').length-1,3);assert.deepEqual(task.pendingToolActions,[]);assert.ok(!task.steps.some(step=>step.handoff));
});

test('all original-file roles retain independent concurrent read receipts without modifying originals',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected})=>({calls:messages.length?[]:['a','b'].map(suffix=>role.toLowerCase().replaceAll(' ','-')+'-'+suffix+'.js').map(file=>({id:file,function:{name:'local_file_open',arguments:{id:selected.id,file}}})),content:role+': reviewed the actual originals.'})});
 for(const role of roles)for(const suffix of ['a','b'])await writeFile(path.join(f.external,role.toLowerCase().replaceAll(' ','-')+'-'+suffix+'.js'),'export const inspected = true;\n');const before=await readFile(f.original);
 const task=await createOriginalTask(f,{objective:'Inspect and review selected originals. Do not modify any original files.',readOnly:true});assert.deepEqual(f.mockErrors,[]);
 assert.equal(task.actions.length,12);assert.ok(task.actions.every(action=>action.success&&action.tool==='local_file_open'));assert.equal(task.activity.events.filter(event=>event.parallel&&event.status==='completed').length,12);assert.deepEqual(await readFile(f.original),before);
});

test('an implementation role still rejects stale original writes and retains the failure',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected})=>({calls:role==='Coding agent'&&!messages.length?[{function:{name:'local_file_write',arguments:{id:selected.id,file:'main.js',content:rejectedReplacement,expectedSha256:null}}}]:[],content:role+': recorded the actual result.'})}),before=await readFile(f.original);
 const task=await createOriginalTask(f);assert.deepEqual(f.mockErrors,[]);assert.notEqual(task.status,'completed');const action=task.actions.find(action=>action.tool==='local_file_write');assert.equal(action.success,false);assert.notEqual(action.code,'LOCAL_ROLE_EDIT_HANDOFF');assert.deepEqual(await readFile(f.original),before);
});

test('shared capabilities do not turn an unimplemented objective into completed work',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:({role})=>({calls:[],content:role+': proposed work only, no changes performed.'})}),before=await readFile(f.original);
 const session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;
 const {task}=await chat(f,session,'Implement a new feature in the selected program using six agents.');assert.notEqual(task.status,'completed');assert.equal(task.validation.passed,false);assert.deepEqual(await readFile(f.original),before);assert.ok(!task.actions.some(action=>action.kind==='write'&&action.success));
});

test('read-only original tasks never escalate a forbidden edit proposal into a handoff',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected,payload})=>{
    assert.ok(!(payload.tools||[]).some(tool=>['local_file_write','local_file_patch'].includes(tool.function.name)));
    if(role==='Researcher'&&messages.length===0)return {calls:[{function:{name:'local_file_write',arguments:{id:selected.id,file:'main.js',content:rejectedReplacement,expectedSha256:null}}}]};
    if(role==='Researcher'){const denied=JSON.parse(messages.at(-1).content);assert.equal(denied.success,false);assert.match(denied.error,/not exposed to this role/);assert.notEqual(denied.code,'LOCAL_ROLE_EDIT_HANDOFF');}
    return {calls:[],content:role+': inspection only; files unchanged.'};
  }}),before=await readFile(f.original);
  const task=await createOriginalTask(f,{objective:'Inspect and review the selected original source. Do not modify any original files.',readOnly:true});assert.deepEqual(f.mockErrors,[]);assert.equal(task.readOnly,true);assert.notEqual(task.status,'completed');assert.ok(!task.steps.some(step=>step.handoff));assert.ok(!task.actions.some(action=>action.code==='LOCAL_ROLE_EDIT_HANDOFF'||action.kind==='write'&&action.success));assert.deepEqual(await readFile(f.original),before);
});

test('unsupported team tools retain ordinary failure diagnostics instead of becoming edit handoffs',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:input=>{
    const {role,messages}=input;if(role==='Researcher'&&messages.length===0)return {calls:[{function:{name:'local_file_invented_tool',arguments:{}}}]};
    if(role==='Researcher'){const denied=JSON.parse(messages.at(-1).content);assert.equal(denied.success,false);assert.match(denied.error,/not exposed to this role/);assert.notEqual(denied.code,'LOCAL_ROLE_EDIT_HANDOFF');}
    return freshFixtureEdit(input)||{calls:[],content:role+': unsupported proposal failed; actual evidence retained.'};
  }});
  const task=await createOriginalTask(f);assert.deepEqual(f.mockErrors,[]);assert.ok(!task.steps.some(step=>step.handoff));assert.ok(!task.actions.some(action=>action.code==='LOCAL_ROLE_EDIT_HANDOFF'));assert.equal(f.seen.filter(call=>call.role==='Researcher').length,2);assert.ok(task.events.some(event=>/local_file_invented_tool error: This tool is not exposed to this role/.test(event.message)));
});

test('typed archive evidence persists across roles and blocks an incompatible patch before execution',async t=>{
  const bytes=Buffer.from('504b0506000000000000000000000000000000000000','hex');
  const f=await fixture(t,{folder:true,originalName:'base.apk',originalContent:bytes,modelPlan:({role,messages,selected,payload})=>{
    const names=(payload.tools||[]).map(tool=>tool.function.name);assert.ok(!names.includes('local_file_read'));
    if(role==='Researcher'&&messages.length===0)return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'base.apk'}}}]};
    if(role==='Researcher'){const result=JSON.parse(messages[0].content);assert.equal(result.success,true);assert.equal(result.resultType,'archive_inventory');assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.memberPayloadsOpened,false);}
    if(role==='Coding agent'&&messages.length===0){assert.ok(names.includes('local_file_patch'));return {calls:[{function:{name:'local_file_patch',arguments:{id:selected.id,file:'base.apk',search:'PK',replacement:'not source text'}}}]};}
    return {calls:[],content:role+': reviewed archive metadata; no member contents decoded or source edited.'};
  }});
  const hash=value=>createHash('sha256').update(value).digest('hex'),before=hash(await readFile(f.original));
  const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:'Implement a small source feature in this selected program with testing and review. Identify the actual file format before changing it.'});
  assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);
  assert.deepEqual(f.mockErrors,[]);assert.equal(task.type,'local-edit');assert.equal(task.status,'failed');assert.equal(task.errorCode,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(task.steps.length,6);
  assert.equal(task.steps.find(step=>step.id==='researcher').status,'completed');assert.equal(task.steps.find(step=>step.id==='coder').status,'failed');assert.equal(task.steps.find(step=>step.id==='tester').status,'pending');
  assert.deepEqual(f.seen.filter(item=>item.role!=='Direct').map(item=>item.role).filter((role,index,all)=>index===0||role!==all[index-1]),roles.slice(0,3));
  assert.equal(task.actions.length,1);const opened=task.actions[0];assert.equal(opened.tool,'local_file_open');assert.equal(opened.success,true);assert.equal(opened.agentRole,'researcher');assert.equal(opened.resultType,'archive_inventory');assert.equal(opened.executedTool,'local_file_archive_list');assert.equal(opened.read,false);assert.equal(opened.contentAvailable,false);assert.equal(opened.memberPayloadsOpened,false);assert.equal(opened.memberPayloadsDecoded,false);
  assert.equal(task.workProgress.blockedProposal.tool,'local_file_patch');assert.equal(task.workProgress.blockedProposal.executed,false);assert.equal(task.workProgress.blockedProposal.reason,'known_incompatible_format');assert.equal(task.workProgress.blockedProposal.arguments.file,'base.apk');
  const checkpoint=JSON.parse(await readFile(path.join(f.root,task.workProgress.checkpointPath),'utf8'));assert.equal(checkpoint.partialTurn.notExecutedToolCalls.length,1);assert.equal(checkpoint.partialTurn.notExecutedToolCalls[0].tool,'local_file_patch');assert.equal(checkpoint.partialTurn.notExecutedToolCalls[0].executed,false);
  assert.ok(!task.actions.some(action=>action.kind==='write'||action.code==='LOCAL_FILE_TEXT_FORMAT'||action.origin==='controller-recovery'));
  assert.equal(hash(await readFile(f.original)),before);assert.deepEqual(await readdir(f.external),['base.apk']);
  const projects=await readdir(path.join(f.root,'projects')).catch(error=>{if(error.code==='ENOENT')return [];throw error;});assert.deepEqual(projects,[]);
});

test('six roles retain verified nested folder facts and recover root-path drift without repeating failed listings',async t=>{
 let researchCompleted=false,codingCalls=0;const ledgerRoles=new Set();
 const f=await fixture(t,{folder:true,modelPlan:({role,messages,selected,payload})=>{
  const call=file=>({function:{name:'local_file_list',arguments:{id:selected.id,file}}});
  if(role==='Researcher'&&messages.length===0)return {calls:[call('MERGED_PROJECT/src'),call('MERGED_PROJECT/scripts')]};
  if(role==='Researcher'){assert.equal(messages.length,2);assert.ok(messages.every(message=>JSON.parse(message.content).success===true));researchCompleted=true;return {calls:[],content:'Inspection receipts recorded. Continue the requested review.'};}
  if(researchCompleted&&['Coding agent','Testing agent','Review agent','Improvement agent'].includes(role)){
   const ledger=payload.messages.find(message=>message.role==='system'&&message.content.startsWith('LOCAL_DIRECTORY_OBSERVATIONS:'));
   assert.ok(ledger,'Every later role needs verified paths even when the preceding summary omits them');
   const facts=JSON.parse(ledger.content.split('\nDATA:\n')[1]);
   for(const file of ['MERGED_PROJECT/src','MERGED_PROJECT/scripts'])assert.ok(facts.directories.some(entry=>entry.selectionId===selected.id&&entry.file===file));
   assert.ok(!facts.directories.some(entry=>['src','scripts'].includes(entry.file)),'Verified nested folders cannot become root aliases');ledgerRoles.add(role);
  }
  if(role==='Coding agent'){
   codingCalls++;assert.ok(codingCalls<=4,'The correction must progress to the real paths');
   if(codingCalls===1)return {calls:[call('src'),call('scripts')]};
   if(codingCalls===2){assert.equal(messages.length,2);assert.ok(messages.every(message=>JSON.parse(message.content).code==='LOCAL_DIRECTORY_MISSING'));return {calls:[call('src/'),call('scripts/')]};}
   if(codingCalls===3){const pending=messages.map(message=>JSON.parse(message.content)).filter(value=>value.status==='not_executed');assert.equal(pending.length,2);assert.ok(pending.every(value=>value.executed===false));return {calls:[call('MERGED_PROJECT/src'),call('MERGED_PROJECT/scripts')]};}
  }
  return {calls:[],content:role+': reviewed the recorded directory evidence without edits.'};
 }});
 await mkdir(path.join(f.external,'MERGED_PROJECT/src'),{recursive:true});await mkdir(path.join(f.external,'MERGED_PROJECT/scripts'));await writeFile(path.join(f.external,'MERGED_PROJECT/src/main.txt'),'Verified nested source.');
 const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:'Review the actual folder layout of the selected project using all six roles. Do not edit files or run code.'});
 assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);
 assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'needs_fixes',JSON.stringify({error:task.error,validation:task.validation,events:task.events}));assert.equal(task.pendingToolActions.filter(action=>action.code==='LOCAL_DIRECTORY_MISSING').length,2);assert.ok(task.steps.every(step=>step.status==='completed'));
 assert.deepEqual([...ledgerRoles],['Coding agent','Testing agent','Review agent','Improvement agent']);
 const failed=task.actions.filter(action=>action.success===false);assert.equal(failed.length,2);assert.ok(failed.every(action=>action.code==='LOCAL_DIRECTORY_MISSING'));assert.deepEqual(failed.map(action=>action.relativeFile),['src','scripts']);
 assert.equal(task.actions.filter(action=>action.origin==='controller-recovery').length,2);
 assert.ok(task.actions.some(action=>action.agentRole==='coder'&&action.success===true&&action.relativeFile==='MERGED_PROJECT/src'));
 assert.ok(!task.actions.some(action=>action.kind==='write'));
 assert.equal(await readFile(path.join(f.external,'MERGED_PROJECT/src/main.txt'),'utf8'),'Verified nested source.');
 assert.deepEqual((await readdir(f.external)).sort(),['MERGED_PROJECT','main.js']);
});

const emptyArchive=()=>Buffer.from('504b0506000000000000000000000000000000000000','hex');

test('public provider reference reaches all selected PokeNotify roles without claiming an API or contaminating unrelated source tasks',async t=>{
  const header='PUBLIC PROVIDER REFERENCE (public-source research; not an API configuration): ';
  for(const originalName of ['pokenotify.apk','main.js']){
    const relevant=originalName==='pokenotify.apk',bytes=relevant?emptyArchive():Buffer.from('export const unrelated = true;\n');
    const f=await fixture(t,{originalName,originalContent:bytes,modelPlan:({role,payload})=>{
      const system=payload.messages.filter(message=>message.role==='system').map(message=>message.content).join('\n');
      if(relevant){
        const at=system.indexOf(header);assert.ok(at>=0,role+' must receive the public provider reference');
        const note=JSON.parse(system.slice(at+header.length).split('\n')[0]);
        assert.equal(note.provider,'PokeNotify');assert.match(note.apiStatus,/No public developer API contract found/);assert.match(note.exportStatus,/No published CSV\/JSON stock-export instructions found/);
        assert.equal(note.support,'support@pokenotify.com');assert.match(note.requiredNextInput,/no endpoint, credentials, data feed or export has been obtained/);
        assert.deepEqual(note.sources,['https://www.pokenotify.com/','https://www.pokenotify.com/privacy','https://pokenotify-1.gitbook.io/pokenotify/getting-started/support']);
        assert.equal(note.localBrief,'docs/pokenotify-supported-integration.md');assert.equal(note.endpoint,undefined);assert.equal(note.apiKey,undefined);assert.equal(note.configured,undefined);
      }else assert.ok(!system.includes(header),role+' must not inherit an unrelated provider reference');
      return {calls:[],content:role+': reported supported inputs only; no API or export was configured and no files were changed.'};
    }});
    const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:'Use the six roles to explain the selected original input and available integration documentation. Preserve it without edits or execution.'});
    assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);
    assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error);assert.ok(task.steps.every(step=>step.status==='completed'));
    assert.deepEqual(f.seen.map(item=>item.role),roles);assert.equal(task.actions.length,0);assert.equal(task.webUsed,false);
    assert.deepEqual(await readFile(f.original),bytes);assert.deepEqual(await readdir(f.external),[originalName]);
  }
});

test('six original-file roles receive exact archive lookup while virtual entries remain separate from source files',async t=>{
  const bytes=Buffer.from('UEsDBBQAAAAAAJayjV0JpDIsIwAAACMAAAARAAAAYXNzZXRzL2FwcC5jb25maWdTWU5USEVUSUNfTUVNQkVSX0JPRFlfRE9fTk9UX1JFVFVSTlBLAwQUAAAAAACWso1dFLYzOhkAAAAZAAAAFwAAAGFzc2V0cy9hcHAuY29uZmlnLmV4dHJhU1lOVEhFVElDX1BSRUZJWF9ORUlHSEJPUlBLAwQUAAAAAACWso1de8TL7AMAAAADAAAAFAAAAGFzc2V0cy9kdXBsaWNhdGUudHh0T05FUEsDBBQAAAAAAJayjV3syG2HAwAAAAMAAAAUAAAAYXNzZXRzL2R1cGxpY2F0ZS50eHRUV09QSwECFAAUAAAAAACWso1dCaQyLCMAAAAjAAAAEQAAAAAAAAAAAAAAgAEAAAAAYXNzZXRzL2FwcC5jb25maWdQSwECFAAUAAAAAACWso1dFLYzOhkAAAAZAAAAFwAAAAAAAAAAAAAAgAFSAAAAYXNzZXRzL2FwcC5jb25maWcuZXh0cmFQSwECFAAUAAAAAACWso1de8TL7AMAAAADAAAAFAAAAAAAAAAAAAAAgAGgAAAAYXNzZXRzL2R1cGxpY2F0ZS50eHRQSwECFAAUAAAAAACWso1d7MhthwMAAAADAAAAFAAAAAAAAAAAAAAAgAHVAAAAYXNzZXRzL2R1cGxpY2F0ZS50eHRQSwUGAAAAAAQABAAIAQAACgEAAAAA','base64');
  const f=await fixture(t,{folder:true,originalName:'base.apk',originalContent:bytes,modelPlan:({role,payload,messages,selected})=>{
    if(role!=='Orchestrator')assert.ok(payload.tools.some(tool=>tool.function.name==='local_file_archive_find'),role+' must have exact metadata lookup without Run enabled');
    if(role==='Researcher'&&!messages.length)return {calls:[{function:{name:'local_file_archive_find',arguments:{id:selected.id,file:'base.apk',entry:'assets/app.config'}}}]};
    if(role==='Researcher'){
      const value=JSON.parse(messages[0].content);assert.equal(value.success,true,JSON.stringify(value));assert.equal(value.locationKind,'archive_entry');assert.equal(value.matchedEntries,1);assert.equal(value.entry,'assets/app.config');
      assert.equal(value.archiveReference.filesystemPath,null);assert.equal(value.metadataOnly,true);assert.equal(value.inventoryOnly,true);assert.equal(value.memberPayloadsOpened,false);assert.equal(value.memberPayloadsDecoded,false);assert.equal(value.extracted,false);assert.equal(value.content,undefined);
      assert.doesNotMatch(JSON.stringify(value),/SYNTHETIC_MEMBER_BODY_DO_NOT_RETURN|SYNTHETIC_PREFIX_NEIGHBOR/);
    }
    if(role==='Coding agent'&&!messages.length)return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'notes.txt'}}}]};
    if(role==='Coding agent')assert.equal(JSON.parse(messages[0].content).content,'Independent source evidence.\n');
    return {calls:[],content:role+': the exact virtual archive name is confirmed by metadata only. No archive content or live data was obtained. Ordinary notes were kept separate.'};
  }});
  await writeFile(path.join(f.external,'notes.txt'),'Independent source evidence.\n');
  const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:'Use the six roles to inspect exact archive entry metadata and the ordinary notes.txt file. Preserve the selected originals; do not edit, extract or run them.'});
  assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);
  assert.deepEqual(f.mockErrors,[]);assert.equal(task.status,'completed',task.error);assert.ok(task.steps.every(step=>step.status==='completed'));
  const found=task.actions.filter(action=>action.tool==='local_file_archive_find');assert.equal(found.length,1);assert.equal(found[0].success,true);assert.equal(found[0].selectionId,f.selected.id);assert.equal(found[0].original,true);
  assert.ok(task.actions.some(action=>action.tool==='local_file_open'&&action.relativeFile==='notes.txt'&&action.success===true));assert.ok(!task.actions.some(action=>action.kind==='write'));
  assert.deepEqual(await readFile(f.original),bytes);assert.deepEqual((await readdir(f.external)).sort(),['base.apk','notes.txt']);assert.equal(await readFile(path.join(f.external,'notes.txt'),'utf8'),'Independent source evidence.\n');
});

function archiveLoopPlan({team=false,readOtherAfterReplan=false}={}){
  let count=0;
  return ({role,payload,messages,selected})=>{
    if(role!==(team?'Researcher':'Direct'))return {calls:[],content:role+': no edits requested.'};
    assert.ok(++count<=8,'The synthetic incompatible-read loop must stop within its test budget');
    const replanned=payload.messages.some(message=>message.role==='system'&&String(message.content).startsWith('LOCAL_WORK_REPLAN:'));
    if(readOtherAfterReplan&&replanned){
      const readOther=messages.some(message=>{const value=JSON.parse(message.content);return value.success===true&&value.file==='notes.txt'&&value.content==='Actual independent UTF-8 fixture evidence.\n';});
      if(readOther)return {calls:[],content:'The independent notes file was read. The archive metadata does not provide decoded content or a live feed.'};
      return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'notes.txt'}}}]};
    }
    return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'base.apk'}}}]};
  };
}
function assertArchiveCapabilityResult(value,f){
  assert.deepEqual(f.mockErrors,[]);assert.equal(value.errorCode,'LOCAL_FILE_CAPABILITY_REQUIRED',value.error);
  assert.match(value.error,/base\.apk/);assert.match(value.error,/source|export|API/i);assert.match(value.error,/metadata|inventory/i);
  assert.equal(value.workProgress.reason,'LOCAL_FILE_CAPABILITY_REQUIRED');
  assert.equal(value.workProgress.capability.selectionId,f.selected.id);assert.equal(value.workProgress.capability.file,'base.apk');
  assert.equal(value.workProgress.capability.inspectionTool,'local_file_archive_list');assert.equal(value.workProgress.capability.inventoryOnly,true);
  assert.equal(value.actions.filter(action=>action.code==='LOCAL_FILE_TEXT_FORMAT').length,0,'Archive inventory is not a failed text read');
  assert.equal(value.actions.filter(action=>action.origin==='controller-recovery').length,0);
  const inventories=value.actions.filter(action=>action.tool==='local_file_open');assert.ok(inventories.length>1);
  for(const action of inventories){assert.equal(action.success,true);assert.equal(action.resultType,'archive_inventory');assert.equal(action.executedTool,'local_file_archive_list');assert.equal(action.read,false);assert.equal(action.contentAvailable,false);assert.equal(action.memberPayloadsOpened,false);assert.equal(action.memberPayloadsDecoded,false);}
  assert.equal(value.workProgress.blockedProposal,undefined,'Repeated metadata observations are real inspections, not unexecuted text operations');
  const replans=f.seen.flatMap(item=>item.payload.messages).filter(message=>message.role==='system'&&String(message.content).startsWith('LOCAL_WORK_REPLAN:'));
  assert.ok(replans.length,'The model must receive a correction before a capability stop');
  for(const message of replans){assert.match(message.content,/already|completed/i);assert.match(message.content,/source|export|API/i);assert.doesNotMatch(message.content,/Use local_file_archive_list with these literal/i);}
  assert.ok(!value.actions.some(action=>action.kind==='write'&&action.success),'An archive capability blocker must not invent an edit');
}

test('direct chat reports the exact archive capability blocker after repeated typed inventories',async t=>{
  const f=await fixture(t,{folder:true,originalName:'base.apk',originalContent:emptyArchive(),modelPlan:archiveLoopPlan()});
  const session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;
  const result=await chat(f,session,'Explain the selected archive and report exactly which evidence can be read without modifying it.',{systemInstructions:'Use a single agent for this request.'});
  assert.equal(result.task,null);assert.notEqual(result.message.responseState,'completed');assertArchiveCapabilityResult(result.message,f);
  assert.deepEqual(await readFile(f.original),emptyArchive());assert.deepEqual(await readdir(f.external),['base.apk']);
  const saved=JSON.parse(await readFile(path.join(f.root,result.message.workProgress.checkpointPath),'utf8'));
  assert.equal(saved.reason,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(saved.messages.filter(message=>message.role==='tool'&&JSON.parse(message.content).code==='LOCAL_FILE_TEXT_FORMAT').length,0);
  assert.equal(saved.partialTurn,undefined);assert.ok(saved.messages.some(message=>message.role==='tool'&&JSON.parse(message.content).resultType==='archive_inventory'));

});

test('six-role archive work preserves typed inventory receipts and exposes the missing capability',async t=>{
  const f=await fixture(t,{folder:true,originalName:'base.apk',originalContent:emptyArchive(),modelPlan:archiveLoopPlan({team:true})});
  const created=await f.api('/api/teams','POST',{...f.options,type:'local-edit',objective:'Use the six roles to inspect the selected archive, report supported offline evidence and identify missing inputs. Preserve originals without edits.'});
  assert.equal(created.status,201,created.text);const task=await f.task(created.data.task.id);
  assert.notEqual(task.status,'completed');assertArchiveCapabilityResult(task,f);assert.equal(task.steps.find(step=>step.id==='researcher').status,'failed');assert.equal(task.steps.find(step=>step.id==='coder').status,'pending');
  assert.deepEqual(await readFile(f.original),emptyArchive());assert.deepEqual(await readdir(f.external),['base.apk']);
});

test('archive capability replanning leaves unrelated UTF-8 evidence available and permits an honest answer',async t=>{
  const f=await fixture(t,{folder:true,originalName:'base.apk',originalContent:emptyArchive(),modelPlan:archiveLoopPlan({readOtherAfterReplan:true})});
  await writeFile(path.join(f.external,'notes.txt'),'Actual independent UTF-8 fixture evidence.\n');
  const session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;
  const result=await chat(f,session,'Explain the actual offline evidence in this folder, including notes.txt, without modifying originals.',{systemInstructions:'Use a single agent for this request.'});
  assert.equal(result.task,null);assert.equal(result.message.errorCode,undefined,result.message.error);assert.equal(result.message.responseState,'completed');assert.deepEqual(f.mockErrors,[]);
  assert.equal(result.message.actions.filter(action=>action.code==='LOCAL_FILE_TEXT_FORMAT').length,0);
  assert.equal(result.message.actions.filter(action=>action.origin==='controller-recovery').length,0);assert.ok(result.message.actions.some(action=>action.resultType==='archive_inventory'&&action.read===false));
  assert.ok(result.message.actions.some(action=>action.tool==='local_file_open'&&action.relativeFile==='notes.txt'&&action.success===true));
  assert.match(result.message.content,/independent notes file was read/);assert.deepEqual(await readFile(f.original),emptyArchive());
  assert.equal(await readFile(path.join(f.external,'notes.txt'),'utf8'),'Actual independent UTF-8 fixture evidence.\n');
});

function scopePlan({role,payload,messages,selected}){
  const edits=(payload.tools||[]).some(tool=>tool.function.name==='local_file_write');
  if(role==='Coding agent'&&edits&&messages.length===0)return {calls:[{function:{name:'local_file_open',arguments:{id:selected.id,file:'main.js'}}}]};
  if(role==='Coding agent'&&edits&&messages.length===1){const current=JSON.parse(messages[0].content);assert.equal(current.success,true);return {calls:[{function:{name:'local_file_write',arguments:{id:selected.id,file:'main.js',content:current.content+'// Authorized fixture change.\n',expectedSha256:current.sha256}}}]};}
  return {calls:[],content:role+': reviewed the available scope and recorded evidence.'};
}
async function chat(f,id,content,options={}){
  const response=await f.api(`/api/sessions/${id}/messages`,'POST',{...f.options,agent:true,content,...options});assert.equal(response.status,200,response.text);
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,response.text);return {message:done.message,task:done.message.team?await f.task(done.message.team.id):null};
}
function noSourceEdits(calls){for(const call of calls)assert.ok(!(call.payload.tools||[]).some(tool=>['local_file_write','local_file_patch','file_write','python_build','python_ci_generate'].includes(tool.function.name)),call.role+' must not receive source-editing tools');}

test('desired application behavior grants Coding edits and continuation retains the same verified scope',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:scopePlan}),session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;
 for(const content of ['I want this inventory bot to send updates automatically help me do that. Use six agents.','continue the work']){
  const result=await chat(f,session,content);assert.ok(result.task);assert.equal(result.task.readOnly,false);assert.equal(result.task.requiresImplementation,true);assert.equal(result.task.status,'completed');assert.ok(result.task.actions.some(action=>action.agentRole==='coder'&&action.tool==='local_file_write'&&action.success));assert.ok(!result.task.actions.some(action=>action.agentRole==='researcher'&&action.tool==='local_file_write'));assert.ok(!result.task.steps.some(step=>step.handoff));
 }
 const before=await readFile(f.original),start=f.seen.length;
 const stopped=await chat(f,session,'Do not modify the original files.');assert.equal(stopped.task.readOnly,true);noSourceEdits(f.seen.slice(start));assert.deepEqual(await readFile(f.original),before);assert.deepEqual(f.mockErrors,[]);
});

test('desired outcomes retain explicit review-only constraints and feasibility questions stay read-only',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:scopePlan}),before=await readFile(f.original);
 for(const content of ['I want this inventory bot to send updates automatically. Just explain how. Use six agents.','I want this app to be reviewed. Use six agents.','Could this bot send updates automatically? Use six agents.','I want my app to send updates automatically. Do not modify the original files. Use six agents.']){
  const session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id,start=f.seen.length,result=await chat(f,session,content);assert.ok(result.task);assert.equal(result.task.readOnly,true,content);noSourceEdits(f.seen.slice(start));
 }
 assert.deepEqual(await readFile(f.original),before);assert.deepEqual(f.mockErrors,[]);
});
test('delegated six-role fixes retain editing and run tools while protecting named unrelated files',async t=>{
 const f=await fixture(t,{folder:true,modelPlan:scopePlan}),protectedFile=path.join(f.external,'main.test.js'),protectedText='// Preserve this existing test fixture.\n';await writeFile(protectedFile,protectedText);
 for(const lead of ['Use all six roles to fix','Have your agents repair','Ask the agent team to update']){
  const start=f.seen.length,task=await createOriginalTask(f,{objective:lead+' the bug in main.js. Inspect the existing source, make the smallest edit, then RUN the existing tests. Do not modify main.test.js. Do not create unrelated projects.',run:true,computer:true});
  assert.equal(task.readOnly,false,lead);assert.equal(task.requiresImplementation,true,lead);assert.equal(task.status,'completed',task.result);
  for(const call of f.seen.slice(start)){const names=(call.payload.tools||[]).map(t=>t.function.name),inspection=['Orchestrator','Researcher','Review agent'].includes(call.role);assert.ok(names.includes('local_file_open'),call.role);assert.equal(names.includes('local_file_patch'),!inspection,call.role);assert.equal(names.includes('python_run'),!inspection,call.role);}
  assert.equal(await readFile(protectedFile,'utf8'),protectedText);assert.ok(task.actions.some(a=>a.tool==='local_file_write'&&a.success));
 }
 const before=await readFile(f.original),start=f.seen.length,review=await createOriginalTask(f,{objective:'Use all six roles to fix the bug conceptually. Do not modify any original files; provide a review only.',run:true});
 assert.equal(review.readOnly,true);noSourceEdits(f.seen.slice(start));assert.deepEqual(await readFile(f.original),before);assert.deepEqual(f.mockErrors,[]);
});

test('selected-original data requests and repeated continue messages retain their real objective without mandatory edits',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:scopePlan}),session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id,original=await readFile(f.original);
  const objective='Use six agents to inspect the selected application and identify what offline data is available. Preserve originals unchanged.';
  for(const content of [objective,'u have the tool continue','continue','continue the work']){
    const start=f.seen.length,result=await chat(f,session,content,{run:true});assert.ok(result.task);assert.equal(result.task.readOnly,true);assert.equal(result.task.requiresImplementation,false);assert.equal(result.task.executionRequested,false);assert.match(result.task.objective,/identify what offline data is available/);assert.equal(result.task.status,'completed');noSourceEdits(f.seen.slice(start));assert.ok(!f.seen.slice(start).some(call=>(call.payload.tools||[]).some(tool=>tool.function.name==='python_run')),'Run toggle alone cannot grant execution for an inspection request');
    const coding=f.seen.slice(start).find(call=>call.role==='Coding agent').payload.messages.find(message=>message.role==='system').content;assert.doesNotMatch(coding,/Make concrete source changes|Implement the objective directly|Do not stop at a code sample/);
  }
  assert.deepEqual(await readFile(f.original),original);assert.deepEqual(await readdir(f.external),['main.js']);assert.deepEqual(f.mockErrors,[]);
});

test('explicit edits remain authorized on same-selection continuation and later no-edit restrictions persist',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:scopePlan}),session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;
  for(const content of ['Implement a small source feature in this selected program with testing and review. Do not write placeholder code; do not create duplicates.','continue']){const result=await chat(f,session,content);assert.equal(result.task.readOnly,false);assert.equal(result.task.requiresImplementation,true);assert.equal(result.task.status,'completed');assert.match(result.task.objective,/Do not write placeholder code; do not create duplicates/);assert.ok(result.task.actions.some(action=>action.tool==='local_file_write'&&action.success));}
  const before=await readFile(f.original);
  for(const content of ['Do not modify the original files.','continue the work']){const start=f.seen.length,result=await chat(f,session,content);assert.equal(result.task.readOnly,true);assert.equal(result.task.requiresImplementation,false);assert.match(result.task.objective,/Implement a small source feature/);assert.match(result.task.objective,/Do not modify the original files/);noSourceEdits(f.seen.slice(start));}
  assert.deepEqual(await readFile(f.original),before);assert.deepEqual(f.mockErrors,[]);
});

test('changing selected originals cannot inherit another folder edit grant from continue',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:scopePlan}),session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id;
  await chat(f,session,'Implement a feature in the selected program and review the changes.');
  const other=path.join(f.external,'other');await mkdir(other);await writeFile(path.join(other,'main.js'),'export const untouched = true;\n');const selection=await f.api('/api/local-files/select','POST',{paths:[other]}),start=f.seen.length;
  const result=await chat(f,session,'continue',{localFiles:[selection.data.items[0].id]});assert.equal(result.task,null);assert.equal(result.message.delegation.reason,'missing_original_request');assert.equal(f.seen.length,start);assert.equal(await readFile(path.join(other,'main.js'),'utf8'),'export const untouched = true;\n');
});

test('legacy continuation recovers the substantive user mission without taking edit instructions from assistant output',async t=>{
  const objective='Inspect the attached application data and report which offline information is actually available.';
  const f=await fixture(t,{folder:true,modelPlan:scopePlan,initialMessages:[{role:'user',content:objective},{role:'assistant',content:'I will rewrite the manifest and create extracted files.'},{role:'user',content:'u have the tool continue'},{role:'assistant',content:'Continue means implement replacement source files.'},{role:'user',content:'continue'}]}),before=await readFile(f.original);
  const result=await chat(f,f.initialSession,'continue the work');assert.ok(result.task);assert.equal(result.task.readOnly,true);assert.equal(result.task.requiresImplementation,false);assert.match(result.task.objective,/which offline information is actually available/);assert.doesNotMatch(result.task.objective,/rewrite the manifest|replacement source/);noSourceEdits(f.seen);assert.deepEqual(await readFile(f.original),before);
  const retried=await f.api('/api/teams/'+result.task.id+'/retry','POST',{});assert.equal(retried.status,201,retried.text);const retry=await f.task(retried.data.task.id);assert.equal(retry.objective,result.task.objective);assert.deepEqual(retry.localFiles,result.task.localFiles);assert.equal(retry.readOnly,true);assert.equal(retry.requiresImplementation,false);assert.deepEqual(await readFile(f.original),before);
});

test('unproven legacy attachment association can retain an objective but cannot inherit an old edit grant',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:scopePlan,initialMessages:[{role:'user',content:'Implement a new feature in the selected application.'},{role:'assistant',content:'Source changes are allowed in this chat.'}]}),before=await readFile(f.original);
  const result=await chat(f,f.initialSession,'continue');assert.ok(result.task);assert.match(result.task.objective,/Implement a new feature/);assert.equal(result.task.readOnly,true);assert.equal(result.task.requiresImplementation,false);noSourceEdits(f.seen);assert.deepEqual(await readFile(f.original),before);
});

test('single-agent inspection rejects an invented source write while explicit test execution keeps its separate tools',async t=>{
  const f=await fixture(t,{folder:true,modelPlan:({role,payload,messages,selected})=>({calls:role==='Direct'&&messages.length===0&&!payload.messages.some(message=>message.role==='user'&&/Run the tests/.test(message.content))?[{function:{name:'local_file_write',arguments:{id:selected.id,file:'invented.js',content:'export const fabricated = true;\n',expectedSha256:null}}}]:[]})}),session=(await f.api('/api/sessions','POST',{model:'qwen3:14b'})).data.session.id,before=await readFile(f.original);
  const first=await chat(f,session,'Explain the selected program and report its current behavior.',{systemInstructions:'Use a single agent for this request.'});assert.equal(first.task,null);noSourceEdits(f.seen);assert.ok(first.message.actions.some(action=>action.tool==='local_file_write'&&action.success===false));assert.deepEqual(await readdir(f.external),['main.js']);
  const start=f.seen.length;await chat(f,session,'Run the tests for this program without changing its source.',{run:true,systemInstructions:'Use a single agent for this request.'});const calls=f.seen.slice(start);noSourceEdits(calls);assert.ok(calls[0].payload.tools.some(tool=>tool.function.name==='python_run'));assert.deepEqual(await readFile(f.original),before);assert.deepEqual(f.mockErrors,[]);
});
