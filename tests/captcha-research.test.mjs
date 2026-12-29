import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,readdir,lstat} from 'node:fs/promises';
import {collectSelfUpdateSources} from '../tools/self-update-sources.mjs';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LOCAL_MODEL='qwen3.8:27b',OPENAI_MODEL='gpt-6.1-sol';
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+q8AAAAASUVORK5CYII=';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const terminal=job=>job&&!['queued','running'].includes(job.status);
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function readBody(req){let raw='';for await(const chunk of req)raw+=chunk;return raw;}
async function until(fn,message,timeout=10000){const limit=Date.now()+timeout;while(Date.now()<limit){const value=await fn();if(value)return value;await wait(25);}throw Error(message);}

const workerSource=`import {createInterface} from 'node:readline';
import {appendFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
const mode=process.env.VANTA_CAPTCHA_FIXTURE_MODE||'verified';
const detectedDemo=process.env.VANTA_CAPTCHA_FIXTURE_DETECTED||'';
const png=${JSON.stringify(PNG)};
let demo='text',acts=0;
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
  const input=JSON.parse(line),action=input.action;
  await appendFile(path.join(process.env.VANTA_HOME,'worker-actions.jsonl'),JSON.stringify(action)+'\\n');
  if(action.kind==='close'){process.stdout.write(JSON.stringify({id:input.id,ok:true,result:{closed:true}})+'\\n');break;}
  if(action.kind==='open'){demo=action.demo;acts=0;}
  if(action.kind==='act')acts++;
  if(mode==='stall')continue;
  if(mode==='error'){process.stdout.write(JSON.stringify({id:input.id,ok:false,error:'Fixture browser failed.'})+'\\n');continue;}
  const result={demo,url:'https://2captcha.com/demo/normal',state:mode==='unsupported'?'unsupported':action.kind==='act'&&mode==='verified'?'verified':'challenge',stage:'text',prompt:'Return a JSON object with the visible text.',actionSchema:{type:'object',properties:{text:{type:'string'}}},imageBase64:mode==='oversized'?'A'.repeat(5000000):png,attemptedActions:action.kind==='act'?1:0};
  if(detectedDemo){result.detectedDemo=detectedDemo;result.detectionEvidence='Observed a visible reCAPTCHA checkbox frame.';}
  if(mode==='detected-checkbox'||mode==='detected-tiles'){
    result.state=acts>=(mode==='detected-tiles'?2:1)?'verified':'challenge';
    result.stage=acts===0?'checkbox':result.state==='verified'?'verified':'tiles';
    result.prompt=result.stage==='tiles'?'Select the matching visible image tiles.':'The visible checkbox is unchecked.';
    result.actionSchema=result.stage==='tiles'?{tiles:'array',action:'submit'}:{action:'submit'};
  }
  if(mode==='unknown'||mode==='ambiguous'){
    result.state='unsupported';result.stage='unavailable';
    result.detectionEvidence=mode==='unknown'?'No supported challenge controls were observed.':'Multiple supported challenge types are visible; no unique target was chosen.';
  }
  if(result.state==='verified')result.evidence='The host page shows an explicit verification success message.';
  if(result.state==='unsupported')result.evidence=result.detectionEvidence||'Fixture challenge layout is unsupported.';
  process.stdout.write(JSON.stringify({id:input.id,ok:true,result})+'\\n');
}
`;

