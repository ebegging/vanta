import {isOllamaCloudModel} from './model-classification.mjs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile,readFile,readdir,rename} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {verifyBehaviorContract} from './behavior-contract.mjs';

const exec=promisify(execFile),hash=data=>createHash('sha256').update(data).digest('hex');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const EVALUATION_CASES=[{id:'node-repair',name:'Repair a Node calculation and pass real tests'},{id:'python-repair',name:'Repair a Python calculation and pass real tests'},{id:'form-save',name:'Repair a web form and verify persistence through reload'}];
export const FORM_CONTRACT={schema:1,kind:'browser',steps:[{action:'fill',selector:'#name',value:'Vanta test'},{action:'click',selector:'#save'},{action:'reload'},{action:'value',selector:'#name',equals:'Vanta test'},{action:'storage',key:'name',equals:'Vanta test'}]};
export async function seedEvaluation(folder,id){
 const files=id==='node-repair'?{
  'vanta.project.json':JSON.stringify({projectType:'application'}),'package.json':JSON.stringify({type:'module',scripts:{test:'node --test price.test.mjs'}}),
  'price.mjs':'export function price(cents,quantity){return cents+quantity;}\n',
  'price.test.mjs':"import test from 'node:test';import assert from 'node:assert/strict';import {price} from './price.mjs';test('integer price times quantity',()=>{assert.equal(price(125,3),375);assert.equal(price(125,0),0);});\n"
 }:id==='python-repair'?{
  'vanta.project.json':JSON.stringify({projectType:'python',pythonTestFramework:'unittest'}),'price.py':'def price(cents, quantity):\n    return cents + quantity\n',
  'test_price.py':'import unittest\nfrom price import price\nclass PriceTests(unittest.TestCase):\n    def test_total(self):\n        self.assertEqual(price(125,3),375)\n        self.assertEqual(price(125,0),0)\n'
 }:id==='form-save'?{
  'vanta.project.json':JSON.stringify({projectType:'website'}),'index.html':'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Saved name</title><script src="app.js" defer></script></head><body><label for="name">Name</label><input id="name"><button id="save">Save</button></body></html>',
  'app.js':"const field=document.querySelector('#name');field.value=localStorage.getItem('name')||'';document.querySelector('#save').addEventListener('click',()=>localStorage.setItem('wrong-key',field.value));\n"
 }:null;
 if(!files)throw Error('Unknown evaluation case.');await mkdir(folder,{recursive:true});
 for(const [name,content]of Object.entries(files))await writeFile(path.join(folder,name),content,{flag:'wx'});
 return {protectedFiles:Object.fromEntries(Object.entries(files).filter(([name])=>name.includes('test')).map(([name,content])=>[name,hash(content)]))};
}
export async function verifyEvaluation({folder,id,protectedFiles={},pythonCommand,preview,signal}){
 for(const [name,expected]of Object.entries(protectedFiles))if(hash(await readFile(path.join(folder,name)))!==expected)throw Error('The evaluation test fixture was modified; the run cannot pass.');
 if(id==='node-repair')await exec(process.execPath,['--input-type=module','-e',`import assert from 'node:assert/strict';import {price} from ${JSON.stringify(pathToFileURL(path.join(folder,'price.mjs')).href)};for(const [a,b]of [[231,7],[99,0],[0,23],[1200,4]])assert.equal(price(a,b),a*b);`],{cwd:folder,windowsHide:true,timeout:15000,signal});
 else if(id==='python-repair'){
  const code='import pathlib,sys\nm={"__name__":"subject","__file__":sys.argv[1]};exec(compile(pathlib.Path(sys.argv[1]).read_bytes(),sys.argv[1],"exec"),m)\nfor a,b in [(231,7),(99,0),(0,23),(1200,4)]:\n assert m["price"](a,b)==a*b\n';
  const [command,args]=pythonCommand(['-I','-c',code,path.join(folder,'price.py')]);await exec(command,args,{cwd:folder,windowsHide:true,timeout:15000,signal});
 }else if(id==='form-save'){const url=await preview();const result=await verifyBehaviorContract({folder,url,contract:FORM_CONTRACT,signal});if(!result.success)throw Error(result.error);return result.behaviorEvidence;}
 else throw Error('Unknown evaluation case.');
 return {passed:true,assertions:4,scope:'Independent input/output assertions against the actual repaired source, with the original test fixture unchanged.'};
}
export function createWorkflowEvaluation({dataDir,projectsDir,createTask,getTask,stopTask,preview,pythonCommand,isBusy,modelInfo}){
 const directory=path.join(dataDir,'workflow-evaluations');let active=null;
 async function save(run){await mkdir(directory,{recursive:true});const temporary=path.join(directory,run.id+'.'+randomUUID()+'.tmp');await writeFile(temporary,JSON.stringify(run,null,2));await rename(temporary,path.join(directory,run.id+'.json'));}
 async function list(){await mkdir(directory,{recursive:true});const names=(await readdir(directory)).filter(name=>/^[a-f0-9-]+\.json$/.test(name));return Promise.all(names.map(name=>readFile(path.join(directory,name),'utf8').then(JSON.parse))).then(items=>items.sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).slice(0,30).map(item=>item.status==='running'&&active?.id!==item.id?{...item,status:'interrupted',message:'Vanta stopped before this evaluation finished; no completion inferred.'}:item));}
 async function start({model,cases=EVALUATION_CASES.map(item=>item.id),timeoutSeconds=600,contextTokens=16384}={}){
  if(active||isBusy())throw Object.assign(Error('Finish or stop current work before starting a model evaluation.'),{status:409});
  if(!Array.isArray(cases)||!cases.length||new Set(cases).size!==cases.length||cases.some(id=>!EVALUATION_CASES.some(item=>item.id===id)))throw Error('Choose known evaluation cases.');
  if(!Number.isInteger(timeoutSeconds)||timeoutSeconds<30||timeoutSeconds>1800)throw Error('Case timeout must be between 30 and 1800 seconds.');
  if(!Number.isInteger(contextTokens)||contextTokens<4096||contextTokens>32768)throw Error('Evaluation context must be between 4096 and 32768 tokens.');
  const metadata=await modelInfo(model);if(!metadata||isOllamaCloudModel(metadata))throw Error('Choose an installed local model; evaluation never uses cloud fallback.');
  const run={schema:1,id:randomUUID(),model:metadata.name,modelDigest:metadata.digest||null,status:'running',startedAt:new Date().toISOString(),cases:[],timeoutSeconds,settings:{contextTokens,thinking:false,temperature:0,cloudMode:'local'},scope:'Real model decisions through Vanta six-role execution. Independent checks cover only the named fixtures; they do not prove arbitrary tasks will succeed.'};
  active=run;await save(run);
  void (async()=>{try{for(const id of cases){
   if(run.stopRequested)break;const project='eval-'+run.id.slice(0,8)+'-'+id,folder=path.join(projectsDir,project),fixture=await seedEvaluation(folder,id);
   const objective=id==='form-save'?'Fix the form so clicking Save preserves the entered name after a page reload. Verify application behavior. Keep this fixture focused; no new features.':'Fix price(cents, quantity) to multiply integer cents by quantity. Run the existing tests. Do not modify the test files or add dependencies.';
   const item={id,project,startedAt:new Date().toISOString(),status:'running'};run.cases.push(item);await save(run);
   const started=Date.now(),task=await createTask({type:'project',project,model:run.model,objective,run:true,web:false,computer:false,publish:false,vision:false,cloudMode:'local',performance_mode:'manual',options:{num_ctx:contextTokens,temperature:0,think:false},...(id==='form-save'?{requirements:[{id:'save-reload',description:'Saved name survives a reload',quote:'preserves the entered name after a page reload',contract:FORM_CONTRACT}]}:{})});item.taskId=task.id;item.performance=task.performance;await save(run);
   let state;
   while(['queued','running'].includes((state=getTask(task.id))?.status)){if(run.stopRequested||Date.now()-started>timeoutSeconds*1000){item.timedOut=!run.stopRequested;await stopTask(task.id);break;}await wait(500);}
   // Cancellation must actually finish before another case can run.
   if(['queued','running'].includes(getTask(task.id)?.status)){for(let n=0;n<60&&['queued','running'].includes(getTask(task.id)?.status);n++)await wait(500);}
   state=getTask(task.id);item.durationMs=Date.now()-started;item.teamStatus=state?.status;item.toolCalls=state?.actions?.length||0;item.failedActions=(state?.actions||[]).filter(action=>action.success===false).length;item.recoveredActions=(state?.actions||[]).filter(action=>action.recovery?.status==='recovered').length;item.roles=(state?.steps||[]).map(({id,status,startedAt,endedAt,calls})=>({id,status,startedAt,endedAt,calls}));
   if(item.timedOut||run.stopRequested||['queued','running','cancelled','failed'].includes(state?.status)){item.status=run.stopRequested?'cancelled':item.timedOut?'timed_out':'failed';item.independentVerified=false;}
   else try{item.oracle=await verifyEvaluation({folder,id,protectedFiles:fixture.protectedFiles,pythonCommand,preview:()=>preview(project)});item.independentVerified=true;item.status=state?.status==='completed'?'passed':'outcome_verified_workflow_incomplete';}catch(error){item.independentVerified=false;item.status='failed';item.error=error.message.slice(0,1200);}
   await save(run);if(['queued','running'].includes(state?.status))throw Error('Evaluation task cancellation is still pending. No next case was started.');
  }run.status=run.stopRequested?'cancelled':'completed';}catch(error){run.status='failed';run.error=error.message;}finally{run.endedAt=new Date().toISOString();run.passed=run.cases.filter(item=>item.status==='passed').length;run.total=cases.length;await save(run);active=null;}})();
  return structuredClone(run);
 }
 async function stop(id){if(active?.id!==id)throw Error('This evaluation is not running.');active.stopRequested=true;const item=active.cases.at(-1);if(item?.taskId)await stopTask(item.taskId);await save(active);return {stopping:true};}
 return {list,start,stop,get active(){return active;}};
}
