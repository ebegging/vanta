import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, cp, readFile, writeFile, lstat, rm } from 'node:fs/promises';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const probe = process.platform === 'win32'
  ? spawnSync('py.exe', ['-3', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8', windowsHide: true })
  : spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
const python = probe.status === 0 ? probe.stdout.trim() : null;
const call = (name, args) => ({ function: { name, arguments: args } });
const marker = "from pathlib import Path\nPath('application-imported.txt').write_text('must not run during inspection')\n";

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

// All models, source trees and process markers are local throwaway fixtures.
// No Playwright package, browser launch, user profile or retailer is required.
async function fixture(t) {
  if (!python) { t.skip('Python 3 is unavailable for static-analysis fixtures.'); return null; }
  const root = await mkdtemp(path.join(tmpdir(), 'vanta-python-api-'));
  for (const file of ['server.mjs', 'package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs']) await cp(path.join(sourceRoot, file), path.join(root, file));
  for (const folder of ['public', 'tools']) await cp(path.join(sourceRoot, folder), path.join(root, folder), { recursive: true });
  let planned = []; const requests = [];
  const mock = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:14b' }] }));
    if (req.url === '/api/ps') return res.end('{"models":[]}');
    if (req.url !== '/api/chat') { res.statusCode = 404; return res.end('{}'); }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body);
    const calls = body.messages.some(message => message.role === 'tool') ? [] : planned;
    res.setHeader('content-type', 'application/x-ndjson');
    res.end(JSON.stringify({ message: { role: 'assistant', content: calls.length ? '' : 'Recorded the actual static Python checks.', ...(calls.length ? { tool_calls: calls } : {}) }, done: true, prompt_eval_count: 10, eval_count: 10 }) + '\n');
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + await freePort();
  const app = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, VANTA_HOME: root, VANTA_SOURCE_ROOT: root, VANTA_PUBLIC_ROOT: path.join(root, 'public'), VANTA_NODE_BINARY: process.execPath, VANTA_PYTHON: python, OPENAI_API_KEY: '', OPEN_BROWSER: '0', PORT: new URL(base).port, OLLAMA_BASE: 'http://127.0.0.1:' + mock.address().port },
  });
  let logs = ''; app.stdout.on('data', value => logs += value); app.stderr.on('data', value => logs += value);
  async function api(route, method = 'GET', body) {
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = null; }
    return { status: response.status, data, text };
  }
  t.after(async () => {
    if (app.exitCode === null) { app.kill('SIGTERM'); await Promise.race([new Promise(resolve => app.once('exit', resolve)), wait(2000)]); }
    mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve));
    assert.equal(path.dirname(path.resolve(root)).toLowerCase(), path.resolve(tmpdir()).toLowerCase());
    assert.ok(path.basename(root).startsWith('vanta-python-api-'));
    assert.equal((await lstat(root)).isSymbolicLink(), false);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  let ready = false;
  for (let i = 0; i < 100; i++) { try { if ((await api('/api/teams')).status === 200) { ready = true; break; } } catch {} await wait(50); }
  assert.ok(ready, logs);
  async function project(name, files = {}) {
    const folder = path.join(root, 'projects', name); await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'vanta.project.json'), JSON.stringify({ version: 1, projectType: 'python' }));
    for (const [file, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
      await writeFile(path.join(folder, file), content);
    }
    return folder;
  }
  async function tools(calls, permissions = {}) {
    planned = calls; requests.length = 0;
    const created = await api('/api/sessions', 'POST', { model: 'qwen3:14b' }); assert.equal(created.status, 201, created.text);
    const id = created.data.session.id;
    const response = await api('/api/sessions/' + id + '/messages', 'POST', { content: 'Inspect the isolated Python API fixture.', model: 'qwen3:14b', agent: true, run: true, computer: true, web: false, cloudMode: 'local', systemInstructions: 'Use a single agent for this request.', ...permissions });
    assert.equal(response.status, 200, response.text);
    const results = requests.at(-1)?.messages.filter(message => message.role === 'tool').map(message => ({ name: message.tool_name, value: JSON.parse(message.content) })) || [];
    return { results, saved: (await api('/api/sessions/' + id)).data.session.messages.at(-1), text: response.text };
  }
  return { root, project, tools };
}

function rejected(value) {
  assert.equal(value?.status, 'needs_correction', JSON.stringify(value));
  assert.equal(value.success, false); assert.equal(value.recoverable, true);
  assert.match(value.diagnostics, /playwright|Browser|BrowserContext|Page|Locator/i);
  assert.match(value.diagnostics, /sync_playwright|async_playwright|new_context|new_page|launch|locator/i);
}

