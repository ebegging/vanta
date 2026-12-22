import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {EventEmitter} from 'node:events';
import {installService,verifyKnowledgeSetup,NOCA_SOURCE} from '../tools/integration-setup-services.mjs';
import {createKnowledgeServices} from '../tools/knowledge-services.mjs';

const sourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const put=async(file,value)=>{await mkdir(path.dirname(file),{recursive:true});await writeFile(file,typeof value==='string'?value:JSON.stringify(value));return file;};
async function harness(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'vanta-setup-services-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const calls=[],events=[],runtimeRoot=path.join(root,'managed');let number=0;
 const platform={
  async createGeneration(name){const folder=path.join(runtimeRoot,'generations',name+'-'+ ++number);await mkdir(folder,{recursive:true});return folder;},
  async installPythonEnvironment(lock,folder){calls.push({operation:'install',lock,folder});return put(path.join(folder,'venv/Scripts/python.exe'),'synthetic executable');},
  async run(command,args,options={}){calls.push({command,args,options});
   if(command==='whoami.exe')return {code:0,stdout:'"fixture","S-1-5-21-111-222-333-1001"',stderr:''};
   if(args[0]==='-I')return {code:0,stdout:args[2].includes('open_webui')?'fixture output\n{"version":"0.14.3"}':'NOCA dependencies imported',stderr:''};
   if(path.basename(args[0]||'')==='prepare.mjs'){const state=args[args.indexOf('--state-root')+1];await knowledgeState(state);}
   if(path.basename(args[0]||'')==='initialize-runtime.py'){const state=args[args.indexOf('--state-root')+1],source=args[args.indexOf('--source')+1],browser=args[args.indexOf('--browser')+1];await nocaState(state,{source,browser});}
   return {code:0,stdout:'',stderr:''};
  },
  async download(spec){calls.push({operation:'download',spec});return put(path.join(root,'archive.zip'),'verified fixture archive');},
  async extractZip(archive,destination){calls.push({operation:'extract',archive,destination});await mkdir(path.join(destination,'NOCA-'+NOCA_SOURCE.commit,'controllers'),{recursive:true});},
 };
 const ctx={sourceRoot,runtimeRoot,nodeBinary:process.execPath,platform,emit:event=>events.push(event),services:{prepareKnowledgeRepair:async()=>true,prepareNocaRepair:async()=>true,bootstrapKnowledge:async(config)=>{calls.push({operation:'authenticate',config});return ['Fixture authenticated startup'];}}};
 return {root,calls,events,platform,ctx};
}
async function knowledgeState(state,overrides={}){
 await mkdir(state,{recursive:true});const config={enabled:false,version:'0.14.3',baseUrl:'http://127.0.0.1:18810',cwd:state,pythonPath:path.join(state,'venv/Scripts/python.exe'),scriptPath:path.join(state,'run-server.py'),apiKeyFile:path.join(state,'credentials/api-key.txt'),embedding:{baseUrl:'http://127.0.0.1:11434',model:'existing-local-model'},custom:{keep:true},...overrides};
 await put(path.join(state,'runtime.json'),{version:'0.14.3',environment:{WEBUI_URL:config.baseUrl,DATA_DIR:path.join(state,'data')}});
 await put(path.join(state,'credentials/admin.json'),{email:'synthetic@example.invalid',password:'fixture-test-password',sessionSecret:'fixture-test-secret'});
 await put(config.apiKeyFile,'synthetic-test-key');await put(path.join(state,'data/webui.db'),'synthetic documents database');await put(path.join(state,'knowledge-services.json'),config);return config;
}
async function nocaState(state,{source=path.join(state,'source'),browser=path.join(state,'browser.exe'),commit=NOCA_SOURCE.commit}={}){
 await mkdir(path.join(source,'controllers'),{recursive:true});await put(browser,'synthetic browser executable');
 const tokenFile=await put(path.join(state,'credentials/service-auth-token'),'synthetic token'),certFile=await put(path.join(state,'credentials/server-cert.pem'),'synthetic cert'),keyFile=await put(path.join(state,'credentials/server-key.pem'),'synthetic key');
 await put(path.join(state,'browser-safe.toml'),'synthetic browser settings');await put(path.join(state,'browser/profile/marker'),'keep this profile');
 await put(path.join(state,'runtime.json'),{sourceRoot:source,sourceCommit:commit,environment:{BROWSER_EXECUTABLE_PATH:browser,NOCA_SERVICE_AUTH_TOKEN_FILE:tokenFile,NOCA_SERVICE_TLS_CERT_FILE:certFile,NOCA_SERVICE_TLS_KEY_FILE:keyFile,NOCA_SERVICE_TLS_CA_FILE:certFile}});
 const config={enabled:false,version:1,cwd:state,sourceRoot:source,sourceCommit:commit,pythonPath:path.join(state,'venv/Scripts/python.exe'),auth:{tokenFile},tls:{caFile:certFile,certFile,keyFile},custom:{keep:true},controllers:Object.fromEntries(['computer','browser','terminal'].map((name,index)=>[name,{path:path.join(state,'run-controller.py'),args:[name],port:19800+index,custom:'keep'}]))};
 await put(path.join(state,'noca.config.json'),config);return config;
}

