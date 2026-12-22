(() => {
 'use strict';
 const panel=document.getElementById('settings-integration-setup');if(!panel)return;
 const byId=id=>document.getElementById(id),root=byId('integration-setup-root'),list=byId('integration-setup-components'),notice=byId('integration-setup-notice'),summary=byId('integration-setup-state');
 const install=byId('integration-setup-install'),repair=byId('integration-setup-repair'),refresh=byId('integration-setup-refresh'),cancel=byId('integration-setup-cancel'),jobCard=byId('integration-setup-job');
 const jobTitle=byId('integration-setup-job-title'),phase=byId('integration-setup-phase'),progress=byId('integration-setup-progress'),progressText=byId('integration-setup-progress-text'),results=byId('integration-setup-results'),logs=byId('integration-setup-log'),failure=byId('integration-setup-error');
 const activeStates=new Set(['queued','running','cancelling']),terminalStates=new Set(['completed','partial','failed','cancelled','interrupted']);
 const labels={ready:'Ready',installed:'Installed · readiness not verified',unchanged:'Verified · unchanged',missing:'Not installed',needs_repair:'Needs repair',needs_attention:'Needs attention',manual_step:'Action needed',needs_action:'Action needed',restart_required:'Restart required',model_needed:'Model needed','model-needed':'Model needed',unverified:'Not verified',disabled:'Disabled',completed:'Verified',failed:'Failed',cancelled:'Cancelled',interrupted:'Interrupted',queued:'Queued',running:'Working',cancelling:'Stopping',partial:'Needs attention',skipped:'Unchanged'};
 const jobLabels={completed:'Setup completed',partial:'Setup needs attention',failed:'Setup failed',cancelled:'Setup cancelled',interrupted:'Setup interrupted',queued:'Setup queued',running:'Setup in progress',cancelling:'Stopping setup'};
 const selections=new Map();let components=[],currentJob=null,mutating=false,revision=0,timer=null,inventoryRequest=null,jobRequest=null,rootEdited=false;
 const node=(tag,text,className)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=String(text);if(className)element.className=className;return element;};
 const active=()=>activeStates.has(currentJob?.status),unsettled=()=>active()||currentJob?.cleanupPending===true,locked=()=>mutating||unsettled();
 const eligible=mode=>components.filter(item=>selections.get(item.id)===true&&item[mode==='install'?'canInstall':'canRepair']===true).map(item=>item.id);
 function controls(){
  root.disabled=locked();install.disabled=locked()||!eligible('install').length;repair.disabled=locked()||!eligible('repair').length;
  refresh.disabled=mutating||!!inventoryRequest;cancel.hidden=!active();cancel.disabled=mutating||currentJob?.status==='cancelling';cancel.textContent=currentJob?.status==='cancelling'?'Stopping…':'Stop setup';
  for(const input of list.querySelectorAll('input[type="checkbox"]')){const item=components.find(value=>value.id===input.value);input.disabled=locked()||!(item?.canInstall||item?.canRepair);}
  panel.setAttribute('aria-busy',String(mutating));
 }
 function setNotice(message,error=false){notice.textContent=message||'';notice.dataset.state=error?'error':'info';}
 function officialLink(value){try{const url=new URL(value);if(url.protocol==='https:'&&!url.username&&!url.password)return url.href;}catch{}return null;}
 function showComponents(items){
  components=Array.isArray(items)?items.filter(item=>item&&typeof item.id==='string'):[];list.replaceChildren();
  for(const item of components){
   if(!selections.has(item.id))selections.set(item.id,item.selectedByDefault===true);
   const row=node('div',undefined,'integration-setup-component'),label=node('label',undefined,'integration-setup-choice'),input=node('input'),content=node('span',undefined,'integration-setup-component-copy'),heading=node('span',undefined,'integration-setup-component-heading');
   input.type='checkbox';input.value=item.id;input.checked=selections.get(item.id);input.setAttribute('aria-label',`Select ${item.label||item.id}`);input.addEventListener('change',()=>{selections.set(item.id,input.checked);controls();});
   row.dataset.componentId=item.id;row.dataset.state=item.status||'unverified';heading.append(node('strong',item.label||item.id),node('span',labels[item.status]||'Not verified','integration-setup-badge'));content.append(heading);
   if(item.version)content.append(node('span',`Version ${item.version}`,'integration-setup-version'));
   if(item.detail)content.append(node('span',item.detail,'integration-setup-detail'));
   label.append(input,content);row.append(label);
   const href=officialLink(item.actionUrl);if(href){const link=node('a','Open setup instructions','integration-setup-link');link.href=href;link.target='_blank';link.rel='noopener noreferrer';row.append(link);}
   list.append(row);
  }
  if(!components.length)list.append(node('p','No components were reported. Refresh to check setup availability.','settings-note'));
  if(!currentJob){const attention=components.filter(item=>item.status!=='ready'&&item.status!=='disabled').length;summary.textContent=attention?`${attention} to review`:'Checked';}
  controls();
 }
 function showJob(job){
  if(!job||typeof job.id!=='string')return;
  if(currentJob?.id===job.id){
   if(terminalStates.has(currentJob.status)&&activeStates.has(job.status))return;
   const before=Date.parse(currentJob.updatedAt),after=Date.parse(job.updatedAt);if(Number.isFinite(before)&&Number.isFinite(after)&&after<before)return;
  }
  const rows=Array.isArray(job.components)?job.components:[],needsAttention=job.status==='completed'&&rows.some(item=>!['ready','installed','unchanged','completed','skipped'].includes(item.status)),displayStatus=needsAttention?'partial':job.status;
  currentJob=job;jobCard.hidden=false;jobCard.dataset.state=displayStatus||'unknown';summary.textContent=jobLabels[displayStatus]||'Status unknown';jobTitle.textContent=summary.textContent;
  const phaseText=[job.phase,job.message,job.cleanupPending?'Waiting for installer cleanup before another setup can start.':''].filter(Boolean).join(' · ')||'Waiting for a recorded update.';if(phase.textContent!==phaseText)phase.textContent=phaseText;
  const settled=rows.filter(item=>['ready','installed','unchanged','completed','failed','manual_step','needs_attention','needs_action','restart_required','model_needed','model-needed','cancelled','interrupted','skipped'].includes(item.status)).length;
  if(rows.length){progress.max=rows.length;progress.value=settled;progressText.textContent=`${settled} of ${rows.length} component outcomes recorded`;}
  else{progress.removeAttribute('value');progress.max=1;progressText.textContent='Waiting for component results';}
  results.replaceChildren();for(const item of rows){const row=node('li'),title=components.find(component=>component.id===item.id)?.label||item.id;row.dataset.state=item.status||'unknown';row.append(node('strong',`${title}: ${labels[item.status]||'Not verified'}`));if(item.detail)row.append(node('span',item.detail));results.append(row);}
  failure.textContent=job.error||(['failed','partial','interrupted'].includes(displayStatus)?'Review the recorded component outcomes before trying again.':'');failure.hidden=!failure.textContent;
  logs.textContent=(Array.isArray(job.events)?job.events:[]).map(event=>[event.at,event.message].filter(Boolean).join(' · ')).join('\n')||'No setup events have been recorded.';
  controls();
 }
 async function api(route='',body){
  const response=await fetch('/api/local-integrations/setup'+route,{...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
  let data;try{data=await response.json();}catch{throw Error('Setup returned an unreadable response. Refresh status to check the recorded job.');}
  if(!response.ok||data?.success===false)throw Error(data?.error||data?.message||'Setup request failed.');return data;
 }
 function refreshInventory(){
  if(mutating)return Promise.resolve();if(inventoryRequest?.revision===revision)return inventoryRequest.promise;
  const request={revision};inventoryRequest=request;controls();
  request.promise=api().then(value=>{if(mutating||request.revision!==revision)return;
   if(!rootEdited&&document.activeElement!==root)root.value=value.runtimeRoot||'';
   showComponents(value.components);if(value.job&&(!currentJob||value.job.id===currentJob.id||!unsettled()))showJob(value.job);
  }).catch(error=>{if(request.revision===revision)setNotice(error.message,true);}).finally(()=>{if(inventoryRequest===request)inventoryRequest=null;controls();});return request.promise;
 }
 function refreshJob(){
  if(mutating||!unsettled())return Promise.resolve();if(jobRequest?.revision===revision&&jobRequest.id===currentJob.id)return jobRequest.promise;
  const request={revision,id:currentJob.id};jobRequest=request;
  request.promise=api('/jobs/'+encodeURIComponent(request.id)).then(value=>{
   if(mutating||request.revision!==revision||currentJob?.id!==request.id)return;
   const wasUnsettled=unsettled();showJob(value.job||value);
   if(wasUnsettled&&!unsettled()){document.dispatchEvent(new CustomEvent('vanta-integrations-updated'));void refreshInventory();}
  }).catch(error=>{if(request.revision===revision)setNotice(`Status refresh failed: ${error.message} The recorded setup job has not been marked complete.`,true);}).finally(()=>{if(jobRequest===request)jobRequest=null;});return request.promise;
 }
 async function start(mode){
  if(locked())return;const selected=eligible(mode);if(!selected.length){setNotice('Select a component available for this action.');return;}
  const runtimeRoot=root.value.trim();if(!/^(?:[A-Za-z]:[\\/]|\/|\\\\[^\\]+\\[^\\]+)/.test(runtimeRoot)){setNotice('Enter the full absolute runtime folder path before starting setup.',true);root.focus();return;}
  mutating=true;revision++;controls();setNotice(mode==='install'?'Starting installation…':'Starting repair…');let refreshAfterError=false;
  try{const result=await api('',{components:selected,mode,runtimeRoot});if(!result.job?.id)throw Error('Setup did not return a recorded job. Refresh status before starting another installation.');showJob(result.job);setNotice('Setup is tracked here and can continue while this section is closed.');}
  catch(error){setNotice(error.message,true);refreshAfterError=true;}finally{mutating=false;revision++;controls();if(refreshAfterError)await refreshInventory();}
 }
 async function stop(){
  if(mutating||!active()||currentJob.status==='cancelling')return;mutating=true;revision++;controls();setNotice('Requesting setup cancellation…');
  try{const result=await api('/jobs/'+encodeURIComponent(currentJob.id)+'/cancel',{});if(!result.job?.id)throw Error('Cancellation returned no recorded job. Refresh status to verify whether setup stopped.');showJob(result.job);setNotice(active()?'Waiting for setup to stop.':jobLabels[currentJob.status]||'Setup status updated.');}
  catch(error){setNotice(error.message,true);}finally{mutating=false;revision++;controls();}
 }
 root.addEventListener('input',()=>{rootEdited=true;});install.addEventListener('click',()=>start('install'));repair.addEventListener('click',()=>start('repair'));cancel.addEventListener('click',()=>stop());
 refresh.addEventListener('click',()=>{void refreshInventory();void refreshJob();});
 panel.addEventListener('toggle',()=>{clearInterval(timer);timer=null;if(panel.open){void refreshInventory();void refreshJob();timer=setInterval(()=>{void refreshJob();},2000);}});
 controls();
})();
