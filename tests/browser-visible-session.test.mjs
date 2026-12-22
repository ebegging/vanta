import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat,symlink} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url))),worker=path.join(source,'tools/browser-worker.mjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=';

// This dependency implements a tiny browser protocol in memory. Chromium and
// every browser window, website, cookie store and input event are mocked.
const playwrightMock=String.raw`
const fs=require('node:fs'),path=require('node:path');
const scenario=()=>JSON.parse(fs.readFileSync(process.env.FIXTURE_SCENARIO,'utf8'));
const log=(event,detail={})=>fs.appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify({event,...detail})+'\n');
const descriptors=new Map();let current='about:blank',closed=false,routing,context,callbacks={},humanResponse=null,screenshotCount=0;
function controls(){return (scenario().controls||[{id:'dns',tag:'button',text:'DNS Settings',type:'',role:'button',selector:'#dns',disabled:false,readonly:false}]).map(c=>{const {value,...safe}=c;return {...safe,ref:descriptors.get(c.id)||null};});}
class Handle{
 constructor(meta){this.meta=meta;}
 async evaluate(fn,arg){if(fn.name==='describeControl')return {...this.meta,ref:descriptors.get(this.meta.id)||null};if(typeof arg==='string'){descriptors.set(this.meta.id,arg);return;}throw Error('Unexpected fake element evaluation');}
 async dispose(){}async isVisible(){return true;}async click(){log('click',{id:this.meta.id});if(scenario().authAfterClick){const s=scenario();s.authFields=[{type:'password'}];fs.writeFileSync(process.env.FIXTURE_SCENARIO,JSON.stringify(s));}}
 async fill(value){log('fill',{id:this.meta.id,value});}async focus(){log('focus',{id:this.meta.id});}async press(key){log('press',{id:this.meta.id,key});}
}
class Locator{
 constructor(selector,index=null){this.selector=selector;this.index=index;}
 isAuth(){return this.selector.includes('one-time-code');}
 isEmail(){return this.selector.includes('input[type="email"]');}
 async count(){if(this.isAuth())return (scenario().authFields||[]).length;if(this.isEmail())return (scenario().emailFields||[]).length;return (await this.elementHandles()).length;}
 nth(index){return new Locator(this.selector,index);}
 async isVisible(){return this.isAuth()?(scenario().authFields||[])[this.index]?.visible!==false:this.isEmail()?(scenario().emailFields||[])[this.index]?.visible!==false:true;}
 async elementHandles(){let list=controls();if(this.selector.startsWith('[data-vanta-control-ref=')){const ref=this.selector.slice(this.selector.indexOf('=')+1,-1);list=list.filter(c=>c.ref===JSON.parse(ref));}else if(this.selector.startsWith('#'))list=list.filter(c=>c.id===this.selector.slice(1));return list.map(c=>new Handle(c));}
 async innerText(){log('readBody');if((scenario().authFields||[]).length)throw Error('Authentication body must not be read');return scenario().body||'Domain settings fixture';}
}
const frame={parentFrame:()=>null};
const page={isClosed:()=>closed,url:()=>scenario().userURL||current,frames:()=>[page],mainFrame:()=>frame,setDefaultTimeout(){},on(name,fn){callbacks[name]=fn;},locator:s=>new Locator(s),getByRole:(role,opts)=>new Locator('#'+(controls().find(c=>c.role===role&&c.text===opts.name)?.id||'missing')),getByText:text=>new Locator('#'+(controls().find(c=>c.text===text)?.id||'missing')),getByLabel:label=>new Locator('#'+(controls().find(c=>c.label===label)?.id||'missing')),
 async route(_pattern,fn){routing=fn;log('pageRoute');},
 async goto(url){const target=scenario().redirectTo||url;let allowed=true;if(routing)await routing({request:()=>({url:()=>target,resourceType:()=> 'document',isNavigationRequest:()=>true,frame:()=>frame}),continue:async()=>{log('routeContinue',{target});},abort:async()=>{allowed=false;log('routeAbort',{target});}});if(!allowed)throw Error('Fixture navigation was blocked');current=target;log('goto',{url});const response={status:()=>scenario().documentStatus||200,url:()=>target,request:()=>({isNavigationRequest:()=>true,frame:()=>frame})};callbacks.response?.(response);callbacks.framenavigated?.(frame);return response;},
 async waitForTimeout(){const s=scenario(),target=s.userURL||current,marker=target+':'+s.humanDocumentStatus;if(Number.isInteger(s.humanDocumentStatus)&&humanResponse!==marker){humanResponse=marker;log('humanDocumentResponse',{httpStatus:s.humanDocumentStatus});const response={status:()=>s.humanDocumentStatus,url:()=>target,request:()=>({isNavigationRequest:()=>true,frame:()=>frame})};callbacks.response?.(response);callbacks.framenavigated?.(frame);}},async bringToFront(){log('bringToFront');},async title(){return 'Managed browser fixture';},
 async screenshot(options){const s=scenario(),outcome=s.screenshotOutcomes?.[screenshotCount++]||'success';log('screenshot',{masked:options.mask?.length||0,animations:options.animations,timeout:options.timeout,attempt:screenshotCount,outcome});if(outcome==='timeout'){const error=Error('page.screenshot: Timeout '+options.timeout+'ms exceeded.');error.name='TimeoutError';throw error;}if(outcome==='error')throw Object.assign(Error('Fixture screenshot output write failed'),{code:'EACCES'});const image=Buffer.from(process.env.FIXTURE_PNG,'base64');if(options.path)fs.writeFileSync(options.path,image);if(s.humanCloseAfterSnapshot)setTimeout(()=>context.close(),70);return image;},keyboard:{press:async key=>log('keyboard',{key})}};
function browser(){return {isConnected:()=>!closed,close:async()=>context.close(),newContext:async options=>{log('newContext',{options});return context;}};}
function makeContext(){closed=false;context={pages:()=>[page],newPage:async()=>page,browser:()=>browser(),on(name,fn){if(name==='close')context.closeListener=fn;},async route(_pattern,fn){routing=fn;log('contextRoute');},async close(){if(closed)return;closed=true;log('close');context.closeListener?.();},cookies(){throw Error('Cookie export forbidden');},storageState(){throw Error('Storage export forbidden');},addCookies(){throw Error('Cookie injection forbidden');}};return context;}
module.exports.chromium={launch:async options=>{log('launch',{options});makeContext();return browser();},launchPersistentContext:async(profile,options)=>{log('launchPersistentContext',{profile,options});if(scenario().launchError)throw Error(scenario().launchError);const filename=path.join(profile,'fixture-browser-state.json');const count=fs.existsSync(filename)?JSON.parse(fs.readFileSync(filename)).count:0;fs.writeFileSync(filename,JSON.stringify({count:count+1}));return makeContext();}};
`;

async function fixture(t,{scenario={},missingExecutable=false,headlessExecutable=false}={}){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-visible-browser-mock-')),home=path.join(root,'home'),runtime=path.join(root,'runtime'),trace=path.join(root,'trace.jsonl'),scenarioFile=path.join(root,'scenario.json');
  await Promise.all([mkdir(home),mkdir(path.join(runtime,'node_modules'),{recursive:true})]);
  await writeFile(scenarioFile,JSON.stringify(scenario));await writeFile(path.join(runtime,'package.json'),'{}');
  for(const [name,content] of [['playwright',playwrightMock],['@mozilla/readability','module.exports={Readability:class{}}'],['jsdom','module.exports={JSDOM:class{}}'],['turndown','module.exports=class{}']]){const folder=path.join(runtime,'node_modules',name);await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'package.json'),JSON.stringify({main:'index.cjs'}));await writeFile(path.join(folder,'index.cjs'),content);}
  const executable=path.join(root,headlessExecutable?'headless_shell.exe':'brave.exe');if(!missingExecutable)await writeFile(executable,'This is not an executable. Playwright is mocked.');
  const wrapper=path.join(root,'worker.mjs');await writeFile(wrapper,"import dns from 'node:dns/promises';import {syncBuiltinESMExports} from 'node:module';dns.lookup=async()=>[{address:'93.184.216.34',family:4}];syncBuiltinESMExports();await import("+JSON.stringify(pathToFileURL(worker).href)+");");
  let child,exited,output='',stderr='';const pending=new Map();
  function start(){output='';child=spawn(process.execPath,[wrapper,'--session'],{cwd:home,windowsHide:true,env:{...process.env,VANTA_HOME:home,VANTA_RUNTIME_ROOT:runtime,VANTA_VISIBLE_BROWSER_EXECUTABLE:executable,VANTA_CHROMIUM_EXECUTABLE:executable,FIXTURE_SCENARIO:scenarioFile,FIXTURE_TRACE:trace,FIXTURE_PNG:PNG},stdio:['pipe','pipe','pipe']});exited=new Promise(resolve=>child.once('close',resolve));child.stderr.on('data',d=>stderr+=d);child.stdout.on('data',d=>{output+=d;for(;;){const newline=output.indexOf('\n');if(newline<0)break;const line=output.slice(0,newline);output=output.slice(newline+1);if(!line.trim())continue;const reply=JSON.parse(line),entry=pending.get(reply.id);if(entry){pending.delete(reply.id);clearTimeout(entry.timer);entry.resolve(reply);}}});child.on('close',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Mock worker closed: '+stderr));}pending.clear();});}
  async function stop(){if(child.exitCode===null&&child.signalCode===null)child.stdin.end();await Promise.race([exited,delay(3000)]);if(child.exitCode===null&&child.signalCode===null){child.kill();await exited;}}
  start();t.after(async()=>{await stop();const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-visible-browser-mock-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  async function call(extra={}){const id=randomUUID();return await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject,timer:setTimeout(()=>{pending.delete(id);reject(Error('Mock browser RPC timed out: '+stderr));},5000)});child.stdin.write(JSON.stringify({id,action:{kind:'interactive',visible:true,url:'https://dcc.godaddy.com/control/portfolio/domain/example.com',profileDir:path.join(home,'.vanta-runtime/browser-profile'),output:path.join(root,'snapshot.png'),settleMs:0,steps:[],...extra}})+'\n');});}
  async function update(next){await writeFile(scenarioFile,JSON.stringify(next));}
  async function events(){return (await readFile(trace,'utf8').catch(()=>'' )).trim().split('\n').filter(Boolean).map(JSON.parse);}
  return {root,home,profile:path.join(home,'.vanta-runtime/browser-profile'),call,update,events,stop,restart:async()=>{await stop();start();},closed:()=>exited,child:()=>child};
}

