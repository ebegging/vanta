import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileWriteArgumentProblem,reusableProjectCheck} from '../tools/project-tool-recovery.mjs';
import {executionReceipt,auditProjectEvidence} from '../tools/project-completion-audit.mjs';
const hash=text=>createHash('sha256').update(text).digest('hex');
const content='value = 3\n',current={project:'fixture',projectId:'project-1',projectType:'python',revision:'r1',files:[{path:'main.py',sha256:hash(content)}]};

test('write diagnostics identify code in a filename without inferring a destination or echoing the code',()=>{
 const result=fileWriteArgumentProblem('file_write',{file:content});
 assert.deepEqual(result.argumentIssue,{fields:['file','content'],contentSha256:hash(content)});
 assert.equal(result.success,false);assert.equal(result.executed,false);assert.equal(result.written,false);assert.equal(result.file,null);assert.equal(result.status,'needs_correction');
 assert.doesNotMatch(JSON.stringify(result),/value = 3|main\.py/);
 assert.equal(fileWriteArgumentProblem('file_read',{file:content}),null);
 for(const file of ['main.py','../outside.py','.env','folder\\file.py'])assert.equal(fileWriteArgumentProblem('file_write',{file,content:''}),null,'Existing path validation remains authoritative');
 assert.equal(fileWriteArgumentProblem('site_write',{project:'projects/fixture/main.py',content}),null,'Keep supported route resolution');
 for(const file of [null,'','a'.repeat(351),'a\u0000b'])assert.deepEqual(fileWriteArgumentProblem('site_write',{file,content}).argumentIssue.fields,['file']);
 assert.deepEqual(fileWriteArgumentProblem('file_write',{file:'main.py',content:42}).argumentIssue.fields,['content']);
});

const receipt=()=>({id:'check-1',tool:'site_task',script:'test',projectId:current.projectId,projectType:'python',sourceRevision:'r1',afterRevision:'r1',stable:true,executed:true,success:true,operationIdentity:{key:'test-key'},evidence:[{category:'pure_function_tests',passed:true,details:{tests:1,passed:1}}]});
const request={project:'fixture',script:'test'};
test('inspection roles may observe an exact current passed check without synthesizing another execution',()=>{
 const task={type:'project',evidenceReceipts:[receipt()]},before=JSON.stringify(task),result=reusableProjectCheck(task,request,current,'test-key');
 assert.equal(result.success,true);assert.equal(result.executed,false);assert.equal(result.evidenceReuse.receiptId,'check-1');assert.equal(result.evidenceReuse.sourceRevision,'r1');assert.equal(result.evidenceReuse.previousExecution,true);assert.equal(result.executionEvidence,undefined);assert.equal(JSON.stringify(task),before);
});
test('stale, failed, wrong-project, wrong-operation and unexecuted checks cannot be reused',()=>{
 for(const change of [{executed:false},{success:false},{stable:false},{sourceRevision:'old'},{afterRevision:'new'},{projectId:'other'},{projectType:'other'},{script:'check'},{operationIdentity:{key:'other'}},{evidence:[]},{evidence:[{category:'pure_function_tests',passed:false}]},{artifact:{file:'app.exe',sha256:'unknown'}}])assert.equal(reusableProjectCheck({type:'project',evidenceReceipts:[{...receipt(),...change}]},request,current,'test-key'),null,JSON.stringify(change));
 assert.equal(reusableProjectCheck({type:'local-edit',evidenceReceipts:[receipt()]},request,current,'test-key'),null);
 assert.equal(reusableProjectCheck({type:'project',evidenceReceipts:[receipt()]},{...request,project:'other'},current,'test-key'),null);
 assert.equal(reusableProjectCheck({type:'project',evidenceReceipts:[receipt(),{...receipt(),success:false}]},request,current,'test-key'),null,'A later failure overrides an earlier pass');
 assert.equal(reusableProjectCheck({type:'project',evidenceReceipts:[{...receipt(),evidence:[{category:'pure_function_tests',passed:true},{category:'pure_function_tests',passed:false}]}]},request,current,'test-key'),null,'Mixed test reports are not a clean pass');
});

function writeRecovery(result={success:true,written:true,file:'main.py'},after=current){
 const rejected=fileWriteArgumentProblem('file_write',{file:content});
 const original={id:'bad',tool:'file_write',success:false,executionEvidence:executionReceipt(current,current,'file_write',rejected)};
 const saved={id:'saved',tool:'file_write',success:true,executionEvidence:executionReceipt(current,after,'file_write',result)};
 const task={actions:[original,saved],evidenceReceipts:[],acceptanceCriteria:[]};
 return {task,original,saved};
}
test('malformed writes recover only after the exact proposed text is actually saved and remains current',()=>{
 const {task,original,saved}=writeRecovery();const audit=auditProjectEvidence(task,current);
 assert.equal(audit.recoveries[0].classification,'corrected_write_arguments');assert.equal(audit.recoveries[0].byActionId,saved.id);assert.equal(original.success,false);assert.equal(saved.executionEvidence.executed,false,'A write is not a command or runtime test');
 for(const result of [{success:true,written:false,file:'main.py'},{success:true,written:true,noOp:true,file:'main.py'},{success:false,written:true,file:'main.py'},{success:true,written:true,file:'other.py'}])assert.equal(auditProjectEvidence(writeRecovery(result).task,current).recoveries.length,0);
 for(const change of [{projectId:'other'},{projectType:'website'},{files:[{path:'main.py',sha256:hash('different')}]}])assert.equal(auditProjectEvidence(writeRecovery().task,{...current,...change}).recoveries.length,0);
 assert.equal(auditProjectEvidence(writeRecovery(undefined,{...current,files:[{path:'main.py',sha256:hash('different')}]}).task,current).recoveries.length,0);
});
test('patch write evidence requires an actual changed file, preserving no-op semantics',()=>{
 const result={success:true,patched:true,file:'main.py'};
 assert.deepEqual(executionReceipt(current,current,'site_patch',result).sourceWrite,{file:'main.py',sha256:hash(content)});
 assert.equal(executionReceipt(current,current,'site_patch',{...result,noOp:true}).sourceWrite,undefined);
});
