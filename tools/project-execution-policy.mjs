import path from 'node:path';
import {lstat,readdir,readFile,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';

const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const ignored=new Set(['node_modules','.git','.vanta-runtime','.venv','venv','__pycache__','.pytest_cache','dist','build','coverage','backups']);
export const SOURCE_EVIDENCE_CATEGORIES=['source_syntax','pure_function_tests','browser_rendering','application_behavior','package_verification'];
export function splitNodeCommand(command){
 if(typeof command!=='string'||/[\r\n;&|<>`$]/.test(command))return null;
 const tokens=command.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g);
 if(!tokens||tokens.join(' ').replace(/\s+/g,' ')!==command.trim().replace(/\s+/g,' '))return null;
 const values=tokens.map(token=>/^['"]/.test(token)?token.slice(1,-1):token);
 return /^(?:node|node\.exe)$/.test(values[0])?values.slice(1):null;
}
function nodeOperation(args){
 if(!Array.isArray(args)||!args.length||args.some(x=>typeof x!=='string'||/[\x00\r\n]/.test(x)))return null;
 if(args.some(x=>x==='--eval'||x==='-e'||/[;&|<>`]/.test(x)))return null;
 const files=args.filter(x=>!x.startsWith('-')&&/\.(?:[cm]?js|tsx?)$/i.test(x));
 if(!files.length||files.some(x=>path.isAbsolute(x)||path.win32.isAbsolute(x)||x.replaceAll('\\','/').split('/').includes('..')))return null;
 return {runtime:'node',args:args.map(x=>x.replace(/^\.\//,'').replaceAll('\\','/')),files:files.map(x=>x.replace(/^\.\//,'').replaceAll('\\','/'))};
}
function directNodeSchema(args){
 if(!Array.isArray(args)||!args.length)return false;let mode='run',entries=0,applicationArgs=false;
 for(const arg of args){
  if(typeof arg!=='string'||/[\x00\r\n]/.test(arg))return false;
  if(applicationArgs)continue;
  if(arg.startsWith('-')){if(arg==='--test'){mode='test';continue;}if(arg==='--check'||arg==='-c'){mode='check';continue;}if(mode==='test'&&/^--test-(?:concurrency=[1-9]\d{0,2}|reporter=(?:spec|tap|dot|junit))$/.test(arg))continue;return false;}
  if(!/\.(?:mjs|cjs|js)$/i.test(arg))return false;entries++;if(mode!=='test')applicationArgs=true;
 }
 return entries>0;
}
export function commandPlan(state,script,args=[]){
 const routes=Object.entries(state.scripts).map(([name,command])=>({name,command,node:nodeOperation(splitNodeCommand(command)),tool:{name:'site_task',arguments:{project:state.project,script:name}}}));
 const supportedRoutes=routes.filter(x=>/test/i.test(x.name)||x.node?.args.includes('--test')).map(x=>x.tool);
 const direct=script==='node'?nodeOperation(args):null;
 const candidate=direct?routes.filter(route=>JSON.stringify(route.node)===JSON.stringify(direct)):[];
 const named=candidate.find(route=>route.name==='test')||(candidate.length===1?candidate[0]:null);
 const route=routes.find(x=>x.name===script);
 const operation=route?.node||direct||{runtime:'package-script',script,command:route?.command??null,args};
 const hooks=route?['pre'+script,'post'+script].map(name=>state.scripts[name]||null):named?['pre'+named.name,'post'+named.name].map(name=>state.scripts[name]||null):[];
 const operationIdentity={schema:1,projectId:state.projectId,key:hash({projectId:state.projectId,operation,hooks:hooks.some(Boolean)?hooks:[]}),operation,artifactRevision:state.operationRevision};
 const invalid=!Array.isArray(args)||args.some(x=>typeof x!=='string')||(script==='node'?!direct||!directNodeSchema(args):!route||args.length>0);
 if(named||invalid)return {allowed:false,operationIdentity,response:{success:false,recoverable:true,status:'needs_context',code:'PROJECT_COMMAND_SCHEMA',executed:false,launched:false,project:state.project,script,args,operationIdentity,supportedRoutes,...(named?{nextTool:named.tool}:supportedRoutes.length===1?{nextTool:supportedRoutes[0]}:{}),message:named?'An existing package script runs this exact Node invocation. Use its schema-valid named route; no command was launched.':'This invocation is not supported by the project command schema. Inspect the reported package scripts. Add a named script through site_write/site_patch if needed; no command was launched.'}};
 return {allowed:true,operationIdentity,route:route||null};
}
export function pythonEligibility(state,objective=''){
 const primary=state.projectType==='python'||state.projectType==='originals'&&state.pythonPrimary===true;
 const source=state.files.some(file=>/\.pyw?$/i.test(file.path)&&!file.path.startsWith('scripts/package'));
 const requirement=/\b(?:python (?:backend|service|application|program|source|tests?)|(?:test|run|debug|fix|inspect|build|package|compile)\s+(?:the\s+)?python|pyinstaller|nuitka|cx[_ -]?freeze)\b/i.test(objective)||state.pythonFiles.some(file=>objective.includes(file));
 return {allowed:primary||source&&requirement,primary,source,requirement};
}
export function pythonCommandRoutes(state){return ['check','test','build',...(state.files.some(file=>file.path==='main.py')?['run','start','dev','smoke','verify:exe']:[])].map(script=>({name:'site_task',arguments:{project:state.project,script}}));}
export function pythonCommandPlan(state,script,args=[]){
 const routes=pythonCommandRoutes(state),testIntent=['test','pytest','unittest'].includes(script)||script==='node'&&args.some(arg=>/unittest|pytest|--test/.test(arg));
 const operationIdentity={projectId:state.projectId,key:'site_task:'+JSON.stringify({project:state.project,script:testIntent?'test':script,...(!testIntent&&args.length?{args}: {})})};
 const supported=routes.some(route=>route.arguments.script===script)||script==='install'||script==='node'&&state.files.some(file=>/\.[cm]?js$/i.test(file.path));
 if(supported&&(!args.length||['run','start','dev','node'].includes(script)))return {allowed:true,operationIdentity};
 return {allowed:false,operationIdentity,response:{success:false,recoverable:true,status:'needs_context',code:'PROJECT_COMMAND_SCHEMA',executed:false,launched:false,project:state.project,script,args,operationIdentity,supportedRoutes:routes,nextTool:testIntent?{name:'site_task',arguments:{project:state.project,script:'test'}}:{name:'site_inspect',arguments:{project:state.project}},message:'Python tests use site_task script="test" with no args; Vanta selects the installed test framework and records real test counts. check/build also use fixed commands. run/start/dev require an existing main.py and take application arguments only. No command was executed.'}};
}
export function createProjectExecutionPolicy({projectFolder,inspectType,privateName=()=>false}={}){
 const cache=new Map();
 async function snapshot(project,{originalPath,kind}={}){
  const original=originalPath?await realpath(originalPath):null;
  const folder=original?(kind==='file'?path.dirname(original):original):await realpath(await projectFolder(project)),type=original?{projectType:'originals',evidence:['Explicit selected original'],manifestPresent:false}:await inspectType(project),files=[],pythonFiles=[];
  async function walk(relative=''){
   for(const entry of (await readdir(path.join(folder,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    const name=relative?relative+'/'+entry.name:entry.name;
    if(original&&kind==='file'&&path.join(folder,name)!==original)continue;
    if(entry.isSymbolicLink()||(!(original&&kind==='file')&&(ignored.has(entry.name)||privateName(entry.name)||/\.(?:zip|apk|7z|gz|log|tmp|bak)$/i.test(entry.name)||entry.name.startsWith('.vanta-package-'))))continue;
    if(entry.isDirectory()){await walk(name);continue;}if(!entry.isFile())continue;
    const full=path.join(folder,name),before=await lstat(full,{bigint:true}),identity=[before.dev,before.ino,before.size,before.mtimeNs,before.ctimeNs].join(':');
    let item=cache.get(full);if(!item||item.identity!==identity){const digest=createHash('sha256');for await(const bytes of createReadStream(full))digest.update(bytes);const after=await lstat(full,{bigint:true});if([after.dev,after.ino,after.size,after.mtimeNs,after.ctimeNs].join(':')!==identity)throw Error('Project source changed during revision capture: '+name);item={identity,sha256:digest.digest('hex')};cache.set(full,item);}
    files.push({path:name,sha256:item.sha256});if(/\.pyw?$/i.test(name))pythonFiles.push(name);
   }
  }
  await walk();let pkg={};if(!original)try{pkg=JSON.parse(await readFile(path.join(folder,'package.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const scripts=pkg.scripts&&typeof pkg.scripts==='object'&&!Array.isArray(pkg.scripts)?Object.fromEntries(Object.entries(pkg.scripts).filter(([,v])=>typeof v==='string')):{};
  const {scripts:unusedScripts,...runtimePackage}=pkg;
  const identityPath=original||folder,projectId=hash(process.platform==='win32'?identityPath.toLowerCase():identityPath);
  const operationFiles=files.map(file=>file.path==='package.json'?{...file,sha256:hash(runtimePackage)}:file);
  return {schema:1,project,projectId,projectType:type.projectType,typeEvidence:type.evidence,manifestPresent:type.manifestPresent,revision:hash(files),operationRevision:hash(operationFiles),files,pythonFiles,scripts};
 }
 function bind(state,expected){
  if(!expected)return null;
  if(state.projectId!==expected.projectId||state.project!==expected.project||state.projectType!==expected.projectType)return {success:false,recoverable:true,status:'needs_context',code:'PROJECT_CONTEXT_CHANGED',executed:false,message:'Project identity or its explicit type changed during this workflow. Start a new task for the intended target; no tool operation was executed.',expected:{project:expected.project,projectId:expected.projectId,projectType:expected.projectType},observed:{project:state.project,projectId:state.projectId,projectType:state.projectType}};
  return null;
 }
 return {snapshot,bind};
}
