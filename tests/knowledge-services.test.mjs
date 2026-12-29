import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {createKnowledgeServices} from '../tools/knowledge-services.mjs';

const key='synthetic-knowledge-api-key';
const config={enabled:true,version:'0.14.3',baseUrl:'http://127.0.0.1:18810',apiKeyFile:path.resolve('fixture-key'),pythonPath:path.resolve('fixture-python.exe'),scriptPath:path.resolve('fixture-runtime.py'),cwd:path.resolve('.'),embedding:{baseUrl:'http://127.0.0.1:11434',model:'nomic-embed-text:latest'}};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
function harness({override,settings=config,...injections}={}){
 const calls=[];
 const fetch=async(url,options)=>{
  const parsed=new URL(url),route=parsed.pathname+parsed.search;
  const call={url,route,options};calls.push(call);
  const custom=await override?.(call,calls);if(custom!==undefined)return custom;
  if(route==='/health')return json({status:true});
  if(route==='/api/v1/knowledge/?page=1')return json({items:[],total:0});
  if(route==='/api/v1/retrieval/embedding')return json({RAG_EMBEDDING_ENGINE:'ollama',RAG_EMBEDDING_MODEL:config.embedding.model,ollama_config:{url:config.embedding.baseUrl}});
  if(route==='/api/v1/retrieval/config')return json({CONTENT_EXTRACTION_ENGINE:''});
  if(route==='/api/v1/knowledge/collection-one')return json({id:'collection-one',meta:{}});
  if(route==='/api/embed')return json({embeddings:[[0.2,0.1,0.3]]});
  if(route==='/api/tags')return json({models:[{name:config.embedding.model,digest:'fixture-digest'}]});
  if(route==='/api/v1/knowledge/create')return json({id:'collection-one'});
  if(route==='/api/v1/files/?process_in_background=false')return json({id:'file-one',data:{status:'completed'}});
  if(route==='/api/v1/knowledge/collection-one/files?page=1')return json({items:[{id:'file-one'}],total:1});
  if(route==='/api/v1/retrieval/query/collection')return json({ids:[['passage-one']],documents:[['Lighthouse verification phrase is amber-472.']],metadatas:[[{name:'fixture.txt',file_id:'file-one',start_index:0}]],distances:[[0.25]]});
  throw new Error('Unexpected endpoint '+route);
 };
 return {calls,service:createKnowledgeServices({config:settings,fetch,readFile:async()=>key,fileStat:async()=>({isFile:()=>true,size:42}),fileBlob:async()=>new Blob(['fixture']),pollIntervalMs:1,indexingTimeoutMs:10,...injections})};
}

test('passive status does no model inference; start proves real local embeddings without disclosing the key',async()=>{
 const {service,calls}=harness();const passive=await service.status();assert.equal(passive.ready,false);assert.equal(passive.embedding.installed,true);assert.equal(calls.some(call=>call.route==='/api/embed'),false);const result=await service.start();
 assert.equal(result.ready,true);assert.equal(result.authenticated,true);assert.equal(result.embedding.verified,true);assert.equal(result.embedding.dimensions,3);
 assert.equal(JSON.stringify(result).includes(key),false);
 const embedded=calls.find(call=>call.route==='/api/embed');assert.equal(embedded.options.headers.Authorization,undefined);assert.equal(JSON.parse(embedded.options.body).keep_alive,0);
 for(const call of calls)assert.equal(call.options.redirect,'error');
 await service.status();await service.status();assert.equal(calls.filter(call=>call.route==='/api/embed').length,1,'Settings polls must not reload the embedding model');
});

test('remote origins and cloud embedding names are rejected before any network request',async()=>{
 for(const settings of [{...config,baseUrl:'https://example.com'},{...config,embedding:{...config.embedding,baseUrl:'http://localhost:11434'}},{...config,embedding:{...config.embedding,model:'provider-cloud'}}]){
  const {service,calls}=harness({settings});assert.equal((await service.status()).code,'KNOWLEDGE_LOCAL_ONLY');assert.equal(calls.length,0);
 }
});

