import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createNocaClient, nocaHttpsTransport} from '../tools/noca-client.mjs';

const token = 'test-noca-private-bearer';
const jsonBody = schema => ({required: true, content: {'application/json': {schema}}});
const commandBody = {type: 'object', additionalProperties: false, required: ['command'], properties: {command: {type: 'string', minLength: 1}}};
const document = {
  openapi: '3.1.0', info: {title: 'NOCA fixture', version: '1'},
  paths: {
    '/health': {get: {}}, '/docs': {get: {}},
    '/command/execute': {post: {requestBody: jsonBody({$ref: '#/components/schemas/Command'})}},
    '/command/execute-async': {post: {requestBody: jsonBody({$ref: '#/components/schemas/Command'})}},
    '/file/write': {post: {requestBody: jsonBody({type: 'object', required: ['path', 'content'], properties: {path: {type: 'string'}, content: {type: 'string'}}})}},
    '/operation/{operation_id}': {get: {parameters: [{name: 'operation_id', in: 'path', required: true, schema: {type: 'string'}}]}, delete: {}},
    '/operation/': {get: {}}, '/screenshot/': {get: {parameters: [{name: 'model_width', in: 'query', schema: {anyOf: [{type: 'integer', minimum: 1}, {type: 'null'}]}}]}},
    '/mouse/click': {post: {requestBody: jsonBody({type: 'object', required: ['state_id', 'button'], properties: {state_id: {type: 'string'}, button: {enum: ['left', 'right']}}})}},
    '/session/initiate': {post: {}}, '/session/list': {get: {}},
    '/interaction/clipboard/{session_id}': {get: {}},
    '/state/get_current_state': {post: {requestBody: jsonBody({type: 'object', required: ['session_id'], properties: {session_id: {type: 'string'}}})}},
    '/file/read': {post: {requestBody: jsonBody({type: 'object', required: ['path'], properties: {path: {type: 'string'}}})}},
    '/accessibility/windows': {get: {parameters: [{name: 'limit', in: 'query', required: true, schema: {type: 'integer', minimum: 1, maximum: 20}}]}},
    '/variants': {post: {requestBody: jsonBody({type: 'object', required: ['choice'], properties: {choice: {oneOf: [{type: 'object', required: ['kind', 'name'], properties: {kind: {const: 'name'}, name: {type: 'string'}}}, {type: 'object', required: ['kind', 'index'], properties: {kind: {const: 'index'}, index: {type: 'integer'}}}]}}})}}
  },
  components: {schemas: {Command: commandBody}},
  'x-secret-example': `Authorization: Bearer ${token}`
};

function fixture(options = {}) {
  const calls = [], spawned = [], events = {available: true};
  const config = {enabled: true, version: 'fixture-1', pythonPath: 'C:/noca/python.exe', cwd: 'C:/noca', auth: {tokenFile: 'private-token'}, tls: {caFile: 'trusted-ca', certFile: 'cert', keyFile: 'private-key'},
    controllers: Object.fromEntries(['computer', 'browser', 'terminal'].map((name, index) => [name, {path: 'C:/noca/controller.py', args: [name], port: 18800 + index}]))};
  const transport = async args => {
    calls.push(args);
    if (options.transport) { const result = await options.transport(args, events); if (result !== undefined) return result; }
    if (!events.available) throw Object.assign(Error('connection refused'), {code: 'ECONNREFUSED', sent: false});
    if (args.path === '/health/ready') return {status: 200, data: {ok: true, data: {ready: true, components: [{name: 'visual', status: 'ready'}]}}};
    if (args.path === '/health') return {status: 200, data: {status: 'healthy'}};
    if (args.path === '/screenshot/capabilities') return {status: 200, data: {ok: true, data: {capture_backends: ['windows'], input_pointer_backends: ['windows']}}};
    if (args.path === '/accessibility/capabilities') return {status: 200, data: {ok: true, data: {semantic_observe: true}}};
    if (args.path === '/status') return {status: 200, data: {server_status: 'running', terminal_operator_status: 'active'}};
    if (args.path === '/session/list') return {status: 200, data: {sessions: []}};
    if (args.path === '/openapi.json') return {status: 200, data: document};
    if (args.path === '/session/initiate') return {status: 200, data: {session_id: 'browser-1'}};
    if (args.path === '/screenshot/') return {status: 200, data: {ok: true, data: {state: {header: {state_id: 'fresh-state-1'}, image: {disposition: 'inline', base64: 'c2NyZWVuc2hvdA==', media_type: 'image/png'}, geometry: {image_width_px: 1440}}}}};
    return {status: 200, data: {success: true}};
  };
  const spawnProcess = (executable, args, settings) => {
    const child = new EventEmitter(); child.pid = 123; child.kill = () => { events.available = false; child.emit('exit', 0); return true; };
    spawned.push({executable, args, settings, child}); events.available = true; return child;
  };
  const client = createNocaClient({config: {...config, ...options.config}, readFile: async file => file === 'private-token' ? token : Buffer.from('trusted-cert'), transport, spawnProcess, platform: 'linux', startupTimeoutMs: 30, pollIntervalMs: 1, ...options.inject});
  return {client, calls, spawned, events};
}

