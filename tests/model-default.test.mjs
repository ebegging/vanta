import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, readdir, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const source = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const {createModelDefault, configuredLocalDefault, isLocalDefaultCandidate} = await import(pathToFileURL(path.join(source, 'tools/model-default.mjs')));
const OLD = 'qwen3:14b', NEW = 'qwen4:35b-a3b-q4_K_M', FLASH = 'qwen3.8-flash-next:125b-a6b-q4_K_M';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const tags = () => [{name:OLD,capabilities:['completion','thinking']},{name:NEW},{name:FLASH,capabilities:['completion','thinking']},{name:'nomic-embed-text:latest',capabilities:['embedding']}];

async function removeHome(home) {
  assert.equal(path.dirname(path.resolve(home)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(home).startsWith('vanta-model-default-'));
  await rm(home, {recursive:true, force:true});
}

async function temporaryHome(t, cleanup = true) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'vanta-model-default-'));
  if (cleanup) t.after(() => removeHome(home));
  return home;
}

test('saved defaults validate exact installed local chat models without inference', async t => {
  const home = await temporaryHome(t), inventory = tags(), metadataCalls = [];
  inventory.push({name:'remote:cloud',capabilities:['completion']},{name:'remote-alias',remote_model:'remote',capabilities:['completion']},{name:'studio-model',provider:'lmstudio',capabilities:['completion']},{name:'strata-model',provider:'strata',capabilities:['completion']},{name:'vectors:latest'},{name:'unknown:latest'});
  const service = await createModelDefault({home,listModels:async () => ({models:inventory}),showModel:async model => {
    metadataCalls.push(model);
    return model === NEW ? {capabilities:['completion','thinking']} : model === 'vectors:latest' ? {capabilities:['embedding']} : {};
  }});
  for (const value of [undefined,null,42,{},' qwen3:14b','qwen3:14b\n','missing:latest','remote:cloud','remote-alias','studio-model','strata-model','nomic-embed-text:latest','vectors:latest']) {
    await assert.rejects(service.set(value), error => error.status === 400, String(value));
  }
  await assert.rejects(service.set('unknown:latest'), error => error.status === 503);
  assert.equal(service.configuredModel, '');
  assert.deepEqual(await service.set(NEW), {configuredDefaultModel:NEW});
  assert.ok(metadataCalls.includes(NEW));
  assert.equal(service.select(inventory), NEW);
  assert.deepEqual(JSON.parse(await readFile(path.join(home,'data/model-default.json'),'utf8')), {schema:1,model:NEW});
  assert.deepEqual(await readdir(path.join(home,'data')), ['model-default.json']);
});

test('defaults survive restart, preserve missing or offline selections, and can clear offline', async t => {
  const home = await temporaryHome(t), input = {home,listModels:async () => tags(),showModel:async () => ({capabilities:['completion']})};
  const service = await createModelDefault(input);
  await service.set(NEW);
  const restored = await createModelDefault({...input,listModels:async () => {throw Error('offline');}});
  assert.equal(restored.configuredModel, NEW);
  assert.equal(restored.select([]), '');
  assert.equal(restored.select([{name:NEW,remote_host:'https://example.invalid'}]), '');
  await assert.rejects(restored.set(OLD), error => error.status === 503);
  assert.equal(restored.configuredModel, NEW);
  await restored.set('');
  assert.equal((await createModelDefault(input)).configuredModel, '');
});

test('serialized compare-and-swap preserves newer defaults and rejects invalid comparisons', async t => {
  const home = await temporaryHome(t), service = await createModelDefault({home,listModels:async () => tags(),showModel:async () => ({capabilities:['completion']})});
  await service.set(OLD, {expectedCurrentModel:null});
  const newer = service.set(NEW, {expectedCurrentModel:OLD});
  const stale = service.set(FLASH, {expectedCurrentModel:OLD});
  const outcomes = await Promise.allSettled([newer, stale]);
  assert.equal(outcomes[0].status, 'fulfilled');
  assert.equal(outcomes[1].reason.status, 409);
  assert.equal(service.configuredModel, NEW);
  await assert.rejects(service.set(FLASH, {expectedCurrentModel:5}), error => error.status === 400);
  assert.equal(JSON.parse(await readFile(path.join(home,'data/model-default.json'),'utf8')).model, NEW);
});

test('corrupt saved settings are preserved and do not prevent normal startup', async t => {
  const home = await temporaryHome(t), warnings = [];
  await mkdir(path.join(home,'data'));
  const filename = path.join(home,'data/model-default.json');
  await writeFile(filename, '{broken');
  const service = await createModelDefault({home,onWarning:message => warnings.push(message)});
  assert.equal(service.configuredModel, '');
  assert.equal(warnings.length, 1);
  assert.equal(await readFile(filename,'utf8'), '{broken');
});

