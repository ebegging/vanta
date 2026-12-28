import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile,realpath,lstat} from 'node:fs/promises';
import path from 'node:path';

const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
export const contractHash=contract=>createHash('sha256').update(JSON.stringify(stable(contract))).digest('hex');
export async function contractFile(root,file){
 if(typeof file!=='string'||!file||path.isAbsolute(file)||path.win32.isAbsolute(file)||file.split(/[\\/]/).some(part=>!part||part==='.'||part==='..'))throw Error('Contract paths must be exact project-relative paths.');
 const base=await realpath(root);let current=base;
 for(const part of file.split(/[\\/]/)){current=path.join(current,part);if((await lstat(current)).isSymbolicLink())throw Error('Contract paths cannot follow links.');}
 const target=await realpath(current);if(!target.startsWith(base+path.sep))throw Error('Contract target left the project.');return target;
}
function field(value,keys=[]){if(!Array.isArray(keys)||keys.some(k=>typeof k!=='string'||['__proto__','constructor','prototype'].includes(k)))throw Error('JSON field must be an array of own property names.');for(const key of keys){if(!value||!Object.hasOwn(value,key))throw Error('Expected JSON field is absent.');value=value[key];}return value;}
export function validateContract(contract){
 if(!contract||contract.schema!==1||!['browser','api','files','electron'].includes(contract.kind)||!Array.isArray(contract.steps)||!contract.steps.length||contract.steps.length>128)throw Error('Provide a schema 1 browser, api, files or electron contract with 1–128 steps.');
 if(!contract.steps.some(step=>['text','value','count','file','response','storage'].includes(step.action)))throw Error('A behavior contract needs at least one observed assertion.');
 return contract;
}
export async function verifyBehaviorContract({folder,url,contract,signal,executablePath=process.env.VANTA_CHROMIUM_EXECUTABLE}={}){
 validateContract(contract);const coverage=[],browserErrors=[],id=contractHash(contract);let browser,app,page,response,assertions=0;
 const local=raw=>{const target=new URL(raw);if(!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||!['http:','https:'].includes(target.protocol))throw Error('Behavior checks require the assigned local preview.');return target;};
 const base=url?local(url):null;
 const endpoint=relative=>{if(!base)throw Error('Start the project local service before this contract.');const target=new URL(relative||'/',base);if(target.origin!==base.origin)throw Error('Contract request must stay at the assigned preview origin.');return target.href;};
 const deadline=AbortSignal.timeout(120000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
 const close=()=>{void app?.close().catch(()=>{});void browser?.close().catch(()=>{});};combined.addEventListener('abort',close,{once:true});
 try{
  if(['browser','electron'].includes(contract.kind)){
   const playwright=createRequire(path.join(process.env.VANTA_RUNTIME_ROOT||process.cwd(),'package.json'))('playwright');
   if(contract.kind==='electron'){
    const executable=await contractFile(folder,contract.executable);if(!/\.exe$/i.test(executable))throw Error('Electron behavior contracts require the actual project executable.');
    if(!Array.isArray(contract.args||[])||(contract.args||[]).some(arg=>typeof arg!=='string'))throw Error('Desktop args must be strings.');
    app=await playwright._electron.launch({executablePath:executable,args:contract.args||[],cwd:folder,timeout:20000});page=await app.firstWindow({timeout:15000});
   }else{browser=await playwright.chromium.launch({headless:true,executablePath:executablePath||undefined});page=await browser.newPage();await page.route('**/*',route=>{const target=new URL(route.request().url());return target.origin===base?.origin?route.continue():route.abort('blockedbyclient');});}
   page.setDefaultTimeout(5000);page.on('pageerror',()=>browserErrors.push('Uncaught page error'));page.on('console',message=>{if(message.type()==='error')browserErrors.push('Browser console error');});
   if(contract.kind==='browser')await page.goto(endpoint(contract.path),{waitUntil:'domcontentloaded',timeout:15000});
  }
  for(const [index,step]of contract.steps.entries()){
   combined.throwIfAborted();const locator=()=>{if(!page||typeof step.selector!=='string')throw Error('A page and exact selector are required.');return page.locator(step.selector);};
   switch(step.action){
    case 'click': await locator().click();break;
    case 'fill': if(typeof step.value!=='string')throw Error('Fill value must be text.');await locator().fill(step.value);break;
    case 'select': await locator().selectOption(step.value);break;
    case 'check': await locator().setChecked(step.value===true);break;
    case 'reload': if(!page)throw Error('No page');await page.reload({waitUntil:'domcontentloaded',timeout:15000});break;
    case 'text': assert.equal((await locator().innerText()).trim(),step.equals,'Rendered text mismatch');assertions++;break;
    case 'value': assert.equal(await locator().inputValue(),step.equals,'Input value mismatch');assertions++;break;
    case 'count': assert.equal(await locator().count(),step.equals,'Element count mismatch');assertions++;break;
    case 'storage': if(!page)throw Error('No page');assert.equal(await page.evaluate(key=>localStorage.getItem(key),step.key),step.equals,'Persisted browser value mismatch');assertions++;break;
    case 'request': {
     const method=step.method||'GET';if(!['GET','POST','PUT','PATCH','DELETE'].includes(method))throw Error('Unsupported request method.');
     const result=await fetch(endpoint(step.path),{method,redirect:'error',signal:combined,headers:step.json===undefined?{}:{'Content-Type':'application/json'},...(step.json===undefined?{}:{body:JSON.stringify(step.json)})});
     response={status:result.status,text:await result.text()};break;
    }
    case 'response': if(!response)throw Error('No preceding API response.');assert.equal(response.status,step.status,'HTTP status mismatch');if(Object.hasOwn(step,'equals'))assert.deepEqual(field(JSON.parse(response.text),step.field),step.equals,'Response JSON mismatch');assertions++;break;
    case 'file': {
     const full=await contractFile(folder,step.file);assert.ok((await lstat(full)).isFile(),'Expected output is not a file');
     if(Object.hasOwn(step,'equals')){const text=await readFile(full,'utf8');assert.deepEqual(step.json?field(JSON.parse(text),step.field):text,step.equals,'Saved file mismatch');}assertions++;break;
    }
    default: throw Error('Unknown behavior step: '+step.action);
   }
   coverage.push({step:index+1,action:step.action,passed:true});
  }
  combined.throwIfAborted();assert.equal(browserErrors.length,0,'Browser reported an error');
  return {success:true,behaviorEvidence:{profile:contract.kind,contractHash:id,passed:true,assertions,coverage,scope:'Only these explicit interactions and observed assertions were verified.'},...(page?{browserErrors}:{} )};
 }catch(error){return {success:false,error:error.name==='AssertionError'?'Behavior assertion failed at step '+(coverage.length+1)+'. Expected result was not observed.':error.message,behaviorEvidence:{profile:contract.kind,contractHash:id,passed:false,assertions,coverage,scope:'Completed steps only; failed or unrun assertions remain unverified.'},...(page?{browserErrors}:{} )};}
 finally{combined.removeEventListener('abort',close);await app?.close().catch(()=>{});await browser?.close().catch(()=>{});}
}
