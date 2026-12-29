import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
const section=(start,end)=>{const at=source.indexOf(start);assert.ok(at>=0);const stop=source.indexOf(end,at);assert.ok(stop>at);return source.slice(at,stop);};
function fixture({httpError=false}={}){
 const observed={backend:0,speculative:0,requests:[],released:0,localLeases:[]};
 const context=vm.createContext({TextDecoder,Buffer,Number,Math,JSON,Error,adaptiveContextState:new WeakMap(),configuredLocalBackend:async()=>{observed.backend++;return null;},strataChatTurn:async()=>{throw Error('Unexpected alternate backend');},acquireInferenceSlot:async()=>()=>observed.released++,isOllamaCloudModel:()=>false,isAtomicDeepSeekModel:()=>false,speculative:{enabled:true},llamaChatTurn:async()=>{observed.speculative++;return {content:'legacy speculative route'};},ollamaBase:'http://local-ollama',localInferenceTransport:()=>({}),modelResponseError:async()=>Error('Actual Ollama error'),markOllamaToolParseError:error=>error,modelStream:async(url,request)=>{observed.requests.push({url,request});return {statusCode:httpError?500:200,async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({message:{content:'{"phase":"TEST"}'},done:true})+'\n');}};}});
 context.localOllamaTarget=()=>true;
 context.acquireLocalInference=async target=>{observed.localLeases.push({...target});return ()=>observed.released++;};
 vm.runInContext(section('function selectAdaptiveContext(', 'function referenceIdenticalRead(')+section('function prepareLocalPerformance(', 'let activeInference =')+section('async function localChatTurn(', 'function accumulateStats('),context);
 return {observed,execute:vm.runInContext('localChatTurn',context)};
}
const request=()=>({model:'qwen3.8:27b',messages:[{role:'user',content:'x'.repeat(24000)}],format:{type:'object'},options:{temperature:0.1},_performancePolicy:{mode:'auto',provider:'ollama',autoContext:true,contextLimit:32768}});
test('project planning pins selected Ollama model and JSON schema despite global speculative mode, with task-sized context',async()=>{
 const f=fixture(),value=request();const result=await f.execute(value,new AbortController().signal,undefined,null,{ollamaOnly:true});assert.equal(result.content,'{"phase":"TEST"}');assert.equal(f.observed.backend,0);assert.equal(f.observed.speculative,0);assert.equal(f.observed.released,1);assert.equal(f.observed.requests.length,1);const sent=f.observed.requests[0];assert.equal(sent.url,'http://local-ollama/api/chat');assert.equal(sent.request.model,value.model);assert.deepEqual(sent.request.format,value.format);assert.ok(sent.request.options.num_ctx>=16384);assert.equal(sent.request._performancePolicy,undefined);
 assert.deepEqual(f.observed.localLeases,[{provider:'ollama',model:value.model}]);
 await f.execute(request(),new AbortController().signal);assert.equal(f.observed.speculative,1,'Ordinary chats retain their selected speculative route');assert.equal(f.observed.released,2);
});
test('planner Ollama transport errors release its inference slot and never switch provider',async()=>{
 const f=fixture({httpError:true});await assert.rejects(f.execute(request(),new AbortController().signal,undefined,null,{ollamaOnly:true}),/Actual Ollama error/);assert.equal(f.observed.requests.length,1);assert.equal(f.observed.backend,0);assert.equal(f.observed.speculative,0);assert.equal(f.observed.released,1);
});
