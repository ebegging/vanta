import {test} from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import os from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,rename,link,symlink,lstat} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
async function fixture(t,options={}){
 const base=await mkdtemp(path.join(os.tmpdir(),'vanta-local-originals-')),home=path.join(base,'vanta'),folder=path.join(base,'originals');await mkdir(home);await mkdir(folder);
 t.after(async()=>{assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.ok(path.basename(base).startsWith('vanta-local-originals-'));assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
 const calls=[],create=()=>createLocalFiles({home,revealImpl:async(full,kind)=>calls.push({full,kind}),...options});
 return {base,home,folder,calls,create,local:create()};
}
test('choosing originals deduplicates aliases and persists only references without making working copies',async t=>{
 const f=await fixture(t),file=path.join(f.folder,'source.txt');await writeFile(file,'Original source.');
 const selected=await f.local.select([file,file,path.join(f.folder,'.','source.txt')]);assert.equal(selected.items.length,1);assert.equal(selected.items[0].path,file);
 assert.deepEqual(await readdir(f.folder),['source.txt']);assert.deepEqual(await f.create().get([selected.items[0].id]),selected.items);
 const data=JSON.parse(await readFile(path.join(f.home,'data/local-files.json'),'utf8'));assert.equal(data.items.length,1);assert.equal('content' in data.items[0],false);
});
test('selecting a single original allows only that file and edits it in place without duplicates',async t=>{
 const f=await fixture(t),file=path.join(f.folder,'source.txt'),other=path.join(f.folder,'other.txt');await writeFile(file,'Original source.');await writeFile(other,'Other source.');
 const {items:[item]}=await f.local.select([file]);const current=await f.local.read(item.id);assert.equal(current.content,'Original source.');assert.match(current.sha256,/^[a-f0-9]{64}$/);
 await assert.rejects(f.local.read(item.id,'other.txt'),/only the chosen original/);
 const edited=await f.local.write(item.id,'','Edited source.',{expectedSha256:current.sha256});assert.equal(edited.success,true);assert.equal(edited.original,true);assert.equal(edited.savedTo,file);assert.equal(await readFile(file,'utf8'),'Edited source.');
 assert.equal((await f.local.read(item.id)).content,'Edited source.');assert.equal(await readFile(other,'utf8'),'Other source.');assert.deepEqual((await readdir(f.folder)).sort(),['other.txt','source.txt']);
});
test('folder selection writes original descendants and rejects traversal, outside links and implicit credentials',async t=>{
 const f=await fixture(t),outside=path.join(f.base,'outside');await mkdir(outside);await writeFile(path.join(outside,'private.txt'),'Outside.');await writeFile(path.join(f.folder,'.env'),'TOKEN=original');
 const {items:[item]}=await f.local.select([f.folder]);
 const result=await f.local.write(item.id,'src/main.js','export const value = 1;');assert.equal(result.savedTo,path.join(f.folder,'src/main.js'));assert.equal(await readFile(result.savedTo,'utf8'),'export const value = 1;');
 await assert.rejects(f.local.write(item.id,'../outside/private.txt','Overwrite'),/inside/);
 await assert.rejects(f.local.read(item.id,'.env'),/selecting that exact original/);
 await symlink(outside,path.join(f.folder,'linked-outside'),process.platform==='win32'?'junction':'dir');await assert.rejects(f.local.read(item.id,'linked-outside/private.txt'),/link leaves/);
 assert.equal(await readFile(path.join(outside,'private.txt'),'utf8'),'Outside.');
 const {items:[secret]}=await f.local.select([path.join(f.folder,'.env')]);assert.equal((await f.local.read(secret.id)).content,'TOKEN=original');
 assert.ok(!(await f.local.files(item.id)).entries.some(entry=>['.env','linked-outside'].includes(entry.name)));
});
test('folder-relative trailing separators return real canonical folder inventories',async t=>{
 const f=await fixture(t),src=path.join(f.folder,'src');await mkdir(src);await writeFile(path.join(src,'main.js'),'export const value = 1;');const {items:[item]}=await f.local.select([f.folder]);
 for(const relative of ['src/','src\\','src///','src\\\\']){
  const listed=await f.local.files(item.id,relative);assert.equal(listed.success,true);assert.equal(listed.path,src);assert.equal(listed.relative,'src');assert.deepEqual(listed.entries,[{name:'main.js',path:'src/main.js',kind:'file'}]);
  const target=await f.local.resolve(item.id,relative,{directory:true});assert.equal(target.path,src);assert.equal(target.relative,'src');
  await assert.rejects(f.local.read(item.id,relative),error=>error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='folder'&&error.expectedKind==='file'&&error.file==='src');
 }
 assert.equal((await f.local.files(item.id,'.')).path,f.folder);assert.equal((await f.local.files(item.id,'./')).path,f.folder);
 assert.equal((await f.local.read(item.id,'src/main.js')).content,'export const value = 1;');
 const missing=await f.local.files(item.id,'src/missing/nested/');assert.equal(missing.success,false);assert.equal(missing.code,'LOCAL_DIRECTORY_MISSING');assert.equal(missing.relative,'src/missing/nested');assert.equal(missing.nearestExistingDirectory.path,src);assert.deepEqual(missing.nextTool,{name:'local_file_list',arguments:{id:item.id,file:'src'}});assert.deepEqual(await readdir(src),['main.js']);
});
test('trailing separators preserve directory intent and never create or overwrite text files',async t=>{
 const f=await fixture(t),source=path.join(f.folder,'source.txt');await writeFile(source,'Keep original.');await mkdir(path.join(f.folder,'src'));const {items:[item]}=await f.local.select([f.folder]);
 for(const relative of ['new/','new\\','missing/deep/new///'])await assert.rejects(f.local.write(item.id,relative,'Must not be written.'),{code:'LOCAL_FILE_DIRECTORY_PATH'});
 for(const relative of ['source.txt/','source.txt\\']){
  await assert.rejects(f.local.read(item.id,relative),error=>error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='file'&&error.expectedKind==='folder');
  await assert.rejects(f.local.write(item.id,relative,'Must not overwrite.'),{code:'LOCAL_FILE_KIND_MISMATCH'});
  await assert.rejects(f.local.patch(item.id,relative,'Keep','Overwrite'),{code:'LOCAL_FILE_KIND_MISMATCH'});
 }
 await assert.rejects(f.local.write(item.id,'src/','Must not replace a folder.'),error=>error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='folder');
 assert.equal(await readFile(source,'utf8'),'Keep original.');assert.deepEqual((await readdir(f.folder)).sort(),['source.txt','src']);assert.deepEqual(await readdir(path.join(f.folder,'src')),[]);
});
test('folder separators do not normalize traversal, rooted paths, interior empty parts or protected names',async t=>{
 const f=await fixture(t),outside=path.join(f.base,'outside');await mkdir(outside);await mkdir(path.join(f.folder,'src'));await writeFile(path.join(f.folder,'.env'),'TOKEN=keep');await writeFile(path.join(outside,'private.txt'),'Outside.');const {items:[item]}=await f.local.select([f.folder]);
 for(const relative of ['../','..\\','src/../','src\\..\\','src//child/','src/./','/','\\','C:\\','C:relative/',outside+path.sep])await assert.rejects(f.local.files(item.id,relative),/relative path|inside/);
 await assert.rejects(f.local.files(item.id,'.env/'),/selecting that exact original/);
 await symlink(outside,path.join(f.folder,'linked-outside'),process.platform==='win32'?'junction':'dir');await assert.rejects(f.local.files(item.id,'linked-outside/'),/link leaves/);
 const {items:[single]}=await f.local.select([path.join(f.folder,'.env')]);await assert.rejects(f.local.read(single.id,'src/'),/only the chosen original/);
 assert.equal(await readFile(path.join(f.folder,'.env'),'utf8'),'TOKEN=keep');assert.equal(await readFile(path.join(outside,'private.txt'),'utf8'),'Outside.');
});
test('stale original identity is not recreated and optimistic writes do not replace externally changed content',async t=>{
 const f=await fixture(t),file=path.join(f.folder,'source.txt');await writeFile(file,'Before.');const {items:[item]}=await f.local.select([file]),original=await f.local.read(item.id);
 await writeFile(file,'External edit.');const rejected=await f.local.write(item.id,'','Overwrite',{expectedSha256:original.sha256});assert.equal(rejected.success,false);assert.equal(rejected.written,false);assert.equal(await readFile(file,'utf8'),'External edit.');
 await rename(file,path.join(f.folder,'moved.txt'));await assert.rejects(f.local.write(item.id,'','Must not recreate'),/moved or deleted/);assert.deepEqual(await readdir(f.folder),['moved.txt']);
});
test('explicit new-file writes accept a missing original but never overwrite an existing file',async t=>{
 const f=await fixture(t),{items:[item]}=await f.local.select([f.folder]);
 const fresh=await f.local.write(item.id,'new.txt','New content.',{expectedSha256:null});assert.equal(fresh.success,true);
 const duplicate=await f.local.write(item.id,'new.txt','Overwrite.',{expectedSha256:null});assert.equal(duplicate.success,false);assert.equal(duplicate.written,false);assert.equal(await readFile(path.join(f.folder,'new.txt'),'utf8'),'New content.');
});
test('exact patches preserve unchanged originals on missing or ambiguous search and accept current unique text',async t=>{
 const f=await fixture(t),file=path.join(f.folder,'source.txt');await writeFile(file,'One line.\nOther line.');const {items:[item]}=await f.local.select([file]);
 const missing=await f.local.patch(item.id,'','Missing','Replacement');assert.equal(missing.success,false);assert.equal(missing.patched,false);assert.match(missing.excerpt,/One line/);assert.equal(await readFile(file,'utf8'),'One line.\nOther line.');
 const edited=await f.local.patch(item.id,'','One line.','Changed line.',{expectedSha256:missing.sha256});assert.equal(edited.patched,true);assert.equal(edited.savedTo,file);assert.equal(await readFile(file,'utf8'),'Changed line.\nOther line.');
});
test('hard-linked originals deduplicate physical identity and a text edit updates the shared original',async t=>{
 const f=await fixture(t),file=path.join(f.folder,'source.txt'),alias=path.join(f.folder,'alias.txt');await writeFile(file,'Original shared data.');await link(file,alias);
 const {items}=await f.local.select([file,alias]);assert.equal(items.length,1);await f.local.write(items[0].id,'','Shared edit.');
 assert.equal(await readFile(file,'utf8'),'Shared edit.');assert.equal(await readFile(alias,'utf8'),'Shared edit.');assert.equal((await f.local.list()).items.length,1);
});
test('binary originals are preserved and cancelled pickers do not create a registry or selection',async t=>{
 const f=await fixture(t,{pickImpl:async()=>[]});assert.deepEqual(await f.local.pick('files'),{cancelled:true,items:[]});await assert.rejects(readFile(path.join(f.home,'data/local-files.json')),{code:'ENOENT'});
 const file=path.join(f.folder,'binary.bin');await writeFile(file,Buffer.from([0,1,2,255]));const {items:[item]}=await f.local.select([file]);await assert.rejects(f.local.write(item.id,'','Text replacement'),/binary|UTF-8/);assert.deepEqual(await readFile(file),Buffer.from([0,1,2,255]));
});
test('native UI adapters return originals and reveal literal canonical paths without executing selected files',async t=>{
 let selected;const f=await fixture(t,{pickImpl:async kind=>{assert.equal(kind,'files');return [selected];}});selected=path.join(f.folder,'do not execute.cmd');await writeFile(selected,'This is not executed.');
 const picked=await f.local.pick('files');assert.equal(picked.cancelled,false);const item=picked.items[0],revealed=await f.local.reveal(item.id);assert.equal(revealed.opened,true);assert.deepEqual(f.calls,[{full:selected,kind:'file'}]);assert.equal(await readFile(selected,'utf8'),'This is not executed.');
});
