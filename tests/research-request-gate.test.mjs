import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ResearchRequestGate} from '../tools/research-request-gate.mjs';

const URL_A = 'https://example.org/page';
const URL_B = 'https://other.example/page';
const START = Date.UTC(2026, 11, 13, 12);

function fixture(options = {}) {
  let time = START;
  return {
    gate: new ResearchRequestGate({now: () => time, ...options}),
    setTime: value => { time = value; },
  };
}

function blocked(gate, url, expected = {}) {
  let actual;
  assert.throws(() => gate.acquire(url), error => {
    actual = error;
    assert.ok(error instanceof Error);
    assert.equal(error.success, false);
    for (const [key, value] of Object.entries(expected)) assert.equal(error[key], value, key);
    assert.ok(Object.hasOwn(error, 'code'));
    assert.ok(Object.hasOwn(error, 'status'));
    assert.ok(Object.hasOwn(error, 'retryAt'));
    assert.ok(Object.hasOwn(error, 'recoverable'));
    return true;
  });
  return actual;
}

test('one active host lease blocks parallel calls before their request can start', async () => {
  const {gate, setTime} = fixture();
  let startedRequests = 0;
  const attempts = await Promise.allSettled(Array.from({length: 20}, async () => {
    const lease = gate.acquire(URL_A);
    startedRequests++;
    return lease;
  }));
  assert.equal(startedRequests, 1);
  assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1);
  for (const attempt of attempts.filter(attempt => attempt.status === 'rejected')) {
    assert.equal(attempt.reason.code, 'RESEARCH_REQUEST_IN_FLIGHT');
    assert.equal(attempt.reason.status, 'rate_limited');
    assert.equal(attempt.reason.retryAt, null);
    assert.equal(attempt.reason.recoverable, true);
    assert.equal(attempt.reason.success, false);
  }
  setTime(START + 120_000);
  blocked(gate, URL_A, {code: 'RESEARCH_REQUEST_IN_FLIGHT', retryAt: null});
  attempts.find(attempt => attempt.status === 'fulfilled').value.finish({httpStatus: 200});
  gate.acquire(URL_A).finish({httpStatus: 200});
});

test('case, terminal dots, protocols, paths, query strings, and ports share one hostname gate', () => {
  const {gate, setTime} = fixture();
  const first = gate.acquire('https://EXAMPLE.ORG.:443/first');
  for (const url of ['http://example.org:8080/second', 'https://example.org/?q=1', new URL('http://Example.Org./third')]) {
    blocked(gate, url, {status: 'rate_limited', code: 'RESEARCH_REQUEST_IN_FLIGHT'});
  }
  first.finish({httpStatus: 200});
  blocked(gate, 'http://example.org/', {code: 'RESEARCH_RATE_LIMITED', retryAt: START + 60_000});
  setTime(START + 60_000);
  gate.acquire('http://EXAMPLE.ORG.:80/').finish({httpStatus: 200});
});

test('different hosts remain independent while another request is pending or cooling down', () => {
  const {gate} = fixture();
  const first = gate.acquire(URL_A);
  gate.acquire(URL_B).finish({httpStatus: 200});
  first.finish({httpStatus: 429, retryAfter: '120'});
  gate.acquire('https://third.example/').finish({httpStatus: 200});
  blocked(gate, URL_A, {retryAt: START + 120_000});
  blocked(gate, URL_B, {retryAt: START + 60_000});
});

test('success maintains the interval between starts and repeated rejected attempts do not extend it', () => {
  const {gate, setTime} = fixture();
  const lease = gate.acquire(URL_A);
  setTime(START + 20_000);
  assert.deepEqual(lease.finish({httpStatus: 200}), {status: 'completed', retryAt: START + 60_000, recoverable: true, success: true});
  for (const delta of [20_000, 30_000, 59_999]) {
    setTime(START + delta);
    blocked(gate, URL_A, {code: 'RESEARCH_RATE_LIMITED', status: 'rate_limited', retryAt: START + 60_000, recoverable: true});
  }
  setTime(START + 60_000);
  gate.acquire(URL_A).finish();
});

test('a configurable successful interval does not weaken the 60-second failure minimum', () => {
  const {gate, setTime} = fixture({minIntervalMs: 1_000});
  gate.acquire(URL_A).finish();
  blocked(gate, URL_A, {retryAt: START + 1_000});
  setTime(START + 1_000);
  const result = gate.acquire(URL_A).finish({httpStatus: 429, retryAfter: '0'});
  assert.equal(result.retryAt, START + 61_000);
  blocked(gate, URL_A, {retryAt: START + 61_000});
});

