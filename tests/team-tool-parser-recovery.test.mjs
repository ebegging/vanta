import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,stat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='huihui_ai/Qwen3.8-abliterated:27b-q4_K_M';
const ROLES=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const PARSE_ERROR='XML syntax error on line 9: unexpected EOF';
const RETRY_ERROR='XML syntax error on line 19: unexpected EOF';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,message){for(let i=0;i<200;i++){if(await predicate())return;await wait(25);}throw Error(message);}
async function freePort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function bodyJson(req){let raw='';for await(const part of req)raw+=part;return JSON.parse(raw||'{}');}
const eventsFrom=text=>text.trim().split('\n').filter(Boolean).map(JSON.parse);

// These tests execute only throwaway project files and loopback model fixtures.
// A generated tool call is not a completed action until the normal executor runs it.
async function fixture(t,respond,{parallelGate=false,captureActivity=false,sourceDrift=false}={}){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-tool-parser-'));
  for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
  for(const dir of ['public','tools'])await cp(path.join(sourceRoot,dir),path.join(root,dir),{recursive:true});
  if(sourceDrift){
    const file=path.join(root,'server.mjs'),text=await readFile(file,'utf8'),needle="await teamEvent(task,role.name+' skipped: '+skip,role.id);continue;";
    assert.equal(text.split(needle).length,2);
    // An external edit after the first skipped role must invalidate the actual
    // snapshot and restore Planning/Research before Coding receives the task.
    await writeFile(file,text.replace(needle,"await teamEvent(task,role.name+' skipped: '+skip,role.id);if(role.id==='orchestrator'&&task.adaptiveRoute)await writeFile(path.join(projectsDir,task.project,'main.py'),'value = 4\\n');continue;"));
  }
  if(parallelGate){
    const file=path.join(root,'server.mjs'),text=await readFile(file,'utf8'),needle='async function siteRead(project, file, options={}) {';
    assert.equal(text.split(needle).length,2);
    // An actual executor rendezvous: sequential dispatch fails instead of merely
    // appearing concurrent because two activity rows have similar timestamps.
    const gate=`const fixtureReadGates=new Map();
async function fixtureReadGate(file){
 const match=file.match(/^parallel-(.+)-(a|b)\\.txt$/);if(!match)return;
 let gate=fixtureReadGates.get(match[1]);if(!gate){gate={count:0};gate.promise=new Promise((resolve,reject)=>{gate.resolve=resolve;gate.timer=setTimeout(()=>reject(Error('Independent reads did not overlap')),5000);});fixtureReadGates.set(match[1],gate);}
 if(++gate.count===2){clearTimeout(gate.timer);gate.resolve();}await gate.promise;
 if(match[1]==='cancel'){await writeFile(path.join(dataDir,'parallel-test-ready'),'Both owned reads reached their executor');let released=false;for(let i=0;i<250;i++){if(await stat(path.join(dataDir,'parallel-test-release')).then(()=>true,()=>false)){released=true;break;}await new Promise(resolve=>setTimeout(resolve,20));}if(!released)throw Error('Fixture read was not released');}else if(match[2]==='a')await new Promise(resolve=>setTimeout(resolve,25));
}
`;
    const webNeedle='async function executeWebTool(call, signal) {';assert.equal(text.split(webNeedle).length,2);
    const webFixture=`
 const fixtureArgs=parseToolArguments(call.function.arguments);if(call.function.name==='read_web_page'&&String(fixtureArgs.url).startsWith('https://parallel.example/')){const parts=new URL(fixtureArgs.url).pathname.split('/').filter(Boolean);await fixtureReadGate('parallel-'+parts[0]+'-'+parts[1]+'.txt');signal.throwIfAborted();return {name:'read_web_page',value:{title:'Fixture page',url:fixtureArgs.url,text:'Actual fixture web receipt'},sources:[{title:'Fixture page',url:fixtureArgs.url}]};}
`;
    await writeFile(file,gate+text.replace(needle,needle+'\n  await fixtureReadGate(file);').replace(webNeedle,webNeedle+webFixture));
  }
  const calls=[],cloudCalls=[],wireEvents=[];
  const model=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities:['completion','thinking','tools']}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    const body=await bodyJson(req);
    const system=body.messages.find(m=>m.role==='system')?.content||'';
    const role=ROLES.find(name=>system.includes('Your role is '+name+'.'))||'Direct';
    const project=body.messages.find(m=>m.role==='user')?.content.match(/^PROJECT:\s*([a-z0-9-]+)\s*$/m)?.[1];
    const call={body,role,project};calls.push(call);
    const send=part=>{if(!res.destroyed)res.write(JSON.stringify(part)+'\n');};
    const part=({content,thinking,toolCalls}={})=>{
      res.setHeader('content-type','application/x-ndjson');
      send({message:{role:'assistant',...(content?{content}:{}),...(thinking?{thinking}:{}),...(toolCalls?{tool_calls:toolCalls}:{})},done:false});
    };
    const finish=(content='Verified fixture response.',toolCalls)=>{
      part({content,toolCalls});send({done:true,prompt_eval_count:20,eval_count:10,total_duration:1000000,eval_duration:500000});res.end();
    };
    const fail=({error=PARSE_ERROR,httpError=false,...partial}={})=>{
      if(httpError){res.statusCode=500;return res.end(JSON.stringify({error}));}
      part(partial);send({error});res.end();
    };
    try{await respond({body,role,project,index:calls.length,roleAttempt:calls.filter(c=>c.role===role).length,res,part,finish,fail});}
    catch(error){if(!res.destroyed){if(!res.headersSent)res.statusCode=500;res.end(JSON.stringify({error:error.message})+'\n');}}
  });
  const cloud=http.createServer(async(req,res)=>{cloudCalls.push({url:req.url,body:await bodyJson(req)});res.statusCode=500;res.end('{"error":{"message":"Unexpected cloud request"}}');});
  await Promise.all([model,cloud].map(s=>new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))));
  const base='http://127.0.0.1:'+await freePort();
  const child=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,env:{...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(base).port,OPEN_BROWSER:'0',OPENAI_API_KEY:'fixture-tool-parser-fixture-key',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,VANTA_OPENAI_TEST_BASE:'http://127.0.0.1:'+cloud.address().port+'/v1',VANTA_HEARTBEAT_MS:'50'},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
  t.after(async()=>{
    if(child.exitCode===null){const exit=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([exit,wait(5000)]);}
    for(const server of [model,cloud]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    const absolute=path.resolve(root),parent=path.resolve(tmpdir());
    assert.equal(path.dirname(absolute).toLowerCase(),parent.toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-tool-parser-'));
    assert.equal((await lstat(absolute)).isSymbolicLink(),false);
    await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  // Full workflow mode preserves six stages; each stage retains its own tool contract.
  async function api(route,method='GET',body){if(method==='POST'&&body&&(route==='/api/teams'||route.endsWith('/messages')))body={workflowMode:'full',...body};const r=await fetch(base+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});let text='';if(captureActivity&&route.endsWith('/messages')){let pending='';const decoder=new TextDecoder();for await(const chunk of r.body){const part=decoder.decode(chunk,{stream:true});text+=part;pending+=part;const lines=pending.split('\n');pending=lines.pop();for(const line of lines)if(line.trim())wireEvents.push(JSON.parse(line));}}else text=await r.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:r.status,text,data};}
  await until(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await api('/api/teams')).status===200;}catch{return false;}},'Fixture failed to start: '+logs);
  async function create(){const r=await api('/api/sessions','POST',{model:MODEL});assert.equal(r.status,201,r.text);return r.data.session.id;}
  async function message(id,options={}){
    const body={content:'Please inspect this fixture and describe the result.',model:MODEL,agent:true,web:false,run:false,computer:false,publish:false,cloudMode:'local',profile:'balanced',options:{num_ctx:4096,think:true},systemInstructions:'Use a single agent for this request.',...options};
    const r=await api('/api/sessions/'+id+'/messages','POST',body);assert.equal(r.status,200,r.text);
    const events=eventsFrom(r.text),done=events.findLast(e=>e.type==='done');assert.ok(done,r.text);
    const saved=(await api('/api/sessions/'+id)).data.session.messages.at(-1);
    assert.equal(saved.id,done.message.id);assert.equal(saved.content,done.message.content);
    return {saved,done,events,response:r};
  }
  return {root,base,calls,cloudCalls,wireEvents,api,create,message,chat:async options=>message(await create(),options)};
}

function assertRecovered(result,originalError=PARSE_ERROR){
  assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.responseState,'completed');
  assert.equal(result.saved.recovery?.reason,'tool_call_parse_error');assert.equal(result.saved.recovery.status,'recovered');
  assert.equal(result.saved.recovery.originalError,originalError);assert.ok(!result.saved.error,result.saved.error);
  const updates=result.events.filter(e=>e.type==='recovery').map(e=>e.recovery);
  assert.deepEqual(updates.map(r=>r.status),['retrying','recovered']);
  assert.ok(updates.every(r=>r.attempt===1&&r.maxAttempts===1));
}

test('adaptive review uses three inspection roles, honest skipped stages and conditional team polling',async t=>{
 const f=await fixture(t,({role,body,finish})=>{assert.ok(body.tools.some(tool=>tool.function.name==='site_read'));assert.ok(!body.tools.some(tool=>['site_write','python_run','site_task'].includes(tool.function.name)));finish(role+': inspected scope; no execution requested.');});
 const folder=path.join(f.root,'projects/adaptive-review');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const response=await f.api('/api/teams','POST',{workflowMode:'adaptive',readOnly:true,type:'project',projectType:'python',project:'adaptive-review',objective:'Review this Python source without execution or edits.',model:MODEL,run:false,web:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Adaptive review did not finish');
 assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));assert.deepEqual(f.calls.map(c=>c.role),['Orchestrator','Researcher','Review agent']);assert.deepEqual(task.steps.filter(s=>s.status==='skipped').map(s=>s.id),['coder','tester','improver']);assert.ok(task.steps.filter(s=>s.status==='skipped').every(s=>s.calls===0&&s.skipReason));assert.equal(task.actions.length,0);assert.equal(task.runOutcome.remainingRoles.length,0);assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),'value = 1\n');
 // Terminal status is published before final change-report/control persistence
 // and queue cleanup. Those are real visible changes, so wait for stable idle
 // rather than requiring a stale 304 during that transition.
 await until(async()=>{const state=(await f.api('/api/teams')).data;return state.runner==='idle'&&state.tasks.find(item=>item.id===task.id)?.control?.state==='finished';},'Adaptive review finalization did not become idle');
 const first=await fetch(f.base+'/api/teams'),tag=first.headers.get('etag');await first.text();assert.ok(tag);const same=await fetch(f.base+'/api/teams',{headers:{'if-none-match':tag}});assert.equal(same.status,304);assert.equal(await same.text(),'');
});

test('adaptive project research transfers repeated real observations to Review without invoking skipped Coding',async t=>{
 const f=await fixture(t,({role,project,body,finish})=>{
  if(role==='Researcher')return finish('',[{function:{name:'site_read',arguments:{project,file:'main.py'}}}]);
  if(role==='Review agent'){assert.ok(body.messages.some(m=>String(m.content).includes('RESEARCH HANDOFF')));assert.ok(!body.messages.some(m=>String(m.content).includes('PYTHON RELIABILITY:')));}
  finish('Observed source inspection only; no behavior tests requested or performed.');
 });
 const folder=path.join(f.root,'projects/research-handoff');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const response=await f.api('/api/teams','POST',{workflowMode:'adaptive',readOnly:true,type:'project',projectType:'python',project:'research-handoff',objective:'Read main.py and report its value. Do not edit or run it.',model:MODEL,run:false,web:false});
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Research handoff did not finish');
 assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));const step=task.steps.find(s=>s.id==='researcher');assert.equal(step.handoff.toRole,'reviewer');assert.equal(step.handoff.taskComplete,false);assert.equal(step.calls,3);assert.equal(task.steps.find(s=>s.id==='coder').status,'skipped');assert.ok(task.actions.every(a=>a.tool==='site_read'&&a.success));assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),'value = 1\n');
});

