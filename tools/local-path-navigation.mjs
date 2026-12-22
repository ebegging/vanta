import * as fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

const HEADER_BYTES=65536;
const flags={scope:'local_computer',written:false,patched:false};
const fault=(message,code,extra={})=>Object.assign(Error(message),{code,...extra});
const key=value=>process.platform==='win32'?value.toLowerCase():value;
const version=info=>[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs,info.mode].map(String).join(':');
const template=name=>/^\.env(?:\.[\w-]+)*\.(?:example|sample|template)$/i.test(name);
const protectedPart=name=>!template(name)&&(/^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials?(?:\..*)?|secrets?(?:\..*)?)$/i.test(name)||/\.(?:pem|pfx|p12|key|keystore|jks)$/i.test(name)||['.git','.ssh','.aws','.azure','.gnupg'].includes(name.toLowerCase()));

function absolutePath(value){
 if(typeof value!=='string'||!value||/[\x00-\x1f\x7f]/.test(value))throw fault('Provide an explicit absolute filesystem path without control characters.','LOCAL_FS_PATH_INVALID');
 const windows=value.replaceAll('/','\\');
 if(/^(?:\\\\[?.]\\|\\\?\?\\)/.test(windows))throw fault('Windows device paths are not ordinary local files or folders.','LOCAL_FS_PATH_INVALID');
 if(!path.isAbsolute(value)||process.platform==='win32'&&!/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+(?:\\|$))/i.test(windows))throw fault('Use an absolute path, including its drive or UNC share; relative paths need an explicit parent folder.','LOCAL_FS_PATH_INVALID');
 const parsed=path.parse(value),parts=value.slice(parsed.root.length).split(/[\\/]/).filter(Boolean);
 if(process.platform==='win32'&&windows.replace(/^[a-z]:/i,'').includes(':')||parts.some(part=>part.includes(':')||process.platform==='win32'&&part!=='.'&&part!=='..'&&(/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))))throw fault('Device names, alternate data streams, and ambiguous Windows filenames are not supported.','LOCAL_FS_PATH_INVALID');
 if(value.split(/[\\/]/).filter(Boolean).some(protectedPart))throw fault('Credential and private-key paths require selecting that exact original file explicitly. No file content was returned.','LOCAL_FS_PROTECTED_PATH');
 return path.resolve(value);
}

function classify(bytes,size){
 const begins=hex=>bytes.subarray(0,hex.length/2).equals(Buffer.from(hex,'hex'));
 const base={format:'binary',encoding:null,textCompatible:false,classificationScope:'header_sample',headerSampleBytes:bytes.length,completeFileSample:BigInt(bytes.length)===size};
 for(const [format,magics] of [['zip',['504b0304','504b0506','504b0708']],['pdf',['255044462d']],['png',['89504e470d0a1a0a']],['jpeg',['ffd8ff']],['gzip',['1f8b']],['7z',['377abcaf271c']],['rar',['526172211a07']],['windows-executable-candidate',['4d5a']],['elf',['7f454c46']]])if(magics.some(begins))return {...base,format};
 if(/^GIF8[79]a$/.test(bytes.subarray(0,6).toString('ascii')))return {...base,format:'gif'};
 for(const [encoding,magic] of [['utf-32be','0000feff'],['utf-32le','fffe0000'],['utf-16le','fffe'],['utf-16be','feff']])if(begins(magic))return {...base,format:'text',encoding};
 if(bytes.some(value=>value<9||value>13&&value<32))return base;
 try{new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:BigInt(bytes.length)<size});return {...base,format:'text',encoding:begins('efbbbf')?'utf-8-bom':'utf-8',textCompatible:true};}
 catch{return {...base,encoding:'unknown'};}
}

function textView(content,args){
 const ranged=args.start!==undefined||args.count!==undefined,start=args.start??1,count=args.count;
 let totalLines=0,from=null,to=null,returnedLines=0;
 for(let offset=0;offset<content.length;){const newline=content.indexOf('\n',offset),end=newline<0?content.length:newline+1;totalLines++;if(totalLines>=start&&(count===undefined||totalLines-start<count)){from??=offset;to=end;returnedLines++;}offset=end;}
 if(!ranged)return {content,totalLines,complete:true,truncated:false,hasMore:false,nextStart:null};
 const selected=from===null?'':content.slice(from,to),end=returnedLines?start+returnedLines-1:null,hasMore=end!==null&&end<totalLines,complete=start===1&&!hasMore,nextStart=hasMore?end+1:null;
 return {content:selected,totalLines,complete,truncated:false,hasMore,nextStart,range:{start,count:returnedLines,end,totalLines,complete,hasMore,nextStart}};
}

