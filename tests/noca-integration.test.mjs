import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';

const source = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryParent = path.join(tmpdir(), 'vanta-noca-integration-tests');
const MODEL = 'noca-fixture-model';
const NOCA_NAMES = ['noca_status', 'noca_schema', 'noca_request'];
const ROLES = ['Orchestrator', 'Researcher', 'Coding agent', 'Testing agent', 'Review agent', 'Improvement agent'];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfK8AAAAASUVORK5CYII=';
// A one-pixel JPEG, encoded once with the Windows image codec; no runtime image dependency.
const JPEG = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD9U6KKKAP/2Q==';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const tool = (name, args = {}) => ({function: {name, arguments: args}});
const toolNames = body => (body.tools || []).map(item => item.function.name);

// Only the client boundary is replaced. Requests still pass through Vanta's
// real HTTP server, model loop, tool selection, executor and persisted receipts.
// The fixture never starts controllers, reads the desktop or executes commands.
const fixtureClient = String.raw`
import {appendFile, readFile} from 'node:fs/promises';
import path from 'node:path';
export function createNocaClient({home}) {
  let running = false;
  async function record(method, args, context) {
    const {signal, ...values} = context || {};
    await appendFile(path.join(home, 'noca-calls.jsonl'), JSON.stringify({method, args, context: {...values, signalPresent: !!signal}}) + '\n');
  }
  const statusValue = () => ({success: true, configured: true, available: running, running, services: {computer: {ready: running}}});
  return {
    async status(context) { await record('status', {}, context); return statusValue(); },
    async start(context) {
      await record('start', {}, context);
      if (await readFile(path.join(home, 'reject-noca-start'), 'utf8').catch(() => '') === 'yes')
        return {success: false, configured: true, error: 'Fixture controller startup failed'};
      running = true; return statusValue();
    },
    async stop(context) { await record('stop', {}, context); running = false; return statusValue(); },
    async schema(args, context) {
      await record('schema', args, context);
      return {success: true, service: typeof args === 'string' ? args : args.service, paths: {'/health/ready': {get: {}}}};
    },
    async request(args, context = {}) {
      await record('request', args, context);
      if (context.readOnly && args.method !== 'GET')
        return {success: false, status: 'blocked', error: 'Fixture requires read-only requests'};
      if (args.service === 'terminal' && args.path === '/command/execute' && !context.runEnabled)
        return {success: false, status: 'blocked', error: 'Fixture requires Run for terminal execution'};
      if (args.service === 'computer' && args.path === '/screenshot/') {
        const image = JSON.parse(await readFile(path.join(home, 'noca-image.json'), 'utf8'));
        return {success: true, service: 'computer', httpStatus: 200,
          response: {ok: true, data: {state: {header: {state_id: 'fixture-state'}}}}, ...image};
      }
      return {success: true, service: args.service, method: args.method, path: args.path,
        statusCode: 200, body: {ok: true, data: {fixture: 'controller response received'}}};
    }
  };
}
`;

async function freePort() {
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function eventually(check, message, timeout = 20000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const result = await check();
    if (result) return result;
    assert.ok(Date.now() < deadline, message());
    await wait(35);
  }
}

