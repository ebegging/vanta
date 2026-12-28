import {test} from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {readFile,readdir,stat} from 'node:fs/promises';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe')),available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()),options={skip:available?false:'Bundled Chromium required',timeout:30000};
const sessionId='11111111-1111-4111-8111-111111111111',taskId='22222222-2222-4222-8222-222222222222',pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const actions=[{tool:'site_write',kind:'write',success:true,project:'activity-fixture',file:'src/main.js',savedTo:'projects/activity-fixture/src/main.js'}];
function activity(id='activity-fixture'){return {id,phase:'model',model:'qwen3:14b',agentRole:null,startedAt:new Date().toISOString(),events:[{id:'model-1',at:new Date().toISOString(),type:'model',status:'started',label:'Generating actual fixture response'}]};}

// Dashboard/widget code is real; model, tools and task events are loopback fixtures.
// This verifies visualization plumbing, not actual tool execution.
async function fixture(t,{team=false}={}){
 const now=new Date().toISOString(),errors=[],requests=[];
 const task={id:taskId,type:'project',project:'activity-fixture',projectType:'website',objective:'Build the local activity fixture.',model:'qwen3:14b',status:'running',currentRole:'coder',completionAuditVersion:1,createdAt:now,updatedAt:now,web:false,run:false,computer:false,publish:false,steps:[{id:'coder',name:'Coding agent',status:'running',output:'',calls:0}],activity:{...activity(taskId),agentRole:'coder'},actions:[],events:[]};
 const session={id:sessionId,title:'Live activity fixture',model:'qwen3:14b',createdAt:now,updatedAt:now,messages:team?[{id:'saved-team',role:'assistant',content:'Team started.',team:{...task},responseState:'completed'}]:[]};let stream=null;
 const send=value=>{assert.ok(stream&&!stream.writableEnded);stream.write(JSON.stringify(value)+'\n');};
 const server=http.createServer(async(req,res)=>{try{
  const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:session.model,details:{family:'qwen3'}}],loaded:[]},capabilities:{}});
  if(req.url==='/api/cloud')return json({enabled:false,usage:{}});if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});if(req.url==='/api/speculative')return json({enabled:false,config:{}});if(req.url==='/api/local-files')return json({items:[]});
  if(req.url==='/api/teams')return json({tasks:team?[task]:[]});if(req.url===`/api/teams/${taskId}`){requests.push(req.url);return json({task});}if(req.url?.startsWith('/api/team-memory'))return json({entries:[]});
  if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});if(req.url===`/api/sessions/${sessionId}`)return json({session});
  if(req.url===`/api/sessions/${sessionId}/messages`){let raw='';for await(const chunk of req)raw+=chunk;session.messages.push({id:'pending-user',role:'user',content:JSON.parse(raw).content});res.writeHead(200,{'content-type':'application/x-ndjson'});res.flushHeaders();stream=res;return;}
  if(req.url===`/api/sessions/${sessionId}/cancel`){requests.push(req.url);return json({stopped:true});}
  if(req.url?.startsWith('/api/'))return json({ok:true});
  const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/activity.js':'activity.js','/activity.css':'activity.css','/project-hub.js':'project-hub.js','/project-hub.css':'project-hub.css','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];if(!file){res.writeHead(404);return res.end();}
  res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');let bytes=await readFile(path.join(root,'public',file));
  if(file==='index.html'&&!bytes.toString().includes('src="/activity.js"'))bytes=Buffer.from(bytes.toString().replace('<script src="/app.js"','<script src="/activity.js" defer></script>\n  <script src="/app.js"'));
  res.end(bytes);
 }catch(error){if(!res.headersSent)res.writeHead(500);res.end(error.message);}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(id=>{localStorage.setItem('vanta.lastSession.v1',id);localStorage.setItem('vanta.settings.v1',JSON.stringify({model:'qwen3:14b',agent:false,web:false}));},sessionId);
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.VantaActivity&&document.querySelector('#composer-model')?.value==='qwen3:14b');
 await page.evaluate(()=>{const render=window.VantaActivity.update;window.VantaActivity.update=(host,data)=>{host._fixtureActivity=data;return render(host,data);};});
 async function start(){await page.locator('#message-input').fill('Inspect the supplied activity fixture.');await page.locator('#send-button').click();const end=Date.now()+5000;while(!stream&&Date.now()<end)await pause(10);assert.ok(stream);await page.locator('.message.assistant:last-child .vanta-activity-host').waitFor();}
 function finish(message){session.messages.push(message);send({type:'done',message,complete:message.responseState==='completed',stopped:message.responseState==='stopped'});stream.end();stream=null;}
 return {page,errors,requests,session,task,send,start,finish};
}

