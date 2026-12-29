import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {startOllamaCompatibleBridge} from '../tools/ollama-compatible-bridge.mjs';
const model='fixture:4b';
const message={role:'assistant',content:'Exact local answer.'};
test('bridge classifies bounded cloud markers before probing and permits local cloud namespaces',async()=>{
 let probes=0;const fetchImpl=async()=>{probes++;return new Response(JSON.stringify({version:'0.40.25'}),{headers:{'content-type':'application/json'}});},baseUrl='http://127.0.0.1:11434/v1';
 for(const model of ['model-cloud','model:cloud','model:cloud-q4'])await assert.rejects(startOllamaCompatibleBridge({baseUrl,model,fetchImpl}),/installed local model/);
 assert.equal(probes,0);
 for(const model of ['cloudberry:7b','cloud-lab/local:latest']){const bridge=await startOllamaCompatibleBridge({baseUrl,model,fetchImpl});try{assert.ok(bridge);}finally{await bridge?.close();}}
 assert.equal(probes,2);
});
async function fixture(t,options={}){
 const captured=[];let handler=options.handler;
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/api/version'){res.writeHead(options.probeStatus||200,options.probeHeaders||{'content-type':'application/json'});res.end(JSON.stringify(options.probeBody??{version:'0.40.25'}));return;}
  assert.equal(req.url,'/api/chat');let raw='';for await(const chunk of req)raw+=chunk;captured.push(JSON.parse(raw));
  if(handler)return handler(req,res,captured.at(-1));
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({message,done:true,done_reason:'stop',prompt_eval_count:12,eval_count:5}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
 const bridge=await startOllamaCompatibleBridge({baseUrl,model,...options.bridgeOptions});
 t.after(async()=>{await bridge?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const request=(body={},extra={})=>fetch(bridge.baseUrl+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+bridge.apiKey,...extra.headers},body:JSON.stringify({model,messages:[{role:'user',content:'Say the exact answer.'}],...body}),signal:extra.signal});
 return {bridge,request,captured,baseUrl,setHandler:value=>handler=value};
}
test('requires literal local endpoints and positive native Ollama identification',async t=>{
 for(const baseUrl of ['https://example.com/v1','http://localhost:11434/v1','http://127.0.0.1/v1?other=x'])await assert.rejects(startOllamaCompatibleBridge({baseUrl,model}));
 assert.equal((await fixture(t,{probeStatus:404})).bridge,null);
 assert.equal((await fixture(t,{probeBody:{service:'LM Studio'}})).bridge,null);
});
test('loopback bridge authenticates, pins one model and sends per-request context',async t=>{
 const f=await fixture(t);assert.match(f.bridge.apiKey,/^[a-f0-9]{64}$/);
 assert.equal((await f.request({}, {headers:{authorization:'Bearer wrong'}})).status,401);
 assert.equal((await f.request({model:'other:cloud'})).status,400);assert.equal(f.captured.length,0);
 const response=await f.request(),result=await response.json();assert.equal(response.status,200);assert.equal(result.choices[0].message.content,message.content);assert.equal(result.choices[0].finish_reason,'stop');assert.deepEqual(result.usage,{prompt_tokens:12,completion_tokens:5,total_tokens:17});assert.equal(f.captured[0].options.num_ctx,16384);
 const models=await fetch(f.bridge.baseUrl+'/models',{headers:{authorization:'Bearer '+f.bridge.apiKey}}).then(r=>r.json());assert.deepEqual(models.data.map(x=>x.id),[model]);
});
test('tool calls, result IDs, inline images and Bionic thinking setting survive native conversion',async t=>{
 const f=await fixture(t);const response=await f.request({chat_template_kwargs:{enable_thinking:false},max_tokens:123,temperature:0.2,messages:[{role:'developer',content:'Follow the task.'},{role:'user',content:[{type:'text',text:'Unicode café 🦉'},{type:'image_url',image_url:{url:'data:image/png;base64,YWJj'}}]},{role:'assistant',content:null,tool_calls:[{id:'call-old',type:'function',function:{name:'editor',arguments:'{"path":"a.js"}'}}]},{role:'tool',tool_call_id:'call-old',content:'written'}],tools:[{type:'function',function:{name:'editor',parameters:{type:'object'}}}]});assert.equal(response.status,200);const native=f.captured[0];assert.equal(native.think,false);assert.equal(native.options.num_predict,123);assert.equal(native.messages[0].role,'system');assert.equal(native.messages[1].content,'Unicode café 🦉');assert.deepEqual(native.messages[1].images,['YWJj']);assert.deepEqual(native.messages[2].tool_calls[0].function.arguments,{path:'a.js'});assert.equal(native.messages[3].tool_call_id,'call-old');assert.equal(native.messages[3].tool_name,'editor');
});
test('nonstream native function calls return valid OpenAI argument JSON and tool finish reason',async t=>{
 const f=await fixture(t,{handler:(req,res)=>res.end(JSON.stringify({message:{role:'assistant',content:'',tool_calls:[{function:{name:'editor',arguments:{path:'a.js',text:'ok'}}}]},done:true,done_reason:'stop'}))});
 const result=await f.request().then(r=>r.json()),choice=result.choices[0];assert.equal(choice.finish_reason,'tool_calls');assert.deepEqual(JSON.parse(choice.message.tool_calls[0].function.arguments),{path:'a.js',text:'ok'});assert.match(choice.message.tool_calls[0].id,/^call_/);
});
test('streamed native chunks become SSE with text, tools, usage and a confirmed end',async t=>{
 const parts=[{message:{thinking:'fixture reasoning',content:''},done:false},{message:{content:'Writing. '},done:false},{message:{tool_calls:[{function:{index:0,name:'editor',arguments:{path:'main.js'}}}]},done:false},{message:{content:''},done:true,done_reason:'stop',prompt_eval_count:9,eval_count:4}];
 const f=await fixture(t,{handler:(req,res)=>{res.writeHead(200,{'content-type':'application/x-ndjson'});const text=parts.map(p=>JSON.stringify(p)).join('\n')+'\n';res.write(text.slice(0,25));res.end(text.slice(25));}});
 const response=await f.request({stream:true}),text=await response.text(),events=text.split('\n').filter(line=>line.startsWith('data: ')&&line!=='data: [DONE]').map(line=>JSON.parse(line.slice(6)));assert.match(response.headers.get('content-type'),/event-stream/);assert.equal(events[0].choices[0].delta.role,'assistant');assert.ok(events.some(e=>e.choices[0].delta.content==='Writing. '));assert.equal(events.find(e=>e.choices[0].delta.tool_calls).choices[0].delta.tool_calls[0].index,0);assert.equal(events.at(-1).choices[0].finish_reason,'tool_calls');assert.deepEqual(events.at(-1).usage,{prompt_tokens:9,completion_tokens:4,total_tokens:13});assert.ok(text.endsWith('data: [DONE]\n\n'));
});
test('native HTTP failures and incomplete streams are never converted into successful completion',async t=>{
 const f=await fixture(t,{handler:(req,res)=>{res.writeHead(400);res.end(JSON.stringify({error:'The actual prompt exceeds context.'}));}});let response=await f.request();assert.equal(response.status,400);assert.match((await response.json()).error.message,/actual prompt/);
 f.setHandler((req,res)=>res.end(JSON.stringify({message:{content:'Partial'},done:false})+'\n'));response=await f.request({stream:true});const text=await response.text();assert.match(text,/ended without a completed response/);assert.equal(text.includes('"finish_reason":"stop"'),false);
});
test('unknown remote image and forced tool selection fail explicitly before inference',async t=>{
 const f=await fixture(t);assert.equal((await f.request({tool_choice:'required'})).status,400);assert.equal((await f.request({messages:[{role:'user',content:[{type:'image_url',image_url:{url:'https://example.com/image.png'}}]}]})).status,400);assert.equal(f.captured.length,0);
});
test('closing the job bridge aborts its active native request and rejects new connections',async t=>{
 let begun,closed;const began=new Promise(resolve=>begun=resolve),disconnected=new Promise(resolve=>closed=resolve);
 const f=await fixture(t,{handler:(req,res)=>{res.once('close',closed);begun();}});const pending=f.request().catch(error=>error);await began;await f.bridge.close();await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(Error('Native request remained active')),2000))]);assert.ok(await pending instanceof Error);await assert.rejects(f.request());
});
test('native redirects are rejected rather than contacting a different service',async t=>{
 const f=await fixture(t,{handler:(req,res)=>{res.writeHead(302,{location:'http://127.0.0.1:1/elsewhere'});res.end();}});const response=await f.request();assert.equal(response.status,502);assert.ok((await response.json()).error.message);
});
