# Nested project directory resolution

A selected recovery or export folder can contain the application one level below it. For example, `src` may be absent while `MERGED_PROJECT/src` exists. Original-file directory tools now inspect that layout before returning a missing-directory result.

`local_file_list` follows a nested match only when the immediate scan is complete, exactly one matching directory exists, and its parent contains a project manifest such as `package.json` or `pyproject.toml`. If the requested parent already contains a project manifest, Vanta keeps the missing-path result instead of choosing another project. Ambiguous, inaccessible, or incompletely scanned layouts return the observed candidates for an explicit choice.

The successful receipt describes the actual directory inventory. It retains `originalArguments`, records `effectiveArguments`, and includes a `pathCorrection` stating that the requested path was absent. The execution timeline displays this explanation and the actual directory path. Subsequent directory observations retain every parent component.

Resolution does not create a folder, change the working directory, redirect writes, or read source contents. Existing literal paths take precedence. Selection boundaries and directory, target, and manifest identities are rechecked before returning a corrected inventory; changes during inspection invalidate the result.

Tests cover parallel requests through the application API, persisted timeline receipts, subsequent canonical file reads, ambiguous layouts, incomplete scans, selection boundaries, and concurrent changes. A successful inventory is not evidence that the application was built or that the overall task is complete.

Public source updates do not automatically replace an installed EXE. Windows installations require a rebuilt, verified package and an idle update handoff.
