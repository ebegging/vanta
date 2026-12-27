import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL='computer-fixture-vision';
const INPUT_ACTIONS=['click','type','key','scroll','drag','focus','launch'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const WINDOW={windowId:101,pid:4001,title:'Vanta controlled fixture',bounds:{left:100,top:80,width:600,height:400},className:'VantaFixture',processStartedAt:'1790000000000',processPath:'C:/fixture/controlled.exe'};
const COMPUTER_NAMES=['desktop_windows','desktop_inspect','desktop_focus','desktop_snapshot','desktop_click','desktop_type','desktop_key','desktop_scroll','desktop_drag','desktop_launch'];
async function freePort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function until(check,message,timeout=5000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await check())return;await wait(25);}throw Error(message);}
async function bodyJson(req){let raw='';for await(const bytes of req)raw+=bytes;return JSON.parse(raw||'{}');}
const call=(name,args={})=>({function:{name,arguments:args}});

// All operating-system actions are replaced in this throwaway app home by a
// stdlib Python worker that writes a trace and a synthetic PNG. It never sends
// input, launches an app, reads a user's screen or contacts a model provider.
const mockWorker=String.raw`import json,os,sys,struct,zlib,time
from pathlib import Path
r=json.load(sys.stdin);root=Path(__file__).resolve().parent.parent
with (root/'worker-trace.jsonl').open('a',encoding='utf-8') as f:f.write(json.dumps({'pid':os.getpid(),**r})+'\n')
window={'windowId':101,'pid':4001,'title':'Vanta controlled fixture','bounds':{'left':100,'top':80,'width':600,'height':400},'className':'VantaFixture','processStartedAt':'1790000000000','processPath':'C:/fixture/controlled.exe'}
if (root/'mock-window-state.json').exists():window.update(json.loads((root/'mock-window-state.json').read_text()))
if (root/'hold-worker').exists() and r.get('action')==(root/'hold-worker').read_text().strip():
    (root/'held-worker-pid.txt').write_text(str(os.getpid()))
    time.sleep(8)
    (root/'late-worker-effect.txt').write_text('must never happen after Stop')
expected=r.get('expectedWindow')
if expected and any(expected.get(k)!=window.get(k) for k in ['windowId','pid','className','processStartedAt','bounds']):
    print(json.dumps({'ok':False,'error':'Fixture target identity changed before input'}));sys.exit(1)
if (root/'snapshot-after-input-error').exists() and r.get('action')=='snapshot' and (root/'worker-effects.jsonl').exists():
    print(json.dumps({'ok':False,'error':'Fixture follow-up screenshot failed'}));sys.exit(1)
if (root/'worker-error').exists():
    print(json.dumps({'ok':False,'error':'Fixture target changed before input'}));sys.exit(1)
action=r.get('action');result={'success':True,'performed':True,'action':action,'windowId':r.get('windowId',101),'window':window,'foregroundWindow':window}
if action=='capabilities':result={'available':True,'platform':'win32','windows':True,'snapshot':True,'inspect':True,'keyboard':True,'scroll':True,'drag':True,'launch':True,'uia':True}
elif action=='windows':result={'windows':[window],'foregroundWindow':window}
elif action=='inspect':result={**result,'controls':[{'controlId':'fixture-edit','role':'edit','name':'Fixture note','bounds':{'left':120,'top':100,'width':200,'height':100}}],'region':window['bounds']}
elif action=='snapshot':
    width,height=300,200
    def chunk(k,p):return struct.pack('>I',len(p))+k+p+struct.pack('>I',zlib.crc32(k+p)&0xffffffff)
    raw=(b'\x00'+b'\x32\x80\xc0\xff'*width)*height
    png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')
    Path(r['output']).parent.mkdir(parents=True,exist_ok=True)
    Path(r['output']).write_bytes(png)
    result={**result,'width':width,'height':height,'bytes':len(png),'desktop':{'left':0,'top':0,'width':1920,'height':1080},'captureBounds':window['bounds'],'region':window['bounds']}
elif action=='launch':
    with (root/'worker-effects.jsonl').open('a',encoding='utf-8') as f:f.write(json.dumps(r)+'\n')
    result={**result,'launched':True,'windows':[window],'app':r.get('app'),'args':r.get('args',[])}
else:
    with (root/'worker-effects.jsonl').open('a',encoding='utf-8') as f:f.write(json.dumps(r)+'\n')
    result={**result,**{k:v for k,v in r.items() if k not in ['action','output']}}
print(json.dumps({'ok':True,'result':result}))
`;