test('status reports authenticated API readiness and truthful browser launch limitation without secrets', async () => {
  const {client, calls} = fixture(); const state = await client.status();
  assert.equal(state.ready, true); assert.equal(state.services.computer.authenticated, true);
  assert.equal(state.services.browser.capabilities.browserLaunchVerified, false);
  assert.equal(state.services.terminal.capabilities.commandExecution, true);
  assert.ok(calls.every(call => call.token === token && call.ca.toString() === 'trusted-cert'));
  assert.ok(!JSON.stringify(state).includes(token));
});

test('missing, disabled and unsafe configs fail closed without transport', async () => {
  const missing = createNocaClient({readFile: async () => { throw Object.assign(Error('absent'), {code: 'ENOENT'}); }});
  assert.equal((await missing.status()).configured, false);
  assert.equal((await missing.status()).enabled, false);
  for (const config of [{enabled: false}, {host: 'attacker.invalid'}, {controllers: {computer: {url: 'https://attacker.invalid'}}}]) {
    const {client, calls} = fixture({config}); const state = await client.status();
    assert.equal(state.success, false); assert.equal(calls.length, 0);
  }
});

test('auth and TLS failures never launch replacements or expose the token', async () => {
  for (const reason of ['auth', 'tls']) {
    const {client, spawned} = fixture({transport: async () => {
      if (reason === 'auth') return {status: 401, data: {detail: token}};
      throw Object.assign(Error(`certificate invalid ${token}`), {code: 'CERT_HAS_EXPIRED'});
    }});
    const state = await client.status(); assert.equal(state.ready, false);
    const result = await client.schema({service: 'computer'});
    assert.equal(result.code, reason === 'auth' ? 'NOCA_AUTH_FAILED' : 'CERT_HAS_EXPIRED');
    assert.ok(!JSON.stringify(result).includes(token)); assert.equal(spawned.length, 0);
  }
});

test('health alone is insufficient; degraded readiness and unavailable terminal operator remain false', async () => {
  const {client} = fixture({transport: async args => {
    if (args.path === '/health/ready') return {status: 503, data: {ok: true, data: {ready: false, cleanup_unknown: true}}};
    if (args.path === '/status') return {status: 200, data: {server_status: 'running', terminal_operator_status: 'unavailable'}};
  }});
  const state = await client.status(); assert.equal(state.ready, false); assert.equal(state.services.computer.ready, false); assert.equal(state.services.terminal.ready, false);
});

test('schema is private, filtered, optionally selected and redacted', async () => {
  const {client} = fixture(); const result = await client.schema({service: 'terminal', path: '/command/execute'});
  assert.equal(result.success, true); assert.deepEqual(Object.keys(result.schema.paths), ['/command/execute']);
  assert.ok(result.schema.components.schemas.Command); assert.ok(!JSON.stringify(result).includes(token));
  const all = await client.schema({service: 'terminal'}); assert.equal(all.schema.paths['/health'], undefined);
});

