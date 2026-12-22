import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rename,rm,lstat,symlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalFileInspector} from '../tools/local-file-inspector.mjs';

const run=promisify(execFile),digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const python=args=>process.env.VANTA_PYTHON?[process.env.VANTA_PYTHON,args]:process.platform==='win32'?['py.exe',['-3',...args]]:['python3',args];
const emptyZip=Buffer.from('504b0506000000000000000000000000000000000000','hex');
async function fixture(t,options={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'vanta-file-inspect-')),originals=path.join(root,'originals'),home=path.join(root,'app');await mkdir(originals);
 const registry=createLocalFiles({home}),folder=(await registry.select([originals])).items[0],inspector=createLocalFileInspector({localFiles:async()=>registry,pythonCommand:python,...options});
 t.after(async()=>{assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-file-inspect-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:50});});
 return {root,originals,registry,folder,inspector};
}
async function sampleZip(full){
 const script=`import json,sys,zipfile,struct
p=sys.argv[1]
with zipfile.ZipFile(p,'w',compression=zipfile.ZIP_DEFLATED) as z:
 for name,data in [('AndroidManifest.xml',b'fake manifest fixture'),('classes.dex',b'fake dex fixture'),('assets/a.txt',b'fixture A'),('assets/b.txt',b'fixture B'),('../escape.txt',b'must never extract')]: z.writestr(name,data)
raw=bytearray(open(p,'rb').read()); at=raw.find(b'PK\\x01\\x02'); flags=struct.unpack_from('<H',raw,at+8)[0]; struct.pack_into('<H',raw,at+8,flags|1); open(p,'wb').write(raw)
`;
 const [cmd,args]=python(['-I','-c',script,full]);await run(cmd,args,{windowsHide:true,timeout:15000});
}

test('signature inspection classifies metadata without exposing sample bytes or trusting an APK suffix',async t=>{
 const f=await fixture(t);
 const samples=[['base.apk',Buffer.from('504b03040000','hex'),'zip',false,true],['empty.apk',emptyZip,'zip',false,true],['fake.apk',Buffer.from('ordinary text'),'text',true,false],['wide.txt',Buffer.from('fffe61006200','hex'),'text',false,false],['report.pdf',Buffer.from('%PDF-1.7 fixture'),'pdf',false,false],['unknown.bin',Buffer.from([1,0,2]),'binary',false,false]];
 for(const [name,bytes,format,textCompatible,archiveCandidate] of samples){await writeFile(path.join(f.originals,name),bytes);const result=await f.inspector.inspect(f.folder.id,name);assert.equal(result.success,true);assert.equal(result.format,format);assert.equal(result.textCompatible,textCompatible);assert.equal(result.archiveCandidate,archiveCandidate);assert.equal(result.bytes,bytes.length);assert.equal(result.content,undefined);assert.equal(result.sha256,undefined);assert.ok(result.fileVersion);assert.equal(await readFile(path.join(f.originals,name)).then(digest),digest(bytes));}
 assert.equal((await f.inspector.inspect(f.folder.id,'wide.txt')).encoding,'utf-16le');
 assert.equal((await f.inspector.inspect(f.folder.id,'base.apk')).packageVerified,false);
});

test('text classification reports a bounded header sample and does not claim whole-file validation',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'long.txt');await writeFile(full,Buffer.concat([Buffer.alloc(65535,65),Buffer.from('€'),Buffer.from([255])]));
 const result=await f.inspector.inspect(f.folder.id,'long.txt');assert.equal(result.textCompatible,true);assert.equal(result.headerSampleBytes,65536);assert.equal(result.completeFileSample,false);assert.equal(result.classificationScope,'header_sample');assert.match(result.message,/does not validate the rest/);
});

test('real Python helper inventories ZIP/APK metadata with pagination and never extracts members',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'base.apk');await sampleZip(full);const before=digest(await readFile(full)),beforeNames=await readdir(f.originals);
 const first=await f.inspector.archive(f.folder.id,'base.apk',{prefix:'assets/',offset:0,limit:1});
 assert.equal(first.success,true,JSON.stringify(first));assert.equal(first.totalEntries,5);assert.equal(first.matchedEntries,2);assert.equal(first.hasMore,true);assert.equal(first.nextOffset,1);assert.equal(first.entries[0].name,'assets/a.txt');assert.equal(first.entries[0].bytes,9);assert.equal(first.packageMarkers.androidManifest,true);assert.equal(first.packageVerified,false);assert.equal(first.encryptedEntries,1);assert.equal(first.memberPayloadsOpened,false);assert.equal(first.memberPayloadsDecoded,false);
 const next=await f.inspector.archive(f.folder.id,'base.apk',{prefix:'assets/',offset:first.nextOffset,limit:1});assert.equal(next.entries[0].name,'assets/b.txt');assert.equal(next.hasMore,false);assert.equal(next.nextOffset,null);
 const all=await f.inspector.archive(f.folder.id,'base.apk');assert.equal(all.entries.find(entry=>entry.name==='../escape.txt')?.kind,'file');assert.equal(all.extracted,false);assert.equal(await lstat(path.join(f.root,'escape.txt')).catch(()=>null),null);assert.deepEqual(await readdir(f.originals),beforeNames);assert.equal(digest(await readFile(full)),before);
});

