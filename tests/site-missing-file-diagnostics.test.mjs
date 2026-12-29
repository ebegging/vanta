import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm,symlink} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(os.tmpdir(),'vanta-missing-file-tests');
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=(name,file,extra={})=>({function:{name,arguments:{project:'missing-fixture',file,...extra}}});
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function until(check,description,timeout=40000){const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await pause(25);}throw Error(description());}

async function fixture(t,{team=false,scenario='reads',parallel=false,readTool='site_read'}={}){
 await mkdir(parent,{recursive:true});const root=await mkdtemp(path.join(parent,'case-')),home=path.join(root,'app');await mkdir(home);
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const item of ['server.mjs','package.json','tools','public'])await cp(path.join(sourceRoot,item),path.join(home,item),{recursive:true});
 const project=path.join(home,'projects/missing-fixture');await mkdir(project,{recursive:true});
 const files={'main.js':'export const ready = true;\n','.env.example':'SAMPLE=\n','.env':'SECRET=private-fixture\n','credentials.json':'{}','secret.pem':'private-fixture','image.png':'binary-fixture','dist/generated.js':'export {};','node_modules/dependency.js':'export {};','.private/hidden.js':'export {};','secrets/hidden.js':'export {};'};
 if(scenario.startsWith('optional'))files['vanta.project.json']=JSON.stringify({projectType:'application',verification:{optionalRuntimeFiles:['data/cache.json']}});
 for(let i=0;i<28;i++)files[`lib/item-${String(i).padStart(2,'0')}.js`]='export {};\n';
 for(const [file,content] of Object.entries(files)){await mkdir(path.dirname(path.join(project,file)),{recursive:true});await writeFile(path.join(project,file),content);}
 const outside=path.join(root,'outside');await mkdir(outside);await writeFile(path.join(outside,'excluded.js'),'export {};');await symlink(outside,path.join(project,'linked'),process.platform==='win32'?'junction':'dir');
 const failures=[],requests=[],results=[],turns=new Map(),seenResults=new Map();
 const repeated=['site_read','site_excerpt','site_grep'].flatMap(name=>[call(name,'src/config.js',name==='site_grep'?{query:'value'}:{}),call(name,'src/config.js',name==='site_grep'?{query:'value'}:{})]);
 const sourceCall=()=>call(readTool,'src/config.js',readTool==='site_grep'?{query:'value'}:{});
 const sequences=team?{
  Orchestrator:[parallel?[sourceCall(),call('site_read','main.js')]:sourceCall()],
  Researcher:[sourceCall()],
  'Coding agent':scenario==='unrepaired'?[sourceCall()]:[sourceCall(),call('site_write','src/config.js',{content:'export const value = 42;\n'}),sourceCall()]
 }:{Direct:scenario==='reads'?[...repeated,call('site_write','src/config.js',{content:'export const value = 42;\n'}),call('site_read','src/config.js')]:scenario==='excluded'?[call('site_read','dist/new.js'),call('site_read','dist/new.js'),call('site_write','dist/new.js',{content:'export const generated = true;\n'}),call('site_read','dist/new.js'),call('site_read','absent.js'),call('site_write','main.js',{content:'export const changed = true;\n'}),call('site_read','absent.js')]:scenario==='optional'?[call('site_read','data/cache.json'),call('site_read','../outside.js'),call('site_read','.env'),call('site_read','credentials.json'),call('site_read','linked/excluded.js')]:[call('site_read','vanta.project.json'),call('site_excerpt','vanta.project.json'),call('site_grep','vanta.project.json',{query:'type'})]};
 if(scenario==='archive')sequences.Direct=[call('site_read','missing.zip'),call('site_read','missing.zip')];
 if(scenario==='optional-text-tools')sequences.Direct=[call('site_excerpt','data/cache.json'),call('site_grep','data/cache.json',{query:'value'})];
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show'){for await(const part of req){}return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));}
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const part of req)raw+=part;
  try{
   const request=JSON.parse(raw),system=request.messages.find(item=>item.role==='system')?.content||'',role=roles.find(name=>system.includes('Your role is '+name+'.'))||'Direct',index=turns.get(role)||0;
   requests.push({role,request});turns.set(role,index+1);
   if(index>0){const messages=request.messages.filter(item=>item.role==='tool'),fresh=messages.slice(seenResults.get(role)||0);assert.ok(fresh.length,'The real tool must return to the model.');for(const message of fresh){const value=JSON.parse(message.content);results.push({role,tool:message.tool_name,value});if(value.code==='PROJECT_FILE_NOT_FOUND')await assert.rejects(lstat(path.join(project,value.file)),{code:'ENOENT'});}seenResults.set(role,messages.length);}
   const next=sequences[role]?.[index],calls=next?(Array.isArray(next)?next:[next]):[];for(const proposed of calls)assert.ok(request.tools.some(item=>item.function.name===proposed.function.name),`${role} must receive ${proposed.function.name}`);
   res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:next?'':'Observed actual file state. No build or application behavior was verified.',...(next?{tool_calls:calls}:{})},done:true,prompt_eval_count:20,eval_count:10})+'\n');
  }catch(error){failures.push(error);res.statusCode=500;res.end(JSON.stringify({error:'Missing-file fixture assertion failed.'}));}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,OPENAI_API_KEY:'',PORT:new URL(base).port,OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0'};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[key];
 if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(executable||process.execPath,executable?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',part=>logs+=part);child.stderr.on('data',part=>logs+=part);const closed=new Promise(resolve=>child.once('close',resolve));
 async function waitClosed(ms){let timer;try{await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,ms))]);}finally{clearTimeout(timer);}}
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(90000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   try{const tasks=(await api('/api/teams')).data.tasks||[];for(const task of tasks)if(['queued','running'].includes(task.status))await api('/api/teams/'+task.id+'/stop',{});}catch{}
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await waitClosed(3500);
   if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await waitClosed(3000);}
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));assert.ok(child.exitCode!==null||child.signalCode!==null);
  assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(parent).toLowerCase());assert.match(path.basename(root),/^case-/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  if(failures.length)throw failures[0];
 });
 await until(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await api('/api/teams')).status===200;}catch{return false;}},()=>logs,executable?120000:20000);
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 const objective='Inspect missing-fixture source files and implement src/config.js if needed. Only edit source; do not run code.';let actions,task;
 if(team){
  const created=await api('/api/teams',{workflowMode:'full',type:'project',project:'missing-fixture',projectType:'application',objective,model:'qwen3:14b',run:false,web:false,publish:false,cloudMode:'local',options:{num_ctx:32768,think:false}});assert.equal(created.status,201,created.text);
  await until(async()=>{if(failures.length)throw failures[0];task=(await api('/api/teams/'+created.data.task.id)).data.task;return !['running','queued'].includes(task.status);},()=>logs);actions=task.actions;
 }else{
  const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const id=created.data.session.id;
  const response=await api('/api/sessions/'+id+'/messages',{content:objective,model:'qwen3:14b',agent:true,computer:false,run:false,web:false,publish:false,cloudMode:'local',options:{num_ctx:32768,think:false},systemInstructions:'Use a single agent for this request.'});assert.equal(response.status,200,response.text);
  actions=(await api('/api/sessions/'+id)).data.session.messages.at(-1).actions;
 }
 if(failures.length)throw failures[0];
 assert.equal(results.length,Object.values(sequences).flat(2).length,'Every proposed tool must return an actual result: '+JSON.stringify({turns:[...turns],results,actions}));
 return {results:results.map(item=>item.value),requests,actions,project,task};
}

