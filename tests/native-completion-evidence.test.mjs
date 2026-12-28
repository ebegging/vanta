import {test} from 'node:test';
import assert from 'node:assert/strict';
import {acceptanceCriteria,executionReceipt,auditProjectEvidence,projectVerificationTools,projectVerificationGuidance,sourceArchiveRequested} from '../tools/project-completion-audit.mjs';
import {pythonCommandPlan} from '../tools/project-execution-policy.mjs';
const state={project:'fixture',projectId:'id',projectType:'python',revision:'current',operationRevision:'current'};
const nativeArtifact={schema:1,kind:'native',buildId:'11111111-1111-1111-1111-111111111111',file:'registered/dist/app.exe',sha256:'a'.repeat(64),sourceFingerprint:'b'.repeat(64)};
const smoke=()=>({success:true,sourceVerified:true,functionalityVerified:true,nativeArtifact,checks:2,report:{passed:true,checks:[{name:'add',passed:true},{name:'reload',passed:true}]},commandResult:{success:true,exitCode:0},coverage:'Explicit packaged application checks only.'});
const task=receipts=>({actions:[],acceptanceCriteria:acceptanceCriteria('Build an EXE and execute its packaged smoke-test.',{projectType:'python'}).filter(c=>['application_behavior','package_verification'].includes(c.category)),evidenceReceipts:receipts});
const hashes={[nativeArtifact.file]:nativeArtifact.sha256};
test('Python packaged smoke aliases are supported without accepting arbitrary command arguments',()=>{
 const project={...state,files:[{path:'main.py'}]};
 for(const script of ['smoke','verify:exe']){
  assert.equal(pythonCommandPlan(project,script,[]).allowed,true);
  assert.equal(pythonCommandPlan(project,script,['--arbitrary']).allowed,false);
 }
 assert.equal(pythonCommandPlan({...project,files:[]},'smoke',[]).allowed,false);
});

test('Python native tasks expose native verification and keep ZIP tools for requested ZIP delivery',()=>{
 const tools=['site_task','site_package','site_package_verify','python_project','python_smoke'].map(name=>({function:{name}}));
 assert.deepEqual(projectVerificationTools(tools,'python','Build an EXE').map(t=>t.function.name),['site_task','python_project','python_smoke']);
 assert.equal(projectVerificationTools(tools,'python','Build an EXE and source ZIP').length,5);
 assert.equal(projectVerificationTools(tools,'website','Build a website').length,5);
 assert.match(projectVerificationGuidance('python'),/python_project action="verify"/);
 assert.doesNotMatch(projectVerificationGuidance('python'),/use site_behavior_test with actual selectors/);
});

test('native completion requires executed current-source self-tests and independently validated artifact hashes',()=>{
 for(const tool of ['python_project','python_smoke','site_task']){
  const s=smoke(),result=tool==='python_smoke'?s:{success:true,smoke:s};
  const receipt=executionReceipt(state,state,tool,result),t=task([receipt]);
  assert.equal(receipt.executed,true);
  assert.equal(auditProjectEvidence(t,state,hashes).functionalityVerified,true);
  assert.equal(auditProjectEvidence(t,state,{}).requirementsMet,false);
  assert.equal(auditProjectEvidence(t,state,{[nativeArtifact.file]:'changed'}).requirementsMet,false);
  assert.equal(auditProjectEvidence(t,{...state,revision:'changed'},hashes).requirementsMet,false);
 }
});

test('unrequested ZIP cleanup does not invent an archive deliverable or weaken native acceptance',()=>{
 const objectives=[
  'Build one standalone EXE. Remove stale build IDs and the unrequested ZIP listing.',
  'Build an EXE, not a source ZIP. No source ZIP is needed.',
  'Build an EXE without a source ZIP.',
  'Build an EXE. Do not create a ZIP.',
  'Build an EXE. A source ZIP is not required.',
  'Build an EXE. Omit the old ZIP listing.'
 ];
 for(const objective of objectives){
  assert.equal(sourceArchiveRequested(objective),false,objective);
  const criteria=acceptanceCriteria(objective,{projectType:'python'}).filter(c=>c.category==='package_verification');
  assert.deepEqual(criteria[0].requiredKinds,['native'],objective);
  const t={...task([]),acceptanceCriteria:criteria};
  assert.equal(auditProjectEvidence(t,state,hashes).requirementsMet,false);
  t.evidenceReceipts=[executionReceipt(state,state,'python_smoke',smoke())];
  assert.equal(auditProjectEvidence(t,state,hashes).requirementsMet,true);
 }
 const tools=['python_project','site_package','site_package_verify'].map(name=>({function:{name}}));
 assert.deepEqual(projectVerificationTools(tools,'python',objectives[0]).map(t=>t.function.name),['python_project']);
});