test('empty ZIP inventory succeeds while corrupt archives preserve an explicit failure',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'empty.apk'),emptyZip);await writeFile(path.join(f.originals,'corrupt.apk'),Buffer.from('504b030400','hex'));
 const empty=await f.inspector.archive(f.folder.id,'empty.apk');assert.equal(empty.success,true,JSON.stringify(empty));assert.deepEqual(empty.entries,[]);assert.equal(empty.totalEntries,0);assert.equal(empty.format,'zip');assert.equal(empty.packageMarkers.androidManifest,false);
 const corrupt=await f.inspector.archive(f.folder.id,'corrupt.apk');assert.equal(corrupt.success,false);assert.equal(corrupt.code,'LOCAL_ARCHIVE_INVALID');assert.equal(corrupt.entries,undefined);
});

test('missing Python and cancelled operations produce precise outcomes without extracting',async t=>{
 const f=await fixture(t,{pythonCommand:args=>[path.join(os.tmpdir(),'no-such-vanta-python.exe'),args]});await writeFile(path.join(f.originals,'empty.zip'),emptyZip);
 const unavailable=await f.inspector.archive(f.folder.id,'empty.zip');assert.equal(unavailable.success,false);assert.equal(unavailable.status,'needs_setup');assert.equal(unavailable.code,'LOCAL_ARCHIVE_PYTHON_MISSING');
 const controller=new AbortController();controller.abort();await assert.rejects(f.inspector.inspect(f.folder.id,'empty.zip',{signal:controller.signal}),{name:'AbortError'});await assert.rejects(f.inspector.archive(f.folder.id,'empty.zip',{signal:controller.signal}),{name:'AbortError'});
});

test('selected-original boundaries, missing files and replacement identities remain enforced',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'empty.zip'),emptyZip);
 await assert.rejects(f.inspector.inspect('not-registered','empty.zip'),/Choose this original/);
 await assert.rejects(f.inspector.inspect(f.folder.id,'../outside.zip'),/relative path must stay/);
 await assert.rejects(f.inspector.inspect(f.folder.id,'missing.zip'),error=>error.status===404);
 const outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'outside.zip'),emptyZip);await symlink(outside,path.join(f.originals,'jump'),process.platform==='win32'?'junction':'dir');await assert.rejects(f.inspector.archive(f.folder.id,'jump/outside.zip'),/link leaves/);
 const selected=(await f.registry.select([path.join(f.originals,'empty.zip')])).items[0];await rename(selected.path,selected.path+'.saved');await writeFile(selected.path,emptyZip);await assert.rejects(f.inspector.inspect(selected.id),/changed identity/);
});

test('a file changed during helper execution cannot return stale successful inventory',async t=>{
 let full;const f=await fixture(t,{runImpl:async()=>{await writeFile(full,Buffer.concat([emptyZip,Buffer.from('changed')]));return {stdout:JSON.stringify({success:true,entries:[],totalEntries:0,matchedEntries:0,hasMore:false})};}});full=path.join(f.originals,'changed.zip');await writeFile(full,emptyZip);
 await assert.rejects(f.inspector.archive(f.folder.id,'changed.zip'),error=>error.code==='LOCAL_INSPECTION_CHANGED');
});

test('pagination arguments are validated before starting a helper',async t=>{
 const f=await fixture(t,{runImpl:async()=>{throw Error('Must not run');}});await writeFile(path.join(f.originals,'empty.zip'),emptyZip);
 for(const args of [{offset:-1},{offset:0.1},{limit:0},{limit:1001},{prefix:'bad\0name'}])await assert.rejects(f.inspector.archive(f.folder.id,'empty.zip',args),error=>error.code==='LOCAL_ARCHIVE_INPUT');
});

async function lookupZip(full){
 const script=`import sys,zipfile,warnings
warnings.simplefilter('ignore',UserWarning)
with zipfile.ZipFile(sys.argv[1],'w',compression=zipfile.ZIP_DEFLATED) as z:
 for name in ['assets/config.json','assets/config.json.backup','assets/Config.json','assets/','duplicate.txt','duplicate.txt','duplicate.txt','../outside.txt']:
  z.writestr(name,b'PAYLOAD_MUST_NOT_APPEAR_IN_METADATA')
`;
 const [cmd,args]=python(['-I','-c',script,full]);await run(cmd,args,{windowsHide:true,timeout:15000});
}

