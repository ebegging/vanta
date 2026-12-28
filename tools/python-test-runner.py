"""Run real project tests with bounded, project-local discovery and execution evidence.

This trusted launcher does not add tests, package marker files, or dependencies.
Application test code runs only when Vanta's Run permission authorizes this tool.
"""
from __future__ import annotations

import argparse
import ast
import configparser
import hashlib
import importlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import traceback
import unittest

EXCLUDED = {"node_modules", "__pycache__", "dist", "build", "site-packages"}
MAX_ENTRIES = 15000
MAX_TEST_FILES = 1500


class DiscoveryIssue(Exception):
    pass


def linked(path: Path) -> bool:
    return path.is_symlink() or bool(getattr(os.path, "isjunction", lambda _path: False)(path))


def runtime_directory(path: Path) -> bool:
    return path.is_dir() and (path / "pyvenv.cfg").is_file()


def local_path(root: Path, path: Path) -> bool:
    try:
        relative = path.absolute().relative_to(root)
        current = root
        for part in relative.parts:
            if part in ("", ".", "..") or part.startswith(".") or part.lower() in EXCLUDED:
                return False
            current = current / part
            if linked(current):
                return False
            if runtime_directory(current):
                return False
        resolved = path.resolve()
        return resolved == root or root in resolved.parents
    except (OSError, ValueError):
        return False


def source_files(root: Path) -> list[Path]:
    found, pending, entries = [], [(root, 0)], 0
    while pending:
        directory, depth = pending.pop()
        if depth > 32:
            raise DiscoveryIssue("Test discovery exceeded 32 directory levels; configure a smaller project test layout.")
        for item in sorted(directory.iterdir(), key=lambda entry: entry.name):
            entries += 1
            if entries > MAX_ENTRIES:
                raise DiscoveryIssue("Test discovery exceeded 15,000 project entries; move dependency/build directories outside the source test tree.")
            if item.name.startswith('.') or item.name.lower() in EXCLUDED:
                continue
            if linked(item) and (item.is_dir() or item.suffix.lower() == '.py' or item.name.lower() in ('test', 'tests')):
                raise DiscoveryIssue("Test discovery cannot follow this linked source/test path: " + str(item.relative_to(root)) + ". Move the real tests into the project or configure a regular local test layout.")
            if not local_path(root, item):
                continue
            if item.is_dir():
                pending.append((item, depth + 1))
            elif item.is_file() and item.suffix.lower() == ".py":
                found.append(item)
    return sorted(found)


def test_filename(file: Path) -> bool:
    return file.name.startswith("test") and file.suffix == ".py" or file.name.endswith("_test.py")


def module_test_hook(tree) -> bool:
    class Bindings(ast.NodeVisitor):
        found = False
        def visit_FunctionDef(self, node):
            self.found |= node.name in ('load_tests', '__getattr__')
        visit_AsyncFunctionDef = visit_FunctionDef
        def visit_ClassDef(self, node):
            self.found |= node.name == 'load_tests'
        def visit_ImportFrom(self, node):
            self.found |= any((alias.asname or alias.name) == 'load_tests' for alias in node.names)
        visit_Import = visit_ImportFrom
        def visit_Name(self, node):
            self.found |= node.id == 'load_tests' and isinstance(node.ctx, ast.Store)
    bindings = Bindings()
    for node in tree.body:
        bindings.visit(node)
    return bindings.found


