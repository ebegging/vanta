import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,cp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sourceFiles=['server.mjs','package.json'];
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function bodyJson(req){let raw='';for await(const chunk of req)raw+=chunk;return JSON.parse(raw||'{}');}

async function fixture({ollamaOnline=true,ollamaModels=[{name:'qwen3:14b',capabilities:['completion','tools']}],strataOnline=true,advertisedModel=MODEL,registration=true,backend={},delay=0,setupPhase,setupUpdatedAt='2026-10-30T10:00:00Z',modelsRedirect=false,speculative=false}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-strata-test-'));
  for(const file of sourceFiles){const dest=path.join(dir,file);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,file),dest);}
  for(const name of ['tools','public'])await cp(path.join(sourceRoot,name),path.join(dir,name),{recursive:true});
  await mkdir(path.join(dir,'data'),{recursive:true});
  const calls=[],ollamaCalls=[],cloudCalls=[];let active=0,maxActive=0;
  const mockOllama=http.createServer(async(req,res)=>{
    if(!ollamaOnline){res.statusCode=503;return res.end('{}');}
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:ollamaModels}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    ollamaCalls.push({url:req.url,body:await bodyJson(req)});res.statusCode=500;res.end('{"error":"Unexpected Ollama inference"}');
  });
  const mockCloud=http.createServer(async(req,res)=>{cloudCalls.push({url:req.url,body:await bodyJson(req)});res.statusCode=500;res.end('{"error":"Unexpected cloud request"}');});
  const mockStrata=http.createServer(async(req,res)=>{
    if(!strataOnline){res.statusCode=503;return res.end('{"error":"Loading model"}');}
    if(req.url==='/v1/models'){
      if(modelsRedirect){res.statusCode=302;res.setHeader('Location',`http://127.0.0.1:${mockCloud.address().port}/v1/models`);return res.end();}
      return res.end(JSON.stringify({data:[{id:advertisedModel}]}));
    }
    if(req.url!=='/v1/chat/completions'){res.statusCode=404;return res.end('{}');}
    const body=await bodyJson(req);calls.push(body);active++;maxActive=Math.max(active,maxActive);
    res.setHeader('Content-Type','text/event-stream');res.flushHeaders();
    const send=part=>res.write('data: '+JSON.stringify(part)+'\n\n');
    try{
      await wait(delay);
      const prompt=body.messages.filter(item=>item.role==='user').at(-1)?.content||'';
      // Only emit a tool from this request's actual contract. The planning role
      // has no tools; several later roles inspect their assigned project with
      // site_files rather than the direct-chat-only project listing fixture.
      const readTool=body.tools?.find(tool=>tool.function.name==='site_list')||body.tools?.find(tool=>tool.function.name==='site_files');
      if(prompt.includes('TOOL_ROUND_TRIP')&&readTool&&!body.messages.some(item=>item.role==='tool')){
        const project=prompt.match(/^PROJECT:\s*([a-z0-9-]+)\s*$/m)?.[1];
        if(readTool.function.name==='site_files'&&!project)throw Error('The team fixture needs its assigned project for site_files.');
        const args=JSON.stringify(readTool.function.name==='site_files'?{project}:{});
        send({choices:[{delta:{reasoning_content:'I will inspect available local projects. '}}]});
        send({choices:[{delta:{tool_calls:[{index:0,id:'call_atomic_native_42',type:'function',function:{name:readTool.function.name,arguments:'{'}}]}}]});
        send({choices:[{delta:{tool_calls:[{index:0,function:{arguments:args.slice(1)}}]},finish_reason:'tool_calls'}]});
      }else{
        send({choices:[{delta:{reasoning_content:body.reasoning_effort==='none'?'':'Local reasoning. '}}]});
        send({choices:[{delta:{content:'Completed with the exact local AtomicChat model.'}}]});
        if(!prompt.includes('INCOMPLETE_STREAM'))send({choices:[{delta:{},finish_reason:prompt.includes('OUTPUT_LIMIT')?'length':'stop'}]});
      }
      send({choices:[],usage:{prompt_tokens:40,completion_tokens:12,total_tokens:52}});
      if(!prompt.includes('INCOMPLETE_STREAM'))res.write('data: [DONE]\n\n');
    }finally{active--;res.end();}
  });
  await Promise.all([mockOllama,mockStrata,mockCloud].map(server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))));
  const setupStatusFile=path.join(dir,'setup-status.json');
  await writeFile(setupStatusFile,JSON.stringify({phase:setupPhase||(strataOnline?'ready':'downloading'),downloadedBytes:123456,totalBytes:231000000000,updatedAt:setupUpdatedAt,message:'Exact model setup status',privatePath:'C:/private/test',secret:'fixture-must-not-be-returned'}));
  const config={version:1,backends:[{provider:'strata',enabled:true,model:MODEL,baseUrl:`http://127.0.0.1:${mockStrata.address().port}/v1`,maxTokens:4096,setupStatusFile,...backend}]};
  if(registration)await writeFile(path.join(dir,'data','local-backends.json'),JSON.stringify(config));
  const port=await freePort(),base=`http://127.0.0.1:${port}`;let logs='';
  const app=spawn(process.execPath,[path.join(dir,'server.mjs')],{cwd:dir,env:{...process.env,OPENAI_API_KEY:'fixture-key',VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:`http://127.0.0.1:${mockOllama.address().port}`,VANTA_OPENAI_TEST_BASE:`http://127.0.0.1:${mockCloud.address().port}/v1`,VANTA_SPEC_TEST_ENDPOINT:speculative?`http://127.0.0.1:${mockCloud.address().port}`:'',VANTA_INFERENCE_SLOTS:'4',VANTA_TEAM_PARALLEL:'4',VANTA_HEARTBEAT_MS:'50'},stdio:['ignore','pipe','pipe']});
  app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);
  async function api(route,method='GET',body){const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,text,data};}
  async function cleanup(){if(app.exitCode===null){app.kill('SIGTERM');await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(2000)]);}for(const server of [mockOllama,mockStrata,mockCloud]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(dir,{recursive:true,force:true});}
  try{let ready=false;for(let i=0;i<120;i++){try{if((await api('/api/status')).status===200){ready=true;break;}}catch{}if(app.exitCode!==null)throw Error('Fixture exited: '+logs);await wait(30);}if(!ready)throw Error('Fixture startup failed: '+logs);}catch(error){await cleanup();throw error;}
  async function chat(content,options={}){
    const created=await api('/api/sessions','POST',{model:MODEL});assert.equal(created.status,201,created.text);
    const id=created.data.session.id;
    const response=await api(`/api/sessions/${id}/messages`,'POST',{content,model:MODEL,agent:false,computer:false,web:false,run:false,cloudMode:'local',...options});
    assert.equal(response.status,200,response.text);
    const events=response.text.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const done=events.filter(event=>event.type==='done').at(-1);assert.ok(done,response.text);
    const saved=(await api(`/api/sessions/${id}`)).data.session.messages.at(-1);
    return {saved,events,done,response,id};
  }
  return {dir,api,chat,calls,ollamaCalls,cloudCalls,maxActive:()=>maxActive,cleanup,config,base,setOllama:({online,models})=>{if(online!==undefined)ollamaOnline=online;if(models!==undefined)ollamaModels=models;}};
}

