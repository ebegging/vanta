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

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function fixture(t) {
  if (!python) { t.skip('Python 3 is not installed for the offline CLI fixtures.'); return null; }
  const root = await mkdtemp(path.join(tmpdir(), 'vanta-python-cli-'));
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
    res.end(JSON.stringify({ message: { role: 'assistant', content: calls.length ? '' : 'Recorded actual CLI results.', ...(calls.length ? { tool_calls: calls } : {}) }, done: true, prompt_eval_count: 10, eval_count: 10 }) + '\n');
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + await freePort();
  const app = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, VANTA_HOME: root, VANTA_SOURCE_ROOT: root, VANTA_PUBLIC_ROOT: path.join(root, 'public'), VANTA_NODE_BINARY: process.execPath, VANTA_PYTHON: python, OPENAI_API_KEY: '', OPEN_BROWSER: '0', PORT: new URL(base).port, OLLAMA_BASE: 'http://127.0.0.1:' + mock.address().port },
  });
  let logs = ''; app.stdout.on('data', value => logs += value); app.stderr.on('data', value => logs += value);
  async function api(route, method = 'GET', body) {
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = null; }
    return { status: response.status, data, text };
  }
  t.after(async () => {
    if (app.exitCode === null) { app.kill('SIGTERM'); await Promise.race([new Promise(resolve => app.once('exit', resolve)), wait(2000)]); }
    mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve));
    assert.equal(path.dirname(path.resolve(root)).toLowerCase(), path.resolve(tmpdir()).toLowerCase());
    assert.ok(path.basename(root).startsWith('vanta-python-cli-'));
    assert.equal((await lstat(root)).isSymbolicLink(), false);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  let ready = false;
  for (let i = 0; i < 100; i++) { try { if ((await api('/api/teams')).status === 200) { ready = true; break; } } catch {} await wait(50); }
  assert.ok(ready, logs);
  async function project(name, code) {
    const folder = path.join(root, 'projects', name); await mkdir(path.join(folder, 'config'), { recursive: true });
    await writeFile(path.join(folder, 'vanta.project.json'), JSON.stringify({ version: 1, projectType: 'python' }));
    await writeFile(path.join(folder, 'main.py'), code);
    await writeFile(path.join(folder, 'config', 'example.json'), '{"fixture":true}');
    return folder;
  }
  async function tools(calls, permissions = {}) {
    planned = calls; requests.length = 0;
    const created = await api('/api/sessions', 'POST', { model: 'qwen3:14b' }); assert.equal(created.status, 201, created.text);
    const id = created.data.session.id;
    const response = await api('/api/sessions/' + id + '/messages', 'POST', { content: 'Inspect this isolated Python CLI fixture.', model: 'qwen3:14b', agent: true, run: true, computer: false, web: false, cloudMode: 'local', systemInstructions: 'Use a single agent for this request.', ...permissions });
    assert.equal(response.status, 200, response.text);
    const results = requests.at(-1)?.messages.filter(message => message.role === 'tool').map(message => ({ name: message.tool_name, value: JSON.parse(message.content) })) || [];
    return { results, saved: (await api('/api/sessions/' + id)).data.session.messages.at(-1), requests: [...requests], text: response.text };
  }
  return { root, project, tools, api };
}

const requiredOption = `import argparse, json, sys
from pathlib import Path
Path('imported.txt').write_text('application import ran')
parser = argparse.ArgumentParser(description='Offline argument fixture')
parser.add_argument('--site', '-s', required=True)
parser.add_argument('--label', default='')
args = parser.parse_args()
Path('argv.json').write_text(json.dumps({'argv': sys.argv[1:], 'site': args.site, 'label': args.label}))
`;
const conditionalOption = `import argparse, json, sys
from pathlib import Path
Path('imported.txt').write_text('application import ran')
def main():
    parser = argparse.ArgumentParser(description='Offline site selection fixture')
    parser.add_argument('--site', '-s', help='Path to site config JSON')
    parser.add_argument('--profile', default='profiles/default.json')
    parser.add_argument('--list-sites', action='store_true')
    args = parser.parse_args()
    if args.list_sites:
        print('config/example.json (offline fixture only)')
        return 0
    if not args.site:
        parser.print_help()
        print('Error: --site is required.')
        return 1
    Path('argv.json').write_text(json.dumps({'argv': sys.argv[1:], 'site': args.site, 'profile': args.profile}))
    return 0
if __name__ == '__main__':
    sys.exit(main())
`;