// The fixture has no access to production keys, models, browser profile or jobs.
// Provider requests stay on loopback and the worker is a deterministic child.
async function fixture({mode='verified',detectedDemo='',localError=false,localText='{"text":"abc"}',modelDelay=false,envKey=true,googleEnv=false,vision=true,cloudError=false,finalSaveDelay=false,modelMetadata={}}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-captcha-test-'));
  // Use the bundle's source policy so new server imports are included while
  // user data, credentials, projects, runtimes and caches remain excluded.
  await collectSelfUpdateSources(sourceRoot,{copyTo:dir});
  if(finalSaveDelay){
    // Delay only the isolated copy's terminal JSON write. This recreates slow
    // persistence deterministically without adding a production test switch.
    const file=path.join(dir,'tools/captcha-research.mjs'),source=await readFile(file,'utf8');
    const anchor=/(async function atomicJson\(file,value\)\{\r?\n)/;
    assert.equal([...source.matchAll(new RegExp(anchor.source,'g'))].length,1);
    await writeFile(file,source.replace(anchor,`$1  if(path.basename(file)==='jobs.json'&&Array.isArray(value)&&value.some(job=>!['queued','running'].includes(job.status))){
    await writeFile(path.join(process.env.VANTA_HOME,'final-save-entered.txt'),'waiting');
    while((await readFile(path.join(process.env.VANTA_HOME,'final-save-release.txt'),'utf8').catch(()=>''))!=='release')await pause(10);
  }
`));
    const serverFile=path.join(dir,'server.mjs'),serverSource=await readFile(serverFile,'utf8');
    const cancelRoute="if(req.method==='POST'&&researchMatch[2]==='cancel')return json(res,200,await lab.cancel(researchMatch[1]));";
    assert.equal(serverSource.split(cancelRoute).length,2);
    await writeFile(serverFile,serverSource.replace(cancelRoute,"if(req.method==='POST'&&researchMatch[2]==='cancel'){const pendingCancel=lab.cancel(researchMatch[1]);await writeFile(path.join(process.env.VANTA_HOME,'cancel-arrived.txt'),'queued');return json(res,200,await pendingCancel);}"));
  }
  await writeFile(path.join(dir,'tools/captcha-demo-worker.mjs'),workerSource);
  const localCalls=[],cloudCalls=[];let pendingModel=null;
  const local=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:LOCAL_MODEL,capabilities:vision?['completion','vision']:['completion'],...modelMetadata}]}));
    if(req.url==='/api/show')return res.end(JSON.stringify({capabilities:vision?['completion','vision']:['completion'],details:{family:'qwen35'},...modelMetadata}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    const body=JSON.parse(await readBody(req));localCalls.push(body);
    const respond=()=>{
      if(res.destroyed)return;
      if(localError){res.statusCode=503;return res.end('{"error":"Fixture local vision unavailable."}');}
      const value={message:{role:'assistant',content:localText},done:true,prompt_eval_count:31,eval_count:7,eval_duration:10000000};
      res.end(JSON.stringify(value)+'\n');
    };
    if(modelDelay)pendingModel=respond;else respond();
  });
  const cloud=http.createServer(async(req,res)=>{
    const raw=await readBody(req);let body;try{body=JSON.parse(raw);}catch{body=raw;}
    cloudCalls.push({url:req.url,body,authorization:req.headers.authorization,googleKey:req.headers['x-goog-api-key'],contentType:req.headers['content-type']});
    res.setHeader('Content-Type','application/json');
    if(cloudError){res.statusCode=429;return res.end('{"error":{"message":"Fixture quota failure vanta-test-key"}}');}
    if(req.url.startsWith('/v1beta/models/')){
      const isAudio=body.contents?.[0]?.parts?.some(part=>part.inline_data?.mime_type?.startsWith('audio/'));
      return res.end(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:isAudio?'abc123':'{"text":"abc"}'}]}}],usageMetadata:{promptTokenCount:29,candidatesTokenCount:6}}));
    }
    if(req.url==='/v1/audio/transcriptions')return res.end(JSON.stringify({text:'abc123',usage:{type:'tokens',input_tokens:12,output_tokens:4,total_tokens:16}}));
    if(req.url!=='/v1/responses'){res.statusCode=404;return res.end('{}');}
    res.end(JSON.stringify({id:'resp_demo_fixture',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'{"text":"abc"}'}]}],usage:{input_tokens:41,output_tokens:9,total_tokens:50}}));
  });
  await Promise.all([local,cloud].map(server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))));
  const port=await freePort(),base=`http://127.0.0.1:${port}`;let app,logs='';
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('VANTA_')||/API_KEY|TOKEN|PASSWORD|SECRET/.test(key))delete env[key];
  Object.assign(env,{OPENAI_API_KEY:envKey?'vanta-test-key':'',GOOGLE_API_KEY:googleEnv?'vanta-gemini-test-key':'',GEMINI_API_KEY:'',VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_NODE_BINARY:process.execPath,PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:`http://127.0.0.1:${local.address().port}`,VANTA_OPENAI_TEST_BASE:`http://127.0.0.1:${cloud.address().port}/v1`,VANTA_GEMINI_TEST_BASE:`http://127.0.0.1:${cloud.address().port}/v1beta`,VANTA_CAPTCHA_FIXTURE_MODE:mode,VANTA_CAPTCHA_FIXTURE_DETECTED:detectedDemo});
  async function api(route,method='GET',body,headers={}){const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const raw=await response.arrayBuffer(),bytes=Buffer.from(raw),text=bytes.toString('utf8');let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text,bytes,headers:response.headers};}
  async function start(){app=spawn(process.execPath,[path.join(dir,'server.mjs')],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);await until(async()=>{if(app.exitCode!==null)throw Error(logs);try{return (await api('/api/instance')).status===200;}catch{return false;}},'Fixture did not start: '+logs);}
  async function stop(){
    const owned=app;if(!owned||owned.exitCode!==null||owned.signalCode!==null)return;
    owned.kill('SIGTERM');
    await until(()=>owned.exitCode!==null||owned.signalCode!==null,'The owned fixture server did not exit after termination; cleanup was not attempted.',5000);
  }
  try{await start();}catch(error){await stop();for(const server of [local,cloud])server.closeAllConnections();await Promise.all([local,cloud].map(server=>new Promise(resolve=>server.close(resolve))));throw error;}
  const state=async()=>{const result=await api('/api/captcha-research');assert.equal(result.status,200,result.text);return result.data;};
  const settings=async(value={})=>{const result=await api('/api/captcha-research/settings','POST',{enabled:true,provider:'ollama',localModel:LOCAL_MODEL,...value});assert.equal(result.status,200,result.text);return result.data;};
  const run=async(value={})=>{const result=await api('/api/captcha-research/jobs','POST',{demo:'text',...value});assert.equal(result.status,202,result.text);assert.ok(result.data.job?.id,result.text);return result.data.job;};
  const finished=async id=>until(async()=>{const job=(await state()).jobs.find(job=>job.id===id);return terminal(job)?job:false;},'Research job did not reach a terminal state. '+logs);
  const actions=async()=>{try{return (await readFile(path.join(dir,'worker-actions.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch{return [];}};
  async function cleanup(){
    await stop();for(const server of [local,cloud])server.closeAllConnections();await Promise.all([local,cloud].map(server=>new Promise(resolve=>server.close(resolve))));
    assert.equal(path.dirname(path.resolve(dir)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(dir).startsWith('vanta-captcha-test-'));
    const info=await lstat(dir);assert.equal(info.isSymbolicLink(),false);assert.equal(info.isDirectory(),true);
    await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
  return {dir,base,api,state,settings,run,finished,actions,localCalls,cloudCalls,releaseModel:()=>pendingModel?.(),releaseFinalSave:()=>writeFile(path.join(dir,'final-save-release.txt'),'release'),restart:async()=>{await stop();await start();},cleanup};
}

test('research is optional, disabled by default, and does not launch a provider or browser',async t=>{
  const f=await fixture();t.after(f.cleanup);const state=await f.state();
  assert.equal(state.settings.enabled,false);assert.equal(state.settings.provider,'ollama');assert.ok(state.demos.length>=4);
  assert.equal(state.demos[0].id,'auto');
  const reply=await f.api('/api/captcha-research/jobs','POST',{demo:'text'});assert.ok(reply.status>=400&&reply.status<500,reply.text);
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);assert.deepEqual(await f.actions(),[]);
});

test('a local research run requires verified page evidence and records isolated usage and screenshot',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.settings();const started=await f.run();const job=await f.finished(started.id);
  assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.result?.verified,true);assert.match(job.result?.evidence||job.message,/success|verif/i);
  assert.equal(job.provider,'ollama');assert.equal(job.model,LOCAL_MODEL);assert.equal(job.modelCalls,1);assert.equal(f.localCalls.length,1);assert.equal(f.cloudCalls.length,0);
  const vision=f.localCalls[0];assert.equal(vision.model,LOCAL_MODEL);assert.ok(vision.messages.some(message=>message.images?.includes(PNG)));
  assert.equal(job.usage.inputTokens,31);assert.equal(job.usage.outputTokens,7);assert.ok(job.endedAt);assert.ok(job.startedAt);
  const actions=await f.actions();assert.equal(actions.filter(a=>a.kind==='act').length,1);assert.deepEqual(actions.find(a=>a.kind==='act').response,{text:'abc'});
  assert.ok(!JSON.stringify(await f.state()).includes(PNG),'Raw image data must not inflate job listings.');
  const screenshot=await f.api(job.screenshotUrl||`/api/captcha-research/jobs/${job.id}/screenshot`);assert.equal(screenshot.status,200);assert.equal(screenshot.headers.get('content-type'),'image/png');assert.equal(screenshot.bytes.toString('base64'),PNG);
});

test('automatic and mismatched requests persist detection and complete the observed stage transitions',async t=>{
  const f=await fixture({mode:'detected-tiles',detectedDemo:'recaptcha_v2',localText:'{"tiles":[0,4,8],"action":"submit"}'});t.after(f.cleanup);await f.settings();
  const ids=[];
  for(const requested of [undefined,'auto','text']){
    const target='https://research.example/challenge';
    const response=await f.api('/api/captcha-research/jobs','POST',{url:target,...(requested===undefined?{}:{demo:requested})});
    assert.equal(response.status,202,response.text);const job=await f.finished(response.data.job.id);ids.push(job.id);
    assert.equal(job.demo,requested??'auto');assert.equal(job.detectedDemo,'recaptcha_v2');assert.match(job.detectionEvidence,/visible reCAPTCHA checkbox/);
    assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.result.verified,true);assert.equal(job.cleanupComplete,true);
    assert.equal(job.modelCalls,1,'Only the image task needs inference; opening the observed checkbox does not.');
    assert.equal(job.provider,'ollama');assert.equal(job.model,LOCAL_MODEL);assert.ok(job.events.some(event=>/detect/i.test(event.message)&&/reCAPTCHA/i.test(event.message)));
  }
  assert.equal(f.localCalls.length,3);assert.equal(f.cloudCalls.length,0);
  const actions=await f.actions();assert.deepEqual(actions.filter(action=>action.kind==='open').map(action=>action.demo),['auto','auto','text']);
  assert.deepEqual(actions.filter(action=>action.kind==='act').map(action=>action.response),Array.from({length:3},()=>[{action:'submit'},{tiles:[0,4,8],action:'submit'}]).flat());
  await f.restart();const restored=await f.state();
  for(const id of ids){const job=restored.jobs.find(item=>item.id===id);assert.equal(job.detectedDemo,'recaptcha_v2');assert.match(job.detectionEvidence,/visible reCAPTCHA checkbox/);assert.equal(job.result.verified,true);}
  assert.equal(f.localCalls.length,3,'Restoring detected run history must not re-execute it.');
});

test('an observed checkbox that verifies immediately completes without a vision call',async t=>{
  const f=await fixture({mode:'detected-checkbox',detectedDemo:'recaptcha_v2'});t.after(f.cleanup);await f.settings();
  const job=await f.finished((await f.run({demo:'auto',url:'https://research.example/challenge'})).id);
  assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.result.verified,true);assert.equal(job.detectedDemo,'recaptcha_v2');
  assert.equal(job.modelCalls,0);assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);
  assert.deepEqual((await f.actions()).filter(action=>action.kind==='act').map(action=>action.response),[{action:'submit'}]);
});

