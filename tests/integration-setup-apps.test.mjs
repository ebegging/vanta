import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {inspectApp,installApp,SETUP_APPS} from '../tools/integration-setup-apps.mjs';

function fixture(id,{installed=false,firstLaunch=false,registered=false,version,wingetMissing=false,configs={},failedInstall=false,probeError=null}={}){
 const base=path.resolve('fixture-vendor-apps'),user=path.join(base,'user'),local=path.join(user,'AppData/Local'),home=path.join(base,'vanta'),sourceRoot=path.join(base,'source'),files=new Set(),directories=new Set(),calls=[],spec=SETUP_APPS[id];
 const app=path.join(local,'Programs',spec.folder,spec.exe),lms=path.join(user,'.lmstudio/bin/lms.exe'),appHome=path.join(user,'.lmstudio'),nodeBinary=path.join(base,'node.exe'),worker=path.join(sourceRoot,'tools/bionic-agent.mjs');
 const addFirstLaunch=()=>{files.add(lms);directories.add(path.join(appHome,'apps/bionic'));files.add(path.join(appHome,'.internal/read-challenge'));};
 if(installed)files.add(app);if(firstLaunch)addFirstLaunch();files.add(nodeBinary);files.add(worker);
 const ctx={osPlatform:'win32',home,sourceRoot,nodeBinary,env:{USERPROFILE:user,LOCALAPPDATA:local,ProgramFiles:path.join(base,'programs'),SystemRoot:path.join(base,'Windows')},configs,
  stat:async file=>{if(files.has(file))return {isFile:()=>true,isDirectory:()=>false};if(directories.has(file))return {isFile:()=>false,isDirectory:()=>true};throw Object.assign(Error('No fixture file'),{code:'ENOENT'});},
  run:async(command,args,options)=>{
   calls.push({command,args,options});
   if(command==='winget.exe'){
    if(wingetMissing)throw Object.assign(Error('winget not found'),{code:'ENOENT'});
    if(args[0]==='list'){if(registered||files.has(app))return {code:0,stdout:spec.label+' '+spec.packageId+' '+(version||spec.version)+' winget',stderr:''};throw Object.assign(Error('No installed package found'),{code:'SETUP_PROCESS_FAILED',exitCode:-1978335212});}
    if(args[0]==='install'){if(failedInstall)throw Error('Fixture installer failed');files.add(app);return {code:0,stdout:'Installed',stderr:''};}
   }
   if(probeError)throw probeError;
   return {code:0,stdout:version||spec.version,stderr:''};
  }
 };
 return {ctx,files,directories,calls,app,lms,appHome,nodeBinary,worker,addFirstLaunch};
}

test('missing vendor apps use exact reviewed winget IDs and pins without forcing upgrades',async()=>{
 for(const id of ['ollama','lmstudio','bionic']){
  const f=fixture(id),result=await installApp(id,f.ctx),install=f.calls.find(call=>call.args[0]==='install'),spec=SETUP_APPS[id];
  assert.deepEqual(install.args,['install','--id',spec.packageId,'--exact','--version',spec.version,'--source','winget','--scope','user','--silent','--accept-package-agreements','--accept-source-agreements','--disable-interactivity']);
  assert.equal(result.status,id==='ollama'?'installed':'manual_step');assert.ok(result.checks.includes('Official pinned installer completed.'));
  assert.equal(f.calls.some(call=>call.args.some(arg=>['--force','--uninstall-previous','upgrade','--run-as-service'].includes(arg))),false);
 }
});

test('inventory performs read-only discovery and never invokes installation or launches apps',async()=>{
 const f=fixture('lmstudio'),result=await inspectApp('lmstudio',f.ctx);
 assert.equal(result.status,'missing');assert.equal(result.canInstall,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].args[0],'list');assert.ok(!f.calls[0].args.includes('--accept-source-agreements'));
});

