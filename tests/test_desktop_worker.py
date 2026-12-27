"""Native desktop regression checks. Every input API is mocked: no user UI input."""
import ctypes
from ctypes import wintypes
import importlib.util
import io
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import zlib

if os.name == "nt":
    spec = importlib.util.spec_from_file_location("vanta_desktop_worker", Path(__file__).parents[1] / "tools" / "desktop-worker.py")
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
else:
    worker = None

INFO = {"windowId": 42, "pid": 123, "processStartedAt": "132999999999999999", "className": "FixtureWindow",
        "title": "Vanta unit fixture", "minimized": False, "bounds": {"left": -100, "top": 20, "width": 400, "height": 300}}
BROWSER = {**INFO, "className": "Chrome_WidgetWin_1", "executable": "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe"}
ADDRESS = {"controlType": 50004, "role": "edit", "name": "Address and search bar", "automationId": "addressEditBox", "runtimeId": [42, 7], "enabled": True,
           "focused": False, "isPassword": False, "isOffscreen": False, "bounds": {"left": -50, "top": 60, "width": 250, "height": 30}}


def mocked_browser_inspection(*, focused=False, duplicate=False, old_page=None):
    """A synthetic COM tree: native toolbar + webpage spoof. No UIA/user UI."""
    metadata = {200: {"controlType": 50032}, 600: {"controlType": 50021}, 700: {**ADDRESS, "focused": focused},
                701: {**ADDRESS, "runtimeId": [42, 8]}, 800: {"controlType": 50030}, 900: {"controlType": 50021}, 1000: {**ADDRESS, "runtimeId": [99, 9]}}
    children = {200: 600, 600: 700, 800: 900, 900: 1000}
    siblings = {600: 800, **({700: 701} if duplicate else {})}
    url = "https://dcc.godaddy.com/control/portfolio/domain/example.com/settings?credential=private-token#private-fragment"
    value = ctypes.create_unicode_buffer(url)
    calls, value_reads = [], []
    ole32, oleaut32 = Mock(), Mock()
    ole32.CoInitializeEx.return_value = 0
    def pointer_out(argument, number):
        ctypes.cast(argument, ctypes.POINTER(ctypes.c_void_p))[0] = number
    ole32.CoCreateInstance.side_effect = lambda *_args: pointer_out(_args[-1], 100) or 0
    oleaut32.SysStringLen.return_value = len(url)
    def method(pointer, slot, *_signature):
        number = pointer.value if isinstance(pointer, ctypes.c_void_p) else pointer
        def invoke(*args):
            calls.append((number, slot))
            if slot in (1, 2):return 1
            if number == 100 and slot in (61, 63):return 0
            if number == 100 and slot == 6:pointer_out(args[-1], 200);return 0
            if number == 100 and slot == 16:pointer_out(args[-1], 300);return 0
            if number == 300 and slot in (4, 6):
                target = args[1].value if isinstance(args[1], ctypes.c_void_p) else args[1]
                pointer_out(args[-1], (children if slot == 4 else siblings).get(target, 0));return 0
            if number in metadata and slot == 21:
                ctypes.cast(args[-1], ctypes.POINTER(ctypes.c_int))[0] = metadata[number]["controlType"];return 0
            if number in (700, 701) and slot == 14:
                value_reads.append(number);pointer_out(args[-1], 1100);return 0
            if number == 1100 and slot == 4:pointer_out(args[-1], ctypes.addressof(value));return 0
            raise AssertionError("Unexpected synthetic COM call " + str((number, slot)))
        return invoke
    def control(pointer, *_args):
        return dict(metadata[pointer.value])
    request = {"windowId": 42, "browserOnly": True, "expectedWindow": {**BROWSER, **({"browser": old_page} if old_page else {})}}
    with patch.object(worker.ctypes, "WinDLL", side_effect=lambda name: ole32 if name == "ole32" else oleaut32), patch.object(worker, "window_info", return_value=BROWSER), patch.object(worker, "com_method", side_effect=method), patch.object(worker, "read_control", side_effect=control), patch.object(worker, "browser_identity") as identity, patch.object(worker, "send_inputs") as send:
        result = worker.inspect_controls(request)
        identity.assert_not_called()
        send.assert_not_called()
    return result, calls, value_reads


