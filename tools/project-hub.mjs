const SLUG=/^[a-z0-9][a-z0-9-]{0,49}$/;
const WRITES=new Set(['site_create','site_write','site_patch','site_clone','site_import_source','file_write','local_file_write','local_file_patch','python_ci_generate']);
const COMMANDS=new Set(['site_task','site_install','site_check','site_dev_start','python_build','python_project','python_smoke','python_benchmark','python_dependencies']);
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const name=value=>typeof value==='string'&&/^[\w .:/-]{1,100}$/.test(value)?value:null;
const text=value=>typeof value==='string'?value:null;
const fail=(message,status)=>Object.assign(Error(message),{status});
const normalized=value=>String(value||'').replaceAll('\\','/');
const sortRecent=(a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0);
function testCounts(report){
  if(!report||typeof report!=='object')return null;
  const result={};for(const key of ['framework','status'])if(name(report[key]))result[key]=report[key];
  for(const key of ['collected','testsRun','executed','passed','failed','errors','skipped','collectionErrors','unexpectedSuccesses'])if(Number.isSafeInteger(report[key])&&report[key]>=0)result[key]=report[key];
  return result;
}
function outcome(value){
  const report=testCounts(value.testReport),badCounts=report&&['failed','errors','collectionErrors','unexpectedSuccesses'].some(key=>report[key]>0);
  const executed=report?.executed??(Number.isSafeInteger(report?.testsRun)?Math.max(0,report.testsRun-(report.skipped||0)):0);
  if(report&&(badCounts||report.status==='failed'))return {success:false,status:'failed',testReport:report};
  if(report&&(executed===0||['no_tests','all_skipped','needs_setup','needs_input'].includes(report.status)))return {success:false,status:report.status==='passed'?'incomplete':report.status||'incomplete',testReport:report};
  if(value.recoverable===true||/^needs_|^(?:running|queued|interrupted|stopped|cancelled|timed_out)$/.test(value.status||''))return {success:value.recoverable?false:null,status:name(value.status)||'incomplete',...(report?{testReport:report}:{})};
  if(value.success===false||value.error||Number.isInteger(value.exitCode)&&value.exitCode!==0)return {success:false,status:'failed',...(report?{testReport:report}:{})};
  return {success:value.success===true?true:null,status:value.success===true?'completed':'not_recorded',...(report?{testReport:report}:{})};
}

