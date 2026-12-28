// A narrow, deterministic check of explicit retention constraints. Unknown or
// competing inputs produce no verdict; a model is never the arithmetic engine.
const number='(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
const value=text=>Number(text.replaceAll(',',''));
const units={B:[1,1],KB:[1000,1024],MB:[1e6,1048576],GB:[1e9,1073741824],KiB:[1024,1024],MiB:[1048576,1048576],GiB:[1073741824,1073741824]};
const seconds={second:1,minute:60,hour:3600,day:86400,week:604800};
const unique=items=>{const map=new Map(items.map(item=>[JSON.stringify(item),item]));return map.size===1?[...map.values()][0]:null;};
const format=n=>new Intl.NumberFormat('en-US',{maximumFractionDigits:6}).format(n);

export function retentionMemoryAudit(objective){
 if(typeof objective!=='string')return null;
 const start=performance.now();
 const lines=objective.split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/).map(s=>s.trim()).filter(Boolean);
 // Do not reinterpret a proposed alternative, a negation, a peak rate, or a
 // compressed/external representation as a requirement to retain every raw byte.
 const storage=lines.filter(s=>/\b(?:store|keep|retain)\b/i.test(s)&&/\b(?:all|every)\b/i.test(s)&&/\b(?:full|raw)\b/i.test(s)&&/\bpayloads?\b/i.test(s)&&/\bin[- ]memory\b/i.test(s));
 if(storage.length!==1||/\b(?:not|never|avoid|instead|rather|compress\w*|sample\w*|optional|example|previously|formerly|old requirement)\b/i.test(storage[0]))return null;
 const clause=storage[0];
 const rates=lines.filter(s=>/\bsustain(?:ed)?\b/i.test(s)&&! /\b(?:peak|burst|up to|at most|example|not|previously|formerly|old requirement)\b/i.test(s)).flatMap(s=>[...s.matchAll(new RegExp('('+number+')\\s+(?:incoming\\s+)?(?:webhooks?|events?|requests?|records?|messages?)\\s*(?:per\\s+second|/\\s*s(?:ec(?:ond)?)?)\\b','gi'))].map(m=>value(m[1])));
 const periods=[...clause.matchAll(new RegExp('(?:last|for|retain(?:ed)?\\s+for)\\s+('+number+')\\s+(seconds?|minutes?|hours?|days?|weeks?)\\b','gi'))].map(m=>value(m[1])*seconds[m[2].toLowerCase().replace(/s$/,'')]);
 const sizes=[...clause.matchAll(new RegExp('(?:average\\s+|averaging\\s+)('+number+')\\s*(KiB|MiB|GiB|KB|MB|GB|B)\\b','g'))].map(m=>({amount:value(m[1]),unit:m[2]}));
 const caps=lines.filter(s=>/\b(?:RAM|memory|heap)\b/i.test(s)&&/\b(?:limit|cap)\b/i.test(s)&&! /\b(?:not|previously|formerly|example|old requirement)\b/i.test(s)).flatMap(s=>[...s.matchAll(new RegExp('('+number+')\\s*(KiB|MiB|GiB|KB|MB|GB|B)\\b','g'))].map(m=>({amount:value(m[1]),unit:m[2]})));
 const rate=unique(rates),period=unique(periods),size=unique(sizes),cap=unique(caps);
 if(!rate||!period||!size||!cap||cap.amount<=0||size.amount<=0)return null;
 const events=rate*period,rawMin=events*size.amount*units[size.unit][0],rawMax=events*size.amount*units[size.unit][1],capMin=cap.amount*units[cap.unit][0],capMax=cap.amount*units[cap.unit][1];
 if(![rate,period,events,rawMin,rawMax,capMin,capMax].every(n=>Number.isFinite(n)&&n>0&&n<=Number.MAX_SAFE_INTEGER))return null;
 // If the raw-byte lower bound fits, this cannot establish Python memory fit.
 const conflict=rawMin>capMax;
 const calculation=`${format(rate)} events/s × ${format(period)} seconds = ${format(events)} events. Raw payload: ${format(events)} × ${format(size.amount*units[size.unit][0])} bytes = ${format(rawMin)} bytes (${format(rawMin/1e9)} GB), before Python overhead.`;
 const ambiguity=rawMin!==rawMax||capMin!==capMax;
 const assumptions=[`Assumes the stated rate is sustained for the whole retention window and the average payload size applies throughout.`,...(ambiguity?[`KB/MB/GB are ambiguous in the objective: decimal units give the lower bound; binary interpretation can raise payload storage to ${format(rawMax/1e9)} GB. The comparison uses the largest interpretation of the memory cap (${format(capMax)} bytes).`]:[]),'Exact Python dictionary overhead depends on the interpreter, keys and object representation and requires measurement. This check does not establish throughput, correctness or a complete implementation.'];
 return {schema:1,kind:'retention_memory',status:conflict?'constraint_conflict':'lower_bound_only',title:conflict?'Early finding: memory requirements conflict':'Early finding: retention lower bound',summary:conflict?`Keeping every raw payload in process memory cannot meet the stated ${format(cap.amount)} ${cap.unit} cap under these assumptions. This finding does not cancel the task.`:'The raw-payload lower bound alone does not prove the design fits in memory.',calculation,inputs:{eventsPerSecond:rate,retentionSeconds:period,payload:size,memoryCap:cap},events,rawBytesMin:rawMin,rawBytesMax:rawMax,memoryCapBytesMin:capMin,memoryCapBytesMax:capMax,assumptions,nextAction:conflict?'Continue with the requested deliverables. A corrected design needs a durable external retention/idempotency store and bounded in-process buffers, or an explicitly changed retention, payload, rate or memory requirement. Verify the corrected design separately.':'Continue the requested work and measure total memory, including object overhead and buffers.',elapsedMs:Math.max(0,performance.now()-start),recordedAt:new Date().toISOString(),source:'explicit_objective_arithmetic'};
}

export function feasibilityContext(audit){
 if(!audit)return '';
 return [audit.title,audit.summary,audit.calculation,...audit.assumptions,audit.nextAction,'These are computed bounds from the stated inputs. Preserve them when designing and reporting; do not replace them with guessed arithmetic. Do not claim the whole task is impossible when a corrected design was requested.'].join('\n');
}

export function feasibilityHandoff(task){
 const audit=task.feasibility;
 // Only an analysis without source access is eligible for a deterministic
 // orientation. Editing tasks and explicit careful planning keep normal policy.
 if(task.type!=='analysis'||audit?.status!=='constraint_conflict'||/\b(?:think (?:deeply|carefully)|extended reasoning|reason carefully)\b/i.test([task.objective,task.systemInstructions].filter(Boolean).join('\n')))return null;
 return feasibilityContext(audit)+'\nPlanning handoff: Research checks the corrected architecture and remaining unknowns; Coding supplies the requested implementation; Testing and Review check the stated requirements; Improvement assembles the requested deliverables. Preserve the complete original objective. No code has been written or executed by this arithmetic preflight.';
}