test('Strata status is independent of Ollama and setup metadata has an explicit whitelist',async t=>{
  const f=await fixture({ollamaOnline:false});t.after(f.cleanup);
  const status=(await f.api('/api/status')).data;
  assert.equal(status.ollama.online,false);assert.equal(status.localBackends.online,true);
  const model=status.ollama.models.find(item=>item.name===MODEL);
  assert.equal(model.provider,'strata');assert.equal(model.backendOnline,true);assert.equal(model.apiModel,MODEL);
  assert.deepEqual(model.inference,{active:0,waiting:0,max:1});
  assert.deepEqual(model.setup,{phase:'ready',updatedAt:'2026-10-30T10:00:00Z',message:'Exact model setup status',downloadedBytes:123456,totalBytes:231000000000});
  assert.equal(JSON.stringify(model).includes('private'),false);assert.equal(JSON.stringify(model).includes('fixture-must-not-be-returned'),false);
  assert.equal(status.ollama.preferredModel,'qwen3:14b','The heavy backend must never become the automatic default.');
  const result=await f.chat('Explain this locally and offline only.',{options:{think:true}});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.model,MODEL);assert.equal(result.saved.routing.provider,'strata');
  assert.match(result.saved.thinking,/Local reasoning/);assert.equal(f.calls[0].reasoning_effort,'high');
  assert.equal(f.calls[0].model,MODEL);assert.equal('max_tokens' in f.calls[0],false,'Local output uses the runtime default with automatic continuation, rather than the legacy 4096-token app cap.');
  assert.equal(result.saved.preferenceContext.provider,'strata');assert.equal(f.ollamaCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('native streamed tool-call IDs, argument fragments and reasoning survive a second local round',async t=>{
  const f=await fixture();t.after(f.cleanup);
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat('TOOL_ROUND_TRIP: inspect projects locally.',{agent:true,options:{think:true},cloudMode:'auto'});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(f.calls.length,2,result.response.text);
  assert.ok(f.calls[0].tools.some(tool=>tool.function.name==='site_list'));
  const second=f.calls[1],assistant=second.messages.find(item=>item.role==='assistant'&&item.tool_calls?.length),tool=second.messages.find(item=>item.role==='tool');
  assert.equal(assistant.tool_calls[0].id,'call_atomic_native_42');assert.equal(assistant.tool_calls[0].function.arguments,'{}');
  assert.equal(assistant.reasoning_content,'I will inspect available local projects. ');assert.equal(tool.tool_call_id,'call_atomic_native_42');
  assert.ok(result.saved.actions.some(action=>action.tool==='site_list'&&action.success));
  assert.equal(result.saved.model,MODEL);assert.equal(result.saved.routing.provider,'strata');assert.equal(f.ollamaCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('selected local backend cannot be auto-escalated to cloud and serializes inference independently',async t=>{
  const f=await fixture({delay:120,speculative:true});t.after(f.cleanup);await f.api('/api/cloud','POST',{enabled:true});
  const results=await Promise.all([
    f.chat('Design a complex multi-agent system architecture with a massive code refactoring plan.',{cloudMode:'auto'}),
    f.chat('Keep this offline-only and answer a second request.',{cloudMode:'local'})
  ]);
  for(const result of results){assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.routing.provider,'strata');}
  assert.equal(f.calls.length,2);assert.equal(f.maxActive(),1);assert.equal(f.cloudCalls.length,0);assert.equal(f.ollamaCalls.length,0);
  assert.ok(f.calls.every(body=>body.reasoning_effort==='none'&&body.chat_template_kwargs.enable_thinking===false));
});

test('configured offline backend remains visible and fails with startup guidance without substituting a model',async t=>{
  const f=await fixture({strataOnline:false,setupUpdatedAt:new Date().toISOString()});t.after(f.cleanup);await f.api('/api/cloud','POST',{enabled:true});
  const status=(await f.api('/api/status')).data;
  assert.equal(status.ollama.online,true);assert.equal(status.localBackends.online,false);
  const model=status.ollama.models.find(item=>item.name===MODEL);assert.equal(model.backendOnline,false);assert.match(model.backendError,/Start the AtomicChat Strata server/);assert.equal(model.setup.phase,'downloading');
  const result=await f.chat('Please answer locally.',{cloudMode:'auto'});assert.match(result.saved.error,/Start the AtomicChat Strata server/);assert.equal(result.done.complete,false);
  const team=await f.api('/api/teams','POST',{type:'project',project:'offline-strata',objective:'Review existing local project files.',model:MODEL,cloudMode:'local',run:false,web:false,vision:false});
  assert.equal(team.status,503,team.text);assert.match(team.text,/Start the AtomicChat Strata server/);
  assert.equal(f.calls.length,0);assert.equal(f.ollamaCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('stale download heartbeats report interrupted setup and retain exact progress',async t=>{
  const staleAt=new Date(Date.now()-121000).toISOString();
  const f=await fixture({strataOnline:false,setupPhase:'downloading',setupUpdatedAt:staleAt});t.after(f.cleanup);
  const model=(await f.api('/api/status')).data.ollama.models.find(item=>item.name===MODEL);
  assert.equal(model.setup.phase,'interrupted');
  assert.equal(model.setup.heartbeatStale,true);
  assert.equal(model.setup.updatedAt,staleAt);
  assert.equal(model.setup.downloadedBytes,123456);
  assert.equal(model.setup.totalBytes,231000000000);
  assert.match(model.setup.message,/Last update:/);
  assert.match(model.setup.message,/resume the existing downloads/);
  assert.equal(model.backendOnline,false);
});

test('fresh download heartbeats retain downloading state',async t=>{
  const f=await fixture({strataOnline:false,setupPhase:'downloading',setupUpdatedAt:new Date().toISOString()});t.after(f.cleanup);
  const model=(await f.api('/api/status')).data.ollama.models.find(item=>item.name===MODEL);
  assert.equal(model.setup.phase,'downloading');
  assert.equal(model.setup.heartbeatStale,undefined);
  assert.equal(model.setup.message,'Exact model setup status');
});

test('stale resource-wait heartbeats report interrupted setup without claiming an active wait or deleting completed progress',async t=>{
  const staleAt=new Date(Date.now()-121000).toISOString();
  const f=await fixture({strataOnline:false,setupPhase:'waiting_for_resources',setupUpdatedAt:staleAt});t.after(f.cleanup);
  const statusFile=path.join(f.dir,'setup-status.json');
  const setup={phase:'waiting_for_resources',downloadedBytes:240271314189,totalBytes:240271314189,updatedAt:staleAt,message:'Waiting for the other Ollama model to unload.'};
  await writeFile(statusFile,JSON.stringify(setup));
  const model=(await f.api('/api/status')).data.ollama.models.find(item=>item.name===MODEL);
  assert.equal(model.setup.phase,'interrupted');assert.equal(model.setup.interruptedPhase,'waiting_for_resources');assert.equal(model.setup.heartbeatStale,true);
  assert.equal(model.setup.updatedAt,staleAt);assert.equal(model.setup.downloadedBytes,setup.totalBytes);assert.equal(model.setup.totalBytes,setup.totalBytes);
  assert.match(model.setup.message,/resource-wait status is stale; setup may have stopped/);assert.match(model.setup.message,/Last update:/);assert.match(model.setup.message,/resume setup\. Existing model files are kept/);
  assert.doesNotMatch(model.setup.message,/resume the existing downloads/);assert.equal(model.backendOnline,false);
  // The stale status is diagnosed at read time; original setup evidence is not rewritten.
  assert.deepEqual(JSON.parse(await readFile(statusFile,'utf8')),setup);
  await writeFile(statusFile,JSON.stringify({...setup,updatedAt:'invalid-heartbeat'}));
  const invalid=(await f.api('/api/status')).data.ollama.models.find(item=>item.name===MODEL);
  assert.equal(invalid.setup.phase,'interrupted');assert.match(invalid.setup.message,/last update is unavailable/);
});

test('fresh resource waits and long ready, failed, starting or verification phases preserve their real state',async t=>{
  const f=await fixture({setupPhase:'waiting_for_resources',setupUpdatedAt:new Date().toISOString()});t.after(f.cleanup);
  let model=(await f.api('/api/status')).data.ollama.models.find(item=>item.name===MODEL);
  assert.equal(model.setup.phase,'waiting_for_resources');assert.equal(model.setup.heartbeatStale,undefined);assert.equal(model.setup.interruptedPhase,undefined);assert.equal(model.backendOnline,false);
  for(const phase of ['ready','failed','starting','verifying','packing']){
    await writeFile(path.join(f.dir,'setup-status.json'),JSON.stringify({phase,updatedAt:'2026-01-01T00:00:00Z',message:'Original phase evidence',error:phase==='failed'?'Original setup failure':undefined}));
    model=(await f.api('/api/status')).data.ollama.models.find(item=>item.name===MODEL);
    assert.equal(model.setup.phase,phase);assert.equal(model.setup.heartbeatStale,undefined);assert.equal(model.setup.interruptedPhase,undefined);assert.equal(model.setup.message,'Original phase evidence');assert.equal(model.backendOnline,phase==='ready');
    if(phase==='failed')assert.equal(model.setup.error,'Original setup failure');
  }
});

test('Ollama inventory recovers from offline and empty listings while offline AtomicChat remains a separate model',async t=>{
  const f=await fixture({ollamaOnline:false,strataOnline:false,setupPhase:'ready'});t.after(f.cleanup);
  let status=(await f.api('/api/status')).data;
  assert.equal(status.ollama.online,false);assert.deepEqual(status.ollama.models.map(item=>item.name),[MODEL]);assert.equal(status.localBackends.online,false);
  f.setOllama({online:true,models:[]});status=(await f.api('/api/status')).data;
  assert.equal(status.ollama.online,true);assert.deepEqual(status.ollama.models.map(item=>item.name),[MODEL]);
  const names=['qwen3:14b','qwen3:8b','qwen3.5:4b','qwen3.8:27b','gemma4:12b-it-q4_K_M','deepseek-v4.1-flash:1017-cloud','huihui_ai/qwen3-abliterated:14b','huihui_ai/qwen3.5-abliterated:9b','huihui_ai/Qwen3.8-abliterated:27b-q4_K_M'];
  f.setOllama({models:names.map(name=>({name,capabilities:['completion','tools']}))});status=(await f.api('/api/status')).data;
  assert.equal(status.ollama.online,true);assert.deepEqual(status.ollama.models.map(item=>item.name),[...names,MODEL]);assert.equal(status.ollama.models.at(-1).backendOnline,false);
  assert.equal(status.ollama.preferredModel,'huihui_ai/qwen3.5-abliterated:9b');assert.equal(f.calls.length,0);assert.equal(f.ollamaCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('unregistered AtomicChat reports setup guidance and an unrelated served model is not ready',async t=>{
  const f=await fixture({registration:false});t.after(f.cleanup);
  const result=await f.chat('Please answer locally.');assert.match(result.saved.error,/not installed in Ollama or registered/);assert.equal(f.ollamaCalls.length,0);
  const mismatch=await fixture({advertisedModel:'unrelated-model'});t.after(mismatch.cleanup);
  const status=(await mismatch.api('/api/status')).data;assert.equal(status.localBackends.online,false);assert.match(status.localBackends.backends[0].backendError,/exact AtomicChat model/);
  const blocked=await mismatch.chat('Please answer locally.');assert.equal(blocked.done.complete,false);assert.equal(mismatch.calls.length,0);
});

test('an explicitly registered server alias preserves the selected HF ID in saved messages',async t=>{
  const f=await fixture({advertisedModel:'atomic-iq1',backend:{apiModel:'atomic-iq1'}});t.after(f.cleanup);
  const result=await f.chat('Explain this simple function locally.');assert.equal(result.done.complete,true,result.response.text);
  assert.equal(f.calls[0].model,'atomic-iq1');assert.equal(result.saved.model,MODEL);assert.equal(result.saved.routing.model,MODEL);
});

test('non-loopback and credentialed endpoints cannot become a local backend',async t=>{
  for(const baseUrl of ['https://api.openai.com/v1','http://example.com:8898/v1','http://localhost:8898/v1','http://user:secret@127.0.0.1:8898/v1','http://127.0.0.1:8898/v1?key=secret']){
    const f=await fixture({backend:{baseUrl}});try{
      const status=(await f.api('/api/status')).data;assert.match(status.localBackends.error,/numeric loopback/);assert.equal(status.localBackends.backends.length,0);
      const result=await f.chat('Please answer offline only.');assert.match(result.saved.error,/configuration is invalid/);assert.equal(f.calls.length,0);assert.equal(f.cloudCalls.length,0);assert.equal(f.ollamaCalls.length,0);
    }finally{await f.cleanup();}
  }
});

test('local model probes never follow redirects to another endpoint',async t=>{
  const f=await fixture({modelsRedirect:true});t.after(f.cleanup);
  const status=(await f.api('/api/status')).data;assert.equal(status.localBackends.online,false);
  const result=await f.chat('Explain this locally.');assert.equal(result.done.complete,false);assert.equal(f.cloudCalls.length,0);assert.equal(f.calls.length,0);
});

test('lazy service advertisement cannot report ready before model setup verification',async t=>{
  const f=await fixture({setupPhase:'starting'});t.after(f.cleanup);
  const status=(await f.api('/api/status')).data,model=status.localBackends.backends[0];
  assert.equal(model.backendServiceOnline,true);assert.equal(model.backendOnline,false);assert.match(model.backendError,/setup.*not finished/);
  const result=await f.chat('Explain this locally.');assert.equal(result.done.complete,false);assert.equal(f.calls.length,0);
});

test('team roles can use the registered model with Ollama offline and preserve native tool history',async t=>{
  const f=await fixture({ollamaOnline:false});t.after(f.cleanup);
  const created=await f.api('/api/teams','POST',{type:'project',project:'strata-team',objective:'TOOL_ROUND_TRIP: inspect this existing project and summarize it.',projectType:'website',model:MODEL,cloudMode:'local',run:false,web:false,vision:false});
  assert.equal(created.status,201,created.text);let task;
  for(let attempt=0;attempt<120;attempt++){task=(await f.api(`/api/teams/${created.data.task.id}`)).data.task;if(!['queued','running'].includes(task.status))break;await wait(30);}
  assert.equal(task.status,'completed',JSON.stringify(task));assert.equal(task.model,MODEL);
  assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'&&step.routing.provider==='strata'));
  assert.equal(task.steps[0].calls,0);assert.ok(task.steps.slice(1).every(step=>step.calls===1));
  assert.ok(!task.actions.some(action=>action.agentRole==='orchestrator'),'The no-tool planning role must not fabricate action history.');
  assert.equal(task.actions.length,5);assert.ok(task.actions.every(action=>action.success===true&&!action.error));
  const secondRounds=f.calls.filter(body=>body.messages.some(item=>item.role==='tool'));assert.equal(secondRounds.length,5);assert.equal(f.calls.length,11);
  for(const name of ['Researcher','Coding agent','Testing agent','Review agent','Improvement agent'])assert.equal(secondRounds.filter(body=>body.messages.some(item=>item.role==='system'&&item.content.includes('Your role is '+name+'.'))).length,1,'Native call history must survive for '+name);
  for(const body of secondRounds){
    const assistant=body.messages.find(item=>item.tool_calls?.length),tool=body.messages.find(item=>item.role==='tool'),call=assistant.tool_calls[0];
    assert.equal(call.id,'call_atomic_native_42');assert.equal(tool.tool_call_id,'call_atomic_native_42');assert.equal(assistant.reasoning_content,'I will inspect available local projects. ');
    assert.ok(body.tools.some(item=>item.function.name===call.function.name),'Every fixture call must have been advertised to that role.');
    const result=JSON.parse(tool.content);assert.ok(!result.error);assert.notEqual(result.success,false);
    if(call.function.name==='site_files'){assert.deepEqual(JSON.parse(call.function.arguments),{project:'strata-team'});assert.equal(result.project,'strata-team');assert.ok(result.files.includes('index.html'));}
    else {assert.equal(call.function.name,'site_list');assert.ok(result.projects.includes('strata-team'));}
  }
  assert.ok(f.calls.every(body=>body.reasoning_effort==='none'),'Omitted team thinking remains disabled.');
  assert.equal(f.ollamaCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('explicit deliberate planning and UI thinking persist through all team roles and retry',async t=>{
  const f=await fixture();t.after(f.cleanup);
  const created=await f.api('/api/teams','POST',{type:'project',project:'strata-thinking',objective:'Think carefully while inspecting this project and summarizing its files.',projectType:'website',model:MODEL,cloudMode:'local',run:false,web:false,vision:false,options:{think:true}});
  assert.equal(created.status,201,created.text);
  async function finish(id){let task;for(let i=0;i<120;i++){task=(await f.api(`/api/teams/${id}`)).data.task;if(!['queued','running'].includes(task.status))break;await wait(30);}assert.ok(['completed','needs_fixes'].includes(task.status),JSON.stringify(task));assert.equal(task.thinking,true);}
  await finish(created.data.task.id);
  const retried=await f.api(`/api/teams/${created.data.task.id}/retry`,'POST',{});assert.equal(retried.status,201,retried.text);await finish(retried.data.task.id);
  assert.equal(f.calls.length,12);assert.ok(f.calls.every(body=>body.reasoning_effort==='high'&&body.chat_template_kwargs.enable_thinking===true));
});

test('truncated streams and stalled Strata continuations persist an incomplete response',async t=>{
  const f=await fixture();t.after(f.cleanup);
  for(const [prompt,pattern] of [['INCOMPLETE_STREAM',/ended before completion/],['OUTPUT_LIMIT',/without new progress/]]){
    const result=await f.chat(prompt);assert.equal(result.done.complete,false,result.response.text);assert.match(result.saved.error,pattern);assert.match(result.saved.content,/exact local AtomicChat/);
  }
});
