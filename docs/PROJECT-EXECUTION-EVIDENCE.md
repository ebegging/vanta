# Project routing and completion evidence

New web and Node project team tasks retain a canonical project identity, inspected type, source revision, command identities, verification receipts and recovery links. An explicit `vanta.project.json` takes precedence over filename inference. A change to the project identity or declared type stops dispatch rather than silently switching targets. Existing Python project execution and historical task records keep their supported behavior.

Python application tools require a Python project, or actual Python source plus an explicit Python requirement. Having Python installed, or using the trusted ZIP helper, does not qualify a website. The dispatcher rejects an ineligible route even when a model calls a tool that was omitted from its catalog.

`site_inspect` reports actual scripts and command routes. `site_task` prefers an existing named package script over its equivalent direct Node invocation. Invalid combinations return `PROJECT_COMMAND_SCHEMA`, `executed:false` and available routes. Rejected attempts remain in history. Only matching, current execution evidence recovers a command failure; unrelated failures remain open. Two identical failures in one role at an unchanged revision cause a diagnostic handoff instead of an indefinite retry loop.

The completion view separates source/syntax, reported Node tests, browser rendering/console, application behavior and package verification. Source edits invalidate earlier evidence. These categories describe their recorded scope and never certify overall production readiness. Model-written role proposals remain available to subsequent roles but are not displayed as verified completion reports.

## Behavior and package tools

- `site_behavior_test` with `profile:"focus_timer"` runs the actual local page in Chromium with a deterministic clock. It checks countdown, pause/resume, reset to the selected preset, 5/25-minute presets, zero, and repeated Start without duplicate intervals. Its selectors can be supplied explicitly. Unsupported applications need their own behavior verifier; rendering or formatting checks do not satisfy this criterion.
- `site_package` creates a new source ZIP with an integrity self-check. Generation alone is not acceptance verification.
- `site_package_verify` independently opens the ZIP, checks its exact expected source membership, reads every member, and compares CRC/SHA-256 with current source. Missing, corrupt, incomplete, stale, duplicate, unsafe and self-containing archives fail. It excludes the same private/dependency/cache paths as generation. This is not a secret-content scanner.

Required criteria are conservative task-derived checks, not a complete natural-language specification parser. Node test totals establish reported assertions, not test quality or interaction coverage. The focus-timer profile has a specific reset-to-selected-preset contract. Larger applications, other test frameworks and other behavior contracts may remain explicitly unverified.

## Regression and isolated workflow

Run `project-execution-policy`, `project-archive`, `project-behavior`, `project-toolkit-api` and `team-completion-truth` tests. Browser tests require the installed Playwright runtime and Chromium; use `VANTA_RUNTIME_ROOT` and `VANTA_CHROMIUM_EXECUTABLE` when needed. The six-role fixture uses scripted model decisions with real dispatch, Node execution, browser interactions, ZIP creation/verification, persistence and reload. It does not benchmark an LLM's independent planning ability. Its timer tests import the same functions as its actual browser application. All fixtures are disposable; existing user projects and advertisements are untouched.

Public GitHub source updates do not automatically update another user's executable. Local installation requires the verified Windows rebuild/update workflow.
