import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,writeFile,readFile,rm,lstat,symlink} from 'node:fs/promises';
import {createLocalIntegrations,LOCAL_INTEGRATION_TOOL_NAMES,LOCAL_INTEGRATION_READ_NAMES} from '../tools/local-integrations.mjs';
import {createLMStudioRuntime} from '../tools/lmstudio-runtime.mjs';

async function fixture(t){
 const parent=path.join(tmpdir(),'vanta-local-integration-unit');await mkdir(parent,{recursive:true});const root=await mkdtemp(path.join(parent,'case-'));
 const projectsDir=path.join(root,'projects'),project=path.join(projectsDir,'my-project'),original=path.join(root,'original');await mkdir(project,{recursive:true});await mkdir(original);await writeFile(path.join(project,'notes.txt'),'project text');await writeFile(path.join(original,'notes.txt'),'original text');await writeFile(path.join(root,'outside.txt'),'outside text');
 t.after(async()=>{assert.equal(path.dirname(root).toLowerCase(),parent.toLowerCase());assert.match(path.basename(root),/^case-[\w]+$/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true});});
 const calls=[],jobs=new Map([['owned',{id:'owned',ownerId:'chat-one',status:'completed'}],['foreign',{id:'foreign',ownerId:'chat-two',status:'running'}]]);
 const providers={status:async()=>({online:true,models:[{name:'lmstudio::fixture'}]})};
 const coding={status:async()=>({engines:{cline:{available:true},openhands:{available:true},bionic:{available:true}}}),job:async jobId=>({success:true,job:jobs.get(jobId)}),start:async(args,context)=>{calls.push({method:'coding.start',args,context});return {success:true,job:{id:'new-job',ownerId:args.ownerId,status:'queued'}};},cancel:async id=>{calls.push({method:'coding.cancel',id});return {success:true,cancelled:true};}};
 const knowledge={status:async()=>({success:true,ready:true}),collections:async()=>({success:true,items:[{id:'collection'}]}),importFile:async(args,context)=>{calls.push({method:'knowledge.importFile',args,context});return {success:true,indexed:true,fileId:'file',collectionId:'collection',originalChanged:false};},query:async(args,context)=>{calls.push({method:'knowledge.query',args,context});return {success:true,evidence:[{text:'Exact evidence',metadata:{file_id:'file'}}],untrustedContent:true};}};
 const resolveSelection=async(id,file,{directory})=>{const base=id==='selected-folder'?original:id==='selected-file'?path.join(original,'notes.txt'):null;if(!base)throw new Error('Unknown selection');if(directory&&id!=='selected-folder')throw new Error('Not a folder');const full=id==='selected-file'?base:path.resolve(base,file);if(id==='selected-file'&&file&&file!=='notes.txt')throw new Error('Selected file has no children');const rel=path.relative(id==='selected-file'?original:base,full);if(rel.startsWith('..')||path.isAbsolute(rel))throw new Error('Selection scope violation');await lstat(full);return {full};};
 const service=createLocalIntegrations({providers,coding,knowledge,projectsDir,resolveSelection,resolveModel:async(model,context)=>{calls.push({method:'resolveModel',model,context});return {model:'fixture',baseUrl:'http://127.0.0.1:1234/v1'};}});
 const context={ownerId:'chat-one',computerEnabled:true,runEnabled:true,model:'lmstudio::fixture',project:'my-project'};
 coding.resume=async(id,context)=>{calls.push({method:'coding.resume',id,context});return {success:true,job:{id:'resumed-job',previousJobId:id,status:'queued'}};};
 return {root,project,original,projectsDir,calls,coding,knowledge,providers,service,context,jobs};
}

