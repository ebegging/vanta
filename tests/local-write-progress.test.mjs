import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,writeFile,rename,unlink,stat,readdir,utimes,rm,lstat} from 'node:fs/promises';
import {createLocalWorkProgress} from '../tools/local-work-progress.mjs';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(sourceRoot,'server.mjs'),'utf8');
const activitySource=await readFile(path.join(sourceRoot,'public/activity.js'),'utf8');
function actualFunctions(start,end){const first=source.indexOf(start),last=source.indexOf(end,first+start.length);assert.ok(first>=0&&last>first,'Production function boundaries must exist.');return source.slice(first,last);}
function savedAction(tool,value){
  const branch=source.indexOf(tool==='site_write'?"} else if (isSite||name==='codex_status') {":"} else if (isComputer) {"),start=source.indexOf('const action={tool:name,kind:',branch),end=source.indexOf('};',start)+2;
  assert.ok(branch>=0&&start>branch&&end>start,'Production action initializer must exist.');
  const fieldsStart=source.indexOf('function computerActionFields('),fieldsEnd=source.indexOf('\n',fieldsStart),context={name:tool,value,args:{project:'fixture',file:value.file},BUILD_MUTATIONS:new Set(['site_write','site_patch']),BUILD_COMMANDS:new Set()};
  vm.runInNewContext(source.slice(fieldsStart,fieldsEnd)+'\n'+source.slice(start,end)+(tool==='file_write'?'\nObject.assign(action,computerActionFields(value));':'')+'\nglobalThis.saved=action;',context);return context.saved;
}
function activityFor(action){const context={window:{},Date,Intl,Map,Set,WeakMap,setInterval,clearInterval};vm.runInNewContext(activitySource,context);return context.window.VantaActivity.derive({actions:[action]});}

