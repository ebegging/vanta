import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm,lstat} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent=path.join(os.tmpdir(),'vanta-development-api-tests');
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const tool=(name,args)=>({function:{name,arguments:args}});
function actions(body,name){const found=body.tools?.find(item=>item.function.name===name);assert.ok(found,'Expected tool '+name);return found.function.parameters.properties.action.enum;}
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const value=socket.address().port;await new Promise(resolve=>socket.close(resolve));return value;}

async function fixture(t){
 await mkdir(temporaryParent,{recursive:true});const base=await mkdtemp(path.join(temporaryParent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'originals');await mkdir(home);await mkdir(originals);
 const packaged=process.env.VANTA_TEST_EXE;
 if(!packaged)for(const name of ['server.mjs','package.json','public','tools'])await cp(path.join(source,name),path.join(home,name),{recursive:true});
 let plan=()=>[],calls=[];const mockErrors=[];
 const model=http.createServer(async(req,res)=>{
  try{
   res.setHeader('content-type','application/json');
   if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
   if(req.url==='/api/ps')return res.end('{"models":[]}');
   if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
   let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),system=body.messages.find(item=>item.role==='system')?.content||'',role=roles.find(name=>system.includes(`Your role is ${name}.`))||'Direct';calls.push({body,role});
   const results=body.messages.filter(item=>item.role==='tool').map(item=>({name:item.tool_name,value:JSON.parse(item.content)}));
   const generated=await plan({body,role,results});assert.ok(Array.isArray(generated));
   res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:generated.length?'':role+': reported actual source and data-tool evidence.',...(generated.length?{tool_calls:generated}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
  }catch(error){mockErrors.push(String(error.stack||error));res.statusCode=500;res.end(JSON.stringify({error:'Isolated model plan assertion failed.'}));}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(url).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''};
 for(const name of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE'])delete env[name];
 if(packaged)for(const name of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[name];
 const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',value=>logs+=value);child.stderr.on('data',value=>logs+=value);const closed=new Promise(resolve=>child.once('close',resolve));
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){
   try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+instance.controlToken},body:'{}',signal:AbortSignal.timeout(2500)});}catch{}
   await Promise.race([closed,wait(3500)]);
   if(child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')await new Promise(resolve=>{const stop=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});stop.once('error',resolve);stop.once('close',resolve);});else child.kill('SIGTERM');
    await Promise.race([closed,wait(3000)]);
   }
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.ok(child.exitCode!==null||child.signalCode!==null,'Only remove the isolated fixture after its server exits.');
  assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(temporaryParent).toLowerCase());assert.match(path.basename(base),/^case-[A-Za-z0-9]+$/);assert.equal((await lstat(base)).isSymbolicLink(),false);
  await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:60});
  assert.deepEqual(mockErrors,[],'Mock model assertions: '+mockErrors.join('\n'));
 });
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
 const deadline=Date.now()+(packaged?120000:12000);let ready=false;while(Date.now()<deadline){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200){ready=true;break;}}catch{}await wait(50);}assert.ok(ready,logs);
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 async function select(paths,sessionId){const result=await api('/api/local-files/select',{paths,...(sessionId?{sessionId}:{})});assert.equal(result.status,200,result.text);return result.data.items;}
 async function create(){const result=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(result.status,201,result.text);return result.data.session.id;}
 const options={model:'qwen3:14b',agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',profile:'balanced',options:{num_ctx:4096,think:false}};
 async function message(sessionId,ids,content,extra={}){calls=[];const result=await api('/api/sessions/'+sessionId+'/messages',{...options,content,localFiles:ids,systemInstructions:'Use a single agent for this request.',...extra});assert.equal(result.status,200,result.text);const done=result.text.trim().split('\n').filter(Boolean).map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,result.text);assert.deepEqual(mockErrors,[]);const session=(await api('/api/sessions/'+sessionId)).data.session;return {done,session,message:session.messages.at(-1),calls:[...calls]};}
 async function team(ids,objective,extra={}){calls=[];const created=await api('/api/teams',{...options,type:'local-edit',localFiles:ids,objective,...extra});assert.equal(created.status,201,created.text);for(let count=0;count<300;count++){const result=await api('/api/teams/'+created.data.task.id);assert.equal(result.status,200,result.text);if(!['queued','running'].includes(result.data.task.status)){assert.deepEqual(mockErrors,[]);return {task:result.data.task,calls:[...calls]};}await wait(50);}throw Error('Isolated team did not finish: '+logs);}
 return {base,home,originals,api,select,create,message,team,setPlan:value=>plan=value};
}