function missing(value,{reused=false}={}){
 assert.equal(value.code,'PROJECT_FILE_NOT_FOUND',JSON.stringify(value));assert.equal(value.success,false);assert.equal(value.exists,false);assert.equal(value.read,false);assert.equal(value.fileCreated,false);assert.equal(value.written,false);assert.match(value.sourceRevision,/^[a-f0-9]{64}$/);assert.equal(value.sourceStable,true);
 assert.equal(value.existingFiles.paths.length,25);assert.equal(value.existingFiles.total,30);assert.equal(value.existingFiles.truncated,true);assert.ok(value.existingFiles.paths.includes('.env.example'));
 for(const file of value.existingFiles.paths)assert.ok(!/(?:credentials|secret|\.private|linked|node_modules|dist\/|image\.png|^\.env$)/i.test(file),file);
 assert.equal(Boolean(value.missingReadReuse?.reused),reused);if(reused){assert.equal(value.executed,false);assert.equal(value.executionEvidence,undefined);}
}

test('real chat read/excerpt/grep failures carry filtered inventory and suppress identical retries until creation',async t=>{
 const f=await fixture(t);for(let i=0;i<6;i++)missing(f.results[i],{reused:i%2===1});
 assert.equal(f.results[6].written,true);assert.equal(f.results[7].content,'export const value = 42;\n');assert.equal(f.results[7].missingReadReuse,undefined);
 assert.equal(await readFile(path.join(f.project,'src/config.js'),'utf8'),'export const value = 42;\n');
 const saved=f.actions.filter(item=>item.code==='PROJECT_FILE_NOT_FOUND');assert.equal(saved.length,6);assert.equal(saved[1].missingReadReuse.reused,true);assert.deepEqual(saved[0].existingFiles,f.results[0].existingFiles);
});

