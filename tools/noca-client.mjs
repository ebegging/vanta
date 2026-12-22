import https from 'node:https';
import path from 'node:path';
import {readFile as fsReadFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';

const SERVICES = ['computer', 'browser', 'terminal'];
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fault = (code, message, extra = {}) => Object.assign(new Error(message), {code, ...extra});
const internal = value => /^\/(?:health|docs|redoc|openapi\.json|test|test-browser|internal)(?:\/|$)/i.test(value) || value === '/' || value === '/status';
const secretKey = /^(?:authorization|password|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|private[_-]?key)$/i;

function sanitize(value, secrets = [], schema = false) {
  if (typeof value === 'string') {
    for (const secret of secrets) if (secret) value = value.split(secret).join('[redacted]');
    return value.replace(/\bBearer\s+[^\s"'\\,;]+/gi, 'Bearer [redacted]')
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[redacted]')
      .replace(/\b(password|secret|access_token|api_key)(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, '$1$2[redacted]');
  }
  if (Array.isArray(value)) return value.map(item => sanitize(item, secrets, schema));
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, !schema && secretKey.test(key) ? '[redacted]' : sanitize(item, secrets, schema)]));
  return value;
}

/** HTTPS only, bounded responses, certificate + hostname verification, no redirects. */
export function nocaHttpsTransport({port, method, path: route, body, ca, token, signal, timeoutMs = 30000, maxResponseBytes = 32 * 1024 * 1024}) {
  return new Promise((resolve, reject) => {
    let sent = false;
    const request = https.request({protocol: 'https:', hostname: '127.0.0.1', port, path: route, method,
      ca, rejectUnauthorized: true, agent: false, signal,
      headers: {Authorization: `Bearer ${token}`, Accept: 'application/json, image/png, image/jpeg', ...(body === undefined ? {} : {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(JSON.stringify(body))})}}, response => {
      if (response.statusCode >= 300 && response.statusCode < 400) { response.resume(); reject(fault('NOCA_REDIRECT', 'NOCA redirects are refused.', {httpStatus: response.statusCode, sent})); return; }
      let size = 0; const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxResponseBytes) { request.destroy(fault('NOCA_RESPONSE_LIMIT', 'NOCA response exceeded the size limit.')); return; }
        chunks.push(chunk);
      });
      response.on('error', error => reject(Object.assign(error, {sent})));
      response.on('end', () => {
        const bytes = Buffer.concat(chunks), contentType = String(response.headers['content-type'] || '');
        let data;
        if (/^image\/(png|jpeg)(?:;|$)/i.test(contentType)) data = bytes;
        else { try { data = JSON.parse(bytes.toString('utf8')); } catch { if (response.statusCode === 401 || response.statusCode === 403) data = {}; else { reject(fault('NOCA_PROTOCOL', 'NOCA returned a non-JSON response.', {sent})); return; } } }
        resolve({status: response.statusCode, headers: response.headers, data});
      });
    });
    const timer = setTimeout(() => request.destroy(fault('NOCA_TIMEOUT', 'NOCA request timed out.')), timeoutMs);
    request.on('finish', () => { sent = true; });
    request.on('error', error => reject(Object.assign(error, {sent})));
    request.on('close', () => clearTimeout(timer));
    if (body !== undefined) request.write(JSON.stringify(body));
    request.end();
  });
}

