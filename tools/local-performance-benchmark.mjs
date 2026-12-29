import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readFile, readdir, rename, stat, writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';

const CONTEXTS = [4096, 8192, 16384, 32768];
const MAX_STREAM_BYTES = 262144;
const MAX_JSON_BYTES = 2097152;
const LIVE_STATUSES = new Set(['validating', 'running', 'stopping']);
const METRICS = ['wallMs', 'firstOutputMs', 'firstAnswerMs', 'loadMs', 'promptEvalMs', 'evalMs', 'promptTokens', 'outputTokens', 'tokensPerSecond'];
const PRICE_SOURCE = 'export function price(cents, quantity) { return cents + quantity; }';
const PRICE_FIND = 'return cents + quantity;';
const SYSTEM = 'Follow the task exactly. Use only the supplied fixture. Do not include explanations or markdown.';
const objectSchema = properties => ({type: 'object', properties, required: Object.keys(properties), additionalProperties: false});
const stringSchema = {type: 'string'};

export const PERFORMANCE_BENCHMARK_CASES = [
  {
    id: 'structured-extraction', name: 'Structured order extraction',
    message: 'Extract the order as JSON with exactly orderId, customer, quantity, unitPriceCents, expedited. Order A-104 belongs to Mira Vale: 3 lamps at 1250 cents each, expedited shipping requested.',
    format: objectSchema({orderId: stringSchema, customer: stringSchema, quantity: {type: 'integer'}, unitPriceCents: {type: 'integer'}, expedited: {type: 'boolean'}}),
  },
  {
    id: 'integer-price-repair', name: 'JavaScript integer-price repair',
    message: `Repair this JavaScript so price returns integer cents multiplied by quantity. Return only JSON with exactly find and replace. The find value must be ${JSON.stringify(PRICE_FIND)}. Replace only that return statement, using arithmetic on cents and quantity. Source: ${PRICE_SOURCE}`,
    format: objectSchema({find: stringSchema, replace: stringSchema}),
  },
  {
    id: 'tool-selection', name: 'Exact inventory tool selection',
    message: 'Check inventory for SKU LAMP-17 in warehouse north. Call the correct function once with exactly the requested arguments. Do not place an order or change any inventory.',
    tools: [
      {type: 'function', function: {name: 'lookup_inventory', description: 'Read available stock for one SKU in a warehouse.', parameters: objectSchema({sku: stringSchema, warehouse: stringSchema})}},
      {type: 'function', function: {name: 'place_order', description: 'Create a purchase order.', parameters: objectSchema({sku: stringSchema, quantity: {type: 'integer'}})}},
    ],
  },
];

const fail = (message, status = 400) => Object.assign(new Error(message), {status});
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const metricDefaults = () => Object.fromEntries(METRICS.map(key => [key, null]));
const median = values => {
  const sorted = values.filter(value => value !== null && Number.isFinite(value)).sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
};
const maximum = values => values.some(value => value !== null) ? Math.max(...values.filter(value => value !== null)) : null;
const sameKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const modelName = item => String(item?.name || item?.model || '');
const normalizedName = name => name.includes(':') ? name : name + ':latest';
const matchesName = (item, name) => [item?.name, item?.model].some(value => typeof value === 'string' && normalizedName(value) === normalizedName(name));
const cloudMetadata = value => !!(value?.remote_host || value?.remote_model || value?.details?.remote_host || value?.details?.remote_model || /(?:^|[:/_.-])cloud(?:$|[:/_.-])/i.test(modelName(value)));

function abortable(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

function localOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw fail('Configure a loopback Ollama URL before benchmarking.'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase()) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw fail('Performance benchmarks require a loopback Ollama URL without credentials or a path.');
  return url.origin;
}