for (const httpStatus of [429, 503]) {
  test(`${httpStatus} respects delta-seconds Retry-After from completion and permits only a later explicit attempt`, () => {
    const {gate, setTime} = fixture();
    const lease = gate.acquire(URL_A);
    setTime(START + 5_000);
    const result = lease.finish({httpStatus, retryAfter: ' 00120 '});
    assert.deepEqual(result, {status: 'rate_limited', retryAt: START + 125_000, recoverable: true, success: false});
    setTime(START + 124_999);
    blocked(gate, URL_A, {retryAt: START + 125_000});
    setTime(START + 125_000);
    gate.acquire(URL_A).finish({httpStatus: 200});
  });

  test(`${httpStatus} accepts HTTP-date forms and applies the minimum to past dates and short waits`, () => {
    for (const retryAfter of ['Sun, 13 Dec 2026 12:02:00 GMT', 'Sunday, 13-Dec-26 12:02:00 GMT', 'Sun Dec 13 12:02:00 2026']) {
      const {gate} = fixture();
      assert.equal(gate.acquire(URL_A).finish({httpStatus, retryAfter}).retryAt, START + 120_000);
    }
    for (const retryAfter of ['Sun, 13 Dec 2026 11:00:00 GMT', 'Sun, 13 Dec 2026 12:00:30 GMT', '0', '1', '59']) {
      const {gate} = fixture();
      assert.equal(gate.acquire(URL_A).finish({httpStatus, retryAfter}).retryAt, START + 60_000);
    }
  });

  test(`${httpStatus} falls back honestly for absent, malformed, impossible, or overflowing Retry-After`, () => {
    for (const retryAfter of [undefined, null, 120, '', 'soon', '-1', '+120', '1.5', '1e3', '0x10', '120, 240', '12/13/2026', 'Sun, 31 Feb 2027 12:00:00 GMT', 'Mon, 13 Dec 2026 12:02:00 GMT', 'Sun, 13 Dec 2026 25:02:00 GMT', 'Sun, 13 Dec 2026 12:02:00 UTC', '120\r\n', '9'.repeat(600), String(Number.MAX_SAFE_INTEGER), String(Math.floor(Number.MAX_SAFE_INTEGER / 1000))]) {
      const {gate} = fixture();
      const result = gate.acquire(URL_A).finish({httpStatus, retryAfter});
      assert.equal(result.success, false);
      assert.equal(result.retryAt, START + 60_000, String(retryAfter));
      blocked(gate, URL_A, {retryAt: START + 60_000});
    }
  });
}

test('network and other HTTP errors back off at least 60 seconds without claiming success', () => {
  for (const completion of [{error: new Error('connection failed')}, {httpStatus: 500}, {httpStatus: 404}]) {
    const {gate, setTime} = fixture();
    const lease = gate.acquire(URL_A);
    setTime(START + 10_000);
    const result = lease.finish(completion);
    assert.deepEqual(result, {status: 'error', retryAt: START + 70_000, recoverable: true, success: false});
    blocked(gate, URL_A, {retryAt: START + 70_000});
  }
  const {gate} = fixture({minIntervalMs: 120_000});
  assert.equal(gate.acquire(URL_A).finish({error: new Error('failed')}).retryAt, START + 120_000);
});

for (const httpStatus of [401, 403]) test(`${httpStatus} pauses only that host for the app session, without a reset or bypass`, () => {
  const {gate, setTime} = fixture();
  const lease = gate.acquire(URL_A);
  assert.deepEqual(lease.finish({httpStatus, retryAfter: '1'}), {status: 'access_denied', retryAt: null, recoverable: false, success: false});
  lease.finish({httpStatus: 200});
  setTime(START + 100 * 365 * 24 * 60 * 60 * 1000);
  blocked(gate, 'http://EXAMPLE.ORG./other', {code: 'RESEARCH_ACCESS_DENIED', status: 'access_denied', retryAt: null, recoverable: false});
  gate.acquire(URL_B).finish({httpStatus: 200});
  assert.deepEqual(Object.getOwnPropertyNames(ResearchRequestGate.prototype).sort(), ['acquire', 'constructor']);
  // A fresh instance models an app restart: this is deliberately not persistent.
  fixture().gate.acquire(URL_A).finish({httpStatus: 200});
});

test('finish is idempotent and an old lease cannot release or change a newer active lease', () => {
  const {gate, setTime} = fixture();
  const old = gate.acquire(URL_A);
  const firstResult = old.finish({httpStatus: 200});
  assert.equal(Object.isFrozen(old), true);
  assert.equal(Object.isFrozen(firstResult), true);
  assert.strictEqual(old.finish({httpStatus: 429, retryAfter: '900'}), firstResult);
  setTime(START + 60_000);
  const current = gate.acquire(URL_A);
  assert.strictEqual(old.finish({httpStatus: 403}), firstResult);
  blocked(gate, URL_A, {code: 'RESEARCH_REQUEST_IN_FLIGHT'});
  current.finish({httpStatus: 200});
  blocked(gate, URL_A, {code: 'RESEARCH_RATE_LIMITED', retryAt: START + 120_000});
});