test('Python run requires explicit argparse input before importing or executing application source', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('required-input', requiredOption);
  const result = await f.tools([call('site_task', { project: 'required-input', script: 'run' })]);
  const value = result.results[0]?.value;
  assert.equal(value?.status, 'needs_input', JSON.stringify(result.results));
  assert.equal(value.success, false); assert.equal(value.recoverable, true); assert.equal(value.launched, false);
  assert.match(JSON.stringify(value.requiredArguments), /--site/);
  assert.equal(await lstat(path.join(folder, 'imported.txt')).catch(() => null), null);
  assert.equal(await lstat(path.join(folder, 'argv.json')).catch(() => null), null);
  assert.ok(!value.error, 'A missing CLI selection is a recoverable input request, not a failed tool action.');
});

test('custom missing-argument guards are discovered without guessing a site or running imports', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('conditional-input', conditionalOption);
  for (const [name, script] of [['site_task', 'run'], ['site_task', 'start'], ['site_dev_start', undefined]]) {
    const result = await f.tools([call(name, { project: 'conditional-input', ...(script ? { script } : {}) })]);
    const value = result.results[0]?.value;
    assert.equal(value?.status, 'needs_input', JSON.stringify(result.results));
    assert.equal(value.launched, false); assert.equal(value.recoverable, true);
    assert.match(JSON.stringify(value.requiredArguments), /--site/);
  }
  assert.equal(await lstat(path.join(folder, 'imported.txt')).catch(() => null), null);
  assert.equal(await lstat(path.join(folder, 'argv.json')).catch(() => null), null);
});

test('explicit Python CLI argv is passed literally, preserving spaces and shell metacharacters', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('literal-argv', requiredOption);
  await writeFile(path.join(folder, 'config', 'offline fixture.json'), '{"fixture":true}');
  const label = 'spaces & ; $(echo should-not-run) "quoted"';
  const args = ['--site', 'config/offline fixture.json', '--label', label];
  const result = await f.tools([call('site_task', { project: 'literal-argv', script: 'run', args })]);
  assert.equal(result.results[0]?.value.success, true, JSON.stringify(result.results));
  const observed = JSON.parse(await readFile(path.join(folder, 'argv.json'), 'utf8'));
  assert.deepEqual(observed.argv, args); assert.equal(observed.site, args[1]); assert.equal(observed.label, label);
});

test('managed Python startup receives explicit argv instead of launching main.py bare', async t => {
  const f = await fixture(t); if (!f) return;
  for (const name of ['site_task', 'site_dev_start']) {
    const slug = name === 'site_task' ? 'managed-task-argv' : 'managed-dev-argv';
    const folder = await f.project(slug, conditionalOption);
    await writeFile(path.join(folder, 'config', 'explicit offline.json'), '{"fixture":true}');
    await mkdir(path.join(folder, 'profiles'));await writeFile(path.join(folder, 'profiles', 'selected fixture.json'), '{"fixture":true}');
    const args = ['--site', 'config/explicit offline.json', '--profile', 'profiles/selected fixture.json'];
    const result = await f.tools([call(name, { project: slug, script: 'start', args })]);
    assert.equal(result.results[0]?.value.success, true, JSON.stringify(result.results));
    for (let i = 0; i < 30 && !await lstat(path.join(folder, 'argv.json')).catch(() => null); i++) await wait(30);
    assert.deepEqual(JSON.parse(await readFile(path.join(folder, 'argv.json'), 'utf8')).argv, args);
    await f.tools([call('site_dev_stop', { project: slug })]);
  }
});

