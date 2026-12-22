import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rename,symlink,link,rm} from 'node:fs/promises';
import {readResearchDocument} from '../tools/research-documents.mjs';

const id='0db30bb20384ee941131',other='11111111111111111111',project='saved-docs';
const entry=(documentId=id,extra={})=>({id:documentId+':0',file:'docs/'+documentId+'.md',title:'Saved multilingual guide',url:'https://example.org/guide?section=one',excerpt:'Indexed excerpt',...extra});

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-research-documents-')),dataDir=path.join(root,'data'),folder=path.join(dataDir,'projects',project),docs=path.join(folder,'docs');
  await mkdir(docs,{recursive:true});
  await writeFile(path.join(folder,'index.json'),JSON.stringify([entry()]));
  await writeFile(path.join(docs,id+'.md'),'# Saved guide\n\nOriginal research text.\n');
  t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-research-documents-/);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  return {root,dataDir,folder,docs,read:options=>readResearchDocument({dataDir,project,documentId:id,...options}),index:rows=>writeFile(path.join(folder,'index.json'),JSON.stringify(rows))};
}

test('reads the entire indexed UTF-8 research document and returns its exact bytes and namespace',async t=>{
  const f=await fixture(t),content='# Research\n'+('Pokémon 中文 العربية 🧪 — full line\n'.repeat(12000))+'FINAL DOCUMENT LINE\n',bytes=Buffer.from(content);
  await writeFile(path.join(f.docs,id+'.md'),bytes);await f.index([entry(),entry(id,{id:id+':1'})]);
  const result=await f.read();assert.equal(result.content,content);assert.deepEqual(result.bytes,bytes);assert.equal(result.namespace,'research');assert.equal(result.project,project);assert.equal(result.documentId,id);assert.equal(result.file,'docs/'+id+'.md');assert.equal(result.stored,`data/projects/${project}/docs/${id}.md`);assert.equal(result.url,entry().url);assert.equal(result.title,entry().title);assert.equal(Object.hasOwn(result,'capturedAt'),false);assert.ok(result.bytes.length>500000);
});

test('invalid project names and document paths cannot be interpreted as local file targets',async t=>{
  const f=await fixture(t);
  for(const value of ['../saved-docs','Other','', 'a'.repeat(51),'saved/docs','saved-docs:stream'])await assert.rejects(f.read({project:value}),{code:'RESEARCH_INVALID_PROJECT'});
  for(const value of [id+'.md','docs/'+id+'.md','../'+id,'A'.repeat(20),'a'.repeat(19),'C:\\secret','0db30bb20384ee9411310:secret',null])await assert.rejects(f.read({documentId:value}),{code:'RESEARCH_INVALID_DOCUMENT_ID'});
  await assert.rejects(f.read({dataDir:'data'}),{code:'RESEARCH_INVALID_ROOT'});
  assert.equal(await readFile(path.join(f.docs,id+'.md'),'utf8'),'# Saved guide\n\nOriginal research text.\n');
});

test('missing collections, unindexed artifacts and cross-project IDs stay missing without creating data',async t=>{
  const f=await fixture(t),before=await readdir(path.join(f.dataDir,'projects'));
  await assert.rejects(f.read({project:'missing-project'}),{code:'RESEARCH_STORAGE_MISSING'});assert.deepEqual(await readdir(path.join(f.dataDir,'projects')),before);
  await writeFile(path.join(f.docs,other+'.md'),'Unindexed file must not be returned.');await assert.rejects(f.read({documentId:other}),{code:'RESEARCH_DOCUMENT_NOT_FOUND'});
  const foreign=path.join(f.dataDir,'projects','other-project');await mkdir(path.join(foreign,'docs'),{recursive:true});await writeFile(path.join(foreign,'index.json'),JSON.stringify([entry(other)]));await writeFile(path.join(foreign,'docs',other+'.md'),'Other project data.');
  await assert.rejects(f.read({documentId:other}),{code:'RESEARCH_DOCUMENT_NOT_FOUND'});assert.equal((await f.read({project:'other-project',documentId:other})).content,'Other project data.');
});

test('missing indexed documents and invalid UTF-8 report their actual failure',async t=>{
  const f=await fixture(t),file=path.join(f.docs,id+'.md');await rename(file,file+'.moved');await assert.rejects(f.read(),{code:'RESEARCH_STORAGE_MISSING'});
  await writeFile(file,Buffer.from([0xc3,0x28]));await assert.rejects(f.read(),{code:'RESEARCH_INVALID_UTF8'});assert.deepEqual(await readFile(file),Buffer.from([0xc3,0x28]));
});

test('malformed research indexes are never treated as empty or trusted paths',async t=>{
  const f=await fixture(t),file=path.join(f.folder,'index.json');
  await writeFile(file,'{broken');await assert.rejects(f.read(),{code:'RESEARCH_INDEX_CORRUPT'});assert.equal(await readFile(file,'utf8'),'{broken');
  for(const rows of [{},[null],[entry(id,{file:'../secret.md'})],[entry(id,{id:null})],[entry(id,{id:other+':0'})],[entry(id,{id:id+':-1'})],[entry(id,{id:id+':9007199254740992'})],[entry(id,{url:'file:///secret'})],[entry(id,{url:'https://user:secret@example.org'})],[entry(id,{title:42})],[entry(),entry(id,{id:id+':1',title:'Conflicting title'})],[entry(),entry(id,{id:id+':1',url:'https://example.org/another'})]]){
    await f.index(rows);await assert.rejects(f.read(),{code:'RESEARCH_INDEX_CORRUPT'});
  }
  await writeFile(file,Buffer.from([0xff]));await assert.rejects(f.read(),{code:'RESEARCH_INVALID_UTF8'});
});

for(const level of ['data','projects','project','docs'])test('rejects a linked or junction '+level+' directory even when its target is inside the fixture',async t=>{
  const f=await fixture(t),source={data:f.dataDir,projects:path.join(f.dataDir,'projects'),project:f.folder,docs:f.docs}[level],moved=source+'-actual';await rename(source,moved);await symlink(moved,source,process.platform==='win32'?'junction':'dir');await assert.rejects(f.read(),{code:'RESEARCH_STORAGE_UNSAFE'});
});

for(const name of ['index','document'])test('rejects redirection at the '+name+' entry before reading its target',async t=>{
  const f=await fixture(t),file=name==='index'?path.join(f.folder,'index.json'):path.join(f.docs,id+'.md'),target=file+'.actual';await rename(file,target);
  // Windows file symlinks require privileges absent in this fixture. Junctions
  // exercise an actual reparse entry at the exact otherwise-readable file path.
  if(process.platform==='win32'){const redirected=path.join(f.root,'redirected');await mkdir(redirected);await symlink(redirected,file,'junction');}
  else await symlink(target,file,'file');
  await assert.rejects(f.read(),{code:'RESEARCH_STORAGE_UNSAFE'});
});

test('rejects hard-linked documents instead of opening data outside its namespace',async t=>{
  const f=await fixture(t),file=path.join(f.docs,id+'.md'),outside=path.join(f.root,'outside.txt');await writeFile(outside,'Outside content');await rm(file);await link(outside,file);await assert.rejects(f.read(),{code:'RESEARCH_STORAGE_UNSAFE'});assert.equal(await readFile(outside,'utf8'),'Outside content');
});
