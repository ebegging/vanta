import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat,symlink,rename} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalEditController,LOCAL_EDIT_TOOLS,LOCAL_MODEL_EDIT_TOOLS} from '../tools/local-edit-controller.mjs';

async function fixture(t,options={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-format-routing-')),home=path.join(root,'app'),originals=path.join(root,'originals');await mkdir(originals);
 const registry=createLocalFiles({home});let readCalls=0,writeCalls=0,patchCalls=0,listCalls=0;
 const observed={...registry,files:async(...args)=>{listCalls++;return await registry.files(...args);},read:async(...args)=>{readCalls++;return await registry.read(...args);},write:async(...args)=>{writeCalls++;return await registry.write(...args);},patch:async(...args)=>{patchCalls++;return await registry.patch(...args);}};
 const controller=createLocalEditController({localFiles:async()=>observed,...options});
 const execute=(name,args,ids,extra={})=>controller.execute({function:{name,arguments:args}},{ids,...extra});
 t.after(async()=>{assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-format-routing-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 return {root,home,originals,registry,controller,execute,readCalls:()=>readCalls,listCalls:()=>listCalls,mutationCalls:()=>writeCalls+patchCalls};
}

function emptyMembers(names){
 const locals=[],directories=[];let offset=0;
 for(const name of names){
  const bytes=Buffer.from(name),local=Buffer.alloc(30),directory=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(bytes.length,26);
  directory.writeUInt32LE(0x02014b50);directory.writeUInt16LE(20,4);directory.writeUInt16LE(20,6);directory.writeUInt16LE(bytes.length,28);directory.writeUInt32LE(offset,42);
  locals.push(local,bytes);directories.push(directory,bytes);offset+=local.length+bytes.length;
 }
 const central=Buffer.concat(directories),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(names.length,8);end.writeUInt16LE(names.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,central,end]);
}

test('a model listing an exact file receives explicit format inspection without a directory attempt',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'.env.example'),'MODE=example\n');const item=(await f.registry.select([f.originals])).items[0];
 const result=await f.execute('local_file_list',{id:item.id,file:'.env.example'},[item.id],{readOnly:true,availableTools:['local_file_list','local_file_inspect','local_file_open']});
 assert.equal(result.success,true);assert.equal(result.resultType,'file_metadata');assert.equal(result.executedTool,'local_file_inspect');assert.equal(result.directoryListed,false);assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.contentAvailable,false);assert.equal(result.textCompatible,true);
 assert.equal(f.listCalls(),0);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
 assert.deepEqual(result.toolCorrection,{requestedTool:'local_file_list',executedTool:'local_file_inspect',reason:'file_not_directory'});
 const receipt=f.controller.action('local_file_list',{id:item.id,file:'.env.example'},result);assert.equal(receipt.directoryListed,false);assert.equal(receipt.executedTool,'local_file_inspect');assert.deepEqual(receipt.toolCorrection,result.toolCorrection);
 const opened=await f.execute('local_file_open',{id:item.id,file:'.env.example'},[item.id]);assert.equal(opened.content,'MODE=example\n');
});

test('file-kind routing never grants an unavailable tool or changes missing and protected path errors',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'source.txt'),'actual source');await writeFile(path.join(f.originals,'.env'),'PRIVATE=fixture');const item=(await f.registry.select([f.originals])).items[0];
 const legacy=await f.execute('local_file_list',{id:item.id,file:'source.txt'},[item.id],{availableTools:['local_file_list']});assert.equal(legacy.success,false);assert.equal(legacy.code,'LOCAL_FILE_KIND_MISMATCH');
 const missing=await f.execute('local_file_list',{id:item.id,file:'not-created'},[item.id],{availableTools:['local_file_list','local_file_inspect']});assert.equal(missing.success,false);assert.equal(missing.code,'LOCAL_DIRECTORY_MISSING');assert.equal(missing.exists,false);
 await assert.rejects(f.execute('local_file_list',{id:item.id,file:'.env'},[item.id],{availableTools:['local_file_list','local_file_inspect']}),/Credential|private-key/);
 assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('new model definitions expose typed opening while legacy strict reading stays available internally',()=>{
 const open=LOCAL_MODEL_EDIT_TOOLS.find(tool=>tool.function.name==='local_file_open');assert.ok(open);
 assert.deepEqual(open.function.parameters.required,['id']);assert.equal(open.function.parameters.properties.start.minimum,1);assert.equal(open.function.parameters.properties.count.minimum,1);
 assert.match(open.function.description,/content=null/);assert.match(open.function.description,/Metadata is not decoded source/);
 assert.equal(LOCAL_MODEL_EDIT_TOOLS.some(tool=>tool.function.name==='local_file_read'),false);assert.equal(LOCAL_EDIT_TOOLS.some(tool=>tool.function.name==='local_file_read'),true);
 for(const name of ['local_file_patch','local_file_write','local_file_inspect','local_file_archive_list','local_file_archive_find'])assert.ok(LOCAL_MODEL_EDIT_TOOLS.some(tool=>tool.function.name===name));
});

test('typed opening reads real UTF-8 text regardless of an APK filename and preserves hashes for edits',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'plain.apk'),content='first line\nsecond line\nthird line\n';await writeFile(file,content);const item=(await f.registry.select([file])).items[0];
 const full=await f.execute('local_file_open',{id:item.id},[item.id],{readOnly:true}),range=await f.execute('local_file_open',{id:item.id,start:2,count:1},[item.id]);
 assert.equal(full.success,true);assert.equal(full.resultType,'text');assert.equal(full.executedTool,'local_file_read');assert.equal(full.read,true);assert.equal(full.contentAvailable,true);assert.equal(full.content,content);assert.equal(full.metadataOnly,false);assert.match(full.sha256,/^[a-f0-9]{64}$/);assert.ok(full.fileVersion);
 assert.equal(range.content,'second line\n');assert.equal(range.sha256,full.sha256);assert.equal(range.complete,false);assert.equal(range.truncated,false);assert.equal(f.readCalls(),2);
 const receipt=f.controller.action('local_file_open',{id:item.id},full);assert.equal(receipt.resultType,'text');assert.equal(receipt.executedTool,'local_file_read');assert.equal(receipt.read,true);assert.equal(receipt.contentAvailable,true);assert.equal(receipt.content,undefined);assert.equal(receipt.sha256,full.sha256);
 const patched=await f.execute('local_file_patch',{id:item.id,search:'first line',replacement:'edited first line',expectedSha256:full.sha256},[item.id]);assert.equal(patched.success,true);assert.equal(await readFile(file,'utf8'),content.replace('first line','edited first line'));
 for(const args of [{start:0},{count:-1},{count:1.2}])await assert.rejects(f.execute('local_file_open',{id:item.id,...args},[item.id]),/positive integer/);
});

