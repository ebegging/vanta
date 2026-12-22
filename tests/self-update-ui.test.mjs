import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||root;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const {JSDOM}=createRequire(path.join(runtime||root,'package.json'))('jsdom');
const [app,teams,index]=await Promise.all(['app.js','teams.js','index.html'].map(file=>readFile(path.join(sourceRoot,'public',file),'utf8')));
const helper=app.slice(0,app.indexOf('\n(() => {'));
const original='a'.repeat(20),prepared='b'.repeat(20);
const task=(update={},overrides={})=>({id:'33333333-3333-4333-8333-333333333333',type:'self-improve',status:'applied',project:'vanta-update-fixture',objective:'Improve Vanta reliably',model:'fixture-model',completionAuditVersion:1,steps:[],actions:[],updatedAt:'2026-12-13T12:00:00Z',update:{mode:'packaged',canRebuild:true,runningBuildId:original,fromBuildId:original,toBuildId:prepared,state:'ready_for_restart',...update},...overrides});
const settle=()=>new Promise(resolve=>setTimeout(resolve,10));
function domFixture(t,html=index){
  const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'outside-only',pretendToBeVisual:true});t.after(()=>dom.window.close());
  const intervals=[];dom.window.setInterval=fn=>{intervals.push(fn);return intervals.length;};dom.window.confirm=()=>true;dom.window.eval(helper);
  return {window:dom.window,document:dom.window.document,intervals};
}
async function teamsFixture(t,initial){
  const f=domFixture(t),requests=[];let saved=initial,disconnected=false,installReply=null;
  f.window.fetch=async(url,options={})=>{
    requests.push({url,options});
    if(disconnected)throw new TypeError('Failed to fetch');
    let body={};
    if(url==='/api/teams')body=options.method==='POST'?{task:saved}:{tasks:[saved]};
    else if(url===`/api/teams/${saved.id}`)body={task:saved};
    else if(url===`/api/teams/${saved.id}/install`){saved={...saved,update:{...saved.update,state:'waiting_for_idle',message:'Installer accepted; waiting for current work.'}};body=installReply||{task:saved,update:saved.update};}
    else if(url.startsWith('/api/team-memory'))body={entries:[]};
    else if(url==='/api/speculative')body={enabled:false,config:{}};
    return {ok:true,status:200,json:async()=>body};
  };
  f.window.eval(teams);f.document.querySelector('#teams-nav').click();await settle();
  return {...f,requests,detail:f.document.querySelector('#teams-detail'),save:value=>{saved=value;},disconnect:value=>{disconnected=value;},refresh:async()=>{f.intervals[0]();await settle();}};
}
function chatFixture(t,initial){
  const f=domFixture(t,'<!doctype html><main id="messages"><article data-message-id="message"><div class="message-body"></div></article></main>');
  let saved=initial,disconnected=false;const message={id:'message',role:'assistant',team:initial};
  Object.assign(f.window,{state:{currentId:'session',current:{messages:[message]},streaming:false},els:{messages:f.document.querySelector('#messages')},teamLocalFileResults:new Map(),localResultLinks:()=>null,updateActivityPanel:()=>{},icon:()=>f.document.createElement('span')});
  f.window.fetch=async()=>{if(disconnected)throw new TypeError('Failed to fetch');return {ok:true,status:200,json:async()=>({task:saved})};};
  const start=app.indexOf('  const historicalTeamAudits='),end=app.indexOf('\n  function computerScreenshotUrl(',start);assert.ok(start>=0&&end>start);
  f.window.eval(app.slice(start,end)+'\nwindow.chatUpdateTest={visibleChatTeams,refreshVisibleChatTeam,updateTeamPanel,teamProgressSnapshot,refreshes:chatTeamRefreshes};');
  const api=f.window.chatUpdateTest,article=f.document.querySelector('article');api.updateTeamPanel(article,message);
  return {...f,message,article,api,save:value=>{saved=value;},disconnect:value=>{disconnected=value;},refresh:async()=>{const metadata=api.refreshes.get('session:'+message.team.id);if(metadata)metadata.nextAt=0;await api.refreshVisibleChatTeam();}};
}

test('Teams shows the backend build failure after approval, preserves diagnostics, and identifies both builds',async t=>{
  const f=await teamsFixture(t,task({state:'failed',message:'Source is saved, but the approved build did not pass diagnostics.',error:'Compiler failure <script>bad()</script>'}));
  assert.equal(f.detail.querySelector('.team-detail-head .team-state').textContent,'Update failed');
  assert.match(f.detail.textContent,/Source is saved, but the approved build did not pass diagnostics/);
  assert.match(f.detail.textContent,/Compiler failure <script>bad\(\)<\/script>/);
  assert.match(f.detail.textContent,new RegExp('Running build '+original+' · Prepared build '+prepared));
  assert.equal(f.detail.querySelectorAll('script').length,0);
  assert.ok([...f.detail.querySelectorAll('button')].some(button=>button.textContent==='Retry update build'));
});

