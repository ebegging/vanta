import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser','chrome-win','headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('automatic team progress streams real role states, opens team details and survives chat reload',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
  const sessionId='22222222-2222-4222-8222-222222222222';
  const session={id:sessionId,title:'Automatic team fixture',model:'qwen3:14b',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[]};
  const roleNames=[['orchestrator','Orchestrator'],['researcher','Researcher'],['coder','Coding agent'],['tester','Testing agent'],['reviewer','Review agent'],['improver','Improvement agent']];
  let team={id:'33333333-3333-4333-8333-333333333333',completionAuditVersion:1,automatic:true,reason:'Build, test and review the requested app.',status:'queued',currentRole:null,project:'fixture-app',projectType:'desktop',type:'project',objective:'Build a complex desktop app with tests.',model:session.model,web:false,run:false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),steps:roleNames.map(([id,name])=>({id,name,status:'pending',output:'',calls:0})),validation:null,events:[]};
  let stream=null,teamListReads=0,teamMemoryReads=0;
  const send=event=>stream.write(JSON.stringify(event)+'\n');
  const server=http.createServer(async(req,res)=>{
    try{
      const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
      if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:session.model,details:{family:'qwen3'}}],loaded:[]},gpu:null});
      if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
      if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
      if(req.url==='/api/speculative')return json({enabled:false,config:{}});
      if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});
      if(req.url===`/api/sessions/${sessionId}`)return json({session});
      if(req.url==='/api/teams'){teamListReads++;return json({tasks:[team]});}
      if(req.url===`/api/teams/${team.id}`)return json({task:team});
      if(req.url?.startsWith('/api/team-memory')){teamMemoryReads++;return json({entries:[]});}
      if(req.url===`/api/sessions/${sessionId}/messages`){
        let body='';for await(const chunk of req)body+=chunk;
        session.messages.push({id:'user-fixture',role:'user',content:JSON.parse(body).content});
        res.writeHead(200,{'Content-Type':'application/x-ndjson'});res.flushHeaders();stream=res;return;
      }
      if(req.url?.startsWith('/api/'))return json({ok:true});
      const files={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'};
      const file=files[req.url];if(!file){res.writeHead(404);return res.end();}
      res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(sourceRoot,'public',file)));
    }catch(error){res.writeHead(500);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
  const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(id=>localStorage.setItem('vanta.lastSession.v1',id),sessionId);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('#message-input').fill(team.objective);await page.locator('#send-button').click();
  const deadline=Date.now()+5000;while(!stream&&Date.now()<deadline)await delay(10);assert.ok(stream,'chat stream opened');
  send({type:'team',team});
  const card=()=>page.locator('.message.assistant').last().locator('.response-team');
  await card().waitFor();assert.match(await card().textContent(),/Automatic six-role team.*Queued.*0 of 6 roles completed/s);
  assert.equal(await card().locator('.response-team-role[data-status=pending]').count(),6);
  assert.equal(await page.locator('#teams-count').textContent(),'1');
  team={...team,status:'running',currentRole:'tester',reason:'Complex repair <script>window.teamInjected=true</script>',steps:team.steps.map((step,index)=>({...step,status:index<3?'completed':index===3?'running':'pending',output:index<3?'Actual saved role report':''}))};
  send({type:'team',team});
  await page.waitForFunction(()=>document.querySelector('.response-team-role[data-role=tester]')?.dataset.status==='running');
  assert.match(await card().textContent(),/3 of 6 roles completed/);
  assert.equal(await card().locator('.response-team-role[data-status=completed]').count(),3);
  assert.equal(await card().locator('script').count(),0);assert.equal(await page.evaluate(()=>window.teamInjected),undefined);
  assert.match(await page.locator('#agent-toggle').getAttribute('title'),/activate automatically/);
  assert.doesNotMatch(await page.locator('.agent-section').textContent(),/remain optional/);
  team={...team,reason:'Implementation, testing and review are needed for this desktop build.'};send({type:'team',team});
  await page.waitForFunction(()=>document.querySelector('.response-team-reason')?.textContent==='Implementation, testing and review are needed for this desktop build.');
  if(process.env.VANTA_UI_EVIDENCE_DIR){await mkdir(process.env.VANTA_UI_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.VANTA_UI_EVIDENCE_DIR,'automatic-team-progress.png'),fullPage:true});}
  await card().locator('.response-team-open').click();
  await page.waitForFunction(()=>document.body.classList.contains('teams-mode')&&document.querySelector('.team-detail-title')?.textContent==='Build a complex desktop app with tests.');
  assert.equal(await page.locator('#teams-detail .team-stage').count(),6);
  await page.locator('#teams-detail .team-stage').first().evaluate(node=>{node.dataset.preserved='yes';node.open=true;});
  const memoryReads=teamMemoryReads;
  team={...team,updatedAt:new Date(Date.now()+1000).toISOString(),activity:{stats:{outputTokens:42}},events:[{at:new Date().toISOString(),role:'tester',message:'Model progress fixture'}]};
  await page.locator('#team-refresh').click();await page.waitForFunction(()=>document.querySelector('.team-activity')?.textContent.includes('Model progress fixture'));
  assert.equal(await page.locator('#teams-detail .team-stage').first().getAttribute('data-preserved'),'yes','Progress must not replace the expanded detail tree');assert.equal(teamMemoryReads,memoryReads,'Progress alone does not reload persistent memory');
  team={...team,steps:team.steps.map((step,i)=>i===0?{...step,output:'Updated same-stage report'}:step),control:{state:'paused',message:'Paused fixture'}};
  await page.locator('#team-refresh').click();await page.waitForFunction(()=>document.querySelector('#teams-detail')?.textContent.includes('Updated same-stage report'));
  assert.ok(await page.locator('#teams-detail .team-stage').first().evaluate(node=>node.open));assert.equal(await page.locator('#teams-detail').getByRole('button',{name:'Resume task'}).count(),1);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  await delay(150);const hiddenReads=teamListReads;await delay(2850);assert.equal(teamListReads,hiddenReads,'Hidden team workspace must not poll');
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));});
  const resumedDeadline=Date.now()+2000;while(teamListReads===hiddenReads&&Date.now()<resumedDeadline)await delay(20);assert.ok(teamListReads>hiddenReads,'Returning to the tab refreshes state');
  await page.locator('#teams-nav').click();
  team={...team,status:'completed',currentRole:null,validation:{passed:true,checks:['Offline syntax fixture'],failures:[],skipped:['Live integration untested']},steps:team.steps.map(step=>({...step,status:'completed',output:'Actual completed role report'})),result:'Completed based on recorded checks.'};
  const final={id:'answer-fixture',role:'assistant',model:session.model,content:'The local project is ready.\n```js\n// inspected output\n```',team,responseState:'completed',createdAt:new Date().toISOString()};
  session.messages.push(final);send({type:'done',message:final,complete:true});stream.end();stream=null;
  await page.waitForFunction(()=>document.querySelector('.response-team')?.dataset.status==='completed');
  assert.equal(await page.locator('#teams-count').textContent(),'0','Terminal chat results update the active-team badge.');
  assert.match(await card().textContent(),/6 of 6 roles completed/);
  assert.match(await card().textContent(),/Recorded checks passed · 1 skipped · behavior unverified/);
  assert.equal(await page.locator('.message-tools').getByText('Build this locally',{exact:true}).count(),0,'Delegated work must not offer a duplicate build action.');
  await page.reload();await card().waitFor();
  assert.equal(await card().locator('.response-team-role[data-status=completed]').count(),6);
  assert.equal(await card().getAttribute('data-task-id'),team.id);
  await card().locator('.response-team-open').click();
  await page.waitForFunction(()=>document.body.classList.contains('teams-mode')&&document.querySelector('.team-detail-title')?.textContent==='Build a complex desktop app with tests.');
  await page.locator('#teams-nav').click();
  const interrupted={...team,status:'failed',validation:{passed:false,checks:[],failures:['Offline fixture failure'],skipped:[]},steps:team.steps.map((step,index)=>({...step,status:index===0?'failed':'pending',output:''}))};
  session.messages=[{...final,team:interrupted}];await page.reload();await card().waitFor();
  assert.match(await card().textContent(),/Failed.*0 of 6 roles completed/s);
  assert.match(await card().textContent(),/Checks need attention/);
  assert.equal(await card().locator('.response-team-role-status').filter({hasText:'Not run'}).count(),5,'Unstarted roles are not claimed to have worked after a terminal failure.');
  const pending={tool:'site_task',project:'fixture-app',script:'start',status:'needs_setup',message:'The browser runtime is missing.',diagnostics:'Controlled missing runtime <script>window.auditInjected=true</script>',guidance:'Install the matching browser before retrying.'};
  team={...team,status:'needs_fixes',pendingToolActions:[pending],validation:{passed:false,scope:'checks_incomplete',functionalityVerified:false,checks:['Source syntax OK'],failures:['Unresolved site_task start'],skipped:[],pendingToolActions:[pending]}};
  session.messages=[{...final,team,actions:[{tool:'site_check',project:'fixture-app',success:false,status:'incomplete',error:'Required browser audit could not run: Controlled missing runtime.'}]}];
  await page.reload();await card().waitFor();
  assert.match(await card().textContent(),/Needs fixes/);assert.match(await card().textContent(),/behavior unverified · 1 unresolved tool action/);
  assert.match(await page.locator('.agent-error-details').textContent(),/Required browser audit could not run: Controlled missing runtime/);
  await card().locator('.response-team-open').click();await page.waitForFunction(()=>document.querySelector('#teams-detail .team-validation')?.textContent.includes('Unresolved tool actions'));
  const validation=page.locator('#teams-detail .team-validation');assert.equal(await validation.locator('script').count(),0);assert.equal(await page.evaluate(()=>window.auditInjected),undefined);
  assert.match(await validation.textContent(),/Controlled missing runtime <script>/);assert.match(await validation.textContent(),/Install the matching browser before retrying/);assert.equal(await validation.evaluate(node=>node.classList.contains('pass')),false);
  await page.locator('#teams-nav').click();
  // Old chat snapshots are hydrated from the audited team record without rewriting the conversation.
  team={...team,completionAudit:{historical:true,reviewRequired:true},validation:{...team.validation,scope:'historical_review_required'}};
  const legacySnapshot={...team,status:'completed',completionAuditVersion:undefined,completionAudit:undefined,pendingToolActions:[],validation:{passed:true,checks:['Old syntax check'],failures:[],skipped:[]}};
  const legacyMessage={...final,team:legacySnapshot};session.messages=[legacyMessage];
  await page.reload();await card().waitFor();await page.waitForFunction(()=>document.querySelector('.response-team')?.dataset.status==='needs_fixes');
  assert.match(await card().textContent(),/historical verification needs review/);assert.equal(legacyMessage.team.status,'completed','Hydrating the dashboard must not rewrite saved chat history.');
  team={...team,type:'analysis',project:'chat-review-internal',projectType:'website',readOnly:true,status:'completed',pendingToolActions:[],completionAudit:undefined,web:true,run:false,computer:false,publish:true,validation:{passed:true,checks:[],failures:[],skipped:['Analysis only']}};
  session.messages=[{...final,team}];await page.reload();await card().waitFor();
  assert.match(await card().textContent(),/Analysis \/ architecture/);
  assert.match(await card().textContent(),/Advisory analysis · no implementation or runtime checks/);
  assert.doesNotMatch(await card().textContent(),/chat-review-internal|checks passed/);
  await card().locator('.response-team-open').click();await page.waitForFunction(()=>document.querySelector('#teams-detail .team-kicker')?.textContent==='ANALYSIS / ARCHITECTURE');
  assert.match(await page.locator('#teams-detail .team-detail-metadata').textContent(),/Chat context · no project directory/);
  assert.match(await page.locator('#teams-detail .team-detail-metadata').textContent(),/Web on · Run off · Computer off · Public sharing on/);
  assert.match(await page.locator('#teams-detail .team-validation').textContent(),/No implementation checks were run/);
  assert.match(await page.locator('#teams-task-list .team-task-kind').textContent(),/ANALYSIS \/ ARCHITECTURE/);
  assert.doesNotMatch(await page.locator('#teams-task-list .team-task-meta').textContent(),/chat-review-internal/);
  team={...team,type:'project',project:'fixture-app',projectType:'desktop',readOnly:true,web:false,run:true,computer:true,publish:false,validation:{passed:true,checks:['Offline syntax fixture'],failures:[],skipped:['Project scripts disabled for review']}};
  session.messages=[{...final,team}];await page.reload();await card().waitFor();
  assert.match(await card().textContent(),/fixture-app · Read-only review/);
  await card().locator('.response-team-open').click();await page.waitForFunction(()=>document.querySelector('#teams-detail .team-kicker')?.textContent==='READ-ONLY REVIEW');
  assert.match(await page.locator('#teams-detail .team-detail-metadata').textContent(),/Read-only review · Windows desktop app/);
  assert.match(await page.locator('#teams-detail .team-detail-metadata').textContent(),/Web off · Run on · Computer on · Public sharing off/);
  assert.match(await page.locator('#teams-detail .team-detail-metadata').textContent(),/no file edits or project scripts/);
  assert.equal(await page.locator('#teams-task-list .team-task-kind').textContent(),'READ-ONLY REVIEW');
  assert.deepEqual(errors,[]);
});

