import {createHash} from 'node:crypto';

const MISSING_READ_TOOLS=new Set(['site_read','site_excerpt','site_grep']);

/** Negative observations are task-local and revision-bound. The caller must
 * freshly validate path safety and absence before check(), including paths
 * excluded from source revisions. Reuse never represents a successful read.
 */
export function createMissingFileReadGuard(){
  const owners=new WeakMap();
  function records(owner){
    if(!owner||(typeof owner!=='object'&&typeof owner!=='function'))return null;
    let entries=owners.get(owner);if(!entries){entries=new Map();owners.set(owner,entries);}return entries;
  }
  function identity(tool,args,state){
    return MISSING_READ_TOOLS.has(tool)&&state?.projectId&&state?.revision
      ?callSignature(tool,{...args,projectId:state.projectId,sourceRevision:state.revision}):null;
  }
  return {
    has({owner,tool,args,state}){const key=identity(tool,args,state);return Boolean(key&&records(owner)?.has(key));},
    check({owner,tool,args,state,role,stillMissing=false}){
      const key=identity(tool,args,state),entries=records(owner),prior=key&&entries?.get(key);
      if(!prior)return null;
      if(!stillMissing){entries.delete(key);return null;}
      prior.reuses++;
      return {...structuredClone(prior.result),executed:false,missingReadReuse:{reused:true,fromRole:prior.role,toRole:role||'chat',observedAt:prior.at,sourceRevision:state.revision,count:prior.reuses,...(prior.receiptId?{failureReceiptId:prior.receiptId}:{})},
        guidance:'This exact missing-file observation was already recorded at the unchanged source revision. Use an actual existing path from existingFiles or site_files; create the requested file only if the task requires it. No read succeeded and no file was created.'};
    },
    observe({owner,tool,args,state,role,result}){
      const key=identity(tool,args,state),entries=records(owner);
      if(!key||!entries||result?.code!=='PROJECT_FILE_NOT_FOUND'||result.success!==false||result.exists!==false||result.sourceStable!==true||result.sourceRevision!==state.revision||result.missingReadReuse||!result.existingFiles)return false;
      // Discard older revisions of this project, but retain other project facts.
      for(const [id,entry] of entries)if(entry.projectId===state.projectId&&entry.result.sourceRevision!==state.revision)entries.delete(id);
      const saved=structuredClone(result);delete saved.executionEvidence;
      entries.set(key,{projectId:state.projectId,role:role||'chat',at:new Date().toISOString(),reuses:0,result:saved,receiptId:result.executionEvidence?.id});
      while(entries.size>64)entries.delete(entries.keys().next().value);
      return true;
    },
    handoff(owner,state){
      const unique=new Map();
      for(const entry of records(owner)?.values()||[])if(entry.projectId===state?.projectId&&entry.result.sourceRevision===state?.revision){
        const result=entry.result;unique.set(result.file,{file:result.file,exists:false,sourceRevision:result.sourceRevision,observedBy:entry.role,existingFiles:structuredClone(result.existingFiles)});
      }
      return [...unique.values()].slice(-8);
    },
    forget(owner){if(owner&&(typeof owner==='object'||typeof owner==='function'))owners.delete(owner);}
  };
}

