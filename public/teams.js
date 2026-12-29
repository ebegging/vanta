(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const ids = {
    nav: $('#teams-nav'), badge: $('#teams-count'), view: $('#teams-view'), list: $('#teams-task-list'),
    detail: $('#teams-detail'), objective: $('#team-objective'), project: $('#team-project'),
    projectRow: $('#team-project-row'), projectTypeRow: $('#team-project-type-row'), projectType: $('#team-project-type'), type: $('#team-type'), web: $('#team-web'), run: $('#team-run'), vision:$('#team-vision'), profile:$('#team-hardware-profile'),
    submit: $('#team-submit'), form: $('#team-form'), status: $('#team-workspace-status'),
    refresh: $('#team-refresh'), memory: $('#team-memory'), memoryHeading: $('#team-memory-heading')
  };
  if (!ids.nav || !ids.view) return;
  const roles = [
    ['orchestrator','Orchestrator','Break down the goal'],
    ['researcher','Researcher','Gather supporting context'],
    ['coder','Coding agent','Make real source changes'],
    ['tester','Testing agent','Run checks and diagnose'],
    ['reviewer','Review agent','Audit reliability and risks'],
    ['improver','Improvement agent','Refine and recommend']
  ];
  const updates=window.VantaSelfUpdate;
  const statusNames = {queued:'Queued',running:'In progress',completed:'Completed',awaiting_approval:'Approval required',needs_fixes:'Needs fixes',failed:'Failed',cancelled:'Cancelled',interrupted:'Interrupted',applied:'Approved',rolled_back:'Rolled back',rejected:'Rejected',...updates.labels};
  function updateState(update){return updates.phase(update);}
  function taskBadge(task){const control=['queued','running'].includes(task.status)?task.control?.state:null;const result=badge(updateState(task.update)||task.status);if(control==='paused')result.textContent='Paused';if(control==='pause_requested')result.textContent='Pausing…';return result;}
  const state = {tasks:[],selected:null,detail:null,refreshing:false,submitting:false,token:0,visible:false,actionPending:null,handoff:null};
  const projectNames = {application:'Software application',desktop:'Windows desktop app',python:'Python program',website:'Website / web app'};
  let websiteVision = false;
  let runOverridden = false;
  let manualTeamProfile=ids.profile.value;
  function syncRunDefault(){if(!runOverridden)ids.run.checked=window.VantaCapabilities?.getSettings?.().run===true;}
  function projectName(task){ return task.type==='analysis'?'Analysis / architecture':projectNames[task.projectType] || 'Existing project'; }
  function taskName(task){return task.type==='self-improve'?'VANTA UPDATE':task.type==='analysis'?'ANALYSIS / ARCHITECTURE':task.readOnly?'READ-ONLY REVIEW':projectName(task);}
  function cloudModel(model){return typeof window.VantaModels?.isCloud==='function'&&window.VantaModels.isCloud(model)===true;}
  function strataModel(model){return window.VantaModels?.isStrata?.(model) === true;}
  function modelLabel(model){return window.VantaModels?.label?.(model) || model || 'No model selected';}
  function updateTeamModelLabel(){
    const model=$('#composer-model')?.value,route=$('#cloud-route')?.value||'local';
    const modelInfoReady=typeof window.VantaModels?.isCloud==='function';
    const openai=['sol','astra'].includes(route),strata=strataModel(model);
    const strataOffline=!openai&&strata&&window.VantaModels?.isReady?.(model)!==true;
    const setup=strata?window.VantaModels?.setup?.(model):null;
    const localCloudConflict=route==='local'&&cloudModel(model);
    const automatic=window.VantaHardware?.getSettings?.().performance_mode==='auto';
    if(automatic){if(ids.profile.value!=='auto')manualTeamProfile=ids.profile.value;if(!ids.profile.querySelector('option[value="auto"]')){const option=document.createElement('option');option.value='auto';option.textContent='Automatic · selected model';ids.profile.prepend(option);}ids.profile.value='auto';}
    else if(ids.profile.value==='auto')ids.profile.value=manualTeamProfile;
    ids.profile.disabled=automatic;ids.profile.title=automatic?'Automatic settings follow the selected model. Turn off Automatic model settings to choose a manual team profile.':'';
    const label=ids.form.querySelector('.teams-panel-heading > span');
    if(label){label.textContent=openai?'OPENAI CLOUD':strata?strataOffline?`STRATA · ${(setup?.label||'Offline').toUpperCase()}`:'LOCAL STRATA':cloudModel(model)?localCloudConflict?'CHOOSE LOCAL MODEL':'OLLAMA CLOUD':route==='local'?'LOCAL ONLY':'LOCAL FIRST';label.title=modelLabel(model);}
    ids.submit.disabled=state.submitting||!model||!modelInfoReady||strataOffline||localCloudConflict;
    ids.submit.textContent=state.submitting?'Adding to queue…':strataOffline?setup?.phase==='downloading'?'Model downloading…':setup?.phase==='preparing'?'Model preparing…':setup?.phase==='failed'?'Model setup failed':'Start local model first':'Start six-agent workflow';
    ids.submit.title=!modelInfoReady?'Model information is loading. Try again when it is ready.':strataOffline?setup?.detail||'Run Start AtomicChat DeepSeek.cmd and wait for Strata to load.':localCloudConflict?'Choose a local model or change routing to Auto.':'';
  }
  function el(tag, cls, content){ const node=document.createElement(tag); if(cls)node.className=cls; if(content!=null)node.textContent=String(content); return node; }
  function shortDate(raw){ try {return new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(raw));} catch {return '—';} }
  function badge(status){const span=el('span',`team-state team-state-${status || 'pending'}`,statusNames[status]||status||'Pending');return span;}
  function btn(label,action,kind=''){const b=el('button',`team-action ${kind}`,label);b.type='button';b.addEventListener('click',action);return b;}
  function show(message){
    const toast=$('#toast');if(!toast)return;toast.hidden=false;toast.textContent=message;clearTimeout(show.timer);show.timer=setTimeout(()=>{toast.hidden=true;},4200);
  }
  const pollCache=new Map();
  async function api(endpoint,method,body){
    const cached=(!method||method==='GET')&&endpoint==='/api/teams'?pollCache.get(endpoint):null;
    const r=await fetch(endpoint,{method:method||'GET',headers:{'Content-Type':'application/json',...(cached?{'If-None-Match':cached.etag}:{})},body:body?JSON.stringify(body):undefined});
    if(r.status===304&&cached)return cached.payload;
    const payload=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(payload.error||`Request failed ${r.status}`),{status:r.status});
    if(endpoint==='/api/teams'&&(!method||method==='GET')&&r.headers.get('etag'))pollCache.set(endpoint,{etag:r.headers.get('etag'),payload});
    return payload;
  }
  function enter(){
    state.visible=true;document.body.classList.add('teams-mode');ids.view.hidden=false;ids.nav.classList.add('active');
    syncRunDefault();
    updateTeamModelLabel();
    $('#breadcrumb-title').textContent='Agent Teams';
    refresh(true).catch(e=>show(e.message));
    $('#sidebar')?.classList.remove('open');$('#scrim').hidden=true;
  }
  function leave(){
    if(!state.visible)return;state.visible=false;document.body.classList.remove('teams-mode');
    ids.view.hidden=true;ids.nav.classList.remove('active');
    $('#breadcrumb-title').textContent=$('#chat-title')?.textContent || 'New conversation';
  }
  ids.nav.addEventListener('click',()=>state.visible?leave():enter());
  document.addEventListener('vanta-open-team',event=>{
    const id=event.detail?.id;
    if(typeof id!=='string'||!id.trim()||id.length>100)return;
    state.selected=id;
    if(!state.visible)enter();
    else refresh(true).catch(e=>show(e.message));
  });
  document.addEventListener('vanta-team-updated',event=>{
    const team=event.detail?.team;if(!team?.id)return;
    const index=state.tasks.findIndex(task=>task.id===team.id);
    if(index<0)state.tasks.unshift(team);else state.tasks[index]={...state.tasks[index],...team};
    ids.badge.textContent=String(state.tasks.filter(task=>['queued','running','awaiting_approval'].includes(task.status)).length);
    if(state.visible){renderList();if(state.selected===team.id)loadDetail(team.id).catch(e=>show(e.message));}
  });
  // Chat navigation stays fully functional and returns to the original conversation view.
  document.addEventListener('click',event=>{
    if(state.visible && (event.target.closest('#new-chat')||event.target.closest('#session-list .session-row-main')))
      leave();
  },true);
  function syncProjectType(){
    const improving=ids.type.value==='self-improve';
    ids.projectRow.hidden=improving;
    ids.projectTypeRow.hidden=improving;
    $('#team-type-caption').textContent=improving
      ? 'Agents prepare and validate an update for your review. Approval builds the updated EXE; Install update activates it after current work finishes. Source mode saves the approved files for the next source launch.'
      : 'Agents build the selected kind of program inside projects/ and use its matching checks.';
    const kind=ids.projectType.value;
    const webLayout=improving || kind==='website';
    ids.vision.disabled=!webLayout;
    ids.vision.checked=webLayout && websiteVision;
    $('#team-vision-label').title=webLayout?'Audit the local web interface.':'Web layout audits apply to website previews. Native app checks use the selected runtime.';
    $('#team-project-type-help').textContent={auto:'Detect the application type from your request and existing files. Unspecified targets remain general software applications.',application:'Software application with its runtime and project structure determined from the request and existing files.',desktop:'Electron desktop app with Windows EXE packaging. Run permission is needed to install dependencies and package it.',python:'Python source with runtime checks and optional PyInstaller EXE packaging. Python must be installed.',website:'Website or web app with a local browser preview and optional web layout audit.'}[kind];
    ids.objective.placeholder=improving?'Improve Vanta, run the relevant checks, and prepare a patch for review…':{auto:'Describe the software to build or improve, its target platform, and how to check it…',application:'Describe the software to build or improve, its expected behavior, and how to check it…',desktop:'Build a Windows desktop task manager, verify its behavior, and package an EXE…',python:'Build a Python file organizer, verify it with sample inputs, and package an EXE…',website:'Build a responsive website with three working pages, verify its behavior, and open a local preview…'}[kind];
    ids.project.placeholder={auto:'my-app',application:'my-app',desktop:'my-app',python:'my-python-program',website:'my-website'}[kind];
  }
  ids.type.addEventListener('change',syncProjectType);
  ids.projectType.addEventListener('change',syncProjectType);
  ids.vision.addEventListener('change',()=>{websiteVision=ids.vision.checked;});
  ids.run.addEventListener('change',()=>{runOverridden=true;});
  document.addEventListener('vanta-capabilities-updated',syncRunDefault);
  syncRunDefault();
  ids.refresh.addEventListener('click',()=>refresh(true).catch(e=>show(e.message)));
  $('#composer-model')?.addEventListener('change',updateTeamModelLabel);
  $('#cloud-route')?.addEventListener('change',updateTeamModelLabel);
  document.addEventListener('vanta-models-updated',updateTeamModelLabel);
  document.addEventListener('vanta-performance-updated',updateTeamModelLabel);
  ids.form.addEventListener('submit',async event=>{
    event.preventDefault();
    const objective=ids.objective.value.trim();const type=ids.type.value;const project=ids.project.value.trim();
    const model=$('#composer-model')?.value;
    const cloudMode=$('#cloud-route')?.value||'local';
    if(!model)return show('Select a model before starting. Local Strata models need their local server running.');
    if(typeof window.VantaModels?.isCloud!=='function')return show('Model information is loading. Try again when it is ready.');
    if(cloudMode==='local'&&cloudModel(model))return show('This model runs in Ollama Cloud. Choose a local model or change routing to Auto.');
    if(!['sol','astra'].includes(cloudMode)&&strataModel(model)&&window.VantaModels?.isReady?.(model)!==true)return show(window.VantaModels?.setup?.(model)?.detail||'Run Start AtomicChat DeepSeek.cmd and wait for the local model to load before starting this team.');
    if(objective.length<10)return show('Write a more specific objective (at least 10 characters).');
    if(type==='project'&&!/^[a-z0-9][a-z0-9-]{0,49}$/.test(project))return show('Use a project slug with lowercase letters, numbers and hyphens.');
    if(type==='self-improve'&&!window.confirm('Create an isolated candidate copy of Vanta for AI changes? Production files will remain untouched until you explicitly approve a validated patch.'))return;
    state.submitting=true;updateTeamModelLabel();
    try{
      const requirements=JSON.parse($('#team-requirements')?.value.trim()||'[]');
      const globalPerf=window.VantaHardware?.getSettings?.()||{};
      const capabilities=window.VantaCapabilities?.getSettings?.()||{};
      const requestedProfile=ids.profile.value;
      const automatic=globalPerf.performance_mode==='auto',useOverrides=automatic||globalPerf.profile===requestedProfile;
      const result=await api('/api/teams','POST',{objective,type,workflowMode:$('#team-workflow-mode')?.value||'adaptive',requirements,...(type==='self-improve'?{}:{project,projectType:ids.projectType.value}),model,cloudMode,web:ids.web.checked,run:ids.run.checked,vision:!ids.vision.disabled&&ids.vision.checked,performance_mode:globalPerf.performance_mode||'manual',profile:automatic?globalPerf.profile:requestedProfile,keep_alive:useOverrides?globalPerf.keep_alive:undefined,options:{...(useOverrides?{num_ctx:globalPerf.num_ctx,num_thread:globalPerf.num_thread,num_gpu:globalPerf.num_gpu}:{}),think:capabilities.think!==false}});
      state.selected=result.task.id;ids.objective.value='';if($('#team-requirements'))$('#team-requirements').value='';
      await refresh(true);show(strataModel(model)&&!['sol','astra'].includes(cloudMode)?'Team task queued. Six roles work in order; local Strata processes one model request at a time.':'Team task queued. Six roles work in order; up to four different projects run concurrently.');
    }catch(e){show(e.message);}finally{state.submitting=false;updateTeamModelLabel();}
  });
  function renderList(){
    updateTeamModelLabel();
    const signature=JSON.stringify([state.selected,$('#composer-model')?.value,$('#cloud-route')?.value,state.tasks.map(task=>({id:task.id,objective:task.objective,status:task.status,control:task.control,type:task.type,readOnly:task.readOnly,project:task.project,projectType:task.projectType,update:task.update,date:shortDate(task.updatedAt)}))]);
    if(renderList.signature===signature)return;
    renderList.signature=signature;
    ids.list.replaceChildren();
    ids.badge.textContent=String(state.tasks.filter(t=>['queued','running','awaiting_approval'].includes(t.status)).length);
    const working=state.tasks.filter(t=>t.status==='running').length;
    const strata=strataModel($('#composer-model')?.value)&&!['sol','astra'].includes($('#cloud-route')?.value);
    ids.status.textContent=strata?`${state.tasks.length} saved tasks · ${working} active teams · Strata serves one model request at a time`:working?`${working} of 4 team slots active · shared model runtime`:`${state.tasks.length} saved tasks · up to 4 at once`;
    if(!state.tasks.length){ids.list.append(el('div','team-empty','No agent tasks yet. Teams activate from chat for complex work; you can also start a project or an isolated Vanta improvement here.'));return;}
    for(const task of state.tasks){
      const row=el('button',`team-task${task.id===state.selected?' chosen':''}`);row.type='button';
      const top=el('div','team-task-top');top.append(el('span','team-task-kind',taskName(task)),taskBadge(task));
      row.append(top,el('strong','team-task-title',task.objective),el('small','team-task-meta',`${task.type==='analysis'?'Chat context':task.project} · ${shortDate(task.updatedAt)}`));
      row.addEventListener('click',()=>{state.selected=task.id;renderList();loadDetail(task.id).catch(e=>show(e.message));});
      ids.list.append(row);
    }
  }
  function line(label,text){const node=el('div','team-detail-line');node.append(el('strong','',label),el('span','',text));return node;}
  function updateTeamActivity(host,task){
    if(!window.VantaActivity||!host||!task)return;
    const activity=task.activity,currentRole=task.currentRole,step=task.steps?.find(item=>item.id===currentRole);
    const terminalPhase=['failed','interrupted','needs_fixes'].includes(task.status)?'failed':['cancelled','stopped'].includes(task.status)?'stopped':null;
    window.VantaActivity.update(host,{...activity,id:activity?.id||task.id,active:['queued','running'].includes(task.status),phase:terminalPhase||activity?.phase||(task.status==='queued'?'queued':undefined),model:activity?.model||step?.routing?.model||task.model,agentRole:activity?.agentRole||currentRole||null,startedAt:activity?.startedAt,endedAt:activity?.endedAt,events:Array.isArray(activity?.events)?activity.events:[],actions:Array.isArray(task.actions)?task.actions:[],outcome:task.runOutcome||null,feasibility:task.feasibility||null,control:task.control,stats:step?.stats,waiting:step?.modelWaiting||activity?.waiting||null});
  }
  function renderDetail(task){
    const sameTask=task&&ids.detail.dataset.computerTask===task.id;
    const openStages=sameTask?[...ids.detail.querySelectorAll('.team-stage')].map(node=>node.open):null;
    const computerOpen=sameTask&&ids.detail.querySelector('.computer-history')?.open===true;
    const activityHost=sameTask&&ids.detail.querySelector('.vanta-activity-host');
    ids.detail.replaceChildren();
    ids.detail.dataset.computerTask=task?.id||'';
    if(!task){ids.detail.append(el('div','team-empty','Choose a task to review each agent’s actions, test results, and proposed updates.'));return;}
    const head=el('div','team-detail-head');
    head.append(el('span','team-kicker',task.type==='self-improve'?'SELF-IMPROVEMENT PROPOSAL':task.type==='analysis'?'ANALYSIS / ARCHITECTURE':task.readOnly?'READ-ONLY REVIEW':'PROJECT WORKFLOW'),taskBadge(task));
    ids.detail.append(head,el('h3','team-detail-title',task.objective));
    const meta=el('div','team-detail-metadata');meta.append(line(task.type==='analysis'?'Scope':'Project',task.type==='analysis'?'Chat context · no project directory':task.project),line('Task type',task.type==='self-improve'?'Vanta source update':task.readOnly&&task.type!=='analysis'?'Read-only review · '+projectName(task):projectName(task)),line('Model',modelLabel(task.model)),line('Profile',strataModel(task.model)?'Local Strata · one model request at a time':cloudModel(task.model)?'Remote model · tools run on this PC':task.performance?.profile||task.profile||'RTX balanced · 4K'),line('Permissions',`Web ${task.web?'on':'off'} · Run ${task.run?'on':'off'} · Computer ${task.computer?'on':'off'} · Public sharing ${task.publish?'on':'off'}`));
    if(task.type==='analysis'||task.readOnly)meta.append(line('Mode',task.type==='analysis'?'Advisory analysis; no project files or execution.':task.executionRequested?'Read-only source; requested checks may execute.':'Read-only review; no file edits or project scripts.'));
    ids.detail.append(meta);
    if(window.VantaActivity&&(task.activity||task.actions?.length||['queued','running'].includes(task.status))){const host=activityHost||el('div','vanta-activity-host');ids.detail.append(host);updateTeamActivity(host,task);}
    const actions=el('div','team-actions');
    if(['queued','running'].includes(task.status)){
      const paused=['paused','pause_requested'].includes(task.control?.state);
      actions.append(btn(paused?'Resume task':'Pause task',()=>act(task,paused?'resume':'pause'),'subtle'),btn('Cancel task',()=>act(task,'cancel'),'subtle'));
      if(paused){const status=el('p','team-control-status',task.control.message);status.setAttribute('role','status');ids.detail.append(status);}
    }
    if(!['queued','running','awaiting_approval','applied'].includes(task.status))actions.append(btn('Retry as new task',()=>act(task,'retry'),'subtle'));
    if(task.status==='awaiting_approval'){
      actions.append(task.approvalConflict?btn('Refresh proposal',()=>act(task,'retry'),'primary'):btn('Apply update',()=>act(task,'approve'),'primary'));
      actions.append(btn('Reject patch',()=>act(task,'reject'),'subtle'));
    }
    if(['applied','rolled_back'].includes(task.status) && task.update?.canRebuild!==false && ['failed','source_applied'].includes(task.update?.state))actions.append(btn('Retry update build',()=>act(task,'approve'),'primary'));
    if(updateState(task.update)==='ready_for_restart'&&task.update?.mode!=='source'&&task.update?.canInstall!==false)actions.append(btn('Install update',()=>act(task,'install'),'primary'));
    if(task.status==='applied' && !updates.pending(task.update))actions.append(btn('Roll back update',()=>act(task,'rollback'),'subtle'));
    if(state.actionPending===task.id||state.handoff?.taskId===task.id)for(const button of actions.querySelectorAll('button'))button.disabled=true;
    ids.detail.append(actions);
    if(task.approvalConflict){
      const conflict=el('div','team-validation warn');conflict.setAttribute('role','status');
      conflict.append(el('strong','','This proposal needs a fresh review'),el('p','','Vanta has changed since this proposal was prepared. Refresh it to create a new candidate from the current version; the existing proposal is retained.'),el('p','',task.approvalConflict));ids.detail.append(conflict);
    }
    if(task.update){
      const update=task.update, phase=updateState(update);
      const panel=el('div',`team-validation ${phase==='failed'?'warn':'pass'}`);
      panel.setAttribute('role','status');
      panel.append(el('strong','',statusNames[phase]||'Update status'),el('p','',updates.message(update)));
      const builds=updates.builds(update);if(builds)panel.append(el('small','team-update-builds',builds));
      if(update.canInstall===false&&phase==='ready_for_restart')panel.append(el('p','','Installation is unavailable from this session. Launch Vanta Unified.exe to install the prepared update.'));
      if(update.error)panel.append(el('pre','team-stage-report',update.error));
      ids.detail.append(panel);
    }
    if(state.handoff?.taskId===task.id&&state.handoff.message){const reconnect=el('p','team-update-reconnect',state.handoff.message);reconnect.setAttribute('role','status');ids.detail.append(reconnect);}
    const timeline=el('div','team-stage-list');
    for(let idx=0;idx<roles.length;idx++){
      const [id,name,desc]=roles[idx];const step=(task.steps||[]).find(s=>s.id===id)||{};
      const item=el('details',`team-stage team-stage-${step.status||'pending'}`);
      if(step.status==='running'||(step.status==='completed'&&idx===5))item.open=true;
      if(openStages&&step.status!=='running')item.open=openStages[idx]===true;
      const summary=el('summary','team-stage-heading');summary.append(el('span','team-stage-number',String(idx+1).padStart(2,'0')));
      const titles=el('span','team-stage-titles');titles.append(el('strong','',name),el('small','',desc));summary.append(titles,badge(step.status||'pending'));item.append(summary);
      const body=el('div','team-stage-content');if(step.output)body.append(el('pre','team-stage-report',step.output));
      else body.append(el('p','',step.status==='running'?'Waiting for the model or tools…':'No report yet.'));
      if(step.recovery?.reason==='token_repeat_limit'){
        const messages={retrying:'Recovering from model repetition · completed work retained',recovered:'Recovered from model repetition',exhausted:'Model repetition continued after recovery',stopped:'Recovery stopped',failed:'Recovery could not finish'};
        const note=el('p','message-stat',messages[step.recovery.status]||step.recovery.message||'Model repetition recovery');note.setAttribute('role','status');body.append(note);
      }
      if(step.output && !['pending','running','skipped'].includes(step.status) && window.VantaFeedback)body.append(window.VantaFeedback.controls({source:'team',taskId:task.id,agentRole:id,response:step.output,feedback:step.feedback,feedbackOwner:step}));
      if(step.calls)body.append(el('small','',`${step.calls} tool calls`));item.append(body);timeline.append(item);
    }
    ids.detail.append(el('h4','team-section-label','Six-agent workflow'),timeline);
    if(task.result && !['queued','running'].includes(task.status)){
      const report=el('div','team-result');report.append(el('pre','team-stage-report',task.result));
      if(window.VantaFeedback)report.append(window.VantaFeedback.controls({source:'team',taskId:task.id,agentRole:'summary',response:task.result,feedback:task.feedback,feedbackOwner:task}));
      ids.detail.append(el('h4','team-section-label','Final task summary'),report);
    }
    if(task.visual){
      ids.detail.append(el('h4','team-section-label','Vision & UI inspection'));
      const v=el('div','team-validation');
      v.append(el('p','',task.visual.status==='failed'?task.visual.error:task.visual.status==='skipped'?task.visual.reason:`${task.visual.domIssues?.length||0} DOM observations · Ollama vision: ${task.visual.vision?.status||'not run'}`));
      if(task.visual.vision?.analysis)v.append(el('pre','',task.visual.vision.analysis));
      for(const issue of (task.visual.domIssues||[]).slice(0,12))v.append(el('p','',`${issue.type}: ${issue.message}`));
      if(task.visual.screenshot){const a=el('a','', 'Open full-page screenshot');a.href=`/api/teams/${task.id}/screenshot`;a.target='_blank';a.rel='noopener';v.append(a);}
      ids.detail.append(v);
    }
    if(task.validation){
      ids.detail.append(el('h4','team-section-label',task.type==='analysis'?'Analysis scope':'Actual validation results'));
      const unverified=Boolean(task.validation.skipped?.length)||task.validation.functionalityVerified===false;
      const v=el('div',`team-validation ${task.type==='analysis'?'':task.validation.passed&&!unverified?'pass':'warn'}`);v.append(el('strong','',task.type==='analysis'?'No implementation checks were run':!task.validation.passed?'Issues need attention':task.validation.checks?.length?unverified?'Recorded checks passed · behavior unverified':'Recorded checks passed':'No execution checks recorded'));
      if(task.completionAudit?.historical)v.append(el('p','',task.completionAudit.reviewRequired?'Historical verification needs review. Only saved evidence was examined; application workflows were not rerun.':'Historical checks were reviewed from saved evidence; application behavior remains unverified.'));
      if(task.validation.evidence){
        const audit=task.validation.evidence,group=el('div','team-validation-group');
        for(const requirement of audit.requirements||[])group.append(el('p','',`${requirement.description}: ${requirement.status}. Evidence: ${requirement.receiptIds.join(', ')||'none'}`));
        group.append(el('strong','','Evidence for current source revision '+audit.sourceRevision.slice(0,12)));
        for(const item of audit.categories){
          group.append(el('p','',`${item.label}: ${item.status}${item.required?' · required':''}. ${item.message}`));
          if(item.coverage?.coverage)group.append(el('p','',item.coverage.coverage.join('; ')));
        }
        for(const recovery of audit.recoveries)group.append(el('p','',`Recovered attempt ${recovery.actionIndex+1} (${recovery.tool}): ${recovery.classification}. ${recovery.reason}`));
        group.append(el('p','',audit.scope));v.append(group);
      }
      if(task.validation.selfUpdate){
        const checks=task.validation.selfUpdate,integration=checks.integration||{},review=el('div','team-validation-group');
        review.append(el('strong','','Self-update validation'),el('p','',`Candidate snapshot: ${checks.sourceSnapshotVerified===true?'verified':'not verified'} · Syntax checks: ${checks.syntaxPassed===true?'passed':'not verified'}`),el('p','',`Required integration checks: ${{passed:'passed',not_run:'not run',failed:'failed'}[integration.status]||'not recorded'}`));
        if(integration.message||integration.error)review.append(el('p','',String(integration.message||integration.error)));
        if(checks.readyForApproval===false)review.append(el('p','','The required validation is not complete. Review the recorded checks before approval.'));
        v.append(review);
      }
      for(const [title,arr] of [['Passed',task.validation.checks],['Failed',task.validation.failures],['Skipped',task.validation.skipped]]){
        if(!arr?.length)continue;
        const h=el('div','team-validation-group');h.append(el('strong','',title));
        for(const msg of arr)h.append(el('p','',msg));v.append(h);
      }
      const pending=task.validation.pendingToolActions||task.pendingToolActions||[];
      if(pending.length){
        const group=el('div','team-validation-group');group.append(el('strong','','Unresolved tool actions'));
        for(const action of pending){
          const item=el('div','team-validation-group');
          item.append(el('strong','',`${action.tool||'Tool'} · ${action.status||'incomplete'}`));
          const location=[action.project,action.file||action.script].filter(Boolean).join('/');if(location)item.append(el('p','',location));
          for(const message of [action.message||action.detail,action.diagnostics,action.guidance])if(message)item.append(el('p','',String(message)));
          group.append(item);
        }
        v.append(group);
      }
      ids.detail.append(v);
    }
    if(window.VantaComputerActivity){const view=window.VantaComputerActivity.create(task.actions||[]);if(view){view.open=computerOpen;ids.detail.append(view);}}
    if(window.VantaResearchActivity){const view=window.VantaResearchActivity.create(task.actions||[]);if(view)ids.detail.append(view);}
    if(window.VantaLocalFiles){const files=window.VantaLocalFiles.resultLinks(task.actions||[],{taskId:task.id});if(files)ids.detail.append(files);}
    window.VantaChanges?.update(ids.detail,task);
    const auditWarnings=(task.actions||[]).flatMap(action=>Array.isArray(action.warnings)?action.warnings:[]);
    if(auditWarnings.length){
      const review=el('details','team-validation warn');review.append(el('summary','','Visual audit · contrast review remains'));
      for(const warning of auditWarnings)review.append(el('p','',String(warning)));
      ids.detail.append(review);
    }
    const testRuns=[...(task.actions||[]).filter(action=>action.testReport).map(action=>({report:action.testReport,context:action})),...(task.validation?.testReports||[]).map(entry=>({report:entry.testReport||entry,context:entry}))];
    if(testRuns.length&&window.VantaTestResults){
      ids.detail.append(el('h4','team-section-label','Python test execution'));
      for(const entry of testRuns){const view=window.VantaTestResults.create(entry.report,{project:task.project,...entry.context});if(view)ids.detail.append(view);}
    }
    if(task.proposal){
      ids.detail.append(el('h4','team-section-label','Candidate source patch'));
      const proposal=el('div','team-proposal');
      proposal.append(el('p','',task.proposal.note||''));
      if(!task.proposal.changes?.length)proposal.append(el('p','', 'No files changed.'));
      for(const change of task.proposal.changes||[])proposal.append(el('div','team-change',`${change.file} · ${change.beforeLines} → ${change.afterLines} lines · SHA ${change.from} → ${change.to}`));
      if(task.status==='awaiting_approval')proposal.append(el('p','team-important','Approval saves a backup and applies this patch. Packaged Vanta builds a verified executable; select Install update when it is ready. Source mode uses the saved changes on the next source launch. Your chats and projects stay in place.'));
      ids.detail.append(proposal);
    }
    updateTaskLog(task);
  }
  function updateTaskLog(task){
    if(!task.events?.length)return;
    let log=ids.detail.querySelector('.team-activity');
    if(!log){ids.detail.append(el('h4','team-section-label','Task activity'));log=el('div','team-activity');ids.detail.append(log);}
    const events=task.events.slice(-32),signature=JSON.stringify(events);if(log.dataset.signature===signature)return;
    log.dataset.signature=signature;log.replaceChildren();
    for(const event of events.reverse()){const p=el('p');p.append(el('time','',shortDate(event.at)),el('b','',event.role),el('span','',event.message));log.append(p);}
  }
  function detailSignature(task){
    if(!task)return '';
    // The activity widget and event log have separate incremental updates.
    // Everything else, including same-length stage output changes, remains in
    // this comparison so controls and verification can never silently go stale.
    const {activity,events,updatedAt,currentEvidenceHandoff,...view}=task;
    view.steps=(task.steps||[]).map(({stats,modelWaiting,preferenceContext,planning,...step})=>({...step,...(planning?{planning:{...planning,stats:undefined}}:{})}));
    return JSON.stringify(view);
  }
  async function act(task,action){
    if(state.actionPending||state.handoff?.taskId===task.id)return;
    const warning={approve:['applied','rolled_back'].includes(task.status)?'Retry building the previously approved update? Vanta verifies that the approved files have not changed before building.':'Apply this validated update? Vanta creates a backup and saves the patch. Packaged Vanta builds an EXE for Install update; source mode requires relaunching the source launcher.',rollback:'Restore the previous version of the changed files and build a rollback update? Install it when ready. Source mode requires relaunching the source launcher. Files changed since approval must be resolved first.',reject:'Reject the staged improvement and leave production unchanged?',cancel:'Cancel the running/queued task? Changes inside its project workspace will remain.'}[action];
    if(warning&&!window.confirm(warning))return;
    state.actionPending=task.id;renderDetail(task);
    try{
      const perf=window.VantaHardware?.getSettings?.()||{};
      const retry=action==='retry'?perf.performance_mode==='auto'?{performance_mode:'auto',profile:perf.profile,keep_alive:perf.keep_alive,options:{num_ctx:perf.num_ctx,num_thread:perf.num_thread,num_gpu:perf.num_gpu}}:{performance_mode:'manual'}:{};
      const result=await api(`/api/teams/${task.id}/${action}`,'POST',retry);
      if(action==='retry')state.selected=result.task.id;
      if(action==='install'){
        state.handoff={taskId:task.id,startedAt:Date.now(),message:'Installation requested. Current work will finish before Vanta restarts.'};
        const updated={...task,...result.task,update:result.update||result.task?.update||task.update};
        state.detail=updated;const index=state.tasks.findIndex(item=>item.id===task.id);if(index>=0)state.tasks[index]=updated;
        renderList();renderDetail(updated);return;
      }
      await refresh(true);show(result.note||(action==='approve'?'Update approved. Follow the build status here.':action==='rollback'?'Rollback requested. Follow the update status here.':`${action} requested.`));
    }catch(e){
      if(action==='install'&&!e.status){state.handoff={taskId:task.id,startedAt:Date.now(),message:'Connection interrupted while requesting installation. Reconnecting to check update status…'};renderDetail(task);}
      else show(e.message);
    }finally{state.actionPending=null;if(state.detail?.id===task.id)renderDetail(state.detail);}
  }
  async function loadDetail(id){
    if(!id)return renderDetail(null);
    const token=++state.token;
    const data=await api(`/api/teams/${encodeURIComponent(id)}`);
    if(token!==state.token || state.selected!==id)return;
    const detailsChanged = detailSignature(state.detail)!==detailSignature(data.task);
    state.detail=data.task;
    if(detailsChanged) renderDetail(data.task);else {updateTeamActivity(ids.detail.querySelector('.vanta-activity-host'),data.task);updateTaskLog(data.task);}
    const key=data.task.type==='self-improve'?'vanta-self':data.task.project;
    const memoryVersion=`${key}:${data.task.id}:${data.task.status}`;
    if(ids.memory.dataset.version!==memoryVersion){
      ids.memory.dataset.key=key; ids.memory.dataset.version=memoryVersion;
      api(`/api/team-memory?project=${encodeURIComponent(key)}`).then(memory=>{
        if(ids.memory.dataset.key!==key)return;
        ids.memory.replaceChildren();
        const entries=memory.entries||[];
        ids.memoryHeading.textContent=`Persistent memory · ${key} (${entries.length})`;
        for(const entry of entries.slice(-4).reverse())ids.memory.append(el('p','',entry.summary));
        if(!entries.length)ids.memory.append(el('p','', 'Memory is created when a team task finishes.'));
      }).catch(()=>{});
    }
  }
  document.addEventListener('vanta:feedback-saved',event=>{
    const target=event.detail?.target;
    if(target?.source!=='team'||state.detail?.id!==target.taskId)return;
    const owner=target.agentRole==='summary'?state.detail:state.detail.steps?.find(step=>step.id===target.agentRole);
    if(owner)owner.feedback=event.detail.feedback;
  });
  async function refresh(force=false){
    if(state.refreshing)return;
    if((!state.visible||document.hidden)&&!force)return;
    state.refreshing=true;
    try{
      const response=await api('/api/teams');state.tasks=response.tasks||[];
      if(state.handoff){const task=state.tasks.find(item=>item.id===state.handoff.taskId);if(!task||!updates.restarting(task.update))state.handoff=null;else state.handoff.message='';}
      if(!state.selected&&state.tasks.length)state.selected=state.tasks[0].id;
      if(state.selected&&!state.tasks.some(t=>t.id===state.selected))state.selected=state.tasks[0]?.id||null;
      renderList();if(state.selected)await loadDetail(state.selected);else renderDetail(null);
    }catch(error){
      const installing=state.tasks.find(task=>updates.restarting(task.update));
      if(!state.handoff&&installing)state.handoff={taskId:installing.id,startedAt:Date.now(),message:''};
      if(!state.handoff)throw error;
      const timedOut=Date.now()-state.handoff.startedAt>=240000;
      state.handoff.message=timedOut?'Vanta has not reconnected yet. Launch Vanta Unified.exe, then refresh to check whether the update or recovery completed.':'Vanta is restarting. Reconnecting to check update status…';
      if(state.detail)renderDetail(state.detail);
    }finally{state.refreshing=false;}
  }
  // Keep status fresh while the workspace is visible, without creating more model jobs.
  setInterval(()=>{if(state.visible&&!document.hidden)refresh().catch(e=>show(e.message));},2700);
  document.addEventListener('visibilitychange',()=>{if(state.visible&&!document.hidden)refresh().catch(e=>show(e.message));});
  ids.type.dispatchEvent(new Event('change'));
})();

