import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {createLocalProvider} from '../tools/local-provider.mjs';
const entry={id:'qwen4',object:'model',owned_by:'basalt',status:{value:'loaded'},context_length:16384,architecture:{input_modalities:['text','image'],output_modalities:['text']},reasoning:{supported_efforts:['high','low','none'],default_effort:'high'}};
const event=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
async function fixture(t,{entries=[entry],stream,status=200}={}){
 const home=await mkdtemp(path.join(tmpdir(),'vanta-basalt-'));t.after(async()=>{assert.equal(path.dirname(home),path.resolve(tmpdir()));await rm(home,{recursive:true,force:true});});await mkdir(path.join(home,'data'));
 await writeFile(path.join(home,'data/basalt-provider.json'),JSON.stringify({version:1,enabled:true,baseUrl:'http://127.0.0.1:8080'}));
 const calls=[],requests=[];
 const provider=createLocalProvider({home,provider:'basalt',fetchImpl:async(url,options)=>{calls.push({url,options});assert.equal(new URL(url).pathname,'/v1/models');return new Response(JSON.stringify({object:'list',data:entries}),{status});},modelStream:async(url,body,signal)=>{requests.push({url,body,signal});return Object.assign(Readable.from(stream||[event({content:'Ready'},'stop')]),{statusCode:200});}});
 return {home,provider,calls,requests};
}
test('Basalt models retain runtime context, vision, reasoning and distinct local identity',async t=>{
 const f=await fixture(t),state=await f.provider.status();assert.equal(state.provider,'basalt');assert.equal(state.models[0].name,'basalt::qwen4');assert.equal(state.models[0].contextLength,16384);assert.equal(state.models[0].loaded,true);assert.deepEqual(state.models[0].capabilities,['completion','tools','vision','thinking']);assert.equal(await f.provider.resolveModel('lmstudio::qwen4'),null);
 assert.equal(f.calls[0].options.redirect,'error');
});
test('Basalt startup failures are shown and cannot be dispatched as ready models',async t=>{
 const f=await fixture(t,{entries:[{...entry,status:{value:'failed',error:'Model pack missing'}}]});assert.equal((await f.provider.status()).models[0].backendOnline,false);await assert.rejects(f.provider.chatTurn({model:'basalt::qwen4',messages:[]}),{code:'LOCAL_PROVIDER_MODEL_NOT_READY'});assert.equal(f.requests.length,0);
});
test('Basalt selection preserves local tool history and maps thinking without Ollama tuning',async t=>{
 const f=await fixture(t),target={};const result=await f.provider.chatTurn({model:'basalt::qwen4',think:false,messages:[{role:'assistant',content:'Read',tool_calls:[{id:'a',function:{name:'file_read',arguments:{path:'a'}}},{id:'b',function:{name:'file_read',arguments:{path:'b'}}}]},{role:'tool',tool_call_id:'b',content:'B'},{role:'tool',tool_call_id:'a',content:'A'}],tools:[{type:'function',function:{name:'file_read',parameters:{type:'object'}}}],options:{num_ctx:1048576,num_gpu:100,num_thread:32,repeat_penalty:1.1}},undefined,undefined,{preferenceTarget:target});
 const body=f.requests[0].body;assert.equal(body.model,'qwen4');assert.equal(body.reasoning_effort,'none');assert.equal(body.repetition_penalty,1.1);assert.equal(body.num_ctx,undefined);assert.equal(body.num_gpu,undefined);assert.equal(body.num_thread,undefined);assert.equal(body.max_tokens,undefined);assert.deepEqual(body.messages.slice(1).map(m=>m.tool_call_id),['b','a']);assert.equal(result.stats.provider,'basalt');assert.equal(target.inferenceProvider.local,true);
 await f.provider.chatTurn({model:'basalt::qwen4',think:true,messages:[]});assert.equal(f.requests.at(-1).body.reasoning_effort,'high');await assert.rejects(f.provider.chatTurn({model:'basalt::qwen4',think:'unsupported',messages:[]}),{code:'LOCAL_PROVIDER_REASONING'});
});
test('Basalt commits fragmented parallel calls only after a complete response',async t=>{
 const frames=[event({tool_calls:[{index:1,id:'second',function:{name:'read',arguments:'{"file":'}},{index:0,id:'first',function:{name:'read',arguments:'{"file":"a"}'}}]}),event({tool_calls:[{index:1,function:{arguments:'"b"}'}}]},'tool_calls')];
 const f=await fixture(t,{stream:frames});const result=await f.provider.chatTurn({model:'basalt::qwen4',messages:[]});assert.deepEqual(result.toolCalls.map(c=>c.id),['first','second']);assert.equal(JSON.parse(result.toolCalls[1].function.arguments).file,'b');
});
test('Basalt length-limited or incomplete responses never commit provisional tool calls',async t=>{
 for(const finish of ['length',null]){const f=await fixture(t,{stream:[event({tool_calls:[{index:0,id:'write',function:{name:'write_file',arguments:'{"path":"x"}'}}]},finish)]});await assert.rejects(f.provider.chatTurn({model:'basalt::qwen4',messages:[]}),e=>e.code===(finish?'MODEL_OUTPUT_LIMIT':'MODEL_STREAM_INCOMPLETE')&&e.partialTurn.provisionalToolCalls===true);}
});
test('Basalt settings stay separate from LM Studio and reject remote hosts',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.home,'data/local-provider.json'),'unchanged');await f.provider.saveConfig({enabled:false});assert.equal(await readFile(path.join(f.home,'data/local-provider.json'),'utf8'),'unchanged');await assert.rejects(f.provider.saveConfig({enabled:true,baseUrl:'https://remote.example'}),{code:'LOCAL_PROVIDER_CONFIG'});assert.equal(JSON.parse(await readFile(path.join(f.home,'data/basalt-provider.json'),'utf8')).enabled,false);
});
test('Basalt propagates cancellation and authentication failure without cloud fallback',async t=>{
 const f=await fixture(t,{status:401});assert.equal((await f.provider.status()).code,'LOCAL_PROVIDER_AUTH');assert.equal(f.calls.length,1);const controller=new AbortController();controller.abort();await assert.rejects(f.provider.chatTurn({model:'basalt::qwen4',messages:[]},controller.signal),{name:'AbortError'});assert.equal(f.requests.length,0);
});
