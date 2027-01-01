(() => {
  'use strict';
  const dialog=document.getElementById('project-hub-dialog'),trigger=document.getElementById('open-project-hub');
  if(!dialog||!trigger)return;
  const el=(tag,cls,value)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(value!==undefined)node.textContent=String(value);return node;};
  const button=(label,action,cls)=>{const node=el('button',cls,label);node.type='button';node.addEventListener('click',action);return node;};
  const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():'Not recorded';
  const types={application:'Software application',desktop:'Windows desktop',python:'Python program',website:'Website',unknown:'Needs inspection'};
  const viewKey='vanta.projects.view.v1',sortModes=new Set(['recent','name','failures']);
  function readView(){
    try{const saved=JSON.parse(localStorage.getItem(viewKey));if(saved?.schema===1)return {pinned:new Set((Array.isArray(saved.pinned)?saved.pinned:[]).filter(value=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{0,49}$/.test(value))),sort:sortModes.has(saved.sort)?saved.sort:'recent',pinnedOnly:saved.pinnedOnly===true};}catch{}
    return {pinned:new Set(),sort:'recent',pinnedOnly:false};
  }
  const view=readView(),state={projects:[],selected:null,detail:null,version:0,inventoryController:null,detailController:null};
  const header=el('header','project-hub-header'),heading=el('div');heading.append(el('span','project-hub-eyebrow','YOUR WORKSPACE'));
  const title=el('h2',null,'Projects');title.id='project-hub-title';heading.append(title,el('p',null,'Reopen your work, inspect recorded results, and pick up where you left off.'));
  const close=button('Close',()=>dialog.close(),'project-hub-close');close.setAttribute('aria-label','Close Projects');header.append(heading,close);
  const filters=el('div','project-hub-filters'),searchLabel=el('label'),search=el('input');search.type='search';search.placeholder='Search projects';search.id='project-hub-search';searchLabel.append(el('span',null,'Find a project'),search);
  const typeLabel=el('label'),type=el('select');type.id='project-hub-type';for(const [value,label]of [['','All types'],['application','Software applications'],['desktop','Windows desktop'],['python','Python'],['website','Websites'],['unknown','Needs inspection']]){const option=el('option',null,label);option.value=value;type.append(option);}typeLabel.append(el('span',null,'Application type'),type);
  const refresh=button('Refresh',()=>refreshProjects(),'project-hub-refresh');refresh.id='project-hub-refresh';filters.append(searchLabel,typeLabel,refresh);
  const sortbar=el('div','project-hub-sortbar'),sortLabel=el('label',null,'Sort projects'),sort=el('select'),pinnedLabel=el('label','project-hub-pinned-filter'),pinnedOnly=el('input');
  sort.setAttribute('aria-label','Sort projects');for(const [value,label]of [['recent','Recent activity'],['name','Name'],['failures','Recorded failures']]){const option=el('option',null,label);option.value=value;sort.append(option);}sort.value=view.sort;sortLabel.append(sort);
  pinnedOnly.type='checkbox';pinnedOnly.checked=view.pinnedOnly;pinnedLabel.append(pinnedOnly,el('span',null,'Pinned only'));sortbar.append(sortLabel,pinnedLabel,el('span','project-hub-view-hint','Pins stay in this browser. Recorded failures may already be fixed.'));
  const notice=el('p','project-hub-notice');notice.id='project-hub-notice';notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');
  const layout=el('div','project-hub-layout'),list=el('nav','project-hub-list'),detail=el('section','project-hub-detail');list.setAttribute('aria-label','Managed projects');detail.setAttribute('aria-label','Selected project');layout.append(list,detail);
  dialog.append(header,filters,sortbar,notice,layout);
  const setNotice=(value,error=false)=>{notice.textContent=value;notice.dataset.state=error?'error':'normal';};
  function saveView(message){
    try{localStorage.setItem(viewKey,JSON.stringify({schema:1,pinned:[...view.pinned],sort:sort.value,pinnedOnly:pinnedOnly.checked}));setNotice(message);}
    catch{setNotice('Browser storage is unavailable. These project preferences apply for this visit only.',true);}
  }
  const emptyDetail=()=>{detail.replaceChildren(el('div','project-hub-placeholder','Choose a project to see its recorded files, checks, and build outputs.'));};
  function orderedProjects(){
    const time=value=>{const parsed=Date.parse(value);return Number.isFinite(parsed)?parsed:0;},failures=item=>Number.isSafeInteger(item.counts?.failedChecks)&&item.counts.failedChecks>0?item.counts.failedChecks:0;
    return [...state.projects].sort((a,b)=>Number(view.pinned.has(b.project))-Number(view.pinned.has(a.project))||(sort.value==='recent'?time(b.lastActivityAt)-time(a.lastActivityAt):sort.value==='failures'?failures(b)-failures(a):0)||a.project.localeCompare(b.project));
  }
  function renderList(){
    list.replaceChildren();const query=search.value.trim().toLowerCase();
    const visible=orderedProjects().filter(item=>(!pinnedOnly.checked||view.pinned.has(item.project))&&(!type.value||item.type===type.value)&&item.project.toLowerCase().includes(query));
    for(const project of visible){
      const row=button('',()=>selectProject(project.project),'project-hub-project');row.dataset.project=project.project;row.setAttribute('aria-pressed',String(state.selected===project.project));
      row.append(el('strong',null,project.project),el('span',null,(view.pinned.has(project.project)?'Pinned · ':'')+(types[project.type]||types.unknown)));
      const status=el('small',project.error?'project-hub-warning':null,project.error?'Metadata unavailable':project.runtime?.running?'Running now':project.previewAvailable?'Preview available':'Not running');row.append(status);list.append(row);
    }
    if(!visible.length)list.append(el('p','project-hub-empty',state.projects.length?pinnedOnly.checked?'No pinned projects match. Clear Pinned only to browse all projects.':'No projects match this search.':'No managed projects yet. Ask Vanta to build an application in chat.'));
  }
  async function request(url,options={}){const response=await fetch(url,options);const value=await response.json();if(!response.ok)throw Error(value.error||'The project request failed.');return value;}
  async function refreshProjects(){
    if(!dialog.open)return;
    const version=++state.version;state.inventoryController?.abort();state.detailController?.abort();const controller=new AbortController();state.inventoryController=controller;
    refresh.disabled=true;setNotice('Reading projects and recorded tool results…');
    try{
      const data=await request('/api/project-hub',{signal:controller.signal});if(!dialog.open||version!==state.version)return;
      state.projects=(data.projects||[]).filter(project=>typeof project.project==='string');renderList();setNotice(`${state.projects.length} managed project${state.projects.length===1?'':'s'} · Refreshed ${date(data.asOf)}`);
      const selected=state.projects.find(item=>item.project===state.selected)||orderedProjects().find(item=>!pinnedOnly.checked||view.pinned.has(item.project));if(selected)await selectProject(selected.project);else{state.selected=null;state.detail=null;emptyDetail();}
    }catch(error){if(error.name!=='AbortError'&&dialog.open&&version===state.version){setNotice('Could not load projects: '+error.message,true);state.projects=[];renderList();emptyDetail();}}
    finally{if(version===state.version)refresh.disabled=false;}
  }
  async function selectProject(project){
    state.selected=project;state.detail=null;state.detailController?.abort();renderList();const controller=new AbortController();state.detailController=controller;
    detail.replaceChildren(el('p','project-hub-empty','Reading project history…'));
    try{const data=await request('/api/project-hub?'+new URLSearchParams({project}),{signal:controller.signal});if(!dialog.open||controller.signal.aborted||state.selected!==project)return;state.detail=data;renderDetail(data);}
    catch(error){if(error.name!=='AbortError'&&dialog.open&&state.selected===project){detail.replaceChildren(el('p','project-hub-error','Could not read this project: '+error.message),button('Retry',()=>selectProject(project)));}}
  }
  async function reveal(target,node){
    node.disabled=true;try{await request(target.jobId?'/api/python-builds/reveal':'/api/local-files/reveal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(target)});setNotice('Opened the recorded result in File Explorer.');}
    catch(error){setNotice('Could not reveal this result: '+error.message,true);}finally{node.disabled=false;}
  }
  function disclosure(label,values,render){const section=el('details','project-hub-records');section.open=true;section.append(el('summary',null,`${label} · ${values.length}`));const body=el('div','project-hub-record-body');if(!values.length)body.append(el('p','project-hub-empty','No result recorded.'));for(const value of values)body.append(render(value));section.append(body);return section;}
  function recordPath(value){const row=el('div','project-hub-record'),copy=el('div');copy.append(el('strong','project-hub-path',value.path),el('small',null,`${value.tool||'Build output'} · ${date(value.at)}`));row.append(copy);if(value.reveal){const open=button('Show in Explorer',()=>reveal(value.reveal,open));row.append(open);}return row;}
  function renderDetail(project){
    detail.replaceChildren();const heading=el('div','project-hub-detail-heading');heading.append(el('span','project-hub-eyebrow',types[project.type]||types.unknown),el('h3',null,project.project),el('p','project-hub-path',project.folder||'Project folder unavailable'));detail.append(heading);
    const pin=button(view.pinned.has(project.project)?'Unpin project':'Pin project',()=>{
      if(view.pinned.has(project.project))view.pinned.delete(project.project);else view.pinned.add(project.project);
      pin.textContent=view.pinned.has(project.project)?'Unpin project':'Pin project';pin.setAttribute('aria-pressed',String(view.pinned.has(project.project)));renderList();saveView(view.pinned.has(project.project)?'Project pinned at the top in this browser.':'Project unpinned in this browser.');
    },'project-hub-pin');pin.setAttribute('aria-pressed',String(view.pinned.has(project.project)));heading.append(pin);
    const actions=el('div','project-hub-actions');
    const folder=button('Open folder',async()=>{folder.disabled=true;try{await request('/api/project-hub/reveal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project:project.project})});setNotice('Opened the original project folder.');}catch(error){setNotice('Could not open folder: '+error.message,true);}finally{folder.disabled=false;}});
    const preview=button('Preview',()=>{if(!window.VantaProjectPreview?.show)return setNotice('Project preview is unavailable. Reload Vanta and retry.',true);dialog.close();window.VantaProjectPreview.show(project.project);});
    const resume=button('Continue in chat',()=>{const result=window.VantaProjectChat?.open({project:project.project,type:project.type});if(!result?.opened)return setNotice(result?.message||'The chat is not ready. Reload Vanta and retry.',true);dialog.close();document.getElementById('message-input')?.focus();},'project-hub-primary');resume.disabled=!['application','desktop','python','website'].includes(project.type);
    const download=el('a',null,'Download handoff');download.href='/api/project-hub/export?'+new URLSearchParams({project:project.project});download.setAttribute('download',project.project+'-handoff.json');actions.append(resume,folder,preview,download);detail.append(actions);
    const tasks=el('div','project-hub-actions project-hub-tasks');tasks.setAttribute('aria-label','Prepare project task');
    for(const [intent,label]of [['repair','Fix recorded failures'],['verify','Verify project'],['review','Review code']]){
      const prepare=button(label,()=>{const result=window.VantaProjectChat?.open({project:project.project,type:project.type,intent});if(!result?.opened)return setNotice(result?.message||'Chat is unavailable. Reload Vanta and retry.',true);dialog.close();document.getElementById('message-input')?.focus();});
      prepare.disabled=!['application','desktop','python','website'].includes(project.type);tasks.append(prepare);
    }
    detail.append(tasks,el('p','project-hub-scope','Project actions prepare a chat draft for you to review and send. Existing drafts and tool settings are preserved.'));
    const facts=el('div','project-hub-facts');for(const [label,value]of [['Files saved',project.counts?.files??0],['Recorded checks',project.counts?.checks??0],['Recorded failures',project.counts?.failedChecks??0],['Build outputs',project.counts?.artifacts??0]]){const fact=el('div');fact.append(el('strong',null,value),el('span',null,label));facts.append(fact);}detail.append(facts);
    detail.append(el('p','project-hub-scope',`${project.runtime?.running?'Managed application is running.':'No managed application is running.'} Last recorded activity: ${date(project.lastActivityAt)}. Historical checks describe those runs; they do not verify newer edits.`));
    const fileLabel=el('label','project-hub-record-filter','Find recorded files or outputs'),fileSearch=el('input');fileSearch.type='search';fileSearch.setAttribute('aria-label','Find recorded files or outputs');fileSearch.placeholder='Path or filename';fileLabel.append(fileSearch);detail.append(fileLabel);
    const savedFiles=disclosure('Files saved',project.filesSaved||[],recordPath);detail.append(savedFiles);
    const failedLabel=el('label','project-hub-failed-filter'),failedOnly=el('input');failedOnly.type='checkbox';failedLabel.append(failedOnly,el('span',null,'Show failed checks only'));detail.append(failedLabel);
    const checkSection=disclosure('Checks and commands',project.checks||[],check=>{
      const row=el('div','project-hub-record'),copy=el('div'),label=check.success===true?'Command succeeded':check.success===false?'Needs attention':check.status==='running'?'In progress':'Incomplete / not recorded';
      copy.append(el('strong',null,[check.tool,check.script].filter(Boolean).join(' · ')),el('small',null,`${date(check.at)}${Number.isInteger(check.exitCode)?' · Exit '+check.exitCode:''}`));
      const report=check.testReport;if(report){const counts=el('p','project-hub-test-counts');counts.textContent=['executed','passed','failed','errors','skipped'].filter(key=>Number.isInteger(report[key])).map(key=>`${key} ${report[key]}`).join(' · ');copy.append(counts);}
      if(check.logWarning)copy.append(el('p','project-hub-error',check.logWarning));
      if(check.logsAvailable===true&&/^[a-f0-9-]{36}$/i.test(check.commandLogId||'')){const logs=el('a','project-hub-log-link','Download command logs');logs.href='/api/project-command-logs/export?'+new URLSearchParams({project:project.project,id:check.commandLogId,stream:'both'});logs.setAttribute('download','');copy.append(logs);}
      const stateLabel=el('span','project-hub-check-state',`${label} · ${check.status||'not_recorded'}`);stateLabel.dataset.state=check.success===true?'success':check.success===false?'failure':'unknown';row.dataset.failed=String(check.success===false||check.status==='failed');row.append(copy,stateLabel);return row;
    });detail.append(checkSection);
    const artifacts=disclosure('Recorded build outputs',project.artifacts||[],artifact=>{const row=recordPath(artifact);row.firstChild.append(el('p','project-hub-scope',`${artifact.functionalityVerified?'A behavior check was recorded.':'Application behavior was not verified.'} Current artifact bytes have not been rechecked by this view.`));return row;});detail.append(artifacts);
    const filterNote=el('p','project-hub-scope');filterNote.setAttribute('role','status');detail.append(filterNote);
    const applyFilters=()=>{
      const query=fileSearch.value.trim().toLowerCase();let files=0,checks=0;
      for(const section of [savedFiles,artifacts])for(const row of section.querySelectorAll('.project-hub-record')){row.hidden=!row.querySelector('.project-hub-path')?.textContent.toLowerCase().includes(query);if(!row.hidden)files++;}
      for(const row of checkSection.querySelectorAll('.project-hub-record')){row.hidden=failedOnly.checked&&row.dataset.failed!=='true';if(!row.hidden)checks++;}
      filterNote.textContent=`Showing ${files} recorded file/output entries and ${checks} checks. Filters do not change saved history or establish current verification.`;
    };fileSearch.addEventListener('input',applyFilters);failedOnly.addEventListener('change',applyFilters);applyFilters();
    detail.append(el('p','project-hub-scope','File entries record successful saves, not exact before/after diffs. Handoff downloads exclude chat text, raw logs, source content, and credential settings.'));
  }
  function open(){if(!dialog.open){document.dispatchEvent(new Event('vanta-projects-open'));dialog.showModal();search.focus();}void refreshProjects();}
  trigger.addEventListener('click',open);search.addEventListener('input',renderList);type.addEventListener('change',renderList);
  sort.addEventListener('change',()=>{renderList();saveView('Project order saved in this browser. Pins remain first.');});pinnedOnly.addEventListener('change',()=>{renderList();saveView('Project filter saved in this browser.');if(!state.selected){const first=orderedProjects().find(item=>!pinnedOnly.checked||view.pinned.has(item.project));if(first)void selectProject(first.project);}});
  dialog.addEventListener('close',()=>{state.version++;state.inventoryController?.abort();state.detailController?.abort();refresh.disabled=false;});
  dialog.addEventListener('click',event=>{if(event.target===dialog){const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close();}});
  window.VantaProjects=Object.freeze({open,refresh:refreshProjects});emptyDetail();
})();
