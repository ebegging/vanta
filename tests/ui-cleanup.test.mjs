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

async function fixture(t,{width=1600}={}){
 const requests=[],errors=[],outside=[];
 const web=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Actual project preview</h1><input aria-label="Project note" id="preview-note">');});
 await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{web.closeAllConnections();web.close(resolve);}));
 const webOrigin='http://127.0.0.1:'+web.address().port;
 const server=http.createServer(async(req,res)=>{try{
  requests.push({method:req.method,url:req.url});const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  const url=new URL(req.url,'http://fixture');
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
 return {page,requests,errors,outside,stored:()=>page.evaluate(()=>JSON.parse(localStorage.getItem('vanta.settings.v1')))};
}
async function capture(f,name){if(process.env.VANTA_UI_REVIEW_DIR){await mkdir(process.env.VANTA_UI_REVIEW_DIR,{recursive:true});await f.page.screenshot({path:path.join(process.env.VANTA_UI_REVIEW_DIR,name+'.png'),fullPage:true});}}
const clean=f=>{assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);};
const inspectorOpen=page=>page.locator('#inspector').evaluate(node=>node.classList.contains('open'));

test('chat starts unobstructed and Settings opens with focus then returns it on Escape',options,async t=>{
 const f=await fixture(t),{page}=f;
 assert.equal(await inspectorOpen(page),false);assert.equal(await page.locator('#inspector').getAttribute('aria-hidden'),'true');assert.equal(await page.locator('#inspector').evaluate(node=>node.inert),true);assert.equal(await page.locator('#open-inspector').getAttribute('aria-expanded'),'false');
 assert.equal(await page.locator('#composer-tools').getAttribute('open'),null);assert.equal(await page.locator('#local-files-toggle').isVisible(),true);assert.equal(await page.locator('#composer-model').isVisible(),true);assert.equal(await page.locator('#send-button').isVisible(),true);
 await capture(f,'desktop-chat');const frame=await page.locator('.main-panel').boundingBox();assert.ok(frame.width>1000,'Main workspace receives the space previously occupied by settings.');
 await page.locator('#open-inspector').click();assert.equal(await inspectorOpen(page),true);assert.equal(await page.locator('#inspector').getAttribute('aria-hidden'),'false');assert.equal(await page.locator('#inspector').evaluate(node=>node.inert),false);await page.waitForFunction(()=>{const rect=document.querySelector('#inspector').getBoundingClientRect();return rect.right<=innerWidth+1;});await capture(f,'desktop-settings');await page.waitForFunction(()=>document.activeElement?.id==='close-inspector');assert.equal(await page.evaluate(()=>document.activeElement?.id),'close-inspector');
 await capture(f,'desktop-settings');await page.keyboard.press('Escape');assert.equal(await inspectorOpen(page),false);assert.equal(await page.evaluate(()=>document.activeElement?.id),'open-inspector');assert.equal(await page.locator('#scrim').isVisible(),false);
 clean(f);
});

test('Settings navigation opens the requested real accordion and all retained sections remain reachable',options,async t=>{
 const f=await fixture(t),{page}=f;await page.locator('#open-inspector').click();
 const sections=page.locator('#inspector details.inspector-section');assert.ok(await sections.count()>=12,'All settings sections are preserved as disclosures.');
 assert.match(await sections.first().locator(':scope>summary').textContent(),/System status/);assert.equal(await sections.first().getAttribute('open'),'');
 for(const target of ['settings-generation','python-build-panel','settings-cloud']){
  const jump=page.locator('[data-settings-jump="'+target+'"]');assert.equal(await jump.count(),1);await jump.click();assert.equal(await page.locator('#'+target).getAttribute('open'),'');
  const body=await page.locator('#'+target).boundingBox();assert.ok(body.x>=0&&body.x<1600,'Jump leaves its target inside the drawer.');
 }
 // Open through native summaries, so remaining settings cannot become stranded.
 for(let index=0;index<await sections.count();index++){
  const section=sections.nth(index);if(await section.getAttribute('open')===null)await section.locator(':scope>summary').click();
  assert.equal(await section.getAttribute('open'),'');assert.ok((await section.locator(':scope>summary').textContent()).trim());
 }
 await closeSettings(page);assert.equal(await inspectorOpen(page),false);clean(f);
});

test('Tools disclosure preserves permissions and closes by keyboard or outside click',options,async t=>{
 const f=await fixture(t),{page}=f,before=await f.stored();const fields=['web','agent','run','computer','publish'];
 for(const field of fields)assert.equal(await page.locator('#'+field+'-toggle').getAttribute('aria-pressed'),String(saved[field]));
 const summary=page.locator('#composer-tools>summary');await summary.focus();await page.keyboard.press('Enter');assert.equal(await page.locator('#composer-tools').getAttribute('open'),'');
 for(const field of fields)assert.equal(await page.locator('#'+field+'-toggle').isVisible(),true);
 assert.match(await page.locator('#composer-tools-count').textContent(),/2/);
 await page.keyboard.press('Escape');assert.equal(await page.locator('#composer-tools').getAttribute('open'),null);assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector('#composer-tools>summary')),true);
 await summary.click();await page.locator('.topbar').click({position:{x:6,y:6}});assert.equal(await page.locator('#composer-tools').getAttribute('open'),null);
 assert.deepEqual(await f.stored(),before,'Opening controls must not change saved permissions.');assert.equal(f.requests.some(item=>item.method!=='GET'),false,'Opening controls executes no agent operation.');
 await (await revealControl(page,'#web-toggle')).click();assert.equal(await page.locator('#web-toggle').getAttribute('aria-pressed'),'false');assert.equal((await f.stored()).web,false);for(const field of fields.filter(field=>field!=='web'))assert.equal((await f.stored())[field],before[field]);assert.match(await page.locator('#composer-tools-count').textContent(),/1/);clean(f);
});