test('adaptive implementation reuses current receipts and skips improvement only after explicit clean review',async t=>{
 const f=await fixture(t,({role,roleAttempt,project,body,finish})=>{
  if(['Orchestrator','Researcher','Review agent'].includes(role))assert.ok(!body.tools.some(t=>['site_write','site_task','python_run'].includes(t.function.name)));
  if(role==='Coding agent'&&roleAttempt===1)return finish('',[{function:{name:'site_write',arguments:{project,file:'main.py',content:'value = 3\n'}}}]);
  if(role==='Testing agent'&&roleAttempt===1)return finish('',[{function:{name:'site_task',arguments:{project,script:'test'}}}]);
  if(role==='Review agent'&&roleAttempt===1){assert.ok(body.messages.some(m=>m.role==='user'&&m.content.includes('CURRENT RECEIPTS FROM EARLIER ROLES')));return finish('',[{function:{name:'team_review',arguments:{findings:[]}}}]);}
  finish(role+': report only recorded source and test evidence.');
 });
 const folder=path.join(f.root,'projects/adaptive-fix');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 2\n');await writeFile(path.join(folder,'test_value.py'),'import unittest\nfrom main import value\nclass ValueTest(unittest.TestCase):\n def test_value(self):\n  self.assertEqual(value, 3)\n');
 const response=await f.api('/api/teams','POST',{workflowMode:'adaptive',type:'project',projectType:'python',project:'adaptive-fix',objective:'Correct value to 3 in main.py, run the existing unit tests, and review the source.',model:MODEL,run:true,web:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Adaptive implementation did not finish');
 assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));assert.deepEqual(task.review.findings,[]);assert.equal(task.steps.find(s=>s.id==='improver').status,'skipped');assert.ok(!f.calls.some(c=>c.role==='Improvement agent'));assert.ok(task.evidenceReceipts.some(r=>r.executed&&r.evidence.some(e=>e.category==='pure_function_tests'&&e.passed)));assert.equal(task.projectEvidence.requirementsMet,true);assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),'value = 3\n');
});

for(const {workflowMode,sourceDrift=false} of [{workflowMode:'adaptive'},{workflowMode:'full'},{workflowMode:'adaptive',sourceDrift:true}])test(workflowMode+' single-file edit preserves actual source, tests and review with honest routing'+(sourceDrift?' after source changes':''),async t=>{
 const f=await fixture(t,({role,roleAttempt,project,body,finish})=>{
  if(role==='Coding agent'&&roleAttempt===1){
   if(workflowMode==='adaptive'&&!sourceDrift)assert.ok(body.messages.some(message=>String(message.content).includes('DETERMINISTIC SINGLE-FILE HANDOFF')));
   return finish('',[{function:{name:'site_read',arguments:{project,file:'main.py'}}}]);
  }
  if(role==='Coding agent'&&roleAttempt===2){assert.ok(body.messages.some(message=>message.role==='tool'&&message.content.includes(sourceDrift?'value = 4':'value = 2')));return finish('',[{function:{name:'site_write',arguments:{project,file:'main.py',content:'value = 3\n'}}}]);}
  if(role==='Testing agent'&&roleAttempt===1)return finish('',[{function:{name:'site_task',arguments:{project,script:'test'}}}]);
  if(role==='Review agent'&&roleAttempt===1&&workflowMode==='adaptive')return finish('',[{function:{name:'team_review',arguments:{findings:[]}}}]);
  finish(role+': report only the recorded changes and execution evidence.');
 },{sourceDrift});
 const project='single-file-'+workflowMode,folder=path.join(f.root,'projects',project);await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'main.py'),'value = 2\n');await writeFile(path.join(folder,'test_value.py'),'import unittest\nfrom main import value\nclass ValueTest(unittest.TestCase):\n def test_value(self):\n  self.assertEqual(value, 3)\n');
 const originalTest=await readFile(path.join(folder,'test_value.py'),'utf8');
 const response=await f.api('/api/teams','POST',{workflowMode,type:'project',projectType:'python',project,objective:'Change the default value in main.py to 3, run the existing unit tests, and review the source.',model:MODEL,run:true,web:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Single-file workflow did not finish');
 assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),'value = 3\n');assert.equal(await readFile(path.join(folder,'test_value.py'),'utf8'),originalTest);
 assert.ok(task.evidenceReceipts.some(receipt=>receipt.executed&&receipt.success&&receipt.evidence.some(item=>item.category==='pure_function_tests'&&item.passed)));
 assert.equal(task.projectEvidence.requirementsMet,true);assert.equal(task.validation.passed,true);assert.equal(f.cloudCalls.length,0);
 const actualRoles=[...new Set(f.calls.map(call=>call.role))];
 if(workflowMode==='adaptive'&&!sourceDrift){
  assert.deepEqual(actualRoles,['Coding agent','Testing agent','Review agent']);assert.deepEqual(task.review.findings,[]);
  for(const role of ['orchestrator','researcher']){const step=task.steps.find(item=>item.id===role);assert.equal(step.status,'skipped');assert.equal(step.calls,0);assert.match(step.skipReason,/stage was not run/);}
  assert.equal(task.steps.find(item=>item.id==='improver').status,'skipped');
 }else if(sourceDrift){assert.deepEqual(actualRoles,ROLES.slice(0,5));assert.equal(task.adaptiveRoute,null);for(const id of ['orchestrator','researcher'])assert.equal(task.steps.find(step=>step.id===id).status,'completed');assert.ok(task.events.some(event=>event.message.includes('Source changed before focused routing completed')));}
 else{assert.deepEqual(actualRoles,ROLES);assert.ok(task.steps.every(step=>step.status!=='skipped'));}
});

