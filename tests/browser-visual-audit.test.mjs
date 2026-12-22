import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,readdir,stat,lstat,rm} from 'node:fs/promises';

const testRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||testRoot;
const worker=path.join(sourceRoot,'tools/browser-worker.mjs');
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(testRoot,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(testRoot,'.vanta-runtime',entry.name);}
const chromium=process.env.VANTA_CHROMIUM_EXECUTABLE||(runtime&&path.join(runtime,'browser/chrome-win/headless_shell.exe'));
const available=Boolean(runtime&&chromium&&(await stat(chromium).catch(()=>null))?.isFile());
const options={skip:available?false:'Bundled Chromium is required; set VANTA_RUNTIME_ROOT and VANTA_CHROMIUM_EXECUTABLE.'};

async function fixture(t,html){
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-visual-audit-'));
  let crossOriginHits=0;
  const external=http.createServer((_req,res)=>{crossOriginHits++;res.setHeader('Content-Type','application/javascript');res.end('throw new Error("A blocked fixture script must never execute");');});
  await new Promise(resolve=>external.listen(0,'127.0.0.1',resolve));
  const crossOrigin='http://127.0.0.1:'+external.address().port;
  const requests=[];
  const server=http.createServer((req,res)=>{requests.push(req.url);res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html.replaceAll('CROSS_ORIGIN',crossOrigin));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    for(const item of [server,external]){item.closeAllConnections();await new Promise(resolve=>item.close(resolve));}
    const absolute=path.resolve(dir);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-visual-audit-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);
    await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  async function audit(){
    const output=path.join(dir,'audit.png');
    const action={kind:'visual',local:true,url:'http://127.0.0.1:'+server.address().port+'/',width:960,height:720,output,settleMs:0,timeoutMs:15000};
    const child=spawn(process.execPath,[worker],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:chromium,OPEN_BROWSER:'0'},stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    const exitCode=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{child.kill();reject(Error('Visual worker timed out: '+stderr));},30000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);resolve(code);});child.stdin.end(JSON.stringify(action));
    });
    assert.equal(exitCode,0,stdout+'\n'+stderr);const reply=JSON.parse(stdout.trim());assert.equal(reply.ok,true,JSON.stringify(reply));
    const bytes=await readFile(output);assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    return reply.result;
  }
  return {audit,crossOrigin,requests,crossOriginHits:()=>crossOriginHits};
}
const document=(css,body)=>'<!doctype html><html><head><title>Visual evidence fixture</title><style>html,body{margin:0;padding:12px;font:16px Arial,sans-serif;background:white;color:#111}p{margin:10px 0}'+css+'</style></head><body>'+body+'</body></html>';
const contrast=result=>result.issues.filter(issue=>['low-contrast','possible-low-contrast'].includes(issue.type));

test('the reported translucent stock badges retain their actual readable composited contrast',options,async t=>{
  const f=await fixture(t,document('html,body{background:#0f1730;color:#e2e8f0}.badge{display:inline-block;padding:8px;margin:8px}#stock-in{color:#bbf7d0;background:rgba(34,197,94,.12)}#stock-low{color:#fde68a;background:rgba(245,158,11,.12)}#stock-out{color:#fecaca;background:rgba(239,68,68,.12)}','<span class="badge" id="stock-in">In stock today</span><span class="badge" id="stock-low">Low stock today</span><span class="badge" id="stock-out">Out of stock today</span>'));
  const result=await f.audit();assert.deepEqual(contrast(result),[]);assert.equal(result.contrastChecks.measured,3);assert.equal(result.contrastChecks.failed,0);assert.equal(result.contrastChecks.unmeasured,0);
  assert.deepEqual(result.contrastReview,[]);assert.equal(result.failedRequests,0);assert.deepEqual(result.networkFailures,[]);
});

