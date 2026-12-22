import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomicJson,installCandidate,restorePrevious,performUpdate} from '../tools/apply-approved-update.mjs';
import {handOffApprovedUpdate} from '../tools/unified-bootstrap.mjs';

async function blockedFixture(t){
  const home=await mkdtemp(path.join(tmpdir(),'vanta-bootstrap-recovery-'));
  t.after(async()=>{assert.equal(path.dirname(path.resolve(home)),path.resolve(tmpdir()));assert.match(path.basename(home),/^vanta-bootstrap-recovery-/);await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const updateId=randomUUID(),folder=path.join(home,'.vanta-runtime','updates',updateId),canonical=path.join(home,'Vanta Unified.exe'),pendingFile=path.join(home,'.vanta-runtime','updates','pending.json');
  await mkdir(folder,{recursive:true});await writeFile(canonical,'VERIFIED PREVIOUS EXECUTABLE');
  const bytes=Buffer.from('APPROVED TARGET EXECUTABLE');await writeFile(path.join(folder,'Vanta Unified.exe'),bytes);
  const record={schema:1,status:'applying',updateId,approvedTaskId:randomUUID(),fromBuildId:'a'.repeat(20),toBuildId:'b'.repeat(20),exeRelative:`updates/${updateId}/Vanta Unified.exe`,sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
  await atomicJson(pendingFile,record);await installCandidate(home,record);await writeFile(canonical,'UNVERIFIABLE INSTALLED BYTES');
  await performUpdate({home,launcherPath:canonical,launcherPid:process.pid,buildId:record.toBuildId,readyTimeout:1});
  const blocked=JSON.parse(await readFile(pendingFile));assert.equal(blocked.status,'failed');assert.equal(blocked.recoveryBlocked.code,'installed-target-provenance');
  return {home,folder,canonical,pendingFile,record,blocked};
}

test('later bootstrap attempts remain blocked before terminal-status or handoff shortcuts',async t=>{
  const f=await blockedFixture(t),runRoot=path.join(f.home,'unused-run'),original=process.env.VANTA_UPDATE_HANDOFF_ID;
  try{
    for(const buildId of [f.record.toBuildId,f.record.fromBuildId]){
      await assert.rejects(handOffApprovedUpdate(f.home,{buildId},runRoot),/Startup is blocked.*Restore the verified previous executable/);
      process.env.VANTA_UPDATE_HANDOFF_ID=f.record.updateId;
      await assert.rejects(handOffApprovedUpdate(f.home,{buildId},runRoot),/repair the recovery evidence and rerun the updater/);
    }
    assert.deepEqual(JSON.parse(await readFile(f.pendingFile)).recoveryBlocked,f.blocked.recoveryBlocked);
    assert.equal(await readFile(f.canonical,'utf8'),'UNVERIFIABLE INSTALLED BYTES');
  }finally{if(original===undefined)delete process.env.VANTA_UPDATE_HANDOFF_ID;else process.env.VANTA_UPDATE_HANDOFF_ID=original;}
});

test('explicit verified backup recovery clears the durable startup block',async t=>{
  const f=await blockedFixture(t);await restorePrevious(f.home,f.blocked);
  const recovered=JSON.parse(await readFile(f.pendingFile));assert.equal(recovered.status,'rolled_back');assert.equal(recovered.recoveryBlocked,undefined);
  assert.equal(await readFile(f.canonical,'utf8'),'VERIFIED PREVIOUS EXECUTABLE');
  assert.equal(await handOffApprovedUpdate(f.home,{buildId:f.record.fromBuildId},path.join(f.home,'unused-run')),false);
});

test('a newly approved update supersedes the block and reaches the normal helper handoff',async t=>{
  const f=await blockedFixture(t),updateId=randomUUID(),folder=path.join(f.home,'.vanta-runtime','updates',updateId),runRoot=path.join(f.home,'run');
  const next={...f.record,status:'pending',updateId,approvedTaskId:randomUUID(),exeRelative:`updates/${updateId}/Vanta Unified.exe`};
  await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'Vanta Unified.exe'),'APPROVED TARGET EXECUTABLE');await atomicJson(f.pendingFile,next);
  await mkdir(path.join(runRoot,'tools'),{recursive:true});
  await writeFile(path.join(runRoot,'tools','apply-approved-update.mjs'),`import {writeFileSync} from 'node:fs';import path from 'node:path';const home=process.argv[process.argv.indexOf('--home')+1];writeFileSync(path.join(home,'helper-reached.json'),JSON.stringify(process.argv));process.send({type:'update-handoff',message:'Approved replacement reached the updater.'});if(process.connected)process.disconnect();`);
  const previous=process.env.VANTA_NODE_BINARY;
  try{
    process.env.VANTA_NODE_BINARY=process.execPath;
    assert.equal(await handOffApprovedUpdate(f.home,{buildId:next.fromBuildId},runRoot),true);
    assert.ok(JSON.parse(await readFile(path.join(f.home,'helper-reached.json'))).includes(next.fromBuildId));
    assert.equal(JSON.parse(await readFile(f.pendingFile)).recoveryBlocked,undefined);
  }finally{if(previous===undefined)delete process.env.VANTA_NODE_BINARY;else process.env.VANTA_NODE_BINARY=previous;}
});
