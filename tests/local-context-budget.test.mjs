import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {compactLocalWorkMessages} from '../tools/local-work-progress.mjs';
import {createLocalToolRecovery} from '../tools/local-tool-recovery.mjs';
import {runCheckpoint,runPausableModel} from '../tools/run-control.mjs';
import {createGenerationProgress} from '../tools/generation-progress.mjs';

// Source checkouts may use CRLF on Windows; fixture boundaries use LF.
const source=(await readFile(new URL('../server.mjs',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
function section(start,end){const from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from,start);return source.slice(from,to);}
function fixture({speculative=false,respond,checkpointError,metadata={contextLimit:262144,metadataStatus:'known'}}={}){
  const observed={requests:[],snapshots:[],checkpoints:[],events:[],released:0,speculativeCalls:0};
  const context=vm.createContext({TextDecoder,Buffer,createHash,performanceHardwareSnapshot:null,adaptiveContextState:new WeakMap(),BUILD_MUTATIONS:new Set(['site_write','site_patch']),BUILD_COMMANDS:new Set(['site_task']),CLOUDFLARE_MUTATIONS:new Set(),parseToolArguments:value=>typeof value==='string'?JSON.parse(value):value,isOllamaCloudModel:()=>false,isAtomicDeepSeekModel:()=>false,configuredLocalBackend:async()=>null,speculative:{enabled:speculative},llamaChatTurn:async()=>{observed.speculativeCalls++;return {content:'Fixture speculative answer.'};},acquireInferenceSlot:async()=>()=>observed.released++,ollamaBase:'http://isolated-no-network',localInferenceTransport:()=>({}),capturePreferenceContext:()=>({}),markOllamaToolParseError:error=>error,modelResponseError:async()=>Error('Unexpected fixture HTTP failure'),modelStream:async(url,request)=>{observed.requests.push({url,request});return {statusCode:200,async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({message:{content:'Fixture answer.'},done:true})+'\n');}};}});
  Object.assign(context,{runCheckpoint,runPausableModel,createGenerationProgress,publishActivity:()=>{},localOllamaTarget:()=>false,modelActivityContexts:new WeakMap(),activityBegin:()=>({}),activityEnd:()=>{},activityPhase:()=>{},recoverRepeatedTurn:async(request,signal,onPart,execute)=>execute(request),recoverToolCallTurn:async(request,signal,onPart,execute)=>execute(request)});
  Object.assign(context,{ensurePerformanceModelMetadata:async()=>{observed.metadataCalls=(observed.metadataCalls||0)+1;},knownPerformanceMetadata:()=>metadata});
  if(respond)context.modelStream=async(url,request)=>{observed.requests.push({url,request});observed.snapshots.push(JSON.parse(JSON.stringify(request)));const parts=await respond(observed.requests.length,request);return {statusCode:200,async *[Symbol.asyncIterator](){for(const part of parts)yield Buffer.from(JSON.stringify(part)+'\n');}};};
  vm.runInContext(section('function selectAdaptiveContext(','function referenceIdenticalRead(')+section('function automaticContextCeiling(','function automaticPerformanceFor(')+section('function prepareLocalPerformance(','let activeInference =')+section('function requestPerformancePolicy(','// Budget belongs to')+section('async function continueLocalOutput(','async function localChatTurn(')+section('async function localChatTurn(','function accumulateStats(')+section('function accumulateStats(','const BUILD_MUTATIONS=') ,context);
  context.localWorkSupport=async()=>({compactLocalWorkMessages});
  context.saveModelCheckpoint=async(request,reason,signal,partialTurn)=>{signal?.throwIfAborted();if(checkpointError)throw checkpointError;observed.checkpoints.push(JSON.parse(JSON.stringify({reason,messages:request.messages,partialTurn})));return {checkpointPath:'data/model-checkpoints/fixture.json',checkpointSha256:'a'.repeat(64),checkpointBytes:123};};
  function directReporter(assistant){Object.assign(context,{assistant,beforeTurn:{content:assistant.content,thinking:assistant.thinking},res:{},streamEvent:(_res,event)=>observed.events.push(event)});return vm.runInContext(section('const reportRecovery=','\n\n    if (!webEnabled && !agentEnabled)')+'reportRecovery',context);}
  vm.runInContext(section('function modelContextLimitFromMetadata(','async function ensurePerformanceModelMetadata('),context);
  return {observed,directReporter,...vm.runInContext('({selectAdaptiveContext,automaticContextCeiling,prepareLocalPerformance,requestPerformancePolicy,retryPerformanceOptions,modelContextLimitFromMetadata,continueLocalOutput,localChatTurn,chatTurn})',context)};
}
const automatic=(overrides={})=>({mode:'auto',provider:'ollama',autoContext:true,autoContextLimit:32768,contextLimit:32768,modelContextLimit:262144,contextLimitKnown:true,...overrides});
const request=(content='A short local request.',policy=automatic())=>({model:'fixture-local',messages:[{role:'user',content}],options:{temperature:0.25},_performancePolicy:policy});

test('adaptive continuation grows context with full cumulative content and preserves the original request',async()=>{
 const chunks=['BEGIN\n'+'original code line\n'.repeat(1000)+'END\n','Second distinct portion.\n','Final answer.'];
 const f=fixture({respond:index=>[{message:{content:chunks[index-1]},done:true,done_reason:index<3?'length':'stop',prompt_eval_count:20,eval_count:50,eval_duration:100000000}]});
 const owner={},value=request('Preserve this exact original objective.',automatic({contextMode:'adaptive',contextPreference:'adaptive'}));value._preferenceTarget=owner;
 const result=await f.chatTurn(value,new AbortController().signal);
 assert.equal(result.content,chunks.join(''));assert.equal(f.observed.snapshots.length,3);
 const contexts=f.observed.snapshots.map(r=>r.options.num_ctx);assert.deepEqual(contexts,[8192,16384,32768]);
 assert.ok(f.observed.snapshots[2].messages.some(m=>m.role==='assistant'&&m.content===chunks[0]+chunks[1]));
 for(const sent of f.observed.snapshots){assert.ok(sent.messages.some(m=>m.content===value.messages[0].content));assert.ok(sent.options.num_predict>0&&sent.options.num_predict<sent.options.num_ctx);}
});

