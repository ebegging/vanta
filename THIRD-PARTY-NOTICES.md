# Third-party notices

This source publication does not assign a new repository-wide license to Vanta. Each existing third-party license and copyright notice continues to apply to its respective files. Public visibility on GitHub does not replace those terms.

## Included research source

`third-party/ai-captcha-research/` preserves source from [aydinnyunus/ai-captcha-bypass](https://github.com/aydinnyunus/ai-captcha-bypass), copyright 2025 Yunus AYDIN. Its exact local notice is [LICENSE.txt](third-party/ai-captcha-research/LICENSE.txt); the imported file inventory is [PROVENANCE.json](third-party/ai-captcha-research/PROVENANCE.json).

That license permits use, copying, modification and distribution subject to its conditions. It limits use to academic research, education or lawful security testing with explicit system-owner authorization, prohibits commercial use, and explicitly states that it is not an OSI open-source license. Preserve the complete license with copies of those files. Vanta's corresponding optional research integration is described in the README; these files must not be relabeled under a permissive blanket license.

## JavaScript dependencies

The source install obtains dependencies from npm rather than committing their packages. The packaged-runtime baseline records these direct component versions and package-declared licenses:

| Component | Baseline version | Package license |
| --- | --- | --- |
| Playwright | 1.56.0 | Apache-2.0 |
| Mozilla Readability | 0.6.0 | Apache-2.0 |
| jsdom | 27.0.0 | MIT |
| Turndown | 7.2.0 | MIT |
| npm, used in the optional packaged runtime | 11.6.2 | Artistic-2.0 |

`package.json` defines source-install ranges. `runtime-dependencies.lock.yaml` records the packaged runtime's dependency graph and integrity values. Dependencies have their own transitive dependencies and notices; this table is not a complete bill of materials. Retain installed package license and NOTICE files when assembling a distribution.

## Separately installed software and models

Node.js, Chromium, cloudflared, Ollama, Python, Git, NVIDIA NOCA, LM Studio, LM Studio Bionic, Cline, OpenHands, Open WebUI, and model weights are separate components governed by their upstream terms. Their executables, downloaded models, SDK environments, browser profiles and credentials are not included in this initial source publication.

Vanta's clients and adapters do not transfer ownership of those projects or grant redistribution rights to their binaries or model weights. Consult and retain the notices shipped with the exact versions you install or package. The [local integrations guide](LOCAL-INTEGRATIONS.md), [NOCA guide](NOCA.md), and [EXE build instructions](README.md#build-a-windows-executable) explain the corresponding runtime boundaries.
