import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat,symlink,rename,readdir} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalEditController} from '../tools/local-edit-controller.mjs';

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-root-prefix-')),original=path.join(root,'Selected-Project');await mkdir(original);
 const registry=createLocalFiles({home:path.join(root,'app')}),item=(await registry.select([original])).items[0],reads=[];
 const observed={...registry,read:async(...args)=>{reads.push(args);return await registry.read(...args);}};
 const controller=createLocalEditController({localFiles:async()=>observed});
 const execute=(tool,file,extra={},options={})=>controller.execute({function:{name:tool,arguments:{id:item.id,file,...extra}}},{ids:[item.id],readOnly:true,...options});
 t.after(async()=>{assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-root-prefix-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 return {root,original,registry,item,observed,controller,execute,reads};
}

test('a redundant selected-folder label lists the actual root and records its canonical arguments',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.original,'src'));await writeFile(path.join(f.original,'README.md'),'original source');
 const before=(await readdir(f.original)).sort();
 for(const input of [f.item.name,f.item.name+'/',f.item.name+'\\']){
  const result=await f.execute('local_file_list',input);assert.equal(result.success,true);assert.equal(result.path,f.original);assert.equal(result.file,'');assert.equal(result.relative,'');assert.deepEqual(result.entries.map(entry=>entry.name),['src','README.md']);
  assert.deepEqual(result.originalArguments,{id:f.item.id,file:input});assert.deepEqual(result.effectiveArguments,{id:f.item.id,file:''});assert.equal(result.pathCorrection.kind,'selected_folder_prefix');assert.equal(result.pathCorrection.removedPrefix,f.item.name);
  const action=f.controller.action('local_file_list',{id:f.item.id,file:input},result);assert.equal(action.success,true);assert.equal(action.relativeFile,'');assert.deepEqual(action.pathCorrection,result.pathCorrection);assert.deepEqual(action.effectiveArguments,result.effectiveArguments);
 }
 assert.deepEqual((await readdir(f.original)).sort(),before);assert.equal(f.reads.length,0);assert.equal(await lstat(path.join(f.original,f.item.name)).catch(()=>null),null);
});

test('a prefixed real source path opens actual text and leaves source bytes untouched',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.original,'src'));const filename=path.join(f.original,'src','main.txt'),content='line one\r\nline two\r\n';await writeFile(filename,content);
 const opened=await f.execute('local_file_open',f.item.name+'/src/main.txt',{start:2,count:1});assert.equal(opened.success,true);assert.equal(opened.resultType,'text');assert.equal(opened.content,'line two\r\n');assert.equal(opened.file,'src/main.txt');assert.equal(opened.path,filename);assert.equal(opened.read,true);assert.equal(opened.effectiveArguments.start,2);
 const inspected=await f.execute('local_file_inspect',f.item.name+'/src/main.txt');assert.equal(inspected.success,true);assert.equal(inspected.file,'src/main.txt');assert.equal(inspected.format,'text');
 const read=await f.execute('local_file_read',f.item.name+'/src/main.txt');assert.equal(read.content,content);assert.equal(read.sha256,opened.sha256);assert.equal(await readFile(filename,'utf8'),content);
});

test('folder prefixes accept separator variants and Windows filename case without rewriting child names',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.original,'Source'));await writeFile(path.join(f.original,'Source','Main.txt'),'source');
 const prefix=process.platform==='win32'?f.item.name.toUpperCase():f.item.name;
 for(const file of [prefix+'/Source/',prefix+'\\Source\\']){
  const result=await f.execute('local_file_open',file);assert.equal(result.success,true);assert.equal(result.resultType,'directory_inventory');assert.equal(result.file,'Source');assert.equal(result.read,false);assert.equal(result.pathCorrection.file,'Source');assert.equal(result.entries[0].path,'Source/Main.txt');
 }
});

test('a genuine same-name child is listed literally, even when a descendant exists only outside it',async t=>{
 const f=await fixture(t),child=path.join(f.original,f.item.name);await mkdir(child);await mkdir(path.join(f.original,'src'));await writeFile(path.join(child,'nested.txt'),'nested');
 const literal=await f.execute('local_file_list',f.item.name);assert.equal(literal.success,true);assert.equal(literal.path,child);assert.deepEqual(literal.entries.map(entry=>entry.name),['nested.txt']);assert.equal(literal.pathCorrection,undefined);
 const missing=await f.execute('local_file_list',f.item.name+'/src');assert.equal(missing.success,false);assert.equal(missing.code,'LOCAL_DIRECTORY_MISSING');assert.equal(missing.path,path.join(child,'src'));assert.equal(missing.pathCorrection,undefined);assert.equal(missing.nearestExistingDirectory.path,child);
});