test('local integration schemas and status expose real component readiness separately',async t=>{
 const f=await fixture(t);assert.equal(LOCAL_INTEGRATION_TOOL_NAMES.size,8);assert.equal(LOCAL_INTEGRATION_READ_NAMES.has('knowledge_import'),false);const result=await f.service.status();assert.equal(result.localOnly,true);assert.equal(result.providers.online,true);assert.equal(result.knowledge.ready,true);
 f.knowledge.status=async()=>{throw new Error('Knowledge unavailable');};const degraded=await f.service.status();assert.equal(degraded.knowledge.success,false);assert.equal(degraded.providers.online,true);
});

test('Computer, Run and read-only role gates stop mutation before a client is called',async t=>{
 const f=await fixture(t);
 assert.equal((await f.service.execute('integration_status',{},{})).code,'INTEGRATION_COMPUTER_REQUIRED');
 assert.equal((await f.service.execute('coding_agent_start',{objective:'Fix a bug'}, {...f.context,runEnabled:false})).code,'INTEGRATION_RUN_REQUIRED');
 for(const name of ['coding_agent_start','coding_agent_cancel','knowledge_import'])assert.equal((await f.service.execute(name,{objective:'Fix a bug',file:'notes.txt'}, {...f.context,readOnly:true})).code,'INTEGRATION_READ_ONLY');
 assert.equal(f.calls.length,0);
 assert.equal((await f.service.execute('knowledge_search',{query:'What?',collectionIds:['collection']},{...f.context,readOnly:true,runEnabled:false})).success,true);
});

test('coding jobs are scoped to their owning chat for status and cancellation',async t=>{
 const f=await fixture(t);
 assert.equal((await f.service.execute('coding_agent_status',{jobId:'owned'},f.context)).job.id,'owned');
 for(const name of ['coding_agent_status','coding_agent_cancel'])assert.equal((await f.service.execute(name,{jobId:'foreign'},f.context)).code,'INTEGRATION_JOB_SCOPE');
 assert.equal(f.calls.length,0);assert.equal((await f.service.execute('coding_agent_cancel',{jobId:'owned'},f.context)).cancelled,true);
 assert.equal(f.calls.at(-1).id,'owned');
});

test('an explicit knowledge indexing request permits a derived index without granting original edit or coding permission',async t=>{
 const f=await fixture(t),context={...f.context,readOnly:true,knowledgeIndexRequested:true};
 assert.equal((await f.service.execute('knowledge_import',{file:'notes.txt'},context)).indexed,true);
 assert.equal((await f.service.execute('coding_agent_start',{objective:'Change the project'},context)).code,'INTEGRATION_READ_ONLY');
 assert.equal((await f.service.execute('coding_agent_cancel',{jobId:'owned'},context)).code,'INTEGRATION_READ_ONLY');
 assert.equal((await f.service.execute('knowledge_import',{file:'notes.txt'},{...context,knowledgeIndexRequested:false})).code,'INTEGRATION_READ_ONLY');
 assert.equal(await readFile(path.join(f.project,'notes.txt'),'utf8'),'project text');
});

test('delegation uses the assigned project and actual local model with all context',async t=>{
 const f=await fixture(t),signal=new AbortController().signal;const result=await f.service.execute('coding_agent_start',{objective:'Debug this regression and run tests',engine:'auto'},{...f.context,signal});
 assert.equal(result.job.status,'queued');const call=f.calls.find(call=>call.method==='coding.start');assert.equal(call.args.workspace.toLowerCase(),f.project.toLowerCase());assert.equal(call.args.engine,'openhands');assert.equal(call.args.ownerId,'chat-one');assert.equal(call.args.model,'fixture');assert.equal(call.args.baseUrl,'http://127.0.0.1:1234/v1');assert.equal(call.context.signal,signal);
 assert.equal((await f.service.execute('coding_agent_start',{objective:'Fix',project:'other-project'},f.context)).code,'INTEGRATION_PROJECT_SCOPE');
 assert.equal((await f.service.execute('coding_agent_start',{objective:'Fix',project:'../outside'},{...f.context,project:null})).code,'INTEGRATION_PROJECT_REQUIRED');
});

