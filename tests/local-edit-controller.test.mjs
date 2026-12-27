import {test} from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {tmpdir} from 'node:os';import {mkdtemp,mkdir,readFile,writeFile,rm,rmdir,symlink,unlink,lstat} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';import {createLocalEditController} from '../tools/local-edit-controller.mjs';
async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-original-controller-')),home=path.join(root,'app'),originals=path.join(root,'originals');await mkdir(originals,{recursive:true});
 const registry=createLocalFiles({home}),controller=createLocalEditController({localFiles:async()=>registry,validateText:async(full,content)=>{if(full.endsWith('.json'))try{JSON.parse(content);}catch(error){return error.message;}return null;}});
 t.after(async()=>{assert.equal(path.dirname(root).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-original-controller-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 const execute=(name,args,ids,extra={})=>controller.execute({function:{name,arguments:args}},{ids,...extra});
 return {root,home,originals,registry,controller,execute};
}

test('missing directories report exact nested candidates without choosing substitutes or reading source',async t=>{
 const f=await fixture(t);for(const dir of ['one/src','two/src','three/deeper/src'])await mkdir(path.join(f.originals,dir),{recursive:true});await writeFile(path.join(f.originals,'one/src/private.txt'),'SOURCE_MUST_NOT_BE_READ');
 const selected=(await f.registry.select([f.originals])).items[0],args={id:selected.id,file:'src'};
 const result=await f.execute('local_file_list',args,[selected.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_DIRECTORY_MISSING');assert.deepEqual(result.directoryCandidates.map(item=>item.file),['one/src','two/src']);assert.equal(result.directoryDiscovery.depth,1);assert.equal(result.directoryDiscovery.scannedFolders,3);assert.equal(result.nextTool.arguments.file,'');assert.doesNotMatch(JSON.stringify(result),/SOURCE_MUST_NOT_BE_READ/);
 const chosen=await f.execute('local_file_list',result.directoryCandidates[0].nextTool.arguments,[selected.id]);assert.equal(chosen.success,true);assert.equal(chosen.relative,'one/src');assert.equal((await lstat(path.join(f.originals,'src')).catch(()=>null)),null);
 await mkdir(path.join(f.originals,'src'));const exact=await f.execute('local_file_list',args,[selected.id]);assert.equal(exact.success,true);assert.equal(exact.relative,'src');assert.equal(exact.directoryCandidates,undefined);
});

test('directory candidate discovery remains bounded and inside the selected original',async t=>{
 const f=await fixture(t);for(let i=0;i<18;i++)await mkdir(path.join(f.originals,'child-'+String(i).padStart(2,'0')+'/src'),{recursive:true});
 const outside=path.join(f.root,'outside');await mkdir(path.join(outside,'src'),{recursive:true});await symlink(outside,path.join(f.originals,'outside-link'),process.platform==='win32'?'junction':'dir');
 const selected=(await f.registry.select([f.originals])).items[0];const result=await f.execute('local_file_list',{id:selected.id,file:'src'},[selected.id]);assert.equal(result.directoryCandidates.length,16);assert.equal(result.directoryDiscovery.omittedFolders,2);assert.ok(result.directoryCandidates.every(item=>item.file.startsWith('child-')));
 await assert.rejects(f.execute('local_file_list',{id:selected.id,file:'../outside/src'},[selected.id]));
});

test('credential selection denial preserves typed evidence for every original tool without exposing contents',async t=>{
 const f=await fixture(t),secret=path.join(f.originals,'.env');await writeFile(secret,'private fixture contents');
 await writeFile(path.join(f.originals,'.env.example'),'EXAMPLE=replace-me');
 const folder=(await f.registry.select([f.originals])).items[0];
 for(const name of ['local_file_open','local_file_read','local_file_inspect','local_file_write','local_file_patch','local_file_list','local_file_archive_list']){
  const args={id:folder.id,file:'.env',content:'changed',expectedSha256:null,search:'private',replacement:'changed'};
  const result=await f.execute(name,args,[folder.id]);
  assert.equal(result.success,false);assert.equal(result.code,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');assert.equal(result.retryable,false);assert.equal(result.status,'needs_input');assert.equal(result.selectionId,folder.id);assert.match(result.selectionVersion,/^\d+:\d+$/);assert.equal(result.read,false);assert.equal(result.written,false);assert.doesNotMatch(JSON.stringify(result),/private fixture contents/);
  const action=f.controller.action(name,args,result);assert.equal(action.success,false);assert.equal(action.code,result.code);assert.equal(action.retryable,false);assert.equal(action.requiredAction,'select_exact_original');
 }
 assert.equal((await f.execute('local_file_open',{id:folder.id,file:'.env.example'},[folder.id])).content,'EXAMPLE=replace-me');
 const exact=(await f.registry.select([secret])).items[0];assert.equal((await f.execute('local_file_open',{id:exact.id},[exact.id])).content,'private fixture contents');
 assert.equal(await readFile(secret,'utf8'),'private fixture contents');
});

test('selected originals edit their actual file, retain canonical evidence and create no project copy',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'settings.json');await writeFile(file,'{"value":1}\n');const item=(await f.registry.select([file])).items[0];
 const current=await f.execute('local_file_read',{id:item.id},[item.id]);
 const saved=await f.execute('local_file_write',{id:item.id,content:'{"value":2}\n',expectedSha256:current.sha256},[item.id]);
 assert.equal(await readFile(file,'utf8'),'{"value":2}\n');assert.equal(saved.savedTo,file);assert.equal(saved.original,true);
 const action=f.controller.action('local_file_write',{id:item.id},saved,{role:'coder'});
 assert.equal(action.kind,'write');assert.equal(action.file,file);assert.equal(action.savedTo,file);assert.equal(action.relativeFile,'settings.json');assert.equal(action.agentRole,'coder');
 const validation=await f.controller.validate({localFiles:[item.id],actions:[action]});assert.equal(validation.passed,true,JSON.stringify(validation));assert.equal(validation.functionalityVerified,false);assert.ok(validation.checks.some(check=>check.includes('syntax OK')));
 assert.equal(await lstat(path.join(f.home,'projects')).catch(()=>null),null);
});

test('missing protected configuration reports observed examples without opening or creating a secret',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.originals,'app'));const example=path.join(f.originals,'app/.env.example');await writeFile(example,'EXAMPLE_CONTENT_NOT_IN_METADATA');
 const folder=(await f.registry.select([f.originals])).items[0];
 for(const name of ['local_file_open','local_file_read','local_file_inspect','local_file_list']){
  const result=await f.execute(name,{id:folder.id,file:'app/.env'},[folder.id]);
  assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_MISSING');assert.equal(result.exists,false);assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.written,false);assert.equal(result.nearestExistingDirectory.relative,'app');assert.doesNotMatch(JSON.stringify(result),/EXAMPLE_CONTENT_NOT_IN_METADATA/);
  assert.deepEqual(result.configurationExamples,[{file:'app/.env.example',nextTool:{name:'local_file_open',arguments:{id:folder.id,file:'app/.env.example'}},contentsRead:false}]);
  const next=result.configurationExamples[0].nextTool;assert.equal((await f.execute(next.name,next.arguments,[folder.id])).content,'EXAMPLE_CONTENT_NOT_IN_METADATA');
 }
 assert.equal(await lstat(path.join(f.originals,'app/.env')).catch(error=>{if(error.code==='ENOENT')return null;throw error;}),null);
 const denied=await f.execute('local_file_write',{id:folder.id,file:'app/.env',content:'invented',expectedSha256:null},[folder.id]);assert.equal(denied.code,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');assert.equal(denied.written,false);
 const noExample=await f.execute('local_file_open',{id:folder.id,file:'.env.local'},[folder.id]);assert.equal(noExample.code,'LOCAL_FILE_MISSING');assert.deepEqual(noExample.configurationExamples,[]);
});

test('protected presence checks do not descend into private folders, follow leaf links or accept stale absence',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0];
 const nested=await f.execute('local_file_open',{id:folder.id,file:'.ssh/id_ed25519'},[folder.id]);assert.equal(nested.code,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');assert.equal(nested.exists,undefined);
 await mkdir(path.join(f.originals,'.env'));const directory=await f.execute('local_file_open',{id:folder.id,file:'.env'},[folder.id]);assert.equal(directory.code,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');await rmdir(path.join(f.originals,'.env'));
 const linked=path.join(f.originals,'.env');await symlink(f.root,linked,process.platform==='win32'?'junction':'dir');const link=await f.execute('local_file_open',{id:folder.id,file:'.env'},[folder.id]);assert.equal(link.code,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');if(process.platform==='win32')await rmdir(linked);else await unlink(linked);
 const list=f.registry.files;f.registry.files=async(...args)=>{const result=await list(...args);await writeFile(path.join(f.originals,'.env'),'CREATED_DURING_PRESENCE_CHECK');return result;};
 await assert.rejects(f.execute('local_file_open',{id:folder.id,file:'.env'},[folder.id]),error=>error.code==='LOCAL_INSPECTION_CHANGED');
 assert.equal(await readFile(path.join(f.originals,'.env'),'utf8'),'CREATED_DURING_PRESENCE_CHECK');
});

test('unselected IDs and read-only tasks cannot change originals',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'notes.txt');await writeFile(file,'Original.');const item=(await f.registry.select([file])).items[0];
 await assert.rejects(f.execute('local_file_read',{id:item.id},[]),/not selected/);
 const result=await f.execute('local_file_write',{id:item.id,content:'Changed.',expectedSha256:null},[item.id],{readOnly:true});assert.equal(result.success,false);assert.equal(result.written,false);assert.equal(await readFile(file,'utf8'),'Original.');
});

