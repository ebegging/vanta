# Python environments for Computer tools

Installing a package into one interpreter does not install it into every Python on the machine. `python_run` now uses the explicit workspace environment recorded in private `data/python-environments.json`, then `VANTA_PYTHON`, then the operating system Python default. The configuration is read for every call; no restart is needed to change a binding once this version is installed.

The private JSON shape is `{"schema":1,"workspaces":[{"folder":"<absolute project folder>","executable":"<absolute Python executable>"}]}`. Replace both placeholders with real absolute paths. A binding includes descendants; a more specific binding wins. Conflicting bindings or a missing selected interpreter produce an error instead of silently changing environments. Vanta never selects a discovered `.venv` automatically. A workspace binding is an explicit selection of executable code.

Create an environment with a Python version supported by the project's declared dependencies, install those requirements with that environment's `python -m pip`, and run `python -m pip check`. Then verify actual imports and required worker behavior using the same interpreter. Model weights and system programs such as FFmpeg may need separate setup; a successful import alone does not establish full worker readiness.

Process receipts expose the selected interpreter and `pythonEnvironment` source. Optional import probes retain their actual outcomes. These bindings, environments, cached models, and private project paths are excluded from public source publication.

GitHub source updates do not automatically replace another installation's executable.
