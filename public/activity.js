window.VantaActionDisplay=(()=>{
  function text(value){
    const raw=value&&typeof value==='object'?value.message||JSON.stringify(value):value??'';
    return String(raw).replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g,'').replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g,'').replace(/\u001b[@-_]/g,'');
  }
  function cooldown(action){
    if(action?.status!=='rate_limited')return null;
    const source=action.rateLimitSource||'unknown',title={local_interval:'Local request cooldown',http_retry_after:'Website Retry-After cooldown',http_backoff:'Cooldown after website response',network_backoff:'Cooldown after network failure',capture_backoff:'Cooldown after capture failure',access_denied:'Cooldown after access denial',in_flight:'Request already in progress',unknown:'Request cooldown · cause not recorded'}[source]||'Request cooldown · cause not recorded';
    const lines=[];
    if(source==='in_flight')lines.push('The existing request must finish first. Its completion time is not known.');
    else{
      const at=typeof action.retryAt==='number'?action.retryAt:typeof action.retryAt==='string'&&action.retryAt.trim()?Date.parse(action.retryAt):NaN;
      if(Number.isFinite(at)&&at>0&&Number.isFinite(new Date(at).getTime()))lines.push('Eligible after: '+new Date(at).toISOString()+'. This is a recorded eligibility deadline, not a scheduled retry or a successful capture.');
      else if(Number.isFinite(action.waitMs)&&action.waitMs>=0)lines.push('Reported wait when this receipt was saved: '+Math.ceil(action.waitMs/1000)+' s. No eligibility deadline was recorded.');
      else lines.push('An eligibility deadline was not recorded.');
    }
    if(Number.isInteger(action.lastHttpStatus))lines.push('Last website response: HTTP '+action.lastHttpStatus+'.');
    lines.push(action.automaticRetryScheduled===false?'No automatic retry is scheduled.':action.automaticRetryScheduled===true?'An automatic retry was recorded as scheduled; this view does not start it.':'Automatic retry scheduling was not recorded. This view does not start retries.');
    return {title,lines};
  }
  function appendCooldown(host,action){const receipt=cooldown(action);if(!receipt)return;const section=document.createElement('div');section.className='research-cooldown';const title=document.createElement('strong');title.textContent=receipt.title;section.append(title);for(const line of receipt.lines){const p=document.createElement('p');p.textContent=line;section.append(p);}host.append(section);}
  const screenshotIncomplete=action=>action?.screenshotCaptured===false||action?.status==='needs_snapshot';
  return Object.freeze({text,cooldown,appendCooldown,screenshotIncomplete});
})();

