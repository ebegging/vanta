import path from 'node:path';
import {mkdir,writeFile,rename,readFile,lstat,realpath} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
export const operationHash=(name,args)=>createHash('sha256').update(JSON.stringify([name,canonical(args)])).digest('hex');
export function clineOperation(name,args){
 const patch=typeof args==='string'?args:args?.input??args?.patch??'';
 const paths=name==='editor'?[args.path]:name==='apply_patch'?[...String(patch).matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(match=>match[1].trimEnd()):[];
 return {effect:name==='run_commands'?'command':['apply_patch','editor'].includes(name)?'write':'read',paths};
}
export function toolSucceeded(value){
 if(Array.isArray(value))return value.every(toolSucceeded);
 if(value&&typeof value==='object')return value.isError!==true&&value.success!==false&&!value.error&&(!Object.hasOwn(value,'result')||toolSucceeded(value.result));
 return !(typeof value==='string'&&/^Error[: ]/i.test(value));
}
export function recoveryInstruction(recovery){return recovery?.checkpoint?'\nRecovery from a verified checkpoint. Inspect the current files first. Continue only the unfinished objective; do not repeat completed writes or commands. These receipts describe prior work, not new execution: '+JSON.stringify({completed:recovery.checkpoint.completed,files:recovery.checkpoint.files}):'';}
export async function createWorkerCheckpoint(input,emit=()=>{}){
 const root=await realpath(input.workspace),previous=input.recovery?.checkpoint;
 const state={schema:1,jobId:input.id,workspace:root,sequence:0,completed:structuredClone(previous?.completed||[]),pending:[],files:structuredClone(previous?.files||[]),updatedAt:new Date().toISOString()};
 if(previous?.pending?.some(item=>item.effect!=='read'))throw Error('Recovery contains unfinished operations; inspect their effects before continuing.');
 let serial=Promise.resolve();
 const relative=file=>{const full=path.resolve(root,file),rel=path.relative(root,full);if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('Checkpoint path leaves the delegated workspace.');return rel.replaceAll(path.sep,'/');};
 async function fileReceipt(file){const rel=relative(file),full=path.join(root,rel);let current=full;for(;;){try{const resolved=await realpath(current),outside=path.relative(root,resolved);if(outside==='..'||outside.startsWith('..'+path.sep)||path.isAbsolute(outside))throw Error('Checkpoint path resolves outside workspace.');break;}catch(error){if(error.code!=='ENOENT')throw error;current=path.dirname(current);}}
  try{const info=await lstat(full);if(!info.isFile()||info.isSymbolicLink())throw Error('Checkpoint target is not a regular file.');const bytes=await readFile(full);return {path:rel,exists:true,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};}catch(error){if(error.code==='ENOENT')return {path:rel,exists:false};throw error;}}
 async function save(){state.sequence++;state.updatedAt=new Date().toISOString();await mkdir(input.stateDir,{recursive:true});const temp=path.join(input.stateDir,'checkpoint.'+randomUUID()+'.tmp');await writeFile(temp,JSON.stringify(state)+'\n',{flag:'wx',flush:true});await rename(temp,path.join(input.stateDir,'checkpoint.json'));await emit({type:'checkpoint',checkpoint:structuredClone(state)});}
 const transaction=fn=>{const next=serial.then(fn);serial=next.catch(()=>{});return next;};
 async function begin(name,args,{effect='unknown',paths=[],operationId=randomUUID()}={}){return transaction(async()=>{
  if(state.completed.length+state.pending.length>=5000)throw Error('Checkpoint receipt capacity reached; no further operation was started.');
  const argumentHash=operationHash(name,args);
  if(effect!=='read'&&(previous?.completed||[]).some(item=>item.success===true&&item.name===name&&item.argumentHash===argumentHash))throw Error('Recovery refused to replay an already completed mutation. Read the current files and continue with the unfinished step.');
  const operation={operationId,name,effect,argumentHash,paths:[...new Set(paths.map(relative))],status:'running'};
  state.pending.push(operation);await save();await emit({type:'tool',...operation,message:name+' started'});return operationId;
 });}
 async function complete(operationId,{success=true}={}){return transaction(async()=>{const index=state.pending.findIndex(item=>item.operationId===operationId);if(index<0)throw Error('Checkpoint operation was not started.');const operation=state.pending[index];
  if(success){const receipts=operation.effect==='write'?await Promise.all(operation.paths.map(fileReceipt)):[];for(const receipt of receipts){state.files=state.files.filter(item=>item.path!==receipt.path);state.files.push(receipt);}state.pending.splice(index,1);state.completed.push({...operation,status:'completed',success:true});}
  else if(operation.effect==='read'){state.pending.splice(index,1);state.completed.push({...operation,status:'failed',success:false});}else operation.status='uncertain';
  await save();await emit({type:'tool',...operation,status:success?'completed':'failed',success,message:operation.name+(success?' completed':' failed; effects require inspection')});
 });}
 const external=stopped=>transaction(async()=>{state.externalExecution=true;state.externalStopped=stopped;await save();});
 const abandon=operationId=>transaction(async()=>{const index=state.pending.findIndex(item=>item.operationId===operationId);if(index<0)throw Error('Unknown unexecuted operation.');state.pending.splice(index,1);await save();});
 await save();return {begin,complete,abandon,external,snapshot:()=>structuredClone(state),flush:()=>serial};
}
