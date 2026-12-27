import path from 'node:path';
import {lstat} from 'node:fs/promises';

const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const unchanged=(a,b)=>['dev','ino','mtimeNs','ctimeNs','size'].every(key=>a[key]===b[key]);
const projectMarker=name=>['package.json','pyproject.toml','Cargo.toml','go.mod','CMakeLists.txt'].includes(name)||/\.(?:csproj|fsproj|vbproj)$/.test(name);
const markers=entries=>entries.filter(entry=>entry.kind==='file'&&projectMarker(entry.name));

// Discover only immediate nested directories. A directory listing may follow a
// unique project-root match, but file reads and mutations never use this routing.
// Proofs stay private; the returned receipt names both the missing and actual paths.
export async function discoverNestedProjectDirectory({registry,id,args,listing,signal}){
 const unchangedResult={listing,resolve:async()=>null},nearest=listing.nearestExistingDirectory;
 if(listing.code!=='LOCAL_DIRECTORY_MISSING'||!nearest||!Array.isArray(nearest.entries))return unchangedResult;
 const parent=path.posix.dirname(listing.relative),leaf=path.posix.basename(listing.relative);
 if((parent==='.'?'':parent)!==nearest.relative)return unchangedResult;
 const proofs=[],candidates=[],folders=nearest.entries.filter(entry=>entry.kind==='folder');
 let scannedFolders=0,unavailableFolders=0;
 const changed=()=>Object.assign(Error('The project layout changed during directory resolution. No corrected inventory was returned; inspect the current selected root again.'),{status:409,code:'LOCAL_PROJECT_DIRECTORY_CHANGED'});
 async function snapshot(file,directory){
  signal?.throwIfAborted();
  const target=await registry.resolve(id,file,{directory}),info=await lstat(target.full,{bigint:true});
  if(directory?!info.isDirectory():!info.isFile())throw changed();
  return {file:target.relative,path:target.full,directory,info};
 }
 async function confirm(proof){
  const current=await snapshot(proof.file,proof.directory);
  if(!samePath(current.path,proof.path)||!unchanged(proof.info,current.info))throw changed();
 }
 const parentProof=await snapshot(nearest.relative,true);
 // Refresh the parent inventory inside the identity interval. The earlier
 // missing-path result is context, not evidence that the child set stayed still.
 const currentParent=await registry.files(id,nearest.relative);
 await confirm(parentProof);
 if(currentParent.success!==true||JSON.stringify(currentParent.entries)!==JSON.stringify(nearest.entries))throw changed();
 proofs.push(parentProof);
 for(const folder of folders.slice(0,16)){
  signal?.throwIfAborted();
  try{
   const proof=await snapshot(folder.path,true),inventory=await registry.files(id,folder.path);
   await confirm(proof);
   if(inventory.success!==true)throw changed();
   proofs.push(proof);scannedFolders++;
   for(const entry of inventory.entries){
    if(entry.kind!=='folder'||!samePath(entry.name,leaf))continue;
    const target=await snapshot(entry.path,true),projectMarkers=markers(inventory.entries);
    candidates.push({file:target.file,nextTool:{name:'local_file_list',arguments:{id,file:target.file}},contentsRead:false,projectRoot:proof.file,projectMarkers:projectMarkers.map(marker=>marker.path)});
    proofs.push(target);
   }
  }catch(error){signal?.throwIfAborted();unavailableFolders++;}
 }
 const discovery={depth:1,scannedFolders,unavailableFolders,omittedFolders:Math.max(0,folders.length-16)};
 const result={...listing,directoryCandidates:candidates,directoryDiscovery:discovery,guidance:candidates.length?'The requested directory is missing. Observed nested directories with that exact name: '+candidates.map(candidate=>JSON.stringify(candidate.file)).join(', ')+'. Use the intended candidate\'s exact nextTool. Keep every parent component; these are distinct paths, not aliases. No source contents were opened and no folder was created.':listing.guidance};
 async function resolve(){
  // Existing project roots, ambiguous matches and incomplete scans need an
  // explicit choice. A convenient name alone cannot choose another source tree.
  if(candidates.length!==1||unavailableFolders||discovery.omittedFolders||markers(currentParent.entries).length)return null;
  const candidate=candidates[0];if(!candidate.projectMarkers.length)return null;
  const markerProofs=[];
  for(const file of candidate.projectMarkers)markerProofs.push(await snapshot(file,false));
  async function confirmAll(){
   signal?.throwIfAborted();
   const requested=await registry.resolve(id,listing.relative,{directory:true,forWrite:true});
   if(!samePath(requested.full,listing.path))throw changed();
   const literal=await lstat(requested.full).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   if(literal)throw changed();
   for(const proof of [...proofs,...markerProofs])await confirm(proof);
  }
  try{
   await confirmAll();
   const actual=await registry.files(id,candidate.file);
   await confirmAll();
   if(actual.success!==true||actual.relative!==candidate.file||!samePath(actual.path,proofs.find(proof=>proof.file===candidate.file)?.path||''))throw changed();
   const message='Resolved project directory '+JSON.stringify(listing.relative)+' to '+JSON.stringify(candidate.file)+'. The requested path does not exist. Listed the unique matching directory under a project manifest inside the selected folder. No file contents were read, no folder was created, and no file was changed. Use the returned canonical paths for subsequent work.';
   return {...actual,file:actual.relative,exists:true,resultType:'directory_inventory',executedTool:'local_file_list',read:false,content:null,contentAvailable:false,written:false,patched:false,originalArguments:{...args},effectiveArguments:{...args,id,file:actual.relative},pathCorrection:{kind:'nested_project_directory',selectionId:id,requestedFile:listing.relative,requestedPath:listing.path,requestedExists:false,originalCode:listing.code,file:actual.relative,path:actual.path,projectRoot:candidate.projectRoot,projectMarkers:candidate.projectMarkers,message},directoryDiscovery:discovery,message};
  }catch(error){signal?.throwIfAborted();throw changed();}
 }
 return {listing:result,resolve};
}