export const LOCAL_PATH_TOOLS=[
 {type:'function',function:{name:'local_fs_list',description:'Browse an existing absolute folder anywhere on this computer without attaching it or making copies. Returns canonical absolute child paths and parentPath; use these exact paths to navigate. Missing folders return exists:false and nearestExistingDirectory. This tool never writes, creates, or attaches files.',parameters:{type:'object',required:['path'],properties:{path:{type:'string',description:'Explicit absolute folder path, including drive or UNC share. Trailing separators and parent navigation are accepted.'}}}}},
 {type:'function',function:{name:'local_fs_open',description:'Inspect an explicit absolute local path without attaching it. Folders return their inventory; UTF-8 files return actual text and a hash; binaries and archives return format metadata only. Optional start/count return complete text lines. No file-size ceiling, writes, extraction, or attachment changes. Use selected-original tools for tracked edits.',parameters:{type:'object',required:['path'],properties:{path:{type:'string',description:'Exact absolute path, preferably from local_fs_list.'},start:{type:'integer',minimum:1,description:'Optional first text line, one-based.'},count:{type:'integer',minimum:1,description:'Optional number of complete text lines.'}}}}}
];

export function createLocalPathNavigation({fsImpl={}}={}){
 const io={...fs,...fsImpl};
 const check=signal=>signal?.throwIfAborted();
 const parentOf=full=>path.dirname(full)===full?null:path.dirname(full);
 async function resolve(requested,signal){
  check(signal);const canonical=absolutePath(await io.realpath(requested));check(signal);
  const info=await io.stat(canonical,{bigint:true});check(signal);
  return {requested,canonical,info};
 }
 async function unchanged(target,signal){
  check(signal);
  try{const after=await resolve(target.requested,signal);if(key(after.canonical)===key(target.canonical)&&version(after.info)===version(target.info))return;}
  catch(error){check(signal);if(error.code==='LOCAL_FS_PROTECTED_PATH')throw error;if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}
  throw fault('The path changed during observation. No stale inventory or content was returned; inspect its current path again.','LOCAL_FS_CHANGED');
 }
 function identity(target){return {...flags,path:target.canonical,canonicalPath:target.canonical,requestedPath:target.requested,parentPath:parentOf(target.canonical),exists:true,fileVersion:version(target.info)};}
 async function inventory(target,signal){
  const entries=[],entryErrors=[];let excludedEntries=0;
  const observed=await io.readdir(target.canonical,{withFileTypes:true});
  for(const entry of observed){
   check(signal);if(protectedPart(entry.name)){excludedEntries++;continue;}
   const requested=path.join(target.canonical,entry.name);
   try{const child=await resolve(requested,signal);entries.push({name:entry.name,path:child.canonical,...(key(requested)!==key(child.canonical)?{requestedPath:requested}:{}),kind:child.info.isDirectory()?'folder':child.info.isFile()?'file':'other'});}
   catch(error){check(signal);if(error.code==='LOCAL_FS_PROTECTED_PATH'){excludedEntries++;continue;}entryErrors.push({path:requested,code:error.code||'LOCAL_FS_IO',message:String(error.message)});}
  }
  check(signal);
  // Windows can delay directory timestamp updates. Compare its actual names and
  // types as well as identity, so a concurrent create/rename cannot pass as the
  // old inventory merely because its directory stat has not caught up yet.
  const fingerprint=items=>JSON.stringify(items.map(item=>[item.name,item.isDirectory(),item.isFile(),item.isSymbolicLink()]).sort((a,b)=>a[0].localeCompare(b[0])));
  if(fingerprint(observed)!==fingerprint(await io.readdir(target.canonical,{withFileTypes:true})))throw fault('The directory entries changed during observation. No stale inventory was returned; list the folder again.','LOCAL_FS_CHANGED');
  await unchanged(target,signal);entries.sort((a,b)=>Number(b.kind==='folder')-Number(a.kind==='folder')||a.name.localeCompare(b.name));
  return {...identity(target),success:true,status:'listed',resultType:'directory_inventory',actualKind:'folder',read:false,contentAvailable:false,content:null,metadataOnly:true,inventoryOnly:true,entries,truncated:false,excludedEntries,entryErrors,complete:entryErrors.length===0};
 }
 async function missing(requested,error,signal){
  let current=parentOf(requested),nearestExistingDirectory=null;
  while(current){
   check(signal);
   let target;try{target=await resolve(current,signal);}catch(problem){check(signal);if(!['ENOENT','ENOTDIR'].includes(problem.code))throw problem;}
   if(target?.info.isDirectory()){nearestExistingDirectory=await inventory(target,signal);break;}
   current=parentOf(current);
  }
  check(signal);
  try{await resolve(requested,signal);throw fault('The previously missing path appeared during observation. Inspect it again.','LOCAL_FS_CHANGED');}
  catch(problem){check(signal);if(!['ENOENT','ENOTDIR'].includes(problem.code))throw problem;}
  return {...flags,success:true,status:'missing',resultType:'missing',requestedPath:requested,path:requested,canonicalPath:null,parentPath:parentOf(requested),exists:false,actualKind:'missing',read:false,contentAvailable:false,content:null,metadataOnly:true,osCode:error.code,nearestExistingDirectory,message:'This exact path does not exist. Use the absolute paths in nearestExistingDirectory; no file or folder was created.'};
 }
 async function opened(target,args,signal){
  const handle=await io.open(target.canonical,'r');
  try{
   check(signal);const initial=await handle.stat({bigint:true});
   if(version(initial)!==version(target.info)||!initial.isFile())throw fault('The file changed while it was being opened.','LOCAL_FS_CHANGED');
   const sample=Buffer.alloc(Number(initial.size<BigInt(HEADER_BYTES)?initial.size:BigInt(HEADER_BYTES))),sampleRead=await handle.read(sample,0,sample.length,0);
   check(signal);let format=classify(sample.subarray(0,sampleRead.bytesRead),initial.size),view=null,digest=null;
   if(format.textCompatible){
    const bytes=await handle.readFile({signal});check(signal);
    let content;try{if(!bytes.some(value=>value<9||value>13&&value<32))content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch(error){if(!(error instanceof TypeError))throw error;}
    if(content!==undefined){view=textView(content,args);digest=createHash('sha256').update(bytes).digest('hex');format={...format,classificationScope:'complete_file',completeFileSample:true};}
    else format={...format,format:'binary',encoding:'unknown',textCompatible:false,classificationScope:'complete_file',completeFileSample:true};
   }
   if(version(await handle.stat({bigint:true}))!==version(initial))throw fault('The file changed while it was being read. No stale content was returned.','LOCAL_FS_CHANGED');
   await unchanged(target,signal);
   const result={...identity(target),success:true,status:view?'read':'inspected',resultType:view?'text':'file_metadata',actualKind:'file',bytes:Number(initial.size),...format,read:Boolean(view),contentAvailable:Boolean(view),metadataOnly:!view,inventoryOnly:false,content:null};
   if(view)return {...result,...view,sha256:digest,fullFileSha256:digest,returnedBytes:Buffer.byteLength(view.content,'utf8')};
   return {...result,message:'This is format metadata, not decoded file content. No archive members were extracted and no file was changed.'};
  }finally{await handle.close();}
 }
 async function execute(call,{signal}={}){
  check(signal);let requested;
  try{
   const name=call?.function?.name;
   if(!LOCAL_PATH_TOOLS.some(tool=>tool.function.name===name))throw fault('Unknown read-only local filesystem tool.','LOCAL_FS_TOOL_INVALID');
   const supplied=call.function.arguments??{};let args;try{args=typeof supplied==='string'?JSON.parse(supplied):supplied;}catch{throw fault('Tool arguments must contain valid JSON.','LOCAL_FS_INPUT_INVALID');}
   if(!args||typeof args!=='object'||Array.isArray(args))throw fault('Tool arguments must be an object.','LOCAL_FS_INPUT_INVALID');
   for(const field of ['start','count'])if(args[field]!==undefined&&(!Number.isSafeInteger(args[field])||args[field]<1))throw fault('Text start and count must be positive whole line numbers.','LOCAL_FS_INPUT_INVALID');
   requested=absolutePath(args.path);
   let target;try{target=await resolve(requested,signal);}catch(error){check(signal);if(['ENOENT','ENOTDIR'].includes(error.code))return await missing(requested,error,signal);throw error;}
   if(target.info.isDirectory())return await inventory(target,signal);
   if(name==='local_fs_list'){await unchanged(target,signal);return {...identity(target),success:false,recoverable:true,status:'needs_context',code:'LOCAL_FS_KIND_MISMATCH',resultType:'file_metadata',actualKind:target.info.isFile()?'file':'other',read:false,contentAvailable:false,content:null,metadataOnly:true,nextTool:{name:'local_fs_open',arguments:{path:target.canonical}},message:'This path is a file, not a folder. Use local_fs_open with the returned exact path.'};}
   if(!target.info.isFile()){await unchanged(target,signal);return {...identity(target),success:true,status:'inspected',resultType:'file_metadata',actualKind:'other',read:false,contentAvailable:false,content:null,metadataOnly:true,message:'This path is not a regular file or folder; its contents were not opened.'};}
   return await opened(target,args,signal);
  }catch(error){check(signal);return {...flags,success:false,recoverable:true,status:'needs_context',code:String(error.code||'LOCAL_FS_IO'),...(error.code&&!String(error.code).startsWith('LOCAL_FS_')?{osCode:error.code}:{}),...(requested?{path:requested}:{}),read:false,contentAvailable:false,content:null,message:String(error.message),error:String(error.message)};}
 }
 return Object.freeze({execute});
}
