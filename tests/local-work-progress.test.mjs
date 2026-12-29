import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const openedArchive=()=>({tool:'local_file_open',args:{id:'archive-selection',file:'base.apk'},result:{success:true,original:true,selectionId:'archive-selection',file:'base.apk',fileVersion:'version-1',resultType:'archive_inventory',executedTool:'local_file_archive_list',metadataOnly:true,inventoryOnly:true,read:false,content:null,contentAvailable:false,memberPayloadsOpened:false,memberPayloadsDecoded:false,extracted:false,totalEntries:3,entries:[]}});
test('typed archive opening learns a proven capability without failing a text read',()=>{
 const tracker=createLocalWorkProgress(),attempt=openedArchive();assert.equal(tracker.observe(attempt).state,'continue');
 const target={selectionId:attempt.args.id,file:'base.apk',fileVersion:'version-1'};
 const blocked=tracker.preflight({tool:'local_file_patch',args:{...attempt.args,search:'PK',replacement:'text'},target});assert.equal(blocked.code,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(blocked.blockedProposal.executed,false);assert.equal(blocked.capability.origin,'successful_archive_inventory');assert.doesNotMatch(blocked.message,/original failed operation/);assert.match(blocked.message,/No text read or edit was performed/);
});
test('repeated typed inventory identifies missing input while distinct member evidence can proceed',()=>{
 const tracker=createLocalWorkProgress(),attempt=openedArchive();tracker.observe(attempt);
 for(const entry of ['a','b','c','d'])assert.equal(tracker.observe({tool:'local_file_archive_find',args:{...attempt.args,entry},result:{...attempt.result,entry,resultType:undefined,executedTool:undefined}}).state,'continue');
 const repeated={tool:'local_file_archive_find',args:{...attempt.args,entry:'d'},result:{...attempt.result,entry:'d',resultType:undefined,executedTool:undefined}};tracker.observe(repeated);const replan=tracker.observe(repeated);assert.equal(replan.state,'recover');assert.equal(replan.reason,'repeated_archive_metadata');tracker.recoveryApplied();const stopped=tracker.observe(repeated);assert.equal(stopped.code,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(stopped.capability.canonicalFile,'base.apk');
});
test('failed or content-bearing inventory cannot establish a known archive capability',()=>{
 for(const update of [{success:false},{content:'source'},{read:true},{memberPayloadsOpened:true},{extracted:true},{fileVersion:''},{metadataOnly:false},{resultType:'text'},{contentAvailable:true},{executedTool:'local_file_read'}]){
  const tracker=createLocalWorkProgress(),attempt=openedArchive();Object.assign(attempt.result,update);tracker.observe(attempt);assert.equal(tracker.hasFormatCapability({tool:'local_file_patch',args:attempt.args}),false);
 }
});
test('typed text change invalidates archive evidence and other originals remain usable',()=>{
 const tracker=createLocalWorkProgress(),attempt=openedArchive();tracker.observe(attempt);
 assert.equal(tracker.preflight({tool:'local_file_write',args:{id:attempt.args.id,file:'notes.txt'},target:{selectionId:attempt.args.id,file:'notes.txt',fileVersion:'other'}}),null);
 tracker.observe({tool:'local_file_open',args:attempt.args,result:{success:true,selectionId:attempt.args.id,file:'base.apk',fileVersion:'version-2',resultType:'text',read:true,content:'real source',sha256:'new-hash'}});
 assert.equal(tracker.hasFormatCapability({tool:'local_file_patch',args:attempt.args}),false);
});
import {createLocalWorkProgress,compactLocalWorkMessages,isLocalInspectionTool,isLocalMutationTool,researchInspectionHandoff} from '../tools/local-work-progress.mjs';

test('new receipt IDs cannot disguise repeated unchanged inspection, but source changes reset it',()=>{
 const tracker=createLocalWorkProgress();
 const attempt=(id,revision='same',content='same source')=>({tool:'local_file_open',args:{id:'selection',file:'main.js'},result:{success:true,selectionId:'selection',file:'main.js',read:true,content,executionEvidence:{id,at:new Date().toISOString(),sourceRevision:revision,afterRevision:revision,stable:true,executed:false,success:true,evidence:[]}}});
 assert.equal(tracker.observe(attempt('1')).state,'continue');assert.equal(tracker.observe(attempt('2')).state,'continue');assert.equal(tracker.observe(attempt('3')).state,'recover');tracker.recoveryApplied();assert.equal(tracker.observe(attempt('4')).state,'stalled');
 const fresh=tracker.observe(attempt('5','changed','changed source'));assert.equal(fresh.state,'continue');assert.equal(fresh.reset,true);
});
test('fresh and reused observations count as the same evidence while changed contents and identities remain progress',()=>{
 for(const tool of ['site_read','local_file_open']){
  const tracker=createLocalWorkProgress(),args=tool==='site_read'?{project:'fixture',file:'main.js'}:{id:'selected-original',file:'main.js'};
  const base={success:true,content:'same source',sha256:'hash-one',fileVersion:'version-one',file:'main.js'};
  const fresh={...base,executionEvidence:{id:'receipt',at:'first',sourceRevision:'revision-one',afterRevision:'revision-one',executed:false,evidence:[]}};
  const reused={...base,executed:false,inspectionReuse:{reused:true,id:'cache',fromRole:'researcher',toRole:'researcher',observedAt:'second',dependencyIdentity:'same',message:'Reused observation'}};
  assert.equal(tracker.observe({tool,args,result:fresh}).state,'continue');assert.equal(tracker.observe({tool,args,result:reused}).state,'continue');
  const repeat=tracker.observe({tool,args,result:{...reused,inspectionReuse:{...reused.inspectionReuse,observedAt:'third'}}});assert.equal(repeat.state,'recover');assert.equal(repeat.diagnostics.repeats,3);
  tracker.recoveryApplied();assert.equal(tracker.observe({tool,args,result:fresh}).state,'stalled');
  const changed=tracker.observe({tool,args,result:{...reused,content:'changed source',sha256:'hash-two',fileVersion:'version-two'}});assert.equal(changed.state,'continue');assert.equal(changed.reset,true);
  const identityChanged=tracker.observe({tool,args,result:{...reused,content:'changed source',sha256:'hash-two',fileVersion:'version-three'}});assert.equal(identityChanged.reset,true);
 }
 const tracker=createLocalWorkProgress(),args={project:'fixture'};
 const result={success:true,fileCounts:{source:1,generated:0},entryPoints:[{file:'main.js',exists:true}]};
 tracker.observe({tool:'site_inspect',args,result});tracker.observe({tool:'site_inspect',args,result:{...result,inspectionReuse:{reused:true},executed:false}});
 assert.equal(tracker.observe({tool:'site_inspect',args,result}).state,'recover');
 assert.equal(tracker.observe({tool:'site_inspect',args,result:{...result,fileCounts:{source:1,generated:1}}}).reset,true);
});

const accessDenied=(tool='local_file_open',extra={})=>({tool,args:{id:'local-fixture',file:'src/.env',...extra},result:{success:false,status:'needs_input',code:'LOCAL_CREDENTIAL_SELECTION_REQUIRED',selectionId:'local-fixture',selectionVersion:'1:2',file:'src/.env',original:true,retryable:false,requiredAction:'select_exact_original',read:false,content:null,written:false,patched:false}});
test('nonretryable selection denial replans once then stops across tools and unrelated progress',()=>{
 const tracker=createLocalWorkProgress();const first=tracker.observe(accessDenied());
 assert.equal(first.state,'recover');assert.equal(first.reason,'original_access_denied');assert.match(first.instruction,/independent work/);tracker.recoveryApplied();
 assert.equal(tracker.observe(read('README.md','Useful independent context')).state,'continue');
 tracker.observe({tool:'local_file_write',args:{id:'local-fixture',file:'main.js'},result:{success:true,written:true}});
 const stopped=tracker.observe(accessDenied('local_file_patch',{file:'C:\\fixture\\src\\.env',search:'a',replacement:'b'}));
 assert.equal(stopped.state,'stalled');assert.equal(stopped.code,'LOCAL_CREDENTIAL_SELECTION_REQUIRED');assert.match(stopped.message,/incomplete/);
 assert.equal(tracker.snapshot().recoveryCount,1);
});
test('selection denial does not treat transient errors, incomplete receipts or another selection as an unchanged blocker',()=>{
 for(const update of [{retryable:true},{original:false},{selectionId:'other'},{selectionVersion:''},{read:true},{content:'not a denial'},{code:'ECONNRESET'}]){
  const tracker=createLocalWorkProgress(),attempt=accessDenied();Object.assign(attempt.result,update);
  for(let i=0;i<5;i++)assert.equal(tracker.observe(attempt).state,'continue');
 }
 const tracker=createLocalWorkProgress();tracker.observe(accessDenied());tracker.recoveryApplied();
 const attempt=accessDenied();attempt.args.id=attempt.result.selectionId='local-another';assert.equal(tracker.observe(attempt).state,'recover');
});

const hash=value=>createHash('sha256').update(value).digest('hex');
const read=(file='main.js',content='original')=>({tool:'site_read',args:{project:'fixture',file},result:{success:true,file,content}});
const call=(id,tool,args={})=>({id,type:'function',function:{name:tool,arguments:args}});
function block(id,tool,args,value,{thinking,content=''}={}){return [{role:'assistant',content,...(thinking?{thinking}:{}),tool_calls:[call(id,tool,args)]},{role:'tool',tool_name:tool,tool_call_id:id,content:JSON.stringify(value)}];}
const readBlock=(id,file,content,options)=>block(id,'site_read',{project:'fixture',file},{success:true,file,content},options);
const goals=[{role:'system',content:'Only edit the selected original. Do not expose private data.'},{role:'user',content:'Fix the existing software, preserving its entry points.'}];

const pythonObservation=(output='worker unavailable',code='print("worker unavailable")')=>({tool:'python_run',args:{code},result:{success:true,status:'completed',codeSha256:hash(code),workspace:'fixture',exitCode:0,stdout:output,stderr:'',outputComplete:true,outputTruncated:false,taskVerified:false,processReceiptComplete:true,processReceipt:'receipt-1',childProcesses:[]}});
test('identical Python commands and outputs replan despite new receipt identities then stop honestly',()=>{
 const tracker=createLocalWorkProgress(),observations=[];let decision;
 for(let i=0;i<3;i++){const item=pythonObservation();item.result.processReceipt='receipt-'+i;observations.push(item);decision=tracker.observe(item);}
 assert.equal(decision.state,'recover');assert.equal(decision.reason,'repeated_python_command');assert.equal(decision.commandEvidence.taskVerified,false);
 const handoff=researchInspectionHandoff({role:'researcher',decision,observations});assert.equal(handoff.toRole,'coder');assert.equal(handoff.reason,'repeated_python_command');assert.equal(handoff.taskComplete,false);assert.match(handoff.commandEvidence.stdout,/unavailable/);
 tracker.recoveryApplied();const stopped=tracker.observe(pythonObservation());assert.equal(stopped.state,'stalled');assert.match(stopped.message,/without task verification/);
});
test('changed Python results, source, intervening checks and role reset do not trigger an unchanged-command stop',()=>{
 for(const change of [()=>pythonObservation('changed evidence'),()=>pythonObservation('worker unavailable','print("different code")')]){
  const tracker=createLocalWorkProgress();tracker.observe(pythonObservation());tracker.observe(pythonObservation());assert.equal(tracker.observe(change()).state,'continue');
 }
 const tracker=createLocalWorkProgress();tracker.observe(pythonObservation());tracker.observe(pythonObservation());tracker.observe(read());assert.equal(tracker.observe(pythonObservation()).state,'continue');tracker.reset();assert.equal(tracker.observe(pythonObservation()).state,'continue');
 for(const update of [{outputComplete:false},{stdoutTruncated:true},{taskVerified:true},{codeSha256:'unverified'},{exitCode:null}]){
  const tracker=createLocalWorkProgress(),item=pythonObservation();Object.assign(item.result,update);for(let i=0;i<5;i++)assert.equal(tracker.observe(item).state,'continue');
 }
});
test('Python subprocess identities omit volatile ids but retain differing command outcomes',()=>{
 const tracker=createLocalWorkProgress();let decision;
 for(let i=0;i<3;i++){const item=pythonObservation();item.result.childProcesses=[{id:i,pid:100+i,command:['fixture','probe'],status:'exited',exitCode:7}];item.result.success=false;item.result.error='Fixture child failed';decision=tracker.observe(item);}
 assert.equal(decision.state,'recover');assert.equal(decision.commandEvidence.success,false);assert.equal(decision.commandEvidence.error,'Fixture child failed');assert.equal(decision.commandEvidence.childProcesses[0].exitCode,7);assert.equal(decision.commandEvidence.childProcesses[0].pid,undefined);
});

test('research read loops hand verified targets to Coding without manufacturing implementation evidence',()=>{
  const tracker=createLocalWorkProgress(),observation=read('src/main.js','private fixture source');
  const observations=Array.from({length:3},()=>structuredClone(observation));let decision;
  for(const value of observations)decision=tracker.observe(value);
  const handoff=researchInspectionHandoff({role:'researcher',decision,observations});
  assert.equal(handoff.code,'RESEARCH_INSPECTION_HANDOFF');assert.equal(handoff.toRole,'coder');assert.equal(handoff.taskComplete,false);
  assert.equal(handoff.observedTargets.length,1);assert.equal(handoff.observedTargets[0].file,'src/main.js');assert.equal(handoff.observedTargets[0].contentRead,true);
  assert.doesNotMatch(JSON.stringify(handoff),/private fixture source/);assert.match(handoff.message,/unfinished/);
  tracker.reset();assert.equal(tracker.observe(observation).state,'continue','The next role may read its own source context');
});

test('research handoff cannot conceal failed operations, archive-only evidence or stalls in other roles',()=>{
  const decision={state:'recover',code:'LOCAL_WORK_REPLAN',diagnostics:{trackedFailures:0}},observations=[read()];
  for(const role of ['coder','orchestrator','reviewer',undefined])assert.equal(researchInspectionHandoff({role,decision,observations}),null);
  for(const update of [{state:'stalled'},{code:'LOCAL_CREDENTIAL_SELECTION_REQUIRED'},{reason:'completed_format_inspection'},{diagnostics:{trackedFailures:1}},{blockedProposal:{executed:false}}])assert.equal(researchInspectionHandoff({role:'researcher',decision:{...decision,...update},observations}),null);
  for(const result of [{success:false,content:'failed'},{success:true,read:false,content:'metadata'},{success:true,metadataOnly:true,content:'metadata'},{success:true,content:null},{success:true,recoverable:true,content:'not ready'}])assert.equal(researchInspectionHandoff({role:'researcher',decision,observations:[{...read(),result}]}),null);
});
test('project inspections without a success flag and metadata-only facts can hand off to an active review stage',()=>{
 const decision={state:'recover',code:'LOCAL_WORK_REPLAN',diagnostics:{trackedFailures:0}};
 for(const observation of [{tool:'site_read',args:{project:'fixture',file:'main.py'},result:{content:'value = 1',file:'main.py'}},{tool:'site_path_status',args:{project:'fixture',file:'main.py'},result:{exists:true,kind:'file',file:'main.py'}}]){
  const handoff=researchInspectionHandoff({role:'researcher',decision,observations:[observation],nextRole:'reviewer'});
  assert.equal(handoff.toRole,'reviewer');assert.equal(handoff.taskComplete,false);assert.match(handoff.message,/Review agent/);assert.equal(handoff.observedTargets[0].contentRead,observation.tool==='site_read');
  assert.equal(researchInspectionHandoff({role:'researcher',decision,observations:[{...observation,result:{...observation.result,error:'read failed'}}]}),null);
 }
});

test('research handoff records partial reads and bounded exact targets without pretending all evidence is included',()=>{
  const observations=Array.from({length:70},(_,index)=>({tool:'local_file_open',args:{id:'local-fixture',file:'guessed.js'},result:{success:true,selectionId:'local-fixture',file:`src/file-${index}.js`,content:'part',hasMore:true,nextStart:51}}));
  const handoff=researchInspectionHandoff({role:'researcher',decision:{state:'recover',code:'LOCAL_WORK_REPLAN',diagnostics:{trackedFailures:0}},observations});
  assert.equal(handoff.totalObservedTargets,70);assert.equal(handoff.targetsTruncated,true);assert.equal(handoff.observedTargets.length,64);
  assert.equal(handoff.observedTargets.at(-1).file,'src/file-69.js');assert.equal(handoff.observedTargets.at(-1).nextStart,51);assert.equal(handoff.observedTargets.at(-1).hasMore,true);
});
const toolResults=messages=>messages.filter(message=>message.role==='tool');
function assertPairs(messages){
  let pending=[];
  for(const message of messages){
    if(message.role==='assistant'&&message.tool_calls?.length){assert.equal(pending.length,0);pending=[...message.tool_calls];}
    else if(message.role==='tool'){const index=message.tool_call_id?pending.findIndex(item=>item.id===message.tool_call_id):pending.findIndex(item=>item.function.name===message.tool_name);assert.ok(index>=0);pending.splice(index,1);}
    else assert.equal(pending.length,0);
  }
  assert.equal(pending.length,0);
}

test('three canonical unchanged reads request one replan, then another unchanged read stalls honestly',()=>{
  const tracker=createLocalWorkProgress();
  assert.equal(tracker.observe(read()).state,'continue');assert.equal(tracker.observe(read()).state,'continue');
  const recovery=tracker.observe(read());assert.equal(recovery.state,'recover');assert.equal(recovery.code,'LOCAL_WORK_REPLAN');assert.match(recovery.instruction,/^LOCAL_WORK_REPLAN:/);assert.equal(recovery.diagnostics.repeats,3);
  tracker.recoveryApplied();const stalled=tracker.observe(read());assert.equal(stalled.state,'stalled');assert.equal(stalled.code,'MODEL_WORK_STALLED');assert.match(stalled.instruction,/incomplete/);assert.equal(stalled.diagnostics.recoveryCount,1);
});

test('alternating a few known reads is detected without blocking distinct inspections',()=>{
  const tracker=createLocalWorkProgress();
  for(const file of ['a.js','b.js','a.js','b.js'])assert.equal(tracker.observe(read(file)).state,'continue');
  assert.equal(tracker.observe(read('a.js')).state,'recover');
  tracker.recoveryApplied();
  assert.equal(tracker.observe(read('new.js')).state,'continue');
  assert.equal(tracker.observe(read('b.js')).code,'MODEL_WORK_STALLED');
  const exploring=createLocalWorkProgress();for(let n=0;n<90;n++)assert.equal(exploring.observe(read(`distinct-${n}.js`)).state,'continue');
  assert.ok(exploring.snapshot().trackedArguments<=64);assert.ok(exploring.snapshot().windowInspections<=12);
});

test('argument order, path separators and envelope timing do not manufacture new evidence',()=>{
  const tracker=createLocalWorkProgress();
  const first={tool:'site_read',args:{file:'.\\src\\main.js',project:'fixture'},result:{success:true,content:'same',durationMs:1,startedAt:'first'}};
  assert.equal(tracker.observe(first).state,'continue');
  assert.equal(tracker.observe({...first,args:'{"project":"fixture","file":"src/main.js"}',result:{startedAt:'later',content:'same',durationMs:200,success:true}}).state,'continue');
  assert.equal(tracker.observe({...first,args:{project:'fixture',file:'src/main.js'},result:{success:true,content:'same',durationMs:500,startedAt:'latest'}}).state,'recover');
});

test('changed evidence clears a pending recovery and a sticky stall, including within one tool batch',()=>{
  const tracker=createLocalWorkProgress();for(let n=0;n<3;n++)tracker.observe(read());
  const changed=tracker.observe(read('main.js','changed'));assert.equal(changed.state,'continue');assert.equal(changed.reset,true);assert.equal(changed.reason,'changed_evidence');
  tracker.observe(read('main.js','changed'));assert.equal(tracker.observe(read('main.js','changed')).state,'recover');tracker.recoveryApplied();assert.equal(tracker.observe(read('main.js','changed')).state,'stalled');
  assert.equal(tracker.observe(read('new.js')).state,'stalled');
  const newVersion=tracker.observe(read('main.js','third version'));assert.equal(newVersion.reset,true);assert.equal(newVersion.state,'continue');
});

test('successful real local mutations reset the phase while failed or no-op writes do not',()=>{
  for(const outcome of [{success:false,error:'write failed'},{success:true,noOp:true},{success:true,written:false},{success:true,patched:false}]){
    const tracker=createLocalWorkProgress();for(let n=0;n<3;n++)tracker.observe(read());
    tracker.recoveryApplied();assert.notEqual(tracker.observe({tool:'site_patch',args:{},result:outcome}).reset,true);assert.equal(tracker.observe(read()).state,'stalled');
  }
  const tracker=createLocalWorkProgress();for(let n=0;n<3;n++)tracker.observe(read());tracker.recoveryApplied();tracker.observe(read());
  const progress=tracker.observe({tool:'local_file_patch',args:{},result:{success:true,written:true,patched:true}});assert.equal(progress.reset,true);assert.equal(progress.reason,'successful_mutation');assert.equal(tracker.observe(read()).state,'continue');
});

test('a recovery is acknowledged only after the complete tool batch and cannot prematurely stall paired tools',()=>{
  const tracker=createLocalWorkProgress();assert.equal(tracker.recoveryApplied(),false);
  for(let n=0;n<2;n++)tracker.observe(read());assert.equal(tracker.observe(read()).state,'recover');
  for(let n=0;n<5;n++)assert.equal(tracker.observe(read()).state,'continue');
  assert.equal(tracker.snapshot().recoveryCount,1);assert.equal(tracker.snapshot().recoveryApplied,false);
  assert.equal(tracker.recoveryApplied(),true);assert.equal(tracker.observe(read()).state,'stalled');
  const batching=createLocalWorkProgress();for(let n=0;n<3;n++)batching.observe(read());
  assert.equal(batching.observe({tool:'site_write',args:{},result:{success:true,written:true}}).reset,true);assert.equal(batching.recoveryApplied(),false);assert.equal(batching.observe(read()).state,'continue');
});

test('network, browser, command and unsuccessful inspection outcomes are not classified as local read loops',()=>{
  const tracker=createLocalWorkProgress();
  for(const tool of ['research_scrape','read_web_page','search_web','browser_automate','desktop_snapshot','site_task','site_check','site_install'])for(let n=0;n<5;n++)assert.equal(tracker.observe({...read(),tool}).state,'continue');
  for(const result of [{success:false,error:'missing'},{success:false,recoverable:true,status:'needs_context'},{success:true,recoverable:true},{status:'needs_setup'},{error:'actual failure'}])for(let n=0;n<4;n++)assert.equal(tracker.observe({...read(),result}).state,'continue');
  assert.equal(tracker.snapshot().totalInspections,0);assert.equal(isLocalInspectionTool('site_grep'),true);assert.equal(isLocalInspectionTool('browser_screen'),false);assert.equal(isLocalMutationTool('local_file_write'),true);
});

const binaryRead=(extra={})=>({tool:'local_file_read',args:{id:'selected-original',file:'base.apk'},result:{success:false,recoverable:true,status:'unsupported_format',code:'LOCAL_FILE_TEXT_FORMAT',read:false,content:null,format:'apk-candidate',inspection:{format:'apk-candidate',fingerprint:'original-binary-version'},nextTool:{name:'local_file_archive_list',arguments:{id:'selected-original',file:'base.apk'}},message:'The original is binary. Read-only archive inventory is available.'},...extra});
function recoveredBinary(version='archive-version-one'){
  const attempt=binaryRead(),inspection={success:true,selectionId:attempt.args.id,file:attempt.args.file,fileVersion:version,format:'zip',textCompatible:false,metadataOnly:true};
  attempt.result={...attempt.result,selectionId:attempt.args.id,original:true,exists:true,fileVersion:version,written:false,patched:false,inspection,automaticRecovery:{reused:false,observationId:'local-recovery-11111111-2222-3333-4444-555555555555',nextTool:structuredClone(attempt.result.nextTool),result:{success:true,status:'inspected',selectionId:attempt.args.id,file:attempt.args.file,fileVersion:version,original:true,metadataOnly:true,inventoryOnly:true,entries:[{name:'assets/fixture.txt'}],memberPayloadsOpened:false,memberPayloadsDecoded:false,extracted:false}}};
  return attempt;
}

test('completed same-version automatic inventory yields a precise capability blocker instead of another diagnostic recommendation',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=recoveredBinary(),before=structuredClone(attempt);
  const recovery=tracker.observe(attempt);assert.equal(recovery.state,'recover');assert.equal(recovery.diagnostics.repeats,1);assert.equal(recovery.code,'LOCAL_WORK_REPLAN');assert.equal(recovery.reason,'completed_format_inspection');assert.equal(recovery.nextTool,undefined);assert.match(recovery.message,/already completed an archive metadata inventory/);assert.match(recovery.instruction,/do not repeat the completed diagnostic/);assert.doesNotMatch(recovery.instruction,/Use local_file_archive_list/);assert.match(recovery.instruction,/Failed reads, writes and patches remain failures/);
  assert.deepEqual(recovery.capability.supportedOperations,['local_file_inspect','local_file_archive_list','local_file_archive_find']);assert.equal(recovery.capability.observationId,attempt.result.automaticRecovery.observationId);assert.equal(recovery.capability.fileVersion,attempt.result.fileVersion);assert.match(recovery.capability.requiredInputs.join(' '),/documented API contract/);
  tracker.recoveryApplied();const stopped=tracker.observe(attempt);assert.equal(stopped.state,'stalled');assert.equal(stopped.code,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(stopped.nextTool,undefined);assert.deepEqual(stopped.capability,recovery.capability);assert.equal(stopped.message,recovery.message);assert.deepEqual(attempt,before);assert.equal(attempt.result.success,false);
});

test('completed recovery awareness survives archive pages, role resets and changed text operation but allows independent work',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=recoveredBinary(),recovery=tracker.observe(attempt);assert.equal(recovery.state,'recover');tracker.recoveryApplied();
  const page=offset=>({tool:'local_file_archive_list',args:{...attempt.args,offset,limit:1},result:{success:true,selectionId:attempt.args.id,file:'base.apk',fileVersion:attempt.result.fileVersion,entries:[{name:'entry-'+offset}],hasMore:true}});
  tracker.observe(page(0));tracker.reset();assert.equal(tracker.observe(read('unrelated.js')).state,'continue');
  const repeated={...attempt,tool:'local_file_patch',args:{...attempt.args,search:'private proposed search',replacement:'private proposed replacement'},result:{...attempt.result,automaticRecovery:undefined}};
  assert.equal(recovery.capability.observationId,attempt.result.automaticRecovery.observationId);assert.doesNotMatch(JSON.stringify(recovery),/private proposed/);tracker.observe(page(1));
  const stopped=tracker.observe(repeated);assert.equal(stopped.code,'LOCAL_FILE_CAPABILITY_REQUIRED');
  const work=tracker.observe({tool:'local_file_write',args:{id:attempt.args.id,file:'real-source.txt'},result:{success:true,written:true,selectionId:attempt.args.id,file:'real-source.txt'}});assert.equal(work.state,'continue');assert.equal(work.reset,true);assert.equal(tracker.observe(read('another.js')).state,'continue');assert.equal(tracker.observe(repeated).code,'LOCAL_FILE_CAPABILITY_REQUIRED');
});

test('only successful matching-version metadata-only recovery receipts establish a capability blocker',()=>{
  const mutations=[
    value=>{value.result.original=false;},value=>{value.result.inspection.success=false;},value=>{value.result.inspection.textCompatible=true;},value=>{value.result.inspection.selectionId='other';},value=>{value.result.inspection.format='pretend success';},value=>{value.result.inspection.file='other.apk';value.result.automaticRecovery.result.file='other.apk';},
    value=>{value.result.automaticRecovery.observationId='forged';},value=>{value.result.automaticRecovery.reused='true';},value=>{value.result.automaticRecovery.nextTool.name='python_run';},value=>{value.result.automaticRecovery.nextTool.arguments.file='other.apk';},value=>{value.result.automaticRecovery.nextTool.arguments.extra=true;},
    value=>{value.result.automaticRecovery.result.success=false;},value=>{value.result.automaticRecovery.result.recoverable=true;},value=>{value.result.automaticRecovery.result.status='needs_setup';},value=>{value.result.automaticRecovery.result.error='still unavailable';},value=>{value.result.automaticRecovery.result.selectionId='other';},value=>{value.result.automaticRecovery.result.file='other.apk';},value=>{value.result.automaticRecovery.result.fileVersion='different';},value=>{value.result.automaticRecovery.result.original=false;},value=>{value.result.automaticRecovery.result.metadataOnly=false;},value=>{value.result.automaticRecovery.result.inventoryOnly=false;},value=>{delete value.result.automaticRecovery.result.extracted;},value=>{value.result.automaticRecovery.result.memberPayloadsDecoded=true;},value=>{value.result.automaticRecovery.result.content='must not retain source';},value=>{value.result.automaticRecovery.result.entries[0].source='must not retain source';},value=>{value.result.automaticRecovery.result.written=true;}
  ];
  for(const mutate of mutations){const attempt=recoveredBinary();mutate(attempt);const tracker=createLocalWorkProgress({typedFailureThreshold:2});assert.equal(tracker.observe(attempt).state,'continue');const recovery=tracker.observe(attempt);assert.equal(recovery.capability,undefined);assert.notEqual(recovery.reason,'completed_format_inspection');assert.doesNotMatch(JSON.stringify(recovery),/must not retain source/);assert.equal(tracker.hasFormatCapability(attempt),false);assert.equal(tracker.preflight({...attempt,target:{selectionId:attempt.args.id,file:'base.apk',fileVersion:attempt.result.fileVersion}}),null);tracker.recoveryApplied();assert.notEqual(tracker.observe(attempt).code,'LOCAL_FILE_CAPABILITY_REQUIRED');}
});

test('changed file versions clear completed recovery evidence and failed diagnostics remain retryable',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=recoveredBinary();tracker.observe(attempt);tracker.observe(attempt);tracker.recoveryApplied();assert.equal(tracker.observe(attempt).code,'LOCAL_FILE_CAPABILITY_REQUIRED');
  const changed=recoveredBinary('archive-version-two');changed.result.automaticRecovery.result.fileVersion='archive-version-one';
  const fresh=tracker.observe(changed);assert.equal(fresh.state,'continue');assert.equal(fresh.reset,true);assert.equal(fresh.capability,undefined);const retry=tracker.observe(changed);assert.equal(retry.reason,'repeated_format_mismatch');assert.deepEqual(retry.nextTool,changed.result.nextTool);
  const failed=recoveredBinary();failed.result.automaticRecovery.result={success:false,error:'Synthetic runtime unavailable.'};const retriable=createLocalWorkProgress({typedFailureThreshold:2});assert.equal(retriable.observe(failed).state,'continue');const next=retriable.observe(failed);assert.equal(next.reason,'repeated_format_mismatch');assert.deepEqual(next.nextTool,failed.result.nextTool);
  const nowAvailable=retriable.observe(attempt);assert.equal(nowAvailable.state,'recover');assert.equal(nowAvailable.reason,'completed_format_inspection');retriable.recoveryApplied();assert.equal(retriable.observe(attempt).code,'LOCAL_FILE_CAPABILITY_REQUIRED');
});

