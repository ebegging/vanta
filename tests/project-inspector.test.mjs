import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdir,mkdtemp,writeFile,readFile,stat,rm,symlink,unlink} from 'node:fs/promises';
import {createProjectInspector} from '../tools/project-inspector.mjs';

async function fixture(t,files={},options={}){
 const parent=process.platform==='win32'&&await stat('E:/VantaBuildTools').catch(()=>null)?'E:/VantaBuildTools/project-inspector-tests':path.join(os.tmpdir(),'vanta-project-inspector-tests');await mkdir(parent,{recursive:true});const home=await mkdtemp(path.join(parent,'case-')),folder=path.join(home,'project');await mkdir(folder);
 t.after(async()=>{const relative=path.relative(path.resolve(parent),home);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));await rm(home,{recursive:true,force:true});});
 for(const [file,value]of Object.entries(files)){await mkdir(path.dirname(path.join(folder,file)),{recursive:true});await writeFile(path.join(folder,file),value);}
 const requests=[];const inspector=createProjectInspector({projectFolder:async project=>{requests.push(project);assert.equal(project,'sample');return folder;},projectType:async()=>options.type||'desktop',...options});return {home,folder,inspector,requests};
}

test('inspects actual project manifests, declared dependencies, commands and entry points without executing them',async t=>{
 const f=await fixture(t,{'package.json':JSON.stringify({name:'sample',version:'1.2.3',main:'main.cjs',scripts:{start:'electron .',test:'node --test',build:'electron-builder --win'},dependencies:{runtime:'^2'},optionalDependencies:{optional:'3'},peerDependencies:{peer:'4'},devDependencies:{electron:'45'}}),'vanta.project.json':JSON.stringify({projectType:'desktop',packaging:{entryPoint:'main.cjs'}}),'main.cjs':"require('fs').writeFileSync('must-not-execute.txt','no');throw Error('Must not run');",'node_modules/runtime/index.js':'Generated text','dist/app.exe':Buffer.from([0,1,2]),'.env':'KEY=private','notes.txt':'Useful source'});
 const report=await f.inspector.inspect('sample');assert.equal(report.manifests.package.name,'sample');assert.equal(report.manifests.package.version,'1.2.3');assert.deepEqual(report.scripts.map(value=>value.command),['electron .','node --test','electron-builder --win']);assert.deepEqual(report.dependencies.runtime.map(value=>value.name),['runtime','optional','peer']);assert.equal(report.dependencies.development[0].name,'electron');assert.ok(report.entryPoints.every(value=>value.file==='main.cjs'&&value.exists));assert.deepEqual(report.fileCounts,{source:4,generated:2,excluded:1});assert.equal(report.readiness.status,'inspected');assert.equal(report.readiness.functionalityVerified,false);assert.equal(report.readiness.dependenciesResolved,false);assert.deepEqual(report.errors,[]);assert.equal(await stat(path.join(f.folder,'must-not-execute.txt')).catch(()=>null),null);assert.equal(report.truncated,false);
});