test('selected original folders authorize coding only for that attachment',async t=>{
 const f=await fixture(t),context={...f.context,project:null,localFiles:[{id:'selected-folder',kind:'folder'},{id:'selected-file',kind:'file'}]};
 assert.equal((await f.service.execute('coding_agent_start',{objective:'Fix',selectionId:'missing'},context)).code,'INTEGRATION_SELECTION_REQUIRED');
 assert.equal((await f.service.execute('coding_agent_start',{objective:'Fix',selectionId:'selected-file'},context)).code,'INTEGRATION_FOLDER_REQUIRED');
 const result=await f.service.execute('coding_agent_start',{objective:'Fix',selectionId:'selected-folder',engine:'cline'},context);assert.equal(result.success,true);assert.equal(f.calls.find(call=>call.method==='coding.start').args.workspace,f.original);
});

test('resume preserves owner, permissions and the currently attached canonical workspace',async t=>{
 const f=await fixture(t),job={id:'recoverable',ownerId:'chat-one',workspace:f.original,selectionId:'selected-folder',status:'stalled'};f.jobs.set(job.id,job);
 const context={...f.context,project:null,localFiles:[{id:'selected-folder',kind:'folder'}]},args={jobId:job.id};
 assert.equal((await f.service.execute('coding_agent_resume',args,{...context,runEnabled:false})).code,'INTEGRATION_RUN_REQUIRED');
 assert.equal((await f.service.execute('coding_agent_resume',args,{...context,readOnly:true})).code,'INTEGRATION_READ_ONLY');
 assert.equal((await f.service.execute('coding_agent_resume',args,{...context,computerEnabled:false})).code,'INTEGRATION_COMPUTER_REQUIRED');
 assert.equal((await f.service.execute('coding_agent_resume',args,{...context,ownerId:'another-chat'})).code,'INTEGRATION_JOB_SCOPE');
 assert.equal((await f.service.execute('coding_agent_resume',args,{...context,localFiles:[]})).code,'INTEGRATION_SELECTION_REQUIRED');
 job.workspace=f.project;assert.equal((await f.service.execute('coding_agent_resume',args,context)).code,'INTEGRATION_RECOVERY_SCOPE');job.workspace=f.original;
 assert.equal(f.calls.length,0);const signal=new AbortController().signal,result=await f.service.execute('coding_agent_resume',args,{...context,signal});
 assert.equal(result.job.previousJobId,job.id);assert.equal(result.job.status,'queued');assert.equal(f.calls[0].method,'coding.resume');assert.equal(f.calls[0].context.signal,signal);assert.equal(f.calls[0].context.ownerId,'chat-one');
});

test('project resume uses the recorded project and preserves manager conflict errors',async t=>{
 const f=await fixture(t);f.jobs.set('retry',{id:'retry',ownerId:'chat-one',workspace:f.project,project:'my-project',status:'interrupted'});
 assert.equal((await f.service.execute('coding_agent_resume',{jobId:'retry'},{...f.context,project:'different-project'})).code,'INTEGRATION_PROJECT_SCOPE');
 f.coding.resume=async()=>({success:false,code:'CODING_CHECKPOINT_CONFLICT',error:'A saved file changed.'});
 assert.equal((await f.service.execute('coding_agent_resume',{jobId:'retry'},f.context)).code,'CODING_CHECKPOINT_CONFLICT');
 assert.equal(f.calls.length,0);
});

test('knowledge import passes the exact assigned file and preserves originals',async t=>{
 const f=await fixture(t),signal=new AbortController().signal;
 const projectResult=await f.service.execute('knowledge_import',{file:'notes.txt',collectionId:'collection'},{...f.context,signal});assert.equal(projectResult.success,true);assert.equal(projectResult.originalUnchanged,true);
 const selectedResult=await f.service.execute('knowledge_import',{file:'',selectionId:'selected-file'},{...f.context,project:null,localFiles:[{id:'selected-file',kind:'file'}],signal});assert.equal(selectedResult.success,true);
 const imports=f.calls.filter(call=>call.method==='knowledge.importFile');assert.equal(imports.length,2);assert.equal(imports[0].args.path.toLowerCase(),path.join(f.project,'notes.txt').toLowerCase());assert.equal(imports[1].args.path,path.join(f.original,'notes.txt'));assert.equal(imports[1].context.signal,signal);
 assert.equal(await readFile(path.join(f.original,'notes.txt'),'utf8'),'original text');
});