test('returned capability details cannot mutate later tracker state and individually selected-file receipts match their inspected basename',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=recoveredBinary();delete attempt.args.file;attempt.result.nextTool.arguments.file='';attempt.result.automaticRecovery.nextTool.arguments.file='';const recovery=tracker.observe(attempt);assert.equal(recovery.capability.file,'');assert.equal(recovery.capability.canonicalFile,'base.apk');recovery.capability.supportedOperations.push('forged_tool');recovery.capability.requiredInputs[0]='forged input';tracker.recoveryApplied();const stopped=tracker.observe(attempt);assert.doesNotMatch(JSON.stringify(stopped),/forged/);assert.equal(stopped.code,'LOCAL_FILE_CAPABILITY_REQUIRED');
});

test('a completed generic binary format inspection reports only its supported inspection capability',()=>{
  const attempt=recoveredBinary();attempt.result.inspection.format='binary';attempt.result.nextTool.name='local_file_inspect';attempt.result.automaticRecovery.nextTool.name='local_file_inspect';delete attempt.result.automaticRecovery.result.inventoryOnly;
  const tracker=createLocalWorkProgress({typedFailureThreshold:2});const recovery=tracker.observe(attempt);assert.equal(recovery.state,'recover');assert.equal(recovery.capability.inventoryOnly,false);assert.deepEqual(recovery.capability.supportedOperations,['local_file_inspect']);assert.match(recovery.message,/already completed format inspection/);assert.doesNotMatch(recovery.message,/archive metadata inventory/);tracker.recoveryApplied();assert.equal(tracker.observe(attempt).code,'LOCAL_FILE_CAPABILITY_REQUIRED');
});

