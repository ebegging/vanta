import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,stat,lstat,utimes,rename,rm,open,link} from 'node:fs/promises';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createLocalFileDrop} from '../tools/local-file-drop.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
 const parent=path.resolve(os.tmpdir()),base=await mkdtemp(path.join(parent,'vanta-file-drop-')),home=path.join(base,'home'),originals=path.join(base,'originals');await mkdir(home);await mkdir(originals);
 t.after(async()=>{assert.equal(path.dirname(path.resolve(base)),parent);assert.ok(path.basename(base).startsWith('vanta-file-drop-'));assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
 const registry=createLocalFiles({home}),calls={selected:0,enumerated:0,picked:0};let selection=[],picked=[],beforeSelect=null;
 const bound={list:()=>registry.list(),select:async(paths,options)=>{calls.selected++;await beforeSelect?.(paths,options);return await registry.select(paths,options);}};
 const service=createLocalFileDrop({registry:bound,explorerSelectionImpl:async()=>{calls.enumerated++;if(selection instanceof Error)throw selection;return selection;},pickImpl:async files=>{calls.picked++;assert.ok(files.every(item=>typeof item.name==='string'));return picked;}});
 async function file(name,content='Original bytes.'){const full=path.join(originals,...name.split('/'));await mkdir(path.dirname(full),{recursive:true});await writeFile(full,content);await utimes(full,1700000000,1700000000);return full;}
 async function info(full,{hash=true}={}){const metadata=await stat(full);return {name:path.basename(full),size:metadata.size,lastModified:Math.floor(metadata.mtimeMs),...(hash?{sha256:digest(await readFile(full))}:{})};}
 return {base,home,originals,registry,service,calls,file,info,select:paths=>selection=paths,pick:paths=>picked=paths,beforeSelect:fn=>beforeSelect=fn};
}

test('Explorer drops propose exact locations and register originals only after explicit confirmation',async t=>{
 const f=await fixture(t),a=await f.file('first.txt','First original.'),b=await f.file('second.txt','Second original.');f.select([a,b]);
 const files=await Promise.all([a,b].map(file=>f.info(file))),proposal=await f.service.resolve({files});
 assert.equal(proposal.status,'needs_confirmation');assert.deepEqual(proposal.items,[]);assert.deepEqual(proposal.candidates,[{path:a,name:'first.txt'},{path:b,name:'second.txt'}]);assert.equal(f.calls.selected,0);assert.deepEqual(await readdir(f.home),[]);
 const result=await f.service.confirm({files,paths:proposal.candidates.map(item=>item.path)});
 assert.equal(result.status,'resolved');assert.equal(result.items.length,2);assert.deepEqual(result.items.map(item=>item.path),[a,b]);assert.deepEqual(result.unresolved,[]);assert.equal(f.calls.selected,1);
 assert.equal(await readFile(a,'utf8'),'First original.');assert.equal(await readFile(b,'utf8'),'Second original.');assert.deepEqual((await readdir(f.originals)).sort(),['first.txt','second.txt']);assert.deepEqual(await readdir(f.home),['data']);
 const stored=await readFile(path.join(f.home,'data/local-files.json'),'utf8');assert.equal(stored.includes('First original.'),false);assert.equal(stored.includes('Second original.'),false);
});

test('repeated drops return the same registered original and an in-place edit changes only that file',async t=>{
 const f=await fixture(t),file=await f.file('source.txt','Original text.');f.select([file]);const descriptor=await f.info(file),proposal=await f.service.resolve({files:[descriptor]});assert.equal(proposal.status,'needs_confirmation');const first=await f.service.confirm({files:[descriptor],paths:[file]});f.select([]);
 const repeated=await f.service.resolve({files:[descriptor]});assert.equal(repeated.status,'needs_confirmation');assert.equal(f.calls.selected,1);const again=await f.service.confirm({files:[descriptor],paths:[file]});assert.equal(again.status,'resolved');assert.equal(again.items[0].id,first.items[0].id);assert.equal((await f.registry.list()).items.length,1);
 const current=await f.registry.read(first.items[0].id),written=await f.registry.write(first.items[0].id,'','Changed original.',{expectedSha256:current.sha256});assert.equal(written.success,true);assert.equal(written.savedTo,file);assert.equal(await readFile(file,'utf8'),'Changed original.');assert.deepEqual(await readdir(f.originals),['source.txt']);
});

test('an unseen identical copy cannot silently bind a previously registered original',async t=>{
 const f=await fixture(t),known=await f.file('registered/source.txt','Same bytes.'),dropped=await f.file('unseen/source.txt','Same bytes.');await f.registry.select([known]);
 const files=[await f.info(dropped)],proposal=await f.service.resolve({files});assert.equal(proposal.status,'needs_confirmation');assert.deepEqual(proposal.items,[]);assert.deepEqual(proposal.candidates,[{path:known,name:'source.txt'}]);assert.equal(f.calls.selected,0);assert.deepEqual((await f.registry.list()).items.map(item=>item.path),[known]);
 const explicit=await f.service.confirm({files,paths:[dropped]});assert.equal(explicit.status,'resolved');assert.equal(explicit.items[0].path,dropped);assert.equal(f.calls.selected,1);assert.equal(await readFile(known,'utf8'),'Same bytes.');assert.equal(await readFile(dropped,'utf8'),'Same bytes.');
});

test('registered folder contents and unrelated directories are never scanned to guess a drop location',async t=>{
 const f=await fixture(t),file=await f.file('nested/source.txt');await f.registry.select([f.originals]);const result=await f.service.resolve({files:[await f.info(file)]});assert.equal(result.status,'needs_location');assert.equal(result.items.length,0);assert.equal(f.calls.selected,0);assert.equal((await f.registry.list()).items.length,1);
});

test('byte-identical different originals are ambiguous until the user chooses their intended path',async t=>{
 const f=await fixture(t),a=await f.file('a/same.txt'),b=await f.file('b/same.txt');f.select([a,b]);const info=await f.info(a);
 const auto=await f.service.resolve({files:[info]});assert.equal(auto.status,'needs_location');assert.equal(f.calls.selected,0);assert.deepEqual((await f.registry.list()).items,[]);
 f.pick([b]);const chosen=await f.service.pick({files:[info]});assert.equal(chosen.status,'resolved');assert.equal(chosen.items[0].path,b);assert.equal(f.calls.selected,1);
});

test('two indistinguishable dropped descriptors never silently become one original',async t=>{
 const f=await fixture(t),a=await f.file('a/same.txt'),b=await f.file('b/same.txt'),info=await f.info(a);f.select([a]);
 assert.equal((await f.service.resolve({files:[info,info]})).status,'needs_location');assert.equal(f.calls.selected,0);
 f.pick([a]);await assert.rejects(f.service.pick({files:[info,info]}),error=>error.status===409);assert.equal(f.calls.selected,0);
 f.pick([a,b]);const chosen=await f.service.pick({files:[info,info]});assert.equal(chosen.status,'resolved');assert.equal(chosen.items.length,2);assert.deepEqual(new Set(chosen.items.map(item=>item.path)),new Set([a,b]));
});

test('content mismatch cannot be mistaken for a matching original, even with the same name size and time',async t=>{
 const f=await fixture(t),a=await f.file('a/source.txt','Correct'),b=await f.file('b/source.txt','Changed'),info=await f.info(a);f.select([b]);
 assert.equal((await f.service.resolve({files:[info]})).status,'needs_location');assert.equal(f.calls.selected,0);
 f.pick([b]);await assert.rejects(f.service.pick({files:[info]}),error=>error.status===409);assert.equal(f.calls.selected,0);assert.deepEqual((await f.registry.list()).items,[]);
});

test('a batch with one unresolved original never registers a successful subset',async t=>{
 const f=await fixture(t),a=await f.file('a.txt'),b=await f.file('b.txt');f.select([a]);const files=await Promise.all([a,b].map(file=>f.info(file)));assert.equal((await f.service.resolve({files})).status,'needs_location');assert.equal(f.calls.selected,0);assert.deepEqual((await f.registry.list()).items,[]);
 f.pick([a]);await assert.rejects(f.service.pick({files}),error=>error.status===409);assert.equal(f.calls.selected,0);
});

test('missing browser hashes require explicit native confirmation and cancellation attaches nothing',async t=>{
 const f=await fixture(t),file=await f.file('unhashed.txt'),info=await f.info(file,{hash:false});f.select([file]);
 assert.equal((await f.service.resolve({files:[info]})).status,'needs_location');assert.equal(f.calls.enumerated,0);assert.equal(f.calls.selected,0);
 const cancelled=await f.service.pick({files:[info]});assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.cancelled,true);assert.equal(f.calls.selected,0);await assert.rejects(readFile(path.join(f.home,'data/local-files.json')),{code:'ENOENT'});
 f.pick([file]);assert.equal((await f.service.pick({files:[info]})).items[0].path,file);
});