test('exact archive lookup distinguishes full names, case, prefix matches and absent virtual entries',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'lookup.apk');await lookupZip(full);const before=digest(await readFile(full));
 for(const [entry,count,kind] of [['assets/config.json',1,'archive_entry'],['assets/Config.json',1,'archive_entry'],['assets/config',0,'missing_archive_entry'],['assets/CONFIG.json',0,'missing_archive_entry'],['assets/',1,'archive_entry'],['absent.json',0,'missing_archive_entry']]){
  const result=await f.inspector.archiveFind(f.folder.id,'lookup.apk',{entry});
  assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.status,'inspected');assert.equal(result.entry,entry);assert.equal(result.locationKind,kind);assert.equal(result.exists,count>0);assert.equal(result.unique,count===1);assert.equal(result.matchedEntries,count);assert.equal(result.entries.length,count);assert.equal(result.totalEntries,8);
  assert.equal(result.metadataOnly,true);assert.equal(result.inventoryOnly,true);assert.equal(result.memberPayloadsOpened,false);assert.equal(result.memberPayloadsDecoded,false);assert.equal(result.extracted,false);assert.ok(result.fileVersion);assert.equal(result.content,undefined);
  assert.deepEqual(result.archiveReference,{selectionId:f.folder.id,file:'lookup.apk',entry,filesystemPath:null});
  if(count)assert.deepEqual(result.entries[0].archiveReference,result.archiveReference);
  assert.doesNotMatch(JSON.stringify(result),/PAYLOAD_MUST_NOT_APPEAR/);
 }
 const prefix=await f.inspector.archive(f.folder.id,'lookup.apk',{prefix:'assets/config'});assert.equal(prefix.matchedEntries,2);
 for(const entry of prefix.entries)assert.deepEqual(entry.archiveReference,{selectionId:f.folder.id,file:'lookup.apk',entry:entry.name,filesystemPath:null});
 assert.equal(digest(await readFile(full)),before);assert.deepEqual(await readdir(f.originals),['lookup.apk']);
});

test('duplicate exact names are ambiguous metadata with a complete match count and no chosen member',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'lookup.zip');await lookupZip(full);
 const result=await f.inspector.archiveFind(f.folder.id,'lookup.zip',{entry:'duplicate.txt'});
 assert.equal(result.success,true);assert.equal(result.status,'inspected');assert.equal(result.exists,true);assert.equal(result.unique,false);assert.equal(result.locationKind,'ambiguous_archive_entry');assert.equal(result.code,'LOCAL_ARCHIVE_ENTRY_AMBIGUOUS');assert.equal(result.matchedEntries,3);assert.equal(result.entries.length,2);assert.equal(result.hasMore,true);assert.equal(result.nextOffset,2);assert.ok(result.entries.every(item=>item.name==='duplicate.txt'&&item.bytes===Buffer.byteLength('PAYLOAD_MUST_NOT_APPEAR_IN_METADATA')));assert.notEqual(result.entries[0].headerOffset,result.entries[1].headerOffset);assert.match(result.message,/no member was chosen/);
 assert.equal(result.memberPayloadsOpened,false);assert.equal(result.memberPayloadsDecoded,false);assert.equal(result.extracted,false);assert.equal(result.content,undefined);
});

test('literal traversal-shaped member names remain virtual metadata and never become disk paths',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'lookup.zip');await lookupZip(full);const before=digest(await readFile(full));
 const result=await f.inspector.archiveFind(f.folder.id,'lookup.zip',{entry:'../outside.txt'});
 assert.equal(result.exists,true);assert.equal(result.unique,true);assert.equal(result.path,full);assert.equal(result.archiveReference.filesystemPath,null);assert.equal(result.archiveReference.entry,'../outside.txt');assert.equal(await lstat(path.join(f.root,'outside.txt')).catch(()=>null),null);assert.equal(digest(await readFile(full)),before);
 const selected=(await f.registry.select([full])).items[0],single=await f.inspector.archiveFind(selected.id,undefined,{entry:'assets/config.json'});assert.equal(single.archiveReference.file,'lookup.zip');assert.equal(single.selectionId,selected.id);
});

