import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chooseSimpleEditRoute,simpleEditRoleSkipReason,simpleEditHandoff} from '../tools/adaptive-simple-task.mjs';
const hash='a'.repeat(64);
const current={projectId:'fixture-id',revision:'fixture-revision',files:[{path:'src/banner.js',sha256:hash},{path:'public/styles.css',sha256:hash},{path:'README.md',sha256:hash},{path:'src/settings.py',sha256:hash}]};
const task={type:'project',project:'fixture',workflowMode:'adaptive',objective:'Change the button text in src/banner.js from "Start" to "Launch".'};
test('specific single-file edits route from real inventory directly to implementation',()=>{
 for(const objective of [task.objective,'Fix the spelling typo in README.md.','Set margin in public/styles.css to 8px.','Change the default value in src/settings.py to 12.','Change the default value in src/settings.py to 12, run the existing unit tests, and review the source.','Replace "Strat" with "Start" in projects/fixture/src/banner.js.','Replace \'Strat\' with \'Start\' in src/banner.js.']){
  const route=chooseSimpleEditRoute({...task,objective},current);assert.ok(route,objective);assert.equal(route.kind,'bounded-single-file-edit');assert.equal(route.sha256,hash);assert.deepEqual(route.skippedRoles,['orchestrator','researcher']);
 }
});
test('a bounded phrase inside a broad request never shortcuts Planning and Research',()=>{
 const objectiveList=[
  'Replace the old parser in src/settings.py with a recursive descent parser supporting nested expressions and operator precedence.',
  'Fix the spelling typo in README.md, then rewrite the storage layer to support snapshots.',
  'Replace "Strat" with "Start" in src/banner.js, then rewrite the storage layer.',
  'Fix the spelling typo in README.md and build a complete application.',
  'Change the default value in src/settings.py to 12 and extend the event system.',
  'Change the title in src/banner.js to a custom interface supporting an interactive editor.',
  'Please fix the spelling typo in README.md and improve everything else you find.'
 ];
 for(const objective of objectiveList)assert.equal(chooseSimpleEditRoute({...task,objective},current),null,objective);
});
test('full workflows, vague fixes, broader requirements and ambiguous scope retain all roles',()=>{
 const objectives=['Fix src/banner.js.','Refactor src/banner.js and change the title to "Launch".','Change the title in src/banner.js and README.md to "Launch".','Change the label in missing.js to "Launch".','Change the label in banner.js to "Launch".','Change the title in src/banner.js to "Launch" and also integrate analytics.','Change the title in src/banner.js to "Launch" and publish it.','Change the token constant in src/banner.js to 12.','Change the label in src/banner.js to "Launch" using the API.'];
 for(const objective of objectives)assert.equal(chooseSimpleEditRoute({...task,objective},current),null,objective);
 for(const overrides of [{workflowMode:'full'},{type:'analysis'},{type:'self-improve'},{readOnly:true},{hostingRequested:true},{requirements:[{contract:{schema:1}}]},{actions:[{success:false,error:'previous failure'}]}])assert.equal(chooseSimpleEditRoute({...task,...overrides},current),null);
 assert.ok(chooseSimpleEditRoute({...task,publish:true,computer:true,run:true},current),'enabled capabilities alone do not imply complex work');
});
test('only known regular source evidence is eligible; sensitive paths and unknown digests keep normal routing',()=>{
 for(const name of ['package.json','src/auth.js','credentials.json','release.yaml'])assert.equal(chooseSimpleEditRoute({...task,objective:'Change the default value in '+name+' to 12.'},{...current,files:[{path:name,sha256:hash}]}),null,name);
 assert.equal(chooseSimpleEditRoute(task,{...current,files:[{path:'src/banner.js'}]}),null);
 assert.equal(chooseSimpleEditRoute(task,{...current,files:[current.files[0],current.files[0]]}),null);
 assert.equal(chooseSimpleEditRoute(task,{...current,revision:null}),null);
});
test('a selected original uses its actual selection identity; multiple selections remain conservative',()=>{
 const original={...task,type:'local-edit',localFiles:[{id:'original-fixture',kind:'folder'}]},snapshot={...current,files:current.files.map(file=>({...file,path:'original-fixture/'+file.path}))};
 const route=chooseSimpleEditRoute(original,snapshot);assert.ok(route);assert.equal(route.file,'original-fixture/src/banner.js');assert.equal(route.relativeFile,'src/banner.js');assert.equal(route.selectionId,'original-fixture');
 assert.equal(chooseSimpleEditRoute({...original,localFiles:[...original.localFiles,{id:'second'}]},snapshot),null);
 assert.equal(chooseSimpleEditRoute(original,current),null);
});
test('source changes invalidate skipped-stage decisions and no verification role is skipped',()=>{
 const adaptiveRoute=chooseSimpleEditRoute(task,current),routed={...task,adaptiveRoute};
 for(const role of ['orchestrator','researcher'])assert.match(simpleEditRoleSkipReason(routed,role,current),/stage was not run/);
 for(const role of ['coder','tester','reviewer','improver'])assert.equal(simpleEditRoleSkipReason(routed,role,current),null);
 for(const snapshot of [{...current,revision:'changed'},{...current,projectId:'other'},{...current,files:[{path:'src/banner.js',sha256:'b'.repeat(64)}]}])assert.equal(simpleEditRoleSkipReason(routed,'researcher',snapshot),null);
 assert.equal(simpleEditRoleSkipReason({...routed,workflowMode:'full'},'orchestrator',current),null);
 assert.match(simpleEditHandoff(adaptiveRoute),/not source inspection, execution, or a passed test/);
 assert.equal(simpleEditHandoff(null),'');
});