test('Python writes reject the reported Playwright constructor mistake without saving or executing it', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('direct-wrapper', { 'main.py': "print('original valid source')\n" });
  const bad = marker + 'from playwright.sync_api import Playwright\npw = Playwright().start()\n';
  const written = await f.tools([call('site_write', { project: 'direct-wrapper', file: 'main.py', content: bad })]);
  rejected(written.results[0]?.value);
  assert.equal(await readFile(path.join(folder, 'main.py'), 'utf8'), "print('original valid source')\n");
  assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
  const absent = await f.tools([call('site_write', { project: 'direct-wrapper', file: 'new_engine.py', content: bad })]);
  rejected(absent.results[0]?.value);
  assert.equal(await lstat(path.join(folder, 'new_engine.py')).catch(() => null), null);
});

test('Python aliases and sync/async wrapper constructors receive the same recoverable correction', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('wrapper-aliases', { 'main.py': 'pass\n' });
  const cases = [
    'from playwright.sync_api import Playwright as PW\nPW().start()\n',
    'import playwright.sync_api as pw\npw.Playwright().start()\n',
    'from playwright import sync_api as pw\npw.Playwright()\n',
    'import playwright.sync_api\nplaywright.sync_api.Playwright()\n',
    'from playwright.async_api import Playwright\nPlaywright()\n',
    ...['Browser', 'BrowserContext', 'Page', 'Locator'].map(name => `from playwright.sync_api import ${name}\n${name}()\n`),
  ];
  for (const content of cases) {
    const result = await f.tools([call('site_write', { project: 'wrapper-aliases', file: 'main.py', content })]);
    rejected(result.results[0]?.value);
    assert.equal(await readFile(path.join(folder, 'main.py'), 'utf8'), 'pass\n');
  }
});

test('exact patches and Computer writes cannot bypass Python API validation', async t => {
  const f = await fixture(t); if (!f) return;
  const original = 'from playwright.sync_api import Playwright, sync_playwright\npw = sync_playwright().start()\n';
  const folder = await f.project('guarded-edits', { 'main.py': original });
  const patch = await f.tools([call('site_patch', { project: 'guarded-edits', file: 'main.py', search: 'sync_playwright().start()', replacement: 'Playwright().start()' })]);
  rejected(patch.results[0]?.value);
  const computer = await f.tools([call('file_write', { file: 'guarded-edits/main.py', content: 'from playwright.sync_api import Playwright\nPlaywright()\n' })]);
  rejected(computer.results[0]?.value);
  assert.equal(await readFile(path.join(folder, 'main.py'), 'utf8'), original);
});

test('public factories, own classes, shadowed imports and text mentions remain valid source', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('valid-python', { 'main.py': 'pass\n' });
  const cases = [
    marker + 'from playwright.sync_api import sync_playwright\ndef start():\n    return sync_playwright().start()\n',
    marker + 'from playwright.async_api import async_playwright\nasync def start():\n    return await async_playwright().start()\n',
    'class Playwright:\n    def start(self):\n        return self\npw = Playwright().start()\n',
    'from playwright.sync_api import Playwright as PW\nclass PW:\n    pass\nPW()\n',
    'import playwright.sync_api as pw\nclass Local:\n    def Playwright(self):\n        return None\npw = Local()\npw.Playwright()\n',
    'from playwright.sync_api import Playwright\ndef factory(Playwright):\n    return Playwright()\n',
    'from playwright.sync_api import Playwright\ndef factory():\n    Playwright = lambda: object()\n    return Playwright()\n',
    '# from playwright.sync_api import Playwright\n# Playwright().start()\nexample = "Playwright().start()"\n',
    'from playwright.sync_api import Page\ndef wrap(implementation):\n    return Page(implementation)\n',
  ];
  for (const content of cases) {
    const result = await f.tools([call('site_write', { project: 'valid-python', file: 'main.py', content })]);
    assert.ok(result.results[0]?.value.success !== false && !result.results[0]?.value.error, JSON.stringify(result.results));
    assert.equal(await readFile(path.join(folder, 'main.py'), 'utf8'), content);
    assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
  }
});

test('Python launches inspect local imported engine modules before any application import or startup', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('imported-engine', {
    'main.py': marker + 'from bot.engine import CartBot\nCartBot().run()\n',
    'bot/__init__.py': '',
    'bot/engine.py': 'from playwright.sync_api import Playwright\nclass CartBot:\n    def run(self):\n        self._pw = Playwright().start()\n',
  });
  for (const [name, script] of [['site_task', 'run'], ['site_task', 'start'], ['site_dev_start', undefined]]) {
    const result = await f.tools([call(name, { project: 'imported-engine', ...(script ? { script } : {}) })]);
    const value = result.results[0]?.value;
    assert.equal(value?.status, 'needs_setup', JSON.stringify(result.results));
    assert.equal(value.recoverable, true); assert.equal(value.success, false); assert.equal(value.launched, false);
    assert.match(value.diagnostics, /engine\.py/);
    assert.match(value.diagnostics, /sync_playwright/);
    assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
  }
});

