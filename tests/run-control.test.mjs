import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRunControl,bindRunControl,runCheckpoint,runPausableModel} from '../tools/run-control.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('pause waits at a checkpoint and resume retains the same execution without replay',async()=>{
 const control=createRunControl(),controller=new AbortController(),effects=[];
 bindRunControl(controller.signal,control);
 let release;const operation=new Promise(resolve=>release=resolve);
 const run=(async()=>{effects.push('first');await operation;await runCheckpoint(controller.signal);effects.push('second');})();
 assert.equal(control.pause().state,'pause_requested');
 await tick();assert.deepEqual(effects,['first']);assert.equal(control.snapshot().state,'pause_requested');
 release();await tick();assert.equal(control.snapshot().state,'paused');assert.deepEqual(effects,['first']);
 assert.equal(control.pause().state,'paused');control.resume();await run;assert.deepEqual(effects,['first','second']);
 control.finish();assert.throws(()=>control.pause(),/ended/);
});
test('cancellation wakes a paused checkpoint without running the next operation',async()=>{
 const control=createRunControl(),controller=new AbortController();bindRunControl(controller.signal,control);
 control.pause();const run=runCheckpoint(controller.signal);assert.equal(control.snapshot().state,'paused');
 controller.abort();await assert.rejects(run,{name:'AbortError'});control.finish();
});
test('resume can withdraw a pending pause and repeated cycles do not retain old waiters',async()=>{
 const control=createRunControl(),controller=new AbortController();bindRunControl(controller.signal,control);
 control.pause();control.resume();await runCheckpoint(controller.signal);
 for(let i=0;i<20;i++){control.pause({idle:true});const pending=runCheckpoint(controller.signal);control.resume();await pending;}
 assert.equal(control.snapshot().state,'running');
});

test('model pause aborts the attempt, retains partial output and resumes without replaying tool receipts',async()=>{
 const control=createRunControl(),controller=new AbortController();bindRunControl(controller.signal,control);
 const calls=[],receipts=[{role:'user',content:'Original task'},{role:'tool',content:'Existing completed tool receipt'}];let stopped=false,paused=0;
 const running=runPausableModel({request:{messages:receipts,think:true},signal:controller.signal,onPause:()=>paused++,execute:async(request,signal,receive)=>{
   calls.push(request);if(calls.length===1){receive({message:{content:'First portion.',thinking:'fixture diagnostic'}});await new Promise((_,reject)=>signal.addEventListener('abort',()=>{stopped=true;reject(signal.reason);},{once:true}));}
   return {content:' Remaining portion.',thinking:'',toolCalls:[],completed:true};
 }});
 await tick();control.pause();await tick();assert.equal(stopped,true);assert.equal(control.snapshot().state,'paused');assert.equal(calls.length,1);assert.equal(paused,1);
 control.resume();const result=await running;assert.equal(result.content,'First portion. Remaining portion.');assert.equal(result.thinking,'fixture diagnostic');assert.equal(calls.length,2);
 assert.deepEqual(calls[1].messages.slice(0,2),receipts);assert.ok(calls[1].messages.some(m=>m.role==='assistant'&&m.content==='First portion.'));assert.equal(calls[1].think,true);
 assert.ok(!calls[1].messages.some(m=>String(m.content).includes('fixture diagnostic')));
});

test('cancel while model paused retains partial output and never submits a continuation',async()=>{
 const control=createRunControl(),controller=new AbortController();bindRunControl(controller.signal,control);let calls=0;
 const running=runPausableModel({request:{messages:[]},signal:controller.signal,execute:async(_request,signal,receive)=>{calls++;receive({message:{content:'Saved partial'}});await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}});
 const rejected=assert.rejects(running,error=>error.name==='AbortError'&&error.partialTurn.content==='Saved partial');
 await tick();control.pause();await tick();assert.equal(control.snapshot().state,'paused');controller.abort();await rejected;assert.equal(calls,1);
});

test('completion racing with pause is retained and not requested a second time',async()=>{
 const control=createRunControl(),controller=new AbortController();bindRunControl(controller.signal,control);let calls=0;
 const running=runPausableModel({request:{messages:[]},signal:controller.signal,execute:async()=>{calls++;control.pause();return {content:'Already complete',completed:true,toolCalls:[{id:'ready'}]};}});
 await tick();assert.equal(control.snapshot().state,'paused');control.resume();const result=await running;assert.equal(result.content,'Already complete');assert.equal(result.toolCalls[0].id,'ready');assert.equal(calls,1);
});