test('typed opening lists selected root and nested folders without attempting a text read or archive helper',async t=>{
 const f=await fixture(t,{pythonCommand:()=>assert.fail('A directory must not launch an archive helper')}),folder=(await f.registry.select([f.originals])).items[0];
 await mkdir(path.join(f.originals,'src'));await mkdir(path.join(f.originals,'empty.txt'));await writeFile(path.join(f.originals,'src','main.js'),'export const value = 7;\n');await writeFile(path.join(f.originals,'notes.txt'),'Actual ordinary text.\n');await writeFile(path.join(f.originals,'.env'),'DUMMY_SECRET_FIXTURE=not-listed');
 const expected=[{name:'empty.txt',path:'empty.txt',kind:'folder'},{name:'src',path:'src',kind:'folder'},{name:'notes.txt',path:'notes.txt',kind:'file'}];
 for(const args of [{id:folder.id},{id:folder.id,file:''},{id:folder.id,file:'.',start:2,count:1}]){
  const result=await f.execute('local_file_open',args,[folder.id],{readOnly:true,run:false});
  assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.resultType,'directory_inventory');assert.equal(result.executedTool,'local_file_list');assert.equal(result.selectionId,folder.id);assert.equal(result.path,f.originals);assert.equal(result.file,'');assert.equal(result.relative,'');assert.deepEqual(result.entries,expected);
  assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.contentAvailable,false);assert.equal(result.written,false);assert.equal(result.patched,false);assert.equal(result.metadataOnly,true);assert.equal(result.inventoryOnly,true);assert.equal(result.sha256,undefined);assert.equal(result.code,undefined);assert.equal(result.automaticRecovery,undefined);
  if(args.start)assert.deepEqual(result.ignoredTextRange,{start:2,count:1});
  const action=f.controller.action('local_file_open',args,result);assert.equal(action.success,true);assert.equal(action.resultType,'directory_inventory');assert.equal(action.executedTool,'local_file_list');assert.equal(action.read,false);assert.equal(action.contentAvailable,false);assert.equal(action.path,f.originals);assert.equal(action.relativeFile,'');assert.deepEqual(action.entries,expected);assert.equal(action.content,undefined);
 }
 const nested=await f.execute('local_file_open',{id:folder.id,file:'src'},[folder.id],{readOnly:true});
 assert.equal(nested.resultType,'directory_inventory');assert.equal(nested.path,path.join(f.originals,'src'));assert.equal(nested.file,'src');assert.equal(nested.relative,'src');assert.deepEqual(nested.entries,[{name:'main.js',path:'src/main.js',kind:'file'}]);
 const empty=await f.execute('local_file_open',{id:folder.id,file:'empty.txt'},[folder.id]);assert.equal(empty.success,true);assert.equal(empty.resultType,'directory_inventory');assert.deepEqual(empty.entries,[]);
 assert.equal(f.listCalls(),5);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
 const child=await f.execute('local_file_open',{id:folder.id,file:nested.entries[0].path},[folder.id],{readOnly:true});assert.equal(child.success,true);assert.equal(child.resultType,'text');assert.equal(child.content,'export const value = 7;\n');assert.equal(child.read,true);assert.equal(f.readCalls(),1);assert.equal(f.listCalls(),5);
 assert.equal(await readFile(path.join(f.originals,'notes.txt'),'utf8'),'Actual ordinary text.\n');assert.equal(await readFile(path.join(f.originals,'.env'),'utf8'),'DUMMY_SECRET_FIXTURE=not-listed');
});

test('folder-aware opening preserves actual listing failure, cancellation and selected-original boundaries',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0];await mkdir(path.join(f.originals,'child'));
 const originalFiles=f.registry.files;f.registry.files=async()=>({success:false,status:'needs_context',code:'FIXTURE_LIST_UNAVAILABLE',message:'The directory could not be listed.',selectionId:folder.id,path:f.originals,relative:'',entries:[]});
 const failure=await f.execute('local_file_open',{id:folder.id},[folder.id]);assert.equal(failure.success,false);assert.equal(failure.code,'FIXTURE_LIST_UNAVAILABLE');assert.equal(failure.message,'The directory could not be listed.');assert.equal(failure.read,false);assert.equal(failure.content,null);assert.equal(failure.contentAvailable,false);assert.equal(f.controller.action('local_file_open',{id:folder.id},failure).success,false);
 f.registry.files=originalFiles;const before=f.listCalls(),controller=new AbortController();controller.abort();await assert.rejects(f.execute('local_file_open',{id:folder.id},[folder.id],{signal:controller.signal}),{name:'AbortError'});assert.equal(f.listCalls(),before);
 await assert.rejects(f.execute('local_file_open',{id:folder.id},[]),error=>error.status===403);
 for(const file of [f.originals,path.join(f.originals,'child'),'../outside'])await assert.rejects(f.execute('local_file_open',{id:folder.id,file},[folder.id]),/relative path|selected original/);
 const outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'secret.txt'),'OUTSIDE_FIXTURE');await symlink(outside,path.join(f.originals,'outside-link'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.execute('local_file_open',{id:folder.id,file:'outside-link'},[folder.id]),/link leaves|selected original/);
 const listed=await f.execute('local_file_open',{id:folder.id},[folder.id]);assert.equal(listed.success,true);assert.ok(!listed.entries.some(entry=>entry.name==='outside-link'));
 const child=(await f.registry.select([path.join(f.originals,'child')])).items[0];await rename(child.path,path.join(f.originals,'moved-child'));await assert.rejects(f.execute('local_file_open',{id:child.id},[child.id]),error=>error.status===409);
 assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('inspection accepts exact original folders and returns a truthful navigable inventory',async t=>{
 const f=await fixture(t,{pythonCommand:()=>assert.fail('Inspecting a directory must not launch an archive helper')}),folder=(await f.registry.select([f.originals])).items[0];
 await mkdir(path.join(f.originals,'src'));await mkdir(path.join(f.originals,'empty.apk'));await writeFile(path.join(f.originals,'src','main.js'),'export const actual = 3;\n');await writeFile(path.join(f.originals,'.env'),'FIXTURE_SECRET=unchanged');
 const definition=LOCAL_MODEL_EDIT_TOOLS.find(tool=>tool.function.name==='local_file_inspect');assert.match(definition.function.description,/file or folder/);assert.match(definition.function.description,/content=null/);
 for(const file of ['', '.', path.basename(f.originals)]){
  const result=await f.execute('local_file_inspect',{id:folder.id,file},[folder.id],{readOnly:true,run:false});
  assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.resultType,'directory_inventory');assert.equal(result.executedTool,'local_file_list');assert.equal(result.actualKind,'folder');assert.equal(result.path,f.originals);assert.equal(result.file,'');assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.contentAvailable,false);assert.equal(result.metadataOnly,true);assert.equal(result.inventoryOnly,true);assert.equal(result.written,false);assert.equal(result.patched,false);assert.equal(result.code,undefined);assert.equal(result.sha256,undefined);
  assert.deepEqual(result.entries,[{name:'empty.apk',path:'empty.apk',kind:'folder'},{name:'src',path:'src',kind:'folder'}]);
  const receipt=f.controller.action('local_file_inspect',{id:folder.id,file},result);assert.equal(receipt.success,true);assert.equal(receipt.resultType,'directory_inventory');assert.equal(receipt.executedTool,'local_file_list');assert.equal(receipt.read,false);assert.equal(receipt.contentAvailable,false);assert.equal(receipt.content,undefined);assert.deepEqual(receipt.entries,result.entries);assert.match(receipt.message,/No file contents were read/);
 }
 const nested=await f.execute('local_file_inspect',{id:folder.id,file:'src/'},[folder.id]);assert.equal(nested.path,path.join(f.originals,'src'));assert.deepEqual(nested.entries,[{name:'main.js',path:'src/main.js',kind:'file'}]);
 const empty=await f.execute('local_file_inspect',{id:folder.id,file:'empty.apk'},[folder.id]);assert.equal(empty.resultType,'directory_inventory');assert.deepEqual(empty.entries,[]);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
 const child=await f.execute('local_file_open',{id:folder.id,file:nested.entries[0].path},[folder.id]);assert.equal(child.content,'export const actual = 3;\n');assert.equal(child.resultType,'text');assert.equal(await readFile(path.join(f.originals,'.env'),'utf8'),'FIXTURE_SECRET=unchanged');
});

