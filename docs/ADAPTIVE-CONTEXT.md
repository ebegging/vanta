# Automatic context and analysis handoffs

New installations use **Adaptive · grow when needed** for local Ollama requests. Existing saved context choices remain unchanged; select Adaptive in Settings → Generation to opt in. Routing remains local-only by default.

Adaptive estimates the input from messages, tool schemas, structured output schemas and images, reserves output space, and chooses a context tier that fits. Large requests can grow beyond the hardware estimate up to the runtime's validated model limit. It reserves additional output space for analysis code and final deliverables. These are estimates, not tokenizer measurements or a guarantee of GPU fit. Larger requests can still require RAM offload and take longer.

Growth is immediate; shrinking requires two consecutive substantially smaller requests to reduce repeated cache allocation. Adaptive generation uses segments sized to leave the input in context. A segment boundary continues automatically with a larger context floor and the full accumulated answer, rather than silently discarding its early text. This does not impose an overall answer-length cap. The existing recovery for a segment containing only reasoning requests a usable answer and retains the diagnostic output. If metadata is unavailable, Vanta uses the hardware ceiling and retries metadata discovery through the existing recovery path. Requests that cannot fit still retain their evidence and report the real budget problem.

Other choices remain available:

- **Maximum:** request the full reported model window.
- **Auto:** size requests within the existing hardware ceiling.
- **Numeric context:** preserve an explicit allocation, bounded by the model limit.
- Other inference providers retain their own execution controls.

Analysis teams now give each stage a distinct output responsibility. Planning and Research produce findings; Coding supplies the implementation proposal; Testing and Review supply focused corrections; Improvement supplies the complete final answer. Full completed role outputs reach subsequent analysis roles, including code beyond the former excerpt limits. Analysis remains a proposal workflow: it does not claim to have saved files or executed tests. File/build guidance is included only when the role has the corresponding tools.

Tests cover context sizing, growth, images, generation space, provider/manual choices, UI persistence, metadata recovery and complete code delivery through all six analysis roles. Release validation tests both source and packaged application. GitHub publication distributes source; it does not update another installation's executable automatically.
