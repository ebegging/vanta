import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {mkdir,readFile,readdir,stat} from 'node:fs/promises';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()),options={skip:available?false:'Bundled Chromium required',timeout:40000};
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',C='33333333-3333-4333-8333-333333333333';
const first={id:'original-first',name:'main.py',path:'C:\\Fixture originals\\main.py',kind:'file'},second={id:'original-second',name:'notes.txt',path:'K:\\Fixture originals\\notes.txt',kind:'file'},folder={id:'original-folder',name:'Fixture project',path:'K:\\Fixture project',kind:'folder'};
const digest=value=>createHash('sha256').update(value).digest('hex');
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
async function fixture(t,{saved=false,resolveResult,pickResult,confirmResult,nativePickResult,sessionGate,openGate}={}){
 const now=new Date().toISOString(),make=(id,title,localFiles=[])=>({id,title,model:'qwen3:14b',createdAt:now,updatedAt:now,localFiles,messages:[]});
 const sessions=new Map([[A,make(A,'First chat')],[B,make(B,'Second chat',[second])]]),mutations=[],errors=[];
 const handlers={resolve:resolveResult||(()=>({status:'needs_confirmation',items:[],candidates:[{path:first.path,name:first.name}]})),pick:pickResult||(()=>({status:'resolved',items:[first]})),confirm:confirmResult||(()=>({status:'resolved',items:[first]})),nativePick:nativePickResult||(body=>({items:body.kind==='folder'?[folder]:[first]}))};
 const assets=new Set((await readdir(path.join(root,'public'))).filter(name=>/\.(?:html|js|css|svg)$/.test(name)));
 const server=http.createServer(async(req,res)=>{
  try{
   let raw='';if(req.method!=='GET')for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};if(req.method!=='GET')mutations.push({url:req.url,body});
   const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
   if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:'qwen3:14b',capabilities:['completion','tools']}],loaded:[]},capabilities:{}});
   if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
   if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
   if(req.url==='/api/speculative')return json({enabled:false,config:{}});
   if(req.url==='/api/teams')return json({tasks:[]});
   if(req.url==='/api/local-files')return json({items:[first,second,folder]});
   if(['/api/local-files/drop/resolve','/api/local-files/drop/pick','/api/local-files/drop/confirm'].includes(req.url)){
    const value=await handlers[req.url.split('/').at(-1)](body);return json(value.body||value,value.httpStatus||200);
   }
   if(req.url==='/api/local-files/select')return json({items:[first]});
   if(req.url==='/api/local-files/pick'){const value=await handlers.nativePick(body);return json(value.body||value,value.httpStatus||200);}
   if(req.url==='/api/local-files/picker/cancel')return json({closed:true,cancelled:true,pickerId:body.pickerId});
   if(req.url==='/api/local-files/reveal')return json({opened:true});
   if(req.url==='/api/sessions'&&req.method==='GET')return json({sessions:saved?[...sessions.values()]:[]});
   if(req.url==='/api/sessions'&&req.method==='POST'){if(sessionGate)await sessionGate.promise;const session=make(C,'New chat');sessions.set(C,session);return json({session});}
   const match=req.url.match(/^\/api\/sessions\/([^/]+)(?:\/(messages|regenerate))?$/);
   if(match){const session=sessions.get(match[1]);if(!match[2]){if(openGate&&match[1]===B)await openGate.promise;return json({session});}session.localFiles=(body.localFiles||[]).map(id=>[first,second,folder].find(item=>item.id===id)).filter(Boolean);const message={id:'fixture-answer',role:'assistant',content:'Fixture reply.',responseState:'completed'};session.messages.push({role:'user',content:body.content},message);res.setHeader('content-type','application/x-ndjson');return res.end(JSON.stringify({type:'done',complete:true,message})+'\n');}
   if(req.url?.startsWith('/api/'))return json({ok:true});
   const name=req.url==='/'?'index.html':req.url?.slice(1);if(!assets.has(name)){res.writeHead(404);return res.end();}res.setHeader('content-type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',name)));
  }catch(error){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:error.message}));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 await page.addInitScript(({saved,A})=>{localStorage.setItem('vanta.settings.v1',JSON.stringify({model:'qwen3:14b'}));if(saved)localStorage.setItem('vanta.lastSession.v1',A);},{saved,A});
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3:14b');
 if(saved)await page.waitForFunction(()=>document.querySelector('#breadcrumb-title')?.textContent==='First chat');
 return {page,errors,mutations,sessions,handlers};
}
async function drop(page,files=[{name:'main.py',content:'print("original")\n',lastModified:1700000000000}],{type='drop',directory=false,text,uri}={}){
 return page.evaluate(({files,type,directory,text,uri})=>{
  const transfer=new DataTransfer();
  for(const data of files){const file=new File([data.large?new Uint8Array(data.large):data.content],data.name,{lastModified:data.lastModified??1700000000000,type:'text/plain'});transfer.items.add(file);}
  const originalEntry=DataTransferItem.prototype.webkitGetAsEntry;
  if(directory)DataTransferItem.prototype.webkitGetAsEntry=function(){return this.getAsFile()?.name===files[0]?.name?{isDirectory:true}:originalEntry.call(this);};
  if(text!==undefined)transfer.setData('text/plain',text);if(uri!==undefined)transfer.setData('text/uri-list',uri);
  try{const event=new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer});document.querySelector('#message-input').dispatchEvent(event);return event.defaultPrevented;}finally{if(directory)DataTransferItem.prototype.webkitGetAsEntry=originalEntry;}
 },{files,type,directory,text,uri});
}
async function screenshot(page,name){if(process.env.VANTA_UI_SCREENSHOT_DIR){await mkdir(process.env.VANTA_UI_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.VANTA_UI_SCREENSHOT_DIR,name),animations:'disabled'});}}
async function waitResolved(page,count=1){await page.waitForFunction(count=>document.querySelectorAll('.local-file-chip').length===count&&document.querySelector('#file-drop-pending').hidden,count);}