async function restoredTeamFixture(t){
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
  const sessionId='44444444-4444-4444-8444-444444444444',taskId='55555555-5555-4555-8555-555555555555';
  const roles=[['orchestrator','Orchestrator'],['researcher','Researcher'],['coder','Coding agent'],['tester','Testing agent'],['reviewer','Review agent'],['improver','Improvement agent']];
  const snapshot={id:taskId,automatic:true,completionAuditVersion:1,status:'queued',currentRole:null,type:'project',project:'restored-app',projectType:'desktop',model:'qwen3:14b',steps:roles.map(([id,name])=>({id,name,status:'pending',output:'',calls:0}))};
  const session={id:sessionId,title:'Restored team',model:snapshot.model,createdAt:new Date().toISOString(),messages:[{id:'restored-user',role:'user',content:'Build and verify my desktop app.'},{id:'restored-assistant',role:'assistant',content:'The six-role workflow was queued.',team:structuredClone(snapshot)}]};
  let task={...structuredClone(snapshot),status:'running',currentRole:'orchestrator'},mode='hold',reads=0,activeReads=0,maxActiveReads=0;
  const pending=[],writes=[],errors=[];
  const server=http.createServer(async(req,res)=>{
    try{
      const json=data=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(data));};
      if(req.method!=='GET'){writes.push(req.url);res.statusCode=405;return json({error:'This fixture only permits status reads.'});}
      if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:snapshot.model,details:{family:'qwen3'}}],loaded:[]},gpu:null});
      if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
      if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
      if(req.url==='/api/speculative')return json({enabled:false,config:{}});
      if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});
      if(req.url===`/api/sessions/${sessionId}`)return json({session});
      if(req.url==='/api/teams')return json({tasks:[task]});
      if(req.url===`/api/teams/${taskId}`){
        reads++;activeReads++;maxActiveReads=Math.max(maxActiveReads,activeReads);res.once('close',()=>activeReads--);
        if(mode==='hold'){pending.push(res);return;}
        if(mode==='fail'){res.statusCode=503;return json({error:'Controlled status outage.'});}
        return json({task});
      }
      if(req.url?.startsWith('/api/'))return json({ok:true});
      const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
      if(!file){res.statusCode=404;return res.end();}
      res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(sourceRoot,'public',file)));
    }catch(error){res.statusCode=500;res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{for(const response of pending)response.end();server.closeAllConnections();server.close(resolve);}));
  const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}});page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(id=>localStorage.setItem('vanta.lastSession.v1',id),sessionId);
  return {page,session,snapshot,errors,writes,get reads(){return reads;},get pending(){return pending.length;},get maxActiveReads(){return maxActiveReads;},
    setMode(value){mode=value;},setTask(value){task={...task,...value};},
    reply(value=task){const response=pending.shift();assert.ok(response,'Expected a pending team-status read');response.setHeader('content-type','application/json');response.end(JSON.stringify({task:value}));},
    async open(){await page.goto(`http://127.0.0.1:${server.address().port}`);await page.locator('.response-team').waitFor();},
    async waitReads(count){const deadline=Date.now()+12000;while(reads<count&&Date.now()<deadline)await delay(20);assert.equal(reads,count);}
  };
}

