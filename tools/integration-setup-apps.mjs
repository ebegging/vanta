import path from 'node:path';
import os from 'node:os';
import {stat} from 'node:fs/promises';
import {runSetupProcess,setupError,scrubSetup} from './integration-setup-platform.mjs';

// Reviewed official winget-pkgs manifests. Install only missing apps; never downgrade or force-close an existing app.
export const SETUP_APPS=Object.freeze({
 ollama:Object.freeze({label:'Ollama',packageId:'Ollama.Ollama',version:'0.40.25',exe:'ollama.exe',folder:'Ollama',actionUrl:'https://ollama.com/download/windows'}),
 lmstudio:Object.freeze({label:'LM Studio',packageId:'ElementLabs.LMStudio',version:'0.4.32+3',exe:'LM Studio.exe',folder:'LM Studio',actionUrl:'https://lmstudio.ai/docs/cli'}),
 bionic:Object.freeze({label:'Bionic',packageId:'ElementLabs.Bionic',version:'1.2.7+12',exe:'Bionic.exe',folder:'Bionic',actionUrl:'https://lmstudio.ai/docs/bionic'})
});
const missingCodes=new Set(['ENOENT','ENOTDIR']);
const metadataScript='$ErrorActionPreference="Stop"; (Get-Item -LiteralPath $env:VANTA_SETUP_APP_PATH).VersionInfo.ProductVersion';
function specFor(id){const spec=SETUP_APPS[id];if(!spec)throw setupError('SETUP_COMPONENT','Choose Ollama, LM Studio or Bionic.');return spec;}
function configEntry(ctx,file){const source=ctx.existingConfig||ctx.configs||{};return source instanceof Map?source.get(file):source[file];}
function configs(ctx,file){return configEntry(ctx,file)||{};}
function pathsFor(ctx){const env=ctx.env||process.env,user=env.USERPROFILE||os.homedir(),local=env.LOCALAPPDATA||path.join(user,'AppData/Local');return {env,user,local,programFiles:env.ProgramFiles||env.PROGRAMFILES||path.join(env.SystemDrive||'C:','Program Files')};}
async function info(ctx,file){if(!file)return null;try{return await (ctx.stat||stat)(file);}catch(error){if(missingCodes.has(error.code))return null;throw error;}}
async function fileExists(ctx,file){return Boolean((await info(ctx,file))?.isFile());}
async function directoryExists(ctx,file){return Boolean((await info(ctx,file))?.isDirectory());}
function cancellation(ctx,error){ctx.signal?.throwIfAborted();if(error?.cleanupUncertain||['SETUP_CANCELLED','SETUP_CLEANUP_UNCERTAIN','ABORT_ERR'].includes(error?.code))throw error;}
async function run(ctx,command,args,options={}){
 ctx.signal?.throwIfAborted();const runner=ctx.run||ctx.platform?.run||runSetupProcess;
 const result=await runner(command,args,{...options,signal:ctx.signal,emit:ctx.emit});
 if(result?.code!==0)throw setupError('SETUP_PROCESS_FAILED',(options.label||'App setup')+' failed: '+scrubSetup(result?.stderr||result?.stdout||'No diagnostic output.'),{exitCode:result?.code});
 return result;
}
const versionFrom=value=>String(value||'').match(/\b\d+\.\d+\.\d+(?:[.+-][A-Za-z0-9.-]+)?\b/)?.[0]||null;
async function versionProbe(ctx,id,executable){
 try{
  const {env}=pathsFor(ctx),command=id==='ollama'?executable:path.join(env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const result=await run(ctx,command,id==='ollama'?['--version']:['-NoProfile','-NonInteractive','-Command',metadataScript],{timeoutMs:20000,label:'Inspect '+SETUP_APPS[id].label+' version',env:id==='ollama'?{}:{VANTA_SETUP_APP_PATH:executable}});
  return {version:versionFrom(result.stdout),error:null};
 }catch(error){cancellation(ctx,error);return {version:null,error:scrubSetup(error.message)};}
}
async function registration(ctx,spec){
 try{
  const result=await run(ctx,'winget.exe',['list','--id',spec.packageId,'--exact','--source','winget','--disable-interactivity'],{timeoutMs:30000,label:'Inspect '+spec.label+' installation'});
  const escaped=spec.packageId.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),match=result.stdout.match(new RegExp('(?:^|\\s)'+escaped+'\\s+(\\S+)','m'));
  return match?{installed:true,version:versionFrom(match[1])}:{unknown:true,detail:'Windows Package Manager returned no exact package record.'};
 }catch(error){
  cancellation(ctx,error);if([0x8a150014,-1978335212].includes(error.exitCode))return {installed:false};
  if(error.code==='ENOENT')return {wingetMissing:true,detail:'Install Microsoft App Installer (winget) or install '+spec.label+' from its official website, then refresh.'};
  return {unknown:true,detail:'Could not inspect the Windows package record: '+scrubSetup(error.message)};
 }
}
function result(id,values){return {id,status:'missing',installed:false,version:null,paths:{},checks:[],canInstall:false,canRepair:false,actionUrl:SETUP_APPS[id].actionUrl,...values};}

