import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,stat,lstat,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url))),sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
const worker=path.join(sourceRoot,'tools/browser-worker.mjs');
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const chromium=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&chromium&&(await stat(chromium).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium is required; set VANTA_RUNTIME_ROOT and VANTA_CHROMIUM_EXECUTABLE.'};
const url='https://research.example.org/fixture';
const document=(body,extra='')=>`<!doctype html><html><head><title>Research capture fixture</title><style>body{font:16px sans-serif}th,td{padding:4px;min-width:40px}</style>${extra}</head><body><main><h1>Research capture fixture</h1><p>This fixture documents observed public research values without inferring missing records.</p>${body}</main></body></html>`;
const cell=(text,header=false,rowSpan=1,colSpan=1)=>({text,header,rowSpan,colSpan});

// Patch only this disposable process: retain the production URL and route
// checks, but fulfill every continued browser request from local fixture data.
// No local-URL exception or network-capable test switch enters the worker.
const wrapper=String.raw`
import dns from 'node:dns/promises';
import {syncBuiltinESMExports,createRequire} from 'node:module';
import {readFileSync,appendFileSync} from 'node:fs';
import path from 'node:path';
dns.lookup=async()=>[{address:'93.184.216.34',family:4}];syncBuiltinESMExports();
const require=createRequire(path.join(process.env.VANTA_RUNTIME_ROOT,'package.json'));
const {chromium}=require('playwright'),launch=chromium.launch.bind(chromium);
const fixture=JSON.parse(readFileSync(process.env.FIXTURE_INPUT,'utf8'));
const trace=event=>appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify(event)+'\n');
chromium.launch=async options=>{
  trace({event:'launch'});
  const browser=await launch({...options,args:[...(options.args||[]),'--host-resolver-rules=MAP * ~NOTFOUND']}),newContext=browser.newContext.bind(browser);
  browser.newContext=async options=>{
    const context=await newContext(options),newPage=context.newPage.bind(context);
    context.newPage=async()=>{
      const page=await newPage(),routePage=page.route.bind(page);
      page.route=async(pattern,handler)=>routePage(pattern,async route=>{
        await handler({request:()=>route.request(),abort:async code=>{trace({event:'abort',url:route.request().url()});await route.abort(code);},continue:async()=>{
          const requested=route.request().url();trace({event:'request',url:requested});
          const response=fixture.responses[requested]||{status:404,body:'Unconfigured offline fixture request'};
          await route.fulfill({status:response.status||200,contentType:response.contentType||'text/html; charset=utf-8',body:response.body||'',headers:response.headers||{}});
        }});
      });
      return page;
    };
    return context;
  };
  return browser;
};
await import(process.env.FIXTURE_WORKER);
`;

async function fixture(t,response,{responses={}}={}){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-research-capture-'));
  const input=path.join(dir,'fixture.json'),script=path.join(dir,'worker.mjs'),trace=path.join(dir,'trace.jsonl');
  await Promise.all([writeFile(input,JSON.stringify({responses:{[url]:typeof response==='string'?{body:response}:response,...responses}})),writeFile(script,wrapper)]);
  t.after(async()=>{const absolute=path.resolve(dir);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-research-capture-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  async function capture(extra={}){
    const child=spawn(process.execPath,[script],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:chromium,FIXTURE_INPUT:input,FIXTURE_TRACE:trace,FIXTURE_WORKER:pathToFileURL(worker).href},stdio:['pipe','pipe','pipe']});
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    const exitCode=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('Offline research worker timed out: '+stderr));},35000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);resolve(code);});child.stdin.end(JSON.stringify({kind:'scrape',url,settleMs:0,timeoutMs:10000,...extra}));});
    assert.ok(stdout.trim(),'Worker returned no result: '+stderr);
    const reply=JSON.parse(stdout.trim());assert.equal(exitCode,reply.ok?0:1,stderr);
    return reply;
  }
  const events=async()=>{const raw=await readFile(trace,'utf8').catch(()=>'' );return raw.trim().split('\n').filter(Boolean).map(JSON.parse);};
  return {capture,events};
}