test('internal format preflight revalidates selected canonical identity without returning file contents',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'sample.bin');await writeFile(full,Buffer.from([0,1,2,3]));
 const folder=(await f.registry.select([f.originals])).items[0],item=(await f.registry.select([full])).items[0];
 const first=await f.controller.currentIdentity({id:folder.id,file:'sample.bin'},{ids:[folder.id]});
 assert.equal(first.file,'sample.bin');assert.equal(first.metadataOnly,true);assert.equal(first.status,'version_verified');assert.equal(first.content,undefined);assert.equal(first.format,undefined);assert.equal(first.headerSampleBytes,undefined);
 for(const alias of [undefined,'sample.bin',full]){
  const actual=await f.controller.currentIdentity({id:item.id,...(alias===undefined?{}:{file:alias})},{ids:[item.id]});
  assert.equal(actual.file,'sample.bin');assert.equal(actual.fileVersion,first.fileVersion);
 }
 await assert.rejects(f.controller.currentIdentity({id:folder.id,file:'sample.bin'},{ids:[]}),/not selected/);
 await assert.rejects(f.controller.currentIdentity({id:folder.id,file:'../outside.bin'},{ids:[folder.id]}));
 await writeFile(full,Buffer.from([0,1,2,3,4]));
 const changed=await f.controller.currentIdentity({id:folder.id,file:'sample.bin'},{ids:[folder.id]});assert.notEqual(changed.fileVersion,first.fileVersion);
 await rm(full);await assert.rejects(f.controller.currentIdentity({id:folder.id,file:'sample.bin'},{ids:[folder.id]}));
});