async function fixture(t,{capabilities=['completion','tools','vision'],nativeLauncher=false}={}){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-computer-control-'));
  const packaged=process.env.VANTA_TEST_EXE;
  assert.ok(!packaged||nativeLauncher,'Packaged tests must use the embedded native worker, never an OS-input mock');
  if(!packaged){
  for(const file of ['server.mjs','package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(sourceRoot,file),path.join(root,file));
  for(const dir of ['tools','public'])await cp(path.join(sourceRoot,dir),path.join(root,dir),{recursive:true});
  if(!nativeLauncher)await writeFile(path.join(root,'tools/desktop-worker.py'),mockWorker);
  }
  if(nativeLauncher){
    const bin=path.join(root,'fixture-bin');await mkdir(bin);const source=path.join(bin,'LaunchFixture.cs');
    await writeFile(source,'internal static class LaunchFixture { static int Main(string[] args) { if(args.Length<2)return 9; var values=new string[args.Length-2]; System.Array.Copy(args,2,values,0,values.Length); System.IO.File.WriteAllLines(args[0],values); return int.Parse(args[1]); } }');
    await promisify(execFile)(path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/target:winexe','/out:'+path.join(bin,'VantaLaunchFixture.exe'),source],{windowsHide:true,timeout:30000});
  }
  const captured=[],plans=new Map(),cloudCalls=[];
  const mock=http.createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:MODEL,capabilities}]}));
    if(req.url==='/api/ps')return res.end('{"models":[]}');
    // This fixture tests multi-step input, not unavailable model metadata. Report
    // its explicit capacity so screenshot evidence is not forced into fallback.
    if(req.url==='/api/show')return res.end(JSON.stringify({capabilities,model_info:{'fixture.context_length':262144}}));
    if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
    const body=await bodyJson(req),userTexts=body.messages.filter(m=>m.role==='user').map(m=>m.content),prompt=[...plans.keys()].findLast(key=>userTexts.some(text=>typeof text==='string'&&text.includes(key)))||userTexts.at(-1)||'';
    const results=body.messages.filter(m=>m.role==='tool').map(m=>({name:m.tool_name,...JSON.parse(m.content)}));
    captured.push({body,prompt,results});
    try{
      const tool=await plans.get(prompt)?.({body,results,prompt});
      res.setHeader('content-type','application/x-ndjson');
      res.write(JSON.stringify({message:{role:'assistant',content:tool?'Fixture proposed action; await actual tool evidence.':'Fixture task finished from actual returned evidence.',...(tool?{tool_calls:Array.isArray(tool)?tool:[tool]}:{})},done:false})+'\n');
      res.end(JSON.stringify({done:true,prompt_eval_count:12,eval_count:5,eval_duration:1000000})+'\n');
    }catch(error){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
  });
  const cloud=http.createServer(async(req,res)=>{cloudCalls.push({url:req.url,body:await bodyJson(req)});res.statusCode=500;res.end('{"error":"Unexpected cloud request"}');});
  await Promise.all([mock,cloud].map(s=>new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))));
  const base='http://127.0.0.1:'+await freePort();
  const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,VANTA_DESKTOP_WORKER:path.join(root,'tools/desktop-worker.py'),PORT:new URL(base).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,VANTA_OPENAI_TEST_BASE:'http://127.0.0.1:'+cloud.address().port+'/v1',OPENAI_API_KEY:'fixture-only-key',VANTA_HEARTBEAT_MS:'50'};
  if(nativeLauncher){const searchPath=process.env.PATH||process.env.Path||'';for(const key of Object.keys(env))if(key.toUpperCase()==='PATH')delete env[key];env.Path=path.join(root,'fixture-bin')+path.delimiter+searchPath;}
  if(packaged)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY','VANTA_DESKTOP_WORKER','VANTA_RUNTIME_ROOT','VANTA_RUNNING_EXE','VANTA_BUILD_ID'])delete env[key];
  const child=spawn(packaged||process.execPath,packaged?[]:[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
  async function api(route,body,timeout=20000){const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});const text=await r.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:r.status,text,data};}
  await until(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await api('/api/instance')).status===200;}catch{return false;}},'Fixture did not start: '+logs,packaged?120000:10000);
  if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
  t.after(async()=>{
    if(packaged&&child.exitCode===null){const instance=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));const exit=new Promise(resolve=>child.once('exit',resolve));const response=await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+instance.controlToken,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)});assert.equal(response.status,200);await Promise.race([exit,wait(5000)]);assert.notEqual(child.exitCode,null,'Packaged fixture must exit before cleanup');}
    if(child.exitCode===null){const exit=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([exit,wait(5000)]);}
    for(const s of [mock,cloud]){s.closeAllConnections();await new Promise(resolve=>s.close(resolve));}
    const absolute=path.resolve(root);assert.equal(path.dirname(absolute).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(absolute).startsWith('vanta-computer-control-'));assert.equal((await lstat(absolute)).isSymbolicLink(),false);
    await rm(absolute,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  async function create(){const r=await api('/api/sessions',{model:MODEL});assert.equal(r.status,201,r.text);return r.data.session.id;}
  async function chat(prompt,options={},id=null){id??=await create();const response=await api('/api/sessions/'+id+'/messages',{content:prompt,model:MODEL,agent:true,computer:true,run:false,web:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.',...options},40000);assert.equal(response.status,200,response.text);const events=response.text.trim().split('\n').filter(Boolean).map(JSON.parse),done=events.findLast(e=>e.type==='done');assert.ok(done,response.text);const saved=(await api('/api/sessions/'+id)).data.session.messages.at(-1);return {id,response,events,done,saved};}
  async function effects(){return (await readFile(path.join(root,'worker-effects.jsonl'),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e))).trim().split('\n').filter(Boolean).map(JSON.parse);}
  async function trace(){return (await readFile(path.join(root,'worker-trace.jsonl'),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e))).trim().split('\n').filter(Boolean).map(JSON.parse);}
  return {root,base,api,create,chat,trace,effects,captured,plans,cloudCalls};
}

test('Computer and Agent permissions retain a real executor boundary for desktop tools',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);
  for(const options of [{computer:false},{agent:false}]){
    const prompt='Inspect the controlled fixture '+JSON.stringify(options);
    f.plans.set(prompt,({body,results})=>{assert.ok(COMPUTER_NAMES.every(name=>!body.tools?.some(item=>item.function.name===name)));if(!results.length)return call('desktop_windows');});
    const result=await f.chat(prompt,options);
    assert.equal(result.saved.actions.some(a=>a.tool==='desktop_windows'&&a.success),false);
  }
  assert.deepEqual(await f.trace(),[]);assert.equal(f.cloudCalls.length,0);
});