test('folder inspection preserves list failures, cancellation and original-selection boundaries',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0],originalFiles=f.registry.files;
 f.registry.files=async()=>({success:false,status:'needs_context',code:'FIXTURE_LIST_UNAVAILABLE',message:'Listing unavailable',path:f.originals,relative:'',selectionId:folder.id,entries:[]});
 const failed=await f.execute('local_file_inspect',{id:folder.id},[folder.id]);assert.equal(failed.success,false);assert.equal(failed.code,'FIXTURE_LIST_UNAVAILABLE');assert.equal(failed.read,false);assert.equal(failed.content,null);assert.equal(failed.contentAvailable,false);assert.equal(f.controller.action('local_file_inspect',{id:folder.id},failed).success,false);
 f.registry.files=originalFiles;const before=new AbortController();before.abort();await assert.rejects(f.execute('local_file_inspect',{id:folder.id},[folder.id],{signal:before.signal}),{name:'AbortError'});
 const during=new AbortController();f.registry.files=async(...args)=>{const result=await originalFiles(...args);during.abort();return result;};await assert.rejects(f.execute('local_file_inspect',{id:folder.id},[folder.id],{signal:during.signal}),{name:'AbortError'});f.registry.files=originalFiles;
 await assert.rejects(f.execute('local_file_inspect',{id:folder.id},[]),error=>error.status===403);
 for(const file of ['../outside',f.originals])await assert.rejects(f.execute('local_file_inspect',{id:folder.id,file},[folder.id]),/relative path|selected original/);
 const outside=path.join(f.root,'outside');await mkdir(outside);await symlink(outside,path.join(f.originals,'outside-link'),process.platform==='win32'?'junction':'dir');await assert.rejects(f.execute('local_file_inspect',{id:folder.id,file:'outside-link'},[folder.id]),/link leaves|selected original/);
 assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('folder inspection rejects a same-kind replacement during inventory collection',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0],target=path.join(f.originals,'src');await mkdir(target);await writeFile(path.join(target,'old.txt'),'Original content');
 const originalFiles=f.registry.files;f.registry.files=async(...args)=>{await rename(target,path.join(f.originals,'moved-src'));await mkdir(target);await writeFile(path.join(target,'new.txt'),'External replacement');return await originalFiles(...args);};
 await assert.rejects(f.execute('local_file_inspect',{id:folder.id,file:'src'},[folder.id]),error=>error.code==='LOCAL_INSPECTION_CHANGED'&&error.status===409);
 assert.equal(await readFile(path.join(f.originals,'moved-src','old.txt'),'utf8'),'Original content');assert.equal(await readFile(path.join(target,'new.txt'),'utf8'),'External replacement');assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('read tools correct a wrong selected-file ID only to the exact unique attached folder target',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt'),src=path.join(f.originals,'src');await writeFile(marker,'Original selected file.');await mkdir(src);await writeFile(path.join(src,'main.js'),'export const answer = 42;\n');
 const [file,folder]=(await f.registry.select([marker,f.originals])).items,ids=[file.id,folder.id];
 for(const [name,relative] of [['local_file_open','src/'],['local_file_list','src\\'],['local_file_inspect','src/main.js'],['local_file_read','src/main.js']]){
  const args={id:file.id,file:relative},result=await f.execute(name,args,ids,{readOnly:true});
  assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.selectionId,folder.id);assert.equal(result.path,path.join(f.originals,relative.replace(/[\\/]+$/,'').replaceAll('/',path.sep)));assert.deepEqual(result.originalArguments,args);assert.deepEqual(args,{id:file.id,file:relative});
  assert.equal(result.effectiveArguments.id,folder.id);assert.equal(result.selectionCorrection.previousSelectionId,file.id);assert.equal(result.selectionCorrection.selectionId,folder.id);assert.equal(result.selectionCorrection.path,result.path);assert.deepEqual(result.selectionCorrection.matchedSelectionIds,[folder.id]);
  const action=f.controller.action(name,args,result);assert.equal(action.selectionId,folder.id);assert.deepEqual(action.originalArguments,args);assert.deepEqual(action.effectiveArguments,result.effectiveArguments);assert.deepEqual(action.selectionCorrection,result.selectionCorrection);
  if(name==='local_file_read')assert.equal(result.content,'export const answer = 42;\n');
  if(name==='local_file_open'){assert.equal(result.resultType,'directory_inventory');assert.deepEqual(result.entries,[{name:'main.js',path:'src/main.js',kind:'file'}]);assert.equal(result.read,false);assert.equal(result.content,null);}
 }
 assert.equal(await readFile(marker,'utf8'),'Original selected file.');assert.equal(f.mutationCalls(),0);
});

test('different canonical matches return explicit choices without opening an arbitrary target',async t=>{
 const f=await fixture(t),other=path.join(f.root,'other'),marker=path.join(f.originals,'notes.txt');await mkdir(other);await mkdir(path.join(f.originals,'src'));await mkdir(path.join(other,'src'));await writeFile(marker,'Selected file.');await writeFile(path.join(f.originals,'src','a.txt'),'First.');await writeFile(path.join(other,'src','b.txt'),'Second.');
 const [file,first,second]=(await f.registry.select([marker,f.originals,other])).items,ids=[file.id,first.id,second.id],args={id:file.id,file:'src/'};
 const result=await f.execute('local_file_open',args,ids);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_SELECTION_AMBIGUOUS');assert.equal(result.status,'needs_context');assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.nextTool,undefined);assert.equal(result.selectionCorrection,undefined);assert.deepEqual(result.originalArguments,args);
 assert.deepEqual(result.candidates.map(candidate=>candidate.path),[path.join(f.originals,'src'),path.join(other,'src')]);assert.deepEqual(result.candidates.map(candidate=>candidate.nextTool),[{name:'local_file_open',arguments:{id:first.id,file:'src'}},{name:'local_file_open',arguments:{id:second.id,file:'src'}}]);assert.equal(result.selectedRoots.length,3);assert.equal(f.listCalls(),0);assert.equal(f.readCalls(),0);
 const action=f.controller.action('local_file_open',args,result);assert.equal(action.success,false);assert.deepEqual(action.candidates,result.candidates);assert.deepEqual(action.selectedRoots,result.selectedRoots);
 const chosen=result.candidates[1].nextTool,opened=await f.execute(chosen.name,chosen.arguments,ids);assert.equal(opened.success,true);assert.equal(opened.path,path.join(other,'src'));assert.deepEqual(opened.entries.map(entry=>entry.name),['b.txt']);assert.equal(opened.selectionCorrection,undefined);
});

test('unresolved child paths report actual attached roots without searching backups or unselected roots',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt'),unselected=path.join(f.root,'unselected');await writeFile(marker,'Selected file.');await mkdir(path.join(f.originals,'backup','src'),{recursive:true});await mkdir(path.join(unselected,'src'),{recursive:true});
 const [file,folder,excluded]=(await f.registry.select([marker,f.originals,unselected])).items,ids=[file.id,folder.id],args={id:file.id,file:'src/'};
 const result=await f.execute('local_file_open',args,ids);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_SELECTION_CHILD_UNRESOLVED');assert.equal(result.status,'needs_context');assert.deepEqual(result.candidates,[]);assert.equal(result.fileParent,f.originals);assert.deepEqual(result.selectedRoots.map(root=>root.id),ids);assert.ok(!result.selectedRoots.some(root=>root.id===excluded.id));assert.equal(result.nextTool,undefined);assert.doesNotMatch(result.guidance,/local_fs_list/);assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(f.listCalls(),0);assert.equal(f.readCalls(),0);
 const computer=await f.execute('local_file_open',args,ids,{availableTools:['local_fs_list']});assert.deepEqual(computer.nextTool,{name:'local_fs_list',arguments:{path:f.originals}});assert.equal(computer.selectionCorrection,undefined);
 await writeFile(path.join(f.originals,'src'),'A file cannot satisfy a directory listing.');const wrongKind=await f.execute('local_file_list',{id:file.id,file:'src'},ids);assert.equal(wrongKind.code,'LOCAL_SELECTION_CHILD_UNRESOLVED');assert.deepEqual(wrongKind.candidates,[]);assert.equal(wrongKind.observations[0].code,'LOCAL_FILE_KIND_MISMATCH');assert.equal(wrongKind.observations[0].actualKind,'file');assert.equal(f.readCalls(),0);
});

