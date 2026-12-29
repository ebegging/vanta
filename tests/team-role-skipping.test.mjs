import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {roleSkipReason,currentEvidenceHandoff} from '../tools/team-efficiency-policy.mjs';
import {executionReceipt,auditProjectEvidence} from '../tools/project-completion-audit.mjs';
import {createMissingFileReadGuard} from '../tools/failed-call-guard.mjs';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(root,'server.mjs'),'utf8');
function actual(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a);return source.slice(a,b);}
const roles=['orchestrator','researcher','coder','tester','reviewer','improver'].map(id=>({id,name:id}));
function fixture({readOnly=false,workflowMode='full',review=[],changed=false,failed=false,unavailable=false}={}){
 const calls=[],events=[],receipts=[],state={projectId:'fixture',project:'fixture',projectType:'application',revision:'r1',files:[],scripts:{}};
 const task={id:'team',type:'project',project:'fixture',projectType:'application',objective:'Inspect the existing source.',readOnly,workflowMode,steps:roles.map(role=>({...role,status:'pending',output:''})),actions:[],requirements:[],evidenceReceipts:receipts,acceptanceCriteria:[{category:'source_syntax',required:true}],model:'fixture',status:'queued'};
 let checks=0;
 const noop=async()=>{};
 const context=vm.createContext({AbortController,Date,Error,Map,path,TEAM_ROLES:roles,teamControllers:new Map(),projectsDir:path.join(root,'projects'),roleSkipReason,currentEvidenceHandoff,auditProjectEvidence,
  bindRunControl:()=>{},teamRunControl:()=>({}),runCheckpoint:noop,createActivity:()=>({}),beginChangeReport:noop,finishChangeReport:noop,
  lstat:async()=>({isDirectory:()=>true,isSymbolicLink:()=>false}),projectTypeDetails:async()=>({}),chooseSimpleEditRoute:()=>null,simpleEditHandoff:()=>'',
  refreshProjectIdentity:async()=>{task.projectState={...state};return {...state};},taskSourceSnapshot:async()=>({...state}),
  retainProjectReceipt:(_task,before,after,name,result)=>receipts.push(executionReceipt(before,after,name,result)),
  checkProjectFilesRaw:async()=>{checks++;return {passed:!failed,checks:['main.js: syntax OK'],failures:failed?['Syntax failed']:[],skipped:unavailable?['No interpreter']:[]};},
  activityBegin:()=>({}),activityEnd:()=>{},activityFinish:()=>{},finishTeamControl:()=>{},
  teamEvent:async(_task,message,role)=>events.push({message,role}),
  agentRole:async(_task,role,notes)=>{
   calls.push({role:role.id,notes});const step=task.steps.find(item=>item.id===role.id);Object.assign(step,{status:'completed',calls:0,output:'Recorded observations.'});
   if(role.id==='reviewer'){if(review!==null)task.review={projectId:state.projectId,revision:state.revision,findings:review};if(changed)state.revision='r2';}
   return role.id+' observations';
  },
  reconcileTeamValidation:task=>{task.pendingToolActions=[];},wantsPackagedOutput:()=>false,evidenceSummary:()=>'',agentMemory:{projects:{}},saveAgentMemory:noop,
  closeInteractiveBrowser:()=>{},projectInspectionReuse:{forget:()=>{}},missingFileReads:createMissingFileReadGuard(),pythonPipelinePromise:null,saveTeams:noop
 });
 vm.runInContext([actual('async function checkProjectFiles(task)', '\nasync function boundedProjectChecks'),actual('async function refreshTeamEvidence(task,signal)', '\nasync function runTeam'),actual('async function runTeam(task)', '\nconst teamJobs')].join('\n'),context);
 return {task,calls,events,receipts,state,context,checks:()=>checks,run:()=>context.runTeam(task)};
}

test('runTeam never invokes read-only implementation roles and saves explicit skipped audit reasons',async()=>{
 for(const workflowMode of ['full','adaptive']){
  const f=fixture({readOnly:true,workflowMode});await f.run();assert.notEqual(f.task.status,'failed',f.task.error);
  for(const id of ['coder','improver']){assert.equal(f.calls.some(call=>call.role===id),false);const step=f.task.steps.find(step=>step.id===id);assert.equal(step.status,'skipped');assert.match(step.reason,/Read-only/);assert.equal(step.calls,0);assert.ok(step.endedAt);assert.ok(f.events.some(event=>event.role===id&&/skipped/.test(event.message)));}
  assert.ok(f.calls.some(call=>call.role==='reviewer'));assert.ok(f.checks()>=1,'Final validation still runs.');
 }
});

test('runTeam skips the extra improvement turn only for clean review and stable passing validation',async()=>{
 const f=fixture();await f.run();assert.notEqual(f.task.status,'failed',f.task.error);assert.deepEqual(f.calls.map(call=>call.role),['orchestrator','researcher','coder','tester','reviewer']);
 assert.equal(f.task.steps.at(-1).status,'skipped');assert.match(f.task.steps.at(-1).reason,/zero findings/);assert.equal(f.checks(),2,'Pre-review and final validation both execute.');
 assert.match(f.calls.find(call=>call.role==='reviewer').notes,/"sourceRevision":"r1"/);
 assert.equal(f.task.currentEvidenceHandoff[0].sourceRevision,'r1');assert.equal(f.task.currentEvidenceHandoff[0].passed,true);assert.equal(f.task.currentEvidenceHandoff[0].buildId,null);assert.ok(f.task.currentEvidenceHandoff[0].checks.length);
});

test('runTeam retains improvement for findings, missing reviews, source changes, failures and unavailable checks',async()=>{
 for(const options of [{review:[{message:'Fix the bug'}]},{review:null},{changed:true},{failed:true},{unavailable:true}]){
  const f=fixture(options);await f.run();assert.notEqual(f.task.status,'failed',f.task.error);assert.ok(f.calls.some(call=>call.role==='improver'),JSON.stringify(options));assert.equal(f.task.steps.at(-1).status,'completed');
 }
});

test('validation tags the revision checked and cannot reuse evidence when source changes mid-check',async()=>{
 const f=fixture();f.task.projectAuditVersion=2;f.context.checkProjectFilesRaw=async()=>{f.state.revision='r2';return {passed:true,checks:['syntax'],failures:[],skipped:[]};};
 const result=await f.context.checkProjectFiles(f.task);assert.equal(result.sourceRevision,'r1');assert.equal(result.afterRevision,'r2');assert.equal(result.sourceStable,false);assert.equal(f.receipts[0].stable,false);assert.deepEqual(currentEvidenceHandoff(f.task,f.state),[]);
});
