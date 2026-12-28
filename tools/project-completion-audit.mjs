import {randomUUID} from 'node:crypto';
import {SOURCE_EVIDENCE_CATEGORIES} from './project-execution-policy.mjs';
import {auditRequirements} from './task-requirements.mjs';

const labels={source_syntax:'Source and syntax',pure_function_tests:'Pure-function tests',browser_rendering:'Browser rendering and console',application_behavior:'Application behavior',package_verification:'Package verification'};
export function acceptanceCriteria(objective,{readOnly=false,projectType='application'}={}){
 const text=String(objective||'');
 return SOURCE_EVIDENCE_CATEGORIES.map(category=>({category,label:labels[category],required:category==='source_syntax'?!readOnly:category==='pure_function_tests'?/\b(?:timer|test[- ]coverage|(?:unit|function|integration|behavior|automated) tests?)\b|\b(?:run|execute|verify|add|write|create|implement)\s+(?:(?:the|its|unit|function|integration|automated)\s+)?tests?\b|\btest\s+(?:the|this|its|our|my|it)\b/i.test(text):category==='application_behavior'?/\b(?:timer|end.to.end|application behavior|interactive behavior)\b/i.test(text):category==='browser_rendering'?projectType==='website'&&/\b(?:browser (?:audit|check|rendering|console)|rendering|console|timer)\b/i.test(text):/\bzip\b/i.test(text)&&!/\b(?:no|without|do not|don't)\s+(?:create\s+|generate\s+|a\s+)?zip\b/i.test(text)}));
}
export function nodeTestEvidence(output){
 const get=name=>{const found=[...String(output||'').matchAll(new RegExp('^(?:#|ℹ) '+name+' (\\d+)\\r?$','gm'))];return found.length===1?Number(found[0][1]):null;};
 const tests=get('tests'),passed=get('pass'),failed=get('fail'),skipped=get('skipped'),cancelled=get('cancelled');
 return {framework:'node:test',tests,passed,failed,skipped,cancelled,passedAll:tests>0&&passed===tests&&failed===0&&skipped===0&&cancelled===0,scope:'Reported Node test assertions; this does not establish application behavior or test quality.'};
}
export function executionReceipt(before,after,tool,result,{operationIdentity=null,script=null}={}){
 const stable=before.revision===after.revision,ok=result?.success!==false&&!result?.error&&result?.passed!==false;
 const evidence=[];
 if(tool==='site_task'&&result.exitCode===0){const tests=nodeTestEvidence(result.output);if(tests.tests!==null)evidence.push({category:'pure_function_tests',passed:tests.passedAll,details:tests});}
 for(const report of [...(result.testReports||[]),...(result.testReport?[result.testReport]:[])]){
  const totals=report.counts||report.totals||report;
  const tests=totals.tests??totals.total??totals.collected;
  evidence.push({category:'pure_function_tests',passed:report.schema===1&&report.status==='passed'&&report.runnerExitCode===0&&tests>0&&report.executed>0&&report.passed===report.executed&&report.executed===report.testsRun&&report.skipped===0&&report.failed===0&&report.errors===0,details:{...report,scope:'Trusted Python test report; no application behavior claim.'}});
 }
 if(tool==='site_check'||tool==='final_source_check'){
  evidence.push({category:'source_syntax',passed:(result.sourceSyntaxPassed??result.passed)===true,details:{checks:[...(result.checks||[])].filter(item=>!/^npm |^Python (?:test|build):/.test(item)),failures:(result.sourceSyntaxPassed===true?[]:[...(result.failures||[])])}});
  if(result.browserAudit)evidence.push({category:'browser_rendering',passed:result.passed===true&&!(result.requiredUnavailable||[]).length,details:{scope:'Page rendering and console; no feature interactions',url:result.browserAudit.url}});
 }
 if(['site_behavior_test','local_behavior_test'].includes(tool)&&result.behaviorEvidence){evidence.push({category:'application_behavior',passed:result.success===true&&result.behaviorEvidence.passed===true,details:result.behaviorEvidence});if(Array.isArray(result.browserErrors))evidence.push({category:'browser_rendering',passed:result.success===true,details:{scope:'Behavior test browser console and page errors',errors:result.browserErrors}});}
 if(tool==='site_package_verify')evidence.push({category:'package_verification',passed:result.verified===true&&result.success===true&&result.secretScan?.status==='passed',details:{file:result.file,sha256:result.sha256,files:result.fileCount,verification:result.verification,secretScan:result.secretScan}});
 return {schema:2,id:randomUUID(),at:new Date().toISOString(),project:before.project,projectId:before.projectId,projectType:before.projectType,sourceRevision:before.revision,afterRevision:after.revision,artifactRevision:before.operationRevision,stable,tool,script,operationIdentity,executed:result.executed!==false&&(result.exitCode!==undefined||tool==='site_check'||tool==='site_package_verify'||tool==='site_behavior_test'||tool==='local_behavior_test'||tool==='final_source_check'),success:ok,status:result.status||null,code:result.code||null,evidence:evidence.map(item=>({...item,passed:item.passed&&stable})),...(tool==='site_package_verify'&&result.verified?{artifact:{file:result.file,sha256:result.sha256,includeGenerated:result.includeGenerated===true}}:{})};
}
export function auditProjectEvidence(task,current,artifactHashes={}){
 const receipts=task.evidenceReceipts||[],criteria=task.acceptanceCriteria||acceptanceCriteria(task.objective,{readOnly:task.readOnly,projectType:current.projectType});
 const fresh=receipt=>receipt.projectId===current.projectId&&receipt.projectType===current.projectType&&receipt.sourceRevision===current.revision&&receipt.afterRevision===current.revision&&receipt.stable&&(!receipt.artifact||artifactHashes[receipt.artifact.file]===receipt.artifact.sha256);
 const categories=criteria.map(criterion=>{
  const records=receipts.flatMap(receipt=>receipt.evidence.filter(e=>e.category===criterion.category).map(e=>({receipt,e}))),present=records.filter(({receipt})=>fresh(receipt));
  const latest=present.at(-1),pass=latest?.e.passed===true;
  return {...criterion,status:pass?'verified':latest?'failed':records.length?'stale':'unverified',receiptIds:pass?[latest.receipt.id]:[],coverage:latest?.e.details||null,message:pass?'Verified for the recorded scope at the current source revision.':latest?'The latest check for this category failed.':records.length?'Source or package changed after this evidence was recorded.':'No trusted execution receipt establishes this category.'};
 });
 const requirements=auditRequirements(task.requirements,receipts,fresh);
 const requirementsMet=categories.filter(item=>item.required).every(item=>item.status==='verified')&&requirements.every(item=>item.status==='verified');
 const recoveries=[];
 for(const [index,action] of (task.actions||[]).entries()){
  const receipt=action.executionEvidence;if(!receipt||action.success!==false&&!action.error)continue;
  let recovery=null;
  if(receipt.code==='PROJECT_TOOL_INELIGIBLE'&&requirementsMet){recovery={status:'recovered',classification:'irrelevant_route',byReceiptIds:categories.flatMap(x=>x.receiptIds),reason:'This rejected language route was not a user requirement; the required work has current verification evidence.'};}
  else if(action.tool==='site_task'&&receipt.status==='needs_input'&&current.projectType==='python'){
   const next=(task.actions||[]).slice(index+1).find(candidate=>candidate.tool==='site_task'&&candidate.project===action.project&&candidate.script===action.script&&candidate.args?.length>(action.args?.length||0)&&candidate.inputSatisfied===true&&!candidate.informational&&candidate.success===true&&!candidate.recoverable&&candidate.exitCode===0&&candidate.executionEvidence?.executed&&candidate.executionEvidence?.projectId===current.projectId&&candidate.executionEvidence?.afterRevision===current.revision);
   if(next)recovery={status:'recovered',classification:'supplied_required_input',byActionId:next.id,byReceiptIds:[next.executionEvidence.id],verifiedRevision:current.revision,reason:'The same Python script actually exited successfully after additional input arguments were supplied. Behavior coverage remains separate.'};
  }
  else if(['site_patch','site_write','local_file_patch','local_file_write'].includes(action.tool)){
   const next=(task.actions||[]).slice(index+1).find(candidate=>candidate.success===true&&!candidate.recoverable&&!candidate.noOp&&candidate.patched!==false&&candidate.project===action.project&&candidate.file===action.file&&candidate.selectionId===action.selectionId&&['site_patch','site_write','local_file_patch','local_file_write'].includes(candidate.tool)&&candidate.executionEvidence?.projectId===current.projectId&&candidate.executionEvidence?.afterRevision===current.revision);
   if(next)recovery={status:'recovered',classification:'same_file_edit',byActionId:next.id,byReceiptIds:[next.executionEvidence.id],verifiedRevision:current.revision,reason:'A real edit of the same project file superseded the rejected edit; validation categories remain separate.'};
  }else if(receipt.operationIdentity){
   const next=(task.actions||[]).slice(index+1).find(candidate=>{const r=candidate.executionEvidence;return candidate.success===true&&!candidate.recoverable&&!candidate.error&&r?.executed&&r.success&&r.projectId===current.projectId&&r.projectType===current.projectType&&r.afterRevision===current.revision&&r.operationIdentity?.key===receipt.operationIdentity.key;});
   if(next)recovery={status:'recovered',classification:'same_operation',byActionId:next.id,byReceiptIds:[next.executionEvidence.id],operationKey:receipt.operationIdentity.key,failedRevision:receipt.sourceRevision,verifiedRevision:next.executionEvidence.sourceRevision,reason:'The same project operation executed successfully against the current artifact revision.'};
  }
  action.recovery=recovery||{status:'open',reason:'No matching successful execution at the current artifact revision.'};
  if(recovery)recoveries.push({actionId:action.id,actionIndex:index,tool:action.tool,...recovery});
 }
 return {schema:2,project:current.project,projectId:current.projectId,projectType:current.projectType,sourceRevision:current.revision,categories,requirements,recoveries,requirementsMet,functionalityVerified:requirementsMet&&categories.find(item=>item.category==='application_behavior')?.status==='verified',scope:'Only the listed acceptance criteria and recorded coverage; not a production-readiness certification.'};
}
export function evidenceSummary(audit){return audit.categories.map(item=>`${item.label}: ${item.status}${item.required?' (required)':''}${item.coverage?.tests?` — ${item.coverage.passed}/${item.coverage.tests} assertions`:''}. ${item.status==='verified'?'':item.message}`).join('\n')+'\n'+audit.scope;}
export function roleEvidenceSummary(actions,role){
 const own=actions.filter(action=>action.agentRole===role),success=own.filter(action=>action.success===true).length,failed=own.filter(action=>action.success===false).length;
 return `${success} successful tool action(s); ${failed} unsuccessful attempt(s) retained. ${own.length?'Only recorded tool receipts count as verification.':'No tool execution was recorded for this role.'} Application behavior and package verification are reported separately by the completion audit.`;
}
