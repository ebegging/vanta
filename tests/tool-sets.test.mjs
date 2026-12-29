import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as sets from '../tools/tool-sets.mjs';
import {PARALLEL_READ_TOOLS as legacyParallelReads} from '../tools/parallel-tool-reads.mjs';
import {isLocalInspectionTool} from '../tools/local-work-progress.mjs';
import {scopeRoleTools} from '../tools/team-efficiency-policy.mjs';
import {sourceInspectionKey} from '../tools/inspection-reuse.mjs';
import {createFailedCallGuard,createMissingFileReadGuard} from '../tools/failed-call-guard.mjs';
import {executionReceipt} from '../tools/project-completion-audit.mjs';
import {LOCAL_INTEGRATION_READ_NAMES} from '../tools/local-integrations.mjs';

// Exact pre-refactor membership, deliberately independent of set composition.
// Changing a policy requires reviewing this contract, not a broad read union.
const expected={
 PROJECT_SOURCE_READ_TOOLS:"site_read site_excerpt site_grep".split(' '),
 SITE_FILE_ARGUMENT_TOOLS:"site_archive_list site_read site_write site_patch site_grep site_excerpt".split(' '),
 PROJECT_CONTEXT_READ_TOOLS:"site_archive_list site_files site_path_status site_inspect site_search site_command_logs site_read site_grep site_excerpt site_status site_dev_status".split(' '),
 IDENTICAL_RESULT_READ_TOOLS:"site_archive_list site_inspect site_search site_command_logs site_files site_path_status site_read site_grep site_excerpt local_file_list local_file_open local_file_read local_file_inspect local_file_archive_list local_file_archive_find file_list file_read".split(' '),
 FAILED_CALL_READ_ONLY_TOOLS:"site_list site_files site_inspect site_search site_command_logs site_read site_grep site_excerpt site_status site_dev_status site_archive_list local_file_list local_file_open local_file_read local_file_inspect local_file_archive_list local_file_archive_find local_fs_list local_fs_open file_list file_read desktop_windows desktop_snapshot desktop_inspect browser_screen browser_recall search_web read_web_page research_lookup research_read codex_status noca_status noca_schema integration_status knowledge_collections knowledge_search".split(' '),
 LOCAL_WORK_INSPECTION_TOOLS:"site_list site_files site_path_status site_inspect site_search site_command_logs site_read site_grep site_excerpt site_status site_dev_status local_file_list local_file_open local_file_read local_file_inspect local_file_archive_list local_file_archive_find file_list file_read local_fs_list local_fs_open".split(' '),
 PARALLEL_READ_TOOLS:"site_files site_read site_grep site_excerpt local_file_list local_file_open local_file_inspect local_file_archive_list local_file_archive_find file_list file_read search_web read_web_page".split(' '),
 INSPECTION_ROLE_READ_TOOLS:"task_requirements team_review site_list site_files site_path_status site_read site_grep site_excerpt site_inspect site_search site_command_logs site_status site_dev_status site_archive_list codex_status file_list file_read local_file_list local_file_open local_file_inspect local_file_archive_list local_file_archive_find local_fs_list local_fs_open desktop_windows desktop_snapshot desktop_inspect browser_screen search_web read_web_page research_scrape research_read research_lookup knowledge_search knowledge_read coding_agent_status cloudflare_status cloudflare_dns_list cloudflare_zone_status research_inspect research_tables research_changes integration_status knowledge_collections noca_schema cloudflare_projects cloudflare_dns_inspect cloudflare_migration_status cloudflare_registrar_check cloudflare_registrar_status cloudflare_dns_records cloudflare_preflight cloudflare_deployment_status cloudflare_domain_status".split(' '),
 PROMPT_AUTHORING_BASE_READ_TOOLS:"codex_status site_list site_files site_archive_list site_inspect site_search site_command_logs site_read site_grep site_excerpt site_status site_dev_status local_file_list local_file_open local_file_read local_file_inspect local_file_archive_list local_file_archive_find file_list file_read noca_status search_web read_web_page research_lookup research_read".split(' '),
};

for(const [name,names]of Object.entries(expected))test(name+' preserves exact membership and iteration order',()=>{
 assert.ok(sets[name] instanceof Set);assert.deepEqual([...sets[name]],names);assert.equal(sets[name].size,names.length);
});

test('the legacy parallel export is the same shared Set, not a drifting copy',()=>{
 assert.equal(legacyParallelReads,sets.PARALLEL_READ_TOOLS);
 assert.deepEqual(Object.keys(sets).sort(),[...Object.keys(expected),'promptAuthoringReadTools'].sort());
});