test('visible account sessions use only the fixed persistent Vanta profile and a visible installed browser',async t=>{
 const f=await fixture(t),reply=await f.call();assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.visible,true);assert.equal(reply.result.browserMode,'managed');assert.equal(reply.result.profilePersistent,true);assert.equal(reply.result.loginVerified,false);
 const events=await f.events(),launch=events.find(e=>e.event==='launchPersistentContext');assert.equal(launch.profile,f.profile);assert.equal(launch.options.headless,false);assert.equal(launch.options.acceptDownloads,false);assert.equal(launch.options.serviceWorkers,'block');assert.equal(events.some(e=>e.event==='newContext'||e.event==='launch'),false);
 assert.equal(reply.result.urlVerified,true);assert.equal(reply.result.urlSource,'playwright-page');assert.equal(reply.result.observedHostname,'dcc.godaddy.com');
 await f.call({preserveCurrentPage:true});assert.equal((await f.events()).filter(e=>e.event==='launchPersistentContext').length,1);assert.equal((await f.events()).filter(e=>e.event==='goto').length,1);
});

test('missing or headless-only visible executables report real setup requirements without launching',async t=>{
 for(const options of [{missingExecutable:true},{headlessExecutable:true}]){const f=await fixture(t,options),reply=await f.call();assert.equal(reply.ok,false);assert.equal(reply.status,'needs_setup');assert.equal(reply.recoverable,true);assert.match(reply.error,/headless_shell|visible.*unavailable/i);assert.equal((await f.events()).length,0);}
});

