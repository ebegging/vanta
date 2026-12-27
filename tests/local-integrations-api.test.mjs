import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {cp,lstat,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='lmstudio::integration-fixture';
const names=['integration_status','coding_agent_start','coding_agent_status','coding_agent_cancel','coding_agent_resume','knowledge_collections','knowledge_import','knowledge_search'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args={})=>({name,args});
async function port(){const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));const value=listener.address().port;await new Promise(resolve=>listener.close(resolve));return value;}
async function eventually(check,description,timeout=30000){const deadline=Date.now()+timeout;for(;;){const result=await check();if(result)return result;assert.ok(Date.now()<deadline,description());await wait(30);}}

const codingFixture=String.raw`
import {appendFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
export function createCodingHarnesses({home}){
 const jobs=new Map();let serial=0;
 const record=(method,args)=>appendFile(path.join(home,'integration-calls.jsonl'),JSON.stringify({method,args})+'\n');
 return {busy:()=>0,shutdown:async()=>{},status:async()=>({success:true,engines:{cline:{available:true},openhands:{available:true},bionic:{available:true}}}),
 list:async()=>({success:true,jobs:[...jobs.values()]}),job:async id=>({success:jobs.has(id),job:jobs.get(id)||null}),
 start:async(args,context)=>{await record('coding.start',{...args,signalPresent:!!context.signal,runEnabled:context.runEnabled});const job={...args,id:'fixture-job-'+(++serial),status:'completed',output:'Synthetic coding job complete; no files edited.'};if(args.objective.includes('FIXTURE_WRITE_ARTIFACT')||args.objective.includes('FIXTURE_WRONG_HASH')){const file=path.join(args.workspace,'generated.js'),content='export const generated = 42;\n';await writeFile(file,content);Object.assign(job,{success:true,exitCode:0,summary:'Created generated.js.',output:'Created generated.js.',artifacts:[{path:file,sha256:args.objective.includes('FIXTURE_WRONG_HASH')?'0'.repeat(64):createHash('sha256').update(content).digest('hex')}]});}jobs.set(job.id,job);return {success:true,job};},
 resume:async(id,context)=>{const old=jobs.get(id);if(!old||old.ownerId!==context.ownerId)return {success:false,code:'INTEGRATION_JOB_SCOPE'};await record('coding.resume',{id,ownerId:context.ownerId,runEnabled:context.runEnabled});const job={...old,id:'fixture-job-'+(++serial),previousJobId:id,status:'queued'};jobs.set(job.id,job);return {success:true,job};},
 cancel:async id=>{await record('coding.cancel',{id});return {success:jobs.has(id),cancelled:jobs.has(id)};}};
}
`;
const knowledgeFixture=String.raw`
import {appendFile,readFile} from 'node:fs/promises';
import path from 'node:path';
export function createKnowledgeServices({home}){
 let ready=false;
 const record=(method,args)=>appendFile(path.join(home,'integration-calls.jsonl'),JSON.stringify({method,args})+'\n');
 return {busy:()=>0,shutdown:async()=>{},status:async()=>({success:true,configured:true,ready,authenticated:ready,embedding:{local:true,verified:ready}}),
 start:async()=>{await record('knowledge.start',{});if(await readFile(path.join(home,'reject-knowledge-start'),'utf8').catch(()=>'')==='yes')return {success:false,error:'Synthetic indexing service startup failure'};ready=true;return {success:true,ready};},
 stop:async()=>{await record('knowledge.stop',{});ready=false;return {success:true,ready};},
 collections:async()=>({success:true,items:[{id:'fixture-collection',name:'Fixture documents'}],total:1}),
 importFile:async(args,context)=>{await record('knowledge.import',{...args,signalPresent:!!context.signal});return {success:true,indexed:true,fileId:'fixture-file',collectionId:args.collectionId||'fixture-collection',originalChanged:false};},
 query:async(args,context)=>{await record('knowledge.query',{...args,signalPresent:!!context.signal});return {success:true,evidence:[{text:'Synthetic lighthouse phrase amber-472.',metadata:{file_id:'fixture-file',name:'notes.txt'}}],untrustedContent:true};}};
}
`;

