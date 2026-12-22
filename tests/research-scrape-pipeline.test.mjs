import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, cp, readFile, writeFile, readdir, rm} from 'node:fs/promises';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const project = 'research-pipeline';
const requestedUrl = 'https://example.com/source';
const finalUrl = 'https://example.com/docs/final';
const documentId = createHash('sha256').update(finalUrl).digest('hex').slice(0, 20);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (name, args) => ({function: {name, arguments: args}});
const toolResults = messages => messages.filter(message => message.role === 'tool').map(message => ({name: message.tool_name, value: JSON.parse(message.content)}));
const cell = (text, header = false) => ({text, header, rowSpan: 1, colSpan: 1});
const page = {
  url: finalUrl, requestedUrl, httpStatus: 200, title: 'Public fixture documentation',
  markdown: '# Public documentation\n\n| Location | Observed value |\n| --- | --- |\n| Café 東京 | N/A |\n| Empty observation | |\n',
  extraction: {schema: 1, tablesComplete: true, markdownComplete: true, tables: [
    {index: 1, caption: 'Observed values only', rows: [
      {cells: [cell('Location', true), cell('Observed value', true)]},
      {cells: [cell('Café 東京'), cell('N/A')]},
      {cells: [cell('Empty observation'), cell('')]},
    ]},
  ]},
  tableCapture: {visibleTables: 1, capturedTables: 1, visibleRows: 3, capturedRows: 3},
  captureLimitations: ['Only rendered semantic tables were observed in this offline fixture.'],
};
page.characters = page.markdown.length;

