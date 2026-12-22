"""Durable receipts for actual SDK operations; never stores tool arguments or secrets."""
import copy
import hashlib
import json
import os
from pathlib import Path
import threading
from datetime import datetime, timezone
from uuid import uuid4


def terminal_succeeded(observation):
    return not observation.is_error and not observation.timeout and observation.exit_code == 0


class WorkerCheckpoint:
    def __init__(self, inputs, emit):
        self.root = Path(inputs['workspace']).resolve()
        self.directory = Path(inputs['stateDir'])
        self.emit = emit
        self.lock = threading.RLock()
        self.previous = (inputs.get('recovery') or {}).get('checkpoint') or {}
        if any(item.get('effect') != 'read' for item in self.previous.get('pending', [])):
            raise ValueError('Recovery contains unfinished operations; inspect effects first.')
        self.state = {'schema': 1, 'jobId': inputs['id'], 'workspace': str(self.root), 'sequence': 0,
                      'completed': copy.deepcopy(self.previous.get('completed', [])), 'pending': [],
                      'files': copy.deepcopy(self.previous.get('files', []))}
        self.save()

    def save(self):
        self.state['sequence'] += 1
        self.state['updatedAt'] = datetime.now(timezone.utc).isoformat()
        self.directory.mkdir(parents=True, exist_ok=True)
        temp = self.directory / ('checkpoint.' + str(uuid4()) + '.tmp')
        with temp.open('x', encoding='utf-8') as stream:
            json.dump(self.state, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, self.directory / 'checkpoint.json')
        self.emit({'type': 'checkpoint', 'checkpoint': copy.deepcopy(self.state)})

    def relative(self, filename):
        target = self.root / filename
        resolved = target.resolve()
        if not resolved.is_relative_to(self.root) or resolved == self.root or target.is_symlink():
            raise ValueError('Checkpoint path leaves workspace or is not a regular original.')
        return target.relative_to(self.root).as_posix()

    def begin(self, name, args, effect='unknown', paths=None):
        with self.lock:
            if len(self.state['completed']) + len(self.state['pending']) >= 5000:
                raise ValueError('Checkpoint receipt capacity reached; no operation started.')
            digest = hashlib.sha256(json.dumps([name, args], sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
            if effect != 'read' and any(item.get('success') is True and item.get('name') == name and item.get('argumentHash') == digest for item in self.previous.get('completed', [])):
                raise ValueError('Recovery refused to replay a completed mutation. Inspect current files and continue the unfinished step.')
            operation = {'operationId': str(uuid4()), 'name': name, 'effect': effect, 'argumentHash': digest,
                         'paths': list(dict.fromkeys(self.relative(p) for p in (paths or []))), 'status': 'running'}
            self.state['pending'].append(operation)
            self.save()
            self.emit({'type': 'tool', **operation, 'message': name + ' started'})
            return operation['operationId']

    def complete(self, operation_id, success=True):
        with self.lock:
            operation = next(item for item in self.state['pending'] if item['operationId'] == operation_id)
            if success:
                for filename in operation['paths']:
                    relative = self.relative(filename)
                    target = self.root / relative
                    receipt = {'path': relative, 'exists': target.exists()}
                    if target.exists():
                        if not target.is_file():
                            raise ValueError('Checkpoint target is not a regular file.')
                        contents = target.read_bytes()
                        receipt.update(size=len(contents), sha256=hashlib.sha256(contents).hexdigest())
                    self.state['files'] = [f for f in self.state['files'] if f['path'] != relative] + [receipt]
                self.state['pending'].remove(operation)
                self.state['completed'].append({**operation, 'status': 'completed', 'success': True})
            elif operation['effect'] == 'read':
                self.state['pending'].remove(operation)
                self.state['completed'].append({**operation, 'status': 'failed', 'success': False})
            else:
                operation['status'] = 'uncertain'
            self.save()
            self.emit({'type': 'tool', **operation, 'status': 'completed' if success else 'failed', 'success': success,
                       'message': operation['name'] + (' completed' if success else ' failed; effects require inspection')})

    def recovery_instruction(self):
        if not self.previous:
            return ''
        return '\nRecovery receipts describe previous work, not new execution. Inspect current files and continue only the unfinished objective. Do not repeat completed mutations. ' + json.dumps({'completed': self.previous.get('completed', []), 'files': self.previous.get('files', [])})
