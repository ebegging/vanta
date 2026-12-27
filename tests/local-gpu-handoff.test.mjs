import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import {createLocalGpuHandoff} from '../tools/local-gpu-handoff.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(t,options={}){
 const home=await mkdtemp(path.join(os.tmpdir(),'vanta-gpu-'));t.after(()=>rm(home,{recursive:true,force:true}));await mkdir(path.join(home,'data'));
 const endpoints={ollama:'http://127.0.0.1:11434',lmstudio:'http://127.0.0.1:1234',strata:'http://127.0.0.1:8898',basalt:'http://127.0.0.1:8080'};
 for(const [provider,file] of [['lmstudio','local-provider.json'],['basalt','basalt-provider.json']])await writeFile(path.join(home,'data',file),JSON.stringify({enabled:true,baseUrl:endpoints[provider]}));
 await writeFile(path.join(home,'data/local-backends.json'),JSON.stringify({backends:[{provider:'strata',enabled:true,baseUrl:endpoints.strata+'/v1'}]}));
 const loaded={ollama:['model-a','embed'],lmstudio:['lm-instance'],strata:['strata'],basalt:['basalt-model']},calls=[],offline=new Set(),fail=new Map();
 const fetchImpl=async(url,init)=>{
  const u=new URL(url),provider=Object.keys(endpoints).find(p=>endpoints[p]===u.origin),route=u.pathname;
  calls.push({provider,route,method:init.method,body:init.body?JSON.parse(init.body):null});
  if(offline.has(provider))throw Object.assign(new Error('fetch failed'),{cause:{code:'ECONNREFUSED'}});
  if(options.intercept){const r=await options.intercept({provider,route,init,loaded});if(r)return r;}
  if(fail.has(provider+route))return new Response(JSON.stringify({error:'private-response-body'}),{status:fail.get(provider+route)});
  let value;
  if(route==='/api/tags')value={models:[{name:'model-a'}]};
  else if(route==='/api/ps')value={models:loaded.ollama.map(name=>({name}))};
  else if(route==='/api/v1/models')value={models:[{key:'model-lm',loaded_instances:loaded.lmstudio.map(id=>({id}))}]};
  else if(route==='/health')value={loaded:loaded.strata.length>0,service:'strata'};
  else if(route==='/v1/models')value={data:[{id:provider+'-model',status:{value:loaded[provider].length?'loaded':'unloaded'}}]};
  else if(init.method==='POST'){
   const body=JSON.parse(init.body);assert.equal(init.redirect,'error');
   if(provider==='ollama'){assert.equal(route,'/api/generate');assert.equal(body.keep_alive,0);loaded.ollama=loaded.ollama.filter(x=>x!==body.model);}
   else if(provider==='lmstudio'){assert.equal(route,'/api/v1/models/unload');loaded.lmstudio=loaded.lmstudio.filter(x=>x!==body.instance_id);}
   else if(provider==='basalt'){assert.equal(route,'/v1/unload');loaded.basalt=loaded.basalt.filter(x=>x!==body.model);}
   else {assert.equal(route,'/unload');loaded.strata=[];}
   value={status:'unloaded'};
  }else throw Error('Unexpected lifecycle request: '+url);
  return Response.json(value);
 };
 const service=createLocalGpuHandoff({home,fetchImpl,pollMs:2,...options});return {home,service,loaded,calls,offline,fail};
}
test('native handoff verifies all other runtimes unloaded before granting the requested runtime',async t=>{
 const f=await fixture(t),release=await f.service.acquire({provider:'ollama',model:'model-a'});
 assert.deepEqual(f.loaded,{ollama:['model-a','embed'],lmstudio:[],strata:[],basalt:[]});assert.equal(f.service.status().active,1);
 assert.deepEqual(f.service.status().last.receipts.map(x=>x.status),['unloaded','unloaded','unloaded']);
 release();f.loaded.lmstudio=['lm-instance'];const second=await f.service.acquire({baseUrl:'http://127.0.0.1:1234/v1',model:'model-lm'});
 assert.deepEqual(f.loaded.ollama,[]);assert.deepEqual(f.loaded.lmstudio,['lm-instance']);assert.equal(f.service.status().last.target,'lmstudio');second();second();assert.equal(f.service.status().active,0);
});
test('switch waits for every active lease, retains same-model parallelism, and respects FIFO',async t=>{
 const f=await fixture(t,{capacity:2}),a=await f.service.acquire({provider:'ollama',model:'a'}),b=await f.service.acquire({provider:'ollama',model:'a'});let granted=false;
 const switchPromise=f.service.acquire({provider:'lmstudio',model:'b'}).then(release=>{granted=true;return release;});
 const later=f.service.acquire({provider:'ollama',model:'a'});await tick();assert.equal(granted,false);a();await tick();assert.equal(granted,false);b();const c=await switchPromise;assert.equal(f.service.status().active,1);c();(await later)();
});
test('cancelling a queued job never unloads the current runtime and never strands the queue',async t=>{
 const f=await fixture(t),release=await f.service.acquire({provider:'ollama'}),before=f.calls.length,controller=new AbortController();
 const queued=f.service.acquire({provider:'strata'},{signal:controller.signal});controller.abort();await assert.rejects(queued,{name:'AbortError'});assert.equal(f.calls.length,before);release();(await f.service.acquire({provider:'ollama'}))();assert.equal(f.service.status().queued,0);
});
test('unavailable destination preserves resident models; unavailable peers do not prevent inference',async t=>{
 const f=await fixture(t);f.offline.add('lmstudio');await assert.rejects(f.service.acquire({provider:'lmstudio'}),{code:'GPU_RUNTIME_OFFLINE'});assert.equal(f.calls.some(x=>x.method==='POST'),false);
 const release=await f.service.acquire({provider:'ollama'});assert.equal(f.service.status().last.receipts.find(x=>x.provider==='lmstudio').status,'offline');release();
});
test('failed unload blocks inference and preserves an honest diagnostic without response secrets',async t=>{
 const f=await fixture(t);f.fail.set('lmstudio/api/v1/models/unload',500);await assert.rejects(f.service.acquire({provider:'ollama'}),{code:'GPU_HANDOFF_HTTP'});
 assert.equal(f.service.status().active,0);assert.deepEqual(f.loaded.lmstudio,['lm-instance']);assert.ok(!JSON.stringify(f.service.status()).includes('private-response-body'));
 f.fail.clear();(await f.service.acquire({provider:'ollama'}))();
});
test('busy runtime waits for native completion and cannot be mislabeled unloaded',async t=>{
 let attempts=0;const events=[],f=await fixture(t,{intercept:({route})=>route==='/unload'&&attempts++<2?Response.json({status:'busy'},{status:409}):null});
 const release=await f.service.acquire({provider:'ollama'},{onEvent:e=>events.push(e)});assert.equal(attempts,3);assert.ok(events.some(e=>e.phase==='waiting'));assert.deepEqual(f.loaded.strata,[]);release();
});
test('an acknowledged unload without a changed resident inventory does not grant a lease',async t=>{
 const controller=new AbortController();let reads=0;const f=await fixture(t,{intercept:({route})=>{if(route==='/api/v1/models/unload')return Response.json({});if(route==='/api/v1/models'&&++reads===3)controller.abort();}});
 await assert.rejects(f.service.acquire({provider:'ollama'},{signal:controller.signal}),{name:'AbortError'});assert.equal(f.service.status().active,0);assert.deepEqual(f.loaded.lmstudio,['lm-instance']);
});
test('malformed runtime health and nonlocal destination cannot silently proceed',async t=>{
 const f=await fixture(t,{intercept:({route})=>route==='/health'?Response.json({status:'ok'}):null});await assert.rejects(f.service.acquire({provider:'ollama'}),{code:'GPU_HANDOFF_PROTOCOL'});
 await assert.rejects(f.service.acquire({baseUrl:'https://example.invalid/v1'}),{code:'GPU_HANDOFF_CONFIG'});assert.equal(f.service.status().active,0);
});
