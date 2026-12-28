import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, cp, readFile, writeFile, readdir, rm } from 'node:fs/promises';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODEL = 'qwen3:14b';
const ROLE_NAMES = ['Orchestrator', 'Researcher', 'Coding agent', 'Testing agent', 'Review agent', 'Improvement agent'];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function within(promise, milliseconds, describe) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(describe())), milliseconds); })]); }
  finally { clearTimeout(timer); }
}
function verifiedFixtureRoot(directory) {
  assert.equal(path.isAbsolute(directory), true, 'Fixture cleanup requires an absolute path');
  const absolute = path.resolve(directory), parent = path.resolve(tmpdir());
  const normalized = value => process.platform === 'win32' ? value.toLowerCase() : value;
  assert.equal(normalized(path.dirname(absolute)), normalized(parent), 'Fixture cleanup must remain directly inside tmpdir');
  assert.match(path.basename(absolute), /^vanta-auto-teams-[A-Za-z0-9]+$/, 'Fixture cleanup requires the intended temporary prefix');
  return absolute;
}
async function until(predicate, message, attempts = 160) {
  for (let i = 0; i < attempts; i++) { if (await predicate()) return; await wait(35); }
  throw Error(message);
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
function eventsFrom(text) { return text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)); }

// Every model response and all project files belong to a throwaway loopback fixture.
// This suite never contacts a real model, installs packages, or changes production data.
async function fixture(t, { blockOrchestrator = false, failDirectProject = null, directInspectProjects = [], holdRole = null, holdAt = 1, roleOutputs = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'vanta-auto-teams-'));
  for (const file of ['server.mjs', 'package.json','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs']) await cp(path.join(sourceRoot, file), path.join(root, file));
  for (const folder of ['public', 'tools']) await cp(path.join(sourceRoot, folder), path.join(root, folder), { recursive: true });
  const calls = [];
  let blocked = false,releaseModel=null,heldModel=false;
  let holdTags = false;
  const pendingTags = [];
  const tags = () => JSON.stringify({ models: [MODEL, 'fixture-alternate:7b'].map(name => ({ name, capabilities: ['completion', 'tools', 'thinking'] })) });
  const mock = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') {
      if (holdTags) { holdTags = false; pendingTags.push(res); return; }
      return res.end(tags());
    }
    if (req.url === '/api/ps') return res.end('{"models":[]}');
    if (req.url !== '/api/chat') { res.statusCode = 404; return res.end('{}'); }
    let raw = ''; for await (const part of req) raw += part;
    const payload = JSON.parse(raw);
    const system = payload.messages.find(message => message.role === 'system')?.content || '';
    const role = ROLE_NAMES.find(name => system.includes(`Your role is ${name}.`)) || 'Direct';
    const user = payload.messages.find(message => message.role === 'user')?.content || '';
    const latestUser = payload.messages.filter(message => message.role === 'user').at(-1)?.content || '';
    const project = user.match(/^PROJECT:\s*([a-z0-9-]+)\s*$/m)?.[1];
    const recordedCall={role,project,payload,transportClosed:false};calls.push(recordedCall);
    res.once('close',()=>{recordedCall.transportClosed=true;});
    res.setHeader('content-type', 'application/x-ndjson');
    if (blockOrchestrator && !blocked && role === 'Orchestrator') {
      blocked = true;
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'Planning is in progress.' }, done: false }) + '\n');
      return; // Stop must abort this open inference stream, not silently finish the task.
    }
    try {
      if(holdRole===role&&!heldModel&&calls.filter(call=>call.role===role).length===holdAt){heldModel=true;await new Promise(resolve=>releaseModel=resolve);}
      const hadTool = payload.messages.some(message => message.role === 'tool');
      let toolCalls = [];
      if (role === 'Direct' && !hadTool && latestUser.includes('TARGET-INSPECTION') && directInspectProjects.length) {
        toolCalls = directInspectProjects.flatMap(project => [
          { function: { name: 'site_files', arguments: { project } } },
          { function: { name: 'file_read', arguments: { file: project + '/bot/engine.py' } } },
        ]);
      } else if (role === 'Direct' && failDirectProject && payload.messages.filter(message => message.role === 'tool').length < 2) {
        toolCalls = [{ function: { name: 'site_foo', arguments: { project: failDirectProject, file: 'index.html' } } }];
      } else if (role === 'Coding agent' && !hadTool && project && system.includes('PROJECT TYPE: application') && !system.includes('SELF-IMPROVEMENT:') && payload.tools?.some(tool => tool.function.name === 'site_write')) {
        toolCalls = [{ function: { name: 'site_write', arguments: { project, file: 'server.mjs', content: 'export const health = () => "fixture Node service";\n' } } }];
      } else if (role === 'Coding agent' && !hadTool && project && payload.tools?.some(tool => tool.function.name === 'site_patch')) {
        const file = system.includes('SELF-IMPROVEMENT:') ? 'public/index.html' : 'index.html';
        const text = await readFile(path.join(root, 'projects', project, file), 'utf8');
        const titleEdit = user.includes('Change the title in index.html');
        const search = file.startsWith('public/') || titleEdit ? text.match(/<title>[^<]*<\/title>/)?.[0] : text.match(/<h1>[^<]*<\/h1>/)?.[0];
        assert.ok(search, 'Mock needs an actual existing edit target');
        const replacement = file.startsWith('public/') ? '<title>Vanta automatic-team fixture</title>' : titleEdit ? '<title>Updated title</title>'
          : search.includes('Built by six real roles') ? '<h1>Built by six real roles, reviewed</h1>' : '<h1>Built by six real roles</h1>';
        toolCalls = [{ function: { name: 'site_patch', arguments: { project, file, search, replacement } } }];
      } else if (role === 'Direct' && !hadTool && user.includes('Change the title in index.html')) {
        toolCalls = [{ function: { name: 'site_patch', arguments: { project: 'small-edit', file: 'index.html', search: '<title>Before</title>', replacement: '<title>After</title>' } } }];
      }
      res.write(JSON.stringify({ message: { role: 'assistant', content: toolCalls.length ? '' : role === 'Direct' ? 'Direct fixture answer.' : roleOutputs[role] ?? `${role}: completed the assigned work using actual fixture results.`, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, done: false }) + '\n');
      res.end(JSON.stringify({ done: true, prompt_eval_count: 30, eval_count: 12, eval_duration: 1000000, total_duration: 2000000 }) + '\n');
    } catch (error) { res.end(JSON.stringify({ error: error.message }) + '\n'); }
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${await freePort()}`;
  const app = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, env: { ...process.env, VANTA_HOME: root, VANTA_SOURCE_ROOT: root, VANTA_PUBLIC_ROOT: path.join(root, 'public'), VANTA_NODE_BINARY: process.execPath,
      OPENAI_API_KEY: '', PORT: new URL(base).port, OLLAMA_BASE: `http://127.0.0.1:${mock.address().port}`, OPEN_BROWSER: '0', VANTA_HEARTBEAT_MS: '50' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const appClosed = new Promise(resolve => app.once('close', resolve));
  let logs = ''; app.stdout.on('data', data => logs += data); app.stderr.on('data', data => logs += data);
  t.after(async () => {
    try {
      if (app.exitCode === null && app.signalCode === null) app.kill('SIGTERM');
      await within(appClosed, 10000, () => 'Fixture server did not close before cleanup: ' + logs);
    } finally { mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); }
    await rm(verifiedFixtureRoot(root), { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  async function api(route, method = 'GET', body) {
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, text };
  }
  await until(async () => { if (app.exitCode !== null) throw Error(logs); try { return (await api('/api/teams')).status === 200; } catch { return false; } }, 'Fixture did not become ready: ' + logs);
  async function create(model = MODEL) { const response = await api('/api/sessions', 'POST', { model }); assert.equal(response.status, 201, response.text); return response.data.session.id; }
  const request = (content, options = {}) => ({ content, model: MODEL, agent: true, web: false, run: false, computer: false, publish: false, cloudMode: 'local', profile: 'balanced', options: { num_ctx: 4096, think: false }, ...options });
  async function message(id, content, options = {}, endpoint = 'messages') {
    const response = await api(`/api/sessions/${id}/${endpoint}`, 'POST', request(content, options));
    assert.equal(response.status, 200, response.text);
    const events = eventsFrom(response.text); const done = events.findLast(event => event.type === 'done');
    assert.ok(done, 'The normal chat stream needs an authoritative terminal response: ' + response.text);
    const saved = (await api(`/api/sessions/${id}`)).data.session.messages.at(-1);
    assert.equal(saved.id, done.message.id); assert.equal(saved.content, done.message.content);
    return { events, done, saved, response };
  }
  return { root, base, calls, api, create, request, message, logs: () => logs,
    modelHeld:()=>Boolean(releaseModel),releaseModel:()=>{releaseModel?.();releaseModel=null;},
    holdNextTags: () => { holdTags = true; }, discoveryBlocked: () => pendingTags.length > 0,
    releaseTags: () => { for (const response of pendingTags.splice(0)) response.end(tags()); } };
}

test('analysis passes full code to reviewers and returns the complete final answer without irrelevant tool instructions', async t => {
  const proposal='BEGIN_PROPOSAL\n'+'value = "fixture"\n'.repeat(1000)+'END_PROPOSAL\nTests were not executed.';
  const final=proposal+'\nFinal corrected deliverable.';
  const f=await fixture(t,{roleOutputs:{'Coding agent':proposal,'Improvement agent':final}}),id=await f.create();
  const result=await f.message(id,'Use all six agents to design the architecture for a Python queue. Provide complete proposed code and review it, without changing files.',{options:{num_ctx:65536,think:false}});
  assert.equal(result.saved.team.type,'analysis');assert.equal(result.saved.team.status,'completed',result.response.text);
  for(const role of ['Testing agent','Review agent','Improvement agent']){
    const call=f.calls.find(item=>item.role===role);assert.ok(call,role);assert.ok(call.payload.messages.some(message=>message.content?.includes(proposal)),role+' must see every line');
  }
  assert.ok(result.saved.content.includes(final),'Final answer must include the entire corrected deliverable');
  for(const call of f.calls){assert.ok(!call.payload.tools?.length);const system=call.payload.messages[0].content;assert.doesNotMatch(system,/PYTHON PIPELINE|Use file_list|pyinstaller --/);}
  assert.deepEqual(f.calls.map(item=>item.role),ROLE_NAMES);
});

test('normal chat automatically runs all six real roles, saves edits and reuses the task on regeneration', async t => {
  const f = await fixture(t), id = await f.create();
  const content = 'Build a complete website project named team-site with a homepage, settings page, tests, and a code review.';
  const result = await f.message(id, content);
  const updates = result.events.filter(event => event.type === 'team');
  assert.ok(updates.length > 1, result.response.text);
  assert.equal(result.saved.team.automatic, true);
  assert.equal(result.saved.team.status, 'completed', result.response.text);
  assert.ok(result.saved.team.reason);
  assert.equal(result.saved.team.steps.length, 6);
  assert.ok(result.saved.team.steps.every(step => step.status === 'completed'));
  const roles = f.calls.map(call => call.role).filter((role, index, array) => role !== 'Direct' && role !== array[index - 1]);
  assert.deepEqual(roles, ROLE_NAMES, 'Six sequential model contexts must actually execute');
  assert.ok(!f.calls.some(call => call.role === 'Direct'), 'Normal agent execution must not race its delegated team');
  const task = (await f.api(`/api/teams/${result.saved.team.id}`)).data.task;
  assert.equal(task.sourceChat.sessionId, id);
  assert.equal(task.sourceChat.assistantId, result.saved.id);
  assert.ok(task.sourceChat.messageId);
  assert.equal(task.web, false); assert.equal(task.run, false); assert.equal(task.computer, false); assert.equal(task.publish, false);
  assert.equal(task.cloudMode, 'local'); assert.equal(task.model, MODEL);
  assert.ok(task.steps.find(step => step.id === 'coder').calls > 0);
  assert.match(await readFile(path.join(f.root, 'projects', task.project, 'index.html'), 'utf8'), /Built by six real roles/);
  assert.ok(!/no_local_changes|did not create or change local files/i.test(result.saved.content), 'Ordinary workflow finalization must not replace the team result');
  assert.ok(f.calls.every(call => call.payload.model === MODEL));
  assert.ok(f.calls.every(call => !call.payload.tools?.some(tool => ['search_web', 'site_task', 'site_install'].includes(tool.function.name))));
  const beforeCalls = f.calls.length;
  const regenerated = await f.message(id, content, {}, 'regenerate');
  assert.equal(regenerated.saved.team.id, task.id, 'Regeneration redisplays its existing task');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 1);
  assert.equal(f.calls.length, beforeCalls, 'Regeneration must not repeat model calls or saved edits');
});

test('complex follow-up work reuses its chat project instead of creating a second workspace', async t => {
  const f = await fixture(t), id = await f.create();
  const first = await f.message(id, 'Build a complete website project named followup-site with a homepage, tests and a review.');
  const next = await f.message(id, 'Refactor this project and review the changes and tests.');
  assert.ok(next.saved.team, next.response.text);
  assert.equal(next.saved.team.type, 'project', next.response.text);
  assert.equal(next.saved.team.status, 'completed', next.response.text);
  assert.notEqual(next.saved.team.id, first.saved.team.id);
  assert.equal(next.saved.team.project, first.saved.team.project);
  assert.match(await readFile(path.join(f.root, 'projects', first.saved.team.project, 'index.html'), 'utf8'), /reviewed/);
});

test('simple questions, small edits, execution-only requests and Agent-off keep the direct path', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.root, 'projects', 'small-edit'), { recursive: true });
  await writeFile(path.join(f.root, 'projects', 'small-edit', 'index.html'), '<!doctype html><title>Before</title><h1>Small fixture</h1>');
  for (const [content, options] of [
    ['Hello, what is 2 + 2?', {}],
    ['Change the title in index.html in project small-edit to Updated title.', {}],
    ['Run the tests in project small-edit.', {}],
    ['Build a complete website project named disabled-site with tests and a review.', { agent: false }],
  ]) {
    const result = await f.message(await f.create(), content, options);
    assert.ok(!result.saved.team, result.response.text);
    assert.ok(!result.events.some(event => event.type === 'team'), result.response.text);
  }
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0);
  assert.ok(f.calls.every(call => call.role === 'Direct'));
  assert.match(await readFile(path.join(f.root, 'projects', 'small-edit', 'index.html'), 'utf8'), /<title>After<\/title>/);
});