test('a valid public factory can run against an offline Playwright stub and clean up its resources', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('factory-runtime', {
    'main.py': `import json
from pathlib import Path
from playwright.sync_api import sync_playwright, events
pw = sync_playwright().start()
browser = None
try:
    browser = pw.chromium.launch(headless=True)
finally:
    if browser is not None:
        browser.close()
    pw.stop()
Path('factory-events.json').write_text(json.dumps(events))
`,
    'playwright/__init__.py': '',
    'playwright/sync_api.py': `events = []
class OfflineBrowser:
    def close(self):
        events.append('browser.close')
class OfflineChromium:
    def launch(self, **options):
        events.append('chromium.launch')
        return OfflineBrowser()
class OfflineRuntime:
    def __init__(self):
        self.chromium = OfflineChromium()
    def stop(self):
        events.append('runtime.stop')
class OfflineManager:
    def start(self):
        events.append('manager.start')
        return OfflineRuntime()
def sync_playwright():
    return OfflineManager()
`,
  });
  const result = await f.tools([call('site_task', { project: 'factory-runtime', script: 'run' })]);
  assert.equal(result.results[0]?.value.success, true, JSON.stringify(result.results));
  assert.equal(result.results[0].value.exitCode, 0);
  assert.deepEqual(JSON.parse(await readFile(path.join(folder, 'factory-events.json'), 'utf8')), ['manager.start', 'chromium.launch', 'browser.close', 'runtime.stop']);
});

test('Python check reports imported API misuse and syntax errors without executing application imports', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('python-static-check', {
    'main.py': marker + 'from engine import start\nstart()\n',
    'engine.py': 'from playwright.async_api import Playwright as PW\ndef start():\n    return PW()\n',
  });
  const api = await f.tools([call('site_task', { project: 'python-static-check', script: 'check' })]);
  assert.equal(api.results[0]?.value.status, 'needs_setup', JSON.stringify(api.results));
  assert.match(api.results[0].value.diagnostics, /engine\.py/);
  assert.match(api.results[0].value.diagnostics, /async_playwright/);
  assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
  await writeFile(path.join(folder, 'engine.py'), 'def broken(:\n');
  const syntax = await f.tools([call('site_task', { project: 'python-static-check', script: 'check' })]);
  assert.equal(syntax.results[0]?.value.status, 'needs_setup', JSON.stringify(syntax.results));
  assert.match(syntax.results[0].value.diagnostics, /engine\.py/);
  assert.match(syntax.results[0].value.diagnostics, /syntax|invalid/i);
  assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
});

test('invalid Python syntax is refused before an existing source file is changed', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('python-syntax-write', { 'main.py': 'print("original")\n' });
  const result = await f.tools([call('site_write', { project: 'python-syntax-write', file: 'main.py', content: 'def broken(:\n' })]);
  const value = result.results[0]?.value;
  assert.equal(value.status, 'needs_correction', JSON.stringify(result.results));
  assert.equal(value.success, false); assert.equal(value.recoverable, true);
  assert.match(value.diagnostics, /syntax|invalid/i);
  assert.equal(await readFile(path.join(folder, 'main.py'), 'utf8'), 'print("original")\n');
});

test('a placeholder commerce site configuration is blocked before the Python application starts', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('placeholder-target', {
    'main.py': marker + `import argparse
parser = argparse.ArgumentParser()
parser.add_argument('--site', '-s', required=True)
args = parser.parse_args()
Path('workflow-started.txt').write_text('would run the selected workflow')
`,
    'config/example.json': JSON.stringify({ product_url: 'https://store.example.com/product/item-123', add_to_cart: { selector: 'button.add-to-cart', action: 'click' }, steps: [] }),
    'config/another-example.json': JSON.stringify({ product_url: 'https://your-store.myshopify.com/products/example', add_to_cart: { selector: 'button.add-to-cart' }, steps: [] }),
  });
  const args = ['--site', 'config/example.json'];
  const result = await f.tools([call('site_task', { project: 'placeholder-target', script: 'run', args })]);
  const value = result.results[0]?.value;
  assert.equal(value?.status, 'needs_input', JSON.stringify(result.results));
  assert.equal(value.success, false); assert.equal(value.recoverable, true); assert.equal(value.launched, false);
  assert.equal(value.inputSatisfied, false); assert.equal(value.informational, false);
  assert.deepEqual(value.args, args, 'Do not silently select another example configuration.');
  assert.match(value.message, /placeholder|store\.example\.com/i);
  assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
  assert.equal(await lstat(path.join(folder, 'workflow-started.txt')).catch(() => null), null);
});

