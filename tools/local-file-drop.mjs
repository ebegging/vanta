import path from 'node:path';
import {realpath,stat,open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pickNativeOriginals,assertPickerActive} from './native-picker.mjs';

const run=promisify(execFile);
const MAX_FILES=256,MAX_DESCRIPTOR_BYTES=256*1024,MAX_CANDIDATES=1024;
const MAX_AUTO_FILE_BYTES=64*1024*1024,MAX_AUTO_HASH_BYTES=256*1024*1024;
const failure=(message,status=400)=>Object.assign(Error(message),{status});
const identity=info=>`${info.dev}:${info.ino}`;
const stable=(before,after)=>identity(before)===identity(after)&&before.size===after.size&&before.mtimeNs===after.mtimeNs&&before.ctimeNs===after.ctimeNs&&after.isFile();
const descriptor=item=>({name:item.name,size:item.size,lastModified:item.lastModified,...(item.sha256?{sha256:item.sha256}:{})});

function descriptors(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||!Array.isArray(input.files)||!input.files.length||input.files.length>MAX_FILES)throw failure('Drop between 1 and 256 files, or choose the original folder.');
 if(Buffer.byteLength(JSON.stringify(input.files),'utf8')>MAX_DESCRIPTOR_BYTES)throw failure('The dropped-file description is too large. Drop fewer files or choose the original folder.');
 return input.files.map(value=>{
  if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.name!=='string'||!value.name||value.name==='.'||value.name==='..'||/[\\/\x00-\x1f]/.test(value.name)||value.name.length>255||value.name.includes(':'))throw failure('Each dropped file needs its original filename, without a directory path.');
  if(Object.keys(value).some(key=>!['name','size','lastModified','sha256'].includes(key)))throw failure('Dropped-file descriptions may contain only names, byte sizes, modification times and optional SHA-256 hashes.');
  if(!Number.isSafeInteger(value.size)||value.size<0||!Number.isSafeInteger(value.lastModified)||value.lastModified<0)throw failure('Each dropped file needs a valid byte size and modification time.');
  if(value.sha256!==undefined&&(typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(value.sha256)))throw failure('A dropped-file SHA-256 must contain 64 hexadecimal characters.');
  return {...descriptor(value),...(value.sha256?{sha256:value.sha256.toLowerCase()}:{})};
 });
}
function pathArray(value){
 if(!Array.isArray(value)||value.length>MAX_CANDIDATES||value.some(item=>typeof item!=='string'||!path.isAbsolute(item)||/[\x00-\x1f]/.test(item)))throw failure('The native selection could not provide a complete list of original paths.',409);
 return value;
}
function nativePaths(result){
 let value;try{value=JSON.parse(result.stdout.trim()||'[]');}catch{throw failure('Windows returned an unreadable original-file selection. Choose the originals again.',409);}
 return pathArray(Array.isArray(value)?value:[value]);
}
async function explorerSelection(platform){
 if(platform!=='win32')return [];
 const script=`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); $shell=New-Object -ComObject Shell.Application; $paths=New-Object 'System.Collections.Generic.List[string]'; foreach($window in @($shell.Windows())) { if([IO.Path]::GetFileName([string]$window.FullName) -ine 'explorer.exe'){continue}; foreach($item in @($window.Document.SelectedItems())) { if($item.IsFileSystem -and -not $item.IsFolder) { if($paths.Count -ge ${MAX_CANDIDATES}){throw 'Too many Explorer selections; choose the originals explicitly.'}; $paths.Add([string]$item.Path) } } }; ConvertTo-Json -Compress -InputObject @($paths.ToArray())`;
 return nativePaths(await run('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',script],{windowsHide:true,timeout:5000,maxBuffer:512*1024,encoding:'utf8'}));
}
async function nativePick(files,platform,options={}){
 if(platform!=='win32')throw failure('Confirm the originals with their full paths using Local files. The native picker is available on Windows.',501);
 return await pickNativeOriginals({kind:'files',names:files.length<=16?files.map(item=>item.name):[],...options});
}

