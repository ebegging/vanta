import {test} from 'node:test';
import assert from 'node:assert/strict';
import {explainRun,outcomeText} from '../tools/run-outcome.mjs';
import {createRunControl} from '../tools/run-control.mjs';

test('explicit cancellation retains its initiating cause through finalization',()=>{
 const control=createRunControl();control.recordStopCause({code:'CANCEL_REQUESTED',source:'chat_cancel_api'});control.recordStopCause({code:'CLIENT_DISCONNECTED',source:'chat_connection'});
 const report=explainRun({responseState:'stopped',control:control.snapshot(),steps:[{id:'orchestrator',status:'completed'},{id:'researcher',status:'cancelled'},{id:'coder',status:'pending'}]});
 control.finish(report);assert.equal(control.snapshot().message,'Cancellation requested');assert.equal(control.snapshot().stopCause.source,'chat_cancel_api');assert.equal(report.reasonCode,'CANCEL_REQUESTED');assert.equal(report.lastRole,'Research');assert.deepEqual(report.completedRoles,['Planning']);assert.equal(report.remainingRoles.length,2);assert.match(outcomeText(report),/Coding \(pending\)/);
});
test('legacy aborted receipts do not invent a human cancellation or contradiction diagnosis',()=>{
 const report=explainRun({status:'cancelled',error:'aborted'},{historical:true});assert.equal(report.reasonCode,'CANCELLATION_CAUSE_UNRECORDED');assert.equal(report.causeSource,null);assert.match(report.reason,/not recorded/);assert.equal(report.derivedFromHistory,true);assert.doesNotMatch(report.reason,/user|memory|contradiction/i);
});
test('active and paused work has no termination report',()=>{
 for(const status of ['queued','running',undefined])assert.equal(explainRun({status,control:{state:'paused'}}),null);
});
test('model prose cannot override failed checks, pending roles or unresolved operations',()=>{
 const report=explainRun({status:'completed',content:'Everything is production ready. All tests passed.',thinking:'PRIVATE_REASONING_SENTINEL',validation:{passed:false,checks:['syntax'],failures:['actual assertion failed'],skipped:['runtime unavailable']},steps:[{id:'tester',status:'pending'}],actions:[{tool:'site_task',success:false,error:'exit 1'}]});
 assert.equal(report.status,'incomplete');assert.equal(report.checks.failed,1);assert.equal(report.completedActions,0);assert.equal(report.unresolvedActions,1);assert.match(report.gaps.join('\n'),/runtime unavailable/);assert.doesNotMatch(JSON.stringify(report),/PRIVATE_REASONING_SENTINEL|Everything is production ready/);
});
test('recovered failures stay visible without becoming unresolved again; changes use measured receipts',()=>{
 const report=explainRun({status:'completed',actions:[{tool:'site_task',success:false,error:'old failed attempt',recovery:{status:'recovered'}},{tool:'site_task',success:true}],validation:{passed:true,checks:['syntax'],failures:[],skipped:[]},changeReport:{id:'report-1',files:2,added:7,removed:3,unmeasuredFiles:1,incomplete:true}});
 assert.equal(report.status,'completed');assert.equal(report.failedAttempts,1);assert.equal(report.unresolvedActions,0);assert.equal(report.changes.added,7);assert.equal(report.changes.unmeasuredFiles,1);assert.equal(report.changes.incomplete,true);assert.equal(report.checks.recorded,1);assert.match(report.scope,/successful commands alone/);
});
test('analysis completion does not claim implementation or correct reasoning',()=>{
 const report=explainRun({status:'completed',type:'analysis',steps:[{id:'improver',status:'completed'}],actions:[]});assert.equal(report.status,'completed');assert.match(report.scope,/factual correctness are not established/);assert.match(report.gaps.join('\n'),/No verification/);assert.equal(report.changes.added,null);
});
test('known context errors have actionable explanations and retain redacted diagnostics',()=>{
 const report=explainRun({responseState:'interrupted',errorCode:'MODEL_CONTEXT_BUDGET',error:'Protected evidence cannot fit. Bearer fixture-sensitive-value'});assert.equal(report.status,'failed');assert.match(report.reason,/context/);assert.match(report.nextAction,/one concrete/);assert.doesNotMatch(JSON.stringify(report),/fixture-sensitive-value/);assert.match(report.issues.join(' '),/\[redacted\]/);
});
test('pending proposals are not represented as installed updates',()=>{
 const report=explainRun({status:'awaiting_approval',type:'self-improve',validation:{passed:true,checks:['syntax']}});assert.equal(report.status,'awaiting_approval');assert.match(report.reason,/have not been updated/);assert.match(report.nextAction,/before approving/);
});
test('active delegated jobs and unverified hosting keep completion qualified',()=>{
 const report=explainRun({responseState:'completed',codingJobs:[{status:'running'}],hosting:{verified:false,message:'Deployment not verified.'}});assert.equal(report.status,'incomplete');assert.match(report.gaps.join(' '),/still active/);assert.ok(report.issues.includes('Deployment not verified.'));
});
test('chat persistence failure takes precedence even after a team completed',()=>{
 const report=explainRun({responseState:'interrupted',errorCode:'CHAT_SAVE_FAILED',error:'disk full',team:{status:'completed',type:'analysis'}});assert.equal(report.status,'failed');assert.equal(report.title,'Chat could not be saved');assert.match(report.nextAction,/before reloading/);
});
test('chat team reports retain actual tools and do not count directory creation as a file',()=>{
 const report=explainRun({responseState:'completed',team:{status:'completed'},actions:[{tool:'site_create',kind:'write',success:true,savedTo:'projects/demo'},{tool:'site_write',kind:'write',success:true,savedTo:'projects/demo/main.py'},{tool:'site_read',success:true,savedTo:'projects/demo/readme.md'}]});assert.equal(report.completedActions,3);assert.equal(report.changes.files,1);
});
test('a restart is identified only when the startup recovery recorded it',()=>{
 const report=explainRun({status:'interrupted',stopCause:{code:'SERVER_RESTART',source:'startup_recovery',at:'2026-01-01T00:00:00Z'}});assert.equal(report.reasonCode,'SERVER_RESTART');assert.match(report.reason,/did not automatically resume/);
});
test('explicitly stopped tool operations are not relabelled as failed attempts',()=>{
 const report=explainRun({status:'cancelled',actions:[{tool:'python_run',status:'stopped',success:false,error:'Cancelled operation.'}]});assert.equal(report.failedAttempts,0);assert.equal(report.completedActions,0);
});
