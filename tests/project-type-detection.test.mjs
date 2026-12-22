import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {inferRequestedProjectType,inspectProjectType,PROJECT_TYPES} from '../tools/project-types.mjs';

async function fixture(t,files={}){
  const base=await mkdtemp(path.join(os.tmpdir(),'vanta-project-type-')),folder=path.join(base,'project');await mkdir(folder);
  for(const [name,content]of Object.entries(files)){const filename=path.join(folder,...name.split('/'));await mkdir(path.dirname(filename),{recursive:true});await writeFile(filename,typeof content==='object'?JSON.stringify(content):content);}
  t.after(async()=>{assert.equal(path.dirname(path.resolve(base)),path.resolve(os.tmpdir()));assert.match(path.basename(base),/^vanta-project-type-/);await rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  return {base,folder,inspect:()=>inspectProjectType(folder)};
}

test('request inference preserves clear targets and keeps ambiguous or Node service requests as applications',()=>{
  for(const [objective,expected]of [
    ['Build a Windows desktop program for tracking expenses.','desktop'],
    ['Build a Windows executable for tracking expenses.','desktop'],
    ['Build a Python program for processing local CSV files.','python'],
    ['Package this Python program as an executable.','python'],
    ['Build a responsive website with a public homepage.','website'],
    ['Build a website with a Python backend and a browser dashboard.','website'],
    ['Build a Node.js backend service with a public HTML dashboard.','application'],
    ['Create a Node CLI for generating HTML reports.','application'],
    ['Create a CLI for generating HTML reports.','application'],
    ['Build a Python program that generates HTML reports.','python'],
    ['Build a basic HTML page.','website'],
    ['Build an Electron app with a Node.js backend.','desktop'],
    ['Improve Vanta and fix the errors.','application'],
    ['Continue working on this project.','application'],
    ['Build an application.','application'],['','application']
  ])assert.equal(inferRequestedProjectType('auto',objective),expected,objective);
  for(const type of PROJECT_TYPES)assert.equal(inferRequestedProjectType(type,'Build a different kind of project.'),type);
  assert.throws(()=>inferRequestedProjectType('invented','Build a website.'),/Choose desktop, python, website, application or auto/);
});

test('actual Vanta architecture is an application despite public HTML and optional browser dependencies',async t=>{
  const files={'server.mjs':'// Node HTTP application\n','tools/unified-bootstrap.mjs':'// Node SEA bootstrap\n','tools/build-unified.mjs':'// SEA build entry\n','public/index.html':'<title>Application interface</title>','package.json':{name:'vanta-vision-research-optional',type:'module',dependencies:{playwright:'1',jsdom:'1'},scripts:{test:'node --test tests/*.test.mjs','browser:install':'playwright install chromium'}}};
  const f=await fixture(t,files),before=await readdir(f.folder),report=await f.inspect();assert.equal(report.projectType,'application');assert.equal(report.manifestPresent,false);assert.ok(report.evidence.some(item=>item.kind==='node_sea'));assert.ok(report.entryPoints.some(item=>item.file==='server.mjs'&&item.exists));assert.deepEqual(await readdir(f.folder),before);assert.equal(await readFile(path.join(f.folder,'vanta.project.json')).catch(error=>error.code==='ENOENT'?null:Promise.reject(error)),null);
});

test('explicit existing metadata supports application and remains authoritative',async t=>{
  for(const type of PROJECT_TYPES){const f=await fixture(t,{'vanta.project.json':{version:1,projectType:type},'server.mjs':'// server','index.html':'<title>Root browser document</title>'}),report=await f.inspect();assert.equal(report.projectType,type);assert.equal(report.manifestPresent,true);assert.equal(report.evidence.at(-1).kind,'explicit_manifest');}
});

test('Electron, Node CLI and Node server evidence takes precedence over HTML assets',async t=>{
  for(const [files,expected,kind]of [
    [{'package.json':{main:'main.cjs',devDependencies:{electron:'1'}},'main.cjs':'// native entry','index.html':'<title>Native UI</title>'},'desktop','electron_dependency'],
    [{'package.json':{bin:{tool:'bin/tool.mjs'}},'bin/tool.mjs':'// CLI','index.html':'<title>CLI docs</title>'},'application','node_cli'],
    [{'server.js':'// server','index.html':'<title>Server UI</title>'},'application','node_server'],
    [{'package.json':{scripts:{start:'node src/main.mjs'}},'src/main.mjs':'// application','public/index.html':'<title>App UI</title>'},'application','node_runtime_script']
  ]){const f=await fixture(t,files),report=await f.inspect();assert.equal(report.projectType,expected);assert.ok(report.evidence.some(item=>item.kind===kind));}
});

test('Python metadata and source remain Python even with browser assets',async t=>{
  for(const files of [{'main.py':'print("local")\n','index.html':'<title>Template</title>'},{'pyproject.toml':'[project]\nname="processor"\n','public/index.html':'<title>Template</title>'}]){const f=await fixture(t,files),report=await f.inspect();assert.equal(report.projectType,'python');assert.equal(report.manifestPresent,false);}
});

test('static root documents and explicit frontend frameworks establish websites',async t=>{
  for(const files of [{'index.html':'<title>Static site</title>'},{'package.json':{scripts:{dev:'vite --host',build:'vite build'},devDependencies:{vite:'1'}}},{'package.json':{dependencies:{next:'1',react:'1'},scripts:{dev:'next dev'}}},{'package.json':{scripts:{start:'ng serve'}}}]){const f=await fixture(t,files),report=await f.inspect();assert.equal(report.projectType,'website');assert.notEqual(report.evidence.at(-1).kind,'unknown');}
});

test('optional browser libraries, public-only HTML and unknown source do not imply a website',async t=>{
  for(const files of [{},{'public/index.html':'<title>Unidentified interface</title>'},{'package.json':{dependencies:{react:'1',playwright:'1',jsdom:'1'},scripts:{test:'node --test','browser:install':'playwright install chromium'}}},{'library.js':'export const value=1;'}]){const f=await fixture(t,files),report=await f.inspect();assert.equal(report.projectType,'application');assert.ok(report.evidence.some(item=>item.kind==='unknown'));assert.equal(report.manifestPresent,false);}
});

test('invalid metadata and unsafe package entry points fail without following external paths',async t=>{
  for(const files of [{'vanta.project.json':'{broken'},{'vanta.project.json':'null'},{'vanta.project.json':{projectType:'invented'}},{'package.json':'[]'},{'package.json':{main:'../outside.mjs'}},{'package.json':{bin:'C:/outside.mjs'}}]){const f=await fixture(t,files);await assert.rejects(f.inspect(),/invalid JSON|JSON object|invalid project type|unsafe entry-point/);}
  const directory=await fixture(t);await mkdir(path.join(directory.folder,'vanta.project.json'));await assert.rejects(directory.inspect(),/regular file/);
});

test('symbolic-link metadata and entry-point parents are rejected without reading the target',async t=>{
  const f=await fixture(t,{'package.json':{main:'linked/main.mjs'}}),outside=path.join(f.base,'outside');await mkdir(outside);await writeFile(path.join(outside,'main.mjs'),'// external source');
  await symlink(outside,path.join(f.folder,'linked'),process.platform==='win32'?'junction':'dir');await assert.rejects(f.inspect(),/symbolic links or junctions/);
  const metadata=await fixture(t);await symlink(outside,path.join(metadata.folder,'vanta.project.json'),process.platform==='win32'?'junction':'dir');await assert.rejects(metadata.inspect(),/symbolic links or junctions/);
});

test('unrelated conventional path shapes do not prevent source-based classification',async t=>{
  const python=await fixture(t,{'main.py':'raise RuntimeError("Must not execute")','src':'ordinary project data'});
  assert.equal((await python.inspect()).projectType,'python');
  const server=await fixture(t,{'server.mjs':'throw Error("Must not execute");','tools':'ordinary project data'}),serverReport=await server.inspect();
  assert.equal(serverReport.projectType,'application');assert.equal(serverReport.evidence.at(-1).kind,'node_server');
  const website=await fixture(t,{'index.html':'<title>Static website</title>','src':'ordinary project data'});
  for(const directory of ['server.js','main.py','setup.py','pyproject.toml'])await mkdir(path.join(website.folder,directory));
  assert.equal((await website.inspect()).projectType,'website');
});

test('package main resolves safe directory indexes and extensionless files without executing them',async t=>{
  for(const [main,target]of [['lib','lib/index.js'],['./lib/','lib/index.js'],['src/start','src/start.js'],['.','index.js'],['./','index.js']]){
    const f=await fixture(t,{'package.json':{main,devDependencies:{electron:'1'}},[target]:'throw Error("Inspection must never load this entry");','index.html':'<title>Native UI</title>'});
    assert.equal(createRequire(path.join(f.folder,'package.json')).resolve(f.folder),path.join(f.folder,...target.split('/')));
    const report=await f.inspect();assert.equal(report.projectType,'desktop');assert.deepEqual(report.entryPoints,[{file:target,kind:'javascript-main',source:'package.json#main',exists:true}]);
  }
});

test('permissive conventional probes and package main resolution preserve strict declared-path and link checks',async t=>{
  for(const declaration of [{bin:'entry'},{main:'src/entry'},null]){
    const files=declaration?{'package.json':declaration}: {'vanta.project.json':{projectType:'application',packaging:{entryPoint:'entry'}}};
    const f=await fixture(t,files);
    if(declaration?.main)await writeFile(path.join(f.folder,'src'),'not a directory');else await mkdir(path.join(f.folder,'entry'));
    await assert.rejects(f.inspect(),/regular directory|regular file/);
  }
  for(const main of [undefined,'lib','lib/index']){
    const f=await fixture(t,main?{'package.json':{main}}:{'main.py':'print("local")'}),outside=path.join(f.base,'outside');await mkdir(outside);await writeFile(path.join(outside,'index.js'),'throw Error("Must not execute");');
    await symlink(outside,path.join(f.folder,main?'lib':'src'),process.platform==='win32'?'junction':'dir');
    await assert.rejects(f.inspect(),/symbolic links or junctions/);
  }
});