test('capture retains visible table structure, exact text, empty values, headers and spans',options,async t=>{
  const f=await fixture(t,document(`<table><caption>Observed  prices</caption><thead><tr><th rowspan="2">Name</th><th colspan="3">Values</th></tr><tr><th>Empty</th><th>Missing</th><th>Price</th></tr></thead><tbody><tr><th>Alpha</th><td></td><td>—</td><td>$1,234.50</td></tr><tr><td rowspan="0">N/A</td><td>0</td><td style="white-space:pre">  exact  spaces\nnext line  </td><td>5%</td></tr></tbody></table>`));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);
  const result=reply.result;assert.equal(result.httpStatus,200);assert.equal(result.requestedUrl,url);assert.equal(result.url,url);assert.equal(result.extraction.schema,1);assert.equal(result.extraction.tablesComplete,true);assert.equal(result.extraction.markdownComplete,true);
  assert.deepEqual(result.extraction.tables,[{index:1,caption:'Observed prices',rows:[{cells:[cell('Name',true,2),cell('Values',true,1,3)]},{cells:[cell('Empty',true),cell('Missing',true),cell('Price',true)]},{cells:[cell('Alpha',true),cell(''),cell('—'),cell('$1,234.50')]},{cells:[cell('N/A',false,0),cell('0'),cell('exact  spaces\nnext line'),cell('5%')]}]}]);
  assert.match(result.markdown,/observed public research values/);assert.equal(result.characters,result.markdown.length);
  assert.equal(result.tableCapture.visibleRows,4);assert.equal(result.tableCapture.capturedCells,13);
  assert.equal(result.tableCapture.bytes,Buffer.byteLength(JSON.stringify(result.extraction.tables)));
  assert.deepEqual((await f.events()).filter(event=>event.event==='request').map(event=>event.url),[url]);
});

test('hidden tables, rows and cells are excluded and loaded DOM changes are captured',options,async t=>{
  const f=await fixture(t,document(`<table hidden><tr><td>Hidden table</td></tr></table><div style="opacity:0"><table><tr><td>Transparent ancestor</td></tr></table></div><table><caption style="display:none">Hidden caption</caption><tbody><tr><th>Visible column</th><th style="visibility:hidden">Hidden column</th></tr><tr hidden><td>Hidden row</td></tr><tr style="opacity:0"><td>Transparent row</td></tr><tr><td id="loaded">Before hydration</td><td style="display:none">Hidden cell</td></tr></tbody></table><script>document.getElementById('loaded').innerText='Loaded visible value'</script>`));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);
  assert.deepEqual(reply.result.extraction.tables,[{index:1,caption:null,rows:[{cells:[cell('Visible column',true)]},{cells:[cell('Loaded visible value')]}]}]);
  assert.equal(reply.result.tableCapture.visibleTables,1);assert.equal(reply.result.tableCapture.visibleCells,2);
});

test('div grids do not produce invented tables or rows',options,async t=>{
  const f=await fixture(t,document('<div role="grid"><div role="row"><div role="columnheader">Date</div><div role="cell">2026-01-01</div></div></div>'));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);assert.deepEqual(reply.result.extraction.tables,[]);assert.equal(reply.result.extraction.tablesComplete,true);
  assert.ok(reply.result.captureLimitations.some(item=>/No visible semantic HTML tables/.test(item)));
});

test('same-origin client redirects attribute tables and relative Markdown links to the loaded URL',options,async t=>{
  const finalUrl='https://research.example.org/final/report?version=2';
  const f=await fixture(t,{body:`<!doctype html><script>location.replace(${JSON.stringify(finalUrl)})</script>`},{responses:{[finalUrl]:{body:document('<p><a href="detail">Source detail</a> describes the visible observations on this page.</p><table><tr><th>Source</th></tr><tr><td>Final report value</td></tr></table>')}}});
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.url,finalUrl);assert.equal(reply.result.requestedUrl,url);assert.equal(reply.result.httpStatus,200);
  assert.match(reply.result.markdown,/https:\/\/research\.example\.org\/final\/detail/);assert.equal(reply.result.extraction.tables[0].rows[1].cells[0].text,'Final report value');
  assert.deepEqual((await f.events()).filter(event=>event.event==='request').map(event=>event.url),[url,finalUrl]);
});

