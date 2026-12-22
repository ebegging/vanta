#!/usr/bin/env python3
"""Targeted, visible Codex conversation relay using Windows UI Automation.

Reads only the current conversation, composer and native window identity. It
does not read projects, Codex databases, auth files, app internals or terminals.
"""
import base64
import ctypes
from ctypes import wintypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import time

if os.name != 'nt':
    raise RuntimeError('Codex desktop chat control requires Windows.')
spec = importlib.util.spec_from_file_location('vanta_desktop', Path(__file__).with_name('desktop-worker.py'))
desktop = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desktop)

def digest(value):
    return hashlib.sha256(str(value).encode('utf-8')).hexdigest()

def message_key(value):
    # Accessibility adds transient status labels and timestamps to a message.
    # Our unique leading dispatch marker remains stable across those renders.
    marker = re.match(r'^\[Vanta task: ([a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})\](?:\r?\n|$)', value)
    return digest('vanta-dispatch:' + marker.group(1)) if marker else digest(value) if value else ''

def require_unlocked_desktop():
    user = ctypes.WinDLL('user32', use_last_error=True)
    user.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    user.OpenInputDesktop.restype = ctypes.c_void_p
    user.GetUserObjectInformationW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    user.CloseDesktop.argtypes = [ctypes.c_void_p]
    handle = user.OpenInputDesktop(0, False, 1)
    if not handle:
        raise RuntimeError('Unlock the Windows desktop before controlling Codex.')
    try:
        value = ctypes.create_unicode_buffer(256)
        needed = wintypes.DWORD()
        if not user.GetUserObjectInformationW(handle, 2, value, ctypes.sizeof(value), ctypes.byref(needed)) or value.value.lower() != 'default':
            raise RuntimeError('The Windows desktop is locked or a secure desktop is active. No Codex input was sent.')
    finally:
        user.CloseDesktop(handle)

def codex_window(info):
    exe = str(info.get('executable', '')).replace('/', '\\').lower()
    return '\\windowsapps\\openai.codex_' in exe and exe.endswith('\\chatgpt.exe')

def identity(info, title):
    value = {key: info[key] for key in ('windowId', 'pid', 'processStartedAt')}
    value['chatTitle'] = title
    return 'codex-ui:' + base64.urlsafe_b64encode(json.dumps(value, separators=(',', ':')).encode()).decode().rstrip('=')

def decode_target(value):
    if not isinstance(value, str) or not value.startswith('codex-ui:'):
        raise RuntimeError('Select the current Codex conversation.')
    raw = value[9:]
    item = json.loads(base64.urlsafe_b64decode(raw + '=' * (-len(raw) % 4)))
    if not isinstance(item.get('windowId'), int) or not isinstance(item.get('chatTitle'), str):
        raise RuntimeError('Invalid Codex conversation identity.')
    return item

def verify_codex_window(current, expected):
    # These snapshots address UIA controls, not screen coordinates. Moving or
    # resizing a window does not change its identity. Keep process reuse and
    # window/class replacement checks; inspect_once separately checks the chat.
    for key in ('windowId', 'pid', 'processStartedAt'):
        if key not in expected or current.get(key) != expected[key]:
            raise RuntimeError('The Codex window identity changed. Choose the chat again.')
    if expected.get('className') is not None and current.get('className') != expected['className']:
        raise RuntimeError('The Codex window class changed. Choose the chat again.')
    if current.get('minimized'):
        raise RuntimeError('The selected Codex window is minimized. Restore it before continuing.')

def variant_type():
    # Windows VARIANT is 24 bytes on x64 and 16 bytes on x86.
    class Pair(ctypes.Structure):
        _fields_ = [('first', ctypes.c_void_p), ('second', ctypes.c_void_p)]
    class Data(ctypes.Union):
        _fields_ = [('boolean', ctypes.c_short), ('integer', ctypes.c_long), ('pointer', ctypes.c_void_p), ('wide', ctypes.c_longlong), ('pair', Pair)]
    class Variant(ctypes.Structure):
        _anonymous_ = ('data',)
        _fields_ = [('vt', ctypes.c_ushort), ('reserved1', ctypes.c_ushort), ('reserved2', ctypes.c_ushort), ('reserved3', ctypes.c_ushort), ('data', Data)]
    return Variant

