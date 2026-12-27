import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,unlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createChangeReports,lineDiff,recordedChecks} from '../tools/change-reports.mjs';

async function fixture(t,options={}){
 const parent=path.join(os.tmpdir(),'vanta-change-tests');await mkdir(parent,{recursive:true});const root=await mkdtemp(path.join(parent,'case-')),workspace=path.join(root,'project');await mkdir(workspace);
 t.after(async()=>{assert.equal(path.dirname(root),parent);assert.match(path.basename(root),/^case-\w+$/);await rm(root,{recursive:true,force:true});});
 return {root,workspace,store:createChangeReports({directory:path.join(root,'private'),...options})};
}
test('real child-process edits produce created, modified and deleted files with exact numbered lines',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.workspace,'old.js'),'one\ntwo\nthree\n');await writeFile(path.join(f.workspace,'deleted.txt'),'gone\n');
 const before=await f.store.begin([f.workspace]);
 await promisify(execFile)(process.execPath,['--input-type=module','-e',"import fs from 'node:fs';fs.writeFileSync('old.js','one\\nchanged\\nthree\\n');fs.unlinkSync('deleted.txt');fs.writeFileSync('new.js','created\\n');"],{cwd:f.workspace,windowsHide:true});
 const summary=await f.store.finish(before.id,{owner:{actions:[{tool:'site_task',kind:'command',script:'test',success:false,exitCode:1,error:'One test failed',testReport:{tests:2,passed:1,failed:1}}],error:'Task incomplete'}});
 assert.equal(summary.files,3);assert.equal(summary.added,2);assert.equal(summary.removed,2);const result=await f.store.view(before.id);
 const changed=result.changes.find(file=>file.path.endsWith('old.js'));assert.equal(changed.status,'modified');assert.deepEqual(changed.diff.lines.filter(line=>line.kind!==' '),[{kind:'-',text:'two',oldLine:2,newLine:null},{kind:'+',text:'changed',oldLine:null,newLine:2}]);
 assert.equal(result.evidence.commands[0].status,'failed');assert.equal(result.evidence.actionIssues.length,1);assert.equal(result.evidence.unresolved,null);assert.equal(result.evidence.taskError,'Task incomplete');assert.equal(result.before,undefined);
 const restarted=createChangeReports({directory:path.join(f.root,'private')});assert.deepEqual(await restarted.view(before.id),result);
});
test('secrets are metadata-only; dependency directories and link targets are explicitly excluded',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.workspace,'node_modules'));await writeFile(path.join(f.workspace,'node_modules','dependency.js'),'skip');await writeFile(path.join(f.workspace,'.env'),'fixture-value-before');
 const outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'private.txt'),'outside-text');await symlink(outside,path.join(f.workspace,'linked'),process.platform==='win32'?'junction':'dir');
 const baseline=await f.store.begin([f.workspace]);await writeFile(path.join(f.workspace,'.env'),'fixture-value-after-longer');await f.store.finish(baseline.id);const report=await f.store.view(baseline.id),saved=await readFile(path.join(f.root,'private',baseline.id+'.json'),'utf8');
 assert.equal(report.changes.length,1);assert.equal(report.changes[0].status,'metadata_changed');assert.equal(report.changes[0].diff,undefined);assert.doesNotMatch(saved,/fixture-value|outside-text/);assert.equal(report.coverage.excluded.length,2);
});
test('binary changes and incomplete scans never pretend to have line diffs or confirmed deletions',async t=>{
 const f=await fixture(t,{maxFiles:3});await writeFile(path.join(f.workspace,'a.bin'),Buffer.from([0,1]));await writeFile(path.join(f.workspace,'b.txt'),'b');
 const baseline=await f.store.begin([f.workspace]);await writeFile(path.join(f.workspace,'a.bin'),Buffer.from([0,2]));await writeFile(path.join(f.workspace,'aa.txt'),'new');await f.store.finish(baseline.id);const report=await f.store.view(baseline.id);
 assert.equal(report.status,'partial');assert.equal(report.changes.find(f=>f.path.endsWith('b.txt')).status,'unverified');assert.equal(report.changes.find(f=>f.path.endsWith('a.bin')).diff,undefined);assert.ok(report.coverage.warnings.length);
});
test('scope enlargement preserves earlier baseline and newly created project capture',async t=>{
 const f=await fixture(t),file=path.join(f.workspace,'main.txt');await writeFile(file,'before');const baseline=await f.store.begin([file]);await writeFile(file,'after');await f.store.addRoots(baseline.id,[f.workspace]);
 const newRoot=path.join(f.root,'new-project');await f.store.addRoots(baseline.id,[newRoot]);await mkdir(newRoot);await writeFile(path.join(newRoot,'main.txt'),'new');await f.store.finish(baseline.id,{pendingJobs:['fixture-job']});const report=await f.store.view(baseline.id);
 assert.equal(report.status,'provisional');assert.equal(report.changes.length,2);assert.equal(report.changes.find(f=>f.path===file).diff.lines.find(line=>line.kind==='-').text,'before');assert.equal(report.changes.find(f=>f.path.startsWith(newRoot)).status,'created');
});
test('failed and cancelled runs retain real changes without implying executed tests',async t=>{
 const f=await fixture(t),baseline=await f.store.begin([f.workspace]);await writeFile(path.join(f.workspace,'partial.txt'),'unfinished');await f.store.finish(baseline.id,{owner:{error:'Cancelled',actions:[]}});const result=await f.store.view(baseline.id);assert.equal(result.files,1);assert.deepEqual(result.evidence.commands,[]);assert.equal(result.evidence.taskError,'Cancelled');
 await assert.rejects(f.store.view('../private'),/Invalid/);
});
test('line diff handles repeated lines, empty files, formatting-only changes, and bounded large replacements',()=>{
 assert.deepEqual(lineDiff('','').lines,[]);assert.equal(lineDiff('','a\n').added,1);assert.equal(lineDiff('a\n','').removed,1);
 const newline=lineDiff('a\r\n','a');assert.equal(newline.added,0);assert.equal(newline.removed,0);assert.equal(newline.lineEndingChanged,true);assert.equal(newline.finalNewlineChanged,true);
 const large=lineDiff(Array(1100).fill('old').join('\n'),Array(1100).fill('new').join('\n'));assert.equal(large.minimal,false);assert.equal(large.added,1100);assert.equal(large.removed,1100);
 for(let n=0;n<80;n++){const a=Array.from({length:20},(_,i)=>String((i+n)%7)).join('\n'),b=Array.from({length:24},(_,i)=>String((i*3+n)%7)).join('\n'),diff=lineDiff(a,b);assert.equal(diff.added-diff.removed,4);assert.equal(diff.lines.filter(l=>l.kind==='-').length,diff.removed);}
});
test('successful commands are not upgraded into test-pass claims',()=>{
 const result=recordedChecks({actions:[{tool:'python_run',kind:'command',success:true,exitCode:0},{tool:'site_task',kind:'command',running:true,success:true}]});assert.equal(result.commands[0].status,'completed');assert.equal(result.commands[0].testReport,null);assert.equal(result.commands[1].status,'running');assert.equal(result.validation,null);
});
test('report storage is excluded even when the application folder itself is selected',async t=>{
 const f=await fixture(t),baseline=await f.store.begin(process.platform==='win32'?[f.root.toUpperCase(),f.root]:[f.root]);await writeFile(path.join(f.workspace,'source.js'),'real change');await f.store.finish(baseline.id);const report=await f.store.view(baseline.id);assert.equal(report.changes.length,1);assert.equal(path.basename(report.changes[0].path),'source.js');assert.ok(report.coverage.excluded.some(item=>item.reason.includes('Private change-report storage')));
});
test('large text has explicit unavailable counts and late delegated reports retain their identity',async t=>{
 const f=await fixture(t),baseline=await f.store.begin([f.workspace]);await writeFile(path.join(f.workspace,'large.txt'),'line\n'.repeat(25000));await f.store.finish(baseline.id,{owner:{codingJobs:[{id:'fixture-job'}]},pendingJobs:['fixture-job']});
 let report=await f.store.view(baseline.id);assert.equal(report.unmeasuredFiles,1);assert.equal(report.changes[0].diff,undefined);assert.match(report.changes[0].note,/Inline diff budget/);await f.store.finish(baseline.id);report=await f.store.view(baseline.id);assert.deepEqual(report.pendingJobs,[]);assert.deepEqual(report.delegatedJobs,['fixture-job']);assert.equal(report.status,'complete');
});