test('selection correction never changes mutations, archive operations or exact selected-file calls',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt'),bytes=emptyMembers(['assets/config.json']);await writeFile(marker,'Keep selected original.');await mkdir(path.join(f.originals,'src'));await writeFile(path.join(f.originals,'src','main.js'),'Keep child original.');await writeFile(path.join(f.originals,'base.apk'),bytes);
 const [file,folder]=(await f.registry.select([marker,f.originals])).items,ids=[file.id,folder.id];
 for(const [name,args] of [['local_file_write',{file:'src/main.js',content:'Overwrite',expectedSha256:null}],['local_file_patch',{file:'src/main.js',search:'Keep',replacement:'Overwrite'}],['local_file_archive_list',{file:'base.apk'}],['local_file_archive_find',{file:'base.apk',entry:'assets/config.json'}]])await assert.rejects(f.execute(name,{id:file.id,...args},ids),/only the chosen original/);
 for(const args of [{id:file.id},{id:file.id,file:''},{id:file.id,file:'.'},{id:file.id,file:'notes.txt'},{id:file.id,file:marker}]){const result=await f.execute('local_file_open',args,ids);assert.equal(result.content,'Keep selected original.');assert.equal(result.selectionId,file.id);assert.equal(result.selectionCorrection,undefined);assert.equal(result.originalArguments,undefined);}
 assert.equal(await readFile(path.join(f.originals,'src','main.js'),'utf8'),'Keep child original.');assert.deepEqual(await readFile(path.join(f.originals,'base.apk')),bytes);assert.equal(f.mutationCalls(),0);
 const virtual=await f.execute('local_file_open',{id:file.id,file:'base.apk/assets/config.json'},ids);assert.equal(virtual.code,'LOCAL_SELECTION_CHILD_UNRESOLVED');assert.equal(virtual.selectionCorrection,undefined);assert.equal(virtual.observations[0].code,'LOCAL_FILE_PATH_ANCESTOR');assert.equal(virtual.content,null);
});

test('attached folder aliases resolving to the same canonical target count as one match',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt'),nested=path.join(f.originals,'nested'),src=path.join(nested,'src');await writeFile(marker,'Selected file.');await mkdir(src,{recursive:true});await writeFile(path.join(src,'main.js'),'Canonical child.');await symlink(src,path.join(f.originals,'src'),process.platform==='win32'?'junction':'dir');
 const [file,outer,inner]=(await f.registry.select([marker,f.originals,nested])).items,ids=[file.id,outer.id,inner.id,outer.id];
 const result=await f.execute('local_file_open',{id:file.id,file:'src/main.js'},ids);assert.equal(result.success,true);assert.equal(result.content,'Canonical child.');assert.equal(result.path,path.join(src,'main.js'));assert.equal(result.effectiveArguments.file,'nested/src/main.js');assert.deepEqual(result.selectionCorrection.matchedSelectionIds,[outer.id,inner.id]);assert.equal(f.readCalls(),1);assert.equal(f.mutationCalls(),0);
});

test('invalid relative paths reject before probing other attachments and protected children stay protected',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt');await writeFile(marker,'Selected file.');await writeFile(path.join(f.originals,'.env'),'DUMMY_FIXTURE_SECRET=keep');const [file,folder]=(await f.registry.select([marker,f.originals])).items,ids=[file.id,folder.id];let probes=0;
 const observed={...f.registry,resolve:async(id,...args)=>{if(id===folder.id)probes++;return await f.registry.resolve(id,...args);}},controller=createLocalEditController({localFiles:async()=>observed});
 for(const relative of ['../src','src/../','src//child','/','\\','C:\\outside',path.join(f.originals,'src'),'src\0child'])await assert.rejects(controller.execute({function:{name:'local_file_open',arguments:{id:file.id,file:relative}}},{ids}),/relative path|inside/);
 assert.equal(probes,0);await assert.rejects(f.execute('local_file_open',{id:file.id,file:'.env'},ids),/Credential/);assert.equal(await readFile(path.join(f.originals,'.env'),'utf8'),'DUMMY_FIXTURE_SECRET=keep');assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('selection correction respects cancellation before and during candidate probing',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt');await writeFile(marker,'Selected file.');await mkdir(path.join(f.originals,'src'));const [file,folder]=(await f.registry.select([marker,f.originals])).items,ids=[file.id,folder.id],before=new AbortController();before.abort();
 await assert.rejects(f.execute('local_file_open',{id:file.id,file:'src/'},ids,{signal:before.signal}),{name:'AbortError'});
 const during=new AbortController();let reads=0,lists=0;const observed={...f.registry,resolve:async(id,...args)=>{const target=await f.registry.resolve(id,...args);if(id===folder.id)during.abort();return target;},read:async(...args)=>{reads++;return await f.registry.read(...args);},files:async(...args)=>{lists++;return await f.registry.files(...args);}},controller=createLocalEditController({localFiles:async()=>observed});
 await assert.rejects(controller.execute({function:{name:'local_file_open',arguments:{id:file.id,file:'src/'}}},{ids,signal:during.signal}),{name:'AbortError'});assert.equal(reads,0);assert.equal(lists,0);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('a matched file replaced before dispatch cannot be returned as a corrected read',async t=>{
 const f=await fixture(t),marker=path.join(f.originals,'notes.txt'),target=path.join(f.originals,'child.txt');await writeFile(marker,'Selected file.');await writeFile(target,'Initial child.');const [file,folder]=(await f.registry.select([marker,f.originals])).items,ids=[file.id,folder.id];let resolves=0,reads=0;
 const observed={...f.registry,resolve:async(id,...args)=>{if(id===folder.id&&++resolves===2){await rename(target,path.join(f.originals,'old-child.txt'));await writeFile(target,'Replacement child.');}return await f.registry.resolve(id,...args);},read:async(...args)=>{reads++;return await f.registry.read(...args);}},controller=createLocalEditController({localFiles:async()=>observed});
 await assert.rejects(controller.execute({function:{name:'local_file_open',arguments:{id:file.id,file:'child.txt'}}},{ids}),error=>error.code==='LOCAL_SELECTION_TARGET_CHANGED'&&error.originalArguments.id===file.id&&error.effectiveArguments.id===folder.id);assert.equal(reads,0);assert.equal(await readFile(target,'utf8'),'Replacement child.');assert.equal(await readFile(path.join(f.originals,'old-child.txt'),'utf8'),'Initial child.');
});

test('opening a folder does not make a directory writable or patchable as UTF-8 text',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0];await mkdir(path.join(f.originals,'src'));await writeFile(path.join(f.originals,'src','keep.txt'),'Keep this source.\n');
 const listed=await f.execute('local_file_open',{id:folder.id,file:'src'},[folder.id]);assert.equal(listed.success,true);assert.equal(listed.resultType,'directory_inventory');
 for(const [name,values] of [['local_file_write',{content:'must not replace folder',expectedSha256:null}],['local_file_patch',{search:'Keep',replacement:'Changed'}]]){
  const result=await f.execute(name,{id:folder.id,file:'src',...values},[folder.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_KIND_MISMATCH');assert.equal(result.actualKind,'folder');assert.equal(result.read,false);assert.equal(result.written,false);assert.equal(result.patched,false);
 }
 assert.equal((await lstat(path.join(f.originals,'src'))).isDirectory(),true);assert.equal(await readFile(path.join(f.originals,'src','keep.txt'),'utf8'),'Keep this source.\n');assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('a directory replaced with a file before listing cannot become a successful directory inventory',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0],target=path.join(f.originals,'src');await mkdir(target);await writeFile(path.join(target,'keep.txt'),'Original child.\n');
 const originalFiles=f.registry.files;f.registry.files=async(...args)=>{await rename(target,path.join(f.originals,'moved-src'));await writeFile(target,'EXTERNALLY_REPLACED_DIRECTORY');return await originalFiles(...args);};
 let result;try{result=await f.execute('local_file_open',{id:folder.id,file:'src'},[folder.id]);}catch(error){assert.ok(error.code==='LOCAL_INSPECTION_CHANGED'||error.status===409,JSON.stringify({code:error.code,status:error.status,message:error.message}));}
 if(result){assert.equal(result.success,false,JSON.stringify(result));assert.ok(['LOCAL_FILE_KIND_MISMATCH','LOCAL_INSPECTION_CHANGED'].includes(result.code));assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.contentAvailable,false);assert.equal(f.controller.action('local_file_open',{id:folder.id,file:'src'},result).success,false);}
 assert.equal(await readFile(target,'utf8'),'EXTERNALLY_REPLACED_DIRECTORY');assert.equal(await readFile(path.join(f.originals,'moved-src','keep.txt'),'utf8'),'Original child.\n');assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('typed opening routes ZIP signatures to honest partial inventory without a failed text read',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'source.txt'),bytes=emptyMembers(Array.from({length:205},(_,i)=>'assets/'+i+'.txt'));await writeFile(file,bytes);const folder=(await f.registry.select([f.originals])).items[0],args={id:folder.id,file:'source.txt',start:2,count:1};
 const result=await f.execute('local_file_open',args,[folder.id],{readOnly:true,run:false});
 assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.resultType,'archive_inventory');assert.equal(result.executedTool,'local_file_archive_list');assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.contentAvailable,false);assert.equal(result.metadataOnly,true);assert.equal(result.inventoryOnly,true);assert.equal(result.totalEntries,205);assert.equal(result.entries.length,200);assert.equal(result.hasMore,true);assert.equal(result.nextOffset,200);assert.deepEqual(result.ignoredTextRange,{start:2,count:1});assert.equal(result.memberPayloadsOpened,false);assert.equal(result.memberPayloadsDecoded,false);assert.equal(result.extracted,false);assert.equal(result.written,false);assert.equal(result.patched,false);assert.equal(result.code,undefined);assert.equal(result.sha256,undefined);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);assert.equal(result.fileVersion,result.inspection.fileVersion);
 const action=f.controller.action('local_file_open',args,result);assert.equal(action.success,true);assert.equal(action.resultType,'archive_inventory');assert.equal(action.executedTool,'local_file_archive_list');assert.equal(action.read,false);assert.equal(action.contentAvailable,false);assert.equal(action.content,undefined);assert.equal(action.hasMore,true);assert.equal(action.totalEntries,205);assert.equal(action.memberPayloadsOpened,false);assert.match(action.message,/no member contents/);assert.deepEqual(await readFile(file),bytes);
});

