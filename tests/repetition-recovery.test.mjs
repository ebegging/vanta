import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,cp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceFiles=['server.mjs','public','tools','package.json'];
const REPEAT_ERROR='prediction aborted, token repeat limit reached';
const ATOMIC_MODEL='hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M';
const CLOUD_MODEL='deepseek-v4.1-flash:1017-cloud';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function bodyJson(req){let raw='';for await(const chunk of req)raw+=chunk;return JSON.parse(raw||'{}');}
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function until(predicate,message){for(let i=0;i<160;i++){if(await predicate())return;await wait(25);}throw Error(message);}
const evidenceFile=number=>`evidence/item-${String(number).padStart(3,'0')}.txt`;
const evidenceContent=number=>`Verified local evidence item ${number}.\n`;
async function createInspectionEvidence(dir,project,count){
  const folder=path.join(dir,'projects',project);
  await mkdir(path.join(folder,'evidence'),{recursive:true});
  await Promise.all(Array.from({length:count},(_,index)=>writeFile(path.join(folder,evidenceFile(index+1)),evidenceContent(index+1))));
}
function assertInspectionEvidence(calls,project,count){
  const observed=new Set();
  for(const {body} of calls){
    for(let index=0;index<body.messages.length;index++){
      const message=body.messages[index];
      assert.notEqual(message.role,'tool','A tool receipt cannot be detached from its committed request.');
      if(!message.tool_calls?.length)continue;
      assert.equal(message.role,'assistant');
      for(const call of message.tool_calls){
        const receipt=body.messages[++index];
        assert.equal(receipt?.role,'tool','Every committed call retains its result in the next request.');
        assert.equal(receipt.tool_name,call.function.name);if(call.id)assert.equal(receipt.tool_call_id,call.id);
        if(receipt.tool_name!=='site_read')continue;
        const result=JSON.parse(receipt.content);
        if(result.project!==project||typeof result.content!=='string')continue;
        const number=Number(/^evidence\/item-(\d+)\.txt$/.exec(result.file)?.[1]);
        assert.ok(Number.isInteger(number)&&number>=1&&number<=count);
        assert.equal(result.content,evidenceContent(number),'The read must expose the real numbered fixture evidence.');
        assert.equal(result.complete,true);observed.add(number);
      }
    }
  }
  assert.equal(observed.size,count,'Every distinct file must have supplied actual evidence to the model.');
}

// All inference, including the cloud sentinel, stays on fixture loopback ports.
// The production application, its sessions and its configured API keys are never used.
async function fixture({provider='ollama',model=provider==='strata'?ATOMIC_MODEL:'qwen3:14b',capabilities=['completion','tools','thinking'],respond}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-repeat-test-'));
  for(const file of sourceFiles){const dest=path.join(dir,file);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,file),dest,{recursive:true});}
  const calls=[],cloudCalls=[],unexpectedLocal=[];
  const handle=async(req,res,kind)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:model,capabilities}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:model}]}));
    if(req.url==='/health')return res.end('{"status":"ok"}');
    if(!['/api/chat','/v1/chat/completions'].includes(req.url)){res.statusCode=404;return res.end('{}');}
    const body=await bodyJson(req);
    if(kind!==provider){unexpectedLocal.push({kind,body});res.statusCode=500;return res.end('{"error":"Unexpected provider switch"}');}
    const call={kind,body};calls.push(call);
    const send=part=>{if(!res.destroyed)res.write(kind==='ollama'?JSON.stringify(part)+'\n':'data: '+JSON.stringify(part)+'\n\n');};
    const begin=()=>res.setHeader('Content-Type',kind==='ollama'?'application/x-ndjson':'text/event-stream');
    const part=({content,thinking,toolCalls}={})=>{
      begin();
      if(kind==='ollama')send({message:{role:'assistant',...(content?{content}:{}),...(thinking?{thinking}:{}),...(toolCalls?{tool_calls:toolCalls}:{})},done:false});
      else send({choices:[{delta:{...(content?{content}:{}),...(thinking?{reasoning_content:thinking}:{}),...(toolCalls?{tool_calls:toolCalls.map((call,index)=>({...call,index,id:call.id||'fixture_call_'+index,type:'function',function:{...call.function,arguments:typeof call.function.arguments==='string'?call.function.arguments:JSON.stringify(call.function.arguments)}}))}:{})}}]});
    };
    const finish=(content='Recovered final answer.',toolCalls)=>{
      part({content,toolCalls});
      if(kind==='ollama')send({done:true,prompt_eval_count:20,eval_count:8,eval_duration:100000000});
      else {send({choices:[{delta:{},finish_reason:toolCalls?'tool_calls':'stop'}],usage:{prompt_tokens:20,completion_tokens:8}});res.write('data: [DONE]\n\n');}
      res.end();
    };
    const abort=({content,thinking,toolCalls,httpError=false,error=REPEAT_ERROR}={})=>{
      if(httpError){res.statusCode=500;return res.end(JSON.stringify({error}));}
      part({content,thinking,toolCalls});send({error:kind==='ollama'?error:{message:error}});res.end();
    };
    const length=({content,thinking,toolCalls}={})=>{
      part({content,thinking,toolCalls});
      if(kind==='ollama')send({done:true,done_reason:'length',prompt_eval_count:20,eval_count:8,eval_duration:100000000});
      else {send({choices:[{delta:{},finish_reason:'length'}],usage:{prompt_tokens:20,completion_tokens:8}});res.write('data: [DONE]\n\n');}
      res.end();
    };
    try{await respond({body,index:calls.length,call,res,part,finish,abort,length});}
    catch(error){if(!res.destroyed){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}}
  };
  const ollama=http.createServer((req,res)=>void handle(req,res,'ollama'));
  const compatible=http.createServer((req,res)=>void handle(req,res,provider==='strata'?'strata':'llama'));
  const cloud=http.createServer(async(req,res)=>{cloudCalls.push({url:req.url,body:await bodyJson(req)});res.statusCode=500;res.end('{"error":{"message":"Unexpected cloud request"}}');});
  await Promise.all([ollama,compatible,cloud].map(server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))));
  if(provider==='strata'){
    await mkdir(path.join(dir,'data'),{recursive:true});
    await writeFile(path.join(dir,'data','local-backends.json'),JSON.stringify({version:1,backends:[{provider:'strata',enabled:true,model,baseUrl:`http://127.0.0.1:${compatible.address().port}/v1`,maxTokens:4096}]}));
  }
  const port=await freePort(),base=`http://127.0.0.1:${port}`;
  const app=spawn(process.execPath,[path.join(dir,'server.mjs')],{cwd:dir,env:{...process.env,VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(port),OPEN_BROWSER:'0',OPENAI_API_KEY:'fixture-repeat-fixture-key',OLLAMA_BASE:`http://127.0.0.1:${ollama.address().port}`,VANTA_OPENAI_TEST_BASE:`http://127.0.0.1:${cloud.address().port}/v1`,VANTA_SPEC_TEST_ENDPOINT:provider==='llama'?`http://127.0.0.1:${compatible.address().port}`:'',VANTA_HEARTBEAT_MS:'50'},stdio:['ignore','pipe','pipe']});
  let logs='';app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);
  async function api(route,method='GET',body){
    // Legacy unlimited-generation assertions exercise explicit Maximum mode.
    // Adaptive segmented growth is checked independently below.
    if(method==='POST'&&body?.model&&body.options?.num_ctx===undefined)body={...body,options:{...body.options,num_ctx:'max'}};
    // Repetition fixtures retain one inference/tool owner; automatic-team routing has separate coverage.
    if(method==='POST'&&/\/api\/sessions\/[^/]+\/(?:messages|regenerate)$/.test(route)&&body?.agent===true&&!body.systemInstructions?.includes('Use six agents'))body={...body,systemInstructions:[body.systemInstructions,'Use a single agent for this request.'].filter(Boolean).join('\n')};
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text};}
  async function cleanup(){if(app.exitCode===null){app.kill('SIGTERM');await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(1500)]);}for(const server of [ollama,compatible,cloud]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}assert.ok(app.exitCode!==null||app.signalCode!==null,'Fixture must exit before deleting its working folder.');assert.equal(path.dirname(path.resolve(dir)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(dir),/^vanta-repeat-test-/);await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:50});}
  try{await until(async()=>{if(app.exitCode!==null)throw Error('Fixture exited: '+logs);try{return (await api('/api/teams')).status===200;}catch{return false;}},'Fixture failed to start: '+logs);}catch(error){await cleanup();throw error;}
  async function create(){const result=await api('/api/sessions','POST',{model});assert.equal(result.status,201,result.text);return result.data.session.id;}
  async function message(id,options={}){
    const response=await api(`/api/sessions/${id}/messages`,'POST',{content:'Please answer this fixture request.',model,agent:false,web:false,computer:false,run:false,cloudMode:'local',options:{think:true},...options});
    assert.equal(response.status,200,response.text);
    const events=response.text.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)),done=events.findLast(event=>event.type==='done');
    assert.ok(done,'Every response sends its authoritative terminal record. '+response.text);
    const saved=(await api(`/api/sessions/${id}`)).data.session.messages.at(-1);
    assert.equal(saved.responseState,done.message.responseState);assert.equal(saved.content,done.message.content);
    return {id,response,events,done,saved};
  }
  return {dir,model,base,calls,cloudCalls,unexpectedLocal,api,create,message,chat:async options=>message(await create(),options),cleanup};
}
function assertRecovered(result){
  assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.responseState,'completed');assert.match(result.saved.content,/Recovered final answer/);assert.ok(!result.saved.error,result.saved.error);
  assert.ok(!result.events.some(event=>event.type==='error'),'A recovered abort must not be rendered as a terminal error.');
  assert.equal(result.saved.recovery?.status,'recovered');assert.equal(result.saved.recovery?.reason,'token_repeat_limit');
  const recoveryEvents=result.events.filter(event=>event.type==='recovery');
  assert.deepEqual(recoveryEvents.map(event=>event.recovery.status),['retrying','recovered']);
  assert.ok(recoveryEvents.every(event=>event.recovery.attempt===1&&event.recovery.maxAttempts===1));
}

