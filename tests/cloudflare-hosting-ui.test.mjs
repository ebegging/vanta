import {revealControl} from './helpers/ui-controls.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium required',timeout:30000};
const ACCOUNT='a'.repeat(32),NEW_ACCOUNT='b'.repeat(32),TOKEN='fixture-new-cloudflare-token-not-real',SAVED_TOKEN='fixture-saved-token-must-never-render';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const initial=()=>({enabled:false,hasToken:false,accountId:'',status:'unconfigured',verifiedAt:null,wrangler:{installed:false},supported:'Cloudflare DNS and Pages',domainHint:'example.com'});

async function fixture(t,{saved=initial(),holdGet=false,getError=null,clock=false}={}){
  let hosting={...saved},releaseGet=null;
  const calls=[],outside=[],errors=[];
  const behavior={save:null,verify:null,diagnose:null};
  const server=http.createServer(async(req,res)=>{
    const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    if(req.url?.startsWith('/api/hosting/cloudflare')){
      let text='';for await(const bytes of req)text+=bytes;const body=text?JSON.parse(text):undefined;
      calls.push({method:req.method,url:req.url,body});
      if(req.url==='/api/hosting/cloudflare'&&req.method==='GET'){
        if(getError)return json({error:getError},503);
        const snapshot={...hosting,apiToken:SAVED_TOKEN};
        if(holdGet){await new Promise(resolve=>{releaseGet=resolve;});}
        return json(snapshot);
      }
      if(req.url==='/api/hosting/cloudflare'&&req.method==='POST'){
        let result;if(behavior.save){result=await behavior.save(body);if(result?.error)return json({error:result.error},result.status||400);}
        hosting={...hosting,enabled:body.enabled,accountId:body.accountId,hasToken:Boolean(body.apiToken)||hosting.hasToken,status:'verified',verifiedAt:new Date().toISOString()};
        if(result?.connection)hosting={...hosting,...result.connection};
        return json({...hosting,apiToken:SAVED_TOKEN});
      }
      if(req.url==='/api/hosting/cloudflare/verify'&&req.method==='POST'){let result;if(behavior.verify){result=await behavior.verify(body);if(result?.error)return json({error:result.error},result.status||400);}hosting={...hosting,status:'verified',verifiedAt:new Date().toISOString(),...(result?.connection||{})};return json(hosting);}
      if(req.url==='/api/hosting/cloudflare/diagnose'&&req.method==='POST'){const result=behavior.diagnose?await behavior.diagnose(body):{success:true,status:'needs_attention',hostname:body.hostname,message:'Migration not verified.'};if(result?.error)return json({error:result.error},result.httpStatus||503);if(result?.connection)hosting={...hosting,...result.connection};return json(result);}
      if(req.url==='/api/hosting/cloudflare/token'&&req.method==='DELETE'){hosting={...hosting,enabled:false,hasToken:false,status:'unconfigured',verifiedAt:null};return json(hosting);}
      return json({error:'Unexpected Cloudflare request'},400);
    }
    if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:'qwen3:14b',capabilities:['completion','tools']}],loaded:[]},gpu:null});
    if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
    if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
    if(req.url==='/api/speculative')return json({enabled:false,config:{}});
    if(req.url==='/api/sessions')return json({sessions:[]});
    if(req.url==='/api/teams')return json({tasks:[]});
    if(req.url?.startsWith('/api/'))return json({ok:true});
    const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
    if(!file){res.writeHead(404);return res.end();}
    res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(root,'public',file)));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{releaseGet?.();server.closeAllConnections();server.close(resolve);}));
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright'),browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1920,height:1080}});page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
  if(clock)await page.clock.install();
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',async route=>{if(new URL(route.request().url()).origin!==origin){outside.push(route.request().url());return route.abort();}return route.continue();});
  await page.addInitScript(()=>{if(!localStorage.getItem('vanta.settings.v1'))localStorage.setItem('vanta.settings.v1',JSON.stringify({model:'qwen3:14b'}));});
  await page.goto(origin);await page.waitForFunction(()=>document.querySelector('#composer-model')?.options.length===1);
  const readies=()=>calls.filter(c=>c.method==='GET').length;
  async function waitFor(predicate,message){const deadline=Date.now()+5000;while(Date.now()<deadline){if(predicate())return;await wait(10);}throw Error(message);}
  async function secretAbsent(...tokens){const state=await page.evaluate(()=>({body:document.body.textContent,storage:Object.fromEntries(Object.entries(localStorage)),token:document.querySelector('#hosting-api-token').value}));for(const token of tokens){assert.ok(!JSON.stringify(state).includes(token),'A token reached visible content or browser storage');}assert.equal(state.token,'');}
  return {page,calls,behavior,outside,errors,readies,waitFor,secretAbsent,getSaved:()=>hosting,releaseGet:()=>releaseGet?.()};
}

