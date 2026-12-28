import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retentionMemoryAudit,feasibilityHandoff,feasibilityContext} from '../tools/resource-feasibility.mjs';
const objective=({rate=250,period='3 days',size='1.5 KB',cap='64 MiB'}={})=>`Throughput: sustain ${rate} events per second.\nMemory limit: ${cap} RAM.\nStore the full raw JSON payload (average ${size} each) of every event from the last ${period} in an in-memory dictionary.\nAudit feasibility and provide a corrected implementation.`;

test('retention bound uses all seconds, payload bytes and conservative ambiguous units',()=>{
 const a=retentionMemoryAudit(objective({rate:500,period:'7 days',size:'2 KB',cap:'128 MB'}));
 assert.equal(a.events,302400000);assert.equal(a.rawBytesMin,604800000000);assert.equal(a.rawBytesMax,619315200000);assert.equal(a.memoryCapBytesMax,134217728);assert.equal(a.status,'constraint_conflict');assert.match(a.calculation,/604\.8 GB/);assert.match(a.assumptions.join('\n'),/requires measurement/);assert.match(a.nextAction,/Continue/);assert.doesNotMatch(feasibilityContext(a),/the whole task is impossible\./);
});
test('arithmetic supports different values, durations, SI and IEC units without a prompt-specific answer',()=>{
 for(const [input,events,bytes] of [[{},64800000,97200000000],[{rate:12.5,period:'2 hours',size:'4 KiB'},90000,368640000],[{rate:'1,200',period:'30 minutes',size:'512 B'},2160000,1105920000]]){
  const a=retentionMemoryAudit(objective(input));assert.equal(a.events,events);assert.equal(a.rawBytesMin,bytes);
 }
});
test('a fitting payload bound does not certify total memory fit or skip model planning',()=>{
 const text=objective({rate:1,period:'1 second',size:'1 B',cap:'1 GiB'}),a=retentionMemoryAudit(text);
 assert.equal(a.status,'lower_bound_only');assert.match(a.summary,/does not prove/);assert.equal(feasibilityHandoff({type:'analysis',objective:text,feasibility:a}),null);
});
test('missing, contradictory, negated, burst and alternative inputs yield no automatic verdict',()=>{
 const text=objective();
 for(const s of [text.replace('sustain','peak'),text.replace('sustain','sustain up to'),text.replace('average 1.5 KB','size unknown'),text.replace('3 days','a while'),text.replace('Store','Do not store'),text.replace('Store','Instead store'),text.replace('full raw','compressed raw'),text.replace('in-memory','external'),text.replace('64 MiB RAM','unknown RAM'),text+'\nMemory cap: 2 GiB RAM.',text+'\nThroughput: sustain 300 events per second.',text.replace('1.5 KB','1.5 Kb'),text.replace('3 days','0 days'),text.replace('250','999999999999999999999')])assert.equal(retentionMemoryAudit(s),null,s);
});
test('deterministic analysis handoff preserves remaining deliverables and explicit deliberate planning',()=>{
 const text=objective(),feasibility=retentionMemoryAudit(text),task={type:'analysis',objective:text,feasibility};
 assert.match(feasibilityHandoff(task),/Coding supplies the requested implementation/);assert.match(feasibilityHandoff(task),/No code has been written or executed/);
 for(const type of ['local-edit','project','self-improve'])assert.equal(feasibilityHandoff({...task,type}),null);
 assert.equal(feasibilityHandoff({...task,systemInstructions:'Think carefully before planning.'}),null);
 assert.equal(feasibilityHandoff({...task,objective:'Think deeply. '+text}),null);
});
