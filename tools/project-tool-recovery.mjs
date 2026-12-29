import {createHash} from 'node:crypto';
import {currentEvidenceHandoff} from './team-efficiency-policy.mjs';

// Diagnose malformed proposals before a path lookup or a role handoff. Do not
// infer a destination from source code or silently exchange argument fields.
export function fileWriteArgumentProblem(name,args={}){
 if(!['file_write','site_write'].includes(name))return null;
 const invalid=[];
 // site_write also accepts a complete project/file path in project; its normal
 // route resolver validates that form. Never interfere with that resolver.
 if(!(name==='site_write'&&args.file===undefined)&&(typeof args.file!=='string'||!args.file.length||args.file.length>350||/[\x00-\x1f]/.test(args.file)))invalid.push('file');
 if(typeof args.content!=='string')invalid.push('content');
 if(!invalid.length)return null;
 const misplaced=invalid.includes('file')&&typeof args.file==='string'&&/[\r\n]/.test(args.file)&&args.content===undefined;
 const payload=misplaced?args.file:typeof args.content==='string'?args.content:null;
 return {success:false,recoverable:true,status:'needs_correction',executed:false,written:false,code:'FILE_WRITE_ARGUMENTS',file:null,
  argumentIssue:{fields:invalid,...(payload!==null?{contentSha256:createHash('sha256').update(payload).digest('hex')}:{} )},
  message:'Invalid write arguments: '+invalid.join(', ')+'. Supply file as a single relative filename and content as a separate string containing the complete text. Source code is not a filename. No path was opened, no file was changed, and no destination was guessed.',
  guidance:'Choose the intended filename from the task or current inventory, then send both file and content fields. Inspection roles should report the needed edit to Coding rather than proposing an unavailable write.'};
}

// This answers a request for an already-recorded check. It never runs a command
// on behalf of an inspection role and never synthesizes an execution receipt.
export function reusableProjectCheck(task,args,current,operationKey){
 if(task.type!=='project'||args.project!==current.project||!['test','check'].includes(args.script)||!operationKey)return null;
 const relevant=(task.evidenceReceipts||[]).filter(r=>r.tool==='site_task'&&r.projectId===current.projectId&&r.operationIdentity?.key===operationKey);
 const receipt=relevant.at(-1),category=args.script==='test'?'pure_function_tests':'source_syntax',checks=receipt?.evidence?.filter(e=>e.category===category)||[];
 if(!receipt||receipt.script!==args.script||!checks.length||checks.some(e=>e.passed!==true))return null;
 const summary=currentEvidenceHandoff({evidenceReceipts:[receipt]},current)[0];
 if(!summary)return null;
 return {success:true,status:'evidence_reused',executed:false,project:current.project,script:args.script,resolvedTool:'project_check_evidence',
  evidenceReuse:summary,message:'The exact requested check already passed at the current source revision. This returns its recorded evidence; no command was rerun. Review its coverage and record any remaining findings with team_review.'};
}