test('source mode and unavailable install integration disclose their actual next steps',async t=>{
  const f=await teamsFixture(t,task({mode:'source',state:'source_applied',canRebuild:false,message:'Source saved. Restart the Node source launcher to use the approved changes.'}));
  assert.match(f.detail.textContent,/Restart the Node source launcher/);
  assert.ok(![...f.detail.querySelectorAll('button')].some(button=>/Install update|Retry update build/.test(button.textContent)));
  f.save(task({canInstall:false,message:'The current launcher cannot start installation from this session.'}));await f.refresh();
  assert.match(f.detail.textContent,/current launcher cannot start installation/);
  assert.match(f.detail.textContent,/Launch Vanta Unified.exe/);
  assert.ok(![...f.detail.querySelectorAll('button')].some(button=>button.textContent==='Install update'));
});

test('a staged source proposal does not imply unrun integration checks passed',async t=>{
  const f=await teamsFixture(t,task(null,{status:'awaiting_approval',update:null,validation:{passed:true,checks:['Syntax checked'],failures:[],skipped:[],selfUpdate:{sourceSnapshotVerified:true,syntaxPassed:true,integration:{status:'not_run',message:'Run permission was disabled.'},readyForApproval:false}}}));
  assert.match(f.detail.textContent,/Candidate snapshot: verified · Syntax checks: passed/);
  assert.match(f.detail.textContent,/Required integration checks: not run/);
  assert.match(f.detail.textContent,/Run permission was disabled/);
  assert.match(f.detail.textContent,/required validation is not complete/);
});

test('Install update requests one handoff, reconnects through downtime, and reports the verified running build',async t=>{
  const f=await teamsFixture(t,task()),button=[...f.detail.querySelectorAll('button')].find(item=>item.textContent==='Install update');assert.ok(button);
  button.click();button.click();await settle();
  const installs=f.requests.filter(request=>request.url.endsWith('/install'));assert.equal(installs.length,1);assert.equal(installs[0].options.method,'POST');assert.equal(installs[0].options.headers.Authorization,undefined);
  assert.match(f.detail.textContent,/Waiting for current work/);assert.match(f.detail.textContent,/Installer accepted/);
  f.disconnect(true);await f.refresh();assert.match(f.detail.textContent,/Vanta is restarting. Reconnecting/);assert.doesNotMatch(f.document.querySelector('#toast').textContent,/Failed to fetch/);
  f.disconnect(false);f.save(task({state:'active',runningBuildId:prepared,updaterState:'active',message:'The approved update is running.'}));await f.refresh();
  assert.equal(f.detail.querySelector('.team-detail-head .team-state').textContent,'Update running');assert.doesNotMatch(f.detail.textContent,/Reconnecting/);
});

test('an active receipt for a different executable never claims the update is currently running',async t=>{
  const f=await teamsFixture(t,task({state:'active',message:'The approved update is running.'}));
  assert.equal(f.detail.querySelector('.team-detail-head .team-state').textContent,'Not the running build');
  assert.match(f.detail.textContent,/not the build currently running/);assert.doesNotMatch(f.detail.textContent,/The approved update is running/);
});

test('an active receipt without the running build identity does not claim activation',async t=>{
  const f=await teamsFixture(t,task({state:'active',runningBuildId:null,message:'The approved update is running.'}));
  assert.equal(f.detail.querySelector('.team-detail-head .team-state').textContent,'Activation not verified');
  assert.match(f.detail.textContent,/has not verified that the prepared update is running/);
  assert.doesNotMatch(f.detail.textContent,/The approved update is running|Update running/);
  const chat=chatFixture(t,task({state:'active',runningBuildId:null,message:'The approved update is running.'}));
  assert.equal(chat.article.querySelector('.response-team-status').textContent,'Activation not verified');
  assert.doesNotMatch(chat.article.textContent,/The approved update is running|Update running/);
  assert.equal(f.window.VantaSelfUpdate.phase({state:'active',runningBuildId:prepared}),'activation_unverified');
});

test('an installer activation message cannot claim the prepared build runs in an older session',async t=>{
  const update={state:'waiting_for_idle',updaterState:'active',message:'The approved update is running.'};
  const f=await teamsFixture(t,task(update));
  assert.equal(f.detail.querySelector('.team-detail-head .team-state').textContent,'Waiting for current work');
  assert.match(f.detail.textContent,/has not verified that the prepared update is running/);
  assert.doesNotMatch(f.detail.textContent,/The approved update is running|Update running/);
  const chat=chatFixture(t,task(update));
  assert.doesNotMatch(chat.article.textContent,/The approved update is running|Update running/);
  assert.equal(chat.api.visibleChatTeams().length,1,'Keep checking the pending update until the running build is known.');
});