// Repeatable local model evaluations; fixture outcomes are independently checked.
(() => {
 const start=document.querySelector('#evaluation-start'),output=document.querySelector('#evaluation-results');if(!start||!output)return;
 const node=(tag,text)=>{const item=document.createElement(tag);item.textContent=text;return item;};
 async function request(url,body){const response=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const value=await response.json();if(!response.ok)throw Error(value.error||'Evaluation request failed.');return value;}
 async function refresh(){const {runs}=await request('/api/workflow-evaluations');output.replaceChildren();start.disabled=runs.some(run=>run.status==='running');for(const run of runs.slice(0,6)){const group=node('details','');group.append(node('summary',`${run.model} · ${run.status} · ${run.passed??0}/${run.total??run.cases.length} passed`));group.append(node('p',run.scope));for(const item of run.cases)group.append(node('p',`${item.id}: ${item.status} · ${Math.round((item.durationMs||0)/1000)}s · ${item.toolCalls||0} actions · ${item.failedActions||0} failed · independent result ${item.independentVerified===true?'verified':'not verified'}${item.error?' · '+item.error:''}`));if(run.error)group.append(node('p',run.error));if(run.status==='running'){const stop=node('button','Stop evaluation');stop.type='button';stop.className='team-action';stop.onclick=()=>request(`/api/workflow-evaluations/${run.id}/stop`,{}).then(refresh).catch(show);group.append(stop);}output.append(group);}}
 function show(error){output.append(node('p',error.message));start.disabled=false;}
 start.addEventListener('click',async()=>{start.disabled=true;try{await request('/api/workflow-evaluations',{model:document.querySelector('#composer-model')?.value});await refresh();}catch(error){show(error);}});
 document.querySelector('#evaluation-refresh')?.addEventListener('click',()=>refresh().catch(show));
 setInterval(()=>{if(!document.hidden&&!document.querySelector('#teams-view')?.hidden)refresh().catch(show);},5000);
})();
// Optional local llama.cpp backend configuration (runs on explicit user action).
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  if(!$('spec-save'))return;
  async function api(url,body){const r=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const json=await r.json().catch(()=>({}));if(!r.ok)throw Error(json.error||`HTTP ${r.status}`);return json;}
  const setStatus=message=>$('spec-status').textContent=message;
  async function sync(fill=false){
    const state=await api('/api/speculative');const cfg=state.config||{};
    if(fill && cfg.executable){$('spec-exe').value=cfg.executable;$('spec-target').value=cfg.target||'';$('spec-draft').value=cfg.draft||'';$('spec-gpu').value=cfg.gpuLayers??12;$('spec-tokens').value=cfg.draftTokens??4;}
    const strata=window.VantaModels?.isStrata?.(document.getElementById('composer-model')?.value);
    setStatus(strata?'Local Strata remains selected. This optional speculative backend applies to other compatible models.':state.enabled?(state.ready?'llama.cpp ACTIVE · chat and Agent Teams route to draft/primary GGUF':'llama.cpp loading · '+(state.log||'starting')):'Selected model runtime · speculative mode off');
  }
  $('spec-save').addEventListener('click',async()=>{try{await api('/api/speculative/config',{executable:$('spec-exe').value,target:$('spec-target').value,draft:$('spec-draft').value,gpuLayers:Number($('spec-gpu').value),draftTokens:Number($('spec-tokens').value),numCtx:Number(document.getElementById('context-size')?.value)||4096});setStatus('Pair saved; select Start backend to opt in.');}catch(e){setStatus('Configuration error: '+e.message);}});
  $('spec-start').addEventListener('click',async()=>{if(!confirm('Start a separate local llama.cpp inference server? This will load the primary and draft GGUF into RAM/VRAM and route Vanta chat to it.'))return;try{await api('/api/speculative/start',{});await sync();}catch(e){setStatus('Start error: '+e.message);}});
  $('spec-stop').addEventListener('click',async()=>{try{await api('/api/speculative/stop',{});await sync();}catch(e){setStatus('Stop error: '+e.message);}});
  sync(true).catch(e=>setStatus(e.message));setInterval(()=>{if(!document.hidden)sync().catch(()=>{});},8000);
})();
