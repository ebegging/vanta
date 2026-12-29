import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scopeRoleTools,roleCallAllowed,roleSkipReason,currentEvidenceHandoff} from '../tools/team-efficiency-policy.mjs';
const tool=(name,actions)=>({type:'function',function:{name,parameters:{properties:{...(actions?{action:{enum:actions}}:{})}}}});
const tools=[tool('site_read'),tool('site_write'),tool('site_task'),tool('python_project',['inspect','build','verify']),tool('python_environment',['prepare','status']),tool('git_repository',['status','diff','log','commit']),tool('python_run'),tool('local_file_patch'),tool('task_requirements'),tool('local_file_android',['inspect','release'])];
test('inspection roles retain observations but cannot dispatch hidden mutating actions',()=>{
 for(const role of ['orchestrator','researcher','reviewer']){const scoped=scopeRoleTools(tools,role);assert.ok(roleCallAllowed(scoped,'site_read',{}));assert.ok(roleCallAllowed(scoped,'python_project',{action:'inspect'}));for(const action of ['build','verify'])assert.equal(roleCallAllowed(scoped,'python_project',{action}),false);assert.equal(roleCallAllowed(scoped,'git_repository',{action:'commit'}),false);assert.equal(roleCallAllowed(scoped,'python_environment',{action:'prepare'}),false);for(const name of ['site_write','site_task','python_run','local_file_patch'])assert.equal(roleCallAllowed(scoped,name,{}),false);}
 for(const role of ['coder','tester','improver'])assert.equal(scopeRoleTools(tools,role),tools);
 assert.deepEqual(tools[3].function.parameters.properties.action.enum,['inspect','build','verify']);
});
test('read-only adaptive reviews skip implementation; requested execution retains testing',()=>{
 const task={type:'local-edit',readOnly:true};for(const role of ['coder','tester','improver'])assert.ok(roleSkipReason(task,role));for(const role of ['orchestrator','researcher','reviewer'])assert.equal(roleSkipReason(task,role),null);
 assert.equal(roleSkipReason({...task,executionRequested:true},'tester'),null);
 for(const type of ['local-edit','project','analysis'])for(const workflowMode of ['full','adaptive'])for(const role of ['coder','improver'])assert.ok(roleSkipReason({...task,type,workflowMode},role));
 assert.equal(roleSkipReason({...task,workflowMode:'full'},'tester'),null);
});
test('inspection stages retain research provenance and connection diagnosis without external mutations',()=>{
 const names=['research_inspect','research_tables','research_changes','integration_status','knowledge_collections','noca_schema','cloudflare_migration_status','cloudflare_dns_records','cloudflare_registrar_status','cloudflare_preflight'];
 const scoped=scopeRoleTools([...names.map(name=>tool(name)),tool('cloudflare_deploy'),tool('cloudflare_dns_update'),tool('noca_request')],'researcher');
 for(const name of names)assert.ok(roleCallAllowed(scoped,name,{}),name);
 for(const name of ['cloudflare_deploy','cloudflare_dns_update','noca_request'])assert.equal(roleCallAllowed(scoped,name,{}),false);
});
const current={projectId:'fixture',projectType:'python',revision:'r1'};
const good=()=>({type:'project',review:{projectId:'fixture',revision:'r1',findings:[]},validation:{passed:true,skipped:[],failures:[],sourceRevision:'r1',sourceStable:true},actions:[],projectEvidence:{projectId:'fixture',sourceRevision:'r1',requirementsMet:true,categories:[{required:true,status:'verified'}]}});
test('clean prose is insufficient to skip improvement; explicit findings and current independent evidence required',()=>{
 assert.ok(roleSkipReason(good(),'improver',current));
 assert.ok(roleSkipReason({...good(),workflowMode:'full'},'improver',current));
 for(const change of [{type:'self-improve'},{type:'local-edit'},{review:null},{review:{projectId:'fixture',revision:'r1',findings:[{message:'bug'}]}},{review:{projectId:'fixture',revision:'r1',findings:{length:0}}},{validation:{passed:false}},{validation:{passed:true,skipped:['not checked']}},{validation:{...good().validation,sourceRevision:'old'}},{validation:{...good().validation,sourceStable:false}},{validation:{...good().validation,failures:['failed check']}},{projectEvidence:{...good().projectEvidence,requirementsMet:false}},{actions:[{success:false,error:'actual failure'}]},{review:{projectId:'fixture',revision:'old',findings:[]}}])assert.equal(roleSkipReason({...good(),...change},'improver',current),null);
 assert.equal(roleSkipReason(good(),'improver',{...current,revision:'r2'}),null);
});

