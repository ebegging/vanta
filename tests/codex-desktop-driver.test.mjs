import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createCodexDesktopDriver} from '../tools/codex-desktop-driver.mjs';

const targetId='codex-ui:fixture-target';
const hash=value=>createHash('sha256').update(value).digest('hex');
const observation=changes=>({targetId,identity:targetId,chatTitle:'Selected existing chat',phase:'idle',transcript:'User: Build the module.\nAssistant: Complete.',latestAssistant:'Complete.',latestUser:'Build the module.',fingerprint:hash('visible conversation'),assistantFingerprint:hash('Complete.'),draft:'',sendAvailable:true,hasQuestion:false,observationId:hash('fresh observation'),...changes});
function receipt(request,before){const text='[Vanta task: '+request.dispatchId+']\n\n'+(request.preservePrompt?request.prompt:request.prompt.trim()),after={...before,phase:'running',sendAvailable:false,latestUser:text,transcript:before.transcript+'\nUser: '+text,fingerprint:hash(before.transcript+text),observationId:hash('after send')};after.latestUserMessageKeyFingerprint=hash('vanta-dispatch:'+request.dispatchId);return {acknowledged:true,dispatchId:request.dispatchId,identity:targetId,receiptId:hash(request.dispatchId+text),userMessageFingerprint:hash(text),userMessageKeyFingerprint:after.latestUserMessageKeyFingerprint,promptFingerprint:hash(text),observation:after};}
const sendArgs=extra=>({targetId,expectedObservation:observation(),prompt:'Fix the verified failure and run its tests.',dispatchId:randomUUID(),...extra});

// Compile only the production pure/inspection function ASTs. Importing the
// Windows module is deliberately avoided: no COM, window or input API runs.
function nativeFixture(code){
 const prelude=String.raw`import ast, ctypes, hashlib, json, re, sys, time
from ctypes import wintypes
from pathlib import Path
from types import SimpleNamespace
source=Path(sys.argv[1])
names={'UI','variant_type','verify_codex_window','message_key','normalize_composer_draft','unique','owned_dialogs','classify_interruption','popup_observations','select_interruption','interrupted_observation','inspect_once','inspect','discover','observe','send','dismiss_notice','input_activity','refresh_observation'}
tree=ast.parse(source.read_text(encoding='utf-8'))
functions=[node for node in tree.body if isinstance(node,(ast.FunctionDef,ast.ClassDef)) and node.name in names]
assert {node.name for node in functions}==names, 'Production native functions are required'
namespace={'re':re,'time':time,'ctypes':ctypes,'wintypes':wintypes,'json':json}
exec(compile(ast.Module(body=functions,type_ignores=[]),str(source),'exec'),namespace)
`;
 const program=prelude+code,python=process.platform==='win32'?'py.exe':'python3';return JSON.parse(execFileSync(python,[...(process.platform==='win32'?['-3']:[]),'-c',program,fileURLToPath(new URL('../tools/codex-chat-native.py',import.meta.url))],{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:2_000_000}));
}
const inspectionFixture=String.raw`
title='Selected original project chat'
info={'windowId':42,'pid':7,'processStartedAt':'fixture','minimized':False}
state={'raw':'Work with Codex\n','children':['Work with Codex','\n'],'buttons':[{'name':'Send','enabled':False}]}
effects={'closed':0,'typed':0,'invoked':0,'activated':0}
def node(kind,name,index,ptr=None,enabled=True):
 return {'kind':kind,'name':name,'index':index,'ptr':ptr or name,'enabled':enabled}
class FakeUI:
 def __init__(self,hwnd):
  assert hwnd==42
  self.root='root'
 def dialogs(self):return []
 def same(self,first,second):return first==second
 def elements(self,element,semantic=False):
  if element=='root':return [node(50030,title,0,'document'),node(50000,'Switch mode, current mode: Codex',1),node(50021,'Chat toolbar',2,'toolbar'),node(50026,'Conversation',3,'conversation')]
  if element=='toolbar':return [node(50020,title,0)]
  if element=='conversation':return [node(50020,'You said:',0),node(50020,'Implement the project.',1),node(50020,'ChatGPT said:',2),node(50020,'The previous task finished.',3),node(50004,'Work with Codex',100,'composer')]+[node(50000,item['name'],101+i,enabled=item['enabled']) for i,item in enumerate(state['buttons'])]
  if element=='composer':return [node(50020,text,i) for i,text in enumerate(state['children'])]
  raise AssertionError('Unexpected synthetic UI node '+str(element))
 def value(self,element):
  assert element=='composer'
  return state['raw']
 def set_value(self,*args):
  effects['typed']+=1
  raise AssertionError('Input is forbidden in native fixture')
 def invoke(self,*args):
  effects['invoked']+=1
  raise AssertionError('Input is forbidden in native fixture')
 def close(self):effects['closed']+=1
def activate(*args):
 effects['activated']+=1
 raise AssertionError('Window activation is forbidden in native fixture')
def verify(current,expected):assert current==expected
namespace.update({'UI':FakeUI,'require_unlocked_desktop':lambda:None,'codex_window':lambda value:value==info,'identity':lambda *args:'codex-ui:fixture','digest':lambda value:hashlib.sha256(value.encode()).hexdigest(),'desktop':SimpleNamespace(window_info=lambda hwnd:dict(info),verify_expected=verify,list_windows=lambda:{'windows':[dict(info)]},activate_window=activate),'decode_target':lambda target:{**info,'chatTitle':title}})
namespace['owned_dialogs']=lambda info:[]
`;

test('discovery and observation use only read-only native requests and preserve exact target identity',async()=>{
 const calls=[],driver=createCodexDesktopDriver({runNative:async(request,options)=>{calls.push({request,options});if(request.action==='discover')return {available:true,targets:[{targetId,title:'Selected existing chat'}]};return observation();}});
 assert.equal((await driver.status()).available,true);assert.deepEqual(await driver.listTargets(),[{targetId,title:'Selected existing chat'}]);const controller=new AbortController(),value=await driver.observe({targetId,signal:controller.signal});assert.equal(value.identity,targetId);assert.deepEqual(calls.map(call=>call.request.action),['discover','discover','observe']);assert.equal(calls.at(-1).options.signal,controller.signal);assert.equal(calls.at(-1).request.targetId,targetId);
 await assert.rejects(driver.observe({targetId:'another-app-window'}),/Codex|conversation|choose/i);assert.equal(calls.length,3);
});

test('send re-observes the exact chat and requires an acknowledged visible task marker',async()=>{
 const calls=[],controller=new AbortController(),driver=createCodexDesktopDriver({runNative:async(request,options)=>{calls.push({request,options});return request.action==='observe'?observation():receipt(request,observation());}}),args=sendArgs({signal:controller.signal});const result=await driver.send(args);assert.equal(result.acknowledged,true);assert.equal(result.dispatchId,args.dispatchId);assert.deepEqual(calls.map(call=>call.request.action),['observe','send']);assert.equal(calls[1].request.targetId,targetId);assert.deepEqual(calls[1].request.expected,{identity:targetId,fingerprint:observation().fingerprint});assert.equal(calls[1].request.prompt,args.prompt);assert.equal(calls[1].options.signal,controller.signal);assert.ok(result.observation.latestUser.includes('[Vanta task: '+args.dispatchId+']'));
});