test('profile paths cannot select personal browser data or a linked directory',async t=>{
 const f=await fixture(t);const outside=path.join(f.root,'personal-profile');await mkdir(outside);
 const rejected=await f.call({profileDir:outside});assert.equal(rejected.ok,false);assert.match(rejected.error,/fixed browser-profile/);assert.equal((await f.events()).length,0);
 await mkdir(path.join(f.home,'.vanta-runtime'));await symlink(outside,f.profile,process.platform==='win32'?'junction':'dir');
 const linked=await f.call();assert.equal(linked.ok,false);assert.match(linked.error,/link or non-directory/);assert.equal((await f.events()).length,0);
});

test('manual login checkpoints prevent input and mask credentials without reading field values',async t=>{
 const f=await fixture(t,{scenario:{authFields:[{type:'password'}],body:'A private authentication value must not be read',controls:[{id:'password',tag:'input',type:'password',value:'secret-password',role:'textbox'},{id:'continue',tag:'button',type:'',text:'Sign in',role:'button'}]}});
 const reply=await f.call({steps:[{kind:'fill',selector:'#password',value:'must-not-type'}]});assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.status,'needs_login');assert.equal(reply.result.success,false);assert.equal(reply.result.authCheckpoint.required,true);assert.equal(reply.result.steps.length,0);assert.equal(reply.result.loginVerified,false);assert.equal(reply.result.controls.some(c=>c.id==='password'),false);
 const events=await f.events();assert.equal(events.some(e=>['click','fill','keyboard','readBody'].includes(e.event)),false);assert.ok(events.find(e=>e.event==='screenshot').masked>0);assert.equal(JSON.stringify(reply).includes('secret-password'),false);
});

