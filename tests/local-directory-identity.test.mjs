import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,rename,rm,lstat,symlink} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalEditController} from '../tools/local-edit-controller.mjs';

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-directory-identity-')),originals=path.join(root,'originals');
 await mkdir(originals);
 const registry=createLocalFiles({home:path.join(root,'app')}),item=(await registry.select([originals])).items[0];
 const create=registryOverride=>createLocalEditController({localFiles:async()=>registryOverride||registry});
 const controller=create(),check=(file='',options={})=>controller.currentDirectoryIdentity({id:item.id,file},{ids:[item.id],...options});
 const owned=full=>{assert.equal(path.dirname(full),root);return full;};
 t.after(async()=>{
  assert.equal(path.dirname(root).toLowerCase(),path.resolve(tmpdir()).toLowerCase());
  assert.ok(path.basename(root).startsWith('vanta-directory-identity-'));
  assert.equal((await lstat(root)).isSymbolicLink(),false);
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 });
 return {root,originals,registry,item,create,controller,check,owned};
}

test('directory preflight reports exact missing paths without reading, listing, or writing originals',async t=>{
 const f=await fixture(t),before=await readFile(path.join(f.root,'app/data/local-files.json'),'utf8');
 const forbidden=()=>{throw Error('Directory metadata must not invoke content or inventory tools.');};
 const controller=f.create({...f.registry,files:forbidden,list:forbidden,read:forbidden,write:forbidden,patch:forbidden});
 const result=await controller.currentDirectoryIdentity({id:f.item.id,file:'not-created/nested///'},{ids:[f.item.id]});
 assert.deepEqual(Object.keys(result).sort(),['exists','file','kind','path','selectionId','selectionVersion']);
 assert.equal(result.selectionId,f.item.id);assert.equal(result.file,'not-created/nested');
 assert.equal(result.path,path.join(f.originals,'not-created/nested'));assert.equal(result.exists,false);assert.equal(result.kind,'missing');
 assert.match(result.selectionVersion,/^\d+:\d+$/);
 assert.equal(await lstat(path.join(f.originals,'not-created')).catch(error=>{if(error.code==='ENOENT')return null;throw error;}),null);
 assert.equal(await readFile(path.join(f.root,'app/data/local-files.json'),'utf8'),before);
});

test('fresh metadata sees created directories and files, including a trailing folder hint',async t=>{
 const f=await fixture(t),missing=await f.check('later/');
 await mkdir(path.join(f.originals,'later'));
 const folder=await f.check('later\\');assert.equal(folder.exists,true);assert.equal(folder.kind,'folder');assert.equal(folder.file,'later');
 const emptyFolder=await f.check();assert.equal(emptyFolder.kind,'folder');assert.equal(emptyFolder.file,'');
 await writeFile(path.join(f.originals,'new-file.txt'),'not exposed');
 const file=await f.check('new-file.txt/');assert.equal(file.exists,true);assert.equal(file.kind,'file');assert.equal(file.file,'new-file.txt');
 assert.equal(file.content,undefined);assert.equal(file.selectionVersion,missing.selectionVersion);assert.equal(folder.selectionVersion,missing.selectionVersion);
});

test('selection identity is stable for child changes and changes after deliberate root reselection',async t=>{
 const f=await fixture(t),first=await f.check('missing');
 await writeFile(path.join(f.originals,'unrelated.txt'),'first');await writeFile(path.join(f.originals,'unrelated.txt'),'second, longer');
 assert.equal((await f.check('missing')).selectionVersion,first.selectionVersion);
 await rename(f.owned(f.originals),f.owned(path.join(f.root,'old-originals')));await mkdir(f.originals);
 await assert.rejects(f.check('missing'),/changed identity/);
 const replaced=(await f.registry.select([f.originals])).items[0];assert.equal(replaced.id,f.item.id);
 assert.notEqual((await f.check('missing')).selectionVersion,first.selectionVersion);
});

