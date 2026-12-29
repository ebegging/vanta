// This is a deterministic shortcut for explicit, bounded edits, not a claim
// that an arbitrary task is easy. Unknown scope uses the ordinary workflow.
const sourceExtension=/\.(?:[cm]?[jt]sx?|pyw?|html?|css|scss|md|txt|json|ya?ml|toml|xml|vue|svelte)$/i;
const sensitivePath=/(?:^|\/)(?:\.env(?:\.|$)|(?:package(?:-lock)?|composer|manifest)\.json$|(?:requirements(?:\.[^/]+)?\.txt|pyproject\.toml|Cargo\.(?:toml|lock)|go\.(?:mod|sum))$)|(?:^|[\/_.-])(?:auth|login|security|credentials?|secrets?|payments?|billing|permissions?|crypto|signatures?|migrations?|workflows?|deploy|release)(?:[\/_.-]|$)/i;
const complexIntent=/\b(?:architect(?:ure)?|refactor|migrat\w*|integrat\w*|implement|algorithm|authentication|authorization|encrypt\w*|decrypt\w*|cryptograph\w*|password|credential|secret|token|permission|payment|billing|checkout|database|schema|dependency|dependencies|install|deploy|publish|release|network|api|performance|benchmark|race|thread|concurren\w*|deadlock|memory leak|root cause|security|vulnerability|multiple files|across (?:the|all)|entire project|also|afterwards)\b/i;
const normalize=value=>String(value||'').replace(/\\/g,'/').replace(/^\.\//,'');
const pathTokens=/(?:[\w.-]+\/)*[\w.-]+\.[a-zA-Z][a-zA-Z0-9]{0,9}\b/g;
function boundedEdit(objective){
 let command=objective.trim().replace(/[.!]\s*$/,'').replace(/^[Pp]lease\s+/,'').replace(/["'`]?<target>["'`]?/g,'<target>');
 // Only known verification suffixes may follow the edit. Matching a small
 // phrase anywhere in a broader objective is not sufficient to skip planning.
 const verification=/(?:,?\s+(?:and\s+|then\s+)?)(?:run (?:the )?(?:existing )?(?:unit )?tests|review (?:the )?(?:source|change)|verify (?:the )?change)\s*$/i;
 while(verification.test(command))command=command.replace(verification,'').replace(/,\s*$/,'');
 const quoted='(?:"[^"\\r\\n]{0,160}"|\\x27[^\\x27\\r\\n]{0,160}\\x27|\\x60[^\\x60\\r\\n]{0,160}\\x60)';
 const patterns=[
  '(?:correct|fix) (?:the )?(?:(?:spelling )?typo|spelling|punctuation) in <target>',
  'replace '+quoted+' with '+quoted+' in <target>',
  '(?:change|update|rename) (?:the )?(?:label|caption|button text|heading|title|message|tooltip|text|placeholder) in <target> (?:from '+quoted+' )?to '+quoted,
  '(?:set|change|adjust|update) (?:the )?(?:margin|padding|font[- ]size|line[- ]height|border[- ]radius|gap) in <target> to \\d+(?:\\.\\d+)?(?:px|rem|em|%)?',
  '(?:set|change|update) (?:the )?(?:constant(?: [A-Za-z_][A-Za-z_0-9]*)?|default value) in <target> to (?:-?\\d+(?:\\.\\d+)?|true|false)'
 ];
 return patterns.some(pattern=>new RegExp('^(?:'+pattern+')$','i').test(command));
}
function aliases(task,file){
 const canonical=normalize(file.path);
 if(task.type==='project')return {canonical,relative:canonical,names:[canonical,'projects/'+task.project+'/'+canonical,task.project+'/'+canonical]};
 const selection=task.localFiles[0],prefix=selection.id+'/';
 if(!canonical.startsWith(prefix))return null;
 const relative=canonical.slice(prefix.length);
 return {canonical,relative,selectionId:selection.id,names:[relative]};
}
export function chooseSimpleEditRoute(task,current){
 if(task.workflowMode==='full'||task.readOnly||!['project','local-edit'].includes(task.type)||!current?.projectId||!current.revision||!Array.isArray(current.files))return null;
 if(task.type==='local-edit'&&task.localFiles?.length!==1)return null;
 if(task.hostingRequested||task.requirements?.some(item=>item.contract)||task.actions?.some(item=>item.success===false||item.error||item.recoverable))return null;
 const objective=String(task.objective||'').trim();
 if(objective.length>1200||complexIntent.test(objective))return null;
 // Match actual inventory paths, not inferred filenames. Unknown path tokens,
 // ambiguous basenames and multiple targets keep Planning and Research.
 const tokens=[...new Set((normalize(objective).match(pathTokens)||[]))];
 if(!tokens.length)return null;
 const candidates=current.files.filter(file=>/^[a-f\d]{64}$/i.test(file.sha256||'')).map(file=>({file,...aliases(task,file)})).filter(item=>item.canonical&&sourceExtension.test(item.relative)&&!sensitivePath.test(item.relative));
 const targets=new Set();
 for(const token of tokens){const matches=candidates.filter(item=>item.names.includes(token));if(matches.length!==1)return null;targets.add(matches[0]);}
 if(targets.size!==1)return null;
 const target=[...targets][0];
 if(!boundedEdit(normalize(objective).replace(pathTokens,token=>target.names.includes(token)?'<target>':token)))return null;
 return {kind:'bounded-single-file-edit',projectId:current.projectId,sourceRevision:current.revision,file:target.canonical,relativeFile:target.relative,sha256:target.file.sha256,...(target.selectionId?{selectionId:target.selectionId}:{}),skippedRoles:['orchestrator','researcher'],reason:'The objective names one existing source file and a bounded text, style or constant edit. Coding performs the initial inspection; Testing, Review and final verification remain.'};
}
export function simpleEditRoleSkipReason(task,role,current){
 const route=task.adaptiveRoute;
 if(task.workflowMode==='full'||!route||route.kind!=='bounded-single-file-edit'||!['orchestrator','researcher'].includes(role))return null;
 if(current?.projectId!==route.projectId||current.revision!==route.sourceRevision||!current.files?.some(file=>file.path===route.file&&file.sha256===route.sha256))return null;
 return 'Adaptive single-file edit: '+route.reason+' This '+(role==='orchestrator'?'Planning':'Research')+' stage was not run.';
}
export function simpleEditHandoff(route){
 if(route?.kind!=='bounded-single-file-edit')return '';
 return '\nDETERMINISTIC SINGLE-FILE HANDOFF: '+JSON.stringify({file:route.relativeFile,...(route.selectionId?{selectionId:route.selectionId}:{}),sourceRevision:route.sourceRevision,sha256:route.sha256})+'\nPlanning and Research were skipped for this bounded objective. Read the exact target before editing and preserve unrelated content. If inspection reveals broader dependencies or scope, diagnose them explicitly before making broader changes. This handoff is inventory evidence, not source inspection, execution, or a passed test. Testing, Review and final verification still run.\n';
}