test('human login navigation resumes the same page and profile without replay or raw URL secrets',async t=>{
 const f=await fixture(t,{scenario:{authFields:[{type:'password'}]}}),first=await f.call();assert.equal(first.result.status,'needs_login');
 const actual='https://dcc.godaddy.com/control/portfolio/domain/example.com/settings?session=private-session#private-fragment';await f.update({userURL:actual});
 const next=await f.call({preserveCurrentPage:true});assert.equal(next.ok,true,next.error);assert.equal(next.result.status,'completed');assert.equal(next.result.authResolved,true);assert.equal(next.result.loginVerified,false);assert.equal(next.result.url,actual.split('?')[0]);assert.equal(next.result.pageIdentityHash,createHash('sha256').update(actual).digest('hex'));assert.equal(JSON.stringify(next).includes('private-session'),false);assert.equal((await f.events()).filter(e=>e.event==='goto').length,1);
 const clicked=await f.call({preserveCurrentPage:true,previousSnapshot:{...next.result},steps:[{kind:'click',ref:next.result.controls[0].ref}]});assert.equal(clicked.result.success,true,JSON.stringify(clicked));assert.equal((await f.events()).filter(e=>e.event==='click').length,1);
});

test('visible document HTTP errors retain the page and actual failure without running automation or treating absent login fields as success',async t=>{
 for(const httpStatus of [403,429]){
  const f=await fixture(t,{scenario:{documentStatus:httpStatus}}),first=await f.call({steps:[{kind:'click',selector:'#dns'}]});
  assert.equal(first.ok,true,first.error);assert.equal(first.result.status,'blocked');assert.equal(first.result.success,false);assert.equal(first.result.httpStatus,httpStatus);assert.match(first.result.error,new RegExp('HTTP '+httpStatus));assert.deepEqual(first.result.steps,[]);assert.equal(first.result.loginVerified,false);assert.equal(first.result.authCheckpoint.required,false);assert.ok(first.result.screenshot);
  const again=await f.call({preserveCurrentPage:true,steps:[{kind:'press',key:'Enter'}]});assert.equal(again.result.status,'blocked');assert.equal(again.result.httpStatus,httpStatus);assert.equal((await f.events()).filter(e=>e.event==='goto').length,1);assert.equal((await f.events()).some(e=>['click','fill','keyboard'].includes(e.event)),false);
 }
 const isolated=await fixture(t,{scenario:{documentStatus:403}}),headless=await isolated.call({visible:false,profileDir:undefined});assert.equal(headless.ok,false);assert.match(headless.error,/HTTP 403/);
});