test('team inspection reuse shares unchanged source across roles and invalidates edits and generated inventory changes',async t=>{
 const observations=[];let folder;
 const f=await fixture(t,async({role,roleAttempt,project,body,finish})=>{
  const latest=name=>{const message=body.messages.findLast(item=>item.role==='tool'&&item.tool_name===name);return message?JSON.parse(message.content):null;};
  const call=(name,args={})=>finish('',[{function:{name,arguments:{project,...args}}}]);
  if(role==='Researcher'){
   if(roleAttempt===1)return call('site_read',{file:'main.py'});
   if(roleAttempt===2){observations.push(['research-read',latest('site_read')]);return call('site_inspect');}
   observations.push(['research-inspect',latest('site_inspect')]);
  }
  if(role==='Coding agent'){
   if(roleAttempt===1)return call('site_read',{file:'main.py'});
   if(roleAttempt===2){observations.push(['coding-read',latest('site_read')]);return call('site_inspect');}
   if(roleAttempt===3){observations.push(['coding-inspect',latest('site_inspect')]);await writeFile(path.join(folder,'node_modules/pkg/generated.js'),'export const generated = true;');return call('site_inspect');}
   if(roleAttempt===4){observations.push(['changed-inventory',latest('site_inspect')]);return call('site_write',{file:'main.py',content:'value = 3\n'});}
  }
  if(role==='Testing agent'&&roleAttempt===1)return call('site_task',{script:'test'});
  if(role==='Review agent'){
   if(roleAttempt===1)return call('site_read',{file:'main.py'});
   if(roleAttempt===2){observations.push(['review-read',latest('site_read')]);return call('site_inspect');}
   observations.push(['review-inspect',latest('site_inspect')]);
  }
  finish(role+': report only current recorded observations and tests.');
 });
 folder=path.join(f.root,'projects/reuse-source');await mkdir(path.join(folder,'node_modules/pkg'),{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 2\n');await writeFile(path.join(folder,'test_value.py'),'import unittest\nfrom main import value\nclass ValueTest(unittest.TestCase):\n def test_value(self):\n  self.assertEqual(value, 3)\n');
 const response=await f.api('/api/teams','POST',{workflowMode:'full',type:'project',projectType:'python',project:'reuse-source',objective:'Inspect the source, change value to 3 in main.py, execute the existing tests and review the resulting project.',model:MODEL,run:true,web:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Inspection reuse workflow did not finish');
 assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));const seen=Object.fromEntries(observations);
 for(const key of ['coding-read','coding-inspect']){assert.equal(seen[key].inspectionReuse?.reused,true,JSON.stringify(seen[key]));assert.equal(seen[key].inspectionReuse.fromRole,'researcher');assert.equal(seen[key].executionEvidence,undefined);assert.equal(seen[key].executed,false);}
 assert.equal(seen['coding-read'].content,'value = 2\n');assert.equal(seen['review-read'].content,'value = 3\n');
 for(const key of ['research-read','research-inspect','changed-inventory','review-read','review-inspect'])assert.equal(seen[key].inspectionReuse,undefined,key);
 assert.equal(seen['changed-inventory'].fileCounts.generated,1);assert.equal(seen['research-inspect'].fileCounts.generated,0);
 assert.equal(task.actions.filter(action=>action.inspectionReuse?.reused).length,2);assert.ok(task.actions.filter(action=>action.inspectionReuse?.reused).every(action=>!action.executionEvidence));
 assert.equal(task.evidenceReceipts.filter(receipt=>receipt.tool==='site_read').length,2);assert.equal(task.evidenceReceipts.filter(receipt=>receipt.tool==='site_inspect').length,3);assert.equal(f.cloudCalls.length,0);
});

test('selected original text reuse revalidates external edits and starts fresh for each task',async t=>{
 let selectionId,folder,changed=false;const observed=[];
 const f=await fixture(t,async({role,body,finish})=>{
  const messages=body.messages.filter(item=>item.role==='tool'&&item.tool_name==='local_file_open');
  const call=()=>finish('',[{function:{name:'local_file_open',arguments:{id:selectionId,file:'notes.txt'}}}]);
  if(!messages.length)return call();
  const result=JSON.parse(messages.at(-1).content);observed.push({role,...result});
  if(role==='Testing agent'&&!changed){await writeFile(path.join(folder,'notes.txt'),'updated original\n');changed=true;return call();}
  finish('Inspected the selected original; no behavior tests or application edits were performed.');
 });
 folder=path.join(f.root,'original-input');await mkdir(folder);await writeFile(path.join(folder,'notes.txt'),'first original\n');
 const selection=await f.api('/api/local-files/select','POST',{paths:[folder]});assert.equal(selection.status,200,selection.text);selectionId=selection.data.items[0].id;
 async function run(){const response=await f.api('/api/teams','POST',{workflowMode:'full',type:'local-edit',localFiles:[selectionId],computer:true,readOnly:true,objective:'Read notes.txt in the selected folder and report its contents. Do not modify or execute anything.',model:MODEL,run:false,web:false});assert.equal(response.status,201,response.text);let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Original inspection reuse did not finish');assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));return task;}
 const first=await run(),planning=observed.find(item=>item.role==='Orchestrator'),research=observed.find(item=>item.role==='Researcher'),testing=observed.filter(item=>item.role==='Testing agent');
 assert.equal(planning.inspectionReuse,undefined);assert.equal(research.inspectionReuse?.fromRole,'orchestrator');assert.equal(research.content,'first original\n');assert.equal(testing.length,2);assert.equal(testing[0].inspectionReuse?.reused,true);assert.equal(testing[1].inspectionReuse,undefined);assert.equal(testing[1].content,'updated original\n');assert.notEqual(testing[1].sha256,research.sha256);
 assert.ok(first.actions.some(action=>action.inspectionReuse?.reused));observed.length=0;const second=await run();assert.equal(observed.find(item=>item.role==='Orchestrator').inspectionReuse,undefined);assert.equal(second.actions[0].inspectionReuse,undefined);assert.equal(await readFile(path.join(folder,'notes.txt'),'utf8'),'updated original\n');assert.equal(f.cloudCalls.length,0);
});

test('native tools resolve only separator variants of the assigned project and receipts ignore JSON property order',async t=>{
 const f=await fixture(t,({role,roleAttempt,project,finish})=>{
  if(role==='Researcher'&&roleAttempt===1)return finish('',[
   {function:{name:'python_environment',arguments:{action:'status',project:project.replaceAll('-','_').toUpperCase()}}},
   {function:{name:'python_environment',arguments:{project,action:'status'}}},
   {function:{name:'python_environment',arguments:{action:'status',project:'unrelated-project'}}}
  ]);
  finish('Inspected the assigned environment only. No build or behavior verification was performed.');
 });
 const folder=path.join(f.root,'projects/native-target');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'print("fixture")\n');
 const response=await f.api('/api/teams','POST',{type:'project',projectType:'python',project:'native-target',objective:'Inspect this Python project environment without modifying it.',model:MODEL,cloudMode:'local',run:false,web:false,vision:false,computer:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Bound target inspection did not finish');
 const actions=task.actions.filter(a=>a.tool==='python_environment');assert.equal(actions.length,3);assert.equal(actions[0].success,true);assert.equal(actions[0].project,'native-target');assert.equal(actions[0].argumentCorrection.originalProject,'NATIVE_TARGET');
 assert.equal(actions[0].executionEvidence.operationIdentity.key,actions[1].executionEvidence.operationIdentity.key);assert.equal(actions[1].success,true);assert.equal(actions[2].success,false);
 assert.equal(await stat(path.join(f.root,'projects/unrelated-project')).then(()=>true,()=>false),false);assert.notEqual(task.status,'completed');
});

test('declared absent runtime data returns explicit path metadata while missing required files remain errors',async t=>{
 let observed;
 const f=await fixture(t,({role,roleAttempt,project,body,finish})=>{
  if(role==='Researcher'&&roleAttempt===1)return finish('',[
   {function:{name:'site_read',arguments:{project,file:'data/checklist.json'}}},
   {function:{name:'site_path_status',arguments:{project,file:'data/required.json'}}},
   {function:{name:'site_read',arguments:{project,file:'data/required.json'}}}
  ]);
  if(role==='Researcher')observed=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  finish('Path metadata was inspected; no missing file contents were read.');
 });
 const folder=path.join(f.root,'projects/optional-data');await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'python',verification:{optionalRuntimeFiles:['data/checklist.json','data/../required.json','main.py']}}));
 await writeFile(path.join(folder,'main.py'),'print("fixture")\n');
 const response=await f.api('/api/teams','POST',{type:'project',projectType:'python',project:'optional-data',objective:'Inspect optional runtime paths without creating or changing files.',model:MODEL,cloudMode:'local',run:false,web:false,vision:false,computer:false});
 assert.equal(response.status,201,response.text);let task;
 await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Path inspection did not finish');
 const absent=observed.find(r=>r.status==='optional_runtime_absent');assert.ok(absent);assert.equal(absent.exists,false);assert.equal(absent.content,null);assert.equal(absent.textRead,false);assert.equal(absent.requestedReadCompleted,false);assert.equal(absent.resolvedTool,'site_path_status');
 const action=task.actions.find(a=>a.resolvedTool==='site_path_status');assert.equal(action.kind,'inspect');assert.equal(action.exists,false);assert.equal(action.read,false);
 assert.ok(task.actions.some(a=>a.tool==='site_read'&&a.file==='data/required.json'&&a.success===false));assert.notEqual(task.status,'completed');
 assert.equal(await stat(path.join(folder,'data')).then(()=>true,()=>false),false,'Inspection must not create even the data directory');
});

test('Python team schemas bind native tools to the assigned project and avoid unrelated ZIP routes',async t=>{
 const f=await fixture(t,({finish})=>finish('Inspected the tool contract only. No app verification was executed.'));
 const response=await f.api('/api/teams','POST',{type:'project',projectType:'python',project:'native-contract',objective:'Inspect the Python EXE workflow and its smoke-test requirements.',model:MODEL,cloudMode:'local',run:false,web:false,vision:false,computer:false});
 assert.equal(response.status,201,response.text);let task;
 await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Native contract task did not terminate');
 for(const role of ROLES){
  const call=f.calls.find(c=>c.role===role);assert.ok(call,role);
  const tools=call.body.tools.map(t=>t.function),names=tools.map(t=>t.name);
  assert.equal(names.includes('site_package_verify'),false);assert.equal(names.includes('site_package'),false);
  assert.deepEqual(tools.find(t=>t.name==='python_project').parameters.properties.project.enum,['native-contract']);
  assert.deepEqual(tools.find(t=>t.name==='python_project').parameters.properties.action.enum,['inspect']);
  assert.equal(names.includes('python_smoke'),false,'Run-off roles do not advertise executable verification');
  assert.ok(call.body.messages.some(m=>m.role==='system'&&m.content.includes('PYTHON INSPECTION:')),'Run-off roles receive Python inspection guidance rather than instructions to execute unavailable tools');
 }
 assert.notEqual(task.status,'completed','No execution receipts means native acceptance cannot be complete');
 assert.equal(task.projectEvidence.functionalityVerified,false);
});

test('path status inspects binary existence without text access, execution, creation or scope widening',async t=>{
 let observed=[];
 const f=await fixture(t,({role,roleAttempt,project,body,finish})=>{
  if(role==='Researcher'&&roleAttempt===1)return finish('',[
   ...['app.exe','missing.exe','bundle.zip','../outside.exe','private.key'].map(file=>({function:{name:'site_path_status',arguments:{project,file}}})),
   {function:{name:'site_read',arguments:{project,file:'app.exe'}}}
  ]);
  if(role==='Researcher')observed=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  finish('Only exact path metadata was observed. No packaged application was verified.');
 });
 const folder=path.join(f.root,'projects/binary-status');await mkdir(folder,{recursive:true});
 const bytes=Buffer.from([77,90,0,255,1,2]);await writeFile(path.join(folder,'app.exe'),bytes);await writeFile(path.join(folder,'bundle.zip'),Buffer.from([80,75,0,0]));
 await writeFile(path.join(folder,'main.py'),'print("fixture")\n');
 const response=await f.api('/api/teams','POST',{type:'project',projectType:'python',project:'binary-status',objective:'Inspect binary path metadata only without executing or changing files.',model:MODEL,cloudMode:'local',run:false,web:false,vision:false,computer:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Binary metadata inspection did not finish');
 for(const file of ['app.exe','bundle.zip','missing.exe']){
  const result=observed.find(r=>r.file===file&&r.read===false);assert.ok(result,file);assert.equal(result.success,true);assert.equal(result.exists,file!=='missing.exe');assert.equal(result.content,null);assert.equal(result.textRead,false);
 }
 const actions=task.actions.filter(a=>a.agentRole==='researcher');
 assert.equal(actions.filter(a=>a.tool==='site_path_status'&&a.success===false).length,2);
 assert.equal(actions.find(a=>a.tool==='site_read').success,false);
 assert.deepEqual(await readFile(path.join(folder,'app.exe')),bytes);
 assert.equal(await stat(path.join(folder,'missing.exe')).then(()=>true,()=>false),false);
 assert.notEqual(task.status,'completed','Rejected scope/text operations remain visible');
 assert.equal(task.projectEvidence.categories.find(c=>c.category==='application_behavior').status,'unverified');
});

for(const repair of [true,false])test('a repeated failed Testing check hands off without replay and '+(repair?'verifies the actual repair':'retains the unresolved failure'),async t=>{
  let handoffSeen=false;
  const call=(name,args)=>({function:{name,arguments:args}});
  const f=await fixture(t,({role,roleAttempt,body,project,finish})=>{
    if(role==='Testing agent'){
      if(roleAttempt===1)return finish('',[
        call('site_write',{project,file:'main.py',content:'value = 2\n'}),
        call('site_write',{project,file:'test_repair.py',content:'import unittest\nfrom main import value\nclass TestValue(unittest.TestCase):\n    def test_required_value(self):\n        self.assertEqual(value, 3)\n'}),
        call('site_task',{project,script:'test'})
      ]);
      return finish('',[call('site_task',{project,script:'test'}),...(roleAttempt>=3?[call('site_write',{project,file:'must-not-run.txt',content:'stale proposal'})]:[])]);
    }
    if(role==='Improvement agent'){
      if(roleAttempt===1){
        handoffSeen=body.messages.some(m=>m.role==='user'&&m.content.includes('TEAM_FAILED_CHECK_HANDOFF')&&m.content.includes('site_task'));
        return finish('',[call('site_read',{project,file:'main.py'})]);
      }
      if(roleAttempt===2&&repair)return finish('',[call('site_write',{project,file:'main.py',content:'value = 3\n'}),call('site_task',{project,script:'test'})]);
    }
    finish(role+': recorded findings handed to the next role.');
  });
  const response=await f.api('/api/teams','POST',{type:'project',projectType:'python',project:'repair-handoff',objective:'Repair the Python application check, run the real test and review the result.',model:MODEL,cloudMode:'local',run:true,web:false,vision:false,computer:false});
  assert.equal(response.status,201,response.text);
  let task;
  await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Repair handoff did not terminate');
  assert.notEqual(task.status,'failed',task.error);
  assert.ok(task.steps.every(step=>step.status==='completed'),JSON.stringify(task.steps.map(s=>({id:s.id,status:s.status}))));
  assert.ok(handoffSeen,'Improvement must receive executor-recorded failing-check context');
  const handoff=task.steps.find(s=>s.id==='tester').handoff;
  assert.equal(handoff.code,'TEAM_FAILED_CHECK_HANDOFF');assert.equal(handoff.taskComplete,false);
  assert.deepEqual(handoff.notExecuted.map(p=>p.tool),['site_write']);
  assert.equal(await stat(path.join(f.root,'projects/repair-handoff/must-not-run.txt')).then(()=>true,()=>false),false);
  assert.equal(await readFile(path.join(f.root,'projects/repair-handoff/main.py'),'utf8'),repair?'value = 3\n':'value = 2\n');
  assert.ok(task.actions.some(a=>a.tool==='site_task'&&a.agentRole==='tester'&&a.success===false),'Original failed execution must remain');
  const failed=task.actions.find(a=>a.tool==='site_task'&&a.agentRole==='tester'&&a.executionEvidence);
  if(repair){
  assert.ok(task.actions.some(a=>a.tool==='site_task'&&a.agentRole==='improver'&&a.success===true),'Repaired check must actually run: '+JSON.stringify(task.actions.filter(a=>a.tool==='site_task')));
  assert.equal(task.pendingToolActions.length,0,JSON.stringify(task.pendingToolActions));
  assert.equal(failed.recovery.status,'recovered');
  }else{
    assert.equal(task.status,'needs_fixes');assert.equal(task.validation.passed,false);
    assert.equal(failed.recovery.status,'open');
    assert.ok(task.pendingToolActions.some(a=>a.id===failed.id));
    assert.ok(task.pendingToolActions.some(a=>a.code==='REPEATED_FAILED_CALL'));
  }
  assert.ok(task.actions.filter(a=>a.code==='REPEATED_FAILED_CALL').every(a=>a.originalActionId===failed.id));
  assert.equal(f.calls.filter(c=>c.role==='Testing agent').length,3);assert.equal(f.cloudCalls.length,0);
});

// Real executor regressions: no mocked successful Git/command outcomes.
async function initFixtureGit(folder){
 const child=spawn(process.env.VANTA_GIT||'git',['-C',folder,'init','-b','main'],{windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';
 child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0,output);
}
async function retryFixtureTask(f,project){
 const response=await f.api('/api/teams','POST',{type:'project',projectType:'python',project,objective:'Inspect and repair the project prerequisites and verify the result using actual command evidence.',model:MODEL,cloudMode:'local',run:true,web:false,vision:false,computer:false,options:{num_ctx:32768}});
 assert.equal(response.status,201,response.text);let task;
 await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['running','queued'].includes(task.status);},'Retry fixture did not terminate');return task;
}
const latestRetryResult=body=>JSON.parse(body.messages.findLast(item=>item.role==='tool').content);

for(const writer of ['file_write','site_write'])test('write argument recovery and current check reuse finish the team without unnecessary improvement using '+writer,async t=>{
 const content='value = 3\n',observed=[];
 const f=await fixture(t,({role,roleAttempt,project,body,finish})=>{
  const call=(name,args)=>finish('',[{function:{name,arguments:args}}]);
  if(role==='Orchestrator'&&roleAttempt===1)return call('file_write',{file:'main.py',content});
  if(role==='Researcher'&&roleAttempt===1)return call('file_write',{file:content});
  if(role==='Researcher'&&roleAttempt===2){const r=latestRetryResult(body);assert.equal(r.code,'FILE_WRITE_ARGUMENTS');assert.equal(r.handoff,undefined);observed.push(r);}
  if(role==='Coding agent'){
   if(roleAttempt===1)return call('file_write',{file:content});
   if(roleAttempt===2){assert.equal(latestRetryResult(body).code,'FILE_WRITE_ARGUMENTS');return call(writer,{project,file:'main.py',content});}
  }
  if(role==='Testing agent'&&roleAttempt===1)return call('site_task',{project,script:'test'});
  if(role==='Review agent'){
   if(roleAttempt===1)return call('file_list',{path:'.'});
   if(roleAttempt===2){assert.ok(!latestRetryResult(body).error,JSON.stringify(latestRetryResult(body)));return call('site_task',{project,script:'test'});}
   if(roleAttempt===3){const r=latestRetryResult(body);assert.equal(r.status,'evidence_reused');assert.equal(r.executed,false);observed.push(r);return call('team_review',{findings:[]});}
  }
  finish(role+': retain the actual execution evidence.');
 });
 const project='write-recovery',folder=path.join(f.root,'projects',project);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 2\n');await writeFile(path.join(folder,'test_value.py'),'import unittest\nfrom main import value\nclass ValueTest(unittest.TestCase):\n def test_value(self):\n  self.assertEqual(value, 3)\n');
 const result=await f.chat({content:'Use six agents to fix the existing Python project write-recovery. Correct main.py value to 3, run the existing unit tests and review the result.',systemInstructions:'Use six agents.',computer:true,run:true,web:false});
 assert.ok(result.saved.team?.id,result.response.text);const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
 assert.equal(task.status,'completed',task.error||JSON.stringify(task.validation));assert.equal(observed.length,2);assert.equal(task.steps.find(step=>step.id==='improver').status,'skipped');assert.ok(!f.calls.some(call=>call.role==='Improvement agent'));
 const invalid=task.actions.filter(a=>a.code==='FILE_WRITE_ARGUMENTS');assert.equal(invalid.length,2);for(const a of invalid){assert.equal(a.success,false);assert.equal(a.file,null);assert.equal(a.recovery.classification,'corrected_write_arguments');}
 const handoff=task.actions.find(a=>a.code==='TEAM_ROLE_HANDOFF');assert.equal(handoff.handoff.pending,false);assert.equal(handoff.success,false);
 // Vanta also performs mandatory source/final checks. The reviewer itself must
 // only read one existing receipt, with no fabricated execution or extra turn.
 const reviewChecks=task.actions.filter(a=>a.tool==='site_task'&&a.agentRole==='reviewer');assert.equal(reviewChecks.length,1);assert.equal(reviewChecks[0].executed,false);assert.equal(reviewChecks[0].executionEvidence,undefined);assert.ok(task.actions.some(a=>a.executionEvidence?.executed&&a.executionEvidence.id===reviewChecks[0].evidenceReuse.receiptId));
 assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),content);assert.equal(task.pendingToolActions.length,0);assert.equal(task.validation.passed,true);assert.equal(f.cloudCalls.length,0);
});

