// Cooperative checkpoints retain the live call stack and completed receipts.
// An in-flight operation is never aborted or replayed by Pause.
const controls = new WeakMap();
export function bindRunControl(signal, control) { controls.set(signal, control); }
export function runControlFor(signal) { return signal && controls.get(signal); }
export async function runCheckpoint(signal) {
  signal?.throwIfAborted();
  await runControlFor(signal)?.checkpoint(signal);
  signal?.throwIfAborted();
}
export function createRunControl() {
  let state = 'running', revision = 0, stopCause = null, outcome = null;
  const listeners = new Set(), waiters = new Set();
  const messages = {
    running: 'Running',
    pause_requested: 'Pausing after the current operation finishes. Completed work will be retained.',
    paused: 'Paused. Resume continues from the same point; Cancel ends this run.',
    finished: 'Run ended',
  };
  let changedAt = new Date().toISOString();
  const snapshot = () => ({ state, message: state==='finished'&&outcome?.title?outcome.title:messages[state], changedAt, revision, ...(stopCause?{stopCause}:{}), ...(outcome?{outcome}:{} ) });
  const change = (next,force=false) => {
    if (state === next&&!force) return;
    state = next; revision++; changedAt = new Date().toISOString();
    for (const listener of listeners) listener(snapshot());
  };
  const wake = () => { for (const waiter of [...waiters]) waiter(); };
  return {
    snapshot,
    subscribe(listener) { listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); },
    pause({ idle = false } = {}) {
      if (state === 'finished') throw Object.assign(Error('This run has ended.'), { status: 409 });
      if (state === 'running' || idle && state === 'pause_requested') change(idle ? 'paused' : 'pause_requested');
      return snapshot();
    },
    resume() { if (state !== 'finished') { change('running'); wake(); } return snapshot(); },
    recordStopCause(cause) { if(!stopCause){stopCause={code:cause.code,source:cause.source||'unrecorded',at:new Date().toISOString()};change(state,true);}return stopCause; },
    finish(result) { if(result)outcome={status:result.status,title:result.title,reasonCode:result.reasonCode};change('finished',Boolean(result)); wake(); },
    async checkpoint(signal) {
      signal?.throwIfAborted();
      while (state === 'pause_requested' || state === 'paused') {
        change('paused');
        await new Promise((resolve, reject) => {
          const cleanup = () => { waiters.delete(ready); signal?.removeEventListener('abort', abort); };
          const ready = () => { cleanup(); resolve(); };
          const abort = () => { cleanup(); reject(signal.reason || new DOMException('Cancelled', 'AbortError')); };
          waiters.add(ready); signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) abort();
          else if (state !== 'paused') ready();
        });
        signal?.throwIfAborted();
      }
    },
  };
}
