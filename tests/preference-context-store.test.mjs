import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPreferenceContextStore} from '../tools/preference-context-store.mjs';
import {createJsonSnapshotStore} from '../tools/json-snapshot-store.mjs';
async function fixture(t){const root=await mkdtemp(path.join(tmpdir(),'vanta-context-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-context-/);await rm(root,{recursive:true,force:true});});return {root,store:createPreferenceContextStore(root)};}
const context=()=>({fidelity:'captured',request:{messages:[{role:'user',content:'Exact context\n你好'}],tools:[{type:'function',name:'fixture'}]},other:{keep:true}});
test('content-addressed contexts survive restart and preserve exact legacy payloads',async t=>{
 const {root,store}=await fixture(t),value=context(),owner={preferenceContext:value},refs=await Promise.all([store.externalize(value),store.externalize(value)]);assert.deepEqual(refs[0],refs[1]);await store.prepare([owner]);assert.deepEqual(owner.preferenceContext,refs[0]);assert.deepEqual(await createPreferenceContextStore(root).hydrate(refs[0]),value);assert.equal(await store.hydrate(value),value);assert.equal(await store.prepare([owner]),false);
});
test('missing, corrupt and invalid references fail instead of reconstructing feedback',async t=>{
 const {root,store}=await fixture(t),ref=await store.externalize(context());await writeFile(path.join(root,ref.sha256+'.json'),'{}');await assert.rejects(store.hydrate(ref),{code:'PREFERENCE_CONTEXT_INVALID'});await assert.rejects(store.externalize(context()),{code:'PREFERENCE_CONTEXT_INVALID'});await assert.rejects(store.hydrate({...ref,sha256:'a'.repeat(64)}),{code:'PREFERENCE_CONTEXT_MISSING'});await assert.rejects(store.hydrate({...ref,sha256:'../secret'}),{code:'PREFERENCE_CONTEXT_INVALID'});
});
test('failed persistence retains inline original and async capture never overwrites newer context',async t=>{
 const {root,store}=await fixture(t),blocked=path.join(root,'blocked');await writeFile(blocked,'file');const owner={preferenceContext:context()};await assert.rejects(createPreferenceContextStore(blocked).prepare([owner]));assert.ok(owner.preferenceContext.request);
 const old=owner.preferenceContext,pending=store.prepare([owner]),newer={request:{messages:['later request']}};owner.preferenceContext=newer;await pending;assert.equal(owner.preferenceContext,newer);await store.prepare([owner]);assert.deepEqual(await store.hydrate(owner.preferenceContext),newer);assert.deepEqual(await store.hydrate(await store.externalize(old)),old);
});

test('readiness inspects current owners synchronously without changing their contexts',async t=>{
 const {store}=await fixture(t),value=context(),owner={preferenceContext:value};
 assert.equal(store.isPrepared([]),true);assert.equal(store.isPrepared([null,{}, {preferenceContext:null}]),true);
 assert.equal(store.isPrepared([owner]),false);assert.equal(owner.preferenceContext,value);
 await store.prepare([owner]);assert.equal(store.isPrepared([owner]),true);
 owner.preferenceContext={request:{messages:['new inference payload']}};assert.equal(store.isPrepared([owner]),false);
});

function gate(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}

for(const change of ['replacement','new owner'])test('durable snapshot externalizes a late '+change+' before serializing',async t=>{
 const {root,store}=await fixture(t),old=context(),newer={...context(),request:{messages:[{role:'user',content:'Later exact request\n🦙'}]}},state={owners:[{preferenceContext:old}],status:'running'};
 const prepared=gate(),release=gate();let passes=0,snapshots=0;
 const filename=path.join(root,'saved.json');
 const writer=createJsonSnapshotStore({filename,prepare:async()=>{await store.prepare([...state.owners]);if(++passes===1){prepared.resolve();await release.promise;}},isPrepared:()=>store.isPrepared(state.owners),snapshot:()=>{snapshots++;assert.equal(store.isPrepared(state.owners),true,'No newer inline context may enter the store snapshot');return state;}});
 const saving=writer.save();await prepared.promise;
 if(change==='replacement')state.owners[0].preferenceContext=newer;else state.owners.push({preferenceContext:newer});
 release.resolve();await saving;await writer.flush();
 const saved=JSON.parse(await readFile(filename,'utf8')),restarted=createPreferenceContextStore(root);
 assert.equal(passes,2);assert.equal(snapshots,1);assert.equal(saved.owners.at(-1).preferenceContext.kind,'preference_context_reference');
 assert.deepEqual(await restarted.hydrate(saved.owners.at(-1).preferenceContext),newer);
 assert.deepEqual(await restarted.hydrate(await store.externalize(old)),old);
});

test('snapshot rechecks an earlier owner changed while a later owner externalizes',async t=>{
 const {root,store}=await fixture(t),first=context(),second={request:{messages:['second original']}},newer={request:{messages:['new first request']}},state={owners:[{preferenceContext:first},{preferenceContext:second}]};
 const laterStarted=gate(),release=gate();let passes=0;
 const filename=path.join(root,'saved.json');
 const writer=createJsonSnapshotStore({filename,prepare:async()=>{
  const owners=[...state.owners];passes++;
  if(passes!==1)return store.prepare(owners);
  await store.prepare([owners[0]]);
  const pending=store.prepare([owners[1]]);laterStarted.resolve();await release.promise;await pending;
 },isPrepared:()=>store.isPrepared(state.owners),snapshot:()=>{assert.equal(store.isPrepared(state.owners),true);return state;}});
 const saving=writer.save();await laterStarted.promise;state.owners[0].preferenceContext=newer;release.resolve();await saving;
 const saved=JSON.parse(await readFile(filename,'utf8'));assert.equal(passes,2);
 assert.deepEqual(await store.hydrate(saved.owners[0].preferenceContext),newer);assert.deepEqual(await store.hydrate(saved.owners[1].preferenceContext),second);
});

test('failed late-context persistence preserves the previous snapshot and inline evidence',async t=>{
 const {root,store}=await fixture(t),old=context(),owner={preferenceContext:old},filename=path.join(root,'saved.json');
 const initial=createJsonSnapshotStore({filename,snapshot:()=>({owner}),prepare:()=>store.prepare([owner]),isPrepared:()=>store.isPrepared([owner])});
 await initial.save();const before=await readFile(filename,'utf8');
 const blocked=path.join(root,'blocked');await writeFile(blocked,'not a directory');const unavailable=createPreferenceContextStore(blocked),newer={request:{messages:['Retain this exact unsaved context']}};owner.preferenceContext=newer;
 const failing=createJsonSnapshotStore({filename,snapshot:()=>({owner}),prepare:()=>unavailable.prepare([owner]),isPrepared:()=>unavailable.isPrepared([owner])});
 await assert.rejects(failing.save());await assert.rejects(failing.flush());assert.equal(owner.preferenceContext,newer);assert.equal(await readFile(filename,'utf8'),before);
 assert.deepEqual(await store.hydrate(JSON.parse(before).owner.preferenceContext),old);
});