test('a checkbox stage without validated detection does not use automatic interaction',async t=>{
  const f=await fixture({mode:'detected-checkbox',localText:'{"action":"submit"}'});t.after(f.cleanup);await f.settings();
  const job=await f.finished((await f.run({demo:'auto'})).id);
  assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.result.verified,true);assert.equal(job.modelCalls,1);assert.equal(f.localCalls.length,1);
  assert.equal(job.detectedDemo??null,null);
});

test('unknown and ambiguous automatic detection stay unverified without model calls or browser actions',async t=>{
  for(const mode of ['unknown','ambiguous']){
    const f=await fixture({mode});t.after(f.cleanup);await f.settings();const job=await f.finished((await f.run({demo:'auto',url:'https://research.example/challenge'})).id);
    assert.equal(job.status,'unverified',JSON.stringify(job));assert.equal(job.result.verified,false);assert.equal(job.detectedDemo??null,null);
    assert.match(job.detectionEvidence,mode==='unknown'?/No supported challenge/:/Multiple supported challenge/);
    assert.equal(job.modelCalls,0);assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);assert.equal((await f.actions()).filter(action=>action.kind==='act').length,0);
  }
});

test('invalid detected challenge metadata fails before inference or interaction',async t=>{
  const f=await fixture({mode:'detected-checkbox',detectedDemo:'audio'});t.after(f.cleanup);await f.settings();
  const job=await f.finished((await f.run({demo:'auto'})).id);
  assert.equal(job.status,'failed',JSON.stringify(job));assert.notEqual(job.result?.verified,true);assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);
  assert.equal((await f.actions()).filter(action=>action.kind==='act').length,0);assert.match(job.message,/detect|challenge type/i);
});

