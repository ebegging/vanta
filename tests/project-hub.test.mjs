import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProjectHub} from '../tools/project-hub.mjs';
const at='2026-11-13T20:00:00.000Z',project='my-app';
const write={tool:'site_write',kind:'write',project,file:'main.py',success:true};
function fixture(history={}){return createProjectHub({listProjects:async()=>[project,'broken-app'],inspectProject:async name=>{if(name==='broken-app')throw Error('PRIVATE_CONFIG_MARKER');return {type:'python',folder:'C:/projects/my-app',runtime:{running:true,script:'run',logs:'PRIVATE_LOG_MARKER'},previewAvailable:true};},getHistory:()=>history,now:()=>at});}
function session(actions,extra={}){return {id:'session',createdAt:at,messages:[{id:'answer',role:'assistant',createdAt:at,content:'PRIVATE_CHAT_MARKER',actions,...extra}]};}
test('saved files require successful real writes, deduplicate paths, and keep original result references',async()=>{
 const hub=fixture({sessions:[session([write,{...write,success:false},{...write,noOp:true},{...write,recoverable:true},{...write,patched:false},{...write,status:'already_applied'},{...write,file:'read.py',kind:'read',tool:'site_read'}])]});
 const detail=await hub.detail(project);assert.equal(detail.counts.files,1);assert.equal(detail.filesSaved[0].path,'projects/my-app/main.py');assert.deepEqual(detail.filesSaved[0].reveal,{sessionId:'session',messageId:'answer',actionIndex:0});assert.equal(detail.runtime.running,true);assert.equal('logs' in detail.runtime,false);
});
test('historical failed checks survive later success and zero/all-skipped tests cannot be presented as passing',async()=>{
 const hub=fixture({sessions:[session([{tool:'site_task',kind:'command',project,script:'test',success:false,exitCode:1,error:'PRIVATE_ERROR_MARKER'},{tool:'site_task',project,script:'test',success:true,exitCode:0},{tool:'site_task',project,script:'test',success:true,testReport:{status:'passed',testsRun:0,executed:0,passed:0}},{tool:'site_task',project,script:'test',success:true,testReport:{status:'all_skipped',testsRun:2,executed:0,skipped:2}}])]});
 const detail=await hub.detail(project);assert.equal(detail.checks.length,4);assert.equal(detail.counts.failedChecks,3);assert.equal(detail.checks.filter(check=>check.success===true).length,1);assert.equal(detail.checks.filter(check=>check.status==='incomplete').length,1);assert.equal(JSON.stringify(detail).includes('PRIVATE_ERROR_MARKER'),false);
});
test('mirrored automatic team actions count once and keep a real team action identity',async()=>{
 const hub=fixture({sessions:[session([write],{team:{id:'team-one'}})],teams:[{id:'team-one',project,status:'completed',createdAt:at,actions:[write]}]});const detail=await hub.detail(project);assert.equal(detail.counts.files,1);assert.deepEqual(detail.filesSaved[0].reveal,{taskId:'team-one',actionIndex:0});assert.equal(detail.runs.length,1);
});
test('job-linked artifacts and commands are deduplicated and compilation can exist with a failing behavior check',async()=>{
 const artifact={path:'E:/builds/app.exe',sha256:'a'.repeat(64)};
 const result={success:false,status:'needs_setup',recoverable:true,artifactVerified:true,build:{success:true},artifacts:[artifact],functionalityVerified:false};
 const hub=fixture({sessions:[session([{tool:'python_project',project,jobId:'job-one',...result,buildSucceeded:true}])],jobs:[{id:'job-one',tool:'python_project',project,status:'needs_setup',endedAt:at,result}]});const detail=await hub.detail(project);assert.equal(detail.counts.artifacts,1);assert.equal(detail.counts.checks,1);assert.equal(detail.artifacts[0].currentBytesVerified,false);assert.equal(detail.artifacts[0].functionalityVerified,false);assert.deepEqual(detail.artifacts[0].reveal,{jobId:'job-one',artifactIndex:0});assert.equal(detail.checks[0].success,false);
});
test('inspections and planning do not count as test or build executions; interrupted jobs remain incomplete',async()=>{
 const hub=fixture({jobs:[{id:'inspect',project,tool:'python_project',status:'completed',result:{success:true,status:'planned',plan:{backend:'pyinstaller'}}},{id:'stopped',project,tool:'python_build',status:'interrupted'}]});const detail=await hub.detail(project);assert.equal(detail.counts.checks,1);assert.equal(detail.checks[0].success,null);assert.equal(detail.checks[0].status,'interrupted');assert.equal(detail.counts.artifacts,0);
});
test('unavailable project metadata is isolated and reports exclude all private payload bodies',async()=>{
 const hub=fixture({sessions:[session([{...write,content:'PRIVATE_SOURCE_MARKER',error:null,config:{apiKey:'fixture-PRIVATE_KEY_MARKER'},output:'PRIVATE_OUTPUT_MARKER'}])]});const inventory=await hub.inventory();assert.equal(inventory.projects.length,2);assert.ok(inventory.projects.find(item=>item.project==='broken-app').error);const report=await hub.report(project);const body=JSON.stringify(report);for(const marker of ['PRIVATE_CHAT_MARKER','PRIVATE_SOURCE_MARKER','fixture-PRIVATE_KEY_MARKER','PRIVATE_OUTPUT_MARKER','PRIVATE_CONFIG_MARKER','PRIVATE_LOG_MARKER'])assert.equal(body.includes(marker),false);assert.match(report.scope.artifacts,/not been reverified/);assert.equal(report.project,project);
});
test('invalid and missing projects fail explicitly without a lookup or project execution',async()=>{
 const hub=fixture();for(const value of ['../secret','A','',null,'my/app','a\r\nfilename'])await assert.rejects(hub.detail(value),error=>error.status===400);await assert.rejects(hub.detail('missing'),error=>error.status===404);
});
test('all-skipped counts cannot pass without executed metadata and command log identities survive the handoff',async()=>{
 const id='11111111-1111-4111-8111-111111111111';const hub=fixture({sessions:[session([{tool:'site_task',project,script:'test',success:true,testReport:{status:'passed',testsRun:2,passed:0,skipped:2},commandLogId:id,logsAvailable:true}])]});const detail=await hub.detail(project);assert.equal(detail.checks[0].success,false);assert.equal(detail.checks[0].status,'incomplete');assert.equal(detail.checks[0].commandLogId,id);assert.equal(detail.checks[0].logsAvailable,true);
});
