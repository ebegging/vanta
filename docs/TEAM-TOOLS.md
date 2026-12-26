# Shared task tools

All six team roles receive the same eligible tools on their first model request. Planning can inspect real evidence, Research can repair a confirmed source issue, and Testing or Review can make and verify an authorized correction. Roles still run sequentially and retain their focus; they should reuse recorded results and avoid repeating completed actions.

Availability follows the task rather than a role name:

- Selected-original tasks use the selected files/folders and their exact file tools.
- Project tasks keep file tools bound to the assigned project.
- Read-only requests omit editing tools. Explicitly requested selected-original tests can expose diagnostic execution with Run enabled, without enabling source edits or dependency installation.
- Run, Web, Computer, Public and vision settings retain their existing meaning. Cloudflare changes still require a relevant hosting request and publication permission.
- Self-improvement stays in the staged source copy with its existing source allowlist and verified approval/install process.
- Analysis without a workspace has only the enabled web tools; it does not invent a source directory.

Planning retains adaptive brief/deliberate reasoning. When tools are available it uses the normal committed-tool-result and recovery flow; tool-free analysis retains its concise handoff behavior. Tool schemas are deduplicated before dispatch.

Direct chat and every team role can issue multiple tool calls in one model response. Consecutive independent file inspections and web lookups run concurrently in groups of up to four. Each call keeps its own activity entry, completion time and result/error; the model receives results in request order. Activity entries identify parallel execution.

Edits, commands, browser/desktop interaction and other tools remain ordered barriers. Calls for the same file, calls with inferred project bindings, unavailable tools and known invalid original-file operations retain their ordered checks. A subsequent write cannot race ahead of the preceding reads. Stop drains already-started observations and retains their receipts without launching later queued actions. Concurrency does not grant additional filesystem, execution, network or publication access, or bypass a service's limits.

Access does not install missing runtimes, provide credentials or prove a task succeeded. Tool results and checks remain the evidence for completion. Stored failures and pending historical handoffs are not silently rewritten.

Source publication on GitHub is separate from installation. Existing users need a rebuilt executable to receive this behavior.
