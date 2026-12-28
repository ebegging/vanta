// Deterministic summaries of execution receipts. Never infer success from model prose.
const terminal=new Set(['completed','stopped','cancelled','failed','interrupted','needs_fixes','awaiting_approval','applied','rejected']);
const roles={orchestrator:'Planning',researcher:'Research',coder:'Coding',tester:'Testing',reviewer:'Review',improver:'Improvement'};
const causes={
 CANCEL_REQUESTED:['Cancellation requested','Vanta received a cancellation request. Recorded work is retained; unfinished work is not marked complete.','Review the retained work, then explicitly retry or continue the unfinished task.'],
 CLIENT_DISCONNECTED:['Chat connection lost','The browser connection closed before the response finished. Vanta stopped the associated run.','Reconnect to Vanta and inspect saved work before continuing.'],
 CHAT_DELETED:['Chat deleted','The chat was deleted while its response was running.','Inspect any saved files before starting another task.'],
 SERVER_RESTART:['Vanta restarted','Vanta restarted while this job was active. It did not automatically resume changes.','Review the saved receipts and explicitly retry the unfinished work.'],
 MODEL_CONTEXT_BUDGET:['Model context exceeded','The request could not fit the model context while preserving required evidence.','Continue with one concrete remaining step and the relevant saved evidence, or choose a supported larger context.'],
 MODEL_IDLE_TIMEOUT:['Model stopped sending data','The model request reached its idle deadline without new data. Silence alone does not establish why inference stopped.','Check the local model service and retry a smaller verified step.'],
 MODEL_OUTPUT_LIMIT:['Response length reached','The model response ended at its output limit before a finished answer was recorded.','Continue from the saved result with one specific remaining step.'],
 CHAT_SAVE_FAILED:['Chat could not be saved','The run ended, but saving its chat history failed. The current on-screen result may not survive a reload.','Resolve the storage error and preserve the visible result before reloading.'],
};
const list=value=>Array.isArray(value)?value:[];
const integer=value=>Number.isFinite(value)&&value>=0?Math.floor(value):0;
const clean=value=>String(value??'').replace(/\x1b\[[0-9;]*m/g,'').replace(/\bBearer\s+[^\s"',;]+/gi,'Bearer [redacted]').replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{8,}/g,'[redacted]').replace(/((?:password|token|api[_-]?key|secret)\s*[=:]\s*)[^\s,;]+/gi,'$1[redacted]').slice(0,1500);

export function explainRun(owner={}, {historical=false,redact=value=>value}={}){
 if(owner.team)return explainRun({...owner.team,actions:owner.team.actions||owner.actions,stopCause:owner.stopCause||owner.team.stopCause,error:owner.error||owner.team.error,errorCode:owner.errorCode||owner.team.errorCode},{historical,redact});
 const state=owner.status||owner.responseState;
 if(!terminal.has(state))return null;
 const safe=value=>clean(redact(clean(value))),steps=list(owner.steps),actions=list(owner.actions),activity=owner.activity||{};
 const completedRoles=steps.filter(s=>s.status==='completed').map(s=>roles[s.id]||safe(s.name||s.id));
 const remainingRoles=steps.filter(s=>!['completed','skipped'].includes(s.status)).map(s=>({role:roles[s.id]||safe(s.name||s.id),status:s.status||'unrecorded'}));
 const lastRole=steps.findLast(s=>s.startedAt||['running','completed','failed','cancelled','interrupted'].includes(s.status));
 const lastEvent=list(activity.events).at(-1);
 const failed=actions.filter(a=>!['stopped','cancelled'].includes(a.status)&&(a.success===false||a.error||['failed','interrupted'].includes(a.status)));
 const unresolved=Array.isArray(owner.pendingToolActions)?owner.pendingToolActions:failed.filter(a=>a.recovery?.status!=='recovered');
 const validation=owner.validation||owner.originalFiles?.validation||{};
 const failures=list(validation.failures),skipped=list(validation.skipped),checks=list(validation.checks);
 const pendingJobs=list(owner.codingJobs).filter(j=>['queued','running','cancelling'].includes(j.status));
 const workflowIncomplete=owner.workflow&&owner.workflow.status!=='completed';
 const pending=remainingRoles.length||unresolved.length||failures.length||validation.passed===false||pendingJobs.length||workflowIncomplete||owner.projectEvidence?.requirementsMet===false||owner.hosting?.verified===false;
 const stop=owner.stopCause||owner.control?.stopCause;
 const reasonCode=owner.errorCode==='CHAT_SAVE_FAILED'?owner.errorCode:stop?.code||owner.errorCode;
 const known=causes[reasonCode];
 const cancelled=['stopped','cancelled'].includes(state)&&reasonCode!=='CHAT_SAVE_FAILED',failedRun=['failed','interrupted'].includes(state)||reasonCode==='CHAT_SAVE_FAILED';
 let status=cancelled?'cancelled':failedRun?'failed':state==='awaiting_approval'?'awaiting_approval':state==='needs_fixes'||pending?'incomplete':state==='rejected'?'rejected':'completed';
 let title=known?.[0]||(cancelled?'Run cancelled':failedRun?'Run interrupted':status==='awaiting_approval'?'Ready for review':status==='incomplete'?'Run ended with unfinished work':status==='rejected'?'Candidate rejected':'Response completed');
 let reason=known?.[1]||(cancelled?'The run is recorded as cancelled, but its initiating cause was not recorded.':failedRun?owner.error?'The run ended with the recorded error below.':'The run ended without a recorded diagnostic.':status==='awaiting_approval'?'A candidate is staged for review. Production files and the installed executable have not been updated by this proposal.':status==='incomplete'?'Execution ended with unresolved work or verification gaps listed below.':status==='rejected'?'The proposed candidate was rejected.':'The response or workflow reached its recorded terminal state. This alone does not prove the whole objective was met.');
 const code=reasonCode||(cancelled?'CANCELLATION_CAUSE_UNRECORDED':failedRun?owner.error?'RECORDED_EXECUTION_ERROR':'RUN_ERROR_UNRECORDED':status==='incomplete'?'WORK_REMAINS':status==='awaiting_approval'?'AWAITING_REVIEW':'RESPONSE_COMPLETED');
 const next=known?.[2]||(status==='completed'?'Review the reported output and verification scope before relying on it.':status==='awaiting_approval'?'Review the candidate changes and recorded checks before approving installation.':status==='incomplete'?'Address the listed unresolved work, then rerun the missing or failed checks.':'Inspect the last operation and recorded diagnostics, then continue from saved work.');
 const changes=owner.changeReport;
 const written=[...new Set(actions.filter(a=>a.success===true&&a.kind==='write'&&!a.noOp&&!['site_create','site_clone'].includes(a.tool)).map(a=>a.savedTo||a.path||a.file).filter(Boolean))];
 const scope=owner.type==='analysis'?'Analysis response only; implementation, runtime behavior and factual correctness are not established by finishing the role sequence.':owner.readOnly?'Read-only review; no implementation claim.':owner.projectEvidence?.scope||'Only recorded checks and changes are reported. Model statements and successful commands alone do not establish feature correctness.';
 const issues=[...new Set([owner.error,...failures,...unresolved.map(a=>a.error||a.message||a.tool||a.status),...list(owner.workflow?.blockers).map(b=>b.message),...(owner.hosting?.verified===false?[owner.hosting.message]:[])].filter(Boolean).map(safe))];
 const gaps=[...skipped.map(x=>'Skipped: '+safe(x)),...list(owner.projectEvidence?.categories).filter(c=>c.required&&c.status!=='verified').map(c=>safe(c.label)+': '+safe(c.status)),...remainingRoles.map(s=>s.role+': '+s.status)];
 if(!checks.length&&!list(owner.evidenceReceipts).length)gaps.push('No verification check receipts were recorded.');
 if(pendingJobs.length)gaps.push(pendingJobs.length+' delegated coding job(s) still active; their final changes are not yet verified.');
 if(workflowIncomplete)gaps.push('Build workflow: '+safe(owner.workflow.status||'unrecorded')+'.');
 const started=activity.startedAt||owner.createdAt,ended=activity.endedAt||owner.completedAt||owner.control?.changedAt||owner.updatedAt;
 const durationMs=Number.isFinite(owner.responseDurationMs)?owner.responseDurationMs:Number.isFinite(Date.parse(started))&&Number.isFinite(Date.parse(ended))?Math.max(0,Date.parse(ended)-Date.parse(started)):null;
 return {schema:1,status,title,reason,reasonCode:safe(code),causeSource:stop?.source||null,causeRecordedAt:stop?.at||null,derivedFromHistory:historical,endedAt:ended||null,durationMs,lastRole:lastRole?roles[lastRole.id]||safe(lastRole.name||lastRole.id):null,lastOperation:lastEvent?safe(lastEvent.label||lastEvent.tool):null,completedRoles,remainingRoles,completedActions:actions.filter(a=>a.success===true&&!a.recoverable).length,failedAttempts:failed.length,unresolvedActions:unresolved.length,checks:{recorded:checks.length,failed:failures.length,skipped:skipped.length,validationPassed:typeof validation.passed==='boolean'?validation.passed:null},changes:changes?{files:integer(changes.files),added:integer(changes.added),removed:integer(changes.removed),unmeasuredFiles:integer(changes.unmeasuredFiles),incomplete:changes.incomplete===true,reportId:changes.id||null,scope:'Observed net changes; concurrent external edits cannot be attributed.'}:{files:written.length,added:null,removed:null,incomplete:true,scope:'Successful write receipts only; line changes were not measured.'},issues,gaps,scope,nextAction:next};
}

export function outcomeText(outcome){
 if(!outcome)return '';
 return [outcome.title,outcome.reason,'Reason code: '+outcome.reasonCode,...(outcome.lastRole?['Last role: '+outcome.lastRole]:[]),'Recorded work: '+outcome.completedActions+' completed tool action(s); '+outcome.changes.files+' changed file(s).',...(outcome.remainingRoles.length?['Unfinished roles: '+outcome.remainingRoles.map(s=>s.role+' ('+s.status+')').join(', ')]:[]),...outcome.issues,...outcome.gaps,outcome.scope,'Next: '+outcome.nextAction].join('\n\n');
}
