import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {deflateSync} from 'node:zlib';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium required',timeout:30000};
const SESSION='77999999-9999-4999-8999-999999999999',MODEL='qwen3.8:27b';
const imagePath=id=>`/api/computer/screenshots/00000000-0000-4000-8000-${id.toString(16).padStart(12,'0')}.png`;
function png(width,height){
  function crc(bytes){let value=0xffffffff;for(const byte of bytes){value^=byte;for(let i=0;i<8;i++)value=(value>>>1)^(value&1?0xedb88320:0);}return (value^0xffffffff)>>>0;}
  function chunk(name,data){const type=Buffer.from(name),length=Buffer.alloc(4),sum=Buffer.alloc(4);length.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([type,data])));return Buffer.concat([length,type,data,sum]);}
  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  const row=Buffer.alloc(1+width*4);for(let i=1;i<row.length;i+=4){row[i]=35;row[i+1]=58;row[i+2]=68;row[i+3]=255;}
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.concat(Array.from({length:height},()=>row)))),chunk('IEND',Buffer.alloc(0))]);
}

async function fixture(t,actions){
  const session={id:SESSION,title:'Browser screen fixture',model:MODEL,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[{id:'browser-result',role:'assistant',model:MODEL,content:'Actual recorded browser observations.',responseState:'completed',createdAt:new Date().toISOString(),actions}]};
  const image=png(600,400),requests=[],mutations=[];
  const status={ollama:{online:true,models:[{name:MODEL,capabilities:['completion','tools','vision']}],loaded:[]},gpu:null,capabilities:{computer:{available:true,runtimeReady:true,inspect:true,windowSnapshot:true,desktopWindows:true,desktopClick:true,keyboard:true,scroll:true,drag:true,launch:true,vision:{available:true,models:[MODEL]}}}};
  const server=http.createServer(async(req,res)=>{
    requests.push(req.url);if(req.method!=='GET')mutations.push(req.url);
    const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
    if(req.url==='/api/status')return json(status);
    if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
    if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
    if(req.url==='/api/speculative')return json({enabled:false,config:{}});
    if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});
    if(req.url===`/api/sessions/${SESSION}`)return json({session});
    if(req.url==='/api/teams')return json({tasks:[]});
    if(req.url?.startsWith('/api/computer/screenshots/')){res.setHeader('content-type','image/png');return res.end(image);}
    if(req.url?.startsWith('/api/'))return json({ok:true});
    const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/activity.js':'activity.js','/activity.css':'activity.css','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
    if(!file){res.writeHead(404);return res.end();}res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',file)));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[],outside=[];page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',async route=>{if(new URL(route.request().url()).origin!==origin){outside.push(route.request().url());return route.abort();}return route.continue();});
  await page.addInitScript(({session,model})=>{localStorage.setItem('vanta.settings.v1',JSON.stringify({model}));localStorage.setItem('vanta.lastSession.v1',session);},{session:SESSION,model:MODEL});
  await page.goto(origin);await page.locator('.computer-history').waitFor();await page.locator('.computer-history>summary').click();
  return {page,requests,mutations,errors,outside,origin};
}
const browser={isBrowser:true,url:'https://dcc.godaddy.com/control/example.com/dns?code=private-code#token',origin:'https://dcc.godaddy.com',hostname:'dcc.godaddy.com',urlVerified:true,source:'uia-address-bar'};
const control=(ref,name,bounds={left:60,top:80,width:180,height:40})=>({ref,name,role:'button',bounds,clickPoint:{x:150,y:100}});
const observed=(extra={})=>({tool:'browser_screen',success:true,windowId:101,windowTitle:'GoDaddy fixture browser',observationId:'current-browser-observation',screenshotUrl:imagePath(1),screenshotSize:{width:600,height:400},browser,controls:[control('control-1','Nameservers')],...extra});