test('restored queued chat reconciles actual roles and original failure with GET only, then stops polling',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const f=await restoredTeamFixture(t);await f.open();await f.waitReads(1);
  assert.equal(await f.page.locator('.response-team').getAttribute('data-status'),'queued');
  f.reply({...f.snapshot,status:'running',currentRole:'tester',steps:f.snapshot.steps.map((step,index)=>({...step,status:index<3?'completed':index===3?'running':'pending'}))});
  await f.page.waitForFunction(()=>document.querySelector('.response-team-role[data-role=tester]')?.dataset.status==='running');
  assert.match(await f.page.locator('.response-team').textContent(),/3 of 6 roles completed/);
  await f.waitReads(2);
  const error='Original planner error: malformed tool-call XML <script>window.teamStatusInjected=true</script>';
  f.reply({...f.snapshot,status:'failed',error,steps:f.snapshot.steps.map((step,index)=>({...step,status:index===0?'failed':'pending'}))});
  await f.page.waitForFunction(()=>document.querySelector('.response-team')?.dataset.status==='failed');
  assert.match(await f.page.locator('.response-team-error').textContent(),/Original planner error: malformed tool-call XML <script>/);
  assert.equal(await f.page.locator('.response-team script').count(),0);assert.equal(await f.page.evaluate(()=>window.teamStatusInjected),undefined);
  assert.equal(await f.page.locator('.response-team-role-status').filter({hasText:'Not run'}).count(),5);
  const terminalReads=f.reads;await delay(3200);assert.equal(f.reads,terminalReads,'Terminal status must not keep polling.');
  assert.equal(f.maxActiveReads,1);assert.deepEqual(f.writes,[],'Status recovery must not start, retry, cancel or overwrite a task.');
  assert.equal(f.session.messages[1].team.status,'queued','Reconciliation must not rewrite saved conversation data.');
  assert.equal(f.session.messages[1].content,'The six-role workflow was queued.');assert.deepEqual(f.errors,[]);
});

