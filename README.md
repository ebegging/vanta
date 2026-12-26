# Vanta Unified

Vanta is a Windows-focused local AI workspace with chat, coding tools, six-role project workflows, desktop/browser controls, and optional local model and coding-agent integrations. Local-only routing is the default. Install or repair supported local runtimes from **Settings → Connections → Installation & repair**; chat model downloads remain a separate choice. See [one-click setup](docs/ONE-CLICK-SETUP.md) for covered components and first-launch requirements.

This repository distributes **source code**. It does not include an executable, model weights, runtime archives, chats, saved projects, personal settings, API keys, browser profiles, or a preconfigured installation of the optional services. Existing local installations keep those files on their own machine.

## Run from source

Install **Node.js 26 or newer** and npm. Windows is required for native desktop control and the packaged Windows EXE workflow. Install [Ollama](https://ollama.com/) separately and download a local model suitable for your hardware. From a clone of this repository, run:

```powershell
npm ci
npm run browser:install
npm start
```

Open the localhost URL printed by the server, normally `http://127.0.0.1:4185`. Keep the process running while using Vanta. `npm ci` installs the browser/document-extraction dependencies from `package-lock.json`, and `browser:install` downloads Playwright Chromium. The separate `runtime-dependencies.lock.yaml` records the packaged runtime's pinned dependencies.

The app creates local `data/`, `projects/`, and `.vanta-runtime/` folders as needed. Enter optional provider credentials through Vanta's settings on your own PC. Never copy populated configuration, logs, browser profiles, or environment files into a commit. Opening setup only checks availability; use its explicit installation or repair action for the services described in [Local integrations](LOCAL-INTEGRATIONS.md) and [NVIDIA NOCA](NOCA.md).

An independently installed [Basalt server](docs/BASALT.md) can also supply local models for chat and six-role workflows. Connect it under **Settings → Local integrations → Basalt**. It requires its own compatible model packs; GPU performance depends on the chosen pack, context and hardware.

For Python tools, install a supported Python interpreter separately; Windows uses the Python launcher (`py -3`) by default, with `VANTA_PYTHON` available for an explicit interpreter. Git, FFmpeg, native compilers, model servers, and third-party coding-agent runtimes are separate dependencies for the features that use them.

Run the source tests with `npm test`. Some suites need Chromium, Python, Windows desktop capabilities, or an independently built EXE; check the actual test report for unavailable prerequisites and skipped tests. A passing source test suite does not verify every optional integration or external service.

## Build a Windows executable

The single-file builder uses Node's SEA support and a **separately prepared** `runtime.pack.gz`. A clean clone does not contain that archive or download/assemble its runtime automatically. An existing verified Vanta installation can supply its runtime archive; otherwise assemble a clean Windows runtime directory containing `node.exe`, `browser/chrome-win/headless_shell.exe`, `node_modules/playwright`, `node_modules/npm/bin/npm-cli.js`, the other dependencies listed in `runtime-dependencies.lock.yaml`, and `cloudflared.exe`, retaining upstream licenses.

With that runtime directory and Node 26's SEA build command available:

```powershell
node tools/pack-runtime.mjs C:\VantaBuild\runtime C:\VantaBuild\runtime.pack.gz
node tools/build-unified.mjs --runtime-pack C:\VantaBuild\runtime.pack.gz --output C:\VantaBuild\Vanta-Unified.exe
```

Use an output folder outside the source tree. `pack-runtime.mjs` packages its input directory; it does not fetch dependencies or certify that the input is free of private files. The builder embeds publishable source, so review its input and generated manifest before sharing an EXE. Neither an existing local EXE nor its runtime archive is part of this initial source publication. See [Third-party notices](THIRD-PARTY-NOTICES.md) before distributing third-party components.

## Packaged application behavior

When you already have a verified packaged installation, use **Vanta Unified.exe** to open it. Legacy model launchers may refer to a separately configured model directory; they are not required for a source checkout.

Run the executable to open the combined app, normally at http://127.0.0.1:4185. Repeated launches reuse this workspace's running instance and reopen its dashboard. If another application occupies that port, Vanta uses a free local port and opens the correct URL. A workspace mutex prevents duplicate processes from loading and rewriting chat/task state. Keep the original console window open; closing it stops Vanta and its managed previews.

The packaged executable contains the dashboard, application source, Node.js, npm, Playwright, Chromium headless browser, documentation extraction libraries and Cloudflare Tunnel helper. Its first launch verifies and extracts these tools into `.vanta-runtime/` beside the executable. A complete packaged build needs no separate Node or browser installation. Local builds are unsigned unless the distributor signs them.

## Everything retained

- Streaming local chat, saved conversations, search, copy, stop/regenerate, thinking and generation settings, system instructions and behavior modes.
- Installed model selection, live GPU/runtime status, hardware profiles, inference queue and parallel team settings.
- Web search and page reading, optional tool-enabled chat, project create/edit/patch/clone/import, static previews, npm builds and development servers.
- Computer tools: a selected local workspace for text files, host Python execution, browser open/automation, and Windows desktop inspection/click/type actions.
- Temporary public links through Cloudflare Tunnel, created only by an actual publishing action.
- Six ordered agent roles: Plan, Research, Code, Test, Review and Improve; local memory, task history, cancellation/retry, staged self-improvements, approval, backups and rollback.
- Vision layout audits, screenshots and a second visual check after improvements.
- Rendered research capture, local Markdown documentation memory, embeddings when installed and keyword fallback.
- Optional llama.cpp speculative backend with target/draft GGUF configuration and launcher generator.
- Source installers, tests, scripts, model instructions and feature documentation. Personal backups, original uploads and previous executables may exist under `preserved/` in a local installation; they are excluded from this repository.

## Projects workspace

Agent chat and the research, coding, testing, review, and improvement roles now have three additional read-only tools. `site_inspect` reads actual project entry points, scripts and declared dependencies before choosing build commands. `site_search` finds literal text across complete UTF-8 source files and returns exact paths and line numbers; dependency/build directories are excluded by default with explicit scope metadata, while `includeGenerated` opts in. Binary, credential and linked paths remain excluded. Unsupported Python metadata and malformed manifests stay visible rather than being guessed.

`site_command_logs` lists saved npm/build commands or reads their complete stdout and stderr using the returned `commandLogId`. Optional line windows carry explicit continuation metadata. Commands recorded after this update save their full redacted logs; older truncated output cannot be reconstructed. Failed exits, cancellation and deadlines keep their actual outcomes. If log storage fails, Vanta reports that separately instead of replacing the command's result. **Projects → Checks and commands → Download command logs** downloads the recorded streams without running project code.

The launcher now verifies execution-cache source hashes, serializes extraction promotion, and recovers an invalid inactive cache from its embedded verified files. Damaged bytes are preserved in quarantine. Recovery refuses to move a cache while the workspace is active, and intentional edits to exported rebuild source are retained. Ready markers are written atomically, and a failed promotion preserves its verified temporary files for diagnosis.

Short implementation follow-ups such as “keep building the program” now reuse the last uniquely verified project in that chat, preserve its desktop/Python/website type and original EXE objective, and enter the implementation/verification workflow. Multiple possible projects remain an explicit context request. Friendly new-project names such as `Stock_Monitor_Bot` are returned as the canonical `stock-monitor-bot`; an alias cannot overwrite an existing folder or silently select an unverified target.

Desktop project checks inspect declared runtime dependencies, main/preload IPC channels, exposed renderer methods, and classic-script globals that conflict with preload bridge names. Managed launches stop before execution when these static checks find concrete source defects. Dynamic interfaces remain labeled for review, and static checks do not replace an actual application self-test. These checks use the parser already bundled with Vanta and do not execute the inspected project.

Open **Projects** in the sidebar to search managed projects by name or filter by application type. The overview reads existing manifests, managed process state, and recorded chat, team, and Python build results. Opening it does not run application code or request model inference. Use **Refresh** after a task finishes to read its latest records.

Each project has shortcuts to its original folder and existing preview, plus a **Continue in chat** action that prepares an editable prompt with the correct project folder and type. It never submits that prompt automatically. An unfinished response, selected-file operation, or existing draft is preserved rather than replaced.

The detail view groups recorded files saved, check results, and build outputs. Saved-file records describe successful writes, not exact before/after diffs; a historical passing check does not verify newer source. Build outputs remain labeled as recorded until checked again. **Download handoff** exports this structured evidence as JSON, including unresolved statuses, without copying chat prompts, assistant prose, raw command logs, or credential configuration. Explorer shortcuts use the original recorded result references.

## Python application builds

The chat toolbar's **Project preview** opens an embedded view of the selected project. Websites use their real localhost page; managed Windows GUI applications use background captures of their own process window; terminal applications show actual console output. Preview refresh pauses while hidden or collapsed. Starting executable application code requires Run. Window captures send no desktop input or focus changes, and unavailable/minimized captures retain an explicitly stale timestamp rather than claiming a fresh frame. A preview is evidence of display, not a functional test.

When **Auto · fit this task** is selected, model context follows the current request, with two-step hysteresis before releasing an unused larger context tier. This preserves manual settings and continuation floors. Exact duplicate successful reads may reference the full identical result already present in the current model request; unique source, changed reads and failure diagnostics remain complete. The original read still runs, and saved artifacts/logs remain available. Status-only events no longer reparse unchanged assistant Markdown; background dashboard polling pauses when hidden.

Ask Vanta to build or repair an application in chat. It inspects the actual original project and selects the Python tools, entry point, compatible installed interpreter, packager and dependency steps itself. Python tools become available from selected source files and discovered project metadata, including when the prompt only says “build this app.” Ordinary packaging defaults to a directory PyInstaller build; existing configuration and explicit performance/installer requirements guide other choices. Vanta builds and runs configured behavior checks, retaining real diagnostics and unverified artifacts when setup is incomplete. It must implement a missing application-specific self-test when source changes are authorized, rather than ask you to operate build controls or claim that compilation proves functionality.

The inspector's **Python builds** panel provides optional **Inspect project** and **Build automatically** shortcuts. **Advanced build controls** retains manual overrides and individual tools. Select an existing project or a folder from **Local files** to identify original source. Job receipts show the chosen plan, actual steps, logs, and artifact links. Stop terminates managed child processes. Builds and isolated backend environments default to `E:\VantaBuilds` when E: is available; `VANTA_PYTHON_BUILD_ROOT` can select another cache. Python must be installed separately. Opening the panel performs no installations or builds.

Ordinary Python chat and six-role teams prefer `python_project` with inspect/build/verify actions for automatic work. Lower-level `python_environment`, `python_dependencies`, `python_build`, `python_smoke`, `python_benchmark`, `python_ci_generate` and `git_repository` remain available for diagnosis and specific requests. Dependency actions include install, check, snapshot (`pip freeze`), tree (`pipdeptree`) and audit (`pip-audit`). Install/build actions require Run. Git status, diff and log are read-only; commits include only explicit paths and preserve unrelated staged changes. Remote publishing is a separate operation.

Configure an application's packaging in its existing `vanta.project.json`:

```json
{
  "version": "1.0.0",
  "projectType": "python",
  "packaging": {
    "backend": "pyinstaller",
    "mode": "directory",
    "entryPoint": "main.py",
    "name": "MyApp",
    "assets": ["assets"],
    "smoke": {
      "args": ["--self-test", "--report", "{report}"],
      "report": "file",
      "timeoutMs": 120000
    },
    "benchmark": {
      "args": ["--benchmark", "--report", "{report}"],
      "report": "file"
    }
  }
}
```

Implement those arguments in the application. A self-test must write JSON containing `passed: true` and nonempty passing `checks`, or positive `testsRun` with `failed: 0`. A benchmark must write JSON with a deterministic `result`; Vanta compares source and executable results before timing. `report: "stdout"` is also supported. Missing contracts, zero checks, changed bundle files and failed commands remain unverified or failed. Building alone does not verify behavior. For Nuitka on Windows, choose installed MSVC or explicitly select managed Zig; the latter is installed only inside the isolated backend environment.

**Generate CI files** writes a runnable `tools/vanta_ci.py`, a Windows GitHub Actions backend matrix, dependency input files, and setup instructions in the original repository. Existing files are preserved by default. Generate and review hashed backend locks with `python tools/vanta_ci.py lock --backend all`, commit those locks and the app's real self-test/benchmark contracts, then use the generated pipeline. CI generation itself does not install packages or claim that a release is ready. The generated helper supports check/build/smoke/benchmark/archive jobs; tagged releases are separate from ordinary validation jobs.

## Local models and settings

An optional local backend supports `hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M` using the author's Strata runtime. Its separate model setup and runtime are not installed by cloning this repository. The documented pinned AtomicChat backbone, shared Engram, and auxiliary weights total about 240.27 GB; the executable does not embed these weights. This model uses GPU, system RAM, and NVMe streaming and does not fit entirely in an RTX 5080's VRAM.

The model picker labels it **AtomicChat Uncensored IQ1_M · Local Strata** and displays live download/preparation progress. It becomes usable only after checksum verification, pack preparation, and real response/tool-call/streaming checks pass. `Start AtomicChat DeepSeek.cmd` resumes setup or starts the server after a reboot. The server listens only on `127.0.0.1:8898`, runs one inference request at a time, and unloads the model after five idle minutes. Existing Ollama defaults remain available. Auto and Local-only use this exact local backend when it is selected; an unavailable Strata model does not silently switch to cloud or speculative weights. Explicit OpenAI choices still work. This local model needs no cloud account or API key. See `AtomicChat IQ1_M Setup.md` for paths and troubleshooting.

DeepSeek V4.1 Flash 1017 is available in the model selector as **Ollama Cloud**, using the pinned tag `deepseek-v4.1-flash:1017-cloud`. It supports ordinary chat and Agent Teams with the same enabled Vanta tools. It requires internet and an authorized Ollama account (`ollama signin` if prompted). Its inference runs remotely and sends the selected conversation/tool results to Ollama Cloud; it does not use the OpenAI API key or load its weights into the RTX 5080. Use Auto routing to use this selected cloud model. Local-only requests require a local model, and existing local defaults remain in place. `Add DeepSeek V4.1 Flash 1017.cmd` registers this option on another PC. Official tag: https://ollama.com/library/deepseek-v4.1-flash:1017-cloud

Ollama remains a separate local service at `127.0.0.1:11434`. Your installed models are reused. **Automatic model settings** starts enabled, including when upgrading existing settings. Switching models, restoring a chat, starting a conversation and starting or retrying a team all use that model's automatic policy. Previous manual settings are saved per model; turn Automatic off to restore and adjust them. Model choice, temperature, Deep thinking and tool permissions retain their separate settings. One inference slot remains the default for the RTX 5080.

**Settings → Active model → Default Ollama model** chooses a local model for startup and new chats. Existing conversations retain their own model, and selecting a different model in the composer does not change the saved default. A browser preference overrides the installation default. The local `GET /api/models/default` endpoint reports the installation default; `POST /api/models/default` accepts `{"model":"<installed-local-model>"}` or an empty model to clear it. The setting is private in `data/model-default.json`. An unavailable default stays visible and uses an installed local fallback; it never silently switches to a cloud provider.

Installed `qwen4:35b-a3b-q4_K_M` and `qwen3.8-flash-next:125b-a6b-q4_K_M` models have explicit local labels. Qwen3.8 Flash-Next is the open local model, distinct from the hosted Qwen3.8 Flash API. Model weights are downloaded separately through Ollama and are not included in the EXE or source repository. Mixture-of-experts active parameter counts describe computation, not total weight or context memory. Choose defaults from measured completion and tool-use results on the actual machine, rather than assuming a larger model is faster or that a short test proves general task reliability.

**Maximum · model limit** is the default context choice for local Ollama models. Before dispatch, Vanta reads the selected model's reported text-context limit and requests that full window, including limits above 128K and smaller or nonstandard windows. It does not apply the adaptive hardware ceiling to a verified maximum. Context choice is independent of automatic CPU/GPU tuning; explicit Auto fit and numeric choices remain available and remembered. Existing automatic defaults migrate once, while explicit manual settings remain intact.

Context metadata is cached by model and digest. If a trustworthy limit is unavailable, Vanta explicitly reports the unknown maximum and uses adaptive allocation instead of inventing a supported size. Cloud, LM Studio and dedicated Strata runtimes retain their provider-managed context. The model's context window is shared by input and generation: normal local replies use no additional Vanta output-token cap, while planning retains its separate concise-handoff budget. A maximum window is not a promise that every request will fit or that the runtime can allocate it. Larger windows require more memory and may reduce speed; see [Ollama's context-length documentation](https://docs.ollama.com/context-length).

When a long local task exceeds its input budget, Vanta saves the full request in a private checkpoint before compacting successful inspection results. Already archived results can also shed repeated explanatory text and duplicate arguments while retaining their original checkpoint references, hashes, metadata, and paired tool calls. Goals, failed actions, and completed changes remain in context. An archived receipt is not source content or proof of task completion. If the remaining evidence still cannot fit, Vanta reports that limit instead of sending an oversized request or silently losing required context.

Selected-original inspection also accepts folders: `local_file_inspect` and `local_file_open` return an identity-checked inventory of immediate children with exact relative paths. Inventory results explicitly contain no file contents and do not claim any edits. Vanta can then open a returned child path; strict text writes and archive operations still require an appropriate file.

Original-file teams receive selection metadata and file-tool guidance once in their system instructions. Their user objective, conversation context, preferences and previous-role handoff remain separate and intact. This avoids spending the model's context budget on a second identical copy of Vanta's own guidance.

### Measured model performance

Automatic mode uses a model-specific measurement from `data/model-tuning.json` only when both the hardware fingerprint and current model digest match. For unmeasured local models, Vanta leaves CPU threads, GPU placement and prompt batch to Ollama's runtime defaults. It does not reuse another model's CPU tuning or run benchmarks on each switch. The dashboard distinguishes measured settings, estimates and provider-managed resources. Manual mode remains available for explicit overrides.

Model-tuning records are private to each installation and are not included in this repository. Measure your actual model, hardware, and workload before choosing manual CPU threads, prompt batch size, or GPU placement; a setting that improves one workload may slow another.

**Auto · fit this task** remains an alternative for smaller allocations: it starts at 4K for plain chat and 16K for tools, estimates the request budget, reserves output space, and picks a supported tier within its adaptive hardware ceiling. It does not reduce context within a response while tool results accumulate, avoiding repeated runner reloads. Images are budgeted separately from their encoded bytes. The selected numeric context remains an explicit choice even with automatic CPU/GPU tuning. The loaded-model card reports actual GPU allocation, total model allocation and allocated context; a model partly in RAM is labeled **GPU + RAM**. These runtime allocations include caches/buffers and are not a precise breakdown of weight tensors.

Qwen 27B's Q4_K_M weights exceed the 5080's 16 GB VRAM, so some CPU/RAM offload remains necessary. Native CUDA support, Flash Attention and the stock model's embedded draft prediction are already active; the tuning keeps these and preserves model weights and the current FP16 cache precision. One Vanta inference slot avoids concurrent requests competing for this card. The optional `Configure Ollama - High Performance.cmd` now defaults to one parallel request and an 8K server default, preserves existing custom values, and backs up exact user environment values before changing them. Vanta sends its own context per request. Larger parallel values and quantized KV caches remain explicit choices; cache quantization trades precision for memory. The helper supports `-WhatIf` and validated restoration and does not restart Ollama itself.

If the runtime reports `prediction aborted, token repeat limit reached`, chat and Agent Teams recover the failed inference once on the same provider/model. The dashboard shows recovery in progress, removes the looping draft, and keeps completed tool results. Recovery disables deep thinking where supported; local Ollama also gets a finite output budget and mild repetition penalties for the rest of that response or role. Unfinished tool calls are never executed, and completed actions are not replayed by recovery. Stop cancels recovery. A second repetition abort remains a visible failure with the completed work retained; runtime repetition guards are not removed. Saved model preferences are unchanged.

Downloaded Gemma and Qwen models are discovered from the configured runtime. Deep thinking is optional. `Install Optional Large Models.cmd` includes `qwen3.8:27b` (about 18 GB); after Ollama finishes the download, Vanta detects it automatically and lists it in the model picker. It is preferred for a new Vanta selection when no previously selected installed model is retained. Its 27B weights exceed the RTX 5080's 16 GB VRAM, so Ollama may offload part of it to system memory; the 4K profile is the sensible starting point. No model downloads or persistent Ollama environment changes run automatically. The included high-performance configuration scripts remain explicit opt-ins.

Speculative decoding still needs a separate user-selected llama-server executable and compatible target/draft GGUF files. These files were not present in the upload. Ollama model tags cannot substitute for GGUF paths. Vision uses an installed Ollama vision model; semantic memory uses the optional nomic-embed-text model and falls back to keyword lookup when absent.

Web, agent tools, npm execution and public sharing have their existing controls. Public links only start when enabled. The dashboard itself binds to localhost. Collected website content is treated as untrusted source material.

Web search, page reading and static site capture share a DNS-pinned HTTP client. Its lookup callback supports Node's single-address and address-list modes, allowing connection fallback among verified public IPv4/IPv6 addresses. Each redirect is validated again. Site HTTP errors, access challenges, timeouts and oversized responses remain visible rather than being treated as successful research. Passing fixture tests does not establish compatibility with a live retailer page; chat and team instructions require actual page evidence before claiming it.

## Optional CAPTCHA research

See [Testing the CAPTCHA research lab](docs/CAPTCHA-TESTING.md) for the manual workflow, pass criteria, and isolated regression checks.

Open **Settings → CAPTCHA research → Open research lab**. The uploaded project is integrated as an optional research tool with its original Python sources, provenance and restricted license retained in `third-party/ai-captcha-research/`. The EXE uses bundled Playwright rather than requiring a separate Python/Firefox installation. The original license permits research, education or authorized security testing and prohibits commercial use.

Choose local Ollama vision, OpenAI or Google Gemini. OpenAI reuses the existing encrypted fallback key and requires cloud fallback enabled. Google keys are encrypted with Windows DPAPI. Local mode has no automatic cloud fallback. Only challenge screenshots or the audio sample selected in the lab are sent to the selected provider. Original code is retained for reference; its accessibility-role prompts and false-success check are not used.

The lab supports text, MTCaptcha, reCAPTCHA v2 and GeeTest slider layouts, plus audio-sample transcription. **Auto-detect challenge** is the default. Entered URLs and current browser pages are inspected for visible controls, correcting an older mismatched type selection. Detected type and evidence appear separately from verification; unknown or ambiguous pages remain unverified. Recognized checkbox/start controls open without a model call; image/text challenges use the selected model. Leave the URL blank for an included demo or enter a research page URL. Runs launched in the panel use an isolated browser. In ordinary chat, requests such as **“Solve the reCAPTCHA on the current page”** expose `captcha_research`; omit its `demo` argument to detect automatically. It inspects and acts in the same persistent browser session, keeping its cookies and page state. Agent Teams can use it for an explicitly requested CAPTCHA task with Web enabled. Computer permission and the lab setting must be enabled for chat use. Local-only chat requests also keep research inference local.

The tool does not run merely because a page contains a challenge. Unsupported layouts remain unverified. A verified widget is distinguished from successful submission of the surrounding website form. Completed clicks are not replayed; attempts are bounded (three challenge steps for demos, five for specified pages/current sessions, two minutes per run), with Cancel, elapsed time, screenshots, provider/model and token counts. Audio transcription does not claim website verification. The last 40 research runs are retained under `data/captcha-research/`; uploaded audio is held in memory for the run and is not saved there.

Image requests follow the [OpenAI image-input format](https://developers.openai.com/api/docs/guides/images-vision?api-mode=responses) and [Gemini inline media format](https://ai.google.dev/gemini-api/docs/image-understanding). OpenAI audio uses [file transcription](https://developers.openai.com/api/docs/guides/speech-to-text). Live challenge availability and model success rates are not guaranteed by local fixture tests.

## Your files and updates

### Cloudflare hosting and DNS

Open **Settings → Cloudflare connection** to save the Cloudflare Account ID and a scoped Cloudflare API token. **Save & verify** checks actual Pages and/or zone access before replacing the saved connection. The token is encrypted for the current Windows user in `data/credentials.cloudflare.json`, never returned to the model or saved in browser settings/chat. A rejected replacement preserves the working connection. The OpenAI API key is a separate credential. DNS operations require the relevant Cloudflare zone/DNS permissions; static hosting additionally needs Pages write permission. Read access accepted by verification is not a claim that all write permissions are granted.

Verification now reports Pages, zone listing and DNS-record access separately, including the exact probed zone scope. A token can read zone names while Cloudflare rejects its DNS-record access. The original HTTP/API error remains visible with the missing **Zone → DNS → Read or Edit** permission; DNS writes require Edit and are checked by the actual operation. Unknown or unattempted access stays unknown. Pages inventory uses the service's accepted ten-item page size, bounded pagination and explicit incomplete-inventory reporting.

Use **Domain migration check → Diagnose domain** for a read-only check of the requested domain. The equivalent agent tool is `cloudflare_migration_status`. It compares the account's assigned nameservers with public DNS and, for .com/.net, the registry's RDAP nameservers. Registry information remains distinct from working DNS resolution. Bounded DNS queries include mail, verification, CAA, SOA and DS observations; they do not enumerate every subdomain or prove a complete DNS import. SERVFAIL is preserved as an observation, and DNSSEC is not blamed without supporting evidence. Diagnostics show exact blockers and next steps and cannot change nameservers, remove DS records or upload a website.

`cloudflare_zone_activation_check` requests Cloudflare's activation recheck with a persisted cooldown. `cloudflare_registrar_check` and `cloudflare_registrar_status` inspect registration-transfer eligibility and workflow state. They do not submit an EPP code, initiate a billable transfer or move registration. Cloudflare's API cannot change GoDaddy nameservers; the existing Computer tools can operate the user's actual registrar browser session when enabled. A pending external registrar approval remains pending. DNS activation, registration transfer and permanent website hosting have separate completion evidence.

Normal chat exposes dedicated Cloudflare tools when the conversation requests Cloudflare hosting or DNS work. They inspect public DNS and account resources, create or inspect the exact requested zone, read and update exact DNS records, validate actual public static output, publish it to permanent Pages hosting, reconcile pending deployments, and attach/check the requested custom domain. DNS changes and publishing require Public enabled plus an explicit request. Existing-project repairs may use the six roles; only Improvement receives external mutation tools. A hosting request without a verified local project retains direct execution tools instead of creating an analysis-only team with no usable coding tools or a dummy website.

Creating a zone returns its actual assigned nameservers. It does not change GoDaddy registrar delegation or establish that previous records were imported. Existing mail and verification records must be preserved. DNS writes save a backup and verify the exact returned record; ambiguous replacements and conflicts require actual input rather than guessing an origin. Cloudflare DNS alone cannot replace a Shopify/GoDaddy hosted application. With no deployable source, the site must be exported, migrated or rebuilt before Cloudflare can host a replacement; commerce/backend features require their own implementation and checks.

Domain operations do not inherit an unrelated local project from a previous chat. Uploads require the user to associate the source project or selected workspace with the requested domain. An old project mention cannot authorize publishing that program as the website. No source association means an explicit needs-input result and no upload.

Permanent static deployment uses official Wrangler 4.158.0, installed in Vanta's managed runtime folder with Run enabled and checked against the pinned npm integrity/version. It stages only validated public artifacts, rejects unsafe paths, credentials and unsupported server code, and does not execute project deployment scripts. An uncertain upload is retained as a job; use `cloudflare_deployment_status` with its `jobId` rather than uploading again. A deployment URL printed by a command is not success evidence: Cloudflare's deployment API must confirm it. Permanent hosting, custom-domain activation, DNS activation and actual application behavior remain separate observations. Incomplete account/deployment/domain work remains incomplete in the saved chat and team result. The older `site_publish` tool remains a temporary Quick Tunnel only.

Chats and agent records stay in `data/`; generated projects stay in `projects/`; staged imports stay in `imports/`. The existing local chat file was carried into this combined folder. Keep these folders with the executable when moving your workspace. The executable does not embed private chat/project state.

Self-improvement stages changes for review. **Apply update** saves a backup and automatically builds and verifies the updated executable. The task shows **Building update**, then **Ready for next launch**. Launch **Vanta Unified.exe** again to install that approved update automatically. If work is still running, installation waits for it to finish. The installer keeps the previous executable and restores it if the new build fails to start. Chats, settings, model files and projects remain in place; the main folder keeps one current executable. Build or installation errors appear on the task, with a retry option. **Roll back update** builds the previous approved source as another update, subject to checks for later edits.

For manual source development, `Vanta Unified.exe --rebuild` or `Build Updated EXE.cmd` still stages `.vanta-runtime/updates/Vanta Unified.exe` for manual replacement after closing Vanta. This command is separate from the automatic approved Agent Teams workflow. It uses edited source beside the EXE when available, or the exported source snapshot when that is the edited copy. If both contain conflicting changes, select the intended folder with `--rebuild-source="C:\path\to\source"`. `--export-source` prints the editable snapshot location. `--diagnostics` verifies extraction and prints bundled-tool locations. Running `server.mjs` directly updates source only; use the packaged Vanta executable for automatic EXE updates.

The public repository contains editable sources, tests and launchers. It excludes local distribution ZIPs, executables, runtime archives and preserved originals. See **Build a Windows executable** above for the runtime prerequisites. Third-party licenses remain with their respective source and installed packages; runtime dependency versions are recorded in `runtime-dependencies.lock.yaml`.

## Direct response style update

Chat, all six agent roles and vision reviews now share an instruction to answer directly and omit routine legal/ethical preambles and closings. Concrete constraints are only mentioned when relevant to the answer. Existing model choices, features, thinking controls, tool permissions and chat data are preserved. The optional Modelfile is aligned for future model builds; installed model weights were not changed. Start a new chat if an old conversation keeps repeating earlier wording.

## Agent tools in normal chat

Every app launch and New conversation starts with Agent on in the main composer. Run, Computer, Public, and Deep thinking start on by the user's preference. Later manual changes persist. Web keeps its separate setting. Normal chat automatically activates the six-role team for substantive project builds, complex repairs/refactors, project reviews, architecture analysis, explicit team requests, and escalation after repeated real tool failures. Simple questions, cosmetic edits, and single run/install operations stay direct. Agent-off remains effective. The manual Agent Teams page remains available for starting or inspecting tasks.

Automatic teams use the selected session model and inherit Web, Run, Computer, cloud routing, thinking and performance settings. Each role gets a separate context; roles run in order on the shared runtime. Their real progress appears in the originating chat and links to the full task. Read-only reviews cannot edit files or run project builds. Analysis-only tasks create no dummy project. Regeneration reuses the linked task instead of repeating file changes; a new retry/continue message starts a new pass. Stop and disconnect cancel the linked task. Existing project types and source features are preserved. Vanta self-improvement still stages an isolated patch for review. Private configuration is not published simply because a team starts; public sharing requires both the Public permission and an explicit sharing request. Computer-only operations in a custom workspace retain their direct execution path rather than being silently moved into projects/.

Project selection uses explicit folder names and verified project actions. Copied prose such as "this project uses TypeScript" cannot create a project named `uses`. If the described application conflicts with the verified chat project, Vanta asks for the intended folder before starting agents or changing files. Restored chat team cards refresh the actual task status without restarting the team.

An explicit local Ollama tool-parser error permits one inference retry per response or team role, retaining completed actions and the original diagnostic. A planning role with no tools retries as plain text with the same empty tool set. Vanta never repairs or executes unfinished tool arguments, and repeated parser errors remain failures. This recovers a rejected inference; it does not change model weights or establish that every future inference will succeed.

Run and Computer permit executable code and desktop actions under your Windows account. Public authorizes internet-accessible preview links, but enabling it does not publish anything automatically. Deep thinking can improve difficult answers at the cost of longer responses and additional model work. These controls can all be switched off when not needed. Turning Agent off suppresses its tool permissions for the conversation while preserving your saved preferences.

Ordinary project configuration dotfiles such as `.gitignore`, `.gitattributes`, `.editorconfig` and formatter/linter configs are supported by project and Computer file tools and appear in project discovery. Git internals, credentials, traversal and symlink protections remain in place; hidden files are not served by static previews.

Python entry commands accept literal arguments: `site_task(project="my-program", script="run", args=["--site", "config/chosen.json"])`, or the same args on managed `start`/`dev` and `site_dev_start`. Argument discovery parses source without importing or running the application. Missing argparse options or a recognized required-input guard return **Needs input**, list the required flags and existing config filenames, and leave the app unstarted. Help/listing output is diagnostic evidence, not a successful application workflow. A required-input warning clears only after a correctly configured command succeeds. Vanta does not choose a live site/profile from an example automatically. Other project commands retain their existing fixed/named-script behavior.

Python saves and launches now check syntax and unambiguous zero-argument construction of imported Playwright wrapper types, including import aliases. Use the public `sync_playwright()` / `async_playwright()` factories; wrapper classes are not empty constructors. Startup checks inspect local Python imports without executing application code. Invalid saves preserve the original file and return **Needs correction**; existing bad source returns **Needs setup** before launch. Real runtime exceptions remain failures. Missing browser-runtime diagnostics retain the actual launched state, while placeholder commerce targets return **Needs input**. Configuration validation and empty-page browser smoke checks remain distinct from live workflow or purchase verification.

## Computer tools

Project npm commands and both browser/native development launches use the supported node-gyp jobs setting instead of the obsolete `npm_config_jobs` option. Inherited casing variants of that obsolete setting are removed only from child process environments. Other supported worker settings are retained. Command output is collected until stdout/stderr close; actual failed tests keep their nonzero exit status and diagnostics. Chat and team agents are instructed to repair faulty implementations rather than weaken assertions merely to force a passing test run.

`file_list` treats absent optional folders such as `test`, `scripts`, and `examples` as discovery results instead of failed tool actions. It returns `exists: false`, an empty requested-folder listing, and `nearestExistingDirectory` with actual entries and canonical paths. Existing empty folders are explicitly distinguished from absent ones. If the requested path is a file, the result explains that and shows the parent directory. Inspection does not create folders. The agent is instructed to use the returned paths rather than repeat a missing path. Real access errors and invalid paths remain visible.

Computer file tools and project tools now share canonical paths. In the default
`projects/` Computer workspace, `my-app/src/main.js` and
`projects/my-app/src/main.js` address the same file. Computer tools do not create
a second `projects/projects/` folder for that display prefix. A different custom
workspace keeps its own relative path semantics. Use `project="my-app"` and
`file="src/main.js"` for the project tools. Absolute `savedTo` paths identify
results; pass a workspace-relative path when reading or editing those results.
Failed actions show their complete path and actual error in Agent activity.

The **Computer** composer control starts on, and later manual choices are remembered. When enabled, the local model receives tools to list/read/write UTF-8 text files inside the **Computer workspace** selected in the right-side panel, run bounded host Python code from that folder, open an HTTP(S) URL in your visible default browser, automate a bounded Chromium browser flow, and operate visible Windows apps. Desktop tools can open an executable with literal arguments, list and inspect windows, focus a selected window, capture its image, click, type, press key combinations, scroll and drag. Ordinary tasks in an existing app stay in the main chat; substantive software builds still activate the six-role workflow.

Desktop input follows an observe, act, observe loop. The model first lists actual windows and captures the chosen window. A screenshot and bounded Windows accessibility tree are returned together. Each input names that window and a fresh, single-use observation ID; coordinates refer to the returned image, including when it is resized. Vanta verifies the process identity, current geometry, foreground window and point ownership before input. Native actions are serialized across chats so two workers cannot interleave mouse and keyboard input. Missing, expired or already-used observations require a new snapshot; they do not cause blind retries. After an input completes, a new observation is returned. If the follow-up capture fails, the recorded input remains completed and its result is unverified; the agent is instructed not to replay it. Actual Windows errors remain visible.

The **Computer tools** settings card reports the Python/Windows worker and whether the selected model can receive screen images. Desktop input requires that selected model to advertise vision support through its actual runtime capabilities. A text-only model may inspect windows but receives **Needs vision** before mouse or keyboard input. There is no silent switch to a different model or cloud provider. Chat and tool-enabled team roles receive the actual screenshot image; raw image bytes are omitted from saved chat, team and preference-context records. Local observation files and action results appear under **Computer activity**, including completed input, stale-context guards and genuine failures. Stop cancels the active worker; held input is released, and any recorded partial completion remains visible. This feature supplies real tools and evidence; a capable model and an interactive, unlocked Windows desktop are still required.

Leave the workspace blank to keep general file tools in `projects/`, or enter an existing absolute Windows folder to make that folder the boundary. The model cannot follow symlinks, read credential/key files, use a shell for Python, upload a file, or fill a password field. Browser and desktop actions are recorded in the message’s Agent activity panel. Take a fresh desktop snapshot before coordinate clicks; actions use your Windows account and are not sandboxed.

The visible-browser command opens your installed default browser. Browser automation uses a separate Chromium session for each chat and preserves the page, menus and form state between tool calls. It returns actionable control references, accessible names, selectors and screenshots. Empty `steps` inspect the page; follow-up calls reuse the returned `browserSessionId` and control `ref`. References are checked against the current document and control identity. Missing, ambiguous or changed targets return a fresh snapshot with **Needs target** guidance and an exact record of completed or uncertain steps; completed actions are not replayed automatically. The dashboard distinguishes these recovery steps from genuine tool failures.

For an already logged-in GoDaddy or Cloudflare window, use **`browser_screen`**. This observes the real Windows browser and sends its screenshot to the selected vision model. It returns native control refs with screenshot-relative bounds and click points; the Computer activity view can show their screen map. `desktop_click` accepts that current ref with its windowId and observationId. It rechecks the native control and browser page before one click and returns a fresh observation. Browser typing also checks the observed focused text field. Coordinate clicks remain available for controls without accessibility metadata.

Browser identity comes from a unique native address bar outside the web document, not a window title or page-provided fake toolbar. URL queries/fragments are redacted; a page hash binds the observation to its actual navigation. Unknown URLs, ambiguous windows, changed pages/controls and changed field focus remain explicit incomplete states with no input. Normal passwords, cookies and browser profiles are never extracted. Login/2FA is completed by the user in the existing browser. The native browser feature supports Chromium browsers Brave/Chrome/Edge and Firefox where their address bars expose the required accessibility information; unsupported or hidden metadata remains unverified.

An explicit GoDaddy screen-control request starts with a read-only browser observation before the first model request. With Computer off, it does not inspect the screen. Multiple windows require choosing a returned target. Vanta can compare the actual registrar settings with Cloudflare's read-only migration diagnostics; it does not infer that records were saved or registration transferred merely because a browser click succeeded. Isolated `browser_automate` screenshots also reach a selected vision-capable model, but its separate browser never inherits the real window's login.

If the existing browser cannot expose a trustworthy native URL, **`browser_connect`** opens a visible Vanta browser with its own persistent profile. It uses an already installed Brave/Chrome/Edge executable; the bundled headless browser cannot show a login window. No personal browser profile or cookies are copied. Complete sign-in/2FA directly in that window, then continue with `browser_automate`, the returned browserSessionId and `steps:[]`, omitting URL to preserve the actual page after login. The browser engine supplies the URL and page identity. Authentication fields are excluded from model controls and masked in screenshots; tools pause instead of entering credentials.

The managed browser's own profile remains under `.vanta-runtime/browser-profile`. It does not imply that sign-in, DNS changes or a transfer succeeded. Only one chat controls it at a time; another idle chat can explicitly reconnect for a fresh observation. The visible window is not closed by an idle timer or evicted for another browser job. Automatic EXE updates wait while it is open, so close that window when its work is finished. A missing compatible visible browser or failed launch is reported as needs setup; no browser is silently installed or personal profile accessed.

Browser sessions expire after five idle minutes once the chat is no longer generating. Up to four chats can hold isolated browser sessions; deleting a chat, stopping a response or restarting Vanta closes the corresponding browser. An expired session identifier triggers fresh inspection before another action. Vanta remembers the last URL for a bounded number of recently closed sessions so a continuation can refresh it without replaying actions. If no URL is known, it explicitly requests the URL. Automation supports navigation, clicks, form fills, key presses and screenshots on regular pages, but not login/password or file-upload flows. It does not take over your signed-in browser profile.

## Response timing

Each reply now shows a live **Generating** timer, followed by its saved **Response time** when finished. This measures the full local response wall-clock time, including model queueing, inference, tool work and file checks. Token speed remains separate because it measures only model generation. Stopped and interrupted replies retain their elapsed time when a response record is available.

## Long replies and interruptions

The local model connection uses a 15-minute inactivity timeout instead of the default five-minute fetch transport limit. Each received chunk resets the inactivity timer, so an active response may run longer. Chat sends keepalive events every 10 seconds while the model queues, loads or generates; tool-enabled replies also show generation progress.

If a connection actually fails, the saved reply retains its error details, partial text, elapsed time and completed tool actions. The dashboard displays that error after reloading and provides Regenerate. Interrupted tool calls are never executed or automatically replayed; previously saved project files remain available. Stop is recorded separately from a connection interruption.

## Build execution update

Launch the latest update with **Vanta Unified.exe** or **Start Vanta Unified.cmd**. Repeated launches reopen the existing dashboard for this workspace. Historical builds are archived outside the main app folder.

Agent Teams now has an explicit **Project type** selector: **Windows desktop app**, **Python program**, or **Website / web app**. New desktop projects start with Electron main/preload/renderer files and Windows portable EXE packaging. New Python projects start with Python source and runtime checks plus optional PyInstaller packaging. Website projects retain their browser preview and layout audit. Desktop and Python tasks do not run the website layout audit. Existing project folders are reused without replacing their files or changing their recorded type.

The selected type is saved with the task and passed to all six roles. Main chat can also create desktop or Python projects through its project tools. Enabling Run permits the matching dependency installation and project commands. Electron dependencies are downloaded during installation; Python needs a host interpreter, and Python EXE packaging needs PyInstaller. A completed source scaffold does not establish that the requested app works. Vanta reports command failures, missing runtimes and actual output artifacts separately.

Requests to build, create or fix a project now enter a local implementation controller. A code-only answer or a read-only tool round triggers up to two corrective continuations. A reply is no longer labeled complete merely because model generation ended: the dashboard records saved files, actual command exit codes, validation failures and precise missing capabilities. A bounded attempt that still creates nothing is shown as not started.

Agent tools can create and edit files with Run off. If the actual saved package.json declares pending dependencies or build/test scripts, the reply offers **Enable local build and continue**, showing the commands before enabling Run for the session. Run executes project code using your Windows account. Existing code-only replies offer **Build this locally**. Substantive project work automatically uses the six-role team when Agent is enabled; routine messages and explicit single-agent requests keep the direct tool-enabled path.

The fixed site_check tool checks saved JavaScript/JSON and, for website projects with HTML, opens a temporary Chromium preview to catch console errors, DOM problems and failed requests. Existing previews stay open. An unavailable required browser audit makes the result incomplete with success:false and the original diagnostic; successful source checks remain listed separately. Passing these checks establishes their listed scope; functional media conversion, generated video and external publishing need their own real output tests.

Agent Teams reconciles failed edits, launches, checks and browser interactions before reporting completion. Unresolved actions remain visible with their diagnostics and keep the task in Needs fixes. A later successful matching correction can resolve the earlier failure; unrelated checks, help output or a fresh browser snapshot cannot. Skipped behavior tests remain explicitly unverified in both chat and team details.

Python `site_task test` uses a framework-aware test runner rather than assuming root-level `unittest discover` will find every suite. It runs real unittest cases in root and nested source folders, including folders without package markers, and preserves `load_tests` hooks and skip reasons. Pytest configuration and function-style tests select pytest; a missing pytest installation remains a setup blocker. For custom layouts, `vanta.project.json` can declare `"pythonTestFramework": "unittest"` or `"pytest"`. Tests execute only with Run enabled. Chat and team views show collected, executed, passed, failed and skipped counts from the actual runner. Zero-test and entirely skipped runs remain unverified and unsuccessful; test failures and collection errors are retained. Passing test counts describe the executed suite, not complete application coverage.

Bundled browser tools read pages, audit layouts and support bounded page interaction when Computer is enabled; they do not automate account login, file uploads or YouTube publishing. There is no built-in YouTube account integration. Python and FFmpeg are not bundled: Computer runs a host-installed Python interpreter when available, while project scripts can invoke host runtimes only when Run is enabled. The model must identify a specific missing runtime, account, input or integration and continue feasible local work. The RTX 5080 does not provide those software capabilities by itself.
