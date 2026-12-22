# Optional integration runtime setup

These are Vanta's adapter and setup sources, copied from its verified local integration baseline. They contain no installed environment, model, existing service key or populated configuration. The baseline is Cline SDK **0.2.3**, OpenHands SDK/tools **1.73.1**, Open WebUI **0.14.3**, and NOCA commit **1bcba6019da8d70424b801c494d4e33d4993fc68**. Node **24.24.0** was used for the standalone Cline worker; Vanta itself uses Node 26. Python workers use **3.12.16**.

Install the official runtimes and [uv](https://docs.astral.sh/uv/) separately. Dependency locks describe the baseline, including transitive packages; Python locks pin versions but do not include package hashes. Package availability and compatibility must be verified on the target machine. This is a manual setup guide, not a single installer or a guarantee that every provider/model combination works.

Copy the desired subdirectory to a **new runtime folder outside the Git checkout**, for example `C:\VantaRuntimes\coding`, `C:\VantaRuntimes\knowledge` or `C:\VantaRuntimes\noca`. Run the setup commands there. Replace all example paths with your actual installation paths. Do not overwrite an existing runtime or copy another installation's credentials. Generated files, dependency folders, logs, indexes and model data remain local and must never be added to Git.

## Cline and OpenHands

Copy `coding/` into the separate coding runtime folder, then run:

```powershell
Set-Location C:\VantaRuntimes\coding
npm ci
uv python install 3.12.16 --no-bin
uv venv --managed-python --python 3.12.16 venv
uv pip install --python .\venv\Scripts\python.exe -r requirements.lock
uv pip check --python .\venv\Scripts\python.exe
node .\cline-worker.mjs --probe
.\venv\Scripts\python.exe .\openhands-worker.py --probe
```

Use the chosen worker Node executable for npm/probe commands if it differs from PATH. Each probe must exit zero and report `ready: true`. Import success is not a real inference or project-behavior test.

Create or merge these entries into your **local** Vanta `data/coding-harnesses.json`, preserving any existing engines. Use the full path of the actual Node executable:

```json
{
  "engines": {
    "cline": {
      "executable": "C:/Program Files/nodejs/node.exe",
      "worker": "C:/VantaRuntimes/coding/cline-worker.mjs",
      "version": "0.2.3"
    },
    "openhands": {
      "executable": "C:/VantaRuntimes/coding/venv/Scripts/python.exe",
      "worker": "C:/VantaRuntimes/coding/openhands-worker.py",
      "version": "1.73.1"
    }
  }
}
```

Start a local Ollama model or LM Studio server, refresh **Settings → Local integrations**, and test a small task in a disposable project. Verify the actual changed file and command result. Workers accept request files created by Vanta; users do not need to construct job requests manually. Run permission enables project code execution and is not an operating-system sandbox.

When updating an existing configured runtime, wait for its coding jobs to finish, retain a backup, then copy both workers and their `worker-checkpoint.mjs` and `worker_checkpoint.py` helpers together. Re-run the probes. Checkpoint support requires the updated adapters; updating only the Vanta EXE does not replace separately installed Cline/OpenHands worker files. Do not replace runtime configuration or credentials during this adapter update.

## Open WebUI knowledge service

Copy `knowledge/` into its separate runtime folder. Install Python 3.12.16 and uv, then supply their actual executable paths:

```powershell
Set-Location C:\VantaRuntimes\knowledge
.\install-runtime.ps1 -PythonPath C:\Python312\python.exe -UvPath C:\Tools\uv.exe
node .\prepare.mjs
ollama pull nomic-embed-text:latest
.\venv\Scripts\python.exe .\run-server.py
```

The installer creates a private credentials directory and installs pinned dependencies. `prepare.mjs` creates new random administrator/session credentials if absent, stores them only in that protected directory, and generates local `runtime.json` and `knowledge-services.json`. It does not print the credentials. It configures local Ollama embedding/extraction and disables hosted inference and web search for this service. The wrapper binds only to `127.0.0.1:18810`.

Once the service is ready, run in another terminal in the same runtime folder:

```powershell
node .\bootstrap-auth.mjs
```

This authenticates against that local service, creates a service API key only if no key exists, saves it privately, and validates it. A rejected existing key is reported rather than replaced. Do not paste credential contents into chat, issues or Git.

Copy the generated **configuration only**, `knowledge-services.json`, to Vanta's local `data/knowledge-services.json` after checking its paths. The configuration references the private API-key file; it does not contain the key. Stop the manually launched server with Ctrl+C, then choose **Start knowledge** in Vanta so it owns the process. Readiness checks verify authentication, local embedding configuration and a real embedding vector. Test indexing with a synthetic document before selecting personal documents.

The setup scripts expect a fresh service installation. They are not an upgrade/migration tool for an existing Open WebUI database. For intentional configuration changes, inspect the generated settings and upstream version documentation rather than rerunning setup over an existing installation.

## NVIDIA NOCA

Copy `noca/` to a separate runtime folder. Clone the upstream repository into another folder, retaining its licenses and notices:

```powershell
git clone https://github.com/NVIDIA/NOCA.git C:\VantaSources\noca
git -C C:\VantaSources\noca checkout 1bcba6019da8d70424b801c494d4e33d4993fc68
Set-Location C:\VantaRuntimes\noca
.\setup-runtime.ps1 -BrowserPath C:\Browsers\Chromium\chrome.exe -SourcePath C:\VantaSources\noca -UvPath C:\Tools\uv.exe
```

`BrowserPath` must name a real installed Chromium executable. The setup verifies the upstream revision, installs Python/dependencies, restricts the credentials directory's Windows ACL, and generates a fresh local bearer token and TLS certificate/key. It writes local `runtime.json` and `noca.config.json`, without printing key material or starting controllers. Preserve the generated credentials and do not commit any of these machine-specific files.

Review `noca.config.json`, then copy its contents into Vanta's local `data/noca.json` without changing unrelated settings. Open **Settings → NVIDIA NOCA**, start the controllers, and check their actual status. Ports default to `18800` (computer), `18801` (browser), and `18802` (terminal), all loopback-only. The wrapper retains browser sandboxing/web security and a dedicated profile. Startup/import success does not establish that a particular app is controllable; observe a disposable window before testing input.

The supplied setup script verifies dependency installation, not end-to-end desktop behavior. An unlocked interactive Windows session is required. The upstream source tree must remain available at the configured path.

## LM Studio and Bionic

The provider and Bionic adapter are already in Vanta's `tools/`. Install LM Studio and its separate Bionic app from their official distributions. Do not redistribute their installers or copy their application home/authentication files into Git.

Point Vanta's **Local integrations** model endpoint at the local LM Studio server. For Start/Stop and Bionic jobs, configure your local `data/local-provider-runtime.json` with real paths:

```json
{
  "lmsPath": "C:/LMStudioHome/bin/lms.exe",
  "bionicAppPath": "C:/Applications/Bionic/Bionic.exe",
  "homePath": "C:/LMStudioHome",
  "bionicVersion": "1.2.7+12"
}
```

`homePath` must be the home actually used by the installed applications, not an empty folder created only for this example. Enable Bionic's supported agent-control API, disable its web search/exploration subagents for the local workflow, and preserve unrelated application settings. Vanta reads the app's own local discovery/authentication files at runtime and does not embed their values.

Merge a Bionic engine entry into `data/coding-harnesses.json`:

```json
{
  "executable": "C:/Program Files/nodejs/node.exe",
  "worker": "C:/Vanta/tools/bionic-agent.mjs",
  "runtimeConfig": "C:/Vanta/data/local-provider-runtime.json",
  "version": "1.2.7+12"
}
```

Place that entry under `engines.bionic`; `C:/Vanta` above stands for your actual Vanta source/application folder. Vanta uses its current bundled Bionic worker when running as an EXE. Refresh status and run a small isolated task to verify the selected model and tools. LM Studio manages its loaded context separately; coding jobs generally need at least 16K context.
