// Browser worker for bounded page interaction, local visual audits, and
// web-enabled documentation tasks. Interactive sessions retain their page.
import { readFile, mkdir, writeFile, lstat, realpath } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID, createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
const runtimeRequire = createRequire(process.env.VANTA_RUNTIME_ROOT ? path.join(process.env.VANTA_RUNTIME_ROOT, 'package.json') : import.meta.url);
const { chromium } = runtimeRequire('playwright');
const { Readability } = runtimeRequire('@mozilla/readability');
const { JSDOM } = runtimeRequire('jsdom');
const TurndownService = runtimeRequire('turndown');

const maxHtml = 2_000_000;
const maxMarkdown = 120_000;
const maxTableBytes = 1_000_000;
const pageHash=raw=>createHash('sha256').update(String(raw)).digest('hex');
function publicBrowserURL(raw){try{const url=new URL(raw);url.username='';url.password='';url.search='';url.hash='';return url.href;}catch{return '';}}
function workerError(error,visible){let message=String(error.message||error);if(visible)message=message.replace(/wss?:\/\/\S+/gi,'[browser control endpoint redacted]').replace(/https?:\/\/[^\s"'<>]+/gi,raw=>publicBrowserURL(raw));return {error:message.slice(0,1000),...(Number.isInteger(error.httpStatus)&&error.httpStatus>=100&&error.httpStatus<=599?{httpStatus:error.httpStatus}:{}),...(typeof error.retryAfter==='string'?{retryAfter:error.retryAfter.slice(0,200)}:{}),...(error.code==='ACCESS_CHALLENGE'&&error.accessChallenge===true?{code:'ACCESS_CHALLENGE',accessChallenge:true,challengeSignal:String(error.challengeSignal||'').slice(0,120)}:{}),...(error.status?{status:error.status,recoverable:error.recoverable===true,commandResult:{success:false,status:error.status,recoverable:error.recoverable===true,message:message.slice(0,1000)}}:{})};}

// This function runs only against the loaded main-document DOM. It neither
// expands controls nor consults scripts, application stores, frames or APIs.
function captureRenderedTables(byteLimit){
  const visible=element=>{
    if(!(element instanceof HTMLElement)||!element.isConnected)return false;
    const style=getComputedStyle(element),rect=element.getBoundingClientRect();
    if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||rect.width<=0||rect.height<=0)return false;
    for(let ancestor=element;ancestor;ancestor=ancestor.parentElement){const css=getComputedStyle(ancestor);if(css.opacity==='0'||css.contentVisibility==='hidden')return false;}
    return true;
  };
  // An interstitial heading plus a rendered challenge container is required;
  // ordinary articles mentioning CAPTCHA or access denial are not challenges.
  const interstitial=/^(?:just a moment[.!…]*|checking your browser[.!…]*|verify (?:that )?you are human[.!…]*|verification required[.!…]*)$/i;
  const heading=[document.title,...[...document.querySelectorAll('h1,h2')].filter(visible).map(node=>node.innerText.trim())].some(text=>interstitial.test(String(text).trim()));
  const challenge=heading&&[...document.querySelectorAll('#challenge-running,#challenge-stage,#challenge-form,.cf-challenge-running')].some(visible);
  if(challenge)return {challengeSignal:'visible_cloudflare_challenge_interstitial'};
  const tables=[],encoder=new TextEncoder(),size=value=>encoder.encode(JSON.stringify(value)).length;
  let bytes=2,complete=true,visibleTables=0,visibleRows=0,visibleCells=0,capturedRows=0,capturedCells=0;
  for(const table of document.querySelectorAll('table')){
    if(!visible(table))continue;
    visibleTables++;
    const record=complete?{index:visibleTables,caption:table.caption&&visible(table.caption)?table.caption.innerText.trim():null,rows:[]}:null;
    if(record){const extra=size(record)+(tables.length?1:0);if(bytes+extra>byteLimit)complete=false;else{tables.push(record);bytes+=extra;}}
    for(const row of table.rows){
      if(!visible(row))continue;
      visibleRows++;
      const cells=[];
      for(const cell of row.cells){
        if(!visible(cell))continue;
        visibleCells++;
        if(complete)cells.push({text:cell.innerText.trim(),header:cell.tagName==='TH',rowSpan:cell.rowSpan,colSpan:cell.colSpan});
      }
      if(complete){
        const captured={cells},extra=size(captured)+(record.rows.length?1:0);
        if(bytes+extra>byteLimit)complete=false;
        else{record.rows.push(captured);bytes+=extra;capturedRows++;capturedCells+=cells.length;}
      }
    }
  }
  return {tables,tablesComplete:complete,tableCapture:{visibleTables,capturedTables:tables.length,visibleRows,capturedRows,visibleCells,capturedCells,bytes,maxBytes:byteLimit}};
}
const samePath=(a,b)=>(process.platform==='win32'?path.resolve(a).toLowerCase():path.resolve(a))===(process.platform==='win32'?path.resolve(b).toLowerCase():path.resolve(b));
async function visibleProfile(action){
  const rawHome=process.env.VANTA_HOME||process.cwd();if(!path.isAbsolute(rawHome))throw Error('The managed browser requires an absolute Vanta home.');
  const home=await realpath(rawHome),expected=path.join(home,'.vanta-runtime','browser-profile');
  if(action.profileDir!==undefined&&(!path.isAbsolute(action.profileDir)||!samePath(action.profileDir,expected)))throw Error('The visible browser profile must be Vanta’s own fixed browser-profile folder. Personal browser profiles are not read or copied.');
  for(const directory of [path.join(home,'.vanta-runtime'),expected]){
    try{await mkdir(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
    const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink()||!samePath(await realpath(directory),directory))throw Error('The managed browser profile path contains a link or non-directory. It was not used.');
  }
  return expected;
}
async function visibleExecutable(){
  const explicit=process.env.VANTA_VISIBLE_BROWSER_EXECUTABLE;
  const folders=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean);
  const candidates=explicit?[explicit]:folders.flatMap(folder=>[path.join(folder,'BraveSoftware','Brave-Browser','Application','brave.exe'),path.join(folder,'Google','Chrome','Application','chrome.exe'),path.join(folder,'Microsoft','Edge','Application','msedge.exe')]);
  for(const executable of candidates){
    if(!path.isAbsolute(executable)||!['brave.exe','chrome.exe','msedge.exe'].includes(path.basename(executable).toLowerCase()))continue;
    const info=await lstat(executable).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(info?.isFile()&&!info.isSymbolicLink())return executable;
  }
  throw Object.assign(Error('A visible Chrome, Edge or Brave executable is unavailable. The bundled headless_shell.exe cannot display an account-login window. Install one of those browsers or configure VANTA_VISIBLE_BROWSER_EXECUTABLE; no personal browser profile was accessed.'),{code:'VISIBLE_BROWSER_UNAVAILABLE',status:'needs_setup',recoverable:true});
}
function accountFamily(hostname){return ['godaddy.com','cloudflare.com'].find(base=>hostname===base||hostname.endsWith('.'+base))||null;}
function permittedVisibleNavigation(url,policy){return url.origin===policy.origin||url.protocol==='https:'&&policy.accountFamily&&(url.hostname===policy.accountFamily||url.hostname.endsWith('.'+policy.accountFamily));}
const PROTECTED_AUTH_SELECTOR='input[type="password"],input[autocomplete="one-time-code"],input[autocomplete="username"],input[name*="otp" i],input[id*="otp" i],input[name="verification-code" i],input[id="verification-code" i],input[name="code"][inputmode="numeric"]';
function protectedControl(meta,visible){return ['file','password'].includes(meta?.type)||visible&&(/^(?:one-time-code|username)$/i.test(meta?.autocomplete||'')||/otp|verification[-_]?code/i.test([meta?.id,meta?.name].join(' ')));}
function redactControl(meta,visible){return visible&&meta?{...meta,...(meta.href?{href:publicBrowserURL(meta.href)}:{})}:meta;}
async function authenticationCheckpoint(page){
  const masks=[];let fields=0;
  for(const frame of page.frames()){
    const protectedFields=frame.locator(PROTECTED_AUTH_SELECTOR),count=Math.min(await protectedFields.count(),30);
    for(let index=0;index<count;index++){const field=protectedFields.nth(index);if(await field.isVisible().catch(()=>false)){masks.push(field);fields++;}}
    const current=new URL(frame.url());
    if(/(?:^|\.)(?:sso|login|signin|auth)\./i.test(current.hostname)||/\/(?:login|signin|sign-in|authenticate)(?:\/|$)/i.test(current.pathname)){
      const emails=frame.locator('input[type="email"],input[autocomplete="email"],input[name="username" i]'),total=Math.min(await emails.count(),10);
      for(let index=0;index<total;index++){const field=emails.nth(index);if(await field.isVisible().catch(()=>false)){masks.push(field);fields++;}}
    }
  }
  return {required:fields>0,kind:fields?'manual_sign_in':null,visibleFields:fields,masks};
}
function snapshotPageMatches(previous,page,state){return state.visible?previous?.pageIdentityHash===pageHash(page.url()):previous?.url===page.url();}
function observeMainDocumentResponse(state,page,response,{fromGoto=false}={}){
  try{
    if(!fromGoto){const request=response.request();if(!request.isNavigationRequest()||request.frame()!==page.mainFrame())return;}
    const status=response.status(),raw=response.url?.()||(fromGoto?page.url():null);
    if(!Number.isInteger(status)||status<100||status>599||!raw)return;
    const retryAfter=response.headers?.()['retry-after'];
    const receipt={httpStatus:status,url:publicBrowserURL(raw),pageIdentityHash:pageHash(raw),...(typeof retryAfter==='string'?{retryAfter:retryAfter.slice(0,200)}:{})};state.navigationResponse=receipt;
    if(status>=400)state.httpBlock={...receipt,error:'Page preview returned HTTP '+status};
    else if(status>=200&&status<300&&receipt.pageIdentityHash===pageHash(page.url()))state.httpBlock=null;
  }catch{ /* Non-document/closed-frame responses cannot establish readiness. */ }
}
function commitMainDocumentResponse(state,page){const receipt=state.navigationResponse;if(receipt&&receipt.pageIdentityHash===pageHash(page.url())){if(receipt.httpStatus>=200&&receipt.httpStatus<300)state.httpBlock=null;else if(receipt.httpStatus>=400)state.httpBlock={...receipt,error:'Page preview returned HTTP '+receipt.httpStatus};}}
function publicAddress(ip) {
  if (isIP(ip) === 4) {
    const [a,b,c] = ip.split('.').map(Number);
    return !(a===0 || a===10 || a===127 || a>=224 || a===169&&b===254 || a===172&&b>=16&&b<=31 || a===192&&b===168 || a===100&&b>=64&&b<=127 || a===192&&b===0&&c===0 || a===198&&(b===18||b===19) || a===192&&b===0&&c===2 || a===198&&b===51&&c===100 || a===203&&b===0&&c===113);
  }
  if (isIP(ip) === 6) {
    if (ip.toLowerCase().includes('.')) return publicAddress(ip.slice(ip.lastIndexOf(':')+1));
    const low=ip.toLowerCase();const first=parseInt(low.split(':')[0]||'0',16);
    return first>=0x2000 && first<=0x3fff && !low.startsWith('2001:db8:');
  }
  return false;
}
async function checkPublic(raw) {
  const url = new URL(raw);
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw Error('Only HTTP(S) URLs without credentials can be crawled.');
  if(url.port && !((url.protocol==='http:'&&url.port==='80')||(url.protocol==='https:'&&url.port==='443'))) throw Error('Public research URLs must use standard ports.');
  const host=url.hostname.replace(/\.$/,'').toLowerCase();
  if (!host.includes('.') || /\.(local|localhost|internal|test|invalid|onion|lan|home)$/.test(host)) throw Error('Private or local hostname blocked.');
  if(isIP(host)){if(!publicAddress(host))throw Error('Private IP address blocked.');return url;}
  const ips=await lookup(host,{all:true,verbatim:true});
  if(!ips.length || ips.some(ip=>!publicAddress(ip.address))) throw Error('Private or unresolvable address blocked.');
  return url;
}
function checkLocal(raw) {
  const url=new URL(raw);
  if(url.protocol!=='http:'|| !['127.0.0.1','localhost'].includes(url.hostname)||!/^\d+$/.test(url.port)||Number(url.port)<1024 || Number(url.port)>65535 || url.username || url.password) throw Error('Visual audit requires an explicit localhost HTTP preview on an unprivileged port.');
  return url;
}
function asNumber(value,fallback,min,max){const n=Number(value);return Number.isFinite(n)?Math.max(min,Math.min(max,Math.floor(n))):fallback;}
const CONTROL_SELECTOR='button,a[href],input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="tab"],[contenteditable="true"]';
function targetError(code,message){return Object.assign(Error(message),{targetCode:code});}
function interactiveStep(step){
  if(!step||typeof step!=='object'||Array.isArray(step))throw targetError('invalid_step','Browser steps must be objects.');
  const kind=String(step.kind||'');
  if(!['click','fill','press','wait'].includes(kind))throw targetError('invalid_step','Browser steps support click, fill, press, and wait only.');
  if(kind==='wait')return {kind,ms:asNumber(step.ms,300,0,5000)};
  const result={kind};
  for(const field of ['selector','text','ref','role','name','label']){
    const value=typeof step[field]==='string'?step[field].trim():'';
    if(value&&(value.length>(field==='selector'?1000:240)||/[\x00-\x1f]/.test(value)))throw targetError('invalid_target',`Browser ${field} is invalid or too long.`);
    if(value)result[field]=value;
  }
  for(const field of ['index','controlIndex'])if(step[field]!==undefined){if(!Number.isInteger(step[field])||step[field]<0||step[field]>399)throw targetError('invalid_target',`Browser ${field} must be a nonnegative integer below 400.`);result[field]=step[field];}
  const described=result.selector||result.text||result.role||result.name||result.label;
  if(!described&&!result.ref&&result.controlIndex===undefined&&result.index!==undefined){result.controlIndex=result.index;delete result.index;}
  if(['click','fill'].includes(kind)&&!described&&!result.ref&&result.controlIndex===undefined)throw targetError('missing_target','Choose a ref or controlIndex from the returned controls, or supply a selector, visible text, role/name, or label.');
  if(kind==='fill'){
    if(typeof step.value!=='string'||step.value.length>4000)throw targetError('invalid_step','Browser fill value must be text under 4,000 characters.');result.value=step.value;
  }
  if(kind==='press'){if(typeof step.key!=='string'||!/^[A-Za-z0-9_+\-]{1,40}$/.test(step.key))throw targetError('invalid_step','Browser press key is invalid.');result.key=step.key;}
  return result;
}
function describeControl(element){
  if(!element.isConnected)return null;
  const style=getComputedStyle(element),rect=element.getBoundingClientRect();
  if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||rect.width<=2||rect.height<=2)return null;
  const clean=value=>String(value||'').replace(/\s+/g,' ').trim().slice(0,220);
  const tag=element.tagName.toLowerCase(),type=String(element.getAttribute('type')||'').toLowerCase();
  const labelledBy=(element.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>document.getElementById(id)?.textContent||'').join(' ');
  const label=clean(element.getAttribute('aria-label')||labelledBy||[...(element.labels||[])].map(node=>node.textContent).join(' '));
  const field=['input','textarea','select'].includes(tag)||element.isContentEditable;
  const text=clean(label||(tag==='input'&&['button','submit','reset'].includes(type)?element.value:field?(element.getAttribute('placeholder')||element.getAttribute('title')||''):(element.innerText||element.textContent||element.getAttribute('title'))));
  const role=element.getAttribute('role')||(tag==='button'?'button':tag==='a'?'link':tag==='select'?'combobox':tag==='textarea'||element.isContentEditable?'textbox':tag==='input'?(['button','submit','reset'].includes(type)?'button':['checkbox','radio'].includes(type)?type:'textbox'):'');
  const unique=selector=>{try{return document.querySelectorAll(selector).length===1;}catch{return false;}};
  let selector='';
  if(element.id&&unique('#'+CSS.escape(element.id)))selector='#'+CSS.escape(element.id);
  if(!selector)for(const attribute of ['data-testid','data-test','name','aria-label']){const value=element.getAttribute(attribute);if(value){const candidate=`${tag}[${attribute}="${CSS.escape(value)}"]`;if(unique(candidate)){selector=candidate;break;}}}
  if(!selector){const parts=[];let node=element;for(let depth=0;node?.nodeType===1&&depth<12;depth++,node=node.parentElement){const name=node.tagName.toLowerCase();const siblings=node.parentElement?[...node.parentElement.children].filter(sibling=>sibling.tagName===node.tagName):[node];parts.unshift(name+(siblings.length>1?`:nth-of-type(${siblings.indexOf(node)+1})`:''));const candidate=parts.join(' > ');if(unique(candidate)){selector=candidate;break;}}}
  const ancestor=element.closest('tr,li,fieldset,section,article,[role="row"],[role="group"]');
  const context=clean(ancestor?.getAttribute('aria-label')||ancestor?.querySelector('legend,h1,h2,h3,h4,th')?.textContent||'');
  return {tag,type,text,id:element.id||null,name:element.getAttribute('name')||null,autocomplete:element.getAttribute('autocomplete')||null,role,label,placeholder:clean(element.getAttribute('placeholder')),href:tag==='a'?element.href:null,selector,context,disabled:Boolean(element.disabled)||element.getAttribute('aria-disabled')==='true',readonly:Boolean(element.readOnly),ref:element.getAttribute('data-vanta-control-ref')||null};
}
function sameControl(a,b){return ['tag','type','text','id','name','role','label','placeholder','href','context'].every(key=>(a?.[key]??null)===(b?.[key]??null));}
async function controlEntries(page,{mark=false,visible=false}={}){
  const marker=await markCustomClickTargets(page);
  const handles=await page.locator(CONTROL_SELECTOR+`,[data-vanta-clickable="${marker}"]`).elementHandles(),entries=[];
  for(const [position,handle] of handles.entries()){
    if(position>=400||entries.length>=80){await handle.dispose();continue;}
    const descriptor=redactControl(await handle.evaluate(describeControl).catch(()=>null),visible);
    if(visible&&protectedControl(descriptor,true)){await handle.dispose();continue;}
    if(!descriptor){await handle.dispose();continue;}
    descriptor.index=entries.length;
    if(mark){descriptor.ref='control-'+randomUUID();await handle.evaluate((element,ref)=>element.setAttribute('data-vanta-control-ref',ref),descriptor.ref);}
    entries.push({descriptor,handle});
  }
  return entries;
}
async function markCustomClickTargets(page){
  const session=await page.context().newCDPSession(page),marker=randomUUID(),group='vanta-controls-'+marker;
  try{
    await page.locator('[data-vanta-clickable]').evaluateAll(elements=>elements.forEach(element=>element.removeAttribute('data-vanta-clickable')));
    // Chromium identifies registered click handlers, including listeners on
    // custom div/span controls. Read only node metadata; never invoke handlers
    // or expose JavaScript source/application state as page evidence.
    const snapshot=await session.send('DOMSnapshot.captureSnapshot',{computedStyles:[]}),nodes=snapshot.documents[0]?.nodes;
    for(const index of (nodes?.isClickable?.index||[]).slice(0,400)){
      const resolved=await session.send('DOM.resolveNode',{backendNodeId:nodes.backendNodeId[index],objectGroup:group});
      if(!resolved.object?.objectId)continue;
      await session.send('Runtime.callFunctionOn',{objectId:resolved.object.objectId,returnByValue:true,functionDeclaration:'function(marker,nativeSelector){if(!(this instanceof Element)||this.ownerDocument!==document||this.matches(nativeSelector)||this===document.body||this===document.documentElement)return;const style=getComputedStyle(this),rect=this.getBoundingClientRect();if(style.display!=="none"&&style.visibility!=="hidden"&&style.visibility!=="collapse"&&rect.width>2&&rect.height>2)this.setAttribute("data-vanta-clickable",marker);}',arguments:[{value:marker},{value:CONTROL_SELECTOR}]});
    }
    return marker;
  }finally{await session.send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{});await session.detach().catch(()=>{});}
}
async function disposeHandles(handles){await Promise.all(handles.map(handle=>handle.dispose().catch(()=>{})));}
async function visibleHandles(locator){const handles=await locator.elementHandles(),visible=[];for(const handle of handles){if(await handle.isVisible().catch(()=>false))visible.push(handle);else await handle.dispose();}return visible;}
async function interactiveTarget(page,step,action,state){
  const previous=action.previousSnapshot;
  // Older snapshots exposed a global index alongside selectors. Normalize that
  // mixed form only when both pieces identify exactly the same recorded item.
  if(step.index!==undefined&&previous?.controls&&!step.ref&&step.controlIndex===undefined){
    const item=previous.controls.find(control=>control.index===step.index);
    const hasLocator=step.selector||step.text||step.role||step.name||step.label;
    const matches=item&&(!step.selector||step.selector===item.selector)&&(!step.text||step.text===item.text)&&(!step.role||step.role===item.role)&&(!step.name||step.name===item.text||step.name===item.label)&&(!step.label||step.label===item.label);
    if(hasLocator&&matches){step={...step,controlIndex:step.index};delete step.index;}
  }
  const byReference=Boolean(step.ref)||step.controlIndex!==undefined;
  let expected;
  if(byReference){
    if(!previous||!Array.isArray(previous.controls))throw targetError('snapshot_required','This action refers to a snapshot control. Choose a ref or controlIndex from the fresh controls returned here.');
    expected=step.ref?previous.controls.find(item=>item.ref===step.ref):previous.controls.find(item=>item.index===step.controlIndex);
    if(!expected)throw targetError('stale_target','That control is not present in the supplied snapshot. Choose a control from the fresh snapshot.');
    if(!snapshotPageMatches(previous,page,state)||(state.persistent&&previous.documentId&&previous.documentId!==state.documentId))throw targetError('stale_target','The page changed since that control was observed. Choose a control from the fresh snapshot.');
  }
  const deadline=Date.now()+asNumber(action.targetTimeoutMs,2500,200,5000);let lastCode='target_not_found',lastMessage='The requested control is not visible on this page.';
  for(;;){
    let handles=[];
    try{
      if(byReference){
        if(!snapshotPageMatches(previous,page,state)||(state.persistent&&previous.documentId&&previous.documentId!==state.documentId))throw targetError('stale_target','The page changed while waiting for that control. Choose a control from the fresh snapshot.');
        const retained=expected.ref?await page.locator(`[data-vanta-control-ref=${JSON.stringify(expected.ref)}]`).count():0;
        if(retained>1)throw targetError('ambiguous_target','The observed control reference was duplicated in the page. Choose a fresh control ref.');
        const entries=await controlEntries(page,{visible:state.visible}),marked=entries.filter(item=>item.descriptor.ref===expected.ref);
        if(marked.some(item=>!sameControl(item.descriptor,expected))){await disposeHandles(entries.map(item=>item.handle));throw targetError('stale_target','The observed control changed identity. Choose its current ref from the fresh snapshot.');}
        // If the original element still exists but is hidden, do not silently
        // retarget a visible lookalike. Rebinding is only for a removed element.
        const matches=retained?marked:entries.filter(item=>sameControl(item.descriptor,expected));
        handles=matches.map(item=>item.handle);await disposeHandles(entries.filter(item=>!handles.includes(item.handle)).map(item=>item.handle));
      }else{
        let locator;
        if(step.selector)locator=page.locator(step.selector);
        else if(step.role)locator=page.getByRole(step.role,{...(step.name||step.text?{name:step.name||step.text,exact:true}:{})});
        else if(step.label)locator=page.getByLabel(step.label,{exact:true});
        else if(step.text||step.name){
          const entries=await controlEntries(page,{visible:state.visible}),wanted=step.text||step.name;
          handles=entries.filter(item=>[item.descriptor.text,item.descriptor.label].includes(wanted)).map(item=>item.handle);
          await disposeHandles(entries.filter(item=>!handles.includes(item.handle)).map(item=>item.handle));
          if(!handles.length)locator=page.getByText(wanted,{exact:true});
        }
        if(locator)handles=await visibleHandles(locator);
        if(step.index!==undefined){const chosen=handles[step.index];await disposeHandles(handles.filter(handle=>handle!==chosen));handles=chosen?[chosen]:[];}
      }
      if(handles.length===1){
        const handle=handles[0],meta=redactControl(await handle.evaluate(describeControl),state.visible);
        if(!meta){await handle.dispose();handles=[];}
        else{
          if(byReference&&!sameControl(meta,expected)){await handle.dispose();handles=[];throw targetError('stale_target','The selected control changed identity before the action. Choose its current ref.');}
          if(protectedControl(meta,state.visible)){await handle.dispose();handles=[];throw targetError('protected_control','Browser automation does not handle file uploads, passwords or sign-in verification fields. Sign in manually in the visible browser.');}
          if(meta.disabled){lastCode='disabled_target';lastMessage='The selected control is currently disabled.';await handle.dispose();handles=[];}
          else if(step.kind==='fill'&&meta.readonly){await handle.dispose();handles=[];throw targetError('readonly_target','The selected field is read-only.');}
          else return {locator:handle,meta};
        }
      }
      if(handles.length>1){lastCode='ambiguous_target';lastMessage='More than one visible control matches. Choose its ref from the fresh snapshot, or provide an explicit match index.';}
    }catch(error){await disposeHandles(handles);if(error.targetCode)throw error;throw targetError('invalid_target',String(error.message||error).slice(0,500));}
    await disposeHandles(handles);
    if(Date.now()>=deadline)throw targetError(lastCode,lastMessage);
    await page.waitForTimeout(100);
  }
}
async function interactiveResult(page,action,state,auth,steps=[]){
  auth=state.visible?(auth||await authenticationCheckpoint(page)):null;
  const entries=await controlEntries(page,{mark:true,visible:state.visible}),controls=entries.map(item=>item.descriptor);await disposeHandles(entries.map(item=>item.handle));
  const title=(await page.title()).slice(0,200),visibleText=auth?.required?'':(await page.locator('body').innerText()).replace(/\s+/g,' ').trim().slice(0,6000);
  const screenshotAttempts=[],identity=pageHash(page.url()),documentId=state.documentId;
  let image=null,screenshotError=null;
  try{
    await mkdir(path.dirname(action.output),{recursive:true});
    for(const [attempt,timeout]of [12000,8000].entries()){
      const mode=attempt?'current_frame_retry':'current_frame';
      try{
        if(page.isClosed()||state.documentId!==documentId||pageHash(page.url())!==identity)throw Error('The loaded document changed before screenshot capture completed. Inspect its current state; no navigation or input was repeated.');
        if(attempt&&state.visible)auth=await authenticationCheckpoint(page);
        // Finishing animations can trigger page handlers. Observe the current
        // frame without finishing/cancelling animations or repeating inputs.
        await page.screenshot({path:action.output,type:'png',fullPage:false,scale:'css',animations:'allow',timeout,...(auth?.masks?.length?{mask:auth.masks}:{})});
        const captured=await readFile(action.output);
        if(state.documentId!==documentId||pageHash(page.url())!==identity)throw Error('The loaded document changed during screenshot capture. The image was not accepted as a current observation.');
        if(captured.length<24||captured.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Screenshot capture did not produce a valid PNG.');
        image=captured;screenshotError=null;screenshotAttempts.push({mode,success:true});break;
      }catch(error){
        screenshotError=workerError(error,state.visible).error;screenshotAttempts.push({mode,success:false,error:screenshotError});
        const timeoutError=error.name==='TimeoutError'||/page\.screenshot:.*Timeout \d+ms exceeded/i.test(String(error.message||error));
        if(attempt||!timeoutError)break;
      }
    }
  }catch(error){screenshotError=workerError(error,state.visible).error;screenshotAttempts.push({mode:'current_frame',success:false,error:screenshotError});}
  const screenshotCaptured=Boolean(image),completedSteps=steps.filter(step=>step.status==='completed').length;
  if(screenshotCaptured)state.pendingSnapshot=null;
  else state.pendingSnapshot={completedSteps:completedSteps||state.pendingSnapshot?.completedSteps||0};
  return {url:state.visible?publicBrowserURL(page.url()):page.url(),documentId:state.documentId,snapshotId:screenshotCaptured?randomUUID():null,title,visibleText:auth?.required?'Manual sign-in or verification is required in the visible Vanta browser. Credential field values are not read.':visibleText,controls,controlsLimit:80,screenshotCaptured,screenshotAttempts,screenshotError,screenshot:screenshotCaptured?action.output:null,imageBase64:image&&image.length<=3_500_000?image.toString('base64'):null,imageBytes:image?.length||0,completedSteps,
    ...(!screenshotCaptured?{status:'needs_snapshot',success:false,recoverable:true,code:'screenshot_failed',message:'The browser actions are recorded, but screenshot capture failed. No fresh image is available.',guidance:'Do not replay completed or uncertain actions. Request an observation with steps:[] in this same browser session before choosing any remaining action.'}:{}),
    ...(state.visible?{visible:true,browserMode:'managed',profilePersistent:true,loginVerified:false,authResolved:!auth.required,authCheckpoint:{required:auth.required,kind:auth.kind,visibleFields:auth.visibleFields},pageIdentityHash:pageHash(page.url()),urlVerified:true,urlSource:'playwright-page',observedOrigin:new URL(page.url()).origin,observedHostname:new URL(page.url()).hostname}:{} )};
}

async function loginHandoff(page,action,state,steps=[],auth){
  const output=await interactiveResult(page,action,state,auth,steps);
  return loginBrowserResult(output,state,steps);
}
function loginBrowserResult(output,state,steps=[]){
  if(state.httpBlock)return blockedBrowserResult(output,state,steps);
  return {...output,status:'needs_login',success:false,recoverable:true,steps,code:'manual_login_required',message:'Sign in or complete verification yourself in the visible Vanta browser window, then continue this same browser session. Vanta did not enter credentials or execute the remaining requested steps. Earlier completed steps are retained and must not be replayed.',guidance:'Complete sign-in in the Vanta browser, then inspect again. Opening a browser or seeing no login fields does not prove account access or completed domain changes.',failedRequests:state.failedRequests,errors:state.logs};
}
function blockedBrowserResult(output,state,steps=[]){
  const blocked=state.httpBlock;
  return {...output,status:blocked.httpStatus?'blocked':'needs_attention',success:false,recoverable:true,steps,code:'document_http_unverified',httpStatus:blocked.httpStatus||null,...(typeof blocked.retryAfter==='string'?{retryAfter:blocked.retryAfter}:{}),error:blocked.error,httpResponseURL:blocked.url||null,httpResponseAppliesToCurrentURL:blocked.pageIdentityHash===output.pageIdentityHash,
    message:(blocked.httpStatus?'The account page returned HTTP '+blocked.httpStatus+'.':'The account page returned no verifiable document response.')+' No remaining automation steps were executed. Handle the provider’s error or challenge yourself in the visible Vanta browser. Continue after an actual successful document response; the same failed navigation is not retried automatically.',
    guidance:'An open page, a changed URL or absent login fields does not clear the recorded HTTP error. Earlier completed steps remain recorded; do not replay them.',failedRequests:state.failedRequests,errors:state.logs};
}
async function blockedBrowserHandoff(page,action,state,steps=[]){return blockedBrowserResult(await interactiveResult(page,action,state,null,steps),state,steps);}


// Chromium emits non-interlaced RGB/RGBA PNGs. Decode their lossless pixel rows
// locally; no image service, source upload, or browser canvas taint bypass is used.
function auditPng(bytes){
  if(bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Rendered contrast capture is not a PNG.');
  let width,height,channels,offset=8;const compressed=[];
  while(offset+12<=bytes.length){const size=bytes.readUInt32BE(offset),kind=bytes.toString('ascii',offset+4,offset+8),data=bytes.subarray(offset+8,offset+8+size);if(offset+12+size>bytes.length)throw Error('Incomplete contrast PNG.');if(kind==='IHDR'){width=data.readUInt32BE(0);height=data.readUInt32BE(4);channels=data[9]===2?3:data[9]===6?4:0;if(data[8]!==8||!channels||data[12]!==0)throw Error('Unsupported contrast PNG encoding.');}else if(kind==='IDAT')compressed.push(data);else if(kind==='IEND')break;offset+=size+12;}
  if(!width||!height||!channels)throw Error('Missing contrast PNG dimensions.');const stride=width*channels,raw=inflateSync(Buffer.concat(compressed));if(raw.length!==(stride+1)*height)throw Error('Invalid contrast PNG row length.');const pixels=Buffer.allocUnsafe(stride*height);
  const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
  for(let y=0;y<height;y++){const filter=raw[y*(stride+1)];if(filter>4)throw Error('Unsupported contrast PNG filter.');for(let x=0;x<stride;x++){const left=x>=channels?pixels[y*stride+x-channels]:0,up=y?pixels[(y-1)*stride+x]:0,corner=y&&x>=channels?pixels[(y-1)*stride+x-channels]:0,predict=filter===0?0:filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):paeth(left,up,corner);pixels[y*stride+x]=(raw[y*(stride+1)+1+x]+predict)&255;}}
  return {width,height,channels,pixels};
}
async function renderedContrast(page,output){
  const stateKey='__vantaContrast_'+randomUUID().replaceAll('-','');let original,outcome,candidateCount=null;
  try{
    const collection=await page.evaluate(async key=>{
      const saved=new Map(),computed=new Map(),animations=[],targets=[];window[key]={saved,computed,animations,targets,all:[]};
      for(const animation of document.getAnimations()){animations.push({animation,time:animation.currentTime,state:animation.playState});try{if(Number.isFinite(animation.effect?.getComputedTiming().endTime))animation.finish();else animation.pause();}catch{}}
      // pause() becomes effective on the next animation frame; collect geometry only after it settles.
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const all=[...document.querySelectorAll('html,body,body *')].filter(el=>el instanceof HTMLElement);
      for(const el of all){saved.set(el,el.getAttribute('style'));const s=getComputedStyle(el);computed.set(el,{backgroundClip:s.backgroundClip,webkitBackgroundClip:s.webkitBackgroundClip,backgroundColor:s.backgroundColor,backgroundImage:s.backgroundImage,borderColor:s.borderColor,outlineColor:s.outlineColor,boxShadow:s.boxShadow,textShadow:s.textShadow});el.style.setProperty('transition','none','important');}
      const selector=el=>el.id?'#'+CSS.escape(el.id):el.tagName.toLowerCase()+[...el.classList].slice(0,3).map(value=>'.'+CSS.escape(value)).join('');
      // Unfiltered foreground RGBA is independent of font antialiasing. Measure its
      // real backdrop; clipped/composited ink instead needs resolved glyph interiors.
      let hidden=0;
      for(const el of all){if(!['P','SPAN','A','BUTTON','LABEL','H1','H2','H3','H4'].includes(el.tagName))continue;const style=getComputedStyle(el),rect=el.getBoundingClientRect(),nodes=[...el.childNodes].filter(node=>node.nodeType===3&&node.textContent.trim().length>3);if(!nodes.length||style.display==='none'||style.visibility!=='visible'||!rect.width||!rect.height)continue;let visible=true;for(let node=el;node;node=node.parentElement)if(Number(getComputedStyle(node).opacity)===0){visible=false;break;}if(!visible){hidden++;continue;}
        const rects=[];for(const node of nodes){const range=document.createRange();range.selectNodeContents(node);for(const r of range.getClientRects())if(r.width&&r.height)rects.push({x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height});}
        const fontSize=parseFloat(style.fontSize),large=fontSize>=24||fontSize>=18.6667&&Number(style.fontWeight)>=700;let foregroundRgba=null,unmodified=style.backgroundClip!=='text'&&style.webkitBackgroundClip!=='text';for(let node=el;node;node=node.parentElement){const s=getComputedStyle(node);if(Number(s.opacity)!==1||s.filter!=='none'||s.mixBlendMode!=='normal')unmodified=false;}if(unmodified){const match=(style.webkitTextFillColor||style.color).match(/^rgba?\(([^)]+)\)$/);if(match){const c=match[1].split(/[,\s/]+/).filter(Boolean).map(Number);if(c.length>=3&&c.every(Number.isFinite))foregroundRgba=[...c.slice(0,3),c[3]??1];}}targets.push({el,nodes,selector:selector(el),text:nodes.map(node=>node.textContent).join(' ').trim().slice(0,100),rects,foregroundRgba,requiredRatio:large?3:4.5});
      }
      const signature=()=>JSON.stringify([document.documentElement.scrollWidth,document.documentElement.scrollHeight,targets.map(item=>[item.el.isConnected,item.nodes.map(node=>node.textContent),item.nodes.map(node=>{const r=document.createRange();r.selectNodeContents(node);return [...r.getClientRects()].map(rect=>[rect.x,rect.y,rect.width,rect.height]);})])]);
      window[key]={saved,computed,animations,targets,all,signature,originalSignature:signature()};return {targets:targets.map(({el,nodes,...item})=>item),hidden,width:innerWidth,height:document.documentElement.scrollHeight};
    },stateKey);
    candidateCount=collection.targets.length;
    original=await page.screenshot({type:'png',fullPage:true,animations:'allow',timeout:20000});
    const capture=async mode=>{
      await page.evaluate(({key,mode})=>{const state=window[key];if(!state)throw Error('Contrast capture state was lost.');
        for(const el of state.all){const s=state.computed.get(el);for(const [property,value]of [['background-color',s.backgroundColor],['background-image',s.backgroundImage],['border-color',s.borderColor],['outline-color',s.outlineColor],['box-shadow',s.boxShadow],['text-shadow',s.textShadow]])el.style.setProperty(property,value,'important');
          if(mode!=='hidden'){el.style.setProperty('opacity','1','important');el.style.setProperty('filter','none','important');el.style.setProperty('backdrop-filter','none','important');el.style.setProperty('mix-blend-mode','normal','important');el.style.setProperty('text-shadow','none','important');}}
        for(const target of state.targets){const {el}=target,s=state.computed.get(el),clipped=s.backgroundClip==='text'||s.webkitBackgroundClip==='text';el.style.setProperty('color',mode==='hidden'?'transparent':mode==='black'?'rgb(0,0,0)':'rgb(255,255,255)','important');el.style.setProperty('-webkit-text-fill-color',mode==='hidden'?'transparent':mode==='black'?'rgb(0,0,0)':'rgb(255,255,255)','important');if(clipped){el.style.setProperty('background-image','none','important');el.style.setProperty('background-color','transparent','important');}}
        const before=JSON.parse(state.originalSignature),after=JSON.parse(state.signature()),sameTarget=(a,b)=>a&&b&&a[0]===b[0]&&JSON.stringify(a[1])===JSON.stringify(b[1])&&a[2].length===b[2].length&&a[2].every((rects,i)=>rects.length===b[2][i].length&&rects.every((r,j)=>r.every((v,k)=>Math.abs(v-b[2][i][j][k])<=.001))),index=before[2].findIndex((value,i)=>!sameTarget(value,after[2][i]));if(before[0]!==after[0]||before[1]!==after[1]||index>=0)throw Error('Page text or layout changed during rendered contrast capture ('+mode+'); '+(index<0?'document dimensions '+JSON.stringify([before.slice(0,2),after.slice(0,2)]):state.targets[index].selector+' '+JSON.stringify([before[2][index],after[2][index]])));
      },{key:stateKey,mode});
      return auditPng(await page.screenshot({type:'png',fullPage:true,animations:'allow',timeout:20000}));
    };
    const normal=auditPng(original),background=await capture('hidden'),black=await capture('black'),white=await capture('white');
    for(const frame of [background,black,white])if(frame.width!==normal.width||frame.height!==normal.height)throw Error('Page size changed during rendered contrast capture.');
    const scale=normal.width/collection.width,problems=[],review=[],measurements=[];let measured=0,failed=0;
    const lum=rgb=>rgb.reduce((sum,v,index)=>{const c=v/255;return sum+(c<=.04045?c/12.92:((c+.055)/1.055)**2.4)*[.2126,.7152,.0722][index];},0);
    const pixel=(frame,x,y)=>{const i=(y*frame.width+x)*frame.channels;return [frame.pixels[i],frame.pixels[i+1],frame.pixels[i+2]];};
    for(const target of collection.targets){let worst=null,samples=0;const seen=new Set();for(const rect of target.rects){const left=Math.max(0,Math.floor(rect.x*scale)),right=Math.min(normal.width,Math.ceil((rect.x+rect.width)*scale)),top=Math.max(0,Math.floor(rect.y*scale)),bottom=Math.min(normal.height,Math.ceil((rect.y+rect.height)*scale));for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){const at=y*normal.width+x;if(seen.has(at))continue;seen.add(at);const k=pixel(black,x,y),w=pixel(white,x,y);const full=(xx,yy)=>xx>=0&&yy>=0&&xx<normal.width&&yy<normal.height&&pixel(black,xx,yy).every((value,index)=>pixel(white,xx,yy)[index]-value===255);if(target.foregroundRgba?!k.some((value,index)=>w[index]-value>0):!full(x,y)||!full(x-1,y)||!full(x+1,y)||!full(x,y-1)||!full(x,y+1))continue;const backdrop=pixel(background,x,y),foreground=target.foregroundRgba?target.foregroundRgba.slice(0,3).map((value,index)=>value*target.foregroundRgba[3]+backdrop[index]*(1-target.foregroundRgba[3])):pixel(normal,x,y),f=lum(foreground),b=lum(backdrop),ratio=(Math.max(f,b)+.05)/(Math.min(f,b)+.05);samples++;if(!worst||ratio<worst.ratio)worst={ratio,foreground,background:backdrop,sample:{x:x/scale,y:y/scale}};}}
      if(!worst){review.push({selector:target.selector,text:target.text,reason:'No fully covered text-interior pixels could be isolated at this browser scale; antialiased edge pixels were not treated as foreground colors.'});continue;}
      measured++;const record={selector:target.selector,text:target.text,...worst,requiredRatio:target.requiredRatio,sampledPixels:samples,method:target.foregroundRgba?'rendered-background-css-foreground':'rendered-glyph-interior'};measurements.push(record);if(worst.ratio<target.requiredRatio){failed++;problems.push({type:'low-contrast',...record,message:`${target.selector} text ${JSON.stringify(target.text)} rendered contrast ${worst.ratio.toFixed(2)}:1 (requires ${target.requiredRatio}:1)`});}
    }
    outcome={original,problems,contrastReview:review,contrastMeasurements:measurements,contrastChecks:{measured,unmeasured:review.length,failed,hidden:collection.hidden,method:'lossless rendered backgrounds with computed unaffected foreground colors; composited/clipped ink uses fully covered glyph interiors with a one-device-pixel edge inset',scope:'Current stable rendered state at this viewport; not complete accessibility compliance.'}};return outcome;
  }catch(error){outcome={original,problems:[],contrastReview:[{selector:'document',affectedElements:candidateCount,reason:'Rendered contrast measurement unavailable: '+String(error.message||error)}],contrastMeasurements:[],contrastChecks:{measured:0,unmeasured:candidateCount??1,failed:0,method:'rendered capture incomplete; no contrast pass inferred'}};return outcome;}
  // Flush Chromium's dirty CSSOM serialization before removing an originally absent
  // style attribute; otherwise getAttribute can resurrect an empty style="".
  finally{const restored=await page.evaluate(async key=>{const state=window[key];if(!state)return false;for(const [el,value]of state.saved){el.style.cssText='';void el.getAttribute('style');if(value===null)el.removeAttribute('style');else el.setAttribute('style',value);}for(const {animation,time,state:playState}of state.animations){try{animation.currentTime=time;if(playState==='running')animation.play();else if(playState==='paused')animation.pause();}catch{}}await new Promise(requestAnimationFrame);for(const [el,value]of state.saved){el.style.cssText='';void el.getAttribute('style');if(value===null)el.removeAttribute('style');else el.setAttribute('style',value);}const mismatches=[...state.saved].filter(([el,value])=>el.getAttribute('style')!==value).map(([el,value])=>({tag:el.tagName,id:el.id,expected:value,actual:el.getAttribute('style')}));delete window[key];return {restored:mismatches.length===0,mismatches};},stateKey).catch(error=>({restored:false,error:String(error.message||error)}));if(outcome){outcome.contrastChecks.stylesRestored=restored?.restored===true;if(!outcome.contrastChecks.stylesRestored)outcome.contrastChecks.restoreDiagnostics=restored;}}
}

