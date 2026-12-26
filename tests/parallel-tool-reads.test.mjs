import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createParallelReadBatch} from '../tools/parallel-tool-reads.mjs';
const call=(name,file,id=file)=>({id,function:{name,arguments:{project:'fixture',file}}});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('independent mixed reads start together and retain request identity despite reverse completion',async()=>{
 const calls=[call('site_read','a'),call('site_grep','b')],both=deferred(),gates=calls.map(deferred),started=[],finished=[];
 const batch=createParallelReadBatch(calls,{execute:async item=>{const i=calls.indexOf(item);started.push(item.id);if(started.length===2)both.resolve();await gates[i].promise;return item.id;},onFinish:item=>finished.push(item.id)});
 const running=batch.start(calls[0]);await both.promise;assert.deepEqual(started,['a','b']);gates[1].resolve();await new Promise(setImmediate);gates[0].resolve();await running;
 assert.deepEqual(finished,['b','a']);const results=[];for(const item of calls)results.push(await batch.run(item,()=>assert.fail('Read was dispatched twice')));assert.deepEqual(results,['a','b']);
});
test('mutations, commands, browser actions and unknown tools remain barriers',async()=>{
 for(const name of ['site_write','site_patch','python_run','site_task','browser_automate','desktop_click','cloudflare_deploy','unknown']){
  const calls=[call('site_read','a'),call('site_read','b'),call(name,'state'),call('site_read','c')],events=[];let state='before';
  const execute=async item=>{events.push(item.id+':'+state);if(item.function.name===name)state='after';return state;};
  const batch=createParallelReadBatch(calls,{execute});for(const item of calls){await batch.start(item);await batch.run(item,()=>execute(item));}
  assert.deepEqual(events,['a:before','b:before','state:before','c:after']);
 }
});
test('same targets and unavailable tools are not prefetched',async()=>{
 const calls=[call('site_read','a','one'),call('site_grep','a','two'),call('site_read','b','denied'),call('site_read','c','last')];let executions=0;
 const batch=createParallelReadBatch(calls,{eligible:item=>item.id!=='denied',execute:async()=>{executions++;}});
 for(const item of calls){await batch.start(item);assert.equal(batch.has(item),false);}assert.equal(executions,0);
});
test('failed reads settle independently and do not erase successful siblings',async()=>{
 const calls=[call('site_read','a'),call('site_read','b')],failure=Error('Actual read failure'),batch=createParallelReadBatch(calls,{execute:async item=>{if(item.id==='a')throw failure;return 'actual content';}});
 await batch.start(calls[0]);await assert.rejects(batch.run(calls[0],()=>{}),error=>error===failure);assert.equal(await batch.run(calls[1],()=>{}),'actual content');
});
test('cancellation drains started reads and does not launch later mutations or observations',async()=>{
 const controller=new AbortController(),started=deferred(),gate=deferred(),calls=[call('site_read','a'),call('site_read','b'),call('site_write','state'),call('site_read','later')],events=[];
 const batch=createParallelReadBatch(calls,{signal:controller.signal,execute:async item=>{events.push(item.id);if(events.length===2)started.resolve();await gate.promise;if(item.id==='b')controller.signal.throwIfAborted();return 'completed read';}});
 const pending=batch.start(calls[0]);await started.promise;controller.abort();gate.resolve();await pending;
 assert.equal(await batch.run(calls[0],()=>{}),'completed read');await assert.rejects(batch.run(calls[1],()=>{}),{name:'AbortError'});
 await batch.start(calls[3]);assert.equal(batch.has(calls[3]),false);assert.deepEqual(events,['a','b']);
});
test('large batches use bounded waves and preserve every requested result',async()=>{
 const calls=Array.from({length:11},(_,i)=>call('site_read',String(i)));let active=0,peak=0,count=0;
 const batch=createParallelReadBatch(calls,{execute:async item=>{active++;peak=Math.max(peak,active);await new Promise(setImmediate);active--;count++;return item.id;}}),results=[];
 for(const item of calls){await batch.start(item);results.push(await batch.run(item,async()=>{count++;return item.id;}));}
 assert.equal(peak,4);assert.equal(active,0);assert.equal(count,11);assert.deepEqual(results,calls.map(item=>item.id));
});
