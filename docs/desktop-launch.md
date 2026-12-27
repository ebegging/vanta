# Desktop application launching

`desktop_launch` accepts one absolute executable path, an exact executable basename on PATH, or a simple installed name such as `Ollama`. A simple name is resolved as that exact name plus `.exe`; it is not a fuzzy search through application display names. Use the full observed path for applications that are not on PATH. Arguments remain separate literal values in `args`, for example `{"app":"Ollama","args":["--version"]}`. The worker does not interpret shell commands or split an app string into executable and flags.

Launch receipts retain the requested app, resolved alias, actual executable, resolution method, process ID, exit code and running state. Creating a process is not proof that its app or service is working. A nonzero exit observed during startup returns `DESKTOP_LAUNCH_EXIT` and remains a failed action, even though process creation occurred. A zero exit can represent a launcher delegating to another process; inspect the resulting window or service before claiming completion. Check existing app/service state before starting another copy.

Unresolved names return `DESKTOP_APP_NOT_FOUND` and guidance to inspect the installation folder. Invalid command strings return `DESKTOP_APP_INVALID`; arguments must be supplied separately. These pre-launch failures report zero completed actions.

Tests cover native executable resolution, literal arguments, cancellation, missing aliases, and nonzero exits. Integration tests launch a purpose-built windowless fixture executable in an isolated app home, including through the packaged Vanta EXE. They do not launch a second copy of a user's active model service or operate the user's windows.