test('a human-resolved observed 200 document clears the HTTP block and resumes the actual page without reloading the failed URL',async t=>{
 const f=await fixture(t,{scenario:{documentStatus:403}}),blocked=await f.call();assert.equal(blocked.result.httpStatus,403);
 const actual='https://dcc.godaddy.com/control/portfolio/domain/example.com/settings?session=private-after-manual-action';
 await f.update({userURL:actual,body:'An apparent settings page is not HTTP success evidence'});
 const unverified=await f.call({preserveCurrentPage:true,steps:[{kind:'click',selector:'#dns'}]});assert.equal(unverified.result.status,'blocked');assert.equal(unverified.result.httpResponseAppliesToCurrentURL,false);assert.equal((await f.events()).some(e=>e.event==='click'),false);
 await f.update({userURL:actual,humanDocumentStatus:200});
 const resolved=await f.call({preserveCurrentPage:true});assert.equal(resolved.ok,true,resolved.error);assert.equal(resolved.result.status,'completed');assert.equal(resolved.result.success,true);assert.equal(resolved.result.url,actual.split('?')[0]);assert.equal(resolved.result.loginVerified,false);assert.equal((await f.events()).filter(e=>e.event==='goto').length,1);assert.equal((await f.events()).filter(e=>e.event==='humanDocumentResponse').length,1);
 const clicked=await f.call({preserveCurrentPage:true,previousSnapshot:resolved.result,steps:[{kind:'click',ref:resolved.result.controls[0].ref}]});assert.equal(clicked.result.success,true,JSON.stringify(clicked));assert.equal((await f.events()).filter(e=>e.event==='click').length,1);assert.equal(JSON.stringify(clicked).includes('private-after-manual-action'),false);
});

test('managed refs bind the full engine URL even when public URLs redact a changed query',async t=>{
 const f=await fixture(t),first=await f.call();await f.update({userURL:first.result.url+'?session=changed-private-session'});
 const next=await f.call({preserveCurrentPage:true,previousSnapshot:first.result,steps:[{kind:'click',ref:first.result.controls[0].ref}]});assert.equal(next.result.status,'needs_target');assert.equal(next.result.failedStep.code,'stale_target');assert.equal((await f.events()).some(e=>e.event==='click'),false);assert.equal(JSON.stringify(next).includes('changed-private-session'),false);
});

test('legitimate GoDaddy SSO redirects stay in the visible account family while unrelated origins are blocked',async t=>{
 const allowed=await fixture(t,{scenario:{redirectTo:'https://sso.godaddy.com/login'}}),ok=await allowed.call();assert.equal(ok.ok,true,ok.error);assert.equal(ok.result.observedHostname,'sso.godaddy.com');assert.ok((await allowed.events()).some(e=>e.event==='routeContinue'));
 const denied=await fixture(t,{scenario:{redirectTo:'https://unrelated.example.com/login'}}),no=await denied.call();assert.equal(no.ok,false);assert.match(no.error,/blocked/);assert.equal((await denied.events()).some(e=>e.event==='readBody'),false);assert.ok((await denied.events()).some(e=>e.event==='routeAbort'));
});

test('a login checkpoint after a completed click preserves that completion and never runs the remaining steps',async t=>{
 const f=await fixture(t,{scenario:{authAfterClick:true}}),reply=await f.call({steps:[{kind:'click',selector:'#dns'},{kind:'press',key:'Enter'}]});assert.equal(reply.result.status,'needs_login');assert.equal(reply.result.steps.length,1);assert.equal(reply.result.steps[0].status,'completed');assert.equal((await f.events()).filter(e=>e.event==='click').length,1);assert.equal((await f.events()).some(e=>e.event==='keyboard'),false);
});

test('persistent profile survives worker restart without exporting cookies or storage',async t=>{
 const f=await fixture(t);await f.call();await f.restart();await f.call();assert.equal(JSON.parse(await readFile(path.join(f.profile,'fixture-browser-state.json'),'utf8')).count,2);assert.equal((await f.events()).filter(e=>e.event==='launchPersistentContext').length,2);
});

