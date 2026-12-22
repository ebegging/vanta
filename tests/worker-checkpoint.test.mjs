import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createWorkerCheckpoint,clineOperation,toolSucceeded} from '../tools/integration-workers/coding/worker-checkpoint.mjs';
async function fixture(t,recovery){const root=await mkdtemp(path.join(os.tmpdir(),'vanta-worker-checkpoint-')),workspace=path.join(root,'workspace'),stateDir=path.join(root,'state');await mkdir(workspace);t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^vanta-worker-checkpoint-/);await rm(root,{recursive:true,force:true});});return {root,workspace,stateDir,input:{id:'fixture-job',workspace,stateDir,recovery}};}
test('checkpoint is durable before mutation starts and completion hashes actual written bytes',async t=>{
 const f=await fixture(t),events=[],journal=await createWorkerCheckpoint(f.input,e=>events.push(e));
 const id=await journal.begin('write',{path:'one.txt',text:'one'},{effect:'write',paths:['one.txt']});
 let saved=JSON.parse(await readFile(path.join(f.stateDir,'checkpoint.json')));assert.equal(saved.pending[0].operationId,id);assert.equal(saved.completed.length,0);
 await writeFile(path.join(f.workspace,'one.txt'),'one');await journal.complete(id);
 saved=JSON.parse(await readFile(path.join(f.stateDir,'checkpoint.json')));assert.equal(saved.pending.length,0);assert.equal(saved.completed[0].success,true);assert.equal(saved.files[0].size,3);assert.match(saved.files[0].sha256,/^[a-f0-9]{64}$/);assert.equal(events.at(-1).status,'completed');
});
test('failed mutations stay uncertain while failed reads can be retried',async t=>{
 const f=await fixture(t),journal=await createWorkerCheckpoint(f.input);const write=await journal.begin('write',{}, {effect:'write',paths:['missing.txt']});await journal.complete(write,{success:false});const read=await journal.begin('read',{}, {effect:'read'});await journal.complete(read,{success:false});assert.equal(journal.snapshot().pending.length,1);assert.equal(journal.snapshot().pending[0].status,'uncertain');assert.deepEqual(journal.snapshot().completed.map(item=>[item.operationId,item.status,item.success]),[[read,'failed',false]]);
});
test('resume carries receipts, refuses replay, and permits an unfinished read',async t=>{
 const f=await fixture(t),journal=await createWorkerCheckpoint(f.input);const args={path:'one.txt',text:'one'},id=await journal.begin('write',args,{effect:'write',paths:['one.txt']});await writeFile(path.join(f.workspace,'one.txt'),'one');await journal.complete(id);await journal.begin('read',{}, {effect:'read'});
 const checkpoint=journal.snapshot(),second=await createWorkerCheckpoint({...f.input,id:'next-job',stateDir:path.join(f.root,'second'),recovery:{checkpoint}});
 assert.equal(second.snapshot().completed.length,1);assert.equal(second.snapshot().pending.length,0);await assert.rejects(second.begin('write',args,{effect:'write',paths:['one.txt']}),/already completed/);assert.equal(await readFile(path.join(f.workspace,'one.txt'),'utf8'),'one');
});
test('path escapes fail before execution and unknown external sessions are durable',async t=>{
 const f=await fixture(t),journal=await createWorkerCheckpoint(f.input);await assert.rejects(journal.begin('write',{}, {effect:'write',paths:['../outside.txt']}),/leaves/);assert.equal(journal.snapshot().pending.length,0);
 await journal.external(false);let saved=JSON.parse(await readFile(path.join(f.stateDir,'checkpoint.json')));assert.equal(saved.externalExecution,true);assert.equal(saved.externalStopped,false);await journal.external(true);assert.equal(journal.snapshot().externalStopped,true);
});
test('parallel tool receipts serialize checkpoint writes without losing an operation',async t=>{
 const f=await fixture(t),journal=await createWorkerCheckpoint(f.input);const ids=await Promise.all(Array.from({length:10},(_,i)=>journal.begin('read',{i},{effect:'read'})));await Promise.all(ids.map(id=>journal.complete(id)));const saved=JSON.parse(await readFile(path.join(f.stateDir,'checkpoint.json')));assert.equal(saved.completed.length,10);assert.equal(new Set(saved.completed.map(item=>item.operationId)).size,10);assert.equal(saved.pending.length,0);
});
test('Cline SDK patch inputs capture every actual changed path and array failures stay failures',()=>{
 const patch='*** Begin Patch\n*** Update File: before.txt\n*** Move to: after.txt\n@@\n-old\n+new\n*** Add File: second.txt\n+two\n*** Delete File: removed.txt\n*** End Patch';
 for(const args of [patch,{input:patch},{patch}])assert.deepEqual(clineOperation('apply_patch',args),{effect:'write',paths:['before.txt','after.txt','second.txt','removed.txt']});
 assert.deepEqual(clineOperation('editor',{path:'one.txt',new_text:'one'}),{effect:'write',paths:['one.txt']});
 assert.equal(toolSucceeded([{query:'one',result:'ok',success:true},{query:'two',result:'',success:false,error:'exit 1'}]),false);
 assert.equal(toolSucceeded([{result:{isError:true},success:true}]),false);assert.equal(toolSucceeded([{result:'ok',success:true}]),true);
});
