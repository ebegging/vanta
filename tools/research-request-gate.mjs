const MIN_FAILURE_INTERVAL_MS = 60_000;
const MAX_TIME = 8_640_000_000_000_000; // Date range as well as safe integer arithmetic.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function failure(code, message, status, retryAt, recoverable) {
  return Object.assign(new Error(message), {code, status, retryAt, recoverable, success: false});
}

function waitReceipt(state, time) {
  return {rateLimitSource:state.active?'in_flight':state.rateLimitSource||'unknown',lastHttpStatus:state.lastHttpStatus??null,
    waitMs:state.active||state.denied||time===null?null:Math.max(0,state.nextAllowedAt-time),
    automaticRetryScheduled:false};
}

function hostname(value) {
  let url;
  try {
    if (typeof value !== 'string' && !(value instanceof URL)) throw new TypeError();
    url = new URL(value);
  } catch {
    throw failure('RESEARCH_INVALID_URL', 'Research requires an absolute HTTP or HTTPS URL without credentials.', 'invalid_url', null, false);
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !host) {
    throw failure('RESEARCH_INVALID_URL', 'Research requires an absolute HTTP or HTTPS URL without credentials.', 'invalid_url', null, false);
  }
  return host;
}

function addTime(time, duration) {
  if (duration > MAX_TIME - time) throw new RangeError('Research cooldown exceeds the safe millisecond timestamp range.');
  return time + duration;
}

// HTTP dates have three wire formats. Restrict parsing to those formats rather
// than accepting Date.parse's implementation-dependent non-HTTP date strings.
function httpDate(value, now) {
  let match, weekday, day, month, year, hour, minute, second;
  if ((match = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value))) {
    [, weekday, day, month, year, hour, minute, second] = match;
  } else if ((match = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value))) {
    [, weekday, day, month, year, hour, minute, second] = match;
    weekday = WEEKDAYS[LONG_WEEKDAYS.indexOf(weekday)];
    const currentYear = new Date(now).getUTCFullYear();
    if (!Number.isFinite(currentYear)) return null;
    year = Math.floor((currentYear + 50) / 100) * 100 + Number(year);
    if (year > currentYear + 50) year -= 100;
  } else if ((match = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(value))) {
    [, weekday, month, day, hour, minute, second, year] = match;
  } else {
    return null;
  }
  [day, year, hour, minute, second] = [day, year, hour, minute, second].map(Number);
  month = MONTHS.indexOf(month);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, 0);
  const timestamp = date.getTime();
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second || WEEKDAYS[date.getUTCDay()] !== weekday) return null;
  return timestamp;
}

function retryAfterDeadline(value, now) {
  if (typeof value !== 'string' || value.length > 512 || /[\r\n]/.test(value)) return null;
  const header = value.trim();
  if (/^\d+$/.test(header)) {
    const seconds = Number(header);
    if (!Number.isSafeInteger(seconds) || seconds > Math.floor((MAX_TIME - now) / 1000)) return null;
    return now + seconds * 1000;
  }
  return httpDate(header, now);
}

/**
 * A single-process, memory-only host gate. Restarting the app resets cooldowns
 * and access-denied pauses; nothing here persists or schedules automatic retries.
 * Keep one instance for the app lifetime and acquire immediately before starting
 * one request. Always finish that lease with the response or the request error.
 *
 * Successful starts are separated by minIntervalMs. HTTP 429/503 responses and
 * errors add at least 60 seconds from completion; valid Retry-After headers can
 * extend that wait. HTTP 401/403 pause the host for this instance's lifetime.
 * HTTP and HTTPS, ports, hostname case, and terminal dots share a host entry.
 *
 * This performs only URL syntax/protocol/credential checks. The browser worker's
 * existing SSRF, DNS, redirect, and destination checks must still run.
 */
export class ResearchRequestGate {
  #now;
  #minIntervalMs;
  #hosts = new Map();