test('normal Computer chat advertises complete window controls without starting a project team',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='List the controlled fixture windows.';
  f.plans.set(prompt,({body,results})=>{assert.ok(COMPUTER_NAMES.every(name=>body.tools.some(item=>item.function.name===name)));if(!results.length)return call('desktop_windows');});
  const result=await f.chat(prompt);
  assert.equal(result.saved.team,undefined);assert.equal(result.saved.workflow,undefined);
  assert.deepEqual((await f.trace()).map(r=>r.action),['windows']);
  assert.deepEqual(f.captured.at(-1).results[0].windows,[WINDOW]);
  assert.equal(f.cloudCalls.length,0);
});

test('a request to create text through an existing app window stays a desktop task rather than forcing a software project',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Create a text file in Notepad by typing into its window.';
  f.plans.set(prompt,({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2)return call('desktop_type',{windowId:101,observationId:results[1].observationId,text:'Fixture note'});
  });
  const result=await f.chat(prompt);
  assert.equal(result.saved.team,undefined);assert.equal(result.saved.workflow,undefined);
  assert.equal(result.saved.actions.filter(a=>a.tool==='desktop_type'&&a.success).length,1);
  assert.deepEqual((await f.effects()).map(r=>[r.action,r.text]),[['type','Fixture note']]);
  assert.equal(f.captured.some(c=>c.body.messages.some(m=>m.role==='user'&&/^Execution controller:/.test(m.content||''))),false);
});