def config_framework(root: Path) -> tuple[str, list[str]]:
    manifest = root / "vanta.project.json"
    setting = "auto"
    if manifest.exists():
        if linked(manifest):
            raise DiscoveryIssue("The project metadata file must not be a symbolic link or junction.")
        data = json.loads(manifest.read_text(encoding="utf-8-sig"))
        setting = data.get("pythonTestFramework", "auto")
        if setting not in ("auto", "unittest", "pytest"):
            raise DiscoveryIssue("pythonTestFramework must be auto, unittest, or pytest in vanta.project.json.")
    configs = []
    for name in ("pytest.ini", ".pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg"):
        file = root / name
        if not file.is_file():
            continue
        if linked(file):
            raise DiscoveryIssue("Pytest configuration must stay in regular project files, not links.")
        text = file.read_text(encoding="utf-8-sig")
        if name in ("pytest.ini", ".pytest.ini") or name == "pyproject.toml" and re.search(r"^\s*\[tool\.pytest(?:\.ini_options)?\]", text, re.M):
            configs.append(name)
        elif name in ("tox.ini", "setup.cfg"):
            parser = configparser.ConfigParser(interpolation=None)
            parser.read_string(text)
            if parser.has_section("pytest" if name == "tox.ini" else "tool:pytest"):
                configs.append(name)
    return setting, configs


