import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createLocalToolRecovery,compactLocalRecoveryContextMessage} from '../tools/local-tool-recovery.mjs';
import {compactLocalWorkMessages} from '../tools/local-work-progress.mjs';

const id='synthetic-selection',args={id,file:'fixture.zip'},archive='data/model-checkpoints/synthetic-checkpoint.json';
const hash=value=>createHash('sha256').update(value).digest('hex');
const goals=[{role:'system',content:'Keep every user goal. Use only authorized tools.'},{role:'user',content:'Inspect this synthetic package metadata; do not modify it.'}];
const block=(callId,tool,arguments_,value)=>[{role:'assistant',content:'',tool_calls:[{id:callId,type:'function',function:{name:tool,arguments:arguments_}}]},{role:'tool',tool_call_id:callId,tool_name:tool,content:JSON.stringify(value)}];
const largeInventory=()=>({success:true,status:'inspected',selectionId:id,file:args.file,fileVersion:'version-1',original:true,format:'zip',metadataOnly:true,inventoryOnly:true,entries:Array.from({length:200},(_,index)=>({name:'synthetic-entry-'+index+'-'+('m'.repeat(500)),kind:'file',bytes:index})),totalEntries:200,matchedEntries:200,hasMore:false,nextOffset:null,memberPayloadsOpened:false,memberPayloadsDecoded:false,extracted:false,message:'Inventory metadata only.'});
function failure(){return {success:false,recoverable:true,status:'unsupported_format',code:'LOCAL_FILE_TEXT_FORMAT',selectionId:id,file:args.file,original:true,exists:true,read:false,content:null,written:false,patched:false,fileVersion:'version-1',inspection:{success:true,selectionId:id,file:args.file,fileVersion:'version-1',format:'zip',textCompatible:false,archiveCandidate:true,metadataOnly:true},nextTool:{name:'local_file_archive_list',arguments:args},message:'This original cannot be read as UTF-8.',guidance:'Use its inventory. Do not repeat the text read.'};}
function failedWithRecovery(result=largeInventory()){return {...failure(),automaticRecovery:{reused:false,observationId:'local-recovery-11111111-1111-4111-8111-111111111111',nextTool:{name:'local_file_archive_list',arguments:args},result}};}
const values=messages=>messages.filter(message=>message.role==='tool').map(message=>JSON.parse(message.content));
function paired(messages){for(let i=0;i<messages.length;i++){const message=messages[i];assert.notEqual(message.role,'tool');for(const call of message.tool_calls||[]){const result=messages[++i];assert.equal(result?.role,'tool');assert.equal(result.tool_call_id,call.id);assert.equal(result.tool_name,call.function.name);}}}
async function generatedContext(result=largeInventory()){
  const coordinator=createLocalToolRecovery();await coordinator.recover({tool:'local_file_read',args,result:failure(),allowedTools:['local_file_archive_list'],execute:async()=>result});return coordinator.messages()[0];
}
function contextData(message){return JSON.parse(message.content.split('\nDATA:\n')[1]);}

test('nested successful diagnostic metadata can be archived without changing the failed operation or its pairing',()=>{
  const original=failedWithRecovery(),messages=[...goals,...block('failed','local_file_read',args,original)],before=structuredClone(messages);
  const compact=compactLocalWorkMessages(messages,{maxChars:6000,archiveReference:archive});assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.archivedRecoveries,1);assert.equal(compact.diagnostics.archivedReads,0);paired(compact.messages);
  const value=values(compact.messages)[0],receipt=value.automaticRecovery.result;
  assert.deepEqual({...value,automaticRecovery:undefined},{...original,automaticRecovery:undefined});assert.deepEqual({...value.automaticRecovery,result:undefined},{...original.automaticRecovery,result:undefined});assert.equal(value.success,false);assert.equal(value.code,'LOCAL_FILE_TEXT_FORMAT');assert.equal(value.guidance,original.guidance);
  assert.equal(receipt.archivedLocalRecovery,true);assert.equal(receipt.success,true);assert.equal(receipt.metadataOnly,true);assert.equal(receipt.inventoryOnly,true);assert.equal(receipt.archiveReference,archive);assert.equal(receipt.resultPath,'automaticRecovery.result');assert.equal(receipt.messageIndex,3);assert.equal(receipt.resultSha256,hash(JSON.stringify(original.automaticRecovery.result)));assert.equal(receipt.originalCharacters,JSON.stringify(original.automaticRecovery.result).length);assert.equal(receipt.returnedEntries,200);assert.equal(receipt.entries,undefined);assert.match(receipt.message,/original failed operation remains unsuccessful/);assert.deepEqual(compact.messages.slice(0,2),goals);assert.deepEqual(messages,before);
});

