import path from 'node:path';
import {readFile, stat, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const effects=new Set(['read','write','command','unknown']);
const inside=(root,file)=>{const rel=path.relative(root,file);return rel!== '..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
export function checkpointDocument(value,job){
 if(!value||value.schema!==1||value.jobId!==job.id||path.resolve(value.workspace||'')!==path.resolve(job.workspace)||!Number.isSafeInteger(value.sequence)||value.sequence<0)throw Error('Worker checkpoint identity or sequence is invalid.');
 if(!Array.isArray(value.completed)||!Array.isArray(value.pending)||!Array.isArray(value.files))throw Error('Worker checkpoint records are missing.');
 const operations=rows=>rows.map(row=>{
  if(!row||typeof row.operationId!=='string'||!row.operationId||typeof row.name!=='string'||!effects.has(row.effect)||!Array.isArray(row.paths))throw Error('Worker checkpoint operation is invalid.');
  return {operationId:row.operationId,name:row.name,effect:row.effect,argumentHash:typeof row.argumentHash==='string'?row.argumentHash:null,paths:row.paths.filter(p=>typeof p==='string'),status:row.status,success:row.success===true,...(row.error?{error:String(row.error).slice(0,2000)}:{})};
 });
 const completed=operations(value.completed),pending=operations(value.pending),ids=[...completed,...pending].map(row=>row.operationId);
 if(new Set(ids).size!==ids.length)throw Error('Worker checkpoint contains duplicate operations.');
 const files=value.files.map(file=>{
  if(!file||typeof file.path!=='string'||!file.path||path.isAbsolute(file.path)||!inside(job.workspace,path.resolve(job.workspace,file.path))||typeof file.exists!=='boolean'||(file.exists&&(!/^[a-f0-9]{64}$/.test(file.sha256)||!Number.isSafeInteger(file.size)||file.size<0)))throw Error('Worker checkpoint file receipt is invalid.');
  return {path:file.path,exists:file.exists,...(file.exists?{sha256:file.sha256,size:file.size}:{})};
 });
 if(new Set(files.map(file=>path.resolve(job.workspace,file.path))).size!==files.length)throw Error('Worker checkpoint contains duplicate file receipts.');
 return {schema:1,jobId:job.id,workspace:job.workspace,sequence:value.sequence,completed,pending,files,updatedAt:String(value.updatedAt||''),externalExecution:value.externalExecution===true,externalStopped:value.externalStopped===true};
}

export function checkpointSafety(job){
 const checkpoint=job.checkpoint;
 if(!checkpoint)return {canResume:false,reason:'No durable worker checkpoint is available.',completedSteps:0,pendingSteps:0};
 const summary={canResume:false,completedSteps:checkpoint.completed.length,pendingSteps:checkpoint.pending.length};
 if(checkpoint.externalExecution&&!checkpoint.externalStopped)return {...summary,reason:'The external application has not confirmed its task stopped. Verify its task outcome before starting more work in this workspace.'};
 if(job.checkpointError)return {...summary,reason:job.checkpointError};
 if(checkpoint.pending.some(row=>row.effect!=='read'))return {...summary,reason:'An unfinished mutation or command has an uncertain outcome. Inspect the workspace before starting a new task.'};
 if(checkpoint.completed.some(row=>row.effect==='command'||row.effect==='unknown'||(row.effect==='write'&&!row.success)))return {...summary,reason:'A command or uncertain mutation cannot be safely replayed from a file checkpoint. Inspect its effects before starting a new task.'};
 const receipts=new Set(checkpoint.files.map(file=>path.resolve(job.workspace,file.path)));
 if(checkpoint.completed.some(row=>row.effect==='write'&&(!row.paths.length||row.paths.some(file=>!receipts.has(path.resolve(job.workspace,file))))))return {...summary,reason:'A completed write has no file fingerprint; its result cannot be verified.'};
 if(job.operations&&Object.values(job.operations).some(row=>!checkpoint.completed.some(saved=>saved.operationId===row.operationId)&&!checkpoint.pending.some(saved=>saved.operationId===row.operationId)))return {...summary,reason:'The final tool activity is newer than its durable checkpoint.'};
 return {...summary,canResume:true,reason:'Resume verifies recorded files and continues in a new job. Completed operations are supplied as context, not replayed.'};
}

export async function verifyCheckpointFiles(checkpoint,workspace){
 for(const file of checkpoint.files){
  const full=path.resolve(workspace,file.path);
  if(!inside(workspace,full))throw Object.assign(Error('Checkpoint file escapes the workspace.'),{code:'HARNESS_CHECKPOINT_CONFLICT'});
  // Resolve the nearest existing ancestor too, so a missing path behind an external junction is never trusted.
  let ancestor=full;
  for(;;){try{const resolved=await realpath(ancestor);if(!inside(workspace,resolved))throw Error('Checkpoint file resolves outside the workspace.');break;}catch(error){if(error.code!=='ENOENT')throw Object.assign(error,{code:'HARNESS_CHECKPOINT_CONFLICT'});const parent=path.dirname(ancestor);if(parent===ancestor)throw error;ancestor=parent;}}
  const info=await stat(full).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!file.exists?!info:info?.isFile()&&info.size===file.size&&createHash('sha256').update(await readFile(full)).digest('hex')===file.sha256)continue;
  throw Object.assign(Error('Checkpoint conflict: '+file.path+' changed after the saved operation. No resumed worker was started.'),{code:'HARNESS_CHECKPOINT_CONFLICT'});
 }
}
