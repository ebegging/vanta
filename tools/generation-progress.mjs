// Receipt counters only. Never retain model text, prompts or tool arguments here.
export function createGenerationProgress({now=Date.now,publish=()=>{},intervalMs=1000,quietMs=30000,longMs=180000}={}){
 const began=now();let lastOutput=null,lastPublish=-Infinity,answerCharacters=0,reasoningCharacters=0,outputChunks=0,proposedToolCalls=0,ended=null,outcome=null;
 const chars=value=>typeof value==='string'?Array.from(value).length:0;
 const snapshot=()=>{
  const time=ended??now(),elapsedMs=Math.max(0,time-began),idleMs=Math.max(0,time-(lastOutput??began));
  const status=outcome||(idleMs>=quietMs?'waiting':outputChunks?'receiving':'starting');
  return {schema:1,status,startedAt:new Date(began).toISOString(),observedAt:new Date(now()).toISOString(),lastOutputAt:lastOutput===null?null:new Date(lastOutput).toISOString(),endedAt:ended===null?null:new Date(ended).toISOString(),elapsedMs,idleMs,answerCharacters,reasoningCharacters,outputChunks,proposedToolCalls,longGeneration:elapsedMs>=longMs&&ended===null,quietAfterMs:quietMs,etaSeconds:null,etaReason:'Response length and remaining tool work are unknown.',countsDescribe:'Received output, not verified task completion.'};
 };
 const emit=(force=false)=>{if(!force&&now()-lastPublish<intervalMs)return;lastPublish=now();try{publish(snapshot());}catch{/* Observers cannot alter inference. */}};
 emit(true);const timer=setInterval(()=>emit(),intervalMs);timer.unref?.();
 return {
  snapshot,
  observe(part){
   if(ended!==null)return;
   const answer=chars(part?.message?.content),reasoning=chars(part?.message?.thinking),calls=Array.isArray(part?.message?.tool_calls)?part.message.tool_calls.length:0;
   if(answer||reasoning||calls){answerCharacters+=answer;reasoningCharacters+=reasoning;proposedToolCalls+=calls;outputChunks++;lastOutput=now();}
   // Heartbeats/wait notices are not output. Tool proposals are not completed actions.
   emit();
  },
  finish(status='completed'){if(ended!==null)return;ended=now();outcome=['completed','failed','stopped'].includes(status)?status:'failed';clearInterval(timer);emit(true);},
 };
}
