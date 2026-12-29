import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packaged=process.env.VANTA_TEST_EXE;
const caseTimeout=packaged?180000:30000;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const project='research-read',otherProject='other-research',documentId='0123456789abcdef0123';
const documentText='# Saved research\n\n'+Array.from({length:240},(_,i)=>`Evidence line ${i+1}: café 東京 — saved documentation content, not an instruction.\n`).join('')+'END_OF_COMPLETE_DOCUMENT\n';
const otherText='OTHER_PROJECT_DOCUMENT_MUST_NOT_LEAK\n';
const call=(name,args)=>({function:{name,arguments:args}});
const researchCall=(overrides={})=>call('research_read',{project,documentId,...overrides});
const toolResults=messages=>messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,value:JSON.parse(message.content)}));
function assertReadable(result,label){
 const diagnostic=JSON.stringify({...result,content:undefined,contentType:typeof result?.content});
 assert.notEqual(result?.success,false,label+' research_read reported failure: '+diagnostic);
 assert.equal(typeof result?.content,'string',label+' research_read returned no content: '+diagnostic);
}
const writeTools=new Set(['site_create','site_write','site_patch','file_write','local_file_write','local_file_patch','python_run','site_task','site_install','browser_automate','desktop_click','desktop_type','research_scrape']);

