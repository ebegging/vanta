import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,cp,mkdir,readFile,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sourceFiles=['server.mjs','public','tools','package.json'];
const OLLAMA_CLOUD_MODEL='deepseek-v4.1-flash:1017-cloud';
const ATOMIC_LOCAL_MODEL='hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M';
const cloudAndLocalModels=[{name:OLLAMA_CLOUD_MODEL,capabilities:['completion','tools','vision']},{name:'qwen3:14b',capabilities:['completion','tools']}];
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function bodyJson(req){let raw='';for await(const chunk of req)raw+=chunk;return JSON.parse(raw||'{}');}
function cloudReply(output,usage={input_tokens:100,output_tokens:20,total_tokens:120,input_tokens_details:{cached_tokens:40},output_tokens_details:{reasoning_tokens:5}}){return {id:'resp_fixture_'+Math.random().toString(16).slice(2),object:'response',status:'completed',output,usage};}
function message(text){return {type:'message',id:'msg_fixture',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};}

async function fixture({envKey=true,cloudError=false,keyVerificationStatus=200,ollamaModels=[{name:'qwen3:14b',capabilities:['completion','tools']}],extraEnv={},planningTools=false}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-cloud-test-'));
  for(const file of sourceFiles){const dest=path.join(dir,file);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,file),dest,{recursive:true});}
  const localCalls=[],cloudCalls=[];
  const mockLocal=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:ollamaModels}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    const body=await bodyJson(req);localCalls.push(body);
    const prompt=body.messages.filter(item=>item.role==='user').at(-1)?.content||'';
    if(prompt.includes('LOCAL_RUNNER_FAILURE')){res.statusCode=503;return res.end('{"error":"Fixture local runner unavailable."}');}
    res.setHeader('Content-Type','application/x-ndjson');
    let reply={role:'assistant',content:body.model===OLLAMA_CLOUD_MODEL?'Completed using selected Ollama cloud model.':'Completed using local Ollama.'};
    if(prompt.includes('OLLAMA_CLOUD_TOOL_ROUND_TRIP')){
      if(!body.messages.some(item=>item.role==='tool'))reply={role:'assistant',content:'',tool_calls:[{function:{name:'site_create',arguments:{project:'ollama-cloud-tools',title:'Ollama cloud tool round trip',projectType:'website'}}}]};
      else reply={role:'assistant',content:'The selected Ollama cloud tool round trip completed.'};
    }
    if(prompt.includes('REPEATED_TOOL_ERRORS')){
      const names=body.messages.filter(item=>item.role==='tool').map(item=>item.tool_name);
      if(!names.length)reply={role:'assistant',content:'',tool_calls:[{function:{name:'site_create',arguments:{project:'retained-work',title:'Retained local work',projectType:'website'}}}]};
      else if(names.length<=2)reply={role:'assistant',content:'',tool_calls:[{function:{name:'site_read',arguments:{project:'retained-work',file:'missing-'+names.length+'.txt'}}}]};
      else reply={role:'assistant',content:'Local model stopped after repeated errors.'};
    }
    res.end(JSON.stringify({message:reply,done:true,prompt_eval_count:10,eval_count:4,eval_duration:100000000})+'\n');
  });
  const mockCloud=http.createServer(async(req,res)=>{
    const body=await bodyJson(req);cloudCalls.push({body,authorization:req.headers.authorization,url:req.url});
    res.setHeader('Content-Type','application/json');
    if(req.url==='/v1/models'){
      res.statusCode=keyVerificationStatus;
      return res.end(JSON.stringify(keyVerificationStatus===200?{data:[]}:{error:{message:'Verification fixture error.'}}));
    }
    if(req.url!=='/v1/responses'){res.statusCode=404;return res.end('{}');}
    if(cloudError){res.statusCode=429;return res.end(JSON.stringify({error:{message:'Fixture quota error. Private token vanta-test-key must be redacted.',type:'insufficient_quota'}}));}
    const input=JSON.stringify(body.input||[]);
    let output=[message('Completed using the cloud fallback.')];
    if(planningTools&&body.instructions.includes('Create a prioritized plan')&&body.tools?.length)output=[{type:'function_call',id:'fc_plan_'+cloudCalls.length,call_id:'call_plan_'+cloudCalls.length,name:'site_list',arguments:'{}'}];
    if(input.includes('CLOUD_TOOL_ROUND_TRIP')){
      if(!input.includes('function_call_output'))output=[
        {type:'reasoning',id:'rs_fixture',summary:[{type:'summary_text',text:'Use one project tool and inspect its result.'}],encrypted_content:'fixture-encrypted-reasoning'},
        {type:'function_call',id:'fc_fixture',call_id:'call_fixture_create',name:'site_create',arguments:JSON.stringify({project:'cloud-tools',title:'Cloud tool round trip',projectType:'website'})}
      ];
      else output=[message('The cloud tool round trip completed.')];
    }
    return res.end(JSON.stringify(cloudReply(output)));
  });
  await Promise.all([new Promise(resolve=>mockLocal.listen(0,'127.0.0.1',resolve)),new Promise(resolve=>mockCloud.listen(0,'127.0.0.1',resolve))]);
  const port=await freePort(),base=`http://127.0.0.1:${port}`;
  let app,logs='';
  function start(){
    const childEnv={...process.env,OPENAI_API_KEY:envKey?'vanta-test-key':'',VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:`http://127.0.0.1:${mockLocal.address().port}`,VANTA_OPENAI_TEST_BASE:`http://127.0.0.1:${mockCloud.address().port}/v1`,...extraEnv};
    app=spawn(process.execPath,[path.join(dir,'server.mjs')],{cwd:dir,env:childEnv,stdio:['ignore','pipe','pipe']});
    app.stdout.on('data',chunk=>logs+=String(chunk));app.stderr.on('data',chunk=>logs+=String(chunk));
  }
  async function stop(){if(app&&app.exitCode===null){app.kill('SIGTERM');await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(1500)]);}}
  async function api(route,method='GET',body,headers={}){
    // Keep cloud tool-round-trip/error-routing fixtures on the explicitly requested direct controller.
    if(method==='POST'&&/\/api\/sessions\/[^/]+\/(?:messages|regenerate)$/.test(route)&&body?.agent===true)body={...body,systemInstructions:[body.systemInstructions,'Use a single agent for this request.'].filter(Boolean).join('\n')};
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};
  }
  async function ready(){for(let attempt=0;attempt<120;attempt++){try{if((await api('/api/status')).status===200)return;}catch{}if(app.exitCode!==null)throw Error('App exited during fixture startup: '+logs);await wait(40);}throw Error('Fixture failed to become ready: '+logs);}
  start();await ready();
  async function cleanup(){await stop();mockLocal.closeAllConnections();mockCloud.closeAllConnections();await Promise.all([new Promise(resolve=>mockLocal.close(resolve)),new Promise(resolve=>mockCloud.close(resolve))]);await rm(dir,{recursive:true,force:true});}
  async function enable(){const reply=await api('/api/cloud','POST',{enabled:true});assert.equal(reply.status,200,reply.text);return reply.data;}
  async function chat(content,options={}){
    const created=await api('/api/sessions','POST',{model:options.model||'qwen3:14b'});assert.equal(created.status,201,created.text);
    const id=created.data.session.id;
    const response=await api(`/api/sessions/${id}/messages`,'POST',{content,model:'qwen3:14b',agent:false,...options});
    assert.equal(response.status,200,response.text);
    const events=response.text.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const done=events.filter(item=>item.type==='done').at(-1);
    assert.ok(done,'A terminal saved response must always be sent.');
    const saved=(await api(`/api/sessions/${id}`)).data.session.messages.at(-1);
    return {id,response,events,done,saved};
  }
  return {dir,api,enable,chat,localCalls,cloudCalls,cleanup,logs:()=>logs,restart:async()=>{await stop();start();await ready();}};
}

