import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import ast
import shutil
import subprocess
import sys
from types import SimpleNamespace

module_path = Path(__file__).resolve().parents[1] / 'tools' / 'integration-workers' / 'coding' / 'worker_checkpoint.py'
spec = importlib.util.spec_from_file_location('worker_checkpoint', module_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='vanta-python-checkpoint-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.workspace = self.root / 'workspace'
        self.workspace.mkdir()
        self.inputs = {'id': 'fixture-job', 'workspace': str(self.workspace), 'stateDir': str(self.root / 'state')}
        self.journal = module.WorkerCheckpoint(self.inputs, lambda _: None)

    def test_pending_is_durable_before_execution_and_hashes_after_success(self):
        operation = self.journal.begin('file_editor', {'path': 'example.txt'}, 'write', ['example.txt'])
        persisted = json.loads((self.root / 'state/checkpoint.json').read_text())
        self.assertEqual(persisted['pending'][0]['operationId'], operation)
        (self.workspace / 'example.txt').write_text('result')
        self.journal.complete(operation)
        self.assertEqual(self.journal.state['files'][0]['size'], 6)
        self.assertEqual(len(self.journal.state['files'][0]['sha256']), 64)
        self.assertFalse(self.journal.state['pending'])

    def test_failed_mutation_stays_uncertain(self):
        operation = self.journal.begin('terminal', {'command': 'synthetic'}, 'command')
        self.journal.complete(operation, False)
        self.assertEqual(self.journal.state['pending'][0]['status'], 'uncertain')
        self.assertFalse(self.journal.state['completed'])

    def test_resume_blocks_same_mutation_but_allows_unfinished_read(self):
        args = {'path': 'example.txt'}
        operation = self.journal.begin('file_editor', args, 'write', ['example.txt'])
        (self.workspace / 'example.txt').write_text('result')
        self.journal.complete(operation)
        self.journal.begin('read', {}, 'read')
        resumed = module.WorkerCheckpoint({**self.inputs, 'id': 'second', 'stateDir': str(self.root / 'second'), 'recovery': {'checkpoint': self.journal.state}}, lambda _: None)
        self.assertFalse(resumed.state['pending'])
        with self.assertRaisesRegex(ValueError, 'replay'):
            resumed.begin('file_editor', args, 'write', ['example.txt'])

    def test_path_escape_never_starts(self):
        with self.assertRaises(ValueError):
            self.journal.begin('write', {}, 'write', ['../outside.txt'])
        self.assertFalse(self.journal.state['pending'])

    def test_failed_read_has_auditable_receipt_and_can_resume(self):
        operation = self.journal.begin('view', {}, 'read')
        self.journal.complete(operation, False)
        self.assertFalse(self.journal.state['pending'])
        self.assertEqual(self.journal.state['completed'][0]['operationId'], operation)
        self.assertEqual(self.journal.state['completed'][0]['status'], 'failed')
        self.assertFalse(self.journal.state['completed'][0]['success'])

    def test_terminal_success_requires_non_timeout_zero_exit_and_no_error(self):
        for is_error, timeout, exit_code, expected in [(False, False, 0, True), (True, False, 0, False), (False, True, 0, False), (False, False, None, False), (False, False, 1, False)]:
            self.assertEqual(module.terminal_succeeded(SimpleNamespace(is_error=is_error, timeout=timeout, exit_code=exit_code)), expected)

    def test_worker_loads_its_exact_sibling_under_isolated_python(self):
        worker = module_path.with_name('openhands-worker.py')
        source = worker.read_text(encoding='utf-8')
        first_function = next(node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef))
        bootstrap = '\n'.join(source.splitlines()[:first_function.lineno - 1])
        trusted = self.root / 'trusted'
        trusted.mkdir()
        shutil.copyfile(module_path, trusted / 'worker_checkpoint.py')
        (self.workspace / 'worker_checkpoint.py').write_text("raise AssertionError('Untrusted workspace import')")
        script = trusted / 'openhands-worker.py'
        script.write_text(bootstrap + '\nassert sys.flags.isolated == 1\nassert str(Path.cwd()) not in sys.path\nassert WorkerCheckpoint.__module__ == "vanta_worker_checkpoint"\nprint("isolated sibling loaded")\n', encoding='utf-8')
        result = subprocess.run([sys.executable, '-I', '-u', str(script)], cwd=self.workspace, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), 'isolated sibling loaded')


if __name__ == '__main__':
    unittest.main()