// A deliberately small arithmetic language. Model output is never executed as JS.
function priceExpression(replacement) {
  const match = /^return\s+([^;]+);$/.exec(replacement.trim());
  if (!match || replacement.length > 256) throw Error('The replacement is outside the allowed arithmetic return grammar.');
  const tokens = match[1].match(/cents|quantity|\d+|[()+*\/%-]/g) || [];
  if (tokens.join('') !== match[1].replace(/\s/g, '') || tokens.length > 64) throw Error('The replacement is outside the allowed arithmetic return grammar.');
  let cursor = 0;
  function atom(depth = 0) {
    if (depth > 20) throw Error('The arithmetic expression is too deeply nested.');
    const token = tokens[cursor++];
    if (token === '(') { const value = sum(depth + 1); if (tokens[cursor++] !== ')') throw Error('Unbalanced arithmetic expression.'); return value; }
    if (token === '-') { const child = atom(depth + 1); return (a, b) => -child(a, b); }
    if (token === 'cents') return a => a;
    if (token === 'quantity') return (a, b) => b;
    if (/^\d+$/.test(token || '')) return () => Number(token);
    throw Error('Invalid arithmetic expression.');
  }
  function product(depth) {
    let left = atom(depth);
    while (['*', '/', '%'].includes(tokens[cursor])) {
      const operator = tokens[cursor++], right = atom(depth), prior = left;
      left = (a, b) => operator === '*' ? prior(a, b) * right(a, b) : operator === '/' ? prior(a, b) / right(a, b) : prior(a, b) % right(a, b);
    }
    return left;
  }
  function sum(depth) {
    let left = product(depth);
    while (['+', '-'].includes(tokens[cursor])) {
      const operator = tokens[cursor++], right = product(depth), prior = left;
      left = (a, b) => operator === '+' ? prior(a, b) + right(a, b) : prior(a, b) - right(a, b);
    }
    return left;
  }
  const evaluate = sum(0);
  if (cursor !== tokens.length) throw Error('Unexpected arithmetic tokens.');
  return evaluate;
}

function verifyAnswer(caseId, response) {
  if (caseId === 'tool-selection') {
    const calls = response.toolCalls;
    if (calls.length !== 1 || calls[0]?.function?.name !== 'lookup_inventory') throw Error('Expected exactly one lookup_inventory call. No tools were executed.');
    let args = calls[0].function.arguments;
    if (typeof args === 'string') args = JSON.parse(args);
    if (!sameKeys(args, ['sku', 'warehouse']) || args.sku !== 'LAMP-17' || args.warehouse !== 'north') throw Error('The tool arguments do not exactly match the fixture.');
    return {passed: true, assertions: 3, method: 'Exact tool name, call count and argument validation; no execution.'};
  }
  if (response.toolCalls.length) throw Error('Unexpected tool call for a JSON answer.');
  const answer = JSON.parse(response.content);
  if (caseId === 'structured-extraction') {
    const expected = {orderId: 'A-104', customer: 'Mira Vale', quantity: 3, unitPriceCents: 1250, expedited: true};
    if (!sameKeys(answer, Object.keys(expected)) || Object.entries(expected).some(([key, value]) => answer[key] !== value)) throw Error('The extracted JSON does not exactly match the order fixture.');
    return {passed: true, assertions: 6, method: 'Exact fields, types and values against a fixed order fixture.'};
  }
  if (!sameKeys(answer, ['find', 'replace']) || answer.find !== PRICE_FIND || typeof answer.replace !== 'string') throw Error('Expected the exact fixture find string and one arithmetic replacement.');
  const repaired = PRICE_SOURCE.replace(answer.find, answer.replace);
  if (repaired === PRICE_SOURCE) throw Error('The repair did not change the buggy fixture.');
  const calculate = priceExpression(answer.replace);
  for (const [cents, quantity] of [[231, 7], [99, 0], [0, 23], [1200, 4], [17, 1], [-43, 3], [100001, 13]]) {
    if (calculate(cents, quantity) !== cents * quantity) throw Error('The repaired arithmetic failed an independent input/output assertion.');
  }
  return {passed: true, assertions: 7, method: 'Fixed find/replace, restricted arithmetic parser and independent input/output assertions.'};
}

