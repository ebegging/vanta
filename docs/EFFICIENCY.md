# Workflow efficiency

New team tasks default to **Adaptive · focused roles**. Planning, Research and Review inspect source and evidence; Coding, Testing and Improvement retain the task's execution and editing capabilities. Inspection roles cannot dispatch mutating actions hidden by their tool schema. A required implementation operation can be handed to an editing role without pretending it executed.

Read-only reviews skip Coding and Improvement. Testing also skips when execution was not requested. Advisory architecture tasks retain their analysis stages. Improvement can skip after the reviewer explicitly records zero findings and the independent audit confirms current required checks, artifact hashes, and no unresolved failures. Missing review evidence never means a clean review. Final validation remains mandatory.

**Full · all six roles and task tools** preserves the original full workflow. It is available in Agent Teams and through `workflowMode: "full"`; explicit requests for all six roles retain every stage. Both modes preserve task permissions and local-only routing. Retry retains the chosen mode.

Earlier execution receipts are handed between roles with source revisions and verified artifact identity. Reuse is labeled as historical execution; it cannot create a new passing receipt. Changed source or artifacts invalidate reuse. Repeated inspections compare substantive evidence, excluding new receipt IDs and timestamps, so unchanged reads cannot disguise a loop.

Successful project reads use the same outcome rules as original-file reads when handing research observations forward, including legacy results without an explicit success flag. Read-only handoffs target Review (or requested Testing), not skipped Coding. This transfers observations without declaring the task finished. Inspection-only prompts omit unrelated Python build/test instructions and keep earlier project memory subordinate to the current objective.

`python_project` with `action: "verify"` returns the current smoke result once at the top level, plus compact build identity and a receipt path. Complete build logs stay in the registered receipt. `action: "inspect", artifactOnly: true` still returns the registered executable, hash, source freshness and historical verification without running the executable.

Exact feedback context is stored under private `data/preference-contexts/` with integrity-checked content references in the chat/team stores. Legacy inline contexts migrate on startup. Feedback and dataset exports hydrate the original payload; missing or corrupt context causes an explicit error rather than reconstructed training data. Back up this directory together with the stores and `preference-tool-schemas/`.

Nonterminal model/tool status messages coalesce disk writes over 500 ms. Tool results, state transitions and terminal outcomes still await persistence. Shutdown flushes deferred writes. The dashboard pauses team polling when hidden, uses ETags for unchanged lists, and updates progress without replacing expanded task details. Changed output, validation, errors and controls still trigger rendering.

These reduce avoidable orchestration, serialization and display work. They do not establish a particular model speedup. Model comparisons require controlled cold/warm runs on the same hardware, context settings and correctness checks.

GitHub distributes source changes. Existing installations need a rebuilt and verified executable to run them.
