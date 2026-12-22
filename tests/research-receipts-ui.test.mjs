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
const [activity,app,teams,index]=await Promise.all(['activity.js','app.js','teams.js','index.html'].map(file=>readFile(path.join(sourceRoot,'public',file),'utf8')));

function fixture(t){
  const dom=new JSDOM('<!doctype html><main id="host"></main>',{url:'http://localhost/',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  dom.window.eval(activity);
  return {window:dom.window,document:dom.window.document,create:dom.window.VantaResearchActivity.create};
}
const url='https://example.test/catalog';
const outcomes=[
  {tool:'research_scrape',url,status:'completed',success:true,httpStatus:200,networkRequested:true,capturedAt:'2026-12-13T12:00:00.000Z',detail:'Captured public table <b>size & price</b>. HTTP 200.'},
  {tool:'research_read',url,status:'completed',success:true,networkRequested:false,detail:'Read the saved document. No website request was sent.'},
  {tool:'research_inspect',url,status:'partial',success:true,networkRequested:false,detail:'Inspected the saved capture. Source update time remains unverified.'},
  {tool:'research_tables',url,status:'needs_capture',success:false,networkRequested:false,detail:'Legacy capture lacks table cells; no table was reconstructed.'},
  {tool:'research_changes',url,status:'partial',success:true,networkRequested:false,detail:'Compared two saved captures; extraction was partial.'},
  {tool:'research_scrape',url,status:'rate_limited',success:false,httpStatus:429,networkRequested:true,detail:'Capture failed with HTTP 429. No automatic retry was scheduled.',error:'HTTP 429 <img src=x onerror="window.receiptInjected=true">'}
];

test('research receipts show exact text, failures, partial states and capture metadata without interpreting HTML',t=>{
  const {document,window,create}=fixture(t),view=create(outcomes);
  document.querySelector('#host').append(view);
  assert.equal(view.open,true);
  assert.equal(view.querySelector('summary').textContent,'Research · what happened');
  const entries=[...view.querySelectorAll('.research-receipt')];
  assert.deepEqual(entries.map(entry=>entry.dataset.status),outcomes.map(action=>action.status));
  assert.deepEqual(entries.map(entry=>entry.querySelector('.research-receipt-detail').textContent),outcomes.map(action=>action.detail));
  assert.match(entries[0].textContent,/HTTP status: 200/);
  assert.match(entries[0].textContent,/Captured at: 2026-12-13T12:00:00.000Z/);
  assert.match(entries[1].textContent,/Website request: no/);
  assert.match(entries[3].textContent,/needs_capture.*Success recorded: no/);
  assert.match(entries[5].textContent,/HTTP status: 429/);
  assert.equal(entries[5].querySelector('.research-receipt-error').textContent,outcomes[5].error);
  assert.equal(view.querySelectorAll('img,script,b').length,0);
  assert.equal(window.receiptInjected,undefined);
});

test('every research outcome survives shared URLs, repeated tools and long action histories in original order',t=>{
  const {create}=fixture(t);
  const actions=[{tool:'search_web',success:true,url},...outcomes,...Array.from({length:8},(_,index)=>({tool:'research_read',url,success:true,detail:`Saved read ${index}`}))];
  const entries=[...create(actions).querySelectorAll('.research-receipt')];
  const expected=actions.slice(1);
  assert.equal(entries.length,14);
  assert.deepEqual(entries.map(entry=>entry.dataset.tool),expected.map(action=>action.tool));
  assert.deepEqual(entries.map(entry=>entry.querySelector('.research-receipt-detail').textContent),expected.map(action=>action.detail));
  assert.equal(create([]),null);
  assert.equal(create([{tool:'site_read',success:true}]),null);
  assert.equal(create(null),null);
});

test('local cooldowns show a recorded deadline and distinguish the prior HTTP response from this unsent request',t=>{
  const {create}=fixture(t),retryAt=Date.parse('2027-01-01T12:00:15Z');
  const view=create([{tool:'research_scrape',url,status:'rate_limited',success:false,recoverable:true,rateLimitSource:'local_interval',networkRequested:false,lastHttpStatus:200,retryAt,waitMs:15000,automaticRetryScheduled:false,error:'\u001b[31mResearch is cooling down for this host.\u001b[0m'}]);
  assert.match(view.textContent,/Local request cooldown/);assert.match(view.textContent,/Eligible after: 2027-01-01T12:00:15.000Z/);
  assert.match(view.textContent,/Last website response: HTTP 200/);assert.match(view.textContent,/HTTP status: unknown \(not recorded\)/);assert.match(view.textContent,/Website request: no/);
  assert.match(view.textContent,/No automatic retry is scheduled/);assert.match(view.textContent,/Success recorded: no/);
  assert.match(view.textContent,/Research is cooling down for this host\./);assert.doesNotMatch(view.textContent,/\u001b|Needs context|Success recorded: yes/);
});

test('website cooldowns and capture backoff preserve their distinct reported causes',t=>{
  const {create}=fixture(t);
  const view=create([{tool:'research_scrape',status:'rate_limited',success:false,rateLimitSource:'http_retry_after',httpStatus:429,lastHttpStatus:429,networkRequested:true,retryAt:'2027-01-01T12:00:00Z',automaticRetryScheduled:false,error:'HTTP 429 from the requested page.'},{tool:'research_scrape',status:'rate_limited',success:false,rateLimitSource:'capture_backoff',lastHttpStatus:null,networkRequested:false,automaticRetryScheduled:false,error:'Previous capture timed out.'}]);
  const [website,capture]=view.querySelectorAll('.research-receipt');assert.match(website.textContent,/Website Retry-After cooldown/);assert.match(website.textContent,/HTTP status: 429/);assert.match(website.textContent,/HTTP 429 from the requested page/);
  assert.match(capture.textContent,/Cooldown after capture failure/);assert.match(capture.textContent,/Previous capture timed out/);assert.doesNotMatch(capture.textContent,/network failure|HTTP 429|HTTP 200/);
});

test('an in-flight request has no invented completion deadline or countdown and does not schedule work',t=>{
  const {create,window}=fixture(t);let scheduled=0;window.setTimeout=()=>scheduled++;window.fetch=()=>{throw Error('A receipt must not make a request');};
  const view=create([{tool:'research_scrape',status:'rate_limited',success:false,rateLimitSource:'in_flight',networkRequested:false,retryAt:'2027-01-01T12:00:15Z',waitMs:15000,automaticRetryScheduled:false,error:'A request is already running.'}]);
  assert.match(view.textContent,/Request already in progress/);assert.match(view.textContent,/completion time is not known/);assert.doesNotMatch(view.textContent,/Eligible after|Reported wait|2027-01-01/);assert.equal(scheduled,0);
});

test('legacy receipts disclose missing details, request evidence and HTTP status without inventing success',t=>{
  const {create}=fixture(t);
  for(const tool of ['research_scrape','research_read']){
    const view=create([{tool,url}]);
    assert.equal(view.querySelector('.research-receipt').dataset.status,'unknown');
    assert.match(view.textContent,/Status: unknown \(not recorded\)/);
    assert.match(view.textContent,/What happened is unknown: no detailed receipt was recorded/);
    assert.match(view.textContent,/HTTP status: unknown \(not recorded\)/);
    assert.match(view.textContent,/Website request: unknown \(not recorded\)/);
    assert.doesNotMatch(view.textContent,/Success recorded: yes|Website request: (yes|no)(?!t)|No website request was sent|HTTP status: 200/);
  }
  const inconsistent=create([{tool:'research_tables',status:'partial',success:true,detail:'Some rows were read.',error:'The last table could not be read.'}]);
  assert.match(inconsistent.textContent,/The last table could not be read/,'An error remains visible even alongside a recorded success flag.');
  const legacyFailure=create([{tool:'research_scrape',success:false,error:{message:'Saved capture failed <script>bad()</script>'}}]);
  assert.equal(legacyFailure.querySelector('.research-receipt-detail').textContent,'Saved capture failed <script>bad()</script>');
  assert.doesNotMatch(legacyFailure.textContent,/What happened is unknown/);
  assert.match(legacyFailure.textContent,/HTTP status: unknown \(not recorded\)/);
  assert.match(legacyFailure.textContent,/Website request: unknown \(not recorded\)/);
  assert.equal(legacyFailure.querySelectorAll('script').length,0);
});

test('chat renders actual receipts after computer activity and retains existing failure diagnostics',t=>{
  const {window,document}=fixture(t);
  const article=document.createElement('article');article.innerHTML='<div class="message-body"></div>';document.querySelector('#host').append(article);
  Object.assign(window,{state:{current:null,currentId:'receipt-session'},previewObserve:()=>{},localResultLinks:()=>null,computerActivityView:()=>{const node=document.createElement('details');node.className='computer-history';return node;},computerObservationGuard:()=>false,browserLoginGuard:()=>false,icon:()=>document.createElement('span')});
  const start=app.indexOf('  function updateAgentPanel('),end=app.indexOf('\n  function testReportView(',start);
  assert.ok(start>=0&&end>start);
  window.eval(app.slice(start,end)+'\nwindow.renderReceiptChat=updateAgentPanel;');
  window.renderReceiptChat(article,{id:'receipt-message',actions:outcomes});
  const view=article.querySelector('.research-receipts');
  assert.equal(view.querySelectorAll('.research-receipt').length,outcomes.length);
  assert.equal(view.previousElementSibling.className,'computer-history');
  assert.match(article.querySelector('.agent-error-details').textContent,/HTTP 429/);
  assert.equal(article.querySelectorAll('img').length,0);
  window.renderReceiptChat(article,{id:'cooldown-message',actions:[{tool:'research_scrape',status:'rate_limited',success:false,recoverable:true,rateLimitSource:'local_interval',networkRequested:false,retryAt:'2027-01-01T12:00:00Z',automaticRetryScheduled:false,error:'\u001b[31mOriginal cooldown error\u001b[0m'}]});
  assert.match(article.querySelector('.web-sources-heading').textContent,/1 failed/);assert.match(article.querySelector('.web-source-items').textContent,/Local request cooldown/);
  assert.match(article.querySelector('.agent-error-details').textContent,/Original cooldown error/);assert.match(article.querySelector('.agent-error-details').textContent,/No automatic retry is scheduled/);assert.doesNotMatch(article.textContent,/\u001b|Needs context/);
});

test('team detail renders actual receipts after computer activity and retains validation failures',t=>{
  const {window,document}=fixture(t),detail=document.querySelector('#host');
  const el=(tag,cls,value)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(value!=null)node.textContent=value;return node;};
  Object.assign(window,{state:{},updates:{pending:()=>false},ids:{detail},roles:[],el,taskBadge:()=>el('span','','Completed'),line:(name,value)=>el('p','',`${name}: ${value}`),projectName:()=> 'Website',modelLabel:()=> 'Fixture model',strataModel:()=>false,cloudModel:()=>false,btn:label=>el('button','',label),updateState:()=>null,updateTeamActivity:()=>{}});
  window.VantaComputerActivity={create:()=>el('details','computer-history')};
  const start=teams.indexOf('  function renderDetail('),end=teams.indexOf('\n  async function act(',start);
  assert.ok(start>=0&&end>start);
  window.eval(teams.slice(start,end)+'\nwindow.renderReceiptTeam=renderDetail;');
  window.renderReceiptTeam({id:'receipt-team',type:'project',project:'fixture',status:'completed',objective:'Review saved research',actions:outcomes,validation:{passed:false,failures:['Existing validation failure'],checks:[],skipped:[]}});
  const view=detail.querySelector('.research-receipts');
  assert.equal(view.querySelectorAll('.research-receipt').length,outcomes.length);
  assert.equal(view.previousElementSibling.className,'computer-history');
  assert.match(detail.textContent,/Existing validation failure/);
  assert.match(view.textContent,/HTTP 429/);
  assert.equal(view.open,true);
});

test('the shared receipt component loads before both consumers',()=>{
  const activityScript=index.indexOf('src="/activity.js"'),appScript=index.indexOf('src="/app.js"'),teamsScript=index.indexOf('src="/teams.js"');
  assert.ok(activityScript>=0&&activityScript<appScript&&activityScript<teamsScript);
});