test('full writes return current context before overwriting an unread or externally changed original',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'notes.txt');await writeFile(file,'First.');const item=(await f.registry.select([file])).items[0];
 const unread=await f.execute('local_file_write',{id:item.id,content:'Proposed.'},[item.id]);assert.equal(unread.status,'needs_context');assert.equal(unread.content,'First.');assert.equal(unread.written,false);
 const current=await f.execute('local_file_read',{id:item.id},[item.id]);await writeFile(file,'Outside edit.');
 const stale=await f.execute('local_file_write',{id:item.id,content:'Proposed.',expectedSha256:current.sha256},[item.id]);assert.equal(stale.success,false);assert.equal(stale.content,'Outside edit.');assert.equal(await readFile(file,'utf8'),'Outside edit.');
 assert.equal(unread.code,'LOCAL_FILE_WRITE_PRECONDITION');assert.equal(stale.code,'LOCAL_FILE_VERSION_CONFLICT');assert.equal(stale.nextTool.name,'local_file_open');assert.equal(stale.expectedSha256,stale.sha256);
});

test('omitted write precondition creates once and subsequent writes require the actual current hash',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0],args={id:folder.id,file:'new/config.json',content:'{"value":1}\n'};
 const created=await f.execute('local_file_write',args,[folder.id]);assert.equal(created.success,true);assert.equal(created.written,true);
 const refused=await f.execute('local_file_write',{...args,content:'{"value":2}\n'},[folder.id]);assert.equal(refused.success,false);assert.equal(refused.code,'LOCAL_FILE_WRITE_PRECONDITION');assert.equal(await readFile(created.path,'utf8'),args.content);
 const fresh=await f.execute(refused.nextTool.name,refused.nextTool.arguments,[folder.id]);
 const updated=await f.execute('local_file_write',{...args,content:'{"value":2}\n',expectedSha256:fresh.sha256},[folder.id]);assert.equal(updated.success,true);assert.equal(await readFile(created.path,'utf8'),'{"value":2}\n');
});

