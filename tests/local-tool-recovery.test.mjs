import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLocalToolRecovery} from '../tools/local-tool-recovery.mjs';

const id='selected-synthetic-original',allowed=['local_file_list','local_file_read','local_file_inspect','local_file_archive_list','local_file_write','local_file_patch'];
const target={id,file:'base.apk'};
function binary(version='version-1',file='base.apk'){
  const inspection={success:true,selectionId:id,file,fileVersion:version,format:'zip',archiveCandidate:true,textCompatible:false,metadataOnly:true};
  return {tool:'local_file_read',args:{id,file},result:{...inspection,success:false,recoverable:true,status:'unsupported_format',code:'LOCAL_FILE_TEXT_FORMAT',original:true,exists:true,content:null,read:false,written:false,patched:false,inspection,nextTool:{name:'local_file_archive_list',arguments:{id,file}}}};
}
const inventory=(version='version-1')=>({success:true,status:'inspected',selectionId:id,file:'base.apk',fileVersion:version,format:'zip',metadataOnly:true,inventoryOnly:true,entries:[{name:'assets/demo.txt',kind:'file',bytes:12}],totalEntries:1,matchedEntries:1,hasMore:false,nextOffset:null,memberPayloadsOpened:false,memberPayloadsDecoded:false,extracted:false});
function missing({directory=false,nearest='folder',entries=[{name:'actual.apk',path:'folder/actual.apk',kind:'file'}]}={}){
  const file='folder/missing/child.apk';
  return {tool:directory?'local_file_list':'local_file_inspect',args:{id,file},result:{success:false,recoverable:true,status:'needs_context',code:directory?'LOCAL_DIRECTORY_MISSING':'LOCAL_FILE_MISSING',selectionId:id,file,relative:file,exists:false,original:true,read:false,content:null,written:false,patched:false,nearestExistingDirectory:{path:'C:/synthetic/'+nearest,relative:nearest,entries},nextTool:{name:'local_file_list',arguments:{id,file:nearest}}}};
}
function ancestor({archive=true,suffix='assets/demo.txt'}={}){
  const file='base.apk/'+suffix;
  return {tool:'local_file_read',args:{id,file},result:{success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_PATH_ANCESTOR',selectionId:id,file,original:true,exists:false,ancestorExists:true,ancestor:{file:'base.apk',canonicalFile:'base.apk',path:'C:/synthetic/base.apk',kind:'file'},requestedSuffix:suffix,virtualEntryVerified:false,read:false,content:null,written:false,patched:false,inspection:{success:true,selectionId:id,file:'base.apk',fileVersion:'version-1',archiveCandidate:archive,format:archive?'zip':'binary'},nextTool:archive?{name:'local_file_archive_list',arguments:{...target,prefix:suffix}}:{name:'local_file_inspect',arguments:{...target}}}};
}
function kind(actual='file',version){
  const folder=actual==='folder';
  return {tool:folder?'local_file_read':'local_file_list',args:target,result:{success:false,recoverable:true,status:'needs_context',code:'LOCAL_FILE_KIND_MISMATCH',selectionId:id,file:target.file,original:true,exists:true,actualKind:actual,expectedKind:folder?'file':'folder',...(version?{targetVersion:version}:{}),nextTool:{name:folder?'local_file_list':'local_file_inspect',arguments:target}}};
}
const request=(coordinator,input,execute=async()=>inventory(),extra={})=>coordinator.recover({...input,allowedTools:allowed,execute,...extra});

test('the first typed binary mismatch executes the exact readonly suggestion and preserves the failed input',async()=>{
  const coordinator=createLocalToolRecovery(),input=binary(),before=structuredClone(input),controller=new AbortController(),calls=[];
  const answer=await request(coordinator,input,async(next,options)=>{calls.push({next,options});return inventory();},{signal:controller.signal});
  assert.equal(answer.reused,false);assert.match(answer.observationId,/^local-recovery-/);assert.deepEqual(answer.nextTool,input.result.nextTool);assert.deepEqual(answer.result,inventory());
  assert.equal(calls.length,1);assert.deepEqual(calls[0].next,input.result.nextTool);assert.equal(calls[0].options.signal,controller.signal);assert.equal(calls[0].options.readOnly,true);assert.deepEqual(input,before);
  const context=coordinator.context();assert.equal(context.observations.length,1);assert.equal(context.omittedObservations,0);assert.equal(context.observations[0].failure.tool,'local_file_read');assert.equal(context.observations[0].failure.code,'LOCAL_FILE_TEXT_FORMAT');
  const [message]=coordinator.messages();assert.equal(message.role,'system');assert.ok(message.content.startsWith('LOCAL_TOOL_RECOVERY_OBSERVATIONS:'));assert.deepEqual(JSON.parse(message.content.split('\nDATA:\n')[1]),context);
});

test('same original/version shares one observation across read, write, patch and role-shaped tool definitions',async()=>{
  const coordinator=createLocalToolRecovery();let calls=0;
  const execute=async()=>{calls++;return inventory();},first=await request(coordinator,binary(),execute);
  for(const tool of ['local_file_read','local_file_write','local_file_patch']){
    const input=binary();input.tool=tool;input.args={...target,start:99,count:1,content:'SOURCE_NOT_TO_STORE',search:'SOURCE_NOT_TO_STORE',replacement:'SOURCE_NOT_TO_STORE'};
    const answer=await request(coordinator,input,execute,{allowedTools:new Set(allowed.map(name=>({type:'function',function:{name}})))});
    assert.equal(answer.reused,true);assert.equal(answer.observationId,first.observationId);
  }
  assert.equal(calls,1);assert.equal(coordinator.context().observations.length,1);assert.doesNotMatch(JSON.stringify(coordinator.context()),/SOURCE_NOT_TO_STORE|replacement|search/);
});

test('changed file versions, targets and verified directory inventories produce fresh observations',async()=>{
  const coordinator=createLocalToolRecovery();let calls=0;const execute=async()=>{calls++;return inventory();};
  const a=await request(coordinator,binary(),execute),b=await request(coordinator,binary('version-2'),execute),c=await request(coordinator,binary('version-2','other.apk'),execute);
  assert.equal(b.reused,false);assert.equal(c.reused,false);assert.notEqual(a.observationId,b.observationId);
  const absent=missing(),first=await request(coordinator,absent,execute);assert.deepEqual(first.nextTool,absent.result.nextTool);
  assert.equal((await request(coordinator,absent,execute)).reused,true);
  const changed=missing();changed.result.nearestExistingDirectory.entries.push({name:'new.txt',path:'folder/new.txt',kind:'file'});
  assert.equal((await request(coordinator,changed,execute)).reused,false);assert.equal(calls,5);
  const nowExists={...absent,result:{success:true,original:true,exists:true,content:'Actual newly created text'}};
  assert.equal(await request(coordinator,nowExists,execute),null);assert.equal(calls,5,'Successful current reads are not suppressed by old missing-path evidence.');
});

test('missing path recovery uses only the exact verified nearest ancestor and reuses equivalent inventory ordering',async()=>{
  const coordinator=createLocalToolRecovery();let calls=0;
  const execute=async next=>{calls++;assert.equal(next.name,'local_file_list');return {success:true,selectionId:id,original:true,relative:next.arguments.file,entries:[]};};
  for(const directory of [false,true]){
    const input=missing({directory});input.result.nearestExistingDirectory.entries.push({name:'z.txt',path:'folder/z.txt',kind:'file'});
    const answer=await request(coordinator,input,execute);assert.equal(answer.reused,false);assert.deepEqual(answer.nextTool.arguments,{id,file:'folder'});
    input.result.nearestExistingDirectory.entries.reverse();assert.equal((await request(coordinator,input,execute)).reused,true);
  }
  assert.equal(calls,2);
});

test('kind corrections preserve the target and unversioned kinds are observed fresh',async()=>{
  const coordinator=createLocalToolRecovery();let calls=0;const execute=async()=>{calls++;return inventory();};
  for(const actual of ['file','folder']){
    const input=kind(actual),a=await request(coordinator,input,execute),b=await request(coordinator,input,execute);
    assert.equal(a.nextTool.name,actual==='file'?'local_file_inspect':'local_file_list');assert.equal(b.reused,false);assert.notEqual(a.observationId,b.observationId);
  }
  const versioned=kind('folder','directory-v1');await request(coordinator,versioned,execute);assert.equal((await request(coordinator,versioned,execute)).reused,true);
  assert.equal((await request(coordinator,kind('folder','directory-v2'),execute)).reused,false);assert.equal(calls,6);
});

test('a proved file ancestor routes its suffix as a virtual archive prefix and never as a filesystem child',async()=>{
  const coordinator=createLocalToolRecovery(),input=ancestor(),calls=[];
  const answer=await request(coordinator,input,async next=>{calls.push(next);return inventory();});
  assert.deepEqual(calls,[{name:'local_file_archive_list',arguments:{...target,prefix:'assets/demo.txt'}}]);assert.equal(answer.result.memberPayloadsOpened,false);assert.equal(answer.result.extracted,false);
  const plain=await request(coordinator,ancestor({archive:false}),async next=>{assert.deepEqual(next,{name:'local_file_inspect',arguments:target});return {success:true,metadataOnly:true,format:'binary'};});assert.equal(plain.nextTool.name,'local_file_inspect');
});

test('generic errors, intended new-file reads and unproven or unauthorized suggestions never execute',async()=>{
  const mutations=[
    input=>{input.result.code='EACCES';},input=>{input.result.success=true;input.result.exists=false;},input=>{input.result.recoverable=false;},input=>{input.result.original=false;},
    input=>{input.result.selectionId='another-selection';},input=>{input.result.nextTool.arguments.id='another-selection';},input=>{input.result.nextTool.name='python_run';},input=>{input.result.nextTool.name='local_file_write';},
    input=>{input.result.nextTool.arguments.file='other.apk';},input=>{input.result.nextTool.arguments.file='../base.apk';},input=>{input.result.nextTool.arguments.file='C:/outside.apk';},input=>{input.result.nextTool.arguments.execute=true;},
    input=>{input.result.written=true;},input=>{input.result.read=true;},input=>{input.result.content='SOURCE';},input=>{input.result.inspection.fileVersion='different';},
    input=>{input.result.inspection.selectionId='another-selection';},input=>{input.result.inspection.textCompatible=true;},input=>{input.args='bad json';},input=>{input.tool='site_read';}
  ];
  for(const mutate of mutations){const input=binary();mutate(input);const coordinator=createLocalToolRecovery();assert.equal(await request(coordinator,input,async()=>assert.fail('Invalid suggestion executed')),null);assert.deepEqual(coordinator.messages(),[]);}
  const coordinator=createLocalToolRecovery();assert.equal(await request(coordinator,binary(),async()=>assert.fail('Unavailable tool executed'),{allowedTools:['local_file_read']}),null);
  assert.equal(await request(coordinator,{tool:'local_file_read',args:target,result:{success:true,exists:false,original:true,content:null}},async()=>assert.fail('A new-file read executed recovery')),null);
});

test('forged directory ancestry and virtual-prefix metadata cannot redirect the selected file',async()=>{
  const cases=[];
  for(const mutate of [input=>{input.result.nearestExistingDirectory.relative='elsewhere';},input=>{input.result.nextTool.arguments.file='';},input=>{input.result.nearestExistingDirectory.entries[0].path='../outside';},input=>{input.result.file='another/missing';}]){const input=missing();mutate(input);cases.push(input);}
  for(const mutate of [input=>{input.result.ancestor.file='other.apk';},input=>{input.result.inspection.file='other.apk';},input=>{input.result.nextTool.arguments.prefix='other/entry';},input=>{delete input.result.nextTool.arguments.prefix;},input=>{input.result.virtualEntryVerified=true;},input=>{input.result.inspection.selectionId='other';}]){const input=ancestor();mutate(input);cases.push(input);}
  cases.push(ancestor({suffix:'x'.repeat(2049)}));
  for(const input of cases)assert.equal(await request(createLocalToolRecovery(),input,async()=>assert.fail('Unproven ancestry executed')),null);
});

test('diagnostic failures retain exact errors and can retry after setup changes',async()=>{
  const coordinator=createLocalToolRecovery();let calls=0;
  const execute=async()=>{calls++;if(calls===1)throw Object.assign(Error('Synthetic Python runtime was not found.'),{code:'ENOENT'});if(calls===2)return {success:false,recoverable:true,status:'needs_setup',code:'LOCAL_ARCHIVE_PYTHON_MISSING',message:'Configure the runtime.'};return inventory();};
  const first=await request(coordinator,binary(),execute);assert.equal(first.result.success,false);assert.equal(first.result.error,'Synthetic Python runtime was not found.');assert.equal(first.result.code,'ENOENT');
  const second=await request(coordinator,binary(),execute);assert.equal(second.reused,false);assert.equal(second.result.status,'needs_setup');
  const third=await request(coordinator,binary(),execute);assert.equal(third.result.success,true);assert.equal(third.reused,false);assert.equal((await request(coordinator,binary(),execute)).reused,true);assert.equal(calls,3);
  assert.equal(coordinator.context().observations.filter(item=>item.result.success===false).length,2);
});

test('unexpected payloads and mutation claims become explicit protocol failures with no source retained',async()=>{
  for(const result of [undefined,{success:true,content:'SOURCE_SECRET'},{success:true,entries:[{name:'fixture',content:'SOURCE_SECRET'}]},{success:true,written:true,sourceCode:'SOURCE_SECRET'}]){
    const coordinator=createLocalToolRecovery(),answer=await request(coordinator,binary(),async()=>result);
    assert.equal(answer.result.success,false);assert.equal(answer.result.code,'LOCAL_TOOL_RECOVERY_PROTOCOL');assert.doesNotMatch(JSON.stringify(answer),/SOURCE_SECRET/);assert.doesNotMatch(JSON.stringify(coordinator.context()),/SOURCE_SECRET/);
    if(result?.written)assert.deepEqual(answer.result.observedFlags,{written:true});
  }
});

test('cancellation before or during diagnostics propagates without a recovery observation',async()=>{
  const controller=new AbortController(),reason=Error('Stop requested');controller.abort(reason);
  const coordinator=createLocalToolRecovery();await assert.rejects(request(coordinator,binary(),async()=>assert.fail('Aborted request executed'),{signal:controller.signal}),error=>error===reason);assert.deepEqual(coordinator.messages(),[]);
  const active=new AbortController(),during=createLocalToolRecovery();await assert.rejects(request(during,binary(),async()=>{active.abort(reason);return inventory();},{signal:active.signal}),error=>error===reason);assert.deepEqual(during.messages(),[]);
  const abort=Object.assign(Error('Diagnostic cancelled'),{name:'AbortError'});await assert.rejects(request(during,binary(),async()=>{throw abort;}),error=>error===abort);assert.deepEqual(during.messages(),[]);
});

test('concurrent identical diagnostics are performed once and each caller retains cancellation control',async()=>{
  const coordinator=createLocalToolRecovery();let release,calls=0;
  const execute=async()=>{calls++;return await new Promise(resolve=>release=resolve);};
  const first=request(coordinator,binary(),execute),second=request(coordinator,binary(),execute),controller=new AbortController(),reason=Error('Second caller stopped'),third=request(coordinator,binary(),execute,{signal:controller.signal});
  controller.abort(reason);await assert.rejects(third,error=>error===reason);release(inventory());
  const [a,b]=await Promise.all([first,second]);assert.equal(calls,1);assert.equal(a.reused,false);assert.equal(b.reused,true);assert.equal(a.observationId,b.observationId);
});

test('returned observations cannot mutate the cached evidence or another role context',async()=>{
  const coordinator=createLocalToolRecovery(),first=await request(coordinator,binary());first.result.entries[0].name='tampered';first.nextTool.arguments.id='tampered';
  const context=coordinator.context();context.observations[0].failure.selectionId='tampered';context.observations[0].result.entries[0].name='tampered';
  const again=await request(coordinator,binary(),async()=>assert.fail('Should reuse confirmed original'));assert.equal(again.reused,true);assert.equal(again.result.entries[0].name,'assets/demo.txt');assert.equal(again.nextTool.arguments.id,id);assert.equal(coordinator.context().observations[0].failure.selectionId,id);
});

test('bounded contexts prioritize newest observations and disclose omitted entries without truncating JSON or paths',async()=>{
  const coordinator=createLocalToolRecovery({maxEntries:4});
  for(let index=0;index<6;index++)await request(coordinator,binary('version-'+index),async()=>({...inventory('version-'+index),message:'Metadata summary. '.repeat(1000),entries:Array.from({length:80},(_,entry)=>({name:'assets/'+String(entry)+'-'+('x'.repeat(1700)),kind:'file',bytes:entry}))}));
  const context=coordinator.context(),[message]=coordinator.messages();assert.ok(message.content.length<=24000);assert.deepEqual(JSON.parse(message.content.split('\nDATA:\n')[1]),context);assert.equal(context.observations[0].failure.evidence.fileVersion,'version-5');assert.ok(context.omittedObservations>=2);
  for(const entry of context.observations){assert.equal(entry.nextTool.arguments.id,id);assert.equal(entry.nextTool.arguments.file,'base.apk');assert.equal(entry.result.entries.length+entry.result.observationEntriesOmitted,80);assert.ok(entry.result.entries.length<=16);}
  const fresh=await request(coordinator,binary('version-0'));assert.equal(fresh.reused,false,'Evicted observations are not reused from an unbounded cache.');
});

test('a huge exact path is omitted from cross-role summary instead of being truncated into a different target',async()=>{
  const coordinator=createLocalToolRecovery(),file='x'.repeat(25000)+'.apk',answer=await request(coordinator,binary('version-long',file));assert.equal(answer.nextTool.arguments.file,file);
  const context=coordinator.context();assert.equal(context.observations.length,0);assert.equal(context.omittedObservations,1);assert.ok(coordinator.messages()[0].content.length<=24000);
});

test('missing-directory trailing separators use the same verified ancestor recovery without changing failed arguments',async()=>{
 const coordinator=createLocalToolRecovery(),canonical=missing({directory:true}),original=structuredClone(canonical),calls=[];
 for(const spelling of [canonical.args.file+'/',canonical.args.file.replaceAll('/','\\')+'\\',canonical.args.file]){
  const input={...canonical,args:{...canonical.args,file:spelling}},before=structuredClone(input);
  const recovered=await request(coordinator,input,async next=>{calls.push(next);return {success:true,selectionId:id,relative:'folder',original:true,entries:[]};});
  assert.ok(recovered,'A legal folder separator must not disable missing-directory recovery');
  assert.deepEqual(recovered.nextTool,canonical.result.nextTool);assert.deepEqual(input,before,'Original failed arguments remain exact');
 }
 assert.equal(calls.length,1);assert.deepEqual(canonical,original);
});

test('cached directory recovery cannot be returned after its read tool is removed from the role',async()=>{
 const coordinator=createLocalToolRecovery(),input=missing({directory:true});let executions=0;
 const execute=async()=>{executions++;return {success:true,selectionId:id,relative:'folder',original:true,entries:[{name:'visible.txt',path:'folder/visible.txt',kind:'file'}]};};
 assert.equal((await request(coordinator,input,execute)).reused,false);
 assert.equal(await request(coordinator,input,execute,{allowedTools:['local_file_inspect']}),null);
 assert.equal(executions,1);
 assert.equal((await request(coordinator,input,execute)).reused,true);
});

const directoryObservation=(file='MERGED_PROJECT/src',selectionId=id,entries=[{name:'main.js',path:file+'/main.js',kind:'file'}])=>({tool:'local_file_list',args:{id:selectionId,file},allowedSelectionIds:[selectionId],result:{success:true,selectionId,selectionVersion:'fixture-root-1',relative:file,original:true,entries}});

test('successful directory facts retain exact selected-relative paths across role summaries without creating aliases',()=>{
 const coordinator=createLocalToolRecovery(),input=directoryObservation(),before=structuredClone(input);
 assert.equal(coordinator.observeDirectory(input),true);
 input.result.entries[0].path='src/invented.js';
 const context=coordinator.directoryContext({allowedSelectionIds:[id]}),fact=context.directories.find(entry=>entry.file==='MERGED_PROJECT/src');
 assert.ok(fact);assert.equal(fact.selectionId,id);assert.deepEqual(fact.entries,before.result.entries);assert.equal(fact.totalEntries,1);assert.equal(fact.omittedEntries,0);assert.match(fact.inventorySha256,/^[a-f0-9]{64}$/);
 assert.equal(context.directories.some(entry=>entry.file==='src'),false,'A nested source path must never become a root alias');
 const message=coordinator.messages({allowedSelectionIds:[id]}).find(item=>item.content.startsWith('LOCAL_DIRECTORY_OBSERVATIONS:'));
 assert.ok(message);assert.deepEqual(JSON.parse(message.content.split('\nDATA:\n')[1]),context);
 fact.entries[0].path='mutated';assert.equal(coordinator.directoryContext().directories[0].entries[0].path,'MERGED_PROJECT/src/main.js');
});

test('directory facts reject failed or mismatched inventories and omit revoked selections from all model contexts',async()=>{
 const coordinator=createLocalToolRecovery(),good=directoryObservation();
 assert.equal(coordinator.observeDirectory(good),true);
 await request(coordinator,missing({directory:true}),async()=>({success:true,selectionId:id,relative:'folder',original:true,entries:[]}));
 for(const mutate of [value=>{value.result.success=false;},value=>{value.result.recoverable=true;},value=>{value.result.selectionId='other';},value=>{value.allowedSelectionIds=[];},value=>{value.result.relative='other';},value=>{value.result.entries[0].path='../outside.js';}]){
  const input=directoryObservation();mutate(input);assert.equal(coordinator.observeDirectory(input),false);
 }
 const context=coordinator.directoryContext({allowedSelectionIds:[]});assert.deepEqual(context.directories,[]);
 assert.ok(coordinator.messages({allowedSelectionIds:[]}).every(item=>!item.content.includes(id)),'Previously allowed selection facts must not leak after removal');
 assert.equal(coordinator.directoryContext({allowedSelectionIds:[id]}).directories.length,1);
});

test('bounded directory facts disclose omitted complete entries and directories instead of truncating paths',()=>{
 const coordinator=createLocalToolRecovery();
 for(let folder=0;folder<90;folder++){
  const file='verified-'+folder,entries=Array.from({length:50},(_,index)=>({name:'source-'+index+'.js',path:file+'/source-'+index+'.js',kind:'file'}));
  assert.equal(coordinator.observeDirectory(directoryObservation(file,id,entries)),true);
 }
 const context=coordinator.directoryContext({allowedSelectionIds:[id]});
 assert.ok(context.directories.length<=64);assert.equal(context.directories.length+context.omittedDirectories,90);
 for(const entry of context.directories){assert.equal(entry.totalEntries,50);assert.equal(entry.entries.length+entry.omittedEntries,50);assert.ok(entry.entries.length<=32);assert.ok(entry.entries.every(item=>item.path===entry.file+'/'+item.name));}
 const message=coordinator.messages({allowedSelectionIds:[id]}).find(item=>item.content.startsWith('LOCAL_DIRECTORY_OBSERVATIONS:'));
 assert.ok(message);assert.ok(message.content.length<=8000);assert.deepEqual(JSON.parse(message.content.split('\nDATA:\n')[1]),context);
});

test('same-path reselection with a new root identity never reuses the old missing-directory inventory',async()=>{
 const coordinator=createLocalToolRecovery(),input=missing({directory:true});input.result.selectionVersion='old-root';let executions=0;
 const execute=async()=>{executions++;return {success:true,selectionId:id,selectionVersion:input.result.selectionVersion,relative:'folder',original:true,entries:[{name:'root-'+executions+'.txt',path:'folder/root-'+executions+'.txt',kind:'file'}]};};
 assert.equal((await request(coordinator,input,execute)).reused,false);
 input.result.selectionVersion='replacement-root';
 const changed=await request(coordinator,input,execute);assert.equal(changed.reused,false);assert.equal(executions,2);assert.equal(changed.result.entries[0].name,'root-2.txt');
});

test('a fresh replacement-root inventory invalidates older directory facts even when the selection id is unchanged',()=>{
 const coordinator=createLocalToolRecovery();coordinator.observeDirectory(directoryObservation());
 const replacement=directoryObservation('replacement-src');replacement.result.selectionVersion='replacement-root';
 assert.equal(coordinator.observeDirectory(replacement),true);
 const context=coordinator.directoryContext({allowedSelectionIds:[id]});
 assert.deepEqual(context.directories.map(entry=>entry.file),['replacement-src']);
 assert.ok(!JSON.stringify(coordinator.messages({allowedSelectionIds:[id]})).includes('MERGED_PROJECT/src'),'An old canonical tree must not survive a verified root identity change');
});
