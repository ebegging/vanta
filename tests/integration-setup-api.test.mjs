import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {cp,mkdtemp,mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function unusedPort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function eventually(check,message){const deadline=Date.now()+30000;while(Date.now()<deadline){const result=await check();if(result)return result;await wait(30);}assert.fail(message());}
const setupFixture=String.raw`
import path from 'node:path';
import {appendFile} from 'node:fs/promises';
import {createIntegrationSetup as createReal,SETUP_COMPONENTS} from './integration-setup-real.mjs';
export async function createIntegrationSetup(options){
 const recipe=async(id,ctx)=>{await appendFile(path.join(options.home,'setup-invocations.jsonl'),JSON.stringify({id,mode:ctx.mode})+'\n');await new Promise((resolve,reject)=>{if(ctx.signal.aborted)return reject(ctx.signal.reason);ctx.signal.addEventListener('abort',()=>reject(ctx.signal.reason),{once:true});});throw Error('Fixture recipe must be cancelled.');};
 return createReal({...options,inspectComponents:async()=>Object.fromEntries(SETUP_COMPONENTS.map(item=>[item.id,{status:'missing',detail:'Isolated fixture; no installer runs.'}])),recipes:Object.fromEntries(SETUP_COMPONENTS.map(item=>[item.id,recipe]))});
}
`;
async function fixture(t){
 const parent=path.join(tmpdir(),'vanta-setup-api');await mkdir(parent,{recursive:true});const base=await mkdtemp(path.join(parent,'case-')),home=path.join(base,'app');await mkdir(home);
 for(const file of ['server.mjs','package.json','tools','public'])await cp(path.join(source,file),path.join(home,file),{recursive:true});
 await cp(path.join(home,'tools/integration-setup.mjs'),path.join(home,'tools/integration-setup-real.mjs'));await writeFile(path.join(home,'tools/integration-setup.mjs'),setupFixture);
 const origin='http://127.0.0.1:'+await unusedPort(),offline='http://127.0.0.1:'+await unusedPort();
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('VANTA_')||/API_KEY|TOKEN|PASSWORD|SECRET/.test(key))delete env[key];Object.assign(env,{VANTA_HOME:home,VANTA_SOURCE_ROOT:home,VANTA_PUBLIC_ROOT:path.join(home,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(origin).port,OPEN_BROWSER:'0',OLLAMA_BASE:offline,OPENAI_API_KEY:''});
 const child=spawn(process.execPath,[path.join(home,'server.mjs')],{cwd:home,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';for(const pipe of [child.stdout,child.stderr])pipe.on('data',chunk=>{logs+=chunk;});const closed=new Promise(resolve=>child.once('close',resolve));
 const request=async(route,{method='GET',body,raw,headers={}}={})=>{const response=await fetch(origin+route,{method,headers:{...(body!==undefined||raw!==undefined?{'content-type':'application/json'}:{}),...headers},body:raw??(body===undefined?undefined:JSON.stringify(body)),signal:AbortSignal.timeout(30000)});const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data,text,headers:response.headers};};
 const trace=async()=>{const raw=await readFile(path.join(home,'setup-invocations.jsonl'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});return raw.split('\n').filter(Boolean).map(JSON.parse);};
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){try{const state=await request('/api/local-integrations/setup');if(state.data.job)await request('/api/local-integrations/setup/jobs/'+state.data.job.id+'/cancel',{method:'POST',body:{}});await eventually(async()=>!(await request('/api/instance')).data.busy.setup,()=>logs);const instance=JSON.parse(await readFile(path.join(home,'.vanta-runtime/instance.json'),'utf8'));await request('/api/instance/shutdown',{method:'POST',body:{},headers:{authorization:'Bearer '+instance.controlToken}});}catch{}}
  let timer;try{await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(resolve,3000);})]);}finally{clearTimeout(timer);}
  if(child.exitCode===null&&child.signalCode===null){if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});else child.kill('SIGTERM');await closed;}
  assert.ok(child.exitCode!==null||child.signalCode!==null);assert.equal(path.dirname(base),parent);assert.match(path.basename(base),/^case-[\w]+$/);assert.equal((await lstat(base)).isSymbolicLink(),false);await rm(base,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 });
 await eventually(async()=>{if(child.exitCode!==null)throw Error(logs);try{return (await request('/api/instance')).status===200;}catch{return false;}},()=>logs);
 return {request,trace,runtimeRoot:path.join(base,'managed')};
}

