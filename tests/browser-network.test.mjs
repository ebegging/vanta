import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,readdir,stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import vm from 'node:vm';
const root=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const {checkPublic,publicAddress,browserNetworkFailureFields}=await import(pathToFileURL(path.join(root,'tools/browser-network.mjs')));
const {createBrowserToolCatalog}=await import(pathToFileURL(path.join(root,'tools/browser-task-context.mjs')));

test('mixed public and reserved DNS answers fail with precise evidence, without guessing the cause',async()=>{
  let calls=0;
  await assert.rejects(checkPublic('https://store.example.com/private-path?session=fixture',async(host,options)=>{
    calls++;assert.equal(host,'store.example.com');assert.deepEqual(options,{all:true,verbatim:true});
    return [{address:'8.8.8.8',family:4},{address:'198.18.1.7',family:4}];
  }),error=>{
    assert.equal(error.code,'BROWSER_DNS_NON_PUBLIC');assert.equal(error.status,'needs_setup');assert.equal(error.networkDiagnostic.causeVerified,false);
    assert.deepEqual(error.networkDiagnostic.addresses,['8.8.8.8','198.18.1.7']);
    assert.match(error.guidance,/desktop_windows and browser_screen/);assert.match(error.message,/CAPTCHA status is unknown/);
    assert.equal(JSON.stringify(error).includes('private-path'),false);assert.equal(JSON.stringify(error).includes('session='),false);
    return true;
  });assert.equal(calls,1,'Validation must not switch resolvers or retry automatically');
});

test('DNS exceptions and empty answers remain failures and redact arbitrary resolver text',async()=>{
  for(const resolver of [async()=>[],async()=>{throw Object.assign(Error('PRIVATE diagnostic fixture'),{code:'ENOTFOUND'}); }]){
    await assert.rejects(checkPublic('https://store.example.com/',resolver),error=>{
      assert.equal(error.code,'BROWSER_DNS_LOOKUP_FAILED');assert.match(error.guidance,/not an observed CAPTCHA/);
      assert.equal(JSON.stringify(error).includes('PRIVATE'),false);return true;
    });
  }
});

test('public answers remain usable, and local/private/literal URL restrictions remain enforced',async()=>{
  const url=await checkPublic('https://store.example.com/?page=1',async()=>[{address:'8.8.8.8',family:4}]);assert.equal(url.search,'?page=1');
  for(const ip of ['127.0.0.1','192.168.1.1','169.254.169.254','198.18.1.7','198.19.255.254','100.64.0.1','::1','2001:db8::1'])assert.equal(publicAddress(ip),false,ip);
  for(const raw of ['http://127.0.0.1/','https://198.18.1.7/','https://service.local/','https://user:pass@example.com/','https://example.com:8443/'])await assert.rejects(checkPublic(raw,()=>{throw Error('Unexpected resolver call');}),/blocked|without credentials|standard ports/);
});

test('only a failure before this browser action can report zero steps and no page request',async()=>{
  let failure;try{await checkPublic('https://store.example.com/',async()=>[{address:'198.18.1.7'}]);}catch(error){failure=error;}
  assert.equal(browserNetworkFailureFields(failure).pageRequestSent,undefined);
  failure.beforeBrowserAction=true;
  assert.equal(browserNetworkFailureFields(failure).pageRequestSent,false);
  assert.equal(browserNetworkFailureFields(failure).completedSteps,0);
  assert.deepEqual(browserNetworkFailureFields(Error('Other error')),{});
});

test('network failure loads enabled existing-browser inspection tools without granting input or inventing success',()=>{
  const names=['browser_automate','captcha_research','desktop_windows','browser_screen','desktop_click'];
  const tools=names.map(name=>({type:'function',function:{name}})),catalog=createBrowserToolCatalog();
  const failure={success:false,code:'BROWSER_DNS_NON_PUBLIC'};
  const enabled=catalog.definitions(tools,failure).map(tool=>tool.function.name);
  assert.ok(enabled.includes('desktop_windows'));assert.ok(enabled.includes('browser_screen'));assert.equal(enabled.includes('desktop_click'),false);
  assert.equal(catalog.definitions(tools.slice(0,2),failure).some(tool=>tool.function.name==='browser_screen'),false,'Disabled capabilities stay disabled');
  assert.equal(createBrowserToolCatalog().definitions(tools,{success:true,code:failure.code}).some(tool=>tool.function.name==='browser_screen'),false);
});