test('queue driver preserves multiline Unicode and outer whitespace only with the exact-text flag',async()=>{
 const prompt=' \t\nCorrigir 漢字, café e 🚀\r\n  Keep indentation.\n\t ';
 for(const preservePrompt of [true,false,undefined]){const calls=[],driver=createCodexDesktopDriver({runNative:async request=>{calls.push(request);return request.action==='observe'?observation():receipt(request,observation());}}),args=sendArgs({prompt,...(preservePrompt===undefined?{}:{preservePrompt})});const result=await driver.send(args),submitted='[Vanta task: '+args.dispatchId+']\n\n'+(preservePrompt?prompt:prompt.trim());assert.equal(result.observation.latestUser,submitted);assert.equal(result.promptFingerprint,hash(submitted));assert.equal(calls[1].prompt,prompt);assert.equal(calls[1].preservePrompt,preservePrompt===true?true:undefined);assert.deepEqual(calls.map(item=>item.action),['observe','send']);}
});

test('queue driver rejects malformed exact-text flags before observation and rejects silently trimmed receipts',async()=>{
 for(const preservePrompt of [null,'true',1,0,{},[]]){const calls=[],driver=createCodexDesktopDriver({runNative:async request=>{calls.push(request);return observation();}});await assert.rejects(driver.send(sendArgs({preservePrompt})),error=>error.notSent===true&&error.uncertain===false&&/boolean/.test(error.message));assert.equal(calls.length,0);}
 const calls=[],driver=createCodexDesktopDriver({runNative:async request=>{calls.push(request);return request.action==='observe'?observation():receipt({...request,preservePrompt:false},observation());}});await assert.rejects(driver.send(sendArgs({prompt:' \nKeep 漢字 whitespace.\n ',preservePrompt:true})),error=>error.uncertain===true);assert.deepEqual(calls.map(item=>item.action),['observe','send']);
});

test('stale accessibility read gets one fresh worker with recorded evidence and no input',async()=>{
 const actions=[],driver=createCodexDesktopDriver({readRetryDelayMs:1,runNative:async request=>{actions.push(request.action);if(actions.length===1)throw Error('Windows UI Automation returned HRESULT 0x80040201.');return observation({transcript:'Fresh current content',fingerprint:hash('Fresh current content')});}});const fresh=await driver.observe({targetId});assert.equal(fresh.transcript,'Fresh current content');assert.deepEqual(actions,['observe','observe']);assert.equal(fresh.readRecovery.recovered,true);assert.equal(fresh.readRecovery.attempts,2);assert.equal(fresh.readRecovery.noInputRetried,true);assert.match(fresh.readRecovery.failures[0].error,/0x80040201/);assert.ok(Number.isFinite(Date.parse(fresh.readRecovery.completedAt)));
});

test('persistent stale accessibility errors retain both failed attempts and never become cached success',async()=>{
 const actions=[],driver=createCodexDesktopDriver({readRetryDelayMs:1,runNative:async request=>{actions.push(request.action);throw Error('Windows UI Automation returned HRESULT 0x80040201.');}});await assert.rejects(driver.observe({targetId}),error=>error.notSent===true&&error.uncertain===false&&/failed after 2 worker attempts/.test(error.message)&&error.readRecovery.recovered===false&&error.readRecovery.failures.length===2&&error.readRecovery.failures.every(item=>item.error.includes('0x80040201')));assert.deepEqual(actions,['observe','observe']);
});

test('fresh accessibility retry rejects changed conversation identity and other failures are not retried',async()=>{
 const actions=[],driver=createCodexDesktopDriver({readRetryDelayMs:1,runNative:async request=>{actions.push(request.action);if(actions.length===1)throw Error('HRESULT 0x80040201');return observation({identity:'codex-ui:other'});}});await assert.rejects(driver.observe({targetId}),error=>error.readRecovery?.attempts===2&&/identity changed/.test(error.message)&&error.notSent);assert.deepEqual(actions,['observe','observe']);
 for(const message of ['HRESULT 0x80004005','Another Codex conversation is selected.','The desktop is locked.','HRESULT 0x800402010']){let count=0;const other=createCodexDesktopDriver({readRetryDelayMs:1,runNative:async()=>{count++;throw Error(message);}});await assert.rejects(other.observe({targetId}),error=>error.message===message);assert.equal(count,1);}
});

test('cancelling the stale-read delay prevents the second worker and preserves the original failure',async()=>{
 const controller=new AbortController(),actions=[],driver=createCodexDesktopDriver({readRetryDelayMs:50,runNative:async request=>{actions.push(request.action);setTimeout(()=>controller.abort(),1);throw Error('HRESULT 0x80040201');}});await assert.rejects(driver.observe({targetId,signal:controller.signal}),error=>error.name==='AbortError'&&error.readRecovery?.cancelled===true&&error.readRecovery.attempts===1&&error.readRecovery.failures[0].error==='HRESULT 0x80040201');assert.deepEqual(actions,['observe']);
});

test('stale accessibility recovery can recheck before send but never retries the send action',async()=>{
 const actions=[],driver=createCodexDesktopDriver({readRetryDelayMs:1,runNative:async request=>{actions.push(request.action);if(actions.length===1)throw Error('HRESULT 0x80040201');if(request.action==='observe')return observation();throw Object.assign(Error('HRESULT 0x80040201 after Send'),{uncertain:true});}});await assert.rejects(driver.send(sendArgs()),error=>error.uncertain===true&&/after Send/.test(error.message));assert.deepEqual(actions,['observe','observe','send']);
});

test('changes in identity, snapshot, draft or running state prevent a native send',async()=>{
 for(const change of [{identity:'codex-ui:other'},{fingerprint:hash('rerender')},{draft:'User draft'},{phase:'running'},{sendAvailable:false},{hasQuestion:true}]){
  const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);return observation(change);}});await assert.rejects(driver.send(sendArgs()),error=>error.uncertain===false);assert.deepEqual(actions,['observe']);
 }
});

test('missing or malformed observation fields fail closed before input',async()=>{
 for(const change of [{fingerprint:''},{fingerprint:undefined},{draft:undefined},{sendAvailable:'yes'}]){
  const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);return observation(change);}});await assert.rejects(driver.send(sendArgs({expectedObservation:observation(change)})),error=>error.uncertain===false);assert.equal(actions.includes('send'),false);
 }
 const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);return observation({targetId:'codex-ui:other'});}});await assert.rejects(driver.send(sendArgs()),error=>error.uncertain===false);assert.equal(actions.includes('send'),false);
});