test('real low contrast on inherited backgrounds and translucent foreground remains an actionable failure',options,async t=>{
  const f=await fixture(t,document('#dark-parent{background:#000}#inherited{color:#222}#alpha-foreground{color:rgba(0,0,0,.4)}','<div id="dark-parent"><span id="inherited">Inherited backdrop text</span></div><p id="alpha-foreground">Translucent foreground text</p>'));
  const result=await f.audit(),failures=contrast(result);assert.equal(failures.length,2);
  const inherited=failures.find(issue=>issue.selector==='#inherited');assert.ok(inherited);assert.deepEqual(inherited.background,[0,0,0]);assert.ok(inherited.foreground.every(value=>Math.abs(value-34)<=4),'The report stores actual browser ink pixels, including native rasterizer quantization.');assert.equal(inherited.requiredRatio,4.5);assert.ok(inherited.ratio<1.4);assert.match(inherited.message,/Inherited backdrop text/);
  const alpha=failures.find(issue=>issue.selector==='#alpha-foreground');assert.ok(alpha);assert.deepEqual(alpha.background,[255,255,255]);assert.ok(alpha.foreground.every(value=>Math.abs(value-153)<=4),JSON.stringify(alpha));assert.ok(alpha.ratio<3);assert.match(alpha.message,/requires 4.5:1/);
});

test('normal text uses 4.5 contrast while large and large bold text use 3',options,async t=>{
  const f=await fixture(t,document('p{color:#888}#normal{font-size:16px}#large{font-size:24px}#large-bold{font-size:19px;font-weight:700}#small-bold{font-size:18px;font-weight:700}','<p id="normal">Ordinary body copy</p><p id="large">Large display copy</p><p id="large-bold">Large bold display copy</p><p id="small-bold">Small bold body copy</p>'));
  const result=await f.audit();assert.deepEqual(contrast(result).map(issue=>issue.selector).sort(),['#normal','#small-bold']);
  assert.ok(contrast(result).every(issue=>issue.ratio>3&&issue.ratio<4.5&&issue.requiredRatio===4.5));assert.equal(result.contrastChecks.measured,4);assert.equal(result.contrastChecks.failed,2);
});

test('rendered gradients, filtered text and group opacity get actual pixel measurements',options,async t=>{
  const f=await fixture(t,document('#gradient{background:linear-gradient(90deg,#fff,#000);color:#888}#filtered-parent{filter:brightness(.8)}#opacity-parent{opacity:.6}#clipped{background:linear-gradient(90deg,red,blue);background-clip:text;-webkit-background-clip:text;color:transparent}','<p id="gradient">Gradient backdrop text</p><div id="filtered-parent"><span id="filtered">Filtered backdrop text</span></div><div id="opacity-parent"><span id="opacity">Group opacity text</span></div><p id="clipped">Gradient clipped heading</p>'));
  const result=await f.audit();assert.equal(result.contrastChecks.unmeasured,0);assert.equal(result.contrastChecks.measured,4);assert.deepEqual(result.contrastReview,[]);
  assert.deepEqual(contrast(result).map(item=>item.selector).sort(),['#clipped','#gradient']);
  for(const item of result.contrastMeasurements){assert.ok(['rendered-glyph-interior','rendered-background-css-foreground'].includes(item.method));assert.ok(item.sampledPixels>0);assert.ok(item.ratio>=1);assert.ok(Number.isFinite(item.sample.x)&&Number.isFinite(item.sample.y));}
  assert.ok(result.contrastMeasurements.find(item=>item.selector==='#opacity').ratio>4.5,'Readable alpha-composited text remains readable.');
});

test('the worst rendered gradient segment is checked rather than an average or center color',options,async t=>{
  const f=await fixture(t,document('p{display:inline-block;font-size:24px;letter-spacing:6px;padding:8px;margin:8px}#gradient-worst{background:linear-gradient(90deg,#111 0%,#111 40%,#fff 45%,#fff 55%,#111 60%);color:#fff}#readable{background:linear-gradient(90deg,#101010,#222);color:#fff}#clipped-good{background:linear-gradient(90deg,#aaddff,#fff);background-clip:text;-webkit-background-clip:text;color:transparent}#dark{background:#101010}','<p id="gradient-worst">MMMMMMMMMMMMMMMM</p><p id="readable">Readable gradient card</p><div id="dark"><p id="clipped-good">Readable gradient heading</p></div>'));
  const result=await f.audit();assert.equal(result.contrastChecks.unmeasured,0);const failed=contrast(result);assert.deepEqual(failed.map(item=>item.selector),['#gradient-worst']);assert.ok(failed[0].ratio<1.1);assert.ok(result.contrastMeasurements.find(item=>item.selector==='#readable').ratio>10);assert.ok(result.contrastMeasurements.find(item=>item.selector==='#clipped-good').ratio>10);
});