/** Read-only inventory: no app launch, service start, model download, settings edit or installer. */
export async function inspectApp(id,ctx={}){
 const spec=specFor(id);if((ctx.osPlatform||process.platform)!=='win32')return result(id,{status:'manual_step',detail:'Use the official '+spec.label+' installer for this operating system.'});
 ctx.signal?.throwIfAborted();const {user,local,programFiles}=pathsFor(ctx),cfg=configs(ctx,'local-provider-runtime.json'),paths={},checks=[];
 const custom=id==='lmstudio'?cfg.lmsPath:id==='bionic'?cfg.bionicAppPath:null;
 if(custom&&(!path.isAbsolute(custom)||!await fileExists(ctx,custom)))return result(id,{status:'manual_step',detail:'The configured '+(id==='lmstudio'?'LM Studio CLI':'Bionic application')+' path is unavailable. Restore or update that custom path; it was preserved.',paths:{[id==='lmstudio'?'lmsPath':'bionicAppPath']:custom}});
 const candidates=[id==='bionic'?custom:null,path.join(local,'Programs',spec.folder,spec.exe),path.join(programFiles,spec.folder,spec.exe)];
 if(id==='lmstudio')candidates.push(path.join(local,'Programs','lm-studio',spec.exe));
 for(const candidate of candidates.filter(Boolean))if(await fileExists(ctx,candidate)){paths.executable=candidate;break;}
 if(id==='lmstudio'){
  const lmsCandidates=custom?[custom]:[path.join(user,'.lmstudio/bin/lms.exe'),path.join(user,'.cache/lm-studio/bin/lms.exe')];
  for(const candidate of lmsCandidates)if(await fileExists(ctx,candidate)){paths.lmsPath=candidate;break;}
 }
 if(!paths.executable&&!paths.lmsPath){
  const record=await registration(ctx,spec);
  if(record.installed)return result(id,{status:'manual_step',installed:true,version:record.version,detail:spec.label+' is registered but its executable was not found in the configured or standard locations. Locate the existing installation before repairing; no reinstall or downgrade was attempted.',checks:['Windows reports this package installed.']});
  if(record.wingetMissing||record.unknown)return result(id,{status:'manual_step',detail:record.detail});
  return result(id,{canInstall:true,canRepair:true,detail:spec.label+' is not installed. Setup can install the reviewed '+spec.version+' release for this Windows user.'});
 }
 const probe=paths.executable?await versionProbe(ctx,id,paths.executable):{version:null};
 if(probe.error)return result(id,{status:'manual_step',installed:true,paths,checks,detail:spec.label+' was found but its version check failed: '+probe.error});
 if(paths.executable)checks.push(spec.label+' executable exists'+(probe.version?' (version '+probe.version+')':'; version is unverified')+'.');
 if(id==='lmstudio'){
  if(!paths.lmsPath)return result(id,{status:'manual_step',installed:true,version:probe.version,paths,checks,canRepair:true,detail:'LM Studio is installed. Open it once to complete first launch and install its lms CLI, then refresh. The app was not launched automatically.'});
  try{const cli=await run(ctx,paths.lmsPath,['--version'],{timeoutMs:20000,label:'Verify LM Studio CLI'}),identity=String(cli.stdout||'').trim();if(!versionFrom(identity)&&!/^CLI commit:\s*[a-f0-9]{7,40}$/i.test(identity))throw Error('The CLI returned no recognizable version or commit identity.');checks.push('LM Studio CLI identity check passed.');}
  catch(error){cancellation(ctx,error);return result(id,{status:'manual_step',installed:true,version:probe.version,paths,checks,canRepair:true,detail:'Complete LM Studio first launch or repair the configured CLI: '+scrubSetup(error.message)});}
 }
 if(id==='bionic'){
  paths.bionicAppPath=paths.executable;paths.homePath=cfg.homePath||path.join(user,'.lmstudio');
  if(!path.isAbsolute(paths.homePath)||!await directoryExists(ctx,path.join(paths.homePath,'apps/bionic'))||!await fileExists(ctx,path.join(paths.homePath,'.internal/read-challenge')))return result(id,{status:'manual_step',installed:true,version:probe.version,paths,checks,canRepair:true,detail:'Bionic is installed. Open it once and finish its local API setup, then refresh. Existing authentication and the configured app home were preserved.'});
  checks.push('Bionic first-launch files exist; authentication contents were not read or modified.');
 }
 const coding=configs(ctx,'coding-harnesses.json').engines?.bionic;
 const needsConfiguration=id==='lmstudio'? !cfg.lmsPath||!configEntry(ctx,'local-provider.json'):id==='bionic'? !cfg.bionicAppPath||!cfg.homePath||!coding?.executable||!coding?.worker||!coding?.runtimeConfig:false;
 return result(id,{status:'installed',installed:true,version:probe.version,paths,checks,canInstall:needsConfiguration,canRepair:true,detail:spec.label+' installation checks passed. '+(needsConfiguration?'Install missing can connect this existing installation to Vanta without reinstalling it. ':'')+'Local API availability and a usable model are separate checks; neither was started or assumed ready.'});
}