class UI:
    def __init__(self, hwnd):
        self.pointers = []
        self.status_announcements = []
        self.ole = ctypes.WinDLL('ole32')
        self.auto = ctypes.WinDLL('oleaut32')
        self.ole.CoInitializeEx.argtypes = [ctypes.c_void_p, wintypes.DWORD]
        self.ole.CoInitializeEx.restype = ctypes.c_long
        self.ole.CoCreateInstance.argtypes = [ctypes.POINTER(desktop.GUID), ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(desktop.GUID), ctypes.POINTER(ctypes.c_void_p)]
        self.ole.CoCreateInstance.restype = ctypes.c_long
        self.auto.SysStringLen.argtypes = [ctypes.c_void_p]
        self.auto.SysStringLen.restype = wintypes.UINT
        self.auto.SysFreeString.argtypes = [ctypes.c_void_p]
        self.auto.SysFreeString.restype = None
        desktop.com_result(self.ole.CoInitializeEx(None, 0))
        clsid = desktop.GUID.parse('e22ad333-b25f-460c-83d0-0581107395c9')
        iid = desktop.GUID.parse('34723aff-0c9d-49d0-9896-7ab52df8cd8a')
        self.client = ctypes.c_void_p()
        desktop.com_result(self.ole.CoCreateInstance(ctypes.byref(clsid), None, 1, ctypes.byref(iid), ctypes.byref(self.client)))
        self.pointers.append(self.client)
        self.call(self.client, 61, [wintypes.DWORD], 1000)
        self.call(self.client, 63, [wintypes.DWORD], 1000)
        self.root = self.pointer(self.client, 6, [wintypes.HWND], wintypes.HWND(hwnd))
        self.condition = self.pointer(self.client, 21, [])

    def call(self, pointer, slot, types, *args):
        desktop.com_result(desktop.com_method(pointer, slot, ctypes.c_long, *types)(pointer, *args))

    def pointer(self, pointer, slot, types, *args):
        value = ctypes.c_void_p()
        self.call(pointer, slot, [*types, ctypes.POINTER(ctypes.c_void_p)], *args, ctypes.byref(value))
        self.pointers.append(value)
        return value

    def scalar(self, pointer, slot, kind=ctypes.c_int):
        value = kind()
        self.call(pointer, slot, [ctypes.POINTER(kind)], ctypes.byref(value))
        return value.value

    def text(self, pointer, slot):
        value = ctypes.c_void_p()
        self.call(pointer, slot, [ctypes.POINTER(ctypes.c_void_p)], ctypes.byref(value))
        try:
            size = self.auto.SysStringLen(value) if value else 0
            if size > 1_000_000:
                raise RuntimeError('A Codex text control is too large to verify completely.')
            return ctypes.wstring_at(value, size) if value else ''
        finally:
            if value:
                self.auto.SysFreeString(value)

    def elements(self, root, semantic=False):
        found = self.pointer(root, 6, [ctypes.c_int, ctypes.c_void_p], 4, self.condition)
        length = self.scalar(found, 3)
        if length > 20000:
            raise RuntimeError('Codex accessibility tree is too large to inspect reliably.')
        result, announcements = [], []
        for index in range(length):
            element = self.pointer(found, 4, [ctypes.c_int], index)
            kind = self.scalar(element, 21)
            if kind == 50017:
                if not semantic:
                    continue
                # ARIA live-status descendants (Thinking / Response complete)
                # are screen announcements, not conversation message bodies.
                children = self.pointer(element, 6, [ctypes.c_int, ctypes.c_void_p], 4, self.condition)
                count = self.scalar(children, 3)
                if count > 20000:
                    raise RuntimeError('Codex status metadata is too large to inspect reliably.')
                announcements.extend(self.pointer(children, 4, [ctypes.c_int], child) for child in range(count))
                continue
            if kind not in (50000, 50002, 50003, 50004, 50005, 50007, 50008, 50009, 50011, 50013, 50015, 50018, 50019, 50020, 50021, 50025, 50026, 50030, 50032, 50033):
                continue
            result.append({'ptr': element, 'kind': kind, 'name': self.text(element, 23), 'enabled': bool(self.scalar(element, 28, wintypes.BOOL)), 'index': index})
        content = []
        for item in result:
            if item['kind'] == 50020 and any(self.same(item['ptr'], other) for other in announcements):
                self.status_announcements.append(item['name'])
            else:
                content.append(item)
        return content

    def dialogs(self):
        # Query structural UIA dialog semantics, never words quoted in chat.
        # Property IDs: https://learn.microsoft.com/windows/win32/winauto/uiauto-automation-element-propids
        Variant = variant_type()
        self.auto.SysAllocString.argtypes = [ctypes.c_wchar_p]
        self.auto.SysAllocString.restype = ctypes.c_void_p
        self.auto.VariantClear.argtypes = [ctypes.POINTER(Variant)]
        self.auto.VariantClear.restype = ctypes.c_long
        result = []
        for prop, value in ((30174, True), (30101, 'dialog'), (30101, 'alertdialog'), (30003, 50032)):
            variant = Variant()
            if isinstance(value, bool):
                variant.vt, variant.boolean = 11, -1
            elif isinstance(value, int):
                variant.vt, variant.integer = 3, value
            else:
                variant.vt, variant.pointer = 8, self.auto.SysAllocString(value)
                if not variant.pointer:
                    raise MemoryError('Could not inspect the Codex dialog role.')
            try:
                condition = self.pointer(self.client, 23, [ctypes.c_int, Variant], prop, variant)
            finally:
                desktop.com_result(self.auto.VariantClear(ctypes.byref(variant)))
            found = self.pointer(self.root, 6, [ctypes.c_int, ctypes.c_void_p], 4, condition)
            length = self.scalar(found, 3)
            if length > 32:
                raise RuntimeError('Too many Codex dialogs to identify a unique blocker.')
            for index in range(length):
                element = self.pointer(found, 4, [ctypes.c_int], index)
                if self.same(element, self.root) or self.scalar(element, 38, wintypes.BOOL) or any(self.same(element, item['ptr']) for item in result):
                    continue
                result.append({'ptr': element, 'title': self.text(element, 23), 'source': 'uia-dialog'})
        return result

    def same(self, first, second):
        equal = wintypes.BOOL()
        self.call(self.client, 3, [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(wintypes.BOOL)], first, second, ctypes.byref(equal))
        return bool(equal.value)

    def pattern(self, element, number, iid):
        guid = desktop.GUID.parse(iid)
        return self.pointer(element, 14, [ctypes.c_int, ctypes.POINTER(desktop.GUID)], number, ctypes.byref(guid))

    def value(self, element):
        pattern = self.pattern(element, 10002, 'a94cd8b1-0844-4cd6-9d2d-640537ab39e9')
        return self.text(pattern, 4)

    def set_value(self, element, value):
        pattern = self.pattern(element, 10002, 'a94cd8b1-0844-4cd6-9d2d-640537ab39e9')
        self.call(pattern, 3, [ctypes.c_wchar_p], value)

    def invoke(self, element):
        pattern = self.pattern(element, 10000, 'fb377fbe-8ea6-46d5-9c73-6499642d3059')
        self.call(pattern, 3, [])

    def close(self):
        for pointer in reversed(self.pointers):
            if pointer:
                desktop.com_method(pointer, 2, wintypes.ULONG)(pointer)
        self.ole.CoUninitialize()