test('a same-name real file or dangling link is never discarded as a root label',async t=>{
 const f=await fixture(t),child=path.join(f.original,f.item.name);await writeFile(child,'literal same-name file');
 const result=await f.execute('local_file_open',f.item.name);assert.equal(result.content,'literal same-name file');assert.equal(result.path,child);assert.equal(result.pathCorrection,undefined);
 await rm(child);await symlink(path.join(f.root,'missing-link-target'),child,process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.execute('local_file_list',f.item.name),error=>error.code==='ENOENT');assert.equal((await lstat(child)).isSymbolicLink(),true);assert.equal(f.reads.length,1);
});

test('a missing stripped target and repeated root labels do not fabricate a directory',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.original,'src'));
 for(const file of [f.item.name+'/absent',f.item.name+'/'+f.item.name,f.item.name+'/'+f.item.name+'/src']){
  const result=await f.execute('local_file_list',file);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_DIRECTORY_MISSING');assert.equal(result.pathCorrection,undefined);assert.equal(result.path,path.join(f.original,...file.split('/')));
 }
 assert.deepEqual(await readdir(f.original),['src']);
});

test('malformed and protected paths remain rejected before opening any corrected target',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.original,'src'));await writeFile(path.join(f.original,'src','main.txt'),'source');
 for(const suffix of ['/../src','//src','/./src','/.env','/src\0','/src/main.txt:stream'])await assert.rejects(f.execute('local_file_open',f.item.name+suffix),/relative path|Credential|filename/);
 await assert.rejects(f.execute('local_file_open',path.join(f.original,'src','main.txt')),/relative path/);
 assert.equal(f.reads.length,0);
});

test('correction cannot follow an escaped junction or choose an unselected folder',async t=>{
 const f=await fixture(t),outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'external.txt'),'outside fixture');await symlink(outside,path.join(f.original,'link'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.execute('local_file_open',f.item.name+'/link/external.txt'),/link leaves/);
 await assert.rejects(f.controller.execute({function:{name:'local_file_list',arguments:{id:f.item.id,file:f.item.name}}},{ids:[]}),error=>error.status===403);assert.equal(f.reads.length,0);
});

test('original write and patch calls never reuse read-only root-prefix correction',async t=>{
 const f=await fixture(t),filename=path.join(f.original,'main.txt');await writeFile(filename,'original');const original=await f.registry.read(f.item.id,'main.txt');
 const written=await f.execute('local_file_write',f.item.name+'/main.txt',{content:'replacement',expectedSha256:original.sha256},{readOnly:false});assert.equal(written.success,false);assert.equal(written.written,false);assert.equal(written.pathCorrection,undefined);
 const patched=await f.execute('local_file_patch',f.item.name+'/main.txt',{search:'original',replacement:'replacement',expectedSha256:original.sha256},{readOnly:false});assert.equal(patched.success,false);assert.equal(patched.pathCorrection,undefined);
 assert.equal(await readFile(filename,'utf8'),'original');assert.equal(await lstat(path.join(f.original,f.item.name)).catch(()=>null),null);
});

test('cancellation during prefix validation returns no corrected observation',async t=>{
 const f=await fixture(t),abort=new AbortController(),resolve=f.observed.resolve;
 f.observed.resolve=async(...args)=>{const result=await resolve(...args);abort.abort();return result;};
 await assert.rejects(f.execute('local_file_list',f.item.name,{}, {signal:abort.signal}),error=>error.name==='AbortError');assert.equal(f.reads.length,0);
});

test('a literal same-name child appearing while listing invalidates the corrected result',async t=>{
 const f=await fixture(t),files=f.observed.files;
 f.observed.files=async(...args)=>{const result=await files(...args);await mkdir(path.join(f.original,f.item.name));return result;};
 await assert.rejects(f.execute('local_file_list',f.item.name),error=>error.code==='LOCAL_FOLDER_PREFIX_CHANGED');assert.equal(f.reads.length,0);
});

test('replacement of a corrected file is detected before returning its content',async t=>{
 const f=await fixture(t),filename=path.join(f.original,'main.txt');await writeFile(filename,'old source');const read=f.observed.read;
 f.observed.read=async(...args)=>{const result=await read(...args);await rename(filename,path.join(f.original,'old.txt'));await writeFile(filename,'new source');return result;};
 await assert.rejects(f.execute('local_file_read',f.item.name+'/main.txt'),error=>error.code==='LOCAL_FOLDER_PREFIX_CHANGED');assert.equal(await readFile(filename,'utf8'),'new source');
});