test('an in-flight duplicate cannot enqueue another team and Stop cancels the linked role', async t => {
  const f = await fixture(t, { blockOrchestrator: true }), id = await f.create();
  const content = 'Build a complete website project named stop-site with a homepage, tests, and a code review.';
  const body = f.request(content);
  const response = await fetch(`${f.base}/api/sessions/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200);
  const stream = response.text();
  await until(() => f.calls.some(call => call.role === 'Orchestrator'), 'The linked team did not start');
  const duplicate = await f.api(`/api/sessions/${id}/messages`, 'POST', body);
  assert.equal(duplicate.status, 409);
  const before = (await f.api('/api/teams')).data.tasks;
  assert.equal(before.length, 1);
  const stopped = await f.api(`/api/sessions/${id}/stop`, 'POST', {});
  assert.equal(stopped.status, 200); assert.equal(stopped.data.stopped, true);
  const events = eventsFrom(await stream), done = events.findLast(event => event.type === 'done');
  assert.ok(done);
  assert.equal(done.message.responseState, 'stopped');
  assert.equal(done.message.team.id, before[0].id);
  await until(async () => (await f.api(`/api/teams/${before[0].id}`)).data.task.status === 'cancelled', 'Stop did not cancel its team');
  assert.ok(!f.calls.some(call => call.role === 'Coding agent'), 'No later role should execute after Stop');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 1);
});

test('automatic Vanta self-improvement after other project work remains staged and targets Vanta', async t => {
  const f = await fixture(t), id = await f.create();
  const previous = await f.message(id, 'Build a complete website project named unrelated-site with a homepage, tests and a review.');
  const original = await readFile(path.join(f.root, 'public', 'index.html'), 'utf8');
  const result = await f.message(id, 'Improve Vanta itself by updating the dashboard title, reviewing the implementation and preparing a tested patch.');
  assert.ok(result.saved.team, result.response.text);
  const task = (await f.api(`/api/teams/${result.saved.team.id}`)).data.task;
  assert.equal(task.type, 'self-improve');
  assert.notEqual(task.project, previous.saved.team.project, 'Vanta itself must not inherit the unrelated project');
  assert.equal(task.status, 'awaiting_approval', JSON.stringify(task.validation));
  assert.equal(await readFile(path.join(f.root, 'public', 'index.html'), 'utf8'), original);
  assert.match(await readFile(path.join(f.root, 'projects', task.project, 'public', 'index.html'), 'utf8'), /automatic-team fixture/);
  assert.deepEqual(await readFile(path.join(f.root, 'projects', task.project, 'tools', 'research-documents.mjs')),
    await readFile(path.join(sourceRoot, 'tools', 'research-documents.mjs')),
    'Self-improvement must stage the real research reader dependency alongside its server import');
  assert.ok(task.baseline['tools/research-documents.mjs'], 'The research reader must be included in the reviewed source baseline');
  assert.ok(task.proposal.changes.some(change => change.file === 'public/index.html'));
  assert.equal(result.saved.team.status, 'awaiting_approval');
  const retry = await f.message(id, 'Retry the Vanta self-improvement task.');
  const retriedTask = (await f.api(`/api/teams/${retry.saved.team.id}`)).data.task;
  assert.notEqual(retriedTask.id, task.id);
  assert.equal(retriedTask.type, 'self-improve', 'Retry must not become an ordinary project task on the old snapshot');
  assert.notEqual(retriedTask.project, task.project, 'Retry creates a fresh isolated snapshot');
  assert.equal(retriedTask.status, 'awaiting_approval', JSON.stringify(retriedTask.validation));
  assert.deepEqual(await readFile(path.join(f.root, 'projects', retriedTask.project, 'tools', 'research-documents.mjs')),
    await readFile(path.join(sourceRoot, 'tools', 'research-documents.mjs')),
    'Retried self-improvement must preserve the research reader dependency');
  assert.equal(await readFile(path.join(f.root, 'public', 'index.html'), 'utf8'), original);
});

test('explicit six-role architecture work uses analysis contexts without creating a dummy project', async t => {
  const f = await fixture(t), id = await f.create();
  const before = await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const result = await f.message(id, 'Use all six agents to design the architecture for a distributed cache and review failure modes; explain the design without changing any files.');
  assert.ok(result.saved.team, result.response.text);
  const task = (await f.api(`/api/teams/${result.saved.team.id}`)).data.task;
  assert.equal(task.type, 'analysis');
  assert.equal(task.status, 'completed', JSON.stringify(task.events));
  assert.equal(task.steps.length, 6);
  assert.ok(task.steps.every(step => step.status === 'completed'));
  const roles = f.calls.map(call => call.role).filter((role, index, array) => role !== 'Direct' && role !== array[index - 1]);
  assert.deepEqual(roles, ROLE_NAMES);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; }), before);
  assert.ok(f.calls.every(call => !call.payload.tools?.some(tool => ['site_write', 'site_patch', 'site_create', 'site_task'].includes(tool.function.name))));
  const retried = await f.api(`/api/teams/${task.id}/retry`, 'POST', {});
  assert.equal(retried.status, 201, retried.text);
  assert.notEqual(retried.data.task.id, task.id, 'The explicit Team retry action starts a new analysis pass');
  await until(async () => !['queued', 'running'].includes((await f.api(`/api/teams/${retried.data.task.id}`)).data.task.status), 'Retried analysis did not finish');
  const next = (await f.api(`/api/teams/${retried.data.task.id}`)).data.task;
  assert.equal(next.type, 'analysis'); assert.equal(next.status, 'completed');
  assert.equal(next.model, task.model); assert.equal(next.cloudMode, task.cloudMode);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; }), before);
  assert.ok(f.calls.every(call => !call.payload.tools?.some(tool => ['site_write', 'site_patch', 'site_create', 'site_task'].includes(tool.function.name))));
  const continued = await f.message(id, 'Continue the architecture analysis and review the failure modes.');
  assert.ok(continued.saved.team, continued.response.text);
  assert.equal(continued.saved.team.type, 'analysis', 'An analysis follow-up must not convert its logical task scope into a real project');
  assert.equal(continued.saved.team.status, 'completed', continued.response.text);
  assert.notEqual(continued.saved.team.id, task.id);
  assert.notEqual(continued.saved.team.id, next.id);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; }), before);
  assert.ok(f.calls.every(call => !call.payload.tools?.some(tool => ['site_write', 'site_patch', 'site_create', 'site_task', 'site_install', 'site_dev_start', 'file_write', 'python_run'].includes(tool.function.name))), 'Analysis continuations must retain read-only capabilities');
});

test('Python architecture analysis completes all roles and retry without a project inventory or execution routes', async t => {
  const f = await fixture(t), id = await f.create();
  const before = await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const result = await f.message(id, 'Use all six agents to analyze a Python asynchronous ingestion worker architecture and review its memory constraints. Explain the design without changing files.', {run:true});
  assert.ok(result.saved.team, result.response.text);
  const task = (await f.api(`/api/teams/${result.saved.team.id}`)).data.task;
  assert.equal(task.type, 'analysis'); assert.equal(task.projectType, 'python'); assert.equal(task.run, true);
  assert.equal(task.status, 'completed', task.error || JSON.stringify(task.events));
  assert.equal(task.projectState, undefined); assert.equal(task.projectIdentity, undefined);
  assert.ok(task.steps.every(step => step.status === 'completed'));
  assert.deepEqual([...new Set(f.calls.map(call => call.role).filter(role => role !== 'Direct'))], ROLE_NAMES);
  const retry = await f.api(`/api/teams/${task.id}/retry`, 'POST', {});
  assert.equal(retry.status, 201, retry.text);
  await until(async () => !['queued', 'running'].includes((await f.api(`/api/teams/${retry.data.task.id}`)).data.task.status), 'Python analysis retry did not finish');
  const retried = (await f.api(`/api/teams/${retry.data.task.id}`)).data.task;
  assert.equal(retried.type, 'analysis'); assert.equal(retried.projectType, 'python'); assert.equal(retried.status, 'completed', retried.error);
  const continued = await f.message(id, 'Continue the Python architecture analysis and review the failure modes.', {run:true});
  assert.equal(continued.saved.team.type, 'analysis'); assert.equal(continued.saved.team.status, 'completed', continued.response.text);
  assert.ok(f.calls.every(call => !call.payload.tools?.some(tool => ['site_task','site_install','site_create','site_write','python_run','python_build'].includes(tool.function.name))));
  assert.ok(f.calls.every(call => !call.payload.messages.some(message => message.role === 'system' && message.content.includes('PYTHON EXECUTION ROUTES:'))));
  assert.deepEqual(await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; }), before);
});

test('an unchanged failed proposal escalates to the six-role team without re-executing the failure', async t => {
  const f = await fixture(t, { failDirectProject: 'retry-site' }), id = await f.create();
  await mkdir(path.join(f.root, 'projects', 'retry-site'), { recursive: true });
  await writeFile(path.join(f.root, 'projects', 'retry-site', 'index.html'), '<!doctype html><title>Before retry</title><h1>Retry fixture</h1>');
  const result = await f.message(id, 'Change the title in index.html in project retry-site to Updated title.');
  assert.ok(result.saved.team, result.response.text);
  assert.match(result.saved.team.reason, /error|fail|recover/i);
  assert.equal(result.saved.team.project, 'retry-site');
  assert.equal(result.saved.team.status, 'completed');
  assert.equal(f.calls.filter(call => call.role === 'Direct').length, 2, 'Escalate after the model repeats its failed proposal');
  const skipped=result.saved.actions.filter(action=>action.code==='REPEATED_FAILED_CALL');
  assert.equal(skipped.length,1);assert.equal(skipped[0].executed,false);assert.equal(skipped[0].success,false);
  assert.deepEqual(f.calls.map(call => call.role).filter((role, index, array) => role !== 'Direct' && role !== array[index - 1]), ROLE_NAMES);
  assert.match(await readFile(path.join(f.root, 'projects', 'retry-site', 'index.html'), 'utf8'), /<title>Updated title<\/title>/);
  assert.equal((await f.api('/api/teams')).data.tasks.length, 1);
});

test('an adaptive read-only project review runs inspection roles without write or execution capabilities', async t => {
  const f = await fixture(t), id = await f.create();
  const directory = path.join(f.root, 'projects', 'review-site');
  await mkdir(directory, { recursive: true });
  const html = '<!doctype html><title>Review me</title><h1>Original source</h1>';
  const packageText = JSON.stringify({ name: 'review-site', version: '1.0.0', scripts: { test: 'node must-not-run.js', build: 'node must-not-run.js' } });
  await writeFile(path.join(directory, 'index.html'), html);
  await writeFile(path.join(directory, 'package.json'), packageText);
  await writeFile(path.join(directory, 'must-not-run.js'), 'require("node:fs").writeFileSync("executed.txt", "Review must not execute a project script");\n');
  const result = await f.message(id, 'Review and audit the architecture and reliability of project review-site. Do not change any files or run project code.', { run: true, computer: true });
  assert.ok(result.saved.team, result.response.text);
  assert.equal(result.saved.team.status, 'completed', result.response.text);
  const roles = f.calls.map(call => call.role).filter((role, index, array) => role !== 'Direct' && role !== array[index - 1]);
  assert.deepEqual(roles, ['Orchestrator','Researcher','Review agent']);
  const task=(await f.api(`/api/teams/${result.saved.team.id}`)).data.task;
  assert.equal(task.steps.filter(step=>step.status==='skipped').length,3);
  const forbidden = ['site_write', 'site_patch', 'site_create', 'site_task', 'site_install', 'site_dev_start', 'file_write', 'python_run', 'browser_automate', 'desktop_click', 'desktop_type'];
  assert.ok(f.calls.every(call => !call.payload.tools?.some(tool => forbidden.includes(tool.function.name))), 'A review must not grant mutating or executable tools to any role');
  assert.equal(await readFile(path.join(directory, 'index.html'), 'utf8'), html);
  assert.equal(await readFile(path.join(directory, 'package.json'), 'utf8'), packageText);
  assert.ok(!(await readdir(directory)).includes('executed.txt'), 'Automatic validation must not execute npm scripts during a read-only review');
});

test('automatic delegation retains the session model when the request omits its model field', async t => {
  const f = await fixture(t), selectedModel = 'fixture-alternate:7b', id = await f.create(selectedModel);
  const result = await f.message(id, 'Build a complete website project named selected-model-site with a homepage, tests and a code review.', { model: undefined });
  assert.ok(result.saved.team, result.response.text);
  assert.equal(result.saved.team.model, selectedModel);
  assert.equal((await f.api(`/api/teams/${result.saved.team.id}`)).data.task.model, selectedModel);
  assert.ok(f.calls.length >= 6);
  assert.ok(f.calls.every(call => call.payload.model === selectedModel), 'Every role must retain the selected model');
});

test('Stop during model discovery cannot enqueue a team or create a workspace after the response is stopped', async t => {
  const f = await fixture(t), id = await f.create();
  f.holdNextTags();
  const response = await fetch(`${f.base}/api/sessions/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(f.request('Build a complete website project named discovery-stop with a homepage, tests and a review.')), signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200);
  const stream = response.text();
  await until(f.discoveryBlocked, 'The model availability check was not held by the mock');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0, 'Validation has not enqueued anything yet');
  const stopped = await f.api(`/api/sessions/${id}/stop`, 'POST', {});
  assert.equal(stopped.data.stopped, true);
  f.releaseTags();
  const events = eventsFrom(await stream), done = events.findLast(event => event.type === 'done');
  assert.equal(done?.message.responseState, 'stopped');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0, 'Stopping validation must not start a later background task');
  assert.equal(f.calls.length, 0, 'No role inference should run after the user stopped the request');
  const directories = await readdir(path.join(f.root, 'projects')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  assert.ok(!directories.includes('discovery-stop'));
});

