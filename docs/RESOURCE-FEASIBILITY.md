# Early resource findings

Vanta Agent Teams computes a raw-payload retention bound before model inference when the objective explicitly supplies a sustained event rate, a retention duration, an average raw-payload size, a process memory cap, and a requirement to keep every payload in memory. This includes teams launched automatically from chat. The calculation and its assumptions appear above the activity timeline, including while a model is busy.

The check is deliberately narrow. Missing, competing, negated, compressed, external-storage or burst-only inputs receive no automatic verdict. KB/MB/GB use a decimal-to-binary range; a conflict is reported only if the smallest payload estimate exceeds the largest memory-cap interpretation. A fitting lower bound does not establish that Python objects and buffers fit. Exact object overhead, throughput and correctness need separate measurement.

For an analysis task with a proven conflict, deterministic Planning hands the calculation and the remaining deliverables to Research, Coding, Testing, Review and Improvement. It does not generate a long duplicate plan or cancel a task that requests a corrected design. Explicit requests for careful planning and tasks that inspect or edit a workspace retain normal adaptive planning. Every subsequent role receives the computed bounds separately from previous model claims.

The finding is not an implementation or benchmark result. It does not guarantee a correct final model response or that all kinds of impossible requirements can be recognized automatically. Existing saved runs are not rewritten or silently rerun.

GitHub distributes this source change. Installed Windows users receive it only after rebuilding and installing the verified EXE.