test('persistently unavailable maximum stops honestly after one forced metadata refresh and retains full evidence',async()=>{
 const f=fixture({metadata:null}),owner={},value=request('Protected goal '.repeat(9000),automatic({contextMode:'max',contextPreference:'max',modelContextLimit:null,contextLimitKnown:false}));value._preferenceTarget=owner;
 await assert.rejects(f.chatTurn(value,new AbortController().signal),error=>error.code==='MODEL_CONTEXT_BUDGET');assert.equal(f.observed.metadataCalls,2);assert.equal(f.observed.requests.length,0);assert.equal(f.observed.checkpoints.length,1);assert.equal(f.observed.checkpoints[0].messages[0].content,value.messages[0].content);assert.equal(owner.contextMetadata.status,'unavailable');
});

test('maximum context uses the exact validated model window without adaptive or tier clamps',()=>{
 const f=fixture();
 for(const limit of [6144,262144,393216]){
  const owner={},policy=automatic({contextMode:'max',contextPreference:'max',modelContextLimit:limit,contextLimit:limit}),value=request('Keep the exact model window.',policy),prepared=f.prepareLocalPerformance(value,owner);
  assert.equal(prepared.options.num_ctx,limit);assert.equal(owner.inferencePerformance.contextDecision,'model-maximum');assert.equal(owner.inferencePerformance.contextMode,'max');assert.equal(owner.inferencePerformance.contextFallback,null);assert.equal(f.requestPerformancePolicy(policy).contextPreference,'max');
 }
 const policy=automatic({contextMode:'max',contextLimit:262144}),large=f.prepareLocalPerformance(request('x'.repeat(110000),policy),{});assert.equal(large.options.num_ctx,262144);
});

test('unknown maximum uses explicitly reported adaptive fallback without inventing model metadata',()=>{
 const f=fixture(),owner={},prepared=f.prepareLocalPerformance(request('Short request.',automatic({contextMode:'max',contextPreference:'max',modelContextLimit:null,contextLimitKnown:false,contextLimit:16384,autoContextLimit:16384})),owner);
 assert.equal(prepared.options.num_ctx,4096);assert.equal(owner.inferencePerformance.contextMode,'max');assert.equal(owner.inferencePerformance.contextFallback,'model-context-unavailable');assert.equal(owner.inferencePerformance.contextDecision,'maximum-unavailable-adaptive-fallback');assert.equal(owner.inferencePerformance.modelContextLimit,null);assert.equal(owner.inferencePerformance.contextLimitKnown,false);
});

test('model context metadata rejects ambiguous, invalid and vision-only limits',()=>{
 const parse=fixture().modelContextLimitFromMetadata,wrap=model_info=>({model_info});
 assert.equal(parse(wrap({'general.architecture':'language','language.context_length':262144,'other.context_length':8192,'clip.context_length':1024})),262144);
 assert.equal(parse(wrap({'language.context_length':393216,'clip.context_length':1024})),393216);
 for(const info of [{},{'clip.context_length':65536},{'first.context_length':262144,'second.context_length':8192},{'general.architecture':'language','language.context_length':0,'other.context_length':262144},{'general.architecture':'clip','clip.context_length':262144},{'language.context_length':'262144'},{'language.context_length':512.5},{'language.context_length':Infinity},{'language.context_length':Number.MAX_SAFE_INTEGER}])assert.equal(parse(wrap(info)),null);
});

test('team retry retains symbolic context choices and explicit numeric preferences through partial overrides',()=>{
 const retry=fixture().retryPerformanceOptions;
 for(const preference of ['max','auto',262144]){const performance={contextPreference:preference,autoContext:typeof preference!=='number',options:{num_ctx:4096,num_thread:12}},result=retry(performance,{temperature:0.2});assert.equal(result.num_ctx,preference);assert.equal(result.num_thread,12);assert.equal(result.temperature,0.2);assert.equal(performance.options.num_ctx,4096);}
 assert.equal(retry({autoContext:true,options:{num_ctx:4096}},{}).num_ctx,'auto');assert.equal(retry({autoContext:false,options:{num_ctx:65536}},{}).num_ctx,65536);
 const alias=retry({contextPreference:'max',options:{num_ctx:4096}},{context:'auto'});assert.equal(alias.num_ctx,undefined);assert.equal(alias.context,'auto');assert.equal(retry({contextPreference:'max'},{num_ctx:8192}).num_ctx,8192);
});

test('maximum context survives output continuation while ordinary output stays uncapped',async()=>{
 const f=fixture({respond:index=>index===1?[{message:{content:'First segment. '},done:true,done_reason:'length',eval_count:2}]:[{message:{content:'Finished.'},done:true,eval_count:2}]}),owner={},value=request('Continue the requested response.',automatic({contextMode:'max',contextPreference:'max',contextLimit:262144}));value._preferenceTarget=owner;
 const result=await f.chatTurn(value,new AbortController().signal);assert.equal(result.content,'First segment. Finished.');assert.equal(f.observed.snapshots.length,2);for(const sent of f.observed.snapshots){assert.equal(sent.options.num_ctx,262144);assert.equal(sent.options.num_predict,-1);assert.ok(Object.keys(sent).every(key=>!key.startsWith('_')));}
 const planned=planningRequest({},deliberatePlanningPolicy());planned._performancePolicy=automatic({contextMode:'max',contextPreference:'max',contextLimit:262144});planned.options.num_predict=4096;assert.equal(f.prepareLocalPerformance(planned,{}).options.num_predict,4096);
});

