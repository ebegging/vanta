# Research inspection handoff

When a team Researcher repeatedly reads unchanged source, the local-work detector can request a handoff to Coding. Previously the generic recovery asked Researcher to try again, and a repeated inspection could stop the entire team before implementation started.

The handoff saves the complete request checkpoint and forwards executor-recorded file targets, selection identifiers, available file hashes and partial-read flags. Source contents are not replaced by an invented summary. Coding reads the current source needed for its next action, within the existing task permissions. The timeline reports **Research evidence handed to Coding**; implementation and verification remain unfinished at this point.

This path applies only to the first generic repeated-successful-inspection recovery in Researcher, with actual source text read and no tracked original-file failures. Access denials, missing paths, unsupported formats and archive-only metadata retain their existing recovery and failure handling. Direct chat and other roles retain loop detection. A handoff resets successful-read counters for the new role's context, while retaining known original-file failure identities.

The full checkpoint remains local. Only bounded target metadata enters the next role's prompt. A handoff does not perform an edit, pass a test, resolve earlier failed actions, or establish that the requested feature works. Existing completion checks still require execution evidence.

Planning also preserves its current attempt and accumulated usage when an undispatched request is rejected by context preflight. A resumed finalization keeps its smaller non-thinking budget; it does not restart the longer planning draft or duplicate its output. Rejection before the first dispatch still leaves the initial planning mode available and charges no usage.

Regression coverage includes a real temporary-file edit through the server with a deterministic model fixture, read-only scope preservation, and a Coding read loop that still fails without edits. Packaged release checks run the same handoff-to-edit scenario through the actual Windows executable. These tests verify orchestration, not the ability of an arbitrary model to complete every user objective.

GitHub source publication does not automatically update another installation's executable.
