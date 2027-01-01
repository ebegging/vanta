// Shared by chat receipts and the Agent Teams update controls.
window.VantaSelfUpdate = (() => {
  const labels={source_applied:'Source saved',rebuilding:'Building update',ready_for_restart:'Ready to install',waiting_for_idle:'Waiting for current work',installing:'Installing update',active:'Update running',failed:'Update failed',not_running:'Not the running build',activation_unverified:'Activation not verified'};
  const runningMatches=update=>Boolean(update?.runningBuildId&&update?.toBuildId&&update.runningBuildId===update.toBuildId);
  function phase(update){
    if(!update)return null;
    if(update.state==='failed')return 'failed';
    if(update.state==='active')return runningMatches(update)?'active':update.runningBuildId&&update.toBuildId?'not_running':'activation_unverified';
    if(update.updaterState==='waiting_for_idle')return 'waiting_for_idle';
    if(['applying','installing'].includes(update.updaterState)||update.state==='applying')return 'installing';
    return update.state;
  }
  function message(update){
    const state=phase(update);
    if(state==='not_running')return 'This update is not the build currently running. Review the current update before installing another version.';
    if(state==='activation_unverified'||state!=='failed'&&update?.updaterState==='active'&&!runningMatches(update))return 'This session has not verified that the prepared update is running. Refresh its status to check the running build.';
    if(update?.message)return String(update.message);
    return {source_applied:'Source changes are saved. Restart the source launcher to use them; executable installation is unavailable in source mode.',rebuilding:'Building and checking the approved executable. You can keep using this session.',ready_for_restart:'The verified executable is ready. Install the update when you are ready; current work will finish first.',waiting_for_idle:'The update is waiting for current work to finish before restarting Vanta.',installing:'Installing the update and checking that Vanta starts successfully.',active:'This update matches the Vanta executable currently running.',failed:'The update did not finish. Review the diagnostic details before retrying.'}[state]||'Checking update status…';
  }
  function builds(update){
    if(!update)return '';
    const parts=[];
    if(update.runningBuildId)parts.push('Running build '+String(update.runningBuildId).slice(0,20));
    else if(update.fromBuildId)parts.push('Previous build '+String(update.fromBuildId).slice(0,20));
    if(update.toBuildId)parts.push('Prepared build '+String(update.toBuildId).slice(0,20));
    return parts.join(' · ');
  }
  const pending=update=>['rebuilding','ready_for_restart','waiting_for_idle','installing'].includes(phase(update));
  const restarting=update=>['waiting_for_idle','installing'].includes(phase(update));
  return {labels,phase,message,builds,pending,restarting};
})();