function patch(file,value){return {file,path:[],value,merge:true};}
function addMissing(target,existing,key,value){if(value!==undefined&&value!==null&&!Object.hasOwn(existing,key))target[key]=value;}
async function configurationPatches(id,inspection,ctx){
 const cfg=configs(ctx,'local-provider-runtime.json'),value={},patches=[];
 if(id==='lmstudio'){
  addMissing(value,cfg,'lmsPath',inspection.paths.lmsPath);
  if(!configEntry(ctx,'local-provider.json'))patches.push(patch('local-provider.json',{version:1,enabled:true,baseUrl:'http://127.0.0.1:1234'}));
 }
 if(id==='bionic'){
  for(const key of ['bionicAppPath','homePath'])addMissing(value,cfg,key,inspection.paths[key]);
  addMissing(value,cfg,'bionicVersion',inspection.version);
  if(inspection.status==='installed'){
   const engines=configs(ctx,'coding-harnesses.json').engines||{},engine=engines.bionic||{},next={};
   let executable=engine.executable||ctx.nodeBinary;if(!executable&&ctx.platform?.ensureNode)executable=(await ctx.platform.ensureNode()).executable;
   const worker=engine.worker||path.join(ctx.sourceRoot||'', 'tools/bionic-agent.mjs');
   if(!path.isAbsolute(executable||'')||!await fileExists(ctx,executable)||!path.isAbsolute(worker)||!await fileExists(ctx,worker))throw setupError('SETUP_BIONIC_WORKER','Bionic was found but the Vanta Node executable or Bionic worker is unavailable. No coding configuration was replaced.');
   addMissing(next,engine,'executable',executable);addMissing(next,engine,'worker',worker);addMissing(next,engine,'runtimeConfig',path.join(ctx.home,'data/local-provider-runtime.json'));addMissing(next,engine,'version',inspection.version);
   if(Object.keys(next).length)patches.push({file:'coding-harnesses.json',path:['engines','bionic'],value:next,merge:true});
  }
 }
 if(Object.keys(value).length)patches.unshift(patch('local-provider-runtime.json',value));
 return patches;
}

/** Returns proposed config patches; the setup manager owns validation and atomic publication. */
export async function installApp(id,ctx={}){
 const spec=specFor(id);let inspection=await inspectApp(id,ctx),installedNow=false;
 if(inspection.status==='missing'&&inspection.canInstall){
  ctx.emit?.({type:'status',message:'Installing '+spec.label+' '+spec.version+' using the official Windows package manifest.'});
  await run(ctx,'winget.exe',['install','--id',spec.packageId,'--exact','--version',spec.version,'--source','winget','--scope','user','--silent','--accept-package-agreements','--accept-source-agreements','--disable-interactivity'],{timeoutMs:1800000,label:'Install '+spec.label});
  installedNow=true;inspection=await inspectApp(id,ctx);
  if(!inspection.installed)throw setupError('SETUP_APP_NOT_VERIFIED',spec.label+' installer returned, but the installed application could not be verified. '+inspection.detail);
 }
 const patches=inspection.installed?await configurationPatches(id,inspection,ctx):[];
 return {status:inspection.status==='installed'?'installed':'manual_step',version:inspection.version,patches,detail:inspection.detail,checks:[...(installedNow?['Official pinned installer completed.']:[]),...inspection.checks],actionUrl:spec.actionUrl};
}