function parseRoute(value) {
  if (typeof value !== 'string' || value.length > 8192 || !value.startsWith('/') || value.startsWith('//') || /[\\#\x00-\x20]/.test(value)) throw fault('NOCA_INVALID_PATH', 'Use a relative NOCA API path.');
  const pathname = value.split('?')[0];
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { throw fault('NOCA_INVALID_PATH', 'Invalid path encoding.'); }
  if (decoded !== pathname || pathname.split('/').some(segment => segment === '.' || segment === '..')) throw fault('NOCA_INVALID_PATH', 'Encoded or traversing API paths are not allowed.');
  if (internal(pathname)) throw fault('NOCA_INTERNAL_PATH', 'Use noca_status or noca_schema for controller metadata.');
  return {pathname, query: new URLSearchParams(value.split('?').slice(1).join('?'))};
}

function resolveRef(schema, document) {
  if (!schema?.$ref) return schema;
  if (!schema.$ref.startsWith('#/')) throw fault('NOCA_SCHEMA_INVALID', 'Only local OpenAPI references are supported.');
  const resolved = schema.$ref.slice(2).split('/').reduce((value, key) => value?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], document);
  if (!resolved) throw fault('NOCA_SCHEMA_INVALID', 'OpenAPI reference is missing.');
  return resolved;
}

function scalarType(schema, document) {
  schema = resolveRef(schema, document);
  if (schema?.type && schema.type !== 'null') return Array.isArray(schema.type) ? schema.type.find(type => type !== 'null') : schema.type;
  for (const branch of schema?.anyOf || schema?.oneOf || []) { const type = scalarType(branch, document); if (type) return type; }
  return undefined;
}

function validate(value, original, document, label = 'body', depth = 0) {
  if (depth > 60) throw fault('NOCA_SCHEMA_INVALID', 'OpenAPI validation depth exceeded.');
  const schema = resolveRef(original, document); if (!schema || schema === true) return;
  const bad = message => { throw fault('NOCA_INVALID_ARGUMENT', `${label} ${message}`); };
  if (schema === false) bad('is not allowed.');
  if (schema.allOf) for (const branch of schema.allOf) validate(value, branch, document, label, depth + 1);
  if (schema.anyOf || schema.oneOf) {
    let matches = 0;
    for (const branch of schema.anyOf || schema.oneOf) { try { validate(value, branch, document, label, depth + 1); matches++; } catch (error) { if (error.code !== 'NOCA_INVALID_ARGUMENT') throw error; } }
    if (!matches || (schema.oneOf && matches !== 1)) bad('does not match the documented request variants.');
  }
  if (schema.const !== undefined && value !== schema.const) bad('does not match the required constant.');
  if (schema.enum && !schema.enum.includes(value)) bad('is not one of the documented values.');
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (value === null && schema.nullable) return;
  if (types.length && !types.some(type => ({null: value === null, object: object(value), array: Array.isArray(value), string: typeof value === 'string', integer: Number.isSafeInteger(value), number: typeof value === 'number' && Number.isFinite(value), boolean: typeof value === 'boolean'})[type])) bad(`must be ${types.join(' or ')}.`);
  if (object(value)) {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) bad(`requires ${key}.`);
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties || {}, key)) validate(item, schema.properties[key], document, `${label}.${key}`, depth + 1);
      else if (schema.additionalProperties === false) bad(`does not allow ${key}.`);
      else if (object(schema.additionalProperties)) validate(item, schema.additionalProperties, document, `${label}.${key}`, depth + 1);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems) bad('has an invalid item count.');
    if (schema.items) value.forEach((item, index) => validate(item, schema.items, document, `${label}[${index}]`, depth + 1));
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength || schema.maxLength !== undefined && value.length > schema.maxLength) bad('has an invalid length.');
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) bad('does not match the documented format.');
  }
  if (typeof value === 'number' && (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum || schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum || schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum)) bad('is outside the documented bounds.');
}

function operationFor(document, pathname, method) {
  let matched;
  for (const [template, entry] of Object.entries(document.paths)) {
    const names = [], expression = template.split('/').map(segment => /^\{[^}]+\}$/.test(segment) ? (names.push(segment.slice(1, -1)), '([^/]+)') : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/');
    const match = pathname.match(new RegExp(`^${expression}$`));
    if (match) { matched = {template, entry, values: Object.fromEntries(names.map((name, index) => [name, match[index + 1]]))}; if (template === pathname) break; }
  }
  if (!matched || !object(matched.entry[method])) throw fault('NOCA_UNKNOWN_OPERATION', 'This path and method are not in the controller OpenAPI schema.');
  return {...matched, operation: matched.entry[method]};
}

function observation(service, method, route) {
  if (service === 'computer') return method === 'get' && /^\/(?:screenshot(?:\/|$)|accessibility\/(?:roots|windows|capabilities|diagnostics)$|artifacts\/|debug\/)/.test(route) || method === 'post' && /^\/accessibility\/(?:snapshot|inspect|read-text|search|expand)$/.test(route);
  if (service === 'browser') return method === 'get' && /^\/session\/(?:list|count)$/.test(route);
  return method === 'get' && (/^\/operation(?:\/|$)/.test(route) && route !== '/operation/cleanup' || route === '/command/working-directory') || method === 'post' && /^\/file\/(?:read|exists|is-directory)$/.test(route);
}