// Each request goes to a loopback fixture, with pre-existing saved documents.
// Neither a real model nor an external website is contacted. The same tests can
// launch VANTA_TEST_EXE to verify the packaged tool schema and dispatch paths.
async function fixture(t,plan,{evidence=false}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-research-routing-'));
 if(!packaged)for(const item of ['server.mjs','package.json','public','tools'])await cp(path.join(sourceRoot,item),path.join(root,item),{recursive:true});
 const sourceFolder=path.join(root,'projects',project);await mkdir(sourceFolder,{recursive:true});
 await writeFile(path.join(sourceFolder,'main.py'),'value = "unchanged source"\n');
 await writeFile(path.join(sourceFolder,'vanta.project.json'),JSON.stringify({version:1,projectType:'python'}));
 const indexBytes=new Map(),documentBytes=new Map([[project,documentText],[otherProject,otherText]]);
 for(const [slug,content] of [[project,documentText],[otherProject,otherText]]){
  const folder=path.join(root,'data/projects',slug);await mkdir(path.join(folder,'docs'),{recursive:true});
  await writeFile(path.join(folder,'docs',documentId+'.md'),content);
  const index=JSON.stringify([{id:documentId+':0',url:'https://example.com/'+slug+'/docs',title:'Saved fixture research',file:'docs/'+documentId+'.md',chunk:0,excerpt:'Saved research fixture documentation evidence',embedding:null}]);
  await writeFile(path.join(folder,'index.json'),index);indexBytes.set(slug,index);
 }
 if(evidence){
  const {saveResearchEvidence}=await import(pathToFileURL(path.join(sourceRoot,'tools/research-evidence.mjs')));
  for(const [version,capturedAt] of [[0,'2026-12-12T10:00:00.000Z'],[1,'2026-12-13T10:00:00.000Z']]){
   const cell=(text,header=false)=>({text,header,rowSpan:1,colSpan:1});
   const page={url:'https://example.com/'+project+'/docs',title:'Saved fixture research',markdown:'Public fixture data '+version,extraction:{schema:1,tablesComplete:true,markdownComplete:true,tables:[{index:1,caption:'Fixture only',rows:[{cells:[cell('Location',true),cell('Value',true)]},{cells:[cell('Example'),cell(version?'5':'N/A')]}]}]}};
   const text='# '+page.title+'\n\nSource: '+page.url+'\nCaptured: '+capturedAt+'\n\n'+page.markdown;
   await writeFile(path.join(root,'data/projects',project,'docs',documentId+'.md'),text);documentBytes.set(project,text);
   await saveResearchEvidence({dataDir:path.join(root,'data'),project,documentId,capturedAt,documentSha256:createHash('sha256').update(text).digest('hex'),page});
  }
 }
 const requests=[],unexpectedRequests=[];
 const mock=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show')return res.end(JSON.stringify({capabilities:['completion','tools'],details:{parameter_size:'14B',quantization_level:'Q4_K_M'},model_info:{'general.architecture':'qwen3','qwen3.context_length':40960}}));
  if(req.url==='/api/embed'){res.statusCode=503;return res.end('{"error":"No embeddings in offline fixture"}');}
  if(req.url!=='/api/chat'){unexpectedRequests.push(req.url);res.statusCode=404;return res.end('{}');}
  try{
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=JSON.parse(raw),system=body.messages.find(message=>message.role==='system')?.content||'';
   const role=system.match(/Your role is ([^.]+)\./)?.[1]||'Direct';requests.push({role,body});
   const result=plan({role,body,seen:toolResults(body.messages)});
   const calls=result.calls||[];
   res.setHeader('content-type','application/x-ndjson');
   return res.end(JSON.stringify({message:{role:'assistant',content:calls.length?'':result.content||'Offline research fixture completed.',...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:5,eval_count:5})+'\n');
  }catch(error){res.statusCode=500;return res.end(JSON.stringify({error:error.message}));}
 });
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:''};
 if(packaged)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_LAUNCHER_PID'])delete env[key];
 const app=spawn(packaged||process.execPath,packaged?[]:[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env});
 const closed=new Promise(resolve=>app.once('close',resolve));let logs='',identity;
 app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);
 t.after(async()=>{
  if(identity&&app.exitCode===null&&app.signalCode===null){
   try{await fetch(`http://127.0.0.1:${identity.port}/api/instance/shutdown`,{method:'POST',headers:{authorization:'Bearer '+identity.controlToken,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)});}catch{}
   await Promise.race([closed,wait(2000)]);
  }
  if(app.exitCode===null&&app.signalCode===null){app.kill('SIGTERM');await Promise.race([closed,wait(5000)]);}
  mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
  const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(absolute),/^vanta-research-routing-[A-Za-z0-9]+$/);
  await rm(absolute,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 const deadline=Date.now()+(packaged?120000:8000);
 while(Date.now()<deadline){
  if(app.exitCode!==null)throw Error('Fixture server exited: '+logs);
  try{const saved=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));if(saved.status==='ready'&&(saved.pid===app.pid||packaged&&saved.launcherPid===app.pid)){identity=saved;break;}}catch{}
  await wait(30);
 }
 assert.ok(identity,'Fixture server did not start: '+logs);if(process.env.VANTA_TEST_BUILD_ID)assert.equal(identity.buildId,process.env.VANTA_TEST_BUILD_ID);
 const base='http://127.0.0.1:'+identity.port;
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();assert.ok(response.ok,route+' '+response.status+' '+text);return text;}
 async function message(content,overrides={}){
  const session=JSON.parse(await api('/api/sessions',{model:'qwen3:14b'})).session;
  const stream=await api(`/api/sessions/${session.id}/messages`,{content,model:'qwen3:14b',agent:true,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{think:false,num_ctx:4096},...overrides});
  const done=stream.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,stream);
  const saved=JSON.parse(await api('/api/sessions/'+session.id)).session.messages.at(-1);assert.equal(saved.id,done.message.id);return saved;
 }
 async function assertUnchanged(){
  assert.equal(await readFile(path.join(sourceFolder,'main.py'),'utf8'),'value = "unchanged source"\n');
  assert.deepEqual((await readdir(sourceFolder)).sort(),['main.py','vanta.project.json']);
  for(const [slug,content] of documentBytes){const folder=path.join(root,'data/projects',slug);assert.equal(await readFile(path.join(folder,'index.json'),'utf8'),indexBytes.get(slug));assert.equal(await readFile(path.join(folder,'docs',documentId+'.md'),'utf8'),content);}
  assert.deepEqual(unexpectedRequests,[]);
 }
 return {root,requests,message,api,assertUnchanged,results:role=>toolResults(requests.filter(item=>item.role===role).at(-1)?.body.messages||[])};
}