function summarize(run) {
  const aggregate = items => Object.fromEntries(['cold', 'warm'].map(phase => {
    const trials = items.filter(item => item.phase === phase && item.status !== 'running');
    const passing = trials.filter(item => item.status === 'passed');
    return [phase, {total: trials.length, passed: passing.length, failed: trials.length - passing.length, medians: Object.fromEntries(METRICS.map(key => [key, median(passing.map(item => item.metrics[key]))]))}];
  }));
  const phases = aggregate(run.trials), cases = PERFORMANCE_BENCHMARK_CASES.map(fixture => ({caseId: fixture.id, caseName: fixture.name, phases: aggregate(run.trials.filter(item => item.caseId === fixture.id))}));
  return {completedTrials: run.trials.filter(item => item.status !== 'running').length, passedTrials: run.trials.filter(item => item.status === 'passed').length, failedTrials: run.trials.filter(item => !['running', 'passed'].includes(item.status)).length, phases, cases, method: 'Medians include only completed, independently correct trials within this run and phase; phase totals combine the three fixed fixtures. Use per-case medians for paired comparisons. Small fixed fixtures do not establish a general speedup or a winning configuration.'};
}

function normalizeResources(value, at) {
  return {at, systemRamUsedBytes: finite(value?.systemRamUsedBytes), systemRamTotalBytes: finite(value?.systemRamTotalBytes), appRssBytes: finite(value?.appRssBytes), gpu: {memoryUsedMb: finite(value?.gpu?.memoryUsedMb), memoryTotalMb: finite(value?.gpu?.memoryTotalMb), utilizationPercent: finite(value?.gpu?.utilizationPercent)}};
}

function residencySnapshot(models) {
  return models.map(item => ({name: modelName(item), digest: typeof item.digest === 'string' ? item.digest : null, sizeBytes: finite(item.size), vramBytes: finite(item.size_vram), contextTokens: finite(item.context_length), expiresAt: item.expires_at || null}));
}

async function boundedBody(response, limit, signal) {
  if (!response.body) throw Error('The runtime returned no response body.');
  const reader = response.body.getReader(), chunks = [];
  let total = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw Error('The runtime response exceeded its byte limit.');
      chunks.push(value);
    }
    return new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks));
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

const MODEL_NAME_PATTERN = /^[A-Za-z0-9_.:/-]{1,200}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isWinningBenchmarkRun(run) {
  if (!run || typeof run !== 'object' || run.status !== 'completed') return false;
  const summary = run.summary;
  if (!Number.isInteger(run.plannedTrials) || run.plannedTrials < 1) return false;
  if (!summary || summary.completedTrials !== run.plannedTrials || summary.passedTrials !== run.plannedTrials || summary.failedTrials !== 0) return false;
  if (!Array.isArray(run.trials) || run.trials.length !== run.plannedTrials || run.trials.some(trial => trial.status !== 'passed' || trial.correct !== true || trial.complete !== true)) return false;
  if (typeof run.model !== 'string' || !MODEL_NAME_PATTERN.test(run.model) || FORBIDDEN_KEYS.has(run.model)) return false;
  if (typeof run.modelDigest !== 'string' || !run.modelDigest.trim() || run.modelDigest.length > 256) return false;
  return true;
}