test('unselected IDs, traversal, protected paths, and individual-file child requests retain registry errors',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.check('missing',{ids:[]}),error=>error.status===403);
 await assert.rejects(f.check('../outside'),/stay inside/);
 await assert.rejects(f.check('.ssh/missing'),/Credential and private-key/);
 await assert.rejects(f.check(path.join(f.root,'outside')),/relative path/);
 const full=path.join(f.originals,'chosen.txt');await writeFile(full,'original');const selected=(await f.registry.select([full])).items[0];
 const file=await f.controller.currentDirectoryIdentity({id:selected.id},{ids:[selected.id]});assert.equal(file.kind,'file');assert.equal(file.file,'chosen.txt');
 await assert.rejects(f.controller.currentDirectoryIdentity({id:selected.id,file:'child/'},{ids:[selected.id]}),/only the chosen original file/);
 await rm(full);await assert.rejects(f.controller.currentDirectoryIdentity({id:selected.id},{ids:[selected.id]}),/moved or deleted/);
});

test('permission errors and aborts cannot become reusable missing proofs',async t=>{
 const f=await fixture(t),denied=Object.assign(Error('Access denied for fixture metadata'),{code:'EACCES'});
 const controller=f.create({...f.registry,resolve:async(id,file,options)=>{if(file==='denied')throw denied;return f.registry.resolve(id,file,options);}});
 await assert.rejects(controller.currentDirectoryIdentity({id:f.item.id,file:'denied'},{ids:[f.item.id]}),error=>error===denied);
 const abort=new AbortController();abort.abort();await assert.rejects(f.check('missing',{signal:abort.signal}),error=>error.name==='AbortError');
 const active=new AbortController();
 const cancelled=f.create({...f.registry,resolve:async(id,file,options)=>{const result=await f.registry.resolve(id,file,options);if(file==='missing')active.abort();return result;}});
 await assert.rejects(cancelled.currentDirectoryIdentity({id:f.item.id,file:'missing'},{ids:[f.item.id],signal:active.signal}),error=>error.name==='AbortError');
});

test('a missing path created during verification is rejected rather than reused as missing',async t=>{
 const f=await fixture(t);let checks=0;
 const controller=f.create({...f.registry,resolve:async(id,file,options)=>{
  if(file==='pending'&&++checks===2)await mkdir(path.join(f.originals,'pending'));
  return f.registry.resolve(id,file,options);
 }});
 await assert.rejects(controller.currentDirectoryIdentity({id:f.item.id,file:'pending'},{ids:[f.item.id]}),error=>error.code==='LOCAL_DIRECTORY_IDENTITY_CHANGED');
 assert.equal((await f.check('pending')).kind,'folder');
});

test('same-path parent replacement invalidates an in-flight missing proof',async t=>{
 const f=await fixture(t),parent=path.join(f.originals,'parent'),moved=path.join(f.originals,'old-parent');await mkdir(parent);let checks=0;
 const controller=f.create({...f.registry,resolve:async(id,file,options)=>{
  if(file==='parent/missing'&&++checks===2){assert.equal(path.dirname(parent),f.originals);assert.equal(path.dirname(moved),f.originals);await rename(parent,moved);await mkdir(parent);}
  return f.registry.resolve(id,file,options);
 }});
 await assert.rejects(controller.currentDirectoryIdentity({id:f.item.id,file:'parent/missing'},{ids:[f.item.id]}),error=>error.code==='LOCAL_DIRECTORY_IDENTITY_CHANGED');
});

test('links outside the selected root never provide missing proofs',async t=>{
 const f=await fixture(t),outside=path.join(f.root,'outside');await mkdir(outside);
 const link=path.join(f.originals,'linked');await symlink(outside,link,process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.check('linked/missing'),/link leaves/);
});

test('dangling links and non-directory ancestors never provide missing proofs',async t=>{
 const f=await fixture(t),link=path.join(f.originals,'dangling');
 await symlink(path.join(f.originals,'not-present'),link,process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.check('dangling/missing'));
 await writeFile(path.join(f.originals,'file.txt'),'existing ancestor');
 await assert.rejects(f.check('file.txt/missing'),error=>error.code==='LOCAL_FILE_PATH_ANCESTOR');
});

