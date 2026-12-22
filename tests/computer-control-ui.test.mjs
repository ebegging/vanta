import {revealControl} from './helpers/ui-controls.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium required',timeout:30000};
const SESSION='66666666-6666-4666-8666-666666666666';
const imagePath=id=>`/api/computer/screenshots/00000000-0000-4000-8000-${id.toString(16).padStart(12,'0')}.png`;

async function fixture(t,{computer,models=[{name:'qwen3:14b',capabilities:['completion','tools']},{name:'qwen3.8:27b',capabilities:['completion','tools','vision']}],actions=[],holdChat=false}={}){
  const session={id:SESSION,title:'Computer fixture',model:models[0].name,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:actions.length?[{id:'computer-result',role:'assistant',model:models[0].name,content:'Recorded computer task results.',responseState:'completed',createdAt:new Date().toISOString(),actions}]:[]};
  const status={ollama:{online:true,models,loaded:[]},gpu:null,capabilities:computer===undefined?{}:{computer}};
  const requests=[],mutations=[];let stream=null;
  const server=http.createServer(async(req,res)=>{
    requests.push(req.url);if(req.method!=='GET')mutations.push(req.url);
    const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
    if(req.url==='/api/status')return json(status);
    if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
    if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
    if(req.url==='/api/speculative')return json({enabled:false,config:{}});
    if(req.url==='/api/sessions')return json({sessions:actions.length?[{...session,messages:undefined}]:[]});
    if(req.url===`/api/sessions/${SESSION}`)return json({session});
    if(req.url===`/api/sessions/${SESSION}/messages`&&holdChat){for await(const chunk of req){}res.writeHead(200,{'content-type':'application/x-ndjson'});res.flushHeaders();stream=res;return;}
    if(req.url==='/api/teams')return json({tasks:[]});
    if(req.url?.startsWith('/api/computer/screenshots/')){res.setHeader('content-type','image/png');return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=','base64'));}
    if(req.url?.startsWith('/api/'))return json({ok:true});
    const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
    if(!file){res.writeHead(404);return res.end();}
    res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',file)));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[],outside=[];page.setDefaultTimeout(6000);
  page.on('pageerror',error=>errors.push(error.message));
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',async route=>{if(new URL(route.request().url()).origin!==origin){outside.push(route.request().url());return route.abort();}return route.continue();});
  await page.addInitScript(({id,model,hasActions})=>{if(!localStorage.getItem('vanta.settings.v1'))localStorage.setItem('vanta.settings.v1',JSON.stringify({model}));if(hasActions)localStorage.setItem('vanta.lastSession.v1',id);},{id:SESSION,model:models[0].name,hasActions:actions.length>0});
  await page.goto(origin);await page.waitForFunction(()=>document.querySelector('#composer-model')?.options.length>0);
  async function refresh(){const response=page.waitForResponse(r=>r.url().endsWith('/api/status')&&r.request().method()==='GET');await (await revealControl(page,'#sidebar-refresh')).click();await response;}
  return {page,status,session,requests,mutations,errors,outside,refresh,origin,send:event=>{assert.ok(stream,'The fixture chat must be active');stream.write(JSON.stringify(event)+'\n');},finish:()=>{stream.end();stream=null;},getStream:()=>stream};
}

test('computer controls show actual runtime and model readiness while preserving saved opt-outs',options,async t=>{
  const f=await fixture(t),{page}=f,card=page.locator('#computer-capability-card');
  await page.waitForFunction(()=>document.querySelector('#computer-capability-title')?.textContent==='Runtime not checked');
  assert.equal(await card.getAttribute('data-status'),'checking');assert.equal(await page.locator('#computer-toggle').getAttribute('aria-pressed'),'true');
  f.status.capabilities.computer={available:true,runtimeReady:true,reason:'Runtime verified',desktopWindows:true,windowSnapshot:true,inspect:true,desktopClick:true,keyboard:true,scroll:true,drag:true,launch:true,vision:{available:true,models:['qwen3.8:27b']}};
  await f.refresh();await page.waitForFunction(()=>document.querySelector('#computer-capability-title')?.textContent==='Computer control ready');
  assert.equal(await card.getAttribute('data-status'),'ready');assert.equal(await page.locator('#computer-capability-tools span').count(),8);
  assert.match(await page.locator('#computer-vision-status').textContent(),/need a vision model.*1 installed.*Window text is available/);
  await (await revealControl(page,'#composer-model')).selectOption('qwen3.8:27b');assert.match(await page.locator('#computer-vision-status').textContent(),/supported by the selected model/);
  await (await revealControl(page,'#computer-toggle')).click();assert.equal(await card.getAttribute('data-status'),'off');assert.equal(await page.locator('#computer-capability-title').textContent(),'Computer control is off');
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')));assert.equal(saved.computer,false);assert.equal(saved.agent,true);
  await page.reload();await page.waitForFunction(()=>document.querySelector('#computer-capability-card')?.dataset.status==='off');assert.equal(await page.locator('#computer-toggle').getAttribute('aria-pressed'),'false');
  assert.deepEqual(f.mutations,[],'Runtime reads and Computer opt-out do not execute a computer action.');
  await (await revealControl(page,'#computer-toggle')).click();await (await revealControl(page,'#agent-toggle')).click();assert.equal(await page.locator('#computer-capability-title').textContent(),'Enable Agent for computer control');assert.equal(await page.locator('#computer-toggle').isDisabled(),true);
  await (await revealControl(page,'#agent-toggle')).click();
  f.status.capabilities.computer={available:true,runtimeReady:false,reason:'Python runtime missing <script>window.computerInjected=true</script>',vision:{available:false,models:[]}};
  await f.refresh();await page.waitForFunction(()=>document.querySelector('#computer-capability-card')?.dataset.status==='unavailable');
  assert.equal(await page.locator('#computer-capability-title').textContent(),'Computer control needs setup');assert.match(await page.locator('#computer-capability-detail').textContent(),/Python runtime missing/);assert.equal(await card.locator('script').count(),0);assert.equal(await page.evaluate(()=>window.computerInjected),undefined);
  assert.equal(await page.locator('#computer-capability-tools span').count(),0);assert.deepEqual(f.mutations,['/api/public/stop-all'],'Existing Agent-off behavior stops public links; no desktop action is submitted.');assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('saved computer history preserves real outcomes and only renders local observation images',options,async t=>{
  const title='Notepad <img src=x onerror="window.computerInjected=true">';
  const actions=[
    {tool:'desktop_snapshot',success:true,windowTitle:title,windowId:123,observationId:'snapshot-before',screenshotUrl:imagePath(1)},
    {tool:'desktop_click',success:false,recoverable:true,status:'needs_context',detail:'The window changed; observe it again.',error:'Target window changed before input.'},
    {tool:'desktop_type',windowTitle:'Untested target'},
    {tool:'desktop_key',success:true,windowTitle:'Notepad',completedActions:1},
    {tool:'desktop_click',success:false,recoverable:true,status:'needs_context',completedActions:0,detail:'Take a current window observation first.'},
    {tool:'desktop_click',success:false,recoverable:true,status:'needs_vision',completedActions:0,detail:'The selected model cannot interpret this screen.'},
    {tool:'desktop_key',success:false,recoverable:true,status:'needs_context',completedActions:1,detail:'Input completed, but the follow-up image is unavailable.'},
    ...['https://outside.example/private.png','data:image/svg+xml,<svg onload="window.computerInjected=true"/>','javascript:window.computerInjected=true',imagePath(1)+'?redirect=https://outside.example'].map(screenshotUrl=>({tool:'desktop_snapshot',success:true,screenshotUrl})),
    ...Array.from({length:9},(_,i)=>({tool:'desktop_snapshot',success:true,observationId:'observation-'+(i+2),screenshotUrl:imagePath(i+2)}))
  ];
  const f=await fixture(t,{actions}),{page}=f;
  const history=page.locator('.message.assistant .computer-history');await history.waitFor();await history.locator(':scope > summary').click();
  assert.equal(await history.locator('.computer-history-item').count(),actions.length);assert.match(await history.textContent(),/20 recorded actions/);
  assert.equal(await history.locator('.computer-history-item[data-status=failed]').count(),1);assert.match(await history.locator('.computer-history-item[data-status=failed]').textContent(),/Failed.*window changed/s);
  assert.match(await page.locator('.agent-error-details').textContent(),/Target window changed before input/);
  assert.match(await page.locator('.agent-actions>.web-sources-heading').textContent(),/1 failed/);assert.match(await page.locator('.agent-recovery-details').textContent(),/No computer input was sent.*Input recorded · observation incomplete.*1 input action was recorded/s);
  assert.equal(await history.locator('.computer-history-item[data-status=incomplete]').count(),3);assert.match(await history.textContent(),/Needs current observation.*Needs vision model.*Observation incomplete/s);
  const unverified=history.locator('.computer-history-item[data-status=unverified]');assert.equal(await unverified.count(),1);assert.match(await unverified.textContent(),/Outcome unverified/);assert.doesNotMatch(await unverified.textContent(),/Executed/);
  assert.equal(await history.locator('img').count(),8,'Only recent safe images are expanded inline.');assert.equal(await history.locator('.computer-observation-link').count(),10,'Every valid saved observation remains accessible.');
  assert.match(await history.textContent(),/Notepad <img src=x onerror=/);assert.equal(await history.locator('script').count(),0);assert.equal(await page.evaluate(()=>window.computerInjected),undefined);
  for(const href of await history.locator('a').evaluateAll(nodes=>nodes.map(n=>n.href))){const url=new URL(href);assert.equal(url.origin,f.origin);assert.equal(url.search,'');assert.equal(url.hash,'');}
  assert.equal(await history.locator('[href^="javascript:"],[src^="data:"],[src^="https:"]').count(),0);
  await page.reload();await page.locator('.computer-history').waitFor();assert.equal(await page.locator('.computer-history-item').count(),actions.length);
  assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('an expanded computer history stays open as actual action events arrive',options,async t=>{
  const first={tool:'desktop_snapshot',success:true,windowTitle:'Fixture editor',observationId:'initial-observation',screenshotUrl:imagePath(1)};
  const second={tool:'desktop_key',success:true,windowTitle:'Fixture editor',completedActions:1,detail:'One keyboard action recorded.'};
  const f=await fixture(t,{actions:[first],holdChat:true}),{page}=f;
  await page.locator('.computer-history').waitFor();const started=page.waitForResponse(r=>r.url().endsWith(`/api/sessions/${SESSION}/messages`)&&r.status()===200);await (await revealControl(page,'#message-input')).fill('Inspect the offline fixture editor.');await (await revealControl(page,'#send-button')).click();await started;
  const deadline=Date.now()+5000;while(!f.getStream()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));assert.ok(f.getStream());
  f.send({type:'agent_actions',actions:[first]});
  const last=()=>page.locator('.message.assistant').last().locator('.computer-history');await last().waitFor();await last().locator(':scope>summary').click();assert.equal(await last().getAttribute('open'),'');
  f.send({type:'agent_actions',actions:[first,second]});await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .computer-history-list')?.children.length===2);
  assert.equal(await last().getAttribute('open'),'');assert.match(await last().textContent(),/One keyboard action recorded/);
  const result={id:'streamed-computer-result',role:'assistant',model:'qwen3:14b',content:'The fixture observations are recorded.',actions:[first,second],responseState:'completed',createdAt:new Date().toISOString()};
  f.send({type:'done',message:result,complete:true});f.finish();await page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden);
  assert.equal(await last().getAttribute('open'),'');assert.deepEqual(f.mutations,[`/api/sessions/${SESSION}/messages`]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});