test('LM Studio CLI commit identity is accepted without inventing a version or reinstalling',async()=>{
 const f=fixture('lmstudio',{installed:true,firstLaunch:true}),run=f.ctx.run;
 f.ctx.run=async(command,args,options)=>command===f.lms?{code:0,stdout:'CLI commit: 8099d2a\n',stderr:''}:run(command,args,options);
 const result=await installApp('lmstudio',f.ctx);assert.equal(result.status,'installed');assert.equal(result.version,SETUP_APPS.lmstudio.version);assert.ok(result.checks.includes('LM Studio CLI identity check passed.'));assert.equal(f.calls.some(call=>call.command==='winget.exe'),false);
});

test('healthy existing older and newer apps are reused without a reinstall or downgrade',async()=>{
 for(const version of ['0.1.0','99.0.0'])for(const id of ['ollama','lmstudio','bionic']){
  const f=fixture(id,{installed:true,firstLaunch:true,version}),result=await installApp(id,f.ctx);
  assert.equal(result.status,'installed');assert.equal(result.version,version);assert.equal(f.calls.some(call=>call.command==='winget.exe'),false);assert.match(result.detail,/neither was started or assumed ready/);
 }
});

test('installed LM Studio needs first launch before the CLI is usable',async()=>{
 const f=fixture('lmstudio',{installed:true}),result=await installApp('lmstudio',f.ctx);
 assert.equal(result.status,'manual_step');assert.match(result.detail,/Open it once/);assert.deepEqual(result.patches,[{file:'local-provider.json',path:[],value:{version:1,enabled:true,baseUrl:'http://127.0.0.1:1234'},merge:true}]);assert.equal(f.calls.some(call=>call.command===f.app),false);
 f.addFirstLaunch();const configured=await installApp('lmstudio',f.ctx);assert.equal(configured.status,'installed');assert.deepEqual(configured.patches,[{file:'local-provider-runtime.json',path:[],value:{lmsPath:f.lms},merge:true},{file:'local-provider.json',path:[],value:{version:1,enabled:true,baseUrl:'http://127.0.0.1:1234'},merge:true}]);
});

test('custom LM Studio CLI and unrelated settings are preserved exactly',async()=>{
 const custom=path.resolve('custom-apps/lms.exe'),settings={'local-provider-runtime.json':{lmsPath:custom,homePath:path.resolve('custom-home'),keep:true},'local-provider.json':{enabled:false,baseUrl:'http://127.0.0.1:5678'}},before=structuredClone(settings),f=fixture('lmstudio',{configs:settings});f.files.add(custom);
 const result=await installApp('lmstudio',f.ctx);assert.equal(result.status,'installed');assert.deepEqual(result.patches,[]);assert.deepEqual(settings,before);assert.equal(f.calls[0].command,custom);
});

test('installed vendor apps with missing Vanta configuration remain selectable for Install missing',async()=>{
 for(const id of ['lmstudio','bionic']){
  const f=fixture(id,{installed:true,firstLaunch:true}),before=await inspectApp(id,f.ctx);assert.equal(before.status,'installed');assert.equal(before.canInstall,true);
  const result=await installApp(id,f.ctx);assert.equal(result.status,'installed');assert.equal(f.calls.some(call=>call.command==='winget.exe'),false);
  for(const patch of result.patches){let target=f.ctx.configs[patch.file]??={};for(const key of patch.path)target=target[key]??={};Object.assign(target,patch.value);}
  assert.equal((await inspectApp(id,f.ctx)).canInstall,false);
 }
});

test('missing custom paths and registered apps at unknown paths do not trigger replacement installs',async()=>{
 for(const id of ['lmstudio','bionic']){
  const key=id==='lmstudio'?'lmsPath':'bionicAppPath',f=fixture(id,{configs:{'local-provider-runtime.json':{[key]:path.resolve('missing-custom/app.exe')}}}),result=await installApp(id,f.ctx);
  assert.equal(result.status,'manual_step');assert.match(result.detail,/custom path.*preserved/);assert.deepEqual(result.patches,[]);assert.equal(f.calls.length,0);
 }
 const f=fixture('ollama',{registered:true,version:'99.0.0'}),result=await installApp('ollama',f.ctx);assert.equal(result.status,'manual_step');assert.match(result.detail,/registered/);assert.equal(f.calls.some(call=>call.args[0]==='install'),false);
});