test('ambiguous or forged native receipts stay uncertain and are never retried',async()=>{
 for(const kind of ['no-ack','wrong-dispatch','wrong-identity','missing-marker','unchanged-transcript','missing-user-hash','malformed-user-hash','missing-receipt-id','wrong-stable-key','wrong-observation-key']){
  const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);if(request.action==='observe')return observation();const result=receipt(request,observation());if(kind==='no-ack')result.acknowledged=false;if(kind==='wrong-dispatch')result.dispatchId=randomUUID();if(kind==='wrong-identity')result.identity='codex-ui:other';if(kind==='missing-marker')result.observation.latestUser='Unrelated user message';if(kind==='unchanged-transcript')result.observation.transcript=observation().transcript;if(kind==='missing-user-hash')delete result.userMessageFingerprint;if(kind==='malformed-user-hash')result.userMessageFingerprint=true;if(kind==='missing-receipt-id')delete result.receiptId;if(kind==='wrong-stable-key')result.userMessageKeyFingerprint=hash('vanta-dispatch:'+randomUUID());if(kind==='wrong-observation-key')result.observation.latestUserMessageKeyFingerprint=hash('vanta-dispatch:'+randomUUID());return result;}});
  await assert.rejects(driver.send(sendArgs()),error=>error.uncertain===true);assert.deepEqual(actions,['observe','send']);
 }
});

test('cancelled observation never starts a native send and native errors are not automatically retried',async()=>{
 const controller=new AbortController();controller.abort();let calls=0;const cancelled=createCodexDesktopDriver({runNative:async()=>{calls++;return observation();}});await assert.rejects(cancelled.send(sendArgs({signal:controller.signal})),error=>error.name==='AbortError');assert.equal(calls,0);
 const actions=[],driver=createCodexDesktopDriver({runNative:async request=>{actions.push(request.action);if(request.action==='observe')return observation();throw Object.assign(Error('The native process lost its receipt after input.'),{uncertain:true});}});await assert.rejects(driver.send(sendArgs()),error=>error.uncertain===true&&/lost its receipt/.test(error.message));assert.deepEqual(actions,['observe','send']);
});

test('native placeholder normalization requires corroborating children and empty-composer controls',()=>{
 const result=nativeFixture(String.raw`
normalize=namespace['normalize_composer_draft']
name='Work with Codex'
button=lambda name,enabled=True:{'name':name,'enabled':enabled}
for newline in ('\n','\r\n'):
 for buttons in ([button('Send',False)],[button('Send message',False)],[button('Stop')],[button('Stop generating')],[button('Stop response')],[button('Start voice chat')]):
  assert normalize(name+newline,name,[name,newline],buttons)==''
raw=name+'\n'
for buttons in ([button('Send')],[button('Send message')],[button('Steer')],[button('Stop'),button('Steer')],[button('Stop',False)],[button('Unknown')],[],[button('Send',False),button('Send',False)],[button('Stop'),button('Stop response')],[button('Stop'),button('Send')],[button('Start voice chat',False)],[button('Start voice chat'),button('Start voice chat')],[button('Start voice chat'),button('Steer')],[button('Start voice chat'),button('Send')]):
 assert normalize(raw,name,[name,'\n'],buttons)==raw, buttons
for children in ([],[name],[raw],[name,'\n','additional content'],['Different label','\n']):
 assert normalize(raw,name,children,[button('Send',False)])==raw
for draft in ('',' ',name,name+'\nreal user instructions','Keep this draft\r\n'+name+'\n'):
 assert normalize(draft,name,[name,'\n'],[button('Send',False)])==draft
assert normalize(raw,'Different composer',[name,'\n'],[button('Send',False)])==raw
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native inspect and discovery classify a proven placeholder but retain identical real draft text',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
inspect=namespace['inspect']
empty=inspect(info)
assert empty['draft']=='' and empty['phase']=='idle' and empty['sendAvailable'] is True
assert namespace['discover']()['targets'][0]['draftPresent'] is False
state['buttons']=[{'name':'Stop','enabled':True}]
busy=inspect(info)
assert busy['draft']=='' and busy['phase']=='running' and busy['sendAvailable'] is False
for buttons in ([{'name':'Send','enabled':True}],[{'name':'Steer','enabled':True}]):
 state['buttons']=buttons
 actual=inspect(info)
 assert actual['draft']=='Work with Codex\n' and actual['sendAvailable'] is False
 assert namespace['discover']()['targets'][0]['draftPresent'] is True
state['buttons']=[{'name':'Send','enabled':False}]
state['children']=[]
assert inspect(info)['draft']=='Work with Codex\n'
state['raw']='Real instructions\nWork with Codex\n'
state['children']=['Real instructions','Work with Codex','\n']
assert inspect(info)['draft']==state['raw']
assert effects['closed']==9 and effects['typed']==0 and effects['invoked']==0 and effects['activated']==0
print(json.dumps({'ok':True,'effects':effects}))
`);assert.equal(result.ok,true);assert.equal(result.effects.typed,0);assert.equal(result.effects.invoked,0);
});