test('drops hash multiple files locally, show full original paths for confirmation, deduplicate selected chips and never send a prompt automatically',options,async t=>{
 const f=await fixture(t,{resolveResult:()=>({status:'needs_confirmation',items:[],candidates:[first,second].map(({path,name})=>({path,name}))}),confirmResult:()=>({status:'resolved',items:[first,second,{...first,id:'alias',path:'c:\\fixture originals\\MAIN.py'}]})}),{page}=f;
 await page.locator('#message-input').fill('My unsent instructions');
 assert.equal(await drop(page,undefined,{type:'dragenter'}),true);assert.equal(await page.locator('#file-drop-overlay').isVisible(),true);await screenshot(page,'ui-drop-overlay.png');
 const files=[{name:'main.py',content:'print("original")\n',lastModified:1700000000000},{name:'notes.txt',content:'Keep the actual originals.',lastModified:1700000000001}];
 assert.equal(await drop(page,files),true);await page.waitForFunction(()=>document.querySelector('#file-drop-confirm').hidden===false);assert.equal(await page.locator('#file-drop-overlay').isVisible(),false);
 assert.equal(await page.locator('.local-file-chip').count(),0);assert.deepEqual(await page.locator('#file-drop-candidates li').allTextContents(),[first.path,second.path]);assert.equal(f.mutations.some(item=>item.url.endsWith('/confirm')||item.url.endsWith('/pick')||item.url.endsWith('/messages')),false);await screenshot(page,'ui-drop-confirm-originals.png');
 const request=f.mutations.find(item=>item.url==='/api/local-files/drop/resolve');assert.deepEqual(request.body,{files:files.map(file=>({name:file.name,size:Buffer.byteLength(file.content),lastModified:file.lastModified,sha256:digest(file.content)}))});
 await page.locator('#file-drop-confirm').click();await waitResolved(page,2);assert.deepEqual(f.mutations.find(item=>item.url.endsWith('/confirm')).body,{files:request.body.files,paths:[first.path,second.path]});
 assert.equal(f.mutations.some(item=>/messages|upload/.test(item.url)),false);assert.equal(await page.locator('#message-input').inputValue(),'My unsent instructions');assert.equal(await page.locator('#computer-toggle').getAttribute('aria-pressed'),'true');await screenshot(page,'ui-drop-selected.png');
 await page.locator('#send-button').click();await page.waitForFunction(()=>document.querySelector('#stop-button').hidden&&document.querySelector('.message.assistant'));
 assert.deepEqual(f.mutations.find(item=>item.url.endsWith('/messages')).body.localFiles,[first.id,second.id]);assert.deepEqual(f.errors,[]);
});

