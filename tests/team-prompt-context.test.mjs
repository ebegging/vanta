import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {inspectionRole} from '../tools/team-efficiency-policy.mjs';

const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(sourceRoot,'server.mjs'),'utf8');
function section(start,end){const from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from,start);return source.slice(from,to);}
function fixture(){
 const context=vm.createContext({path,inspectionRole,adaptiveContextState:new WeakMap(),roleTools:(_task,role)=>['local_file_list','local_file_open',...(['coder','improver'].includes(role)?['local_file_write','local_file_patch']:[])].map(name=>({function:{name}})),unresolvedTeamActions:task=>task.pendingActions||[],recentMemory:task=>task.memory||''});
 for(const name of ['RESPONSE_STYLE','WEB_EVIDENCE_RULE','FILE_READ_GUIDANCE','PYTHON_PIPELINE_GUIDANCE','LOCAL_PATH_GUIDANCE','NOCA_GUIDANCE','LOCAL_INTEGRATION_GUIDANCE','CLOUDFLARE_MIGRATION_GUIDANCE'])context[name]='Fixture '+name+' instructions.';
 vm.runInContext(section('const PARALLEL_TOOL_GUIDANCE=','let parallelReadSupport;')+'\nthis.parallelGuidance=PARALLEL_TOOL_GUIDANCE;\n'+section('const PYTHON_INSPECTION_GUIDANCE=','function pythonRoleTools(')+section('function localSelectionWorkspace(','function localTaskTargets(')+section('function localTeamPrompt(','function teamPrompt(')+section('function selectAdaptiveContext(','function referenceIdenticalRead(')+section('function prepareLocalPerformance(','let activeInference ='),context);
 return context;
}
const selections=[{id:'fixture-root',kind:'folder',name:'original-app',path:'C:/fixture/original-app'},{id:'fixture-reference',kind:'file',name:'reference.txt',path:'C:/fixture/reference.txt'}];
const task={type:'local-edit',localFiles:selections,objective:'Inspect the existing application and fix its verified defect. Do not replace its entry points.',systemInstructions:'Do not modify the reference original.',computer:true,run:true,web:false,readOnly:false,chatContext:'Earlier user request: retain all existing outputs. Recorded action: the fixture backup completed.',memory:'A previously verified entry point is main.js.'};
const occurrences=(text,value)=>text.split(value).length-1;

test('every local work role receives selected-original instructions once with its exact metadata and tool contract',()=>{
 const f=fixture(),instructions=f.localSelectedInstructions(selections);
 for(const id of ['researcher','coder','tester','reviewer','improver']){
  const prompts=f.localTeamPrompt(task,{id,name:id,purpose:'Perform the assigned fixture work.'},'Planning: verify source before changing it.');
  assert.equal(occurrences(prompts.system,instructions),1);assert.equal(occurrences(prompts.user,instructions),0);assert.equal(occurrences(prompts.system+'\n'+prompts.user,instructions),1);
  assert.equal(occurrences(prompts.system,f.parallelGuidance),1);
  assert.equal(prompts.system.includes('PYTHON INSPECTION:'),inspectionRole(id));
  assert.equal(prompts.system.includes('Fixture PYTHON_PIPELINE_GUIDANCE instructions.'),!inspectionRole(id));
  for(const item of selections){const metadata=JSON.stringify({...item,...(item.kind==='folder'?{rootArguments:{id:item.id,file:''}}:{})});assert.equal(occurrences(prompts.system,metadata),1);}
  assert.ok(prompts.system.includes('Additional instructions set by the user:\n'+task.systemInstructions));assert.ok(prompts.system.includes('ROLE TOOL CONTRACT: Only these tools are available: local_file_list, local_file_open'));
  for(const rule of ['A stale/moved original needs a new selection','The legacy local_file_read tool is not available in new model requests','Text tools preserve binary/UTF-16 originals.','File syntax/hash checks do not prove application behavior.'])assert.ok(prompts.system.includes(rule));
  assert.ok(prompts.user.startsWith('USER OBJECTIVE:\n'+task.objective+'\n\n'));assert.ok(prompts.user.includes(task.chatContext));assert.ok(prompts.user.includes(task.memory));assert.ok(prompts.user.includes('Planning: verify source before changing it.'));
 }
});