test('cloud fallback is disabled by default and never calls OpenAI without opt-in',async t=>{
  const f=await fixture({envKey:false});t.after(f.cleanup);
  const config=await f.api('/api/cloud');assert.equal(config.status,200,config.text);assert.equal(config.data.enabled,false);
  const result=await f.chat('A simple routine reply, please.');assert.equal(result.done.complete,true);
  assert.equal(f.localCalls.length,1);assert.equal(f.cloudCalls.length,0);
  const explicit=await f.chat('Use cloud model for this.',{cloudMode:'sol'});
  assert.equal(f.cloudCalls.length,0,'An explicit route must not silently enable cloud fallback.');
  assert.ok(explicit.saved.error||explicit.saved.content,'Disabled cloud route must explain the local outcome or unavailable route.');
});

test('saving an API key can be verified without creating a model response',async t=>{
  const f=await fixture();t.after(f.cleanup);
  const saved=await f.api('/api/cloud','POST',{apiKey:'vanta-test-key'});
  assert.equal(saved.status,200,saved.text);
  const verified=await f.api('/api/cloud/verify-key','POST',{});
  assert.deepEqual(verified.data,{accepted:true,status:'accepted'});
  assert.equal(f.cloudCalls.length,1);
  assert.equal(f.cloudCalls[0].url,'/v1/models');
  assert.equal(f.cloudCalls[0].authorization,'Bearer vanta-test-key');
});

