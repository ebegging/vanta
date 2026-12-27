import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='browser-screen-fixture-vision';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const call=(name,args={})=>({function:{name,arguments:args}});
async function freePort(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;}
async function within(promise,ms,message){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(typeof message==='function'?message():message)),ms);})]);}finally{clearTimeout(timer);}}
async function bodyJson(req){let text='';for await(const bytes of req)text+=bytes;return JSON.parse(text||'{}');}

// This worker only writes isolated fixture artifacts. It never reads the user's
// display, sends operating-system input, launches a browser or contacts a site.
const worker=String.raw`import json,os,sys,struct,zlib
from pathlib import Path
r=json.load(sys.stdin);root=Path(__file__).resolve().parent.parent
state=json.loads((root/'browser-state.json').read_text()) if (root/'browser-state.json').exists() else {}
browser={'isBrowser':True,'url':'https://dcc.godaddy.com/control/example.com/settings','urlVerified':True,'origin':'https://dcc.godaddy.com','hostname':'dcc.godaddy.com','pageIdentityHash':'fixture-page-1','source':'uia-address-bar'}
browser.update(state.get('browser',{}))
window={'windowId':101,'pid':4001,'title':'GoDaddy Domain settings - Browser fixture','bounds':{'left':100,'top':80,'width':600,'height':400},'className':'Chrome_WidgetWin_1','processStartedAt':'1790000000000','processPath':'C:/fixture/brave.exe','browser':browser}
windows=[window]
if state.get('ambiguous'):
    windows.append({**window,'windowId':102,'pid':4002,'title':'GoDaddy Second browser fixture'})
with (root/'worker-trace.jsonl').open('a',encoding='utf8') as f:f.write(json.dumps(r)+'\n')
def fail(message):
    print(json.dumps({'ok':False,'error':message}));sys.exit(1)
expected=r.get('expectedWindow')
if expected:
    for k in ['windowId','pid','className','processStartedAt','bounds']:
        if expected.get(k) is not None and expected[k]!=window.get(k):fail('Fixture browser window identity changed')
    eb=expected.get('browser')
    if eb and (eb.get('pageIdentityHash')!=browser.get('pageIdentityHash') or eb.get('origin')!=browser.get('origin')):fail('The observed browser page or URL changed; inspect again before input')
controls=[{'controlId':'nameservers','runtimeId':[1,101,7],'name':'Nameservers','role':'button','bounds':{'left':120,'top':100,'width':200,'height':100},'enabled':True},
 {'controlId':'clipped','runtimeId':[1,101,8],'name':'Clipped control','role':'button','bounds':{'left':690,'top':100,'width':50,'height':40},'enabled':True},
 {'controlId':'password','runtimeId':[1,101,9],'name':'Account password','role':'edit','isPassword':True,'value':'fixture-password-must-never-reach-model','bounds':{'left':160,'top':260,'width':200,'height':40},'enabled':True}]
controls[0].update(state.get('control',{}))
if state.get('secondFocus'):
    controls.append({'controlId':'other-field','runtimeId':[1,101,10],'name':'Another text field','role':'edit','bounds':{'left':400,'top':260,'width':200,'height':40},'enabled':True,'focused':True})
result={'windowId':101,'window':window,'browser':browser,'region':window['bounds']}
action=r.get('action')
if action=='capabilities':result={'available':True,'windows':True,'snapshot':True,'inspect':True,'inputAbiBytes':40,'keyboard':True,'scroll':True,'drag':True,'launch':True,'uia':True}
elif action=='windows':result={'windows':windows,'foregroundWindow':window}
elif action=='inspect':result={**result,'controls':controls,'inspectionErrors':[]}
elif action=='snapshot':
    w,h=300,200
    def chunk(k,p):return struct.pack('>I',len(p))+k+p+struct.pack('>I',zlib.crc32(k+p)&0xffffffff)
    raw=(b'\x00'+b'\x32\x80\xc0\xff'*w)*h
    png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')
    Path(r['output']).parent.mkdir(parents=True,exist_ok=True);Path(r['output']).write_bytes(png)
    result={**result,'width':w,'height':h,'bytes':len(png),'desktop':{'left':0,'top':0,'width':1920,'height':1080},'captureBounds':window['bounds']}
else:
    control=r.get('expectedControl')
    if control:
        for k in ['controlId','runtimeId','name','role','bounds']:
            if control.get(k) is not None and control[k]!=controls[0].get(k):fail('Fixture control identity or geometry changed')
    expected_focus=r.get('expectedFocusedControl')
    if expected_focus:
        focused=[c for c in controls if c.get('focused') and not c.get('isPassword')]
        matched=len(focused)==1 and all(expected_focus.get(k) is None or expected_focus[k]==focused[0].get(k) for k in ['controlId','runtimeId','name','role','bounds'])
        if not matched:
            print(json.dumps({'ok':False,'status':'needs_context','recoverable':True,'completedActions':0,'error':'The focused browser text control changed before typing; inspect the intended field again'}));sys.exit(1)
    if action not in ['click','type','key','focus','scroll','drag','launch']:fail('Unexpected fixture action')
    with (root/'worker-effects.jsonl').open('a',encoding='utf8') as f:f.write(json.dumps(r)+'\n')
    result={**result,'performed':True,'success':True,'action':action}
print(json.dumps({'ok':True,'result':result}))
`;

