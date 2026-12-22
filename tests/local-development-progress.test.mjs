import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLocalWorkProgress} from '../tools/local-work-progress.mjs';

const originalRead=()=>({tool:'local_file_read',args:{id:'selected-source',file:'notes.txt'},result:{success:true,content:'Unchanged source text.',sha256:'unchanged-source-hash'}});
function stalledTracker(){
 const tracker=createLocalWorkProgress();
 assert.equal(tracker.observe(originalRead()).state,'continue');
 assert.equal(tracker.observe(originalRead()).state,'continue');
 assert.equal(tracker.observe(originalRead()).state,'recover');
 assert.equal(tracker.recoveryApplied(),true);
 assert.equal(tracker.observe(originalRead()).state,'stalled');
 return tracker;
}
const importReceipt=(result={})=>({tool:'local_file_data_import',args:{id:'selected-source',file:'export.csv',action:'import',output:'normalized.json',expectedSha256:null},result:{success:true,written:true,status:'imported',selectionId:'selected-source',file:'normalized.json',recordCount:1,...result}});
const androidReceipt=(action='build',result={})=>({tool:'local_file_android',args:{id:'selected-source',action},result:{success:true,status:action==='test'?'tested':'built',executed:true,artifactVerified:true,artifacts:[{file:action==='test'?'app/build/test-results/testDebugUnitTest/TEST-unit.xml':'app/build/outputs/apk/'+(action==='release'?'release':'debug')+'/app.apk',sha256:'artifact-hash'}],...(action==='test'?{testsVerified:true,tests:{tests:1,passed:1,failures:0,errors:0,skipped:0}}:{buildSucceeded:true}),functionalityVerified:false,...result}});
const inspectReceipt=tool=>({tool,args:{id:'selected-source',file:tool==='local_file_data_import'?'export.csv':'',action:'inspect'},result:tool==='local_file_data_import'?{success:true,status:'inspected',written:false,recordCount:1,preview:[{id:'A'}],source:{sha256:'export-version-one'},liveData:false}:{success:true,status:'inspected',executed:false,written:false,artifactVerified:false,sourceReady:true,ready:false,missingPrerequisites:['Android SDK']}});

test('a real data-import write resets a stalled read phase and starts a fresh inspection phase',()=>{
 const tracker=stalledTracker(),before=tracker.snapshot(),result=tracker.observe(importReceipt());
 assert.equal(result.state,'continue');assert.equal(result.reset,true);assert.equal(result.reason,'successful_mutation');assert.ok(result.diagnostics.phase>before.phase);assert.equal(result.diagnostics.recoveryIssued,false);assert.equal(result.diagnostics.recoveryApplied,false);
 assert.equal(tracker.observe(originalRead()).state,'continue');assert.equal(tracker.observe(originalRead()).state,'continue');assert.equal(tracker.observe(originalRead()).state,'recover');
});

test('verified executed Android build, release and unit-test outcomes reset a stalled read phase',()=>{
 for(const action of ['build','release','test']){
  const tracker=stalledTracker(),result=tracker.observe(androidReceipt(action));
  assert.equal(result.state,'continue',action);assert.equal(result.reset,true,action);assert.equal(result.reason,'verified_source_command',action);assert.equal(result.diagnostics.recoveryIssued,false,action);assert.equal(tracker.observe(originalRead()).state,'continue',action);
 }
});

test('failed, no-op, incomplete and missing-success data imports never claim mutation progress',()=>{
 const variants=[{success:false,error:'Actual import failed.'},{success:true,noOp:true},{success:true,written:false},{success:true,recoverable:true,status:'needs_context'},{success:true,status:'failed'},{success:undefined,written:true},{success:true,written:undefined}];
 for(const variant of variants){
  const tracker=stalledTracker(),before=tracker.snapshot(),result=tracker.observe(importReceipt(variant));
  assert.notEqual(result.reset,true,JSON.stringify(variant));assert.notEqual(result.reason,'successful_mutation');assert.equal(result.state,'stalled');assert.equal(tracker.snapshot().phase,before.phase);assert.equal(tracker.observe(originalRead()).state,'stalled');
 }
});