async function fixture(t, {stubClient = true, vision = true} = {}) {
  await mkdir(temporaryParent, {recursive: true});
  const base = await mkdtemp(path.join(temporaryParent, 'case-'));
  const home = path.join(base, 'vanta');
  await mkdir(home);
  for (const file of ['server.mjs', 'package.json', 'tools', 'public'])
    await cp(path.join(source, file), path.join(home, file), {recursive: true});
  if (stubClient) await writeFile(path.join(home, 'tools/noca-client.mjs'), fixtureClient);

  let plan = () => [];
  const calls = [], errors = [], capabilities = ['completion', 'tools', ...(vision ? ['vision'] : [])];
  const model = http.createServer(async (req, res) => {
    try {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({models: [{name: MODEL, capabilities}]}));
      if (req.url === '/api/ps') return res.end('{"models":[]}');
      if (req.url === '/api/show') return res.end(JSON.stringify({capabilities}));
      if (req.url !== '/api/chat') {res.statusCode = 404; return res.end('{}');}
      let raw = ''; for await (const bytes of req) raw += bytes;
      const body = JSON.parse(raw);
      const system = body.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
      const role = ROLES.find(name => system.includes('Your role is ' + name + '.')) || 'Direct';
      const results = body.messages.filter(message => message.role === 'tool').map(message => ({name: message.tool_name, value: JSON.parse(message.content)}));
      calls.push({body, role, results});
      const generated = await plan({body, role, results});
      res.setHeader('content-type', 'application/x-ndjson');
      res.end(JSON.stringify({message: {role: 'assistant', content: generated.length ? '' : role + ': completed inspection using the recorded tool results.',
        ...(generated.length ? {tool_calls: generated} : {})}, done: true, prompt_eval_count: 10, eval_count: 10}) + '\n');
    } catch (error) {
      errors.push(String(error.stack || error)); res.statusCode = 500;
      res.end(JSON.stringify({error: 'The isolated NOCA model fixture failed.'}));
    }
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + await freePort();
  const env = {...process.env, VANTA_HOME: home, VANTA_SOURCE_ROOT: home, VANTA_PUBLIC_ROOT: path.join(home, 'public'),
    VANTA_NODE_BINARY: process.execPath, PORT: new URL(url).port, OPEN_BROWSER: '0',
    OLLAMA_BASE: 'http://127.0.0.1:' + model.address().port, OPENAI_API_KEY: ''};
  for (const name of Object.keys(env)) if (name.startsWith('VANTA_NOCA')) delete env[name];
  for (const name of ['VANTA_RUNNING_EXE', 'VANTA_BUILD_ID', 'VANTA_RUNTIME_ROOT', 'VANTA_BROWSER_WORKER', 'VANTA_DESKTOP_WORKER', 'VANTA_OPENAI_TEST_BASE']) delete env[name];
  const child = spawn(process.execPath, [path.join(home, 'server.mjs')], {cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let logs = '';
  child.stdout.on('data', bytes => logs += bytes); child.stderr.on('data', bytes => logs += bytes);
  const closed = new Promise(resolve => child.once('close', resolve));
  async function waitClosed(ms) {
    let timer;
    try {await Promise.race([closed, new Promise(resolve => timer = setTimeout(resolve, ms))]);}
    finally {clearTimeout(timer);}
  }
  async function api(route, body, {origin} = {}) {
    const response = await fetch(url + route, {method: body === undefined ? 'GET' : 'POST',
      headers: {'content-type': 'application/json', ...(origin ? {origin} : {})},
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(40000)});
    const text = await response.text(); let data;
    try {data = JSON.parse(text);} catch {data = text;}
    return {status: response.status, data, text};
  }
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        const instance = JSON.parse(await readFile(path.join(home, '.vanta-runtime/instance.json'), 'utf8'));
        await fetch(url + '/api/instance/shutdown', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + instance.controlToken}, body: '{}', signal: AbortSignal.timeout(2500)});
      } catch {}
      await waitClosed(3500);
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') await new Promise(resolve => {
          const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});
          killer.once('error', resolve); killer.once('close', resolve);
        });
        else child.kill('SIGTERM');
        await waitClosed(3000);
      }
    }
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'The fixture must stop before cleanup.');
    const absolute = path.resolve(base);
    assert.equal(path.dirname(absolute).toLowerCase(), path.resolve(temporaryParent).toLowerCase());
    assert.match(path.basename(absolute), /^case-[a-zA-Z0-9]+$/);
    assert.equal((await lstat(absolute)).isSymbolicLink(), false);
    await rm(absolute, {recursive: true, force: true, maxRetries: 8, retryDelay: 100});
  });
  await eventually(async () => {
    if (child.exitCode !== null) throw Error(logs);
    try {return (await api('/api/instance')).status === 200;} catch {return false;}
  }, () => 'NOCA fixture server did not start: ' + logs);

  async function trace() {
    const raw = await readFile(path.join(home, 'noca-calls.jsonl'), 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error;});
    return raw.trim().split('\n').filter(Boolean).map(JSON.parse);
  }
  const options = {model: MODEL, agent: true, computer: true, run: false, web: false, publish: false,
    cloudMode: 'local', profile: 'balanced', options: {num_ctx: 4096, think: false}};
  async function chat(content, overrides = {}, sessionId = null) {
    if (!sessionId) {
      const created = await api('/api/sessions', {model: MODEL});
      assert.equal(created.status, 201, created.text);
      sessionId = created.data.session.id;
    }
    const result = await api('/api/sessions/' + sessionId + '/messages', {...options,
      systemInstructions: 'Use a single agent for this request.', ...overrides, content});
    assert.equal(result.status, 200, result.text);
    const events = result.text.trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.ok(events.some(event => event.type === 'done'), result.text);
    const saved = await api('/api/sessions/' + sessionId);
    return {sessionId, events, message: saved.data.session.messages.at(-1)};
  }
  async function task(id) {
    return eventually(async () => {
      const result = await api('/api/teams/' + id); assert.equal(result.status, 200, result.text);
      return !['queued', 'running'].includes(result.data.task.status) && result.data.task;
    }, () => 'NOCA fixture team did not finish: ' + logs, 40000);
  }
  return {home, url, api, trace, chat, task, options, calls, errors, setPlan: value => plan = value};
}