// Source-only integration fixture: the browser worker is replaced through the
// existing VANTA_BROWSER_WORKER override. It does local file I/O only. The mock
// model and app are loopback servers; example.com is a label, never contacted.
async function fixture(t, {payload = {ok: true, result: page}, followDescriptors = false, indexBytes} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'vanta-research-pipeline-'));
  for (const item of ['server.mjs', 'package.json', 'public', 'tools']) await cp(path.join(sourceRoot, item), path.join(root, item), {recursive: true});
  const worker = path.join(root, 'fixture-browser-worker.mjs');
  const counter = path.join(root, 'fixture-worker-starts.log');
  const inputs = path.join(root, 'fixture-worker-inputs.jsonl');
  const payloadFile = path.join(root, 'fixture-worker-payload.json');
  await writeFile(payloadFile, JSON.stringify(payload));
  await writeFile(worker, `import {appendFile, readFile} from 'node:fs/promises';
await appendFile(${JSON.stringify(counter)}, 'started\\n');
let input = ''; for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
await appendFile(${JSON.stringify(inputs)}, JSON.stringify(request) + '\\n');
if (request.kind !== 'scrape' || request.url !== ${JSON.stringify(requestedUrl)}) throw new Error('Unexpected offline fixture request');
process.stdout.write(await readFile(${JSON.stringify(payloadFile)}, 'utf8'));
`);
  const researchFolder = path.join(root, 'data', 'projects', project);
  if (indexBytes !== undefined) {
    await mkdir(researchFolder, {recursive: true});
    await writeFile(path.join(researchFolder, 'index.json'), indexBytes);
  }
  const requests = [], unexpectedRequests = [];
  const mock = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({models: [{name: 'qwen3:14b', capabilities: ['completion', 'tools']}]}));
    if (req.url === '/api/ps') return res.end('{"models":[]}');
    if (req.url === '/api/show') return res.end(JSON.stringify({capabilities: ['completion', 'tools'], details: {parameter_size: '14B', quantization_level: 'Q4_K_M'}, model_info: {'general.architecture': 'qwen3', 'qwen3.context_length': 40960}}));
    if (req.url === '/api/embed') { res.statusCode = 503; return res.end('{"error":"Offline fixture has no embeddings"}'); }
    if (req.url !== '/api/chat') { unexpectedRequests.push(req.url); res.statusCode = 404; return res.end('{}'); }
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const system = body.messages.find(message => message.role === 'system')?.content || '';
      const role = system.match(/Your role is ([^.]+)\./)?.[1] || 'Direct';
      requests.push({role, body});
      const seen = toolResults(body.messages);
      let calls = [];
      if (!seen.length) calls = [call('research_scrape', {project, url: requestedUrl})];
      else if (followDescriptors && seen.length === 1 && seen[0].value.success === true) {
        calls = ['read', 'inspect', 'tables', 'changes'].map(key => {
          const descriptor = seen[0].value[key];
          return call(descriptor?.tool || 'research_' + key, descriptor?.arguments || {project, documentId});
        });
      }
      res.setHeader('content-type', 'application/x-ndjson');
      res.end(JSON.stringify({message: {role: 'assistant', content: calls.length ? '' : 'Reported the offline capture result and its saved evidence.', ...(calls.length ? {tool_calls: calls} : {})}, done: true, prompt_eval_count: 5, eval_count: 5}) + '\n');
    } catch (error) { res.statusCode = 500; res.end(JSON.stringify({error: error.message})); }
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const app = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, VANTA_HOME: root, VANTA_SOURCE_ROOT: root, VANTA_PUBLIC_ROOT: path.join(root, 'public'), VANTA_NODE_BINARY: process.execPath, VANTA_BROWSER_WORKER: worker, PORT: '0', OLLAMA_BASE: 'http://127.0.0.1:' + mock.address().port, OPEN_BROWSER: '0', OPENAI_API_KEY: ''},
  });
  const closed = new Promise(resolve => app.once('close', resolve));
  let logs = '', identity;
  app.stdout.on('data', chunk => { logs += chunk; });
  app.stderr.on('data', chunk => { logs += chunk; });
  t.after(async () => {
    if (identity && app.exitCode === null && app.signalCode === null) {
      try { await fetch(`http://127.0.0.1:${identity.port}/api/instance/shutdown`, {method: 'POST', headers: {authorization: 'Bearer ' + identity.controlToken, 'content-type': 'application/json'}, body: '{}', signal: AbortSignal.timeout(5000)}); } catch {}
      await Promise.race([closed, wait(2000)]);
    }
    if (app.exitCode === null && app.signalCode === null) { app.kill('SIGTERM'); await Promise.race([closed, wait(5000)]); }
    mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve));
    const absolute = path.resolve(root);
    assert.equal(path.dirname(absolute).toLowerCase(), path.resolve(tmpdir()).toLowerCase());
    assert.match(path.basename(absolute), /^vanta-research-pipeline-[A-Za-z0-9]+$/);
    await rm(absolute, {recursive: true, force: true, maxRetries: 8, retryDelay: 100});
  });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) throw new Error('Fixture server exited: ' + logs);
    try {
      const saved = JSON.parse(await readFile(path.join(root, '.vanta-runtime', 'instance.json'), 'utf8'));
      if (saved.status === 'ready' && saved.pid === app.pid) { identity = saved; break; }
    } catch {}
    await wait(30);
  }
  assert.ok(identity, 'Fixture server did not start: ' + logs);
  const base = 'http://127.0.0.1:' + identity.port;
  async function api(route, body) {
    const response = await fetch(base + route, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000)});
    const text = await response.text(); assert.ok(response.ok, route + ' ' + response.status + ' ' + text); return text;
  }
  async function message() {
    const session = JSON.parse(await api('/api/sessions', {model: 'qwen3:14b'})).session;
    const stream = await api(`/api/sessions/${session.id}/messages`, {content: `Capture the accessible public documentation page ${requestedUrl} for research project ${project}, then inspect any saved evidence. Use a single agent.`, model: 'qwen3:14b', agent: true, web: true, run: false, computer: false, publish: false, cloudMode: 'local', options: {think: false, num_ctx: 4096}});
    const done = stream.trim().split('\n').map(JSON.parse).findLast(event => event.type === 'done');
    assert.ok(done, stream);
    return JSON.parse(await api('/api/sessions/' + session.id)).session.messages.at(-1);
  }
  async function workerStarts() {
    try { return (await readFile(counter, 'utf8')).trim().split('\n').filter(Boolean).length; }
    catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  }
  async function assertDirectOnly(...answers) {
    for (const answer of answers) { assert.equal(answer.team, undefined); assert.equal(answer.workflow, undefined); }
    assert.equal(JSON.parse(await api('/api/teams')).tasks.length, 0);
    assert.ok(requests.length);
    for (const request of requests) assert.equal(request.role, 'Direct');
    assert.deepEqual(unexpectedRequests, []);
  }
  return {root, researchFolder, requests, inputs, message, workerStarts, assertDirectOnly, results: () => toolResults(requests.at(-1)?.body.messages || [])};
}

