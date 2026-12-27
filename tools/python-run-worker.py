"""Execute one supplied script and report observed subprocess exits separately.

This is diagnostic instrumentation, not a sandbox. It never retries commands,
changes their check/exception behavior, or interprets printed success messages.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import contextvars
import hashlib
import re
import types
import builtins
import importlib


def node_package_command(args, cwd=None, shell=False):
    """Resolve a Node-invoked shell shim from its actual package bin contract."""
    if shell or not isinstance(args, (list, tuple)) or len(args) < 2:
        return args, None
    command = [os.fsdecode(arg) if isinstance(arg, (str, bytes, os.PathLike)) else str(arg) for arg in args]
    if Path(command[0]).name.lower() not in ("node", "node.exe") or command[1].startswith("-"):
        return args, None
    try:
        shim = Path(os.fsdecode(cwd or os.getcwd())) / command[1]
        if shim.parent.name != ".bin" or shim.parent.parent.name != "node_modules":
            return args, None
        raw = shim.read_bytes()
        text = raw.decode("utf-8")
        if not text.startswith("#!/bin/sh"):
            return args, None
        alias = shim.name
        candidates = {}
        for reference in re.findall(r'\$(?:basedir(?:_win)?|\{basedir(?:_win)?\})/(\.\./[^"\r\n]+)', text):
            target = (shim.parent / reference).resolve()
            if target.suffix not in (".js", ".mjs", ".cjs") or not target.is_file():
                continue
            # The bin declaration must belong to the exact referenced package.
            for parent in target.parents:
                if parent.name == "node_modules":
                    break
                manifest = parent / "package.json"
                if not manifest.is_file():
                    continue
                manifest_raw = manifest.read_bytes()
                package = json.loads(manifest_raw)
                if not isinstance(package, dict):
                    break
                bins = package.get("bin", {})
                if isinstance(bins, str):
                    bins = {str(package.get("name", "")).split("/")[-1]: bins}
                declared = bins.get(alias) if isinstance(bins, dict) else None
                if isinstance(declared, str):
                    resolved = (parent / declared).resolve()
                    if resolved == target and resolved.is_relative_to(parent.resolve()):
                        candidates[str(target)] = {"kind": "node_package_bin", "from": str(shim.absolute()), "to": str(target), "package": package.get("name"), "bin": alias, "manifestSha256": hashlib.sha256(manifest_raw).hexdigest(), "shimSha256": hashlib.sha256(raw).hexdigest()}
                break
        if len(candidates) == 1:
            target, resolution = next(iter(candidates.items()))
            return [args[0], target, *args[2:]], resolution
    except (OSError, ValueError, TypeError, UnicodeError):
        # No unique verified replacement: preserve the original invocation.
        pass
    return args, None


def execute(source, receipt):
    records = []
    lock = threading.Lock()
    original_popen = subprocess.Popen
    original_import = builtins.__import__
    original_import_module = importlib.import_module
    import_errors = {}

    def record_import(error, requested):
        # Actual exceptions, not guesses from printed warning/success strings.
        # Optional probes may fail legitimately, so this does not change exits.
        name = getattr(error, "name", None)
        if isinstance(name, str) and isinstance(requested, str):
            with lock:
                key = (name[:256], requested[:256])
                if key in import_errors or len(import_errors) < 32:
                    import_errors[key] = {"module": key[0], "requestedModule": key[1]}

    def observed_import(name, *args, **kwargs):
        try:
            return original_import(name, *args, **kwargs)
        except ModuleNotFoundError as error:
            record_import(error, name)
            raise

    def observed_import_module(name, *args, **kwargs):
        try:
            return original_import_module(name, *args, **kwargs)
        except ModuleNotFoundError as error:
            record_import(error, name)
            raise
    expectation = contextvars.ContextVar("vanta_process_expectation", default=None)

    def expected_run(args, *, expected_exit_codes=(0,), expected_exit_reason="", **kwargs):
        codes = list(expected_exit_codes)
        if not codes or any(type(code) is not int or not 0 <= code <= 255 for code in codes):
            raise ValueError("expected_exit_codes must list exact integer exit codes from 0 to 255")
        if not isinstance(expected_exit_reason, str) or (set(codes) != {0} and not expected_exit_reason.strip()):
            raise ValueError("A command-contract reason is required for an expected nonzero exit")
        if "check" in kwargs:
            raise ValueError("Use expected_exit_codes instead of check with vanta_process.run")
        token = expectation.set({"expectedExitCodes": sorted(set(codes)), "expectedExitReason": expected_exit_reason.strip()})
        try:
            result = subprocess.run(args, check=False, **kwargs)
        finally:
            expectation.reset(token)
        if result.returncode not in codes:
            raise subprocess.CalledProcessError(result.returncode, result.args, output=result.stdout, stderr=result.stderr)
        return result

    def observe(process):
        with lock:
            record = process._vanta_record
            if process.returncode is not None:
                record.update(exitCode=process.returncode, status="exited")

    class ObservedPopen(original_popen):
        def __init__(self, args, *positional, **kwargs):
            requested = args
            args, resolution = (args, None) if positional or kwargs.get("executable") is not None else node_package_command(args, kwargs.get("cwd"), kwargs.get("shell", False))
            command = [os.fsdecode(arg) if isinstance(arg, (str, bytes, os.PathLike)) else str(arg) for arg in args] if isinstance(args, (list, tuple)) else [str(args)]
            record = {"command": command, "status": "starting", "exitCode": None}
            if resolution:
                record.update(requestedCommand=[os.fsdecode(arg) for arg in requested], commandResolution=resolution)
            if expectation.get() is not None:
                record.update(expectation.get())
            self._vanta_record = record
            with lock:
                records.append(record)
            try:
                super().__init__(args, *positional, **kwargs)
                with lock:
                    record.update(pid=self.pid, status="unverified")
            except BaseException as error:
                with lock:
                    record.update(status="spawn_failed", error=str(error))
                raise

        def poll(self, *args, **kwargs):
            result = super().poll(*args, **kwargs)
            observe(self)
            return result

        def wait(self, *args, **kwargs):
            try:
                return super().wait(*args, **kwargs)
            finally:
                observe(self)

        def communicate(self, *args, **kwargs):
            try:
                output = super().communicate(*args, **kwargs)
                # Preserve diagnostics even when the caller discards captured
                # output. Do not redirect streams or alter subprocess behavior.
                with lock:
                    for name, value in zip(("stdout", "stderr"), output):
                        if value is not None:
                            text = value if isinstance(value, str) else value.decode(self.encoding or "utf-8", errors="replace")
                            self._vanta_record[name] = text[-12000:]
                            self._vanta_record[name + "Truncated"] = len(text) > 12000
                    self._vanta_record["outputObservationScope"] = "communicate-returned-pipes"
                return output
            finally:
                observe(self)

    subprocess.Popen = ObservedPopen
    module = types.ModuleType("vanta_process")
    module.run = expected_run
    previous_module = sys.modules.get("vanta_process")
    sys.modules["vanta_process"] = module
    sys.argv = ["-"]
    builtins.__import__ = observed_import
    importlib.import_module = observed_import_module
    try:
        exec(compile(source, "<stdin>", "exec"), {"__name__": "__main__", "__file__": "<stdin>", "__package__": None})
    finally:
        builtins.__import__ = original_import
        importlib.import_module = original_import_module
        subprocess.Popen = original_popen
        if previous_module is None:
            sys.modules.pop("vanta_process", None)
        else:
            sys.modules["vanta_process"] = previous_module
        with lock:
            data = {"schema": 1, "coverage": "stdlib-subprocess-in-script", "processes": records,
                    "interpreter": {"executable": sys.executable, "version": sys.version.split()[0], "prefix": sys.prefix},
                    "importErrors": list(import_errors.values()), "importObservationScope": "current-process-standard-imports"}
            Path(receipt).write_text(json.dumps(data, ensure_ascii=True), encoding="utf-8")


if __name__ == "__main__":
    execute(sys.stdin.read(), sys.argv[1])