test('exact lookup validates literal names and does not advertise truncated names as usable references',async t=>{
 const f=await fixture(t,{runImpl:async()=>assert.fail('Invalid arguments must not launch a helper')});
 for(const entry of [undefined,null,17,'','bad\0name','bad\nname','bad\x7fname','x'.repeat(2049)])await assert.rejects(f.inspector.archiveFind(f.folder.id,'empty.zip',{entry}),error=>error.code==='LOCAL_ARCHIVE_INPUT');
 const normal=await fixture(t),full=path.join(normal.originals,'long.zip'),script="import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],'w') as z: z.writestr('x'*2049,b'fixture')";
 const [cmd,args]=python(['-I','-c',script,full]);await run(cmd,args,{windowsHide:true,timeout:15000});
 const result=await normal.inspector.archive(normal.folder.id,'long.zip');assert.equal(result.entries[0].nameTruncated,true);assert.equal(result.entries[0].archiveReference,undefined);
});

test('exact lookup keeps missing-runtime, invalid-archive and cancellation failures explicit',async t=>{
 const missing=await fixture(t,{pythonCommand:args=>[path.join(os.tmpdir(),'no-such-vanta-python.exe'),args]});await writeFile(path.join(missing.originals,'empty.zip'),emptyZip);
 const setup=await missing.inspector.archiveFind(missing.folder.id,'empty.zip',{entry:'assets/config.json'});assert.equal(setup.success,false);assert.equal(setup.status,'needs_setup');assert.equal(setup.code,'LOCAL_ARCHIVE_PYTHON_MISSING');assert.equal(setup.archiveReference,undefined);
 const f=await fixture(t);await writeFile(path.join(f.originals,'corrupt.zip'),Buffer.from('504b030400','hex'));
 const corrupt=await f.inspector.archiveFind(f.folder.id,'corrupt.zip',{entry:'x'});assert.equal(corrupt.success,false);assert.equal(corrupt.code,'LOCAL_ARCHIVE_INVALID');assert.equal(corrupt.exists,undefined);
 const controller=new AbortController();controller.abort();await assert.rejects(f.inspector.archiveFind(f.folder.id,'corrupt.zip',{entry:'x',signal:controller.signal}),{name:'AbortError'});
});

test('exact lookup refuses a changed archive identity and incomplete helper evidence',async t=>{
 let full;const f=await fixture(t,{runImpl:async()=>{await writeFile(full,Buffer.concat([emptyZip,Buffer.from('changed')]));return {stdout:JSON.stringify({success:false,code:'fixture-error'})};}});full=path.join(f.originals,'changed.zip');await writeFile(full,emptyZip);
 await assert.rejects(f.inspector.archiveFind(f.folder.id,'changed.zip',{entry:'x'}),error=>error.code==='LOCAL_INSPECTION_CHANGED');
 const bad=await fixture(t,{runImpl:async()=>({stdout:JSON.stringify({success:true,entries:[],totalEntries:1,matchedEntries:1,hasMore:false})})});await writeFile(path.join(bad.originals,'empty.zip'),emptyZip);
 const result=await bad.inspector.archiveFind(bad.folder.id,'empty.zip',{entry:'x'});assert.equal(result.success,false);assert.equal(result.code,'LOCAL_ARCHIVE_PROTOCOL');assert.equal(result.exists,undefined);assert.equal(result.archiveReference,undefined);
});

// These fixtures are generated independently of Python's ZIP reader. Large
// inventories must stream the directory, not merely raise the old allocation cap.
async function streamingZipFixture(full,{count=200003,sparse=false}={}){
 const script=`import ctypes,hashlib,json,os,struct,sys,zlib
p=sys.argv[1]; count=int(sys.argv[2]); sparse=sys.argv[3]=='true'
payload=b'PAYLOAD_MUST_NOT_BE_READ'
def name(i):
 return b'target/note.txt' if i in (0,count-1) else ('large/%06d-'%i+'x'*150+'.txt').encode('ascii')
def local(n):
 return struct.pack('<4s5H3I2H',b'PK\\x03\\x04',45,0,0,0,0,zlib.crc32(payload),len(payload),len(payload),len(n),0)+n+payload
with open(p,'w+b') as f:
 if sparse:
  if os.name=='nt':
   import msvcrt
   kernel=ctypes.WinDLL('kernel32',use_last_error=True)
   call=kernel.DeviceIoControl; call.argtypes=[ctypes.c_void_p,ctypes.c_ulong,ctypes.c_void_p,ctypes.c_ulong,ctypes.c_void_p,ctypes.c_ulong,ctypes.POINTER(ctypes.c_ulong),ctypes.c_void_p];call.restype=ctypes.c_int
   returned=ctypes.c_ulong()
   if not call(msvcrt.get_osfhandle(f.fileno()),0x900c4,None,0,None,0,ctypes.byref(returned),None): raise ctypes.WinError(ctypes.get_last_error())
  f.seek((1<<32)+4096)
 start=f.tell()
 for i in range(count): f.write(local(name(i)))
 directory=f.tell(); offset=start
 for i in range(count):
  n=name(i); extra=struct.pack('<HHQ',1,8,offset) if offset>=0xffffffff else b''
  f.write(struct.pack('<4s6H3I5H2I',b'PK\\x01\\x02',45,45,0,0,0,0,zlib.crc32(payload),len(payload),len(payload),len(n),len(extra),0,0,0,0,0xffffffff if extra else offset)+n+extra)
  offset+=len(local(n))
 end=f.tell(); directory_size=end-directory
 f.write(struct.pack('<4sQ2H2I4Q',b'PK\\x06\\x06',44,45,45,0,0,count,count,directory_size,directory))
 f.write(struct.pack('<4sIQI',b'PK\\x06\\x07',0,end,1))
 f.write(struct.pack('<4s4H2IH',b'PK\\x05\\x06',0,0,0xffff,0xffff,0xffffffff,0xffffffff,0))
s=os.stat(p)
print(json.dumps(dict(count=count,directory=directory,metadataBytes=directory_size,firstOffset=start,size=s.st_size,mtimeNs=str(s.st_mtime_ns))))
`;
 const [cmd,args]=python(['-I','-c',script,full,String(count),String(sparse)]);
 const result=await run(cmd,args,{windowsHide:true,timeout:30000});return JSON.parse(result.stdout);
}
async function streamingHash(filename){const hash=createHash('sha256');for await(const chunk of createReadStream(filename))hash.update(chunk);return hash.digest('hex');}

