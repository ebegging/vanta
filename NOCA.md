# NVIDIA NOCA in Vanta

Vanta integrates the standalone Windows computer, browser and terminal controllers from [NVIDIA NOCA](https://github.com/NVIDIA/NOCA). Vanta keeps its existing Ollama models, local-only routing, chat history and agent orchestration. NOCA supplies tools; its separate agent CLI, OpenShell and Linux deployment stack are not required.

## Use

Open **Settings → NVIDIA NOCA** to check, start or stop the controllers. With **Computer** enabled, chat and executing team roles can discover the installed API with `noca_schema` and call it with `noca_request`. Controllers start on demand. `noca_status` checks current health without starting them.

- Desktop observation uses Windows accessibility and screenshots. Desktop input requires an unlocked interactive session and a model advertising vision. Fresh NOCA state IDs belong to the chat that observed them.
- Browser automation uses a separate Chromium profile. Each browser session belongs to its originating Vanta chat or team. It does not inherit the user's normal browser sign-in.
- Terminal commands and file mutations require **Run**. A persistent PowerShell environment belongs to one Vanta chat or team until the managed terminal is stopped; another chat cannot silently reuse its state.
- Pending command IDs must be polled to completion. A successful HTTP response alone does not establish that the command or desktop action succeeded. A cancelled request does not prove a native command stopped. Uncertain mutations are never replayed automatically.
- Research/review roles keep observation-only access. Full model routing is unchanged; controller operation itself needs no OpenAI key.

## Source distribution and installed layout

The verified integration baseline uses upstream NOCA commit `1bcba6019da8d70424b801c494d4e33d4993fc68`. Vanta's client and tool adapters are in this repository. The upstream NOCA checkout, Python environment, launch wrapper, TLS credentials and controller configuration are separate local installations and are not created by cloning Vanta.

Install the controllers using the upstream instructions and retain the upstream license/NOTICE files. Reviewed Vanta setup and controller wrappers are included in `tools/integration-workers/noca/`; follow the [setup guide](tools/integration-workers/README.md#nvidia-noca) in a separate runtime directory. Setup generates local launch entries, Python/runtime paths, loopback ports, token-file and certificate-file references. A clean clone reports missing configuration until setup is complete. No existing credentials or populated `data/noca.json` are published.

Vanta's `data/noca.json` stores runtime paths and ports, not key material. The controller bearer token and TLS private key live in the runtime's protected credentials folder. The client verifies the local certificate and hostname. Computer, browser and terminal listen only on `127.0.0.1`, ports `18800`, `18801` and `18802` respectively. Never copy credential contents into chat or logs.

The browser wrapper keeps Chromium sandboxing, web security and CSP enabled, and uses a dedicated profile. It does not change the upstream checkout or the user's existing browser profile.

## Diagnosis

The settings panel distinguishes missing configuration, stopped services, failed authentication and ready controllers. Startup errors retain bounded diagnostics. If another chat owns the terminal, stop the managed controllers after its work is complete, then start them for the new chat. Stop terminates the controller processes and their child processes.

An elevated app, locked desktop or unsupported control may remain inaccessible to Windows UI Automation. Inspect the returned capabilities and action results instead of assuming every app can be controlled. Screenshots are stored with Vanta's normal computer activity and shown to models only when they support vision.