test('project description prose never becomes a folder name and verified project type is retained', async t => {
  const f = await fixture(t), id = await f.create();
  const first = await f.message(id, 'Build a complete website project named brief-site with a homepage, tests and a review.');
  const next = await f.message(id, 'Refactor this project. This project uses TypeScript and React rather than bot/engine.py. Review the implementation and tests.');
  assert.ok(next.saved.team, next.response.text);
  assert.equal(next.saved.team.project, first.saved.team.project);
  assert.equal(next.saved.team.projectType, 'website', 'A mentioned Python path must not override the existing project type');
  assert.equal(next.saved.team.status, 'completed', next.response.text);
  assert.ok(!(await readdir(path.join(f.root, 'projects'))).includes('uses'));
  assert.equal((await f.api('/api/teams')).data.tasks.length, 2);
  const named = await f.message(await f.create(), 'Build a complete website project named uses with a homepage, tests and a review.');
  assert.equal(named.saved.team.project, 'uses', 'An explicitly named folder remains valid even when its name is an ordinary word');
});

test('conflicting copied project context requests the actual target before deploying agents or creating a starter', async t => {
  const f = await fixture(t), id = await f.create();
  const directory = path.join(f.root, 'projects', 'verified-cart');
  await mkdir(path.join(directory, 'bot'), { recursive: true });
  const metadata = JSON.stringify({ version: 1, projectType: 'python' });
  const entry = 'def health_check():\n    return "original verified project"\n';
  const engine = 'def build_cart():\n    return []\n';
  await writeFile(path.join(directory, 'vanta.project.json'), metadata);
  await writeFile(path.join(directory, 'main.py'), entry);
  await writeFile(path.join(directory, 'bot/engine.py'), engine);
  const first = await f.message(id, 'Review the architecture and reliability of project verified-cart. Do not change any files or run project code.');
  assert.equal(first.saved.team.project, 'verified-cart');
  assert.equal(first.saved.team.projectType, 'python');
  assert.equal(first.saved.team.status, 'completed', first.response.text);
  // An older build may already have created this erroneous starter. Its mere
  // existence must not turn the ordinary verb "uses" into a project reference.
  const mistakenStarter = path.join(f.root, 'projects', 'uses');
  await mkdir(mistakenStarter);
  await writeFile(path.join(mistakenStarter, 'vanta.project.json'), metadata);
  await writeFile(path.join(mistakenStarter, 'main.py'), 'print("old unrelated starter")\n');
  const originalProjects = await readdir(path.join(f.root, 'projects'));
  const beforeCalls = f.calls.length;
  const next = await f.message(id, 'Use all six agents to fix this project. This project uses TypeScript and a Brave extension rather than bot/engine.py. Implement the changes and verify them.');
  assert.equal(next.saved.delegation.status, 'needs_context');
  assert.equal(next.saved.delegation.reason, 'conflicting_project_context');
  assert.equal(next.saved.delegation.project, 'verified-cart');
  assert.equal(next.saved.delegation.existingProjectType, 'python');
  assert.equal(next.saved.delegation.describedProjectType, 'application');
  assert.match(next.saved.content, /Confirm the intended existing project folder/);
  assert.match(next.saved.content, /No agents were started/);
  assert.equal(next.saved.team, undefined);
  assert.equal(next.saved.workflow, undefined);
  assert.equal(next.saved.responseState, 'completed', 'A context question is a completed response, not a model interruption');
  assert.equal(f.calls.length, beforeCalls, 'No role may infer or edit before target context is resolved');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 1);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')), originalProjects);
  assert.equal(await readFile(path.join(directory, 'vanta.project.json'), 'utf8'), metadata);
  assert.equal(await readFile(path.join(directory, 'main.py'), 'utf8'), entry);
  assert.equal(await readFile(path.join(directory, 'bot/engine.py'), 'utf8'), engine);
  const clearTarget = await f.message(id, 'Build a new website project named extension-app with a homepage, tests and a review. This project uses TypeScript and a Brave extension.');
  assert.equal(clearTarget.saved.team.project, 'extension-app');
  assert.equal(clearTarget.saved.team.projectType, 'website');
  assert.equal(clearTarget.saved.team.status, 'completed', clearTarget.response.text);
});