test('ZIP64 inventories larger than both former caps stream pages with bounded memory and no payload reads',{timeout:120000},async t=>{
 const f=await fixture(t),full=path.join(f.originals,'large.zip'),layout=await streamingZipFixture(full);
 assert.ok(layout.count>200000);assert.ok(layout.metadataBytes>32*1024*1024);const before=await streamingHash(full);
 const page=await f.inspector.archive(f.folder.id,'large.zip',{offset:layout.count-2,limit:2});
 assert.equal(page.success,true,JSON.stringify(page));assert.equal(page.totalEntries,layout.count);assert.equal(page.matchedEntries,layout.count);assert.equal(page.entries.length,2);assert.equal(page.entries[1].name,'target/note.txt');assert.equal(page.hasMore,false);assert.equal(page.nextOffset,null);
 const first=await f.inspector.archive(f.folder.id,'large.zip',{prefix:'target/',limit:1});
 assert.equal(first.success,true,JSON.stringify(first));assert.equal(first.matchedEntries,2);assert.equal(first.hasMore,true);assert.equal(first.nextOffset,1);
 const last=await f.inspector.archive(f.folder.id,'large.zip',{prefix:'target/',offset:first.nextOffset,limit:1});
 assert.equal(last.success,true,JSON.stringify(last));assert.equal(last.entries.length,1);assert.equal(last.hasMore,false);assert.equal(last.nextOffset,null);assert.ok(last.entries[0].headerOffset>first.entries[0].headerOffset);
 const duplicate=await f.inspector.archiveFind(f.folder.id,'large.zip',{entry:'target/note.txt'});
 assert.equal(duplicate.success,true,JSON.stringify(duplicate));assert.equal(duplicate.matchedEntries,2);assert.equal(duplicate.unique,false);assert.equal(duplicate.locationKind,'ambiguous_archive_entry');
 for(const result of [page,first,last,duplicate]){assert.equal(result.memberPayloadsOpened,false);assert.equal(result.memberPayloadsDecoded,false);assert.equal(result.extracted,false);assert.doesNotMatch(JSON.stringify(result),/PAYLOAD_MUST_NOT_BE_READ/);}
 const worker=fileURLToPath(new URL('../tools/local-archive-inventory.py',import.meta.url));
 const probe=`import builtins,importlib.util,json,os,sys,tracemalloc
module_spec=importlib.util.spec_from_file_location('inventory_test',sys.argv[1]);m=importlib.util.module_from_spec(module_spec);module_spec.loader.exec_module(m)
p=sys.argv[2]; directory=int(sys.argv[3]); actual_open=builtins.open; largest=0; reads=0
class Guard:
 def __init__(self,f):self.f=f
 def __enter__(self):return self
 def __exit__(self,*args):return self.f.__exit__(*args)
 def __getattr__(self,name):return getattr(self.f,name)
 def read(self,count=-1):
  global largest,reads
  assert 0<=count<=256*1024,('Unbounded metadata allocation',count)
  assert self.f.tell()>=directory,('Attempted payload read',self.f.tell())
  largest=max(largest,count);reads+=1;return self.f.read(count)
 def readinto(self,*args):raise AssertionError('Unexpected raw read bypass')
def guarded_open(filename,*args,**kwargs):
 f=actual_open(filename,*args,**kwargs)
 return Guard(f) if os.path.abspath(filename)==os.path.abspath(p) else f
with actual_open(p,'rb') as f:s=os.fstat(f.fileno())
request=dict(path=p,expected=dict(ino=str(s.st_ino),size=str(s.st_size),mtimeNs=str(s.st_mtime_ns)),prefix='target/',offset=1,limit=1)
builtins.open=guarded_open
tracemalloc.start();result=m.inventory(request);current,peak=tracemalloc.get_traced_memory();tracemalloc.stop()
assert result['success'],result
assert result['totalEntries']==int(sys.argv[4]) and result['matchedEntries']==2 and len(result['entries'])==1,result
assert peak<12*1024*1024,('Directory retained in memory',peak)
print(json.dumps(dict(success=True,peakBytes=peak,largestRead=largest,reads=reads)))
`;
 const [cmd,args]=python(['-I','-c',probe,worker,full,String(layout.directory),String(layout.count)]);
 const observed=JSON.parse((await run(cmd,args,{windowsHide:true,timeout:60000,maxBuffer:1024*1024})).stdout);
 assert.equal(observed.success,true);assert.ok(observed.reads>0);assert.ok(observed.peakBytes<12*1024*1024);assert.ok(observed.largestRead<=256*1024);
 assert.equal(await streamingHash(full),before);assert.deepEqual(await readdir(f.originals),['large.zip']);
});