test('read-only chat can inspect exported data and identify an APK-only folder without executing or creating files',async t=>{
 const f=await fixture(t),session=await f.create(),csv='sku,available\r\nA-1,unknown\r\n';await writeFile(path.join(f.originals,'stock.csv'),csv);const bytes=Buffer.from('504b0506000000000000000000000000000000000000','hex');await writeFile(path.join(f.originals,'base.apk'),bytes);const [item]=await f.select([f.originals],session);
 f.setPlan(({body,results})=>{
  assert.deepEqual(actions(body,'local_file_data_import'),['inspect']);assert.deepEqual(actions(body,'local_file_android'),['inspect']);
  if(!results.length)return [tool('local_file_data_import',{id:item.id,file:'stock.csv',action:'inspect'}),tool('local_file_android',{id:item.id,action:'inspect'})];
  assert.equal(results.length,2);assert.equal(results[0].value.success,true);assert.equal(results[0].value.recordCount,1);assert.equal(results[0].value.liveData,false);assert.equal(results[1].value.success,false);assert.equal(results[1].value.code,'ANDROID_SOURCE_REQUIRED');assert.equal(results[1].value.executed,false);return [];
 });
 const result=await f.message(session,[item.id],'Inspect the selected exported data and Android source availability. Preserve originals unchanged.');assert.equal(result.done.complete,true,result.done.message.error);assert.equal(result.calls.length,2);assert.equal(result.message.actions.find(action=>action.tool==='local_file_data_import').success,true);assert.equal(result.message.actions.find(action=>action.tool==='local_file_android').success,false);assert.deepEqual(await readdir(f.originals),['base.apk','stock.csv']);assert.equal(await readFile(path.join(f.originals,'stock.csv'),'utf8'),csv);assert.deepEqual(await readFile(path.join(f.originals,'base.apk')),bytes);
});

test('explicit import writes actual normalized JSON in the selected output folder and records its output identity and hash',async t=>{
 const f=await fixture(t),session=await f.create(),file=path.join(f.originals,'export.csv'),csv='sku,note\r\n"007","One, two"\r\n';await writeFile(file,csv);const output=path.join(f.base,'selected-output');await mkdir(output);const [input,out]=await f.select([file,output],session);
 f.setPlan(({body,results})=>{
  assert.ok(actions(body,'local_file_data_import').includes('import'));assert.deepEqual(actions(body,'local_file_android'),['inspect']);
  if(!results.length)return [tool('local_file_data_import',{id:input.id,action:'import',outputId:out.id,output:'normalized.json',expectedSha256:null})];
  assert.equal(results[0].value.success,true);assert.equal(results[0].value.written,true);assert.equal(results[0].value.recordCount,1);return [];
 });
 const result=await f.message(session,[input.id,out.id],'Import the selected CSV into normalized.json in the selected output folder.');assert.equal(result.done.complete,true,result.done.message.error);const saved=path.join(output,'normalized.json'),bytes=await readFile(saved),data=JSON.parse(bytes);assert.equal(data.schema,'vanta.data-import.v1');assert.deepEqual(data.records,[{sku:'007',note:'One, two'}]);assert.equal(data.liveData,false);assert.equal(data.recordCount,1);assert.equal(data.source.sha256,hash(Buffer.from(csv)));assert.equal(await readFile(file,'utf8'),csv);assert.deepEqual(await readdir(f.originals),['export.csv']);
 const action=result.message.actions.find(action=>action.tool==='local_file_data_import');assert.equal(action.success,true);assert.equal(action.kind,'write');assert.equal(action.selectionId,out.id);assert.equal(action.savedTo,saved);assert.equal(action.sha256,hash(bytes));assert.equal(action.original,true);
 const persisted=(await f.api('/api/sessions/'+session)).data.session.messages.at(-1).actions.find(item=>item.tool==='local_file_data_import');assert.deepEqual(persisted,action);
});

