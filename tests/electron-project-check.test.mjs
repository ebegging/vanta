import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {inspectElectronProject} from '../tools/electron-project-check.mjs';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtimeRoot=process.env.VANTA_RUNTIME_ROOT;
if(!runtimeRoot){const runtime=(await readdir(path.join(source,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(value=>value.isDirectory()&&value.name.startsWith('runtime-'));if(runtime)runtimeRoot=path.join(source,'.vanta-runtime',runtime.name);}
const parserAvailable=runtimeRoot&&await stat(path.join(runtimeRoot,'node_modules/playwright/lib/transform/babelBundle.js')).catch(()=>null);
const options={skip:parserAvailable?false:'Vanta bundled AST parser required'};
const baseMain="const {app,BrowserWindow,ipcMain}=require('electron');const path=require('node:path');const win=new BrowserWindow({webPreferences:{preload:path.join(__dirname,'preload.cjs')}});win.loadFile('index.html');\n";
const defaultManifest={name:'static-electron-fixture',main:'main.cjs',devDependencies:{electron:'1.0.0'}};
async function fixture(t,{manifest={},main=baseMain,preload="const {contextBridge,ipcRenderer}=require('electron');",renderer='',extra={},html='<script src="renderer.js"></script>'}={}){
 const parent=process.platform==='win32'&&await stat('E:/VantaBuildTools').catch(()=>null)?'E:/VantaBuildTools/electron-static-tests':path.join(os.tmpdir(),'vanta-electron-static-tests');await mkdir(parent,{recursive:true});const folder=await mkdtemp(path.join(parent,'case-'));
 t.after(async()=>{const relative=path.relative(path.resolve(parent),folder);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));await rm(folder,{recursive:true,force:true});});
 for(const [file,content]of Object.entries({'package.json':JSON.stringify({...defaultManifest,...manifest}),'main.cjs':main,'preload.cjs':preload,'renderer.js':renderer,'index.html':html,...extra})){await mkdir(path.dirname(path.join(folder,file)),{recursive:true});await writeFile(path.join(folder,file),content);}
 return {folder,check:other=>inspectElectronProject({folder,runtimeRoot,...other})};
}
const codes=result=>result.errors.map(value=>value.code);

test('detects undeclared runtime dependency, invoke/on mismatch, missing bridge methods and unbound event without executing source',options,async t=>{
 const f=await fixture(t,{main:baseMain+"require('fs').writeFileSync('must-not-run.txt','no');const browser=require('puppeteer');ipcMain.on('check-stock',event=>event.reply('stock',{}));ipcMain.on('stop-monitoring',()=>event.reply('status',{}));",preload:"const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('stockMonitor',{checkStock:()=>ipcRenderer.invoke('check-stock')});",renderer:"const {stockMonitor}=window;stockMonitor.startMonitoring();window.stockMonitor.stopMonitoring();"});
 // Electron's non-configurable contextBridge global also rejects the original
 // top-level destructuring declaration before any of these method calls run.
 const report=await f.check();assert.equal(report.checked,true);assert.equal(report.passed,false);assert.deepEqual(new Set(codes(report)),new Set(['ELECTRON_RUNTIME_DEPENDENCY_UNDECLARED','ELECTRON_IPC_EVENT_UNBOUND','ELECTRON_IPC_INVOKE_ON_MISMATCH','ELECTRON_BRIDGE_METHOD_MISSING','ELECTRON_BRIDGE_GLOBAL_REDECLARATION']));assert.equal(report.errors.filter(value=>value.code==='ELECTRON_BRIDGE_METHOD_MISSING').length,2);assert.equal(await stat(path.join(f.folder,'must-not-run.txt')).catch(()=>null),null);assert.match(report.scope,/No project code/);assert.deepEqual(report.analyzedFiles.sort(),['main.cjs','preload.cjs','renderer.js']);
});

test('valid handle/invoke and on/send interfaces pass while preserving event parameters and captures',options,async t=>{
 const f=await fixture(t,{main:baseMain+"ipcMain.handle('sum',async(event,args)=>args.a+args.b);ipcMain.on('begin',event=>{setTimeout(()=>event.reply('status',{}),1);});",preload:"const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('work',{sum:(a,b)=>ipcRenderer.invoke('sum',{a,b}),begin:()=>ipcRenderer.send('begin')});",renderer:"window.work.sum(1,2);window.work.begin();"});
 const report=await f.check();assert.equal(report.passed,true,JSON.stringify(report));assert.deepEqual(report.errors,[]);assert.deepEqual(report.warnings,[]);
});

test('ESM aliases, constant channels, path imports, bridge variables and destructured renderer aliases resolve',options,async t=>{
 const f=await fixture(t,{main:"import {BrowserWindow as Win,ipcMain as main} from 'electron';import {join as joinPath} from 'node:path';const w=new Win({webPreferences:{preload:joinPath(__dirname,'preload.cjs')}});w.loadFile('index.html');const CH='run';const ipc=main;ipc.handle(CH,()=>42);",preload:"import {contextBridge as cb,ipcRenderer as renderer} from 'electron';const CHANNEL='run';const run=()=>renderer.invoke(CHANNEL);const api={run};cb.exposeInMainWorld('work',api);",renderer:"const {work:api}=window;const {run:launch}=api;launch();"});
 const report=await f.check();assert.equal(report.passed,true,JSON.stringify(report));assert.deepEqual(report.warnings,[]);
});

test('comments, strings, shadowed Electron names and shadowed window values do not invent interface errors',options,async t=>{
 const f=await fixture(t,{main:baseMain+"// require('missing-comment'); ipcMain.on('wrong',()=>event.reply('x'));\nconst example=\"require('missing-string')\";ipcMain.handle('real',()=>true);",preload:"const {contextBridge,ipcRenderer}=require('electron');/* ipcRenderer.invoke('absent-comment') */ contextBridge.exposeInMainWorld('work',{run:()=>ipcRenderer.invoke('real')});function local(ipcRenderer){return ipcRenderer.invoke('not-electron');}",renderer:"// window.work.absentComment();\nfunction local(window){window.work.absentButLocal();}window.work.run();"});
 const report=await f.check();assert.equal(report.passed,true,JSON.stringify(report));assert.deepEqual(report.errors,[]);
});

test('dynamic channels and bridge spreads remain explicit review warnings instead of false static failures',options,async t=>{
 const f=await fixture(t,{main:baseMain+"const channel=process.env.CHANNEL;ipcMain.handle(channel,()=>true);",preload:"const {contextBridge,ipcRenderer}=require('electron');const additions=getMethods();contextBridge.exposeInMainWorld('work',{...additions,run:()=>ipcRenderer.invoke('dynamic')});",renderer:"window.work.unknownFromSpread();"});
 const report=await f.check();assert.equal(report.passed,true,JSON.stringify(report));assert.equal(report.warnings.some(value=>value.code==='ELECTRON_DYNAMIC_IPC_CHANNEL'),true);assert.equal(report.warnings.some(value=>value.code==='ELECTRON_IPC_HANDLER_MISSING'),true);assert.equal(report.warnings.some(value=>value.code==='ELECTRON_BRIDGE_METHOD_MISSING'),true);
});

test('runtime dependency names use package roots, accept optional/peer and builtins, and reject installed or dev-only modules',options,async t=>{
 const f=await fixture(t,{manifest:{dependencies:{'@example/runtime':'1'},optionalDependencies:{optional:'1'},peerDependencies:{peer:'1'},devDependencies:{electron:'1',devonly:'1'}},main:baseMain+"require('./worker.cjs');require('node:fs');require('fs/promises');require('optional/subpath');require('peer');require('devonly');require('installed-but-undeclared');",extra:{'worker.cjs':"require('@example/runtime/feature');",'node_modules/installed-but-undeclared/index.js':"throw new Error('Must never load an installed dependency');"}});
 const report=await f.check(),dependencies=report.errors.filter(value=>value.code==='ELECTRON_RUNTIME_DEPENDENCY_UNDECLARED');assert.equal(dependencies.length,2);assert.match(dependencies[0].message,/devonly/);assert.match(dependencies[1].message,/installed-but-undeclared/);assert.equal(report.analyzedFiles.includes('worker.cjs'),true);assert.equal(report.analyzedFiles.some(value=>value.includes('node_modules')),false);
});

test('main-process local imports contribute handlers and inline HTML scripts contribute bridge calls',options,async t=>{
 const f=await fixture(t,{main:baseMain+"require('./handlers.cjs');",preload:"const electron=require('electron');electron.contextBridge.exposeInMainWorld('work',{run:()=>electron.ipcRenderer.invoke('run')});",extra:{'handlers.cjs':"const {ipcMain:channel}=require('electron');channel.handleOnce('run',()=>true);"},html:'<!-- <script>window.work.commentOnly()</script> --><script>window.work.run();window.work.missingInline();</script>'});
 const report=await f.check();assert.equal(report.errors.length,1,JSON.stringify(report));assert.equal(report.errors[0].code,'ELECTRON_BRIDGE_METHOD_MISSING');assert.equal(report.errors[0].file,'index.html#script-1');assert.match(report.errors[0].message,/missingInline/);
});

test('destructured IPC method aliases and imported bridge functions do not produce absent-interface guesses',options,async t=>{
 const f=await fixture(t,{main:baseMain+"const {handle:respond}=ipcMain;respond('run',()=>42);",preload:"const {contextBridge,ipcRenderer}=require('electron');const {invoke:ask}=ipcRenderer;const {run}=require('./api.cjs');contextBridge.exposeInMainWorld('work',{run,ask:()=>ask('run')});",renderer:"window.work.run();window.work.ask();",extra:{'api.cjs':"exports.run=()=>true;"}});
 const report=await f.check();assert.equal(report.passed,true,JSON.stringify(report));assert.deepEqual(report.warnings,[]);
});

test('classic renderer top-level let, const, class and destructuring bindings cannot redeclare an exposed bridge global',options,async t=>{
 for(const renderer of ['const stockMonitor=window.stockMonitor;','let stockMonitor;','class stockMonitor {}','const {stockMonitor}=window;']){
  const f=await fixture(t,{preload:"const {contextBridge}=require('electron');contextBridge.exposeInMainWorld('stockMonitor',{run:()=>true});",renderer}),report=await f.check();
  assert.equal(report.passed,false,renderer);assert.equal(report.errors.length,1,JSON.stringify(report));assert.equal(report.errors[0].code,'ELECTRON_BRIDGE_GLOBAL_REDECLARATION');assert.equal(report.errors[0].file,'renderer.js');
 }
 const dataAttribute=await fixture(t,{preload:"const {contextBridge}=require('electron');contextBridge.exposeInMainWorld('stockMonitor',{});",renderer:'let stockMonitor;',html:'<script data-type="module" src="renderer.js"></script>'}),dataReport=await dataAttribute.check();assert.equal(dataReport.errors.some(value=>value.code==='ELECTRON_BRIDGE_GLOBAL_REDECLARATION'),true,'A data-type attribute does not make a classic script into a module.');
});

test('bridge aliases, IIFE/block locals and var declarations avoid the global lexical collision',options,async t=>{
 const f=await fixture(t,{preload:"const {contextBridge}=require('electron');contextBridge.exposeInMainWorld('stockMonitor',{run:()=>true});",renderer:"const {stockMonitor:bridge}=window;bridge.run();(()=>{const stockMonitor=window.stockMonitor;stockMonitor.run();})();{let stockMonitor;}var stockMonitor;"}),report=await f.check();
 assert.equal(report.passed,true,JSON.stringify(report));assert.deepEqual(report.warnings,[]);
});

test('explicit module scripts, ESM source and imported renderer modules have isolated lexical bindings',options,async t=>{
 const preload="const {contextBridge}=require('electron');contextBridge.exposeInMainWorld('stockMonitor',{run:()=>true});";
 for(const html of ['<script type="module" src="renderer.js"></script>','<script type=module>const {stockMonitor}=window;stockMonitor.run();</script>']){
  const f=await fixture(t,{preload,renderer:'const stockMonitor=window.stockMonitor;stockMonitor.run();',html}),report=await f.check();assert.equal(report.passed,true,JSON.stringify(report));
 }
 const esm=await fixture(t,{preload,renderer:"import './helpers.js';const stockMonitor=window.stockMonitor;stockMonitor.run();",extra:{'helpers.js':'const stockMonitor=window.stockMonitor;stockMonitor.run();'}}),esmReport=await esm.check();assert.equal(esmReport.passed,true,JSON.stringify(esmReport));
 const data=await fixture(t,{preload,html:'<script type="application/ld+json">{"stockMonitor":"data"}</script><script type="module">const stockMonitor=window.stockMonitor;</script>'}),dataReport=await data.check();assert.equal(dataReport.passed,true,JSON.stringify(dataReport));
});

test('invalid syntax and missing or outside main entries fail transparently',options,async t=>{
 const broken=await fixture(t,{main:baseMain+'const invalid = ;'}),report=await broken.check();assert.equal(report.passed,false);assert.equal(report.errors[0].code,'ELECTRON_SOURCE_PARSE_FAILED');
 const missing=await fixture(t,{manifest:{main:'../outside.cjs'}}),unresolved=await missing.check();assert.equal(unresolved.passed,false);assert.equal(unresolved.errors[0].code,'ELECTRON_MAIN_MISSING');
 await writeFile(path.join(missing.folder,'package.json'),'null');const malformed=await missing.check();assert.equal(malformed.passed,false);assert.equal(malformed.errors[0].code,'ELECTRON_MANIFEST_INVALID');
});

test('missing trusted parser is unverified and a non-Electron manifest is explicitly outside scope',async t=>{
 const f=await fixture(t),unavailable=await f.check({runtimeRoot:path.join(f.folder,'no-trusted-runtime')});assert.equal(unavailable.checked,false);assert.equal(unavailable.passed,false);assert.equal(unavailable.warnings[0].code,'ELECTRON_ANALYSIS_UNAVAILABLE');
 const ordinary=await fixture(t,{manifest:{devDependencies:{},scripts:{start:'node main.cjs'}}}),report=await ordinary.check({runtimeRoot:null});assert.equal(report.checked,false);assert.equal(report.passed,true);assert.match(report.scope,/does not identify an Electron/);
});