test('ZIP64 offsets beyond four GiB resolve precisely from a sparse original without payload extraction',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'offset.zip'),layout=await streamingZipFixture(full,{count:3,sparse:true});
 assert.ok(layout.firstOffset>0xffffffff);assert.ok(layout.directory>0xffffffff);
 const before=await lstat(full,{bigint:true}),result=await f.inspector.archive(f.folder.id,'offset.zip');
 assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.totalEntries,3);assert.equal(result.entries[0].headerOffset,layout.firstOffset);assert.ok(result.entries.every(x=>x.headerOffset>0xffffffff));assert.equal(result.extracted,false);assert.equal(result.memberPayloadsOpened,false);
 const after=await lstat(full,{bigint:true});assert.equal(after.size,before.size);assert.equal(after.mtimeNs,before.mtimeNs);assert.deepEqual(await readdir(f.originals),['offset.zip']);
});

function rawDirectoryZip(records,{zip64=false,comment=Buffer.alloc(0),disk=0,entries=records.length}={}){
 let offset=0;const locals=[],central=[];
 for(const record of records){
  const name=record.rawName||Buffer.from(record.name),extra=record.extra||Buffer.alloc(0),payload=Buffer.from('SECRET_FIXTURE_PAYLOAD'),flags=record.flags||0;
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(45,4);local.writeUInt16LE(flags,6);local.writeUInt32LE(payload.length,18);local.writeUInt32LE(payload.length,22);local.writeUInt16LE(name.length,26);
  locals.push(local,name,payload);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(45,4);c.writeUInt16LE(45,6);c.writeUInt16LE(flags,8);c.writeUInt32LE(record.compressedBytes??payload.length,20);c.writeUInt32LE(record.bytes??payload.length,24);c.writeUInt16LE(name.length,28);c.writeUInt16LE(extra.length,30);c.writeUInt16LE(record.disk??0,34);c.writeUInt32LE(record.offset??offset,42);
  central.push(c,name,extra);offset+=local.length+name.length+payload.length;
 }
 const data=Buffer.concat(locals),directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(disk,4);end.writeUInt16LE(disk,6);end.writeUInt16LE(zip64?0xffff:entries,8);end.writeUInt16LE(zip64?0xffff:entries,10);end.writeUInt32LE(zip64?0xffffffff:directory.length,12);end.writeUInt32LE(zip64?0xffffffff:data.length,16);end.writeUInt16LE(comment.length,20);
 const zip64Records=[];
 if(zip64){const z=Buffer.alloc(56),locator=Buffer.alloc(20);z.writeUInt32LE(0x06064b50);z.writeBigUInt64LE(44n,4);z.writeUInt16LE(45,12);z.writeUInt16LE(45,14);z.writeBigUInt64LE(BigInt(entries),24);z.writeBigUInt64LE(BigInt(entries),32);z.writeBigUInt64LE(BigInt(directory.length),40);z.writeBigUInt64LE(BigInt(data.length),48);locator.writeUInt32LE(0x07064b50);locator.writeBigUInt64LE(BigInt(data.length+directory.length),8);locator.writeUInt32LE(1,16);zip64Records.push(z,locator);}
 return {bytes:Buffer.concat([data,directory,...zip64Records,end,comment]),directory:data.length,directoryBytes:directory.length};
}