test('only installed local text candidates can resolve a configured default', () => {
  for (const model of [{name:'local:cloud'},{name:'local',remote_host:'https://example.invalid'},{name:'local',provider:'lmstudio'},{name:'local',provider:'strata'},{name:'lmstudio:local'},{name:'strata:local'},{name:'local',capabilities:['embedding']},{name:'nomic-embed-text:latest'},{name:'local',details:{family:'bert'}}]) assert.equal(isLocalDefaultCandidate(model), false, JSON.stringify(model));
  assert.equal(configuredLocalDefault([{name:NEW}], NEW), NEW);
  assert.equal(configuredLocalDefault([{name:NEW}], NEW.toUpperCase()), '');
  assert.equal(configuredLocalDefault([], NEW), '');
});

async function apiFixture(t) {
  const home = await temporaryHome(t, false);
  await mkdir(path.join(home,'projects'));
  let online = true, inventory = tags(), child = null, base = '', log = '', held = null;
  const calls = [], requests = [];
  const mock = http.createServer(async (req,res) => {
    requests.push(req.url);
    res.setHeader('Content-Type','application/json');
    if (!online) {res.statusCode=503;return res.end('{"error":"offline fixture"}');}
    if (req.url === '/api/tags') return res.end(JSON.stringify({models:inventory}));
    if (req.url === '/api/ps') return res.end('{"models":[]}');
    if (req.url === '/api/version') return res.end('{"version":"0.40.25"}');
    let raw='';for await (const chunk of req) raw+=chunk;
    const body=raw?JSON.parse(raw):{};
    if (req.url === '/api/show') return res.end(JSON.stringify({capabilities:['completion','thinking'],model_info:{'general.architecture':'qwen4exp','qwen4exp.context_length':32768}}));
    if (req.url === '/api/chat') {
      calls.push(body);
      if (held) {const gate=held;held=null;gate.started();await gate.wait;}
      res.setHeader('Content-Type','application/x-ndjson');
      return res.end(JSON.stringify({message:{role:'assistant',content:'Fixture response.'},done:true,prompt_eval_count:12,eval_count:3,eval_duration:1000000,total_duration:2000000})+'\n');
    }
    res.statusCode=404;res.end('{}');
  });
  await new Promise(resolve => mock.listen(0,'127.0.0.1',resolve));
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const ended = new Promise(resolve => child.once('exit',resolve));
      child.send({type:'vanta-shutdown'});
      await Promise.race([ended,wait(5000)]);
      if (child.exitCode === null && child.signalCode === null) {child.kill();await ended;}
    }
  }
  t.after(async () => {await stop();mock.closeAllConnections();await new Promise(resolve => mock.close(resolve));await removeHome(home);});
  async function start() {
    const env={...process.env,VANTA_HOME:home,VANTA_SOURCE_ROOT:source,VANTA_PUBLIC_ROOT:path.join(source,'public'),VANTA_NODE_BINARY:process.execPath,PORT:'0',OLLAMA_BASE:'http://127.0.0.1:'+mock.address().port,OPEN_BROWSER:'0',OPENAI_API_KEY:''};
    for (const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_DESKTOP_WORKER','VANTA_OPENAI_TEST_BASE','VANTA_CLOUDFLARE_TEST_BASE']) delete env[key];
    child=spawn(process.execPath,[path.join(source,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
    child.stdout.on('data',chunk => log+=chunk);child.stderr.on('data',chunk => log+=chunk);
    for (let attempt=0;attempt<300;attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) throw Error(log);
      try {
        const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));
        if (instance.pid===child.pid && instance.status==='ready') {base='http://127.0.0.1:'+instance.port;return;}
      } catch {}
      await wait(50);
    }
    throw Error('Model-default fixture did not start. '+log);
  }
  async function api(route,method='GET',body) {
    const response=await fetch(base+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}
    return {status:response.status,data,text};
  }
  await start();
  return {home,api,calls,requests,setOnline:value=>online=value,setInventory:value=>inventory=value,restart:async()=>{await stop();await start();},holdNext:()=>{
    let started,release;const began=new Promise(resolve=>started=resolve),pending=new Promise(resolve=>release=resolve);
    held={started,wait:pending};return {began,release};
  }};
}