test('NOCA tool declarations expose the three controller integration entry points', async () => {
  const {NOCA_TOOLS} = await import(pathToFileURL(path.join(source, 'tools/noca-tools.mjs')));
  assert.deepEqual(NOCA_TOOLS.map(item => item.function.name).sort(), [...NOCA_NAMES].sort());
  for (const item of NOCA_TOOLS) {
    assert.equal(item.type, 'function'); assert.equal(item.function.parameters.type, 'object');
    assert.ok(item.function.description.length > 0);
  }
});

test('an unconfigured NOCA installation reports its actual unavailable state without model inference', async t => {
  const f = await fixture(t, {stubClient: false});
  const status = await f.api('/api/noca/status');
  assert.equal(status.status, 200, status.text);
  assert.equal(status.data.configured, false, status.text);
  assert.notEqual(status.data.available, true, status.text);
  assert.equal(f.calls.length, 0);
});

test('NOCA lifecycle routes preserve startup failures and reflect the client state', async t => {
  const f = await fixture(t);
  assert.equal((await f.api('/api/noca/status')).data.running, false);
  await writeFile(path.join(f.home, 'reject-noca-start'), 'yes');
  const failed = await f.api('/api/noca/start', {});
  assert.equal(failed.status, 409, failed.text); assert.equal(failed.data.success, false);
  assert.match(failed.data.error, /startup failed/);
  await writeFile(path.join(f.home, 'reject-noca-start'), 'no');
  const started = await f.api('/api/noca/start', {});
  assert.equal(started.status, 200, started.text); assert.equal(started.data.running, true);
  const stopped = await f.api('/api/noca/stop', {});
  assert.equal(stopped.status, 200, stopped.text); assert.equal(stopped.data.running, false);
  const before = await f.trace();
  const external = await f.api('/api/noca/start', {}, {origin: 'https://untrusted.example'});
  assert.equal(external.status, 403, external.text);
  assert.deepEqual(await f.trace(), before, 'An unrelated website cannot start local controllers.');
  assert.equal(f.calls.length, 0);
});

test('Computer and Agent switches prevent injected NOCA calls from reaching the client', async t => {
  const f = await fixture(t);
  for (const overrides of [{computer: false}, {agent: false}]) {
    f.setPlan(({body, results}) => {
      assert.ok(NOCA_NAMES.every(name => !toolNames(body).includes(name)));
      return results.length ? [] : [tool('noca_request', {service: 'computer', method: 'GET', path: '/accessibility/windows'})];
    });
    const result = await f.chat('Describe the available local tool permissions briefly.', overrides);
    assert.ok(!(result.message.actions || []).some(action => action.tool === 'noca_request' && action.success));
  }
  assert.deepEqual(f.errors, []);
  assert.equal((await f.trace()).filter(call => call.method === 'request').length, 0);
});

test('direct Computer chat forwards controller arguments, session and Run permissions and persists failures', async t => {
  const f = await fixture(t);
  f.setPlan(({body, results}) => {
    assert.ok(NOCA_NAMES.every(name => toolNames(body).includes(name)));
    if (!results.length) return [tool('noca_status')];
    if (results.length === 1) return [tool('noca_schema', {service: 'computer'})];
    if (results.length === 2) return [tool('noca_request', {service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'fixture-only', timeout: 5}})];
    assert.equal(results.at(-1).value.success, false); return [];
  });
  const result = await f.chat('Inspect NOCA controller availability and its documented interface.');
  assert.deepEqual(f.errors, []);
  const request = (await f.trace()).find(call => call.method === 'request');
  assert.equal(request.args.body.command, 'fixture-only');
  assert.equal(request.context.runEnabled, false);
  assert.equal(request.context.readOnly, false);
  assert.equal(request.context.sessionId, result.sessionId);
  assert.equal(request.context.signalPresent, true);
  assert.equal(request.context.visionCapable, true);
  assert.equal(result.message.actions.find(action => action.tool === 'noca_request').success, false);

  f.setPlan(({results}) => results.length ? [] : [tool('noca_request', {service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'fixture-only', timeout: 5}})]);
  await f.chat('Inspect the NOCA terminal interface using the fixture request.', {run: true});
  assert.equal((await f.trace()).filter(call => call.method === 'request').at(-1).context.runEnabled, true);
  assert.deepEqual(f.errors, []);
});