test('automatic allocation follows conservative hardware capacity instead of the advertised model window',()=>{
  const {automaticContextCeiling:ceiling}=fixture(),GiB=1073741824;
  assert.equal(ceiling({size:6*GiB},{vramGb:16,totalRamGb:64}),32768);
  assert.equal(ceiling({size:6*GiB},{vramGb:8,totalRamGb:64}),16384);
  assert.equal(ceiling({size:6*GiB},{vramGb:24,totalRamGb:8}),16384);
  assert.equal(ceiling({size:6*GiB},{vramGb:24,totalRamGb:64}),65536);
  assert.equal(ceiling({size:20*GiB},{vramGb:24,totalRamGb:64}),32768);
  assert.equal(ceiling({size:0},{vramGb:48,totalRamGb:64}),32768);
  assert.equal(ceiling({},null),32768);
});

test('automatic preparation retires stale 262K allocations and retains the advertised limit separately',()=>{
  const f=fixture(),owner={},original=request('x'.repeat(60000),automatic({contextLimit:262144})),snapshot=JSON.stringify(original);
  const prepared=f.prepareLocalPerformance(original,owner);
  assert.equal(prepared.options.num_ctx,32768);assert.equal(owner.inferencePerformance.modelContextLimit,262144);assert.equal(owner.inferencePerformance.contextLimit,32768);assert.equal(JSON.stringify(original),snapshot);assert.equal(prepared.messages,original.messages);assert.equal('_performancePolicy' in prepared,false);
  const selection=f.selectAdaptiveContext(9000,[4096,8192,16384,32768],{context:262144,smallerCount:0},262144);assert.equal(selection.context,32768);assert.equal(selection.decision,'bounded-context');
  const legacy=f.prepareLocalPerformance(request('x'.repeat(60000),automatic({autoContextLimit:undefined,contextLimit:262144})),{});assert.equal(legacy.options.num_ctx,32768);
  assert.equal(f.requestPerformancePolicy(automatic()).autoContextLimit,32768);
});

test('oversized automatic input stops before the production transport and releases its inference slot',async()=>{
  const f=fixture(),owner={},original=request('x'.repeat(110000)),snapshot=JSON.stringify(original);
  await assert.rejects(f.localChatTurn(original,new AbortController().signal,undefined,owner),error=>{
    assert.equal(error.code,'MODEL_CONTEXT_BUDGET');assert.equal(error.status,'needs_compaction');assert.equal(error.dispatched,false);assert.equal(error.recoverable,true);assert.equal(error.contextLimit,32768);assert.equal(error.inputBudgetTokens,31744);assert.equal(error.reservedOutputTokens,1024);assert.ok(error.estimatedInputTokens>error.inputBudgetTokens);return true;
  });
  assert.equal(f.observed.requests.length,0);assert.equal(f.observed.released,1);assert.equal(JSON.stringify(original),snapshot);assert.equal(owner.inferencePerformance.contextDecision,'needs-compaction');assert.equal(owner.inferencePerformance.dispatched,false);
});

test('tool arguments, schemas and images consume budget while encoded image bytes do not count as text',()=>{
  const f=fixture();
  for(const changed of [
    value=>value.messages.push({role:'assistant',tool_calls:[{function:{name:'site_write',arguments:{content:'x'.repeat(110000)}}}]}),
    value=>value.tools=[{type:'function',function:{name:'fixture',description:'x'.repeat(110000)}}],
    value=>value.format={type:'object',description:'x'.repeat(110000)},
    value=>value.messages[0].images=Array(16).fill('small-encoded-fixture'),
  ]){const value=request();changed(value);assert.throws(()=>f.prepareLocalPerformance(value,{}),error=>error.code==='MODEL_CONTEXT_BUDGET');}
  const value=request();value.messages[0].images=['a'.repeat(2000000)];const owner={},prepared=f.prepareLocalPerformance(value,owner);assert.equal(prepared.messages[0].images[0].length,2000000);assert.ok(owner.inferencePerformance.estimatedInputTokens<2200);assert.equal(prepared.options.num_ctx,4096);
});

test('the speculative local route cannot bypass the automatic input budget',async()=>{
  const f=fixture({speculative:true});
  await assert.rejects(f.localChatTurn(request('x'.repeat(110000)),new AbortController().signal),error=>error.code==='MODEL_CONTEXT_BUDGET');
  assert.equal(f.observed.speculativeCalls,0);assert.equal(f.observed.requests.length,0);assert.equal(f.observed.released,1);
  await f.localChatTurn(request('A fitting request.'),new AbortController().signal);assert.equal(f.observed.speculativeCalls,1);assert.equal(f.observed.requests.length,0);
});

test('small advertised model limits reject excess tool input instead of silently truncating it',()=>{
  const f=fixture(),owner={},value=request('x'.repeat(21000),automatic({contextLimit:6144,modelContextLimit:6144}));value.tools=[{function:{name:'read'}}];
  assert.throws(()=>f.prepareLocalPerformance(value,owner),error=>error.code==='MODEL_CONTEXT_BUDGET'&&error.contextLimit===6144&&error.inputBudgetTokens===4608);
  assert.equal(owner.inferencePerformance.contextEstimateExceedsLimit,true);
});

test('explicit numeric manual preferences remain intact even above the automatic ceiling',async()=>{
  const f=fixture(),value=request('x'.repeat(110000),{mode:'manual',autoContext:false});value.options={num_ctx:262144,num_thread:12,num_gpu:16,temperature:0.4};
  await f.localChatTurn(value,new AbortController().signal);
  assert.equal(f.observed.requests.length,1);assert.equal(f.observed.requests[0].request.options.num_ctx,262144);assert.equal(f.observed.requests[0].request.options.num_thread,12);assert.equal(f.observed.requests[0].request.options.num_gpu,16);assert.equal(f.observed.requests[0].request.messages,value.messages);
});

test('length continuation keeps its current automatic allocation and never doubles past the hardware ceiling',async()=>{
  const f=fixture(),owner={},value=request('x'.repeat(55000));value._preferenceTarget=owner;const contexts=[],events=[];
  const result=await f.continueLocalOutput(value,new AbortController().signal,event=>events.push(event),async next=>{
    const prepared=f.prepareLocalPerformance(next,owner);contexts.push(prepared.options.num_ctx);
    if(contexts.length===1)throw Object.assign(Error('Fixture output boundary'),{code:'MODEL_OUTPUT_LIMIT',partialTurn:{content:'Retained first segment. ',thinking:'',stats:{outputTokens:3},context:prepared.options.num_ctx}});
    return {content:'Finished.',thinking:'',toolCalls:[],stats:{outputTokens:2}};
  });
  assert.deepEqual(contexts,[32768,32768]);assert.equal(result.content,'Retained first segment. Finished.');assert.equal(result.stats.outputTokens,5);assert.equal(owner.continuation.status,'completed');assert.equal(value.messages.length,1);assert.equal(events.some(event=>event.continuation.status==='continuing'),true);
});

