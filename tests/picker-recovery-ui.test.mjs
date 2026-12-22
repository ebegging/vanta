import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {mkdir,readFile,readdir,stat} from 'node:fs/promises';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()),options={skip:available?false:'Bundled Chromium required',timeout:40000};
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const original={id:'original-first',name:'existing.py',path:'K:\\Originals\\existing.py',kind:'file'},folder={id:'original-folder',name:'pokenotify',path:'K:\\Originals\\pokenotify',kind:'folder'},other={id:'other',name:'other.js',path:'K:\\Elsewhere\\other.js',kind:'file'};
const deferred=()=>{let resolve;const promise=new Promise(value=>{resolve=value;});return {promise,resolve};};
const uuid=value=>assert.match(value,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
async function fixture(t,{saved=true,pick,dropPick,cancel,watchdog=false,ignorePickerAbort=false,statusStage='choosing'}={}){
 const sessions=new Map([[A,{id:A,title:'First chat',model:'qwen3:14b',messages:[],localFiles:[original]}],[B,{id:B,title:'Second chat',model:'qwen3:14b',messages:[],localFiles:[other]}]]),mutations=[],errors=[],aborted=[],statusCalls=[];
 const handlers={pick:pick||(()=>({items:[folder]})),dropPick:dropPick||(()=>({status:'resolved',items:[folder]})),cancel:cancel||((body)=>({pickerId:body.pickerId,closed:true,cancelled:true})),statusStage};
 let pickerId=null;const firstPicker=deferred();
 const assets=new Set((await readdir(path.join(root,'public'))).filter(name=>/\.(?:html|js|css|svg)$/.test(name)));
 const server=http.createServer(async(req,res)=>{
  try{
   let raw='';if(req.method!=='GET')for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};
   if(req.method!=='GET')mutations.push({url:req.url,body});
   const json=(data,status=200)=>{if(res.destroyed)return;res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
   const answer=value=>json(value.body||value,value.httpStatus||200);
   if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:'qwen3:14b',capabilities:['completion','tools']}],loaded:[]},capabilities:{}});
   if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
   if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
   if(req.url==='/api/speculative')return json({enabled:false,config:{}});
   if(req.url==='/api/teams')return json({tasks:[]});
   if(req.url==='/api/local-files')return json({items:[original,folder,other]});
   if(req.url==='/api/local-files/pick'||req.url==='/api/local-files/drop/pick'){
    pickerId=body.pickerId;firstPicker.resolve({url:req.url,body});res.once('close',()=>{if(!res.writableEnded)aborted.push(pickerId);});
    return answer(await handlers[req.url.endsWith('/drop/pick')?'dropPick':'pick'](body));
   }
   if(req.url==='/api/local-files/picker/status'){statusCalls.push(pickerId);return json({active:true,requestId:pickerId,kind:'folder',stage:handlers.statusStage});}
   if(req.url==='/api/local-files/picker/cancel')return answer(await handlers.cancel(body));
   if(req.url==='/api/local-files/drop/resolve')return json({status:'needs_location',items:[],message:'Locate the original file.'});
   if(req.url==='/api/local-files/select')return json({items:[folder]});
   if(req.url==='/api/sessions'&&req.method==='GET')return json({sessions:saved?[...sessions.values()]:[]});
   if(req.url==='/api/sessions'&&req.method==='POST')return json({session:sessions.get(A)});
   const match=req.url.match(/^\/api\/sessions\/([^/]+)$/);if(match)return json({session:sessions.get(match[1])});
   if(req.url?.startsWith('/api/'))return json({ok:true});
   const name=req.url==='/'?'index.html':req.url?.slice(1);if(!assets.has(name)){res.writeHead(404);return res.end();}res.setHeader('content-type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(await readFile(path.join(root,'public',name)));
  }catch(error){if(!res.destroyed){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:error.message}));}}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 await page.addInitScript(({saved,A,watchdog,ignorePickerAbort})=>{
  localStorage.setItem('vanta.settings.v1',JSON.stringify({model:'qwen3:14b'}));if(saved)localStorage.setItem('vanta.lastSession.v1',A);
  if(watchdog){const original=setTimeout;window.setTimeout=(fn,delay,...args)=>original(fn,delay===330000?75:delay,...args);}
  if(ignorePickerAbort){const original=window.fetch;window.fetch=(input,init)=>original(input,String(input).endsWith('/api/local-files/pick')?{...init,signal:undefined}:init);}
 },{saved,A,watchdog,ignorePickerAbort});
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3:14b');
 if(saved)await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='existing.py');
 await page.locator('#message-input').fill('Keep this unsent prompt exactly.');
 async function waitForPicker(){let timer;try{return await Promise.race([firstPicker.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('The fixture did not receive an automatic native picker request.')),6000);})]);}finally{clearTimeout(timer);}}
 return {page,mutations,errors,aborted,handlers,statusCalls,waitForPicker};
}
async function chooseFolder({page,waitForPicker}){await page.locator('#local-files-toggle').click();await page.locator('#local-folder-choose').click();await page.waitForFunction(()=>document.querySelector('#local-picker-pending').hidden===false);await waitForPicker();}
async function dropFile({page,waitForPicker},{folder=false}={}){
 await page.evaluate(folder=>{
  const transfer=new DataTransfer();transfer.items.add(new File(['data'],'pokenotify',{lastModified:1700000000000}));
  const entry=DataTransferItem.prototype.webkitGetAsEntry;if(folder)DataTransferItem.prototype.webkitGetAsEntry=()=>({isDirectory:true});
  try{document.querySelector('#message-input').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));}finally{DataTransferItem.prototype.webkitGetAsEntry=entry;}
 },folder);
 if(folder){await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden===false&&document.querySelector('#file-drop-pending').getAttribute('aria-busy')==='true');await waitForPicker();}
 else await page.waitForFunction(()=>document.querySelector('#file-drop-locate').hidden===false);
}
async function screenshot(page,name){if(process.env.VANTA_UI_SCREENSHOT_DIR){await mkdir(process.env.VANTA_UI_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.VANTA_UI_SCREENSHOT_DIR,name),animations:'disabled'});}}