test('knowledge fresh install prepares separate private state and verifies authentication before returning a config',async t=>{
 const h=await harness(t),result=await installService('openwebui',h.ctx),config=result.patches[0].value;
 assert.equal(result.status,'installed');assert.equal(result.patches[0].file,'knowledge-services.json');assert.equal(config.stateRoot,path.join(h.ctx.runtimeRoot,'state/knowledge'));assert.notEqual(path.dirname(config.scriptPath),config.stateRoot);
 assert.equal(h.calls.filter(call=>call.operation==='install').length,1);assert.equal(h.calls.filter(call=>call.operation==='authenticate').length,1);
 const acl=h.calls.find(call=>call.command==='icacls.exe');assert.equal(acl.args[0],path.join(config.stateRoot,'credentials'));assert.ok(acl.args.includes('/inheritance:r'));
 assert.equal(JSON.stringify(result).includes('synthetic-test-key'),false);
});

test('knowledge repair preserves documents, credentials, disabled state, models and unrelated config',async t=>{
 const h=await harness(t),state=path.join(h.root,'existing knowledge'),config=await knowledgeState(state);h.ctx.existingConfig=config;
 const result=await installService('knowledge',h.ctx),patch=result.patches[0].value;
 assert.equal(result.status,'installed');assert.deepEqual(Object.keys(patch).sort(),['cwd','pythonPath','scriptPath','stateRoot']);assert.equal({...config,...patch}.enabled,false);assert.deepEqual({...config,...patch}.embedding,config.embedding);
 assert.equal(await readFile(path.join(state,'data/webui.db'),'utf8'),'synthetic documents database');assert.equal(await readFile(config.apiKeyFile,'utf8'),'synthetic-test-key');
 assert.equal(h.calls.some(call=>path.basename(call.args?.[0]||'')==='prepare.mjs'),false);assert.equal(h.calls.filter(call=>call.operation==='authenticate').length,1);
});