def choose_framework(root: Path, sources: list[Path]) -> tuple[str | None, list[Path], str]:
    override, configs = config_framework(root)
    candidates, unittest_style, pytest_style, parse_errors = [], False, False, False
    for file in sources:
        if not test_filename(file) and file.name != "__init__.py":
            continue
        if file.stat().st_size > 1000000:
            raise DiscoveryIssue(f"Candidate test file is larger than 1 MB: {file.relative_to(root)}")
        try:
            tree = ast.parse(file.read_bytes(), filename=str(file))
        except (SyntaxError, UnicodeError):
            if test_filename(file):
                candidates.append(file)
                parse_errors = True
            continue
        hook = module_test_hook(tree)
        if not test_filename(file) and not hook:
            continue
        candidates.append(file)
        imports = {alias.asname or alias.name: alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
        testcase_names = {alias.asname or alias.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module in ("unittest", "unittest.case") for alias in node.names if alias.name == "TestCase"}
        def testcase(node):
            return isinstance(node, ast.Name) and node.id in testcase_names or isinstance(node, ast.Attribute) and node.attr == "TestCase" and isinstance(node.value, ast.Name) and imports.get(node.value.id) == "unittest"
        classes = [node for node in tree.body if isinstance(node, ast.ClassDef)]
        has_unittest = hook or any(any(testcase(base) for base in node.bases) for node in classes) or any(isinstance(node, ast.ImportFrom) and (node.module or '').split('.')[0] == 'unittest' or isinstance(node, ast.Import) and any(alias.name.split('.')[0] == 'unittest' for alias in node.names) for node in ast.walk(tree))
        unittest_style |= has_unittest
        pytest_style |= any(isinstance(node, (ast.Import, ast.ImportFrom)) and (getattr(node, "module", "") or "").split(".")[0] == "pytest" or isinstance(node, ast.Import) and any(alias.name.split(".")[0] == "pytest" for alias in node.names) for node in ast.walk(tree))
        pytest_style |= any(isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("test_") for node in tree.body)
        pytest_style |= any(node.name.startswith("Test") and (not node.bases or all(isinstance(base, ast.Name) and base.id == 'object' for base in node.bases)) and any(isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and item.name.startswith("test_") for item in node.body) for node in classes)
    if len(candidates) > MAX_TEST_FILES:
        raise DiscoveryIssue("More than 1,500 candidate test files were found; configure a smaller project test layout.")
    if override != "auto":
        return override, candidates, "Explicit project pythonTestFramework setting."
    if configs or pytest_style:
        return "pytest", candidates, "Project pytest configuration or pytest-style tests detected."
    if unittest_style or parse_errors:
        return "unittest", candidates, "unittest TestCase/load_tests layout detected." if unittest_style else "Import the candidate tests to report their actual syntax errors."
    if candidates:
        raise DiscoveryIssue("Candidate test files contain no recognizable unittest TestCase/load_tests or pytest-style tests. Select pythonTestFramework explicitly for a supported layout; custom runners need explicit project support.")
    return None, [], "No supported Python test files were found."


def report_base(framework=None):
    return dict(schema=1, framework=framework, status="failed", collected=0, testsRun=0, executed=0, passed=0, failed=0, errors=0, skipped=0, expectedFailures=0, unexpectedSuccesses=0, collectionErrors=0, collectionSkipped=0, caseSkipped=0, deselected=0, files=[], skipReasons=[], functionalityVerified=False)


def module_identity(root: Path, file: Path) -> tuple[str, bool]:
    parts = [] if file.name == "__init__.py" else [file.stem]
    parent = file.parent
    while parent != root and (parent / "__init__.py").is_file() and local_path(root, parent / "__init__.py"):
        parts.insert(0, parent.name)
        parent = parent.parent
    if parent == root and parts and all(part.isidentifier() for part in parts):
        return ".".join(parts), True
    return "_vanta_test_" + hashlib.sha256(str(file.relative_to(root)).encode()).hexdigest()[:24], False


def run_unittest(root: Path, files: list[Path], report: dict) -> int:
    sys.path.insert(0, str(root))
    loader, suite = unittest.TestLoader(), unittest.TestSuite()
    hooks, collection_errors, collection_skipped = [], 0, 0
    for file in files:
        if any(directory in file.parents and file != directory / '__init__.py' for directory in hooks):
            continue
        try:
            if not local_path(root, file):
                raise DiscoveryIssue("A test path changed or left the project during discovery: " + str(file))
            name, packaged = module_identity(root, file)
            if packaged:
                module = importlib.import_module(name)
                if Path(module.__file__).resolve() != file.resolve():
                    raise ImportError(f"Test module {name} resolved to another file; use an unambiguous package layout.")
            else:
                if str(file.parent) not in sys.path:
                    sys.path.append(str(file.parent))
                spec = importlib.util.spec_from_file_location(name, file)
                if spec is None or spec.loader is None:
                    raise ImportError("No Python source loader is available for " + str(file))
                module = importlib.util.module_from_spec(spec)
                sys.modules[name] = module
                spec.loader.exec_module(module)
            before = len(loader.errors)
            if file.name == "__init__.py":
                loader._loading_packages.add(name)
                if getattr(module, 'load_tests', None) is not None:
                    hooks.append(file.parent)
            try:
                tests = loader.loadTestsFromModule(module, pattern="test*.py")
            finally:
                loader._loading_packages.discard(name)
            if len(loader.errors) != before:
                for error in loader.errors[before:]:
                    print(error, file=sys.stderr)
                collection_errors += len(loader.errors) - before
            else:
                suite.addTests(tests)
        except unittest.SkipTest as error:
            collection_skipped += 1
            reason = str(file.relative_to(root)) + ': ' + str(error)
            report['skipReasons'].append(reason)
            print('SKIPPED MODULE: ' + reason, file=sys.stderr)
        except (Exception, SystemExit):
            collection_errors += 1
            traceback.print_exc()
    report["collected"] = suite.countTestCases()
    class EvidenceResult(unittest.TextTestResult):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.serial, self.active = 0, None
            self.case_passed, self.case_failed, self.case_errors, self.case_skipped, self.case_expected, self.case_unexpected = (set() for _ in range(6))
        def token(self, test):
            return self.active[1] if self.active and self.active[0] is test else ('fixture', str(test))
        def startTest(self, test):
            self.serial += 1
            self.active = (test, self.serial)
            super().startTest(test)
        def stopTest(self, test):
            super().stopTest(test)
            self.active = None
        def addSuccess(self, test):
            self.case_passed.add(self.token(test));super().addSuccess(test)
        def addFailure(self, test, error):
            self.case_failed.add(self.token(test));super().addFailure(test, error)
        def addError(self, test, error):
            self.case_errors.add(self.token(test));super().addError(test, error)
        def addSkip(self, test, reason):
            self.case_skipped.add(self.token(test));super().addSkip(test, reason)
        def addExpectedFailure(self, test, error):
            self.case_expected.add(self.token(test));super().addExpectedFailure(test, error)
        def addUnexpectedSuccess(self, test):
            self.case_unexpected.add(self.token(test));super().addUnexpectedSuccess(test)
        def addSubTest(self, test, subtest, error):
            if error is not None:
                (self.case_failed if issubclass(error[0], test.failureException) else self.case_errors).add(self.token(test))
            super().addSubTest(test, subtest, error)
    result = unittest.TextTestRunner(verbosity=2, resultclass=EvidenceResult).run(suite)
    skipped_cases = sum(isinstance(token, int) for token in result.case_skipped)
    report.update(testsRun=result.testsRun, executed=max(0, result.testsRun - skipped_cases), passed=len(result.case_passed), failed=len(result.case_failed), errors=len(result.case_errors) + collection_errors, skipped=len(result.case_skipped) + collection_skipped, caseSkipped=skipped_cases, collectionSkipped=collection_skipped, expectedFailures=len(result.case_expected), unexpectedSuccesses=len(result.case_unexpected), collectionErrors=collection_errors, failureEvents=len(result.failures), errorEvents=len(result.errors) + collection_errors)
    return classify(report, result.wasSuccessful() and not collection_errors)


def run_pytest(root: Path, report: dict) -> int:
    try:
        import pytest
    except ImportError:
        report.update(status="needs_setup", message="This project uses pytest, but pytest is not installed for the selected Python runtime.", guidance="Add pytest to the project's test dependencies and run site_install, or install it explicitly in the selected Python environment. No tests were executed.")
        return 3
    sys.path.insert(0, str(root))
    class Evidence:
        def __init__(self):
            self.reports, self.collection_errors, self.files, self.deselected, self.collection_skipped = {}, 0, set(), 0, 0
        @pytest.hookimpl(tryfirst=True)
        def pytest_ignore_collect(self, collection_path, config):
            if not local_path(root, Path(collection_path)):
                return True
            return None
        def pytest_configure(self, config):
            if config.inipath and not (Path(config.inipath).parent == root and not linked(Path(config.inipath))):
                raise pytest.UsageError("Pytest selected configuration outside this project; add a project-local pytest configuration.")
            for argument in config.args:
                target = str(argument).split("::", 1)[0]
                path = Path(target)
                if not path.is_absolute():
                    path = root / path
                if not local_path(root, path):
                    raise pytest.UsageError("Pytest collection arguments must stay inside the project and outside linked/dependency folders: " + target)
            report["configuration"] = str(config.inipath.relative_to(root)) if config.inipath else None
        def pytest_collectreport(self, report):
            if report.failed:
                self.collection_errors += 1
            if report.skipped:
                self.collection_skipped += 1
                globals_report['skipReasons'].append(str(report.longrepr))
        def pytest_collection_finish(self, session):
            report["collected"] = len(session.items) + self.deselected
            for item in session.items:
                file = Path(item.path)
                if not local_path(root, file):
                    raise pytest.UsageError("Collected test left the project: " + str(file))
                self.files.add(file.relative_to(root).as_posix())
        def pytest_deselected(self, items):
            self.deselected += len(items)
        def pytest_runtest_logreport(self, report):
            self.reports.setdefault(report.nodeid, {})[report.when] = report
    globals_report = report
    evidence = Evidence()
    exit_code = int(pytest.main(["--rootdir", str(root), "--confcutdir", str(root), "-ra"], plugins=[evidence]))
    passed = failed = skipped = errors = expected = unexpected = executed = 0
    for phases in evidence.reports.values():
        call = phases.get("call")
        phase_errors = [item for phase, item in phases.items() if phase != "call" and item.failed]
        errors += len(phase_errors)
        if call:
            executed += 1
            if getattr(call, "wasxfail", None):
                expected += int(call.skipped)
                unexpected += int(call.passed)
            elif call.failed:
                failed += 1
            elif call.passed and not phase_errors:
                passed += 1
        if any(item.skipped and not getattr(item, "wasxfail", None) for item in phases.values()):
            skipped += 1
    report.update(testsRun=len(evidence.reports), executed=max(0, len(evidence.reports) - skipped), passed=passed, failed=failed, skipped=skipped + evidence.collection_skipped, caseSkipped=skipped, collectionSkipped=evidence.collection_skipped, errors=errors + evidence.collection_errors, expectedFailures=expected, unexpectedSuccesses=unexpected, collectionErrors=evidence.collection_errors, deselected=evidence.deselected, files=sorted(evidence.files)[:200], frameworkExitCode=exit_code)
    if exit_code in (2, 3, 4) and not report["errors"]:
        report["errors"] = 1
        report["collectionErrors"] = 1
    return classify(report, exit_code in (0, 5))


def classify(report: dict, framework_success: bool) -> int:
    if not framework_success or report["failed"] or report["errors"] or report["unexpectedSuccesses"]:
        report.update(status="failed", message="Python test execution or collection failed. Inspect the original test output and fix the reported cause.")
        return 1
    if not report["executed"] and report["skipped"]:
        report.update(status="all_skipped", message="No test case executed: all selected cases were skipped.", guidance="Resolve the recorded skip prerequisites and rerun the actual tests. Skips do not verify feature behavior.")
        return 2
    if not report["collected"] or not report["testsRun"]:
        report.update(status="no_tests", message="No Python tests were executed; feature behavior is unverified.", guidance="Inspect the real test files and project framework configuration. Correct discovery or implement missing behavior tests; do not add placeholder tests or claim a passing test run.")
        return 2
    if not report["passed"]:
        report.update(status="all_skipped", message="No test case passed: all cases were skipped, expected failures, or otherwise unverified.", guidance="Resolve the recorded skip/expected-failure prerequisites and rerun the actual tests. Skips do not verify feature behavior.")
        return 2
    report.update(status="passed", message="The recorded Python test cases passed. Their coverage does not establish that every feature works.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    parser.add_argument("--nonce", required=True)
    parser.add_argument("--plan", action='store_true')
    args = parser.parse_args()
    report, exit_code = report_base(), 4
    try:
        supplied = Path(args.project).absolute()
        if linked(supplied) or not supplied.is_dir():
            raise DiscoveryIssue("The Python test project must be a regular existing directory.")
        root = supplied.resolve()
        os.chdir(root)
        framework, files, reason = choose_framework(root, source_files(root))
        report.update(framework=framework, selection=reason, files=[file.relative_to(root).as_posix() for file in files[:200]])
        if args.plan:
            report.update(status='planned', hasTests=framework is not None or bool(files))
            exit_code = 0
        elif framework == "unittest":
            exit_code = run_unittest(root, files, report)
        elif framework == "pytest":
            exit_code = run_pytest(root, report)
        else:
            exit_code = classify(report, True)
    except (DiscoveryIssue, OSError, ValueError, configparser.Error) as error:
        report.update(status="needs_input", message=str(error), guidance="Inspect the project test layout and set pythonTestFramework to auto, unittest, or pytest in vanta.project.json when the framework cannot be inferred. No passing test result is claimed.")
        exit_code = 4
    except (Exception, SystemExit):
        traceback.print_exc()
        report.update(status="failed", errors=max(1, report["errors"]), message="The Python test runner failed before it could complete execution. Inspect the preserved traceback.")
        exit_code = 1
    report["runnerExitCode"] = exit_code
    print("\nVANTA_TEST_RESULT:" + args.nonce + ":" + json.dumps(report, ensure_ascii=True), flush=True)
    return exit_code


if __name__ == "__main__":
    # A same-size edit within one timestamp tick can otherwise reuse stale pyc.
    # Read current source without deleting any project's bytecode caches.
    import tempfile
    with tempfile.TemporaryDirectory(prefix="vanta-test-bytecode-") as bytecode:
        sys.pycache_prefix = bytecode
        sys.dont_write_bytecode = True
        raise SystemExit(main())
