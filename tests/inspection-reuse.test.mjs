import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createInspectionReuse,inspectionTreeIdentity,sourceInspectionKey} from '../tools/inspection-reuse.mjs';
async function fixture(t,prefix){const folder=await fs.mkdtemp(path.join(os.tmpdir(),prefix));t.after(async()=>{const target=path.resolve(folder);assert.equal(path.dirname(target).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.ok(path.basename(target).startsWith(prefix));assert.equal((await fs.lstat(target)).isSymbolicLink(),false);await fs.rm(target,{recursive:true,force:true});});return folder;}

test('roles reuse exact unchanged read observations without new execution receipts',async()=>{
 const cache=createInspectionReuse(),owner={},key={tool:'site_read',args:{file:'main.py'}},identity=async()=>({scope:'project-a',revision:'one'});let calls=0;
 const execute=async()=>({content:'original',executionEvidence:{id:'historical'},success:true});
 const run=role=>cache.run({owner,key,role,identity,execute:async()=>{calls++;return await execute();}});
 const first=await run('researcher'),second=await run('coder');assert.equal(calls,1);assert.equal(first.content,second.content);assert.equal(second.executed,false);assert.equal(second.executionEvidence,undefined);assert.equal(second.inspectionReuse.fromRole,'researcher');assert.equal(second.inspectionReuse.toRole,'coder');
 second.content='mutated caller';assert.equal((await run('reviewer')).content,'original');
});
test('source edits, scope changes, different requests and tasks invalidate observations',async()=>{
 const cache=createInspectionReuse(),owner={};let revision='one',scope='a',calls=0;
 const request={owner,key:{tool:'site_read',args:{file:'main.py'}},identity:async()=>({revision,scope}),execute:async()=>({success:true,content:String(++calls)})};
 await cache.run(request);await cache.run(request);assert.equal(calls,1);
 revision='two';await cache.run(request);assert.equal(calls,2);
 scope='b';await cache.run(request);assert.equal(calls,3);
 await cache.run({...request,key:{tool:'site_read',args:{file:'other.py'}}});assert.equal(calls,4);
 await cache.run({...request,owner:{}});assert.equal(calls,5);
 cache.forget(owner);await cache.run(request);assert.equal(calls,6);
});
test('failed, incomplete, changing and aborted observations cannot be reused',async()=>{
 for(const result of [{success:false,error:'failure'},{success:true,errors:[{message:'bad manifest'}]},{success:true,warnings:[{code:'SOURCE_CHANGED'}]},{success:true,recoverable:true},{complete:false}]){
  const cache=createInspectionReuse(),owner={};let calls=0;const request={owner,key:'read',identity:async()=>'stable',execute:async()=>{calls++;return result;}};
  await cache.run(request);await cache.run(request);assert.equal(calls,2);
 }
 const cache=createInspectionReuse(),owner={};let revision=0,calls=0;
 const request={owner,key:'read',identity:async()=>revision,execute:async()=>{calls++;revision++;return {success:true};}};
 await cache.run(request);await cache.run(request);assert.equal(calls,2);
 const controller=new AbortController();controller.abort();await assert.rejects(cache.run({...request,signal:controller.signal}),{name:'AbortError'});assert.equal(calls,2);
});
test('cache limits evict observations without truncating tool responses',async()=>{
 const cache=createInspectionReuse({maxEntries:1,maxBytes:100}),owner={};let calls=0;const request={owner,key:'a',identity:async()=>'same',execute:async()=>({content:'x'.repeat(++calls===1?200:10)})};
 assert.equal((await cache.run(request)).content.length,200);await cache.run(request);assert.equal(calls,2);await cache.run({...request,key:'b'});await cache.run(request);assert.equal(calls,4);
});
test('an already validated initial identity avoids a redundant pre-read scan',async()=>{
 const cache=createInspectionReuse(),owner={};let scans=0,calls=0;const request={owner,key:'read',initialIdentity:'one',identity:async()=>{scans++;return 'one';},execute:async()=>({success:true,content:String(++calls)})};
 await cache.run(request);assert.equal(scans,1);await cache.run(request);assert.equal(scans,1);assert.equal(calls,1);
});
test('source-only eligibility excludes inventory, generated files, commands and unrelated projects',()=>{
 const state={project:'fixture',projectId:'id',projectType:'python',revision:'r',files:[{path:'src/main.py',sha256:'hash'}]};
 for(const name of ['site_read','site_excerpt','site_grep'])assert.ok(sourceInspectionKey(name,{project:'fixture',file:'src/main.py'},state));
 for(const name of ['site_inspect','site_files','site_task','python_project'])assert.equal(sourceInspectionKey(name,{project:'fixture',file:'src/main.py'},state),null);
 for(const file of ['../src/main.py','dist/main.py','src//main.py',''])assert.equal(sourceInspectionKey('site_read',{project:'fixture',file},state),null);
 assert.equal(sourceInspectionKey('site_read',{project:'other',file:'src/main.py'},state),null);
});
test('tree fingerprints detect external edits, additions, removals and generated descendants',async t=>{
 const folder=await fixture(t,'vanta-inspection-reuse-');
 await fs.mkdir(path.join(folder,'node_modules/pkg'),{recursive:true});await fs.writeFile(path.join(folder,'main.py'),'one');
 const first=await inspectionTreeIdentity(folder);assert.equal(await inspectionTreeIdentity(folder),first);
 await fs.writeFile(path.join(folder,'main.py'),'two');const edited=await inspectionTreeIdentity(folder);assert.notEqual(edited,first);
 await fs.writeFile(path.join(folder,'node_modules/pkg/module.js'),'module');const generated=await inspectionTreeIdentity(folder);assert.notEqual(generated,edited);
 await fs.unlink(path.join(folder,'node_modules/pkg/module.js'));assert.notEqual(await inspectionTreeIdentity(folder),generated);
});
test('tree identity does not follow symlinks and rejects symbolic-link roots',async t=>{
 const folder=await fixture(t,'vanta-inspection-link-');
 const root=path.join(folder,'root'),outside=path.join(folder,'outside');await fs.mkdir(root);await fs.mkdir(outside);await fs.writeFile(path.join(outside,'secret'),'one');
 try{await fs.symlink(outside,path.join(root,'link'),process.platform==='win32'?'junction':'dir');}catch(error){if(error.code==='EPERM'){t.skip('Host does not permit symlink fixtures.');return;}throw error;}
 const first=await inspectionTreeIdentity(root);await fs.writeFile(path.join(outside,'secret'),'two');assert.equal(await inspectionTreeIdentity(root),first);
 await assert.rejects(inspectionTreeIdentity(path.join(root,'link')),/symbolic link/);
});
