import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createJsonSnapshotStore} from '../tools/json-snapshot-store.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('overlapping saves serialize once and acknowledge only the completed full write',async()=>{
 const gate=deferred(),writes=[];let snapshots=0,state={events:[],error:'Keep failure evidence',nested:{text:'line one\nline two',unicode:'é'}};
 const writer=createJsonSnapshotStore({filename:'fixture.json',snapshot:()=>{snapshots++;return state;},replace:async(file,text)=>{writes.push(text);await gate.promise;}});
 const saves=[];for(let i=0;i<100;i++){state.events.push(i);saves.push(writer.save());}
 let acknowledged=false;void Promise.all(saves).then(()=>acknowledged=true);
 await tick();assert.equal(snapshots,1);assert.equal(writes.length,1);assert.equal(acknowledged,false);
 assert.deepEqual(JSON.parse(writes[0]),state);assert.equal(writes[0],JSON.stringify(state));
 gate.resolve();await Promise.all(saves);await writer.flush();assert.equal(acknowledged,true);
});

test('changes during a write form one later batch; flush waits for that batch',async()=>{
 const gates=[deferred(),deferred()],writes=[];const state={version:1};
 const writer=createJsonSnapshotStore({filename:'fixture.json',snapshot:()=>state,replace:async(file,text)=>{const index=writes.length;writes.push(text);await gates[index].promise;}});
 const first=writer.save();await tick();state.version=2;const second=writer.save();state.version=3;const third=writer.save();
 let flushed=false;const flushing=writer.flush().then(()=>flushed=true);
 gates[0].resolve();await first;await tick();assert.equal(flushed,false);assert.deepEqual(writes.map(JSON.parse),[{version:1},{version:3}]);
 gates[1].resolve();await Promise.all([second,third,flushing]);assert.equal(flushed,true);
});

test('serialization and disk errors remain failures; a later complete save can recover',async()=>{
 let state={self:null},failDisk=false,written=null;state.self=state;
 const writer=createJsonSnapshotStore({filename:'fixture.json',snapshot:()=>state,replace:async(file,text)=>{if(failDisk)throw Error('disk unavailable');written=text;}});
 await assert.rejects(writer.save(),/circular/i);await assert.rejects(writer.flush(),/circular/i);assert.equal(written,null);
 state={correct:true};failDisk=true;await assert.rejects(writer.save(),/disk unavailable/);await assert.rejects(writer.flush(),/disk unavailable/);
 failDisk=false;await writer.save();await writer.flush();assert.deepEqual(JSON.parse(written),state);
});

test('a failed batch does not falsely acknowledge pending saves or poison later writes',async()=>{
 const gate=deferred();let count=0,state={value:1},saved;
 const writer=createJsonSnapshotStore({filename:'fixture.json',snapshot:()=>state,replace:async(file,text)=>{if(count++===0){await gate.promise;throw Error('first batch failed');}saved=text;}});
 const failed=assert.rejects(writer.save(),/first batch failed/);await tick();state.value=2;const next=writer.save(),flush=writer.flush();
 gate.resolve();await Promise.all([failed,next,flush]);assert.equal(JSON.parse(saved).value,2);assert.equal(count,2);
});

test('atomic replacement round-trips every field and preserves original on replacement failure',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'vanta-json-store-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-json-store-/);await rm(root,{recursive:true,force:true});});
 const filename=path.join(root,'data','store.json');let state={tasks:[{status:'failed',error:'Actual diagnostic',receipt:{executed:false}}],settings:{keep:true},text:'\u0000\n你好'};
 const writer=createJsonSnapshotStore({filename,snapshot:()=>state});await writer.save();assert.deepEqual(JSON.parse(await readFile(filename,'utf8')),state);
 const before=await readFile(filename,'utf8');state={changed:true};
 const failure=Object.assign(Error('replacement failed'),{code:'EIO'});
 t.mock.method(fs,'rename',async()=>{throw failure;});
 await assert.rejects(writer.save(),error=>error===failure);await assert.rejects(writer.flush(),error=>error===failure);assert.equal(await readFile(filename,'utf8'),before);
 assert.deepEqual(await fs.readdir(path.dirname(filename)),['store.json']);
});

test('separate stores targeting one file do not share a temporary filename',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'vanta-json-store-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-json-store-/);await rm(root,{recursive:true,force:true});});
 const filename=path.join(root,'store.json'),values=Array.from({length:12},(_,i)=>({i,text:'complete snapshot '.repeat(500)}));
 const writers=values.map(value=>createJsonSnapshotStore({filename,snapshot:()=>value}));
 await Promise.all(writers.map(writer=>writer.save()));
 const saved=JSON.parse(await readFile(filename,'utf8'));assert.deepEqual(saved,values[saved.i]);assert.deepEqual(await fs.readdir(root),['store.json']);
});

test('independent stores do not mix snapshots or hide a failed flush',async()=>{
 const a=createJsonSnapshotStore({filename:'a',snapshot:()=>({a:1}),replace:async()=>{throw Error('a failed');}}),saved=[];
 const b=createJsonSnapshotStore({filename:'b',snapshot:()=>({b:2}),replace:async(file,text)=>saved.push([file,text])});
 await Promise.all([assert.rejects(a.save(),/a failed/),b.save()]);await assert.rejects(a.flush(),/a failed/);await b.flush();assert.deepEqual(saved,[['b','{"b":2}']]);
});