function resultState(data) {
  let failed = data?.success === false || data?.ok === false || ['failed', 'cancelled', 'error'].includes(data?.status);
  let uncertain = data?.uncertain === true;
  if (object(data?.result) && (data.result.success === false || typeof data.result.return_code === 'number' && data.result.return_code !== 0)) failed = true;
  if (typeof data?.return_code === 'number' && data.return_code !== 0) failed = true;
  if (['failed', 'inconclusive', 'cancelled'].includes(data?.data?.batch_verification?.status)) failed = true;
  if (data?.data?.cleanup_unknown === true) { failed = true; uncertain = true; }
  for (const result of data?.data?.results || []) {
    const status = result?.execution?.status;
    if (status !== 'dispatched' || result?.error || result.admitted === false || result.grounded === false || result.dispatched === false) failed = true;
    if (status === 'unknown') uncertain = true;
    if (result?.cleanup?.status && !['not_needed', 'completed'].includes(result.cleanup.status)) { failed = true; uncertain = true; }
    if (['failed', 'inconclusive', 'cancelled'].includes(result?.verification?.status)) failed = true;
  }
  return {success: !failed, uncertain};
}

function imageFields(service, route, data, headers) {
  if (Buffer.isBuffer(data) && service === 'computer' && route.startsWith('/artifacts/')) return {imageBase64: data.toString('base64'), imageMimeType: String(headers?.['content-type'] || 'image/png').split(';')[0]};
  const payload = data?.data?.state?.image || data?.data?.final_successor?.visual?.image;
  if (service === 'computer' && payload?.disposition === 'inline' && typeof payload.base64 === 'string' && ['image/png', 'image/jpeg'].includes(payload.media_type)) return {imageBase64: payload.base64, imageMimeType: payload.media_type};
  if (service === 'browser' && route === '/state/get_current_state' && typeof data?.screenshot === 'string') {
    const match = data.screenshot.match(/^data:(image\/(?:png|jpeg));base64,(.+)$/s);
    const base64 = match ? match[2] : data.screenshot;
    const bytes = Buffer.from(base64, 'base64');
    const mediaType = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png' : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : null;
    if (!mediaType || match && match[1] !== mediaType) return {imageWarning: 'NOCA screenshot media type was unrecognized or inconsistent; image omitted.'};
    return {imageBase64: base64, imageMimeType: mediaType};
  }
  return {};
}

function selectedSchema(document, paths, summary) {
  if (summary) return {openapi: document.openapi, info: document.info, paths: Object.fromEntries(Object.entries(paths).map(([route, item]) => [route, Object.fromEntries(Object.entries(item).filter(([method]) => METHODS.has(method)).map(([method, operation]) => [method, {summary: operation.summary || operation.operationId || '', description: operation.description?.slice(0, 650), requiresBody: operation.requestBody?.required === true}]))]))};
  const components = {}, seen = new Set();
  function visit(value) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!object(value)) return;
    if (typeof value.$ref === 'string' && value.$ref.startsWith('#/components/') && !seen.has(value.$ref)) {
      seen.add(value.$ref);
      const [, , category, name] = value.$ref.split('/');
      const resolved = resolveRef(value, document);
      components[category] ||= {}; components[category][name] = resolved; visit(resolved);
    }
    Object.values(value).forEach(visit);
  }
  visit(paths);
  return {openapi: document.openapi, info: document.info, paths, ...(Object.keys(components).length ? {components} : {})};
}

function stripInlineImages(value) {
  if (Array.isArray(value)) value.forEach(stripInlineImages);
  else if (object(value)) {
    if (value.disposition === 'inline' && ['image/png', 'image/jpeg'].includes(value.media_type) && typeof value.base64 === 'string') value.base64 = '[image omitted from text; inspect screenshot]';
    Object.values(value).forEach(stripInlineImages);
  }
}

