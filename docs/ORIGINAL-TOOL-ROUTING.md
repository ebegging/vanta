# Original-file tool routing

Desired application behavior such as “I want this inventory bot to send updates automatically” is an implementation request. All six roles receive the same task-authorized tool set, including editing within the selected originals. Role names describe their focus, not tool permissions. Each edit still requires current source evidence and the normal file checks; earlier rejected replacement content is not automatically executed. Explicit no-edit instructions, review-only requests and feasibility questions retain read-only access. A continuation can retain edit scope only when it is associated with the same selected originals.

When a folder selection's exact listing target is a file, Vanta can route the read-only operation to its available file inspector after checking the target's identity. The receipt records the requested and executed tools, and states that no directory listing or text read occurred. Use `local_file_open` for the file's contents. This correction does not create missing directories, choose a similarly named file, or broaden access.

`local_file_data_import` accepts JSON/CSV record datasets. Configuration files, manifests and environment templates should be opened as source files instead. A JSON shape error reports observed record-array paths, record counts and whether the shape scan was complete. It does not expose values, choose a dataset automatically or import anything. Unsupported formats return an exact next-tool suggestion. Errors remain failures; neither inspecting metadata nor suggesting another tool completes an import or edit.

Missing directories still require a real parent inventory. Existing task failures remain in history. Resume an implementation task after installing the update so its next run can apply the corrected request classification and tool routing.

The regression tests cover actual fixture edits from every role, read-only restrictions, file-kind correction, missing and protected paths, configuration JSON, environment templates and explicit wrapped-record imports. They use a deterministic model fixture; they do not guarantee that a model will never propose an invalid tool call.

Publishing this source on GitHub does not update existing executables. Installed workspaces need a verified rebuilt executable applied through the idle-only updater.
