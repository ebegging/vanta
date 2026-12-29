import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,readdir,lstat,rm,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createGitAgent,GIT_TOOLS} from '../tools/git-agent.mjs';
import {createPythonProjectTemplates,PYTHON_CI_TOOL} from '../tools/python-project-templates.mjs';

const parent=path.join(tmpdir(),'vanta-git-ci-tests');
async function fixture(t){await mkdir(parent,{recursive:true});const folder=await mkdtemp(path.join(parent,'case-'));t.after(async()=>{assert.equal(path.dirname(path.resolve(folder)).toLowerCase(),path.resolve(parent).toLowerCase());assert.match(path.basename(folder),/^case-/);assert.equal((await lstat(folder)).isSymbolicLink(),false);await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:50});});return folder;}
function git(folder,...args){const result=spawnSync('git',['-C',folder,...args],{windowsHide:true,encoding:'utf8'});assert.equal(result.status,0,result.stderr||result.stdout);return result.stdout;}
const gitAvailable=spawnSync('git',['--version'],{windowsHide:true}).status===0;
const identity={authorName:'Vanta isolated fixture',authorEmail:'fixture@example.invalid'};

test('Git tools operate on the original repository and commit explicit files without including unrelated staged edits',{skip:!gitAvailable},async t=>{
 const folder=await fixture(t),agent=createGitAgent({home:folder});const run=(action,args={})=>agent.execute('git_repository',{action,...args},{folder,runEnabled:true});
 assert.equal((await run('init')).success,true);await writeFile(path.join(folder,'main.py'),'print("original")\n');await writeFile(path.join(folder,'unrelated.txt'),'old\n');
 assert.equal((await run('commit',{paths:['main.py','unrelated.txt'],message:'Initial fixture',...identity})).success,true);
 await writeFile(path.join(folder,'unrelated.txt'),'user staged work\n');git(folder,'add','--','unrelated.txt');const stagedBefore=git(folder,'show',':unrelated.txt');
 await writeFile(path.join(folder,'main.py'),'print("improved")\n');await writeFile(path.join(folder,'new.py'),'value = 42\n');
 assert.equal((await run('branch',{name:'vanta/python-tooling'})).success,true);
 const commit=await run('commit',{paths:['main.py','new.py'],message:'Implement only requested files',...identity});assert.equal(commit.success,true,commit.error);assert.match(commit.commit,/^[a-f0-9]{40}$/);
 assert.equal(git(folder,'show',':unrelated.txt'),stagedBefore);assert.equal(git(folder,'show','HEAD:unrelated.txt'),'old\n');assert.match(git(folder,'diff','--cached','--name-only'),/unrelated.txt/);
 assert.deepEqual(git(folder,'show','--format=','--name-only','HEAD').trim().split(/\r?\n/).sort(),['main.py','new.py']);
 assert.equal((await agent.status(folder)).atRepositoryRoot,true);assert.equal((await run('tag',{name:'v0.1.0',message:'Verified fixture',...identity})).success,true);assert.match((await run('log')).stdout,/Implement only requested files/);
 assert.ok(!(await readdir(folder)).some(name=>/copy|worktree/i.test(name)));
});

test('Git mutations require Run and cannot widen paths or silently operate on a parent repository',{skip:!gitAvailable},async t=>{
 const folder=await fixture(t),agent=createGitAgent({home:folder});await agent.execute('git_repository',{action:'init'},{folder,runEnabled:true});
 const denied=await agent.execute('git_repository',{action:'branch',name:'nope'},{folder,runEnabled:false});assert.equal(denied.status,'needs_context');
 for(const value of ['../outside','.','.git/config',path.resolve(folder,'absolute.py')])await assert.rejects(agent.execute('git_repository',{action:'commit',paths:[value],message:'Nope'},{folder,runEnabled:true}),/relative|inside|\.git|explicit/);
 const child=path.join(folder,'child');await mkdir(child);const result=await agent.execute('git_repository',{action:'status'},{folder:child,runEnabled:false});assert.equal(result.success,false);assert.equal(result.status,'needs_context');
});

test('explicit nested project initialization preserves the parent repository and its staged files',{skip:!gitAvailable},async t=>{
 const parent=await fixture(t),agent=createGitAgent({home:parent});await agent.execute('git_repository',{action:'init'},{folder:parent,runEnabled:true});
 await writeFile(path.join(parent,'keep.txt'),'parent source\n');git(parent,'add','keep.txt');const staged=git(parent,'ls-files','--stage'),config=await readFile(path.join(parent,'.git/config'));
 const folder=path.join(parent,'projects/child');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'main.py'),'value = 1\n');
 const denied=await agent.execute('git_repository',{action:'status'},{folder,runEnabled:true});assert.equal(denied.success,false);assert.equal(denied.executed,false);assert.equal(denied.code,'GIT_PARENT_REPOSITORY');assert.equal(denied.nextTool.arguments.action,'init');
 assert.equal((await agent.execute('git_repository',{action:'init'},{folder,runEnabled:false})).success,false);assert.equal(await lstat(path.join(folder,'.git')).catch(()=>null),null);
 const initialized=await agent.execute('git_repository',{action:'init'},{folder,runEnabled:true});assert.equal(initialized.success,true,initialized.error);assert.equal((await agent.status(folder)).atRepositoryRoot,true);
 assert.equal(git(parent,'ls-files','--stage'),staged);assert.deepEqual(await readFile(path.join(parent,'.git/config')),config);
 assert.equal((await agent.execute('git_repository',{action:'status'},{folder,runEnabled:false})).success,true);
});