test('classic ZIP archives with exactly 65535 entries are accepted without requiring ZIP64 records',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'classic-limit.zip');
 const script=`import sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w',allowZip64=False) as z:
 for i in range(65535):z.writestr('%05d.txt'%i,b'')
`;
 const [cmd,args]=python(['-I','-c',script,full]);await run(cmd,args,{windowsHide:true,timeout:15000});
 const original=await readFile(full);assert.equal(original.readUInt32LE(original.length-22),0x06054b50);assert.equal(original.readUInt16LE(original.length-12),65535);assert.notEqual(original.readUInt32LE(original.length-42),0x07064b50);
 const result=await f.inspector.archive(f.folder.id,'classic-limit.zip',{offset:65534,limit:1});
 assert.equal(result.success,true,JSON.stringify(result));assert.equal(result.totalEntries,65535);assert.equal(result.matchedEntries,65535);assert.equal(result.entries.length,1);assert.equal(result.entries[0].name,'65534.txt');assert.equal(result.hasMore,false);assert.equal(result.nextOffset,null);assert.equal(result.memberPayloadsOpened,false);assert.equal(result.extracted,false);
 assert.equal(await streamingHash(full),digest(original));assert.deepEqual(await readdir(f.originals),['classic-limit.zip']);
});

test('classic and ZIP64 inventories account for prepended self-extractor bytes without opening member payloads',async t=>{
 const f=await fixture(t),prefix=Buffer.from('MZ_SYNTHETIC_PREFIX_NOT_EXECUTABLE');
 for(const zip64 of [false,true]){
  const name=zip64?'prefixed-zip64.zip':'prefixed-classic.zip',archive=rawDirectoryZip([{name:'first.txt'},{name:'last.txt'}],{zip64}),original=Buffer.concat([prefix,archive.bytes]);await writeFile(path.join(f.originals,name),original);
  const result=await f.inspector.archive(f.folder.id,name);
  assert.equal(result.success,true,`${name}: ${JSON.stringify(result)}`);assert.equal(result.totalEntries,2);assert.deepEqual(result.entries.map(x=>x.name),['first.txt','last.txt']);assert.equal(result.entries[0].headerOffset,prefix.length);assert.equal(result.entries[1].headerOffset,prefix.length+30+Buffer.byteLength('first.txt')+Buffer.byteLength('SECRET_FIXTURE_PAYLOAD'));assert.equal(result.memberPayloadsOpened,false);assert.equal(result.memberPayloadsDecoded,false);assert.equal(result.extracted,false);assert.doesNotMatch(JSON.stringify(result),/SECRET_FIXTURE_PAYLOAD/);assert.deepEqual(await readFile(path.join(f.originals,name)),original);
 }
 assert.deepEqual((await readdir(f.originals)).sort(),['prefixed-classic.zip','prefixed-zip64.zip']);
});

test('streamed directory validation rejects damage after the selected page instead of returning partial success',async t=>{
 const f=await fixture(t),records=[{name:'first.txt'},{name:'last.txt'}],archive=rawDirectoryZip(records),bad=Buffer.from(archive.bytes);
 bad.writeUInt32LE(0,archive.directory+46+Buffer.byteLength('first.txt'));await writeFile(path.join(f.originals,'late-corruption.zip'),bad);
 for(const request of [{limit:1},{prefix:'first.txt',limit:1}]){const result=await f.inspector.archive(f.folder.id,'late-corruption.zip',request);assert.equal(result.success,false);assert.equal(result.code,'LOCAL_ARCHIVE_INVALID');assert.equal(result.entries,undefined);}
 const exact=await f.inspector.archiveFind(f.folder.id,'late-corruption.zip',{entry:'first.txt'});assert.equal(exact.success,false);assert.equal(exact.exists,undefined);assert.equal(exact.entries,undefined);
 assert.deepEqual(await readFile(path.join(f.originals,'late-corruption.zip')),bad);
});