test('exclusive creation preserves a file created by another writer during validation',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0],file=path.join(f.originals,'race.json');
 const controller=createLocalEditController({localFiles:async()=>f.registry,validateText:async()=>{await writeFile(file,'{"outside":true}');return null;}});
 const result=await controller.execute({function:{name:'local_file_write',arguments:{id:folder.id,file:'race.json',content:'{"proposed":true}'}}},{ids:[folder.id]});
 assert.equal(result.success,false);assert.equal(result.written,false);assert.equal(await readFile(file,'utf8'),'{"outside":true}');
});

test('a selected folder permits an explicitly new child while a deleted individual file is never recreated',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0];
 const missing=await f.execute('local_file_read',{id:folder.id,file:'nested/new.txt'},[folder.id]);assert.equal(missing.exists,false);assert.equal(missing.sha256,null);assert.equal(await lstat(path.join(f.originals,'nested')).catch(()=>null),null);
 const saved=await f.execute('local_file_write',{id:folder.id,file:'nested/new.txt',content:'Created in original folder.',expectedSha256:null},[folder.id]);assert.equal(saved.success,true);assert.equal(await readFile(path.join(f.originals,'nested/new.txt'),'utf8'),'Created in original folder.');
 const item=(await f.registry.select([path.join(f.originals,'nested/new.txt')])).items[0];await rm(item.path);
 await assert.rejects(f.execute('local_file_write',{id:item.id,content:'Replacement copy.',expectedSha256:null},[item.id]),/moved or deleted|changed identity/);assert.equal(await lstat(item.path).catch(()=>null),null);
});

test('patches preserve unrelated edits and reject ambiguous search or invalid proposed JSON without writing',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'settings.json');await writeFile(file,'{"value":1,"keep":"outside"}');const item=(await f.registry.select([file])).items[0];
 const invalid=await f.execute('local_file_patch',{id:item.id,search:'1',replacement:'invalid'},[item.id]);assert.equal(invalid.status,'needs_correction');assert.equal(invalid.written,false);assert.equal(await readFile(file,'utf8'),'{"value":1,"keep":"outside"}');
 const saved=await f.execute('local_file_patch',{id:item.id,search:'"value":1',replacement:'"value":2'},[item.id]);assert.equal(saved.patched,true);assert.equal(await readFile(file,'utf8'),'{"value":2,"keep":"outside"}');
 const textFile=path.join(f.originals,'overlap.txt');await writeFile(textFile,'aaa');const text=(await f.registry.select([textFile])).items[0];const ambiguous=await f.execute('local_file_patch',{id:text.id,search:'aa',replacement:'b'},[text.id]);assert.equal(ambiguous.status,'needs_context');assert.equal(await readFile(textFile,'utf8'),'aaa');
});

test('final validation checks latest saved versions and does not claim later outside changes verified',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'notes.txt');await writeFile(file,'Initial');const item=(await f.registry.select([file])).items[0];
 const first=await f.execute('local_file_read',{id:item.id},[item.id]),one=await f.execute('local_file_write',{id:item.id,content:'One',expectedSha256:first.sha256},[item.id]),two=await f.execute('local_file_write',{id:item.id,content:'Two',expectedSha256:one.sha256},[item.id]);
 const actions=[one,two].map(result=>f.controller.action('local_file_write',{id:item.id},result));assert.equal((await f.controller.validate({localFiles:[item],actions})).passed,true);
 await writeFile(file,'External edit after save');const report=await f.controller.validate({localFiles:[item],actions});assert.equal(report.passed,false);assert.match(report.failures.join('\n'),/changed after the recorded write/);
});

test('selection overlap respects canonical case and folder boundaries without granting a common ancestor',async t=>{
 const f=await fixture(t),folder={id:'a',kind:'folder',path:'C:\\Work\\App'},file={id:'b',kind:'file',path:'c:\\work\\app\\src\\main.js'},other={id:'c',kind:'file',path:'C:\\Work\\Application\\main.js'};
 assert.equal(f.controller.overlaps([folder],[file]),true);assert.equal(f.controller.overlaps([folder],[other]),false);assert.equal(f.controller.overlaps([{...file,path:file.path.toUpperCase()}],[file]),true);
});
