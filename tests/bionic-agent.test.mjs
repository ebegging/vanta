import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const {bionicConfiguration,readAgentStream,createBionicCheckpointObserver}=await import(pathToFileURL(path.join(root,'tools/bionic-agent.mjs')));
const request={runEnabled:true,readOnly:false,workspace:path.resolve('project'),stateDir:path.resolve('state'),objective:'Fix and test the parser.',model:'qwen3.5:4b',baseUrl:'http://127.0.0.1:11434/v1'};
test('Bionic uses the common cloud boundary for local names and namespaces',()=>{
 for(const model of ['cloudberry:7b','cloud-lab/local:latest'])assert.equal(bionicConfiguration({...request,model}).catalog.models['vanta-local'].model,model);
 for(const model of ['model-cloud','model:cloud','model:cloud-q4'])assert.throws(()=>bionicConfiguration({...request,model}),/installed local model/);
});
test('Bionic uses the selected local model and an isolated agent configuration',()=>{const cfg=bionicConfiguration(request,{contextLength:8192,vision:true});assert.equal(cfg.catalog.models['vanta-local'].baseUrl,request.baseUrl);assert.equal(cfg.catalog.models['vanta-local'].model,request.model);assert.equal(cfg.catalog.models['vanta-local'].maxOutputTokens,4096);assert.equal(cfg.catalog.models['vanta-local'].vision,true);assert.equal(cfg.settings.agent.webSearchEnabled,false);assert.equal(cfg.settings.agent.explorationSubagentEnabled,false);assert.equal(cfg.launch.workingDirectory,request.workspace);});
test('Bionic rejects cloud endpoints, cloud models, read-only roles and missing Run',()=>{for(const changes of [{baseUrl:'https://api.openai.com/v1'},{baseUrl:'http://localhost:1234/v1'},{baseUrl:'http://127.0.0.1:1234/v1?forward=remote'},{model:'qwen-cloud'},{runEnabled:false},{readOnly:true},{workspace:'relative'}])assert.throws(()=>bionicConfiguration({...request,...changes}));});
const response=value=>new Response(value,{status:200});
test('Bionic completion requires an actual terminal receipt',async()=>{const events=[];const result=await readAgentStream(response('{"type":"progress","content":"working"}\n{"type":"end"}\n'),event=>events.push(event));assert.equal(result.success,true);assert.equal(events.length,1);await assert.rejects(readAgentStream(response('{"type":"progress"}\n')),/without a confirmed completion/);});
test('Bionic rejects agent errors, duplicate endings, malformed streams and HTTP failures',async()=>{await assert.rejects(readAgentStream(response('{"type":"end","agentError":"tool failed"}\n')),/tool failed/);await assert.rejects(readAgentStream(response('{"type":"end"}\n{"type":"end"}\n')),/after its terminal/);await assert.rejects(readAgentStream(response('not json\n')));await assert.rejects(readAgentStream(new Response('',{status:503})),/503/);});
test('Bionic parses split UTF-8 and JSON records without dropping progress',async()=>{const bytes=new TextEncoder().encode('{"type":"message","content":"café complete"}\n{"type":"end"}');const stream=new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.slice(i,i+3));controller.close();}});const result=await readAgentStream(new Response(stream));assert.equal(result.summary,'café complete');});

const event=(type,fields={},sessionId='session-one')=>({type:'event',sessionId,event:{type,...fields}});
const records=values=>response([...values,{type:'end'}].map(value=>JSON.stringify(value)).join('\n')+'\n');
const start=(name='replace_file',file='created.txt',operationId='operation-one',uniqueToolCallId='call-one',sessionId='session-one')=>event('toolCallStart',{name,operationId,uniqueToolCallId,parametersString:JSON.stringify(name==='edit_file_tool'?{path:file,edits:[{replace_from:'old',replace_to:'new'}]}:{path:file,new_content:'new\n'})},sessionId);
const execution=(uniqueToolCallId='call-one',sessionId='session-one')=>event('toolCallExecution',{uniqueToolCallId,result:'Created created.txt (1 line).'},sessionId);
const ended=(fields={},sessionId='session-one')=>event('toolCallEnd',{operationId:'operation-one',aborted:false,...fields},sessionId);

