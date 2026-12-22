import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,cp,mkdir,writeFile,readFile,lstat,rm} from 'node:fs/promises';
const source=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
async function fixture(t,mode){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-check-truth-'));
  for(const file of ['server.mjs','package.json','public','tools','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,file),path.join(root,file),{recursive:true});
  const worker=path.join(root,'controlled-browser.mjs');
  const result={errors:mode==='console-error'?['Controlled renderer exception.']:[],issues:[],failedRequests:mode==='blocked-dependency'?1:0,title:'Offline fixture',...(mode==='blocked-dependency'?{networkFailures:[{url:'https://cdn.example.invalid/layout.js',resourceType:'script',error:'net::ERR_BLOCKED_BY_CLIENT.Inspector',blockedBy:'vanta-browser-policy',reason:'Cross-origin resource blocked in local preview.'}]}:{}),...(mode==='contrast-review'?{contrastChecks:{measured:4,unmeasured:1,failed:0},contrastReview:[{selector:'.gradient',reason:'gradient needs rendered review'}]}:{})};
  await writeFile(worker,`let raw='';for await(const chunk of process.stdin)raw+=chunk;const input=JSON.parse(raw);if(input.kind!=='visual')throw Error('Unexpected browser action');process.stdout.write(JSON.stringify(${JSON.stringify(mode==='unavailable'?{ok:false,error:'Controlled browser executable is unavailable.'}:{ok:true,result})}));`);
  const folder=path.join(root,'projects/check-fixture');await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'vanta.project.json'),JSON.stringify({version:1,projectType:'website'}));
  await writeFile(path.join(folder,'index.html'),'<!doctype html><title>Offline fixture</title>\n<h1>Local check fixture</h1>'+ (mode==='blocked-dependency'?'\n<script src="https://cdn.example.invalid/layout.js"></script>':''));
  await writeFile(path.join(folder,'app.js'),'console.log("valid source");\n');
  const requests=[];
  const mock=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b'}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);
    const calls=body.messages.some(message=>message.role==='tool')?[]:[{function:{name:'site_check',arguments:{project:'check-fixture'}}}];
    res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:calls.length?'':'Read the actual check result.',...(calls.length?{tool_calls:calls}:{})},done:true})+'\n');
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const port=await freePort(),base='http://127.0.0.1:'+port;
  const app=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,PORT:String(port),OPEN_BROWSER:'0',VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,VANTA_BROWSER_WORKER:worker,OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPENAI_API_KEY:''}});
  let logs='';app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{
    if(app.exitCode===null){app.kill();await Promise.race([new Promise(resolve=>app.once('exit',resolve)),wait(3000)]);}
    mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
    assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-check-truth-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  async function api(route,body){const res=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});assert.ok(res.ok,await res.clone().text());return res;}
  let ready=false;for(let i=0;i<100;i++){try{await api('/api/teams');ready=true;break;}catch{}await wait(50);}assert.ok(ready,logs);
  const session=(await (await api('/api/sessions',{model:'qwen3:14b'})).json()).session;
  const response=await api('/api/sessions/'+session.id+'/messages',{content:'Inspect the offline check fixture.',model:'qwen3:14b',agent:true,run:false,web:false,computer:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});
  const events=(await response.text()).trim().split('\n').map(JSON.parse),done=events.findLast(event=>event.type==='done');
  const tool=requests.at(-1).messages.filter(message=>message.role==='tool').find(message=>message.tool_name==='site_check');assert.ok(tool);
  return {value:JSON.parse(tool.content),action:done.message.actions.find(action=>action.tool==='site_check'),saved:(await (await api('/api/sessions/'+session.id)).json()).session.messages.at(-1)};
}
test('an unavailable required browser audit remains incomplete with preserved actionable diagnostics',async t=>{
  const {value,action,saved}=await fixture(t,'unavailable');
  assert.equal(value.passed,false);assert.equal(value.success,false);assert.equal(value.status,'incomplete');assert.equal(value.functionalityVerified,false);
  assert.ok(value.checks.some(check=>check.includes('syntax OK')),'Successful source checks remain recorded');
  assert.equal(value.failures.length,0,'An unavailable browser is not a passing or failing browser assertion');
  assert.match(value.requiredUnavailable.join('\n'),/Controlled browser executable is unavailable/);assert.match(value.skipped.join('\n'),/Required browser audit could not run/);
  assert.equal(action.success,false);assert.equal(action.status,'incomplete');assert.match(action.error,/Controlled browser executable is unavailable/);
  assert.deepEqual(saved.actions.find(item=>item.tool==='site_check'),action,'Reload retains the incomplete check and original diagnostic');
});
test('a successful browser audit may pass recorded checks while full feature behavior remains unverified',async t=>{
  const {value,action}=await fixture(t,'success');assert.equal(value.passed,true);assert.equal(value.status,'passed');assert.equal(value.functionalityVerified,false);assert.equal(value.requiredUnavailable.length,0);assert.equal(action.success,true);assert.ok(!action.error);assert.match(value.checks.join('\n'),/Chromium page\/DOM\/console audit passed/);
});
test('a real renderer error still fails the check rather than being classified as unavailable',async t=>{
  const {value,action}=await fixture(t,'console-error');assert.equal(value.passed,false);assert.equal(value.status,'failed');assert.equal(value.requiredUnavailable.length,0);assert.match(value.failures.join('\n'),/Controlled renderer exception/);assert.equal(action.success,false);assert.match(action.error,/Controlled renderer exception/);
});

test('blocked dependencies remain failures with exact source locations and retained diagnostics',async t=>{
 const {value,action,saved}=await fixture(t,'blocked-dependency');
 assert.equal(value.passed,false);assert.equal(value.status,'failed');assert.equal(action.success,false);
 const failure=value.browserAudit.networkFailures[0];assert.equal(failure.blockedBy,'vanta-browser-policy');assert.deepEqual(failure.sourceLocations,[{file:'index.html',line:3}]);
 assert.match(value.failures.join('\n'),/cdn\.example\.invalid\/layout\.js/);assert.match(value.failures.join('\n'),/compiled\/vendored/);
 assert.deepEqual(action.browserAudit,value.browserAudit);assert.deepEqual(saved.actions[0].browserAudit,value.browserAudit);
});

test('complex-background contrast is reported as unmeasured without inventing a numerical failure or accessibility compliance',async t=>{
 const {value,action}=await fixture(t,'contrast-review');
 assert.equal(value.passed,true);assert.equal(value.browserAudit.accessibilityVerified,false);
 assert.equal(value.browserAudit.contrastChecks.unmeasured,1);assert.match(value.warnings.join('\n'),/rendered contrast review/);
 assert.equal(value.failures.length,0);assert.deepEqual(action.warnings,value.warnings);
});
