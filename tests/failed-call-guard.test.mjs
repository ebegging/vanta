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
    error:'Exact match not found in src/app.js'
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

test('deep distinct arguments never collide and successful commands or changed evidence reopen retries',()=>{
  const guard=createFailedCallGuard(),nested=value=>{for(let i=0;i<40;i++)value={child:value};return value;};
  guard.observe('site_task',nested('a'),{success:false,error:'Failed'});
  assert.equal(guard.check('site_task',nested('b')),null);
  assert.equal(guard.check('site_task',nested('a')).code,'REPEATED_FAILED_CALL');
  guard.observe('site_task',{script:'repair'},{success:true,exitCode:0});assert.equal(guard.check('site_task',nested('a')),null);
  guard.observe('site_read',{file:'a.js'},{success:true,sha256:'first'});
  guard.observe('site_task',{script:'test'},{success:false,error:'Failed'});
  guard.observe('site_read',{file:'a.js'},{success:true,sha256:'second'});
  assert.equal(guard.check('site_task',{script:'test'}),null);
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