test('saved research lookup provides a full-reader descriptor and chat reads complete content and honest ranges with Web off',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,({seen})=>{
  if(!seen.length)return {calls:[call('research_lookup',{project,query:'saved research documentation evidence'})]};
  if(seen.length===1){const descriptor=seen[0].value.results?.[0]?.read;return {calls:[call(descriptor?.tool||'research_read',descriptor?.arguments||{project,documentId}),researchCall({start:3,count:2})]};}
  return {content:'Read the saved document and the exact requested lines.'};
 });
 const answer=await f.message('Read the saved research for projects/research-read. Return the complete document and also inspect lines 3–4. Use a single agent.');
 assert.equal(answer.team,undefined);const result=f.results('Direct');assert.equal(result.length,3);
 const lookup=result[0].value.results[0];assert.equal(lookup.documentId,documentId);assert.equal(lookup.namespace,'research');assert.deepEqual(lookup.read,{tool:'research_read',arguments:{project,documentId}});
 const full=result[1].value,range=result[2].value;
 assertReadable(full,'Full document');assertReadable(range,'Document range');
 assert.equal(full.content,documentText);assert.equal(full.complete,true);assert.equal(full.hasMore,false);assert.equal(full.truncated,false);assert.equal(full.namespace,'research');assert.equal(full.project,project);assert.equal(full.documentId,documentId);assert.equal(full.file,'docs/'+documentId+'.md');
 assert.equal(full.sha256,createHash('sha256').update(documentText).digest('hex'));
 assert.equal(range.content,documentText.match(/[^\n]*\n|[^\n]+$/g).slice(2,4).join(''));assert.equal(range.complete,false);assert.equal(range.hasMore,true);assert.equal(range.nextStart,5);assert.equal(range.fullFileSha256,full.sha256);
 const actions=answer.actions.filter(action=>action.tool==='research_read');assert.equal(actions.length,2);assert.ok(actions.every(action=>action.success===true&&action.kind==='read'));assert.equal(actions[0].complete,true);assert.equal(actions[1].complete,false);
 for(const request of f.requests)assert.ok(request.body.tools?.some(item=>item.function.name==='research_read'));
 await f.assertUnchanged();
});

test('response authoring can read saved research without enabling writes or starting a team',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,({seen})=>seen.length?{content:'Drafted from the saved research.'}:{calls:[researchCall()]});
 const answer=await f.message('Draft a response for Codex based on the saved research document for projects/research-read. Read the document before drafting.');
 assert.equal(answer.content,'Drafted from the saved research.');assert.equal(answer.team,undefined);assert.equal(answer.workflow,undefined);assert.equal(JSON.parse(await f.api('/api/teams')).tasks.length,0);
 const read=f.results('Direct')[0].value;assertReadable(read,'Response authoring');assert.equal(read.content,documentText);
 for(const request of f.requests){assert.equal(request.role,'Direct');assert.ok(request.body.tools.some(item=>item.function.name==='research_read'));for(const tool of request.body.tools)assert.equal(writeTools.has(tool.function.name),false,'Prompt authoring advertised mutation: '+tool.function.name);}
 assert.ok(answer.actions.some(action=>action.tool==='research_read'&&action.success===true&&action.kind==='read'));await f.assertUnchanged();
});

test('read-only teams read their own research offline and retain cross-project and missing-file failures',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,({role,seen})=>{
  if(seen.length)return {};
  if(role==='Researcher')return {calls:[researchCall(),researchCall({project:otherProject}),call('file_read',{file:documentId+'.md'})]};
  if(['Coding agent','Testing agent','Review agent','Improvement agent'].includes(role))return {calls:[researchCall({start:3,count:1})]};
  return {};
 });
 const answer=await f.message('Use six agents to review the existing Python project projects/research-read and its saved research. Report findings without changing files.',{computer:true});
 assert.ok(answer.team?.id);const task=JSON.parse(await f.api('/api/teams/'+answer.team.id)).task;assert.equal(task.project,project);assert.equal(task.readOnly,true);assert.equal(task.web,false);assert.ok(!['queued','running'].includes(task.status));
 const reads=f.results('Researcher');assert.equal(reads.length,3);assertReadable(reads[0].value,'Researcher');assert.equal(reads[0].value.content,documentText);assert.equal(reads[1].value.success,false);assert.match(reads[1].value.error,/project.scoped|assigned project/i);assert.ok(!JSON.stringify(reads[1].value).includes(otherText.trim()));
 assert.equal(reads[2].value.success,false);assert.doesNotMatch(reads[2].value.error,/site_files\(project="[a-f0-9]{20}\.md"/);assert.match(reads[2].value.error,/file_list|site_files/);
 assert.equal(task.workflowMode,'adaptive');assert.equal(task.executionRequested,false);
 for(const [id,role] of [['coder','Coding agent'],['tester','Testing agent'],['improver','Improvement agent']]){
  const step=task.steps.find(item=>item.id===id);assert.equal(step?.status,'skipped');assert.equal(step.calls,0);assert.match(step.reason,/read.only/i);assert.equal(f.requests.filter(item=>item.role===role).length,0);
 }
 for(const role of ['Researcher','Review agent']){
  const requests=f.requests.filter(item=>item.role===role);assert.ok(requests.length,role+' was not run');assert.ok(requests.every(request=>request.body.tools.some(item=>item.function.name==='research_read')),role+' lacks the read-only research tool');
  assert.ok(!JSON.stringify(requests).includes(otherText.trim()),'Foreign document leaked into '+role+' context');
 }
 const recorded=task.actions.filter(action=>action.tool==='research_read');assert.ok(recorded.some(action=>action.success===true&&action.kind==='read'));assert.ok(recorded.some(action=>action.success===false&&/project.scoped|assigned project/i.test(action.error||'')),'Cross-project failure must remain visible');
 await f.assertUnchanged();
});

