import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='managed-browser-fixture-vision',OFFICIAL='https://dcc.godaddy.com/control/example.com/settings';
const LOGIN_SECRET='fixture-login-query-must-not-reach-chat',AUTH_SECRET='fixture-auth-query-must-not-reach-chat';
const call=(name,args={})=>({function:{name,arguments:args}}),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function within(promise,ms,message){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(typeof message==='function'?message():message)),ms);})]);}finally{clearTimeout(timer);}}
async function until(check,message){for(let n=0;n<300;n++){if(await check())return;await wait(20);}throw Error(message);}
async function bodyJson(req){let text='';for await(const bytes of req)text+=bytes;return JSON.parse(text||'{}');}

// Protocol-only stand-in for browser-worker.mjs. This script never imports
// Playwright, launches a browser, reads a user's profile or contacts a website.
const browserWorker=String.raw`import fs from 'node:fs/promises';import path from 'node:path';import {createInterface} from 'node:readline';import {deflateSync} from 'node:zlib';
const root=process.cwd();await fs.writeFile(path.join(root,'fake-browser-pid.json'),JSON.stringify({pid:process.pid}));
setInterval(async()=>{try{if(JSON.parse(await fs.readFile(path.join(root,'managed-state.json'),'utf8')).closeWindow===true)process.exit(0);}catch{}},100).unref();
let currentUrl=null,authenticated=false,counter=0;
const loginUrl='https://sso.godaddy.com/login?session=fixture-login-query-must-not-reach-chat#private',authUrl='https://dcc.godaddy.com/control/example.com/settings?session=fixture-auth-query-must-not-reach-chat#private';
const crc=data=>{let c=0xffffffff;for(const b of data){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
const chunk=(type,data)=>{const tag=Buffer.from(type),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);tail.writeUInt32BE(crc(Buffer.concat([tag,data])));return Buffer.concat([head,tag,data,tail]);};
const w=300,h=200,ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=6;const row=Buffer.alloc(1+w*4);for(let i=1;i<row.length;i+=4){row[i]=32;row[i+1]=64;row[i+2]=128;row[i+3]=255;}const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.concat(Array.from({length:h},()=>row)))),chunk('IEND',Buffer.alloc(0))]);
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 const {id,action}=JSON.parse(line);await fs.appendFile(path.join(root,'browser-actions.jsonl'),JSON.stringify({pid:process.pid,...action})+'\n');
 try{
  const state=JSON.parse(await fs.readFile(path.join(root,'managed-state.json'),'utf8'));
  if(state.missingVisible){process.stdout.write(JSON.stringify({id,ok:true,result:{success:false,recoverable:true,status:'needs_setup',opened:false,message:'A visible browser runtime is unavailable in this isolated fixture.',controls:[],steps:[],completedSteps:0}})+'\n');continue;}
  if(action.visible!==true)throw Error('Fixture expected the managed visible browser.');
  const expectedProfile=path.join(root,'.vanta-runtime','browser-profile');if(action.profileDir!==expectedProfile)throw Error('The managed profile must be fixed under the fixture home.');
  await fs.mkdir(expectedProfile,{recursive:true});await fs.writeFile(path.join(expectedProfile,'fixture-marker.txt'),'Owned test profile only. No cookies or browser profiles are copied.');
  const transitioned=state.authenticated===true&&!authenticated;authenticated=state.authenticated===true;
  if(!currentUrl||!action.preserveCurrentPage){await fs.appendFile(path.join(root,'browser-navigation.jsonl'),JSON.stringify({requested:action.url})+'\n');currentUrl=authenticated?authUrl:loginUrl;}
  else if(transitioned)currentUrl=authUrl;
  const pageIdentityHash=authenticated?'fixture-auth-page':'fixture-login-page';counter++;
  const controls=authenticated?[{id:'nameservers',ref:'managed-'+counter+'-nameservers',role:'button',name:'Nameservers',bounds:{left:20,top:20,width:120,height:40}}]:[];
  const requested=action.steps||[];let status='completed',success=true,steps=[],completedSteps=0,failedStep;
  if(!authenticated){status='needs_login';success=false;if(requested.length)failedStep={index:0,code:'needs_login',message:'The user must sign in directly; no proposed steps ran.'};}
  else if(requested.length&&action.previousSnapshot?.pageIdentityHash!==pageIdentityHash){status='needs_target';success=false;failedStep={index:0,code:'page_changed',message:'Manual authentication changed the page. Use a fresh snapshot/ref; no steps ran.'};}
  else for(const [index,step] of requested.entries()){
   const observed=action.previousSnapshot?.controls?.find(control=>control.ref===step.ref);
   if(step.kind!=='click'||!observed||observed.id!=='nameservers'){status='needs_target';success=false;failedStep={index,code:'stale_ref',message:'Use the current Nameservers control ref.'};break;}
   await fs.appendFile(path.join(root,'browser-effects.jsonl'),JSON.stringify({kind:step.kind,ref:step.ref,pageIdentityHash})+'\n');steps.push({index,kind:step.kind,status:'completed'});completedSteps++;
  }
  await fs.mkdir(path.dirname(action.output),{recursive:true});await fs.writeFile(action.output,png);
  const result={success,status,recoverable:!success,url:currentUrl,title:authenticated?'Fixture domain settings':'Fixture sign in',controls,steps,completedSteps,snapshotId:'snapshot-'+counter,documentId:authenticated?'fixture-auth-document':'fixture-login-document',pageIdentityHash,authCheckpoint:{required:!authenticated,kind:!authenticated?'login':null,message:!authenticated?'Sign in directly in the visible fixture window.':'No authentication form is currently observed.'},width:w,height:h,...(failedStep?{failedStep}:{})};
  process.stdout.write(JSON.stringify({id,ok:true,result})+'\n');
 }catch(error){process.stdout.write(JSON.stringify({id,ok:false,error:error.message})+'\n');}
}
`;
const desktopWorker='import json,sys\nr=json.load(sys.stdin)\nprint(json.dumps({"ok":True,"result":{"available":False,"reason":"No real desktop access in this protocol fixture."}}))\n';