test('source scrape saves HTTP/final-URL table evidence and follows its local reader descriptors', {timeout: 30_000}, async t => {
  const f = await fixture(t, {followDescriptors: true});
  const answer = await f.message();
  const results = f.results();
  assert.deepEqual(results.map(item => item.name), ['research_scrape', 'research_read', 'research_inspect', 'research_tables', 'research_changes']);
  const [capture, read, inspect, tables, changes] = results.map(item => item.value);
  assert.equal(capture.success, true, JSON.stringify(capture));
  assert.equal(capture.requestedUrl, requestedUrl); assert.equal(capture.url, finalUrl); assert.equal(capture.httpStatus, 200);
  assert.equal(capture.documentId, documentId); assert.equal(capture.tableCount, 1); assert.equal(capture.tablesComplete, true); assert.equal(capture.markdownComplete, true);
  assert.equal(capture.networkRequested, true); assert.match(capture.whatHappened, /HTTP[^.]*200/i); assert.ok(capture.whatHappened.includes(finalUrl));
  for (const key of ['read', 'inspect', 'tables', 'changes']) assert.deepEqual(capture[key], {tool: 'research_' + key, arguments: {project, documentId}});
  const source = '# ' + page.title + '\n\nSource: ' + finalUrl + '\nCaptured: ' + capture.capturedAt + '\n\n' + page.markdown;
  assert.equal(read.content, source); assert.equal(read.complete, true);
  const savedSource = await readFile(path.join(f.researchFolder, 'docs', documentId + '.md'), 'utf8'); assert.equal(savedSource, source);
  const index = JSON.parse(await readFile(path.join(f.researchFolder, 'index.json'), 'utf8')); assert.ok(index.length); assert.ok(index.every(item => item.url === finalUrl && item.file === 'docs/' + documentId + '.md'));
  const evidence = JSON.parse(await readFile(path.join(f.researchFolder, 'evidence', documentId + '.json'), 'utf8'));
  assert.equal(evidence.latest.url, finalUrl); assert.equal(evidence.latest.httpStatus, 200); assert.deepEqual(evidence.latest.extraction.tables, page.extraction.tables);
  assert.equal(inspect.success, true); assert.equal(inspect.captureCount, 1); assert.equal(inspect.latest.httpStatus, 200); assert.equal(inspect.provenance.sourceFreshness, 'unverified'); assert.match(inspect.whatHappened, /HTTP[^.]*200/i);
  assert.equal(tables.success, true); assert.equal(tables.tables[0].rows[1].cells[0].text, 'Café 東京'); assert.equal(tables.tables[0].rows[1].cells[1].text, 'N/A'); assert.equal(tables.tables[0].rows[2].cells[1].text, '');
  assert.equal(changes.success, false); assert.equal(changes.status, 'needs_capture'); assert.equal(changes.reason, 'previous_capture_missing');
  for (const result of [read, inspect, tables, changes]) { assert.equal(result.networkRequested, false); assert.match(result.whatHappened, /no website request was sent/i); }
  for (const action of answer.actions.filter(item => item.tool.startsWith('research_'))) assert.equal(typeof action.detail, 'string');
  assert.equal(await f.workerStarts(), 1);
  assert.deepEqual((await readFile(f.inputs, 'utf8')).trim().split('\n').map(JSON.parse), [{kind: 'scrape', url: requestedUrl, settleMs: 900}]);
  await f.assertDirectOnly(answer);
});

test('a successful capture retains every older reference when the saved index already exceeds 240 rows', {timeout: 30_000}, async t => {
  const existing = Array.from({length: 241}, (_, index) => {
    const url = 'https://example.org/saved/' + index;
    const id = createHash('sha256').update(url).digest('hex').slice(0, 20);
    return {id: id + ':0', url, title: 'Existing saved page ' + index, file: 'docs/' + id + '.md', chunk: 0, excerpt: 'Retain this indexed reference ' + index, embedding: null};
  });
  const f = await fixture(t, {indexBytes: JSON.stringify(existing)});
  const answer = await f.message();
  const capture = f.results()[0].value;
  assert.equal(capture.success, true, JSON.stringify(capture));
  const saved = JSON.parse(await readFile(path.join(f.researchFolder, 'index.json'), 'utf8'));
  assert.equal(saved.length, existing.length + capture.chunks);
  assert.deepEqual(saved.slice(0, existing.length), existing, 'A capture must not silently evict older saved document references');
  assert.ok(saved.slice(existing.length).every(row => row.url === finalUrl && row.file === 'docs/' + documentId + '.md'));
  assert.equal(await f.workerStarts(), 1);
  await f.assertDirectOnly(answer);
});