export function createProjectHub({listProjects,inspectProject,getHistory,now=()=>new Date()}={}){
  const timestamp=()=>new Date(now()).toISOString();
  async function names(){return [...new Set((await listProjects()).filter(value=>typeof value==='string'&&SLUG.test(value)))];}
  function evidence(project,history){
    const files=new Map(),checks=[],artifacts=new Map(),runs=[],times=[];
    const teams=(history.teams||[]).filter(value=>value&&value.project===project),jobs=(history.jobs||[]).filter(value=>value&&value.project===project);
    const jobsById=new Map(jobs.filter(job=>job.result).map(job=>[job.id,job]));
    const teamById=new Map(teams.map(task=>[task.id,task]));
    const fingerprint=action=>JSON.stringify([action.tool,action.project||project,action.file,action.savedTo,action.script,action.success,action.status,action.jobId||action.buildJobId]);
    const mirrored=new Map(teams.map(task=>[task.id,new Set((task.actions||[]).map(fingerprint))]));
    const addTime=value=>{const at=time(value);if(at)times.push(at);return at;};
    function add(value,{at,source,defaultProject,role,skipJob=true}={}){
      if(!value||typeof value!=='object'||(value.project||defaultProject)!==project)return;
      if(skipJob&&jobsById.has(value.jobId||value.buildJobId))return;
      at=addTime(value.endedAt||value.at||value.timestamp||at);
      const tool=name(value.tool)||'recorded operation',result=outcome(value);
      const saved=value.success===true&&!value.error&&!value.recoverable&&!value.noOp&&!['unchanged','already_applied'].includes(value.status)&&value.patched!==false;
      if(saved&&(WRITES.has(tool)||value.kind==='write')){
        const path=text(value.savedTo)||text(value.workspaceFile)||(value.file?`projects/${project}/${value.file}`:`projects/${project}`);
        const record={path,tool,at,role:name(role),reveal:source||null};const key=normalized(path);
        if(!files.has(key)||(Date.parse(at)||0)>=(Date.parse(files.get(key).at)||0))files.set(key,record);
      }
      if(COMMANDS.has(tool)&&!(tool==='python_project'&&value.plan&&value.status==='planned')&&!(tool==='python_dependencies'&&value.kind==='read'))checks.push({tool,script:name(value.script),...result,at,exitCode:Number.isInteger(value.exitCode)?value.exitCode:null,functionalityVerified:value.functionalityVerified===true&&result.success===true,source:source||null,...(/^[a-f0-9-]{36}$/i.test(value.commandLogId||'')?{commandLogId:value.commandLogId,logsAvailable:value.logsAvailable===true}:{}),...(value.logWarning?{logWarning:text(value.logWarning)}:{})});
      const built=saved||value.artifactVerified===true&&(value.buildSucceeded===true||value.build?.success===true);
      if(built)for(const [index,artifact] of (Array.isArray(value.artifacts)?value.artifacts:[]).entries()){
        const path=text(artifact.path)||text(artifact.savedTo)||text(artifact.file);if(!path)continue;
        const record={path,at,sha256:/^[a-f0-9]{64}$/i.test(artifact.sha256||'')?artifact.sha256:null,currentBytesVerified:false,functionalityVerified:value.functionalityVerified===true&&result.success===true,reveal:source?.jobId?{jobId:source.jobId,artifactIndex:index}:index===0?source||null:null};
        const key=normalized(path);if(!artifacts.has(key)||(Date.parse(at)||0)>=(Date.parse(artifacts.get(key).at)||0))artifacts.set(key,record);
      }
    }
    for(const task of teams){
      const at=addTime(task.updatedAt||task.endedAt||task.createdAt);runs.push({id:text(task.id),kind:'team',status:name(task.status)||'not_recorded',at});
      (task.actions||[]).forEach((action,actionIndex)=>add(action,{at,defaultProject:task.project,source:task.id?{taskId:task.id,actionIndex}:null,role:action.agentRole||action.role}));
    }
    for(const session of history.sessions||[])for(const message of session.messages||[]){
      if(message.role!=='assistant')continue;
      const actions=(message.actions||[]).filter(action=>action&&action.project===project);if(!actions.length)continue;
      const at=addTime(message.endedAt||message.createdAt||session.updatedAt||session.createdAt);
      const teamId=message.team?.id,mirror=teamById.has(teamId)?mirrored.get(teamId):null;
      if(!mirror)runs.push({id:text(message.id),kind:'chat',status:name(message.responseState)||'not_recorded',at});
      (message.actions||[]).forEach((action,actionIndex)=>{if(!mirror?.has(fingerprint(action)))add(action,{at,source:session.id&&message.id?{sessionId:session.id,messageId:message.id,actionIndex}:null,role:action.agentRole||action.role});});
    }
    for(const job of jobs){
      const at=addTime(job.endedAt||job.startedAt);runs.push({id:text(job.id),kind:'build_job',status:name(job.status)||'not_recorded',at});
      const result=job.result;if(!result){if(['failed','interrupted','running','stopped','cancelled'].includes(job.status))add({tool:job.tool,project,status:job.status,success:job.status==='failed'?false:undefined},{at,source:{jobId:job.id},skipJob:false});continue;}
      if(job.tool==='python_project'&&(result.status==='planned'||result.plan&&!result.build&&!result.artifacts?.length))continue;
      add({...result,tool:job.tool,project,script:result.script||job.tool,buildSucceeded:result.build?.success===true,kind:job.tool==='python_ci_generate'?'write':'command'},{at,source:{jobId:job.id,artifactIndex:0},skipJob:false});
    }
    const values={filesSaved:[...files.values()].sort(sortRecent),checks:checks.sort(sortRecent),artifacts:[...artifacts.values()].sort(sortRecent),runs:runs.sort(sortRecent)};
    return {...values,lastActivityAt:times.sort().at(-1)||null,counts:{files:files.size,checks:checks.length,failedChecks:checks.filter(check=>check.success===false).length,artifacts:artifacts.size}};
  }
  function projectInfo(project,info,history,asOf){
    const runtime=info.runtime||{};
    return {schema:1,asOf,project,type:['desktop','python','website','application'].includes(info.type)?info.type:'unknown',folder:text(info.folder),runtime:{running:runtime.running===true,launched:runtime.launched===true,status:name(runtime.status)||'not_running',script:name(runtime.script),startedAt:time(runtime.startedAt),exitCode:Number.isInteger(runtime.exitCode)?runtime.exitCode:null},previewAvailable:info.previewAvailable===true,...evidence(project,history)};
  }
  async function detail(project){
    if(typeof project!=='string'||!SLUG.test(project))throw fail('Choose an existing project by its lowercase folder name.',400);
    if(!(await names()).includes(project))throw fail('This project is no longer available.',404);
    const history=await getHistory();return projectInfo(project,await inspectProject(project),history,timestamp());
  }
  async function inventory(){
    const available=await names(),history=await getHistory(),asOf=timestamp();
    const projects=await Promise.all(available.map(async project=>{
      try{
        const detail=projectInfo(project,await inspectProject(project),history,asOf);
        const latestBuild=detail.checks.find(check=>/build|python_project/.test(check.tool)||check.script==='build')||null;
        const {filesSaved,checks,artifacts,runs,...summary}=detail;return {...summary,latestCheck:checks[0]||null,latestBuild};
      }catch{return {schema:1,asOf,project,type:'unknown',folder:null,runtime:{running:false,status:'unknown'},previewAvailable:false,lastActivityAt:null,counts:{files:0,checks:0,failedChecks:0,artifacts:0},latestCheck:null,latestBuild:null,error:'Project metadata could not be read. Inspect its manifest before continuing.'};}
    }));
    return {schema:1,asOf,projects:projects.sort((a,b)=>(Date.parse(b.lastActivityAt)||0)-(Date.parse(a.lastActivityAt)||0)||a.project.localeCompare(b.project))};
  }
  async function report(project){return {...await detail(project),scope:{evidence:'Recorded tool results for this managed project. Historical checks do not establish current source correctness.',files:'Successful save records, not exact before/after differences.',artifacts:'Recorded outputs; their current bytes have not been reverified by this report.',privacy:'Chat prompts, assistant prose, raw errors, command logs, source content and credential configuration are excluded.'}};}
  return {inventory,detail,report};
}
