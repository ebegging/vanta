import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMissingFileReadGuard,createFailedCallGuard} from '../tools/failed-call-guard.mjs';

const state={projectId:'project-a',revision:'revision-a'};
const args={project:'sample',file:'src/config.js'};
const failure={code:'PROJECT_FILE_NOT_FOUND',success:false,exists:false,read:false,fileCreated:false,written:false,file:args.file,sourceRevision:state.revision,sourceStable:true,existingFiles:{paths:['main.js'],total:1,truncated:false},executionEvidence:{id:'old-receipt'}};
function fixture(){const guard=createMissingFileReadGuard(),owner={};const observation={owner,tool:'site_read',args,state,role:'orchestrator',result:structuredClone(failure)};return {guard,observation};}

test('missing reads reuse a task observation across roles, with explicit failure and no fresh receipt',()=>{
 const {guard,observation:o}=fixture();assert.equal(guard.observe(o),true);
 const result=guard.check({...o,role:'researcher',stillMissing:true});
 assert.equal(result.success,false);assert.equal(result.exists,false);assert.equal(result.read,false);assert.equal(result.fileCreated,false);assert.equal(result.written,false);assert.equal(result.executed,false);
 assert.equal(result.executionEvidence,undefined);assert.equal(result.missingReadReuse.fromRole,'orchestrator');assert.equal(result.missingReadReuse.toRole,'researcher');assert.equal(result.missingReadReuse.count,1);
 assert.equal(result.missingReadReuse.failureReceiptId,'old-receipt','Negative reuse links to the original failure without inventing a new execution.');
 assert.deepEqual(guard.handoff(o.owner,state)[0].existingFiles,failure.existingFiles);
 result.existingFiles.paths.push('invented.js');assert.deepEqual(guard.check({...o,stillMissing:true}).existingFiles.paths,['main.js']);
});

test('new revisions and newly present paths always permit a real read',()=>{
 const {guard,observation:o}=fixture();guard.observe(o);
 assert.equal(guard.check({...o,state:{...state,revision:'new'},stillMissing:true}),null);
 assert.deepEqual(guard.handoff(o.owner,{...state,revision:'new'}),[]);
 assert.equal(guard.check({...o,stillMissing:false}),null);assert.equal(guard.has(o),false);
 guard.observe(o);assert.equal(guard.check(o),null,'Absence must be explicitly revalidated.');
});

test('observations cannot cross tasks, projects, tools or different read arguments',()=>{
 const {guard,observation:o}=fixture();guard.observe(o);
 for(const changes of [{owner:{}},{state:{...state,projectId:'other'}},{tool:'site_excerpt'},{args:{...args,start:2}},{tool:'site_write'}])assert.equal(guard.check({...o,...changes,stillMissing:true}),null);
 guard.forget(o.owner);assert.equal(guard.check({...o,stillMissing:true}),null);
});

test('only stable structured missing files are cached; optional metadata and transient failures remain distinct',()=>{
 for(const changes of [{code:'ENOENT'},{code:'EACCES'},{code:'ETIMEDOUT'},{sourceStable:false},{sourceRevision:'other'},{exists:true},{success:true},{existingFiles:null},{code:undefined,reason:'optional_metadata_absent'}]){
  const {guard,observation:o}=fixture();assert.equal(guard.observe({...o,result:{...failure,...changes}}),false);assert.equal(guard.has(o),false);
 }
 const regular=createFailedCallGuard();regular.observe('site_read',args,{success:false,error:'ENOENT'});assert.equal(regular.check('site_read',args),null);
});

test('all three read tools are supported and stale revisions are pruned with bounded handoffs',()=>{
 const {guard,observation:o}=fixture();
 for(const tool of ['site_read','site_excerpt','site_grep']){assert.equal(guard.observe({...o,tool}),true);assert.ok(guard.check({...o,tool,stillMissing:true}));}
 for(let index=0;index<80;index++)guard.observe({...o,args:{...args,file:`file-${index}.js`},result:{...failure,file:`file-${index}.js`}});
 assert.equal(guard.has(o),false);assert.equal(guard.handoff(o.owner,state).length,8);
 const next={...state,revision:'new'};guard.observe({...o,state:next,result:{...failure,sourceRevision:'new'}});
 assert.deepEqual(guard.handoff(o.owner,state),[]);assert.equal(guard.handoff(o.owner,next).length,1);
});
