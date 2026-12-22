import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser','chrome-win','headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('missing CLI input is recoverable, survives reload and resolves only after a configured successful command',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
  const sessionId='11111111-1111-4111-8111-111111111111';
  const session={id:sessionId,title:'Python CLI fixture',model:'qwen3:14b',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),messages:[]};
  const pending={tool:'site_task',project:'cart-bot',script:'run',args:[],success:false,recoverable:true,status:'needs_input',launched:false,requiredArguments:[{flags:['--site','-s'],dest:'site'}],detail:'Required argument --site is missing. <script>window.cliInjected=true</script>',guidance:'Inspect config/ and ask for the intended site before supplying --site. Do not pick an example automatically.'};
  let stream=null;
  const server=http.createServer(async(req,res)=>{
    try{
      const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
      if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:session.model}],loaded:[]},gpu:null});
      if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
      if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
      if(req.url==='/api/speculative')return json({enabled:false,config:{}});
      if(req.url==='/api/sessions')return json({sessions:[{...session,messages:undefined}]});
      if(req.url===`/api/sessions/${sessionId}`)return json({session});
      if(req.url==='/api/teams')return json({tasks:[]});
      if(req.url===`/api/sessions/${sessionId}/messages`){let body='';for await(const chunk of req)body+=chunk;session.messages.push({id:'user-fixture',role:'user',content:JSON.parse(body).content});res.writeHead(200,{'Content-Type':'application/x-ndjson'});res.flushHeaders();stream=res;return;}
      if(req.url?.startsWith('/api/'))return json({ok:true});
      const files={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'};
      const file=files[req.url];if(!file){res.writeHead(404);return res.end();}
      res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(sourceRoot,'public',file)));
    }catch(error){res.writeHead(500);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{stream?.end();server.closeAllConnections();server.close(resolve);}));
  const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(id=>localStorage.setItem('vanta.lastSession.v1',id),sessionId);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('#message-input').fill('Run the Python fixture.');await page.locator('#send-button').click();
  const deadline=Date.now()+5000;while(!stream&&Date.now()<deadline)await delay(10);assert.ok(stream);
  stream.write(JSON.stringify({type:'agent_actions',actions:[pending]})+'\n');
  const panel=()=>page.locator('.message.assistant').last().locator('.agent-actions');
  await panel().waitFor();assert.match(await panel().textContent(),/1 needs input/);
  assert.match(await panel().textContent(),/Needs input: task/);
  assert.match(await panel().textContent(),/Command needs input/);
  assert.match(await panel().textContent(),/No process was started/);
  assert.match(await panel().textContent(),/Do not pick an example automatically/);
  assert.equal(await panel().locator('.agent-error-details').count(),0);
  assert.equal(await panel().locator('script').count(),0);assert.equal(await page.evaluate(()=>window.cliInjected),undefined);
  const answer={id:'answer-fixture',role:'assistant',model:session.model,content:'This command needs a site config.',actions:[pending],responseState:'completed',createdAt:new Date().toISOString()};
  session.messages.push(answer);stream.write(JSON.stringify({type:'done',message:answer,complete:true})+'\n');stream.end();stream=null;
  await page.reload();await panel().waitFor();assert.match(await panel().textContent(),/1 needs input/);
  if(process.env.VANTA_UI_EVIDENCE_DIR){await mkdir(process.env.VANTA_UI_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.VANTA_UI_EVIDENCE_DIR,'python-cli-needs-input.png'),fullPage:true});}
  const completed=overrides=>({tool:'site_task',project:'cart-bot',script:'run',success:true,completed:true,exitCode:0,args:['--site','config/store with spaces.json'],...overrides});
  // Help and discovery succeeding are useful observations, not completed execution.
  answer.actions=[pending,completed({args:['--help']}),completed({args:['--list-sites']}),completed({args:['--site','config/store.json','--help']}),completed({args:['--site','config/store.json','--list-sites']}),completed({project:'other-project'}),completed({script:'test'}),completed({informational:true})];
  await page.reload();await panel().waitFor();assert.match(await panel().textContent(),/1 needs input/);assert.doesNotMatch(await panel().textContent(),/Required input supplied/);
  // A later real failure is still counted and the original missing input remains.
  const failure={tool:'site_task',project:'cart-bot',script:'run',args:['--site','missing.json'],success:false,exitCode:1,error:'Site configuration was not found.'};
  answer.actions=[pending,failure];await page.reload();await panel().waitFor();
  assert.match(await panel().textContent(),/1 needs input · 1 failed/);assert.match(await panel().locator('.agent-error-details').textContent(),/Site configuration was not found/);
  // An alias or --flag=value form is accepted only when execution really succeeds.
  for(const args of [['-s','config/store with spaces.json'],['--site=config/store with spaces.json']]){
    answer.actions=[pending,completed({args})];await page.reload();await panel().waitFor();
    assert.doesNotMatch(await panel().textContent(),/needs input|Failed:|failed tool/i);
    assert.match(await panel().textContent(),/Required input supplied: task/);
    assert.equal(await panel().locator('.agent-recovery-details').count(),0);
    assert.equal(await panel().locator('.agent-error-details').count(),0);
  }
  // A browser dependency can fail after Python starts: preserve that launch fact.
  const setup={tool:'site_task',project:'cart-bot',script:'run',args:['--site','config/store.json'],success:false,recoverable:true,status:'needs_setup',launched:true,detail:'Browser setup required: the browser executable is unavailable.',guidance:'Complete browser setup before retrying.'};
  answer.actions=[setup,failure];await page.reload();await panel().waitFor();
  assert.match(await panel().textContent(),/1 needs setup · 1 failed/);
  const recovery=()=>panel().locator('.agent-recovery-details');
  assert.match(await recovery().textContent(),/The application process started, but setup is incomplete/);
  assert.doesNotMatch(await recovery().textContent(),/No process was started/);
  assert.match(await panel().locator('.agent-error-details').textContent(),/Site configuration was not found/);
  // Preflight setup failures and older records without launch metadata retain their meaning.
  for(const action of [{...setup,launched:false},Object.fromEntries(Object.entries(setup).filter(([key])=>key!=='launched'))]){
    answer.actions=[action];await page.reload();await panel().waitFor();
    assert.match(await recovery().textContent(),/No process was started/);
    assert.doesNotMatch(await recovery().textContent(),/The application process started/);
  }
  answer.actions=[setup,completed({launchManaged:true,launched:true,running:true})];
  await page.reload();await panel().waitFor();
  const resolved=panel().locator('.web-source-link').filter({hasText:'Launch setup resolved:'});
  assert.match(await resolved.getAttribute('title'),/earlier process started but setup remained incomplete/);
  assert.doesNotMatch(await resolved.getAttribute('title'),/did not start a process/);
  assert.deepEqual(errors,[]);
});
