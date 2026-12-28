# Model generation progress

Chat and team activity show the current model request's elapsed time, received answer/reasoning character counts, output chunks, and time since the last output. Counts contain no model text or tool arguments and are not token counts. Provisional tool calls do not count as completed actions.

Updates are throttled to once a second. The UI distinguishes first-output waiting, receiving output, quiet generation, stale status delivery, pause requested, paused, cancelled, and failed responses. A long generation notice does not claim that the model is frozen or making useful progress. Output activity cannot establish whether an answer is correct or whether the workflow is close to completion.

The job ETA remains unknown when output length and remaining operations are unknown. This display does not impose a new model limit, restart a run, or change local-only routing. A pause takes effect after the current operation; Cancel stops the run and retains recorded work.

Runtime changes require a verified Windows build and an idle restart. Publishing this source does not update an already running EXE.