test('knowledge incompatible version and custom launcher return a manual step before modifying state',async t=>{
 for(const overrides of [{version:'0.13.0'},{scriptPath:path.resolve('custom-server.py')}]){const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'),overrides);const result=await installService('knowledge',h.ctx);assert.equal(result.status,'manual_step');assert.deepEqual(result.patches,[]);assert.equal(h.calls.length,0);}
});

test('knowledge missing existing credentials are not regenerated during repair',async t=>{
 const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'));await rm(h.ctx.existingConfig.apiKeyFile);assert.equal((await installService('knowledge',h.ctx)).status,'manual_step');assert.equal(h.calls.length,0);
});

test('unmanaged or busy knowledge service blocks repair before installation',async t=>{
 const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'));h.ctx.services.prepareKnowledgeRepair=async()=>({success:false,message:'Unmanaged service owns the port.'});const result=await installService('knowledge',h.ctx);assert.equal(result.status,'manual_step');assert.match(result.detail,/Unmanaged/);assert.equal(h.calls.length,0);
});

test('dependency and authentication failures never publish successful knowledge config',async t=>{
 for(const stage of ['install','authenticate']){const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'));const old=await readFile(path.join(h.ctx.existingConfig.cwd,'knowledge-services.json'),'utf8');if(stage==='install')h.platform.installPythonEnvironment=async()=>{throw Error('fixture dependency error');};else h.ctx.services.bootstrapKnowledge=async()=>{throw Error('fixture rejected key');};await assert.rejects(installService('knowledge',h.ctx),/fixture/);assert.equal(await readFile(path.join(h.ctx.existingConfig.cwd,'knowledge-services.json'),'utf8'),old);}
});

test('knowledge concurrent credential change prevents publication',async t=>{
 const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'));h.ctx.services.bootstrapKnowledge=async()=>{await writeFile(h.ctx.existingConfig.apiKeyFile,'changed externally');return [];};await assert.rejects(installService('knowledge',h.ctx),{code:'SETUP_SERVICE_CONFLICT'});
});

test('a missing custom embedding model retains the valid install and its explicit incomplete-readiness detail',async t=>{
 const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'));h.ctx.services.ensureEmbedding=async config=>{assert.equal(config.embedding.model,'existing-local-model');return {ready:false,message:'Custom local embedding model is missing; setting preserved.'};};
 const result=await installService('knowledge',h.ctx);assert.equal(result.status,'installed');assert.equal(result.embedding.ready,false);assert.equal(result.embedding.model,'existing-local-model');assert.match(result.detail,/Custom local embedding model is missing/);assert.equal(result.patches[0].value.embedding,undefined);
});

test('failed embedding setup retains authenticated service config and reports a manual step',async t=>{
 const h=await harness(t);h.ctx.existingConfig=await knowledgeState(path.join(h.root,'existing'));h.ctx.services.ensureEmbedding=async()=>{throw Error('Ollama is offline');};const result=await installService('knowledge',h.ctx);
 assert.equal(result.status,'manual_step');assert.equal(result.patches.length,1);assert.equal(result.embedding.ready,false);assert.match(result.detail,/Ollama is offline/);
});

test('knowledge service launches a versioned wrapper against its separate persistent state root',async t=>{
 const h=await harness(t),config={...await knowledgeState(path.join(h.root,'state')),enabled:true,stateRoot:path.join(h.root,'state')};let running=false,spawned;const child=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>{running=false;child.emit('exit',0);return true;};
 const service=createKnowledgeServices({config,platform:'linux',readFile:async()=> 'synthetic-test-key',spawnProcess:(command,args)=>{spawned={command,args};running=true;return child;},fetch:async url=>{const route=new URL(url).pathname;if(route==='/health'){if(!running)throw Error('ECONNREFUSED');return new Response('{"status":true}');}if(route==='/api/tags')return new Response(JSON.stringify({models:[{name:config.embedding.model}]}));if(route==='/api/embed')return new Response('{"embeddings":[[0.1,0.2]]}');if(route==='/api/v1/retrieval/embedding')return new Response(JSON.stringify({RAG_EMBEDDING_ENGINE:'ollama',RAG_EMBEDDING_MODEL:config.embedding.model,ollama_config:{url:config.embedding.baseUrl}}));if(route==='/api/v1/retrieval/config')return new Response('{"CONTENT_EXTRACTION_ENGINE":""}');return new Response('{"items":[],"total":0}');},pollIntervalMs:1});
 try{assert.equal((await service.start()).ready,true);assert.deepEqual(spawned.args,[config.scriptPath,'--state-root',config.stateRoot]);}finally{await service.stop();}
});

test('NOCA fresh install uses fixed official source digest and publishes independent runtime paths',async t=>{
 const h=await harness(t);h.ctx.browserPath=await put(path.join(h.root,'chromium.exe'),'fixture browser');const result=await installService('noca',h.ctx),config=result.patches[0].value;
 assert.equal(result.status,'installed');const download=h.calls.find(call=>call.operation==='download');assert.equal(download.spec.url,NOCA_SOURCE.url);assert.equal(download.spec.sha256,NOCA_SOURCE.sha256);
 const init=h.calls.find(call=>path.basename(call.args?.[0]||'')==='initialize-runtime.py');assert.ok(init.args.includes('--archive'));assert.ok(init.args.includes('--state-root'));assert.equal(config.sourceCommit,NOCA_SOURCE.commit);
 for(const [name,controller] of Object.entries(config.controllers)){assert.equal(controller.args[0],name);assert.deepEqual(controller.args.slice(1),['--state-root',config.stateRoot,'--port',String(controller.port)]);assert.notEqual(path.dirname(controller.path),config.stateRoot);}
});

test('NOCA repair preserves exact credential files, profile, custom ports and other settings',async t=>{
 const h=await harness(t),state=path.join(h.root,'existing noca');h.ctx.existingConfig=await nocaState(state);const config=h.ctx.existingConfig,result=await installService('noca',h.ctx),patch=result.patches[0].value;
 assert.equal(result.status,'installed');assert.deepEqual(Object.keys(patch).sort(),['controllers','pythonPath','stateRoot']);assert.equal(h.calls.some(call=>call.operation==='download'),false);assert.equal(h.calls.some(call=>path.basename(call.args?.[0]||'')==='initialize-runtime.py'),false);
 assert.equal(await readFile(config.auth.tokenFile,'utf8'),'synthetic token');assert.equal(await readFile(path.join(state,'browser/profile/marker'),'utf8'),'keep this profile');assert.equal(patch.controllers.browser.port,19801);assert.equal(patch.controllers.browser.custom,'keep');assert.equal({...config,...patch}.enabled,false);
});

test('NOCA source revision, custom arguments and conflicting ports require explicit migration',async t=>{
 for(const change of ['revision','arguments','ports']){const h=await harness(t);h.ctx.existingConfig=await nocaState(path.join(h.root,'existing'),change==='revision'?{commit:'different-revision'}:{});if(change==='arguments')h.ctx.existingConfig.controllers.browser.args.push('--custom');if(change==='ports')h.ctx.existingConfig.controllers.browser.port=h.ctx.existingConfig.controllers.computer.port;const result=await installService('noca',h.ctx);assert.equal(result.status,'manual_step');assert.deepEqual(result.patches,[]);assert.equal(h.calls.length,0);}
});

test('NOCA without a browser gives a clear manual step without installation',async t=>{
 const h=await harness(t);h.ctx.browserPath='';const prior=process.env.VANTA_CHROMIUM_EXECUTABLE;delete process.env.VANTA_CHROMIUM_EXECUTABLE;try{const result=await installService('noca',h.ctx);assert.equal(result.status,'manual_step');assert.match(result.detail,/Chromium executable/);assert.equal(h.calls.length,0);}finally{if(prior!==undefined)process.env.VANTA_CHROMIUM_EXECUTABLE=prior;}
});

test('knowledge readiness tracks its owned process, authenticates, and stops only that process',async t=>{
 const h=await harness(t),child=new EventEmitter();child.pid=123456;child.stderr=new EventEmitter();let killed=false;
 const ctx={...h.ctx,spawnProcess:()=>{queueMicrotask(()=>child.emit('spawn'));return child;},fetcher:async()=>new Response(JSON.stringify({status:true})),terminateProcess:async actual=>{assert.equal(actual,child);killed=true;child.emit('close',0);}};
 const config={baseUrl:'http://127.0.0.1:0',pythonPath:'fixture-python.exe',scriptPath:path.join(h.root,'run-server.py'),stateRoot:h.root};const result=await verifyKnowledgeSetup(config,ctx,h.platform);
 assert.ok(killed);assert.match(result[0],/authenticated/);assert.deepEqual(h.events.map(event=>event.type),['process-start','process-end']);assert.equal(h.calls.at(-1).args[1],'--state-root');
});

test('knowledge failed owned-process cleanup remains an explicit blocking failure',async t=>{
 const h=await harness(t),child=new EventEmitter();child.pid=123456;child.stderr=new EventEmitter();const ctx={...h.ctx,spawnProcess:()=>{queueMicrotask(()=>child.emit('spawn'));return child;},fetcher:async()=>new Response(JSON.stringify({status:true})),terminateProcess:async()=>{throw Error('fixture cleanup failed');}};
 await assert.rejects(verifyKnowledgeSetup({baseUrl:'http://127.0.0.1:0',pythonPath:'fixture',scriptPath:path.join(h.root,'run-server.py'),stateRoot:h.root},ctx,h.platform),error=>error.cleanupUncertain===true&&error.ownedPid===123456);assert.deepEqual(h.events.map(event=>event.type),['process-start']);
});