test('intentional category differences do not grant concurrency, retry exemptions or source evidence',()=>{
 for(const set of Object.values(sets).filter(value=>value instanceof Set))for(const name of ['site_task','python_run','browser_automate','desktop_click'])assert.equal(set.has(name),false);
 for(const name of ['site_files','site_path_status','site_inspect','site_archive_list','site_status'])assert.equal(sets.PROJECT_SOURCE_READ_TOOLS.has(name),false);
 for(const name of ['local_file_read','site_archive_list','site_status','desktop_snapshot','browser_screen','browser_recall'])assert.equal(sets.PARALLEL_READ_TOOLS.has(name),false);
 assert.equal(sets.FAILED_CALL_READ_ONLY_TOOLS.has('browser_recall'),true);
 assert.equal(sets.FAILED_CALL_READ_ONLY_TOOLS.has('site_path_status'),false);
 assert.equal(sets.LOCAL_WORK_INSPECTION_TOOLS.has('site_path_status'),true);
 assert.equal(sets.INSPECTION_ROLE_READ_TOOLS.has('local_file_read'),false);
 assert.equal(sets.INSPECTION_ROLE_READ_TOOLS.has('research_scrape'),true);
 assert.equal(sets.FAILED_CALL_READ_ONLY_TOOLS.has('research_scrape'),false);
 for(const name of ['site_write','site_patch'])for(const [key,set]of Object.entries(sets).filter(([,value])=>value instanceof Set))assert.equal(set.has(name),key==='SITE_FILE_ARGUMENT_TOOLS');
});

test('prompt authoring preserves all extension groups without mutating a shared policy',()=>{
 const before=[...sets.PROMPT_AUTHORING_BASE_READ_TOOLS],local=['local_fs_list','local_fs_open'],research=['research_inspect','research_tables','research_changes'];
 const result=sets.promptAuthoringReadTools(local,LOCAL_INTEGRATION_READ_NAMES,research);
 assert.deepEqual([...result].sort(),[...new Set([...expected.PROMPT_AUTHORING_BASE_READ_TOOLS,...local,'integration_status','coding_agent_status','knowledge_collections','knowledge_search',...research])].sort());
 assert.deepEqual([...sets.promptAuthoringReadTools()],before);
 assert.equal(result.has('site_path_status'),false);assert.equal(result.has('team_review'),false);
 result.add('fixture_extension');assert.equal(sets.PROMPT_AUTHORING_BASE_READ_TOOLS.has('fixture_extension'),false);
 assert.deepEqual([...sets.PROMPT_AUTHORING_BASE_READ_TOOLS],before);
});

test('local tracking and role eligibility consume the shared categories without widening them',()=>{
 const universe=new Set([...Object.values(expected).flat(),'site_task','unknown_tool']);
 const tools=[...universe].map(name=>({type:'function',function:{name,parameters:{properties:{}}}}));
 for(const name of universe)assert.equal(isLocalInspectionTool(name),sets.LOCAL_WORK_INSPECTION_TOOLS.has(name),name);
 for(const role of ['orchestrator','researcher','reviewer'])assert.deepEqual(scopeRoleTools(tools,role).map(tool=>tool.function.name),[...universe].filter(name=>sets.INSPECTION_ROLE_READ_TOOLS.has(name)));
});

test('read-only retry exemptions remain distinct from revision-bound source reads',()=>{
 const names=new Set([...Object.values(expected).flat(),'site_task']);
 for(const name of names){
  const guard=createFailedCallGuard(),args={project:'fixture',file:'main.py'};
  guard.observe(name,args,{success:false,status:'needs_context',executed:false,code:'FIXTURE_MISSING',error:'Fixture unavailable'});
  assert.equal(guard.check(name,args)===null,sets.FAILED_CALL_READ_ONLY_TOOLS.has(name),name);
 }
});

test('missing-read guard, inspection cache and completion audit accept only exact source observations',()=>{
 const state={project:'fixture',projectId:'id',projectType:'python',revision:'r1',files:[{path:'main.py',sha256:'a'.repeat(64)}]},args={project:'fixture',file:'main.py'};
 for(const name of new Set([...Object.values(expected).flat(),'site_task'])){
  const source=sets.PROJECT_SOURCE_READ_TOOLS.has(name),guard=createMissingFileReadGuard(),owner={};
  assert.equal(Boolean(sourceInspectionKey(name,args,state)),source,name);
  const result={success:false,code:'PROJECT_FILE_NOT_FOUND',exists:false,sourceStable:true,sourceRevision:'r1',existingFiles:{paths:[]}};
  assert.equal(guard.observe({owner,tool:name,args,state,result}),source,name);
  assert.equal(Boolean(guard.check({owner,tool:name,args,state,stillMissing:true})),source,name);
  const receipt=executionReceipt(state,state,name,{success:true,file:'main.py',sha256:'a'.repeat(64),content:'value = 1',lines:'1: value = 1',matches:[],query:'value'});
  assert.equal(Boolean(receipt.sourceRead),source,name);
 }
});