test('an ambiguous drop needs explicit location, preserves its chat and draft, and cancellation creates no selection',options,async t=>{
 const f=await fixture(t,{saved:true,resolveResult:()=>({status:'needs_location',items:[],message:'Locate the original files to finish linking them.'}),pickResult:()=>({status:'cancelled',items:[],message:'Original selection cancelled.'})}),{page}=f;
 await page.locator('#message-input').fill('Keep this draft');await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-locate')?.hidden===false);await screenshot(page,'ui-drop-locate-originals.png');
 assert.equal(await page.locator('#send-button').isDisabled(),true);await page.locator('#new-chat').click();assert.equal(await page.locator('#breadcrumb-title').textContent(),'First chat');await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();assert.equal(await page.locator('#breadcrumb-title').textContent(),'First chat');
 assert.equal(f.mutations.filter(item=>item.url.endsWith('/drop/pick')).length,0);
 await page.locator('#file-drop-locate').click();await page.waitForFunction(()=>document.querySelector('#file-drop-message').textContent.includes('cancelled'));
 assert.equal(await page.locator('.local-file-chip').count(),0);assert.equal(await page.locator('#message-input').inputValue(),'Keep this draft');await page.locator('#file-drop-cancel').click();assert.equal(await page.locator('#file-drop-pending').isVisible(),false);assert.equal(await page.locator('#send-button').isDisabled(),false);assert.deepEqual(f.errors,[]);
});

test('wrong-original diagnostics remain visible and a successful locator result links the original without uploading it',options,async t=>{
 const f=await fixture(t,{resolveResult:()=>({status:'needs_location',items:[]}),pickResult:()=>({httpStatus:409,body:{error:'Selected files do not match the dropped files.'}})}),{page}=f;
 await drop(page);await page.locator('#file-drop-locate').click();await page.waitForFunction(()=>document.querySelector('#file-drop-message').textContent.includes('do not match'));
 assert.equal(await page.locator('.local-file-chip').count(),0);f.handlers.pick=()=>({status:'resolved',items:[first]});await page.locator('#file-drop-locate').click();await waitResolved(page);
 assert.equal(f.mutations.filter(item=>item.url.endsWith('/drop/pick')).length,2);assert.equal(f.mutations.some(item=>item.url.includes('upload')),false);assert.deepEqual(f.errors,[]);
});

test('cancelled asynchronous resolution cannot attach into a different chat and failed lookup retains a visible recovery action',options,async t=>{
 const gate=deferred(),f=await fixture(t,{saved:true,resolveResult:()=>gate.promise}),{page}=f;
 await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden===false);await page.locator('#file-drop-cancel').click();await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await page.waitForFunction(()=>document.querySelector('#breadcrumb-title').textContent==='Second chat');gate.resolve({status:'needs_confirmation',items:[],candidates:[first]});
 await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='notes.txt');assert.equal(await page.locator('.local-file-chip').count(),1);
 f.handlers.resolve=()=>({httpStatus:503,body:{error:'Explorer query unavailable.'}});await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-message').textContent.includes('Explorer query unavailable'));
 assert.equal(await page.locator('#file-drop-locate').isVisible(),true);assert.equal(await page.locator('.local-file-chip').count(),1);await page.locator('#file-drop-cancel').click();assert.deepEqual(f.errors,[]);
});