test('check handoffs carry compact revision and build summaries, never stale or failed evidence',()=>{
 const receipt={id:'check',tool:'python_project',executed:true,success:true,stable:true,...current,sourceRevision:'r1',afterRevision:'r1',artifact:{file:'app.exe',sha256:'hash',buildId:'build-1'},evidence:[{category:'application_behavior',passed:true,details:{checks:12,scope:'Packaged assertions'}}]};
 const task={evidenceReceipts:[receipt]},hashes={'app.exe':'hash'},summary=currentEvidenceHandoff(task,current,hashes)[0];
 assert.equal(summary.sourceRevision,'r1');assert.equal(summary.passed,true);assert.equal(summary.buildId,'build-1');assert.equal(summary.checks[0].checks,12);
 summary.artifact.sha256='mutated';assert.equal(receipt.artifact.sha256,'hash');
 for(const change of [{executed:false},{success:false},{stable:false},{projectId:'other'},{projectType:'other'},{sourceRevision:'old'},{afterRevision:'new'}])assert.deepEqual(currentEvidenceHandoff({evidenceReceipts:[{...receipt,...change}]},current,hashes),[]);
 assert.deepEqual(currentEvidenceHandoff(task,current,{'app.exe':'changed'}),[]);
 const large={...receipt,artifact:undefined,evidence:[{category:'source_syntax',passed:true,details:{checks:Array(1000).fill('x'.repeat(1000)),scope:'s'.repeat(1000)}}]};
 const compact=currentEvidenceHandoff({evidenceReceipts:[large]},current)[0];assert.equal(compact.buildId,null);assert.equal(compact.checks[0].checks.length,8);assert.equal(compact.checks[0].checksTruncated,true);assert.equal(compact.checks[0].scope.length,400);assert.ok(JSON.stringify(compact).length<3000);
});

test('resolved edit handoffs do not force improvement after clean current review; pending handoffs still do',()=>{
 const action={success:false,recoverable:true,code:'TEAM_ROLE_HANDOFF',handoff:{pending:false}};
 assert.ok(roleSkipReason({...good(),actions:[action]},'improver',current));
 for(const handoff of [{pending:true},{},undefined])assert.equal(roleSkipReason({...good(),actions:[{...action,handoff}]},'improver',current),null);
 assert.equal(roleSkipReason({...good(),review:null,actions:[action]},'improver',current),null);
});
test('handoffs reuse only exact current source and artifact receipts without synthesizing execution',()=>{
 const receipt={id:'receipt',at:'date',tool:'python_project',executed:true,success:true,stable:true,...current,sourceRevision:'r1',afterRevision:'r1',artifact:{file:'fixture.exe',sha256:'hash'},evidence:[{category:'application_behavior',passed:true,details:{checks:10}}]},task={evidenceReceipts:[receipt]};
 const results=currentEvidenceHandoff(task,current,{'fixture.exe':'hash'});assert.equal(results.length,1);assert.equal(results[0].previousExecution,true);assert.equal(results[0].receiptId,'receipt');assert.equal(results[0].checks[0].checks,10);assert.equal(currentEvidenceHandoff(task,current,{}).length,0);assert.equal(currentEvidenceHandoff(task,{...current,revision:'r2'},{'fixture.exe':'hash'}).length,0);assert.equal(task.evidenceReceipts.length,1);
});