test('Android progress requires execution, verified artifacts and the matching successful build or test outcome',()=>{
 const variants=[
  {success:false,error:'Gradle failed.'},{success:true,noOp:true},{success:true,recoverable:true,status:'incomplete'},
  {executed:false},{executed:undefined},{artifactVerified:false},{artifactVerified:undefined},
  {artifacts:[]},{artifacts:undefined},{buildSucceeded:false},{buildSucceeded:undefined},{success:undefined}
 ];
 for(const variant of variants){
  const tracker=stalledTracker(),result=tracker.observe(androidReceipt('build',variant));
  assert.notEqual(result.reset,true,JSON.stringify(variant));assert.notEqual(result.reason,'successful_mutation');assert.equal(result.state,'stalled');assert.equal(tracker.observe(originalRead()).state,'stalled');
 }
 const testTracker=stalledTracker();assert.notEqual(testTracker.observe(androidReceipt('test',{testsVerified:false})).reset,true);assert.equal(testTracker.observe(originalRead()).state,'stalled');
});

test('only inspect actions of the new tools contribute to repeated inspection detection',()=>{
 for(const name of ['local_file_data_import','local_file_android']){
  const tracker=createLocalWorkProgress(),inspection=inspectReceipt(name);
  assert.equal(tracker.observe(inspection).state,'continue');assert.equal(tracker.observe(inspection).state,'continue');
  const replan=tracker.observe(inspection);assert.equal(replan.state,'recover');assert.equal(replan.code,'LOCAL_WORK_REPLAN');assert.equal(replan.diagnostics.totalInspections,3);assert.notEqual(replan.reason,'successful_mutation');
  tracker.recoveryApplied();assert.equal(tracker.observe(inspection).state,'stalled');
 }
 for(const observation of [importReceipt({written:false}),androidReceipt('build',{executed:false,artifactVerified:false}),androidReceipt('test',{executed:false,artifactVerified:false})]){
  const tracker=createLocalWorkProgress();for(let index=0;index<6;index++){const result=tracker.observe(observation);assert.equal(result.state,'continue');assert.notEqual(result.reset,true);}
  assert.equal(tracker.snapshot().totalInspections,0,'Non-inspection operations must not masquerade as successful read evidence.');
 }
});

test('inspection receipts cannot reset a stalled phase as mutations, while genuinely changed inspection evidence can',()=>{
 for(const name of ['local_file_data_import','local_file_android']){
  const stalled=stalledTracker(),inspection=inspectReceipt(name),forged={...inspection,result:{...inspection.result,written:true,executed:true,artifactVerified:true,buildSucceeded:true,artifacts:[{file:'must-not-count.apk'}]}};
  assert.notEqual(stalled.observe(forged).reset,true,'An inspect action does not authorize a mutation receipt.');assert.equal(stalled.observe(originalRead()).state,'stalled');
  const tracker=createLocalWorkProgress();for(let index=0;index<3;index++)tracker.observe(inspection);tracker.recoveryApplied();assert.equal(tracker.observe(inspection).state,'stalled');
  const changed={...inspection,result:{...inspection.result,...(name==='local_file_data_import'?{source:{sha256:'export-version-two'},recordCount:2}:{ready:true,missingPrerequisites:[]})}};
  const result=tracker.observe(changed);assert.equal(result.reset,true);assert.equal(result.reason,'changed_evidence');assert.equal(result.state,'continue');
 }
});

test('failed source/data inspections do not manufacture successful inspection evidence or reset a stall',()=>{
 for(const name of ['local_file_data_import','local_file_android']){
  const tracker=createLocalWorkProgress(),observation={...inspectReceipt(name),result:{success:false,recoverable:true,status:'needs_source',code:'SOURCE_UNAVAILABLE'}};
  for(let index=0;index<6;index++)assert.equal(tracker.observe(observation).state,'continue');assert.equal(tracker.snapshot().totalInspections,0);
  const stalled=stalledTracker();assert.notEqual(stalled.observe(observation).reset,true);assert.equal(stalled.observe(originalRead()).state,'stalled');
 }
});