test('archive file correction preserves virtual member arguments and truthful inventory',async t=>{
 const f=await fixture(t),bytes=Buffer.from('504b0506000000000000000000000000000000000000','hex'),filename=path.join(f.original,'package.zip');await writeFile(filename,bytes);
 const result=await f.execute('local_file_archive_list',f.item.name+'/package.zip',{prefix:'assets/',offset:0,limit:5});assert.equal(result.success,true);assert.equal(result.file,'package.zip');assert.equal(result.totalEntries,0);assert.deepEqual(result.entries,[]);assert.equal(result.memberPayloadsOpened,false);assert.equal(result.effectiveArguments.prefix,'assets/');assert.equal(result.effectiveArguments.limit,5);assert.deepEqual(await readFile(filename),bytes);
 const found=await f.execute('local_file_archive_find',f.item.name+'/package.zip',{entry:f.item.name+'/virtual.txt'});assert.equal(found.success,true);assert.equal(found.exists,false);assert.equal(found.effectiveArguments.entry,f.item.name+'/virtual.txt');assert.equal(found.entry,f.item.name+'/virtual.txt');assert.equal(found.memberPayloadsOpened,false);
});

async function wrongFileSelection(f){
 const filename=path.join(f.root,'Windows.zip');await writeFile(filename,Buffer.from('504b0506000000000000000000000000000000000000','hex'));
 const selected=(await f.registry.select([filename])).items[0];
 const execute=(tool,file,extra={},options={})=>f.controller.execute({function:{name:tool,arguments:{id:selected.id,file,...extra}}},{ids:[selected.id,f.item.id],readOnly:true,...options});
 return {selected,filename,execute};
}

test('a selected ZIP plus another selected folder label opens that exact folder with both corrections',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f);await mkdir(path.join(f.original,'src'));await writeFile(path.join(f.original,'README.md'),'source');
 for(const tool of ['local_file_open','local_file_list'])for(const suffix of ['/','\\']){
  const input=f.item.name+suffix,result=await wrong.execute(tool,input);
  assert.equal(result.success,true);assert.equal(result.path,f.original);assert.equal(result.file,'');assert.equal(result.selectionId,f.item.id);
  assert.deepEqual(result.entries.map(entry=>entry.name),['src','README.md']);assert.equal(result.selectionCorrection.previousSelectionId,wrong.selected.id);assert.equal(result.pathCorrection.selectionId,f.item.id);
  assert.deepEqual(result.originalArguments,{id:wrong.selected.id,file:input});assert.deepEqual(result.effectiveArguments,{id:f.item.id,file:''});
  const action=f.controller.action(tool,{id:wrong.selected.id,file:input},result);assert.equal(action.relativeFile,'');assert.equal(action.selectionId,f.item.id);assert.deepEqual(action.selectionCorrection,result.selectionCorrection);assert.deepEqual(action.pathCorrection,result.pathCorrection);
 }
 assert.equal(f.reads.length,0);assert.equal((await lstat(wrong.filename)).size,22);
});

test('composed selection correction reads an exact descendant and preserves line-range arguments',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f);await mkdir(path.join(f.original,'src'));const filename=path.join(f.original,'src','main.txt');await writeFile(filename,'first\r\nsecond\r\n');
 const basename=process.platform==='win32'?f.item.name.toUpperCase():f.item.name,input=basename+'\\src\\main.txt';
 const result=await wrong.execute('local_file_open',input,{start:2,count:1});assert.equal(result.success,true);assert.equal(result.content,'second\r\n');assert.equal(result.path,filename);assert.equal(result.file,'src/main.txt');
 assert.deepEqual(result.effectiveArguments,{id:f.item.id,file:'src/main.txt',start:2,count:1});assert.equal(result.pathCorrection.removedPrefix,basename);assert.equal(result.selectionCorrection.previousSelectionId,wrong.selected.id);assert.equal(await readFile(filename,'utf8'),'first\r\nsecond\r\n');
});

test('a literal matching descendant in any attached folder takes precedence over root aliases',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f),other=path.join(f.root,'other');await mkdir(path.join(other,f.item.name),{recursive:true});
 await writeFile(path.join(f.original,'main.txt'),'alias source');const literal=path.join(other,f.item.name,'main.txt');await writeFile(literal,'literal source');const second=(await f.registry.select([other])).items[0];
 const result=await wrong.execute('local_file_open',f.item.name+'/main.txt',{}, {ids:[wrong.selected.id,f.item.id,second.id]});assert.equal(result.content,'literal source');assert.equal(result.path,literal);assert.equal(result.selectionId,second.id);assert.equal(result.pathCorrection,undefined);assert.equal(result.effectiveArguments.file,f.item.name+'/main.txt');
});