test('HTTP receipt follows the final main document and is not replaced by a failed subresource',options,async t=>{
  const finalUrl='https://research.example.org/final/receipt',assetUrl='https://research.example.org/asset.js';
  const f=await fixture(t,{body:`<!doctype html><script>location.replace(${JSON.stringify(finalUrl)})</script>`},{responses:{[finalUrl]:{status:203,body:document('<p>Observed response for the final report.</p>',`<script src="${assetUrl}"></script>`)},[assetUrl]:{status:403,contentType:'application/javascript',body:'Blocked fixture asset'}}});
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.url,finalUrl);assert.equal(reply.result.requestedUrl,url);assert.equal(reply.result.httpStatus,203);
  assert.deepEqual((await f.events()).filter(event=>event.event==='request').map(event=>event.url),[url,finalUrl,assetUrl]);
});

test('a changed URL without a matching document receipt has unknown HTTP status',options,async t=>{
  const finalUrl='https://research.example.org/history-only';
  const f=await fixture(t,document(`<p>The current route has no new document response.</p><script>history.replaceState(null,'',${JSON.stringify(finalUrl)})</script>`));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.url,finalUrl);assert.equal(reply.result.requestedUrl,url);assert.equal(reply.result.httpStatus,null);
  assert.deepEqual((await f.events()).filter(event=>event.event==='request').map(event=>event.url),[url]);
});

test('all 730 loaded rows are retained without a fixed row cap or extra navigation',options,async t=>{
  const rows=Array.from({length:730},(_,index)=>`<tr><td>Record ${index+1}</td><td>${index===729?'Unknown':index}</td></tr>`).join('');
  const f=await fixture(t,document(`<table><tr><th>Record</th><th>Value</th></tr>${rows}</table><button onclick="fetch('/next')">Next page</button>`));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.extraction.tablesComplete,true);assert.equal(reply.result.extraction.tables[0].rows.length,731);
  assert.deepEqual(reply.result.extraction.tables[0].rows.at(-1),{cells:[cell('Record 730'),cell('Unknown')]});
  assert.equal(reply.result.tableCapture.visibleRows,731);assert.equal(reply.result.tableCapture.capturedRows,731);
  assert.deepEqual((await f.events()).filter(event=>event.event==='request').map(event=>event.url),[url]);
});

test('nested tables keep their own rows rather than duplicating rows into the parent',options,async t=>{
  const f=await fixture(t,document('<table><tr><td>Outer<table><tr><th>Inner</th></tr><tr><td>Value</td></tr></table></td></tr></table>'));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);const tables=reply.result.extraction.tables;
  assert.equal(tables.length,2);assert.deepEqual(tables.map(table=>table.index),[1,2]);assert.equal(tables[0].rows.length,1);assert.equal(tables[1].rows.length,2);
  assert.deepEqual(tables[1].rows,[{cells:[cell('Inner',true)]},{cells:[cell('Value')]}]);assert.match(tables[0].rows[0].cells[0].text,/Outer/);
});

test('table byte limits retain whole rows, report all visible counts, and never claim completion',options,async t=>{
  const rows=Array.from({length:130},(_,index)=>`<tr><td>Record ${index+1}</td><td>${'é'.repeat(5000)}</td></tr>`).join('');
  const f=await fixture(t,document(`<table>${rows}</table><table><tr><td>After the limit</td></tr></table>`));
  const reply=await f.capture();assert.equal(reply.ok,true,reply.error);const result=reply.result;
  assert.equal(result.extraction.tablesComplete,false);assert.equal(result.tableCapture.visibleTables,2);assert.equal(result.tableCapture.visibleRows,131);assert.equal(result.tableCapture.visibleCells,261);
  assert.ok(result.tableCapture.capturedRows>0&&result.tableCapture.capturedRows<130);assert.equal(result.tableCapture.capturedCells,result.tableCapture.capturedRows*2);
  assert.ok(Buffer.byteLength(JSON.stringify(result.extraction.tables))<=1_000_000);assert.equal(result.tableCapture.bytes,Buffer.byteLength(JSON.stringify(result.extraction.tables)));
  assert.ok(result.extraction.tables[0].rows.every(row=>row.cells.length===2&&row.cells[1].text.length===5000));
  assert.ok(result.captureLimitations.some(item=>/prefix of whole rows/.test(item)));
});

