import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readdir,stat,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url))),sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const item=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(item)runtime=path.join(testRoot,'.vanta-runtime',item.name);}
const chromium=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const options={skip:runtime&&chromium&&(await stat(chromium).catch(()=>null))?.isFile()?false:'Bundled Chromium required',timeout:35000};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const pixel='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="90"><rect width="240" height="90" fill="white"/><text x="20" y="60" fill="black" font-size="36">AB123</text></svg>');
async function fixture(t,{missing=false,disabledVerify=false,successWithoutButton=false,startDelay=0,startNever=false}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-captcha-demo-')),hits=[],requests=[];
  const server=createServer(async(req,res)=>{
    requests.push(req.url);
    if(req.url==='/hit'){let body='';for await(const chunk of req)body+=chunk;hits.push(body);res.writeHead(204);return res.end();}
    res.setHeader('Content-Type','text/html');
    const script=`<script>function hit(s){fetch('/hit',{method:'POST',body:s})}function success(){let e=document.createElement('p');e.className='_successMessage_fixture';e.textContent='Captcha is passed successfully';document.body.append(e);}</script>`;
    if(missing)return res.end('<!doctype html><title>Unsupported layout</title><p>Unrelated page</p>');
    if(req.url==='/demo/normal')return res.end(`<!doctype html><title>Normal fixture</title><img class="_captchaImage_fixture" src="${pixel}"><input name="captcha"><button data-action="demo_action" onclick="hit('text:'+document.querySelector('input').value);${successWithoutButton?"this.remove()":"if(document.querySelector('input').value==='AB123')success()"}">Check</button>${script}`);
    if(req.url==='/demo/mtcaptcha')return res.end(`<!doctype html><title>MTC fixture</title><iframe id="mtcaptcha-iframe-1" src="/mt-frame"></iframe><button data-action="demo_action" onclick="hit('mt:'+document.querySelector('iframe').contentDocument.querySelector('input').value);if(document.querySelector('iframe').contentDocument.querySelector('input').value==='AB123')success()">Check</button>${script}`);
    if(req.url==='/mt-frame')return res.end(`<img src="${pixel}"><input class="mtcap-inputtext">`);
    if(req.url==='/auto-checkbox'||req.url==='/delayed-checkbox'){
      const markup='<iframe title="reCAPTCHA" src="/auto-anchor"></iframe><iframe title="recaptcha challenge expires in two minutes" src="/challenge" style="display:none;width:420px;height:390px"></iframe><button onclick="fetch(\'/hit\',{method:\'POST\',body:\'outer-submit\'})">Submit application</button>';
      return res.end(`<!doctype html><title>Automatic local widget fixture</title>${req.url==='/delayed-checkbox'?`<script>setTimeout(()=>{document.body.insertAdjacentHTML('beforeend',${JSON.stringify(markup)})},350)</script>`:markup}`);
    }
    if(req.url==='/auto-anchor')return res.end(`<div id="recaptcha-anchor" role="checkbox" aria-checked="false" style="padding:20px" onclick="fetch('/hit',{method:'POST',body:'anchor'});${startNever?'':`setTimeout(()=>{parent.document.querySelectorAll('iframe')[1].style.display='block'},${startDelay})`}">Checkbox</div>`);
    if(req.url==='/auto-puzzle')return res.end(`<!doctype html><title>Local delayed slider fixture</title><button class="geetest_radar_tip" onclick="fetch('/hit',{method:'POST',body:'puzzle-start'});${startNever?'':`setTimeout(()=>{this.style.display='none';document.querySelector('.geetest_window').style.display='block';document.querySelector('.geetest_slider_button').style.display='block'},${startDelay})`}">Start puzzle</button><div class="geetest_window" style="display:none;width:300px;height:180px;background:#ccc">Puzzle at 100 pixels</div><button class="geetest_slider_button" style="display:none;margin:20px;width:40px;height:40px">Drag</button><script>let start;document.querySelector('.geetest_slider_button').onmousedown=e=>start=e.clientX;document.onmouseup=e=>{if(start===undefined)return;const distance=Math.round(e.clientX-start);fetch('/hit',{method:'POST',body:'drag:'+distance});if(distance===100){const p=document.createElement('p');p.className='geetest_success_radar_tip_content';p.textContent='Verification Success';document.body.append(p);}start=undefined;}</script>`);
    if(req.url==='/ambiguous')return res.end(`<!doctype html><title>Multiple local widgets</title><img data-testid="captcha-image" src="${pixel}"><input name="captcha"><button data-action="demo_action">Check</button><iframe title="reCAPTCHA" src="/auto-anchor"></iframe>`);
    if(req.url==='/hidden-widget')return res.end(`<!doctype html><title>Visible text, hidden checkbox</title><img data-testid="captcha-image" src="${pixel}"><input name="captcha"><button data-action="demo_action">Check</button><iframe title="reCAPTCHA" src="/auto-anchor" style="display:none"></iframe>`);
    if(req.url==='/unknown')return res.end('<!doctype html><title>reCAPTCHA mentioned in text only</title><p>There is no challenge widget here.</p>');
    if(req.url==='/demo/recaptcha-v2'||req.url==='/own-captcha-page')return res.end(`<!doctype html><title>reCAPTCHA fixture</title><iframe title="reCAPTCHA" src="/anchor"></iframe><iframe title="recaptcha challenge expires in two minutes" src="/challenge" style="width:420px;height:390px"></iframe><button data-action="demo_action" onclick="hit('host-submit');if(document.querySelector('iframe').contentDocument.querySelector('#recaptcha-anchor').getAttribute('aria-checked')==='true')success()">Check</button>${script}`);
    if(req.url==='/anchor')return res.end(`<div id="recaptcha-anchor" role="checkbox" aria-checked="false" style="padding:20px" onclick="fetch('/hit',{method:'POST',body:'anchor'})"><span class="recaptcha-checkbox-border">Checkbox</span></div>`);
    if(req.url==='/challenge')return res.end(`<p>Select all squares with cats.</p><table class="rc-imageselect-table-33"><tbody>${[0,1,2].map(row=>`<tr>${[0,1,2].map(col=>`<td style="width:100px;height:65px;background:#ccc" onclick="this.classList.add('rc-imageselect-tileselected');fetch('/hit',{method:'POST',body:'tile:${row*3+col}'})">${row*3+col}</td>`).join('')}</tr>`).join('')}</tbody></table><button id="recaptcha-verify-button" ${disabledVerify?'disabled':''} onclick="fetch('/hit',{method:'POST',body:'verify'});parent.document.querySelector('iframe').contentDocument.querySelector('#recaptcha-anchor').setAttribute('aria-checked','true')">Verify</button>`);
    if(req.url==='/demo/geetest')return res.end(`<!doctype html><title>Puzzle fixture</title><div class="geetest_window" style="width:300px;height:180px;background:#ccc">Puzzle at 100 pixels</div><button class="geetest_slider_button" style="margin:20px;width:40px;height:40px">Drag</button><script>let start;document.querySelector('button').onmousedown=e=>start=e.clientX;document.onmouseup=e=>{if(start===undefined)return;const distance=Math.round(e.clientX-start);fetch('/hit',{method:'POST',body:'drag:'+distance});if(distance===100){const p=document.createElement('p');p.className='geetest_success_radar_tip_content';p.textContent='Verification Success';document.body.append(p);}start=undefined;}</script>`);
    return res.end('<title>Forbidden page</title>');
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`,child=spawn(process.execPath,[path.join(sourceRoot,'tools/captcha-demo-worker.mjs')],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:chromium,VANTA_CAPTCHA_TEST_ORIGIN:origin},stdio:['pipe','pipe','pipe']});
  let buffer='',logs='';const pending=new Map();child.stderr.on('data',chunk=>logs+=chunk);
  child.stdout.on('data',chunk=>{buffer+=chunk;let n;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);let result;try{result=JSON.parse(line);}catch{logs+=line;continue;}const p=pending.get(result.id);if(p){pending.delete(result.id);clearTimeout(p.timer);p.resolve(result);}}});
  child.on('exit',code=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error(`Worker exited ${code}: ${logs}`));}pending.clear();});
  const call=action=>new Promise((resolve,reject)=>{const id=randomUUID();const timer=setTimeout(()=>{pending.delete(id);reject(Error('Worker timeout: '+logs));},20000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,action})+'\n');});
  const run=async action=>{const result=await call(action);assert.equal(result.ok,true,JSON.stringify(result));return result.result;};
  t.after(async()=>{child.stdin.end();for(let i=0;i<40&&child.exitCode===null;i++)await delay(50);if(child.exitCode===null)child.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  return {dir,origin,hits,requests,run,call,child};
}
test('normal text demo validates server page success and stores bounded per-run screenshots',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'text',outputFolder:f.dir});assert.equal(first.state,'challenge');assert.equal(first.stage,'text');assert.ok(first.imageBase64.length>100);assert.ok(first.screenshotBytes<=3_500_000);assert.ok((await readFile(first.screenshot)).length>100);
  const result=await f.run({kind:'act',response:{text:'AB123',action:'submit'}});assert.equal(result.state,'verified');assert.equal(result.evidence.kind,'demo_page');assert.deepEqual(f.hits,['text:AB123']);assert.notEqual(first.screenshot,result.screenshot);
});
test('MTCaptcha demo keeps its iframe while filling and verifies host result',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'complicated_text'});assert.equal(first.stage,'text');const result=await f.run({kind:'act',response:{text:'AB123',action:'submit'}});assert.equal(result.state,'verified');assert.deepEqual(f.hits,['mt:AB123']);
});
test('reCAPTCHA uses zero-based tiles, confirmed checkbox and actual host submission',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'recaptcha_v2'});assert.equal(first.stage,'tiles');assert.equal(first.tileCount,9);
  const selected=await f.run({kind:'act',response:{tiles:[0,4,8],action:'submit'}});assert.equal(selected.stage,'submit');assert.equal(selected.state,'challenge');
  const verified=await f.run({kind:'act',response:{action:'submit'}});assert.equal(verified.state,'verified');assert.equal(verified.evidence.kind,'demo_page');assert.deepEqual(f.hits,['anchor','tile:0','tile:4','tile:8','verify','host-submit']);
});
test('disabled Verify and disappearance of Check never imply successful verification',options,async t=>{
  const f=await fixture(t,{disabledVerify:true});await f.run({kind:'open',demo:'recaptcha_v2'});const result=await f.run({kind:'act',response:{tiles:[1],action:'submit'}});assert.equal(result.state,'challenge');assert.equal(result.stage,'tiles');assert.ok(!result.evidence);const again=await f.run({kind:'act',response:{tiles:[1],action:'submit'}});assert.equal(again.state,'challenge');assert.deepEqual(f.hits,['anchor','tile:1']);
  const second=await fixture(t,{successWithoutButton:true});await second.run({kind:'open',demo:'text'});const noSuccess=await second.run({kind:'act',response:{text:'AB123',action:'submit'}});assert.equal(noSuccess.state,'unsupported');assert.ok(!noSuccess.evidence);
});
test('puzzle demo performs a bounded slider action and checks explicit widget evidence',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'puzzle'});assert.equal(first.stage,'slider');assert.equal(first.maxDistance,300);const result=await f.run({kind:'act',response:{distance:100,action:'submit'}});assert.equal(result.state,'verified');assert.equal(result.evidence.kind,'geetest_widget');assert.deepEqual(f.hits,['drag:100']);
});
test('unsupported layouts remain unsupported with evidence screenshot',options,async t=>{
  const f=await fixture(t,{missing:true});const result=await f.run({kind:'open',demo:'text'});assert.equal(result.state,'unsupported');assert.ok(result.imageBase64.length>100);assert.equal(f.hits.length,0);assert.equal(result.detectedDemo,null);assert.deepEqual(result.detectedCandidates,[]);assert.match(result.detectionEvidence,/have not been observed/);
});
test('invalid targets, arbitrary model commands, invalid tile indices and oversized distances are rejected before mutation',options,async t=>{
  const f=await fixture(t);assert.equal((await f.call({kind:'open',demo:'text',url:'https://example.com'})).ok,false);assert.equal(f.requests.length,0);
  await f.run({kind:'open',demo:'recaptcha_v2'});const before=[...f.hits];
  for(const response of [{selector:'body'},{script:'alert(1)'},{tiles:[9]},{tiles:[1,1]},{tiles:[-1]},{tiles:[0],url:f.origin}])assert.equal((await f.call({kind:'act',response})).ok,false);
  assert.deepEqual(f.hits,before);
  const puzzle=await fixture(t);await puzzle.run({kind:'open',demo:'puzzle'});assert.equal((await puzzle.call({kind:'act',response:{distance:500}})).ok,false);assert.equal(puzzle.hits.length,0);
});
test('a user-specified research page verifies its widget without submitting the surrounding form',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'recaptcha_v2',url:f.origin+'/own-captcha-page'});
  assert.equal(first.stage,'tiles');assert.equal(first.url,f.origin+'/own-captcha-page');
  const result=await f.run({kind:'act',response:{tiles:[2],action:'submit'}});
  assert.equal(result.state,'verified');assert.equal(result.evidence.kind,'recaptcha_widget');assert.deepEqual(f.hits,['tile:2','verify']);
});
test('closing the protocol exits cleanly and destroys the isolated page',options,async t=>{
  const f=await fixture(t);await f.run({kind:'open',demo:'text'});const done=await f.run({kind:'close'});assert.equal(done.state,'closed');for(let i=0;i<40&&f.child.exitCode===null;i++)await delay(50);assert.equal(f.child.exitCode,0);
});
test('automatic detection completes a local checkbox and image challenge without submitting its outer form',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'auto',url:f.origin+'/auto-checkbox'});
  assert.equal(first.requestedDemo,'auto');assert.equal(first.detectedDemo,'recaptcha_v2');assert.equal(first.stage,'checkbox');assert.match(first.detectionEvidence,/visible reCAPTCHA frame/);assert.deepEqual(f.hits,[]);
  const tiles=await f.run({kind:'act',response:{action:'submit'}});assert.equal(tiles.stage,'tiles');assert.equal(tiles.detectedDemo,'recaptcha_v2');
  const verified=await f.run({kind:'act',response:{tiles:[0,4,8],action:'submit'}});
  assert.equal(verified.state,'verified');assert.equal(verified.evidence.kind,'recaptcha_widget');assert.equal(verified.requestedDemo,'auto');assert.equal(verified.detectedDemo,'recaptcha_v2');assert.deepEqual(f.hits,['anchor','tile:0','tile:4','tile:8','verify']);
  await f.run({kind:'act',response:{action:'submit'}});assert.equal(f.hits.length,5,'a completed widget must not replay or submit its surrounding form');
});
test('an explicitly selected text experiment detects the actual custom-page checkbox instead of requiring text controls',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'text',url:f.origin+'/auto-checkbox'});
  assert.equal(first.requestedDemo,'text');assert.equal(first.detectedDemo,'recaptcha_v2');assert.equal(first.stage,'checkbox');
  assert.equal((await f.run({kind:'act',response:{action:'submit'}})).stage,'tiles');
  assert.equal((await f.run({kind:'act',response:{tiles:[1],action:'submit'}})).state,'verified');assert.deepEqual(f.hits,['anchor','tile:1','verify']);
});
test('initial automatic detection waits for delayed visible widget controls',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'auto',url:f.origin+'/delayed-checkbox'});
  assert.equal(first.detectedDemo,'recaptcha_v2');assert.equal(first.stage,'checkbox');assert.deepEqual(f.hits,[]);
});
test('delayed checkbox and puzzle responses are awaited without repeating their start clicks',options,async t=>{
  const checkbox=await fixture(t,{startDelay:600});assert.equal((await checkbox.run({kind:'open',demo:'auto',url:checkbox.origin+'/auto-checkbox'})).stage,'checkbox');
  const tiles=await checkbox.run({kind:'act',response:{action:'submit'}});assert.equal(tiles.stage,'tiles');assert.deepEqual(checkbox.hits,['anchor']);
  assert.equal((await checkbox.run({kind:'act',response:{tiles:[3],action:'submit'}})).state,'verified');assert.deepEqual(checkbox.hits,['anchor','tile:3','verify']);
  const puzzle=await fixture(t,{startDelay:600});assert.equal((await puzzle.run({kind:'open',demo:'auto',url:puzzle.origin+'/auto-puzzle'})).stage,'puzzle_start');
  assert.equal((await puzzle.run({kind:'act',response:{action:'submit'}})).stage,'slider');assert.deepEqual(puzzle.hits,['puzzle-start']);
  assert.equal((await puzzle.run({kind:'act',response:{distance:100,action:'submit'}})).state,'verified');assert.deepEqual(puzzle.hits,['puzzle-start','drag:100']);
});
test('a start control that never advances stays unverified and cannot be clicked twice',options,async t=>{
  for(const [route,stage,hit]of [['/auto-checkbox','checkbox','anchor'],['/auto-puzzle','puzzle_start','puzzle-start']]){
    const f=await fixture(t,{startNever:true});assert.equal((await f.run({kind:'open',demo:'auto',url:f.origin+route})).stage,stage);
    const stopped=await f.run({kind:'act',response:{action:'submit'}});assert.equal(stopped.state,'unsupported');assert.equal(stopped.stage,'start_pending');assert.match(stopped.evidence,/clicked once/);assert.equal(stopped.attemptedActions,1);
    assert.equal((await f.run({kind:'inspect'})).state,'unsupported');assert.equal((await f.run({kind:'act',response:{action:'submit'}})).state,'unsupported');assert.deepEqual(f.hits,[hit]);
  }
});
test('ambiguous supported types remain unverified and cannot receive an action',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'auto',url:f.origin+'/ambiguous'});
  assert.equal(first.state,'unsupported');assert.equal(first.stage,'ambiguous');assert.equal(first.detectedDemo,null);assert.deepEqual(first.detectedCandidates,['text','recaptcha_v2']);assert.match(first.evidence,/Multiple supported/);
  const again=await f.run({kind:'act',response:{text:'AB123',action:'submit'}});assert.equal(again.state,'unsupported');assert.deepEqual(f.hits,[]);
});
test('unknown pages do not guess a type from a title or URL and hidden widgets do not compete with visible controls',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'recaptcha_v2',url:f.origin+'/unknown'});
  assert.equal(first.state,'unsupported');assert.equal(first.detectedDemo,null);assert.deepEqual(first.detectedCandidates,[]);assert.match(first.evidence,/No supported visible/);assert.deepEqual(f.hits,[]);
  const hidden=await fixture(t),text=await hidden.run({kind:'open',demo:'auto',url:hidden.origin+'/hidden-widget'});assert.equal(text.detectedDemo,'text');assert.deepEqual(text.detectedCandidates,['text']);
});
test('automatic mode without a custom URL opens and detects the included text demo',options,async t=>{
  const f=await fixture(t),first=await f.run({kind:'open',demo:'auto'});assert.equal(first.detectedDemo,'text');assert.equal(first.requestedDemo,'auto');assert.equal(first.url,f.origin+'/demo/normal');
  const result=await f.run({kind:'act',response:{text:'AB123',action:'submit'}});assert.equal(result.state,'verified');assert.deepEqual(f.hits,['text:AB123']);
});
test('existing-browser autodetection keeps requested action types and document freshness checks',options,async t=>{
  const f=await fixture(t),{chromium:engine}=createRequire(path.join(runtime,'package.json'))('playwright');
  const browser=await engine.launch({headless:true,executablePath:chromium});t.after(()=>browser.close());const page=await browser.newPage();
  // The imported adapter shares this page; it does not start its stdin worker.
  process.env.VANTA_RUNTIME_ROOT=runtime;
  const adapter=await import(pathToFileURL(path.join(sourceRoot,'tools/captcha-demo-worker.mjs')).href);
  await page.goto(f.origin+'/auto-checkbox');
  const first=await adapter.inspectExistingChallenge(page,'text','document-1');assert.equal(first.detectedDemo,'recaptcha_v2');assert.equal(first.stage,'checkbox');
  await assert.rejects(adapter.actExistingChallenge(page,'auto',{action:'submit'},'document-1'),/Inspect the current/);
  await assert.rejects(adapter.actExistingChallenge(page,'text',{action:'submit'},'document-2'),/Inspect the current/);assert.deepEqual(f.hits,[]);
  const tiles=await adapter.actExistingChallenge(page,'text',{action:'submit'},'document-1');assert.equal(tiles.stage,'tiles');
  const fresh=await adapter.inspectExistingChallenge(page,'auto','document-1');assert.equal(fresh.requestedDemo,'auto');assert.equal(fresh.detectedDemo,'recaptcha_v2');
  assert.equal((await adapter.actExistingChallenge(page,'auto',{tiles:[2],action:'submit'},'document-1')).state,'verified');assert.deepEqual(f.hits,['anchor','tile:2','verify']);
  await page.goto(f.origin+'/auto-checkbox');
  await assert.rejects(adapter.actExistingChallenge(page,'auto',{action:'submit'},'document-2'),/Inspect the current/);
  const next=await adapter.inspectExistingChallenge(page,'auto','document-2');assert.equal(next.stage,'checkbox');assert.equal(next.attemptedActions,0);
  assert.equal((await adapter.actExistingChallenge(page,'auto',{action:'submit'},'document-2')).stage,'tiles');assert.deepEqual(f.hits,['anchor','tile:2','verify','anchor']);
});
