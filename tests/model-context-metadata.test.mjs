import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
function fixture(){
 let now=Date.now(),digest='model-v1',response=async()=>({ok:true,text:async()=>JSON.stringify({model_info:{'general.architecture':'fixture','fixture.context_length':262144}})}),calls=0;
 const owners=new WeakMap(),context=vm.createContext({AbortSignal,Date:class extends Date{static now(){return now;}},ollamaBase:'http://fixture.invalid',isAtomicDeepSeekModel:()=>false,isOllamaCloudModel:()=>false,modelActivityContexts:owners,ollamaGet:async()=>({models:[{name:'fixture',digest}]}),fetch:async()=>{calls++;return response();}});
 vm.runInContext(section('const performanceModelTags=','async function refreshModelTuning(')+section('async function refreshMaximumContext(','async function chatTurn('),context);
 const api=vm.runInContext('({ensurePerformanceModelMetadata,knownPerformanceMetadata,refreshMaximumContext,rememberPerformanceModels})',context);
 return {...api,owners,get calls(){return calls;},advance:ms=>now+=ms,setDigest:value=>{digest=value;api.rememberPerformanceModels([{name:'fixture',digest}]);},respond:fn=>response=fn};
}
const request=()=>({model:'fixture',_preferenceTarget:{},_performancePolicy:{provider:'ollama',contextMode:'max',contextPreference:'max',autoContext:true,autoContextLimit:32768,contextLimit:32768,modelContextLimit:null}});

test('adaptive metadata refresh makes the model maximum available as a growth ceiling',async()=>{
 const f=fixture(),r=request();r._performancePolicy.contextMode='adaptive';r._performancePolicy.contextPreference='adaptive';
 const owner={model:'fixture',performance:{contextMode:'adaptive',contextLimit:32768}};f.owners.set(r,{owner});
 assert.equal(await f.refreshMaximumContext(r),true);assert.equal(owner.performance.contextLimit,262144);assert.equal(r._performancePolicy.contextLimit,262144);assert.equal(r._performancePolicy.contextPreference,'adaptive');
});

test('unavailable maximum metadata is refreshed during the task and updates its original performance snapshot',async()=>{
 const f=fixture(),r=request(),owner={model:'fixture',performance:{contextMode:'max',contextLimit:32768}};f.owners.set(r,{owner});
 f.respond(async()=>({ok:false,status:503}));await f.refreshMaximumContext(r);
 assert.equal(r._performancePolicy.contextLimit,32768);assert.equal(r._preferenceTarget.contextMetadata.error.code,'http_error');assert.equal(r._preferenceTarget.contextMetadata.error.httpStatus,503);
 await f.refreshMaximumContext(r);assert.equal(f.calls,1,'Negative metadata is briefly cached, not retried every tool turn');
 f.advance(5001);f.respond(async()=>({ok:true,text:async()=>'{"model_info":{"fixture.context_length":262144}}'}));
 assert.equal(await f.refreshMaximumContext(r),true);assert.equal(f.calls,2);assert.equal(r._performancePolicy.contextLimit,262144);assert.equal(owner.performance.contextLimit,262144);assert.equal(r._performancePolicy.contextFallback,null);assert.equal(r._preferenceTarget.contextMetadata.status,'known');
});

test('budget recovery can force one fresh lookup without waiting for a cached negative result',async()=>{
 const f=fixture(),r=request();f.respond(async()=>{throw Error('private runtime error details');});await f.refreshMaximumContext(r);
 f.respond(async()=>({ok:true,text:async()=>'{"model_info":{"fixture.context_length":131072}}'}));
 assert.equal(await f.refreshMaximumContext(r,undefined,{force:true}),true);assert.equal(r._performancePolicy.contextLimit,131072);assert.equal(f.calls,2);assert.doesNotMatch(JSON.stringify(r),/private runtime/);
});

test('validated maximum survives transient metadata failure only for the same known model digest',async()=>{
 const f=fixture();await f.ensurePerformanceModelMetadata('fixture');f.advance(300001);f.respond(async()=>{throw Error('connection closed');});
 const cached=await f.ensurePerformanceModelMetadata('fixture');assert.equal(cached.contextLimit,262144);assert.equal(cached.metadataStatus,'cached');assert.equal(cached.modelDigest,'model-v1');
 f.setDigest('model-v2');const replacement=await f.ensurePerformanceModelMetadata('fixture');assert.equal(replacement.contextLimit,null);assert.equal(replacement.metadataStatus,'unavailable');
 f.setDigest(null);await f.ensurePerformanceModelMetadata('fixture');assert.equal(f.knownPerformanceMetadata('fixture').contextLimit,null);
});

test('concurrent metadata reads coalesce and a changed digest invalidates in-flight results',async()=>{
 const f=fixture();let release;f.respond(()=>new Promise(resolve=>release=resolve));
 const one=f.ensurePerformanceModelMetadata('fixture');await new Promise(resolve=>setImmediate(resolve));const two=f.ensurePerformanceModelMetadata('fixture');
 f.setDigest('model-v2');release({ok:true,text:async()=>'{"model_info":{"fixture.context_length":262144}}'});
 const values=await Promise.all([one,two]);assert.equal(f.calls,1);assert.ok(values.every(value=>value.contextLimit===null&&value.metadataError.code==='model_changed'));assert.equal(f.knownPerformanceMetadata('fixture'),null);
});

test('invalid reported metadata retires a previous window and explicit auto/manual/provider choices stay unchanged',async()=>{
 const f=fixture();await f.ensurePerformanceModelMetadata('fixture');f.respond(async()=>({ok:true,text:async()=>'{"model_info":{"fixture.context_length":-1}}'}));await f.ensurePerformanceModelMetadata('fixture',{force:true});assert.equal(f.knownPerformanceMetadata('fixture').contextLimit,null);
 for(const change of [{contextMode:'auto'},{contextMode:'manual',autoContext:false},{provider:'lmstudio'},{provider:'ollama-cloud'}]){const r=request();Object.assign(r._performancePolicy,change);const before=JSON.stringify(r);assert.equal(await f.refreshMaximumContext(r),false);assert.equal(JSON.stringify(r),before);}
 const count=f.calls,controller=new AbortController();controller.abort();await assert.rejects(f.refreshMaximumContext(request(),controller.signal),{name:'AbortError'});assert.equal(f.calls,count);
});