test('chat refresh follows review, approved builds and installation until the matching build is active',async t=>{
  const f=chatFixture(t,task(null,{status:'awaiting_approval',update:null}));assert.equal(f.api.visibleChatTeams().length,1);
  f.save(task({state:'rebuilding',message:'Building approved sources.'}));await f.refresh();assert.equal(f.message.team.update.state,'rebuilding');assert.match(f.article.textContent,/Building approved sources/);
  f.save(task({state:'waiting_for_idle',message:'Waiting for the current chat.'}));await f.refresh();assert.equal(f.message.team.update.state,'waiting_for_idle');assert.match(f.article.textContent,/Waiting for the current chat/);
  f.disconnect(true);for(let i=0;i<4;i++)await f.refresh();assert.match(f.article.textContent,/Vanta is restarting. Reconnecting/);assert.equal(f.api.refreshes.get('session:'+f.message.team.id).blocked,false);
  f.disconnect(false);f.save(task({state:'active',updaterState:'active',runningBuildId:prepared,message:'Verified new build is running.'}));await f.refresh();
  assert.equal(f.article.querySelector('.response-team-status').textContent,'Update running');assert.match(f.article.textContent,/Verified new build is running/);assert.doesNotMatch(f.article.textContent,/Reconnecting/);assert.equal(f.api.visibleChatTeams().length,0);
});

test('chat surfaces a failed approved build and stops polling its terminal receipt',async t=>{
  const f=chatFixture(t,task({state:'rebuilding'}));
  f.save(task({state:'failed',message:'The executable build failed.',error:'Compiler could not finish.'}));await f.refresh();
  assert.equal(f.message.team.status,'applied');assert.equal(f.article.querySelector('.response-team-status').textContent,'Update failed');
  assert.match(f.article.textContent,/The executable build failed/);assert.match(f.article.textContent,/Compiler could not finish/);assert.equal(f.api.visibleChatTeams().length,0);
});

test('manual software tasks preserve their type while self-improvement omits hidden project defaults',async t=>{
  const f=await teamsFixture(t,task()),select=f.document.querySelector('#composer-model');
  select.append(new f.window.Option('Fixture model','fixture-model'));select.value='fixture-model';select.dispatchEvent(new f.window.Event('change'));
  assert.equal(f.document.querySelector('#team-project-type').value,'auto');
  f.document.querySelector('#team-project-type').value='application';f.document.querySelector('#team-project-type').dispatchEvent(new f.window.Event('change'));
  f.document.querySelector('#team-project').value='software-project';f.document.querySelector('#team-objective').value='Inspect the existing software and improve its tests.';
  f.document.querySelector('#team-submit').click();await settle();
  let submitted=JSON.parse(f.requests.filter(item=>item.url==='/api/teams'&&item.options.method==='POST').at(-1).options.body);
  assert.equal(submitted.project,'software-project');assert.equal(submitted.projectType,'application');
  f.document.querySelector('#team-type').value='self-improve';f.document.querySelector('#team-type').dispatchEvent(new f.window.Event('change'));
  f.document.querySelector('#team-project').value='my-app';f.document.querySelector('#team-project-type').value='website';f.document.querySelector('#team-objective').value='Improve Vanta and verify the source changes.';
  f.document.querySelector('#team-submit').click();await settle();
  submitted=JSON.parse(f.requests.filter(item=>item.url==='/api/teams'&&item.options.method==='POST').at(-1).options.body);
  assert.equal(submitted.type,'self-improve');assert.equal(Object.hasOwn(submitted,'project'),false);assert.equal(Object.hasOwn(submitted,'projectType'),false);
  assert.match(f.detail.textContent,/Vanta source update/);
});

test('automatic project selection preserves explicit platform requests for backend detection',async t=>{
  const f=await teamsFixture(t,task()),select=f.document.querySelector('#composer-model');
  select.append(new f.window.Option('Fixture model','fixture-model'));select.value='fixture-model';select.dispatchEvent(new f.window.Event('change'));
  for(const objective of ['Build a Windows desktop application.','Build a Python data processing program.','Build a website with a public homepage.']){
    assert.equal(f.document.querySelector('#team-project-type').value,'auto');
    f.document.querySelector('#team-objective').value=objective;f.document.querySelector('#team-submit').click();await settle();
    const submitted=JSON.parse(f.requests.filter(item=>item.url==='/api/teams'&&item.options.method==='POST').at(-1).options.body);
    assert.equal(submitted.projectType,'auto');assert.equal(submitted.objective,objective);
  }
});

test('chat refresh replaces stale project names and website types with the actual software project',async t=>{
  const f=chatFixture(t,task(null,{type:'project',status:'queued',project:'my-app',projectType:'website',update:null}));
  f.save(task(null,{type:'project',status:'completed',project:'actual-software',projectType:'application',update:null}));await f.refresh();
  assert.equal(f.message.team.project,'actual-software');assert.equal(f.message.team.projectType,'application');
  assert.match(f.article.textContent,/actual-software/);assert.doesNotMatch(f.article.textContent,/my-app/);
});
