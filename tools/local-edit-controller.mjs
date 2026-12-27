import {readFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ANDROID_PROJECT_TOOL,createAndroidProjectTool} from './local-android-project.mjs';
import {DATA_IMPORT_TOOL,createDataImportTool} from './local-data-import.mjs';

const properties={id:{type:'string',description:'ID of an original file or folder selected in this chat.'},file:{type:'string',description:'Exact relative filesystem path returned by local_file_list inside the selected folder. Omit for an individually selected file. For a selected root folder use file=""; child paths begin inside that root, so do not repeat the selected folder name or paste its absolute path here. An archive is a file: never use archive.apk/assets/item as a filesystem path; use local_file_archive_list with file="archive.apk" and prefix="assets/item".'}};
const expected={type:['string','null'],description:'Current sha256 returned by local_file_open for actual UTF-8 text. Use null only for a new file reported as exists:false inside a selected folder.'};
export const LOCAL_EDIT_TOOLS=[
 ['local_file_list','List the original selected folder without importing or copying it. For a selected file returns that exact file.',['id'],properties],
 ['local_file_open','Open a selected original using its actual kind and file format. Folders return resultType="directory_inventory" using local_file_list: immediate child names and relative paths, read=false and content=null. Open an exact returned child path to read its contents. UTF-8 text returns resultType="text", read=true, content and sha256. ZIP/APK returns resultType="archive_inventory" with entry metadata only, read=false and content=null. Other binary formats return resultType="file_metadata" without contents. Metadata is not decoded source, task completion or a live data feed. Missing children return resultType="missing", exists=false and sha256=null; do not invent their contents. Use the typed result to choose supported work, not repeated open calls.',['id'],{...properties,start:{type:'integer',minimum:1,description:'Optional 1-based starting line for text files only. Omit start/count to read complete text.'},count:{type:'integer',minimum:1,description:'Optional number of complete text lines. Folder, archive and binary results report that text ranges do not apply.'}}],
 ['local_file_inspect','Inspect an original file or folder without executing it. Files return format, encoding and size without exposing binary bytes. Folders return resultType="directory_inventory", immediate child names and exact relative paths via local_file_list, read=false and content=null; open an exact returned child to read its contents. Folder inventory and APK/ZIP metadata are not decoded contents, task completion or a live data feed.',['id'],properties],
 ['local_file_archive_list','List ZIP/APK package entry metadata without extracting, executing or reading entry contents. Supply the original archive file; prefix filters virtual archive paths such as assets/. Archive entries are not filesystem folders. Results are paginated; use nextOffset when present.',['id'],{...properties,prefix:{type:'string',description:'Optional archive-entry path prefix, for example assets/.'},offset:{type:'integer',minimum:0,description:'Zero-based page offset. Defaults to 0.'},limit:{type:'integer',minimum:1,maximum:1000,description:'Maximum entries in this metadata page. Defaults to 200.'}}],
 ['local_file_archive_find','Look up one exact, case-sensitive ZIP/APK member name and report metadata only. Keep the archive file and entry separate: file="base.apk", entry="assets/app.config". This confirms whether a unique archive entry exists; it does not read its contents, extract it, create a filesystem path or establish a live data source. Missing and duplicate names are reported explicitly.',['id','entry'],{...properties,entry:{type:'string',minLength:1,maxLength:2048,description:'Exact case-sensitive virtual member name from archive inventory. This is not a filesystem path. Use local_file_archive_list first when the name is unknown.'}}],
 ['local_file_read','Read the latest UTF-8 original without an application file-size limit. Omit start/count for the complete file, or request complete lines with no maximum count. Range metadata explicitly identifies partial content; sha256 always identifies the whole original version. Binary or UTF-16 inputs return format metadata and a different next tool; follow that tool instead of repeating the text read. A missing child of a selected folder returns exists:false; a moved or deleted individually selected file must be selected again.',['id'],{...properties,start:{type:'integer',minimum:1,description:'Optional 1-based starting line. Omit start/count to read the complete original.'},count:{type:'integer',minimum:1,description:'Optional number of complete lines, with no maximum. Omit to read from start through the end.'}}],
 ['local_file_write','Edit a UTF-8 selected original in place. Read first and provide expectedSha256 so outside changes are preserved. Binary files and APK/ZIP archives cannot be changed with this text tool; follow their returned format guidance. No working copy or duplicate project is created.',['id','content','expectedSha256'],{...properties,content:{type:'string',description:'Complete proposed UTF-8 file content.'},expectedSha256:expected}],
 ['local_file_patch','Apply one exact unique text replacement to a UTF-8 selected original. Read first; stale or ambiguous text returns current context without changing the file. Binary files and APK/ZIP archives cannot be patched with this text tool; follow their returned format guidance.',['id','search','replacement'],{...properties,search:{type:'string'},replacement:{type:'string'},expectedSha256:expected}],
].map(([name,description,required,props])=>({type:'function',function:{name,description,parameters:{type:'object',required,properties:props}}}));
LOCAL_EDIT_TOOLS.push(ANDROID_PROJECT_TOOL,DATA_IMPORT_TOOL);
// Legacy strict reads remain supported for saved requests and direct callers.
// New model requests use the typed opener instead of guessing a text format.
export const LOCAL_MODEL_EDIT_TOOLS=LOCAL_EDIT_TOOLS.filter(tool=>tool.function.name!=='local_file_read');

const writes=new Set(['local_file_write','local_file_patch']);
const selectionReads=new Set(['local_file_open','local_file_list','local_file_inspect','local_file_read']);
const folderPrefixReads=new Set([...selectionReads,'local_file_archive_list','local_file_archive_find']);
const names=new Set(LOCAL_EDIT_TOOLS.map(tool=>tool.function.name));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=(message,status=400)=>Object.assign(Error(message),{status});
function argumentsOf(call){const value=call?.function?.arguments??call?.arguments??{};try{const parsed=typeof value==='string'?JSON.parse(value):value;if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))return parsed;}catch{}throw fail('Local file arguments must be an object.');}
function targetKey(value){const raw=String(value||'');const windows=process.platform==='win32'||path.win32.isAbsolute(raw);const api=windows?path.win32:path;return {key:windows?api.resolve(raw).toLowerCase():api.resolve(raw),api};}
function contains(folder,target){const base=targetKey(folder),full=targetKey(target);const relative=base.api.relative(base.key,full.key);return relative===''||!base.api.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+base.api.sep);}
function context(current,message){return {...current,success:false,recoverable:true,status:'needs_context',written:false,patched:false,message};}