export function buildModelTuningEntry(run, {maxThreads = 256, numThread, numBatch} = {}) {
  if (!isWinningBenchmarkRun(run)) throw fail('Only completed benchmarks where every trial passed can be saved to model tuning.', 400);
  const runThread = run.settings?.options?.num_thread;
  const runBatch = run.settings?.options?.num_batch;
  let resolvedThread;
  if (Number.isInteger(runThread)) {
    if (runThread < 1 || runThread > maxThreads) throw fail('The benchmark CPU thread setting exceeds this machine’s available threads.', 400);
    if (numThread !== undefined && numThread !== null && numThread !== runThread) throw fail('Cannot override the CPU thread count that was explicitly measured by this benchmark.', 400);
    resolvedThread = runThread;
  } else {
    throw fail('This run used runtime-auto CPU threads. Rerun with an explicit thread count before saving measured tuning.', 400);
  }
  let resolvedBatch;
  if (Number.isInteger(runBatch)) {
    if (runBatch < 32 || runBatch > 2048) throw fail('The benchmark batch size is outside the supported 32–2048 range.', 400);
    if (numBatch !== undefined && numBatch !== null && numBatch !== runBatch) throw fail('Cannot override the batch size that was explicitly measured by this benchmark.', 400);
    resolvedBatch = runBatch;
  } else if (numBatch !== undefined && numBatch !== null) {
    throw fail('Cannot save a batch size that this benchmark did not measure.', 400);
  }
  const warm = run.summary?.phases?.warm?.medians || {};
  const tps = finite(warm.tokensPerSecond);
  const wall = finite(warm.wallMs);
  const threadNote = Number.isInteger(runThread) ? `${resolvedThread} threads (measured)` : `${resolvedThread} threads (default)`;
  const parts = [
    `Benchmark ${String(run.id || '').slice(0, 8)}`,
    `${run.summary.passedTrials}/${run.plannedTrials} passed`,
    `${run.contextTokens} ctx`,
    threadNote,
    ...(resolvedBatch !== undefined ? [`batch ${resolvedBatch}`] : []),
    ...(tps !== null ? [`warm ${tps.toFixed(1)} tok/s`] : []),
    ...(wall !== null ? [`${(wall / 1000).toFixed(2)}s`] : []),
  ];
  return {
    num_thread: resolvedThread,
    ...(resolvedBatch !== undefined ? {num_batch: resolvedBatch} : {}),
    modelDigest: run.modelDigest,
    measuredAt: typeof run.endedAt === 'string' && run.endedAt ? run.endedAt : (typeof run.startedAt === 'string' && run.startedAt ? run.startedAt : new Date().toISOString()),
    benchmarkId: run.id,
    contextTokens: run.contextTokens,
    summary: parts.join(' · ').slice(0, 400),
  };
}

