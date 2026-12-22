import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm,symlink,link,unlink} from 'node:fs/promises';
import {createCommandJournal} from '../tools/command-journal.mjs';

async function fixture(t){const home=await mkdtemp(path.join(tmpdir(),'vanta-command-journal-'));t.after(async()=>{const full=path.resolve(home);assert.equal(path.dirname(full).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(full),/^vanta-command-journal-[A-Za-z0-9]+$/);await rm(full,{recursive:true,force:true,maxRetries:8,retryDelay:100});});return home;}
const location=(home,id)=>path.join(home,'data/command-logs',id);
const start=(journal,other={})=>journal.start({project:'test-app',script:'test',command:'C:\\Local runtime\\node.exe',args:['--api-key','do-not-store-this-argument'],...other});

test('many byte chunks retain complete output and UTF-8 prefix, middle and tail beyond 20 KB',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home}),run=await start(journal);
 const expected=Array.from({length:1800},(_,i)=>String(i+1).padStart(4,'0')+' · recorded output ✓ 🚀 '+('x'.repeat(18))+'\r\n').join('')+'Unterminated final line ✓';
 assert.ok(Buffer.byteLength(expected)>20000);const bytes=Buffer.from(expected);
 for(let at=0;at<bytes.length;at+=13)run.stdout(bytes.subarray(at,at+13));
 await run.finish({exitCode:0,status:'completed'});const full=await journal.read({project:'test-app',id:run.id,stream:'stdout'});
 assert.equal(full.content,expected);assert.equal(full.truncated,false);assert.equal(full.hasMore,false);assert.equal(full.totalLines,1801);assert.equal(full.nextStart,1802);assert.equal(full.functionalityVerified,false);
 const lines=expected.match(/[^\n]*\n|[^\n]+$/g);
 for(const [start,count] of [[1,3],[900,4],[1799,9]]){const result=await journal.read({project:'test-app',id:run.id,stream:'stdout',start,count});assert.equal(result.content,lines.slice(start-1,start-1+count).join(''));assert.equal(result.nextStart,start+result.count);assert.equal(result.hasMore,result.nextStart<=lines.length);assert.equal(result.truncated,false);}
 const beyond=await journal.read({project:'test-app',id:run.id,stream:'stdout',start:9999,count:2});assert.equal(beyond.content,'');assert.equal(beyond.nextStart,9999);assert.equal(beyond.hasMore,false);
});

test('stdout and stderr queues preserve separate order and finish drains every queued write',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home}),run=await start(journal);
 for(let i=0;i<120;i++){run.stdout('out-'+i+'\n');run.stderr('err-'+i+'\n');}
 const finished=await Promise.all([run.finish({exitCode:7,status:'failed'}),run.finish({exitCode:0,status:'completed'})]);assert.deepEqual(finished[0],finished[1]);assert.equal(finished[0].status,'failed');assert.equal(finished[0].exitCode,7);
 const both=await journal.read({project:'test-app',id:run.id,stream:'both'});assert.equal(both.stdout,Array.from({length:120},(_,i)=>'out-'+i+'\n').join(''));assert.equal(both.stderr,Array.from({length:120},(_,i)=>'err-'+i+'\n').join(''));assert.equal(both.nextStart,121);assert.equal(both.hasMore,false);assert.deepEqual(both.totalLines,{stdout:120,stderr:120});
 assert.throws(()=>run.stdout('late data'),/already finished/);
});

test('concurrent starts safely initialize a brand-new journal root without losing distinct command records',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home}),runs=await Promise.all(Array.from({length:16},(_,i)=>start(journal,{script:'test:'+i})));
 assert.equal(new Set(runs.map(run=>run.id)).size,16);
 await Promise.all(runs.map(async(run,i)=>{run.stdout('command '+i+' output\n');run.stderr('command '+i+' diagnostic\n');await run.finish({exitCode:0,status:'completed'});}));
 const listed=await journal.list('test-app');assert.equal(listed.length,16);assert.equal(new Set(listed.map(item=>item.id)).size,16);assert.ok(listed.every(item=>item.status==='completed'));
 for(const [i,run] of runs.entries()){const value=await journal.read({project:'test-app',id:run.id});assert.equal(value.stdout,'command '+i+' output\n');assert.equal(value.stderr,'command '+i+' diagnostic\n');assert.equal(value.script,'test:'+i);}
});