const PLAN_OBJECTIVE='Inspect the disposable fixture and report its contents. Planning recovery objective stays intact.';
const COMPLEX_PLAN_OBJECTIVE='Compare recovered files with the current project, resolve merge conflicts in a separate working copy, preserve originals, and verify dependencies and tests.';
const FINAL_PLAN='Inspect the supplied fixture, report only observed evidence, and identify any missing checks.';
const isRole=(body,name)=>body.messages.some(message=>message.role==='system'&&message.content.includes(`Your role is ${name}.`));
const plannerProposal={function:{name:'site_write',arguments:{project:'planning-fixture',file:'never-written.txt',content:'Uncommitted planner mutation.'}}};
async function startPlanningTeam(f,{objective=PLAN_OBJECTIVE,cloudMode='local',options={}}={}){
  // No-tool planning remains valid for analysis-only work. Create it through
  // its real chat route; implementation teams now expose task tools to Planning.
  const id=await f.create();
  const pending=f.message(id,{content:'Use six agents for analysis-only discussion of this objective:\n'+objective,agent:true,systemInstructions:'Use six agents for this analysis request.',cloudMode,options:{think:true,...options}});
  pending.then(result=>{f.planningReply=result;},error=>{f.planningRequestError=error;});
  let task;await until(async()=>{if(f.planningRequestError)throw f.planningRequestError;const state=await f.api('/api/teams');task=state.data.tasks?.[0];if(!task&&f.planningReply)throw Error('No analysis task: '+JSON.stringify({content:f.planningReply.saved.content,delegation:f.planningReply.saved.delegation}));return Boolean(task);},'Analysis team was not created');
  assert.equal(task.type,'analysis');return task.id;
}
async function finishedTeam(f,id){
  let task;await until(async()=>{const result=await f.api(`/api/teams/${id}`);assert.equal(result.status,200,result.text);task=result.data.task;return !['queued','running'].includes(task.status);},'The planning fixture team never terminated.');return task;
}
function assertPlannerRequest(body,provider,mode='brief'){
  const thinking=mode==='deliberate',maxTokens=thinking?4096:1536;
  assert.ok(!body.tools?.length,'The planner has no tools.');
  if(provider==='ollama'){assert.equal(body.think,thinking);assert.equal(body.options.num_predict,maxTokens);}
  else{assert.equal(body.max_tokens,maxTokens);assert.equal(body.chat_template_kwargs.enable_thinking,thinking);if(provider==='strata')assert.equal(body.reasoning_effort,thinking?'high':'none');}
}
function assertPlanningPolicy(planning,mode){
  const policy=planning.policy,thinking=mode==='deliberate';
  assert.ok(policy,'The persisted plan records its selected policy.');
  assert.equal(policy.mode,mode);assert.equal(policy.thinking,thinking);assert.equal(policy.maxTokens,thinking?4096:1536);
  assert.equal(typeof policy.reason,'string');assert.ok(policy.reason.trim(),'The policy explains its selection.');
  assert.ok(Array.isArray(policy.signals));if(thinking)assert.ok(policy.signals.length,'A deliberate plan records the detected complexity.');
  assert.deepEqual(planning.attemptSettings,[
    {attempt:1,mode,thinking,maxTokens:thinking?4096:1536},
    ...(planning.attempts===2?[{attempt:2,mode:'finalization',thinking:false,maxTokens:1536}]:[])
  ],'Persisted attempt settings distinguish initial selection from concise finalization.');
}
async function assertPlanningCheckpoint(f,planning,objective=PLAN_OBJECTIVE){
  assert.match(planning.checkpointPath,/^data\/model-checkpoints\/[a-f0-9-]+\.json$/);
  const bytes=await readFile(path.join(f.dir,planning.checkpointPath));
  assert.equal(bytes.length,planning.checkpointBytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),planning.checkpointSha256);
  const checkpoint=JSON.parse(bytes);assert.ok(checkpoint.messages.some(message=>message.role==='user'&&message.content.includes(objective)),'The checkpoint preserves the original goal.');
  assert.deepEqual(checkpoint.tools,[]);return checkpoint;
}

