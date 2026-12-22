const base='http://127.0.0.1:'+(process.env.PORT||'4185');
const tags=await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(3000)}).then(r=>r.json()).catch(()=>null);
if(!tags?.models?.length)throw Error('Ollama is offline or no models are installed.');
const models=tags.models.map(x=>x.name);
const model=['qwen3:14b','vanta-open:14b','gemma4:12b-it-q4_K_M',...models].find(x=>models.includes(x));
const objective='Perform a critical six-role self-review of the already implemented Vision Inspector, Public Documentation Research Memory, and optional llama.cpp Speculative Decoding modules. Inspect real files, run available tests, identify and fix high-impact defects in an isolated candidate, and stage any patch for manual approval; never claim a Windows GPU or live Chromium check without actual tool output. Preserve local-only network binding and approval-gated updates.';
const response=await fetch(base+'/api/teams',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'self-improve',objective,model,web:false,run:true,vision:false,profile:'rtx-4k'})});
const body=await response.json();if(!response.ok)throw Error(body.error||'Vanta rejected the task.');
console.log('Created actual six-role review task:',body.task.id);console.log('Open '+base+' and choose Agent Teams to inspect progress.');