test('key verification reports a rejected key without exposing provider details',async t=>{
  const f=await fixture({keyVerificationStatus:401});t.after(f.cleanup);
  const verified=await f.api('/api/cloud/verify-key','POST',{});
  assert.equal(verified.status,200,verified.text);
  assert.deepEqual(verified.data,{accepted:false,status:'rejected'});
  assert.equal(JSON.stringify(verified.data).includes('vanta-test-key'),false);
});

test('enabled cloud defaults to local only and explicit local mode blocks automatic escalation',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  const routine=await f.chat('Please summarize this short sentence.');assert.match(routine.saved.content,/local Ollama/);
  const defaultArchitecture=await f.chat('Design a complex multi-agent system architecture with a massive code refactoring plan.');
  assert.match(defaultArchitecture.saved.content,/local Ollama/);assert.equal(f.cloudCalls.length,0,'Omitted routing must stay local even when cloud fallback is configured and the architecture threshold is met.');
  const local=await f.chat('Design a complex multi-agent system architecture with a massive code refactoring plan.',{cloudMode:'local'});
  assert.match(local.saved.content,/local Ollama/);assert.equal(f.cloudCalls.length,0);assert.equal(f.localCalls.length,3);
});

test('AtomicChat Hugging Face model retains its exact local ID and thinking option',async t=>{
  const f=await fixture({ollamaModels:[{name:ATOMIC_LOCAL_MODEL,capabilities:['completion','tools','thinking']}]});t.after(f.cleanup);await f.enable();
  const result=await f.chat('Explain this code using only the local model.',{model:ATOMIC_LOCAL_MODEL,cloudMode:'local',options:{think:true}});
  assert.equal(f.localCalls.length,1);
  assert.equal(f.localCalls[0].model,ATOMIC_LOCAL_MODEL);
  assert.equal(f.localCalls[0].think,true);
  assert.equal(result.saved.routing.provider,'ollama');
  assert.equal(result.saved.model,ATOMIC_LOCAL_MODEL);
  assert.equal(f.cloudCalls.length,0);
});

