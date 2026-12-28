# Workflow assurance

Agent Teams now offers **Local model evaluation**. It runs isolated Node repair,
Python repair and form-persistence tasks with the selected installed Ollama model.
Decisions come from the real model. Independent assertions then inspect the actual
results, including whether the model changed the protected test fixture.

The evaluation uses local-only routing, thinking off, temperature zero and a 16K
context for comparable small fixtures. It does not change normal chat settings.
Each case has a ten-minute deadline and an explicit Stop control. It records model
digest, requested settings, actual task settings, role timings, tool attempts,
failures, recoveries, task status and independent outcome. A task claiming completion
cannot pass a failed independent check. Conversely, correct output with an incomplete
workflow is reported separately. Reports persist under ignored
`data/workflow-evaluations/`; fixtures use distinct ignored `projects/eval-*` folders.
Nothing automatically runs on startup. Finish active work before evaluating a model.

## Explicit requirements

The team form accepts an optional JSON requirements array. The planner can also use
`task_requirements`. Each item has a stable `id`, a `description`, an exact `quote`
from the objective, a verification `category` and optionally a `contract`. Recorded
requirements cannot be weakened or removed during a run. Retry preserves them.
The objective remains authoritative; the checklist is a traceable interpretation,
not proof that the planner identified every implied requirement.

```json
[{
  "id": "saved-name",
  "description": "Saved name survives reload",
  "quote": "preserves the name after reload",
  "category": "application_behavior",
  "contract": {
    "schema": 1,
    "kind": "browser",
    "steps": [
      {"action": "fill", "selector": "#name", "value": "Example"},
      {"action": "click", "selector": "#save"},
      {"action": "reload"},
      {"action": "value", "selector": "#name", "equals": "Example"}
    ]
  }
}]
```

Behavior descriptions without executable contracts stay `needs_contract`. Exact
contract hashes bind evidence to the intended assertions. A passing unrelated test
does not satisfy a behavior requirement. Requirements and receipt IDs appear in
the task's validation panel. Keyword-derived category defaults remain as a fallback
for old callers; they do not replace explicit requirements. With Run enabled, final
validation executes registered behavior contracts after all role edits.

## Behavior contracts

`site_behavior_test` accepts the existing `focus_timer` profile or a schema 1
contract. `local_behavior_test` accepts a selected original folder's `selectionId`,
contract, and its running local preview `url` when required. These use actual
Playwright/browser interactions, local HTTP responses and filesystem reads.

* `browser`: `click`, `fill`, `select`, `check`, `reload`; assert `text`, `value`,
  `count`, or local `storage`. Use exact selectors and `equals` for assertions.
* `api`: `request` with relative `path`, `method`, optional `json`; then `response`
  with `status` and optional `field` (array of property names) and `equals`.
  Requests stay on the assigned local origin and do not follow redirects.
* `files`: `file` with a relative filename; optionally assert text `equals`, or
  `json: true`, `field`, `equals`. Existence alone has correspondingly narrow scope.
* `electron`: project-relative `executable` and literal `args`; then the same
  browser assertions against the actual Electron window. This does not automate
  arbitrary non-Electron Windows apps. Its process closes after verification.

Contracts require observed assertions, have a two-minute deadline, honor Stop,
reject linked/traversing file targets and do not execute supplied JavaScript.
Only completed assertions count. Console errors or mismatches fail the run.
Coverage is limited to the contract; it is not full accessibility or production
readiness certification. Review model-authored expectations for quality.

## Revision and package evidence

Python and selected-original teams now use the same canonical revision receipts
as ordinary projects. Source changes make prior test/behavior evidence stale.
Single-file selections fingerprint only that file; folder snapshots omit dependency
caches, generated outputs and private filenames. Selected originals remain in place.
Final original-file validation retains its saved-hash checks. Python reports must
contain real executed passing cases; empty or skipped-only runs do not pass.
Python test imports use an isolated bytecode location to avoid stale timestamp-based
`.pyc` reads after rapid edits, without deleting project caches.

Recovery records preserve failed attempts. Only matching successful operations or
verified same-file edits resolve them. A successful Python `--help` invocation does
not resolve missing required input. A successful command that creates an output can
resolve its own earlier execution failure while behavior coverage remains separate.

ZIP creation scans the actual member bytes before publishing the archive. Independent
ZIP verification scans them again. Checks cover private-key headers, recognizable
provider-token formats and credential assignments, including NUL-separated text and
chunk boundaries. Findings contain filenames and rule names, never matched values.
Secret findings prevent ZIP publication; they do not silently remove source files.
These pattern checks cannot prove that every possible secret is absent. Filename
exclusions and the separate Git publication checks remain in force.

Agents can execute a registered acceptance check with `site_behavior_test` and its `requirementId`. This runs the exact saved contract; the timer preset applies only to timer applications.
