import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createLocalPerformanceBenchmark, isWinningBenchmarkRun, buildModelTuningEntry} from '../tools/local-performance-benchmark.mjs';

const MODEL = 'benchmark-fixture:latest', DIGEST = 'a'.repeat(64);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message = 'condition', timeout = 5000) {
  const start = Date.now();
  while (!predicate()) { if (Date.now() - start > timeout) throw Error('Timed out waiting for ' + message); await delay(5); }
}

async function fixture(t, options = {}) {
  const model = options.model || MODEL;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'vanta-performance-test-'));
  const requests = [], timers = new Set();
  let loaded = false, context = 4096, chats = 0, aborted = 0, acquired = 0, released = 0;
  const later = (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms); timers.add(timer); };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    requests.push({path: req.url, body});
    const json = value => { res.writeHead(200, {'content-type': 'application/json'}); res.end(JSON.stringify(value)); };
    if (req.url === '/api/tags') return json({models: [{name: model, model, digest: DIGEST, size: 1048576, ...(options.cloudTags ? {remote_host: 'example.invalid'} : {}),...options.tagMetadata}]});
    if (req.url === '/api/show') return json(options.showMetadata || (options.cloudShow ? {remote_model: 'remote'} : {details: {family: 'fixture'}}));
    if (req.url === '/api/version') return json({version: 'fixture-1'});
    if (req.url === '/api/ps') return json({models: loaded || options.unloadFails ? [{name: model, digest: options.wrongDigest && chats ? 'b'.repeat(64) : DIGEST, size: 1048576, size_vram: 524288, context_length: options.wrongContext && chats ? 8192 : context}] : []});
    if (req.url === '/api/generate') { assert.equal(body.model, model); assert.equal(body.keep_alive, 0); loaded = false; return json({done: true, done_reason: 'unload'}); }
    if (req.url !== '/api/chat') { res.statusCode = 404; res.end(); return; }
    chats++; loaded = true; context = body.options.num_ctx;
    res.on('close', () => { if (!res.writableEnded) aborted++; });
    res.writeHead(200, {'content-type': 'application/x-ndjson'});
    const event = item => { if (!res.destroyed) res.write(JSON.stringify(item) + '\n'); };
    event({message: {thinking: 'Checking the supplied fixture.'}, done: false});
    if (options.hang) return;
    const user = body.messages.at(-1).content;
    const content = user.startsWith('Extract') ? JSON.stringify({orderId: 'A-104', customer: 'Mira Vale', quantity: 3, unitPriceCents: 1250, expedited: true}) : JSON.stringify({find: 'return cents + quantity;', replace: options.unsafeRepair ? 'return process.exit();' : 'return cents * quantity;'});
    later(() => {
      if (res.destroyed) return;
      if (options.malformed) { res.end('{not json}\n'); return; }
      if (options.streamError) { event({error: 'fixture stream failed'}); res.end(); return; }
      if (options.oversized) { event({message: {content: 'x'.repeat(262145)}}); res.end(); return; }
      if (!options.thinkingOnly) event({message: body.tools ? {tool_calls: [{function: {name: 'lookup_inventory', arguments: {sku: 'LAMP-17', warehouse: options.incorrect ? 'south' : 'north'}}}]} : {content: options.incorrect ? '{}' : content}, done: false});
      if (!options.missingDone) event({done: true, done_reason: options.lengthStop ? 'length' : 'stop', ...(options.missingCounters ? {} : {load_duration: 2000000, prompt_eval_duration: 3000000, eval_duration: 4000000, total_duration: 10000000, prompt_eval_count: 20, eval_count: 4})});
      res.end();
    }, options.chunkDelay || 12);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const config = {dataDir, ollamaBase: origin, isBusy: () => !!options.busy, acquire: async signal => { acquired++; if (options.acquireGate) await options.acquireGate(signal); return () => { released++; }; }, hardware: () => ({buildId: 'fixture-build', nodeVersion: process.version}), sampleResources: options.sampleResources || (() => null)};
  const benchmark = createLocalPerformanceBenchmark(config);
  t.after(async () => {
    await benchmark.shutdown();
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(dataDir, {recursive: true, force: true});
  });
  return {benchmark, dataDir, config, requests, get chats() { return chats; }, get aborted() { return aborted; }, get acquired() { return acquired; }, get released() { return released; }};
}

