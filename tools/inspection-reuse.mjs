import {PROJECT_SOURCE_READ_TOOLS} from './tool-sets.mjs';
import path from 'node:path';
import {lstat,readdir,realpath} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';

const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const digest=value=>createHash('sha256').update(canonical(value)).digest('hex');
const statIdentity=info=>[info.dev,info.ino,info.mode,info.size,info.mtimeNs,info.ctimeNs].map(String);
export async function inspectionPathIdentity(filename){const info=await lstat(filename,{bigint:true});if(info.isSymbolicLink())throw Error('Inspection dependency became a symbolic link.');return {path:await realpath(filename),stat:statIdentity(info)};}

// Metadata is captured for every dependency, including generated descendants
// counted by site_inspect. No symlink is followed and no source is interpreted.
export async function inspectionTreeIdentity(folder,{signal,exclude=()=>false}={}){
 signal?.throwIfAborted();const root=await realpath(folder),items=[];
 async function visit(full,relative=''){
  signal?.throwIfAborted();const before=await lstat(full,{bigint:true}),identity=statIdentity(before);
  items.push([relative,identity]);
  if(before.isSymbolicLink()){if(!relative)throw Error('Inspection root became a symbolic link.');return;}
  if(before.isDirectory()&&!exclude(relative,full)){
   const entries=await readdir(full);entries.sort();
   for(const name of entries)await visit(path.join(full,name),relative?relative+'/'+name:name);
   if(canonical(statIdentity(await lstat(full,{bigint:true})))!==canonical(identity))throw Error('Inspection directory changed while capturing dependencies.');
  }
 }
 await visit(folder);if(await realpath(folder)!==root)throw Error('Inspection root changed.');
 return digest({root,items});
}

export function successfulInspection(result){
 return Boolean(result&&typeof result==='object'&&result.success!==false&&!result.error&&!result.recoverable&&!result.stopRequested&&!result.errors?.length&&!result.warnings?.length&&result.complete!==false&&!['needs_context','needs_correction','stopped','cancelled','failed'].includes(result.status));
}

// Only exact source-file observations qualify on a source revision alone.
// Inventories, runtime status, archives and generated paths need their own
// dependency fingerprint rather than borrowing the source revision.
export function sourceInspectionKey(name,args,state){
 if(!PROJECT_SOURCE_READ_TOOLS.has(name)||!state?.projectId||!state.revision||args.project!==state.project)return null;
 const file=String(args.file??'').replaceAll('\\','/').replace(/^\.\//,'');
 if(!file||file.split('/').some(part=>!part||part==='.'||part==='..')||!state.files?.some(item=>item.path===file))return null;
 return {tool:name,args,projectId:state.projectId,projectType:state.projectType,revision:state.revision};
}

export function createInspectionReuse({maxEntries=32,maxBytes=4*1024*1024}={}){
 const owners=new WeakMap();
 function forget(owner){if(owner&&typeof owner==='object')owners.delete(owner);}
 async function run({owner,key,identity,initialIdentity,execute,role=null,signal,accept=successfulInspection,decorate}={}){
  if(typeof execute!=='function')throw TypeError('An inspection executor is required.');
  signal?.throwIfAborted();
  if(!owner||typeof owner!=='object'||!key||typeof identity!=='function')return await execute();
  let before;
  try{before=initialIdentity===undefined?await identity():initialIdentity;}catch{signal?.throwIfAborted();return await execute();}
  if(before===null||before===undefined)return await execute();
  const operation=digest(key),version=digest(before);let entries=owners.get(owner);
  if(!entries){entries=new Map();owners.set(owner,entries);}
  const previous=entries.get(operation);
  if(previous?.version===version){
   signal?.throwIfAborted();entries.delete(operation);entries.set(operation,previous);
   const result=structuredClone(previous.result),reuse={schema:1,id:previous.id,reused:true,observedAt:previous.at,fromRole:previous.role,toRole:role,dependencyIdentity:version,executed:false,message:'Reused an earlier successful inspection after validating unchanged dependencies. No inspection command or test was rerun.'};
   return decorate?decorate(result,reuse):{...result,inspectionReuse:reuse,executed:false};
  }
  entries.delete(operation);
  const result=await execute();signal?.throwIfAborted();
  if(!accept(result))return result;
  let after;try{after=await identity();}catch{signal?.throwIfAborted();return result;}
  if(digest(after)!==version)return result;
  // Reusing a read must never manufacture a second execution receipt.
  const stored=structuredClone(result);delete stored.executionEvidence;delete stored.inspectionReuse;
  const bytes=Buffer.byteLength(JSON.stringify(stored));if(bytes>maxBytes)return result;
  entries.set(operation,{result:stored,version,bytes,id:randomUUID(),at:new Date().toISOString(),role});
  while(entries.size>maxEntries||[...entries.values()].reduce((sum,item)=>sum+item.bytes,0)>maxBytes)entries.delete(entries.keys().next().value);
  return result;
 }
 return {run,forget};
}
