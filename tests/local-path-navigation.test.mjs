import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import * as fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createLocalPathNavigation,LOCAL_PATH_TOOLS} from '../tools/local-path-navigation.mjs';

const call=(name,args)=>({function:{name,arguments:JSON.stringify(args)}});
async function fixture(t){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'vanta-local-navigation-')),external=path.join(base,'external');await fs.mkdir(external);
 t.after(async()=>{const target=path.resolve(base);assert.equal(path.dirname(target).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.ok(path.basename(target).startsWith('vanta-local-navigation-'));assert.equal((await fs.lstat(target)).isSymbolicLink(),false);await fs.rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
 return {base,external,nav:createLocalPathNavigation()};
}
const immutable=result=>{assert.equal(result.scope,'local_computer');assert.equal(result.written,false);assert.equal(result.patched,false);assert.equal('selectionId' in result,false);assert.equal('original' in result,false);};

test('external folders and parent navigation use absolute canonical paths without attachments or copies',async t=>{
 const f=await fixture(t),sub=path.join(f.external,'src'),file=path.join(sub,'app.js');await fs.mkdir(sub);await fs.writeFile(file,'export const x=1;');
 const opened=await f.nav.execute(call('local_fs_open',{path:sub+path.sep}));immutable(opened);assert.equal(opened.success,true);assert.equal(opened.resultType,'directory_inventory');assert.equal(opened.read,false);assert.equal(opened.content,null);assert.equal(opened.path,await fs.realpath(sub));assert.equal(opened.parentPath,await fs.realpath(f.external));assert.deepEqual(opened.entries,[{name:'app.js',path:await fs.realpath(file),kind:'file'}]);
 const parent=await f.nav.execute(call('local_fs_list',{path:sub+path.sep+'..'+path.sep}));assert.equal(parent.path,await fs.realpath(f.external));assert.equal(parent.entries[0].path,await fs.realpath(sub));assert.deepEqual(await fs.readdir(f.base),['external']);
});

test('text opens return full source and real hash; ranges preserve complete line endings',async t=>{
 const f=await fixture(t),file=path.join(f.external,'source.txt'),content='alpha\r\nbeta\nγamma\nlast';await fs.writeFile(file,content);
 const full=await f.nav.execute(call('local_fs_open',{path:file}));immutable(full);assert.equal(full.read,true);assert.equal(full.contentAvailable,true);assert.equal(full.resultType,'text');assert.equal(full.content,content);assert.equal(full.sha256,createHash('sha256').update(content).digest('hex'));assert.equal(full.complete,true);assert.equal(full.totalLines,4);
 const ranged=await f.nav.execute(call('local_fs_open',{path:file,start:2,count:2}));assert.equal(ranged.content,'beta\nγamma\n');assert.equal(ranged.sha256,full.sha256);assert.equal(ranged.complete,false);assert.equal(ranged.hasMore,true);assert.equal(ranged.nextStart,4);
 const empty=await f.nav.execute(call('local_fs_open',{path:file,start:9}));assert.equal(empty.content,'');assert.equal(empty.complete,false);assert.equal(empty.hasMore,false);
});

test('binary ZIP and UTF-16 originals return honest metadata without text or mutations',async t=>{
 const f=await fixture(t);
 for(const [name,bytes,format,encoding] of [['base.apk',Buffer.from('504b030400000000','hex'),'zip',null],['wide.txt',Buffer.from('fffe61000000','hex'),'text','utf-16le'],['raw.bin',Buffer.from([0,1,2,255]),'binary',null],['controls.bin',Buffer.from([1,2,3]),'binary',null]]){
  const file=path.join(f.external,name);await fs.writeFile(file,bytes);const result=await f.nav.execute(call('local_fs_open',{path:file}));immutable(result);assert.equal(result.success,true);assert.equal(result.resultType,'file_metadata');assert.equal(result.format,format);assert.equal(result.encoding,encoding);assert.equal(result.read,false);assert.equal(result.contentAvailable,false);assert.equal(result.content,null);assert.equal('sha256' in result,false);assert.deepEqual(await fs.readFile(file),bytes);
 }
});

test('invalid UTF-8 after the header sample stays binary metadata rather than replacement text',async t=>{
 const f=await fixture(t),file=path.join(f.external,'late-invalid.txt'),bytes=Buffer.concat([Buffer.alloc(65536,65),Buffer.from([255])]);await fs.writeFile(file,bytes);
 const result=await f.nav.execute(call('local_fs_open',{path:file}));assert.equal(result.success,true);assert.equal(result.read,false);assert.equal(result.resultType,'file_metadata');assert.equal(result.classificationScope,'complete_file');assert.equal(result.textCompatible,false);assert.equal(result.content,null);
});

test('missing paths return actual nearest folder inventory and never create a substitute',async t=>{
 const f=await fixture(t),file=path.join(f.external,'known.txt');await fs.writeFile(file,'known');const requested=path.join(f.external,'missing','src');
 const result=await f.nav.execute(call('local_fs_open',{path:requested}));immutable(result);assert.equal(result.success,true);assert.equal(result.exists,false);assert.equal(result.resultType,'missing');assert.equal(result.canonicalPath,null);assert.equal(result.nearestExistingDirectory.path,await fs.realpath(f.external));assert.equal(result.nearestExistingDirectory.entries[0].path,await fs.realpath(file));await assert.rejects(fs.stat(path.dirname(requested)),{code:'ENOENT'});
 const nested=await f.nav.execute(call('local_fs_list',{path:path.join(file,'child')}));assert.equal(nested.exists,false);assert.equal(nested.nearestExistingDirectory.path,await fs.realpath(f.external));
});

test('file listing mismatch gives exact open tool and bad inputs never call the filesystem',async t=>{
 const f=await fixture(t),file=path.join(f.external,'known.txt');await fs.writeFile(file,'known');
 const result=await f.nav.execute(call('local_fs_list',{path:file}));assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FS_KIND_MISMATCH');assert.deepEqual(result.nextTool,{name:'local_fs_open',arguments:{path:await fs.realpath(file)}});
 const nav=createLocalPathNavigation({fsImpl:{realpath:async()=>assert.fail('Invalid path reached filesystem')}});
 for(const invalid of ['src/','C:relative','\\\\?\\C:\\Windows','\\\\.\\PhysicalDrive0','\\??\\C:\\Windows',file+':hidden',file+'\u0000']){const value=await nav.execute(call('local_fs_open',{path:invalid}));assert.equal(value.success,false,invalid);assert.equal(value.code,'LOCAL_FS_PATH_INVALID',invalid);}
 assert.equal((await nav.execute(call('local_fs_open',{path:file,count:0}))).code,'LOCAL_FS_INPUT_INVALID');assert.equal((await nav.execute(call('local_fs_write',{path:file,content:'bad'}))).code,'LOCAL_FS_TOOL_INVALID');assert.deepEqual(LOCAL_PATH_TOOLS.map(tool=>tool.function.name),['local_fs_list','local_fs_open']);assert.equal(await fs.readFile(file,'utf8'),'known');
});

test('canonical symlink destinations are browseable but credential aliases are not exposed',async t=>{
 const f=await fixture(t),target=path.join(f.base,'other'),alias=path.join(f.external,'linked'),privateFolder=path.join(f.base,'.ssh'),privateAlias=path.join(f.external,'innocent');await fs.mkdir(target);await fs.writeFile(path.join(target,'code.txt'),'source');await fs.mkdir(privateFolder);await fs.writeFile(path.join(privateFolder,'private.txt'),'PRIVATE');
 await fs.symlink(target,alias,process.platform==='win32'?'junction':'dir');await fs.symlink(privateFolder,privateAlias,process.platform==='win32'?'junction':'dir');await fs.writeFile(path.join(f.external,'.env'),'TOKEN=PRIVATE');await fs.writeFile(path.join(f.external,'.env.example'),'TOKEN=');
 const good=await f.nav.execute(call('local_fs_open',{path:alias}));assert.equal(good.success,true);assert.equal(good.path,await fs.realpath(target));assert.equal(good.entries[0].path,await fs.realpath(path.join(target,'code.txt')));
 for(const requested of [privateFolder,path.join(privateAlias,'private.txt'),path.join(f.external,'.env')]){const bad=await f.nav.execute(call('local_fs_open',{path:requested}));assert.equal(bad.success,false);assert.equal(bad.code,'LOCAL_FS_PROTECTED_PATH');assert.equal(bad.content,null);assert.ok(!JSON.stringify(bad).includes('PRIVATE'));}
 const listing=await f.nav.execute(call('local_fs_list',{path:f.external}));assert.equal(listing.success,true);assert.ok(!listing.entries.some(entry=>['.env','innocent'].includes(entry.name)));assert.ok(listing.entries.some(entry=>entry.name==='.env.example'));assert.equal(listing.excludedEntries,2);assert.equal((await f.nav.execute(call('local_fs_open',{path:path.join(f.external,'.env.example')}))).content,'TOKEN=');
});

test('real OS access errors remain failures with diagnostic codes',async t=>{
 const f=await fixture(t),nav=createLocalPathNavigation({fsImpl:{realpath:async()=>{throw Object.assign(Error('Access denied for test path'),{code:'EACCES'});}}});
 const result=await nav.execute(call('local_fs_list',{path:f.external}));assert.equal(result.success,false);assert.equal(result.code,'EACCES');assert.equal(result.osCode,'EACCES');assert.equal(result.message,'Access denied for test path');assert.equal('exists' in result,false);
});

test('cancellation propagates before and during an observation without returning results',async t=>{
 const f=await fixture(t),stopped=new AbortController();stopped.abort(Error('Stopped before browse'));await assert.rejects(f.nav.execute(call('local_fs_list',{path:f.external}),{signal:stopped.signal}),/Stopped before/);
 const mid=new AbortController(),nav=createLocalPathNavigation({fsImpl:{readdir:async(...args)=>{const entries=await fs.readdir(...args);mid.abort(Error('Stopped during browse'));return entries;}}});
 await assert.rejects(nav.execute(call('local_fs_list',{path:f.external}),{signal:mid.signal}),/Stopped during/);
});

test('file replacement during reading discards stale content',async t=>{
 const f=await fixture(t),file=path.join(f.external,'source.txt');await fs.writeFile(file,'before');
 const nav=createLocalPathNavigation({fsImpl:{open:async(...args)=>{const handle=await fs.open(...args);return {stat:(...values)=>handle.stat(...values),read:(...values)=>handle.read(...values),close:()=>handle.close(),readFile:async(...values)=>{const bytes=await handle.readFile(...values);await fs.writeFile(file,'after longer data');return bytes;}};}}});
 const result=await nav.execute(call('local_fs_open',{path:file}));assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FS_CHANGED');assert.equal(result.content,null);assert.equal(result.read,false);assert.equal(await fs.readFile(file,'utf8'),'after longer data');
});

test('directory changes during enumeration discard stale inventory',async t=>{
 const f=await fixture(t),nav=createLocalPathNavigation({fsImpl:{readdir:async(...args)=>{const entries=await fs.readdir(...args);await fs.writeFile(path.join(f.external,'added.txt'),'external change');return entries;}}});
 const result=await nav.execute(call('local_fs_list',{path:f.external}));assert.equal(result.success,false);assert.equal(result.code,'LOCAL_FS_CHANGED');assert.equal('entries' in result,false);
});

test('Windows drive root and UNC share inputs stay absolute rather than falling back to the working directory',{skip:process.platform!=='win32'},async()=>{
 for(const requested of ['K:\\','\\\\server\\share\\']){
  let seen;const nav=createLocalPathNavigation({fsImpl:{realpath:async value=>{seen=value;throw Object.assign(Error('Fixture drive unavailable'),{code:'EACCES'});}}});
  const result=await nav.execute(call('local_fs_list',{path:requested}));assert.equal(seen,path.resolve(requested));assert.equal(result.osCode,'EACCES');assert.notEqual(result.code,'LOCAL_FS_PATH_INVALID');
 }
});