async function run(action,session=null){
  const interactive=action.kind==='interactive';
  const allowLocal=action.kind==='visual'||(interactive&&action.local===true);
  let url=allowLocal?checkLocal(action.url):await checkPublic(action.url);
  const state=interactive&&session?session:{},persistent=Boolean(interactive&&session);state.persistent=persistent;
  const visible=action.visible===true;
  if(visible&&!persistent)throw Error('A visible account browser requires a persistent interactive session.');
  const profile=visible?await visibleProfile(action):null;
  if(state.closing)throw Error('Browser session is closing.');
  if(state.browser&&state.visible!==undefined&&state.visible!==visible)throw Error('Browser visibility mode changed. Connect the intended browser session before continuing.');
  let browser=state.browser?.isConnected()?state.browser:null;
  if(!browser&&visible){
    const executablePath=await visibleExecutable();
    try{const context=await chromium.launchPersistentContext(profile,{headless:false,executablePath,viewport:{width:asNumber(action.width,1440,320,2560),height:asNumber(action.height,900,360,1600)},deviceScaleFactor:2,acceptDownloads:false,serviceWorkers:'block',ignoreHTTPSErrors:false,args:['--disable-background-networking','--no-first-run']});state.context=context;state.visibleRouting=false;browser=context.browser()||{isConnected:()=>state.context===context,close:()=>context.close()};context.on('close',()=>{if(state.context===context){const human=!state.closing;state.context=null;state.page=null;state.loaded=false;state.closing=true;if(human){process.stdin.destroy();setImmediate(()=>process.exit(0));}}});}
    catch(error){throw Object.assign(Error('The visible Vanta account browser could not start: '+String(error.message||error).replace(/wss?:\/\/\S+/gi,'[browser control endpoint redacted]').slice(0,700)),{status:'needs_setup',recoverable:true,code:'VISIBLE_BROWSER_START_FAILED'});}
  }
  if(!browser)browser=await chromium.launch({headless:true,executablePath:process.env.VANTA_CHROMIUM_EXECUTABLE || undefined,args:['--disable-background-networking','--no-first-run']});
  state.visible=visible;
  state.browser=browser;
  if(state.closing){await browser.close();throw Error('Browser session closed during startup.');}
  state.logs??=[];state.logs.length=0;state.failedRequests=0;
  state.networkFailures=[];state.blockedResources=[];state.consoleErrors=[];state.policyBlocks=new WeakMap();
  const logs=state.logs;
  const policy=state.policy??={};if(!visible||!action.preserveCurrentPage||!state.loaded)Object.assign(policy,{allowLocal,origin:url.origin,accountFamily:visible?accountFamily(url.hostname):null});
  try {
    let page=state.page;
    if(!page||page.isClosed()){
      const context=visible?state.context:await browser.newContext({viewport:{width:asNumber(action.width,1440,320,2560),height:asNumber(action.height,900,360,1600)},deviceScaleFactor:2,acceptDownloads:false,serviceWorkers:'block',ignoreHTTPSErrors:false});
      page=visible?context.pages().find(page=>!page.isClosed())||await context.newPage():await context.newPage();state.page=page;state.loaded=false;state.documentId=randomUUID();
      page.setDefaultTimeout(4000);
      page.on('framenavigated',frame=>{if(frame===page.mainFrame()){state.documentId=randomUUID();if(visible)commitMainDocumentResponse(state,page);}});
      page.on('pageerror',e=>{if(logs.length<20)logs.push(visible?'The visible account page reported a JavaScript error. Inspect its visible state for the provider message.':String(e.message).slice(0,300));});
      page.on('console',message=>{if(message.type()==='error'&&logs.length<20){const text=visible?'The visible account page reported a browser console error.':String(message.text()).slice(0,500);logs.push(text);const location=message.location();state.consoleErrors.push({message:text,url:publicBrowserURL(location.url),line:location.lineNumber,column:location.columnNumber});}});
      page.on('requestfailed',request=>{state.failedRequests++;if(state.networkFailures.length<40)state.networkFailures.push({url:publicBrowserURL(request.url()),resourceType:request.resourceType(),error:request.failure()?.errorText||'Request failed',...(state.policyBlocks.get(request)||{})});});
      page.on('response',response=>{if(visible||action.kind==='scrape')observeMainDocumentResponse(state,page,response);if(policy.allowLocal&&response.status()>=400&&logs.length<20)logs.push(`HTTP ${response.status()}: ${response.url().slice(0,300)}`);});
      const routeOwner=visible?context:page;
      if(!visible||!state.visibleRouting)await routeOwner.route('**/*',async route=>{
      const raw=route.request().url();
      try {
        if(/^data:|^blob:/i.test(raw))return route.continue();
        if(policy.allowLocal) {
          // During a preview audit permit same-origin local resources only.
          const resource=new URL(raw);
          if(resource.origin!==policy.origin) throw Error('Cross-origin resource blocked in local preview.');
        } else {
          await checkPublic(raw);
        }
        if(route.request().isNavigationRequest() && (route.request().frame()===page.mainFrame()||visible&&route.request().frame().parentFrame?.()===null)) {
          const target = new URL(raw);
          if(!policy.allowLocal && (visible?!permittedVisibleNavigation(target,policy):target.origin!==policy.origin))throw Error('Cross-origin document navigation blocked.');
        }
        await route.continue();
      } catch(error){const detail={blockedBy:'vanta-browser-policy',reason:String(error.message||error).slice(0,300)};state.policyBlocks.set(route.request(),detail);if(state.blockedResources.length<40)state.blockedResources.push({url:publicBrowserURL(raw),resourceType:route.request().resourceType(),...detail});await route.abort('blockedbyclient').catch(()=>{});}
      });
      if(visible)state.visibleRouting=true;
    }
    if(visible&&action.preserveCurrentPage&&state.loaded){
      const current=allowLocal?checkLocal(page.url()):await checkPublic(page.url());
      if(policy.allowLocal?current.origin!==policy.origin:!permittedVisibleNavigation(current,policy))throw targetError('unexpected_navigation','The visible browser is on an origin outside this requested account workflow. No page contents or controls were read. Connect the intended page explicitly.');
      url=current;
    }
    const reuse=persistent&&state.loaded&&(visible&&action.preserveCurrentPage||url.href===state.requestedUrl||url.href===page.url());
    if(!reuse){
      state.loaded=false;
      const response=await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:asNumber(action.timeoutMs,20000,2000,40000)});
      if(visible){
        if(response)observeMainDocumentResponse(state,page,response,{fromGoto:true});
        else state.httpBlock={httpStatus:null,url:publicBrowserURL(page.url()),pageIdentityHash:pageHash(page.url()),error:'Page preview returned no verifiable document response'};
      }else if (!response || response.status()>=400){
        const httpStatus=response?.status(),retryAfter=response?.headers?.()['retry-after'];
        throw Object.assign(Error(`Page preview returned HTTP ${httpStatus||'unknown'}`),{...(Number.isInteger(httpStatus)?{httpStatus}:{}),...(typeof retryAfter==='string'?{retryAfter:retryAfter.slice(0,200)}:{})});
      }
      state.loaded=true;
    }
    state.requestedUrl=url.href;
    // Give client-side pages time to hydrate; bound total time.
    await page.waitForTimeout(asNumber(action.settleMs,reuse?0:700,0,3000));
    if(visible)await page.bringToFront();
    if (action.kind==='scrape') {
      const capturedUrl=await checkPublic(page.url());
      if(capturedUrl.origin!==url.origin)throw Error('Cross-origin document navigation blocked.');
      const receipt=state.navigationResponse,httpStatus=receipt?.pageIdentityHash===pageHash(capturedUrl.href)?receipt.httpStatus:null;
      if(httpStatus>=400)throw Object.assign(Error(`Page preview returned HTTP ${httpStatus}`),{httpStatus,...(typeof receipt.retryAfter==='string'?{retryAfter:receipt.retryAfter}:{})});
      const captured=await page.evaluate(captureRenderedTables,maxTableBytes);
      if(captured.challengeSignal)throw Object.assign(Error('The loaded page displays an explicit access challenge. No research content was captured.'),{code:'ACCESS_CHALLENGE',accessChallenge:true,challengeSignal:captured.challengeSignal,httpStatus});
      const originalHtml=await page.content(),html=originalHtml.slice(0,maxHtml);
      const doc=new JSDOM(html,{url:capturedUrl.href});
      const parsed=new Readability(doc.window.document,{charThreshold:30,keepClasses:false}).parse();
      const fallback=doc.window.document.querySelector('main,article,[role=main]') || doc.window.document.body;
      fallback?.querySelectorAll('script,style,noscript,nav,footer,header,aside,form,iframe,[role=navigation],[aria-label*=advertisement],.advertisement,.ads,.cookie-banner').forEach(e=>e.remove());
      const originalConverted=String(parsed?.content||fallback?.innerHTML||''),converted=originalConverted.slice(0,maxHtml);
      const originalMarkdown=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-'}).turndown(converted).trim(),markdown=originalMarkdown.slice(0,maxMarkdown);
      if(!markdown || markdown.length<30)throw Error('No useful documentation content extracted.');
      const markdownComplete=originalHtml.length<=maxHtml&&originalConverted.length<=maxHtml&&originalMarkdown.length<=maxMarkdown;
      const captureLimitations=['Tables cover currently rendered semantic HTML tables in the loaded main document, including rows outside the viewport. Hidden elements, frames, shadow DOM, div-based grids, and rows absent because of pagination or virtualization are not inferred. Markdown is a readability conversion and may omit page sections; markdownComplete describes size truncation only.'];
      if(!captured.tableCapture.visibleTables)captureLimitations.push('No visible semantic HTML tables were found; no table rows were inferred from other page content.');
      if(!captured.tablesComplete)captureLimitations.push(`Table capture reached the ${maxTableBytes}-byte limit. Only a prefix of whole rows was retained; visible and captured counts are reported separately.`);
      if(originalHtml.length>maxHtml)captureLimitations.push(`HTML input was truncated at ${maxHtml} characters before Markdown conversion.`);
      if(originalConverted.length>maxHtml)captureLimitations.push(`Selected HTML was truncated at ${maxHtml} characters before Markdown conversion.`);
      if(originalMarkdown.length>maxMarkdown)captureLimitations.push(`Markdown output was truncated at ${maxMarkdown} characters.`);
      return {url:capturedUrl.href,requestedUrl:url.href,httpStatus,title:String(parsed?.title||await page.title()||capturedUrl.hostname).slice(0,220),markdown,characters:markdown.length,extraction:{schema:1,tables:captured.tables,tablesComplete:captured.tablesComplete,markdownComplete},tableCapture:captured.tableCapture,captureLimitations,failedRequests:state.failedRequests,errors:logs};
    }
    if(action.kind==='interactive'){
      if(typeof action.output!=='string'||!path.isAbsolute(action.output))throw Error('Interactive browser output path is invalid.');
      if(visible&&state.httpBlock)return await blockedBrowserHandoff(page,action,state);
      if(visible){const auth=await authenticationCheckpoint(page);if(auth.required)return await loginHandoff(page,action,state,[],auth);}
      if(action.research){
        const adapter=await import('./captcha-demo-worker.mjs');
        const result=action.research.response===undefined?await adapter.inspectExistingChallenge(page,action.research.demo,state.documentId):await adapter.actExistingChallenge(page,action.research.demo,action.research.response,state.documentId);
        const output=await interactiveResult(page,action,state);
        if(visible&&state.httpBlock)return blockedBrowserResult(output,state);
        if(!output.screenshotCaptured)return {...result,...output,steps:[],research:true};
        return {...output,...result,status:'completed',success:true,steps:[],research:true};
      }
      const requested=action.steps??[];
      if(!Array.isArray(requested)||requested.length>10)throw Error('Browser automation accepts 0-10 bounded steps; omit steps to inspect the page.');
      if(state.pendingSnapshot){
        const priorCompletedSteps=state.pendingSnapshot.completedSteps,output=await interactiveResult(page,action,state);
        if(visible&&state.httpBlock)return {...blockedBrowserResult(output,state),priorCompletedSteps};
        if(output.authCheckpoint?.required)return {...loginBrowserResult(output,state),priorCompletedSteps};
        const skippedInput=output.screenshotCaptured&&requested.length>0;
        return {...output,...(output.screenshotCaptured?{status:skippedInput?'needs_target':'completed',success:!skippedInput,recoverable:Boolean(skippedInput)}:{}),steps:[],priorCompletedSteps,
          ...(skippedInput?{code:'observation_required',message:'The previous screenshot failed. A fresh observation was captured without repeating any requested input.',guidance:'Inspect this observation, retain earlier completed actions, and request only the remaining intended steps.'}:{}),failedRequests:state.failedRequests,errors:logs};
      }
      const steps=[];let failure=null;
      for(const [index,rawStep] of requested.entries()){
        let step,locator,attempted=false;
        try{
          if(state.closing||page.isClosed())throw Error('Browser session closed before this action.');
          step=interactiveStep(rawStep);
          if(step.kind==='wait'){await page.waitForTimeout(step.ms);steps.push({index,kind:step.kind,status:'completed'});continue;}
          const hasTarget=step.selector||step.text||step.ref||step.role||step.name||step.label||step.controlIndex!==undefined;
          if(step.kind==='press'&&!hasTarget){attempted=true;await page.keyboard.press(step.key);}
          else{
            ({locator}=await interactiveTarget(page,step,action,state));
            attempted=true;
            if(step.kind==='press'){await locator.focus();await locator.press(step.key,{timeout:4000});}
            else if(step.kind==='fill')await locator.fill(step.value,{timeout:4000});
            else await locator.click({timeout:4000});
          }
          steps.push({index,kind:step.kind,status:'completed'});
          if(step.kind==='click'||step.kind==='press')await page.waitForTimeout(180);
          if(visible&&state.httpBlock)return await blockedBrowserHandoff(page,action,state,steps);
          if(visible){const auth=await authenticationCheckpoint(page);if(auth.required)return await loginHandoff(page,action,state,steps,auth);}
        }catch(error){
          if(state.closing||page.isClosed())throw error;
          failure={index,kind:step?.kind||String(rawStep?.kind||'unknown'),code:error.targetCode||'action_uncertain',message:String(error.message||error).slice(0,700),actionMayHaveOccurred:attempted};
          steps.push({index,kind:failure.kind,status:attempted?'uncertain':'not_performed'});break;
        }finally{await locator?.dispose().catch(()=>{});}
      }
      const finalAuth=visible?await authenticationCheckpoint(page):null;
      if(finalAuth?.required)return await loginHandoff(page,action,state,steps,finalAuth);
      const output=await interactiveResult(page,action,state,finalAuth,steps);
      if(visible&&state.httpBlock)return blockedBrowserResult(output,state,steps);
      if(output.authCheckpoint?.required)return loginBrowserResult(output,state,steps);
      if(!output.screenshotCaptured)return {...output,steps,...(failure?{failedStep:failure}:{}),failedRequests:state.failedRequests,errors:logs};
      return {...output,status:failure?'needs_target':'completed',success:!failure,recoverable:Boolean(failure),steps,...(failure?{failedStep:failure,code:failure.code,guidance:failure.actionMayHaveOccurred?'An action was attempted but completion is uncertain. Inspect this fresh snapshot before continuing; do not replay completed or uncertain steps automatically.':'No action was performed for the failed step. Choose a current control ref and continue only from that step; earlier completed steps have already run.'}:{}),failedRequests:state.failedRequests,errors:logs};
    }
    if(action.kind!=='visual')throw Error('Unknown browser action.');
    const issues=await page.evaluate(()=>{
      const problems=[]; const root=document.documentElement; const vw=window.innerWidth;
      if(root.scrollWidth>vw+4)problems.push({type:'horizontal-overflow',message:`Document extends ${root.scrollWidth-vw}px beyond viewport`});
      const elements=[...document.querySelectorAll('body *')].slice(0,4000);
      let overflowCount=0,broken=0;
      for(const el of elements){if(!(el instanceof HTMLElement))continue;const rect=el.getBoundingClientRect();const style=getComputedStyle(el);if(style.display==='none'||style.visibility==='hidden'||rect.width===0||rect.height===0)continue;
        if(rect.right>vw+8 && rect.left<vw && overflowCount++<12)problems.push({type:'element-overflow',message:`${el.tagName.toLowerCase()}${el.id?'#'+el.id:''} exceeds viewport`,right:Math.round(rect.right)});
        if(el.tagName==='IMG' && el.complete && !el.naturalWidth && broken++<10)problems.push({type:'broken-image',message:`Broken image: ${(el.getAttribute('src')||'').slice(0,120)}`});

      }
      // Interactive siblings should not cover one another. This is a heuristic,
      // not a replacement for the vision model's visual judgement.
      const controls=elements.filter(el=>el.matches?.('button,a,input,select,textarea,[role=button]')).slice(0,160);
      let overlapCount=0;
      for(let i=0;i<controls.length && overlapCount<8;i++)for(let j=i+1;j<controls.length && overlapCount<8;j++){
        const a=controls[i],b=controls[j];if(a.contains(b)||b.contains(a)||a.offsetParent===null||b.offsetParent===null)continue;
        const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();
        const area=Math.max(0,Math.min(x.right,y.right)-Math.max(x.left,y.left))*Math.max(0,Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top));
        const small=Math.min(x.width*x.height,y.width*y.height);
        if(small>150 && area/small>.28){overlapCount++;problems.push({type:'possible-control-overlap',message:`${a.tagName.toLowerCase()} overlaps ${b.tagName.toLowerCase()} (${Math.round(area/small*100)}%)`});}
      }
      return {problems,documentHeight:root.scrollHeight,checkedElements:elements.length};
    });
    const contrast=await renderedContrast(page,action.output);issues.problems.push(...contrast.problems);
    await mkdir(path.dirname(action.output),{recursive:true});
    if(contrast.original)await writeFile(action.output,contrast.original);else await page.screenshot({path:action.output,type:'png',fullPage:true,animations:'disabled',timeout:20000});
    return {url:url.href,screenshot:action.output,title:(await page.title()).slice(0,200),width:asNumber(action.width,1440,320,2560),height:issues.documentHeight,issues:issues.problems,contrastReview:contrast.contrastReview,contrastChecks:contrast.contrastChecks,contrastMeasurements:contrast.contrastMeasurements,checkedElements:issues.checkedElements,failedRequests:state.failedRequests,networkFailures:state.networkFailures,blockedResources:state.blockedResources,consoleErrors:state.consoleErrors,errors:logs};
  } finally {if(!persistent)await browser.close();}
}

if(process.argv.includes('--session')){
  const session={};
  const close=()=>{session.closing=true;void session.browser?.close().catch(()=>{});};
  process.stdin.once('end',close);process.once('SIGTERM',close);process.once('SIGINT',close);
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
  try{for await(const line of lines){
    let request;
    try{request=JSON.parse(line);if(!request||typeof request.id!=='string'||request.action?.kind!=='interactive')throw Error('Invalid browser session request.');const result=await run(request.action,session);process.stdout.write(JSON.stringify({id:request.id,ok:true,result})+'\n');}
    catch(error){process.stdout.write(JSON.stringify({id:request?.id??null,ok:false,...workerError(error,session.visible===true||request?.action?.visible===true)})+'\n');}
    if(session.closing)break;
  }}finally{close();await session.browser?.close().catch(()=>{});}
}else{
  let input='';for await (const chunk of process.stdin)input+=chunk;
  try{const result=await run(JSON.parse(input));process.stdout.write(JSON.stringify({ok:true,result})+'\n');}
  catch(error){process.stdout.write(JSON.stringify({ok:false,...workerError(error,false)})+'\n');process.exitCode=1;}
}