test('unknown observations and unlisted target windows never reach desktop input',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);
  const prompt='Click the controlled fixture only after observing it.';
  f.plans.set(prompt,({results})=>{
    if(!results.length)return call('desktop_click',{windowId:101,observationId:'invented-observation',x:10,y:10});
    if(results.length===1)return call('desktop_windows');
    if(results.length===2)return call('desktop_snapshot',{windowId:999});
  });
  const result=await f.chat(prompt),results=f.captured.at(-1).results;
  assert.equal(results[0].success,false);assert.equal(results[0].status,'needs_context');
  assert.equal(results[2].success,false);assert.equal(results[2].status,'needs_context');
  assert.equal((await f.trace()).filter(r=>INPUT_ACTIONS.includes(r.action)||r.action==='snapshot').length,0);
  assert.deepEqual(await f.effects(),[]);assert.equal(result.saved.team,undefined);
});

test('a fresh targeted screenshot reaches a vision-capable model and maps image pixels to the observed window',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Observe the fixture window and click its visible note.';
  let firstObservation;
  f.plans.set(prompt,({body,results})=>{
    if(!results.length)return call('desktop_windows');
    if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){
      firstObservation=results[1].observationId;assert.ok(firstObservation);
      assert.ok(body.messages.some(m=>m.images?.length),'The model must receive actual pixels, not only a screenshot filename');
      assert.equal(body.messages.some(m=>m.content?.includes('imageBase64')),false);
      return call('desktop_click',{windowId:101,observationId:firstObservation,x:30,y:40});
    }
  });
  const result=await f.chat(prompt),observed=f.captured.at(-1).results;
  const click=(await f.trace()).find(r=>r.action==='click');assert.ok(click);
  assert.equal(click.windowId,101);assert.equal(click.x,160);assert.equal(click.y,160);
  assert.equal(observed[2].success,true);assert.equal(observed[2].status,'completed');assert.ok(observed[2].observationId);assert.notEqual(observed[2].observationId,firstObservation);
  assert.equal((await f.effects()).filter(r=>r.action==='click').length,1);
  const image=f.captured.find(c=>c.body.messages.some(m=>m.images?.length)).body.messages.flatMap(m=>m.images||[])[0];
  assert.equal(Buffer.from(image,'base64').readUInt32BE(16),300);assert.equal(Buffer.from(image,'base64').readUInt32BE(20),200);
  assert.equal(JSON.stringify(result.saved).includes(image),false,'Large pixel payloads must not be copied into stored chat history');
  const shot=await fetch(f.base+observed[1].screenshotUrl);assert.equal(shot.status,200);assert.match(shot.headers.get('content-type'),/image\/png/);
  assert.equal(Buffer.from(await shot.arrayBuffer()).readUInt32BE(16),300);
  assert.equal(f.cloudCalls.length,0);
});

test('an input consumes its observation and another chat cannot reuse a screenshot token',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Observe and type into the controlled fixture.';let oldObservation;
  f.plans.set(prompt,({results})=>{
    if(!results.length)return call('desktop_windows');
    if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){oldObservation=results[1].observationId;return call('desktop_type',{windowId:101,observationId:oldObservation,text:'Owned fixture text'});}
    if(results.length===3)return call('desktop_type',{windowId:101,observationId:oldObservation,text:'Do not replay this'});
  });
  await f.chat(prompt);
  let results=f.captured.at(-1).results;assert.equal(results[2].success,true);assert.equal(results[3].success,false);assert.equal(results[3].status,'needs_context');
  const other='Use the old controlled fixture observation in another chat.';
  f.plans.set(other,({results})=>{if(!results.length)return call('desktop_click',{windowId:101,observationId:oldObservation,x:20,y:20});});
  await f.chat(other);results=f.captured.at(-1).results;assert.equal(results[0].success,false);assert.equal(results[0].status,'needs_context');
  const effects=await f.effects();assert.deepEqual(effects.filter(r=>r.action==='type').map(r=>r.text),['Owned fixture text']);assert.equal(effects.some(r=>r.action==='click'),false);
});

test('out-of-image coordinates are rejected without consuming or guessing a different target',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Click only inside the actual controlled fixture screenshot.';let observation;
  f.plans.set(prompt,({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){observation=results[1].observationId;return call('desktop_click',{windowId:101,observationId:observation,x:600,y:10});}
    if(results.length===3)return call('desktop_click',{windowId:101,observationId:observation,x:30,y:40});
  });
  await f.chat(prompt);const results=f.captured.at(-1).results;
  assert.equal(results[2].success,false);assert.match(JSON.stringify(results[2]),/inside the latest screenshot/);
  assert.equal(results[3].success,true);assert.equal(results[3].status,'completed');
  assert.deepEqual((await f.effects()).map(r=>[r.action,r.x,r.y]),[['click',160,160]]);
});