test('real browser worker emits the DNS failure before launching a browser, in both protocols',async()=>{
  let runtime=process.env.VANTA_RUNTIME_ROOT;
  if(!runtime){const entries=await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[]);const found=entries.find(entry=>entry.isDirectory()&&entry.name.startsWith('runtime-'));if(found)runtime=path.join(root,'.vanta-runtime',found.name);}
  assert.ok(runtime,'The installed browser runtime is required for this regression');
  const dir=await mkdtemp(path.join(tmpdir(),'vanta-network-fixture-'));
  const preload=path.join(dir,'resolver.mjs');
  await writeFile(preload,"import dns from 'node:dns'; import {syncBuiltinESMExports} from 'node:module'; dns.promises.lookup=async()=>[{address:'198.18.1.7',family:4}]; syncBuiltinESMExports();");
  for(const persistent of [false,true]){
    const output=path.join(dir,persistent?'session.png':'single.png');
    const action={kind:'interactive',url:'https://store.example.com/',steps:[{kind:'click',text:'Must not run'}],output};
    const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,path.join(root,'tools/browser-worker.mjs'),...(persistent?['--session']:[])],{windowsHide:true,cwd:dir,env:{...process.env,VANTA_HOME:dir,VANTA_RUNTIME_ROOT:runtime,VANTA_CHROMIUM_EXECUTABLE:path.join(dir,'MUST-NOT-LAUNCH.exe')},stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
    const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    child.stdin.end(JSON.stringify(persistent?{id:'fixture',action}:action)+'\n');
    const exit=await closed;assert.equal(exit,persistent?0:1,stderr);
    const result=JSON.parse(stdout.trim());assert.equal(result.ok,false);assert.equal(result.code,'BROWSER_DNS_NON_PUBLIC');assert.equal(result.commandResult.success,false);
    assert.equal(result.commandResult.pageRequestSent,false);assert.equal(result.commandResult.completedSteps,0);assert.equal(result.commandResult.networkDiagnostic.hostname,'store.example.com');
    assert.equal(await stat(output).catch(()=>null),null);assert.equal(result.screenshot,undefined);
  }
});

test('persistent server IPC retains the structured diagnostic for the model and timeline',async()=>{
  const source=await readFile(path.join(root,'server.mjs'),'utf8'),start=source.indexOf('function openInteractiveBrowser('),end=source.indexOf('\nasync function interactiveBrowserJob(',start);
  assert.ok(start>=0&&end>start);
  const stream=()=>Object.assign(new EventEmitter(),{setEncoding(){}}),child=Object.assign(new EventEmitter(),{stdout:stream(),stderr:stream(),stdin:stream()});
  const context=vm.createContext({spawn:()=>child,nodeBinary:'fixture',browserWorkerPath:'fixture',root:'.',process,interactiveBrowsers:new Map(),randomUUID:()=> 'browser-fixture',idleInteractiveBrowser(){},closeInteractiveBrowser(){throw Error('Unexpected close');}});
  vm.runInContext(source.slice(start,end)+'\nglobalThis.open=openInteractiveBrowser;',context);
  const entry=context.open('fixture');entry.pending={id:'request'};let received;entry.finish=error=>{received=error;};
  const commandResult={success:false,status:'needs_setup',code:'BROWSER_DNS_NON_PUBLIC',pageRequestSent:false,completedSteps:0,networkDiagnostic:{hostname:'store.example.com',addresses:['198.18.1.7']},guidance:'Inspect the existing browser.'};
  child.stdout.emit('data',JSON.stringify({id:'request',ok:false,status:'needs_setup',recoverable:true,error:'Reserved address',commandResult})+'\n');
  assert.equal(received.commandResult.code,commandResult.code);assert.equal(received.commandResult.pageRequestSent,false);assert.deepEqual(JSON.parse(JSON.stringify(received.commandResult.networkDiagnostic)),commandResult.networkDiagnostic);
  assert.equal(received.commandResult.success,false);
});

test('the initial chat observation retains DNS evidence and does not claim the page was inspected',async()=>{
  const source=await readFile(path.join(root,'server.mjs'),'utf8');
  const start=source.indexOf('    if(publicBrowserUrl){',source.indexOf('const publicBrowserUrl=')),end=source.indexOf('\n    if(registrarScreenRequested){',start);
  const fieldsStart=source.indexOf('function computerActionFields('),fieldsEnd=source.indexOf('\n',fieldsStart);
  assert.ok(start>=0&&end>start&&fieldsStart>=0);
  const commandResult={success:false,status:'needs_setup',code:'BROWSER_DNS_NON_PUBLIC',pageRequestSent:false,completedSteps:0,networkDiagnostic:{hostname:'store.example.com',addresses:['198.18.1.7']},guidance:'Inspect the existing browser.',message:'Reserved address'};
  const messages=[],actions=[],events=[];
  const context=vm.createContext({publicBrowserUrl:'https://store.example.com/',randomUUID:()=> 'fixture',activityContext:{},activityBegin:()=>({}),activityEnd:(_ctx,_event,value)=>events.push(value),executeComputerTool:async()=>{throw Object.assign(Error(commandResult.message),{commandResult});},computerWorkspaceSetting:null,controller:new AbortController(),session:{id:'fixture'},model:'fixture',modelHasVision:async()=>false,assistant:{actions},streamEvent(){},res:{},messages,modelToolMessage:(name,value)=>({role:'tool',tool_name:name,content:JSON.stringify(value)}),ISOLATED_BROWSER_TASK_GUIDANCE:'fixture'});
  vm.runInContext(source.slice(fieldsStart,fieldsEnd),context);
  await vm.runInContext('(async()=>{let browserTaskObservation;'+source.slice(start,end)+'})()',context);
  const recorded=JSON.parse(messages.find(message=>message.role==='tool').content);
  assert.equal(recorded.code,commandResult.code);assert.equal(recorded.success,false);assert.equal(recorded.pageRequestSent,false);
  assert.equal(actions[0].networkDiagnostic.hostname,'store.example.com');assert.equal(events[0].status,'needs_setup');
  assert.match(messages.find(message=>message.role==='assistant').content,/attempted.*failed/);
});