test('real missing-directory receipts and successful inventory tools carry the validated root version',async t=>{
 const f=await fixture(t),proof=await f.check('missing');
 const execute=(name,file)=>f.controller.execute({function:{name,arguments:{id:f.item.id,file}}},{ids:[f.item.id]});
 const missing=await execute('local_file_list','missing/');
 assert.equal(missing.code,'LOCAL_DIRECTORY_MISSING');assert.equal(missing.selectionVersion,proof.selectionVersion);assert.equal(missing.success,false);
 assert.equal(f.controller.action('local_file_list',{id:f.item.id,file:'missing/'},missing).selectionVersion,proof.selectionVersion);
 await mkdir(path.join(f.originals,'folder'));await writeFile(path.join(f.originals,'folder/example.txt'),'example');
 for(const tool of ['local_file_list','local_file_open','local_file_inspect']){
  const result=await execute(tool,'folder/');assert.equal(result.success,true);assert.equal(result.selectionVersion,proof.selectionVersion);
  assert.equal(result.entries.length,1);assert.equal(result.entries[0].name,'example.txt');
  assert.equal(f.controller.action(tool,{id:f.item.id,file:'folder/'},result).selectionVersion,proof.selectionVersion);
 }
});

test('root replacement and reselection during missing-directory listing reject stale evidence',async t=>{
 const f=await fixture(t),before=await f.check('missing');let replaced=false;
 const controller=f.create({...f.registry,files:async(...args)=>{
  const result=await f.registry.files(...args);
  if(!replaced){replaced=true;await rename(f.owned(f.originals),f.owned(path.join(f.root,'old-originals')));await mkdir(f.originals);await f.registry.select([f.originals]);}
  return result;
 }});
 await assert.rejects(controller.execute({function:{name:'local_file_list',arguments:{id:f.item.id,file:'missing'}}},{ids:[f.item.id]}),error=>error.code==='LOCAL_DIRECTORY_IDENTITY_CHANGED');
 assert.notEqual((await f.check('missing')).selectionVersion,before.selectionVersion);
});

test('successful inventories cannot cross same-ID root replacement and reselection',async t=>{
 for(const tool of ['local_file_list','local_file_open','local_file_inspect']){
  const f=await fixture(t);await writeFile(path.join(f.originals,'old-only.txt'),'original root');let replaced=false;
  const controller=f.create({...f.registry,files:async(...args)=>{
   const listing=await f.registry.files(...args);
   if(!replaced){
    replaced=true;await rename(f.owned(f.originals),f.owned(path.join(f.root,'old-originals')));await mkdir(f.originals);
    await writeFile(path.join(f.originals,'new-only.txt'),'new root');
    const selected=(await f.registry.select([f.originals])).items[0];assert.equal(selected.id,f.item.id);
   }
   return listing;
  }});
  await assert.rejects(controller.execute({function:{name:tool,arguments:{id:f.item.id,file:''}}},{ids:[f.item.id]}),error=>error.code==='LOCAL_DIRECTORY_IDENTITY_CHANGED');
 }
});

test('a folder appearing after a missing listing leaves an honest unversioned failure receipt',async t=>{
 const f=await fixture(t);
 const controller=f.create({...f.registry,files:async(...args)=>{
  const listing=await f.registry.files(...args);await mkdir(path.join(f.originals,'created-later'));return listing;
 }});
 const result=await controller.execute({function:{name:'local_file_list',arguments:{id:f.item.id,file:'created-later'}}},{ids:[f.item.id]});
 assert.equal(result.success,false);assert.equal(result.code,'LOCAL_DIRECTORY_MISSING');assert.equal(result.selectionVersion,undefined);
 assert.equal((await f.check('created-later')).kind,'folder');
});

test('a parent replaced with an outside link during verification is rejected',async t=>{
 const f=await fixture(t),parent=path.join(f.originals,'parent'),moved=path.join(f.originals,'old-parent'),outside=path.join(f.root,'outside');
 await mkdir(parent);await mkdir(outside);let checks=0;
 const controller=f.create({...f.registry,resolve:async(id,file,options)=>{
  if(file==='parent/missing'&&++checks===2){assert.equal(path.dirname(parent),f.originals);assert.equal(path.dirname(moved),f.originals);await rename(parent,moved);await symlink(outside,parent,process.platform==='win32'?'junction':'dir');}
  return f.registry.resolve(id,file,options);
 }});
 await assert.rejects(controller.currentDirectoryIdentity({id:f.item.id,file:'parent/missing'},{ids:[f.item.id]}),/link leaves/);
});
