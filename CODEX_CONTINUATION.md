# Codex improvements

Open **Codex** in Vanta's sidebar to start, inspect, or stop automatic follow-ups. **Continue an existing Codex desktop chat** is the initial default. The two CLI workflows remain available in the Workflow selector.

## Existing desktop conversation

Open the intended conversation in the Codex desktop app, leave that conversation selected, then press **Refresh** in Vanta. Select its exact title and a **Follow-up mode**: Fast relay, Prompt queue, or Local planner. Detection lists the currently open Codex conversation; it is not a list of all sidebar chats. Merely opening this panel or refreshing it does not send a prompt.

To keep using other Codex chats during a run, right-click the target chat in Codex's sidebar and choose **Open in new window**. Leave that chat selected in its own window, then refresh and select it in Vanta. Vanta binds to that window and conversation; switching the conversation inside the bound window stops sending.

**Fast relay** sends the saved objective and mission instructions once, then concise continuation instructions after completed responses. **Local planner** asks the selected installed Ollama model for each next task. **Prompt queue** sends the text you enter in its prompt boxes, in order, without local inference or generated continuation instructions. All three use the account and model already selected in Codex. Vanta does not create a separate CLI session or project copy in desktop mode, and does not use Vanta's OpenAI API key. Only Local planner requires Ollama; an unavailable local model is not replaced by a cloud planner.

### Scheduled prompt queue

Choose **Prompt queue** and add one text box per Codex task. Use the move controls to set the order and remove any unwanted entries. Each prompt can have an optional local **not before** date and time. An empty date means send when its turn arrives and the selected Codex chat is verified ready. A scheduled item waits for both its time and the previous response to finish; later items do not skip ahead. Vanta stops after the final queued response completes.

The authored prompt body is preserved, including multiline text and outer whitespace. Vanta prepends a small `[Vanta task: ...]` tracking tag so it can match the actual submission and response. Credential-like values that the existing log protection would redact are rejected explicitly; reference configured credentials instead of pasting their values. Queue mode does not call Qwen, invent more tasks, or interpret normal replies as new prompts.

Vanta and Codex must remain open, with Windows unlocked and the target chat selected. Scheduling runs inside Vanta, not Windows Task Scheduler. Closing Vanta interrupts the queue and does not silently replay it after restart. Draft prompt boxes persist in this browser separately from the objectives and planner instructions for other modes. Check sent/completed counts before starting a new queue after any interruption. The normal draft, popup, usage, and uncertain-submission checks still apply.

Keep Windows unlocked, the Codex desktop app open, and the intended conversation selected. Vanta waits while Codex is working. An unsent draft, an explicit question requiring your input, a changed or unavailable conversation, a usage limit, or an unconfirmed submission pauses or stops automatic sending. Vanta does not overwrite drafts, answer permission requests for you, or blindly replay a prompt whose submission is uncertain. Resolve required input in Codex before starting a new run.

Recognized blocking popups now keep an existing relay running in **Waiting for your input in Codex** or **Recovering from a Codex notice**. The panel shows the actual reason, observed title and text, control names, and recovery result. The sidebar shows **Needs input** or **Recovering**, and an accessible status announces each new interruption once even when the panel is closed. Popup control names are read-only observations; there are no answer or approval controls in Vanta.

Automatic dismissal is limited to the exact informational titles **Keyboard shortcuts**, **What's new**, and **What’s new**, with one enabled **Close** or **Dismiss** button, no other interactive controls, and no approval, security, sign-in, or destructive-action content. Questions, permission requests, and unknown dialogs wait for you in Codex. After you clear them, Vanta rechecks the same conversation and resumes automatically without replaying its previous prompt. Failed or uncertain dismissal remains visible in the recovery history. This feature cannot resolve a genuine approval on your behalf.

You can start monitoring an already visible popup only when Vanta has structured popup details, verifies the exact conversation identity, and confirms there is no unsent draft. A generic needs-input state or an unverified conversation remains unavailable until you resolve it in Codex and refresh. **Stop follow-ups** remains available while the relay waits or recovers.

The **Codex observation** panel separates the last successful desktop check from the last observed activity change. It shows the current observed phase and reason, check duration, how long the observation has been unchanged, and view-refresh attempts with their latest outcome. A new check timestamp does not imply progress. If Codex's background view appears stale, **Refreshing the Codex view** is shown while Vanta attempts a fresh observation. The relay does not infer completion or stop merely because the view has remained unchanged. It continues only from observed state; a deferred or failed refresh remains visible. Older runs without observation metadata retain their existing status display.