test('ordinary pending folder chooser has an owned cancel action and preserves prompt and original selections',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise}),{page}=f;
 await chooseFolder(f);const request=f.mutations.find(item=>item.url==='/api/local-files/pick');uuid(request.body.pickerId);assert.equal(request.body.kind,'folder');
 assert.equal(await page.locator('#send-button').isDisabled(),true);assert.equal(await page.locator('#local-picker-cancel').isEnabled(),true);
 await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('Confirm your selection'));await screenshot(page,'picker-waiting.png');
 await page.locator('#local-picker-cancel').click();await page.waitForFunction(()=>document.querySelector('#local-picker-pending').hidden);
 assert.deepEqual(f.mutations.find(item=>item.url.endsWith('/picker/cancel')).body,{pickerId:request.body.pickerId});assert.equal(await page.locator('#send-button').isEnabled(),true);
 assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);assert.equal(f.aborted.length,1);
 gate.resolve({items:[folder]});await page.waitForTimeout(50);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);assert.deepEqual(f.errors,[]);
});

test('a late picker reply cannot attach into another chat even if a transport ignores abort',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise,ignorePickerAbort:true}),{page}=f;
 await chooseFolder(f);await page.locator('#local-picker-cancel').click();await page.waitForFunction(()=>document.querySelector('#local-picker-pending').hidden);
 await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await page.waitForFunction(()=>document.querySelector('#breadcrumb-title').textContent==='Second chat');
 gate.resolve({items:[folder]});await page.waitForTimeout(80);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['other.js']);assert.equal(await page.locator('#local-files-toggle').isEnabled(),true);assert.deepEqual(f.errors,[]);
});

test('startup and timeout diagnostics unlock controls without claiming an original was selected',options,async t=>{
 const f=await fixture(t,{pick:()=>({httpStatus:503,body:{code:'LOCAL_PICKER_STARTUP',error:'The Windows chooser did not become visible.'}})}),{page}=f;
 await chooseFolder(f);await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('did not become visible'));
 assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#local-files-toggle').isEnabled(),true);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);await screenshot(page,'picker-error.png');
 await page.locator('#local-picker-path').click();assert.equal(await page.locator('#local-files-options').isVisible(),true);await page.locator('#local-files-path').fill(folder.path);await page.locator('#local-files-add-path').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2);
 assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/select').body.paths,[folder.path]);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');assert.deepEqual(f.errors,[]);
});

test('failed close acknowledgement unlocks chat with an explicit retry and path fallback instead of hiding the failure',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise,cancel:()=>({httpStatus:503,body:{error:'Owned chooser has not exited yet.'}})}),{page}=f;
 await chooseFolder(f);await page.locator('#local-picker-cancel').click();await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('could not confirm'));
 assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#local-picker-retry').isVisible(),true);assert.equal(await page.locator('#local-picker-path').isEnabled(),true);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);
 f.handlers.cancel=body=>({pickerId:body.pickerId,closed:true,cancelled:false});await page.locator('#local-picker-retry').click();await page.waitForFunction(()=>document.querySelector('#local-picker-pending').hidden);
 const requests=f.mutations.filter(item=>item.url.endsWith('/picker/cancel'));assert.equal(requests.length,2);assert.equal(requests[0].body.pickerId,requests[1].body.pickerId);gate.resolve({items:[folder]});assert.deepEqual(f.errors,[]);
});