test('reports raw requirements, constraint/include directives and static PEP621 metadata without resolving dependencies',async t=>{
 const f=await fixture(t,{'main.py':'raise RuntimeError("Must not execute")','requirements.txt':'# comment\nrequests>=2 # comment\n-c constraints.txt\n-r local.txt\n--index-url https://packages.invalid/simple\npkg @ https://files.invalid/pkg.whl#hash\ncontinued>=1 \\\n --hash=sha256:123\n','pyproject.toml':'[project]\nname="My Program"\nversion="1.0"\nrequires-python=">=3.12"\ndependencies = [\n "httpx>=0.27", # note\n \'rich>=13\',\n]\ndynamic=["readme"]\n[project.optional-dependencies]\nfast=["uvloop; sys_platform != \'win32\'"]\n[project.scripts]\nrun="my_app.main:main"\n[build-system]\nrequires=["setuptools>=70"]\n'},{type:'python'});
 const report=await f.inspector.inspect('sample');assert.equal(report.manifests.python.pyproject.metadata.name,'My Program');assert.equal(report.manifests.python.pyproject.resolved,false);assert.equal(report.manifests.python.requirements.resolved,false);assert.equal(report.dependencies.python.some(value=>value.kind==='constraint'&&value.requirement==='-c constraints.txt'),true);assert.equal(report.dependencies.python.some(value=>value.kind==='include'),true);assert.equal(report.dependencies.python.some(value=>value.requirement==='continued>=1 --hash=sha256:123'),true);assert.equal(report.dependencies.python.some(value=>value.requirement==='httpx>=0.27'),true);assert.equal(report.dependencies.python.some(value=>value.group==='fast'),true);assert.equal(report.scripts[0].command,'my_app.main:main');assert.equal(report.entryPoints[0].file,'main.py');assert.equal(report.warnings.some(value=>value.code==='PYPROJECT_DYNAMIC_METADATA'),true);assert.deepEqual(report.errors,[]);
});

test('literal project search covers extensionless files, templates, dotfiles and full mixed-newline matching lines',async t=>{
 const f=await fixture(t,{'Dockerfile':'FROM scratch\n# Target .* [x] literal\n','.gitignore':'# target .* [x] literal\n','.env.example':'TARGET=placeholder\n','src/app.js':'first\r\nTarget .* [x] literal\rthird\n','other.txt':'target only'});
 const report=await f.inspector.search({project:'sample',query:'.* [x]'});assert.deepEqual(report.matches.map(value=>[value.file,value.line,value.text]),[['.gitignore',1,'# target .* [x] literal'],['Dockerfile',2,'# Target .* [x] literal'],['src/app.js',2,'Target .* [x] literal']]);assert.equal(report.filesSearched,5);assert.equal(report.truncated,false);assert.equal(report.complete,true);assert.deepEqual(report.skipped,[]);const sensitive=await f.inspector.search({project:'sample',query:'Target',caseSensitive:true});assert.equal(sensitive.matches.length,2);
});

test('search retains arbitrarily long matching lines, late-file matches and more than the engine argument limit of matches',async t=>{
 const long='x'.repeat(350000)+' needle '+ 'y'.repeat(100000),many=130001;const f=await fixture(t,{'long.txt':long,'many.txt':('needle\n').repeat(many),'late.txt':('unmatched data '.repeat(100)+'\n').repeat(5000)+'LAST needle value'});
 const report=await f.inspector.search({project:'sample',query:'needle',caseSensitive:true});assert.equal(report.matches.length,many+2);assert.equal(report.matches.find(value=>value.file==='long.txt').text,long);assert.deepEqual(report.matches.find(value=>value.file==='late.txt'),{file:'late.txt',line:5001,text:'LAST needle value'});assert.equal(report.filesSearched,3);assert.equal(report.truncated,false);assert.deepEqual(report.skipped,[]);
});

test('chunk boundaries preserve a split CRLF separator and multibyte UTF8 code point',async t=>{
 const f=await fixture(t,{'boundary.txt':'x'.repeat(65535)+'\r\nneedle first\rneedle second\n','unicode.txt':'x'.repeat(65535)+'😀 needle unicode\n'}),report=await f.inspector.search({project:'sample',query:'needle'});
 assert.deepEqual(report.matches.filter(value=>value.file==='boundary.txt'),[{file:'boundary.txt',line:2,text:'needle first'},{file:'boundary.txt',line:3,text:'needle second'}]);assert.equal(report.matches.find(value=>value.file==='unicode.txt').text,'x'.repeat(65535)+'😀 needle unicode');assert.deepEqual(report.skipped,[]);
});

