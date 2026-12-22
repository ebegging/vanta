(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const dialog = byId('research-dialog');
  if (!dialog) return;
  const fields = {enabled:byId('research-enabled'),provider:byId('research-provider'),localModel:byId('research-local-model'),openaiModel:byId('research-openai-model'),geminiModel:byId('research-gemini-model')};
  const status = byId('research-status'), demo = byId('research-demo'), run = byId('research-run');
  let snapshot = null, loaded = false, dirty = false, refreshing = null, mutating = false, polling = null;
  const active = job => ['queued','running'].includes(job.status);
  const hasActive = () => Boolean(snapshot?.jobs?.some(active));
  const element = (tag, className, text) => {const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=String(text);return node;};
  const message = (text, error=false) => {status.textContent=text;status.classList.toggle('research-error',error);};
  async function request(url, body) {
    const response=await fetch(url,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    let payload;try{payload=await response.json();}catch{throw Error(`Research service returned HTTP ${response.status}.`);}
    if(!response.ok)throw Error(payload.error||`Research request failed (${response.status}).`);
    return payload;
  }
  function updateControls() {
    const provider=fields.provider.value, audio=demo.value==='audio';
    for(const name of ['local','openai','gemini'])byId(`research-${name}-fields`).hidden=(name==='local'?'ollama':name)!==provider;
    byId('research-audio-fields').hidden=!audio;
    byId('research-target-fields').hidden=audio;
    byId('research-disclosure').textContent=provider==='ollama'
      ? 'Local Ollama analyzes demo screenshots on this computer. No automatic cloud fallback.'
      : `${provider==='openai'?'OpenAI':'Google Gemini'} receives the demo screenshots${audio?' or selected audio sample':''} for analysis. API usage may incur charges. Your chats and other project files are not part of this experiment.`;
    const description=snapshot?.demos?.find(item=>item.id===demo.value), target=byId('research-target-url').value.trim();
    byId('research-demo-description').textContent=audio
      ? provider==='ollama'?'Audio needs OpenAI or Gemini; local vision models do not transcribe audio here.':'Transcribes a selected local audio sample; it does not submit a live challenge.'
      : target?'Vanta detects the supported challenge type from visible controls on this page.':demo.value==='auto'?`Automatically detects the challenge on the included text demo${description?.url?`: ${description.url}`:'.'}`:description?.url?`Demo page: ${description.url}`:'Uses a fixed 2captcha.com demo page.';
    run.textContent=audio?'Transcribe sample':target?'Run research':'Run demo';
    run.disabled=!loaded||!fields.enabled.checked||dirty||mutating||hasActive()||(audio&&provider==='ollama');
    byId('research-save').disabled=!loaded||mutating;
    byId('research-refresh').disabled=Boolean(refreshing)||mutating;
  }
  function elapsed(job) {
    const start=Date.parse(job.startedAt||job.createdAt), end=job.endedAt?Date.parse(job.endedAt):Date.now();
    if(!Number.isFinite(start)||!Number.isFinite(end))return '0s';
    const seconds=Math.max(0,Math.floor((end-start)/1000));return seconds<60?`${seconds}s`:`${Math.floor(seconds/60)}m ${seconds%60}s`;
  }
  function renderJobs() {
    const holder=byId('research-jobs'), jobs=(snapshot?.jobs||[]).slice(0,20);holder.replaceChildren();
    byId('research-job-count').textContent=`${jobs.length} ${jobs.length===1?'RUN':'RUNS'}`;
    if(!jobs.length){holder.append(element('p','settings-note','No research runs yet. Enable the tool and select an experiment to begin.'));return;}
    for(const job of jobs){
      const article=element('article','research-job');article.dataset.id=job.id;article.dataset.status=job.status;
      const title=element('div','research-job-heading'), name=snapshot?.demos?.find(item=>item.id===job.demo)?.name||job.demo;
      title.append(element('strong','',name));
      const verified=job.result?.verified===true&&job.status==='completed';
      const labels={queued:'Queued',running:'Running',completed:job.demo==='audio'?'Transcribed':verified?'Verified':'Completed · unverified',unverified:'Not verified',failed:'Failed',cancelled:'Cancelled'};
      title.append(element('span','research-job-state',labels[job.status]||job.status));article.append(title);
      const meta=element('p','research-job-meta',`${job.provider||'Provider'} · ${job.model||'Model'} · `), timer=element('span','research-elapsed',elapsed(job));timer.dataset.jobId=job.id;meta.append(timer);article.append(meta);
      const detected=snapshot?.demos?.find(item=>item.id===job.detectedDemo&&!['auto','audio'].includes(item.id));
      if(detected)article.append(element('p','research-job-detection',`Detected: ${detected.name}`));
      if(typeof job.detectionEvidence==='string'&&job.detectionEvidence.trim())article.append(element('p','research-job-meta research-detection-evidence',job.detectionEvidence));
      if(job.message)article.append(element('p','research-job-message',job.message));
      const usage=job.usage||{};
      article.append(element('p','research-job-usage',`${Number(job.modelCalls)||0} model calls · ${Number(job.attempts)||0} attempts · ${(Number(usage.inputTokens)||0).toLocaleString()} input / ${(Number(usage.outputTokens)||0).toLocaleString()} output tokens`));
      if(job.result?.evidence)article.append(element('p','research-evidence',typeof job.result.evidence==='string'?job.result.evidence:JSON.stringify(job.result.evidence)));
      if(job.result?.transcription){const transcript=element('pre','research-transcript',job.result.transcription);transcript.setAttribute('aria-label','Audio transcription');article.append(transcript);}
      if(typeof job.screenshotUrl==='string'&&/^\/api\/captcha-research\/[A-Za-z0-9_./-]+$/.test(job.screenshotUrl)&&!job.screenshotUrl.includes('..')){
        const details=element('details','research-screenshot');details.append(element('summary','','View demo screenshot'));const image=element('img','');image.src=job.screenshotUrl;image.alt=`Screenshot from ${name} experiment`;image.loading='lazy';details.append(image);article.append(details);
      }
      if(job.events?.length){const details=element('details','research-events');details.append(element('summary','',`${job.events.length} activity events`));const list=element('ol','');for(const event of job.events.slice(-30)){const when=Date.parse(event.time), label=Number.isFinite(when)?new Date(when).toLocaleTimeString()+' · ':'';list.append(element('li','',label+String(event.message||'')));}details.append(list);article.append(details);}
      if(active(job)){const cancel=element('button','research-cancel','Cancel run');cancel.type='button';cancel.disabled=mutating;cancel.addEventListener('click',()=>cancelJob(job.id));article.append(cancel);}
      holder.append(article);
    }
  }
  function applySnapshot(value, replaceFields=false) {
    snapshot=value;
    if(replaceFields||!loaded){for(const [name,input]of Object.entries(fields)){if(name==='enabled')input.checked=value.settings?.enabled===true;else if(typeof value.settings?.[name]==='string')input.value=value.settings[name];}dirty=false;}
    loaded=true;
    const choices=byId('research-local-models');choices.replaceChildren();for(const model of value.providers?.ollama?.models||[]){const option=element('option','');option.value=typeof model==='string'?model:model.name;choices.append(option);}
    const openai=value.providers?.openai;
    byId('research-openai-key-status').textContent=openai?.ready?'OpenAI is ready. Uses the key saved in OpenAI fallback settings.':'Configure and enable OpenAI fallback in Vanta settings before using this provider.';
    byId('research-google-key-status').textContent=value.providers?.gemini?.keyStored?'Google key is saved securely. Leave this field blank to keep it.':'Add a Google API key to use Gemini. It is encrypted for your Windows account.';
    if(value.license?.summary)byId('research-license-summary').textContent=value.license.summary;
    if(value.demos?.length){const selected=demo.value;demo.replaceChildren();for(const item of value.demos){const option=element('option','',item.name);option.value=item.id;demo.append(option);}if(value.demos.some(item=>item.id===selected))demo.value=selected;}
    renderJobs();updateControls();schedulePoll();
  }
  function schedulePoll() {
    clearTimeout(polling);polling=null;
    if(document.hidden)return;
    if(hasActive()||(dialog.open&&snapshot?.settings?.enabled))polling=setTimeout(()=>void refresh(),2000);
  }
  async function refresh(replaceFields=false) {
    if(refreshing)return refreshing;
    refreshing=(async()=>{try{applySnapshot(await request('/api/captcha-research'),replaceFields);}catch(error){message(error.message,true);}finally{refreshing=null;updateControls();schedulePoll();}})();
    updateControls();return refreshing;
  }
  async function saveSettings(event) {
    event?.preventDefault();if(mutating)return;mutating=true;updateControls();
    const body={enabled:fields.enabled.checked,provider:fields.provider.value,localModel:fields.localModel.value.trim(),openaiModel:fields.openaiModel.value.trim(),geminiModel:fields.geminiModel.value.trim()};
    const key=byId('research-google-key').value.trim();if(key)body.googleApiKey=key;
    try{await request('/api/captcha-research/settings',body);byId('research-google-key').value='';dirty=false;await refresh(true);message(body.enabled?'Research settings saved. Select an experiment and run it when ready.':'Research tool is disabled.');}catch(error){message(error.message,true);}finally{mutating=false;updateControls();}
  }
  async function startJob(event) {
    event.preventDefault();if(run.disabled||mutating)return;mutating=true;updateControls();
    try{
      const body={demo:demo.value};
      const target=byId('research-target-url').value.trim();if(demo.value!=='audio'&&target)body.url=target;
      if(demo.value==='audio'){
        const file=byId('research-audio').files[0];if(!file)throw Error('Choose an audio sample first.');if(file.size>8*1024*1024)throw Error('Choose an audio sample no larger than 8 MB.');
        const extension=file.name.split('.').at(-1).toLowerCase(),fallback={mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg',webm:'audio/webm',flac:'audio/flac'}[extension];
        const mimeType=file.type||fallback;if(!['audio/mpeg','audio/wav','audio/x-wav','audio/mp4','audio/ogg','audio/webm','audio/flac'].includes(mimeType))throw Error('Choose an MP3, WAV, M4A, OGG, WebM, or FLAC audio sample.');
        const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('The audio file could not be read.'));reader.readAsDataURL(file);});
        body.audio={base64,mimeType,fileName:file.name};
      }
      await request('/api/captcha-research/jobs',body);byId('research-audio').value='';message('Research run started. You can cancel it below.');await refresh();
    }catch(error){message(error.message,true);}finally{mutating=false;updateControls();}
  }
  async function cancelJob(id) {
    if(mutating)return;mutating=true;updateControls();renderJobs();
    try{await request(`/api/captcha-research/jobs/${encodeURIComponent(id)}/cancel`,{});message('Cancellation requested.');await refresh();}catch(error){message(error.message,true);}finally{mutating=false;updateControls();renderJobs();}
  }
  byId('research-open').addEventListener('click',()=>{if(!dialog.open)dialog.showModal();void refresh(!loaded);});
  byId('research-close').addEventListener('click',()=>dialog.close());dialog.addEventListener('close',schedulePoll);
  byId('research-settings-form').addEventListener('submit',saveSettings);
  byId('research-run-form').addEventListener('submit',startJob);
  byId('research-refresh').addEventListener('click',()=>void refresh());
  byId('research-settings-form').addEventListener('input',()=>{dirty=true;message('Save these settings before starting a new experiment.');updateControls();});
  demo.addEventListener('change',updateControls);
  byId('research-target-url').addEventListener('input',updateControls);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&(dialog.open||hasActive()))void refresh();else schedulePoll();});
  setInterval(()=>{if(!dialog.open||document.hidden)return;for(const node of dialog.querySelectorAll('.research-elapsed')){const job=snapshot?.jobs?.find(item=>item.id===node.dataset.jobId);if(job)node.textContent=elapsed(job);}},500);
  updateControls();
})();