test('a wrong file selection never discards a real same-name child to find its missing descendant',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f);await mkdir(path.join(f.original,f.item.name));await mkdir(path.join(f.original,'src'));
 const result=await wrong.execute('local_file_list',f.item.name+'/src');assert.equal(result.success,false);assert.equal(result.code,'LOCAL_SELECTION_CHILD_UNRESOLVED');assert.equal(result.pathCorrection,undefined);assert.equal(result.selectionCorrection,undefined);assert.equal(f.reads.length,0);
});

test('equal folder-label aliases remain ambiguous and return explicit canonical choices',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f),other=path.join(f.root,'other',f.item.name);await mkdir(other,{recursive:true});const second=(await f.registry.select([other])).items[0];
 const result=await wrong.execute('local_file_open',f.item.name+'/',{}, {ids:[wrong.selected.id,f.item.id,second.id]});assert.equal(result.success,false);assert.equal(result.code,'LOCAL_SELECTION_AMBIGUOUS');assert.equal(result.candidates.length,2);
 assert.deepEqual(result.candidates.map(candidate=>candidate.path).sort(),[f.original,other].sort());
 for(const candidate of result.candidates){assert.equal(candidate.file,'');assert.equal(candidate.pathCorrection.kind,'selected_folder_prefix');assert.deepEqual(candidate.nextTool.arguments,{id:candidate.selectionId,file:''});assert.equal(candidate.prefix,undefined);assert.equal(candidate.info,undefined);}
 assert.equal(f.reads.length,0);assert.doesNotThrow(()=>JSON.stringify(result));
});

test('composed correction does not invent missing descendants or remove more than one root label',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f);
 for(const suffix of ['/missing','/'+f.item.name,'/'+f.item.name+'/src']){
  const result=await wrong.execute('local_file_open',f.item.name+suffix);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_SELECTION_CHILD_UNRESOLVED');assert.equal(result.selectionCorrection,undefined);
 }
 assert.deepEqual(await readdir(f.original),[]);assert.equal(f.reads.length,0);
});

test('composed correction rejects protected paths, traversal and escaped junctions',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f),outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'main.txt'),'outside');await symlink(outside,path.join(f.original,'link'),process.platform==='win32'?'junction':'dir');
 for(const suffix of ['/../main.txt','//main.txt','/.env','/main.txt:stream','/main\0'])await assert.rejects(wrong.execute('local_file_open',f.item.name+suffix),/relative path|Credential|filename/);
 await assert.rejects(wrong.execute('local_file_open',f.item.name+'/link/main.txt'),/link leaves/);assert.equal(f.reads.length,0);
});

test('composed read correction is unavailable to write and patch calls',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f),filename=path.join(f.original,'main.txt');await writeFile(filename,'original');
 await assert.rejects(wrong.execute('local_file_write',f.item.name+'/main.txt',{content:'replacement',expectedSha256:null},{readOnly:false}),/only the chosen original file/);
 await assert.rejects(wrong.execute('local_file_patch',f.item.name+'/main.txt',{search:'original',replacement:'replacement'},{readOnly:false}),/only the chosen original file/);
 assert.equal(await readFile(filename,'utf8'),'original');assert.equal((await lstat(wrong.filename)).size,22);
});

test('a same-name child appearing during composed folder correction invalidates the observation',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f),files=f.observed.files;
 f.observed.files=async(...args)=>{const result=await files(...args);await mkdir(path.join(f.original,f.item.name));return result;};
 await assert.rejects(wrong.execute('local_file_list',f.item.name+'/'),error=>error.code==='LOCAL_FOLDER_PREFIX_CHANGED');assert.equal(f.reads.length,0);
});

test('composed correction aborts and rejects a replaced target instead of returning stale text',async t=>{
 const f=await fixture(t),wrong=await wrongFileSelection(f),filename=path.join(f.original,'main.txt');await writeFile(filename,'original');const read=f.observed.read;
 f.observed.read=async(...args)=>{const result=await read(...args);await rename(filename,path.join(f.original,'before.txt'));await writeFile(filename,'changed');return result;};
 await assert.rejects(wrong.execute('local_file_read',f.item.name+'/main.txt'),error=>error.code==='LOCAL_FOLDER_PREFIX_CHANGED');
 const abort=new AbortController(),resolve=f.observed.resolve;f.observed.resolve=async(...args)=>{const result=await resolve(...args);if(args[0]===f.item.id)abort.abort();return result;};
 await assert.rejects(wrong.execute('local_file_list',f.item.name+'/',{}, {signal:abort.signal}),error=>error.name==='AbortError');assert.equal(f.reads.length,1);
});