test('an excluded ZIP mention does not clear another requested archive deliverable',()=>{
 for(const objective of [
  'Remove the unrequested ZIP listing, then deliver an EXE and source ZIP.',
  'Do not create a ZIP of logs. Build an EXE and a source ZIP.',
  'Build an EXE and source ZIP. Omit the old ZIP listing.'
 ]){
  assert.equal(sourceArchiveRequested(objective),true,objective);
  const criteria=acceptanceCriteria(objective,{projectType:'python'}).filter(c=>c.category==='package_verification');
  assert.deepEqual(criteria[0].requiredKinds,['native','source_zip']);
  assert.equal(auditProjectEvidence({...task([executionReceipt(state,state,'python_smoke',smoke())]),acceptanceCriteria:criteria},state,hashes).requirementsMet,false);
 }
});

test('compilation, printed claims, failed or empty smoke tests and stale source cannot verify behavior',()=>{
 const cases=[{success:true,artifactVerified:true,functionalityVerified:true},
  ...[s=>s.commandResult.exitCode=1,s=>s.commandResult.success=false,s=>s.checks=0,s=>s.report.passed=false,s=>s.sourceVerified=false,s=>s.success=false,s=>s.functionalityVerified=false].map(edit=>{const s=smoke();edit(s);return {success:true,smoke:s};})];
 for(const value of cases)assert.equal(auditProjectEvidence(task([executionReceipt(state,state,'python_project',value)]),state,hashes).requirementsMet,false);
 assert.equal(auditProjectEvidence(task([executionReceipt(state,{...state,revision:'changed'},'python_project',{success:true,smoke:smoke()})]),state,hashes).requirementsMet,false);
});

test('a later failed native self-test supersedes a passing one at the same revision',()=>{
 const good=executionReceipt(state,state,'python_smoke',smoke()),bad=smoke();bad.success=false;bad.commandResult.exitCode=1;
 const audit=auditProjectEvidence(task([good,executionReceipt(state,state,'python_smoke',bad)]),state,hashes);
 assert.equal(audit.functionalityVerified,false);assert.equal(audit.categories[0].status,'failed');
});

test('source ZIP and native executable evidence cannot substitute for each other',()=>{
 const zip=executionReceipt(state,state,'site_package_verify',{success:true,verified:true,file:'source.zip',sha256:'z',secretScan:{status:'passed'}});
 assert.equal(auditProjectEvidence(task([zip]),state,{'source.zip':'z'}).requirementsMet,false);
 const both={...task([]),acceptanceCriteria:acceptanceCriteria('Build an EXE and source ZIP.',{projectType:'python'}).filter(c=>c.category==='package_verification')};
 both.evidenceReceipts=[executionReceipt(state,state,'python_smoke',smoke())];
 assert.equal(auditProjectEvidence(both,state,hashes).requirementsMet,false);
 both.evidenceReceipts.push(zip);
 assert.equal(auditProjectEvidence(both,state,{...hashes,'source.zip':'z'}).requirementsMet,true);
});

test('successful native acceptance does not erase unrelated failed actions',()=>{
 const failure=executionReceipt(state,state,'site_read',{success:false,error:'File missing',executed:false},{operationIdentity:{key:'missing'}});
 const t=task([failure,executionReceipt(state,state,'python_smoke',smoke())]);
 t.actions=[{id:'failure',tool:'site_read',file:'missing.py',success:false,error:'File missing',executionEvidence:failure}];
 assert.equal(auditProjectEvidence(t,state,hashes).requirementsMet,true);
 assert.equal(t.actions[0].success,false);assert.equal(t.actions[0].recovery.status,'open');
});
