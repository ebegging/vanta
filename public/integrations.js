(() => {
 'use strict';
 const panel=document.getElementById('settings-integrations');if(!panel)return;
 const summary=document.getElementById('integrations-state'),notice=document.getElementById('integrations-notice'),engines=document.getElementById('integrations-engines'),jobs=document.getElementById('integrations-jobs');
 const basaltEnabled=document.getElementById('basalt-enabled'),basaltBase=document.getElementById('basalt-url'),basaltStatus=document.getElementById('basalt-status');
 const enabled=document.getElementById('lmstudio-enabled'),base=document.getElementById('lmstudio-url'),provider=document.getElementById('lmstudio-status'),knowledge=document.getElementById('knowledge-status');
 for(const button of panel.querySelectorAll('button'))if(button.disabled)button.dataset.integrationBlocked='true';
 const setDisabled=value=>panel.querySelectorAll('button').forEach(button=>button.disabled=value||button.dataset.integrationBlocked==='true');let busy=false,timer=null,revision=0,jobsRefresh=null,statusRefresh=null;
 const node=(tag,text,className)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=String(text);if(className)item.className=className;return item;};
 const elapsed=value=>{const stamp=Date.parse(value);if(!Number.isFinite(stamp))return null;const seconds=Math.max(0,Math.floor((Date.now()-stamp)/1000));return seconds<60?`${seconds}s`:`${Math.floor(seconds/60)}m ${seconds%60}s`;};
 const terminalStates=new Set(['stalled','failed','interrupted','cancelled']);
 function jobDetails(card,item){
  card.querySelectorAll(':scope > :not(summary)').forEach(child=>child.remove());
  card.append(node('p',item.workspace||'','settings-note'));
  const health=item.health||{},age=elapsed(health.lastProgressAt),phase=health.phase||(item.status==='queued'?'Waiting for an inference slot':item.status);
  card.append(node('p',`Phase: ${phase||'Unknown'} · ${age===null?'No meaningful progress recorded':`Last meaningful progress ${age} ago`}`,'settings-note integration-job-health'));
  if(health.lastHeartbeatAt&&health.lastHeartbeatAt!==health.lastProgressAt)card.append(node('p',`Worker heartbeat ${elapsed(health.lastHeartbeatAt)||'unknown age'} ago; this does not confirm task progress.`,'settings-note'));
  const recovery=item.recovery||{},completed=Number.isSafeInteger(recovery.completedSteps)?recovery.completedSteps:0,pending=Number.isSafeInteger(recovery.pendingSteps)?recovery.pendingSteps:0;
  if(item.recovery)card.append(node('p',`Checkpoint: ${completed} completed operation(s), ${pending} unfinished operation(s).`,'settings-note integration-job-checkpoint'));
  if(item.previousJobId)card.append(node('p',`Recovery job continuing ${item.previousJobId}.`,'settings-note'));
  if(item.resumedJobId)card.append(node('p',`Continued in new job ${item.resumedJobId}. This original result remains recorded.`,'settings-note'));
  card.append(node('pre',[item.error,item.terminationError?`Worker stop failed: ${item.terminationError}`:null,item.cleanupError?`Cleanup failed: ${item.cleanupError}`:null,item.summary||item.progress?.message,item.diagnostics,(item.events||[]).length?JSON.stringify(item.events,null,2):null].filter(Boolean).join('\n\n')||'No worker result has been recorded.','integration-output'));
  if(terminalStates.has(item.status)){
   card.append(node('p',recovery.reason||'No verified recovery checkpoint is available. Inspect the recorded result before starting another task.','settings-note integration-job-recovery'));
   if(recovery.canResume===true){const resume=node('button','Resume task');resume.type='button';resume.dataset.jobAction='resume';resume.disabled=busy;resume.addEventListener('click',()=>perform('/jobs/'+encodeURIComponent(item.id)+'/resume',{}));card.append(resume);}
  }
  if(['queued','running','starting','cancelling'].includes(item.status)){const retryCleanup=item.status==='cancelling'&&Boolean(item.cleanupError),blocked=item.status==='cancelling'&&!retryCleanup,stop=node('button',retryCleanup?'Retry cleanup':blocked?'Stopping task…':'Stop task');stop.type='button';stop.dataset.jobAction='cancel';stop.dataset.integrationBlocked=String(blocked);stop.disabled=busy||blocked;stop.addEventListener('click',()=>perform('/jobs/'+encodeURIComponent(item.id)+'/cancel',{}));card.append(stop);}
 }
 async function api(url,body){const response=await fetch('/api/local-integrations'+url,{...(body!==undefined?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(90000)});const data=await response.json();if(!response.ok||data.success===false)throw Error(data.error||data.message||'Integration request failed.');return data;}
 function showStatus(value){
  const local=value.providers||{},coding=value.coding||{},docs=value.knowledge||{};
  const basalt=local.basalt||{};if(basaltEnabled)basaltEnabled.checked=basalt.enabled===true;if(basaltBase&&document.activeElement!==basaltBase)basaltBase.value=basalt.baseUrl||'http://127.0.0.1:8080';if(basaltStatus)basaltStatus.textContent=basalt.online?`${basalt.models?.length||0} Basalt model(s) advertised · choose one in chat. Loading is managed by Basalt.`:basalt.error||'Basalt is not connected.';
  enabled.checked=local.enabled===true;if(document.activeElement!==base)base.value=local.baseUrl||'http://127.0.0.1:1234';
  provider.textContent=local.online?`${local.models?.length||0} local model(s) available`:(local.error||'Local API server is stopped.');
  knowledge.textContent=docs.ready?'Ready for local document search':docs.error||docs.message||(docs.running||docs.online?'Starting or waiting for embeddings':'Stopped');
  engines.replaceChildren();for(const name of ['bionic','cline','openhands']){const state=coding.engines?.[name]||{},row=node('div',undefined,'integration-engine');row.append(node('strong',{bionic:'LM Studio Bionic',cline:'Cline',openhands:'OpenHands'}[name]),node('span',state.available||state.ready?'Installed':state.error||state.message||'Not configured','settings-note'));engines.append(row);}
  summary.textContent='Local only';
 }
 async function showJobs(version){
  const result=await api('/jobs');if(busy||version!==revision)return;const items=Array.isArray(result)?result:result.jobs||[],openJobs=new Set([...jobs.querySelectorAll('details[open]')].map(item=>item.dataset.jobId));jobs.replaceChildren();
  for(const item of items.slice(0,8)){
   const card=node('details',undefined,'integration-job'),heading=node('summary',`${item.engine} · ${item.status} · ${String(item.objective||'Coding task').slice(0,90)}`);
   card.dataset.jobId=item.id;card.open=openJobs.has(item.id);card.append(heading);jobDetails(card,item);
   card.addEventListener('toggle',async()=>{if(!card.open||busy)return;const observedRevision=revision;try{const result=await api('/jobs/'+encodeURIComponent(item.id)),job=result.job||result;if(!card.isConnected||busy||observedRevision!==revision)return;heading.textContent=`${job.engine} · ${job.status} · ${String(job.objective||'Coding task').slice(0,90)}`;jobDetails(card,job);}catch(error){if(card.isConnected&&!busy&&observedRevision===revision)card.append(node('p',error.message,'settings-note'));}});
   jobs.append(card);
  }
  if(!items.length)jobs.append(node('p','Delegated coding jobs appear here. Ask Vanta to use Cline, OpenHands or Bionic on an existing project.','settings-note'));
 }
 function refreshJobs(){
  if(busy)return Promise.resolve();if(jobsRefresh?.version===revision)return jobsRefresh.promise;
  const request={version:revision};jobsRefresh=request;request.promise=showJobs(request.version).catch(error=>{if(!busy&&request.version===revision)notice.textContent=error.message;throw error;}).finally(()=>{if(jobsRefresh===request)jobsRefresh=null;});return request.promise;
 }
 function refreshStatus(){
  if(busy)return Promise.resolve();if(statusRefresh?.version===revision)return statusRefresh.promise;
  const request={version:revision};statusRefresh=request;request.promise=api('').then(value=>{if(!busy&&request.version===revision)showStatus(value);}).catch(error=>{if(!busy&&request.version===revision)notice.textContent=error.message;throw error;}).finally(()=>{if(statusRefresh===request)statusRefresh=null;});return request.promise;
 }
 async function refresh(){if(busy)return;const version=revision,results=await Promise.allSettled([refreshStatus(),refreshJobs()]);if(!busy&&version===revision&&results.every(result=>result.status==='fulfilled'))notice.textContent='Coding agents use your selected local model. Computer and Run must be enabled in chat.';}
 async function perform(route,body){if(busy)return;busy=true;revision++;setDisabled(true);notice.textContent=route.endsWith('/resume')?'Verifying checkpoint and starting recovery…':'Applying local integration setting…';let message;try{const result=await api(route,body);message=route.endsWith('/resume')&&result.job?.id?`Created recovery job ${result.job.id} (${result.job.status||'queued'}). The original result remains recorded.`:result.message||'Setting applied.';}catch(error){message=error.message;}finally{busy=false;revision++;setDisabled(false);await refreshJobs().catch(error=>{message+=' Job status refresh failed: '+error.message;});void refreshStatus().catch(()=>{});notice.textContent=message;document.dispatchEvent(new CustomEvent('vanta-integrations-updated'));}}
 document.getElementById('basalt-settings')?.addEventListener('submit',event=>{event.preventDefault();void perform('/basalt/config',{enabled:basaltEnabled.checked,baseUrl:basaltBase.value});});
 document.getElementById('lmstudio-settings').addEventListener('submit',event=>{event.preventDefault();void perform('/provider/config',{enabled:enabled.checked,baseUrl:base.value});});
 for(const button of panel.querySelectorAll('[data-integration-action]'))button.addEventListener('click',()=>perform(button.dataset.integrationAction,{}));
 document.getElementById('integrations-refresh').addEventListener('click',()=>refresh());
 panel.addEventListener('toggle',()=>{clearInterval(timer);timer=null;if(panel.open){void refresh();timer=setInterval(()=>{void refreshJobs().catch(()=>{});},5000);}});
})();