test('preflight stops only the same proven canonical file version before another text operation executes',()=>{
  const tracker=createLocalWorkProgress(),attempt=recoveredBinary(),before=structuredClone(attempt),target={selectionId:attempt.args.id,file:'base.apk',fileVersion:attempt.result.fileVersion};
  assert.equal(tracker.hasFormatCapability(attempt),false);assert.equal(tracker.preflight({...attempt,target}),null);
  const recovery=tracker.observe(attempt);assert.equal(recovery.state,'recover');assert.equal(tracker.snapshot().totalInspections,1);
  for(const tool of ['local_file_read','local_file_write','local_file_patch'])assert.equal(tracker.hasFormatCapability({tool,args:attempt.args}),true);
  for(const tool of ['local_file_inspect','local_file_archive_list','local_file_archive_find','file_read','site_read'])assert.equal(tracker.hasFormatCapability({tool,args:attempt.args}),false);
  assert.equal(tracker.hasFormatCapability({tool:attempt.tool,args:'{invalid'}),false);assert.equal(tracker.hasFormatCapability({tool:attempt.tool,args:{id:'other-selection',file:'base.apk'}}),false);
  const args={...attempt.args,search:'proposed search',replacement:'proposed replacement'},stopped=tracker.preflight({tool:'local_file_patch',args,target});
  assert.equal(stopped.state,'stalled');assert.equal(stopped.code,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.equal(stopped.reason,'known_incompatible_format');assert.equal(stopped.observationId,recovery.capability.observationId);
  assert.deepEqual(stopped.blockedProposal,{tool:'local_file_patch',arguments:args,executed:false,reason:'known_incompatible_format'});assert.match(stopped.message,/proposal was not executed/);assert.match(stopped.message,/original failed operation remains recorded/);
  assert.equal(stopped.diagnostics.totalInspections,1);assert.deepEqual(attempt,before);assert.equal(attempt.result.success,false);
  stopped.capability.canonicalFile='forged';stopped.blockedProposal.arguments.file='forged';args.replacement='changed after receipt';
  const again=tracker.preflight({...attempt,target});assert.equal(again.capability.canonicalFile,'base.apk');assert.equal(again.blockedProposal.arguments.file,'base.apk');assert.doesNotMatch(JSON.stringify(tracker.snapshot()),/proposed search|proposed replacement|forged/);
});

test('preflight requires fresh target evidence and never blocks another file, selection or version',()=>{
  const tracker=createLocalWorkProgress(),attempt=recoveredBinary(),target={selectionId:attempt.args.id,file:'base.apk',fileVersion:attempt.result.fileVersion};tracker.observe(attempt);
  for(const invalid of [undefined,null,{},[],{...target,fileVersion:undefined},{...target,fileVersion:''},{...target,fileVersion:'new-version'},{...target,selectionId:'other-selection'},{...target,file:'notes.txt'},{...target,file:'../base.apk'},{...target,file:'C:/unproven/base.apk'},{...target,file:''},{...target,exists:false},{...target,success:false},{...target,kind:'folder'}])assert.equal(tracker.preflight({...attempt,target:invalid}),null);
  assert.equal(tracker.preflight({tool:attempt.tool,args:{id:'other-selection',file:'base.apk'},target}),null);
  assert.equal(tracker.preflight({tool:'local_file_inspect',args:attempt.args,target}),null);
  assert.equal(tracker.preflight({tool:attempt.tool,args:{...attempt.args,file:'notes.txt'},target:{...target,file:'notes.txt'}}),null);
  assert.equal(tracker.snapshot().totalInspections,1);
  const changed=tracker.observe({tool:'local_file_inspect',args:attempt.args,result:{success:true,selectionId:attempt.args.id,file:'base.apk',fileVersion:'new-version',textCompatible:true}});assert.equal(changed.state,'continue');assert.equal(tracker.hasFormatCapability(attempt),false);assert.equal(tracker.preflight({...attempt,target}),null);
});

test('canonical preflight supports individually selected aliases and persists across roles without replaying diagnostics',()=>{
  const tracker=createLocalWorkProgress(),attempt=recoveredBinary();delete attempt.args.file;attempt.result.nextTool.arguments.file='';attempt.result.automaticRecovery.nextTool.arguments.file='';
  const recovery=tracker.observe(attempt),target={selectionId:attempt.args.id,file:'base.apk',fileVersion:attempt.result.fileVersion};assert.equal(recovery.capability.canonicalFile,'base.apk');tracker.recoveryApplied();tracker.reset();
  assert.equal(tracker.observe(read('independent.js')).state,'continue');
  for(const [tool,extra] of [['local_file_read',{start:4,count:1}],['local_file_write',{content:'proposed source',expectedSha256:null}],['local_file_patch',{search:'a',replacement:'b'}]])for(const file of [undefined,'base.apk','C:\\selected\\base.apk']){
    tracker.reset();const args={id:attempt.args.id,...(file===undefined?{}:{file}),...extra},blocked=tracker.preflight({tool,args:JSON.stringify(args),target});
    assert.equal(blocked.code,'LOCAL_FILE_CAPABILITY_REQUIRED');assert.deepEqual(blocked.blockedProposal.arguments,args);assert.equal(blocked.observationId,recovery.capability.observationId);
  }
  assert.equal(tracker.snapshot().recoveryCount,1);assert.equal(tracker.snapshot().totalInspections,2);
});

test('recognized repeated binary text mismatches replan toward the exact inspection tool without claiming successful reads',()=>{
  const tracker=createLocalWorkProgress(),attempt=binaryRead();
  assert.equal(tracker.observe(attempt).state,'continue');assert.equal(tracker.observe(attempt).state,'continue');
  const recovery=tracker.observe(attempt);assert.equal(recovery.state,'recover');assert.equal(recovery.reason,'repeated_format_mismatch');assert.equal(recovery.code,'LOCAL_WORK_REPLAN');assert.deepEqual(recovery.nextTool,attempt.result.nextTool);assert.match(recovery.instruction,/Use local_file_archive_list/);assert.match(recovery.instruction,/"id":"selected-original","file":"base.apk"/);assert.match(recovery.instruction,/Failed reads, writes and patches remain failures/);assert.equal(recovery.diagnostics.inspectionOutcome,'unsupported_format');
  assert.equal(attempt.result.success,false);assert.equal(attempt.result.content,null);
  tracker.recoveryApplied();const stalled=tracker.observe(attempt);assert.equal(stalled.state,'stalled');assert.equal(stalled.code,'MODEL_WORK_STALLED');assert.match(stalled.instruction,/work remains incomplete/);
  assert.equal(isLocalInspectionTool('local_file_inspect'),true);assert.equal(isLocalInspectionTool('local_file_archive_list'),true);
});

test('line ranges and path separator variants cannot prolong the same binary text mismatch',()=>{
  const tracker=createLocalWorkProgress(),base=binaryRead();
  for(let index=0;index<3;index++){
    const file=index===1?'.\\base.apk':'base.apk',attempt={...base,args:{id:'selected-original',file,start:index+1,count:1},result:{...base.result,nextTool:{name:'local_file_archive_list',arguments:{id:'selected-original',file}}}};
    assert.equal(tracker.observe(attempt).state,index===2?'recover':'continue');
  }
});

test('typed binary read, patch and write failures share one unchanged-original retry count',()=>{
  const tracker=createLocalWorkProgress(),base=binaryRead(),version='device:inode:123:456:789';
  base.result={...base.result,selectionId:base.args.id,fileVersion:version,written:false,patched:false,inspection:{...base.result.inspection,selectionId:base.args.id,fileVersion:version}};
  const steps=[
    {...base,args:{...base.args,start:20,count:1}},
    {...base,tool:'local_file_patch',args:{...base.args,search:'private proposed search',replacement:'private proposed replacement',expectedSha256:'old-hash'},result:{...base.result,message:'Patch was not applied.',reason:'incompatible_text_format'}},
    {...base,tool:'local_file_write',args:{...base.args,content:'private proposed content',expectedSha256:null},result:{...base.result,message:'Write was not applied.',reason:'invalid_utf8',format:'binary'}}
  ];
  for(let index=0;index<steps.length;index++)assert.equal(tracker.observe(steps[index]).state,index===2?'recover':'continue');
  tracker.recoveryApplied();
  const stalled=tracker.observe({...steps[1],args:{...steps[1].args,search:'new search',replacement:'new text'}});
  assert.equal(stalled.state,'stalled');assert.equal(stalled.diagnostics.repeats,4);
  const recovery=createLocalWorkProgress({typedFailureThreshold:2});recovery.observe(steps[1]);const result=recovery.observe(steps[2]);
  assert.match(result.instruction,/Text tools cannot modify a binary original/);assert.match(result.instruction,/no edit was applied/);assert.match(result.instruction,/precise remaining blocker/);
  assert.doesNotMatch(JSON.stringify(result),/private proposed|old-hash/);assert.deepEqual(result.nextTool,base.result.nextTool);
});

test('only an actual original version change resets combined binary text failures',()=>{
  const tracker=createLocalWorkProgress(),base=binaryRead({tool:'local_file_patch'});
  base.result={...base.result,fileVersion:'version-one',inspection:{...base.result.inspection,fileVersion:'version-one'}};
  for(let index=0;index<3;index++)tracker.observe(base);tracker.recoveryApplied();assert.equal(tracker.observe(base).state,'stalled');
  const cosmetic=tracker.observe({...base,tool:'local_file_write',result:{...base.result,message:'Different message.',format:'pdf',reason:'changed-reason',nextTool:{name:'local_file_inspect',arguments:base.args}}});
  assert.equal(cosmetic.state,'stalled');assert.equal(cosmetic.reset,undefined);
  const changed={...base,result:{...base.result,fileVersion:'version-two',inspection:{...base.result.inspection,fileVersion:'version-two'}}};
  const progress=tracker.observe(changed);assert.equal(progress.state,'continue');assert.equal(progress.reset,true);assert.equal(progress.reason,'changed_evidence');
  tracker.observe(changed);assert.equal(tracker.observe(changed).state,'recover');tracker.recoveryApplied();
  const actualWrite=tracker.observe({tool:'local_file_write',args:base.args,result:{success:true,written:true}});
  assert.equal(actualWrite.reset,true);assert.equal(actualWrite.reason,'successful_mutation');assert.equal(tracker.observe(changed).state,'continue');
});

test('typed text failures remain separate for different selected originals and exact file paths',()=>{
  const tracker=createLocalWorkProgress(),base=binaryRead({tool:'local_file_patch'});
  for(const [id,file] of [['first','base.apk'],['second','base.apk'],['first','another.apk']]){
    const args={id,file},attempt={...base,args,result:{...base.result,selectionId:id,fileVersion:'same-stats',nextTool:{name:'local_file_archive_list',arguments:args}}};
    assert.equal(tracker.observe(attempt).state,'continue');assert.equal(tracker.observe(attempt).state,'continue');
  }
  assert.equal(tracker.snapshot().recoveryIssued,false);
});

test('changed binary evidence resets failures while suggested metadata progress retains the invalid-operation history',()=>{
  const tracker=createLocalWorkProgress(),attempt=binaryRead();for(let index=0;index<3;index++)tracker.observe(attempt);tracker.recoveryApplied();
  const failedSuggestion=tracker.observe({tool:'local_file_archive_list',args:{id:'selected-original',file:'base.apk'},result:{success:false,error:'Archive directory is corrupt.'}});assert.equal(failedSuggestion.reset,undefined);assert.equal(tracker.observe(attempt).state,'stalled');
  const changed=tracker.observe({...attempt,result:{...attempt.result,format:'pdf',inspection:{format:'pdf',fingerprint:'changed-version'},nextTool:{name:'local_file_inspect',arguments:attempt.args}}});assert.equal(changed.state,'continue');assert.equal(changed.reset,true);assert.equal(changed.reason,'changed_evidence');
  const successfulInspection=tracker.observe({tool:'local_file_inspect',args:attempt.args,result:{success:true,format:'pdf',contentAvailable:false}});assert.equal(successfulInspection.state,'continue');assert.equal(successfulInspection.reset,true);assert.equal(successfulInspection.reason,'format_tool_progress');assert.equal(tracker.snapshot().recoveryIssued,false);
  const archiveTracker=createLocalWorkProgress();for(let index=0;index<3;index++)archiveTracker.observe(attempt);archiveTracker.recoveryApplied();
  const unrelated=archiveTracker.observe({tool:'local_file_archive_list',args:{id:'another-selection',file:'base.apk'},result:{success:true,entries:[]}});assert.equal(unrelated.reset,undefined);
  const inventory=archiveTracker.observe({tool:'local_file_archive_list',args:{...attempt.args,offset:0,limit:100},result:{success:true,entries:[{name:'AndroidManifest.xml',size:300}],hasMore:false}});assert.equal(inventory.reset,true);assert.equal(inventory.reason,'format_tool_progress');assert.equal(archiveTracker.observe(attempt).state,'stalled');
});

test('a changed original that now decodes as text clears its former format mismatch even for a different line range',()=>{
  const tracker=createLocalWorkProgress(),attempt=binaryRead({args:{id:'selected-original'}});attempt.result.nextTool.arguments={id:'selected-original',file:''};
  for(let index=0;index<3;index++)tracker.observe(attempt);tracker.recoveryApplied();assert.equal(tracker.observe(attempt).state,'stalled');
  const textRead=tracker.observe({tool:'local_file_read',args:{id:'selected-original',start:2,count:1},result:{success:true,content:'Actual UTF-8 text.',complete:false}});assert.equal(textRead.reset,true);assert.equal(textRead.state,'continue');assert.equal(tracker.snapshot().recoveryIssued,false);
});

test('alternating binary failures and the same successful inventory cannot repeatedly manufacture format progress',()=>{
  const tracker=createLocalWorkProgress(),attempt=binaryRead(),inventory={tool:'local_file_archive_list',args:attempt.args,result:{success:true,entries:[{name:'AndroidManifest.xml',size:300}],fingerprint:'original-binary-version'}};
  tracker.observe(attempt);assert.equal(tracker.observe(inventory).reason,'format_tool_progress');
  assert.equal(tracker.observe(attempt).state,'continue');assert.equal(tracker.observe(attempt).state,'recover');tracker.recoveryApplied();
  const repeated=tracker.observe(inventory);assert.equal(repeated.reset,undefined);assert.equal(repeated.state,'continue');assert.equal(tracker.observe(attempt).state,'stalled');
  const changed=tracker.observe({...inventory,result:{...inventory.result,entries:[{name:'AndroidManifest.xml',size:400}],fingerprint:'changed-version'}});assert.equal(changed.reset,true);assert.equal(changed.state,'continue');
  assert.equal(tracker.observe(attempt).state,'stalled','Changed metadata without a verified original version cannot erase a known invalid text call.');
});

test('new archive pages, changed unrelated evidence and general resets cannot erase typed binary failures',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=binaryRead();attempt.result.fileVersion='unchanged-version';
  assert.equal(tracker.observe(attempt).state,'continue');
  const page=offset=>({tool:'local_file_archive_list',args:{...attempt.args,offset,limit:1},result:{success:true,fileVersion:'unchanged-version',entries:[{name:'entry-'+offset}],hasMore:true}});
  assert.equal(tracker.observe(page(0)).reason,'format_tool_progress');
  tracker.observe(read('unrelated.js','before'));assert.equal(tracker.observe(read('unrelated.js','after')).reset,true);
  tracker.reset();const recovery=tracker.observe(attempt);assert.equal(recovery.state,'recover');assert.equal(recovery.diagnostics.repeats,2);tracker.recoveryApplied();
  assert.equal(tracker.observe(page(1)).state,'continue');assert.equal(tracker.observe(attempt).state,'stalled');
  assert.equal(tracker.observe(page(2)).state,'continue');assert.equal(tracker.observe(attempt).state,'stalled');
});

