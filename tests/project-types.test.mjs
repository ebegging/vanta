import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, readdir, utimes } from 'node:fs/promises';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function fixture(t, calls = [], options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'vanta-project-types-'));
  for (const file of ['server.mjs', 'package.json', 'public', 'tools', 'tests']) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await cp(path.join(sourceRoot, file), path.join(root, file), { recursive: true });
  }
  const fakeNpm = path.join(root, 'mock-npm.cjs');
  await writeFile(fakeNpm, 'console.log("Mock package script: exit 0 without creating an executable");\n');
  const prompts = [];
  const model = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:14b' }] }));
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
    if (req.url !== '/api/chat') { res.statusCode = 404; return res.end('{}'); }
    let body = ''; for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body); prompts.push(payload);
    const invoked = payload.messages.some(message => message.role === 'tool');
    const toolCalls = !invoked ? (typeof calls === 'function' ? calls(payload) : calls) : [];
    res.setHeader('content-type', 'application/x-ndjson');
    res.write(JSON.stringify({ message: { role: 'assistant', content: toolCalls.length ? '' : 'Reviewed the saved project files. No packaging or execution is claimed.', ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, done: false }) + '\n');
    res.end(JSON.stringify({ done: true, prompt_eval_count: 30, eval_count: 20, eval_duration: 1000000, total_duration: 2000000 }) + '\n');
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${await freePort()}`;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^VANTA_/i.test(key) && !['VANTA_CANDIDATE_ROOT', 'VANTA_INTEGRATION_NESTED'].includes(key)) delete env[key];
  const app = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...env, VANTA_HOME: root, VANTA_SOURCE_ROOT: root, VANTA_PUBLIC_ROOT: path.join(root, 'public'), VANTA_NODE_BINARY: process.execPath, ...(options.mockNpm ? { VANTA_NPM_CLI: fakeNpm } : {}), PORT: new URL(base).port, OLLAMA_BASE: `http://127.0.0.1:${model.address().port}`, OPENAI_API_KEY: '', OPEN_BROWSER: '0' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let logs = ''; app.stderr.on('data', data => logs += data); app.stdout.on('data', data => logs += data);
  t.after(async () => {
    app.kill('SIGTERM');
    if (app.exitCode == null) await Promise.race([new Promise(resolve => app.once('exit', resolve)), sleep(2500)]);
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('vanta-project-types-'));
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  async function api(endpoint, method = 'GET', body) {
    // The chat cases test direct project-type inference; default automatic delegation is covered separately.
    if (method === 'POST' && /\/api\/sessions\/[^/]+\/(?:messages|regenerate)$/.test(endpoint) && body?.agent === true) body = { ...body, systemInstructions: [body.systemInstructions, 'Use a single agent for this request.'].filter(Boolean).join('\n') };
    const response = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = {}; }
    return { status: response.status, data, text };
  }
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await api('/api/teams')).status === 200) { ready = true; break; } } catch {}
    await sleep(70);
  }
  assert.ok(ready, 'Fixture server did not start: ' + logs);
  async function task(body) {
    const started = await api('/api/teams', 'POST', { type: 'project', model: 'qwen3:14b', web: false, run: false, vision: false, ...body });
    assert.equal(started.status, 201, started.text);
    for (let i = 0; i < 1500; i++) {
      const result = await api(`/api/teams/${started.data.task.id}`);
      if (['completed', 'needs_fixes', 'failed', 'awaiting_approval'].includes(result.data.task?.status)) return result.data.task;
      await sleep(60);
    }
    assert.fail('Project task did not finish: ' + logs);
  }
  async function chat(content = 'Create the actual local project files.', { sessionId, computer = false } = {}) {
    let id = sessionId;
    if (!id) {
      const created = await api('/api/sessions', 'POST', { model: 'qwen3:14b' });
      assert.equal(created.status, 201, created.text);
      id = created.data.session.id;
    }
    const response = await api(`/api/sessions/${id}/messages`, 'POST', { content, model: 'qwen3:14b', agent: true, computer, run: false, web: false, cloudMode: 'local' });
    assert.equal(response.status, 200, response.text);
    return { ...(await api(`/api/sessions/${id}`)).data.session, stream: response.text };
  }
  return { root, prompts, api, task, chat, file: (project, file) => path.join(root, 'projects', project, file) };
}