test('restored-team reads pause while hidden and ignore a late response after leaving the chat',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const f=await restoredTeamFixture(t);await f.open();await f.waitReads(1);
  await f.page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  f.reply({...f.snapshot,status:'failed',error:'Late hidden-page result.'});
  await delay(3200);assert.equal(f.reads,1);assert.equal(await f.page.locator('.response-team').getAttribute('data-status'),'queued','A hidden-page response must not update the active chat.');
  await f.page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));});
  await f.waitReads(2);
  await f.page.locator('#new-chat').click();await f.page.locator('#empty-state').waitFor({state:'visible'});
  f.reply({...f.snapshot,status:'completed',steps:f.snapshot.steps.map(step=>({...step,status:'completed'}))});
  await delay(3200);assert.equal(f.reads,2);
  assert.equal(await f.page.locator('#empty-state').isVisible(),true,'A late result must not reopen the previous chat.');
  assert.equal(await f.page.locator('#chat-view').isVisible(),false);
  assert.equal(await f.page.locator('.response-team').isVisible(),false);
  assert.equal(await f.page.locator('.response-team').getAttribute('data-status'),'queued','The hidden previous card must not receive the late completed result.');
  assert.equal(f.maxActiveReads,1);assert.deepEqual(f.writes,[]);assert.deepEqual(f.errors,[]);
});

