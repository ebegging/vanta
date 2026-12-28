// Analysis has no implementation workspace. Pass complete proposals to the
// reviewing roles, and deliver the final answer rather than clipped role logs.
export function analysisRoleFocus(role){
 return {
  orchestrator:'Return only a concise plan, constraints and acceptance criteria. The final requested deliverables belong to Coding and Improvement; do not write the full implementation during Planning.',
  researcher:'Return only relevant findings, calculations, source evidence and unknowns. Avoid repeating the objective, prior plan or whole implementation. The final requested deliverables belong to Coding and Improvement.',
  coder:'Produce the complete requested implementation or proposed solution once, preserving all user requirements. Later roles receive your entire response. Do not claim that code was saved or run without execution receipts.',
  tester:'Inspect the complete supplied implementation and report concrete defects, exact test cases and missing evidence concisely. Do not regenerate the entire implementation. Distinguish proposed tests from tests actually executed.',
  reviewer:'Review the complete supplied solution and prior findings. Return concise, specific corrections and unresolved issues; do not repeat the whole implementation or already settled points.',
  improver:'Provide the complete final deliverable in the user-requested format, incorporating supported corrections. Include the full corrected code when requested; no references to omitted code. Preserve uncertainty and missing verification. Do not merely summarize the other roles.'
 }[role]||'';
}

export function analysisHandoff(steps){
 return (steps||[]).filter(step=>step.status==='completed'&&typeof step.output==='string'&&step.output).map(step=>`${step.name||step.id} (recorded proposal; execution must be supported by receipts):\n${step.output}`).join('\n\n');
}

export function analysisResult(task,preamble){
 const final=task.steps?.find(step=>step.id==='improver');
 const answer=final?.status==='completed'&&final.output?.trim()?final.output:analysisHandoff(task.steps);
 return [preamble,answer].filter(Boolean).join('\n\n');
}