test('large originals remain selectable without copying or hashing their entire contents in auto mode',async t=>{
 const f=await fixture(t),file=await f.file('large.bin','');const handle=await open(file,'r+');try{await handle.truncate(64*1024*1024+1);}finally{await handle.close();}const info=await f.info(file,{hash:false});f.select([file]);
 assert.equal((await f.service.resolve({files:[{...info,sha256:'a'.repeat(64)}]})).status,'needs_location');assert.equal(f.calls.enumerated,0);
 f.pick([file]);const result=await f.service.pick({files:[info]});assert.equal(result.status,'resolved');assert.equal(result.items[0].path,file);assert.equal((await stat(file)).size,info.size);assert.deepEqual(await readdir(f.originals),['large.bin']);
});

test('native enumeration failures do not attach a partial or guessed selection',async t=>{
 const f=await fixture(t),file=await f.file('source.txt');f.select(Error('Explorer unavailable'));const result=await f.service.resolve({files:[await f.info(file)]});assert.equal(result.status,'needs_location');assert.match(result.message,/Windows|Explorer/);assert.equal(f.calls.selected,0);
});

test('invalid and oversized descriptors fail before any native enumeration or file access',async t=>{
 const f=await fixture(t),valid={name:'source.txt',size:1,lastModified:1,sha256:'a'.repeat(64)};
 for(const input of [{files:[]},{files:[{...valid,name:'../secret.txt'}]},{files:[{...valid,size:-1}]},{files:[{...valid,lastModified:1.5}]},{files:[{...valid,sha256:'invalid'}]},{files:[{...valid,content:'Do not upload me.'}]},{files:Array(257).fill(valid)},{files:[{...valid,unused:'x'.repeat(256*1024)}]}])await assert.rejects(f.service.resolve(input),error=>error.status===400);
 assert.equal(f.calls.enumerated,0);assert.equal(f.calls.selected,0);assert.equal(f.calls.picked,0);
});