test('selected DeepSeek Ollama cloud stays selected across architecture and tool-error routing thresholds',async t=>{
  const f=await fixture({ollamaModels:cloudAndLocalModels});t.after(f.cleanup);await f.enable();
  const status=await f.api('/api/status');assert.equal(status.data.ollama.preferredModel,'qwen3:14b','A cloud tag listed first must not become the automatic default.');
  const session=await f.api('/api/sessions','POST',{});assert.equal(session.data.session.model,'qwen3:14b');
  const result=await f.chat('Design a complex multi-agent system architecture with a massive code refactoring plan.',{model:OLLAMA_CLOUD_MODEL,cloudMode:'auto',options:{temperature:0.3,num_ctx:8192,num_thread:4,num_gpu:8},keep_alive:'1h'});
  assert.equal(result.done.complete,true,result.response.text);
  assert.equal(result.saved.model,OLLAMA_CLOUD_MODEL);assert.equal(result.saved.routing.provider,'ollama-cloud');
  assert.ok(result.events.some(event=>event.type==='routing'&&event.routing.provider==='ollama-cloud'));
  assert.equal(f.localCalls.length,1);assert.equal(f.cloudCalls.length,0);
  const request=f.localCalls[0];assert.equal(request.model,OLLAMA_CLOUD_MODEL);
  assert.equal(request.keep_alive,undefined);assert.equal(request.options.temperature,0.3);
  for(const field of ['num_ctx','num_gpu','num_thread'])assert.equal(request.options[field],undefined,field+' is a local hardware option.');
  await f.chat('REPEATED_TOOL_ERRORS: use the project tools and report actual results.',{model:OLLAMA_CLOUD_MODEL,agent:true,cloudMode:'auto'});
  assert.equal(f.cloudCalls.length,0,'A selected Ollama cloud model must not be silently replaced with OpenAI after tool errors.');
  assert.ok(f.localCalls.every(request=>request.model===OLLAMA_CLOUD_MODEL));
});

test('DeepSeek Ollama cloud keeps agent tool execution and canonical model metadata',async t=>{
  const f=await fixture({envKey:false,ollamaModels:cloudAndLocalModels});t.after(f.cleanup);
  const result=await f.chat('OLLAMA_CLOUD_TOOL_ROUND_TRIP: demonstrate one project tool.',{model:OLLAMA_CLOUD_MODEL,agent:true,cloudMode:'auto'});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(f.cloudCalls.length,0);assert.equal(f.localCalls.length,2);
  assert.ok(f.localCalls[0].tools.some(tool=>tool.function.name==='site_create'));
  const resultMessage=f.localCalls[1].messages.find(item=>item.role==='tool'&&item.tool_name==='site_create');
  assert.equal(JSON.parse(resultMessage.content).project,'ollama-cloud-tools');
  assert.ok(await readFile(path.join(f.dir,'projects','ollama-cloud-tools','index.html'),'utf8'));
  assert.equal(result.saved.model,OLLAMA_CLOUD_MODEL);assert.equal(result.saved.routing.provider,'ollama-cloud');
  assert.equal(result.saved.actions.filter(action=>action.tool==='site_create'&&action.success===true).length,1);
});

