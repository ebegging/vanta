# Android source projects and local data imports

Select the original folder through **Local files**, then describe the task in chat. Vanta chooses these tools in normal chat and six-role tasks. It keeps editing existing source files in place.

## Android development

Example request: “Inspect this Android source project, fix the reported build issue, run its unit tests, and build a debug APK.”

`local_file_android` supports:

- `inspect`: identify Gradle source structure, the wrapper, JDK and Android SDK without executing the project.
- `build`: run `assembleDebug` through the project's Gradle wrapper and report newly produced APKs and hashes.
- `test`: run `testDebugUnitTest` and inspect fresh test reports. No tests or only skipped tests cannot count as passed verification.
- `release`: run `assembleRelease` using the project's existing signing configuration, then verify each fresh APK signature using Android SDK Build Tools.

Run must be enabled for build/test/release. Source editing uses the existing read/write/patch tools. Signing passwords and private keys are not tool arguments. Configure signing in the original project with your normal local credential handling. A successful APK build does not prove device behavior; this tool does not install on a device, test its UI, or publish to an app store.

The required input is a source project with settings/build Gradle files, its wrapper JAR/properties, and Android source manifests. A downloaded APK or split APK package is not this source project. This workflow does not decompile or modify supplied APK packages.

Install the JDK and SDK versions required by that source project. Set `JAVA_HOME` and `ANDROID_HOME`, or use the project's `local.properties` SDK location. The inspector reports missing prerequisites. Vanta does not silently download a guessed SDK version or accept SDK licenses.

## JSON and CSV data

Example request: “Import inventory.csv from this folder into normalized-inventory.json. Preserve the supplied values and show me the output file.”

`local_file_data_import` supports `inspect` and `import`. It accepts actual local `.json` or `.csv` exports. JSON input is an array of record objects, or an explicitly specified dotted `recordsPath` pointing to that array. CSV retains field values as strings, including quoted commas and multiline values.

Import creates an explicitly named JSON output in a selected folder. The result contains records, source path/hash, record count, and import time. An existing output requires its current hash; a new output uses `expectedSha256: null`. The source cannot be used as the output. Malformed inputs are reported rather than padded, guessed, or silently repaired.

The saved file is a static snapshot. Importing does not establish current availability, a live feed, or permission to access a service. A remote integration needs the provider's documented API contract and any required account configuration. No endpoint is inferred from APK contents.

Saved imports and verified build artifacts have **Show in Explorer** links in their recorded results. Actual command output and failures remain in the task history and saved build logs.

## APK text-read recovery

New chat and team requests use `local_file_open` as their default opener. It checks the actual kind and file signature and returns an explicit `resultType`: `directory_inventory` lists a real folder's immediate children using `local_file_list`; `text` includes real source and its edit hash; `archive_inventory` lists ZIP/APK entries without decoding them; `file_metadata` identifies another binary format; `missing` reports a missing original path. Folder, archive and binary outcomes have `read:false` and no source content. Folder child paths stay relative to the selected root and can be opened next; listing a folder does not read its child contents or finish source work. Folder identity changes, a damaged archive or a failed helper stay failures. The strict legacy text reader remains available internally for compatibility, but is not advertised to the model.

The controller remembers successful archive evidence too, so an attempted text patch can be stopped before execution without first causing a failed text read. Repeated unchanged archive metadata after replanning reports the required supported input; it cannot establish a live feed or successful build.

## Attaching several originals

Use **Local files → Choose multiple files…**, holding Ctrl for separate files or Shift for a range, or drop several selected files into the chat. To link paths from multiple folders, paste one full original path per line; quoted paths from Explorer's **Copy as path** are supported. Click **Add files** or press Ctrl+Enter (Command+Enter on macOS). Enter alone creates another line. Each batch appends to the current selection, duplicate paths appear once, and original files are not copied.

The composer also shows **Add files…** directly. Additional drops or chooser requests join a visible queue when an earlier selection is still awaiting its location. File and folder batches keep their order and use one native chooser at a time. **Skip this batch** advances to the next batch; **Cancel all pending** clears only unresolved selections, preserving the prompt and already attached originals. Send remains disabled until unresolved selections are handled. A queued name is not an attached file and grants no original path until its selection is verified.

`local_file_read`, `local_file_write`, and `local_file_patch` operate on UTF-8 text. APK archives are not text. A rejected text operation remains failed even when Vanta automatically completes a separate read-only archive inventory.

When that matching archive inventory has succeeded, Vanta replans after the first failed text operation. It uses the recorded evidence and asks the agent to choose supported work or explain the required input. It does not ask for the same inventory again. Before dispatching another text operation, Vanta re-resolves the selected original and checks its current file identity and version without reading its contents. If that exact original is unchanged, the repeated text proposal is not executed, including a duplicate in the same generated batch. Vanta reports `LOCAL_FILE_CAPABILITY_REQUIRED`, preserves the first failure, and saves the unexecuted proposals in the checkpoint with `executed:false`. Later proposals in that stopped batch are also explicitly marked unexecuted. A changed file version receives a fresh assessment, and unrelated text files remain available. Failed or unverified recovery evidence cannot trigger this preflight decision.

The activity details show which automatic inspection completed while preserving the failed text operation. Inventory confirms bundled entry names and metadata, not decoded source or live service data. Android development needs actual source; offline data import needs a JSON/CSV export; live data integration needs a documented provider API or supported export.

## Exact archive-member lookup

Use `local_file_archive_find` with the selection `id`, archive `file`, and literal `entry` name to locate one member. It reports an exact case-sensitive match, absence, or duplicate-name ambiguity. For an individually selected archive, omit `file`. Example arguments: `{"id":"selected-original-id","file":"base.apk","entry":"assets/app.config"}`.

Results contain metadata only. `archiveReference.filesystemPath` is explicitly null, so a member cannot be mistaken for an extracted disk file. A successful lookup with `exists:false` confirms absence; it does not read any source text. Archive listing also returns typed references for complete member names. No member payload is decoded or extracted.

Large ZIP and ZIP64 inventories stream directory records and retain only the requested page. The former 32 MiB metadata and 200,000-entry caps no longer apply. Each request scans and validates the complete directory, so pagination and duplicate-name counts stay accurate and corruption after the requested page still fails explicitly. The original's identity and timestamps are checked before and after inspection. Results expose `metadataScan: "streaming"` and `directoryMetadataBytes`; package-marker counts describe directory entries, including duplicate names. Responses remain paginated to 1,000 entries, and cancellation and the helper processing deadline remain available.

The directory parser follows the [PKWARE ZIP format specification](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT), including ZIP64 sizes/offsets and UTF-8/CP437 filenames. It does not extract, execute, or decode member payloads. Multi-volume archives and malformed directories return explicit failures without partial inventories.

Provider-specific research: [PokeNotify supported integration status](pokenotify-supported-integration.md).