test('both-stream ranges keep independent line windows without fabricating chronology',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home}),run=await start(journal);run.stdout('one\ntwo\nthree\nfour\n');run.stderr('warning\n');await run.finish({exitCode:0});
 const page=await journal.read({project:'test-app',id:run.id,stream:'both',start:2,count:2});assert.equal(page.stdout,'two\nthree\n');assert.equal(page.stderr,'');assert.equal(page.nextStart,4);assert.equal(page.hasMore,true);assert.deepEqual(page.totalLines,{stdout:4,stderr:1});
 const tail=await journal.read({project:'test-app',id:run.id,start:page.nextStart,count:2});assert.equal(tail.stdout,'four\n');assert.equal(tail.stderr,'');assert.equal(tail.nextStart,5);assert.equal(tail.hasMore,false);
});

test('secrets split across chunks are redacted before disk writes and trailing fragments flush safely',async t=>{
 const home=await fixture(t),secret='fixture-custom-private-token-12345678',key=['sk-unit-','test-sec','ret-1234','567890'].join(''),journal=createCommandJournal({home,redact:value=>value.replaceAll(secret,'[custom redacted]')}),run=await start(journal);
 for(const chunk of ['Start\nAuthorization: Bea','rer '+key.slice(0,9),key.slice(9)+'\napi_','key=another-private-value\n'+secret.slice(0,7),secret.slice(7)])run.stdout(chunk);
 run.stderr('password="secret with spaces"');await run.finish({exitCode:1,status:'failed',error:new Error('api_key=never-store-this-error')});
 const out=await readFile(path.join(location(home,run.id),'stdout.log'),'utf8'),err=await readFile(path.join(location(home,run.id),'stderr.log'),'utf8');assert.doesNotMatch(out,new RegExp(key+'|'+secret+'|another-private-value'));assert.match(out,/Bearer \[redacted\]/);assert.match(out,/api_key=\[redacted\]/);assert.match(out,/\[custom redacted\]$/);assert.equal(err,'password=[redacted]');
 const metadata=await readFile(path.join(location(home,run.id),'metadata.json'),'utf8');assert.doesNotMatch(metadata,/do-not-store-this-argument|never-store-this-error|Local runtime/);const value=JSON.parse(metadata);assert.equal(value.command,'node.exe');assert.equal(value.script,'test');assert.equal(value.status,'failed');assert.equal(value.exitCode,1);assert.equal('args' in value,false);assert.equal('error' in value,false);
});

test('a running partial line stays buffered and interrupted history is derived without rewriting metadata',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home}),run=await start(journal);run.stdout('safe complete line\napi_key=still-');
 const live=await journal.read({project:'test-app',id:run.id,stream:'stdout'});assert.equal(live.status,'running');assert.equal(live.pendingLine,true);assert.equal(live.content,'safe complete line\n');
 const file=path.join(location(home,run.id),'metadata.json'),before=await readFile(file,'utf8'),restarted=createCommandJournal({home});assert.equal((await restarted.read({project:'test-app',id:run.id})).status,'interrupted');assert.equal((await restarted.list('test-app'))[0].status,'interrupted');assert.equal(await readFile(file,'utf8'),before);
 run.stdout('secret\n');await run.finish({exitCode:0,status:'completed'});const completed=await restarted.read({project:'test-app',id:run.id});assert.equal(completed.status,'completed');assert.match(completed.stdout,/api_key=\[redacted\]/);
});

