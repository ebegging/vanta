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


def execute(source, receipt):
    records = []
    lock = threading.Lock()
    original_popen = subprocess.Popen

    def observe(process):
        with lock:
            record = process._vanta_record
            if process.returncode is not None:
                record.update(exitCode=process.returncode, status="exited")

    class ObservedPopen(original_popen):
        def __init__(self, args, *positional, **kwargs):
            command = [os.fsdecode(arg) if isinstance(arg, (str, bytes, os.PathLike)) else str(arg) for arg in args] if isinstance(args, (list, tuple)) else [str(args)]
            record = {"command": command, "status": "starting", "exitCode": None}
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
                return super().communicate(*args, **kwargs)
            finally:
                observe(self)

    subprocess.Popen = ObservedPopen
    sys.argv = ["-"]
    try:
        exec(compile(source, "<stdin>", "exec"), {"__name__": "__main__", "__file__": "<stdin>", "__package__": None})
    finally:
        subprocess.Popen = original_popen
        with lock:
            data = {"schema": 1, "coverage": "stdlib-subprocess-in-script", "processes": records}
            Path(receipt).write_text(json.dumps(data, ensure_ascii=True), encoding="utf-8")


if __name__ == "__main__":
    execute(sys.stdin.read(), sys.argv[1])