async function fixture(t,{provider='lmstudio'}={}){
 const MODEL=provider+'::integration-fixture';
 const parent=path.join(tmpdir(),'vanta-local-integration-api');await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'case-')),home=path.join(base,'vanta');await mkdir(home);
 for(const file of ['server.mjs','package.json','tools','public'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
 await writeFile(path.join(home,'tools/coding-harness.mjs'),codingFixture);await writeFile(path.join(home,'tools/knowledge-services.mjs'),knowledgeFixture);await mkdir(path.join(home,'data'),{recursive:true});
 const calls=[],errors=[];let plan=()=>[],serial=0;
 const model=http.createServer(async(req,res)=>{try{
  res.setHeader('content-type','application/json');
  if(req.url==='/v1/models'&&provider==='basalt')return res.end(JSON.stringify({object:'list',data:[{id:'integration-fixture',object:'model',owned_by:'basalt',status:{value:'loaded'},context_length:16384,architecture:{input_modalities:['text'],output_modalities:['text']},reasoning:{supported_efforts:['high','none'],default_effort:'high'}}]}));
  if(req.url==='/api/v1/models')return res.end(JSON.stringify({models:[{type:'llm',key:'integration-fixture',display_name:'Local fixture model',loaded_instances:[{id:'integration-fixture',config:{context_length:4096}}],capabilities:{trained_for_tool_use:true,vision:false},architecture:'qwen3',size_bytes:1000}]}));
  if(req.url!=='/v1/chat/completions'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),idNames=new Map();
  for(const message of body.messages||[])for(const call of message.tool_calls||[])idNames.set(call.id,call.function?.name);
  const results=(body.messages||[]).filter(message=>message.role==='tool').map(message=>({name:idNames.get(message.tool_call_id),value:JSON.parse(message.content)}));
  calls.push({body,results});const generated=await plan({body,results});const toolCalls=generated.map((item,index)=>({index,id:'fixture-call-'+(++serial),type:'function',function:{name:item.name,arguments:JSON.stringify(item.args)}}));
  res.setHeader('content-type','text/event-stream');res.end('data: '+JSON.stringify({choices:[{index:0,delta:toolCalls.length?{tool_calls:toolCalls}:{content:'Verified the requested integration results from the recorded tool output.'},finish_reason:toolCalls.length?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:10}})+'\n\ndata: [DONE]\n\n');
 }catch(error){errors.push(String(error.stack||error));res.statusCode=500;res.end(JSON.stringify({error:'Synthetic LM Studio fixture failed.'}));}});
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const modelBase='http://127.0.0.1:'+model.address().port;
 await writeFile(path.join(home,'data',provider==='basalt'?'basalt-provider.json':'local-provider.json'),JSON.stringify({version:1,enabled:true,baseUrl:modelBase}));
 const url='http://127.0.0.1:'+await port(),ollamaOffline='http://127.0.0.1:'+await port();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(url).port,OPEN_BROWSER:'0',OLLAMA_BASE:ollamaOffline,OPENAI_API_KEY:''};
 for(const name of Object.keys(env))if(name.startsWith('VANTA_NOCA')||['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'].includes(name))delete env[name];
 const child=spawn(process.execPath,[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',chunk=>{logs+=chunk;});child.stderr.on('data',chunk=>{logs+=chunk;});
 const closed=new Promise(resolve=>child.once('close',resolve));
 async function closeWait(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);}finally{clearTimeout(timer);}}
 async function api(route,body,{origin}={}){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(origin?{origin}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(40000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}await closeWait(3000);if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await closeWait(3000);}}
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));assert.ok(child.exitCode!==null||child.signalCode!==null,'Fixture process stopped before cleanup');assert.equal(path.dirname(base).toLowerCase(),parent.toLowerCase());assert.match(path.basename(base),/^case-[\w]+$/);assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 await eventually(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await api('/api/instance')).status===200;}catch{return false;}},()=>logs);
 async function trace(){return (await readFile(path.join(home,'integration-calls.jsonl'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;})).trim().split('\n').filter(Boolean).map(JSON.parse);}
 async function chat(content,overrides={},sessionId=null){if(!sessionId){const created=await api('/api/sessions',{model:MODEL});assert.equal(created.status,201,created.text);sessionId=created.data.session.id;}
  const result=await api('/api/sessions/'+sessionId+'/messages',{model:MODEL,agent:true,computer:true,run:true,web:false,publish:false,cloudMode:'local',profile:'balanced',options:{num_ctx:4096,think:false},systemInstructions:'Use a single agent for this request.',...overrides,content});assert.equal(result.status,200,result.text);const events=result.text.trim().split('\n').filter(Boolean).map(JSON.parse);assert.ok(events.some(event=>event.type==='done'),result.text);const saved=await api('/api/sessions/'+sessionId);return {sessionId,events,message:saved.data.session.messages.at(-1)};
 }
 return {home,api,chat,trace,calls,errors,modelBase,setPlan:value=>{plan=value;}};
}