test('duplicate failure receipts remain present and each references archived metadata rather than becoming a success',()=>{
  const first=failedWithRecovery(),second=structuredClone(first);second.automaticRecovery.reused=true;
  const messages=[...goals,...block('first','local_file_read',args,first),...block('second','local_file_read',args,second)],compact=compactLocalWorkMessages(messages,{maxChars:10000,archiveReference:archive});
  assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.archivedRecoveries,2);assert.equal(compact.diagnostics.duplicateReadsRemoved,0);assert.equal(values(compact.messages).length,2);assert.ok(values(compact.messages).every(value=>value.success===false&&value.automaticRecovery.result.archivedLocalRecovery));assert.deepEqual(compact.messages.filter(message=>message.role==='tool').map(message=>message.tool_call_id),['first','second']);paired(compact.messages);
});

test('no durable checkpoint or insufficient remaining budget leaves the original request intact',()=>{
  const messages=[...goals,...block('failure','local_file_read',args,failedWithRecovery())];
  for(const archiveReference of [undefined,'',' '.repeat(3),'x'.repeat(2049)]){const compact=compactLocalWorkMessages(messages,{maxChars:5000,archiveReference});assert.equal(compact.resolved,false);assert.equal(compact.messages,messages);assert.equal(compact.changed,false);}
  const compact=compactLocalWorkMessages(messages,{maxChars:100,archiveReference:archive});assert.equal(compact.resolved,false);assert.equal(compact.reason,'protected_context_exceeds_budget');assert.equal(compact.messages,messages);
  assert.deepEqual(compactLocalWorkMessages(messages,{archiveReference:archive}).messages,messages,'No budget pressure means no archival rewrite.');
});

test('failed helpers, generic errors, images and source-bearing results are never reduced to metadata receipts',()=>{
  const cases=[failedWithRecovery({...largeInventory(),success:false,error:'Precise diagnostic failure '+('e'.repeat(20000))}),failedWithRecovery({...largeInventory(),content:'actual source '.repeat(3000)}),failedWithRecovery({...largeInventory(),entries:[{name:'metadata',content:'source '.repeat(10000)}]}),{...failedWithRecovery(),code:'EACCES'}];
  for(const value of cases){const messages=[...goals,...block('failure','local_file_read',args,value)],compact=compactLocalWorkMessages(messages,{maxChars:1000,archiveReference:archive,retainLatestReads:0});assert.equal(compact.resolved,false);assert.equal(compact.messages,messages);assert.equal(compact.diagnostics.archivedRecoveries,0);}
  const messages=[...goals,...block('failure','local_file_read',args,failedWithRecovery())];messages.at(-1).images=['synthetic-image'];assert.equal(compactLocalWorkMessages(messages,{maxChars:1000,archiveReference:archive}).messages,messages);
});

test('write calls, source arguments, write receipts and mixed-call ordering remain exact',()=>{
  const original=failedWithRecovery(),writeArgs={id,file:'program.py',content:'complete source text\n'.repeat(30),expectedSha256:'abc'},writeResult={success:true,written:true,sha256:'def',bytes:600};
  const callA={id:'read',type:'function',function:{name:'local_file_read',arguments:args}},callB={id:'write',type:'function',function:{name:'local_file_write',arguments:writeArgs}};
  const messages=[...goals,{role:'assistant',content:'',tool_calls:[callA,callB]},{role:'tool',tool_name:'local_file_read',tool_call_id:'read',content:JSON.stringify(original)},{role:'tool',tool_name:'local_file_write',tool_call_id:'write',content:JSON.stringify(writeResult)}];
  const compact=compactLocalWorkMessages(messages,{maxChars:8000,archiveReference:archive});assert.equal(compact.resolved,true);assert.deepEqual(compact.messages[2].tool_calls,[callA,callB]);assert.deepEqual(compact.messages.at(-1),messages.at(-1));paired(compact.messages);
});