test('normal text and web-link drops keep browser defaults while explicit local path drops register originals',options,async t=>{
 const f=await fixture(t),{page}=f;
 assert.equal(await drop(page,[],{text:'ordinary selected text'}),false);assert.equal(await drop(page,[],{uri:'https://example.com/file.txt'}),false);assert.equal(f.mutations.length,0);
 assert.equal(await drop(page,[],{uri:'file:///C:/Fixture%20originals/main.py'}),true);await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='main.py');
 assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/select').body.paths,['C:/Fixture originals/main.py']);assert.deepEqual(f.errors,[]);
});

test('a folder drop opens its original chooser and preserves the draft without a second locate action',options,async t=>{
 const f=await fixture(t),{page}=f;
 await page.locator('#message-input').fill('Keep this folder task draft');
 assert.equal(await drop(page,[{name:'A folder',content:''}],{directory:true}),true);await waitResolved(page);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['Fixture project']);assert.equal(f.mutations.length,1);const picker=f.mutations.find(item=>item.url==='/api/local-files/pick').body;assert.equal(picker.kind,'folder');assert.match(picker.pickerId,/^[a-f0-9-]{36}$/i);assert.deepEqual(Object.keys(picker).sort(),['kind','pickerId']);assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep this folder task draft');assert.equal(f.mutations.some(item=>item.url.endsWith('/messages')||item.url.startsWith('/api/local-files/drop/')),false);assert.deepEqual(f.errors,[]);
});

test('a mixed file and folder drop retains both batches and starts the folder only after files are confirmed',options,async t=>{
 const gate=deferred(),f=await fixture(t,{nativePickResult:()=>gate.promise}),{page}=f;
 await page.locator('#message-input').fill('Keep the mixed drop request');
 await drop(page,[{name:'A folder',content:''},{name:'main.py',content:'original'}],{directory:true});await page.waitForFunction(()=>document.querySelector('#file-drop-confirm').hidden===false);
 assert.deepEqual(f.mutations.find(item=>item.url.endsWith('/drop/resolve')).body.files.map(file=>file.name),['main.py']);assert.equal(f.mutations.some(item=>item.url==='/api/local-files/pick'),false);assert.match(await page.locator('#local-files-queue-list').textContent(),/A folder/);
 await page.locator('#file-drop-confirm').click();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='main.py'&&document.querySelector('#file-drop-pending').getAttribute('aria-busy')==='true');assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/pick').length,1);assert.equal(await page.locator('#send-button').isDisabled(),true);
 gate.resolve({items:[folder]});await waitResolved(page,2);assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['main.py','Fixture project']);assert.equal(await page.locator('#message-input').inputValue(),'Keep the mixed drop request');assert.deepEqual(f.errors,[]);
});

test('large files use original location without browser hash allocation or an upload',options,async t=>{
 const f=await fixture(t,{resolveResult:()=>({status:'needs_location',items:[]})}),{page}=f;
 await page.evaluate(()=>{window.arrayBufferReads=0;File.prototype.arrayBuffer=()=>{window.arrayBufferReads++;throw Error('Large originals should not be read into browser memory');};});
 await drop(page,[{name:'large.bin',large:64*1024*1024+1,lastModified:1700000000000}]);await page.waitForFunction(()=>document.querySelector('#file-drop-locate').hidden===false);
 assert.equal(await page.evaluate(()=>window.arrayBufferReads),0);assert.deepEqual(f.mutations.find(item=>item.url.endsWith('/drop/resolve')).body.files,[{name:'large.bin',size:64*1024*1024+1,lastModified:1700000000000}]);await page.locator('#file-drop-cancel').click();assert.deepEqual(f.errors,[]);
});