test('text-only models can inspect screenshots but cannot guess visual desktop inputs or silently switch providers',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t,{capabilities:['completion','tools']}),prompt='Inspect the controlled fixture and try its visible button.';
  f.plans.set(prompt,({body,results})=>{
    if(!results.length)return call('desktop_windows');
    if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){assert.equal(body.messages.some(m=>m.images?.length),false);return call('desktop_click',{windowId:101,observationId:results[1].observationId,x:25,y:25});}
  });
  await f.chat(prompt);const results=f.captured.at(-1).results;
  assert.equal(results[2].success,false);assert.equal(results[2].status,'needs_vision');
  assert.deepEqual(await f.effects(),[]);assert.equal(f.cloudCalls.length,0);
  assert.ok(f.captured.every(c=>c.body.model===MODEL));
});

test('key chords, focus, scroll and drag use the current target and refresh their observation after each action',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Control the fixture with its current observed window.';
  const names=['desktop_focus','desktop_key','desktop_scroll','desktop_drag'];
  f.plans.set(prompt,({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    const index=results.length-2;if(index>=names.length)return;
    const observationId=results.at(-1).observationId;assert.ok(observationId);
    const args=index===0?{}:index===1?{key:'CTRL+A'}:index===2?{x:120,y:80,deltaX:0,deltaY:480}:{fromX:10,fromY:10,toX:200,toY:100,durationMs:150};
    return call(names[index],{windowId:101,observationId,...args});
  });
  const conversation=await f.chat(prompt);const results=f.captured.at(-1).results;
  assert.equal(conversation.saved.responseState,'completed',conversation.saved.error);
  assert.ok(results.slice(2).every(r=>r.success===true&&r.status==='completed'&&r.observationId));
  assert.equal(new Set(results.slice(1).map(r=>r.observationId)).size,5);
  const effects=await f.effects();assert.deepEqual(effects.map(r=>r.action),['focus','key','scroll','drag']);
  assert.ok(effects.every(r=>r.windowId===101));assert.equal(effects[1].key,'CTRL+A');
  assert.equal(effects[2].x,340);assert.equal(effects[2].y,240);assert.equal(effects[2].deltaY,480);
  assert.deepEqual([effects[3].x,effects[3].y,effects[3].toX,effects[3].toY],[120,100,500,280]);
});

test('a failed input retains its error and consumes the old observation instead of replaying it',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Try the observed fixture edit once.';let observation;
  f.plans.set(prompt,async({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){observation=results[1].observationId;await writeFile(path.join(f.root,'worker-error'),'1');return call('desktop_type',{windowId:101,observationId:observation,text:'Uncertain attempt'});}
    if(results.length===3){await rm(path.join(f.root,'worker-error'));return call('desktop_type',{windowId:101,observationId:observation,text:'Never replay'});}
  });
  const result=await f.chat(prompt),results=f.captured.at(-1).results;
  assert.equal(results[2].success,false);assert.match(JSON.stringify(results[2]),/Fixture target changed/);
  assert.equal(results[3].success,false);assert.equal(results[3].status,'needs_context');
  assert.deepEqual(await f.effects(),[]);assert.ok(result.saved.actions.some(a=>a.success===false&&/Fixture target changed/.test(a.error||a.detail||'')));
});

test('window identity changes are checked against observed evidence before an input can take effect',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Click the observed fixture only if it is still the same app.';
  f.plans.set(prompt,async({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){await writeFile(path.join(f.root,'mock-window-state.json'),JSON.stringify({pid:9999}));return call('desktop_click',{windowId:101,observationId:results[1].observationId,x:20,y:20});}
  });
  await f.chat(prompt);const result=f.captured.at(-1).results.at(-1);
  assert.equal(result.success,false);assert.match(JSON.stringify(result),/identity changed/);
  const input=(await f.trace()).find(r=>r.action==='click');assert.ok(input);assert.equal(input.expectedWindow.pid,4001);
  assert.deepEqual(await f.effects(),[]);
});