test('a saved real browser screen map aligns with the screenshot after viewport resizing and performs no OS action',options,async t=>{
  const f=await fixture(t,[observed()]),{page}=f,item=page.locator('.computer-history-item');
  assert.match(await item.textContent(),/Inspect real browser.*Observed/s);assert.equal(await item.locator('.computer-browser-page').getAttribute('data-verified'),'true');
  assert.match(await item.locator('.computer-browser-page').textContent(),/https:\/\/dcc.godaddy.com\/control\/example.com\/dns$/);assert.doesNotMatch(await item.textContent(),/private-code|#token/);
  const image=item.locator('img');await image.scrollIntoViewIfNeeded();await image.evaluate(image=>image.complete||new Promise(resolve=>image.addEventListener('load',resolve,{once:true})));
  const toggle=item.locator('.computer-map-toggle'),map=item.locator('.computer-screen-map');assert.equal(await map.isVisible(),false);assert.equal(await toggle.getAttribute('aria-pressed'),'false');
  const imageReads=f.requests.filter(url=>url.startsWith('/api/computer/screenshots/')).length;await toggle.click();assert.equal(await map.isVisible(),true);assert.equal(await map.getAttribute('viewBox'),'0 0 600 400');assert.match(await item.locator('.computer-map-controls').textContent(),/control-1.*button · Nameservers/s);
  async function aligned(){const geometry=await image.evaluate(image=>{const rect=image.getBoundingClientRect();return {x:rect.x,y:rect.y,width:rect.width,height:rect.height,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight};});const rect=await map.locator('rect').boundingBox();const scale=Math.min(geometry.width/600,geometry.height/400),left=geometry.x+(geometry.width-600*scale)/2,top=geometry.y+(geometry.height-400*scale)/2;assert.ok(Math.abs(rect.x-(left+60*scale))<1.5);assert.ok(Math.abs(rect.y-(top+80*scale))<1.5);assert.ok(Math.abs(rect.width-180*scale)<1.5);assert.ok(Math.abs(rect.height-40*scale)<1.5);}
  await aligned();await page.setViewportSize({width:850,height:850});await aligned();await toggle.click();assert.equal(await map.isVisible(),false);assert.equal(await item.locator('.computer-map-controls').isVisible(),false);
  assert.equal(f.requests.filter(url=>url.startsWith('/api/computer/screenshots/')).length,imageReads,'Display toggles reuse the saved observation.');assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('screen maps exclude invalid or secret controls and render labels as plain text',options,async t=>{
  const injected='<img src=https://outside.example/leak onerror="window.browserInjected=true">';
  const controls=[control('safe-ref',injected),control('safe-ref','Duplicate ref'),control('clipped','Clipped',{left:590,top:10,width:30,height:20}),control('outside','Outside',{left:-1,top:0,width:20,height:20}),control('nan','Invalid',{left:NaN,top:0,width:20,height:20}),{...control('password','SECRET PASSWORD'),isPassword:true,value:'credential-must-not-render'},{...control('offscreen','Hidden control'),isOffscreen:true},control('', 'No ref')];
  const f=await fixture(t,[observed({controls})]),{page}=f;await page.locator('.computer-map-toggle').click();
  assert.equal(await page.locator('.computer-screen-map rect').count(),1);assert.equal(await page.locator('.computer-map-controls li').count(),1);assert.match(await page.locator('.computer-map-controls').textContent(),/<img src=https:\/\/outside.example/);assert.doesNotMatch(await page.locator('.computer-map-controls').textContent(),/credential-must-not-render|SECRET PASSWORD|Clipped|Hidden control/);assert.equal(await page.locator('.computer-map-controls img,.computer-map-controls script').count(),0);assert.equal(await page.evaluate(()=>window.browserInjected),undefined);
  assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a window title cannot verify a browser URL and separate browser automation keeps its session distinction',options,async t=>{
  const f=await fixture(t,[observed({browser:{isBrowser:true,url:'javascript:window.browserInjected=true',urlVerified:true},controls:[]}),{tool:'browser_automate',success:true,windowTitle:'GoDaddy'}, {tool:'browser_open',success:true,windowTitle:'GoDaddy'}]),{page}=f;
  const first=page.locator('.computer-history-item').first();assert.equal(await first.locator('.computer-browser-page').getAttribute('data-verified'),'false');assert.match(await first.textContent(),/Browser URL unverified.*address bar/s);assert.doesNotMatch(await first.textContent(),/Browser page verified/);
  assert.match(await page.locator('.computer-history-item').nth(1).textContent(),/Separate browser session.*does not reuse/s);assert.match(await page.locator('.computer-history-item').nth(2).textContent(),/Default browser opened.*real-browser observation/s);assert.equal(await page.locator('.computer-map-toggle').count(),0);
  assert.match(await page.locator('.computer-browser-guidance').textContent(),/open browser window and its sign-in.*own session/s);assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('ambiguous real browser targeting stays incomplete and legacy saved observations remain available',options,async t=>{
  const f=await fixture(t,[{tool:'browser_screen',success:false,recoverable:true,status:'needs_target',detail:'Two browser windows are open. Choose the intended window.'},{tool:'desktop_snapshot',success:true,windowTitle:'Legacy editor',observationId:'legacy-observation',screenshotUrl:imagePath(2)}]),{page}=f;
  const first=page.locator('.computer-history-item').first();assert.equal(await first.getAttribute('data-status'),'incomplete');assert.match(await first.textContent(),/Choose browser window.*Two browser windows/s);assert.doesNotMatch(await page.locator('.agent-actions>.web-sources-heading').textContent(),/failed/);assert.match(await page.locator('.agent-recovery-details').textContent(),/browser action.*target/);
  const legacy=page.locator('.computer-history-item').last();assert.equal(await legacy.locator('img').count(),1);assert.equal(await legacy.locator('.computer-observation-link').count(),1);assert.equal(await legacy.locator('.computer-map-toggle').count(),0);assert.match(await legacy.textContent(),/Observation legacy-observation/);
  await page.reload();await page.locator('.computer-history').waitFor();assert.equal(await page.locator('.computer-history-item').count(),2);assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('screenshot timeout receipts preserve completed steps and original errors without presenting a fresh image',options,async t=>{
  const error='\u001b[31mpage.screenshot: Timeout 20000ms exceeded.\u001b[0m';
  const f=await fixture(t,[{tool:'browser_automate',status:'needs_snapshot',success:false,recoverable:true,completedSteps:3,screenshotCaptured:false,screenshotUrl:imagePath(1),error,screenshotError:error,screenshotAttempts:[{mode:'full_page',success:false,error},{mode:'viewport',success:false,error:'Viewport capture also failed.'}]}]),{page}=f;
  const item=page.locator('.computer-history-item');assert.match(await item.textContent(),/Capture failed/);assert.match(await item.textContent(),/3 earlier browser steps completed/);assert.match(await item.textContent(),/No fresh screenshot was captured/);
  assert.match(await item.textContent(),/page.screenshot: Timeout 20000ms exceeded/);assert.match(await item.textContent(),/Viewport capture also failed/);assert.doesNotMatch(await item.textContent(),/\u001b|Executed|Observed/);
  assert.equal(await item.locator('img').count(),0);assert.equal(await item.locator('.computer-observation-link').count(),0);assert.equal(f.requests.filter(url=>url.startsWith('/api/computer/screenshots/')).length,0);
  assert.match(await page.locator('.agent-error-details').textContent(),/page.screenshot: Timeout 20000ms exceeded/);assert.match(await page.locator('.agent-error-details').textContent(),/3 earlier browser steps completed/);assert.match(await page.locator('.agent-actions>.web-sources-heading').textContent(),/1 failed/);
  await page.setViewportSize({width:390,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('missing screenshots retain the browser sign-in requirement while successful recovery retains its earlier timeout diagnostics',options,async t=>{
  const f=await fixture(t,[{tool:'browser_automate',status:'needs_login',success:false,recoverable:true,browserMode:'managed',screenshotCaptured:false,screenshotUrl:imagePath(1),screenshotError:'Capture timed out on the sign-in page.',detail:'Finish sign-in before continuing.'},{tool:'browser_automate',status:'completed',success:true,screenshotCaptured:true,screenshotRecovered:true,screenshotUrl:imagePath(2),screenshotAttempts:[{mode:'full_page',success:false,error:'\u001b[31mFull-page capture timed out.\u001b[0m'},{mode:'viewport',success:true}]}]),{page}=f;
  const missing=page.locator('.computer-history-item').first(),recovered=page.locator('.computer-history-item').last();
  assert.match(await missing.locator('.computer-history-heading').textContent(),/Finish browser sign-in/);assert.match(await missing.textContent(),/No fresh screenshot|Capture timed out/);assert.equal(await missing.locator('img').count(),0);
  assert.match(await recovered.locator('.computer-history-heading').textContent(),/Executed/);assert.match(await recovered.textContent(),/Full-page capture timed out/);assert.match(await recovered.textContent(),/viewport: captured/);assert.doesNotMatch(await recovered.textContent(),/\u001b|No fresh screenshot/);assert.equal(await recovered.locator('img').count(),1);
  assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a visible Vanta browser sign-in handoff stays incomplete while its managed interaction keeps the saved session distinction',options,async t=>{
  const actions=[
    {tool:'browser_connect',success:false,recoverable:true,status:'needs_login',opened:true,browserMode:'managed',detail:'The visible browser is awaiting your sign-in.',browser:{isBrowser:true,url:'https://sso.godaddy.com/v1?redirect=private-redirect',urlVerified:true,source:'browser-engine'}},
    {tool:'browser_automate',success:true,status:'completed',browserMode:'managed',browser:{isBrowser:true,url:'https://dcc.godaddy.com/control/example.com/dns',urlVerified:true,source:'browser-engine'},screenshotUrl:imagePath(1)}
  ];
  const f=await fixture(t,actions),{page}=f,first=page.locator('.computer-history-item').first(),managed=page.locator('.computer-history-item').last();
  assert.equal(await first.getAttribute('data-status'),'incomplete');assert.match(await first.textContent(),/Open visible Vanta browser.*Finish browser sign-in/s);assert.match(await first.locator('.computer-browser-mode').textContent(),/Vanta browser · visible · saved session.*does not confirm sign-in/s);assert.match(await first.locator('.computer-browser-handoff').textContent(),/Finish sign-in.*then ask Vanta to continue.*passwords and verification codes in the browser/s);
  assert.match(await page.locator('.agent-actions>.web-sources-heading').textContent(),/1 needs browser sign-in/);assert.doesNotMatch(await page.locator('.agent-actions>.web-sources-heading').textContent(),/failed/);assert.match(await page.locator('.agent-recovery-details').textContent(),/Finish browser sign-in.*work incomplete/s);
  assert.match(await managed.textContent(),/Vanta browser interaction.*Executed/s);assert.match(await managed.locator('.computer-browser-mode').textContent(),/visible · saved session/);assert.doesNotMatch(await managed.textContent(),/Separate browser session/);assert.equal(await managed.locator('img').count(),1);
  assert.match(await page.locator('.computer-managed-browser-guidance').textContent(),/cannot expose its page address.*visible Vanta browser.*Sign in there yourself/s);assert.doesNotMatch(await first.textContent(),/private-redirect/);
  assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('opening a Vanta browser never proves sign-in and actual startup failures remain failures',options,async t=>{
  const f=await fixture(t,[{tool:'browser_connect',success:true,status:'connected',opened:true,browserMode:'managed'}, {tool:'browser_connect',success:false,status:'failed',error:'The visible browser could not start.',browserMode:'managed'}]),{page}=f,opened=page.locator('.computer-history-item').first(),failed=page.locator('.computer-history-item').last();
  assert.match(await opened.textContent(),/Opened · sign-in unverified/);assert.doesNotMatch(await opened.textContent(),/signed in|login confirmed|sign-in verified/i);assert.equal(await opened.locator('.computer-browser-page[data-verified=true]').count(),0);
  assert.equal(await failed.getAttribute('data-status'),'failed');assert.match(await failed.locator('.computer-browser-mode').textContent(),/requested.*opening and sign-in remain unverified/s);assert.match(await page.locator('.agent-actions>.web-sources-heading').textContent(),/1 failed/);assert.match(await page.locator('.agent-error-details').textContent(),/visible browser could not start/);
  assert.deepEqual(f.mutations,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});