test('Python CI generation preserves original source and conflicting configuration, appends ignores, and emits real helper code',async t=>{
 const folder=await fixture(t);await writeFile(path.join(folder,'main.py'),'print("source stays original")\n');await writeFile(path.join(folder,'requirements.txt'),'requests==2.32.5\n');await writeFile(path.join(folder,'.gitignore'),'custom-existing/\n');
 const original=await readFile(path.join(folder,'main.py')),generator=createPythonProjectTemplates(),generated=await generator.generate({folder,name:'FixtureApp'});assert.equal(generated.success,true);assert.equal(generated.ciReady,false);assert.equal(generated.requiresSetup.length,2);
 assert.deepEqual(await readFile(path.join(folder,'main.py')),original);assert.equal(await readFile(path.join(folder,'requirements.txt'),'utf8'),'requests==2.32.5\n');assert.match(await readFile(path.join(folder,'.gitignore'),'utf8'),/^custom-existing\/\n/);
 const worker=path.join(folder,'tools/vanta_ci.py'),compiled=spawnSync(process.platform==='win32'?'py':'python3',process.platform==='win32'?['-3','-m','py_compile',worker]:['-m','py_compile',worker],{windowsHide:true,encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
 const workflow=await readFile(path.join(folder,'.github/workflows/python-windows.yml'),'utf8');assert.match(workflow,/\$\{\{ matrix\.backend \}\}/);assert.ok(!workflow.includes('__DOLLAR__'));assert.match(workflow,/--require-hashes/);assert.match(workflow,/needs: build/);assert.match(workflow,/refs\/tags\/v/);assert.ok(!workflow.includes('continue-on-error'));
 const configPath=path.join(folder,'.vanta-python-ci.json'),custom=JSON.parse(await readFile(configPath,'utf8'));custom.smoke.args=['--self-test','--report','{report}'];await writeFile(configPath,JSON.stringify(custom));
 const again=await generator.generate({folder,name:'FixtureApp'});assert.equal(again.success,false);assert.ok(again.conflicts.includes('.vanta-python-ci.json'));assert.deepEqual(JSON.parse(await readFile(configPath,'utf8')).smoke.args,custom.smoke.args);
 assert.equal(PYTHON_CI_TOOL.function.name,'python_ci_generate');assert.ok(GIT_TOOLS[0].function.parameters.properties.action.enum.includes('commit'));
});

test('generated helpers reject missing locks/contracts and changed artifacts instead of inventing build verification',async t=>{
 const folder=await fixture(t);await writeFile(path.join(folder,'main.py'),'print("fixture")\n');await createPythonProjectTemplates().generate({folder});
 const run=(...args)=>spawnSync(process.platform==='win32'?'py':'python3',...(process.platform==='win32'?[['-3',path.join(folder,'tools/vanta_ci.py'),...args]]:[[path.join(folder,'tools/vanta_ci.py'),...args]]),{cwd:folder,windowsHide:true,encoding:'utf8'});
 const locks=run('lock','--backend','all');assert.notEqual(locks.status,0);assert.match(locks.stderr,/virtual environment|pip-tools/);
 const target=path.join(folder,'dist/test');await mkdir(target,{recursive:true});const exe=path.join(target,'VantaApp.exe');await writeFile(exe,'original artifact');const digest=createHash('sha256').update('original artifact').digest('hex');
 const manifest=path.join(folder,'dist/artifact.json');await writeFile(manifest,JSON.stringify({schema:1,name:'VantaApp',backend:'pyinstaller',executable:exe,bundleRoot:target,files:[{path:'VantaApp.exe',sha256:digest,bytes:17}]}));
 const missing=run('smoke','--manifest',manifest);assert.notEqual(missing.status,0);assert.match(missing.stderr,/contract|argument|report/i);
 await writeFile(exe,'outside change');const stale=run('archive','--manifest',manifest,'--commit','abcd1234');assert.notEqual(stale.status,0);assert.match(stale.stderr,/changed after build/);assert.equal(await lstat(path.join(folder,'release')).catch(()=>null),null);
});

test('generated smoke and archive helpers verify a real process report and preserve a full folder bundle',{skip:process.platform!=='win32'},async t=>{
 const folder=await fixture(t),app=path.join(folder,'main.py');await writeFile(app,'import argparse,json\nfrom pathlib import Path\np=argparse.ArgumentParser();p.add_argument("--self-test",action="store_true");p.add_argument("--report",required=True);a=p.parse_args()\nPath(a.report).write_text(json.dumps({"passed":True,"checks":[{"name":"actual arithmetic","passed":2+3==5}]}),encoding="utf-8")\n');
 const shared={packaging:{name:'FixtureApp',entryPoint:'main.py',smoke:{args:['{project}/main.py','--self-test','--report','{report}'],report:'file',timeoutMs:120000}}};await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify(shared));await createPythonProjectTemplates().generate({folder});const cfg=JSON.parse(await readFile(path.join(folder,'.vanta-python-ci.json'),'utf8'));assert.deepEqual(cfg.smoke,shared.packaging.smoke);
 const bundle=path.join(folder,'dist/bundle');await mkdir(path.dirname(bundle),{recursive:true});const environment=spawnSync('py',['-3','-m','venv','--without-pip','--copies',bundle],{windowsHide:true,encoding:'utf8'});assert.equal(environment.status,0,environment.stderr);
 const exe=path.join(bundle,'Scripts/python.exe');await writeFile(path.join(bundle,'required-data.txt'),'real bundled fixture data');const files=[];async function walk(relative=''){for(const entry of await readdir(path.join(bundle,relative),{withFileTypes:true})){const name=relative?relative+'/'+entry.name:entry.name;if(entry.isDirectory())await walk(name);else if(entry.isFile())files.push({path:name,sha256:createHash('sha256').update(await readFile(path.join(bundle,name))).digest('hex')});}}await walk();
 const manifest=path.join(folder,'dist/artifact.json');await writeFile(manifest,JSON.stringify({schema:1,name:'FixtureApp',backend:'pyinstaller',executable:exe,bundleRoot:bundle,files}));
 const run=(...args)=>spawnSync('py',['-3',path.join(folder,'tools/vanta_ci.py'),...args],{cwd:folder,windowsHide:true,encoding:'utf8'});
 const smoke=run('smoke','--manifest',manifest);assert.equal(smoke.status,0,smoke.stderr||smoke.stdout);const proof=JSON.parse(await readFile(path.join(folder,'reports/verified-pyinstaller.json'),'utf8'));assert.equal(proof.passed,true);assert.equal(proof.checks[0].name,'actual arithmetic');
 const archived=run('archive','--manifest',manifest,'--commit','0123456789abcdef');assert.equal(archived.status,0,archived.stderr);const release=await readdir(path.join(folder,'release'));assert.ok(release.some(name=>name.endsWith('.zip')));assert.ok(release.some(name=>name.endsWith('.sha256')));
 const zipped=spawnSync('py',['-3','-c','import sys,zipfile;print("|".join(zipfile.ZipFile(sys.argv[1]).namelist()))',path.join(folder,'release',release.find(name=>name.endsWith('.zip')))],{windowsHide:true,encoding:'utf8'});assert.equal(zipped.status,0,zipped.stderr);assert.match(zipped.stdout,/required-data.txt/);assert.match(zipped.stdout,/Scripts\/python.exe/);assert.match(zipped.stdout,/vanta-artifact.json/);
});

test('Python CI follows the shared project packaging manifest and permits only explicit CI overrides',async t=>{
 const folder=await fixture(t);await mkdir(path.join(folder,'src'));await writeFile(path.join(folder,'src/actual.py'),'print("original app")\n');await mkdir(path.join(folder,'assets'));await writeFile(path.join(folder,'assets/data.json'),'{}');
 const manifest={python:{version:'3.13'},packaging:{name:'Actual Desktop',version:'1.2.3',entryPoint:'src/actual.py',assets:[{source:'assets',target:'data'}],smoke:{args:['--self-test'],report:'stdout',timeoutMs:0},benchmark:{args:['--benchmark','--report','{report}'],report:'file',timeoutMs:30000}}};await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify(manifest));
 const generated=await createPythonProjectTemplates().generate({folder});assert.equal(generated.success,true);const configFile=path.join(folder,'.vanta-python-ci.json'),ci=JSON.parse(await readFile(configFile,'utf8'));for(const key of ['name','version','entryPoint','assets','smoke','benchmark'])assert.deepEqual(ci[key],manifest.packaging[key]);
 const read=()=>spawnSync(process.platform==='win32'?'py':'python3',[...(process.platform==='win32'?['-3']:[]),'-c','import runpy,json,sys; w=runpy.run_path(sys.argv[1]);print(json.dumps(w["config"]()))',path.join(folder,'tools/vanta_ci.py')],{cwd:folder,windowsHide:true,encoding:'utf8'});
 manifest.packaging.smoke.args=['--new-self-test'];await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify(manifest));let value=read();assert.equal(value.status,0,value.stderr);assert.deepEqual(JSON.parse(value.stdout).smoke.args,['--new-self-test']);
 ci.overrides={name:'CI Variant',smoke:{args:['--ci-self-test'],report:'stdout',timeoutMs:1000}};await writeFile(configFile,JSON.stringify(ci));value=read();assert.equal(value.status,0,value.stderr);assert.equal(JSON.parse(value.stdout).name,'CI Variant');assert.deepEqual(JSON.parse(value.stdout).smoke.args,['--ci-self-test']);
});
