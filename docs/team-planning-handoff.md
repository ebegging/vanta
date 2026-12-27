# Team planning handoff

The Orchestrator keeps the task's authorized tools for initial inspection. Its
adaptive planning output budget now reaches the local inference provider even
when tools are enabled; a tool round no longer silently changes that budget to
unlimited output.

After a completed batch, planning requests a written handoff when it has
collected 16,000 characters of tool results, performed eight tool calls, or
completed three inspection rounds. This ends the initial planning phase, not
the task. The current batch finishes first. Researcher, Coding, Testing, Review,
and Improvement retain their authorized tools and continue the work.

Finalization uses a concise plain-text response with thinking disabled. If a
planning generation reaches its output boundary, Vanta saves the unfinished
draft and excludes provisional tool calls from execution. The handoff must
name completed evidence, remaining work, constraints, and acceptance checks.
Failed finalization remains a failure; later roles do not start from an empty
or invalid plan. A completed plan does not establish that implementation or
verification succeeded.

This phase transition does not change saved model/context preferences, direct
chat output settings, local-only routing, or later roles' tool capabilities.
Historical failures remain in the task record.

Explicit interactions on one public page now receive an initial isolated browser
observation before the model chooses a control. The observation activates no
page controls and is recorded as an actual tool action. The model receives the
same browser session identifier for subsequent input. Ambiguous URLs, discussion,
negated navigation, and requests for an existing signed-in browser do not use
this automatic opening. Other authorized tools remain available. Opening or
observing a page is not proof that the requested interaction succeeded.

These focused browser turns initially load browser tool definitions. Other
enabled tools can be loaded with `activate_tools` and used on the following
turn. This reduces prompt overhead without granting new permissions or removing
enabled capabilities. Loading definitions is recorded separately from executing
an action; unknown or disabled names cannot be activated.

Focused browser tasks begin with visible page text and controls. Screenshots
stay on disk and in the task's recall memory. `browser_recall` supplies an exact
image when a visual challenge, layout or ambiguous visual detail needs inspection.
Up to two recent recalled images remain in active model input; all page text,
controls and action receipts stay in conversation. Explicit archive markers
identify images that are available but not currently attached. Recall performs
no browser action and does not make an old control reference current. This avoids
unnecessary vision processing without discarding screenshot evidence.

For an explicitly requested full minigame, an observed START, NEXT STAGE or NEXT
LEVEL control contradicts a final-completion report. Vanta retains that rejected
report and asks the model to perform the remaining step. Repeated empty reports
without action remain an incomplete outcome. This check is limited to that
explicit task pattern; absence of a continuation control is not a universal
proof that a website task succeeded.

Before a full-game final report, Vanta takes a fresh read-only observation in the
same browser session. This catches transitions that happened after the model's
last tool result. Challenge inputs still awaiting completion also prevent a
success report. A failed final observation remains unverified, and no controls
are automatically clicked during this check.

Browser control inventories also include visible custom elements with registered
click handlers, using Chromium node metadata. Discovering a handler does not
execute it or prove what clicking will do; subsequent page observations remain
necessary. Interactive screenshots use CSS-pixel resolution, avoiding redundant
high-density pixels in model inputs. Rendered contrast audits retain their
existing capture resolution.