async function complete(fixture, settings = {}) {
  const run = await fixture.benchmark.start({model: MODEL, contextTokens: 4096, repetitions: 1, ...settings});
  await until(() => !fixture.benchmark.active, 'benchmark completion');
  return (await fixture.benchmark.list()).find(item => item.id === run.id);
}

test('bounded model markers and nested remote metadata protect local benchmark inference',async t=>{
 for(const name of ['cloudberry:7b','cloud-lab/local:latest'])await t.test(name,async t=>{
  const f=await fixture(t,{model:name}),run=await complete(f,{model:name});assert.equal(run.status,'completed');assert.equal(run.summary.passedTrials,6);
 });
 for(const name of ['model-cloud','model:cloud'])await t.test(name,async t=>{
  const f=await fixture(t,{model:name});await assert.rejects(f.benchmark.start({model:name}),/cloud/i);assert.equal(f.chats,0);assert.equal(f.acquired,0);
 });
 for(const key of ['tagMetadata','showMetadata'])for(const marker of [{details:{remote_host:'https://example.invalid'}},{details:{remote_model:'remote'}},{provider:'ollama-cloud'}])await t.test(key+' '+JSON.stringify(marker),async t=>{
  const f=await fixture(t,{[key]:marker});await assert.rejects(f.benchmark.start({model:MODEL}),/cloud/i);assert.equal(f.chats,0);assert.equal(f.acquired,0);assert.equal(f.requests.some(item=>item.path==='/api/generate'),false);
 });
});

test('real HTTP chunks measure output separately from answer; paired settings and persisted metrics are exact', async t => {
  const f = await fixture(t, {sampleResources: () => ({systemRamUsedBytes: 1000, systemRamTotalBytes: 2000, gpu: {memoryUsedMb: 12, memoryTotalMb: 24, utilizationPercent: 50}})});
  const run = await complete(f, {repetitions: 2});
  assert.equal(run.status, 'completed'); assert.equal(run.plannedTrials, 12); assert.equal(run.summary.passedTrials, 12);
  assert.equal(f.acquired, 1); assert.equal(f.released, 1);
  assert.equal(run.environment.runtimeVersion, 'fixture-1'); assert.equal(run.modelDigest, DIGEST);
  for (let index = 0; index < run.trials.length; index += 2) {
    const cold = run.trials[index], warm = run.trials[index + 1];
    assert.equal(cold.phase, 'cold'); assert.equal(warm.phase, 'warm'); assert.equal(cold.payloadHash, warm.payloadHash);
    assert.deepEqual(cold.residencyBefore, []); assert.equal(warm.residencyBefore[0].contextTokens, 4096);
    assert.equal(cold.metrics.loadMs, 2); assert.equal(cold.metrics.promptEvalMs, 3); assert.equal(cold.metrics.evalMs, 4); assert.equal(cold.metrics.tokensPerSecond, 1000);
    assert.ok(cold.metrics.firstOutputMs >= 0); assert.ok(cold.metrics.firstAnswerMs > cold.metrics.firstOutputMs); assert.ok(cold.metrics.wallMs >= cold.metrics.firstAnswerMs);
    assert.equal(cold.resources.peakSystemRamUsedBytes, 1000); assert.equal(cold.resources.peakGpuMemoryUsedMb, 12); assert.ok(cold.resources.samples.length >= 2);
  }
  assert.equal(run.summary.cases[0].phases.cold.passed, 2);
  const payloads = f.requests.filter(item => item.path === '/api/chat').map(item => item.body);
  assert.equal(payloads[0].think, false); assert.equal(payloads[0].keep_alive, '5m'); assert.deepEqual(payloads[0].options, {num_ctx: 4096, temperature: 0, seed: 42, num_predict: 512});
  assert.equal(f.requests.filter(item => item.path === '/api/generate').length, 6);
  const persisted = JSON.parse(await readFile(path.join(f.dataDir, 'performance-benchmarks', run.id + '.json'), 'utf8'));
  assert.deepEqual(persisted, run);
});

test('missing resource counters and runtime timing counters remain unavailable, not zero', async t => {
  const f = await fixture(t, {missingCounters: true}); const run = await complete(f);
  assert.equal(run.summary.passedTrials, 6);
  for (const trial of run.trials) { assert.equal(trial.metrics.tokensPerSecond, null); assert.equal(trial.metrics.outputTokens, null); assert.equal(trial.resources.peakSystemRamUsedBytes, null); assert.equal(trial.resources.peakGpuMemoryUsedMb, null); }
  assert.equal(run.summary.phases.cold.medians.evalMs, null);
});

