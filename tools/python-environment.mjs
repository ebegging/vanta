import path from 'node:path';
import {readFile,stat,realpath} from 'node:fs/promises';

const issue=message=>Object.assign(new Error(message),{code:'PYTHON_ENVIRONMENT_INVALID'});
/** Explicit private workspace bindings; never execute an auto-discovered project interpreter. */
export async function resolvePythonEnvironment({home,workspace,env=process.env,platform=process.platform}){
 const configFile=path.join(home,'data','python-environments.json');
 let config;
 try{
  const info=await stat(configFile);if(!info.isFile()||info.size>1024*1024)throw issue('Python environment configuration must be a JSON file under 1 MB.');
  config=JSON.parse(await readFile(configFile,'utf8'));
 }catch(error){if(error.code!=='ENOENT')throw issue('Cannot read data/python-environments.json: '+error.message);}
 if(config!==undefined){
  if(config?.schema!==1||!Array.isArray(config.workspaces)||config.workspaces.length>256)throw issue('Invalid Python environment configuration: expected schema 1 and workspaces.');
  const actual=await realpath(workspace),key=value=>platform==='win32'?value.toLowerCase():value;
  const candidates=[];
  for(const entry of config.workspaces){
   if(!entry||typeof entry.folder!=='string'||!path.isAbsolute(entry.folder)||typeof entry.executable!=='string'||!path.isAbsolute(entry.executable))throw issue('Python workspace folders and executables must be absolute paths.');
   let folder;try{folder=await realpath(entry.folder);}catch(error){if(error.code==='ENOENT')continue;throw error;}
   const relative=path.relative(key(folder),key(actual));
   if(relative!==''&&(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)))continue;
   candidates.push({...entry,folder});
  }
  candidates.sort((a,b)=>b.folder.length-a.folder.length);
  const selected=candidates[0];
  if(selected){
   if(candidates.some((entry,index)=>index>0&&key(entry.folder)===key(selected.folder)&&key(entry.executable)!==key(selected.executable)))throw issue('Multiple Python environments are configured for this workspace. Choose one executable in data/python-environments.json.');
   const executable=await stat(selected.executable).catch(()=>null);
   if(!executable?.isFile()||(platform==='win32'&&!selected.executable.toLowerCase().endsWith('.exe')))throw issue('The configured workspace Python executable is missing or invalid. Repair that environment; the global interpreter was not substituted.');
   return {command:selected.executable,args:[],source:'workspace',folder:selected.folder};
  }
 }
 if(env.VANTA_PYTHON)return {command:env.VANTA_PYTHON,args:[],source:'VANTA_PYTHON'};
 return {command:platform==='win32'?'py.exe':'python3',args:platform==='win32'?['-3']:[],source:'system'};
}