test('an input whose follow-up screenshot fails remains completed once and is never replayed',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Type once into the fixture and verify the observed result.';let observation;
  f.plans.set(prompt,async({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){observation=results[1].observationId;await writeFile(path.join(f.root,'snapshot-after-input-error'),'1');return call('desktop_type',{windowId:101,observationId:observation,text:'One completed input'});}
    if(results.length===3)return call('desktop_type',{windowId:101,observationId:observation,text:'Never duplicate'});
  });
  await f.chat(prompt);const results=f.captured.at(-1).results;
  assert.equal(results[2].success,false);assert.equal(results[2].status,'needs_context');assert.equal(results[2].actionCompleted,true);assert.equal(results[2].completedActions,1);assert.match(results[2].message,/follow-up observation failed/);
  assert.equal(results[3].success,false);assert.equal(results[3].status,'needs_context');
  assert.deepEqual((await f.effects()).map(r=>r.text),['One completed input']);
});

test('Stop kills an in-flight desktop worker and prevents its delayed effect and later tool actions',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Type once into the controlled fixture, then wait for its result.',id=await f.create();
  f.plans.set(prompt,async({results})=>{
    if(!results.length)return call('desktop_windows');if(results.length===1)return call('desktop_snapshot',{windowId:101});
    if(results.length===2){await writeFile(path.join(f.root,'hold-worker'),'type');return call('desktop_type',{windowId:101,observationId:results[1].observationId,text:'Held fixture action'});}
    return call('desktop_key',{windowId:101,observationId:results.at(-1).observationId,key:'ENTER'});
  });
  const pending=f.chat(prompt,{},id),pidFile=path.join(f.root,'held-worker-pid.txt');
  await until(async()=>Boolean(await lstat(pidFile).catch(()=>null)),'The desktop worker must really be in flight before Stop');
  const pid=Number(await readFile(pidFile,'utf8'));assert.ok(pid>0);
  const stopped=await f.api('/api/sessions/'+id+'/stop',{});assert.equal(stopped.status,200,stopped.text);
  const result=await pending;assert.equal(result.saved.responseState,'stopped');assert.equal(result.done.stopped,true);
  await until(()=>{try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}},'Stop must terminate the actual owned Python worker');
  assert.equal(await lstat(path.join(f.root,'late-worker-effect.txt')).catch(()=>null),null);
  assert.equal((await f.trace()).some(r=>r.action==='key'),false);assert.deepEqual(await f.effects(),[]);
});

test('native Windows worker regression suite passes without sending real UI input',{skip:process.platform!=='win32'},async()=>{
 const result=await promisify(execFile)('py.exe',['-3','-m','unittest','discover','-s','tests','-p','test_desktop_worker.py'],{cwd:sourceRoot,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},windowsHide:true,timeout:30000,maxBuffer:1000000});
 assert.match(result.stderr,/Ran \d+ tests/);assert.match(result.stderr,/\bOK\b/);assert.doesNotMatch(result.stderr,/skipped=/);
});

test('native launcher resolves a bare installed name and preserves literal argument values',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t,{nativeLauncher:true}),prompt='Open the native fixture with its exact literal values.',receipt=path.join(f.root,'launch-receipt.txt');
 f.plans.set(prompt,({results})=>{if(!results.length)return call('desktop_launch',{app:'VantaLaunchFixture',args:[receipt,'0','literal & value','$(literal)']});});
 const result=await f.chat(prompt),observed=f.captured.at(-1).results[0];assert.equal(observed.success,true,JSON.stringify(observed));assert.equal(observed.launchResolution,'app_name');assert.equal(observed.resolvedAlias,'VantaLaunchFixture.exe');assert.equal(observed.exitCode,0);assert.equal(observed.stillRunning,false);
 assert.deepEqual((await readFile(receipt,'utf8')).trim().split(/\r?\n/),['literal & value','$(literal)']);const action=result.saved.actions.find(a=>a.tool==='desktop_launch');assert.equal(action.success,true);assert.equal(action.executable,observed.executable);assert.equal(action.resolvedAlias,observed.resolvedAlias);assert.equal(f.cloudCalls.length,0);
});

