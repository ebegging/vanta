import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {verifyBehaviorContract,contractHash} from '../tools/behavior-contract.mjs';
import {addRequirements} from '../tools/task-requirements.mjs';
import {executionReceipt,auditProjectEvidence} from '../tools/project-completion-audit.mjs';
import {createProjectExecutionPolicy,pythonCommandPlan,pythonCommandRoutes} from '../tools/project-execution-policy.mjs';
import {createProjectArchive} from '../tools/project-archive.mjs';
import {seedEvaluation,verifyEvaluation,FORM_CONTRACT,createWorkflowEvaluation} from '../tools/workflow-evaluation.mjs';
const pythonCommand=args=>process.platform==='win32'?['py.exe',['-3',...args]]:['python3',args];
const state={project:'fixture',projectId:'id',projectType:'application',revision:'one',operationRevision:'one'};
async function folder(t){const root=await mkdtemp(path.join(os.tmpdir(),'vanta-assurance-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});return root;}
async function server(t,handler){const app=http.createServer(handler);await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{app.closeAllConnections();app.close(resolve);}));return 'http://127.0.0.1:'+app.address().port;}
test('structured behavior requirements require exact matching current receipts and cannot be weakened',()=>{
 const contract={schema:1,kind:'files',steps:[{action:'file',file:'saved.json',json:true,field:['value'],equals:7}]};
 const objective='Save value seven to the file.',requirements=addRequirements([],[{id:'save',description:'Saved value is seven',quote:'value seven',contract}],{objective});
 assert.throws(()=>addRequirements(requirements,[{...requirements[0],description:'Anything passes'}],{objective}),/immutable/);
 assert.throws(()=>addRequirements([],[{id:'bad',description:'invented',quote:'nonexistent'}],{objective}),/quote/);
 const task={requirements,acceptanceCriteria:[],actions:[],evidenceReceipts:[]};
 assert.equal(auditProjectEvidence(task,state).requirementsMet,false);
 task.evidenceReceipts.push(executionReceipt(state,state,'site_behavior_test',{success:true,behaviorEvidence:{passed:true,contractHash:contractHash({...contract,steps:[{action:'file',file:'other.json'}]})}}));
 assert.equal(auditProjectEvidence(task,state).requirements[0].status,'unverified');
 task.evidenceReceipts.push(executionReceipt(state,state,'site_behavior_test',{success:true,behaviorEvidence:{passed:true,contractHash:contractHash(contract)}}));
 assert.equal(auditProjectEvidence(task,state).requirementsMet,true);
 assert.equal(auditProjectEvidence(task,{...state,revision:'changed'}).requirements[0].status,'stale');
 const restored=JSON.parse(JSON.stringify(task));assert.equal(auditProjectEvidence(restored,state).requirements[0].receiptIds.length,1);
});
test('a behavior description alone cannot borrow unrelated passing evidence',()=>{
 const requirements=addRequirements([],[{id:'save',description:'Save data',quote:'Save data'}],{objective:'Save data'});
 const audit=auditProjectEvidence({requirements,acceptanceCriteria:[],evidenceReceipts:[],actions:[]},state);assert.equal(audit.requirements[0].status,'needs_contract');assert.equal(audit.requirementsMet,false);
});
test('real saved-file assertions fail on wrong values and paths',async t=>{
 const root=await folder(t);await writeFile(path.join(root,'saved.json'),' {"value":7}');const contract={schema:1,kind:'files',steps:[{action:'file',file:'saved.json',json:true,field:['value'],equals:7}]};
 assert.equal((await verifyBehaviorContract({folder:root,contract})).success,true);
 await writeFile(path.join(root,'saved.json'),' {"value":8}');const failed=await verifyBehaviorContract({folder:root,contract});assert.equal(failed.success,false);assert.equal(failed.behaviorEvidence.assertions,0);
 contract.steps[0].file='../saved.json';assert.equal((await verifyBehaviorContract({folder:root,contract})).success,false);
 await assert.rejects(()=>verifyBehaviorContract({folder:root,contract:{schema:1,kind:'files',steps:[{action:'click',selector:'button'}]}}),/assertion/);
});
test('real API checks observe response status and exact JSON, with no remote redirects',async t=>{
 const root=await folder(t),url=await server(t,(req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{location:'https://example.com'});return res.end();}res.setHeader('content-type','application/json');res.end('{"total":42}');});
 const contract={schema:1,kind:'api',steps:[{action:'request',path:'/total'},{action:'response',status:200,field:['total'],equals:42}]};
 assert.equal((await verifyBehaviorContract({folder:root,url,contract})).success,true);contract.steps[1].equals=43;assert.equal((await verifyBehaviorContract({folder:root,url,contract})).success,false);
 contract.steps[0].path='/redirect';assert.equal((await verifyBehaviorContract({folder:root,url,contract})).success,false);
 contract.steps[0].path='https://example.com';assert.equal((await verifyBehaviorContract({folder:root,url,contract})).success,false);
});
test('actual form interactions fail before repair and pass after saved value survives reload',async t=>{
 const root=await folder(t);await seedEvaluation(root,'form-save');const url=await server(t,async(req,res)=>{try{const file=req.url==='/app.js'?'app.js':'index.html';res.setHeader('content-type',file.endsWith('.js')?'text/javascript':'text/html');res.end(await readFile(path.join(root,file)));}catch{res.statusCode=500;res.end();}});
 assert.equal((await verifyBehaviorContract({folder:root,url,contract:FORM_CONTRACT})).success,false);
 await writeFile(path.join(root,'app.js'),(await readFile(path.join(root,'app.js'),'utf8')).replace('wrong-key','name'));
 const passed=await verifyBehaviorContract({folder:root,url,contract:FORM_CONTRACT});assert.equal(passed.success,true);assert.equal(passed.behaviorEvidence.assertions,2);assert.equal(passed.behaviorEvidence.coverage.length,5);
});
test('Python evidence requires a real complete report and becomes stale after source changes',()=>{
 const report={schema:1,status:'passed',framework:'unittest',runnerExitCode:0,collected:2,testsRun:2,executed:2,passed:2,failed:0,errors:0,skipped:0};
 const before={...state,projectType:'python'},receipt=executionReceipt(before,before,'final_source_check',{passed:true,sourceSyntaxPassed:true,testReports:[report]});
 const task={acceptanceCriteria:[{category:'pure_function_tests',required:true}],evidenceReceipts:[receipt],actions:[]};assert.equal(auditProjectEvidence(task,before).requirementsMet,true);
 assert.equal(auditProjectEvidence(task,{...before,revision:'two'}).categories[0].status,'stale');
 assert.equal(executionReceipt(before,before,'site_task',{success:true,testReport:{...report,executed:0,testsRun:0,passed:0}}).evidence[0].passed,false);
});
test('Python library routing supplies actual test commands without inventing a main entry point',()=>{
 const pythonState={...state,projectType:'python',files:[{path:'price.py'},{path:'test_price.py'}]};
 assert.deepEqual(pythonCommandRoutes(pythonState).map(route=>route.arguments.script),['check','test','build']);
 const wrong=pythonCommandPlan(pythonState,'pytest',['-q']);assert.equal(wrong.allowed,false);assert.equal(wrong.response.executed,false);assert.equal(wrong.response.nextTool.arguments.script,'test');assert.equal(wrong.operationIdentity.key,pythonCommandPlan(pythonState,'test').operationIdentity.key);
 assert.equal(pythonCommandPlan(pythonState,'run',['-m','unittest']).allowed,false);assert.equal(pythonCommandPlan(pythonState,'test',['test_price.py']).allowed,false);assert.equal(pythonCommandPlan(pythonState,'test').allowed,true);
});
test('selected originals have canonical revision evidence; unrelated files do not enter file selections',async t=>{
 const root=await folder(t);await writeFile(path.join(root,'source.py'),'value=1');await writeFile(path.join(root,'other.txt'),'unrelated');
 const policy=createProjectExecutionPolicy({privateName:name=>name==='.env'});const opts={originalPath:path.join(root,'source.py'),kind:'file'},a=await policy.snapshot('selected',opts);
 await writeFile(path.join(root,'other.txt'),'unrelated change');assert.equal((await policy.snapshot('selected',opts)).revision,a.revision);
 await writeFile(path.join(root,'source.py'),'value=2');const b=await policy.snapshot('selected',opts);assert.notEqual(b.revision,a.revision);assert.equal(b.projectId,a.projectId);
 const receipt=executionReceipt(a,a,'final_source_check',{passed:true});assert.equal(auditProjectEvidence({actions:[],evidenceReceipts:[receipt]},b).categories[0].status,'stale');
 await writeFile(path.join(root,'.env'),'excluded');const c=await policy.snapshot('folder',{originalPath:root,kind:'folder'});assert.ok(!c.files.some(item=>item.path==='.env'));
});
test('secret content blocks ZIP publication and existing ZIP verification without leaking values',async t=>{
 const root=await folder(t),archive=createProjectArchive({projectFolder:async()=>root,privateName:()=>false,pythonCommand});
 const secret=['gh','p_','a'.repeat(36)].join('');await writeFile(path.join(root,'ordinary.txt'),'prefix '+secret);
 await assert.rejects(()=>archive.pack('fixture',{file:'delivery.zip'}),error=>{assert.match(error.message,/PACKAGE_SECRET_CONTENT/);assert.ok(!error.message.includes(secret));return true;});
 await assert.rejects(()=>lstat(path.join(root,'delivery.zip')),{code:'ENOENT'});
 const [command,args]=pythonCommand(['-I','-c','import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.write(sys.argv[2],"ordinary.txt"); z.close()',path.join(root,'external.zip'),path.join(root,'ordinary.txt')]);execFileSync(command,args,{windowsHide:true});await assert.rejects(()=>archive.verify('fixture',{file:'external.zip'}),/PACKAGE_SECRET_CONTENT/);
 await writeFile(path.join(root,'ordinary.txt'),'No credential here');const result=await archive.pack('fixture',{file:'safe.zip'});assert.equal(result.secretScan.status,'passed');assert.equal((await archive.verify('fixture',{file:'safe.zip'})).secretScan.scannedMembers,1);
});
test('secret scanning crosses chunk boundaries and sees UTF-16 key material',async t=>{
 const root=await folder(t),archive=createProjectArchive({projectFolder:async()=>root,privateName:()=>false,pythonCommand});
 const marker=['-----BEGIN ','PRIVATE KEY-----'].join('');await writeFile(path.join(root,'asset.bin'),Buffer.concat([Buffer.alloc(1024*1024-10,32),Buffer.from(marker,'utf16le')]));await assert.rejects(()=>archive.pack('fixture'),/PACKAGE_SECRET_CONTENT/);
});
test('independent evaluation checks reject the seeded bug and changed test files',async t=>{
 for(const id of ['node-repair','python-repair']){const root=path.join(await folder(t),id);const seed=await seedEvaluation(root,id);await assert.rejects(()=>verifyEvaluation({folder:root,id,...seed,pythonCommand}));const file=id==='node-repair'?'price.mjs':'price.py';await writeFile(path.join(root,file),(await readFile(path.join(root,file),'utf8')).replace('cents+quantity','cents*quantity').replace('cents + quantity','cents * quantity'));assert.equal((await verifyEvaluation({folder:root,id,...seed,pythonCommand})).passed,true);await writeFile(path.join(root,Object.keys(seed.protectedFiles)[0]),'');await assert.rejects(()=>verifyEvaluation({folder:root,id,...seed,pythonCommand}),/fixture was modified/);}
});
test('evaluation refuses cloud models and running work, retaining isolated outcomes',async t=>{
 const root=await folder(t),dataDir=path.join(root,'data'),projectsDir=path.join(root,'projects');let busy=true;
 const service=createWorkflowEvaluation({dataDir,projectsDir,isBusy:()=>busy,modelInfo:async name=>({name,...({remote:{remote_host:'https://example.invalid'},nested:{details:{remote_model:'remote'}},provider:{provider:'ollama-cloud'}}[name]||{})}),createTask:async body=>({id:body.project}),getTask:()=>({status:'completed',actions:[]}),stopTask:async()=>{},pythonCommand});
 await assert.rejects(()=>service.start({model:'local',cases:['node-repair']}),/current work/);busy=false;await assert.rejects(()=>service.start({model:'remote',cases:['node-repair']}),/local model/);
 for(const model of ['nested','provider','model:cloud','model-cloud'])await assert.rejects(()=>service.start({model,cases:['node-repair']}),/local model/);
 await service.start({model:'cloudberry:latest',cases:['node-repair']});for(let n=0;n<100&&service.active;n++)await new Promise(resolve=>setTimeout(resolve,30));const [result]=await service.list();assert.equal(result.model,'cloudberry:latest');assert.equal(result.settings.cloudMode,'local');assert.equal(result.status,'completed');assert.equal(result.passed,0);assert.equal(result.cases[0].independentVerified,false);assert.equal(result.cases[0].teamStatus,'completed');
});