test('a continuation that no longer fits preserves partial output and completed history without a second dispatch',async()=>{
  const f=fixture(),owner={},value=request('x'.repeat(90000));value._preferenceTarget=owner;
  value.messages.push({role:'assistant',tool_calls:[{id:'completed-edit',function:{name:'site_write',arguments:{project:'fixture',file:'README.md',content:'Committed edit.'}}}]},{role:'tool',tool_name:'site_write',tool_call_id:'completed-edit',content:'{"success":true}'});
  const snapshot=JSON.stringify(value.messages),partial='Completed response text. '.repeat(500);let dispatches=0;
  await assert.rejects(f.continueLocalOutput(value,new AbortController().signal,undefined,async next=>{
    f.prepareLocalPerformance(next,owner);dispatches++;
    throw Object.assign(Error('Fixture output boundary'),{code:'MODEL_OUTPUT_LIMIT',partialTurn:{content:partial,thinking:'Retained reasoning.',stats:{outputTokens:10},context:32768}});
  }),error=>{assert.equal(error.code,'MODEL_CONTEXT_BUDGET');assert.equal(error.partialTurn.content,partial);assert.equal(error.partialTurn.thinking,'Retained reasoning.');assert.equal(error.partialTurn.stats.outputTokens,10);return true;});
  assert.equal(dispatches,1);assert.equal(owner.continuation.status,'needs_compaction');assert.equal(owner.inferencePerformance.dispatched,false);assert.equal(JSON.stringify(value.messages),snapshot);
});

function recoveryRequest(owner){
  const value=request('Preserve the original goal and continue the unfinished explanation.');value._preferenceTarget=owner;value.tools=[{type:'function',function:{name:'site_read',parameters:{type:'object'}}}];
  value.messages.push({role:'assistant',tool_calls:[{id:'read-once',function:{name:'site_read',arguments:{project:'fixture',file:'source.txt'}}}]},{role:'tool',tool_name:'site_read',tool_call_id:'read-once',content:JSON.stringify({project:'fixture',file:'source.txt',content:'Unique archived source. '.repeat(3500)})});
  return value;
}
test('later context recovery shrinks existing archive receipts and resumes without losing their original evidence references',async()=>{
  const owner={},f=fixture({respond:()=>finalParts()}),value=request('Continue editing the selected original project; preserve completed writes.',automatic({autoContextLimit:8192,contextLimit:8192}));
  value._preferenceTarget=owner;
  value.messages.unshift({role:'system',content:'Keep original files and use exact inspected paths.'});
  const originalReceipts=[];
  for(let index=0;index<14;index++){
    const file='nested-project/'+('long-folder-'.repeat(9))+'/file-'+index+'.js',args={id:'fixture-selection',file};
    const pair=[{role:'assistant',tool_calls:[{id:'read-'+index,function:{name:'local_file_read',arguments:args}}]},{role:'tool',tool_name:'local_file_read',tool_call_id:'read-'+index,content:JSON.stringify({success:true,file,path:'/fixture/'+file,selectionId:args.id,complete:true,content:'Saved source evidence. '.repeat(250)})}];
    const first=compactLocalWorkMessages(pair,{maxChars:2100,archiveReference:'data/model-checkpoints/first-'+index+'.json',retainLatestReads:0});
    assert.equal(first.resolved,true);assert.equal(first.diagnostics.archivedReads,1);
    originalReceipts.push(JSON.parse(first.messages[1].content));value.messages.push(...first.messages);
  }
  const mutation=[{role:'assistant',tool_calls:[{id:'written',function:{name:'local_file_write',arguments:{id:'fixture-selection',file:'done.js',content:'Completed edit.'}}}]},{role:'tool',tool_name:'local_file_write',tool_call_id:'written',content:JSON.stringify({success:true,written:true,path:'/fixture/done.js',sha256:'b'.repeat(64)})}];
  value.messages.push(...mutation);
  assert.throws(()=>f.prepareLocalPerformance(value,{}),error=>error.code==='MODEL_CONTEXT_BUDGET');
  const result=await f.chatTurn(value,new AbortController().signal);
  assert.equal(result.completed,true);assert.equal(f.observed.checkpoints.length,1);assert.equal(f.observed.requests.length,1);
  const sent=f.observed.snapshots[0].messages;
  for(let index=0;index<14;index++){
    const receipt=JSON.parse(sent.find(message=>message.tool_call_id==='read-'+index).content),original=originalReceipts[index];
    for(const key of ['archiveReference','resultSha256','argumentsSha256'])assert.equal(receipt[key],original[key]);
    assert.equal(receipt.archivedLocalInspection,true);assert.equal(receipt.content,undefined);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(sent.find(message=>message.tool_call_id==='written'))),mutation[1]);
  assert.ok(sent.some(message=>message.role==='user'&&message.content===value.messages.find(message=>message.role==='user').content));
  assert.ok(sent.some(message=>message.role==='system'&&message.content==='Keep original files and use exact inspected paths.'));
});
const prefix='Already generated answer text. '.repeat(500),provisional={id:'never-executed',function:{name:'site_write',arguments:{project:'fixture',file:'must-not-exist.txt',content:'Never execute this provisional call.'}}};
const lengthParts=(content=prefix)=>[{message:{content,thinking:'Preserved initial reasoning.',tool_calls:[provisional]},done:false},{done:true,done_reason:'length',prompt_eval_count:100,eval_count:10,eval_duration:1000000000,total_duration:1000000000}];
const finalParts=()=>[{message:{content:'The remaining answer.',thinking:'Final reasoning.'},done:true,prompt_eval_count:20,eval_count:4,eval_duration:500000000,total_duration:500000000}];