test('explicit start requests deploy all six roles while informational questions stay direct', async t => {
  const f = await fixture(t);
  const directory = path.join(f.root, 'projects', 'start-site');
  await mkdir(directory, { recursive: true });
  const html = '<!doctype html><title>Existing source</title><h1>Preserved source</h1>';
  await writeFile(path.join(directory, 'index.html'), html);
  const result = await f.message(await f.create(), 'Start all six agents to review the architecture of project start-site without changing any files.');
  assert.equal(result.saved.team.status, 'completed', result.response.text);
  assert.equal(result.saved.team.project, 'start-site');
  assert.equal(result.saved.team.readOnly, true);
  assert.deepEqual(f.calls.map(call => call.role).filter((role, index, all) => role !== all[index - 1]), ROLE_NAMES);
  assert.equal(await readFile(path.join(directory, 'index.html'), 'utf8'), html);
  const info = await f.message(await f.create(), 'What do the six agents do?');
  assert.equal(info.saved.team, undefined);
  assert.equal(info.saved.delegation, undefined);
  assert.equal(f.calls.at(-1).role, 'Direct');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 1);
});

test('a JavaScript Node server review retains the actual application without a false website context block', async t => {
  const f=await fixture(t),directory=path.join(f.root,'projects','node-service');
  const files={'package.json':JSON.stringify({name:'node-service',type:'module',main:'server.mjs',scripts:{start:'node server.mjs'}}),'server.mjs':'export const service = "preserved Node application";\n','public/index.html':'<!doctype html><title>Service interface</title><h1>Actual application UI</h1>'};
  await mkdir(path.join(directory,'public'),{recursive:true});for(const [file,content]of Object.entries(files))await writeFile(path.join(directory,file),content);
  const before=await readdir(directory);
  const result=await f.message(await f.create(),'Use all six agents to review the architecture of project node-service. This project uses JavaScript. Do not change any files or run project code.');
  assert.equal(result.saved.delegation,undefined,result.response.text);assert.ok(result.saved.team,result.response.text);
  assert.equal(result.saved.team.project,'node-service');assert.equal(result.saved.team.projectType,'application');assert.equal(result.saved.team.readOnly,true);assert.equal(result.saved.team.status,'completed',result.response.text);
  assert.deepEqual(f.calls.map(call=>call.role).filter((role,index,all)=>role!==all[index-1]),ROLE_NAMES);
  assert.ok(f.calls.every(call=>call.project==='node-service'&&!call.payload.tools?.some(tool=>['site_patch','site_write','site_task','site_install','site_preview'].includes(tool.function.name))));
  assert.deepEqual(await readdir(path.join(f.root,'projects')),['node-service']);assert.deepEqual(await readdir(directory),before);assert.ok(!before.includes('index.html'));
  for(const [file,content]of Object.entries(files))assert.equal(await readFile(path.join(directory,file),'utf8'),content);
});

