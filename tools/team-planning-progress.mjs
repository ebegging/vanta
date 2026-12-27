// Planning is an initial orientation phase, not a second implementation loop.
// Complete the current tool batch before requesting a written handoff. All
// authorized tools remain available to subsequent roles.
export function planningHandoffProgress({rounds=0,toolCalls=0,results=[]}={}){
 const observedCharacters=results.reduce((total,result)=>total+(typeof result?.content==='string'?result.content.length:0),0);
 const reason=observedCharacters>=16000?'source_evidence_ready':toolCalls>=8?'initial_actions_complete':rounds>=3?'initial_inspection_complete':null;
 return {ready:Boolean(reason),reason,rounds,toolCalls,observedCharacters};
}
