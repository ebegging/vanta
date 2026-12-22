# Testing the CAPTCHA research lab

Test the lab's software workflow separately from the selected model's visual accuracy. Passing a scripted browser test does not prove that a model can solve an unfamiliar image.

## Start a manual experiment

1. Open **Settings → CAPTCHA research → Open research lab**.
2. Enable the research tool, choose **Local Ollama · vision model**, and enter an installed model with vision capability. Click **Save settings**.
3. Keep **Auto-detect challenge** selected. Vanta chooses a supported challenge type from the page's visible controls.
4. Enter a supplied research demo URL or a supported local test page's address. Leave **Research page URL** blank to use the included external text demo; choosing another experiment with a blank URL opens that experiment's included demo. Local targets require `http://127.0.0.1:<port>/...` or `http://localhost:<port>/...` with an explicit port of at least 1024. A local model does not make an external demo page offline.
5. Click **Run research** for an entered URL, or **Run demo** for an included demo. Inspect the detected challenge type and detection evidence, then the result, activity events, model calls, attempts, token counts, and **View demo screenshot**.

For a specified research URL or the current chat browser page, detection also corrects an older mismatched experiment selection. The requested experiment remains in the history alongside the observed type. When multiple different challenge types are visible or no supported controls can be identified, Vanta reports the uncertainty instead of guessing. Detection alone is not a successful solve.

Use the supplied demos or a test page you control. Cloud providers receive the challenge screenshot and may charge for inference; local Ollama has no automatic cloud fallback. Audio transcription requires a configured cloud provider and tests transcription only.

## Define a pass before testing

| Check | Required evidence |
| --- | --- |
| Correct answer | The test page independently accepts the submitted answer; the run reports **Verified** with matching page evidence. |
| Automatic detection | The run identifies the observed challenge type even when an older experiment selection is mismatched. Detection evidence matches the page. |
| Incorrect answer | The page rejects the answer and Vanta does not label the run verified. |
| Unsupported page | The run stays unverified and gives an explanation. |
| Ambiguous page | Multiple visible challenge types remain unverified without model calls or automatic clicks. |
| Cancellation | **Cancel run** stops the owned work and leaves a cancelled result. Test while the job is still active. |
| Repeatability | Record success, time, attempts, and failures for several newly generated challenges, including failures in the denominator. |
| Audio | Compare the transcript against known sample text. **Transcribed** is not website verification. |

A checked widget alone does not prove acceptance of an outer website form. Check the recorded evidence's scope. A model saying it succeeded is not verification.

An explicitly requested and positively identified checkbox or slider opener can be activated without asking a vision model for an opening click. A real image challenge still needs inference. Record model calls and browser attempts separately; zero model calls can be legitimate when the widget verifies immediately.

For a local text fixture, generate a fresh image, keep the expected answer in the test server, and validate submitted text independently. Do not put the expected answer in the model prompt. Retain submission records alongside the Vanta run so a false success is detectable.

## Automated regression checks

From the Vanta source folder, with a supported Node installation:

```powershell
node --test --test-concurrency=1 tests/captcha-demo-worker.test.mjs tests/captcha-research.test.mjs tests/captcha-research-ui.test.mjs
```

The browser suites discover the bundled runtime under `.vanta-runtime`. Set `VANTA_RUNTIME_ROOT` and, if needed, `VANTA_CHROMIUM_EXECUTABLE` when it is stored elsewhere. A browser test marked **skipped** is not a passing browser check.

- Worker tests use real Chromium with controlled loopback pages and predetermined actions.
- Backend tests use isolated application copies with fixture model providers and a fixture browser worker. They verify routing, persistence, cancellation, and result handling without production credentials.
- UI tests use real Chromium with fixture API responses to check controls and result labels.

These tests do not call a real vision model or establish success rates on external challenge services. Follow them with an end-to-end local-page test through the installed app and the actual selected vision model. Keep its result separate from the automated test count.
