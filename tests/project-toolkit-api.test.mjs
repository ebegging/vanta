import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,cp,readFile,writeFile,readdir,lstat,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const parent=path.join(tmpdir(),'vanta-toolkit-tests');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tool=(name,args)=>({function:{name,arguments:args}});
async function runtimeRoot(){if(process.env.VANTA_RUNTIME_ROOT)return process.env.VANTA_RUNTIME_ROOT;for(const name of await readdir(path.join(source,'.vanta-runtime'))){if(name.startsWith('runtime-'))return path.join(source,'.vanta-runtime',name);}throw Error('Bundled runtime is required.');}

test('project tools run Node, package verified ZIPs, route format inspection and preserve real failures with Run off', {timeout:180000},async t=>{
 await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'api-')),home=path.join(base,'vanta'),project='toolkit-fixture',folder=path.join(home,'projects',project),runtime=await runtimeRoot();await mkdir(path.join(folder,'src'),{recursive:true});
 await writeFile(path.join(folder,'package.json'),JSON.stringify({name:project,type:'module',main:'src/index.mjs',scripts:{check:'node diagnostic.mjs'},dependencies:{}}));await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'website'}));
 await writeFile(path.join(folder,'src/index.mjs'),'export const marker = "NEEDLE-END";\n');await writeFile(path.join(folder,'README.md'),'A second NEEDLE-END location.\n');await writeFile(path.join(folder,'.env'),'API_KEY=PRIVATE_SEARCH_MARKER NEEDLE-END');
 await writeFile(path.join(folder,'diagnostic.mjs'),"console.log('BEGIN_PREFIX');console.log('A'.repeat(26000));console.log('MIDDLE_MARKER');console.log('B'.repeat(26000));console.log('END_MARKER');console.error('EARLY_STDERR');console.error('Z'.repeat(26000));console.error('LATE_STDERR');process.exitCode=7;\n");
 await writeFile(path.join(folder,'src/math.mjs'),'export const add=(a,b)=>a+b;\n');
 await writeFile(path.join(folder,'malformed.zip'),'not a valid ZIP');
 await writeFile(path.join(folder,'math.test.mjs'),'import {test} from "node:test";import assert from "node:assert/strict";import {add} from "./src/math.mjs";test("production sum",()=>assert.equal(add(2,3),5));\n');
 const packaged=process.env.VANTA_TEST_EXE;if(!packaged)for(const name of ['server.mjs','package.json','tools','public','tools/electron-project-check.mjs'])await cp(path.join(source,name),path.join(home,name),{recursive:true});
 const observed=[];let id=null,readonly=false;
 const model=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));if(req.url==='/api/ps')return res.end('{"models":[]}');if(req.url!=='/api/chat')return res.end('{}');
  let raw='';for await(const chunk of req)raw+=chunk;const payload=JSON.parse(raw);for(const name of ['site_archive_list','site_inspect','site_search','site_command_logs'])assert.ok(payload.tools.some(item=>item.function.name===name),'Missing advertised '+name);
  assert.equal(payload.tools.some(item=>item.function.name==='site_package'),!readonly);
  const seen=payload.messages.filter(item=>item.role==='tool').map(item=>({name:item.tool_name,value:JSON.parse(item.content)}));observed.push(...seen);
  let calls=[];
  if(!seen.length)calls=[tool('site_inspect',{project}),tool('site_search',{project,query:'NEEDLE-END'}),...(!readonly?[tool('python_project',{project,action:'inspect'})]:[]),...(readonly?[tool('site_command_logs',{project,id,stream:'both'})]:[])];
  else if(!readonly&&!seen.some(item=>item.name==='site_task'))calls=[tool('site_task',{project,script:'check'})];
  else if(!readonly&&seen.filter(item=>item.name==='site_task').length===1)calls=[tool('site_task',{project,script:'node',args:['--test','math.test.mjs']})];
  else if(!readonly&&seen.filter(item=>item.name==='site_task').length===2)calls=[tool('site_task',{project,script:'node',args:['diagnostic.mjs']})];
  else if(!readonly&&!seen.some(item=>item.name==='site_package'))calls=[tool('site_package',{project,file:'delivery.zip'})];
  else if(!readonly&&!seen.some(item=>item.name==='site_read'))calls=[tool('site_read',{project,file:'delivery.zip'}),tool('site_archive_list',{project,file:'delivery.zip',limit:2}),tool('site_read',{project,file:'malformed.zip'})];
  else if(!readonly&&!seen.some(item=>item.name==='site_command_logs')){id=seen.find(item=>item.name==='site_task').value.commandLogId;assert.match(id,/^[a-f0-9-]{36}$/);calls=[tool('site_command_logs',{project,id,stream:'both'}),tool('site_command_logs',{project})];}
  res.setHeader('Content-Type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:calls.length?'':'Actual fixture records inspected.',...(calls.length?{tool_calls:calls}:{})},done:true,prompt_eval_count:1,eval_count:1})+'\n');
 });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 const env={...process.env,VANTA_HOME:home,VANTA_RUNTIME_ROOT:runtime,VANTA_NODE_BINARY:path.join(runtime,'node.exe'),VANTA_NPM_CLI:path.join(runtime,'node_modules/npm/bin/npm-cli.js'),PORT:String(port),OPEN_BROWSER:'0',OPENAI_API_KEY:'',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,PATH:runtime+path.delimiter+(process.env.PATH||'')};for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID'])delete env[key];
 const child=spawn(packaged||process.execPath,packaged?[]:[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);const origin='http://127.0.0.1:'+port;
 async function api(route,body){return await fetch(origin+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(60000)});}
 t.after(async()=>{if(child.exitCode===null){try{const saved=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await fetch(origin+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+saved.controlToken,'content-type':'application/json'},body:'{}'});}catch{}await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3500)]);if(child.exitCode===null)child.kill();}model.closeAllConnections();await new Promise(resolve=>model.close(resolve));assert.equal(path.dirname(path.resolve(base)).toLowerCase(),path.resolve(parent).toLowerCase());assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 let ready=false;const deadline=Date.now()+(packaged?120000:20000);while(Date.now()<deadline){try{const response=await api('/api/instance');if(response.ok){if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await response.json()).buildId,process.env.VANTA_TEST_BUILD_ID);ready=true;break;}}catch{}if(child.exitCode!==null)throw Error(output);await wait(50);}assert.ok(ready,output);
 async function chat(run){const response=await api('/api/sessions',{model:'qwen3:14b'}),session=(await response.json()).session;const stream=await api('/api/sessions/'+session.id+'/messages',{model:'qwen3:14b',options:{num_ctx:131072},content:'Inspect the diagnostic JavaScript fixture, including Python applicability, run its tests and package a local ZIP.',agent:true,run,web:false,computer:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});const events=(await stream.text()).trim().split('\n').map(JSON.parse);const answer=events.findLast(item=>item.type==='done')?.message;assert.ok(answer,JSON.stringify(events));return {session,answer};}
 const first=await chat(true);const inspect=observed.find(item=>item.name==='site_inspect').value;assert.ok(inspect.scripts.some(item=>item.name==='check'&&item.command==='node diagnostic.mjs'));const search=observed.find(item=>item.name==='site_search').value;assert.equal(search.matches.length,2);assert.equal(JSON.stringify(search).includes('PRIVATE_SEARCH_MARKER'),false);assert.equal(search.truncated,false);
 const mismatch=observed.find(item=>item.name==='python_project').value;assert.equal(mismatch.success,true);assert.equal(mismatch.pythonApplicable,false);assert.equal(mismatch.resolvedTool,'site_inspect');assert.equal(mismatch.functionalityVerified,false);
 const commands=[...new Map(observed.filter(item=>item.name==='site_task').map(item=>[item.value.commandLogId,item.value])).values()];assert.equal(commands.length,3);assert.equal(commands[1].exitCode,0);assert.match(commands[1].output,/production sum/);assert.equal(commands[2].exitCode,7);assert.equal(commands[2].success,false);
 const packed=observed.find(item=>item.name==='site_package').value;assert.equal(packed.success,true);assert.equal(packed.verified,true);assert.equal(packed.entries.some(item=>item.file==='.env'||item.file==='delivery.zip'),false);assert.equal(packed.functionalityVerified,false);
 const archiveRead=observed.find(item=>item.name==='site_read').value;assert.equal(archiveRead.success,true);assert.equal(archiveRead.textRead,false);assert.equal(archiveRead.resolvedTool,'site_archive_list');assert.equal(archiveRead.memberPayloadsOpened,false);assert.equal(archiveRead.totalEntries,packed.fileCount);
 const archivePage=observed.find(item=>item.name==='site_archive_list').value;assert.equal(archivePage.entries.length,2);assert.equal(archivePage.hasMore,true);
 const malformed=observed.find(item=>item.name==='site_read'&&item.value.success===false).value;assert.equal(malformed.code,'LOCAL_ARCHIVE_INVALID');assert.match(malformed.message,/corrupt|readable ZIP/);assert.equal(malformed.message.includes('Returned its member inventory'),false);
 const command=observed.find(item=>item.name==='site_task').value;assert.equal(command.success,false);assert.equal(command.exitCode,7);assert.equal(command.logsAvailable,true);
 const failed=first.answer.actions.find(item=>item.tool==='site_task');assert.equal(failed.success,false);assert.equal(failed.exitCode,7);assert.equal(failed.commandLogId,id);
 const fullRecord=observed.find(item=>item.name==='site_command_logs'&&item.value.stdout);assert.ok(fullRecord,JSON.stringify({results:observed.filter(item=>item.name==='site_command_logs'),answer:first.answer.content}));const full=fullRecord.value;for(const marker of ['BEGIN_PREFIX','MIDDLE_MARKER','END_MARKER'])assert.ok(full.stdout.includes(marker));for(const marker of ['EARLY_STDERR','LATE_STDERR'])assert.ok(full.stderr.includes(marker));assert.equal(full.status,'failed');assert.equal(full.exitCode,7);assert.equal(full.truncated,false);
 const response=await api('/api/project-command-logs/export?'+new URLSearchParams({project,id}));assert.equal(response.status,200);assert.match(response.headers.get('content-disposition'),/-logs\.json/);const downloaded=await response.json();assert.equal(downloaded.stdout,full.stdout);assert.equal(downloaded.stderr,full.stderr);
 const hub=await(await api('/api/project-hub?project='+project)).json();assert.ok(hub.checks.some(check=>check.commandLogId===id&&check.success===false));
 assert.equal((await api('/api/project-command-logs?'+new URLSearchParams({project:'another-project',id}))).status,404);assert.equal((await api('/api/project-command-logs?'+new URLSearchParams({project,id,start:'0'}))).status,400);
 readonly=true;await chat(false);assert.equal((await(await api('/api/project-command-logs?project='+project)).json()).commands.length,3,'Run-off inspection must not execute another command.');
});