test('native send refuses an actual draft equal to the placeholder before activation or input',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
for buttons in ([{'name':'Send','enabled':True}],[{'name':'Steer','enabled':True}]):
 state['buttons']=buttons
 before=namespace['inspect'](info)
 request={'targetId':'codex-ui:fixture','dispatchId':'11111111-1111-1111-1111-111111111111','prompt':'MUST NOT BE SENT','expected':{'identity':before['identity'],'fingerprint':before['fingerprint']}}
 try:namespace['send'](request)
 except RuntimeError as error:assert 'No prompt was typed' in str(error)
 else:raise AssertionError('A real draft must block the native send')
 assert not request.get('_inputStarted')
assert effects['typed']==0 and effects['invoked']==0 and effects['activated']==0
print(json.dumps({'ok':True,'effects':effects}))
`);assert.equal(result.ok,true);assert.equal(result.effects.activated,0);
});

test('the real Python pipe preserves Unicode stdin and split UTF-8 stdout and stderr without changing receipt hashes',async t=>{
 const folder=await mkdtemp(path.join(tmpdir(),'vanta-codex-unicode-'));t.after(async()=>{assert.equal(path.dirname(path.resolve(folder)),path.resolve(tmpdir()));assert.match(path.basename(folder),/^vanta-codex-unicode-[a-z0-9]+$/i);await rm(folder,{recursive:true,force:true,maxRetries:5,retryDelay:100});});const workerPath=path.join(folder,'fake-worker.py');
 await writeFile(workerPath,String.raw`import hashlib, json, os, sys, time
from pathlib import Path
assert os.environ.get('PYTHONIOENCODING')=='utf-8'
assert os.environ.get('PYTHONUTF8')=='1'
assert sys.stdin.encoding.lower().replace('-','')=='utf8'
request=json.loads(sys.stdin.read())
with Path(__file__).with_name('calls.jsonl').open('a',encoding='utf-8') as log:log.write(json.dumps(request,ensure_ascii=False)+'\n')
def digest(text):return hashlib.sha256(text.encode('utf-8')).hexdigest()
def split_write(stream,text):
 data=text.encode('utf-8');split=data.index('漢'.encode('utf-8'))+1
 stream.buffer.write(data[:split]);stream.buffer.flush();time.sleep(.15);stream.buffer.write(data[split:]);stream.buffer.flush()
target='codex-ui:unicode-fixture';title='漢字 — São Paulo 🚀'
transcript='You said: 日本語とcafé\nChatGPT said: Pronto ✅'
before={'targetId':target,'identity':target,'chatTitle':title,'phase':'idle','transcript':transcript,'latestAssistant':'Pronto ✅','latestUser':'日本語とcafé','fingerprint':digest(transcript),'assistantFingerprint':digest('Pronto ✅'),'draft':'','sendAvailable':True,'hasQuestion':False,'observationId':digest('idle')}
if request.get('targetId')=='codex-ui:unicode-error':
 split_write(sys.stderr,'漢字 — conexão interrompida 🚀');sys.exit(2)
if request['action']=='discover':result={'available':True,'targets':[{'id':target,'title':title}]}
elif request['action']=='observe':result=before
elif request['action']=='send':
 prompt=request['prompt'];assert prompt=='Corrigir 漢字, café e 🚀\nPreservar São Paulo.'
 text='[Vanta task: '+request['dispatchId']+']\n\n'+prompt.strip()
 after={**before,'phase':'running','sendAvailable':False,'latestUser':text,'transcript':transcript+'\nYou said: '+text,'fingerprint':digest(transcript+text)}
 result={'acknowledged':True,'dispatchId':request['dispatchId'],'identity':target,'receiptId':digest(text),'userMessageFingerprint':digest(text),'promptFingerprint':digest(text),'observation':after}
else:raise AssertionError('Unexpected operation')
split_write(sys.stdout,json.dumps({'ok':True,'result':result},ensure_ascii=False))
`,'utf8');
 const driver=createCodexDesktopDriver({workerPath}),id='codex-ui:unicode-fixture',title='漢字 — São Paulo 🚀',prompt='Corrigir 漢字, café e 🚀\nPreservar São Paulo.',dispatchId=randomUUID();const discovery=await driver.status();assert.equal(discovery.targets[0].title,title);const before=await driver.observe({targetId:id});assert.equal(before.chatTitle,title);assert.equal(before.latestUser,'日本語とcafé');const receipt=await driver.send({targetId:id,expectedObservation:before,prompt,dispatchId}),submitted='[Vanta task: '+dispatchId+']\n\n'+prompt;assert.equal(receipt.observation.chatTitle,title);assert.equal(receipt.observation.latestUser,submitted);assert.equal(receipt.userMessageFingerprint,hash(submitted));assert.equal(receipt.promptFingerprint,hash(submitted));assert.doesNotMatch(JSON.stringify(receipt),/\uFFFD/);
 await assert.rejects(driver.observe({targetId:'codex-ui:unicode-error'}),error=>error.message.includes('漢字 — conexão interrompida 🚀')&&!error.message.includes('\uFFFD'));const calls=(await readFile(path.join(folder,'calls.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert.deepEqual(calls.map(call=>call.action),['discover','observe','observe','send','observe']);assert.equal(calls.find(call=>call.action==='send').prompt,prompt);
});

test('native send moves from the empty voice control to Send and verifies Unicode CRLF without erasing draft changes',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
original_ui=FakeUI
state['buttons']=[{'name':'Start voice chat','enabled':True}]
state['submitted']=None
state['extra']=''
events=[]
class SendingUI(original_ui):
 def elements(self,element,semantic=False):
  result=super().elements(element,semantic=semantic)
  if element=='conversation' and state['submitted'] is not None:
   result=[item for item in result if item['index']>=100]+[node(50020,'You said:',0),node(50020,'Implement the project.',1),node(50020,'ChatGPT said:',2),node(50020,'The previous task finished.',3),node(50020,'You said:',4),node(50020,state['submitted'],5)]
  return result
 def set_value(self,element,value):
  assert element=='composer';effects['typed']+=1;events.append('set_value')
  state['raw']=value.replace('\r\n','\n')+state['extra'];state['children']=[state['raw']];state['buttons']=[{'name':'Send','enabled':True}]
 def invoke(self,element):
  assert element=='Send';effects['invoked']+=1;events.append('invoke')
  state['submitted']=state['raw'];state['raw']='Work with Codex\n';state['children']=['Work with Codex','\n'];state['buttons']=[{'name':'Stop','enabled':True}]
def activate(*args):effects['activated']+=1;events.append('activate')
namespace['UI']=SendingUI
namespace['desktop'].activate_window=activate
prompt='Corrigir 漢字 e São Paulo 🚀\r\nPreservar as funções existentes.'
dispatch='11111111-1111-1111-1111-111111111111'
def request():
 before=namespace['inspect'](info)
 return {'targetId':'codex-ui:fixture','dispatchId':dispatch,'prompt':prompt,'expected':{'identity':before['identity'],'fingerprint':before['fingerprint']}}
receipt=namespace['send'](request())
submitted='[Vanta task: '+dispatch+']\n\n'+prompt
assert receipt['acknowledged'] is True
assert receipt['observation']['latestUser']==submitted.replace('\r\n','\n')
assert receipt['promptFingerprint']==namespace['digest'](submitted)
assert receipt['userMessageFingerprint']==namespace['digest'](submitted.replace('\r\n','\n'))
assert receipt['observation']['draft']=='' and receipt['observation']['phase']=='running'
assert events==['activate','set_value','invoke']
for extra in ('\nUser added: leave this draft alone.','\n'):
 state.update({'raw':'Work with Codex\n','children':['Work with Codex','\n'],'buttons':[{'name':'Send','enabled':False}],'submitted':None,'extra':extra})
 before_invokes=effects['invoked'];current=request()
 try:namespace['send'](current)
 except RuntimeError as error:assert 'typed draft' in str(error)
 else:raise AssertionError('Unexpected user draft content must block Invoke')
 assert current['_inputStarted'] is True
 assert effects['invoked']==before_invokes
 assert state['raw']==submitted.replace('\r\n','\n')+extra
assert effects['typed']==3 and effects['invoked']==1 and effects['activated']==3
print(json.dumps({'ok':True,'effects':effects}))
`);assert.equal(result.ok,true);assert.equal(result.effects.invoked,1);
});

