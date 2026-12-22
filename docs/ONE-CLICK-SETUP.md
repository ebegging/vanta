# Local installation and repair

Open **Settings → Setup → Install & repair** using the Setup shortcut, select components, and choose **Install missing** or **Repair selected**. The runtime folder defaults to an existing Vanta build-tools folder when one is configured, or the current user's local application-data folder. You can choose another local drive. Vendor desktop applications use their official Windows per-user install location; Python environments and coding dependencies use the selected runtime folder.

The panel covers the bundled Vanta runtime, Ollama, LM Studio, LM Studio Bionic, Cline, OpenHands, Open WebUI document search, and NVIDIA NOCA. Opening it inspects installations without installing packages or starting model inference. Installing optional components can download substantial dependencies. Chat models remain a separate choice; document search can install its specific local embedding dependency.

## What repair does

- Checks actual executables, imports and service configuration. Healthy installations are reused. Full bundled-runtime repair additionally verifies packaged file hashes.
- Installs coding and service dependencies into a new environment before switching configuration. Old environments are retained for recovery. Python environments are created at their final path and are never relocated after installation.
- Preserves local models, conversations, projects, service databases, documents, credentials, custom ports and user settings. Incompatible service versions or custom layouts require an explicit migration; repair does not downgrade a database.
- Publishes narrow configuration changes with private backups and a recovery journal. If configuration changes during installation, activation stops instead of overwriting it.
- Records progress, errors, cancellations and interrupted operations under private `data/integration-setup/`. A cancelled installation retains components that already passed verification; it does not claim that unfinished components succeeded.

Setup requires Vanta to be idle. If active work is running, finish it before starting setup again. Vanta blocks conflicting configuration or task changes during setup. Stop setup terminates installer processes it owns. If cleanup cannot be confirmed, another setup is blocked until the process exits. After a restart, interrupted jobs remain visible and are not automatically replayed.

## Completion and remaining steps

**Installed** means dependency or executable checks passed. Model availability, API authentication, and a running service are separate readiness checks in Connections. Missing prerequisites, first-launch steps, unavailable Windows Package Manager, and unsupported custom installs are displayed with their actual next step.

LM Studio and Bionic may require their first-launch UI before their CLI or local agent API is available. Vanta does not fabricate that state. Bundled runtime files that are in use are repaired on the next launch from the verified embedded archive; a queued repair is shown as **Restart required**, not completed.

Installers use fixed supported packages and reviewed release versions. Node/uv/NOCA archives are checked against pinned digests; npm uses the shipped integrity lock; Python recipes use the shipped version locks and run dependency checks. No user-provided command or arbitrary download URL is accepted by the setup API.

Source updates on GitHub do not update an already installed executable. The local application must be rebuilt and installed through Vanta's verified update workflow to receive this feature. Secrets, setup logs, backups and runtime files are excluded from the public repository.