test('Cloudflare settings verify credentials, preserve a blank token, verify saved connection and remove only the saved key',options,async t=>{
  const f=await fixture(t),{page}=f;
  await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Off');
  assert.equal(await page.locator('#hosting-api-token').getAttribute('type'),'password');assert.equal(await page.locator('#hosting-api-token').inputValue(),'');
  assert.match(await page.locator('.hosting-section').textContent(),/domain.*DNS.*built static site/s);assert.match(await page.locator('.hosting-permissions').textContent(),/zone-creation.*Cloudflare Pages → Edit/s);
  await f.secretAbsent(SAVED_TOKEN);
  await (await revealControl(page,'label[for="hosting-enabled"]')).click();await (await revealControl(page,'#hosting-account-id')).fill(ACCOUNT);await (await revealControl(page,'#hosting-api-token')).fill(TOKEN);
  assert.equal(await page.locator('#hosting-state').textContent(),'Unsaved');assert.equal(await page.locator('#hosting-verify').isDisabled(),true);
  await (await revealControl(page,'#hosting-save')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');
  assert.deepEqual(f.calls.find(c=>c.method==='POST').body,{enabled:true,accountId:ACCOUNT,apiToken:TOKEN});
  assert.match(await page.locator('#hosting-config-status').textContent(),/Cloudflare accepted the token.*Settings saved/);assert.equal(await page.locator('#hosting-config-status').getAttribute('data-state'),'success');
  assert.match(await page.locator('#hosting-runtime-status').textContent(),/Pages runner.*not installed.*DNS tools/s);assert.equal(await page.locator('#composer-model').inputValue(),'qwen3:14b');
  await f.secretAbsent(TOKEN,SAVED_TOKEN);
  await (await revealControl(page,'label[for="hosting-enabled"]')).click();await (await revealControl(page,'#hosting-save')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Off');
  const saves=f.calls.filter(c=>c.method==='POST'&&c.url==='/api/hosting/cloudflare');assert.deepEqual(saves[1].body,{enabled:false,accountId:ACCOUNT});assert.equal(f.getSaved().hasToken,true);assert.match(await page.locator('#hosting-config-status').textContent(),/tools are off/);
  await (await revealControl(page,'#hosting-verify')).click();await page.waitForFunction(()=>document.querySelector('#hosting-config-status').textContent.includes('accepted the saved token'));
  assert.deepEqual(f.calls.find(c=>c.url.endsWith('/verify')).body,{});
  await (await revealControl(page,'#hosting-remove-key')).click();await page.waitForFunction(()=>document.querySelector('#hosting-config-status').textContent.includes('token removed'));
  assert.equal(f.getSaved().hasToken,false);assert.equal(f.getSaved().enabled,false);assert.equal(await page.locator('#hosting-account-id').inputValue(),ACCOUNT);assert.equal(await page.locator('#hosting-verify').isDisabled(),true);assert.equal(await page.locator('#hosting-remove-key').isDisabled(),true);
  assert.deepEqual(f.calls.map(c=>[c.method,c.url]),[['GET','/api/hosting/cloudflare'],['POST','/api/hosting/cloudflare'],['POST','/api/hosting/cloudflare'],['POST','/api/hosting/cloudflare/verify'],['DELETE','/api/hosting/cloudflare/token']]);
  await f.secretAbsent(TOKEN,SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('rejected Cloudflare settings keep the old connection, clear the entered token and preserve real errors without HTML execution',options,async t=>{
  const f=await fixture(t,{saved:{...initial(),enabled:true,hasToken:true,accountId:ACCOUNT,status:'verified',verifiedAt:new Date().toISOString(),wrangler:{installed:true,version:'4.51.0'}}}),{page}=f;
  await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');
  let release;f.behavior.save=()=>new Promise(resolve=>{release=resolve;});
  await (await revealControl(page,'#hosting-account-id')).fill(NEW_ACCOUNT);await (await revealControl(page,'#hosting-api-token')).fill(TOKEN);await (await revealControl(page,'#hosting-save')).click();
  await f.waitFor(()=>Boolean(release),'The save request must reach the local fixture');
  assert.equal(await page.locator('#hosting-api-token').inputValue(),'');assert.equal(await page.locator('#hosting-save').isDisabled(),true);assert.equal(await page.locator('#hosting-account-id').isDisabled(),true);assert.equal(await page.locator('#hosting-remove-key').isDisabled(),true);
  await page.locator('#hosting-settings-form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
  release({status:400,error:`Account permission denied for ${TOKEN}. <script>window.cloudflareInjected=true</script>`});
  await page.waitForFunction(()=>document.querySelector('#hosting-config-status').dataset.state==='error');
  assert.match(await page.locator('#hosting-config-status').textContent(),/Account permission denied.*\[redacted\]/);assert.equal(await page.locator('.hosting-section script').count(),0);assert.equal(await page.evaluate(()=>window.cloudflareInjected),undefined);
  assert.equal(await page.locator('#hosting-state').textContent(),'Unsaved');assert.equal(f.getSaved().accountId,ACCOUNT);assert.equal(f.getSaved().hasToken,true);assert.equal(await page.locator('#hosting-verify').isDisabled(),true);assert.equal(await page.locator('#hosting-remove-key').isDisabled(),false);
  await f.secretAbsent(TOKEN,SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a late settings read cannot overwrite verified edits and routine dashboard refreshes do not reverify Cloudflare',options,async t=>{
  const f=await fixture(t,{saved:{...initial(),enabled:true,hasToken:true,accountId:ACCOUNT,status:'verified'},holdGet:true,clock:true}),{page}=f;
  await f.waitFor(()=>f.readies()===1,'The initial saved settings must be read');
  await (await revealControl(page,'label[for="hosting-enabled"]')).click();await (await revealControl(page,'#hosting-account-id')).fill(NEW_ACCOUNT);await (await revealControl(page,'#hosting-api-token')).fill(TOKEN);await (await revealControl(page,'#hosting-save')).click();
  await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');const read=page.waitForResponse(r=>r.url().endsWith('/api/hosting/cloudflare')&&r.request().method()==='GET');f.releaseGet();await read;
  assert.equal(await page.locator('#hosting-account-id').inputValue(),NEW_ACCOUNT);assert.match(await page.locator('#hosting-config-status').textContent(),/accepted the token.*Settings saved/);
  await page.clock.fastForward(21000);await wait(30);
  assert.equal(f.readies(),1);assert.equal(f.calls.filter(c=>c.url.endsWith('/verify')).length,0);assert.equal(await page.locator('#composer-model').inputValue(),'qwen3:14b');
  await f.secretAbsent(TOKEN,SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a settings service failure remains visible and saving a verified connection can recover it',options,async t=>{
  const f=await fixture(t,{getError:'Credential storage unavailable. Original setup error.'}),{page}=f;
  await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Unavailable');assert.match(await page.locator('#hosting-config-status').textContent(),/Credential storage unavailable.*Original setup error/);
  await (await revealControl(page,'label[for="hosting-enabled"]')).click();await (await revealControl(page,'#hosting-account-id')).fill(ACCOUNT);await (await revealControl(page,'#hosting-api-token')).fill(TOKEN);await (await revealControl(page,'#hosting-save')).click();
  await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');assert.match(await page.locator('#hosting-config-status').textContent(),/accepted the token/);
  assert.equal(f.calls.filter(c=>c.method==='GET').length,1);await f.secretAbsent(TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a failed saved-token verification removes the old green badge and a successful retry restores it',options,async t=>{
  const f=await fixture(t,{saved:{...initial(),enabled:true,hasToken:true,accountId:ACCOUNT,status:'verified',verifiedAt:new Date().toISOString()}}),{page}=f;
  await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');
  f.behavior.verify=()=>({error:'Saved token no longer has account access.',status:400});
  await (await revealControl(page,'#hosting-verify')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Needs attention');
  assert.equal(await page.locator('#hosting-state').evaluate(node=>node.classList.contains('online')),false);assert.match(await page.locator('#hosting-config-status').textContent(),/Saved token no longer has account access/);assert.equal(await page.locator('#hosting-config-status').getAttribute('data-state'),'error');
  assert.equal(f.getSaved().hasToken,true);assert.equal(await page.locator('#hosting-verify').isDisabled(),false);
  f.behavior.verify=null;await (await revealControl(page,'#hosting-verify')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');
  assert.equal(await page.locator('#hosting-state').evaluate(node=>node.classList.contains('online')),true);assert.match(await page.locator('#hosting-config-status').textContent(),/accepted the saved token/);
  await f.secretAbsent(SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});


const partial=()=>({...initial(),enabled:true,hasToken:true,accountId:ACCOUNT,status:'verified',verifiedAt:new Date().toISOString(),permissions:{pages:true,zones:true,dnsRecords:false},capabilityErrors:{dnsRecords:{httpStatus:403,code:10000,requiredPermission:'Zone → DNS → Read',message:'Cloudflare API HTTP 403: 10000 Authentication error',apiErrors:[{code:10000,message:'Missing DNS read scope <b>literal text</b>'}]}},dnsRecordsScope:{probed:true,hostname:'example.com'}});
const diagnosis=()=>({success:true,status:'needs_permission',hostname:'example.com',message:'DNS migration is not verified.',zone:{status:'pending',active:false,nameservers:['elsa.ns.cloudflare.com','major.ns.cloudflare.com']},delegation:{observed:[],assigned:['elsa.ns.cloudflare.com','major.ns.cloudflare.com'],matches:false,verified:false,observationAvailable:false,registryNameservers:['etta.ns.cloudflare.com','rohin.ns.cloudflare.com']},registration:{registrarName:'GoDaddy'},dnsRecords:{accessible:false,requiredPermission:'Zone → DNS → Read',httpStatus:403,message:'Cloudflare HTTP 403: 10000 Authentication error'},publicDNS:{answers:{DS:[]},errors:{NS:{code:'SERVFAIL',status:2,message:'Authoritative resolution failed.'}}},dnssec:{status:'observed',dnssec:{status:'disabled'}},hostingVerified:false,registrarTransferVerified:false,blockers:[{code:'dns_permission',message:'DNS record access is missing.',requiredPermission:'Zone → DNS → Read'}],nextSteps:['Preserve required mail records before replacing delegation.','Set the registrar nameservers to the assigned Cloudflare pair.']});

test('partial Cloudflare verification preserves scoped DNS 403 evidence without claiming DNS or write access',options,async t=>{
 const f=await fixture(t,{saved:partial()}),{page}=f;
 await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');
 assert.equal(await page.locator('#hosting-state').evaluate(node=>node.classList.contains('online')),false);
 const text=await page.locator('#hosting-permissions-status').textContent();assert.match(text,/Pages listing · read access verified/);assert.match(text,/Zones listing · read access verified/);assert.match(text,/DNS records · permission missing/);assert.match(text,/HTTP 403.*code 10000.*Authentication error/);assert.match(text,/API 10000 · Missing DNS read scope <b>literal text<\/b>/);assert.equal(await page.locator('#hosting-permissions-status b').count(),0);assert.match(text,/DNS scope · example.com/);assert.match(text,/Read checks do not verify write permission/);
 assert.equal(await page.locator('#hosting-config-status').getAttribute('data-state'),'warning');
 f.behavior.verify=()=>({connection:{permissions:{pages:true,zones:true,dnsRecords:null},capabilityErrors:{},dnsRecordsScope:{probed:false,reason:'No zone was available to probe.'}}});
 await (await revealControl(page,'#hosting-verify')).click();await page.waitForFunction(()=>document.querySelector('#hosting-permissions-status').textContent.includes('DNS records · not checked'));
 assert.equal(await page.locator('#hosting-state').textContent(),'Partially verified');assert.match(await page.locator('#hosting-config-status').textContent(),/Verification is partial/);
 await f.secretAbsent(SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('domain diagnostics runs only on request and renders delegation, permissions, DNSSEC and next steps as safe text',options,async t=>{
 const f=await fixture(t,{saved:partial(),clock:true}),{page}=f;
 await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');
 await page.clock.fastForward(21000);await wait(30);assert.equal(f.calls.filter(c=>c.url.endsWith('/diagnose')).length,0);
 let release;f.behavior.diagnose=()=>new Promise(resolve=>{release=resolve;});await (await revealControl(page,'#hosting-diagnose')).click();await f.waitFor(()=>Boolean(release),'Domain diagnostic request did not reach fixture');
 assert.deepEqual(f.calls.find(c=>c.url.endsWith('/diagnose')).body,{hostname:'example.com'});assert.equal(await page.locator('#hosting-diagnose').isDisabled(),true);assert.equal(await page.locator('#hosting-diagnose-hostname').isDisabled(),true);
 await page.locator('#hosting-diagnose-form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));assert.equal(f.calls.filter(c=>c.url.endsWith('/diagnose')).length,1);
 const result=diagnosis();result.nextSteps.push('<img src=x onerror="window.cloudflareInjected=true">');release(result);
 await page.waitForFunction(()=>document.querySelector('#hosting-diagnosis').textContent.includes('Set the registrar nameservers'));
 const text=await page.locator('#hosting-diagnosis').textContent();assert.match(text,/Assigned Cloudflare nameservers · elsa.*major/);assert.match(text,/Observed DNS nameservers · not available/);assert.match(text,/Registry nameservers \(RDAP\) · etta.*rohin.*not proof of working DNS/);assert.match(text,/DNS record access · permission missing.*Zone → DNS → Read/);assert.match(text,/Cloudflare DNSSEC · disabled/);assert.match(text,/Public DS records · none reported/);assert.match(text,/NS lookup error · SERVFAIL.*Authoritative resolution failed/);assert.match(text,/Current registrar · GoDaddy/);assert.match(text,/Registrar transfer · not completed/);assert.match(text,/Website hosting · not verified/);assert.match(text,/<img src=x/);
 assert.equal(await page.locator('#hosting-diagnosis img').count(),0);assert.equal(await page.evaluate(()=>window.cloudflareInjected),undefined);assert.equal(await page.locator('#hosting-diagnose').isDisabled(),false);assert.equal(await page.locator('#hosting-state').textContent(),'Partially verified');
 assert.deepEqual(f.calls.filter(c=>c.method!=='GET').map(c=>c.url),['/api/hosting/cloudflare/diagnose']);await f.secretAbsent(SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a late diagnostic result cannot replace a new domain or changed connection and original failures remain visible',options,async t=>{
 const f=await fixture(t,{saved:partial()}),{page}=f;await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');
 let release;f.behavior.diagnose=()=>new Promise(resolve=>{release=resolve;});await (await revealControl(page,'#hosting-diagnose')).click();await f.waitFor(()=>Boolean(release),'Held diagnosis not started');
 await (await revealControl(page,'#hosting-account-id')).fill(NEW_ACCOUNT);assert.equal(await page.locator('#hosting-state').textContent(),'Unsaved');release({...diagnosis(),message:'STALE-DIAGNOSIS-MUST-NOT-APPEAR'});await wait(75);
 assert.ok(!(await page.locator('#hosting-diagnosis').textContent()).includes('STALE-DIAGNOSIS-MUST-NOT-APPEAR'));assert.equal(await page.locator('#hosting-account-id').inputValue(),NEW_ACCOUNT);assert.equal(await page.locator('#hosting-diagnose').isDisabled(),true);
 f.behavior.save=()=>({connection:partial()});await (await revealControl(page,'#hosting-save')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');
 f.behavior.diagnose=()=>({error:'Original domain lookup failure <script>window.cloudflareInjected=true</script>',httpStatus:503});await (await revealControl(page,'#hosting-diagnose-hostname')).fill('other.example.com');await (await revealControl(page,'#hosting-diagnose')).click();await page.waitForFunction(()=>document.querySelector('#hosting-diagnosis').dataset.state==='error');
 assert.match(await page.locator('#hosting-diagnosis').textContent(),/Original domain lookup failure <script>/);assert.equal(await page.locator('#hosting-diagnosis script').count(),0);assert.equal(await page.locator('#hosting-diagnose').isDisabled(),false);assert.equal(await page.locator('#hosting-diagnose-hostname').inputValue(),'other.example.com');
 await f.secretAbsent(SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});

test('a late initial connection read cannot overwrite newly verified partial permissions',options,async t=>{
 const f=await fixture(t,{saved:{...initial(),enabled:true,hasToken:true,accountId:ACCOUNT,status:'verified'},holdGet:true}),{page}=f;await f.waitFor(()=>f.readies()===1,'Initial settings request not held');
 f.behavior.save=()=>({connection:partial()});await (await revealControl(page,'#hosting-account-id')).fill(NEW_ACCOUNT);await (await revealControl(page,'#hosting-api-token')).fill(TOKEN);await (await revealControl(page,'#hosting-save')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');
 const read=page.waitForResponse(r=>r.url().endsWith('/api/hosting/cloudflare')&&r.request().method()==='GET');f.releaseGet();await read;await wait(25);
 assert.equal(await page.locator('#hosting-state').textContent(),'Partially verified');assert.match(await page.locator('#hosting-permissions-status').textContent(),/DNS records · permission missing/);assert.equal(f.readies(),1);
 await f.secretAbsent(TOKEN,SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});


test('a requested domain check refreshes its exact saved permission scope once and a failed DS lookup stays unknown',options,async t=>{
 const f=await fixture(t,{saved:{...partial(),permissions:{pages:true,zones:true,dnsRecords:true},capabilityErrors:{}}}),{page}=f;await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Verified');
 const result=diagnosis();result.publicDNS.errors.DS={code:'SERVFAIL',status:2,message:'DS query could not validate.'};result.connection=partial();result.registration.transferLocked=true;result.registration.delegationSigned=true;f.behavior.diagnose=()=>result;
 await (await revealControl(page,'#hosting-diagnose')).click();await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');
 assert.match(await page.locator('#hosting-permissions-status').textContent(),/DNS scope · example.com/);assert.match(await page.locator('#hosting-diagnosis').textContent(),/Public DS records · unavailable; lookup failed/);assert.match(await page.locator('#hosting-diagnosis').textContent(),/Registration transfer lock · on; this is separate from changing nameservers/);assert.match(await page.locator('#hosting-diagnosis').textContent(),/Registry DNSSEC delegation · signed delegation reported; DNS validation still needs checking/);
 assert.equal(f.readies(),2);assert.equal(f.calls.filter(c=>c.url.endsWith('/diagnose')).length,1);assert.equal(f.calls.filter(c=>c.url.endsWith('/verify')).length,0);await f.secretAbsent(SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});


test('an unavailable DNS-record probe is not presented as a confirmed permission denial',options,async t=>{
 const f=await fixture(t,{saved:partial()}),{page}=f;await page.waitForFunction(()=>document.querySelector('#hosting-state').textContent==='Partially verified');const result=diagnosis();result.dnsRecords={accessible:null,status:'needs_setup',message:'Zone lookup failed; DNS records were not queried.'};f.behavior.diagnose=()=>result;
 await (await revealControl(page,'#hosting-diagnose')).click();await page.waitForFunction(()=>document.querySelector('#hosting-diagnosis').textContent.includes('DNS records were not queried'));
 const text=await page.locator('#hosting-diagnosis').textContent();assert.match(text,/DNS record access · not verified/);assert.ok(!text.includes('DNS record access · permission missing'));await f.secretAbsent(SAVED_TOKEN);assert.deepEqual(f.errors,[]);assert.deepEqual(f.outside,[]);
});
