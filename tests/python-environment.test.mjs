import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {resolvePythonEnvironment} from '../tools/python-environment.mjs';

async function fixture(t){
 const home=await mkdtemp(path.join(tmpdir(),'vanta-python-environment-'));
 t.after(async()=>{assert.equal(path.dirname(home),tmpdir());assert.ok(path.basename(home).startsWith('vanta-python-environment-'));await rm(home,{recursive:true,force:true});});
 const workspace=path.join(home,'project'),executable=path.join(home,'python.exe');await mkdir(workspace);await mkdir(path.join(home,'data'));await writeFile(executable,'fixture');
 const configure=workspaces=>writeFile(path.join(home,'data/python-environments.json'),JSON.stringify({schema:1,workspaces}));
 const resolve=(options={})=>resolvePythonEnvironment({home,workspace,env:{},...options});return {home,workspace,executable,configure,resolve};
}
test('workspace binding wins over global Python and includes only its descendants',async t=>{
 const f=await fixture(t);await f.configure([{folder:f.workspace,executable:f.executable}]);
 const child=path.join(f.workspace,'src');await mkdir(child);
 assert.equal((await f.resolve({workspace:child,env:{VANTA_PYTHON:'global-python'}})).command,f.executable);
 const sibling=f.workspace+'-other';await mkdir(sibling);
 assert.equal((await f.resolve({workspace:sibling,env:{VANTA_PYTHON:'global-python'}})).source,'VANTA_PYTHON');
});
test('most specific explicit environment is selected, with no inferred .venv execution',async t=>{
 const f=await fixture(t),child=path.join(f.workspace,'nested'),other=path.join(f.home,'other-python.exe');await mkdir(child);await writeFile(other,'fixture');
 await f.configure([{folder:f.workspace,executable:f.executable},{folder:child,executable:other}]);assert.equal((await f.resolve({workspace:child})).command,other);
 await f.configure([]);await mkdir(path.join(f.workspace,'.venv'));assert.equal((await f.resolve()).source,'system');
});
test('broken and ambiguous configured environments fail instead of silently using global packages',async t=>{
 const f=await fixture(t);await f.configure([{folder:f.workspace,executable:path.join(f.home,'missing.exe')}]);await assert.rejects(f.resolve(),/global interpreter was not substituted/);
 await f.configure([{folder:f.workspace,executable:f.executable},{folder:f.workspace,executable:path.join(f.home,'different.exe')}]);await assert.rejects(f.resolve(),/Multiple Python environments/);
});
test('malformed configuration fails visibly and missing configuration preserves defaults',async t=>{
 const f=await fixture(t);assert.deepEqual(await f.resolve({platform:'win32'}),{command:'py.exe',args:['-3'],source:'system'});
 assert.equal((await f.resolve({env:{VANTA_PYTHON:f.executable}})).command,f.executable);
 await writeFile(path.join(f.home,'data/python-environments.json'),'{broken');await assert.rejects(f.resolve(),/Cannot read/);
 await f.configure([{folder:'relative',executable:f.executable}]);await assert.rejects(f.resolve(),/absolute paths/);
});