const call = (name, args) => ({ function: { name, arguments: args } });
function toolResults(f) {
  return f.prompts.at(-1).messages.filter(message => message.role === 'tool').map(message => ({ name: message.tool_name, value: JSON.parse(message.content) }));
}
async function seedProject(f, project, files) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(f.file(project, file)), { recursive: true });
    await writeFile(f.file(project, file), content);
  }
}
async function seedApplication(f, project, marker = 'APPLICATION_SOURCE_SENTINEL') {
  await seedProject(f, project, {
    'server.mjs': `export const marker = ${JSON.stringify(marker)};\n`,
    'package.json': JSON.stringify({ name: project, type: 'module', scripts: { start: 'node server.mjs' } }),
    'public/index.html': '<!doctype html><title>Application dashboard</title>'
  });
}

test('explicit project types produce distinct persistent starters and reach every agent role', async t => {
  const f = await fixture(t);
  for (const projectType of ['desktop', 'python', 'website', 'application']) {
    const project = `${projectType}-project`;
    const task = await f.task({ project, projectType, objective: 'Create the requested counter project with functioning source files.' });
    assert.notEqual(task.status, 'failed', JSON.stringify(task.events));
    assert.equal(task.projectType, projectType);
    assert.equal(JSON.parse(await readFile(f.file(project, 'vanta.project.json'), 'utf8')).projectType, projectType);
    const files = await readdir(path.dirname(f.file(project, 'vanta.project.json')));
    if (projectType === 'python') {
      assert.ok(files.includes('main.py'));
      assert.ok(files.includes('requirements.txt'));
      assert.ok(!files.includes('index.html'));
      assert.ok(!files.includes('package.json'));
      assert.ok(!task.validation.checks.some(check => /Chromium|npm/i.test(check)));
    } else if (projectType === 'desktop') {
      const pkg = JSON.parse(await readFile(f.file(project, 'package.json'), 'utf8'));
      assert.ok(pkg.devDependencies?.electron || pkg.dependencies?.electron);
      assert.ok(pkg.scripts?.build);
      assert.ok(await readFile(f.file(project, pkg.main), 'utf8'));
    } else if (projectType === 'application') {
      assert.deepEqual(files.sort(), ['README.md', 'vanta.project.json']);
      assert.ok(!task.validation.checks.some(check => /Chromium|Electron|npm/i.test(check)));
    } else assert.ok(files.includes('index.html'));
    const roles = f.prompts.filter(payload => payload.messages.some(message => message.role === 'user' && message.content?.includes(`PROJECT: ${project}`)));
    assert.equal(roles.length, 6);
    assert.ok(roles.every(payload => new RegExp(projectType, 'i').test(payload.messages[0].content)), 'Project type must guide all six agents');
    if (projectType !== 'website') assert.ok(roles.every(payload => !/LOCAL WEBSITE ASSETS:|LOCAL PREVIEW CSP:|Build a browser website with local preview\./.test(payload.messages[0].content)));
    assert.ok((await f.api('/api/teams')).data.tasks.some(saved => saved.id === task.id && saved.projectType === projectType));
  }
});

test('legacy requests infer programs from objectives while explicit websites remain websites', async t => {
  const f = await fixture(t);
  for (const [project, objective, expected] of [
    ['legacy-native', 'Build a Windows desktop program for tracking expenses.', 'desktop'],
    ['legacy-python', 'Build a Python program for processing local CSV files.', 'python'],
    ['legacy-web', 'Build a responsive website with a public homepage.', 'website'],
    ['python-web', 'Build a website with a Python backend and a browser dashboard.', 'website'],
    ['generic-app', 'Create a new application for managing local notes.', 'application'],
    ['node-service', 'Build a Node.js backend service with a command-line interface.', 'application']
  ]) assert.equal((await f.task({ project, objective })).projectType, expected);
});

