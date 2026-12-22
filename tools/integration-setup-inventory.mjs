import path from 'node:path';
import {lstat} from 'node:fs/promises';
import {runSetupProcess} from './integration-setup-platform.mjs';
const exists=async value=>typeof value==='string'&&path.isAbsolute(value)&&(await lstat(value).catch(()=>null))?.isFile();
export function createSetupInventory({home,sourceRoot,nodeBinary,npmCli,codingStatus,knowledgeStatus,nocaStatus,run=runSetupProcess}){
 return async({configs,runtimeRoot})=>{
  const ctx={home,sourceRoot,nodeBinary,npmCli,runtimeRoot,configs,existingConfig:configs,run};const result={};
  const tasks=[
   (async()=>{result.core=await(await import('./integration-setup-core.mjs')).inspectCore(ctx);})(),
   ...['ollama','lmstudio','bionic'].map(async id=>{result[id]=await(await import('./integration-setup-apps.mjs')).inspectApp(id,ctx);}),
   (async()=>{const value=await codingStatus();for(const id of ['cline','openhands']){const item=value.engines?.[id];result[id]={status:item?.ready?'ready':item?.installed?'needs_attention':'missing',version:item?.version,detail:item?.message||value.error||'Worker is not installed.',managed:Boolean(configs['coding-harnesses.json']?.engines?.[id])};}})(),
   ...[['knowledge','knowledge-services.json',knowledgeStatus],['noca','noca.json',nocaStatus]].map(async([id,file,read])=>{const config=configs[file];if(!config)return;const installed=await exists(config.pythonPath)&&(id==='knowledge'?await exists(config.scriptPath):Object.values(config.controllers||{}).length===3&&(await Promise.all(Object.values(config.controllers).map(item=>exists(item.path)))).every(Boolean));const state=await read();result[id]={status:state.ready?'ready':installed?'installed':'needs_attention',managed:true,version:config.version||config.sourceCommit,detail:state.ready?'Local service readiness verified.':state.error||state.message||(installed?'Installed; start the service in Connections to verify readiness.':'Configured service files are missing; Repair prepares a replacement environment.')};})()
  ];
  const settled=await Promise.allSettled(tasks);for(let i=0;i<settled.length;i++)if(settled[i].status==='rejected'){const ids=i===0?['core']:i<=3?[['ollama','lmstudio','bionic'][i-1]]:i===4?['cline','openhands']:i===5?['knowledge']:['noca'];for(const id of ids)result[id]={status:'needs_attention',detail:'Installation check failed: '+settled[i].reason.message};}
  return result;
 };
}
