import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Readable} from 'node:stream';
import {createLocalProvider,validateLocalProviderConfig,localProviderMessages,isLocalProviderModel} from '../tools/local-provider.mjs';
const PNG=Buffer.from('89504e470d0a1a0a00000000','hex').toString('base64');
const JPEG=Buffer.from('ffd8ffe000000000','hex').toString('base64');
const native={models:[{type:'llm',key:'qwen/test',display_name:'Test model',max_context_length:32768,loaded_instances:[{id:'my-qwen',config:{context_length:4096}}],capabilities:{vision:true,trained_for_tool_use:true,reasoning:{allowed_options:['off','on'],default:'on'}}},{type:'embedding',key:'embed'}]};
const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const frame=value=>'data: '+JSON.stringify(value)+'\n\n';
const chunk=(delta,finish_reason=null)=>({choices:[{index:0,delta,finish_reason}]});
async function fixture(t,{fetchImpl,modelStream,config=true}={}){
 const home=await mkdtemp(path.join(os.tmpdir(),'vanta-local-provider-'));await mkdir(path.join(home,'data'));
 t.after(async()=>{assert.equal(path.dirname(home).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.match(path.basename(home),/^vanta-local-provider-/);await rm(home,{recursive:true,force:true,maxRetries:3});});
 if(config)await writeFile(path.join(home,'data/local-provider.json'),JSON.stringify({version:1,enabled:true,baseUrl:'http://127.0.0.1:1234'}));
 const calls=[];const provider=createLocalProvider({home,fetchImpl:async(url,options)=>{calls.push({url,options});return fetchImpl?fetchImpl(url,options):reply(native);},modelStream});return {home,provider,calls};
}
test('only numeric loopback endpoints are accepted and model IDs are unambiguous',()=>{
 for(const baseUrl of ['https://api.openai.com','http://example.com','http://localhost:1234','http://127.0.0.1:1234/a','http://user:password@127.0.0.1:1234','http://127.0.0.1:1234/?key=secret'])assert.throws(()=>validateLocalProviderConfig({enabled:true,baseUrl}),{code:'LOCAL_PROVIDER_CONFIG'});
 assert.equal(validateLocalProviderConfig({enabled:true,baseUrl:'http://[::1]:1234/v1'}).baseUrl,'http://[::1]:1234');assert.equal(isLocalProviderModel('lmstudio::qwen'),true);assert.equal(isLocalProviderModel('qwen3:14b'),false);
});
test('missing configuration remains unavailable without contacting any provider',async t=>{
 const f=await fixture(t,{config:false});const state=await f.provider.status();assert.equal(state.configured,false);assert.equal(state.online,false);assert.deepEqual(f.calls,[]);
});
test('native model metadata excludes embeddings and reports actual capabilities/loaded context',async t=>{
 const f=await fixture(t),state=await f.provider.status();assert.equal(state.online,true);assert.equal(state.models.length,1);assert.equal(state.models[0].name,'lmstudio::qwen/test');assert.equal(state.models[0].contextLength,4096);assert.deepEqual(state.models[0].capabilities,['completion','vision','tools','thinking']);assert.equal(state.models[0].loaded,true);assert.equal(f.calls[0].options.redirect,'error');
 assert.equal((await f.provider.resolveModel('lmstudio::my-qwen')).apiModel,'qwen/test');await assert.rejects(f.provider.resolveModel('lmstudio::absent'),{code:'LOCAL_PROVIDER_MODEL_MISSING'});
});
test('old-server fallback is explicit and does not invent vision or tool metadata',async t=>{
 const f=await fixture(t,{fetchImpl:async url=>url.endsWith('/api/v1/models')?reply({},404):reply({data:[{id:'old-model'}]})});const state=await f.provider.status();assert.equal(state.metadataSource,'openai-compatible');assert.equal(state.models[0].capabilitiesKnown,false);assert.deepEqual(state.models[0].capabilities,['completion']);
});
test('native model selection survives unload and old instance aliases resolve to the stable model',async t=>{
 let loaded=true;const f=await fixture(t,{fetchImpl:async()=>reply({models:[{...native.models[0],loaded_instances:loaded?native.models[0].loaded_instances:[]}]})});
 const before=await f.provider.status();loaded=false;const after=await f.provider.status({force:true});
 assert.equal(after.models[0].name,before.models[0].name);assert.equal(after.models[0].loaded,false);
 assert.equal((await f.provider.resolveModel('lmstudio::my-qwen')).apiModel,'qwen/test');
});
test('authentication and protocol errors are not hidden by fallback',async t=>{
 const f=await fixture(t,{fetchImpl:async()=>reply({error:'denied'},401)});const state=await f.provider.status();assert.equal(state.online,false);assert.equal(state.code,'LOCAL_PROVIDER_AUTH');assert.equal(f.calls.length,1);
});
test('settings persist without accepting injected token paths or arbitrary fields',async t=>{
 const f=await fixture(t,{config:false});const state=await f.provider.saveConfig({enabled:true,baseUrl:'http://127.0.0.1:1234/v1'});assert.equal(state.online,true);assert.equal(JSON.parse(await readFile(path.join(f.home,'data/local-provider.json'),'utf8')).baseUrl,'http://127.0.0.1:1234');
 await assert.rejects(f.provider.saveConfig({enabled:true,tokenFile:'C:/private'}),{code:'LOCAL_PROVIDER_CONFIG'});await f.provider.saveConfig({enabled:false});const calls=f.calls.length;assert.equal((await f.provider.status()).enabled,false);assert.equal(f.calls.length,calls);
});
test('message conversion preserves parallel tool IDs, repeated names, images and assistant text',()=>{
 const messages=localProviderMessages([{role:'user',content:'Look',images:[JPEG]},{role:'assistant',content:'Checking',tool_calls:[{function:{name:'read',arguments:{file:'a'}}},{function:{name:'read',arguments:{file:'b'}}}]},{role:'tool',tool_name:'read',content:'A',images:[PNG]},{role:'tool',tool_name:'read',content:'B'}]);
 assert.match(messages[0].content[1].image_url.url,/^data:image\/jpeg/);assert.equal(messages[1].content,'Checking');assert.equal(messages[2].tool_call_id,messages[1].tool_calls[0].id);assert.equal(messages[3].tool_call_id,messages[1].tool_calls[1].id);assert.equal(messages[4].role,'user');assert.match(messages[4].content[1].image_url.url,/^data:image\/png/);
 assert.throws(()=>localProviderMessages([{role:'tool',tool_call_id:'absent',content:'bad'}]),{code:'LOCAL_PROVIDER_TOOL_HISTORY'});assert.throws(()=>localProviderMessages([{role:'user',content:'bad',images:['https://example.com/image.png']}]),{code:'LOCAL_PROVIDER_IMAGE'});
});
test('SSE fragmented UTF-8 and tool arguments produce a verified complete compatible turn',async t=>{
 let sent,signalSeen,optionsSeen;const stream=frame(chunk({content:'Héllo'}))+frame(chunk({reasoning_content:'provider reasoning'}))+frame(chunk({tool_calls:[{index:0,id:'call1',function:{name:'file_',arguments:'{"file":'}}]}))+frame(chunk({tool_calls:[{index:0,function:{name:'read',arguments:'"a.js"}'}}]},'tool_calls'))+frame({usage:{prompt_tokens:20,completion_tokens:12}})+'data: [DONE]\n\n';const bytes=Buffer.from(stream);
 const f=await fixture(t,{modelStream:async(url,body,signal,headers,method,options)=>{sent={url,body,headers,method};signalSeen=signal;optionsSeen=options;return Object.assign(Readable.from([...bytes].map(byte=>Buffer.from([byte]))),{statusCode:200});}});
 const controller=new AbortController(),parts=[],preferenceTarget={};let captured;
 const turn=await f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[{role:'user',content:'Hi'}],tools:[{type:'function',function:{name:'file_read'}}],options:{num_ctx:4096,num_gpu:99,temperature:.4},_teamPlanning:true},controller.signal,part=>parts.push(part),{preferenceTarget,transportOptions:{local:true,backend:'LM Studio'},onRequest:body=>captured=body});
 assert.equal(sent.url,'http://127.0.0.1:1234/v1/chat/completions');assert.equal(sent.body.model,'qwen/test');assert.equal(sent.body.max_tokens,1536);assert.equal(sent.body.options,undefined);assert.equal(sent.body.num_gpu,undefined);assert.equal(sent.body.reasoning_effort,undefined);assert.equal(captured,sent.body);assert.equal(signalSeen,controller.signal);assert.equal(optionsSeen.local,true);assert.equal(turn.content,'Héllo');assert.equal(turn.completed,true);assert.equal(turn.toolCalls[0].function.arguments,'{"file":"a.js"}');assert.equal(turn.toolCalls[0].function.name,'file_read');assert.equal(turn.stats.outputTokens,12);assert.equal(parts.at(-1).done,true);assert.equal(preferenceTarget.inferenceProvider.local,true);
});
test('normal completion has no arbitrary output ceiling and retains reported usage',async t=>{
 let body;const f=await fixture(t,{modelStream:async(_,input)=>{body=input;return Object.assign(Readable.from([frame(chunk({content:'OK'},'stop'))+frame({usage:{prompt_tokens:1,completion_tokens:2}})]),{statusCode:200});}});
 const result=await f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[],options:{num_predict:-1}});assert.equal(body.max_tokens,undefined);assert.equal(result.stats.inputTokens,1);assert.equal(result.content,'OK');
});
test('output limit and incomplete streams retain partial text and never complete tool calls',async t=>{
 let mode='length';const f=await fixture(t,{modelStream:async()=>Object.assign(Readable.from([frame(chunk({content:'partial'},mode==='length'?'length':null))+'data: [DONE]\n\n']),{statusCode:200})});
 await assert.rejects(f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]}),error=>error.code==='MODEL_OUTPUT_LIMIT'&&error.partialTurn.content==='partial');mode='incomplete';await assert.rejects(f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]}),{code:'MODEL_STREAM_INCOMPLETE'});
});
test('malformed SSE and invalid tool argument JSON fail with recoverable partial evidence',async t=>{
 let raw='data: {invalid\n\n';const f=await fixture(t,{modelStream:async()=>Object.assign(Readable.from([raw]),{statusCode:200})});await assert.rejects(f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]}),{code:'MODEL_STREAM_INVALID'});
 raw=frame(chunk({tool_calls:[{index:0,id:'call',function:{name:'read',arguments:'{'}}]},'tool_calls'));await assert.rejects(f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]}),error=>error.code==='MODEL_TOOL_PARSE'&&error.partialTurn.provisionalToolCalls===true);
});
test('abort prevents inference and in-flight abort preserves partial evidence',async t=>{
 const controller=new AbortController();controller.abort();const f=await fixture(t);await assert.rejects(f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]},controller.signal),error=>error.name==='AbortError');assert.equal(f.calls.length,0);
 const active=new AbortController(),g=await fixture(t,{modelStream:async()=>Object.assign(Readable.from([frame(chunk({content:'started'})),frame(chunk({},'stop'))]),{statusCode:200})});await assert.rejects(g.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]},active.signal,part=>{if(part.message?.content)active.abort();}),error=>error.name==='AbortError'&&error.partialTurn.content==='started');
});
test('optional bearer token stays in transport and is redacted from returned server errors',async t=>{
 let headers;const f=await fixture(t,{modelStream:async(_,body,signal,auth)=>{headers=auth;return Object.assign(Readable.from(['{"error":"private-test-token"}']),{statusCode:401});}});const tokenFile=path.join(f.home,'token');await writeFile(tokenFile,'private-test-token');await writeFile(path.join(f.home,'data/local-provider.json'),JSON.stringify({version:1,enabled:true,baseUrl:'http://127.0.0.1:1234',tokenFile}));
 await assert.rejects(f.provider.chatTurn({model:'lmstudio::my-qwen',messages:[]}),error=>error.code==='LOCAL_PROVIDER_AUTH'&&!error.message.includes('private-test-token'));assert.equal(headers.Authorization,'Bearer private-test-token');assert.ok(!JSON.stringify(await f.provider.status()).includes('private-test-token'));
});
