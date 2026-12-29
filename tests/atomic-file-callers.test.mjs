import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {atomicWriteFile,atomicWriteJson} from '../tools/atomic-file.mjs';
import {atomicJson} from '../tools/apply-approved-update.mjs';

const source=await fs.readFile(new URL('../server.mjs',import.meta.url),'utf8');
function load(start,end,context){vm.runInContext(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))),context);}
async function fixture(t){
  const root=await fs.mkdtemp(path.join(tmpdir(),'vanta-atomic-callers-'));
  t.after(async()=>{t.mock.restoreAll();assert.equal(path.dirname(root),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-atomic-callers-/);await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  return root;
}

test('instance and updater wrappers retain JSON formats and exact Windows retry schedules',async t=>{
  const root=await fixture(t),calls=[],context=vm.createContext({path,process:{env:{}},instanceFile:path.join(root,'state','instance.json'),instance:{app:'Vanta'},instanceControlToken:randomUUID(),
    atomicWriteJson:async(...args)=>{calls.push(args);await atomicWriteJson(...args);}});
  load('async function writeInstanceRecord(', 'function cleanupInstanceRecord(',context);
  load('async function atomicUpdateJson(', 'const pollApprovedUpdateState=',context);
  await context.writeInstanceRecord();const record={app:'Vanta',controlToken:context.instanceControlToken};
  assert.equal(await fs.readFile(context.instanceFile,'utf8'),JSON.stringify(record)+'\n');
  assert.equal(calls[0][2].renameRetries,14);assert.deepEqual([0,6,13].map(calls[0][2].renameRetryDelay),[30,200,200]);
  const filename=path.join(root,'state','pending.json'),value={schema:1,nested:{status:'pending'}};
  await context.atomicUpdateJson(filename,value);assert.equal(await fs.readFile(filename,'utf8'),JSON.stringify(value,null,2)+'\n');
  assert.equal(calls[1][2].renameRetries,10);assert.deepEqual([0,9].map(calls[1][2].renameRetryDelay),[30,300]);
  await atomicJson(filename,value);assert.equal(await fs.readFile(filename,'utf8'),JSON.stringify(value,null,2)+'\n');
  assert.deepEqual((await fs.readdir(path.dirname(filename))).sort(),['instance.json','pending.json']);
});

test('cloud save freezes queued snapshots and retains private write mode without changing JSON bytes',async t=>{
  const root=await fixture(t),writes=[],context=vm.createContext({JSON,dataDir:root,cloudSaveQueue:Promise.resolve(),mkdir:fs.mkdir,
    atomicWriteFile:async(file,text,options)=>{writes.push({text,options});await atomicWriteFile(file,text,options);}});
  load('function cloudAtomicSave(', 'async function updateCloudConfig(',context);
  const filename=path.join(root,'config.json'),value={enabled:false};const first=context.cloudAtomicSave(filename,value);value.enabled=true;
  await Promise.all([first,context.cloudAtomicSave(filename,value)]);
  assert.deepEqual(writes.map(write=>write.text),[JSON.stringify({enabled:false},null,2),JSON.stringify({enabled:true},null,2)]);
  assert.ok(writes.every(write=>write.options.mode===0o600));assert.equal(await fs.readFile(filename,'utf8'),writes[1].text);
});

test('project revisions advance only after a real atomic replacement succeeds',async t=>{
  const projectsDir=await fixture(t),filename=path.join(projectsDir,'fixture','main.js');await fs.mkdir(path.dirname(filename));
  const revisions=new Map(),context=vm.createContext({path,projectsDir,projectPreviewRevisions:revisions,atomicWriteFile});
  load('async function writeProjectTextAtomically(', 'async function siteWrite(',context);
  await context.writeProjectTextAtomically(filename,'export const value=1;\n');assert.equal(revisions.get('fixture'),1);
  t.mock.method(fs,'rename',async()=>{throw Object.assign(Error('denied'),{code:'EACCES'});});
  await assert.rejects(context.writeProjectTextAtomically(filename,'changed'),{code:'EACCES'});
  assert.equal(revisions.get('fixture'),1);assert.equal(await fs.readFile(filename,'utf8'),'export const value=1;\n');assert.deepEqual(await fs.readdir(path.dirname(filename)),['main.js']);
});

test('optional module loaders remain lazy and share a single promise across concurrent callers',async()=>{
  const calls=[],context=vm.createContext({loadModule:specifier=>{calls.push(specifier);return Promise.resolve({specifier});}});
  const code=source.slice(source.indexOf('let selfUpdateSourcesPromise,'),source.indexOf('let port ='));
  // Supply a deterministic import transport while exercising the actual server loaders.
  vm.runInContext(code.replaceAll('import(','loadModule('),context);assert.deepEqual(calls,[]);
  for(const [name,file] of [['loadSelfUpdateSources','self-update-sources'],['loadResearchEvidence','research-evidence'],['loadLocalProviderModule','local-provider'],['loadBenchmarkModule','local-performance-benchmark']]){
    const first=context[name](),second=context[name]();assert.equal(first,second);assert.deepEqual(await first,{specifier:'./tools/'+file+'.mjs'});
    assert.equal(calls.filter(value=>value==='./tools/'+file+'.mjs').length,1);
    assert.equal(source.split("import('./tools/"+file+".mjs')").length-1,1);
  }
});