test('typed opening distinguishes binary metadata from decoded contents including late validation failure',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0];
 for(const [file,bytes] of [['unknown.bin',Buffer.from([0,1,2])],['wide.txt',Buffer.from([255,254,65,0])],['late.txt',Buffer.concat([Buffer.alloc(65537,65),Buffer.from([255])])]]){
  await writeFile(path.join(f.originals,file),bytes);const result=await f.execute('local_file_open',{id:folder.id,file},[folder.id]);
  assert.equal(result.success,true);assert.equal(result.resultType,'file_metadata');assert.equal(result.executedTool,'local_file_inspect');assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.contentAvailable,false);assert.equal(result.metadataOnly,true);assert.equal(result.textCompatible,false);assert.equal(result.sha256,undefined);assert.equal(result.written,false);assert.equal(result.patched,false);assert.deepEqual(await readFile(path.join(f.originals,file)),bytes);
  if(file==='late.txt'){assert.equal(result.textValidation,'failed');assert.equal(result.textReadAttempted,true);assert.match(result.message,/full UTF-8 validation failed/);}
 }
 assert.equal(f.readCalls(),1);assert.equal(f.mutationCalls(),0);
});

test('typed opening retains missing-child creation semantics and original selection boundaries',async t=>{
 const f=await fixture(t),folder=(await f.registry.select([f.originals])).items[0],args={id:folder.id,file:'nested/new.txt'};
 const result=await f.execute('local_file_open',args,[folder.id]);assert.equal(result.success,true);assert.equal(result.resultType,'missing');assert.equal(result.exists,false);assert.equal(result.content,null);assert.equal(result.sha256,null);assert.equal(result.read,false);assert.equal(result.contentAvailable,false);assert.equal(result.written,false);
 assert.equal((await f.execute('local_file_write',{...args,content:'created source',expectedSha256:result.sha256},[folder.id])).success,true);
 for(const file of ['../outside.txt',path.join(f.originals,'nested/new.txt'),'.env'])await assert.rejects(f.execute('local_file_open',{id:folder.id,file},[folder.id]),/relative path|Credential|selected original/);
 await assert.rejects(f.execute('local_file_open',args,[]),error=>error.status===403);
 const item=(await f.registry.select([path.join(f.originals,'nested/new.txt')])).items[0];await rm(item.path);await assert.rejects(f.execute('local_file_open',{id:item.id},[item.id]),error=>error.status===409);
});

test('typed opening preserves corrupt archive and missing helper failures instead of claiming inventory success',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'corrupt.apk');await writeFile(file,Buffer.from([0x50,0x4b,3,4,0,1]));const item=(await f.registry.select([file])).items[0];
 const corrupt=await f.execute('local_file_open',{id:item.id},[item.id]);assert.equal(corrupt.success,false);assert.equal(corrupt.resultType,'archive_inventory');assert.equal(corrupt.read,false);assert.equal(corrupt.contentAvailable,false);assert.ok(corrupt.code);assert.equal(corrupt.entries,undefined);assert.equal(f.controller.action('local_file_open',{id:item.id},corrupt).success,false);
 const missing=await fixture(t,{pythonCommand:()=>[path.join(f.root,'no-such-python.exe'),[]]}),zip=path.join(missing.originals,'valid.zip');await writeFile(zip,emptyMembers(['a.txt']));const selected=(await missing.registry.select([zip])).items[0];
 const unavailable=await missing.execute('local_file_open',{id:selected.id},[selected.id]);assert.equal(unavailable.success,false);assert.equal(unavailable.code,'LOCAL_ARCHIVE_PYTHON_MISSING');assert.equal(unavailable.resultType,'archive_inventory');assert.equal(unavailable.read,false);assert.equal(unavailable.content,null);assert.equal(unavailable.contentAvailable,false);assert.equal(unavailable.status,'needs_setup');assert.equal(f.readCalls(),0);assert.equal(missing.readCalls(),0);
});

test('typed opening rejects mixed-version text when the original changes during its read',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'source.txt');await writeFile(file,'first version');const folder=(await f.registry.select([f.originals])).items[0],read=f.registry.read;
 f.registry.read=async(...args)=>{const result=await read(...args);await writeFile(file,'changed outside while read completed');return result;};
 await assert.rejects(f.execute('local_file_open',{id:folder.id,file:'source.txt'},[folder.id]),error=>error.code==='LOCAL_INSPECTION_CHANGED');assert.equal(await readFile(file,'utf8'),'changed outside while read completed');assert.equal(f.mutationCalls(),0);
});