test('human closure of the managed context exits its worker and releases the profile lease',async t=>{
 const f=await fixture(t,{scenario:{humanCloseAfterSnapshot:true}});await f.call();await Promise.race([f.closed(),delay(1500)]);assert.notEqual(f.child().exitCode,null);assert.ok((await f.events()).some(e=>e.event==='close'));
});

test('legacy isolated headless interaction does not acquire or inspect the managed profile',async t=>{
 const f=await fixture(t),reply=await f.call({visible:false,profileDir:undefined});assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.visible,undefined);const events=await f.events();assert.equal(events.find(e=>e.event==='launch').options.headless,true);assert.ok(events.some(e=>e.event==='newContext'));assert.equal(events.some(e=>e.event==='launchPersistentContext'),false);assert.equal(await lstat(f.profile).then(()=>true,()=>false),false);
});

function assertMissingScreenshot(result){
 assert.equal(result.screenshotCaptured,false);assert.equal(result.screenshot,null);assert.equal(result.imageBase64,null);assert.equal(result.imageBytes,0);assert.equal(result.snapshotId,null);assert.ok(result.screenshotError);assert.equal(result.success,false);assert.equal(result.recoverable,true);
}
function assertCompletedClick(result){assert.deepEqual(result.steps,[{index:0,kind:'click',status:'completed'}]);assert.equal(result.completedSteps,1);}
function assertCaptureAttempts(result,successes){assert.deepEqual(result.screenshotAttempts.map(item=>({mode:item.mode,success:item.success})),successes.map((success,index)=>({mode:index?'current_frame_retry':'current_frame',success})));for(const attempt of result.screenshotAttempts)if(!attempt.success)assert.ok(attempt.error);}

test('a screenshot timeout retries only the current frame and preserves one completed click',async t=>{
 const f=await fixture(t,{scenario:{screenshotOutcomes:['timeout','success']}}),reply=await f.call({steps:[{kind:'click',selector:'#dns'}]});assert.equal(reply.ok,true,reply.error);
 const result=reply.result;assert.equal(result.status,'completed');assert.equal(result.success,true);assertCompletedClick(result);assert.equal(result.screenshotCaptured,true);assert.ok(result.snapshotId);assert.equal(result.imageBase64,PNG);assert.ok(result.imageBytes>0);assert.deepEqual(await readFile(result.screenshot),Buffer.from(PNG,'base64'));assertCaptureAttempts(result,[false,true]);
 const events=await f.events(),captures=events.filter(event=>event.event==='screenshot');assert.deepEqual(captures.map(event=>[event.animations,event.timeout]),[['allow',12000],['allow',8000]]);assert.equal(events.filter(event=>event.event==='click').length,1);assert.equal(events.filter(event=>event.event==='goto').length,1);
});

test('exhausted screenshot timeouts retain completed input and a fresh observation clears the pending capture',async t=>{
 const f=await fixture(t,{scenario:{screenshotOutcomes:['timeout','timeout']}}),reply=await f.call({steps:[{kind:'click',selector:'#dns'}]});assert.equal(reply.ok,true,reply.error);
 const failed=reply.result;assertMissingScreenshot(failed);assert.equal(failed.status,'needs_snapshot');assert.equal(failed.code,'screenshot_failed');assertCompletedClick(failed);assertCaptureAttempts(failed,[false,false]);assert.equal((await f.events()).filter(event=>event.event==='click').length,1);
 const fresh=await f.call({preserveCurrentPage:true,steps:[]});assert.equal(fresh.ok,true,fresh.error);assert.equal(fresh.result.status,'completed');assert.equal(fresh.result.screenshotCaptured,true);assert.ok(fresh.result.snapshotId);assert.deepEqual(fresh.result.steps,[]);
 const next=await f.call({preserveCurrentPage:true,previousSnapshot:fresh.result,steps:[{kind:'click',ref:fresh.result.controls[0].ref}]});assert.equal(next.result.status,'completed');assertCompletedClick(next.result);const events=await f.events();assert.equal(events.filter(event=>event.event==='click').length,2);assert.equal(events.filter(event=>event.event==='goto').length,1);
});

