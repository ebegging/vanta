# Pausing model generation

Pause interrupts the current inference request by closing its transport, while retaining received output and completed tool receipts. Vanta reaches the paused state after the request settles. Resume starts a continuation with the original instructions, completed receipts, and the retained answer. The provider's internal inference state is not suspended or restored; an unfinished tool proposal is not executed.

File writes and other tool operations finish before their next cooperative checkpoint. Pause does not abort or replay these operations. Cancel remains a separate action that ends the run, including while paused.

The generation panel freezes received-output counters and request active time while inference is paused. Total workflow wall time may continue to increase; it includes the time the user leaves the workflow paused. Closing the client request does not independently verify that a remote provider has stopped billing or computing.

An already running older executable cannot gain this behavior from source edits. Deploy the verified build when idle. Do not force a restart of an active or paused task: its live continuation state is held in memory.
