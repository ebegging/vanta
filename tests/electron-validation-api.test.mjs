import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,cp,rm,lstat,readdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import http from 'node:http';
import net from 'node:net';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=process.platform==='win32'?'E:/VantaBuildTools/electron-validation-api-tests':path.join(process.env.TMPDIR||'/tmp','vanta-electron-validation-tests');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const codes=['ELECTRON_RUNTIME_DEPENDENCY_UNDECLARED','ELECTRON_IPC_INVOKE_ON_MISMATCH','ELECTRON_BRIDGE_METHOD_MISSING'];

async function trustedRuntime(){
  if(process.env.VANTA_RUNTIME_ROOT)return process.env.VANTA_RUNTIME_ROOT;
  const candidates=(await readdir(path.join(source,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).filter(entry=>entry.isDirectory()&&entry.name.startsWith('runtime-'));
  for(const entry of candidates){const folder=path.join(source,'.vanta-runtime',entry.name);if((await lstat(path.join(folder,'node_modules/playwright/lib/transform/babelBundle.js')).catch(()=>null))?.isFile())return folder;}
  throw Error('Set VANTA_RUNTIME_ROOT to Vanta\'s bundled runtime for Electron validation integration tests.');
}
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}

test('Electron validation rejects undeclared runtime modules and broken IPC/bridge contracts before check or launch', {timeout:180000},async t=>{
  await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'api-')),home=path.join(base,'vanta'),project='broken-electron',folder=path.join(home,'projects',project);
  await mkdir(folder,{recursive:true});
  const files={
    'vanta.project.json':JSON.stringify({version:1,projectType:'desktop'}),
    'package.json':JSON.stringify({name:project,version:'1.0.0',main:'main.cjs',scripts:{start:'node sentinel.cjs'},devDependencies:{electron:'^39.0.0'}}),
    'main.cjs':`const {app,BrowserWindow,ipcMain}=require('electron');
const path=require('node:path');
require('puppeteer');
require('node:fs').writeFileSync('application-executed.txt','must not run');
ipcMain.on('save-profile',(event,value)=>event.reply('saved',value));
app.whenReady().then(()=>{const window=new BrowserWindow({webPreferences:{preload:path.join(__dirname,'preload.cjs')}});window.loadFile('index.html');});
`,
    'preload.cjs':`const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('vantaAPI',{save:()=>ipcRenderer.invoke('save-profile')});
`,
    'index.html':'<!doctype html><html><body><h1>Isolated broken application</h1><script src="renderer.js"></script></body></html>',
    'renderer.js':'window.vantaAPI.missingMethod();\n',
    'sentinel.cjs':"require('node:fs').writeFileSync('application-executed.txt','must not launch');\n"
  };
  for(const [name,text]of Object.entries(files))await writeFile(path.join(folder,name),text);
  const packaged=process.env.VANTA_TEST_EXE,runtime=await trustedRuntime();
  if(!packaged)for(const name of ['server.mjs','package.json','tools','public','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,name),path.join(home,name),{recursive:true});
  let planned=null;const payloads=[];
  const ollama=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url==='/api/show')return res.end(JSON.stringify({model_info:{'general.architecture':'qwen3','qwen3.context_length':32768}}));
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    let raw='';for await(const bytes of req)raw+=bytes;const payload=JSON.parse(raw);payloads.push(payload);
    const toolCalls=payload.messages.some(message=>message.role==='tool')?[]:[{function:{name:planned.name,arguments:planned.args}}];
    res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:toolCalls.length?'':'The recorded static inspection found source defects; the application was not started.',...(toolCalls.length?{tool_calls:toolCalls}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
  });
  await new Promise(resolve=>ollama.listen(0,'127.0.0.1',resolve));const port=await freePort(),origin='http://127.0.0.1:'+port;
  const env={...process.env,VANTA_HOME:home,VANTA_RUNTIME_ROOT:runtime,VANTA_NODE_BINARY:process.execPath,PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+ollama.address().port,OPENAI_API_KEY:''};
  for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_TEST_EXE','VANTA_TEST_BUILD_ID'])delete env[key];
  const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);
  async function api(route,body){const response=await fetch(origin+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});assert.ok(response.ok,route+' '+response.status+' '+await response.clone().text());return response;}
  t.after(async()=>{
    if(child.exitCode===null){try{const saved=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(origin+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+saved.controlToken,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(2000)});}catch{}await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3500)]);if(child.exitCode===null){child.kill();await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(1500)]);}}
    ollama.closeAllConnections();await new Promise(resolve=>ollama.close(resolve));
    assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.ok(path.basename(base).startsWith('api-'));assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  let ready=false;const deadline=Date.now()+(packaged?120000:20000);
  while(Date.now()<deadline){try{const response=await fetch(origin+'/api/instance',{signal:AbortSignal.timeout(1000)});if(response.ok){const value=await response.json();if(value.status==='ready'){if(process.env.VANTA_TEST_BUILD_ID)assert.equal(value.buildId,process.env.VANTA_TEST_BUILD_ID);ready=true;break;}}}catch{}if(child.exitCode!==null)throw Error(logs);await wait(75);}assert.ok(ready,logs);
  async function callTool(name,args){
    planned={name,args};const session=(await(await api('/api/sessions',{model:'qwen3:14b'})).json()).session;
    const response=await api('/api/sessions/'+session.id+'/messages',{content:'Inspect the existing isolated application source. Use one direct tool call.',model:'qwen3:14b',agent:true,run:true,computer:false,publish:false,web:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});
    const events=(await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);assert.equal(events.some(event=>event.type==='error'),false,JSON.stringify(events));
    const done=events.findLast(event=>event.type==='done');assert.ok(done,JSON.stringify(events));assert.equal(done.message.team,undefined,'This integration must exercise direct chat tools.');
    const action=done.message.actions.find(value=>value.tool===name);assert.ok(action,JSON.stringify(done.message.actions));return {action,sessionId:session.id};
  }
  const checked=await callTool('site_check',{project});assert.equal(checked.action.success,false);assert.equal(checked.action.status,'failed');
  for(const code of codes)assert.match(checked.action.failures.join('\n'),new RegExp(code));
  assert.match(checked.action.failures.join('\n'),/puppeteer/);assert.match(checked.action.failures.join('\n'),/save-profile/);assert.match(checked.action.failures.join('\n'),/missingMethod/);
  const started=await callTool('site_task',{project,script:'start'});assert.equal(started.action.success,false);assert.equal(started.action.recoverable,true);assert.equal(started.action.status,'needs_setup');assert.equal(started.action.launched,false);assert.equal(started.action.running,false);
  for(const code of codes)assert.match(started.action.diagnostics,new RegExp(code));
  const saved=(await(await api('/api/sessions/'+started.sessionId)).json()).session.messages.at(-1).actions.find(action=>action.tool==='site_task');assert.equal(saved.launched,false);assert.equal(saved.status,'needs_setup');assert.equal(saved.diagnostics,started.action.diagnostics);
  assert.equal(await lstat(path.join(folder,'application-executed.txt')).catch(()=>null),null,'Neither static validation nor rejected launch may execute project code.');
  for(const [name,text]of Object.entries(files))assert.equal(await readFile(path.join(folder,name),'utf8'),text,'Source must remain unchanged by inspection and rejected launch.');
  assert.ok(payloads.length>=4);assert.ok(payloads.every(payload=>payload.messages.some(message=>message.role==='system')));
});
