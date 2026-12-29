import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser','chrome-win','headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('repetition recovery replaces looping draft, preserves actions/timer, and displays honest terminal states',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
  const sessionId='11111111-1111-4111-8111-111111111111';
  const session={id:sessionId,title:'Recovery UI fixture',model:'qwen3.8:27b',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[]};
  const action={tool:'file_write',success:true,file:'kept.txt'};
  const recovery=status=>({reason:'token_repeat_limit',status,attempt:1,maxAttempts:1,message:'Model repetition recovery'});
  let stream=null,sequence=0;
  const send=event=>stream.write(JSON.stringify(event)+'\n');
  const finish=(status,content,error,actions=[action])=>{
    const message={id:`answer-${++sequence}`,role:'assistant',model:session.model,content,thinking:'',actions,recovery:recovery(status),responseState:status==='recovered'?'completed':status==='stopped'?'stopped':'interrupted',responseDurationMs:1200,...(error?{error}:{}),createdAt:new Date().toISOString()};
    session.messages.push(message);send({type:'done',message,complete:status==='recovered',stopped:status==='stopped'});stream.end();stream=null;
  };
  const publicFiles=new Set(await readdir(path.join(sourceRoot,'public')));
  const server=http.createServer(async(req,res)=>{
    try{
      const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
      if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:session.model,details:{family:'qwen35'}}],loaded:[]},gpu:null});
      if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
      if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
      if(req.url==='/api/speculative')return json({enabled:false,config:{}});
      if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});
      if(req.url===`/api/sessions/${sessionId}`)return json({session});
      if(req.url===`/api/sessions/${sessionId}/messages`){
        let body='';for await(const chunk of req)body+=chunk;
        session.messages.push({id:`user-${sequence}`,role:'user',content:JSON.parse(body).content});
        res.writeHead(200,{'Content-Type':'application/x-ndjson'});res.flushHeaders();stream=res;return;
      }
      if(req.url===`/api/sessions/${sessionId}/cancel`){finish('stopped','Response stopped.');return json({ok:true});}
      if(req.url?.startsWith('/api/'))return json({ok:true});
      const pathname=new URL(req.url,'http://fixture.local').pathname;
      const file=pathname==='/'?'index.html':pathname.slice(1);if(!publicFiles.has(file)){res.writeHead(404);return res.end();}
      res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(sourceRoot,'public',file)));
    }catch(error){res.writeHead(500);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
  const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(id=>localStorage.setItem('vanta.lastSession.v1',id),sessionId);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const setupStates=await page.evaluate(()=>{
    const setup={phase:'downloading',updatedAt:new Date(Date.now()-180000).toISOString(),downloadedBytes:41000000000,totalBytes:240000000000};
    const details={provider:'strata',backendOnline:false,setup};
    return {stale:window.VantaModels.setup(details),fresh:window.VantaModels.setup({...details,setup:{...setup,updatedAt:new Date().toISOString()}}),ready:window.VantaModels.setup({...details,backendOnline:true}),qwen38Labels:[window.VantaModels.label('huihui_ai/Qwen3.8-abliterated:27b-q4_K_M'),window.VantaModels.label({name:'huihui_ai/qwen3.8-abliterated:27b-q4_k_m'})]};
  });
  assert.equal(setupStates.stale.label,'Download interrupted');
  assert.equal(setupStates.stale.phase,'interrupted');
  assert.match(setupStates.stale.detail,/Last update:.*resume the existing downloads/s);
  assert.match(setupStates.stale.progress,/41\.0 \/ 240\.0 GB/);
  assert.equal(setupStates.fresh.label,'Downloading');
  assert.equal(setupStates.ready.label,'Running','A ready backend remains ready regardless of an old setup timestamp.');
  assert.deepEqual(setupStates.qwen38Labels,['Qwen3.8 27B · Abliterated · Local','Qwen3.8 27B · Abliterated · Local'],'The pinned publisher model is labeled consistently regardless of Ollama name casing.');
  const current=()=>page.locator('.message.assistant').last();
  const start=async()=>{
    await page.locator('#message-input').fill('Explain the saved result.');await page.locator('#send-button').click();
    const deadline=Date.now()+5000;while(!stream&&Date.now()<deadline)await delay(10);assert.ok(stream,'stream opened');
    send({type:'agent_actions',actions:[action]});send({type:'delta',content:'loop loop loop'});send({type:'thinking',content:'repeated draft'});
    await current().locator('.thinking-box').waitFor();
  };
  await start();await delay(350);
  const stalePatch={tool:'site_patch',kind:'read',success:false,recoverable:true,status:'needs_context',project:'my-app',file:'src/service.js',detail:'Search text no longer matches the file.',guidance:'Use the returned current text to prepare a fresh patch.'};
  send({type:'agent_actions',actions:[action,stalePatch]});
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Patch needs current text'));
  const patchPanel=await current().locator('.agent-actions').textContent();
  assert.match(patchPanel,/1 needs context/);
  assert.match(patchPanel,/Needs context: projects\/my-app\/src\/service\.js/);
  assert.match(patchPanel,/No patch was applied/);
  assert.match(patchPanel,/prepare a fresh patch/);
  assert.equal(await current().locator('.agent-error-details').count(),0,'A recoverable stale patch is not counted as a failed tool action.');
  send({type:'agent_actions',actions:[action,stalePatch,{tool:'site_task',success:false,error:'Genuine command failure'}]});
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-error-details summary')?.textContent.startsWith('1 failed tool action'));
  for (const completed of [{tool:'site_patch',success:true,status:'applied',patched:true},{tool:'site_patch',success:true,status:'already_applied',patched:false,noOp:true},{tool:'site_write',success:true}]) {
    send({type:'agent_actions',actions:[action,stalePatch,{...completed,project:'my-app',file:'src/service.js'}]});
    await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Context refreshed:'));
    const resolvedPanel=await current().locator('.agent-actions').textContent();
    assert.doesNotMatch(resolvedPanel,/needs context|work incomplete|Failed:/);
    assert.equal(await current().locator('.agent-recovery-details').count(),0,'A later successful update clears the pending patch banner.');
    assert.equal(await current().locator('.agent-error-details').count(),0,'The earlier recoverable patch must not become a failure after resolving it.');
  }
  send({type:'agent_actions',actions:[action,{tool:'site_patch',success:true,status:'applied',patched:true,project:'my-app',file:'src/service.js'},stalePatch]});
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('1 needs context'));

  let actionSnapshot=0;
  const publishActions=async actions=>{
    const marker=`ui-snapshot-${++actionSnapshot}.txt`;
    send({type:'agent_actions',actions:[...actions,{tool:'file_read',success:true,file:marker}]});
    await page.waitForFunction(value=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes(value),marker);
  };
  const invalidEdit={success:false,recoverable:true,status:'needs_correction',project:'my-app',file:'src/service.js',detail:'The proposed edit has invalid syntax.',diagnostics:'SyntaxError: Unexpected token <script>fixture</script>',guidance:'Correct the syntax and retry against the unchanged file.'};
  const successfulEdits=[{tool:'site_write',success:true},{tool:'site_patch',success:true,status:'applied',patched:true},{tool:'site_patch',success:true,status:'unchanged',patched:false},{tool:'file_write',success:true,savedTo:'C:\\Vanta\\projects\\my-app\\src\\service.js'}];
  for (const tool of ['site_write','site_patch','file_write']) {
    const rejected={...invalidEdit,tool};
    await publishActions([action,rejected]);
    await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('1 needs correction'));
    const correctionPanel=await current().locator('.agent-actions').textContent();
    assert.match(correctionPanel,/Edit needs correction: projects\/my-app\/src\/service\.js/);
    assert.match(correctionPanel,/No file was changed/);
    assert.match(correctionPanel,/SyntaxError: Unexpected token <script>fixture<\/script>/);
    assert.match(correctionPanel,/Correct the syntax and retry/);
    assert.equal(await current().locator('.agent-actions script').count(),0,'Syntax diagnostics must be rendered as text.');
    assert.equal(await current().locator('.agent-error-details').count(),0,'A rejected edit awaiting correction is not a failed tool action.');
    for (const completed of successfulEdits) {
      await publishActions([action,rejected,{...completed,project:'MY-APP',file:'src\\service.js'}]);
      await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Edit corrected:'));
      assert.doesNotMatch(await current().locator('.agent-actions').textContent(),/needs correction|work incomplete|Failed:/);
      assert.equal(await current().locator('.agent-recovery-details').count(),0,'A valid later update of the same canonical file resolves the edit warning across tool types.');
      assert.equal(await current().locator('.agent-error-details').count(),0,'A resolved edit warning does not become a failure.');
    }
  }
  const rejected={...invalidEdit,tool:'site_write'};
  const unrelatedUpdate={tool:'site_write',success:true,project:'my-app',file:'src/other.js'};
  const priorUpdate={tool:'site_write',success:true,project:'my-app',file:'src/service.js'};
  const realWriteFailure={tool:'file_write',success:false,project:'my-app',file:'src/service.js',error:'Disk write failed'};
  await publishActions([action,priorUpdate,rejected,unrelatedUpdate,realWriteFailure]);
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Disk write failed'));
  assert.match(await current().locator('.agent-actions').textContent(),/1 needs correction/,'An earlier update, different file, or later failed write must not resolve correction.');
  assert.match(await current().locator('.agent-error-details').textContent(),/1 failed tool action.*Disk write failed/s,'Genuine file failures remain visible beside recoverable edits.');
  await publishActions([action,rejected,{...priorUpdate},realWriteFailure]);
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Edit corrected:'));
  assert.equal(await current().locator('.agent-recovery-details').count(),0);
  assert.match(await current().locator('.agent-error-details').textContent(),/Disk write failed/,'A later successful correction must not hide a true runtime failure.');

  const launchSetup={tool:'site_task',success:false,recoverable:true,status:'needs_setup',launched:false,project:'my-app',script:'start',detail:'Entry file is missing.',diagnostics:'Cannot launch: src/main.js does not exist.',guidance:'Create the configured entry file before retrying.'};
  const managedLaunch={tool:'site_dev_start',success:true,launched:true,launchManaged:true,functionalityVerified:false,running:true,project:'my-app',script:'start'};
  for (const tool of ['site_task','site_dev_start']) {
    const blocked={...launchSetup,tool};
    await publishActions([action,blocked]);
    await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('1 needs setup'));
    const setupPanel=await current().locator('.agent-actions').textContent();
    assert.match(setupPanel,/Launch needs setup/);
    assert.match(setupPanel,/No process was started/);
    assert.match(setupPanel,/projects\/my-app · start/);
    assert.match(setupPanel,/Cannot launch: src\/main\.js does not exist/);
    assert.match(setupPanel,/Create the configured entry file/);
    assert.equal(await current().locator('.agent-error-details').count(),0,'A preflight setup issue is separate from a runtime failure.');
    const attempts=[{...managedLaunch,project:'another-app'},{...managedLaunch,script:'dev'},{...managedLaunch,launched:false},{...managedLaunch,success:false,error:'Process startup failed'}];
    await publishActions([action,managedLaunch,blocked,...attempts]);
    await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Process startup failed'));
    assert.match(await current().locator('.agent-actions').textContent(),/1 needs setup/,'Only a later successful launch for the exact project and canonical script resolves setup.');
    await publishActions([action,blocked,managedLaunch,{tool:'site_task',success:false,error:'Genuine command failure'}]);
    await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('Launch setup resolved:'));
    const resolvedSetup=await current().locator('.agent-actions').textContent();
    assert.doesNotMatch(resolvedSetup,/needs setup|work incomplete/);
    assert.equal(await current().locator('.agent-recovery-details').count(),0,'A successful managed launch clears the setup banner.');
    assert.match(await current().locator('.agent-error-details').textContent(),/1 failed tool action.*Genuine command failure/s);
    assert.match(await current().getByText('Launch setup resolved:',{exact:false}).getAttribute('title'),/functionality remains unverified/,'Starting a process does not claim its application was verified.');
  }
  const browserTarget={tool:'browser_automate',success:false,recoverable:true,status:'needs_target',detail:'The requested control was not unique.',guidance:'Use a fresh snapshot.',completedSteps:1};
  await publishActions([action,browserTarget,rejected,launchSetup]);
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .agent-actions')?.textContent.includes('3 tool actions need attention'));
  assert.match(await current().locator('.agent-actions').textContent(),/Browser needs a target/);
  assert.match(await current().locator('.agent-actions').textContent(),/1 earlier step completed/);
  assert.equal(await current().locator('.agent-error-details').count(),0,'Mixed recoverable browser, edit, and setup results remain separate from failures.');
  const launchWorkflow={kind:'build',status:'launched',files:[],projects:['my-app'],commands:[managedLaunch,{...managedLaunch,script:'run',running:false,completed:true,exitCode:0},{...managedLaunch,script:'broken',running:false,success:false,error:'Startup failed'},{project:'my-app',script:'test',success:true,exitCode:0}]};
  send({type:'workflow',workflow:launchWorkflow});
  await current().locator('.build-launched').waitFor();
  assert.equal(await current().locator('.build-heading').textContent(),'Application launched · functionality unverified');
  const commandEvidence=await current().locator('.build-workflow li').allTextContents();
  assert.match(commandEvidence[0],/start · running · functionality unverified/);
  assert.match(commandEvidence[1],/run · completed · functionality unverified/);
  assert.doesNotMatch(commandEvidence.slice(0,2).join(' '),/passed/,'A managed launch is execution evidence, not verified functionality.');
  assert.match(commandEvidence[2],/broken · failed: Startup failed/,'Managed process failures must still be labeled failed.');
  assert.match(commandEvidence[3],/test · passed/,'An ordinary successful test retains its passed label.');
  assert.doesNotMatch(await current().locator('.build-workflow').textContent(),/Build not started|No files created/,'Launching an existing app does not require saving new files.');
  send({type:'workflow',workflow:{kind:'build',status:'blocked',files:[],commands:[]}});
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .build-heading')?.textContent==='Work needs correction or setup');
  send({type:'workflow',workflow:null});
  send({type:'agent_actions',actions:[action]});
  const elapsedBefore=await current().locator('.response-timing').textContent();
  send({type:'recovery',recovery:recovery('retrying'),content:'',thinking:''});
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .web-progress')?.textContent.includes('Recovering from model repetition'));
  assert.equal(await current().locator('.thinking-box').count(),0);
  assert.doesNotMatch(await current().locator('.message-body').textContent(),/loop/);
  assert.match(await current().locator('.agent-actions').textContent(),/kept\.txt/);
  assert.equal(await page.locator('#stop-button').isVisible(),true);
  send({type:'web_status',text:'Model generating'});await delay(350);
  assert.match(await current().locator('.web-progress').textContent(),/Recovering/);
  const elapsedAfter=await current().locator('.response-timing').textContent();
  assert.ok(parseFloat(elapsedAfter.split('·')[1])>parseFloat(elapsedBefore.split('·')[1]),'timer continues through recovery');
  send({type:'delta',content:'Clean answer.'});send({type:'recovery',recovery:recovery('recovered'),content:'Clean answer.',thinking:''});finish('recovered','Clean answer.',undefined,[action,rejected,priorUpdate,launchSetup,managedLaunch]);
  await current().locator('.response-recovery').waitFor();
  assert.equal(await current().locator('.message-body').textContent(),'Clean answer.');
  assert.equal(await current().locator('.response-error').count(),0);
  await page.reload();await current().locator('.response-recovery').waitFor();
  assert.match(await current().locator('.response-recovery').textContent(),/Recovered/);
  const restoredActions=await current().locator('.agent-actions').textContent();
  assert.match(restoredActions,/Edit corrected:/);
  assert.match(restoredActions,/Launch setup resolved:/);
  assert.doesNotMatch(restoredActions,/work incomplete|needs correction|needs setup|Failed:/,'Resolved action history stays resolved after reloading the chat.');
  assert.equal(await current().locator('.agent-recovery-details').count(),0);

  await start();send({type:'recovery',recovery:recovery('retrying'),content:'',thinking:''});
  send({type:'recovery',recovery:recovery('exhausted'),content:'Partial answer.',thinking:''});
  finish('exhausted','Partial answer.','The model repeated itself again after recovery.');
  await current().locator('.response-error').waitFor();
  assert.equal(await current().locator('.response-recovery').count(),0);
  assert.match(await current().locator('.response-error').textContent(),/Response interrupted.*repeated itself again/s);
  assert.equal(await current().locator('.message-body').textContent(),'Partial answer.');

  await start();send({type:'recovery',recovery:recovery('retrying'),content:'',thinking:''});
  await page.locator('#stop-button').click();
  await page.waitForFunction(()=>document.querySelector('.message.assistant:last-child .response-timing')?.textContent.startsWith('Stopped after'));
  assert.equal(await current().locator('.response-recovery').count(),0);
  assert.equal(await current().locator('.web-progress').count(),0);
  assert.match(await current().locator('.agent-actions').textContent(),/kept\.txt/);
  assert.deepEqual(errors,[]);
});
