# Pause, resume and cancel

Chat and Agent Teams have separate Pause and Cancel controls. Pause keeps the live workflow, model result and completed action receipts in memory. Resume continues that same run; it does not regenerate the answer or replay completed edits.

During a model request or tool operation the status is **Pausing…**. Vanta lets that operation finish and then waits at a checkpoint before dispatching more work. An already started group of parallel reads finishes as one operation. **Paused** means the workflow reached that checkpoint. A queued team can pause before it starts. Chat and its automatically delegated team share the same pause state.

Cancel aborts the run, including one waiting at a pause checkpoint. Completed file changes and diagnostics remain. Cancel is not Undo. The legacy `POST /api/sessions/:id/stop` endpoint remains a cancellation alias; new controls call `/cancel`.

Control endpoints are `POST /api/sessions/:id/pause`, `/resume`, `/cancel` and `POST /api/teams/:id/pause`, `/resume`, `/cancel`. Live chat events include `run_control`; session GET responses and team records include the control state. A monotonically increasing revision prevents late HTTP responses from overwriting newer streamed control states.

Pausing controls Vanta's workflow, not Windows process suspension. Apps or background jobs already launched by a tool continue independently. A hung operation remains **Pausing…** until it finishes or is cancelled. Keep Vanta running and the chat connected to preserve the live continuation; a closed connection or application restart follows the existing interruption/recovery behavior. Paused runs still count as active work, so an update will not restart over them.

Regression coverage exercises retained edits, six-role continuation, queued tasks, cancellation while paused, repeated pause cycles and the rendered controls. GitHub source updates do not automatically replace other installations' EXEs.
