import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,writeFile,readFile,rm} from 'node:fs/promises';
const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(import.meta.dirname),wait=ms=>new Promise(r=>setTimeout(r,ms));
test('actual Vanta server unloads the previous runtime before dispatching the next chat',async t=>{
 const parent=path.join(os.tmpdir(),'vanta-gpu-api');await mkdir(parent,{recursive:true});const root=await mkdtemp(path.join(parent,'case-')),home=path.join(root,'app');await mkdir(home);
 const packaged=process.env.VANTA_TEST_EXE;if(!packaged)for(const file of ['server.mjs','package.json','tools','public'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
 await mkdir(path.join(home,'data'));const state={ollama:false,lmstudio:false},events=[],errors=[];
 const servers=[];
 async function listen(provider){const server=http.createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};res.setHeader('content-type','application/json');
  const json=value=>res.end(JSON.stringify(value));
  if(provider==='ollama'){
   if(req.url==='/api/tags')return json({models:[{name:'fixture:local',size:100,capabilities:['completion']}]});
   if(req.url==='/api/show')return json({capabilities:['completion'],model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}});
   if(req.url==='/api/ps')return json({models:state.ollama?[{name:'fixture:local'}]:[]});
   if(req.url==='/api/generate'){assert.equal(body.keep_alive,0);events.push('unload-ollama');state.ollama=false;return json({done:true});}
   if(req.url==='/api/chat'){assert.equal(state.lmstudio,false,'LM Studio must be unloaded before Ollama dispatch');events.push('chat-ollama');state.ollama=true;res.setHeader('content-type','application/x-ndjson');return res.end(JSON.stringify({message:{role:'assistant',content:'HANDOFF_OK'},done:true,prompt_eval_count:1,eval_count:1})+'\n');}
  }else{
   if(req.url==='/api/v1/models')return json({models:[{type:'llm',key:'fixture-local',loaded_instances:state.lmstudio?[{id:'ephemeral-instance',config:{context_length:4096}}]:[],max_context_length:32768,capabilities:{trained_for_tool_use:false}}]});
   if(req.url==='/api/v1/models/unload'){assert.equal(body.instance_id,'ephemeral-instance');events.push('unload-lmstudio');state.lmstudio=false;return json({instance_id:body.instance_id});}
   if(req.url==='/v1/chat/completions'){assert.equal(state.ollama,false,'Ollama must be unloaded before LM Studio dispatch');assert.equal(body.model,'fixture-local');events.push('chat-lmstudio');state.lmstudio=true;res.setHeader('content-type','text/event-stream');return res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content:'HANDOFF_OK'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n');}
  }
  res.statusCode=404;json({error:'Unsupported fixture endpoint'});
 }catch(e){errors.push(e.message);res.statusCode=500;res.end('{}');}});await new Promise(r=>server.listen(0,'127.0.0.1',r));servers.push(server);return 'http://127.0.0.1:'+server.address().port;}
 const ollama=await listen('ollama'),lm=await listen('lmstudio');await writeFile(path.join(home,'data/local-provider.json'),JSON.stringify({enabled:true,baseUrl:lm}));
 const reservation=http.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));const base='http://127.0.0.1:'+port;
 const env={...process.env};for(const name of Object.keys(env))if(name.startsWith('VANTA_'))delete env[name];Object.assign(env,{VANTA_HOME:home,PORT:String(port),OLLAMA_BASE:ollama,OPEN_BROWSER:'0',OPENAI_API_KEY:''});
 if(!packaged)Object.assign(env,{VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath});
 const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
 const closed=new Promise(r=>child.once('close',r));
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){try{const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+instance.controlToken,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(3000)});}catch{}await Promise.race([closed,wait(4000)]);if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(r=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('close',r);killer.once('error',r);});else child.kill();await closed;}}
  for(const server of servers){server.closeAllConnections();await new Promise(r=>server.close(r));}assert.equal(path.dirname(root),parent);assert.match(path.basename(root),/^case-[\w]+$/);await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:150});
 });
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const text=await response.text();assert.ok(response.ok,text);return text;}
 const deadline=Date.now()+(packaged?120000:15000);for(;;){try{await api('/api/instance');break;}catch{assert.ok(child.exitCode===null&&Date.now()<deadline,logs);await wait(50);}}
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal(JSON.parse(await api('/api/instance')).buildId,process.env.VANTA_TEST_BUILD_ID);
 for(const model of ['fixture:local','lmstudio::fixture-local','fixture:local']){
  const session=JSON.parse(await api('/api/sessions',{model})).session;
  const result=await api('/api/sessions/'+session.id+'/messages',{content:'Reply with HANDOFF_OK.',model,agent:false,web:false,computer:false,run:false,cloudMode:'local',options:{num_ctx:4096,think:false}});
  const output=result.trim().split('\n').map(JSON.parse);assert.ok(output.some(e=>e.type==='done'),result);assert.ok(!output.some(e=>e.type==='error'),result);assert.match(result,/HANDOFF_OK/);
 }
 assert.deepEqual(errors,[]);assert.deepEqual(events,['chat-ollama','unload-ollama','chat-lmstudio','unload-lmstudio','chat-ollama']);
 const status=JSON.parse(await api('/api/status'));assert.equal(status.gpuHandoff.active,0);assert.equal(status.gpuHandoff.last.target,'ollama');assert.equal(status.gpuHandoff.last.receipts.find(r=>r.provider==='lmstudio').status,'unloaded');
});