test('an Electron application described as using React retains its desktop target during six-role review', async t => {
  const f=await fixture(t),directory=path.join(f.root,'projects','electron-client');
  const files={'package.json':JSON.stringify({name:'electron-client',main:'main.cjs',devDependencies:{electron:'1.0.0'},dependencies:{react:'1.0.0'},scripts:{start:'electron .'}}),'main.cjs':'module.exports = {name: "preserved desktop client"};\n','renderer/index.html':'<!doctype html><title>Desktop interface</title><h1>Desktop UI</h1>'};
  await mkdir(path.join(directory,'renderer'),{recursive:true});for(const [file,content]of Object.entries(files))await writeFile(path.join(directory,file),content);
  const before=await readdir(directory);
  const result=await f.message(await f.create(),'Use all six agents to review the architecture of project electron-client. This project uses Electron and React. Do not change any files or run project code.');
  assert.equal(result.saved.delegation,undefined,result.response.text);assert.ok(result.saved.team,result.response.text);
  assert.equal(result.saved.team.project,'electron-client');assert.equal(result.saved.team.projectType,'desktop');assert.equal(result.saved.team.readOnly,true);assert.equal(result.saved.team.status,'completed',result.response.text);
  assert.deepEqual(f.calls.map(call=>call.role).filter((role,index,all)=>role!==all[index-1]),ROLE_NAMES);
  assert.deepEqual(await readdir(path.join(f.root,'projects')),['electron-client']);assert.deepEqual(await readdir(directory),before);
  for(const [file,content]of Object.entries(files))assert.equal(await readFile(path.join(directory,file),'utf8'),content);
});

