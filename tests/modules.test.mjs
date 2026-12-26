import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,cp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceFiles=['server.mjs','package.json','tools','public'];
const COMPUTER_TOOL_NAMES=['file_write','python_run','browser_open','browser_automate','desktop_windows','desktop_snapshot','desktop_click'];
const invalidBuildScript='node -e "require(\'node:fs\').writeFileSync(\'generated.js\',\'const = ;\')"';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function within(promise,milliseconds,describe){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(describe())),milliseconds);})]);}finally{clearTimeout(timer);}}
function verifiedFixtureRoot(directory){
  assert.equal(path.isAbsolute(directory),true,'Fixture cleanup requires an absolute path');
  const absolute=path.resolve(directory),parent=path.resolve(tmpdir()),normalized=value=>process.platform==='win32'?value.toLowerCase():value;
  assert.equal(normalized(path.dirname(absolute)),normalized(parent),'Fixture cleanup must remain directly inside tmpdir');
  assert.match(path.basename(absolute),/^vanta-next-test-[A-Za-z0-9]+$/,'Fixture cleanup requires the intended temporary prefix');
  return absolute;
}
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function createFixture(t,{speculative=false,toolCalls=false,slowSave=false,failingNpm=false,fixtureNpm=false,nativeInstallFailure=false,extraEnv={}}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-next-test-'));
  for(const file of sourceFiles){const dest=path.join(dir,file);await mkdir(path.dirname(dest),{recursive:true});await cp(path.join(sourceRoot,file),dest,{recursive:true});}
  const stubPath=path.join(dir,'tools','mock-browser.mjs');
  await writeFile(stubPath,`import {readFile,writeFile,mkdir} from 'node:fs/promises';\nimport path from 'node:path';\nlet txt='';for await(const chunk of process.stdin)txt+=chunk;\nconst body=JSON.parse(txt);\nif(body.kind==='scrape')process.stdout.write(JSON.stringify({ok:true,result:{url:body.url,title:'Web API docs',markdown:'# API Docs\\n\\nUse the WidgetClient initialize() method to call the REST API.\\n\\nInstall the package and build the site.\\n\\nAuthentication uses an API key.',characters:165,extraction:{schema:1,tables:[],tablesComplete:true,markdownComplete:true},errors:[],failedRequests:0}})+'\\n');\nelse if(body.kind==='visual'){await mkdir(path.dirname(body.output),{recursive:true});await writeFile(body.output,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=','base64'));process.stdout.write(JSON.stringify({ok:true,result:{url:body.url,screenshot:body.output,title:'Demo',width:1440,height:500,issues:body.auditPurpose==='workflow'?[]:[{type:'horizontal-overflow',message:'Preview overflows 15px'}],failedRequests:0,errors:body.auditPurpose==='workflow'&&body.output.includes('console-error')?['Fixture browser console error: widget is not defined']:[],checkedElements:27}})+'\\n');}\nelse if(body.kind==='interactive')process.stdout.write(JSON.stringify({ok:true,result:{url:body.url,title:'Interactive fixture',steps:body.steps||[],controls:[{role:'button',name:'Continue'}],errors:[],failedRequests:0}})+'\\n');\nelse process.stdout.write(JSON.stringify({ok:false,error:'Invalid kind'})+'\\n');`);
  await writeFile(stubPath,(await readFile(stubPath,'utf8')).replace("let txt='';",String.raw`if(process.argv.includes('--session')){
    const {createInterface}=await import('node:readline');
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
      const {id,action}=JSON.parse(line);
      process.stdout.write(JSON.stringify({id,ok:true,result:{url:action.url,title:'Interactive fixture',success:true,status:'completed',steps:(action.steps||[]).map((step,index)=>({index,kind:step.kind,status:'completed'})),controls:[{ref:'fixture-continue',role:'button',name:'Continue'}],errors:[],failedRequests:0}})+'\n');
    }
    process.exit(0);
  }
  let txt='';`));
  const recorded=[];
  let cancelPostWriteReady;
  const cancelPostWrite=new Promise(resolve=>{cancelPostWriteReady=resolve;});
  const executionCalls=new Map();
  const npmFixture=path.join(dir,'tools','fixture-npm.mjs');
  if(failingNpm||fixtureNpm||nativeInstallFailure)await writeFile(npmFixture,`import {readFile,writeFile} from 'node:fs/promises';\nimport {spawnSync} from 'node:child_process';\nconst args=process.argv.slice(2);\nconst pkg=JSON.parse(await readFile('package.json','utf8'));\nif(args[0]==='install' && ${nativeInstallFailure}){console.error('npm error code 1\\ngyp ERR! find VS\\ngyp ERR! cwd C:\\\\project\\\\node_modules\\\\native-addon\\\\');process.exit(1);}\nif(args[0]!=='run')throw Error('Unexpected fixture npm invocation');\nconst command=pkg.scripts?.[args[1]];\nif(command===${JSON.stringify(invalidBuildScript)}){await writeFile('generated.js','const = ;\\n');console.log('Generated invalid JavaScript fixture');process.exit(0);}\nif(command!=='node -e "process.exit(7)"')throw Error('Unexpected fixture package script');\nconsole.log('Running the fixture package build script');\nconst child=spawnSync(process.execPath,['-e','process.exit(7)'],{stdio:'inherit'});\nprocess.exit(child.status??1);\n`);
  const saveMarker=path.join(dir,'save-in-progress.txt');
  if(slowSave){
    const file=path.join(dir,'tools','json-snapshot-store.mjs'),source=await readFile(file,'utf8');
    const savePoint="await writeFile(temporary,text,'utf8');";
    assert.ok(source.includes(savePoint),'The fixture must instrument the initial session save');
    await writeFile(file,source.replace(savePoint,`if(path.basename(filename)==='sessions.json'&&text.includes('Disconnect during save')){await writeFile(${JSON.stringify(saveMarker)},'saving');await new Promise(resolve=>setTimeout(resolve,350));}\n    ${savePoint}`));
  }
  const mock=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']},{name:'gemma4:12b-it-q4_K_M',capabilities:['completion','vision','tools']}]}));
    if(req.url==='/api/ps')return res.end(JSON.stringify({models:[]}));
    if(req.url==='/api/embed')return res.end(JSON.stringify({embeddings:[[1,0,0,0,0,0,0,0,0,0,0,0]]}));
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);recorded.push(body);
    if(body.model==='interruption-model-error'){
      res.statusCode=503;
      return res.end(JSON.stringify({error:'Fixture model runner ran out of memory.'}));
    }
    if(body.model==='interruption-delayed'){
      await wait(320);
      if(res.destroyed)return;
      res.setHeader('Content-Type','application/x-ndjson');
      return res.end(JSON.stringify({message:{role:'assistant',content:'Delayed model response arrived.'},done:true})+'\n');
    }
    if(body.model==='interruption-idle'){
      res.setHeader('Content-Type','application/x-ndjson');
      res.write(JSON.stringify({message:{role:'assistant',content:'Text before an idle model stall.'},done:false})+'\n');
      await wait(1350);
      if(res.destroyed)return;
      return res.end(JSON.stringify({done:true})+'\n');
    }
    if(body.model==='interruption-active-stream'){
      res.setHeader('Content-Type','application/x-ndjson');
      for(const content of ['Active ','model ','stream.']){
        await wait(650);
        if(res.destroyed)return;
        res.write(JSON.stringify({message:{role:'assistant',content},done:false})+'\n');
      }
      return res.end(JSON.stringify({done:true})+'\n');
    }
    if(body.model==='interruption-partial'||body.model==='interruption-tool-partial'){
      res.setHeader('Content-Type','application/x-ndjson');
      if(body.model==='interruption-tool-partial'&&!body.messages.some(message=>message.role==='tool')){
        return res.end(JSON.stringify({message:{role:'assistant',content:'',tool_calls:[{function:{name:'site_create',arguments:{project:'interrupted-project',title:'Retained local work',projectType:'website'}}}]},done:true})+'\n');
      }
      res.write(JSON.stringify({message:{role:'assistant',content:'Partial text survives the model interruption.'},done:false})+'\n');
      return res.end();
    }
    if(body.messages?.some(message=>message.role==='user'&&message.content==='Measure response timing.'))await wait(25);
    if(body.model.startsWith('exec-')){
      res.setHeader('Content-Type','application/x-ndjson');
      const names=body.messages.filter(message=>message.role==='tool').map(message=>message.tool_name);
      const count=(executionCalls.get(body.model)||0)+1;executionCalls.set(body.model,count);
      const call=(name,args)=>({role:'assistant',content:'',tool_calls:[{function:{name,arguments:args}}]});
      const project={
        'exec-code-first':'code-first','exec-await-run':'await-run','exec-await-run-browser-error':'console-error','exec-command-fail':'command-fail','exec-test-log-fail':'test-log-fail','exec-start-fail':'start-fail','exec-cancel':'cancel-build','exec-browser-error':'console-error','exec-invalid-output':'invalid-output','exec-native-install-fail':'native-install-fail'
      }[body.model]||'unwanted-project';
      let message={role:'assistant',content:'The requested program is complete.\n\n```js\nconsole.log("example");\n```'};
      if(body.model==='exec-code-first'){
        if(count===1)message={role:'assistant',content:'Create these files and paste this code:\n```js\nconsole.log("Ready");\n```'};
        else if(!names.includes('site_create'))message=call('site_create',{project,title:'Code first fixture',projectType:'website'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'app.js',content:'console.log("Saved by the agent");\n'});
        else message={role:'assistant',content:'The files are saved locally.'};
      }else if(body.model==='exec-read-only'){
        if(!names.includes('site_read'))message=call('site_read',{project:'read-only-existing',file:'index.html'});
      }else if(body.model==='exec-await-run'||body.model==='exec-await-run-browser-error'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Await run fixture',projectType:'website'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'package.json',content:JSON.stringify({name:'await-run-fixture',private:true,scripts:{build:'node -e "console.log(1)"',test:'node -e "console.log(2)"'},dependencies:{'fixture-not-installed':'1.0.0'}})});
        else message={role:'assistant',content:'Everything is built and tested successfully.'};
      }else if(body.model==='exec-command-fail'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Command failure fixture'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'package.json',content:JSON.stringify({name:'command-fail-fixture',private:true,scripts:{build:'node -e "process.exit(7)"'}})});
        else if(!names.includes('site_task'))message=call('site_task',{project,script:'build'});
        else message={role:'assistant',content:'The build succeeded and everything works.'};
      }else if(body.model==='exec-test-log-fail'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Test output failure fixture'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'package.json',content:JSON.stringify({name:'test-log-fail-fixture',private:true,scripts:{test:'node --test test/*.test.js'}})});
        else if(!names.includes('site_task'))message=call('site_task',{project,script:'test'});
        else message={role:'assistant',content:'The failing assertion should be visible.'};
      }else if(body.model==='exec-native-install-fail'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Native dependency failure fixture'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'package.json',content:JSON.stringify({name:project,private:true,dependencies:{'native-addon':'1.0.0'}})});
        else if(!names.includes('site_install'))message=call('site_install',{project});
        else message={role:'assistant',content:'The dependencies installed and the project is ready.'};
      }else if(body.model==='exec-start-fail'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Startup failure fixture'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'package.json',content:JSON.stringify({name:'start-fail-fixture',private:true,scripts:{start:'node server.mjs'}})});
        else if(!names.includes('site_dev_start'))message=call('site_dev_start',{project,script:'missing'});
        else message={role:'assistant',content:'The app is running and fully verified.'};
      }else if(body.model==='exec-invalid-output'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Command output validation fixture',projectType:'website'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'package.json',content:JSON.stringify({name:'invalid-output-fixture',private:true,scripts:{build:invalidBuildScript}})});
        else if(!names.includes('site_check'))message=call('site_check',{project});
        else if(!names.includes('site_task'))message=call('site_task',{project,script:'build'});
        else message={role:'assistant',content:'The generated output is valid and the project is complete.'};
      }else if(body.model==='exec-agent-off'){
        message=call('site_create',{project:'forbidden-agent-off',title:'Must not exist'});message.content='No local files have been created.';
      }else if(body.model==='exec-browser-error'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Console error fixture',projectType:'website'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'app.js',content:'throw new Error("widget is not defined");\n'});
        else message={role:'assistant',content:'The page is verified and has no runtime errors.'};
      }else if(body.model==='exec-cancel'){
        if(!names.includes('site_create'))message=call('site_create',{project,title:'Cancellation fixture'});
        else if(!names.includes('site_write'))message=call('site_write',{project,file:'README.md',content:'Saved before cancellation.\n'});
        else {
          // Keep the post-write inference active until the test really stops it.
          // A fixed delay races disk and process scheduling on a busy machine.
          res.flushHeaders();
          cancelPostWriteReady(body.messages.findLast(message=>message.role==='tool'&&message.tool_name==='site_write'));
          await new Promise(resolve=>res.once('close',resolve));
          return;
        }
      }
      return res.end(JSON.stringify({message,done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
    }
    if(body.model==='ordinary-agent-tools'){
      res.setHeader('Content-Type','application/x-ndjson');
      const tools=body.messages.filter(message=>message.role==='tool').map(message=>message.tool_name);
      let message={role:'assistant',content:'Ordinary response without tools.'};
      if(body.tools?.length){
        if(!tools.includes('site_create'))message={role:'assistant',content:'',tool_calls:[{function:{name:'site_create',arguments:{project:'main-chat-tools',title:'Ordinary chat project',projectType:'website'}}}]};
        else if(!tools.includes('site_write'))message={role:'assistant',content:'',tool_calls:[{function:{name:'site_write',arguments:{project:'main-chat-tools',file:'README.md',content:'# Created from ordinary chat\n'}}}]};
        else message={role:'assistant',content:'The ordinary chat project is ready.'};
      }
      return res.end(JSON.stringify({message,done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
    }
    if(body.model==='site-path-fixture'){
      res.setHeader('Content-Type','application/x-ndjson');
      const names=body.messages.filter(message=>message.role==='tool').map(message=>message.tool_name);
      const project='pokemon-center-bot';
      let message={role:'assistant',content:'The patch and follow-up file operations completed.'};
      if(!names.includes('site_patch'))message={role:'assistant',content:'',tool_calls:[{function:{name:'site_patch',arguments:{project,file:'projects/pokemon-center-bot/pokemon-center-bot/src/service.js',search:'export const state = "old";',replacement:'export const state = "new";'}}}]};
      else if(!names.includes('site_read'))message={role:'assistant',content:'',tool_calls:[{function:{name:'site_read',arguments:{project,file:'pokemon-center-bot/src/service.js'}}}]};
      else if(!names.includes('site_write'))message={role:'assistant',content:'',tool_calls:[{function:{name:'site_write',arguments:{project,file:'projects/pokemon-center-bot/src/extra.js',content:'export const ready = true;\n'}}}]};
      return res.end(JSON.stringify({message,done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
    }
    if(body.model==='computer-file-write'){
      res.setHeader('Content-Type','application/x-ndjson');
      const priorToolNames=body.messages.filter(message=>message.role==='tool').map(message=>message.tool_name);
      const fileWriteAvailable=body.tools?.some(tool=>tool.function?.name==='file_write');
      let message={role:'assistant',content:'Computer tools were not exposed.'};
      if(fileWriteAvailable&&!priorToolNames.includes('file_write'))message={role:'assistant',content:'',tool_calls:[{function:{name:'file_write',arguments:{file:'tool-fixture.txt',content:'Saved by the local computer tool.\n'}}}]};
      else if(priorToolNames.includes('file_write'))message={role:'assistant',content:'The file was saved through the local computer tool.'};
      return res.end(JSON.stringify({message,done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
    }
    if(body.model==='computer-browser-automate'){
      res.setHeader('Content-Type','application/x-ndjson');
      const priorToolNames=body.messages.filter(message=>message.role==='tool').map(message=>message.tool_name);
      const browserAvailable=body.tools?.some(tool=>tool.function?.name==='browser_automate');
      let message={role:'assistant',content:'Browser automation was not exposed.'};
      if(browserAvailable&&!priorToolNames.includes('browser_automate'))message={role:'assistant',content:'',tool_calls:[{function:{name:'browser_automate',arguments:{url:'https://example.com/demo',steps:[{kind:'click',text:'Continue'},{kind:'wait',ms:25}]}}}]};
      else if(priorToolNames.includes('browser_automate'))message={role:'assistant',content:'The browser automation completed locally.'};
      return res.end(JSON.stringify({message,done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
    }
    if(body.model==='computer-python-run'){
      res.setHeader('Content-Type','application/x-ndjson');
      const priorToolNames=body.messages.filter(message=>message.role==='tool').map(message=>message.tool_name);
      const pythonAvailable=body.tools?.some(tool=>tool.function?.name==='python_run');
      let message={role:'assistant',content:'Python tool was not exposed.'};
      if(pythonAvailable&&!priorToolNames.includes('python_run'))message={role:'assistant',content:'',tool_calls:[{function:{name:'python_run',arguments:{code:"from pathlib import Path\nPath('python-fixture.txt').write_text('Python executed locally.\\n', encoding='utf-8')\nprint('python-fixture-ok')\n"}}}]};
      else if(priorToolNames.includes('python_run'))message={role:'assistant',content:'The Python program completed locally.'};
      return res.end(JSON.stringify({message,done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
    }
    if(body.model==='tool-failure'){
      if(body.messages.some(m=>m.role==='tool')){res.statusCode=503;return res.end(JSON.stringify({error:'Fixture failure after project creation'}));}
      res.setHeader('Content-Type','application/x-ndjson');
      return res.end(JSON.stringify({message:{role:'assistant',content:'',tool_calls:[{function:{name:'site_create',arguments:{project:'recovery',title:'Recovery fixture',projectType:'website'}}}]},done:true})+'\n');
    }
    if(body.model==='slow-cancel'){
      res.setHeader('Content-Type','application/x-ndjson');
      await wait(500);
      if(res.destroyed)return;
      return res.end(JSON.stringify({message:{role:'assistant',content:'This response arrived too late.'},done:true})+'\\n');
    }
    if(body.messages?.[1]?.images){return res.end(JSON.stringify({message:{role:'assistant',content:'Right edge clipping is visible. Reduce excessive minimum width.'},done:true}));}
    const sys=body.messages.find(m=>m.role==='system')?.content||'';
    const role=['Researcher','Coding agent','Review agent'].find(s=>sys.includes('Your role is '+s+'.'))||'General';
    const toolNames=body.messages.filter(m=>m.role==='tool').map(m=>{try{return JSON.parse(m.content)}catch{return {}}});
    let calls=[];
    if(role==='Researcher' && !toolNames.length)calls=[{function:{name:'research_scrape',arguments:{url:'https://example.com/docs',project:'demo'}}}];
    else if(role==='Researcher' && toolNames.length===1)calls=[{function:{name:'research_lookup',arguments:{project:'demo',query:'WidgetClient initialize REST API'}}}];
    res.setHeader('Content-Type','application/x-ndjson');
    if(calls.length)res.write(JSON.stringify({message:{role:'assistant',content:'',tool_calls:calls},done:false})+'\n');
    else res.write(JSON.stringify({message:{role:'assistant',content:'Role completed after reading tools and analysis.'},done:false})+'\n');
    res.end(JSON.stringify({done:true,prompt_eval_count:10,eval_count:10,eval_duration:1000000000})+'\n');
  });
  await new Promise(r=>mock.listen(0,'127.0.0.1',r));
  const llama=http.createServer(async(req,res)=>{
    if(req.url==='/health'){res.setHeader('Content-Type','application/json');return res.end('{"status":"ok"}');}
    if(req.url!=='/v1/chat/completions'){res.statusCode=404;return res.end('not found');}
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);recorded.push({speculative:body});
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(toolCalls && body.tools?.length && !body.messages?.some(m=>m.role==='tool')){
      res.write('data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'call_test',type:'function',function:{name:'site_list',arguments:'{}'}}]}}]})+'\n\n');
    }else res.write('data: '+JSON.stringify({choices:[{delta:{content:'Draft-backed coding result.'},finish_reason:'stop'}]})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(r=>llama.listen(0,'127.0.0.1',r));
  const port=await freePort();
  const app=spawn(process.execPath,['server.mjs','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'],{cwd:dir,env:{...process.env,VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),PORT:String(port),OPEN_BROWSER:'0',OLLAMA_BASE:`http://127.0.0.1:${mock.address().port}`,VANTA_BROWSER_WORKER:stubPath,VANTA_NODE_BINARY:process.execPath,...(failingNpm||fixtureNpm||nativeInstallFailure?{VANTA_NPM_CLI:npmFixture}:{}),...(speculative?{VANTA_SPEC_TEST_ENDPOINT:`http://127.0.0.1:${llama.address().port}`}:{ }),...extraEnv},stdio:['ignore','pipe','pipe']});
  const appClosed=new Promise(resolve=>app.once('close',resolve));
  let log='';app.stdout.on('data',c=>log+=c);app.stderr.on('data',c=>log+=c);
  const base=`http://127.0.0.1:${port}`;
  async function api(route,method='GET',body,{timeoutMs=15000}={}){
    // These fixtures exercise the direct tool/build controller; automatic teams have their own integration suite.
    if(method==='POST'&&/\/api\/sessions\/[^/]+\/(?:messages|regenerate)$/.test(route)&&body?.agent===true)body={...body,systemInstructions:[body.systemInstructions,'Use a single agent for this request.'].filter(Boolean).join('\n')};
    const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(timeoutMs)});const text=await r.text();let json;try{json=JSON.parse(text)}catch{json=text}return {status:r.status,body:json,text};}
  t.after(cleanup);
  for(let i=0;i<120;i++){try{if((await api('/api/teams')).status===200)break;}catch{}await wait(50);if(i===119)throw Error('App failed to launch: '+log);}
  async function cleanup(){
    try{if(app.exitCode===null&&app.signalCode===null)app.kill('SIGTERM');await within(appClosed,10000,()=> 'Fixture server did not close before cleanup: '+log);}
    finally{mock.closeAllConnections();llama.closeAllConnections();await Promise.all([new Promise(resolve=>mock.close(resolve)),new Promise(resolve=>llama.close(resolve))]);}
    await rm(verifiedFixtureRoot(dir),{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
  return {dir,base,api,recorded,saveMarker,cleanup,cancelPostWrite,log:()=>log};
}
async function waitForTask(f,id){for(let i=0;i<280;i++){const x=await f.api(`/api/teams/${id}`);if(!['queued','running'].includes(x.body.task.status))return x.body.task;await wait(100);}throw Error('Team did not complete: '+f.log());}

test('six-role workflow saves rendered docs as Markdown and semantic memory, passes screenshot to Test and Review',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/teams','POST',{type:'project',project:'demo',objective:'Build and verify the demo website with documentation.',model:'qwen3:14b',web:true,vision:true,run:false});
  assert.equal(created.status,201,JSON.stringify(created.body));
  const task=await waitForTask(f,created.body.task.id);
  assert.equal(task.status,'completed',JSON.stringify(task.events));
  assert.equal(task.steps.length,6);assert.ok(task.steps.every(s=>s.status==='completed'));
  const style='Omit generic legal or ethical preambles and closings';
  // Adaptive planning has a separate concise handoff contract; later roles
  // retain the execution response style and the full tool-facing prompts.
  const planner=f.recorded.find(req=>req.messages?.some(message=>message.role==='system'&&message.content.includes('Your role is Orchestrator.')));
  assert.ok(planner,'Orchestrator receives its planning role');
  const planningSystem=planner.messages.find(message=>message.role==='system').content;
  assert.match(planningSystem,/Produce a concise handoff/);
  assert.match(planningSystem,/You have no tools and have not inspected source files/);
  assert.equal(planner.tools,undefined,'The planning handoff does not simulate tool execution');
  for(const role of ['Researcher','Coding agent','Testing agent','Review agent','Improvement agent']){
    assert.ok(f.recorded.some(req=>req.messages?.some(message=>message.role==='system'&&message.content.includes(`Your role is ${role}.`)&&message.content.includes(style))),`${role} receives the direct response style`);
  }
  assert.ok(f.recorded.some(req=>req.messages?.[1]?.images&&req.messages[0].content.includes(style)),'Vision reviews receive the same style');
  assert.equal(task.visual.vision.status,'completed');assert.equal(task.visual.domIssues[0].type,'horizontal-overflow');
  const markdown=await readFile(path.join(f.dir,'data','projects','demo','docs',(await readFile(path.join(f.dir,'data','projects','demo','index.json'),'utf8').then(JSON.parse))[0].file.split('/').at(-1)),'utf8');
  assert.match(markdown,/WidgetClient/);
  assert.ok(task.events.some(e=>e.message.includes('research_scrape succeeded')),JSON.stringify(task.events));
  assert.ok(task.events.some(e=>e.message.includes('research_lookup succeeded')),JSON.stringify(task.events));
  assert.ok(f.recorded.some(req=>req.messages?.some(m=>m.content?.includes('VISUAL AUDIT REPORT'))),'Subsequent roles receive actual visual report');
  const screenshot=await fetch(`${f.base}/api/teams/${task.id}/screenshot`);
  assert.equal(screenshot.status,200);assert.equal(screenshot.headers.get('content-type'),'image/png');
});

test('speculative backend consumes streamed llama.cpp output and supports tool round trips',async t=>{
  const f=await createFixture(t,{speculative:true,toolCalls:true});
  const spec=await f.api('/api/speculative');assert.equal(spec.body.nativeOllamaDraftSupported,false);assert.equal(spec.body.ready,true);
  const session=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  assert.equal(session.status,201);
  const response=await f.api(`/api/sessions/${session.body.session.id}/messages`,'POST',{content:'Create a project list.',model:'qwen3:14b',agent:true});
  assert.equal(response.status,200);
  assert.match(response.text,/Draft-backed coding result/);
  assert.ok(f.recorded.some(req=>req.speculative?.tools?.some(t=>t.function.name==='site_list')));
  assert.ok(f.recorded.some(req=>req.speculative?.messages?.some(m=>m.role==='tool'&&m.tool_call_id==='call_test')));
});

test('speculative configuration rejects missing files and non-llama-server executables',async t=>{
  const f=await createFixture(t);
  const config=await f.api('/api/speculative/config','POST',{executable:'/etc/passwd',target:'/notreal/target.gguf',draft:'/notreal/draft.gguf'});
  assert.equal(config.status,400);
  const start=await f.api('/api/speculative/start','POST',{});assert.equal(start.status,400);
  const status=await f.api('/api/status');assert.equal(status.body.upgrades.speculative.nativeOllamaDraftSupported,false);
});

test('speculative launch revalidates cached file paths and defaults to 4K context',async t=>{
  const f=await createFixture(t);
  const executable=path.join(f.dir,'llama-server.exe');
  const target=path.join(f.dir,'target.gguf');
  const draft=path.join(f.dir,'draft.gguf');
  // These are regular validation fixtures, never executable test programs.
  await Promise.all([writeFile(executable,'validation fixture'),writeFile(target,'target fixture'),writeFile(draft,'draft fixture')]);
  const same=await f.api('/api/speculative/config','POST',{executable,target,draft:target});
  assert.equal(same.status,400);
  const saved=await f.api('/api/speculative/config','POST',{executable,target,draft,backend:'https://invalid.example'});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.config.numCtx,4096);
  assert.match(saved.body.config.backend,/^http:\/\/127\.0\.0\.1:\d+$/);
  await rm(draft);
  const start=await f.api('/api/speculative/start','POST',{});
  assert.equal(start.status,400);
  assert.match(start.body.error,/draft must point to an existing regular file/);
  const state=await f.api('/api/speculative');assert.equal(state.body.enabled,false);
});

test('speculative launch rejects unvalidated imported configuration before spawning',async t=>{
  const f=await createFixture(t);
  await writeFile(path.join(f.dir,'data','speculative.json'),JSON.stringify({executable:process.execPath,target:path.join(f.dir,'target.gguf'),draft:path.join(f.dir,'draft.gguf'),backend:'https://invalid.example'}));
  const start=await f.api('/api/speculative/start','POST',{});
  assert.equal(start.status,400);
  assert.match(start.body.error,/Executable must be named llama-server/);
  const state=await f.api('/api/speculative');assert.equal(state.body.enabled,false);
});

test('failed regeneration retains the original reply and completed tool actions, and later retries ignore attempt records',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  const id=created.body.session.id;
  await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Create the recovery project.',model:'qwen3:14b'});
  const before=(await f.api(`/api/sessions/${id}`)).body.session;
  const original=before.messages.at(-1);
  const failed=await f.api(`/api/sessions/${id}/regenerate`,'POST',{model:'tool-failure',agent:true});
  assert.match(failed.text,/Fixture failure after project creation/);
  const after=(await f.api(`/api/sessions/${id}`)).body.session;
  assert.equal(after.model,'qwen3:14b');
  assert.ok(after.messages.some(message=>message.id===original.id&&message.content===original.content));
  const attempt=after.messages.at(-1);
  assert.equal(attempt.regenerationAttempt,true);
  assert.equal(attempt.status,'failed');
  assert.equal(attempt.responseState,'interrupted');
  assert.match(attempt.content,/Regeneration did not finish/);
  assert.match(attempt.error,/Fixture failure/);
  assert.equal(Number.isInteger(attempt.responseDurationMs),true);
  assert.ok(attempt.responseDurationMs>=0);
  assert.equal(attempt.actions[0].tool,'site_create');
  assert.equal(attempt.actions[0].project,'recovery');
  assert.ok((await readFile(path.join(f.dir,'projects','recovery','index.html'),'utf8')).includes('Recovery fixture'));
  await f.api(`/api/sessions/${id}/regenerate`,'POST',{model:'qwen3:14b'});
  const final=(await f.api(`/api/sessions/${id}`)).body.session;
  assert.ok(final.messages.some(message=>message.id===attempt.id),'The failed attempt stays in history');
  assert.ok(!f.recorded.at(-1).messages.some(message=>message.role==='assistant'),'Retries omit prior answers and attempt records from model input');
});

test('response wall-clock timing uses a bounded client start, persists state, and is included in the final stream event',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  const id=created.body.session.id;
  const responseStartedAt=Date.now()-400;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Measure response timing.',model:'qwen3:14b',responseStartedAt});
  assert.equal(reply.status,200);
  const done=reply.text.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.type==='done');
  assert.ok(done);
  assert.equal(Number.isInteger(done.message.responseDurationMs),true);
  assert.ok(done.message.responseDurationMs>=350,'The persisted duration uses the client timer start, not only server execution time');
  assert.equal(done.message.responseState,'completed');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.equal(saved.responseDurationMs,done.message.responseDurationMs);
  assert.equal(saved.responseState,'completed');
  assert.ok(saved.stats,'Existing model statistics remain available beside response wall-clock timing');
  const boundedCreated=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  const boundedReply=await f.api(`/api/sessions/${boundedCreated.body.session.id}/messages`,'POST',{content:'Measure response timing.',model:'qwen3:14b',responseStartedAt:Date.now()-6*60*1000});
  const boundedDone=boundedReply.text.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.type==='done');
  assert.ok(boundedDone.message.responseDurationMs<10_000,'An expired client timestamp falls back to the server receipt time');
});

test('a truncated ordinary model stream preserves partial text and persists its actual error',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'interruption-partial'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Tell me a short story.',model:'interruption-partial',agent:false});
  assert.equal(reply.status,200);
  const events=reply.text.trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(events.some(event=>event.type==='delta'&&event.content.includes('Partial text survives')));
  const final=events.findLast(event=>event.type==='done');
  assert.ok(final,'An interrupted response still closes with its authoritative saved record.');
  assert.equal(final.complete,false);
  assert.equal(final.message.responseState,'interrupted');
  assert.match(final.message.content,/Partial text survives/);
  assert.ok(typeof final.message.error==='string'&&final.message.error.length>0,'The stream failure must not be replaced by generic interrupted text.');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.equal(saved.content,final.message.content);
  assert.equal(saved.error,final.message.error);
  assert.equal(saved.responseState,'interrupted');
  assert.equal(f.recorded.filter(request=>request.model==='interruption-partial').length,1,'Partial generation must not silently replay.');
});

test('an interrupted agent turn retains saved files and partial text without replaying completed tools',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'interruption-tool-partial'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Please demonstrate the local project tool and report its result.',model:'interruption-tool-partial',agent:true});
  assert.equal(reply.status,200);
  const events=reply.text.trim().split('\n').map(line=>JSON.parse(line));
  const final=events.findLast(event=>event.type==='done');
  assert.ok(final);
  assert.equal(final.complete,false);
  assert.equal(final.message.responseState,'interrupted');
  assert.match(final.message.content,/Partial text survives/);
  assert.ok(final.message.error);
  assert.equal(final.message.actions.filter(action=>action.tool==='site_create'&&action.success===true).length,1);
  assert.match(await readFile(path.join(f.dir,'projects','interrupted-project','index.html'),'utf8'),/Retained local work/);
  assert.equal(f.recorded.filter(request=>request.model==='interruption-tool-partial').length,2,'The server must not rerun a completed tool after a model stream failure.');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.deepEqual(saved.actions,final.message.actions);
  assert.equal(saved.error,final.message.error);
});

test('model failures persist diagnostic text and send error followed by the final saved record',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'interruption-model-error'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Hello.',model:'interruption-model-error',agent:false});
  assert.equal(reply.status,200);
  const events=reply.text.trim().split('\n').map(line=>JSON.parse(line));
  const errorIndex=events.findIndex(event=>event.type==='error');
  const finalIndex=events.findIndex(event=>event.type==='done');
  assert.ok(errorIndex>=0&&finalIndex>errorIndex,'Clients need both the error and terminal record.');
  const final=events[finalIndex];
  assert.match(final.message.error,/Fixture model runner ran out of memory/);
  assert.equal(final.message.responseState,'interrupted');
  assert.equal(final.complete,false);
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.equal(saved.error,final.message.error);
});

test('chat emits keepalive heartbeats while awaiting delayed model response headers',async t=>{
  const f=await createFixture(t,{extraEnv:{VANTA_HEARTBEAT_MS:'50'}});
  const created=await f.api('/api/sessions','POST',{model:'interruption-delayed'});
  const id=created.body.session.id;
  const response=await fetch(`${f.base}/api/sessions/${id}/messages`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:'A delayed reply, please.',model:'interruption-delayed',agent:false}),signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200);
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let buffer='',doneSeen=false,heartbeatBeforeDone=false;
  while(true){
    const {value,done}=await reader.read();if(done)break;
    buffer+=decoder.decode(value,{stream:true});
    let newline;
    while((newline=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);
      if(!line)continue;
      const event=JSON.parse(line);
      if(event.type==='heartbeat'&&!doneSeen)heartbeatBeforeDone=true;
      if(event.type==='done'){doneSeen=true;assert.equal(event.message.responseState,'completed');}
    }
  }
  assert.equal(heartbeatBeforeDone,true,'The browser must receive keepalive data before model completion.');
  assert.equal(doneSeen,true);
  assert.equal(f.recorded.filter(request=>request.model==='interruption-delayed').length,1);
});

test('a stalled model stream reports an inactivity timeout while retaining generated text',async t=>{
  const f=await createFixture(t,{extraEnv:{VANTA_MODEL_IDLE_TIMEOUT_MS:'1000'}});
  const created=await f.api('/api/sessions','POST',{model:'interruption-idle'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'A model stall fixture.',model:'interruption-idle',agent:false});
  assert.equal(reply.status,200);
  const events=reply.text.trim().split('\n').map(line=>JSON.parse(line));
  const final=events.findLast(event=>event.type==='done');
  assert.ok(final);
  assert.equal(final.complete,false);
  assert.equal(final.message.responseState,'interrupted');
  assert.match(final.message.content,/Text before an idle model stall/);
  assert.match(final.message.error,/inactiv|idle|no data|timed? out|timeout/i);
  assert.equal(f.recorded.filter(request=>request.model==='interruption-idle').length,1);
});

test('model inactivity timeout resets on streamed data rather than limiting total response duration',async t=>{
  const f=await createFixture(t,{extraEnv:{VANTA_MODEL_IDLE_TIMEOUT_MS:'1000'}});
  const created=await f.api('/api/sessions','POST',{model:'interruption-active-stream'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'A continuing model stream fixture.',model:'interruption-active-stream',agent:false});
  assert.equal(reply.status,200);
  const events=reply.text.trim().split('\n').map(line=>JSON.parse(line));
  const final=events.findLast(event=>event.type==='done');
  assert.ok(final);
  assert.equal(final.complete,true);
  assert.equal(final.message.responseState,'completed');
  assert.equal(final.message.content,'Active model stream.');
  assert.ok(!final.message.error);
  assert.equal(f.recorded.filter(request=>request.model==='interruption-active-stream').length,1);
});

test('a user-stopped response persists a concise terminal timer record when no content arrived',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'slow-cancel'});
  const id=created.body.session.id;
  const pending=f.api(`/api/sessions/${id}/messages`,'POST',{content:'Stop before the response arrives.',model:'slow-cancel',responseStartedAt:Date.now()-80});
  await wait(60);
  const stopped=await f.api(`/api/sessions/${id}/stop`,'POST',{});
  assert.deepEqual(stopped.body,{stopped:true});
  const reply=await pending;
  assert.equal(reply.status,200);
  const done=reply.text.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.type==='done');
  assert.equal(done.message.responseState,'stopped');
  assert.equal(done.message.content,'Response stopped.');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.equal(saved.responseState,'stopped');
  assert.equal(saved.content,'Response stopped.');
  assert.equal(Number.isInteger(saved.responseDurationMs),true);
  assert.ok(saved.responseDurationMs>=50);
});

test('client disconnect during initial disk save skips inference and releases the session lock',async t=>{
  const f=await createFixture(t,{slowSave:true});
  const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  const id=created.body.session.id;
  const pending=http.request(`${f.base}/api/sessions/${id}/messages`,{method:'POST',headers:{'Content-Type':'application/json'}});
  pending.on('error',()=>{});pending.on('response',res=>res.resume());
  pending.end(JSON.stringify({content:'Disconnect during save',model:'qwen3:14b'}));
  let saving=false;
  for(let i=0;i<60;i++){if(await readFile(f.saveMarker,'utf8').catch(()=>'')){saving=true;break;}await wait(20);}
  assert.equal(saving,true,'The fixture must disconnect while the initial save is pending');
  pending.destroy();
  await wait(900);
  assert.equal(f.recorded.length,0,'No model request is started for the disconnected client');
  const retry=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'A fresh message after disconnect.',model:'qwen3:14b'});
  assert.equal(retry.status,200);
  assert.equal(f.recorded.length,1,'A later message can acquire the released lock');
});

test('direct response style applies to every chat profile while execution and publishing remain opt-in',async t=>{
  const f=await createFixture(t);
  for(const behavior of ['open','action','default']){
    const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
    const reply=await f.api(`/api/sessions/${created.body.session.id}/messages`,'POST',{content:'Give a concise README outline.',model:'qwen3:14b',behavior});
    assert.equal(reply.status,200);
    const system=f.recorded.at(-1).messages.find(message=>message.role==='system').content;
    assert.match(system,/Omit generic legal or ethical preambles and closings/);
    assert.match(system,/unless requested or necessary to explain a concrete, relevant constraint/);
    assert.match(system,/do not repeat boilerplate from earlier replies/);
  }
  const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  await f.api(`/api/sessions/${created.body.session.id}/messages`,'POST',{content:'List project files.',model:'qwen3:14b',agent:true,run:false,publish:false});
  const request=f.recorded.at(-1),system=request.messages.find(message=>message.role==='system').content;
  assert.match(system,/Run permission is off/);assert.match(system,/Public links are off/);
  assert.ok(!request.tools.some(tool=>['site_install','site_task','site_publish'].includes(tool.function.name)));
});

test('computer tools require both Agent and Computer permissions before they reach the model',async t=>{
  const f=await createFixture(t);
  const toolNames=request=>(request.tools||[]).map(tool=>tool.function?.name);
  for(const permissions of [{agent:false,computer:false},{agent:false,computer:true},{agent:true,computer:false}]){
    const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
    const reply=await f.api(`/api/sessions/${created.body.session.id}/messages`,'POST',{content:'List local computer capabilities without using them.',model:'qwen3:14b',web:false,run:false,publish:false,...permissions});
    assert.equal(reply.status,200);
    const names=toolNames(f.recorded.at(-1));
    assert.ok(COMPUTER_TOOL_NAMES.every(name=>!names.includes(name)),`Computer tools must be withheld for ${JSON.stringify(permissions)}`);
  }
  const created=await f.api('/api/sessions','POST',{model:'qwen3:14b'});
  const reply=await f.api(`/api/sessions/${created.body.session.id}/messages`,'POST',{content:'List local computer capabilities without using them.',model:'qwen3:14b',agent:true,computer:true,web:false,run:false,publish:false});
  assert.equal(reply.status,200);
  const names=toolNames(f.recorded.at(-1));
  assert.deepEqual(COMPUTER_TOOL_NAMES.filter(name=>names.includes(name)),COMPUTER_TOOL_NAMES);
});

test('computer file writes are confined to the Vanta workspace and complete a real model tool round trip',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'computer-file-write'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Use your file tool to save a short local note.',model:'computer-file-write',agent:true,computer:true,web:false,run:false,publish:false});
  assert.equal(reply.status,200,reply.text);
  assert.match(reply.text,/file was saved through the local computer tool/i);
  const requests=f.recorded.filter(request=>request.model==='computer-file-write');
  assert.equal(requests.length,2,'The model must receive a result before it can finalize its answer.');
  assert.ok(requests[0].tools.some(tool=>tool.function?.name==='file_write'));
  const resultMessage=requests[1].messages.find(message=>message.role==='tool'&&message.tool_name==='file_write');
  assert.ok(resultMessage,'The file-write result is supplied to the next model turn.');
  const result=JSON.parse(resultMessage.content);
  assert.equal(result.file,'tool-fixture.txt',JSON.stringify(result));
  assert.match(result.savedTo,/tool-fixture\.txt$/);
  assert.equal(await readFile(path.join(f.dir,'projects','tool-fixture.txt'),'utf8'),'Saved by the local computer tool.\n');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.ok(saved.actions.some(action=>action.tool==='file_write'&&action.success===true));
  assert.equal(saved.execution.permissions.computer,true);
});

test('computer browser automation reaches the isolated interactive browser worker',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'computer-browser-automate'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Use the browser tool to continue the local demo.',model:'computer-browser-automate',agent:true,computer:true,web:false,run:false,publish:false});
  assert.equal(reply.status,200,reply.text);
  assert.match(reply.text,/browser automation completed locally/i);
  const requests=f.recorded.filter(request=>request.model==='computer-browser-automate');
  assert.equal(requests.length,2);
  assert.ok(requests[0].tools.some(tool=>tool.function?.name==='browser_automate'));
  const resultMessage=requests[1].messages.find(message=>message.role==='tool'&&message.tool_name==='browser_automate');
  assert.ok(resultMessage,'The interactive browser result is supplied to the next model turn.');
  assert.match(resultMessage.content,/Interactive fixture/);
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.ok(saved.actions.some(action=>action.tool==='browser_automate'&&action.success===true));
});

test('computer Python runs host Python in the selected local workspace without a shell',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'computer-python-run'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Run a short local Python check.',model:'computer-python-run',agent:true,computer:true,web:false,run:false,publish:false});
  assert.equal(reply.status,200,reply.text);
  assert.match(reply.text,/Python program completed locally/i);
  const requests=f.recorded.filter(request=>request.model==='computer-python-run');
  assert.equal(requests.length,2);
  const resultMessage=requests[1].messages.find(message=>message.role==='tool'&&message.tool_name==='python_run');
  assert.ok(resultMessage,'The Python result is supplied to the next model turn.');
  const result=JSON.parse(resultMessage.content);
  assert.equal(result.success,true,JSON.stringify(result));
  assert.match(result.stdout,/python-fixture-ok/);
  assert.equal((await readFile(path.join(f.dir,'projects','python-fixture.txt'),'utf8')).replace(/\r\n/g,'\n'),'Python executed locally.\n');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.ok(saved.actions.some(action=>action.tool==='python_run'&&action.success===true));
});

test('explicit single-agent chat executes enabled tools and saves actions without starting an Agent Team',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'ordinary-agent-tools'});
  const id=created.body.session.id;
  const reply=await f.api(`/api/sessions/${id}/messages`,'POST',{content:'Create a small project and write its README.',model:'ordinary-agent-tools',agent:true,run:false,publish:false});
  assert.equal(reply.status,200);
  assert.match(reply.text,/The ordinary chat project is ready/);
  const requests=f.recorded.filter(request=>request.model==='ordinary-agent-tools');
  assert.equal(requests.length,3,'The chat runs real create/write tool round trips before its answer');
  for(const request of requests){
    const names=request.tools.map(tool=>tool.function.name);
    assert.ok(names.includes('site_create')&&names.includes('site_write'));
    assert.ok(!names.some(name=>['site_install','site_task','site_dev_start','site_publish'].includes(name)),'Run and Public remain opt-in');
  }
  assert.match(await readFile(path.join(f.dir,'projects','main-chat-tools','index.html'),'utf8'),/Ordinary chat project/);
  assert.equal(await readFile(path.join(f.dir,'projects','main-chat-tools','README.md'),'utf8'),'# Created from ordinary chat\n');
  const saved=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.deepEqual(saved.actions.map(action=>action.tool),['site_create','site_write']);
  assert.equal((await f.api('/api/teams')).body.tasks.length,0,'The requested single-agent mode must not submit a six-role workflow');
  const offSession=await f.api('/api/sessions','POST',{model:'ordinary-agent-tools'});
  const offReply=await f.api(`/api/sessions/${offSession.body.session.id}/messages`,'POST',{content:'Answer without project tools.',model:'ordinary-agent-tools',agent:false,run:false,publish:false});
  assert.equal(offReply.status,200);assert.match(offReply.text,/Ordinary response without tools/);
  assert.equal(f.recorded.at(-1).tools,undefined,'Explicit agent:false removes the tools from the model request');
  assert.equal((await f.api('/api/teams')).body.tasks.length,0);
});

async function executionReply(f,model,content,extra={}){
  const created=await f.api('/api/sessions','POST',{model});
  const id=created.body.session.id;
  const response=await f.api(`/api/sessions/${id}/messages`,'POST',{content,model,agent:true,run:false,publish:false,...extra});
  const session=(await f.api(`/api/sessions/${id}`)).body.session;
  return {id,response,session,message:session.messages.at(-1)};
}

test('site tools resolve a displayed project path once and report canonical paths',async t=>{
  const f=await createFixture(t);
  const project=path.join(f.dir,'projects','pokemon-center-bot');
  await mkdir(path.join(project,'src'),{recursive:true});
  await writeFile(path.join(project,'src','service.js'),'export const state = "old";\n');
  const result=await executionReply(f,'site-path-fixture','Update the existing program in the project.',{computer:false});
  assert.equal(result.response.status,200,result.response.text);
  assert.equal(await readFile(path.join(project,'src','service.js'),'utf8'),'export const state = "new";\n');
  assert.equal(await readFile(path.join(project,'src','extra.js'),'utf8'),'export const ready = true;\n');
  assert.equal(await readFile(path.join(project,'pokemon-center-bot','src','service.js'),'utf8').catch(()=>null),null);
  assert.deepEqual(result.message.actions.filter(action=>['site_patch','site_read','site_write'].includes(action.tool)).map(action=>action.success),[true,true,true]);
  const requests=f.recorded.filter(request=>request.model==='site-path-fixture');
  const results=requests.flatMap(request=>request.messages.filter(message=>message.role==='tool'&&['site_patch','site_read','site_write'].includes(message.tool_name)).map(message=>JSON.parse(message.content)));
  assert.ok(results.some(item=>item.patched===true&&item.file==='src/service.js'));
  assert.ok(results.some(item=>item.content?.includes('state = "new"')&&item.file==='src/service.js'));
  assert.ok(results.some(item=>item.file==='src/extra.js'));
  assert.equal(result.message.actions.filter(action=>action.success===false).length,0);
});

test('build controller corrects a code-only reply into actual saved files and fixed checks',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-code-first','Build a working local app and save its files in the project.');
  assert.equal(result.response.status,200);
  assert.match(await readFile(path.join(f.dir,'projects','code-first','app.js'),'utf8'),/Saved by the agent/);
  assert.deepEqual(result.message.actions.map(action=>action.tool),['site_create','site_write']);
  assert.equal(result.message.workflow.kind,'build');
  assert.ok(['verified','files_created'].includes(result.message.workflow.status));
  assert.ok(result.message.workflow.files.some(file=>file.project==='code-first'));
  assert.ok(result.message.workflow.checks.some(check=>check.project==='code-first'&&check.passed));
  assert.equal(result.message.workflow.commands.length,0,'Fixed validation does not execute a project script when Run is off');
  assert.ok(f.recorded.find(request=>request.model==='exec-code-first').tools.some(tool=>tool.function.name==='site_check'),'Read-only project validation is available with Run off');
  assert.match(result.response.text,/"type":"workflow"/);
  assert.deepEqual(result.message.execution.permissions,{agent:true,web:false,run:false,publish:false,computer:false});
  assert.equal((await f.api('/api/teams')).body.tasks.length,0);
});

test('Build this locally follow-up starts execution without a prior workflow and retains the original objective',async t=>{
  const f=await createFixture(t);
  const objective='A local dashboard that summarizes my saved files.';
  const content=`Continue building and verifying this request locally: ${objective}\nCreate and update the actual files, then run the available checks.`;
  const result=await executionReply(f,'exec-code-first',content);
  assert.equal(result.message.workflow.kind,'build');
  assert.equal(result.message.workflow.objective,objective);
  assert.ok(['verified','files_created'].includes(result.message.workflow.status));
  assert.match(await readFile(path.join(f.dir,'projects','code-first','app.js'),'utf8'),/Saved by the agent/);
  assert.equal(result.session.messages.filter(message=>message.workflow).length,1,'There was no prior build workflow');
});

test('build controller stops after two corrective turns and preserves a code-only draft without claiming completion',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-never-tools','Build and save a local application for me.');
  assert.equal(f.recorded.filter(request=>request.model==='exec-never-tools').length,3);
  assert.equal(result.message.workflow.status,'not_started');
  assert.equal(result.message.workflow.files.length,0);
  assert.match(result.message.workflow.draftText,/console\.log/);
  assert.doesNotMatch(result.message.content,/requested program is complete/i);
  assert.ok(result.message.workflow.blockers.length>0);
});

test('inspection-only tool calls do not satisfy an artifact build request',async t=>{
  const f=await createFixture(t);
  const folder=path.join(f.dir,'projects','read-only-existing');await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'index.html'),'<h1>Original file</h1>');
  const result=await executionReply(f,'exec-read-only','Fix the existing app by implementing the requested changes in its files.');
  assert.equal(result.message.workflow.status,'not_started');
  assert.equal(result.message.workflow.files.length,0);
  assert.ok(result.message.actions.some(action=>action.tool==='site_read'));
  assert.equal(await readFile(path.join(folder,'index.html'),'utf8'),'<h1>Original file</h1>');
});

test('saved build files expose pending package install and scripts when Run is off',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-await-run','Build and test a local app with package scripts.');
  assert.equal(result.message.workflow.status,'awaiting_run');
  assert.equal(result.message.workflow.canResumeWithRun,true);
  const pending=result.message.workflow.pendingRuns.find(item=>item.project==='await-run');
  assert.ok(pending);assert.equal(pending.install,true);
  assert.deepEqual(pending.scripts.map(script=>script.name).sort(),['build','test']);
  assert.deepEqual(Object.fromEntries(pending.scripts.map(script=>[script.name,script.command])),{build:'node -e "console.log(1)"',test:'node -e "console.log(2)"'});
  assert.equal(result.message.workflow.commands.length,0);
  assert.ok(await readFile(path.join(f.dir,'projects','await-run','package.json'),'utf8'));
  assert.doesNotMatch(result.message.content,/everything is built and tested successfully/i);
});

test('a prebuild browser failure retains pending commands and the Run resume option',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-await-run-browser-error','Build and test a local app with package scripts.');
  assert.equal(result.message.workflow.status,'failed','A browser error remains a failure until a later successful check');
  assert.equal(result.message.workflow.canResumeWithRun,true,'Saved files with pending commands can be resumed with Run even after a browser failure');
  const pending=result.message.workflow.pendingRuns.find(item=>item.project==='console-error');
  assert.ok(pending);assert.equal(pending.install,true);
  assert.deepEqual(pending.scripts.map(script=>script.name).sort(),['build','test']);
  assert.equal(result.message.workflow.commands.length,0);
  assert.ok(result.message.workflow.checks.some(check=>check.failures.some(failure=>failure.includes('Fixture browser console error'))));
});

test('a real package command failure cannot become success because of model claims',async t=>{
  const f=await createFixture(t,{failingNpm:true});
  const result=await executionReply(f,'exec-command-fail','Build the app and run its build script.',{run:true});
  assert.equal(result.message.workflow.status,'failed');
  const command=result.message.workflow.commands.find(item=>item.project==='command-fail'&&item.script==='build');
  assert.ok(command);assert.equal(command.success,false);assert.equal(command.exitCode,7);
  assert.doesNotMatch(result.message.content,/build succeeded and everything works/i);
  assert.ok(result.message.workflow.blockers.length>0);
});

test('site_task exposes the failing assertion after a long test log',async t=>{
  const f=await createFixture(t,{fixtureNpm:true});
  const log='✔ passing project check\n'.repeat(200)+'\n✖ failing tests:\ntest at test\\notify.test.js:62:1\n✖ service fires a webhook once\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  0 !== 1\n  at TestContext.<anonymous> (test\\notify.test.js:79:10)\n';
  await writeFile(path.join(f.dir,'tools','fixture-npm.mjs'),`process.stdout.write(${JSON.stringify(log)});process.exitCode=1;\n`);
  const result=await executionReply(f,'exec-test-log-fail','Run the project test script and report the failing assertion.',{run:true});
  const failed=result.message.actions.find(action=>action.tool==='site_task');
  assert.equal(failed?.success,false);
  assert.match(failed.error,/notify\.test\.js:79:10/);
  assert.match(failed.error,/0 !== 1/);
  const toolOutput=f.recorded.flatMap(request=>request.messages).find(message=>message.role==='tool'&&message.tool_name==='site_task');
  assert.match(toolOutput.content,/0 !== 1/,'The model also receives the useful assertion.');
});

test('native npm install failures identify the missing Windows C++ toolchain and recovery',async t=>{
  const f=await createFixture(t,{nativeInstallFailure:true});
  const result=await executionReply(f,'exec-native-install-fail','Create the local project and install its dependencies.',{run:true});
  const install=result.message.actions.find(action=>action.tool==='site_install');
  assert.ok(install,JSON.stringify(result.message.actions));
  assert.equal(install.success,false);
  assert.match(install.error,/Visual Studio Build Tools were not found/i);
  assert.match(install.error,/native-addon/);
  assert.match(install.error,/prebuilt binary|pure-JavaScript/i);
  assert.doesNotMatch(install.error,/gyp ERR! stack at process\.processTicksAndRejections/);
});

test('an authorized startup attempt failure prevents verified completion without pending build or test scripts',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-start-fail','Build and run a local app, then verify it works.',{run:true});
  assert.equal(result.message.workflow.status,'failed');
  assert.equal(result.message.workflow.pendingRuns.length,0,'The manifest contains only a start script');
  const command=result.message.workflow.commands.find(item=>item.project==='start-fail'&&item.script==='missing');
  assert.ok(command);assert.equal(command.success,false);assert.equal(command.exitCode,null,'No child process exit code is invented for a rejected startup');
  assert.match(command.error,/Script missing is not defined in package\.json/);
  assert.doesNotMatch(result.message.content,/app is running and fully verified/i);
});

test('package command output invalidates a previously successful fixed file check',async t=>{
  const f=await createFixture(t,{fixtureNpm:true});
  const result=await executionReply(f,'exec-invalid-output','Build a local app and run its build script, then verify the generated output.',{run:true});
  assert.equal(result.message.workflow.status,'failed');
  const command=result.message.workflow.commands.find(item=>item.project==='invalid-output'&&item.script==='build');
  assert.ok(command);assert.equal(command.success,true);assert.equal(command.exitCode,0);
  const priorCheck=f.recorded.flatMap(request=>request.messages||[]).find(message=>message.role==='tool'&&message.tool_name==='site_check');
  assert.ok(priorCheck);assert.equal(JSON.parse(priorCheck.content).passed,true,'The explicit check passed before the build command generated its output');
  assert.equal(await readFile(path.join(f.dir,'projects','invalid-output','generated.js'),'utf8'),'const = ;\n');
  const check=result.message.workflow.checks.find(item=>item.project==='invalid-output');
  assert.ok(check);assert.equal(check.passed,false);
  assert.ok(check.failures.some(failure=>failure.includes('generated.js')),'The final validation must check the new command output');
  assert.doesNotMatch(result.message.content,/generated output is valid/i);
});

test('browser console errors prevent verified completion even when the page audit has no DOM issues',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-browser-error','Build a local website and verify that it works.');
  assert.equal(result.message.workflow.status,'failed');
  const check=result.message.workflow.checks.find(item=>item.project==='console-error');
  assert.ok(check);assert.equal(check.passed,false);
  assert.ok(check.failures.some(failure=>failure.includes('Fixture browser console error: widget is not defined')));
  assert.ok(!check.failures.some(failure=>failure.includes('Preview overflows')),'The workflow audit returned no DOM issues');
  assert.equal(result.message.workflow.commands.length,0,'The console audit does not require package execution');
  assert.doesNotMatch(result.message.content,/page is verified and has no runtime errors/i);
});

test('informational code requests do not trigger forced builds or corrective retries',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-explain','Explain how to build a small local app and show a short example.');
  assert.equal(result.message.workflow,undefined);
  assert.equal(f.recorded.filter(request=>request.model==='exec-explain').length,1);
  assert.match(result.message.content,/console\.log/);
});

test('an agent-off reply cannot execute a tool call emitted by the model',async t=>{
  const f=await createFixture(t);
  const result=await executionReply(f,'exec-agent-off','Build a local app.',{agent:false});
  assert.equal(await readFile(path.join(f.dir,'projects','forbidden-agent-off','index.html'),'utf8').catch(()=>null),null);
  assert.equal(result.message.actions.length,0);
  assert.equal(result.message.execution.permissions.agent,false);
  assert.equal(f.recorded.at(-1).tools,undefined);
});

test('cancellation retains real saved files and workflow evidence',async t=>{
  const f=await createFixture(t);
  const created=await f.api('/api/sessions','POST',{model:'exec-cancel'}),id=created.body.session.id;
  const pending=f.api(`/api/sessions/${id}/messages`,'POST',{content:'Build a local app and save its files.',model:'exec-cancel',agent:true,run:false,publish:false},{timeoutMs:45000});
  const file=path.join(f.dir,'projects','cancel-build','README.md');
  const written=await within(f.cancelPostWrite,30000,()=> 'No post-write inference request arrived before cancellation: '+JSON.stringify({requests:f.recorded.filter(request=>request.model==='exec-cancel').map(request=>request.messages.filter(message=>message.role==='tool')),log:f.log()}));
  assert.ok(written,'The model must receive the committed write result before cancellation');
  const writeResult=JSON.parse(written.content);
  assert.equal(writeResult.error,undefined,JSON.stringify(writeResult));
  assert.notEqual(writeResult.success,false,JSON.stringify(writeResult));
  assert.equal(await readFile(file,'utf8'),'Saved before cancellation.\n','The build must save a file before cancellation');
  await f.api(`/api/sessions/${id}/stop`,'POST',{});await pending;
  const message=(await f.api(`/api/sessions/${id}`)).body.session.messages.at(-1);
  assert.equal(await readFile(file,'utf8'),'Saved before cancellation.\n');
  assert.ok(message.actions.some(action=>action.tool==='site_write'));
  assert.equal(message.workflow.kind,'build');
  assert.notEqual(message.workflow.status,'verified');
  assert.equal(message.responseState,'stopped');
  assert.ok(message.workflow.files.some(file=>file.project==='cancel-build'));
  assert.equal(Number.isInteger(message.responseDurationMs),true);
  assert.ok(message.responseDurationMs>=0);
});