test('read-only original inspection forwards its constraint to NOCA requests', async t => {
  const f = await fixture(t), original = path.join(f.home, 'read-only.txt');
  await writeFile(original, 'Preserve this original.\n');
  const selected = await f.api('/api/local-files/select', {paths: [original]});
  assert.equal(selected.status, 200, selected.text);
  f.setPlan(({body, results}) => {
    assert.ok(NOCA_NAMES.every(name => toolNames(body).includes(name)));
    if (!results.length) return [tool('noca_request', {service: 'computer', method: 'GET', path: '/accessibility/windows'})];
    if (results.length === 1) return [tool('noca_request', {service: 'computer', method: 'POST', path: '/keyboard/type', body: {text: 'must not type'}})];
    assert.equal(results.at(-1).value.success, false); return [];
  });
  const result = await f.chat('Review the selected original and inspect NOCA windows. Read only: preserve all files and do not edit or execute anything.', {localFiles: [selected.data.items[0].id]});
  assert.deepEqual(f.errors, []);
  const requests = (await f.trace()).filter(call => call.method === 'request');
  assert.equal(requests.length, 2);
  assert.ok(requests.every(call => call.context.readOnly === true && call.context.runEnabled === false));
  assert.equal(result.message.actions.filter(action => action.tool === 'noca_request').at(-1).success, false);
  assert.equal(await readFile(original, 'utf8'), 'Preserve this original.\n');
});

test('prompt authoring offers passive NOCA status without controller-starting tools', async t => {
  const f = await fixture(t);
  f.setPlan(({body, results}) => {
    assert.ok(toolNames(body).includes('noca_status'));
    assert.ok(!toolNames(body).includes('noca_schema'));
    assert.ok(!toolNames(body).includes('noca_request'));
    return results.length ? [] : [tool('noca_status')];
  });
  await f.chat('Draft a prompt for Codex explaining how to inspect a window using NOCA. Do not execute the generated prompt.');
  assert.deepEqual(f.errors, []);
  assert.ok((await f.trace()).every(call => call.method === 'status'));
});

test('read-only local-edit team roles receive NOCA tools and preserve permissions at the client boundary', async t => {
  const f = await fixture(t), original = path.join(f.home, 'original.txt');
  await writeFile(original, 'Original fixture text.\n');
  const selected = await f.api('/api/local-files/select', {paths: [original]});
  assert.equal(selected.status, 200, selected.text);
  f.setPlan(({body, role, results}) => {
    if (role === 'Orchestrator') return [];
    assert.ok(NOCA_NAMES.every(name => toolNames(body).includes(name)), role + ' needs NOCA inspection tools');
    if (!results.length) return [tool('noca_request', {service: 'computer', method: 'GET', path: '/accessibility/windows'})];
    assert.equal(results.at(-1).value.success, true); return [];
  });
  const created = await f.api('/api/teams', {...f.options, type: 'local-edit', localFiles: [selected.data.items[0].id],
    objective: 'Use six roles to inspect the selected original and review NOCA controller availability. Preserve all files; report evidence without edits or execution.'});
  assert.equal(created.status, 201, created.text);
  const task = await f.task(created.data.task.id);
  assert.deepEqual(f.errors, []);
  assert.equal(task.status, 'completed', JSON.stringify({error: task.error, validation: task.validation, steps: task.steps}));
  const requests = (await f.trace()).filter(call => call.method === 'request');
  assert.equal(requests.length, 5);
  assert.deepEqual([...new Set(f.calls.filter(call => call.role !== 'Orchestrator').map(call => call.role))].sort(), ROLES.slice(1).sort());
  assert.ok(requests.every(call => call.context.readOnly === true && call.context.runEnabled === false && call.context.signalPresent));
  assert.equal(await readFile(original, 'utf8'), 'Original fixture text.\n');
});