test('the bounded picker watchdog aborts and closes its exact request while preserving existing work',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise,watchdog:true}),{page}=f;
 await chooseFolder(f);await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('did not finish within five minutes'));
 assert.equal(await page.locator('#send-button').isEnabled(),true);const picked=f.mutations.find(item=>item.url==='/api/local-files/pick'),cancelled=f.mutations.find(item=>item.url.endsWith('/picker/cancel'));assert.equal(cancelled.body.pickerId,picked.body.pickerId);assert.equal(f.aborted.length,1);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);gate.resolve({items:[folder]});assert.deepEqual(f.errors,[]);
});

test('folder drop immediately opens a cancellable native chooser and cancelling unlocks the unsent chat',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise}),{page}=f;
 await dropFile(f,{folder:true});
 const request=f.mutations.find(item=>item.url==='/api/local-files/pick');assert.ok(request,'The drop itself must start the chooser.');assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/pick').length,1);uuid(request.body.pickerId);assert.equal(request.body.kind,'folder');
 assert.equal(await page.locator('#file-drop-pending').isVisible(),true);assert.equal(await page.locator('#send-button').isDisabled(),true);assert.equal(await page.locator('#file-drop-cancel').isEnabled(),true);await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden);assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');
 gate.resolve({items:[folder]});await page.waitForTimeout(50);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);assert.equal(f.mutations.some(item=>item.url.endsWith('/messages')),false);assert.deepEqual(f.errors,[]);
});

test('folder drop completes directly into an original folder chip and enabled Send without a second chooser action',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise}),{page}=f;
 await dropFile(f,{folder:true});assert.equal(await page.locator('#file-drop-pending').isVisible(),true);assert.equal(await page.locator('#send-button').isDisabled(),true);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);
 assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/pick').length,1);assert.equal(f.mutations.some(item=>item.url.startsWith('/api/local-files/drop/')),false);
 gate.resolve({items:[folder]});await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2&&document.querySelector('#local-picker-pending').hidden);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py','pokenotify']);assert.equal(await page.locator('#file-drop-pending').isVisible(),false);assert.equal(await page.locator('#local-files-toggle').isEnabled(),true);assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');assert.equal(f.mutations.some(item=>item.url.endsWith('/messages')),false);await screenshot(page,'folder-drop-completed-send-ready.png');assert.deepEqual(f.errors,[]);
});

test('automatic folder chooser failure retains the unresolved folder until retry or explicit skip',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise}),{page}=f;
 await dropFile(f,{folder:true});gate.resolve({httpStatus:503,body:{error:'The Windows picker did not become visible.',code:'LOCAL_PICKER_STARTUP'}});await page.waitForFunction(()=>document.querySelector('#file-drop-message').textContent.includes('did not become visible'));
 assert.equal(await page.locator('#file-drop-pending').isVisible(),true);assert.equal(await page.locator('#send-button').isDisabled(),true);assert.equal(await page.locator('#file-drop-locate').isEnabled(),true);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');assert.equal(f.mutations.some(item=>item.url.endsWith('/messages')),false);
 await page.locator('#file-drop-cancel').click();await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden);assert.equal(await page.locator('#send-button').isEnabled(),true);assert.deepEqual(f.errors,[]);
});

test('dropped-file native locator can be cancelled with its UUID and never attaches a late result',options,async t=>{
 const gate=deferred(),f=await fixture(t,{dropPick:()=>gate.promise}),{page}=f;
 await dropFile(f);await page.locator('#file-drop-locate').click();await page.waitForFunction(()=>document.querySelector('#file-drop-pending').getAttribute('aria-busy')==='true');await f.waitForPicker();
 const request=f.mutations.find(item=>item.url==='/api/local-files/drop/pick');uuid(request.body.pickerId);assert.equal(await page.locator('#file-drop-cancel').isEnabled(),true);await page.locator('#file-drop-cancel').click();await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden);
 assert.deepEqual(f.mutations.find(item=>item.url.endsWith('/picker/cancel')).body,{pickerId:request.body.pickerId});assert.equal(await page.locator('#send-button').isEnabled(),true);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);gate.resolve({status:'resolved',items:[folder]});assert.deepEqual(f.errors,[]);
});

