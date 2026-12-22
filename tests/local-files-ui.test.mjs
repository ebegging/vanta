import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {readFile,readdir,stat} from 'node:fs/promises';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile()),options={skip:available?false:'Bundled Chromium required',timeout:30000};
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',C='33333333-3333-4333-8333-333333333333';
const file={id:'original-file',name:'main.py',path:'C:\\Fixture originals\\main.py',kind:'file'},folder={id:'original-folder',name:'My app',path:'E:\\Fixture originals\\My app',kind:'folder'},other={id:'other-original',name:'other.js',path:'D:\\Another project\\other.js',kind:'file'};
async function fixture(t,{saved=false,actions=[]}={}){
 const now=new Date().toISOString(),session=(id,title,localFiles)=>({id,title,model:'qwen3:14b',createdAt:now,updatedAt:now,localFiles,messages:actions.length?[{id:'files-result',role:'assistant',content:'Recorded files.',responseState:'completed',actions}]:[]});
 const sessions=new Map([[A,session(A,'First chat',[file])],[B,session(B,'Second chat',[other])]]),mutations=[];let picked=[file],messages=[];
 const server=http.createServer(async(req,res)=>{
  let raw='';if(req.method!=='GET')for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};if(req.method!=='GET')mutations.push({url:req.url,body});
  const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:'qwen3:14b',capabilities:['completion','tools']}],loaded:[]},capabilities:{}});
  if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
  if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
  if(req.url==='/api/speculative')return json({enabled:false,config:{}});
  if(req.url==='/api/teams')return json({tasks:[]});
  if(req.url==='/api/local-files')return json({items:[file,folder,other]});
  if(req.url==='/api/local-files/pick')return json({cancelled:false,items:picked});
  if(req.url==='/api/local-files/select')return json({items:(body.paths||[]).map(value=>[file,folder,other].find(item=>item.path.replaceAll('\\','/').toLowerCase()===value.replaceAll('\\','/').toLowerCase())).filter(Boolean)});
  if(req.url==='/api/local-files/reveal')return json({opened:true});
  if(req.url==='/api/sessions'&&req.method==='GET')return json({sessions:saved?[...sessions.values()].filter(item=>item.id!==C):[...sessions.values()].filter(item=>messages.some(message=>message.id===item.id))});
  if(req.url==='/api/sessions'&&req.method==='POST'){const value=session(C,'New fixture chat',[]);sessions.set(C,value);return json({session:value});}
  const match=req.url.match(/^\/api\/sessions\/([^/]+)(?:\/(messages|regenerate))?$/);
  if(match){const value=sessions.get(match[1]);if(!match[2])return json({session:value});messages.push({id:match[1],...body});value.localFiles=(body.localFiles||[]).map(id=>[file,folder,other].find(item=>item.id===id)).filter(Boolean);const message={id:'new-result',role:'assistant',content:'Finished fixture work.',actions:[],responseState:'completed'};value.messages.push({role:'user',content:body.content},message);res.setHeader('content-type','application/x-ndjson');return res.end(JSON.stringify({type:'done',complete:true,message})+'\n');}
  if(req.url?.startsWith('/api/'))return json({ok:true});
  const asset={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];if(!asset){res.writeHead(404);return res.end();}res.setHeader('content-type',asset.endsWith('.js')?'text/javascript':asset.endsWith('.css')?'text/css':'text/html');res.end(await readFile(path.join(root,'public',asset)));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1600,height:1100}}),errors=[];page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(({saved,A})=>{if(sessionStorage.getItem('local-files-fixture-initialized'))return;sessionStorage.setItem('local-files-fixture-initialized','true');localStorage.setItem('vanta.settings.v1',JSON.stringify({model:'qwen3:14b'}));if(saved)localStorage.setItem('vanta.lastSession.v1',A);},{saved,A});
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3:14b');
 if(saved)await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='main.py');
 return {page,errors,mutations,messages,sessions,pick:items=>{picked=items;}};
}
async function sendMessage(page,text){
 await page.locator('#message-input').fill(text);const response=page.waitForResponse(value=>/\/api\/sessions\/[^/]+\/messages$/.test(new URL(value.url()).pathname));await page.locator('#send-button').click();await response;await page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden===true);
}

