import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,mkdir,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const item=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(item)runtime=path.join(root,'.vanta-runtime',item.name);}
const chrome=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&chrome&&(await stat(chrome).catch(()=>null))?.isFile());
test('rendered chat and team controls send pause/resume separately from cancel',{timeout:30000,skip:available?false:'Bundled Chromium required'},async t=>{
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
 const id='22222222-2222-4222-8222-222222222222',taskId='33333333-3333-4333-8333-333333333333';
 const session={id,title:'Control fixture',model:'qwen3:14b',messages:[]},writes=[];
 let stream,revision=0,control={state:'running',revision:0};
 let task={id:taskId,status:'running',type:'analysis',objective:'Analyze the fixture',model:session.model,steps:[],control};
 const send=event=>stream?.write(JSON.stringify(event)+'\n');
 const server=http.createServer(async(req,res)=>{
  try{
   const json=data=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(data));};
   if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:session.model,details:{family:'qwen3'}}],loaded:[]}});
   if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
   if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
   if(req.url==='/api/sessions')return json({sessions:[session]});
   if(req.url==='/api/sessions/'+id)return json({session});
   if(req.url==='/api/teams')return json({tasks:[task]});
   if(req.url==='/api/teams/'+taskId)return json({task});
   if(req.url==='/api/sessions/'+id+'/messages'){
    let raw='';for await(const bytes of req)raw+=bytes;
    session.messages.push({id:'prompt',role:'user',content:JSON.parse(raw).content});
    res.writeHead(200,{'content-type':'application/x-ndjson'});res.flushHeaders();stream=res;return;
   }
   if(req.method==='POST'&&/\/(pause|resume|cancel)$/.test(req.url)){
    writes.push(req.url);const action=req.url.split('/').at(-1);
    control={state:action==='pause'?'paused':action==='resume'?'running':'finished',revision:++revision,message:action==='pause'?'Paused at a checkpoint.':'Run control changed.'};task={...task,control};
    send({type:'run_control',control});send({type:'team',team:task});
    json({control,task});
    if(action==='cancel'){
     task.status='cancelled';const message={id:'answer',role:'assistant',content:'Response stopped.',responseState:'stopped',team:task};session.messages.push(message);
     send({type:'done',message,stopped:true,complete:false});stream.end();stream=null;
    }
    return;
   }
   if(req.url.startsWith('/api/'))return json({ok:true});
   const name=req.url==='/'?'index.html':req.url.slice(1);
   if(!/^[\w.-]+$/.test(name)){res.writeHead(404);return res.end();}
   const bytes=await readFile(path.join(root,'public',name)).catch(()=>null);if(!bytes){res.writeHead(404);return res.end();}
   res.setHeader('content-type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.svg')?'image/svg+xml':'text/html');res.end(bytes);
  }catch(error){res.writeHead(500);res.end(error.message);}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
 const browser=await chromium.launch({headless:true,executablePath:chrome});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(id=>localStorage.setItem('vanta.lastSession.v1',id),id);
 await page.goto('http://127.0.0.1:'+server.address().port);
 await page.locator('#message-input').fill('Analyze this fixture.');await page.locator('#send-button').click();
 await page.locator('#pause-button').waitFor();
 await page.locator('#pause-button').click();await page.waitForFunction(()=>document.querySelector('#run-control-status').textContent==='Paused');
 assert.equal(await page.locator('#pause-button').textContent(),'Resume');assert.equal(await page.locator('#stop-button').textContent(),'Cancel');
 assert.deepEqual(writes,['/api/sessions/'+id+'/pause']);
 if(process.env.VANTA_UI_EVIDENCE_DIR){await mkdir(process.env.VANTA_UI_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.VANTA_UI_EVIDENCE_DIR,'paused-chat.png')});}
 await page.locator('#pause-button').click();await page.waitForFunction(()=>document.querySelector('#pause-button').textContent==='Pause');
 await page.locator('.response-team-control').filter({hasText:/^Pause$/}).click();
 await page.waitForFunction(()=>document.querySelector('.response-team-status')?.textContent==='Paused');
 await page.locator('.response-team-open').click();await page.getByRole('button',{name:'Resume task',exact:true}).waitFor();
 await page.getByRole('button',{name:'Resume task',exact:true}).click();await page.getByRole('button',{name:'Pause task',exact:true}).waitFor();
 await page.locator('#teams-nav').click();
 await page.locator('#stop-button').click();await page.locator('#send-button').waitFor();
 assert.deepEqual(writes,['/api/sessions/'+id+'/pause','/api/sessions/'+id+'/resume','/api/teams/'+taskId+'/pause','/api/teams/'+taskId+'/resume','/api/sessions/'+id+'/cancel']);
 assert.equal(await page.locator('#pause-button').isVisible(),false);assert.equal(await page.locator('#stop-button').isVisible(),false);assert.deepEqual(errors,[]);
});
