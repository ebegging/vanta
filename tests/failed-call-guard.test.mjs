import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFailedCallGuard,teamFailedCheckHandoff} from '../tools/failed-call-guard.mjs';

test('blocks identical failed non-read calls while preserving original failure details',()=>{
  const guard=createFailedCallGuard();
  assert.equal(guard.check('site_patch',{project:'demo',file:'src\\app.js',find:'old',replace:'new'}),null);

  const recorded=guard.observe('site_patch',{project:'demo',file:'src/app.js',find:'old',replace:'new'},{
    success:false,
    code:'PATCH_TARGET_NOT_FOUND',
    status:'failed',
    error:'Exact match not found in src/app.js',
    executionEvidence:{id:'actual-failed-patch-receipt'}
  });
  assert.equal(recorded.recorded,true);

  const blocked=guard.check('site_patch',{file:'./src\\app.js',replace:'new',find:'old',project:'demo'});
  assert.ok(blocked);
  assert.equal(blocked.success,false);
  assert.equal(blocked.executed,false);
  assert.equal(blocked.status,'not_executed');
  assert.equal(blocked.code,'REPEATED_FAILED_CALL');
  assert.equal(blocked.blockedRetries,1);
  assert.equal(blocked.originalFailure.tool,'site_patch');
  assert.equal(blocked.originalFailure.code,'PATCH_TARGET_NOT_FOUND');
  assert.equal(blocked.originalFailure.receiptId,'actual-failed-patch-receipt');
  assert.equal(blocked.executionEvidence,undefined,'A suppressed retry must not invent a new execution receipt.');
  assert.match(blocked.originalFailure.error,/Exact match not found/);

  // Different arguments remain allowed.
  assert.equal(guard.check('site_patch',{project:'demo',file:'src/app.js',find:'actual',replace:'new'}),null);
});

test('successful state mutation advances epoch and allows retrying previously failed command',()=>{
  const guard=createFailedCallGuard();
  guard.observe('site_task',{project:'demo',script:'test'},{success:false,exitCode:1,error:'Assertion failed in test_math.py'});
  assert.equal(guard.check('site_task',{project:'demo',script:'test'})?.code,'REPEATED_FAILED_CALL');

  // A read-only tool does not clear the failure guard.
  guard.observe('site_read',{project:'demo',file:'test_math.py'},{success:true,content:'assert 1 == 2'});
  assert.equal(guard.check('site_task',{project:'demo',script:'test'})?.code,'REPEATED_FAILED_CALL');

  // A successful file write advances the epoch and permits re-running the test.
  const mutated=guard.observe('site_write',{project:'demo',file:'math.py',content:'def add(a,b): return a+b'},{success:true,written:true});
  assert.equal(mutated.mutated,true);
  assert.equal(guard.check('site_task',{project:'demo',script:'test'}),null);
});

test('blocked patch retry retains bounded locations and a read-only excerpt hint',()=>{
  const guard=createFailedCallGuard(),args={project:'demo',file:'main.js',search:'old',replacement:'new'},nextTool={name:'site_excerpt',arguments:{project:'demo',file:'main.js',start:8,count:5}};
  guard.observe('site_patch',args,{success:false,recoverable:true,status:'needs_context',message:'The search text matches more than one location.',diagnostics:'2 exact matches at 10:1–10:3, 20:1–20:3.',fileSha256:'a'.repeat(64),nextTool});
  nextTool.arguments.start=99;
  const blocked=guard.check('site_patch',args);
  assert.equal(blocked.executed,false);assert.match(blocked.diagnostics,/10:1/);assert.equal(blocked.nextTool.arguments.start,8);assert.equal(blocked.originalFailure.fileSha256,'a'.repeat(64));
  blocked.nextTool.arguments.start=75;assert.equal(guard.check('site_patch',args).nextTool.arguments.start,8);
  assert.equal(guard.check('site_patch',{...args,search:'current unique text'}),null);
  const other=createFailedCallGuard();other.observe('site_patch',args,{success:false,recoverable:true,diagnostics:'x'.repeat(10000),nextTool:{name:'site_write',arguments:{content:'never replay'}}});
  const limited=other.check('site_patch',args);assert.equal(limited.diagnostics.length,1600);assert.equal(limited.nextTool,undefined);
});

test('does not block read-only tools or transient rate-limited/timeout failures',()=>{
  const guard=createFailedCallGuard();
  guard.observe('site_read',{project:'demo',file:'missing.js'},{success:false,error:'ENOENT'});
  assert.equal(guard.check('site_read',{project:'demo',file:'missing.js'}),null);

  guard.observe('python_run',{code:'print(1)'},{success:false,status:'timeout',error:'Timed out'});
  assert.equal(guard.check('python_run',{code:'print(1)'}),null);

  guard.observe('cloudflare_deploy',{project:'demo'},{success:false,status:'rate_limited',error:'429'});
  assert.equal(guard.check('cloudflare_deploy',{project:'demo'}),null);
});