test('drawer outside click closes it and the narrow layout keeps tools and live project preview usable',options,async t=>{
 const f=await fixture(t,{width:390}),{page}=f;assert.equal(await inspectorOpen(page),false);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await capture(f,'mobile-chat');await page.locator('#open-inspector').click();await page.waitForFunction(()=>{const rect=document.querySelector('#inspector').getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth+1;});await capture(f,'mobile-settings');const drawer=await page.locator('#inspector').boundingBox();assert.ok(drawer.x>=0&&drawer.x+drawer.width<=391);await page.locator('#scrim').click({position:{x:5,y:300}});assert.equal(await inspectorOpen(page),false);await page.waitForFunction(()=>getComputedStyle(document.querySelector('#inspector')).visibility==='hidden');
 await page.locator('#composer-model').selectOption(longModel);await page.locator('#composer-tools>summary').click();await capture(f,'mobile-tools');const toolMenu=await page.locator('.composer-tool-menu').boundingBox();assert.ok(toolMenu.x>=0&&toolMenu.x+toolMenu.width<=391,'Tools popup fits the viewport including its left edge.');for(const button of await page.locator('.composer-tool-menu button').all()){const bounds=await button.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=391,'Every permission button remains reachable with a long selected model.');}assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.locator('.topbar').click({position:{x:6,y:6}});
 await page.locator('#local-files-toggle').click();assert.equal(await page.locator('#local-files-menu').isVisible(),true);const fileMenu=await page.locator('#local-files-menu').boundingBox();assert.ok(fileMenu.x>=0&&fileMenu.x+fileMenu.width<=391,'Local files popup fits the viewport.');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.keyboard.press('Escape');
 await page.locator('#open-project-preview').click();await page.waitForFunction(()=>!document.querySelector('#project-preview-refresh').disabled&&!document.querySelector('#project-preview').hidden);await page.locator('#project-preview-project').selectOption('fixture-site');await page.frameLocator('#project-preview-frame').locator('#preview-note').fill('Still interactive');assert.equal(await page.frameLocator('#project-preview-frame').locator('#preview-note').inputValue(),'Still interactive');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await capture(f,'mobile-preview');await page.locator('#close-project-preview').click();assert.equal(await page.locator('#project-preview').isVisible(),false);clean(f);
});
