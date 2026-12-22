import path from 'node:path';
import {readFile,stat,lstat,readdir,realpath,mkdir,writeFile,appendFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';

export const ANDROID_PROJECT_TOOL={type:'function',function:{name:'local_file_android',description:'Inspect or build an existing selected Android SOURCE project in place. Does not decode or rebuild supplied APKs. Inspect reports source and JDK/SDK prerequisites without execution. Build assembles debug APKs; test runs debug unit tests; release uses the project’s existing signing configuration and verifies resulting APK signatures. Run must be enabled for execution. Source editing uses local_file_read/write/patch. No installation on devices or publishing occurs.',parameters:{type:'object',required:['id','action'],additionalProperties:false,properties:{id:{type:'string',description:'Selected original folder ID.'},file:{type:'string',description:'Optional relative source-project folder. Omit for the selected root.'},action:{type:'string',enum:['inspect','build','test','release']}}}}};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=(message,code='ANDROID_INPUT')=>Object.assign(Error(message),{status:400,code});
const key=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const inside=(root,value)=>key(root)===key(value)||key(value).startsWith(key(root)+path.sep);
const exists=async file=>{try{return await stat(file);}catch(error){if(['ENOENT','ENOTDIR'].includes(error.code))return null;throw error;}};
const check=signal=>signal?.throwIfAborted();
const rel=(root,file)=>path.relative(root,file).replaceAll(path.sep,'/');
const version=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
const outcome=(base,code,status,message,extra={})=>({...base,success:false,recoverable:true,code,status,message,executed:false,written:false,artifactVerified:false,functionalityVerified:false,...extra});

async function findJava(env){
 const name=process.platform==='win32'?'java.exe':'java',candidates=[];
 if(env.JAVA_HOME)candidates.push(path.join(env.JAVA_HOME,'bin',name));
 for(const directory of String(env.PATH||env.Path||'').split(path.delimiter))if(directory)candidates.push(path.join(directory.replace(/^"|"$/g,''),name));
 for(const candidate of candidates)if((await exists(candidate))?.isFile())return await realpath(candidate);
 return null;
}
function propertyValue(value){return value.replace(/\\([\\:= ])/g,'$1');}
async function findSdk(root,env){
 const candidates=[env.ANDROID_HOME,env.ANDROID_SDK_ROOT];
 const config=path.join(root,'local.properties');
 if((await exists(config))?.isFile()&&inside(root,await realpath(config))){const text=await readFile(config,'utf8'),sdk=text.match(/^\s*sdk\.dir\s*[:=]\s*(.+)\s*$/m)?.[1];if(sdk)candidates.unshift(propertyValue(sdk.trim()));}
 if(env.LOCALAPPDATA)candidates.push(path.join(env.LOCALAPPDATA,'Android','Sdk'));
 for(const candidate of candidates.filter(value=>typeof value==='string'&&path.isAbsolute(value)))if((await exists(candidate))?.isDirectory())return await realpath(candidate);
 return null;
}
async function signingVerifier(sdk){
 if(!sdk)return null;const folder=path.join(sdk,'build-tools');
 if(!(await exists(folder))?.isDirectory())return null;
 for(const entry of (await readdir(folder,{withFileTypes:true})).filter(item=>item.isDirectory()).sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true}))){
  const jar=path.join(folder,entry.name,'lib','apksigner.jar');if((await exists(jar))?.isFile()&&inside(sdk,await realpath(jar)))return jar;
 }
 return null;
}
async function scanSource(root,signal){
 const files=[];let visits=0;
 async function walk(folder,depth){
  check(signal);if(depth>10)return;
  for(const entry of await readdir(folder,{withFileTypes:true})){
   check(signal);if(++visits>30000)throw fail('Source inventory exceeds 30,000 entries. Select the Android project root rather than a larger workspace.','ANDROID_INVENTORY_SCOPE');
   if(entry.isSymbolicLink())continue;
   const full=path.join(folder,entry.name);
   if(entry.isDirectory()){if(!['build','.gradle','.git','.vanta','node_modules','.idea'].includes(entry.name))await walk(full,depth+1);}
   else if(entry.isFile()&&(/^(?:settings|build)\.gradle(?:\.kts)?$/.test(entry.name)||entry.name==='AndroidManifest.xml'||['gradle-wrapper.jar','gradle-wrapper.properties'].includes(entry.name)))files.push(rel(root,full));
  }
 }
 await walk(root,0);return files.sort();
}
async function collect(root,kind,signal){
 const result=[];
 async function walk(folder,depth){
  check(signal);if(depth>16)return;
  for(const entry of await readdir(folder,{withFileTypes:true})){
   if(entry.isSymbolicLink())continue;const full=path.join(folder,entry.name),file=rel(root,full);
   if(entry.isDirectory()){if(!['.git','.gradle','.vanta','node_modules','.idea'].includes(entry.name))await walk(full,depth+1);}
   else if(entry.isFile()&&(kind==='apk'?/(?:^|\/)build\/outputs\/apk\/.+\.apk$/i.test(file):/(?:^|\/)build\/test-results\/testDebugUnitTest\/TEST-[^/]+\.xml$/i.test(file))){
    if(!inside(root,await realpath(full)))throw fail('A build artifact path leaves the source project.','ANDROID_ARTIFACT_PATH');
    const info=await stat(full,{bigint:true}),bytes=await readFile(full),after=await stat(full,{bigint:true});if(version(info)!==version(after))throw fail('A build artifact changed while being read.','ANDROID_ARTIFACT_CHANGED');result.push({file,path:full,savedTo:full,bytes:Number(info.size),version:version(info),mtimeMs:Number(info.mtimeNs/1000000n),sha256:hash(bytes)});
   }
  }
 }
 await walk(root,0);return result;
}
export async function runAndroidProcess(command,args,{cwd,env,signal,timeout=600000,logPath}){
 check(signal);await appendFile(logPath,'\nCommand: '+path.basename(command)+' '+args.map(value=>JSON.stringify(value)).join(' ')+'\n');
 return await new Promise((resolve,reject)=>{
  let child,tail='',timedOut=false,stopped=false,settled=false,writeError=null,pending=Promise.resolve(),forceTimer;
  const record=chunk=>{const text=String(chunk);tail=(tail+text).slice(-12000);pending=pending.then(()=>appendFile(logPath,text)).catch(error=>{writeError=error;kill();});};
  const finish=async(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(forceTimer);signal?.removeEventListener('abort',abort);await pending;if(signal?.aborted)reject(signal.reason);else if(writeError)reject(writeError);else if(error)reject(error);else resolve(result);};
  const kill=()=>{if(stopped)return;stopped=true;if(child?.pid){if(process.platform==='win32'){const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});killer.once('error',()=>child.kill());killer.once('exit',code=>{if(code!==0)child.kill();});}else child.kill('SIGKILL');}
   forceTimer=setTimeout(()=>{child?.kill('SIGKILL');void finish(null,{exitCode:null,timedOut,terminationConfirmed:false,output:tail+'\nProcess termination could not be confirmed.'});},5000);forceTimer.unref();
  };
  const abort=()=>kill();let timer;
  try{child=spawn(command,args,{cwd,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});}catch(error){reject(error);return;}
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)kill();
  timer=setTimeout(()=>{timedOut=true;kill();},timeout);timer.unref();
  child.stdout.on('data',record);child.stderr.on('data',record);
  child.once('error',error=>void finish(error));
  child.once('close',(exitCode,exitSignal)=>void finish(null,{exitCode,signal:exitSignal,timedOut,terminationConfirmed:true,output:tail}));
 });
}
function unitResults(reports){
 const total={tests:0,failures:0,errors:0,skipped:0};
 for(const {text:original} of reports){
  const text=original.replace(/<!--[\s\S]*?-->/g,'').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g,'');
  if(/<!DOCTYPE|<!ENTITY/i.test(text))throw fail('A unit-test report contains unsupported XML declarations.','ANDROID_TEST_REPORT_INVALID');
  const tags=[...text.matchAll(/<testsuite\b([^>]*)>/g)];if(tags.length!==1||!/^\s*(?:<\?xml[^?]*\?>\s*)?<testsuite\b[^>]*(?:\/>\s*$|>[\s\S]*<\/testsuite>\s*$)/.test(text))throw fail('Expected one testsuite per Gradle unit-test report.','ANDROID_TEST_REPORT_INVALID');
  for(const field of Object.keys(total)){
   const found=tags[0][1].match(new RegExp('(?:^|\\s)'+field+'\\s*=\\s*["\']([0-9]+)["\']'));
   if(!found&&field!=='skipped')throw fail('A unit-test report is missing a numeric '+field+' count.','ANDROID_TEST_REPORT_INVALID');
   const number=Number(found?.[1]||0);if(!Number.isSafeInteger(number))throw fail('A unit-test report count is invalid.','ANDROID_TEST_REPORT_INVALID');total[field]+=number;
  }
 }
 if(total.failures+total.errors+total.skipped>total.tests)throw fail('A unit-test report has inconsistent counts.','ANDROID_TEST_REPORT_INVALID');
 return {...total,passed:total.tests-total.failures-total.errors-total.skipped};
}