const PATH_KEYS=new Set(['file','path','folder','directory']);
const READ_ONLY_TOOLS=new Set([
  'site_list','site_files','site_inspect','site_search','site_command_logs','site_read','site_grep','site_excerpt','site_status','site_dev_status','site_archive_list',
  'local_file_list','local_file_open','local_file_read','local_file_inspect','local_file_archive_list','local_file_archive_find',
  'local_fs_list','local_fs_open','file_list','file_read',
  'desktop_windows','desktop_snapshot','desktop_inspect','browser_screen','browser_recall',
  'search_web','read_web_page','research_lookup','research_read','codex_status','noca_status','noca_schema','integration_status','knowledge_collections','knowledge_search'
]);
const STATE_CHANGING_TOOLS=new Set([
  'site_create','site_write','site_patch','site_clone','site_import_source','site_install','site_task','site_dev_start','site_package',
  'file_write','local_file_write','local_file_patch','local_file_data_import','local_file_android',
  'python_dependencies','python_environment','python_ci_generate','python_build','python_project','git_repository',
  'desktop_click','desktop_type','desktop_key','desktop_scroll','desktop_drag','desktop_launch','desktop_focus',
  'browser_open','browser_connect','browser_automate','cloudflare_deploy','cloudflare_domain_attach'
]);
const TRANSIENT_STATUSES=new Set(['rate_limited','timeout','needs_snapshot','needs_target','waiting','busy','cancelled','stopped']);
const PREFLIGHT_FAILURE_STATUSES=new Set(['needs_context','needs_input','needs_correction','needs_setup']);
const PROJECT_FAILURE_LIMIT=3;

function canonicalValue(value,depth=0){
  if(depth>128)throw new TypeError('Arguments too deep for a reliable retry signature.');
  if(value===null||typeof value!=='object')return JSON.stringify(value)??'null';
  if(Array.isArray(value))return '['+value.map(item=>canonicalValue(item,depth+1)).join(',')+']';
  return '{'+Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>{
    const item=PATH_KEYS.has(key)&&typeof value[key]==='string'?value[key].replaceAll('\\','/').replace(/^(?:\.\/)+/,''):value[key];
    return JSON.stringify(key)+':'+canonicalValue(item,depth+1);
  }).join(',')+'}';
}

function callSignature(tool,args){
  try{const normalized=typeof args==='string'?args:canonicalValue(args??{});
    return createHash('sha256').update(String(tool||'unknown')+'\0'+normalized).digest('hex');
  }catch{return null;}
}

function isStateMutationSuccess(tool,args,result){
  if(!result||result.success===false||result.error||result.recoverable||result.noOp===true||result.written===false||result.patched===false)return false;
  if(tool==='git_repository')return result.success===true&&['init','branch','commit','tag'].includes(args?.action);
  if((tool==='python_project'&&['inspect','verify'].includes(args?.action))||(tool==='python_environment'&&args?.action==='status')||(tool==='python_dependencies'&&args?.action==='check'))return false;
  if(tool==='site_task')return typeof result.executionEvidence?.sourceRevision==='string'&&typeof result.executionEvidence.afterRevision==='string'&&result.executionEvidence.sourceRevision!==result.executionEvidence.afterRevision;
  if(tool==='browser_automate')return Array.isArray(result.steps)&&result.steps.some(step=>step?.status==='completed');
  if(tool==='local_file_data_import'||tool==='local_file_android')return (args?.action||'inspect')!=='inspect';
  if(tool==='python_run')return result.exitCode===0;
  return STATE_CHANGING_TOOLS.has(tool);
}

function isGuardableFailure(tool,result){
  if(READ_ONLY_TOOLS.has(tool)||!result||typeof result!=='object')return false;
  if(result.success!==false&&!result.error)return false;
  if(result.status==='not_executed'||['REPEATED_FAILED_CALL','TOOL_PROJECT_RETRY_STALLED'].includes(result.code))return false;
  if(result.executed===false&&!PREFLIGHT_FAILURE_STATUSES.has(result.status))return false;
  if(TRANSIENT_STATUSES.has(result.status))return false;
  if(/(?:TIMEOUT|TIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ABORT|HTTP_(?:429|5\d\d))/i.test(String(result.code||''))||/\b(?:timed?\s*out|timeout|temporarily unavailable|connection reset|rate limit)\b/i.test(String(result.error||result.message||'')))return false;
  return true;
}

