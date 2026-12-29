// Shared tool classifications. Treat these Sets as read-only policy constants.
// Ordinary Sets preserve the existing PARALLEL_READ_TOOLS export contract;
// Object.freeze(Set) would not freeze membership. Only this module defines it.
// Categories are intentionally separate: read-only is not parallel-safe,
// source evidence is not inventory, and inspection permission is not execution.
// This module has no imports or initialization side effects.

// Exact source observations shared by missing-file suppression, revision-only inspection reuse and completion audits. Inventories/status are intentionally excluded.
export const PROJECT_SOURCE_READ_TOOLS=new Set(['site_read','site_excerpt','site_grep']);

// File-argument routing, not a read permission set: includes site_write/site_patch and archive listing.
export const SITE_FILE_ARGUMENT_TOOLS=new Set(['site_archive_list','site_read','site_write','site_patch','site_grep','site_excerpt']);

// Project-context binding includes inventories, status and archive metadata; not sufficient for source-read completion evidence.
export const PROJECT_CONTEXT_READ_TOOLS=new Set(['site_archive_list','site_files','site_path_status','site_inspect','site_search','site_command_logs','site_read','site_grep','site_excerpt','site_status','site_dev_status']);

// Exact-result reference compaction includes archive/original observations, but not runtime status, web reads or external path navigation.
export const IDENTICAL_RESULT_READ_TOOLS=new Set(['site_archive_list','site_inspect','site_search','site_command_logs','site_files','site_path_status','site_read','site_grep','site_excerpt','local_file_list','local_file_open','local_file_read','local_file_inspect','local_file_archive_list','local_file_archive_find','file_list','file_read']);

// Exemptions from the mutation failure guard; deliberately includes browser_recall but excludes site_path_status and research_scrape. Not a concurrency allowlist.
export const FAILED_CALL_READ_ONLY_TOOLS=new Set([
  'site_list','site_files','site_inspect','site_search','site_command_logs','site_read','site_grep','site_excerpt','site_status','site_dev_status','site_archive_list',
  'local_file_list','local_file_open','local_file_read','local_file_inspect','local_file_archive_list','local_file_archive_find',
  'local_fs_list','local_fs_open','file_list','file_read',
  'desktop_windows','desktop_snapshot','desktop_inspect','browser_screen','browser_recall',
  'search_web','read_web_page','research_lookup','research_read','codex_status','noca_status','noca_schema','integration_status','knowledge_collections','knowledge_search'
]);

// Local no-progress tracking includes source/status/original/navigation reads, but excludes site_archive_list, web and desktop observations.
export const LOCAL_WORK_INSPECTION_TOOLS=new Set(['site_list','site_files','site_path_status','site_inspect','site_search','site_command_logs','site_read','site_grep','site_excerpt','site_status','site_dev_status','local_file_list','local_file_open','local_file_read','local_file_inspect','local_file_archive_list','local_file_archive_find','file_list','file_read','local_fs_list','local_fs_open']);

// Concurrency allowlist only. Shared browser/desktop state, status, local_file_read and commands remain barriers even if another policy calls them read-only.
export const PARALLEL_READ_TOOLS=new Set(['site_files','site_read','site_grep','site_excerpt','local_file_list','local_file_open','local_file_inspect','local_file_archive_list','local_file_archive_find','file_list','file_read','search_web','read_web_page']);

// Inspection-role tool eligibility, including task_requirements/team_review bookkeeping. Action-scoped tool permissions remain in team-efficiency-policy. This does not imply parallel safety.
export const INSPECTION_ROLE_READ_TOOLS=new Set(['task_requirements','team_review','site_list','site_files','site_path_status','site_read','site_grep','site_excerpt','site_inspect','site_search','site_command_logs','site_status','site_dev_status','site_archive_list','codex_status','file_list','file_read','local_file_list','local_file_open','local_file_inspect','local_file_archive_list','local_file_archive_find','local_fs_list','local_fs_open','desktop_windows','desktop_snapshot','desktop_inspect','browser_screen','search_web','read_web_page','research_scrape','research_read','research_lookup','knowledge_search','knowledge_read','coding_agent_status','cloudflare_status','cloudflare_dns_list','cloudflare_zone_status','research_inspect','research_tables','research_changes','integration_status','knowledge_collections','noca_schema','cloudflare_projects','cloudflare_dns_inspect','cloudflare_migration_status','cloudflare_registrar_check','cloudflare_registrar_status','cloudflare_dns_records','cloudflare_preflight','cloudflare_deployment_status','cloudflare_domain_status']);

// Prompt-writing observations before the existing local navigation/integration/research extension groups. Intentionally excludes site_path_status and role bookkeeping.
export const PROMPT_AUTHORING_BASE_READ_TOOLS=new Set(['codex_status','site_list','site_files','site_archive_list','site_inspect','site_search','site_command_logs','site_read','site_grep','site_excerpt','site_status','site_dev_status','local_file_list','local_file_open','local_file_read','local_file_inspect','local_file_archive_list','local_file_archive_find','file_list','file_read','noca_status','search_web','read_web_page','research_lookup','research_read']);

// Preserve the server's existing extension groups without importing provider
// implementations (or creating dependency cycles) into this policy module.
export function promptAuthoringReadTools(localPathTools=[],localIntegrationReads=[],researchEvidenceReads=[]){
 return new Set([...PROMPT_AUTHORING_BASE_READ_TOOLS,...localPathTools,...localIntegrationReads,...researchEvidenceReads]);
}
