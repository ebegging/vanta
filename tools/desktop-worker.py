#!/usr/bin/env python3
"""Small local Windows desktop worker used by Vanta's Computer tools.

It accepts one JSON request on stdin and emits one JSON response on stdout.
There is no network access or shell evaluation. The Node server chooses the
action, retains observations and supplies a server-owned screenshot path.
Native application launching uses an executable and literal argument array.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import time
import uuid
import zlib
from urllib.parse import urlsplit


if os.name != "nt":
    raise RuntimeError("Desktop tools are available on Windows only.")


user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

# Coordinates and screenshots must share physical pixels at mixed display DPI.
try:
    user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
    user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except AttributeError:
    user32.SetProcessDPIAware()

HANDLE = ctypes.c_void_p
HGDIOBJ = ctypes.c_void_p
EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

user32.EnumWindows.argtypes = [EnumWindowsProc, wintypes.LPARAM]
user32.EnumWindows.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextLengthW.restype = ctypes.c_int
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.restype = ctypes.c_int
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetWindowRect.restype = wintypes.BOOL
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL
user32.GetForegroundWindow.argtypes = []
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.restype = ctypes.c_int
user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
user32.GetAncestor.restype = wintypes.HWND
user32.WindowFromPoint.argtypes = [wintypes.POINT]
user32.WindowFromPoint.restype = wintypes.HWND
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetForegroundWindow.restype = wintypes.BOOL
user32.BringWindowToTop.argtypes = [wintypes.HWND]
user32.BringWindowToTop.restype = wintypes.BOOL
user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
user32.AttachThreadInput.restype = wintypes.BOOL
user32.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
user32.PeekMessageW.restype = wintypes.BOOL
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int
user32.GetDC.argtypes = [wintypes.HWND]
user32.GetDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.ReleaseDC.restype = ctypes.c_int
user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
user32.SetCursorPos.restype = wintypes.BOOL
user32.mouse_event.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_size_t]
user32.mouse_event.restype = None
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = HANDLE
kernel32.GetProcessTimes.argtypes = [HANDLE, ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME)]
kernel32.GetProcessTimes.restype = wintypes.BOOL
kernel32.CloseHandle.argtypes = [HANDLE]
kernel32.CloseHandle.restype = wintypes.BOOL
kernel32.QueryFullProcessImageNameW.argtypes = [HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
kernel32.GetCurrentThreadId.argtypes = []
kernel32.GetCurrentThreadId.restype = wintypes.DWORD

gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.DeleteDC.restype = wintypes.BOOL
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.SelectObject.argtypes = [wintypes.HDC, HGDIOBJ]
gdi32.SelectObject.restype = HGDIOBJ
gdi32.DeleteObject.argtypes = [HGDIOBJ]
gdi32.DeleteObject.restype = wintypes.BOOL
gdi32.BitBlt.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD]
gdi32.BitBlt.restype = wintypes.BOOL
gdi32.StretchBlt.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD]
gdi32.StretchBlt.restype = wintypes.BOOL
gdi32.SetStretchBltMode.argtypes = [wintypes.HDC, ctypes.c_int]
gdi32.SetStretchBltMode.restype = ctypes.c_int


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class RGBQUAD(ctypes.Structure):
    _fields_ = [("rgbBlue", ctypes.c_byte), ("rgbGreen", ctypes.c_byte), ("rgbRed", ctypes.c_byte), ("rgbReserved", ctypes.c_byte)]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", RGBQUAD * 1)]


gdi32.GetDIBits.argtypes = [wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT, ctypes.c_void_p, ctypes.POINTER(BITMAPINFO), wintypes.UINT]
gdi32.GetDIBits.restype = ctypes.c_int


SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79
SRCCOPY = 0x00CC0020
CAPTUREBLT = 0x40000000
DIB_RGB_COLORS = 0
HALFTONE = 4
SW_RESTORE = 9
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000


class DesktopActionError(RuntimeError):
    def __init__(self, message: str, *, uncertain: bool = False):
        super().__init__(message)
        self.uncertain = uncertain


class DesktopCancelled(DesktopActionError):
    def __init__(self, *, uncertain=False, completed=None):
        super().__init__("Desktop action stopped. Inspect its recorded progress before continuing.", uncertain=uncertain)
        self.cancelled = True
        self.completed = completed or {}


def check_cancel(request: dict, *, uncertain=False, completed=None) -> None:
    marker = request.get("cancelPath")
    if marker is None:
        return
    if not isinstance(marker, str) or not Path(marker).is_absolute():
        raise RuntimeError("cancelPath must be an absolute server-owned marker path.")
    if Path(marker).exists():
        raise DesktopCancelled(uncertain=uncertain, completed=completed)


def integer(value, label: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise RuntimeError(f"{label} must be an integer from {minimum} to {maximum}.")
    return value


def foreground_id() -> int:
    return int(user32.GetForegroundWindow() or 0)


def process_identity(pid: int) -> tuple[str | None, str | None]:
    handle = kernel32.OpenProcess(0x1000, False, pid)
    if not handle:
        return None, None
    try:
        times = [wintypes.FILETIME() for _ in range(4)]
        started = str((times[0].dwHighDateTime << 32) | times[0].dwLowDateTime) if kernel32.GetProcessTimes(handle, *(ctypes.byref(item) for item in times)) else None
        image, length = ctypes.create_unicode_buffer(4096), wintypes.DWORD(4096)
        executable = image.value if kernel32.QueryFullProcessImageNameW(handle, 0, image, ctypes.byref(length)) else None
        return started, executable
    finally:
        kernel32.CloseHandle(handle)


def window_info(window_id: int) -> dict:
    window_id = integer(window_id, "windowId", 1, (1 << (ctypes.sizeof(HANDLE) * 8)) - 1)
    hwnd = wintypes.HWND(window_id)
    if not user32.IsWindow(hwnd) or not user32.IsWindowVisible(hwnd):
        raise RuntimeError("The target window is no longer visible. List windows and take a new snapshot.")
    rect = wintypes.RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        raise ctypes.WinError(ctypes.get_last_error())
    title = ctypes.create_unicode_buffer(601)
    class_name = ctypes.create_unicode_buffer(257)
    user32.GetWindowTextW(hwnd, title, len(title))
    user32.GetClassNameW(hwnd, class_name, len(class_name))
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    started, executable = process_identity(int(pid.value))
    return {"windowId": window_id, "title": title.value[:500], "pid": int(pid.value),
            "processStartedAt": started, "className": class_name.value, "executable": executable,
            "bounds": {"left": rect.left, "top": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top},
            "minimized": bool(user32.IsIconic(hwnd))}


class DesktopContextChanged(RuntimeError):
    """A current observation is required; no input has been sent."""
    status = "needs_context"
    recoverable = True
    completedActions = 0


def without_browser(expected: dict | None) -> dict | None:
    return {key: value for key, value in expected.items() if key != "browser"} if isinstance(expected, dict) else expected


def browser_kind(info: dict) -> str | None:
    executable = str(info.get("executable") or info.get("processPath") or "").replace("\\", "/").rsplit("/", 1)[-1].lower()
    native_class = str(info.get("className") or "")
    if executable in {"chrome.exe", "brave.exe", "msedge.exe"} and native_class.startswith("Chrome_WidgetWin"):
        return "chromium"
    if executable == "firefox.exe" and native_class == "MozillaWindowClass":
        return "firefox"
    return None


def sanitized_browser_url(raw: str) -> dict:
    """Only an actual address-bar value reaches here; never return URL secrets."""
    unavailable = {"isBrowser": True, "urlVerified": False, "source": "uia-address-bar"}
    if not isinstance(raw, str) or not raw or len(raw) > 16384 or any(ord(char) < 32 for char in raw):
        return {**unavailable, "reason": "The browser address bar did not expose a complete HTTP(S) URL."}
    try:
        parsed = urlsplit(raw.strip())
        if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname or parsed.username is not None or parsed.password is not None:
            return {**unavailable, "reason": "The browser address bar did not expose a credential-free absolute HTTP(S) URL."}
        hostname = parsed.hostname.encode("idna").decode("ascii").lower()
        if any(char.isspace() for char in hostname) or "\\" in hostname:
            raise ValueError("Invalid host")
        port = parsed.port
        host = "[" + hostname + "]" if ":" in hostname else hostname
        origin = parsed.scheme.lower() + "://" + host + (":" + str(port) if port is not None and port != (443 if parsed.scheme.lower() == "https" else 80) else "")
        return {"isBrowser": True, "urlVerified": True, "source": "uia-address-bar", "url": origin + (parsed.path or "/"),
                "origin": origin, "hostname": hostname, "pathname": parsed.path or "/", "queryRedacted": bool(parsed.query), "fragmentRedacted": bool(parsed.fragment),
                "pageIdentityHash": hashlib.sha256(raw.encode("utf-8")).hexdigest()}
    except (ValueError, UnicodeError):
        return {**unavailable, "reason": "The browser address bar exposed an invalid HTTP(S) URL."}


def browser_identity(info: dict) -> dict:
    if not browser_kind(info):
        return {"isBrowser": False, "urlVerified": False, "reason": "The window is not a supported browser executable and native window class."}
    try:
        return inspect_controls({"windowId": info["windowId"], "expectedWindow": without_browser(info), "browserOnly": True})["browser"]
    except (OSError, RuntimeError) as error:
        return {"isBrowser": True, "urlVerified": False, "source": "uia-address-bar", "reason": "Browser address-bar inspection was unavailable: " + str(error)[:250]}


def snapshot_browser_context(before: dict, after: dict) -> dict:
    if before.get("urlVerified") is True and after.get("urlVerified") is True:
        if before.get("pageIdentityHash") != after.get("pageIdentityHash"):
            raise DesktopContextChanged("The browser page changed while its screenshot was captured. Observe the current page again. No input was sent.")
        return after
    if before.get("isBrowser") or after.get("isBrowser"):
        return {**{key: value for key, value in after.items() if key != "pageIdentityHash"}, "isBrowser": True, "urlVerified": False,
                "reason": "The browser URL could not be verified consistently before and after this screenshot. Take a fresh observation after navigation completes."}
    return after


def verify_expected(info: dict, expected: dict | None) -> None:
    if expected is None:
        return
    if not isinstance(expected, dict):
        raise RuntimeError("expectedWindow must be the observed window identity.")
    for key in ("windowId", "pid", "processStartedAt", "className"):
        if expected.get(key) is not None and expected[key] != info.get(key):
            raise RuntimeError("The observed window identity changed. List windows and take a new snapshot before acting.")
    if expected.get("bounds") is not None and expected["bounds"] != info["bounds"]:
        raise RuntimeError("The observed window moved or resized. Take a new snapshot before acting.")
    observed_browser = expected.get("browser")
    if isinstance(observed_browser, dict) and observed_browser.get("urlVerified") is True:
        identity = observed_browser.get("pageIdentityHash")
        if not isinstance(identity, str) or len(identity) != 64:
            raise DesktopContextChanged("The observed browser page identity is invalid. Inspect the browser again. No input was sent.")
        current = browser_identity(info)
        if current.get("urlVerified") is not True or current.get("pageIdentityHash") != identity:
            raise DesktopContextChanged("The observed browser page changed or its address could not be verified. Inspect the current browser page before acting. No input was sent.")


def active_target(request: dict) -> dict:
    target = request.get("windowId") or foreground_id()
    if not target:
        raise RuntimeError("No interactive foreground window is available. The desktop may be locked.")
    info = window_info(target)
    verify_expected(info, request.get("expectedWindow"))
    activate_window(target)
    info = window_info(target)
    verify_expected(info, request.get("expectedWindow"))
    if request.get("expectedControl") is not None:
        verify_expected_control(info, request["expectedControl"], request.get("x"), request.get("y"))
    if request.get("expectedFocusedControl") is not None:
        verify_expected_control(info, request["expectedFocusedControl"], require_focused=True)
    return info


def point_in_target(x: int, y: int, info: dict) -> None:
    left, top, width, height = screen_bounds()
    if not (left <= x < left + width and top <= y < top + height):
        raise RuntimeError("The point is outside the active virtual desktop.")
    bounds = info["bounds"]
    if not (bounds["left"] <= x < bounds["left"] + bounds["width"] and bounds["top"] <= y < bounds["top"] + bounds["height"]):
        raise RuntimeError("The point is outside the observed target window. Take a fresh window snapshot.")
    actual = user32.WindowFromPoint(wintypes.POINT(x, y))
    root = user32.GetAncestor(actual, 2) if actual else 0
    if int(root or actual or 0) != info["windowId"]:
        raise RuntimeError("Another window covers that point. Inspect the current window before clicking.")


def screen_bounds() -> tuple[int, int, int, int]:
    left = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    top = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    width = user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)
    height = user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)
    if width < 1 or height < 1:
        raise RuntimeError("Windows did not report an active desktop.")
    return left, top, width, height


def list_windows() -> dict:
    windows: list[dict] = []

    @EnumWindowsProc
    def collect(hwnd, _lparam):
        if len(windows) >= 80:
            return True
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length < 1:
            return True
        title = ctypes.create_unicode_buffer(min(length + 1, 600))
        user32.GetWindowTextW(hwnd, title, len(title))
        label = title.value.strip()
        if not label:
            return True
        rect = wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return True
        width, height = rect.right - rect.left, rect.bottom - rect.top
        if width < 24 or height < 24:
            return True
        try:
            windows.append(window_info(int(hwnd)))
        except (OSError, RuntimeError):
            pass  # A window can close between EnumWindows and inspection.
        return True

    if not user32.EnumWindows(collect, 0):
        error = ctypes.get_last_error()
        if error:
            raise ctypes.WinError(error)
    left, top, width, height = screen_bounds()
    return {"windows": windows, "foregroundWindowId": foreground_id(), "desktop": {"left": left, "top": top, "width": width, "height": height}}


def png_chunk(kind: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)


def capture_png(destination: str, max_width: int = 1280, max_height: int = 720, region: dict | None = None) -> dict:
    desktop_left, desktop_top, desktop_width, desktop_height = screen_bounds()
    desktop = {"left": desktop_left, "top": desktop_top, "width": desktop_width, "height": desktop_height}
    if region is None:
        left, top, source_width, source_height = desktop_left, desktop_top, desktop_width, desktop_height
    else:
        left, top = max(desktop_left, region["left"]), max(desktop_top, region["top"])
        right = min(desktop_left + desktop_width, region["left"] + region["width"])
        bottom = min(desktop_top + desktop_height, region["top"] + region["height"])
        source_width, source_height = right - left, bottom - top
        if source_width < 1 or source_height < 1:
            raise RuntimeError("The selected window is outside the active desktop.")
    scale = min(1.0, max_width / source_width, max_height / source_height)
    width = max(1, int(source_width * scale))
    height = max(1, int(source_height * scale))
    screen_dc = user32.GetDC(0)
    memory_dc = None
    bitmap = None
    previous = None
    try:
        if not screen_dc:
            raise ctypes.WinError(ctypes.get_last_error())
        memory_dc = gdi32.CreateCompatibleDC(screen_dc)
        if not memory_dc:
            raise ctypes.WinError(ctypes.get_last_error())
        bitmap = gdi32.CreateCompatibleBitmap(screen_dc, width, height)
        if not bitmap:
            raise ctypes.WinError(ctypes.get_last_error())
        previous = gdi32.SelectObject(memory_dc, bitmap)
        if not previous:
            raise ctypes.WinError(ctypes.get_last_error())
        if width == source_width and height == source_height:
            copied = gdi32.BitBlt(memory_dc, 0, 0, width, height, screen_dc, left, top, SRCCOPY | CAPTUREBLT)
        else:
            gdi32.SetStretchBltMode(memory_dc, HALFTONE)
            copied = gdi32.StretchBlt(memory_dc, 0, 0, width, height, screen_dc, left, top, source_width, source_height, SRCCOPY | CAPTUREBLT)
        if not copied:
            raise ctypes.WinError(ctypes.get_last_error())
        # GetDIBits requires the bitmap not to be selected into a device context.
        if not gdi32.SelectObject(memory_dc, previous):
            raise ctypes.WinError(ctypes.get_last_error())
        previous = None
        info = BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        info.bmiHeader.biWidth = width
        info.bmiHeader.biHeight = -height
        info.bmiHeader.biPlanes = 1
        info.bmiHeader.biBitCount = 32
        info.bmiHeader.biCompression = 0
        pixels = (ctypes.c_ubyte * (width * height * 4))()
        if gdi32.GetDIBits(memory_dc, bitmap, 0, height, pixels, ctypes.byref(info), DIB_RGB_COLORS) != height:
            raise ctypes.WinError(ctypes.get_last_error())
        bgra = bytes(pixels)
        rgba = bytearray(len(bgra))
        rgba[0::4], rgba[1::4], rgba[2::4] = bgra[2::4], bgra[1::4], bgra[0::4]
        # GDI's reserved byte is commonly zero, not PNG transparency.
        rgba[3::4] = b"\xff" * (width * height)
        row = width * 4
        raw = b"".join(b"\x00" + rgba[offset:offset + row] for offset in range(0, len(rgba), row))
        payload = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + png_chunk(b"IDAT", zlib.compress(raw, 6)) + png_chunk(b"IEND", b"")
        target = Path(destination)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(target.suffix + "." + uuid.uuid4().hex + ".tmp")
        temporary.write_bytes(payload)
        temporary.replace(target)
        return {"width": width, "height": height, "desktop": desktop, "region": {"left": left, "top": top, "width": source_width, "height": source_height}, "bytes": len(payload)}
    finally:
        if previous and memory_dc:
            gdi32.SelectObject(memory_dc, previous)
        if bitmap:
            gdi32.DeleteObject(bitmap)
        if memory_dc:
            gdi32.DeleteDC(memory_dc)
        if screen_dc:
            user32.ReleaseDC(0, screen_dc)


def wait_for_foreground(window_id: int) -> bool:
    # Cross-thread foreground activation is not necessarily observable in the
    # same instruction as SetForegroundWindow's return.
    for _ in range(7):
        if foreground_id() == window_id:
            return True
        time.sleep(0.02)
    return foreground_id() == window_id


def activate_window(window_id: int | None) -> None:
    if window_id is None:
        return
    hwnd = wintypes.HWND(int(window_id))
    if not user32.IsWindow(hwnd):
        raise RuntimeError("The target window is no longer available. List windows and take a new snapshot first.")
    # SW_RESTORE also unmaximizes a normal maximized app; restoring every focus
    # would invalidate the very screenshot coordinates being used for input.
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    if foreground_id() == window_id:
        return  # Preserve the existing focused child edit/control.
    user32.SetForegroundWindow(hwnd)
    if wait_for_foreground(window_id):
        return

    # A background worker has a different input queue from both the browser
    # that initiated the task and the target GUI. Temporarily join those queues
    # for activation, then detach even when activation or verification fails.
    # No keys are injected and no global foreground-lock settings are changed.
    message = wintypes.MSG()
    user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 0)
    current_thread = int(kernel32.GetCurrentThreadId())
    foreground = foreground_id()
    thread_ids = []
    for handle in (foreground, window_id):
        thread_id = int(user32.GetWindowThreadProcessId(wintypes.HWND(handle), None)) if handle else 0
        if thread_id and thread_id != current_thread and thread_id not in thread_ids:
            thread_ids.append(thread_id)
    attached, failures = [], []
    try:
        for thread_id in thread_ids:
            ctypes.set_last_error(0)
            if user32.AttachThreadInput(current_thread, thread_id, True):
                attached.append(thread_id)
            else:
                failures.append(f"input queue {thread_id}: error {ctypes.get_last_error()}")
        if not user32.IsWindow(hwnd):
            raise RuntimeError("The target window closed before activation. List windows again.")
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
        confirmed = wait_for_foreground(window_id)
    finally:
        for thread_id in reversed(attached):
            ctypes.set_last_error(0)
            if not user32.AttachThreadInput(current_thread, thread_id, False):
                failures.append(f"detach input queue {thread_id}: error {ctypes.get_last_error()}")
    if not confirmed or foreground_id() != window_id:
        detail = "; ".join(failures) or "Windows kept another window in the foreground"
        raise RuntimeError("Windows did not allow Vanta to foreground the selected window after verified input-queue activation. " + detail + ". No keyboard or mouse input was sent.")
    if any(failure.startswith("detach ") for failure in failures):
        raise RuntimeError("The target received focus, but the temporary input-queue detach was not confirmed. No keyboard or mouse input was sent. " + "; ".join(failures))


def click(request: dict) -> dict:
    check_cancel(request)
    x, y = request.get("x"), request.get("y")
    if isinstance(x, bool) or isinstance(y, bool) or not isinstance(x, int) or not isinstance(y, int):
        raise RuntimeError("Desktop click requires integer x and y coordinates from a current screenshot.")
    info = active_target(request)
    point_in_target(x, y, info)
    button = request.get("button", "left")
    pairs = {"left": (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP), "right": (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)}
    if button not in pairs:
        raise RuntimeError("Desktop click button must be left or right.")
    count = request.get("count", 1)
    if isinstance(count, bool) or not isinstance(count, int) or count < 1 or count > 2:
        raise RuntimeError("Desktop click count must be 1 or 2.")
    if not user32.SetCursorPos(x, y):
        raise ctypes.WinError(ctypes.get_last_error())
    down, up = pairs[button]
    for index in range(count):
        check_cancel(request, completed={"clicks": index, "requestedClicks": count})
        if foreground_id() != info["windowId"]:
            raise DesktopActionError("Focus changed before the next click. Reinspect the window.", uncertain=index > 0)
        try:
            point_in_target(x, y, info)
        except RuntimeError as error:
            raise DesktopActionError(str(error), uncertain=index > 0) from error
        try:
            send_inputs([mouse_input(down), mouse_input(up)])
        except DesktopActionError as error:
            if error.uncertain:
                try:
                    send_inputs([mouse_input(up)])
                except DesktopActionError:
                    pass
            raise
        check_cancel(request, completed={"clicks": index + 1, "requestedClicks": count})
        time.sleep(0.06)
    return {"x": x, "y": y, "button": button, "count": count, "windowId": info["windowId"], "window": window_info(info["windowId"]), "foregroundWindowId": foreground_id()}


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD), ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", _INPUTUNION)]


user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
user32.SendInput.restype = wintypes.UINT
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004


def mouse_input(flags: int, data: int = 0) -> INPUT:
    union = _INPUTUNION()
    union.mi = MOUSEINPUT(0, 0, data & 0xFFFFFFFF, flags, 0, 0)
    return INPUT(0, union)


def key_input(key: int, flags: int = 0, scan: int = 0) -> INPUT:
    if key in {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5C}:
        flags |= 0x0001  # KEYEVENTF_EXTENDEDKEY, not a numpad navigation key.
    union = _INPUTUNION()
    union.ki = KEYBDINPUT(key, scan, flags, 0, 0)
    return INPUT(1, union)


def send_inputs(items) -> None:
    inputs = (INPUT * len(items))(*items)
    ctypes.set_last_error(0)
    sent = user32.SendInput(len(inputs), inputs, ctypes.sizeof(INPUT))
    if sent != len(inputs):
        error = ctypes.get_last_error()
        raise DesktopActionError(f"Windows accepted {sent} of {len(inputs)} input events (error {error}). Reinspect the target before retrying; a partial action must not be replayed blindly.", uncertain=sent > 0)


def type_text(request: dict) -> dict:
    check_cancel(request)
    text = request.get("text")
    if not isinstance(text, str) or not text or len(text) > 2000:
        raise RuntimeError("Desktop type requires 1-2,000 characters of text.")
    info = active_target(request)
    for offset in range(0, len(text), 64):
        check_cancel(request, completed={"characters": offset, "requestedCharacters": len(text)})
        if foreground_id() != info["windowId"]:
            raise DesktopActionError("Focus changed while typing. Reinspect the window before continuing.", uncertain=offset > 0)
        chunk = text[offset:offset + 64]
        encoded, inputs = chunk.encode("utf-16-le"), []
        for unit_offset in range(0, len(encoded), 2):
            unit = int.from_bytes(encoded[unit_offset:unit_offset + 2], "little")
            inputs.extend((key_input(0, KEYEVENTF_UNICODE, unit), key_input(0, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, unit)))
        try:
            send_inputs(inputs)
        except DesktopActionError as error:
            if error.uncertain:
                try:
                    send_inputs([key_input(0, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, int.from_bytes(encoded[i:i + 2], "little")) for i in range(0, len(encoded), 2)])
                except DesktopActionError:
                    pass
            raise
        check_cancel(request, completed={"characters": offset + len(chunk), "requestedCharacters": len(text)})
    return {"characters": len(text), "windowId": info["windowId"], "window": window_info(info["windowId"]), "foregroundWindowId": foreground_id()}


KEY_NAMES = {"BACKSPACE": 0x08, "BACK": 0x08, "TAB": 0x09, "ENTER": 0x0D, "RETURN": 0x0D,
             "ESC": 0x1B, "ESCAPE": 0x1B, "SPACE": 0x20, "PAGEUP": 0x21, "PRIOR": 0x21,
             "PAGEDOWN": 0x22, "NEXT": 0x22, "END": 0x23, "HOME": 0x24, "LEFT": 0x25,
             "UP": 0x26, "RIGHT": 0x27, "DOWN": 0x28, "INSERT": 0x2D, "DELETE": 0x2E,
             "PRINTSCREEN": 0x2C, "CAPSLOCK": 0x14, "PLUS": 0xBB, "MINUS": 0xBD,
             "PERIOD": 0xBE, "COMMA": 0xBC, "SLASH": 0xBF}
MODIFIERS = {"CTRL": 0x11, "CONTROL": 0x11, "CONTROL_L": 0x11, "CONTROL_R": 0x11,
             "ALT": 0x12, "ALT_L": 0x12, "ALT_R": 0x12, "SHIFT": 0x10, "SHIFT_L": 0x10,
             "SHIFT_R": 0x10, "WIN": 0x5B, "WINDOWS": 0x5B, "SUPER": 0x5B, "META": 0x5B}


def parse_chord(value: str) -> list[int]:
    if not isinstance(value, str) or not value.strip() or len(value) > 100:
        raise RuntimeError("Desktop key needs a named key or chord, such as Control_L+a or Enter.")
    names = [name.strip().upper() for name in value.split("+")]
    if not all(names) or len(names) > 5:
        raise RuntimeError("Invalid key chord. Use PLUS for the plus key.")
    keys, non_modifiers = [], 0
    for name in names:
        if name in MODIFIERS:
            key = MODIFIERS[name]
        else:
            non_modifiers += 1
            if name in KEY_NAMES:
                key = KEY_NAMES[name]
            elif len(name) == 1 and name.isascii() and name.isalnum():
                key = ord(name)
            elif name.startswith("F") and name[1:].isdigit() and 1 <= int(name[1:]) <= 24:
                key = 0x70 + int(name[1:]) - 1
            elif (name.startswith("KP_") or name.startswith("NUMPAD_")) and name.rsplit("_", 1)[-1].isdigit() and 0 <= int(name.rsplit("_", 1)[-1]) <= 9:
                key = 0x60 + int(name.rsplit("_", 1)[-1])
            else:
                raise RuntimeError(f"Unsupported key name: {name}. Use desktop_type for literal text.")
        if key in keys:
            raise RuntimeError("A key chord cannot repeat the same key.")
        keys.append(key)
    if non_modifiers > 1:
        raise RuntimeError("A chord contains modifiers and one regular key.")
    return keys


def press_key(request: dict) -> dict:
    check_cancel(request)
    keys = parse_chord(request.get("key"))
    count = integer(request.get("count", 1), "Key count", 1, 5)
    info = active_target(request)
    for index in range(count):
        check_cancel(request, completed={"keyPresses": index, "requestedKeyPresses": count})
        if foreground_id() != info["windowId"]:
            raise DesktopActionError("Focus changed before the next key press. Reinspect the window.", uncertain=index > 0)
        try:
            send_inputs([key_input(key) for key in keys] + [key_input(key, KEYEVENTF_KEYUP) for key in reversed(keys)])
        except DesktopActionError:
            # Release modifiers if Windows accepted only part of the chord.
            try:
                send_inputs([key_input(key, KEYEVENTF_KEYUP) for key in reversed(keys)])
            except DesktopActionError:
                pass
            raise
        check_cancel(request, completed={"keyPresses": index + 1, "requestedKeyPresses": count})
        if index + 1 < count:
            time.sleep(0.06)
    return {"key": request["key"], "count": count, "windowId": info["windowId"], "foregroundWindowId": foreground_id()}


def scroll(request: dict) -> dict:
    check_cancel(request)
    x = integer(request.get("x"), "Scroll x", -100000, 100000)
    y = integer(request.get("y"), "Scroll y", -100000, 100000)
    dy = integer(request.get("deltaY", 0), "Scroll deltaY", -2400, 2400)
    dx = integer(request.get("deltaX", 0), "Scroll deltaX", -2400, 2400)
    if not dy and not dx:
        raise RuntimeError("Desktop scroll needs a nonzero deltaY or deltaX. Positive deltaY scrolls down.")
    info = active_target(request)
    point_in_target(x, y, info)
    if not user32.SetCursorPos(x, y):
        raise ctypes.WinError(ctypes.get_last_error())
    items = []
    if dy:
        items.append(mouse_input(MOUSEEVENTF_WHEEL, -dy))
    if dx:
        items.append(mouse_input(MOUSEEVENTF_HWHEEL, dx))
    check_cancel(request)
    send_inputs(items)
    check_cancel(request, completed={"scrollEvents": len(items), "deltaY": dy, "deltaX": dx})
    return {"x": x, "y": y, "deltaY": dy, "deltaX": dx, "windowId": info["windowId"], "foregroundWindowId": foreground_id()}


def drag(request: dict) -> dict:
    check_cancel(request)
    x, y = integer(request.get("x"), "Drag x", -100000, 100000), integer(request.get("y"), "Drag y", -100000, 100000)
    to_x, to_y = integer(request.get("toX"), "Drag toX", -100000, 100000), integer(request.get("toY"), "Drag toY", -100000, 100000)
    duration = integer(request.get("durationMs", 400), "Drag durationMs", 100, 2000)
    info = active_target(request)
    point_in_target(x, y, info)
    point_in_target(to_x, to_y, info)
    if not user32.SetCursorPos(x, y):
        raise ctypes.WinError(ctypes.get_last_error())
    pressed = False
    completed = False
    cancellation = None
    try:
        check_cancel(request)
        send_inputs([mouse_input(MOUSEEVENTF_LEFTDOWN)])
        pressed = True
        steps = max(5, min(40, duration // 25))
        for index in range(1, steps + 1):
            check_cancel(request, uncertain=True, completed={"dragStarted": True, "pointerSteps": index - 1, "buttonReleased": False})
            if foreground_id() != info["windowId"]:
                raise DesktopActionError("Focus changed during the drag. The mouse button was released; reinspect before another action.", uncertain=True)
            # A drag can itself move/resize the window; do not compare old bounds
            # mid-gesture. The intended endpoint was validated before button down.
            if not user32.SetCursorPos(round(x + (to_x - x) * index / steps), round(y + (to_y - y) * index / steps)):
                raise DesktopActionError("Windows stopped moving the pointer during drag.", uncertain=True)
            time.sleep(duration / 1000 / steps)
        completed = True
    except DesktopCancelled as error:
        cancellation = error
        raise
    finally:
        if pressed:
            try:
                send_inputs([mouse_input(MOUSEEVENTF_LEFTUP)])
                if cancellation:
                    cancellation.completed["buttonReleased"] = True
            except DesktopActionError as error:
                raise DesktopActionError("The drag button release was not confirmed. Reinspect input state before continuing.", uncertain=True) from error
    check_cancel(request, completed={"dragCompleted": True, "buttonReleased": True})
    return {"x": x, "y": y, "toX": to_x, "toY": to_y, "durationMs": duration, "completed": completed, "windowId": info["windowId"], "foregroundWindowId": foreground_id()}


class DesktopLaunchError(RuntimeError):
    def __init__(self, message, code):
        super().__init__(message)
        self.code = code
        self.status = "needs_context"


def resolve_launch_app(app) -> dict:
    """Resolve an exact executable name, never tokenize or evaluate a command."""
    if not isinstance(app, str) or not app.strip() or len(app) > 1000 or any(ord(char) < 32 for char in app):
        raise DesktopLaunchError("Desktop launch needs one executable path or installed app name. Put arguments in the separate args array.", "DESKTOP_APP_INVALID")
    app = app.strip()
    if app.startswith('"') and app.endswith('"'):
        app = app[1:-1]
    target = Path(app)
    resolution, alias = "absolute_path", None
    if not target.is_absolute():
        simple = re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", app)
        exe_name = re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_. -]*\.exe", app, re.IGNORECASE)
        if not (simple or exe_name) or target.suffix.lower() in (".bat", ".cmd", ".ps1", ".py", ".com", ".lnk"):
            raise DesktopLaunchError("Use one installed app name such as Ollama, an exact .exe basename, or an absolute .exe path. Put flags and values in args; app cannot contain a shell command or relative path.", "DESKTOP_APP_INVALID")
        alias = app if app.lower().endswith(".exe") else app + ".exe"
        resolution = "path_alias" if alias == app else "app_name"
        found = shutil.which(alias)
        if not found:
            raise DesktopLaunchError("The exact executable alias " + alias + " was not found on PATH. Use desktop_windows for an already running app, or inspect its installation folder with local_fs_list and supply the actual absolute .exe path. No application was launched.", "DESKTOP_APP_NOT_FOUND")
        target = Path(found)
    if target.suffix.lower() != ".exe" or not target.is_file():
        raise DesktopLaunchError("The requested native .exe does not exist. Inspect its installation folder with local_fs_list and use the exact executable path. No application was launched.", "DESKTOP_APP_NOT_FOUND")
    return {"requestedApp": app, "executable": str(target.resolve()), "resolvedAlias": alias, "launchResolution": resolution}


def launch_app(request: dict) -> dict:
    check_cancel(request)
    args = request.get("args", [])
    if not isinstance(args, list) or len(args) > 30 or any(not isinstance(arg, str) or len(arg) > 4000 or "\x00" in arg for arg in args):
        raise DesktopLaunchError("Application args must be an array of separate literal strings.", "DESKTOP_APP_ARGS_INVALID")
    resolved = resolve_launch_app(request.get("app"))
    target = resolved["executable"]
    wait_ms = integer(request.get("waitMs", 1500), "Launch waitMs", 0, 3000)
    check_cancel(request)
    process = subprocess.Popen([str(target), *args], shell=False, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    deadline, windows = time.monotonic() + wait_ms / 1000, []
    while True:
        check_cancel(request, completed={"launched": True, "pid": process.pid, "executable": str(target)})
        windows = [window for window in list_windows()["windows"] if window["pid"] == process.pid]
        if windows or process.poll() is not None or time.monotonic() >= deadline:
            break
        time.sleep(0.05)
    code = process.poll()
    failed = code is not None and code != 0
    return {**resolved, "success": not failed, "status": "failed" if failed else "launched", "launched": True, "pid": process.pid, "windows": windows, "exitCode": code, "stillRunning": code is None,
            **({"code": "DESKTOP_LAUNCH_EXIT"} if failed else {}),
            "message": ("The process was created but exited with code " + str(code) + ". Startup failed; no successful app or service state was verified. Inspect the application's diagnostics before retrying.") if failed else "Native process created. Inspect its returned window or list windows to verify the application state."}


class GUID(ctypes.Structure):
    _fields_ = [("data1", wintypes.DWORD), ("data2", wintypes.WORD), ("data3", wintypes.WORD), ("data4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, value):
        return cls.from_buffer_copy(uuid.UUID(value).bytes_le)


def com_method(pointer, index, result_type, *argument_types):
    table = ctypes.cast(pointer, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    return ctypes.WINFUNCTYPE(result_type, ctypes.c_void_p, *argument_types)(table[index])


def com_result(value):
    if value < 0:
        raise RuntimeError(f"Windows UI Automation returned HRESULT 0x{value & 0xffffffff:08x}.")


def read_control(element, scalar, text, runtime_id, rectangle):
    """Read only visible control metadata, never Value or Text patterns."""
    if scalar(element, 35) or scalar(element, 38) or not scalar(element, 33):
        return None
    rect = rectangle(element)
    if rect.right <= rect.left or rect.bottom <= rect.top:
        return None
    control_type = scalar(element, 21, ctypes.c_int)
    roles = {50000: "button", 50002: "checkbox", 50003: "combobox", 50004: "edit", 50005: "link", 50006: "image", 50007: "listitem", 50008: "list", 50009: "menu", 50010: "menubar", 50011: "menuitem", 50012: "progressbar", 50013: "radio", 50014: "scrollbar", 50015: "slider", 50018: "tab", 50019: "tabitem", 50020: "text", 50021: "toolbar", 50022: "tooltip", 50023: "tree", 50024: "treeitem", 50026: "group", 50028: "grid", 50029: "dataitem", 50030: "document", 50031: "splitbutton", 50032: "window", 50033: "pane", 50034: "header", 50036: "table", 50037: "titlebar", 50038: "separator"}
    identity = runtime_id(element)
    return {"name": text(element, 23), "controlType": control_type, "role": roles.get(control_type, "control"), "automationId": text(element, 29),
            "bounds": {"left": rect.left, "top": rect.top, "width": rect.right - rect.left, "height": rect.bottom - rect.top},
            "enabled": bool(scalar(element, 28)), "focused": bool(scalar(element, 26)), "runtimeId": identity,
            "controlId": "uia-" + hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode("utf-8")).hexdigest()[:24],
            "isPassword": False, "isOffscreen": False}


def address_bar_candidate(control: dict | None, info: dict, in_toolbar: bool) -> bool:
    if not control or not in_toolbar or control.get("controlType") != 50004 or not control.get("enabled") or control.get("isPassword"):
        return False
    name = str(control.get("name") or "").strip().lower()
    automation_id = str(control.get("automationId") or "").strip().lower()
    names = {"address and search bar", "address bar", "search or enter address", "search or enter web address", "search with google or enter address", "search with duckduckgo or enter address"}
    if name not in names and automation_id not in {"addresseditbox", "urlbar-input", "urlbar", "urlbar-edit"}:
        return False
    bounds, window = control.get("bounds") or {}, info["bounds"]
    return (bounds.get("width", 0) >= 100 and 0 < bounds.get("height", 0) <= 100
            and window["left"] <= bounds.get("left", -100000) and bounds.get("left", 0) + bounds.get("width", 0) <= window["left"] + window["width"]
            and window["top"] <= bounds.get("top", -100000) < window["top"] + min(320, window["height"] * .4))


def verified_address_value(candidates: list[dict], read_value, *, complete: bool) -> dict:
    unavailable = {"isBrowser": True, "urlVerified": False, "source": "uia-address-bar", "addressBarValueRead": False}
    if not complete or len(candidates) != 1:
        return {**unavailable, "reason": "Native browser address bar was not uniquely identified in a complete bounded inspection."}
    candidate = candidates[0]
    if candidate["control"].get("focused"):
        return {**unavailable, "reason": "The browser address bar is focused and may contain uncommitted navigation text. Observe the displayed page after navigation completes."}
    try:
        return {**sanitized_browser_url(read_value(candidate["element"])), "addressBarValueRead": True}
    except (OSError, RuntimeError):
        return {**unavailable, "reason": "The uniquely identified browser address bar did not expose its current URL."}


def verify_expected_control(info: dict, expected: dict, x=None, y=None, *, require_focused=False) -> None:
    if not isinstance(expected, dict):
        raise DesktopContextChanged("The observed control identity is invalid. Inspect the current browser again. No input was sent.")
    runtime_id = expected.get("runtimeId")
    exact_runtime = isinstance(runtime_id, list) and 0 < len(runtime_id) <= 32 and all(isinstance(part, int) and not isinstance(part, bool) for part in runtime_id)
    automation_id = expected.get("automationId")
    if not exact_runtime and not (isinstance(automation_id, str) and automation_id and expected.get("name") and expected.get("role")):
        raise DesktopContextChanged("The observed control has no stable native identity. Take a fresh snapshot and choose a current control. No input was sent.")
    inspection = inspect_controls({"windowId": info["windowId"], "expectedWindow": without_browser(info), "maxControls": 200, "includeBrowser": False})
    matches = [control for control in inspection.get("controls", []) if control.get("runtimeId") == runtime_id] if exact_runtime else [control for control in inspection.get("controls", []) if control.get("automationId") == automation_id and control.get("name") == expected["name"] and control.get("role") == expected["role"]]
    if len(matches) != 1 or not exact_runtime and (inspection.get("truncated") or inspection.get("inspectionErrors")):
        raise DesktopContextChanged("The observed control disappeared or is ambiguous. Inspect the current page before acting. No input was sent.")
    current = matches[0]
    if any(expected.get(key) is not None and expected[key] != current.get(key) for key in ("bounds", "role", "name", "automationId")) or not current.get("enabled") or current.get("isPassword") or current.get("isOffscreen"):
        raise DesktopContextChanged("The observed control changed, moved or is unavailable. Inspect the current page before acting. No input was sent.")
    if require_focused and (current.get("focused") is not True or current.get("role") not in {"edit", "textbox", "combobox"}):
        raise DesktopContextChanged("The observed editable field is no longer focused. Click the intended current field and inspect it before typing. No input was sent.")
    if x is not None or y is not None:
        bounds = current["bounds"]
        if any(isinstance(point, bool) or not isinstance(point, int) for point in (x, y)) or not (bounds["left"] <= x < bounds["left"] + bounds["width"] and bounds["top"] <= y < bounds["top"] + bounds["height"]):
            raise DesktopContextChanged("The click point is outside the current observed control. Inspect it again. No input was sent.")


def inspect_controls(request: dict) -> dict:
    info = window_info(request.get("windowId") or foreground_id())
    # Read-only observations refresh page identity; only input binds the old URL.
    verify_expected(info, without_browser(request.get("expectedWindow")))
    limit = integer(request.get("maxControls", 120), "maxControls", 1, 200)
    # These DLLs expose both HRESULT and non-HRESULT functions. OleDLL's implicit
    # HRESULT checking misreads void SysFreeString return registers as errors.
    ole32 = ctypes.WinDLL("ole32")
    oleaut32 = ctypes.WinDLL("oleaut32")
    ole32.CoInitializeEx.argtypes, ole32.CoInitializeEx.restype = [ctypes.c_void_p, wintypes.DWORD], ctypes.c_long
    ole32.CoCreateInstance.argtypes = [ctypes.POINTER(GUID), ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    ole32.CoCreateInstance.restype = ctypes.c_long
    ole32.CoUninitialize.argtypes = []
    ole32.CoUninitialize.restype = None
    oleaut32.SysFreeString.argtypes = [ctypes.c_void_p]
    oleaut32.SysFreeString.restype = None
    oleaut32.SysStringLen.argtypes, oleaut32.SysStringLen.restype = [ctypes.c_void_p], wintypes.UINT
    oleaut32.SafeArrayGetDim.argtypes, oleaut32.SafeArrayGetDim.restype = [ctypes.c_void_p], wintypes.UINT
    oleaut32.SafeArrayGetLBound.argtypes = [ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_long)]
    oleaut32.SafeArrayGetLBound.restype = ctypes.c_long
    oleaut32.SafeArrayGetUBound.argtypes = [ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_long)]
    oleaut32.SafeArrayGetUBound.restype = ctypes.c_long
    oleaut32.SafeArrayGetElement.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_long), ctypes.c_void_p]
    oleaut32.SafeArrayGetElement.restype = ctypes.c_long
    oleaut32.SafeArrayDestroy.argtypes = [ctypes.c_void_p]
    oleaut32.SafeArrayDestroy.restype = ctypes.c_long
    initialized = ole32.CoInitializeEx(None, 0)
    com_result(initialized)
    pointers = []
    def release(pointer):
        if pointer:
            com_method(pointer, 2, wintypes.ULONG)(pointer)
    def scalar(element, slot, scalar_type=wintypes.BOOL):
        value = scalar_type()
        com_result(com_method(element, slot, ctypes.c_long, ctypes.POINTER(scalar_type))(element, ctypes.byref(value)))
        return value.value
    def text(element, slot):
        value = ctypes.c_void_p()
        com_result(com_method(element, slot, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(element, ctypes.byref(value)))
        try:
            return ctypes.wstring_at(value, min(500, oleaut32.SysStringLen(value))) if value else ""
        finally:
            if value:
                oleaut32.SysFreeString(value)
    def runtime_id(element):
        array = ctypes.c_void_p()
        com_result(com_method(element, 4, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(element, ctypes.byref(array)))
        try:
            if not array or oleaut32.SafeArrayGetDim(array) != 1:
                return []
            lower, upper = ctypes.c_long(), ctypes.c_long()
            com_result(oleaut32.SafeArrayGetLBound(array, 1, ctypes.byref(lower)))
            com_result(oleaut32.SafeArrayGetUBound(array, 1, ctypes.byref(upper)))
            result = []
            for index in range(lower.value, min(upper.value + 1, lower.value + 32)):
                current, value = ctypes.c_long(index), ctypes.c_long()
                com_result(oleaut32.SafeArrayGetElement(array, ctypes.byref(current), ctypes.byref(value)))
                result.append(value.value)
            return result
        finally:
            if array:
                oleaut32.SafeArrayDestroy(array)
    def rectangle(element):
        rect = wintypes.RECT()
        com_result(com_method(element, 43, ctypes.c_long, ctypes.POINTER(wintypes.RECT))(element, ctypes.byref(rect)))
        return rect
    def current_address_value(element):
        # The only Value-pattern read in this worker. It is called after a unique
        # non-password native browser toolbar edit has been established.
        pattern, value = ctypes.c_void_p(), ctypes.c_void_p()
        iid = GUID.parse("a94cd8b1-0844-4cd6-9d2d-640537ab39e9")
        try:
            com_result(com_method(element, 14, ctypes.c_long, ctypes.c_int, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p))(element, 10002, ctypes.byref(iid), ctypes.byref(pattern)))
            if not pattern:
                raise RuntimeError("Address-bar value pattern is unavailable.")
            com_result(com_method(pattern, 4, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(pattern, ctypes.byref(value)))
            size = oleaut32.SysStringLen(value) if value else 0
            if not 0 < size <= 16384:
                raise RuntimeError("Address-bar URL is missing or exceeds the limit.")
            return ctypes.wstring_at(value, size)
        finally:
            if value:
                oleaut32.SysFreeString(value)
            release(pattern)
    def native_browser_context(client, root):
        if not browser_kind(info):
            return {"isBrowser": False, "urlVerified": False, "reason": "The window is not a supported browser executable and native window class."}
        walker = ctypes.c_void_p()
        candidates, stack = [], []
        complete, inspected = True, 0
        deadline = time.monotonic() + 2.0
        try:
            # Raw view reaches native chrome; Document subtrees are never read.
            # A webpage edit named "Address bar" cannot qualify as browser UI.
            com_result(com_method(client, 16, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(client, ctypes.byref(walker)))
            if not walker:
                raise RuntimeError("Native browser UI walker is unavailable.")
            com_method(root, 1, wintypes.ULONG)(root)
            stack.append((root, False, True))
            while stack:
                if inspected >= 800 or time.monotonic() >= deadline:
                    complete = False
                    break
                element, in_toolbar, is_root = stack.pop()
                try:
                    inspected += 1
                    if not is_root:
                        sibling = ctypes.c_void_p()
                        com_result(com_method(walker, 6, ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(walker, element, ctypes.byref(sibling)))
                        if sibling:
                            stack.append((sibling, in_toolbar, False))
                    kind = scalar(element, 21, ctypes.c_int)
                    if kind == 50030:  # Never enter document or page field trees.
                        continue
                    control = read_control(element, scalar, text, runtime_id, rectangle)
                    if address_bar_candidate(control, info, in_toolbar):
                        com_method(element, 1, wintypes.ULONG)(element)
                        candidates.append({"element": element, "control": control})
                    child = ctypes.c_void_p()
                    com_result(com_method(walker, 4, ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(walker, element, ctypes.byref(child)))
                    if child:
                        stack.append((child, in_toolbar or kind == 50021, False))
                finally:
                    release(element)
            return verified_address_value(candidates, current_address_value, complete=complete)
        except (OSError, RuntimeError):
            return {"isBrowser": True, "urlVerified": False, "source": "uia-address-bar", "addressBarValueRead": False,
                    "reason": "The native browser address bar could not be uniquely inspected. No page field values were read."}
        finally:
            for element, _toolbar, _root in stack:
                release(element)
            for candidate in candidates:
                release(candidate["element"])
            release(walker)
    try:
        client = ctypes.c_void_p()
        clsid, iid = GUID.parse("e22ad333-b25f-460c-83d0-0581107395c9"), GUID.parse("34723aff-0c9d-49d0-9896-7ab52df8cd8a")
        com_result(ole32.CoCreateInstance(ctypes.byref(clsid), None, 1, ctypes.byref(iid), ctypes.byref(client)))
        pointers.append(client)
        # Public IUIAutomation2 timeouts keep a non-responsive app bounded.
        com_result(com_method(client, 61, ctypes.c_long, wintypes.DWORD)(client, 1000))
        com_result(com_method(client, 63, ctypes.c_long, wintypes.DWORD)(client, 1000))
        root, condition, found = ctypes.c_void_p(), ctypes.c_void_p(), ctypes.c_void_p()
        com_result(com_method(client, 6, ctypes.c_long, wintypes.HWND, ctypes.POINTER(ctypes.c_void_p))(client, wintypes.HWND(info["windowId"]), ctypes.byref(root)))
        pointers.append(root)
        browser = native_browser_context(client, root) if request.get("includeBrowser") is not False else None
        if request.get("browserOnly"):
            verify_expected(window_info(info["windowId"]), without_browser(info))
            return {"window": {**info, "browser": browser}, "browser": browser, "controls": [], "provider": "Windows UI Automation",
                    "status": "completed", "truncated": False, "valuesRead": False, "addressBarValueRead": browser.get("addressBarValueRead") is True}
        com_result(com_method(client, 21, ctypes.c_long, ctypes.POINTER(ctypes.c_void_p))(client, ctypes.byref(condition)))
        pointers.append(condition)
        com_result(com_method(root, 6, ctypes.c_long, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(root, 4, condition, ctypes.byref(found)))
        pointers.append(found)
        length = scalar(found, 3, ctypes.c_int)
        deadline, controls, inspected, failures, errors = time.monotonic() + 3.0, [], 0, 0, []
        for index in range(min(length, 2000)):
            if len(controls) >= limit or time.monotonic() > deadline:
                break
            element = ctypes.c_void_p()
            try:
                com_result(com_method(found, 4, ctypes.c_long, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p))(found, index, ctypes.byref(element)))
                inspected += 1
                control = read_control(element, scalar, text, runtime_id, rectangle)
                if control is not None:
                    controls.append(control)
            except (OSError, RuntimeError) as error:
                failures += 1
                if len(errors) < 5:
                    errors.append(str(error)[:300])
            finally:
                release(element)
        verify_expected(window_info(info["windowId"]), info)
        return {"window": {**info, **({"browser": browser} if browser is not None else {})}, "controls": controls, "provider": "Windows UI Automation", "status": "incomplete" if failures else "completed", "truncated": inspected < length, "inspectionErrors": failures, "errors": errors, "valuesRead": False,
                **({"browser": browser, "addressBarValueRead": browser.get("addressBarValueRead") is True} if browser is not None else {})}
    finally:
        for pointer in reversed(pointers):
            release(pointer)
        ole32.CoUninitialize()


def main() -> None:
    request = json.loads(sys.stdin.read())
    if not isinstance(request, dict):
        raise RuntimeError("Desktop request must be a JSON object.")
    action = request.get("action")
    if action == "capabilities":
        expected_size = 40 if ctypes.sizeof(HANDLE) == 8 else 28
        if ctypes.sizeof(INPUT) != expected_size:
            raise RuntimeError("The native Windows input ABI could not be verified.")
        result = {"platform": "win32", "available": bool(foreground_id()), "inputAbiBytes": ctypes.sizeof(INPUT), "features": ["windows", "snapshot", "inspect", "focus", "launch", "click", "type", "key", "scroll", "drag", "browserIdentity", "controlIdentity"]}
    elif action == "windows":
        result = list_windows()
    elif action == "snapshot":
        output = request.get("output")
        if not isinstance(output, str) or not output.lower().endswith(".png"):
            raise RuntimeError("Desktop snapshot requires a server-owned PNG output path.")
        max_width = integer(request.get("maxWidth", 1280), "Snapshot maxWidth", 256, 2560)
        max_height = integer(request.get("maxHeight", 720), "Snapshot maxHeight", 144, 1440)
        observing = {**{key: value for key, value in request.items() if key not in {"expectedControl", "expectedFocusedControl"}}, "expectedWindow": without_browser(request.get("expectedWindow"))}
        info = active_target(observing) if request.get("windowId") is not None else None
        browser_before = browser_identity(info) if info else None
        result = capture_png(output, max_width, max_height, info["bounds"] if info else None)
        result["foregroundWindowId"] = foreground_id()
        if info:
            current = window_info(info["windowId"])
            verify_expected(current, without_browser(info))
            browser = snapshot_browser_context(browser_before, browser_identity(current))
            result["window"] = {**current, "browser": browser}
            result["browser"] = browser
    elif action == "click":
        result = click(request)
    elif action == "type":
        result = type_text(request)
    elif action == "focus":
        info = active_target(request)
        result = {"window": info, "foregroundWindowId": foreground_id()}
    elif action == "key":
        result = press_key(request)
    elif action == "scroll":
        result = scroll(request)
    elif action == "drag":
        result = drag(request)
    elif action == "launch":
        result = launch_app(request)
    elif action == "inspect":
        result = inspect_controls(request)
    else:
        raise RuntimeError("Unknown desktop action.")
    sys.stdout.write(json.dumps({"ok": True, "result": result}, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        result = {"ok": False, "error": str(error)[:1000]}
        if isinstance(error, DesktopLaunchError):
            result["code"] = error.code
        if getattr(error, "status", None) == "needs_context":
            result.update(status="needs_context", recoverable=True, completedActions=0)
        if getattr(error, "uncertain", False):
            result["uncertain"] = True
        if getattr(error, "cancelled", False):
            result.update(cancelled=True, completed=error.completed)
        sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
        sys.exit(1)
