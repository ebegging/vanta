# Exact AtomicChat local model setup

Model: `hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M`

Source: https://huggingface.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF

## Optional external installation

This document describes Vanta's integration with a separately configured AtomicChat/Strata model installation. The model files, Strata runtime, resumable-download supervisor and local backend registration are not included in this source repository. Cloning Vanta does not start a download or establish that this model is available. Choose your own model directory and follow the upstream runtime instructions before registering the backend.

In an installation with the optional supervisor already configured, Vanta reads that model directory's `setup-status.json` for current progress. Keep its drive connected during downloads and inference. The legacy `Start AtomicChat DeepSeek.cmd` and `Start Vanta Unified.cmd` launchers may point to a specific external directory; inspect and adapt those paths to your own setup. They do not install the missing supervisor themselves.

The documented supervisor workflow downloads pinned files, verifies each SHA-256 checksum, builds a Strata tensor map without replacing or duplicating the backbone, checks the pack, waits for other local GPU jobs to finish, starts the server, and tests actual text output, structured tool calls, a tool-result round trip, streaming, and a synthetic Vanta prompt with its full tool definitions. Only successful real checks mark the model ready in Vanta. A checksum or runtime failure remains a failure; downloading the Vanta source does not provide this verification.

## Files and runtime

- Exact AtomicChat revision: `c5e0a0ed7bba5a4874dc5d64c568a781ed8871d0`.
- Four AtomicChat IQ1_M backbone shards: 120,721,120,256 bytes.
- Shared Engram from ISTA-DASLab, revision `cb02422c900df489cea5833e8a92171224059b3c`: 110,595,290,816 bytes.
- The backbone and Engram total about 231.32 GB. Drafter, vision, and metadata files bring the documented pinned download manifest to about 240.27 GB, plus roughly a few GB of runtime files. Store them outside the source checkout; verify actual sizes against the chosen upstream revision.
- Runtime: Strata 0.1.54, dedicated localhost endpoint `http://127.0.0.1:8898/v1`, exact model ID exposed to Vanta.
- Model configuration: 16K context, one inference request at a time, six experts, on-demand engine loading, five-minute idle unload. Loading uses system RAM and NVMe storage as well as the GPU. Actual performance still needs measurement after setup.
- Vanta registration: `data/local-backends.json`. This is runtime configuration; it is separate from private API-key settings and is not embedded in the executable.

This integration follows the author's Strata layout for the sharded GGUF files. Do not assume a direct `ollama run` command handles this layout. The `deepseek-v4.1-flash:1017-cloud` option remains a separate remote model.

## Progress and troubleshooting

For an installation with the documented supervisor, inspect these files inside its configured model directory. They are local state and must not be committed:

- `setup-status.json`: live phase, bytes downloaded, total size, and failure details.
- `downloads/model-manifest.json`: exact pinned download URLs, expected sizes, and SHA-256 hashes.
- `logs/download-worker-*.json` and `logs/curl-worker-*.log`: per-worker download progress.
- `logs/setup-error.log`, `logs/supervisor-*.err.log`: setup failures (each new launch uses a separate supervisor log).
- `logs/packing.log`, `logs/pack-info.log`: model preparation and completeness checks.
- `logs/server.log`, `logs/engine.log`: local server and model loading.
- `smoke-results.json`: successful real model verification results once completed.
- `Start-AtomicChat.ps1`, `Start AtomicChat DeepSeek.cmd`, and `Resume AtomicChat Setup.cmd`: resume/start launchers stored with the model.

Source/runtime instructions: https://github.com/Niko1221/Strata/blob/main/docs/DEEPSEEK41.md
