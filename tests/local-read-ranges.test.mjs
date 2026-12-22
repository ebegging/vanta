import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,lstat,rm} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalEditController,LOCAL_EDIT_TOOLS} from '../tools/local-edit-controller.mjs';

const parent=path.join(os.tmpdir(),'vanta-local-read-ranges');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
 await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'case-')),home=path.join(base,'vanta'),originals=path.join(base,'originals');await mkdir(home);await mkdir(originals);
 t.after(async()=>{assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.ok(path.basename(base).startsWith('case-'));assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:50});});
 const registry=createLocalFiles({home}),controller=createLocalEditController({localFiles:async()=>registry});
 async function select(name,content){const file=path.join(originals,name);await writeFile(file,content);const {items:[item]}=await registry.select([file]);return {file,item};}
 return {base,home,originals,registry,controller,select};
}
const call=(name,args)=>({function:{name,arguments:args}});

test('selected originals return complete UTF-8 files above one megabyte with full-file hashes and no duplicate copy',async t=>{
 const f=await fixture(t),content=('A long original line with Unicode α 三 😺 '+ 'z'.repeat(160)+'\r\n').repeat(7000)+'EXACT ORIGINAL TAIL 😺\n',bytes=Buffer.from(content);
 assert.ok(bytes.length>1_000_000);const {file,item}=await f.select('large-original.txt',bytes),result=await f.registry.read(item.id);
 assert.equal(result.content,content);assert.equal(result.bytes,bytes.length);assert.equal(result.returnedBytes,bytes.length);assert.equal(result.sha256,digest(bytes));assert.equal(result.fullFileSha256,digest(bytes));assert.equal(result.totalLines,7001);assert.equal(result.complete,true);assert.equal(result.truncated,false);assert.equal(result.hasMore,false);assert.equal(result.nextStart,null);assert.equal(Object.hasOwn(result,'range'),false);
 assert.deepEqual(await readFile(file),bytes);assert.deepEqual(await readdir(f.originals),['large-original.txt']);assert.equal(await lstat(path.join(f.home,'projects')).catch(()=>null),null);
});

test('explicit line ranges return more than 100 full lines and 12 KB without hidden cuts',async t=>{
 const f=await fixture(t),lines=Array.from({length:301},(_,i)=>`${i+1}: α三😺 ${'content '.repeat(55)}${i===300?'':'\r\n'}`),original=lines.join(''),{file,item}=await f.select('wide-lines.txt',original);
 const result=await f.registry.read(item.id,'',{start:5,count:240});assert.ok(result.content.length>12_000);assert.equal(result.content,lines.slice(4,244).join(''));
 assert.deepEqual(result.range,{start:5,count:240,end:244,totalLines:301,complete:false,hasMore:true,nextStart:245});assert.equal(result.hasMore,true);assert.equal(result.nextStart,245);assert.equal(result.complete,false);assert.equal(result.truncated,false);assert.equal(result.sha256,digest(Buffer.from(original)));assert.equal(result.returnedBytes,Buffer.byteLength(result.content));assert.equal(await readFile(file,'utf8'),original);
 const remainder=await f.registry.read(item.id,'',{start:245});assert.equal(remainder.content,lines.slice(244).join(''));assert.equal(remainder.range.hasMore,false);assert.equal(remainder.range.nextStart,null);assert.equal(remainder.range.complete,false);
 const all=await f.registry.read(item.id,'',{start:1,count:10000});assert.equal(all.content,original);assert.equal(all.range.count,301);assert.equal(all.range.complete,true);assert.equal(all.range.end,301);
});

test('range continuation reconstructs Unicode, CRLF, blank lines and trailing newlines exactly',async t=>{
 const f=await fixture(t);
 for(const [index,content]of ['', '\n', 'one', 'one\n', 'α😺\r\n\r\n三\nlast line', 'a\n\nb\n', '\uFEFFfirst α\r\nsecond 😺\n'].entries()){
  const {file,item}=await f.select(`line-ending-${index}.txt`,content),full=await f.registry.read(item.id);let start=1,reconstructed='',reads=0;
  for(;;){const part=await f.registry.read(item.id,'',{start,count:2});reconstructed+=part.content;reads++;assert.equal(part.sha256,full.sha256);assert.equal(part.range.totalLines,full.totalLines);assert.equal(part.truncated,false);if(!part.range.hasMore){assert.equal(part.range.nextStart,null);break;}assert.ok(part.range.nextStart>start);start=part.range.nextStart;assert.ok(reads<10);}
  assert.equal(reconstructed,full.content);assert.equal(full.sha256,digest(Buffer.from(content)));assert.equal(await readFile(file,'utf8'),content);
 }
});

