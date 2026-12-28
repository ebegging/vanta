import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,lstat,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createProjectArchive} from '../tools/project-archive.mjs';
import {projectNodeArguments} from '../tools/project-node-command.mjs';

const pythonCommand=args=>process.env.VANTA_PYTHON?[process.env.VANTA_PYTHON,args]:process.platform==='win32'?['py.exe',['-3',...args]]:['python3',args];
test('independent verification rejects missing, corrupt, incomplete, self-containing and unsafe archives',async t=>{
 const f=await fixture(t);await f.write('index.html','current source');await assert.rejects(()=>f.archive.verify('fixture',{file:'missing.zip'}));await f.write('corrupt.zip','corrupt');await assert.rejects(()=>f.archive.verify('fixture',{file:'corrupt.zip'}),/failed/i);
 for(const [name,members] of [['incomplete.zip',{}],['self.zip',{'index.html':'current source','self.zip':'self'}],['unsafe.zip',{'index.html':'current source','../outside':'bad'}],['stale.zip',{'index.html':'old source'}]]){
  const [command,args]=pythonCommand(['-I','-c','import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); [z.writestr(k,v) for k,v in json.loads(sys.argv[2]).items()]; z.close()',path.join(f.folder,name),JSON.stringify(members)]);execFileSync(command,args,{windowsHide:true});await assert.rejects(()=>f.archive.verify('fixture',{file:name}),/failed/i);
 }
});
async function fixture(t){
 const base=await mkdtemp(path.join(os.tmpdir(),'vanta-archive-')),folder=path.join(base,'project');await mkdir(folder);
 t.after(async()=>{assert.equal(path.dirname(base),path.resolve(os.tmpdir()));assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
 const write=async(file,value)=>{await mkdir(path.dirname(path.join(folder,file)),{recursive:true});await writeFile(path.join(folder,file),value);};
 const archive=createProjectArchive({projectFolder:async name=>{assert.equal(name,'fixture');return folder;},privateName:name=>name==='.env'||name.endsWith('.pem'),pythonCommand});
 return {base,folder,write,archive};
}
test('packages real source and binary assets, verifies every byte and reports exclusions without overwriting',async t=>{
 const f=await fixture(t);await f.write('index.html','<title>Fixture</title>');await f.write('src/app.js','export const answer = 42;');await f.write('assets/bytes.bin',Buffer.from([0,1,255,18]));await f.write('.env','PRIVATE_FIXTURE');await f.write('node_modules/pkg/index.js','excluded');await f.write('dist/index.html','generated');await f.write('old.zip','not an archive');await f.write('.env.example','KEY=');
 const generated=await f.archive.pack('fixture',{file:'delivery.zip'});assert.equal(generated.generated,true);assert.equal(generated.verified,false);assert.equal(generated.nextTool.name,'site_package_verify');
 const result=await f.archive.verify('fixture',{file:'delivery.zip'});assert.equal(result.success,true);assert.equal(result.verified,true);assert.equal(result.functionalityVerified,false);assert.equal(result.fileCount,4);assert.equal(result.verification,'independent_current_source_members_crc_sha256');assert.deepEqual(generated.skipped.map(x=>x.file).sort(),['.env','dist','node_modules','old.zip']);
 for(const entry of result.entries)assert.equal(entry.sha256,createHash('sha256').update(await readFile(path.join(f.folder,entry.file))).digest('hex'));
 assert.equal(result.sha256,createHash('sha256').update(await readFile(result.path)).digest('hex'));
 const list=await f.archive.list('fixture','delivery.zip',{limit:2});assert.equal(list.success,true);assert.equal(list.totalEntries,4);assert.equal(list.hasMore,true);assert.equal(list.memberPayloadsOpened,false);assert.equal(list.metadataOnly,true);assert.equal(list.functionalityVerified,false);
 const page=await f.archive.list('fixture','delivery.zip',{offset:2,limit:2});assert.equal(page.entries.length,2);assert.equal(page.hasMore,false);
 const bytes=await readFile(result.path);await assert.rejects(f.archive.pack('fixture',{file:'delivery.zip'}),{code:'PROJECT_PACKAGE_EXISTS'});assert.deepEqual(await readFile(result.path),bytes);assert.equal((await readdir(f.folder)).some(x=>x.endsWith('.tmp')),false);
});
test('generated output is included only when requested; prior ZIPs and credentials stay excluded',async t=>{
 const f=await fixture(t);await f.write('dist/app.js','built');await f.write('dist/previous.zip','old');await f.write('dist/private.pem','secret');const result=await f.archive.pack('fixture',{includeGenerated:true});assert.deepEqual(result.entries.map(x=>x.file),['dist/app.js']);assert.equal(result.skipped.length,2);
});
test('rejects output traversal, private archive paths, missing files and malformed ZIPs honestly',async t=>{
 const f=await fixture(t);await f.write('main.js','1');for(const file of ['../escape.zip','sub/delivery.zip','C:\\escape.zip','main.js'])await assert.rejects(f.archive.pack('fixture',{file}));await f.write('bad.zip','not ZIP');const result=await f.archive.list('fixture','bad.zip');assert.equal(result.success,false);await assert.rejects(f.archive.list('fixture','missing.zip'));await assert.rejects(f.archive.list('fixture','../bad.zip'));await f.write('.env','private');await assert.rejects(f.archive.list('fixture','.env'),{code:'PROJECT_ARCHIVE_PRIVATE'});
});
test('linked folders cannot contribute outside files to an archive',async t=>{
 const f=await fixture(t),outside=path.join(f.base,'outside');await mkdir(outside);await writeFile(path.join(outside,'private.txt'),'outside');await f.write('main.js','1');await symlink(outside,path.join(f.folder,'linked'),process.platform==='win32'?'junction':'dir');const result=await f.archive.pack('fixture');assert.deepEqual(result.entries.map(x=>x.file),['main.js']);assert.ok(result.skipped.some(x=>x.file==='linked'));await assert.rejects(f.archive.list('fixture','linked/private.txt'),{code:'PROJECT_ARCHIVE_LINK'});
});
test('cancelled packaging does not create an archive',async t=>{
 const f=await fixture(t);await f.write('main.js','1');const signal=AbortSignal.abort(Error('cancel fixture'));await assert.rejects(f.archive.pack('fixture',{signal}),/cancel fixture/);assert.deepEqual(await readdir(f.folder),['main.js']);
});
test('direct Node command resolves exact entries and keeps application arguments literal',async()=>{
 const resolveFile=async name=>({full:'/project/'+name});assert.deepEqual(await projectNodeArguments(['main.js','a; echo dangerous','two words'],{resolveFile}),['/project/main.js','a; echo dangerous','two words']);assert.deepEqual(await projectNodeArguments(['--test','--test-concurrency=2','a.test.js','b.test.mjs'],{resolveFile}),['--test','--test-concurrency=2','/project/a.test.js','/project/b.test.mjs']);assert.deepEqual(await projectNodeArguments(['--check','main.cjs'],{resolveFile}),['--check','/project/main.cjs']);
});
test('invalid Node commands never launch or silently fall back to a package script',async()=>{
 const resolveFile=async()=>{throw Error('missing exact source');};for(const args of [[],['--eval','1'],['--test'],['*.test.js'],['--require','outside.js'],['main.py']])await assert.rejects(projectNodeArguments(args,{resolveFile}));await assert.rejects(projectNodeArguments(['missing.js'],{resolveFile}),/missing exact source/);
});
