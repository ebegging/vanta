import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {isIP} from 'node:net';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readFile,mkdtemp,mkdir,writeFile,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';

const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(root,'server.mjs'),'utf8');
const start=source.indexOf('const WEB_ROUND_LIMIT ='),end=source.indexOf('// Agent tools manage local software projects');
assert.ok(start>=0&&end>start,'The test must load the actual web implementation.');
const code=source.slice(start,end)+'\n({remoteText,searchWeb,readWebPage,executeWebTool,publicAddresses,pinnedLookup,webUrl,isPublicAddress});';
const publicV4={address:'8.8.8.8',family:4},publicV6={address:'2606:4700:4700::1111',family:6};
const plain=value=>JSON.parse(JSON.stringify(value)),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Only the fixture transport rewrites approved public destinations to its local
// listener. The production DNS policy and Node's actual lookup callback contract
// remain in use, including autoSelectFamily's all:true behavior.
function localTransport(port,events=[],autoSelectFamily=true){
  const original=http.request.bind(http);
  return {request(url,options,callback){
    const target=new URL(`http://${url.hostname}:${port}${url.pathname}${url.search}`);
    return original(target,{...options,agent:false,autoSelectFamily,headers:{...options.headers,Host:url.host},lookup(hostname,lookupOptions,done){
      options.lookup(hostname,lookupOptions,(error,result,family)=>{
        events.push({hostname,all:lookupOptions.all,result:plain(result??null),family});
        if(error)return done(error);
        if(Array.isArray(result))return done(null,result.map(item=>({...item,address:item.family===6?'::1':'127.0.0.1'})));
        done(null,typeof result==='string'?(family===6?'::1':'127.0.0.1'):result,family);
      });
    }},callback);
  }};
}
async function fixture(t,{resolve=async()=>[publicV4],respond,autoSelectFamily=true}={}){
  const requests=[],dns=[],lookups=[];
  const server=http.createServer((req,res)=>{requests.push({url:req.url,host:req.headers.host});if(respond)return respond(req,res);res.setHeader('Content-Type','text/html');res.end('<title>Verified fixture</title><main>Actual public-page fixture text</main>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const transport=localTransport(server.address().port,lookups,autoSelectFamily);
  const tools=vm.runInNewContext(code,{http:transport,https:transport,isIP,dnsLookup:async(host,options)=>{dns.push({host,options});return resolve(host,options);},URL,Buffer,process:{env:{},nextTick:process.nextTick},setTimeout,clearTimeout,queueMicrotask,AbortController,AbortSignal});
  return {tools,requests,dns,lookups,server};
}

test('pinned DNS supports both Node callback contracts and explicit address-family selection',async t=>{
  const f=await fixture(t),lookup=f.tools.pinnedLookup([publicV6,publicV4]);
  const call=options=>new Promise((resolve,reject)=>lookup('fixture.example.com',options,(error,address,family)=>error?reject(error):resolve({address:plain(address),family})));
  assert.deepEqual((await call({all:true})).address,[publicV6,publicV4]);
  assert.deepEqual(await call({family:4}),{address:publicV4.address,family:4});
  assert.deepEqual((await call({all:true,family:6})).address,[publicV6]);
  await assert.rejects(new Promise((resolve,reject)=>f.tools.pinnedLookup([publicV4])('fixture.example.com',{family:6},error=>error?reject(error):resolve())),error=>error.code==='EAI_ADDRFAMILY');
});

test('read_web_page uses a real Node socket with autoSelectFamily all:true rather than Invalid IP address: undefined',async t=>{
  const f=await fixture(t,{resolve:async()=>[publicV6,publicV4]});
  const result=await f.tools.executeWebTool({function:{name:'read_web_page',arguments:{url:'https://page.example.com/article'}}},new AbortController().signal);
  assert.match(result.value.text,/Actual public-page fixture text/);assert.equal(result.value.title,'Verified fixture');
  assert.equal(f.lookups[0].all,true);assert.deepEqual(f.lookups[0].result,[publicV6,publicV4]);
  assert.equal(f.requests.length,1);assert.equal(f.dns.length,1);assert.deepEqual(plain(result.sources),[{title:'Verified fixture',url:'https://page.example.com/article'}]);
});

test('the same pinned lookup still works with the scalar callback used when family autoselection is disabled',async t=>{
  const f=await fixture(t,{autoSelectFamily:false});await f.tools.readWebPage('http://page.example.com/article',new AbortController().signal);
  assert.notEqual(f.lookups[0].all,true);assert.equal(f.lookups[0].result,publicV4.address);assert.equal(f.lookups[0].family,4);
});

test('search_web uses the same socket fix and falls back after a genuine provider HTTP error',async t=>{
  const f=await fixture(t,{respond(req,res){if(req.headers.host==='www.bing.com'){res.writeHead(403);return res.end('denied');}res.setHeader('Content-Type','text/html');res.end('<a class="result-link" href="https://docs.example.com/product">Verified product documentation</a><div class="result-snippet">Current fixture evidence</div>');}});
  const result=await f.tools.executeWebTool({function:{name:'search_web',arguments:{query:'fixture product documentation'}}},new AbortController().signal);
  assert.equal(result.value.results[0].url,'https://docs.example.com/product');assert.match(result.value.results[0].snippet,/Current fixture evidence/);
  assert.deepEqual(f.requests.map(item=>item.host),['www.bing.com','lite.duckduckgo.com']);assert.ok(f.lookups.every(item=>item.all===true&&Array.isArray(item.result)));
});

test('malformed, mismatched, empty, and mixed private DNS answers fail before a network request',async t=>{
  for(const answers of [undefined,{},[],[null],[{}],[{address:'8.8.8.8',family:6}],[{address:'undefined',family:4}],[publicV4,{address:'127.0.0.1',family:4}],[publicV4,{address:'::1',family:6}]]){
    const f=await fixture(t,{resolve:async()=>answers});
    await assert.rejects(f.tools.remoteText('https://page.example.com'),error=>{assert.doesNotMatch(error.message,/Invalid IP address: undefined|Cannot read properties/);return true;});
    assert.equal(f.requests.length,0);assert.equal(f.lookups.length,0);
  }
});

test('redirect destinations are separately resolved and a private rebound is never connected',async t=>{
  const f=await fixture(t,{resolve:async host=>host==='redirect.example.com'?[publicV4]:[{address:'10.0.0.1',family:4}],respond(req,res){res.writeHead(302,{Location:'https://private.example.com/target'});res.end();}});
  await assert.rejects(f.tools.readWebPage('https://redirect.example.com/start',new AbortController().signal),/private|public|resolv/i);
  assert.deepEqual(f.dns.map(item=>item.host),['redirect.example.com','private.example.com']);assert.equal(f.requests.length,1);
});

test('same-host redirects recheck DNS and valid redirects retain their final evidence URL',async t=>{
  let n=0;const rebound=await fixture(t,{resolve:async()=>++n===1?[publicV4]:[{address:'127.0.0.1',family:4}],respond(req,res){res.writeHead(302,{Location:'/next'});res.end();}});
  await assert.rejects(rebound.tools.remoteText('https://page.example.com/start'),/private|public|resolv/i);assert.equal(rebound.requests.length,1);assert.equal(rebound.dns.length,2);
  const valid=await fixture(t,{respond(req,res){if(req.url==='/start'){res.writeHead(302,{Location:'https://final.example.com/article'});return res.end();}res.setHeader('Content-Type','text/html');res.end('<title>Final evidence</title>Final content');}});
  const result=await valid.tools.readWebPage('https://page.example.com/start',new AbortController().signal);assert.equal(result.url,'https://final.example.com/article');assert.match(result.text,/Final content/);assert.equal(valid.dns.length,2);
});

test('real HTTP errors, oversized pages, and cancellation remain visible instead of fabricating evidence',async t=>{
  const denied=await fixture(t,{respond(req,res){res.writeHead(403);res.end('blocked');}});await assert.rejects(denied.tools.remoteText('https://page.example.com'),/HTTP 403/);
  const large=await fixture(t,{respond(req,res){res.setHeader('Content-Type','text/plain');res.end('x'.repeat(2048));}});await assert.rejects(large.tools.remoteText('https://page.example.com',{maxBytes:64}),/size limit/);
  const cancelled=await fixture(t),controller=new AbortController();controller.abort();await assert.rejects(cancelled.tools.remoteText('https://page.example.com',{signal:controller.signal}),error=>error.name==='AbortError');assert.equal(cancelled.dns.length,0);
});

test('normal chat runs both web tools through the fixed lookup and saves successful web use with source evidence',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-web-chat-'));
  const files=['server.mjs','public/index.html','public/app.js','public/styles.css','public/teams.js','public/favicon.svg','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'];
  for(const file of files){const target=path.join(dir,file);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(root,file),target);}
  const web=http.createServer((req,res)=>{
    if(req.headers.host==='www.bing.com'){res.setHeader('Content-Type','application/xml');return res.end('<rss><channel><item><title>Current fixture documentation</title><link>https://page.example.com/article</link><description>Actual returned search evidence</description></item></channel></rss>');}
    res.setHeader('Content-Type','text/html');res.end('<title>Real tool page fixture</title><main>Actual returned page evidence</main>');
  });
  await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));
  const captured=[];
  const ollama=http.createServer(async(req,res)=>{
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b'}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    if(req.url!=='/api/chat'){res.writeHead(404);return res.end('{}');}
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);captured.push(body);
    const hadTools=body.messages.some(item=>item.role==='tool');
    const tool_calls=hadTools?[]:[{function:{name:'read_web_page',arguments:{url:'https://page.example.com/article'}}},{function:{name:'search_web',arguments:{query:'fixture documentation'}}}];
    res.setHeader('Content-Type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:hadTools?'The tools supplied current fixture evidence.':'',...(tool_calls.length?{tool_calls}:{})},done:true,prompt_eval_count:10,eval_count:10})+'\n');
  });
  await new Promise(resolve=>ollama.listen(0,'127.0.0.1',resolve));
  // The preload exists only in this disposable child process. No production
  // allowlist, SSRF policy, DNS setting, environment file, or source is changed.
  const preload=path.join(dir,'fixture-network.mjs');
  await writeFile(preload,`import http from 'node:http';import https from 'node:https';import dns from 'node:dns/promises';import {syncBuiltinESMExports} from 'node:module';
const plain=value=>JSON.parse(JSON.stringify(value));
${localTransport.toString()}
const originalHttp=http.request.bind(http),originalHttps=https.request.bind(https),originalLookup=dns.lookup.bind(dns);
const fixtureHosts=new Set(['page.example.com','www.bing.com','lite.duckduckgo.com','html.duckduckgo.com']);
dns.lookup=(host,options)=>fixtureHosts.has(host)?Promise.resolve([{address:'8.8.8.8',family:4}]):originalLookup(host,options);
const transport=localTransport(${web.address().port});
http.request=(url,...args)=>url instanceof URL&&fixtureHosts.has(url.hostname)?transport.request(url,...args):originalHttp(url,...args);
https.request=(url,...args)=>url instanceof URL&&fixtureHosts.has(url.hostname)?transport.request(url,...args):originalHttps(url,...args);
syncBuiltinESMExports();\n`);
  let logs='';const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,path.join(dir,'server.mjs')],{cwd:dir,windowsHide:true,env:{...process.env,VANTA_HOME:dir,VANTA_SOURCE_ROOT:dir,VANTA_PUBLIC_ROOT:path.join(dir,'public'),VANTA_BUILD_ID:'',OPEN_BROWSER:'0',OPENAI_API_KEY:'',BRAVE_SEARCH_API_KEY:'',PORT:'0',OLLAMA_BASE:`http://127.0.0.1:${ollama.address().port}`},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{if(child.exitCode===null){child.kill();await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(3000)]);}for(const server of [web,ollama]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(dir,{force:true,recursive:true,maxRetries:10,retryDelay:200});});
  let base;
  for(let attempt=0;attempt<150;attempt++){
    try{const identity=JSON.parse(await readFile(path.join(dir,'.vanta-runtime','instance.json'),'utf8'));if(identity.status==='ready'){base=`http://127.0.0.1:${identity.port}`;break;}}catch{}
    if(child.exitCode!==null)throw Error(logs);await wait(50);
  }
  assert.ok(base,logs);
  async function api(route,body){const response=await fetch(base+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});const text=await response.text();return {response,text,data:(()=>{try{return JSON.parse(text);}catch{return null;}})()};}
  const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.response.status,201,created.text);
  const id=created.data.session.id,reply=await api(`/api/sessions/${id}/messages`,{content:'Read the fixture article and search current fixture documentation.',model:'qwen3:14b',agent:false,web:true,computer:false,run:false,cloudMode:'local'});
  assert.equal(reply.response.status,200,reply.text);assert.doesNotMatch(reply.text,/Invalid IP address|undefined/);
  const saved=(await api(`/api/sessions/${id}`)).data.session.messages.at(-1);
  const results=captured.at(-1).messages.filter(item=>item.role==='tool').map(item=>({name:item.tool_name,value:JSON.parse(item.content)}));
  assert.equal(results.length,2,JSON.stringify(captured));
  assert.match(results.find(item=>item.name==='read_web_page').value.text,/Actual returned page evidence/);
  assert.equal(results.find(item=>item.name==='search_web').value.results[0].url,'https://page.example.com/article');
  assert.equal(saved.webUsed,true);assert.ok(results.every(item=>!item.value.error),JSON.stringify(results));
  assert.ok(saved.sources.some(item=>item.url==='https://page.example.com/article'),JSON.stringify(saved.sources));
});