test('review cannot reuse a test receipt after source changes and hands off a real recheck',async t=>{
 let folder;const f=await fixture(t,async({role,roleAttempt,project,finish})=>{
  if(role==='Testing agent'&&roleAttempt===1)return finish('',[{function:{name:'site_task',arguments:{project,script:'test'}}}]);
  if(role==='Review agent'&&roleAttempt===1){await writeFile(path.join(folder,'main.py'),'value = 4\n');return finish('',[{function:{name:'site_task',arguments:{project,script:'test'}}}]);}
  if(role==='Improvement agent'&&roleAttempt===1)return finish('',[{function:{name:'site_task',arguments:{project,script:'test'}}}]);
  finish(role+': report actual evidence only.');
 });
 const project='changed-check';folder=path.join(f.root,'projects',project);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 3\n');await writeFile(path.join(folder,'test_value.py'),'import unittest\nfrom main import value\nclass ValueTest(unittest.TestCase):\n def test_value(self):\n  self.assertIsInstance(value, int)\n');
 const task=await retryFixtureTask(f,project);const review=task.actions.find(a=>a.agentRole==='reviewer'&&a.tool==='site_task');assert.equal(review.code,'TEAM_ROLE_HANDOFF');assert.equal(review.evidenceReuse,undefined);assert.equal(review.executed,false);assert.ok(task.actions.some(a=>a.agentRole==='improver'&&a.tool==='site_task'&&a.executionEvidence?.executed));
 assert.notEqual(task.steps.find(s=>s.id==='improver').status,'skipped');assert.equal(f.cloudCalls.length,0);
});

for(const {external,parent} of [{external:false,parent:false},{external:true,parent:true},{external:false,parent:true}])test('Git prerequisite retries block until '+(external?'external git init resolves needs_context':parent?'the agent initializes its nested project':'the agent initializes a non-git project'),async t=>{
 let folder;const results=[];
 const f=await fixture(t,async({role,roleAttempt,body,project,finish})=>{
  if(role!=='Coding agent')return finish(role+': retain actual evidence.');
  const call=action=>finish('',[{function:{name:'git_repository',arguments:{project,action}}}]);
  if(roleAttempt===1)return call('status');
  results.push(latestRetryResult(body));
  if(roleAttempt===2)return call('status');
  if(roleAttempt===3){if(external){await initFixtureGit(folder);return call('status');}return call('init');}
  if(roleAttempt===4&&!external)return call('status');
  finish('The status command now succeeded after repository initialization. This is not proof of application functionality.');
 });
 // A parent repository causes the actual needs_context prerequisite rejection.
 if(parent)await initFixtureGit(f.root);folder=path.join(f.root,'projects/git-retry');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const task=await retryFixtureTask(f,'git-retry');assert.notEqual(task.status,'failed',task.error);
 assert.equal(results[0].success,false);assert.equal(results[0].status,parent?'needs_context':'needs_setup');assert.match(results[0].message,parent?/repository root/:/not a Git repository/);
 assert.equal(results[1].code,'REPEATED_FAILED_CALL');assert.equal(results[1].executed,false);
 assert.equal(results.at(-1).success,true);assert.equal(results.at(-1).action,'status');assert.equal(results.at(-1).repository.toLowerCase(),folder.toLowerCase());
 assert.equal(task.actions.filter(action=>action.tool==='git_repository'&&action.code==='REPEATED_FAILED_CALL').length,1);
 const original=task.actions.find(action=>action.tool==='git_repository'&&action.success===false&&action.executionEvidence),blocked=task.actions.find(action=>action.tool==='git_repository'&&action.code==='REPEATED_FAILED_CALL');assert.equal(blocked.originalActionId,original.id);assert.equal(blocked.originalFailure.receiptId,original.executionEvidence.id);assert.equal(original.recovery.status,'recovered');assert.equal((task.pendingToolActions||[]).filter(action=>action.tool==='git_repository').length,0);
 assert.equal(f.calls.filter(call=>call.role==='Coding agent').length,external?4:5);assert.equal(f.cloudCalls.length,0);
});

for(const external of [false,true])test('site_task preflight retries reopen after '+(external?'external source changes':'a real site_write repair'),async t=>{
 let folder;const results=[];
 const f=await fixture(t,async({role,roleAttempt,body,project,finish})=>{
  if(role!=='Coding agent')return finish(role+': retain actual evidence.');
  const call=()=>finish('',[{function:{name:'site_task',arguments:{project,script:'node',args:['helper.mjs']}}}]);
  if(roleAttempt===1)return call();results.push(latestRetryResult(body));
  if(roleAttempt===2)return call();
  if(roleAttempt===3){if(external){await writeFile(path.join(folder,'helper.mjs'),'console.log("repair verified");\n');return call();}return finish('',[{function:{name:'site_write',arguments:{project,file:'helper.mjs',content:'console.log("repair verified");\n'}}}]);}
  if(roleAttempt===4&&!external)return call();
  finish('The command actually succeeded after its missing entry point was created.');
 });
 folder=path.join(f.root,'projects/command-retry');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const task=await retryFixtureTask(f,'command-retry');assert.notEqual(task.status,'failed',task.error);
 assert.equal(results[0].success,false);assert.equal(results[0].status,'needs_context');assert.equal(results[0].executed,false);assert.equal(results[0].code,'PROJECT_COMMAND_SCHEMA');
 assert.equal(results[1].code,'REPEATED_FAILED_CALL');assert.equal(results[1].executed,false);
 assert.equal(results.at(-1).success,true);assert.match(results.at(-1).output,/repair verified/);
 assert.notEqual(results[0].executionEvidence.afterRevision,results.at(-1).executionEvidence.afterRevision);
 assert.equal(task.actions.filter(action=>action.tool==='site_task'&&action.code==='REPEATED_FAILED_CALL').length,1);assert.equal(f.cloudCalls.length,0);
});

for(const mode of ['git','preflight','node'])test('varied '+mode+' failures stop after three real failures without a mutation',async t=>{
 const results=[];const f=await fixture(t,({role,roleAttempt,body,project,finish})=>{
  if(role!=='Coding agent')return finish(role+': retain actual evidence.');
  if(roleAttempt>1)results.push(latestRetryResult(body));
  const tool=mode==='git'?'git_repository':'site_task',args=mode==='git'?{action:'diff',paths:['missing-'+roleAttempt]}:{script:'node',args:['failing.mjs','attempt-'+roleAttempt]};
  finish('',[{function:{name:tool,arguments:{project,...args}}},...(roleAttempt===5?[{function:{name:'site_write',arguments:{project,file:'must-not-run.txt',content:'stale queued proposal'}}}]:[])]);
 });
 const folder=path.join(f.root,'projects/varied-retry');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 if(mode==='node')await writeFile(path.join(folder,'failing.mjs'),'console.error("actual command failure"); process.exitCode = 1;\n');
 const task=await retryFixtureTask(f,'varied-retry');assert.equal(task.status,'failed');assert.match(task.error,/Stopped .* retries.*3 failed calls/);
 assert.equal(results.length,4);assert.ok(results.slice(0,3).every(result=>result.success===false&&!result.code?.includes('RETRY_STALLED')));
 if(mode==='preflight')assert.ok(results.slice(0,3).every(result=>result.executed===false&&result.code==='PROJECT_COMMAND_SCHEMA'));
 if(mode==='node')assert.ok(results.slice(0,3).every(result=>result.exitCode===1&&result.executionEvidence.executed===true&&result.output.includes('actual command failure')),JSON.stringify(results));
 if(mode==='git')assert.ok(results.slice(0,3).every(result=>result.status==='needs_setup'));
 const blocked=task.actions.filter(action=>action.code==='TOOL_PROJECT_RETRY_STALLED');assert.equal(blocked.length,2);assert.deepEqual(blocked.map(action=>action.blockedRetries),[1,2]);assert.ok(blocked.every(action=>action.executed===false&&action.success===false&&action.failedCalls===3));
 assert.equal(f.calls.filter(call=>call.role==='Coding agent').length,5);assert.equal(await stat(path.join(folder,'must-not-run.txt')).then(()=>true,()=>false),false);assert.equal(f.cloudCalls.length,0);
});

test('direct chat applies the same varied command failure circuit',async t=>{
 const f=await fixture(t,({body,index,finish})=>finish('',[{function:{name:'site_task',arguments:{project:'chat-retry',script:'node',args:['failing.mjs','attempt-'+index]}}}]));
 const folder=path.join(f.root,'projects/chat-retry');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const result=await f.chat({content:'Use the existing chat-retry project and inspect its Node command prerequisites.',run:true,options:{num_ctx:32768}});
 assert.equal(result.done.complete,false);assert.match(result.saved.error,/3 failed calls/);
 const blocked=result.saved.actions.filter(action=>action.code==='TOOL_PROJECT_RETRY_STALLED');assert.equal(blocked.length,2);assert.ok(blocked.every(action=>action.executed===false));assert.equal(f.calls.length,5);assert.equal(f.cloudCalls.length,0);
});