test('binary and malformed UTF8 files contribute no partial matches while credential and runtime-private paths stay protected',async t=>{
 const invalid=Buffer.concat([Buffer.from(('needle\n').repeat(18000)),Buffer.from([0xff])]),binary=Buffer.concat([Buffer.from('needle\n'),Buffer.from([0])]);
 const f=await fixture(t,{'normal.txt':'needle','.env':'needle private','credentials.json':'needle private','server.key':'needle private','valid-utf8.bin':'needle binaryextension','nul.txt':binary,'invalid.txt':invalid,'.vanta-runtime/instance.json':'needle control token','.git/config':'needle git credential','.env.sample':'needle template'});
 const report=await f.inspector.search({project:'sample',query:'needle',includeGenerated:true});assert.deepEqual(report.matches.map(value=>value.file),['.env.sample','normal.txt']);assert.equal(report.skipped.some(value=>value.file==='invalid.txt'&&value.reason==='INVALID_UTF8'),true);assert.equal(report.skipped.some(value=>value.file==='nul.txt'&&value.reason==='BINARY_CONTENT'),true);for(const name of ['.env','credentials.json','server.key'])assert.equal(report.skipped.some(value=>value.file===name&&value.reason==='protected_file'),true);assert.equal(report.skipped.some(value=>value.file==='.vanta-runtime/'&&value.reason==='protected_directory'),true);assert.equal(report.skipped.some(value=>value.file==='.git/'&&value.reason==='protected_directory'),true);assert.equal(report.matches.some(value=>value.text.includes('private')),false);assert.equal(report.complete,true);
});

test('generated trees are optional, counts have an explicit scope and a caller path policy remains enforced',async t=>{
 const f=await fixture(t,{'source.txt':'needle','custom-private.json':'needle secret','dist/output.txt':'needle generated','node_modules/lib/file.js':'needle module','venv/lib/code.py':'needle environment','__pycache__/code.txt':'needle cache','.vanta-runtime/state.txt':'needle private'},{readablePath:file=>file!=='custom-private.json'});
 const normal=await f.inspector.search({project:'sample',query:'needle'});assert.deepEqual(normal.matches.map(value=>value.file),['source.txt']);assert.equal(normal.skipped.some(value=>value.reason==='generated_directory'),true);const included=await f.inspector.search({project:'sample',query:'needle',includeGenerated:true});assert.equal(included.matches.length,5);assert.equal(included.matches.some(value=>value.file==='custom-private.json'),false);const inspection=await f.inspector.inspect('sample');assert.deepEqual(inspection.fileCounts,{source:1,generated:4,excluded:1});assert.equal(inspection.excludedDirectories,1);assert.match(inspection.fileCountScope,/Protected\/unreadable directory contents are not counted/);
});

test('source symlinks and outside entry points never expose another folder',async t=>{
 const f=await fixture(t,{'package.json':JSON.stringify({name:'sample',main:'../outside/private.txt'}),'inside.txt':'needle inside'}),outside=path.join(f.home,'outside');await mkdir(outside);await writeFile(path.join(outside,'private.txt'),'needle outside secret');await symlink(outside,path.join(f.folder,'linked'),process.platform==='win32'?'junction':'dir');
 const report=await f.inspector.search({project:'sample',query:'needle',includeGenerated:true});assert.deepEqual(report.matches.map(value=>value.text),['needle inside']);assert.equal(report.skipped.some(value=>value.file==='linked'&&value.reason==='symlink'),true);const inspection=await f.inspector.inspect('sample');assert.equal(inspection.entryPoints[0].exists,false);assert.equal(inspection.entryPoints[0].pathValid,false);assert.equal(inspection.warnings.some(value=>value.code==='ENTRY_OUTSIDE_PROJECT'),true);
});