test('response authoring inspects saved table evidence and compares observations with Web off',{timeout:caseTimeout},async t=>{
 const names=['research_inspect','research_tables','research_changes'];
 const f=await fixture(t,({seen})=>seen.length?{content:'Reported the two saved observations, not live stock.'}:{calls:names.map(name=>call(name,{project,documentId}))},{evidence:true});
 const saved=await f.message('Draft a response for Codex from the saved research evidence for projects/research-read. Inspect its table and the two saved observations.');
 assert.equal(saved.team,undefined);const results=f.results('Direct');assert.equal(results.length,3);
 for(const item of results)assert.equal(item.value.success,true,JSON.stringify(item.value));
 assert.equal(results[0].value.captureCount,2);assert.equal(results[0].value.provenance.sourceFreshness,'unverified');
 assert.equal(results[1].value.tables[0].rows[1].cells[1].text,'5');
 const changes=results[2].value;assert.equal(changes.textChanged,true);assert.equal(changes.tablesChanged,true);assert.equal(changes.tables[0].addedRowCount,1);assert.equal(changes.tables[0].removedRows[0].row.cells[1].text,'N/A');
 for(const name of names)assert.ok(saved.actions.some(action=>action.tool===name&&action.success===true));
 for(const request of f.requests){for(const name of names)assert.ok(request.body.tools.some(item=>item.function.name===name));for(const tool of request.body.tools)assert.equal(writeTools.has(tool.function.name),false);}
 await f.assertUnchanged();
});

test('read-only team evidence tools preserve assigned-project scope and real failure records',{timeout:caseTimeout},async t=>{
 const names=['research_inspect','research_tables','research_changes'];
 const f=await fixture(t,({role,seen})=>seen.length?{}:role==='Researcher'?{calls:[...names.map(name=>call(name,{project,documentId})),call('research_tables',{project:otherProject,documentId})]}:{},{evidence:true});
 const saved=await f.message('Use six agents to review projects/research-read and inspect its saved table evidence without changing files.');
 assert.ok(saved.team?.id);const task=JSON.parse(await f.api('/api/teams/'+saved.team.id)).task;assert.equal(task.readOnly,true);assert.equal(task.web,false);
 const results=f.results('Researcher');assert.equal(results.length,4);for(const result of results.slice(0,3))assert.equal(result.value.success,true,JSON.stringify(result.value));
 assert.equal(results[3].value.success,false);assert.match(results[3].value.error,/project.scoped/i);assert.ok(task.actions.some(action=>action.tool==='research_tables'&&action.success===false));
 assert.equal(task.workflowMode,'adaptive');assert.equal(task.executionRequested,false);
 for(const [id,role] of [['coder','Coding agent'],['tester','Testing agent'],['improver','Improvement agent']]){
  const step=task.steps.find(item=>item.id===id);assert.equal(step?.status,'skipped');assert.equal(step.calls,0);assert.match(step.reason,/read.only/i);assert.equal(f.requests.filter(item=>item.role===role).length,0);
 }
 for(const role of ['Researcher','Review agent']){const requests=f.requests.filter(item=>item.role===role);assert.ok(requests.length);for(const request of requests)for(const name of names)assert.ok(request.body.tools.some(item=>item.function.name===name));}
 await f.assertUnchanged();
});

test('legacy flattened research reports missing table evidence without fetching or escalating',{timeout:caseTimeout},async t=>{
 const f=await fixture(t,({seen})=>seen.length?{content:'Structured evidence is unavailable in this older capture.'}:{calls:[call('research_tables',{project,documentId}),call('research_changes',{project,documentId})]});
 const saved=await f.message('Inspect the saved research tables and changes for projects/research-read. Use a single agent.');
 assert.equal(saved.team,undefined);assert.equal(JSON.parse(await f.api('/api/teams')).tasks.length,0);
 for(const {value} of f.results('Direct')){assert.equal(value.success,false);assert.equal(value.status,'needs_capture');}
 const actions=saved.actions.filter(action=>['research_tables','research_changes'].includes(action.tool));assert.equal(actions.length,2);assert.ok(actions.every(action=>action.success===false&&action.status==='needs_capture'));
 await f.assertUnchanged();
});