test('restored-team status failures have bounded retries and reopening reads actual cancellation without rerunning work',{skip:available?false:'Bundled Chromium required',timeout:35000},async t=>{
  const f=await restoredTeamFixture(t);f.setMode('fail');await f.open();await f.waitReads(3);
  await f.page.waitForFunction(()=>document.querySelector('.response-team-refresh-error')?.textContent.includes('Reopen or reload this chat'));
  assert.equal(await f.page.locator('.response-team').getAttribute('data-status'),'queued','A failed status read cannot invent a task outcome.');
  const failedReads=f.reads;await delay(3200);assert.equal(f.reads,failedReads,'Repeated status failures must stop after three attempts.');
  f.setMode('respond');f.setTask({status:'cancelled',currentRole:null});
  await f.page.locator('#session-list .session-row-main').click();
  await f.page.waitForFunction(()=>document.querySelector('.response-team')?.dataset.status==='cancelled');
  assert.equal(await f.page.locator('.response-team-refresh-error').count(),0);assert.equal(f.reads,4);
  await delay(3200);assert.equal(f.reads,4);assert.deepEqual(f.writes,[],'Reading a cancelled task must not redeploy or cancel it again.');
  assert.equal(f.session.messages[1].team.status,'queued');assert.equal(f.maxActiveReads,1);assert.deepEqual(f.errors,[]);
});