test('a structured evidence save failure preserves prior evidence and reports which local writes completed', {timeout: 30_000}, async t => {
  const previous = [{id: documentId + ':0', url: finalUrl, title: page.title, file: 'docs/' + documentId + '.md', chunk: 0, excerpt: 'Previous capture text', embedding: null}];
  const f = await fixture(t, {indexBytes: JSON.stringify(previous)});
  const evidenceFolder = path.join(f.researchFolder, 'evidence');
  await mkdir(evidenceFolder, {recursive: true});
  const evidenceFile = path.join(evidenceFolder, documentId + '.json');
  const corruptEvidence = Buffer.from('{"schema":1,"preserve-this": broken evidence\r\n', 'utf8');
  await writeFile(evidenceFile, corruptEvidence);
  await mkdir(path.join(f.researchFolder, 'docs'), {recursive: true});
  await writeFile(path.join(f.researchFolder, 'docs', documentId + '.md'), '# Previous capture text\n');
  const answer = await f.message();
  const result = f.results()[0].value;
  assert.equal(result.success, false); assert.equal(result.phase, 'save_evidence');
  assert.equal(result.textSaved, true); assert.equal(result.indexSaved, true); assert.equal(result.evidenceSaved, false);
  assert.equal(result.networkRequested, true); assert.equal(result.httpStatus, 200);
  assert.match(result.error, /evidence.*(?:invalid|not valid)|(?:invalid|not valid).*evidence/i);
  assert.match(result.whatHappened, /page text.*saved/i); assert.match(result.whatHappened, /research index.*updated/i); assert.match(result.whatHappened, /structured evidence.*(?:did not|failed|incomplete)/i);
  assert.deepEqual(await readFile(evidenceFile), corruptEvidence, 'Corrupt prior evidence must remain byte-identical for recovery');
  const expectedSource = '# ' + page.title + '\n\nSource: ' + finalUrl + '\nCaptured: ' + result.capturedAt + '\n\n' + page.markdown;
  assert.equal(await readFile(path.join(f.researchFolder, 'docs', documentId + '.md'), 'utf8'), expectedSource);
  const savedIndex = JSON.parse(await readFile(path.join(f.researchFolder, 'index.json'), 'utf8'));
  assert.equal(savedIndex.length, 1); assert.equal(savedIndex[0].excerpt, page.markdown); assert.equal(savedIndex[0].url, finalUrl);
  assert.ok(answer.actions.some(action => action.tool === 'research_scrape' && action.success === false && action.detail === result.whatHappened));
  assert.equal(await f.workerStarts(), 1);
  await f.assertDirectOnly(answer);
});

test('429 preserves HTTP and Retry-After, then blocks an explicit same-host attempt before worker spawn', {timeout: 30_000}, async t => {
  const f = await fixture(t, {payload: {ok: false, error: 'Offline page returned HTTP 429', httpStatus: 429, retryAfter: '120'}});
  const startedAt = Date.now();
  const firstAnswer = await f.message();
  const first = f.results()[0].value;
  assert.equal(first.success, false); assert.equal(first.status, 'rate_limited'); assert.equal(first.httpStatus, 429); assert.equal(first.retryAfter, '120'); assert.equal(first.recoverable, true);
  assert.equal(first.rateLimitSource,'http_retry_after'); assert.equal(first.lastHttpStatus,429); assert.equal(first.automaticRetryScheduled,false);
  assert.ok(Number.isSafeInteger(first.retryAt) && first.retryAt >= startedAt + 120_000); assert.equal(first.networkRequested, true); assert.match(first.whatHappened, /HTTP 429/i);
  assert.equal(await f.workerStarts(), 1);
  const secondAnswer = await f.message();
  const second = f.results()[0].value;
  assert.equal(second.success, false); assert.equal(second.status, 'rate_limited'); assert.equal(second.retryAt, first.retryAt); assert.equal(second.networkRequested, false); assert.match(second.whatHappened, /no website request was sent/i);
  assert.equal(second.rateLimitSource,'http_retry_after'); assert.equal(second.lastHttpStatus,429); assert.equal(second.httpStatus,undefined); assert.equal(second.automaticRetryScheduled,false); assert.ok(second.waitMs>0);
  assert.equal(await f.workerStarts(), 1, 'The blocked second call must not spawn another worker or automatically retry');
  assert.ok(secondAnswer.actions.some(action => action.tool === 'research_scrape' && action.success === false && action.networkRequested === false && /no website request was sent/i.test(action.detail)));
  await f.assertDirectOnly(firstAnswer, secondAnswer);
});