@unittest.skipUnless(os.name == "nt", "Windows native worker")
class DesktopWorkerTests(unittest.TestCase):
    def test_browser_identity_requires_executable_and_native_class(self):
        self.assertEqual(worker.browser_kind(BROWSER), "chromium")
        self.assertIsNone(worker.browser_kind({**BROWSER, "executable": "C:/unrelated/electron.exe"}))
        self.assertIsNone(worker.browser_kind({**BROWSER, "className": "A webpage named Chrome_WidgetWin_1"}))
        self.assertEqual(worker.browser_kind({**BROWSER, "executable": "C:/Firefox/firefox.exe", "className": "MozillaWindowClass"}), "firefox")

    def test_verified_browser_url_redacts_secrets_and_binds_raw_navigation_identity(self):
        raw = "https://dcc.godaddy.com/control/domain?token=secret-one#private-fragment"
        value = worker.sanitized_browser_url(raw)
        self.assertTrue(value["urlVerified"])
        self.assertEqual(value["url"], "https://dcc.godaddy.com/control/domain")
        self.assertEqual(value["hostname"], "dcc.godaddy.com")
        self.assertTrue(value["queryRedacted"]);self.assertTrue(value["fragmentRedacted"])
        self.assertNotIn("secret-one", json.dumps(value));self.assertNotIn("private-fragment", json.dumps(value))
        self.assertNotEqual(value["pageIdentityHash"], worker.sanitized_browser_url(raw.replace("secret-one", "secret-two"))["pageIdentityHash"])
        self.assertEqual(worker.sanitized_browser_url("https://godaddy.com:0/domain")["origin"], "https://godaddy.com:0")
        for invalid in ("godaddy.com/domain", "https://godaddy.com@elsewhere.example/", "file:///private", "https://example.com/\nsecret"):
            self.assertFalse(worker.sanitized_browser_url(invalid)["urlVerified"])

    def test_address_bar_values_require_unique_unfocused_native_toolbar_identity(self):
        read = Mock(return_value="https://dcc.godaddy.com/control/")
        candidate = {"element": 7, "control": ADDRESS}
        for candidates, complete in (([], True), ([candidate, candidate], True), ([candidate], False), ([{"element": 7, "control": {**ADDRESS, "focused": True}}], True)):
            self.assertFalse(worker.verified_address_value(candidates, read, complete=complete)["urlVerified"])
        read.assert_not_called()
        self.assertFalse(worker.address_bar_candidate(ADDRESS, BROWSER, False))
        self.assertFalse(worker.address_bar_candidate({**ADDRESS, "isPassword": True}, BROWSER, True))
        self.assertTrue(worker.address_bar_candidate(ADDRESS, BROWSER, True))
        self.assertTrue(worker.verified_address_value([candidate], read, complete=True)["urlVerified"])
        read.assert_called_once_with(7)

    def test_native_browser_inspection_skips_document_spoofs_and_reads_only_address_bar_value(self):
        result, calls, values = mocked_browser_inspection()
        self.assertTrue(result["browser"]["urlVerified"])
        self.assertEqual(result["window"]["browser"], result["browser"])
        self.assertEqual(values, [700])
        self.assertFalse(any(element in (900, 1000) for element, _slot in calls), "Webpage document subtree must never be entered for URL verification")
        self.assertFalse(result["valuesRead"])
        self.assertTrue(result["addressBarValueRead"])
        self.assertNotIn("private-token", json.dumps(result))

    def test_ambiguous_or_focused_browser_chrome_never_reads_any_value(self):
        for options in ({"duplicate": True}, {"focused": True}):
            with self.subTest(options=options):
                result, _calls, values = mocked_browser_inspection(**options)
                self.assertFalse(result["browser"]["urlVerified"])
                self.assertEqual(values, [])

    def test_read_only_inspection_refreshes_an_old_browser_page_identity(self):
        old = worker.sanitized_browser_url("https://dcc.godaddy.com/old-page")
        result, _calls, _values = mocked_browser_inspection(old_page=old)
        self.assertTrue(result["browser"]["urlVerified"])
        self.assertNotEqual(old["pageIdentityHash"], result["browser"]["pageIdentityHash"])

    def test_browser_page_change_or_unknown_url_prevents_input_before_focus(self):
        previous = worker.sanitized_browser_url("https://dcc.godaddy.com/old-page")
        for current in (worker.sanitized_browser_url("https://dcc.godaddy.com/new-page"), {"urlVerified": False}):
            with self.subTest(current=current), patch.object(worker, "window_info", return_value=BROWSER), patch.object(worker, "browser_identity", return_value=current), patch.object(worker, "activate_window") as focus, patch.object(worker, "send_inputs") as send:
                with self.assertRaises(worker.DesktopContextChanged) as caught:
                    worker.active_target({"windowId": 42, "expectedWindow": {**BROWSER, "browser": previous}})
                self.assertEqual(caught.exception.status, "needs_context")
                self.assertEqual(caught.exception.completedActions, 0)
                focus.assert_not_called();send.assert_not_called()

    def test_browser_page_identity_is_rechecked_after_focus(self):
        previous = worker.sanitized_browser_url("https://dcc.godaddy.com/old-page")
        with patch.object(worker, "window_info", return_value=BROWSER), patch.object(worker, "browser_identity", side_effect=[previous, worker.sanitized_browser_url("https://dcc.godaddy.com/new-page")]), patch.object(worker, "activate_window") as focus, patch.object(worker, "send_inputs") as send:
            with self.assertRaises(worker.DesktopContextChanged):
                worker.active_target({"windowId": 42, "expectedWindow": {**BROWSER, "browser": previous}})
            focus.assert_called_once_with(42);send.assert_not_called()

    def test_control_identity_and_bounds_are_verified_before_cursor_or_input(self):
        expected = {**ADDRESS}
        for controls in ([], [{**ADDRESS, "runtimeId": [42, 99]}], [{**ADDRESS, "bounds": {**ADDRESS["bounds"], "left": -49}}], [{**ADDRESS, "enabled": False}], [ADDRESS, ADDRESS]):
            with self.subTest(controls=controls), patch.object(worker, "inspect_controls", return_value={"controls": controls}), patch.object(worker.user32, "SetCursorPos") as cursor, patch.object(worker, "send_inputs") as send:
                with self.assertRaises(worker.DesktopContextChanged):
                    worker.verify_expected_control(BROWSER, expected, 0, 70)
                cursor.assert_not_called();send.assert_not_called()
        with patch.object(worker, "inspect_controls", return_value={"controls": [ADDRESS]}) as inspect:
            worker.verify_expected_control(BROWSER, expected, 0, 70)
            self.assertFalse(inspect.call_args.args[0]["includeBrowser"])
            with self.assertRaises(worker.DesktopContextChanged):worker.verify_expected_control(BROWSER, expected, 300, 70)
        with self.assertRaises(worker.DesktopContextChanged):worker.verify_expected_control(BROWSER, {"controlId": "made-up"}, 0, 70)

    def test_screenshot_context_never_binds_a_changed_or_unverified_page(self):
        first = worker.sanitized_browser_url("https://dcc.godaddy.com/first")
        second = worker.sanitized_browser_url("https://dcc.godaddy.com/second")
        self.assertEqual(worker.snapshot_browser_context(first, first), first)
        with self.assertRaises(worker.DesktopContextChanged):worker.snapshot_browser_context(first, second)
        unknown = worker.snapshot_browser_context({"isBrowser": True, "urlVerified": False}, first)
        self.assertFalse(unknown["urlVerified"]);self.assertNotIn("pageIdentityHash", unknown)

    def test_changed_focused_browser_field_prevents_typing_before_input(self):
        page = worker.sanitized_browser_url("https://dcc.godaddy.com/settings")
        expected = {**ADDRESS, "focused": True}
        with patch.object(worker, "window_info", return_value=BROWSER), patch.object(worker, "browser_identity", return_value=page), patch.object(worker, "activate_window"), patch.object(worker, "inspect_controls", return_value={"controls": [ADDRESS]}), patch.object(worker, "send_inputs") as send:
            with self.assertRaisesRegex(worker.DesktopContextChanged, "no longer focused"):
                worker.type_text({"windowId": 42, "expectedWindow": {**BROWSER, "browser": page}, "expectedFocusedControl": expected, "text": "elsa.ns.cloudflare.com"})
            send.assert_not_called()

    def test_verified_focused_browser_edit_receives_literal_text_without_reading_values(self):
        page = worker.sanitized_browser_url("https://dcc.godaddy.com/settings")
        focused = {**ADDRESS, "focused": True}
        with patch.object(worker, "window_info", return_value=BROWSER), patch.object(worker, "browser_identity", return_value=page), patch.object(worker, "activate_window"), patch.object(worker, "inspect_controls", return_value={"controls": [focused]}) as inspect, patch.object(worker, "foreground_id", return_value=42), patch.object(worker, "send_inputs") as send:
            result = worker.type_text({"windowId": 42, "expectedWindow": {**BROWSER, "browser": page}, "expectedFocusedControl": focused, "text": "elsa.ns.cloudflare.com"})
            self.assertEqual(result["characters"], len("elsa.ns.cloudflare.com"))
            self.assertNotIn("text", result)
            send.assert_called_once()
            self.assertFalse(inspect.call_args.args[0]["includeBrowser"])

    def test_input_abi_matches_windows_union(self):
        self.assertEqual(ctypes.sizeof(worker.INPUT), 40 if ctypes.sizeof(ctypes.c_void_p) == 8 else 28)
        self.assertGreaterEqual(ctypes.sizeof(worker._INPUTUNION), ctypes.sizeof(worker.MOUSEINPUT))

    def test_chords_accept_named_keys_and_reject_ambiguous_input(self):
        self.assertEqual(worker.parse_chord("Control_L+Shift_L+s"), [0x11, 0x10, ord("S")])
        self.assertEqual(worker.parse_chord("F12"), [0x7B])
        self.assertEqual(worker.parse_chord("KP_3"), [0x63])
        for value in ("", "Ctrl++", "Ctrl+Control_L+a", "a+b", "F25", "$(echo anything)"):
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                worker.parse_chord(value)

    def test_unicode_typing_uses_utf16_pairs_with_full_input_size(self):
        events = []
        with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "window_info", return_value=INFO), patch.object(worker, "foreground_id", return_value=42), patch.object(worker, "send_inputs", side_effect=lambda batch: events.extend(batch)):
            result = worker.type_text({"text": "A😀", "windowId": 42})
        self.assertEqual(result["characters"], 2)
        self.assertEqual([e.union.ki.wScan for e in events], [65, 65, 0xD83D, 0xD83D, 0xDE00, 0xDE00])
        self.assertEqual([e.union.ki.dwFlags for e in events], [4, 6, 4, 6, 4, 6])

    def test_partial_sendinput_is_an_uncertain_failure(self):
        with patch.object(worker.user32, "SendInput", return_value=1):
            with self.assertRaises(worker.DesktopActionError) as caught:
                worker.send_inputs([worker.key_input(65), worker.key_input(65, 2)])
        self.assertTrue(caught.exception.uncertain)
        self.assertIn("1 of 2", str(caught.exception))

    def test_partial_chord_releases_modifiers_and_is_not_reported_successful(self):
        batches = []
        def send(batch):
            batches.append([(e.union.ki.wVk, e.union.ki.dwFlags) for e in batch])
            if len(batches) == 1:
                raise worker.DesktopActionError("partial", uncertain=True)
        with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "foreground_id", return_value=42), patch.object(worker, "send_inputs", side_effect=send):
            with self.assertRaises(worker.DesktopActionError):
                worker.press_key({"key": "Ctrl+Shift+a"})
        self.assertEqual(batches[1], [(65, 2), (16, 2), (17, 2)])

    def test_stale_pid_never_foregrounds_or_injects(self):
        changed = {**INFO, "pid": 999}
        with patch.object(worker, "window_info", return_value=changed), patch.object(worker, "activate_window") as focus:
            with self.assertRaisesRegex(RuntimeError, "identity changed"):
                worker.active_target({"windowId": 42, "expectedWindow": INFO})
            focus.assert_not_called()
        with self.assertRaisesRegex(RuntimeError, "identity changed"):
            worker.verify_expected({**INFO, "processStartedAt": "new-process"}, INFO)

    def test_geometry_change_after_focus_requires_new_snapshot(self):
        moved = {**INFO, "bounds": {**INFO["bounds"], "left": -99}}
        with patch.object(worker, "window_info", side_effect=[INFO, moved]), patch.object(worker, "activate_window"), patch.object(worker.user32, "SetCursorPos") as cursor:
            with self.assertRaisesRegex(RuntimeError, "moved or resized"):
                worker.click({"windowId": 42, "expectedWindow": INFO, "x": 10, "y": 30})
            cursor.assert_not_called()

    def test_covered_target_point_never_clicks(self):
        with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "screen_bounds", return_value=(-200, 0, 1000, 800)), patch.object(worker.user32, "WindowFromPoint", return_value=99), patch.object(worker.user32, "GetAncestor", return_value=99), patch.object(worker.user32, "SetCursorPos") as cursor, patch.object(worker, "send_inputs") as send:
            with self.assertRaisesRegex(RuntimeError, "covers that point"):
                worker.click({"windowId": 42, "x": 10, "y": 30})
            cursor.assert_not_called()
            send.assert_not_called()

    def test_successful_foreground_api_is_not_a_false_focus_confirmation(self):
        with patch.object(worker.user32, "IsWindow", return_value=True), patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "ShowWindow"), patch.object(worker.user32, "SetForegroundWindow", return_value=True), patch.object(worker.user32, "BringWindowToTop"), patch.object(worker.user32, "GetWindowThreadProcessId", return_value=0), patch.object(worker.user32, "PeekMessageW"), patch.object(worker.user32, "AttachThreadInput") as attach, patch.object(worker.kernel32, "GetCurrentThreadId", return_value=100), patch.object(worker, "foreground_id", return_value=99), patch.object(worker.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "did not allow Vanta to foreground"):
                worker.activate_window(42)
            attach.assert_not_called()

    def test_focusing_an_unminimized_app_preserves_its_observed_geometry(self):
        with patch.object(worker.user32, "IsWindow", return_value=True), patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "ShowWindow") as restore, patch.object(worker, "foreground_id", return_value=42), patch.object(worker.time, "sleep"):
            worker.activate_window(42)
            restore.assert_not_called()

    def test_asynchronous_foreground_confirmation_can_succeed_after_false_api_return(self):
        with patch.object(worker.user32, "IsWindow", return_value=True), patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "SetForegroundWindow", return_value=False), patch.object(worker, "foreground_id", side_effect=[99, 42]), patch.object(worker.user32, "AttachThreadInput") as attach:
            worker.activate_window(42)
            attach.assert_not_called()

    def test_background_foreground_recovery_attaches_and_always_detaches_gui_queues(self):
        foreground = {"id": 99}
        calls = []
        def set_foreground(_window):
            calls.append(True)
            if len(calls) == 2:foreground["id"] = 42
            return len(calls) == 2
        def thread_id(hwnd, _pid):
            return {99: 300, 42: 200}[hwnd.value]
        with patch.object(worker.user32, "IsWindow", return_value=True), patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "SetForegroundWindow", side_effect=set_foreground), patch.object(worker.user32, "BringWindowToTop") as top, patch.object(worker.user32, "GetWindowThreadProcessId", side_effect=thread_id), patch.object(worker.user32, "PeekMessageW"), patch.object(worker.user32, "AttachThreadInput", return_value=True) as attach, patch.object(worker.kernel32, "GetCurrentThreadId", return_value=100), patch.object(worker, "foreground_id", side_effect=lambda: foreground["id"]), patch.object(worker.time, "sleep"), patch.object(worker, "send_inputs") as send:
            worker.activate_window(42)
        self.assertEqual(len(calls), 2)
        self.assertEqual(attach.call_args_list, [unittest.mock.call(100, 300, True), unittest.mock.call(100, 200, True), unittest.mock.call(100, 200, False), unittest.mock.call(100, 300, False)])
        top.assert_called_once()
        send.assert_not_called()

    def test_activation_exception_detaches_attached_queues_without_input(self):
        def thread_id(hwnd, _pid):return {99: 300, 42: 200}[hwnd.value]
        with patch.object(worker.user32, "IsWindow", return_value=True), patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "SetForegroundWindow", return_value=False), patch.object(worker.user32, "BringWindowToTop", side_effect=RuntimeError("fixture activation failure")), patch.object(worker.user32, "GetWindowThreadProcessId", side_effect=thread_id), patch.object(worker.user32, "PeekMessageW"), patch.object(worker.user32, "AttachThreadInput", return_value=True) as attach, patch.object(worker.kernel32, "GetCurrentThreadId", return_value=100), patch.object(worker, "foreground_id", return_value=99), patch.object(worker.time, "sleep"), patch.object(worker, "send_inputs") as send:
            with self.assertRaisesRegex(RuntimeError, "fixture activation failure"):
                worker.activate_window(42)
        self.assertEqual(attach.call_args_list[-2:], [unittest.mock.call(100, 200, False), unittest.mock.call(100, 300, False)])
        send.assert_not_called()

    def test_detach_failure_is_not_misreported_as_successful_activation(self):
        foreground = {"id": 99}
        def set_foreground(_window):
            if attach.called:foreground["id"] = 42
            return True
        with patch.object(worker.user32, "IsWindow", return_value=True), patch.object(worker.user32, "IsIconic", return_value=False), patch.object(worker.user32, "SetForegroundWindow", side_effect=set_foreground), patch.object(worker.user32, "BringWindowToTop"), patch.object(worker.user32, "GetWindowThreadProcessId", side_effect=lambda hwnd, _: {99: 300, 42: 200}[hwnd.value]), patch.object(worker.user32, "PeekMessageW"), patch.object(worker.user32, "AttachThreadInput", side_effect=lambda _a, _b, yes: bool(yes)) as attach, patch.object(worker.kernel32, "GetCurrentThreadId", return_value=100), patch.object(worker, "foreground_id", side_effect=lambda: foreground["id"]), patch.object(worker.time, "sleep"), patch.object(worker, "send_inputs") as send:
            with self.assertRaisesRegex(RuntimeError, "detach was not confirmed"):
                worker.activate_window(42)
        self.assertEqual(attach.call_args_list[-2:], [unittest.mock.call(100, 200, False), unittest.mock.call(100, 300, False)])
        send.assert_not_called()

    def test_scroll_has_correct_windows_direction(self):
        batches = []
        with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "point_in_target"), patch.object(worker, "foreground_id", return_value=42), patch.object(worker.user32, "SetCursorPos", return_value=True), patch.object(worker, "send_inputs", side_effect=lambda x: batches.extend(x)):
            result = worker.scroll({"x": 10, "y": 30, "deltaY": 120, "deltaX": 120})
        self.assertEqual(result["deltaY"], 120)
        self.assertEqual(batches[0].union.mi.dwFlags, worker.MOUSEEVENTF_WHEEL)
        self.assertEqual(ctypes.c_int32(batches[0].union.mi.mouseData).value, -120)
        self.assertEqual(batches[1].union.mi.mouseData, 120)

    def test_drag_releases_button_when_pointer_fails(self):
        flags = []
        with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "point_in_target"), patch.object(worker, "foreground_id", return_value=42), patch.object(worker.user32, "SetCursorPos", side_effect=[True, False]), patch.object(worker, "send_inputs", side_effect=lambda b: flags.extend(x.union.mi.dwFlags for x in b)), patch.object(worker.time, "sleep"):
            with self.assertRaises(worker.DesktopActionError) as caught:
                worker.drag({"x": 10, "y": 30, "toX": 20, "toY": 40})
        self.assertTrue(caught.exception.uncertain)
        self.assertEqual(flags, [worker.MOUSEEVENTF_LEFTDOWN, worker.MOUSEEVENTF_LEFTUP])

    def test_stop_before_input_never_even_focuses(self):
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            marker = Path(directory) / "stop"; marker.touch()
            with patch.object(worker, "active_target") as target, patch.object(worker, "send_inputs") as send:
                with self.assertRaises(worker.DesktopCancelled) as caught:
                    worker.type_text({"text": "not entered", "cancelPath": str(marker)})
                self.assertTrue(caught.exception.cancelled)
                self.assertFalse(caught.exception.uncertain)
                target.assert_not_called();send.assert_not_called()

    def test_stop_between_text_chunks_preserves_actual_character_count(self):
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            marker = Path(directory) / "stop"
            batches = []
            def send(batch):
                batches.append(batch); marker.touch()
            with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "foreground_id", return_value=42), patch.object(worker, "send_inputs", side_effect=send):
                with self.assertRaises(worker.DesktopCancelled) as caught:
                    worker.type_text({"text": "A" * 100, "cancelPath": str(marker)})
            self.assertEqual(len(batches), 1)
            self.assertEqual(caught.exception.completed["characters"], 64)
            self.assertEqual(caught.exception.completed["requestedCharacters"], 100)

    def test_stop_during_drag_releases_button_before_reporting_partial_action(self):
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            marker = Path(directory) / "stop"
            flags = []
            def send(batch):
                flags.extend(x.union.mi.dwFlags for x in batch)
                if len(flags) == 1:marker.touch()
            with patch.object(worker, "active_target", return_value=INFO), patch.object(worker, "point_in_target"), patch.object(worker, "foreground_id", return_value=42), patch.object(worker.user32, "SetCursorPos", return_value=True), patch.object(worker, "send_inputs", side_effect=send):
                with self.assertRaises(worker.DesktopCancelled) as caught:
                    worker.drag({"x": 10, "y": 30, "toX": 20, "toY": 40, "cancelPath": str(marker)})
            self.assertEqual(flags, [worker.MOUSEEVENTF_LEFTDOWN, worker.MOUSEEVENTF_LEFTUP])
            self.assertTrue(caught.exception.uncertain)
            self.assertTrue(caught.exception.completed["buttonReleased"])
            self.assertEqual(caught.exception.completed["pointerSteps"], 0)

    def test_native_launch_passes_literal_arguments_without_shell(self):
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            executable = Path(directory) / "Fixture app.exe";executable.write_bytes(b"unit fixture")
            child = Mock(pid=100);child.poll.return_value = None
            with patch.object(worker.subprocess, "Popen", return_value=child) as launch, patch.object(worker, "list_windows", return_value={"windows": [{**INFO, "pid": 100}]}):
                result = worker.launch_app({"app": str(executable), "args": ["literal & text", "$(not executed)"], "waitMs": 0})
            self.assertTrue(result["launched"])
            self.assertEqual(launch.call_args.args[0], [str(executable), "literal & text", "$(not executed)"])
            self.assertFalse(launch.call_args.kwargs["shell"])
            self.assertEqual(result["windows"][0]["pid"], 100)
        with patch.object(worker.subprocess, "Popen") as launch:
            with self.assertRaises(RuntimeError):worker.launch_app({"app": "relative/path.exe"})
            launch.assert_not_called()

    def test_native_launch_resolves_simple_installed_names_once(self):
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            executable = Path(directory) / "ollama.exe";executable.write_bytes(b"unit fixture")
            child = Mock(pid=100);child.poll.return_value = None
            with patch.object(worker.shutil, "which", return_value=str(executable)) as lookup, patch.object(worker.subprocess, "Popen", return_value=child) as launch, patch.object(worker, "list_windows", return_value={"windows": []}):
                result = worker.launch_app({"app": "Ollama", "args": ["--version"], "waitMs": 0})
            lookup.assert_called_once_with("Ollama.exe")
            self.assertTrue(result["success"]);self.assertEqual(result["launchResolution"], "app_name")
            self.assertEqual(result["resolvedAlias"], "Ollama.exe");self.assertEqual(result["executable"], str(executable.resolve()))
            self.assertEqual(launch.call_args.args[0], [str(executable.resolve()), "--version"])

    def test_native_launch_nonzero_exit_is_failed_even_when_process_was_created(self):
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            executable = Path(directory) / "Fixture app.exe";executable.write_bytes(b"unit fixture")
            for code in (0, 1, 7):
                child = Mock(pid=100);child.poll.return_value = code
                with patch.object(worker.subprocess, "Popen", return_value=child) as launch, patch.object(worker, "list_windows", return_value={"windows": []}):
                    result = worker.launch_app({"app": '"' + str(executable) + '"', "waitMs": 0})
                self.assertEqual(launch.call_count, 1);self.assertTrue(result["launched"]);self.assertFalse(result["stillRunning"])
                self.assertEqual(result["exitCode"], code);self.assertEqual(result["success"], code == 0)
                if code:self.assertEqual(result["code"], "DESKTOP_LAUNCH_EXIT");self.assertEqual(result["status"], "failed")

    def test_native_launch_rejects_commands_and_reports_unavailable_aliases_without_spawning(self):
        for app in ("ollama serve", "ollama.exe --version", "cmd /c whoami", "echo & calc.exe", "https://example.com", "relative/path.exe", "script.cmd", "script.ps1", "app\n.exe"):
            with self.subTest(app=app), patch.object(worker.subprocess, "Popen") as launch:
                with self.assertRaises(worker.DesktopLaunchError) as error:worker.launch_app({"app": app})
                self.assertEqual(error.exception.code, "DESKTOP_APP_INVALID");launch.assert_not_called()
        with patch.object(worker.shutil, "which", return_value=None) as lookup, patch.object(worker.subprocess, "Popen") as launch:
            with self.assertRaises(worker.DesktopLaunchError) as error:worker.launch_app({"app": "MissingFixture"})
            self.assertEqual(error.exception.code, "DESKTOP_APP_NOT_FOUND");lookup.assert_called_once_with("MissingFixture.exe");launch.assert_not_called()

    def test_native_launch_cancellation_after_resolution_never_spawns(self):
        with patch.object(worker, "resolve_launch_app", return_value={"executable": "fixture.exe"}), patch.object(worker, "check_cancel", side_effect=[None, worker.DesktopCancelled()]), patch.object(worker.subprocess, "Popen") as launch:
            with self.assertRaises(worker.DesktopCancelled):worker.launch_app({"app": "Fixture"})
            launch.assert_not_called()

    def test_png_alpha_is_opaque_and_region_maps_physical_coordinates(self):
        def dib(_dc, _bitmap, _start, height, pixels, _info, _mode):
            ctypes.memmove(pixels, bytes([30, 20, 10, 0, 60, 50, 40, 0]), 8)
            return height
        with tempfile.TemporaryDirectory(prefix="vanta-desktop-unit-") as directory:
            destination = Path(directory) / "shot.png"
            with patch.object(worker, "screen_bounds", return_value=(-100, 0, 200, 100)), patch.object(worker.user32, "GetDC", return_value=1), patch.object(worker.user32, "ReleaseDC"), patch.object(worker.gdi32, "CreateCompatibleDC", return_value=2), patch.object(worker.gdi32, "CreateCompatibleBitmap", return_value=3), patch.object(worker.gdi32, "SelectObject", return_value=4), patch.object(worker.gdi32, "BitBlt", return_value=True), patch.object(worker.gdi32, "GetDIBits", side_effect=dib), patch.object(worker.gdi32, "DeleteObject"), patch.object(worker.gdi32, "DeleteDC"):
                result = worker.capture_png(str(destination), region={"left": -50, "top": 10, "width": 2, "height": 1})
            data = destination.read_bytes();offset = 8;idat = b""
            while offset < len(data):
                length = struct.unpack(">I", data[offset:offset + 4])[0];kind = data[offset + 4:offset + 8]
                if kind == b"IDAT":idat += data[offset + 8:offset + 8 + length]
                offset += 12 + length
            self.assertEqual(zlib.decompress(idat), bytes([0, 10, 20, 30, 255, 40, 50, 60, 255]))
            self.assertEqual(result["region"], {"left": -50, "top": 10, "width": 2, "height": 1})
            self.assertEqual(result["desktop"], {"left": -100, "top": 0, "width": 200, "height": 100})

    def test_accessibility_password_and_hidden_controls_are_not_read(self):
        for blocked_property in (35, 38):
            text = Mock();rectangle = Mock();runtime = Mock()
            scalar = lambda _element, slot, *_: slot == blocked_property if slot in (35, 38) else True
            self.assertIsNone(worker.read_control(1, scalar, text, runtime, rectangle))
            text.assert_not_called();rectangle.assert_not_called();runtime.assert_not_called()

    def test_accessibility_returns_actual_control_identity_without_values(self):
        values = {35: False, 38: False, 33: True, 21: 50000, 28: True, 26: False}
        scalar = lambda _element, slot, *_: values[slot]
        result = worker.read_control(1, scalar, lambda _element, slot: {23: "Fixture button", 29: "fixture-action"}[slot], lambda _: [42, 8], lambda _: wintypes.RECT(10, 20, 110, 50))
        self.assertEqual(result["name"], "Fixture button")
        self.assertEqual(result["runtimeId"], [42, 8])
        self.assertEqual(result["bounds"], {"left": 10, "top": 20, "width": 100, "height": 30})
        self.assertNotIn("value", result)

    def test_capabilities_are_reported_without_input(self):
        output = io.StringIO()
        with patch.object(sys, "stdin", io.StringIO('{"action":"capabilities"}')), patch.object(sys, "stdout", output), patch.object(worker, "foreground_id", return_value=42), patch.object(worker, "send_inputs") as send:
            worker.main()
        result = json.loads(output.getvalue())
        self.assertTrue(result["ok"])
        self.assertEqual(result["result"]["inputAbiBytes"], ctypes.sizeof(worker.INPUT))
        send.assert_not_called()


if __name__ == "__main__":
    unittest.main()