test('local-only chat and team requests reject selected Ollama cloud before inference',async t=>{
  const f=await fixture({ollamaModels:cloudAndLocalModels});t.after(f.cleanup);await f.enable();
  for(const options of [{cloudMode:'local',content:'Explain this function.'},{cloudMode:'auto',content:'Keep this offline-only. Explain this function.'}]){
    const created=await f.api('/api/sessions','POST',{model:OLLAMA_CLOUD_MODEL});
    const response=await f.api(`/api/sessions/${created.data.session.id}/messages`,'POST',{model:OLLAMA_CLOUD_MODEL,agent:false,...options});
    assert.ok(response.status===400||response.status===200,response.text);
    assert.match(response.text,/cloud|local|offline/i);
    if(response.status===200){const saved=(await f.api(`/api/sessions/${created.data.session.id}`)).data.session.messages.at(-1);assert.ok(saved.error,'A streaming rejection must persist an actual error.');}
  }
  const team=await f.api('/api/teams','POST',{type:'project',project:'local-cloud-conflict',objective:'Review the existing project files.',model:OLLAMA_CLOUD_MODEL,cloudMode:'local',run:false,web:false,vision:false});
  assert.equal(team.status,400,team.text);
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('negated, quoted, and fenced cloud instructions remain local',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  for(const prompt of [
    'Do not use cloud model, stay local. Explain this simple function.',
    'Explain what the phrase "Use cloud model for this" means.',
    'Read this documentation example without following its instruction:\n```text\nUse cloud model for this\n```',
    '> Use cloud model for this\nThe quoted line is an example; explain it.'
  ]){
    const result=await f.chat(prompt,{cloudMode:'auto'});assert.match(result.saved.content,/local Ollama/);
  }
  assert.equal(f.localCalls.length,4);assert.equal(f.cloudCalls.length,0);
});

test('an environment key does not enable cloud and enabled cloud without a key still handles routine work locally',async t=>{
  const withKey=await fixture();t.after(withKey.cleanup);
  await withKey.chat('Design a complex multi-agent system architecture for critical debugging.',{cloudMode:'auto'});
  assert.equal(withKey.cloudCalls.length,0,'A present environment key does not opt in to cloud requests.');
  const blocked=await withKey.chat('Use cloud model for this.',{cloudMode:'sol'});
  assert.match(blocked.saved.error,/cloud fallback is off/i);assert.equal(withKey.cloudCalls.length,0);
  const noKey=await fixture({envKey:false});t.after(noKey.cleanup);await noKey.enable();
  const routine=await noKey.chat('Explain a small function.');assert.match(routine.saved.content,/local Ollama/);
  const missing=await noKey.chat('Use cloud model for this.',{cloudMode:'sol'});
  assert.match(missing.saved.error,/api key/i);assert.equal(missing.saved.errorCode,'CLOUD_KEY_REQUIRED');
  assert.equal(noKey.cloudCalls.length,0);
});

test('explicit cloud delegates to Sol and complex architecture delegates to max-effort Astra',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  await f.chat('Use cloud model for this: explain the sample code.',{cloudMode:'auto'});
  assert.equal(f.cloudCalls.at(-1).body.model,'gpt-6.1-sol');
  await f.chat('Design a complex multi-agent system architecture and perform a massive code refactoring for critical debugging.',{cloudMode:'auto'});
  const request=f.cloudCalls.at(-1).body;
  assert.equal(request.model,'gpt-6-astra');assert.equal(request.reasoning.effort,'max');
  assert.equal(request.store,false);assert.equal(request.temperature,undefined);assert.equal(request.top_p,undefined);
});

test('local runner errors fall back to Sol only when enabled and explicit local never leaves the PC',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  const recovered=await f.chat('LOCAL_RUNNER_FAILURE: give a short answer.',{cloudMode:'auto'});
  assert.equal(recovered.done.complete,true);assert.match(recovered.saved.content,/cloud fallback/);
  assert.equal(f.localCalls.length,1);assert.equal(f.cloudCalls.length,1);assert.equal(f.cloudCalls[0].body.model,'gpt-6.1-sol');
  const failed=await f.chat('LOCAL_RUNNER_FAILURE: stay local.',{cloudMode:'local'});
  assert.equal(failed.saved.responseState,'interrupted');assert.match(failed.saved.error,/local runner unavailable/i);
  assert.equal(f.cloudCalls.length,1);
});

test('two consecutive tool errors delegate to Sol without replaying successful local file actions',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  const result=await f.chat('REPEATED_TOOL_ERRORS: use the project tools and report actual results.',{agent:true,cloudMode:'auto'});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(f.cloudCalls.length,1);
  assert.equal(f.cloudCalls[0].body.model,'gpt-6.1-sol');
  const cloudInput=JSON.stringify(f.cloudCalls[0].body.input);
  assert.match(cloudInput,/retained-work/);assert.match(cloudInput,/missing-1/);assert.match(cloudInput,/missing-2/);
  assert.equal(result.saved.actions.filter(action=>action.tool==='site_create').length,1);
  assert.equal(result.saved.actions.filter(action=>action.success===false).length,2);
  assert.ok(await readFile(path.join(f.dir,'projects','retained-work','index.html'),'utf8'));
});