test('exact archive lookup is an available read-only tool with separate archive and entry arguments',async t=>{
 const f=await fixture(t),bytes=emptyMembers(['assets/app.config','assets/app.config.backup']),full=path.join(f.originals,'base.apk');await writeFile(full,bytes);const folder=(await f.registry.select([f.originals])).items[0];
 const definition=LOCAL_EDIT_TOOLS.find(tool=>tool.function.name==='local_file_archive_find').function;
 assert.deepEqual(definition.parameters.required,['id','entry']);assert.equal(definition.parameters.properties.entry.type,'string');assert.match(definition.description,/case-sensitive/);assert.match(definition.description,/does not read/);
 const args={id:folder.id,file:'base.apk',entry:'assets/app.config'},result=await f.execute(definition.name,args,[folder.id],{readOnly:true,run:false});
 assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.exists,true);assert.equal(result.unique,true);assert.equal(result.locationKind,'archive_entry');assert.equal(result.matchedEntries,1);assert.deepEqual(result.entries.map(entry=>entry.name),['assets/app.config']);assert.equal(result.file,'base.apk');assert.equal(result.path,full);
 assert.deepEqual(result.archiveReference,{selectionId:folder.id,file:'base.apk',entry:'assets/app.config',filesystemPath:null});
 const listed=await f.execute('local_file_archive_list',{id:folder.id,file:'base.apk',prefix:'assets/'},[folder.id],{readOnly:true});assert.deepEqual(listed.entries.find(entry=>entry.name===args.entry).archiveReference,result.archiveReference);
 assert.equal(result.metadataOnly,true);assert.equal(result.inventoryOnly,true);assert.equal(result.memberPayloadsOpened,false);assert.equal(result.memberPayloadsDecoded,false);assert.equal(result.extracted,false);assert.equal(result.content,undefined);
 const receipt=f.controller.action(definition.name,args,result,{role:'researcher'});assert.equal(receipt.kind,'read');assert.equal(receipt.agentRole,'researcher');assert.equal(receipt.locationKind,'archive_entry');assert.equal(receipt.entry,args.entry);assert.equal(receipt.relativeFile,'base.apk');assert.equal(receipt.path,full);assert.deepEqual(receipt.archiveReference,result.archiveReference);assert.deepEqual(receipt.entries,result.entries);assert.equal(receipt.memberPayloadsOpened,false);
 assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);assert.deepEqual(await readFile(full),bytes);assert.equal(await lstat(path.join(f.originals,'assets')).catch(()=>null),null);
});

test('exact archive lookup preserves absent and duplicate results without inventing a filesystem read',async t=>{
 const f=await fixture(t),bytes=emptyMembers(['assets/app.config','assets/duplicate','assets/duplicate']),full=path.join(f.originals,'base.apk');await writeFile(full,bytes);const selected=(await f.registry.select([full])).items[0];
 for(const entry of ['assets/missing','Assets/app.config','assets/app']){
  const args={id:selected.id,entry},result=await f.execute('local_file_archive_find',args,[selected.id],{readOnly:true});
  assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.exists,false);assert.equal(result.unique,false);assert.equal(result.locationKind,'missing_archive_entry');assert.equal(result.matchedEntries,0);assert.deepEqual(result.entries,[]);assert.equal(result.content,undefined);assert.equal(result.archiveReference.filesystemPath,null);
  const receipt=f.controller.action('local_file_archive_find',args,result);assert.equal(receipt.exists,false);assert.equal(receipt.locationKind,'missing_archive_entry');assert.equal(receipt.unique,false);assert.equal(receipt.path,full);assert.equal(receipt.entry,entry);
 }
 const duplicate=await f.execute('local_file_archive_find',{id:selected.id,entry:'assets/duplicate'},[selected.id]);assert.equal(duplicate.success,true);assert.equal(duplicate.exists,true);assert.equal(duplicate.unique,false);assert.equal(duplicate.locationKind,'ambiguous_archive_entry');assert.equal(duplicate.code,'LOCAL_ARCHIVE_ENTRY_AMBIGUOUS');assert.equal(duplicate.matchedEntries,2);assert.equal(duplicate.entries.length,2);
 assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);assert.deepEqual(await readFile(full),bytes);
});

test('archive lookup preserves selected-original scope and reports real missing or folder archive targets',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'base.apk');await writeFile(full,emptyMembers(['assets/app.config']));await mkdir(path.join(f.originals,'nested'));const folder=(await f.registry.select([f.originals])).items[0];
 await assert.rejects(f.execute('local_file_archive_find',{id:folder.id,file:'base.apk',entry:'assets/app.config'},[]),error=>error.status===403);
 for(const entry of [undefined,'','bad\0name'])await assert.rejects(f.execute('local_file_archive_find',{id:folder.id,file:'base.apk',entry},[folder.id]),error=>error.code==='LOCAL_ARCHIVE_INPUT');
 for(const file of ['../outside.apk',full,'.env'])await assert.rejects(f.execute('local_file_archive_find',{id:folder.id,file,entry:'assets/app.config'},[folder.id]),/relative path|Credential|selected original folder/);
 const missing=await f.execute('local_file_archive_find',{id:folder.id,file:'missing.apk',entry:'assets/app.config'},[folder.id]);assert.equal(missing.success,false);assert.equal(missing.exists,false);assert.equal(missing.code,'LOCAL_FILE_MISSING');assert.equal(missing.file,'missing.apk');
 const directory=await f.execute('local_file_archive_find',{id:folder.id,file:'nested',entry:'assets/app.config'},[folder.id]);assert.equal(directory.success,false);assert.equal(directory.code,'LOCAL_FILE_KIND_MISMATCH');assert.equal(directory.actualKind,'folder');assert.equal(directory.expectedKind,'file');
 const virtual=await f.execute('local_file_archive_find',{id:folder.id,file:'base.apk/assets/app.config',entry:'assets/app.config'},[folder.id]);assert.equal(virtual.success,false);assert.equal(virtual.code,'LOCAL_FILE_PATH_ANCESTOR');assert.equal(virtual.virtualEntryVerified,false);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('APK signature routes text reads to archive metadata before allocating the complete binary',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk'),bytes=Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.alloc(65536,0)]);await writeFile(file,bytes);
 const item=(await f.registry.select([file])).items[0];
 await assert.rejects(f.execute('local_file_read',{id:item.id,count:0},[item.id]),/positive integer/);
 const result=await f.execute('local_file_read',{id:item.id},[item.id]);
 assert.equal(result.success,false);assert.equal(result.recoverable,true);assert.equal(result.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(result.status,'unsupported_format');assert.equal(result.exists,true);assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.textCompatible,false);assert.equal(result.path,file);assert.equal(f.readCalls(),0);
 assert.deepEqual(result.nextTool,{name:'local_file_archive_list',arguments:{id:item.id,file:''}});assert.match(result.guidance,/does not provide live data/);assert.equal(result.inspection.archiveCandidate,true);assert.deepEqual(await readFile(file),bytes);
 const action=f.controller.action('local_file_read',{id:item.id},result,{role:'researcher'});assert.equal(action.kind,'read');assert.equal(action.success,false);assert.equal(action.code,'LOCAL_FILE_TEXT_FORMAT');assert.deepEqual(action.nextTool,result.nextTool);assert.equal(action.inspection.archiveCandidate,true);
});

