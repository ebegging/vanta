import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,lstat,rm,symlink,rename} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalEditController} from '../tools/local-edit-controller.mjs';
import {createLocalToolRecovery} from '../tools/local-tool-recovery.mjs';

async function fixture(t){
 const base=await mkdtemp(path.join(os.tmpdir(),'vanta-project-resolution-')),root=path.join(base,'selected');
 await mkdir(path.join(root,'MERGED_PROJECT/src'),{recursive:true});await mkdir(path.join(root,'MERGED_PROJECT/dashboard'));
 await writeFile(path.join(root,'MERGED_PROJECT/package.json'),'{"name":"fixture-project"}');
 await writeFile(path.join(root,'MERGED_PROJECT/src/main.js'),'SOURCE_NOT_TO_READ');
 await writeFile(path.join(root,'MERGED_PROJECT/dashboard/index.html'),'DASHBOARD_NOT_TO_READ');
 const registry=createLocalFiles({home:path.join(base,'app')}),item=(await registry.select([root])).items[0];
 const controller=createLocalEditController({localFiles:async()=>registry});
 const execute=(name,file,extra={})=>controller.execute({function:{name,arguments:{id:item.id,file,...extra}}},{ids:[item.id]});
 t.after(async()=>{assert.equal(path.dirname(base).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.match(path.basename(base),/^vanta-project-resolution-/);assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 return {base,root,registry,item,controller,execute};
}

test('parallel missing directories resolve to actual nested project inventories with explicit receipts and reusable paths',async t=>{
 const f=await fixture(t),results=await Promise.all(['src','dashboard'].map(file=>f.execute('local_file_list',file)));
 const memory=createLocalToolRecovery();
 for(const [index,result] of results.entries()){
  const file=['src','dashboard'][index],actual='MERGED_PROJECT/'+file,args={id:f.item.id,file};
  assert.equal(result.success,true);assert.equal(result.file,actual);assert.equal(result.relative,actual);assert.equal(result.path,path.join(f.root,actual));
  assert.deepEqual(result.originalArguments,args);assert.deepEqual(result.effectiveArguments,{id:f.item.id,file:actual});
  assert.equal(result.pathCorrection.kind,'nested_project_directory');assert.equal(result.pathCorrection.requestedExists,false);assert.equal(result.pathCorrection.originalCode,'LOCAL_DIRECTORY_MISSING');
  assert.equal(result.pathCorrection.projectRoot,'MERGED_PROJECT');assert.deepEqual(result.pathCorrection.projectMarkers,['MERGED_PROJECT/package.json']);
  assert.equal(result.resultType,'directory_inventory');assert.equal(result.read,false);assert.equal(result.content,null);assert.equal(result.written,false);assert.equal(result.patched,false);
  assert.ok(result.entries.length);assert.ok(result.entries.every(entry=>entry.path.startsWith(actual+'/')));assert.match(result.message,/requested path does not exist/);
  assert.equal(await lstat(path.join(f.root,file)).catch(()=>null),null);
  const action=f.controller.action('local_file_list',args,result);assert.equal(action.success,true);assert.equal(action.relativeFile,actual);assert.equal(action.path,result.path);assert.deepEqual(action.pathCorrection,result.pathCorrection);
  assert.equal(memory.observeDirectory({tool:'local_file_list',args,result,allowedSelectionIds:[f.item.id]}),true);
 }
 const context=memory.directoryContext({allowedSelectionIds:[f.item.id]});assert.deepEqual(context.directories.map(record=>record.file).sort(),['MERGED_PROJECT/dashboard','MERGED_PROJECT/src']);
 assert.doesNotMatch(JSON.stringify(results),/SOURCE_NOT_TO_READ|DASHBOARD_NOT_TO_READ/);
 const opened=await f.execute('local_file_open',results[0].entries[0].path);assert.equal(opened.content,'SOURCE_NOT_TO_READ');
});

test('existing literal directories always win, and file reads or writes never silently target the nested project',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.root,'src'));await writeFile(path.join(f.root,'src/real.txt'),'literal');
 const exact=await f.execute('local_file_list','src');assert.equal(exact.relative,'src');assert.equal(exact.pathCorrection,undefined);assert.equal(exact.entries[0].name,'real.txt');
 const missing=await f.execute('local_file_open','dashboard/index.html');assert.equal(missing.exists,false);assert.equal(missing.pathCorrection,undefined);assert.equal(missing.content,null);
 const write=await f.execute('local_file_write','dashboard/new.txt',{content:'new literal file',expectedSha256:null});assert.equal(write.success,true);assert.equal(write.path,path.join(f.root,'dashboard/new.txt'));assert.equal(write.pathCorrection,undefined);
 assert.equal(await readFile(path.join(f.root,'dashboard/new.txt'),'utf8'),'new literal file');assert.equal(await readFile(path.join(f.root,'MERGED_PROJECT/dashboard/index.html'),'utf8'),'DASHBOARD_NOT_TO_READ');
});