for(const consumer of ['direct','team'])test(`${consumer} context recovery retains the completed prefix exactly once and never forwards a provisional tool call`,async()=>{
  const owner={content:'',thinking:''},f=fixture({respond:index=>index===1?lengthParts():finalParts()}),value=recoveryRequest(owner),report=consumer==='direct'?f.directReporter(owner):()=>false;
  const result=await f.chatTurn(value,new AbortController().signal,part=>{if(report(part))return;if(consumer==='direct'){owner.content+=part.message?.content||'';owner.thinking+=part.message?.thinking||'';}});
  assert.equal(result.content,prefix+'The remaining answer.');assert.equal(result.thinking,'Preserved initial reasoning.Final reasoning.');assert.equal(result.stats.outputTokens,14);assert.equal(result.completed,true);assert.equal(result.toolCalls.length,0);assert.equal(f.observed.requests.length,2);assert.equal(f.observed.checkpoints.length,1);
  assert.ok(f.observed.snapshots[1].messages.some(message=>message.role==='assistant'&&message.content===prefix),'The retry must be told exactly which answer prefix was already generated.');assert.ok(f.observed.snapshots[1].messages.some(message=>message.role==='system'&&/continue|unfinished/i.test(message.content)));assert.ok(!JSON.stringify(f.observed.snapshots[1]).includes('must-not-exist.txt'));
  assert.equal(f.observed.checkpoints[0].partialTurn.content,prefix);assert.equal(f.observed.checkpoints[0].messages.filter(message=>message.tool_name==='site_read').length,1);
  if(consumer==='direct'){assert.equal(owner.content,result.content);assert.equal(owner.thinking,result.thinking);const reset=f.observed.events.find(event=>event.type==='recovery'&&event.recovery.status==='retrying');assert.equal(reset.content,prefix,'A context continuation is not a rejected answer to erase.');}
});

test('a protected prefix that cannot fit stops honestly with the complete partial answer and no second dispatch',async()=>{
  const huge='Retained generated answer. '.repeat(4000),owner={},f=fixture({respond:()=>lengthParts(huge)});
  await assert.rejects(f.chatTurn(recoveryRequest(owner),new AbortController().signal),error=>{assert.equal(error.code,'MODEL_CONTEXT_BUDGET');assert.equal(error.partialTurn.content,huge);assert.equal(error.partialTurn.stats.outputTokens,10);return true;});
  assert.equal(f.observed.requests.length,1);assert.equal(f.observed.checkpoints.length,1);assert.equal(owner.workProgress.status,'blocked');
});

test('a recovered tool turn commits its answer once without a stale continuation prefix in the next round',async()=>{
  const owner={},nextCall={id:'new-read',function:{name:'site_read',arguments:{project:'fixture',file:'next.txt'}}};
  const f=fixture({respond:index=>index===1?lengthParts():index===2?[{message:{content:'Next action.',tool_calls:[nextCall]},done:true,prompt_eval_count:20,eval_count:4}]:finalParts()}),value=recoveryRequest(owner);
  const turn=await f.chatTurn(value,new AbortController().signal);assert.equal(turn.content,prefix+'Next action.');assert.equal(turn.toolCalls.length,1);
  value.messages.push({role:'assistant',content:turn.content,thinking:turn.thinking,tool_calls:turn.toolCalls},{role:'tool',tool_name:'site_read',tool_call_id:'new-read',content:'{"file":"next.txt","content":"Actual next fixture read."}'});
  await f.chatTurn(value,new AbortController().signal);
  const next=f.observed.snapshots[2].messages;assert.equal(next.filter(message=>message.role==='assistant'&&String(message.content).includes(prefix)).length,1);assert.ok(!next.some(message=>message.role==='system'&&String(message.content).includes('LOCAL_CONTEXT_REPLAN')));assert.equal(next.filter(message=>message.role==='tool'&&message.tool_call_id==='new-read').length,1);assert.equal(f.observed.checkpoints.length,1);
});

test('failed recovery inference and failed checkpoint writes both retain earlier output without another recovery',async()=>{
  for(const checkpointError of [null,Object.assign(Error('Fixture checkpoint write denied.'),{code:'EACCES'})]){
    const owner={},f=fixture({checkpointError,respond:index=>index===1?lengthParts():[{message:{content:'Interrupted tail.'},done:false},{error:'Fixture recovery transport failed.'}]});
    await assert.rejects(f.chatTurn(recoveryRequest(owner),new AbortController().signal),error=>{assert.equal(error.partialTurn?.content,prefix+(checkpointError?'':'Interrupted tail.'));assert.equal(error.partialTurn?.stats.outputTokens,10);assert.match(error.message,checkpointError?/checkpoint write denied/:/recovery transport failed/);return true;});
    assert.equal(f.observed.requests.length,checkpointError?1:2);assert.equal(f.observed.checkpoints.length,checkpointError?0:1);
  }
});

