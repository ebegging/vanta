import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm,symlink,lstat,utimes} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {ANDROID_PROJECT_TOOL,createAndroidProjectTool,runAndroidProcess} from '../tools/local-android-project.mjs';

async function fixture(t,{source=true,setup=true,subfolder=false,runImpl}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-android-')),original=path.join(root,'original'),project=subfolder?path.join(original,'mobile'):original;await mkdir(project,{recursive:true});
 const put=async(file,text='fixture')=>{const full=path.join(project,file);await mkdir(path.dirname(full),{recursive:true});await writeFile(full,text);return full;};
 if(source)for(const [file,content] of [['settings.gradle.kts','include(":app")'],['build.gradle.kts','plugins {}'],['app/build.gradle.kts','plugins { id("com.android.application") }'],['app/src/main/AndroidManifest.xml','<manifest/>'],['gradle/wrapper/gradle-wrapper.jar','fixture jar, never executed'],['gradle/wrapper/gradle-wrapper.properties','distributionUrl=https\\://services.gradle.org/distributions/gradle-fixture-bin.zip']])await put(file,content);
 const env={PATH:'',LOCALAPPDATA:path.join(root,'not-installed')};
 if(setup){env.JAVA_HOME=path.join(root,'jdk');env.ANDROID_HOME=path.join(root,'sdk');await mkdir(path.join(env.JAVA_HOME,'bin'),{recursive:true});await writeFile(path.join(env.JAVA_HOME,'bin',process.platform==='win32'?'java.exe':'java'),'fixture executable, stubbed');await mkdir(path.join(env.ANDROID_HOME,'build-tools','35.0.0','lib'),{recursive:true});await writeFile(path.join(env.ANDROID_HOME,'build-tools','35.0.0','lib','apksigner.jar'),'stubbed verifier');}
 const registry=createLocalFiles({home:path.join(root,'vanta')}),item=(await registry.select([original])).items[0],calls=[];
 let runner=runImpl||(async()=>({exitCode:0,output:'BUILD SUCCESSFUL'}));
 const tool=createAndroidProjectTool({localFiles:async()=>registry,environment:env,runImpl:async(command,args,options)=>{calls.push({command,args,options});return runner(command,args,options);}});
 const execute=(action,options={},extra={})=>tool.execute({id:item.id,file:subfolder?'mobile':'',action,...extra},{ids:[item.id],...options});
 t.after(async()=>{assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(root),/^vanta-android-/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 return {root,original,project,put,registry,item,tool,execute,calls,env,setRunner:value=>runner=value};
}

test('tool schema offers only source workflow actions and no keys or arbitrary commands',()=>{
 assert.equal(ANDROID_PROJECT_TOOL.function.name,'local_file_android');assert.deepEqual(ANDROID_PROJECT_TOOL.function.parameters.properties.action.enum,['inspect','build','test','release']);assert.deepEqual(Object.keys(ANDROID_PROJECT_TOOL.function.parameters.properties),['id','file','action']);
});

test('compiled APK folder gives source requirement without binary read or execution',async t=>{
 const f=await fixture(t,{source:false});const bytes=Buffer.from([0x50,0x4b,3,4,0,0]);await f.put('base.apk',bytes);
 const result=await f.execute('inspect');assert.equal(result.success,false);assert.equal(result.code,'ANDROID_SOURCE_REQUIRED');assert.equal(result.executed,false);assert.equal(result.sourceReady,false);assert.equal(f.calls.length,0);assert.deepEqual(await readFile(path.join(f.project,'base.apk')),bytes);assert.deepEqual(await readdir(f.project),['base.apk']);
});

test('source inspect reports missing prerequisites without spawning or changing source',async t=>{
 const f=await fixture(t,{setup:false}),result=await f.execute('inspect');assert.equal(result.success,true);assert.equal(result.sourceReady,true);assert.equal(result.ready,false);assert.equal(result.missingPrerequisites.length,2);assert.equal(result.executed,false);assert.equal(f.calls.length,0);assert.ok(!(await readdir(f.project)).includes('.vanta'));
});

test('selected-file APK is not accepted as Android project',async t=>{
 const f=await fixture(t,{source:false}),file=await f.put('base.apk','fixture');const item=(await f.registry.select([file])).items[0];const result=await f.tool.execute({id:item.id,action:'build'},{ids:[item.id],run:true});assert.equal(result.code,'ANDROID_SOURCE_REQUIRED');assert.equal(f.calls.length,0);
});

test('selection authorization, argument validation and missing Run are enforced',async t=>{
 const f=await fixture(t);await assert.rejects(f.tool.execute({id:f.item.id,action:'inspect'},{ids:[]}),error=>error.status===403);await assert.rejects(f.execute('build',{}, {command:'anything'}),error=>error.code==='ANDROID_INPUT');await assert.rejects(f.execute('install'),error=>error.code==='ANDROID_INPUT');const result=await f.execute('build');assert.equal(result.code,'ANDROID_RUN_DISABLED');assert.equal(f.calls.length,0);
});

test('read-only source scope blocks build and release but permits explicitly enabled unit tests',async t=>{
 const f=await fixture(t);for(const action of ['build','release'])assert.equal((await f.execute(action,{run:true,readOnly:true})).code,'ANDROID_EDIT_SCOPE_REQUIRED');assert.equal(f.calls.length,0);f.setRunner(async()=>{await f.put('app/build/test-results/testDebugUnitTest/TEST-example.xml','<testsuite tests="2" failures="0" errors="0" skipped="0"></testsuite>');return {exitCode:0};});const result=await f.execute('test',{run:true,readOnly:true});assert.equal(result.success,true);assert.equal(result.tests.passed,2);assert.equal(result.functionalityVerified,false);
});

test('build missing JDK/SDK reports setup without attempting execution',async t=>{
 const f=await fixture(t,{setup:false}),result=await f.execute('build',{run:true});assert.equal(result.code,'ANDROID_SETUP_REQUIRED');assert.equal(result.executed,false);assert.equal(f.calls.length,0);
});

test('debug build uses fixed Java wrapper arguments and returns fresh selected-relative artifacts',async t=>{
 const f=await fixture(t,{subfolder:true});f.setRunner(async()=>{await f.put('app/build/outputs/apk/debug/app-debug.apk','compiled fixture');return {exitCode:0,output:'BUILD SUCCESSFUL'};});const result=await f.execute('build',{run:true});assert.equal(result.success,true);assert.equal(result.buildSucceeded,true);assert.equal(result.artifactVerified,true);assert.equal(result.functionalityVerified,false);assert.equal(result.artifacts[0].file,'mobile/app/build/outputs/apk/debug/app-debug.apk');assert.match(result.artifacts[0].sha256,/^[a-f0-9]{64}$/);assert.equal(result.artifacts[0].path,path.join(f.project,'app/build/outputs/apk/debug/app-debug.apk'));assert.deepEqual(f.calls[0].args.slice(2),['org.gradle.wrapper.GradleWrapperMain','--no-daemon','--console=plain','--rerun-tasks','--no-build-cache','assembleDebug']);assert.equal(f.calls[0].options.cwd,f.project);assert.equal(f.calls[0].options.timeout,600000);assert.ok(await readFile(result.logPath,'utf8'));
});

test('successful command cannot pass off unchanged stale APK as new build',async t=>{
 const f=await fixture(t);const artifact=await f.put('app/build/outputs/apk/debug/app-debug.apk','old');await utimes(artifact,new Date(0),new Date(0));const result=await f.execute('build',{run:true});assert.equal(result.code,'ANDROID_NO_FRESH_APK');assert.equal(result.success,false);assert.equal(result.buildSucceeded,true);assert.equal(result.artifactVerified,false);assert.equal(result.artifacts,undefined);
});

test('nonzero exit, timeout and startup errors retain failures and logs',async t=>{
 const f=await fixture(t);f.setRunner(async()=>({exitCode:7,output:'actual compile failure'}));let result=await f.execute('build',{run:true});assert.equal(result.code,'ANDROID_COMMAND_FAILED');assert.equal(result.exitCode,7);assert.match(result.diagnostics,/actual compile failure/);assert.equal(result.buildSucceeded,false);
 f.setRunner(async()=>({exitCode:null,timedOut:true}));result=await f.execute('build',{run:true});assert.equal(result.code,'ANDROID_TIMEOUT');assert.equal(result.success,false);
 f.setRunner(async()=>{throw Error('java failed to start');});result=await f.execute('build',{run:true});assert.equal(result.code,'ANDROID_PROCESS_FAILED');assert.match(await readFile(result.logPath,'utf8'),/java failed to start/);
});

test('cancellation is propagated and a later execution is not locked',async t=>{
 const f=await fixture(t),controller=new AbortController();f.setRunner(async()=>{controller.abort(Error('requested stop'));throw controller.signal.reason;});await assert.rejects(f.execute('build',{run:true,signal:controller.signal}),/requested stop/);f.setRunner(async()=>({exitCode:1}));assert.equal((await f.execute('build',{run:true})).code,'ANDROID_COMMAND_FAILED');
});

test('release verifies fresh signatures and never accepts signing secrets as arguments',async t=>{
 const f=await fixture(t);f.setRunner(async(_command,args)=>{if(args.includes('assembleRelease'))await f.put('app/build/outputs/apk/release/app-release.apk','fresh signed fixture');return {exitCode:0,output:'verified'};});const result=await f.execute('release',{run:true});assert.equal(result.success,true);assert.equal(result.signingVerified,true);assert.equal(f.calls.length,2);assert.deepEqual(f.calls[1].args.slice(0,1),['-jar']);assert.deepEqual(f.calls[1].args.slice(2,4),['verify','--verbose']);assert.ok(f.calls[1].args[1].endsWith('apksigner.jar'));await assert.rejects(f.execute('release',{run:true},{password:'fixture-not-accepted'}),error=>error.code==='ANDROID_INPUT');
});

test('release failure to verify signing is incomplete and cannot claim signed artifact',async t=>{
 const f=await fixture(t);f.setRunner(async(_command,args)=>{if(args.includes('assembleRelease')){await f.put('app/build/outputs/apk/release/app-release-unsigned.apk','unsigned fixture');return {exitCode:0};}return {exitCode:1,output:'DOES NOT VERIFY'};});const result=await f.execute('release',{run:true});assert.equal(result.success,false);assert.equal(result.code,'ANDROID_SIGNATURE_NOT_VERIFIED');assert.equal(result.signingVerified,false);assert.equal(result.buildSucceeded,true);assert.equal(result.artifactVerified,false);assert.equal(result.signatureExitCode,1);
});

test('release requires signature verifier before starting Gradle',async t=>{
 const f=await fixture(t);await rm(path.join(f.env.ANDROID_HOME,'build-tools','35.0.0','lib','apksigner.jar'));const result=await f.execute('release',{run:true});assert.equal(result.code,'ANDROID_SIGNING_VERIFIER_REQUIRED');assert.equal(f.calls.length,0);
});

test('zero, missing, malformed and failing unit reports do not count as passing tests',async t=>{
 for(const [xml,expected] of [[null,'ANDROID_NO_TEST_REPORTS'],['<testsuite tests="0" failures="0" errors="0"/>','ANDROID_TESTS_NOT_PASSED'],['<testsuite tests="1" failures="1" errors="0"/>','ANDROID_TESTS_NOT_PASSED'],['<testsuite tests="2" failures="0" errors="0" skipped="2"/>','ANDROID_TESTS_NOT_PASSED'],['<testsuite tests="nan"/>','ANDROID_TEST_REPORT_INVALID']]){
  const f=await fixture(t);f.setRunner(async()=>{if(xml)await f.put('app/build/test-results/testDebugUnitTest/TEST-example.xml',xml);return {exitCode:0};});const result=await f.execute('test',{run:true});assert.equal(result.success,false);assert.equal(result.code,expected);assert.equal(result.testsVerified,undefined);
 }
});

test('project traversal and symlinked source escape cannot execute',async t=>{
 const f=await fixture(t);const traversal=await f.execute('inspect',{}, {file:'../'});assert.equal(traversal.success,false);assert.equal(f.calls.length,0);
 const outside=path.join(f.root,'outside');await mkdir(outside);const link=path.join(f.original,'outside-link');await symlink(outside,link,process.platform==='win32'?'junction':'dir');const result=await f.execute('build',{run:true},{file:'outside-link'});assert.equal(result.success,false);assert.match(result.message,/leaves/);assert.equal(f.calls.length,0);
});

test('source wrapper symlink cannot substitute outside execution input',async t=>{
 const f=await fixture(t),wrapper=path.join(f.project,'gradle/wrapper/gradle-wrapper.jar'),outside=path.join(f.root,'external.jar');await writeFile(outside,'external');await rm(wrapper);try{await symlink(outside,wrapper,'file');}catch(error){if(process.platform==='win32'&&error.code==='EPERM'){await f.put('gradle/wrapper/gradle-wrapper.jar','restored');return;}throw error;}const result=await f.execute('build',{run:true});assert.equal(result.code,'ANDROID_SOURCE_REQUIRED');assert.equal(f.calls.length,0);
});

test('real runner saves stdout and stderr and reports actual nonzero exit',async t=>{
 const f=await fixture(t,{source:false,setup:false}),logPath=await f.put('process.log','');const result=await runAndroidProcess(process.execPath,['-e','process.stdout.write("stdout-evidence"); process.stderr.write("stderr-evidence"); process.exitCode=7;'],{cwd:f.project,env:process.env,logPath,timeout:5000});assert.equal(result.exitCode,7);assert.equal(result.terminationConfirmed,true);const log=await readFile(logPath,'utf8');assert.match(log,/stdout-evidence/);assert.match(log,/stderr-evidence/);assert.match(result.output,/stderr-evidence/);
});

test('real runner times out and aborts without leaving execution pending',async t=>{
 const f=await fixture(t,{source:false,setup:false}),logPath=await f.put('timeout.log','');const result=await runAndroidProcess(process.execPath,['-e','setInterval(()=>{},1000);'],{cwd:f.project,env:process.env,logPath,timeout:150});assert.equal(result.timedOut,true);assert.equal(result.terminationConfirmed,true);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(Error('abort fixture')),150);try{await assert.rejects(runAndroidProcess(process.execPath,['-e','setInterval(()=>{},1000);'],{cwd:f.project,env:process.env,logPath,timeout:5000,signal:controller.signal}),/abort fixture/);}finally{clearTimeout(timer);}
});