test('terminal research results publish only after final persistence and cleanup, preserving late cancellation and immediate reuse',async t=>{
  for(const [expected,options] of [['completed',{}],['failed',{localError:true}]]){
    const f=await fixture({...options,finalSaveDelay:true});t.after(async()=>{await f.releaseFinalSave();await f.cleanup();});
    await f.settings();const started=await f.run();
    await until(async()=>Boolean(await readFile(path.join(f.dir,'final-save-entered.txt'),'utf8').catch(()=>'')),'The controlled terminal write did not begin.');
    const held=(await f.state()).jobs.find(job=>job.id===started.id);
    assert.equal(held.status,'running','A terminal result must not escape while final persistence is blocked.');
    assert.equal(held.endedAt,null);assert.notEqual(held.result?.verified,true);
    assert.equal((await f.api('/api/instance')).data.busy.research,1,'The active slot remains owned while finalizing.');
    let cancelFinished=false;
    const lateCancel=f.api(`/api/captcha-research/jobs/${started.id}/cancel`,'POST',{}).finally(()=>{cancelFinished=true;});
    await until(async()=>Boolean(await readFile(path.join(f.dir,'cancel-arrived.txt'),'utf8').catch(()=>'')),'The late cancellation did not reach the controlled finalization barrier.');
    assert.equal(cancelFinished,false,'Cancellation must wait behind the terminal persistence commit.');
    await f.releaseFinalSave();const finished=await f.finished(started.id),cancelled=await lateCancel;
    assert.equal(finished.status,expected,JSON.stringify(finished));assert.ok(finished.endedAt);assert.equal(finished.cleanupComplete,true);assert.equal(cancelled.status,200);assert.equal(cancelled.data.job.status,expected,'Late cancellation cannot erase a finalized outcome.');
    if(expected==='completed')assert.equal(finished.result.verified,true);else assert.match(finished.message,/Fixture local vision unavailable/);
    const history=JSON.parse(await readFile(path.join(f.dir,'data/captcha-research/jobs.json'),'utf8')),saved=history.find(job=>job.id===started.id);
    assert.equal(saved.status,expected);assert.equal(saved.endedAt,finished.endedAt,'A late cancel must not overwrite durable history with a running snapshot.');
    const next=await f.run(),nextFinished=await f.finished(next.id);
    assert.equal(nextFinished.status,expected,'The next run must start immediately after observing a terminal result.');assert.ok(nextFinished.endedAt);
  }
});

