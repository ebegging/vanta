import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {readFile,readdir,stat,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {revealControl,closeSettings} from './helpers/ui-controls.mjs';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const options={skip:runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()?false:'Bundled Chromium required',timeout:30000};
const longModel='hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M';
const saved={model:'qwen3:14b',capabilityDefaultsVersion:1,automaticPerformanceVersion:1,automaticPerformance:true,web:true,agent:true,run:false,computer:false,publish:false,think:false};

const hubProjects=[{project:'app-one',type:'desktop',folder:'C:/projects/app-one',runtime:{running:false},previewAvailable:false,lastActivityAt:'2026-11-13T20:00:00Z',counts:{files:1,checks:1,failedChecks:1,artifacts:1}},{project:'fixture-site',type:'website',folder:'C:/projects/fixture-site',runtime:{running:true},previewAvailable:true,lastActivityAt:null,counts:{files:0,checks:0,failedChecks:0,artifacts:0}}];
const hubDetail=project=>({...hubProjects.find(item=>item.project===project),schema:1,asOf:'2026-11-13T20:00:00Z',filesSaved:project==='app-one'?[{path:'src/<script>alert(1)</script>.js',tool:'site_write',at:'2026-11-13T20:00:00Z',reveal:{sessionId:'session',messageId:'message',actionIndex:3}}]:[],checks:project==='app-one'?[{tool:'site_task',script:'test',success:false,status:'failed',commandLogId:'11111111-1111-4111-8111-111111111111',logsAvailable:true,at:'2026-11-13T20:00:00Z',exitCode:1,testReport:{executed:2,passed:1,failed:1,errors:0,skipped:0}}]:[],artifacts:project==='app-one'?[{path:'E:/builds/App.exe',currentBytesVerified:false,functionalityVerified:false,reveal:{jobId:'job-one',artifactIndex:0}}]:[],runs:[]});

async function fixture(t,{width=1600,application=false,mixedChecks=false,sortFixture=false}={}){
 const requests=[],errors=[],outside=[];let hubError=false;
 const inventory=hubProjects.map(project=>({...project,...(application&&project.project==='app-one'?{type:'application'}:{}),...(sortFixture&&project.project==='fixture-site'?{lastActivityAt:'2026-11-14T20:00:00Z'}:{})}));
 const web=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Actual project preview</h1><input aria-label="Project note" id="preview-note">');});
 await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{web.closeAllConnections();web.close(resolve);}));
 const webOrigin='http://127.0.0.1:'+web.address().port;
 const server=http.createServer(async(req,res)=>{try{
  let raw='';for await(const part of req)raw+=part;requests.push({method:req.method,url:req.url,body:raw?JSON.parse(raw):null});const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  const url=new URL(req.url,'http://fixture');
  if(url.pathname==='/api/project-hub'){
   if(hubError){res.statusCode=503;return json({error:'Recorded history is unavailable'});}
   const project=url.searchParams.get('project');
   if(project){const detail={...hubDetail(project),type:inventory.find(item=>item.project===project)?.type};if(mixedChecks&&project==='app-one')detail.checks.push({tool:'site_task',script:'lint',success:true,status:'completed',exitCode:0},{tool:'site_task',script:'build',status:'running'});return json(detail);}
   return json({schema:1,asOf:'2026-11-13T20:00:00Z',projects:inventory});
  }
  if(url.pathname==='/api/project-command-logs/export'){res.setHeader('Content-Disposition','attachment; filename="fixture-command-logs.json"');return json({status:'failed',exitCode:1,stdout:'Full original command output',stderr:'Original failure details',truncated:false});}
  if(url.pathname==='/api/project-hub/export'){res.setHeader('Content-Disposition','attachment; filename="app-one-handoff.json"');return json(hubDetail(url.searchParams.get('project')));}
  if(url.pathname==='/api/status')return json({ollama:{online:true,models:[{name:'qwen3:14b',size:9000000000,capabilities:['completion','tools','vision']},{name:longModel,capabilities:['completion','tools']}],loaded:[]},gpu:null,performance:{detected:{cpu:'Fixture CPU',logicalCpuThreads:16,totalRamGb:128,gpu:'Fixture GPU',vramGb:16},profiles:{'rtx-4k':{num_thread:8}},inference:{active:0,max:1},teamParallel:1,buildWorkers:8,automatic:{models:{'qwen3:14b':{provider:'ollama',source:'estimated',summary:'Fixture automatic inference.'}}}},capabilities:{computer:{available:true,runtimeReady:true,vision:{available:true,models:['qwen3:14b']}}}});
  if(url.pathname==='/api/cloud')return json({enabled:false,hasKey:false,usage:{},models:{default:'gpt-6.1-sol',max:'gpt-6-astra'}});
  if(url.pathname==='/api/hosting/cloudflare')return json({enabled:false,hasToken:false,status:'unconfigured',accountId:'',wrangler:{installed:false}});
  if(url.pathname==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
  if(url.pathname==='/api/speculative')return json({enabled:false,config:{}});
  if(url.pathname==='/api/teams')return json({tasks:[]});
  if(url.pathname==='/api/sessions')return json({sessions:[]});
  if(url.pathname==='/api/local-files')return json({items:[]});
  if(url.pathname==='/api/projects')return json({projects:['fixture-site']});
  if(url.pathname==='/api/project-preview')return json(url.searchParams.has('project')?{project:'fixture-site',type:'website',kind:'web',running:true,status:'ready',requiresRun:false,url:webOrigin,revision:1,message:'Actual localhost website.'}:{projects:[{project:'fixture-site',type:'website'}]});
  if(url.pathname.startsWith('/api/'))return json({ok:true});
  const assets={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/activity.js':'activity.js','/activity.css':'activity.css','/project-hub.js':'project-hub.js','/project-hub.css':'project-hub.css','/styles.css':'styles.css','/favicon.svg':'favicon.svg'};
  const asset=assets[url.pathname];if(!asset){res.statusCode=404;return res.end();}
  res.setHeader('content-type',asset.endsWith('.js')?'text/javascript':asset.endsWith('.css')?'text/css':asset.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',asset)));
 }catch(error){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 const origin='http://127.0.0.1:'+server.address().port;
 await page.route('**/*',route=>{if(![origin,webOrigin].includes(new URL(route.request().url()).origin)){outside.push(route.request().url());return route.abort();}return route.continue();});
 await page.addInitScript(settings=>localStorage.setItem('vanta.settings.v1',JSON.stringify(settings)),saved);
 await page.goto(origin);try{await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3:14b');}catch(error){throw new Error(JSON.stringify({errors,models:await page.locator('#composer-model').innerHTML(),banner:await page.locator('#offline-banner').textContent()}),{cause:error});}
 return {page,requests,errors,outside,setHubError:value=>hubError=value,stored:()=>page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')))};
}
async function capture(f,name){if(process.env.VANTA_UI_REVIEW_DIR){await mkdir(process.env.VANTA_UI_REVIEW_DIR,{recursive:true});await f.page.screenshot({path:path.join(process.env.VANTA_UI_REVIEW_DIR,name+'.png'),fullPage:true});}}
const clean=f=>{assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);};
const inspectorOpen=page=>page.locator('#inspector').evaluate(node=>node.classList.contains('open'));

async function openHub(f){await f.page.locator('#open-project-hub').click();await f.page.locator('.project-hub-detail h3').waitFor();}

test('Projects is searchable, filters by real type, renders evidence safely and only reads history on open',options,async t=>{
 const f=await fixture(t),{page}=f,before=await f.stored();await openHub(f);
 assert.equal(await page.locator('.project-hub-project').count(),2);assert.equal(await page.locator('.project-hub-detail h3').textContent(),'app-one');
 assert.match(await page.locator('.project-hub-check-state').textContent(),/Needs attention.*failed/);assert.match(await page.locator('.project-hub-test-counts').textContent(),/passed 1.*failed 1/);
 assert.match(await page.locator('.project-hub-detail').textContent(),/Current artifact bytes have not been rechecked/);assert.equal(await page.locator('.project-hub-detail script').count(),0);assert.match(await page.locator('.project-hub-path').allTextContents().then(items=>items.join(' ')),/<script>alert\(1\)<\/script>/);
 await capture(f,'projects-desktop');await page.locator('#project-hub-search').fill('fixture');assert.equal(await page.locator('.project-hub-project').count(),1);await page.locator('#project-hub-search').fill('');await page.locator('#project-hub-type').selectOption('website');assert.equal(await page.locator('.project-hub-project').count(),1);await page.locator('#project-hub-search').fill('no-such-project');assert.match(await page.locator('.project-hub-list').textContent(),/No projects match/);
 assert.equal(f.requests.some(item=>item.method!=='GET'),false);assert.deepEqual(await f.stored(),before);clean(f);
});

test('folder, file and artifact shortcuts use recorded identities and handoff downloads real JSON',options,async t=>{
 const f=await fixture(t),{page}=f;await openHub(f);
 await page.getByRole('button',{name:'Open folder',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#project-hub-notice').textContent.includes('Opened the original'));
 assert.deepEqual(f.requests.find(item=>item.url==='/api/project-hub/reveal').body,{project:'app-one'});
 const buttons=page.getByRole('button',{name:'Show in Explorer',exact:true});await buttons.nth(0).click();await page.waitForFunction(()=>document.querySelector('#project-hub-notice').textContent.includes('Opened the recorded'));
 assert.deepEqual(f.requests.find(item=>item.url==='/api/local-files/reveal').body,{sessionId:'session',messageId:'message',actionIndex:3});await buttons.nth(1).click();await page.waitForTimeout(50);assert.deepEqual(f.requests.find(item=>item.url==='/api/python-builds/reveal').body,{jobId:'job-one',artifactIndex:0});
 const downloading=page.waitForEvent('download');await page.getByRole('link',{name:'Download handoff'}).click();const download=await downloading;assert.equal(download.suggestedFilename(),'app-one-handoff.json');const report=JSON.parse(await readFile(await download.path(),'utf8'));assert.equal(report.project,'app-one');assert.equal(report.checks[0].success,false);assert.equal(report.artifacts[0].currentBytesVerified,false);const logDownload=page.waitForEvent('download');await page.getByRole('link',{name:'Download command logs'}).click();const logs=await logDownload;assert.equal(logs.suggestedFilename(),'fixture-command-logs.json');const original=JSON.parse(await readFile(await logs.path(),'utf8'));assert.equal(original.exitCode,1);assert.equal(original.stderr,'Original failure details');assert.equal(original.truncated,false);assert.equal(f.requests.some(item=>/\/messages$/.test(item.url)),false);clean(f);
});

test('Continue prepares the correct project chat without sending or altering execution permissions, and preserves existing drafts',options,async t=>{
 const f=await fixture(t),{page}=f,before=await f.stored();await page.locator('#message-input').fill('Keep my unsent draft');await openHub(f);await page.getByRole('button',{name:'Continue in chat'}).click();assert.equal(await page.locator('#project-hub-dialog').evaluate(node=>node.open),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep my unsent draft');assert.match(await page.locator('#project-hub-notice').textContent(),/current draft/);
 await page.getByRole('button',{name:'Close Projects',exact:true}).click();await page.locator('#message-input').fill('');await openHub(f);await page.getByRole('button',{name:'Continue in chat'}).click();assert.equal(await page.locator('#project-hub-dialog').evaluate(node=>node.open),false);assert.match(await page.locator('#message-input').inputValue(),/Windows desktop application.*"app-one".*projects\/app-one\//);assert.equal(await page.evaluate(()=>document.activeElement?.id),'message-input');for(const key of ['web','run','computer','publish'])assert.equal((await f.stored())[key],before[key]);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

test('Software applications filter and continue with neutral context for the actual existing project',options,async t=>{
 const f=await fixture(t,{application:true}),{page}=f,before=await f.stored();await openHub(f);
 assert.equal(await page.locator('.project-hub-detail .project-hub-eyebrow').textContent(),'Software application');
 await page.locator('#project-hub-type').selectOption('application');assert.equal(await page.locator('.project-hub-project').count(),1);
 assert.equal(await page.getByRole('button',{name:'Continue in chat'}).isDisabled(),false);await page.getByRole('button',{name:'Continue in chat'}).click();
 const draft=await page.locator('#message-input').inputValue();assert.match(draft,/existing software application project "app-one" in projects\/app-one\//);assert.doesNotMatch(draft,/website|Electron|Windows desktop/);
 for(const key of ['web','run','computer','publish'])assert.equal((await f.stored())[key],before[key]);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

test('narrow Projects dialog remains on screen, native Escape returns focus and preview remains interactive',options,async t=>{
 const f=await fixture(t,{width:390}),{page}=f;await page.locator('#open-sidebar').click();await openHub(f);const bounds=await page.locator('#project-hub-dialog').boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=391);assert.ok(await page.locator('#project-hub-dialog').evaluate(node=>node.scrollWidth<=node.clientWidth));await capture(f,'projects-mobile');await page.keyboard.press('Escape');assert.equal(await page.locator('#project-hub-dialog').evaluate(node=>node.open),false);
 await page.locator('#open-sidebar').click();await openHub(f);await page.locator('.project-hub-project[data-project="fixture-site"]').click();await page.waitForFunction(()=>document.querySelector('.project-hub-detail h3')?.textContent==='fixture-site');await page.getByRole('button',{name:'Preview',exact:true}).click();await page.frameLocator('#project-preview-frame').locator('#preview-note').fill('Interactive');assert.equal(await page.frameLocator('#project-preview-frame').locator('#preview-note').inputValue(),'Interactive');clean(f);
});

test('unavailable history remains an error and Refresh retries without starting model or project work',options,async t=>{
 const f=await fixture(t),{page}=f;f.setHubError(true);await page.locator('#open-project-hub').click();await page.waitForFunction(()=>document.querySelector('#project-hub-notice').textContent.includes('Could not load projects'));assert.match(await page.locator('#project-hub-notice').textContent(),/Recorded history is unavailable/);f.setHubError(false);await page.locator('#project-hub-refresh').click();await page.locator('.project-hub-detail h3').waitFor();assert.equal(await page.locator('.project-hub-project').count(),2);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

test('project task shortcuts prepare scoped drafts, preserve existing drafts and never execute work',options,async t=>{
 const f=await fixture(t),{page}=f,before=await f.stored();
 const actions=[['Fix recorded failures',/Fix reproduced defects/],['Verify project',/without editing source or weakening tests/],['Review code',/without editing files or running project commands/]];
 for(const [label,expected]of actions){
  await page.locator('#message-input').fill('Keep the current draft');await openHub(f);await page.getByRole('button',{name:label,exact:true}).click();
  assert.equal(await page.locator('#project-hub-dialog').evaluate(node=>node.open),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep the current draft');assert.match(await page.locator('#project-hub-notice').innerText(),/current draft/);
  await page.getByRole('button',{name:'Close Projects',exact:true}).click();await page.locator('#message-input').fill('');await openHub(f);await page.getByRole('button',{name:label,exact:true}).click();
  const draft=await page.locator('#message-input').inputValue();assert.match(draft,/existing Windows desktop application project "app-one" in projects\/app-one\//);assert.match(draft,expected);
  assert.equal(await page.locator('#project-hub-dialog').evaluate(node=>node.open),false);assert.equal(await page.evaluate(()=>document.activeElement?.id),'message-input');
 }
 const draft=await page.locator('#message-input').inputValue(),unsupported=await page.evaluate(()=>window.VantaProjectChat.open({project:'app-one',type:'desktop',intent:'publish'}));assert.equal(unsupported.opened,false);assert.equal(await page.locator('#message-input').inputValue(),draft);
 assert.deepEqual(await f.stored(),before);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

test('recorded-file search and failed-check filter narrow only the visible history',options,async t=>{
 const f=await fixture(t,{mixedChecks:true}),{page}=f,before=await f.stored();await openHub(f);
 const records=page.locator('.project-hub-record:visible'),counts=await page.locator('.project-hub-facts').innerText();assert.equal(await records.count(),5);
 const search=page.getByRole('searchbox',{name:'Find recorded files or outputs'}),failed=page.getByRole('checkbox',{name:'Show failed checks only'});
 await search.fill('APP.EXE');assert.equal(await records.count(),4);assert.equal(await page.locator('.project-hub-record:visible .project-hub-path').textContent(),'E:/builds/App.exe');
 await failed.check();assert.equal(await records.count(),2);assert.match(await page.locator('.project-hub-record:visible .project-hub-check-state').textContent(),/failed/);
 await search.fill('nothing-matches');assert.equal(await records.count(),1);assert.match(await page.locator('.project-hub-detail [role=status]').innerText(),/Showing 0 recorded file\/output entries and 1 checks/);
 assert.equal(await page.locator('.project-hub-facts').innerText(),counts);assert.equal(await page.locator('.project-hub-record').count(),5,'The recorded receipts are retained');
 await search.fill('<script>');assert.equal(await records.count(),2);assert.equal(await page.locator('.project-hub-detail script').count(),0);
 await search.fill('');await failed.uncheck();assert.equal(await records.count(),5);await capture(f,'project-history-filters');
 await page.locator('.project-hub-project[data-project="fixture-site"]').click();await page.waitForFunction(()=>document.querySelector('.project-hub-detail h3')?.textContent==='fixture-site');assert.equal(await page.getByRole('searchbox',{name:'Find recorded files or outputs'}).inputValue(),'');assert.match(await page.locator('.project-hub-detail [role=status]').innerText(),/Showing 0 recorded file\/output entries and 0 checks/);
 assert.deepEqual(await f.stored(),before);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

test('project pins and sorting persist in this browser without running work or changing model settings',options,async t=>{
 const f=await fixture(t,{sortFixture:true}),{page}=f,before=await f.stored();await openHub(f);
 const order=()=>page.locator('.project-hub-project').evaluateAll(nodes=>nodes.map(node=>node.dataset.project)),sort=page.getByRole('combobox',{name:'Sort projects'}),only=page.getByRole('checkbox',{name:'Pinned only'});
 assert.deepEqual(await order(),['fixture-site','app-one']);await sort.selectOption('name');assert.deepEqual(await order(),['app-one','fixture-site']);await sort.selectOption('failures');assert.deepEqual(await order(),['app-one','fixture-site']);
 await page.locator('.project-hub-project[data-project="fixture-site"]').click();await page.waitForFunction(()=>document.querySelector('.project-hub-detail h3')?.textContent==='fixture-site');await page.getByRole('button',{name:'Pin project',exact:true}).click();assert.deepEqual(await order(),['fixture-site','app-one']);assert.equal(await page.getByRole('button',{name:'Unpin project'}).getAttribute('aria-pressed'),'true');
 await only.check();assert.deepEqual(await order(),['fixture-site']);assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.projects.view.v1'))),{schema:1,pinned:['fixture-site'],sort:'failures',pinnedOnly:true});
 await page.reload();await openHub(f);assert.deepEqual(await order(),['fixture-site']);assert.equal(await sort.inputValue(),'failures');assert.equal(await only.isChecked(),true);assert.equal(await page.locator('.project-hub-detail h3').textContent(),'fixture-site');
 await page.getByRole('button',{name:'Unpin project'}).click();assert.equal(await page.locator('.project-hub-project').count(),0);assert.match(await page.locator('.project-hub-empty').first().innerText(),/No pinned projects match/);await only.uncheck();assert.deepEqual(await order(),['app-one','fixture-site']);await sort.selectOption('recent');assert.deepEqual(await order(),['fixture-site','app-one']);
 await capture(f,'project-pins-desktop');assert.deepEqual(await f.stored(),before);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

test('malformed or blocked project preference storage keeps project tools usable and reports unsaved pins',options,async t=>{
 const f=await fixture(t),{page}=f;await page.evaluate(()=>localStorage.setItem('vanta.projects.view.v1','invalid json'));await page.reload();await openHub(f);assert.equal(await page.getByRole('combobox',{name:'Sort projects'}).inputValue(),'recent');
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='vanta.projects.view.v1')throw new DOMException('Storage full','QuotaExceededError');return original.call(this,key,value);};});
 await page.getByRole('button',{name:'Pin project',exact:true}).click();assert.match(await page.locator('#project-hub-notice').innerText(),/apply for this visit only/);assert.equal(await page.getByRole('button',{name:'Unpin project'}).isVisible(),true);await page.getByRole('checkbox',{name:'Pinned only'}).check();assert.equal(await page.locator('.project-hub-project').count(),1);
 await page.getByRole('button',{name:'Review code',exact:true}).click();assert.match(await page.locator('#message-input').inputValue(),/Review the current project source/);assert.equal(f.requests.some(item=>item.method!=='GET'),false);clean(f);
});