test('Markdown and HTML size truncation is explicit while DOM tables remain independent',options,async t=>{
  const markdown=await fixture(t,document(`<p>${'Long visible prose. '.repeat(8000)}</p><table><tr><td>Independent table value</td></tr></table>`));
  const reply=await markdown.capture();assert.equal(reply.ok,true,reply.error);assert.equal(reply.result.markdown.length,120000);assert.equal(reply.result.extraction.markdownComplete,false);assert.equal(reply.result.extraction.tablesComplete,true);
  assert.ok(reply.result.captureLimitations.some(item=>/Markdown output was truncated/.test(item)));
  const html=await fixture(t,document(`<!--${'x'.repeat(2_000_000)}--><table><tr><td>Table after HTML cutoff</td></tr></table>`));
  const cut=await html.capture();assert.equal(cut.ok,true,cut.error);assert.equal(cut.result.extraction.markdownComplete,false);assert.equal(cut.result.extraction.tablesComplete,true);
  assert.equal(cut.result.extraction.tables[0].rows[0].cells[0].text,'Table after HTML cutoff');assert.ok(cut.result.captureLimitations.some(item=>/HTML input was truncated/.test(item)));
});

test('main-document HTTP errors retain status and Retry-After without reading page data',options,async t=>{
  for(const status of [403,429,503]){
    const f=await fixture(t,{status,headers:{'retry-after':status===503?'Sun, 13 Dec 2026 20:00:00 GMT':'90'},body:document('<table><tr><td>Must not capture error-body data</td></tr></table>')});
    const reply=await f.capture();assert.equal(reply.ok,false);assert.equal(reply.httpStatus,status);assert.equal(reply.retryAfter,status===503?'Sun, 13 Dec 2026 20:00:00 GMT':'90');assert.match(reply.error,new RegExp('HTTP '+status));assert.equal(reply.result,undefined);
    assert.deepEqual((await f.events()).filter(event=>event.event==='request').map(event=>event.url),[url]);
  }
});

test('explicit rendered challenge interstitials stop capture but keyword discussion does not',options,async t=>{
  const blocked=await fixture(t,'<!doctype html><title>Just a moment...</title><h1>Verify you are human</h1><form id="challenge-form">Checking your browser before continuing</form>');
  const denial=await blocked.capture();assert.equal(denial.ok,false);assert.equal(denial.httpStatus,200);assert.equal(denial.code,'ACCESS_CHALLENGE');assert.equal(denial.accessChallenge,true);assert.equal(denial.challengeSignal,'visible_cloudflare_challenge_interstitial');
  const article=await fixture(t,document('<h2>CAPTCHA, access denied, and rate limiting</h2><p>An article can discuss challenge pages without being one.</p><form id="challenge-form" hidden>Hidden demo</form>'));
  const allowed=await article.capture();assert.equal(allowed.ok,true,allowed.error);assert.equal(allowed.result.extraction.tablesComplete,true);
});

test('production scrape URL restrictions still reject local addresses before launching Chromium',options,async t=>{
  const f=await fixture(t,document('<p>Unused</p>'));
  for(const candidate of ['http://127.0.0.1:8080/','http://localhost:8080/','http://192.168.1.1/','https://research.example.org:8443/']){
    const reply=await f.capture({url:candidate,local:true});assert.equal(reply.ok,false);assert.match(reply.error,/standard ports|Private/);
  }
  assert.deepEqual(await f.events(),[]);
});