(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const els = {
    scrim: $('#scrim'), sidebar: $('#sidebar'), inspector: $('#inspector'),
    newChat: $('#new-chat'), search: $('#search-sessions'), sessionList: $('#session-list'),
    sessionCount: $('#session-count'), breadcrumb: $('#breadcrumb-title'),
    emptyState: $('#empty-state'), chatView: $('#chat-view'), chatTitle: $('#chat-title'),
    chatMeta: $('#chat-meta'), messages: $('#messages'), conversationArea: $('.conversation-area'),
    input: $('#message-input'), send: $('#send-button'), stop: $('#stop-button'), pause: $('#pause-button'), controlStatus: $('#run-control-status'),
    localFilesMenu: $('#local-files-menu'), localFilesToggle: $('#local-files-toggle'), localFilesOptions: $('#local-files-options'), localFilesChoose: $('#local-files-choose'), localFolderChoose: $('#local-folder-choose'), localFilesPath: $('#local-files-path'), localFilesAddPath: $('#local-files-add-path'), localFilesSelection: $('#local-files-selection'), localFilesStatus: $('#local-files-status'),
    modelSelect: $('#composer-model'), webToggle: $('#web-toggle'), webToggleLabel: $('#web-toggle-label'), agentToggle: $('#agent-toggle'), agentToggleLabel: $('#agent-toggle-label'), runToggle: $('#run-toggle'), runToggleLabel: $('#run-toggle-label'), computerToggle: $('#computer-toggle'), computerToggleLabel: $('#computer-toggle-label'), computerWorkspace: $('#computer-workspace'), behaviorProfile: $('#behavior-profile'), systemInstructions: $('#system-instructions'), instructionsCount: $('#instructions-count'), publishToggle: $('#publish-toggle'), publishToggleLabel: $('#publish-toggle-label'), webPrivacy: $('#composer-privacy-text'), toast: $('#toast'), offlineBanner: $('#offline-banner'),
    computerCard: $('#computer-capability-card'), computerCardTitle: $('#computer-capability-title'), computerCardDetail: $('#computer-capability-detail'), computerCardTools: $('#computer-capability-tools'), computerVisionStatus: $('#computer-vision-status'),
    sidebarStatusDot: $('#sidebar-status-dot'), sidebarStatusText: $('#sidebar-status-text'),
    runtimeDot: $('#runtime-dot'), runtimeCaption: $('#runtime-caption'), systemState: $('#system-state'),
    gpuName: $('#gpu-name'), gpuVramText: $('#gpu-vram-text'), gpuVramBar: $('#gpu-vram-bar'),
    gpuUtil: $('#gpu-util'), gpuTemp: $('#gpu-temp'), gpuLiveLabel: $('#gpu-live-label'),
    modelName: $('#model-display-name'), modelDescription: $('#model-description'), defaultModel: $('#default-model'), defaultModelStatus: $('#default-model-status'),
    modelSize: $('#model-size'), modelQuant: $('#model-quant'), modelLoaded: $('#model-loaded-state'), modelAllocation: $('#model-allocation'),
    temperature: $('#temperature'), temperatureValue: $('#temperature-value'),
    context: $('#context-size'), contextValue: $('#context-value'), thinkingMode: $('#thinking-mode'),
    hardwareProfile: $('#hardware-profile'), cpuThreads: $('#cpu-threads'), gpuLayers: $('#gpu-layers'), keepAlive: $('#model-keep-alive'), hardwareTelemetry: $('#hardware-telemetry'), hardwareSummary: $('#hardware-summary'), performanceHint: $('#performance-hint'), automaticPerformance: $('#automatic-performance'), automaticPerformanceState: $('#automatic-performance-state'),
    cloudForm: $('#cloud-settings-form'), cloudEnabled: $('#cloud-enabled'), cloudApiKey: $('#cloud-api-key'), cloudBalancedModel: $('#cloud-balanced-model'), cloudFlagshipModel: $('#cloud-flagship-model'), cloudSave: $('#cloud-save'), cloudClearKey: $('#cloud-clear-key'), cloudKeyStatus: $('#cloud-key-status'), cloudConfigStatus: $('#cloud-config-status'), cloudState: $('#cloud-state'), cloudRoute: $('#cloud-route'), cloudRouteStatus: $('#cloud-route-status'), cloudRefreshUsage: $('#cloud-refresh-usage'),
    hostingForm: $('#hosting-settings-form'), hostingEnabled: $('#hosting-enabled'), hostingAccountId: $('#hosting-account-id'), hostingApiToken: $('#hosting-api-token'), hostingKeyStatus: $('#hosting-key-status'), hostingSave: $('#hosting-save'), hostingVerify: $('#hosting-verify'), hostingRemoveKey: $('#hosting-remove-key'), hostingConfigStatus: $('#hosting-config-status'), hostingState: $('#hosting-state'), hostingRuntimeStatus: $('#hosting-runtime-status'), hostingAccountStatus: $('#hosting-account-status'), hostingDomainHint: $('#hosting-domain-hint'), hostingPermissionsStatus: $('#hosting-permissions-status'), hostingDiagnoseForm: $('#hosting-diagnose-form'), hostingDiagnoseHostname: $('#hosting-diagnose-hostname'), hostingDiagnose: $('#hosting-diagnose'), hostingDiagnosis: $('#hosting-diagnosis'),
    preferenceMemory: $('#preference-memory'), preferenceState: $('#preference-state'), preferenceStatus: $('#preference-status'), preferenceFormat: $('#preference-export-format'), preferenceExport: $('#preference-export'), preferenceExportInfo: $('#preference-export-info'), preferenceExportStatus: $('#preference-export-status'),
    feedbackDialog: $('#feedback-dialog'), feedbackForm: $('#feedback-form'), feedbackTitle: $('#feedback-title'), feedbackDescription: $('#feedback-description'), feedbackEditLabel: $('#feedback-edit-label'), feedbackEdit: $('#feedback-edit'), feedbackNote: $('#feedback-note'), feedbackError: $('#feedback-dialog-error'), feedbackCancel: $('#feedback-cancel'), feedbackSubmit: $('#feedback-submit'),
    dialog: $('#session-dialog'), dialogTitle: $('#dialog-title'), dialogDescription: $('#dialog-description'),
    dialogLabel: $('#dialog-label'), dialogInput: $('#dialog-input'), dialogSubmit: $('#dialog-submit'),
    dialogIcon: $('#dialog-icon use'),
  };

  const SETTINGS_KEY = 'vanta.settings.v1';
  const CAPABILITY_DEFAULTS_VERSION = 1;
  const LAST_SESSION_KEY = 'vanta.lastSession.v1';
  const LOCAL_FILES_DRAFTS_KEY = 'vanta.localFiles.drafts.v1';
  const NEW_LOCAL_FILES_KEY = 'new';
  const AUTOMATIC_PERFORMANCE_VERSION = 1;
  const CONTEXT_DEFAULTS_VERSION = 1;
  const AUTOMATIC_PERFORMANCE = Object.freeze({profile:'rtx-4k',num_ctx:'adaptive',num_thread:'auto',num_gpu:'auto',keep_alive:'1h'});
  const ATOMIC_DEEPSEEK_MODEL = 'hf.co/AtomicChat/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-GGUF:IQ1_M';
  const PREFERRED_MODELS = ['vanta-open:14b', 'huihui_ai/qwen3.5-abliterated:9b', 'huihui_ai/qwen3-abliterated:14b', 'huihui_ai/Qwen3.8-abliterated:27b-q4_K_M', 'vanta-action:14b', 'qwen3:14b', 'qwen3.8:27b', 'gemma4:12b-it-q4_K_M', 'qwen3:8b', 'qwen3.5:4b', 'qwen2.5:72b', 'llama3.3:70b', ATOMIC_DEEPSEEK_MODEL, 'deepseek-v4.1-flash:1017-cloud'];
  const HARDWARE_PROFILES = {
    'rtx-4k':{num_ctx:4096,num_thread:'auto',num_gpu:'auto',keep_alive:'1h'},
    'rtx-8k':{num_ctx:8192,num_thread:'auto',num_gpu:'auto',keep_alive:'1h'},
    'rtx-32k':{num_ctx:32768,num_thread:16,num_gpu:'auto',keep_alive:'1h'},
    'parallel-32k':{num_ctx:32768,num_thread:16,num_gpu:'auto',keep_alive:'1h'},
    'ram-70b':{num_ctx:32768,num_thread:32,num_gpu:'auto',keep_alive:'1h'},
    'long-64k':{num_ctx:65536,num_thread:16,num_gpu:'auto',keep_alive:'1h'}
  };
  const settings = readSettings();
  const state = {
    status: null, sessions: [], current: null, currentId: null, selectedModel: settings.model || '', defaultModelPending: true,
    streaming: false, streamController: null, streamMessage: null, stopRequested: false, responseTimer: null, renderScheduled: false,
    cloud: null, cloudBusy: false, cloudDirty: false, cloudMode: 'local',
    hosting: null, hostingBusy: false, hostingDirty: false, hostingLoading: false, hostingReadVersion: 0, hostingDiagnosticBusy:false,hostingDiagnosticVersion:0,hostingDiagnosticController:null,
    preferences: null, preferenceBusy: false, preferenceExportBusy: false, feedbackTarget: null,
    search: '', openMenu: null, toastTimer: null,
    localFiles: [], localFilesBusy: false, submitting: false,
  };
  const localDrop={pending:null,queue:[],version:0,depth:0,cancellingAll:false};
  const localPicker={active:null,notice:null};
  const localFilesBySession=new Map();
  const localFileDrafts=new Map();
  const pythonBuild={panel:$('#python-build-panel'),target:$('#python-build-target'),project:$('#python-build-project'),projectRow:$('#python-build-project-row'),projectOptions:$('#python-build-project-options'),backend:$('#python-build-backend'),mode:$('#python-build-mode'),entry:$('#python-build-entry'),version:$('#python-build-version'),compiler:$('#python-build-compiler'),compilerRow:$('#python-build-compiler-row'),permission:$('#python-build-permission'),state:$('#python-build-state'),status:$('#python-build-status'),plan:$('#python-build-plan'),capabilities:$('#python-build-capabilities'),artifacts:$('#python-build-artifacts'),receipt:$('#python-build-receipt'),log:$('#python-build-log'),stop:$('#python-build-stop'),branch:$('#python-git-branch'),paths:$('#python-git-paths'),message:$('#python-git-message')};
  const pythonBuildState={busy:false,unverified:false,jobId:null,lastAction:null,lastBuild:null,planSourceKey:null,log:[],targetDirty:false,backend:null,projectsLoaded:false,projectsLoading:false};
  const projectPreview={panel:$('#project-preview'),toggle:$('#open-project-preview'),project:$('#project-preview-project'),state:$('#project-preview-state'),status:$('#project-preview-status'),frame:$('#project-preview-frame'),image:$('#project-preview-image'),empty:$('#project-preview-empty'),console:$('#project-preview-console'),caption:$('#project-preview-caption'),refresh:$('#project-preview-refresh'),start:$('#project-preview-start'),external:$('#project-preview-external'),expand:$('#project-preview-expand')};
  const projectPreviewState={project:'',projects:[],timer:null,request:null,version:0,busy:false,expanded:false,dismissed:null,observed:null,lastImage:null,lastResult:null};

  function classifyOllamaCloudModel(model) {
    // One browser classifier; parity with tools/model-classification.mjs is tested.
    const cloudName = value => {
      if (typeof value !== 'string') return false;
      const leaf = value.trim().split('/').at(-1), separator = leaf.indexOf(':');
      const name = separator < 0 ? leaf : leaf.slice(0, separator), tag = separator < 0 ? '' : leaf.slice(separator + 1);
      return /(?:^|[-_.])cloud$/i.test(name) || /(?:^|[-_.])cloud(?:$|[-_.])/i.test(tag);
    };
    if (typeof model === 'string') return cloudName(model);
    if (!model || typeof model !== 'object' || Array.isArray(model)) return false;
    return Boolean(model.remote_host || model.remote_model || model.details?.remote_host || model.details?.remote_model || model.provider === 'ollama-cloud') || cloudName(model.name) || cloudName(model.model);
  }

  function isOllamaCloudModel(model = state.selectedModel) {
    const metadata = typeof model === 'string' ? (state.status?.ollama?.models || []).find(item => item.name === model || item.model === model) : model;
    return classifyOllamaCloudModel(model) || classifyOllamaCloudModel(metadata);
  }

  function modelDetails(model = state.selectedModel) {
    if (model && typeof model === 'object') return model;
    return (state.status?.ollama?.models || []).find(item => item.name === model) || null;
  }

  function isLocalApiModel(model = state.selectedModel) { return /^(?:lmstudio|basalt)::/.test(String(typeof model==='object'?model?.name:model||'')) || ['lmstudio','basalt'].includes(modelDetails(model)?.provider); }
  function localApiLabel(model=state.selectedModel){return String(typeof model==='object'?model?.name:model||'').startsWith('basalt::')||modelDetails(model)?.provider==='basalt'?'Basalt':'LM Studio';}
  function isStrataModel(model = state.selectedModel) { return modelDetails(model)?.provider === 'strata'; }
  function modelRuntimeReady(model = state.selectedModel) {
    const details = modelDetails(model);
    return ['strata','lmstudio','basalt'].includes(details?.provider) ? details.backendOnline === true : Boolean(details && state.status?.ollama?.online);
  }

  function strataSetupStatus(model = state.selectedModel) {
    const details = modelDetails(model);
    const setup = details?.setup || {};
    const phase = String(setup.phase || '').toLowerCase();
    const total = Number(setup.totalBytes), downloaded = Number(setup.downloadedBytes);
    const progress = Number.isFinite(total) && total > 0 && Number.isFinite(downloaded) && downloaded >= 0
      ? `${(Math.min(total, downloaded) / 1e9).toFixed(1)} / ${(total / 1e9).toFixed(1)} GB` : '';
    if (details?.backendOnline === true) return { label: 'Running', phase: 'running', progress, detail: 'Local Strata is running on this PC. No cloud account is required.' };
    const heartbeat=Date.parse(setup.updatedAt);
    const resourceWait=phase==='waiting_for_resources'||setup.interruptedPhase==='waiting_for_resources';
    if (phase === 'interrupted' || setup.heartbeatStale === true || ((/download/.test(phase)||resourceWait) && (!Number.isFinite(heartbeat) || Date.now()-heartbeat>120000))) {
      const lastUpdate=Number.isFinite(heartbeat)?` Last update: ${new Date(heartbeat).toLocaleString()}.`:'';
      return resourceWait
        ? { label: 'Setup interrupted', phase: 'interrupted', progress, detail: `No recent setup heartbeat; the resource-wait status is stale. Setup may have stopped.${lastUpdate} Run Start AtomicChat DeepSeek.cmd to resume setup. Existing model files are kept.` }
        : { label: 'Download interrupted', phase: 'interrupted', progress, detail: `No recent download heartbeat; setup may have stopped.${lastUpdate} Run Start AtomicChat DeepSeek.cmd to resume the existing downloads. Partial files are kept.` };
    }
    if (/fail|error/.test(phase)) {
      const error = String(setup.error || setup.message || details?.backendError || '').slice(0, 400);
      return { label: 'Setup failed', phase: 'failed', progress, detail: `Local model setup failed${error ? `: ${error}` : '.'} Run Start AtomicChat DeepSeek.cmd to retry.` };
    }
    if (/download/.test(phase)) return { label: 'Downloading', phase: 'downloading', progress, detail: `Downloading the AtomicChat model${progress ? ` · ${progress}` : ''}. Setup will continue automatically. Keep using another installed model while this finishes.` };
    if (phase === 'waiting_for_resources') return { label: 'Waiting for resources', phase: 'preparing', progress, detail: String(setup.message || 'Waiting for other local AI jobs to release enough GPU memory. Setup will continue automatically.').slice(0, 300) };
    if (phase === 'ready') return { label: 'Start local model', phase: 'offline', progress, detail: 'Setup is complete, but the local server is unavailable. Run Start AtomicChat DeepSeek.cmd. Vanta will reconnect when the server is ready.' };
    if (/verif|pack|prepar|install|start|load|running|complete/.test(phase)) {
      const message = String(setup.message || '').slice(0, 300);
      return { label: 'Preparing', phase: 'preparing', progress, detail: `Preparing the local AtomicChat model${message ? `: ${message}` : '.'} Generation becomes available when Strata is running.` };
    }
    return { label: 'Start local model', phase: 'offline', progress, detail: 'Run Start AtomicChat DeepSeek.cmd and wait for the local model to load. Vanta will reconnect automatically.' };
  }

  function modelDisplayLabel(model) {
    const name = typeof model === 'string' ? model : model?.name || model?.model || '';
    if (!isOllamaCloudModel(model) && name.toLowerCase() === 'qwen4:35b-a3b-q4_k_m') return 'Qwen4 35B-A3B · Q4_K_M · Local';
    if (!isOllamaCloudModel(model) && name.toLowerCase() === 'qwen3.8-flash-next:125b-a6b-q4_k_m') return 'Qwen3.8 Flash-Next 125B-A6B · Q4_K_M · Local';
    if (name === 'huihui_ai/qwen3.5-abliterated:9b') return 'Qwen3.5 9B · Abliterated · Local';
    if (name === 'huihui_ai/qwen3-abliterated:14b') return 'Qwen3 14B · Abliterated · Local';
    if (name.toLowerCase() === 'huihui_ai/qwen3.8-abliterated:27b-q4_k_m') return 'Qwen3.8 27B · Abliterated · Local';
    if (name === 'vanta-open:14b') return 'Vanta Open 14B · Abliterated · Local';
    if (name.toLowerCase() === ATOMIC_DEEPSEEK_MODEL.toLowerCase()) return `DeepSeek V4.1 Flash 1017 · AtomicChat Uncensored IQ1_M · ${isStrataModel(model) ? 'Local Strata' : 'Local'}`;
    if (isLocalApiModel(model)) return `${modelDetails(model)?.displayName || name.replace(/^(?:lmstudio|basalt)::/,'')} · ${localApiLabel(model)} · Local`;
    if (isStrataModel(model)) return `${name} · Local Strata`;
    if (name === 'deepseek-v4.1-flash:1017-cloud') return 'DeepSeek V4.1 Flash 1017 · Ollama Cloud';
    return isOllamaCloudModel(model) ? `${name} · Ollama Cloud` : name;
  }
  window.VantaModels = { isCloud: isOllamaCloudModel, isStrata: isStrataModel, isReady: modelRuntimeReady, label: modelDisplayLabel, setup: strataSetupStatus };

  function readSettings() {
    let saved = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
    } catch { /* Missing or unreadable settings use the current defaults. */ }
    // Apply the requested default change once, including legacy saved false flags.
    // Later explicit choices survive restarts and new conversations.
    const migrateCapabilities = saved.capabilityDefaultsVersion !== CAPABILITY_DEFAULTS_VERSION;
    const manual=normalizeManualPerformance(saved);
    const manualByModel={};
    for(const [name,value] of Object.entries(saved.manualPerformanceByModel||{}).slice(0,100))if(validPerformanceModel(name)&&value&&typeof value==='object')manualByModel[name]=normalizeManualPerformance(value);
    if(validPerformanceModel(saved.model)&&!Object.hasOwn(manualByModel,saved.model))manualByModel[saved.model]=manual;
    const automatic=saved.automaticPerformanceVersion===AUTOMATIC_PERFORMANCE_VERSION?saved.automaticPerformance!==false:true;
    // New settings adapt context; saved choices remain independent of CPU/GPU tuning.
    const savedContext=normalizeContext(saved.num_ctx,null);
    const automaticContext=normalizeContext(saved.automaticContext,savedContext??'adaptive');
    return {
        capabilityDefaultsVersion: CAPABILITY_DEFAULTS_VERSION,
        automaticPerformanceVersion:AUTOMATIC_PERFORMANCE_VERSION,automaticPerformance:automatic,manualPerformanceByModel:manualByModel,
        contextDefaultsVersion:CONTEXT_DEFAULTS_VERSION,automaticContext,
        temperature: Number.isFinite(Number(saved.temperature)) ? Math.min(2, Math.max(0, Number(saved.temperature))) : 0.7,
        num_ctx: normalizeContext(saved.num_ctx),
        profile: HARDWARE_PROFILES[saved.profile] ? saved.profile : 'rtx-4k',
        num_thread: ['auto','1','2','4','8','12','16','24','32'].includes(String(saved.num_thread)) ? (saved.num_thread === 'auto' ? 'auto' : Number(saved.num_thread)) : 'auto',
        num_gpu: ['auto','0','16','32','48'].includes(String(saved.num_gpu)) ? String(saved.num_gpu) : 'auto',
        keep_alive: ['30m','1h','4h','-1'].includes(saved.keep_alive) ? saved.keep_alive : '1h',
        think: migrateCapabilities || saved.think !== false,
        web: saved.web === true,
        agent: true, // Main chat starts with agent tools enabled on each launch.
        run: migrateCapabilities || saved.run !== false,
        computer: migrateCapabilities || saved.computer !== false,
        computerWorkspace: typeof saved.computerWorkspace === 'string' ? saved.computerWorkspace.slice(0,500) : '',
        behavior: ['open', 'action', 'default'].includes(saved.behavior) ? saved.behavior : 'open',
        systemInstructions: typeof saved.systemInstructions === 'string' ? saved.systemInstructions.slice(0,6000) : '',
        publish: migrateCapabilities || saved.publish !== false,
        model: typeof saved.model === 'string' ? saved.model : '',
        defaultModel: validPerformanceModel(saved.defaultModel) && !classifyOllamaCloudModel(saved.defaultModel) && !/^(?:lmstudio|basalt)::/i.test(saved.defaultModel) ? saved.defaultModel : '',
        ...(automatic?{...AUTOMATIC_PERFORMANCE,num_ctx:automaticContext}:{}),
      };
  }

  function validPerformanceModel(name){return typeof name==='string'&&/^[A-Za-z0-9_.:/-]{1,200}$/.test(name)&&!['__proto__','constructor','prototype'].includes(name);}
  function normalizeContext(value,fallback='adaptive'){return ['max','auto','adaptive'].includes(value)?value:[2048,4096,8192,16384,32768,65536,131072].includes(Number(value))?Number(value):fallback;}
  function normalizeManualPerformance(value={}){return {profile:HARDWARE_PROFILES[value.profile]?value.profile:'rtx-4k',num_ctx:normalizeContext(value.num_ctx),num_thread:['auto','1','2','4','8','12','16','24','32'].includes(String(value.num_thread))?(value.num_thread==='auto'?'auto':Number(value.num_thread)):'auto',num_gpu:['auto','0','16','32','48'].includes(String(value.num_gpu))?String(value.num_gpu):'auto',keep_alive:['30m','1h','4h','-1'].includes(value.keep_alive)?value.keep_alive:'1h'};}
  function rememberManualPerformance(model=state.selectedModel){if(validPerformanceModel(model))settings.manualPerformanceByModel[model]=normalizeManualPerformance(settings);}
  function automaticPerformanceSettings(){return {...AUTOMATIC_PERFORMANCE,num_ctx:normalizeContext(settings.automaticContext)};}
  function effectivePerformance(){return {...(settings.automaticPerformance?automaticPerformanceSettings():normalizeManualPerformance(settings)),performance_mode:settings.automaticPerformance?'auto':'manual'};}
  function selectModelPerformance(model){
    const previous=state.selectedModel;
    if(previous!==model&&!settings.automaticPerformance)rememberManualPerformance(previous);
    state.selectedModel=model;
    Object.assign(settings,settings.automaticPerformance?automaticPerformanceSettings():settings.manualPerformanceByModel[model]||normalizeManualPerformance());
    updateSettingsUI();
  }
  function setAutomaticPerformance(enabled){
    if(enabled&&!settings.automaticPerformance)rememberManualPerformance();
    settings.automaticPerformance=enabled;
    Object.assign(settings,enabled?automaticPerformanceSettings():settings.manualPerformanceByModel[state.selectedModel]||normalizeManualPerformance());
    updateSettingsUI();renderPerformanceHint();saveSettings();
    document.dispatchEvent(new CustomEvent('vanta-performance-updated'));
  }
  window.VantaHardware = { getSettings: effectivePerformance };
  window.VantaCapabilities = { getSettings: () => ({ run:settings.run, computer:settings.computer, publish:settings.publish, think:settings.think }) };
  function saveSettings() {
    if(!settings.automaticPerformance)rememberManualPerformance();
    settings.model = state.selectedModel;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage unavailable */ }
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    let data = null;
    try { data = await response.json(); } catch { /* empty or invalid response */ }
    if (!response.ok) throw Object.assign(new Error(data?.error || `Request failed (${response.status})`),{status:response.status,code:data?.code});
    return data;
  }

  function normalizeLocalFiles(items) {
    const seen=new Set();return (Array.isArray(items)?items:[]).filter(item=>{
      if(!item||typeof item.id!=='string'||typeof item.path!=='string'||!['file','folder'].includes(item.kind))return false;
      const key=item.path.replaceAll('\\','/').toLowerCase();if(seen.has(key))return false;seen.add(key);return true;
    }).map(item=>({id:item.id,name:typeof item.name==='string'?item.name:item.path.split(/[\\/]/).pop(),path:item.path,kind:item.kind}));
  }
  function saveLocalFileDrafts(){
    try{if(localFileDrafts.size)localStorage.setItem(LOCAL_FILES_DRAFTS_KEY,JSON.stringify(Object.fromEntries(localFileDrafts)));else localStorage.removeItem(LOCAL_FILES_DRAFTS_KEY);}catch{/* storage unavailable */}
  }
  function rememberLocalFileDraft(key=state.currentId||NEW_LOCAL_FILES_KEY){
    localFilesBySession.set(key,[...state.localFiles]);localFileDrafts.set(key,state.localFiles.map(item=>item.id));saveLocalFileDrafts();
  }
  async function restoreLocalFileDrafts(){
    let saved;try{saved=JSON.parse(localStorage.getItem(LOCAL_FILES_DRAFTS_KEY)||'null');}catch{return;}
    if(!saved||Array.isArray(saved)||typeof saved!=='object')return;
    const drafts=Object.entries(saved).filter(([key,ids])=>(key===NEW_LOCAL_FILES_KEY||/^[a-f0-9-]{36}$/i.test(key))&&Array.isArray(ids)&&ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=128));
    if(!drafts.length)return;
    try{
      const data=await request('/api/local-files'),items=new Map(normalizeLocalFiles(data?.items).map(item=>[item.id,item]));
      for(const [key,ids]of drafts){const selected=ids.map(id=>items.get(id)).filter(Boolean);localFilesBySession.set(key,selected);localFileDrafts.set(key,selected.map(item=>item.id));}
      saveLocalFileDrafts();
    }catch(error){showToast(`Could not restore selected originals: ${error.message}`);}
  }
  function closeLocalFilesMenu(){if(els.localFilesOptions)els.localFilesOptions.hidden=true;els.localFilesToggle?.setAttribute('aria-expanded','false');}
  async function revealLocalFile(payload,link){
    if(link?.dataset.opening==='true')return;
    if(link)link.dataset.opening='true';
    try{await request('/api/local-files/reveal',{method:'POST',body:JSON.stringify(payload)});}
    catch(error){showToast(`Could not open File Explorer: ${error.message}`);}
    finally{if(link)delete link.dataset.opening;}
  }
  function renderLocalFiles(){
    renderPythonBuildControls();
    if(!els.localFilesSelection)return;
    const busy=state.localFilesBusy||state.streaming||state.submitting;
    for(const control of [els.localFilesToggle,els.localFilesChoose,els.localFolderChoose,els.localFilesPath,els.localFilesAddPath,$('#local-files-add-more')])if(control)control.disabled=state.streaming||state.submitting||localDrop.cancellingAll;
    els.send.disabled=busy||!canGenerate();
    els.localFilesStatus.textContent=localPicker.active?(localPicker.active.closing?'Closing chooser…':localPicker.active.native?'Waiting for Windows chooser…':'Linking originals…'):localDrop.pending?(localDrop.pending.working?'Linking dropped originals…':'Confirm dropped originals'):state.localFilesBusy?'Choosing originals…':state.localFiles.length?`${state.localFiles.length} selected · Edits originals${settings.agent&&settings.computer?'':' · Computer off'}`:'Drop files here, or choose originals';
    renderLocalPicker();renderLocalQueue();
    els.localFilesSelection.replaceChildren();els.localFilesSelection.hidden=!state.localFiles.length;
    for(const item of state.localFiles){
      const chip=document.createElement('div');chip.className='local-file-chip';chip.title=item.path;
      const name=document.createElement('span');name.className='local-file-name';name.textContent=item.name;chip.append(icon(item.kind==='folder'?'external':'terminal'),name);
      const reveal=document.createElement('a');reveal.href='#';reveal.className='local-file-reveal';reveal.textContent=item.kind==='file'?'Show in Explorer':'Open folder';reveal.title=item.path;reveal.addEventListener('click',event=>{event.preventDefault();revealLocalFile({selectionId:item.id},reveal);});
      const remove=document.createElement('button');remove.type='button';remove.className='local-file-remove';remove.setAttribute('aria-label',`Remove ${item.name} from this chat`);remove.title='Remove selection; original stays on your PC';remove.textContent='×';remove.disabled=busy;
      remove.addEventListener('click',()=>{state.localFiles=state.localFiles.filter(value=>value.id!==item.id);rememberLocalFileDraft();renderLocalFiles();});
      chip.append(reveal,remove);els.localFilesSelection.append(chip);
    }
  }
  function localPickerOwner(){return state.currentId||NEW_LOCAL_FILES_KEY;}
  function syncLocalSelectionBusy(){state.localFilesBusy=Boolean(localPicker.active||localDrop.pending||localDrop.queue.length||localDrop.cancellingAll);}
  function renderLocalQueue(){
    const panel=$('#local-files-queue'),list=$('#local-files-queue-list');if(!panel||!list)return;
    panel.hidden=!localDrop.pending&&!localDrop.queue.length;list.replaceChildren();
    for(const entry of localDrop.queue){const li=document.createElement('li');li.textContent=entry.names.join(' · ');list.append(li);}
    $('#local-files-queue-count').textContent=localDrop.queue.length?`${localDrop.queue.length} more selection${localDrop.queue.length===1?'':'s'} queued. Finish or skip the current selection to continue.`:'You can add more files while these originals are waiting.';
    $('#local-files-cancel-all').disabled=localDrop.cancellingAll;
  }
  function queueLocalSelection(entry){
    localDrop.queue.push({...entry,owner:localPickerOwner()});syncLocalSelectionBusy();renderLocalFiles();
    showToast('Added to the selection queue. Finish or skip the current selection to continue.');
    void advanceLocalSelectionQueue();
  }
  async function advanceLocalSelectionQueue(){
    if(localDrop.cancellingAll||localPicker.active||localDrop.pending||localPicker.notice?.owner===localPickerOwner()||state.streaming||state.submitting)return;
    while(localDrop.queue.length&&localDrop.queue[0].owner!==localPickerOwner())localDrop.queue.shift();
    const entry=localDrop.queue.shift();syncLocalSelectionBusy();renderLocalFiles();if(!entry)return;
    if(entry.type==='drop')await receiveDroppedFiles(entry.files,{directory:entry.directory,fromQueue:true});
    else await chooseLocalFiles(entry.kind,entry.paths,{fromQueue:true});
  }
  async function cancelAllLocalSelections(){
    if(localDrop.cancellingAll)return;localDrop.cancellingAll=true;localDrop.queue=[];syncLocalSelectionBusy();renderLocalFiles();
    try{if(localPicker.active)await cancelLocalPicker();if(localDrop.pending)clearLocalDrop({advance:false});}
    finally{localDrop.cancellingAll=false;syncLocalSelectionBusy();renderLocalDrop();renderLocalFiles();}
    showToast('Pending selections cleared. Your draft and attached originals are unchanged.');
  }
  function currentLocalPicker(operation){return localPicker.active===operation&&operation.owner===localPickerOwner();}
  function renderLocalPicker(){
    const panel=$('#local-picker-pending');if(!panel)return;
    const active=localPicker.active,notice=localPicker.notice?.owner===localPickerOwner()?localPicker.notice:null;
    const value=active?.surface==='picker'?active:!active?notice:null;
    panel.hidden=!value;if(!value)return;
    $('#local-picker-message').textContent=value.message;
    const cancel=$('#local-picker-cancel'),retry=$('#local-picker-retry'),dismiss=$('#local-picker-dismiss');
    cancel.hidden=!active;cancel.disabled=active?.closing===true;cancel.textContent=active?.native?'Cancel picker':'Cancel selection';
    retry.hidden=!notice?.retryId;dismiss.hidden=Boolean(active);dismiss.textContent=localDrop.queue.length?'Dismiss and continue queue':'Dismiss';$('#local-picker-path').disabled=active?.closing===true;
    panel.setAttribute('aria-busy',String(Boolean(active)));panel.dataset.error=String(Boolean(notice));
  }
  function stopPickerTimers(operation){clearTimeout(operation.timer);clearInterval(operation.poll);}
  function finishLocalPicker(operation){
    stopPickerTimers(operation);if(localPicker.active!==operation)return;
    localPicker.active=null;syncLocalSelectionBusy();renderLocalDrop();renderLocalFiles();void advanceLocalSelectionQueue();
  }
  function beginLocalPicker({native,surface='picker',pending=null,message}){
    const operation={id:crypto.randomUUID(),owner:localPickerOwner(),controller:new AbortController(),native,surface,pending,message,closing:false,cancelled:false};
    localPicker.active=operation;localPicker.notice=null;state.localFilesBusy=true;
    operation.timer=setTimeout(()=>void cancelLocalPicker(operation,{reason:native?'The Windows chooser did not finish within five minutes. Choose again or enter the full path.':'The original-path request did not finish. Check the path and try again.'}),native?330000:60000);
    if(native){
      let polling=false;
      operation.poll=setInterval(async()=>{
        if(polling||!currentLocalPicker(operation)||operation.closing)return;polling=true;
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
        try{
          const status=await request('/api/local-files/picker/status',{signal:controller.signal});
          if(currentLocalPicker(operation)&&!operation.closing&&status.active&&(status.requestId||status.pickerId)===operation.id){
            operation.message=status.stage==='choosing'?'Confirm your selection in the Windows chooser, or cancel and enter its full path.':status.stage==='cancelling'?'Closing the Windows chooser…':'Opening the Windows chooser…';
            if(operation.pending&&currentLocalDrop(operation.pending))operation.pending.message=operation.message;
            renderLocalDrop();renderLocalFiles();
          }
        }catch{/* The selection request reports authoritative errors; status is advisory. */}
        finally{clearTimeout(timer);polling=false;}
      },1000);
    }
    renderLocalFiles();return operation;
  }
  async function cancelLocalPicker(operation=localPicker.active,{reason,openPath=false}={}){
    if(!operation||operation.closing)return;
    if(localPicker.active&&localPicker.active!==operation)return;
    localPicker.active=operation;operation.closing=true;operation.cancelled=true;operation.message='Closing the Windows chooser…';
    stopPickerTimers(operation);operation.controller.abort();state.localFilesBusy=true;
    if(operation.pending&&currentLocalDrop(operation.pending)){operation.pending.message=operation.message;operation.pending.working=true;}
    renderLocalDrop();renderLocalFiles();let errorMessage=null;
    if(operation.native){
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
      try{const result=await request('/api/local-files/picker/cancel',{method:'POST',body:JSON.stringify({pickerId:operation.id}),signal:controller.signal});if(result?.closed!==true)throw Error('Vanta did not confirm that the Windows chooser closed.');}
      catch(error){errorMessage='The selection was cancelled, but Vanta could not confirm the Windows chooser closed: '+(error.name==='AbortError'?'the close request timed out.':error.message);}
      finally{clearTimeout(timer);}
    }
    if(localPicker.active!==operation)return;
    localPicker.active=null;
    if(operation.pending&&localDrop.pending===operation.pending)clearLocalDrop({advance:false});
    syncLocalSelectionBusy();
    localPicker.notice=errorMessage||reason?{owner:operation.owner,message:errorMessage||reason,...(errorMessage?{retryId:operation.id}:{} )}:null;
    renderLocalDrop();renderLocalFiles();
    if(!errorMessage&&!reason)showToast('Selection cancelled. Your draft and existing files are unchanged.');
    if(openPath&&operation.owner===localPickerOwner())showOriginalPathEntry();
    if(!errorMessage)void advanceLocalSelectionQueue();
  }
  function showOriginalPathEntry(){
    if(state.streaming||state.submitting||localDrop.cancellingAll)return;
    els.localFilesOptions.hidden=false;els.localFilesToggle.setAttribute('aria-expanded','true');els.localFilesPath.focus();
  }
  async function useOriginalPathEntry(){
    if(localPicker.active)await cancelLocalPicker(localPicker.active,{openPath:true});else showOriginalPathEntry();
  }
  async function chooseLocalFiles(kind,paths,{fromQueue=false}={}){
    if(state.streaming||state.submitting||localDrop.cancellingAll)return;
    if(!fromQueue&&(localDrop.pending||localPicker.active||localDrop.queue.length)){
      queueLocalSelection({type:'selection',kind,paths:paths?[...paths]:undefined,names:paths?[...paths]:[kind==='folder'?'Choose another original folder':'Choose more original files']});
      if(paths&&els.localFilesPath)els.localFilesPath.value='';closeLocalFilesMenu();return;
    }
    const operation=beginLocalPicker({native:!paths,message:paths?'Linking the original paths…':'Opening the Windows chooser…'});closeLocalFilesMenu();
    try{
      const payload={...(state.currentId?{sessionId:state.currentId}:{}),...(paths?{paths}:{kind,pickerId:operation.id})};
      const result=await request(paths?'/api/local-files/select':'/api/local-files/pick',{method:'POST',body:JSON.stringify(payload),signal:operation.controller.signal});
      if(!currentLocalPicker(operation)||operation.cancelled)return;
      if(result?.cancelled)return;
      const items=normalizeLocalFiles(result?.items);if(!items.length)throw Error('No original files or folders were selected. Choose again or enter the full path.');
      state.localFiles=normalizeLocalFiles([...state.localFiles,...items]);
      rememberLocalFileDraft();
      if(state.localFiles.length){settings.agent=true;settings.computer=true;saveSettings();updateSettingsUI();}
      if(els.localFilesPath)els.localFilesPath.value='';closeLocalFilesMenu();
    }catch(error){if(currentLocalPicker(operation)&&!operation.cancelled)localPicker.notice={owner:operation.owner,message:`Could not select local files: ${error.message}`};}
    finally{if(!operation.closing)finishLocalPicker(operation);}
  }
  function localDropPaths(value){
    if(typeof value!=='string'||!value.trim())return [];
    const lines=value.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#')),paths=[];
    for(let line of lines){
      if(line.startsWith('"')&&line.endsWith('"'))line=line.slice(1,-1);
      if(/^file:/i.test(line)){
        try{const url=new URL(line);if(url.protocol!=='file:'||url.search||url.hash||url.username||url.password)return [];const pathname=decodeURIComponent(url.pathname);line=url.hostname&&url.hostname!=='localhost'?'\\\\'+url.hostname+pathname.replaceAll('/','\\'):pathname.replace(/^\/([a-z]:\/)/i,'$1');}catch{return [];}
      }
      if(!/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(line)||/[\x00-\x1f]/.test(line))return [];
      paths.push(line);
    }
    return paths;
  }
  function dropChatAvailable(){return $('#teams-view')?.hidden!==false&&!document.querySelector('dialog[open]')&&$('.composer-zone')?.getClientRects().length>0;}
  function renderLocalDrop(){
    const pending=localDrop.pending,panel=$('#file-drop-pending');if(!panel)return;
    panel.hidden=!pending;if(!pending){renderLocalQueue();return;}
    els.localFilesStatus.textContent=localPicker.active?(localPicker.active.closing?'Closing chooser…':'Waiting for Windows chooser…'):pending.working?'Linking dropped originals…':'Confirm dropped originals';
    $('#file-drop-message').textContent=pending.message;
    $('#file-drop-names').textContent=pending.names.slice(0,3).join(' · ')+(pending.names.length>3?` · +${pending.names.length-3} more`:'');
    const candidates=$('#file-drop-candidates');candidates.replaceChildren();candidates.hidden=!pending.candidates?.length;
    for(const candidate of pending.candidates||[]){const row=document.createElement('li');row.textContent=candidate.path;candidates.append(row);}
    const confirm=$('#file-drop-confirm');confirm.hidden=pending.working||!pending.candidates?.length;confirm.disabled=pending.working;
    const locate=$('#file-drop-locate');locate.hidden=pending.working;locate.textContent=pending.kind==='folder'?'Choose folder…':'Locate originals…';locate.disabled=pending.working;
    $('#file-drop-cancel').disabled=localDrop.cancellingAll||localPicker.active?.pending===pending&&localPicker.active.closing;
    $('#file-drop-cancel').textContent='Skip this batch';
    panel.setAttribute('aria-busy',String(pending.working));
    renderLocalQueue();
  }
  function clearLocalDrop({advance=true}={}){
    localDrop.pending?.controller?.abort();localDrop.pending=null;localDrop.version++;syncLocalSelectionBusy();renderLocalDrop();renderLocalFiles();
    if(advance&&!localDrop.cancellingAll)queueMicrotask(()=>void advanceLocalSelectionQueue());
  }
  function currentLocalDrop(pending){return localDrop.pending===pending&&pending.owner===(state.currentId||NEW_LOCAL_FILES_KEY);}
  function acceptDroppedOriginals(result,pending){
    if(!currentLocalDrop(pending))return;
    const items=normalizeLocalFiles(result?.items);
    if(!items.length)throw Error('No originals were returned. Locate the original files to continue.');
    state.localFiles=normalizeLocalFiles([...state.localFiles,...items]);rememberLocalFileDraft();
    settings.agent=true;settings.computer=true;saveSettings();updateSettingsUI();clearLocalDrop();showToast('Dropped originals are ready for your next message.');
  }
  async function describeDroppedFiles(files,pending){
    const descriptors=[];
    for(const file of files){
      if(!currentLocalDrop(pending))return null;
      const descriptor={name:file.name,size:file.size,lastModified:file.lastModified};
      // Large originals use explicit location instead of allocating their whole
      // contents in browser memory. No file bytes are sent or copied to Vanta.
      if(file.size<=64*1024*1024&&window.crypto?.subtle){
        try{const bytes=await file.arrayBuffer();if(!currentLocalDrop(pending))return null;descriptor.sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');}catch{/* A native original selection remains available if browser reading fails. */}
      }
      descriptors.push(descriptor);
    }
    return descriptors;
  }
  async function receiveDroppedFiles(files,{directory=false,fromQueue=false}={}){
    if(state.streaming||state.submitting||localDrop.cancellingAll){showToast('Finish the current response before dropping more files.');return;}
    if(!fromQueue&&(localDrop.pending||localPicker.active||localDrop.queue.length)){queueLocalSelection({type:'drop',files:[...files],directory,names:files.map(file=>file.name).filter(Boolean).length?files.map(file=>file.name):['Original folder']});return;}
    const pending={owner:state.currentId||NEW_LOCAL_FILES_KEY,version:++localDrop.version,names:files.map(file=>file.name),kind:directory?'folder':'files',working:!directory,picking:false,files:null,candidates:[],controller:new AbortController(),message:directory?'Folders use the original-folder chooser. Choose the folder to work on, or cancel and drop only files.':'Finding matching original files on your PC…'};
    localDrop.pending=pending;state.localFilesBusy=true;closeLocalFilesMenu();renderLocalFiles();renderLocalDrop();
    // A browser folder drop has no trustworthy absolute path. Open the original
    // chooser now instead of parking the composer behind another Choose step.
    if(directory){await locateDroppedOriginals();return;}
    try{
      pending.files=await describeDroppedFiles(files,pending);if(!pending.files||!currentLocalDrop(pending))return;
      const result=await request('/api/local-files/drop/resolve',{method:'POST',body:JSON.stringify({files:pending.files}),signal:pending.controller.signal});
      if(!currentLocalDrop(pending))return;
      if(result?.status==='needs_confirmation'&&Array.isArray(result.candidates)&&result.candidates.length&&result.candidates.every(item=>typeof item?.path==='string'&&localDropPaths(item.path).length===1))pending.candidates=result.candidates.map(item=>({path:item.path}));
      // Matching file contents do not establish which identical original was
      // dragged. Only an explicit path drop, confirmation, or picker can attach.
      pending.message=result?.message||(pending.candidates.length?'Matching files were found. Confirm the full original paths below.':'Locate the original files to finish linking them to this chat.');
    }catch(error){if(!currentLocalDrop(pending)||error.name==='AbortError')return;pending.message='Could not locate the dropped originals: '+error.message;}
    finally{if(currentLocalDrop(pending)){pending.working=false;renderLocalDrop();renderLocalFiles();}}
  }
  async function confirmDroppedOriginals(){
    const pending=localDrop.pending;if(!pending||pending.working||!currentLocalDrop(pending)||!pending.files?.length||!pending.candidates?.length)return;
    pending.working=true;pending.message='Checking the original paths you selected…';renderLocalDrop();
    try{
      const result=await request('/api/local-files/drop/confirm',{method:'POST',body:JSON.stringify({files:pending.files,paths:pending.candidates.map(item=>item.path)}),signal:pending.controller.signal});
      if(!currentLocalDrop(pending))return;
      if(result?.status==='resolved'){acceptDroppedOriginals(result,pending);return;}
      pending.message=result?.message||'These originals were not linked. Locate the original files to continue.';
    }catch(error){if(currentLocalDrop(pending)&&error.name!=='AbortError')pending.message='The original paths were not linked: '+error.message;}
    finally{if(currentLocalDrop(pending)){pending.working=false;renderLocalDrop();}}
  }
  async function locateDroppedOriginals(){
    const pending=localDrop.pending;if(!pending||pending.working||!currentLocalDrop(pending))return;
    if(pending.kind!=='folder'&&!pending.files?.length){pending.message='Drop these files again, or skip this batch and use Choose files.';renderLocalDrop();return;}
    pending.working=true;pending.picking=true;pending.message='Opening the Windows chooser…';
    const operation=beginLocalPicker({native:true,surface:'drop',pending,message:pending.message});pending.controller=operation.controller;renderLocalDrop();
    try{
      const folder=pending.kind==='folder';
      const result=await request(folder?'/api/local-files/pick':'/api/local-files/drop/pick',{method:'POST',body:JSON.stringify(folder?{kind:'folder',pickerId:operation.id,...(state.currentId?{sessionId:state.currentId}:{})}:{files:pending.files,pickerId:operation.id}),signal:operation.controller.signal});
      if(!currentLocalDrop(pending)||!currentLocalPicker(operation)||operation.cancelled)return;
      if(result?.status==='resolved'||folder&&!result?.cancelled&&Array.isArray(result?.items)&&result.items.length){acceptDroppedOriginals(result,pending);return;}
      pending.message=result?.message||'Selection cancelled. Locate the originals when ready, or cancel this drop.';
    }catch(error){if(currentLocalDrop(pending)&&!operation.cancelled)pending.message='The original files were not linked: '+error.message;}
    finally{if(!operation.closing){if(currentLocalDrop(pending)){pending.working=false;pending.picking=false;}finishLocalPicker(operation);}}
  }
  function bindLocalFileDrop(){
    const overlay=$('#file-drop-overlay'),hasFiles=transfer=>Array.from(transfer?.types||[]).includes('Files');
    const nativeInput=event=>event.target instanceof Element&&Boolean(event.target.closest('input[type="file"]'));
    const hide=()=>{localDrop.depth=0;if(overlay)overlay.hidden=true;};
    document.addEventListener('dragenter',event=>{if(!hasFiles(event.dataTransfer)||nativeInput(event))return;event.preventDefault();localDrop.depth++;if(overlay&&dropChatAvailable()&&!state.streaming&&!state.submitting&&!localDrop.cancellingAll)overlay.hidden=false;});
    document.addEventListener('dragover',event=>{if(!hasFiles(event.dataTransfer)||nativeInput(event))return;event.preventDefault();event.dataTransfer.dropEffect=dropChatAvailable()&&!state.streaming&&!state.submitting&&!localDrop.cancellingAll?'copy':'none';});
    document.addEventListener('dragleave',event=>{if(!hasFiles(event.dataTransfer))return;localDrop.depth=Math.max(0,localDrop.depth-1);if(!localDrop.depth||!event.relatedTarget)hide();});
    document.addEventListener('dragend',hide);window.addEventListener('blur',hide);
    document.addEventListener('drop',event=>{
      hide();if(nativeInput(event))return;
      const transfer=event.dataTransfer;if(!transfer)return;
      // Read the drag data synchronously, before its protected store closes.
      const fileDrop=hasFiles(transfer),files=Array.from(transfer.files||[]),items=Array.from(transfer.items||[]);
      const entries=items.filter(item=>item.kind==='file').map(item=>{let entry;try{entry=item.webkitGetAsEntry?.();}catch{}return {directory:entry?.isDirectory===true,file:item.getAsFile?.(),name:entry?.name};});
      const directories=entries.filter(item=>item.directory),directory=directories.length>0;
      const paths=fileDrop&&files.length&&files.every(file=>localDropPaths(file.path).length===1)?files.map(file=>localDropPaths(file.path)[0]):!fileDrop?localDropPaths(transfer.getData('text/uri-list')||transfer.getData('text/plain')):[];
      if(!fileDrop&&!paths.length)return;
      event.preventDefault();
      if(!dropChatAvailable()){showToast('Open the chat to drop original files.');return;}
      if(state.streaming||state.submitting||localDrop.cancellingAll){showToast('Finish the current response before dropping more files.');return;}
      if(paths.length){void chooseLocalFiles('files',paths);return;}
      if(!files.length&&!directory){showToast('The browser did not provide these files. Use Local files → Choose files.');return;}
      if(directory){
        const regular=entries.filter(item=>!item.directory&&item.file).map(item=>item.file);
        if(regular.length)void receiveDroppedFiles(regular);
        for(const item of directories)void receiveDroppedFiles([item.file||{name:item.name||'Original folder'}],{directory:true});
      }else void receiveDroppedFiles(files);
    });
    $('#file-drop-confirm')?.addEventListener('click',()=>void confirmDroppedOriginals());
    $('#file-drop-locate')?.addEventListener('click',()=>void locateDroppedOriginals());
    $('#file-drop-cancel')?.addEventListener('click',()=>{if(localPicker.active?.pending===localDrop.pending)void cancelLocalPicker();else clearLocalDrop();});
    $('#local-files-add-more')?.addEventListener('click',()=>void chooseLocalFiles('files'));
    $('#local-files-cancel-all')?.addEventListener('click',()=>void cancelAllLocalSelections());
    $('#local-picker-cancel')?.addEventListener('click',()=>void cancelLocalPicker());
    $('#local-picker-path')?.addEventListener('click',event=>{event.stopPropagation();void useOriginalPathEntry();});
    $('#local-picker-dismiss')?.addEventListener('click',()=>{if(localPicker.notice?.retryId){showToast('Retry closing the chooser before continuing queued selections.');return;}localPicker.notice=null;renderLocalPicker();void advanceLocalSelectionQueue();});
    $('#local-picker-retry')?.addEventListener('click',()=>{const notice=localPicker.notice;if(notice?.retryId)void cancelLocalPicker({id:notice.retryId,owner:localPickerOwner(),native:true,surface:'picker',controller:new AbortController(),message:'Closing the Windows chooser…',closing:false,cancelled:true});});
    document.addEventListener('keydown',event=>{if(event.key==='Escape'){hide();if(localPicker.active){event.preventDefault();void cancelLocalPicker();}else if(localDrop.pending){event.preventDefault();clearLocalDrop();}}});
  }
  function localResultLinks(actions,context){
    const items=Array.isArray(actions)?actions:[],seen=new Set(),view=document.createElement('div');view.className='local-result-links';view.setAttribute('aria-label','Created or edited local files');
    items.forEach((action,actionIndex)=>{
      const builtUnverified=action.artifactVerified===true&&action.buildSucceeded===true&&action.artifacts?.length;
      if(!builtUnverified&&(action.success!==true||action.error||action.recoverable||action.noOp))return;
      const writes=action.kind==='write'||['site_create','site_write','site_patch','site_clone','site_import_source','file_write','local_file_write','local_file_patch'].includes(action.tool);
      const pythonWorking=action.tool==='python_run'&&typeof action.workspace==='string'&&action.workspace.trim();
      if(!writes&&!action.artifacts?.length&&!pythonWorking)return;
      const target=action.savedTo||action.workspaceFile||action.artifacts?.[0]?.savedTo||action.artifacts?.[0]?.path||(action.project?`${action.project}/${action.file||''}`:action.file)||(pythonWorking?action.workspace:'');
      if(!target||seen.has(target))return;seen.add(target);
      const link=document.createElement('a');link.href='#';link.className='local-result-link';const name=String(target).split(/[\\/]/).filter(Boolean).pop();const label=builtUnverified&&action.functionalityVerified!==true?'Built · unverified · Show in Explorer':pythonWorking?'Open working folder':action.file||action.artifacts?.length?'Show in Explorer':'Open folder';link.append(icon('external'),document.createTextNode(`${label}${name&&!pythonWorking?' · '+name:''}`));link.title=String(target);
      link.addEventListener('click',event=>{event.preventDefault();revealLocalFile({...context,actionIndex},link);});view.append(link);
    });
    return view.childElementCount?view:null;
  }
  window.VantaLocalFiles={resultLinks:localResultLinks};
  const teamLocalFileResults=new Map();

  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${id}`);
    svg.appendChild(use);
    return svg;
  }

  function showToast(message) {
    clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.hidden = false;
    state.toastTimer = setTimeout(() => { els.toast.hidden = true; }, 4500);
  }

  const feedbackRatings = new Map();
  const feedbackBusy = new Set();
  const feedbackAttempts = new Map();
  function feedbackKey(target) {
    return target.source === 'team' ? `team:${target.taskId}:${target.agentRole}` : `chat:${target.sessionId}:${target.messageId}`;
  }

  function rememberFeedback(summary, fallback, force = false) {
    if (!summary || typeof summary !== 'object') return;
    const value = { ...fallback, ...summary };
    if (!['up','down','edit'].includes(value.rating)) return;
    if (value.source === 'team' && value.taskId && value.agentRole || value.source === 'chat' && value.sessionId && value.messageId) {
      const key = feedbackKey(value), previous = feedbackRatings.get(key);
      const nextTime = Date.parse(value.timestamp), previousTime = Date.parse(previous?.timestamp);
      if (!force && previous && Number.isFinite(previousTime) && Number.isFinite(nextTime) && (nextTime < previousTime || nextTime === previousTime && value.id !== previous.id)) return;
      feedbackRatings.set(key,value);
    }
  }

  function syncFeedbackControls(key) {
    const saved = feedbackRatings.get(key);
    for (const panel of document.querySelectorAll('.feedback-controls')) {
      if (panel.dataset.feedbackKey !== key) continue;
      for (const button of panel.querySelectorAll('button[data-feedback-rating]')) {
        const selected = saved?.rating === button.dataset.feedbackRating;
        button.setAttribute('aria-pressed', String(selected));
        button.classList.toggle('selected', selected);
        button.disabled = feedbackBusy.has(key) || selected && button.dataset.feedbackRating !== 'edit';
      }
      const status = panel.querySelector('.feedback-saved');
      if (status) {
        status.textContent = feedbackBusy.has(key) ? 'Saving…' : saved?.rating === 'edit' ? 'Correction saved' : saved ? 'Feedback saved' : '';
        status.title = saved?.note || '';
      }
    }
  }

  function feedbackIcon(kind) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d', kind === 'up' ? 'M7 10v10H3V10h4Zm0 0 4-7c2 0 3 1 2 4l-1 3h6c2 0 3 1 2 3l-2 6c0 1-1 1-2 1H7' : 'M7 14V4H3v10h4Zm0 0 4 7c2 0 3-1 2-4l-1-3h6c2 0 3-1 2-3l-2-6c0-1-1-1-2-1H7');
    svg.append(path); return svg;
  }

  function createFeedbackControls(target) {
    const key = feedbackKey(target);
    if (target.feedback) rememberFeedback(target.feedback,target);
    const panel = document.createElement('div'); panel.className = 'feedback-controls'; panel.dataset.feedbackKey = key;
    panel.setAttribute('role','group'); panel.setAttribute('aria-label','Rate or correct this assistant response');
    for (const [rating,label] of [['up','Helpful response'],['down','Unhelpful response'],['edit','Edit & Fix Response']]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'feedback-button'; button.dataset.feedbackRating = rating;
      button.setAttribute('aria-label',label); button.title = label;
      button.setAttribute('aria-pressed',String(feedbackRatings.get(key)?.rating === rating));
      button.classList.toggle('selected',feedbackRatings.get(key)?.rating === rating);
      button.disabled = feedbackBusy.has(key) || feedbackRatings.get(key)?.rating === rating && rating !== 'edit';
      if (rating === 'edit') button.append(icon('pencil'),document.createTextNode(label)); else button.append(feedbackIcon(rating));
      button.addEventListener('click',() => {
        if (rating === 'up') submitFeedback(target,'up').catch(error=>showToast(error.message));
        else openFeedbackDialog(target,rating);
      });
      panel.append(button);
    }
    const status = document.createElement('span'); status.className = 'feedback-saved'; status.setAttribute('aria-live','polite');
    const saved = feedbackRatings.get(key); status.textContent = feedbackBusy.has(key) ? 'Saving…' : saved?.rating === 'edit' ? 'Correction saved' : saved ? 'Feedback saved' : '';status.title = saved?.note || '';
    panel.append(status); return panel;
  }

  async function submitFeedback(target,rating,chosen,note='') {
    const key = feedbackKey(target);
    if (feedbackBusy.has(key)) return;
    const payload = { source:target.source,rating,note };
    if (target.source === 'team') { payload.taskId = target.taskId; payload.agentRole = target.agentRole; }
    else { payload.sessionId = target.sessionId; payload.messageId = target.messageId; }
    if (rating === 'edit') payload.chosen = chosen;
    const signature = JSON.stringify(payload);
    const existing = feedbackAttempts.get(key);
    payload.submissionId = existing?.signature === signature ? existing.id : crypto.randomUUID();
    feedbackAttempts.set(key,{signature,id:payload.submissionId});
    feedbackBusy.add(key); syncFeedbackControls(key);
    try {
      const result = await request('/api/feedback',{method:'POST',body:JSON.stringify(payload)});
      const summary = result.feedback || { ...payload,timestamp:new Date().toISOString() };
      rememberFeedback(summary,target,true); feedbackAttempts.delete(key);
      if (target.feedbackOwner) target.feedbackOwner.feedback = summary;
      if (result.stats || result.preferences) state.preferences = { ...(state.preferences || {}),stats:result.stats || result.preferences };
      renderPreferenceSettings();
      document.dispatchEvent(new CustomEvent('vanta:feedback-saved',{detail:{target:payload,feedback:summary}}));
      showToast(rating === 'edit' ? 'Correction saved as a preference pair. Original response retained.' : 'Feedback saved locally.');
      return summary;
    } finally {
      feedbackBusy.delete(key); syncFeedbackControls(key);
    }
  }

  function openFeedbackDialog(target,rating) {
    if (els.feedbackDialog.open) return;
    state.feedbackTarget = {target,rating};
    const editing = rating === 'edit';
    els.feedbackTitle.textContent = editing ? 'Edit & Fix Response' : 'What should improve?';
    els.feedbackDescription.textContent = editing ? 'Save your corrected answer as the preferred version. The original answer stays unchanged.' : 'Add an optional note so Vanta can learn what went wrong.';
    els.feedbackEditLabel.hidden = !editing; els.feedbackEdit.hidden = !editing; els.feedbackEdit.required = editing;
    els.feedbackEdit.value = editing ? String(feedbackRatings.get(feedbackKey(target))?.chosen || target.response || '') : '';
    els.feedbackNote.value = ''; els.feedbackError.hidden = true; els.feedbackError.textContent = '';
    els.feedbackSubmit.textContent = editing ? 'Save correction' : 'Save feedback'; els.feedbackSubmit.disabled = false; els.feedbackCancel.disabled = false;
    els.feedbackDialog.showModal();
    (editing ? els.feedbackEdit : els.feedbackNote).focus();
  }

  function renderPreferenceSettings() {
    const config = state.preferences || {}, stats = config.stats || {};
    const pairs = Number(stats.completePairs ?? stats.pairs) || 0, total = Number(stats.total) || 0;
    els.preferenceMemory.checked = config.memoryInjection === true;
    els.preferenceMemory.disabled = state.preferenceBusy;
    els.preferenceState.textContent = config.memoryInjection ? 'On' : 'Off';
    els.preferenceState.className = `state-pill ${config.memoryInjection ? 'online' : ''}`;
    $('#preference-total').textContent = total.toLocaleString(); $('#preference-pairs').textContent = pairs.toLocaleString();
    const format = els.preferenceFormat.value;
    els.preferenceExport.disabled = state.preferenceExportBusy || (format === 'raw' ? !total : !pairs);
    els.preferenceExportInfo.disabled = state.preferenceExportBusy || format === 'raw';
    els.preferenceExportStatus.textContent = pairs ? `${pairs.toLocaleString()} complete pairs ready · ${Math.max(0,total-pairs).toLocaleString()} thumbs-only or incomplete entries excluded from DPO.` : 'No complete preference pairs yet. Edit and fix a response to create a pair. Full log export keeps thumbs-only ratings.';
    if (stats.malformed) els.preferenceExportStatus.textContent += ` ${Number(stats.malformed).toLocaleString()} malformed log lines were skipped.`;
  }

  async function refreshPreferences() {
    if (state.preferenceBusy) return;
    try {
      state.preferences = await request('/api/preferences');
      for (const summary of state.preferences.latest || state.preferences.recent || []) { rememberFeedback(summary); if (summary.source) syncFeedbackControls(feedbackKey(summary)); }
      renderPreferenceSettings();
      els.preferenceStatus.textContent = 'Ratings are stored locally. Memory injection is optional and applies to future replies.';
    } catch (error) { els.preferenceStatus.textContent = `Preference settings unavailable: ${error.message}`; }
  }

  async function downloadPreferences(mapping = false) {
    if (state.preferenceExportBusy) return;
    state.preferenceExportBusy = true; renderPreferenceSettings();
    const format = els.preferenceFormat.value;
    const mappingFormat = format === 'llamafactory' ? 'llamafactory' : 'axolotl';
    try {
      const response = await fetch(mapping ? `/api/preferences/export-info?format=${mappingFormat}` : `/api/preferences/export?format=${format}`);
      if (!response.ok) { const error = await response.json().catch(()=>({})); throw new Error(error.error || `Export failed (${response.status})`); }
      const file = await response.blob();
      const supplied = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/)?.[1];
      const filename = supplied && /^[\w .-]+$/.test(supplied) ? supplied : mapping ? mappingFormat === 'llamafactory' ? 'dataset_info.json' : 'axolotl-preferences.yml' : `vanta-preferences-${format}.jsonl`;
      const url = URL.createObjectURL(file), link = document.createElement('a');link.href = url;link.download = filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      els.preferenceStatus.textContent = mapping ? 'Training field mapping downloaded. Use it with the exported preference dataset.' : `${format === 'raw' ? 'Full feedback log' : 'Complete preference pairs'} downloaded as JSONL.`;
    } catch (error) { els.preferenceStatus.textContent = error.message; }
    finally { state.preferenceExportBusy = false; renderPreferenceSettings(); }
  }

  window.VantaFeedback = { controls:createFeedbackControls,refresh:refreshPreferences };

  function renderRunControl(){
    const control=state.runControl||{state:'running'},paused=control.state==='paused',requested=control.state==='pause_requested';
    els.pause.hidden=!state.streaming;els.controlStatus.hidden=!state.streaming||!(paused||requested);
    els.pause.textContent=paused||requested?'Resume':'Pause';
    els.pause.setAttribute('aria-label',paused||requested?'Resume response':'Pause response');
    els.pause.title=paused?'Continue this run from the same point':requested?'Withdraw the pause request and keep running':'Pause after the current operation finishes';
    els.pause.disabled=state.runControlBusy===true||state.stopRequested===true||control.state==='finished';
    els.stop.disabled=state.stopRequested===true;
    els.controlStatus.textContent=paused?'Paused':requested?'Pausing…':'';
    els.controlStatus.title=control.message||'';
  }
  async function toggleRunPause(){
    if(!state.streaming||!state.currentId||state.runControlBusy||state.stopRequested)return;
    const action=['paused','pause_requested'].includes(state.runControl?.state)?'resume':'pause';
    state.runControlBusy=true;renderRunControl();
    try{const result=await request('/api/sessions/'+encodeURIComponent(state.currentId)+'/'+action,{method:'POST',body:'{}'});if((result.control?.revision??0)>=(state.runControl?.revision??0))state.runControl=result.control;}
    catch(error){showToast(error.message);}
    finally{state.runControlBusy=false;renderRunControl();}
  }
  function setBusy(busy) {
    state.streaming = busy;
    renderLocalFiles();if(busy)closeLocalFilesMenu();
    scheduleChatTeamRefresh();
    els.send.hidden = busy;
    els.stop.hidden = !busy;
    if(!busy)state.runControl=null;
    renderRunControl();
    els.modelSelect.disabled = busy;
    els.webToggle.disabled = busy;
    els.agentToggle.disabled = busy;
    els.runToggle.disabled = busy || !settings.agent;
    els.computerToggle.disabled = busy || !settings.agent;
    els.publishToggle.disabled = busy || !settings.agent;
    els.cloudRoute.disabled = busy;
    els.send.disabled = state.localFilesBusy || state.submitting || !canGenerate();
    els.input.placeholder = busy ? 'Generating a response…' : isOllamaCloudModel() ? 'Message your Ollama cloud model…' : 'Message your local AI…';
  }

  function cloudReady() {
    return state.cloud?.enabled === true && (state.cloud.keyConfigured === true || state.cloud.hasKey === true);
  }

  function canGenerate() {
    if (state.cloudMode === 'local' && isOllamaCloudModel()) return false;
    if (state.cloudMode === 'sol' || state.cloudMode === 'astra') return cloudReady();
    if (isStrataModel() || isLocalApiModel()) return modelRuntimeReady();
    if (isOllamaCloudModel()) return isOnline();
    return Boolean(isOnline() && state.selectedModel) || state.cloudMode !== 'local' && cloudReady();
  }

  function offlineModelMessage() {
    if(isLocalApiModel()&&!['sol','astra'].includes(state.cloudMode))return `Start the local ${localApiLabel()} API server, then check its connection in Local integrations.`;
    if (isStrataModel() && !['sol','astra'].includes(state.cloudMode)) return strataSetupStatus().detail;
    if (isOllamaCloudModel() && !['sol','astra'].includes(state.cloudMode)) {
      if (state.cloudMode === 'local') return 'Choose a local model for Local only routing and start Ollama.';
      return cloudReady() ? 'Start Ollama for the selected cloud model, or choose an OpenAI routing option.' : 'Start Ollama to connect to its cloud models.';
    }
    return cloudReady() && state.cloudMode !== 'local' ? 'Ollama is unavailable. Configured OpenAI routing can still answer.' : 'Start Ollama to chat with your local models.';
  }

  function generationUnavailableMessage() {
    if (isStrataModel() && !['sol','astra'].includes(state.cloudMode)) return strataSetupStatus().detail;
    return state.cloudMode === 'local' && isOllamaCloudModel()
      ? 'This model runs in Ollama Cloud. Choose a local model or change routing to Auto.'
      : 'Start Ollama and select a model, or configure and enable OpenAI fallback.';
  }

  function requestModel() { return state.selectedModel || 'qwen3:14b'; }

  function renderCloudControls(hydrate = false) {
    const config = state.cloud || {};
    const configured = config.keyConfigured === true || config.hasKey === true;
    if (hydrate || !state.cloudDirty) {
      els.cloudEnabled.checked = config.enabled === true;
      els.cloudBalancedModel.value = config.balancedModel || 'gpt-6.1-sol';
      els.cloudFlagshipModel.value = config.flagshipModel || 'gpt-6-astra';
    }
    els.cloudState.textContent = config.enabled ? configured ? 'Ready' : 'Needs key' : 'Off';
    els.cloudState.className = `state-pill ${config.enabled && configured ? 'online' : ''}`;
    els.cloudKeyStatus.textContent = configured ? config.keySource === 'environment' ? 'Key configured through the server environment.' : `Saved key configured · ${config.storage || 'encrypted on this PC'}` : 'No key is configured. Enter it here; Vanta never displays saved keys.';
    els.cloudClearKey.disabled = state.cloudBusy || !configured || config.keySource === 'environment';
    els.cloudSave.disabled = state.cloudBusy;
    for (const option of els.cloudRoute.options) {
      if (option.value === 'sol' || option.value === 'astra') option.disabled = !cloudReady();
    }
    if (!cloudReady() && ['sol','astra'].includes(state.cloudMode)) state.cloudMode = 'local';
    els.cloudRoute.value = state.cloudMode;
    const model = state.cloudMode === 'astra' ? config.flagshipModel || 'gpt-6-astra' : config.balancedModel || 'gpt-6.1-sol';
    const ollamaCloud = isOllamaCloudModel();
    const strata = isStrataModel(),lmstudio=isLocalApiModel();
    els.cloudRoute.querySelector('option[value="auto"]').textContent = ollamaCloud || strata || lmstudio ? 'Auto · selected model' : 'Auto · local first';
    const strataSetup = strata ? strataSetupStatus() : null;
    els.cloudRouteStatus.textContent = ['sol','astra'].includes(state.cloudMode) ? `${model} · this reply goes to OpenAI` : lmstudio ? `Local ${localApiLabel()} · runs on this PC` : strata ? modelRuntimeReady() ? 'Local Strata · runs on this PC · no cloud account' : `${strataSetup.label} · ${strataSetup.progress || 'local Strata unavailable'}` : state.cloudMode === 'local' ? ollamaCloud ? 'Choose a local model or switch routing to Auto to use Ollama Cloud.' : 'Local Ollama only · no cloud delegation' : ollamaCloud ? 'Ollama Cloud · internet and Ollama sign-in required' : cloudReady() ? 'Ollama first · cloud on demand' : 'Cloud fallback is off or needs a key';
    $('#routing-badge').textContent = ['sol','astra'].includes(state.cloudMode) ? 'OPENAI CLOUD' : lmstudio ? `LOCAL ${localApiLabel().toUpperCase()}` : strata ? 'LOCAL STRATA' : state.cloudMode === 'local' ? 'LOCAL ONLY' : ollamaCloud ? 'OLLAMA CLOUD' : 'LOCAL FIRST';
    els.offlineBanner.querySelector('span').textContent = offlineModelMessage();
    if (!state.streaming) els.input.placeholder = ollamaCloud ? 'Message your Ollama cloud model…' : 'Message your local AI…';
    const disclosure = $('.cloud-disclosure');
    if (disclosure) disclosure.textContent = 'Ollama cloud models use your Ollama account and send conversation and tool results to Ollama Cloud. OpenAI routing uses your OpenAI API key and sends them to OpenAI. Local Ollama, Basalt, LM Studio and Strata models process requests on this PC.';
    const usage = config.usage || {};
    const number = value => Math.max(0, Number(value) || 0).toLocaleString();
    $('#cloud-usage-requests').textContent = number(usage.requests);
    $('#cloud-usage-input').textContent = number(usage.inputTokens);
    $('#cloud-usage-output').textContent = number(usage.outputTokens);
    $('#cloud-usage-cached').textContent = number(usage.cachedInputTokens);
    $('#cloud-usage-reasoning').textContent = number(usage.reasoningTokens);
    const models = Array.isArray(usage.byModel) ? usage.byModel.map(item => [item.model || 'API model', item]) : Object.entries(usage.byModel || {});
    $('#cloud-usage-models').textContent = models.length ? models.map(([name, counts]) => `${name}: ${number(counts.requests)} calls · ${number(counts.inputTokens)} in / ${number(counts.outputTokens)} out`).join('\n') : 'No API calls recorded.';
    els.send.disabled = state.streaming || state.localFilesBusy || state.submitting || !canGenerate();
    renderRuntimeConnection();
    renderPerformanceHint();
    document.dispatchEvent(new CustomEvent('vanta-models-updated'));
  }

  function hostingText(value,secret='') {
    let text=typeof value==='string'?value:typeof value?.message==='string'?value.message:'';
    if(secret)text=text.replaceAll(secret,'[redacted]');
    return text.slice(0,1600);
  }

  function hostingView(value,secret='') {
    const source=value&&typeof value==='object'?value:{};
    const permissionSource=source.permissions&&typeof source.permissions==='object'&&!Array.isArray(source.permissions)?source.permissions:null;
    const permissions=permissionSource?Object.fromEntries(['pages','zones','dnsRecords'].map(name=>[name,permissionSource[name]===true?true:permissionSource[name]===false?false:null])):null;
    const capabilityErrors={};for(const name of ['pages','zones','dnsRecords']){const error=(source.capabilityErrors||source.permissionErrors)?.[name];if(error&&typeof error==='object')capabilityErrors[name]={message:hostingText(error.message,secret),requiredPermission:hostingText(error.requiredPermission,secret),httpStatus:Number.isSafeInteger(error.httpStatus)?error.httpStatus:null,code:hostingText(String(error.code??''),secret),apiErrors:Array.isArray(error.apiErrors)?error.apiErrors.slice(0,5).map(item=>({code:hostingText(String(item?.code??''),secret),message:hostingText(item?.message,secret).slice(0,500)})):[]};}
    const scope=source.dnsRecordsScope;
    return {enabled:source.enabled===true,hasToken:source.hasToken===true,accountId:hostingText(source.accountId),status:['unconfigured','verified','error'].includes(source.status)?source.status:'unconfigured',verifiedAt:typeof source.verifiedAt==='string'?source.verifiedAt:null,error:hostingText(source.error,secret),permissions,capabilityErrors,dnsRecordsScope:scope&&typeof scope==='object'?{probed:scope.probed===true,hostname:hostingText(scope.hostname,secret),zoneId:hostingText(scope.zoneId,secret),reason:hostingText(scope.reason,secret)}:null,projectCount:Number.isSafeInteger(source.projectCount)&&source.projectCount>=0?source.projectCount:null,wrangler:{installed:source.wrangler?.installed===true,version:hostingText(source.wrangler?.version)},supported:hostingText(source.supported)||'Cloudflare DNS and Pages',domainHint:hostingText(source.domainHint)||'example.com'};
  }

  function hostingPartiallyVerified(config=state.hosting){return config?.status==='verified'&&config.permissions&&Object.values(config.permissions).some(value=>value!==true);}

  function renderHostingPermissions(){
    if(!els.hostingPermissionsStatus)return;
    const config=state.hosting;
    if(!config?.permissions){els.hostingPermissionsStatus.textContent=config?.status==='verified'?'Token accepted. Individual read capabilities were not reported. Write permission is checked only by the requested operation.':'';return;}
    const lines=[];
    for(const [key,label] of [['pages','Pages listing'],['zones','Zones listing'],['dnsRecords','DNS records']]){
      const value=config.permissions[key];lines.push(label+' · '+(value===true?'read access verified':value===false?'permission missing':'not checked'));
      const error=config.capabilityErrors[key];if(error)lines.push([error.requiredPermission,error.httpStatus?'HTTP '+error.httpStatus:'',error.code?'code '+error.code:'',error.message].filter(Boolean).join(' · '));
      for(const apiError of error?.apiErrors||[])if(apiError.message&&apiError.message!==error.message)lines.push([apiError.code?'API '+apiError.code:'API error',apiError.message].filter(Boolean).join(' · '));
    }
    if(config.dnsRecordsScope?.hostname)lines.push('DNS scope · '+config.dnsRecordsScope.hostname);
    if(config.dnsRecordsScope?.reason)lines.push(config.dnsRecordsScope.reason);
    lines.push('Read checks do not verify write permission.');els.hostingPermissionsStatus.textContent=lines.join('\n');
  }

  function hostingNotice(text,kind='') {
    if(!els.hostingConfigStatus)return;
    els.hostingConfigStatus.textContent=text;
    if(kind)els.hostingConfigStatus.dataset.state=kind;else delete els.hostingConfigStatus.dataset.state;
  }

  function renderHostingControls() {
    if(!els.hostingForm)return;
    const config=state.hosting,configured=config?.hasToken===true,verified=configured&&config?.status==='verified',partial=hostingPartiallyVerified(config),hasError=config?.status==='error'||els.hostingConfigStatus.dataset.state==='error';
    if(config&&!state.hostingDirty){els.hostingEnabled.checked=config.enabled;els.hostingAccountId.value=config.accountId;}
    els.hostingState.textContent=state.hostingBusy?'Checking':state.hostingDirty?'Unsaved':hasError?'Needs attention':!config?'Checking':!config.enabled?'Off':verified?partial?'Partially verified':'Verified':configured?'Needs verification':'Needs token';
    els.hostingState.className=`state-pill ${verified&&config.enabled&&!state.hostingBusy&&!state.hostingDirty&&!hasError?partial?'warning':'online':''}`;
    els.hostingKeyStatus.textContent=configured?'A Cloudflare token is saved. Leave the field blank to keep it. Saved tokens are never displayed.':'No Cloudflare token is saved. Enter one here to connect your account.';
    for(const field of [els.hostingEnabled,els.hostingAccountId,els.hostingApiToken])field.disabled=state.hostingBusy;
    els.hostingSave.disabled=state.hostingBusy;
    els.hostingVerify.disabled=state.hostingBusy||!configured||state.hostingDirty;
    els.hostingVerify.title=state.hostingDirty?'Save your edits first to verify the new connection.':'Verify the saved Cloudflare account and token.';
    els.hostingRemoveKey.disabled=state.hostingBusy||!configured;
    els.hostingRuntimeStatus.textContent=!config?'Pages runner status has not been checked.':config.wrangler.installed?`Pages runner · Wrangler${config.wrangler.version?' '+config.wrangler.version:''} installed`:'Pages runner · Wrangler is not installed. Domain and DNS tools use the saved API connection.';
    const parts=[];
    if(verified){const at=Date.parse(config.verifiedAt);parts.push(Number.isFinite(at)?'Connection verified '+new Date(at).toLocaleString():'Connection verified');}
    if(config?.projectCount!==null&&config?.projectCount!==undefined)parts.push(`${config.projectCount} Pages project${config.projectCount===1?'':'s'}`);
    els.hostingAccountStatus.textContent=parts.join(' · ');
    els.hostingDomainHint.textContent=config?.domainHint||'example.com';
    renderHostingPermissions();
    if(els.hostingDiagnose){els.hostingDiagnose.disabled=state.hostingBusy||state.hostingDiagnosticBusy||state.hostingDirty;els.hostingDiagnose.textContent=state.hostingDiagnosticBusy?'Checking…':'Diagnose domain';els.hostingDiagnose.title=state.hostingDirty?'Save your connection edits first.':'Read DNS, delegation and saved Cloudflare access. This makes no account changes.';}
    if(els.hostingDiagnoseHostname)els.hostingDiagnoseHostname.disabled=state.hostingDiagnosticBusy;
  }

  function currentHostingNotice() {
    const config=state.hosting;
    if(config?.status==='error')return hostingNotice(config.error||'Cloudflare could not verify the saved connection.','error');
    if(config?.hasToken&&hostingPartiallyVerified(config))return hostingNotice('Cloudflare accepted the saved token for some read operations. Verification is partial; review the capability details below. Write access is not verified.'+(config.enabled?'':' Cloudflare tools are off.'),'warning');
    if(config?.hasToken&&config.status==='verified')return hostingNotice(config.enabled?'Cloudflare accepted the saved token for this account. Domain and publishing actions start only when requested.':'Cloudflare accepted the saved token for this account. Cloudflare tools are off.','success');
    hostingNotice(config?.hasToken?'A token is saved. Verify the connection before using Cloudflare tools.':'Add your Cloudflare account and token, then save and verify.');
  }

  async function refreshHosting(force=false) {
    if(!els.hostingForm||state.hostingBusy||state.hostingLoading&&!force)return;
    const version=++state.hostingReadVersion;state.hostingLoading=true;
    try{
      const result=await request('/api/hosting/cloudflare');
      if(version!==state.hostingReadVersion||state.hostingBusy)return;
      state.hosting=hostingView(result);if(!state.hostingDirty)currentHostingNotice();renderHostingControls();
    }catch(error){
      if(version===state.hostingReadVersion&&!state.hostingBusy){hostingNotice('Cloudflare settings unavailable: '+hostingText(error.message),'error');if(!state.hosting)els.hostingState.textContent='Unavailable';}
    }finally{if(version===state.hostingReadVersion)state.hostingLoading=false;}
  }

  async function mutateHosting(action) {
    if(!els.hostingForm||state.hostingBusy)return;
    const token=action==='save'?els.hostingApiToken.value.trim():'';
    const payload=action==='save'?{enabled:els.hostingEnabled.checked,accountId:els.hostingAccountId.value.trim(),...(token?{apiToken:token}:{})}:{};
    // Credentials remain only in the password field and this outgoing local
    // request. Clear the field before awaiting; never copy it to app settings.
    els.hostingApiToken.value='';
    invalidateHostingDiagnosis();state.hostingBusy=true;state.hostingLoading=false;++state.hostingReadVersion;
    hostingNotice(action==='remove'?'Removing the saved Cloudflare token…':'Checking the Cloudflare account and token…','working');renderHostingControls();
    try{
      const result=await request(action==='remove'?'/api/hosting/cloudflare/token':action==='verify'?'/api/hosting/cloudflare/verify':'/api/hosting/cloudflare',{method:action==='remove'?'DELETE':'POST',...(action==='remove'?{}:{body:JSON.stringify(payload)})});
      state.hosting=hostingView(result,token);state.hostingDirty=false;
      if(action==='remove')hostingNotice('Saved Cloudflare token removed. Cloudflare tools are off.','success');
      else if(state.hosting.hasToken&&hostingPartiallyVerified(state.hosting))hostingNotice('Cloudflare accepted the '+(action==='save'?'token. Settings saved.':'saved token.')+' Verification is partial; review missing or unchecked read permissions below. Write access is not verified.'+(state.hosting.enabled?'':' Cloudflare tools are off.'),'warning');
      else if(state.hosting.hasToken&&state.hosting.status==='verified')hostingNotice(action==='save'?`Cloudflare accepted the token for this account. Settings saved.${state.hosting.enabled?'':' Cloudflare tools are off.'}`:`Cloudflare accepted the saved token for this account.${state.hosting.enabled?'':' Cloudflare tools are off.'}`,'success');
      else hostingNotice(state.hosting.error||'The connection was not verified. Check the account and token permissions.','error');
    }catch(error){
      hostingNotice((action==='save'?'Cloudflare did not accept these settings: ':action==='verify'?'Saved Cloudflare connection verification failed: ':'Could not remove the saved Cloudflare token: ')+hostingText(error.message,token),'error');
    }finally{state.hostingBusy=false;renderHostingControls();}
  }

  function invalidateHostingDiagnosis(){
    ++state.hostingDiagnosticVersion;state.hostingDiagnosticController?.abort();state.hostingDiagnosticController=null;state.hostingDiagnosticBusy=false;
    if(els.hostingDiagnosis){els.hostingDiagnosis.replaceChildren();delete els.hostingDiagnosis.dataset.state;const note=document.createElement('p');note.textContent='Run a read-only domain check to see the remaining migration steps.';els.hostingDiagnosis.append(note);}
  }

  function renderHostingDiagnosis(value){
    if(!els.hostingDiagnosis)return;
    const result=value&&typeof value==='object'?value:{},panel=els.hostingDiagnosis;panel.replaceChildren();panel.dataset.state=result.status==='ready'?'success':'warning';
    const line=(label,text)=>{if(!text)return;const row=document.createElement('p'),title=document.createElement('strong');title.textContent=label+' · ';row.append(title,document.createTextNode(hostingText(String(text))));panel.append(row);};
    const names=value=>Array.isArray(value)?value.filter(item=>typeof item==='string').slice(0,12).join(', '):'';
    line('Domain',result.hostname||els.hostingDiagnoseHostname?.value);
    line('Check',result.message||result.status||'No status was reported.');
    if(result.zone)line('Cloudflare zone',result.zone.active===true?'active':result.zone.status||'activation not verified');
    const delegation=result.delegation||{};
    line('Assigned Cloudflare nameservers',names(delegation.assigned)||names(result.zone?.nameservers)||'not reported');
    line('Observed DNS nameservers',names(delegation.observed)||names(result.publicDNS?.answers?.NS)||'not available');
    if(delegation.registryNameservers?.length)line('Registry nameservers (RDAP)',names(delegation.registryNameservers)+' · registry observation, not proof of working DNS');
    line('DNS delegation',delegation.verified===true?'verified against assigned nameservers':delegation.matches===true?'nameservers match; activation still needs verification':delegation.observationAvailable===false?'DNS observation unavailable; takeover is unverified':'takeover is unverified');
    const records=result.dnsRecords;
    if(records)line('DNS record access',records.accessible===true?'read access verified':records.status==='needs_permission'||records.httpStatus===403?'permission missing'+(records.requiredPermission?' · '+records.requiredPermission:''):'not verified');
    if(records?.message)line('DNS permission detail',records.message);
    const security=result.dnssec;
    line('Cloudflare DNSSEC',security?.dnssec?.status||security?.status||'not checked');
    if(security?.message)line('DNSSEC detail',security.message);
    const ds=result.publicDNS?.answers?.DS;
    if(result.publicDNS?.errors?.DS)line('Public DS records','unavailable; lookup failed');
    else if(Array.isArray(ds))line('Public DS records',ds.length?ds.slice(0,6).map(record=>typeof record==='string'?record:record?.data||[record?.keyTag,record?.algorithm,record?.digestType,record?.digest].filter(value=>value!==undefined).join(' ')).filter(Boolean).join('; '):'none reported by this lookup');
    for(const [type,error] of Object.entries(result.publicDNS?.errors||{}).slice(0,12))line(type+' lookup error',[error?.code,error?.status,error?.message].filter(value=>value!==undefined&&value!=='').join(' · '));
    const registration=result.registration||delegation.registry||{};
    if(registration.registrarName)line('Current registrar',registration.registrarName);
    if(typeof registration.transferLocked==='boolean')line('Registration transfer lock',registration.transferLocked?'on; this is separate from changing nameservers':'not reported as locked');
    if(typeof registration.delegationSigned==='boolean')line('Registry DNSSEC delegation',registration.delegationSigned?'signed delegation reported; DNS validation still needs checking':'no signed delegation reported');
    line('Registrar transfer',result.registrarTransferVerified===true?'verified by the backend':'not completed; changing DNS and hosting does not move the registration');
    line('Website hosting',result.hostingVerified===true?'verified by the backend':'not verified by this DNS check');
    const list=(title,items)=>{if(!Array.isArray(items)||!items.length)return;const heading=document.createElement('strong');heading.textContent=title;const ul=document.createElement('ul');for(const item of items.slice(0,15)){const text=typeof item==='string'?item:[item?.message,item?.requiredPermission].filter(Boolean).join(' · ');if(!text)continue;const li=document.createElement('li');li.textContent=hostingText(text);ul.append(li);}if(ul.childNodes.length)panel.append(heading,ul);};
    list('Needs attention',result.blockers);list('Observations',result.warnings);list('Next steps',result.nextSteps);
  }

  async function diagnoseHosting(){
    if(!els.hostingDiagnosis||state.hostingDiagnosticBusy||state.hostingBusy||state.hostingDirty)return;
    const hostname=els.hostingDiagnoseHostname.value.trim(),version=++state.hostingDiagnosticVersion,controller=new AbortController();
    state.hostingDiagnosticController=controller;state.hostingDiagnosticBusy=true;els.hostingDiagnosis.replaceChildren();const note=document.createElement('p');note.textContent='Checking the saved connection, domain delegation and DNSSEC…';els.hostingDiagnosis.append(note);els.hostingDiagnosis.dataset.state='working';renderHostingControls();
    try{
      const result=await request('/api/hosting/cloudflare/diagnose',{method:'POST',body:JSON.stringify({hostname}),signal:controller.signal});
      if(version!==state.hostingDiagnosticVersion)return;
      renderHostingDiagnosis(result);
      // The domain probe may refine the saved permission scope. Read that
      // sanitized state once; a routine dashboard refresh never runs a probe.
      await refreshHosting(true);
    }catch(error){
      if(version!==state.hostingDiagnosticVersion)return;
      els.hostingDiagnosis.replaceChildren();const message=document.createElement('p');message.textContent='Domain check failed: '+hostingText(error.message);els.hostingDiagnosis.append(message);els.hostingDiagnosis.dataset.state='error';
    }finally{if(version===state.hostingDiagnosticVersion){state.hostingDiagnosticBusy=false;state.hostingDiagnosticController=null;renderHostingControls();}}
  }

  async function refreshCloud(hydrate = false) {
    if (state.cloudBusy) return;
    try {
      state.cloud = await request('/api/cloud');
      renderCloudControls(hydrate);
    } catch (error) {
      els.cloudConfigStatus.textContent = `OpenAI settings unavailable: ${error.message}`;
    }
  }

  async function saveCloudSettings(clearKey = false) {
    if (state.cloudBusy) return;
    state.cloudBusy = true;
    renderCloudControls();
    const payload = clearKey ? { clearKey: true } : {
      enabled: els.cloudEnabled.checked,
      balancedModel: els.cloudBalancedModel.value.trim(),
      flagshipModel: els.cloudFlagshipModel.value.trim(),
    };
    // The key exists only in this form field and the outgoing local request.
    // It is never copied to settings, localStorage, a message, or status text.
    if (!clearKey && els.cloudApiKey.value.trim()) payload.apiKey = els.cloudApiKey.value.trim();
    try {
      state.cloud = await request('/api/cloud', { method: 'POST', body: JSON.stringify(payload) });
      els.cloudApiKey.value = '';
      state.cloudDirty = false;
      els.cloudConfigStatus.textContent = clearKey ? 'Saved key removed. Environment keys, if present, remain managed by the server.' : 'Settings saved. Checking whether OpenAI accepts the configured key…';
      renderCloudControls(true);
      if (!clearKey && (state.cloud.keyConfigured === true || state.cloud.hasKey === true)) {
        try {
          const verification = await request('/api/cloud/verify-key', { method: 'POST', body: '{}' });
          const messages = {
            accepted: 'OpenAI accepted the API key. Settings are saved; local models remain the default in Auto routing.',
            rejected: 'Settings are saved, but OpenAI rejected the API key. Check the key and save it again.',
            restricted: 'Settings are saved. OpenAI recognized the key but denied access; check its API project permissions.',
            rate_limited: 'Settings are saved. OpenAI could not verify the key because the API is rate limited. Try again shortly.',
            unavailable: 'Settings are saved, but OpenAI could not verify the key right now.'
          };
          els.cloudConfigStatus.textContent = messages[verification.status] || 'Settings are saved, but OpenAI could not verify the key right now.';
          els.cloudConfigStatus.dataset.state = verification.accepted ? 'success' : 'error';
        } catch (error) {
          els.cloudConfigStatus.textContent = `Settings are saved, but key verification failed: ${error.message}`;
          els.cloudConfigStatus.dataset.state = 'error';
        }
      }
    } catch (error) {
      els.cloudConfigStatus.textContent = `Could not save OpenAI settings: ${error.message}`;
    } finally {
      if (payload.apiKey) delete payload.apiKey;
      state.cloudBusy = false;
      renderCloudControls();
    }
  }

  function responseElapsedMs(message) {
    const startedAt = Number(message?._responseStartedAt);
    if (message?._streaming && Number.isFinite(startedAt)) return Math.max(0, Date.now() - startedAt);
    const recorded = Number(message?.responseDurationMs);
    if (Number.isFinite(recorded) && recorded >= 0) return recorded;
    const fallback = Number(message?._responseElapsedMs);
    return Number.isFinite(fallback) && fallback >= 0 ? fallback : null;
  }

  function formatResponseDuration(value) {
    const milliseconds = Math.max(0, Math.round(Number(value) || 0));
    if (milliseconds < 10_000) return `${(milliseconds / 1000).toFixed(1)}s`;
    const seconds = Math.floor(milliseconds / 1000);
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  }

  function updateResponseTiming(article, message) {
    let timing = article.querySelector('.response-timing');
    const elapsed = responseElapsedMs(message);
    if (elapsed === null) { timing?.remove(); return; }
    if (!timing) {
      timing = document.createElement('div');
      timing.className = 'response-timing';
      timing.setAttribute('aria-live', 'off');
      const body = article.querySelector('.message-body');
      article.insertBefore(timing, body?.nextSibling || null);
    }
    const stateName = message?._responseTimerState || message?.responseState;
    const label = message?._streaming ? 'Generating' : stateName === 'stopped' ? 'Stopped after' : stateName === 'interrupted' ? 'Interrupted after' : 'Response time';
    timing.textContent = `${label} · ${formatResponseDuration(elapsed)}`;
    timing.dataset.state = message?._streaming ? 'generating' : stateName || 'completed';
  }

  function startResponseTimer(message) {
    finishResponseTimer();
    message._responseStartedAt = Date.now();
    message._responseElapsedMs = 0;
    message._responseTimerState = 'generating';
    state.responseTimer = window.setInterval(() => {
      if (state.streamMessage !== message) return;
      message._responseElapsedMs = responseElapsedMs(message) || 0;
      const article = Array.from(els.messages.children).find(node => node.dataset.messageId === message.id);
      if (article) updateResponseTiming(article, message);
    }, 250);
  }

  function finishResponseTimer(message, stateName = 'completed') {
    if (state.responseTimer !== null) { window.clearInterval(state.responseTimer); state.responseTimer = null; }
    if (!message) return;
    const elapsed = responseElapsedMs(message);
    if (elapsed !== null) {
      message._responseElapsedMs = Math.round(elapsed);
      if (!Number.isFinite(Number(message.responseDurationMs))) message.responseDurationMs = Math.round(elapsed);
    }
    message._responseTimerState = stateName;
    if (!message.responseState) message.responseState = stateName;
    delete message._responseStartedAt;
  }

  function responseErrorText(error) {
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object') return String(error.message || error.detail || error.reason || 'The response could not finish.');
    return '';
  }

  function updateResponseRecovery(article, message) {
    let note = article.querySelector('.response-recovery');
    const recovery = message.recovery;
    if (recovery?.reason !== 'token_repeat_limit' || recovery.status !== 'recovered') { note?.remove(); return; }
    if (!note) {
      note = document.createElement('div'); note.className = 'message-stat response-recovery';
      note.setAttribute('role', 'status');
      article.append(note);
    }
    note.textContent = 'Recovered from model repetition';
    note.title = 'Vanta continued with the same model after one automatic recovery attempt. Completed tool actions were retained.';
  }

  function updateResponseError(article, message) {
    let panel = article.querySelector('.response-error');
    const text = responseErrorText(message.error);
    if (!text) { panel?.remove(); return; }
    if (!panel) {
      panel = document.createElement('div'); panel.className = 'response-error';
      const title = document.createElement('strong');
      const detail = document.createElement('p');
      panel.append(title, detail);
      const timing = article.querySelector('.response-timing');
      const body = article.querySelector('.message-body');
      const anchor = timing || body;
      article.insertBefore(panel, anchor?.nextSibling || null);
    }
    panel.querySelector('strong').textContent = message.responseState === 'stopped' ? 'Response stopped' : message.errorCode === 'LOCAL_FILE_CAPABILITY_REQUIRED' ? 'Supported input required' : 'Response interrupted';
    panel.querySelector('p').textContent = text;
  }

  document.addEventListener('vanta-integrations-updated',()=>refreshStatus());
  function isOnline() { return isLocalApiModel()?state.status?.localProviders?.[localApiLabel()==='Basalt'?'basalt':'lmstudio']?.online===true:Boolean(state.status?.ollama?.online); }

  function localDefaultModels(models) {
    return models.filter(model => {
      if (!model?.name || model.provider && model.provider !== 'ollama' || isOllamaCloudModel(model) || isStrataModel(model) || isLocalApiModel(model)) return false;
      if (Array.isArray(model.capabilities) && model.capabilities.length) return model.capabilities.includes('completion');
      const families=[model.details?.family,...(Array.isArray(model.details?.families)?model.details.families:[])].filter(value => typeof value === 'string');
      return !/(?:embed|bert|nomic-bert)/i.test([model.name,...families].join(' '));
    });
  }
  function installationDefaultModel() { const model=state.status?.ollama?.configuredDefaultModel;return validPerformanceModel(model)?model:''; }
  function defaultModelPreference() { return settings.defaultModel || installationDefaultModel(); }
  function configuredDefaultModel(models,preference=defaultModelPreference()) { return localDefaultModels(models).find(model => model.name?.toLowerCase() === preference.toLowerCase())?.name || ''; }
  function chooseNewChatModel(models) {
    if (!defaultModelPreference()) return chooseModel(models);
    const local = localDefaultModels(models),configured = configuredDefaultModel(models);
    return configured || local.find(model => model.name?.toLowerCase() === String(state.selectedModel).toLowerCase())?.name || chooseModel(local);
  }
  function chooseModel(models) {
    const names = models.map(model => model.name).filter(Boolean);
    const selected = names.find(name => name.toLowerCase() === String(state.selectedModel).toLowerCase());
    if (selected) return selected;
    const localNames = localDefaultModels(models).map(model => model.name).filter(Boolean);
    const preferred = PREFERRED_MODELS.map(name => localNames.find(local => local.toLowerCase() === name.toLowerCase())).find(Boolean);
    // Remote and large dedicated runtimes start with an explicit selection.
    return preferred || localNames[0] || '';
  }

  async function refreshStatus() {
    try { state.status = await request('/api/status'); }
    catch { state.status = { ollama: { online: false, models: [], loaded: [] }, gpu: null }; }
    const models = Array.isArray(state.status?.ollama?.models) ? state.status.ollama.models : [];
    const previous = state.selectedModel;
    selectModelPerformance(state.defaultModelPending ? chooseNewChatModel(models) : chooseModel(models));
    if (state.status?.ollama?.online) state.defaultModelPending = false;
    if (previous !== state.selectedModel) saveSettings();
    renderStatus();
    renderModelSelector(models);
    renderModelCard();
    renderCloudControls();
    renderComputerCapabilities();
    return state.status;
  }

  function renderRuntimeConnection() {
    const strata = isStrataModel(),lmstudio=isLocalApiModel();
    const online = strata ? modelRuntimeReady() : isOnline();
    const setupLabel = strata ? strataSetupStatus().label : '';
    els.offlineBanner.hidden = online;
    els.offlineBanner.querySelector('strong').textContent = strata ? `AtomicChat · ${setupLabel.toLowerCase()}` : lmstudio ? `${localApiLabel()} is offline` : 'Ollama is offline';
    els.offlineBanner.querySelector('span').textContent = offlineModelMessage();
    els.sidebarStatusDot.className = `status-dot ${online ? 'online' : 'offline'}`;
    els.sidebarStatusText.textContent = strata ? online ? 'Strata running' : `Strata · ${setupLabel.toLowerCase()}` : lmstudio ? `${localApiLabel()} ${online?'connected':'disconnected'}` : online ? 'Ollama connected' : 'Ollama disconnected';
    els.runtimeDot.className = `runtime-dot ${online ? 'online' : 'offline'}`;
    els.runtimeCaption.parentElement.querySelector('strong').textContent = strata ? 'Strata runtime' : lmstudio ? `${localApiLabel()} runtime` : 'Ollama runtime';
    els.runtimeCaption.textContent = strata ? online ? 'Local Strata running' : setupLabel : online ? 'Connected on localhost' : 'Runtime unavailable';
    els.systemState.textContent = strata ? setupLabel : online ? 'Connected' : 'Offline';
    els.systemState.className = `state-pill ${online ? 'online' : 'offline'}`;
  }

  function renderStatus() {
    renderRuntimeConnection();
    const gpu = state.status?.gpu;
    const hasGpu = gpu && (gpu.name || Number.isFinite(Number(gpu.memoryTotalMb)) && Number(gpu.memoryTotalMb) > 0);
    els.gpuName.textContent = hasGpu ? (gpu.name || 'NVIDIA GPU') : 'GPU data unavailable';
    if (hasGpu) {
      const total = Number(gpu.memoryTotalMb);
      const used = Number(gpu.memoryUsedMb);
      els.gpuVramText.textContent = Number.isFinite(total) && total > 0 && Number.isFinite(used) ? `${formatGb(used)} / ${formatGb(total)}` : '—';
      els.gpuVramBar.style.width = Number.isFinite(total) && total > 0 && Number.isFinite(used) ? `${Math.min(100, Math.max(0, (used / total) * 100))}%` : '0%';
      els.gpuUtil.textContent = gpu.utilizationPercent != null ? `${Math.round(Number(gpu.utilizationPercent))}%` : '—';
      els.gpuTemp.textContent = gpu.temperatureC != null ? `${Math.round(Number(gpu.temperatureC))}°C` : '—';
    } else {
      els.gpuVramText.textContent = '—'; els.gpuVramBar.style.width = '0%';
      els.gpuUtil.textContent = '—'; els.gpuTemp.textContent = '—';
    }
    const live = $('#gpu-live-label');
    if (live) { live.innerHTML = hasGpu ? '<span class="live-dot"></span> LIVE' : 'UNAVAILABLE'; }
    els.send.disabled = state.streaming || state.localFilesBusy || state.submitting || !canGenerate();
    const count = $('#agent-projects-count');
    if (count) count.textContent = state.status?.agent?.workspace ? `Files: ${state.status.agent.workspace} · ${state.status.agent.runningPreviews?.length || 0} local previews · ${state.status.agent.activePublicLinks?.length || 0} public links` : 'Projects stored locally';
    const perf=state.status?.performance;
    if (perf) {
      els.hardwareTelemetry.textContent = `${perf.inference.active}/${perf.inference.max} inference active · ${perf.teamParallel} team job slots · ${perf.buildWorkers} build workers`;
      const hardware = perf.detected;
      if (hardware && els.hardwareSummary) {
        els.hardwareSummary.textContent = `${hardware.cpu} · ${hardware.logicalCpuThreads} logical threads`;
        els.hardwareSummary.append(document.createElement('br'), document.createTextNode(`${hardware.totalRamGb} GB RAM · ${hardware.gpu || 'GPU telemetry unavailable'}${hardware.vramGb ? ` · ${hardware.vramGb} GB VRAM` : ''}`));
      }
    }
    renderPerformanceHint();

  }

  function renderModelSelector(models) {
    const previousOptions = Array.from(els.modelSelect.options).map(option => `${option.value}:${option.text}`).join('|');
    const nextOptions = [...(models.length && !state.selectedModel ? [':Choose a model · cloud requires internet'] : []), ...models.map(model => `${model.name}:${modelDisplayLabel(model)}`)].join('|');
    const emptyLabel = isOnline() ? 'No models installed' : 'Ollama offline';
    if (previousOptions !== nextOptions || !models.length && els.modelSelect.options[0]?.text !== emptyLabel) {
      els.modelSelect.replaceChildren();
      if (!models.length) {
        const option = new Option(emptyLabel, '');
        els.modelSelect.append(option);
      } else {
        if (!state.selectedModel) {
          const placeholder = new Option('Choose a model · cloud requires internet', '');
          placeholder.disabled = true;
          els.modelSelect.append(placeholder);
        }
        for (const model of models) els.modelSelect.append(new Option(modelDisplayLabel(model), model.name));
      }
    }
    els.modelSelect.value = state.selectedModel || '';
    renderDefaultModelSelector(models);
  }

  function renderDefaultModelSelector(models) {
    if (!els.defaultModel) return;
    const local = localDefaultModels(models),configured = configuredDefaultModel(models,settings.defaultModel),installation = installationDefaultModel(),effective = configuredDefaultModel(models);
    const choices = [{value:'',label:installation?'Use installation default':'Use last selected model'},...local.map(model => ({value:model.name,label:modelDisplayLabel(model)}))];
    if (settings.defaultModel && !configured) choices.push({value:settings.defaultModel,label:settings.defaultModel+' · unavailable',disabled:true});
    const signature = JSON.stringify(choices);
    if (els.defaultModel.dataset.options !== signature) {
      els.defaultModel.replaceChildren(...choices.map(choice => {const option=new Option(choice.label,choice.value);option.disabled=choice.disabled===true;return option;}));
      els.defaultModel.dataset.options = signature;
    }
    els.defaultModel.value = configured || settings.defaultModel;
    els.defaultModelStatus.textContent = settings.defaultModel && !configured
      ? 'Saved default is unavailable as a local Ollama model. It is kept for later; new chats use another installed local model when available. Existing chats keep their selected model.'
      : settings.defaultModel
        ? 'Used when starting Vanta or a new chat. Existing chats keep their own model. Changing this setting does not switch the active chat.'
        : installation
          ? `Installation default: ${modelDisplayLabel(effective || installation)}. ${effective?'Used at startup and for new chats.':'Currently unavailable as a local Ollama model; new chats use another installed local model when available.'} Existing chats keep their own model. Choose a model here to override this default in this browser.`
          : 'New chats keep the last selection. Choose an installed local Ollama model here to give new chats a separate default.';
  }

  function renderModelCard() {
    const model = (state.status?.ollama?.models || []).find(item => item.name === state.selectedModel);
    const loadedDetails = (state.status?.ollama?.loaded || []).find(item => (item.name || item.model) === state.selectedModel);
    const loaded = Boolean(loadedDetails)||['lmstudio','basalt'].includes(model?.provider)&&model.loaded===true;
    const cloud = model && isOllamaCloudModel(model);
    const atomic = model?.name?.toLowerCase() === ATOMIC_DEEPSEEK_MODEL.toLowerCase();
    const strata = isStrataModel(model);
    const strataReady = strata && modelRuntimeReady(model);
    const setup = strata ? strataSetupStatus(model) : null;
    els.modelName.textContent = model ? modelDisplayLabel(model) : 'No model selected';
    if (model) {
      const details = model.details || {};
      const parts = [details.parameter_size, details.family || details.families?.[0]].filter(Boolean);
      els.modelDescription.textContent = cloud ? 'Runs remotely through Ollama Cloud using your Ollama account. Requires internet and Ollama sign-in on this PC; OpenAI API keys are not used for this model. Project tools run on this PC.' : parts.length ? `${parts.join(' · ')} model, running locally.` : 'Installed and ready for local inference.';
      if (isLocalApiModel(model)) els.modelDescription.textContent=`Served locally by ${localApiLabel(model)}. Its runtime manages model loading, context and GPU placement; tools and project files stay in Vanta.`;
      if (atomic) els.modelDescription.textContent = 'AtomicChat Uncensored GSQ-RCO IQ1_M, served locally. Uses GPU, system RAM and the shared Engram weights. No cloud account is required.';
      if (model.name === 'huihui_ai/qwen3.5-abliterated:9b') els.modelDescription.textContent = 'Local abliterated Qwen3.5 9B with vision, tools and thinking. This smaller model leaves more GPU memory available for context on the RTX 5080.';
      if (model.name === 'huihui_ai/qwen3-abliterated:14b' || model.name === 'vanta-open:14b') els.modelDescription.textContent = 'Local abliterated Qwen3 14B with tools and thinking. Uses about 9 GB for quantized weights, plus memory for context and inference.';
      if (['qwen3.8:27b','huihui_ai/qwen3.8-abliterated:27b-q4_k_m'].includes(model.name.toLowerCase())) els.modelDescription.textContent = `${model.name.toLowerCase().includes('abliterated')?'Local abliterated':'Local'} Qwen3.8 27B with vision, tools and thinking. Its weights and inference buffers may use both GPU and system RAM. Auto context fits the task; the allocation below reports the loaded runtime.`;
      if (!cloud && ['qwen4:35b-a3b-q4_k_m','qwen3.8-flash-next:125b-a6b-q4_k_m'].includes(model.name.toLowerCase())) els.modelDescription.textContent = 'Local mixture-of-experts model with vision, tools and thinking. Total weights, context and inference buffers determine memory use; active parameters alone do not describe memory requirements. The allocation below reports the loaded runtime.';
      if (strata) els.modelDescription.textContent = strataReady ? 'AtomicChat Uncensored GSQ-RCO IQ1_M is running in local Strata. Inference uses this PC, system RAM and disk streaming; one request runs at a time. No cloud account is required.' : setup.detail;
      els.modelSize.textContent = strata && setup.progress && !strataReady ? setup.progress : cloud ? 'Remote' : model.size ? formatGb(model.size / 1048576) : '—';
      els.modelQuant.textContent = cloud ? 'Cloud managed' : details.quantization_level || '—';
    } else {
      els.modelDescription.textContent = isOnline() ? state.status?.ollama?.models?.length ? 'Choose a model in the chat selector. Ollama cloud models require internet and an Ollama sign-in.' : 'Install a model in Ollama to begin.' : 'Connect to Ollama to see your models.';
      els.modelSize.textContent = '—'; els.modelQuant.textContent = '—';
    }
    let placement='Loaded locally';
    const total=Number(loadedDetails?.size),vram=Number(loadedDetails?.size_vram);
    const hasTotal=Number.isFinite(total)&&total>0,hasVram=loadedDetails?.size_vram!==undefined&&loadedDetails?.size_vram!==null&&Number.isFinite(vram)&&vram>=0;
    if(loaded&&hasTotal&&hasVram)placement=vram===0?'CPU only':vram>=total*.995?'GPU resident':'GPU + RAM';
    els.modelLoaded.textContent = strata ? setup.label : cloud ? 'Ollama Cloud' : loaded ? atomic ? 'Loaded locally' : placement : (model ? 'Installed' : 'Unavailable');
    els.modelLoaded.className = `model-state${(strata ? strataReady : loaded && !cloud) ? ' loaded' : ''}`;
    if(els.modelAllocation){
      els.modelAllocation.hidden=!loaded||cloud||strata;
      const parts=[];
      if(hasVram)parts.push(`GPU allocation ${formatGb(vram/1048576)}`);
      if(hasTotal)parts.push(`total model allocation ${formatGb(total/1048576)}`);
      const context=Number(loadedDetails?.context_length);if(Number.isSafeInteger(context)&&context>0)parts.push(`loaded context ${context.toLocaleString()} tokens`);
      els.modelAllocation.textContent=parts.length?parts.join(' · '):'Runtime allocation details are not reported.';
    }
    renderPerformanceHint();
  }

  function renderPerformanceHint(){
    const perf=state.status?.performance,tuning=perf?.tuning;
    const automaticModels=perf?.automatic?.models,hasAutomaticModels=automaticModels&&typeof automaticModels==='object'&&!Array.isArray(automaticModels);
    const automatic=Object.entries(hasAutomaticModels?automaticModels:{}).find(([name])=>name.toLowerCase()===String(state.selectedModel).toLowerCase())?.[1];
    const provider=['sol','astra'].includes(state.cloudMode)?'openai':automatic?.provider||(isOllamaCloudModel()?'ollama-cloud':isStrataModel()?'strata':isLocalApiModel()?(localApiLabel()==='Basalt'?'basalt':'lmstudio'):'ollama');
    const modelLimit=Number(automatic?.modelContextLimit),modelLimitKnown=automatic?.contextLimitKnown===true&&Number.isSafeInteger(modelLimit)&&modelLimit>0;
    if(settings.num_ctx==='max'&&els.contextValue)els.contextValue.textContent=provider==='ollama'&&modelLimitKnown?`Maximum · ${modelLimit.toLocaleString()} tokens`:'Maximum · model limit';
    const contextHint=()=>settings.num_ctx==='adaptive'?'Adaptive context fits the request and grows to the model limit when needed; larger requests may require RAM offload.':settings.num_ctx==='max'
      ?(modelLimitKnown?`Maximum context requests this model's reported limit: ${modelLimit.toLocaleString()} tokens.`:'Maximum context selected; the model limit is not reported yet. Vanta uses a fallback context until the runtime reports that limit.')+' Larger context can use more RAM/VRAM and slow generation.'
      :settings.num_ctx==='auto'?'Auto context fits the actual request, including tools and images.':`Requested context: ${settings.num_ctx.toLocaleString()} tokens.`;
    if(settings.automaticPerformance){
      const measured=!hasAutomaticModels&&tuning?.available===true&&tuning?.hardwareMatched===true?Object.entries(tuning.models||{}).find(([name])=>name.toLowerCase()===String(state.selectedModel).toLowerCase())?.[1]:null;
      const threads=Number(automatic?.num_thread??measured?.num_thread),valid=Number.isSafeInteger(threads)&&threads>=1&&threads<=32,source=automatic?.source||(measured?'measured':'estimated');
      const option=els.cpuThreads?.querySelector('option[value="auto"]');
      if(option)option.textContent=provider==='ollama'&&valid?`Auto · ${source==='measured'?'measured':'estimated'} ${threads} threads for this model`:provider==='ollama'?'Auto · runtime selected for this model':'Auto · provider managed';
      if(!els.performanceHint)return;
      if(provider!=='ollama'){
        els.performanceHint.textContent=['lmstudio','basalt'].includes(provider)?`${provider==='basalt'?'Basalt':'LM Studio'} manages local model loading, GPU placement and context. Vanta does not send Ollama-specific tuning settings to this backend.`:provider==='strata'?'Automatic model settings are on. The local Strata backend manages its runner resources; Vanta keeps its dedicated runtime configuration.':'Automatic model settings are on. The cloud provider manages inference resources; local CPU and GPU controls do not tune this model.';
        return;
      }
      const pieces=['Automatic settings follow the selected model on every switch.'];
      pieces.push(valid?`${source==='measured'?'Measured':'Estimated'} CPU setting: ${threads} threads.`:'The local runtime selects CPU threads for this model; no matching benchmark is assumed.');
      const batch=Number(automatic?.num_batch??measured?.num_batch);if(Number.isSafeInteger(batch)&&batch>0)pieces.push(`Prompt batch setting: ${batch}.`);
      pieces.push('GPU placement is automatic. '+contextHint());
      const limit=Number(automatic?.autoContextLimit);if(settings.num_ctx==='auto'&&Number.isSafeInteger(limit)&&limit>0)pieces.push(`Auto fit context cap: ${limit.toLocaleString()} tokens.`);
      if(typeof automatic?.summary==='string'&&automatic.summary.trim())pieces.push(automatic.summary.slice(0,500));
      els.performanceHint.textContent=pieces.join(' ');return;
    }
    if(provider!=='ollama'&&els.performanceHint){els.performanceHint.textContent=['lmstudio','basalt'].includes(provider)?`${provider==='basalt'?'Basalt':'LM Studio'} manages local model loading, GPU placement and context. Vanta does not send Ollama-specific tuning settings to this backend.`:provider==='strata'?'Manual choices are saved for this model. The local Strata backend manages its own runner resources.':'Manual choices are saved for this model. The cloud provider manages inference resources; local CPU and GPU controls do not tune this model.';return;}
    const measured=hasAutomaticModels?(automatic?.source==='measured'?automatic:null):tuning?.available===true&&tuning?.hardwareMatched===true?Object.entries(tuning.models||{}).find(([name])=>name.toLowerCase()===String(state.selectedModel).toLowerCase())?.[1]:null;
    const measuredThreads=Number(measured?.num_thread),matchingMeasurement=Number.isSafeInteger(measuredThreads)&&measuredThreads>=1&&measuredThreads<=32;
    const validMeasured=matchingMeasurement&&settings.num_gpu==='auto';
    const autoThreads=els.cpuThreads?.querySelector('option[value="auto"]'),fallback=Number(perf?.profiles?.['rtx-4k']?.num_thread);
    if(autoThreads)autoThreads.textContent=validMeasured?`Auto · measured ${measuredThreads} threads for this model`:Number.isSafeInteger(fallback)&&fallback>0?`Detected default (${fallback} threads)`:'Detected default';
    if(!els.performanceHint)return;
    const pieces=[];
    if(validMeasured){
      pieces.push(settings.num_thread==='auto'?`Auto CPU uses the measured ${measuredThreads}-thread setting for this model.`:`Manual CPU setting: ${settings.num_thread} threads. The measured recommendation is ${measuredThreads}.`);
      const batch=Number(measured?.num_batch);if(Number.isSafeInteger(batch)&&batch>0)pieces.push(`Prompt batch setting: ${batch}.`);
    }else if(matchingMeasurement&&settings.num_gpu!=='auto'){
      pieces.push('Manual GPU offload is selected; the measured GPU + RAM tuning is not applied.');
      pieces.push(settings.num_thread==='auto'?`Auto CPU uses ${Number.isSafeInteger(fallback)&&fallback>0?`the detected ${fallback}-thread setting`:'the detected default'}.`:`Manual CPU setting: ${settings.num_thread} threads.`);
    }else pieces.push('Automatic CPU settings use the detected default until a matching hardware measurement is available.');
    const plain=Number(tuning?.context?.default)||4096,agent=Number(tuning?.context?.agentMin)||16384;
    pieces.push(settings.num_ctx==='auto'?`Auto context fits the request: starts at ${plain.toLocaleString()} tokens for plain chat and at least ${agent.toLocaleString()} with tools.`:contextHint());
    els.performanceHint.textContent=pieces.join(' ');
  }

  function formatGb(mb) {
    return `${(Number(mb) / 1024).toFixed(1)} GB`;
  }

  async function refreshSessions() {
    try {
      const data = await request('/api/sessions');
      state.sessions = Array.isArray(data?.sessions) ? data.sessions : [];
      renderSessions();
    } catch (error) { showToast(error.message); }
  }

  function sessionGroup(session) {
    const value = new Date(session.updatedAt || session.createdAt);
    if (Number.isNaN(value.getTime())) return 'Earlier';
    const date = new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const dayDiff = Math.floor((todayStart - date) / 86400000);
    if (dayDiff <= 0) return 'Today';
    if (dayDiff === 1) return 'Yesterday';
    if (dayDiff < 7) return 'Previous 7 days';
    return 'Earlier';
  }

  function renderSessions() {
    els.sessionList.replaceChildren();
    els.sessionCount.textContent = String(state.sessions.length);
    const query = state.search.toLocaleLowerCase().trim();
    const filtered = state.sessions.filter(session => (session.title || 'New conversation').toLocaleLowerCase().includes(query));
    if (!filtered.length) {
      const empty = document.createElement('div'); empty.className = 'empty-sidebar';
      empty.textContent = query ? 'No matching conversations.' : 'Your conversations will appear here.';
      els.sessionList.append(empty); return;
    }
    let group = null;
    for (const session of filtered) {
      const nextGroup = sessionGroup(session);
      if (nextGroup !== group) {
        group = nextGroup;
        const label = document.createElement('div'); label.className = 'session-group-label'; label.textContent = group;
        els.sessionList.append(label);
      }
      const row = document.createElement('div'); row.className = `session-row${session.id === state.currentId ? ' active' : ''}`; row.setAttribute('role', 'listitem');
      const main = document.createElement('button'); main.className = 'session-row-main'; main.type = 'button'; main.append(icon('message'));
      const title = document.createElement('span'); title.className = 'session-row-title'; title.textContent = session.title || 'New conversation'; main.append(title);
      main.addEventListener('click', () => openSession(session.id)); row.append(main);
      const more = document.createElement('button'); more.className = 'session-more'; more.type = 'button'; more.setAttribute('aria-label', `Options for ${session.title || 'conversation'}`); more.append(icon('more'));
      more.addEventListener('click', event => { event.stopPropagation(); state.openMenu = state.openMenu === session.id ? null : session.id; renderSessions(); }); row.append(more);
      if (state.openMenu === session.id) {
        const menu = document.createElement('div'); menu.className = 'session-menu';
        const rename = document.createElement('button'); rename.type = 'button'; rename.append(icon('pencil'), document.createTextNode('Rename'));
        rename.addEventListener('click', event => { event.stopPropagation(); state.openMenu = null; renderSessions(); openSessionDialog('rename', session); });
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'danger'; remove.append(icon('trash'), document.createTextNode('Delete'));
        remove.addEventListener('click', event => { event.stopPropagation(); state.openMenu = null; renderSessions(); openSessionDialog('delete', session); });
        menu.append(rename, remove); row.append(menu);
      }
      els.sessionList.append(row);
    }
  }

  function openSessionDialog(mode, session) {
    const deleting = mode === 'delete';
    els.dialog.classList.toggle('delete-mode', deleting);
    els.dialogTitle.textContent = deleting ? 'Delete conversation?' : 'Rename conversation';
    els.dialogDescription.textContent = deleting ? 'This will permanently remove this conversation from your computer.' : 'Give this conversation a name that is easy to find later.';
    els.dialogLabel.hidden = deleting; els.dialogInput.hidden = deleting; els.dialogInput.required = !deleting;
    els.dialogInput.value = session.title || '';
    els.dialogSubmit.textContent = deleting ? 'Delete conversation' : 'Save name';
    els.dialogIcon.setAttribute('href', deleting ? '#i-trash' : '#i-pencil');
    els.dialog.showModal();
    if (!deleting) setTimeout(() => { els.dialogInput.focus(); els.dialogInput.select(); }, 0);
    els.dialog.addEventListener('close', async () => {
      if (els.dialog.returnValue !== 'confirm') return;
      try {
        if (deleting) {
          await request(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
          localFilesBySession.delete(session.id);localFileDrafts.delete(session.id);saveLocalFileDrafts();
          if (state.currentId === session.id) newChat();
          showToast('Conversation deleted');
        } else {
          const title = els.dialogInput.value.trim();
          if (!title) return;
          await request(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'PATCH', body: JSON.stringify({ title }) });
          if (state.currentId === session.id && state.current) { state.current.title = title; renderConversation(); }
          showToast('Conversation renamed');
        }
        await refreshSessions();
      } catch (error) { showToast(error.message); }
    }, { once: true });
  }

  async function openSession(id) {
    if(state.localFilesBusy){showToast('Finish choosing local files before switching chats.');return;}
    if(state.submitting){showToast('Wait for the current message to finish sending.');return;}
    if (state.streaming) { showToast('Stop the current response before switching chats.'); return; }
    try {
      const data = await request(`/api/sessions/${encodeURIComponent(id)}`);
      if(state.localFilesBusy||state.submitting){showToast('Finish the current file selection or message before switching chats.');return;}
      state.current = data.session;
      state.currentId = id;
      state.defaultModelPending = false;
      state.localFiles=normalizeLocalFiles(localFilesBySession.get(id)||data.session.localFiles);renderLocalFiles();closeLocalFilesMenu();
      for(const key of chatTeamRefreshes.keys())if(key.startsWith(`${id}:`))chatTeamRefreshes.delete(key);
      try { localStorage.setItem(LAST_SESSION_KEY, id); } catch { /* storage unavailable */ }
      if (state.current.model && (state.status?.ollama?.models || []).some(model => model.name === state.current.model)) {
        selectModelPerformance(state.current.model); saveSettings(); renderModelSelector(state.status.ollama.models); renderModelCard(); renderCloudControls();
      }
      state.openMenu = null;
      renderSessions(); renderConversation(); closeOverlays();
      scrollBottom(true);
    } catch (error) { showToast(error.message); }
  }

  function newChat() {
    if(state.localFilesBusy){showToast('Finish choosing local files before starting a new chat.');return;}
    if(state.submitting){showToast('Wait for the current message to finish sending.');return;}
    if (state.streaming) { showToast('Stop the current response before starting a new chat.'); return; }
    state.cloudMode = 'local'; renderCloudControls();
    state.defaultModelPending = state.status?.ollama?.online !== true;
    if (defaultModelPreference()) { selectModelPerformance(chooseNewChatModel(state.status?.ollama?.models || [])); renderModelSelector(state.status?.ollama?.models || []); renderModelCard(); renderComputerCapabilities(); }
    settings.agent = true;
    if(settings.automaticPerformance)Object.assign(settings,automaticPerformanceSettings());
    updateSettingsUI(); saveSettings();
    state.current = null; state.currentId = null; state.openMenu = null;
    localFilesBySession.delete(NEW_LOCAL_FILES_KEY);localFileDrafts.delete(NEW_LOCAL_FILES_KEY);saveLocalFileDrafts();
    state.localFiles=[];renderLocalFiles();closeLocalFilesMenu();
    try { localStorage.removeItem(LAST_SESSION_KEY); } catch { /* storage unavailable */ }
    renderSessions(); renderConversation(); closeOverlays();
    els.input.focus();
  }

  window.VantaProjectChat = Object.freeze({open({project,type,intent='continue'}={}) {
    const reject=message=>{showToast(message);return {opened:false,message};};
    if(typeof project!=='string'||!/^[a-z0-9][a-z0-9-]{0,49}$/.test(project)||!['application','desktop','python','website'].includes(type))return reject('Choose an available project before continuing.');
    const requests={continue:'',repair:'Inspect the recorded failed checks and their saved command logs. Compare them with the current source before diagnosing. Fix reproduced defects, preserve existing features, and run relevant verification when execution is enabled. Report changed files, actual results, and anything still blocked. Historical failures alone do not prove the current code is broken.',verify:'Inspect the current project and its declared verification commands. Run relevant existing checks when execution is enabled, without editing source or weakening tests. Report exact commands, results, skipped checks, and unverified behavior. Do not report historical passes as current verification.',review:'Review the current project source and recorded changes without editing files or running project commands. Prioritize concrete defects with file and line references, explain their effects, and identify missing verification. Distinguish observations from assumptions.'};
    if(!Object.hasOwn(requests,intent))return reject('Choose a supported project action.');
    if(state.streaming)return reject('Let the current response finish or stop it before opening a project chat.');
    if(state.localFilesBusy||state.submitting)return reject('Finish the current file selection or message before opening a project chat.');
    if(els.input.value.trim()||!state.currentId&&state.localFiles.length)return reject('Send or clear the current draft and its selected files before opening a project chat.');
    els.newChat.click();
    closeComposerTools();
    const label={application:'software application',desktop:'Windows desktop application',python:'Python program',website:'website / web application'}[type];
    els.input.value=`Continue working on the existing ${label} project "${project}" in projects/${project}/. Inspect its current files and recorded checks first. Preserve its application type and existing features.\n\nMy next request: ${requests[intent]}`;
    resizeComposer();
    return {opened:true};
  }});

  function renderConversation() {
    const session = state.current;
    const hasMessages = Boolean(session?.messages?.length);
    els.emptyState.hidden = hasMessages;
    els.chatView.hidden = !hasMessages;
    els.breadcrumb.textContent = session?.title || 'New conversation';
    if (!hasMessages) { scheduleChatTeamRefresh(); return; }
    els.chatTitle.textContent = session.title || 'New conversation';
    const date = new Date(session.createdAt || Date.now());
    els.chatMeta.textContent = `${Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}  ·  ${session.model || state.selectedModel || 'Local model'}`;
    renderMessages();
  }

  function renderMessages() {
    const activityHosts=new Map(Array.from(els.messages.children).map(node=>[node.dataset.messageId,node.querySelector('.vanta-activity-host')]).filter(([,host])=>host));
    els.messages.replaceChildren();
    const messages = state.current?.messages || [];
    messages.forEach((message, index) => els.messages.append(createMessageNode(message, index, messages.length,activityHosts.get(message.id))));
    scheduleChatTeamRefresh();
    scrollBottom(true);
  }

  function createMessageNode(message, index, total,activityHost=null) {
    const role = message.role === 'user' ? 'user' : 'assistant';
    const article = document.createElement('article'); article.className = `message ${role}`;
    article.dataset.messageId = message.id || `index-${index}`;
    if (role === 'assistant') {
      const label = document.createElement('div'); label.className = 'message-role'; label.textContent = 'Vanta'; article.append(label);
      if (message.thinking) {
        const details = document.createElement('details'); details.className = 'thinking-box';
        const summary = document.createElement('summary'); summary.textContent = 'Thinking process';
        const content = document.createElement('div'); content.className = 'thinking-content'; content.textContent = message.thinking;
        details.append(summary, content); article.append(details);
      }
    }
    const body = document.createElement('div'); body.className = 'message-body';
    if (role === 'user') body.textContent = message.content || '';
    else if (message._streaming && !message.content) body.innerHTML = '<span class="typing-dots"><i></i><i></i><i></i></span>';
    else body.innerHTML = renderMarkdown(message.content || '') + (message._streaming ? '<span class="cursor"></span>' : '');
    body._vantaRenderedContent=message.content||'';body._vantaRenderedStreaming=message._streaming===true;
    article.append(body);
    if (role === 'assistant') { updateResponseTiming(article, message); updateResponseError(article, message); updateResponseRecovery(article, message); updateRoutingPanel(article, message); updateTeamPanel(article, message); updateWebProgress(article, message); updateSourcePanel(article, message); updateAgentPanel(article, message); updateWorkflowPanel(article, message); updateActivityPanel(article,message,activityHost); }
    if(role==='assistant')window.VantaChanges?.update(article,message);
    if (!message._streaming && (message.content || message.error)) {
      const tools = document.createElement('div'); tools.className = 'message-tools';
      if (message.content) {
        const copy = document.createElement('button'); copy.className = 'message-tool'; copy.type = 'button'; copy.append(icon('copy'), document.createTextNode('Copy'));
        copy.addEventListener('click', () => copyText(message.content)); tools.append(copy);
      }
      if (role === 'assistant' && index === total - 1) {
        const retry = document.createElement('button'); retry.className = 'message-tool'; retry.type = 'button'; retry.append(icon('refresh'), document.createTextNode('Regenerate'));
        retry.addEventListener('click', regenerate); tools.append(retry);
        if (!message.workflow && !message.team && message.content?.includes('```') && !(message.actions || []).some(action => ['site_create','site_write','site_patch','site_clone','site_import_source'].includes(action.tool))) {
          const build = document.createElement('button'); build.className = 'message-tool'; build.type = 'button'; build.append(icon('terminal'), document.createTextNode('Build this locally'));
          const prompt = [...(state.current?.messages || []).slice(0,index)].reverse().find(item => item.role === 'user')?.content || '';
          build.addEventListener('click', () => resumeLocalBuild({ objective: prompt, projects: [], pendingRuns: [] })); tools.append(build);
        }
      }
      if (role === 'assistant') {
        const stat = formatStats(message.stats);
        if (stat) { const span = document.createElement('span'); span.className = 'message-stat'; span.textContent = stat; tools.append(span); }
      }
      article.append(tools);
    }
    if (role === 'assistant' && !message._streaming && message.content && message.id) article.append(createFeedbackControls({source:'chat',sessionId:state.currentId,messageId:message.id,response:message.content,feedback:message.feedback,feedbackOwner:message}));
    return article;
  }

  function updateActivityPanel(article,message,preservedHost=null){
    const viewer=window.VantaActivity;
    let host=article.querySelector('.vanta-activity-host')||preservedHost;
    const team=message.team,activity=team?.activity||message.activity;
    const actions=Array.isArray(team?.actions)?team.actions:Array.isArray(message.actions)?message.actions:[];
    if(!viewer||!message._streaming&&!activity&&!actions.length&&!message.runOutcome&&!team?.runOutcome){host?.remove();return;}
    const teamRunning=team&&['queued','running'].includes(team.status),active=Boolean(message._streaming||teamRunning);
    const stateName=team?.status||message.responseState;
    const terminalPhase=['stopped','cancelled'].includes(stateName)?'stopped':['interrupted','failed','needs_fixes'].includes(stateName)?'failed':null;
    const phase=terminalPhase||activity?.phase||(active?'queued':undefined);
    if(!host){host=document.createElement('div');host.className='vanta-activity-host';}
    if(host.parentNode!==article)article.insertBefore(host,article.querySelector('.message-body'));
    const currentRole=team?.currentRole,step=team?.steps?.find(item=>item.id===currentRole);
    const liveStart=message._streaming&&Number.isFinite(message._responseStartedAt)?new Date(message._responseStartedAt).toISOString():null;
    viewer.update(host,{...activity,id:activity?.id||team?.id||message.id,active,phase,model:activity?.model||message.routing?.model||message.model||team?.model||state.selectedModel,agentRole:activity?.agentRole||currentRole||null,startedAt:activity?.startedAt||liveStart||undefined,endedAt:activity?.endedAt,events:Array.isArray(activity?.events)?activity.events:[],actions,outcome:message.runOutcome||team?.runOutcome||null,feasibility:team?.feasibility||null,control:team?.control||message.control,stats:message.stats,waiting:message.modelWaiting||step?.modelWaiting||activity?.waiting||null});
  }

  function updateWebProgress(article, message) {
    let element = article.querySelector('.web-progress');
    const recovering = message.recovery?.reason === 'token_repeat_limit' && message.recovery.status === 'retrying';
    const text = recovering ? 'Recovering from model repetition · completed work retained' : message.webStatus;
    if (!message._streaming || !text) { element?.remove(); return; }
    if (!element) {
      element = document.createElement('div'); element.className = 'web-progress';
      element.append(icon(message.agentMode ? 'terminal' : 'globe'), document.createElement('span'));
      article.insertBefore(element, article.querySelector('.message-body'));
    }
    element.querySelector('span').textContent = text;
  }

  function updateRoutingPanel(article, message) {
    let panel = article.querySelector('.response-routing');
    const routing = message.routing;
    const provider = routing?.provider || message.provider;
    if (!provider) { panel?.remove(); return; }
    if (!panel) {
      panel = document.createElement('div'); panel.className = 'response-routing';
      article.insertBefore(panel, article.querySelector('.message-body'));
    }
    const ollamaCloud = provider === 'ollama-cloud' || provider === 'ollama' && isOllamaCloudModel(routing?.model || message.model);
    const cloud = provider === 'openai' || ollamaCloud;
    panel.dataset.provider = provider === 'openai' ? 'openai' : ollamaCloud ? 'ollama-cloud' : provider === 'strata' ? 'strata' : 'local';
    const label = document.createElement('strong');
    label.textContent = provider === 'openai' ? `OpenAI · ${routing?.model || message.model || 'API model'}` : ollamaCloud ? modelDisplayLabel(routing?.model || message.model || 'Ollama cloud model') : provider === 'strata' ? modelDisplayLabel({name:routing?.model || message.model || 'Local model',provider:'strata'}) : ['lmstudio','basalt'].includes(provider)?`Local ${provider==='basalt'?'Basalt':'LM Studio'} · ${String(routing?.model||message.model||'').replace(/^(?:lmstudio|basalt)::/,'')}` : `Local Ollama · ${routing?.model || message.model || 'local model'}`;
    panel.replaceChildren(icon(cloud ? 'globe' : 'cpu'), label);
    if (routing?.reason) {
      const reason = document.createElement('span'); reason.textContent = String(routing.reason).replaceAll('_',' ').slice(0,160); panel.append(reason);
    }
  }

  function updateSourcePanel(article, message) {
    article.querySelector('.web-sources')?.remove();
    const sources = Array.isArray(message.sources) ? message.sources.slice(0, 8) : [];
    if (!sources.length) return;
    const panel = document.createElement('div'); panel.className = 'web-sources';
    const heading = document.createElement('div'); heading.className = 'web-sources-heading';
    heading.append(icon('globe'), document.createTextNode(`Web sources · ${message.sources.length}`));
    const items = document.createElement('div'); items.className = 'web-source-items';
    sources.forEach((source, index) => {
      try {
        const url = new URL(source.url);
        if (!['http:', 'https:'].includes(url.protocol)) return;
        const link = document.createElement('a'); link.className = 'web-source-link';
        link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const number = document.createElement('b'); number.textContent = String(index + 1);
        const label = document.createElement('span'); label.textContent = String(source.title || url.hostname).slice(0, 110);
        link.append(number, label, icon('external')); items.append(link);
      } catch { /* ignore malformed URLs */ }
    });
    panel.append(heading, items);
    article.querySelector('.message-body')?.insertAdjacentElement('afterend', panel);
  }

  const historicalTeamAudits=new Map();
  const chatTeamRefreshes=new Map();
  let chatTeamRefreshTimer=null,chatTeamRefreshInFlight=false;
  const CHAT_TEAM_REFRESH_MS=2700;
  function visibleChatTeams(){
    if(document.hidden||state.streaming||!state.currentId||document.body.classList.contains('teams-mode'))return [];
    return (state.current?.messages||[]).filter(message=>message.role==='assistant'&&!message._streaming&&
      typeof message.team?.id==='string'&&message.team.id.trim()&&message.team.id.length<=100&&
      (['queued','running'].includes(message.team.status)||message.team.type==='self-improve'&&(message.team.status==='awaiting_approval'||window.VantaSelfUpdate.pending(message.team.update)))).map(message=>({message,id:message.team.id,sessionId:state.currentId,key:`${state.currentId}:${message.team.id}`}));
  }
  function teamProgressSnapshot(task){
    const progress={};
    for(const key of ['id','status','type','project','projectType','readOnly','steps','validation','pendingToolActions','completionAuditVersion','completionAudit','currentRole','control','updatedAt','error','actions','activity','model','createdAt','update'])if(task[key]!==undefined)progress[key]=task[key];
    return progress;
  }
  function scheduleChatTeamRefresh(delay=0){
    const candidates=visibleChatTeams().filter(item=>!chatTeamRefreshes.get(item.key)?.blocked);
    if(!candidates.length){clearTimeout(chatTeamRefreshTimer);chatTeamRefreshTimer=null;return;}
    if(chatTeamRefreshInFlight||chatTeamRefreshTimer!==null)return;
    const wait=Math.max(delay,Math.min(...candidates.map(item=>Math.max(0,(chatTeamRefreshes.get(item.key)?.nextAt||0)-Date.now()))));
    chatTeamRefreshTimer=setTimeout(()=>{chatTeamRefreshTimer=null;refreshVisibleChatTeam();},wait);
  }
  async function refreshVisibleChatTeam(){
    if(chatTeamRefreshInFlight)return;
    const target=visibleChatTeams().filter(item=>!chatTeamRefreshes.get(item.key)?.blocked)
      .sort((a,b)=>(chatTeamRefreshes.get(a.key)?.lastAttempt||0)-(chatTeamRefreshes.get(b.key)?.lastAttempt||0))[0];
    if(!target)return;
    const previous=chatTeamRefreshes.get(target.key)||{failures:0};
    if(previous.nextAt>Date.now()){scheduleChatTeamRefresh();return;}
    const metadata={...previous,lastAttempt:Date.now()};chatTeamRefreshes.set(target.key,metadata);
    chatTeamRefreshInFlight=true;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),5000);
    const stillVisible=()=>visibleChatTeams().some(item=>item.message===target.message&&item.key===target.key);
    try{
      const response=await fetch(`/api/teams/${encodeURIComponent(target.id)}`,{signal:controller.signal});
      if(!response.ok)throw new Error(`Team status request failed (${response.status}).`);
      const saved=(await response.json())?.task;
      if(saved?.id!==target.id||!['queued','running','completed','awaiting_approval','needs_fixes','failed','cancelled','interrupted','applied','rolled_back','rejected'].includes(saved.status))throw new Error('The team status response was incomplete.');
      metadata.failures=0;metadata.disconnectedAt=null;metadata.nextAt=Date.now()+CHAT_TEAM_REFRESH_MS;
      // A late read must not overwrite a new chat, a live stream, or a Stop result.
      if(!stillVisible())return;
      teamLocalFileResults.set(target.id,{actions:Array.isArray(saved.actions)?saved.actions:[]});
      target.message.team={...target.message.team,...teamProgressSnapshot(saved)};
      delete target.message._teamRefreshError;
      document.dispatchEvent(new CustomEvent('vanta-team-updated',{detail:{team:target.message.team}}));
      const article=Array.from(els.messages.children).find(child=>child.dataset.messageId===target.message.id);
      if(article){updateTeamPanel(article,target.message);updateActivityPanel(article,target.message);}
    }catch(error){
      metadata.failures++;metadata.nextAt=Date.now()+CHAT_TEAM_REFRESH_MS;
      const restarting=window.VantaSelfUpdate.restarting(target.message.team?.update);
      if(restarting)metadata.disconnectedAt??=Date.now();
      const reconnecting=restarting&&Date.now()-metadata.disconnectedAt<240000;
      metadata.blocked=!reconnecting&&metadata.failures>=3;
      if(stillVisible()){
        target.message._teamRefreshError=reconnecting?'Vanta is restarting. Reconnecting to check the running update…':`Could not refresh this team's status: ${error.name==='AbortError'?'request timed out.':error.message}${metadata.blocked?' Reopen or reload this chat to try again.':''}`;
        const article=Array.from(els.messages.children).find(child=>child.dataset.messageId===target.message.id);
        if(article)updateTeamPanel(article,target.message);
      }
    }finally{
      clearTimeout(timeout);chatTeamRefreshInFlight=false;scheduleChatTeamRefresh(CHAT_TEAM_REFRESH_MS);
    }
  }
  function updateTeamPanel(article, message) {
    let team = message.team;
    let panel = article.querySelector('.response-team');
    if (!team || typeof team.id !== 'string' || !team.id.trim()) { panel?.remove(); return; }
    if(team.completionAuditVersion!==1&&['completed','awaiting_approval','applied','rolled_back'].includes(team.status)){
      const cached=historicalTeamAudits.get(team.id);
      if(cached?.completionAuditVersion===1){message.team={...team,...cached};team=message.team;}
      else if(!cached){
        const id=team.id;historicalTeamAudits.set(id,{loading:true});
        fetch(`/api/teams/${encodeURIComponent(id)}`).then(response=>response.ok?response.json():null).then(data=>{
          const saved=data?.task;if(saved?.id!==id||saved.completionAuditVersion!==1)return;
          const progress=teamProgressSnapshot(saved);
          teamLocalFileResults.set(id,{actions:Array.isArray(saved.actions)?saved.actions:[]});
          historicalTeamAudits.set(id,progress);
          if(article.isConnected&&message.team?.id===id&&message.team.completionAuditVersion!==1){message.team={...message.team,...progress};updateTeamPanel(article,message);updateActivityPanel(article,message);}
        }).catch(()=>historicalTeamAudits.set(id,{unavailable:true}));
      }
    }
    const roles = [['orchestrator','Orchestrator'],['researcher','Research'],['coder','Coding'],['tester','Testing'],['reviewer','Review'],['improver','Improvement']];
    const statuses = {pending:'Waiting',queued:'Queued',running:'Working',completed:'Completed',awaiting_approval:'Review ready',needs_fixes:'Needs fixes',failed:'Failed',cancelled:'Cancelled',interrupted:'Interrupted',applied:'Approved',rolled_back:'Rolled back',rejected:'Rejected'};
    const status = Object.hasOwn(statuses, team.status) ? team.status : 'pending';
    if (!panel) {
      panel = document.createElement('section'); panel.className = 'response-team'; panel.setAttribute('aria-label','Six-role team progress');
      article.insertBefore(panel, article.querySelector('.message-body'));
    }
    const updatePhase=window.VantaSelfUpdate.phase(team.update);
    panel.dataset.status = updatePhase==='failed'?'failed':status;
    if(updatePhase)panel.dataset.updateState=updatePhase;else delete panel.dataset.updateState;
    panel.dataset.taskId = team.id;
    panel.replaceChildren();
    const header = document.createElement('div'); header.className = 'response-team-heading';
    const heading = document.createElement('strong'); heading.append(icon('users'),document.createTextNode(team.automatic ? 'Automatic six-role team' : 'Six-role team'));
    const badge = document.createElement('span'); badge.className = 'response-team-status'; badge.textContent = ['queued','running'].includes(status)&&team.control?.state==='paused'?'Paused':['queued','running'].includes(status)&&team.control?.state==='pause_requested'?'Pausing…':window.VantaSelfUpdate.labels[updatePhase]||statuses[status];
    header.append(heading,badge); panel.append(header);
    if(team.update){
      const update=document.createElement('p');update.className='response-team-update';update.setAttribute('role','status');update.textContent=window.VantaSelfUpdate.message(team.update);panel.append(update);
      const buildText=window.VantaSelfUpdate.builds(team.update);if(buildText){const builds=document.createElement('p');builds.className='response-team-meta';builds.textContent=buildText;panel.append(builds);}
      if(team.update.error){const error=document.createElement('p');error.className='response-team-error';error.textContent=String(team.update.error);panel.append(error);}
    }
    const steps = Array.isArray(team.steps) ? team.steps : [];
    const complete = roles.filter(([id])=>steps.some(step=>step.id===id&&step.status==='completed')).length;
    const meta = document.createElement('p'); meta.className = 'response-team-meta';
    const scope = team.type==='analysis' ? 'Analysis / architecture' : team.project ? String(team.project).slice(0,100) : '';
    const skipped=steps.filter(step=>step.status==='skipped').length;
    meta.textContent = `${complete} of 6 roles completed${skipped?' · '+skipped+' stages not needed':''}${scope ? ' · '+scope : ''}${team.readOnly&&team.type!=='analysis'?' · Read-only review':''}`;
    panel.append(meta);
    if (team.reason) { const reason=document.createElement('p');reason.className='response-team-reason';reason.textContent=String(team.reason).slice(0,300);panel.append(reason); }
    if(['failed','interrupted','needs_fixes'].includes(status)&&typeof team.error==='string'&&team.error){const error=document.createElement('p');error.className='response-team-error';error.textContent=`Team error: ${team.error.slice(0,2000)}`;panel.append(error);}
    if(message._teamRefreshError){const error=document.createElement('p');error.className='response-team-refresh-error';error.setAttribute('role','status');error.textContent=message._teamRefreshError;panel.append(error);}
    const grid = document.createElement('ol'); grid.className = 'response-team-roles';
    for (const [id,label] of roles) {
      const step = steps.find(item=>item.id===id) || {};
      const stepStatus = Object.hasOwn(statuses,step.status) ? step.status : status==='running'&&team.currentRole===id ? 'running' : 'pending';
      const item = document.createElement('li');item.className='response-team-role';item.dataset.role=id;item.dataset.status=stepStatus;
      const dot = document.createElement('span');dot.className='response-team-dot';dot.setAttribute('aria-hidden','true');
      const name = document.createElement('strong');name.textContent=label;
      const state = document.createElement('span');state.className='response-team-role-status';state.textContent=stepStatus==='pending'&&!['pending','queued','running'].includes(status)?'Not run':statuses[stepStatus];
      item.append(dot,name,state);if(typeof step.output==='string'&&step.output)item.title=step.output.slice(0,600);grid.append(item);
    }
    panel.append(grid);
    const cachedFiles=teamLocalFileResults.get(team.id);
    if(!Array.isArray(team.actions)&&!cachedFiles&&!['pending','queued','running'].includes(status)){
      const id=team.id;teamLocalFileResults.set(id,{loading:true});
      request(`/api/teams/${encodeURIComponent(id)}`).then(data=>{
        const task=data?.task;if(task?.id!==id)return;
        teamLocalFileResults.set(id,{actions:Array.isArray(task.actions)?task.actions:[]});
        if(article.isConnected&&message.team?.id===id){updateTeamPanel(article,message);updateActivityPanel(article,message);}
      }).catch(()=>teamLocalFileResults.set(id,{unavailable:true}));
    }
    const fileLinks=localResultLinks(Array.isArray(team.actions)?team.actions:cachedFiles?.actions,{taskId:team.id});if(fileLinks)panel.append(fileLinks);
    const footer=document.createElement('div');footer.className='response-team-footer';
    const note=document.createElement('span');
    if(team.completionAuditVersion!==1&&['completed','awaiting_approval','applied','rolled_back'].includes(status))note.textContent='Historical task · verification evidence has not been reviewed.';
    else if(team.type==='analysis')note.textContent='Advisory analysis · no implementation or runtime checks.';
    else if(team.validation&&typeof team.validation.passed==='boolean') {
      const skipped=Array.isArray(team.validation.skipped)?team.validation.skipped.length:0;
      const unverified=skipped>0||team.validation.functionalityVerified===false;
      note.textContent=(team.validation.passed?team.validation.checks?.length?'Recorded checks passed':'No execution checks recorded':'Checks need attention')+(skipped?` · ${skipped} skipped`:'')+(unverified?' · behavior unverified':'');
      const pending=team.validation.pendingToolActions||team.pendingToolActions||[];
      if(pending.length)note.textContent+=` · ${pending.length} unresolved tool action${pending.length===1?'':'s'}`;
      if(team.completionAudit?.reviewRequired)note.textContent+=' · historical verification needs review';
    } else note.textContent=team.readOnly?'Read-only review · no file edits or project scripts.':['queued','running'].includes(status)?'Roles work in order; findings pass to the next role.':'Role reports and tool evidence are saved with this task.';
    const open=document.createElement('button');open.type='button';open.className='response-team-open';open.textContent='View team details';
    open.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('vanta-open-team',{detail:{id:team.id}})));
    footer.append(note,open);
    if(['queued','running'].includes(status)){
      const paused=['paused','pause_requested'].includes(team.control?.state);
      for(const [label,action] of [[paused?'Resume':'Pause',paused?'resume':'pause'],['Cancel','cancel']]){
        const button=document.createElement('button');button.type='button';button.className='response-team-control';button.textContent=label;
        button.title=action==='pause'?'Pause after the current operation finishes':action==='resume'?'Continue this run from the same point':'End this run; completed work is retained';
        button.addEventListener('click',async()=>{button.disabled=true;try{const result=await request('/api/teams/'+encodeURIComponent(team.id)+'/'+action,{method:'POST',body:'{}'});message.team={...message.team,...result.task};updateTeamPanel(article,message);document.dispatchEvent(new CustomEvent('vanta-team-updated',{detail:{team:message.team}}));}catch(error){button.disabled=false;showToast(error.message);}});
        footer.append(button);
      }
    }
    panel.append(footer);
  }

  function computerScreenshotUrl(value) {
    if(typeof value!=='string'||value.length>500)return null;
    try{
      const url=new URL(value,location.href);
      return !url.username&&!url.password&&url.origin===location.origin&&/^\/api\/computer\/screenshots\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.png$/i.test(url.pathname)&&!url.search&&!url.hash?url.href:null;
    }catch{return null;}
  }

  function computerObservationGuard(action) {
    return (/^desktop_/.test(String(action?.tool||''))||action?.tool==='browser_screen')&&action.recoverable===true&&!action.error&&['needs_context','needs_vision'].includes(action.status);
  }

  function browserLoginGuard(action) {
    return ['browser_connect','browser_automate','browser_screen'].includes(action?.tool)&&action.recoverable===true&&action.status==='needs_login'&&!action.error;
  }

  function managedBrowserAction(action) {
    return action?.tool==='browser_connect'||['managed','managed-visible','visible-managed'].includes(action?.browserMode);
  }

  function computerBrowserPage(action) {
    const browser=action?.browser;
    if(!browser||browser.isBrowser===false)return action?.tool==='browser_screen'?{verified:false,url:''}:null;
    let url='';
    try{const parsed=new URL(typeof browser.url==='string'?browser.url:typeof browser.origin==='string'?browser.origin:'');if(['https:','http:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password)url=parsed.origin+parsed.pathname;}catch{ /* A window title is not URL evidence. */ }
    return {verified:browser.urlVerified===true&&Boolean(url),url};
  }

  function computerScreenMap(action) {
    const width=Number(action?.screenshotSize?.width),height=Number(action?.screenshotSize?.height);
    if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width>16000||height>16000)return null;
    const controls=[],seen=new Set();
    for(const control of (Array.isArray(action.controls)?action.controls:[]).slice(0,120)){
      if(!control||control.isPassword===true||control.isOffscreen===true||control.offscreen===true)continue;
      const ref=typeof control.ref==='string'?control.ref.trim().slice(0,160):'',bounds=control.bounds;
      if(!ref||seen.has(ref)||!bounds||!['left','top','width','height'].every(key=>typeof bounds[key]==='number'&&Number.isFinite(bounds[key])))continue;
      if(bounds.left<0||bounds.top<0||bounds.width<1||bounds.height<1||bounds.left+bounds.width>width||bounds.top+bounds.height>height)continue;
      seen.add(ref);controls.push({ref,name:typeof control.name==='string'?control.name.slice(0,200):'',role:typeof control.role==='string'?control.role.slice(0,64):'',bounds:{left:bounds.left,top:bounds.top,width:bounds.width,height:bounds.height}});
    }
    return controls.length?{width,height,controls}:null;
  }

  function appendComputerScreenMap(figure,image,action) {
    const map=computerScreenMap(action);if(!map)return;
    const frame=document.createElement('div');frame.className='computer-observation-frame';image.replaceWith(frame);frame.append(image);
    const ns='http://www.w3.org/2000/svg',overlay=document.createElementNS(ns,'svg');overlay.classList.add('computer-screen-map');overlay.setAttribute('viewBox',`0 0 ${map.width} ${map.height}`);overlay.setAttribute('preserveAspectRatio','xMidYMid meet');overlay.setAttribute('aria-hidden','true');overlay.setAttribute('hidden','');
    const list=document.createElement('ol');list.className='computer-map-controls';list.hidden=true;
    for(const [index,control] of map.controls.entries()){
      const {left,top,width,height}=control.bounds,rect=document.createElementNS(ns,'rect');rect.setAttribute('x',String(left));rect.setAttribute('y',String(top));rect.setAttribute('width',String(width));rect.setAttribute('height',String(height));rect.setAttribute('vector-effect','non-scaling-stroke');rect.dataset.ref=control.ref;overlay.append(rect);
      const number=document.createElementNS(ns,'text');number.setAttribute('x',String(left+3));number.setAttribute('y',String(top+Math.min(22,height-2)));number.textContent=String(index+1);overlay.append(number);
      const row=document.createElement('li'),code=document.createElement('code'),name=document.createElement('span');code.textContent=control.ref;name.textContent=[control.role,control.name||'Unnamed control'].filter(Boolean).join(' · ');row.append(code,name);list.append(row);
    }
    frame.append(overlay);
    const toggle=document.createElement('button');toggle.type='button';toggle.className='computer-map-toggle';toggle.setAttribute('aria-pressed','false');const count=`${map.controls.length} mapped control${map.controls.length===1?'':'s'}`;toggle.textContent='Show screen map · '+count;
    const note=document.createElement('p');note.className='computer-map-note';note.textContent='Saved observation only. Control refs belong to this observation and are refreshed before new input.';note.hidden=true;
    toggle.addEventListener('click',()=>{const open=toggle.getAttribute('aria-pressed')!=='true';toggle.setAttribute('aria-pressed',String(open));toggle.textContent=(open?'Hide':'Show')+' screen map · '+count;overlay.toggleAttribute('hidden',!open);list.hidden=!open;note.hidden=!open;});
    figure.append(toggle,note,list);
  }

  function computerActivityView(actions) {
    const displayText=value=>window.VantaActionDisplay?.text(value)??String(value??'');
    const captureMissing=action=>action.screenshotCaptured===false||action.status==='needs_snapshot';
    const recorded=(Array.isArray(actions)?actions:[]).filter(action=>/^desktop_/.test(String(action.tool||''))||['app_launch','browser_open','browser_automate','browser_screen','browser_connect'].includes(action.tool));
    if(!recorded.length)return null;
    const view=document.createElement('details');view.className='computer-history';
    const summary=document.createElement('summary');summary.textContent=`Computer activity · ${recorded.length} recorded action${recorded.length===1?'':'s'}`;view.append(summary);
    const list=document.createElement('ol');list.className='computer-history-list';
    const labels={desktop_windows:'Inspect open windows',desktop_snapshot:'Observe screen',desktop_inspect:'Inspect window',desktop_click:'Click',desktop_type:'Type',desktop_key:'Press keys',desktop_keypress:'Press keys',desktop_scroll:'Scroll',desktop_drag:'Drag',desktop_launch:'Open application',app_launch:'Open application',browser_open:'Open browser',browser_automate:'Separate browser interaction',browser_screen:'Inspect real browser',browser_connect:'Open visible Vanta browser'};
    const previewActions=new Set(recorded.filter(action=>!captureMissing(action)&&computerScreenshotUrl(action.screenshotUrl)).slice(-8));
    for(const action of recorded){
      const item=document.createElement('li');item.className='computer-history-item';
      const targetGuard=action.tool==='browser_screen'&&action.recoverable===true&&action.status==='needs_target'&&!action.error,loginGuard=browserLoginGuard(action),guarded=computerObservationGuard(action)||targetGuard||loginGuard,failed=Boolean(action.error)||action.success===false&&!guarded,executed=action.success===true&&!action.recoverable&&!failed;
      item.dataset.status=failed?'failed':action.recoverable?'incomplete':executed?'recorded':'unverified';
      const heading=document.createElement('div');heading.className='computer-history-heading';
      const title=document.createElement('strong');title.textContent=action.tool==='browser_automate'&&managedBrowserAction(action)?'Vanta browser interaction':labels[action.tool]||String(action.tool).replaceAll('_',' ');
      const status=document.createElement('span');status.textContent=loginGuard?'Finish browser sign-in':captureMissing(action)?'Capture failed':failed?'Failed':guarded?action.completedActions>0?'Observation incomplete':targetGuard?'Choose browser window':action.status==='needs_vision'?'Needs vision model':'Needs current observation':action.recoverable?'Incomplete':executed?action.tool==='browser_connect'?'Opened · sign-in unverified':['desktop_windows','desktop_snapshot','desktop_inspect','browser_screen'].includes(action.tool)?'Observed':'Executed':'Outcome unverified';
      heading.append(title,status);item.append(heading);
      const windowTitle=typeof action.windowTitle==='string'?action.windowTitle:typeof action.window?.title==='string'?action.window.title:'';
      if(windowTitle||Number.isSafeInteger(action.windowId)){
        const target=document.createElement('p');target.className='computer-history-target';target.textContent=windowTitle||`Window ${action.windowId}`;item.append(target);
      }
      const browserPage=computerBrowserPage(action);
      if(browserPage){const page=document.createElement('p');page.className='computer-browser-page';page.dataset.verified=String(browserPage.verified);page.textContent=browserPage.verified?'Browser page verified · '+browserPage.url:'Browser URL unverified · inspect the address bar before changing settings.';item.append(page);}
      if(managedBrowserAction(action)){const mode=document.createElement('p');mode.className='computer-history-note computer-browser-mode';mode.textContent=action.tool==='browser_connect'&&failed?'Visible Vanta browser requested · opening and sign-in remain unverified.':'Vanta browser · visible · saved session. This is separate from your existing browser; opening it does not confirm sign-in.';item.append(mode);}
      else if(action.tool==='browser_automate'){const mode=document.createElement('p');mode.className='computer-history-note computer-browser-mode';mode.textContent='Separate browser session · does not reuse the open browser’s sign-in.';item.append(mode);}
      else if(action.tool==='browser_open'){const mode=document.createElement('p');mode.className='computer-history-note computer-browser-mode';mode.textContent='Default browser opened · a real-browser observation identifies the window and page.';item.append(mode);}
      if(loginGuard){const handoff=document.createElement('p');handoff.className='computer-browser-handoff';handoff.textContent='Finish sign-in in the visible Vanta browser, then ask Vanta to continue. Keep passwords and verification codes in the browser.';item.append(handoff);}
      const note=typeof action.detail==='string'?action.detail:typeof action.message==='string'?action.message:'';
      if(note){const detail=document.createElement('p');detail.className='computer-history-note';detail.textContent=displayText(note).slice(0,1000);item.append(detail);}
      if(action.error||action.screenshotError){const error=document.createElement('pre');error.className='computer-history-error agent-error-message';error.textContent=[action.error,action.screenshotError].filter(Boolean).map(displayText).filter((value,index,all)=>all.indexOf(value)===index).join('\n');item.append(error);}
      if(Number.isInteger(action.completedSteps)&&action.completedSteps>=0){const completed=document.createElement('p');completed.className='computer-history-note';completed.textContent=`${action.completedSteps} earlier browser step${action.completedSteps===1?'':'s'} completed.`;item.append(completed);}
      if(captureMissing(action)){const missing=document.createElement('p');missing.className='computer-history-note';missing.textContent='No fresh screenshot was captured for this action. Earlier completed steps remain recorded.';item.append(missing);}
      if(Array.isArray(action.screenshotAttempts)&&action.screenshotAttempts.length){const attempts=document.createElement('ul');attempts.className='computer-screenshot-attempts computer-history-note';for(const attempt of action.screenshotAttempts){const row=document.createElement('li');row.textContent=displayText(attempt.mode||'Screenshot')+': '+(attempt.success===true?'captured':attempt.success===false?'failed':'outcome not recorded')+(attempt.error?' · '+displayText(attempt.error):'');attempts.append(row);}item.append(attempts);}
      if(Number.isInteger(action.completedActions)&&action.completedActions>=0){const completed=document.createElement('p');completed.className='computer-history-note';completed.textContent=`${action.completedActions} input action${action.completedActions===1?'':'s'} recorded.`;item.append(completed);}
      const imageUrl=captureMissing(action)?null:computerScreenshotUrl(action.screenshotUrl);
      if(imageUrl){
        const link=document.createElement('a');link.href=imageUrl;link.target='_blank';link.rel='noopener noreferrer';link.className='computer-observation-link';link.textContent='Open saved observation';
        if(previewActions.has(action)){
          const image=document.createElement('img');image.src=imageUrl;image.loading='lazy';image.decoding='async';image.alt=windowTitle?`Saved observation of ${windowTitle}`:'Saved computer observation';
          const figure=document.createElement('figure');figure.className='computer-observation';const caption=document.createElement('figcaption');caption.append(link);figure.append(image,caption);appendComputerScreenMap(figure,image,action);item.append(figure);
        }else item.append(link);
      }
      if(action.observationId){const id=document.createElement('small');id.className='computer-observation-id';id.textContent=`Observation ${String(action.observationId).slice(0,100)}`;item.append(id);}
      list.append(item);
    }
    view.append(list);return view;
  }
  window.VantaComputerActivity={create:computerActivityView};

  function updateAgentPanel(article, message) {
    const displayText=value=>window.VantaActionDisplay?.text(value)??String(value??'');
    const completedArchiveInspection=action=>{
      const recovery=action.automaticRecovery,result=recovery?.result,inspection=action.inspection,next=recovery?.nextTool,suggested=action.nextTool;
      if(action.success!==false||action.original!==true||action.code!=='LOCAL_FILE_TEXT_FORMAT'||!['local_file_read','local_file_write','local_file_patch'].includes(action.tool)||typeof recovery?.reused!=='boolean'||!/^local-recovery-[a-f0-9-]{36}$/.test(recovery.observationId||''))return null;
      if(next?.name!=='local_file_archive_list'||suggested?.name!==next.name||!next.arguments||!suggested.arguments||typeof next.arguments!=='object'||typeof suggested.arguments!=='object')return null;
      const keys=Object.keys(next.arguments).sort(),suggestedKeys=Object.keys(suggested.arguments).sort();
      if(keys.some(key=>!['id','file','prefix','offset','limit'].includes(key))||JSON.stringify(keys)!==JSON.stringify(suggestedKeys)||keys.some(key=>next.arguments[key]!==suggested.arguments[key]))return null;
      if(typeof action.selectionId!=='string'||next.arguments.id!==action.selectionId||inspection?.success!==true||inspection.selectionId!==action.selectionId||typeof inspection.file!=='string'||typeof inspection.fileVersion!=='string'||!inspection.fileVersion)return null;
      const requestedFile=next.arguments.file??'';
      if(typeof requestedFile!=='string'||requestedFile!==''&&requestedFile!==inspection.path&&requestedFile.replaceAll('\\','/').replace(/^(?:\.\/)+/,'')!==inspection.file)return null;
      if(result?.success!==true||result.status!=='inspected'||result.error||result.recoverable||result.original!==true||result.selectionId!==action.selectionId||result.file!==inspection.file||result.fileVersion!==inspection.fileVersion||result.metadataOnly!==true||result.inventoryOnly!==true||result.memberPayloadsOpened!==false||result.memberPayloadsDecoded!==false||result.extracted!==false)return null;
      if(['written','patched','executed','read'].some(key=>result[key]===true)||['content','source','sourceCode','sourceText','data','imageBase64'].some(key=>result[key]!=null))return null;
      return {tool:next.name,reused:recovery.reused,totalEntries:Number.isSafeInteger(result.totalEntries)&&result.totalEntries>=0?result.totalEntries:null,hasMore:result.hasMore===true};
    };
    if(state.current?.messages?.at(-1)===message)previewObserve(message.actions,{taskType:message.team?.type});
    const computerHistoryOpen=typeof message._computerHistoryOpen==='boolean'?message._computerHistoryOpen:article.querySelector('.computer-history')?.open===true;
    article.querySelector('.agent-actions')?.remove();
    const actions = Array.isArray(message.actions) ? message.actions : [];
    if (!actions.length) return;
    const panel = document.createElement('div'); panel.className = 'agent-actions';
    const heading = document.createElement('div'); heading.className = 'web-sources-heading';
    const needsTarget = action => ['browser_automate','browser_screen'].includes(action.tool) && action.status === 'needs_target' && action.recoverable === true;
    const patchNeedsContext = action => action.tool === 'site_patch' && action.status === 'needs_context' && action.recoverable === true;
    const editNeedsCorrection = action => ['site_write','site_patch','file_write'].includes(action.tool) && action.status === 'needs_correction' && action.recoverable === true;
    const launchNeedsSetup = action => ['site_task','site_dev_start'].includes(action.tool) && action.status === 'needs_setup' && action.recoverable === true;
    const pythonNeedsSetup=action=>['python_project','python_environment','python_dependencies','python_build','python_smoke','python_benchmark'].includes(action.tool)&&action.recoverable===true&&String(action.status||'').startsWith('needs_');
    const launchNeedsInput = action => ['site_task','site_dev_start'].includes(action.tool) && action.status === 'needs_input' && action.recoverable === true;
    const fileKey = action => {
      const normalize = value => String(value || '').replaceAll('\\','/').replace(/\/{2,}/g,'/').replace(/^\.\//,'').toLowerCase();
      if (action.project && action.file) {
        const project = normalize(action.project);
        let file = normalize(action.file);
        if (file.startsWith(`projects/${project}/`)) file = file.slice(`projects/${project}/`.length);
        else if (file.startsWith(`${project}/`)) file = file.slice(project.length + 1);
        return `projects/${project}/${file}`;
      }
      return normalize(action.savedTo || action.workspaceFile || action.file) || null;
    };
    const launchKey = action => action.project && action.script ? `${String(action.project).toLowerCase()}/${action.script}` : null;
    const resolvedPatches = new Set(), resolvedEdits = new Set(), resolvedLaunches = new Set(), resolvedInputs = new Set(), laterFileUpdates = new Set(), laterValidEdits = new Set(), laterLaunches = new Set(), laterInputRuns = new Map();
    const suppliesRequiredInput = (pending, candidate) => {
      const argv = Array.isArray(candidate.args) ? candidate.args : [];
      const required = Array.isArray(pending.requiredArguments) ? pending.requiredArguments : [];
      if (candidate.informational === true || argv.some(value => ['--help','-h','--version','-V','--list-sites'].includes(value))) return false;
      if (!required.length) return argv.length > 0;
      return required.every(argument => {
        const flags = Array.isArray(argument?.flags) ? argument.flags : typeof argument === 'string' ? [argument] : [];
        if (!flags.length) return argv.some(value => typeof value === 'string' && value && !value.startsWith('-'));
        return flags.some(flag => argv.some(value => value === flag || typeof value === 'string' && value.startsWith(flag + '=') && value.length > flag.length + 1));
      });
    };
    for (const action of [...actions].reverse()) {
      const key = fileKey(action), launch = launchKey(action);
      if (key) {
        if (patchNeedsContext(action) && laterFileUpdates.has(key)) resolvedPatches.add(action);
        if (editNeedsCorrection(action) && laterValidEdits.has(key)) resolvedEdits.add(action);
        if (action.success === true && !patchNeedsContext(action) && !editNeedsCorrection(action)) {
          if (['site_write','file_write'].includes(action.tool) || (action.tool === 'site_patch' && (action.patched !== false || action.status === 'already_applied'))) { laterFileUpdates.add(key); laterValidEdits.add(key); }
          else if (action.tool === 'site_patch' && action.status === 'unchanged') laterValidEdits.add(key);
        }
      }
      if (launch) {
        if (launchNeedsSetup(action) && laterLaunches.has(launch)) resolvedLaunches.add(action);
        if (launchNeedsInput(action) && (laterInputRuns.get(launch) || []).some(candidate => suppliesRequiredInput(action, candidate))) resolvedInputs.add(action);
        if (['site_task','site_dev_start'].includes(action.tool) && action.success === true && action.launched === true) laterLaunches.add(launch);
        if (['site_task','site_dev_start'].includes(action.tool) && action.success === true && !action.recoverable && (action.launched === true || action.completed === true || action.exitCode === 0)) {
          if (!laterInputRuns.has(launch)) laterInputRuns.set(launch, []);
          laterInputRuns.get(launch).push(action);
        }
      }
    }
    const needsContext = action => patchNeedsContext(action) && !resolvedPatches.has(action);
    const needsCorrection = action => editNeedsCorrection(action) && !resolvedEdits.has(action);
    const needsSetup = action => pythonNeedsSetup(action)||launchNeedsSetup(action) && !resolvedLaunches.has(action);
    const needsInput = action => launchNeedsInput(action) && !resolvedInputs.has(action);
    const needsRecovery = action => needsTarget(action) || needsContext(action) || needsCorrection(action) || needsSetup(action) || needsInput(action) || computerObservationGuard(action) || browserLoginGuard(action);
    const targetCount = actions.filter(needsTarget).length;
    const contextCount = actions.filter(needsContext).length;
    const correctionCount = actions.filter(needsCorrection).length;
    const setupCount = actions.filter(needsSetup).length;
    const inputCount = actions.filter(needsInput).length;
    const observationCount=actions.filter(action=>computerObservationGuard(action)&&action.status==='needs_context').length;
    const visionCount=actions.filter(action=>computerObservationGuard(action)&&action.status==='needs_vision').length;
    const loginCount=actions.filter(browserLoginGuard).length;
    const recoveries = actions.filter(needsRecovery);
    const failures = actions.filter(action => !needsTarget(action) && !patchNeedsContext(action) && !editNeedsCorrection(action) && !launchNeedsSetup(action) && !pythonNeedsSetup(action) && !launchNeedsInput(action) && !computerObservationGuard(action) && !browserLoginGuard(action) && (action.success === false || Boolean(action.error)));
    const failed = failures.length;
    heading.append(icon('terminal'), document.createTextNode(`Agent activity · ${actions.length} tool actions${targetCount ? ` · ${targetCount} ${targetCount === 1 ? 'needs' : 'need'} a target` : ''}${contextCount ? ` · ${contextCount} ${contextCount === 1 ? 'needs' : 'need'} context` : ''}${observationCount?` · ${observationCount} ${observationCount===1?'needs':'need'} observation`:''}${visionCount?` · ${visionCount} ${visionCount===1?'needs':'need'} vision`:''}${loginCount?` · ${loginCount} ${loginCount===1?'needs':'need'} browser sign-in`:''}${correctionCount ? ` · ${correctionCount} ${correctionCount === 1 ? 'needs' : 'need'} correction` : ''}${setupCount ? ` · ${setupCount} ${setupCount === 1 ? 'needs' : 'need'} setup` : ''}${inputCount ? ` · ${inputCount} ${inputCount === 1 ? 'needs' : 'need'} input` : ''}${failed ? ` · ${failed} failed` : ''}`));
    panel.append(heading);
    const links = document.createElement('div'); links.className = 'web-source-items';
    const seen = new Set();
    for (const action of [...actions].reverse()) {
      let url = action.url || action.localUrl;
      if (url) { try { if (!['http:','https:'].includes(new URL(url).protocol)) url = null; } catch { url = null; } }
      const file = action.savedTo || (action.project && action.file ? `projects/${action.project}/${action.file}` : action.file || '');
      const archiveEntry=action.tool==='local_file_archive_find'&&action.metadataOnly===true&&action.inventoryOnly===true&&typeof action.entry==='string'?action.entry:null;
      const archiveOutcome=action.locationKind==='missing_archive_entry'?'Archive entry absent':action.locationKind==='ambiguous_archive_entry'?'Duplicate archive entries':action.locationKind==='archive_entry'?'Archive entry found':'Archive entry lookup';
      const openOutcome=action.tool==='local_file_open'&&action.success===true&&!action.error?({text:'Opened text',directory_inventory:'Folder inventory',archive_inventory:'Archive inventory only',file_metadata:'File metadata only',missing:'File not found'}[action.resultType]||null):null;
      const label = openOutcome?openOutcome+': '+file:archiveEntry!==null?archiveOutcome+': '+archiveEntry+' (inside '+file+')':action.tool === 'site_publish' ? 'Temporary public link' : action.tool === 'site_preview' ? 'Open site preview' : action.tool === 'site_clone' ? 'Site copied to project' : (file || String(action.tool || 'tool').replace('site_','').replaceAll('_',' '));
      const recovering = needsRecovery(action);
      const resolved = resolvedPatches.has(action) ? 'context_refreshed' : resolvedEdits.has(action) ? 'edit_corrected' : resolvedLaunches.has(action) ? 'launch_setup_resolved' : resolvedInputs.has(action) ? 'required_input_supplied' : null;
      const key = `${resolved ? resolved + ':' : recovering ? action.status + ':' : action.success === false || action.error ? 'failed:' : 'success:'}${url || file || `${action.tool}:${action.project}:${action.script || ''}`}${archiveEntry!==null?'::'+archiveEntry+':'+archiveOutcome:''}${openOutcome?'::'+openOutcome:''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const el = document.createElement(url ? 'a' : 'span');
      el.className = 'web-source-link';
      el.append(icon(url ? 'external' : 'terminal'), document.createTextNode((resolvedPatches.has(action) ? 'Context refreshed: ' : resolvedEdits.has(action) ? 'Edit corrected: ' : resolvedLaunches.has(action) ? 'Launch setup resolved: ' : resolvedInputs.has(action) ? 'Required input supplied: ' : action.status==='rate_limited'?(window.VantaActionDisplay?.cooldown(action)?.title||'Request cooldown')+': ':action.status==='needs_snapshot'?'Capture failed: ':computerObservationGuard(action)?action.completedActions>0?'Observation incomplete: ':action.status==='needs_vision'?'Needs vision model: ':'Needs current observation: ':browserLoginGuard(action)?'Finish browser sign-in: ':needsContext(action) ? 'Needs context: ' : needsCorrection(action) ? 'Edit needs correction: ' : needsSetup(action) ? pythonNeedsSetup(action)?action.artifactVerified&&action.buildSucceeded?'Built · unverified: ':'Python needs setup: ':'Launch needs setup: ' : needsInput(action) ? 'Needs input: ' : needsTarget(action) ? 'Needs target: ' : action.success === false || action.error ? 'Failed: ' : action.status === 'already_applied' ? 'Already applied: ' : '') + label));
      if (resolvedPatches.has(action)) el.title = 'This earlier patch was not applied. A later successful file update resolved the need for current text.';
      else if (resolvedEdits.has(action)) el.title = 'This earlier edit changed no file. A later successful update corrected the file.';
      else if (resolvedLaunches.has(action)) el.title = action.launched === true ? 'This earlier process started but setup remained incomplete. A later managed launch started successfully; application functionality remains unverified.' : 'This earlier launch did not start a process. A later managed launch started successfully; application functionality remains unverified.';
      else if (resolvedInputs.has(action)) el.title = 'A later command accepted the required arguments. This does not establish complete application functionality.';
      else if (recovering && action.detail) el.title = String(action.detail);
      else if (action.error) el.title = displayText(action.error);
      else if (action.success === false) el.title = displayText(action.detail || action.message || action.guidance || 'Tool action failed.');
      else if(openOutcome)el.title=[openOutcome,action.executedTool?'Operation: '+displayText(action.executedTool):'',displayText(action.detail||action.message)].filter(Boolean).join('\n');
      if (url) { el.href = url; el.target = '_blank'; el.rel = 'noopener noreferrer'; }
      if (file && url) el.title = file;
      links.append(el);
      if (seen.size >= 7) break;
    }
    panel.append(links);
    const localLinks=!message._streaming&&localResultLinks(actions,{sessionId:state.currentId,messageId:message.id});if(localLinks)panel.append(localLinks);
    const computerActivity=computerActivityView(actions);if(computerActivity){computerActivity.open=computerHistoryOpen;computerActivity.addEventListener('toggle',()=>{message._computerHistoryOpen=computerActivity.open;});panel.append(computerActivity);}
    const researchActivity=window.VantaResearchActivity?.create(actions);if(researchActivity)panel.append(researchActivity);
    if (recoveries.length) {
      const details = document.createElement('details'); details.className = 'build-checks agent-recovery-details'; details.open = true;
      const summary = document.createElement('summary');
      const pending = `${recoveries.length} tool action${recoveries.length === 1 ? '' : 's'} need${recoveries.length === 1 ? 's' : ''}`;
      summary.textContent = targetCount === recoveries.length ? `${recoveries.length} browser action${recoveries.length === 1 ? '' : 's'} need${recoveries.length === 1 ? 's' : ''} a target · interaction incomplete` : `${pending} ${contextCount === recoveries.length ? 'fresh context' : correctionCount === recoveries.length ? 'correction' : setupCount === recoveries.length ? 'setup' : inputCount === recoveries.length ? 'input' : 'attention'} · work incomplete`;
      if(observationCount+visionCount===recoveries.length)summary.textContent=`${recoveries.length} computer action${recoveries.length===1?'':'s'} need${recoveries.length===1?'s':''} ${visionCount===recoveries.length?'a vision model':observationCount===recoveries.length?'a current observation':'screen context'} · work incomplete`;
      if(loginCount===recoveries.length)summary.textContent='Finish browser sign-in · work incomplete';
      const list = document.createElement('ol'); list.className = 'agent-error-list';
      for (const action of recoveries) {
        const item = document.createElement('li');
        const patchRecovery = needsContext(action);
        const editRecovery = needsCorrection(action), launchRecovery = needsSetup(action), inputRecovery = needsInput(action);
        const computerGuard=computerObservationGuard(action),loginGuard=browserLoginGuard(action);
        const name = document.createElement('strong'); name.textContent = loginGuard?'Browser needs your sign-in':computerGuard?action.completedActions>0?'Input recorded · observation incomplete':action.status==='needs_vision'?'Computer needs a vision model':'Computer needs a current observation':patchRecovery ? 'Patch needs current text' : editRecovery ? 'Edit needs correction' : launchRecovery ? pythonNeedsSetup(action)?action.artifactVerified&&action.buildSucceeded?'Built · application verification incomplete':'Python workflow needs setup':'Launch needs setup' : inputRecovery ? 'Command needs input' : 'Browser needs a target'; item.append(name);
        const detail = document.createElement('p'); detail.className = 'agent-error-path'; detail.textContent = displayText(action.detail || action.error || (patchRecovery ? 'The file changed or the search text did not match. Current file context was returned.' : editRecovery ? 'The proposed edit did not pass syntax validation.' : launchRecovery ? action.launched === true ? 'Application setup is incomplete.' : 'The project needs setup before it can be launched.' : inputRecovery ? 'Required command arguments must be supplied before running this project.' : 'The target was unavailable. A fresh browser snapshot was returned.')); item.append(detail);
        if(loginGuard&&!action.detail&&!action.error)detail.textContent='Finish sign-in in the visible Vanta browser, then ask Vanta to continue. Opening the browser does not verify sign-in.';
        if(computerGuard){
          if(!action.detail&&!action.error)detail.textContent=action.status==='needs_vision'?'Choose a model that can interpret the saved screen image.':'Observe the current window before the next input.';
          const outcome=document.createElement('p');outcome.textContent=action.completedActions>0?`${action.completedActions} input action${action.completedActions===1?' was':'s were'} recorded. Inspect the current outcome before sending another input.`:'No computer input was sent for this action.';item.append(outcome);
        }
        if (patchRecovery || editRecovery) {
          const file = action.project && action.file ? `projects/${action.project}/${action.file}` : action.file || '';
          if (file) { const location = document.createElement('code'); location.className = 'agent-error-path'; location.textContent = String(file); item.append(location); }
          const applied = document.createElement('p'); applied.textContent = patchRecovery ? 'No patch was applied. The agent must inspect the current text before trying again.' : 'No file was changed. The agent must correct the proposed edit before trying again.'; item.append(applied);
        }
        if (launchRecovery || inputRecovery) {
          if (action.project || action.script) { const command = document.createElement('code'); command.className = 'agent-error-path'; command.textContent = `${action.project ? `projects/${action.project}` : 'Project'}${action.script ? ` · ${action.script}` : ''}`; item.append(command); }
          const launched = document.createElement('p'); launched.textContent = pythonNeedsSetup(action)?action.artifactVerified&&action.buildSucceeded?'The executable artifact was built. Application behavior remains unverified until the required checks pass.':'The Python workflow is incomplete. Vanta must resolve the recorded setup or project information before continuing.':inputRecovery ? action.launched === false ? 'No process was started. Supply the required arguments before trying again.' : 'The requested run is incomplete. Supply the required arguments before trying again.' : action.launched === true ? 'The application process started, but setup is incomplete. The agent must complete project setup before trying again.' : 'No process was started. The agent must complete project setup before trying again.'; item.append(launched);
        }
        if ((editRecovery || launchRecovery || inputRecovery) && action.diagnostics) { const diagnostics = document.createElement('pre'); diagnostics.className = 'agent-error-message'; diagnostics.textContent = displayText(action.diagnostics); item.append(diagnostics); }
        if (Number.isInteger(action.completedSteps) && action.completedSteps >= 0) {
          const completed = document.createElement('p'); completed.textContent = `${action.completedSteps} earlier step${action.completedSteps === 1 ? '' : 's'} completed. This browser interaction is incomplete.`; item.append(completed);
        }
        if (action.guidance) { const guidance = document.createElement('p'); guidance.textContent = String(action.guidance); item.append(guidance); }
        try {
          const screenshot = new URL(action.screenshotCaptured===false||action.status==='needs_snapshot'?undefined:action.screenshotUrl, location.href);
          if (!screenshot.username && !screenshot.password && screenshot.origin === location.origin && /^\/api\/computer\/screenshots\/[a-f0-9-]{36}\.png$/i.test(screenshot.pathname) && !screenshot.search && !screenshot.hash) {
            const link = document.createElement('a'); link.className = 'web-source-link'; link.href = screenshot.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.append(icon('external'), document.createTextNode(computerGuard?'Open saved computer observation':'Open browser snapshot')); item.append(link);
          }
        } catch { /* malformed or absent snapshots are not links */ }
        list.append(item);
      }
      details.append(summary, list); panel.append(details);
    }
    if (failures.length) {
      const details = document.createElement('details'); details.className = 'agent-error-details'; details.open = true;
      const summary = document.createElement('summary'); summary.textContent = `${failed} failed tool action${failed === 1 ? '' : 's'} · error details`;
      const list = document.createElement('ol'); list.className = 'agent-error-list';
      for (const action of failures) {
        const completedInspection=completedArchiveInspection(action);
        const item = document.createElement('li');
        const name = document.createElement('strong'); name.textContent = String(action.tool || 'Tool'); item.append(name);
        const file = action.savedTo || (action.project && action.file ? `projects/${action.project}/${action.file}` : action.file || '');
        if (file) { const location = document.createElement('code'); location.className = 'agent-error-path'; location.textContent = String(file); item.append(location); }
        const error = document.createElement('pre'); error.className = 'agent-error-message';
        const diagnostics = [], recorded = new Set();
        for (const key of ['error','screenshotError','detail','message','diagnostics','stderr','stdout','output','guidance']) {
          const value = action[key] == null ? '' : displayText(action[key]);
          if (value.trim() && !recorded.has(value.trim())) { recorded.add(value.trim()); diagnostics.push(key==='guidance'&&completedInspection?'Original failure guidance (inspection has since completed):\n'+value:value); }
        }
        if (!diagnostics.length) diagnostics.push(Number.isInteger(action.exitCode)
          ? `Process exited with code ${action.exitCode}. No diagnostic output was captured in this saved action.`
          : 'Tool action failed. No diagnostic details were recorded in this saved action.');
        else if (Number.isInteger(action.exitCode)) diagnostics.push(`Recorded process exit code: ${action.exitCode}`);
        if (typeof action.code === 'string' && action.code.trim()) diagnostics.push('Error code: ' + displayText(action.code));
        if (completedInspection) {
          diagnostics.push('Completed read-only inspection: '+completedInspection.tool+(completedInspection.reused?' (reused recorded result)':'')+'.'+(completedInspection.totalEntries===null?'':' Archive contains '+completedInspection.totalEntries+' entries.')+(completedInspection.hasMore?' This inventory page is partial.':'')+' No archive member contents were opened or decoded. The original text operation still failed; this inspection does not complete the requested task.');
        } else if (typeof action.nextTool?.name === 'string' && action.nextTool.name.trim()) {
          const args = action.nextTool.arguments;
          diagnostics.push('Suggested next tool: ' + displayText(action.nextTool.name) + (args == null ? '' : '\nArguments: ' + displayText(typeof args === 'string' ? args : JSON.stringify(args))));
        }
        error.textContent = diagnostics.join('\n\n');
        item.append(error);window.VantaActionDisplay?.appendCooldown(item,action);if(Number.isInteger(action.completedSteps)&&action.completedSteps>=0){const completed=document.createElement('p');completed.textContent=`${action.completedSteps} earlier browser step${action.completedSteps===1?'':'s'} completed.`;item.append(completed);}if(action.screenshotCaptured===false||action.status==='needs_snapshot'){const capture=document.createElement('p');capture.textContent='No fresh screenshot was captured for this action.';item.append(capture);}list.append(item);
      }
      details.append(summary, list); panel.append(details);
    }
    const auditReviews=actions.filter(action=>Array.isArray(action.warnings)&&action.warnings.length);
    if(auditReviews.length){
      const details=document.createElement('details');details.className='agent-error-details';
      const summary=document.createElement('summary');summary.textContent='Visual audit · contrast review remains';
      const list=document.createElement('ul');list.className='agent-error-list';
      for(const action of auditReviews)for(const warning of action.warnings){const item=document.createElement('li');item.textContent=String(warning);list.append(item);}
      details.append(summary,list);panel.append(details);
    }
    for(const action of actions){
      if(!action.testReport)continue;
      const report=testReportView(action.testReport,action);if(report)panel.append(report);
    }
    article.querySelector('.message-body')?.insertAdjacentElement('afterend', panel);
  }

  function testReportView(report,context={}) {
    if(!report||typeof report!=='object')return null;
    const count=value=>Number.isInteger(value)&&value>=0?value:'unknown';
    const passed=context.success!==false&&report.status==='passed'&&report.executed>0&&report.passed>0&&report.failed===0&&report.errors===0&&report.collectionErrors===0&&report.unexpectedSuccesses===0;
    const view=document.createElement('section');view.className=`team-validation python-test-report ${passed?'pass':'warn'}`;view.dataset.status=String(report.status||'unknown');
    const names={passed:passed?'Recorded test run passed':'Test report needs review',no_tests:'No tests discovered · verification incomplete',all_skipped:'All tests skipped · verification incomplete',needs_setup:'Test runtime needs setup',needs_input:'Test configuration needs input'};
    const title=document.createElement('strong');title.textContent=`${String(report.framework||'Python')} · ${names[report.status]||'Test run failed or incomplete'}`;view.append(title);
    if(context.project){const location=document.createElement('p');location.textContent=`${context.project} · ${context.script||'test'}`;view.append(location);}
    const counts=document.createElement('p');counts.className='python-test-counts';counts.textContent=`Collected ${count(report.collected)} · Ran ${count(report.testsRun)} · Executed ${count(report.executed)} · Passed ${count(report.passed)} · Failed ${count(report.failed)} · Errors ${count(report.errors)} · Skipped ${count(report.skipped)}`;view.append(counts);
    if(report.expectedFailures||report.unexpectedSuccesses||report.collectionErrors){const other=document.createElement('p');other.textContent=`Expected failures ${count(report.expectedFailures)} · Unexpected successes ${count(report.unexpectedSuccesses)} · Collection errors ${count(report.collectionErrors)}`;view.append(other);}
    for(const text of [report.message,report.guidance])if(text){const note=document.createElement('p');note.textContent=String(text);view.append(note);}
    const scope=document.createElement('p');scope.textContent='These counts describe this test run; full application behavior depends on test coverage.';view.append(scope);
    return view;
  }
  window.VantaTestResults=Object.freeze({create:testReportView});

  function pendingCommandLines(item) {
    const install = item.installCommand || (item.projectType === 'python' ? 'python -m pip install -r requirements.txt' : 'npm install');
    return [...(item.install ? [install] : []), ...(item.scripts || []).map(script => script.command || (item.projectType === 'python' ? `Python task: ${script.name}` : `npm run ${script.name}`))];
  }

  function updateWorkflowPanel(article, message) {
    article.querySelector('.build-workflow')?.remove();
    const workflow = message.workflow;
    if (!workflow || workflow.kind !== 'build') return;
    const titles = { verified: 'Listed checks passed', files_created: 'Files saved · verification pending', awaiting_run: 'Files saved · local build approval needed', launched: 'Application launched · functionality unverified', completed: 'Local command completed', failed: 'Build checks failed', blocked: 'Work needs correction or setup', not_started: 'Build not started' };
    const panel = document.createElement('section'); panel.className = `build-workflow build-${workflow.status || 'not_started'}`;
    const heading = document.createElement('strong'); heading.className = 'build-heading'; heading.append(icon('terminal'), document.createTextNode(titles[workflow.status] || 'Build progress')); panel.append(heading);
    if (workflow.message) { const text = document.createElement('p'); text.textContent = workflow.message; panel.append(text); }
    if (workflow.projects?.length) { const text = document.createElement('p'); text.className = 'build-projects'; text.textContent = workflow.projects.map(project => `projects/${project}`).join(' · '); panel.append(text); }
    const files = Array.isArray(workflow.files) ? workflow.files : [], executed = Array.isArray(workflow.commands) ? workflow.commands : [];
    if (files.length || executed.length) { const text = document.createElement('p'); text.className = 'build-evidence'; text.textContent = `${files.length} saved file actions · ${executed.length} command results`; panel.append(text); }
    if (executed.length) { const list = document.createElement('ul'); for (const command of executed.slice(-6)) { const item = document.createElement('li'); const result = !command.success || command.error ? 'failed' : command.launchManaged ? `${command.running ? 'running' : 'completed'} · functionality unverified` : 'passed'; item.textContent = `${command.project || 'Project'} · ${command.script || 'command'} · ${result}${Number.isInteger(command.exitCode) ? ` (exit ${command.exitCode})` : ''}${command.error ? `: ${String(command.error).slice(0,300)}` : ''}`; list.append(item); } panel.append(list); }
    const pending = Array.isArray(workflow.pendingRuns) ? workflow.pendingRuns : [];
    for (const item of pending.slice(0,5)) {
      const block = document.createElement('div'); block.className = 'build-command-group';
      const title = document.createElement('b'); title.textContent = item.project || 'Local project'; block.append(title);
      const commands = pendingCommandLines(item);
      const code = document.createElement('pre'); code.textContent = commands.join('\n').slice(0,3000); block.append(code); panel.append(block);
    }
    const findings = [];
    for (const check of (workflow.checks || []).slice(-5)) {
      for (const failure of (check.failures || []).slice(0,3)) findings.push(`${check.project}: ${failure}`);
      for (const skipped of (check.skipped || []).slice(0,2)) findings.push(`${check.project}: ${skipped}`);
    }
    for (const blocker of (workflow.blockers || []).slice(0,4)) findings.push(blocker.message || String(blocker.code || ''));
    if (findings.length) { const list = document.createElement('ul'); for (const finding of [...new Set(findings)].slice(0,7)) { const item = document.createElement('li'); item.textContent = finding; list.append(item); } panel.append(list); }
    if (workflow.checks?.length) {
      const details = document.createElement('details'); details.className = 'build-checks'; const summary = document.createElement('summary'); summary.textContent = 'View validation checks'; details.append(summary);
      const list = document.createElement('ul'); for (const check of workflow.checks.slice(-5)) { for (const result of (check.checks || []).slice(0,10)) { const item = document.createElement('li'); item.textContent = `${check.project}: ${result}`; list.append(item); } } details.append(list); panel.append(details);
    }
    const latestAssistant = [...(state.current?.messages || [])].reverse().find(item => item.role === 'assistant' && !item.regenerationAttempt);
    const canContinue = !message._streaming && latestAssistant?.id === message.id;
    if (canContinue && workflow.canResumeWithRun) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'build-continue'; button.textContent = 'Enable local build and continue'; button.addEventListener('click', () => resumeLocalBuild(workflow, true)); panel.append(button);
    } else if (canContinue && ['failed','not_started','files_created'].includes(workflow.status)) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'build-continue'; button.textContent = 'Continue building locally'; button.addEventListener('click', () => resumeLocalBuild(workflow)); panel.append(button);
    }
    if (workflow.draftText) {
      const details = document.createElement('details'); details.className = 'build-draft'; const summary = document.createElement('summary'); summary.textContent = 'Draft response · not executed'; const body = document.createElement('div'); body.className = 'message-body'; body.innerHTML = renderMarkdown(workflow.draftText); details.append(summary,body); panel.append(details);
    }
    article.querySelector('.message-body')?.insertAdjacentElement('afterend',panel);
  }

  async function resumeLocalBuild(workflow, enableRun = false) {
    if (state.streaming) { showToast('Wait for the current response or stop it first.'); return; }
    if (!canGenerate()) { showToast(generationUnavailableMessage()); return; }
    if (enableRun && !settings.run) {
      settings.run = true;
    }
    settings.agent = true; updateSettingsUI(); saveSettings();
    const projects = (workflow.projects || []).join(', ');
    els.input.value = `Continue building and verifying this request locally: ${String(workflow.objective || '').slice(0,3000)}${projects ? `\nUse the saved project(s): ${projects}.` : ''}\nCreate and update the actual files, run the available checks and report verified results. Do not replace the implementation with copy/paste setup instructions.`;
    resizeComposer(); await submitMessage();
  }

  function formatStats(stats) {
    if (!stats || typeof stats !== 'object') return '';
    const count = Number(stats.eval_count ?? stats.outputTokens ?? stats.tokens);
    const duration = Number(stats.eval_duration ?? stats.evalDuration);
    const rate = Number(stats.tokensPerSecond ?? (count > 0 && duration > 0 ? count / (duration / 1e9) : 0));
    if (Number.isFinite(rate) && rate > 0) return `${rate.toFixed(1)} tok/s`;
    if (Number.isFinite(count) && count > 0) return `${count} tokens`;
    return '';
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }

  function renderInline(raw) {
    return String(raw).split(/(`[^`]*`)/g).map(part => {
      if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      let html = escapeHtml(part);
      html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
      html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label, href) => {
        const decoded = href.replace(/&amp;/g, '&');
        try {
          const url = new URL(decoded);
          if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return label;
          return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        } catch { return label; }
      });
      return html;
    }).join('');
  }

  function renderMarkdown(raw) {
    const lines = String(raw).replace(/\r\n?/g, '\n').split('\n');
    const out = []; let paragraph = []; let list = null; let code = null;
    function flushParagraph() { if (paragraph.length) { out.push(`<p>${renderInline(paragraph.join(' '))}</p>`); paragraph = []; } }
    function flushList() { if (list) { out.push(`<${list.type}>${list.items.map(item => `<li>${renderInline(item)}</li>`).join('')}</${list.type}>`); list = null; } }
    function flushCode() { if (code) { out.push(`<pre><code>${escapeHtml(code.lines.join('\n'))}</code></pre>`); code = null; } }
    for (const line of lines) {
      const fence = line.match(/^\s*```/);
      if (fence) { flushParagraph(); flushList(); if (code) flushCode(); else code = { lines: [] }; continue; }
      if (code) { code.lines.push(line); continue; }
      if (!line.trim()) { flushParagraph(); flushList(); continue; }
      const heading = line.match(/^\s*(#{1,3})\s+(.+)$/);
      if (heading) { flushParagraph(); flushList(); const level = heading[1].length; out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`); continue; }
      if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { flushParagraph(); flushList(); out.push('<hr>'); continue; }
      const quote = line.match(/^\s*>\s?(.*)$/);
      if (quote) { flushParagraph(); flushList(); out.push(`<blockquote>${renderInline(quote[1])}</blockquote>`); continue; }
      const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
      const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (unordered || ordered) {
        flushParagraph(); const type = unordered ? 'ul' : 'ol';
        if (list && list.type !== type) flushList();
        if (!list) list = { type, items: [] };
        list.items.push((unordered || ordered)[1]); continue;
      }
      flushList(); paragraph.push(line.trim());
    }
    flushParagraph(); flushList(); flushCode();
    return out.join('') || '<p></p>';
  }

  function scrollBottom(force = false) {
    const area = els.conversationArea;
    if (force || area.scrollHeight - area.scrollTop - area.clientHeight < 180) {
      requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
    }
  }

  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); showToast('Copied to clipboard'); }
    catch { showToast('Clipboard access is unavailable'); }
  }

  function resizeComposer() {
    els.input.style.height = 'auto';
    els.input.style.height = `${Math.min(200, els.input.scrollHeight)}px`;
  }

  async function submitMessage() {
    const content = els.input.value.trim();
    if (!content || state.streaming || state.submitting || state.localFilesBusy) return;
    if (!canGenerate()) { showToast(generationUnavailableMessage()); return; }
    state.submitting=true;renderLocalFiles();
    try {
      if (!state.currentId) {
        const data = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ model: requestModel() }) });
        state.current = data.session;
        state.currentId = data.session.id;
        rememberLocalFileDraft(state.currentId);localFilesBySession.delete(NEW_LOCAL_FILES_KEY);localFileDrafts.delete(NEW_LOCAL_FILES_KEY);saveLocalFileDrafts();
        try { localStorage.setItem(LAST_SESSION_KEY, state.currentId); } catch { /* storage unavailable */ }
        await refreshSessions();
      }
      if (!Array.isArray(state.current.messages)) state.current.messages = [];
      state.current.model = requestModel();
      const user = { id: `pending-user-${Date.now()}`, role: 'user', content, createdAt: new Date().toISOString() };
      state.current.messages.push(user);
      els.input.value = ''; resizeComposer();
      renderConversation();
      await streamResponse('messages', content);
    } catch (error) { showToast(error.message); }
    finally {state.submitting=false;renderLocalFiles();}
  }

  async function regenerate() {
    if (state.streaming || state.submitting || state.localFilesBusy || !state.currentId) return;
    const messages = state.current?.messages || [];
    const lastUser = [...messages].reverse().find(message => message.role === 'user');
    if (!lastUser) return;
    if (!canGenerate()) { showToast(generationUnavailableMessage()); return; }
    if (messages[messages.length - 1]?.role === 'assistant') messages.pop();
    renderConversation();
    await streamResponse('regenerate', lastUser.content);
  }

  async function streamResponse(endpoint, content) {
    const id = state.currentId;
    const placeholder = { id: `stream-${Date.now()}`, role: 'assistant', content: '', thinking: '', agentMode: settings.agent, _streaming: true };
    state.current.messages.push(placeholder);
    state.streamMessage = placeholder;
    state.stopRequested = false;state.runControl=null;
    setBusy(true); startResponseTimer(placeholder); renderConversation();
    state.streamController = new AbortController();
    let finished = false;
    let responseMessage = placeholder;
    let responseState = 'interrupted';
    let timerFinished = false;
    let streamError = null;
    let messageAccepted = false;
    const performance=effectivePerformance();
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, model: requestModel(), cloudMode: state.cloudMode, web: settings.web, agent: settings.agent, run: settings.agent && settings.run, computer: settings.agent && settings.computer, computerWorkspace: settings.computerWorkspace, localFiles:state.localFiles.map(item=>item.id), publish: settings.agent && settings.publish, behavior: settings.behavior, systemInstructions: settings.systemInstructions, performance_mode:performance.performance_mode,profile:performance.profile, keep_alive:performance.keep_alive, responseStartedAt: placeholder._responseStartedAt, options: { temperature: settings.temperature, num_ctx: performance.num_ctx, num_thread:performance.num_thread,num_gpu:performance.num_gpu,think: settings.think } }),
        signal: state.streamController.signal,
      });
      if (!response.ok) {
        let payload = null; try { payload = await response.json(); } catch { /* non-json error */ }
        throw new Error(payload?.error || `Generation failed (${response.status})`);
      }
      if (!response.body) throw new Error('Streaming is unavailable in this browser.');
      messageAccepted = true;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const processLine = line => {
        if (!line.trim()) return;
        let event; try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'delta') { placeholder.content += event.content || ''; scheduleStreamingRender(); }
        if (event.type === 'thinking') { placeholder.thinking += event.content || ''; scheduleStreamingRender(); }
        if (event.type === 'recovery') {
          placeholder.recovery = event.recovery;
          // The server replaces only the aborted generation, retaining prior tool results.
          if (typeof event.content === 'string') placeholder.content = event.content;
          if (typeof event.thinking === 'string') placeholder.thinking = event.thinking;
          if (event.recovery?.status === 'recovered') placeholder.webStatus = 'Model recovered · continuing';
          scheduleStreamingRender();
        }
        if (event.type === 'web_status') { placeholder.webStatus = event.text || ''; scheduleStreamingRender(); }
        if(event.type==='run_control'){state.runControl=event.control;placeholder.control=event.control;renderRunControl();scheduleStreamingRender();}
        if (event.type === 'activity') { placeholder.activity=event.activity||null; scheduleStreamingRender(); }
        if (event.type === 'model_waiting') { placeholder.modelWaiting=event.waiting||null; scheduleStreamingRender(); }
        if (event.type === 'sources') { placeholder.sources = event.sources || []; scheduleStreamingRender(); }
        if (event.type === 'agent_actions') { placeholder.actions = event.actions || []; scheduleStreamingRender(); }
        if (event.type === 'workflow') { placeholder.workflow = event.workflow; scheduleStreamingRender(); }
        if (event.type === 'team') { placeholder.team = event.team || null; document.dispatchEvent(new CustomEvent('vanta-team-updated',{detail:{team:placeholder.team}})); scheduleStreamingRender(); }
        if (event.type === 'routing') { placeholder.routing = event.routing || event; scheduleStreamingRender(); }
        if (event.type === 'heartbeat' || event.type === 'progress') {
          if (event.text) { placeholder.webStatus = event.text; scheduleStreamingRender(); }
        }
        if (event.type === 'error') {
          streamError = event.error || 'Generation failed';
          placeholder.error = streamError;
          scheduleStreamingRender();
        }
        if (event.type === 'done') {
          finished = true;
          const actual = event.message || { ...placeholder, _streaming: false };
          actual._streaming = false;
          actual._computerHistoryOpen=placeholder._computerHistoryOpen===true;
          if (actual.team) document.dispatchEvent(new CustomEvent('vanta-team-updated',{detail:{team:actual.team}}));
          if (streamError && !actual.error) actual.error = streamError;
          if (event.stats && !actual.stats) actual.stats = event.stats;
          actual._responseStartedAt = placeholder._responseStartedAt;
          actual._responseElapsedMs = responseElapsedMs(placeholder) || 0;
          responseState = ['completed','stopped','interrupted'].includes(actual.responseState) ? actual.responseState
            : event.stopped && state.stopRequested ? 'stopped'
            : event.stopped || actual.error || event.complete === false ? 'interrupted' : 'completed';
          responseMessage = actual;
          finishResponseTimer(actual, responseState);
          timerFinished = true;
          const index = state.current.messages.indexOf(placeholder);
          if (index >= 0) state.current.messages[index] = actual;
          const previousArticle=Array.from(els.messages.children).find(node=>node.dataset.messageId===placeholder.id);
          if(previousArticle&&actual.id)previousArticle.dataset.messageId=actual.id;
          renderMessages();
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
          processLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) processLine(buffer);
      if (!finished) throw new Error(responseErrorText(streamError) || 'The connection ended before Vanta finished the response. You can regenerate this reply.');
    } catch (error) {
      placeholder._streaming = false;
      if (!finished) {
        responseState = state.stopRequested ? 'stopped' : 'interrupted';
        if (!state.stopRequested) {
          placeholder.error = streamError || error.message || 'The connection to Vanta was interrupted.';
          responseMessage.error = placeholder.error;
        }
      }
    } finally {
      if (!timerFinished) finishResponseTimer(responseMessage, responseState);
      state.streamController = null; state.streamMessage = null;
      setBusy(false);
      await refreshSessions();
      await refreshCloud();
      if (state.currentId === id) {
        try {
          const data = await request(`/api/sessions/${encodeURIComponent(id)}`);
          if (responseMessage.error) {
            const saved = [...data.session.messages].reverse().find(message => message.role === 'assistant');
            if (saved?.responseState === 'interrupted' && !saved.error) saved.error = responseMessage.error;
            else if (!saved || data.session.messages.at(-1)?.role === 'user') data.session.messages.push({ ...responseMessage, _streaming: false });
          }
          state.current = data.session;
          if(messageAccepted&&Array.isArray(data.session.localFiles)){state.localFiles=normalizeLocalFiles(data.session.localFiles);localFilesBySession.set(id,[...state.localFiles]);localFileDrafts.delete(id);saveLocalFileDrafts();}renderLocalFiles();
          renderConversation(); renderSessions();
        } catch { /* keep locally rendered response */ }
      }
      els.input.focus();
      scheduleChatTeamRefresh();
    }
  }

  function scheduleStreamingRender() {
    if (state.renderScheduled) return;
    state.renderScheduled = true;
    requestAnimationFrame(() => {
      state.renderScheduled = false;
      const message = state.streamMessage;
      if (!message) return;
      const node = Array.from(els.messages.children).find(child => child.dataset.messageId === message.id);
      if (!node) return;
      const body = node.querySelector('.message-body');
      if(body._vantaRenderedContent!==(message.content||'')||body._vantaRenderedStreaming!==true){body.innerHTML=message.content?`${renderMarkdown(message.content)}<span class="cursor"></span>`:'<span class="typing-dots"><i></i><i></i><i></i></span>';body._vantaRenderedContent=message.content||'';body._vantaRenderedStreaming=true;}
      let thinking = node.querySelector('.thinking-box');
      if (message.thinking) {
        if (!thinking) {
          thinking = document.createElement('details'); thinking.className = 'thinking-box';
          const summary = document.createElement('summary'); summary.textContent = 'Thinking process';
          const content = document.createElement('div'); content.className = 'thinking-content';
          thinking.append(summary, content); node.insertBefore(thinking, body);
        }
        const thinkingContent=thinking.querySelector('.thinking-content');if(thinkingContent._vantaRenderedThinking!==message.thinking){thinkingContent.textContent=message.thinking;thinkingContent._vantaRenderedThinking=message.thinking;}
      } else thinking?.remove();
      updateResponseTiming(node, message); updateResponseError(node, message); updateResponseRecovery(node, message); updateRoutingPanel(node, message); updateTeamPanel(node, message); updateWebProgress(node, message); updateSourcePanel(node, message); updateAgentPanel(node, message); updateWorkflowPanel(node, message); updateActivityPanel(node,message);
      scrollBottom();
    });
  }

  async function stopGeneration() {
    if (!state.streaming || !state.currentId) return;
    state.stopRequested = true;
    renderRunControl();
    try { await request(`/api/sessions/${encodeURIComponent(state.currentId)}/cancel`, { method: 'POST', body: '{}' }); }
    catch (error) { state.stopRequested = false;renderRunControl();showToast(error.message); }
  }

  let overlayReturnFocus = null;
  function closeOverlays() {
    const wasOpen = els.inspector.classList.contains('open') || els.sidebar.classList.contains('open');
    els.sidebar.classList.remove('open'); els.inspector.classList.remove('open'); els.scrim.hidden = true;
    els.inspector.inert = true; els.inspector.setAttribute('aria-hidden','true');
    $('#open-inspector').setAttribute('aria-expanded','false');
    if(wasOpen && overlayReturnFocus?.isConnected) overlayReturnFocus.focus({preventScroll:true});
    overlayReturnFocus = null;
  }

  function toggleOverlay(which) {
    const target = which === 'sidebar' ? els.sidebar : els.inspector;
    if(target.classList.contains('open')) return closeOverlays();
    closeOverlays();
    overlayReturnFocus = which === 'sidebar' ? $('#open-sidebar') : $('#open-inspector');
    target.classList.add('open'); els.scrim.hidden = false;
    if(which==='inspector'){
      els.inspector.inert = false; els.inspector.setAttribute('aria-hidden','false');
      $('#open-inspector').setAttribute('aria-expanded','true'); $('#close-inspector').focus({preventScroll:true});
    }
  }

  function closeComposerTools(){const menu=$('#composer-tools');if(menu)menu.open=false;}


  function renderComputerCapabilities() {
    if(!els.computerCard)return;
    const capability=state.status?.capabilities?.computer;
    const enabled=settings.agent&&settings.computer;
    const checked=typeof capability?.runtimeReady==='boolean'||typeof capability?.ready==='boolean';
    const ready=capability?.runtimeReady===true||capability?.ready===true;
    const unavailable=capability?.available===false||checked&&!ready;
    const status=!enabled?'off':unavailable?'unavailable':ready?'ready':'checking';
    els.computerCard.dataset.status=status;
    els.computerCardTitle.textContent=!settings.agent?'Enable Agent for computer control':!settings.computer?'Computer control is off':unavailable?'Computer control needs setup':ready?'Computer control ready':'Runtime not checked';
    const reason=typeof capability?.reason==='string'?capability.reason:typeof capability?.error==='string'?capability.error:'';
    els.computerCardDetail.textContent=!settings.agent?'Your saved Computer choice is kept. Enable Agent to use it.':!settings.computer?'Enable Computer in the composer to allow new computer actions.':unavailable?reason||'The desktop runtime is unavailable. Existing errors remain in the response.':ready?'Ask in chat to work with an app. Saved observations and actual action results appear under the response.':reason||'Waiting for the server to report desktop runtime readiness.';
    els.computerCardTools.replaceChildren();
    const supported=[['desktopWindows','Window list'],['windowSnapshot','Window images'],['inspect','Window text'],['desktopClick','Click'],['keyboard','Keys'],['scroll','Scroll'],['drag','Drag'],['launch','Open apps']];
    for(const [key,label] of supported)if(capability?.[key]===true){const item=document.createElement('span');item.textContent=label;els.computerCardTools.append(item);}
    els.computerCardTools.hidden=!els.computerCardTools.childElementCount;
    const model=modelDetails(),capabilities=model?.capabilities;
    const vision=capability?.vision;
    if(Array.isArray(capabilities)&&capabilities.includes('vision'))els.computerVisionStatus.textContent='Screen images · supported by the selected model';
    else if(Array.isArray(capabilities))els.computerVisionStatus.textContent=(vision?.available===true?`Screen images need a vision model${Array.isArray(vision.models)&&vision.models.length?` · ${vision.models.length} installed`:''}.`:'Selected model has no screen vision.')+(enabled&&ready&&capability?.inspect===true?' Window text is available.':'');
    else els.computerVisionStatus.textContent=typeof vision?.reason==='string'?vision.reason:'Screen understanding has not been checked for the selected model.';
  }

  function pythonBuildSource(){
    const selected=pythonBuild.target?.value||'project';
    if(selected.startsWith('original:'))return {selectionId:selected.slice(9)};
    const project=pythonBuild.project?.value.trim()||'';
    if(!/^[a-z0-9][a-z0-9-]{0,49}$/.test(project))throw Error('Choose an original folder or enter the project folder name, such as my-python-app.');
    return {project};
  }
  function pythonSourceKey(source){return source.selectionId?'original:'+source.selectionId:'project:'+source.project;}
  function pythonConfig(){return {backend:pythonBuild.backend.value,mode:pythonBuild.mode.value,entryPoint:pythonBuild.entry.value.trim()||'main.py',...(pythonBuild.version.value?{pythonVersion:pythonBuild.version.value}:{}),...(pythonBuild.backend.value==='nuitka'?{compiler:pythonBuild.compiler.value}:{})};}
  function renderPythonBuildControls(){
    if(!pythonBuild.panel)return;
    const runEnabled=settings.agent&&settings.run;
    if(!pythonBuildState.busy&&!pythonBuildState.unverified){
      const chosen=pythonBuild.target.value,folders=state.localFiles.filter(item=>item.kind==='folder');
      const desired=['project',...folders.map(item=>'original:'+item.id)];
      if(JSON.stringify([...pythonBuild.target.options].map(item=>item.value))!==JSON.stringify(desired)){
        pythonBuild.target.replaceChildren(new Option('Project folder','project'));
        for(const folder of folders){const option=new Option('Original · '+folder.name,'original:'+folder.id);option.title=folder.path;pythonBuild.target.append(option);}
        pythonBuild.target.value=desired.includes(chosen)?chosen:'project';
      }
      if(!pythonBuildState.targetDirty&&!pythonBuild.project.value){
        const messages=state.current?.messages||[],last=[...messages].reverse().find(message=>message.role==='assistant'&&(message.team?.project||(message.actions||[]).some(action=>action.project)));
        const candidates=[...new Set([...(last?.team?.type!=='local-edit'&&last?.team?.project?[last.team.project]:[]),...(last?.actions||[]).map(action=>action.project)].filter(project=>typeof project==='string'&&/^[a-z0-9][a-z0-9-]{0,49}$/.test(project)))];
        if(candidates.length===1)pythonBuild.project.value=candidates[0];
      }
      if(pythonBuildState.backend!==pythonBuild.backend.value){
        const previous=pythonBuild.mode.value,modes=pythonBuild.backend.value==='cx_freeze'?[['directory','Directory'],['installer','MSI installer']]:[['directory','Directory'],['onefile','Single EXE']];
        pythonBuild.mode.replaceChildren(...modes.map(([value,label])=>new Option(label,value)));pythonBuild.mode.value=modes.some(([value])=>value===previous)?previous:'directory';pythonBuildState.backend=pythonBuild.backend.value;
      }
    }
    pythonBuild.projectRow.hidden=pythonBuild.target.value!=='project';
    pythonBuild.compilerRow.hidden=pythonBuild.backend.value!=='nuitka';
    pythonBuild.permission.textContent=runEnabled?'Run is on · installation, builds and executable checks are available.':'Run is off · tool and repository inspection remain available. Enable Run for build actions.';
    let sourceKey=null;try{sourceKey=pythonSourceKey(pythonBuildSource());}catch{}
    const matchingBuild=pythonBuildState.lastBuild&&pythonBuildState.lastBuild.sourceKey===sourceKey&&pythonBuildState.lastBuild.backend===pythonBuild.backend.value;
    for(const button of pythonBuild.panel.querySelectorAll('[data-python-action]')){
      const action=button.dataset.pythonAction,readOnly=['status','inspect','git-status','git-diff'].includes(action);
      button.disabled=pythonBuildState.busy||pythonBuildState.unverified&&!['status','inspect'].includes(action)||!readOnly&&!runEnabled||['smoke','benchmark'].includes(action)&&!matchingBuild;
      button.title=!readOnly&&!runEnabled?'Enable Run in the composer to use this action.':['smoke','benchmark'].includes(action)&&!matchingBuild?'Build this source with the selected backend first.':'';
    }
    for(const field of pythonBuild.panel.querySelectorAll('input,select,textarea'))field.disabled=pythonBuildState.busy||pythonBuildState.unverified;
    pythonBuild.stop.hidden=!pythonBuildState.busy&&!pythonBuildState.unverified;pythonBuild.stop.disabled=!pythonBuildState.jobId;
    if(pythonBuildState.lastBuild?.sourceKey!==sourceKey)pythonBuild.artifacts.hidden=true;
    if(pythonBuildState.planSourceKey!==sourceKey)pythonBuild.plan.hidden=true;
  }
  async function loadPythonProjects(){
    if(pythonBuildState.projectsLoaded||pythonBuildState.projectsLoading)return;
    pythonBuildState.projectsLoading=true;
    try{const data=await request('/api/projects');pythonBuild.projectOptions.replaceChildren(...(data.projects||[]).filter(item=>typeof item==='string').map(project=>new Option(project,project)));pythonBuildState.projectsLoaded=true;}
    catch(error){pythonBuild.status.textContent='Project list could not load: '+error.message;}
    finally{pythonBuildState.projectsLoading=false;renderPythonBuildControls();}
  }
  function pythonBuildLog(text){
    if(typeof text!=='string'||!text)return;
    pythonBuildState.log.push(text);pythonBuild.log.textContent=pythonBuildState.log.join('\n');pythonBuild.receipt.hidden=false;
  }
  function pythonPlan(plan,source){
    if(!plan||typeof plan!=='object')return;
    pythonBuild.plan.replaceChildren();const title=document.createElement('strong');title.textContent='Vanta’s build plan';pythonBuild.plan.append(title);
    const list=document.createElement('dl');
    for(const [key,value]of Object.entries(plan)){
      if(value===undefined||value===null||value==='')continue;
      const label=document.createElement('dt');label.textContent=key.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ');
      const text=document.createElement('dd');text.textContent=typeof value==='string'?value:JSON.stringify(value,null,2);list.append(label,text);
    }
    pythonBuild.plan.append(list);pythonBuild.plan.hidden=false;pythonBuildState.planSourceKey=source?pythonSourceKey(source):null;
  }
  function pythonCapabilities(data){
    const entry=data?.status&&typeof data.status==='object'?data.status:data,value={...entry,...(data?.git?{git:data.git}:{})};
    pythonBuild.capabilities.replaceChildren();
    for(const [name,entry]of Object.entries(value||{})){
      if(!['python','interpreter','environments','environment','backends','packagers','compiler','git','tools','reason','message'].includes(name))continue;
      const line=document.createElement('p'),label=document.createElement('strong');label.textContent=name.replaceAll('_',' ')+': ';line.append(label,document.createTextNode(typeof entry==='string'?entry:JSON.stringify(entry,null,2)));pythonBuild.capabilities.append(line);
    }
    if(!pythonBuild.capabilities.childElementCount){const line=document.createElement('p');line.textContent=JSON.stringify(value,null,2);pythonBuild.capabilities.append(line);}
    pythonBuild.capabilities.hidden=false;
  }
  function pythonArtifacts(result,jobId){
    pythonBuild.artifacts.replaceChildren();
    const artifacts=Array.isArray(result.artifacts)?result.artifacts:Array.isArray(result.manifest?.artifacts)?result.manifest.artifacts:[];
    artifacts.forEach((artifact,artifactIndex)=>{
      const item=document.createElement('div');item.className='python-build-artifact';const name=document.createElement('strong');name.textContent=String(artifact.path||artifact.savedTo||artifact.file||'Build artifact');item.append(name);
      if(artifact.sha256){const hash=document.createElement('small');hash.textContent='SHA-256 '+artifact.sha256;item.append(hash);}
      if(jobId){const reveal=document.createElement('button');reveal.type='button';reveal.textContent='Show in Explorer';reveal.addEventListener('click',async()=>{reveal.disabled=true;try{await request('/api/python-builds/reveal',{method:'POST',body:JSON.stringify({jobId,artifactIndex})});}catch(error){showToast('Could not reveal build artifact: '+error.message);}finally{reveal.disabled=false;}});item.append(reveal);}
      pythonBuild.artifacts.append(item);
    });pythonBuild.artifacts.hidden=!artifacts.length;
  }
  function pythonResult(result,{action,source,jobId}={}){
    if(!result||typeof result!=='object')throw Error('The build service returned no result.');
    const needs=String(result.status||'').startsWith('needs_')||result.recoverable===true;
    const stopped=['stopped','cancelled'].includes(result.status),failed=!needs&&!stopped&&(result.success===false||Boolean(result.error)||result.passed===false);
    const builtUnverified=!stopped&&!failed&&result.functionalityVerified!==true&&(result.status==='built_unverified'||result.artifactVerified===true&&result.build?.success===true);
    pythonBuild.state.textContent=stopped?'Stopped':builtUnverified?'Built · unverified':needs?['needs_context','needs_input','needs_target'].includes(result.status)?'Needs input':'Needs setup':failed?'Failed':result.functionalityVerified===true?'Verified':'Finished';pythonBuild.state.dataset.state=needs||stopped||builtUnverified?'warning':failed?'error':'ready';
    pythonBuild.status.dataset.state=needs||stopped||builtUnverified?'warning':failed?'error':'ready';
    pythonBuild.status.textContent=result.message||result.error||(stopped?'Job stopped. Completed results remain recorded.':needs?'Additional setup or input is required.':failed?'The action did not complete. Inspect its recorded diagnostics.':action==='build'?'Build output recorded. Run the executable checks to verify its behavior.':['smoke','benchmark'].includes(action)&&result.passed===true?'Recorded checks passed. Review their coverage below.':'Action finished. Its recorded results are below.');
    pythonBuildLog(JSON.stringify(result,null,2));
    if(action==='status')pythonCapabilities(result);
    pythonPlan(result.plan,source);
    const receiptId=result.jobId||jobId;
    if(['build','auto-build'].includes(action)&&!stopped&&(!needs&&!failed||result.build?.success===true&&result.artifactVerified===true)&&result.artifacts?.length){pythonBuildState.lastBuild={buildId:result.buildId||result.build?.buildId||result.id||receiptId,jobId:receiptId,backend:result.backend||result.build?.backend||pythonBuild.backend.value,sourceKey:pythonSourceKey(source)};}
    if(['build','auto-build'].includes(action)||Array.isArray(result.artifacts)||Array.isArray(result.manifest?.artifacts))pythonArtifacts(result,receiptId);
    if(['build','auto-build'].includes(action)&&source?.project&&result.artifacts?.length&&!stopped)previewObserve([{tool:action==='build'?'python_build':'python_project',project:source.project,success:result.success,recoverable:result.recoverable,artifactVerified:result.artifactVerified,buildSucceeded:result.build?.success===true,artifacts:result.artifacts}]);
  }
  function pythonRecordedJob(data,source){
    const jobs=Array.isArray(data?.jobs)?data.jobs:[],pending=pythonBuildState.jobId?jobs.find(job=>job.id===pythonBuildState.jobId):jobs.find(job=>job.status==='running');
    if(pending){
      if(pending.status==='running'){
        pythonBuildState.unverified=true;pythonBuildState.jobId=pending.id;pythonBuild.state.textContent='Running';pythonBuild.status.dataset.state='working';pythonBuild.status.textContent='The recorded job is still running. Use Inspect project to refresh its actual status, or Stop current job.';return true;
      }
      pythonBuildState.unverified=false;pythonBuildState.jobId=null;
      const action=pythonBuildState.lastAction||(pending.tool==='python_project'?'auto-build':pending.tool==='python_build'?'build':pending.tool==='python_smoke'?'smoke':pending.tool==='python_benchmark'?'benchmark':'recorded');
      pythonResult({...pending.result,status:pending.status,...(pending.error?{error:pending.error}:{}),...(['failed','interrupted','stopped'].includes(pending.status)?{success:false}:{})},{action,source,jobId:pending.id});return true;
    }
    const build=jobs.find(job=>['python_build','python_project'].includes(job.tool)&&(job.result?.success!==false||job.result?.build?.success===true&&job.result?.artifactVerified===true)&&job.result?.backend===pythonBuild.backend.value&&job.result?.artifacts?.length);
    if(build){pythonBuildState.lastBuild={buildId:build.result.buildId||build.result.id||build.id,jobId:build.id,backend:build.result.backend,sourceKey:pythonSourceKey(source)};pythonArtifacts(build.result,build.id);}
    return false;
  }
  async function runPythonAction(action){
    if(pythonBuildState.busy)return;
    let source;try{source=pythonBuildSource();}catch(error){pythonBuild.status.textContent=error.message;pythonBuild.state.textContent='Choose source';return;}
    if(action==='inspect'&&pythonBuildState.unverified)return runPythonAction('status');
    const readOnly=['status','inspect','git-status','git-diff'].includes(action);
    if(!readOnly&&!(settings.agent&&settings.run)){pythonBuild.status.textContent='Enable Run in the composer before starting this action.';return;}
    const automatic=['inspect','auto-build','auto-verify'].includes(action),config=automatic?{}:pythonConfig();let tool,args;
    if(automatic){tool='python_project';args={action:action==='inspect'?'inspect':action==='auto-build'?'build':'verify'};}
    else if(action==='prepare'){tool='python_environment';args={action:'prepare',...config};}
    else if(['install','check'].includes(action)){tool='python_dependencies';args={action,...config};}
    else if(action==='build'){tool='python_build';args=config;}
    else if(['smoke','benchmark'].includes(action)){tool='python_'+action;args={...config,buildId:pythonBuildState.lastBuild?.buildId};}
    else if(action==='ci'){tool='python_ci_generate';args={...config,overwrite:false};}
    else if(action.startsWith('git-')){
      tool='git_repository';const gitAction=action.slice(4);args={action:gitAction};
      if(gitAction==='branch'){args.name=pythonBuild.branch.value.trim();if(!args.name){pythonBuild.status.textContent='Enter a new branch name.';return;}}
      if(gitAction==='commit'){args.paths=pythonBuild.paths.value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean);args.message=pythonBuild.message.value.trim();if(!args.paths.length||!args.message){pythonBuild.status.textContent='Enter the exact paths and a commit message.';return;}}
    }
    pythonBuildState.busy=true;if(action!=='status'){pythonBuildState.jobId=null;pythonBuildState.unverified=false;pythonBuildState.lastAction=action;}if(['build','auto-build'].includes(action)){pythonBuildState.lastBuild=null;pythonBuild.artifacts.replaceChildren();pythonBuild.artifacts.hidden=true;}pythonBuildState.log=[];pythonBuild.log.textContent='';pythonBuild.plan.hidden=true;pythonBuild.receipt.hidden=true;pythonBuild.state.textContent=action==='status'?'Checking':'Running';pythonBuild.status.dataset.state='working';pythonBuild.status.textContent=action==='status'?'Reading tool availability…':'Starting the requested job…';renderPythonBuildControls();
    try{
      if(action==='status'){const data=await request('/api/python-builds?'+new URLSearchParams(source));pythonCapabilities(data);if(!pythonRecordedJob(data,source))pythonResult(data,{action,source});return;}
      const response=await fetch('/api/python-builds/actions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...source,tool,args,run:settings.agent&&settings.run})});
      if(!response.ok){let data;try{data=await response.json();}catch{}throw Error(data?.error||'The job could not start ('+response.status+').');}
      pythonBuildState.jobId=response.headers.get('x-vanta-job-id')||null;renderPythonBuildControls();
      if(!response.body)throw Error('Job streaming is unavailable.');
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',received=false,streamError=null;
      const consume=line=>{if(!line.trim())return;let event;try{event=JSON.parse(line);}catch{throw Error('The job stream contained invalid JSON.');}
        if(event.jobId||event.job?.id){pythonBuildState.jobId=event.jobId||event.job.id;renderPythonBuildControls();}
        if(event.type==='status'){pythonBuild.status.textContent=event.text||'Job is running.';pythonBuildLog(event.text);}
        if(event.type==='error'){streamError=event.error||'The job failed.';pythonBuildLog(streamError);}
        if(event.type==='result'){received=true;pythonResult(event.result,{action,source,jobId:pythonBuildState.jobId});}
      };
      for(;;){const value=await reader.read();if(value.done)break;buffer+=decoder.decode(value.value,{stream:true});let at;while((at=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,at));buffer=buffer.slice(at+1);}}
      buffer+=decoder.decode();if(buffer.trim())consume(buffer);
      if(streamError)throw Error(streamError);if(!received)throw Error('The job connection ended without a final result. Its completion is unverified.');
    }catch(error){
      pythonBuildLog(error.message);let reconciled=false;
      if(pythonBuildState.jobId){try{const data=await request('/api/python-builds?'+new URLSearchParams(source));reconciled=pythonRecordedJob(data,source);}catch{} }
      if(!reconciled){pythonBuildState.unverified=Boolean(pythonBuildState.jobId);pythonBuild.state.textContent=pythonBuildState.unverified?'Unverified':'Failed';pythonBuild.state.dataset.state='error';pythonBuild.status.dataset.state='error';pythonBuild.status.textContent=pythonBuildState.unverified?'Job connection lost; completion is unverified. Use Inspect project to reconcile its state, or Stop current job. '+error.message:error.message;}
    }
    finally{pythonBuildState.busy=false;if(!pythonBuildState.unverified)pythonBuildState.jobId=null;renderPythonBuildControls();}
  }
  function bindPythonBuild(){
    if(!pythonBuild.panel)return;
    pythonBuild.panel.addEventListener('toggle',()=>{if(pythonBuild.panel.open)loadPythonProjects();});
    for(const button of pythonBuild.panel.querySelectorAll('[data-python-action]'))button.addEventListener('click',()=>runPythonAction(button.dataset.pythonAction));
    pythonBuild.target.addEventListener('change',()=>{pythonBuildState.targetDirty=true;renderPythonBuildControls();});pythonBuild.project.addEventListener('input',()=>{pythonBuildState.targetDirty=true;renderPythonBuildControls();});pythonBuild.backend.addEventListener('change',renderPythonBuildControls);
    pythonBuild.stop.addEventListener('click',async()=>{const id=pythonBuildState.jobId;if(!id)return;pythonBuild.stop.disabled=true;try{const result=await request('/api/python-builds/jobs/'+encodeURIComponent(id)+'/stop',{method:'POST',body:'{}'});pythonBuild.status.textContent=result.stopped?'Stop requested. Waiting for the job’s recorded terminal result…':'No active cancellation handle was found. Use Inspect project to read the recorded job status.';if(!result.stopped)pythonBuild.stop.disabled=false;}catch(error){pythonBuild.status.textContent='Could not stop the job: '+error.message;pythonBuild.stop.disabled=false;}});
    renderPythonBuildControls();
  }
  function updateSettingsUI() {
    previewControls();
    const runEnabled = settings.agent && settings.run;
    const computerEnabled = settings.agent && settings.computer;
    const publishEnabled = settings.agent && settings.publish;
    els.temperature.value = String(settings.temperature);
    els.temperatureValue.textContent = Number(settings.temperature).toFixed(1);
    els.temperature.style.background = `linear-gradient(90deg,#a995ed ${settings.temperature / 2 * 100}%,#383942 ${settings.temperature / 2 * 100}%)`;
    els.context.value = String(settings.num_ctx);
    els.contextValue.textContent = settings.num_ctx==='adaptive'?'Adaptive · grow when needed':settings.num_ctx==='max'?'Maximum · model limit':settings.num_ctx==='auto'?'Auto · fit this task':`${settings.num_ctx.toLocaleString()} tokens`;
    els.hardwareProfile.value = settings.profile;
    els.cpuThreads.value = String(settings.num_thread);
    els.gpuLayers.value = settings.num_gpu;
    els.keepAlive.value = settings.keep_alive;
    if(els.automaticPerformance)els.automaticPerformance.checked=settings.automaticPerformance;
    const automaticProfile=els.hardwareProfile?.querySelector('option[value="rtx-4k"]');if(automaticProfile)automaticProfile.textContent=settings.automaticPerformance?'Automatic · selected model':'RTX balanced · 4K (default)';
    els.context.disabled=false;
    for(const control of [els.hardwareProfile,els.cpuThreads,els.gpuLayers,els.keepAlive])if(control)control.disabled=settings.automaticPerformance;
    if(els.automaticPerformanceState)els.automaticPerformanceState.textContent=settings.automaticPerformance?'Automatic':'Manual';
    els.thinkingMode.checked = settings.think;
    els.webToggle.setAttribute('aria-pressed', String(settings.web));
    els.webToggle.classList.toggle('on', settings.web);
    els.webToggleLabel.textContent = settings.web ? 'Web on' : 'Web off';
    els.webToggle.title = settings.web ? 'Internet access is enabled for the next reply. Click to turn it off.' : 'Enable internet searches for the next reply';
    els.agentToggle.setAttribute('aria-pressed', String(settings.agent));
    els.agentToggle.classList.toggle('on', settings.agent);
    els.agentToggleLabel.textContent = settings.agent ? 'Agent on' : 'Agent off';
    els.agentToggle.title = settings.agent ? 'Agent tools are active. Six-role teams activate automatically for builds, complex repairs and reviews. Simple questions and small edits stay direct. Click to disable agent tools in this conversation.' : 'Enable agent tools and automatic six-role delegation in this chat. New conversations start enabled.';
    els.runToggle.setAttribute('aria-pressed', String(runEnabled));
    els.runToggle.classList.toggle('on', runEnabled);
    els.runToggleLabel.textContent = runEnabled ? 'Run on' : 'Run off';
    els.runToggle.disabled = state.streaming || !settings.agent;
    els.runToggle.title = !settings.agent ? 'Enable Agent to use your saved Run setting.' : runEnabled ? 'Project dependency installation, scripts and packaging are enabled. Your choice is saved.' : 'Enable project dependency installation, scripts and packaging. Your choice is saved.';
    els.computerToggle.setAttribute('aria-pressed', String(computerEnabled));
    els.computerToggle.classList.toggle('on', computerEnabled);
    els.computerToggleLabel.textContent = computerEnabled ? 'Computer on' : 'Computer off';
    els.computerToggle.disabled = state.streaming || !settings.agent;
    els.computerToggle.title = !settings.agent ? 'Enable Agent to use your saved Computer setting.' : computerEnabled ? 'Workspace files, Python, browser and Windows desktop tools are enabled. Your choice is saved.' : 'Enable workspace files, Python, browser and Windows desktop tools. Your choice is saved.';
    if (document.activeElement !== els.computerWorkspace) els.computerWorkspace.value = settings.computerWorkspace;
    els.behaviorProfile.value = settings.behavior;
    if (document.activeElement !== els.systemInstructions) els.systemInstructions.value = settings.systemInstructions;
    els.instructionsCount.textContent = `${settings.systemInstructions.length} / 6000`;
    els.publishToggle.setAttribute('aria-pressed', String(publishEnabled));
    els.publishToggle.classList.toggle('on', publishEnabled);
    els.publishToggleLabel.textContent = publishEnabled ? 'Public on' : 'Public off';
    els.publishToggle.disabled = state.streaming || !settings.agent;
    els.publishToggle.title = !settings.agent ? 'Enable Agent to use your saved Public setting.' : publishEnabled ? 'Public link creation is enabled when requested. No link is created just by enabling this setting. Your choice is saved.' : 'Enable temporary public links when requested. Requires Cloudflare Tunnel. Your choice is saved.';
    els.webPrivacy.textContent = publishEnabled ? 'Public links can be created when requested; anyone with the link can visit. Enabling Public alone does not share a project.' : computerEnabled ? `Computer tools enabled: ${settings.computerWorkspace || 'projects/'} is the file workspace; Python, browser, and desktop actions use your Windows account.` : runEnabled ? 'Run enabled: project scripts execute locally with your Windows account permissions.' : settings.agent ? 'Agent can write to projects/. Your Run, Computer, and Public choices are saved.' : settings.web ? 'Searches and visited URLs go online.' : 'Agent tools are off for this conversation. Your tool preferences are saved for the next chat.';
    const enabledTools=[settings.web,settings.agent,runEnabled,computerEnabled,publishEnabled].filter(Boolean).length;
    if($('#composer-tools-count'))$('#composer-tools-count').textContent=enabledTools+' on';
    els.webPrivacy.title=els.webPrivacy.textContent;
    renderComputerCapabilities();
    renderLocalFiles();
    document.dispatchEvent(new CustomEvent('vanta-capabilities-updated'));
  }

  function previewCanRun(){return settings.agent===true&&settings.run===true;}
  function previewRequiresRun(){const known=projectPreviewState.lastResult?.project===projectPreviewState.project?projectPreviewState.lastResult:projectPreviewState.projects.find(item=>item.project===projectPreviewState.project);return typeof known?.requiresRun==='boolean'?known.requiresRun:known?.type!=='website';}
  function previewVisible(){return projectPreview.panel&&!projectPreview.panel.hidden&&!document.hidden;}
  function previewWebUrl(value){try{const url=new URL(value,location.href);return ['http:','https:'].includes(url.protocol)&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.username&&!url.password&&url.origin!==location.origin?url.href:null;}catch{return null;}}
  function previewImageUrl(value){try{const url=new URL(value,location.href);return url.origin===location.origin&&url.pathname.startsWith('/api/')?url.href:null;}catch{return null;}}
  function previewSchedule(){clearTimeout(projectPreviewState.timer);projectPreviewState.timer=null;if(previewVisible()&&projectPreviewState.project&&!projectPreviewState.busy)projectPreviewState.timer=setTimeout(()=>previewRead(),projectPreviewState.lastResult?.kind==='desktop'?3500:6000);}
  function previewControls(){const chosen=Boolean(projectPreviewState.project);projectPreview.refresh.disabled=projectPreviewState.busy;projectPreview.project.disabled=projectPreviewState.busy;projectPreview.start.disabled=!chosen||projectPreviewState.busy||previewRequiresRun()&&!previewCanRun()||projectPreviewState.lastResult?.running===true;projectPreview.start.title=previewRequiresRun()?previewCanRun()?'Run the selected project using its real launch configuration.':'Run must be enabled before starting project code.':'Open the local static website preview.';}
  function previewClearScreen(){projectPreview.frame.hidden=true;projectPreview.frame.removeAttribute('src');projectPreview.image.hidden=true;projectPreview.image.removeAttribute('src');projectPreview.console.hidden=true;projectPreview.console.textContent='';projectPreview.external.hidden=true;projectPreview.external.removeAttribute('href');projectPreview.caption.hidden=true;projectPreviewState.lastImage=null;projectPreview.empty.hidden=false;}
  function previewRender(result,{reload=false}={}){
    projectPreviewState.lastResult=result;const status=String(result.status||'unavailable'),ready=status==='ready',web=ready&&result.kind==='web'?previewWebUrl(result.url):null,image=result.kind==='desktop'?previewImageUrl(result.screenshotUrl):null;
    projectPreview.state.textContent=web?result.type==='website'?'Live website':'Application preview':image&&ready?'Window captured':result.kind==='console'&&result.running?'Console running':status==='not_running'?'Not running':status==='needs_setup'?'Needs setup':status==='failed'?'Preview failed':status==='unsupported'?'Preview unavailable':'Checking preview';
    projectPreview.frame.title=result.type==='website'?'Running website preview':'Running application preview';
    projectPreview.state.dataset.state=['failed','unsupported','needs_setup'].includes(status)?'warning':ready?'ready':'idle';projectPreview.status.textContent=result.message|| (web?result.type==='website'?'The verified local website is running in this frame.':'The local application interface is displayed in this frame.':image?'Captured from the running project window.':result.kind==='console'?'Actual managed process output.':'The project has no running preview.');
    if(web){projectPreview.image.hidden=true;projectPreview.console.hidden=true;projectPreview.empty.hidden=true;projectPreview.caption.hidden=true;if(projectPreview.frame.getAttribute('src')!==web||reload||result.revision!=null&&projectPreviewState.webRevision!==String(result.revision))projectPreview.frame.src=web;projectPreviewState.webRevision=result.revision==null?null:String(result.revision);projectPreview.frame.hidden=false;projectPreview.external.href=web;projectPreview.external.hidden=false;projectPreviewState.lastImage=null;}
    else{
      projectPreview.frame.hidden=true;projectPreview.frame.removeAttribute('src');projectPreview.external.hidden=true;projectPreview.external.removeAttribute('href');
      if(image&&ready){projectPreview.image.src=image;projectPreview.image.hidden=false;projectPreview.console.hidden=true;projectPreview.empty.hidden=true;projectPreviewState.lastImage={url:image,capturedAt:result.capturedAt};projectPreview.caption.hidden=false;projectPreview.caption.textContent='Window capture · '+(result.capturedAt?new Date(result.capturedAt).toLocaleTimeString():'capture time not reported')+' · refreshes while visible';}
      else if(result.kind==='console'){projectPreview.image.hidden=true;projectPreview.console.hidden=false;projectPreview.empty.hidden=true;projectPreview.console.textContent=String(result.logs||result.output||'No output has been recorded.');projectPreview.caption.hidden=false;projectPreview.caption.textContent='Console output · '+(result.running?'process running':'process stopped')+' · no graphical window was reported';}
      else if(projectPreviewState.lastImage){projectPreview.image.hidden=false;projectPreview.console.hidden=true;projectPreview.empty.hidden=true;projectPreview.caption.hidden=false;projectPreview.caption.textContent='Previous capture · '+(projectPreviewState.lastImage.capturedAt?new Date(projectPreviewState.lastImage.capturedAt).toLocaleTimeString():'time not reported')+' · current window capture unavailable';}
      else{projectPreview.image.hidden=true;projectPreview.console.hidden=true;projectPreview.empty.hidden=false;projectPreview.caption.hidden=true;}
      if(ready&&result.kind==='web'&&!web){projectPreview.state.textContent='Preview URL rejected';projectPreview.status.textContent='The returned URL is not a separate local project preview. No page was embedded.';}
    }
    previewControls();
  }
  function previewProjects(items){
    projectPreviewState.projects=(Array.isArray(items)?items:[]).map(item=>typeof item==='string'?{project:item}:item).filter(item=>/^[a-z0-9][a-z0-9-]{0,49}$/.test(item?.project||''));
    const chosen=projectPreviewState.project;projectPreview.project.replaceChildren(new Option('Choose a project',''));for(const item of projectPreviewState.projects)projectPreview.project.append(new Option(item.title?item.title+' · '+item.project:item.project,item.project));if(chosen&&!projectPreviewState.projects.some(item=>item.project===chosen))projectPreview.project.append(new Option(chosen,chosen));projectPreview.project.value=chosen;
  }
  async function previewRead({start=false,catalog=false,reload=false}={}){
    if(!previewVisible()||projectPreviewState.busy)return;if(start&&previewRequiresRun()&&!previewCanRun()){projectPreview.status.textContent='Enable Run before starting the project. No application was launched.';return;}
    clearTimeout(projectPreviewState.timer);const version=++projectPreviewState.version,project=projectPreviewState.project,controller=new AbortController();projectPreviewState.request=controller;projectPreviewState.busy=true;previewControls();
    try{
      if(catalog||!projectPreviewState.projects.length){const response=await fetch('/api/project-preview',{signal:controller.signal});const data=await response.json();if(!response.ok)throw Error(data.error||'Project preview inventory is unavailable.');if(version!==projectPreviewState.version)return;previewProjects(data.projects);}
      if(!project)return;
      const response=await fetch('/api/project-preview'+(start?'':'?'+new URLSearchParams({project})),{method:start?'POST':'GET',headers:start?{'Content-Type':'application/json'}:undefined,body:start?JSON.stringify({project,action:'start',run:previewCanRun()}):undefined,signal:controller.signal}),result=await response.json();if(version!==projectPreviewState.version||project!==projectPreviewState.project||!previewVisible())return;if(!response.ok)throw Error(result.error||'The project preview could not be read.');previewRender(result,{reload});
    }catch(error){if(error.name!=='AbortError'&&version===projectPreviewState.version){projectPreview.state.textContent='Preview unavailable';projectPreview.state.dataset.state='warning';projectPreview.status.textContent=error.message;if(projectPreviewState.lastImage){projectPreview.caption.hidden=false;projectPreview.caption.textContent='Previous capture · connection lost; this image is not a current observation.';}}}
    finally{if(version===projectPreviewState.version){projectPreviewState.busy=false;projectPreviewState.request=null;previewControls();previewSchedule();}}
  }
  function previewPause(){clearTimeout(projectPreviewState.timer);projectPreviewState.timer=null;projectPreviewState.version++;projectPreviewState.request?.abort();projectPreviewState.request=null;projectPreviewState.busy=false;previewControls();}
  function previewOpen(project){if(project&&project!==projectPreviewState.project){previewPause();previewClearScreen();projectPreviewState.project=project;projectPreviewState.lastResult=null;previewProjects(projectPreviewState.projects);}projectPreview.panel.hidden=false;projectPreview.toggle.setAttribute('aria-expanded','true');projectPreviewState.dismissed=null;void previewRead({catalog:true});}
  function previewClose(){projectPreviewState.dismissed=state.currentId||'new';projectPreview.panel.hidden=true;projectPreview.frame.removeAttribute('src');projectPreview.toggle.setAttribute('aria-expanded','false');projectPreviewState.expanded=false;projectPreview.panel.closest('.main-panel').classList.remove('preview-expanded');projectPreview.expand.textContent='Expand';projectPreview.expand.setAttribute('aria-label','Expand preview');previewPause();}
  function previewObserve(actions,{taskType}={}){
    if(taskType==='self-improve')return;
    const action=[...(actions||[])].reverse().find(item=>(item?.success!==false&&!item?.recoverable||item?.artifactVerified===true&&item.buildSucceeded===true&&item.artifacts?.length)&&/^[a-z0-9][a-z0-9-]{0,49}$/.test(item.project||'')&&(item.kind==='write'||['site_create','site_preview','site_dev_start','python_build','python_project'].includes(item.tool)||item.tool==='site_task'&&['start','dev','build'].includes(item.script)));
    if(!action)return;const key=(state.currentId||'new')+':'+action.project;if(projectPreviewState.observed===key||projectPreviewState.dismissed===(state.currentId||'new'))return;projectPreviewState.observed=key;previewOpen(action.project);
  }
  function bindProjectPreview(){
    if(!projectPreview.panel)return;
    projectPreview.toggle.addEventListener('click',()=>projectPreview.panel.hidden?previewOpen():previewClose());$('#close-project-preview').addEventListener('click',previewClose);
    projectPreview.project.addEventListener('change',()=>{previewPause();previewClearScreen();projectPreviewState.project=projectPreview.project.value;projectPreviewState.lastResult=null;previewControls();if(projectPreviewState.project)void previewRead();});
    projectPreview.refresh.addEventListener('click',()=>void previewRead({catalog:true,reload:true}));projectPreview.start.addEventListener('click',()=>void previewRead({start:true}));
    projectPreview.expand.addEventListener('click',()=>{projectPreviewState.expanded=!projectPreviewState.expanded;projectPreview.panel.closest('.main-panel').classList.toggle('preview-expanded',projectPreviewState.expanded);projectPreview.expand.textContent=projectPreviewState.expanded?'Collapse':'Expand';projectPreview.expand.setAttribute('aria-label',projectPreviewState.expanded?'Collapse preview':'Expand preview');});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)previewPause();else if(previewVisible())void previewRead();});
    document.addEventListener('vanta-team-updated',event=>previewObserve(event.detail?.team?.actions,{taskType:event.detail?.team?.type}));
    projectPreview.image.addEventListener('error',()=>{projectPreview.state.textContent='Capture unavailable';projectPreview.status.textContent='The captured window image could not be loaded. Refresh to request a new observation.';projectPreview.image.hidden=true;projectPreview.empty.hidden=false;});previewControls();
    window.VantaProjectPreview={show:project=>previewOpen(project),observe:previewObserve};
  }

  function bindEvents() {
    bindLocalFileDrop();
    bindProjectPreview();
    bindPythonBuild();
    els.localFilesToggle?.addEventListener('click',()=>{const opening=els.localFilesOptions.hidden;els.localFilesOptions.hidden=!opening;els.localFilesToggle.setAttribute('aria-expanded',String(opening));});
    els.localFilesChoose?.addEventListener('click',()=>chooseLocalFiles('files'));
    els.localFolderChoose?.addEventListener('click',()=>chooseLocalFiles('folder'));
    const addLocalPath=()=>{
      const value=els.localFilesPath?.value.trim();if(!value)return;
      const parsed=localDropPaths(value);
      if(!parsed.length){els.localFilesPath.setAttribute('aria-invalid','true');showToast('Enter a full file or folder path on every line. No files were added.');els.localFilesPath.focus();return;}
      const seen=new Set(),paths=parsed.filter(value=>{const key=value.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();if(seen.has(key))return false;seen.add(key);return true;});
      els.localFilesPath.removeAttribute('aria-invalid');void chooseLocalFiles(null,paths);
    };
    els.localFilesAddPath?.addEventListener('click',addLocalPath);
    els.localFilesPath?.addEventListener('input',()=>els.localFilesPath.removeAttribute('aria-invalid'));
    els.localFilesPath?.addEventListener('keydown',event=>{if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();addLocalPath();}if(event.key==='Escape')closeLocalFilesMenu();});
    document.addEventListener('click',event=>{if(!event.target.closest('#local-files-menu'))closeLocalFilesMenu();});
    document.addEventListener('keydown',event=>{if(event.key==='Escape')closeLocalFilesMenu();});
    document.addEventListener('visibilitychange',()=>scheduleChatTeamRefresh());
    document.addEventListener('vanta-open-team',()=>scheduleChatTeamRefresh());
    document.addEventListener('vanta-projects-open',()=>{closeOverlays();closeComposerTools();closeLocalFilesMenu();});
    document.addEventListener('click',event=>{if(event.target.closest('#teams-nav'))scheduleChatTeamRefresh();});
    els.feedbackCancel.addEventListener('click',()=>els.feedbackDialog.close('cancel'));
    els.feedbackDialog.addEventListener('close',()=>{
      state.feedbackTarget = null; els.feedbackEdit.value = ''; els.feedbackNote.value = ''; els.feedbackError.textContent = '';els.feedbackError.hidden = true;
    });
    els.feedbackDialog.addEventListener('cancel',event=>{ if (els.feedbackSubmit.disabled) event.preventDefault(); });
    els.feedbackForm.addEventListener('submit',async event=>{
      event.preventDefault();
      if (!state.feedbackTarget || els.feedbackSubmit.disabled) return;
      const {target,rating} = state.feedbackTarget;
      const chosen = els.feedbackEdit.value;
      if (rating === 'edit' && (!chosen.trim() || chosen === String(target.response || ''))) {
        els.feedbackError.textContent = 'Change the response before saving a correction.';els.feedbackError.hidden = false;els.feedbackEdit.focus();return;
      }
      els.feedbackSubmit.disabled = true;els.feedbackCancel.disabled = true;els.feedbackError.hidden = true;
      try { await submitFeedback(target,rating,chosen,els.feedbackNote.value);els.feedbackDialog.close('saved'); }
      catch (error) { els.feedbackError.textContent = error.message;els.feedbackError.hidden = false; }
      finally { els.feedbackSubmit.disabled = false;els.feedbackCancel.disabled = false; }
    });
    els.preferenceMemory.addEventListener('change',async()=>{
      if (state.preferenceBusy) return;
      const enabled = els.preferenceMemory.checked;
      state.preferenceBusy = true;els.preferenceMemory.disabled = true;
      try {
        state.preferences = await request('/api/preferences/settings',{method:'POST',body:JSON.stringify({memoryInjection:enabled})});
        els.preferenceStatus.textContent = enabled ? 'RLHF memory injection enabled for future replies and agent roles.' : 'RLHF memory injection disabled. Feedback logging remains available.';
      } catch (error) { els.preferenceStatus.textContent = error.message; }
      finally { state.preferenceBusy = false;renderPreferenceSettings(); }
    });
    els.preferenceFormat.addEventListener('change',renderPreferenceSettings);
    els.preferenceExport.addEventListener('click',()=>downloadPreferences());
    els.preferenceExportInfo.addEventListener('click',()=>downloadPreferences(true));
    els.newChat.addEventListener('click', newChat);
    els.search.addEventListener('input', () => { state.search = els.search.value; renderSessions(); });
    els.modelSelect.addEventListener('change', () => { state.defaultModelPending=false;selectModelPerformance(els.modelSelect.value); saveSettings(); renderModelCard(); renderCloudControls(); renderComputerCapabilities(); });
    els.defaultModel?.addEventListener('change', () => {
      const requested=els.defaultModel.value,available=localDefaultModels(state.status?.ollama?.models || []).find(model => model.name === requested);
      if (requested && !available) { renderDefaultModelSelector(state.status?.ollama?.models || []); showToast('Choose an installed local Ollama model as the default.'); return; }
      settings.defaultModel=available?.name || '';saveSettings();renderDefaultModelSelector(state.status?.ollama?.models || []);showToast('Default saved for startup and new chats. The active chat model is unchanged.');
    });
    els.automaticPerformance?.addEventListener('change',()=>setAutomaticPerformance(els.automaticPerformance.checked));
    els.cloudForm.addEventListener('submit', event => { event.preventDefault(); saveCloudSettings(); });
    els.cloudClearKey.addEventListener('click', () => saveCloudSettings(true));
    els.cloudRefreshUsage.addEventListener('click', () => refreshCloud());
    els.hostingForm?.addEventListener('submit',event=>{event.preventDefault();mutateHosting('save');});
    els.hostingVerify?.addEventListener('click',()=>mutateHosting('verify'));
    els.hostingRemoveKey?.addEventListener('click',()=>mutateHosting('remove'));
    els.hostingDiagnoseForm?.addEventListener('submit',event=>{event.preventDefault();diagnoseHosting();});
    els.hostingDiagnoseHostname?.addEventListener('input',()=>{invalidateHostingDiagnosis();renderHostingControls();});
    for(const field of [els.hostingEnabled,els.hostingAccountId,els.hostingApiToken])field?.addEventListener('input',()=>{invalidateHostingDiagnosis();state.hostingDirty=true;hostingNotice('Unsaved Cloudflare settings. Save & verify to apply them.');renderHostingControls();});
    for (const field of [els.cloudEnabled, els.cloudBalancedModel, els.cloudFlagshipModel, els.cloudApiKey]) field.addEventListener('input', () => {
      state.cloudDirty = true; delete els.cloudConfigStatus.dataset.state; els.cloudConfigStatus.textContent = 'Unsaved changes. Save to apply cloud routing and model settings.';
    });
    els.cloudRoute.addEventListener('change', () => {
      const requested = els.cloudRoute.value;
      state.cloudMode = ['auto','local','sol','astra'].includes(requested) ? requested : 'local';
      renderCloudControls();
      renderPerformanceHint();
    });
    els.input.addEventListener('input', resizeComposer);
    els.input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submitMessage(); } });
    els.send.addEventListener('click', submitMessage);
    els.stop.addEventListener('click', stopGeneration);
  els.pause.addEventListener('click',toggleRunPause);
    els.temperature.addEventListener('input', () => { settings.temperature = Number(els.temperature.value); updateSettingsUI(); saveSettings(); });
    els.context.addEventListener('change', () => { settings.num_ctx=normalizeContext(els.context.value);if(settings.automaticPerformance)settings.automaticContext=settings.num_ctx;updateSettingsUI();renderPerformanceHint();saveSettings();document.dispatchEvent(new CustomEvent('vanta-performance-updated')); });
    els.hardwareProfile.addEventListener('change', () => {
      settings.profile = els.hardwareProfile.value;
      Object.assign(settings,HARDWARE_PROFILES[settings.profile]);
      updateSettingsUI();renderPerformanceHint();saveSettings();showToast('Hardware profile applied to subsequent Ollama requests.');
    });
    els.cpuThreads.addEventListener('change', () => { settings.num_thread=els.cpuThreads.value==='auto'?'auto':Number(els.cpuThreads.value);updateSettingsUI();renderPerformanceHint();saveSettings(); });
    els.gpuLayers.addEventListener('change', () => { settings.num_gpu=els.gpuLayers.value;updateSettingsUI();renderPerformanceHint();saveSettings(); });
    els.keepAlive.addEventListener('change', () => { settings.keep_alive=els.keepAlive.value;updateSettingsUI();saveSettings(); });
    els.thinkingMode.addEventListener('change', () => { settings.think = els.thinkingMode.checked; saveSettings(); });
    els.behaviorProfile.addEventListener('change', () => { settings.behavior = els.behaviorProfile.value; saveSettings(); showToast('Response behavior updated. Applies to the next response.'); });
    els.systemInstructions.addEventListener('input', () => { settings.systemInstructions = els.systemInstructions.value.slice(0,6000); els.instructionsCount.textContent = `${settings.systemInstructions.length} / 6000`; saveSettings(); });
    els.computerWorkspace.addEventListener('input', () => { settings.computerWorkspace = els.computerWorkspace.value.slice(0,500); saveSettings(); updateSettingsUI(); });
    els.webToggle.addEventListener('click', () => { settings.web = !settings.web; updateSettingsUI(); saveSettings(); showToast(settings.web ? 'Web access enabled · search queries will leave this PC.' : 'Web search disabled.'); });
    els.agentToggle.addEventListener('click', () => {
      settings.agent = !settings.agent;
      if (!settings.agent) {
        if (settings.publish) request('/api/public/stop-all', {method:'POST',body:'{}'}).catch(error => showToast(`Could not stop shares: ${error.message}`));
      }
      updateSettingsUI(); saveSettings();
      showToast(settings.agent ? 'Agent tools enabled · may create/edit files inside projects/.' : 'Agent tools off for this conversation. New chats start enabled. Existing previews remain running.');
    });
    els.runToggle.addEventListener('click', () => {
      if (!settings.agent) return;
      settings.run = !settings.run;
      updateSettingsUI(); saveSettings();
      showToast(settings.run ? 'Run enabled. Your choice is saved for future chats and launches.' : 'Run disabled for new actions. Your choice is saved; stop active dev servers separately.');
    });
    els.computerToggle.addEventListener('click', () => {
      if (!settings.agent) return;
      settings.computer = !settings.computer;
      updateSettingsUI(); saveSettings();
      showToast(settings.computer ? 'Computer tools enabled. Your choice is saved for future chats and launches.' : 'Computer tools disabled for new actions. Your choice is saved.');
    });
    els.publishToggle.addEventListener('click', () => {
      if (!settings.agent) return;
      settings.publish = !settings.publish;
      if (!settings.publish) request('/api/public/stop-all', {method:'POST',body:'{}'}).catch(error => showToast(`Could not stop shares: ${error.message}`));
      updateSettingsUI(); saveSettings();
      showToast(settings.publish ? 'Public link creation enabled when requested. Your choice is saved.' : 'Public link creation disabled and active shares stopped. Your choice is saved.');
    });
    $('#sidebar-refresh').addEventListener('click', refreshStatus);
    $('#retry-connection').addEventListener('click', refreshStatus);
    $('#open-sidebar').addEventListener('click', () => toggleOverlay('sidebar'));
    $('#close-sidebar').addEventListener('click', closeOverlays);
    $('#open-inspector').addEventListener('click', () => toggleOverlay('inspector'));
    $('#close-inspector').addEventListener('click', closeOverlays);
    els.scrim.addEventListener('click', closeOverlays);
    for(const button of document.querySelectorAll('[data-settings-jump]'))button.addEventListener('click',()=>{
      const section=document.getElementById(button.dataset.settingsJump);if(!section)return;
      section.open=true;section.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      section.querySelector('summary')?.focus({preventScroll:true});
    });
    $('#composer-tools')?.addEventListener('toggle',()=>{if($('#composer-tools').open)closeLocalFilesMenu();});
    els.localFilesToggle?.addEventListener('click',closeComposerTools);

    for (const card of document.querySelectorAll('.prompt-card')) card.addEventListener('click', () => { els.input.value = card.dataset.prompt || ''; resizeComposer(); els.input.focus(); });
    document.addEventListener('click', event => {
      if(!event.target.closest('#composer-tools'))closeComposerTools();
      if (state.openMenu && !event.target.closest('.session-row')) { state.openMenu = null; renderSessions(); }
    });
    document.addEventListener('keydown', event => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && !document.querySelector('dialog[open]') && event.key.toLowerCase() === 'n') { event.preventDefault(); newChat(); }
      if (mod && !document.querySelector('dialog[open]') && event.key.toLowerCase() === 'k') { event.preventDefault(); els.sidebar.classList.add('open'); if (window.innerWidth <= 720) els.scrim.hidden = false; els.search.focus(); }
      if(event.key==='Tab'&&els.inspector.classList.contains('open')){
        const nodes=[...els.inspector.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,a[href],[tabindex="0"]')].filter(node=>node.getClientRects().length>0);
        if(nodes.length){const first=nodes[0],last=nodes[nodes.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}
      }
      if(event.key==='Escape'&&$('#composer-tools')?.open){closeComposerTools();$('#composer-tools>summary').focus({preventScroll:true});}
      if (event.key === 'Escape') { closeOverlays(); if (state.openMenu) { state.openMenu = null; renderSessions(); } }
    });
    window.addEventListener('resize', () => { if(window.innerWidth>720&&els.sidebar.classList.contains('open')){els.sidebar.classList.remove('open');els.scrim.hidden=!els.inspector.classList.contains('open');} });
  }

  async function init() {
    saveSettings(); bindEvents(); updateSettingsUI(); resizeComposer();
    await Promise.all([refreshStatus(), refreshSessions(), refreshCloud(true), refreshPreferences(), refreshHosting(),restoreLocalFileDrafts()]);
    let remembered = null;
    try { remembered = localStorage.getItem(LAST_SESSION_KEY); } catch { /* storage unavailable */ }
    if (remembered && state.sessions.some(session => session.id === remembered)) await openSession(remembered);
    else {state.localFiles=localFilesBySession.get(NEW_LOCAL_FILES_KEY)||[];renderLocalFiles();renderConversation();}
    const visibleRefresh=callback=>{if(!document.hidden)void callback();};
    setInterval(()=>visibleRefresh(refreshStatus),7000);
    setInterval(()=>visibleRefresh(refreshCloud),15000);
    setInterval(()=>visibleRefresh(refreshPreferences),15000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden){void refreshStatus();void refreshCloud();void refreshPreferences();}});
  }

  init();
})();