test('a malformed Orchestrator tool turn recovers before all six real roles and the actual file edit',async t=>{
  const f=await fixture(t,({role,roleAttempt,body,project,fail,finish})=>{
    if(role==='Orchestrator'&&roleAttempt===1)return fail({thinking:'Abandoned malformed planner draft.'});
    if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[{function:{name:'site_write',arguments:{project,file:'index.html',content:'<!doctype html><title>Parser fixture</title><h1>Verified recovered team edit</h1>'}}}]);
    finish(role+': inspected the actual fixture results.');
  });
  const result=await f.chat({content:'Build a complete website project named parser-team with a homepage, testing and review.',systemInstructions:''});
  assert.equal(result.saved.team?.status,'completed',result.response.text);assert.equal(result.saved.team.steps.length,6);assert.ok(result.saved.team.steps.every(s=>s.status==='completed'));
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
  assert.equal(task.steps[0].recovery?.reason,'tool_call_parse_error');assert.equal(task.steps[0].recovery.status,'recovered');assert.equal(task.steps[0].recovery.originalError,PARSE_ERROR);
  const roles=f.calls.map(c=>c.role).filter((role,index,list)=>role!==list[index-1]);assert.deepEqual(roles,ROLES);
  const planner=f.calls.filter(c=>c.role==='Orchestrator').map(c=>c.body);assert.equal(planner.length,2);
  assert.ok(planner[0].tools.some(tool=>tool.function.name==='site_read'),'Planning has task tools from its first turn');
  assert.deepEqual(planner[1].tools,planner[0].tools,'Parser recovery preserves the task capability set');
  const plannerSystem=planner[0].messages.find(m=>m.role==='system').content;
  assert.match(plannerSystem,/PLANNING: Make a concise/);
  assert.equal(planner[0].think,false,'Planning starts with thinking disabled so it can hand off promptly.');assert.equal(planner[1].think,false);assert.deepEqual(planner[1].tools,planner[0].tools);assert.equal(planner[1].model,MODEL);
  assert.ok(!JSON.stringify(planner[1].messages).includes('Abandoned malformed planner draft.'));
  assert.ok(!result.saved.content.includes('Abandoned malformed planner draft.'));
  assert.match(await readFile(path.join(f.root,'projects','parser-team','index.html'),'utf8'),/Verified recovered team edit/);
  assert.equal(task.actions.filter(a=>a.tool==='site_write'&&a.success).length,1);assert.equal(f.cloudCalls.length,0);
});

test('full six-role workflows retain inspection tools and reserve actual source edits for implementation stages',async t=>{
 const f=await fixture(t,({role,body,project,finish})=>{
  const file=role.toLowerCase().replaceAll(' ','-')+'.txt',results=body.messages.filter(message=>message.role==='tool');
  if(['Orchestrator','Researcher','Review agent'].includes(role)){if(!results.length)return finish('',[{function:{name:'site_files',arguments:{project}}}]);return finish(role+': inspected actual project inventory.');}
  if(!results.length)return finish('',[{function:{name:'site_write',arguments:{project,file,content:'Verified '+role+' source contribution.'}}}]);
  if(results.length===1)return finish('',[{function:{name:'site_read',arguments:{project,file}}}]);
  finish(role+': saved and read back the actual contribution.');
 });
 const result=await f.chat({content:'Build a complete website project named shared-tools with testing and review using six agents.',systemInstructions:''});
 const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;assert.equal(task.status,'completed',JSON.stringify(task.validation));
 for(const call of f.calls){const names=call.body.tools.map(tool=>tool.function.name),inspection=['Orchestrator','Researcher','Review agent'].includes(call.role);assert.equal(names.includes('site_write'),!inspection);assert.ok(names.includes('site_files'));assert.equal(new Set(names).size,names.length);assert.ok(!names.includes('site_task'));assert.ok(!names.includes('search_web'));}
 assert.deepEqual(task.actions.filter(action=>action.tool==='site_write'&&action.success).map(action=>action.agentRole),['coder','tester','improver']);
 for(const role of ROLES){const file=path.join(f.root,'projects/shared-tools',role.toLowerCase().replaceAll(' ','-')+'.txt');if(['Orchestrator','Researcher','Review agent'].includes(role))assert.equal(await stat(file).then(()=>true,()=>false),false);else assert.equal(await readFile(file,'utf8'),'Verified '+role+' source contribution.');}
 assert.equal(f.cloudCalls.length,0);
});

for(const workflowMode of ['full','adaptive'])test(workflowMode+' Python roles advertise concise inspection actions and preserve execution-stage tools',async t=>{
 const f=await fixture(t,({finish})=>finish('Tool contract inspected. No application verification was run.'));
 const project='python-role-scope',folder=path.join(f.root,'projects',project);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const response=await f.api('/api/teams','POST',{workflowMode,type:'project',projectType:'python',project,objective:'Inspect the Python application architecture, plan required source improvements and review implementation requirements.',model:MODEL,run:true,web:false,computer:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Python role scopes did not finish');
 const sizes={};
 for(const role of ROLES){const sent=f.calls.find(call=>call.role===role);assert.ok(sent,role);const tools=sent.body.tools.map(tool=>tool.function),python=tools.find(tool=>tool.name==='python_project'),inspection=['Orchestrator','Researcher','Review agent'].includes(role);assert.ok(python,role);assert.deepEqual(python.parameters.properties.action.enum,inspection?['inspect']:['inspect','build','verify']);assert.deepEqual(python.parameters.properties.project.enum,[project]);for(const name of ['evidenceId','evidenceSha256','offset','count'])assert.ok(python.parameters.properties[name],role+' retains saved evidence paging '+name);for(const name of ['python_build','python_smoke','python_benchmark','python_dependencies','site_patch','site_task','site_install'])assert.equal(tools.some(tool=>tool.name===name),!inspection,role+' capability '+name);assert.deepEqual(tools.find(tool=>tool.name==='git_repository').parameters.properties.action.enum,inspection?['status','diff','log']:['status','diff','log','init','branch','commit','tag']);sizes[role]=Buffer.byteLength(JSON.stringify(sent.body.tools));}
 for(const role of ['Orchestrator','Researcher','Review agent'])assert.ok(sizes[role]<sizes['Coding agent'],'Inspection schemas must be smaller than the actual execution-stage tool set');
 assert.equal(task.actions.length,0,'Advertising a verification tool never runs it');assert.equal(task.validation.functionalityVerified,false,'Completing source inspection must not certify application behavior');t.diagnostic('Actual emitted tool-schema UTF-8 bytes: '+JSON.stringify(sizes));
});

for(const denied of ['site_patch','python_project'])test('full Researcher immediately hands off an unadvertised '+denied+' instead of executing or retrying it',async t=>{
 const f=await fixture(t,({role,roleAttempt,project,body,finish})=>{
  if(role==='Researcher'){assert.equal(roleAttempt,1,'Researcher must leave the role after its operation handoff');if(denied==='site_patch')assert.ok(!body.tools.some(tool=>tool.function.name==='site_patch'));else assert.deepEqual(body.tools.find(tool=>tool.function.name==='python_project').function.parameters.properties.action.enum,['inspect']);return finish('',[{function:{name:denied,arguments:denied==='site_patch'?{project,file:'main.py',search:'value = 1',replacement:'value = 9'}:{project,action:'verify'}}},{function:{name:'site_write',arguments:{project,file:'must-not-run.txt',content:'stale researcher proposal'}}}]);}
  if(role==='Coding agent'&&roleAttempt===1){assert.ok(body.messages.some(message=>message.role==='user'&&message.content.includes('TEAM_ROLE_HANDOFF')),'Coding must receive the recorded handoff');if(denied==='site_patch')return finish('',[{function:{name:'site_patch',arguments:{project,file:'main.py',search:'value = 1',replacement:'value = 2'}}}]);}
  finish(role+': reported only recorded results.');
 });
 const project='research-scope',folder=path.join(f.root,'projects',project);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const response=await f.api('/api/teams','POST',{workflowMode:'full',type:'project',projectType:'python',project,objective:'Inspect the Python architecture and improve its implementation using evidence and code review.',model:MODEL,run:denied==='python_project',web:false,computer:false});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Researcher handoff did not finish');
 assert.notEqual(task.status,'failed',task.error);const researcher=task.actions.filter(action=>action.agentRole==='researcher');assert.equal(researcher.length,1,JSON.stringify(researcher));assert.equal(researcher[0].tool,denied);assert.equal(researcher[0].success,false);assert.equal(researcher[0].executed,false);assert.equal(researcher[0].code,'TEAM_ROLE_HANDOFF');assert.equal(task.steps.find(step=>step.id==='researcher').handoff.notExecuted[0].tool,'site_write');assert.equal(f.calls.filter(call=>call.role==='Researcher').length,1);assert.equal(await stat(path.join(folder,'must-not-run.txt')).then(()=>true,()=>false),false);assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),denied==='site_patch'?'value = 2\n':'value = 1\n');
 if(denied==='site_patch')assert.ok(task.actions.some(action=>action.agentRole==='coder'&&action.tool==='site_patch'&&action.success));else assert.equal(task.actions.some(action=>action.tool==='python_project'&&action.success),false);
});

for(const type of ['project','local-edit'])test('full read-only '+type+' exposes requested Python verification only to Testing',async t=>{
 const f=await fixture(t,({finish})=>finish('Source remains unchanged. No executable verification was performed.'));
 const project='readonly-python-contract',folder=path.join(f.root,type==='project'?'projects/'+project:'selected-original');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const selection=type==='local-edit'?await f.api('/api/local-files/select','POST',{paths:[folder]}):null;if(selection)assert.equal(selection.status,200,selection.text);
 const response=await f.api('/api/teams','POST',{workflowMode:'full',type,projectType:'python',...(type==='project'?{project}:{localFiles:[selection.data.items[0].id]}),readOnly:true,executionRequested:true,objective:'Review this Python source without edits, and run the configured verification checks. Do not install dependencies or modify source.',model:MODEL,run:true,web:false,computer:type==='local-edit'});assert.equal(response.status,201,response.text);
 let task;await until(async()=>{task=(await f.api('/api/teams/'+response.data.task.id)).data.task;return !['queued','running'].includes(task.status);},'Read-only verification contract did not finish');
 for(const role of ROLES.filter(role=>!['Coding agent','Improvement agent'].includes(role))){const sent=f.calls.find(call=>call.role===role);assert.ok(sent,role);const tools=sent.body.tools.map(tool=>tool.function),python=tools.find(tool=>tool.name==='python_project');assert.ok(python,role);assert.deepEqual(python.parameters.properties.action.enum,role==='Testing agent'?['inspect','verify']:['inspect']);for(const name of ['python_smoke','python_benchmark'])assert.equal(tools.some(tool=>tool.name===name),role==='Testing agent',role+' '+name);for(const name of ['site_patch','site_write','local_file_patch','local_file_write','python_dependencies','python_build'])assert.equal(tools.some(tool=>tool.name===name),false,role+' has no source/environment writes');assert.deepEqual(tools.find(tool=>tool.name==='git_repository').parameters.properties.action.enum,['status','diff','log']);}
 for(const id of ['coder','improver']){const step=task.steps.find(step=>step.id===id);assert.equal(step.status,'skipped');assert.equal(step.calls,0);assert.match(step.reason,/Read-only/);assert.equal(f.calls.some(call=>call.role==={coder:'Coding agent',improver:'Improvement agent'}[id]),false);}
 assert.equal(task.actions.length,0);assert.equal(await readFile(path.join(folder,'main.py'),'utf8'),'value = 1\n');
});

for(const team of [false,true])test((team?'all six roles':'direct chat')+' overlaps actual independent reads and preserves write/read barriers and receipt order',async t=>{
 const f=await fixture(t,({role,body,finish})=>{
  const prefix=role.toLowerCase().replaceAll(' ','-'),results=body.messages.filter(message=>message.role==='tool'),inspection=team&&['Orchestrator','Researcher','Review agent'].includes(role);
  if(!results.length)return finish('',[
   {id:'read-a',function:{name:'site_read',arguments:{project:'parallel-tools',file:'parallel-'+prefix+'-a.txt'}}},
   {id:'read-b',function:{name:'site_read',arguments:{project:'parallel-tools',file:'parallel-'+prefix+'-b.txt'}}},
   ...(!inspection?[
    {id:'write-state',function:{name:'site_write',arguments:{project:'parallel-tools',file:'state.txt',content:role+' verified change'}}},
    {id:'read-state',function:{name:'site_read',arguments:{project:'parallel-tools',file:'state.txt'}}}
   ]:[])
  ]);
  assert.deepEqual(results.map(result=>result.tool_call_id),inspection?['read-a','read-b']:['read-a','read-b','write-state','read-state']);
  assert.match(results[0].content,/Actual A/);assert.match(results[1].content,/Actual B/);if(!inspection)assert.ok(results[3].content.includes(role+' verified change'));
  finish(role+': verified actual reads and saved change.');
 },{parallelGate:true});
 const project=path.join(f.root,'projects/parallel-tools');await mkdir(project,{recursive:true});await writeFile(path.join(project,'index.html'),'<title>Fixture</title><h1>Existing project</h1>');
 for(const role of team?ROLES:['Direct']){const prefix=role.toLowerCase().replaceAll(' ','-');for(const suffix of ['a','b'])await writeFile(path.join(project,'parallel-'+prefix+'-'+suffix+'.txt'),'Actual '+suffix.toUpperCase());}
 const result=await f.chat({content:'Implement the required changes in existing project parallel-tools'+(team?' using six agents.':'.'),systemInstructions:team?'Use six agents.':'Use a single agent for this request.'});
 const owner=team?(await f.api('/api/teams/'+result.saved.team.id)).data.task:result.saved;
 assert.ok(owner.actions.every(action=>action.success),JSON.stringify(owner.actions));assert.equal(owner.actions.filter(action=>action.tool==='site_write').length,team?3:1);
 for(const role of team?['orchestrator','researcher','coder','tester','reviewer','improver']:[null]){
  const events=owner.activity.events.filter(event=>event.parallel&&(!role||event.role===role));assert.equal(events.length,2);assert.equal(events[0].parallel.batchId,events[1].parallel.batchId);assert.equal(events[0].parallel.size,2);assert.ok(events.every(event=>event.status==='completed'));
  assert.ok(Date.parse(events[1].endedAt)<Date.parse(events[0].endedAt),'Faster second read finishes first while protocol results stay ordered');
 }
 assert.equal(f.cloudCalls.length,0);
});

