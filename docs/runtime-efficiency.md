# Runtime efficiency

Chat history, team history and agent memory use compact JSON snapshots. Only
formatting whitespace is omitted; conversations, errors, actions, settings and
preference evidence are retained. Existing formatted files still load normally.

Overlapping save requests for the same store share the next complete snapshot.
An in-flight snapshot is immutable and changes queued during its write require a
subsequent write. Each caller waits for its batch's atomic replacement. Failed
serialization or disk operations reject the save and block a successful flush;
a subsequent successful full save can recover. The approved updater flushes all
three stores before shutting down. Nonterminal progress events use a 500 ms
deferred-save timer; tool results, state transitions and terminal outcomes still
await a save. A save or shutdown flush cancels the timer and persists the latest
snapshot. Deferred events are not durable until that save completes.
Startup rewrites team history only when initialization, interrupted-job recovery
or completion-audit migration changes it.

Inference preference context is captured at the provider dispatch boundary, after
routing and performance options are applied. Earlier duplicate captures of the
unprepared request are unnecessary. The provider's actual submitted context is
still retained for feedback.

These changes reduce application overhead, not model computation. Large context
allocations, CPU offload, long generated reasoning and repeated model turns can
still dominate latency. Maximum/manual context choices, local-only routing,
adaptive planning and recovery checks remain available and unchanged. Do not
describe serialization benchmarks as end-to-end inference speedups.
