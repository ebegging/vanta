(() => {
 'use strict';
 const panel=document.getElementById('settings-noca');if(!panel)return;
 const state=document.getElementById('noca-state'),detail=document.getElementById('noca-detail'),services=document.getElementById('noca-services');
 const buttons=[...panel.querySelectorAll('button[data-noca-action]')];let pending=false;
 function render(value){
  state.textContent=value.ready?'Ready':value.configured?(value.enabled?'Available':'Disabled'):'Not installed';
  services.replaceChildren();
  for(const name of ['computer','browser','terminal']){
   const item=value.services?.[name],row=document.createElement('p');row.className='settings-note';
   row.textContent=name[0].toUpperCase()+name.slice(1)+': '+(item?.ready?'Ready':item?.error||item?.message||(item?.running?'Not ready':item?.status||'Stopped'));services.append(row);
  }
  detail.textContent=value.ready?'Local controllers are ready. Ask Vanta to use NOCA in chat with Computer enabled.':value.message||value.error||(value.configured?'Starts when a NOCA tool needs it, or use Start here.':'The local NOCA runtime has not been configured for this Vanta installation.');
  buttons.find(button=>button.dataset.nocaAction==='start').disabled=pending||!value.configured||value.enabled===false||value.ready;
 }
 async function update(action='status'){
  if(pending)return;pending=true;for(const button of buttons)button.disabled=true;
  detail.textContent=action==='start'?'Starting local NOCA controllers…':action==='stop'?'Stopping Vanta-owned NOCA controllers…':'Checking local controller readiness…';
  try{
   const response=await fetch('/api/noca/'+action,{method:action==='status'?'GET':'POST',...(action==='status'?{}:{headers:{'Content-Type':'application/json'},body:'{}'}),signal:AbortSignal.timeout(120000)});
   const value=await response.json();
   if(!response.ok||value.success===false&&action!=='status')throw Error(value.error||value.message||Object.values(value.services||{}).map(item=>item.error).filter(Boolean).join(' · ')||'NOCA request failed.');
   pending=false;for(const button of buttons)button.disabled=false;
   render(action==='status'?value:await(await fetch('/api/noca/status',{signal:AbortSignal.timeout(15000)})).json());
  }catch(error){pending=false;for(const button of buttons)button.disabled=false;state.textContent='Needs attention';detail.textContent=error.name==='TimeoutError'?'The readiness request timed out. Refresh to inspect current state before retrying an action.':error.message;}
 }
 for(const button of buttons)button.addEventListener('click',()=>update(button.dataset.nocaAction));
 panel.addEventListener('toggle',()=>{if(panel.open)void update();});
})();