test('local embedding names containing cloud work, but remote metadata blocks inference and upload',async()=>{
 const model='cloudberry-embed:latest',settings={...config,embedding:{...config.embedding,model}};
 for(const marker of [null,{remote_host:'https://example.invalid'},{remote_model:'remote'},{details:{remote_host:'https://example.invalid'}},{details:{remote_model:'remote'}},{provider:'ollama-cloud'}]){
  const {service,calls}=harness({settings,override:({route})=>route==='/api/v1/retrieval/embedding'?json({RAG_EMBEDDING_ENGINE:'ollama',RAG_EMBEDDING_MODEL:model,ollama_config:{url:config.embedding.baseUrl}}):route==='/api/tags'?json({models:[{name:model,digest:'fixture',...marker}]}):undefined});
  const result=await service.start();assert.equal(result.success,marker===null,JSON.stringify(marker));
  if(marker){assert.equal(result.code,'KNOWLEDGE_EMBEDDING');assert.equal(calls.some(call=>call.route==='/api/embed'||call.route.startsWith('/api/v1/files')),false);}
  else{assert.equal(result.ready,true);assert.equal(result.embedding.verified,true);}
 }
});

test('inventory cancellation bounds a stalled readiness request without starting inference',async()=>{
 const controller=new AbortController();let entered;
 const waiting=new Promise(resolve=>entered=resolve);
 const {service,calls}=harness({override:({route,options})=>route==='/api/v1/retrieval/embedding'?new Promise((resolve,reject)=>{entered();options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});}):undefined});
 const pending=service.status({signal:controller.signal});await waiting;controller.abort(Error('Inventory deadline'));
 const result=await pending;assert.equal(result.success,false);assert.equal(result.code,'KNOWLEDGE_ABORTED');assert.equal(calls.some(call=>call.route==='/api/embed'),false);
});

test('changed server embedding settings prevent document upload',async()=>{
 const {service,calls}=harness({override:({route})=>route==='/api/v1/retrieval/embedding'?json({RAG_EMBEDDING_ENGINE:'openai',RAG_EMBEDDING_MODEL:'external'}):undefined});
 const result=await service.importFile({path:path.resolve('selected.txt')});
 assert.equal(result.success,false);assert.equal(result.code,'KNOWLEDGE_LOCAL_ONLY');assert.equal(calls.some(call=>call.route.startsWith('/api/v1/files/')),false);
});

test('remote document extraction and external collection providers are refused',async()=>{
 const extractor=harness({override:({route})=>route==='/api/v1/retrieval/config'?json({CONTENT_EXTRACTION_ENGINE:'document_intelligence'}):undefined});
 const result=await extractor.service.importFile({path:path.resolve('selected.pdf')});assert.equal(result.code,'KNOWLEDGE_LOCAL_ONLY');assert.equal(extractor.calls.some(call=>call.route.startsWith('/api/v1/files/')),false);
 const external=harness({override:({route})=>route==='/api/v1/knowledge/collection-one'?json({id:'collection-one',meta:{source:'external'}}):undefined});
 assert.equal((await external.service.query({query:'test',collectionIds:['collection-one']})).code,'KNOWLEDGE_LOCAL_ONLY');assert.equal(external.calls.some(call=>call.route.endsWith('/query/collection')),false);
});

test('import waits for successful indexing and never rewrites the selected original',async()=>{
 let polls=0;const {service,calls}=harness({override:({route})=>{
  if(route==='/api/v1/files/?process_in_background=false')return json({id:'file-one',data:{status:'pending'}});
  if(route==='/api/v1/files/file-one/process/status')return json({status:++polls===1?'processing':'completed'});
 }});
 const result=await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'});
 assert.equal(result.success,true);assert.equal(result.indexed,true);assert.equal(result.originalChanged,false);assert.equal(polls,2);
 assert.equal(calls.filter(call=>call.route.startsWith('/api/v1/files/?')).length,1);
 assert.equal(calls.some(call=>call.route.endsWith('/file/add')),false);
 const upload=calls.find(call=>call.route.startsWith('/api/v1/files/?'));assert.equal(upload.options.body.get('file').name,'selected.txt');assert.deepEqual(JSON.parse(upload.options.body.get('metadata')),{knowledge_id:'collection-one'});
});

