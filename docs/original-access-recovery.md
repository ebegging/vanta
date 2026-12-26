# Recovery from denied original-file access

Selected-folder access does not implicitly expose credential and private-key files. Selecting an exact original file remains a separate, supported action. Example configuration files, such as `.env.example`, can still be read through a folder selection.

The original-file controller reports `LOCAL_CREDENTIAL_SELECTION_REQUIRED` with `retryable: false` and `requiredAction: select_exact_original`. The receipt records the selected root identity and relative path, without opening the protected file. The execution timeline preserves the failed action and its diagnostics.

In normal chat and selected-original team workflows, the first denial triggers a corrective replan. The agent can continue independent work using permitted source or example configuration, or report the missing input. A planner can hand off that independent work to the next role. If the agent repeats the same denied access after the correction, Vanta saves a private checkpoint and stops with the specific selection blocker instead of making further inference calls in that loop. Changing the tool, read range or proposed edit does not resolve the denial. Unrelated successful reads or edits do not erase it.

This handles a deterministic access failure; it does not guarantee that every model response will finish quickly or that every task can be completed. Other errors retain their own recovery policies. Existing explicit model, context and local-only routing preferences remain in effect. Public source updates do not install a rebuilt executable on other computers.
