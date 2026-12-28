# Run explanations

Chat and Agent Teams show an end-of-run explanation above the execution timeline. The explanation remains visible when activity details are collapsed. It records:

- The terminal state and known initiating cause: cancellation request, lost chat connection, restart recovery, a model limit, or a recorded execution failure.
- The last role and operation, duration, completed roles and tool receipts, observed file/line changes, failed attempts, and unresolved actions.
- Recorded checks, failures, skipped verification, unfinished roles, pending delegated work, and the next suggested action.

These summaries use saved execution evidence, not another model generation. A completed response does not certify the objective, model reasoning, application behavior or production readiness. Analysis runs and staged update proposals explicitly describe their scope. Recovered failures stay in history. Missing or skipped checks do not become passes.

Cancellation provenance is recorded when the request is received. A later browser disconnect cannot overwrite it. A cancellation API request does not identify which person or automation sent it. Pause does not create a termination summary.

Older terminal runs receive an explanation derived from their saved receipts when read. Missing historical causes are labelled unknown; they cannot be reconstructed from an `aborted` message. Reading older history does not rewrite it. Detailed original receipts and change reports remain available.

Publishing source does not update an installed EXE. Runtime changes need the verified Windows rebuild and an idle restart.