const server=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
function startupFixture(tasks,{missing=false}={}){
 let saves=0;
 const context=vm.createContext({TEAM_FILE:'teams',TEAM_MEMORY_FILE:'memory',teamStore:{tasks:[]},agentMemory:{projects:{}},console,
  readFile:async file=>{if(missing&&file==='teams')throw Object.assign(Error('missing'),{code:'ENOENT'});return JSON.stringify(file==='teams'?{tasks}:{projects:{}});},
  teamPollResponse:{invalidate(){}},preferenceContexts:{prepare:async()=>false},teamPreferenceOwners:()=>[],runOutcome:()=>({title:'Interrupted',reason:'Process stopped'}),finishTeamControl:()=>{},
  saveTeams:async()=>{saves++;},auditHistoricalTeamCompletion:task=>{if(task.status==='completed'&&!task.completionAuditVersion)task.completionAuditVersion=1;}});
 vm.runInContext(server.slice(server.indexOf('async function loadTeamFiles()'),server.indexOf('function saveTeams()')),context);
 return {context,load:()=>context.loadTeamFiles(),saves:()=>saves};
}
test('startup leaves unchanged saved team history untouched',async()=>{
 const fixture=startupFixture([{status:'completed',completionAuditVersion:1},{status:'failed',error:'Preserve actual error'}]);
 await fixture.load();assert.equal(fixture.saves(),0);assert.equal(fixture.context.teamStore.tasks[1].error,'Preserve actual error');
});
test('startup persists interrupted work, rebuild failures and completion-audit migrations',async()=>{
 const fixture=startupFixture([{status:'running'},{status:'failed',update:{state:'rebuilding'}},{status:'completed'}]);
 await fixture.load();assert.equal(fixture.saves(),1);
 const [interrupted,rebuild,audited]=fixture.context.teamStore.tasks;
 assert.equal(interrupted.status,'interrupted');assert.equal(interrupted.events.length,1);assert.equal(rebuild.update.state,'failed');assert.equal(audited.completionAuditVersion,1);
});
test('startup initializes a missing team store',async()=>{
 const fixture=startupFixture([],{missing:true});await fixture.load();assert.equal(fixture.saves(),1);
});

test('progress saves coalesce and a terminal save persists immediately',async()=>{
 const writes=[],state={status:'running',events:[]};const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>state,replace:async(_,text)=>writes.push(JSON.parse(text))});
 for(let i=0;i<50;i++){state.events.push(i);writer.saveDeferred(1000);}
 await tick();assert.equal(writes.length,0);state.status='cancelled';await writer.save();await writer.flush();assert.equal(writes.length,1);assert.equal(writes[0].status,'cancelled');assert.equal(writes[0].events.length,50);
});
test('flush drains deferred progress and reports persistence failure',async()=>{
 const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>({value:1}),replace:async()=>{throw Error('storage failed');}});
 writer.saveDeferred(1000);await assert.rejects(writer.flush(),/storage failed/);await assert.rejects(writer.flush(),/storage failed/);
});
test('preparation precedes durable snapshot and preserves later mutations',async()=>{
 const gate=deferred(),state={value:1},writes=[];let prepared=0;
 const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>state,prepare:async()=>{prepared++;await gate.promise;},replace:async(_,text)=>writes.push(JSON.parse(text))});
 const first=writer.save();await tick();state.value=2;const next=writer.save();gate.resolve();await Promise.all([first,next,writer.flush()]);assert.equal(prepared,1);assert.equal(writes.length,1);assert.equal(writes.at(-1).value,2);
});

test('progress received during preparation joins its snapshot without a redundant timer write',async()=>{
 const gate=deferred(),state={events:[]},writes=[];
 const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>state,prepare:()=>gate.promise,replace:async(_,text)=>writes.push(JSON.parse(text))});
 const saving=writer.save();await tick();state.events.push('latest progress');writer.saveDeferred(10);
 gate.resolve();await saving;await new Promise(resolve=>setTimeout(resolve,30));await writer.flush();
 assert.deepEqual(writes,[{events:['latest progress']}]);
});

test('deferred changes after serialization are saved separately and flush keeps the latest state',async()=>{
 const gate=deferred(),state={version:1},writes=[];
 const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>state,replace:async(_,text)=>{writes.push(JSON.parse(text));if(writes.length===1)await gate.promise;}});
 const first=writer.save();await tick();state.version=2;writer.saveDeferred(1000);const flushed=writer.flush();
 gate.resolve();await Promise.all([first,flushed]);assert.deepEqual(writes,[{version:1},{version:2}]);
});
test('continuous progress cannot postpone the first write indefinitely',async()=>{
 const writes=[];let error;const writer=createJsonSnapshotStore({filename:'fixture',snapshot:()=>({progress:true}),onDeferredError:e=>{error=e;},replace:async()=>{writes.push(1);throw Error('disk full');}});
 writer.saveDeferred(10);for(let i=0;i<8;i++){await new Promise(r=>setTimeout(r,3));writer.saveDeferred(10);}
 await new Promise(r=>setTimeout(r,20));assert.ok(writes.length>=1);assert.match(error.message,/disk full/);await assert.rejects(writer.flush(),/disk full/);
});
