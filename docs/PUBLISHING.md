# Publishing Vanta source

This repository contains application source, tests, documentation and source launchers. Runtime installations, model weights, generated applications, attached originals, saved conversations, credentials and local settings belong outside Git. An ignored file is still tracked if somebody adds it with `git add --force`; publication checks therefore inspect the actual Git index and history as well as ignore rules.

## Before each push

1. Make the change in this Vanta checkout. Preserve unrelated work and local settings.
2. Run the tests relevant to the change. Record the actual results. Rebuild and verify the Windows executable when distributing a binary; source publication alone does not update an already running executable.
3. Stage explicit source paths, inspect `git diff --cached --stat` and `git diff --cached`, then run:

   ```powershell
   node tools/check-public-source.mjs
   node --test tests/public-source.test.mjs
   ```

4. Run an independent secret scanner, such as Gitleaks, with redaction enabled against the staged source snapshot. Never scan the full installed app folder into a public report; it contains private local state.
5. Commit the reviewed source, run `node tools/check-public-source.mjs --history`, and run the independent scanner on Git history before pushing. Review the remote repository name and visibility.

The checker reads staged Git blobs by default. `--ref HEAD` checks the committed tree, and `--history` checks every reachable commit, including a key that was later removed. It rejects private directories, credential files, binaries, links/submodules, oversized source files, recognizable key formats, literal credential assignments and personal Windows home paths. Recognizable dummy fixture values are permitted; test files are otherwise checked like application code. Diagnostics contain locations and categories, never matched values.

On the developer's machine it also compares tracked content to credential values loaded in memory from `data/config.json`, `data/credentials.cloudflare.json`, `data/knowledge-services.json`, and the configured local knowledge API-key file. This comparison does not decrypt encrypted credentials, inspect every possible credential store, or upload the local files. Unreadable configured credential files stop the check. CI has no private data and performs pattern/path/history checks only.

## API keys and local configuration

Enter keys through the app's settings and keep generated private files under the ignored `data/` directory or an external credential store. Do not paste keys into source, Markdown, test fixtures, issues, screenshots, commit messages or release notes. Do not publish a copy of `.env`, even if an example filename is used; document configuration fields with empty values instead. Keep GitHub authentication in the operating system's credential store rather than in a repository remote URL.

These checks reduce accidental disclosure; no pattern scanner can prove that arbitrary text contains no secret. Review what will be published. If a real credential is ever pushed, revoke or rotate it first, then remove it from repository history and investigate its use. Removing the current file alone does not remove old commits or copies.

## Continuous checks and releases

The GitHub workflow has read-only repository permission, uses no application secrets, checks reachable history and tests the publication guard. A separate job downloads the pinned Gitleaks release, verifies its SHA-256, and scans Git history with redacted output. It does not install or deploy Vanta on a computer, start agents, publish an EXE, or run a model. Local test and release verification remain separate requirements.

Do not attach an existing machine-specific EXE, runtime pack, screenshot or archive to a public release without its own contents review. Build release artifacts from reviewed source and inspect their embedded source manifests and runtime inputs. Preserve upstream license notices. See the root README for source setup and executable prerequisites, and `THIRD-PARTY-NOTICES.md` for third-party terms.
