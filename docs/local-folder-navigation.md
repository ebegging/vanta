# Local folder navigation

With **Computer** enabled, chat and working agent roles can browse local folders without attaching each one through the picker:

- `local_fs_list({path: "K:\\VantaBuildTools"})` lists the actual folder and returns absolute child paths and its parent path.
- `local_fs_open({path: "C:\\path\\project\\src\\main.js"})` detects the actual kind and format. A folder returns an inventory; supported UTF-8 text returns content and a SHA-256 hash; binary files return format metadata.

These tools read from the original locations without copying or changing them. A missing path returns its actual state and nearest existing directory. Filesystem access errors remain visible. Normal Windows permissions and the existing credential-file exclusions apply.

Selected-original tools still use a selection ID and a relative path. An attached individual file cannot contain a `src` directory. Use another attached folder, or browse the file's real parent with `local_fs_list`. Returned filesystem paths and ZIP member names are different: an archive is a file, not a directory on disk.

The selection ID already identifies the selected root folder: use `file: ""` for that root, then the returned relative child paths. If a read call accidentally prefixes the selected folder's own name, Vanta corrects that one prefix only when the literal same-name child is absent and the corrected target actually exists. A real same-name child keeps its original meaning. The activity receipt records the requested and corrected arguments. This correction never redirects write or patch operations.

If a read also carries an attached file's ID by mistake, Vanta checks literal paths in the attached folders first. Only when no literal target exists can an exact attached-folder name identify that folder's root or an existing child. Multiple matching folders remain ambiguous. The receipt retains both the selection correction and the path correction; Vanta does not search nested folders, invent missing targets, or redirect edits.

Trailing folder separators such as `src/` and `src\\` are accepted for real folders. A slash-ended path cannot accidentally create a text file. Source edits continue through the existing original-file editing tools with the current content hash.

Chat and team roles retain bounded observations of folders they actually listed, including exact paths relative to each selected root. Listing `project/src` does not change the working root: a later role must still use `project/src`, not `src`. These observations are metadata, not source contents or evidence that the requested work is complete. Omitted observations and entries are counted.

After a genuine missing-directory result, Vanta checks the selected original and the target's current filesystem state before repeating that listing. If the same target is still absent, the repeated proposal is recorded as not executed and the agent replans using the recorded inventory. The first failure remains visible. A folder created since the earlier check can be listed normally; revoked selections, changed originals and filesystem access errors cannot be replaced with cached success. Vanta never creates a dummy folder or silently redirects a missing path into a nested project or backup.

Browsing a folder does not add it to the chat's attached originals. The activity record identifies broader reads as `scope: local_computer` and records their actual paths. Folder inventory and binary metadata are not recorded as text reads or completed project work.

In a writable selected-original team task, a Researcher edit proposal yields to Coding; Testing or Review edit proposals yield to Improvement. The original proposal is recorded as unexecuted, later proposals in its generated batch are not dispatched, and the next role receives target metadata rather than replacement code to replay. The editor must evaluate the objective and current source. A matching successful write or patch to the same selected original resolves the handoff; an unfulfilled handoff leaves the workflow incomplete. Read-only tasks do not acquire editing tools.
