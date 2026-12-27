import path from 'node:path';
import {realpath,stat,open,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const key=value=>process.platform==='win32'?value.toLowerCase():value;
const same=(a,b)=>key(a)===key(b);
const inside=(root,target)=>{const relative=path.relative(root,target);return relative!==''&&!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};
const identity=(a,b)=>['dev','ino','size','mtimeNs','ctimeNs'].every(field=>a[field]===b[field]);

// A worker's final text is not file evidence. Revalidate only its recorded artifacts
// against the current authorized root and the manager's content hashes.
export async function verifyCodingArtifacts(job,{ownerId,localFiles=[],projectsDir,project,resolveSelection}={}){
 const actions=[],failures=[];
 if(!job||job.status!=='completed'||job.success!==true||job.exitCode!==0)return {actions,failures};
 if(!ownerId||job.ownerId!==ownerId)return {actions,failures:['The completed coding job belongs to another conversation.']};
 if(!Array.isArray(job.artifacts)||!job.artifacts.length)return {actions,failures};
 let workspace,selection=null,projectName=null;
 try{
  workspace=await realpath(job.workspace);if(!same(workspace,path.resolve(job.workspace)))throw Error('The canonical coding workspace changed after delegation.');if(!(await stat(workspace)).isDirectory())throw Error('The coding workspace is no longer a directory.');
  if(job.project){
   if(!projectsDir||!/^[a-z0-9][a-z0-9-]{0,49}$/.test(job.project)||project&&project!==job.project)throw Error('The completed coding job is outside the assigned project.');
   const base=await realpath(projectsDir),target=await realpath(path.join(base,job.project));
   if(!same(path.dirname(target),base)||!same(target,workspace))throw Error('The project workspace changed after delegation.');
   projectName=job.project;
  }else{
   for(const item of localFiles.filter(item=>item.kind==='folder')){
    try{const selected=await resolveSelection(item.id,'',{directory:true}),root=await realpath(selected.full);if(same(root,workspace)){selection=item;break;}}catch{}
   }
   if(!selection)throw Error('The completed coding workspace is not a currently attached original folder.');
  }
 }catch(error){return {actions,failures:[error.message]};}
 const seen=new Set();
 for(const artifact of job.artifacts){
  let handle;
  try{
   if(typeof artifact?.path!=='string'||!path.isAbsolute(artifact.path)||!/^[a-f0-9]{64}$/i.test(artifact.sha256||''))throw Error('The artifact lacks an absolute path or verified content hash.');
   const full=await realpath(artifact.path);if(!same(full,path.resolve(artifact.path)))throw Error('The canonical artifact path changed after delegation.');if(!inside(workspace,full))throw Error('The artifact resolves outside its delegated workspace.');
   if(seen.has(key(full)))continue;seen.add(key(full));
   handle=await open(full,'r');const before=await handle.stat({bigint:true});if(!before.isFile())throw Error('The artifact is not a regular file.');
   const hash=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
   const after=await handle.stat({bigint:true}),confirmed=await realpath(artifact.path),current=await lstat(confirmed,{bigint:true});
   if(!same(confirmed,full)||!identity(before,after)||!identity(after,current))throw Error('The artifact changed while verifying its saved contents.');
   const sha256=hash.digest('hex');if(sha256!==artifact.sha256.toLowerCase())throw Error('The artifact contents no longer match the completed job hash.');
   const relative=path.relative(workspace,full).replaceAll(path.sep,'/');
   actions.push({tool:'coding_agent_artifact',sourceTool:'coding_agent_status',kind:'write',success:true,jobId:job.id,engine:job.engine,artifactVerified:true,written:true,noOp:false,original:Boolean(selection),...(selection?{selectionId:selection.id,relativeFile:relative}:{project:projectName,projectFile:relative}),file:selection?full:relative,path:full,savedTo:full,sha256,bytes:Number(after.size),status:'verified',functionalityVerified:false,detail:'Completed coding-agent artifact verified against the current authorized folder and saved content hash.'});
  }catch(error){failures.push(String(artifact?.path||'Artifact')+': '+error.message);}
  finally{await handle?.close();}
 }
 return {actions,failures};
}

export async function recordCodingArtifacts(container,result,options={}){
 const job=result?.job||result;
 if(!job?.id||!job.engine||job.ownerId!==options.ownerId)return {actions:[],failures:[]};
 container.codingJobs??=[];
 let entry=container.codingJobs.find(item=>item.id===job.id);
 if(!entry){entry={id:job.id,engine:job.engine,evidenceRecorded:false};container.codingJobs.push(entry);}
 Object.assign(entry,{status:job.status,success:job.success,workspace:job.workspace,error:job.error||null,changeReport:job.changeReport||null});
 if(entry.evidenceRecorded||job.status!=='completed')return {actions:[],failures:[]};
 const evidence=await verifyCodingArtifacts(job,options);container.actions??=[];
 for(const action of evidence.actions){const recorded={...action,...(options.role?{agentRole:options.role}:{})};container.actions.push(recorded);options.onArtifact?.(recorded);}
 for(const error of evidence.failures)container.actions.push({tool:'coding_agent_artifact',kind:'check',success:false,jobId:job.id,engine:job.engine,original:!job.project,project:job.project||null,code:'CODING_ARTIFACT_UNVERIFIED',error,...(options.role?{agentRole:options.role}:{})});
 entry.evidenceRecorded=true;entry.verifiedArtifacts=evidence.actions.length;entry.verificationFailures=evidence.failures;
 return evidence;
}
