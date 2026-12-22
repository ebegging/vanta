import path from 'node:path';
import {copyFile,writeFile} from 'node:fs/promises';
import {createSetupPlatform,setupError} from './integration-setup-platform.mjs';

export async function installCoding(id,ctx){
 if(!['cline','openhands'].includes(id))throw setupError('SETUP_COMPONENT','Choose a supported coding engine.');
 const platform=ctx.platform||createSetupPlatform(ctx),folder=await platform.createGeneration(id),source=path.join(ctx.sourceRoot,'tools/integration-workers/coding');
 ctx.signal?.throwIfAborted();ctx.emit?.({type:'status',message:'Preparing an isolated '+id+' runtime.'});
 for(const name of ['cline-worker.mjs','worker-checkpoint.mjs','openhands-worker.py','worker_checkpoint.py'])await copyFile(path.join(source,name),path.join(folder,name));
 let executable,args=[],worker,version;const checks=[];
 if(id==='cline'){
  version='0.2.3';const node=await platform.ensureNode();executable=node.executable;worker=path.join(folder,'cline-worker.mjs');
  for(const name of ['package.json','package-lock.json'])await copyFile(path.join(source,name),path.join(folder,name));
  const npmConfig=path.join(folder,'installer.npmrc'),npmGlobal=path.join(folder,'installer-global.npmrc');await writeFile(npmConfig,'registry=https://registry.npmjs.org/\naudit=false\nfund=false\n',{flag:'wx'});await writeFile(npmGlobal,'',{flag:'wx'});
  await platform.run(executable,[node.npmCli,'ci','--no-audit','--no-fund','--registry=https://registry.npmjs.org/'],{cwd:folder,env:{PATH:path.dirname(executable)+path.delimiter+(process.env.PATH||''),npm_config_userconfig:npmConfig,npm_config_globalconfig:npmGlobal,npm_config_cache:await platform.directory('npm-cache')},label:'Install locked Cline dependencies'});
  checks.push('npm ci completed against the shipped integrity lock.');
 }else{
  version='1.73.1';const requirements=path.join(folder,'requirements.lock');await copyFile(path.join(source,'requirements.lock'),requirements);
  executable=await platform.installPythonEnvironment(requirements,folder);args=['-I','-u'];worker=path.join(folder,'openhands-worker.py');checks.push('Pinned Python dependencies installed and uv pip check passed.');
 }
 const probe=await platform.run(executable,[...args,worker,'--probe'],{cwd:folder,label:'Verify '+id+' worker',timeoutMs:60000});let receipt;
 for(const line of probe.stdout.split(/\r?\n/)){try{const row=JSON.parse(line);if(row.ready===true&&row.engine===id&&row.version===version)receipt=row;}catch{}}
 if(!receipt)throw setupError('SETUP_PROBE','The '+id+' worker did not verify its exact SDK version and readiness. Configuration was not changed.');
 checks.push('Worker imports verified using the configured executable and arguments.');
 return {status:'installed',detail:'Dependencies and SDK imports verified. Select a local model before running a coding task.',generation:folder,checks,patch:{file:'coding-harnesses.json',path:['engines',id],value:{executable,args,worker,version}}};
}
