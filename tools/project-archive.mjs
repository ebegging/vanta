import {lstat,readdir,realpath,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createLocalFileInspector} from './local-file-inspector.mjs';

const worker=fileURLToPath(new URL('./project-package.py',import.meta.url));
const excluded=new Set(['.git','.svn','.hg','.ssh','.aws','.azure','.gnupg','.vanta-runtime','node_modules','.venv','venv','__pycache__','.pytest_cache','backups']);
const generated=new Set(['dist','build','coverage']);
const error=(message,code)=>Object.assign(Error(message),{code});
function relative(file){
 if(typeof file!=='string'||!file||/[\x00-\x1f<>:"|?*]/.test(file)||path.isAbsolute(file)||file.split(/[\\/]/).some(p=>!p||p==='.'||p==='..'))throw error('Use an exact project-relative file path.','PROJECT_ARCHIVE_PATH');
 return file.replaceAll('\\','/');
}
export function createProjectArchive({projectFolder,privateName,pythonCommand,timeoutMs=120000}={}){
 if([projectFolder,privateName,pythonCommand].some(value=>typeof value!=='function'))throw new TypeError('Project resolution, credential filename policy and Python runtime providers are required.');
 async function root(project){const folder=await projectFolder(project),info=await lstat(folder);if(!info.isDirectory()||info.isSymbolicLink())throw error('The project root must be an existing regular directory.','PROJECT_ARCHIVE_ROOT');return await realpath(folder);}
 async function resolve(project,file){
  const folder=await root(project),rel=relative(file);let full=folder;
  for(const part of rel.split('/')){if(excluded.has(part.toLowerCase())||privateName(part))throw error('Private paths are excluded from project archives.','PROJECT_ARCHIVE_PRIVATE');full=path.join(full,part);const info=await lstat(full);if(info.isSymbolicLink())throw error('Linked paths are excluded from project archives.','PROJECT_ARCHIVE_LINK');}
  if(!(await lstat(full)).isFile())throw error('Choose an existing ZIP file, not a folder.','PROJECT_ARCHIVE_NOT_FILE');
  return {full,relative:rel};
 }
 const inspector=createLocalFileInspector({pythonCommand,localFiles:async()=>({resolve})});
 async function list(project,file,options={}){const result=await inspector.archive(project,file,options);return {...result,project,file,original:false,selectionId:undefined,contentKind:'archive_inventory',functionalityVerified:false,...(result.entries?{entries:result.entries.map(({archiveReference,...entry})=>({...entry,...(archiveReference?{archiveReference:{project,file,entry:entry.name,filesystemPath:null}}:{})}))}:{})};}
 async function pack(project,{file,includeGenerated=false,signal,verifyExisting=false}={}){
  signal?.throwIfAborted();const folder=await root(project),name=relative(file??`${project}-${Date.now()}-${randomUUID().slice(0,8)}.zip`);
  // New archives go in the project root. Never overwrite source or an earlier delivery.
  if(name.includes('/')||!name.toLowerCase().endsWith('.zip')||privateName(name))throw error('The package filename must be a new .zip filename in the project root.','PROJECT_PACKAGE_NAME');
  const destination=path.join(folder,name);if(verifyExisting)await resolve(project,name);else try{await lstat(destination);throw error('That archive already exists. Choose a new filename; nothing was overwritten.','PROJECT_PACKAGE_EXISTS');}catch(e){if(e.code!=='ENOENT')throw e;}
  const files=[],skipped=[];
  async function walk(rel=''){
   signal?.throwIfAborted();for(const item of await readdir(path.join(folder,rel),{withFileTypes:true})){
    const next=rel?rel+'/'+item.name:item.name,lower=item.name.toLowerCase();
    const reason=item.isSymbolicLink()?'linked path':privateName(item.name)?'private filename':excluded.has(lower)?'dependency, cache or private directory':!includeGenerated&&generated.has(lower)?'generated directory':/\.(?:zip|7z|tar|gz|bak)$/i.test(lower)||lower.startsWith('.vanta-package-')?'archive or temporary output':null;
    if(reason){skipped.push({file:next,reason});continue;}
    if(item.isDirectory())await walk(next);else if(item.isFile())files.push(next);else skipped.push({file:next,reason:'not a regular file'});
   }
  }
  await walk();if(!files.length)throw error('No eligible project files were found to package.','PROJECT_PACKAGE_EMPTY');
  files.sort();const temporary=path.join(folder,'.vanta-package-'+randomUUID()+'.tmp');
  const [command,args]=pythonCommand(['-I',verifyExisting?fileURLToPath(new URL('./project-package-verify.py',import.meta.url)):worker]);
  try{
   const result=await new Promise((resolveResult,reject)=>{
    const child=spawn(command,args,{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],signal});let stdout='',stderr='',exceeded=false,timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill();},timeoutMs);
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>8*1024*1024){exceeded=true;child.kill();}});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-12000);});
    child.stdin.on('error',()=>{});child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('close',code=>{clearTimeout(timer);if(signal?.aborted)return reject(signal.reason);if(timedOut||exceeded||code!==0)return reject(error(timedOut?'Project packaging timed out; no success was verified.':exceeded?'The package helper response exceeded its transport budget.':`Project packaging failed (exit ${code}): ${stderr||'no diagnostic output'}`,'PROJECT_PACKAGE_FAILED'));try{resolveResult(JSON.parse(stdout));}catch{reject(error('The package helper did not return a valid verification receipt.','PROJECT_PACKAGE_PROTOCOL'));}});
    child.stdin.end(JSON.stringify({root:folder,files,destination,temporary,archive:destination}));
   });
   if(result.success!==true||result.verified!==true||result.fileCount!==files.length||!Array.isArray(result.entries)||result.entries.length!==files.length)throw error('The archive verification receipt is incomplete.','PROJECT_PACKAGE_PROTOCOL');
   return {...result,verified:verifyExisting,generated:!verifyExisting,integrityChecked:true,includeGenerated,project,file:name,path:destination,savedTo:`projects/${project}/${name}`,skipped,functionalityVerified:false,...(!verifyExisting?{nextTool:{name:'site_package_verify',arguments:{project,file:name,includeGenerated}}}:{}),message:verifyExisting?'Independently opened the existing ZIP and verified every expected member against current project source. Application behavior is a separate check.':'Created the ZIP with an integrity self-check. Run site_package_verify independently before claiming delivery verification.'};
  }finally{await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 }
 return Object.freeze({list,pack,verify:(project,options)=>pack(project,{...options,verifyExisting:true})});
}