test('invalid JSON and unsupported Python metadata stay explicit instead of inventing scripts or dependencies',async t=>{
 const f=await fixture(t,{'package.json':'{"scripts":','vanta.project.json':'null','pyproject.toml':'[project]\ndependencies=["a" "b"]\nversion=get_version()\n[tool.poetry.dependencies]\npython="^3.12"\n'},{type:'python'}),report=await f.inspector.inspect('sample');assert.equal(report.errors.length,2);assert.equal(report.readiness.status,'needs_correction');assert.equal(report.readiness.functionalityVerified,false);assert.equal(report.dependencies.python.length,0);assert.equal(report.scripts.length,0);assert.ok(report.warnings.filter(value=>value.code==='PYPROJECT_UNPARSED').length>=2);assert.equal(report.warnings.some(value=>value.code==='PYPROJECT_UNSUPPORTED_SECTION'),true);
});

test('an unavailable type resolver cannot prevent inspection or repair searches of an invalid project manifest',async t=>{
 const f=await fixture(t,{'vanta.project.json':'{"projectType":broken-json}','src/repair.js':'const repairMarker=true;'},{projectType:async()=>{throw Error('Project manifest has invalid JSON.');}}),report=await f.inspector.inspect('sample');
 assert.equal(report.projectType,'unknown');assert.equal(report.errors.some(value=>value.file==='vanta.project.json'&&value.code==='INVALID_MANIFEST'),true);assert.equal(report.warnings.some(value=>value.code==='PROJECT_TYPE_UNAVAILABLE'),true);assert.equal(report.readiness.status,'needs_correction');
 const searched=await f.inspector.search({project:'sample',query:'repairMarker'});assert.equal(searched.projectType,'unknown');assert.deepEqual(searched.matches,[{file:'src/repair.js',line:1,text:'const repairMarker=true;'}]);assert.equal(searched.warnings[0].code,'PROJECT_TYPE_UNAVAILABLE');assert.equal(searched.complete,true);
});

test('redaction is explicit, unsafe projects are rejected before resolution, and changed sources are incomplete',async t=>{
 const f=await fixture(t,{'source.txt':'needle SECRET_VALUE'},{redact:value=>value.replaceAll('SECRET_VALUE','[redacted]')});const report=await f.inspector.search({project:'sample',query:'SECRET_VALUE'});assert.equal(report.matches[0].text,'needle [redacted]');assert.equal(report.query,'[redacted]');assert.equal(report.redacted,true);await assert.rejects(f.inspector.search({project:'../outside',query:'needle'}),/project slug/);await assert.rejects(f.inspector.search({project:'sample',query:''}),/non-empty/);assert.deepEqual(f.requests,['sample']);
 const changing=await fixture(t,{'remove.txt':'needle before'},{readablePath:async file=>{await unlink(path.join(changing.folder,file));return true;}});const changed=await changing.inspector.search({project:'sample',query:'needle'});assert.equal(changed.matches.length,0);assert.equal(changed.complete,false);assert.equal(changed.skipped[0].reason,'ENOENT');assert.equal(changed.truncated,false);
});

test('application inspection reports optional metadata absence and real Node entry points without inventing files',async t=>{
 const f=await fixture(t,{'server.mjs':'throw Error("Must not execute");','public/index.html':'<title>Application interface</title>','package.json':JSON.stringify({name:'application',scripts:{start:'node --enable-source-maps src/main.mjs',dev:'node --watch "src/local server.mjs"',test:'node --test'},dependencies:{playwright:'1',jsdom:'1'}}),'src/main.mjs':'throw Error("Must not execute");','src/local server.mjs':'throw Error("Must not execute");'},{type:'application'});
 const report=await f.inspector.inspect('sample');assert.equal(report.projectType,'application');assert.deepEqual(report.optionalManifests,[{file:'vanta.project.json',exists:false,required:false}]);assert.equal(report.manifests.vanta,undefined);
 assert.deepEqual(report.entryPoints.map(item=>[item.file,item.kind,item.exists]),[['server.mjs','node-server',true],['src/main.mjs','node-launch',true],['src/local server.mjs','node-launch',true]]);
 assert.equal(report.readiness.functionalityVerified,false);assert.deepEqual(report.errors,[]);assert.equal(await stat(path.join(f.folder,'vanta.project.json')).catch(()=>null),null);
});