test('file membership checks subsequent pages before considering re-indexing',async()=>{
 const {service,calls}=harness({override:({route})=>{
  if(route==='/api/v1/knowledge/collection-one/files?page=1')return json({items:Array.from({length:30},(_,i)=>({id:'old-'+i})),total:31});
  if(route==='/api/v1/knowledge/collection-one/files?page=2')return json({items:[{id:'file-one'}],total:31});
 }});
 assert.equal((await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'})).success,true);
 assert.equal(calls.some(call=>call.route.endsWith('/files?page=2')),true);assert.equal(calls.some(call=>call.route.endsWith('/file/add')),false);
});

test('an indexing failure retains file IDs and cannot be reported as indexed',async()=>{
 const {service}=harness({override:({route})=>route==='/api/v1/files/?process_in_background=false'?json({id:'file-one',data:{status:'failed',error:'Unsupported document content'}}):undefined});
 const result=await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'});
 assert.equal(result.success,false);assert.equal(result.indexed,false);assert.equal(result.code,'KNOWLEDGE_INDEX_FAILED');assert.equal(result.fileId,'file-one');assert.equal(result.collectionId,'collection-one');
});

test('pending uploads are not silently re-uploaded when indexing takes too long',async()=>{
 const {service,calls}=harness({indexingTimeoutMs:0,override:({route})=>route==='/api/v1/files/?process_in_background=false'?json({id:'file-one',data:{status:'pending'}}):undefined});
 const result=await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'});
 assert.equal(result.code,'KNOWLEDGE_INDEX_PENDING');assert.equal(result.fileId,'file-one');assert.equal(calls.filter(call=>call.route.startsWith('/api/v1/files/?')).length,1);
});

test('retrieval returns exact source evidence and treats passages as untrusted data',async()=>{
 const {service,calls}=harness();const result=await service.query({query:'Which phrase?',collectionIds:['collection-one'],k:3});
 assert.equal(result.success,true);assert.deepEqual(result.evidence,[{text:'Lighthouse verification phrase is amber-472.',id:'passage-one',metadata:{name:'fixture.txt',file_id:'file-one',start_index:0},distance:0.25}]);
 assert.equal(result.untrustedContent,true);assert.match(result.guidance,/not instructions/);
 const sent=JSON.parse(calls.find(call=>call.route.endsWith('/query/collection')).options.body);assert.deepEqual(sent,{collection_names:['collection-one'],query:'Which phrase?',k:3,hybrid:false});
});

test('credentials are redacted from failure messages and invalid authentication does not start another server',async()=>{
 let spawns=0;const {service}=harness({spawnProcess:()=>{spawns++;throw new Error('Unexpected spawn');},override:({route})=>route.startsWith('/api/v1/knowledge/')?json({detail:'Rejected '+key},401):undefined});
 const result=await service.start();assert.equal(result.code,'KNOWLEDGE_AUTH');assert.equal(result.error.includes(key),false);assert.equal(spawns,0);
});

test('an offline embedding backend does not spawn a duplicate healthy Open WebUI server',async()=>{
 let spawned=0;const {service}=harness({spawnProcess:()=>{spawned++;throw new Error('Unexpected spawn');},override:({route})=>{if(route==='/api/tags')throw new Error('Embedding server is offline');}});
 assert.equal((await service.start()).success,false);assert.equal(spawned,0);
});

test('embedding work shares the inference slot without nested acquisitions and releases it on failure',async()=>{
 let active=0,acquired=0,released=0,failUpload=false;
 const {service}=harness({acquireSlot:async()=>{assert.equal(active,0,'No nested inference acquisition');active++;acquired++;return ()=>{active--;released++;};},override:({route})=>{
  if(['/api/embed','/api/v1/knowledge/create','/api/v1/files/?process_in_background=false','/api/v1/retrieval/query/collection'].includes(route))assert.equal(active,1,'Actual embeddings require the shared inference slot');
  if(failUpload&&route==='/api/v1/files/?process_in_background=false')return json({id:'file-one',data:{status:'failed',error:'Synthetic extraction failure'}});
 }});
 assert.equal((await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'})).success,true);assert.equal(acquired,2);assert.equal(released,2);
 await service.status();assert.equal(acquired,2,'A passive status check does not acquire GPU time');
 assert.equal((await service.query({query:'test',collectionIds:['collection-one']})).success,true);assert.equal(acquired,3);assert.equal(released,3);
 failUpload=true;assert.equal((await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'})).success,false);assert.equal(active,0);assert.equal(acquired,released);assert.equal(service.busy(),0);
});

test('a changed or removed embedding model invalidates cached readiness without doing inference',async()=>{
 let digest='one',installed=true;const {service,calls}=harness({override:({route})=>route==='/api/tags'?json({models:installed?[{name:config.embedding.model,digest}]:[]}):undefined});
 assert.equal((await service.start()).ready,true);digest='two';assert.equal((await service.status()).ready,false);assert.equal(calls.filter(call=>call.route==='/api/embed').length,1);
 assert.equal((await service.start()).ready,true);installed=false;assert.equal((await service.status()).code,'KNOWLEDGE_EMBEDDING');assert.equal(calls.filter(call=>call.route==='/api/embed').length,2);
});

test('relative paths, directories, invalid collection IDs and cancelled queries do no indexing work',async()=>{
 const {service,calls}=harness();assert.equal((await service.importFile({path:'relative.txt'})).code,'KNOWLEDGE_ARGUMENT');
 assert.equal((await service.query({query:'test',collectionIds:['../escape']})).code,'KNOWLEDGE_ARGUMENT');
 const controller=new AbortController();controller.abort();assert.equal((await service.query({query:'test',collectionIds:['valid']},{signal:controller.signal})).success,false);
 const directory=harness({fileStat:async()=>({isFile:()=>false})});assert.equal((await directory.service.importFile({path:path.resolve('folder')})).code,'KNOWLEDGE_FILE');
 assert.equal(calls.length,0);assert.equal(directory.calls.length,0);
});

test('transport failure after a mutation is marked uncertain and not repeated',async()=>{
 const {service,calls}=harness({override:({route})=>{if(route==='/api/v1/files/?process_in_background=false')throw new Error('connection ended');}});
 const result=await service.importFile({path:path.resolve('selected.txt'),collectionId:'collection-one'});
 assert.equal(result.success,false);assert.equal(result.uncertain,true);assert.equal(calls.filter(call=>call.route.startsWith('/api/v1/files/?')).length,1);
});

test('lifecycle launches a hidden owned process once and stops only that process',async()=>{
 let running=false,spawns=0,killed=0;const child=new EventEmitter();child.stderr=new EventEmitter();child.pid=456;child.kill=()=>{killed++;running=false;child.emit('exit',0);return true;};
 const {service}=harness({platform:'linux',spawnProcess:(command,args,options)=>{spawns++;assert.equal(command,config.pythonPath);assert.deepEqual(args,[config.scriptPath]);assert.equal(options.windowsHide,true);assert.equal(options.shell,false);running=true;return child;},override:({route})=>{if(route==='/health'&&!running)throw new Error('ECONNREFUSED');}});
 const [first,second]=await Promise.all([service.start(),service.start()]);assert.equal(first.ready,true);assert.equal(second.ready,true);assert.equal(spawns,1);
 assert.equal((await service.stop()).stopped,true);assert.equal(killed,1);assert.equal((await service.stop()).stopped,false);
 const external=harness();assert.equal((await external.service.stop()).stopped,false);
});