def unique(items, label):
    if len(items) != 1:
        raise RuntimeError('Could not uniquely identify ' + label + '. Open the intended Codex chat and refresh.')
    return items[0]

def normalize_composer_draft(raw, name, child_texts, buttons):
    # Chromium exposes Codex's placeholder span through ValuePattern. Text alone
    # is not proof: require its separate placeholder/newline nodes and controls
    # that confirm an empty composer. Typed identical text enables Send/Steer.
    placeholder = raw in (name + '\n', name + '\r\n') and child_texts in ([name, '\n'], [name, '\r\n'])
    empty_paragraph = raw in ('\n', '\r\n') and child_texts == [raw]
    if name != 'Work with Codex' or not (placeholder or empty_paragraph):
        return raw
    sends = [item for item in buttons if item['name'] in ('Send', 'Send message')]
    stops = [item for item in buttons if item['name'] in ('Stop', 'Stop generating', 'Stop response')]
    voice = [item for item in buttons if item['name'] == 'Start voice chat']
    if any(item['name'] == 'Steer' for item in buttons) or any(item['enabled'] for item in sends):
        return raw
    idle_empty = len(sends) == 1 and not sends[0]['enabled'] and not stops
    idle_voice = len(voice) == 1 and voice[0]['enabled'] and not sends and not stops
    busy_empty = len(stops) == 1 and stops[0]['enabled'] and not sends
    return '' if idle_empty or idle_voice or busy_empty else raw

def owned_dialogs(info):
    user = desktop.user32
    user.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user.GetWindow.restype = wintypes.HWND
    result = []
    for candidate in desktop.list_windows()['windows']:
        if candidate['windowId'] == info['windowId'] or candidate.get('pid') != info.get('pid') or candidate.get('processStartedAt') != info.get('processStartedAt') or candidate.get('minimized'):
            continue
        owner, seen = candidate['windowId'], set()
        while owner and owner not in seen:
            seen.add(owner)
            owner = int(user.GetWindow(wintypes.HWND(owner), 4) or 0)
            if owner == info['windowId']:
                result.append(candidate)
                break
    return result