test('distinct user text, conversation evidence and unexecuted handoffs remain verbatim even when they quote selection guidance',()=>{
 const f=fixture(),quoted='The selection id already identifies the selected root.',objective=task.objective+'\nKeep this quoted source sentence: '+quoted,stageNotes='Researcher observed fixture behavior. Its read failed; this does not establish completion.';
 const handoff={pending:true,executed:false,toRole:'coder',canonicalTargetKnown:true},pending={code:'LOCAL_ROLE_EDIT_HANDOFF',tool:'local_file_patch',agentRole:'researcher',selectionId:'fixture-root',relativeFile:'src/main.js',path:'C:/fixture/original-app/src/main.js',handoff};
 const input={...task,objective,chatContext:task.chatContext+'\n'+quoted,pendingActions:[pending]},prompts=f.localTeamPrompt(input,{id:'coder',name:'Coding agent',purpose:'Implement the requested fix.'},stageNotes);
 assert.ok(prompts.user.includes('USER OBJECTIVE:\n'+objective));assert.ok(prompts.user.includes('ORIGINATING CHAT CONTEXT AND COMPLETED ACTIONS (task data):\n'+input.chatContext));assert.ok(prompts.user.includes('PREVIOUS ROLES AND OBSERVATIONS:\n'+stageNotes));assert.equal(occurrences(prompts.user,quoted),2);
 const recorded=JSON.stringify([{tool:pending.tool,fromRole:pending.agentRole,selectionId:pending.selectionId,file:pending.relativeFile,path:pending.path,handoff}]);assert.ok(prompts.user.includes(recorded));assert.ok(prompts.user.includes('PENDING EDIT HANDOFFS (unexecuted proposals; verify scope and read current source before deciding any change):'));
 assert.equal(input.objective,objective);assert.equal(input.chatContext,task.chatContext+'\n'+quoted);assert.deepEqual(input.pendingActions,[pending]);
});

test('removing only the generated duplicate lets an evidence-preserving local role request fit the automatic context budget',()=>{
 const f=fixture(),prompts=f.localTeamPrompt(task,{id:'researcher',name:'Researcher',purpose:'Inspect actual source.'},'Planning: preserve all originals and verify the requested change.'),instructions=f.localSelectedInstructions(selections);
 const request={model:'fixture-local',messages:[{role:'system',content:prompts.system},{role:'user',content:prompts.user},{role:'assistant',content:'Distinct retained observation: '}],tools:[{type:'function',function:{name:'local_file_open',description:'Synthetic tool contract. '.repeat(800),parameters:{type:'object'}}}],options:{temperature:0.35},_performancePolicy:{mode:'auto',provider:'ollama',autoContext:true,autoContextLimit:32768,contextLimit:32768}};
 const chars=value=>value.messages.reduce((sum,message)=>sum+JSON.stringify({...message,images:undefined}).length,0)+JSON.stringify(value.tools).length+JSON.stringify(value.format||'').length;
 request.messages[2].content+='x'.repeat(84000-chars(request));
 const old=structuredClone(request),objectiveEnd='USER OBJECTIVE:\n'+task.objective;old.messages[1].content=old.messages[1].content.replace(objectiveEnd,objectiveEnd+'\n\n'+instructions);
 assert.ok(chars(old)>86016);assert.throws(()=>f.prepareLocalPerformance(old,{}),error=>error.code==='MODEL_CONTEXT_BUDGET'&&error.inputBudgetTokens===28672);
 const before=JSON.stringify(request.messages),owner={},prepared=f.prepareLocalPerformance(request,owner);
 assert.equal(prepared.options.num_ctx,32768);assert.ok(owner.inferencePerformance.estimatedInputTokens<=28672);assert.equal(JSON.stringify(prepared.messages),before);assert.equal(prepared.messages,request.messages);assert.deepEqual(prepared.tools,request.tools);
 assert.equal(old.messages[0].content,prepared.messages[0].content);assert.equal(old.messages[2].content,prepared.messages[2].content);assert.equal(old.messages[1].content.replace(objectiveEnd+'\n\n'+instructions,objectiveEnd),prepared.messages[1].content);
});
