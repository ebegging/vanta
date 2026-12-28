import {contractHash,validateContract} from './behavior-contract.mjs';

export function addRequirements(existing=[],incoming=[],{objective='',source='user'}={}){
 if(!Array.isArray(incoming)||incoming.length>64)throw Error('Requirements must be an array with at most 64 entries.');
 const result=structuredClone(existing);
 for(const item of incoming){
  if(!item||!/^[-a-z0-9]{1,60}$/.test(item.id)||typeof item.description!=='string'||!item.description.trim()||item.description.length>1200)throw Error('Every requirement needs a stable id and a specific description.');
  if(typeof item.quote!=='string'||!item.quote.trim()||!objective.includes(item.quote))throw Error('Each requirement must quote an exact part of the user objective.');
  const category=item.category||'application_behavior';if(!['source_syntax','pure_function_tests','browser_rendering','application_behavior','package_verification'].includes(category))throw Error('Unknown evidence category.');
  const contract=item.contract?validateContract(structuredClone(item.contract)):null;
  const normalized={id:item.id,description:item.description.trim(),quote:item.quote,category,required:true,source,contract,contractHash:contract?contractHash(contract):null};
  const prior=result.find(record=>record.id===item.id);
  if(prior){if(JSON.stringify(prior)!==JSON.stringify(normalized))throw Error('Existing requirements are immutable for this run. Add a new requirement or start a new task; no requirement was weakened.');continue;}
  result.push(normalized);
 }
 return result;
}
export function auditRequirements(requirements,receipts,isFresh){
 return (requirements||[]).map(requirement=>{
  const matches=receipts.flatMap(receipt=>(receipt.evidence||[]).filter(item=>item.category===requirement.category&&(!requirement.contractHash||item.details?.contractHash===requirement.contractHash)).map(item=>({receipt,item})));
  // A behavior statement without an executable contract is never certified by
  // unrelated behavior evidence or the model's prose.
  const needsContract=requirement.category==='application_behavior'&&!requirement.contractHash;
  const latest=needsContract?null:matches.filter(({receipt})=>isFresh(receipt)).at(-1);
  return {...requirement,status:needsContract?'needs_contract':latest?latest.item.passed?'verified':'failed':matches.length?'stale':'unverified',receiptIds:latest?.item.passed?[latest.receipt.id]:[]};
 });
}
