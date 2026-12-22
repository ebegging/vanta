import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const roles=['Orchestrator','Researcher','Coding agent','Testing agent','Review agent','Improvement agent'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const objective='Build the Windows desktop program and package its EXE with tests.';

async function fixture(t,{projects=['existing-app'],proseOnly=false,priorTeamType=null}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-continuation-'));
 for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
 for(const dir of ['public','tools'])await cp(path.join(sourceRoot,dir),path.join(root,dir),{recursive:true});
 for(const project of projects){
  const folder=path.join(root,'projects',project);await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'desktop'}));
  await writeFile(path.join(folder,'package.json'),JSON.stringify({name:project,version:'1.0.0',main:'main.cjs',scripts:{check:'node --check main.cjs',test:'node --test',build:'node build.cjs'}}));
  await writeFile(path.join(folder,'main.cjs'),'module.exports = {}\n');
  await writeFile(path.join(folder,'README.md'),'Existing original project.\n');
 }
 const sessionId=randomUUID(),now=new Date().toISOString();
 const session={id:sessionId,title:'Continuation fixture',model:'qwen3:14b',createdAt:now,updatedAt:now,messages:[{id:randomUUID(),role:'user',content:objective,createdAt:now},{id:randomUUID(),role:'assistant',content:'The files were saved. A package still needs verification.',createdAt:now,actions:proseOnly?[]:projects.flatMap(project=>[{tool:'site_create',kind:'write',project,success:true},{tool:'site_write',kind:'write',project,file:'README.md',success:true}])}]};
 if(priorTeamType)session.messages.unshift({id:randomUUID(),role:'assistant',content:'Earlier unrelated review.',team:{id:randomUUID(),type:priorTeamType,project:'old-review',status:'completed'},createdAt:now});
 await mkdir(path.join(root,'data'),{recursive:true});await writeFile(path.join(root,'data/sessions.json'),JSON.stringify({sessions:[session]}));
 const calls=[];
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const payload=JSON.parse(raw);
  const system=payload.messages.find(message=>message.role==='system')?.content||'',role=roles.find(role=>system.includes('Your role is '+role+'.'))||'Direct';
  const user=payload.messages.filter(message=>message.role==='user').at(-1)?.content||'',project=payload.messages.find(message=>message.role==='user')?.content?.match(/^PROJECT: ([a-z0-9-]+)$/m)?.[1]||projects[0];
  calls.push({role,payload});
  const hadTool=payload.messages.some(message=>message.role==='tool');
  const write=!hadTool&&(role==='Coding agent'||role==='Direct'&&system.includes('LOCAL BUILD CONTROLLER:'))&&!/keep explaining/i.test(user);
  const tool_calls=write?[{function:{name:'site_patch',arguments:{project,file:'README.md',search:'Existing original project.',replacement:'Existing original project, updated in place.'}}}]:[];
  res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:write?'':'Fully implemented and ready to use.',...(write?{tool_calls}:{})},done:true,prompt_eval_count:5,eval_count:5})+'\n');
 });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
 const app=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:''}});
 let logs='';app.stdout.on('data',d=>logs+=d);app.stderr.on('data',d=>logs+=d);let identity;
 for(let i=0;i<160;i++){try{const item=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));if(item.status==='ready'&&item.pid===app.pid){identity=item;break;}}catch{}await wait(30);}
 t.after(async()=>{if(app.exitCode===null){app.kill();await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(5000)]);}model.closeAllConnections();await new Promise(resolve=>model.close(resolve));const resolved=path.resolve(root);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-continuation-[A-Za-z0-9]+$/);await rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 assert.ok(identity,'Fixture server failed: '+logs);const base='http://127.0.0.1:'+identity.port;
 async function api(route,body){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const raw=await response.text();assert.ok(response.ok,raw);return raw;}
 async function message(content,overrides={}){const raw=await api('/api/sessions/'+sessionId+'/messages',{content,model:'qwen3:14b',agent:true,run:false,computer:false,publish:false,web:false,cloudMode:'local',...overrides});const done=raw.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,raw);const saved=JSON.parse(await api('/api/sessions/'+sessionId)).session.messages.at(-1);assert.equal(saved.id,done.message.id);return saved;}
 return {root,calls,message,api,projects};
}