test('existing project selection preserves source and detected type instead of replacing it', async t => {
  const f = await fixture(t);
  const project = 'existing-python';
  await mkdir(path.dirname(f.file(project, 'main.py')), { recursive: true });
  const original = 'print("keep my source unchanged")\n';
  await writeFile(f.file(project, 'main.py'), original);
  const task = await f.task({ project, projectType: 'website', objective: 'Review and improve this existing project without deleting source.' });
  assert.equal(task.projectType, 'python');
  assert.equal(await readFile(f.file(project, 'main.py'), 'utf8'), original);
  assert.ok(!(await readdir(path.dirname(f.file(project, 'main.py')))).includes('index.html'));
});

test('non-website projects ignore browser layout audit requests', async t => {
  const f = await fixture(t);
  const task = await f.task({ project: 'python-no-browser', projectType: 'python', objective: 'Create a Python data processing program.', vision: true });
  assert.equal(task.projectType, 'python');
  assert.equal(task.vision, false);
  assert.ok(!task.events.some(event => /Visual audit (?:complete|failed)|Final visual recheck/i.test(event.message)));
});

test('invalid project types and path traversal are rejected before creating a project', async t => {
  const f = await fixture(t);
  for (const body of [
    { project: 'invalid-kind', projectType: 'anything' },
    { project: '../outside', projectType: 'desktop' }
  ]) {
    const result = await f.api('/api/teams', 'POST', { type: 'project', model: 'qwen3:14b', objective: 'Create an actual desktop program.', ...body });
    assert.equal(result.status, 400, result.text);
  }
  assert.ok(!(await readdir(path.join(f.root, 'projects')).catch(() => [])).includes('invalid-kind'));
});

test('chat project creation accepts native type and Run-off blocks requested packaging tools', async t => {
  const calls = [
    { function: { name: 'site_create', arguments: { project: 'chat-program', projectType: 'python', title: 'CSV program' } } },
    { function: { name: 'site_task', arguments: { project: 'chat-program', script: 'build' } } }
  ];
  const f = await fixture(t, calls);
  const session = await f.chat('Create a Python program in chat-program, then package an EXE locally.');
  const metadata = JSON.parse(await readFile(f.file('chat-program', 'vanta.project.json'), 'utf8'));
  assert.equal(metadata.projectType, 'python');
  assert.ok((await readdir(path.dirname(f.file('chat-program', 'main.py')))).includes('main.py'));
  assert.ok(!f.prompts[0].tools.some(tool => tool.function.name === 'site_task'), 'Run-off must omit executable tools');
  assert.match(JSON.stringify(session), /Enable Run|Run permission|not enabled|not available|not permitted|not authorized/i);
  assert.ok(!(await readdir(path.dirname(f.file('chat-program', 'main.py')))).includes('dist'));
});

