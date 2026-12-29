# Workflow efficiency

New team tasks default to **Adaptive · focused roles**. Planning, Research and Review inspect source and evidence; Coding, Testing and Improvement retain the task's execution and editing capabilities. Inspection roles cannot dispatch mutating actions hidden by their tool schema. A required implementation operation can be handed to an editing role without pretending it executed.

Read-only reviews skip Coding and Improvement. Testing also skips when execution was not requested. Advisory architecture tasks retain their analysis stages. Improvement can skip after the reviewer explicitly records zero findings and the independent audit confirms current required checks, artifact hashes, and no unresolved failures. Missing review evidence never means a clean review. Final validation remains mandatory.

An explicit, bounded text, style or constant edit to one existing source file can skip Planning and Research. Coding reads the target first; Testing, Review and the final audit remain. The route requires an exact path from the current inventory and matching source hashes. Unknown paths, multiple files, broader logic changes, deployment, security or dependency work keep the normal workflow. A source change before the shortcut finishes restores Planning and Research. Enabled tool permissions alone do not imply a complex task. Skipped stages are labeled as not run.

**Full · all six roles and task tools** preserves the original full workflow. It is available in Agent Teams and through `workflowMode: "full"`; explicit requests for all six roles retain every stage. Both modes preserve task permissions and local-only routing. Retry retains the chosen mode.

Earlier execution receipts are handed between roles with source revisions and verified artifact identity. Reuse is labeled as historical execution; it cannot create a new passing receipt. Changed source or artifacts invalidate reuse. Repeated inspections compare substantive evidence, excluding new receipt IDs and timestamps, so unchanged reads cannot disguise a loop.

Successful exact source reads, selected-original text reads and project inspections can also be reused within the same task after validating unchanged dependencies and current selection access. Project inspection includes generated-file metadata; its cache does not rely solely on the source revision. Failed, incomplete or unstable observations are not reused. Reuse is recorded in the action and timeline and creates no fresh execution receipt. Reuse metadata does not count as new progress. The bounded caches stay in memory, are not shared between tasks, and are cleared when the task finishes.

Python inspection reuses only successful static syntax and metadata observations when the original inputs and interpreter identity still match. Interpreter discovery and artifact integrity inspection remain fresh. A reused syntax result is labeled historical and not launched; build, test and executable verification operations are never replaced by cached inspection results.

Successful project reads use the same outcome rules as original-file reads when handing research observations forward, including legacy results without an explicit success flag. Read-only handoffs target Review (or requested Testing), not skipped Coding. This transfers observations without declaring the task finished. Inspection-only prompts omit unrelated Python build/test instructions and keep earlier project memory subordinate to the current objective.

`python_project` with `action: "verify"` returns the current smoke result once at the top level, plus compact build identity and a receipt path. Complete build logs stay in the registered receipt. `action: "inspect", artifactOnly: true` still returns the registered executable, hash, source freshness and historical verification without running the executable.

Exact feedback context is stored under private `data/preference-contexts/` with integrity-checked content references in the chat/team stores. Legacy inline contexts migrate on startup. Feedback and dataset exports hydrate the original payload; missing or corrupt context causes an explicit error rather than reconstructed training data. Back up this directory together with the stores and `preference-tool-schemas/`.

Nonterminal model/tool status messages coalesce disk writes over 500 ms. Tool results, state transitions and terminal outcomes still await persistence. Shutdown flushes deferred writes. The dashboard pauses team polling when hidden, uses ETags for unchanged lists, and updates progress without replacing expanded task details. Changed output, validation, errors and controls still trigger rendering.

Unchanged team-list polls reuse serialized response bytes and their ETag. Saves, progress events, control changes and queue transitions invalidate the response immediately. Update polling checks file identities on every poll and reloads changed records immediately; unchanged records are parsed at most once per ten seconds. Explicit update actions bypass the polling cache, and failed reads are retried.

These reduce avoidable orchestration, serialization and display work. They do not establish a particular model speedup. Model comparisons require controlled cold/warm runs on the same hardware, context settings and correctness checks.

Agent Teams includes a [local inference benchmark](LOCAL-PERFORMANCE-BENCHMARK.md) with paired cold/warm trials, exact fixture checks, response timing and sampled RAM/VRAM. Reports retain failed trials and the measured model/settings. This measures fixed inference workloads; it does not establish full agent-workflow performance or automatically change saved tuning.

GitHub distributes source changes. Existing installations need a rebuilt and verified executable to run them.
