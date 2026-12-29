import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProjectExecutionPolicy,commandPlan,pythonEligibility} from '../tools/project-execution-policy.mjs';
import {inspectProjectType} from '../tools/project-types.mjs';
import {acceptanceCriteria,executionReceipt,auditProjectEvidence} from '../tools/project-completion-audit.mjs';
const base={project:'fixture',projectId:'canonical',projectType:'website',revision:'r1',operationRevision:'o1',scripts:{'test-timer':'node --test timer.test.mjs',check:'node fail.mjs'},files:[{path:'app.mjs'}],pythonFiles:[]};
const totals='# tests 6\n# pass 6\n# fail 0\n# skipped 0\n# cancelled 0\n';
function action(state,script,args,result){return {id:String(Math.random()),tool:'site_task',success:result.success,executionEvidence:executionReceipt(state,state,'site_task',result,{operationIdentity:commandPlan(state,script,args).operationIdentity})};}
test('explicit manifest wins and the canonical identity and revision detect actual changes',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'vanta-policy-'));t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(path.join(dir,'vanta.project.json'),' {"version":1,"projectType":"website"}');await writeFile(path.join(dir,'main.py'),'pass');await writeFile(path.join(dir,'app.mjs'),'export const value=1;');
 const policy=createProjectExecutionPolicy({projectFolder:async()=>dir,inspectType:async()=>inspectProjectType(dir)}),a=await policy.snapshot('fixture');assert.equal(a.projectType,'website');assert.equal(pythonEligibility(a,'Package a ZIP using an installed Python helper').allowed,false);assert.equal(pythonEligibility(a,'Test the Python backend').allowed,true);
 await writeFile(path.join(dir,'app.mjs'),'export const value=2;');const b=await policy.snapshot('fixture');assert.equal(b.projectId,a.projectId);assert.notEqual(b.revision,a.revision);assert.equal(policy.bind(b,a),null);
 await writeFile(path.join(dir,'vanta.project.json'),'{"version":1,"projectType":"python"}');assert.equal(policy.bind(await policy.snapshot('fixture'),a).code,'PROJECT_CONTEXT_CHANGED');
});
test('schema rejects direct equivalent invocation and names the supported script without execution',()=>{
 assert.equal(acceptanceCriteria('Build a clear homepage in the test project.').find(x=>x.category==='pure_function_tests').required,false);
 assert.equal(acceptanceCriteria('Run its tests.').find(x=>x.category==='pure_function_tests').required,true);
 const p=commandPlan(base,'node',['--test','timer.test.mjs']);assert.equal(p.allowed,false);assert.equal(p.response.executed,false);assert.deepEqual(p.response.nextTool.arguments,{project:'fixture',script:'test-timer'});assert.equal(p.operationIdentity.key,commandPlan(base,'test-timer').operationIdentity.key);assert.equal(commandPlan(base,'test-timer',['--test']).allowed,false);assert.equal(commandPlan(base,'nonexistent').allowed,false);
 assert.equal(pythonEligibility(base,'Build Python because the ZIP helper is Python').allowed,false);
});
test('only matching recovery survives reload, and later source edits invalidate it',()=>{
 const rejected=action(base,'node',['--test','timer.test.mjs'],{success:false,executed:false,code:'PROJECT_COMMAND_SCHEMA'}),unrelated=action(base,'check',[],{success:false,exitCode:1}),passed=action(base,'test-timer',[],{success:true,exitCode:0,output:totals});
 const task={objective:'Run tests',acceptanceCriteria:acceptanceCriteria('Run tests',{readOnly:true}),actions:[rejected,unrelated,passed],evidenceReceipts:[rejected.executionEvidence,unrelated.executionEvidence,passed.executionEvidence]};
 let audit=auditProjectEvidence(task,base);assert.equal(audit.recoveries.length,1);assert.equal(rejected.recovery.byActionId,passed.id);assert.equal(unrelated.recovery.status,'open');assert.equal(audit.functionalityVerified,false);
 const saved=JSON.parse(JSON.stringify(task));assert.equal(saved.actions[0].executionEvidence.projectId,base.projectId);assert.equal(saved.actions[0].recovery.byActionId,passed.id);assert.equal(auditProjectEvidence(saved,base).recoveries.length,1);
 audit=auditProjectEvidence(saved,{...base,revision:'r2',operationRevision:'o2'});assert.equal(audit.recoveries.length,0);assert.equal(audit.categories.find(x=>x.category==='pure_function_tests').status,'stale');
});
test('formatting and DOM results never certify behavior; generation is not package verification',()=>{
 const failedCommand=executionReceipt(base,base,'final_source_check',{passed:false,sourceSyntaxPassed:true,failures:['npm test: failed']});assert.equal(failedCommand.evidence[0].passed,true);assert.deepEqual(failedCommand.evidence[0].details.failures,[]);
 const syntax=executionReceipt(base,base,'site_check',{passed:true,success:true,browserAudit:{url:'http://localhost'}}),unit=executionReceipt(base,base,'site_task',{success:true,exitCode:0,output:totals}),zip=executionReceipt(base,base,'site_package',{success:true,generated:true});
 const task={objective:'Build a timer and ZIP',evidenceReceipts:[syntax,unit,zip],actions:[]};let audit=auditProjectEvidence(task,base);assert.equal(audit.requirementsMet,false);assert.equal(audit.functionalityVerified,false);assert.equal(audit.categories.find(x=>x.category==='application_behavior').status,'unverified');assert.equal(audit.categories.find(x=>x.category==='package_verification').status,'unverified');
 task.evidenceReceipts.push(executionReceipt(base,base,'site_package_verify',{success:true,verified:true,file:'delivery.zip',sha256:'abc'}));audit=auditProjectEvidence(task,base,{'delivery.zip':'changed'});assert.equal(audit.categories.find(x=>x.category==='package_verification').status,'stale');
});
test('an irrelevant language failure is classified only after the required criteria have current evidence',()=>{
 const rejected={id:'wrong-language',success:false,executionEvidence:executionReceipt(base,base,'python_build',{success:false,executed:false,code:'PROJECT_TOOL_INELIGIBLE'})},task={objective:'Review source',actions:[rejected],evidenceReceipts:[]};assert.equal(auditProjectEvidence(task,base).recoveries.length,0);
 task.evidenceReceipts.push(executionReceipt(base,base,'final_source_check',{passed:true}));assert.equal(auditProjectEvidence(task,base).recoveries[0].classification,'irrelevant_route');assert.equal(rejected.success,false);
});