def classify_interruption(title, rows, source='uia-dialog', scope=''):
    roles = {50000: 'button', 50002: 'checkbox', 50003: 'combobox', 50004: 'edit', 50005: 'link', 50007: 'listitem', 50008: 'list', 50009: 'menu', 50011: 'menuitem', 50013: 'radio', 50015: 'slider', 50018: 'tab', 50019: 'tabitem'}
    controls = [{'name': item['name'], 'role': roles[item['kind']], 'enabled': item['enabled']} for item in rows if item['kind'] in roles]
    text = '\n'.join(dict.fromkeys(item['name'] for item in rows if item['kind'] == 50020 and item['name']))
    combined = title + '\n' + text + '\n' + '\n'.join(item['name'] for item in controls)
    approval = any(re.search(r'\b(?:allow|approve|reject|deny|permission|authentication|sign in|log in|password|purchase|payment|delete|security|full access|usage limit|credits?)\b', item, re.I) for item in (title, text, *[control['name'] for control in controls]))
    question = source == 'conversation-question' or any(item['role'] in ('edit', 'checkbox', 'combobox', 'radio') for item in controls)
    kind = 'approval' if approval else 'question' if question else 'unknown_dialog'
    recovery = 'wait'
    # Only passive, exact-title app help dialogs with one unambiguous Close or
    # Dismiss button. Never infer approval from an OK/Continue/Yes button.
    if source == 'uia-dialog' and title.strip().casefold() in ('keyboard shortcuts', "what's new", 'what’s new') and not approval and not question and len(controls) == 1 and controls[0]['role'] == 'button' and controls[0]['enabled'] and controls[0]['name'] in ('Close', 'Dismiss'):
        kind, recovery = 'informational', 'dismiss'
    content = {'kind': kind, 'title': title or 'Codex needs attention', 'text': text, 'controls': controls, 'source': source, 'recovery': recovery, 'blocking': True}
    content['id'] = digest(json.dumps([scope, content], sort_keys=True, ensure_ascii=False))
    return content

def popup_observations(ui, info):
    entries = []
    for dialog in ui.dialogs():
        rows = ui.elements(dialog['ptr'], semantic=True)
        entries.append((classify_interruption(dialog['title'], rows, scope=str(info['windowId'])), dialog, rows))
    for window in owned_dialogs(info):
        other = UI(window['windowId'])
        try:
            rows = other.elements(other.root, semantic=True)
            popup = classify_interruption(window['title'], rows, 'owned-window', str(window['windowId']))
            entries.append((popup, None, []))  # Owned windows are observed, never auto-dismissed.
        finally:
            other.close()
    return entries

def select_interruption(entries):
    if not entries:
        return None
    if len(entries) == 1:
        return entries[0][0]
    popups = [entry[0] for entry in entries]
    return {'id': digest(json.dumps([item['id'] for item in popups])), 'kind': 'unknown_dialog', 'title': 'Multiple Codex dialogs', 'text': '\n\n'.join(item['title'] + '\n' + item['text'] for item in popups), 'controls': [control for item in popups for control in item['controls']], 'source': 'multiple-dialogs', 'recovery': 'wait', 'blocking': True}

def interrupted_observation(info, target, interruption, verified=False):
    key = identity(info, target['chatTitle'])
    return {'targetId': key, 'identity': key, 'chatTitle': target['chatTitle'], 'chatIdentityVerified': verified,
            'phase': 'needs_input', 'transcript': '', 'latestAssistant': '', 'latestUser': '',
            'latestUserMessageKeyFingerprint': '', 'fingerprint': digest('popup-obscured:' + interruption['id']),
            'assistantFingerprint': digest(''), 'assistantReplyToFingerprint': '', 'draft': '',
            'sendAvailable': False, 'hasQuestion': True, 'interruption': {**interruption, 'recovery': 'wait'},
            'observationId': digest(key + interruption['id']), 'observedAt': time.time(),
            'source': 'Visible Codex dialog; underlying conversation is obscured'}

