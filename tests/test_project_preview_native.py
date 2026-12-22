"""Project-only native preview tests. No user windows or input are used."""
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

if os.name == "nt":
    spec = importlib.util.spec_from_file_location("project_preview", Path(__file__).parents[1] / "tools/project-preview-native.py")
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
else:
    worker = None

WINDOW = {"windowId": 42, "pid": 123, "processStartedAt": "fixture", "className": "Fixture",
          "bounds": {"left": 0, "top": 0, "width": 8, "height": 6}, "minimized": False}


@unittest.skipUnless(worker, "Windows native preview only")
class PreviewTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix="vanta-preview-tests-")
        self.addCleanup(self.folder.cleanup)
        self.output = Path(self.folder.name) / "frame.png"

    def request(self, **extra):
        return {"pid": 123, "output": str(self.output), **extra}

    def test_invalid_pid_and_output_are_rejected_before_capture(self):
        for request in [self.request(pid=True), self.request(pid=-1), self.request(output="relative.png")]:
            with self.assertRaises(ValueError):
                worker.capture(request)

    def test_missing_managed_process_preserves_previous_frame(self):
        self.output.write_bytes(b"previous-project-image")
        with patch.object(worker.desktop, "process_identity", return_value=(None, None)), patch.object(worker, "descendants", return_value=set()), patch.object(worker, "window_png") as capture:
            result = worker.capture(self.request())
        self.assertEqual(result["status"], "not_running")
        self.assertFalse(result["fresh"])
        self.assertTrue(result["lastImageAvailable"])
        capture.assert_not_called()
        self.assertEqual(self.output.read_bytes(), b"previous-project-image")

    def test_multiple_owned_windows_require_a_target_without_capturing(self):
        with patch.object(worker.desktop, "process_identity", return_value=("fixture.exe", "123")), patch.object(worker, "descendants", return_value={123, 456}), patch.object(worker, "project_windows", return_value=[WINDOW, {**WINDOW, "windowId": 43}]), patch.object(worker, "window_png") as capture:
            result = worker.capture(self.request())
        self.assertEqual(result["status"], "needs_target")
        self.assertEqual(len(result["candidates"]), 2)
        capture.assert_not_called()

    def test_foreign_window_is_not_a_capture_target(self):
        with patch.object(worker.desktop, "process_identity", return_value=("fixture.exe", "123")), patch.object(worker, "descendants", return_value={123}), patch.object(worker, "project_windows", return_value=[WINDOW]), patch.object(worker, "window_png") as capture:
            result = worker.capture(self.request(windowId=999))
        self.assertEqual(result["status"], "no_window")
        capture.assert_not_called()

    def test_pid_identity_change_prevents_capture(self):
        with patch.object(worker.desktop, "process_identity", side_effect=[("fixture.exe", "123"), ("other.exe", "456")]), patch.object(worker, "descendants", return_value={123}), patch.object(worker, "project_windows", return_value=[WINDOW]), patch.object(worker, "window_png") as capture:
            result = worker.capture(self.request())
        self.assertEqual(result["status"], "unsupported")
        self.assertFalse(result["fresh"])
        capture.assert_not_called()

    def test_minimized_window_is_not_restored_or_captured(self):
        self.output.write_bytes(b"old")
        with patch.object(worker.user32, "PrintWindow") as capture, patch.object(worker.user32, "ShowWindow") as restore:
            result = worker.window_png({**WINDOW, "minimized": True}, self.output)
        self.assertEqual(result["status"], "unsupported")
        capture.assert_not_called()
        restore.assert_not_called()
        self.assertEqual(self.output.read_bytes(), b"old")

    def test_unsupported_renderer_never_uses_desktop_pixels(self):
        self.output.write_bytes(b"old")
        with patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "IsHungAppWindow", return_value=False), patch.object(worker.user32, "GetWindowDC", return_value=10), patch.object(worker.user32, "PrintWindow", return_value=False), patch.object(worker.user32, "ReleaseDC"), patch.object(worker.gdi32, "CreateCompatibleDC", return_value=11), patch.object(worker.gdi32, "CreateCompatibleBitmap", return_value=12), patch.object(worker.gdi32, "SelectObject", return_value=13), patch.object(worker.gdi32, "DeleteObject"), patch.object(worker.gdi32, "DeleteDC"), patch.object(worker.gdi32, "BitBlt") as screen_copy, patch.object(worker.desktop, "capture_png") as desktop_capture:
            result = worker.window_png(WINDOW, self.output)
        self.assertFalse(result["fresh"])
        self.assertEqual(result["status"], "unsupported")
        screen_copy.assert_not_called()
        desktop_capture.assert_not_called()
        self.assertEqual(self.output.read_bytes(), b"old")

    def test_black_renderer_does_not_replace_previous_image(self):
        self.output.write_bytes(b"old")
        with patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "IsHungAppWindow", return_value=False), patch.object(worker.user32, "GetWindowDC", return_value=10), patch.object(worker.user32, "PrintWindow", return_value=True), patch.object(worker.user32, "ReleaseDC"), patch.object(worker.gdi32, "CreateCompatibleDC", return_value=11), patch.object(worker.gdi32, "CreateCompatibleBitmap", return_value=12), patch.object(worker.gdi32, "SelectObject", return_value=13), patch.object(worker.gdi32, "DeleteObject"), patch.object(worker.gdi32, "DeleteDC"), patch.object(worker.gdi32, "GetDIBits", return_value=6):
            result = worker.window_png(WINDOW, self.output)
        self.assertFalse(result["fresh"])
        self.assertEqual(result["status"], "unsupported")
        self.assertEqual(self.output.read_bytes(), b"old")

    def test_real_offscreen_project_window_capture_preserves_foreground(self):
        fixture = subprocess.Popen([sys.executable, "-I", "-c", FIXTURE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: fixture.kill() if fixture.poll() is None else None)
        ready = json.loads(fixture.stdout.readline())
        self.assertEqual(ready["pid"], fixture.pid)
        foreground = worker.desktop.foreground_id()
        result = worker.capture({"pid": fixture.pid, "output": str(self.output)})
        self.assertTrue(result["success"], result)
        self.assertEqual(result["window"]["pid"], fixture.pid)
        self.assertEqual(result["source"], "PrintWindow")
        self.assertTrue(result["fresh"])
        self.assertEqual(worker.desktop.foreground_id(), foreground)
        pixels = self.output.read_bytes()
        self.assertEqual(pixels[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack(">II", pixels[16:24]), (result["width"], result["height"]))
        fixture.stdin.close()
        fixture.wait(timeout=5)
        self.assertEqual(fixture.returncode, 0, fixture.stderr.read())


FIXTURE = r'''
import ctypes,json,os,sys,threading
from ctypes import wintypes
u=ctypes.WinDLL('user32',use_last_error=True);g=ctypes.WinDLL('gdi32',use_last_error=True);k=ctypes.WinDLL('kernel32')
PROC=ctypes.WINFUNCTYPE(ctypes.c_ssize_t,wintypes.HWND,wintypes.UINT,wintypes.WPARAM,wintypes.LPARAM)
u.DefWindowProcW.argtypes=[wintypes.HWND,wintypes.UINT,wintypes.WPARAM,wintypes.LPARAM];u.DefWindowProcW.restype=ctypes.c_ssize_t
u.FillRect.argtypes=[wintypes.HDC,ctypes.POINTER(wintypes.RECT),wintypes.HBRUSH]
u.DrawTextW.argtypes=[wintypes.HDC,wintypes.LPCWSTR,ctypes.c_int,ctypes.POINTER(wintypes.RECT),wintypes.UINT]
g.CreateSolidBrush.argtypes=[wintypes.DWORD];g.CreateSolidBrush.restype=wintypes.HBRUSH
g.DeleteObject.argtypes=[ctypes.c_void_p]
g.SetTextColor.argtypes=[wintypes.HDC,wintypes.DWORD];g.SetBkMode.argtypes=[wintypes.HDC,ctypes.c_int]
@PROC
def procedure(hwnd,msg,wp,lp):
 if msg in (0x317,0x318):
  rect=wintypes.RECT(0,0,320,180);brush=g.CreateSolidBrush(0x00d0a040);u.FillRect(wp,ctypes.byref(rect),brush);g.DeleteObject(brush)
  g.SetTextColor(wp,0x000000);g.SetBkMode(wp,1);u.DrawTextW(wp,'Vanta project preview fixture',-1,ctypes.byref(rect),0)
  return 1
 return u.DefWindowProcW(hwnd,msg,wp,lp)
class WNDCLASS(ctypes.Structure):
 _fields_=[('style',wintypes.UINT),('lpfnWndProc',PROC),('cbClsExtra',ctypes.c_int),('cbWndExtra',ctypes.c_int),('hInstance',wintypes.HINSTANCE),('hIcon',wintypes.HICON),('hCursor',wintypes.HANDLE),('hbrBackground',wintypes.HBRUSH),('lpszMenuName',wintypes.LPCWSTR),('lpszClassName',wintypes.LPCWSTR)]
k.GetModuleHandleW.argtypes=[wintypes.LPCWSTR];k.GetModuleHandleW.restype=wintypes.HMODULE
u.RegisterClassW.argtypes=[ctypes.POINTER(WNDCLASS)];u.RegisterClassW.restype=wintypes.ATOM
u.CreateWindowExW.argtypes=[wintypes.DWORD,wintypes.LPCWSTR,wintypes.LPCWSTR,wintypes.DWORD,ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_int,wintypes.HWND,wintypes.HMENU,wintypes.HINSTANCE,ctypes.c_void_p];u.CreateWindowExW.restype=wintypes.HWND
u.ShowWindow.argtypes=[wintypes.HWND,ctypes.c_int];u.PeekMessageW.argtypes=[ctypes.POINTER(wintypes.MSG),wintypes.HWND,wintypes.UINT,wintypes.UINT,wintypes.UINT]
u.TranslateMessage.argtypes=[ctypes.POINTER(wintypes.MSG)];u.DispatchMessageW.argtypes=[ctypes.POINTER(wintypes.MSG)]
instance=k.GetModuleHandleW(None);name='VantaOffscreenPreview'+str(os.getpid());definition=WNDCLASS();definition.lpfnWndProc=procedure;definition.hInstance=instance;definition.lpszClassName=name
assert u.RegisterClassW(ctypes.byref(definition))
hwnd=u.CreateWindowExW(0x08000000,name,'Vanta owned preview fixture',0x00cf0000,-30000,-30000,320,180,None,None,instance,None);assert hwnd
u.ShowWindow(hwnd,4)
done=threading.Event()
threading.Thread(target=lambda:(sys.stdin.read(),done.set()),daemon=True).start()
print(json.dumps({'pid':os.getpid(),'windowId':int(hwnd)}),flush=True)
message=wintypes.MSG()
while not done.wait(.01):
 while u.PeekMessageW(ctypes.byref(message),None,0,0,1):
  u.TranslateMessage(ctypes.byref(message));u.DispatchMessageW(ctypes.byref(message))
'''


if __name__ == "__main__":
    unittest.main()