test('a request after a failed screenshot observes the same page without replaying requested input',async t=>{
 const f=await fixture(t,{scenario:{screenshotOutcomes:['timeout','timeout']}}),failed=await f.call({steps:[{kind:'click',selector:'#dns'}]});assert.equal(failed.result.status,'needs_snapshot');assertCompletedClick(failed.result);
 const reply=await f.call({preserveCurrentPage:true,steps:[{kind:'click',selector:'#dns'},{kind:'press',key:'Enter'}]});assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.status,'needs_target');assert.equal(reply.result.code,'observation_required');assert.equal(reply.result.priorCompletedSteps,1);assert.equal(reply.result.screenshotCaptured,true);assert.deepEqual(reply.result.steps,[]);assert.equal(reply.result.completedSteps,0);
 const events=await f.events();assert.equal(events.filter(event=>event.event==='click').length,1);assert.equal(events.some(event=>event.event==='keyboard'),false);assert.equal(events.filter(event=>event.event==='goto').length,1);assert.equal(events.filter(event=>event.event==='screenshot').length,3);
});

test('non-timeout screenshot failures never retry or discard the completed click',async t=>{
 const f=await fixture(t,{scenario:{screenshotOutcomes:['error']}}),reply=await f.call({steps:[{kind:'click',selector:'#dns'}]});assert.equal(reply.ok,true,reply.error);assertMissingScreenshot(reply.result);assert.equal(reply.result.status,'needs_snapshot');assert.equal(reply.result.code,'screenshot_failed');assertCompletedClick(reply.result);assertCaptureAttempts(reply.result,[false]);
 const events=await f.events();assert.equal(events.filter(event=>event.event==='screenshot').length,1);assert.equal(events.filter(event=>event.event==='click').length,1);assert.equal(events.filter(event=>event.event==='goto').length,1);
});

test('failed login-checkpoint screenshots preserve masking and the completed click without an uncertain duplicate',async t=>{
 const f=await fixture(t,{scenario:{authAfterClick:true,screenshotOutcomes:['timeout','timeout']}}),reply=await f.call({steps:[{kind:'click',selector:'#dns'},{kind:'press',key:'Enter'}]});assert.equal(reply.ok,true,reply.error);assertMissingScreenshot(reply.result);assert.equal(reply.result.status,'needs_login');assert.equal(reply.result.authCheckpoint.required,true);assert.equal(reply.result.loginVerified,false);assertCompletedClick(reply.result);assertCaptureAttempts(reply.result,[false,false]);
 const events=await f.events(),captures=events.filter(event=>event.event==='screenshot');assert.equal(captures.length,2);assert.ok(captures.every(event=>event.masked>0&&event.animations==='allow'));assert.equal(events.filter(event=>event.event==='click').length,1);assert.equal(events.some(event=>['keyboard','readBody'].includes(event.event)),false);assert.equal(events.filter(event=>event.event==='goto').length,1);
});

test('HTTP error status remains blocked when its screenshots fail and requested input never runs',async t=>{
 for(const httpStatus of [403,429]){
  const f=await fixture(t,{scenario:{documentStatus:httpStatus,screenshotOutcomes:['timeout','timeout']}}),reply=await f.call({steps:[{kind:'click',selector:'#dns'},{kind:'press',key:'Enter'}]});assert.equal(reply.ok,true,reply.error);assertMissingScreenshot(reply.result);assert.equal(reply.result.status,'blocked');assert.equal(reply.result.httpStatus,httpStatus);assert.match(reply.result.error,new RegExp('HTTP '+httpStatus));assert.deepEqual(reply.result.steps,[]);assert.equal(reply.result.completedSteps,0);assertCaptureAttempts(reply.result,[false,false]);
  const events=await f.events();assert.equal(events.some(event=>['click','fill','press','keyboard'].includes(event.event)),false);assert.equal(events.filter(event=>event.event==='goto').length,1);assert.equal(events.filter(event=>event.event==='screenshot').length,2);
 }
});