def inspect_once(info, target=None, retain=False):
    require_unlocked_desktop()
    if not codex_window(info) or info.get('minimized'):
        raise RuntimeError('The selected Codex desktop window is unavailable or minimized.')
    if target:
        for key in ('windowId', 'pid', 'processStartedAt'):
            if info.get(key) != target.get(key):
                raise RuntimeError('The Codex window identity changed. Choose the chat again.')
    ui = UI(info['windowId'])
    retained = False
    try:
        nodes = ui.elements(ui.root)
        popups = popup_observations(ui, info)
        interruption = select_interruption(popups)
        popup_nodes = [row['ptr'] for _popup, dialog, rows in popups if dialog for row in [dialog, *rows]]
        if popup_nodes:
            nodes = [item for item in nodes if not any(ui.same(item['ptr'], pointer) for pointer in popup_nodes)]
        # A modal may remove the underlying conversation from accessibility.
        # Keep watching the already-bound window but never infer its hidden chat
        # identity or turn completion from an empty/invented transcript.
        if interruption and target and (len([item for item in nodes if item['kind'] == 50030 and item['name']]) != 1 or len([item for item in nodes if item['kind'] == 50021 and item['name'] == 'Chat toolbar']) != 1 or not any(item['kind'] == 50000 and item['name'] == 'Switch mode, current mode: Codex' for item in nodes)):
            verify_codex_window(desktop.window_info(info['windowId']), info)
            if retain:
                retained = True
                return interrupted_observation(info, target, interruption), ui, None, []
            return interrupted_observation(info, target, interruption)
        doc = unique([item for item in nodes if item['kind'] == 50030 and item['name']], 'Codex conversation document')
        title = doc['name']
        if target and title != target['chatTitle']:
            raise RuntimeError('Another Codex conversation is selected. Return to ' + target['chatTitle'] + '.')
        if not any(item['kind'] == 50000 and item['name'] == 'Switch mode, current mode: Codex' for item in nodes):
            raise RuntimeError('The selected conversation is not in Codex mode.')
        toolbar = unique([item for item in nodes if item['kind'] == 50021 and item['name'] == 'Chat toolbar'], 'Codex chat title toolbar')
        if not any(item['kind'] == 50020 and item['name'] == title for item in ui.elements(toolbar['ptr'])):
            raise RuntimeError('Codex document and chat toolbar do not agree on the selected chat.')
        if sum(item['kind'] == 50000 and item['name'] == title for item in nodes) > 1:
            raise RuntimeError('Several Codex chats have the same title. Rename the intended chat uniquely before attaching.')
        conversation_items = [item for item in nodes if item['kind'] == 50026 and item['name'] == 'Conversation']
        if interruption and not conversation_items:
            verify_codex_window(desktop.window_info(info['windowId']), info)
            blocked = interrupted_observation(info, {'chatTitle': title}, interruption, True)
            if retain:
                retained = True
                return blocked, ui, None, []
            return blocked
        conversation = unique(conversation_items, 'conversation area')
        rows = ui.elements(conversation['ptr'], semantic=True)
        if popup_nodes:
            rows = [item for item in rows if not any(ui.same(item['ptr'], pointer) for pointer in popup_nodes)]
        composers = [item for item in rows if item['kind'] == 50004 and item['name'] == 'Work with Codex']
        if interruption and len(composers) != 1:
            verify_codex_window(desktop.window_info(info['windowId']), info)
            blocked = interrupted_observation(info, {'chatTitle': title}, interruption, True)
            if retain:
                retained = True
                return blocked, ui, None, []
            return blocked
        composer = unique(composers, 'main Codex composer')
        tail = [item for item in rows if item['index'] > composer['index']]
        draft = normalize_composer_draft(ui.value(composer['ptr']), composer['name'], [item['name'] for item in ui.elements(composer['ptr']) if item['kind'] == 50020], [item for item in tail if item['kind'] == 50000])
        sends = [item for item in tail if item['kind'] == 50000 and item['name'] in ('Send', 'Send message')]
        voice = [item for item in tail if item['kind'] == 50000 and item['name'] == 'Start voice chat' and item['enabled']]
        busy = any(item['kind'] == 50000 and item['name'] in ('Steer', 'Stop', 'Stop generating', 'Stop response') for item in tail)
        question_controls = [item for item in rows if item['enabled'] and (item['kind'] == 50004 and item['name'] == 'Or write your own response' or item['kind'] == 50000 and item['name'] in ('Allow once', 'Allow this session', 'Approve', 'Approve and run', 'Reject', 'Deny'))]
        question = bool(question_controls)
        texts = [item['name'] for item in rows if item['index'] < composer['index'] and item['kind'] == 50020 and item['name']]
        transcript = '\n'.join(texts)
        messages = []
        for text in texts:
            if text in ('ChatGPT said:', 'You said:'):
                messages.append({'role': 'assistant' if text == 'ChatGPT said:' else 'user', 'content': ''})
            elif messages and text not in ('Latest response', 'Question'):
                messages[-1]['content'] += ('\n' if messages[-1]['content'] else '') + text
        assistant_index = next((index for index in range(len(messages) - 1, -1, -1) if messages[index]['role'] == 'assistant'), None)
        assistant = messages[assistant_index]['content'] if assistant_index is not None else ''
        replied_user = next((item['content'] for item in reversed(messages[:assistant_index]) if item['role'] == 'user'), None) if assistant_index is not None else None
        reply_to = message_key(replied_user) if replied_user is not None else ''
        user = next((item['content'] for item in reversed(messages) if item['role'] == 'user'), '')
        if question:
            question_rows = [*question_controls, {'kind': 50020, 'name': assistant or 'A visible Codex question requires your response.', 'enabled': True}]
            prompt = classify_interruption('Codex question or approval', question_rows, 'conversation-question', identity(info, title))
            interruption = select_interruption([*popups, (prompt, None, [])])
        composer_ready = len(sends) == 1 or not sends and len(voice) == 1 and not draft
        phase = 'running' if busy else 'idle' if composer_ready else 'unavailable'
        if interruption:
            phase = 'needs_input'
        if re.search(r"(?:you(?:'ve| have)? (?:hit|reached)|your).{0,40}usage limit|usage_limit_reached|usage limit reached", assistant, re.I):
            phase = 'usage_exhausted'
        if re.search(r'content was flagged for possible cybersecurity risk|request (?:was )?rejected by the provider|unsupported model|authentication failed', assistant, re.I):
            phase = 'provider_error'
        current = desktop.window_info(info['windowId'])
        verify_codex_window(current, info)
        key = identity(info, title)
        result = {'targetId': key, 'identity': key, 'chatTitle': title, 'chatIdentityVerified': True, 'phase': phase, 'transcript': transcript, 'latestAssistant': assistant, 'latestUser': user, 'latestUserMessageKeyFingerprint': message_key(user), 'fingerprint': digest(transcript), 'assistantFingerprint': digest(assistant), 'assistantReplyToFingerprint': reply_to, 'draft': draft, 'sendAvailable': phase == 'idle' and not draft and composer_ready, 'hasQuestion': bool(question or interruption and interruption['kind'] != 'informational'), 'interruption': interruption, 'observationId': digest(key + transcript + draft + phase + (interruption['id'] if interruption else '')), 'observedAt': time.time(), 'source': 'Visible Codex conversation via Windows UI Automation'}
        result['uiAnnouncements'] = list(dict.fromkeys(getattr(ui, 'status_announcements', [])))
        if retain:
            retained = True
            return result, ui, composer, sends
        return result
    finally:
        if not retained:
            ui.close()