function patchRecoveryHint(tool,result){
  if(tool!=='site_patch'||result.recoverable!==true)return null;
  const hint={};
  if(typeof result.diagnostics==='string')hint.diagnostics=result.diagnostics.slice(0,1600);
  if(/^[a-f0-9]{64}$/.test(result.fileSha256||''))hint.fileSha256=result.fileSha256;
  const next=result.nextTool,args=next?.arguments;
  if(next?.name==='site_excerpt'&&typeof args?.project==='string'&&args.project.length<=50&&typeof args.file==='string'&&args.file.length<=2000&&Number.isSafeInteger(args.start)&&args.start>0&&Number.isSafeInteger(args.count)&&args.count>0&&args.count<=60)hint.nextTool={name:'site_excerpt',arguments:{project:args.project,file:args.file,start:args.start,count:args.count}};
  return Object.keys(hint).length?hint:null;
}

/** A failed project check can be diagnosed by a later implementation role.
 * Preserve the failure and stop dispatching this role's stale proposals. This
 * is a handoff, never a successful check or permission to replay the command.
 */
export function teamFailedCheckHandoff({role,type,readOnly,project,tool,args,blockedRetry}={}){
  const toRole={researcher:'coder',tester:'improver',reviewer:'improver'}[role];
  if(!toRole||type!=='project'||readOnly||!project||tool!=='site_task'||
    !['test','check','lint','build'].includes(args?.script)||args.project&&args.project!==project||
    blockedRetry?.code!=='REPEATED_FAILED_CALL'||blockedRetry.executed!==false||
    blockedRetry.blockedRetries<2||blockedRetry.originalFailure?.tool!==tool)return null;
  return {code:'TEAM_FAILED_CHECK_HANDOFF',fromRole:role,toRole,taskComplete:false,
    pending:true,project,command:{tool,arguments:structuredClone(args)},
    originalFailure:structuredClone(blockedRetry.originalFailure),
    message:`${role} could not repair a failing project check. The failed check and saved work are handed to ${toRole}; implementation and verification remain unfinished.`,
    guidance:'Inspect the current source and complete command diagnostics with site_command_logs. Correct the reported implementation or test-fixture defect before rerunning this check. Preserve meaningful assertions and all original acceptance requirements. No pending tool proposal is replayed, no failed result becomes successful, and a handoff alone cannot complete the task.'};
}

/**
 * Prevents unchanged failed non-read calls and bounded project-command loops.
 * Original failures remain intact; successful observations are not mutations.
 */