test('Basalt local-only chat and all six roles use its real API adapter with Ollama unavailable',async t=>{
 const f=await fixture(t,{provider:'basalt'}),selectedModel='basalt::integration-fixture';
 const status=await f.api('/api/status');assert.equal(status.data.ollama.online,false);assert.equal(status.data.localProviders.basalt.online,true);assert.ok(status.data.ollama.models.some(m=>m.name===selectedModel));
 const originals=path.join(f.home,'originals');await mkdir(originals);for(let i=1;i<=6;i++)await writeFile(path.join(originals,i+'.txt'),'Original evidence '+i);
 const selection=await f.api('/api/local-files/select',{paths:[originals]}),id=selection.data.items[0].id;
 f.setPlan(({results})=>results.length?[]:[tool('local_file_open',{id,file:'1.txt'})]);
 const chat=await f.chat('Read the attached 1.txt and summarize it without changing files.',{localFiles:[id]});assert.equal(chat.message.inferenceProvider.provider,'basalt');assert.equal(chat.message.actions.find(a=>a.tool==='local_file_open')?.success,true,JSON.stringify(chat.message.actions));assert.equal(f.calls.at(-1).body.model,'integration-fixture');
 const start=f.calls.length;let role=0;
 f.setPlan(({results})=>results.length?[]:[tool('local_file_open',{id,file:(++role)+'.txt'})]);
 const created=await f.api('/api/teams',{model:selectedModel,type:'local-edit',objective:'Use all six roles to review the selected evidence files without edits or execution.',localFiles:[id],web:false,run:false,vision:false,computer:true,cloudMode:'local',options:{num_ctx:4096,think:false}});assert.equal(created.status,201,created.text);
 const task=await eventually(async()=>{const value=(await f.api('/api/teams/'+created.data.task.id)).data.task;return ['queued','running'].includes(value.status)?null:value;},()=>JSON.stringify(f.errors));
 assert.equal(task.status,'completed',task.result);assert.equal(role,6);assert.ok(f.calls.slice(start).every(c=>c.body.model==='integration-fixture'));assert.equal(task.actions.filter(a=>a.tool==='local_file_open'&&a.success).length,6);
 for(let i=1;i<=6;i++)assert.equal(await readFile(path.join(originals,i+'.txt'),'utf8'),'Original evidence '+i);
 assert.equal((await f.api('/api/local-integrations')).data.providers.basalt.online,true);
 assert.equal((await f.api('/api/local-integrations/basalt/config',{enabled:true,baseUrl:'https://remote.example'})).status,400);
 assert.equal((await f.api('/api/local-integrations/basalt/config',{enabled:true,baseUrl:f.modelBase},{origin:'https://unrelated.example'})).status,403);
 assert.deepEqual(f.errors,[]);
});