export function createLocalPerformanceBenchmark({dataDir, ollamaBase, maxThreads = 256, defaultThreads = null, isBusy = () => false, acquire = async () => () => {}, hardware = () => null, sampleResources = async () => null, fetchImpl = fetch}) {
  const directory = path.join(dataDir, 'performance-benchmarks');
  const reports = new Map();
  let active = null, controller = null, job = null, writes = Promise.resolve();

  function save(run) {
    const snapshot = JSON.stringify(run, null, 2);
    reports.set(run.id, JSON.parse(snapshot));
    for (const old of [...reports.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(30)) reports.delete(old.id);
    const write = writes.then(async () => {
      await mkdir(directory, {recursive: true});
      const temporary = path.join(directory, run.id + '.' + randomUUID() + '.tmp');
      await writeFile(temporary, snapshot, {encoding: 'utf8', mode: 0o600});
      await rename(temporary, path.join(directory, run.id + '.json'));
    });
    writes = write.catch(() => {});
    return write;
  }

  const ready = (async () => {
    await mkdir(directory, {recursive: true});
    const names = (await readdir(directory)).filter(name => /^[a-f0-9-]{36}\.json$/.test(name));
    const files = await Promise.all(names.map(async name => ({name, info: await stat(path.join(directory, name)).catch(() => null)})));
    for (const {name} of files.filter(file => file.info?.isFile() && file.info.size <= 16777216).sort((a, b) => b.info.mtimeMs - a.info.mtimeMs).slice(0, 30)) {
      let run;
      try { run = JSON.parse(await readFile(path.join(directory, name), 'utf8')); } catch { continue; }
      if (run?.schema !== 1 || name !== run.id + '.json' || !Array.isArray(run.trials)) continue;
      if (LIVE_STATUSES.has(run.status)) {
        run.status = 'interrupted'; run.endedAt = new Date().toISOString(); run.currentTrial = null;
        run.error = 'Vanta stopped before this benchmark finished. No completion or correctness was inferred.';
        for (const trial of run.trials.filter(item => item.status === 'running')) { trial.status = 'interrupted'; trial.correct = null; trial.error = run.error; }
        run.summary = summarize(run); await save(run);
      } else reports.set(run.id, run);
    }
  })();
  // Initialization errors are returned by start/list without an unhandled rejection.
  void ready.catch(() => {});

  async function request(origin, route, signal, body) {
    signal.throwIfAborted();
    const response = await fetchImpl(origin + route, {method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body), signal, redirect: 'error'});
    const text = await boundedBody(response, MAX_JSON_BYTES, signal);
    if (!response.ok) throw Error(`Ollama ${route} returned HTTP ${response.status}: ${text.slice(0, 240)}`);
    const result = JSON.parse(text);
    if (result?.error) throw Error(`Ollama ${route}: ${String(result.error).slice(0, 240)}`);
    return result;
  }

  async function modelsInMemory(origin, signal) {
    const value = await request(origin, '/api/ps', signal);
    if (!Array.isArray(value?.models)) throw Error('Ollama did not provide a valid model residency inventory.');
    return value.models;
  }

  async function streamTrial(origin, payload, signal, trial) {
    const started = performance.now();
    let reader;
    try {
      signal.throwIfAborted();
      const response = await fetchImpl(origin + '/api/chat', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload), signal, redirect: 'error'});
      if (!response.ok) throw Error(`Ollama chat returned HTTP ${response.status}: ${(await boundedBody(response, MAX_JSON_BYTES, signal)).slice(0, 240)}`);
      if (!response.body) throw Error('Ollama returned no streaming body.');
      reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8', {fatal: true});
      let pending = '', bytes = 0, final = null;
      function record(line) {
        if (!line.trim()) return;
        const chunk = JSON.parse(line);
        if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw Error('Ollama returned a malformed stream event.');
        if (final) throw Error('Ollama returned data after its completion event.');
        if (chunk.error) throw Error(`Ollama stream: ${String(chunk.error).slice(0, 240)}`);
        const message = chunk.message || {};
        if (message.content !== undefined && typeof message.content !== 'string' || message.thinking !== undefined && typeof message.thinking !== 'string' || message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) throw Error('Ollama returned invalid message fields.');
        const calls = message.tool_calls || [], output = !!(message.content || message.thinking || calls.length), answer = !!(message.content || calls.length);
        if (output && trial.metrics.firstOutputMs === null) trial.metrics.firstOutputMs = performance.now() - started;
        if (answer && trial.metrics.firstAnswerMs === null) trial.metrics.firstAnswerMs = performance.now() - started;
        trial.response.content += message.content || ''; trial.response.thinking += message.thinking || ''; trial.response.toolCalls.push(...calls);
        if (chunk.done === true) final = chunk;
      }
      for (;;) {
        signal.throwIfAborted();
        const {done, value} = await reader.read();
        if (done) break;
        bytes += value.byteLength; trial.response.bytes = bytes;
        if (bytes > MAX_STREAM_BYTES) throw Error('Ollama streaming output exceeded the 256 KiB bound.');
        pending += decoder.decode(value, {stream: true});
        let newline;
        while ((newline = pending.indexOf('\n')) !== -1) { const line = pending.slice(0, newline); pending = pending.slice(newline + 1); record(line); }
      }
      pending += decoder.decode();
      if (pending.trim()) record(pending);
      if (!final) throw Error('Ollama stream ended without a completion event.');
      trial.doneReason = typeof final.done_reason === 'string' ? final.done_reason : null;
      for (const [key, source] of [['loadMs', 'load_duration'], ['promptEvalMs', 'prompt_eval_duration'], ['evalMs', 'eval_duration']]) trial.metrics[key] = finite(final[source]) === null ? null : final[source] / 1e6;
      trial.metrics.promptTokens = finite(final.prompt_eval_count); trial.metrics.outputTokens = finite(final.eval_count);
      trial.metrics.tokensPerSecond = trial.metrics.outputTokens !== null && trial.metrics.evalMs > 0 ? trial.metrics.outputTokens / (trial.metrics.evalMs / 1000) : null;
      trial.runtimeTotalMs = finite(final.total_duration) === null ? null : final.total_duration / 1e6;
      trial.complete = trial.doneReason === 'stop';
      if (!trial.complete) throw Error(`Ollama did not establish a complete answer (done reason: ${trial.doneReason || 'unavailable'}).`);
      try { trial.oracle = verifyAnswer(trial.caseId, trial.response); trial.correct = true; }
      catch (error) { trial.correct = false; throw error; }
    } finally {
      trial.metrics.wallMs = performance.now() - started;
      if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
  }

  async function sample(trial, signal) {
    if (signal.aborted) return;
    const at = new Date().toISOString();
    let value, error;
    const sampleSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
    try { value = await abortable(sampleResources({signal: sampleSignal}), sampleSignal); } catch (cause) { error = String(cause.message || cause).slice(0, 240); }
    if (signal.aborted) return;
    const entry = normalizeResources(value, at);
    if (error) entry.error = error;
    trial.resources.samples.push(entry);
  }

  async function executeTrial(run, fixture, phase, repetition, origin, runSignal) {
    const trialController = new AbortController();
    const timer = setTimeout(() => trialController.abort(new DOMException('The benchmark trial timed out.', 'TimeoutError')), run.timeoutSeconds * 1000);
    const signal = AbortSignal.any([runSignal, trialController.signal]);
    const payload = {model: run.model, stream: true, think: false, keep_alive: '5m', options: {...run.settings.options}, messages: [{role: 'system', content: SYSTEM}, {role: 'user', content: fixture.message}], ...(fixture.format ? {format: fixture.format} : {}), ...(fixture.tools ? {tools: fixture.tools} : {})};
    const preceding = phase === 'warm' ? run.trials.at(-1) : null;
    const trial = {id: randomUUID(), caseId: fixture.id, caseName: fixture.name, phase, repetition, pairedTrialId: preceding?.id || null, status: 'running', correct: null, complete: false, doneReason: null, startedAt: new Date().toISOString(), endedAt: null, payloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'), metrics: metricDefaults(), runtimeTotalMs: null, response: {content: '', thinking: '', toolCalls: [], bytes: 0}, resources: {samples: [], peakSystemRamUsedBytes: null, peakGpuMemoryUsedMb: null, peakGpuUtilizationPercent: null}, residencyBefore: null, residencyAfter: null};
    run.trials.push(trial); run.currentTrial = {caseId: fixture.id, phase, repetition}; run.summary = summarize(run);
    let sampling = null, interval;
    function sampleOnce() { if (!sampling && !signal.aborted) { sampling = sample(trial, signal).finally(() => { sampling = null; }); } return sampling; }
    try {
      await save(run);
      signal.throwIfAborted();
      if (phase === 'warm' && (!preceding || preceding.phase !== 'cold' || preceding.payloadHash !== trial.payloadHash || preceding.metrics.wallMs === null)) throw Error('Warm trial cannot run because its paired cold request did not start with verified residency.');
      if (phase === 'cold') await request(origin, '/api/generate', signal, {model: run.model, stream: false, keep_alive: 0});
      const residents = await modelsInMemory(origin, signal);
      trial.residencyBefore = residencySnapshot(residents);
      const target = residents.find(item => matchesName(item, run.model) || item.digest === run.modelDigest);
      if (phase === 'cold' && target) throw Error('Cold residency validation failed: the selected model remains loaded after explicit unload.');
      if (phase === 'warm' && (!target || target.digest !== run.modelDigest || target.context_length !== run.contextTokens)) throw Error('Warm residency validation failed: the same model digest and context are not already loaded.');
      // Sampling begins alongside the request; request latency excludes resource probes.
      void sampleOnce(); interval = setInterval(() => { void sampleOnce(); }, 1000);
      await streamTrial(origin, payload, signal, trial);
      signal.throwIfAborted();
      trial.residencyAfter = residencySnapshot(await modelsInMemory(origin, signal));
      const after = trial.residencyAfter.find(item => item.digest === run.modelDigest);
      if (!after || after.contextTokens !== run.contextTokens) throw Error('Post-request residency does not confirm the requested model digest and context.');
      trial.status = 'passed';
    } catch (error) {
      trial.status = runSignal.aborted ? 'cancelled' : trialController.signal.aborted ? 'timed_out' : 'failed';
      trial.error = String(error.message || error).slice(0, 1200);
    } finally {
      clearInterval(interval); clearTimeout(timer);
      // Cancellation does not issue cleanup HTTP calls or start another workload.
      if (sampling) await sampling;
      if (!signal.aborted) await sample(trial, signal);
      trial.resources.peakSystemRamUsedBytes = maximum(trial.resources.samples.map(item => item.systemRamUsedBytes));
      trial.resources.peakGpuMemoryUsedMb = maximum(trial.resources.samples.map(item => item.gpu.memoryUsedMb));
      trial.resources.peakGpuUtilizationPercent = maximum(trial.resources.samples.map(item => item.gpu.utilizationPercent));
      trial.endedAt = new Date().toISOString(); run.summary = summarize(run); await save(run);
    }
    return trial;
  }

  async function finish(run, release) {
    run.currentTrial = null; run.endedAt = new Date().toISOString(); run.summary = summarize(run);
    try { if (typeof release === 'function') await release(); }
    catch (error) { run.status = 'failed'; run.error = `The inference reservation could not be released: ${String(error.message || error).slice(0, 500)}`; }
    try { await save(run); }
    finally { if (active?.id === run.id) { active = null; controller = null; } }
  }

  async function start(input = {}) {
    if (active || isBusy()) throw fail('Finish or stop current work before starting a performance benchmark.', 409);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('Supply benchmark settings as an object.');
    const {model, contextTokens = 16384, repetitions = 2, timeoutSeconds = 180, numThread = defaultThreads, numBatch = null} = input;
    if (typeof model !== 'string' || !model.trim() || model.length > 200 || /[\x00-\x20]/.test(model)) throw fail('Choose an installed local Ollama model.');
    if (!CONTEXTS.includes(contextTokens)) throw fail('Context must be 4096, 8192, 16384 or 32768 tokens.');
    if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 3) throw fail('Choose between one and three paired repetitions.');
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 600) throw fail('Trial timeout must be between 30 and 600 seconds.');
    if (numThread !== null && (!Number.isInteger(numThread) || numThread < 1 || numThread > maxThreads)) throw fail(`CPU threads must be an integer between 1 and ${maxThreads}.`);
    if (numBatch !== null && (!Number.isInteger(numBatch) || numBatch < 32 || numBatch > 2048)) throw fail('Batch size must be an integer between 32 and 2048.');
    const origin = localOrigin(typeof ollamaBase === 'function' ? ollamaBase() : ollamaBase);
    const options = {num_ctx: contextTokens, temperature: 0, seed: 42, num_predict: 512, ...(numThread !== null ? {num_thread: numThread} : {}), ...(numBatch !== null ? {num_batch: numBatch} : {})};
    const run = {schema: 1, id: randomUUID(), model, modelDigest: null, status: 'validating', startedAt: new Date().toISOString(), endedAt: null, contextTokens, repetitions, timeoutSeconds, plannedTrials: PERFORMANCE_BENCHMARK_CASES.length * repetitions * 2, trials: [], currentTrial: null, environment: null, settings: {think: false, keepAlive: '5m', options, numThread: numThread !== null ? numThread : 'runtime-auto (not supplied)', ...(numBatch !== null ? {numBatch} : {}), numGpu: 'runtime-auto (not supplied)', maxStreamBytes: MAX_STREAM_BYTES, sampleIntervalMs: 1000}, fixtures: PERFORMANCE_BENCHMARK_CASES, scope: 'Fixed public inference fixtures only. Cold means selected Ollama model unloaded and verified absent; OS disk caches are not cleared. Warm requires the same digest and context resident. Whole-system RAM/GPU samples are not per-model allocations. The requested context changes test allocation, not prompt length. No tools execute or automatic tuning is applied; normal saved model settings remain unchanged unless you explicitly save a passing run.'};
    run.summary = summarize(run);
    // Reserve synchronously, before initialization, metadata lookup, or other awaits.
    active = run; controller = new AbortController();
    const runSignal = controller.signal;
    let release;
    let preparedResolve, preparedReject;
    const prepared = new Promise((resolve, reject) => { preparedResolve = resolve; preparedReject = reject; });
    job = (async () => {
      try {
        await ready; await save(run); runSignal.throwIfAborted();
        const metadataSignal = AbortSignal.any([runSignal, AbortSignal.timeout(15000)]);
        const tags = await request(origin, '/api/tags', metadataSignal);
        const metadata = Array.isArray(tags?.models) ? tags.models.find(item => matchesName(item, model)) : null;
        if (!metadata || typeof metadata.digest !== 'string' || !metadata.digest.trim() || metadata.digest.length > 256 || cloudMetadata(metadata) || finite(metadata.size) === null || metadata.size === 0) throw fail('Choose an installed local model with a verified digest; cloud-backed models are excluded.');
        const shown = await request(origin, '/api/show', metadataSignal, {model: modelName(metadata)});
        if (cloudMetadata(shown)) throw fail('Cloud-backed model metadata is not allowed in a local benchmark.');
        if (Array.isArray(shown.capabilities) && (!shown.capabilities.includes('completion') || !shown.capabilities.includes('tools'))) throw fail('This benchmark requires a local chat model with completion and tool capabilities.');
        run.model = modelName(metadata); run.modelDigest = metadata.digest;
        const version = await request(origin, '/api/version', metadataSignal);
        run.environment = {runtime: 'Ollama', runtimeVersion: typeof version.version === 'string' ? version.version : null, ...(await abortable(hardware({signal: metadataSignal}), metadataSignal) || {})};
        release = await acquire(runSignal, run.model); runSignal.throwIfAborted();
        runSignal.throwIfAborted(); run.status = 'running'; await save(run);
      } catch (error) {
        run.status = runSignal.aborted ? 'cancelled' : 'failed'; run.error = String(error.message || error).slice(0, 1200);
        try { await finish(run, release); } finally { preparedReject(error); }
        return;
      }
      preparedResolve();
      try {
        for (const fixture of PERFORMANCE_BENCHMARK_CASES) {
          for (let repetition = 1; repetition <= repetitions; repetition++) {
            for (const phase of ['cold', 'warm']) {
              runSignal.throwIfAborted();
              await executeTrial(run, fixture, phase, repetition, origin, runSignal);
            }
          }
        }
        run.status = runSignal.aborted ? 'cancelled' : 'completed';
      } catch (error) {
        run.status = runSignal.aborted ? 'cancelled' : 'failed'; run.error = String(error.message || error).slice(0, 1200);
      } finally { await finish(run, release); }
    })();
    void job.catch(error => { run.status = 'failed'; run.error = `Unable to persist the benchmark: ${String(error.message || error).slice(0, 500)}`; });
    await prepared;
    return structuredClone(run);
  }

  async function stop(id) {
    if (active?.id !== id) throw fail('This performance benchmark is not running.', 404);
    const run = active;
    if (!LIVE_STATUSES.has(run.status)) return {stopping: false, id, status: run.status};
    run.stopRequested = true; run.status = 'stopping';
    controller.abort(new DOMException('The performance benchmark was cancelled.', 'AbortError'));
    await save(run);
    return {stopping: true, id};
  }

  async function list() {
    await ready; await writes;
    return [...reports.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 30).map(run => structuredClone(active?.id === run.id ? active : run));
  }

  async function get(id) {
    await ready; await writes;
    const run = active?.id === id ? active : reports.get(id);
    return run ? structuredClone(run) : null;
  }

  async function shutdown() {
    if (active && controller) { active.stopRequested = true; controller.abort(new DOMException('Vanta is shutting down.', 'AbortError')); }
    if (job) await job.catch(() => {});
    await writes;
  }

  return {start, stop, list, get, shutdown, get active() { return active; }};
}
