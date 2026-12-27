import {readFile,writeFile,mkdir,rename,link,unlink,realpath,stat,lstat,readdir,open} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pickNativeOriginals,assertPickerActive} from './native-picker.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const failure=(message,status=400)=>Object.assign(Error(message),{status});
const identity=info=>`${info.dev}:${info.ino}`;
const template=name=>/^\.env(?:\.[\w-]+)*\.(?:example|sample|template)$/i.test(name);
function protectedPart(name){return !template(name)&&(/^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials?(?:\..*)?|secrets?(?:\..*)?)$/i.test(name)||/\.(?:pem|pfx|p12|key|keystore|jks)$/i.test(name)||['.git','.ssh','.aws','.azure','.gnupg'].includes(name.toLowerCase()));}
function text(bytes){
 if(bytes.includes(0))throw Object.assign(failure('This original is binary or UTF-16, not UTF-8 text. No file was changed. Use local_file_inspect for its format and local_file_archive_list for ZIP/APK entry metadata.'),{code:'LOCAL_FILE_TEXT_FORMAT',reason:'binary_or_utf16'});
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Object.assign(failure('This original is not valid UTF-8 text. No file was changed. Use local_file_inspect for its format.'),{code:'LOCAL_FILE_TEXT_FORMAT',reason:'invalid_utf8'});}
}
function readOptions(options={}){
 if(!options||typeof options!=='object'||Array.isArray(options))throw failure('Original read options must be an object.');
 const ranged=Object.hasOwn(options,'start')||Object.hasOwn(options,'count');
 for(const key of ['start','count'])if(Object.hasOwn(options,key)&&(!Number.isSafeInteger(options[key])||options[key]<1))throw failure('Original read '+key+' must be a positive integer.');
 return {ranged,start:options.start??1,count:options.count};
}
function originalTextView(content,options){
 let totalLines=0,from=null,to=null,returnedLines=0;
 for(let offset=0;offset<content.length;){
  const newline=content.indexOf('\n',offset),end=newline<0?content.length:newline+1;
  totalLines++;
  if(totalLines>=options.start&&(options.count===undefined||totalLines-options.start<options.count)){
   if(from===null)from=offset;to=end;returnedLines++;
  }
  offset=end;
 }
 if(!options.ranged)return {content,totalLines,complete:true,truncated:false,hasMore:false,nextStart:null};
 const selected=from===null?'':content.slice(from,to),end=returnedLines?options.start+returnedLines-1:null,hasMore=end!==null&&end<totalLines,complete=options.start===1&&!hasMore;
 return {content:selected,totalLines,complete,truncated:false,hasMore,nextStart:hasMore?end+1:null,range:{start:options.start,count:returnedLines,end,totalLines,complete,hasMore,nextStart:hasMore?end+1:null}};
}
function relativeParts(value){
 if(typeof value!=='string'||/[\x00-\x1f]/.test(value)||path.isAbsolute(value)||path.win32.isAbsolute(value))throw failure('Use a relative path inside the selected original folder.');
 // A trailing separator denotes a folder; it is not an empty child component.
 // Validate before trimming so rooted paths cannot become relative paths.
 value=value.replace(/[\\/]+$/,'');
 if(value===''||value==='.')return [];
 const parts=value.split(/[\\/]/);
 if(parts.some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw failure('The relative path must stay inside the selected original folder.');
 if(process.platform==='win32'&&parts.some(part=>/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw failure('This filename is not supported by Windows.');
 return parts;
}
async function nativePick(kind,platform,options={}){
 if(platform!=='win32')throw failure('The native file picker is available on Windows. Enter an absolute local path instead.',501);
 return await pickNativeOriginals({kind,...options});
}
async function nativeReveal(full,kind,platform){
 if(platform!=='win32')throw failure('File Explorer is available on Windows.',501);
 // Only explorer.exe is executed. The selected file is a literal argument.
 const args=kind==='file'?['/select,',full]:[full];
 await new Promise((resolve,reject)=>{const child=spawn('explorer.exe',args,{shell:false,windowsHide:false,stdio:'ignore'});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
}

export function createLocalFiles({home,platform=process.platform,pickImpl,revealImpl}={}){
 if(!home||!path.isAbsolute(home))throw failure('A local Vanta home is required.');
 const registry=path.join(home,'data/local-files.json'),key=value=>platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
 const within=(base,target)=>key(target)===key(base)||key(target).startsWith(key(base)+path.sep);
 let items=[],loaded=false,loading=null,queue=Promise.resolve();
 const publicItem=item=>({id:item.id,name:item.name,path:item.path,kind:item.kind});
 async function load(){
  if(loaded)return;if(loading)return await loading;
  loading=(async()=>{try{const data=JSON.parse(await readFile(registry,'utf8'));if(data.schema!==1||!Array.isArray(data.items))throw Error('Invalid original-file registry.');items=data.items.filter(item=>typeof item.id==='string'&&/^local-[a-f0-9]{24}$/.test(item.id)&&typeof item.path==='string'&&path.isAbsolute(item.path)&&['file','folder'].includes(item.kind)&&typeof item.identity==='string');}catch(error){if(error.code!=='ENOENT')throw error;}loaded=true;})();
  try{await loading;}finally{loading=null;}
 }
 const serial=operation=>{const result=queue.then(operation);queue=result.catch(()=>{});return result;};
 async function save(signal){assertPickerActive(signal);await mkdir(path.dirname(registry),{recursive:true});assertPickerActive(signal);const temporary=registry+'.'+randomUUID()+'.tmp';try{await writeFile(temporary,JSON.stringify({schema:1,items},null,2),{signal});assertPickerActive(signal);await rename(temporary,registry);}finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}}
 async function canonical(value){
  if(typeof value!=='string'||!value.trim()||/[\x00-\x1f]/.test(value)||!path.isAbsolute(value))throw failure('Choose an existing absolute local file or folder path.');
  let full,info;try{full=await realpath(path.resolve(value));info=await stat(full,{bigint:true});}catch(error){throw failure('The chosen original file or folder is unavailable: '+value,404);}
  if(!info.isFile()&&!info.isDirectory())throw failure('Choose a regular local file or folder.');
  return {full,info};
 }
 async function select(paths,{expected,signal}={}){
  assertPickerActive(signal);
  if(!Array.isArray(paths))throw failure('Provide local file or folder paths.');
  if(paths.length===0)return {cancelled:true,items:[]};
  if(expected!==undefined&&(!Array.isArray(expected)||expected.length!==paths.length||expected.some(item=>!item||typeof item!=='object'||typeof item.path!=='string'||!path.isAbsolute(item.path)||typeof item.identity!=='string'||!/^\d+:\d+$/.test(item.identity)||typeof item.size!=='string'||!/^\d+$/.test(item.size)||typeof item.mtimeNs!=='string'||! /^-?\d+$/.test(item.mtimeNs)||typeof item.ctimeNs!=='string'||! /^-?\d+$/.test(item.ctimeNs))))throw failure('Original selection verification is incomplete. Drop the files again.');
  await load();assertPickerActive(signal);const candidates=expected===undefined?await Promise.all(paths.map(canonical)):null;
  return await serial(async()=>{
   assertPickerActive(signal);
   const verified=candidates||await Promise.all(paths.map(canonical));
   assertPickerActive(signal);
   if(expected)for(const [index,{full,info}] of verified.entries()){
    const proof=expected[index];
    if(key(full)!==key(proof.path)||identity(info)!==proof.identity||String(info.size)!==proof.size||String(info.mtimeNs)!==proof.mtimeNs||String(info.ctimeNs)!==proof.ctimeNs||!info.isFile())throw failure('A dropped original changed before it could be selected. Drop the current originals again; no files were attached.',409);
   }
   const before=items.map(item=>({...item}));try{const selected=[];for(const {full,info} of verified){
   let item=items.find(item=>key(item.path)===key(full)||info.ino!==0n&&item.identity===identity(info));
   if(item){item.path=full;item.name=path.basename(full)||full;item.kind=info.isDirectory()?'folder':'file';item.identity=identity(info);}
   else{item={id:'local-'+sha(key(full)+'\0'+identity(info)).slice(0,24),name:path.basename(full)||full,path:full,kind:info.isDirectory()?'folder':'file',identity:identity(info),selectedAt:new Date().toISOString()};items.push(item);}
   if(!selected.some(candidate=>candidate.id===item.id))selected.push(item);
  }await save(signal);return {cancelled:false,items:selected.map(publicItem)};}catch(error){items=before;if(signal?.aborted)assertPickerActive(signal);throw error;}});
 }
 async function get(ids){
  await load();if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw failure('Choose registered original files or folders.');
  return [...new Set(ids)].map(id=>{const item=items.find(item=>item.id===id);if(!item)throw failure('This original selection is no longer registered. Choose it again.',404);return publicItem(item);});
 }
 async function resolve(id,relative='',{forWrite=false,directory=false}={}){
  await load();const item=items.find(item=>item.id===id);if(!item)throw failure('Choose this original file or folder again.',404);
  let base;try{base=await canonical(item.path);}catch{throw failure('The selected original was moved or deleted. Choose it again; no replacement copy was created.',409);}
  if(key(base.full)!==key(item.path)||identity(base.info)!==item.identity||(item.kind==='file')!==base.info.isFile())throw failure('The selected original changed identity. Choose it again; no replacement copy was created.',409);
  if(item.kind==='file'){
   if(relative!==''&&relative!=='.'&&key(relative)!==key(item.path)&&relative!==item.name)throw failure('This selection authorizes only the chosen original file.');
   if(directory)throw failure('The selected original is a file, not a folder.');
   return {selection:publicItem(item),selectionId:item.id,full:base.full,path:base.full,kind:'file',relative:item.name};
  }
  const parts=relativeParts(relative),folderPath=/[\\/]$/.test(relative);
  if(parts.some(protectedPart))throw Object.assign(failure('Credential and private-key files require selecting that exact original file explicitly. No file was read or changed.',403),{code:'LOCAL_CREDENTIAL_SELECTION_REQUIRED',selectionId:id,selectionVersion:identity(base.info),file:parts.join('/'),retryable:false,requiredAction:'select_exact_original'});
  let current=base.full,missing=false;
  for(const [index,part] of parts.entries()){
   const next=path.join(current,part);let info=null;
   if(!missing)info=await lstat(next).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   if(info){
    current=await realpath(next);if(!within(base.full,current))throw failure('A link leaves the selected original folder.');
    if(index<parts.length-1){
     const currentInfo=await stat(current);
     if(currentInfo.isFile()){
      const requestedSuffix=parts.slice(index+1).join('/'),ancestorFile=parts.slice(0,index+1).join('/'),canonicalFile=path.relative(base.full,current).replaceAll(path.sep,'/');
      throw Object.assign(failure('An existing file occurs before the end of this original path. Files cannot contain filesystem child paths.'),{code:'LOCAL_FILE_PATH_ANCESTOR',selectionId:id,file:parts.join('/'),path:path.join(current,...parts.slice(index+1)),ancestor:{file:ancestorFile,canonicalFile,path:current,kind:'file'},requestedSuffix});
     }
     if(!currentInfo.isDirectory())throw failure('An original path component is not a regular folder.');
    }
   }
   else{if(!forWrite)throw failure('The original path does not exist inside the selected folder. List its files before retrying.',404);missing=true;current=next;}
  }
  if(!within(base.full,current))throw failure('The path leaves the selected original folder.');
  const info=await stat(current).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if((directory||folderPath)&&info&&!info.isDirectory())throw Object.assign(failure('The original path is a file, not a folder.'),{code:'LOCAL_FILE_KIND_MISMATCH',actualKind:'file',expectedKind:'folder',selectionId:id,path:current,file:path.relative(base.full,current).replaceAll(path.sep,'/')});
  if(!directory&&info?.isDirectory())throw Object.assign(failure('The original path is a folder, not a file.'),{code:'LOCAL_FILE_KIND_MISMATCH',actualKind:'folder',expectedKind:'file',selectionId:id,path:current,file:path.relative(base.full,current).replaceAll(path.sep,'/')});
  if(!directory&&folderPath&&!info)throw Object.assign(failure('A path ending in a separator refers to a folder. Choose a filename before writing. No file was changed.'),{code:'LOCAL_FILE_DIRECTORY_PATH',selectionId:id,path:current,file:path.relative(base.full,current).replaceAll(path.sep,'/')});
  return {selection:publicItem(item),selectionId:item.id,full:current,path:current,kind:directory?'folder':'file',relative:path.relative(base.full,current).replaceAll(path.sep,'/')};
 }
 async function read(id,relative='',options={}){
  const range=readOptions(options),target=await resolve(id,relative),bytes=await readFile(target.full),view=originalTextView(text(bytes),range),digest=sha(bytes);
  return {success:true,selectionId:id,file:target.relative,path:target.full,savedTo:target.full,original:true,...view,bytes:bytes.length,returnedBytes:Buffer.byteLength(view.content,'utf8'),sha256:digest,fullFileSha256:digest};
 }
 async function write(id,relative,content,{expectedSha256}={}){
  if(typeof content!=='string'||content.includes('\0'))throw failure('Original text-file content must be UTF-8 text without NUL bytes.');
  return await serial(async()=>{
   const target=await resolve(id,relative,{forWrite:true}),old=await readFile(target.full).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   if(old)text(old);
   const conflict=()=>({success:false,recoverable:true,status:'needs_context',written:false,selectionId:id,file:target.relative,path:target.full,original:true,message:'The original changed after it was read. Read its current content and retry with its current sha256.'});
   if(expectedSha256!==undefined&&(expectedSha256===null?old!==null:!old||sha(old)!==expectedSha256))return conflict();
   let bytes=Buffer.from(content,'utf8');if(old?.subarray(0,3).equals(Buffer.from([239,187,191]))&&!bytes.subarray(0,3).equals(Buffer.from([239,187,191])))bytes=Buffer.concat([Buffer.from([239,187,191]),bytes]);
   await mkdir(path.dirname(target.full),{recursive:true});
   // Revalidate after making directories, before replacing the actual original.
   const confirmed=await resolve(id,relative,{forWrite:true});if(key(confirmed.full)!==key(target.full))throw failure('The original path changed before saving. No file was written.',409);
   const latest=await readFile(target.full).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   if(old===null?latest!==null:latest===null||sha(latest)!==sha(old))return conflict();
   const info=await stat(target.full).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   if(old!==null&&info?.nlink>1){const handle=await open(target.full,'r+');try{await handle.writeFile(bytes);await handle.truncate(bytes.length);await handle.sync();}finally{await handle.close();}}
   else{const temporary=target.full+'.vanta-'+randomUUID()+'.tmp';try{await writeFile(temporary,bytes,{flag:'wx',mode:info?.mode});if(old===null){try{await link(temporary,target.full);}catch(error){if(error.code==='EEXIST')return conflict();throw error;}}else await rename(temporary,target.full);}finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}}
   const item=items.find(item=>item.id===id);if(item.kind==='file'){item.identity=identity(await stat(target.full,{bigint:true}));await save();}
   return {success:true,written:true,selectionId:id,file:target.relative,path:target.full,savedTo:target.full,original:true,bytes:bytes.length,sha256:sha(bytes)};
  });
 }
 async function patch(id,relative,search,replacement,options={}){
  if(typeof search!=='string'||!search||typeof replacement!=='string')throw failure('A non-empty exact search and replacement text are required.');
  const current=await read(id,relative),matches=current.content.split(search).length-1;
  if(matches!==1)return {success:false,recoverable:true,status:'needs_context',written:false,patched:false,selectionId:id,file:current.file,path:current.path,original:true,message:matches?'The search is ambiguous in the current original. Read a unique exact excerpt before retrying.':'The search was not found in the current original. Read the current content before retrying.',excerpt:current.content.slice(0,12000),sha256:current.sha256};
  const result=await write(id,relative,current.content.replace(search,replacement),{expectedSha256:options.expectedSha256??current.sha256});
  return {...result,patched:result.success===true};
 }
 async function files(id,relative=''){
  const selected=(await get([id]))[0];
  if(selected.kind==='file'){const target=await resolve(id,relative);return {success:true,selectionId:id,path:target.full,original:true,entries:[{name:selected.name,path:'',kind:'file'}]};}
  let target;
  try{target=await resolve(id,relative,{directory:true});}
  catch(error){
   if(error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='file')return {success:false,recoverable:true,status:'needs_context',code:error.code,exists:true,selectionId:id,path:error.path,relative:error.file,file:error.file,original:true,actualKind:'file',expectedKind:'folder',entries:[],nextTool:{name:'local_file_inspect',arguments:{id,file:error.file}},message:'This exact original path is a file, not a folder. No directory was listed and no file was changed.',guidance:'Use local_file_inspect with the exact nextTool.arguments to identify this file. ZIP/APK members are virtual archive entries; use local_file_archive_list for archive inventory.'};
   if(error.status!==404)throw error;
   // Resolve a missing child without creating it. Ancestor lookup goes through
   // the same selection and symlink boundaries as ordinary reads.
   const missing=await resolve(id,relative,{directory:true,forWrite:true});
   let ancestor=relativeParts(relative).slice(0,-1),nearest;
   for(;;){try{nearest=await resolve(id,ancestor.join('/'),{directory:true});break;}catch(problem){if(problem.status!==404||!ancestor.length)throw problem;ancestor.pop();}}
   const listing=await files(id,nearest.relative);
   return {success:false,recoverable:true,status:'needs_context',code:'LOCAL_DIRECTORY_MISSING',exists:false,selectionId:id,path:missing.full,relative:missing.relative,original:true,entries:[],nearestExistingDirectory:{path:listing.path,relative:listing.relative,entries:listing.entries},nextTool:{name:'local_file_list',arguments:{id,file:listing.relative}},message:'This directory does not exist in the selected original folder. No folder was created. APK/ZIP members are archive entries, not extracted filesystem folders.',guidance:'Use the actual paths in nearestExistingDirectory.entries. To inspect entries such as assets/ inside an APK or ZIP, use local_file_archive_list with the archive file and prefix; do not retry the same missing directory.'};
  }
  const entries=await readdir(target.full,{withFileTypes:true}),result=[];
  for(const entry of entries){if(protectedPart(entry.name))continue;const rel=target.relative?target.relative+'/'+entry.name:entry.name;try{const full=await realpath(path.join(target.full,entry.name));if(!within(selected.path,full))continue;const info=await stat(full);if(info.isFile()||info.isDirectory())result.push({name:entry.name,path:rel,kind:info.isDirectory()?'folder':'file'});}catch{}}
  return {success:true,selectionId:id,path:target.full,relative:target.relative,original:true,entries:result.sort((a,b)=>Number(b.kind==='folder')-Number(a.kind==='folder')||a.name.localeCompare(b.name))};
 }
 async function revealPath(full){const target=await canonical(full),kind=target.info.isDirectory()?'folder':'file';await (revealImpl||((full,kind)=>nativeReveal(full,kind,platform)))(target.full,kind);return {opened:true,path:target.full,kind};}
 return {list:async()=>{await load();return {items:items.map(publicItem)};},select,pick:async(kind,options={})=>{if(!['files','folder'].includes(kind))throw failure('Choose files or a folder.');assertPickerActive(options.signal);const picked=await (pickImpl||((kind,opts)=>nativePick(kind,platform,opts)))(kind,options);assertPickerActive(options.signal);return !picked?.length?{cancelled:true,items:[]}:await select(picked,{signal:options.signal});},get,resolve,read,write,patch,files,reveal:async(id,relative='')=>{const item=(await get([id]))[0],target=await resolve(id,relative,{directory:item.kind==='folder'&&!relative});return await revealPath(target.full);},revealPath};
}
