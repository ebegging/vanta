# Native Python verification

Python desktop tasks use `python_project` to build or verify a registered executable and `python_smoke` to run its configured application self-test. Agent tool schemas bind Python operations to the assigned project. Source ZIP tools are offered when ZIP delivery is requested; they do not verify EXEs.

The completion audit records the actual packaged process exit, nonempty self-test checks, current source fingerprint, build ID and executable hash. Before completing, it independently rechecks the registered executable, all bundle files and source without launching the application again. Changed source, modified dependencies, missing evidence and failed or empty self-tests remain unverified. Source ZIP evidence cannot substitute for native executable evidence, including requests for both formats.

A successful self-test verifies only its explicit coverage. It is not a certification of every feature. Failed attempts remain in history and unrelated unresolved actions still prevent workflow completion. Guidance asks roles to finish documentation before packaging and reuse current builds rather than creating needless rebuilds.

Focused verification covers native receipt provenance, stale source, executable and dependent-library changes, absent and failed checks, both package kinds, retained failures, and actual server tool schemas. Separate live acceptance uses the installed application and a real Windows executable. Publishing these source changes does not update other users' installed EXEs.