test('help and explicit site-list commands remain diagnostic actions without cart execution', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('diagnostic-argv', conditionalOption);
  for (const args of [['--help'], ['--list-sites']]) {
    const result = await f.tools([call('site_task', { project: 'diagnostic-argv', script: 'run', args })]);
    assert.equal(result.results[0]?.value.success, true, JSON.stringify(result.results));
    assert.match(result.results[0].value.output, args[0] === '--help' ? /--site/ : /config\/example\.json/);
  }
  assert.equal(await lstat(path.join(folder, 'argv.json')).catch(() => null), null);
});

test('missing flag values and malformed argv cannot execute the Python application', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('bad-argv', requiredOption);
  const missing = await f.tools([call('site_task', { project: 'bad-argv', script: 'run', args: ['--site'] })]);
  assert.equal(missing.results[0]?.value.status, 'needs_input', JSON.stringify(missing.results));
  for (const args of ['--site config/example.json', [5], ['--site', null], ['--site', 'bad\u0000value']]) {
    const result = await f.tools([call('site_task', { project: 'bad-argv', script: 'run', args })]);
    const value = result.results[0]?.value;
    assert.ok(value?.error || value?.success === false, JSON.stringify(result.results));
  }
  assert.equal(await lstat(path.join(folder, 'imported.txt')).catch(() => null), null);
});

test('Python argument discovery does not bypass the Run permission gate', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('permission-argv', requiredOption);
  const result = await f.tools([call('site_task', { project: 'permission-argv', script: 'run', args: ['--site', 'config/example.json'] })], { run: false });
  assert.match(result.results[0]?.value.error || '', /not enabled|Run permission|Enable Run/i);
  assert.ok(!result.requests[0].tools.some(tool => tool.function.name === 'site_task'));
  assert.equal(await lstat(path.join(folder, 'imported.txt')).catch(() => null), null);
});

test('dynamic argparse declarations recover missing-input diagnostics without claiming no code ran', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('dynamic-input', `import argparse
from pathlib import Path
Path('imported.txt').write_text('application source actually ran')
flag = '--' + 'site'
parser = argparse.ArgumentParser(description='Dynamic offline argument fixture')
parser.add_argument(flag, required=True)
args = parser.parse_args()
Path('run-completed.txt').write_text('selection accepted')
`);
  const result = await f.tools([call('site_task', { project: 'dynamic-input', script: 'run' })]);
  const value = result.results[0]?.value;
  assert.equal(value?.status, 'needs_input', JSON.stringify(result.results));
  assert.equal(value.success, false); assert.equal(value.recoverable, true); assert.equal(value.launched, true);
  assert.match(JSON.stringify(value.requiredArguments), /--site/);
  assert.equal(await readFile(path.join(folder, 'imported.txt'), 'utf8'), 'application source actually ran');
  assert.equal(await lstat(path.join(folder, 'run-completed.txt')).catch(() => null), null);
  assert.ok(!value.error, 'A recognized runtime argument error is recoverable input, while retaining its real launch evidence.');
});

test('a genuine Python runtime exception remains a failed tool result rather than missing input', async t => {
  const f = await fixture(t); if (!f) return;
  const folder = await f.project('runtime-failure', `from pathlib import Path
Path('imported.txt').write_text('application source actually ran')
raise RuntimeError('fixture runtime bug')
`);
  const result = await f.tools([call('site_task', { project: 'runtime-failure', script: 'run' })]);
  const value = result.results[0]?.value;
  assert.match(value?.error || '', /RuntimeError|fixture runtime bug/);
  assert.notEqual(value?.status, 'needs_input'); assert.notEqual(value?.recoverable, true);
  assert.equal(await readFile(path.join(folder, 'imported.txt'), 'utf8'), 'application source actually ran');
});