  constructor({now = Date.now, minIntervalMs = MIN_FAILURE_INTERVAL_MS} = {}) {
    if (typeof now !== 'function') throw new TypeError('Research gate now must be a clock function.');
    if (!Number.isSafeInteger(minIntervalMs) || minIntervalMs < 0 || minIntervalMs > MAX_TIME) throw new RangeError('Research gate minIntervalMs must be a nonnegative safe integer within the Date range.');
    this.#now = now;
    this.#minIntervalMs = minIntervalMs;
  }

  #time() {
    const time = this.#now();
    if (!Number.isSafeInteger(time) || time < 0 || time > MAX_TIME) throw new RangeError('Research gate clock must return a nonnegative safe integer millisecond timestamp within the Date range.');
    return time;
  }

  acquire(url) {
    const host = hostname(url);
    const state = this.#hosts.get(host) || {nextAllowedAt: 0, active: null, denied: false};
    if (state.denied) throw Object.assign(failure('RESEARCH_ACCESS_DENIED', 'Research access was denied for this host; it is paused for this app session.', 'access_denied', null, false),waitReceipt(state,null));
    // A pending request has no known completion time, so do not advertise a
    // fabricated timestamp at which another request would be safe to start.
    if (state.active) throw Object.assign(failure('RESEARCH_REQUEST_IN_FLIGHT', 'A research request is already in progress for this host.', 'rate_limited', null, true),waitReceipt(state,null));
    const startedAt = this.#time();
    if (startedAt < state.nextAllowedAt) throw Object.assign(failure('RESEARCH_RATE_LIMITED', 'Research is cooling down for this host.', 'rate_limited', state.nextAllowedAt, true),waitReceipt(state,startedAt));
    const nextAllowedAt = addTime(startedAt, this.#minIntervalMs);
    const token = Symbol('research-request');
    state.nextAllowedAt = nextAllowedAt;
    state.active = token;
    state.lastHttpStatus=null;
    state.rateLimitSource='local_interval';
    this.#hosts.set(host, state);
    let finished = false, result, completedState;

    return Object.freeze({details:()=>waitReceipt(completedState||state,finished?this.#time():null),finish: ({httpStatus, observedHttpStatus=httpStatus, retryAfter, error} = {}) => {
      if (finished) return result;
      if (state.active !== token) throw new Error('Research lease no longer owns its host request.');
      const denied = httpStatus === 401 || httpStatus === 403;
      const limited = httpStatus === 429 || httpStatus === 503;
      const failed = error != null || (Number.isInteger(httpStatus) && httpStatus >= 400);
      let deadline = state.nextAllowedAt;
      const observedStatus=Number.isInteger(observedHttpStatus)&&observedHttpStatus>=100&&observedHttpStatus<=599?observedHttpStatus:null;
      let source=denied?'access_denied':limited?'http_backoff':failed?(observedStatus>=400?'http_backoff':'capture_backoff'):'local_interval';
      if (!denied && (limited || failed)) {
        const completedAt = Math.max(startedAt, this.#time());
        deadline = Math.max(deadline, addTime(completedAt, Math.max(MIN_FAILURE_INTERVAL_MS, this.#minIntervalMs)));
        if (limited) {
          const requestedDeadline=retryAfterDeadline(retryAfter,completedAt);
          if(requestedDeadline!==null&&requestedDeadline>=deadline)source='http_retry_after';
          deadline=Math.max(deadline,requestedDeadline??deadline);
        }
      }
      result = Object.freeze({
        status: denied ? 'access_denied' : limited ? 'rate_limited' : failed ? 'error' : 'completed',
        retryAt: denied ? null : deadline,
        recoverable: !denied,
        success: !denied && !limited && !failed,
      });
      // Finish only after every timestamp has been checked. An invalid injected
      // clock leaves the active lease held rather than releasing an unsafe gate.
      state.nextAllowedAt = deadline;
      state.denied = denied;
      state.active = null;
      state.rateLimitSource=source;
      state.lastHttpStatus=observedStatus;
      completedState={...state};
      finished = true;
      return result;
    }});
  }
}