export function createLocalFileDrop({registry,platform=process.platform,explorerSelectionImpl,pickImpl}={}){
 if(!registry||typeof registry.list!=='function'||typeof registry.select!=='function')throw new TypeError('An original-file registry is required.');
 const pathKey=value=>platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
 const nameKey=value=>platform==='win32'?value.toLowerCase():value;
 const matches=(file,candidate)=>nameKey(file.name)===nameKey(path.basename(candidate.full))&&BigInt(file.size)===candidate.info.size&&Math.abs(Number(candidate.info.mtimeNs)/1e6-file.lastModified)<=2;
 const needs=(files,message)=>({status:'needs_location',items:[],unresolved:files.map(descriptor),message});
 async function candidates(paths){
  const known=new Map();
  for(const supplied of pathArray(paths)){
   let full,info;try{full=await realpath(supplied);info=await stat(full,{bigint:true});}catch(error){if(['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code))continue;throw error;}
   if(!info.isFile())continue;
   const key=pathKey(full);if(!known.has(key))known.set(key,{full,info});
  }
  return [...known.values()];
 }
 async function current(candidate){
  let full,info;try{full=await realpath(candidate.full);info=await stat(full,{bigint:true});}catch{throw failure('A dropped original moved or changed while it was being checked. Drop it again or choose its current location.',409);}
  if(pathKey(full)!==pathKey(candidate.full)||!stable(candidate.info,info))throw failure('A dropped original changed while it was being checked. Drop it again or choose its current location.',409);
 }
 async function digest(candidate,signal){
  assertPickerActive(signal);
  const handle=await open(candidate.full,'r');
  try{
   const before=await handle.stat({bigint:true});if(!stable(candidate.info,before))throw failure('A dropped original changed before its contents could be verified. Drop it again.',409);
   const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(256*1024);let position=0;
   if(before.size>BigInt(Number.MAX_SAFE_INTEGER))throw failure('This original is too large for exact byte-offset verification.',409);
   const size=Number(before.size);
   while(position<size){assertPickerActive(signal);const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-position),position);if(!bytesRead)throw failure('A dropped original changed while its contents were being verified. Drop it again.',409);hash.update(buffer.subarray(0,bytesRead));position+=bytesRead;}
   if(!stable(before,await handle.stat({bigint:true})))throw failure('A dropped original changed while its contents were being verified. Drop it again.',409);
   await current(candidate);return hash.digest('hex');
  }finally{await handle.close();}
 }
 async function register(files,selected,{signal}={}){
  assertPickerActive(signal);
  // Complete the entire batch before registry.select can persist any selection.
  for(const item of selected)await current(item);
  assertPickerActive(signal);
  const expected=selected.map(item=>({path:item.full,identity:identity(item.info),size:String(item.info.size),mtimeNs:String(item.info.mtimeNs),ctimeNs:String(item.info.ctimeNs)}));
  const result=await registry.select(selected.map(item=>item.full),{expected,signal});
  return {status:'resolved',items:result.items||[],unresolved:[],message:'Original files selected. Vanta will edit these paths in place; no file copies were created.'};
 }
 async function resolve(input){
  const files=descriptors(input);
  if(files.some(file=>!file.sha256||file.size>MAX_AUTO_FILE_BYTES))return needs(files,'Confirm the original file locations to attach these files without making copies.');
  let selectedPaths;
  try{selectedPaths=pathArray(await (explorerSelectionImpl||(()=>explorerSelection(platform)))());}
  catch{return needs(files,'Windows could not identify the complete Explorer selection. Choose the dropped originals to confirm their locations.');}
  const registered=await registry.list();
  const paths=[...new Set([...selectedPaths,...(registered.items||[]).filter(item=>item.kind==='file'&&typeof item.path==='string'&&files.some(file=>nameKey(file.name)===nameKey(path.basename(item.path)))).map(item=>item.path)])];
  if(paths.length>MAX_CANDIDATES)return needs(files,'Too many known original paths match this selection context. Choose the dropped originals explicitly.');
  const available=(await candidates(paths)).filter(item=>files.some(file=>matches(file,item)));
  const physical=new Map();for(const item of available){const key=item.info.ino!==0n?identity(item.info):pathKey(item.full);if(!physical.has(key))physical.set(key,item);}
  if([...physical.values()].reduce((sum,item)=>sum+item.info.size,0n)>BigInt(MAX_AUTO_HASH_BYTES))return needs(files,'Confirm these original locations in the picker; this batch is too large for a quick automatic comparison.');
  const hashes=new Map();
  try{for(const [key,item] of physical)hashes.set(key,await digest(item));}
  catch(error){return needs(files,error.message+' Choose the current originals explicitly.');}
  const chosen=[];
  for(const file of files){
   const matching=available.filter(item=>matches(file,item)&&hashes.get(item.info.ino!==0n?identity(item.info):pathKey(item.full))===file.sha256);
   const distinct=new Map(matching.map(item=>[item.info.ino!==0n?identity(item.info):pathKey(item.full),item]));
   if(distinct.size!==1)return needs(files,distinct.size?'More than one original has the same dropped contents. Choose the intended original locations.':'The dropped original location is not verified. Choose the matching originals; Vanta will not create replacement copies.');
   const candidate=distinct.values().next().value;
   if(chosen.some(item=>pathKey(item.full)===pathKey(candidate.full)))return needs(files,'Multiple dropped files have the same description. Confirm each original location instead of assuming they are one file.');
   chosen.push(candidate);
  }
  try{for(const item of chosen)await current(item);}catch(error){if([404,409].includes(error.status))return needs(files,error.message);throw error;}
  // Equal contents do not prove which physical original the browser dropped.
  // Show exact locations for explicit confirmation before registering anything.
  return {status:'needs_confirmation',items:[],candidates:chosen.map(item=>({path:item.full,name:path.basename(item.full)})),unresolved:files.map(descriptor),message:'These locations match the dropped contents. Confirm the exact originals you want Vanta to edit; no files are attached or copied yet.'};
 }
 async function verifySelection(files,paths,options={}){
  assertPickerActive(options.signal);
  const available=await candidates(paths),choices=[],hashes=new Map();
  if(available.length!==files.length||paths.length!==available.length)throw failure('Select exactly the dropped original files. The picker selection did not match; no files were attached.',409);
  for(const file of files){
   const matching=[];
   for(const [index,item] of available.entries()){
    if(!matches(file,item))continue;
    if(file.sha256){const key=pathKey(item.full);if(!hashes.has(key))hashes.set(key,await digest(item,options.signal));if(hashes.get(key)!==file.sha256)continue;}
    matching.push(index);
   }
   choices.push(matching);
  }
  // The user explicitly selected every path. Match the complete multiset rather
  // than collapsing two separate originals with identical names and contents.
  const assigned=new Map();
  function assign(fileIndex,visited){for(const candidateIndex of choices[fileIndex]){if(visited.has(candidateIndex))continue;visited.add(candidateIndex);if(!assigned.has(candidateIndex)||assign(assigned.get(candidateIndex),visited)){assigned.set(candidateIndex,fileIndex);return true;}}return false;}
  for(let index=0;index<files.length;index++)if(!assign(index,new Set()))throw failure('The selected originals do not match all dropped filenames, sizes, modification times and available content hashes. Choose the actual dropped originals; no files were attached.',409);
  const chosen=files.map((_,index)=>available[[...assigned].find(([,fileIndex])=>fileIndex===index)[0]]);
  return await register(files,chosen,options);
 }
 async function confirm(input){
  const files=descriptors(input),paths=pathArray(input.paths);
  if(!paths.length)throw failure('Confirm the exact original paths or choose the dropped originals.');
  return await verifySelection(files,paths);
 }
 async function pick(input,options={}){
  assertPickerActive(options.signal);
  const files=descriptors(input),paths=pathArray(await (pickImpl||((values,opts)=>nativePick(values,platform,opts)))(files,options));
  assertPickerActive(options.signal);
  if(!paths.length)return {status:'cancelled',cancelled:true,items:[],unresolved:files.map(descriptor),message:'Original selection cancelled. No files were copied or attached.'};
  return await verifySelection(files,paths,options);
 }
 return Object.freeze({resolve,confirm,pick});
}
