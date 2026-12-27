# Project execution and ZIP delivery

Inspect the actual project with `site_inspect` before choosing a toolchain. A JavaScript project does not need a Python application builder to run tests or produce a source ZIP.

`site_task` accepts `script: "node"` and literal arguments such as `["--test", "test/timer.test.js"]`, `["--check", "src/app.js"]`, or `["scripts/check.js", "input.json"]`. Entry files must exist inside the assigned project. Vanta uses its Node runtime directly, without a shell, and saves stdout, stderr and the real exit status in the command journal. Existing package scripts continue to work. Tests should import the same production functions the application uses; copied implementations do not test the application.

`site_package` creates a new local ZIP. Its optional `file` is a new ZIP basename in the project root. The default name is unique. It never replaces an existing archive. The standard-library Python helper streams file contents into the archive, rereads every member to check CRC and SHA-256, checks source identities again, and publishes only after verification. No package install or generated ZIP shell command is needed. Python 3 must be installed or configured through `VANTA_PYTHON`.

The receipt identifies every included file and exclusion. Linked paths, credential filenames, caches, dependencies, backups and prior archives are excluded. Generated `dist`, `build` and `coverage` directories are excluded unless `includeGenerated: true`. This is filename-based exclusion, not a content secret scanner; inspect contents before publishing any artifact. Creating a ZIP does not establish that the application works.

`site_archive_list` returns paginated ZIP/APK/JAR member metadata with explicit continuation information. `site_read` routes those formats to that same inventory and returns `textRead: false`. Neither action extracts or decodes members, verifies all member data, or reports application success.

When `python_project` inspection is requested for a project with no Python source, Vanta returns an actual project inspection marked `pythonApplicable: false` instead of preparing an unrelated Python build. Build requests and genuine execution failures retain their errors. All six project roles receive these tools when their task permissions allow them; read-only tasks cannot package or execute code.

Runtime changes require a rebuilt and verified executable. Publishing these source changes to GitHub does not update another user's EXE automatically.