test('URL, internal, traversal and method gates happen before network', async () => {
  for (const route of ['https://example.com', '//example.com/a', '/health', '/docs', '/openapi.json', '/x/../command/execute', '/%2e%2e/command/execute', '/x\\y', '/x#bad']) {
    const {client, calls} = fixture(); assert.equal((await client.request({service: 'terminal', path: route})).success, false); assert.equal(calls.length, 0);
  }
  const {client, calls} = fixture(); assert.equal((await client.request({service: 'terminal', path: '/operation/', method: 'CONNECT'})).code, 'NOCA_INVALID_METHOD'); assert.equal(calls.length, 0);
});

test('read-only, Run, vision, and browser launch argument gates fail before network', async () => {
  for (const [input, context, code] of [
    [{service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'echo 1'}}, {}, 'NOCA_RUN_DISABLED'],
    [{service: 'terminal', method: 'POST', path: '/file/write', body: {path: 'a', content: 'b'}}, {}, 'NOCA_RUN_DISABLED'],
    [{service: 'terminal', method: 'POST', path: '/file/read', body: {path: 'a'}}, {readOnly: true}, 'NOCA_READ_ONLY'],
    [{service: 'computer', method: 'POST', path: '/mouse/click', body: {}}, {}, 'NOCA_VISION_REQUIRED'],
    [{service: 'browser', path: '/interaction/clipboard/browser-1'}, {readOnly: true}, 'NOCA_READ_ONLY'],
    [{service: 'browser', method: 'POST', path: '/session/initiate', body: {browser_args: ['--no-sandbox']}}, {}, 'NOCA_BROWSER_ARGS_FORBIDDEN']
  ]) {
    const {client, calls} = fixture(); assert.equal((await client.request(input, context)).code, code); assert.equal(calls.length, 0);
  }
});

test('OpenAPI required fields, nested union, exact routes and query parameters validate before execution', async () => {
  for (const [route, method, body] of [
    ['/command/execute', 'POST', {}], ['/command/execute', 'POST', {command: 1}], ['/command/execute', 'POST', {command: '', extra: 1}],
    ['/does-not-exist', 'POST', {}], ['/command/execute', 'DELETE', undefined],
    ['/variants', 'POST', {choice: {kind: 'index', name: 'bad'}}]
  ]) {
    const {client, calls} = fixture(); const result = await client.request({service: 'terminal', method, path: route, body}, {runEnabled: true});
    assert.equal(result.success, false); assert.equal(calls.filter(call => call.path === route).length, 0);
  }
  const {client} = fixture();
  assert.equal((await client.request({service: 'computer', path: '/accessibility/windows'})).code, 'NOCA_INVALID_ARGUMENT');
  assert.equal((await client.request({service: 'computer', path: '/accessibility/windows?limit=0'})).code, 'NOCA_INVALID_ARGUMENT');
  assert.equal((await client.request({service: 'computer', path: '/accessibility/windows?limit=2&extra=x'})).code, 'NOCA_INVALID_ARGUMENT');
  assert.equal((await client.request({service: 'computer', path: '/accessibility/windows?limit=2'}, {readOnly: true})).success, true);
});

test('HTTP 200 failed commands, asynchronous failed result, and nested failed dispatch are unsuccessful', async () => {
  for (const data of [{success: false, return_code: 1}, {status: 'completed', result: {success: false, return_code: 7}}, {ok: true, data: {results: [{execution: {status: 'refused'}, cleanup: {status: 'not_needed'}}]}}]) {
    const {client} = fixture({transport: async args => args.path === '/command/execute' ? {status: 200, data} : undefined});
    const result = await client.request({service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'bad-command'}}, {runEnabled: true});
    assert.equal(result.success, false); assert.deepEqual(result.response, data); assert.equal(result.httpStatus, 200);
  }
});

