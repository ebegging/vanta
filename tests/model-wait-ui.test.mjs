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
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium required',timeout:30000};
const sessionId='11111111-1111-4111-8111-111111111111';
const waitingText='No model network data for 900 seconds. Waiting for the local model; buffered tool generation or prompt processing can be silent. Computation progress is unverified. Stop remains available.';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Only the bundled dashboard and headless Chromium are real. These loopback
// streams never run a model, open a native window, or contact live Vanta.
async function fixture(t){
 const now=new Date().toISOString(),session={id:sessionId,title:'Model wait fixture',model:'qwen3.8:27b',createdAt:now,updatedAt:now,messages:[]};
 const requests=[],errors=[];let stream=null,sequence=0;
 const send=event=>{assert.ok(stream&&!stream.writableEnded,'The fixture response must still be open.');stream.write(JSON.stringify(event)+'\n');};
 function finish({state='completed',content='Finished after the buffered model output arrived.',error}={}){
  const message={id:'answer-'+(++sequence),role:'assistant',model:session.model,content,thinking:'',actions:[],responseState:state,responseDurationMs:1200,createdAt:new Date().toISOString(),...(error?{error,errorCode:'ECONNRESET'}:{})};
  session.messages.push(message);send({type:'done',message,complete:state==='completed',stopped:state==='stopped'});stream.end();stream=null;
 }
 const server=http.createServer(async(req,res)=>{
  try{
   const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
   if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:session.model,details:{family:'qwen35'}}],loaded:[]},capabilities:{}});
   if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
   if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
   if(req.url==='/api/speculative')return json({enabled:false,config:{}});
   if(req.url==='/api/teams')return json({tasks:[]});
   if(req.url==='/api/local-files')return json({items:[]});
   if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});
   if(req.url===`/api/sessions/${sessionId}`)return json({session});
   if(req.url===`/api/sessions/${sessionId}/messages`){
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push({url:req.url,body});
    session.messages.push({id:'user-'+sequence,role:'user',content:body.content});
    res.writeHead(200,{'content-type':'application/x-ndjson'});res.flushHeaders();stream=res;return;
   }
   if(req.url===`/api/sessions/${sessionId}/cancel`){requests.push({url:req.url});finish({state:'stopped',content:'Response cancelled.'});return json({stopped:true});}
   if(req.url?.startsWith('/api/'))return json({ok:true});
   const asset={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
   if(!asset){res.writeHead(404);return res.end();}
   res.setHeader('content-type',asset.endsWith('.js')?'text/javascript':asset.endsWith('.css')?'text/css':asset.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',asset)));
  }catch(error){if(!res.headersSent)res.writeHead(500);res.end(error.message);}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
 const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
 const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(id=>{localStorage.setItem('vanta.lastSession.v1',id);localStorage.setItem('vanta.settings.v1',JSON.stringify({model:'qwen3.8:27b',web:false,agent:true}));},sessionId);
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>document.querySelector('#composer-model')?.value==='qwen3.8:27b');
 async function start(){
  await page.locator('#message-input').fill('Continue the saved local task.');await page.locator('#send-button').click();
  const deadline=Date.now()+6000;while(!stream&&Date.now()<deadline)await delay(10);assert.ok(stream,'The pending response stream opened.');
  await page.locator('#stop-button').waitFor({state:'visible'});
 }
 async function waiting(idleMs=900000){
  const text=waitingText.replace('900 seconds',Math.floor(idleMs/1000)+' seconds');
  send({type:'model_waiting',waiting:{status:'waiting',idleMs,phase:'streaming',progressVerified:false,policy:'wait-until-stop',message:text}});
  send({type:'web_status',text});
  await page.waitForFunction(value=>document.querySelector('.message.assistant:last-child .web-progress')?.textContent===value,text);
 }
 return {page,requests,errors,session,send,finish,start,waiting};
}

test('silent model wait stays visible and honest while Stop remains usable',options,async t=>{
 const f=await fixture(t);await f.start();await f.waiting();
 const text=await f.page.locator('.message.assistant').last().textContent();
 assert.match(text,/No model network data for 900 seconds/);assert.match(text,/progress is unverified/);assert.match(text,/Stop remains available/);
 assert.equal(await f.page.locator('.response-error').count(),0);assert.equal(await f.page.locator('#stop-button').isEnabled(),true);
 assert.equal(f.session.messages.filter(message=>message.role==='assistant').length,0,'Waiting is not a completed assistant response.');
 await f.page.locator('#stop-button').click();await f.page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden===true);
 assert.equal(f.requests.filter(request=>request.url.endsWith('/cancel')).length,1);assert.equal(f.requests.filter(request=>request.url.endsWith('/messages')).length,1);
 assert.equal(f.session.messages.at(-1).responseState,'stopped');assert.equal(await f.page.locator('.response-error').count(),0);assert.deepEqual(f.errors,[]);
});

test('repeated wait notices and heartbeats cannot finish a response; actual output resumes and completes it',options,async t=>{
 const f=await fixture(t);await f.start();
 for(const idleMs of [900000,930000,960000]){
  await f.waiting(idleMs);f.send({type:'heartbeat',elapsedMs:idleMs});
  assert.equal(await f.page.locator('#stop-button').isVisible(),true);assert.equal(await f.page.locator('.response-error').count(),0);
  assert.equal(f.session.messages.filter(message=>message.role==='assistant').length,0);
 }
 f.send({type:'model_waiting',waiting:{status:'resumed',idleMs:0,progressVerified:false,message:'Model network data resumed.'}});
 f.send({type:'web_status',text:'Model network data resumed.'});f.send({type:'delta',content:'The real model output arrived.'});
 await f.page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .message-body')?.textContent.includes('The real model output arrived.'));
 assert.equal(await f.page.locator('#stop-button').isVisible(),true,'A text delta alone is not completion.');
 f.finish({content:'The real model output arrived. The request is complete.'});await f.page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden===true);
 assert.match(await f.page.locator('.message.assistant').last().textContent(),/The request is complete/);assert.equal(await f.page.locator('.response-error').count(),0);
 assert.equal(f.session.messages.at(-1).responseState,'completed');assert.equal(f.requests.filter(request=>request.url.endsWith('/messages')).length,1);assert.deepEqual(f.errors,[]);
});

test('a genuine backend failure after waiting still renders Response interrupted and its real error',options,async t=>{
 const f=await fixture(t);await f.start();await f.waiting();assert.equal(await f.page.locator('.response-error').count(),0);
 const error='The local model connection reset unexpectedly. (ECONNRESET)';
 f.send({type:'error',error});f.finish({state:'interrupted',content:'Response interrupted.',error});
 await f.page.waitForFunction(()=>document.querySelector('#stop-button')?.hidden===true);
 const panel=await f.page.locator('.message.assistant').last().locator('.response-error').textContent();
 assert.match(panel,/Response interrupted/);assert.match(panel,/ECONNRESET/);assert.equal(f.session.messages.at(-1).responseState,'interrupted');assert.deepEqual(f.errors,[]);
});
