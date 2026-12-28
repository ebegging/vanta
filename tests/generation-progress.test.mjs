import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGenerationProgress} from '../tools/generation-progress.mjs';

test('counts received Unicode characters without retaining model content or claiming an ETA',()=>{
 let time=100000;const receipts=[],progress=createGenerationProgress({now:()=>time,publish:value=>receipts.push(value),intervalMs:1000000});
 try{
  assert.equal(progress.snapshot().status,'starting');
  progress.observe({message:{content:'Hi 👋',thinking:'PRIVATE_REASONING_SENTINEL',tool_calls:[{function:{name:'write',arguments:{content:'PRIVATE_ARGUMENT'}}}]}});
  const result=progress.snapshot();assert.equal(result.answerCharacters,4);assert.equal(result.reasoningCharacters,26);assert.equal(result.proposedToolCalls,1);assert.equal(result.outputChunks,1);assert.equal(result.etaSeconds,null);assert.equal(result.status,'receiving');assert.equal(receipts.length,1,'Publication is throttled');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|arguments|function|thinking/);
  time+=1000;progress.finish();assert.equal(receipts.length,2);assert.equal(receipts.at(-1).status,'completed');
 }finally{progress.finish();}
});

test('heartbeats do not reset output age, quiet does not claim a frozen model, and terminal state is immutable',()=>{
 let time=100000;const progress=createGenerationProgress({now:()=>time,intervalMs:1000000,quietMs:30000,longMs:60000});
 progress.observe({message:{content:'x'}});time+=31000;progress.observe({waiting:{status:'waiting'}});assert.equal(progress.snapshot().status,'waiting');assert.equal(progress.snapshot().idleMs,31000);assert.equal(progress.snapshot().outputChunks,1);
 time+=30000;assert.equal(progress.snapshot().longGeneration,true);progress.observe({message:{thinking:'x'}});assert.equal(progress.snapshot().status,'receiving');assert.equal(progress.snapshot().idleMs,0);
 progress.finish('stopped');const ended=progress.snapshot();time+=50000;progress.observe({message:{content:'must not count'}});progress.finish('completed');assert.equal(progress.snapshot().elapsedMs,ended.elapsedMs);assert.equal(progress.snapshot().answerCharacters,1);assert.equal(progress.snapshot().status,'stopped');assert.equal(progress.snapshot().longGeneration,false);
});

test('a failed telemetry observer cannot fail inference',()=>{
 const progress=createGenerationProgress({publish:()=>{throw Error('observer failure');}});assert.doesNotThrow(()=>{progress.observe({message:{content:'ok'}});progress.finish('failed');});assert.equal(progress.snapshot().status,'failed');
});

test('paused inference freezes receipts and active time while wall time remains explicit',()=>{
 let time=1000;const progress=createGenerationProgress({now:()=>time,intervalMs:1000000});
 try{
   time+=100;progress.observe({message:{content:'abc'}});progress.pause();const paused=progress.snapshot();
   time+=5000;progress.observe({message:{content:'late chunk'}});const later=progress.snapshot();
   assert.equal(later.status,'paused');assert.equal(later.answerCharacters,3);assert.equal(later.elapsedMs,paused.elapsedMs);assert.equal(later.idleMs,paused.idleMs);assert.equal(later.wallElapsedMs,5100);
   progress.resume();time+=100;progress.observe({message:{content:'d'}});assert.equal(progress.snapshot().elapsedMs,200);assert.equal(progress.snapshot().pausedMs,5000);assert.equal(progress.snapshot().answerCharacters,4);
 }finally{progress.finish();}
});
