import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {isOllamaCloudModel} from '../tools/model-classification.mjs';
import {isLocalDefaultCandidate} from '../tools/model-default.mjs';
import {createCodexProjectPlanner} from '../tools/codex-project-planner.mjs';

const localNames=['qwen3:14b','cloudberry:7b','mycloudmodel:latest','cloud-lab/local:latest','org/cloud-coder:7b','org/cloud-coder','coder:cloudless','coder:mycloud','coder-cloudy','coder-cloud-local:latest','registry.example:5000/cloud-lab/local:latest'];
const cloudNames=['cloud','coder:cloud','coder-cloud','coder-cloud:latest','org/coder:35b-cloud','coder:cloud-q4','coder:q4.cloud','coder:q4_cloud','coder:cloud_latest',' CODER:Cloud '];
const remoteMarkers=[{remote_host:'https://example.invalid'},{remote_model:'remote'},{details:{remote_host:'https://example.invalid'}},{details:{remote_model:'remote'}},{provider:'ollama-cloud'}];
const cases=[...localNames.map(value=>[value,false]),...cloudNames.map(value=>[value,true]),
 ...localNames.flatMap(name=>[[{name},false],[{model:name},false]]),
 ...cloudNames.flatMap(name=>[[{name},true],[{model:name},true]]),
 ...remoteMarkers.map(marker=>[{name:'cloudberry:7b',...marker},true]),
 [{name:'local',model:'other:cloud'},true],[{name:'local',remote_host:'',remote_model:null,details:{remote_host:'',remote_model:null}},false],
 ...[null,undefined,{},[],42,false,''].map(value=>[value,false])];

test('cloud classification accepts explicit name/metadata markers without substring or namespace false positives',()=>{
 for(const [input,expected] of cases){const before=structuredClone(input);assert.equal(isOllamaCloudModel(input),expected,JSON.stringify(input));assert.deepEqual(input,before);}
});

function extract(source,start,end){const from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from);return source.slice(from,to);}
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const server=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
const frontend=vm.createContext({state:{selectedModel:'cloudberry:7b',status:{ollama:{models:[]}}}});
vm.runInContext(extract(app,'  function classifyOllamaCloudModel(','  function modelDetails('),frontend);
const backend=vm.createContext({classifyOllamaCloudModel:isOllamaCloudModel,performanceModelTags:new Map()});
vm.runInContext(extract(server,'function isOllamaCloudModel(','function isAtomicDeepSeekModel('),backend);

test('browser and server entry points agree with every shared classifier edge case',()=>{
 for(const [input,expected] of cases){assert.equal(frontend.isOllamaCloudModel(input),expected,JSON.stringify(input));assert.equal(backend.isOllamaCloudModel(input),expected,JSON.stringify(input));}
});

test('string aliases use installed metadata in both browser and server without changing local-only state',()=>{
 for(const marker of remoteMarkers){const entry={name:'alias:latest',...marker};frontend.state.status.ollama.models=[entry];backend.performanceModelTags.set(entry.name,entry);assert.equal(frontend.isOllamaCloudModel(entry.name),true);assert.equal(backend.isOllamaCloudModel(entry.name),true);}
 frontend.state.status.ollama.models=[];backend.performanceModelTags.clear();
 assert.equal(frontend.isOllamaCloudModel('alias:latest'),false);assert.equal(backend.isOllamaCloudModel('alias:latest'),false);
 assert.equal(frontend.state.selectedModel,'cloudberry:7b');
});

test('planner and saved-default candidates share local/cloud boundaries while retaining provider and capability exclusions',async()=>{
 const locals=localNames.map(name=>({name,capabilities:['completion']}));
 const clouds=[...cloudNames.map(name=>({name})),...remoteMarkers.map((marker,index)=>({name:'alias-'+index,...marker}))];
 for(const model of locals)assert.equal(isLocalDefaultCandidate(model),true,model.name);
 for(const model of clouds)assert.equal(isLocalDefaultCandidate(model),false,model.name);
 const planner=createCodexProjectPlanner({listModels:async()=>[...locals,...clouds,{name:'studio',provider:'lmstudio'}],generate:async()=>{throw Error('No generation expected');}});
 assert.deepEqual((await planner.status()).models,localNames.toSorted());
 assert.equal(isLocalDefaultCandidate({name:'cloudberry',capabilities:['embedding']}),false);
 assert.equal(isLocalDefaultCandidate({name:'cloudberry',provider:'lmstudio'}),false);
});

test('frontend panels honor the central decision and tolerate an unavailable classifier without regex fallbacks',async()=>{
 const teams=await readFile(new URL('../public/teams.js',import.meta.url),'utf8'),benchmark=await readFile(new URL('../public/local-performance-benchmark.js',import.meta.url),'utf8');
 const calls=[],context=vm.createContext({window:{VantaModels:{isCloud:model=>{calls.push(model);return false;}}}});
 vm.runInContext(extract(teams,'  function cloudModel(','  function strataModel(')+extract(benchmark,'  function modelIssue(','  function activeRun('),context);
 assert.equal(context.cloudModel('provider:cloud'),false);assert.equal(context.modelIssue('provider:cloud'),'');
 context.window.VantaModels.isCloud=()=>true;assert.equal(context.cloudModel('plain-alias'),true);assert.match(context.modelIssue('plain-alias'),/cloud models cannot/);
 delete context.window.VantaModels;assert.equal(context.cloudModel('provider:cloud'),false);assert.match(context.modelIssue('provider:cloud'),/loading/);
 assert.deepEqual(calls,['provider:cloud','provider:cloud']);
});
