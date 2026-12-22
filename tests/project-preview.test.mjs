import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,writeFile,rm,cp,lstat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import {createProjectPreview} from '../tools/project-preview.mjs';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(tmpdir(),'vanta-preview-tests');
const PNG=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082','hex');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function moduleFixture(t){
 await mkdir(parent,{recursive:true});const home=await mkdtemp(path.join(parent,'module-'));t.after(async()=>{assert.equal(path.dirname(path.resolve(home)).toLowerCase(),path.resolve(parent).toLowerCase());await rm(home,{recursive:true,force:true,maxRetries:6,retryDelay:50});});
 const state={type:'python',managed:{running:false,status:'stopped'},static:null,starts:[],captures:[],types:[]};
 let captureImpl=async({pid,output,windowId})=>{state.captures.push({pid,windowId});await writeFile(output,PNG);return {success:true,fresh:true,status:'captured',width:1,height:1,window:{pid,windowId:windowId||42},capturedAt:'2026-11-08T00:00:00Z'};};
 const preview=createProjectPreview({home,sourceRoot:source,pythonCommand:args=>['py.exe',['-3.11',...args]],listProjects:async()=>['my-app'],projectType:async project=>{state.types.push(project);if(project!=='my-app')throw Error('Project does not exist.');return state.type;},managedStatus:()=>state.managed,staticStatus:()=>state.static,staticPreview:async()=>{state.starts.push('static');state.static='http://127.0.0.1:53321/';},start:async(project,script)=>{state.starts.push({project,script});state.managed={running:true,pid:456,status:'running',logs:'Actual managed output'};return {success:true};},ownPort:()=>4185,captureImpl:args=>captureImpl(args)});
 return {home,state,preview,setCapture:fn=>captureImpl=fn};
}

test('inspection and inventory never launch project code and invalid slugs fail before lookup',async t=>{
 const f=await moduleFixture(t);const inventory=await f.preview.inventory();assert.equal(inventory.projects[0].running,false);
 const result=await f.preview.execute({project:'my-app'});assert.equal(result.status,'not_running');assert.deepEqual(f.state.starts,[]);assert.deepEqual(f.state.captures,[]);
 const count=f.state.types.length;await assert.rejects(f.preview.execute({project:'../private'}),/existing project/);assert.equal(f.state.types.length,count);
});

test('static websites can preview without Run while executable programs retain the saved Run choice',async t=>{
 const f=await moduleFixture(t);const denied=await f.preview.execute({project:'my-app',action:'start',run:false});assert.equal(denied.requiresRun,true);assert.equal(denied.status,'needs_setup');assert.deepEqual(f.state.starts,[]);
 f.state.type='website';const web=await f.preview.execute({project:'my-app',action:'start',run:false});assert.equal(web.kind,'web');assert.equal(web.url,'http://127.0.0.1:53321/');assert.deepEqual(f.state.starts,['static']);assert.equal(web.functionalityVerified,false);
});

test('native capture uses only its managed PID and image access follows the current process',async t=>{
 const f=await moduleFixture(t);const result=await f.preview.execute({project:'my-app',action:'start',run:true,pid:999,windowId:42});assert.equal(result.status,'ready');assert.equal(result.kind,'desktop');assert.deepEqual(f.state.captures,[{pid:456,windowId:42}]);assert.deepEqual(await f.preview.image('my-app'),PNG);assert.equal(result.functionalityVerified,false);
 f.state.managed={...f.state.managed,pid:789};await assert.rejects(f.preview.image('my-app'),/current application process/);
});

test('failed renderer refresh retains its original capture time and never claims a fresh image',async t=>{
 const f=await moduleFixture(t);f.state.managed={running:true,pid:456};const first=await f.preview.execute({project:'my-app'});f.setCapture(async()=>({success:false,status:'unsupported',message:'Protected renderer'}));
 const next=await f.preview.execute({project:'my-app',action:'refresh'});assert.equal(next.fresh,false);assert.equal(next.capturedAt,first.capturedAt);assert.equal(next.screenshotUrl,first.screenshotUrl);assert.equal(next.status,'unsupported');assert.deepEqual(await f.preview.image('my-app'),PNG);
});

test('untrusted or self-referential web URLs cannot be embedded as project previews',async t=>{
 const f=await moduleFixture(t);f.state.type='website';
 for(const url of ['https://example.com/','http://127.0.0.1:4185/','http://localhost:4185/','file:///C:/private/file.html']){f.state.static=url;await assert.rejects(f.preview.execute({project:'my-app'}),/managed localhost/);}
 assert.deepEqual(f.state.starts,[]);
});

test('concurrent native inspection coalesces the same managed capture',async t=>{
 const f=await moduleFixture(t);f.state.managed={running:true,pid:456};let finish,calls=0;f.setCapture(async({output})=>{calls++;await new Promise(resolve=>finish=resolve);await writeFile(output,PNG);return {success:true,status:'captured',width:1,height:1,capturedAt:'2026-11-08T00:00:00Z'};});
 const a=f.preview.execute({project:'my-app'}),b=f.preview.execute({project:'my-app'});while(!finish)await wait(1);finish();const results=await Promise.all([a,b]);assert.equal(calls,1);assert.equal(results[0].capturedAt,results[1].capturedAt);
});

test('a renderer claiming success without a PNG remains a real failure',async t=>{
 const f=await moduleFixture(t);f.state.managed={running:true,pid:456};f.setCapture(async({output})=>{await writeFile(output,'not an image');return {success:true};});await assert.rejects(f.preview.execute({project:'my-app'}),/valid PNG/);await assert.rejects(f.preview.image('my-app'),/No recorded frame/);
});