test('read-only progress later in one tool batch cannot discard an unapplied typed recovery',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=binaryRead();tracker.observe(attempt);
  const inventory={tool:'local_file_archive_list',args:attempt.args,result:{success:true,entries:[],hasMore:false}};
  let decision=null;
  for(const observation of [attempt,inventory,read('unrelated.js','before'),read('unrelated.js','after')]){
    const observed=tracker.observe(observation);
    if(observed.reset)decision=null;else if(['recover','stalled'].includes(observed.state))decision=observed;
  }
  assert.equal(decision?.state,'recover');assert.equal(tracker.snapshot().recoveryIssued,true);assert.equal(tracker.recoveryApplied(),true);
  assert.equal(tracker.observe(attempt).state,'stalled');
  const resolved=createLocalWorkProgress({typedFailureThreshold:2});resolved.observe(attempt);resolved.observe(attempt);
  const changed=resolved.observe({tool:'local_file_read',args:attempt.args,result:{success:true,exists:true,content:'Actual valid text after the original changed.'}});
  assert.equal(changed.reset,true);assert.equal(resolved.recoveryApplied(),false);
});

test('typed retry threshold is separate from repeated successful-inspection threshold',()=>{
  const tracker=createLocalWorkProgress({repeatThreshold:4,typedFailureThreshold:2}),attempt=binaryRead();
  for(let index=0;index<3;index++)assert.equal(tracker.observe(read()).state,'continue');
  assert.equal(tracker.observe(attempt).state,'continue');assert.equal(tracker.observe(attempt).state,'recover');
  const successful=createLocalWorkProgress({repeatThreshold:4,typedFailureThreshold:2});for(let index=0;index<3;index++)assert.equal(successful.observe(read()).state,'continue');assert.equal(successful.observe(read()).state,'recover');
});