test('generic binary and UTF-16 files route to format inspection without pretending text was read',async t=>{
 const f=await fixture(t);
 for(const [name,bytes] of [['unknown.bin',Buffer.from([0,1,2,255])],['utf16.txt',Buffer.from([255,254,65,0,66,0])]]){
  const file=path.join(f.originals,name);await writeFile(file,bytes);const item=(await f.registry.select([file])).items[0];
  const result=await f.execute('local_file_read',{id:item.id},[item.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_TEXT_FORMAT');assert.deepEqual(result.nextTool,{name:'local_file_inspect',arguments:{id:item.id,file:''}});assert.equal(result.content,null);assert.equal(f.readCalls(),0);assert.deepEqual(await readFile(file),bytes);
 }
});

test('UTF-8 text still reads fully, and known-binary text writes and patches remain rejected',async t=>{
 const f=await fixture(t),text=path.join(f.originals,'source.js'),content='const value = "original";\n'.repeat(4000);await writeFile(text,content);const item=(await f.registry.select([text])).items[0];
 const result=await f.execute('local_file_read',{id:item.id},[item.id]);assert.equal(result.success,true);assert.equal(result.content,content);assert.equal(result.complete,true);assert.equal(result.truncated,false);assert.equal(f.readCalls(),1);
 const binary=path.join(f.originals,'base.apk'),bytes=Buffer.from([0x50,0x4b,3,4,0,1,255]);await writeFile(binary,bytes);const chosen=(await f.registry.select([binary])).items[0];
 for(const [name,args] of [['local_file_write',{content:'replacement',expectedSha256:null}],['local_file_patch',{search:'PK',replacement:'text'}]]){
  const result=await f.execute(name,{id:chosen.id,...args},[chosen.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(result.written,false);assert.equal(result.patched,false);assert.equal(result.content,null);assert.equal(result.fileVersion,result.inspection.fileVersion);assert.deepEqual(result.nextTool,{name:'local_file_archive_list',arguments:{id:chosen.id,file:''}});
  const action=f.controller.action(name,{id:chosen.id,...args},result);assert.equal(action.success,false);assert.equal(action.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(action.written,false);assert.match(action.message,/cannot be read, written or patched/);
 }
 assert.equal(f.readCalls(),1);assert.equal(f.mutationCalls(),0);
 assert.deepEqual(await readFile(binary),bytes);
});

test('typed full-text decoding failure is routed, while missing originals retain their actual error',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'late-invalid.txt'),bytes=Buffer.concat([Buffer.alloc(256*1024,65),Buffer.from([0xff])]);await writeFile(file,bytes);const item=(await f.registry.select([file])).items[0];
 const result=await f.execute('local_file_read',{id:item.id},[item.id]);assert.equal(result.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(result.success,false);assert.equal(result.content,null);assert.equal(result.read,false);assert.equal(result.textCompatible,false);assert.deepEqual(result.nextTool,{name:'local_file_inspect',arguments:{id:item.id,file:''}});
 await rm(file);await assert.rejects(f.execute('local_file_read',{id:item.id},[item.id]),error=>error.status===409);assert.equal(await lstat(file).catch(()=>null),null);
});

test('missing assets directory returns real nearest entries and creates no extracted folder',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'base.apk');await writeFile(file,Buffer.from([0x50,0x4b,3,4,0]));const folder=(await f.registry.select([f.originals])).items[0];
 const result=await f.execute('local_file_list',{id:folder.id,file:'missing/assets'},[folder.id]);assert.equal(result.success,false);assert.equal(result.recoverable,true);assert.equal(result.exists,false);assert.equal(result.code,'LOCAL_DIRECTORY_MISSING');assert.deepEqual(result.entries,[]);assert.equal(result.nearestExistingDirectory.path,f.originals);assert.deepEqual(result.nearestExistingDirectory.entries.map(item=>item.path),['base.apk']);assert.match(result.guidance,/local_file_archive_list/);assert.equal(await lstat(path.join(f.originals,'missing')).catch(()=>null),null);
 const read=await f.execute('local_file_read',{id:folder.id,file:'missing.txt'},[folder.id]);assert.equal(read.exists,false);assert.equal(read.success,true);assert.equal(read.sha256,null);
});

test('format inspection retains current selection, read-only and symlink boundaries',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'sample.bin');await writeFile(file,Buffer.from([0,1,2]));const item=(await f.registry.select([file])).items[0];
 for(const tool of ['local_file_inspect','local_file_archive_list'])await assert.rejects(f.execute(tool,{id:item.id},[]),error=>error.status===403);
 const inspected=await f.execute('local_file_inspect',{id:item.id},[item.id],{readOnly:true});assert.equal(inspected.success,true);assert.equal(inspected.textCompatible,false);
 const folder=(await f.registry.select([f.originals])).items[0],outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'binary.bin'),Buffer.from([0,2,3]));await symlink(outside,path.join(f.originals,'outside-link'),process.platform==='win32'?'junction':'dir');
 for(const tool of ['local_file_inspect','local_file_archive_list','local_file_read','local_file_list'])await assert.rejects(f.execute(tool,{id:folder.id,file:'outside-link/binary.bin'},[folder.id]),/link leaves|selected original/);
 await writeFile(path.join(f.originals,'.env'),'DUMMY_FIXTURE=never-expose');await assert.rejects(f.execute('local_file_inspect',{id:folder.id,file:'.env'},[folder.id]),/Credential/);
 assert.equal(LOCAL_EDIT_TOOLS.some(item=>item.function.name==='local_file_inspect'),true);assert.equal(LOCAL_EDIT_TOOLS.some(item=>item.function.name==='local_file_archive_list'),true);
});