test('completed status requires an actual zero exit and explicit stop, timeout and failures remain distinct',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home});
 for(const [result,status] of [[{exitCode:0,status:'completed'},'completed'],[{exitCode:5,status:'completed'},'failed'],[{status:'completed'},'interrupted'],[{exitCode:0,status:'failed'},'failed'],[{exitCode:0,status:'stopped'},'stopped'],[{exitCode:0,status:'timed_out'},'timed_out'],[{exitCode:null,error:Error('spawn failed')},'failed']]){const run=await start(journal);const value=await run.finish(result);assert.equal(value.status,status);assert.equal(value.functionalityVerified,false);assert.equal((await journal.read({project:'test-app',id:run.id})).status,status);}
 const listed=await journal.list('test-app');assert.equal(listed.length,7);assert.ok(listed.every(item=>item.functionalityVerified===false));assert.deepEqual(await journal.list('other-app'),[]);
});

test('journal IDs, exact project ownership, stream names and complete-line ranges are validated',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home}),run=await start(journal);await run.finish({exitCode:0});
 for(const project of ['../test-app','Test_App','test-app/child',''])await assert.rejects(journal.read({project,id:run.id}),error=>error.status===400);
 for(const id of ['../metadata.json','not-a-uuid','',run.id+'/stdout.log'])await assert.rejects(journal.read({project:'test-app',id}),error=>error.status===400);
 await assert.rejects(journal.read({project:'other-app',id:run.id}),error=>error.status===404);await assert.rejects(journal.read({project:'test-app',id:randomUUID()}),error=>error.status===404);
 for(const range of [{start:0},{start:-1},{count:0},{count:1.5},{start:'1'},{count:Infinity},{start:Number.MAX_SAFE_INTEGER+1}])await assert.rejects(journal.read({project:'test-app',id:run.id,...range}),error=>error.status===400);
 await assert.rejects(journal.read({project:'test-app',id:run.id,stream:'../stdout'}),error=>error.status===400);assert.throws(()=>createCommandJournal({home:'relative'}),/absolute/);
});

test('directory junctions and multiply linked log files cannot expose paths outside the journal',async t=>{
 const home=await fixture(t),outside=path.join(home,'outside');await mkdir(outside);await mkdir(path.join(home,'data'));await symlink(outside,path.join(home,'data/command-logs'),process.platform==='win32'?'junction':'dir');const linked=createCommandJournal({home});await assert.rejects(start(linked),/linked|leaves/);await assert.rejects(linked.list('test-app'),/linked|leaves/);assert.deepEqual(await readdir(outside),[]);
 await unlink(path.join(home,'data/command-logs'));const journal=createCommandJournal({home}),run=await start(journal);run.stdout('Own output\n');await run.finish({exitCode:0});
 const target=path.join(outside,'not-a-log.txt');await writeFile(target,'Outside contents must not be read.');await unlink(path.join(location(home,run.id),'stdout.log'));await link(target,path.join(location(home,run.id),'stdout.log'));await assert.rejects(journal.read({project:'test-app',id:run.id,stream:'stdout'}),/links/);
});

test('journal write failures are observable at finish and never turn a failed command into success',async t=>{
 const home=await fixture(t),journal=createCommandJournal({home,redact:value=>{if(value.includes('trigger-write-failure'))throw Error('Controlled redaction/write failure');return value;}}),run=await start(journal);run.stdout('retained prefix\n');run.stdout('trigger-write-failure\n');run.stderr('Actual command failed\n');await assert.rejects(run.finish({exitCode:9,status:'failed'}),/Controlled redaction\/write failure/);
 const result=await journal.read({project:'test-app',id:run.id});assert.equal(result.status,'failed');assert.equal(result.exitCode,9);assert.equal(result.journalIncomplete,true);assert.equal(result.stdout,'retained prefix\n');assert.equal(result.stderr,'Actual command failed\n');
});