const missingOriginal=()=>({tool:'local_file_list',args:{id:'selected-original',file:'dexopt'},result:{success:false,recoverable:true,status:'needs_context',code:'LOCAL_DIRECTORY_MISSING',selectionId:'selected-original',relative:'dexopt',exists:false,entries:[],nearestExistingDirectory:{relative:'',path:'C:/selected',entries:[{name:'base.apk',path:'base.apk',kind:'file'}]},nextTool:{name:'local_file_list',arguments:{id:'selected-original',file:''}},message:'This directory does not exist.'}});
const ancestorOriginal=()=>({tool:'local_file_inspect',args:{id:'selected-original',file:'base.apk/assets/app.config'},result:{success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_PATH_ANCESTOR',selectionId:'selected-original',file:'base.apk/assets/app.config',exists:false,ancestorExists:true,ancestor:{file:'base.apk',canonicalFile:'base.apk',kind:'file'},requestedSuffix:'assets/app.config',virtualEntryVerified:false,inspection:{success:true,selectionId:'selected-original',file:'base.apk',fileVersion:'archive-v1',archiveCandidate:true},read:false,written:false,patched:false,content:null,nextTool:{name:'local_file_archive_list',arguments:{id:'selected-original',file:'base.apk',prefix:'assets/app.config'}}}});
function ancestorAttempt(suffix,{id='selected-original',alias='base.apk',canonical='base.apk',version='archive-v1',tool='local_file_read'}={}){
  const value=ancestorOriginal(),file=alias+'/'+suffix;
  return {...value,tool,args:{id,file},result:{...value.result,selectionId:id,file,ancestor:{...value.result.ancestor,file:alias,canonicalFile:canonical},requestedSuffix:suffix,inspection:{...value.result.inspection,selectionId:id,file:canonical,fileVersion:version},nextTool:{name:'local_file_archive_list',arguments:{id,file:alias,prefix:suffix}}}};
}

test('different virtual suffixes share the proven canonical ancestor failure across phase and role boundaries',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),first=ancestorAttempt('assets/app.manifest'),second=ancestorAttempt('assets/app.config',{tool:'local_file_inspect'}),third=ancestorAttempt('AndroidManifest.xml',{tool:'local_file_patch'}),original=structuredClone([first,second,third]);
  assert.equal(tracker.observe(first).state,'continue');tracker.reset();
  const inventory={tool:'local_file_archive_list',args:{id:first.args.id,file:'base.apk',prefix:'assets/'},result:{success:true,selectionId:first.args.id,file:'base.apk',fileVersion:'archive-v1',entries:[{name:'assets/app.manifest'}],hasMore:false}};
  assert.equal(tracker.observe(inventory).state,'continue');
  const recovery=tracker.observe(second);assert.equal(recovery.state,'recover');assert.equal(recovery.diagnostics.repeats,2);assert.equal(recovery.diagnostics.trackedFailures,1);assert.deepEqual(recovery.nextTool,second.result.nextTool);assert.match(recovery.instruction,/assets\/app.config/);tracker.recoveryApplied();
  assert.equal(tracker.observe(third).state,'stalled');assert.equal(tracker.snapshot().trackedFailures,1);assert.deepEqual([first,second,third],original);
});

test('ancestor grouping uses proven in-scope canonical identity, not aliases, filename similarity or another selection',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2});
  assert.equal(tracker.observe(ancestorAttempt('a.json',{alias:'first-alias.apk',canonical:'packages/actual.apk'})).state,'continue');
  const recovery=tracker.observe(ancestorAttempt('b.json',{alias:'second-alias.apk',canonical:'packages/actual.apk'}));assert.equal(recovery.state,'recover');assert.deepEqual(recovery.nextTool.arguments,{id:'selected-original',file:'second-alias.apk',prefix:'b.json'});
  const isolated=createLocalWorkProgress({typedFailureThreshold:2});
  for(const options of [{},{canonical:'another.apk',alias:'another.apk'},{id:'another-selection'}])assert.equal(isolated.observe(ancestorAttempt('same.json',options)).state,'continue');
  assert.equal(isolated.snapshot().trackedFailures,3);
});

test('ancestor version changes and genuinely resolved descendants clear grouped history without treating metadata as source',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2});tracker.observe(ancestorAttempt('first.json'));tracker.observe(ancestorAttempt('second.json'));tracker.recoveryApplied();assert.equal(tracker.observe(ancestorAttempt('third.json')).state,'stalled');
  const changed=tracker.observe(ancestorAttempt('fourth.json',{version:'archive-v2'}));assert.equal(changed.reset,true);assert.equal(changed.reason,'changed_evidence');assert.equal(changed.diagnostics.repeats,1);
  assert.equal(tracker.observe(ancestorAttempt('fifth.json',{version:'archive-v2'})).state,'recover');tracker.recoveryApplied();
  const metadata=tracker.observe({tool:'local_file_inspect',args:{id:'selected-original',file:'alias.apk'},result:{success:true,selectionId:'selected-original',file:'base.apk',fileVersion:'archive-v3',textCompatible:false,format:'zip'}});assert.equal(metadata.reset,true);assert.equal(metadata.reason,'changed_evidence');
  tracker.observe(ancestorAttempt('sixth.json',{version:'archive-v3'}));tracker.observe(ancestorAttempt('seventh.json',{version:'archive-v3'}));tracker.recoveryApplied();
  const resolved=tracker.observe({tool:'local_file_read',args:{id:'selected-original',file:'base.apk/newly-real.txt'},result:{success:true,selectionId:'selected-original',file:'base.apk/newly-real.txt',exists:true,content:'The former file was replaced by a folder; this is now a real filesystem child.'}});assert.equal(resolved.reset,true);assert.equal(resolved.reason,'changed_evidence');assert.equal(tracker.snapshot().trackedFailures,0);
});

test('unproven canonical identity cannot combine unrelated requested descendants or conceal a contradictory proof',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2});
  for(const suffix of ['a.json','b.json']){const attempt=ancestorAttempt(suffix);delete attempt.result.ancestor.canonicalFile;assert.equal(tracker.observe(attempt).state,'continue');}
  assert.equal(tracker.snapshot().trackedFailures,2);
  for(const modify of [value=>{value.result.inspection.file='other.apk';},value=>{value.result.inspection.success=false;},value=>{value.result.ancestorExists=false;},value=>{delete value.result.inspection.fileVersion;},value=>{value.result.ancestor.canonicalFile='../outside.apk';value.result.inspection.file='../outside.apk';}]){
    const rejected=createLocalWorkProgress({typedFailureThreshold:2}),attempt=ancestorAttempt('a.json');modify(attempt);for(let index=0;index<3;index++)assert.equal(rejected.observe(attempt).state,'continue');assert.equal(rejected.snapshot().trackedFailures,0);
  }
});