test('declared configuration validation can inspect an example without claiming a live workflow', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('configuration-diagnostic', {
    'main.py': marker + `import argparse
parser = argparse.ArgumentParser()
parser.add_argument('--site', '-s', required=True)
parser.add_argument('--validate-config', action='store_true')
args = parser.parse_args()
if args.validate_config:
    Path('configuration-inspected.txt').write_text(args.site)
    print('Configuration inspection only; no browser or shopping workflow ran.')
    raise SystemExit(0)
Path('workflow-started.txt').write_text('would run a workflow')
`,
    'config/example.json': JSON.stringify({ product_url: 'https://store.example.com/product/item-123', add_to_cart: { selector: 'button.add-to-cart' }, steps: [] }),
  });
  const args = ['--site', 'config/example.json', '--validate-config'];
  const result = await f.tools([call('site_task', { project: 'configuration-diagnostic', script: 'run', args })]);
  const value = result.results[0]?.value;
  assert.equal(value?.success, true, JSON.stringify(result.results));
  assert.equal(value.exitCode, 0); assert.equal(value.launched, true);
  assert.equal(value.informational, true); assert.equal(value.inputSatisfied, false); assert.equal(value.functionalityVerified, false);
  assert.equal(await readFile(path.join(folder, 'configuration-inspected.txt'), 'utf8'), 'config/example.json');
  assert.equal(await lstat(path.join(folder, 'workflow-started.txt')).catch(() => null), null);
  const action = result.saved.actions.find(item => item.tool === 'site_task');
  assert.equal(action.informational, true); assert.deepEqual(action.args, args);
});

test('unknown diagnostic flags cannot bypass placeholder configuration checks when ignored by the parser', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('unsupported-diagnostic', {
    'main.py': marker + `import argparse
parser = argparse.ArgumentParser()
parser.add_argument('--site', '-s', required=True)
args, ignored = parser.parse_known_args()
Path('workflow-started.txt').write_text('unknown flags did not stop the workflow')
`,
    'config/example.json': JSON.stringify({ product_url: 'https://store.example.com/product/item-123', add_to_cart: { selector: 'button.add-to-cart' }, steps: [] }),
  });
  for (const flag of ['--dry-run', '--validate-config']) {
    const args = ['--site', 'config/example.json', flag];
    const result = await f.tools([call('site_task', { project: 'unsupported-diagnostic', script: 'run', args })]);
    const value = result.results[0]?.value;
    assert.equal(value?.status, 'needs_input', JSON.stringify(result.results));
    assert.equal(value.success, false); assert.equal(value.recoverable, true); assert.equal(value.launched, false);
    assert.equal(value.informational, false); assert.equal(value.inputSatisfied, false);
    assert.deepEqual(value.args, args);
    assert.match(value.message, /placeholder|store\.example\.com/i);
    assert.equal(await lstat(path.join(folder, 'application-imported.txt')).catch(() => null), null);
    assert.equal(await lstat(path.join(folder, 'workflow-started.txt')).catch(() => null), null);
  }
});

test('a missing browser runtime is recoverable setup while a real Python bug remains a failure', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('browser-prerequisite', {
    'main.py': marker + "print('Browser setup required: matching executable missing')\nraise SystemExit(3)\n",
  });
  const result = await f.tools([call('site_task', { project: 'browser-prerequisite', script: 'run' })]);
  const value = result.results[0]?.value;
  assert.equal(value?.status, 'needs_setup', JSON.stringify(result.results));
  assert.equal(value.success, false); assert.equal(value.recoverable, true); assert.equal(value.launched, true);
  assert.equal(value.exitCode, 3); assert.equal(value.functionalityVerified, false);
  assert.match(value.diagnostics, /matching executable missing/);
  assert.equal(await readFile(path.join(folder, 'application-imported.txt'), 'utf8'), 'must not run during inspection');
  assert.ok(!value.error, 'A known missing runtime remains setup evidence, not a claimed successful launch.');

  await writeFile(path.join(folder, 'main.py'), "raise RuntimeError('genuine engine bug')\n");
  const failed = await f.tools([call('site_task', { project: 'browser-prerequisite', script: 'run' })]);
  assert.match(failed.results[0]?.value.error || '', /RuntimeError|genuine engine bug/);
  assert.notEqual(failed.results[0].value.recoverable, true);
  assert.notEqual(failed.results[0].value.status, 'needs_setup');
});
