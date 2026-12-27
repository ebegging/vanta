import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(import.meta.dirname);
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
test('change report UI lazily renders exact escaped lines, failures and coverage',async t=>{
 assert.ok(runtime,'Bundled runtime required for UI verification');const {chromium}=createRequire(path.join(runtime,'package.json'))('playwright');const browser=await chromium.launch({headless:true,executablePath:process.env.VANTA_CHROMIUM_EXECUTABLE||path.join(runtime,'browser/chrome-win/headless_shell.exe')});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:390,height:900}});await page.setContent('<div id="host"></div>');await page.addStyleTag({content:await readFile(path.join(root,'public/change-reports.css'),'utf8')});await page.addScriptTag({content:await readFile(path.join(root,'public/change-reports.js'),'utf8')});
 const report={id:'11111111-1111-4111-8111-111111111111',status:'partial',files:1,added:1,removed:1,changes:[{path:'project/very-long-folder-name/very-long-source-file-name.js',status:'modified',diff:{added:1,removed:1,minimal:true,lines:[{kind:'-',oldLine:7,newLine:null,text:'old'},{kind:'+',oldLine:null,newLine:7,text:'<img src=x onerror="window.injected=true">'}]}}],evidence:{commands:[{tool:'site_task',status:'failed',exitCode:1}],taskError:'Actual test failed'},coverage:{excluded:[{path:'node_modules',reason:'Dependencies'}]},note:'Observed net changes; not proof of task completion.'};
 await page.evaluate(value=>{window.report=value;window.requests=0;window.fetch=async()=>{window.requests++;return {ok:true,json:async()=>window.report};};window.VantaChanges.update(document.querySelector('#host'),{changeReport:value});},report);
 assert.equal(await page.evaluate(()=>window.requests),0);await page.locator('.vanta-change-report > summary').click();await page.waitForFunction(()=>window.requests===1&&document.querySelector('.change-report-file'));await page.locator('.change-report-file > summary').click();
 assert.equal(await page.locator('.change-report-diff [data-kind="+"]').textContent(),'          7 + <img src=x onerror="window.injected=true">\n');assert.equal(await page.locator('img').count(),0);assert.equal(await page.evaluate(()=>window.injected),undefined);
 assert.match(await page.locator('.vanta-change-report').textContent(),/Actual test failed/);assert.match(await page.locator('.vanta-change-report').textContent(),/incomplete coverage/);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.waitForFunction(()=>window.requests===2);
 await page.evaluate(()=>window.VantaChanges.update(document.querySelector('#host'),{actions:[{tool:'site_write',success:true}]}));await page.locator('.vanta-change-report > summary').click();assert.match(await page.locator('#host').innerText(),/No before\/after baseline/);assert.equal(await page.evaluate(()=>window.requests),2);
});