(() => {
  'use strict';
  const states=new WeakMap(),live=new Set();
  let clock=null;
  const roles={orchestrator:'Orchestrator',researcher:'Researcher',coder:'Coding agent',tester:'Testing agent',reviewer:'Review agent',improver:'Improvement agent',assistant:'Vanta'};
  const phaseLabels={queued:'Queued',model:'Generating response',tool:'Using tools',waiting:'Waiting for model data',verifying:'Checking results',completed:'Response finished',stopped:'Stopped',failed:'Needs attention',recorded:'Recorded actions'};
  const toolLabels={site_inspect:'Inspecting project',site_search:'Searching project source',site_command_logs:'Reading command logs',site_create:'Creating project',site_files:'Inspecting project files',site_read:'Reading source',site_write:'Writing source',site_patch:'Patching source',site_check:'Checking project',site_task:'Running project command',site_install:'Installing dependencies',site_clone:'Copying requested site',site_import_source:'Importing source',site_preview:'Opening preview',site_publish:'Creating public link',local_file_list:'Inspecting originals',local_file_open:'Opening original by format',local_file_read:'Reading original',local_file_inspect:'Identifying original format',local_file_archive_list:'Inspecting archive inventory',local_file_archive_find:'Locating archive entry',local_file_write:'Saving original',local_file_patch:'Patching original',local_file_android:'Android source workflow',local_file_data_import:'Importing local data',file_list:'Inspecting files',file_read:'Reading file',file_write:'Writing file',python_run:'Running Python',browser_open:'Opening browser',browser_automate:'Controlling browser',browser_screen:'Observing browser',browser_connect:'Connecting browser',desktop_snapshot:'Observing app',desktop_inspect:'Inspecting app controls',desktop_click:'Clicking app control',desktop_type:'Typing in app',desktop_key:'Sending shortcut',desktop_scroll:'Scrolling app',desktop_drag:'Dragging in app',desktop_launch:'Launching app',search_web:'Searching the web',read_web_page:'Reading web page',vision_audit:'Auditing layout'};
  const fileTools=new Set(['site_write','site_patch','file_write','local_file_write','local_file_patch']);
  const folderTools=new Set(['site_create','site_clone','site_import_source']);
  const pendingStatuses=new Set(['started','running','waiting','queued']);
  const contextStatuses=new Set(['needs_context','needs_target','needs_correction','needs_setup','needs_input','needs_login','needs_vision','needs_handoff']);
  const finite=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
  const when=value=>{const result=typeof value==='number'?value:Date.parse(value);return Number.isFinite(result)?result:null;};
  function text(value){return typeof value==='string'||typeof value==='number'?window.VantaActionDisplay.text(value).replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [redacted]').replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,'[redacted]').replace(/\b(api[_-]?(?:key|token)|password|secret)\s*[:=]\s*[^\s,;]+/gi,'$1=[redacted]'):'';}
  function roleName(value){return roles[value]||text(value)||'Vanta';}
  function pathOf(action){return text(action?.savedTo||action?.path||(action?.project&&action?.file?'projects/'+action.project+'/'+action.file:action?.file)||'');}
  function actionState(action){if(action?.evidenceReuse&&action?.executed===false)return 'recorded';if(['rate_limited','needs_snapshot'].includes(action?.status))return action.status;if(action?.recoverable&&contextStatuses.has(action.status))return action.status;if(action?.error||action?.success===false)return 'failed';return action?.success===true?'completed':'recorded';}
  function statusName(status){if(contextStatuses.has(status))return ({needs_context:'Needs context',needs_target:'Needs target',needs_correction:'Needs correction',needs_setup:'Needs setup',needs_input:'Needs input',needs_login:'Needs sign-in',needs_vision:'Needs vision model',needs_handoff:'Handed to next role'})[status];return ({started:'Working',running:'Working',waiting:'Waiting · progress unverified',completed:'Completed',failed:'Failed',rate_limited:'Cooldown',needs_snapshot:'Capture failed',stopped:'Stopped',queued:'Queued',resumed:'Network data resumed',recorded:'Recorded'})[status]||text(status)||'Recorded';}
  function toolName(action){if(action.evidenceReuse&&action.executed===false)return 'Reading saved check · '+text(action.script||'check');if(action.tool==='site_task'&&action.script)return /^(?:test|check|verify)(?::|$)/i.test(action.script)?'Running '+text(action.script):'Running command · '+text(action.script);return toolLabels[action.tool]||text(action.tool).replaceAll('_',' ')||'Tool action';}
  function eventOf(action,index){return {id:'action-'+index,type:'tool',status:actionState(action),label:toolName(action),tool:text(action.tool),role:action.agentRole||action.role||null,path:pathOf(action),at:action.startedAt||action.at||action.createdAt||null,endedAt:action.endedAt||null,durationMs:finite(action.durationMs)?action.durationMs:null,error:text(action.error||action.diagnostics||''),summary:text(action.detail||action.message||''),actionIndex:index,recorded:true};}
  function recordedTimings(timeline){
    const model={durationMs:0,count:0},tools={durationMs:0,count:0},measured=[];let pending=0,unmeasured=0;
    for(const event of timeline){
      if(!['model','tool'].includes(event.type))continue;
      if(pendingStatuses.has(event.status)||['paused','pause_requested'].includes(event.status)){pending++;continue;}
      const start=when(event.at),end=when(event.endedAt),ms=finite(event.durationMs)?event.durationMs:start!==null&&end!==null&&end>=start?end-start:null;
      if(ms===null){unmeasured++;continue;}
      const bucket=event.type==='model'?model:tools;bucket.durationMs+=ms;bucket.count++;
      measured.push({id:event.id,label:event.label||event.tool||'Recorded operation',role:roleName(event.role),durationMs:ms,status:event.status});
    }
    return {model,tools,pending,unmeasured,longest:measured.sort((a,b)=>b.durationMs-a.durationMs).slice(0,3)};
  }
  function derive(input={}){
    const actions=Array.isArray(input.actions)?input.actions.filter(item=>item&&typeof item==='object'):[];
    const events=(Array.isArray(input.events)?input.events:[]).filter(item=>item&&typeof item==='object').map((event,index)=>({id:text(event.id)||'event-'+index,type:text(event.type)||'phase',status:text(event.status)||'recorded',label:text(event.label)||toolName(event),tool:text(event.tool),role:event.role||event.agentRole||null,path:text(event.path||''),at:event.at||event.startedAt||null,endedAt:event.endedAt||null,durationMs:finite(event.durationMs)?event.durationMs:null,error:text(event.error||''),summary:text(event.summary||''),actionIndex:Number.isInteger(event.actionIndex)?event.actionIndex:null}));
    for(const event of events){const action=Number.isInteger(event.actionIndex)?actions[event.actionIndex]:null;if(['rate_limited','needs_snapshot'].includes(action?.status))event.status=action.status;}
    // New runs have an authoritative operation timeline. Older saved responses
    // have only action outcomes; do not invent starts or duplicate new events.
    if(!events.length)actions.forEach((action,index)=>events.push(eventOf(action,index)));
    const unique=new Map();events.forEach(event=>unique.set(event.id,event));
    const timeline=[...unique.values()];
    if(timeline.every(event=>when(event.at)!==null))timeline.sort((a,b)=>when(a.at)-when(b.at));
    const startedAt=when(input.startedAt),endedAt=when(input.endedAt),active=input.active===true;
    const phase=Object.hasOwn(phaseLabels,input.phase)?input.phase:active?input.waiting?.status==='waiting'?'waiting':'model':'recorded';
    const successful=actions.filter(action=>action.success===true&&!action.error&&!action.recoverable&&!action.noOp);
    const outputs=new Map();
    for(const action of successful){
      const full=pathOf(action);
      if(full&&(fileTools.has(action.tool)||action.kind==='write'&&!folderTools.has(action.tool))){outputs.set(full.replaceAll('\\','/').toLowerCase(),{path:full,kind:'file',original:action.original===true,tool:action.tool});}
      else if(full&&folderTools.has(action.tool))outputs.set(full.replaceAll('\\','/').toLowerCase(),{path:full,kind:'folder',original:action.original===true,tool:action.tool});
      for(const artifact of action.artifacts||[]){const path=text(artifact?.savedTo||artifact?.path||artifact?.file);if(path)outputs.set(path.replaceAll('\\','/').toLowerCase(),{path,kind:'artifact',original:false,tool:action.tool});}
    }
    const tools=timeline.filter(event=>event.type==='tool'),failed=tools.filter(event=>['failed','rate_limited','needs_snapshot'].includes(event.status)||event.error&&event.status!=='stopped'&&!contextStatuses.has(event.status)),needsContext=tools.filter(event=>contextStatuses.has(event.status));
    const completed=tools.filter(event=>event.status==='completed'&&!event.error),pending=active?tools.filter(event=>pendingStatuses.has(event.status)):[];
    const files=[...outputs.values()];
    const current=[...timeline].reverse().find(event=>pendingStatuses.has(event.status))||timeline.at(-1);
    return {id:text(input.id),active,phase,phaseLabel:phaseLabels[phase],model:text(input.model)||'Model not recorded',agentRole:roleName(input.agentRole||current?.role),startedAt,endedAt,timeline,timings:recordedTimings(timeline),outputs:files,counts:{tools:tools.length,completed:completed.length,failed:failed.length,needsContext:needsContext.length,pending:pending.length,files:files.filter(item=>item.kind!=='folder').length},current,waiting:input.waiting||null,generation:input.generation||null,outcome:input.outcome||null,feasibility:input.feasibility||null,control:input.control||null,stats:input.stats||null,recordedOnly:phase==='recorded',hasEvents:timeline.length>0};
  }
  function el(tag,cls,value){const node=document.createElement(tag);if(cls)node.className=cls;if(value!==undefined)node.textContent=text(value);return node;}
  function duration(ms){if(!finite(ms))return '—';if(ms<1000)return Math.round(ms)+'ms';const seconds=Math.floor(ms/1000);return seconds>=3600?Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m':seconds>=60?Math.floor(seconds/60)+'m '+seconds%60+'s':seconds+'s';}
  function needsAttention(event,active){return contextStatuses.has(event.status)||['failed','rate_limited','needs_snapshot','waiting'].includes(event.status)||Boolean(event.error&&event.status!=='stopped')||!active&&pendingStatuses.has(event.status);}
  function statusSummary(data){
    const counts=data.counts,paused=data.control?.state==='paused';
    // Share counts only: no prompts, paths, diagnostics, reasoning, or settings.
    return ['Vanta run status',`State: ${paused?'Paused':data.active?'Active':data.phaseLabel}`,
      `Tool actions: ${counts.tools}; completed: ${counts.completed}; recorded failures: ${counts.failed}; context requests: ${counts.needsContext}; files saved: ${counts.files}.`,
      `Timeline entries needing attention: ${data.timeline.filter(event=>needsAttention(event,data.active)).length}.`,
      'These are recorded observations, not proof of task completion. Historical failures may have been recovered.',
      'Next review: inspect the attention entries, recorded checks and Changes report. This summary does not run or retry any action.'].join('\n');
  }
  function stamp(raw){const at=when(raw);if(at===null)return 'Recorded';try{return new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(at);}catch{return 'Recorded';}}
  function metric(label,kind){const node=el('div','activity-metric');node.dataset.kind=kind;const value=el('strong',null,'0');node.append(value,el('span',null,label));return {node,value};}
  function create(host){
    const panel=el('details','vanta-activity');panel.setAttribute('aria-label','Vanta execution activity');
    const header=el('summary','activity-heading'),symbol=el('span','activity-symbol','⌁'),heading=el('span','activity-title','Activity'),badge=el('span','activity-badge'),elapsed=el('span','activity-elapsed','—'),chevron=el('span','activity-chevron','⌄');symbol.setAttribute('aria-hidden','true');chevron.setAttribute('aria-hidden','true');
    header.append(symbol,heading,badge,elapsed,chevron);panel.append(header);
    const body=el('div','activity-body'),current=el('div','activity-current'),signal=el('span','activity-signal'),currentInfo=el('div','activity-current-copy'),currentTitle=el('strong'),currentText=el('p');signal.setAttribute('aria-hidden','true');currentInfo.append(currentTitle,currentText);current.append(signal,currentInfo);body.append(current);
    const rail=el('ol','activity-rail');rail.setAttribute('aria-label','Observed execution stages');
    const railItems=new Map();for(const [key,label]of [['queued','Queue'],['model','Model'],['tool','Tools'],['verifying','Checks'],['completed','Result']]){const item=el('li',null,label);item.dataset.phase=key;item.title='No event recorded for this stage';railItems.set(key,item);rail.append(item);}body.append(rail);
    const facts=el('div','activity-facts'),model=el('span','activity-model'),role=el('span','activity-role'),speed=el('span','activity-speed');facts.append(model,role,speed);body.append(facts);
    const generation=el('section','activity-generation');generation.setAttribute('aria-label','Model generation progress');generation.hidden=true;body.append(generation);
    const metrics=el('div','activity-metrics'),countViews=[metric('Tool actions','tools'),metric('Completed','completed'),metric('Recorded failures','failed'),metric('Files saved','files')];countViews.forEach(item=>metrics.append(item.node));body.append(metrics);
    const recoverable=el('p','activity-attention');recoverable.hidden=true;body.append(recoverable);
    const timings=el('details','activity-timings'),timingTitle=el('summary',null,'Recorded timings'),timingBody=el('div','activity-timing-body');timings.append(timingTitle,timingBody);body.append(timings);
    const timelineSection=el('section','activity-timeline-section'),timelineHeading=el('div','activity-section-title'),timelineTitle=el('h4',null,'Live timeline'),showAll=el('button','activity-show-all','Show all');showAll.type='button';timelineHeading.append(timelineTitle,showAll);const timeline=el('ol','activity-timeline'),empty=el('p','activity-empty','Waiting for the first recorded event.');timelineSection.append(timelineHeading,timeline,empty);body.append(timelineSection);
    const filters=el('div','activity-filters'),searchLabel=el('label',null,'Search timeline'),search=el('input'),filterLabel=el('label',null,'Show'),filter=el('select'),copy=el('button',null,'Copy status summary'),copyStatus=el('span','activity-copy-status');
    search.type='search';search.placeholder='Tool, file, role or message';search.setAttribute('aria-label','Search timeline');filter.setAttribute('aria-label','Timeline filter');
    for(const [value,label]of [['all','All entries'],['attention','Needs attention']]){const option=el('option',null,label);option.value=value;filter.append(option);}
    copy.type='button';copyStatus.setAttribute('role','status');searchLabel.append(search);filterLabel.append(filter);filters.append(searchLabel,filterLabel,copy,copyStatus);timelineSection.insertBefore(filters,timeline);
    const outputSection=el('section','activity-outputs'),outputTitle=el('h4','activity-section-title','Saved outputs'),outputList=el('ul','activity-output-list');outputSection.append(outputTitle,outputList);body.append(outputSection);panel.append(body);const outcome=el('section','activity-outcome');outcome.hidden=true;outcome.setAttribute('aria-label','Run explanation');const feasibility=el('section','activity-feasibility');feasibility.hidden=true;feasibility.setAttribute('aria-label','Early feasibility finding');host.append(feasibility,outcome,panel);
    const state={host,panel,feasibility,feasibilityKey:null,outcome,outcomeKey:null,heading,badge,elapsed,current,currentTitle,currentText,rail,railItems,model,role,speed,generation,countViews,recoverable,timings,timingTitle,timingBody,timingKey:null,timelineTitle,timeline,empty,showAll,search,filter,outputSection,outputList,rows:new Map(),all:false,initial:true,data:null};
    showAll.addEventListener('click',()=>{state.all=!state.all;renderTimeline(state);});
    search.addEventListener('input',()=>renderTimeline(state));filter.addEventListener('change',()=>renderTimeline(state));
    copy.addEventListener('click',async()=>{copy.disabled=true;try{await navigator.clipboard.writeText(statusSummary(state.data));copyStatus.textContent='Copied counts only; no file contents or diagnostics.';}catch{copyStatus.textContent='Clipboard unavailable. The recorded details remain below.';}finally{copy.disabled=false;}});
    states.set(host,state);return state;
  }
  function eventRow(state,event){
    let row=state.rows.get(event.id);
    if(!row){const item=el('li','activity-event'),dot=el('span','activity-event-dot'),content=el('div','activity-event-copy'),top=el('div','activity-event-top'),label=el('strong'),status=el('span','activity-event-state'),meta=el('div','activity-event-meta'),time=el('time'),took=el('span','activity-event-duration'),role=el('span','activity-event-role'),path=el('div','activity-event-path'),details=el('details','activity-event-details'),summary=el('summary',null,'Details'),detailText=el('pre');top.append(label,status);meta.append(time,took,role);details.append(summary,detailText);content.append(top,path,meta,details);item.append(dot,content);dot.setAttribute('aria-hidden','true');row={item,label,status,path,time,took,role,details,detailText,event:null};state.rows.set(event.id,row);}
    const inactivePending=!state.data.active&&pendingStatuses.has(event.status);
    row.event=event;row.item.dataset.status=inactivePending?'unresolved':event.status;row.item.dataset.recordedStatus=event.status;row.label.textContent=event.label||'Recorded event';row.status.textContent=inactivePending?'No terminal result recorded':statusName(event.status);row.path.textContent=event.path;row.path.hidden=!event.path;row.path.title=event.path;row.time.textContent=stamp(event.at);const date=when(event.at);if(date!==null)row.time.dateTime=new Date(date).toISOString();else row.time.removeAttribute('datetime');row.role.textContent=event.role?roleName(event.role):'';
    const detail=[inactivePending?'Last recorded state: '+statusName(event.status)+'. No completed, failed or stopped outcome was recorded for this operation.':null,event.summary,event.error].filter(Boolean).join('\n\n');row.details.hidden=!detail;row.detailText.textContent=detail;
    row.details.classList.toggle('activity-event-error',Boolean(event.error));
    tickRow(row,state.data.active);return row.item;
  }
  function tickRow(row,active){const event=row.event;if(!event)return;const start=when(event.at),end=when(event.endedAt),inactivePending=!active&&pendingStatuses.has(event.status);const ms=finite(event.durationMs)?event.durationMs:start!==null&&end!==null?Math.max(0,end-start):active&&pendingStatuses.has(event.status)&&start!==null?Math.max(0,Date.now()-start):null;row.took.textContent=inactivePending?ms===null?'Duration not recorded':'Last measured '+duration(ms):ms===null?'':duration(ms)+(active&&pendingStatuses.has(event.status)?' elapsed':'');}
  function renderTimeline(state){
    const events=state.data.timeline,query=state.search.value.trim().toLowerCase(),filtered=Boolean(query||state.filter.value==='attention');
    const matches=events.filter(event=>(state.filter.value!=='attention'||needsAttention(event,state.data.active))&&(!query||[event.label,event.tool,event.path,roleName(event.role),event.summary,event.error].join(' ').toLowerCase().includes(query)));
    // Errors and requests for input stay visible even in the concise view.
    const displayed=filtered||state.all?matches:matches.filter((event,index)=>index>=matches.length-6||['failed','rate_limited','needs_snapshot'].includes(event.status)||event.error||contextStatuses.has(event.status));
    const keep=new Set(events.map(event=>event.id));for(const [id,row]of state.rows)if(!keep.has(id)){row.item.remove();state.rows.delete(id);}
    const nodes=displayed.map(event=>eventRow(state,event));for(const child of [...state.timeline.children])if(!nodes.includes(child))child.remove();nodes.forEach((node,index)=>{if(state.timeline.children[index]!==node)state.timeline.insertBefore(node,state.timeline.children[index]||null);});
    state.empty.hidden=displayed.length>0;state.empty.textContent=events.length?'No recorded entries match these filters. This does not establish task completion.':'Waiting for the first recorded event.';state.showAll.hidden=filtered||events.length<=6;state.showAll.textContent=state.all?'Show recent':'Show all '+events.length;state.showAll.setAttribute('aria-expanded',String(state.all));state.timelineTitle.textContent=(state.data.recordedOnly?'Recorded tool actions':'Execution timeline')+(filtered?' · '+matches.length+' of '+events.length:'');
  }
  function renderTimings(state){
    const data=state.data.timings,key=JSON.stringify(data);if(key===state.timingKey)return;state.timingKey=key;
    const measured=data.model.count+data.tools.count;state.timingTitle.textContent='Recorded timings · '+measured+' measured';state.timingBody.replaceChildren();
    const totals=el('div','activity-timing-totals');
    for(const [label,bucket]of [['Model requests',data.model],['Tool calls',data.tools]]){const item=el('div');item.append(el('strong',null,bucket.count?duration(bucket.durationMs):'Not measured'),el('span',null,label+' · '+bucket.count+' measured'));totals.append(item);}state.timingBody.append(totals);
    state.timingBody.append(el('p',null,`${data.pending} operation(s) lack a terminal result; ${data.unmeasured} other operation(s) lack a valid duration. They are excluded from these totals.`));
    if(measured){state.timingBody.append(el('h4',null,'Longest recorded operations'));const list=el('ol');for(const item of data.longest){const row=el('li');row.append(el('span',null,item.label+' · '+item.role+' · '+statusName(item.status)),el('strong',null,duration(item.durationMs)));list.append(row);}state.timingBody.append(list);}
    state.timingBody.append(el('p','activity-timing-scope','Operation durations can include waiting and overlap, so totals may exceed elapsed run time. Role and phase spans are excluded to avoid counting the same work twice. These timings do not measure GPU utilization or predict an ETA.'));
  }
  function renderFeasibility(state){
    const finding=state.data.feasibility;state.feasibility.hidden=!finding;if(!finding)return;
    const key=JSON.stringify(finding);if(state.feasibilityKey===key)return;state.feasibilityKey=key;
    const details=el('details'),summary=el('summary',null,'Calculation scope and assumptions');details.append(summary);
    for(const note of finding.assumptions||[])details.append(el('p',null,note));
    details.append(el('p',null,'Computed from explicit objective values in '+duration(finding.elapsedMs)+'. No model generation or project execution was needed for this check.'));
    state.feasibility.replaceChildren(el('h3',null,finding.title),el('p',null,finding.summary),el('p','activity-feasibility-calculation',finding.calculation),details,el('p',null,finding.nextAction));
  }
  function renderOutcome(state){
    const data=state.data,o=data.outcome;state.outcome.hidden=data.active||!o;
    if(!o||data.active)return;
    const key=JSON.stringify(o);if(state.outcomeKey===key)return;state.outcomeKey=key;
    state.outcome.dataset.status=o.status;
    const title=el('h3',null,o.title),reason=el('p','activity-outcome-reason',o.reason);
    const details=el('details','activity-outcome-details'),summary=el('summary',null,'Completed work, verification and next steps');details.append(summary);
    const group=(label,values)=>{if(!values.length)return;const section=el('section'),heading=el('h4',null,label),items=el('ul');for(const value of values)items.append(el('li',null,value));section.append(heading,items);details.append(section);};
    const changes=o.changes||{},checks=o.checks||{};
    group('Recorded work',[
      (o.completedRoles?.length?'Completed roles: '+o.completedRoles.join(', '):'No completed agent roles recorded.'),
      o.completedActions+' completed tool action(s); '+o.failedAttempts+' failed attempt(s) retained; '+o.unresolvedActions+' unresolved action(s).',
      changes.files+' changed file(s). '+(changes.added===null?'Line changes were not measured.':'+'+changes.added+' / −'+changes.removed+' measured lines.'),
      ...(changes.unmeasuredFiles?[changes.unmeasuredFiles+' file(s) have no line measurement.']:[]),
      ...(changes.incomplete?['Change coverage is incomplete; inspect the Changes report and saved outputs.']:[]),
      changes.scope||'',
      'Checks: '+checks.recorded+' recorded, '+checks.failed+' failed, '+checks.skipped+' skipped.'
    ].filter(Boolean));
    group('Unfinished work and limitations',[...(o.issues||[]),...(o.gaps||[]),o.scope].filter(Boolean));
    group('Next action',[o.nextAction]);
    const recorded=['Reason: '+o.reasonCode,...(o.causeSource?['Source: '+o.causeSource]:[]),...(o.lastRole?['Last role: '+o.lastRole]:[]),...(o.lastOperation?['Last operation: '+o.lastOperation]:[]),...(finite(o.durationMs)?['Duration: '+duration(o.durationMs)]:[])];
    group('Execution record',recorded);
    if(o.derivedFromHistory)details.append(el('p','activity-outcome-history','Derived from saved receipts. Missing historical causes cannot be reconstructed.'));
    const open=state.outcome.querySelector('details')?.open;details.open=open??o.status!=='completed';
    state.outcome.replaceChildren(title,reason,details);
  }
  function renderGeneration(state){
    const data=state.data,g=data.generation,paused=data.control?.state==='paused',pausing=data.control?.state==='pause_requested';
    state.generation.hidden=!g;if(!g)return;
    const inFlight=data.active&&!g.endedAt,observed=when(g.observedAt),last=when(g.lastOutputAt)||when(g.startedAt),now=Date.now(),generationPaused=g.status==='paused';
    const stale=inFlight&&observed!==null&&now-observed>15000;
    const idle=inFlight&&!generationPaused&&observed!==null?g.idleMs+Math.max(0,now-observed):g.idleMs;
    const quiet=inFlight&&idle>=(g.quietAfterMs||30000);
    const label=paused?'Workflow paused':pausing?'Pausing generation or finishing the current tool':stale?'Live status is stale':quiet?'No new model output':inFlight?g.outputChunks?'Receiving model output':'Waiting for first output':g.status==='completed'?'Model response received':g.status==='stopped'?'Generation cancelled':'Generation failed';
    const count=value=>finite(value)?Math.floor(value).toLocaleString():'—';
    const detail=paused?'Generation is interrupted. Resume starts a continuation using retained output and completed tool receipts.':stale?'No recent status update reached this screen. Computation progress is unverified.':quiet?'Computation progress is unverified; silence does not prove a frozen model.':inFlight?g.outputChunks?'Output is arriving; this does not prove useful task progress.':'Waiting for first model output; computation progress is unverified.':'Received-output counters for this model request.';
    const requestElapsed=inFlight&&!generationPaused&&observed!==null?g.elapsedMs+Math.max(0,now-observed):g.elapsedMs;
    state.generation.replaceChildren(el('strong','activity-generation-title',label),el('p','activity-generation-counts',count(g.answerCharacters)+' answer characters · '+count(g.reasoningCharacters)+' reasoning characters · '+count(g.outputChunks)+' output chunks'),el('p','activity-generation-last','Request active time '+duration(requestElapsed)+' · '+(g.lastOutputAt?generationPaused?'Output paused':inFlight?'Last output '+duration(idle)+' ago':'Output receipt finished':'No output received yet')),el('p','activity-generation-note',detail));
    if(g.longGeneration&&inFlight&&!paused)state.generation.append(el('p','activity-generation-warning','Long generation: this request has not returned a finished result. Cancel remains available.'));
    if(data.active)state.generation.append(el('p','activity-generation-eta','Job ETA: unknown — response length and remaining work are not known.'));
    state.generation.dataset.state=paused?'paused':stale||quiet||g.longGeneration&&inFlight?'attention':inFlight?'receiving':'ended';
    if(paused||pausing){state.badge.textContent=paused?'Paused':'Pausing…';state.currentTitle.textContent=label;}
  }
  function tick(state){renderGeneration(state);const data=state.data;if(!data)return;const end=data.active?Date.now():data.endedAt;const elapsed=data.startedAt===null||end===null?null:Math.max(0,end-data.startedAt);state.elapsed.textContent=elapsed===null?'Time not recorded':duration(elapsed);state.elapsed.title=elapsed===null?'Start and end timestamps were not both recorded.':data.active?'Elapsed since this response started.':'Recorded response duration.';for(const row of state.rows.values())tickRow(row,data.active);}
  function manageClock(state){if(state.data.active){live.add(state);if(!clock)clock=setInterval(()=>{for(const item of live){if(!item.host.isConnected||!item.data.active){live.delete(item);continue;}tick(item);}if(!live.size){clearInterval(clock);clock=null;}},1000);}else live.delete(state);}
  function update(host,input={}){
    if(!host||typeof host.append!=='function')return null;
    const state=states.get(host)||create(host),data=derive(input);state.data=data;
    if(state.initial){state.panel.open=data.active;state.initial=false;}
    state.panel.dataset.phase=data.phase;state.panel.dataset.active=String(data.active);state.heading.textContent=data.active?'Live activity':'Execution activity';state.badge.textContent=data.phaseLabel;
    state.current.dataset.phase=data.phase;
    const pending=data.active&&data.current&&pendingStatuses.has(data.current.status)?data.current:null;
    const inactivePending=!data.active&&data.current&&pendingStatuses.has(data.current.status)?data.current:null;
    state.currentTitle.textContent=data.phase==='waiting'?'Waiting for model network data':pending?.label||data.phaseLabel;
    state.currentText.textContent=!data.active&&data.outcome?data.outcome.reason:inactivePending?'Last recorded activity: '+inactivePending.label+'. No terminal result was recorded for this operation.':data.phase==='waiting'?'No new network data has arrived. Computation progress is unverified; Stop remains available.':data.recordedOnly?'These are saved tool outcomes. Start times and live progress were not recorded.':data.phase==='failed'?'The run needs attention. Actual errors and incomplete actions remain below.':data.phase==='stopped'?'The run stopped. Its initiating cause is not available in this activity record.':data.phase==='completed'?'The response ended. Recorded tool results do not establish that every feature works.':pending?.path||pending?.summary||'Showing actual model, tool and agent events as they arrive.';
    state.rail.hidden=data.recordedOnly;
    const stage=data.phase==='waiting'?'model':['stopped','failed'].includes(data.phase)?null:data.phase;
    for(const [key,item]of state.railItems){const seen=key==='queued'?data.startedAt!==null||data.timeline.some(event=>event.status==='queued'):key==='model'?data.timeline.some(event=>event.type==='model'):key==='tool'?data.counts.tools>0:key==='verifying'?data.timeline.some(event=>/^(?:site_check|vision_audit)$/.test(event.tool)||event.type==='phase'&&/check|verif|test/i.test(event.label)):['completed','stopped','failed'].includes(data.phase);item.dataset.state=key===stage?'current':seen?'observed':'unobserved';item.title=key===stage?'Current stage':seen?'Observed during this run':'No event recorded for this stage';if(key===stage)item.setAttribute('aria-current','step');else item.removeAttribute('aria-current');}
    state.model.textContent=data.model;state.model.title=data.model;state.role.textContent=data.agentRole;state.speed.textContent=finite(data.stats?.tokensPerSecond)&&data.stats.tokensPerSecond>0?data.stats.tokensPerSecond+' tokens/s recorded':'Token rate —';
    state.countViews.forEach(view=>view.value.textContent=String(data.counts[view.node.dataset.kind]));state.countViews[2].node.dataset.attention=String(data.counts.failed>0);
    state.recoverable.hidden=data.counts.needsContext===0;state.recoverable.textContent=data.counts.needsContext+' recorded action'+(data.counts.needsContext===1?' needs':'s need')+' context, setup or input. Details remain in the timeline.';
    renderTimeline(state);renderTimings(state);
    state.outputSection.hidden=data.outputs.length===0;state.outputList.replaceChildren();for(const output of data.outputs){const item=el('li','activity-output'),kind=el('span','activity-output-kind',output.kind==='folder'?'Folder':output.kind==='artifact'?'Artifact':output.original?'Original':'File'),path=el('span','activity-output-path',output.path);item.append(kind,path);state.outputList.append(item);}
    renderFeasibility(state);renderOutcome(state);tick(state);manageClock(state);return state.panel;
  }
  window.VantaActivity={update,derive};
  function researchReceiptView(actions){
    const researchTools=new Set(['research_scrape','research_read','research_inspect','research_tables','research_changes']);
    const receipts=Array.isArray(actions)?actions.filter(action=>action&&researchTools.has(action.tool)):[];
    if(!receipts.length)return null;
    // Receipts are separate from the concise activity timeline: every outcome
    // remains visible in action order, including repeated tools and URLs.
    const node=(tag,cls,value)=>{const result=document.createElement(tag);if(cls)result.className=cls;if(value!==undefined)result.textContent=value;return result;};
    const recorded=value=>typeof value==='string'&&value.trim()?window.VantaActionDisplay.text(value):typeof value==='number'&&Number.isFinite(value)?String(value):'';
    const view=node('details','build-checks research-receipts');view.open=true;view.setAttribute('aria-label','Research · what happened');
    view.append(node('summary','','Research · what happened'));
    const list=node('ol','research-receipt-list');
    for(const action of receipts){
      const status=recorded(action.status),detail=recorded(action.detail)||recorded(action.whatHappened),error=recorded(action.error)||(action.error&&typeof action.error==='object'?recorded(action.error.message)||JSON.stringify(action.error):'');
      const item=node('li','team-validation-group research-receipt');item.dataset.tool=action.tool;item.dataset.status=status||'unknown';
      item.append(node('strong','',`${action.tool} · Status: ${status==='rate_limited'?'Cooldown (rate_limited)':status||'unknown (not recorded)'}`));
      if(typeof action.success==='boolean')item.append(node('p','',`Success recorded: ${action.success?'yes':'no'}`));
      item.append(node('pre','team-stage-report research-receipt-detail',detail||error||'What happened is unknown: no detailed receipt was recorded for this action.'));
      if(error&&detail&&error!==detail)item.append(node('pre','team-stage-report research-receipt-error',error));
      window.VantaActionDisplay.appendCooldown(item,action);
      const url=recorded(action.url)||recorded(action.requestedUrl);if(url)item.append(node('p','',`URL: ${url}`));
      item.append(node('p','',`HTTP status: ${recorded(action.httpStatus)||'unknown (not recorded)'}`));
      item.append(node('p','',`Website request: ${action.networkRequested===true?'yes':action.networkRequested===false?'no':'unknown (not recorded)'}`));
      for(const [key,label]of [['capturedAt','Captured at'],['previousCapturedAt','Previous capture'],['startedAt','Started at'],['endedAt','Ended at']]){const value=recorded(action[key]);if(value)item.append(node('p','',`${label}: ${value}`));}
      list.append(item);
    }
    view.append(list);return view;
  }
  window.VantaResearchActivity=Object.freeze({create:researchReceiptView});
})();
