import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createPreferenceSchemaStore} from '../tools/preference-tool-schemas.mjs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {compactLocalWorkMessages} from '../tools/local-work-progress.mjs';
import {runCheckpoint,runPausableModel} from '../tools/run-control.mjs';
import {createGenerationProgress} from '../tools/generation-progress.mjs';

const source=(await readFile(new URL('../server.mjs',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
function section(start,end){
  const from=source.indexOf(start),to=source.indexOf(end,from);
  assert.ok(from>=0&&to>from,`Missing section ${start} .. ${end}`);
  return source.slice(from,to);
}

const sandbox={
  Buffer,
  createHash,
  isOllamaCloudModel:model=>String(model||'').includes(':cloud')||String(model||'').includes('-cloud')
};
vm.createContext(sandbox);
vm.runInContext(
  section('function preferenceImageReferences(','function captureCloudPreferenceContext(')+
  section('function markOllamaToolParseError(','async function recoverToolCallTurn('),
  sandbox
);

test('markLocalContextOverflowError classifies Ollama HTTP 400 context overflow with exact token counts',()=>{
  const request={
    model:'huihui_ai/qwen3.5-abliterated:9b',
    options:{num_ctx:131072},
    tools:[{type:'function',function:{name:'site_read'}}],
    _performancePolicy:{contextMode:'adaptive',autoContext:true,modelContextLimit:262144,contextLimit:262144}
  };
  const err=Object.assign(new Error('Ollama returned HTTP 400: request (131302 tokens) exceeds the available context size (131072 tokens), try increasing it'),{code:'MODEL_HTTP_400'});
  const marked=sandbox.markLocalContextOverflowError(err,request);
  assert.equal(marked.code,'MODEL_CONTEXT_BUDGET');
  assert.equal(marked.transportCode,'MODEL_HTTP_400');
  assert.equal(marked.recoverable,true);
  assert.equal(marked.runtimeContextOverflow,true);
  assert.equal(marked.actualInputTokens,131302);
  assert.equal(marked.actualContextSize,131072);
  assert.equal(marked.contextLimit,131072);
  assert.ok(marked.inputBudgetTokens<131072&&marked.inputBudgetTokens>100000);
});

test('markLocalContextOverflowError ignores unrelated HTTP errors and cloud models',()=>{
  const localErr=new Error('Ollama returned HTTP 500: internal server error');
  assert.equal(sandbox.markLocalContextOverflowError(localErr,{model:'qwen3:14b'}).code,undefined);

  const cloudErr=new Error('request (131302 tokens) exceeds the available context size (131072 tokens)');
  assert.equal(sandbox.markLocalContextOverflowError(cloudErr,{model:'kimi-k3.1-pro:cloud'}).code,undefined);
});

test('capturePreferenceContext deduplicates exact tool schemas and restores them after restart',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'vanta-pref-schemas-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  sandbox.preferenceSchemas=createPreferenceSchemaStore(directory);
  const tools=Array.from({length:47},(_,i)=>({
    type:'function',
    function:{name:`tool_${i}`,description:'A very verbose tool schema '.repeat(30),parameters:{type:'object',properties:{}}}
  }));
  const request={
    model:'huihui_ai/qwen3.5-abliterated:9b',
    messages:[{role:'user',content:'Fix the bug'}],
    options:{num_ctx:32768},
    tools
  };
  const rawToolsBytes=JSON.stringify(tools).length;
  const captured=sandbox.capturePreferenceContext(request);
  assert.equal(captured.fidelity,'captured');
  assert.equal(JSON.stringify(captured.request.messages),JSON.stringify(request.messages));
  assert.equal(captured.request.tools.count,47);
  assert.equal(captured.request.tools.names[0],'tool_0');
  assert.equal(captured.request.tools.kind,'tool_schema_reference');
  assert.ok(JSON.stringify(captured).length<rawToolsBytes/10);
  sandbox.capturePreferenceContext(request);
  assert.equal((await readdir(directory)).length,1);
  const restored=await createPreferenceSchemaStore(directory).hydrate(captured);
  assert.deepEqual(restored.request.tools,tools);
  await writeFile(path.join(directory,captured.request.tools.sha256+'.json'),'[]');
  await assert.rejects(()=>createPreferenceSchemaStore(directory).hydrate(captured),{code:'PREFERENCE_SCHEMA_INVALID'});
});

test('schema persistence failure preserves full definitions and missing references fail honestly',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'vanta-pref-errors-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=path.join(directory,'file');await writeFile(file,'fixture');const tools=[{function:{name:'site_read',parameters:{type:'object'}}}];
  assert.deepEqual(createPreferenceSchemaStore(file).capture(tools),tools);
  await assert.rejects(()=>createPreferenceSchemaStore(directory).hydrate({request:{tools:{kind:'tool_schema_reference',sha256:'a'.repeat(64),count:1}}}),{code:'PREFERENCE_SCHEMA_MISSING'});
});

test('adaptive chatTurn grows context tier on runtime HTTP 400 overflow without dropping messages',async()=>{
  const observed={snapshots:[],checkpoints:[]};
  const ctx=vm.createContext({
    TextDecoder,Buffer,createHash,performanceHardwareSnapshot:null,adaptiveContextState:new WeakMap(),
    BUILD_MUTATIONS:new Set(['site_write','site_patch']),BUILD_COMMANDS:new Set(['site_task']),CLOUDFLARE_MUTATIONS:new Set(),
    parseToolArguments:v=>typeof v==='string'?JSON.parse(v):v,
    isOllamaCloudModel:()=>false,isAtomicDeepSeekModel:()=>false,configuredLocalBackend:async()=>null,
    speculative:{enabled:false},llamaChatTurn:async()=>({content:''}),acquireInferenceSlot:async()=>()=>{},
    ollamaBase:'http://isolated-no-network',localInferenceTransport:()=>({}),capturePreferenceContext:()=>({}),
    modelResponseError:async(resp)=>Object.assign(new Error(resp._errorText||'HTTP failure'),{code:'MODEL_HTTP_'+resp.statusCode}),
    modelStream:async(_url,request)=>{
      observed.snapshots.push(JSON.parse(JSON.stringify(request)));
      if(observed.snapshots.length===1){
        return {statusCode:400,_errorText:'Ollama returned HTTP 400: request (17500 tokens) exceeds the available context size (16384 tokens), try increasing it'};
      }
      return {statusCode:200,async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({message:{content:'Recovered at higher tier.'},done:true,prompt_eval_count:17500,eval_count:10})+'\n');}};
    },
    runCheckpoint,runPausableModel,createGenerationProgress,publishActivity:()=>{},localOllamaTarget:()=>false,
    modelActivityContexts:new WeakMap(),activityBegin:()=>({}),activityEnd:()=>{},activityPhase:()=>{},
    recoverRepeatedTurn:async(request,_s,_o,execute)=>execute(request),
    recoverToolCallTurn:async(request,_s,_o,execute)=>execute(request),
    ensurePerformanceModelMetadata:async()=>{},knownPerformanceMetadata:()=>({contextLimit:262144,metadataStatus:'known'}),
    localWorkSupport:async()=>({compactLocalWorkMessages}),
    saveModelCheckpoint:async(request,reason)=>{observed.checkpoints.push({reason,count:request.messages.length});return {checkpointPath:'data/model-checkpoints/test.json',checkpointSha256:'a'.repeat(64),checkpointBytes:100};}
  });
  vm.runInContext(
    section('function selectAdaptiveContext(','function referenceIdenticalRead(')+
    section('function automaticContextCeiling(','function automaticPerformanceFor(')+
    section('function prepareLocalPerformance(','let activeInference =')+
    section('function markOllamaToolParseError(','async function recoverToolCallTurn(')+
    section('async function continueLocalOutput(','async function localChatTurn(')+
    section('async function localChatTurn(','function accumulateStats(')+
    section('function accumulateStats(','const BUILD_MUTATIONS='),
    ctx
  );
  const {chatTurn}=vm.runInContext('({chatTurn})',ctx);
  const req={
    model:'fixture-local',
    messages:[{role:'user',content:'x'.repeat(28000)}],
    options:{temperature:0.2},
    _preferenceTarget:{},
    _performancePolicy:{mode:'auto',provider:'ollama',autoContext:true,contextMode:'adaptive',contextPreference:'adaptive',autoContextLimit:32768,contextLimit:262144,modelContextLimit:262144,contextLimitKnown:true}
  };
  const result=await chatTurn(req,new AbortController().signal);
  assert.equal(result.content,'Recovered at higher tier.');
  assert.equal(observed.snapshots.length,2);
  assert.equal(observed.snapshots[0].options.num_ctx,16384);
  assert.equal(observed.snapshots[1].options.num_ctx,32768);
  assert.equal(observed.checkpoints.length,0);
  assert.equal(observed.snapshots[1].messages[0].content,req.messages[0].content);
});
