import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
function fixture(){
 const context=vm.createContext({adaptiveContextState:new WeakMap()});
 vm.runInContext(section('function selectAdaptiveContext(','function referenceIdenticalRead(')+section('function prepareLocalPerformance(','let activeInference ='),context);
 return context.prepareLocalPerformance;
}
function request(mode='adaptive',text='A short question.'){
 return {model:'fixture',messages:[{role:'user',content:text}],options:{temperature:0.4,think:true},_performancePolicy:{provider:'ollama',autoContext:mode!=='manual',contextMode:mode,contextPreference:mode,autoContextLimit:32768,contextLimit:262144,modelContextLimit:262144,contextLimitKnown:true}};
}
test('adaptive context fits small requests and grows beyond the hardware ceiling without altering evidence',()=>{
 const prepare=fixture(),small=request(),owner={};
 const result=prepare(small,owner);assert.equal(result.options.num_ctx,8192);assert.equal(result.messages,small.messages);assert.equal(owner.inferencePerformance.reservedOutputTokens,4096);
 assert.equal(result.options.num_predict,8192-owner.inferencePerformance.estimatedInputTokens-512);
 const large=request('adaptive','Required unique evidence. '.repeat(8500));large.tools=[{function:{name:'inspect',parameters:{type:'object'}}}];
 const before=JSON.stringify(large),grown=prepare(large,owner);assert.equal(grown.options.num_ctx,131072);assert.equal(grown.messages,large.messages);assert.equal(grown.tools,large.tools);assert.equal(JSON.stringify(large),before);
 assert.equal(owner.inferencePerformance.contextLimit,262144);assert.equal(grown.options.think,true);
});
test('explicit shorter generation settings remain unchanged; maximum and manual allocations gain no segment limit',()=>{
 const prepare=fixture(),r=request();r.options.num_predict=200;assert.equal(prepare(r,{}).options.num_predict,200);
 for(const mode of ['max','manual']){const fixed=request(mode);fixed.options.num_ctx=65536;fixed.options.num_predict=-1;assert.equal(prepare(fixed,{}).options.num_predict,-1);}
});
test('adaptive sizing counts images and output space and does not drop evidence to force a fit',()=>{
 const prepare=fixture(),r=request();r.messages[0].images=['a'.repeat(1000000)];
 r._performancePolicy.outputReserveTokens=8192;const owner={},result=prepare(r,owner);
 assert.equal(result.options.num_ctx,16384);assert.ok(owner.inferencePerformance.estimatedInputTokens>=2048);assert.ok(owner.inferencePerformance.estimatedInputTokens<2100);assert.equal(result.messages,r.messages);
 const enormous=request('adaptive','x'.repeat(800000));assert.throws(()=>prepare(enormous,owner),error=>error.code==='MODEL_CONTEXT_BUDGET'&&error.dispatched===false);assert.equal(enormous.messages[0].content.length,800000);assert.equal(owner.inferencePerformance.dispatched,false);
});
test('context shrink waits for repeated smaller requests and a continuation floor is respected',()=>{
 const prepare=fixture(),owner={};prepare(request('adaptive','x'.repeat(100000)),owner);assert.equal(owner.inferencePerformance.context,65536);
 prepare(request(),owner);assert.equal(owner.inferencePerformance.context,65536);
 prepare(request(),owner);assert.equal(owner.inferencePerformance.context,8192);
 const continued=request();continued._performancePolicy.contextFloor=32768;assert.equal(prepare(continued,owner).options.num_ctx,32768);
});
test('explicit maximum, numeric and legacy hardware choices retain their meaning; other providers remain managed',()=>{
 const prepare=fixture();assert.equal(prepare(request('max'),{}).options.num_ctx,262144);
 const manual=request('manual');manual.options.num_ctx=65536;assert.equal(prepare(manual,{}).options.num_ctx,65536);
 assert.throws(()=>prepare(request('auto','x'.repeat(105000)),{}),error=>error.code==='MODEL_CONTEXT_BUDGET');
 const other=request();other._performancePolicy.provider='lmstudio';const result=prepare(other,{});assert.deepEqual(result.options,other.options);assert.equal(result.messages,other.messages);
 const unknown=request();unknown._performancePolicy.modelContextLimit=null;unknown._performancePolicy.contextLimit=32768;const owner={};assert.equal(prepare(unknown,owner).options.num_ctx,8192);assert.equal(owner.inferencePerformance.contextLimit,32768);assert.equal(owner.inferencePerformance.contextFallback,'model-context-unavailable');
});
