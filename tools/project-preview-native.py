#!/usr/bin/env python3
"""Capture only a managed project's window, without desktop pixels or input.

One JSON request on stdin: pid, absolute output PNG, optional windowId.
The server owns both the managed PID and output path. Unsupported renderers
remain unsupported; this helper never captures the screen as a fallback.
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import uuid
import zlib


if os.name != "nt":
    raise RuntimeError("Native project previews are available on Windows only.")

_spec = importlib.util.spec_from_file_location("vanta_preview_desktop", Path(__file__).with_name("desktop-worker.py"))
desktop = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(desktop)
user32, gdi32, kernel32 = desktop.user32, desktop.gdi32, desktop.kernel32


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t),
                ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG),
                ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260)]


kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32FirstW.restype = wintypes.BOOL
kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.restype = wintypes.BOOL
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
user32.PrintWindow.restype = wintypes.BOOL
user32.GetWindowDC.argtypes = [wintypes.HWND]
user32.GetWindowDC.restype = wintypes.HDC
user32.IsHungAppWindow.argtypes = [wintypes.HWND]
user32.IsHungAppWindow.restype = wintypes.BOOL


def descendants(pid: int) -> set[int]:
    snapshot = kernel32.CreateToolhelp32Snapshot(2, 0)
    if snapshot == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    processes = {}
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(entry)
        present = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while present:
            processes[int(entry.th32ProcessID)] = int(entry.th32ParentProcessID)
            present = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snapshot)
    if pid not in processes:
        return set()
    found = {pid}
    while True:
        children = {child for child, parent in processes.items() if parent in found}
        if children <= found:
            return found
        found.update(children)


def project_windows(pids: set[int]) -> list[dict]:
    found = []

    @desktop.EnumWindowsProc
    def collect(hwnd, _argument):
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if int(pid.value) not in pids:
            return True
        try:
            info = desktop.window_info(int(hwnd))
            if info["bounds"]["width"] > 0 and info["bounds"]["height"] > 0:
                found.append(info)
        except (OSError, RuntimeError):
            pass  # A closing window is not a successful capture.
        return True

    if not user32.EnumWindows(collect, 0):
        raise ctypes.WinError(ctypes.get_last_error())
    return found


def unsupported(message: str, output: Path, **extra) -> dict:
    return {"success": False, "status": "unsupported", "fresh": False,
            "message": message, "lastImageAvailable": output.is_file(), **extra}


def window_png(window: dict, output: Path) -> dict:
    hwnd = wintypes.HWND(window["windowId"])
    width, height = window["bounds"]["width"], window["bounds"]["height"]
    if window.get("minimized") or user32.IsIconic(hwnd):
        return unsupported("The application is minimized. Its last preview is retained; no fresh frame was captured.", output, window=window)
    if user32.IsHungAppWindow(hwnd):
        return unsupported("The project window is not responding to background rendering.", output, window=window)
    window_dc = user32.GetWindowDC(hwnd)
    memory_dc = bitmap = previous = None
    try:
        if not window_dc:
            raise ctypes.WinError(ctypes.get_last_error())
        memory_dc = gdi32.CreateCompatibleDC(window_dc)
        bitmap = gdi32.CreateCompatibleBitmap(window_dc, width, height)
        if not memory_dc or not bitmap:
            raise ctypes.WinError(ctypes.get_last_error())
        previous = gdi32.SelectObject(memory_dc, bitmap)
        if not previous:
            raise ctypes.WinError(ctypes.get_last_error())
        if not user32.PrintWindow(hwnd, memory_dc, 2):
            return unsupported("This renderer does not provide a background window image. No desktop capture was substituted.", output, window=window)
        gdi32.SelectObject(memory_dc, previous)
        previous = None
        info = desktop.BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(desktop.BITMAPINFOHEADER)
        info.bmiHeader.biWidth, info.bmiHeader.biHeight = width, -height
        info.bmiHeader.biPlanes, info.bmiHeader.biBitCount = 1, 32
        pixels = (ctypes.c_ubyte * (width * height * 4))()
        if gdi32.GetDIBits(memory_dc, bitmap, 0, height, pixels, ctypes.byref(info), 0) != height:
            raise ctypes.WinError(ctypes.get_last_error())
        bgra = bytes(pixels)
        # A blank GPU/protected surface is not evidence of a useful preview.
        if not any(bgra[index] or bgra[index + 1] or bgra[index + 2] for index in range(0, len(bgra), 4)):
            return unsupported("The renderer returned a black/protected image. The previous preview is retained.", output, window=window)
        current = desktop.window_info(window["windowId"])
        for key in ("pid", "processStartedAt", "bounds", "className"):
            if current.get(key) != window.get(key):
                return unsupported("The project window changed during capture. Retry a fresh observation.", output, window=current)
        rgba = bytearray(len(bgra))
        rgba[0::4], rgba[1::4], rgba[2::4] = bgra[2::4], bgra[1::4], bgra[0::4]
        rgba[3::4] = b"\xff" * (width * height)
        row = width * 4
        raw = b"".join(b"\x00" + rgba[offset:offset + row] for offset in range(0, len(rgba), row))
        payload = b"\x89PNG\r\n\x1a\n" + desktop.png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + desktop.png_chunk(b"IDAT", zlib.compress(raw, 3)) + desktop.png_chunk(b"IEND", b"")
        output.parent.mkdir(parents=True, exist_ok=True)
        temporary = output.with_suffix(".png." + uuid.uuid4().hex + ".tmp")
        temporary.write_bytes(payload)
        temporary.replace(output)
        return {"success": True, "status": "captured", "fresh": True, "source": "PrintWindow",
                "window": current, "output": str(output), "width": width, "height": height,
                "bytes": len(payload), "capturedAt": datetime.now(timezone.utc).isoformat()}
    finally:
        if previous and memory_dc:
            gdi32.SelectObject(memory_dc, previous)
        if bitmap:
            gdi32.DeleteObject(bitmap)
        if memory_dc:
            gdi32.DeleteDC(memory_dc)
        if window_dc:
            user32.ReleaseDC(hwnd, window_dc)


def capture(request: dict) -> dict:
    pid, destination = request.get("pid"), request.get("output")
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        raise ValueError("A managed process PID is required.")
    if not isinstance(destination, str) or not Path(destination).is_absolute() or Path(destination).suffix.lower() != ".png":
        raise ValueError("The server must provide an absolute PNG output path.")
    output = Path(destination)
    identity = desktop.process_identity(pid)
    pids = descendants(pid)
    if not pids or identity == (None, None):
        return {"success": False, "status": "not_running", "fresh": False,
                "message": "The managed application process is no longer running.", "lastImageAvailable": output.is_file()}
    windows = project_windows(pids)
    chosen = request.get("windowId")
    if chosen is not None:
        if isinstance(chosen, bool) or not isinstance(chosen, int):
            raise ValueError("windowId must identify one of this managed project's windows.")
        windows = [window for window in windows if window["windowId"] == chosen]
    if len(windows) != 1:
        return {"success": False, "status": "needs_target" if windows else "no_window", "fresh": False,
                "message": "Choose one of the managed project's windows." if windows else "The project has no matching visible window; console programs do not provide a graphical preview.",
                "candidates": windows, "lastImageAvailable": output.is_file()}
    if desktop.process_identity(pid) != identity:
        return unsupported("The managed process identity changed before capture.", output)
    return window_png(windows[0], output)


def main():
    try:
        result = capture(json.load(sys.stdin))
    except (OSError, RuntimeError, ValueError, TypeError) as error:
        result = {"success": False, "status": "unavailable", "fresh": False, "message": str(error)}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