export function createLocalEditController({localFiles,validateText=async()=>null,pythonCommand}={}){
 if(typeof localFiles!=='function')throw fail('A selected-original registry provider is required.');
 const android=createAndroidProjectTool({localFiles}),dataImport=createDataImportTool({localFiles});
 let inspectorPromise;
 const inspector=()=>inspectorPromise??=import('./local-file-inspector.mjs').then(({createLocalFileInspector})=>createLocalFileInspector({localFiles,pythonCommand})).catch(error=>{inspectorPromise=null;throw error;});
 async function execute(call,{ids=[],readOnly=false,run=false,signal,availableTools=[],folderPrefixCorrected=false}={}){
  const name=call?.function?.name||call?.name,args=argumentsOf(call);
  if(!names.has(name))throw fail('Unknown selected-original tool.');
  if(!Array.isArray(ids)||!ids.includes(args.id))throw fail('This original is not selected in the current chat or task.',403);
  signal?.throwIfAborted();
  if(name==='local_file_android')return await android.execute(args,{ids,readOnly,run,signal});
  if(name==='local_file_data_import'){
   try{return await dataImport.execute(args,{ids,readOnly,signal});}
   catch(error){
    signal?.throwIfAborted();
    if(!['LOCAL_DATA_FORMAT','LOCAL_DATA_SOURCE_FORMAT'].includes(error.code))throw error;
    return {success:false,recoverable:true,status:'needs_context',code:error.code,error:error.message,message:error.message,selectionId:args.id,file:args.file??'',original:true,written:false,patched:false,imported:false,...(error.sourceShape?{sourceShape:error.sourceShape}:{}),nextTool:error.nextTool||{name:'local_file_open',arguments:{id:args.id,file:args.file??''}},guidance:error.guidance||'The record importer accepts JSON/CSV datasets. Open this exact original with local_file_open for its actual kind and contents; do not retry the importer on a configuration, environment template, archive or binary.'};
   }
  }
  const registry=await localFiles(),item=(await registry.get([args.id]))[0],relative=args.file??'';
  if(['local_file_read','local_file_open'].includes(name))for(const field of ['start','count'])if(Object.hasOwn(args,field)&&(!Number.isSafeInteger(args[field])||args[field]<1))throw fail('Original read '+field+' must be a positive integer.');
  if(!folderPrefixCorrected&&folderPrefixReads.has(name)&&item.kind==='folder'&&typeof relative==='string'&&relative){
   const first=relative.split(/[\\/]/)[0],basename=path.basename(item.path),equal=process.platform==='win32'?first.toLowerCase()===basename.toLowerCase():first===basename;
   if(equal){const corrected=await correctFolderPrefix();if(corrected!==null)return corrected;}
  }
  if(selectionReads.has(name)&&item.kind==='file'&&relative!==''&&relative!=='.'&&relative!==item.name&&targetKey(relative).key!==targetKey(item.path).key)return await correctSelectedFile();
  if(readOnly&&writes.has(name))return {success:false,recoverable:true,status:'needs_context',written:false,patched:false,selectionId:args.id,original:true,message:'This task is read-only. The original was not changed.'};
  async function folderPrefixTarget(folder){
   const basename=path.basename(folder.path),first=relative.split(/[\\/]/)[0];
   if(process.platform==='win32'?first.toLowerCase()!==basename.toLowerCase():first!==basename)return null;
   // Only read operations accept a redundant selected-root label. The registry
   // validates the entire supplied path before we consider a different target;
   // forWrite only resolves a missing path here and never creates anything.
   try{await registry.resolve(folder.id,relative,{forWrite:true,directory:true});}
   catch(error){if(['LOCAL_FILE_KIND_MISMATCH','LOCAL_FILE_PATH_ANCESTOR'].includes(error.code))return null;throw error;}
   signal?.throwIfAborted();
   const parts=relative.replace(/[\\/]+$/,'').split(/[\\/]/),root=await registry.resolve(folder.id,'',{directory:true}),literal=path.join(root.full,parts[0]);
   const literalExists=async()=>Boolean(await lstat(literal).catch(error=>{if(error.code==='ENOENT')return null;throw error;}));
   // An actual same-name child, including a dangling link, always wins. A missing
   // deeper descendant never licenses switching to a different source tree.
   if(await literalExists())return null;
   const stripped=parts.slice(1).join('/')+(/[\\/]$/.test(relative)&&parts.length>1?'/':'');
   let target;
   try{
    try{target=await registry.resolve(folder.id,stripped,{directory:name==='local_file_list'});}
    catch(error){if(error.code!=='LOCAL_FILE_KIND_MISMATCH'||error.actualKind!=='folder')throw error;target=await registry.resolve(folder.id,stripped,{directory:true});}
   }catch(error){if(error.status===404||error.code==='ENOENT'||error.code==='LOCAL_FILE_KIND_MISMATCH')return null;throw error;}
   signal?.throwIfAborted();const before=await lstat(target.full,{bigint:true});
   if(!before.isDirectory()&&!before.isFile())return null;
   const originalArguments={...args},effectiveArguments={...args,id:folder.id,file:target.relative};
   const pathCorrection={kind:'selected_folder_prefix',selectionId:folder.id,requestedFile:relative,file:target.relative,path:target.full,removedPrefix:parts[0],message:'Removed one redundant selected-folder prefix for this read-only operation. No literal child with that name exists; the corrected target was verified inside the selected folder.'};
   const changed=()=>Object.assign(fail('The selected path changed during folder-prefix correction. No corrected result was returned; inspect the current selected root again.',409),{code:'LOCAL_FOLDER_PREFIX_CHANGED',originalArguments,effectiveArguments,pathCorrection});
   async function confirm(){
    signal?.throwIfAborted();let current,info;
    try{if(await literalExists())throw changed();current=await registry.resolve(folder.id,target.relative,{directory:before.isDirectory()});info=await lstat(current.full,{bigint:true});}
    catch(error){signal?.throwIfAborted();throw changed();}
    if(targetKey(current.full).key!==targetKey(target.full).key||info.dev!==before.dev||info.ino!==before.ino||info.isDirectory()!==before.isDirectory())throw changed();
   }
   return {target,info:before,originalArguments,effectiveArguments,pathCorrection,confirm};
  }
  async function correctFolderPrefix(){
   const prefix=await folderPrefixTarget(item);if(!prefix)return null;
   const {target,originalArguments,effectiveArguments,pathCorrection,confirm}=prefix;
   await confirm();
   const result=await execute({function:{name,arguments:effectiveArguments}},{ids,readOnly,run,signal,availableTools,folderPrefixCorrected:true});
   await confirm();
   return {...result,file:result.file??result.relative??target.relative,originalArguments,effectiveArguments,pathCorrection,message:pathCorrection.message+(result.message?' '+result.message:'')};
  }
  async function correctSelectedFile(){
   // Check syntax before probing any other attachment. A relative child can be
   // matched exactly, but traversal and absolute paths cannot select a new root.
   if(typeof relative!=='string'||/[\x00-\x1f]/.test(relative)||path.isAbsolute(relative)||path.win32.isAbsolute(relative))throw fail('Use a relative path inside the selected original folder.');
   const parts=relative.replace(/[\\/]+$/,'').split(/[\\/]/);
   if(parts.some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw fail('The relative path must stay inside the selected original folder.');
   await registry.resolve(args.id,'');signal?.throwIfAborted();
   const selected=await registry.get(ids),matches=new Map(),observations=[];
   function addMatch(folder,target,info,prefix){
    const key=targetKey(target.full).key,existing=matches.get(key);
    if(existing){if(!existing.selectedIds.includes(folder.id))existing.selectedIds.push(folder.id);}
    else matches.set(key,{selectionId:folder.id,file:target.relative,path:target.full,kind:info.isDirectory()?'folder':'file',selectedIds:[folder.id],info,...(prefix?{prefix}:{})});
   }
   for(const folder of selected.filter(value=>value.kind==='folder'&&value.id!==args.id)){
    signal?.throwIfAborted();let target;
    try{
     try{target=await registry.resolve(folder.id,relative,{directory:name==='local_file_list'});}
     catch(error){if(error.code!=='LOCAL_FILE_KIND_MISMATCH'||error.actualKind!=='folder')throw error;target=await registry.resolve(folder.id,relative,{directory:true});}
     const info=await lstat(target.full,{bigint:true});signal?.throwIfAborted();
     if(!info.isFile()&&!info.isDirectory())throw fail('The matched original is not a regular file or folder.');
     addMatch(folder,target,info);
    }catch(error){
     signal?.throwIfAborted();
     if(error.status===404||error.code==='ENOENT')observations.push({selectionId:folder.id,path:folder.path,status:'missing_relative_child'});
     else if(error.code==='LOCAL_FILE_KIND_MISMATCH'||error.code==='LOCAL_FILE_PATH_ANCESTOR')observations.push({selectionId:folder.id,path:error.path,code:error.code,actualKind:error.actualKind,ancestor:error.ancestor});
     else throw error;
    }
   }
   // Compose the two proven read corrections only if no literal target exists
   // in any attached folder. A root-label alias is not a recursive filename
   // search, and it must satisfy the same absence/identity checks as a request
   // made with the correct folder ID in the first place.
   if(matches.size===0)for(const folder of selected.filter(value=>value.kind==='folder'&&value.id!==args.id)){
    signal?.throwIfAborted();const prefix=await folderPrefixTarget(folder);
    if(prefix)addMatch(folder,prefix.target,prefix.info,prefix);
   }
   const candidates=[...matches.values()],originalArguments={...args};
   if(candidates.length!==1){
    const selectedRoots=selected.map(root=>({id:root.id,path:root.path,kind:root.kind,name:root.name,nextTool:{name:'local_file_list',arguments:{id:root.id}}})),fileParent=path.dirname(item.path),canBrowse=Array.isArray(availableTools)&&availableTools.includes('local_fs_list');
    const publicCandidates=candidates.map(({info,prefix,...candidate})=>({...candidate,...(prefix?{pathCorrection:prefix.pathCorrection}:{}),nextTool:{name,arguments:{...args,id:candidate.selectionId,file:candidate.file}}}));
    return {success:false,recoverable:true,status:'needs_context',code:candidates.length?'LOCAL_SELECTION_AMBIGUOUS':'LOCAL_SELECTION_CHILD_UNRESOLVED',resultType:'selection_context',selectionId:args.id,original:true,originalArguments,requestedFile:relative,read:false,content:null,contentAvailable:false,written:false,patched:false,selectedRoots,fileParent,candidates:publicCandidates,observations,...(!candidates.length&&canBrowse?{nextTool:{name:'local_fs_list',arguments:{path:fileParent}}}:{}),message:candidates.length?'The requested relative path matches different existing targets in multiple attached folders. No target was opened or changed.':'The selected original is a file, and this exact relative child was not found with the required kind in any attached folder. No nested folders were searched, no substitute was opened, and no file was changed.',guidance:candidates.length?'Choose the intended canonical path from candidates and use its explicit nextTool. Do not choose a target merely because its name is similar.':canBrowse?'Use the exact nextTool to inspect the selected file\'s parent with computer browsing, or list one of selectedRoots.':'Use selectedRoots to list an attached folder, or attach the intended original folder. The selected file\'s parent is reported as context; it was not opened.'};
   }
   const candidate=candidates[0],effectiveArguments={...args,id:candidate.selectionId,file:candidate.file};
   const selectionCorrection={kind:'attached_folder_match',previousSelectionId:args.id,selectionId:candidate.selectionId,path:candidate.path,file:candidate.file,matchedSelectionIds:candidate.selectedIds,message:candidate.prefix?'The exact selected-folder label and existing child path matched one canonical target in the attached folders. Used that folder selection and removed its redundant prefix for this read-only operation.':'The exact relative path matched one canonical target in the attached folders. Used that attached folder selection for this read-only operation.'};
   const changed=()=>Object.assign(fail('The matched original changed during selection correction. No corrected result was returned; inspect the current attached roots again.',409),{code:'LOCAL_SELECTION_TARGET_CHANGED',originalArguments,effectiveArguments,selectionCorrection});
   async function confirm(){
    signal?.throwIfAborted();if(candidate.prefix)await candidate.prefix.confirm();let target,info;
    try{target=await registry.resolve(candidate.selectionId,candidate.file,{directory:candidate.kind==='folder'});info=await lstat(target.full,{bigint:true});}catch(error){signal?.throwIfAborted();throw changed();}
    if(targetKey(target.full).key!==targetKey(candidate.path).key||info.dev!==candidate.info.dev||info.ino!==candidate.info.ino||info.isDirectory()!==(candidate.kind==='folder'))throw changed();
   }
   await confirm();
   const result=await execute({function:{name,arguments:effectiveArguments}},{ids,readOnly,run,signal,availableTools,folderPrefixCorrected:Boolean(candidate.prefix)});
   await confirm();
   return {...result,file:result.file??result.relative??candidate.file,originalArguments,effectiveArguments,selectionCorrection,...(candidate.prefix?{pathCorrection:candidate.prefix.pathCorrection}:{}),message:selectionCorrection.message+(result.message?' '+result.message:'')};
  }
  async function nestedDirectoryCandidates(listing){
   const nearest=listing.nearestExistingDirectory;
   if(listing.code!=='LOCAL_DIRECTORY_MISSING'||!nearest||!Array.isArray(nearest.entries))return listing;
   const parent=path.posix.dirname(listing.relative),leaf=path.posix.basename(listing.relative);
   if((parent==='.'?'':parent)!==nearest.relative)return listing;
   const folders=nearest.entries.filter(entry=>entry.kind==='folder'),candidates=[];
   let scannedFolders=0,unavailableFolders=0;
   for(const folder of folders.slice(0,16)){
    signal?.throwIfAborted();
    try{
     const target=await registry.resolve(args.id,folder.path,{directory:true}),before=await lstat(target.full,{bigint:true});
     const inventory=await registry.files(args.id,folder.path);
     const confirmed=await registry.resolve(args.id,folder.path,{directory:true}),after=await lstat(confirmed.full,{bigint:true});
     if(inventory.success!==true||targetKey(target.full).key!==targetKey(confirmed.full).key||['dev','ino','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key])){unavailableFolders++;continue;}
     scannedFolders++;
     for(const entry of inventory.entries){
      const sameName=process.platform==='win32'?entry.name.toLowerCase()===leaf.toLowerCase():entry.name===leaf;
      if(entry.kind!=='folder'||!sameName)continue;
      // The listing reports an observation, never an alias or substitute. A
      // later explicit tool call revalidates the full selected-relative path.
      await registry.resolve(args.id,entry.path,{directory:true});
      candidates.push({file:entry.path,nextTool:{name:'local_file_list',arguments:{id:args.id,file:entry.path}},contentsRead:false});
     }
    }catch(error){signal?.throwIfAborted();unavailableFolders++;}
   }
   return {...listing,directoryCandidates:candidates,directoryDiscovery:{depth:1,scannedFolders,unavailableFolders,omittedFolders:Math.max(0,folders.length-16)},guidance:candidates.length?'The requested directory is missing. Observed nested directories with that exact name: '+candidates.map(candidate=>JSON.stringify(candidate.file)).join(', ')+'. Select the one belonging to the intended project and use its exact directoryCandidates.nextTool. Keep every parent component; these are distinct paths, not aliases. No source contents were opened and no folder was created.':listing.guidance};
  }
  async function versionedDirectoryListing(file){
   const before=await currentDirectoryIdentity({id:args.id,file},{ids,signal});
   if(item.kind==='folder'&&before.exists&&before.kind==='file'&&availableTools.includes('local_file_inspect')){
    const reader=await inspector(),inspection=await reader.inspect(args.id,before.file,{signal});
    const after=await currentDirectoryIdentity({id:args.id,file:before.file},{ids,signal}),identity=await reader.identity(args.id,before.file,{signal});
    if(after.selectionVersion!==before.selectionVersion||after.kind!=='file'||targetKey(after.path).key!==targetKey(before.path).key||identity.fileVersion!==inspection.fileVersion)throw Object.assign(fail('The original changed during file-kind routing. Inspect its current path before retrying.',409),{code:'LOCAL_INSPECTION_CHANGED'});
    signal?.throwIfAborted();
    return {...inspection,resultType:'file_metadata',executedTool:'local_file_inspect',toolCorrection:{requestedTool:'local_file_list',executedTool:'local_file_inspect',reason:'file_not_directory'},directoryListed:false,read:false,content:null,contentAvailable:false,written:false,patched:false,message:'The exact target is a file. Inspected its format instead of dispatching a directory listing. No directory or source content was read and no file was changed. Use local_file_open on this exact file for supported text contents.'};
   }
   const listing=await nestedDirectoryCandidates(await registry.files(args.id,file));
   const after=await currentDirectoryIdentity({id:args.id,file},{ids,signal});
   if(before.selectionVersion!==after.selectionVersion||before.file!==after.file||targetKey(before.path).key!==targetKey(after.path).key)throw Object.assign(fail('The selected original changed identity or location while listing it. No stale inventory was returned; inspect its current location before retrying.',409),{code:'LOCAL_DIRECTORY_IDENTITY_CHANGED'});
   const consistent=before.selectionVersion===after.selectionVersion&&before.file===after.file&&targetKey(before.path).key===targetKey(after.path).key&&before.exists===after.exists&&before.kind===after.kind&&listing.selectionId===after.selectionId&&targetKey(listing.path).key===targetKey(after.path).key&&(listing.relative??listing.file)===after.file;
   const observed=listing.code==='LOCAL_DIRECTORY_MISSING'&&after.exists===false&&after.kind==='missing'||listing.success===true&&after.exists===true&&after.kind==='folder';
   return consistent&&observed?{...listing,selectionVersion:after.selectionVersion}:listing;
  }
  if(name==='local_file_list')try{return await versionedDirectoryListing(relative);}catch(error){if(error.code==='LOCAL_FILE_PATH_ANCESTOR')return await fileAncestor(error);throw error;}
  async function fileAncestor(error){
   // The registry proves the actual file ancestor before any child access.
   // Identify only that file's format; the requested suffix is not a proven member.
   const inspection=await (await inspector()).inspect(args.id,error.ancestor.file,{signal}),archive=inspection.success===true&&inspection.archiveCandidate===true;
   const nextTool=archive?{name:'local_file_archive_list',arguments:{id:args.id,file:error.ancestor.file,...(error.requestedSuffix.length<=2048?{prefix:error.requestedSuffix}:{})}}:{name:'local_file_inspect',arguments:{id:args.id,file:error.ancestor.file}};
   return {success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_PATH_ANCESTOR',selectionId:args.id,file:error.file,path:error.path,original:true,exists:false,ancestorExists:true,ancestor:error.ancestor,requestedSuffix:error.requestedSuffix,virtualEntryVerified:false,read:false,content:null,written:false,patched:false,inspection,nextTool,message:'The requested path continues inside '+error.ancestor.file+', which is an existing file, not a filesystem folder. '+(archive?'Its header identifies a ZIP-compatible archive. The requested archive entry has not been verified.':'Its header does not identify a supported ZIP/APK archive.')+' No child content was read or changed.',guidance:archive?'Use local_file_archive_list with the exact nextTool.arguments to inspect entry names and metadata. Keep the archive file and virtual prefix separate; do not append archive entries to filesystem paths. No contents were extracted, decoded or modified.':'Use local_file_inspect with the exact nextTool.arguments for the actual ancestor metadata. Do not append child paths to this file or assume its filename means it is an archive.'};
  }
  function kindMismatch(error){
   return {success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_KIND_MISMATCH',exists:true,selectionId:args.id,file:error.file,path:error.path,original:true,actualKind:error.actualKind,expectedKind:error.expectedKind,read:false,content:null,written:false,patched:false,nextTool:{name:'local_file_list',arguments:{id:args.id,file:error.file}},message:'This exact original path is a folder, not a file. No file content was read or changed.',guidance:'Use local_file_list with the exact nextTool.arguments and choose a real file from the returned inventory.'};
  }
  async function directoryInventory(error){
   signal?.throwIfAborted();
   const changed=()=>Object.assign(fail('The original folder changed while inspecting it. No stale or mixed-version inventory was returned; inspect the current original again.',409),{code:'LOCAL_INSPECTION_CHANGED'});
   const target=await registry.resolve(args.id,error.file,{directory:true}),before=await lstat(target.full,{bigint:true});
   if(!before.isDirectory())throw changed();
   const listing=await versionedDirectoryListing(error.file);signal?.throwIfAborted();
   const metadata={resultType:'directory_inventory',executedTool:'local_file_list',read:false,content:null,contentAvailable:false,written:false,patched:false};
   if(listing.success!==true)return {...listing,...metadata};
   const confirmed=await registry.resolve(args.id,error.file,{directory:true}),after=await lstat(confirmed.full,{bigint:true});
   if(!listing.selectionVersion||targetKey(target.full).key!==targetKey(confirmed.full).key||!after.isDirectory()||['dev','ino','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key]))throw changed();
   return {...listing,...metadata,file:listing.relative??error.file,status:'listed',exists:true,actualKind:'folder',metadataOnly:true,inventoryOnly:true,message:'Folder inventory inspected. Returned entries are immediate children with paths relative to the selected original folder. No file contents were read or changed. Open an exact returned child path to inspect its contents.'};
  }
  async function missingFile(error){
   if(error.status!==404||item.kind!=='folder')throw error;
   const target=await registry.resolve(args.id,relative,{forWrite:true});
   if(await lstat(target.full).catch(problem=>{if(problem.code==='ENOENT')return null;throw problem;}))throw error;
   const parent=path.posix.dirname(target.relative),listing=await registry.files(args.id,parent==='.'?'':parent);
   const nearest=listing.success===true?{path:listing.path,relative:listing.relative,entries:listing.entries}:listing.nearestExistingDirectory;
   if(!nearest)throw error;
   return {success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_MISSING',exists:false,selectionId:args.id,file:target.relative,path:target.full,original:true,read:false,content:null,written:false,patched:false,nearestExistingDirectory:nearest,nextTool:{name:'local_file_list',arguments:{id:args.id,file:nearest.relative}},message:'This exact file does not exist in the selected original folder. No substitute file was inspected and no file was created.',guidance:'Use the actual paths in nearestExistingDirectory.entries or call the exact nextTool. Do not guess a filename. APK/ZIP entry names are virtual archive paths, not extracted files on disk.'};
  }
  async function inspectTarget(method,options){
   try{return await (await inspector())[method](args.id,relative,options);}
   catch(error){if(error.code==='LOCAL_FILE_PATH_ANCESTOR')return await fileAncestor(error);if(error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='folder')return method==='inspect'?await directoryInventory(error):kindMismatch(error);return await missingFile(error);}
  }
  if(name==='local_file_inspect')return await inspectTarget('inspect',{signal});
  if(name==='local_file_archive_list')return await inspectTarget('archive',{...Object.fromEntries(['prefix','offset','limit'].filter(key=>Object.hasOwn(args,key)).map(key=>[key,args[key]])),signal});
  if(name==='local_file_archive_find')return await inspectTarget('archiveFind',{entry:args.entry,signal});
  async function openOriginal(){
   const range=Object.fromEntries(['start','count'].filter(key=>Object.hasOwn(args,key)).map(key=>[key,args[key]]));
   const metadataResult=(result,resultType,executedTool)=>({...result,resultType,executedTool,read:false,content:null,contentAvailable:false,written:false,patched:false,...(Object.keys(range).length?{ignoredTextRange:range}:{}),...(result.success===true?{message:resultType==='directory_inventory'?'Folder inventory opened. Returned entries are immediate children with paths relative to the selected original folder. No file contents were read or changed. Open an exact returned child path to inspect its contents.':resultType==='archive_inventory'?'Archive inventory opened. Only entry names and metadata are available; no member contents were read or decoded. This does not complete work requiring source contents or live data.':'File format metadata opened. No file contents were read or decoded; use compatible source or a supported input for content work.'}:{})});
   const changed=()=>Object.assign(fail('The original changed while opening it. No stale content or mixed-version metadata was returned; open the current original again.',409),{code:'LOCAL_INSPECTION_CHANGED'});
   try{
    const reader=await inspector(),inspection=await reader.inspect(args.id,relative,{signal});
    if(inspection.success!==true)return metadataResult(inspection,'file_metadata','local_file_inspect');
    if(inspection.archiveCandidate===true){
     const inventory=await reader.archive(args.id,relative,{signal});
     if(inventory.fileVersion!==inspection.fileVersion)throw changed();
     return metadataResult({...inventory,format:inspection.format,encoding:inspection.encoding,textCompatible:false,archiveCandidate:true,inspection},'archive_inventory','local_file_archive_list');
    }
    if(inspection.textCompatible===false)return metadataResult({...inspection,inspection},'file_metadata','local_file_inspect');
    let current;
    try{current=await registry.read(args.id,relative,range);}
    catch(error){
     if(error.code!=='LOCAL_FILE_TEXT_FORMAT')throw error;
     const identity=await reader.identity(args.id,relative,{signal});if(identity.fileVersion!==inspection.fileVersion)throw changed();
     const confirmed={...inspection,textCompatible:false,textValidation:'failed',textValidationReason:error.reason};
     return {...metadataResult({...confirmed,inspection:confirmed},'file_metadata','local_file_inspect'),textReadAttempted:true,message:'The header looked text-compatible, but full UTF-8 validation failed. Only format metadata is available; no decoded content was returned. '+error.message};
    }
    const identity=await reader.identity(args.id,relative,{signal});if(identity.fileVersion!==inspection.fileVersion)throw changed();
    return {...current,exists:true,fileVersion:identity.fileVersion,resultType:'text',executedTool:'local_file_read',read:true,contentAvailable:true,metadataOnly:false,format:'text',textCompatible:true,encoding:inspection.encoding,written:false,patched:false};
   }catch(error){
    if(error.code==='LOCAL_FILE_PATH_ANCESTOR')return {...await fileAncestor(error),read:false,contentAvailable:false};
    if(error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='folder')return metadataResult(await directoryInventory(error),'directory_inventory','local_file_list');
    if(error.status!==404||item.kind!=='folder')throw error;
    const target=await registry.resolve(args.id,relative,{forWrite:true});
    if(await lstat(target.full).catch(problem=>{if(problem.code==='ENOENT')return null;throw problem;}))throw error;
    return {success:true,status:'missing',exists:false,selectionId:args.id,file:target.relative,path:target.full,original:true,resultType:'missing',executedTool:'local_file_inspect',read:false,content:null,contentAvailable:false,sha256:null,written:false,patched:false,message:'This original path does not exist. No file contents were read and no file was created.'};
   }
  }
  if(name==='local_file_open')return await openOriginal();
  function incompatibleFormat(inspection,error){
   const archive=inspection.archiveCandidate===true||['apk','zip'].includes(String(inspection.format).toLowerCase()),nextTool={name:archive?'local_file_archive_list':'local_file_inspect',arguments:{id:args.id,file:relative}};
   const confirmed={...inspection,textCompatible:false,...(error?{textValidation:'failed',textValidationReason:error.reason}:{})};
   return {...confirmed,success:false,recoverable:true,status:'unsupported_format',code:'LOCAL_FILE_TEXT_FORMAT',reason:error?.reason||'incompatible_text_format',exists:true,read:false,content:null,written:false,patched:false,inspection:confirmed,nextTool,message:error?.message||'This original is '+String(inspection.format||'a binary or unsupported text format')+' and cannot be read, written or patched as UTF-8 source text. No file was changed.',guidance:'Use '+nextTool.name+' with the exact nextTool.arguments. Do not repeat local_file_read, local_file_write or local_file_patch for this unchanged format. Archive inventory describes bundled entries only; it does not provide live data or authorize remote access.'};
  }
  async function readCurrent(options){
   try{
    const inspection=await (await inspector()).inspect(args.id,relative,{signal});
    if(inspection.success===true&&inspection.textCompatible===false)return incompatibleFormat(inspection);
    return {...await registry.read(args.id,relative,options),exists:true};
   }
   catch(error){
    if(error.code==='LOCAL_FILE_PATH_ANCESTOR')return await fileAncestor(error);
    if(error.code==='LOCAL_FILE_TEXT_FORMAT')return incompatibleFormat(await (await inspector()).inspect(args.id,relative,{signal}),error);
    if(error.code==='LOCAL_FILE_KIND_MISMATCH'&&error.actualKind==='folder')return kindMismatch(error);
    if(error.status!==404||item.kind!=='folder')throw error;
    const target=await registry.resolve(args.id,relative,{forWrite:true});
    const info=await lstat(target.full).catch(problem=>{if(problem.code==='ENOENT')return null;throw problem;});
    if(info)throw error;
    return {success:true,exists:false,selectionId:args.id,file:target.relative,path:target.full,savedTo:target.full,original:true,content:null,sha256:null};
   }
  }
  const current=await readCurrent(name==='local_file_read'?Object.fromEntries(['start','count'].filter(key=>Object.hasOwn(args,key)).map(key=>[key,args[key]])):undefined);
  if(name==='local_file_read'||current.success===false)return current;
  if(name==='local_file_write'){
   if(typeof args.content!=='string')throw fail('Original file content must be UTF-8 text.');
   if(!Object.hasOwn(args,'expectedSha256')||current.exists&&(typeof args.expectedSha256!=='string'||args.expectedSha256!==current.sha256)||!current.exists&&args.expectedSha256!==null)return context(current,'Read this original first and retry with its current sha256; use expectedSha256:null only when exists:false. No file was changed.');
   const diagnostics=await validateText(current.path,args.content);
   if(diagnostics)return {...context(current,'The proposed original-file edit failed syntax validation. Correct the source before retrying.'),status:'needs_correction',diagnostics};
   if(current.exists&&current.content===args.content)return {...current,success:true,written:false,noOp:true,status:'already_matches',message:'The original already contains this exact text; no write was necessary.'};
   return await registry.write(args.id,relative,args.content,{expectedSha256:args.expectedSha256});
  }
  if(!current.exists)return context(current,'The original file does not exist. Create it with local_file_write only inside a selected folder.');
  if(typeof args.search!=='string'||!args.search||typeof args.replacement!=='string')throw fail('Provide a non-empty exact search and replacement text.');
  if(Object.hasOwn(args,'expectedSha256')&&args.expectedSha256!==current.sha256)return context(current,'The original changed since that read. Inspect its current text and retry with the current sha256.');
  let count=0;for(let at=current.content.indexOf(args.search);at>=0;at=current.content.indexOf(args.search,at+1))count++;
  if(count!==1)return context(current,count?'The search occurs more than once in the original. Choose one exact unique excerpt.':'The search is not present in the current original. Inspect the returned current content before retrying.');
  if(args.search===args.replacement)return {...current,success:true,patched:false,written:false,noOp:true,status:'already_matches',message:'Search and replacement are identical; the original was not rewritten.'};
  const proposed=current.content.replace(args.search,args.replacement),diagnostics=await validateText(current.path,proposed);
  if(diagnostics)return {...context(current,'The proposed original-file patch failed syntax validation. Correct the replacement before retrying.'),status:'needs_correction',diagnostics};
  return await registry.patch(args.id,relative,args.search,args.replacement,{expectedSha256:current.sha256});
 }
 async function currentIdentity(args,{ids=[],signal}={}){
  if(!Array.isArray(ids)||!ids.includes(args?.id))throw fail('This original is not selected in the current chat or task.',403);
  return await (await inspector()).identity(args.id,args.file??'',{signal});
 }
 async function currentDirectoryIdentity(args,{ids=[],signal}={}){
  if(!Array.isArray(ids)||!ids.includes(args?.id))throw fail('This original is not selected in the current chat or task.',403);
  signal?.throwIfAborted();
  const registry=await localFiles(),relative=args.file??'';
  const changed=()=>Object.assign(fail('The selected original path changed during directory verification. Inspect its current location before retrying.',409),{code:'LOCAL_DIRECTORY_IDENTITY_CHANGED'});
  const identity=info=>`${info.dev}:${info.ino}`;
  const kind=info=>info.isDirectory()?'folder':info.isFile()?'file':null;
  const metadata=async full=>{
   signal?.throwIfAborted();
   try{return await lstat(full,{bigint:true});}catch(error){if(error.code==='ENOENT')return null;throw error;}
  };
  async function rootIdentity(){
   signal?.throwIfAborted();
   const item=(await registry.get([args.id]))[0];
   const resolved=await registry.resolve(args.id,'',{directory:item.kind==='folder'}),info=await lstat(resolved.full,{bigint:true});
   if(kind(info)!==item.kind||targetKey(item.path).key!==targetKey(resolved.full).key)throw changed();
   return {item,path:resolved.full,version:identity(info)};
  }
  async function snapshot(){
   const root=await rootIdentity();let target;
   try{target=await registry.resolve(args.id,relative,{directory:root.item.kind==='folder',forWrite:true});}
   catch(error){
    // The original argument is validated by the registry first. Its canonical
    // filename permits reporting a newly created file even after a folder hint.
    if(root.item.kind!=='folder'||error.code!=='LOCAL_FILE_KIND_MISMATCH'||error.actualKind!=='file')throw error;
    target=await registry.resolve(args.id,error.file,{forWrite:true});
   }
   const info=await metadata(target.full);
   if(info&&!kind(info))throw changed();
   let parent=null;
   if(!info){
    if(root.item.kind!=='folder')throw changed();
    // forWrite resolves a missing child without creating it. Inspect only the
    // existing ancestor's identity, never enumerate or read its contents.
    let candidate=path.dirname(target.full);
    for(;;){
     const rel=path.relative(root.path,candidate);
     if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw changed();
     const parentInfo=await metadata(candidate);
     if(parentInfo){
      if(!parentInfo.isDirectory())throw changed();
      const confirmed=await registry.resolve(args.id,rel.replaceAll(path.sep,'/'),{directory:true});
      const confirmedInfo=await lstat(confirmed.full,{bigint:true});
      if(targetKey(confirmed.full).key!==targetKey(candidate).key||!confirmedInfo.isDirectory()||identity(confirmedInfo)!==identity(parentInfo))throw changed();
      parent={path:candidate,version:identity(confirmedInfo)};break;
     }
     if(!rel)throw changed();
     candidate=path.dirname(candidate);
    }
   }
   const after=await rootIdentity();
   if(after.version!==root.version||after.item.kind!==root.item.kind||targetKey(after.path).key!==targetKey(root.path).key)throw changed();
   signal?.throwIfAborted();
   return {selectionId:args.id,file:target.relative,path:target.full,exists:Boolean(info),kind:info?kind(info):'missing',selectionVersion:root.version,targetVersion:info?identity(info):null,parent};
  }
  const before=await snapshot(),after=await snapshot();
  if(before.selectionVersion!==after.selectionVersion||before.file!==after.file||targetKey(before.path).key!==targetKey(after.path).key||before.exists!==after.exists||before.kind!==after.kind||before.targetVersion!==after.targetVersion||before.parent?.version!==after.parent?.version||(before.parent&&targetKey(before.parent.path).key!==targetKey(after.parent.path).key))throw changed();
  signal?.throwIfAborted();
  const {targetVersion,parent,...result}=after;
  return result;
 }
 async function validate(task={}){
  const registry=await localFiles(),checks=[],failures=[],skipped=[];
  const selected=task.localFiles||task.localFileIds||task.selectedOriginals||task.ids||[];
  const ids=selected.map(item=>typeof item==='string'?item:item?.id).filter(Boolean);let items=[];
  if(!ids.length)failures.push('No original files or folders are selected for this task.');
  try{items=await registry.get(ids);}catch(error){failures.push(error.message);}
  for(const item of items){try{await registry.resolve(item.id,'',{directory:item.kind==='folder'});checks.push('Original exists: '+item.path);}catch(error){failures.push(item.path+': '+error.message);}}
  const lastWrites=new Map();
  for(const action of task.actions||[]){
   if(action.tool==='coding_agent_artifact'&&action.success===false){failures.push(action.error||'A delegated coding artifact could not be verified.');continue;}
   const codingArtifact=action.tool==='coding_agent_artifact'&&action.original===true&&action.artifactVerified===true;
   if(!(writes.has(action.tool)||action.tool==='local_file_data_import'&&action.written===true||codingArtifact)||action.success!==true||action.recoverable||action.noOp)continue;
   const full=action.savedTo||action.path||action.file;
   if(typeof full==='string'&&full)lastWrites.set(targetKey(full).key,action);
   else failures.push('A successful original-file write has no recorded target path.');
  }
  for(const action of lastWrites.values()){
   const item=items.find(item=>item.id===action.selectionId),full=action.savedTo||action.path||action.file;
   if(!item){failures.push('A recorded write is outside the selected originals: '+full);continue;}
   try{
    const relative=item.kind==='file'?'':action.relativeFile??(action.file&&!path.isAbsolute(action.file)&&!path.win32.isAbsolute(action.file)?action.file:path.relative(item.path,full).replaceAll(path.sep,'/'));
    const resolved=await registry.resolve(item.id,relative);
    if(targetKey(resolved.full).key!==targetKey(full).key)throw fail('The original target path changed after the recorded write.');
    const bytes=await readFile(resolved.full);
    if(typeof action.sha256!=='string'||sha(bytes)!==action.sha256)throw fail('The original contents changed after the recorded write; the previous save hash no longer verifies this file.');
    checks.push('Saved original verified: '+resolved.full);
    if(/\.(?:[cm]?js|json)$/i.test(resolved.full)){
     const diagnostics=await validateText(resolved.full,new TextDecoder('utf-8',{fatal:true}).decode(bytes));
     if(diagnostics)failures.push(resolved.full+': '+diagnostics);else checks.push('Changed source syntax OK: '+resolved.full);
    }
   }catch(error){failures.push(full+': '+error.message);}
  }
  if(!lastWrites.size)skipped.push('No successful original-file changes were recorded for final hash/syntax checks.');
  skipped.push('Full feature behavior requires application-specific verification; file hashes and source syntax do not establish it.');
  return {passed:failures.length===0,checks,failures,skipped,functionalityVerified:false};
 }
 function overlaps(itemsA=[],itemsB=[]){return itemsA.some(a=>itemsB.some(b=>a.id&&a.id===b.id||a.path&&b.path&&(targetKey(a.path).key===targetKey(b.path).key||a.kind==='folder'&&contains(a.path,b.path)||b.kind==='folder'&&contains(b.path,a.path))));}
 function action(name,args,result={},options={}){
  const artifact=name==='local_file_android'&&result.artifactVerified===true?result.artifacts?.[0]:null;
  const full=artifact?.savedTo||artifact?.path||result.savedTo||result.path||null;
  const kind=name==='local_file_android'&&args.action!=='inspect'&&args.action?'command':(writes.has(name)||name==='local_file_data_import'&&result.written===true)&&!result.recoverable&&!result.noOp?'write':'read';
  return {...Object.fromEntries(['toolCorrection','directoryListed','resultType','executedTool','read','contentAvailable','sourceShape'].filter(key=>result[key]!==undefined).map(key=>[key,result[key]])),tool:name,...(options.role?{agentRole:options.role}:{}),kind,success:result.success!==false&&!result.error,selectionId:result.selectionId||args.id,original:true,file:full||result.file||args.file||null,relativeFile:artifact?.file??result.file??args.file??'',path:full,savedTo:full,...Object.fromEntries(['selectionVersion','originalArguments','effectiveArguments','pathCorrection','selectionCorrection','selectedRoots','fileParent','candidates','observations','requestedFile','sha256','bytes','status','code','reason','retryable','requiredAction','protectedPath','configurationExamples','directoryCandidates','directoryDiscovery','recoverable','noOp','written','patched','message','guidance','nextTool','format','encoding','textCompatible','archiveCandidate','inspection','exists','actualKind','expectedKind','nearestExistingDirectory','ancestorExists','ancestor','requestedSuffix','virtualEntryVerified','diagnostics','error','artifacts','exitCode','logPath','buildSucceeded','artifactVerified','functionalityVerified','testsVerified','tests','signingVerified','signatureExitCode','executed','jobId','recordCount','source','output','offline'].filter(key=>result[key]!==undefined).map(key=>[key,result[key]])),...(['local_file_open','local_file_inspect'].includes(name)?Object.fromEntries(['resultType','executedTool','read','contentAvailable','fileVersion','metadataOnly','inventoryOnly','totalEntries','matchedEntries','hasMore','nextOffset','offset','limit','entries','memberPayloadsOpened','memberPayloadsDecoded','extracted','ignoredTextRange','textReadAttempted','complete','truncated','start','count','totalLines','returnedLines'].filter(key=>result[key]!==undefined).map(key=>[key,result[key]])):{}),...(name==='local_file_archive_find'?{entry:result.entry??args.entry,...Object.fromEntries(['locationKind','unique','archiveReference','fileVersion','metadataOnly','inventoryOnly','totalEntries','matchedEntries','hasMore','entries','memberPayloadsOpened','memberPayloadsDecoded','extracted'].filter(key=>result[key]!==undefined).map(key=>[key,result[key]]))}:{}),...(result.message?{detail:result.message}:{})};
 }
 async function missingProtectedOriginal(error,call,options){
  const name=call?.function?.name||call?.name;
  if(!folderPrefixReads.has(name)||!options?.ids?.includes(error.selectionId)||typeof error.file!=='string')return null;
  const registry=await localFiles(),parentFile=path.posix.dirname(error.file),relative=parentFile==='.'?'':parentFile;
  let parent;
  try{parent=await registry.resolve(error.selectionId,relative,{directory:true});}
  catch(problem){if(problem.code==='LOCAL_CREDENTIAL_SELECTION_REQUIRED'||problem.status===404)return null;throw problem;}
  options.signal?.throwIfAborted();
  const before=await lstat(parent.full,{bigint:true}),full=path.join(parent.full,path.posix.basename(error.file));
  // A presence check never opens the protected leaf or follows its symlink.
  // Existing files, directories and dangling links retain the original denial.
  if(await lstat(full).catch(problem=>{if(problem.code==='ENOENT')return null;throw problem;}))return null;
  const listing=await registry.files(error.selectionId,relative);
  const confirmed=await registry.resolve(error.selectionId,relative,{directory:true}),after=await lstat(confirmed.full,{bigint:true});
  options.signal?.throwIfAborted();
  if(listing.success!==true||targetKey(parent.full).key!==targetKey(confirmed.full).key||!before.isDirectory()||!after.isDirectory()||['dev','ino','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key])||await lstat(full).catch(problem=>{if(problem.code==='ENOENT')return null;throw problem;}))throw Object.assign(fail('The original parent or target changed during the missing-file check. Inspect the current original again; no contents were read or changed.',409),{code:'LOCAL_INSPECTION_CHANGED'});
  const leaf=path.posix.basename(error.file),sameName=value=>process.platform==='win32'?value.toLowerCase():value;
  const examples=new Set(['example','sample','template'].map(suffix=>sameName(leaf+'.'+suffix)));
  const configurationExamples=listing.entries.filter(entry=>entry.kind==='file'&&examples.has(sameName(entry.name))).map(entry=>({file:entry.path,nextTool:{name:'local_file_open',arguments:{id:error.selectionId,file:entry.path}},contentsRead:false}));
  return {success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_MISSING',exists:false,selectionId:error.selectionId,selectionVersion:error.selectionVersion,file:error.file,path:full,original:true,read:false,content:null,written:false,patched:false,protectedPath:true,configurationExamples,nearestExistingDirectory:{path:listing.path,relative:listing.relative,entries:listing.entries},nextTool:{name:'local_file_list',arguments:{id:error.selectionId,file:listing.relative}},message:'This exact configuration path does not exist. No protected contents were read, no substitute was opened, and no file was created.',guidance:configurationExamples.length?'An existing configuration example is available at '+configurationExamples.map(example=>JSON.stringify(example.file)).join(', ')+'. Use its exact configurationExamples.nextTool to inspect expected settings, then continue independent source work. The example is not the missing configuration and does not supply working credentials. Do not retry the missing path or invent private values; ask for runtime inputs only when actually needed.':'Use the observed parent inventory and permitted source to establish whether this missing configuration is required. Do not retry the unchanged missing path, invent credentials or claim configuration is complete.'};
 }
 async function executeWithDiagnostics(call,options){
  try{return await execute(call,options);}
  catch(error){
   options?.signal?.throwIfAborted();
   if(error.code!=='LOCAL_CREDENTIAL_SELECTION_REQUIRED')throw error;
   const missing=await missingProtectedOriginal(error,call,options);if(missing)return missing;
   // Preserve a registry denial as a typed receipt in chat, teams and parallel
   // execution. No secret is read to construct this diagnostic.
   return {success:false,status:'needs_input',code:error.code,selectionId:error.selectionId,selectionVersion:error.selectionVersion,file:error.file,original:true,retryable:false,requiredAction:error.requiredAction,read:false,content:null,written:false,patched:false,error:error.message,message:error.message,guidance:'Do not retry this unchanged access denial with another tool or path spelling. Continue independent work using permitted source or an example configuration. If this exact original is indispensable, report the blocker and ask the user to select it explicitly; do not bypass the selection requirement.'};
  }
 }
 return {execute:executeWithDiagnostics,currentIdentity,currentDirectoryIdentity,validate,overlaps,action};
}
