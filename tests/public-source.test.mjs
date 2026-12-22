import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {checkPublicSource,scanPublicFile,loadLocalCredentialValues} from '../tools/check-public-source.mjs';

const git=(root,...args)=>execFileSync('git',['-C',root,...args],{windowsHide:true,stdio:['ignore','pipe','pipe']});
const source=value=>Buffer.from(value);
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'vanta-public-source-'));
 t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^vanta-public-source-/);await rm(root,{recursive:true,force:true,maxRetries:3});});
 git(root,'init','-b','main');git(root,'config','user.name','Source Test');git(root,'config','user.email','source-test@example.invalid');
 return root;
}
test('private paths, credentials, binary files and redirected Git entries cannot publish',()=>{
 for(const name of ['data/config.json','projects/app/main.js','.env','.env.example','credentials.json','backup.exe','archive.zip','tests/test.mjs.before.bak','tools/prior.js.backup','tools/prior.js.old'])assert.ok(scanPublicFile(name,source('{}')).length,name);
 assert.equal(scanPublicFile('tools/linked.mjs',source('target'),{mode:'120000'})[0].code,'UNSUPPORTED_GIT_ENTRY_TYPE');
 assert.equal(scanPublicFile('tools/invalid.mjs',Buffer.from([255]))[0].code,'NON_UTF8_CONTENT');
 assert.ok(scanPublicFile('public/app.js',Buffer.alloc(5*1024*1024+1)).some(x=>x.code==='SOURCE_FILE_TOO_LARGE'));
});
test('literal secrets and personal paths are reported without matching values',()=>{
 const secret=['sk','proj', 'A5r9B2c8D4e1F7g3H6j0K8m2N5p9Q4s6'].join('-');
 const folder=['C:','Users','private-person','project'].join('/');
 const found=scanPublicFile('app.mjs',source(`const apiKey='${secret}';\nconst folder='${folder}';`));
 assert.ok(found.some(x=>x.code==='PROVIDER_CREDENTIAL'));assert.ok(found.some(x=>x.code==='PERSONAL_WINDOWS_PATH'));
 assert.ok(!JSON.stringify(found).includes(secret));assert.ok(!JSON.stringify(found).includes('private-person'));
 assert.deepEqual(scanPublicFile('tests/example.test.mjs',source("const apiKey='vanta-test-key'; const path='C:/Users/test-user/app';")),[]);
 assert.ok(scanPublicFile('tests/example.test.mjs',source(`const value='${secret}';`)).length,'test files are not blanket-exempt');
});
test('known local values detect credentials without a recognizable provider prefix',()=>{
 const secret=['local','opaque','credential','value'].join('-');
 const found=scanPublicFile('app.js',source(`export default '${secret}'`),{knownSecrets:[secret]});
 assert.equal(found[0].code,'LOCAL_CREDENTIAL_MATCH');assert.ok(!JSON.stringify(found).includes(secret));
});
test('local credential comparison reads only named configuration and exact key file',async t=>{
 const root=await fixture(t);await mkdir(path.join(root,'data'));
 const secret=['opaque','local','api','credential'].join('-'),keyFile=path.join(root,'private-key.txt');await writeFile(keyFile,secret);
 await writeFile(path.join(root,'data/config.json'),JSON.stringify({cloud:{apiKey:secret},model:'unrelated-model-name'}));
 await writeFile(path.join(root,'data/knowledge-services.json'),JSON.stringify({apiKeyFile:keyFile}));
 assert.deepEqual(await loadLocalCredentialValues(root),[secret]);
 await writeFile(path.join(root,'data/config.json'),'invalid-json');await assert.rejects(loadLocalCredentialValues(root),/Cannot inspect local credential/);
});
test('the default checks the staged snapshot, not later unstaged changes',async t=>{
 const root=await fixture(t);await writeFile(path.join(root,'app.js'),'export const ok=true;');git(root,'add','app.js');
 const secret=['ghp','A7b8C9d0E1f2G3h4J5k6L7m8N9p0Q1r2S3t4'].join('_');await writeFile(path.join(root,'app.js'),`const value='${secret}';`);
 assert.equal((await checkPublicSource({root})).ok,true);git(root,'add','app.js');assert.equal((await checkPublicSource({root})).ok,false);
});
test('private files staged with force are rejected independently of ignore rules',async t=>{
 const root=await fixture(t);await mkdir(path.join(root,'data'));await writeFile(path.join(root,'data/config.json'),'{}');git(root,'add','data/config.json');
 const result=await checkPublicSource({root});assert.equal(result.ok,false);assert.equal(result.findings[0].code,'PRIVATE_FILE_TRACKED');
});
test('history still catches a secret removed from the latest revision',async t=>{
 const root=await fixture(t),filename=path.join(root,'app.js');
 const secret=['github','pat','A8b9C0d1E2f3G4h5J6k7L8m9N0p1Q2r3S4t5U6v7W8'].join('_');
 await writeFile(filename,`const value='${secret}';`);git(root,'add','app.js');git(root,'commit','-m','Initial fixture');
 await writeFile(filename,'export const clean=true;');git(root,'add','app.js');git(root,'commit','-m','Remove fixture');
 assert.equal((await checkPublicSource({root,ref:'HEAD'})).ok,true);
 const result=await checkPublicSource({root,history:true});assert.equal(result.ok,false);assert.equal(result.snapshots,2);assert.ok(result.findings.every(x=>x.commit));
 assert.ok(!JSON.stringify(result).includes(secret));
});
test('empty repositories and unsafe revisions fail instead of reporting success',async t=>{
 const root=await fixture(t);await assert.rejects(checkPublicSource({root}),/No tracked source/);await assert.rejects(checkPublicSource({root,history:true}),/no committed history/);await assert.rejects(checkPublicSource({root,ref:'--help'}),/Unsupported Git revision/);
});