test('ambiguous candidates, unmarked folders, and a selected root that already is a project require an explicit path',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.root,'backup/src'),{recursive:true});
 let result=await f.execute('local_file_list','src');assert.equal(result.success,false);assert.equal(result.directoryCandidates.length,2);assert.equal(result.pathCorrection,undefined);
 await rename(path.join(f.root,'backup/src'),path.join(f.root,'backup/other'));
 await rename(path.join(f.root,'MERGED_PROJECT/package.json'),path.join(f.root,'MERGED_PROJECT/manifest.txt'));
 result=await f.execute('local_file_list','src');assert.equal(result.success,false);assert.equal(result.directoryCandidates.length,1);
 await rename(path.join(f.root,'MERGED_PROJECT/manifest.txt'),path.join(f.root,'MERGED_PROJECT/package.json'));await writeFile(path.join(f.root,'package.json'),'{}');
 result=await f.execute('local_file_list','src');assert.equal(result.success,false);assert.equal(result.pathCorrection,undefined);
});

test('incomplete discovery and outside links never license automatic project routing',async t=>{
 const f=await fixture(t);for(let i=0;i<17;i++)await mkdir(path.join(f.root,'z-'+i));
 const outside=path.join(f.base,'outside');await mkdir(path.join(outside,'src'),{recursive:true});await writeFile(path.join(outside,'package.json'),'{}');await symlink(outside,path.join(f.root,'outside'),process.platform==='win32'?'junction':'dir');
 const result=await f.execute('local_file_list','src');assert.equal(result.success,false);assert.ok(result.directoryDiscovery.omittedFolders>0);assert.equal(result.pathCorrection,undefined);assert.ok(result.directoryCandidates.every(candidate=>!candidate.file.startsWith('outside')));
 await assert.rejects(f.execute('local_file_list','../outside/src'));
});

test('Python project markers are recognized, while an unavailable sibling keeps resolution unverified',async t=>{
 const f=await fixture(t);await rename(path.join(f.root,'MERGED_PROJECT/package.json'),path.join(f.root,'MERGED_PROJECT/pyproject.toml'));
 const python=await f.execute('local_file_list','src');assert.equal(python.success,true);assert.deepEqual(python.pathCorrection.projectMarkers,['MERGED_PROJECT/pyproject.toml']);
 await mkdir(path.join(f.root,'unavailable'));const originalFiles=f.registry.files;
 f.registry.files=async(id,file)=>{if(file==='unavailable')throw Object.assign(Error('Fixture directory unavailable'),{code:'EACCES'});return originalFiles(id,file);};
 const unknown=await f.execute('local_file_list','src');assert.equal(unknown.success,false);assert.equal(unknown.directoryDiscovery.unavailableFolders,1);assert.equal(unknown.pathCorrection,undefined);
});

for(const change of ['literal-created','second-candidate','manifest-changed','target-replaced','cancelled'])test('project directory resolution rejects concurrent '+change,async t=>{
 const f=await fixture(t);await mkdir(path.join(f.root,'other'));
 const originalFiles=f.registry.files,abort=new AbortController();let changed=false;
 f.registry.files=async(id,file)=>{
  const result=await originalFiles(id,file);
  if(file==='MERGED_PROJECT/src'&&!changed){
   changed=true;
   if(change==='literal-created')await mkdir(path.join(f.root,'src'));
   if(change==='second-candidate')await mkdir(path.join(f.root,'other/src'));
   if(change==='manifest-changed')await writeFile(path.join(f.root,'MERGED_PROJECT/package.json'),'{"name":"changed-project"}');
   if(change==='target-replaced'){await rename(path.join(f.root,'MERGED_PROJECT/src'),path.join(f.root,'MERGED_PROJECT/old-src'));await mkdir(path.join(f.root,'MERGED_PROJECT/src'));}
   if(change==='cancelled')abort.abort();
  }
  return result;
 };
 await assert.rejects(f.controller.execute({function:{name:'local_file_list',arguments:{id:f.item.id,file:'src'}}},{ids:[f.item.id],signal:abort.signal}),error=>change==='cancelled'?error.name==='AbortError':error.code==='LOCAL_PROJECT_DIRECTORY_CHANGED');
 assert.equal(changed,true);
});