export function createAndroidProjectTool({localFiles,runImpl=runAndroidProcess,environment=process.env}={}){
 if(typeof localFiles!=='function')throw new TypeError('A selected-original registry provider is required.');
 const busy=new Set();
 async function execute(args,{ids=[],readOnly=false,run=false,signal}={}){
  check(signal);if(!args||Object.keys(args).some(name=>!['id','file','action'].includes(name))||typeof args.id!=='string'||!['inspect','build','test','release'].includes(args.action)||args.file!==undefined&&typeof args.file!=='string')throw fail('Choose inspect, build, test or release for a selected Android source folder.');
  if(!ids.includes(args.id))throw Object.assign(fail('This original is not selected in the current chat.','ANDROID_SELECTION'),{status:403});
  const registry=await localFiles(),item=(await registry.get([args.id]))[0],base={selectionId:args.id,file:args.file||'',original:true,action:args.action};
  if(item.kind!=='folder')return outcome(base,'ANDROID_SOURCE_REQUIRED','needs_source','Select an Android source project folder. An APK is a compiled package, not Gradle source.');
  let target;try{target=await registry.resolve(args.id,args.file||'',{directory:true});}catch(error){return outcome(base,error.code||'ANDROID_SOURCE_REQUIRED','needs_source',error.message);}
  const root=target.full;Object.assign(base,{file:target.relative,path:root,sourcePath:root});
  const files=await scanSource(root,signal),settings=files.find(file=>/^settings\.gradle(?:\.kts)?$/.test(file)),buildFiles=files.filter(file=>/(?:^|\/)build\.gradle(?:\.kts)?$/.test(file)),manifests=files.filter(file=>/(?:^|\/)src\/[^/]+\/AndroidManifest\.xml$/.test(file));
  const required=['gradle/wrapper/gradle-wrapper.jar','gradle/wrapper/gradle-wrapper.properties'],missingSource=[...(!settings?['settings.gradle or settings.gradle.kts']:[]),...required.filter(file=>!files.includes(file)),...(!buildFiles.length?['build.gradle or build.gradle.kts']:[]),...(!manifests.length?['src/<source-set>/AndroidManifest.xml']:[])];
  if(missingSource.length)return outcome(base,'ANDROID_SOURCE_REQUIRED','needs_source','This folder does not contain a complete Android Gradle source project. No APK was opened or changed.',{missingSource,sourceReady:false,nextStep:'Select the original Android source project with its Gradle wrapper and source manifest. Compiled APKs cannot substitute for source.'});
  const java=await findJava(environment),sdk=await findSdk(root,environment),verifier=await signingVerifier(sdk),missingPrerequisites=[...(!java?['JDK: set JAVA_HOME or install Java on PATH']:[]),...(!sdk?['Android SDK: set ANDROID_HOME/ANDROID_SDK_ROOT or sdk.dir in local.properties']:[])];
  const inspected={...base,success:true,status:'inspected',sourceReady:true,ready:missingPrerequisites.length===0,settings,buildFiles,manifests,prerequisites:{java,sdk,signingVerifier:verifier},missingPrerequisites,executed:false,written:false,artifactVerified:false,functionalityVerified:false,message:'Source structure inspected without execution. JDK/Gradle/SDK version compatibility is determined by the actual build. Signing uses the existing project configuration; keys are never accepted as tool arguments.'};
  if(args.action==='inspect')return inspected;
  if(!run)return outcome(inspected,'ANDROID_RUN_DISABLED','needs_permission','Enable Run for this task to execute the source project’s Gradle build.');
  if(readOnly&&args.action!=='test')return outcome(inspected,'ANDROID_EDIT_SCOPE_REQUIRED','needs_permission','This task permits inspection only. Request an Android build or release explicitly.');
  if(missingPrerequisites.length)return outcome(inspected,'ANDROID_SETUP_REQUIRED','needs_setup','Install/configure the listed JDK and Android SDK prerequisites before building.');
  if(args.action==='release'&&!verifier)return outcome(inspected,'ANDROID_SIGNING_VERIFIER_REQUIRED','needs_setup','Install Android SDK Build Tools containing apksigner.jar to verify release APK signing.');
  if(busy.has(key(root)))return outcome(inspected,'ANDROID_BUILD_BUSY','needs_context','An Android build is already using this source folder.');
  busy.add(key(root));
  try{
   const kind=args.action==='test'?'test':'apk',before=new Map((await collect(root,kind,signal)).map(value=>[value.file,value.version])),jobId=randomUUID(),logRelative=[target.relative,'.vanta','android-builds',jobId+'.log'].filter(Boolean).join('/');
   const logTarget=await registry.resolve(args.id,logRelative,{forWrite:true});await mkdir(path.dirname(logTarget.full),{recursive:true});const confirmed=await registry.resolve(args.id,logRelative,{forWrite:true});if(key(confirmed.full)!==key(logTarget.full))throw fail('Log path changed before execution.','ANDROID_PATH_CHANGED');await writeFile(confirmed.full,'Vanta Android '+args.action+'\n',{flag:'wx'});
   const wrapper=await registry.resolve(args.id,[target.relative,'gradle/wrapper/gradle-wrapper.jar'].filter(Boolean).join('/'));
   const task={build:'assembleDebug',test:'testDebugUnitTest',release:'assembleRelease'}[args.action],commandArgs=['-classpath',wrapper.full,'org.gradle.wrapper.GradleWrapperMain','--no-daemon','--console=plain','--rerun-tasks','--no-build-cache',task];
   const started=Date.now();let result;
   try{result=await runImpl(java,commandArgs,{cwd:root,env:{...environment,ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk},signal,timeout:600000,logPath:confirmed.full});}
   catch(error){if(signal?.aborted)throw signal.reason;await appendFile(confirmed.full,'\nExecution error: '+error.message+'\n');return outcome(inspected,'ANDROID_PROCESS_FAILED','failed','Android command could not complete: '+error.message,{executed:true,jobId,logPath:confirmed.full,exitCode:null});}
   const processInfo={executed:true,jobId,logPath:confirmed.full,command:{executable:java,arguments:commandArgs},exitCode:result.exitCode??null,diagnostics:String(result.output||'').slice(-12000),buildSucceeded:false,...(result.terminationConfirmed!==undefined?{terminationConfirmed:result.terminationConfirmed}:{})};
   if(result.timedOut||result.exitCode!==0)return outcome(inspected,result.timedOut?'ANDROID_TIMEOUT':'ANDROID_COMMAND_FAILED','failed',result.timedOut?'Android command exceeded its ten-minute deadline.':'Android command failed. Inspect its saved log and actual exit code.',processInfo);
   check(signal);const current=await registry.resolve(args.id,args.file||'',{directory:true});if(key(current.full)!==key(root))throw fail('Original project path changed during execution.','ANDROID_PATH_CHANGED');
   const after=await collect(root,kind,signal),fresh=after.filter(value=>before.get(value.file)!==value.version&&value.mtimeMs>=started-2000);
   if(args.action==='test'){
    if(!fresh.length)return outcome(inspected,'ANDROID_NO_TEST_REPORTS','incomplete','Gradle exited successfully but produced no fresh debug unit-test reports. Tests are not verified.',processInfo);
    let counts;try{counts=unitResults(await Promise.all(fresh.map(async report=>{const bytes=await readFile(report.path);if(hash(bytes)!==report.sha256)throw fail('A unit-test report changed while being verified.','ANDROID_ARTIFACT_CHANGED');return {text:bytes.toString('utf8')};})));}catch(error){return outcome(inspected,error.code||'ANDROID_TEST_REPORT_INVALID','incomplete',error.message,processInfo);}
    if(!counts.tests||counts.passed===0||counts.failures||counts.errors)return outcome(inspected,'ANDROID_TESTS_NOT_PASSED','incomplete','The fresh unit-test reports do not establish passing executed tests.',{...processInfo,tests:counts});
    return {...inspected,...processInfo,success:true,status:'tested',tests:counts,testsVerified:true,artifacts:fresh.map(({version,mtimeMs,...artifact})=>({...artifact,file:[target.relative,artifact.file].filter(Boolean).join('/')})),artifactVerified:true,functionalityVerified:false,message:'Fresh debug unit-test reports verified. This does not verify device or end-to-end app behavior.'};
   }
   const artifacts=fresh.filter(value=>new RegExp('/'+(args.action==='release'?'release':'debug')+'/','i').test('/'+value.file));
   if(!artifacts.length)return outcome(inspected,'ANDROID_NO_FRESH_APK','incomplete','Gradle exited successfully but no freshly produced APK for the requested variant was found. Stale artifacts were not reported as a new build.',{...processInfo,buildSucceeded:true});
   if(args.action==='release')for(const artifact of artifacts){
    let signed;try{signed=await runImpl(java,['-jar',verifier,'verify','--verbose',artifact.path],{cwd:root,env:{...environment},signal,timeout:60000,logPath:confirmed.full});}catch(error){if(signal?.aborted)throw signal.reason;signed={exitCode:null,output:error.message};}
    if(signed.exitCode!==0||signed.timedOut)return outcome(inspected,'ANDROID_SIGNATURE_NOT_VERIFIED','incomplete','The release APK was built, but its signature did not verify. Configure release signing in the source project and retry.',{...processInfo,buildSucceeded:true,signingVerified:false,signatureExitCode:signed.exitCode??null,diagnostics:String(signed.output||'').slice(-12000)});
    if(hash(await readFile(artifact.path))!==artifact.sha256)return outcome(inspected,'ANDROID_ARTIFACT_CHANGED','incomplete','A release APK changed during signature verification. Its current signature is not verified.',{...processInfo,buildSucceeded:true});
   }
   return {...inspected,...processInfo,success:true,status:'built',buildSucceeded:true,artifactVerified:true,signingVerified:args.action==='release',functionalityVerified:false,artifacts:artifacts.map(({version,mtimeMs,...artifact})=>({...artifact,file:[target.relative,artifact.file].filter(Boolean).join('/')})),message:args.action==='release'?'Fresh release APKs built and signatures verified using the existing source-project signing configuration. App behavior has not been tested.':'Fresh debug APKs built. Compilation does not verify application behavior; run unit tests and device tests separately.'};
  }finally{busy.delete(key(root));}
 }
 return Object.freeze({execute});
}
