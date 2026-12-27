import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,writeFile,readdir,mkdir,cp,rm,stat} from 'node:fs/promises';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const chromium=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&chromium&&(await stat(chromium).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium is required; set VANTA_RUNTIME_ROOT and VANTA_CHROMIUM_EXECUTABLE.'};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
async function until(check,message,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){const value=await check();if(value)return value;await wait(50);}throw Error(message);}
const call=argumentsValue=>({function:{name:'browser_automate',arguments:argumentsValue}});
function ref(result,id){const control=result.controls?.find(item=>item.id===id);assert.ok(control?.ref,`Missing ${id}: ${JSON.stringify(result.controls)}`);return control.ref;}

async function fixture(t,{failTerminalResearchSave=false,vision=false}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-browser-session-'));
  for(const file of ['server.mjs','tools','public','package.json']){
    const target=path.join(dir,file);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(sourceRoot,file),target,{recursive:true});
  }
  if(failTerminalResearchSave){
    // Fault only the disposable manager copy after real widget verification;
    // production sources and the browser's successful action remain untouched.
    const manager=path.join(dir,'tools/captcha-research.mjs'),source=await readFile(manager,'utf8');
    const marker='try{await saveJobs(finalJob);}catch(error)';
    assert.equal(source.split(marker).length,2,'Terminal persistence injection must match exactly once.');
    await writeFile(manager,source.replace(marker,"try{if(finalJob.status==='completed')throw Error('Fixture terminal research persistence failed.');await saveJobs(finalJob);}catch(error)"));
  }
  const hits=[],loads=[],captured=[],plans=new Map(),visionRequests=[];let holdVision=false;
  const website=http.createServer(async(req,res)=>{
    if(req.url==='/hit'){let body='';for await(const chunk of req)body+=chunk;hits.push(body);res.writeHead(204);return res.end();}
    loads.push(req.url);res.setHeader('Content-Type','text/html');
    if(req.url==='/transition-game')return res.end('<!doctype html><title>Transition fixture</title><button id="check" onclick="this.disabled=true;setTimeout(()=>{this.textContent=\'NEXT STAGE\';this.disabled=false;this.onclick=()=>{this.remove();document.body.append(\'NICE, HUMAN! Final completion\');fetch(\'/hit\',{method:\'POST\',body:\'transition-final\'})}},1200)">CHECK</button>');
    if(req.url==='/completion-game')return res.end('<!doctype html><title>Completion fixture</title><p id="state">NICE! READY FOR THE NEXT?</p><button id="next" onclick="this.remove();document.querySelector(\'#state\').textContent=\'NICE, HUMAN! Final completion\';fetch(\'/hit\',{method:\'POST\',body:\'final-stage\'})">NEXT STAGE</button>');
    if(req.url==='/captcha-anchor')return res.end('<div id="recaptcha-anchor" role="checkbox" aria-checked="false" style="padding:30px" onclick="this.setAttribute(\'aria-checked\',\'true\');parent.document.querySelector(\'#status\').textContent=\'Verified in this session\';fetch(\'/hit\',{method:\'POST\',body:\'challenge\'})">Verify checkbox</div>');
    if(req.url==='/captcha')return res.end('<!doctype html><title>Research session fixture</title><script>document.cookie="proof=kept;path=/"</script><p id="status">Unverified</p><iframe title="reCAPTCHA" src="/captcha-anchor"></iframe><button id="after" onclick="fetch(\'/hit\',{method:\'POST\',body:\'after:\'+document.cookie})">Continue task</button><button data-action="demo_action" onclick="fetch(\'/hit\',{method:\'POST\',body:\'unrequested-form-submission\'})">Check</button>');
    if(req.url==='/captcha-image')return res.end('<!doctype html><title>Research image fixture</title><iframe title="reCAPTCHA" src="/captcha-anchor"></iframe><iframe title="recaptcha challenge" src="/captcha-grid"></iframe>');
    if(req.url==='/captcha-grid')return res.end('<p>Select the matching tiles.</p><table class="rc-imageselect-table-33"><tbody>'+Array.from({length:3},()=>'<tr>'+Array.from({length:3},()=>'<td style="width:80px;height:40px;background:#ccc">Image</td>').join('')+'</tr>').join('')+'</tbody></table><button id="recaptcha-verify-button">Verify</button>');
    res.end(`<!doctype html><title>Session fixture</title><style>body{font:16px sans-serif;padding:24px}button{margin:8px}</style><body>
      <h1>Session fixture</h1><p id="state">No actions yet</p>
      <button id="menu" onclick="document.getElementById('choices').hidden=false;record('menu')">Open menu</button>
      <div id="choices" hidden><button id="choice" onclick="record('choice')">Menu choice</button></div>
      <button id="tail" onclick="record('tail')">Tail action</button>
      <script>window.actions=[];function record(name){window.actions.push(name);document.getElementById('state').textContent='Actions: '+window.actions.join(', ');fetch('/hit',{method:'POST',body:name});}</script>`);
  });await new Promise(resolve=>website.listen(0,'127.0.0.1',resolve));
  const pageUrl=`http://127.0.0.1:${website.address().port}/fixture`;
  const model=http.createServer(async(req,res)=>{
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:vision?['completion','vision']:['completion']}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url==='/api/show')return res.end('{"capabilities":["completion","vision"]}');
    if(req.url!=='/api/chat'){res.writeHead(404);return res.end('{}');}
    try{
      let raw='';for await(const chunk of req)raw+=chunk;const request=JSON.parse(raw);
      if(request.stream===false&&request.messages[0]?.images){visionRequests.push(request);if(holdVision)return;return res.end(JSON.stringify({message:{content:'{"action":"submit"}'},done:true,prompt_eval_count:20,eval_count:5}));}
      const lastUser=request.messages.findLastIndex(item=>item.role==='user'),prompt=request.messages[lastUser]?.content;
      const results=request.messages.slice(lastUser+1).filter(item=>item.role==='tool'&&item.tool_name==='browser_automate').map(item=>JSON.parse(item.content));
      captured.push({prompt,request,results});
      const tool=await plans.get(prompt)?.(results,request);
      res.setHeader('Content-Type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:tool?'':'The fixture browser results are recorded.',...(tool?{tool_calls:[tool]}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
    }catch(error){res.writeHead(500);res.end(JSON.stringify({error:error.message}));}
  });await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  // Log worker PIDs only in this disposable fixture so deletion/cancellation can
  // verify the actual worker exits without exposing a production process API.
  const workerLog=path.join(dir,'browser-workers.jsonl'),wrapper=path.join(dir,'worker-wrapper.mjs');
  await writeFile(wrapper,`import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(workerLog)},JSON.stringify({pid:process.pid})+'\\n');await import(${JSON.stringify(pathToFileURL(path.join(sourceRoot,'tools/browser-worker.mjs')).href)});`);
  let logs='',identity;
  const child=spawn(process.execPath,[path.join(dir,'server.mjs')],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_BUILD_ID:'',VANTA_NODE_BINARY:process.execPath,VANTA_BROWSER_WORKER:wrapper,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:chromium,OPEN_BROWSER:'0',OPENAI_API_KEY:'',BRAVE_SEARCH_API_KEY:'',PORT:'0',OLLAMA_BASE:`http://127.0.0.1:${model.address().port}`},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{
    if(identity){try{await fetch(`http://127.0.0.1:${identity.port}/api/instance/shutdown`,{method:'POST',headers:{Authorization:'Bearer '+identity.controlToken,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(3000)});}catch{}}
    for(let i=0;i<50&&child.exitCode===null;i++)await wait(100);if(child.exitCode===null)child.kill();
    for(const server of [website,model]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  });
  await until(async()=>{if(child.exitCode!==null)throw Error(logs);try{const record=JSON.parse(await readFile(path.join(dir,'.vanta-runtime/instance.json'),'utf8'));if(record.status==='ready'){identity=record;return true;}}catch{}},'Fixture server never started: '+logs);
  const base=`http://127.0.0.1:${identity.port}`;
  async function api(route,{method='GET',body}={}){const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(65000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{}return {status:response.status,data,text};}
  async function create(){const response=await api('/api/sessions',{method:'POST',body:{model:'qwen3:14b'}});assert.equal(response.status,201,response.text);return response.data.session.id;}
  async function chat(id,prompt){const reply=await api(`/api/sessions/${id}/messages`,{method:'POST',body:{content:prompt,model:'qwen3:14b',agent:true,computer:true,web:false,run:false,publish:false,cloudMode:'local'}});assert.equal(reply.status,200,reply.text);const saved=(await api(`/api/sessions/${id}`)).data.session.messages.at(-1);return {reply,saved,results:captured.filter(item=>item.prompt===prompt).at(-1)?.results||[]};}
  const workers=async()=>{try{return (await readFile(workerLog,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line).pid);}catch{return [];}};
  return {dir,base,pageUrl,api,create,chat,plans,captured,hits,loads,workers,visionRequests,setHoldVision:value=>{holdVision=value;}};
}

test('explicit public-page interaction starts from the real isolated snapshot and continues the same session',options,async t=>{
 const f=await fixture(t,{vision:true}),id=await f.create(),prompt='Open '+f.pageUrl+' and click Open menu then Menu choice.';
 f.plans.set(prompt,(results,request)=>{
  assert.ok(results.length>=1,'Initial actual browser observation precedes inference');
  assert.ok(request.tools.find(tool=>tool.function.name==='activate_tools').function.parameters.properties.names.items.enum.includes('desktop_windows'),'Other authorized tools remain available on demand');
  assert.ok(request.tools.length<5,'A focused browser turn does not send the full tool catalog');
  assert.ok(request.messages.some(message=>message.role==='system'&&message.content.includes('ACTIVE BROWSER TASK')));
  const latest=results.at(-1);
  if(results.length===1)return call({browserSessionId:latest.browserSessionId,steps:[{kind:'click',ref:ref(latest,'menu')}]});
  if(results.length===2)return call({browserSessionId:latest.browserSessionId,steps:[{kind:'click',ref:ref(latest,'choice')}]});
  const observationMessages=request.messages.filter(message=>message.role==='tool'&&message.tool_name==='browser_automate');
  assert.equal(request.messages.filter(message=>['browser_automate','browser_recall'].includes(message.tool_name)&&message.images?.length).length,request.messages.some(message=>message.tool_name==='browser_recall')?1:0);
  assert.equal(JSON.parse(observationMessages[0].content).archivedScreenshot.tool,'browser_recall');
  if(!request.messages.some(message=>message.tool_name==='browser_recall'))return {function:{name:'browser_recall',arguments:{snapshotId:results[0].snapshotId}}};
  const recalled=request.messages.find(message=>message.tool_name==='browser_recall');assert.ok(recalled.images?.length);assert.equal(JSON.parse(recalled.content).historical,true);
 });
 const result=await f.chat(id,prompt);
 assert.equal(result.saved.responseState,'completed',result.saved.error);assert.deepEqual(f.hits,['menu','choice']);
 assert.equal(f.loads.filter(url=>url==='/fixture').length,1);assert.equal(new Set(result.results.map(value=>value.browserSessionId)).size,1);
 assert.equal(result.saved.actions[0].automaticObservation,true);assert.equal(result.saved.actions[0].completedSteps,0);
 assert.ok(result.saved.actions.every(action=>['browser_automate','browser_recall'].includes(action.tool)&&action.success));
});

test('focused browser catalog loads another authorized tool and executes it on the following turn',options,async t=>{
 const f=await fixture(t),id=await f.create(),prompt='Open '+f.pageUrl+' and click Open menu, inspecting local files if needed.';
 f.plans.set(prompt,(results,request)=>{
  const toolResults=request.messages.filter(message=>message.role==='tool');
  if(!toolResults.some(message=>message.tool_name==='activate_tools'))return {function:{name:'activate_tools',arguments:{names:['file_list']}}};
  assert.ok(request.tools.some(tool=>tool.function.name==='file_list'));
  if(!toolResults.some(message=>message.tool_name==='file_list'))return {function:{name:'file_list',arguments:{path:''}}};
  if(results.length===1)return call({browserSessionId:results[0].browserSessionId,steps:[{kind:'click',ref:ref(results[0],'menu')}]});
 });
 const result=await f.chat(id,prompt);assert.equal(result.saved.responseState,'completed');
 const loaded=result.saved.actions.find(action=>action.tool==='activate_tools');assert.equal(loaded.executed,false);
 assert.equal(result.saved.actions.find(action=>action.tool==='file_list').success,true);
 assert.deepEqual(f.hits,['menu']);assert.equal(f.loads.filter(url=>url==='/fixture').length,1);
});

test('browser completion correction continues a visible unfinished game and preserves the rejected report',options,async t=>{
 const f=await fixture(t),id=await f.create(),prompt='Complete the minigame at '+new URL('/completion-game',f.pageUrl).href+' until final completion.';
 f.plans.set(prompt,(results,request)=>{
  if(request.messages.some(message=>message.content?.startsWith?.('BROWSER_COMPLETION_CHECK:'))&&results.at(-1).controls.some(control=>control.id==='next'))return call({browserSessionId:results.at(-1).browserSessionId,steps:[{kind:'click',ref:ref(results.at(-1),'next')}]});
 });
 const result=await f.chat(id,prompt);assert.equal(result.saved.responseState,'completed',result.saved.error);assert.deepEqual(f.hits,['final-stage']);
 assert.equal(result.saved.browserCompletionCheck.rejectedReports.length,1);assert.equal(result.saved.browserCompletionCheck.status,'continuation_resolved');assert.match(result.results.at(-1).visibleText,/NICE, HUMAN!/);
 assert.ok(result.saved.actions.some(action=>action.completionObservation&&action.completedSteps===0),'Final completion includes a fresh read-only observation');
});

test('repeated empty completion reports cannot mark an unfinished browser game complete',options,async t=>{
 const f=await fixture(t),id=await f.create(),prompt='Complete the minigame at '+new URL('/completion-game',f.pageUrl).href+' until final completion.';
 const result=await f.chat(id,prompt);assert.equal(result.saved.responseState,'interrupted');assert.equal(result.saved.errorCode,'BROWSER_TASK_INCOMPLETE');assert.equal(result.saved.browserCompletionCheck.rejectedReports.length,2);assert.deepEqual(f.hits,[]);
});

test('final observation catches a next stage that appeared after the model last observed the page',options,async t=>{
 const f=await fixture(t),id=await f.create(),prompt='Complete the minigame at '+new URL('/transition-game',f.pageUrl).href+' until final completion.';let staleDraft=false;
 f.plans.set(prompt,async(results,request)=>{
  const latest=results.at(-1);
  if(results.length===1)return call({browserSessionId:latest.browserSessionId,steps:[{kind:'click',ref:ref(latest,'check')}]});
  if(!staleDraft){staleDraft=true;assert.ok(!latest.controls.some(control=>control.text==='NEXT STAGE'));await wait(1300);return;}
  if(request.messages.some(message=>message.content?.startsWith?.('BROWSER_COMPLETION_CHECK:'))&&latest.controls.some(control=>control.text==='NEXT STAGE'))return call({browserSessionId:latest.browserSessionId,steps:[{kind:'click',ref:ref(latest,'check')}]});
 });
 const result=await f.chat(id,prompt);assert.equal(result.saved.responseState,'completed',result.saved.error);assert.deepEqual(f.hits,['transition-final']);
 assert.equal(result.saved.browserCompletionCheck.rejectedReports.length,1);assert.match(result.results.at(-1).visibleText,/NICE, HUMAN!/);
});

test('explicit CAPTCHA request auto-detects and verifies a checkbox without inference, replay or outer form submission',options,async t=>{
  const f=await fixture(t),id=await f.create(),url=new URL('/captcha',f.pageUrl).href;
  const settings=await f.api('/api/captcha-research/settings',{method:'POST',body:{enabled:true,provider:'ollama',localModel:'qwen3:14b'}});assert.equal(settings.status,200,settings.text);
  const prompt='Please solve the reCAPTCHA on the fixture page, then continue the browser task.';
  f.plans.set(prompt,(results,request)=>{
    assert.ok(request.tools.some(tool=>tool.function.name==='captcha_research'));
    assert.ok(request.tools.find(tool=>tool.function.name==='captcha_research').function.parameters.properties.demo.enum.includes('auto'));
    if(!results.length)return call({url,steps:[]});
    if(!request.messages.some(message=>message.role==='tool'&&message.tool_name==='captcha_research'))return {function:{name:'captcha_research',arguments:{}}};
    if(results.length===1)return call({steps:[{kind:'click',selector:'#after'}]});
  });
  const result=await f.chat(id,prompt),request=f.captured.filter(item=>item.prompt===prompt).at(-1).request;
  const research=JSON.parse(request.messages.find(message=>message.role==='tool'&&message.tool_name==='captcha_research').content);
  assert.equal(research.success,true,JSON.stringify(research));assert.equal(research.sameBrowserSession,true);assert.match(research.result.evidence,/aria-checked=true/);
  assert.equal(result.results[0].browserSessionId,result.results[1].browserSessionId);assert.equal(research.browserSessionId,result.results[0].browserSessionId);
  assert.equal(f.loads.filter(value=>value==='/captcha').length,1);assert.deepEqual(f.hits,['challenge','after:proof=kept']);assert.equal(f.visionRequests.length,0);
  assert.equal(research.detectedDemo,'recaptcha_v2');assert.match(research.detectionEvidence,/reCAPTCHA/i);
  assert.equal(result.saved.responseState,'completed');
  const lab=(await f.api('/api/captcha-research')).data;assert.equal(lab.jobs[0].result.verified,true);assert.equal(lab.jobs[0].sameBrowserSession,true);assert.equal(lab.jobs[0].demo,'auto');assert.equal(lab.jobs[0].detectedDemo,'recaptcha_v2');
});

test('ordinary or negated CAPTCHA discussion does not expose the research action',options,async t=>{
  const f=await fixture(t);
  for(const prompt of ['Explain CAPTCHAs.','Do not solve the CAPTCHA; explain the page.']){
    f.plans.set(prompt,(_results,request)=>{assert.ok(!request.tools.some(tool=>tool.function.name==='captcha_research'));});
    await f.chat(await f.create(),prompt);
  }
  assert.equal(f.visionRequests.length,0);assert.equal((await f.workers()).length,0);
});

test('verified checkbox is not reported as a successful chat tool when final research persistence fails',options,async t=>{
  const f=await fixture(t,{failTerminalResearchSave:true}),id=await f.create(),url=new URL('/captcha',f.pageUrl).href;
  const settings=await f.api('/api/captcha-research/settings',{method:'POST',body:{enabled:true,provider:'ollama',localModel:'qwen3:14b'}});assert.equal(settings.status,200,settings.text);
  const prompt='Please solve the CAPTCHA on the fixture page and report its result.';
  f.plans.set(prompt,(results,request)=>{
    if(!results.length)return call({url,steps:[]});
    if(!request.messages.some(message=>message.role==='tool'&&message.tool_name==='captcha_research'))return {function:{name:'captcha_research',arguments:{}}};
  });
  await f.chat(id,prompt);
  const request=f.captured.filter(item=>item.prompt===prompt).at(-1).request;
  const research=JSON.parse(request.messages.find(message=>message.role==='tool'&&message.tool_name==='captcha_research').content);
  assert.equal(research.result.verified,true,'The widget did verify before the injected save error.');
  assert.equal(research.success,false,JSON.stringify(research));assert.notEqual(research.status,'completed');
  assert.match(research.error,/Could not save research run: Fixture terminal research persistence failed/);
  assert.equal(research.detectedDemo,'recaptcha_v2');assert.deepEqual(f.hits,['challenge']);assert.equal(f.visionRequests.length,0);
  const lab=(await f.api('/api/captcha-research')).data,job=lab.jobs.find(item=>item.id===research.jobId);
  assert.equal(job.status,'failed');assert.equal(job.result.verified,true);assert.match(job.message,/Fixture terminal research persistence failed/);
});

test('Stop cancels on-demand CAPTCHA vision and closes that browser session',options,async t=>{
  const f=await fixture(t),id=await f.create(),url=new URL('/captcha-image',f.pageUrl).href;
  await f.api('/api/captcha-research/settings',{method:'POST',body:{enabled:true,provider:'ollama',localModel:'qwen3:14b'}});f.setHoldVision(true);
  const prompt='Please solve the CAPTCHA in the current fixture page.';
  f.plans.set(prompt,results=>!results.length?call({url,steps:[]}):{function:{name:'captcha_research',arguments:{demo:'recaptcha_v2'}}});
  const pending=f.chat(id,prompt);await until(()=>f.visionRequests.length,'Research vision did not start.');
  assert.equal(Buffer.from(f.visionRequests[0].messages[0].images[0],'base64').readUInt32BE(16),304,'Challenge screenshots use CSS pixels even in the 2x browser session.');
  await f.api(`/api/sessions/${id}/stop`,{method:'POST',body:{}});const result=await pending;
  assert.equal(result.saved.responseState,'stopped');assert.deepEqual(f.hits,[]);
  const lab=(await f.api('/api/captcha-research')).data;assert.equal(lab.jobs[0].status,'cancelled');
  const pids=await f.workers();await until(()=>pids.every(pid=>!alive(pid)),'Research browser did not exit after Stop.');
});

test('normal chat preserves browser state and refs across recovery, isolates chats, and closes deleted sessions',options,async t=>{
  const f=await fixture(t),first=await f.create();
  const prompt='Inspect the browser fixture and click its menu controls.';
  f.plans.set(prompt,results=>{
    if(!results.length)return call({url:f.pageUrl,steps:[]});
    if(results.length===1)return call({url:f.pageUrl,browserSessionId:results[0].browserSessionId,steps:[{kind:'click',ref:ref(results[0],'menu')},{kind:'click',selector:'#missing'},{kind:'click',selector:'#tail'}]});
    if(results.length===2)return call({url:f.pageUrl,browserSessionId:results[1].browserSessionId,steps:[{kind:'click',ref:ref(results[1],'choice')}]});
  });
  const firstResult=await f.chat(first,prompt),results=firstResult.results;
  assert.equal(results.length,3,JSON.stringify(firstResult.saved));assert.deepEqual(results.map(item=>item.status),['completed','needs_target','completed']);
  const browserId=results[0].browserSessionId;assert.match(browserId,/^[a-f0-9-]{36}$/i);assert.ok(results.every(item=>item.browserSessionId===browserId));
  assert.equal(results[1].failedStep.index,1);assert.deepEqual(f.hits,['menu','choice'],'completed menu click must not be replayed and tail must not run');
  assert.equal(f.loads.filter(url=>url==='/fixture').length,1,'The three tool calls must retain one page');
  assert.match(results[2].visibleText,/Actions: menu, choice/);
  const recovery=firstResult.saved.actions.find(item=>item.status==='needs_target');
  assert.equal(recovery.success,false);assert.equal(recovery.recoverable,true);assert.equal(recovery.completedSteps,1);assert.ok(recovery.detail&&recovery.guidance);assert.match(recovery.screenshotUrl,/^\/api\/computer\/screenshots\/[a-f0-9-]{36}\.png$/i);
  const shot=await fetch(f.base+recovery.screenshotUrl);assert.equal(shot.status,200);assert.ok((await shot.arrayBuffer()).byteLength>100);
  const second=await f.create(),stalePrompt='Inspect a separate fresh browser session.';
  f.plans.set(stalePrompt,seen=>!seen.length?call({url:f.pageUrl,browserSessionId:browserId,steps:[{kind:'click',selector:'#tail'}]}):null);
  const other=await f.chat(second,stalePrompt);assert.equal(other.results.length,1);const fresh=other.results[0];
  assert.equal(fresh.status,'needs_target');assert.equal(fresh.sessionReset,true);assert.notEqual(fresh.browserSessionId,browserId);assert.match(fresh.visibleText,/No actions yet/);assert.ok(!fresh.controls.some(item=>item.id==='choice'));assert.deepEqual(f.hits,['menu','choice']);
  const pids=await f.workers();assert.equal(pids.length,2);assert.ok(pids.every(alive));
  assert.equal((await f.api(`/api/sessions/${first}`,{method:'DELETE'})).status,200);
  await until(()=>!alive(pids[0]),'Deleting the chat did not close its browser worker');assert.ok(alive(pids[1]),'Deleting another chat must not close this browser');
  const againPrompt='Take another snapshot of this session.';f.plans.set(againPrompt,seen=>!seen.length?call({url:f.pageUrl,browserSessionId:fresh.browserSessionId,steps:[]}):null);
  const again=await f.chat(second,againPrompt);assert.equal(again.results[0].browserSessionId,fresh.browserSessionId);assert.equal(f.loads.filter(url=>url==='/fixture').length,2,'A later message retains the same browser');
  const unknown=await f.create(),unknownPrompt='Continue a browser without an initial page address.';
  f.plans.set(unknownPrompt,seen=>!seen.length?call({browserSessionId:browserId,steps:[{kind:'click',selector:'#tail'}]}):null);
  const missing=await f.chat(unknown,unknownPrompt);assert.equal(missing.results[0].status,'needs_target');assert.equal(missing.results[0].failedStep.code,'session_expired');assert.equal(missing.results[0].recoverable,true);assert.match(missing.results[0].guidance,/url|address/i);assert.deepEqual(f.hits,['menu','choice']);assert.equal(f.loads.filter(url=>url==='/fixture').length,2,'Unknown history must not reuse another chat\'s URL');
});

test('stopping a browser action closes its page and stale continuation cannot replay completed clicks',options,async t=>{
  const f=await fixture(t),id=await f.create(),snapshotPrompt='Inspect controls before the cancellable interaction.';
  f.plans.set(snapshotPrompt,seen=>!seen.length?call({url:f.pageUrl,steps:[]}):null);
  const before=await f.chat(id,snapshotPrompt),browserId=before.results[0].browserSessionId;
  const longPrompt='Click the menu, wait, then click the tail.';
  f.plans.set(longPrompt,seen=>!seen.length?call({url:f.pageUrl,browserSessionId:browserId,steps:[{kind:'click',ref:ref(before.results[0],'menu')},{kind:'wait',ms:5000},{kind:'click',selector:'#tail'}]}):null);
  const pending=f.chat(id,longPrompt);await until(()=>f.hits.includes('menu'),'The first click never reached the fixture');
  const worker=(await f.workers())[0];assert.ok(alive(worker));
  const stopped=await f.api(`/api/sessions/${id}/stop`,{method:'POST',body:{}});assert.equal(stopped.status,200);assert.equal(stopped.data.stopped,true);
  const ended=await pending;assert.equal(ended.saved.responseState,'stopped');await until(()=>!alive(worker),'Cancellation left its browser worker alive');assert.deepEqual(f.hits,['menu']);
  const continuePrompt='Inspect the previous browser session after stopping.';
  f.plans.set(continuePrompt,seen=>!seen.length?call({browserSessionId:browserId,steps:[{kind:'click',selector:'#menu'},{kind:'click',selector:'#tail'}]}):null);
  const resumed=await f.chat(id,continuePrompt);assert.equal(resumed.results[0].sessionReset,true);assert.equal(resumed.results[0].status,'needs_target');assert.notEqual(resumed.results[0].browserSessionId,browserId);assert.match(resumed.results[0].visibleText,/No actions yet/);assert.deepEqual(f.hits,['menu'],'Stale continuation must not replay the completed click');
});

test('Stop during model reasoning closes the completed browser session and URL-free continuation inspects safely',options,async t=>{
  const f=await fixture(t),id=await f.create(),prompt='Inspect the browser before a slow model reply.';
  let release;const held=new Promise(resolve=>{release=resolve;});t.after(()=>release());
  f.plans.set(prompt,async seen=>{if(!seen.length)return call({url:f.pageUrl,steps:[]});await held;return null;});
  const pending=f.chat(id,prompt);
  const observed=await until(()=>{const item=f.captured.filter(item=>item.prompt===prompt).at(-1);return item?.results.length===1&&item.results[0];},'The model never received the completed browser snapshot');
  assert.equal(observed.status,'completed');const worker=(await f.workers())[0];assert.ok(alive(worker));
  const stopped=await f.api(`/api/sessions/${id}/stop`,{method:'POST',body:{}});assert.equal(stopped.status,200);assert.equal(stopped.data.stopped,true);
  const ended=await pending;assert.equal(ended.saved.responseState,'stopped');await until(()=>!alive(worker),'Stop during model reasoning left the browser worker alive');release();
  const continuation='Inspect the previous browser after the interrupted model reply.';
  f.plans.set(continuation,seen=>!seen.length?call({browserSessionId:observed.browserSessionId,steps:[{kind:'click',selector:'#tail'}]}):null);
  const resumed=await f.chat(id,continuation),snapshot=resumed.results[0];
  assert.equal(snapshot.status,'needs_target');assert.equal(snapshot.sessionReset,true);assert.notEqual(snapshot.browserSessionId,observed.browserSessionId);assert.equal(snapshot.url,f.pageUrl);assert.match(snapshot.visibleText,/No actions yet/);assert.deepEqual(f.hits,[],'The stale request must inspect rather than click after Stop');assert.equal(f.loads.filter(url=>url==='/fixture').length,2);
});