test('group opacity is measured at its visible composite and truly hidden text is explicitly excluded',options,async t=>{
  const f=await fixture(t,document('#faint{opacity:.2}#hidden{opacity:0}#blurred-backdrop{background:rgba(255,255,255,.7);backdrop-filter:blur(8px);color:#111}','<div id="faint"><span id="faint-label">Faint group text</span></div><div id="hidden"><span id="hidden-label">Intentionally invisible text</span></div><p id="blurred-backdrop">Backdrop-filtered panel text</p>'));
  const result=await f.audit();assert.equal(result.contrastChecks.hidden,1);assert.equal(result.contrastChecks.measured,2);assert.equal(result.contrastChecks.unmeasured,0);assert.deepEqual(contrast(result).map(item=>item.selector),['#faint-label']);assert.ok(contrast(result)[0].ratio<2);assert.ok(result.contrastMeasurements.find(item=>item.selector==='#blurred-backdrop').ratio>10);
});

test('unisolatable hairline text stays unmeasured instead of being declared an accessibility pass',options,async t=>{
  const f=await fixture(t,document('#hairline{font-size:1px;font-weight:100;background:linear-gradient(#000,#111);background-clip:text;-webkit-background-clip:text;color:transparent}','<span id="hairline">Hairline text has no resolvable glyph interiors</span>'));
  const result=await f.audit();assert.equal(result.contrastChecks.measured,0);assert.equal(result.contrastChecks.unmeasured,1);assert.equal(contrast(result).length,0);assert.match(result.contrastReview[0].reason,/fully covered|antialiased/);assert.equal(result.contrastMeasurements.length,0);
});

test('finite entry animations and paused floating cards keep the same geometry through all rendered captures',options,async t=>{
  const f=await fixture(t,document('@keyframes float{0%{transform:translateY(0)}50%{transform:translateY(12px)}100%{transform:translateY(0)}}@keyframes enter{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}#floating{padding:12px;animation:float 2s ease-in-out infinite;background:linear-gradient(90deg,#111,#333);color:white}#entered{animation:enter 1s ease-out both;color:#111}','<p id="floating" style="border-radius:7px">Floating card stable text</p><p id="entered">Entry animation stable text</p>'));
  const result=await f.audit();assert.equal(result.contrastChecks.measured,2);assert.equal(result.contrastChecks.unmeasured,0);assert.equal(result.contrastChecks.stylesRestored,true);assert.deepEqual(contrast(result),[]);assert.ok(result.contrastMeasurements.every(item=>item.sampledPixels>0));
});

test('rounded background corners without text padding remain real contrast failures',options,async t=>{
  const f=await fixture(t,document('p{color:white;background:#111;border-radius:12px;font-size:24px}#corner-safe{padding:16px}','<p id="corner-unsafe">MMMM rounded corner text</p><p id="corner-safe">MMMM padded corner text</p>'));
  const result=await f.audit();assert.equal(result.contrastChecks.unmeasured,0);assert.deepEqual(contrast(result).map(item=>item.selector),['#corner-unsafe']);assert.ok(contrast(result)[0].ratio<4.5);assert.ok(result.contrastMeasurements.find(item=>item.selector==='#corner-safe').ratio>10);
});

test('two blocked cross-origin scripts retain their exact resource evidence without sending requests',options,async t=>{
  const f=await fixture(t,document('','<script src="CROSS_ORIGIN/tailwind.js"></script><script src="CROSS_ORIGIN/lucide.js"></script><p>Required scripts must load before a complete audit.</p>'));
  const result=await f.audit();assert.equal(f.crossOriginHits(),0,'Neither blocked script may reach even the fixture cross-origin server.');assert.deepEqual(f.requests,['/']);
  const expected=[f.crossOrigin+'/lucide.js',f.crossOrigin+'/tailwind.js'];
  assert.equal(result.failedRequests,2);assert.equal(result.blockedResources.length,2);assert.deepEqual(result.blockedResources.map(item=>item.url).sort(),expected);assert.deepEqual(result.networkFailures.map(item=>item.url).sort(),expected);
  for(const item of [...result.blockedResources,...result.networkFailures]){assert.equal(item.resourceType,'script');assert.equal(item.blockedBy,'vanta-browser-policy');assert.match(item.reason,/Cross-origin resource blocked in local preview/);}
  assert.ok(result.networkFailures.every(item=>/ERR_BLOCKED_BY_CLIENT/.test(item.error)));assert.ok(result.errors.some(message=>/ERR_BLOCKED_BY_CLIENT/.test(message)));
});
