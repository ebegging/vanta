import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createCodexUsagePolicy} from '../tools/codex-usage-policy.mjs';

const accountId='account-fixture',creditId='selected-expiring-free-credit';
async function fixture(t,{consume}={}){
 const home=await mkdtemp(path.join(tmpdir(),'vanta-usage-policy-'));let clock=Date.now(),reads=0,value,error=null,consumes=[];
 const credit={id:creditId,resetType:'codexRateLimits',status:'available',grantedAt:Math.floor(clock/1000)-3600,expiresAt:Math.floor(clock/1000)+3600,title:'Selected free reset',description:'Fixture credit'};
 const fresh=(overrides={})=>({source:'codex-app-server',observedAt:new Date(clock).toISOString(),accountId,ordinaryUsageAllowed:true,rateLimits:{limitId:'codex',primary:{usedPercent:50},secondary:null},rateLimitsByLimitId:null,rateLimitResetCredits:{availableCount:1,credits:[structuredClone(credit)]},...overrides});value=fresh();
 const file=path.join(home,'data/codex-usage-policy.json');
 const client={read:async options=>{reads++;if(error)throw error;return structuredClone({...value,observedAt:value.observedAt==='AUTO'?new Date(clock).toISOString():value.observedAt});},consumeReset:async options=>{
  consumes.push(options);const saved=JSON.parse(await readFile(file,'utf8'));assert.equal(saved.attempt.status,'prepared');assert.equal(saved.attempt.idempotencyKey,options.idempotencyKey);assert.equal(saved.attempt.accountId,options.expectedAccountId);assert.equal(saved.attempt.creditId,options.creditId);assert.equal(saved.attempt.expiresAt,credit.expiresAt);assert.ok(saved.journal.some(item=>item.type==='reset.prepared'&&item.idempotencyKey===options.idempotencyKey));
  if(consume)return consume(options,{fresh,file,consumes});return {outcome:'reset',accountId,creditId,idempotencyKey:options.idempotencyKey,before:structuredClone(value),after:fresh({rateLimits:{limitId:'codex',primary:{usedPercent:0},secondary:null}}),observedAt:new Date(clock).toISOString()};
 }};
 const create=()=>createCodexUsagePolicy({home,client,clockNow:()=>clock});const policy=await create();
 t.after(async()=>{const resolved=path.resolve(home);assert.equal(path.dirname(resolved).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(resolved),/^vanta-usage-policy-/);await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:30});});
 return {home,file,policy,create,fresh,credit,consumes,reads:()=>reads,get:()=>value,set:next=>{value=next;},error:next=>{error=next;},advance:ms=>{clock+=ms;},arm:()=>policy.configure({enabled:true,accountId,creditId}),zero:()=>{value=fresh({ordinaryUsageAllowed:false,rateLimits:{limitId:'codex',primary:{usedPercent:100},secondary:null}});}};
}