def inspect(info, target=None, retain=False):
    # Editing a Chromium composer replaces accessibility elements. Rebuild only
    # read-only snapshots after an explicit stale-element error; never repeat an
    # input action. The successful snapshot must still pass all identity checks.
    retries = []
    for attempt in range(4):
        try:
            value = inspect_once(info, target, retain)
            result = value[0] if retain else value
            result['inspectionRetries'] = retries
            return value
        except Exception as error:
            if 'HRESULT 0x80040201' not in str(error) or attempt == 3:
                raise
            retries.append({'attempt': attempt + 1, 'error': str(error)})
            time.sleep(.12)

def observe(target_id):
    target = decode_target(target_id)
    return inspect(desktop.window_info(target['windowId']), target)

def input_activity():
    class LastInput(ctypes.Structure):
        _fields_ = [('cbSize', wintypes.UINT), ('dwTime', wintypes.DWORD)]
    user = ctypes.WinDLL('user32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    user.GetLastInputInfo.argtypes = [ctypes.POINTER(LastInput)]
    user.GetLastInputInfo.restype = wintypes.BOOL
    kernel.GetTickCount64.argtypes = []
    kernel.GetTickCount64.restype = ctypes.c_ulonglong
    value = LastInput()
    value.cbSize = ctypes.sizeof(value)
    if not user.GetLastInputInfo(ctypes.byref(value)):
        raise RuntimeError('Windows user activity could not be verified; the view was not activated.')
    return {'tick': value.dwTime, 'idleMs': (kernel.GetTickCount64() - value.dwTime) & 0xffffffff}

def refresh_observation(request):
    # A background Codex renderer can retain an obsolete Stop button. A brief,
    # verified activation lets it render current state; elapsed time never
    # establishes completion. This action never types, clicks, or submits.
    target_id = request['targetId']
    target = decode_target(target_id)
    expected = request.get('expected') or {}
    if expected.get('identity') != target_id or not expected.get('observationId'):
        raise RuntimeError('A verified stale observation is required before refreshing its view.')
    before = observe(target_id)
    def receipt(value, refreshed, reason, restored=None):
        return {'completed': True, 'action': 'refresh_observation', 'identity': target_id,
                'refreshed': refreshed, 'reason': reason, 'focusRestored': restored, 'observation': value}
    if before['observationId'] != expected['observationId']:
        return receipt(before, False, 'The conversation changed before refresh; using its fresh observation.')
    if before.get('chatIdentityVerified') is not True or before.get('interruption') or before.get('hasQuestion') or before.get('draft') or before['phase'] != 'running':
        return receipt(before, False, 'The chat is no longer an unobstructed busy view; no window was activated.')
    require_unlocked_desktop()
    info = desktop.window_info(target['windowId'])
    desktop.verify_expected(info, target)
    if info.get('minimized'):
        return receipt(before, False, 'The selected Codex window is minimized; restore it to refresh its view.')
    previous_id = desktop.foreground_id()
    if previous_id == target['windowId']:
        return receipt(before, False, 'The selected Codex window is already foreground; its busy controls remain visible.')
    if not previous_id:
        return receipt(before, False, 'The previous foreground window could not be verified.')
    previous = desktop.window_info(previous_id)
    previous_identity = {key: previous[key] for key in ('windowId', 'pid', 'processStartedAt')}
    activity = input_activity()
    if activity['idleMs'] < 1500:
        return receipt(before, False, 'Refresh deferred while you are using the keyboard or mouse.')
    if desktop.foreground_id() != previous_id or input_activity()['tick'] != activity['tick']:
        return receipt(before, False, 'Foreground activity changed; the refresh was deferred.')
    request['_stage'] = 'refreshing the verified background Codex view'
    restored, restore_error = False, None
    try:
        desktop.activate_window(target['windowId'])
        # Allow Chromium's foreground transition to render, then inspect the
        # same conversation. A still-busy observation remains busy.
        time.sleep(.2)
        current = observe(target_id)
        return_value = receipt(current, True, 'The selected Codex view was activated and read again.')
    finally:
        # Never take focus back after a user action, target switch, or reused
        # HWND. Restore only the exact previous window if it is still safe.
        if desktop.foreground_id() == target['windowId'] and input_activity()['tick'] == activity['tick']:
            try:
                desktop.verify_expected(desktop.window_info(previous_id), previous_identity)
                desktop.activate_window(previous_id)
                restored = desktop.foreground_id() == previous_id
            except Exception as error:
                restored = False
                restore_error = str(error)
    return_value['focusRestored'] = restored
    if restore_error:
        return_value['focusRestoreError'] = restore_error
        return_value['reason'] += ' Previous focus could not be restored: ' + restore_error
    elif not restored:
        return_value['reason'] += ' Previous focus was not restored because activity or window identity changed.'
    return return_value

def discover():
    targets, errors = [], []
    for info in desktop.list_windows()['windows']:
        if not codex_window(info):
            continue
        try:
            value = inspect(info)
            targets.append({'id': value['targetId'], 'title': value['chatTitle'], 'app': 'Codex desktop', 'phase': value['phase'], 'draftPresent': bool(value['draft']), 'interruption': value.get('interruption'), 'chatIdentityVerified': value.get('chatIdentityVerified', False), 'message': 'A draft is present; send or clear it in Codex before attaching.' if value['draft'] else 'A Codex dialog needs attention; Vanta can watch for it to clear.' if value['hasQuestion'] else 'Current visible Codex conversation detected.'})
        except Exception as error:
            errors.append(str(error))
    return {'available': bool(targets), 'targets': targets, 'message': 'Open the intended conversation in Codex, keep it selected, and choose it here.' if targets else '; '.join(errors) or 'Open the Codex desktop app and select the conversation to control.'}

def send(request):
    target = decode_target(request['targetId'])
    dispatch = request.get('dispatchId', '')
    if not re.fullmatch(r'[a-fA-F0-9-]{36}', dispatch):
        raise RuntimeError('Invalid dispatch identity.')
    prompt = request.get('prompt')
    if not isinstance(prompt, str) or not prompt.strip():
        raise RuntimeError('A nonempty Codex prompt is required.')
    preserve_prompt = request.get('preservePrompt', False)
    if not isinstance(preserve_prompt, bool):
        raise RuntimeError('preservePrompt must be a boolean.')
    marker = '[Vanta task: ' + dispatch + ']'
    text = marker + '\n\n' + (prompt if preserve_prompt else prompt.strip())
    request['_stage'] = 'verifying the empty composer'
    info = desktop.window_info(target['windowId'])
    before = inspect(info, target)
    if before.get('interruption'):
        request['_observation'] = before
    expected = request.get('expected') or {}
    if before['identity'] != expected.get('identity') or before['fingerprint'] != expected.get('fingerprint') or not before['sendAvailable'] or before['draft']:
        raise RuntimeError('Codex changed before input. No prompt was typed.')
    desktop.activate_window(info['windowId'])
    # Activation may allow the user to switch chats or begin typing. Acquire a
    # fresh composer only after activation, and verify the original observation.
    before, ui, composer, _sends = inspect(desktop.window_info(target['windowId']), target, True)
    try:
        if before.get('interruption'):
            request['_observation'] = before
        if before['identity'] != expected.get('identity') or before['fingerprint'] != expected.get('fingerprint') or not before['sendAvailable'] or before['draft']:
            raise RuntimeError('Codex changed before input. No prompt was typed.')
        require_unlocked_desktop()
        # Native ValuePattern addresses only this verified composer; no clipboard
        # overwrite, global keystroke, Enter shortcut, or question answer is used.
        request['_inputStarted'] = True
        request['_stage'] = 'typing the verified prompt'
        ui.set_value(composer['ptr'], text)
    finally:
        ui.close()
    request['_stage'] = 'verifying the typed draft and refreshed Send control'
    after, ui, _composer, sends = inspect(desktop.window_info(target['windowId']), target, True)
    try:
        if after['identity'] != before['identity'] or after['fingerprint'] != before['fingerprint'] or after['phase'] != 'idle' or after['hasQuestion'] or after['draft'].replace('\r\n', '\n') != text.replace('\r\n', '\n'):
            raise RuntimeError('The typed draft or conversation could not be verified. It has not been submitted automatically.')
        button = unique([item for item in sends if item['enabled']], 'main Send button')
        require_unlocked_desktop()
        request['_stage'] = 'invoking the verified Send control'
        ui.invoke(button['ptr'])
    finally:
        ui.close()
    request['_stage'] = 'verifying the submitted message receipt'
    deadline = time.monotonic() + 12
    receipt_errors = []
    while time.monotonic() < deadline:
        try:
            current = observe(request['targetId'])
        except Exception as error:
            if 'HRESULT 0x80040201' not in str(error):
                raise
            receipt_errors.append({'error': str(error), 'at': time.time()})
            time.sleep(.35)
            continue
        if marker in current['latestUser'] and not current['draft']:
            return {'acknowledged': True, 'dispatchId': dispatch, 'identity': current['identity'], 'receiptId': digest(dispatch + current['latestUser']), 'userMessageFingerprint': digest(current['latestUser']), 'userMessageKeyFingerprint': current['latestUserMessageKeyFingerprint'], 'promptFingerprint': digest(text), 'observation': current, 'receiptVerificationRetries': receipt_errors}
        time.sleep(.35)
    raise RuntimeError('The Send action was attempted but its message receipt was not verified. Check the chat; this task must not be resent automatically.' + (' Last read error: ' + receipt_errors[-1]['error'] if receipt_errors else ''))

def dismiss_notice(request):
    target = decode_target(request['targetId'])
    expected = request.get('expected') or {}
    if expected.get('identity') != request['targetId'] or not re.fullmatch('[a-f0-9]{64}', expected.get('interruptionId', '')):
        raise RuntimeError('A fresh identified informational dialog is required.')
    request['_stage'] = 'verifying the informational dialog'
    before = observe(request['targetId'])
    def eligible(value):
        popup = value.get('interruption') or {}
        return value['identity'] == expected['identity'] and value.get('chatIdentityVerified') is True and not value['draft'] and popup.get('id') == expected['interruptionId'] and popup.get('kind') == 'informational' and popup.get('recovery') == 'dismiss'
    if not eligible(before):
        raise RuntimeError('The dialog changed or needs a user decision. No control was clicked.')
    info = desktop.window_info(target['windowId'])
    desktop.activate_window(info['windowId'])
    after, ui, _composer, _sends = inspect(desktop.window_info(target['windowId']), target, True)
    try:
        if not eligible(after):
            raise RuntimeError('The dialog or chat changed after activation. No control was clicked.')
        popups = popup_observations(ui, info)
        if len(popups) != 1 or popups[0][0]['id'] != expected['interruptionId'] or popups[0][0]['recovery'] != 'dismiss':
            raise RuntimeError('The exact informational dialog is no longer uniquely available.')
        buttons = [item for item in popups[0][2] if item['kind'] == 50000 and item['enabled'] and item['name'] in ('Close', 'Dismiss')]
        button = unique(buttons, 'informational dialog close control')
        if ui.scalar(button['ptr'], 38, wintypes.BOOL):
            raise RuntimeError('The informational dialog close control is not visible.')
        require_unlocked_desktop()
        request['_inputStarted'] = True
        request['_stage'] = 'dismissing the verified informational dialog once'
        ui.invoke(button['ptr'])
    finally:
        ui.close()
    request['_stage'] = 'verifying the dialog closed'
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        current = observe(request['targetId'])
        if not current.get('interruption') and current.get('chatIdentityVerified') is True:
            return {'completed': True, 'action': 'dismiss_notice', 'interruptionId': expected['interruptionId'], 'identity': request['targetId'], 'observation': current}
        time.sleep(.25)
    raise RuntimeError('The close action was attempted but dismissal was not verified. Vanta must not click it again automatically.')

def main():
    request = {}
    try:
        request = json.loads(sys.stdin.read())
        action = request.get('action')
        result = discover() if action == 'discover' else observe(request['targetId']) if action == 'observe' else send(request) if action == 'send' else dismiss_notice(request) if action == 'dismiss_notice' else refresh_observation(request) if action == 'refresh_observation' else None
        if result is None:
            raise RuntimeError('Unknown Codex chat control action.')
        print(json.dumps({'ok': True, 'result': result}, ensure_ascii=False))
    except Exception as error:
        detail = str(error) + (' While ' + request['_stage'] + '.' if request.get('_stage') else '')
        print(json.dumps({'ok': False, 'error': detail, 'uncertain': bool(request.get('_inputStarted')), **({'observation': request['_observation']} if request.get('_observation') and not request.get('_inputStarted') else {})}, ensure_ascii=False))
        sys.exit(1)

if __name__ == '__main__':
    main()
