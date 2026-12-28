import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRunControl,bindRunControl,runCheckpoint} from '../tools/run-control.mjs';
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