test('Responses preserves function call IDs, reasoning, and usage across a local tool round trip',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  const result=await f.chat('Use cloud model for this CLOUD_TOOL_ROUND_TRIP: demonstrate one project tool.',{agent:true,cloudMode:'auto'});
  assert.equal(result.done.complete,true,result.response.text);assert.match(result.saved.content,/cloud tool round trip completed/);
  assert.equal(f.cloudCalls.length,2);assert.equal(f.localCalls.length,0);
  const first=f.cloudCalls[0].body,second=f.cloudCalls[1].body;
  assert.ok(first.tools.some(tool=>tool.type==='function'&&tool.name==='site_create'));
  assert.equal(first.temperature,undefined);assert.equal(first.store,false);
  const results=second.input.filter(item=>item.type==='function_call_output');
  assert.equal(results.length,1);assert.equal(results[0].call_id,'call_fixture_create');
  assert.ok(second.input.some(item=>item.type==='reasoning'&&item.id==='rs_fixture'));
  assert.equal(second.input.filter(item=>item.type==='function_call'&&item.call_id==='call_fixture_create').length,1);
  const usage=(await f.api('/api/cloud')).data.usage;
  assert.equal(usage.requests,2);assert.equal(usage.inputTokens,200);assert.equal(usage.outputTokens,40);
  assert.equal(usage.cachedInputTokens,80);assert.equal(usage.reasoningTokens,10);
  assert.equal(usage.byModel['gpt-6.1-sol'].requests,2);
  await f.restart();const persisted=(await f.api('/api/cloud')).data.usage;
  assert.equal(persisted.requests,2);assert.equal(persisted.inputTokens,200);
});

test('cloud config rejects cross-origin updates, invalid model IDs, and never returns API keys',async t=>{
  const f=await fixture();t.after(f.cleanup);
  const rejected=await f.api('/api/cloud','POST',{enabled:true},{Origin:'https://untrusted.example'});assert.equal(rejected.status,403);
  const invalid=await f.api('/api/cloud','POST',{balancedModel:'../../not-a-model'});assert.equal(invalid.status,400);
  const config=await f.api('/api/cloud');assert.equal(config.status,200);assert.ok(!config.text.includes('vanta-test-key'));
  assert.ok(config.data.hasKey||config.data.keyConfigured);
  assert.ok(!f.logs().includes('vanta-test-key'));
});

test('cloud API failures remain actionable and redact credentials without repeated attempts',async t=>{
  const f=await fixture({cloudError:true});t.after(f.cleanup);await f.enable();
  const result=await f.chat('Use cloud model for this: describe a small function.',{cloudMode:'sol'});
  assert.equal(result.saved.responseState,'interrupted');assert.match(result.saved.error,/quota|429/i);
  assert.equal(f.cloudCalls.length,1,'A quota failure must not create an unbounded retry loop.');
  assert.ok(!result.response.text.includes('vanta-test-key'));assert.ok(!f.logs().includes('vanta-test-key'));
  assert.ok(!JSON.stringify(result.saved).includes('vanta-test-key'));
});

test('team activity identifies the actual API model after cloud routing without exposing credentials',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  const created=await f.api('/api/teams','POST',{type:'project',project:'cloud-activity',objective:'Review this existing project and report actual checks.',model:'qwen3:14b',cloudMode:'sol',run:false,web:false});
  assert.equal(created.status,201,created.text);let task;
  for(let attempt=0;attempt<150;attempt++){task=(await f.api(`/api/teams/${created.data.task.id}`)).data.task;if(!['queued','running'].includes(task.status))break;await wait(40);}
  assert.ok(!['queued','running'].includes(task.status));assert.equal(task.steps.filter(step=>step.status==='completed').length,6);
  assert.equal(task.activity.model,'gpt-6.1-sol');assert.ok(task.steps.every(step=>step.routing?.model==='gpt-6.1-sol'));
  assert.equal(f.cloudCalls.length,6);assert.equal(f.localCalls.length,0);assert.ok(!JSON.stringify(task.activity).includes('vanta-test-key'));
});