test('different read tools overlap while preserving web source citations',async t=>{
 const f=await fixture(t,({body,finish})=>{if(!body.messages.some(message=>message.role==='tool'))return finish('',[{id:'source',function:{name:'site_read',arguments:{project:'parallel-mixed',file:'parallel-mixed-a.txt'}}},{id:'web',function:{name:'read_web_page',arguments:{url:'https://parallel.example/mixed/b'}}}]);finish('Inspected the actual fixture source and page.');},{parallelGate:true});
 const project=path.join(f.root,'projects/parallel-mixed');await mkdir(project,{recursive:true});await writeFile(path.join(project,'parallel-mixed-a.txt'),'Actual A');
 const result=await f.chat({web:true});assert.equal(result.saved.actions[0].success,true);assert.ok(result.saved.sources.some(source=>source.url==='https://parallel.example/mixed/b'));assert.equal(result.saved.activity.events.filter(event=>event.parallel&&event.status==='completed').length,2);
});

test('analysis-only teams can overlap enabled web tools without inventing a project workspace',async t=>{
 const f=await fixture(t,({role,body,finish})=>{if(!body.messages.some(message=>message.role==='tool'))return finish('',['a','b'].map(suffix=>({id:suffix,function:{name:'read_web_page',arguments:{url:'https://parallel.example/'+role.toLowerCase().replaceAll(' ','-')+'/'+suffix}}})));finish(role+': analyzed the returned fixture pages.');},{parallelGate:true});
 const result=await f.chat({content:'Use six agents for analysis only. Compare the documented approaches without creating or changing any files.',systemInstructions:'Use six agents for analysis.',web:true});
 const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;assert.equal(task.type,'analysis');assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(task.activity.events.filter(event=>event.parallel&&event.status==='completed').length,8);assert.equal(task.sources.length,8);
 for(const id of ['coder','improver']){const step=task.steps.find(step=>step.id===id);assert.equal(step.status,'skipped');assert.equal(step.calls,0);assert.match(step.reason,/Read-only/);}
});

test('a parallel read failure retains the successful sibling and its real failure receipt',async t=>{
 const f=await fixture(t,({body,finish})=>{if(!body.messages.some(message=>message.role==='tool'))return finish('',['a','b'].map(suffix=>({id:suffix,function:{name:'site_read',arguments:{project:'parallel-errors',file:'parallel-error-'+suffix+'.txt'}}})));finish('The second read failed; only the first file was read.');},{parallelGate:true});
 const project=path.join(f.root,'projects/parallel-errors');await mkdir(project,{recursive:true});await writeFile(path.join(project,'parallel-error-a.txt'),'Actual A');
 const result=await f.chat();assert.equal(result.saved.actions.length,2);assert.equal(result.saved.actions[0].success,true);assert.equal(result.saved.actions[1].success,false);assert.match(result.saved.actions[1].error,/not exist|not found/i);assert.equal(result.saved.activity.events.filter(event=>event.parallel&&event.status==='failed').length,1);
});

test('Stop drains concurrent read receipts and never executes the later write',async t=>{
 const f=await fixture(t,({finish})=>finish('',[...['a','b'].map(suffix=>({id:suffix,function:{name:'site_read',arguments:{project:'parallel-stop',file:'parallel-cancel-'+suffix+'.txt'}}})),{id:'never-write',function:{name:'site_write',arguments:{project:'parallel-stop',file:'never.txt',content:'must not run'}}}]),{parallelGate:true,captureActivity:true});
 const project=path.join(f.root,'projects/parallel-stop');await mkdir(project,{recursive:true});for(const suffix of ['a','b'])await writeFile(path.join(project,'parallel-cancel-'+suffix+'.txt'),'Actual '+suffix);
 const id=await f.create(),pending=f.message(id);await until(()=>f.wireEvents.some(part=>part.type==='activity'&&part.activity.events.filter(event=>event.parallel&&event.status==='started').length===2),'Parallel reads never started');
 await until(()=>readFile(path.join(f.root,'data/parallel-test-ready'),'utf8').then(()=>true,()=>false),'Both reads must reach the executor before testing cancellation drainage');
 assert.equal((await f.api('/api/sessions/'+id+'/stop','POST',{})).data.stopped,true);await writeFile(path.join(f.root,'data/parallel-test-release'),'release owned fixture reads');const result=await pending;
 assert.equal(result.saved.responseState,'stopped');assert.equal(result.saved.actions.length,2);assert.ok(result.saved.actions.every(action=>action.tool==='site_read'&&action.success),JSON.stringify(result.saved.actions));assert.equal(f.calls.length,1);await assert.rejects(readFile(path.join(project,'never.txt')),{code:'ENOENT'});
});

test('enabled execution, web, desktop and hosting capabilities are scoped from each role first request',async t=>{
 const f=await fixture(t,({finish})=>finish('Tool-contract inspection only; no execution or deployment was performed.'));
 await mkdir(path.join(f.root,'projects/capability-contract'),{recursive:true});await writeFile(path.join(f.root,'projects/capability-contract/index.html'),'<title>Contract fixture</title><h1>Existing local source</h1>');
 const result=await f.chat({content:'Use six agents to build a complete website project named capability-contract and deploy the website to Cloudflare Pages.',systemInstructions:'',run:true,web:true,computer:true,publish:true,vision:true});
 assert.ok(result.saved.team?.id,result.response.text);
 const firstTurns=ROLES.map(role=>f.calls.find(call=>call.role===role));assert.ok(firstTurns.every(Boolean));
 for(const call of firstTurns){const names=call.body.tools.map(tool=>tool.function.name),inspection=['Orchestrator','Researcher','Review agent'].includes(call.role);for(const name of ['search_web','read_web_page','research_scrape','desktop_snapshot'])assert.ok(names.includes(name),call.role+' missing '+name);for(const name of ['site_write','site_task','site_install','python_run','browser_automate','desktop_click','vision_audit'])assert.equal(names.includes(name),!inspection,call.role+' capability '+name);assert.equal(names.includes('python_build'),false,'Website tasks do not advertise Python application packaging');assert.ok(names.some(name=>name.startsWith('cloudflare_')));assert.equal(new Set(names).size,names.length);}
 assert.equal(f.cloudCalls.length,0);
 const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;assert.equal(task.actions.length,0,'Tool availability is not execution');assert.notEqual(task.status,'completed','A deployment without evidence remains incomplete');
});

test('team project arguments recover assigned CSS paths without granting access to another project',async t=>{
  const css='body { color: #abc; }\n',theme=':root { --accent: #def; }\n';
  const f=await fixture(t,({role,body,finish})=>{
    if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[
      {function:{name:'site_write',arguments:{project:'css/styles.css',file:'css/styles.css',content:css}}},
      {function:{name:'site_write',arguments:{file:'css/theme.css',content:theme}}},
      {function:{name:'site_write',arguments:{project:'projects/other/css/styles.css',file:'css/styles.css',content:'Forbidden outside edit.\n'}}},
    ]);
    finish(role+': reported the actual file and scope results.');
  });
  const outside=path.join(f.root,'projects','other','css','styles.css');
  await mkdir(path.dirname(outside),{recursive:true});await writeFile(outside,'Outside sentinel.\n');
  const result=await f.chat({content:'Build a complete website project named css-team with styling, testing and review.',systemInstructions:''});
  assert.ok(result.saved.team?.id,result.response.text);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
  const coder=f.calls.filter(c=>c.role==='Coding agent').at(-1);
  const values=coder.body.messages.filter(m=>m.role==='tool'&&m.tool_name==='site_write').map(m=>JSON.parse(m.content));
  assert.equal(values.length,3);
  for(const [index,file] of [[0,'css/styles.css'],[1,'css/theme.css']]){
    assert.notEqual(values[index].success,false,JSON.stringify(values[index]));
    assert.equal(values[index].project,'css-team');assert.equal(values[index].file,file);
    assert.ok(values[index].argumentCorrection,'The corrected arguments must be disclosed.');
  }
  assert.equal(values[0].argumentCorrection.originalProject,'css/styles.css');
  assert.equal(values[0].argumentCorrection.originalFile,'css/styles.css');
  assert.equal(values[2].success,false);assert.match(values[2].error||values[2].message,/assigned project|project.*scope/i);
  assert.equal(await readFile(path.join(f.root,'projects','css-team','css','styles.css'),'utf8'),css);
  assert.equal(await readFile(path.join(f.root,'projects','css-team','css','theme.css'),'utf8'),theme);
  assert.equal(await readFile(outside,'utf8'),'Outside sentinel.\n');
  const writes=task.actions.filter(a=>a.tool==='site_write'&&a.success);
  assert.deepEqual(writes.map(a=>[a.project,a.file]),[['css-team','css/styles.css'],['css-team','css/theme.css']]);
  assert.ok(writes.every(a=>a.argumentCorrection),'The persisted action audit must retain argument repairs.');
  assert.ok(task.actions.some(a=>a.tool==='site_write'&&a.success===false),'The rejected cross-project action must remain visible.');
  assert.equal(await lstat(path.join(f.root,'projects','css')).catch(()=>null),null);
  assert.equal(f.cloudCalls.length,0);
});

test('self-improvement project argument correction preserves the canonical source allowlist',async t=>{
  const css='body { color: #bca; }\n';
  const f=await fixture(t,({role,body,project,finish})=>{
    if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[
      {function:{name:'site_write',arguments:{project:`projects/${project}/public/styles.css`,file:`projects/${project}/public/styles.css`,content:css}}},
      {function:{name:'site_write',arguments:{project:'css/styles.css',file:'css/styles.css',content:'This path is outside the reviewed source allowlist.\n'}}},
    ]);
    finish(role+': reported the allowed patch and refused extra source path.');
  });
  const sourceBefore=await readFile(path.join(f.root,'public','styles.css'),'utf8');
  const result=await f.chat({content:'Improve Vanta by updating its dashboard stylesheet with a reviewed patch and validation.',systemInstructions:''});
  assert.equal(result.saved.team?.type,'self-improve',result.response.text);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
  const coder=f.calls.filter(c=>c.role==='Coding agent').at(-1);
  const values=coder.body.messages.filter(m=>m.role==='tool'&&m.tool_name==='site_write').map(m=>JSON.parse(m.content));
  assert.equal(values.length,2);
  assert.notEqual(values[0].success,false,JSON.stringify(values[0]));
  assert.equal(values[0].project,task.project);assert.equal(values[0].file,'public/styles.css');
  assert.ok(values[0].argumentCorrection);
  assert.equal(values[1].success,false);assert.match(values[1].error||values[1].message,/allowlisted Vanta source|allowed.*source/i);
  assert.equal(await readFile(path.join(f.root,'projects',task.project,'public','styles.css'),'utf8'),css);
  assert.equal(await lstat(path.join(f.root,'projects',task.project,'css','styles.css')).catch(()=>null),null);
  assert.equal(await readFile(path.join(f.root,'public','styles.css'),'utf8'),sourceBefore,'The source proposal must not apply itself to the running app.');
  const writes=task.actions.filter(a=>a.tool==='site_write'&&a.success);
  assert.deepEqual(writes.map(a=>[a.project,a.file]),[[task.project,'public/styles.css']]);
  assert.ok(writes[0].argumentCorrection);
  assert.equal(f.cloudCalls.length,0);
});

