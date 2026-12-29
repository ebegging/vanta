import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {PROJECT_SOURCE_READ_TOOLS as MISSING_PROJECT_READS} from '../tools/tool-sets.mjs';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(root,'server.mjs'),'utf8');
function actualFunction(start,end){const from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from,'The production controller function is available.');return source.slice(from,to);}
const functions=[
 actualFunction('function pythonBuildActionFields(', '\nfunction pythonPipelineAction('),
 actualFunction('async function executeAgentToolRaw(', '\n\nawait mkdir(dataDir'),
 actualFunction('function teamActionRecord(', '\nfunction teamSuppliesRequiredInput('),
 actualFunction('function recordWorkflowTool(', '\nasync function refreshBuildWorkflow('),
];

function receipt({verified=false,failure=false,buildId='original-build'}={}){
 const artifact={path:'E:\\Builds\\OriginalApp.exe',savedTo:'E:\\Builds\\OriginalApp.exe',sha256:'a'.repeat(64)};
 return {project:'original-app',projectType:'python',script:'build',success:verified,status:verified?'verified':failure?'failed':'needs_setup',recoverable:!verified&&!failure,plan:{backend:'pyinstaller',entryPoint:'src/main.py'},backend:'pyinstaller',buildId,buildJobId:'recorded-job',artifactVerified:true,functionalityVerified:verified,artifacts:[artifact],syntaxCheck:{success:true,exitCode:0},dependencies:{success:true},dependencyCheck:{success:true,exitCode:0},build:{success:true,buildId,artifacts:[artifact]},smoke:verified?{success:true,status:'passed',buildId,functionalityVerified:true,commandResult:{exitCode:0}}:failure?{success:false,status:'failed',buildId,error:'Packaged feature assertion failed: save button did not persist the document.',commandResult:{exitCode:1}}:{success:false,recoverable:true,status:'needs_setup',buildId,message:'The application needs a real self-test contract.'},...(failure?{error:'Packaged feature assertion failed: save button did not persist the document.'}:{message:verified?'The real packaged self-test passed.':'The EXE was built, but application behavior remains unverified.'})};
}

function controller(commandResult){
 const workflowRuntime=new WeakMap(),calls=[];
 const context=vm.createContext({MISSING_PROJECT_READS,path,projectsDir:'E:\\Originals',teamJobs:new Map(),localEditInstance:null,BUILD_COMMANDS:new Set(['site_task','site_install','site_dev_start','python_project','python_environment','python_dependencies','python_build','python_smoke','python_benchmark','git_repository']),BUILD_MUTATIONS:new Set(['site_write','site_patch','python_ci_generate']),PYTHON_PIPELINE_NAMES:new Set(['python_project','python_environment','python_dependencies','python_build','python_smoke','python_benchmark','git_repository']),workflowRuntime,parseToolArguments:value=>value,projectCliArguments:value=>value||[],siteSlug:value=>value,projectCommand:async(...args)=>{calls.push(args);return commandResult;},projectCommandFailure:value=>'Project command failed: '+(value||'No diagnostic output was captured.'),computerActionFields:()=>({}),addWorkflowBlocker:(workflow,code,message)=>workflow.blockers.push({code,message})});
 vm.runInContext(functions.join('\n'),context,{filename:'actual-vanta-controller-boundaries.mjs'});
 context.randomUUID=randomUUID;context.LOCAL_PATH_TOOL_NAMES=new Set();
 return {context,calls,workflowRuntime};
}

function workflowFixture(runtimeStore){const workflow={projects:[],files:[],checks:[],commands:[],blockers:[],pendingPatches:[],pendingLaunches:[]},runtime={revisions:new Map(),commandRevisions:new WeakMap(),checkRevisions:new Map(),pendingPatches:new Map(),pendingLaunches:new Map(),pendingPython:new Map(),mutations:0};runtimeStore.set(workflow,runtime);return {workflow,runtime};}

