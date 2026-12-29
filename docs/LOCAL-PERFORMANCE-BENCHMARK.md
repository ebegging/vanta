# Local inference benchmark

Open **Agent Teams → Local inference benchmark** to measure the selected local Ollama model. Choose 4K, 8K, 16K (default), or 32K context and one to three repetitions (default two), then select **Benchmark selected local model**. Opening the panel only reads saved reports; it never starts inference. Cloud models and other local providers are not supported by this benchmark.

This is a controlled inference benchmark, separate from the six-role Local model evaluation. It does not compare role architectures, tune the model, change normal model settings, execute generated tools, or edit user projects. A context choice sets the model's context capacity; these short fixtures do not fill that capacity or establish long-context quality. Run it while other inference is idle.

## Fixtures and cold/warm trials

Each repetition runs these fixed fixtures in both phases:

| Fixture | Independent correctness check |
| --- | --- |
| Structured order extraction | Exact JSON fields and values |
| JavaScript integer-price repair | Structured replacement checked by a restricted arithmetic parser and assertions |
| Exact inventory tool selection | Exact `lookup_inventory` tool and arguments; no tool executes |

Cold trials unload only the selected model and verify it is absent from Ollama's running models. Warm trials check that the same model digest and context are resident. This describes Ollama residency; it does not clear the operating system's disk cache. The benchmark can change whether the selected model is loaded, so later normal requests may need to reload it.

Each result retains the fixture, phase, repetition, status, correctness, and any error. A failed, timed-out, interrupted, or cancelled trial is never a pass. Cold and warm summaries are separate; their phase-wide medians combine passing trials from different fixtures. Inspect individual fixtures and read the completed/correct/failed counts alongside those medians. These fixtures provide narrow, repeatable checks, not assurance that an arbitrary coding or reasoning task will succeed.

## Measurements

The report contains wall time, time to first output, time to first answer, model-load time, prompt-evaluation time, token-generation time, prompt/output token counts, and generated tokens per second. First output includes content, thinking text, or a tool call; first answer includes content or a tool call. Missing measurements display as **n/a**, including incomplete streams without final runtime metrics. Wall and first-output timings are client observations; model-load, prompt, and generation metrics come from Ollama. Ollama's final chat response reports durations in nanoseconds and token counts; Vanta converts duration values to milliseconds in the JSON report. See the official [Ollama chat API](https://docs.ollama.com/api/chat).

System RAM use, GPU memory use, and GPU utilization are sampled for each trial. Displayed peaks are the largest observed samples for the whole system or GPU, not exact peaks for the Vanta or model process. Other applications, sample intervals, hardware support, and telemetry availability affect them. Unavailable telemetry remains `null`. Model residency snapshots are separate from these observations; Ollama exposes loaded models and their reported memory/context fields through its [running-models API](https://docs.ollama.com/api/ps).

## Progress, cancellation, and local reports

The panel shows the active fixture and refreshes while Agent Teams is visible. Expanded report/trial details stay open across refreshes. **Cancel benchmark** aborts the current inference request and keeps the partial report. Refresh or return to the panel to see saved reports, including failures. Cancellation can take time to settle; the panel shows **Stopping** while it is pending.

Reports are stored under the ignored local `data/performance-benchmarks` directory. **Download report JSON** saves the fetched report locally; it does not publish it. Reports can include fixed fixture prompts and model replies, model identity/settings, runtime/environment metadata, timing, correctness, and sampled resource observations. They contain no selected user project or original-file material. Review a report before sharing it.

The local API is `GET /api/performance-benchmarks` for saved reports and active status, `POST /api/performance-benchmarks` with `{ "model": "installed-local-model", "contextTokens": 16384, "repetitions": 2 }` to start, and `POST /api/performance-benchmarks/<id>/stop` to cancel. Normal UI polling uses only GET requests.