test('a registered but unselected output folder cannot receive imported data',async t=>{
 const f=await fixture(t),session=await f.create();await writeFile(path.join(f.originals,'data.json'),'[{"sku":"A"}]');const other=path.join(f.base,'unselected-output');await mkdir(other);const [input]=await f.select([f.originals],session),[out]=await f.select([other]);
 f.setPlan(({results})=>{if(!results.length)return [tool('local_file_data_import',{id:input.id,file:'data.json',action:'import',outputId:out.id,output:'data.json',expectedSha256:null})];assert.equal(results[0].value.success,false);return [];});
 const result=await f.message(session,[input.id],'Import the selected JSON into the output folder.');assert.equal(result.message.actions.find(action=>action.tool==='local_file_data_import').success,false);assert.deepEqual(await readdir(other),[]);assert.equal(await readFile(path.join(f.originals,'data.json'),'utf8'),'[{"sku":"A"}]');
});

test('read-only tool schemas cannot be bypassed by invented import or build actions',async t=>{
 const f=await fixture(t),session=await f.create();await writeFile(path.join(f.originals,'export.json'),'[{"sku":"A"}]');const [item]=await f.select([f.originals],session);
 f.setPlan(({body,results})=>{assert.deepEqual(actions(body,'local_file_data_import'),['inspect']);assert.deepEqual(actions(body,'local_file_android'),['inspect']);if(!results.length)return [tool('local_file_data_import',{id:item.id,file:'export.json',action:'import',output:'invented.json',expectedSha256:null}),tool('local_file_android',{id:item.id,action:'build'})];assert.equal(results.length,2);assert.ok(results.every(item=>item.value.success===false));return [];});
 const result=await f.message(session,[item.id],'Inspect the selected source and export. Do not change any files.',{run:true});assert.equal(result.done.complete,true,result.done.message.error);assert.equal(result.message.actions.filter(action=>action.success===false).length,2);assert.ok(result.message.actions.every(action=>action.kind!=='write'||action.success===false));assert.deepEqual(await readdir(f.originals),['export.json']);
});

test('write permission does not bypass Run off for an Android build',async t=>{
 const f=await fixture(t),session=await f.create(),[item]=await f.select([f.originals],session);
 f.setPlan(({body,results})=>{assert.deepEqual(actions(body,'local_file_android'),['inspect']);if(!results.length)return [tool('local_file_android',{id:item.id,action:'build'})];assert.equal(results[0].value.success,false);return [];});
 const result=await f.message(session,[item.id],'Build the selected Android source project.',{run:false});assert.equal(result.message.actions.find(action=>action.tool==='local_file_android').success,false);assert.deepEqual(await readdir(f.originals),[]);
});

test('six-role editing shares authorized data and build tools while recording actual imports',async t=>{
 const f=await fixture(t),csv='id,label\n1,first\n';await writeFile(path.join(f.originals,'export.csv'),csv);const [item]=await f.select([f.originals]);
 f.setPlan(({body,role,results})=>{
  if(role==='Orchestrator')return [];
  assert.deepEqual(actions(body,'local_file_data_import'),['inspect','import']);assert.deepEqual(actions(body,'local_file_android'),['inspect','build','test','release']);
  if(role==='Coding agent'&&!results.length)return [tool('local_file_data_import',{id:item.id,file:'export.csv',action:'import',output:'normalized.json',expectedSha256:null})];
  if(role==='Coding agent')assert.equal(results[0].value.success,true);return [];
 });
 const result=await f.team([item.id],'Import the selected CSV into normalized.json and review the saved results across all six roles.',{run:true});assert.equal(result.task.status,'completed',result.task.error||JSON.stringify(result.task.validation));assert.equal(result.task.readOnly,false);assert.ok(result.task.steps.every(step=>step.status==='completed'));assert.deepEqual(result.calls.map(call=>call.role).filter((role,index,list)=>index===0||role!==list[index-1]),roles);assert.deepEqual(JSON.parse(await readFile(path.join(f.originals,'normalized.json'),'utf8')).records,[{id:'1',label:'first'}]);assert.equal(await readFile(path.join(f.originals,'export.csv'),'utf8'),csv);assert.equal(result.task.actions.filter(action=>action.kind==='write'&&action.success).length,1);assert.ok(result.task.validation.checks.some(check=>check==='Saved original verified: '+path.join(f.originals,'normalized.json')),'Final validation must verify the actual imported output hash.');
});