test('mutation timeout never replays; uncertainty survives abort and unknown outcomes', async () => {
  const {client, calls} = fixture({transport: async args => { if (args.path === '/command/execute') throw Object.assign(Error(`timeout ${token}`), {code: 'NOCA_TIMEOUT', sent: true}); }});
  const result = await client.request({service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'echo hello'}}, {runEnabled: true});
  assert.equal(result.uncertain, true); assert.equal(calls.filter(call => call.path === '/command/execute').length, 1);
  assert.ok(result.recovery.includes('do not automatically replay')); assert.ok(!JSON.stringify(result).includes(token));
  const aborted = new AbortController(); aborted.abort();
  const abortedResult = await client.request({service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'echo hello'}}, {runEnabled: true, signal: aborted.signal});
  assert.equal(abortedResult.uncertain, false); assert.equal(calls.filter(call => call.path === '/command/execute').length, 1);
});

test('fresh state ownership and image extraction preserve geometry without flooding text', async () => {
  const {client, calls} = fixture();
  const shot = await client.request({service: 'computer', path: '/screenshot/'}, {sessionId: 'chat-a', readOnly: true});
  assert.equal(shot.imageBase64, 'c2NyZWVuc2hvdA=='); assert.equal(shot.response.data.state.header.state_id, 'fresh-state-1');
  assert.equal(shot.response.data.state.geometry.image_width_px, 1440); assert.ok(!JSON.stringify(shot.response).includes(shot.imageBase64));
  const input = {service: 'computer', method: 'POST', path: '/mouse/click', body: {state_id: 'fresh-state-1', button: 'left'}};
  assert.equal((await client.request(input, {visionCapable: true, sessionId: 'chat-b'})).code, 'NOCA_SESSION_CONFLICT');
  assert.equal((await client.request(input, {visionCapable: true, sessionId: 'chat-a'})).success, true);
  assert.deepEqual(calls.find(call => call.path === '/mouse/click').body, input.body);
});

test('browser and terminal sessions cannot be used by another Vanta chat', async () => {
  const {client} = fixture(); await client.request({service: 'browser', method: 'POST', path: '/session/initiate'}, {sessionId: 'a'});
  const input = {service: 'browser', method: 'POST', path: '/state/get_current_state', body: {session_id: 'browser-1'}};
  assert.equal((await client.request(input, {sessionId: 'b'})).code, 'NOCA_SESSION_CONFLICT');
  assert.equal((await client.request(input, {sessionId: 'a'})).success, true);
  await client.request({service: 'terminal', path: '/operation/'}, {sessionId: 'a'});
  assert.equal((await client.request({service: 'terminal', path: '/operation/'}, {sessionId: 'b'})).code, 'NOCA_SESSION_CONFLICT');
  await client.stop(); // Unmanaged controllers have not been restarted, so keep their terminal lease.
  assert.equal((await client.request({service: 'terminal', path: '/operation/'}, {sessionId: 'b'})).code, 'NOCA_SESSION_CONFLICT');
});

test('managed lifecycle starts only offline loopback controllers once and stops owned processes', async () => {
  const {client, events, spawned} = fixture(); events.available = false;
  const results = await Promise.all([client.schema({service: 'computer'}), client.schema({service: 'computer'})]);
  assert.ok(results.every(result => result.success)); assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ['C:/noca/controller.py', 'computer']);
  assert.equal(spawned[0].settings.windowsHide, true); assert.equal(spawned[0].settings.shell, false);
  assert.ok(!Object.values(spawned[0].settings.env).includes(token));
  assert.deepEqual((await client.stop()).stopped, ['computer']);
});

test('default HTTPS transport preserves TLS verification and does not execute on pre-aborted signal', async () => {
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(nocaHttpsTransport({port: 18800, method: 'GET', path: '/health', ca: 'not-a-ca', token, signal: aborted.signal}), error => error.code === 'ABORT_ERR');
});

test('optional nullable numeric queries match actual FastAPI schemas', async () => {
  const {client, calls} = fixture();
  const result = await client.request({service: 'computer', path: '/screenshot/?model_width=1024'});
  assert.equal(result.success, true); assert.ok(calls.some(call => call.path === '/screenshot/?model_width=1024'));
});

