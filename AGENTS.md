# Vanta development

This repository is Vanta's canonical application source. Implement requested Vanta improvements here, preserving existing capabilities and saved local state. Do not make an unrelated demo instead of changing the application.

## Privacy and publication

- This is a PUBLIC repository. Never commit API keys, tokens, passwords, private keys, user conversations, original-file selections, personal project paths, browser profiles, generated user projects, model weights, runtime caches, backups, or local configuration.
- Keep all user settings and credentials under the ignored local data/runtime directories. Use generic examples in source and documentation. Do not copy another user's configuration into a fresh install.
- Stage explicit reviewed paths. Never force-add an ignored file to solve a publishing problem. Inspect the staged file list and run `node tools/check-public-source.mjs` before committing. Run the history check and Gitleaks before pushing. Fix actual leaks rather than suppressing them.
- If a credential has reached a remote commit, stop publication and explain which credential category must be revoked; never print the value. Removing it from a later commit does not remove it from history.
- Keep third-party licenses and notices. Do not invent an open-source license for the application or relicense bundled third-party code.

## Implementation and verification

- Diagnose the actual failure and preserve honest errors. Do not turn failed actions or unrun tests into successful outcomes.
- Use relevant focused tests, then checks required by the affected build/update path. Record actual results and unresolved limitations.
- Changes to runtime application code must reach the Windows build when working in an installed Vanta workspace. Use the verified rebuild/update workflow, retain rollback material, and wait for active work to finish before restarting. Do not claim installation from a source edit alone.
- Keep local-only routing as the default. Preserve user-configured providers, credentials, projects, models, and feature settings.
- For the owner's ongoing authorized Vanta work, commit and push verified, privacy-checked source changes to the configured GitHub repository. Do not force-push or replace unrelated remote work. Check the live Git state and remote before publishing.
- Public GitHub commits distribute source; they do not automatically update other users' EXEs. Make that distinction explicit in release notes.

See `docs/PUBLISHING.md` for publication checks and setup.