test('missing guessed files return exact nearest inventory without substituting similarly named files',async t=>{
 const f=await fixture(t),bytes=Buffer.from([0x50,0x4b,3,4,0]);await writeFile(path.join(f.originals,'base.apk'),bytes);await mkdir(path.join(f.originals,'known'));await writeFile(path.join(f.originals,'known','readme.txt'),'fixture');const folder=(await f.registry.select([f.originals])).items[0];
 for(const tool of ['local_file_inspect','local_file_archive_list']){
  const result=await f.execute(tool,{id:folder.id,file:'guessed.apk'},[folder.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_MISSING');assert.equal(result.exists,false);assert.equal(result.file,'guessed.apk');assert.equal(result.path,path.join(f.originals,'guessed.apk'));assert.equal(result.written,false);assert.deepEqual(result.nearestExistingDirectory.entries.map(entry=>entry.path),['known','base.apk']);assert.deepEqual(result.nextTool,{name:'local_file_list',arguments:{id:folder.id,file:''}});assert.equal(await lstat(result.path).catch(()=>null),null);
  const listed=await f.execute(result.nextTool.name,result.nextTool.arguments,[folder.id]);assert.equal(listed.success,true);assert.deepEqual(listed.entries,result.nearestExistingDirectory.entries);
 }
 const nested=await f.execute('local_file_inspect',{id:folder.id,file:'known/missing/guessed.apk'},[folder.id]);assert.equal(nested.code,'LOCAL_FILE_MISSING');assert.equal(nested.nearestExistingDirectory.relative,'known');assert.deepEqual(nested.nearestExistingDirectory.entries.map(entry=>entry.path),['known/readme.txt']);assert.deepEqual(nested.nextTool,{name:'local_file_list',arguments:{id:folder.id,file:'known'}});
 const virtual=await f.execute('local_file_list',{id:folder.id,file:'assets/app.config'},[folder.id]);assert.equal(virtual.code,'LOCAL_DIRECTORY_MISSING');assert.deepEqual(virtual.nextTool,{name:'local_file_list',arguments:{id:folder.id,file:''}});assert.match(virtual.message,/archive entries/);assert.equal(await lstat(path.join(f.originals,'assets')).catch(()=>null),null);assert.deepEqual(await readFile(path.join(f.originals,'base.apk')),bytes);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('file and folder tool mismatches identify the real kind and provide an exact valid next tool',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'source.txt'),'original');await mkdir(path.join(f.originals,'nested'));const folder=(await f.registry.select([f.originals])).items[0];
 const listed=await f.execute('local_file_list',{id:folder.id,file:'source.txt'},[folder.id]);assert.equal(listed.success,false);assert.equal(listed.code,'LOCAL_FILE_KIND_MISMATCH');assert.equal(listed.actualKind,'file');assert.equal(listed.expectedKind,'folder');assert.deepEqual(listed.nextTool,{name:'local_file_inspect',arguments:{id:folder.id,file:'source.txt'}});assert.equal((await f.execute(listed.nextTool.name,listed.nextTool.arguments,[folder.id])).textCompatible,true);
 for(const tool of ['local_file_archive_list','local_file_read','local_file_write','local_file_patch']){
  const result=await f.execute(tool,{id:folder.id,file:'nested',content:'wrong',expectedSha256:null,search:'x',replacement:'y'},[folder.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_KIND_MISMATCH');assert.equal(result.actualKind,'folder');assert.equal(result.expectedKind,'file');assert.equal(result.written,false);assert.deepEqual(result.nextTool,{name:'local_file_list',arguments:{id:folder.id,file:'nested'}});assert.deepEqual((await f.execute(result.nextTool.name,result.nextTool.arguments,[folder.id])).entries,[]);
 }
 assert.equal(await readFile(path.join(f.originals,'source.txt'),'utf8'),'original');assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('recovery does not weaken path, credential, stale selection or late binary write boundaries',async t=>{
 const f=await fixture(t),late=Buffer.concat([Buffer.alloc(128*1024,65),Buffer.from([0])]);await writeFile(path.join(f.originals,'late.bin'),late);const folder=(await f.registry.select([f.originals])).items[0];
 for(const tool of ['local_file_inspect','local_file_archive_list','local_file_write','local_file_patch']){
  for(const file of ['../outside.bin',path.join(f.originals,'late.bin'),'.env'])await assert.rejects(f.execute(tool,{id:folder.id,file,content:'changed',expectedSha256:null,search:'A',replacement:'B'},[folder.id]),/relative path|Credential|selected original folder/);
 }
 for(const tool of ['local_file_write','local_file_patch']){
  const result=await f.execute(tool,{id:folder.id,file:'late.bin',content:'changed',expectedSha256:null,search:'A',replacement:'B'},[folder.id]);assert.equal(result.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(result.textCompatible,false);assert.equal(result.inspection.textValidation,'failed');assert.equal(result.written,false);assert.equal(result.patched,false);
 }
 assert.deepEqual(await readFile(path.join(f.originals,'late.bin')),late);assert.equal(f.mutationCalls(),0);
 const chosen=(await f.registry.select([path.join(f.originals,'late.bin')])).items[0];await rm(chosen.path);for(const tool of ['local_file_inspect','local_file_archive_list','local_file_write','local_file_patch'])await assert.rejects(f.execute(tool,{id:chosen.id,content:'changed',expectedSha256:null,search:'A',replacement:'B'},[chosen.id]),error=>error.status===409);assert.equal(await lstat(chosen.path).catch(()=>null),null);
});

test('a ZIP file ancestor returns its exact proven path and unverified virtual suffix for every local tool',async t=>{
 const f=await fixture(t),bytes=Buffer.from('504b0506000000000000000000000000000000000000','hex');await mkdir(path.join(f.originals,'packages'));const file=path.join(f.originals,'packages','base.apk');await writeFile(file,bytes);const folder=(await f.registry.select([f.originals])).items[0];
 for(const [index,tool] of ['local_file_list','local_file_inspect','local_file_archive_list','local_file_read','local_file_write','local_file_patch'].entries()){
  const suffix=index%2?'assets/app.manifest':'assets/app.config',relative='packages/base.apk/'+suffix,args={id:folder.id,file:index%2?relative.replaceAll('/','\\'):relative,content:'not applied',expectedSha256:null,search:'PK',replacement:'not applied'};
  const result=await f.execute(tool,args,[folder.id]);assert.equal(result.success,false);assert.equal(result.status,'needs_context');assert.equal(result.code,'LOCAL_FILE_PATH_ANCESTOR');assert.equal(result.file,relative);assert.equal(result.exists,false);assert.equal(result.ancestorExists,true);assert.deepEqual(result.ancestor,{file:'packages/base.apk',canonicalFile:'packages/base.apk',path:file,kind:'file'});assert.equal(result.requestedSuffix,suffix);assert.equal(result.virtualEntryVerified,false);assert.equal(result.inspection.archiveCandidate,true);assert.ok(result.inspection.fileVersion);assert.equal(result.content,null);assert.equal(result.read,false);assert.equal(result.written,false);assert.equal(result.patched,false);assert.match(result.message,/entry has not been verified/);assert.deepEqual(result.nextTool,{name:'local_file_archive_list',arguments:{id:folder.id,file:'packages/base.apk',prefix:suffix}});
  const action=f.controller.action(tool,args,result);assert.equal(action.success,false);assert.equal(action.code,'LOCAL_FILE_PATH_ANCESTOR');assert.deepEqual(action.ancestor,result.ancestor);assert.equal(action.requestedSuffix,suffix);assert.equal(action.virtualEntryVerified,false);
  if(index===0){const inventory=await f.execute(result.nextTool.name,result.nextTool.arguments,[folder.id]);assert.equal(inventory.success,true,JSON.stringify(inventory));assert.deepEqual(inventory.entries,[]);assert.equal(inventory.memberPayloadsOpened,false);assert.equal(inventory.memberPayloadsDecoded,false);}
 }
 await assert.rejects(f.registry.resolve(folder.id,'packages/base.apk/assets/app.config',{forWrite:true}),error=>error.code==='LOCAL_FILE_PATH_ANCESTOR'&&error.ancestor.file==='packages/base.apk'&&error.requestedSuffix==='assets/app.config');
 assert.deepEqual(await readFile(file),bytes);assert.equal((await lstat(file)).isFile(),true);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('an APK filename alone never routes a real non-archive file ancestor to archive tooling',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'ordinary.apk'),bytes=Buffer.from('Synthetic ordinary UTF-8 text, not a ZIP archive.');await writeFile(file,bytes);const folder=(await f.registry.select([f.originals])).items[0];
 const result=await f.execute('local_file_inspect',{id:folder.id,file:'ordinary.apk/assets/app.config'},[folder.id]);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FILE_PATH_ANCESTOR');assert.equal(result.inspection.archiveCandidate,false);assert.equal(result.inspection.textCompatible,true);assert.equal(result.virtualEntryVerified,false);assert.equal(result.requestedSuffix,'assets/app.config');assert.deepEqual(result.nextTool,{name:'local_file_inspect',arguments:{id:folder.id,file:'ordinary.apk'}});assert.match(result.message,/does not identify/);assert.equal((await f.execute(result.nextTool.name,result.nextTool.arguments,[folder.id])).format,'text');assert.deepEqual(await readFile(file),bytes);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});

test('file ancestor diagnostics preserve selected scope and never guess an alternative archive',async t=>{
 const f=await fixture(t),bytes=Buffer.from('504b0506000000000000000000000000000000000000','hex');await writeFile(path.join(f.originals,'base.apk'),bytes);const folder=(await f.registry.select([f.originals])).items[0];
 const outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'outside.apk'),bytes);await symlink(outside,path.join(f.originals,'outside-link'),process.platform==='win32'?'junction':'dir');
 for(const tool of ['local_file_list','local_file_inspect','local_file_archive_list','local_file_read','local_file_write','local_file_patch']){
  for(const file of ['outside-link/outside.apk/assets/app.config','base.apk/../assets/app.config','base.apk/.env'])await assert.rejects(f.execute(tool,{id:folder.id,file,content:'not applied',expectedSha256:null,search:'PK',replacement:'not applied'},[folder.id]),/link leaves|relative path must stay|Credential/);
  await assert.rejects(f.execute(tool,{id:folder.id,file:'base.apk/assets/app.config'},[]),error=>error.status===403);
 }
 const guessed=await f.execute('local_file_inspect',{id:folder.id,file:'guessed.apk/assets/app.config'},[folder.id]);assert.equal(guessed.code,'LOCAL_FILE_MISSING');assert.equal(guessed.ancestor,undefined);assert.equal(guessed.file,'guessed.apk/assets/app.config');assert.deepEqual(guessed.nextTool,{name:'local_file_list',arguments:{id:folder.id,file:''}});assert.equal(await lstat(path.join(f.originals,'guessed.apk')).catch(()=>null),null);
 const selected=(await f.registry.select([path.join(f.originals,'base.apk')])).items[0],unresolved=await f.execute('local_file_inspect',{id:selected.id,file:'other.apk/assets/app.config'},[selected.id]);assert.equal(unresolved.code,'LOCAL_SELECTION_CHILD_UNRESOLVED');assert.deepEqual(unresolved.candidates,[]);assert.equal(unresolved.selectionCorrection,undefined);assert.equal(unresolved.read,false);assert.deepEqual(await readFile(selected.path),bytes);assert.equal(f.readCalls(),0);assert.equal(f.mutationCalls(),0);
});