test('pending async operations block another command and normal stop; status refresh releases completion', async () => {
  let completed = false;
  const {client} = fixture({transport: async args => {
    if (args.path === '/command/execute-async') return {status: 200, data: {operation_id: 'op-1', status: 'pending'}};
    if (args.path === '/operation/op-1') return {status: 200, data: {operation_id: 'op-1', status: completed ? 'completed' : 'running', result: completed ? {success: true, return_code: 0} : null}};
  }});
  const admission = await client.request({service: 'terminal', method: 'POST', path: '/command/execute-async', body: {command: 'echo async'}}, {runEnabled: true});
  assert.equal(admission.completed, false); assert.equal(admission.status, 'pending'); assert.equal(client.busy(), 1);
  assert.equal((await client.stop()).code, 'NOCA_BUSY');
  const second = await client.request({service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'echo second'}}, {runEnabled: true});
  assert.equal(second.code, 'NOCA_BUSY');
  completed = true; await client.status(); assert.equal(client.busy(), 0);
});

test('cancellation does not claim native command completion', async () => {
  const {client} = fixture();
  const result = await client.request({service: 'terminal', method: 'DELETE', path: '/operation/op-1'}, {runEnabled: true});
  assert.equal(result.completed, false); assert.equal(result.uncertain, true); assert.equal(result.status, 'uncertain'); assert.equal(client.busy(), 1);
});

test('schema summaries omit components while exact paths retain only reachable types', async () => {
  const {client} = fixture(); const summary = await client.schema({service: 'terminal'});
  assert.equal(summary.schema.components, undefined); assert.equal(summary.schema.paths['/command/execute'].post.requiresBody, true);
  const exact = await client.schema({service: 'computer', path: '/screenshot/'});
  assert.equal(exact.schema.components, undefined);
});

test('dispatched computer action is successful transport, unknown dispatch remains uncertain, nested image is stripped', async () => {
  let unknown = false;
  const {client} = fixture({transport: async args => args.path === '/mouse/click' ? {status: 200, data: {ok: true, data: {results: [{execution: {status: unknown ? 'unknown' : 'dispatched'}, cleanup: {status: 'not_needed'}, verification: {status: 'not_requested'}, successor: {visual: {image: {disposition: 'inline', media_type: 'image/png', base64: 'nested-image-bytes'}}}}]}}} : undefined});
  await client.request({service: 'computer', path: '/screenshot/'});
  const input = {service: 'computer', path: '/mouse/click', method: 'POST', body: {state_id: 'fresh-state-1', button: 'left'}};
  const dispatched = await client.request(input, {visionCapable: true}); assert.equal(dispatched.success, true); assert.ok(!JSON.stringify(dispatched.response).includes('nested-image-bytes'));
  unknown = true; const result = await client.request(input, {visionCapable: true}); assert.equal(result.success, false); assert.equal(result.uncertain, true);
});

test('HTTP 200 with uncertainty or cleanup unknown never claims completion', async () => {
  for (const data of [{success: true, uncertain: true}, {ok: true, data: {cleanup_unknown: true}}]) {
    const {client} = fixture({transport: async args => args.path === '/command/execute' ? {status: 200, data} : undefined});
    const result = await client.request({service: 'terminal', method: 'POST', path: '/command/execute', body: {command: 'echo hello'}}, {runEnabled: true});
    assert.equal(result.completed, false); assert.equal(result.uncertain, true); assert.equal(result.status, 'uncertain');
  }
});

test('browser screenshot MIME follows actual JPEG/PNG bytes and rejects mismatched data URI labels', async () => {
  for (const [screenshot, expected] of [['/9j/2Q==', 'image/jpeg'], ['iVBORw0KGgo=', 'image/png'], ['data:image/png;base64,/9j/2Q==', null]]) {
    const {client} = fixture({transport: async args => args.path === '/state/get_current_state' ? {status: 200, data: {result: {title: 'fixture'}, screenshot}} : undefined});
    await client.request({service: 'browser', path: '/session/initiate', method: 'POST'});
    const result = await client.request({service: 'browser', path: '/state/get_current_state', method: 'POST', body: {session_id: 'browser-1'}});
    assert.equal(result.imageMimeType, expected || undefined);
    assert.ok(!JSON.stringify(result.response).includes(screenshot));
    if (!expected) { assert.equal(result.imageBase64, undefined); assert.ok(result.imageWarning); }
  }
});
