import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=(name,args)=>({function:{name,arguments:args}});

// All tools use a throwaway source fixture and mocked loopback model. No real
// inference, package installation, desktop input or user files are involved.
async function fixture(t,{existing=false,steps=[]}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-project-name-'));
 for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
 for(const dir of ['public','tools'])await cp(path.join(sourceRoot,dir),path.join(root,dir),{recursive:true});
 const folder=path.join(root,'projects/stock-monitor-bot');
 if(existing){await mkdir(path.join(folder,'css'),{recursive:true});await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'website'}));await writeFile(path.join(folder,'README.md'),'Original project content.\n');await writeFile(path.join(folder,'css/styles.css'),'body { color: black; }\n');}
 const requests=[],snapshots=[];
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const payload=JSON.parse(raw);requests.push(payload);
  const results=payload.messages.filter(message=>message.role==='tool');
  if(results.length)snapshots.push({index:results.length-1,content:await readFile(path.join(folder,'README.md'),'utf8').catch(()=>null)});
  const next=steps[results.length];res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:next?'':'Tool mapping fixture finished.',...(next?{tool_calls:[next]}:{})},done:true,prompt_eval_count:5,eval_count:5})+'\n');
 });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
 const app=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:''}});
 let logs='',identity;app.stdout.on('data',d=>logs+=d);app.stderr.on('data',d=>logs+=d);
 t.after(async()=>{if(app.exitCode===null){app.kill();await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(5000)]);}model.closeAllConnections();await new Promise(resolve=>model.close(resolve));const resolved=path.resolve(root);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-project-name-[A-Za-z0-9]+$/);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 for(let i=0;i<160;i++){try{const item=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));if(item.status==='ready'&&item.pid===app.pid){identity=item;break;}}catch{}await wait(30);}
 assert.ok(identity,'Fixture failed to start: '+logs);const base='http://127.0.0.1:'+identity.port;
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const raw=await response.text();assert.ok(response.ok,raw);return raw;}
 const session=JSON.parse(await api('/api/sessions',{model:'qwen3:14b'})).session;
 const raw=await api('/api/sessions/'+session.id+'/messages',{content:'Inspect the tool argument mapping fixture.',model:'qwen3:14b',agent:true,run:false,computer:false,publish:false,web:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});
 const done=raw.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,raw);
 const results=requests.at(-1).messages.filter(message=>message.role==='tool').map(message=>({tool:message.tool_name,value:JSON.parse(message.content)}));
 return {root,folder,answer:done.message,results,snapshots};
}

test('friendly create names canonicalize once and verified aliases retain original arguments for writes and reads',{timeout:30000},async t=>{
 const f=await fixture(t,{steps:[call('site_create',{project:'Stock_Monitor_Bot',projectType:'website'}),call('site_write',{project:'Stock_Monitor_Bot',file:'README.md',content:'Saved using the verified alias.\n'}),call('site_read',{project:'Stock_Monitor_Bot',file:'README.md'})]});
 assert.deepEqual(await readdir(path.join(f.root,'projects')),['stock-monitor-bot']);assert.equal(await readFile(path.join(f.folder,'README.md'),'utf8'),'Saved using the verified alias.\n');
 for(const item of f.results){assert.equal(item.value.project,'stock-monitor-bot');assert.equal(item.value.success===false,false);assert.equal(item.value.argumentCorrection.reason,'canonical_project_name');assert.equal(item.value.argumentCorrection.originalProject,'Stock_Monitor_Bot');}
 assert.match(f.results[2].value.content,/Saved using the verified alias/);
 for(const action of f.answer.actions){assert.equal(action.project,'stock-monitor-bot');assert.equal(action.argumentCorrection.originalProject,'Stock_Monitor_Bot');}
});

test('canonical name collisions need context and preserve the existing project without making a second folder',{timeout:30000},async t=>{
 const f=await fixture(t,{existing:true,steps:[call('site_create',{project:'Stock_Monitor_Bot',projectType:'website'})]});
 assert.equal(f.results[0].value.status,'needs_context');assert.equal(f.results[0].value.reason,'canonical_project_exists');assert.equal(f.results[0].value.success,false);assert.equal(f.results[0].value.written,false);assert.equal(await readFile(path.join(f.folder,'README.md'),'utf8'),'Original project content.\n');assert.deepEqual(await readdir(path.join(f.root,'projects')),['stock-monitor-bot']);
});

test('an alias cannot edit an existing canonical folder until a successful exact-folder inspection verifies it',{timeout:30000},async t=>{
 const f=await fixture(t,{existing:true,steps:[call('site_write',{project:'Stock_Monitor_Bot',file:'README.md',content:'Do not save this unverified edit.\n'}),call('site_files',{project:'stock-monitor-bot'}),call('site_write',{project:'Stock_Monitor_Bot',file:'README.md',content:'Verified project edit.\n'}),call('site_read',{project:'Stock_Monitor_Bot',file:'README.md'})]});
 assert.equal(f.results[0].value.reason,'unverified_project_alias');assert.equal(f.results[0].value.status,'needs_context');assert.equal(f.snapshots.find(item=>item.index===0).content,'Original project content.\n');
 assert.equal(f.results[1].value.project,'stock-monitor-bot');assert.equal(f.results[2].value.success===false,false);assert.equal(f.results[2].value.argumentCorrection.originalProject,'Stock_Monitor_Bot');assert.equal(await readFile(path.join(f.folder,'README.md'),'utf8'),'Verified project edit.\n');assert.match(f.results[3].value.content,/Verified project edit/);
});

test('traversal and file-like names stay out of friendly-name normalization while verified file-path repair remains available',{timeout:30000},async t=>{
 const f=await fixture(t,{existing:true,steps:[call('site_create',{project:'../outside',projectType:'website'}),call('site_create',{project:'css/styles.css',projectType:'website'}),call('site_files',{project:'stock-monitor-bot'}),call('site_write',{project:'css/styles.css',file:'css/styles.css',content:'body { color: rebeccapurple; }\n'}),call('site_read',{project:'projects/stock-monitor-bot/css/styles.css',file:'css/styles.css'}),call('site_write',{project:'../outside',file:'../outside.txt',content:'No traversal.\n'})]});
 for(const index of [0,1,5]){assert.equal(f.results[index].value.success,false);assert.notEqual(f.results[index].value.argumentCorrection?.reason,'canonical_project_name');}
 assert.equal(f.results[3].value.argumentCorrection.reason,'file_path_in_project');assert.equal(f.results[3].value.argumentCorrection.originalProject,'css/styles.css');assert.equal(f.results[3].value.project,'stock-monitor-bot');assert.equal(await readFile(path.join(f.folder,'css/styles.css'),'utf8'),'body { color: rebeccapurple; }\n');assert.match(f.results[4].value.content,/rebeccapurple/);assert.equal(f.results[4].value.argumentCorrection.reason,'explicit_projects_path');
 assert.deepEqual(await readdir(path.join(f.root,'projects')),['stock-monitor-bot']);assert.equal(await lstat(path.join(f.root,'outside')).catch(()=>null),null);assert.equal(await lstat(path.join(f.root,'outside.txt')).catch(()=>null),null);
});
