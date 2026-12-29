import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createPythonBuilder,PYTHON_BUILD_TOOLS} from '../tools/python-builder.mjs';
import {executionReceipt,auditProjectEvidence} from '../tools/project-completion-audit.mjs';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(process.env.VANTA_TEST_TEMP||os.tmpdir(),'vanta-python-builder-tests');
test('artifact inspection exposes actual registered paths and historical checks without executing or granting new acceptance',async t=>{
 const f=await fixture(t,{packaging:{name:'Registered App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
 const built=await f.service.execute('python_project',{action:'build'},f.context),calls=f.calls.length;
 const result=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},{...f.context,runEnabled:false}),r=result.artifactInspection.registeredBuild;
 assert.equal(result.success,true);assert.equal(result.executed,false);assert.equal(result.functionalityVerified,false);assert.equal(f.calls.length,calls);
 assert.equal(r.buildId,built.buildId);assert.equal(r.executable,built.executable);assert.equal(r.sha256,built.build.executableSha256);assert.equal(r.integrityVerified,true);assert.equal(r.sourceCurrent,true);
 assert.equal(r.previousVerification.origin,'saved_build_receipt');assert.equal(r.previousVerification.checks,1);assert.equal(r.previousVerification.exitCode,0);
 assert.equal(JSON.parse(await fs.readFile(r.receiptPath,'utf8')).executable,r.executable);
 const state={project:'fixture',projectId:'fixture-id',projectType:'python',revision:'rev',operationRevision:'rev'};
 const evidence=executionReceipt(state,state,'python_project',result);assert.equal(evidence.executed,false);assert.deepEqual(evidence.evidence,[]);
 const inspected=await f.service.execute('python_project',{action:'inspect'},{...f.context,runEnabled:false});
 assert.equal(inspected.plan.entryPoint,'main.py');assert.equal(inspected.artifactInspection.registeredBuild.executable,r.executable);
});
test('Python inspect reuses static observations across roles but refreshes interpreter and artifact state',async t=>{
 const f=await fixture(t,{packaging:{name:'Inspection App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
 await fs.writeFile(path.join(f.base,'host-python.exe'),'Fixture interpreter');
 const built=await f.service.execute('python_project',{action:'build'},f.context),owner={};
 const inspect=role=>f.service.execute('python_project',{action:'inspect'},{...f.context,inspectionOwner:owner,inspectionRole:role});
 const first=await inspect('researcher'),before=f.calls.length,staticCalls=()=>f.calls.filter(call=>call.args.some(arg=>arg.includes('VANTA_STATIC_PROJECT_INSPECTION'))).length,count=staticCalls();
 const second=await inspect('coder');assert.equal(second.success,true);assert.equal(staticCalls(),count);assert.ok(f.calls.length>before,'interpreter discovery remains current');
 assert.equal(second.inspectionReuse.fromRole,'researcher');assert.equal(second.inspectionReuse.scope,'python_static_syntax_and_metadata');assert.match(second.inspectionReuse.message,/interpreter discovery and registered artifact inspection were refreshed/);assert.doesNotMatch(second.inspectionReuse.message,/No inspection command/);assert.equal(second.syntaxCheck.historical,true);assert.equal(second.syntaxCheck.launched,false);assert.equal(second.artifactInspection.registeredBuild.integrityVerified,true);assert.equal(second.functionalityVerified,false);assert.deepEqual(second.inspection,first.inspection);
 await fs.appendFile(built.executable,'tampered');const changed=await inspect('reviewer');assert.equal(changed.artifactInspection.success,false);assert.equal(changed.artifactInspection.registeredBuild,null);assert.equal(staticCalls(),count);
 await fs.appendFile(path.join(f.folder,'main.py'),'\nprint("updated")');await inspect('coder');assert.equal(staticCalls(),count+1);
 await fs.appendFile(path.join(f.base,'host-python.exe'),'updated');await inspect('reviewer');assert.equal(staticCalls(),count+2);
 await f.service.execute('python_project',{action:'inspect'},{...f.context,inspectionOwner:{}});assert.equal(staticCalls(),count+3);
 f.service.releaseInspection(owner);const released=await inspect('reviewer');assert.equal(released.inspectionReuse,undefined);assert.equal(staticCalls(),count+4);
});
test('failed Python static inspections are never reused',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.base,'host-python.exe'),'Fixture interpreter');const owner={};
 f.setIntercept(call=>call.args.some(arg=>arg.includes('VANTA_STATIC_PROJECT_INSPECTION'))?{exitCode:1,stdout:JSON.stringify({metadata:{},guarded:[],checked:1,failures:[{file:'main.py',error:'invalid syntax'}]}),stderr:'invalid syntax'}:null);
 for(const role of ['researcher','coder'])assert.equal((await f.service.execute('python_project',{action:'inspect'},{...f.context,inspectionOwner:owner,inspectionRole:role})).success,false);
 assert.equal(f.calls.filter(call=>call.args.some(arg=>arg.includes('VANTA_STATIC_PROJECT_INSPECTION'))).length,2);
});
test('artifact inspection distinguishes no build from an unknown explicit build and cannot traverse',async t=>{
 const f=await fixture(t);
 const empty=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},{...f.context,runEnabled:false});
 assert.equal(empty.success,true);assert.equal(empty.status,'not_built');assert.equal(empty.registeredBuild,null);
 const absent=await f.service.execute('python_project',{action:'inspect',artifactOnly:true,buildId:'00000000-0000-0000-0000-000000000000'},f.context);
 assert.equal(absent.success,false);assert.equal(absent.registeredBuild,null);assert.equal(absent.status,'needs_build');assert.equal(f.calls.length,0);
 await assert.rejects(f.service.execute('python_project',{action:'inspect',artifactOnly:true,buildId:'../other/artifact.json'},f.context),/registered build ID/);
});
test('artifact inspection reports stale source and retains the historical verification without rerunning it',async t=>{
 const f=await fixture(t,{packaging:{name:'Stale App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
 const built=await f.service.execute('python_project',{action:'build'},f.context),calls=f.calls.length;
 await fs.appendFile(path.join(f.folder,'main.py'),'\nprint("source changed")');
 const result=await f.service.execute('python_project',{action:'inspect',artifactOnly:true,buildId:built.buildId},f.context);
 assert.equal(result.success,false);assert.equal(result.status,'needs_build');assert.equal(result.functionalityVerified,false);assert.equal(result.registeredBuild.integrityVerified,true);assert.equal(result.registeredBuild.sourceCurrent,false);assert.equal(result.registeredBuild.previousVerification.success,true);assert.equal(f.calls.length,calls);
});
test('artifact inspection rejects executable or dependent-library changes instead of returning trusted paths',async t=>{
 for(const kind of ['exe','library']){
  const f=await fixture(t,{packaging:{name:'Integrity App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
  const built=await f.service.execute('python_project',{action:'build'},f.context),calls=f.calls.length;
  await fs.appendFile(kind==='exe'?built.executable:built.build.bundleFiles.find(x=>x.file.endsWith('.dll')).path,'changed');
  const result=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},f.context);
  assert.equal(result.success,false);assert.equal(result.registeredBuild,null);assert.match(result.error,/changed after the build/);assert.equal(f.calls.length,calls);
 }
});
test('artifact inspection reads the current receipt and rejects a different project or build identity',async t=>{
 const f=await fixture(t,{packaging:{name:'Identity App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
 const built=await f.service.execute('python_project',{action:'build'},f.context);
 const inspected=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},f.context),file=inspected.registeredBuild.receiptPath,original=JSON.parse(await fs.readFile(file,'utf8')),calls=f.calls.length;
 for(const receipt of [{...original,projectRoot:path.dirname(f.folder)},{...original,buildId:'00000000-0000-0000-0000-000000000000'},{...original,success:false}]){
  await fs.writeFile(file,JSON.stringify(receipt));
  const result=await f.service.execute('python_project',{action:'inspect',artifactOnly:true,buildId:built.buildId},f.context);
  assert.equal(result.success,false);assert.equal(result.registeredBuild,null);assert.equal(f.calls.length,calls);
 }
});
test('declared unbundled documentation does not invalidate an executable but runtime edits still do',async t=>{
 const f=await fixture(t,{packaging:{name:'Documentation App',documentationFiles:['README.md'],smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
 await fs.writeFile(path.join(f.folder,'README.md'),'Build instructions');
 const built=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(built.success,true);
 assert.deepEqual(built.build.sourceFingerprint.excludedDocumentation,['README.md']);
 assert.equal(built.build.sourceFingerprint.files.some(item=>item.file==='README.md'),false);
 await fs.appendFile(path.join(f.folder,'README.md'),'\nActual build receipt');
 const verified=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(verified.success,true);assert.equal(verified.functionalityVerified,true);
 await f.service.verifyArtifact({folder:f.folder,buildId:built.buildId});
 await fs.appendFile(path.join(f.folder,'main.py'),'\nprint("changed")');
 const stale=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(stale.status,'needs_build');assert.equal(stale.functionalityVerified,false);
});
test('bundled documentation remains an executable input even when declared documentation',async t=>{
 const f=await fixture(t,{packaging:{name:'Bundled Docs',documentationFiles:['README.md'],assets:['README.md'],smoke:{args:['--self-test','--report','{report}'],report:'file'}}});
 await fs.writeFile(path.join(f.folder,'README.md'),'Runtime help');
 const built=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(built.success,true);assert.deepEqual(built.build.sourceFingerprint.excludedDocumentation,[]);
 assert.ok(built.build.sourceFingerprint.files.some(item=>item.file==='README.md'));
 await fs.appendFile(path.join(f.folder,'README.md'),' updated');
 const stale=await f.service.execute('python_smoke',{buildId:built.buildId},f.context);assert.equal(stale.status,'needs_build');assert.equal(stale.functionalityVerified,false);
});
test('documentation declarations cannot exclude runtime code, traverse outside the project or silently ignore missing paths',async t=>{
 for(const file of ['main.py','../README.md','missing.md']){
  const f=await fixture(t,{packaging:{documentationFiles:[file]}});
  await assert.rejects(f.service.execute('python_project',{action:'build'},f.context),/documentation paths|project-relative|unavailable|does not exist|ENOENT/i);
 }
});
test('a bare smoke filename resolves only to the selected hash-checked registered build',async t=>{
 const f=await fixture(t,{packaging:{backend:'pyinstaller',name:'Fixture App',mode:'onefile',smoke:{args:['--smoke-test','--report','{report}'],report:'file'}}});
 const built=await f.service.execute('python_project',{action:'build'},f.context);
 const result=await f.service.execute('python_smoke',{buildId:built.buildId,artifact:path.basename(built.executable)},f.context);
 assert.equal(result.success,true);assert.equal(result.artifactResolution.resolved,built.executable);assert.equal(result.commandResult.command,built.executable);
 for(const artifact of ['Other.exe','dist/Fixture App.exe',path.join(f.folder,'Fixture App.exe')])await assert.rejects(f.service.execute('python_smoke',{buildId:built.buildId,artifact},f.context),/unchanged registered/);
 await fs.writeFile(built.executable,'modified');await assert.rejects(f.service.execute('python_smoke',{buildId:built.buildId,artifact:path.basename(built.executable)},f.context),/executable changed/);
});
test('registered native completion evidence is rechecked without executing the app and rejects changed source or bundles',async t=>{
 const f=await fixture(t,{packaging:{backend:'pyinstaller',name:'Fixture App',mode:'directory',smoke:{args:['--smoke-test','--report','{report}'],report:'file'}}});
 const built=await f.service.execute('python_project',{action:'build'},f.context);
 assert.equal(built.success,true);assert.equal(built.smoke.commandResult.exitCode,0);assert.equal(built.smoke.nativeArtifact.kind,'native');
 const state={project:'fixture',projectId:'id',projectType:'python',revision:'rev',operationRevision:'rev'},receipt=executionReceipt(state,state,'python_project',built);
 const task={actions:[],evidenceReceipts:[receipt],acceptanceCriteria:[{category:'application_behavior',required:true},{category:'package_verification',required:true,requiredKinds:['native']}]};
 const calls=f.calls.length,verified=await f.service.verifyArtifact({folder:f.folder,buildId:built.buildId});assert.equal(f.calls.length,calls);
 assert.equal(auditProjectEvidence(task,state,{[verified.file]:verified.sha256}).functionalityVerified,true);
 const source=await fs.readFile(path.join(f.folder,'main.py'));await fs.appendFile(path.join(f.folder,'main.py'),'# changed\n');
 await assert.rejects(f.service.verifyArtifact({folder:f.folder,buildId:built.buildId}),/current source/);await fs.writeFile(path.join(f.folder,'main.py'),source);
 const dll=path.join(path.dirname(verified.file),'dependency.dll'),original=await fs.readFile(dll);await fs.writeFile(dll,'changed');
 await assert.rejects(f.service.verifyArtifact({folder:f.folder,buildId:built.buildId}),/bundle changed/);await fs.writeFile(dll,original);
 await fs.writeFile(verified.file,'changed executable');await assert.rejects(f.service.verifyArtifact({folder:f.folder,buildId:built.buildId}),/executable changed/);
 assert.equal(f.calls.length,calls);
});
async function fixture(t,manifest={}){
 await fs.mkdir(parent,{recursive:true});const base=await fs.mkdtemp(path.join(parent,'case-')),home=path.join(base,'vanta'),folder=path.join(base,'original app'),buildRoot=path.join(base,'build-cache');await fs.mkdir(home);await fs.mkdir(folder);await fs.mkdir(path.join(folder,'assets'));await fs.writeFile(path.join(folder,'assets/message.txt'),'Original asset');await fs.writeFile(path.join(folder,'main.py'),'print("Original source")\n');await fs.writeFile(path.join(folder,'requirements.txt'),'');
 const cfg={version:'1.2.3',python:{version:'3.11'},packaging:{backend:'pyinstaller',name:'Fixture App',assets:['assets'],...manifest.packaging},...manifest};await fs.writeFile(path.join(folder,'vanta.project.json'),JSON.stringify(cfg));
 const calls=[];let intercept=()=>null,metadata={};
 const runner=async(command,args,options)=>{
  const call={command,args,options};calls.push(call);const intercepted=await intercept(call);if(intercepted)return intercepted;
  const ok=(stdout='')=>({exitCode:0,stdout,stderr:''});
  if(args.some(arg=>arg.includes('VANTA_STATIC_PROJECT_INSPECTION'))){const request=JSON.parse(await fs.readFile(args.at(-1),'utf8'));return ok(JSON.stringify({metadata,guarded:[],checked:request.files.length,failures:[]}));}
  if(args.includes('platform.python_version()'))return ok();
  if(args.some(arg=>arg.includes('platform.python_version')))return ok(JSON.stringify({executable:path.join(base,'host-python.exe'),version:'3.11.11',architecture:'AMD64'}));
  if(args[0]==='-m'&&args[1]==='venv'){const py=path.join(args[2],process.platform==='win32'?'Scripts/python.exe':'bin/python');await fs.mkdir(path.dirname(py),{recursive:true});await fs.writeFile(py,'Mock environment interpreter');return ok('Venv created');}
  if(command.endsWith('vswhere.exe'))return ok('C:/BuildTools\n');
  if(command==='where.exe')return ok('C:/BuildTools/cl.exe\n');
  if(args.some(arg=>arg.includes('importlib.metadata')))return ok('9.9.9\n');
  if(args[0]==='-m'&&args[1]==='pip'){if(args[2]==='freeze')return ok('fixture-package==1.0\n');if(args[2]==='check')return ok('No broken requirements found.\n');return ok('Installed selected dependencies.\n');}
  if(args[0]==='-m'&&args[1]==='pipdeptree')return ok('[{"package":{"key":"fixture-package","installed_version":"1.0"},"dependencies":[]}]');
  if(args[0]==='-m'&&args[1]==='pip_audit')return ok('{"dependencies":[]}');
  if(args[0]==='-m'&&args[1]==='PyInstaller'){const dist=args[args.indexOf('--distpath')+1],name=args[args.indexOf('--name')+1],exe=path.join(dist,...(args.includes('--onefile')?[]:[name]),name+'.exe');await fs.mkdir(path.dirname(exe),{recursive:true});await fs.writeFile(exe,'Mock fresh '+name);if(!args.includes('--onefile'))await fs.writeFile(path.join(path.dirname(exe),'dependency.dll'),'Mock dependent library');return ok('Packaged the configured original source.\n');}
  if(args[0]?.endsWith('build_cxfreeze.py')){const c=JSON.parse(await fs.readFile(args[0].replace(/\.py$/,'.json'),'utf8'));await fs.mkdir(c.bundle,{recursive:true});await fs.writeFile(path.join(c.bundle,c.name+'.exe'),'Mock fresh cx_Freeze executable');await fs.writeFile(path.join(c.bundle,'library.dll'),'Mock cx_Freeze library');if(args.includes('bdist_msi'))await fs.writeFile(path.join(args[args.indexOf('--dist-dir')+1],c.name+'.msi'),'Mock MSI');return ok('cx_Freeze package built.\n');}
  if(args[0]==='-m'&&args[1]==='nuitka'){const dist=args.find(arg=>arg.startsWith('--output-dir=')).slice(13),name=args.find(arg=>arg.startsWith('--output-filename=')).slice(18),exe=path.join(dist,...(args.includes('--mode=onefile')?[]:['main.dist']),name);await fs.mkdir(path.dirname(exe),{recursive:true});await fs.writeFile(exe,'Mock fresh Nuitka executable');return ok('Nuitka compiled original source.\n');}
  if(args.includes('--report')){const report=args[args.indexOf('--report')+1];await fs.writeFile(report,JSON.stringify(args.includes('--benchmark')?{result:{sum:55}}:{passed:true,checks:[{name:'Load packaged asset',passed:true}]}));return ok();}
  return ok();
 };
 const service=createPythonBuilder({home,buildRoot,pythonCommand:args=>['py.exe',['-3.11',...args]],runImpl:runner});const context={folder,project:'fixture-app',runEnabled:true};
 t.after(async()=>{assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.match(path.basename(base),/^case-/);await fs.rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:50});});
 return {base,home,folder,buildRoot,cfg,calls,service,context,setMetadata:value=>{metadata=value;},setIntercept:value=>{intercept=value;},writeConfig:async value=>{await fs.writeFile(path.join(folder,'vanta.project.json'),JSON.stringify(value));}};
}

test('verify returns current smoke evidence once and keeps complete build history inspectable',async t=>{
 const f=await fixture(t,{packaging:{smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context);
 const inspected=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},f.context),receiptPath=inspected.registeredBuild.receiptPath;
 const receipt=JSON.parse(await fs.readFile(receiptPath,'utf8'));receipt.output='Historical build log\n'.repeat(10000);await fs.writeFile(receiptPath,JSON.stringify(receipt));
 const verified=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(verified.success,true);assert.equal(verified.checks,1);assert.equal(verified.smoke,undefined);assert.equal(verified.verification,undefined);assert.equal(verified.build.output,undefined);assert.equal(verified.build.receiptPath,receiptPath);assert.ok(JSON.stringify(verified).length<10000);assert.equal(JSON.parse(await fs.readFile(receiptPath,'utf8')).output,receipt.output);
 const state={project:'fixture',projectId:'id',projectType:'python',revision:'rev'},evidence=executionReceipt(state,state,'python_project',verified);assert.ok(evidence.executed);assert.ok(evidence.evidence.every(item=>item.passed));
 f.setIntercept(call=>call.command===built.executable?{exitCode:1,stdout:'',stderr:'Actual application failure'}:null);
 const failed=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(failed.success,false);assert.equal(failed.functionalityVerified,false);assert.equal(failed.commandResult.exitCode,1);assert.ok(executionReceipt(state,state,'python_project',failed).evidence.every(item=>!item.passed));
});

test('compact verify bounds successful evidence, retains exact snapshots and pages them without execution',async t=>{
 const f=await fixture(t,{packaging:{name:'Compact Evidence',smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context);
 const report={passed:true,checks:Array.from({length:300},(_,i)=>({name:'Verified feature '+i,passed:true,detail:'Retained detailed evidence '.repeat(80)})),notes:'Original application evidence '.repeat(5000)},stdout='Detailed command stdout\n'.repeat(5000),stderr='Additional diagnostics\n'.repeat(1200);
 f.setIntercept(async call=>{if(call.command!==built.executable)return null;await fs.writeFile(call.args[call.args.indexOf('--report')+1],JSON.stringify(report));return {exitCode:0,stdout,stderr};});
 const result=await f.service.execute('python_project',{action:'verify',project:'fixture-app',buildId:built.buildId},f.context),saved=await fs.readFile(result.evidence.path),full=JSON.parse(saved),compactSize=Buffer.byteLength(JSON.stringify(result));
 assert.equal(result.success,true);assert.equal(result.functionalityVerified,true);assert.equal(result.checks,300);assert.equal(result.report.passed,true);assert.deepEqual(result.report.checkSummary,{total:300,passed:300,notPassed:0,shown:8,omitted:292});assert.equal(result.commandResult.stdout,undefined);assert.equal(result.commandResult.stderr,undefined);assert.equal(result.commandResult.exitCode,0);assert.equal(result.summaryOnly,true);
 assert.deepEqual(full.report,report);assert.equal(full.commandResult.stdout,stdout);assert.equal(full.commandResult.stderr,stderr);assert.equal(result.evidence.sha256,createHash('sha256').update(saved).digest('hex'));assert.equal(result.evidence.bytes,saved.length);assert.ok(compactSize<12000,'Bounded verify reply was '+compactSize+' bytes');assert.ok(compactSize<saved.length/20,'Compaction must remove repeated raw evidence, not rename it.');t.diagnostic(JSON.stringify({fullEvidenceBytes:saved.length,compactReplyBytes:compactSize,reductionPercent:100*(1-compactSize/saved.length)}));
 const before=f.calls.length,pages=[];let next={...result.nextTool.arguments,count:12000};while(next){const page=await f.service.execute('python_project',next,{...f.context,runEnabled:false});assert.equal(page.success,true);assert.equal(page.executed,false);assert.equal(page.historical,true);assert.equal(page.functionalityVerified,false);assert.ok(page.content.length<=12000);pages.push(page.content);next=page.nextTool?.arguments;}
 assert.equal(pages.join(''),saved.toString('utf8'));assert.equal(f.calls.length,before,'Evidence paging cannot discover Python or run the application.');
 const state={project:'fixture',projectId:'id',projectType:'python',revision:'rev'};assert.ok(executionReceipt(state,state,'python_project',result).evidence.every(item=>item.passed));
 const restarted=createPythonBuilder({home:f.home,buildRoot:f.buildRoot,runImpl:()=>{throw Error('Evidence retrieval executed a process');}}),page=await restarted.execute('python_project',result.nextTool.arguments,{...f.context,runEnabled:false});assert.equal(page.evidenceId,result.evidence.id);assert.equal(executionReceipt(state,state,'python_project',page).executed,false);assert.deepEqual(executionReceipt(state,state,'python_project',page).evidence,[]);
 const inspected=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},{...f.context,runEnabled:false});assert.equal(inspected.registeredBuild.verificationEvidence.id,result.evidence.id);assert.equal(inspected.registeredBuild.previousVerification.report.checkSummary.total,300);assert.ok(JSON.stringify(inspected).length<14000);
 const again=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.notEqual(again.evidence.id,result.evidence.id);assert.deepEqual(await fs.readFile(result.evidence.path),saved,'Later verification must never overwrite an earlier observation.');
});

test('compact verify keeps late failed checks, exit status and exact failure evidence',async t=>{
 const f=await fixture(t,{packaging:{smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context);
 const report={passed:true,checks:[...Array.from({length:500},(_,i)=>({name:'Passed feature '+i,passed:true})),{name:'Actual failing feature',passed:false,error:'Missing feature import at exact test location'}]},stderr='Start of diagnostic\n'+'Verbose details\n'.repeat(8000)+'Final traceback: feature import was missing';
 f.setIntercept(async call=>{if(call.command!==built.executable)return null;await fs.writeFile(call.args[call.args.indexOf('--report')+1],JSON.stringify(report));return {exitCode:1,stdout:'',stderr};});
 const result=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(result.success,false);assert.equal(result.functionalityVerified,false);assert.equal(result.commandResult.exitCode,1);assert.match(result.error,/Start of diagnostic/);assert.match(result.error,/Final traceback/);assert.equal(result.report.checkSummary.notPassed,1);assert.equal(result.report.checks[0].name,'Actual failing feature');assert.equal(result.report.checks[0].passed,false);assert.ok(Buffer.byteLength(JSON.stringify(result))<15000);assert.match(result.commandResult.stderr,/excerpt/);
 const full=JSON.parse(await fs.readFile(result.evidence.path));assert.deepEqual(full.report,report);assert.equal(full.commandResult.stderr,stderr);const state={project:'fixture',projectId:'id',projectType:'python',revision:'rev'};assert.ok(executionReceipt(state,state,'python_project',result).evidence.every(item=>!item.passed));
});

test('verification evidence checks ownership, integrity and paging inputs without process execution',async t=>{
 const f=await fixture(t,{packaging:{smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context),verified=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context),args=verified.nextTool.arguments,before=f.calls.length;
 const read=extra=>f.service.execute('python_project',{...args,...extra},{...f.context,runEnabled:false});
 await assert.rejects(read({evidenceId:'../outside'}),/registered verification evidence ID/);await assert.rejects(read({evidenceId:'00000000-0000-4000-8000-000000000000'}),/not registered/);await assert.rejects(read({buildId:'00000000-0000-4000-8000-000000000000'}),/project and build/);await assert.rejects(read({evidenceSha256:'0'.repeat(64)}),/integrity/);
 for(const extra of [{offset:-1},{offset:1.2},{count:0},{count:12001},{offset:Number.MAX_SAFE_INTEGER}])await assert.rejects(read(extra),/offset|count/);
 const other=path.join(f.base,'different original');await fs.mkdir(other);await assert.rejects(f.service.execute('python_project',args,{folder:other,runEnabled:false}),/not registered/);
 const original=await fs.readFile(verified.evidence.path);await fs.appendFile(verified.evidence.path,'changed');await assert.rejects(read({}),/integrity/);await fs.writeFile(verified.evidence.path,original);
 const metaFile=verified.evidence.path.replace(/\.json$/,'.meta.json'),meta=await fs.readFile(metaFile,'utf8');await fs.writeFile(metaFile,JSON.stringify({...JSON.parse(meta),projectRoot:other}));await assert.rejects(read({}),/project and build/);await fs.writeFile(metaFile,meta);
 const manifest=path.join(f.folder,'vanta.project.json'),manifestText=await fs.readFile(manifest,'utf8');await fs.writeFile(manifest,'invalid current project configuration');assert.equal((await read({})).evidenceId,verified.evidence.id,'Historical diagnostics must remain readable despite later invalid configuration.');await fs.writeFile(manifest,manifestText);
 const controller=new AbortController();controller.abort(Error('Inspection cancelled'));await assert.rejects(f.service.execute('python_project',args,{...f.context,runEnabled:false,signal:controller.signal}),/Inspection cancelled/);assert.equal(f.calls.length,before);
});

test('new smoke outcomes clear older evidence pointers while immutable earlier snapshots remain readable',async t=>{
 const f=await fixture(t,{packaging:{smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context),first=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context),original=await fs.readFile(first.evidence.path);
 f.setIntercept(async call=>{if(call.command!==built.executable)return null;await fs.writeFile(call.args[call.args.indexOf('--report')+1],JSON.stringify({passed:false,checks:[{name:'New failed check',passed:false}]}));return {exitCode:1,stdout:'',stderr:'New failed smoke'};});
 const latest=await f.service.execute('python_smoke',{buildId:built.buildId},f.context),inspected=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},{...f.context,runEnabled:false});assert.equal(latest.success,false);assert.equal(inspected.registeredBuild.previousVerification.success,false);assert.equal(inspected.registeredBuild.verificationEvidence,null);assert.equal((await f.service.execute('python_project',first.nextTool.arguments,{...f.context,runEnabled:false})).historical,true);assert.deepEqual(await fs.readFile(first.evidence.path),original);
 f.setIntercept(()=>null);const second=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.notEqual(second.evidence.id,first.evidence.id);
 const rebuilt=await f.service.execute('python_project',{action:'build',reuseUnchanged:true},f.context);assert.equal(rebuilt.success,true);assert.equal(rebuilt.build.verificationEvidence,undefined);assert.equal((await f.service.execute('python_project',{action:'inspect',artifactOnly:true},f.context)).registeredBuild.verificationEvidence,null);
 const third=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);await f.writeConfig({...f.cfg,packaging:{...f.cfg.packaging,smoke:undefined}});const setup=await f.service.execute('python_smoke',{buildId:built.buildId},f.context);assert.equal(setup.status,'needs_setup');const stale=await f.service.execute('python_project',{action:'inspect',artifactOnly:true},f.context);assert.equal(stale.registeredBuild.verificationEvidence,null);assert.equal(stale.registeredBuild.previousVerification.success,false);assert.equal((await f.service.execute('python_project',third.nextTool.arguments,{...f.context,runEnabled:false})).historical,true);
});

test('compact verification keeps stopped and setup outcomes unverified',async t=>{
 const f=await fixture(t,{packaging:{smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context);
 f.setIntercept(async call=>{if(call.command!==built.executable)return null;await fs.writeFile(call.args[call.args.indexOf('--report')+1],JSON.stringify({passed:true,checks:[{name:'Claimed check',passed:true}]}));return {status:'stopped',exitCode:null,error:'Execution stopped by request.',stdout:'Partial output',stderr:''};});
 const stopped=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(stopped.success,false);assert.equal(stopped.status,'stopped');assert.equal(stopped.functionalityVerified,false);assert.equal(stopped.commandResult.status,'stopped');assert.equal(stopped.commandResult.exitCode,null);assert.match(stopped.error,/stopped/);assert.equal(JSON.parse(await fs.readFile(stopped.evidence.path)).status,'stopped');
 const noContract=await fixture(t),unverified=await noContract.service.execute('python_project',{action:'build'},noContract.context),calls=noContract.calls.length,setup=await noContract.service.execute('python_project',{action:'verify',buildId:unverified.buildId},noContract.context);assert.equal(setup.status,'needs_setup');assert.equal(setup.success,false);assert.equal(setup.functionalityVerified,false);assert.equal(setup.commandResult,undefined);assert.equal(noContract.calls.length,calls);assert.match(setup.message,/No application was launched/);assert.equal(JSON.parse(await fs.readFile(setup.evidence.path)).status,'needs_setup');
});

test('aggregate smoke counts cannot override failed detailed checks or contradict a clean check list',async t=>{
 const f=await fixture(t,{packaging:{smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_project',{action:'build'},f.context),state={project:'fixture',projectId:'id',projectType:'python',revision:'rev'};
 for(const report of [{passed:true,testsRun:2,failed:0,checks:[{name:'Actually failed',passed:false}]},{passed:true,failed:1,checks:[{name:'Only listed check',passed:true}]},{passed:true,errors:1,checks:[{name:'Only listed check',passed:true}]}]){
  f.setIntercept(async call=>{if(call.command!==built.executable)return null;await fs.writeFile(call.args[call.args.indexOf('--report')+1],JSON.stringify(report));return {exitCode:0,stdout:'',stderr:''};});
  const result=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(result.success,false,JSON.stringify(report));assert.equal(result.functionalityVerified,false);assert.equal(result.commandResult.exitCode,0);assert.deepEqual(JSON.parse(await fs.readFile(result.evidence.path)).report,report);assert.ok(executionReceipt(state,state,'python_project',result).evidence.every(item=>!item.passed));
 }
 f.setIntercept(async call=>{if(call.command!==built.executable)return null;await fs.writeFile(call.args[call.args.indexOf('--report')+1],JSON.stringify({passed:true,testsRun:2,failed:0}));return {exitCode:0,stdout:'',stderr:''};});
 const counts=await f.service.execute('python_project',{action:'verify',buildId:built.buildId},f.context);assert.equal(counts.success,true);assert.equal(counts.checks,2);assert.equal(counts.report.testsRun,2);assert.equal(counts.report.failed,0);
});

test('build tools expose typed operations and environment status never installs or creates source copies',async t=>{
 const f=await fixture(t);assert.deepEqual(PYTHON_BUILD_TOOLS.map(item=>item.function.name),['python_project','python_environment','python_dependencies','python_build','python_smoke','python_benchmark']);const result=await f.service.execute('python_environment',{action:'status'},{folder:f.folder,runEnabled:false});assert.equal(result.success,true);assert.equal(f.calls.length,0);assert.deepEqual(await fs.readdir(f.folder),['assets','main.py','requirements.txt','vanta.project.json']);await assert.rejects(f.service.execute('python_environment',{action:'prepare'}, {...f.context,runEnabled:false}),/Run permission/);
});

test('isolated environments use the exact selected interpreter and separate project/backend identities',async t=>{
 const f=await fixture(t),first=await f.service.execute('python_environment',{action:'prepare',backend:'pyinstaller'},f.context),second=await f.service.execute('python_environment',{action:'prepare',backend:'cx_freeze'},f.context);assert.equal(first.prepared,true);assert.equal(first.pythonVersion,'3.11.11');assert.notEqual(first.environment,second.environment);assert.ok(first.environment.startsWith(f.buildRoot));assert.equal(f.calls.filter(call=>call.args[1]==='venv').length,2);assert.ok(f.calls.filter(call=>call.args[1]==='venv').every(call=>call.command.endsWith('host-python.exe')));assert.equal((await f.service.status({folder:f.folder})).environments.length,2);
});

test('dependency compatibility failures retain nonzero exits and snapshots are not described as lockfiles',async t=>{
 const f=await fixture(t);await f.service.execute('python_environment',{action:'prepare'},f.context);f.setIntercept(call=>call.args.join(' ')==='-m pip check'?{exitCode:1,stdout:'',stderr:'dependency-a requires dependency-b>=2; installed 1.0'}:null);const bad=await f.service.execute('python_dependencies',{action:'check'},f.context);assert.equal(bad.success,false);assert.equal(bad.exitCode,1);assert.match(bad.stderr,/requires/);assert.equal(await fs.readFile(bad.stderrLog,'utf8'),bad.stderr);const snapshot=await f.service.execute('python_dependencies',{action:'snapshot'},f.context);assert.equal(snapshot.success,true);assert.equal(snapshot.lockfile,false);assert.match(await fs.readFile(snapshot.savedTo,'utf8'),/fixture-package==1.0/);
});

test('all three independent backends build the same original entry into fresh explicit artifacts with hashes',async t=>{
 const f=await fixture(t),original=await fs.readFile(path.join(f.folder,'main.py'),'utf8'),receipts=[];for(const backend of ['pyinstaller','cx_freeze','nuitka']){const result=await f.service.execute('python_build',{backend,mode:'directory',installDependencies:false},f.context);assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.functionalityVerified,false);assert.match(result.buildId,/^[a-f0-9-]{36}$/);assert.equal(result.sourceSha256.length,64);assert.ok(result.artifacts[0].bytes>0);assert.equal(result.artifacts[0].sha256.length,64);assert.equal(result.entryPoint,'main.py');assert.ok(result.commands.some(item=>item.args.includes(path.join(f.folder,'main.py'))||item.args[0]?.endsWith('build_cxfreeze.py')));receipts.push(result);}
 assert.equal(new Set(receipts.map(item=>item.environment)).size,3);assert.equal(new Set(receipts.map(item=>item.buildId)).size,3);assert.equal(await fs.readFile(path.join(f.folder,'main.py'),'utf8'),original);assert.equal(await fs.stat(path.join(f.folder,'dist')).catch(()=>null),null);assert.ok(receipts[0].bundleFiles.some(file=>file.file.endsWith('dependency.dll')));assert.ok(receipts[1].bundleFiles.some(file=>file.file.endsWith('library.dll')));
});

test('unsupported format and missing compiler return actionable setup states without false successful executables',async t=>{
 const f=await fixture(t);const invalid=await f.service.execute('python_build',{backend:'cx_freeze',mode:'onefile'},f.context);assert.equal(invalid.status,'needs_setup');assert.equal(invalid.success,false);assert.equal(f.calls.length,0);
 if(process.platform==='win32'){f.setIntercept(call=>call.command==='where.exe'||call.command.endsWith('vswhere.exe')?{exitCode:1,stdout:'',stderr:'No compiler'}:null);const result=await f.service.execute('python_build',{backend:'nuitka',mode:'directory',installDependencies:false},f.context);assert.equal(result.status,'needs_setup');assert.match(result.message,/C compiler/);assert.equal(f.calls.some(call=>call.args[1]==='nuitka'),false);}
});

test('compiler failure cannot reuse a previous successful executable as a fresh build',async t=>{
 const f=await fixture(t);const first=await f.service.execute('python_build',{mode:'onefile',installDependencies:false},f.context);assert.equal(first.success,true);f.setIntercept(call=>call.args[1]==='PyInstaller'?{exitCode:9,stdout:'Before failure',stderr:'Missing dynamically imported module'}:null);const result=await f.service.execute('python_build',{mode:'onefile',installDependencies:false},f.context);assert.equal(result.success,false);assert.equal(result.artifacts.length,0);assert.notEqual(result.buildId,first.buildId);assert.match(result.error,/Missing dynamically/);assert.equal(result.commands.at(-1).exitCode,9);assert.equal((await f.service.status({folder:f.folder})).latestBuild.success,false);
});

test('packaged smoke requires an explicit report contract, executes only the unchanged registered artifact and preserves failures',async t=>{
 const f=await fixture(t),built=await f.service.execute('python_build',{mode:'onefile',installDependencies:false},f.context),before=f.calls.length;const missing=await f.service.execute('python_smoke',{buildId:built.buildId},f.context);assert.equal(missing.status,'needs_setup');assert.equal(f.calls.length,before);await f.writeConfig({...f.cfg,packaging:{...f.cfg.packaging,smoke:{args:['--self-test','--report','{report}'],report:'file'}}});const smoke=await f.service.execute('python_smoke',{buildId:built.buildId},f.context);assert.equal(smoke.success,true);assert.equal(smoke.checks,1);const launched=f.calls.at(-1);assert.equal(launched.command,built.executable);assert.notEqual(launched.options.cwd,f.folder);assert.equal(launched.options.env.PYTHONPATH,'');assert.equal(launched.options.env.PYTHONHOME,'');await fs.appendFile(built.executable,'External modification');await assert.rejects(f.service.execute('python_smoke',{buildId:built.buildId},f.context),/changed after the build/);
});

test('smoke cannot pass from liveness, help or an empty successful report',async t=>{
 const f=await fixture(t,{packaging:{backend:'pyinstaller',name:'Fixture',smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_build',{mode:'onefile',installDependencies:false},f.context);f.setIntercept(async call=>{if(call.args.includes('--report')){await fs.writeFile(call.args.at(-1),JSON.stringify({passed:true}));return {exitCode:0,stdout:'Alive',stderr:''};}return null;});const result=await f.service.execute('python_smoke',{buildId:built.buildId},f.context);assert.equal(result.success,false);assert.equal(result.status,'failed');assert.match(result.error,/at least one/);
});

test('benchmarks compare equivalent source and executable results before returning real measured trial durations',async t=>{
 const f=await fixture(t,{packaging:{backend:'pyinstaller',name:'Fixture',benchmark:{args:['--benchmark','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_build',{mode:'onefile',installDependencies:false},f.context),result=await f.service.execute('python_benchmark',{buildId:built.buildId,iterations:2},f.context);assert.equal(result.success,true);assert.equal(result.resultEquivalent,true);assert.equal(result.iterations,2);assert.equal(result.runs.length,6);assert.equal(result.sourceTimesMs.length,2);assert.ok(result.sourceMedianMs>=0);assert.equal(result.functionalityVerified,false);f.setIntercept(async call=>{if(call.command===built.executable&&call.args.includes('--report')){await fs.writeFile(call.args.at(-1),JSON.stringify({result:{sum:999}}));return {exitCode:0,stdout:'',stderr:''};}return null;});const mismatch=await f.service.execute('python_benchmark',{buildId:built.buildId,iterations:1},f.context);assert.equal(mismatch.success,false);assert.match(mismatch.error,/did not match/);
});

test('entry and asset traversal are rejected without importing or modifying outside source files',async t=>{
 const f=await fixture(t);await assert.rejects(f.service.execute('python_build',{entryPoint:'../outside.py'},f.context),/project-relative/);await f.writeConfig({...f.cfg,packaging:{...f.cfg.packaging,assets:[{source:'assets',target:'../outside'}]}});await assert.rejects(f.service.execute('python_build',{},f.context),/destinations/);assert.equal(f.calls.length,0);
});

test('hashed requirements never trigger an unpinned missing backend installation',async t=>{
 const f=await fixture(t,{packaging:{backend:'pyinstaller',name:'Fixture',requireHashes:true}});f.setIntercept(call=>call.args.some(item=>item.includes('importlib.metadata.version'))?{exitCode:2,stdout:'',stderr:''}:null);const result=await f.service.execute('python_dependencies',{action:'install'},f.context);assert.equal(result.success,false);assert.equal(result.status,'needs_setup');assert.match(result.message,/hashed lockfile/);const installs=f.calls.filter(call=>call.args[1]==='pip'&&call.args[2]==='install');assert.equal(installs.length,1);assert.ok(installs[0].args.includes('--require-hashes'));assert.ok(installs[0].args.includes('-r'));assert.equal(installs[0].args.includes('pyinstaller'),false);
});

test('packaged verification rejects changed runtime libraries even when the EXE hash is unchanged',async t=>{
 const f=await fixture(t,{packaging:{backend:'pyinstaller',name:'Fixture',smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),built=await f.service.execute('python_build',{mode:'directory',installDependencies:false},f.context),library=built.bundleFiles.find(item=>item.file.endsWith('.dll'));await fs.appendFile(library.path,'Changed dependency');const before=f.calls.length;await assert.rejects(f.service.execute('python_smoke',{buildId:built.buildId},f.context),/application bundle changed/);assert.equal(f.calls.length,before);
});

test('requested dependency audit installs its missing checker and preserves vulnerability failures',async t=>{
 const f=await fixture(t);await f.service.execute('python_environment',{action:'prepare'},f.context);f.setIntercept(call=>call.args.at(-1)==='pip_audit'&&call.args[0]==='-c'?{exitCode:2,stdout:'',stderr:''}:call.args[1]==='pip_audit'?{exitCode:1,stdout:'{"dependencies":[{"name":"fixture","vulns":[{"id":"TEST-1"}]}]}',stderr:'Found 1 known vulnerability'}:null);const result=await f.service.execute('python_dependencies',{action:'audit'},f.context);assert.equal(result.success,false);assert.equal(result.exitCode,1);assert.equal(result.report.dependencies[0].vulns[0].id,'TEST-1');assert.ok(f.calls.some(call=>call.args[1]==='pip'&&call.args[2]==='install'&&call.args.includes('pip-audit')));assert.match(await fs.readFile(result.stderrLog,'utf8'),/1 known vulnerability/);
});

test('stopping a real Python build terminates its child process before returning a stopped receipt',async t=>{
 const probe=process.platform==='win32'?['py.exe',['-3.11','--version']]:['python3',['--version']],available=await new Promise(resolve=>execFile(probe[0],probe[1],{windowsHide:true},error=>resolve(!error)));if(!available){t.skip('An installed Python interpreter is required for the real process-tree cancellation check.');return;}
 const f=await fixture(t);await f.writeConfig({...f.cfg,python:process.platform==='win32'?{version:'3.11'}:{}});await fs.writeFile(path.join(f.folder,'PyInstaller.py'),"import subprocess,sys,time,json,pathlib,os\nchild=subprocess.Popen([sys.executable,'-c','import time;time.sleep(300)'])\npathlib.Path('child-process.json').write_text(json.dumps({'parent':os.getpid(),'child':child.pid}))\ntime.sleep(300)\n");const service=createPythonBuilder({home:f.home,buildRoot:f.buildRoot,pythonCommand:()=>process.platform==='win32'?['py.exe',['-3.11']]:['python3',[]]}),controller=new AbortController(),job=service.execute('python_build',{installDependencies:false},{...f.context,signal:controller.signal});job.catch(()=>{});let processInfo;
 try{const deadline=Date.now()+30000;while(Date.now()<deadline){processInfo=await fs.readFile(path.join(f.folder,'child-process.json'),'utf8').then(JSON.parse).catch(()=>null);if(processInfo)break;await new Promise(resolve=>setTimeout(resolve,25));}assert.ok(processInfo,'The real fixture must spawn a child process before Stop is requested.');controller.abort();const result=await job;assert.equal(result.success,false);assert.equal(result.status,'stopped');assert.deepEqual(result.artifacts,[]);for(const pid of [processInfo.parent,processInfo.child]){let alive=true;try{process.kill(pid,0);}catch{alive=false;}assert.equal(alive,false,'No cancelled Python parent or child process may remain running.');}}
 finally{controller.abort();await job.catch(()=>{});}
});

test('automatic inspection selects evidence-based defaults with Run off and installs nothing',async t=>{
 const f=await fixture(t,{packaging:{name:'Automatic App'}}),before=await fs.readFile(path.join(f.folder,'main.py'),'utf8');const result=await f.service.execute('python_project',{action:'inspect'},{...f.context,runEnabled:false});assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.plan.backend,'pyinstaller');assert.equal(result.plan.mode,'directory');assert.equal(result.plan.entryPoint,'main.py');assert.equal(result.plan.pythonVersion,'3.11');assert.equal(result.syntaxCheck.checked,1);assert.equal(result.plan.sourceFingerprint,undefined);assert.equal(f.calls.some(call=>call.args[1]==='venv'||call.args[1]==='pip'),false);assert.equal(await fs.readFile(path.join(f.folder,'main.py'),'utf8'),before);
});

test('automatic planning reports ambiguous original entry points before creating environments',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.folder,'app.py'),'print("second application")\n');const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,false);assert.equal(result.status,'needs_context');assert.deepEqual(result.candidates.map(item=>item.entryPoint).sort(),['app.py','main.py']);assert.equal(f.calls.some(call=>call.args[1]==='venv'||call.args[1]==='pip'),false);
});

test('automatic build prepares dependencies, builds and verifies without routine benchmark work',async t=>{
 const f=await fixture(t,{packaging:{name:'Automatic App',smoke:{args:['--self-test','--report','{report}'],report:'file'},benchmark:{args:['--benchmark','--report','{report}'],report:'file'}}});const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.status,'verified');assert.equal(result.artifactVerified,true);assert.equal(result.functionalityVerified,true);assert.equal(result.build.mode,'directory');assert.ok(result.build.sourceFingerprint.sha256);assert.equal(result.syntaxCheck.success,true);assert.equal(result.dependencies.success,true);assert.equal(result.dependencyCheck.exitCode,0);assert.equal(result.smoke.checks,1);assert.equal(result.benchmark,null);assert.equal(f.calls.some(call=>call.args.includes('--benchmark')),false);assert.ok(f.calls.findIndex(call=>call.args[1]==='pip')<f.calls.findIndex(call=>call.args[1]==='PyInstaller'));
});

test('automatic build keeps fresh artifacts while missing behavior contracts remain setup requirements',async t=>{
 const f=await fixture(t);const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,false);assert.equal(result.status,'needs_setup');assert.equal(result.recoverable,true);assert.equal(result.artifactVerified,true);assert.equal(result.build.success,true);assert.ok(result.artifacts[0].sha256);assert.equal(result.functionalityVerified,false);assert.equal(result.smoke.status,'needs_setup');assert.equal(f.calls.some(call=>call.command===result.build.executable),false);
});

test('automatic dependency failures retain diagnostics and prevent packaging and smoke',async t=>{
 const f=await fixture(t);f.setIntercept(call=>call.args[1]==='pip'&&call.args[2]==='check'?{exitCode:1,stdout:'',stderr:'Fixture dependency conflict'}:null);const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,false);assert.equal(result.exitCode,1);assert.match(result.stderr,/dependency conflict/);assert.equal(result.dependencies.success,false);assert.equal(f.calls.some(call=>call.args[1]==='PyInstaller'),false);
});

test('automatic source syntax errors stop before dependency installation or compiler launch',async t=>{
 const f=await fixture(t);f.setIntercept(call=>call.args.some(arg=>arg.includes('VANTA_STATIC_PROJECT_INSPECTION'))?{exitCode:1,stdout:JSON.stringify({metadata:{},guarded:[],checked:1,failures:[{file:'main.py',line:1,error:'invalid syntax'}]}),stderr:'main.py:1 invalid syntax'}:null);const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,false);assert.equal(result.status,'needs_correction');assert.match(result.error,/invalid syntax/);assert.equal(f.calls.some(call=>call.args[1]==='venv'||call.args[1]==='pip'),false);
});

test('automatic pyproject console entries get a cache-only launcher and declared dependency installation',async t=>{
 const f=await fixture(t,{packaging:{name:'Console App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});await fs.unlink(path.join(f.folder,'main.py'));await fs.unlink(path.join(f.folder,'requirements.txt'));await fs.mkdir(path.join(f.folder,'src/pkg'),{recursive:true});await fs.writeFile(path.join(f.folder,'src/pkg/cli.py'),'def main():\n return 0\n');await fs.writeFile(path.join(f.folder,'pyproject.toml'),'[project]\nname="console-app"\n');f.setMetadata({name:'console-app',scripts:{'console-app':'pkg.cli:main'},dependencies:['fixture-lib>=1']});const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.plan.entryPoint,'src/pkg/cli.py');assert.equal(result.plan.entryModule,'pkg.cli');assert.equal(result.plan.entryFunction,'main');const packageCall=f.calls.find(call=>call.args[1]==='PyInstaller'),launcher=packageCall.args.at(-1);assert.ok(launcher.startsWith(f.buildRoot));assert.match(await fs.readFile(launcher,'utf8'),/_vanta_entry\.main\(\)/);assert.equal((await fs.readdir(f.folder)).some(name=>name.includes('vanta_console')),false);assert.ok(f.calls.some(call=>call.args[1]==='pip'&&call.args.includes('fixture-lib>=1')));assert.match(result.build.sourceLaunchArgs.at(-1),/pkg\.cli/);
});

test('reuse requires complete unchanged original files and unchanged bundle then reruns real verification',async t=>{
 const f=await fixture(t,{packaging:{name:'Reuse App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}});const first=await f.service.execute('python_project',{action:'build'},f.context),buildCalls=()=>f.calls.filter(call=>call.args[1]==='PyInstaller').length;assert.equal(first.success,true);const reuse=await f.service.execute('python_project',{action:'build',reuseUnchanged:true},f.context);assert.equal(reuse.success,true);assert.equal(reuse.reused,true);assert.equal(reuse.buildId,first.buildId);assert.equal(buildCalls(),1);assert.equal(f.calls.filter(call=>call.command===first.build.executable).length,2);await fs.appendFile(path.join(f.folder,'assets/message.txt'),' updated');const stale=await f.service.execute('python_project',{action:'verify',buildId:first.buildId},f.context);assert.equal(stale.status,'needs_build');const rebuilt=await f.service.execute('python_project',{action:'build',reuseUnchanged:true},f.context);assert.equal(rebuilt.success,true);assert.equal(rebuilt.reused,false);assert.notEqual(rebuilt.buildId,first.buildId);assert.equal(buildCalls(),2);
});

test('fresh automatic builds remain fresh and cannot reuse modified dependent libraries',async t=>{
 const f=await fixture(t,{packaging:{name:'Integrity App',smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),first=await f.service.execute('python_project',{action:'build'},f.context);const library=first.build.bundleFiles.find(item=>item.file.endsWith('.dll'));await fs.appendFile(library.path,' changed');const corrected=await f.service.execute('python_project',{action:'build',reuseUnchanged:true},f.context);assert.equal(corrected.success,true);assert.equal(corrected.reused,false);assert.notEqual(corrected.buildId,first.buildId);assert.match(corrected.steps.find(step=>step.stage==='reuse-check').message,/bundle changed/);const fresh=await f.service.execute('python_project',{action:'build'},f.context);assert.notEqual(fresh.buildId,corrected.buildId);assert.equal(fresh.reused,false);
});

test('requires-python selects an installed compatible interpreter before treating newer syntax as a source error',async t=>{
 const f=await fixture(t);await f.writeConfig({...f.cfg,python:{}});await fs.writeFile(path.join(f.folder,'pyproject.toml'),'[project]\nrequires-python=">=3.12"\n');let scans=0;f.setIntercept(call=>{
  if(call.args.some(arg=>arg.includes('platform.python_version'))&&call.args.includes('-3.15'))return {exitCode:0,stdout:JSON.stringify({executable:path.join(f.base,'host-python315.exe'),version:'3.15.0',architecture:'AMD64'}),stderr:''};
  if(call.args.some(arg=>arg.includes('VANTA_STATIC_PROJECT_INSPECTION'))){scans++;const compatible=call.command.endsWith('host-python315.exe');return {exitCode:compatible?0:1,stdout:JSON.stringify({metadata:{requiresPython:'>=3.12'},guarded:[],checked:1,failures:compatible?[]:[{file:'main.py',error:'syntax requires newer Python'}]}),stderr:compatible?'':'syntax requires newer Python'};}return null;
 });const result=await f.service.execute('python_project',{action:'inspect'},{...f.context,runEnabled:false});assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.plan.pythonVersion,'3.15');assert.equal(result.syntaxCheck.success,true);assert.equal(scans,2);assert.equal(f.calls.some(call=>call.args[1]==='venv'||call.args[1]==='pip'),false);
});

test('real pyproject inspection parses console metadata without importing original application modules',async t=>{
 const probe=process.platform==='win32'?['py.exe',['-3.11','--version']]:['python3',['--version']],available=await new Promise(resolve=>execFile(probe[0],probe[1],{windowsHide:true},error=>resolve(!error)));if(!available){t.skip('An installed Python interpreter is required for static metadata inspection.');return;}
 const f=await fixture(t,{packaging:{name:'Real Console'}});await fs.unlink(path.join(f.folder,'main.py'));await fs.mkdir(path.join(f.folder,'src/example'),{recursive:true});await fs.writeFile(path.join(f.folder,'src/example/cli.py'),'from pathlib import Path\nPath(__file__).with_name("must-not-import.txt").write_text("imported")\ndef main():\n return 0\n');await fs.writeFile(path.join(f.folder,'pyproject.toml'),'[project]\nname="real-console"\nrequires-python=">=3.11"\n[project.scripts]\nreal-console="example.cli:main"\n');const service=createPythonBuilder({home:f.home,buildRoot:f.buildRoot,pythonCommand:()=>probe[0]==='py.exe'?['py.exe',['-3.11']]:['python3',[]]}),result=await service.execute('python_project',{action:'inspect'},{...f.context,runEnabled:false});assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.plan.entryPoint,'src/example/cli.py');assert.equal(result.plan.entryModule,'example.cli');assert.equal(result.plan.entryFunction,'main');assert.equal(await fs.stat(path.join(f.folder,'src/example/must-not-import.txt')).catch(()=>null),null);assert.deepEqual((await service.status({folder:f.folder})).environments,[]);
});

test('explicit generated frontend assets remain in source fingerprints and invalidate artifact reuse',async t=>{
 const f=await fixture(t,{packaging:{name:'Frontend Assets',assets:['dist'],smoke:{args:['--self-test','--report','{report}'],report:'file'}}});await fs.mkdir(path.join(f.folder,'dist'));await fs.writeFile(path.join(f.folder,'dist/index.html'),'Original frontend');const first=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(first.success,true);assert.ok(first.build.sourceFingerprint.files.some(item=>item.file==='dist/index.html'));await fs.writeFile(path.join(f.folder,'dist/index.html'),'Updated frontend');const result=await f.service.execute('python_project',{action:'build',reuseUnchanged:true},f.context);assert.equal(result.success,true);assert.equal(result.reused,false);assert.notEqual(result.buildId,first.buildId);
});

test('package __main__ entries do not get incorrectly treated as standalone files',async t=>{
 const f=await fixture(t);await fs.unlink(path.join(f.folder,'main.py'));await fs.mkdir(path.join(f.folder,'src/package'),{recursive:true});await fs.writeFile(path.join(f.folder,'src/package/__main__.py'),'from .service import run\nrun()\n');await fs.writeFile(path.join(f.folder,'src/package/service.py'),'def run():\n return 0\n');const result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,false);assert.equal(result.status,'needs_context');assert.match(result.message,/module-aware launcher/);assert.equal(result.candidates[0].entryPoint,'src/package/__main__.py');assert.equal(f.calls.some(call=>call.args[1]==='venv'||call.args[1]==='pip'),false);
});

test('automatic results retain complete unique evidence once instead of embedding full receipts into every stage',async t=>{
 const f=await fixture(t,{packaging:{name:'Compact Receipts',smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),result=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(result.success,true);assert.equal(result.commands,undefined);assert.equal(result.bundleFiles,undefined);assert.ok(result.build.commands.length>0);assert.ok(result.build.bundleFiles.length>0);assert.ok(result.dependencies.commands.length>0);assert.equal(result.build.dependencies,undefined);assert.equal(result.plan.sourceFingerprint.files,undefined);assert.equal(result.plan.sourceFingerprint.sha256,result.build.sourceFingerprint.sha256);assert.ok(result.steps.every(step=>!step.result&&!step.commandResult));assert.ok(result.steps.some(step=>step.resultRef==='build'));assert.ok(result.steps.some(step=>step.resultRef==='smoke'));
});

test('raw packaged smoke cannot verify a stale automatic build and labels only matching source provenance',async t=>{
 const f=await fixture(t,{packaging:{name:'Source Provenance',smoke:{args:['--self-test','--report','{report}'],report:'file'}}}),automatic=await f.service.execute('python_project',{action:'build'},f.context);assert.equal(automatic.success,true);assert.equal(automatic.smoke.sourceVerified,true);const verified=await f.service.execute('python_smoke',{buildId:automatic.buildId},f.context);assert.equal(verified.success,true);assert.equal(verified.sourceVerified,true);const before=f.calls.filter(call=>call.command===automatic.build.executable).length;await fs.appendFile(path.join(f.folder,'assets/message.txt'),' changed original resource');const stale=await f.service.execute('python_smoke',{buildId:automatic.buildId},f.context);assert.equal(stale.success,false);assert.equal(stale.status,'needs_build');assert.equal(stale.sourceVerified,false);assert.equal(stale.functionalityVerified,false);assert.equal(f.calls.filter(call=>call.command===automatic.build.executable).length,before);assert.equal((await f.service.status({folder:f.folder})).latestBuild.smoke.success,false);const legacy=await f.service.execute('python_build',{mode:'directory',installDependencies:false},f.context),legacySmoke=await f.service.execute('python_smoke',{buildId:legacy.buildId},f.context);assert.equal(legacySmoke.success,true);assert.equal(legacySmoke.sourceVerified,false);
});