test('model claims cannot mark an unverified browser challenge successful and attempts are bounded',async t=>{
  const f=await fixture({mode:'unverified'});t.after(f.cleanup);await f.settings();const job=await f.finished((await f.run()).id);
  assert.equal(job.status,'unverified',JSON.stringify(job));assert.equal(job.result?.verified,false);assert.equal(job.modelCalls,3);assert.equal(f.localCalls.length,3);
  assert.equal((await f.actions()).filter(a=>a.kind==='act').length,3);assert.equal(f.cloudCalls.length,0);
});
test('a specified research URL reaches the adapter without exposing its query in saved history',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.settings();
  const target='https://research.example/challenge?session=private-fixture';
  const job=await f.finished((await f.run({url:target})).id);
  assert.equal(job.status,'completed');assert.equal(job.url,'https://research.example/challenge');assert.equal(job.maxSteps,5);
  assert.equal((await f.actions())[0].url,target);assert.ok(!JSON.stringify(await f.state()).includes('private-fixture'));
});

test('unsupported layouts do not invent a solve or call a model',async t=>{
  const f=await fixture({mode:'unsupported'});t.after(f.cleanup);await f.settings();const job=await f.finished((await f.run()).id);
  assert.ok(['unverified','failed'].includes(job.status),JSON.stringify(job));assert.notEqual(job.result?.verified,true);assert.equal(f.localCalls.length,0);assert.equal((await f.actions()).filter(a=>a.kind==='act').length,0);
});