test('a process replaced during capture cannot publish a fresh frame for the new process',async t=>{
 const f=await moduleFixture(t);f.state.managed={running:true,pid:456};f.setCapture(async({output})=>{await writeFile(output,PNG);f.state.managed={running:true,pid:789};return {success:true,fresh:true,width:1,height:1,capturedAt:'2026-11-08T00:00:00Z'};});
 const result=await f.preview.execute({project:'my-app'});assert.equal(result.fresh,false);assert.notEqual(result.status,'ready');await assert.rejects(f.preview.image('my-app'),/recorded frame|current application process/);
});

test('an old PID capture cannot overwrite the newer process image even when it finishes last',async t=>{
 const f=await moduleFixture(t);f.state.managed={running:true,pid:456};let releaseOld,entered;const started=new Promise(resolve=>entered=resolve),outputs=[];f.setCapture(async({pid,output})=>{outputs.push(output);if(pid===456){entered();await new Promise(resolve=>releaseOld=resolve);}await writeFile(output,Buffer.concat([PNG,Buffer.from(String(pid))]));return {success:true,fresh:true,window:{pid},width:1,height:1};});
 const old=f.preview.execute({project:'my-app'});await started;f.state.managed={running:true,pid:789};const current=await f.preview.execute({project:'my-app'});assert.equal(current.status,'ready');assert.equal(current.window.pid,789);releaseOld();const stale=await old;assert.equal(stale.fresh,false);assert.equal(stale.status,'process_changed');assert.notEqual(outputs[0],outputs[1]);assert.deepEqual(await f.preview.image('my-app'),Buffer.concat([PNG,Buffer.from('789')]));
});

test('invalid window targets are rejected before any path or native capture is used',async t=>{
 const f=await moduleFixture(t);f.state.managed={running:true,pid:456};for(const windowId of ['../other',-1,0,true,1.5,Number.MAX_SAFE_INTEGER+1])await assert.rejects(f.preview.execute({project:'my-app',windowId}),error=>error.status===400);assert.deepEqual(f.state.captures,[]);
});

async function apiFixture(t){
 await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'api-')),home=path.join(base,'vanta');await mkdir(path.join(home,'projects/my-app'),{recursive:true});await writeFile(path.join(home,'projects/my-app/index.html'),'<!doctype html><h1>Actual preview fixture</h1>');await writeFile(path.join(home,'projects/my-app/vanta.project.json'),JSON.stringify({version:1,projectType:'website'}));await mkdir(path.join(home,'projects/my-python'));await writeFile(path.join(home,'projects/my-python/main.py'),'raise RuntimeError("This must not run when Run is off")\n');await writeFile(path.join(home,'projects/my-python/vanta.project.json'),JSON.stringify({version:1,projectType:'python'}));
 const packaged=process.env.VANTA_TEST_EXE;if(!packaged)for(const file of ['server.mjs','package.json','tools','public','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
 const ollama=http.createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/api/tags')return res.end('{"models":[]}');if(req.url==='/api/ps')return res.end('{"models":[]}');res.statusCode=404;res.end('{}');});await new Promise(resolve=>ollama.listen(0,'127.0.0.1',resolve));const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 const env={...process.env,VANTA_HOME:home,PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+ollama.address().port,OPENAI_API_KEY:''};for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_RUNTIME_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID'])delete env[key];const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);const url='http://127.0.0.1:'+port;
 async function api(route,body){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return {status:response.status,body:await response.json()};}
 t.after(async()=>{if(child.exitCode===null){try{const record=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(url+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+record.controlToken,'content-type':'application/json'},body:'{}'});}catch{}await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3500)]);if(child.exitCode===null)child.kill();}ollama.closeAllConnections();await new Promise(resolve=>ollama.close(resolve));assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:50});});
 let ready=false;const deadline=Date.now()+(packaged?120000:15000);while(Date.now()<deadline){try{const r=await api('/api/instance');if(r.status===200){if(process.env.VANTA_TEST_BUILD_ID)assert.equal(r.body.buildId,process.env.VANTA_TEST_BUILD_ID);ready=true;break;}}catch{}if(child.exitCode!==null)throw Error(logs);await wait(50);}assert.ok(ready,logs);return {api,url};
}

test('preview API inspection stays read-only and a static preview is real local content',async t=>{
 const f=await apiFixture(t);const first=await f.api('/api/project-preview?project=my-app');assert.equal(first.status,200);assert.equal(first.body.status,'not_running');
 const stopped=await f.api('/api/project-preview',{project:'my-python',action:'start',run:false});assert.equal(stopped.status,200);assert.equal(stopped.body.status,'needs_setup');assert.equal(stopped.body.requiresRun,true);
 const started=await f.api('/api/project-preview',{project:'my-app',action:'start',run:false});assert.equal(started.status,200);assert.equal(started.body.kind,'web');assert.equal(started.body.functionalityVerified,false);const response=await fetch(started.body.url);assert.equal(response.status,200);assert.match(await response.text(),/Actual preview fixture/);assert.notEqual(new URL(started.body.url).port,new URL(f.url).port);
 const csp=response.headers.get('content-security-policy'),ancestors=csp.split(';').map(part=>part.trim()).find(part=>part.startsWith('frame-ancestors '));assert.equal(ancestors,'frame-ancestors http://127.0.0.1:'+new URL(f.url).port+' http://localhost:'+new URL(f.url).port);
 const invalid=await f.api('/api/project-preview?project=..%2Fprivate');assert.equal(invalid.status,400);const main=await fetch(f.url);assert.match(main.headers.get('content-security-policy'),/frame-src http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/);
});
