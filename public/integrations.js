(() => {
 'use strict';
 const panel=document.getElementById('settings-integrations');if(!panel)return;
 const summary=document.getElementById('integrations-state'),notice=document.getElementById('integrations-notice'),engines=document.getElementById('integrations-engines'),jobs=document.getElementById('integrations-jobs');
 const enabled=document.getElementById('lmstudio-enabled'),base=document.getElementById('lmstudio-url'),provider=document.getElementById('lmstudio-status'),knowledge=document.getElementById('knowledge-status');
 const setDisabled=value=>panel.querySelectorAll('button').forEach(button=>button.disabled=value);let busy=false,timer=null;
 const node=(tag,text,className)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=String(text);if(className)item.className=className;return item;};
 async function api(url,body){const response=await fetch('/api/local-integrations'+url,{...(body!==undefined?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(90000)});const data=await response.json();if(!response.ok||data.success===false)throw Error(data.error||data.message||'Integration request failed.');return data;}
 function showStatus(value){
  const local=value.providers||{},coding=value.coding||{},docs=value.knowledge||{};
  enabled.checked=local.enabled===true;if(document.activeElement!==base)base.value=local.baseUrl||'http://127.0.0.1:1234';
  provider.textContent=local.online?`${local.models?.length||0} local model(s) available`:(local.error||'Local API server is stopped.');
  knowledge.textContent=docs.ready?'Ready for local document search':docs.error||docs.message||(docs.running||docs.online?'Starting or waiting for embeddings':'Stopped');
  engines.replaceChildren();for(const name of ['bionic','cline','openhands']){const state=coding.engines?.[name]||{},row=node('div',undefined,'integration-engine');row.append(node('strong',{bionic:'LM Studio Bionic',cline:'Cline',openhands:'OpenHands'}[name]),node('span',state.available||state.ready?'Installed':state.error||state.message||'Not configured','settings-note'));engines.append(row);}
  summary.textContent='Local only';
 }
 async function showJobs(){
  const result=await api('/jobs'),items=Array.isArray(result)?result:result.jobs||[],openJobs=new Set([...jobs.querySelectorAll('details[open]')].map(item=>item.dataset.jobId));jobs.replaceChildren();
  for(const item of items.slice(0,8)){
   const card=node('details',undefined,'integration-job'),heading=node('summary',`${item.engine} · ${item.status} · ${String(item.objective||'Coding task').slice(0,90)}`);
   card.dataset.jobId=item.id;card.open=openJobs.has(item.id);card.append(heading,node('p',item.workspace||'', 'settings-note'));
   const output=node('pre',item.error||item.summary||item.progress?.message||'Open for recorded details.','integration-output');card.append(output);
   card.addEventListener('toggle',async()=>{if(!card.open)return;try{const result=await api('/jobs/'+encodeURIComponent(item.id)),job=result.job||result;output.textContent=job.error||job.summary||JSON.stringify(job.events||job.progress||job,null,2);}catch(error){output.textContent=error.message;}});
   if(['queued','running','starting'].includes(item.status)){const stop=node('button','Stop task');stop.type='button';stop.disabled=busy;stop.addEventListener('click',()=>perform('/jobs/'+encodeURIComponent(item.id)+'/cancel',{}));card.append(stop);}
   jobs.append(card);
  }
  if(!items.length)jobs.append(node('p','Delegated coding jobs appear here. Ask Vanta to use Cline, OpenHands or Bionic on an existing project.','settings-note'));
 }
 async function refresh(){if(busy)return;busy=true;setDisabled(true);try{showStatus(await api(''));await showJobs();notice.textContent='Coding agents use your selected local model. Computer and Run must be enabled in chat.';}catch(error){notice.textContent=error.message;}finally{busy=false;setDisabled(false);}}
 async function perform(route,body){if(busy)return;busy=true;setDisabled(true);notice.textContent='Applying local integration setting…';let message;try{const result=await api(route,body);message=result.message||'Setting applied.';}catch(error){message=error.message;}finally{busy=false;setDisabled(false);await refresh();notice.textContent=message;document.dispatchEvent(new CustomEvent('vanta-integrations-updated'));}}
 document.getElementById('lmstudio-settings').addEventListener('submit',event=>{event.preventDefault();void perform('/provider/config',{enabled:enabled.checked,baseUrl:base.value});});
 for(const button of panel.querySelectorAll('[data-integration-action]'))button.addEventListener('click',()=>perform(button.dataset.integrationAction,{}));
 document.getElementById('integrations-refresh').addEventListener('click',()=>refresh());
 panel.addEventListener('toggle',()=>{clearInterval(timer);timer=null;if(panel.open){void refresh();timer=setInterval(refresh,10000);}});
})();