test('new website and Node service requests inspired by Python get separate correctly typed workspaces', async t => {
  const f=await fixture(t),directory=path.join(f.root,'projects','old-python');
  const metadata=JSON.stringify({version:1,projectType:'python'}),entry='def main():\n    return "preserve the inspiration project"\n';
  await mkdir(directory,{recursive:true});await writeFile(path.join(directory,'vanta.project.json'),metadata);await writeFile(path.join(directory,'main.py'),entry);
  const result=await f.message(await f.create(),'Use all six agents to build a new website inspired by old-python with a homepage, tests, and a code review.');
  assert.equal(result.saved.delegation,undefined,result.response.text);assert.ok(result.saved.team,result.response.text);
  assert.equal(result.saved.team.type,'project',result.response.text);
  assert.match(result.saved.team.project,/^chat-/);assert.notEqual(result.saved.team.project,'old-python');assert.equal(result.saved.team.projectType,'website');assert.equal(result.saved.team.status,'completed',result.response.text);
  assert.ok(f.calls.every(call=>call.project===result.saved.team.project));
  assert.deepEqual((await readdir(path.join(f.root,'projects'))).sort(),['old-python',result.saved.team.project].sort());
  assert.equal(await readFile(path.join(directory,'vanta.project.json'),'utf8'),metadata);assert.equal(await readFile(path.join(directory,'main.py'),'utf8'),entry);assert.deepEqual((await readdir(directory)).sort(),['main.py','vanta.project.json']);
  assert.match(await readFile(path.join(f.root,'projects',result.saved.team.project,'index.html'),'utf8'),/Built by six real roles/);
  const beforeServiceCalls=f.calls.length;
  const service=await f.message(await f.create(),'Use all six agents to build a new Node service inspired by old-python with health checks and a code review.');
  assert.equal(service.saved.delegation,undefined,service.response.text);assert.ok(service.saved.team,service.response.text);
  assert.equal(service.saved.team.type,'project',service.response.text);assert.match(service.saved.team.project,/^chat-/);assert.notEqual(service.saved.team.project,'old-python');assert.notEqual(service.saved.team.project,result.saved.team.project);
  assert.equal(service.saved.team.projectType,'application');assert.equal(service.saved.team.status,'completed',service.response.text);
  assert.ok(f.calls.slice(beforeServiceCalls).every(call=>call.project===service.saved.team.project));
  const serviceFolder=path.join(f.root,'projects',service.saved.team.project);assert.match(await readFile(path.join(serviceFolder,'server.mjs'),'utf8'),/fixture Node service/);assert.ok(!(await readdir(serviceFolder)).includes('index.html'));
  assert.deepEqual((await readdir(path.join(f.root,'projects'))).sort(),['old-python',result.saved.team.project,service.saved.team.project].sort());
  assert.equal(await readFile(path.join(directory,'vanta.project.json'),'utf8'),metadata);assert.equal(await readFile(path.join(directory,'main.py'),'utf8'),entry);assert.deepEqual((await readdir(directory)).sort(),['main.py','vanta.project.json']);
});