test('real team hands missing observations from Orchestrator to Researcher and Coding, then reads the created file',async t=>{
 const f=await fixture(t,{team:true});missing(f.results[0]);for(let i=1;i<3;i++)missing(f.results[i],{reused:true});
 for(const role of ['Researcher','Coding agent']){
  const text=f.requests.find(item=>item.role===role).request.messages.map(item=>item.content).join('\n');assert.match(text,/CONFIRMED MISSING PROJECT FILES/);assert.match(text,/src\/config.js/);assert.match(text,/existingFiles/);
 }
 assert.equal(f.results[3].written,true);assert.equal(f.results[4].content,'export const value = 42;\n');
 assert.equal(f.actions.filter(item=>item.missingReadReuse?.reused).length,2);assert.equal(f.results[1].missingReadReuse.fromRole,'orchestrator');
 const tester=f.requests.find(item=>item.role==='Testing agent');if(tester)assert.ok(!tester.request.messages[1].content.includes('CONFIRMED MISSING PROJECT FILES'));
 assert.equal(f.task.pendingToolActions.length,0);assert.equal(f.task.status,'needs_fixes');assert.ok(f.task.validation.failures.some(item=>item.includes('.private/hidden.js')),'The unrelated invalid-source fixture must remain a real validation failure.');
 const failed=f.actions.filter(item=>item.code==='PROJECT_FILE_NOT_FOUND');assert.ok(failed.every(item=>item.success===false&&item.recovery.status==='recovered'));assert.equal(failed[0].recovery.classification,'same_source_read');assert.equal(failed[1].recovery.classification,'same_missing_observation');assert.equal(failed[1].missingReadReuse.failureReceiptId,failed[0].executionEvidence.id);
});

for(const readTool of ['site_excerpt','site_grep'])test(readTool+' recovery requires the real requested source result',async t=>{
 const f=await fixture(t,{team:true,readTool});assert.equal(f.task.pendingToolActions.length,0);assert.equal(f.task.status,'needs_fixes');assert.ok(f.task.validation.failures.some(item=>item.includes('.private/hidden.js')));
 const passed=f.actions.findLast(item=>item.tool===readTool&&item.success);assert.ok(passed.executionEvidence.sourceRead.sha256);assert.equal(passed.executionEvidence.executed,false);
 assert.ok(f.actions.filter(item=>item.code==='PROJECT_FILE_NOT_FOUND').every(item=>item.success===false&&item.recovery.status==='recovered'));
});

test('unrepaired missing observations remain incomplete, including reused failures',async t=>{
 const f=await fixture(t,{team:true,scenario:'unrepaired'});assert.equal(f.task.status,'needs_fixes');assert.equal(f.task.pendingToolActions.filter(item=>item.code==='PROJECT_FILE_NOT_FOUND').length,3);assert.ok(f.task.pendingToolActions.every(item=>item.recovery.status==='open'));
});

test('excerpt and grep preserve absent optional-file metadata without treating it as source text',async t=>{
 const f=await fixture(t,{scenario:'optional-text-tools'});assert.equal(f.results.length,2);
 for(const result of f.results){assert.equal(result.exists,false);assert.equal(result.textRead,false);assert.equal(result.requestedReadCompleted,false);assert.equal(result.resolvedTool,'site_path_status');assert.equal(result.executionEvidence.sourceRead,undefined);assert.equal(result.error,undefined);}
});

test('creation outside revision tracking and unrelated source changes invalidate missing observations',async t=>{
 const {results:r}=await fixture(t,{scenario:'excluded'});missing(r[0]);missing(r[1],{reused:true});assert.equal(r[2].written,true);assert.equal(r[3].content,'export const generated = true;\n');assert.equal(r[3].missingReadReuse,undefined);
 missing(r[4]);assert.equal(r[5].written,true);missing(r[6]);assert.notEqual(r[4].sourceRevision,r[6].sourceRevision);
});

test('parallel team reads share missing-file observations with later sequential role reads',async t=>{
 const f=await fixture(t,{team:true,parallel:true}),absent=f.results.filter(value=>value.code==='PROJECT_FILE_NOT_FOUND');
 assert.equal(absent.length,3);missing(absent[0]);missing(absent[1],{reused:true});missing(absent[2],{reused:true});
 assert.equal(absent[1].missingReadReuse.fromRole,'orchestrator');assert.equal(f.results.at(-1).content,'export const value = 42;\n');
});

test('optional manifests retain their metadata outcome for all three read tools',async t=>{
 const {results}=await fixture(t,{scenario:'manifest'});for(const value of results){assert.equal(value.reason,'optional_metadata_absent');assert.equal(value.optional,true);assert.equal(value.read,false);assert.equal(value.existingFiles,undefined);assert.equal(value.missingReadReuse,undefined);}
});

test('supported archive reads also report and suppress genuinely absent targets',async t=>{
 const {results}=await fixture(t,{scenario:'archive'});missing(results[0]);missing(results[1],{reused:true});
});

test('optional runtime files and unsafe or sensitive paths never become cached inventory hints',async t=>{
 const {results}=await fixture(t,{scenario:'optional'});assert.equal(results[0].optionalRuntimeFile,true);assert.equal(results[0].requestedReadCompleted,false);assert.equal(results[0].exists,false);
 for(const value of results){assert.equal(value.existingFiles,undefined);assert.equal(value.missingReadReuse,undefined);}
 for(const value of results.slice(1))assert.equal(value.success,false,JSON.stringify(value));
});
