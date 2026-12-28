import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPreferenceContextStore} from '../tools/preference-context-store.mjs';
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