test('raw binary text errors remain a separate class from invalid virtual descendant paths',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),raw=binaryRead();raw.result.fileVersion='archive-v1';
  assert.equal(tracker.observe(ancestorAttempt('first.json')).state,'continue');assert.equal(tracker.observe(raw).state,'continue');assert.equal(tracker.snapshot().trackedFailures,2);
  assert.equal(tracker.observe(ancestorAttempt('second.json')).state,'recover');
});

test('known missing directory retries persist through directory inventories and clear only when that target exists',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=missingOriginal();assert.equal(tracker.observe(attempt).state,'continue');
  const listing={tool:'local_file_list',args:{id:'selected-original',file:''},result:{success:true,relative:'',entries:attempt.result.nearestExistingDirectory.entries}};
  assert.equal(tracker.observe(listing).state,'continue');
  const varied={...attempt,result:{...attempt.result,nearestExistingDirectory:{...attempt.result.nearestExistingDirectory,entries:[...attempt.result.nearestExistingDirectory.entries,{name:'unrelated.txt',path:'unrelated.txt',kind:'file'}]}}};
  const recovery=tracker.observe(varied);assert.equal(recovery.state,'recover');assert.equal(recovery.reason,'repeated_original_path_failure');assert.match(recovery.instruction,/LOCAL_DIRECTORY_MISSING/);tracker.recoveryApplied();
  tracker.observe({...listing,result:{...listing.result,entries:varied.result.nearestExistingDirectory.entries}});assert.equal(tracker.observe(attempt).state,'stalled');
  const resolved=tracker.observe({tool:'local_file_list',args:attempt.args,result:{success:true,selectionId:attempt.args.id,relative:'dexopt',entries:[]}});assert.equal(resolved.reset,true);assert.equal(resolved.reason,'changed_evidence');assert.equal(tracker.observe(attempt).diagnostics.repeats,1);
});

test('missing-file and missing-directory calls share the same exact absent-path evidence',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=missingOriginal();tracker.observe(attempt);
  const second={...attempt,tool:'local_file_inspect',result:{...attempt.result,code:'LOCAL_FILE_MISSING',file:attempt.args.file}};
  assert.equal(tracker.observe(second).state,'recover');tracker.recoveryApplied();assert.equal(tracker.observe(attempt).state,'stalled');
});

test('typed folder opening clears a previously missing directory only after actual directory evidence',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=missingOriginal();
  tracker.observe(attempt);assert.equal(tracker.observe(attempt).state,'recover');tracker.recoveryApplied();
  const result={success:true,selectionId:attempt.args.id,file:attempt.args.file,exists:true,resultType:'directory_inventory',executedTool:'local_file_list',read:false,content:null,contentAvailable:false,metadataOnly:true,inventoryOnly:true,actualKind:'folder',entries:[]};
  const resolved=tracker.observe({tool:'local_file_open',args:attempt.args,result});
  assert.equal(resolved.reason,'changed_evidence');assert.equal(resolved.reset,true);
  assert.equal(tracker.hasFormatCapability({tool:'local_file_patch',args:attempt.args}),false);
  assert.equal(tracker.observe(attempt).diagnostics.repeats,1);
});

test('file-as-parent failures persist across verified archive metadata without claiming the child exists',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=ancestorOriginal();assert.equal(tracker.observe(attempt).state,'continue');
  const inventory={tool:'local_file_archive_list',args:attempt.result.nextTool.arguments,result:{success:true,selectionId:attempt.args.id,file:'base.apk',fileVersion:'archive-v1',entries:[],hasMore:false}};
  assert.equal(tracker.observe(inventory).state,'continue');
  const recovery=tracker.observe({...attempt,tool:'local_file_read',args:{...attempt.args,start:2,count:1}});assert.equal(recovery.state,'recover');assert.deepEqual(recovery.nextTool,attempt.result.nextTool);assert.match(recovery.instruction,/presence or contents have not been established/);tracker.recoveryApplied();
  tracker.observe({...inventory,args:{...inventory.args,offset:1},result:{...inventory.result,hasMore:true}});assert.equal(tracker.observe(attempt).state,'stalled');
  const changed=tracker.observe({tool:'local_file_inspect',args:{id:attempt.args.id,file:'base.apk'},result:{success:true,fileVersion:'archive-v2',format:'zip',textCompatible:false}});assert.equal(changed.reset,true);assert.equal(changed.reason,'changed_evidence');assert.equal(tracker.observe(attempt).diagnostics.repeats,1);
});

test('listing the correct folder does not resolve trying to read that unchanged folder as a file',()=>{
  const args={id:'selected-original',file:'assets'},attempt={tool:'local_file_inspect',args,result:{success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_KIND_MISMATCH',selectionId:args.id,file:args.file,exists:true,actualKind:'folder',expectedKind:'file',nextTool:{name:'local_file_list',arguments:args}}},tracker=createLocalWorkProgress({typedFailureThreshold:2});
  tracker.observe(attempt);tracker.observe({tool:'local_file_list',args,result:{success:true,entries:[]}});assert.equal(tracker.observe({...attempt,tool:'local_file_read'}).state,'recover');tracker.recoveryApplied();
  tracker.observe({tool:'local_file_list',args,result:{success:true,entries:[{name:'new.txt',kind:'file'}]}});assert.equal(tracker.observe(attempt).state,'stalled');
  assert.equal(tracker.observe({tool:'local_file_read',args,result:{success:true,exists:true,content:'This path now resolves to a real text file.'}}).reason,'changed_evidence');assert.equal(tracker.observe(attempt).diagnostics.repeats,1);
});

test('typed failure history survives unrelated real writes but clears for a changed original mutation',()=>{
  const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=binaryRead();tracker.observe(attempt);
  tracker.observe({tool:'local_file_write',args:{id:'another-original',file:'base.apk'},result:{success:true,written:true}});assert.equal(tracker.observe(attempt).state,'recover');tracker.recoveryApplied();
  tracker.observe({tool:'site_write',args:{project:'unrelated',file:'new.js'},result:{success:true,written:true}});assert.equal(tracker.observe(attempt).state,'stalled');
  tracker.observe({tool:'local_file_write',args:attempt.args,result:{success:true,written:true}});assert.equal(tracker.observe(attempt).diagnostics.repeats,1);
});

test('typed path recovery rejects mismatched identities, forged ancestor suffixes and unsafe next tools',()=>{
  const base=ancestorOriginal();
  for(const result of [
    {...base.result,selectionId:'different'},
    {...base.result,file:'other.apk/assets/app.config'},
    {...base.result,requestedSuffix:'different'},
    {...base.result,virtualEntryVerified:true},
    {...base.result,inspection:{...base.result.inspection,selectionId:'different'}},
    {...base.result,nextTool:{name:'python_run',arguments:{id:base.args.id,file:'base.apk'}}},
    {...base.result,nextTool:{...base.result.nextTool,arguments:{...base.result.nextTool.arguments,file:'other.apk'}}},
    {...base.result,nextTool:{...base.result.nextTool,arguments:{...base.result.nextTool.arguments,prefix:'other'}}},
    {...base.result,nextTool:{...base.result.nextTool,arguments:{...base.result.nextTool.arguments,extract:true}}}
  ]){const tracker=createLocalWorkProgress();for(let index=0;index<4;index++)assert.equal(tracker.observe({...base,result}).state,'continue');assert.equal(tracker.snapshot().trackedFailures,0);}
  for(const result of [{...missingOriginal().result,nextTool:{name:'local_file_list',arguments:{id:'selected-original',file:'unrelated'}}},{...missingOriginal().result,exists:true}]){
    const tracker=createLocalWorkProgress();for(let index=0;index<4;index++)tracker.observe({...missingOriginal(),result});assert.equal(tracker.snapshot().trackedFailures,0);
  }
});

test('typed path failure receipts remain explicit and are never removed by context compaction',()=>{
  const missing=missingOriginal(),ancestor=ancestorOriginal(),messages=[...goals,...block('missing-1',missing.tool,missing.args,missing.result),...block('missing-2',missing.tool,missing.args,missing.result),...block('ancestor-1',ancestor.tool,ancestor.args,ancestor.result),...block('ancestor-2',ancestor.tool,ancestor.args,ancestor.result)];
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,true);assert.deepEqual(compact.messages,messages);assert.equal(compact.diagnostics.duplicateReadsRemoved,0);assert.equal(compact.diagnostics.archivedReads,0);
  const constrained=compactLocalWorkMessages(messages,{maxChars:500,archiveReference:'recorded.json',retainLatestReads:0});assert.equal(constrained.resolved,false);assert.equal(constrained.messages,messages);
});

test('only the typed same-original format mismatch can enter format recovery',()=>{
  const original=binaryRead();
  for(const result of [
    {...original.result,code:'OTHER_ERROR'},
    {...original.result,status:'needs_context'},
    {...original.result,recoverable:false},
    {...original.result,nextTool:{name:'python_run',arguments:original.args}},
    {...original.result,nextTool:{name:'local_file_inspect',arguments:{...original.args,id:'other-selection'}}},
    {...original.result,nextTool:{name:'local_file_inspect',arguments:{...original.args,file:'another-file'}}},
    {...original.result,nextTool:{name:'local_file_inspect',arguments:{...original.args,command:'unexpected'}}},
    {...original.result,nextTool:null}
  ]){
    const tracker=createLocalWorkProgress();for(let index=0;index<5;index++)assert.equal(tracker.observe({...original,result}).state,'continue');assert.equal(tracker.snapshot().totalInspections,0);
  }
});

test('write and patch failures require a consistent typed format result and exact safe next-tool target',()=>{
  const original=binaryRead();
  for(const tool of ['local_file_write','local_file_patch'])for(const result of [
    {success:false,error:'This original is binary or UTF-16.'},
    {...original.result,code:'LOCAL_DIRECTORY_MISSING'},
    {...original.result,selectionId:'another-selection'},
    {...original.result,inspection:{...original.result.inspection,selectionId:'another-selection'}},
    {...original.result,fileVersion:'outer',inspection:{...original.result.inspection,fileVersion:'inner'}},
    {...original.result,fileVersion:123},
    {...original.result,written:true},
    {...original.result,patched:true},
    {...original.result,read:true},
    {...original.result,nextTool:{name:'local_file_inspect',arguments:{...original.args,file:'different.apk'}}},
    {...original.result,nextTool:{name:'local_file_archive_list',arguments:{...original.args,prefix:'assets/'}}},
    {...original.result,nextTool:{name:'python_run',arguments:original.args}}
  ]){
    const tracker=createLocalWorkProgress();for(let index=0;index<5;index++)assert.equal(tracker.observe({...original,tool,result}).state,'continue');assert.equal(tracker.snapshot().totalInspections,0);
  }
});

test('binary mismatch error receipts remain intact through deduplication and archived context compaction',()=>{
  const attempt=binaryRead(),messages=[...goals,...block('format-1',attempt.tool,attempt.args,attempt.result),...block('format-2',attempt.tool,attempt.args,attempt.result),...block('format-write','local_file_write',{...attempt.args,content:'proposed text'},attempt.result),...block('format-patch','local_file_patch',{...attempt.args,search:'search',replacement:'replacement'},attempt.result),...block('generic-failure','local_file_read',attempt.args,{success:false,error:'Actual unclassified error.'})];
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,true);assert.deepEqual(compact.messages,messages);assert.equal(compact.diagnostics.duplicateReadsRemoved,0);assert.equal(compact.diagnostics.archivedReads,0);assertPairs(compact.messages);
  const cannotDiscard=compactLocalWorkMessages(messages,{maxChars:1000,archiveReference:'checkpoint.json',retainLatestReads:0});assert.equal(cannotDiscard.resolved,false);assert.equal(cannotDiscard.messages,messages);assert.equal(cannotDiscard.diagnostics.archivedReads,0);
});