for(const followup of ['keep building the program','continue working on this app','finish it'])test(followup+' delegates to the verified existing desktop project and retains its packaging goal',{timeout:30000},async t=>{
 const f=await fixture(t),answer=await f.message(followup);
 assert.equal(answer.team?.project,'existing-app');assert.equal(answer.team.type,'project');assert.equal(answer.team.projectType,'desktop');
 const task=JSON.parse(await f.api('/api/teams/'+answer.team.id)).task;
 assert.equal(task.requiresImplementation,true);assert.match(task.objective,/package its EXE/);assert.equal(task.readOnly,false);
 assert.deepEqual([...new Set(f.calls.map(call=>call.role))],roles);assert.match(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),/updated in place/);
 assert.deepEqual(await readdir(path.join(f.root,'projects')),['existing-app']);assert.equal(JSON.parse(await readFile(path.join(f.root,'projects/existing-app/vanta.project.json'),'utf8')).projectType,'desktop');
 assert.doesNotMatch(answer.content,/^Fully implemented/);assert.match(answer.content,/unverified|incomplete|limitations|attention|coverage/i);
});

test('single-agent preference keeps continuation verification and rejects an unsupported completion claim',{timeout:30000},async t=>{
 const f=await fixture(t),answer=await f.message('keep building the program',{systemInstructions:'Use a single agent for this request.'});
 assert.equal(answer.team,undefined);assert.equal(answer.workflow.kind,'build');assert.match(answer.workflow.objective,/package its EXE/);assert.deepEqual(answer.workflow.projects,['existing-app']);
 assert.ok(['awaiting_run','files_created','failed','blocked'].includes(answer.workflow.status));assert.doesNotMatch(answer.content,/Fully implemented/);assert.ok(answer.workflow.pendingRuns.length);assert.ok(f.calls.every(call=>call.role==='Direct'));
});

test('ambiguous successful prior projects require a target without invoking a model or creating a starter',{timeout:30000},async t=>{
 const f=await fixture(t,{projects:['first-app','second-app']}),answer=await f.message('finish it');
 assert.equal(answer.delegation?.status,'needs_context');assert.equal(answer.delegation.reason,'ambiguous_project');assert.deepEqual(answer.delegation.projectCandidates,['first-app','second-app']);assert.equal(f.calls.length,0);assert.deepEqual(await readdir(path.join(f.root,'projects')),['first-app','second-app']);
});

test('single-agent mode cannot bypass an ambiguous continuation target',{timeout:30000},async t=>{
 const f=await fixture(t,{projects:['first-app','second-app']}),answer=await f.message('finish it',{systemInstructions:'Use a single agent for this request.'});assert.equal(answer.delegation?.reason,'ambiguous_project');assert.equal(f.calls.length,0);assert.deepEqual(await readdir(path.join(f.root,'projects')),['first-app','second-app']);
});

test('informational continuation and assistant prose alone do not establish a build target',{timeout:30000},async t=>{
 const f=await fixture(t),answer=await f.message('keep explaining the program');assert.equal(answer.team,undefined);assert.equal(answer.workflow,undefined);assert.ok(f.calls.every(call=>call.role==='Direct'));assert.equal(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),'Existing original project.\n');
});

test('without successful recorded project evidence a keep-building follow-up does not invent a team project',{timeout:30000},async t=>{
 const f=await fixture(t,{proseOnly:true}),answer=await f.message('keep building the program');assert.equal(answer.team,undefined);assert.equal(answer.workflow,undefined);assert.equal(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),'Existing original project.\n');assert.deepEqual(await readdir(path.join(f.root,'projects')),['existing-app']);
});

test('a stale earlier analysis team cannot override the newer verified implementation target',{timeout:30000},async t=>{
 const f=await fixture(t,{priorTeamType:'analysis'}),answer=await f.message('finish it');assert.equal(answer.team.project,'existing-app');assert.equal(answer.team.type,'project');assert.equal(answer.team.projectType,'desktop');assert.match(await readFile(path.join(f.root,'projects/existing-app/README.md'),'utf8'),/updated in place/);
});
