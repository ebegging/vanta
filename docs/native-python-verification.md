# Native Python verification

Python desktop tasks use `python_project` to build or verify a registered executable and `python_smoke` to run its configured application self-test. Agent tool schemas bind Python operations to the assigned project. Source ZIP tools are offered when ZIP delivery is requested; they do not verify EXEs.

`site_task` also accepts `smoke` and `verify:exe` for an existing Python application. Both execute the registered packaged self-test rather than an invented shell script. `python_smoke` accepts the exact registered executable's filename as well as its absolute path. It resolves that filename only within the selected build, checks the executable and bundle hashes, and records the actual path that ran.

For data the app intentionally creates during normal use, `vanta.project.json` can declare `verification.optionalRuntimeFiles`, an array of exact `data/` paths ending in `.json`, `.jsonl`, `.txt` or `.csv`. An absent declared file requested through `site_read` routes to `site_path_status` and returns `exists:false`, `read:false`, `content:null` and `requestedReadCompleted:false`. No file or directory is created. This successful metadata inspection is not a successful content read or a behavior check. Undeclared missing files remain read errors, and required app checks still must pass. Do not declare required inputs or deliverables optional.

The completion audit records the actual packaged process exit, nonempty self-test checks, current source fingerprint, build ID and executable hash. Before completing, it independently rechecks the registered executable, all bundle files and source without launching the application again. Changed source, modified dependencies, missing evidence and failed or empty self-tests remain unverified. Source ZIP evidence cannot substitute for native executable evidence, including requests for both formats.

A successful self-test verifies only its explicit coverage. It is not a certification of every feature. Failed attempts remain in history and unrelated unresolved actions still prevent workflow completion. Guidance asks roles to finish documentation before packaging and reuse current builds rather than creating needless rebuilds.

Focused verification covers native receipt provenance, stale source, executable and dependent-library changes, absent and failed checks, both package kinds, retained failures, and actual server tool schemas. Separate live acceptance uses the installed application and a real Windows executable. Publishing these source changes does not update other users' installed EXEs.