for (const [name, option, error] of [
  ['malformed NDJSON', 'malformed', /JSON|Unexpected|property/i],
  ['stream ended without done', 'missingDone', /completion event/],
  ['runtime stream error', 'streamError', /fixture stream failed/],
  ['truncated length completion', 'lengthStop', /complete answer/],
  ['incorrect JSON and arguments', 'incorrect', /fixture/],
  ['bounded output exceeded', 'oversized', /256 KiB/],
]) test(name + ' never passes or contributes medians', async t => {
  const f = await fixture(t, {[option]: true}); const run = await complete(f);
  assert.equal(run.summary.passedTrials, 0); assert.equal(run.summary.failedTrials, 6);
  assert.match(run.trials[0].error, error); assert.equal(run.summary.phases.cold.medians.wallMs, null);
});

test('thinking without an answer records output but leaves first answer unavailable', async t => {
  const f = await fixture(t, {thinkingOnly: true}); const run = await complete(f);
  assert.equal(run.summary.passedTrials, 0);
  for (const trial of run.trials) { assert.ok(trial.metrics.firstOutputMs >= 0); assert.equal(trial.metrics.firstAnswerMs, null); }
});

test('repair grammar rejects code execution while other independent fixtures can pass', async t => {
  const f = await fixture(t, {unsafeRepair: true}); const run = await complete(f);
  assert.equal(run.summary.passedTrials, 4);
  for (const trial of run.trials.filter(item => item.caseId === 'integer-price-repair')) { assert.equal(trial.status, 'failed'); assert.match(trial.error, /grammar/); }
});

test('cold and warm residency must be independently verified', async t => {
  for (const option of ['unloadFails', 'wrongDigest', 'wrongContext']) {
    await t.test(option, async t => {
      const f = await fixture(t, {[option]: true}); const run = await complete(f);
      assert.equal(run.summary.passedTrials, 0);
      if (option === 'unloadFails') assert.equal(f.chats, 0);
      else { assert.equal(f.chats, 3); assert.match(run.trials[1].error, /Warm residency/); assert.equal(run.trials[0].correct, true); assert.equal(run.trials[1].correct, null); }
    });
  }
});

test('active reservation is synchronous across awaited validation and only one lease is acquired', async t => {
  let unlock;
  const gate = new Promise(resolve => { unlock = resolve; });
  const f = await fixture(t, {acquireGate: () => gate});
  const starting = f.benchmark.start({model: MODEL, contextTokens: 4096, repetitions: 1});
  assert.ok(f.benchmark.active);
  await assert.rejects(f.benchmark.start({model: MODEL}), {status: 409});
  unlock(); await starting; await until(() => !f.benchmark.active);
  assert.equal(f.acquired, 1); assert.equal(f.released, 1);
});

test('invalid input, non-loopback servers, busy work and cloud metadata never mutate inference', async t => {
  const f = await fixture(t);
  for (const input of [{}, {model: MODEL, contextTokens: 12000}, {model: MODEL, repetitions: 4}, {model: MODEL, timeoutSeconds: 0}]) await assert.rejects(f.benchmark.start(input), {status: 400});
  const remote = createLocalPerformanceBenchmark({...f.config, ollamaBase: 'http://example.invalid:11434'});
  await assert.rejects(remote.start({model: MODEL}), {status: 400}); await remote.shutdown();
  assert.equal(f.requests.length, 0); assert.equal(f.acquired, 0);
  for (const option of ['busy', 'cloudTags', 'cloudShow']) await t.test(option, async t => {
    const cloud = await fixture(t, {[option]: true});
    await assert.rejects(cloud.benchmark.start({model: MODEL}), {status: option === 'busy' ? 409 : 400});
    assert.equal(cloud.acquired, 0); assert.equal(cloud.chats, 0); assert.equal(cloud.benchmark.active, null);
    assert.equal(cloud.requests.filter(item => item.path === '/api/generate').length, 0);
  });
});