test('a successful capture followed too soon reports local pacing without inventing a website rejection', {timeout:30_000}, async t=>{
  const f=await fixture(t),first=await f.message();
  assert.equal(f.results()[0].value.success,true);
  const second=await f.message(),receipt=f.results()[0].value;
  assert.equal(receipt.success,false); assert.equal(receipt.status,'rate_limited');
  assert.equal(receipt.rateLimitSource,'local_interval'); assert.equal(receipt.lastHttpStatus,200);
  assert.equal(receipt.httpStatus,undefined); assert.equal(receipt.networkRequested,false); assert.equal(receipt.automaticRetryScheduled,false);
  assert.ok(receipt.waitMs>0&&receipt.waitMs<=60000); assert.match(receipt.whatHappened,/local cooldown, not a new website rejection/i);
  assert.equal(await f.workerStarts(),1);
  const action=second.actions.find(item=>item.tool==='research_scrape');
  assert.equal(action.success,false); assert.equal(action.rateLimitSource,'local_interval'); assert.equal(action.lastHttpStatus,200); assert.equal(action.retryAt,receipt.retryAt);
  await f.assertDirectOnly(first,second);
});

for (const [label, payload] of [
  ['HTTP 403', {ok: false, error: 'Offline page returned HTTP 403', httpStatus: 403}],
  ['access challenge', {ok: false, error: 'Offline page requires an access challenge', code: 'ACCESS_CHALLENGE', accessChallenge: true, challengeSignal: 'fixture_challenge'}],
]) test(`${label} pauses its host and does not escalate or issue another request`, {timeout: 30_000}, async t => {
  const f = await fixture(t, {payload});
  const firstAnswer = await f.message();
  const first = f.results()[0].value;
  assert.equal(first.success, false); assert.equal(first.status, 'access_denied'); assert.equal(first.recoverable, false); assert.equal(first.retryAt, null);
  if (payload.httpStatus) { assert.equal(first.httpStatus, payload.httpStatus); assert.match(first.whatHappened, /HTTP 403/i); }
  if (payload.accessChallenge) assert.equal(first.accessChallenge, true);
  const secondAnswer = await f.message();
  const second = f.results()[0].value;
  assert.equal(second.success, false); assert.equal(second.status, 'access_denied'); assert.equal(second.recoverable, false); assert.equal(second.retryAt, null); assert.equal(second.networkRequested, false); assert.match(second.whatHappened, /no website request was sent/i);
  assert.equal(await f.workerStarts(), 1);
  await f.assertDirectOnly(firstAnswer, secondAnswer);
});

test('a corrupt saved research index stays byte-identical and prevents the browser request', {timeout: 30_000}, async t => {
  const indexBytes = Buffer.from('{"do-not-replace": broken JSON\r\n', 'utf8');
  const f = await fixture(t, {indexBytes});
  const answer = await f.message();
  const result = f.results()[0].value;
  assert.equal(result.success, false); assert.equal(result.networkRequested, false); assert.match(result.error, /index.*corrupt|corrupt.*index/i); assert.match(result.whatHappened, /no website request was sent/i);
  assert.deepEqual(await readFile(path.join(f.researchFolder, 'index.json')), indexBytes);
  assert.deepEqual(await readdir(path.join(f.researchFolder, 'docs')), []);
  assert.equal(await f.workerStarts(), 0);
  await f.assertDirectOnly(answer);
});