test('exact source reads recover failed observations only with current matching file evidence',()=>{
 const hash='a'.repeat(64),state={...base,files:[{path:'config.json',sha256:hash}]};
 for(const tool of ['site_read','site_excerpt','site_grep']){
  const operationIdentity={key:tool+':exact-request',projectId:state.projectId},make=(id,result)=>({id,tool,file:'config.json',project:state.project,success:result.success!==false,executionEvidence:executionReceipt(state,state,tool,result,{operationIdentity:{...operationIdentity}})});
  const failed=make('failed',{success:false,error:'Missing file',code:'PROJECT_FILE_NOT_FOUND'}),result={file:'config.json',fullFileSha256:hash,...(tool==='site_read'?{content:'{}'}:tool==='site_excerpt'?{lines:'1: {}'}:{query:'value',matches:[]})},passed=make('passed',result);
  const task={acceptanceCriteria:[],actions:[failed,passed],evidenceReceipts:[]};
  assert.equal(passed.executionEvidence.executed,false,'A source read is not a command execution.');assert.ok(passed.executionEvidence.sourceRead);
  const audit=auditProjectEvidence(task,state);assert.equal(audit.recoveries.length,1);assert.equal(failed.recovery.classification,'same_source_read');assert.equal(failed.recovery.byActionId,'passed');assert.equal(failed.success,false);assert.equal(audit.functionalityVerified,false);
  for(const change of [
   {projectId:'another'}, {revision:'changed'}, {files:[{path:'config.json',sha256:'b'.repeat(64)}]}
  ]){const copy=structuredClone(task);assert.equal(auditProjectEvidence(copy,{...state,...change}).recoveries.length,0);}
  for(const modify of [a=>a.success=false,a=>a.file='other.json',a=>a.executionEvidence.tool='site_archive_list',a=>a.executionEvidence.stable=false,a=>a.executionEvidence.operationIdentity.key='different-request',a=>delete a.executionEvidence.sourceRead]){
   const copy=structuredClone(task);modify(copy.actions[1]);assert.equal(auditProjectEvidence(copy,state).recoveries.length,0);
  }
  const foreign=structuredClone(task);foreign.actions[0].executionEvidence.projectId='other';assert.equal(auditProjectEvidence(foreign,state).recoveries.length,0);
  for(const update of [{textRead:false},{exists:false},{requestedReadCompleted:false},{executed:false},{resolvedTool:'site_archive_list'},{fullFileSha256:'b'.repeat(64)},{success:false}])assert.equal(executionReceipt(state,state,tool,{...result,...update},{operationIdentity}).sourceRead,undefined);
 }
});