test('past-EOF reads are explicit empty ranges and terminal newlines do not create phantom lines',async t=>{
 const f=await fixture(t),{item}=await f.select('one-line.txt','one\r\n'),result=await f.registry.read(item.id,'',{start:2,count:50});
 assert.equal(result.content,'');assert.equal(result.returnedBytes,0);assert.equal(result.bytes,5);assert.deepEqual(result.range,{start:2,count:0,end:null,totalLines:1,complete:false,hasMore:false,nextStart:null});
 const {item:empty}=await f.select('empty.txt',''),emptyRange=await f.registry.read(empty.id,'',{start:1,count:1});assert.equal(emptyRange.content,'');assert.equal(emptyRange.range.totalLines,0);assert.equal(emptyRange.range.complete,true);assert.equal(emptyRange.range.end,null);
});

test('range options validate line coordinates without weakening binary or original-file scope checks',async t=>{
 const f=await fixture(t),{item}=await f.select('ordinary.txt','One\nTwo\n');
 for(const value of [0,-1,1.5,Number.NaN,Number.POSITIVE_INFINITY,'2',null,Number.MAX_SAFE_INTEGER+1])for(const key of ['start','count'])await assert.rejects(f.registry.read(item.id,'',{[key]:value}),/positive integer/);
 for(const options of [null,[],2])await assert.rejects(f.registry.read(item.id,'',options),/options must be an object/);
 await assert.rejects(f.registry.read(item.id,'another.txt',{start:1,count:1}),/only the chosen original/);
 const binary=Buffer.from([65,0,66,0]),{file,item:binaryItem}=await f.select('binary.dat',binary);await assert.rejects(f.registry.read(binaryItem.id,'',{start:1,count:1}),/binary or UTF-16/);assert.deepEqual(await readFile(file),binary);
 const {item:invalid}=await f.select('invalid-utf8.txt',Buffer.from([0x61,0xff,0x0a]));await assert.rejects(f.registry.read(invalid.id,'',{start:1,count:1}),/not valid UTF-8/);
});

test('controller advertises unbounded optional ranges while edit and patch internals still read the whole original',async t=>{
 const f=await fixture(t),lines=Array.from({length:260},(_,i)=>`Line ${i+1}: preserve me.\n`),original=lines.join(''),{file,item}=await f.select('controlled.txt',original),options={ids:[item.id],readOnly:false};
 const schema=LOCAL_EDIT_TOOLS.find(tool=>tool.function.name==='local_file_read').function.parameters.properties;assert.equal(schema.start.minimum,1);assert.equal(schema.count.minimum,1);assert.equal(schema.count.maximum,undefined);
 const selected=await f.controller.execute(call('local_file_read',{id:item.id,start:2,count:240}),options);assert.equal(selected.exists,true);assert.equal(selected.content,lines.slice(1,241).join(''));assert.equal(selected.complete,false);assert.equal(selected.sha256,digest(Buffer.from(original)));
 const unchanged=await f.controller.execute(call('local_file_write',{id:item.id,start:2,count:1,content:original,expectedSha256:selected.sha256}),options);assert.equal(unchanged.noOp,true);assert.equal(unchanged.written,false);
 const patched=await f.controller.execute(call('local_file_patch',{id:item.id,start:1,count:1,search:'Line 260: preserve me.',replacement:'Line 260: corrected.',expectedSha256:selected.sha256}),options);assert.equal(patched.success,true);assert.equal(patched.patched,true);assert.equal(await readFile(file,'utf8'),original.replace('Line 260: preserve me.','Line 260: corrected.'));
 const latest=await f.controller.execute(call('local_file_read',{id:item.id}),options);assert.equal(latest.complete,true);assert.equal(latest.content,await readFile(file,'utf8'));assert.deepEqual(await readdir(f.originals),['controlled.txt']);
});
