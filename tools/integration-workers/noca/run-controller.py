"""Vanta-owned, loopback-only entry point for the pinned upstream NOCA services."""
from __future__ import annotations

import argparse
import asyncio
import importlib
import json
import multiprocessing
import os
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
PORTS = {"computer": 18800, "browser": 18801, "terminal": 18802}


def configure_environment(settings: dict) -> Path:
    source = Path(settings["sourceRoot"]) / "controllers"
    if not source.is_dir():
        raise RuntimeError("Pinned NOCA controllers directory is missing")
    os.chdir(ROOT)
    # Explicit paths keep mutable runtime data in this separately configured runtime.
    os.environ.update(settings["environment"])
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    sys.dont_write_bytecode = True
    for name in ("BROWSER_CDP_URL", "BROWSER_WSS_URL", "BROWSER_CDP_LAUNCHER",
                 "NOCA_SERVICE_CREDENTIAL_FORMAT"):
        os.environ.pop(name, None)
    return source


def prepare_browser() -> None:
    from core.config import AppConfig, BrowserConfig, config
    with (ROOT / "browser-safe.toml").open("rb") as handle:
        raw = tomllib.load(handle)
    settings = BrowserConfig(**raw["browser"])
    settings.executable_path = os.environ["BROWSER_EXECUTABLE_PATH"]
    settings.user_data_dir = os.environ["BROWSER_USER_DATA_DIR"]
    settings.downloads_path = os.environ["BROWSER_DOWNLOADS_PATH"]
    config._config = AppConfig(browser_config=settings, max_sessions=1)

    # Upstream does not expose these BrowserProfile options through its TOML.
    # Apply them to this process only, keeping the upstream checkout unchanged.
    import services.browser_controller as browser_service
    from browser_use import BrowserProfile

    class VantaBrowserProfile(BrowserProfile):
        def __init__(self, **values):
            values.update(chromium_sandbox=True, disable_security=False,
                          bypass_csp=False, enable_default_extensions=False)
            if values.get("args"):
                raise ValueError("Custom browser launch arguments are disabled in Vanta NOCA")
            super().__init__(**values)
            ignored = list(self.ignore_default_args)
            for argument in ("--disable-client-side-phishing-detection",
                             "--disable-ipc-flooding-protection",
                             "--unsafely-disable-devtools-self-xss-warnings",
                             "--safebrowsing-disable-auto-update",
                             "--allow-legacy-extension-manifests",
                             "--extensions-on-chrome-urls"):
                if argument not in ignored:
                    ignored.append(argument)
            # Assignment marks the field as set, preserving it across BrowserSession's
            # model_dump(exclude_unset=True) and profile reconstruction.
            self.ignore_default_args = ignored

    browser_service.BrowserProfile = VantaBrowserProfile


def main() -> None:
    global ROOT
    parser = argparse.ArgumentParser()
    parser.add_argument("controller", choices=PORTS)
    parser.add_argument("--state-root")
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    if args.state_root:
        ROOT = Path(args.state_root).resolve(strict=True)
    if args.port is not None:
        if not 1024 <= args.port <= 65535:
            raise ValueError("NOCA controller port must be between 1024 and 65535")
        PORTS[args.controller] = args.port
    settings = json.loads((ROOT / "runtime.json").read_text(encoding="utf-8"))
    source = configure_environment(settings)
    sys.path.insert(0, str(source))
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

    if args.controller == "computer":
        os.environ["COMPUTER_INTERACTION_HOST"] = "127.0.0.1"
        os.environ["COMPUTER_INTERACTION_PORT"] = str(PORTS[args.controller])
        os.environ["COMPUTER_INTERACTION_RELOAD"] = "false"
        from computer_controller.run_server import main as run_computer
        run_computer()
        return

    sys.path.insert(0, str(source / f"{args.controller}_controller"))
    from core.runtime import configure_logging
    configure_logging(base_dir=ROOT)
    if args.controller == "browser":
        if not Path(os.environ["BROWSER_EXECUTABLE_PATH"]).is_file():
            raise RuntimeError("Configured NOCA Chromium executable is missing")
        prepare_browser()
    else:
        os.environ["TERMINAL_HOST"] = "127.0.0.1"
        os.environ["TERMINAL_PORT"] = str(PORTS[args.controller])
        os.environ["TERMINAL_USE_RELOAD"] = "false"

    app = importlib.import_module("main").app
    import uvicorn
    from service_transport import uvicorn_tls_kwargs
    uvicorn.run(app, host="127.0.0.1", port=PORTS[args.controller],
                reload=False, workers=1, log_level="info", http="h11", ws="none",
                **uvicorn_tls_kwargs())


if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