test('URL validation rejects non-HTTP targets and credentials without reserving a host', () => {
  const {gate} = fixture();
  for (const url of [null, undefined, {}, '/relative', 'not a url', 'file:///etc/passwd', 'ftp://example.org/', 'data:text/plain,hello', 'https://user@example.org/', 'https://:secret@example.org/', 'https://user:secret@example.org/', 'http://./']) {
    blocked(gate, url, {code: 'RESEARCH_INVALID_URL', status: 'invalid_url', retryAt: null, recoverable: false});
  }
  gate.acquire(URL_A).finish();
  // Destination/SSRF checks remain the browser worker's responsibility.
  gate.acquire('http://127.0.0.1/').finish();
});

test('invalid configuration and clocks never publish unsafe millisecond timestamps', () => {
  for (const minIntervalMs of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '60000']) {
    assert.throws(() => new ResearchRequestGate({minIntervalMs}), RangeError);
  }
  assert.throws(() => new ResearchRequestGate({now: 123}), TypeError);
  const {gate, setTime} = fixture();
  for (const time of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER - 1]) {
    setTime(time);
    assert.throws(() => gate.acquire(URL_A), RangeError);
  }
  setTime(START);
  gate.acquire(URL_A).finish();
});

test('overflow or a bad clock at error completion leaves the owning lease held until valid completion', () => {
  const {gate, setTime} = fixture();
  const lease = gate.acquire(URL_A);
  for (const time of [NaN, Number.MAX_SAFE_INTEGER - 1]) {
    setTime(time);
    assert.throws(() => lease.finish({error: new Error('failed')}), RangeError);
    blocked(gate, URL_A, {code: 'RESEARCH_REQUEST_IN_FLIGHT', retryAt: null});
  }
  setTime(START + 1_000);
  assert.equal(lease.finish({error: new Error('failed')}).retryAt, START + 61_000);
});

test('a backwards clock does not shorten the interval or failure cooldown', () => {
  const {gate, setTime} = fixture();
  const lease = gate.acquire(URL_A);
  setTime(START - 10_000);
  assert.equal(lease.finish({httpStatus: 503, retryAfter: '120'}).retryAt, START + 120_000);
  blocked(gate, URL_A, {retryAt: START + 120_000});
});

test('Retry-After outside the Date range cannot break the displayed error receipt',()=>{
  const gate=new ResearchRequestGate({now:()=>1000});
  const result=gate.acquire('https://example.org/').finish({httpStatus:429,retryAfter:'8900000000000'});
  assert.equal(result.status,'rate_limited');assert.equal(result.retryAt,61000);
  assert.equal(new Date(result.retryAt).toISOString(),'1970-01-01T00:01:01.000Z');
});

test('cooldown receipts distinguish local spacing, actual HTTP backoff, and unknown capture failure',()=>{
  for(const [completion,source,status] of [[{httpStatus:200},'local_interval',200],[{httpStatus:429,retryAfter:'120'},'http_retry_after',429],[{httpStatus:503,retryAfter:'invalid'},'http_backoff',503],[{error:true},'capture_backoff',null],[{httpStatus:200,error:true},'capture_backoff',200]]){
    const {gate,setTime}=fixture(),lease=gate.acquire(URL_A);
    assert.deepEqual(lease.details(),{rateLimitSource:'in_flight',lastHttpStatus:null,waitMs:null,automaticRetryScheduled:false});
    lease.finish(completion);setTime(START+1000);
    const error=blocked(gate,URL_A,{rateLimitSource:source,lastHttpStatus:status,automaticRetryScheduled:false});
    assert.equal(error.waitMs,error.retryAt-(START+1000));
    assert.deepEqual(lease.details(),{rateLimitSource:source,lastHttpStatus:status,waitMs:error.waitMs,automaticRetryScheduled:false});
  }
});

test('a short Retry-After reports the actual fallback minimum without extending blocked attempts',()=>{
  const {gate,setTime}=fixture();gate.acquire(URL_A).finish({httpStatus:429,retryAfter:'1'});
  setTime(START+2000);blocked(gate,URL_A,{rateLimitSource:'http_backoff',lastHttpStatus:429,waitMs:58000,retryAt:START+60000});
  setTime(START+3000);blocked(gate,URL_A,{waitMs:57000,retryAt:START+60000});
});

test('access-challenge policy status does not invent an HTTP 403 response',()=>{
  const {gate}=fixture();const lease=gate.acquire(URL_A);
  lease.finish({httpStatus:403,observedHttpStatus:200,error:true});
  blocked(gate,URL_A,{status:'access_denied',lastHttpStatus:200,retryAt:null,waitMs:null});
  assert.equal(lease.details().lastHttpStatus,200);
});

test('old receipt details remain tied to their own completed request',()=>{
  const {gate,setTime}=fixture(),old=gate.acquire(URL_A);old.finish({httpStatus:200});
  setTime(START+60000);gate.acquire(URL_A).finish({httpStatus:429,retryAfter:'120'});
  assert.deepEqual(old.details(),{rateLimitSource:'local_interval',lastHttpStatus:200,waitMs:0,automaticRetryScheduled:false});
  blocked(gate,URL_A,{rateLimitSource:'http_retry_after',lastHttpStatus:429,waitMs:120000});
});