test('new-message submission and an earlier chat fetch cannot move a pending drop between conversations',options,async t=>{
 const sessionGate=deferred(),f=await fixture(t,{sessionGate}),{page}=f;
 await page.locator('#message-input').fill('A message already being sent');await page.locator('#send-button').click();assert.equal(await drop(page),true);assert.equal(f.mutations.some(item=>item.url.endsWith('/drop/resolve')),false);sessionGate.resolve();await page.waitForFunction(()=>document.querySelector('.message.assistant')&&document.querySelector('#stop-button').hidden);assert.equal(await page.locator('.local-file-chip').count(),0);assert.deepEqual(f.errors,[]);
 const openGate=deferred(),resolveGate=deferred(),g=await fixture(t,{saved:true,openGate,resolveResult:()=>resolveGate.promise});await g.page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await drop(g.page);await g.page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden===false);openGate.resolve();await g.page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Finish the current file selection'));
 assert.equal(await g.page.locator('#breadcrumb-title').textContent(),'First chat');resolveGate.resolve({status:'needs_confirmation',items:[],candidates:[first]});await g.page.locator('#file-drop-confirm').click();await waitResolved(g.page);assert.equal(await g.page.locator('#breadcrumb-title').textContent(),'First chat');assert.deepEqual(g.errors,[]);
});

test('a same-content candidate is not treated as the dragged original and failed confirmation leaves explicit location available',options,async t=>{
 const actual={...first,id:'unseen-original',path:'D:\\Another copy\\main.py'};
 const f=await fixture(t,{confirmResult:()=>({httpStatus:409,body:{error:'This candidate changed. Choose its current original location.'}}),pickResult:()=>({status:'resolved',items:[actual]})}),{page}=f;
 await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-confirm').hidden===false);assert.equal(await page.locator('.local-file-chip').count(),0);assert.deepEqual(await page.locator('#file-drop-candidates li').allTextContents(),[first.path]);
 assert.equal(f.mutations.filter(item=>!item.url.endsWith('/resolve')).length,0);await page.locator('#file-drop-confirm').click();await page.waitForFunction(()=>document.querySelector('#file-drop-message').textContent.includes('candidate changed'));
 assert.equal(await page.locator('.local-file-chip').count(),0);assert.equal(await page.locator('#file-drop-locate').isVisible(),true);assert.equal(await page.locator('#file-drop-cancel').isEnabled(),true);
 await page.locator('#file-drop-locate').click();await waitResolved(page);assert.equal(await page.locator('.local-file-chip').getAttribute('title'),actual.path);assert.equal(f.mutations.some(item=>item.url.includes('upload')||item.url.endsWith('/messages')),false);assert.deepEqual(f.errors,[]);
});

test('unexpected legacy resolution cannot silently authorize a browser-hidden original path',options,async t=>{
 const f=await fixture(t,{resolveResult:()=>({status:'resolved',items:[first]})}),{page}=f;
 await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-locate').hidden===false);assert.equal(await page.locator('.local-file-chip').count(),0);assert.equal(await page.locator('#file-drop-confirm').isVisible(),false);await page.locator('#file-drop-cancel').click();assert.deepEqual(f.errors,[]);
});