test('local picker deduplicates original paths, supports folder/path selection, and reveals without uploading bytes',options,async t=>{
 const f=await fixture(t),{page}=f;f.pick([file,{...file,id:'same-path-alias',path:'c:\\fixture originals\\MAIN.py'}]);
 await page.locator('#local-files-toggle').click();await page.locator('#local-files-choose').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===1);
 assert.match(await page.locator('#local-files-status').textContent(),/Edits originals/);assert.equal(await page.locator('#computer-toggle').getAttribute('aria-pressed'),'true');
 await page.locator('.local-file-reveal').click();await page.waitForFunction(()=>document.querySelector('.local-file-reveal')?.dataset.opening===undefined);
 const reveal=f.mutations.find(item=>item.url==='/api/local-files/reveal');assert.deepEqual(reveal.body,{selectionId:file.id});
 await page.locator('#local-files-toggle').click();await page.locator('#local-folder-choose').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===1);
 await page.locator('#local-files-toggle').click();await page.locator('#local-files-path').fill(folder.path);await page.locator('#local-files-add-path').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2);
 assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/select').body.paths,[folder.path]);
 await page.locator('.local-file-remove').first().click();assert.equal(await page.locator('.local-file-chip').count(),1);assert.equal(f.mutations.some(item=>item.url.includes('delete')),false);
 await sendMessage(page,'Edit the selected original.');
 assert.deepEqual(f.messages[0].localFiles,[folder.id]);assert.equal(f.messages[0].computer,true);assert.equal(Object.hasOwn(f.messages[0],'files'),false);assert.deepEqual(f.errors,[]);
});

test('choosing several originals at once appends every unique file and preserves the existing draft',options,async t=>{
 const f=await fixture(t,{saved:true}),{page}=f;f.pick([other,folder,file]);
 await page.locator('#message-input').fill('Keep this draft.');
 await page.locator('#local-files-toggle').click();assert.match(await page.locator('#local-files-choose').textContent(),/multiple files/);assert.match(await page.locator('#local-files-multiple-hint').textContent(),/Ctrl or Shift/);
 await page.locator('#local-files-choose').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===3);
 assert.equal(await page.locator('#message-input').inputValue(),'Keep this draft.');
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),[file.name,other.name,folder.name]);
 const picks=f.mutations.filter(item=>item.url==='/api/local-files/pick');assert.equal(picks.length,1);assert.equal(picks[0].body.kind,'files');
 await sendMessage(page,'Use all the selected originals.');assert.deepEqual(f.messages[0].localFiles,[file.id,other.id,folder.id]);assert.equal(Object.hasOwn(f.messages[0],'files'),false);assert.deepEqual(f.errors,[]);
});

test('multiline pasted paths validate the whole batch, deduplicate, and add only on explicit submission',options,async t=>{
 const f=await fixture(t,{saved:true}),{page}=f;
 await page.locator('#local-files-toggle').click();const input=page.locator('#local-files-path');assert.equal(await input.evaluate(node=>node.tagName),'TEXTAREA');
 await input.fill('"'+other.path+'"\nrelative/file.txt');await page.locator('#local-files-add-path').click();
 assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/select').length,0);assert.equal(await input.getAttribute('aria-invalid'),'true');assert.match(await page.locator('#toast').textContent(),/No files were added/);assert.equal(await page.locator('.local-file-chip').count(),1);
 await input.fill('"'+other.path+'"');await input.press('End');await input.press('Enter');
 assert.equal(await input.inputValue(),'"'+other.path+'"\n');assert.equal(f.mutations.filter(item=>item.url==='/api/local-files/select').length,0);
 await input.fill('"'+other.path+'"\n'+other.path.toLowerCase().replaceAll('\\','/')+'\n"'+folder.path+'"\n'+file.path);
 await input.press('Control+Enter');await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===3);
 assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/select').body.paths,[other.path,folder.path,file.path]);assert.equal(await input.inputValue(),'');assert.equal(await input.getAttribute('aria-invalid'),null);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),[file.name,other.name,folder.name]);await sendMessage(page,'Edit these originals.');assert.deepEqual(f.messages[0].localFiles,[file.id,other.id,folder.id]);assert.deepEqual(f.errors,[]);
});

test('a batch of explicit dropped original paths appends to existing selections without duplicate chips',options,async t=>{
 const f=await fixture(t,{saved:true}),{page}=f;
 await page.evaluate(paths=>{
  const transfer=new DataTransfer();transfer.setData('text/uri-list',paths.map(value=>'file:///'+value.replaceAll('\\','/')).join('\r\n'));
  document.querySelector('#message-input').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
 },[other.path,folder.path,file.path]);
 await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===3);
 assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/select').body.paths,[other.path.replaceAll('\\','/'),folder.path.replaceAll('\\','/'),file.path.replaceAll('\\','/')]);
 assert.deepEqual(await page.locator('.local-file-name').allTextContents(),[file.name,other.name,folder.name]);assert.deepEqual(f.errors,[]);
});