test('an explicit team request cannot redirect a custom Computer workspace into projects', async t => {
  const f = await fixture(t), id = await f.create();
  const workspace = path.join(f.root, 'external-source');
  await mkdir(workspace, { recursive: true });
  const original = 'export const original = true;\n';
  await writeFile(path.join(workspace, 'main.js'), original);
  const result = await f.message(id, 'Use all six agents to build an application named external-app and verify its changes.', { computer: true, computerWorkspace: workspace });
  assert.equal(result.saved.delegation.status, 'needs_context');
  assert.equal(result.saved.delegation.reason, 'external_workspace');
  assert.equal(result.saved.delegation.requestedWorkspace, workspace);
  assert.match(result.saved.content, /No agents were started and no replacement project was created/);
  assert.equal(result.saved.team, undefined);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)), []);
  assert.equal(await readFile(path.join(workspace, 'main.js'), 'utf8'), original);
});

test('a missing named repair target requests context rather than creating a replacement project', async t => {
  const f = await fixture(t), id = await f.create();
  const result = await f.message(id, 'Use all six agents to fix the application in project missing-app and verify its tests.');
  assert.equal(result.saved.delegation.status, 'needs_context');
  assert.equal(result.saved.delegation.reason, 'missing_project');
  assert.equal(result.saved.delegation.project, 'missing-app');
  assert.match(result.saved.content, /does not exist/);
  assert.equal(result.saved.team, undefined);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)), []);
});

test('normal chat file inspection establishes verified context before a conflicting copied brief', async t => {
  const f = await fixture(t, { directInspectProjects: ['read-cart'] }), id = await f.create();
  const directory = path.join(f.root, 'projects', 'read-cart');
  await mkdir(path.join(directory, 'bot'), { recursive: true });
  const metadata = JSON.stringify({ version: 1, projectType: 'python' });
  const engine = 'def run():\n    return "actual inspected Python source"\n';
  await writeFile(path.join(directory, 'vanta.project.json'), metadata);
  await writeFile(path.join(directory, 'main.py'), 'def main():\n    return 0\n');
  await writeFile(path.join(directory, 'bot/engine.py'), engine);
  const inspected = await f.message(id, 'Inspect my local files. TARGET-INSPECTION', { computer: true });
  assert.equal(inspected.saved.team, undefined);
  assert.equal(inspected.saved.workflow, undefined);
  assert.deepEqual(inspected.saved.actions.map(action => ({ tool: action.tool, success: action.success, project: action.project })), [
    { tool: 'site_files', success: true, project: 'read-cart' },
    { tool: 'file_read', success: true, project: 'read-cart' },
  ]);
  const plainReply = await f.message(id, 'Thanks for inspecting the files.');
  assert.equal(plainReply.saved.actions.length, 0, 'The context evidence must survive an intervening reply without project tools');
  const mistakenStarter = path.join(f.root, 'projects', 'uses');
  await mkdir(mistakenStarter);
  await writeFile(path.join(mistakenStarter, 'vanta.project.json'), metadata);
  await writeFile(path.join(mistakenStarter, 'main.py'), 'print("old unrelated starter")\n');
  const originalProjects = await readdir(path.join(f.root, 'projects'));
  const beforeCalls = f.calls.length;
  const result = await f.message(id, 'Use all six agents to fix this project. This project uses TypeScript and a Brave extension rather than bot/engine.py. Implement and verify the requested repair.');
  assert.equal(result.saved.delegation.status, 'needs_context');
  assert.equal(result.saved.delegation.reason, 'conflicting_project_context');
  assert.equal(result.saved.delegation.project, 'read-cart', 'The most recent actual file tools establish project context, even without a team or build workflow');
  assert.equal(result.saved.delegation.existingProjectType, 'python');
  assert.match(result.saved.content, /Confirm the intended existing project folder/);
  assert.equal(result.saved.team, undefined);
  assert.equal(result.saved.workflow, undefined);
  assert.equal(f.calls.length, beforeCalls, 'The conflicting brief must not reach an agent model');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0);
  assert.deepEqual(await readdir(path.join(f.root, 'projects')), originalProjects);
  assert.equal(await readFile(path.join(directory, 'bot/engine.py'), 'utf8'), engine);
  assert.equal(await readFile(path.join(directory, 'vanta.project.json'), 'utf8'), metadata);
});

test('ambiguous inspection and quoted example paths cannot choose a missing repair target', async t => {
  const f = await fixture(t, { directInspectProjects: ['first-app', 'second-app'] }), id = await f.create();
  for (const project of ['first-app', 'second-app']) {
    const directory = path.join(f.root, 'projects', project);
    await mkdir(path.join(directory, 'bot'), { recursive: true });
    await writeFile(path.join(directory, 'vanta.project.json'), JSON.stringify({ version: 1, projectType: 'python' }));
    await writeFile(path.join(directory, 'main.py'), 'def main():\n    return 0\n');
    await writeFile(path.join(directory, 'bot/engine.py'), 'def run():\n    return True\n');
  }
  await f.message(id, 'Inspect my local files. TARGET-INSPECTION', { computer: true });
  const beforeCalls = f.calls.length;
  const result = await f.message(id, 'Use all six agents to fix this project and verify its tests.\n\nQuoted example only:\n> projects/first-app/example.py\n```text\nprojects/second-app/example.py\n```');
  assert.equal(result.saved.delegation.status, 'needs_context');
  assert.equal(result.saved.delegation.reason, 'ambiguous_project');
  assert.deepEqual(result.saved.delegation.projectCandidates, ['first-app', 'second-app']);
  assert.equal(result.saved.team, undefined);
  assert.equal(f.calls.length, beforeCalls);
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0);
  const missing = await f.message(await f.create(), 'Use all six agents to fix this project and verify it.\n> Example path: projects/first-app/example.py');
  assert.equal(missing.saved.delegation.status, 'needs_context');
  assert.equal(missing.saved.delegation.reason, 'missing_project_context');
  assert.equal(missing.saved.team, undefined);
  assert.equal(f.calls.length, beforeCalls, 'A quoted path is not evidence that this chat has inspected a project');
  assert.equal((await f.api('/api/teams')).data.tasks.length, 0);
});