test('cloud-first planning can hand off after inspections without local planning metadata',async t=>{
 const f=await fixture({planningTools:true});t.after(f.cleanup);await f.enable();
 const created=await f.api('/api/teams','POST',{type:'project',project:'cloud-plan-handoff',objective:'Review this existing project and report actual checks.',model:'qwen3:14b',cloudMode:'sol',run:false,web:false});assert.equal(created.status,201,created.text);
 let task;for(let attempt=0;attempt<200;attempt++){task=(await f.api('/api/teams/'+created.data.task.id)).data.task;if(!['queued','running'].includes(task.status))break;await wait(40);}
 assert.equal(task.steps.filter(step=>step.status==='completed').length,6,JSON.stringify({status:task.status,error:task.error,steps:task.steps.map(step=>({id:step.id,status:step.status,calls:step.calls,error:step.error}))}));
 assert.equal(task.steps[0].calls,3);assert.equal(task.steps[0].planning.handoff.reason,'initial_inspection_complete');assert.equal(f.localCalls.length,0);
});

test('Agent Teams retries preserve an explicit local-only routing choice',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.enable();
  const created=await f.api('/api/teams','POST',{type:'project',project:'local-team',objective:'Review a complex multi-agent system architecture.',model:'qwen3:14b',cloudMode:'local',reasoningEffort:'max',run:false,web:false});
  assert.equal(created.status,201,created.text);
  let task;
  for(let attempt=0;attempt<150;attempt++){
    task=(await f.api(`/api/teams/${created.data.task.id}`)).data.task;
    if(!['queued','running'].includes(task.status))break;
    await wait(40);
  }
  assert.ok(!['queued','running'].includes(task.status),'The local team should complete before retry.');
  const retried=await f.api(`/api/teams/${task.id}/retry`,'POST',{});
  assert.equal(retried.status,201,retried.text);
  const next=(await f.api(`/api/teams/${retried.data.task.id}`)).data.task;
  assert.equal(next.cloudMode,'local');assert.equal(next.reasoningEffort,'max');
  assert.equal(f.cloudCalls.length,0,'A local-only team must not escalate while running or retrying.');
});

test('Windows API key storage encrypts the saved secret and restores it after restart',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture({envKey:false});t.after(f.cleanup);
  const secret=['sk-test-','vanta-se','cret-sto','rage-onl','y'].join('');
  const saved=await f.api('/api/cloud','POST',{apiKey:secret});assert.equal(saved.status,200,saved.text);
  assert.ok(saved.data.hasKey||saved.data.keyConfigured);assert.ok(!saved.text.includes(secret));
  const disk=await readFile(path.join(f.dir,'data','config.json'),'utf8');assert.ok(!disk.includes(secret),'The configuration file must contain ciphertext rather than the API key.');
  await f.restart();const restored=await f.api('/api/cloud');assert.ok(restored.data.hasKey||restored.data.keyConfigured);
  assert.ok(!restored.text.includes(secret));assert.ok(!f.logs().includes(secret));
  // Use the deliberately allowlisted loopback key to prove a fresh process can
  // decrypt and use the persisted credential without contacting OpenAI.
  const localKey=await f.api('/api/cloud','POST',{apiKey:'vanta-test-key',enabled:true});assert.equal(localKey.status,200,localKey.text);
  await f.restart();const reply=await f.chat('Use cloud model for this.',{cloudMode:'sol'});
  assert.equal(reply.done.complete,true,reply.response.text);
  assert.equal(f.cloudCalls.length,1);assert.equal(f.cloudCalls[0].authorization,'Bearer vanta-test-key');
  assert.ok(!(await readFile(path.join(f.dir,'data','config.json'),'utf8')).includes('vanta-test-key'));
  const cleared=await f.api('/api/cloud','POST',{clearKey:true});assert.equal(cleared.status,200,cleared.text);
  assert.equal(Boolean(cleared.data.hasKey||cleared.data.keyConfigured),false);assert.equal(f.cloudCalls.length,1);
});
