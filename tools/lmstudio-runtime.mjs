import {readFile,lstat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
const execute=promisify(execFile);
export function createLMStudioRuntime({home,run=execute,read=readFile}){
 async function config(){const value=JSON.parse(await read(path.join(home,'data','local-provider-runtime.json'),'utf8'));if(!path.isAbsolute(value.lmsPath||''))throw Error('LM Studio CLI is not configured.');const info=await lstat(value.lmsPath);if(!info.isFile())throw Error('LM Studio CLI is missing.');return value;}
 async function action(name,{baseUrl='http://127.0.0.1:1234',busy=false}={}){
  try{
   if(!['start','stop'].includes(name))throw Error('Choose start or stop.');
   if(name==='stop'&&busy)throw Error('Local inference is active. Stop the task or wait for it before stopping LM Studio.');
   const value=await config(),url=new URL(baseUrl);
   if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password)throw Error('LM Studio must use the local loopback server.');
   const args=name==='start'?['server','start','--bind','127.0.0.1','--port',url.port||'80']:['server','stop'];
   const result=await run(value.lmsPath,args,{windowsHide:true,shell:false,timeout:60000,maxBuffer:400000});
   return {success:true,action:name,message:result.stdout?.trim()||'LM Studio command completed. Refresh to check readiness.'};
  }catch(error){return {success:false,error:error.message,code:'LMSTUDIO_RUNTIME_FAILED'};}
 }
 return {action};
}