test('Bionic first launch is required and auth state is never read or written by setup',async()=>{
 const f=fixture('bionic',{installed:true}),result=await installApp('bionic',f.ctx);
 assert.equal(result.status,'manual_step');assert.match(result.detail,/local API setup/);assert.ok(!result.patches.some(item=>item.file==='coding-harnesses.json'));
 assert.deepEqual(result.patches[0].value,{bionicAppPath:f.app,homePath:f.appHome,bionicVersion:'1.2.7+12'});
 f.addFirstLaunch();const ready=await installApp('bionic',f.ctx),coding=ready.patches.find(item=>item.file==='coding-harnesses.json');
 assert.equal(ready.status,'installed');assert.deepEqual(coding.path,['engines','bionic']);assert.equal(coding.value.executable,f.nodeBinary);assert.equal(coding.value.worker,f.worker);assert.equal(coding.value.runtimeConfig,path.join(f.ctx.home,'data/local-provider-runtime.json'));
 assert.equal(f.calls.some(call=>call.command===f.app),false);
});

test('Bionic custom home, authentication location and coding settings are not overwritten',async()=>{
 const customHome=path.resolve('custom-bionic-home'),customApp=path.resolve('custom-bionic/Bionic.exe'),engine={executable:path.resolve('custom-node.exe'),worker:path.resolve('custom-worker.mjs'),runtimeConfig:path.resolve('custom-runtime.json'),version:'prior',args:['--custom']};
 const configs={'local-provider-runtime.json':{bionicAppPath:customApp,homePath:customHome,bionicVersion:'prior'},'coding-harnesses.json':{engines:{bionic:engine},other:true}},before=structuredClone(configs),f=fixture('bionic',{configs});
 for(const file of [customApp,engine.executable,engine.worker,path.join(customHome,'.internal/read-challenge')])f.files.add(file);f.directories.add(path.join(customHome,'apps/bionic'));
 const result=await installApp('bionic',f.ctx);assert.equal(result.status,'installed');assert.deepEqual(result.patches,[]);assert.deepEqual(configs,before);
});

test('winget missing and unavailable package inspection return an explicit manual step',async()=>{
 const f=fixture('ollama',{wingetMissing:true}),result=await installApp('ollama',f.ctx);assert.equal(result.status,'manual_step');assert.match(result.detail,/App Installer/);assert.deepEqual(result.patches,[]);
 const unknown=fixture('ollama');unknown.ctx.run=async()=>({code:1,stdout:'Source unavailable',stderr:''});const unresolved=await installApp('ollama',unknown.ctx);assert.equal(unresolved.status,'manual_step');assert.match(unresolved.detail,/Source unavailable/);
});

test('installer failure and unverified post-install state remain failures',async()=>{
 const f=fixture('ollama',{failedInstall:true});await assert.rejects(installApp('ollama',f.ctx),/Fixture installer failed/);
 const noFiles=fixture('ollama'),run=noFiles.ctx.run;noFiles.ctx.run=async(command,args,options)=>args[0]==='install'?{code:0,stdout:'Done',stderr:''}:run(command,args,options);
 await assert.rejects(installApp('ollama',noFiles.ctx),{code:'SETUP_APP_NOT_VERIFIED'});
});

test('probe errors retain diagnostics, cancellation and uncertain cleanup are never hidden',async()=>{
 const f=fixture('ollama',{installed:true,probeError:Error('Probe failed')}),result=await installApp('ollama',f.ctx);assert.equal(result.status,'manual_step');assert.match(result.detail,/Probe failed/);
 for(const error of [Object.assign(Error('Cancelled'),{code:'SETUP_CANCELLED'}),Object.assign(Error('Cannot confirm cleanup'),{cleanupUncertain:true})]){
  const cancelled=fixture('ollama',{installed:true,probeError:error});await assert.rejects(installApp('ollama',cancelled.ctx),error);
 }
});

test('unknown apps and non-Windows hosts never execute a package command',async()=>{
 await assert.rejects(installApp('other-package',{}),{code:'SETUP_COMPONENT'});
 const f=fixture('ollama');f.ctx.osPlatform='linux';const result=await installApp('ollama',f.ctx);assert.equal(result.status,'manual_step');assert.equal(f.calls.length,0);
});