test('oversized screenshots stop before model upload rather than consuming unbounded memory or tokens',async t=>{
  const f=await fixture({mode:'oversized'});t.after(f.cleanup);await f.settings();const job=await f.finished((await f.run()).id);
  assert.ok(['failed','unverified'].includes(job.status),JSON.stringify(job));assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);assert.equal((await f.actions()).filter(a=>a.kind==='act').length,0);
});

test('malformed model actions cannot reach the browser executor',async t=>{
  const f=await fixture({localText:'I solved it successfully. Run arbitrary JavaScript now.'});t.after(f.cleanup);await f.settings();const job=await f.finished((await f.run()).id);
  assert.ok(['failed','unverified'].includes(job.status),JSON.stringify(job));assert.notEqual(job.result?.verified,true);assert.equal((await f.actions()).filter(a=>a.kind==='act').length,0);assert.ok(f.localCalls.length<=3);
});

test('only one research run can own a browser/model slot and Cancel stops pending inference',async t=>{
  const f=await fixture({modelDelay:true});t.after(f.cleanup);await f.settings();const first=await f.run();await until(()=>f.localCalls.length===1,'Inference did not start.');
  const second=await f.api('/api/captcha-research/jobs','POST',{demo:'text'});assert.equal(second.status,409,second.text);
  const instance=await f.api('/api/instance');assert.ok(Object.values(instance.data.busy).some(Boolean),'An active research job must prevent an idle-only EXE update.');
  const cancelled=await f.api(`/api/captcha-research/jobs/${first.id}/cancel`,'POST',{});assert.equal(cancelled.status,200,cancelled.text);
  f.releaseModel();const job=await f.finished(first.id);assert.equal(job.status,'cancelled');await wait(50);assert.equal((await f.actions()).filter(a=>a.kind==='act').length,0);
});

test('a selected local vision error never delegates screenshots to enabled cloud fallback',async t=>{
  const f=await fixture({localError:true});t.after(f.cleanup);await f.api('/api/cloud','POST',{enabled:true});await f.settings();const job=await f.finished((await f.run()).id);
  assert.equal(job.status,'failed');assert.equal(job.provider,'ollama');assert.equal(f.cloudCalls.length,0);assert.ok(f.localCalls.length<=3);assert.equal((await f.actions()).filter(a=>a.kind==='act').length,0);
});

test('local research rejects an Ollama cloud model rather than silently leaving the machine',async t=>{
  const f=await fixture();t.after(f.cleanup);const changed=await f.api('/api/captcha-research/settings','POST',{enabled:true,provider:'ollama',localModel:'deepseek-v4.1-flash:1017-cloud'});
  if(changed.status===200){const run=await f.api('/api/captcha-research/jobs','POST',{demo:'text'});if(run.status===202)assert.equal((await f.finished(run.data.job.id)).status,'failed');else assert.ok(run.status>=400&&run.status<500,run.text);}else assert.ok(changed.status>=400&&changed.status<500,changed.text);
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('a non-vision local model is rejected without making a blind image request',async t=>{
  const f=await fixture({vision:false});t.after(f.cleanup);await f.settings();const run=await f.api('/api/captcha-research/jobs','POST',{demo:'text'});
  if(run.status===202)assert.equal((await f.finished(run.data.job.id)).status,'failed');else assert.ok(run.status>=400&&run.status<500,run.text);
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);
});

test('local vision aliases with nested remote metadata or a cloud provider never send an image',async t=>{
 for(const modelMetadata of [{details:{remote_host:'https://example.invalid'}},{details:{remote_model:'remote'}},{provider:'ollama-cloud'}])await t.test(JSON.stringify(modelMetadata),async t=>{
  const f=await fixture({modelMetadata});t.after(f.cleanup);await f.settings();assert.equal((await f.state()).providers.ollama.models.some(model=>model.name===LOCAL_MODEL),false);const result=await f.api('/api/captcha-research/jobs','POST',{demo:'text'});
  if(result.status===202){const job=await f.finished(result.data.job.id);assert.equal(job.status,'failed');assert.match(job.error,/installed local Ollama model/);}
  else{assert.ok(result.status>=400&&result.status<500,result.text);assert.match(result.text,/installed local Ollama model/);}
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);assert.equal((await f.actions()).filter(action=>action.kind==='act').length,0);
 });
});

