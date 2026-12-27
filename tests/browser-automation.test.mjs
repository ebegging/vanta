import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,readFile,readdir,stat,rm} from 'node:fs/promises';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
const worker=path.join(sourceRoot,'tools','browser-worker.mjs');
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const chromium=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser','chrome-win','headless_shell.exe'));
const available=Boolean(runtime&&chromium&&(await stat(chromium).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium is required; set VANTA_RUNTIME_ROOT and VANTA_CHROMIUM_EXECUTABLE.'};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const markup=`<!doctype html><html><head><title>Browser targeting fixture</title><style>body{font:16px sans-serif;padding:24px}button,input,a{margin:8px}#hidden{display:none}</style></head><body>
<h1>Browser targeting fixture</h1><p id="result">No actions yet</p>
<button id="hidden" onclick="record('hidden')">Continue</button>
<a id="earlier" href="#earlier">Earlier link</a>
<button id="continue" onclick="record('continue')"><span>Continue</span></button>
<label for="display-name">Display name</label><input id="display-name" name="display-name" placeholder="Your name" oninput="document.getElementById('field-state').textContent='Name: '+this.value"><p id="field-state">Not filled</p>
<button id="icon" aria-label="Open cart" onclick="record('cart')"><span aria-hidden="true">◻</span></button>
<button id="duplicate-a" onclick="record('duplicate-a')">Duplicate</button><button id="duplicate-b" onclick="record('duplicate-b')">Duplicate</button>
<button id="open-menu" onclick="document.getElementById('menu').hidden=false;record('open-menu')">Open menu</button><div id="menu" hidden><button id="menu-item" onclick="record('menu-item')">Menu choice</button></div>
<button id="insert" onclick="const b=document.createElement('button');b.id='inserted';b.textContent='Inserted action';b.onclick=()=>record('inserted');document.getElementById('continue').before(b);record('insert')">Insert control</button>
<button id="rename" onclick="document.getElementById('continue').textContent='Different action';record('rename')">Change target identity</button>
<button id="count" onclick="record('count')">Count once</button><button id="tail" onclick="record('tail')">Should not run</button>
<input id="password" type="password" value="fixture-secret" aria-label="Account password"><input id="file" type="file" aria-label="Upload file">
<script>window.actions=[];function record(name){window.actions.push(name);document.getElementById('result').textContent='Actions: '+window.actions.join(', ');fetch('/hit',{method:'POST',body:name});}</script>
</body></html>`;

async function fixture(t){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-browser-targets-')),hits=[],requests=[];
  const server=http.createServer(async(req,res)=>{
    requests.push(req.url);
    if(req.url==='/hit'){let body='';for await(const chunk of req)body+=chunk;hits.push(body);res.writeHead(204);return res.end();}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    if(req.url==='/animated')return res.end('<!doctype html><title>Animation observation fixture</title><body><button id="count" onclick="record(\'count\');document.getElementById(\'moving\').animate([{transform:\'translateX(0)\'},{transform:\'translateX(50px)\'}],{duration:60000}).onfinish=()=>record(\'animation-finished\')">Count once</button><div id="moving" style="width:40px;height:40px;background:blue"></div><p id="result">No actions yet</p><script>window.actions=[];function record(name){window.actions.push(name);document.getElementById("result").textContent="Actions: "+window.actions.join(", ");fetch("/hit",{method:"POST",body:name});}</script></body>');
    if(req.url==='/delayed')return res.end('<!doctype html><title>Delayed controls</title><body><p id="result">Waiting</p><script>setTimeout(()=>{const b=document.createElement("button");b.textContent="Hydrated action";b.onclick=()=>{document.getElementById("result").textContent="Hydrated click worked";fetch("/hit",{method:"POST",body:"hydrated"});};document.body.append(b);},600);</script></body>');
    if(req.url==='/lookalike')return res.end(`<title>Lookalike controls</title><body><button id="observed" onclick="record('original')">Observed action</button><button id="swap" onclick="const original=document.getElementById('observed'),clone=original.cloneNode(true);clone.removeAttribute('data-vanta-control-ref');clone.onclick=()=>record('lookalike');original.style.display='none';original.after(clone);record('swap');">Hide original</button><p id="result">No actions</p><script>function record(name){document.getElementById('result').textContent=name;fetch('/hit',{method:'POST',body:name});}</script></body>`);
    if(req.url==='/custom')return res.end('<!doctype html><title>Custom controls</title><div id="custom">Start fixture</div><div id="hidden-custom" hidden>Hidden fixture</div><p id="result">Not started</p><script>for(const id of ["custom","hidden-custom"])document.getElementById(id).addEventListener("click",()=>{document.getElementById("result").textContent="Started by "+id;fetch("/hit",{method:"POST",body:id})})</script>');
    if(req.url==='/other')return res.end('<!doctype html><title>Other page</title><body><h1>Other page</h1><button id="other" onclick="document.body.dataset.clicked=\'yes\'">Other action</button></body>');
    res.end(markup);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  let logs='',buffer='';const pending=new Map();
  const child=spawn(process.execPath,[worker,'--session'],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_HOME:dir,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:chromium,OPEN_BROWSER:'0'},stdio:['pipe','pipe','pipe']});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  child.stderr.on('data',chunk=>logs+=chunk);
  child.stdout.on('data',chunk=>{
    buffer+=chunk;let newline;
    while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);if(!line.trim())continue;let result;try{result=JSON.parse(line);}catch{logs+=line+'\n';continue;}const request=pending.get(result.id);if(request){pending.delete(result.id);clearTimeout(request.timer);request.resolve(result);}}
  });
  child.once('error',error=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();});
  child.once('exit',code=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error(`Browser worker exited ${code}: ${logs}`));}pending.clear();});
  async function run(steps=[],extra={}){
    const id=randomUUID(),action={kind:'interactive',local:true,url:base+'/base',steps,settleMs:0,timeoutMs:15000,output:path.join(dir,id+'.png'),...extra};
    const reply=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('Browser worker response timed out: '+logs));},35000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action})+'\n');});
    assert.equal(reply.ok,true,JSON.stringify(reply));return reply.result;
  }
  async function single(steps=[],extra={}){
    const id=randomUUID(),action={kind:'interactive',local:true,url:base+'/base',steps,settleMs:0,timeoutMs:15000,output:path.join(dir,id+'.png'),...extra};
    const once=spawn(process.execPath,[worker],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_HOME:dir,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:chromium,OPEN_BROWSER:'0'},stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';once.stdout.on('data',chunk=>stdout+=chunk);once.stderr.on('data',chunk=>stderr+=chunk);once.stdin.end(JSON.stringify(action));
    const exitCode=await new Promise((resolve,reject)=>{once.once('error',reject);once.once('exit',resolve);});assert.equal(exitCode,0,stdout+'\n'+stderr);
    const reply=JSON.parse(stdout.trim());assert.equal(reply.ok,true,JSON.stringify(reply));return reply.result;
  }
  t.after(async()=>{child.stdin.end();for(let i=0;i<50&&child.exitCode===null;i++)await delay(100);if(child.exitCode===null)child.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('vanta-browser-targets-'));await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});});
  return {dir,run,single,base,hits,requests,logs:()=>logs,endInput:()=>{child.stdin.end();return exited;},exitCode:()=>child.exitCode};
}
const prior=result=>({url:result.url,documentId:result.documentId,snapshotId:result.snapshotId,controls:result.controls});
function control(result,id){const item=result.controls.find(item=>item.id===id);assert.ok(item,`Missing fixture control ${id}: ${JSON.stringify(result.controls)}`);return item;}
function completed(result){assert.equal(result.status,'completed',JSON.stringify({status:result.status,failedStep:result.failedStep,steps:result.steps}));}
function needsTarget(result){assert.equal(result.status,'needs_target',JSON.stringify(result));assert.ok(result.failedStep?.message);assert.ok(result.controls?.length);assert.ok(result.screenshot);}

test('snapshot-only calls expose actionable visible controls, not hidden controls or password values',options,async t=>{
  const f=await fixture(t),snapshot=await f.run();completed(snapshot);
  assert.ok(snapshot.controls.length>5);assert.ok(!snapshot.controls.some(item=>item.id==='hidden'));
  const target=control(snapshot,'continue');assert.equal(typeof target.ref,'string');assert.ok(target.ref);assert.equal(typeof target.selector,'string');assert.ok(Number.isInteger(target.index));
  assert.equal(control(snapshot,'icon').role,'button');assert.doesNotMatch(JSON.stringify(snapshot.controls),/fixture-secret/);
  assert.ok((await readFile(snapshot.screenshot)).length>100);assert.equal(f.hits.length,0);
});

test('visible text skips hidden duplicates, semantic names locate icon buttons, and labels locate fields',options,async t=>{
  const f=await fixture(t);
  const result=await f.run([{kind:'click',text:'Continue'},{kind:'click',role:'button',name:'Open cart'},{kind:'fill',label:'Display name',value:'Verified name'}]);completed(result);
  assert.deepEqual(f.hits,['continue','cart']);assert.doesNotMatch(result.visibleText,/hidden/);assert.match(result.visibleText,/Name: Verified name/);
});

test('missing and ambiguous targets return a fresh recovery snapshot without guessing or acting',options,async t=>{
  const f=await fixture(t);
  const missing=await f.run([{kind:'click'}]);needsTarget(missing);assert.equal(f.hits.length,0);assert.doesNotMatch(missing.failedStep.message,/Browser click needs a CSS selector or visible text\.$/);
  const ambiguous=await f.run([{kind:'click',text:'Duplicate'}]);needsTarget(ambiguous);assert.equal(f.hits.length,0);
  const selected=await f.run([{kind:'click',text:'Duplicate',index:1}]);completed(selected);assert.deepEqual(f.hits,['duplicate-b']);
});

test('snapshot indexes and refs map to the observed identity instead of a locator-relative nth index',options,async t=>{
  const f=await fixture(t),snapshot=await f.run(),target=control(snapshot,'continue');
  assert.ok(target.index>0,'Fixture target must not be the first listed control');
  const inserted=await f.run([{kind:'click',selector:'#insert'}]);completed(inserted);
  const byIndex=await f.run([{kind:'click',controlIndex:target.index}],{previousSnapshot:prior(snapshot)});completed(byIndex);
  const byRef=await f.run([{kind:'click',ref:target.ref}],{previousSnapshot:prior(snapshot)});completed(byRef);
  const legacy=await f.run([{kind:'click',index:target.index}],{previousSnapshot:prior(snapshot)});completed(legacy);
  const mixed=await f.run([{kind:'click',selector:target.selector,text:target.text,index:target.index}],{previousSnapshot:prior(snapshot)});completed(mixed);
  assert.deepEqual(f.hits,['insert','continue','continue','continue','continue']);
  const contradictory=await f.run([{kind:'click',selector:'#tail',text:target.text,index:target.index}],{previousSnapshot:prior(snapshot)});needsTarget(contradictory);
  assert.deepEqual(f.hits,['insert','continue','continue','continue','continue'],'Contradictory mixed targets must not be silently normalized to another control');
});

test('an index without an observed snapshot and a changed target identity recover without clicking another control',options,async t=>{
  const f=await fixture(t),unobserved=await f.run([{kind:'click',controlIndex:2}]);needsTarget(unobserved);assert.equal(f.hits.length,0);
  const snapshot=await f.run(),target=control(snapshot,'continue');
  completed(await f.run([{kind:'click',selector:'#rename'}]));
  const stale=await f.run([{kind:'click',ref:target.ref}],{previousSnapshot:prior(snapshot)});needsTarget(stale);
  assert.deepEqual(f.hits,['rename']);assert.match(stale.visibleText,/Different action/);
});

test('bounded target discovery waits for a dynamically inserted control',options,async t=>{
  const f=await fixture(t),result=await f.run([{kind:'click',text:'Hydrated action'}],{url:f.base+'/delayed'});completed(result);
  assert.match(result.visibleText,/Hydrated click worked/);assert.deepEqual(f.hits,['hydrated']);
});

test('completed steps are retained once when a later step needs a target and trailing actions do not run',options,async t=>{
  const f=await fixture(t),result=await f.run([{kind:'click',selector:'#count'},{kind:'click',selector:'#absent'},{kind:'click',selector:'#tail'}]);needsTarget(result);
  assert.equal(result.failedStep.index,1);assert.equal(result.steps[0].status,'completed');assert.deepEqual(f.hits,['count']);assert.match(result.visibleText,/Actions: count/);
  const continuation=await f.run([{kind:'click',ref:control(result,'tail').ref}],{previousSnapshot:prior(result)});completed(continuation);
  assert.deepEqual(f.hits,['count','tail'],'Continuing must not replay the already completed count action');
});

test('a real screenshot output failure preserves the completed click and refreshes without replay or navigation',options,async t=>{
  const f=await fixture(t),blockedOutput=path.join(f.dir,'blocked.png');await mkdir(blockedOutput);
  const failed=await f.run([{kind:'click',selector:'#count'}],{output:blockedOutput});
  assert.equal(failed.status,'needs_snapshot');assert.equal(failed.success,false);assert.equal(failed.recoverable,true);assert.equal(failed.code,'screenshot_failed');
  assert.equal(failed.screenshotCaptured,false);assert.equal(failed.screenshot,null);assert.equal(failed.imageBase64,null);assert.equal(failed.imageBytes,0);assert.equal(failed.snapshotId,null);
  assert.deepEqual(failed.steps,[{index:0,kind:'click',status:'completed'}]);assert.equal(failed.completedSteps,1);assert.equal(failed.failedStep,undefined);assert.match(failed.screenshotError,/EISDIR|EPERM|directory|operation not permitted/i);
  assert.equal(failed.screenshotAttempts.length,1,'A filesystem output failure must not repeat screenshot rendering');assert.deepEqual(f.hits,['count']);
  const guarded=await f.run([{kind:'click',selector:'#count'}]);
  assert.equal(guarded.status,'needs_target');assert.equal(guarded.code,'observation_required');assert.equal(guarded.success,false);assert.equal(guarded.screenshotCaptured,true);assert.equal(guarded.priorCompletedSteps,1);assert.deepEqual(guarded.steps,[]);
  assert.match(guarded.visibleText,/Actions: count/);assert.deepEqual(f.hits,['count']);assert.equal(f.requests.filter(url=>url==='/base').length,1);
  const observed=await f.run();completed(observed);assert.equal(observed.screenshotCaptured,true);assert.deepEqual(f.hits,['count']);
});

test('custom registered click controls are observable without executing handlers and screenshots use CSS pixels',options,async t=>{
 const f=await fixture(t),first=await f.run([],{url:f.base+'/custom',width:800,height:600});completed(first);
 const target=control(first,'custom');assert.equal(target.tag,'div');assert.equal(target.text,'Start fixture');assert.ok(target.ref);
 assert.ok(!first.controls.some(item=>item.id==='hidden-custom'));assert.deepEqual(f.hits,[],'Discovery must never invoke event handlers');
 const png=await readFile(first.screenshot);assert.equal(png.readUInt32BE(16),800);assert.equal(png.readUInt32BE(20),600);
 const second=await f.run([{kind:'click',ref:target.ref}],{url:first.url,previousSnapshot:prior(first)});completed(second);
 assert.deepEqual(f.hits,['custom']);assert.match(second.visibleText,/Started by custom/);
});

test('interactive screenshots observe animation state without firing animation completion handlers',options,async t=>{
  const f=await fixture(t),result=await f.run([{kind:'click',selector:'#count'}],{url:f.base+'/animated'});completed(result);
  assert.equal(result.screenshotCaptured,true);assert.equal(result.completedSteps,1);assert.deepEqual(f.hits,['count'],'Taking a screenshot must not finish a finite animation or trigger its application handler');
  assert.equal(f.requests.filter(url=>url==='/animated').length,1);assert.equal(f.requests.filter(url=>url==='/hit').length,1);
  assert.ok((await readFile(result.screenshot)).length>100);
});

test('persistent worker preserves an opened menu across calls and explicit different URLs navigate',options,async t=>{
  const f=await fixture(t),opened=await f.run([{kind:'click',text:'Open menu'}]);completed(opened);
  const next=await f.run([{kind:'click',ref:control(opened,'menu-item').ref}],{previousSnapshot:prior(opened)});completed(next);
  assert.deepEqual(f.hits,['open-menu','menu-item']);assert.equal(f.requests.filter(url=>url==='/base').length,1,'Continuation must not reload and reset the page');
  const other=await f.run([],{url:f.base+'/other'});completed(other);assert.equal(other.title,'Other page');assert.ok(other.controls.some(item=>item.id==='other'));
});

test('legacy single-shot visual audits still produce a screenshot and DOM findings',options,async t=>{
  const f=await fixture(t),result=await f.single([],{kind:'visual'});
  assert.equal(result.title,'Browser targeting fixture');assert.ok(Array.isArray(result.issues));assert.ok(result.checkedElements>0);assert.ok((await readFile(result.screenshot)).length>100);
});

test('a hidden observed element never redirects an old ref to a visible lookalike',options,async t=>{
  const f=await fixture(t),url=f.base+'/lookalike',snapshot=await f.run([],{url}),observed=control(snapshot,'observed');
  completed(await f.run([{kind:'click',selector:'#swap'}],{url}));
  const result=await f.run([{kind:'click',ref:observed.ref}],{url,previousSnapshot:prior(snapshot)});needsTarget(result);
  assert.deepEqual(f.hits,['swap'],'An old reference must not silently retarget the visible clone');
});

test('closing the session input during a wait exits the worker before its following click',options,async t=>{
  const f=await fixture(t);completed(await f.run());
  const pending=f.run([{kind:'wait',ms:5000},{kind:'click',selector:'#tail'}]).then(value=>({value}),error=>({error}));
  await delay(150);
  const exitCode=await Promise.race([f.endInput(),delay(6000).then(()=>{throw Error('Session worker did not exit after input EOF');})]);
  const outcome=await pending;assert.equal(exitCode,0);assert.ok(outcome.error||outcome.value?.status!=='completed');assert.deepEqual(f.hits,[],'No action may run after its session is closed');
});