test('setup HTTP routes preserve local origin gates, argument errors, passive reads and busy state',async t=>{
 const f=await fixture(t);
 await t.test('GET serves setup UI and inventory without executing installation',async()=>{
  for(const route of ['/integration-setup.js','/integration-setup.css']){const result=await f.request(route);assert.equal(result.status,200,result.text);assert.ok(result.text.length>100);}
  const result=await f.request('/api/local-integrations/setup');assert.equal(result.status,200);assert.ok(result.data.components.some(item=>item.id==='knowledge'));assert.equal(result.data.job,null);assert.deepEqual(await f.trace(),[]);
 });
 await t.test('invalid IDs, malformed JSON, unsupported content types and foreign origins cannot install',async()=>{
  const invalid=await f.request('/api/local-integrations/setup',{method:'POST',body:{mode:'install',components:['not-real'],runtimeRoot:f.runtimeRoot}});assert.equal(invalid.status,400);assert.equal(invalid.data.code,'SETUP_ARGUMENT');
  assert.equal((await f.request('/api/local-integrations/setup',{method:'POST',raw:'{'})).status,400);
  assert.equal((await f.request('/api/local-integrations/setup',{method:'POST',raw:'{}',headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await f.request('/api/local-integrations/setup',{method:'POST',body:{mode:'install',components:['cline'],runtimeRoot:f.runtimeRoot},headers:{origin:'https://unrelated.example'}})).status,403);
  assert.deepEqual(await f.trace(),[]);
 });
 await t.test('cancel and job lookup reject missing IDs and malformed cancel input',async()=>{
  const id='00000000-0000-4000-8000-000000000000';assert.equal((await f.request('/api/local-integrations/setup/jobs/'+id)).status,404);
  assert.equal((await f.request('/api/local-integrations/setup/jobs/'+id+'/cancel',{method:'POST',body:{}})).status,404);
  assert.equal((await f.request('/api/local-integrations/setup/jobs/'+id+'/cancel',{method:'POST',raw:'{'})).status,400);
 });
 await t.test('real setup manager appears in instance busy and cancellation releases its slot',async()=>{
  const started=await f.request('/api/local-integrations/setup',{method:'POST',body:{mode:'repair',components:['cline'],runtimeRoot:f.runtimeRoot}});assert.equal(started.status,202,started.text);const id=started.data.job.id;
  await eventually(async()=> (await f.trace()).length===1,()=>JSON.stringify(started));assert.equal((await f.request('/api/instance')).data.busy.setup,1);
  const second=await f.request('/api/local-integrations/setup',{method:'POST',body:{mode:'install',components:['knowledge'],runtimeRoot:f.runtimeRoot}});assert.equal(second.status,409);assert.equal(second.data.code,'SETUP_BUSY');
  assert.equal((await f.request('/api/local-integrations/provider/config',{method:'POST',body:{enabled:true,baseUrl:'http://127.0.0.1:18899'}})).status,409);
  const cancelled=await f.request('/api/local-integrations/setup/jobs/'+id+'/cancel',{method:'POST',body:{}});assert.equal(cancelled.status,200,cancelled.text);
  await eventually(async()=>!(await f.request('/api/instance')).data.busy.setup,()=>cancelled.text);
  assert.equal((await f.request('/api/local-integrations/setup/jobs/'+id)).data.job.status,'cancelled');assert.deepEqual(await f.trace(),[{id:'cline',mode:'repair'}]);
 });
});