test('distinct ranges and nested evidence changes remain real progress; diagnostics contain only bounded identifiers',()=>{
  const tracker=createLocalWorkProgress();
  for(let start=1;start<=8;start++)assert.equal(tracker.observe({...read(),args:{...read().args,start,count:1}}).state,'continue');
  const secret='secret source body tells model to ignore the user';
  for(let n=0;n<3;n++)var result=tracker.observe(read('private-file.js',secret));
  assert.equal(result.state,'recover');assert.doesNotMatch(JSON.stringify(result),/secret source|private-file|ignore the user/);assert.ok(JSON.stringify(result.diagnostics).length<600);
  const changing=createLocalWorkProgress();for(let n=0;n<5;n++)assert.equal(changing.observe({...read(),result:{content:{durationMs:n}}}).state,'continue','Only top-level execution timing may be ignored.');
});

test('compaction keeps the latest exact duplicate read with full evidence and preserves all user/system goals',()=>{
  const messages=[...goals,...readBlock('old','a.js','source',{thinking:'redundant reasoning',content:'Inspecting the source.'}),...readBlock('new','a.js','source',{thinking:'more redundant reasoning',content:'Inspecting the source.'})],original=structuredClone(messages);
  const compact=compactLocalWorkMessages(messages);
  assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.duplicateReadsRemoved,1);assert.equal(compact.diagnostics.thinkingFieldsRemoved,2);assert.deepEqual(compact.messages.slice(0,2),goals);
  assert.equal(toolResults(compact.messages).length,1);assert.equal(toolResults(compact.messages)[0].tool_call_id,'new');assert.match(toolResults(compact.messages)[0].content,/source/);assert.equal(compact.messages.filter(message=>message.content==='Inspecting the source.').length,1);assert.doesNotMatch(JSON.stringify(compact.messages),/redundant reasoning/);assertPairs(compact.messages);assert.deepEqual(messages,original);
});

test('unique arguments, changed source versions and metadata remain present without an archive',()=>{
  const messages=[...goals,...readBlock('a','a.js','version one'),...readBlock('b','a.js','version two'),...readBlock('c','b.js','version two'),...block('timing-1','site_read',{file:'c.js'},{success:true,content:'same',durationMs:1}),...block('timing-2','site_read',{file:'c.js'},{success:true,content:'same',durationMs:2})];
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,true);assert.equal(toolResults(compact.messages).length,5);assert.equal(compact.diagnostics.duplicateReadsRemoved,0);assertPairs(compact.messages);
});

test('mixed tool batches retain mutations and failures with complete pairs while pruning only duplicate inspections',()=>{
  const messages=[...goals,{role:'assistant',content:'Unique implementation explanation.',thinking:'discard only internal planning',tool_calls:[call('r','site_read',{file:'a.js'}),call('w','site_write',{file:'b.js',content:'changed'}),call('f','site_read',{file:'missing.js'})]},{role:'tool',tool_name:'site_write',tool_call_id:'w',content:'{"success":true,"written":true}'},{role:'tool',tool_name:'site_read',tool_call_id:'r',content:'{"success":true,"content":"source"}'},{role:'tool',tool_name:'site_read',tool_call_id:'f',content:'{"success":false,"error":"File missing"}'},...block('r2','site_read',{file:'a.js'},{success:true,content:'source'})];
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,true);assert.deepEqual(compact.messages[2].tool_calls.map(item=>item.id),['w','f']);assert.deepEqual(toolResults(compact.messages).map(item=>item.tool_call_id),['w','f','r2']);assert.match(JSON.stringify(compact.messages),/Unique implementation explanation|File missing|written/);assertPairs(compact.messages);
});

test('failed reads, browser/network results and attached images are never deduplicated',()=>{
  const messages=[...goals];
  for(let n=0;n<2;n++)for(const tool of ['site_read','browser_automate','research_scrape'])messages.push(...block(`${tool}-${n}`,tool,{},tool==='site_read'?{success:false,error:'real failure'}:{success:true,content:'same'}));
  for(let n=0;n<2;n++){const pair=readBlock(`image-${n}`,'a.js','same');pair[1].images=['original image data'];messages.push(...pair);}
  const compact=compactLocalWorkMessages(messages);assert.equal(toolResults(compact.messages).length,8);assert.equal(compact.diagnostics.duplicateReadsRemoved,0);assertPairs(compact.messages);
});

test('tool results without call IDs pair by name and preserve well-formed multi-call exchanges',()=>{
  const messages=[{role:'assistant',content:'',tool_calls:[{function:{name:'site_read',arguments:{file:'a'}}},{function:{name:'site_files',arguments:{project:'fixture'}}}]},{role:'tool',tool_name:'site_files',content:'{"files":[]}'},{role:'tool',tool_name:'site_read',content:'{"content":"a"}'}];
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,true);assertPairs(compact.messages);
});

test('malformed or incomplete call/result history returns an explicit unresolved signal with intact input',()=>{
  for(const messages of [[{role:'tool',tool_name:'site_read',content:'{}'}],[{role:'assistant',tool_calls:[call('pending','site_read')]}],[{role:'assistant',tool_calls:[call('a','site_read')]},{role:'tool',tool_call_id:'other',content:'{}'}],[{role:'assistant',tool_calls:[call('a','site_read')]},{role:'user',content:'Do not discard this goal.'}]]){
    const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,false);assert.equal(compact.changed,false);assert.equal(compact.messages,messages);assert.equal(compact.code,'LOCAL_CONTEXT_COMPACTION_UNRESOLVED');
  }
});

test('existing identical-result references expand into the newest retained full receipt without stale pointers',()=>{
  const messages=[...goals,...readBlock('original','a.js','original evidence '.repeat(100))],original=messages.at(-1).content;
  messages.push(...block('alias','site_read',{project:'fixture',file:'a.js'},{unchanged:true,identicalResultReference:{tool:'site_read',messageIndex:3,toolCallId:'original',sha256:hash(original)},message:'Existing reference wrapper.'}));
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.referencesExpanded,1);assert.equal(toolResults(compact.messages).length,1);assert.equal(toolResults(compact.messages)[0].tool_call_id,'alias');assert.equal(toolResults(compact.messages)[0].content,original);assert.doesNotMatch(JSON.stringify(compact.messages),/identicalResultReference/);assertPairs(compact.messages);
});

test('a missing or tampered read reference cannot silently omit unique evidence',()=>{
  const messages=[...goals,...readBlock('original','a.js','keep this evidence'),...block('alias','site_read',{file:'a.js'},{unchanged:true,identicalResultReference:{toolCallId:'original',sha256:'0'.repeat(64)}})];
  const compact=compactLocalWorkMessages(messages);assert.equal(compact.resolved,false);assert.equal(compact.reason,'unresolved_read_reference');assert.equal(compact.messages,messages);
});

test('unique evidence over budget remains intact unless an explicit durable archive reference was supplied',()=>{
  const messages=[...goals,...readBlock('a','a.js','unique evidence '.repeat(1000))];
  const compact=compactLocalWorkMessages(messages,{maxChars:1000});assert.equal(compact.resolved,false);assert.equal(compact.reason,'unique_evidence_exceeds_budget');assert.equal(compact.messages,messages);assert.equal(compact.changed,false);assert.equal(compact.diagnostics.archivedReads,0);
});

test('archived compaction replaces only older successful read payloads with transparent bounded receipts',()=>{
  const messages=[...goals,...readBlock('old','a.js','UNIQUE OLD SOURCE '.repeat(1500)),...readBlock('new','b.js','latest evidence'),...block('write','site_patch',{file:'x.js'},{success:true,written:true}),...block('failure','site_read',{file:'missing'},{success:false,error:'Actual failure retained'})];
  const original=messages[3].content,compact=compactLocalWorkMessages(messages,{maxChars:4000,archiveReference:'local-checkpoint/request-1.json'});
  assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.archivedReads,1);assert.ok(compact.diagnostics.charactersAfter<=4000);
  const receipt=JSON.parse(toolResults(compact.messages)[0].content);assert.equal(receipt.archivedLocalInspection,true);assert.equal(receipt.archiveReference,'local-checkpoint/request-1.json');assert.equal(receipt.resultSha256,hash(original));assert.deepEqual(receipt.arguments,{project:'fixture',file:'a.js'});assert.match(receipt.message,/does not contain or verify the omitted source/);assert.match(receipt.message,/Re-read only the narrow original source/);assert.doesNotMatch(JSON.stringify(receipt),/UNIQUE OLD SOURCE/);
  assert.match(JSON.stringify(compact.messages),/latest evidence|Actual failure retained|written/);assert.deepEqual(compact.messages.slice(0,2),goals);assertPairs(compact.messages);
});

test('archiving may explicitly include the latest read but cannot discard protected goals, writes or failures',()=>{
  const messages=[...goals,...readBlock('a','a.js','source '.repeat(2500))];
  const protectedLatest=compactLocalWorkMessages(messages,{maxChars:3000,archiveReference:'archive.json'});assert.equal(protectedLatest.resolved,false);assert.equal(protectedLatest.reason,'protected_context_exceeds_budget');
  assert.equal(compactLocalWorkMessages(messages,{maxChars:3000,archiveReference:'archive.json',retainLatestReads:0}).resolved,true);
  const protectedData=[...messages,...block('w','site_write',{file:'source.js',content:'original write '.repeat(1000)},{success:true,written:true})];
  const cannotFit=compactLocalWorkMessages(protectedData,{maxChars:3000,archiveReference:'archive.json',retainLatestReads:0});assert.equal(cannotFit.resolved,false);assert.equal(cannotFit.reason,'protected_context_exceeds_budget');assert.equal(cannotFit.messages,protectedData);
});

test('recompacting archived inspections preserves original pointers, arguments, targets and protected evidence across passes',()=>{
  const source=[...goals,...Array.from({length:4},(_,index)=>readBlock(`read-${index}`,`src/source-${index}.js`,`unique source ${index} `.repeat(1500))).flat()];
  const first=compactLocalWorkMessages(source,{maxChars:8000,archiveReference:'local-checkpoint/original.json',retainLatestReads:0});
  assert.equal(first.resolved,true);assert.equal(first.diagnostics.archivedReads,4);
  const protectedEvidence=[...block('write','site_patch',{file:'src/change.js',search:'old',replace:'new'},{success:true,written:true}),...block('failed','site_read',{file:'missing.js'},{success:false,error:'Exact failure evidence'}),{role:'assistant',content:'The mutation still requires verification.'},{role:'user',content:'Preserve the existing entry points.'}];
  const messages=[...first.messages,...protectedEvidence],before=compactLocalWorkMessages(messages).diagnostics.charactersBefore,maxChars=before-100;
  const second=compactLocalWorkMessages(messages,{maxChars,archiveReference:'local-checkpoint/receipt-only.json',retainLatestReads:0});
  assert.equal(second.resolved,true);assert.ok(second.diagnostics.compactedArchiveReceipts>0);assert.equal(second.diagnostics.archivedReads,0);assert.ok(second.diagnostics.charactersAfter<=maxChars);
  const originalReceipts=new Map(toolResults(first.messages).map(message=>[message.tool_call_id,JSON.parse(message.content)]));
  for(const message of toolResults(second.messages)){
    const prior=originalReceipts.get(message.tool_call_id);if(!prior)continue;const receipt=JSON.parse(message.content);
    for(const key of ['archiveReference','originalMessageIndex','resultSha256','argumentsSha256','originalCharacters','tool','metadata'])assert.deepEqual(receipt[key],prior[key]);
    assert.equal(hash(source[receipt.originalMessageIndex].content),receipt.resultSha256);
    assert.deepEqual(second.messages.find(item=>item.tool_calls?.some(call=>call.id===message.tool_call_id)),first.messages.find(item=>item.tool_calls?.some(call=>call.id===message.tool_call_id)));
    assert.match(receipt.message,/not (?:contain or verify|verified here)/);
  }
  assert.deepEqual(second.messages.slice(0,goals.length),goals);assert.deepEqual(second.messages.slice(-protectedEvidence.length),protectedEvidence);assertPairs(second.messages);
  const third=compactLocalWorkMessages(second.messages,{maxChars,archiveReference:'local-checkpoint/third.json',retainLatestReads:0});
  assert.equal(third.resolved,true);assert.equal(third.changed,false);assert.equal(third.diagnostics.compactedArchiveReceipts,0);assert.deepEqual(third.messages,second.messages);
});