test('streamed ZIP metadata rejects incomplete ZIP64 fields, impossible lengths, count mismatches and spanned archives',async t=>{
 const f=await fixture(t),normal=rawDirectoryZip([{name:'one.txt'}]),zip64=rawDirectoryZip([{name:'one.txt'}],{zip64:true});
 const longName=Buffer.from(normal.bytes);longName.writeUInt16LE(65535,normal.directory+28);
 const missingLocator=Buffer.from(zip64.bytes);missingLocator.writeUInt32LE(0,missingLocator.length-42);
 const badLocator=Buffer.from(zip64.bytes);badLocator.writeBigUInt64LE(BigInt(badLocator.length+1024),badLocator.length-34);
 const corruptExtra=rawDirectoryZip([{name:'one.txt',extra:Buffer.from([1,0,8,0,1])}]).bytes;
 const cases=[['length.zip',longName],['locator.zip',missingLocator],['locator-offset.zip',badLocator],['missing-extra.zip',rawDirectoryZip([{name:'one.txt',bytes:0xffffffff}]).bytes],['short-extra.zip',corruptExtra],['count.zip',rawDirectoryZip([{name:'one.txt'}],{entries:2}).bytes],['disk.zip',rawDirectoryZip([{name:'one.txt'}],{disk:1}).bytes],['member-disk.zip',rawDirectoryZip([{name:'one.txt',disk:1}]).bytes]];
 for(const [name,bytes] of cases){await writeFile(path.join(f.originals,name),bytes);const result=await f.inspector.archive(f.folder.id,name,{limit:1});assert.equal(result.success,false,`${name}: ${JSON.stringify(result)}`);assert.ok(['LOCAL_ARCHIVE_INVALID','LOCAL_ARCHIVE_UNSUPPORTED'].includes(result.code),`${name}: ${JSON.stringify(result)}`);assert.equal(result.entries,undefined);assert.deepEqual(await readFile(path.join(f.originals,name)),bytes);}
});

test('streamed filenames preserve CP437 and UTF-8 while validating Unicode path extras and EOCD comments',async t=>{
 const f=await fixture(t);
 const script=`import sys,zipfile,struct,zlib
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.comment=b'comment contains PK\\x05\\x06 but is not an end record'
 z.writestr('cafX.txt',b'SECRET_FIXTURE_PAYLOAD')
 z.writestr('日本語.txt',b'SECRET_FIXTURE_PAYLOAD')
 info=zipfile.ZipInfo('alias.txt'); name='renamed/雪.txt'.encode('utf-8'); data=struct.pack('<BI',1,zlib.crc32(b'alias.txt'))+name;info.extra=struct.pack('<HH',0x7075,len(data))+data;z.writestr(info,b'SECRET_FIXTURE_PAYLOAD')
raw=open(sys.argv[1],'rb').read().replace(b'cafX.txt',b'caf\\x82.txt');open(sys.argv[1],'wb').write(raw)
`;
 const full=path.join(f.originals,'names.zip'),[cmd,args]=python(['-I','-c',script,full]);await run(cmd,args,{windowsHide:true,timeout:15000});
 const before=await readFile(full),result=await f.inspector.archive(f.folder.id,'names.zip');assert.equal(result.success,true,JSON.stringify(result));assert.deepEqual(result.entries.map(x=>x.name),['café.txt','日本語.txt','renamed/雪.txt']);assert.doesNotMatch(JSON.stringify(result),/SECRET_FIXTURE_PAYLOAD/);
 const unicode=await f.inspector.archiveFind(f.folder.id,'names.zip',{entry:'renamed/雪.txt'});assert.equal(unicode.exists,true);assert.equal(unicode.unique,true);assert.deepEqual(await readFile(full),before);
 const bad=rawDirectoryZip([{rawName:Buffer.from([0xff]),flags:0x800}]);await writeFile(path.join(f.originals,'bad-utf8.zip'),bad.bytes);const invalid=await f.inspector.archive(f.folder.id,'bad-utf8.zip');assert.equal(invalid.success,false);assert.equal(invalid.code,'LOCAL_ARCHIVE_INVALID');
});

test('maximum inventory pages with long supplementary-Unicode names fit the helper protocol without truncation',async t=>{
 const f=await fixture(t),full=path.join(f.originals,'unicode-page.zip');
 const script=`import sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w') as z:
 for i in range(1000):z.writestr(chr(0x1f9ea)*2040+('%04d.txt'%i),b'')
`;
 const [cmd,args]=python(['-I','-c',script,full]);await run(cmd,args,{windowsHide:true,timeout:15000});
 const before=await streamingHash(full),result=await f.inspector.archive(f.folder.id,'unicode-page.zip',{limit:1000});
 assert.equal(result.success,true,JSON.stringify({...result,entries:undefined}));assert.equal(result.totalEntries,1000);assert.equal(result.entries.length,1000);assert.equal(result.hasMore,false);assert.equal(result.nextOffset,null);
 assert.equal(result.entries[0].name,'🧪'.repeat(2040)+'0000.txt');assert.equal(result.entries.at(-1).name,'🧪'.repeat(2040)+'0999.txt');assert.ok(result.entries.every(x=>x.nameTruncated===false));assert.equal(result.memberPayloadsOpened,false);assert.equal(result.extracted,false);
 assert.equal(await streamingHash(full),before);assert.deepEqual(await readdir(f.originals),['unicode-page.zip']);
});