test('Bionic reports actual completed file-tool artifacts and keeps model output summary',async()=>{
 const result=await readAgentStream(records([start(),execution(),ended(),event('modelOutput',{content:'File created.'})]));
 assert.equal(result.summary,'File created.');assert.deepEqual(result.artifacts,[{path:'created.txt',tool:'replace_file',toolCallId:'call-one',sessionId:'session-one',evidence:'completed-bionic-file-tool'}]);
 const edited=await readAgentStream(records([start('edit_file_tool','existing.txt'),execution(),ended()]));assert.equal(edited.artifacts[0].path,'existing.txt');
});

test('Bionic never infers changed files from reads, model requests, failed, aborted or unfinished writes',async()=>{
 const request=event('modelToolCallRequest',{name:'replace_file',uniqueToolCallId:'call-one',parametersString:'{"path":"created.txt","new_content":"new"}'});
 for(const values of [[request],[request,execution(),ended()],[start('read_file_lines','existing.txt'),execution(),ended()],[start(),execution(),ended({error:'Write failed'})],[start(),execution(),ended({aborted:true})],[start(),ended()],[start(),execution()]])assert.deepEqual((await readAgentStream(records(values))).artifacts,[]);
});

test('Bionic correlates tool IDs, operation IDs and sessions before accepting completion',async()=>{
 for(const values of [[start(),execution('different-call'),ended()],[start(),execution(),ended({operationId:'different-operation'})],[start(),execution('call-one','other-session'),ended()],[start(),execution(),ended({},'other-session')]])assert.deepEqual((await readAgentStream(records(values))).artifacts,[]);
 const twice=await readAgentStream(records([start(),execution(),ended(),start('edit_file_tool','created.txt','operation-two','call-two'),execution('call-two'),ended({operationId:'operation-two'})]));assert.equal(twice.artifacts.length,1);assert.equal(twice.artifacts[0].tool,'edit_file_tool');
});

test('Bionic ignores malformed path parameters and explicit no-op string edits',async()=>{
 for(const parametersString of ['invalid JSON','{}','{"path":null,"new_content":"x"}','{"path":"file.txt","edits":[{"replace_from":"same","replace_to":"same"}]}']){
  const begun=start('edit_file_tool');begun.event.parametersString=parametersString;assert.deepEqual((await readAgentStream(records([begun,execution(),ended()]))).artifacts,[]);
 }
});

test('Bionic identifies only the exact expected model watcher race before any tool starts',async()=>{
 const failure={type:'end',agentError:"External API model 'fixture-model' is missing or disabled in C:\\fixture\\external-api-models.json."};
 const stream=prefix=>response([...prefix,failure].map(JSON.stringify).join('\n'));
 await assert.rejects(readAgentStream(stream([]),()=>{},{expectedModel:'fixture-model'}),error=>error.code==='BIONIC_MODEL_NOT_READY'&&error.retryableBeforeExecution===true);
 for(const [prefix,options] of [[[],{}],[[],{expectedModel:'different-model'}],[[start('read_file_lines')],{expectedModel:'fixture-model'}],[[start()],{expectedModel:'fixture-model'}]])await assert.rejects(readAgentStream(stream(prefix),()=>{},options),error=>error.code!=='BIONIC_MODEL_NOT_READY'&&!error.retryableBeforeExecution);
});

test('Bionic awaits durable tool receipts and only confirms the remote stop after its complete terminal stream',async()=>{
 const seen=[],pending=new Map(),journal={begin:async(name,args,options)=>{await new Promise(resolve=>setTimeout(resolve,2));const id='op'+seen.length;pending.set(id,options);seen.push({phase:'begin',name,...options});return id;},complete:async(id,result)=>{assert.ok(pending.has(id));seen.push({phase:'complete',...result});pending.delete(id);}};
 const observer=createBionicCheckpointObserver(journal,event=>seen.push({phase:'progress',...event}));
 let terminal=false;
 await readAgentStream(records([start(),execution(),ended(),event('modelOutput',{content:'a'}),event('modelOutput',{content:'a'})]),observer,{onTerminal:()=>{terminal=true;assert.equal(pending.size,0);}});
 assert.equal(terminal,true);assert.equal(seen[0].effect,'write');assert.equal(seen[1].success,true);assert.deepEqual(seen.filter(item=>item.phase==='progress').map(item=>item.sequence),[1,2]);
 terminal=false;await assert.rejects(readAgentStream(response(JSON.stringify(start())+'\n'),observer,{onTerminal:()=>{terminal=true;}}));assert.equal(terminal,false);assert.equal(pending.size,1);
});