test('plain chat activity uses backend events and keeps its live host through tools, completion and reload',options,async t=>{
 const f=await fixture(t);await f.start();const host=f.page.locator('.message.assistant:last-child .vanta-activity-host');
 await f.page.waitForFunction(()=>document.querySelector('.vanta-activity-host')?._fixtureActivity?.active===true);assert.equal(await host.evaluate(node=>node._fixtureActivity.phase),'queued');
 const live=activity();f.send({type:'activity',activity:live});await f.page.waitForFunction(()=>document.querySelector('.vanta-activity-host')?._fixtureActivity?.events?.length===1);assert.match(await host.textContent(),/Generating actual fixture response/);
 await host.evaluate(node=>node.dataset.fixtureIdentity='preserved');
 live.phase='tool';live.events[0].status='completed';live.events.push({id:'write-1',at:new Date().toISOString(),type:'tool',status:'started',tool:'site_write',label:'Writing source file',path:'projects/activity-fixture/src/main.js'});f.send({type:'activity',activity:live});
 await f.page.waitForFunction(()=>document.querySelector('.vanta-activity-host')?._fixtureActivity?.phase==='tool');assert.match(await host.textContent(),/Writing source file/);assert.match(await host.textContent(),/src[\\/]main\.js/);
 f.send({type:'agent_actions',actions});await f.page.waitForFunction(()=>document.querySelector('.vanta-activity-host')?._fixtureActivity?.actions?.length===1);assert.equal(await host.evaluate(node=>node._fixtureActivity.actions[0].success),true);
 live.phase='completed';live.endedAt=new Date().toISOString();live.events[1]={...live.events[1],status:'completed',label:'Source file saved',endedAt:live.endedAt,durationMs:20};f.send({type:'activity',activity:live});f.finish({id:'final-activity',role:'assistant',model:'qwen3:14b',content:'Saved the original source.',activity:live,actions,responseState:'completed'});
 await f.page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden===true);assert.equal(await host.getAttribute('data-fixture-identity'),'preserved');assert.equal(await host.evaluate(node=>node._fixtureActivity.active),false);assert.equal(await host.evaluate(node=>node._fixtureActivity.phase),'completed');assert.deepEqual(await host.evaluate(node=>{const counts=window.VantaActivity.derive(node._fixtureActivity).counts;return {tools:counts.tools,completed:counts.completed,files:counts.files};}),{tools:1,completed:1,files:1});
 await f.page.reload();await f.page.locator('.message.assistant:last-child .vanta-activity-host').waitFor();assert.match(await host.textContent(),/Source file saved/);assert.match(await host.textContent(),/src[\\/]main\.js/);assert.deepEqual(f.errors,[]);
});

test('waiting state remains explicit and Stop and actual failure state are not replaced by optimistic progress',options,async t=>{
 const f=await fixture(t);await f.start();const live=activity(),wait={status:'waiting',idleMs:900000,progressVerified:false,message:'No model data; computation progress is unverified. Stop remains available.'};live.phase='waiting';f.send({type:'activity',activity:live});f.send({type:'model_waiting',waiting:wait});
 const host=f.page.locator('.message.assistant:last-child .vanta-activity-host');await f.page.waitForFunction(()=>document.querySelector('.vanta-activity-host')?._fixtureActivity?.waiting?.idleMs===900000);assert.match(await host.textContent(),/unverified|unknown/i);assert.equal(await f.page.locator('#stop-button').isEnabled(),true);assert.equal(await host.evaluate(node=>node._fixtureActivity.active),true);
 await f.page.locator('#stop-button').click();assert.equal(f.requests.filter(url=>url.endsWith('/cancel')).length,1);
 f.send({type:'error',error:'Connection reset during the real request.'});f.finish({id:'failed-activity',role:'assistant',content:'Response interrupted.',activity:{...live,phase:'failed',endedAt:new Date().toISOString()},actions:[{tool:'site_task',kind:'command',success:false,error:'Actual build failed.'}],responseState:'interrupted',error:'Connection reset during the real request.'});
 await f.page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden===true);assert.equal(await host.evaluate(node=>node._fixtureActivity.phase),'failed');assert.equal(await host.evaluate(node=>node._fixtureActivity.active),false);assert.match(await f.page.locator('.response-error').textContent(),/Connection reset/);assert.deepEqual(f.errors,[]);
});

test('team detail visualizations reuse recorded task activity and preserve their host during normal polling',options,async t=>{
 const f=await fixture(t,{team:true});await f.page.locator('.response-team-open').click();const host=f.page.locator('#teams-detail .vanta-activity-host');await host.waitFor();await f.page.waitForFunction(()=>document.querySelector('#teams-detail .vanta-activity-host')?._fixtureActivity?.agentRole==='coder');
 assert.equal(await host.evaluate(node=>node._fixtureActivity.model),'qwen3:14b');await host.evaluate(node=>node.dataset.fixtureIdentity='team-preserved');
 f.task.updatedAt=new Date(Date.now()+1000).toISOString();f.task.activity={...f.task.activity,phase:'tool',events:[...f.task.activity.events,{id:'team-tool',at:new Date().toISOString(),type:'tool',status:'started',tool:'site_read',role:'coder',label:'Reading original source',path:'projects/activity-fixture/src/main.js'}]};await f.page.locator('#team-refresh').click();
 await f.page.waitForFunction(()=>document.querySelector('#teams-detail .vanta-activity-host')?._fixtureActivity?.events?.some(item=>item.id==='team-tool'));assert.equal(await host.getAttribute('data-fixture-identity'),'team-preserved');assert.match(await host.textContent(),/Reading original source/);
 f.task.status='needs_fixes';f.task.currentRole=null;f.task.updatedAt=new Date(Date.now()+2000).toISOString();f.task.activity={...f.task.activity,phase:'completed',endedAt:new Date().toISOString()};f.task.actions=[{tool:'site_task',kind:'command',success:false,error:'The actual test failed.'}];await f.page.locator('#team-refresh').click();
 await f.page.waitForFunction(()=>document.querySelector('#teams-detail .vanta-activity-host')?._fixtureActivity?.phase==='failed');assert.equal(await host.evaluate(node=>node._fixtureActivity.active),false);assert.equal(await host.getAttribute('data-fixture-identity'),'team-preserved');assert.deepEqual(f.errors,[]);
});