test('stop aborts a real pending HTTP stream, makes no further requests and releases the whole-suite lease', async t => {
  const f = await fixture(t, {hang: true, sampleResources: () => new Promise(() => {})});
  const run = await f.benchmark.start({model: MODEL, contextTokens: 4096, repetitions: 1});
  await until(() => f.chats === 1, 'open stream');
  const calls = f.requests.length;
  await f.benchmark.stop(run.id); await until(() => !f.benchmark.active, 'cancelled cleanup');
  await until(() => f.aborted === 1, 'server-observed disconnect');
  assert.equal(f.requests.length, calls); assert.equal(f.released, 1);
  const report = (await f.benchmark.list())[0]; assert.equal(report.status, 'cancelled'); assert.equal(report.trials.length, 1); assert.equal(report.trials[0].status, 'cancelled'); assert.equal(report.summary.passedTrials, 0);
});

test('shutdown during metadata preparation waits for cancellation and saves a terminal report', async t => {
  const f = await fixture(t, {hang: true});
  const starting = f.benchmark.start({model: MODEL, contextTokens: 4096, repetitions: 1});
  const rejected = assert.rejects(starting, /shutting down/);
  await f.benchmark.shutdown(); await rejected;
  assert.equal(f.benchmark.active, null); assert.equal(f.chats, 0); assert.equal((await f.benchmark.list())[0].status, 'cancelled');
});

test('restart persists interrupted state and never invents completion', async t => {
  const f = await fixture(t); const run = await complete(f);
  run.status = 'running'; run.endedAt = null; run.trials[0].status = 'running'; run.trials[0].correct = null;
  const file = path.join(f.dataDir, 'performance-benchmarks', run.id + '.json'); await writeFile(file, JSON.stringify(run));
  const restarted = createLocalPerformanceBenchmark(f.config); const restored = (await restarted.list())[0];
  assert.equal(restored.status, 'interrupted'); assert.equal(restored.trials[0].status, 'interrupted'); assert.equal(restored.trials[0].correct, null);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).status, 'interrupted'); await restarted.shutdown();
});

test('winning runs build validated model-tuning entries while failing or mismatched runs are rejected', async t => {
  const f = await fixture(t);
  const run = await complete(f, {contextTokens: 4096, repetitions: 1, numThread: 6, numBatch: 512});
  assert.equal(run.status, 'completed');
  assert.equal(run.settings.numThread, 6); assert.equal(run.settings.numBatch, 512);
  assert.equal(run.settings.options.num_thread, 6); assert.equal(run.settings.options.num_batch, 512);
  assert.equal((await f.benchmark.get(run.id)).id, run.id);
  assert.equal(await f.benchmark.get('00000000-0000-4000-8000-000000000000'), null);
  assert.equal(isWinningBenchmarkRun(run), true);
  const entry = buildModelTuningEntry(run, {defaultThreads: 16, maxThreads: 32});
  assert.equal(entry.num_thread, 6); assert.equal(entry.num_batch, 512); assert.equal(entry.modelDigest, DIGEST); assert.equal(entry.benchmarkId, run.id); assert.equal(entry.contextTokens, 4096);
  assert.match(entry.summary, /6\/6 passed.*4096 ctx.*6 threads \(measured\).*batch 512/);
  assert.throws(() => buildModelTuningEntry(run, {defaultThreads: 16, maxThreads: 32, numThread: 8}), {status: 400});
  assert.throws(() => buildModelTuningEntry({...run, status: 'cancelled'}), {status: 400});
  assert.throws(() => buildModelTuningEntry({...run, summary: {...run.summary, passedTrials: 5, failedTrials: 1}}), {status: 400});
  assert.throws(() => buildModelTuningEntry({...run, modelDigest: ''}), {status: 400});
  assert.throws(() => buildModelTuningEntry({...run, trials: []}), {status: 400});
  const automatic={...run,settings:{options:{}}};
  assert.throws(() => buildModelTuningEntry(automatic), /runtime-auto/);
  assert.throws(() => buildModelTuningEntry(automatic,{numThread:8}), /runtime-auto/);
  assert.throws(() => buildModelTuningEntry({...run,settings:{options:{num_thread:6}}},{numBatch:256}), /did not measure/);
  for (const bad of [{model: MODEL, numThread: 0}, {model: MODEL, numThread: 999}, {model: MODEL, numBatch: 16}, {model: MODEL, numBatch: 4096}]) await assert.rejects(f.benchmark.start(bad), {status: 400});
});
