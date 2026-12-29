import {INSPECTION_ROLE_READ_TOOLS as reads} from './tool-sets.mjs';
// Inspection roles hand execution to the implementation/testing stages. This
// scopes advertised tools and the dispatch check; it never expands task consent.
export const inspectionRole=role=>['orchestrator','researcher','reviewer'].includes(role);
const actions={python_project:['inspect'],python_environment:['status'],git_repository:['status','diff','log'],local_file_android:['inspect'],local_file_data_import:['inspect']};
export function scopeRoleTools(tools,role){
 if(!inspectionRole(role))return tools;
 return tools.filter(tool=>reads.has(tool.function.name)||actions[tool.function.name]).map(tool=>{
  const allowed=actions[tool.function.name];if(!allowed)return tool;
  const previous=tool.function.parameters.properties.action?.enum;
  return {...tool,function:{...tool.function,parameters:{...tool.function.parameters,properties:{...tool.function.parameters.properties,action:{type:'string',enum:allowed.filter(value=>!previous||previous.includes(value))}}}}};
 });
}
export function roleCallAllowed(tools,name,args){
 const tool=tools.find(item=>item.function.name===name);if(!tool)return false;
 const values=tool.function.parameters?.properties?.action?.enum;
 return !values||values.includes(args.action??(values.includes('inspect')?'inspect':values.includes('status')?'status':undefined));
}
export function roleSkipReason(task,role,current){
 if(task.readOnly&&['coder','improver'].includes(role))return 'Read-only review: no implementation stage is needed. No source edits were performed by this stage.';
 if(task.type==='analysis')return null;
 if(task.readOnly&&task.workflowMode!=='full'&&role==='tester'&&!task.executionRequested)return 'Read-only review without requested execution: runtime testing was not run. Static inspection remains separate.';
 if(task.type!=='project'||role!=='improver'||!current?.revision||!task.review||task.review.projectId!==current.projectId||task.review.revision!==current.revision||!Array.isArray(task.review.findings)||task.review.findings.length!==0)return null;
 const audit=task.projectEvidence;
 if(task.validation?.passed!==true||task.validation.sourceRevision!==current.revision||task.validation.sourceStable!==true||task.validation.failures?.length||task.validation.skipped?.length||!audit?.requirementsMet||audit.sourceRevision!==current.revision||audit.projectId!==current.projectId||!audit.categories?.some(item=>item.required&&item.status==='verified'))return null;
 if((task.actions||[]).some(action=>(action.success===false||action.error||action.recoverable)&&action.recovery?.status!=='recovered'&&!(action.code==='TEAM_ROLE_HANDOFF'&&action.handoff?.pending===false)))return null;
 return 'Reviewer explicitly recorded zero findings; required checks have current source and artifact evidence. No additional implementation stage was run. Final verification still follows.';
}
export function currentEvidenceHandoff(task,current,artifactHashes={}){
 if(!current?.revision)return [];
 // Receipts are historical executions, never new successful tool actions.
 return (task.evidenceReceipts||[]).filter(receipt=>receipt.executed&&receipt.success&&receipt.stable&&receipt.projectId===current.projectId&&receipt.projectType===current.projectType&&receipt.sourceRevision===current.revision&&receipt.afterRevision===current.revision&&(!receipt.artifact||artifactHashes[receipt.artifact.file]===receipt.artifact.sha256)).slice(-16).map(receipt=>({receiptId:receipt.id,executedAt:receipt.at,tool:receipt.tool,script:receipt.script,sourceRevision:receipt.sourceRevision,passed:receipt.success===true,buildId:receipt.artifact?.buildId||null,previousExecution:true,...(receipt.artifact?{artifact:{...receipt.artifact}}:{}),checks:(receipt.evidence||[]).slice(0,16).map(item=>({category:item.category,passed:item.passed,checks:Array.isArray(item.details?.checks)?item.details.checks.slice(0,8).map(check=>String(check).slice(0,240)):item.details?.checks,checksTruncated:Array.isArray(item.details?.checks)&&item.details.checks.some((check,index)=>index>=8||String(check).length>240),tests:item.details?.tests,scope:typeof item.details?.scope==='string'?item.details.scope.slice(0,400):undefined}))}));
}