test('app-generated role context archives inventories while retaining exact header, observation identity and failures',async()=>{
  const message=await generatedContext(),before=contextData(message),compact=compactLocalRecoveryContextMessage(message,{archiveReference:archive,messageIndex:2});assert.ok(compact);assert.equal(compact.archived,1);const after=contextData(compact.message);
  assert.equal(compact.message.content.split('\nDATA:\n')[0],message.content.split('\nDATA:\n')[0]);assert.deepEqual({...after,observations:undefined},{...before,observations:undefined});assert.equal(after.observations.length,before.observations.length);
  assert.deepEqual({...after.observations[0],result:undefined},{...before.observations[0],result:undefined});assert.equal(after.observations[0].result.resultSha256,hash(JSON.stringify(before.observations[0].result)));assert.equal(after.observations[0].result.messageIndex,2);assert.equal(after.observations[0].result.resultPath,'observations[0].result');assert.equal(after.observations[0].result.fileVersion,'version-1');assert.equal(after.observations[0].result.observationEntriesOmitted,200);assert.equal(after.observations[0].result.entries,undefined);
  const integrated=compactLocalWorkMessages([...goals,message],{maxChars:4000,archiveReference:archive});assert.equal(integrated.resolved,true);assert.equal(integrated.diagnostics.archivedRecoveryContexts,1);assert.deepEqual(integrated.messages.slice(0,2),goals);
});

test('generated context preserves unsuccessful helper diagnostics and never matches ordinary instructions',async()=>{
  const message=await generatedContext(),malformed=[];
  malformed.push({...message,role:'user'},{...message,content:'User policy: '+message.content},{...message,content:message.content+'\nAdditional instruction'},{...message,content:message.content.replace('DATA:','DRAFT:')});
  for(const mutate of [data=>{data.schema=99;},data=>{data.customInstruction='Keep this user instruction';},data=>{data.observations[0].extra='Instruction';},data=>{data.observations[0].nextTool.name='python_run';},data=>{data.observations[0].nextTool.arguments.id='another';},data=>{data.observations[0].result.content='Unapproved source';}]){const data=contextData(message);mutate(data);malformed.push({...message,content:message.content.split('\nDATA:\n')[0]+'\nDATA:\n'+JSON.stringify(data)});}
  for(const value of malformed)assert.equal(compactLocalRecoveryContextMessage(value,{archiveReference:archive}),null);
  const failed=await generatedContext({success:false,recoverable:true,status:'needs_setup',error:'Python missing '+('diagnostic '.repeat(2000))});assert.equal(compactLocalRecoveryContextMessage(failed,{archiveReference:archive}),null);
});

test('archived context and nested recovery receipts are idempotent and hashes continue pointing at the first saved evidence',async()=>{
  const context=await generatedContext(),messages=[...goals,context,...block('failure','local_file_read',args,failedWithRecovery())],first=compactLocalWorkMessages(messages,{maxChars:8000,archiveReference:archive});assert.equal(first.resolved,true);assert.equal(first.diagnostics.archivedRecoveries,1);assert.equal(first.diagnostics.archivedRecoveryContexts,1);
  const second=compactLocalWorkMessages(first.messages,{maxChars:8000,archiveReference:'new-checkpoint.json'});assert.equal(second.resolved,true);assert.deepEqual(second.messages,first.messages);assert.equal(second.diagnostics.archivedRecoveries,0);assert.equal(second.diagnostics.archivedRecoveryContexts,0);paired(second.messages);
  assert.equal(compactLocalRecoveryContextMessage(first.messages[2],{archiveReference:'new-checkpoint.json'}),null);
});

test('existing successful-read dedup remains exact and never merges a recovered failure with a successful read',()=>{
  const read={success:true,selectionId:id,content:'Synthetic text',sha256:'text-version'},messages=[...goals,...block('read-a','local_file_read',{id,file:'text.txt'},read),...block('failure','local_file_read',args,failedWithRecovery()),...block('read-b','local_file_read',{id,file:'text.txt'},read)];
  const compact=compactLocalWorkMessages(messages,{maxChars:6000,archiveReference:archive});assert.equal(compact.resolved,true);assert.equal(compact.diagnostics.duplicateReadsRemoved,1);assert.equal(values(compact.messages).filter(value=>value.success===false).length,1);assert.equal(values(compact.messages).filter(value=>value.content==='Synthetic text').length,1);paired(compact.messages);
});