test('Computer off hides NOCA from project team roles and rejects injected controller requests', async t => {
  const f = await fixture(t), project = 'noca-computer-off', folder = path.join(f.home, 'projects', project);
  await mkdir(folder, {recursive: true});
  await writeFile(path.join(folder, 'index.html'), '<!doctype html><title>NOCA fixture</title><p>Preserve me.</p>');
  f.setPlan(({body, role, results}) => {
    assert.ok(NOCA_NAMES.every(name => !toolNames(body).includes(name)), role + ' must respect Computer off');
    if (role === 'Orchestrator' || results.length) return [];
    return [tool('noca_request', {service: 'computer', method: 'GET', path: '/accessibility/windows'})];
  });
  const created = await f.api('/api/teams', {...f.options, computer: false, type: 'project', project,
    objective: 'Use six roles to review this project. Preserve all files and do not execute commands.'});
  assert.equal(created.status, 201, created.text);
  const task = await f.task(created.data.task.id);
  assert.deepEqual(f.errors, []);
  assert.equal((await f.trace()).filter(call => call.method === 'request').length, 0);
  assert.ok(!(task.actions || []).some(action => action.tool === 'noca_request' && action.success));
  assert.equal(await readFile(path.join(folder, 'index.html'), 'utf8'), '<!doctype html><title>NOCA fixture</title><p>Preserve me.</p>');
});

test('NOCA settings markup and its served script provide the actual lifecycle controls', async t => {
  const f = await fixture(t), page = await f.api('/'), script = await f.api('/noca.js');
  assert.equal(page.status, 200); assert.equal(script.status, 200);
  assert.match(page.text, /id="settings-noca"/);
  for (const action of ['start', 'stop', 'status']) assert.ok(page.text.includes('data-noca-action="' + action + '"'));
  assert.match(page.text, /<script src="\/noca\.js" defer><\/script>/);
  assert.equal(script.text, await readFile(path.join(source, 'public/noca.js'), 'utf8'));
  assert.match(script.text, /\/api\/noca\//);
});

async function assertScreenshot(f, action, expected, mime) {
  assert.equal(action.screenshotCaptured, true);
  assert.match(action.screenshotUrl, /^\/api\/computer\/screenshots\/[a-f0-9-]{36}\.(png|jpg)$/);
  const response = await fetch(f.url + action.screenshotUrl, {signal: AbortSignal.timeout(5000)});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), mime);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(expected, 'base64'));
}

test('NOCA PNG and JPEG screenshots are served with correct bytes and enter vision context without persisted base64', async t => {
  const f = await fixture(t);
  f.setPlan(({body, results}) => {
    if (!results.length) return [tool('noca_request', {service: 'computer', method: 'GET', path: '/screenshot/'})];
    assert.ok(body.messages.some(message => message.images?.length));
    assert.ok(body.messages.every(message => !String(message.content).includes('imageBase64')));
    return [];
  });
  for (const [imageBase64, imageMimeType] of [[PNG, 'image/png'], [JPEG, 'image/jpeg']]) {
    await writeFile(path.join(f.home, 'noca-image.json'), JSON.stringify({imageBase64, imageMimeType}));
    const result = await f.chat('Observe the available NOCA desktop screenshot.');
    const action = result.message.actions.find(item => item.tool === 'noca_request');
    assert.equal(action.success, true); assert.equal(action.modelCanSeeScreenshot, true);
    await assertScreenshot(f, action, imageBase64, imageMimeType);
    assert.ok(!JSON.stringify(result.message).includes(imageBase64));
    assert.ok(!(await readFile(path.join(f.home, 'data/sessions.json'), 'utf8')).includes(imageBase64));
  }
  assert.deepEqual(f.errors, []);
});

test('non-vision models receive screenshot metadata while the image remains available to the user', async t => {
  const f = await fixture(t, {vision: false});
  await writeFile(path.join(f.home, 'noca-image.json'), JSON.stringify({imageBase64: PNG, imageMimeType: 'image/png'}));
  f.setPlan(({body, results}) => {
    assert.ok(body.messages.every(message => !message.images?.length));
    assert.ok(body.messages.every(message => !String(message.content).includes(PNG)));
    return results.length ? [] : [tool('noca_request', {service: 'computer', method: 'GET', path: '/screenshot/'})];
  });
  const result = await f.chat('Observe NOCA and report the screenshot availability.');
  const action = result.message.actions.find(item => item.tool === 'noca_request');
  assert.equal(action.modelCanSeeScreenshot, false);
  assert.match(action.visionNote, /does not advertise vision/);
  await assertScreenshot(f, action, PNG, 'image/png');
  assert.deepEqual(f.errors, []);
});

