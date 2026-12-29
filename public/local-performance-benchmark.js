(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('performance-benchmark-panel'), view = $('teams-view');
  if (!panel || !view) return;
  const controls = {
    start: $('performance-benchmark-start'), refresh: $('performance-benchmark-refresh'), stop: $('performance-benchmark-stop'),
    context: $('performance-benchmark-context'), repetitions: $('performance-benchmark-repetitions'),
    model: $('performance-benchmark-model'), status: $('performance-benchmark-status'), error: $('performance-benchmark-error'), results: $('performance-benchmark-results')
  };
  const endpoint = '/api/performance-benchmarks';
  const activeStatuses = new Set(['validating', 'running', 'stopping']);
  const state = {runs: [], tuning: null, notice: '', active: null, pending: false, request: null, pollController: null, timer: null, visible: false, loaded: false, signature: null};
  const metricLabels = [
    ['wallMs', 'Wall time', duration], ['firstOutputMs', 'Time to first output', duration], ['firstAnswerMs', 'Time to first answer', duration],
    ['loadMs', 'Model load', duration], ['promptEvalMs', 'Prompt evaluation', duration], ['evalMs', 'Token generation', duration],
    ['promptTokens', 'Prompt tokens', count], ['outputTokens', 'Output tokens', count], ['tokensPerSecond', 'Generated tokens / second', decimal]
  ];
  function known(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }
  function decimal(value) { return known(value) ? value.toLocaleString(undefined, {maximumFractionDigits: 2}) : 'n/a'; }
  function count(value) { return known(value) ? value.toLocaleString() : 'n/a'; }
  function duration(value) { return known(value) ? `${decimal(value / 1000)} s` : 'n/a'; }
  function bytes(value) { return known(value) ? `${decimal(value / 1073741824)} GiB` : 'n/a'; }
  function mb(value) { return known(value) ? `${decimal(value)} MiB` : 'n/a'; }
  function percent(value) { return known(value) ? `${decimal(value)}%` : 'n/a'; }
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = String(text);
    if (className) element.className = className;
    return element;
  }
  function line(label, text) {
    const element = node('div', null, 'team-detail-line');
    element.append(node('strong', label), node('span', text));
    return element;
  }
  function statusName(status) { return ({validating: 'Validating', running: 'Running', stopping: 'Stopping', completed: 'Completed', cancelled: 'Cancelled', failed: 'Failed', interrupted: 'Interrupted', passed: 'Passed', timed_out: 'Timed out'})[status] || status || 'Unknown'; }
  function currentLabel(current) { return current ? `${current.caseId || 'fixture'} · ${current.phase || 'phase unknown'} · repetition ${count(current.repetition)}` : ''; }
  function runCounts(run) {
    const summary = run.summary || {};
    return `${count(summary.completedTrials)}/${count(run.plannedTrials)} completed · ${count(summary.passedTrials)} passed · ${count(summary.failedTrials)} failed`;
  }
  function isWinningRun(run) {
    const summary = run?.summary || {};
    return run?.status === 'completed' && Number.isInteger(run.plannedTrials) && run.plannedTrials > 0 && summary.completedTrials === run.plannedTrials && summary.passedTrials === run.plannedTrials && summary.failedTrials === 0 && Boolean(run.model) && Boolean(run.modelDigest);
  }
  function fastestWinningByModel(runs) {
    const best = new Map();
    const counts = new Map();
    for (const run of runs) {
      if (!isWinningRun(run)) continue;
      counts.set(run.model, (counts.get(run.model) || 0) + 1);
      const warm = run.summary?.phases?.warm?.medians || {};
      const tps = known(warm.tokensPerSecond) ? warm.tokensPerSecond : -1;
      const wall = known(warm.wallMs) ? warm.wallMs : Infinity;
      const current = best.get(run.model);
      if (!current || tps > current.tps || (tps === current.tps && wall < current.wall)) best.set(run.model, {id: run.id, tps, wall});
    }
    const winners = new Set();
    for (const [model, entry] of best) if ((counts.get(model) || 0) > 1) winners.add(entry.id);
    return winners;
  }
  function isSavedTuning(run) {
    const saved = state.tuning?.hardwareMatched ? state.tuning?.models?.[run.model] : null;
    return Boolean(saved && saved.benchmarkId === run.id && (!saved.modelDigest || saved.modelDigest === run.modelDigest));
  }
  function selectedModel() { return $('composer-model')?.value || ''; }
  function modelIssue(model) {
    if (!model) return 'Select a local Ollama model.';
    if (typeof window.VantaModels?.isCloud !== 'function') return 'Model information is loading. Try again when it is ready.';
    if (window.VantaModels.isCloud(model)) return 'Choose a local Ollama model; cloud models cannot be benchmarked here.';
    if (window.VantaModels?.isStrata?.(model) || /^(?:lmstudio|basalt)::/i.test(model)) return 'This benchmark requires a local Ollama model.';
    return '';
  }
  function activeRun() { return state.runs.find(run => run.id === state.active && activeStatuses.has(run.status)) || state.runs.find(run => activeStatuses.has(run.status)); }
  function syncControls() {
    const model = selectedModel(), issue = modelIssue(model), active = activeRun();
    controls.model.textContent = issue || `Selected model: ${window.VantaModels?.label?.(model) || model} · local Ollama only`;
    controls.start.disabled = state.pending || Boolean(state.request) || Boolean(active) || Boolean(issue);
    controls.context.disabled = controls.repetitions.disabled = state.pending || Boolean(active);
    controls.refresh.disabled = Boolean(state.request) || state.pending;
    controls.stop.hidden = !active;
    controls.stop.disabled = state.pending || active?.status === 'stopping';
    controls.stop.textContent = active?.status === 'stopping' ? 'Stopping inference…' : 'Cancel benchmark';
  }
  function showError(error) {
    if (error?.name === 'AbortError') return;
    controls.error.textContent = error?.message || String(error || '');
    controls.error.hidden = !controls.error.textContent;
  }
  async function request(path, method = 'GET', body, signal) {
    const response = await fetch(path, {method, signal, headers: {'Content-Type': 'application/json'}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Benchmark request failed (${response.status}).`);
    return payload;
  }
  function metrics(host, values) {
    const group = node('div', null, 'team-detail-metadata');
    for (const [key, label, format] of metricLabels) group.append(line(label, format(values?.[key])));
    host.append(group);
  }
  function download(run) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(run, null, 2) + '\n'], {type: 'application/json'}));
    const link = node('a');
    link.href = url;
    link.download = `vanta-benchmark-${String(run.id || 'report').replace(/[^a-z0-9-]/gi, '')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function render() {
    const active = activeRun(), latest = active || state.runs[0];
    const status = latest ? `${statusName(latest.status)} · ${runCounts(latest)}${latest.currentTrial ? ' · Current: ' + currentLabel(latest.currentTrial) : ''}${state.notice ? ' · ' + state.notice : ''}` : (state.notice || 'No benchmarks yet. Start a benchmark to measure the selected local model.');
    if (controls.status.textContent !== status) controls.status.textContent = status;
    syncControls();
    const signature = JSON.stringify({runs: state.runs, tuning: state.tuning, pending: state.pending, active: Boolean(active)});
    if (signature === state.signature) return;
    state.signature = signature;
    const fastestWinners = fastestWinningByModel(state.runs);
    const expanded = new Map([...controls.results.querySelectorAll('details[data-benchmark-key]')].map(element => [element.dataset.benchmarkKey, element.open]));
    function details(key, title, initiallyOpen = false) {
      const element = node('details');
      element.dataset.benchmarkKey = key;
      element.open = expanded.has(key) ? expanded.get(key) : initiallyOpen;
      element.append(node('summary', title));
      return element;
    }
    controls.results.replaceChildren();
    for (const run of state.runs) {
      const wrapper = node('div');
      if (run.error) wrapper.append(node('p', `${statusName(run.status)}: ${run.error}`, 'team-validation warn'));
      const winning = isWinningRun(run), savedTuning = winning && isSavedTuning(run), fastest = fastestWinners.has(run.id);
      const titleBadges = [fastest ? 'Fastest passing run' : '', savedTuning ? 'Saved tuning' : ''].filter(Boolean).join(' · ');
      const report = details(run.id, `${run.model || 'Unknown model'} · ${statusName(run.status)} · ${runCounts(run)}${titleBadges ? ' · ' + titleBadges : ''}`, run.id === active?.id);
      report.append(node('p', `Context: ${count(run.contextTokens)} tokens · ${count(run.repetitions)} repetitions per fixture and phase · Started: ${run.startedAt || 'n/a'}`));
      if (typeof run.scope === 'string') report.append(node('p', run.scope));
      if (run.currentTrial) report.append(node('p', `Current trial: ${currentLabel(run.currentTrial)}`));
      const actions = node('div', null, 'team-actions');
      const button = node('button', 'Download report JSON', 'team-action');
      button.type = 'button';
      button.addEventListener('click', () => download(run));
      actions.append(button);
      if (winning && Number.isInteger(run.settings?.options?.num_thread)) {
        const saveButton = node('button', savedTuning ? 'Saved to model tuning' : 'Save to model tuning', 'team-action');
        saveButton.type = 'button';
        saveButton.dataset.saveTuningId = run.id;
        saveButton.disabled = state.pending || Boolean(active);
        saveButton.addEventListener('click', () => mutate(async () => {
          const result = await request(`${endpoint}/${encodeURIComponent(run.id)}/save-tuning`, 'POST', {});
          if (result.tuning) state.tuning = result.tuning;
          state.notice = `Saved ${run.model} to data/model-tuning.json.`;
          return result;
        }));
        actions.append(saveButton);
      }
      if (winning && !Number.isInteger(run.settings?.options?.num_thread)) report.append(node('p', 'Rerun this benchmark to measure an explicit CPU thread setting before saving tuning.'));
      report.append(actions);
      const metadata = details(`${run.id}:metadata`, 'Runtime, hardware and benchmark settings');
      const environment = run.environment || {}, hardware = environment.hardware || {}, settings = run.settings || {};
      metadata.append(line('Runtime', [environment.runtime, environment.runtimeVersion].filter(Boolean).join(' ') || 'n/a'), line('Model digest', run.modelDigest || 'n/a'), line('CPU', hardware.cpu || 'n/a'), line('Logical CPU threads', count(hardware.logicalCpuThreads)), line('GPU', hardware.gpu || 'n/a'), line('System RAM capacity · GiB', decimal(hardware.totalRamGb)), line('GPU memory capacity · GiB', decimal(hardware.vramGb)), line('Thinking requested', settings.think === true ? 'On' : settings.think === false ? 'Off' : 'n/a'), line('Temperature', decimal(settings.options?.temperature)), line('Seed', count(settings.options?.seed)), line('Output token limit', count(settings.options?.num_predict)), line('CPU threads requested', settings.numThread || 'n/a'), ...(settings.numBatch !== undefined ? [line('Batch size requested', count(settings.numBatch))] : []), line('GPU layers requested', settings.numGpu || 'n/a'));
      report.append(metadata);
      for (const phase of ['cold', 'warm']) {
        const summary = run.summary?.phases?.[phase];
        const group = details(`${run.id}:${phase}`, `${phase === 'cold' ? 'Cold' : 'Warm'} trials · ${count(summary?.passed)}/${count(summary?.total)} passed · medians of passing fixtures combined`);
        metrics(group, summary?.medians);
        report.append(group);
      }
      report.append(node('p', 'Memory values are sampled whole-system observations, not exact process peaks. Other applications can affect them. Missing measurements are n/a.'));
      for (const trial of run.trials || []) {
        const correct = trial.correct === true ? 'correct' : trial.correct === false ? 'incorrect' : 'correctness not established';
        const group = details(`${run.id}:trial:${trial.id}`, `${trial.caseName || trial.caseId || 'Fixture'} · ${trial.phase || 'phase unknown'} · repetition ${count(trial.repetition)} · ${statusName(trial.status)} · ${correct}${trial.error ? ' · ' + trial.error : ''}`);
        metrics(group, trial.metrics);
        const resources = trial.resources || {};
        group.append(line('Resource samples', count(Array.isArray(resources.samples) ? resources.samples.length : null)), line('Observed system RAM used · sampled peak', bytes(resources.peakSystemRamUsedBytes)), line('Observed GPU memory used · sampled peak', mb(resources.peakGpuMemoryUsedMb)), line('Observed GPU utilization · sampled peak', percent(resources.peakGpuUtilizationPercent)));
        group.append(line('Stream completed', trial.complete === true ? 'Yes' : trial.complete === false ? 'No' : 'n/a'), line('Finish reason', trial.doneReason || 'n/a'));
        report.append(group);
      }
      wrapper.append(report);
      controls.results.append(wrapper);
    }
  }
  function visible() { return !document.hidden && !view.hidden && !panel.hidden && panel.getClientRects().length > 0; }
  function schedule() {
    clearTimeout(state.timer);
    state.timer = null;
    if (visible() && !state.pending) state.timer = setTimeout(() => refresh().catch(showError), activeRun() ? 1800 : 8000);
  }
  async function refresh(afterMutation = false) {
    if (state.request) return state.request;
    if (!visible() || state.pending && !afterMutation) return;
    clearTimeout(state.timer);
    state.pollController = new AbortController();
    state.request = (async () => {
      try {
        const result = await request(endpoint, 'GET', undefined, state.pollController.signal);
        state.runs = Array.isArray(result.runs) ? result.runs : [];
        if (result.tuning !== undefined) state.tuning = result.tuning;
        state.active = typeof result.active === 'string' ? result.active : result.active?.id || null;
        state.loaded = true;
        showError('');
        render();
      } finally {
        state.request = null;
        state.pollController = null;
        syncControls();
        schedule();
      }
    })();
    syncControls();
    return state.request;
  }
  async function mutate(action) {
    if (state.pending) return;
    state.pending = true;
    clearTimeout(state.timer);
    state.timer = null;
    showError('');
    syncControls();
    try {
      if (state.request) { state.pollController?.abort(); await state.request.catch(() => {}); }
      const result = await action();
      if (result?.run) {
        state.runs = [result.run, ...state.runs.filter(run => run.id !== result.run.id)];
        state.active = activeStatuses.has(result.run.status) ? result.run.id : null;
        render();
      } else if (result?.tuning) {
        state.tuning = result.tuning;
        render();
      }
      await refresh(true);
    } catch (error) { state.notice = ''; showError(error); }
    finally { state.pending = false; syncControls(); render(); schedule(); }
  }
  controls.start.addEventListener('click', () => {
    const model = selectedModel(), issue = modelIssue(model);
    if (issue) return showError(new Error(issue));
    if (activeRun()) return;
    state.notice = '';
    const body = {model, contextTokens: Number(controls.context.value), repetitions: Number(controls.repetitions.value)};
    mutate(() => request(endpoint, 'POST', body));
  });
  controls.stop.addEventListener('click', () => {
    const active = activeRun();
    if (active) mutate(() => request(`${endpoint}/${encodeURIComponent(active.id)}/stop`, 'POST', {}));
  });
  controls.refresh.addEventListener('click', () => refresh().catch(showError));
  function visibilityChanged() {
    const now = visible(), previous = state.visible;
    state.visible = now;
    if (!now) { clearTimeout(state.timer); state.timer = null; }
    else if (!previous || !state.loaded) refresh().catch(showError);
  }
  new MutationObserver(visibilityChanged).observe(view, {attributes: true, attributeFilter: ['hidden', 'class', 'style']});
  document.addEventListener('visibilitychange', visibilityChanged);
  $('composer-model')?.addEventListener('change', syncControls);
  document.addEventListener('vanta-models-updated', syncControls);
  syncControls();
  visibilityChanged();
})();