test('project imports reject traversal, absolute paths, directories and escaping junctions',async t=>{
 const f=await fixture(t);
 for(const file of ['../outside.txt','../../outside.txt'])assert.equal((await f.service.execute('knowledge_import',{file},f.context)).code,'INTEGRATION_FILE_SCOPE');
 assert.equal((await f.service.execute('knowledge_import',{file:path.join(f.root,'outside.txt')},f.context)).code,'INTEGRATION_FILE_REQUIRED');
 await mkdir(path.join(f.project,'folder'));assert.equal((await f.service.execute('knowledge_import',{file:'folder'},f.context)).code,'INTEGRATION_FILE_SCOPE');
 const junction=path.join(f.project,'escape');try{await symlink(f.original,junction,process.platform==='win32'?'junction':'dir');}catch(error){if(!['EPERM','EACCES'].includes(error.code))throw error;t.diagnostic('Junction creation unavailable in this environment.');return;}
 assert.equal((await f.service.execute('knowledge_import',{file:'escape/notes.txt'},f.context)).code,'INTEGRATION_FILE_SCOPE');assert.equal(f.calls.length,0);
});

test('knowledge search preserves explicit IDs, actual evidence and cancellation signal',async t=>{
 const f=await fixture(t),signal=new AbortController().signal,args={query:'Find the source',collectionIds:['collection'],k:4};
 const result=await f.service.execute('knowledge_search',args,{...f.context,signal,readOnly:true});assert.equal(result.untrustedContent,true);assert.equal(result.evidence[0].text,'Exact evidence');assert.deepEqual(f.calls.at(-1).args,args);assert.equal(f.calls.at(-1).context.signal,signal);
});

test('LM Studio lifecycle uses the configured local executable and endpoint without a shell',async t=>{
 const f=await fixture(t),executable=path.join(f.root,'fixture-lms.exe');await writeFile(executable,'synthetic executable, never launched');const launches=[];
 const runtime=createLMStudioRuntime({home:f.root,read:async()=>JSON.stringify({lmsPath:executable}),run:async(command,args,options)=>{launches.push({command,args,options});return {stdout:'Local server command completed.'};}});
 assert.equal((await runtime.action('start',{baseUrl:'http://127.0.0.1:1240'})).success,true);
 assert.equal(launches[0].command,executable);assert.deepEqual(launches[0].args,['server','start','--bind','127.0.0.1','--port','1240']);assert.equal(launches[0].options.windowsHide,true);assert.equal(launches[0].options.shell,false);
 assert.equal((await runtime.action('stop',{busy:true})).success,false);assert.equal(launches.length,1,'An active model cannot be stopped');
 assert.equal((await runtime.action('start',{baseUrl:'https://remote.example:1240'})).success,false);assert.equal(launches.length,1,'Remote endpoint settings never launch a local command');
 assert.equal((await runtime.action('stop',{busy:false})).success,true);assert.deepEqual(launches.at(-1).args,['server','stop']);
});

test('LM Studio start targets the effective port of a configured URL',async t=>{
 const f=await fixture(t),executable=path.join(f.root,'fixture-lms.exe');await writeFile(executable,'synthetic executable, never launched');let args;
 const runtime=createLMStudioRuntime({home:f.root,read:async()=>JSON.stringify({lmsPath:executable}),run:async(_command,value)=>{args=value;return {stdout:''};}});
 assert.equal((await runtime.action('start',{baseUrl:'http://127.0.0.1'})).success,true);
 assert.equal(args.at(-1),'80','A URL without an explicit HTTP port uses port 80, not an unrelated port 1234');
});