test('invalid NOCA screenshot data is not saved or attached and does not erase the controller result', async t => {
  const f = await fixture(t), invalid = Buffer.from('not an image').toString('base64');
  await writeFile(path.join(f.home, 'noca-image.json'), JSON.stringify({imageBase64: invalid, imageMimeType: 'image/png'}));
  f.setPlan(({body, results}) => {
    if (!results.length) return [tool('noca_request', {service: 'computer', method: 'GET', path: '/screenshot/'})];
    const value = results.at(-1).value;
    assert.equal(value.success, true); assert.equal(value.response.data.state.header.state_id, 'fixture-state');
    assert.match(value.screenshotError, /unsupported|oversized/);
    assert.ok(body.messages.every(message => !message.images?.length));
    return [];
  });
  const result = await f.chat('Inspect the NOCA screenshot result once.');
  const action = result.message.actions.find(item => item.tool === 'noca_request');
  assert.equal(action.success, true); assert.equal(action.screenshotUrl, undefined);
  assert.equal(action.modelCanSeeScreenshot, false); assert.ok(action.screenshotError);
  assert.ok(!JSON.stringify(result.message).includes(invalid));
  assert.deepEqual(f.errors, []);
});

test('direct-to-project-team handoff preserves NOCA ownership, role permissions and screenshot delivery', async t => {
  const f = await fixture(t), project = 'noca-project', folder = path.join(f.home, 'projects', project);
  await mkdir(folder, {recursive: true});
  await writeFile(path.join(folder, 'index.html'), '<!doctype html><title>NOCA fixture</title><p>Inspect me.</p>');
  await writeFile(path.join(f.home, 'noca-image.json'), JSON.stringify({imageBase64: PNG, imageMimeType: 'image/png'}));
  f.setPlan(({results}) => results.length ? [] : [tool('noca_request', {service: 'terminal', method: 'GET', path: '/command/working-directory'})]);
  const direct = await f.chat('Inspect only the NOCA terminal working directory.');
  const directRequest = (await f.trace()).find(call => call.method === 'request');
  assert.equal(directRequest.context.sessionId, direct.sessionId);
  f.setPlan(({body, role, results}) => {
    if (role === 'Orchestrator') return [];
    assert.ok(NOCA_NAMES.every(name => toolNames(body).includes(name)), role + ' needs NOCA tools');
    if (role === 'Researcher' && !results.length)
      return [tool('noca_request', {service: 'terminal', method: 'GET', path: '/command/working-directory'})];
    if (!results.length || role === 'Researcher' && results.length === 1)
      return [tool('noca_request', {service: 'computer', method: 'GET', path: '/screenshot/'})];
    assert.ok(body.messages.some(message => message.images?.includes(PNG)), role + ' must receive actual image pixels');
    assert.ok(body.messages.every(message => !String(message.content).includes('imageBase64')));
    if (role === 'Coding agent' && results.length === 1)
      return [tool('site_write', {project, file: 'README.md', content: '# NOCA project fixture\n'})];
    return [];
  });
  const result = await f.chat('Use all six agents to improve project noca-project, inspect its current desktop with NOCA, and add a README for this fixture.', {systemInstructions: ''}, direct.sessionId);
  assert.ok(result.message.team, JSON.stringify(result.message));
  const task = await f.task(result.message.team.id);
  assert.deepEqual(f.errors, []);
  const requests = (await f.trace()).filter(call => call.method === 'request');
  const screenshots = requests.filter(call => call.args.path === '/screenshot/');
  const terminalReads = requests.filter(call => call.args.service === 'terminal');
  assert.equal(screenshots.length, 5);
  assert.equal(terminalReads.length, 2, 'The same terminal is inspected before and after the automatic-team handoff.');
  assert.deepEqual(screenshots.map(call => call.context.readOnly), [true, false, false, true, false]);
  assert.equal(task.sourceChat.sessionId, direct.sessionId);
  assert.ok(requests.every(call => call.context.runEnabled === false && call.context.sessionId === direct.sessionId),
    'An automatic team must retain its source chat NOCA owner instead of taking a new terminal/browser lease.');
  const actions = task.actions.filter(action => action.tool === 'noca_request' && action.screenshotUrl);
  assert.equal(actions.length, 5);
  for (const action of actions) await assertScreenshot(f, action, PNG, 'image/png');
  assert.ok(!JSON.stringify(task).includes(PNG));
  assert.equal(await readFile(path.join(folder, 'README.md'), 'utf8'), '# NOCA project fixture\n');
});
