# Task change reports

New chat and team tasks show a **Changes** disclosure below their results. Expand it to see files created, modified and deleted, added/removed line counts, numbered before/after differences, recorded commands and checks, and unresolved issues. Reports can be refreshed or downloaded as JSON. Historical tasks without a captured baseline are explicitly marked unavailable.

Vanta captures the assigned original selections, known project folders and an explicitly configured computer workspace before execution. A newly addressed project is captured before its first tool runs. Delegated coding workers also capture their own workspace. Comparisons include net changes made by scripts and subprocesses, not just file-write tool receipts. Failed or cancelled tasks retain their actual changes. Pending delegated work is marked provisional; refreshing after it finishes updates the comparison. The report does not send source diffs to a model.

## What the evidence establishes

These are net filesystem differences observed between snapshots, not a complete journal of every intermediate write. A change reverted during a task will not appear. Concurrent editor changes cannot be attributed exclusively to Vanta. Files outside the captured roots are not monitored. Roots added during execution are captured immediately before their first addressed tool, not retroactively. Commands with a successful exit are labeled completed; only recorded test receipts establish test outcomes. Delegated workers without structured test receipts show tests as unverified.

The coverage section lists excluded dependency, cache, version-control and build-output directories, links not followed, metadata-only files, inventory limitations and scan errors. Credential/private-key filenames are never stored as content or digests. Other binary/non-UTF-8 files use hash comparisons. Defaults are 20,000 inventory entries, 2 MiB per text file, 32 MiB of text and 256 MiB hashed per snapshot (64 MiB per hashed file). Limits keep reporting from dominating application work; omitted content is disclosed. Incomplete inventories never classify unseen files as confirmed deletions. Large text replacements use an explicitly labeled non-minimal block diff; counts refer to that displayed edit script.

Inline diffs are limited to 512 KiB combined text and 20,000 combined newlines. Larger changed text files retain hash evidence and explicitly show unavailable line counts, rather than allocating unbounded diff objects. The private report store is always excluded from its own snapshots. Completed delegated-job report links remain available after the parent comparison is finalized.

Reports and baselines live in the ignored local `data/change-reports/` directory. They can contain private project source and must never be committed, published or shared without review. Downloaded reports contain changed lines and paths, but not the full baseline. They are not automatic backups of entire projects.

Source publication does not update an installed executable. Rebuild and install the verified Windows package to enable reporting for subsequent tasks. Running tasks and older messages cannot acquire a trustworthy pre-task baseline retroactively.