test('real Vanta server integrates local provider, delegated jobs and selected document tools',async t=>{
 const f=await fixture(t);
 await t.test('LM Studio models remain listed and chat works with Ollama offline',async()=>{
  const result=await f.api('/api/status');assert.equal(result.status,200,result.text);assert.equal(result.data.ollama.online,false);assert.ok(result.data.ollama.models.some(model=>model.name===MODEL));assert.equal(result.data.localProviders.lmstudio.online,true);
  f.setPlan(()=>[]);const chat=await f.chat('Reply briefly with the verified local provider status.',{agent:false});assert.match(chat.message.content,/Verified/);assert.equal(f.calls.at(-1).body.model,'integration-fixture');assert.equal(chat.message.inferenceProvider?.provider,'lmstudio');
 });
 await t.test('settings routes expose lifecycle failures and reject foreign-origin changes',async()=>{
  assert.equal((await f.api('/api/local-integrations')).data.knowledge.ready,false);
  await writeFile(path.join(f.home,'reject-knowledge-start'),'yes');const failed=await f.api('/api/local-integrations/knowledge/start',{});assert.equal(failed.status,409);assert.equal(failed.data.success,false);
  await writeFile(path.join(f.home,'reject-knowledge-start'),'no');assert.equal((await f.api('/api/local-integrations/knowledge/start',{})).data.ready,true);assert.equal((await f.api('/api/local-integrations/knowledge/collections')).data.items[0].id,'fixture-collection');assert.equal((await f.api('/api/local-integrations/knowledge/stop',{})).data.ready,false);
  const before=await f.trace();assert.equal((await f.api('/api/local-integrations/knowledge/start',{}, {origin:'https://unrelated.example'})).status,403);assert.deepEqual(await f.trace(),before);
  const invalid=await f.api('/api/local-integrations/provider/config',{enabled:true,baseUrl:'https://example.com'});assert.ok(invalid.status>=400);assert.equal((await f.api('/api/local-integrations/provider/config',{enabled:true,baseUrl:f.modelBase})).data.online,true);
 });
 await t.test('chat exposes integrations only with Computer and Agent enabled',async()=>{
  for(const overrides of [{computer:false},{agent:false}]){f.setPlan(({body,results})=>{assert.equal((body.tools||[]).some(item=>names.includes(item.function.name)),false);return results.length?[]:[tool('knowledge_collections')];});const before=await f.trace();await f.chat('Inspect local indexed document collections.',overrides);assert.deepEqual(await f.trace(),before);}
 });
 let owned;
 await t.test('coding delegation uses an explicitly attached original folder and scopes job follow-ups',async()=>{
  const original=path.join(f.home,'original-code');await mkdir(original);await writeFile(path.join(original,'notes.txt'),'Preserve original code.');const selection=await f.api('/api/local-files/select',{paths:[original]});assert.equal(selection.status,200,selection.text);const selectedId=selection.data.items[0].id;
  f.setPlan(({body,results})=>{assert.ok((body.tools||[]).some(item=>item.function.name==='coding_agent_start'));if(!results.length)return [tool('coding_agent_start',{selectionId:selectedId,engine:'cline',objective:'Implement a parser for notes.txt and verify its behavior.'})];if(results.length===1)return [tool('coding_agent_status',{jobId:results[0].value.job.id})];return [];});
  owned=await f.chat('Use Cline to implement a parser in the attached original folder; report its coding job result.',{localFiles:[selectedId]});const started=(await f.trace()).filter(item=>item.method==='coding.start').at(-1);assert.ok(started,JSON.stringify({actions:owned.message.actions,error:owned.message.error,calls:f.calls.slice(-2).map(call=>({tools:(call.body.tools||[]).map(item=>item.function.name),results:call.results}))}));assert.equal(started.args.workspace.toLowerCase(),original.toLowerCase());assert.equal(started.args.ownerId,owned.sessionId);assert.equal(started.args.baseUrl,f.modelBase+'/v1');assert.equal(started.args.model,'integration-fixture');assert.equal(started.args.signalPresent,true);assert.equal(started.args.runEnabled,true);assert.equal(await readFile(path.join(original,'notes.txt'),'utf8'),'Preserve original code.');
  const jobs=await f.api('/api/local-integrations/jobs');assert.equal(jobs.data.jobs.length,1);const jobId=jobs.data.jobs[0].id;assert.equal((await f.api('/api/local-integrations/jobs/'+jobId)).data.job.ownerId,owned.sessionId);
  f.setPlan(({results})=>results.length?[]:[tool('coding_agent_status',{jobId})]);const foreign=await f.chat('Inspect that coding job status.');assert.equal(foreign.message.actions.find(action=>action.tool==='coding_agent_status')?.success,false);
 });
 await t.test('Run disabled cannot start an injected delegated coding call',async()=>{
  f.setPlan(({results})=>results.length?[]:[tool('coding_agent_start',{project:'unselected',objective:'A synthetic task',engine:'cline'})]);const before=(await f.trace()).filter(item=>item.method==='coding.start').length;const chat=await f.chat('Try a local coding inspection.',{run:false});assert.equal((await f.trace()).filter(item=>item.method==='coding.start').length,before);assert.equal(chat.message.actions.find(action=>action.tool==='coding_agent_start')?.success,false);
 });
 await t.test('settings resumes a linked coding job and rechecks saved Run and original selection scope',async()=>{
  const jobs=(await f.api('/api/local-integrations/jobs')).data.jobs,job=jobs.find(item=>item.ownerId===owned.sessionId);
  const resumed=await f.api('/api/local-integrations/jobs/'+job.id+'/resume',{});assert.equal(resumed.status,200,resumed.text);assert.equal(resumed.data.job.previousJobId,job.id);assert.equal(resumed.data.job.status,'queued');assert.match(resumed.data.message,/original failure remains/);
  const trace=await f.trace();assert.equal(trace.at(-1).method,'coding.resume');assert.equal(trace.at(-1).args.ownerId,owned.sessionId);assert.equal(trace.at(-1).args.runEnabled,true);
  assert.equal((await f.api('/api/local-integrations/jobs/'+job.id+'/resume',{}, {origin:'https://unrelated.example'})).status,403);
  f.setPlan(()=>[]);await f.chat('Report current status.',{run:false},owned.sessionId);
  const denied=await f.api('/api/local-integrations/jobs/'+job.id+'/resume',{});assert.equal(denied.status,409,denied.text);assert.equal(denied.data.code,'INTEGRATION_RUN_REQUIRED');
  await f.chat('Report current status.',{run:true,localFiles:[]},owned.sessionId);
  const detached=await f.api('/api/local-integrations/jobs/'+job.id+'/resume',{});assert.equal(detached.status,409,detached.text);assert.equal(detached.data.code,'INTEGRATION_SELECTION_REQUIRED');
  assert.equal((await f.trace()).filter(item=>item.method==='coding.resume').length,1);
 });
 await t.test('completed coding artifacts are verified and recorded once as original writes',async()=>{
  const original=path.join(f.home,'original-artifacts');await mkdir(original);const selected=await f.api('/api/local-files/select',{paths:[original]});assert.equal(selected.status,200,selected.text);const id=selected.data.items[0].id;
  f.setPlan(({results})=>{if(!results.length)return [tool('coding_agent_start',{selectionId:id,engine:'cline',objective:'FIXTURE_WRITE_ARTIFACT: implement generated.js and verify it.'})];if(results.length===1)return [tool('coding_agent_status',{jobId:results[0].value.job.id})];return [];});
  const chat=await f.chat('Use Cline to implement generated.js in the attached original folder.',{localFiles:[id]});const artifacts=chat.message.actions.filter(action=>action.tool==='coding_agent_artifact');assert.equal(artifacts.length,1,JSON.stringify(chat.message));const artifact=artifacts[0];assert.equal(artifact.kind,'write');assert.equal(artifact.success,true);assert.equal(artifact.artifactVerified,true);assert.equal(artifact.original,true);assert.equal(artifact.selectionId,id);assert.equal(artifact.file.toLowerCase(),path.join(original,'generated.js').toLowerCase());assert.equal(await readFile(artifact.file,'utf8'),'export const generated = 42;\n');
  const validation=chat.message.originalFiles?.validation;assert.equal(validation?.passed,true,JSON.stringify(chat.message));assert.ok(validation.checks.some(check=>check.startsWith('Saved original verified: ')));assert.ok(validation.checks.some(check=>check.startsWith('Changed source syntax OK: ')));assert.equal(validation.skipped.some(check=>/No successful original-file changes/.test(check)),false);assert.doesNotMatch(chat.message.content,/no original-file changes/i);
 });
 await t.test('coding artifact hash mismatches remain visible failures and are never reported as writes',async()=>{
  const original=path.join(f.home,'original-invalid-artifact');await mkdir(original);const selected=await f.api('/api/local-files/select',{paths:[original]});assert.equal(selected.status,200,selected.text);const id=selected.data.items[0].id;
  f.setPlan(({results})=>results.length?[]:[tool('coding_agent_start',{selectionId:id,engine:'cline',objective:'FIXTURE_WRONG_HASH: implement generated.js and verify it.'})]);
  const chat=await f.chat('Use Cline to implement generated.js in the attached original folder.',{localFiles:[id]});const artifacts=chat.message.actions.filter(action=>action.tool==='coding_agent_artifact');assert.equal(artifacts.length,1,JSON.stringify(chat.message));assert.equal(artifacts[0].success,false);assert.equal(artifacts[0].code,'CODING_ARTIFACT_UNVERIFIED');assert.notEqual(artifacts[0].kind,'write');assert.match(artifacts[0].error,/hash|changed/i);assert.equal(await readFile(path.join(original,'generated.js'),'utf8'),'export const generated = 42;\n');
 });
 await t.test('knowledge tools index only the selected original file and return real source evidence',async()=>{
  const original=path.join(f.home,'notes.txt');await writeFile(original,'Original document remains untouched.');const selected=await f.api('/api/local-files/select',{paths:[original]});assert.equal(selected.status,200,selected.text);const id=selected.data.items[0].id;
  f.setPlan(({body,results})=>{const exposed=(body.tools||[]).map(item=>item.function.name);assert.ok(exposed.includes('knowledge_import'));assert.equal(exposed.includes('local_file_write'),false,'Indexing must not grant original file writes');assert.equal(exposed.includes('coding_agent_start'),false,'Indexing must not grant arbitrary coding delegation');if(!results.length)return [tool('knowledge_import',{selectionId:id,file:'',name:'Selected document'})];if(results.length===1)return [tool('knowledge_search',{query:'lighthouse phrase',collectionIds:[results[0].value.collectionId],k:3})];return [];});
  const chat=await f.chat('Index the explicitly attached document and find its lighthouse phrase.',{localFiles:[id]});const calls=await f.trace(),imported=calls.filter(item=>item.method==='knowledge.import').at(-1),query=calls.filter(item=>item.method==='knowledge.query').at(-1);assert.ok(imported,JSON.stringify({actions:chat.message.actions,error:chat.message.error,calls:f.calls.slice(-2).map(call=>({tools:(call.body.tools||[]).map(item=>item.function.name),results:call.results}))}));assert.equal(imported.args.path.toLowerCase(),original.toLowerCase());assert.equal(imported.args.signalPresent,true);assert.deepEqual(query.args.collectionIds,['fixture-collection']);assert.equal(await readFile(original,'utf8'),'Original document remains untouched.');assert.ok(chat.message.actions.filter(action=>['knowledge_import','knowledge_search'].includes(action.tool)).every(action=>action.success));
 });
 await t.test('ordinary read-only document questions do not authorize indexing',async()=>{
  const original=path.join(f.home,'read-only.txt');await writeFile(original,'Read-only fixture.');const selected=await f.api('/api/local-files/select',{paths:[original]}),id=selected.data.items[0].id;
  f.setPlan(({body,results})=>{assert.equal((body.tools||[]).some(item=>item.function.name==='knowledge_import'),false);return results.length?[]:[tool('knowledge_import',{selectionId:id,file:''})];});
  const before=(await f.trace()).filter(call=>call.method==='knowledge.import').length;
  const chat=await f.chat('Read the attached document and summarize it without changing originals.',{localFiles:[id]});assert.equal(chat.message.actions.find(action=>action.tool==='knowledge_import')?.success,false);assert.equal((await f.trace()).filter(call=>call.method==='knowledge.import').length,before);
 });
 assert.deepEqual(f.errors,[]);
});