test('OpenAI research requires existing cloud opt-in and then reuses the selected encrypted-key configuration',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.settings({provider:'openai',openaiModel:OPENAI_MODEL});
  const blocked=await f.api('/api/captcha-research/jobs','POST',{demo:'text'});if(blocked.status===202)assert.equal((await f.finished(blocked.data.job.id)).status,'failed');else assert.ok(blocked.status>=400&&blocked.status<500,blocked.text);
  assert.equal(f.cloudCalls.length,0);await f.api('/api/cloud','POST',{enabled:true});const job=await f.finished((await f.run()).id);
  assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.provider,'openai');assert.equal(job.model,OPENAI_MODEL);assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,1);
  const call=f.cloudCalls[0];assert.equal(call.authorization,'Bearer vanta-test-key');assert.equal(call.body.model,OPENAI_MODEL);assert.ok(JSON.stringify(call.body.input).includes('data:image/png;base64,'+PNG));assert.equal(call.body.store,false);
  assert.equal(job.usage.inputTokens,41);assert.equal(job.usage.outputTokens,9);const usage=(await f.api('/api/cloud')).data.usage;assert.ok(usage.requests>=1);assert.ok(usage.inputTokens>=41);
});

test('cloud provider failures remain actionable and never disclose the configured API key',async t=>{
  const f=await fixture({cloudError:true});t.after(f.cleanup);await f.api('/api/cloud','POST',{enabled:true});await f.settings({provider:'openai',openaiModel:OPENAI_MODEL});const job=await f.finished((await f.run()).id);
  assert.equal(job.status,'failed');assert.equal(f.cloudCalls.length,1);assert.ok(!JSON.stringify(await f.state()).includes('vanta-test-key'));assert.equal(f.localCalls.length,0);
});

test('Gemini image research stays on the chosen provider and records actual usage',async t=>{
  const f=await fixture({googleEnv:true});t.after(f.cleanup);await f.settings({provider:'gemini',geminiModel:'gemini-2.5-flash'});const job=await f.finished((await f.run()).id);
  assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.provider,'gemini');assert.equal(job.model,'gemini-2.5-flash');assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,1);
  const call=f.cloudCalls[0];assert.equal(call.url,'/v1beta/models/gemini-2.5-flash:generateContent');assert.equal(call.googleKey,'vanta-gemini-test-key');assert.equal(call.authorization,undefined);assert.ok(call.body.contents[0].parts.some(part=>part.inline_data?.mime_type==='image/png'&&part.inline_data.data===PNG));
  assert.equal(job.usage.inputTokens,29);assert.equal(job.usage.outputTokens,6);assert.ok(!JSON.stringify(await f.state()).includes('vanta-gemini-test-key'));
});

test('Gemini audio uses the same explicit provider and reports transcription without site verification',async t=>{
  const f=await fixture({googleEnv:true});t.after(f.cleanup);await f.settings({provider:'gemini',geminiModel:'gemini-2.5-flash'});
  const job=await f.finished((await f.run({demo:'audio',audio:{base64:'UklGRgAAAABXQVZF',mimeType:'audio/wav',fileName:'fixture.wav'}})).id);
  assert.equal(job.status,'completed');assert.equal(job.result.transcription,'abc123');assert.equal(job.result.verified,false);assert.equal(f.cloudCalls.length,1);assert.equal(f.localCalls.length,0);assert.deepEqual(await f.actions(),[]);
  assert.ok(f.cloudCalls[0].body.contents[0].parts.some(part=>part.inline_data?.mime_type==='audio/wav'));
});

