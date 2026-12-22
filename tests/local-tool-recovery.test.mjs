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