test('a successful owned chooser response unlocks chat and attaches only verified originals',options,async t=>{
 const gate=deferred(),f=await fixture(t,{pick:()=>gate.promise}),{page}=f;
 await chooseFolder(f);gate.resolve({items:[folder]});await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2&&document.querySelector('#local-picker-pending').hidden);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py','pokenotify']);assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(f.mutations.some(item=>item.url.endsWith('/picker/cancel')||item.url.endsWith('/messages')),false);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');await screenshot(page,'picker-completed.png');assert.deepEqual(f.errors,[]);
});

test('additional picker requests queue behind an active chooser and advance only after its close is acknowledged',options,async t=>{
 const firstGate=deferred(),secondGate=deferred(),closeGate=deferred(),secondStarted=deferred();let picks=0;
 const f=await fixture(t,{pick:body=>{picks++;if(picks===1)return firstGate.promise;secondStarted.resolve(body);return secondGate.promise;},cancel:()=>closeGate.promise}),{page}=f;
 await chooseFolder(f);const firstRequest=f.mutations.find(item=>item.url==='/api/local-files/pick').body;
 assert.equal(await page.locator('#local-files-add-more').isEnabled(),true);await page.locator('#local-files-add-more').click();assert.equal(await page.locator('#local-files-queue').isVisible(),true);assert.equal(picks,1);
 await page.locator('#local-picker-cancel').click();await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('Closing'));
 assert.equal(picks,1,'A queued native dialog must not overlap one still closing');assert.equal(await page.locator('#send-button').isDisabled(),true);
 closeGate.resolve({closed:true,cancelled:true,pickerId:firstRequest.pickerId});let secondRequest,timer;try{secondRequest=await Promise.race([secondStarted.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Queued picker did not start')),6000);})]);}finally{clearTimeout(timer);}assert.equal(secondRequest.kind,'files');assert.notEqual(secondRequest.pickerId,firstRequest.pickerId);assert.equal(picks,2);
 firstGate.resolve({items:[folder]});await page.waitForTimeout(50);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py']);
 secondGate.resolve({items:[other]});await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2&&document.querySelector('#local-picker-pending').hidden&&document.querySelector('#local-files-queue').hidden);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py','other.js']);assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/pick').length,2);assert.equal(f.mutations.some(item=>item.url.endsWith('/messages')),false);assert.deepEqual(f.errors,[]);
});

test('a failed queued picker stays visible before another queued chooser may start',options,async t=>{
 const firstGate=deferred(),lastGate=deferred();let picks=0;
 const f=await fixture(t,{pick:()=>{picks++;if(picks===1)return firstGate.promise;if(picks===2)return {httpStatus:503,body:{error:'Queued chooser startup failed.'}};return lastGate.promise;}}),{page}=f;
 await chooseFolder(f);await page.locator('#local-files-add-more').click();await page.locator('#local-files-add-more').click();assert.equal(picks,1);
 firstGate.resolve({items:[folder]});await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('Queued chooser startup failed'));
 assert.equal(picks,2);assert.equal(await page.locator('#send-button').isDisabled(),true);assert.equal(await page.locator('#local-files-queue').isVisible(),true);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py','pokenotify']);
 assert.match(await page.locator('#local-picker-dismiss').textContent(),/continue queue/);await page.locator('#local-picker-dismiss').click();await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('Opening the Windows chooser'));
 assert.equal(picks,3);lastGate.resolve({items:[other]});await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===3&&document.querySelector('#local-files-queue').hidden);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['existing.py','pokenotify','other.js']);assert.equal(await page.locator('#message-input').inputValue(),'Keep this unsent prompt exactly.');assert.deepEqual(f.errors,[]);
});

test('a hidden previous-chat picker notice cannot block another chat selection queue',options,async t=>{
 const f=await fixture(t,{pick:()=>({httpStatus:503,body:{error:'Old chat picker failed.'}})}),{page}=f;
 await chooseFolder(f);await page.waitForFunction(()=>document.querySelector('#local-picker-message').textContent.includes('Old chat picker failed'));
 await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await page.waitForFunction(()=>document.querySelector('#breadcrumb-title').textContent==='Second chat');
 await dropFile(f);await page.locator('#local-files-toggle').click();await page.locator('#local-files-path').fill(folder.path);await page.locator('#local-files-add-path').click();assert.equal(f.mutations.some(item=>item.url==='/api/local-files/select'),false);
 await page.locator('#file-drop-cancel').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2&&document.querySelector('#local-files-queue').hidden);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['other.js','pokenotify']);assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/select').length,1);assert.deepEqual(f.errors,[]);
});