export function createFailedCallGuard({project=null}={}){
  let epoch=0;
  const failures=new Map();
  const observedVersions=new Map();
  const projectFailures=new Map();
  function advance(){epoch++;failures.clear();projectFailures.clear();}
  function observeState(key,version){
    if(typeof key!=='string'||typeof version!=='string')return false;
    const previous=observedVersions.get(key);observedVersions.set(key,version);
    while(observedVersions.size>256)observedVersions.delete(observedVersions.keys().next().value);
    if(previous!==undefined&&previous!==version){advance();return true;}return false;
  }
  function projectKey(tool,args){
    if(!['git_repository','site_task'].includes(tool))return null;
    // Initialization/installation can repair the prerequisite. Keep their own
    // bounded budget so a circuit never blocks the first repair attempt.
    const repair=tool==='git_repository'&&args?.action==='init'||tool==='site_task'&&args?.script==='install';
    return callSignature(tool,{project:args?.selectionId||project||args?.project||'current',repair});
  }

  return {
    epoch:()=>epoch,
    hasFailures:()=>failures.size>0,
    observeState,
    reset(){
      advance();
    },
    check(tool,args){
      if(READ_ONLY_TOOLS.has(tool))return null;
      const key=callSignature(tool,args);
      if(!key)return null;
      const group=projectFailures.get(projectKey(tool,args)),circuit=group?.attempts>=PROJECT_FAILURE_LIMIT;
      const exact=failures.get(key),prior=exact||(circuit?group.last:null);
      if(!prior||prior.epoch!==epoch)return null;
      const blockedCount=circuit?++group.blockedCount:++prior.blockedCount;
      return {
        success:false,
        status:'not_executed',
        executed:false,
        recoverable:true,
        code:circuit&&!exact?'TOOL_PROJECT_RETRY_STALLED':'REPEATED_FAILED_CALL',
        blockedRetries:blockedCount,
        ...(circuit?{scope:'tool_project',failedCalls:group.attempts,failureLimit:PROJECT_FAILURE_LIMIT}:{}),
        originalFailure:{
          tool:prior.tool,
          code:prior.code,
          status:prior.status,
          error:prior.error,
          at:prior.at,
          ...(prior.receiptId?{receiptId:prior.receiptId}:{}),
          ...(prior.patchRecovery?structuredClone(prior.patchRecovery):{})
        },
        ...(prior.patchRecovery?structuredClone(prior.patchRecovery):{}),
        message:circuit?`Stopped ${tool} retries for this project after ${group.attempts} failed calls without a state change. Last failure: ${prior.error}`:`Skipped identical retry of failed ${tool}: no state change has been observed since it failed (${prior.error}).`,
        guidance:tool==='git_repository'?'Inspect the recorded Git prerequisite. Use action="init" only if repository initialization is intended and authorized; otherwise continue independent work or report the blocker. Read-only status/diff/log calls do not repair Git state. No operation is replayed automatically.':circuit?'Inspect site_inspect and site_command_logs, then repair the actual script, arguments or source before retrying. Do not vary no-progress commands or make unrelated edits to reset the guard. No failed check became successful.':'Inspect the recorded error and current files/state, fix the root cause or change arguments/tool before retrying. Do not repeat identical failed calls.'
      };
    },
    observe(tool,args,result){
      let mutated=false;
      const evidence=result?.executionEvidence;
      if(evidence?.projectId&&typeof evidence.afterRevision==='string'){
        mutated=observeState('source:'+evidence.projectId,evidence.afterRevision);
        if(!mutated&&typeof evidence.sourceRevision==='string'&&evidence.sourceRevision!==evidence.afterRevision){advance();mutated=true;}
      }else if(result?.projectIdentity?.projectId&&typeof result.sourceRevision==='string')mutated=observeState('source:'+result.projectIdentity.projectId,result.sourceRevision);
      if(READ_ONLY_TOOLS.has(tool)&&result&&result.success!==false&&!result.error&&!result.recoverable){
        const version=result.fullFileSha256||result.sha256||result.fileVersion;
        const key=callSignature(tool,args);
        if(key&&typeof version==='string'){
          mutated=observeState(key,version)||mutated;
        }
      }
      if(isStateMutationSuccess(tool,args,result)){
        if(!mutated)advance();
        return {mutated:true,epoch};
      }
      if(isGuardableFailure(tool,result)){
        const key=callSignature(tool,args);
        if(!key)return {recorded:false,epoch};
        if(!failures.has(key)){
          failures.set(key,{
            tool,
            epoch,
            code:result.code||null,
            status:result.status||'failed',
            error:String(result.error||result.message||result.detail||'Tool call failed.').slice(0,500),
            at:new Date().toISOString(),
            blockedCount:0,
            receiptId:result.executionEvidence?.id,
            patchRecovery:patchRecoveryHint(tool,result)
          });
        }
        const groupKey=projectKey(tool,args);
        if(groupKey){const group=projectFailures.get(groupKey)||{attempts:0,blockedCount:0};group.attempts++;group.last=failures.get(key);projectFailures.set(groupKey,group);}
        while(failures.size>256)failures.delete(failures.keys().next().value);
        while(projectFailures.size>64)projectFailures.delete(projectFailures.keys().next().value);
        return {recorded:true,mutated,epoch};
      }
      return {recorded:false,mutated,epoch};
    }
  };
}