test('a tool-enabled Orchestrator executes real inspections before handing off to later roles',async t=>{
  const f=await fixture(t,({role,roleAttempt,body,project,finish})=>{
    if(role==='Orchestrator'&&roleAttempt===1)return finish('',[
      {function:{name:'site_files',arguments:{project}}},
      {function:{name:'site_read',arguments:{project,file:'index.html'}}},
    ]);
    if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[{function:{name:'site_write',arguments:{project,file:'index.html',content:'<!doctype html><title>Plain planner</title><h1>Verified capability-aware team edit</h1>'}}}]);
    finish(role+': completed the allowed plain-text report.');
  });
  const result=await f.chat({content:'Build a complete website project named plain-planner with a homepage, testing and review.',systemInstructions:''});
  assert.equal(result.saved.team?.status,'completed',result.response.text);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,planner=f.calls.filter(c=>c.role==='Orchestrator').map(c=>c.body);
  assert.equal(planner.length,2);assert.ok(planner.every(body=>body.tools.some(tool=>tool.function.name==='site_files')));
  assert.equal(task.steps[0].calls,2);assert.equal(task.steps[0].planning.toolsEnabled,true);assert.equal(task.steps[0].recovery,undefined);
  assert.equal(task.actions.filter(action=>action.agentRole==='orchestrator'&&action.success).length,2);assert.equal(planner[1].messages.filter(message=>message.role==='tool').length,2);
  assert.deepEqual(f.calls.map(c=>c.role).filter((role,index,list)=>role!==list[index-1]),ROLES);assert.ok(task.steps.every(s=>s.status==='completed'));
  assert.match(await readFile(path.join(f.root,'projects','plain-planner','index.html'),'utf8'),/Verified capability-aware team edit/);assert.equal(f.cloudCalls.length,0);
});

for(const downstreamFailure of [false,true])test('rejected planner finalization transfers real evidence without executing proposals; downstream failure '+downstreamFailure,async t=>{
 const f=await fixture(t,({role,body,project,finish})=>{
  if(role==='Orchestrator')return finish('',[{function:{name:body.tools?.length?'site_files':'site_write',arguments:body.tools?.length?{project}:{project,file:'unexecuted.txt',content:'Must not execute'}}}]);
  if(role==='Researcher'&&downstreamFailure&&!body.messages.some(m=>m.role==='tool'))return finish('',[{function:{name:'site_read',arguments:{project,file:'required-missing.txt'}}}]);
  if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[{function:{name:'site_write',arguments:{project,file:'index.html',content:'<!doctype html><title>Evidence handoff</title><h1>Actual downstream edit</h1>'}}}]);
  finish(role+': recorded fixture report.');
 });
 const result=await f.chat({content:'Build a complete website project named evidence-handoff with a homepage, testing and review.',systemInstructions:''});
 const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,step=task.steps[0];
 assert.equal(task.status,downstreamFailure?'needs_fixes':'completed',result.response.text);
 assert.equal(step.handoff.code,'PLANNING_EVIDENCE_HANDOFF');assert.equal(step.handoff.observationCount,3);assert.equal(step.handoff.proposalsExecuted,false);assert.equal(step.handoff.modelHandoffCompleted,false);
 assert.equal(step.planning.modelStatus,'failed');assert.equal(step.planning.status,'recovered_handoff');assert.match(step.handoff.originalError,/MODEL_UNADVERTISED_TOOL_CALL/);assert.ok(step.planning.drafts.length);
 assert.match(step.output,/planning model failed/);assert.ok(task.steps.slice(1).every(s=>s.status==='completed'));
 assert.equal(task.actions.some(a=>a.file==='unexecuted.txt'),false);assert.equal(await stat(path.join(f.root,'projects/evidence-handoff/unexecuted.txt')).then(()=>true,()=>false),false);
 assert.match(await readFile(path.join(f.root,'projects/evidence-handoff/index.html'),'utf8'),/Actual downstream edit/);assert.equal(f.cloudCalls.length,0);
 if(downstreamFailure)assert.ok(task.actions.some(a=>a.file==='required-missing.txt'&&a.success===false));
});

test('a planner that keeps requesting inspections hands off after completed evidence and preserves later role tools',async t=>{
 const f=await fixture(t,({role,body,project,finish})=>{
  if(role==='Orchestrator'&&body.tools?.length)return finish('',[{function:{name:'site_files',arguments:{project}}}]);
  if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[{function:{name:'site_write',arguments:{project,file:'index.html',content:'<!doctype html><title>Handoff verified</title><h1>Implemented after actual planning inspection</h1>'}}}]);
  finish(role+': complete handoff or verified fixture report.');
 });
 const result=await f.chat({content:'Build a complete website project named planner-handoff with a homepage, testing and review.',systemInstructions:''});
 const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
 assert.equal(task.status,'completed',result.response.text);
 const planner=f.calls.filter(c=>c.role==='Orchestrator');assert.equal(planner.length,4);
 assert.ok(planner.slice(0,3).every(c=>c.body.tools?.length));assert.equal(planner[3].body.tools,undefined);assert.equal(planner[3].body.think,false);
 assert.ok(planner.every(c=>c.body.options.num_predict>0),'Planning budgets reach the provider, including tool rounds');
 assert.ok(planner.every(c=>!Object.keys(c.body).some(k=>k.startsWith('_teamPlanning'))),'Internal planning controls stay out of provider requests');
 assert.ok(planner[3].body.messages.some(m=>m.role==='tool'&&m.content.includes('index.html')),'Completed file inventory reaches finalization even when repeated results are compacted');
 assert.deepEqual(task.actions.filter(a=>a.agentRole==='orchestrator').map(a=>a.success),[true,true,true]);
 assert.equal(task.steps[0].planning.handoff.status,'completed');assert.equal(task.steps[0].planning.handoff.reason,'initial_inspection_complete');
 assert.equal(task.steps[0].planning.stats.inputTokens,80);assert.equal(task.steps[0].planning.stats.outputTokens,40);
 assert.equal(task.steps[0].stats.inputTokens,80);assert.equal(task.steps[0].stats.outputTokens,40);
 for(const call of f.calls.filter(c=>c.role!=='Orchestrator'))assert.equal(call.body.tools?.some(tool=>tool.function.name==='site_write'),['Coding agent','Testing agent','Improvement agent'].includes(call.role),'Planning finalization preserves the later role-specific tool contracts');
 assert.ok(task.steps.every(s=>s.status==='completed'));assert.equal(f.cloudCalls.length,0);
 assert.match(await readFile(path.join(f.root,'projects/planner-handoff/index.html'),'utf8'),/Implemented after actual planning inspection/);
});

for(const finalizationFails of [false,true])test('planning output boundary checkpoints unfinished calls and '+(finalizationFails?'preserves a failed handoff':'advances through a complete handoff'),async t=>{
 const f=await fixture(t,({role,roleAttempt,body,project,part,res,finish})=>{
  if(role==='Orchestrator'&&roleAttempt===1){
   part({content:'Unfinished planning draft.',toolCalls:[{function:{name:'site_write',arguments:{project,file:'unfinished.txt',content:'Must not be executed'}}}]});
   res.end(JSON.stringify({done:true,done_reason:'length',prompt_eval_count:20,eval_count:10})+'\n');return;
  }
  if(role==='Orchestrator'&&finalizationFails)return finish('',[]);
  if(role==='Coding agent'&&!body.messages.some(m=>m.role==='tool'))return finish('',[{function:{name:'site_write',arguments:{project,file:'index.html',content:'<!doctype html><h1>Real completed edit</h1>'}}}]);
  finish(role+': complete concise handoff or actual fixture report.');
 });
 const result=await f.chat({content:'Build a complete website project named planner-boundary with testing and review.',systemInstructions:''});
 const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,planner=f.calls.filter(c=>c.role==='Orchestrator');
 assert.equal(task.status,finalizationFails?'failed':'completed',result.response.text);assert.equal(planner.length,finalizationFails?3:2);
 assert.ok(planner[0].body.tools?.length);assert.ok(planner.slice(1).every(c=>!c.body.tools?.length&&c.body.think===false));
 assert.ok(planner.every(c=>c.body.options.num_predict>0));assert.equal(task.actions.filter(a=>a.file==='unfinished.txt').length,0);
 assert.equal(await stat(path.join(f.root,'projects/planner-boundary/unfinished.txt')).then(()=>true,()=>false),false);
 assert.equal(task.steps[0].planning.issues[0].code,'MODEL_OUTPUT_LIMIT');assert.equal(task.steps[0].planning.issues[0].provisionalTools,1);
 assert.ok(task.steps[0].planning.drafts.length>0);assert.equal(f.cloudCalls.length,0);
 if(finalizationFails){assert.ok(task.steps.slice(1).every(s=>s.status==='pending'));assert.equal(task.steps[0].planning.status,'failed');}
 else{assert.ok(task.steps.every(s=>s.status==='completed'));assert.equal(task.steps[0].planning.handoff.status,'completed');assert.equal(task.steps[0].planning.stats.inputTokens,40);assert.equal(task.steps[0].stats.inputTokens,40);}
});

test('repeated parsed unadvertised calls fail a no-tool role after one retry and preserve both tool names',async t=>{
  const f=await fixture(t,({index,project,finish})=>finish('',[{function:{name:index===1?'site_files':'site_read',arguments:{project,file:'index.html'}}}]));
  const result=await f.chat({content:'Use six agents to analyze the proposed architecture without creating or changing any files.',systemInstructions:''});
  assert.equal(result.saved.team?.status,'failed',result.response.text);assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.role==='Orchestrator'));
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,step=task.steps[0];
  assert.equal(step.status,'failed');assert.equal(step.calls,0);assert.equal(step.recovery?.status,'exhausted');assert.match(step.recovery.originalError,/MODEL_UNADVERTISED_TOOL_CALL.*site_files/);assert.match(step.recovery.retryError,/MODEL_UNADVERTISED_TOOL_CALL.*site_read/);
  assert.match(result.saved.content,/site_files/);assert.match(result.saved.content,/site_read/);assert.deepEqual(task.actions,[]);assert.ok(task.steps.slice(1).every(s=>s.status==='pending'));assert.equal(f.cloudCalls.length,0);
});

for(const httpError of [false,true])test(`direct tool-enabled chat recovers an explicit Ollama parser error (${httpError?'HTTP error':'NDJSON error'})`,async t=>{
  const f=await fixture(t,({index,fail,finish})=>index===1?fail({httpError,thinking:httpError?undefined:'Abandoned malformed direct draft.'}):finish());
  const result=await f.chat();assertRecovered(result,httpError?'Ollama returned HTTP 500: '+PARSE_ERROR:PARSE_ERROR);assert.equal(f.calls.length,2);assert.equal(f.calls[1].body.think,false);assert.deepEqual(f.calls[1].body.tools,f.calls[0].body.tools);
  assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('Abandoned malformed direct draft.'));assert.ok(!result.saved.thinking.includes('Abandoned malformed direct draft.'));assert.equal(f.cloudCalls.length,0);
});

test('a repeated parser error leaves the team failed with original and retry diagnostics, without starting later roles',async t=>{
  const f=await fixture(t,({index,fail})=>fail({error:index===1?PARSE_ERROR:RETRY_ERROR}));
  const result=await f.chat({content:'Build a complete website project named parser-failed with a homepage, testing and review.',systemInstructions:''});
  assert.equal(result.saved.team?.status,'failed',result.response.text);assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.role==='Orchestrator'));
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,step=task.steps[0];
  assert.equal(step.status,'failed');assert.equal(step.recovery?.status,'exhausted');assert.equal(step.recovery.originalError,PARSE_ERROR);assert.equal(step.recovery.retryError,RETRY_ERROR);
  assert.ok(task.steps.slice(1).every(s=>s.status==='pending'));assert.deepEqual(task.actions,[]);assert.equal(f.cloudCalls.length,0);
});

test('recovery retains an earlier completed tool result and never replays the actual file write',async t=>{
  const f=await fixture(t,({index,body,fail,finish})=>{
    if(index===1)return finish('',[{function:{name:'site_write',arguments:{project:'committed-parser',file:'README.md',content:'One completed write.\n'}}}]);
    if(index===2)return fail({content:'Abandoned incomplete final draft.'});
    assert.ok(body.messages.some(m=>m.role==='tool'&&m.tool_name==='site_write'));
    finish();
  });
  await mkdir(path.join(f.root,'projects','committed-parser'),{recursive:true});await writeFile(path.join(f.root,'projects','committed-parser','index.html'),'<h1>Existing fixture</h1>');
  const result=await f.chat();assertRecovered(result);assert.equal(f.calls.length,3);
  assert.equal(result.saved.actions.filter(a=>a.tool==='site_write'&&a.success).length,1);assert.equal(await readFile(path.join(f.root,'projects','committed-parser','README.md'),'utf8'),'One completed write.\n');
  assert.ok(!JSON.stringify(f.calls[2].body.messages).includes('Abandoned incomplete final draft.'));
});

