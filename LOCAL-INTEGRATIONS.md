# Local integrations

Open **Settings → Local integrations** in Vanta. These integrations add model serving, coding agents and document retrieval. They do not merge model weights or train a new model. New chats retain the local-only routing default.

## Source distribution and setup

This repository includes Vanta's provider clients, orchestration and Bionic adapter. It does not include LM Studio/Bionic installers, Cline/OpenHands SDK environments, an Open WebUI server, model weights, private service credentials, or a populated runtime configuration. A fresh clone reports unconfigured integrations until you install the corresponding services and supply local paths. Existing configured installations continue using their own runtimes.

The versions below describe the verified integration baseline, not software that is automatically installed by `npm ci`. Reviewed Cline/OpenHands worker adapters, Open WebUI setup/launch scripts and dependency locks are included under `tools/integration-workers/`; follow their [setup guide](tools/integration-workers/README.md) to install them into your own runtime directory. This is a manual setup workflow, not an all-in-one installer. Do not copy another person's populated `data/` or service credential files to configure a new machine.

## Model serving

The integration baseline uses LM Studio 0.4.32+3 with its local model API on `127.0.0.1:1234`. Install LM Studio from its official distribution, download a model, start its local server and enter that endpoint in Vanta. Start/stop controls additionally need the installed `lms` executable's absolute path in local `data/local-provider-runtime.json` as `lmsPath`. Downloaded LM Studio chat models appear alongside Ollama models with an **LM Studio · Local** label. Vanta uses the selected provider for chat, tools and teams.

LM Studio models are separate from this source distribution. A compatible existing GGUF may be imported according to LM Studio's documentation; if a local setup uses a hard link to avoid duplicating weights, do not edit either linked GGUF in place. Text-only imports do not acquire vision capability without a compatible projector and runtime support. Existing Ollama models and defaults remain available.

The LM Studio provider uses streaming chat completions, preserves tool-call IDs and supports image observations when the server reports vision capability. LM Studio manages its own model loading, context and GPU placement. Vanta does not apply Ollama-specific CPU/GPU settings to it. A local server being online does not mean every installed model is loaded or fits entirely in VRAM.

## Coding agents

Enable **Computer** and **Run** in chat, then ask for a concrete coding task in an existing Vanta project or an attached original folder. Examples:

> Use Cline to fix the parser in this attached project, run its existing tests and report the changed files.

> Use OpenHands to reproduce this failing test and repair the cause. Preserve the expected behavior.

> Use Bionic to implement this function in the attached folder and verify it with the existing tests.

Vanta exposes `coding_agent_start`, `coding_agent_status`, `coding_agent_cancel`, and `coding_agent_resume`. `engine: auto` chooses an installed engine; it does not run all agents on the same files. Coding jobs use the selected local Ollama or LM Studio model. Cloud model names and remote inference endpoints are rejected by this local integration.

The verified coding baseline uses Cline SDK 0.2.3 and OpenHands SDK 1.73.1 in isolated runtimes. Bionic is LM Studio's separate agent application, not BionicGPT. Vanta starts a configured Bionic installation in its supported background service mode and launches a separate API session for each job. Cancelling closes that session's stream and requests interruption. An interrupted stream alone does not confirm the external task stopped. The Bionic application and other sessions remain available. This integration expects Bionic's agent API enabled and its web search and exploration subagents disabled for the local workflow. A namespaced external-model catalog entry points only to the selected loopback model server. Runtime executables, worker paths and Bionic's shared home belong in local configuration, not committed source.

Each job records its actual status, progress and checkpoints under local `data/coding-harness-jobs`. The settings panel shows recent jobs, progress age, unfinished operations and Stop. A running worker with no meaningful progress for five minutes is stopped and recorded as stalled; an active tool has fifteen minutes. Queued jobs have no idle timer. A heartbeat alone does not establish progress. Host settings in `data/coding-harnesses.json` may override `watchdog.idleTimeoutMs` and `watchdog.toolIdleTimeoutMs` for known slow workloads.

**Resume from checkpoint** appears when a stopped job has usable recovery evidence. Vanta rechecks the owning conversation, current permissions, original workspace and recorded file hashes, then creates a linked job. Completed mutation receipts are supplied to the worker, and exact matching completed mutations are rejected if requested again. Changed files, missing checkpoints, uncertain mutations and commands require inspection; recovery never assumes they succeeded. A Bionic session whose terminal result was not received also requires inspection because stopping its local adapter does not prove that the separate application stopped. Jobs from older adapters may lack usable checkpoints. Updating the adapter does not create evidence for past work.

Recovery does not roll back completed changes, guarantee that every logically equivalent operation can be detected, or automatically restart a job after Vanta launches. The original failed record remains visible. A successful agent receipt means the agent run completed; Vanta must still inspect and verify the resulting program. Tests, builds and runtime behavior are separate evidence.

Chat and delegated coding jobs share Vanta's inference queue. Ollama coding jobs request 16K context per job, without changing global Ollama settings or creating duplicate model aliases. LM Studio controls its loaded context separately; coding agents need a model loaded with enough context for their tool instructions, normally at least 16K. Overlapping coding-agent workspaces cannot run together. Avoid editing the same files from another app while a delegated agent is active. Other applications that directly use Ollama or LM Studio are outside this queue.

## Local document search

The verified document-search baseline uses Open WebUI 0.14.3 with an authenticated API at `127.0.0.1:18810`. A configured installation lets Vanta start its owned service on demand. It uses the local Ollama `nomic-embed-text` model; embeddings and document indexes remain on the machine running that service. The Open WebUI server, launch wrapper, embedding model and authentication must be installed/configured separately.

Attach the desired document and ask Vanta to index it. `knowledge_import` accepts an explicitly attached file or an existing project file. It keeps the original unchanged and creates an indexed copy. `knowledge_collections` lists collection IDs. `knowledge_search` returns passages and their actual file metadata for citation. ZIPs, APKs and executable files need their format-specific tools, not document indexing.

The optional **Open WebUI** link opens the upstream dashboard. Create and store its administrator credential privately according to the service's setup instructions. Vanta reads its service API key from the local file referenced by `apiKeyFile`; the key is not shown in tool results or frontend settings. Integration tests use synthetic documents.

## Configuration and recovery

Runtime locations are stored in `data/local-provider-runtime.json`, `data/coding-harnesses.json`, and `data/knowledge-services.json`. Model endpoint settings are in `data/local-provider.json`. These are local-only files excluded from Git. Preserve them when moving an installation and update absolute paths to match the destination. Keep the runtime drive connected while integrations run.

Use **Refresh status** to distinguish an installed runtime, a stopped service and an available local model. Failures remain recorded with their diagnostics. Vanta does not convert a failed job into a successful completion or silently send it to a cloud provider.

Official projects: [LM Studio](https://lmstudio.ai/docs/developer/core/server), [Bionic](https://lmstudio.ai/docs/bionic), [Cline](https://docs.cline.bot/), [OpenHands](https://docs.openhands.dev/), [Open WebUI](https://docs.openwebui.com/).