async function fixture(t,{state={},inferenceSlots=1}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-managed-browser-'));
 for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
 for(const name of ['tools','public'])await cp(path.join(sourceRoot,name),path.join(root,name),{recursive:true});
 await writeFile(path.join(root,'tools/browser-worker.mjs'),browserWorker);await writeFile(path.join(root,'tools/desktop-worker.py'),desktopWorker);await writeFile(path.join(root,'managed-state.json'),JSON.stringify(state));
 const plans=new Map(),captured=[],modelErrors=[],unexpected=[],releases=[];
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities:['completion','tools','vision']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show')return res.end('{"capabilities":["completion","tools","vision"],"model_info":{"general.architecture":"fixture","fixture.context_length":32768}}');
  if(req.url!=='/api/chat'){unexpected.push(req.url);res.statusCode=500;return res.end('{"error":"Unexpected isolated model route"}');}
  const body=await bodyJson(req),lastUser=body.messages.findLastIndex(message=>message.role==='user'),prompt=body.messages[lastUser]?.content;
  const results=body.messages.slice(lastUser+1).filter(message=>message.role==='tool').map(message=>({name:message.tool_name,...JSON.parse(message.content)}));captured.push({body,prompt,results});
  try{const proposed=await plans.get(prompt)?.({body,results,prompt});res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:proposed?'Inspecting managed fixture evidence.':'Managed fixture evidence recorded; no real account task was performed.',...(proposed?{tool_calls:Array.isArray(proposed)?proposed:[proposed]}:{})},done:true,prompt_eval_count:12,eval_count:4,eval_duration:1000000})+'\n');}
  catch(error){modelErrors.push(error.stack||error.message);res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,VANTA_BROWSER_WORKER:path.join(root,'tools/browser-worker.mjs'),VANTA_DESKTOP_WORKER:path.join(root,'tools/desktop-worker.py'),PORT:new URL(base).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:'',VANTA_HEARTBEAT_MS:'50',VANTA_INFERENCE_SLOTS:String(inferenceSlots)};
 for(const key of Object.keys(env))if(/^(?:VANTA_CLOUDFLARE|VANTA_OPENAI|CLOUDFLARE|CF_)/i.test(key))delete env[key];
 const child=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});const closed=new Promise(resolve=>child.once('close',resolve));let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 async function api(route,body,{method=body===undefined?'GET':'POST',headers={},timeoutMs=30000}={}){const response=await fetch(base+route,{method,headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,text,data};}
 await until(async()=>{if(child.exitCode!==null||child.signalCode!==null)throw Error(logs);try{return (await api('/api/instance')).status===200;}catch{return false;}},'Managed fixture failed to start: '+logs);
 t.after(async()=>{
  for(const release of releases)release();
  try{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await within(closed,10000,()=> 'Managed fixture process did not close: '+logs);}
  finally{model.closeAllConnections();await new Promise(resolve=>model.close(resolve));}
  const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-managed-browser-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 });
 async function create(){const response=await api('/api/sessions',{model:MODEL});assert.equal(response.status,201,response.text);return response.data.session.id;}
 async function chat(prompt,options={},id=null){id??=await create();const response=await api('/api/sessions/'+id+'/messages',{content:prompt,model:MODEL,agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',performance_mode:'auto',systemInstructions:'Use a single agent for this request.',...options},{timeoutMs:45000});assert.equal(response.status,200,response.text);assert.deepEqual(modelErrors,[],'A fixture assertion failed in model transport.');const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,response.text);const saved=(await api('/api/sessions/'+id)).data.session.messages.at(-1);return {id,response,saved,results:captured.filter(item=>item.prompt===prompt).at(-1)?.results||[]};}
 async function lines(name){return (await readFile(path.join(root,name),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;})).trim().split('\n').filter(Boolean).map(JSON.parse);}
 function gate(){let resolve;const promise=new Promise(done=>resolve=done);releases.push(resolve);return {promise,resolve};}
 return {root,base,api,create,chat,captured,plans,unexpected,gate,state:value=>writeFile(path.join(root,'managed-state.json'),JSON.stringify(value)),actions:()=>lines('browser-actions.jsonl'),effects:()=>lines('browser-effects.jsonl'),navigations:()=>lines('browser-navigation.jsonl')};
}

test('managed connect uses only its fixed visible profile, reports manual login honestly and protects the handoff from updates',async t=>{
 const f=await fixture(t),prompt='Connect the visible fixture browser.';
 f.plans.set(prompt,({body,results})=>{
  if(!results.length)return call('browser_connect',{url:OFFICIAL});
  const value=results[0];assert.equal(value.status,'needs_login');assert.equal(value.browserMode,'managed');assert.equal(value.visible,true);assert.equal(value.profilePersistent,true);assert.equal(value.opened,true);assert.equal(value.loginVerified,false);assert.equal(value.authCheckpoint.required,true);assert.equal(value.completedSteps,0);assert.equal(value.url,'https://sso.godaddy.com/login');assert.deepEqual(value.controls,[]);assert.ok(body.messages.some(message=>message.images?.length));assert.equal(JSON.stringify(body).includes(LOGIN_SECRET),false);
 });
 const result=await f.chat(prompt),actions=await f.actions();assert.equal(actions.length,1);assert.equal(actions[0].visible,true);assert.equal(actions[0].profileDir,path.join(f.root,'.vanta-runtime','browser-profile'));assert.equal(actions[0].preserveCurrentPage,false);assert.deepEqual(actions[0].steps,[]);assert.deepEqual(await f.effects(),[]);
 assert.ok(result.saved.actions.some(action=>action.tool==='browser_connect'&&action.status==='needs_login'&&action.opened===true&&action.loginVerified===false));assert.equal(JSON.stringify(result.saved).includes(LOGIN_SECRET),false);
 const image=f.captured.find(item=>item.body.messages.some(message=>message.images?.length)).body.messages.flatMap(message=>message.images||[])[0];assert.equal(Buffer.from(image,'base64').readUInt32BE(16),300);assert.equal(JSON.stringify(result.saved).includes(image),false);
 for(const [nextPrompt,id,tool] of [['Do not redirect a partial managed login fixture.',result.id,call('browser_connect',{url:'https://dcc.godaddy.com/another-domain'})],['Do not navigate a pending managed login fixture.',result.id,call('browser_automate',{url:'https://dcc.godaddy.com/another-domain',browserSessionId:result.results[0].browserSessionId,steps:[]})],['Do not steal a partial managed login fixture.',null,call('browser_connect',{url:OFFICIAL})]]){
  f.plans.set(nextPrompt,({results})=>!results.length?tool:undefined);const held=await f.chat(nextPrompt,{},id);assert.equal(held.results[0].success,false);assert.equal(held.results[0].status,'needs_login');assert.equal((await f.actions()).length,1,'A login handoff must not navigate or change owner.');
 }
 const busy=(await f.api('/api/instance')).data.busy;assert.equal(busy.visibleBrowsers,1);assert.equal(busy.browserHandoffs,1);
 const identity=JSON.parse(await readFile(path.join(f.root,'.vanta-runtime/instance.json'),'utf8'));
 const denied=await f.api('/api/instance/shutdown',{reason:'approved-update'},{headers:{authorization:'Bearer '+identity.controlToken}});assert.equal(denied.status,409);assert.equal(denied.data.busy.visibleBrowsers,1);assert.equal(denied.data.busy.browserHandoffs,1);
 assert.equal((await f.api('/api/sessions/'+result.id,undefined,{method:'DELETE'})).status,200);await until(async()=> (await f.api('/api/instance')).data.busy.visibleBrowsers===0,'Closing the owner chat did not release its managed worker');
 const after=(await f.api('/api/instance')).data.busy;assert.equal(after.visibleBrowsers,0);assert.equal(after.browserHandoffs,0);assert.equal(f.unexpected.length,0);
});

test('manual authentication resumes the actual managed page with a fresh ref/hash and never replays queued login actions',async t=>{
 const f=await fixture(t),connect='Open a managed login fixture.',blocked='Inspect the fixture login checkpoint.',resume='Resume the manually authenticated fixture and click its Nameservers control.';
 f.plans.set(connect,({results})=>!results.length?call('browser_connect',{url:OFFICIAL}):undefined);
 const first=await f.chat(connect),sessionId=first.results[0].browserSessionId;
 f.plans.set(blocked,({results})=>!results.length?call('browser_automate',{browserSessionId:sessionId,steps:[{kind:'click',ref:'never-authorized-login-ref'}]}):undefined);
 const waiting=await f.chat(blocked,{},first.id);assert.equal(waiting.results[0].status,'needs_login');assert.equal(waiting.results[0].completedSteps,0);assert.deepEqual(await f.effects(),[]);
 await f.state({authenticated:true});
 f.plans.set(resume,({body,results})=>{
  if(!results.length)return call('browser_automate',{browserSessionId:sessionId,steps:[{kind:'click',ref:'never-authorized-login-ref'}]});
  if(results.length===1){const fresh=results[0];assert.equal(fresh.status,'needs_target');assert.equal(fresh.completedSteps,0);assert.equal(fresh.pageIdentityHash,'fixture-auth-page');assert.equal(fresh.url,OFFICIAL);assert.equal(fresh.authCheckpoint.required,false);assert.equal(fresh.loginVerified,false);assert.ok(body.messages.some(message=>message.images?.length));return call('browser_automate',{browserSessionId:fresh.browserSessionId,steps:[{kind:'click',ref:fresh.controls.find(control=>control.id==='nameservers').ref}]});}
 });
 const resumed=await f.chat(resume,{},first.id);assert.equal(resumed.results[1].success,true);assert.equal(resumed.results[1].completedSteps,1);assert.equal(resumed.results[1].browserSessionId,sessionId);assert.equal(resumed.results[1].url,OFFICIAL);assert.equal(JSON.stringify(resumed.saved).includes(AUTH_SECRET),false);assert.equal(JSON.stringify(resumed.saved).includes(LOGIN_SECRET),false);
 const actions=await f.actions();assert.ok(actions.slice(1).every(action=>action.preserveCurrentPage===true));assert.equal(actions.at(-1).previousSnapshot.pageIdentityHash,'fixture-auth-page');assert.equal(actions.at(-1).visible,true);assert.ok(actions.every(action=>action.profileDir===path.join(f.root,'.vanta-runtime','browser-profile')));assert.equal((await f.navigations()).length,1);
 const effects=await f.effects();assert.equal(effects.length,1);assert.equal(effects[0].kind,'click');assert.equal(effects[0].pageIdentityHash,'fixture-auth-page');assert.notEqual(effects[0].ref,'never-authorized-login-ref');
 const busy=(await f.api('/api/instance')).data.busy;assert.equal(busy.visibleBrowsers,1);assert.equal(busy.browserHandoffs,0);
 const identity=JSON.parse(await readFile(path.join(f.root,'.vanta-runtime/instance.json'),'utf8'));const denied=await f.api('/api/instance/shutdown',{reason:'approved-update'},{headers:{authorization:'Bearer '+identity.controlToken}});assert.equal(denied.status,409);assert.equal(denied.data.busy.visibleBrowsers,1);
 await f.state({authenticated:true,closeWindow:true});await until(async()=> (await f.api('/api/instance')).data.busy.visibleBrowsers===0,'Closing the owned fake browser process did not release its lease');assert.equal((await f.api('/api/instance')).data.busy.browserHandoffs,0);
});

test('Computer and Agent permissions deny even invented managed-connect calls without starting a worker',async t=>{
 for(const options of [{computer:false},{agent:false}]){
  const f=await fixture(t),prompt='Connect a permission-boundary fixture.';
  f.plans.set(prompt,({body,results})=>{assert.equal(body.tools?.some(tool=>tool.function.name==='browser_connect')||false,false);assert.equal(body.messages.some(message=>message.images?.length),false);return !results.length?call('browser_connect',{url:OFFICIAL}):undefined;});
  const result=await f.chat(prompt,options);assert.equal(result.saved.actions.some(action=>action.tool==='browser_connect'&&action.opened===true),false);assert.deepEqual(await f.actions(),[]);assert.deepEqual(await f.effects(),[]);assert.equal((await f.api('/api/instance')).data.busy.visibleBrowsers,0);
 }
});

test('an idle managed browser can be explicitly adopted by a new chat while the prior owner loses its old refs',async t=>{
 const f=await fixture(t,{state:{authenticated:true}}),firstPrompt='Connect a first managed ownership fixture.',secondPrompt='Adopt the idle managed fixture.',stalePrompt='Try a prior managed browser control fixture.';
 f.plans.set(firstPrompt,({results})=>!results.length?call('browser_connect',{url:OFFICIAL}):undefined);
 const first=await f.chat(firstPrompt),old=first.results[0],oldRef=old.controls[0].ref;
 f.plans.set(secondPrompt,({results})=>!results.length?call('browser_connect'):undefined);
 const second=await f.chat(secondPrompt),adopted=second.results[0];assert.equal(adopted.browserMode,'managed');assert.equal(adopted.opened,true);assert.notEqual(adopted.controls[0].ref,oldRef);
 const before=await f.actions();assert.equal(before.length,2);assert.equal(before[1].previousSnapshot,null);assert.equal(before[0].pid,before[1].pid);assert.equal(before[1].preserveCurrentPage,true);
 f.plans.set(stalePrompt,({results})=>!results.length?call('browser_automate',{browserSessionId:old.browserSessionId,steps:[{kind:'click',ref:oldRef}]}):undefined);
 const rejected=await f.chat(stalePrompt,{},first.id);assert.equal(rejected.results[0].success,false);assert.equal(rejected.results[0].status,'needs_target');assert.match(rejected.results[0].message,/different chat|closed|fresh observation/i);assert.equal((await f.actions()).length,before.length);assert.deepEqual(await f.effects(),[]);
});

test('another chat cannot adopt the managed browser while its owner is still processing a response',async t=>{
 // Two mock inference slots let the second chat actually reach the ownership
 // boundary while the first model request is held. Production defaults stay 1.
 const f=await fixture(t,{state:{authenticated:true},inferenceSlots:2}),firstPrompt='Hold the active managed ownership fixture.',secondPrompt='Attempt to adopt an active managed fixture.',gate=f.gate();let awaitingModel=false;
 f.plans.set(firstPrompt,async({results})=>{if(!results.length)return call('browser_connect',{url:OFFICIAL});awaitingModel=true;await gate.promise;});
 const first=f.chat(firstPrompt);await until(()=>awaitingModel,'The owner did not reach its held model turn');const before=(await f.actions()).length;
 try{f.plans.set(secondPrompt,({results})=>!results.length?call('browser_connect'):undefined);const blocked=await f.chat(secondPrompt);assert.equal(blocked.results[0].success,false);assert.equal(blocked.results[0].status,'needs_target');assert.match(blocked.results[0].message,/another active chat|in use/i);assert.equal((await f.actions()).length,before);assert.deepEqual(await f.effects(),[]);}finally{gate.resolve();}
 assert.equal((await first).saved.responseState,'completed');
});

test('an unavailable visible runtime reports needs-setup without an opened browser or nonexistent screenshot',async t=>{
 const f=await fixture(t,{state:{missingVisible:true}}),prompt='Connect an unavailable managed runtime fixture.';
 f.plans.set(prompt,({body,results})=>{if(!results.length)return call('browser_connect',{url:OFFICIAL});assert.equal(results[0].status,'needs_setup');assert.equal(results[0].opened,false);assert.equal(results[0].loginVerified,false);assert.equal(results[0].screenshotUrl,undefined);assert.equal(body.messages.some(message=>message.images?.length),false);});
 const result=await f.chat(prompt);assert.ok(result.saved.actions.some(action=>action.tool==='browser_connect'&&action.status==='needs_setup'&&action.opened===false));assert.deepEqual(await f.effects(),[]);await until(async()=> (await f.api('/api/instance')).data.busy.visibleBrowsers===0,'Unavailable managed runtime did not release its worker');
});
