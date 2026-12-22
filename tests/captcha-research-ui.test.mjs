import {revealControl} from './helpers/ui-controls.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir,stat} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url))),sourceRoot=process.env.VANTA_CANDIDATE_ROOT||root;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const executable=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser','chrome-win','headless_shell.exe'));
const available=Boolean(runtime&&executable&&(await stat(executable).catch(()=>null))?.isFile());
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('research panel defaults to automatic detection and distinguishes detection from verified results, cancellation and audio',{skip:available?false:'Bundled Chromium required',timeout:30000},async t=>{
  const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');
  const requests=[],jobs=[];
  let settings={enabled:false,provider:'ollama',localModel:'qwen3.8:27b',openaiModel:'gpt-6.1-sol',geminiModel:'gemini-2.5-flash'},keyStored=false;
  const demos=[{id:'auto',name:'Auto-detect challenge',url:'https://2captcha.com/demo/normal'},{id:'text',name:'Text CAPTCHA',url:'https://2captcha.com/demo/normal'},{id:'complicated_text',name:'Distorted text'},{id:'recaptcha_v2',name:'reCAPTCHA v2 demo'},{id:'puzzle',name:'Slider puzzle'},{id:'audio',name:'Audio transcription'}];
  const server=http.createServer(async(req,res)=>{
    try{
      const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
      if(req.url.startsWith('/api/captcha-research')){
        let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):undefined;requests.push({url:req.url,method:req.method,body});
        if(req.url==='/api/captcha-research')return json({settings,providers:{openai:{ready:true},gemini:{keyStored},ollama:{models:[{name:'qwen3.8:27b'}]}},demos,jobs,license:{summary:'Research, education, or authorized security testing only. No commercial use.'}});
        if(req.url==='/api/captcha-research/settings'){const{googleApiKey,...next}=body;settings=next;if(googleApiKey)keyStored=true;return json({settings});}
        if(req.url==='/api/captcha-research/jobs'){const job={id:'job-'+(jobs.length+1),status:'running',demo:body.demo,provider:settings.provider,model:settings[settings.provider==='ollama'?'localModel':settings.provider==='openai'?'openaiModel':'geminiModel'],startedAt:new Date().toISOString(),attempts:1,modelCalls:1,usage:{inputTokens:44,outputTokens:7},message:'Analyzing the demo screenshot.',events:[{time:new Date().toISOString(),message:'Isolated demo opened.'}]};jobs.unshift(job);res.statusCode=202;return json({job});}
        if(req.url.endsWith('/cancel')){const id=req.url.split('/').at(-2),job=jobs.find(item=>item.id===id);job.status='cancelled';job.endedAt=new Date().toISOString();job.message='Run cancelled.';return json({job});}
        res.statusCode=404;return json({error:'Unexpected research route'});
      }
      if(req.url==='/api/status')return json({ollama:{online:true,models:[{name:'qwen3.8:27b',details:{family:'qwen35'}}],loaded:[]},gpu:null});
      if(req.url==='/api/cloud')return json({enabled:false,usage:{}});
      if(req.url==='/api/preferences')return json({memoryInjection:false,stats:{},latest:[]});
      if(req.url==='/api/speculative')return json({enabled:false,config:{}});
      if(req.url==='/api/sessions')return json({sessions:[]});
      if(req.url.startsWith('/api/'))return json({ok:true});
      const file={'/':'index.html','/app.js':'app.js','/teams.js':'teams.js','/research.js':'research.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'}[req.url];
      if(!file){res.statusCode=404;return res.end();}
      res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await readFile(path.join(sourceRoot,'public',file)));
    }catch(error){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const browser=await chromium.launch({headless:true,executablePath:executable});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  assert.equal(requests.length,0,'Closed optional lab does not load/run experiments.');
  await (await revealControl(page,'#research-open')).click();
  await page.locator('#research-save:enabled').waitFor();
  assert.equal(await page.locator('#research-enabled').isChecked(),false);assert.equal(await page.locator('#research-run').isDisabled(),true);
  assert.equal(await page.locator('#research-demo').inputValue(),'auto');assert.match(await page.locator('#research-demo-description').textContent(),/Automatically detects.*text demo/);
  assert.match(await page.locator('#research-disclosure').textContent(),/on this computer.*No automatic cloud/);
  const requestsAtOpen=requests.length;await sleep(2200);assert.equal(requests.length,requestsAtOpen,'Disabled idle lab does not poll or run.');
  await (await revealControl(page,'label[for="research-enabled"]')).click();await (await revealControl(page,'#research-save')).click();await page.locator('#research-run:enabled').waitFor();
  await (await revealControl(page,'#research-target-url')).fill('http://127.0.0.1:12345/research-fixture');assert.match(await page.locator('#research-demo-description').textContent(),/detects.*visible controls/);assert.equal(await page.locator('#research-run').textContent(),'Run research');
  await (await revealControl(page,'#research-run')).click();await page.locator('[data-id="job-1"] .research-cancel').waitFor();
  assert.equal(requests.filter(item=>item.url==='/api/captcha-research/jobs').length,1);assert.equal(await page.locator('#research-run').isDisabled(),true);
  assert.deepEqual(requests.find(item=>item.url==='/api/captcha-research/jobs').body,{demo:'auto',url:'http://127.0.0.1:12345/research-fixture'});
  jobs[0].detectedDemo='recaptcha_v2';jobs[0].detectionEvidence='Visible reCAPTCHA checkbox <img src=x onerror=alert(1)>';
  await (await revealControl(page,'#research-refresh')).click();await page.locator('[data-id="job-1"] .research-job-detection').waitFor();
  assert.equal(await page.locator('[data-id="job-1"] .research-job-detection').textContent(),'Detected: reCAPTCHA v2 demo');assert.match(await page.locator('[data-id="job-1"] .research-detection-evidence').textContent(),/Visible reCAPTCHA checkbox <img/);assert.equal(await page.locator('[data-id="job-1"] .research-detection-evidence img').count(),0);assert.equal(await page.locator('[data-id="job-1"] .research-job-state').textContent(),'Running');
  const elapsedBefore=await page.locator('.research-elapsed').first().textContent();
  await page.waitForFunction(previous=>{const value=document.querySelector('.research-elapsed')?.textContent;return Boolean(value)&&value!==previous;},elapsedBefore,{timeout:5000});
  assert.notEqual(await page.locator('.research-elapsed').first().textContent(),elapsedBefore);
  await (await revealControl(page,'.research-cancel')).click();await page.waitForFunction(()=>document.querySelector('[data-id="job-1"]')?.dataset.status==='cancelled');assert.equal(await page.locator('.research-cancel').count(),0);
  await (await revealControl(page,'#research-target-url')).fill('');await (await revealControl(page,'#research-demo')).selectOption('text');assert.match(await page.locator('#research-demo-description').textContent(),/Demo page:/);assert.equal(await page.locator('#research-run').textContent(),'Run demo');
  await (await revealControl(page,'#research-provider')).selectOption('gemini');assert.match(await page.locator('#research-disclosure').textContent(),/Google Gemini receives.*screenshots/);assert.equal(await page.locator('#research-run').isDisabled(),true);
  await (await revealControl(page,'#research-google-key')).fill('test-key-not-real');await (await revealControl(page,'#research-save')).click();await page.locator('#research-run:enabled').waitFor();
  assert.equal(await page.locator('#research-google-key').inputValue(),'');assert.match(await page.locator('#research-google-key-status').textContent(),/saved securely/);
  await (await revealControl(page,'#research-run')).click();await page.locator('[data-id="job-2"]').waitFor();
  assert.deepEqual(requests.filter(item=>item.url==='/api/captcha-research/jobs').at(-1).body,{demo:'text'});
  jobs[0].status='unverified';jobs[0].message='The provider answered, but the demo did not confirm success.';jobs[0].endedAt=new Date().toISOString();jobs[0].result={verified:false};
  await (await revealControl(page,'#research-refresh')).click();await page.waitForFunction(()=>document.querySelector('[data-id="job-2"] .research-job-state')?.textContent==='Not verified');
  assert.doesNotMatch(await page.locator('[data-id="job-2"]').textContent(),/Verified/);
  jobs[0].status='completed';jobs[0].result={verified:true,evidence:'Demo page reports verification success.'};await (await revealControl(page,'#research-refresh')).click();await page.waitForFunction(()=>document.querySelector('[data-id="job-2"] .research-job-state')?.textContent==='Verified');
  assert.match(await page.locator('[data-id="job-2"] .research-evidence').textContent(),/Demo page reports/);assert.match(await page.locator('[data-id="job-2"] .research-job-usage').textContent(),/44 input \/ 7 output/);
  await (await revealControl(page,'#research-provider')).selectOption('ollama');await (await revealControl(page,'#research-save')).click();await page.locator('#research-run:enabled').waitFor();await (await revealControl(page,'#research-demo')).selectOption('audio');assert.equal(await page.locator('#research-run').isDisabled(),true);assert.match(await page.locator('#research-demo-description').textContent(),/Audio needs OpenAI or Gemini/);
  await (await revealControl(page,'#research-provider')).selectOption('openai');await (await revealControl(page,'#research-save')).click();await page.locator('#research-run:enabled').waitFor();
  await (await revealControl(page,'#research-audio')).setInputFiles({name:'sample.wav',mimeType:'audio/wav',buffer:Buffer.from('RIFF fixture audio')});await (await revealControl(page,'#research-run')).click();await page.locator('[data-id="job-3"]').waitFor();
  const audioRequest=requests.filter(item=>item.url==='/api/captcha-research/jobs').at(-1);assert.equal(audioRequest.body.audio.mimeType,'audio/wav');assert.equal(Buffer.from(audioRequest.body.audio.base64,'base64').toString(),'RIFF fixture audio');assert.equal(await page.locator('#research-audio').inputValue(),'');
  jobs[0].status='completed';jobs[0].endedAt=new Date().toISOString();jobs[0].result={transcription:'A B C',verified:false};await (await revealControl(page,'#research-refresh')).click();await page.waitForFunction(()=>document.querySelector('[data-id="job-3"] .research-job-state')?.textContent==='Transcribed');assert.equal(await page.locator('.research-transcript').textContent(),'A B C');
  await page.screenshot({path:path.resolve(root,'../../work/captcha-research-ui.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.equal(await page.locator('#research-dialog').evaluate(node=>node.scrollWidth>node.clientWidth),false,'Research panel fits a narrow viewport.');
  assert.deepEqual(errors,[]);
});