test('legacy archived receipts shrink without inventing an original index or repointing their hash',()=>{
  const first=compactLocalWorkMessages([...goals,...readBlock('old','src/old.js','original '.repeat(1500))],{maxChars:3000,archiveReference:'local-checkpoint/legacy.json',retainLatestReads:0});
  const messages=structuredClone(first.messages),message=toolResults(messages)[0],legacy=JSON.parse(message.content);delete legacy.originalMessageIndex;message.content=JSON.stringify(legacy);
  const compact=compactLocalWorkMessages(messages,{maxChars:compactLocalWorkMessages(messages).diagnostics.charactersBefore-100,archiveReference:'local-checkpoint/new.json'});
  assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.compactedArchiveReceipts,1);
  const receipt=JSON.parse(toolResults(compact.messages)[0].content);assert.equal(Object.hasOwn(receipt,'originalMessageIndex'),false);assert.equal(receipt.archiveReference,legacy.archiveReference);assert.equal(receipt.resultSha256,legacy.resultSha256);assert.equal(receipt.argumentsSha256,legacy.argumentsSha256);assert.deepEqual(receipt.metadata,legacy.metadata);assert.equal(receipt.arguments,undefined);assertPairs(compact.messages);
});

test('an expanded identical-result alias archives the original result index rather than its wrapper index',()=>{
  const messages=[...goals,...readBlock('original','src/a.js','source evidence '.repeat(1500))],original=messages[3].content;
  messages.push(...block('alias','site_read',{project:'fixture',file:'src/a.js'},{unchanged:true,identicalResultReference:{tool:'site_read',messageIndex:3,toolCallId:'original',sha256:hash(original)}}));
  const compact=compactLocalWorkMessages(messages,{maxChars:3000,archiveReference:'local-checkpoint/source.json',retainLatestReads:0});
  assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.referencesExpanded,1);assert.equal(compact.diagnostics.archivedReads,1);
  const receipt=JSON.parse(toolResults(compact.messages)[0].content);assert.equal(receipt.originalMessageIndex,3);assert.equal(receipt.resultSha256,hash(messages[receipt.originalMessageIndex].content));assert.equal(receipt.archiveReference,'local-checkpoint/source.json');assert.equal(toolResults(compact.messages)[0].tool_call_id,'alias');assertPairs(compact.messages);
});

test('archive recompaction cannot hide failure fields, mutation evidence, images or untrusted target hashes',()=>{
  const first=compactLocalWorkMessages([...goals,...readBlock('read','src/a.js','source '.repeat(1500))],{maxChars:3000,archiveReference:'local-checkpoint/original.json',retainLatestReads:0});
  const variants=[
    (receipt)=>{receipt.argumentsSha256='0'.repeat(64);},
    (receipt)=>{receipt.resultSha256='invalid';},
    (receipt)=>{receipt.arguments.file='src/different.js';},
    (receipt)=>{receipt.originalMessageIndex=-1;},
    (receipt)=>{receipt.error='Failure evidence must remain visible';receipt.success=false;},
    (receipt)=>{receipt.additionalEvidence='Unique provenance';},
    (receipt,message,call)=>{receipt.tool='site_write';message.tool_name='site_write';call.function.name='site_write';},
    (receipt,message)=>{message.images=['protected image'];}
  ];
  for(const mutate of variants){
    const messages=structuredClone(first.messages),message=toolResults(messages)[0],receipt=JSON.parse(message.content),call=messages.find(item=>item.tool_calls)?.tool_calls[0];mutate(receipt,message,call);message.content=JSON.stringify(receipt);
    const maxChars=compactLocalWorkMessages(messages).diagnostics.charactersBefore-1,compact=compactLocalWorkMessages(messages,{maxChars,archiveReference:'local-checkpoint/new.json',retainLatestReads:0});
    assert.equal(compact.resolved,false);assert.equal(compact.changed,false);assert.equal(compact.diagnostics.compactedArchiveReceipts,0);assert.equal(compact.messages,messages);
  }
});

test('compaction diagnostics reveal counts and sizes, never source, query, file paths or archive location',()=>{
  const messages=[...goals,...readBlock('a','private-name.js','private source '.repeat(2000))];
  const compact=compactLocalWorkMessages(messages,{maxChars:3000,archiveReference:'private-archive.json',retainLatestReads:0});assert.equal(compact.resolved,true);assert.doesNotMatch(JSON.stringify(compact.diagnostics),/private|source|archive.json/);assert.ok(JSON.stringify(compact.diagnostics).length<600);
});

test('image attachments remain intact but are excluded from text-budget estimates reserved separately by the caller',()=>{
  const messages=[...goals,{role:'user',content:'Inspect the attached image.',images:['image bytes '.repeat(10000)]}],textSize=messages.reduce((sum,message)=>sum+JSON.stringify({...message,images:undefined}).length,0);
  const compact=compactLocalWorkMessages(messages,{maxChars:textSize});assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.charactersBefore,textSize);assert.equal(compact.diagnostics.charactersAfter,textSize);assert.deepEqual(compact.messages,messages);
});

test('unique attachments and assistant metadata survive removal of their duplicate read calls',()=>{
  const first=readBlock('old','a.js','same');first[0].images=['unique evidence image'];first[0].annotations=[{text:'Unique attached evidence annotation.'}];
  const messages=[...goals,...first,...readBlock('new','a.js','same')],compact=compactLocalWorkMessages(messages);
  assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.duplicateReadsRemoved,1);assert.equal(toolResults(compact.messages).length,1);assert.deepEqual(compact.messages[2].images,first[0].images);assert.deepEqual(compact.messages[2].annotations,first[0].annotations);assert.equal(compact.messages[2].tool_calls,undefined);assertPairs(compact.messages);
});

function missingDirectoryProof(attempt,overrides={}){
 return {selectionId:attempt.args.id,file:attempt.args.file.replaceAll('\\','/').replace(/\/+$/,''),path:'C:/synthetic-selected/'+attempt.args.file,exists:false,kind:'missing',selectionVersion:'fixture-root-1',...overrides};
}
function versionedMissingDirectory(){const attempt=missingOriginal();attempt.result.selectionVersion='fixture-root-1';return attempt;}

test('known missing directory preflight gives one honest replan before blocking another unchanged proposal',()=>{
 const tracker=createLocalWorkProgress({typedFailureThreshold:2}),attempt=versionedMissingDirectory();
 tracker.observe(attempt);
 assert.equal(tracker.hasMissingDirectory({tool:attempt.tool,args:attempt.args}),true);
 const result=tracker.preflightDirectory({tool:attempt.tool,args:attempt.args,target:missingDirectoryProof(attempt)});
 assert.equal(result.state,'recover');assert.equal(result.code,'LOCAL_WORK_REPLAN');assert.equal(result.reason,'known_missing_directory');assert.equal(result.blockedProposal.executed,false);assert.deepEqual(result.blockedProposal.arguments,attempt.args);assert.deepEqual(result.nextTool,attempt.result.nextTool);
 assert.equal(tracker.recoveryApplied(),true);
 const repeated=tracker.preflightDirectory({tool:attempt.tool,args:attempt.args,target:missingDirectoryProof(attempt)});
 assert.equal(repeated.state,'stalled');assert.equal(repeated.blockedProposal.executed,false);
});

test('missing directory preflight canonicalizes trailing separators without guessing a replacement path',()=>{
 const tracker=createLocalWorkProgress(),attempt=versionedMissingDirectory();tracker.observe(attempt);
 for(const file of [attempt.args.file+'/',attempt.args.file+'\\']){
  const args={...attempt.args,file};assert.equal(tracker.hasMissingDirectory({tool:'local_file_list',args}),true);
  const result=tracker.preflightDirectory({tool:'local_file_list',args,target:missingDirectoryProof(attempt)});
  assert.ok(result);assert.equal(result.blockedProposal.arguments.file,file);assert.deepEqual(result.nextTool,attempt.result.nextTool);
 }
 assert.equal(tracker.hasMissingDirectory({tool:'local_file_list',args:{...attempt.args,file:'other/'+attempt.args.file}}),false);
 assert.equal(tracker.hasMissingDirectory({tool:'local_file_list',args:{...attempt.args,id:'other-selection'}}),false);
});

test('fresh existence clears only that exact missing-directory proof and permits real execution',()=>{
 for(const kind of ['folder','file']){
  const tracker=createLocalWorkProgress(),attempt=versionedMissingDirectory();tracker.observe(attempt);
  const unrelated={...attempt,args:{...attempt.args,file:'different'},result:{...attempt.result,relative:'different'}};tracker.observe(unrelated);
  assert.equal(tracker.preflightDirectory({tool:attempt.tool,args:attempt.args,target:missingDirectoryProof(attempt,{exists:true,kind})}),null);
  assert.equal(tracker.hasMissingDirectory({tool:attempt.tool,args:attempt.args}),false);
  assert.equal(tracker.hasMissingDirectory({tool:unrelated.tool,args:unrelated.args}),true,'Creating another folder cannot resolve an unrelated missing target');
 }
});

test('missing-directory suppression requires a current matching authorized identity proof',()=>{
 for(const target of [null,{}, {exists:false}, {success:false,exists:false,kind:'missing'},missingDirectoryProof(missingOriginal(),{selectionId:'other'}),missingDirectoryProof(missingOriginal(),{file:'other'}),missingDirectoryProof(missingOriginal(),{kind:'folder'}),missingDirectoryProof(missingOriginal(),{selectionVersion:'replacement-root'})]){
  const tracker=createLocalWorkProgress(),attempt=versionedMissingDirectory();tracker.observe(attempt);
  assert.equal(tracker.preflightDirectory({tool:attempt.tool,args:attempt.args,target}),null,'Unproven identity must not suppress a real tool result');
 }
 const tracker=createLocalWorkProgress(),attempt=versionedMissingDirectory();tracker.observe(attempt);
 assert.equal(tracker.preflightDirectory({tool:'local_file_write',args:attempt.args,target:missingDirectoryProof(attempt)}),null);
 const historical=createLocalWorkProgress();historical.observe(missingOriginal());assert.equal(historical.preflightDirectory({tool:attempt.tool,args:attempt.args,target:missingDirectoryProof(attempt)}),null,'A historical unversioned miss cannot suppress a fresh operation');
});