test('native launcher retains a nonzero startup exit as failure in chat and saved actions',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t,{nativeLauncher:true}),prompt='Open the failing native fixture and report its actual outcome.',receipt=path.join(f.root,'failed-launch-receipt.txt');
 f.plans.set(prompt,({results})=>{if(!results.length)return call('desktop_launch',{app:'VantaLaunchFixture',args:[receipt,'7','process-created']});});
 const result=await f.chat(prompt),observed=f.captured.at(-1).results[0];assert.equal(observed.launched,true,JSON.stringify(observed));assert.equal(observed.success,false);assert.equal(observed.code,'DESKTOP_LAUNCH_EXIT');assert.equal(observed.exitCode,7);assert.equal(observed.stillRunning,false);assert.equal(observed.status,'failed');
 const action=result.saved.actions.find(a=>a.tool==='desktop_launch');assert.equal(action.success,false);assert.equal(action.exitCode,7);assert.equal(action.code,'DESKTOP_LAUNCH_EXIT');assert.match(action.detail,/Startup failed/);assert.equal((await readFile(receipt,'utf8')).trim(),'process-created');
});

test('native launcher reports unresolved aliases and invalid command strings without execution',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t,{nativeLauncher:true}),prompt='Check the native fixture launch error diagnostics.';
 f.plans.set(prompt,({results})=>{if(!results.length)return call('desktop_launch',{app:'VantaLaunchFixture --version'});if(results.length===1)return call('desktop_launch',{app:'VantaMissingLaunchFixture'});});
 const result=await f.chat(prompt),actions=result.saved.actions.filter(a=>a.tool==='desktop_launch');assert.equal(actions.length,2);assert.ok(actions.every(a=>a.success===false));assert.deepEqual(actions.map(a=>a.code),['DESKTOP_APP_INVALID','DESKTOP_APP_NOT_FOUND']);assert.ok(actions.every(a=>a.completedActions===0));assert.match(actions[1].error,/local_fs_list/);
});

test('launching an existing app keeps literal arguments and reports actual worker evidence',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Open Notepad with the literal fixture arguments and report its window.';
  const app=path.join(process.env.WINDIR||'C:\\Windows','System32','notepad.exe');
  f.plans.set(prompt,({results})=>{if(!results.length)return call('desktop_launch',{app,args:['--fixture','literal & value']});});
  const result=await f.chat(prompt),trace=await f.trace(),launched=trace.find(r=>r.action==='launch');
  assert.ok(launched);assert.equal(launched.app,app);assert.deepEqual(launched.args,['--fixture','literal & value']);
  assert.equal((await f.effects()).filter(r=>r.action==='launch').length,1);
  assert.equal(result.saved.actions.filter(a=>a.tool==='desktop_launch'&&a.success).length,1);
  assert.equal(f.cloudCalls.length,0);
});

test('automatic team roles receive actual screenshot pixels without persisting image data',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),prompt='Use all six agents to improve project control-team, inspect its fixture window, and add a README for this fixture.';
  await mkdir(path.join(f.root,'projects/control-team'),{recursive:true});
  await writeFile(path.join(f.root,'projects/control-team/index.html'),'<!doctype html><title>Controlled fixture</title><p>Recorded source</p>');
  let receivedImage=false;
  f.plans.set(prompt,({body,results})=>{
    const system=body.messages.find(m=>m.role==='system')?.content||'';
    if(!system.includes('Your role is Coding agent.'))return;
    if(!results.length)return call('desktop_windows');
    if(results.length===1)return call('desktop_snapshot',{windowId:101});
    receivedImage=body.messages.some(m=>m.images?.length);assert.equal(receivedImage,true,'Team vision must receive pixels as well as the screenshot URL');
    assert.equal(body.messages.some(m=>m.content?.includes('imageBase64')),false);
    if(results.length===2)return call('site_write',{project:'control-team',file:'README.md',content:'# Controlled fixture\n'});
  });
  const result=await f.chat(prompt,{systemInstructions:''});assert.ok(result.saved.team,result.response.text);
  const task=(await f.api('/api/teams/'+result.saved.team.id)).data.task;
  assert.equal(task.steps.length,6);assert.ok(task.steps.every(s=>s.status==='completed'),JSON.stringify(task.events));
  assert.equal(receivedImage,true);assert.equal(f.cloudCalls.length,0);assert.equal(await readFile(path.join(f.root,'projects/control-team/README.md'),'utf8'),'# Controlled fixture\n');
  const allImages=f.captured.flatMap(c=>c.body.messages.flatMap(m=>m.images||[]));assert.ok(allImages.length);
  assert.equal(allImages.some(image=>JSON.stringify(task).includes(image)||JSON.stringify(result.saved).includes(image)),false);
  assert.deepEqual(await f.effects(),[]);
});