test('local-only chat and team APIs reject cloud aliases and allow ordinary local cloud names', {timeout:60000},async t=>{
 const f=await apiFixture(t),local={name:'cloudberry:latest',capabilities:['completion']},remote=[
  {name:'alias-host',remote_host:'https://example.invalid'}, {name:'alias-model',remote_model:'remote'},
  {name:'alias-nested-host',details:{remote_host:'https://example.invalid'}}, {name:'alias-nested-model',details:{remote_model:'remote'}},
  {name:'alias-provider',provider:'ollama-cloud'}, {name:'fixture-cloud'}, {name:'fixture:cloud'}];
 f.setInventory([local,...remote]);
 for(const {name:model} of remote){
  assert.equal((await f.api('/api/models/default','POST',{model})).status,400);
  const team=await f.api('/api/teams','POST',{type:'project',project:'cloud-routing-fixture',objective:'Explain this fixture without tools.',model,cloudMode:'local',run:false,web:false,computer:false});assert.equal(team.status,400,team.text);assert.match(team.text,/Ollama Cloud/);
  const session=(await f.api('/api/sessions','POST',{model})).data.session;
  const reply=await f.api('/api/sessions/'+session.id+'/messages','POST',{content:'Say hello.',model,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{think:false,num_ctx:4096}});
  assert.match(reply.text,/LOCAL_ONLY_CLOUD_MODEL/);assert.equal(f.calls.length,0);
 }
 const session=(await f.api('/api/sessions','POST',{model:local.name})).data.session;
 const reply=await f.api('/api/sessions/'+session.id+'/messages','POST',{content:'Say hello.',model:local.name,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{think:false,num_ctx:4096}});
 assert.equal(reply.status,200,reply.text);assert.equal(f.calls.length,1);assert.equal(f.calls[0].model,local.name);assert.match(reply.text,/Fixture response/);
});

test('model-default API persists selections, preserves active requests and honors Qwen4 thinking', {timeout:90000}, async t => {
  const f=await apiFixture(t);
  assert.deepEqual((await f.api('/api/models/default')).data,{configuredDefaultModel:'',preferredModel:OLD,online:true});
  for (const body of [{},{model:null},{model:'missing:latest'},{model:'nomic-embed-text:latest'}]) assert.equal((await f.api('/api/models/default','POST',body)).status,400);
  assert.equal((await f.api('/api/models/default','POST',{model:NEW,expectedCurrentModel:null})).status,200);
  assert.equal((await f.api('/api/models/default','POST',{model:FLASH,expectedCurrentModel:''})).status,409);
  assert.equal(f.calls.length,0,'Selecting or checking a default must not run inference.');
  assert.ok(f.requests.every(route=>['/api/tags','/api/show'].includes(route)));
  const state=await f.api('/api/status');
  assert.equal(state.data.ollama.configuredDefaultModel,NEW);
  assert.equal(state.data.ollama.preferredModel,NEW);
  const existing=(await f.api('/api/sessions','POST',{model:OLD})).data.session;
  const gate=f.holdNext();
  const response=f.api('/api/sessions/'+existing.id+'/messages','POST',{content:'Say hello.',model:OLD,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{think:false,num_ctx:4096}});
  await gate.began;
  assert.equal((await f.api('/api/models/default','POST',{model:FLASH,expectedCurrentModel:NEW})).status,200);
  assert.equal(f.calls.at(-1).model,OLD);
  gate.release();
  assert.equal((await response).status,200);
  assert.equal((await f.api('/api/sessions/'+existing.id)).data.session.model,OLD);
  assert.equal((await f.api('/api/sessions','POST',{})).data.session.model,FLASH);
  for (const think of [false,true]) {
    const session=(await f.api('/api/sessions','POST',{model:NEW})).data.session;
    const reply=await f.api('/api/sessions/'+session.id+'/messages','POST',{content:'Say hello.',model:NEW,agent:false,web:false,run:false,computer:false,publish:false,cloudMode:'local',options:{think,num_ctx:4096}});
    assert.equal(reply.status,200,reply.text);
    assert.equal(f.calls.at(-1).model,NEW);
    assert.equal(f.calls.at(-1).think,think);
  }
  await f.restart();
  assert.equal((await f.api('/api/models/default')).data.configuredDefaultModel,FLASH);
  assert.equal((await f.api('/api/sessions/'+existing.id)).data.session.model,OLD);
  f.setInventory([{name:'only-vectors',capabilities:['embedding']},{name:'external',provider:'lmstudio',capabilities:['completion']},{name:'remote:cloud',capabilities:['completion']}]);
  assert.deepEqual((await f.api('/api/models/default')).data,{configuredDefaultModel:FLASH,preferredModel:OLD,online:true});
  const calls=f.calls.length;
  f.setOnline(false);
  assert.deepEqual((await f.api('/api/models/default')).data,{configuredDefaultModel:FLASH,preferredModel:OLD,online:false});
  assert.equal((await f.api('/api/models/default','POST',{model:NEW})).status,503);
  assert.equal((await f.api('/api/models/default','POST',{model:'',expectedCurrentModel:FLASH})).status,200);
  assert.equal(f.calls.length,calls,'Offline fallback and clearing must not dispatch any model.');
  assert.equal(JSON.parse(await readFile(path.join(f.home,'data/model-default.json'),'utf8')).model,'');
});