// Run the production write, validation and atomic replacement functions against
// disposable files. Path resolvers isolate this harness; receipt and write logic
// are read directly from the final server source, not duplicated in the test.
async function fixture(t){
  const parent=await mkdtemp(path.join(tmpdir(),'vanta-local-write-progress-')),projectsDir=path.join(parent,'projects'),folder=path.join(projectsDir,'fixture');await mkdir(folder,{recursive:true});
  t.after(async()=>{assert.equal(path.dirname(path.resolve(parent)),path.resolve(tmpdir()));assert.equal((await lstat(parent)).isSymbolicLink(),false);await rm(parent,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  const projectPreviewRevisions=new Map(),teamJobs=new Map(),workspace={folder,label:'fixture workspace'},pathChecks=[];
  const resolve=async file=>{pathChecks.push(file);if(typeof file!=='string'||path.isAbsolute(file)||file.split(/[\\/]/).includes('..'))throw Error('Rejected path outside fixture');const full=path.resolve(folder,file);assert.ok(full.startsWith(folder+path.sep));await mkdir(path.dirname(full),{recursive:true});return {full,rel:file};};
  const context={Buffer,process,path,readFile,writeFile,rename,unlink,randomUUID,execFileAsync:promisify(execFile),nodeBinary:process.execPath,projectsDir,projectPreviewRevisions,teamJobs,localEditInstance:null,
    assertProjectTextPath:file=>{if(file==='.env')throw Error('Credential file path is not writable');},siteProjectFile:async(project,file)=>{assert.equal(project,'fixture');return resolve(file);},computerWorkspacePath:async(_workspace,file)=>resolve(file),computerProjectMetadata:async()=>({project:'fixture'}),localTaskTargets:()=>[]};
  vm.runInNewContext(actualFunctions('async function validateProjectText(','async function siteGrep(')+'\n'+actualFunctions('async function computerWrite(','function pythonExecutionFields(')+'\nglobalThis.api={siteWrite,computerWrite};',context);
  return {folder,workspace,projectPreviewRevisions,teamJobs,pathChecks,context,async write(tool,file,content){return tool==='site_write'?await context.api.siteWrite('fixture',file,content):await context.api.computerWrite(workspace,file,content);}};
}
function recovering(){const tracker=createLocalWorkProgress(),inspection={tool:'site_read',args:{project:'fixture',file:'same.txt'},result:{success:true,content:'same'}};for(let n=0;n<3;n++)tracker.observe(inspection);tracker.recoveryApplied();return {tracker,inspection};}

for(const tool of ['site_write','file_write']){
  test(`${tool}: identical UTF-8 bytes preserve original mtime and preview revision and cannot reset recovery`,async t=>{
    const f=await fixture(t),file='same.txt',full=path.join(f.folder,file),content='Same source text π\r\n';await writeFile(full,content);await utimes(full,new Date('2020-01-01T00:00:00Z'),new Date('2020-01-01T00:00:00Z'));const before=await stat(full,{bigint:true});f.projectPreviewRevisions.set('fixture',9);
    const receipt=await f.write(tool,file,content),after=await stat(full,{bigint:true});assert.equal(receipt.success,true);assert.equal(receipt.noOp,true);assert.equal(receipt.written,false);assert.equal(receipt.status,'unchanged');assert.equal(receipt.bytes,Buffer.byteLength(content));assert.equal(await readFile(full,'utf8'),content);assert.equal(after.mtimeNs,before.mtimeNs);assert.equal(after.ino,before.ino);assert.equal(f.projectPreviewRevisions.get('fixture'),9);
    const {tracker,inspection}=recovering();assert.notEqual(tracker.observe({tool,args:{file,content},result:receipt}).reset,true);assert.equal(tracker.observe(inspection).code,'MODEL_WORK_STALLED');assert.deepEqual(await readdir(f.folder),[file]);
  });

  test(`${tool}: changed and new files return actual write receipts and advance the preview revision`,async t=>{
    const f=await fixture(t),full=path.join(f.folder,'same.txt');await writeFile(full,'before');await utimes(full,new Date('2020-01-01T00:00:00Z'),new Date('2020-01-01T00:00:00Z'));const before=await stat(full,{bigint:true});f.projectPreviewRevisions.set('fixture',3);
    const receipt=await f.write(tool,'same.txt','after');assert.equal(receipt.success,true);assert.equal(receipt.written,true);assert.notEqual(receipt.noOp,true);assert.equal(await readFile(full,'utf8'),'after');assert.notEqual((await stat(full,{bigint:true})).mtimeNs,before.mtimeNs);assert.equal(f.projectPreviewRevisions.get('fixture'),4);
    const {tracker,inspection}=recovering();assert.equal(tracker.observe({tool,args:{file:'same.txt',content:'after'},result:receipt}).reset,true);assert.equal(tracker.observe(inspection).state,'continue');
    const created=await f.write(tool,'new.txt','new file');assert.equal(created.written,true);assert.equal(created.success,true);assert.equal(await readFile(path.join(f.folder,'new.txt'),'utf8'),'new file');assert.equal(f.projectPreviewRevisions.get('fixture'),5);assert.deepEqual((await readdir(f.folder)).sort(),['new.txt','same.txt']);
  });

  test(`${tool}: identical invalid source still fails validation before no-op detection`,async t=>{
    const f=await fixture(t),content='export const = ;\n',full=path.join(f.folder,'invalid.mjs');await writeFile(full,content);await utimes(full,new Date('2020-01-01T00:00:00Z'),new Date('2020-01-01T00:00:00Z'));const before=await stat(full,{bigint:true});
    const receipt=await f.write(tool,'invalid.mjs',content);assert.equal(receipt.success,false);assert.equal(receipt.status,'needs_correction');assert.equal(receipt.written,false);assert.match(receipt.diagnostics,/SyntaxError/);assert.notEqual(receipt.noOp,true);assert.equal((await stat(full,{bigint:true})).mtimeNs,before.mtimeNs);assert.equal(await readFile(full,'utf8'),content);assert.equal(f.projectPreviewRevisions.size,0);assert.deepEqual(await readdir(f.folder),['invalid.mjs']);
  });

  test(`${tool}: read errors other than ENOENT propagate and do not overwrite the original`,async t=>{
    const f=await fixture(t),full=path.join(f.folder,'locked.txt');await writeFile(full,'original');f.context.readFile=async()=>{throw Object.assign(Error('Fixture access denied'),{code:'EACCES'});};
    await assert.rejects(f.write(tool,'locked.txt','replacement'),{code:'EACCES'});assert.equal(await readFile(full,'utf8'),'original');assert.equal(f.projectPreviewRevisions.size,0);assert.deepEqual(await readdir(f.folder),['locked.txt']);
  });

  test(`${tool}: path rejection is retained before a duplicate write can be accepted`,async t=>{
    const f=await fixture(t);await assert.rejects(f.write(tool,'../outside.txt','content'),/outside fixture/);assert.equal(f.projectPreviewRevisions.size,0);assert.deepEqual(await readdir(f.folder),[]);
  });

  test(`${tool}: saved chat receipts preserve no-op truth, actual writes and validation failures in activity`,async t=>{
    const f=await fixture(t);await writeFile(path.join(f.folder,'same.txt'),'same');
    const unchanged=savedAction(tool,await f.write(tool,'same.txt','same'));assert.equal(unchanged.success,true);assert.equal(unchanged.kind,'read');assert.equal(unchanged.noOp,true);assert.equal(unchanged.written,false);assert.equal(unchanged.status,'unchanged');assert.match(unchanged.detail,/no write was necessary/);assert.equal(activityFor(unchanged).counts.files,0);assert.equal(activityFor(unchanged).outputs.length,0);
    const written=savedAction(tool,await f.write(tool,'same.txt','changed'));assert.equal(written.success,true);assert.equal(written.kind,'write');assert.equal(written.written,true);assert.notEqual(written.noOp,true);assert.equal(activityFor(written).counts.files,1);
    const invalid=savedAction(tool,await f.write(tool,'invalid.json','{invalid'));assert.equal(invalid.success,false);assert.equal(invalid.written,false);assert.notEqual(invalid.noOp,true);assert.equal(invalid.status,'needs_correction');assert.match(invalid.diagnostics,/Invalid JSON/);assert.equal(activityFor(invalid).counts.files,0);assert.equal(activityFor(invalid).counts.needsContext,1);
  });
}

test('computer write ownership blocks even identical contents before any no-op receipt',async t=>{
  const f=await fixture(t),full=path.join(f.folder,'same.txt');await writeFile(full,'same');f.teamJobs.set('active',{task:{id:'another-task',project:'fixture'}});
  const receipt=await f.write('file_write','same.txt','same');assert.equal(receipt.success,false);assert.equal(receipt.status,'needs_context');assert.match(receipt.message,/owns this project/);assert.notEqual(receipt.noOp,true);assert.equal(f.projectPreviewRevisions.size,0);
});

test('shared computer action fields retain true runtime failures along with existing capture metadata',()=>{
  const action=savedAction('file_write',{success:false,status:'failed',error:'Actual write failed',written:false,screenshotCaptured:false,screenshotError:'Original capture error',completedSteps:2});assert.equal(action.success,false);assert.equal(action.error,'Actual write failed');assert.equal(action.screenshotCaptured,false);assert.equal(action.screenshotError,'Original capture error');assert.equal(action.completedSteps,2);assert.equal(action.written,false);assert.notEqual(action.noOp,true);assert.equal(activityFor(action).counts.failed,1);assert.equal(activityFor(action).counts.files,0);
});