async function fixture(t,{capabilities=['completion','tools','vision'],browserState={}}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-browser-screen-'));
 for(const name of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,name),path.join(root,name));
 for(const name of ['tools','public'])await cp(path.join(sourceRoot,name),path.join(root,name),{recursive:true});
 await writeFile(path.join(root,'tools/desktop-worker.py'),worker);await writeFile(path.join(root,'browser-state.json'),JSON.stringify(browserState));
 const captured=[],plans=new Map(),unexpected=[],mockErrors=[];
 const mock=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url==='/api/show')return res.end(JSON.stringify({capabilities,model_info:{'general.architecture':'fixture','fixture.context_length':32768}}));
  if(req.url!=='/api/chat'){unexpected.push(req.url);res.statusCode=500;return res.end('{"error":"Unexpected fixture route"}');}
  const body=await bodyJson(req),users=body.messages.filter(message=>message.role==='user').map(message=>message.content);
  const prompt=[...plans.keys()].findLast(key=>users.some(text=>typeof text==='string'&&text.includes(key)))||users.at(-1)||'';
  const results=body.messages.filter(message=>message.role==='tool').map(message=>({name:message.tool_name,...JSON.parse(message.content)}));captured.push({body,prompt,results});
  try{const tool=await plans.get(prompt)?.({body,results,prompt});res.setHeader('content-type','application/x-ndjson');res.write(JSON.stringify({message:{role:'assistant',content:tool?'Inspecting fixture evidence.':'Fixture observation completed.',...(tool?{tool_calls:Array.isArray(tool)?tool:[tool]}:{})},done:false})+'\n');res.end(JSON.stringify({done:true,prompt_eval_count:12,eval_count:5,eval_duration:1000000})+'\n');}
  catch(error){mockErrors.push(error.stack||error.message);res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
 });
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await freePort();
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,VANTA_DESKTOP_WORKER:path.join(root,'tools/desktop-worker.py'),PORT:new URL(base).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPENAI_API_KEY:'',VANTA_HEARTBEAT_MS:'50'};
 for(const key of Object.keys(env))if(/^(?:VANTA_CLOUDFLARE|VANTA_OPENAI|CLOUDFLARE|CF_)/i.test(key))delete env[key];
 const child=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});const closed=new Promise(resolve=>child.once('close',resolve));let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 async function api(route,body,timeoutMs=20000){const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,text,data};}
 for(let i=0;;i++){if(child.exitCode!==null||child.signalCode!==null)throw Error(logs);try{if((await api('/api/instance')).status===200)break;}catch{}if(i>200)throw Error('Fixture startup failed: '+logs);await wait(25);}
 t.after(async()=>{
  try{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await within(closed,10000,()=> 'Fixture failed to close: '+logs);}
  finally{mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));}
  const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-browser-screen-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 });
 async function create(){const response=await api('/api/sessions',{model:MODEL});assert.equal(response.status,201,response.text);return response.data.session.id;}
 async function chat(prompt,options={},id=null){id??=await create();const response=await api('/api/sessions/'+id+'/messages',{content:prompt,model:MODEL,agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',performance_mode:'auto',systemInstructions:'Use a single agent for this request.',...options},40000);assert.equal(response.status,200,response.text);const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,response.text);assert.deepEqual(mockErrors,[],'A fixture assertion failed inside the model transport.');return {id,response,saved:(await api('/api/sessions/'+id)).data.session.messages.at(-1),done};}
 async function trace(name='worker-trace.jsonl'){return (await readFile(path.join(root,name),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;})).trim().split('\n').filter(Boolean).map(JSON.parse);}
 return {root,base,api,chat,create,captured,plans,trace,effects:()=>trace('worker-effects.jsonl'),setState:state=>writeFile(path.join(root,'browser-state.json'),JSON.stringify(state)),unexpected};
}

const platform={skip:process.platform!=='win32'};

test('native controls sent to isolated automation return the correct workflow without navigation or input',platform,async t=>{
 const f=await fixture(t),prompt='Recover a mismatched browser surface fixture.';let observed;
 f.plans.set(prompt,({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){observed=results[0];return call('browser_automate',{url:'http://127.0.0.1:19999/never-navigate',browserSessionId:observed.observationId,steps:[{kind:'click',ref:observed.controls[0].ref}]});}
  if(results.length===2){const result=results[1];assert.equal(result.code,'BROWSER_CONTROL_SURFACE_MISMATCH');assert.equal(result.completedSteps,0);assert.equal(result.pageRequestSent,false);assert.deepEqual(result.nextTool,{name:'browser_screen',arguments:{windowId:101}});return call(result.nextTool.name,result.nextTool.arguments);}
  if(results.length===3){const fresh=results[2];return call('desktop_click',{windowId:fresh.windowId,observationId:fresh.observationId,ref:fresh.controls[0].ref});}
 });
 const result=await f.chat(prompt);const actions=result.saved.actions;assert.equal(actions.find(a=>a.tool==='browser_automate').code,'BROWSER_CONTROL_SURFACE_MISMATCH');assert.equal(actions.find(a=>a.tool==='desktop_click').success,true);assert.equal((await f.effects()).length,1);
});

test('browser screen maps native controls into screenshot pixels and sends actual images to the selected model',platform,async t=>{
 const f=await fixture(t),prompt='Inspect the current browser fixture.';
 let first;
 f.plans.set(prompt,({body,results})=>{
  if(!results.length)return call('browser_screen');
  first=results[0];assert.equal(first.success,true);assert.equal(first.browser.urlVerified,true);assert.equal(first.browser.hostname,'dcc.godaddy.com');assert.ok(first.observationId);
  const control=first.controls.find(control=>control.name==='Nameservers');assert.ok(control?.ref);assert.deepEqual(control.nativeBounds,{left:120,top:100,width:200,height:100});assert.deepEqual(control.bounds,{left:10,top:10,width:100,height:50});assert.deepEqual(control.clickPoint,{x:60,y:35});
  assert.equal(first.controls.some(control=>control.name==='Clipped control'),false);assert.equal(JSON.stringify(body).includes('fixture-password-must-never-reach-model'),false);
  assert.ok(body.messages.some(message=>message.images?.length));assert.equal(body.messages.some(message=>message.content?.includes('imageBase64')),false);
 });
 const result=await f.chat(prompt);assert.equal(result.saved.responseState,'completed');assert.ok(first);assert.deepEqual(await f.effects(),[]);
 const image=f.captured.find(item=>item.body.messages.some(message=>message.images?.length)).body.messages.flatMap(message=>message.images||[])[0];assert.equal(Buffer.from(image,'base64').readUInt32BE(16),300);assert.equal(JSON.stringify(result.saved).includes(image),false);assert.equal(f.unexpected.length,0);
});

test('mapped control refs resolve one observed native target and cannot be reused after input',platform,async t=>{
 const f=await fixture(t),prompt='Use a mapped browser control fixture.';let observed,ref;
 f.plans.set(prompt,({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){observed=results[0];ref=observed.controls.find(control=>control.name==='Nameservers')?.ref;assert.ok(ref);return call('desktop_click',{windowId:101,observationId:observed.observationId,ref});}
  if(results.length===2){assert.equal(results[1].success,true);assert.notEqual(results[1].observationId,observed.observationId);return call('desktop_click',{windowId:101,observationId:observed.observationId,ref});}
 });
 await f.chat(prompt);const results=f.captured.at(-1).results;assert.equal(results[2].success,false);assert.equal(results[2].status,'needs_context');
 const effects=await f.effects();assert.equal(effects.length,1);assert.equal(effects[0].action,'click');assert.equal(effects[0].x,220);assert.equal(effects[0].y,150);assert.ok(effects[0].expectedControl);assert.equal(effects[0].expectedControl.name,'Nameservers');assert.deepEqual(effects[0].expectedControl.bounds,{left:120,top:100,width:200,height:100});assert.equal(effects[0].expectedWindow.browser.pageIdentityHash,'fixture-page-1');
});

test('ambiguous real browser windows require an explicit current target without sending input',platform,async t=>{
 const f=await fixture(t,{browserState:{ambiguous:true}}),prompt='Inspect an ambiguous browser fixture.';
 f.plans.set(prompt,({results})=>!results.length?call('browser_screen'):results.length===1?call('browser_screen',{windowId:results[0].windows.find(window=>window.windowId===101).windowId}):undefined);
 await f.chat(prompt);const results=f.captured.at(-1).results,value=results[0];assert.equal(value.success,false);assert.equal(value.status,'needs_target');assert.equal(value.recoverable,true);assert.equal((value.windows||value.candidates||[]).length,2);assert.equal(results[1].success,true);assert.equal(results[1].windowId,101);assert.deepEqual(await f.effects(),[]);
});

test('a valid mapped browser ref remains owned by the chat that observed it',platform,async t=>{
 const f=await fixture(t),first='Observe a browser in the first chat fixture.',second='Try a different chat browser ref fixture.';let observed,ref;
 f.plans.set(first,({results})=>{if(!results.length)return call('browser_screen');observed=results[0];ref=observed.controls.find(control=>control.name==='Nameservers')?.ref;assert.ok(ref);});
 await f.chat(first);
 f.plans.set(second,({results})=>!results.length?call('desktop_click',{windowId:101,observationId:observed.observationId,ref}):undefined);
 await f.chat(second);const failure=f.captured.at(-1).results[0];assert.equal(failure.success,false);assert.equal(failure.status,'needs_context');assert.deepEqual(await f.effects(),[]);
});

test('a browser whose actual URL cannot be verified stays unverified and receives no input',platform,async t=>{
 const f=await fixture(t,{browserState:{browser:{url:null,urlVerified:false,origin:null,hostname:null,pageIdentityHash:null}}}),prompt='Inspect an unknown browser URL fixture.';
 f.plans.set(prompt,({results})=>!results.length?call('browser_screen'):undefined);
 await f.chat(prompt);const value=f.captured.at(-1).results[0];assert.equal(value.success,false);assert.equal(value.status,'needs_context');assert.notEqual(value.browser?.urlVerified,true);assert.deepEqual(await f.effects(),[]);
});

test('changed browser page identity rejects a mapped click before native input',platform,async t=>{
 const f=await fixture(t),prompt='Reject a changed browser page fixture.';
 f.plans.set(prompt,async({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){const value=results[0],ref=value.controls.find(control=>control.name==='Nameservers')?.ref;assert.ok(ref);await f.setState({browser:{url:'https://other.example/settings',origin:'https://other.example',hostname:'other.example',pageIdentityHash:'fixture-page-2'}});return call('desktop_click',{windowId:101,observationId:value.observationId,ref});}
 });
 await f.chat(prompt);const failed=f.captured.at(-1).results[1];assert.equal(failed.success,false);assert.match(failed.error||failed.message||'',/page|URL|changed|inspect/i);assert.deepEqual(await f.effects(),[]);
});

test('a changed native control cannot reuse the old mapped target on the same browser page',platform,async t=>{
 const f=await fixture(t),prompt='Reject a changed native control fixture.';
 f.plans.set(prompt,async({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){const value=results[0],ref=value.controls.find(control=>control.name==='Nameservers')?.ref;assert.ok(ref);await f.setState({control:{name:'An unrelated setting'}});return call('desktop_click',{windowId:101,observationId:value.observationId,ref});}
 });
 await f.chat(prompt);const failed=f.captured.at(-1).results[1];assert.equal(failed.success,false);assert.match(failed.error||failed.message||'',/control|target|changed|inspect/i);assert.deepEqual(await f.effects(),[]);
});

test('an explicit GoDaddy screen mission bootstraps observation pixels before the first model request without clicking',platform,async t=>{
 for(const hostname of ['example.com','shop.example.co.uk']){
 const f=await fixture(t),prompt=`Use my browser screen to inspect GoDaddy settings for ${hostname}.`;
 f.plans.set(prompt,({body})=>{assert.equal(body.model,MODEL);const tools=body.tools.map(tool=>tool.function.name);assert.ok(tools.includes('browser_screen'));assert.ok(['cloudflare_status','cloudflare_migration_status','cloudflare_zone_status','cloudflare_dns_records','cloudflare_registrar_check','cloudflare_registrar_status'].every(name=>tools.includes(name)),'A registrar screen mission needs actual read-only DNS/account diagnostics, even without the word Cloudflare.');assert.ok(['cloudflare_zone_create','cloudflare_dns_update','cloudflare_deploy','cloudflare_domain_attach','cloudflare_zone_activation_check'].every(name=>!tools.includes(name)),'Screen observation must not implicitly grant Cloudflare changes.');assert.ok(body.messages.some(message=>message.images?.length),'The first model request must contain the real-browser observation pixels.');});
 const result=await f.chat(prompt);assert.equal(f.captured.length,1);assert.equal(result.saved.team,undefined);assert.ok(result.saved.actions.some(action=>action.tool==='browser_screen'&&action.success===true));assert.ok((await f.trace()).some(request=>request.action==='inspect'));assert.deepEqual(await f.effects(),[]);assert.equal(f.unexpected.length,0);
 }
});

test('a hostname, registrar URL or informational question does not start automatic registrar observation',platform,async t=>{
 for(const prompt of ['shop.example.org','Inspect godaddy.com in my browser.','How do I inspect example.org in GoDaddy using my browser?']){
  const f=await fixture(t);
  f.plans.set(prompt,({body})=>{assert.equal(body.messages.some(message=>message.images?.length),false);});
  const result=await f.chat(prompt);assert.equal(result.saved.actions.some(action=>action.tool==='browser_screen'&&action.success),false);assert.equal((await f.trace()).some(request=>['windows','inspect','snapshot'].includes(request.action)),false);assert.deepEqual(await f.effects(),[]);assert.equal(f.unexpected.length,0);
 }
});

test('Computer or Agent off prevents browser grants, automatic observation and even invented screen calls',platform,async t=>{
 for(const options of [{computer:false},{agent:false}]){
  const f=await fixture(t),prompt='Use my browser screen to inspect GoDaddy settings for example.com.';
  f.plans.set(prompt,({body,results})=>{assert.equal(body.tools?.some(tool=>tool.function.name==='browser_screen')||false,false);assert.equal(body.messages.some(message=>message.images?.length),false);return !results.length?call('browser_screen'):undefined;});
  const result=await f.chat(prompt,options);assert.equal(result.saved.actions.some(action=>action.tool==='browser_screen'&&action.success),false);assert.equal((await f.trace()).some(request=>['windows','inspect','snapshot'].includes(request.action)),false);assert.deepEqual(await f.effects(),[]);
 }
});

test('text-only selected models keep browser images out of inference and cannot use mapped input',platform,async t=>{
 const f=await fixture(t,{capabilities:['completion','tools']}),prompt='Inspect the text-only model browser fixture.';
 f.plans.set(prompt,({body,results})=>{
  assert.equal(body.model,MODEL);assert.equal(body.messages.some(message=>message.images?.length),false);
  if(!results.length)return call('browser_screen');
  if(results.length===1){const value=results[0],ref=value.controls.find(control=>control.name==='Nameservers')?.ref;return call('desktop_click',{windowId:101,observationId:value.observationId,ref});}
 });
 await f.chat(prompt);const failed=f.captured.at(-1).results[1];assert.equal(failed.success,false);assert.equal(failed.status,'needs_vision');assert.deepEqual(await f.effects(),[]);
});

test('browser typing requires one observed focused text control and never types into an unselected page',platform,async t=>{
 const f=await fixture(t),prompt='Inspect browser typing without a focused field fixture.';
 f.plans.set(prompt,({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1)return call('desktop_type',{windowId:101,observationId:results[0].observationId,text:'elsa.ns.cloudflare.com'});
 });
 await f.chat(prompt);const failure=f.captured.at(-1).results[1];assert.equal(failure.success,false);assert.equal(failure.status,'needs_context');assert.match(failure.message||failure.error||'',/focused|text field/i);assert.deepEqual(await f.effects(),[]);assert.equal((await f.trace()).some(request=>request.action==='type'),false);
});

test('browser typing forwards the exact focused control identity once and returns a fresh image',platform,async t=>{
 const f=await fixture(t,{browserState:{control:{name:'Nameserver 1',role:'edit',focused:true}}}),prompt='Type into the observed nameserver fixture field.';let before;
 f.plans.set(prompt,({body,results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){before=results[0];const field=before.controls.find(control=>control.name==='Nameserver 1');assert.equal(field.focused,true);assert.equal(JSON.stringify(body).includes('fixture-password-must-never-reach-model'),false);return call('desktop_type',{windowId:101,observationId:before.observationId,text:'elsa.ns.cloudflare.com'});}
  assert.equal(results[1].success,true);assert.notEqual(results[1].observationId,before.observationId);assert.ok(body.messages.some(message=>message.images?.length));
 });
 await f.chat(prompt);const effects=await f.effects();assert.equal(effects.length,1);assert.equal(effects[0].action,'type');assert.equal(effects[0].text,'elsa.ns.cloudflare.com');assert.deepEqual(effects[0].expectedFocusedControl,{controlId:'nameservers',name:'Nameserver 1',role:'edit',bounds:{left:120,top:100,width:200,height:100},runtimeId:[1,101,7]});assert.equal(effects[0].expectedWindow.browser.pageIdentityHash,'fixture-page-1');
});

test('changing the focused text field on the same browser page prevents typing into the replacement',platform,async t=>{
 const f=await fixture(t,{browserState:{control:{name:'Nameserver 1',role:'edit',focused:true}}}),prompt='Reject a changed focused browser field fixture.';
 f.plans.set(prompt,async({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){const value=results[0];assert.equal(value.controls.find(control=>control.name==='Nameserver 1').focused,true);await f.setState({control:{name:'Nameserver 1',role:'edit',focused:false},secondFocus:true});return call('desktop_type',{windowId:101,observationId:value.observationId,text:'Must not reach the other field'});}
 });
 await f.chat(prompt);const failure=f.captured.at(-1).results[1];assert.equal(failure.success,false);assert.equal(failure.status,'needs_context');assert.match(failure.message||failure.error||'',/focused|text control|changed/i);assert.equal(failure.completedActions,0);assert.deepEqual(await f.effects(),[]);const attempted=(await f.trace()).find(request=>request.action==='type');assert.ok(attempted?.expectedFocusedControl);assert.equal(attempted.expectedWindow.browser.pageIdentityHash,'fixture-page-1');
});

test('browser double clicks and repeated key chords require separate observations and send no input',platform,async t=>{
 const f=await fixture(t),prompt='Reject repeated browser inputs from one fixture observation.';let observed;
 f.plans.set(prompt,({results})=>{
  if(!results.length)return call('browser_screen');
  if(results.length===1){observed=results[0];const ref=observed.controls.find(control=>control.name==='Nameservers')?.ref;assert.ok(ref);return call('desktop_click',{windowId:101,observationId:observed.observationId,ref,count:2});}
  if(results.length===2)return call('desktop_key',{windowId:101,observationId:observed.observationId,key:'Tab',count:2});
 });
 await f.chat(prompt);const results=f.captured.at(-1).results;assert.equal(results.length,3);for(const result of results.slice(1)){assert.equal(result.success,false);assert.equal(result.status,'needs_context');assert.match(result.message||result.error||'',/one click|key chord|count:1|fresh observation/);}
 assert.deepEqual(await f.effects(),[]);assert.equal((await f.trace()).some(request=>['click','key'].includes(request.action)),false);
});