test('native queue send preserves exact multiline Unicode outer whitespace and rejects malformed flags without input',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
original_ui=FakeUI
state['submitted']=None
typed=[]
class SendingUI(original_ui):
 def elements(self,element,semantic=False):
  result=super().elements(element,semantic=semantic)
  if element=='conversation' and state['submitted'] is not None:
   result=[item for item in result if item['index']>=100]+[node(50020,'You said:',0),node(50020,'Original task',1),node(50020,'ChatGPT said:',2),node(50020,'Previous result',3),node(50020,'You said:',4),node(50020,state['submitted'],5)]
  return result
 def set_value(self,element,value):
  assert element=='composer';effects['typed']+=1;typed.append(value)
  state['raw']=value;state['children']=[value];state['buttons']=[{'name':'Send','enabled':True}]
 def invoke(self,element):
  assert element=='Send';effects['invoked']+=1
  state['submitted']=state['raw'];state['raw']='Work with Codex\n';state['children']=['Work with Codex','\n'];state['buttons']=[{'name':'Stop','enabled':True}]
namespace['UI']=SendingUI
namespace['desktop'].activate_window=lambda *_:effects.__setitem__('activated',effects['activated']+1)
prompt=' \t\nCorrigir 漢字, café e 🚀\r\n  Keep indentation.\n\t '
dispatch='11111111-1111-1111-1111-111111111111'
def reset():state.update({'raw':'Work with Codex\n','children':['Work with Codex','\n'],'buttons':[{'name':'Send','enabled':False}],'submitted':None})
def request(flag):
 before=namespace['inspect'](info)
 return {'targetId':'codex-ui:fixture','dispatchId':dispatch,'prompt':prompt,'preservePrompt':flag,'expected':{'identity':before['identity'],'fingerprint':before['fingerprint']}}
for flag in (True,False):
 reset();value=namespace['send'](request(flag));text='[Vanta task: '+dispatch+']\n\n'+(prompt if flag else prompt.strip())
 assert typed[-1]==text
 assert value['observation']['latestUser']==text
 assert value['promptFingerprint']==namespace['digest'](text)
 assert value['userMessageFingerprint']==namespace['digest'](text)
 assert value['acknowledged'] is True
for flag in (None,'true',1,0,{},[]):
 reset();before=dict(effects);current=request(flag)
 try:namespace['send'](current)
 except RuntimeError as error:assert 'boolean' in str(error)
 else:raise AssertionError('Malformed preservePrompt flag was accepted')
 assert '_inputStarted' not in current
 assert effects['typed']==before['typed'] and effects['invoked']==before['invoked'] and effects['activated']==before['activated']
assert effects['typed']==2 and effects['invoked']==2
print(json.dumps({'ok':True,'effects':effects}))
`);assert.equal(result.ok,true);assert.equal(result.effects.invoked,2);
});

test('native empty voice-button composer is ready while disabled, duplicate, draft and approval states cannot send',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
state['buttons']=[{'name':'Start voice chat','enabled':True}]
ready=namespace['inspect'](info)
assert ready['phase']=='idle' and ready['draft']=='' and ready['sendAvailable'] is True
assert namespace['discover']()['targets'][0]['draftPresent'] is False
for buttons in ([{'name':'Start voice chat','enabled':False}],[{'name':'Start voice chat','enabled':True},{'name':'Start voice chat','enabled':True}],[{'name':'Start voice chat','enabled':True},{'name':'Steer','enabled':True}],[{'name':'Start voice chat','enabled':True},{'name':'Send','enabled':True}]):
 state['buttons']=buttons
 actual=namespace['inspect'](info)
 assert actual['draft']=='Work with Codex\n' and actual['sendAvailable'] is False
state['buttons']=[{'name':'Start voice chat','enabled':True}]
state['raw']='User has typed a genuine draft';state['children']=[state['raw']]
actual=namespace['inspect'](info)
assert actual['draft']==state['raw'] and actual['sendAvailable'] is False
state['raw']='Work with Codex\n';state['children']=['Work with Codex','\n']
state['buttons'].append({'name':'Allow once','enabled':True})
approval=namespace['inspect'](info)
assert approval['phase']=='needs_input' and approval['hasQuestion'] is True and approval['sendAvailable'] is False
assert effects['typed']==0 and effects['invoked']==0 and effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native assistant attribution distinguishes identical replies from an old reply after a newer user message',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
messages=[('You said:','First task'),('ChatGPT said:','Done')]
original_ui=FakeUI
class AttributedUI(original_ui):
 def elements(self,element,semantic=False):
  result=super().elements(element,semantic=semantic)
  if element=='conversation':
   texts=[]
   for role,content in messages:texts.extend([role,content])
   return [node(50020,text,index) for index,text in enumerate(texts)]+[item for item in result if item['index']>=100]
  return result
namespace['UI']=AttributedUI
first=namespace['inspect'](info)
assert first['latestAssistant']=='Done'
assert first['assistantReplyToFingerprint']==namespace['digest']('First task')
messages.append(('You said:','Second task 漢字'))
pending=namespace['inspect'](info)
assert pending['latestUser']=='Second task 漢字' and pending['latestAssistant']=='Done'
assert pending['assistantReplyToFingerprint']==first['assistantReplyToFingerprint']
messages.append(('ChatGPT said:','Done'))
second=namespace['inspect'](info)
assert second['latestAssistant']=='Done' and second['assistantFingerprint']==first['assistantFingerprint']
assert second['assistantReplyToFingerprint']==namespace['digest']('Second task 漢字')
assert second['assistantReplyToFingerprint']!=first['assistantReplyToFingerprint']
messages[:]=[('You said:','A task with no assistant reply yet')]
empty=namespace['inspect'](info)
assert empty['latestAssistant']=='' and empty['assistantReplyToFingerprint']==''
assert effects['typed']==0 and effects['invoked']==0 and effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native stale snapshot recovery is bounded to read-only rebuilds and preserves non-stale failures',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
original_ui=FakeUI
faults=[];created=[];sleeps=[]
class StaleUI(original_ui):
 def __init__(self,hwnd):super().__init__(hwnd);created.append(self)
 def elements(self,element,semantic=False):
  if element=='root' and faults:raise RuntimeError(faults.pop(0))
  return super().elements(element,semantic=semantic)
namespace['UI']=StaleUI
namespace['time']=SimpleNamespace(time=time.time,monotonic=time.monotonic,sleep=lambda delay:sleeps.append(delay))
stale='UI Automation failed: HRESULT 0x80040201'
faults[:]=[stale,stale]
value=namespace['inspect'](info)
assert len(created)==3 and effects['closed']==3
assert [item['attempt'] for item in value['inspectionRetries']]==[1,2]
assert all(item['error']==stale for item in value['inspectionRetries'])
assert len(sleeps)==2
created.clear();sleeps.clear();effects['closed']=0;faults[:]=[stale,stale]
retained=namespace['inspect'](info,retain=True)
assert len(created)==3 and effects['closed']==2
assert len(retained[0]['inspectionRetries'])==2
retained[1].close();assert effects['closed']==3
for errors,attempts in (([stale]*5,4),(['UI Automation failed: HRESULT 0x80070005'],1),(['Another Codex conversation is selected.'],1)):
 created.clear();sleeps.clear();effects['closed']=0;faults[:]=errors
 try:namespace['inspect'](info)
 except RuntimeError as error:assert str(error)==errors[0]
 else:raise AssertionError('Exhausted or non-stale inspection failure must remain a failure')
 assert len(created)==attempts and effects['closed']==attempts
 assert len(sleeps)==attempts-1
assert effects['typed']==0 and effects['invoked']==0 and effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native dispatch attribution survives Thinking-to-timestamp metadata while distinct or quoted markers stay separate',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
dispatch='11111111-1111-1111-1111-111111111111'
marker='[Vanta task: '+dispatch+']'
raw=marker+'\n\n1\nThinking';completed=marker+'\n\n1\n2:37'
expected=namespace['digest']('vanta-dispatch:'+dispatch)
assert namespace['message_key'](raw)==expected and namespace['message_key'](completed)==expected
assert namespace['digest'](raw)!=namespace['digest'](completed)
other=raw.replace(dispatch,'22222222-2222-2222-2222-222222222222')
assert namespace['message_key'](other)!=expected
for untrusted in ('Quoted: '+raw,'[Vanta task: invalid]\n1',marker+'suffix\n1'):
 assert namespace['message_key'](untrusted)==namespace['digest'](untrusted)
assert namespace['message_key']('')==''
original_ui=FakeUI
class MetadataUI(original_ui):
 def elements(self,element,semantic=False):
  result=super().elements(element,semantic=semantic)
  if element=='conversation':return [node(50020,'You said:',0),node(50020,state['message'],1),node(50020,'ChatGPT said:',2),node(50020,'ACK1',3)]+[item for item in result if item['index']>=100]
  return result
namespace['UI']=MetadataUI
for message in (raw,completed):
 state['message']=message;value=namespace['inspect'](info)
 assert value['latestUser']==message and value['latestUserMessageKeyFingerprint']==expected
 assert value['assistantReplyToFingerprint']==expected
assert effects['typed']==0 and effects['invoked']==0 and effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native element identity excludes status descendants without deleting identical actual assistant text',()=>{
 const result=nativeFixture(String.raw`
NativeUI=namespace['UI']
label='Response complete: ACK 1'
class ElementFixture(NativeUI):
 def __init__(self,announcement=True,stale=False):
  self.root='root';self.client='client';self.condition=None;self.status_announcements=[];self.comparisons=[];self.stale=stale
  self.nodes={'status':(50017,''),'live-a':(50020,label),'live-b':(50020,label),'role':(50020,'ChatGPT said:'),'body':(50020,label)}
  self.arrays={'root':['status','live-a','role','body'] if announcement else ['role','body'],'status':['live-b']}
 def pointer(self,pointer,slot,types,*args):
  if slot==6:return ('array',pointer)
  if slot==4:return self.arrays[pointer[1]][args[0]]
  raise AssertionError('Unexpected fixture pointer call')
 def scalar(self,pointer,slot,kind=None):
  if slot==3:return len(self.arrays[pointer[1]])
  if slot==21:return self.nodes[pointer][0]
  if slot==28:return True
  raise AssertionError('Unexpected fixture scalar call')
 def text(self,pointer,slot):assert slot==23;return self.nodes[pointer][1]
 def call(self,pointer,slot,types,first,second,out):
  assert pointer=='client' and slot==3
  self.comparisons.append((first,second))
  if self.stale:raise RuntimeError('UI Automation failed: HRESULT 0x80040201')
  canonical=lambda item:'live-status-text' if item in ('live-a','live-b') else item
  ctypes.cast(out,ctypes.POINTER(wintypes.BOOL))[0]=canonical(first)==canonical(second)
plain=ElementFixture(True)
assert [item['name'] for item in plain.elements('root')]==[label,'ChatGPT said:',label]
assert plain.comparisons==[] and plain.status_announcements==[]
shown=ElementFixture(True);hidden=ElementFixture(False)
shown_text=[item['name'] for item in shown.elements('root',semantic=True)];hidden_text=[item['name'] for item in hidden.elements('root',semantic=True)]
assert shown_text==hidden_text==['ChatGPT said:',label]
assert shown.status_announcements==[label] and hidden.status_announcements==[]
assert ('live-a','live-b') in shown.comparisons
assert ('body','live-b') in shown.comparisons
try:ElementFixture(True,True).elements('root',semantic=True)
except RuntimeError as error:assert 'HRESULT 0x80040201' in str(error)
else:raise AssertionError('Stale CompareElements failure must never silently classify a text node')
attempts=[];sleeps=[]
def inspect_once(*args):
 ui=ElementFixture(True,len(attempts)<2);attempts.append(ui)
 return {'transcript':'\n'.join(item['name'] for item in ui.elements('root',semantic=True)),'uiAnnouncements':ui.status_announcements}
namespace['inspect_once']=inspect_once
namespace['time']=SimpleNamespace(sleep=lambda delay:sleeps.append(delay))
recovered=namespace['inspect']({})
assert len(attempts)==3 and len(sleeps)==2 and len(recovered['inspectionRetries'])==2
assert recovered['transcript']=='ChatGPT said:\n'+label and recovered['uiAnnouncements']==[label]
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native receipt polling recovers only stale reads within its deadline and never repeats input',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
original_ui=FakeUI
class ReceiptUI(original_ui):
 def elements(self,element,semantic=False):
  result=super().elements(element,semantic=semantic)
  if element=='conversation' and state.get('submitted'):
   return [node(50020,'You said:',0),node(50020,state['submitted'],1),node(50020,'ChatGPT said:',2),node(50020,'ACK 1',3)]+[item for item in result if item['index']>=100]
  return result
 def set_value(self,element,value):
  assert element=='composer';effects['typed']+=1
  state['raw']=value;state['children']=[value];state['buttons']=[{'name':'Send','enabled':True}]
 def invoke(self,element):
  assert element=='Send';effects['invoked']+=1
  state['submitted']=state['raw'];state['raw']='Work with Codex\n';state['children']=['Work with Codex','\n'];state['buttons']=[{'name':'Start voice chat','enabled':True}]
namespace['UI']=ReceiptUI
def activate(*args):effects['activated']+=1
namespace['desktop'].activate_window=activate
stale='Windows UI Automation returned HRESULT 0x80040201.'
results=[]
for mode in ('recover','exhaust','identity_error'):
 state.update({'raw':'Work with Codex\n','children':['Work with Codex','\n'],'buttons':[{'name':'Start voice chat','enabled':True}],'submitted':None})
 for key in effects:effects[key]=0
 clock=[0.0];reads=[];sleeps=[]
 def sleep(delay):clock[0]+=delay;sleeps.append(delay)
 namespace['time']=SimpleNamespace(time=lambda:clock[0],monotonic=lambda:clock[0],sleep=sleep)
 def observe(target):
  reads.append(target)
  if mode=='identity_error':raise RuntimeError('Another Codex conversation is selected.')
  if mode=='exhaust' or len(reads)<=2:raise RuntimeError(stale)
  return namespace['inspect'](info)
 namespace['observe']=observe
 before=namespace['inspect'](info)
 request={'targetId':'codex-ui:fixture','dispatchId':'11111111-1111-1111-1111-111111111111','prompt':'1','expected':{'identity':before['identity'],'fingerprint':before['fingerprint']}}
 if mode=='recover':
  receipt=namespace['send'](request)
  assert receipt['acknowledged'] is True and len(reads)==3
  assert [item['error'] for item in receipt['receiptVerificationRetries']]==[stale,stale]
  assert len(sleeps)==2 and clock[0]<12
 else:
  try:namespace['send'](request)
  except RuntimeError as error:
   if mode=='exhaust':assert 'not verified' in str(error) and 'Last read error' in str(error) and clock[0]>=12 and clock[0]<12.36
   else:assert str(error)=='Another Codex conversation is selected.' and len(reads)==1 and not sleeps
  else:raise AssertionError('Unverified receipt must remain an explicit failure')
 assert effects['typed']==1 and effects['invoked']==1 and effects['activated']==1
 assert request['_inputStarted'] is True and state['submitted'].endswith('\n\n1')
 results.append({'mode':mode,'reads':len(reads),'typed':effects['typed'],'invoked':effects['invoked']})
print(json.dumps({'ok':True,'cases':results}))
`);assert.equal(result.ok,true);assert.equal(result.cases.length,3);for(const item of result.cases){assert.equal(item.typed,1);assert.equal(item.invoked,1);}
});

test('native popup classification allows only passive named help dialogs and preserves decision blockers',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
classify=namespace['classify_interruption']
close=node(50000,'Close',1)
notice=classify('Keyboard shortcuts',[node(50020,'Navigation keys',0),close],scope='42')
assert notice['kind']=='informational' and notice['recovery']=='dismiss'
assert classify('Keyboard shortcuts',[node(50020,'Navigation keys',0),close],scope='43')['id']!=notice['id']
for title,rows,source in (
 ('Confirm changes',[close],'uia-dialog'),
 ('Keyboard shortcuts',[close,node(50000,'Continue',2)],'uia-dialog'),
 ('Keyboard shortcuts',[node(50000,'Close',0,enabled=False)],'uia-dialog'),
 ('Keyboard shortcuts',[close,node(50004,'Name',2)],'uia-dialog'),
 ('Keyboard shortcuts',[close,node(50020,'Allow permission for this command',2)],'uia-dialog'),
 ('Keyboard shortcuts',[node(50000,'OK',0)],'uia-dialog'),
 ('Keyboard shortcuts',[close],'owned-window'),
 ('Keyboard shortcuts',[close,node(50002,'Do not ask again',2)],'uia-dialog')):
 actual=classify(title,rows,source)
 assert actual['recovery']=='wait' and actual['blocking'] is True
assert classify('Request permission',[node(50000,'Allow once',1)])['kind']=='approval'
assert classify('A project choice',[node(50004,'Or write your own response',1)],'conversation-question')['kind']=='question'
state['buttons']=[{'name':'Start voice chat','enabled':True}]
state['popup']=True
base=FakeUI
class ModalUI(base):
 def dialogs(self):return [{'ptr':'popup','title':'Confirm changes','source':'uia-dialog'}] if state['popup'] else []
 def elements(self,element,semantic=False):
  if element=='popup':return [node(50020,'Keep current changes?',0),node(50000,'Yes',1),node(50000,'No',2)]
  return super().elements(element,semantic=semantic)
namespace['UI']=ModalUI
blocked=namespace['inspect'](info)
assert blocked['phase']=='needs_input' and blocked['interruption']['kind']=='unknown_dialog'
assert blocked['chatIdentityVerified'] is True and blocked['sendAvailable'] is False
assert blocked['interruption']['text']=='Keep current changes?'
assert [item['name'] for item in blocked['interruption']['controls']]==['Yes','No']
assert namespace['discover']()['targets'][0]['interruption']==blocked['interruption']
state['popup']=False
assert namespace['inspect'](info)['phase']=='idle'
assert effects['typed']==effects['invoked']==effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native obscured dialog reports unverified identity without inventing a completed conversation',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
base=FakeUI
class HiddenUI(base):
 def dialogs(self):return [{'ptr':'popup','title':'Question','source':'uia-dialog'}]
 def elements(self,element,semantic=False):
  if element=='root':return [node(50032,'Question',0,'popup')]
  if element=='popup':return [node(50020,'Select an option',0),node(50000,'OK',1)]
  raise AssertionError('An obscured composer must not be read')
namespace['UI']=HiddenUI
actual=namespace['observe']('codex-ui:fixture')
assert actual['chatIdentityVerified'] is False and actual['phase']=='needs_input'
assert actual['latestAssistant']==actual['transcript']==actual['draft']==''
assert actual['sendAvailable'] is False and actual['interruption']['recovery']=='wait'
assert effects['typed']==effects['invoked']==effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native notice dismissal verifies exact dialog and single action while changes and uncertain outcomes never replay',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
base=FakeUI
clock=[0.0]
namespace['time']=SimpleNamespace(time=lambda:clock[0],monotonic=lambda:clock[0],sleep=lambda delay:clock.__setitem__(0,clock[0]+delay))
class NoticeUI(base):
 def dialogs(self):return [{'ptr':'popup','title':state['popupTitle'],'source':'uia-dialog'}] if state['popup'] else []
 def elements(self,element,semantic=False):
  if element=='popup':return [node(50020,state['body'],0),node(50000,'Close',1,'notice-close')]
  return super().elements(element,semantic=semantic)
 def scalar(self,element,slot,kind=None):assert element=='notice-close' and slot==38;return False
 def invoke(self,element):
  assert element=='notice-close';effects['invoked']+=1
  if state['outcome']=='closes':state['popup']=False
  elif state['outcome']=='error':raise RuntimeError('Input receipt unknown')
def activate(*args):
 effects['activated']+=1
 if state['changeOnActivation']:state['body']='Permission to delete existing data'
namespace['UI']=NoticeUI
namespace['desktop'].activate_window=activate
for mode in ('success','changed','still_open','invoke_error'):
 for key in effects:effects[key]=0
 clock[0]=0
 state.update({'raw':'Work with Codex\n','children':['Work with Codex','\n'],'buttons':[{'name':'Start voice chat','enabled':True}],'popup':True,'popupTitle':'Keyboard shortcuts','body':'Navigation keys','outcome':'closes' if mode=='success' else 'error' if mode=='invoke_error' else 'stays','changeOnActivation':mode=='changed'})
 before=namespace['observe']('codex-ui:fixture')
 assert before['chatIdentityVerified'] is True and before['hasQuestion'] is False and before['phase']=='needs_input'
 request={'targetId':'codex-ui:fixture','expected':{'identity':'codex-ui:fixture','interruptionId':before['interruption']['id']}}
 if mode=='success':
  receipt=namespace['dismiss_notice'](request)
  assert receipt['completed'] and receipt['action']=='dismiss_notice'
  assert receipt['interruptionId']==before['interruption']['id']
  assert receipt['observation']['interruption'] is None and receipt['observation']['phase']=='idle'
 else:
  try:namespace['dismiss_notice'](request)
  except RuntimeError as error:
   if mode=='changed':assert 'changed' in str(error)
   if mode=='still_open':assert 'not verified' in str(error)
  else:raise AssertionError('Changed or unverified popup must not be reported as recovered')
 assert effects['typed']==0 and effects['invoked']==(0 if mode=='changed' else 1)
 assert bool(request.get('_inputStarted'))==(mode!='changed')
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native owned popup selection excludes unrelated Codex windows and other processes',()=>{
 const result=nativeFixture(String.raw`
owners={101:42,102:101,103:0,104:42,105:105}
def get_window(hwnd,kind):assert kind==4;return owners.get(hwnd.value,0)
info={'windowId':42,'pid':7,'processStartedAt':'same'}
windows=[{**info,'windowId':number,'pid':8 if number==104 else 7,'minimized':False} for number in (42,101,102,103,104,105)]
namespace['desktop']=SimpleNamespace(user32=SimpleNamespace(GetWindow=get_window),list_windows=lambda:{'windows':windows})
assert [window['windowId'] for window in namespace['owned_dialogs'](info)]==[101,102]
assert ctypes.sizeof(namespace['variant_type']())==(24 if ctypes.sizeof(ctypes.c_void_p)==8 else 16)
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native empty paragraph requires matching children and proven empty controls before treating the composer as idle',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
for newline in ('\n','\r\n'):
 state.update({'raw':newline,'children':[newline],'buttons':[{'name':'Start voice chat','enabled':True}]})
 actual=namespace['inspect'](info)
 assert actual['draft']=='' and actual['phase']=='idle' and actual['sendAvailable']
 state['buttons']=[{'name':'Stop','enabled':True}]
 assert namespace['inspect'](info)['phase']=='running'
 for buttons in ([{'name':'Send','enabled':True}],[{'name':'Steer','enabled':True}],[],[{'name':'Start voice chat','enabled':False}]):
  state['buttons']=buttons
  assert namespace['inspect'](info)['draft']==newline
state['buttons']=[{'name':'Start voice chat','enabled':True}]
for raw,children in (('\n\n',['\n\n']),(' ',[' ']),('\n',['\n','real draft']),('\nreal text',['\n','real text'])):
 state.update({'raw':raw,'children':children})
 assert namespace['inspect'](info)['draft']==raw
assert effects['typed']==effects['invoked']==effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

const refreshFixture=String.raw`
target='codex-ui:fixture'
state={'foreground':100,'tick':10,'idleMs':5000,'minimized':False,'afterPhase':'idle','mode':'normal','observeCalls':0}
calls=[]
before={'identity':target,'targetId':target,'observationId':'a'*64,'chatIdentityVerified':True,'phase':'running','draft':'','hasQuestion':False,'interruption':None}
def window_info(hwnd):
 return {'windowId':hwnd,'pid':7 if hwnd==42 else 8,'processStartedAt':'changed' if state['mode']=='previous_reused' and state['observeCalls']>1 and hwnd==100 else str(hwnd),'minimized':state['minimized'] if hwnd==42 else False}
def verify(current,expected):
 for key in ('windowId','pid','processStartedAt'):assert current[key]==expected[key], 'Window identity changed'
def observe(value):
 assert value==target
 state['observeCalls']+=1
 if state['observeCalls']>1:
  if state['mode']=='target_changed':raise RuntimeError('Another Codex conversation is selected.')
  if state['mode']=='user_switch':state['foreground']=999;state['tick']=11
  if state['mode']=='user_input':state['tick']=11
  return {**before,'phase':state['afterPhase'],'observationId':'b'*64}
 return dict(before)
def activate(hwnd):calls.append(hwnd);state['foreground']=hwnd
namespace.update({'decode_target':lambda value:{'windowId':42,'pid':7,'processStartedAt':'42','chatTitle':'Verified chat'},'observe':observe,'input_activity':lambda:{'tick':state['tick'],'idleMs':state['idleMs']},'require_unlocked_desktop':lambda:None,'time':SimpleNamespace(sleep=lambda delay:None),'desktop':SimpleNamespace(window_info=window_info,verify_expected=verify,foreground_id=lambda:state['foreground'],activate_window=activate)})
request={'targetId':target,'expected':{'identity':target,'observationId':'a'*64}}
`;

test('native stale view refresh verifies the same chat and restores focus without assuming completion',()=>{
 const result=nativeFixture(refreshFixture+String.raw`
for phase in ('idle','running','needs_input'):
 state.update({'foreground':100,'observeCalls':0,'afterPhase':phase});calls.clear()
 actual=namespace['refresh_observation'](dict(request))
 assert actual['completed'] and actual['refreshed'] and actual['action']=='refresh_observation'
 assert actual['observation']['phase']==phase and actual['identity']==target
 assert calls==[42,100] and actual['focusRestored'] is True
 assert '_inputStarted' not in request
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native stale view refresh defers active input changed observations and obstructed or minimized chats',()=>{
 const result=nativeFixture(refreshFixture+String.raw`
original=dict(before)
for mode in ('active_input','minimized','already_foreground','no_foreground','changed_observation','draft','question','interruption','idle','unverified'):
 before.clear();before.update(original);state.update({'foreground':100,'observeCalls':0,'idleMs':5000,'minimized':False});calls.clear()
 if mode=='active_input':state['idleMs']=50
 if mode=='minimized':state['minimized']=True
 if mode=='already_foreground':state['foreground']=42
 if mode=='no_foreground':state['foreground']=0
 if mode=='changed_observation':before['observationId']='c'*64
 if mode=='draft':before['draft']='Keep my draft'
 if mode=='question':before['hasQuestion']=True
 if mode=='interruption':before['interruption']={'blocking':True}
 if mode=='idle':before['phase']='idle'
 if mode=='unverified':before['chatIdentityVerified']=False
 actual=namespace['refresh_observation'](dict(request))
 assert actual['refreshed'] is False and actual['reason'] and not calls, mode
 assert actual['observation']==before
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native stale view refresh preserves new user focus and rejects changed chat identity',()=>{
 const result=nativeFixture(refreshFixture+String.raw`
for mode in ('user_switch','user_input','previous_reused','target_changed'):
 state.update({'foreground':100,'observeCalls':0,'tick':10,'mode':mode});calls.clear()
 if mode=='target_changed':
  try:namespace['refresh_observation'](dict(request))
  except RuntimeError as error:assert 'Another Codex conversation' in str(error)
  else:raise AssertionError('Changed selected chat must remain an error')
  assert calls==[42,100] and state['foreground']==100
 else:
  actual=namespace['refresh_observation'](dict(request))
  assert actual['refreshed'] and actual['focusRestored'] is False and calls==[42]
  assert state['foreground']==(999 if mode=='user_switch' else 42)
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});

test('native UIA observation accepts window geometry changes while rejecting process and window replacement',()=>{
 const result=nativeFixture(inspectionFixture+String.raw`
info.update({'className':'Chrome_WidgetWin_1','bounds':{'left':0,'top':0,'width':1000,'height':800}})
changed={**info,'bounds':{'left':20,'top':10,'width':1200,'height':900}}
namespace['desktop'].window_info=lambda hwnd:dict(changed)
actual=namespace['inspect'](info)
assert actual['phase']=='idle' and actual['identity']=='codex-ui:fixture'
for key,value in (('windowId',43),('pid',9),('processStartedAt','reused'),('className','AnotherWindow'),('minimized',True)):
 invalid={**changed,key:value}
 namespace['desktop'].window_info=lambda hwnd:dict(invalid)
 try:namespace['inspect'](info)
 except RuntimeError as error:assert 'window identity changed' in str(error) or 'window class changed' in str(error) or 'window is minimized' in str(error)
 else:raise AssertionError('Replacement identity was accepted: '+key)
assert effects['typed']==effects['invoked']==effects['activated']==0
print(json.dumps({'ok':True}))
`);assert.equal(result.ok,true);
});