test('modification-time mismatch requires a new selection instead of trusting the matching filename',async t=>{
 const f=await fixture(t),file=await f.file('source.txt'),info=await f.info(file);f.select([file]);
 assert.equal((await f.service.resolve({files:[{...info,lastModified:info.lastModified+1000}]})).status,'needs_location');assert.equal(f.calls.selected,0);
 const close=await f.service.resolve({files:[{...info,lastModified:info.lastModified+1}]});assert.equal(close.status,'needs_confirmation');assert.equal(f.calls.selected,0);
});

test('a replacement between digest verification and registry canonicalization is rejected transactionally',async t=>{
 const f=await fixture(t),file=await f.file('source.txt','Original'),info=await f.info(file);f.select([file]);
 const proposal=await f.service.resolve({files:[info]});assert.equal(proposal.status,'needs_confirmation');assert.equal(f.calls.selected,0);
 f.beforeSelect(async()=>{await rename(file,path.join(f.originals,'old-original.txt'));await writeFile(file,'Replaced');await utimes(file,1700000000,1700000000);});
 await assert.rejects(f.service.confirm({files:[info],paths:proposal.candidates.map(item=>item.path)}),error=>error.status===409&&/changed/.test(error.message));assert.deepEqual((await f.registry.list()).items,[]);await assert.rejects(readFile(path.join(f.home,'data/local-files.json')),{code:'ENOENT'});assert.equal(await readFile(file,'utf8'),'Replaced');
});

test('confirmation rechecks changed contents instead of trusting an earlier location proposal',async t=>{
 const f=await fixture(t),file=await f.file('source.txt','Original'),files=[await f.info(file)];f.select([file]);const proposal=await f.service.resolve({files});assert.equal(proposal.status,'needs_confirmation');
 await writeFile(file,'Replaced');await utimes(file,1700000000,1700000000);
 await assert.rejects(f.service.confirm({files,paths:[file]}),error=>error.status===409);assert.equal(f.calls.selected,0);assert.deepEqual((await f.registry.list()).items,[]);
});

test('a changed file in the final batch prevents registration of every member',async t=>{
 const f=await fixture(t),a=await f.file('a.txt'),b=await f.file('b.txt'),files=await Promise.all([a,b].map(file=>f.info(file)));f.pick([a,b]);
 f.beforeSelect(async()=>{await writeFile(b,'New bytes with a different length.');});
 await assert.rejects(f.service.pick({files}),error=>error.status===409);assert.deepEqual((await f.registry.list()).items,[]);await assert.rejects(readFile(path.join(f.home,'data/local-files.json')),{code:'ENOENT'});
});

test('hard-linked paths remain one physical original and retain the registry identity protections',async t=>{
 const f=await fixture(t),file=await f.file('source.txt'),alias=path.join(f.originals,'alias.txt');await link(file,alias);f.select([file,alias]);
 const files=await Promise.all([file,alias].map(item=>f.info(item))),proposal=await f.service.resolve({files});assert.equal(proposal.status,'needs_confirmation');const selected=await f.service.confirm({files,paths:proposal.candidates.map(item=>item.path)});assert.equal(selected.status,'resolved');assert.equal(selected.items.length,1);assert.equal((await f.registry.list()).items.length,1);
 await rename(alias,path.join(f.originals,'moved-alias.txt'));await assert.rejects(f.registry.read(selected.items[0].id),/moved|deleted|unavailable/);
});
