// Cooperative checkpoints retain the live call stack and completed receipts.
// Mutating tools finish at a checkpoint. Model streams can be interrupted;
// resuming them retains received text without replaying completed tools.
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
    pause_requested: 'Pausing generation, or waiting for the current tool to finish. Completed work will be retained.',
    paused: 'Paused. Resume continues retained work; Cancel ends this run.',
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

function joinTurns(before,after={}) {
  let stats=after.stats||before.stats||null;
  if(before.stats&&after.stats){
    stats={...after.stats};
    for(const key of ['inputTokens','outputTokens','promptSeconds','generationSeconds','totalSeconds'])stats[key]=(before.stats[key]||0)+(after.stats[key]||0);
    stats.tokensPerSecond=stats.generationSeconds?Math.round(stats.outputTokens/stats.generationSeconds*10)/10:0;
  }
  return {...after,content:(before.content||'')+(after.content||''),thinking:(before.thinking||'')+(after.thinking||''),stats};
}

// Only wrap inference, never a tool operation. The attempt's abort signal is
// separate from Cancel so Pause closes the transport without ending the run.
export async function runPausableModel({request,signal,onPart,execute,onPause=()=>{},onResume=()=>{}}) {
  const control=runControlFor(signal);
  if(!control)return execute(request,signal,onPart);
  let retained={content:'',thinking:'',stats:null},next=request,resumed=false;
  for(;;){
    await runCheckpoint(signal);
    const attempt=new AbortController();bindRunControl(attempt.signal,control);
    const cancel=()=>attempt.abort(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted)cancel();
    let pauseRequested=false,received={content:'',thinking:''},result,error;
    const unsubscribe=control.subscribe(value=>{
      if(['pause_requested','paused'].includes(value.state)&&!attempt.signal.aborted){
        pauseRequested=true;
        attempt.abort(Object.assign(new Error('Model request interrupted for Pause.'),{code:'MODEL_PAUSED'}));
      }
    });
    const receive=part=>{
      if(attempt.signal.aborted)return;
      received.content+=part?.message?.content||'';received.thinking+=part?.message?.thinking||'';
      return onPart?.(part);
    };
    try{result=await execute(next,attempt.signal,receive);}catch(caught){error=caught;}
    finally{unsubscribe();signal.removeEventListener('abort',cancel);}
    if(signal.aborted){
      const cancelled=error||signal.reason||new DOMException('Cancelled','AbortError');
      cancelled.partialTurn=joinTurns(retained,result||error?.partialTurn||received);throw cancelled;
    }
    if(!error){
      // A response that finished at the pause boundary is kept, not requested twice.
      if(['pause_requested','paused'].includes(control.snapshot().state)){
        onPause();try{await runCheckpoint(signal);}catch(cancelled){cancelled.partialTurn=joinTurns(retained,result);throw cancelled;}onResume();
      }
      return joinTurns(retained,result);
    }
    if(!pauseRequested){if(resumed)error.partialTurn=joinTurns(retained,error.partialTurn||received);throw error;}
    retained=joinTurns(retained,error.partialTurn||received);
    // Incomplete tool proposals were never executed and are deliberately omitted.
    delete retained.toolCalls;delete retained.provisionalToolCalls;
    onPause();
    try{await runCheckpoint(signal);}catch(cancelled){cancelled.partialTurn=retained;throw cancelled;}
    onResume();resumed=true;
    next={...request,messages:[...request.messages,...(retained.content?[{role:'assistant',content:retained.content}]:[]),{role:'system',content:'The user paused and resumed this model request. Continue the same task from the retained answer above without repeating it. Preserve the original requirements and recorded tool receipts. No completed action should be replayed. Any incomplete tool proposal was discarded and never executed; issue a fresh complete call only if still needed. If no answer was produced before Pause, complete the requested answer or next tool action from the existing evidence.'}]};
  }
}