test('team final validation detects an imported output changed after its successful save',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'export.json'),'[{"id":"original"}]');const [item]=await f.select([f.originals]),output=path.join(f.originals,'normalized.json');let changed=false;
 f.setPlan(async({role,results})=>{
  if(role==='Coding agent'&&!results.length)return [tool('local_file_data_import',{id:item.id,file:'export.json',action:'import',output:'normalized.json',expectedSha256:null})];
  if(role==='Coding agent')assert.equal(results[0].value.success,true);
  if(role==='Review agent'&&!changed){await writeFile(output,'{"changedOutsideTheTool":true}');changed=true;}
  return [];
 });
 const result=await f.team([item.id],'Import the selected JSON into normalized.json and review the saved file.');assert.equal(changed,true);assert.equal(result.task.actions.find(action=>action.tool==='local_file_data_import').success,true,'The actual earlier save remains a successful historical receipt.');assert.equal(result.task.validation.passed,false,'A changed output cannot pass final verification.');assert.ok(result.task.validation.failures.some(failure=>failure.includes('contents changed')&&failure.includes('normalized.json')),JSON.stringify(result.task.validation));assert.equal(await readFile(output,'utf8'),'{"changedOutsideTheTool":true}','Validation must preserve the external edit.');assert.equal(await readFile(path.join(f.originals,'export.json'),'utf8'),'[{"id":"original"}]');
});

test('explicit test-only team work shares test tools without imports or builds and cannot pass unrun tests',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'README.txt'),'Fixture source not changed.');const [item]=await f.select([f.originals]);
 f.setPlan(({body,role})=>{if(role==='Orchestrator')return [];assert.deepEqual(actions(body,'local_file_data_import'),['inspect']);assert.deepEqual(actions(body,'local_file_android'),['inspect','test']);return [];});
 const result=await f.team([item.id],'Run the tests for this program without changing its source.',{run:true});assert.equal(result.task.readOnly,true);assert.equal(result.task.executionRequested,true);assert.equal(result.task.status,'needs_fixes',result.task.error||JSON.stringify(result.task.validation));assert.equal(result.task.validation.evidence.categories.find(item=>item.category==='pure_function_tests').status,'unverified');assert.equal(result.task.actions.length,0);assert.deepEqual(await readdir(f.originals),['README.txt']);
});

test('original-file edits and behavior checks share current-revision receipts and exact requirements',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'saved.json'),'{"value":1}');const [item]=await f.select([f.originals]);
 f.setPlan(({role,results})=>{if(role!=='Coding agent')return [];if(!results.length)return [tool('local_file_open',{id:item.id,file:'saved.json'})];if(results.length===1)return [tool('local_file_write',{id:item.id,file:'saved.json',content:'{"value":7}',expectedSha256:results[0].value.sha256})];return [];});
 const objective='Update the saved value to seven and verify the result.',contract={schema:1,kind:'files',selectionId:item.id,steps:[{action:'file',file:'saved.json',json:true,field:['value'],equals:7}]};
 const {task}=await f.team([item.id],objective,{run:true,requirements:[{id:'save',description:'Saved value equals seven',quote:'saved value to seven',contract}]});
 assert.equal(task.status,'completed',JSON.stringify(task.validation));assert.equal(task.projectAuditVersion,2);assert.equal(task.validation.evidence.requirements[0].status,'verified');assert.equal(task.evidenceReceipts.find(receipt=>receipt.tool==='local_behavior_test').projectId,task.projectIdentity.projectId);assert.equal(task.actions.find(action=>action.tool==='local_file_write').executionEvidence.stable,false);assert.equal(await readFile(path.join(f.originals,'saved.json'),'utf8'),'{"value":7}');
});