test('audio uploads are type/size checked and local vision is never passed audio',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.settings();
  for(const audio of [{base64:'not base64!',mimeType:'audio/wav',fileName:'fixture.wav'},{base64:'YWJj',mimeType:'text/html',fileName:'fixture.html'}]){const result=await f.api('/api/captcha-research/jobs','POST',{demo:'audio',audio});assert.ok(result.status>=400&&result.status<500,result.text);}
  const localAudio=await f.api('/api/captcha-research/jobs','POST',{demo:'audio',audio:{base64:'UklGRgAAAABXQVZF',mimeType:'audio/wav',fileName:'fixture.wav'}});
  if(localAudio.status===202)assert.equal((await f.finished(localAudio.data.job.id)).status,'failed');else assert.ok(localAudio.status>=400&&localAudio.status<500,localAudio.text);
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);assert.equal((await f.actions()).length,0);
});

test('audio transcription is labeled as text output and never a verified browser CAPTCHA',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.api('/api/cloud','POST',{enabled:true});await f.settings({provider:'openai',openaiModel:OPENAI_MODEL});
  const job=await f.finished((await f.run({demo:'audio',audio:{base64:'UklGRgAAAABXQVZF',mimeType:'audio/wav',fileName:'fixture.wav'}})).id);
  assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.result.transcription,'abc123');assert.notEqual(job.result.verified,true);assert.equal(f.localCalls.length,0);
  assert.equal(f.cloudCalls.length,1);assert.equal(f.cloudCalls[0].url,'/v1/audio/transcriptions');assert.match(f.cloudCalls[0].contentType,/multipart\/form-data/);assert.deepEqual(await f.actions(),[]);
});

test('completed research history and enabled settings survive a clean restart without rerunning jobs',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.settings();const job=await f.finished((await f.run()).id);await f.restart();const state=await f.state();
  assert.equal(state.settings.enabled,true);assert.equal(state.settings.localModel,LOCAL_MODEL);const restored=state.jobs.find(item=>item.id===job.id);assert.equal(restored.status,'completed');assert.deepEqual(restored.result,job.result);assert.equal(f.localCalls.length,1);
});

test('an interrupted research run is restored as stopped rather than silently resumed after restart',async t=>{
  const f=await fixture({modelDelay:true});t.after(f.cleanup);await f.settings();const job=await f.run();await until(()=>f.localCalls.length===1,'Inference did not start.');await f.restart();const state=await f.state(),restored=state.jobs.find(item=>item.id===job.id);
  assert.ok(restored);assert.ok(terminal(restored));assert.notEqual(restored.status,'completed');assert.equal(f.localCalls.length,1);assert.equal((await f.actions()).filter(a=>a.kind==='act').length,0);
});

test('demo IDs and same-origin mutations are checked before starting any work',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.settings();
  for(const demo of ['https://evil.example','../text','arbitrary','']){const result=await f.api('/api/captcha-research/jobs','POST',{demo,url:'https://evil.example'});assert.ok(result.status>=400&&result.status<500,result.text);}
  const hostile=await f.api('/api/captcha-research/settings','POST',{enabled:true},{Origin:'https://evil.example'});assert.equal(hostile.status,403);
  assert.equal(f.localCalls.length,0);assert.equal(f.cloudCalls.length,0);assert.deepEqual(await f.actions(),[]);
});

test('Gemini research keys are encrypted on Windows and omitted from every public response',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture();t.after(f.cleanup);const secret='fixture-gemini-private-key-123456';await f.settings({provider:'gemini',geminiModel:'gemini-2.5-flash',googleApiKey:secret});
  const state=await f.state();assert.equal(state.providers.gemini.keyStored,true);assert.ok(!JSON.stringify(state).includes(secret));assert.ok(!JSON.stringify(state.settings).includes('encrypted'));
  const walk=async folder=>{let text='';for(const entry of await readdir(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);if(entry.isDirectory())text+=await walk(file);else if(entry.name.endsWith('.json'))text+=await readFile(file,'utf8');}return text;};
  assert.ok(!(await walk(path.join(f.dir,'data'))).includes(secret),'A saved cloud key must never remain as plaintext.');await f.restart();assert.equal((await f.state()).providers.gemini.keyStored,true);assert.equal(f.cloudCalls.length,0);
});