After 30 seconds of an unchanged busy view, refresh briefly brings the selected Codex window to the foreground without clicking or typing; it restores the previous focus only if there has been no new user activity or change in window identity or focus, and defers while there is recent keyboard or mouse input or the target is minimized.

If a pending submission is uncertain, inspect the recorded Codex conversation and choose **I checked: prompt was sent** or **I checked: prompt was not sent**. This records your report and closes the pending submission; it does not send, replay, or cancel a prompt. Start a new run explicitly after checking the conversation. Refresh and Stop never make this acknowledgement for you.

**Stop follow-ups** stops Vanta's future sends; it does not interrupt Codex's current response. Closing the Vanta panel also leaves the relay running while Vanta is open. The panel shows the actual relay stage, acknowledged prompts sent, latest follow-up, observed responses, and recent activity. Observed responses are Codex's claims, not independent verification of files, tests, or playable game features. The account usage panel reports allowance from Codex's local app server when available; it does not estimate a token total from visible chat text. If an explicitly selected free reset is armed for verified zero usage, Vanta attempts that exact reset once, then stops prompting. Queue mode follows that same rule.

Optional **Planner instructions** can hold an ordered queue, acceptance criteria, and a continuing backlog. Defaults supplied by Vanta fill only empty fields; they do not overwrite your edits. A task must be concrete and useful; completion, missing required input, provider errors, usage exhaustion, or lack of progress stops the loop. No allowance bypass or API billing fallback is attempted.

The local planner receives a separate current-run record of confirmed submissions and the completed replies tied to them. Older visible chat remains background context; it is not a record of work performed by the new run. This helps avoid skipped steps after restarting an objective, but a model can still choose an incorrect next task. A simple check is to use a fresh chat that replies `ACK N` to each number and ask Vanta to send `1` through `5`, waiting for each acknowledgement and stopping after `ACK 5`. Passing that check verifies the messaging loop, not the correctness of future project work.

## CLI project builder

**CLI project builder · separate source copy** uses a local Ollama planner and the installed Codex CLI signed in with ChatGPT. Select the original source folder, local model, and objective. Vanta stages a separate working copy, gives the local model source context and previous results, and asks for one atomic JSON task. Codex executes that instruction in the copy. The next local plan uses the result and changed source context.

The original project path and staged workspace are shown separately. Changes do not automatically merge into the original, deploy the app, or replace its EXE. Compare the staged changes with the current original and review the actual checks before applying them. This separation allows another Codex conversation to keep working on the original.

The default local planner requires one task per turn, prioritizes existing errors, and uses `phase`, `feature_name`, `reasoning`, and `codex_prompt` fields. The rationale is a short explanation of the task. A plan is a request to do work, not evidence that the work succeeded.

## CLI Vanta self-improvement

**CLI self-improvement · Vanta source copy** uses the installed Codex CLI and its ChatGPT sign-in to improve an isolated Vanta source copy. It resumes the same CLI session after each successful turn. Existing chats, private settings, model files, and user projects are not copied into that workspace. Changes remain staged for review and do not replace running Vanta.

Both CLI modes check sign-in and execute a fixed read-only sandbox probe before model work. A launcher or sandbox failure remains visible with its original diagnostic. The worker uses its own process context rather than inheriting the parent desktop app's Windows identity. A standalone CLI under `.vanta-runtime/codex-cli` takes priority over the desktop-bundled executable. Neither CLI mode uses Vanta's OpenAI API key or silently switches to API billing.

The CLI dashboard shows attempts, consumed tokens, reported checks, activity, and observed source changes. CLI reports are model statements; a completed turn does not prove all behavior works. A remaining subscription allowance is not reported. The run stops on completion, usage exhaustion, required input, errors, invalid reports, lack of progress, or **Stop**. Use **Open work folder** to inspect the staged changes and logs before applying them.

## Saved fields and lifecycle

The panel remembers the workflow, exact desktop target, source folder, local model, and each workflow's objective and planner instructions in this browser's local storage. It stores no authentication keys there. Updating an older installation selects desktop mode once while retaining prior CLI form values. An active run displays its actual workflow; an old failed run does not replace your new objective on refresh.

When the backend reports temporary Windows idle-sleep prevention, the panel displays its actual status and diagnostic. This avoids permanent power-setting changes and does not override an explicit shutdown or hibernate. The display can switch off normally, but desktop control requires an unlocked interactive session. A missing or failed power-status report is not shown as active protection.

Restart interruptions are recorded and unfinished sends are not silently replayed. In ordinary Vanta chat, the read-only `codex_status` tool can inspect continuation status. Only an explicit Start control begins automatic prompting; ordinary local chat messages do not consume Codex allowance automatically.