test('large diagnostic inventories fit after checkpointed recovery without dropping failure or write evidence',async()=>{
 const owner={},f=fixture(),coordinator=createLocalToolRecovery(),args={id:'synthetic-selection',file:'fixture.zip'};
 const inspection={success:true,original:true,selectionId:args.id,file:args.file,fileVersion:'synthetic-v1',format:'zip',textCompatible:false,archiveCandidate:true};
 const failure={...inspection,success:false,recoverable:true,status:'unsupported_format',code:'LOCAL_FILE_TEXT_FORMAT',exists:true,read:false,content:null,written:false,patched:false,inspection,nextTool:{name:'local_file_archive_list',arguments:args},message:'Synthetic archive text read failed.'};
 const inventory={success:true,metadataOnly:true,inventoryOnly:true,selectionId:args.id,file:args.file,fileVersion:inspection.fileVersion,totalEntries:200,matchedEntries:200,hasMore:false,entries:Array.from({length:200},(_,index)=>({name:'fixture/'+String(index)+'-'+('n'.repeat(270))+'.txt',bytes:index,compressedBytes:index,encrypted:false}))};
 const automaticRecovery=await coordinator.recover({tool:'local_file_read',args,result:failure,allowedTools:['local_file_archive_list'],execute:async()=>inventory});assert.ok(automaticRecovery);
 const value=request('Preserve the original inspection goal. '+('Required user context. '.repeat(280)));value._preferenceTarget=owner;
 value.tools=[{type:'function',function:{name:'local_file_archive_list',description:'Synthetic tool schema details. '.repeat(820),parameters:{type:'object'}}}];
 value.messages.unshift({role:'system',content:'Keep exact write evidence and never claim a failed read succeeded. '+('Required role instructions. '.repeat(240))});
 value.messages.push(...coordinator.messages(),{role:'assistant',tool_calls:[{id:'failed-read',function:{name:'local_file_read',arguments:args}}]},{role:'tool',tool_name:'local_file_read',tool_call_id:'failed-read',content:JSON.stringify({...failure,automaticRecovery})});
 const writeCall={role:'assistant',tool_calls:[{id:'recorded-write',function:{name:'local_file_write',arguments:{id:args.id,file:'requested.txt',content:'A separately authorized recorded fixture change.',expectedSha256:null}}}]};
 const writeReceipt={role:'tool',tool_name:'local_file_write',tool_call_id:'recorded-write',content:JSON.stringify({success:true,written:true,selectionId:args.id,file:'requested.txt',sha256:'b'.repeat(64)})};
 value.messages.push(writeCall,writeReceipt);const originalUser=value.messages.find(message=>message.role==='user').content;
 assert.throws(()=>f.prepareLocalPerformance(value,{}),error=>error.code==='MODEL_CONTEXT_BUDGET');
 const result=await f.chatTurn(value,new AbortController().signal,()=>{});
 assert.equal(result.completed,true);assert.equal(f.observed.requests.length,1,'Only a fitting request is dispatched');assert.equal(f.observed.checkpoints.length,1);assert.equal(owner.workProgress.status,'resumed');
 const sent=f.observed.requests[0].request;assert.ok(sent.options.num_ctx<=32768);assert.equal(sent.messages.find(message=>message.role==='user').content,originalUser);
 const failed=JSON.parse(sent.messages.find(message=>message.tool_call_id==='failed-read').content);assert.equal(failed.success,false);assert.equal(failed.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(failed.message,failure.message);assert.equal(failed.read,false);
 assert.ok(sent.messages.some(message=>JSON.stringify(message)===JSON.stringify(writeCall)));assert.ok(sent.messages.some(message=>JSON.stringify(message)===JSON.stringify(writeReceipt)));
 assert.equal(JSON.parse(f.observed.checkpoints[0].messages.find(message=>message.tool_call_id==='failed-read').content).automaticRecovery.result.entries.length,200,'Full diagnostic evidence stays in the durable checkpoint');
});

test('existing repetition recovery still discards its rejected streamed answer',()=>{
  const owner={content:'Before turn.',thinking:'Earlier reasoning.'},f=fixture(),report=f.directReporter(owner);owner.content+='Rejected output.';owner.thinking+='Rejected thought.';
  assert.equal(report({recovery:{status:'retrying',reason:'token_repetition'}}),true);assert.equal(owner.content,'Before turn.');assert.equal(owner.thinking,'Earlier reasoning.');
});

function planningRequest(owner,policy){
  return {...request('Inspect the original source, preserve its behavior, implement the requested fix and verify it.'),_teamPlanning:true,_preferenceTarget:owner,think:true,...(policy?{_teamPlanningPolicy:policy}:{})};
}
const deliberatePlanningPolicy=()=>({mode:'deliberate',thinking:true,maxTokens:4096,reason:'Compare recovered source before merging it.',signals:['source-integration']});
const planningDraft=()=>({content:'Unfinished planning draft.',thinking:'First planning diagnostic.',toolCalls:[provisional],stats:{inputTokens:20,outputTokens:10}});

test('deliberate planning reserves its full output budget and dispatches a context large enough for input and output',async()=>{
  const f=fixture(),owner={},value=planningRequest(owner,deliberatePlanningPolicy());value.messages[0].content='Required planning context. '.repeat(400);
  const snapshot=JSON.stringify(value),result=await f.chatTurn(value,new AbortController().signal);
  assert.equal(result.content,'Fixture answer.');assert.equal(f.observed.requests.length,1);
  const sent=f.observed.requests[0].request,performance=owner.inferencePerformance;
  assert.equal(sent.think,true);assert.equal(sent.options.num_predict,4096);assert.equal(performance.reservedOutputTokens,4096);
  assert.equal(sent.options.num_ctx,8192);assert.ok(sent.options.num_ctx>=performance.estimatedInputTokens+sent.options.num_predict);
  assert.equal(performance.inputBudgetTokens,performance.contextLimit-4096);assert.equal(owner.planning.attemptSettings[0].maxTokens,4096);
  assert.equal('_teamPlanning' in sent,false);assert.equal('_teamPlanningPolicy' in sent,false);assert.equal('_performancePolicy' in sent,false);
  assert.equal(JSON.stringify({...value,_preferenceTarget:{}}),snapshot,'Transport preparation must not rewrite the original request settings.');
});

for(const contextLimit of [4096,6144])test(`deliberate planning caps its output and reservation together for a ${contextLimit}-token model`,async()=>{
  const f=fixture(),owner={},value=planningRequest(owner,deliberatePlanningPolicy());value._performancePolicy=automatic({contextLimit,modelContextLimit:contextLimit});
  await f.chatTurn(value,new AbortController().signal);
  const sent=f.observed.requests[0].request,budget=contextLimit/2;
  assert.equal(f.observed.requests.length,1);assert.ok(sent.options.num_ctx<=contextLimit);assert.equal(sent.options.num_predict,budget);
  assert.equal(owner.inferencePerformance.reservedOutputTokens,budget);assert.equal(owner.inferencePerformance.inputBudgetTokens,contextLimit-budget);
  assert.ok(owner.inferencePerformance.estimatedInputTokens+budget<=sent.options.num_ctx);
  assert.equal(owner.planning.attemptSettings[0].maxTokens,budget);assert.equal(owner.planning.policy.maxTokens,4096,'The requested policy remains distinct from the effective model budget.');
});

test('a deliberate planner cannot dispatch input that fits only when its larger output reservation is ignored',async()=>{
  const f=fixture(),owner={},value=planningRequest(owner,deliberatePlanningPolicy());value.messages[0].content='x'.repeat(90000);
  await assert.rejects(f.continueLocalOutput(value,new AbortController().signal,undefined,next=>f.localChatTurn(next,new AbortController().signal,undefined,owner)),error=>{
    assert.equal(error.code,'MODEL_CONTEXT_BUDGET');assert.equal(error.dispatched,false);assert.equal(error.reservedOutputTokens,4096);assert.equal(error.inputBudgetTokens,28672);return true;
  });
  assert.equal(f.observed.requests.length,0);assert.equal(owner.planning.attempts,0);assert.equal(owner.planning.attemptSettings.length,0);assert.equal(owner.planning.policy,value._teamPlanningPolicy);
});

test('manual small-context planning reports the same effective token limit it dispatches',async()=>{
  const f=fixture(),owner={},value=planningRequest(owner,deliberatePlanningPolicy());value._performancePolicy={mode:'manual',autoContext:false};value.options.num_ctx=4096;
  await f.chatTurn(value,new AbortController().signal);
  assert.equal(f.observed.requests.length,1);assert.equal(f.observed.requests[0].request.options.num_ctx,4096);assert.equal(f.observed.requests[0].request.options.num_predict,2048);
  assert.equal(owner.planning.attemptSettings[0].maxTokens,2048);assert.equal(owner.planning.policy.maxTokens,4096);
});

test('deliberate planning finalization reserves and dispatches only its smaller non-thinking budget',async()=>{
  const f=fixture({respond:index=>index===1?lengthParts('Unfinished planning draft.'):finalParts()}),owner={},value=planningRequest(owner,deliberatePlanningPolicy());
  const result=await f.chatTurn(value,new AbortController().signal),sent=f.observed.snapshots;
  assert.equal(sent.length,2);assert.equal(sent[0].think,true);assert.equal(sent[0].options.num_predict,4096);assert.equal(sent[1].think,false);assert.equal(sent[1].options.num_predict,1536);
  assert.equal(owner.inferencePerformance.reservedOutputTokens,1536);assert.ok(sent[1].options.num_ctx>=owner.inferencePerformance.estimatedInputTokens+1536);
  assert.deepEqual(JSON.parse(JSON.stringify(owner.planning.attemptSettings)),[{attempt:1,mode:'deliberate',thinking:true,maxTokens:4096},{attempt:2,mode:'finalization',thinking:false,maxTokens:1536}]);
  assert.equal(owner.planning.policy,value._teamPlanningPolicy);assert.equal(owner.planning.recovered,true);assert.equal(result.content,'The remaining answer.');assert.equal(result.thinking,'Preserved initial reasoning.Final reasoning.');
  assert.ok(!JSON.stringify(sent[1].messages).includes('must-not-exist.txt'));assert.ok(!JSON.stringify(sent[1].messages).includes('Unfinished planning draft.'));assert.equal(f.observed.checkpoints.length,1);
});

for(const failure of ['transport','abort'])test(`planning ${failure} failure retains usage and diagnostics from both attempts`,async()=>{
  const f=fixture(),owner={},value=planningRequest(owner),controller=new AbortController(),snapshot=JSON.stringify(value.messages);let dispatches=0;
  await assert.rejects(f.continueLocalOutput(value,controller.signal,undefined,async next=>{
    dispatches++;assert.equal(next.think,false);assert.equal(next.options.num_predict,1536);assert.equal(next.tools,undefined);
    if(dispatches===1)throw Object.assign(Error('Fixture planning length boundary.'),{code:'MODEL_OUTPUT_LIMIT',partialTurn:planningDraft()});
    assert.ok(!JSON.stringify(next.messages).includes('must-not-exist.txt'),'The first draft tool proposal must not enter finalization history.');
    const error=Object.assign(Error('Fixture finalization '+failure+' failed.'),{code:failure==='abort'?'ABORT_ERR':'ECONNRESET',partialTurn:{content:'Interrupted finalization.',thinking:'Second planning diagnostic.',toolCalls:[provisional],stats:{inputTokens:5,outputTokens:3}}});
    if(failure==='abort'){error.name='AbortError';controller.abort();}
    throw error;
  }),error=>{
    assert.equal(error.code,failure==='abort'?'ABORT_ERR':'ECONNRESET');assert.equal(error.partialTurn.content,'Interrupted finalization.');
    assert.equal(error.partialTurn.thinking,'First planning diagnostic.Second planning diagnostic.');assert.equal(error.partialTurn.stats.outputTokens,13);assert.equal(error.partialTurn.stats.inputTokens,25);
    assert.equal(error.partialTurn.toolCalls.length,0,'Provisional planning calls are not executable output.');return true;
  });
  assert.equal(dispatches,2);assert.equal(owner.planning.attempts,2);assert.equal(owner.planning.status,failure==='abort'?'stopped':'failed');assert.equal(owner.planning.stats.outputTokens,13);
  assert.equal(f.observed.checkpoints.length,1);assert.equal(f.observed.checkpoints[0].partialTurn.content,'Unfinished planning draft.');assert.equal(JSON.stringify(value.messages),snapshot);
});

test('a planning checkpoint failure preserves the original draft diagnostics and stops before finalization',async()=>{
  const checkpointError=Object.assign(Error('Fixture planning checkpoint write denied.'),{code:'EACCES'}),f=fixture({checkpointError}),owner={},value=planningRequest(owner);let dispatches=0;
  await assert.rejects(f.continueLocalOutput(value,new AbortController().signal,undefined,async()=>{
    dispatches++;throw Object.assign(Error('Fixture planning length boundary.'),{code:'MODEL_OUTPUT_LIMIT',partialTurn:planningDraft()});
  }),error=>{
    assert.equal(error.code,'EACCES');assert.equal(error.partialTurn.content,'Unfinished planning draft.');assert.equal(error.partialTurn.thinking,'First planning diagnostic.');assert.equal(error.partialTurn.stats.outputTokens,10);assert.equal(error.partialTurn.toolCalls.length,0);return true;
  });
  assert.equal(dispatches,1);assert.equal(owner.planning.attempts,1);assert.equal(owner.planning.status,'failed');assert.equal(owner.planning.stats.outputTokens,10);assert.equal(f.observed.checkpoints.length,0);
});

test('planning context preflight refunds its attempt and preserves diagnostics without duplicating the discarded draft',async()=>{
  const f=fixture(),owner={},policy=deliberatePlanningPolicy(),value=planningRequest(owner,policy),signal=new AbortController().signal,snapshot=JSON.stringify(value.messages);let preflights=0,dispatches=0;
  const execute=async next=>{
    preflights++;
    if(preflights===2)throw Object.assign(Error('Fixture context preflight rejected this request.'),{code:'MODEL_CONTEXT_BUDGET',dispatched:false});
    dispatches++;assert.equal(next.think,dispatches===1);assert.equal(next.options.num_predict,dispatches===1?4096:1536);
    if(dispatches===1)throw Object.assign(Error('Fixture planning length boundary.'),{code:'MODEL_OUTPUT_LIMIT',partialTurn:planningDraft()});
    assert.ok(!JSON.stringify(next.messages).includes('Unfinished planning draft.'));assert.ok(!JSON.stringify(next.messages).includes('First planning diagnostic.'));assert.ok(!JSON.stringify(next.messages).includes('must-not-exist.txt'));
    return {content:'Fresh complete plan.',thinking:'Final planning diagnostic.',toolCalls:[],completed:true,stats:{inputTokens:5,outputTokens:3}};
  };
  await assert.rejects(f.continueLocalOutput(value,signal,undefined,execute),error=>{
    assert.equal(error.code,'MODEL_CONTEXT_BUDGET');assert.equal(error.dispatched,false);assert.equal(error.partialTurn,undefined,'Context recovery must not concatenate a rejected planning draft into the fresh plan.');return true;
  });
  assert.equal(dispatches,1);assert.equal(owner.planning.attempts,1);assert.equal(owner.planning.stats.outputTokens,10);
  assert.equal(owner.planning.policy,policy);assert.deepEqual(JSON.parse(JSON.stringify(owner.planning.attemptSettings)),[{attempt:1,mode:'deliberate',thinking:true,maxTokens:4096}]);
  const result=await f.continueLocalOutput(value,signal,undefined,execute);
  assert.equal(preflights,3);assert.equal(dispatches,2);assert.equal(owner.planning.attempts,2);assert.equal(owner.planning.status,'completed');assert.equal(owner.planning.recovered,true);
  assert.equal(result.content,'Fresh complete plan.');assert.equal(result.thinking,'First planning diagnostic.Final planning diagnostic.');assert.equal(result.stats.outputTokens,13);assert.equal(result.stats.inputTokens,25);assert.equal(result.toolCalls.length,0);assert.equal(f.observed.checkpoints.length,1);assert.equal(JSON.stringify(value.messages),snapshot);
  assert.equal(owner.planning.policy,policy);assert.deepEqual(JSON.parse(JSON.stringify(owner.planning.attemptSettings)),[{attempt:1,mode:'deliberate',thinking:true,maxTokens:4096},{attempt:2,mode:'finalization',thinking:false,maxTokens:1536}]);
});

test('context preflight before the first planning dispatch preserves deliberate mode and charges no model usage',async()=>{
 const f=fixture(),owner={},value=planningRequest(owner,deliberatePlanningPolicy()),signal=new AbortController().signal;let preflights=0;
 const execute=async next=>{
  preflights++;assert.equal(next.think,true);assert.equal(next.options.num_predict,4096);
  if(preflights===1)throw Object.assign(Error('Fixture preflight before any model dispatch.'),{code:'MODEL_CONTEXT_BUDGET',dispatched:false});
  return {content:'Complete fixture plan.',thinking:'',toolCalls:[],completed:true,stats:{inputTokens:5,outputTokens:3}};
 };
 await assert.rejects(f.continueLocalOutput(value,signal,undefined,execute),error=>error.code==='MODEL_CONTEXT_BUDGET');
 assert.equal(owner.planning.attempts,0);assert.equal(owner.planning.stats.outputTokens,0);
 const result=await f.continueLocalOutput(value,signal,undefined,execute);assert.equal(result.stats.outputTokens,3);assert.equal(owner.planning.attempts,1);assert.equal(owner.planning.recovered,false);assert.equal(owner.planning.contextResume,undefined);
});

test('a planning tool parser error uses the single fresh plain-text finalization attempt',async()=>{
  const f=fixture(),owner={},value=planningRequest(owner);let dispatches=0;
  const result=await f.continueLocalOutput(value,new AbortController().signal,undefined,async next=>{
    dispatches++;assert.equal(next.think,false);assert.equal(next.tools,undefined);assert.equal(next.options.num_predict,1536);
    if(dispatches===1)throw Object.assign(Error('Fixture tool-call XML parsing failed.'),{code:'MODEL_TOOL_CALL_PARSE',partialTurn:planningDraft()});
    assert.equal(next.messages.find(message=>message.role==='user').content,value.messages[0].content);assert.ok(!JSON.stringify(next.messages).includes('must-not-exist.txt'));
    return {content:'Inspect the source, implement the fix and run the relevant checks.',thinking:'',toolCalls:[],completed:true,stats:{outputTokens:3}};
  });
  assert.equal(dispatches,2);assert.equal(owner.planning.attempts,2);assert.equal(owner.planning.status,'completed');assert.equal(owner.planning.recovered,true);assert.equal(result.stats.outputTokens,13);assert.equal(result.toolCalls.length,0);
  assert.equal(f.observed.checkpoints.length,1);assert.equal(owner.planning.lastIssue.code,'MODEL_TOOL_CALL_PARSE');assert.equal(f.observed.checkpoints[0].partialTurn.toolCalls[0].function.name,'site_write');
});