test('pause interrupts direct inference, then resumes its edit without replay',async t=>{
 const f=await fixture(t,{holdRole:'Direct'}),id=await f.create();
 await mkdir(path.join(f.root,'projects','small-edit'),{recursive:true});
 const file=path.join(f.root,'projects','small-edit','index.html');await writeFile(file,'<!doctype html><title>Before</title>');
 const pending=f.message(id,'Change the title in index.html in project small-edit to After.');
 await until(()=>f.modelHeld(),'Direct model did not start');
 assert.ok(['pause_requested','paused'].includes((await f.api('/api/sessions/'+id+'/pause','POST',{})).data.control.state));
 await until(()=>f.calls[0].transportClosed,'Pause did not close the held model request');
 f.releaseModel();await until(async()=>(await f.api('/api/sessions/'+id)).data.control?.state==='paused','Direct run did not reach checkpoint');
 await wait(150);assert.match(await readFile(file,'utf8'),/<title>Before<\/title>/);assert.equal(f.calls.length,1);
 assert.equal((await f.api('/api/sessions/'+id+'/resume','POST',{})).data.control.state,'running');
 const result=await pending;assert.match(await readFile(file,'utf8'),/<title>After<\/title>/);
 assert.equal(result.saved.actions.filter(a=>a.tool==='site_patch'&&a.success).length,1);
 assert.equal(f.calls.length,3,'Interrupted request, resumed tool proposal, then final answer');assert.ok(result.events.some(e=>e.type==='run_control'&&e.control.state==='paused'));
 assert.equal((await f.api('/api/sessions/'+id+'/pause','POST',{})).status,409);
});
test('chat and team share pause state; resuming continues all six roles and cancel wakes a paused run',async t=>{
 for(const cancel of [false,true]){
  const f=await fixture(t,{holdRole:'Orchestrator'}),id=await f.create();
  const pending=f.message(id,'Analyze a Python desktop architecture with six roles. Do not create or edit files.');
  await until(()=>f.modelHeld(),'Team model did not start');
  const task=(await f.api('/api/teams')).data.tasks[0];
  assert.ok(['pause_requested','paused'].includes((await f.api('/api/sessions/'+id+'/pause','POST',{})).data.control.state));
  await until(()=>f.calls[0].transportClosed,'Team Pause did not close the held model request');
  f.releaseModel();await until(async()=>(await f.api('/api/teams/'+task.id)).data.task.control?.state==='paused','Team did not pause');
  await wait(150);assert.equal(f.calls.length,1);assert.equal((await f.api('/api/sessions/'+id)).data.control.state,'paused');
  if(cancel)await f.api('/api/teams/'+task.id+'/cancel','POST',{});else await f.api('/api/teams/'+task.id+'/resume','POST',{});
  const result=await pending;
  assert.equal(result.saved.team.status,cancel?'cancelled':'completed',result.response.text);
  if(cancel)assert.equal(f.calls.length,1);else {assert.deepEqual([...new Set(f.calls.map(c=>c.role))],ROLE_NAMES);assert.equal(f.calls.length,ROLE_NAMES.length+1,'Only the interrupted role gets one continuation request');}
 }
});
test('Cancel response ends a paused direct run without applying its retained tool proposal',async t=>{
 const f=await fixture(t,{holdRole:'Direct'}),id=await f.create();
 await mkdir(path.join(f.root,'projects','small-edit'),{recursive:true});
 const file=path.join(f.root,'projects','small-edit','index.html');await writeFile(file,'<!doctype html><title>Before</title>');
 const pending=f.message(id,'Change the title in index.html in project small-edit to After.');
 await until(()=>f.modelHeld(),'Direct model did not start');await f.api('/api/sessions/'+id+'/pause','POST',{});
 f.releaseModel();await until(async()=>(await f.api('/api/sessions/'+id)).data.control?.state==='paused','Direct run did not pause');
 await f.api('/api/sessions/'+id+'/cancel','POST',{});const result=await pending;
 assert.equal(result.saved.responseState,'stopped');assert.equal(f.calls.length,1);assert.equal((await f.api('/api/sessions/'+id)).data.control,null);
 assert.match(await readFile(file,'utf8'),/<title>Before<\/title>/);assert.equal(result.saved.actions.length,0);
});

test('an edit completed before Pause is retained and never repeated on Resume',async t=>{
 const f=await fixture(t,{holdRole:'Direct',holdAt:2}),id=await f.create();
 await mkdir(path.join(f.root,'projects','small-edit'),{recursive:true});
 const file=path.join(f.root,'projects','small-edit','index.html');await writeFile(file,'<!doctype html><title>Before</title>');
 const pending=f.message(id,'Change the title in index.html in project small-edit to After.');
 await until(()=>f.modelHeld(),'Second model request did not start');assert.match(await readFile(file,'utf8'),/<title>After<\/title>/);
 await f.api('/api/sessions/'+id+'/pause','POST',{});f.releaseModel();
 await until(async()=>(await f.api('/api/sessions/'+id)).data.control?.state==='paused','Run did not pause after its completed edit');
 await f.api('/api/sessions/'+id+'/resume','POST',{});const result=await pending;
 assert.equal(result.saved.responseState,'completed');assert.equal(result.saved.actions.filter(a=>a.tool==='site_patch').length,1);assert.equal(f.calls.length,3,'The interrupted post-edit response is continued once');assert.equal(f.calls[1].transportClosed,true);assert.ok(f.calls[2].payload.messages.some(message=>message.role==='tool'),'Completed edit receipt reaches the continuation');
});
test('paused queued team stays queued after its project becomes free until explicit resume',async t=>{
 const f=await fixture(t,{holdRole:'Orchestrator'});
 const body={type:'project',project:'queued-fixture',projectType:'website',objective:'Build and review this small website.',model:MODEL,run:false,web:false,vision:false};
 const first=(await f.api('/api/teams','POST',body)).data.task;await until(()=>f.modelHeld(),'First team did not start');
 const second=(await f.api('/api/teams','POST',body)).data.task;assert.equal(second.status,'queued');
 assert.equal((await f.api('/api/teams/'+second.id+'/pause','POST',{})).data.task.control.state,'paused');
 await f.api('/api/teams/'+first.id+'/cancel','POST',{});f.releaseModel();
 await until(async()=>(await f.api('/api/teams/'+first.id)).data.task.status==='cancelled','First team did not cancel');
 await wait(150);assert.equal((await f.api('/api/teams/'+second.id)).data.task.status,'queued');assert.equal(f.calls.length,1);
 await f.api('/api/teams/'+second.id+'/resume','POST',{});
 await until(async()=>!['queued','running'].includes((await f.api('/api/teams/'+second.id)).data.task.status),'Resumed queued team did not finish');
 assert.equal((await f.api('/api/teams/'+second.id)).data.task.status,'completed');
});