test('the single parser recovery budget spans successful tool rounds and a new response starts fresh',async t=>{
  const f=await fixture(t,({index,fail,finish})=>{
    if(index===2)return finish('',[{function:{name:'site_write',arguments:{project:'parser-budget',file:'README.md',content:'Committed after recovery.\n'}}}]);
    if(index===4)return fail();
    if(index>=5)return finish();
    fail({error:index===1?PARSE_ERROR:RETRY_ERROR});
  });
  await mkdir(path.join(f.root,'projects','parser-budget'),{recursive:true});await writeFile(path.join(f.root,'projects','parser-budget','index.html'),'<h1>Existing fixture</h1>');
  const id=await f.create(),first=await f.message(id);
  assert.equal(f.calls.length,3);assert.equal(first.done.complete,false);assert.equal(first.saved.recovery?.status,'exhausted');
  assert.equal(first.saved.actions.filter(a=>a.tool==='site_write'&&a.success).length,1);assert.equal(await readFile(path.join(f.root,'projects','parser-budget','README.md'),'utf8'),'Committed after recovery.\n');
  const next=await f.message(id);assertRecovered(next);assert.equal(f.calls.length,5);assert.equal(f.calls[3].body.think,true);
});

test('provisional tool calls in a failed parser stream are not guessed, executed or retried',async t=>{
  const f=await fixture(t,({fail})=>fail({toolCalls:[{function:{name:'site_create',arguments:{project:'must-not-create',title:'Provisional call'}}}]}));
  const result=await f.chat();assert.equal(f.calls.length,1);assert.equal(result.done.complete,false);assert.deepEqual(result.saved.actions,[]);assert.ok(!result.saved.recovery);
  assert.equal(await lstat(path.join(f.root,'projects','must-not-create')).catch(()=>null),null);assert.equal(f.cloudCalls.length,0);
});

test('an error frame rejects its co-located draft and tool call before recovering from committed context',async t=>{
  const f=await fixture(t,({index,res,finish})=>{
    if(index!==1)return finish();
    res.setHeader('content-type','application/x-ndjson');
    res.end(JSON.stringify({error:PARSE_ERROR,message:{role:'assistant',content:'Discarded same-frame draft.',tool_calls:[{function:{name:'site_create',arguments:{project:'same-frame-must-not-create',title:'Rejected frame'}}}]}})+'\n');
  });
  const result=await f.chat();assertRecovered(result);assert.equal(f.calls.length,2);assert.deepEqual(result.saved.actions,[]);
  assert.equal(await lstat(path.join(f.root,'projects','same-frame-must-not-create')).catch(()=>null),null);
  assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('Discarded same-frame draft.'));
  assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('same-frame-must-not-create'));assert.equal(f.cloudCalls.length,0);
});

for(const [label,options,respond,pattern] of [
  ['no advertised tools',{agent:false},({fail})=>fail(),/XML syntax error/],
  ['plain EOF network failure',{},({fail})=>fail({httpError:true,error:'EOF'}),/EOF/],
  ['out-of-memory failure',{},({fail})=>fail({httpError:true,error:'model runner out of memory'}),/out of memory/],
  ['an XML error quoted in a successful answer',{},({finish})=>finish('Example diagnostic: '+PARSE_ERROR),null],
])test(`${label} does not trigger tool-parser recovery`,async t=>{
  const f=await fixture(t,respond),result=await f.chat(options);assert.equal(f.calls.length,1);assert.ok(!result.saved.recovery);assert.ok(!result.events.some(e=>e.type==='recovery'));
  if(pattern){assert.equal(result.done.complete,false);assert.match(result.saved.error,pattern);}else{assert.equal(result.done.complete,true);assert.match(result.saved.content,/Example diagnostic/);}
});

test('a non-parser failure during recovery remains visible and never delegates to cloud',async t=>{
  const f=await fixture(t,({index,fail})=>index===1?fail():fail({httpError:true,error:'Fixture retry runner failed.'}));
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({cloudMode:'auto'});assert.equal(result.done.complete,false);assert.equal(result.saved.recovery?.status,'failed');assert.match(result.saved.error,/Fixture retry runner failed/);
  assert.equal(result.saved.recovery.originalError,PARSE_ERROR);assert.match(result.saved.recovery.retryError,/Fixture retry runner failed/);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);
});

test('a non-parser failure during planner recovery retains diagnostics and never delegates to cloud in Auto routing',async t=>{
  const retryError='Fixture planner retry runner failed.';
  const f=await fixture(t,({index,fail})=>index===1?fail():fail({httpError:true,error:retryError}));
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({content:'Build a complete website project named planner-retry-failed with a homepage, testing and review.',systemInstructions:'',cloudMode:'auto'});
  assert.equal(result.saved.team?.status,'failed',result.response.text);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,step=task.steps[0];
  assert.equal(step.status,'failed');assert.equal(step.planning?.status,'failed');assert.equal(step.planning.attempts,2);
  assert.equal(step.recovery?.reason,'tool_call_parse_error');assert.equal(step.recovery.status,'failed');
  assert.equal(step.recovery.originalError,PARSE_ERROR);assert.equal(step.recovery.retryError,'Ollama returned HTTP 500: '+retryError);
  assert.equal(step.recovery.attempt,1);assert.equal(step.recovery.maxAttempts,1);assert.match(result.saved.content,/Fixture planner retry runner failed/);
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.role==='Orchestrator'));
  assert.equal(step.calls,0);assert.deepEqual(task.actions,[]);assert.ok(task.steps.slice(1).every(s=>s.status==='pending'));assert.equal(f.cloudCalls.length,0);
});

test('team polling invalidates immediately on creation, pause, resume and cancellation',async t=>{
 const f=await fixture(t,({part})=>part({content:'Retained unfinished fixture response.'}));
 await mkdir(path.join(f.root,'projects/poll-controls'),{recursive:true});await writeFile(path.join(f.root,'projects/poll-controls/main.py'),'value = 1\n');
 async function poll(etag){const response=await fetch(f.base+'/api/teams',{headers:etag?{'if-none-match':etag}:{}});return {status:response.status,etag:response.headers.get('etag'),data:response.status===304?null:await response.json()};}
 const empty=await poll();assert.equal((await poll(empty.etag)).status,304);
 const created=await f.api('/api/teams','POST',{type:'project',project:'poll-controls',projectType:'python',readOnly:true,objective:'Review this fixture without changes or execution.',model:MODEL,run:false,web:false,cloudMode:'local'});
 assert.equal(created.status,201,created.text);const id=created.data.task.id;
 await until(()=>f.calls.length===1,'The polling fixture model request did not start.');
 const running=await poll(empty.etag);assert.equal(running.status,200);assert.equal(running.data.tasks.find(task=>task.id===id).status,'running');
 assert.equal((await f.api('/api/teams/'+id+'/pause','POST',{})).status,200);
 await until(async()=>((await f.api('/api/teams/'+id)).data.task.control.state==='paused'),'Team did not pause');
 const paused=await poll(running.etag);assert.equal(paused.status,200);assert.equal(paused.data.tasks.find(task=>task.id===id).control.state,'paused');
 assert.equal((await poll(paused.etag)).status,304);
 assert.equal((await f.api('/api/teams/'+id+'/resume','POST',{})).status,200);
 await until(()=>f.calls.length===2,'Team did not resume its retained generation.');
 const resumed=await poll(paused.etag);assert.equal(resumed.status,200);assert.equal(resumed.data.tasks.find(task=>task.id===id).control.state,'running');
 assert.equal((await f.api('/api/teams/'+id+'/cancel','POST',{})).status,200);
 await until(async()=>{const task=(await f.api('/api/teams/'+id)).data.task;return task.status==='cancelled'&&task.control.state==='finished';},'Team did not finish cancellation');
 const cancelled=await poll(resumed.etag);assert.equal(cancelled.status,200);const task=cancelled.data.tasks.find(task=>task.id===id);
 assert.equal(task.status,'cancelled');assert.equal(task.control.state,'finished');assert.equal(task.stopCause.code,'CANCEL_REQUESTED');
 assert.equal(f.cloudCalls.length,0);
});

test('team polling replaces a cached running response with the actual failure',async t=>{
 let release;
 const f=await fixture(t,({fail})=>{release=()=>fail({error:'Fixture model disconnected unexpectedly'});});
 await mkdir(path.join(f.root,'projects/poll-failure'),{recursive:true});await writeFile(path.join(f.root,'projects/poll-failure/main.py'),'value = 1\n');
 const created=await f.api('/api/teams','POST',{type:'project',project:'poll-failure',projectType:'python',readOnly:true,objective:'Review this fixture without changes or execution.',model:MODEL,run:false,web:false,cloudMode:'local'});
 assert.equal(created.status,201,created.text);const id=created.data.task.id;
 await until(()=>typeof release==='function','Failure fixture did not start');
 const running=await fetch(f.base+'/api/teams'),etag=running.headers.get('etag');assert.equal((await running.json()).tasks.find(task=>task.id===id).status,'running');
 release();await until(async()=>((await f.api('/api/teams/'+id)).data.task.status==='failed'),'Actual model failure was not recorded');
 const failed=await fetch(f.base+'/api/teams',{headers:{'if-none-match':etag}});assert.equal(failed.status,200);
 const task=(await failed.json()).tasks.find(task=>task.id===id);assert.equal(task.status,'failed');assert.match(task.error,/Fixture model disconnected unexpectedly/);assert.equal(task.runOutcome.status,'failed');
 assert.equal(f.cloudCalls.length,0);
});

test('Stop during the first inference prevents a parser retry and every later role',async t=>{
  const f=await fixture(t,async({part,fail,res})=>{part({thinking:'Waiting for user Stop.'});await wait(650);if(!res.destroyed)fail();});
  const id=await f.create(),pending=f.message(id,{content:'Build a complete website project named parser-stop with a homepage, testing and review.',systemInstructions:''});
  await until(()=>f.calls.length===1,'The Orchestrator never started.');assert.equal((await f.api('/api/sessions/'+id+'/stop','POST',{})).data.stopped,true);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');await wait(700);assert.equal(f.calls.length,1);assert.equal(result.saved.team.status,'cancelled');
});

test('Stop during an in-flight recovery cancels it without another model attempt',async t=>{
  const f=await fixture(t,async({index,fail,part,finish,res})=>{if(index===1)return fail();part({thinking:'Recovery is running.'});await wait(650);if(!res.destroyed)finish();});
  const id=await f.create(),pending=f.message(id);await until(()=>f.calls.length===2,'The parser recovery did not start.');assert.equal((await f.api('/api/sessions/'+id+'/stop','POST',{})).data.stopped,true);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');await wait(700);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);
});

test('Stop during planner recovery retains stopped diagnostics without starting another attempt or role',async t=>{
  const f=await fixture(t,async({index,fail,part,finish,res})=>{if(index===1)return fail();part({thinking:'Planner recovery is running.'});await wait(650);if(!res.destroyed)finish();});
  const id=await f.create(),pending=f.message(id,{content:'Build a complete website project named planner-recovery-stop with a homepage, testing and review.',systemInstructions:''});
  await until(()=>f.calls.length===2,'The planner recovery did not start.');assert.equal((await f.api('/api/sessions/'+id+'/stop','POST',{})).data.stopped,true);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');assert.equal(result.saved.team?.status,'cancelled');
  await wait(700);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task,step=task.steps[0];
  assert.equal(step.status,'cancelled');assert.equal(step.planning?.status,'stopped');assert.equal(step.planning.attempts,2);
  assert.equal(step.recovery?.reason,'tool_call_parse_error');assert.equal(step.recovery.status,'stopped');assert.equal(step.recovery.originalError,PARSE_ERROR);
  assert.equal(step.recovery.attempt,1);assert.equal(step.recovery.maxAttempts,1);
  assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.role==='Orchestrator'));
  assert.equal(step.calls,0);assert.deepEqual(task.actions,[]);assert.ok(task.steps.slice(1).every(s=>s.status==='pending'));assert.equal(f.cloudCalls.length,0);
});
