# Basalt local inference

Vanta can use [Basalt](https://github.com/jesdga95/basalt) through its local OpenAI-compatible API. This integration was developed against Basalt v0.11.0. Basalt runs inference; Vanta supplies the chat history, file and computer tools, six-role workflow, cancellation, and execution records. No cloud provider is required.

## Connect a server

1. Install a compatible Basalt release and its dependencies using the upstream Windows instructions. Run its doctor check. Download a supported `.basalt` model pack; an Ollama GGUF is not a replacement for this pack.
2. Start Basalt on a loopback address. For example, from its installed directory after preparing its Python environment:

   ```powershell
   .\.venv\Scripts\python.exe -m serve.server --model "K:\Models\example.basalt" --alias local-model --host 127.0.0.1 --port 8080 --max-context 16384 --kv int8
   ```

   Replace the example path with an actual compatible model pack. Set context and memory options for the model and hardware using Basalt's documentation. Start one inference workload at a time when sharing a GPU with Ollama.
3. In Vanta's **Settings → Local integrations → Basalt**, enable model discovery, enter `http://127.0.0.1:8080`, and select **Save and check connection**.
4. Choose the model marked **Basalt · Local** in the chat model selector. Keep routing set to **Local only**. Existing Ollama defaults and model files are preserved.

The connection settings do not download weights or start the engine. Model loading errors are reported separately from a reachable API. A configured, unloaded model can be loaded by Basalt on demand; a failed or still-starting model is not presented as ready. Refresh model discovery after the engine finishes loading.

## Behavior and verification

Vanta reads Basalt's advertised context, modalities, reasoning efforts and model status. Basalt controls GPU placement, KV cache and context capacity. Ollama-specific GPU layer and CPU thread settings are not forwarded to Basalt. Thinking uses Basalt's `reasoning_effort`; only advertised efforts are accepted. Tools execute through Vanta with the same task permissions and audit trail as other local models.

Configuration is saved separately in the ignored `data/basalt-provider.json`. The endpoint must be numeric loopback HTTP. An optional local token-file reference can be configured for an authenticated engine; credentials must never be committed. A Basalt model is identified internally by `basalt::` followed by its API model ID, so it cannot be confused with an Ollama or LM Studio alias.

Provider tests exercise streamed tool calls, tool-result history, cancellation, invalid credentials and truncated responses. Server integration tests exercise single chat and all six roles while the fixture's Ollama endpoint is unavailable. Browser tests cover connection settings, model selection and local-only routing. These protocol tests do not establish model quality or GPU performance.

Measure performance on the actual computer before choosing a new default. Compare equivalent tasks, prompt lengths, reasoning settings and context sizes; record load time, time to first token, generation rate, completed tool calls and passing task checks. Different quantizations are not identical accuracy comparisons. Upstream results on another GPU do not establish a speedup on an RTX 5080.

Public source updates do not automatically update an installed EXE. Use Vanta's verified executable update workflow for the runtime integration.