test('legacy site_task build preserves the actual packaged assertion and its artifact receipt on failure',async()=>{
 const result=receipt({failure:true}),{context,calls}=controller(result);let failure;
 try{await context.executeAgentToolRaw({function:{name:'site_task',arguments:{project:'original-app',script:'build'}}},{runEnabled:true});}catch(error){failure=error;}
 assert.ok(failure,'An unsuccessful packaged self-test remains a failure.');assert.match(failure.message,/save button did not persist/);assert.doesNotMatch(failure.message,/No diagnostic output/);assert.equal(failure.commandResult.buildId,result.buildId);assert.equal(failure.commandResult.build.success,true);assert.equal(failure.commandResult.smoke.commandResult.exitCode,1);assert.equal(failure.commandResult.artifacts[0].sha256,result.artifacts[0].sha256);assert.equal(calls.length,1);assert.equal(calls[0][0],'original-app');
});

test('legacy team action retains verified artifact metadata without marking incomplete application behavior successful',()=>{
 const result=receipt(),{context}=controller(result),action=context.teamActionRecord({id:'team-fixture',project:'original-app'},'coder','site_task',{project:'original-app',script:'build'},result);
 assert.equal(action.success,false);assert.equal(action.artifactVerified,true);assert.equal(action.buildSucceeded,true);assert.equal(action.buildId,result.buildId);assert.equal(action.buildJobId,result.buildJobId);assert.equal(action.functionalityVerified,false);assert.equal(action.plan.entryPoint,'src/main.py');assert.equal(action.artifacts[0].sha256,result.artifacts[0].sha256);
});

test('automatic stage evidence from legacy builds records real compatibility checks and keeps verification pending',()=>{
 const result=receipt(),{context,workflowRuntime}=controller(result),{workflow,runtime}=workflowFixture(workflowRuntime);
 context.recordWorkflowTool(workflow,'site_task',{project:'original-app',script:'build'},result);
 const checked=workflow.commands.find(command=>command.script==='dependencies:check'),built=workflow.commands.find(command=>command.script==='build'&&command.success),smoke=workflow.commands.find(command=>command.script==='verify:exe');
 assert.ok(checked,'The actual pip compatibility check is separate recorded evidence.');assert.equal(checked.success,true);assert.equal(checked.exitCode,0);assert.equal(built.artifacts[0].sha256,result.artifacts[0].sha256);assert.equal(smoke.success,false);assert.equal(runtime.pendingPython.get('original-app').buildId,result.buildId);
});

test('a later real smoke result clears only the matching automatic build verification prerequisite',()=>{
 const result=receipt(),{context,workflowRuntime}=controller(result),{workflow,runtime}=workflowFixture(workflowRuntime);context.recordWorkflowTool(workflow,'python_project',{project:'original-app',action:'build'},result);
 const record=smoke=>context.recordWorkflowTool(workflow,'python_smoke',{project:'original-app',buildId:smoke.buildId},{project:'original-app',script:'verify:exe',...smoke});
 record({success:true,status:'passed',buildId:'unrelated-build',functionalityVerified:true,sourceVerified:true,commandResult:{exitCode:0}});assert.equal(runtime.pendingPython.get('original-app').buildId,result.buildId,'An unrelated executable does not verify the requested build.');
 record({success:true,status:'passed',buildId:result.buildId,functionalityVerified:true,sourceVerified:false,commandResult:{exitCode:0}});assert.equal(runtime.pendingPython.get('original-app').buildId,result.buildId,'A historical executable does not establish current source provenance.');
 record({success:false,status:'failed',buildId:result.buildId,functionalityVerified:false,error:'The actual check failed.',commandResult:{exitCode:1}});assert.equal(runtime.pendingPython.get('original-app').buildId,result.buildId,'A failed check cannot resolve verification.');
 record({success:true,status:'passed',buildId:result.buildId,functionalityVerified:true,sourceVerified:true,commandResult:{exitCode:0}});assert.equal(runtime.pendingPython.has('original-app'),false);assert.ok(workflow.commands.some(command=>command.script==='verify:exe'&&command.success));
});