test('transport errors and stale browser snapshots remain retryable',()=>{
  for(const result of [{code:'ETIMEDOUT'},{error:'Process timed out'},{code:'MODEL_HTTP_503'},{status:'needs_snapshot'}]){
    const guard=createFailedCallGuard();guard.observe('browser_automate',{action:'click'},{success:false,...result});
    assert.equal(guard.check('browser_automate',{action:'click'}),null);
  }
});

test('deep distinct arguments never collide and measured mutations or changed evidence reopen retries',()=>{
  const guard=createFailedCallGuard(),nested=value=>{for(let i=0;i<40;i++)value={child:value};return value;};
  guard.observe('site_task',nested('a'),{success:false,error:'Failed'});
  assert.equal(guard.check('site_task',nested('b')),null);
  assert.equal(guard.check('site_task',nested('a')).code,'REPEATED_FAILED_CALL');
  guard.observe('site_task',{script:'repair'},{success:true,exitCode:0,executionEvidence:{projectId:'demo',sourceRevision:'before',afterRevision:'after'}});assert.equal(guard.check('site_task',nested('a')),null);
  guard.observe('site_read',{file:'a.js'},{success:true,sha256:'first'});
  guard.observe('site_task',{script:'test'},{success:false,error:'Failed'});
  guard.observe('site_read',{file:'a.js'},{success:true,sha256:'second'});
  assert.equal(guard.check('site_task',{script:'test'}),null);
});

test('deterministic non-read preflight rejections are guarded even when nothing executed',()=>{
 for(const tool of ['git_repository','site_task','site_patch'])for(const status of ['needs_context','needs_input','needs_correction','needs_setup']){
  const guard=createFailedCallGuard(),args={project:'demo',action:'status',script:'node'};
  assert.equal(guard.observe(tool,args,{success:false,executed:false,recoverable:true,status,code:'PREREQUISITE_MISSING',message:'Missing prerequisite'}).recorded,true);
  const blocked=guard.check(tool,args);assert.equal(blocked.code,'REPEATED_FAILED_CALL');assert.equal(blocked.executed,false);assert.equal(blocked.originalFailure.status,status);assert.equal(blocked.originalFailure.code,'PREREQUISITE_MISSING');
  assert.equal(guard.observe(tool,args,blocked).recorded,false);
 }
});

test('non-execution, transient outcomes and read-only failures never consume the command budget',()=>{
 const ignored=[...['not_executed','rate_limited','timeout','needs_snapshot','needs_target','waiting','busy','cancelled','stopped'].map(status=>({status})),{code:'REPEATED_FAILED_CALL'},{code:'TOOL_PROJECT_RETRY_STALLED'},{status:'failed',executed:false}];
 for(const result of ignored){
  const guard=createFailedCallGuard();
  for(let i=0;i<6;i++){const args={project:'demo',script:'node',args:[String(i)]};assert.equal(guard.observe('site_task',args,{success:false,error:'Unavailable',...result}).recorded,false);assert.equal(guard.check('site_task',args),null);}
  assert.equal(guard.hasFailures(),false);
 }
 const guard=createFailedCallGuard();for(const tool of ['site_read','site_excerpt','site_grep','site_inspect','site_command_logs'])assert.equal(guard.observe(tool,{project:'demo'},{success:false,executed:false,status:'needs_context'}).recorded,false);
});

test('unchanged successful observations cannot erase a failed command; real repair does',()=>{
 const guard=createFailedCallGuard(),args={project:'demo',script:'test'},evidence={projectId:'demo',sourceRevision:'v1',afterRevision:'v1'};
 guard.observe('site_task',args,{success:false,error:'Test failed',executionEvidence:evidence});const epoch=guard.epoch();
 for(const [tool,params,result] of [
  ...['status','diff','log'].map(action=>['git_repository',{action},{success:true}]),
  ['python_project',{action:'verify'},{success:true}],['python_project',{action:'inspect'},{success:true}],
  ['python_environment',{action:'status'},{success:true}],['python_dependencies',{action:'check'},{success:true}],
  ['site_task',{script:'node'},{success:true,exitCode:0}],['site_task',{script:'check'},{success:true,exitCode:0,executionEvidence:evidence}],
  ['site_write',{file:'main.py'},{success:true,noOp:true}],['site_patch',{file:'main.py'},{success:true,patched:false}]
 ]){guard.observe(tool,params,result);assert.equal(guard.epoch(),epoch,tool+' '+JSON.stringify(params));}
 assert.equal(guard.check('site_task',args).code,'REPEATED_FAILED_CALL');
 for(const [tool,params,result] of [['git_repository',{action:'init'},{success:true}],['site_write',{file:'main.py'},{success:true,written:true}],['site_patch',{file:'main.py'},{success:true,patched:true}]]){
  guard.observe('site_task',args,{success:false,error:'Test failed'});assert.equal(guard.observe(tool,params,result).mutated,true);assert.equal(guard.check('site_task',args),null);
 }
 guard.observe('site_task',args,{success:false,error:'Test failed',executionEvidence:evidence});
 assert.equal(guard.observeState('source:demo','v1'),false);assert.equal(guard.observeState('source:demo','v2'),true);assert.equal(guard.check('site_task',args),null);
 guard.observeState('git:demo','absent');guard.observe('git_repository',{action:'status'},{success:false,status:'needs_context',executed:false});
 assert.equal(guard.observeState('git:demo','directory'),true);assert.equal(guard.check('git_repository',{action:'status'}),null);
});