test('pending file locations accept later file and folder drops in order without replacing the draft or current batch',options,async t=>{
 const gate=deferred(),f=await fixture(t,{resolveResult:()=>({status:'needs_location',items:[],message:'Confirm the original location.'}),pickResult:body=>({status:'resolved',items:[body.files[0].name==='main.py'?first:second]}),nativePickResult:()=>gate.promise}),{page}=f;
 await page.locator('#message-input').fill('Keep every word in this unsent multi-file request.');
 await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-locate').hidden===false);
 assert.equal(await page.locator('#local-files-toggle').isEnabled(),true);await page.locator('#local-files-toggle').click();assert.equal(await page.locator('#local-files-options').isVisible(),true);await page.locator('#local-files-toggle').click();
 assert.equal(await drop(page,[{name:'notes.txt',content:'Second original'}]),true);
 assert.equal(await drop(page,[{name:'Fixture project',content:''}],{directory:true}),true);
 await screenshot(page,'ui-drop-pending-queue.png');
 assert.equal(f.mutations.filter(item=>item.url.endsWith('/drop/resolve')).length,1);assert.equal(f.mutations.some(item=>item.url.endsWith('/pick')),false);
 assert.equal(await page.locator('#send-button').isDisabled(),true);assert.match(await page.locator('#file-drop-names').textContent(),/main\.py/);
 await page.locator('#file-drop-locate').click();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='main.py'&&document.querySelector('#file-drop-names').textContent.includes('notes.txt')&&!document.querySelector('#file-drop-locate').hidden);
 assert.deepEqual(f.mutations.filter(item=>item.url.endsWith('/drop/resolve')).map(item=>item.body.files.map(file=>file.name)),[['main.py'],['notes.txt']]);assert.equal(f.mutations.some(item=>item.url==='/api/local-files/pick'),false);
 await page.locator('#file-drop-locate').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2&&document.querySelector('#file-drop-pending').getAttribute('aria-busy')==='true');
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['main.py','notes.txt']);const folderPicks=f.mutations.filter(item=>item.url==='/api/local-files/pick');assert.equal(folderPicks.length,1);assert.equal(folderPicks[0].body.kind,'folder');assert.equal(await page.locator('#send-button').isDisabled(),true);
 gate.resolve({items:[folder]});await waitResolved(page,3);await page.waitForFunction(()=>document.querySelector('#local-picker-pending').hidden);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['main.py','notes.txt','Fixture project']);assert.equal(await page.locator('#message-input').inputValue(),'Keep every word in this unsent multi-file request.');assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(f.mutations.some(item=>/messages|upload/.test(item.url)),false);assert.deepEqual(f.errors,[]);
});

test('queued explicit paths wait behind pending file verification and cancelling only the current batch preserves the queue',options,async t=>{
 const f=await fixture(t,{resolveResult:()=>({status:'needs_location',items:[]})}),{page}=f;
 await page.locator('#message-input').fill('Unchanged path queue draft');await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-locate').hidden===false);
 await drop(page,[],{uri:'file:///C:/Fixture%20originals/main.py'});assert.equal(f.mutations.some(item=>item.url==='/api/local-files/select'),false);
 await page.locator('#file-drop-cancel').click();await waitResolved(page,1);assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/select').body.paths,['C:/Fixture originals/main.py']);assert.equal(f.mutations.some(item=>item.url.endsWith('/drop/pick')),false);assert.equal(await page.locator('#message-input').inputValue(),'Unchanged path queue draft');assert.deepEqual(f.errors,[]);
});

test('cancel all discards queued drops and ignores an abandoned asynchronous lookup in another chat',options,async t=>{
 const gate=deferred(),f=await fixture(t,{saved:true,resolveResult:()=>gate.promise}),{page}=f;
 await page.locator('#message-input').fill('Keep my unsent request');await drop(page);await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden===false);
 await drop(page,[{name:'notes.txt',content:'Queued file'}]);await drop(page,[{name:'Fixture project',content:''}],{directory:true});
 assert.equal(await page.locator('#local-files-queue').isVisible(),true);assert.match(await page.locator('#local-files-queue-list').textContent(),/notes\.txt/);assert.match(await page.locator('#local-files-queue-list').textContent(),/Fixture project/);
 await page.locator('#local-files-cancel-all').click();await page.waitForFunction(()=>document.querySelector('#file-drop-pending').hidden&&document.querySelector('#local-files-queue').hidden);
 assert.equal(await page.locator('#send-button').isEnabled(),true);assert.equal(await page.locator('#message-input').inputValue(),'Keep my unsent request');assert.equal(await page.locator('.local-file-chip').count(),0);
 await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await page.waitForFunction(()=>document.querySelector('#breadcrumb-title').textContent==='Second chat');
 gate.resolve({status:'needs_confirmation',items:[],candidates:[first]});await page.waitForTimeout(80);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),['notes.txt']);assert.equal(await page.locator('#file-drop-pending').isVisible(),false);assert.equal(await page.locator('#local-files-queue').isVisible(),false);assert.equal(f.mutations.filter(item=>item.url.endsWith('/drop/resolve')).length,1);assert.equal(f.mutations.some(item=>item.url.endsWith('/pick')||item.url.endsWith('/confirm')),false);assert.deepEqual(f.errors,[]);
});