for(const provider of ['ollama','llama','strata']){
  test(`${provider} Orchestrator uses a bounded plain-text plan and leaves later roles unlimited`,async t=>{
    const f=await fixture({provider,respond:({body,finish})=>finish(isRole(body,'Orchestrator')?FINAL_PLAN:'The role completed its fixture review.')});t.after(f.cleanup);
    const task=await finishedTeam(f,await startPlanningTeam(f));
    assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(f.calls.length,6);
    const planner=f.calls.filter(call=>isRole(call.body,'Orchestrator'));assert.equal(planner.length,1);assertPlannerRequest(planner[0].body,provider);
    const step=task.steps.find(item=>item.id==='orchestrator');assert.equal(step.output,FINAL_PLAN);assert.equal(step.planning.status,'completed');assert.equal(step.planning.attempts,1);assert.equal(step.planning.recovered,false);
    assertPlanningPolicy(step.planning,'brief');
    assert.equal(step.stats.outputTokens,8);assert.ok(isRole(f.calls[1].body,'Researcher'),'A valid first plan advances directly to Researcher.');
    const coder=f.calls.find(call=>isRole(call.body,'Coding agent')).body;
    if(provider==='ollama'){assert.equal(coder.think,true);assert.equal(coder.options.num_predict,-1);}
    else if(provider==='llama')assert.equal(coder.max_tokens,-1);
    else{assert.equal(Object.hasOwn(coder,'max_tokens'),false);assert.equal(coder.reasoning_effort,'high');}
    assert.deepEqual(task.actions,[]);assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

for(const provider of ['ollama','llama','strata']){
  test(`${provider} Orchestrator selects deliberate planning for a complex recovery objective`,async t=>{
    const f=await fixture({provider,respond:({body,finish})=>finish(isRole(body,'Orchestrator')?FINAL_PLAN:'The role completed its fixture review.')});t.after(f.cleanup);
    const task=await finishedTeam(f,await startPlanningTeam(f,{objective:COMPLEX_PLAN_OBJECTIVE,options:{num_ctx:8192}}));
    assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(f.calls.length,6);
    const planner=f.calls.filter(call=>isRole(call.body,'Orchestrator'));assert.equal(planner.length,1);assertPlannerRequest(planner[0].body,provider,'deliberate');
    assert.ok(planner[0].body.messages.some(message=>message.role==='user'&&message.content.includes(COMPLEX_PLAN_OBJECTIVE)));
    const step=task.steps[0];assert.equal(step.id,'orchestrator');assert.equal(step.output,FINAL_PLAN);
    assert.equal(step.planning.status,'completed');assert.equal(step.planning.attempts,1);assert.equal(step.planning.recovered,false);assertPlanningPolicy(step.planning,'deliberate');
    assert.equal(step.stats.inputTokens,20);assert.equal(step.stats.outputTokens,8);
    assert.ok(isRole(f.calls[1].body,'Researcher'));assert.ok(JSON.stringify(f.calls[1].body.messages).includes(FINAL_PLAN));
    const coder=f.calls.find(call=>isRole(call.body,'Coding agent')).body;
    if(provider==='ollama'){assert.equal(coder.think,true);assert.equal(coder.options.num_predict,-1);}
    else if(provider==='llama')assert.equal(coder.max_tokens,-1);
    else{assert.equal(Object.hasOwn(coder,'max_tokens'),false);assert.equal(coder.reasoning_effort,'high');}
    assert.deepEqual(task.actions,[]);assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

test('Ollama deliberate planning omits unsupported thinking controls while retaining its larger budget',async t=>{
  const f=await fixture({model:'llama3.2:3b',capabilities:['completion','tools'],respond:({body,finish})=>finish(isRole(body,'Orchestrator')?FINAL_PLAN:'The role completed its fixture review.')});t.after(f.cleanup);
  const task=await finishedTeam(f,await startPlanningTeam(f,{objective:COMPLEX_PLAN_OBJECTIVE,options:{num_ctx:8192}}));
  assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(f.calls.length,6);
  const planner=f.calls.filter(call=>isRole(call.body,'Orchestrator'));assert.equal(planner.length,1);
  const body=planner[0].body;assert.equal(Object.hasOwn(body,'think'),false,'An unsupported model must receive no thinking parameter.');assert.equal(body.options.num_predict,4096);assert.ok(!body.tools?.length);
  const step=task.steps[0];assert.equal(step.id,'orchestrator');assert.equal(step.output,FINAL_PLAN);
  assert.equal(step.planning.status,'completed');assert.equal(step.planning.attempts,1);assert.equal(step.planning.recovered,false);
  const policy=step.planning.policy;assert.equal(policy.mode,'deliberate');assert.equal(policy.thinking,false);assert.equal(policy.maxTokens,4096);assert.equal(policy.omitThinkingOption,true);
  assert.match(policy.reason,/does not advertise a thinking control/i);assert.ok(Array.isArray(policy.signals)&&policy.signals.length);
  assert.deepEqual(step.planning.attemptSettings,[{attempt:1,mode:'deliberate',thinking:false,maxTokens:4096}]);
  assert.ok(isRole(f.calls[1].body,'Researcher'));assert.ok(JSON.stringify(f.calls[1].body.messages).includes(FINAL_PLAN));
  assert.equal(step.stats.inputTokens,20);assert.equal(step.stats.outputTokens,8);
  assert.deepEqual(task.actions,[]);assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
});

for(const [provider,failure] of [['ollama','length'],['llama','length'],['strata','length'],['ollama','empty'],['ollama','tool proposal'],['llama','parser error'],['ollama','token repeat'],['llama','token repeat'],['strata','token repeat']]){
  test(`${provider} deliberate Orchestrator finalizes an initial ${failure} with thinking off`,async t=>{
    let plannerAttempts=0;
    const f=await fixture({provider,respond:({body,length,finish,abort})=>{
      if(!isRole(body,'Orchestrator'))return finish('The role completed its fixture review.');
      plannerAttempts++;
      if(plannerAttempts===1){
        if(failure==='length')return length({content:'Abandoned deliberate draft.',thinking:'Private deliberate planner reasoning.',toolCalls:[plannerProposal]});
        if(failure==='empty')return finish('');
        if(failure==='parser error')return abort({content:'Abandoned deliberate draft.',thinking:'Private deliberate planner reasoning.',error:'tool-call parsing failed: XML syntax error in fixture draft'});
        if(failure==='token repeat')return abort({content:'Abandoned deliberate draft.',thinking:'Private deliberate planner reasoning.',toolCalls:[plannerProposal]});
        return finish('Abandoned deliberate draft.',[plannerProposal]);
      }
      return finish(FINAL_PLAN);
    }});t.after(f.cleanup);
    assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
    const task=await finishedTeam(f,await startPlanningTeam(f,{objective:COMPLEX_PLAN_OBJECTIVE,cloudMode:'auto',options:{num_ctx:8192}}));
    assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(plannerAttempts,2);assert.equal(f.calls.length,7);
    const [initial,retry]=f.calls.map(call=>call.body);assertPlannerRequest(initial,provider,'deliberate');assertPlannerRequest(retry,provider);
    const originalMessages=initial.messages.filter((message,index)=>index===0||message.role!=='system');
    assert.deepEqual(retry.messages.slice(0,originalMessages.length),originalMessages,'Finalization retains the complex objective and original role context.');
    assert.notDeepEqual(retry.messages,initial.messages);assert.equal(retry.model,initial.model);
    for(const discarded of ['Private deliberate planner reasoning.','Abandoned deliberate draft.','never-written.txt'])assert.ok(!JSON.stringify(retry.messages).includes(discarded));
    assert.ok(!retry.messages.some(message=>message.role==='tool'||message.tool_calls?.length),'Rejected drafts produce no tool replay or synthetic receipts.');
    const step=task.steps[0];assert.equal(step.output,FINAL_PLAN);assert.equal(step.status,'completed');
    assert.equal(step.planning.status,'completed');assert.equal(step.planning.attempts,2);assert.equal(step.planning.recovered,true);assertPlanningPolicy(step.planning,'deliberate');
    const aborted=['parser error','token repeat'].includes(failure);
    assert.equal(step.stats.inputTokens,aborted?20:40);assert.equal(step.stats.outputTokens,aborted?8:16);
    if(failure==='token repeat'){assert.equal(step.planning.issues[0].code,'MODEL_PLAN_REPETITION');assert.match(step.planning.issues[0].message,/token repeat limit reached/);}
    await assertPlanningCheckpoint(f,step.planning,COMPLEX_PLAN_OBJECTIVE);
    assert.ok(isRole(f.calls[2].body,'Researcher'));assert.ok(JSON.stringify(f.calls[2].body.messages).includes(FINAL_PLAN));
    assert.ok(!JSON.stringify(f.calls[2].body.messages).includes('Abandoned deliberate draft.'));
    assert.deepEqual(task.actions,[]);await assert.rejects(access(path.join(f.dir,'projects/planning-fixture/never-written.txt')),{code:'ENOENT'});
    assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

for(const [provider,failure] of [['ollama','length'],['llama','length'],['strata','length'],['ollama','token repeat']]){
  test(`${provider} deliberate Orchestrator stops after concise finalization returns ${failure}`,async t=>{
    const f=await fixture({provider,respond:({index,length,abort})=>{
      const partial={content:`Incomplete deliberate draft ${index}.`,thinking:`Private reasoning ${index}.`,toolCalls:[plannerProposal]};
      return index===2&&failure==='token repeat'?abort(partial):length(partial);
    }});t.after(f.cleanup);
    assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
    const task=await finishedTeam(f,await startPlanningTeam(f,{objective:COMPLEX_PLAN_OBJECTIVE,cloudMode:'auto',options:{num_ctx:8192}}));
    assert.equal(task.status,'failed',JSON.stringify(task.events));assert.equal(task.errorCode,'MODEL_PLAN_INCOMPLETE');assert.equal(f.calls.length,2);
    assertPlannerRequest(f.calls[0].body,provider,'deliberate');assertPlannerRequest(f.calls[1].body,provider);
    assert.ok(f.calls.every(call=>isRole(call.body,'Orchestrator')));
    const step=task.steps[0];assert.equal(step.status,'failed');assert.equal(step.planning.status,'failed');assert.equal(step.planning.attempts,2);assert.equal(step.planning.recovered,false);assertPlanningPolicy(step.planning,'deliberate');
    assert.equal(step.stats.inputTokens,failure==='token repeat'?20:40);assert.equal(step.stats.outputTokens,failure==='token repeat'?8:16);await assertPlanningCheckpoint(f,step.planning,COMPLEX_PLAN_OBJECTIVE);
    if(failure==='token repeat'){assert.deepEqual(step.planning.issues.map(issue=>issue.code),['MODEL_OUTPUT_LIMIT','MODEL_PLAN_REPETITION']);assert.match(task.error,/token repeat limit reached/);}
    assert.match(step.partialOutput,/Incomplete deliberate draft 2\./);assert.match(step.partialThinking,/Private reasoning 2\./);
    assert.ok(task.steps.slice(1).every(item=>!item.startedAt&&item.status!=='completed'),'An incomplete deliberate plan cannot start later roles.');
    assert.ok(!f.calls[1].body.messages.some(message=>message.role==='tool'||message.tool_calls?.length));
    assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('Incomplete deliberate draft 1.'));
    assert.deepEqual(task.actions,[]);assert.match(task.result,/failed|incomplete/i);
    await assert.rejects(access(path.join(f.dir,'projects/planning-fixture/never-written.txt')),{code:'ENOENT'});
    assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

for(const [provider,failure] of [['ollama','length'],['llama','length'],['strata','length'],['ollama','empty'],['ollama','tool proposal']]){
  test(`${provider} Orchestrator replaces an initial ${failure} with one fresh finalized plan`,async t=>{
    let plannerAttempts=0;
    const f=await fixture({provider,respond:({body,length,finish})=>{
      if(!isRole(body,'Orchestrator'))return finish('The role completed its fixture review.');
      plannerAttempts++;
      if(plannerAttempts===1){
        if(failure==='length')return length({content:'Abandoned provisional plan.',thinking:'Private initial planner reasoning.',toolCalls:[plannerProposal]});
        if(failure==='empty')return finish('');
        return finish('Abandoned provisional plan.',[plannerProposal]);
      }
      return finish(FINAL_PLAN);
    }});t.after(f.cleanup);
    const task=await finishedTeam(f,await startPlanningTeam(f));
    assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(plannerAttempts,2);assert.equal(f.calls.length,7);
    const [initial,retry]=f.calls.map(call=>call.body);assertPlannerRequest(initial,provider);assertPlannerRequest(retry,provider);
    const originalMessages=initial.messages.filter((message,index)=>index===0||message.role!=='system');
    assert.deepEqual(retry.messages.slice(0,originalMessages.length),originalMessages,'Recovery preserves the original role context and user objective.');
    assert.notDeepEqual(retry.messages,initial.messages,'The fresh request supplies explicit finalization instructions.');
    assert.ok(!JSON.stringify(retry.messages).includes('Private initial planner reasoning.'));
    assert.ok(!JSON.stringify(retry.messages).includes('Abandoned provisional plan.'));
    assert.ok(!JSON.stringify(retry.messages).includes('never-written.txt'));
    assert.ok(!retry.messages.some(message=>message.role==='tool'||message.tool_calls?.length),'Uncommitted planner calls are never replayed or assigned receipts.');
    const step=task.steps.find(item=>item.id==='orchestrator');
    assert.equal(step.output,FINAL_PLAN,'Only the complete recovery output becomes the plan.');assert.equal(step.status,'completed');
    assert.equal(step.planning.status,'completed');assert.equal(step.planning.attempts,2);assert.equal(step.planning.recovered,true);
    assert.equal(step.stats.inputTokens,40);assert.equal(step.stats.outputTokens,16);await assertPlanningCheckpoint(f,step.planning);
    assert.ok(isRole(f.calls[2].body,'Researcher'));assert.ok(JSON.stringify(f.calls[2].body.messages).includes(FINAL_PLAN));
    assert.ok(!JSON.stringify(f.calls[2].body.messages).includes('Abandoned provisional plan.'));
    assert.deepEqual(task.actions,[]);await assert.rejects(access(path.join(f.dir,'projects/planning-fixture/never-written.txt')),{code:'ENOENT'});
    assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

for(const failure of ['length','empty','tool proposal']){
  test(`Orchestrator stops honestly when its finalization also returns ${failure}`,async t=>{
    const f=await fixture({respond:({index,length,finish})=>{
      if(index===1)return length({content:'First incomplete planning draft.',thinking:'First private planning reasoning.'});
      if(failure==='length')return length({content:'Second incomplete planning draft.',thinking:'Second private planning reasoning.',toolCalls:[plannerProposal]});
      if(failure==='empty')return finish('');
      return finish('Second incomplete planning draft.',[plannerProposal]);
    }});t.after(f.cleanup);
    const task=await finishedTeam(f,await startPlanningTeam(f));
    assert.equal(task.status,'failed',JSON.stringify(task.events));assert.equal(task.errorCode,'MODEL_PLAN_INCOMPLETE');assert.equal(f.calls.length,2);
    const step=task.steps.find(item=>item.id==='orchestrator');assert.equal(step.status,'failed');assert.equal(step.planning.status,'failed');assert.equal(step.planning.attempts,2);assert.equal(step.planning.recovered,false);
    assert.equal(step.stats.inputTokens,40);assert.equal(step.stats.outputTokens,16);await assertPlanningCheckpoint(f,step.planning);
    if(failure!=='empty')assert.match(step.partialOutput,/Second incomplete planning draft\./,'The unfinished text remains an explicitly partial diagnostic.');
    if(failure==='length'){assert.match(step.partialThinking,/Second private planning reasoning\./);assert.ok(!step.partialOutput.includes('Second private planning reasoning.'));}
    assert.ok(task.steps.filter(item=>item.id!=='orchestrator').every(item=>!item.startedAt&&item.status!=='completed'),'No later role may run after an incomplete plan.');
    assert.deepEqual(task.actions,[]);assert.match(task.result,/failed|incomplete/i);
    for(const {body} of f.calls){assert.ok(isRole(body,'Orchestrator'));assertPlannerRequest(body,'ollama');}
    await assert.rejects(access(path.join(f.dir,'projects/planning-fixture/never-written.txt')),{code:'ENOENT'});assert.equal(f.cloudCalls.length,0);
  });
}

test('user cancellation stops in-flight Orchestrator finalization without another inference',async t=>{
  const f=await fixture({respond:async({index,length,part,res,finish})=>{
    if(index===1)return length({thinking:'The initial planner did not finish.'});
    part({thinking:'The planner recovery is active.'});await wait(600);if(!res.destroyed)finish(FINAL_PLAN);
  }});t.after(f.cleanup);
  const id=await startPlanningTeam(f);await until(()=>f.calls.length===2,'Planner finalization never started.');
  assert.equal((await f.api(`/api/teams/${id}/cancel`,'POST',{})).status,200);
  const task=await finishedTeam(f,id);assert.equal(task.status,'cancelled');assert.equal(task.steps[0].status,'cancelled');assert.deepEqual(task.actions,[]);
  assert.ok(task.steps.slice(1).every(step=>!step.startedAt));await wait(650);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);
});

for(const [name,partial] of [['no partial output',{}],['partial answer',{content:'Abandoned repeat repeat repeat.'}],['partial thinking',{thinking:'Abandoned thinking repeat repeat repeat.'}],['HTTP abort before streaming',{httpError:true}]]){
  test(`an Ollama token-repeat abort recovers once with ${name}`,async t=>{
    const f=await fixture({respond:({index,abort,finish})=>index===1?abort(partial):finish()});t.after(f.cleanup);
    const result=await f.chat();assertRecovered(result);assert.equal(f.calls.length,2);
    assert.equal(f.calls[1].body.model,f.calls[0].body.model,'Recovery keeps the selected model.');
    assert.notDeepEqual(f.calls[1].body,f.calls[0].body,'Recovery must change the failed request instead of blindly replaying it.');
    assert.equal(f.calls[1].body.think,false,'Recovery exits deep-thinking mode for a fresh answer.');
    assert.equal(f.calls[1].body.options.num_predict,-1,'Local repetition recovery retains unlimited output generation.');
    assert.ok(!result.saved.content.includes('Abandoned'));assert.ok(!result.saved.thinking.includes('Abandoned'));
    assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('Abandoned'),'The failed repetitive output must not be injected back into the retry.');
    const retryEvent=result.events.find(event=>event.type==='recovery');assert.equal(retryEvent.content,'');assert.equal(retryEvent.thinking,'');
    assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

test('repetition recovery retains completed mutation evidence and never reruns its tool',async t=>{
  const f=await fixture({respond:({index,body,abort,finish})=>{
    if(index===1)return finish('',[{function:{name:'site_create',arguments:{project:'repeat-completed',title:'A completed mutation',projectType:'website'}}}]);
    if(index===2)return abort({content:'Failed report repeats repeats.'});
    assert.ok(body.messages.some(message=>message.role==='tool'&&message.tool_name==='site_create'),'The successful tool result must survive into recovery context.');
    return finish();
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true,content:'Demonstrate the local project tool, then describe its result.'});assertRecovered(result);
  assert.equal(f.calls.length,3);assert.equal(result.saved.actions.filter(action=>action.tool==='site_create'&&action.success).length,1);
  assert.match(await readFile(path.join(f.dir,'projects','repeat-completed','index.html'),'utf8'),/A completed mutation/);
});

for(const provider of ['ollama','strata']){
  test(`${provider} discards provisional tool calls from an aborted turn`,async t=>{
    const f=await fixture({provider,respond:({index,abort,finish})=>index===1?abort({toolCalls:[{function:{name:'site_create',arguments:provider==='strata'?'{' : {project:'must-not-exist',title:'Unfinished mutation'}}}]}):finish()});t.after(f.cleanup);
    const result=await f.chat({agent:true});assertRecovered(result);assert.equal(f.calls.length,2);
    assert.deepEqual(result.saved.actions,[]);await assert.rejects(access(path.join(f.dir,'projects','must-not-exist')),{code:'ENOENT'});
    assert.ok(!f.calls[1].body.messages.some(message=>message.role==='tool'),'An unfinished tool turn produces no synthetic tool result.');
  });
}

test('a second token-repeat abort stops with an honest saved error instead of retrying indefinitely',async t=>{
  const f=await fixture({respond:({abort})=>abort({content:'This attempt also repeated.'})});t.after(f.cleanup);
  const result=await f.chat();assert.equal(f.calls.length,2);assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');
  assert.match(result.saved.error,/repeat/i);assert.ok(result.events.some(event=>event.type==='error'));assert.equal(result.saved.errorCode,'MODEL_REPETITION_LIMIT');assert.equal(result.saved.recovery?.status,'exhausted');
  assert.deepEqual(result.events.filter(event=>event.type==='recovery').map(event=>event.recovery.status),['retrying','exhausted']);
});

test('the one-retry budget spans completed tool rounds in the same response',async t=>{
  const f=await fixture({respond:({index,abort,finish})=>{
    if(index===2)return finish('',[{function:{name:'site_create',arguments:{project:'budget-completed',title:'Retained after recovery',projectType:'website'}}}]);
    return abort({thinking:'A repeated model loop.'});
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true,content:'Demonstrate the project tool and describe its result.'});
  assert.equal(f.calls.length,3,'A later tool round must not reset the response recovery budget.');assert.equal(result.done.complete,false);assert.equal(result.saved.recovery?.status,'exhausted');
  assert.equal(result.saved.actions.filter(action=>action.tool==='site_create'&&action.success).length,1);assert.match(await readFile(path.join(f.dir,'projects','budget-completed','index.html'),'utf8'),/Retained after recovery/);
});

for(const provider of ['ollama','strata']){
  test(`${provider} retains recovery settings across later tool rounds and resets them for the next response`,async t=>{
    const f=await fixture({provider,respond:({index,abort,finish})=>{
      if(index===1)return abort({thinking:'A repetitive first attempt.'});
      if(index===2)return finish('',[{function:{name:'site_create',arguments:{project:'settings-completed',title:'Recovery profile fixture'}}}]);
      return finish();
    }});t.after(f.cleanup);
    const result=await f.chat({agent:true,content:'Demonstrate the local project tool and describe its result.'});assertRecovered(result);assert.equal(f.calls.length,3);
    const [initial,retry,later]=f.calls.map(call=>call.body);
    if(provider==='ollama'){
      assert.equal(initial.think,true);assert.equal(retry.think,false);assert.equal(later.think,false);
      for(const key of ['temperature','repeat_penalty','repeat_last_n','num_predict'])assert.equal(later.options[key],retry.options[key],`${key} must survive the successful tool round.`);
    }else{
      assert.equal(initial.reasoning_effort,'high');assert.equal(retry.reasoning_effort,'none');assert.equal(later.reasoning_effort,'none');assert.equal(later.chat_template_kwargs.enable_thinking,false);
    }
    assert.ok(later.messages.some(message=>message.role==='tool'),'The retained recovery profile must also retain the completed tool result.');
    const next=await f.message(result.id);assert.equal(next.done.complete,true);assert.ok(!next.saved.recovery,'A new response starts with a fresh recovery budget.');assert.equal(f.calls.length,4);
    if(provider==='ollama'){assert.equal(f.calls[3].body.think,true);assert.equal(f.calls[3].body.options.num_predict,-1);}
    else assert.equal(f.calls[3].body.reasoning_effort,'high');
  });
}

test('an Ollama output limit never marks provisional tool calls as complete',async t=>{
  const f=await fixture({respond:({part,res})=>{
    part({toolCalls:[{function:{name:'site_create',arguments:{project:'length-must-not-exist',title:'Truncated call'}}}]});
    res.end(JSON.stringify({done:true,done_reason:'length'})+'\n');
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true});assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');assert.equal(result.saved.errorCode,'MODEL_CONTINUATION_STALLED');assert.equal(f.calls.length,1);
  assert.deepEqual(result.saved.actions,[]);await assert.rejects(access(path.join(f.dir,'projects','length-must-not-exist')),{code:'ENOENT'});
});

test('a speculative llama output limit discards provisional calls even when the stream sends DONE',async t=>{
  const f=await fixture({provider:'llama',respond:({part,res})=>{
    part({toolCalls:[{function:{name:'site_create',arguments:{project:'llama-length-must-not-exist',title:'Truncated SSE call'}}}]});
    res.end('data: '+JSON.stringify({choices:[{delta:{},finish_reason:'length'}]})+'\n\ndata: [DONE]\n\n');
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true});assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');assert.equal(result.saved.errorCode,'MODEL_CONTINUATION_STALLED');assert.equal(f.calls.length,1);
  assert.deepEqual(result.saved.actions,[]);await assert.rejects(access(path.join(f.dir,'projects','llama-length-must-not-exist')),{code:'ENOENT'});assert.equal(f.cloudCalls.length,0);
});

for(const provider of ['ollama','llama','strata']){
  test(`${provider} continues a length stop locally with cumulative answer and usage instead of an app output cap`,async t=>{
    const f=await fixture({provider,respond:({index,length,finish})=>index===1?length({content:'The first portion. '}):finish('The final portion.')});t.after(f.cleanup);
    assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
    const result=await f.chat({cloudMode:'auto',content:'Please summarize this short sentence.'});
    assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.responseState,'completed');
    assert.equal(result.saved.content,'The first portion. The final portion.');assert.ok(!result.saved.error,result.saved.error);
    assert.equal(result.saved.stats.outputTokens,16,'Tokens consumed before a length stop remain in usage totals.');
    assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
    assert.ok(result.saved.continuation,'Automatic length continuation is persisted separately from repetition recovery.');
    assert.equal(result.saved.recovery,undefined);
    assert.ok(f.calls[1].body.messages.some(message=>message.role==='assistant'&&message.content==='The first portion. '),'Continuation receives the actual committed text prefix.');
    for(const {body} of f.calls){
      if(provider==='ollama')assert.equal(body.options.num_predict,-1);
      else if(provider==='llama')assert.equal(body.max_tokens,-1);
      else assert.equal(Object.hasOwn(body,'max_tokens'),false,'Strata receives no Vanta-imposed output cap, even when legacy config has maxTokens.');
    }
  });
}

test('adaptive generation grows its window and retains the full answer across a length boundary',async t=>{
  const prefix='BEGIN_COMPLETE_CODE\n'+'print("fixture")\n'.repeat(1000)+'END_COMPLETE_CODE\n';
  const f=await fixture({respond:({index,length,finish})=>index===1?length({content:prefix}):finish('Final lines.')});t.after(f.cleanup);
  const result=await f.chat({options:{num_ctx:'adaptive',think:false}});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.content,prefix+'Final lines.');assert.equal(f.calls.length,2);
  assert.ok(f.calls[1].body.options.num_ctx>f.calls[0].body.options.num_ctx);
  assert.ok(f.calls[1].body.messages.some(message=>message.role==='assistant'&&message.content===prefix));
  assert.ok(f.calls.every(call=>call.body.options.num_predict>0));assert.equal(f.cloudCalls.length,0);
});

test('a reasoning-only length stop continues to a completed answer and retains reasoning usage',async t=>{
  const f=await fixture({respond:({index,length,finish})=>index===1?length({thinking:'A distinct initial reasoning segment.'}):finish('The completed answer.')});t.after(f.cleanup);
  const result=await f.chat();assert.equal(result.done.complete,true,result.response.text);assert.equal(f.calls.length,2);
  assert.equal(result.saved.content,'The completed answer.');assert.match(result.saved.thinking,/distinct initial reasoning segment/);
  assert.equal(result.saved.stats.outputTokens,16);assert.ok(result.saved.continuation);assert.equal(f.cloudCalls.length,0);
  assert.equal(f.calls[1].body.think,false,'A reasoning-only boundary must switch to a final answer attempt.');
  assert.equal(f.calls[1].body.options.num_predict,-1);
  assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('A distinct initial reasoning segment.'),'Private reasoning must not be replayed as assistant content.');
});

for(const provider of ['ollama','llama','strata']){
  test(`${provider} stops after a second distinct reasoning-only length segment without executing tools`,async t=>{
    const f=await fixture({provider,respond:({index,length,finish})=>index<=3?length({thinking:`Private unfinished reasoning segment ${index}.`,toolCalls:[{function:{name:'site_create',arguments:{project:'thought-only-must-not-exist',title:'Uncommitted reasoning proposal'}}}]}):finish('A third continuation must never run.')});t.after(f.cleanup);
    const result=await f.chat({agent:true});
    assert.equal(result.done.complete,false,result.response.text);assert.equal(result.saved.responseState,'interrupted');
    assert.equal(result.saved.errorCode,'MODEL_CONTINUATION_STALLED');assert.equal(f.calls.length,2);
    assert.ok(!result.saved.content.includes('Private unfinished reasoning'));assert.ok(!result.saved.content.includes('A third continuation'));assert.deepEqual(result.saved.actions,[]);assert.equal(result.saved.stats.outputTokens,16);
    assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('Private unfinished reasoning'),'Distinct private thoughts are not public progress and must not be replayed.');
    assert.ok(!JSON.stringify(f.calls[1].body.messages).includes('thought-only-must-not-exist'),'A provisional call must not enter the next request.');
    if(provider==='ollama'){assert.equal(f.calls[1].body.think,false);assert.equal(f.calls[1].body.options.num_predict,-1);}
    else{assert.equal(f.calls[1].body.chat_template_kwargs.enable_thinking,false);if(provider==='llama')assert.equal(f.calls[1].body.max_tokens,-1);else assert.equal(Object.hasOwn(f.calls[1].body,'max_tokens'),false);}
    await assert.rejects(access(path.join(f.dir,'projects/thought-only-must-not-exist')),{code:'ENOENT'});
    assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

test('continuation retains a previously completed file mutation without replaying its tool',async t=>{
  const f=await fixture({respond:({index,body,length,finish})=>{
    if(index===1)return finish('',[{function:{name:'site_create',arguments:{project:'length-completed',title:'Mutation before continuation',projectType:'website'}}}]);
    if(index===2)return length({content:'The file was created. '});
    assert.equal(body.messages.filter(message=>message.role==='tool'&&message.tool_name==='site_create').length,1);
    return finish('The report is finished.');
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true,content:'Demonstrate the local project tool, then describe its result.'});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(f.calls.length,3);
  assert.equal(result.saved.actions.filter(action=>action.tool==='site_create'&&action.success).length,1);
  assert.match(await readFile(path.join(f.dir,'projects/length-completed/index.html'),'utf8'),/Mutation before continuation/);
  assert.equal(result.saved.stats.outputTokens,24);assert.equal(f.cloudCalls.length,0);
});

test('a duplicate completed mutation proposed after length continuation is not executed again',async t=>{
  const completedCall={function:{name:'site_create',arguments:{project:'continuation-no-replay',title:'Original completed project',projectType:'website'}}};
  const f=await fixture({respond:({index,body,length,finish})=>{
    if(index===1)return finish('',[completedCall]);
    if(index===2)return length({content:'The project is created. '});
    if(index===3)return finish('',[completedCall]);
    const priorCalls=body.messages.filter(message=>message.role==='assistant').flatMap(message=>message.tool_calls||[]);
    assert.equal(priorCalls.filter(call=>call.function?.name==='site_create').length,1,'The rejected duplicate proposal must not become a second committed tool request.');
    assert.equal(body.messages.filter(message=>message.role==='tool'&&message.tool_name==='site_create').length,1);
    return finish('The continuation finished.');
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true,content:'Demonstrate the local project tool, then describe its result.'});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.responseState,'completed');
  assert.equal(f.calls.length,4);assert.equal(result.saved.actions.length,1);
  assert.equal(result.saved.actions[0].tool,'site_create');assert.equal(result.saved.actions[0].success,true);
  assert.equal(result.saved.content,'The project is created. The continuation finished.');
  assert.match(await readFile(path.join(f.dir,'projects/continuation-no-replay/index.html'),'utf8'),/Original completed project/);
  assert.equal(f.cloudCalls.length,0);
});

test('a tools-only stalled local continuation cannot delegate to enabled OpenAI in Auto mode',async t=>{
  const f=await fixture({respond:({length})=>length({toolCalls:[{function:{name:'site_create',arguments:{project:'stalled-local-only',title:'Never executed'}}}]})});t.after(f.cleanup);
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({agent:true,cloudMode:'auto',content:'Please inspect this supplied fixture using the local tools.'});
  assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');
  assert.equal(result.saved.errorCode,'MODEL_CONTINUATION_STALLED');assert.equal(f.calls.length,1);
  assert.deepEqual(result.saved.actions,[]);assert.equal(f.cloudCalls.length,0);
  await assert.rejects(access(path.join(f.dir,'projects/stalled-local-only')),{code:'ENOENT'});
});

test('a truncated tool segment is discarded before continuation executes a fresh complete tool call',async t=>{
  const provisional={function:{name:'site_create',arguments:{project:'provisional-must-not-exist',title:'Uncommitted truncated call'}}};
  const f=await fixture({respond:({index,body,length,finish})=>{
    if(index===1)return length({content:'I will create the requested fixture. ',toolCalls:[provisional]});
    assert.ok(!JSON.stringify(body.messages).includes('provisional-must-not-exist'),'An unfinished tool request must not enter continuation history.');
    if(index===2)return finish('',[{function:{name:'site_create',arguments:{project:'fresh-continuation-call',title:'Fresh verified call',projectType:'website'}}}]);
    return finish('The new tool completed.');
  }});t.after(f.cleanup);
  const result=await f.chat({agent:true});assert.equal(result.done.complete,true,result.response.text);assert.equal(f.calls.length,3);
  assert.equal(result.saved.actions.length,1);assert.equal(result.saved.actions[0].project,'fresh-continuation-call');
  assert.equal(result.saved.actions[0].success,true);
  await assert.rejects(access(path.join(f.dir,'projects/provisional-must-not-exist')),{code:'ENOENT'});
  assert.match(await readFile(path.join(f.dir,'projects/fresh-continuation-call/index.html'),'utf8'),/Fresh verified call/);
});

test('several distinct length segments continue without an arbitrary one-retry output budget',async t=>{
  const f=await fixture({respond:({index,length,finish})=>index<=3?length({content:`Segment ${index}. `}):finish('Finished.')});t.after(f.cleanup);
  const result=await f.chat();assert.equal(result.done.complete,true,result.response.text);assert.equal(f.calls.length,4);
  assert.equal(result.saved.content,'Segment 1. Segment 2. Segment 3. Finished.');assert.equal(result.saved.stats.outputTokens,32);
});

test('an intervening edit permits restoring an earlier file version after a length boundary',async t=>{
  const write=content=>[{function:{name:'site_write',arguments:{project:'revision-fixture',file:'README.md',content}}}];
  const f=await fixture({respond:({index,length,finish})=>{
    if(index===1||index===4)return finish('',write('First version.'));
    if(index===2)return finish('',write('Second version.'));
    if(index===3)return length({content:'Restoring the requested earlier version. '});
    return finish('Restored and finished.');
  }});t.after(f.cleanup);
  await mkdir(path.join(f.dir,'projects/revision-fixture'),{recursive:true});
  const result=await f.chat({agent:true});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(f.calls.length,5);
  assert.equal(result.saved.actions.filter(action=>action.tool==='site_write'&&action.success).length,3);
  assert.equal(await readFile(path.join(f.dir,'projects/revision-fixture/README.md'),'utf8'),'First version.');
});

test('repeated identical truncated output stops honestly instead of looping forever or marking complete',async t=>{
  const f=await fixture({respond:({length})=>length({content:'The same truncated segment.'})});t.after(f.cleanup);
  const result=await f.chat();assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');
  assert.equal(result.saved.errorCode,'MODEL_CONTINUATION_STALLED');assert.equal(f.calls.length,2);
  assert.ok(result.saved.continuation);assert.equal(f.cloudCalls.length,0);
});

test('user Stop cancels an active output continuation and prevents another inference',async t=>{
  const f=await fixture({respond:async({index,length,part,finish,res})=>{
    if(index===1)return length({content:'A completed first segment. '});
    part({thinking:'The continuation is now active.'});await wait(600);if(!res.destroyed)finish('Must not complete after Stop.');
  }});t.after(f.cleanup);
  const id=await f.create(),pending=f.message(id);await until(()=>f.calls.length===2,'The output continuation never started.');
  assert.equal((await f.api(`/api/sessions/${id}/stop`,'POST',{})).data.stopped,true);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');assert.equal(result.done.complete,false);
  assert.match(result.saved.content,/A completed first segment\./,'Stop retains output from segments completed before the active continuation.');
  await wait(650);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);
});

test('direct local tools continue beyond 24 rounds and 120 calls until the model finishes',async t=>{
  const f=await fixture({respond:({index,finish})=>{
    if(index<=31)return finish('',Array.from({length:4},(_,offset)=>({function:{name:'site_read',arguments:{project:'long-direct-fixture',file:evidenceFile((index-1)*4+offset+1)}}})));
    return finish('The extended inspection finished.');
  }});t.after(f.cleanup);
  // Each call obtains new evidence; unchanged inspection loops have separate stop/replan coverage.
  await createInspectionEvidence(f.dir,'long-direct-fixture',124);
  await writeFile(path.join(f.dir,'projects/long-direct-fixture/README.md'),'Read-only extended inspection fixture.\n');
  // This tests sustained execution, not automatic context sizing. Give the
  // 124 distinct receipts an explicit context large enough to retain them all.
  const result=await f.chat({agent:true,performance_mode:'manual',options:{num_ctx:65536,think:true},content:'Please inspect the supplied fixture using the tools and describe the result.'});
  assert.equal(result.done.complete,true,result.response.text);assert.equal(result.saved.responseState,'completed');
  assert.equal(f.calls.length,32);assert.equal(result.saved.actions.length,124);
  assert.ok(result.saved.actions.every(action=>action.tool==='site_read'&&action.success===true));
  assertInspectionEvidence(f.calls,'long-direct-fixture',124);
  assert.equal(result.saved.content,'The extended inspection finished.');assert.equal(f.cloudCalls.length,0);
  assert.equal(await readFile(path.join(f.dir,'projects/long-direct-fixture/README.md'),'utf8'),'Read-only extended inspection fixture.\n');
});

test('a local team role continues beyond 18 rounds and 28 calls before its real final edit',async t=>{
  let codingAttempts=0;
  const f=await fixture({respond:({body,finish})=>{
    const system=body.messages.find(message=>message.role==='system')?.content||'';
    if(system.includes('Your role is Coding agent.')){
      codingAttempts++;
      if(codingAttempts<=30)return finish('',[{function:{name:'site_read',arguments:{project:'long-team-fixture',file:evidenceFile(codingAttempts)}}}]);
      if(codingAttempts===31)return finish('',[{function:{name:'site_write',arguments:{project:'long-team-fixture',file:'README.md',content:'The extended coding role completed its actual edit.\n'}}}]);
    }
    return finish('The role completed its focused inspection.');
  }});t.after(f.cleanup);
  await createInspectionEvidence(f.dir,'long-team-fixture',30);
  await writeFile(path.join(f.dir,'projects/long-team-fixture/README.md'),'Existing project evidence awaits the actual final edit.\n');
  const created=await f.api('/api/teams','POST',{type:'project',project:'long-team-fixture',objective:'Inspect the starter project and report its contents.',model:f.model,web:false,run:false,vision:false,cloudMode:'local',options:{think:true}});
  assert.equal(created.status,201,created.text);
  let task;await until(async()=>{task=(await f.api(`/api/teams/${created.data.task.id}`)).data.task;return !['queued','running'].includes(task.status);},'The extended local team did not finish.');
  assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(codingAttempts,32);
  assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));
  const codingActions=task.actions.filter(action=>action.agentRole==='coder');
  assert.equal(codingActions.length,31);assert.ok(codingActions.every(action=>action.success));
  assert.equal(codingActions.filter(action=>action.tool==='site_read').length,30);
  assert.equal(codingActions.filter(action=>action.tool==='site_write').length,1);
  assertInspectionEvidence(f.calls,'long-team-fixture',30);
  assert.equal(await readFile(path.join(f.dir,'projects/long-team-fixture/README.md'),'utf8'),'The extended coding role completed its actual edit.\n');
  assert.equal(f.cloudCalls.length,0);
});

test('an unrelated error during recovery remains a failure without cloud fallback or further retries',async t=>{
  const f=await fixture({respond:({index,abort})=>index===1?abort():abort({httpError:true,error:'Fixture runner failed during recovery.'})});t.after(f.cleanup);
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({cloudMode:'auto'});assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');assert.equal(result.saved.recovery?.status,'failed');assert.match(result.saved.error,/Fixture runner failed during recovery/);
  assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);
});

for(const [name,respond,errorPattern] of [
  ['unrelated runner failure',({abort})=>abort({httpError:true,error:'Fixture model runner ran out of memory.'}),/ran out of memory/],
  ['truncated stream',({part,res})=>{part({content:'Original partial text.'});res.end();},/ended early|premature|before completion/i]
]){
  test(`${name} remains interrupted and is not mistaken for a repetition abort`,async t=>{
    const f=await fixture({respond});t.after(f.cleanup);const result=await f.chat();
    assert.equal(f.calls.length,1);assert.equal(result.done.complete,false);assert.equal(result.saved.responseState,'interrupted');assert.match(result.saved.error,errorPattern);
    assert.ok(!result.events.some(event=>event.type==='recovery'),'Only repeat-limit errors enter automatic repetition recovery.');
    if(name==='truncated stream')assert.match(result.saved.content,/Original partial text/);
  });
}

test('user Stop during the first attempt prevents repetition retries',async t=>{
  const f=await fixture({respond:async({part,abort,res})=>{part({thinking:'Waiting for a stop.'});await wait(600);if(!res.destroyed)abort();}});t.after(f.cleanup);
  const id=await f.create(),pending=f.message(id);await until(()=>f.calls.length===1,'The model never started.');
  assert.equal((await f.api(`/api/sessions/${id}/stop`,'POST',{})).data.stopped,true);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');assert.equal(result.done.complete,false);await wait(650);assert.equal(f.calls.length,1);
});

test('user Stop also cancels an in-flight recovery without starting another attempt',async t=>{
  const f=await fixture({respond:async({index,abort,part,finish,res})=>{if(index===1)return abort();part({thinking:'Recovery is active.'});await wait(600);if(!res.destroyed)finish();}});t.after(f.cleanup);
  const id=await f.create(),pending=f.message(id);await until(()=>f.calls.length===2,'The recovery never started.');
  assert.equal((await f.api(`/api/sessions/${id}/stop`,'POST',{})).data.stopped,true);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');assert.equal(result.done.complete,false);await wait(650);assert.equal(f.calls.length,2);
});

for(const provider of ['strata','llama']){
  test(`${provider} SSE repetition recovery stays on the selected local runtime with cloud enabled`,async t=>{
    const f=await fixture({provider,respond:({index,abort,finish})=>index===1?abort({thinking:'Interrupted local reasoning.'}):finish()});t.after(f.cleanup);
    assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
    const result=await f.chat({content:'Keep this request offline and local only.',cloudMode:'auto'});assertRecovered(result);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);assert.equal(f.unexpectedLocal.length,0);
  });
}

test('Ollama Cloud repetition recovery preserves the explicitly selected provider',async t=>{
  const f=await fixture({model:CLOUD_MODEL,respond:({index,abort,finish})=>index===1?abort():finish()});t.after(f.cleanup);
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({cloudMode:'auto'});assertRecovered(result);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);assert.ok(f.calls.every(call=>call.body.model===CLOUD_MODEL));
  assert.ok(result.events.filter(event=>event.type==='recovery').every(event=>!(/thinking.{0,20}(?:off|disabled)/i.test(event.recovery.message))),'Recovery status must not claim the cloud provider disabled thinking.');
});

test('local-only routing prevents a repeat abort from delegating to OpenAI even before partial output',async t=>{
  const f=await fixture({respond:({index,abort,finish})=>index===1?abort({httpError:true}):finish()});t.after(f.cleanup);
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({content:'Keep this request offline and local only.',cloudMode:'auto'});assertRecovered(result);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0);
});

test('automatic routing handles an empty repetition abort on the original provider before general cloud fallback',async t=>{
  const f=await fixture({respond:({index,abort,finish})=>index===1?abort({httpError:true}):finish()});t.after(f.cleanup);
  assert.equal((await f.api('/api/cloud','POST',{enabled:true})).status,200);
  const result=await f.chat({content:'Please summarize this short sentence.',cloudMode:'auto'});assertRecovered(result);assert.equal(f.calls.length,2);assert.equal(f.cloudCalls.length,0,'A recoverable repetition abort must not be misclassified as a cloud-delegation trigger.');
});

test('Agent Teams recover a repetition abort within the current role',async t=>{
  let codingAttempts=0;
  const f=await fixture({respond:({body,abort,finish})=>{
    const system=body.messages.find(message=>message.role==='system')?.content||'';
    if(system.includes('Your role is Coding agent.')){
      codingAttempts++;
      if(codingAttempts===1)return abort({thinking:'The coding role got stuck.'});
      if(codingAttempts===2)return finish('',[{function:{name:'site_write',arguments:{project:'repeat-team',file:'README.md',content:'A completed team mutation.\n'}}}]);
    }
    return finish('Recovered final answer. The role completed its focused review.');
  }});t.after(f.cleanup);
  const created=await f.api('/api/teams','POST',{type:'project',project:'repeat-team',objective:'Inspect the starter project and report its contents.',model:f.model,web:false,run:false,vision:false,cloudMode:'local',options:{think:true}});
  assert.equal(created.status,201,created.text);
  let task;await until(async()=>{task=(await f.api(`/api/teams/${created.data.task.id}`)).data.task;return !['queued','running'].includes(task.status);},'The agent team did not finish.');
  assert.equal(task.status,'completed',JSON.stringify(task.events));assert.equal(codingAttempts,3);assert.equal(task.steps.length,6);assert.ok(task.steps.every(step=>step.status==='completed'));assert.equal(f.cloudCalls.length,0);
  const codingCalls=f.calls.filter(call=>call.body.messages.some(message=>message.role==='system'&&message.content.includes('Your role is Coding agent.'))).map(call=>call.body);
  assert.equal(codingCalls[0].think,true);assert.ok(codingCalls.slice(1).every(body=>body.think===false&&body.options.num_predict===-1),'A team role keeps unlimited-output recovery settings when its loop creates a new request after tools.');
  assert.match(await readFile(path.join(f.dir,'projects','repeat-team','README.md'),'utf8'),/A completed team mutation/);
});