/** Injectable transport receives host-private credentials. Never expose its arguments to a model or UI. */
export function createNocaClient({home = process.cwd(), configPath = path.join(home, 'data', 'noca.json'), config: injectedConfig,
  readFile = fsReadFile, transport = nocaHttpsTransport, spawnProcess = spawn, platform = process.platform,
  startupTimeoutMs = 45000, pollIntervalMs = 400, requestTimeoutMs = 120000} = {}) {
  const children = new Map(), starts = new Map(), schemas = new Map(), browserOwners = new Map(), stateOwners = new Map(), pendingOperations = new Map(), startupErrors = new Map();
  let terminalOwner = null, terminalBusy = false, activeRequests = 0;
  const busy = () => activeRequests + pendingOperations.size + starts.size;
  let secrets = [], stopping = false;
  const clean = value => sanitize(value, secrets);
  const failure = error => ({success: false, completed: false, status: error.uncertain ? 'uncertain' : 'failed', message: clean(error.message || 'NOCA request failed.'), code: error.code || 'NOCA_ERROR', error: clean(error.message || 'NOCA request failed.'), uncertain: Boolean(error.uncertain), ...(error.httpStatus ? {httpStatus: error.httpStatus} : {})});
  async function configuration() {
    let config;
    try { config = injectedConfig || JSON.parse(await readFile(configPath, 'utf8')); }
    catch (error) { throw fault(error.code === 'ENOENT' ? 'NOCA_NOT_CONFIGURED' : 'NOCA_CONFIG_INVALID', 'NOCA local configuration is unavailable.'); }
    if (!object(config)) throw fault('NOCA_CONFIG_INVALID', 'NOCA local configuration is invalid.');
    if (config.enabled !== true) throw fault('NOCA_DISABLED', 'NOCA is disabled in local configuration.');
    if (!object(config.controllers) || !config.auth?.tokenFile || !config.tls?.caFile) throw fault('NOCA_CONFIG_INVALID', 'NOCA requires local controllers, a token file, and a trusted CA file.');
    const ports = new Set();
    for (const service of SERVICES) {
      const item = config.controllers[service];
      if (!object(item) || !Number.isInteger(item.port) || item.port < 1024 || item.port > 65535 || ports.has(item.port) || item.host && item.host !== '127.0.0.1' || item.url || item.baseUrl || config.host && config.host !== '127.0.0.1') throw fault('NOCA_CONFIG_INVALID', 'NOCA controllers must use distinct fixed loopback HTTPS ports.');
      ports.add(item.port);
    }
    let token, ca;
    try { [token, ca] = await Promise.all([readFile(config.auth.tokenFile, 'utf8'), readFile(config.tls.caFile)]); }
    catch { throw fault('NOCA_CREDENTIALS_UNAVAILABLE', 'NOCA token or trusted CA file is unavailable.'); }
    token = String(token).trim();
    if (!token || /\s/.test(token) || token.startsWith('sha256:')) throw fault('NOCA_CREDENTIALS_INVALID', 'NOCA requires a client bearer token file.');
    secrets = [token, config.auth.tokenFile, config.tls.keyFile].filter(Boolean);
    return {config, token, ca};
  }
  function checkService(service) { if (!SERVICES.includes(service)) throw fault('NOCA_INVALID_SERVICE', 'Choose computer, browser, or terminal.'); }
  async function wire(context, service, method, route, body, signal, timeoutMs = requestTimeoutMs) {
    if (signal?.aborted) throw fault('ABORT_ERR', 'NOCA request cancelled.', {sent: false});
    const response = await transport({port: context.config.controllers[service].port, method: method.toUpperCase(), path: route, body, token: context.token, ca: context.ca, signal, timeoutMs});
    const status = response.status ?? response.statusCode;
    if (status >= 300 && status < 400) throw fault('NOCA_REDIRECT', 'NOCA redirects are refused.', {httpStatus: status});
    if (status === 401 || status === 403) throw fault('NOCA_AUTH_FAILED', 'NOCA authentication was rejected.', {httpStatus: status});
    return {...response, status};
  }
  function checked(response) {
    if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) throw fault('NOCA_HTTP_ERROR', `NOCA returned HTTP ${response.status}.`, {httpStatus: response.status});
    if (response.data?.ok === false || response.data?.success === false) throw fault('NOCA_API_ERROR', 'NOCA reported an unsuccessful operation.');
    return response.data;
  }
  async function loadSchema(context, service, signal) {
    const key = `${service}:${context.config.controllers[service].port}`;
    if (!schemas.has(key)) {
      const document = checked(await wire(context, service, 'get', '/openapi.json', undefined, signal, 10000));
      if (!object(document?.paths) || typeof document.openapi !== 'string') throw fault('NOCA_SCHEMA_INVALID', 'NOCA returned an invalid OpenAPI schema.');
      schemas.set(key, document);
    }
    return schemas.get(key);
  }
  async function probe(context, service) {
    const base = {service, managed: children.has(service), running: false, authenticated: false, healthy: false, ready: false};
    try {
      const response = await wire(context, service, 'get', service === 'computer' ? '/health/ready' : '/health', undefined, undefined, 2500);
      base.running = true; base.authenticated = true;
      const health = response.data;
      base.healthy = response.status === 200 && (service === 'computer' ? health?.ok === true && health.data?.ready === true : health?.status === 'healthy');
      base.health = clean(health);
      if (!base.healthy) return {...base, code: 'NOCA_NOT_READY'};
      if (service === 'computer') {
        const [visual, semantic] = await Promise.all(['/screenshot/capabilities', '/accessibility/capabilities'].map(route => wire(context, service, 'get', route, undefined, undefined, 2500).then(checked)));
        base.capabilities = clean({visual: visual.data, accessibility: semantic.data});
        base.ready = Boolean(visual.data?.capture_backends?.length || semantic.data?.semantic_observe === true);
      } else if (service === 'terminal') {
        const state = checked(await wire(context, service, 'get', '/status', undefined, undefined, 2500));
        base.capabilities = {commandExecution: state.terminal_operator_status === 'active', fileOperations: state.terminal_operator_status === 'active'};
        base.ready = state.server_status === 'running' && state.terminal_operator_status === 'active';
      } else {
        const sessions = checked(await wire(context, service, 'get', '/session/list', undefined, undefined, 2500));
        base.capabilities = {sessionManagement: true, browserAutomation: 'available on session launch', browserLaunchVerified: false};
        base.sessions = clean(sessions); base.ready = true;
      }
      await loadSchema(context, service);
      return base;
    } catch (error) { return {...base, ...failure(error)}; }
  }
  async function status() {
    try {
      const context = await configuration();
      const entries = await Promise.all(SERVICES.map(async service => [service, await probe(context, service)]));
      const services = Object.fromEntries(entries);
      if (services.terminal.ready) for (const [id] of pendingOperations) {
        try {
          const result = checked(await wire(context, 'terminal', 'get', `/operation/${encodeURIComponent(id)}`, undefined, undefined, 2500));
          if (['completed', 'failed'].includes(result.status)) pendingOperations.delete(id);
        } catch { /* A missing or cancelled record does not establish native-command completion. */ }
      }
      return {success: true, configured: true, enabled: true, ready: entries.every(([, state]) => state.ready), version: clean(context.config.version || context.config.commit || null), busy: busy(), services};
    } catch (error) { return {...failure(error), configured: !['NOCA_NOT_CONFIGURED', 'NOCA_CONFIG_INVALID'].includes(error.code), enabled: !['NOCA_DISABLED', 'NOCA_NOT_CONFIGURED'].includes(error.code), ready: false, services: {}}; }
  }
  async function startOne(context, service) {
    if (starts.has(service)) return starts.get(service);
    const task = (async () => {
      if (stopping) throw fault('NOCA_STOPPING', 'NOCA is stopping.');
      let state = await probe(context, service);
      if (state.ready) return state;
      if (!children.has(service)) {
        if (state.running || state.code !== 'ECONNREFUSED') throw fault(state.code || 'NOCA_NOT_READY', state.error || 'The configured controller is not ready.');
        const entry = context.config.controllers[service];
        if (!context.config.pythonPath || !entry.path || !Array.isArray(entry.args || [])) throw fault('NOCA_START_UNAVAILABLE', 'NOCA controller launch paths are not configured.');
        const env = {...process.env};
        for (const key of Object.keys(env)) if (/^(?:VANTA_|OPENAI_|AZURE_OPENAI_|NOCA_|ELECTRON_RUN_AS_NODE$)/i.test(key) || /(?:TOKEN|PASSWORD|SECRET|API_KEY)$/i.test(key)) delete env[key];
        env.NOCA_SERVICE_AUTH_TOKEN_FILE = context.config.auth.serverTokenFile || context.config.auth.tokenFile;
        env.NOCA_SERVICE_AUTH_PUBLIC_DOCS = 'false';
        if (context.config.tls.certFile) env.NOCA_SERVICE_TLS_CERT_FILE = context.config.tls.certFile;
        if (context.config.tls.keyFile) env.NOCA_SERVICE_TLS_KEY_FILE = context.config.tls.keyFile;
        const child = spawnProcess(context.config.pythonPath, [entry.path, ...(entry.args || [])], {cwd: entry.cwd || context.config.cwd || path.dirname(entry.path), env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], shell: false});
        startupErrors.delete(service);
        child.stderr?.on('data', chunk => startupErrors.set(service, clean((startupErrors.get(service) || '') + chunk.toString()).slice(-4000)));
        children.set(service, child);
        child.once('error', error => { startupErrors.set(service, clean(error.message)); if (children.get(service) === child) children.delete(service); });
        child.once('exit', () => { if (children.get(service) === child) children.delete(service); schemas.delete(`${service}:${entry.port}`); });
      }
      const deadline = Date.now() + startupTimeoutMs;
      do {
        if (stopping || !children.has(service)) throw fault('NOCA_START_FAILED', 'NOCA controller exited before becoming ready.' + (startupErrors.get(service) ? ` ${startupErrors.get(service)}` : ''));
        await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
        state = await probe(context, service);
        if (state.ready) return state;
        if (state.code === 'NOCA_AUTH_FAILED' || /CERT|TLS|SSL/.test(state.code || '')) throw fault(state.code, state.error);
      } while (Date.now() < deadline);
      throw fault('NOCA_START_TIMEOUT', 'NOCA did not become ready before the startup deadline.' + (startupErrors.get(service) ? ` ${startupErrors.get(service)}` : ''));
    })();
    starts.set(service, task);
    try { return await task; } finally { starts.delete(service); }
  }
  async function start({service} = {}) {
    try {
      if (service !== undefined) checkService(service);
      const context = await configuration();
      const outcomes = await Promise.all((service ? [service] : SERVICES).map(async name => { try { return [name, await startOne(context, name)]; } catch (error) { return [name, failure(error)]; } }));
      return {success: outcomes.every(([, state]) => state.ready), services: Object.fromEntries(outcomes)};
    } catch (error) { return failure(error); }
  }
  async function stop({force = false} = {}) {
    if (busy() && !force) return failure(fault('NOCA_BUSY', 'NOCA has active requests or unfinished terminal operations. Wait for completion before stopping.'));
    stopping = true;
    const stopped = [];
    try {
      for (const [service, child] of children) {
        if (platform === 'win32' && child.pid) {
          await new Promise((resolve, reject) => { const killer = spawnProcess('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore', shell: false}); killer.once('error', reject); killer.once('exit', code => code === 0 || !children.has(service) ? resolve() : reject(fault('NOCA_STOP_FAILED', 'Could not stop the managed NOCA process tree.'))); });
        } else if (!child.kill()) throw fault('NOCA_STOP_FAILED', 'Could not stop the managed NOCA process.');
        children.delete(service); stopped.push(service);
      }
      schemas.clear();
      if (stopped.includes('browser')) browserOwners.clear();
      if (stopped.includes('computer')) stateOwners.clear();
      if (stopped.includes('terminal')) { terminalOwner = null; pendingOperations.clear(); }
      return {success: true, stopped, note: 'Only controllers started by this Vanta process were stopped.'};
    } catch (error) { return {...failure(error), stopped}; } finally { stopping = false; }
  }
  async function ensure(context, service) { const state = await startOne(context, service); if (!state.ready) throw fault('NOCA_NOT_READY', 'NOCA is not ready.'); }
  async function schema({service, path: route} = {}) {
    try {
      checkService(service); if (route !== undefined) parseRoute(route);
      const context = await configuration(); await ensure(context, service);
      const document = await loadSchema(context, service);
      let paths = Object.fromEntries(Object.entries(document.paths).filter(([key]) => !internal(key)));
      if (route !== undefined) { const pathname = route.split('?')[0]; if (!paths[pathname]) throw fault('NOCA_UNKNOWN_OPERATION', 'The requested path is not in the controller schema.'); paths = {[pathname]: paths[pathname]}; }
      return {success: true, service, schema: sanitize(selectedSchema(document, paths, route === undefined), secrets, true), ...(route === undefined ? {next: 'Request noca_schema with an exact path to see its request and response contracts.'} : {}), policy: {readOnly: 'Only explicitly recognized GET observations are permitted.', computerActionsRequireVision: true, terminalMutationsRequireRun: true, retries: 'Mutating requests are never replayed automatically.'}};
    } catch (error) { return failure(error); }
  }
  async function request({service, method = 'GET', path: route, body} = {}, {signal, runEnabled = false, readOnly = false, visionCapable = false, sessionId = 'local'} = {}) {
    let mutating = false, dispatched = false, ownsTerminalLock = false;
    activeRequests++;
    try {
      checkService(service);
      if (typeof method !== 'string' || !METHODS.has(method.toLowerCase())) throw fault('NOCA_INVALID_METHOD', 'Unsupported NOCA HTTP method.');
      method = method.toLowerCase();
      const {pathname, query} = parseRoute(route);
      mutating = !observation(service, method, pathname);
      if (readOnly && (method !== 'get' || mutating)) throw fault('NOCA_READ_ONLY', 'This NOCA operation is not permitted in read-only mode.');
      if (service === 'terminal' && mutating && !runEnabled) throw fault('NOCA_RUN_DISABLED', 'Enable Run before terminal commands or file mutations.');
      if (service === 'computer' && mutating && !visionCapable) throw fault('NOCA_VISION_REQUIRED', 'Computer actions require a model that can inspect screenshots.');
      if (service === 'browser' && body?.browser_args?.length) throw fault('NOCA_BROWSER_ARGS_FORBIDDEN', 'Browser launch arguments are managed by the local NOCA configuration.');
      const owner = String(sessionId || 'local');
      if (service === 'browser') {
        const browserId = body?.session_id || query.get('session_id') || (pathname.startsWith('/interaction/clipboard/') ? pathname.split('/').at(-1) : null);
        if (browserId && browserOwners.get(String(browserId)) !== owner) throw fault('NOCA_SESSION_CONFLICT', 'This browser session does not belong to the active Vanta session.');
      }
      const visitStates = (value, callback) => {
        if (Array.isArray(value)) value.forEach(item => visitStates(item, callback));
        else if (object(value)) for (const [key, item] of Object.entries(value)) {
          if (/(?:^|_)state_id$/.test(key) && typeof item === 'string') callback(item);
          else visitStates(item, callback);
        }
      };
      if (service === 'computer') {
        visitStates(body, id => { if (stateOwners.get(id) !== owner) throw fault('NOCA_SESSION_CONFLICT', 'Observe fresh computer state in this Vanta session before using that state ID.'); });
        for (const [key, value] of query) if (/(?:^|_)state_id$/.test(key) && stateOwners.get(value) !== owner) throw fault('NOCA_SESSION_CONFLICT', 'This computer state ID belongs to another session or has not been observed.');
      }
      if (service === 'terminal' && terminalOwner !== null && terminalOwner !== owner) throw fault('NOCA_SESSION_CONFLICT', 'The persistent NOCA terminal belongs to another Vanta session. Restart the managed controllers before transferring terminal ownership.');
      if (method === 'get' && body !== undefined) throw fault('NOCA_INVALID_ARGUMENT', 'GET operations do not accept a request body.');
      const context = await configuration(); await ensure(context, service);
      const document = await loadSchema(context, service, signal);
      const {entry, operation, values} = operationFor(document, pathname, method);
      const parameters = [...(entry.parameters || []), ...(operation.parameters || [])].map(item => resolveRef(item, document));
      for (const parameter of parameters) {
        const raw = parameter.in === 'path' ? values[parameter.name] : parameter.in === 'query' ? query.get(parameter.name) : null;
        if (raw === null || raw === undefined) { if (parameter.required) throw fault('NOCA_INVALID_ARGUMENT', `Required ${parameter.in} parameter ${parameter.name} is missing.`); continue; }
        const type = scalarType(parameter.schema, document);
        let value = raw;
        if (type === 'integer' || type === 'number') value = raw.trim() ? Number(raw) : raw;
        else if (type === 'boolean') value = raw === 'true' ? true : raw === 'false' ? false : raw;
        validate(value, parameter.schema, document, parameter.name);
      }
      for (const key of query.keys()) if (!parameters.some(parameter => parameter.in === 'query' && parameter.name === key)) throw fault('NOCA_INVALID_ARGUMENT', `Unknown query parameter ${key}.`);
      const requestBody = resolveRef(operation.requestBody, document);
      if (requestBody?.required && body === undefined) throw fault('NOCA_INVALID_ARGUMENT', 'The documented request body is required.');
      if (body !== undefined) {
        if (!requestBody?.content?.['application/json']) throw fault('NOCA_INVALID_ARGUMENT', 'This operation does not accept a JSON body.');
        validate(body, requestBody.content['application/json'].schema, document);
      }
      if (signal?.aborted) throw fault('ABORT_ERR', 'NOCA request cancelled.', {sent: false});
      if (service === 'terminal') {
        if (terminalBusy) throw fault('NOCA_BUSY', 'Another NOCA terminal request is in progress.');
        if (pendingOperations.size && mutating && !/^\/operation\/[^/]+$/.test(pathname)) throw fault('NOCA_BUSY', 'A NOCA terminal operation is still pending. Observe its completion before submitting another command.');
        if (terminalOwner !== null && terminalOwner !== owner) throw fault('NOCA_SESSION_CONFLICT', 'The persistent NOCA terminal belongs to another Vanta session.');
        terminalBusy = true; ownsTerminalLock = true; terminalOwner = owner;
      }
      dispatched = true;
      const response = await wire(context, service, method, route, body, signal);
      const result = resultState(response.data);
      const httpSuccess = response.status >= 200 && response.status < 300;
      const images = imageFields(service, pathname, response.data, response.headers);
      if (service === 'computer') visitStates(response.data, id => { stateOwners.set(id, owner); });
      if (service === 'browser' && pathname === '/session/initiate' && response.data?.session_id && httpSuccess) browserOwners.set(String(response.data.session_id), owner);
      const asynchronous = service === 'terminal' && ['pending', 'running'].includes(response.data?.status);
      if (service === 'terminal' && response.data?.operation_id && asynchronous) pendingOperations.set(String(response.data.operation_id), owner);
      if (service === 'terminal' && method === 'get' && /^\/operation\/[^/]+$/.test(pathname) && ['completed', 'failed'].includes(response.data?.status)) pendingOperations.delete(pathname.split('/').at(-1));
      const cancellation = service === 'terminal' && method === 'delete' && /^\/operation\/[^/]+$/.test(pathname);
      if (cancellation) { result.uncertain = true; pendingOperations.set(pathname.split('/').at(-1), owner); }
      if (service === 'terminal' && response.data?.status === 'cancelled') result.uncertain = true;
      const retained = Buffer.isBuffer(response.data) ? {mediaType: images.imageMimeType, bytes: response.data.length} : clean(response.data);
      if (service === 'browser' && pathname === '/state/get_current_state' && typeof retained?.screenshot === 'string') retained.screenshot = images.imageBase64 ? '[image attached]' : '[unrecognized image omitted]';
      if (service === 'computer') stripInlineImages(retained);
      const success = httpSuccess && result.success, uncertain = result.uncertain || mutating && response.status >= 500;
      const status = uncertain ? 'uncertain' : !success ? 'failed' : asynchronous ? response.data.status : mutating ? 'completed' : 'observed';
      return {success: httpSuccess && result.success, service, method: method.toUpperCase(), path: route, httpStatus: response.status,
        status, message: uncertain ? 'NOCA outcome is uncertain; inspect fresh state before continuing.' : asynchronous ? `NOCA operation ${response.data.status}; poll its operation ID for completion.` : !success ? 'NOCA operation failed.' : mutating ? 'NOCA operation returned; inspect its response and any verification evidence.' : 'NOCA observation received.',
        completed: httpSuccess && result.success && !asynchronous && !cancellation && !uncertain,
        uncertain: result.uncertain || mutating && response.status >= 500,
        ...(httpSuccess && result.success ? {} : {code: 'NOCA_OPERATION_FAILED', error: 'NOCA reported an unsuccessful operation. Inspect the retained response before deciding what to do next.'}),
        response: retained, ...images,
        ...(mutating && (result.uncertain || response.status >= 500) ? {recovery: 'Observe fresh state before taking further action. Do not replay this request automatically.'} : {})};
    } catch (error) {
      const uncertain = mutating && dispatched && error.sent !== false && !['NOCA_AUTH_FAILED', 'NOCA_REDIRECT'].includes(error.code);
      return {...failure(error), status: error.uncertain || uncertain ? 'uncertain' : 'failed', uncertain: Boolean(error.uncertain || uncertain), ...(uncertain ? {recovery: 'The action may have reached NOCA. Observe fresh state; do not automatically replay it. Cancellation does not prove that a native command stopped.'} : {})};
    } finally { activeRequests--; if (ownsTerminalLock) terminalBusy = false; }
  }
  return {status, schema, request, start, stop, busy};
}