test('explicit single-agent chat infers a desktop application when the model omits the project type', async t => {
  const calls = [{ function: { name: 'site_create', arguments: { project: 'inferred-chat', title: 'Local counter' } } }];
  const f = await fixture(t, calls);
  await f.chat('Build a Windows desktop application in inferred-chat with a counter window.');
  assert.equal(JSON.parse(await readFile(f.file('inferred-chat', 'vanta.project.json'), 'utf8')).projectType, 'desktop');
  const pkg = JSON.parse(await readFile(f.file('inferred-chat', 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'main.cjs');
  assert.ok(pkg.devDependencies.electron);
});

test('self-improvement gives every role application context and binds project tool schemas to its snapshot', async t => {
  const f = await fixture(t);
  const task = await f.task({ type: 'self-improve', objective: 'Inspect Vanta application source and its actual entry points without changing files.' });
  assert.notEqual(task.status, 'failed', JSON.stringify(task.events));
  assert.equal(task.projectType, 'application');
  assert.equal(task.projectContext.projectType, 'application');
  assert.equal(task.projectContext.manifestPresent, false);
  assert.ok(task.projectContext.entryPoints.some(entry => entry.file === 'server.mjs' && entry.exists));
  const roles = f.prompts.filter(payload => payload.messages.some(message => message.role === 'user' && message.content?.includes(`PROJECT: ${task.project}`)));
  assert.equal(roles.length, 6);
  for (const payload of roles) {
    const system = payload.messages.find(message => message.role === 'system').content;
    assert.match(system, /PROJECT TYPE: application/);
    assert.match(system, /vanta\.project\.json is optional and absent/);
    assert.match(system, /Observed entry points:.*server\.mjs/);
    assert.doesNotMatch(system, /LOCAL WEBSITE ASSETS:|LOCAL PREVIEW CSP:|Build a browser website with local preview\./);
    for (const tool of payload.tools || []) if (tool.function.name.startsWith('site_') && tool.function.parameters?.properties?.project) {
      assert.deepEqual(tool.function.parameters.properties.project.enum, [task.project], tool.function.name);
    }
  }
  assert.ok(!(await readdir(path.dirname(f.file(task.project, 'server.mjs')))).includes('vanta.project.json'));
});

test('screenshot calls use the verified application and explain absent optional metadata without fabricating reads', async t => {
  const project = 'vanta-upgrade-fixture';
  const f = await fixture(t, [
    call('site_search', { project: 'my-app', query: 'APPLICATION_SOURCE_SENTINEL' }),
    call('file_read', { file: `${project}/vanta.project.json` }),
    call('site_read', { project, file: 'vanta.project.json' }),
    call('site_grep', { project, file: 'vanta.project.json', query: 'projectType' }),
    call('site_excerpt', { project, file: 'vanta.project.json', start: 1, count: 20 }),
    call('site_inspect', {})
  ]);
  await seedApplication(f, project);
  await seedProject(f, project, { 'nested/vanta.project.json': '{"nested":"must not impersonate root metadata"}' });
  const session = await f.chat(`Inspect project ${project} and explain the current application source.`, { computer: true });
  const results = toolResults(f);
  assert.deepEqual(results.map(result => result.name), ['site_search', 'file_read', 'site_read', 'site_grep', 'site_excerpt', 'site_inspect']);
  const search = results[0].value;
  assert.equal(search.project, project);
  assert.equal(search.argumentCorrection.reason, 'unused_example_project');
  assert.ok(search.matches.some(match => match.file === 'server.mjs'));
  for (const result of results.slice(1, 5)) {
    assert.equal(result.value.project, project);
    for (const [field, expected] of Object.entries({ exists: false, optional: true, read: false, success: false, recoverable: true, status: 'needs_context', reason: 'optional_metadata_absent', projectType: 'application' })) assert.equal(result.value[field], expected, `${result.name}.${field}`);
    assert.ok(result.value.entryPoints.some(entry => entry.file === 'server.mjs'));
    assert.equal(result.value.content, undefined);
    assert.equal(result.value.matches, undefined);
    assert.equal(result.value.lines, undefined);
    assert.ok(!result.value.error);
  }
  const inspected = results[5].value;
  assert.equal(inspected.projectType, 'application');
  assert.equal(inspected.argumentCorrection.reason, 'verified_project_context');
  assert.deepEqual(inspected.optionalManifests, [{ file: 'vanta.project.json', exists: false, required: false }]);
  assert.ok(inspected.entryPoints.some(entry => entry.file === 'server.mjs' && entry.exists));
  const failedReads = session.messages.at(-1).actions.filter(action => ['file_read', 'site_read'].includes(action.tool));
  assert.equal(failedReads.length, 2);
  assert.ok(failedReads.every(action => action.success === false));
  const system = f.prompts[0].messages.find(message => message.role === 'system').content;
  assert.match(system, /PROJECT TYPE: application/);
  assert.doesNotMatch(system, /LOCAL WEBSITE ASSETS:|LOCAL PREVIEW CSP:/);
  assert.ok(!(await readdir(path.dirname(f.file(project, 'server.mjs')))).includes('vanta.project.json'));
});

test('actual manifests remain readable and required missing source files remain errors', async t => {
  const project = 'metadata-application';
  const f = await fixture(t, [
    call('site_read', { project, file: 'vanta.project.json' }),
    call('file_read', { file: `${project}/vanta.project.json` }),
    call('site_read', { project, file: 'required-source.mjs' })
  ]);
  await seedApplication(f, project);
  const manifest = JSON.stringify({ version: 1, projectType: 'application', note: 'ACTUAL_MANIFEST_SENTINEL' }, null, 2) + '\n';
  await writeFile(f.file(project, 'vanta.project.json'), manifest);
  await f.chat(`Inspect project ${project}.`, { computer: true });
  const results = toolResults(f);
  for (const result of results.slice(0, 2)) {
    assert.equal(result.value.content, manifest);
    assert.notEqual(result.value.success, false);
    assert.equal(result.value.reason, undefined);
  }
  assert.equal(results[2].value.success, false);
  assert.match(results[2].value.error, /required-source\.mjs.*(?:not found|does not exist)/i);
  assert.equal(results[2].value.optional, undefined);
  assert.equal(await readFile(f.file(project, 'vanta.project.json'), 'utf8'), manifest);
});

test('a successful project inspection carries verified context into a continuation', async t => {
  const project = 'continuing-application';
  const f = await fixture(t, payload => payload.messages.filter(message => message.role === 'user').at(-1).content.includes('Continue')
    ? [call('site_search', { query: 'APPLICATION_SOURCE_SENTINEL' })]
    : [call('site_inspect', { project })]);
  await seedApplication(f, project);
  const first = await f.chat(`Inspect ${project}.`);
  const continued = await f.chat('Continue inspecting this application.', { sessionId: first.id });
  const result = toolResults(f).at(-1).value;
  assert.equal(result.project, project);
  assert.equal(result.argumentCorrection.reason, 'verified_project_context');
  assert.ok(result.matches.some(match => match.file === 'server.mjs'));
  assert.equal(continued.messages.at(-1).actions[0].success, true);
});

test('ambiguous project references and unconfirmed mutation placeholders do not retarget or create files', async t => {
  let ambiguous = false;
  const f = await fixture(t, () => ambiguous
    ? [call('site_search', { project: 'my-app', query: 'SENTINEL' }), call('site_write', { file: 'changed.mjs', content: 'must not write' })]
    : [call('site_write', { project: 'my-app', file: 'changed.mjs', content: 'must not write' })]);
  await seedApplication(f, 'first-application', 'FIRST_SENTINEL');
  await seedApplication(f, 'second-application', 'SECOND_SENTINEL');
  await f.chat('Inspect first-application and apply a small source correction.');
  const mutation = toolResults(f)[0].value;
  assert.equal(mutation.reason, 'mutation_project_unconfirmed');
  assert.equal(mutation.written, false);
  ambiguous = true;
  await f.chat('Compare first-application and second-application.');
  for (const { value } of toolResults(f)) {
    assert.equal(value.reason, 'ambiguous_project');
    assert.equal(value.success, false);
    assert.equal(value.written, false);
    assert.deepEqual(value.projectCandidates.sort(), ['first-application', 'second-application']);
    assert.equal(value.content, undefined);
    assert.equal(value.matches, undefined);
  }
  assert.ok(!(await readdir(path.join(f.root, 'projects'))).includes('my-app'));
  for (const project of ['first-application', 'second-application']) assert.ok(!(await readdir(path.dirname(f.file(project, 'server.mjs')))).includes('changed.mjs'));
});

test('a real project named my-app is preserved in chat and rejected across an assigned team boundary', async t => {
  const f = await fixture(t, payload => {
    const system = payload.messages.find(message => message.role === 'system').content;
    if (system.includes('Your role is ') && !system.includes('Your role is Researcher.')) return [];
    if (system.includes('Your role is Researcher.')) return [call('site_search', { project: 'my-website', query: 'ASSIGNED_SENTINEL' }), call('site_read', { project: 'my-app', file: 'server.mjs' })];
    return [call('site_read', { project: 'my-app', file: 'server.mjs' })];
  });
  await seedApplication(f, 'assigned-application', 'ASSIGNED_SENTINEL');
  await seedApplication(f, 'my-app', 'REAL_EXAMPLE_NAMED_PROJECT_SENTINEL');
  await f.chat('Inspect assigned-application.');
  const direct = toolResults(f)[0].value;
  assert.equal(direct.project, 'my-app');
  assert.match(direct.content, /REAL_EXAMPLE_NAMED_PROJECT_SENTINEL/);
  assert.equal(direct.argumentCorrection, undefined);
  const task = await f.task({ project: 'assigned-application', objective: 'Inspect this existing application without source edits.' });
  assert.notEqual(task.status, 'failed');
  const researcher = f.prompts.findLast(payload => payload.messages[0].content.includes('Your role is Researcher.') && payload.messages.some(message => message.role === 'tool'));
  const repaired = JSON.parse(researcher.messages.find(message => message.role === 'tool' && message.tool_name === 'site_search').content);
  assert.equal(repaired.project, 'assigned-application');
  assert.equal(repaired.argumentCorrection.reason, 'unused_example_project');
  assert.ok(repaired.matches.some(match => match.file === 'server.mjs'));
  const rejected = JSON.parse(researcher.messages.find(message => message.role === 'tool' && message.tool_name === 'site_read').content);
  assert.equal(rejected.reason, 'assigned_project_mismatch');
  assert.equal(rejected.success, false);
  assert.equal(rejected.written, false);
  assert.deepEqual(rejected.projectCandidates, ['assigned-application']);
  assert.equal(rejected.content, undefined);
  const readSchema = researcher.tools.find(tool => tool.function.name === 'site_read');
  assert.deepEqual(readSchema.function.parameters.properties.project.enum, ['assigned-application']);
});

test('generic project-name collisions preserve continuation and explicit selectors remain usable', async t => {
  const f = await fixture(t, [call('site_inspect', {})]);
  await seedApplication(f, 'current-work', 'CURRENT_WORK_SENTINEL');
  await seedApplication(f, 'application', 'GENERIC_NAMED_PROJECT_SENTINEL');
  const first = await f.chat('Inspect current-work.');
  assert.equal(toolResults(f)[0].value.project, 'current-work');
  await f.chat('Continue reviewing this application.', { sessionId: first.id });
  const continued = toolResults(f)[0].value;
  assert.equal(continued.project, 'current-work');
  assert.equal(continued.argumentCorrection.reason, 'verified_project_context');
  await f.chat('Inspect project named application.', { sessionId: first.id });
  const explicit = toolResults(f)[0].value;
  assert.equal(explicit.project, 'application');
  assert.equal(explicit.argumentCorrection.reason, 'verified_project_context');
  assert.match(await readFile(f.file('current-work', 'server.mjs'), 'utf8'), /CURRENT_WORK_SENTINEL/);
  assert.match(await readFile(f.file('application', 'server.mjs'), 'utf8'), /GENERIC_NAMED_PROJECT_SENTINEL/);
});

test('create and implement requests for new websites do not inherit an existing reference project type', async t => {
  let project;
  const f = await fixture(t, () => [call('site_create', { project, title: 'New website' })]);
  await seedProject(f, 'old-python', { 'main.py': 'print("reference only")\n' });
  for (const verb of ['Create', 'Implement']) {
    project = verb.toLowerCase() + '-website';
    await f.chat(`${verb} a new website in ${project} inspired by old-python.`);
    assert.equal(JSON.parse(await readFile(f.file(project, 'vanta.project.json'), 'utf8')).projectType, 'website');
    assert.ok((await readdir(path.dirname(f.file(project, 'index.html')))).includes('index.html'));
  }
  assert.equal(await readFile(f.file('old-python', 'main.py'), 'utf8'), 'print("reference only")\n');
});

test('a successful desktop packaging process cannot pass with only a stale executable', async t => {
  const f = await fixture(t, [], { mockNpm: true });
  const project = 'stale-desktop';
  await mkdir(path.dirname(f.file(project, 'dist/old.exe')), { recursive: true });
  await writeFile(f.file(project, 'vanta.project.json'), JSON.stringify({ version: 1, projectType: 'desktop' }));
  await writeFile(f.file(project, 'package.json'), JSON.stringify({ name: project, version: '1.0.0', scripts: { build: 'mock-package-command' }, devDependencies: { electron: 'test-fixture' } }));
  await writeFile(f.file(project, 'dist/old.exe'), 'Old test fixture artifact, not an application.');
  await utimes(f.file(project, 'dist/old.exe'), new Date('2000-01-01'), new Date('2000-01-01'));
  const task = await f.task({ project, projectType: 'desktop', run: true, objective: 'Build a Windows executable for the existing desktop application.' });
  assert.equal(task.status, 'needs_fixes', JSON.stringify(task.validation));
  assert.equal(task.validation.passed, false);
  assert.match(task.validation.failures.join('\n'), /no fresh|no .*executable|no .*artifact/i);
});

test('Python syntax failures are reported by the Python validator without executing program code', async t => {
  const command = process.platform === 'win32' ? 'py.exe' : 'python3';
  const available = await new Promise(resolve => {
    const child = spawn(command, process.platform === 'win32' ? ['-3', '--version'] : ['--version'], { stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false)); child.once('exit', code => resolve(code === 0));
  });
  if (!available) return t.skip('Python 3 host runtime is unavailable.');
  const f = await fixture(t);
  const project = 'invalid-python';
  await mkdir(path.dirname(f.file(project, 'main.py')), { recursive: true });
  await writeFile(f.file(project, 'main.py'), 'def incomplete(\n');
  const task = await f.task({ project, projectType: 'python', run: false, objective: 'Check this existing Python program syntax without executing it.' });
  assert.equal(task.projectType, 'python');
  assert.equal(task.validation.passed, false);
  assert.match(task.validation.failures.join('\n'), /python|main\.py/i);
  assert.ok(!task.validation.checks.some(check => /Chromium|npm/i.test(check)));
});

test('a Python source project does not require EXE packaging unless the user asks for it', async t => {
  const command = process.platform === 'win32' ? 'py.exe' : 'python3';
  const available = await new Promise(resolve => {
    const child = spawn(command, process.platform === 'win32' ? ['-3', '--version'] : ['--version'], { stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false)); child.once('exit', code => resolve(code === 0));
  });
  if (!available) return t.skip('Python 3 host runtime is unavailable.');
  const f = await fixture(t);
  const project = 'source-python';
  await mkdir(path.dirname(f.file(project, 'main.py')), { recursive: true });
  await writeFile(f.file(project, 'main.py'), 'raise RuntimeError("Syntax checks must not execute program behavior")\n');
  const task = await f.task({ project, projectType: 'python', run: true, objective: 'Check the syntax of this existing Python source program.' });
  assert.equal(task.status, 'completed', JSON.stringify(task.validation));
  assert.ok(task.validation.checks.some(check => /Python.*syntax.*passed/i.test(check)));
  assert.ok(!JSON.stringify(task.validation).includes('PyInstaller'));
  assert.ok(!task.validation.checks.some(check => /build: passed/i.test(check)));
});
