# File, browser and Python recovery

Vanta reports actual tool results. An old failed action remains in the timeline after a later correction; it is not proof that the installed version failed again.

## Original files

`local_file_write` can create a new UTF-8 file with omitted or null `expectedSha256`. Creation is exclusive: it cannot replace a file that another process creates in the meantime. File selection, path validation, credential handling and syntax checks still apply.

Replacing an existing file requires its current SHA-256 from `local_file_open`. A rejected replacement returns the current content and hash, a structured precondition/version-conflict code, and an exact read tool call. Reconcile the proposed replacement with current contents before retrying. For small changes, use `local_file_patch` with a unique exact excerpt. Vanta never automatically substitutes a new hash into a stale replacement.

## Browser controls

`browser_screen` observes the native Windows browser and returns `control-*` refs, `windowId` and `observationId`. Use these with the desktop tools. `browser_automate` controls a separate isolated or explicitly connected managed browser and returns its own page refs and `browserSessionId`.

Sending a native control to isolated automation now returns `BROWSER_CONTROL_SURFACE_MISMATCH` before launching a browser or navigating. The response specifies a fresh native observation as the next step. It does not replay clicks or infer that an earlier action succeeded. Expired sessions and changed page identities still require observation before input.

## Python diagnostics

The Python runner records real subprocess exits separately from the outer script exit. When `communicate()` returns captured stdout or stderr, the diagnostic receipt retains the last 12,000 characters of each stream with truncation flags, even if the generated wrapper discards that output. Model-facing child output is limited to 6,000 characters per stream and 12,000 characters across the receipt, prioritizing failed commands; omitted tails are marked as truncated. The subprocess receives the same stream configuration and the wrapper receives the original result unchanged.

Failed child commands include their captured traceback in the tool error and persisted timeline. Fix the failing source/configuration identified by that traceback and rerun the relevant check. Printed “ready” text and an outer exit of zero do not establish successful application behavior.

This observation covers standard-library subprocess calls in the submitted Python process. It does not intercept grandchildren, recover output redirected elsewhere, or make a failing test pass. Actual application behavior still needs appropriate tests.

Source updates do not update an already running EXE. Rebuild, verify and install the application; the owner installation workflow waits for active work to finish before restarting.