test('usage policy initial status and invalid configuration perform no client request or reset',async t=>{
 const f=await fixture(t);const status=await f.policy.status();assert.equal(status.snapshot,null);assert.equal(status.policy.enabled,false);assert.equal(f.reads(),0);await assert.rejects(f.policy.configure({enabled:true}),error=>error.status===400);assert.equal(f.reads(),0);assert.equal(f.consumes.length,0);assert.equal((await f.policy.check({force:true})).stop,false);assert.equal(f.reads(),0);
});
test('usage policy arms only the exact verified available unexpired Codex credit',async t=>{
 for(const change of [{status:'redeemed'},{resetType:'unknown'},{expiresAt:null},{expiresAt:1},{id:'different-credit'}]){const f=await fixture(t);f.set(f.fresh({rateLimitResetCredits:{credits:[{...f.credit,...change}]}}));await assert.rejects(f.arm(),/available|unexpired|credit/i);assert.equal(f.consumes.length,0);}
 const f=await fixture(t);const result=await f.arm();assert.equal(result.policy.enabled,true);assert.equal(result.policy.expiresAt,f.credit.expiresAt);assert.equal(result.snapshot.accountId,accountId);assert.equal(f.consumes.length,0);
});
test('usage policy caches waiting checks for fifteen seconds but force checks read fresh usage',async t=>{
 const f=await fixture(t);await f.arm();assert.equal((await f.policy.check()).stop,false);const reads=f.reads();f.advance(14999);f.set({...f.fresh(),observedAt:'AUTO'});assert.equal((await f.policy.check()).stop,false);assert.equal(f.reads(),reads);f.advance(1);await f.policy.check();assert.equal(f.reads(),reads+1);await f.policy.check({force:true});assert.equal(f.reads(),reads+2);assert.equal(f.consumes.length,0);
});
test('usage policy persists exact account credit expiry and UUID before one verified-zero reset then stops across restart',async t=>{
 const f=await fixture(t);await f.arm();f.zero();const result=await f.policy.check({force:true});assert.equal(result.stop,true);assert.equal(result.status,'reset_completed');assert.equal(result.usage.snapshot.remainingPercent,100);assert.equal(f.consumes.length,1);const saved=JSON.parse(await readFile(f.file,'utf8'));assert.match(saved.attempt.idempotencyKey,/^[a-f0-9-]{36}$/);assert.equal(saved.attempt.creditId,creditId);assert.equal(saved.attempt.expiresAt,f.credit.expiresAt);
 f.set(f.fresh({rateLimits:{limitId:'codex',primary:{usedPercent:0}}}));const restarted=await f.create();assert.equal((await restarted.check({force:true})).stop,true);assert.equal(f.consumes.length,1);await assert.rejects(restarted.configure({enabled:true,accountId,creditId}),/already|re-arm/i);await restarted.configure({enabled:false});assert.equal((await restarted.check({force:true})).stop,false);const disabled=JSON.parse(await readFile(f.file,'utf8'));assert.equal(disabled.attempt.idempotencyKey,saved.attempt.idempotencyKey);assert.ok(disabled.journal.length>saved.journal.length);assert.equal(f.consumes.length,1);
});
test('usage policy clamps an explicit main Codex percentage above one hundred to verified zero',async t=>{
 const f=await fixture(t);await f.arm();f.set(f.fresh({ordinaryUsageAllowed:false,rateLimitsByLimitId:{codex:{limitId:null,primary:{usedPercent:105},secondary:null}},rateLimits:{limitId:'other',primary:{usedPercent:3}}}));assert.equal((await f.policy.check({force:true})).status,'reset_completed');assert.equal(f.consumes.length,1);
});
test('usage policy never substitutes another credit when the selected credit disappears changes or expires at zero',async t=>{
 for(const change of [{id:'different-credit'},{expiresAt:1},{expiresAt:9000000000},{status:'redeemed'},{resetType:'unknown'}]){const f=await fixture(t);await f.arm();f.zero();f.set({...f.get(),rateLimitResetCredits:{availableCount:2,credits:[{...f.credit,...change},{...f.credit,id:'another-credit'}]}});const result=await f.policy.check({force:true});assert.equal(result.stop,true);assert.equal(result.status,'exhausted');assert.equal(f.consumes.length,0);assert.equal((await (await f.create()).check({force:true})).stop,true);}
});
test('usage policy treats unknown usage account mismatch and stale reads as unverified rather than zero',async t=>{
 const changes=[{accountId:'other-account'},{observedAt:'2000-01-01T00:00:00Z'},{observedAt:'2100-01-01T00:00:00Z'},{rateLimits:{limitId:null,primary:{usedPercent:100}}},{rateLimits:{limitId:'other',primary:{usedPercent:100}}},{rateLimits:{limitId:'codex',primary:{usedPercent:null}}},{rateLimits:{limitId:'codex',primary:{usedPercent:NaN}}},{rateLimits:{limitId:'codex',primary:{usedPercent:-1}}},{ordinaryUsageAllowed:null},{ordinaryUsageAllowed:true}];
 for(const change of changes){const f=await fixture(t);await f.arm();f.zero();f.set({...f.get(),...change});const result=await f.policy.check({force:true});assert.equal(result.stop,true);assert.equal(result.status,'verification_failed');assert.equal(f.consumes.length,0);}
 const failed=await fixture(t);await failed.arm();failed.error(Error('Local account read unavailable'));assert.equal((await failed.policy.check({force:true})).stop,true);assert.equal(failed.consumes.length,0);
});
test('usage status refresh is read-only even at zero and does not delay the next scheduled policy check',async t=>{
 const f=await fixture(t);await f.arm();await f.policy.check();f.advance(15001);f.zero();const status=await f.policy.status({refresh:true});assert.equal(status.snapshot.remainingPercent,0);assert.equal(f.consumes.length,0);assert.equal((await f.policy.check()).status,'reset_completed');assert.equal(f.consumes.length,1);
});
test('usage reset known outcomes and confirmation warnings remain truthful and always stop future prompts',async t=>{
 for(const outcome of ['reset','alreadyRedeemed','nothingToReset','noCredit']){const f=await fixture(t,{consume:async options=>({outcome,accountId,creditId,idempotencyKey:options.idempotencyKey,after:null,confirmationError:'Refresh unavailable after confirmed result',cleanupWarning:'Worker cleanup was not confirmed'})});await f.arm();f.zero();const result=await f.policy.check({force:true});assert.equal(result.stop,true);assert.equal(result.status,['reset','alreadyRedeemed'].includes(outcome)?'reset_completed':'exhausted');assert.equal(result.usage.policy.attempt.receipt.outcome,outcome);assert.match(result.usage.policy.attempt.receipt.cleanupWarning,/cleanup/);assert.equal((await f.policy.check({force:true})).stop,true);assert.equal(f.consumes.length,1);}
});
test('usage reset ambiguous errors and mismatched receipts are durable and never replayed after restart',async t=>{
 for(const kind of ['error','account','credit','uuid','outcome']){const f=await fixture(t,{consume:async options=>{if(kind==='error')throw Error('Reset receipt lost');return {outcome:kind==='outcome'?'unknown':'reset',accountId:kind==='account'?'other':accountId,creditId:kind==='credit'?'other':creditId,idempotencyKey:kind==='uuid'?'other':options.idempotencyKey};}});await f.arm();f.zero();const result=await f.policy.check({force:true});assert.equal(result.stop,true);assert.equal(result.status,'reset_uncertain');const restarted=await f.create();assert.equal((await restarted.check({force:true})).status,'reset_uncertain');assert.equal(f.consumes.length,1);}
});
test('usage reset proven pre-request failure stops without claiming that credit was used',async t=>{
 const f=await fixture(t,{consume:async()=>{throw Object.assign(Error('Account changed before request'),{uncertain:false});}});await f.arm();f.zero();const result=await f.policy.check({force:true});assert.equal(result.status,'reset_failed');assert.equal(result.usage.policy.attempt.status,'failed');assert.match(result.message,/not requested successfully/);assert.equal((await (await f.create()).check({force:true})).stop,true);assert.equal(f.consumes.length,1);
});
test('usage policy recovers a prepared crash checkpoint as uncertain without reading or consuming again',async t=>{
 const f=await fixture(t);await f.arm();const saved=JSON.parse(await readFile(f.file,'utf8')),idempotencyKey=['7aa9bb82','-e315-4b','8f-95cd-','89de790b','ed59'].join('');saved.attempt={status:'prepared',idempotencyKey,accountId,creditId,expiresAt:f.credit.expiresAt};saved.status='reset_prepared';await writeFile(f.file,JSON.stringify(saved));const restarted=await f.create(),reads=f.reads();const result=await restarted.check({force:true});assert.equal(result.status,'reset_uncertain');assert.equal(f.reads(),reads);assert.equal(f.consumes.length,0);assert.equal(result.usage.policy.attempt.idempotencyKey,idempotencyKey);assert.equal(result.usage.policy.attempt.status,'uncertain');
});
test('usage policy serializes simultaneous zero checks and blocks a competing controller without duplicate redemption',async t=>{
 let entered,release;const entering=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});const f=await fixture(t,{consume:async options=>{entered();await gate;return {outcome:'reset',accountId,creditId,idempotencyKey:options.idempotencyKey};}});await f.arm();f.zero();const second=await f.create(),firstCheck=f.policy.check({force:true}),queued=f.policy.check({force:true});await entering;const competitor=await second.check({force:true});assert.equal(competitor.stop,true);assert.equal(competitor.status,'policy_error');release();const results=await Promise.all([firstCheck,queued]);assert.ok(results.every(item=>item.status==='reset_completed'));assert.equal(f.consumes.length,1);
});
test('usage policy cancellation before redemption sends no reset and cancellation after preparation remains uncertain',async t=>{
 const f=await fixture(t);await f.arm();f.zero();const cancelled=new AbortController();cancelled.abort();const result=await f.policy.check({force:true,signal:cancelled.signal});assert.equal(result.stop,true);assert.equal(f.consumes.length,0);
 const after=await fixture(t,{consume:async({signal})=>{throw Object.assign(Error('Aborted after request preparation'),{name:'AbortError',uncertain:true});}});await after.arm();after.zero();assert.equal((await after.policy.check({force:true})).status,'reset_uncertain');assert.equal(after.consumes.length,1);
});
test('usage policy preserves a malformed journal instead of silently replacing authorization',async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'vanta-usage-policy-bad-'));await mkdir(path.join(home,'data'));const file=path.join(home,'data/codex-usage-policy.json');await writeFile(file,'{damaged journal');t.after(()=>rm(home,{recursive:true,force:true}));await assert.rejects(createCodexUsagePolicy({home,client:{read:async()=>{throw Error('Must not read');},consumeReset:async()=>{throw Error('Must not consume');}}}),/damaged/);assert.equal(await readFile(file,'utf8'),'{damaged journal');
});