test('chat switching and new conversations keep original-file bindings separate',options,async t=>{
 const f=await fixture(t,{saved:true}),{page}=f;
 await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='other.js');
 await sendMessage(page,'Update this original.');
 assert.deepEqual(f.messages[0].localFiles,[other.id]);
 await page.locator('.session-row-main').filter({hasText:'First chat'}).click();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='main.py');
 await page.locator('.local-file-remove').click();await page.locator('.session-row-main').filter({hasText:'Second chat'}).click();await page.locator('.session-row-main').filter({hasText:'First chat'}).click();await page.waitForFunction(()=>document.querySelector('#local-files-selection')?.hidden===true);
 await page.locator('#new-chat').click();assert.equal(await page.locator('.local-file-chip').count(),0);
 f.pick([folder]);await page.locator('#local-files-toggle').click();await page.locator('#local-folder-choose').click();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='My app');
 await sendMessage(page,'Work on the chosen folder.');
 assert.deepEqual(f.messages[1].localFiles,[folder.id]);assert.equal(f.messages[1].id,C);assert.deepEqual(f.errors,[]);
});

test('created-file Explorer links use successful recorded action indexes and shared team identity',options,async t=>{
 const original={kind:'write',success:true,original:true,selectionId:file.id,file:file.path,path:file.path,savedTo:file.path,relativeFile:'',sha256:'a'.repeat(64)};
 const actions=[{tool:'file_read',success:true,file:'readme.txt'},{tool:'site_write',success:true,project:'my-app',file:'src/app.js',savedTo:'projects/my-app/src/app.js'},{tool:'site_write',success:false,project:'my-app',file:'failed.js'},{tool:'site_task',success:true,project:'my-app',artifacts:[{savedTo:'projects/my-app/dist/My app.exe'}]},{tool:'python_run',success:true,workspace:'C:\\Original work'},{...original,tool:'local_file_read',kind:'read'},{...original,tool:'local_file_patch'},{...original,tool:'local_file_write',file:other.path,path:other.path,savedTo:other.path}];
 const f=await fixture(t,{saved:true,actions}),{page}=f;assert.equal(await page.locator('.local-result-link').count(),5);assert.match(await page.locator('.local-result-link').nth(1).textContent(),/My app.exe/);assert.equal(await page.locator('.local-result-link').nth(2).textContent(),'Open working folder');
 await page.locator('.local-result-link').first().click();await page.waitForFunction(()=>document.querySelector('.local-result-link')?.dataset.opening===undefined);
 assert.deepEqual(f.mutations.find(item=>item.url==='/api/local-files/reveal').body,{sessionId:A,messageId:'files-result',actionIndex:1});
 await page.locator('.local-result-link').nth(3).click();assert.deepEqual(f.mutations.filter(item=>item.url==='/api/local-files/reveal').at(-1).body,{sessionId:A,messageId:'files-result',actionIndex:6});
 await page.evaluate(action=>document.body.append(window.VantaLocalFiles.resultLinks([{...action,tool:'local_file_write'}],{taskId:'team-record'})),original);
 await page.locator('.local-result-link').last().click();assert.deepEqual(f.mutations.filter(item=>item.url==='/api/local-files/reveal').at(-1).body,{taskId:'team-record',actionIndex:0});assert.deepEqual(f.errors,[]);
});

test('unsubmitted original selections and removals survive reload without changing the active session binding',options,async t=>{
 const f=await fixture(t,{saved:true}),{page}=f;f.pick([folder]);
 await page.locator('#local-files-toggle').click();await page.locator('#local-folder-choose').click();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2);
 assert.deepEqual(f.sessions.get(A).localFiles,[file],'Picking originals registers a draft; it does not bind the active conversation.');
 const stored=await page.evaluate(()=>localStorage.getItem('vanta.localFiles.drafts.v1'));assert.deepEqual(JSON.parse(stored),{[A]:[file.id,folder.id]});assert.equal(stored.includes(folder.path),false);
 await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===2);
 await page.locator('.local-file-remove').first().click();await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.local-file-chip').length===1&&document.querySelector('.local-file-name')?.textContent==='My app');
 assert.deepEqual(f.sessions.get(A).localFiles,[file],'Removing a chip changes the next prompt, not an already bound session.');
 await sendMessage(page,'Edit this folder in place.');assert.deepEqual(f.messages[0].localFiles,[folder.id]);assert.deepEqual(f.sessions.get(A).localFiles,[folder]);
 await page.reload();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='My app');
 await page.locator('#new-chat').click();f.pick([other]);await page.locator('#local-files-toggle').click();await page.locator('#local-files-choose').click();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='other.js');
 await page.reload();await page.waitForFunction(()=>document.querySelector('.local-file-name')?.textContent==='other.js');assert.equal(f.messages.length,1);assert.deepEqual(f.errors,[]);
});