test('optional details evidence is exposed and its entry paths are independently checked',async t=>{
 const details={projectType:'application',manifestPresent:false,evidence:[{kind:'node_sea',file:'tools/unified-bootstrap.mjs',detail:'Packaged application source.'}],entryPoints:[{file:'server.mjs',kind:'node-server',source:'existing source',exists:false},{file:'missing.mjs',kind:'node-launch',source:'claimed source',exists:true}]};
 const f=await fixture(t,{'server.mjs':'// actual application source'},{projectDetails:async()=>details});
 const report=await f.inspector.inspect('sample');assert.equal(report.projectType,'application');assert.deepEqual(report.typeEvidence,details.evidence);assert.deepEqual(report.entryPoints,[{file:'server.mjs',kind:'node-server',source:'existing source',exists:true,pathValid:true}]);
 const search=await f.inspector.search({project:'sample',query:'actual'});assert.equal(search.projectType,'application');assert.equal(Object.hasOwn(search,'typeDetails'),false);
});

test('Node launch discovery never evaluates commands or follows outside and linked targets',async t=>{
 const f=await fixture(t,{'package.json':JSON.stringify({scripts:{start:'node ../outside/server.mjs',dev:'node linked/server.mjs',serve:'node -e "throw Error(1)"',server:'node absent.mjs',cli:'node server.mjs && node generated.mjs'}}),'server.mjs':'// existing server'},{type:'application'}),outside=path.join(f.home,'outside');await mkdir(outside);await writeFile(path.join(outside,'server.mjs'),'// outside source');await symlink(outside,path.join(f.folder,'linked'),process.platform==='win32'?'junction':'dir');
 const report=await f.inspector.inspect('sample');assert.ok(report.entryPoints.some(item=>item.file==='server.mjs'&&item.exists));assert.ok(report.entryPoints.some(item=>item.file==='../outside/server.mjs'&&!item.exists&&!item.pathValid));assert.ok(report.warnings.some(item=>item.code==='ENTRY_OUTSIDE_PROJECT'));
 assert.ok(!report.entryPoints.some(item=>['linked/server.mjs','absent.mjs','generated.mjs'].includes(item.file)));assert.equal(await stat(path.join(f.folder,'generated.mjs')).catch(()=>null),null);
});

test('present optional metadata is reported without changing declared manifest inspection',async t=>{
 const f=await fixture(t,{'vanta.project.json':JSON.stringify({projectType:'application'}),'package.json':JSON.stringify({scripts:{test:'node --test'}})},{type:'application'}),report=await f.inspector.inspect('sample');assert.deepEqual(report.optionalManifests,[{file:'vanta.project.json',exists:true,required:false}]);assert.equal(report.manifests.vanta.projectType,'application');assert.deepEqual(report.entryPoints,[]);
});

test('resolved package main preserves its declaration and independently verifies the canonical entry',async t=>{
  const details={projectType:'desktop',entryPoints:[{file:'lib/index.js',kind:'javascript-main',source:'package.json#main',exists:true}]};
  const f=await fixture(t,{'package.json':JSON.stringify({main:'./lib',devDependencies:{electron:'1'}}),'lib/index.js':'throw Error("Must not execute");'},{projectDetails:async()=>details});
  const report=await f.inspector.inspect('sample');assert.equal(report.manifests.package.main,'./lib');assert.deepEqual(report.entryPoints,[{file:'lib/index.js',kind:'desktop-main',source:'package.json#main',exists:true,pathValid:true}]);assert.deepEqual(report.warnings,[]);
  await unlink(path.join(f.folder,'lib/index.js'));
  const changed=await f.inspector.inspect('sample');assert.equal(changed.entryPoints[0].exists,false);assert.equal(changed.readiness.functionalityVerified,false);
});