test('three varied command failures bound each project circuit and leave real repair available',()=>{
 for(const tool of ['git_repository','site_task']){
  const guard=createFailedCallGuard(),args=i=>({project:'demo',...(tool==='site_task'?{script:'node',args:['missing-'+i+'.mjs']}:{action:['status','diff','log','status','diff'][i],paths:['missing-'+i]})});
  for(let i=0;i<3;i++){assert.equal(guard.check(tool,args(i)),null);guard.observe(tool,args(i),{success:false,status:'needs_context',executed:false,error:'Missing prerequisite'});}
  const blocked=guard.check(tool,args(3));assert.equal(blocked.code,'TOOL_PROJECT_RETRY_STALLED');assert.equal(blocked.scope,'tool_project');assert.equal(blocked.failedCalls,3);assert.equal(blocked.blockedRetries,1);assert.equal(blocked.executed,false);
  guard.observe(tool,args(3),blocked);assert.equal(guard.check(tool,args(4)).blockedRetries,2);
  assert.equal(guard.check(tool,{...args(4),project:'another'}),null);
  assert.equal(guard.check(tool,{project:'demo',...(tool==='site_task'?{script:'install'}:{action:'init'})}),null);
  guard.observe('site_patch',{project:'demo',file:'main.py'},{success:true,patched:true});assert.equal(guard.check(tool,args(0)),null);assert.equal(guard.check(tool,args(4)),null);
 }
});

test('assigned project circuit covers omitted project args and keeps exact check handoff',()=>{
 const guard=createFailedCallGuard({project:'demo'});
 for(const script of ['test','check','lint'])guard.observe('site_task',{script},{success:false,error:'Failed'});
 const args={script:'test'},first=guard.check('site_task',args),second=guard.check('site_task',args);
 assert.equal(first.code,'REPEATED_FAILED_CALL');assert.equal(second.blockedRetries,2);
 assert.equal(teamFailedCheckHandoff({role:'tester',type:'project',project:'demo',tool:'site_task',args,blockedRetry:second}).toRole,'improver');
 assert.equal(guard.check('site_task',{project:'demo',script:'node'}).scope,'tool_project');
});

test('failed project checks hand executor evidence to a later repair role without claiming success',()=>{
  const guard=createFailedCallGuard(),args={project:'demo',script:'test'};
  guard.observe('site_task',args,{success:false,error:'AssertionError: saved state differs'});
  const options={role:'researcher',type:'project',readOnly:false,project:'demo',tool:'site_task',args};
  assert.equal(teamFailedCheckHandoff({...options,blockedRetry:guard.check('site_task',args)}),null);
  const blockedRetry=guard.check('site_task',args);
  for(const [role,toRole] of [['researcher','coder'],['tester','improver'],['reviewer','improver']]){
    const handoff=teamFailedCheckHandoff({...options,role,blockedRetry});
    assert.equal(handoff.toRole,toRole);assert.equal(handoff.taskComplete,false);assert.equal(handoff.pending,true);
    assert.equal(handoff.originalFailure.error,'AssertionError: saved state differs');
    assert.deepEqual(handoff.command.arguments,args);assert.match(handoff.guidance,/before rerunning/);
  }
  for(const update of [{role:'coder'},{role:'improver'},{role:'orchestrator'},{readOnly:true},{type:'analysis'},
    {tool:'cloudflare_deploy'},{args:{...args,project:'other'}},{args:{...args,script:'start'}},{blockedRetry:{...blockedRetry,executed:true}}]){
    assert.equal(teamFailedCheckHandoff({...options,blockedRetry,...update}),null);
  }
  assert.equal(guard.check('site_task',args).code,'REPEATED_FAILED_CALL','handoff does not clear or falsify the original failure');
});
