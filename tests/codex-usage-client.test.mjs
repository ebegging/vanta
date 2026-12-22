import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
import {createCodexUsageClient,codexUsageEnvironment} from '../tools/codex-usage-client.mjs';

const accountId='account-selected',creditId='RateLimitResetCredit_selected',idempotencyKey=['4ab2528a','-1e32-48','91-a85e-','8c23dd51','3885'].join(''),clock=Date.parse('2026-12-02T14:00:00Z');
const account=(id=accountId)=>({account:{type:'chatgpt',planType:'pro',email:'not-returned@example.invalid'},workspaceRouting:{chatgptAccountId:id},requiresOpenaiAuth:true});
const credit=(changes={})=>({id:creditId,resetType:'codexRateLimits',status:'available',grantedAt:1796000000,expiresAt:Math.floor(clock/1000)+6300,title:'Full reset',description:'Earned reset',...changes});
const bucket=(changes={})=>({limitId:'codex',primary:{usedPercent:100,windowDurationMins:10080,resetsAt:1796785375},secondary:null,spendControlReached:false,rateLimitReachedType:'rate_limit_reached',...changes});
const usage=(changes={})=>({accountId,ordinaryUsageAllowed:false,rateLimits:bucket(),rateLimitsByLimitId:{codex:bucket()},rateLimitResetCredits:{availableCount:1,credits:[credit()]},...changes});
const consumeArgs=(changes={})=>({expectedAccountId:accountId,creditId,idempotencyKey,...changes});

async function fixture({handler,limits=usage(),accountValue=account(),closeOnEnd=true,killCloses=true,split=false,...config}={}){
 const requests=[],children=[],options=[];
 const spawnProcess=(command,args,opts)=>{
  options.push({command,args,opts});const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.killCount=0;child.closed=false;
  child.finish=(code=0)=>{if(child.closed)return;child.closed=true;child.emit('close',code);};child.kill=()=>{child.killCount++;if(killCloses)queueMicrotask(()=>child.finish());return true;};
  child.reply=(id,result)=>{const text=JSON.stringify({id,result})+'\n';if(split){const bytes=Buffer.from(text);for(let i=0;i<bytes.length;i+=3)child.stdout.write(bytes.subarray(i,i+3));}else child.stdout.write(text);};
  let buffer='';child.stdin=new Writable({write(chunk,encoding,done){buffer+=chunk.toString();let at;while((at=buffer.indexOf('\n'))>=0){const message=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);requests.push(message);queueMicrotask(async()=>{try{if(handler){const handled=await handler(message,child,requests);if(handled===true)return;}if(message.id===undefined||message.method===undefined)return;if(message.method==='initialize')child.reply(message.id,{userAgent:'fixture'});else if(message.method==='account/read')child.reply(message.id,accountValue);else if(message.method==='account/rateLimits/read')child.reply(message.id,limits);else if(message.method==='account/rateLimitResetCredit/consume')child.reply(message.id,{outcome:'reset'});else assert.fail('Unexpected request '+message.method);}catch(error){child.emit('error',error);child.finish(1);}});}done();},final(done){done();if(closeOnEnd)queueMicrotask(()=>child.finish());}});
  children.push(child);return child;
 };
 const client=await createCodexUsageClient({home:process.cwd(),executable:process.execPath,spawnProcess,clockNow:()=>clock,timeoutMs:500,closeTimeoutMs:10,...config});
 return {client,requests,children,options};
}
const calls=(f,method)=>f.requests.filter(item=>item.method===method);

test('usage client reads account-bound limits with full reset details through a finite no-inference session',async()=>{
 const f=await fixture({split:true,limits:usage({rateLimitResetCredits:{availableCount:3,credits:[credit({description:'Crédit — détail'})]}})});
 assert.equal(f.children.length,0);const value=await f.client.read({expectedAccountId:accountId});
 assert.equal(value.accountId,accountId);assert.equal(value.source,'codex-app-server');assert.equal(value.observedAt,new Date(clock).toISOString());assert.equal(value.ordinaryUsageAllowed,false);assert.equal(value.rateLimits.primary.usedPercent,100);assert.equal(value.rateLimitResetCredits.availableCount,3);assert.equal(value.rateLimitResetCredits.credits[0].description,'Crédit — détail');assert.equal(JSON.stringify(value).includes('not-returned'),false);
 assert.deepEqual(f.requests.map(item=>item.method),['initialize','initialized','account/read','account/rateLimits/read','account/read']);assert.deepEqual(calls(f,'account/rateLimits/read')[0].params,{excludeResetCreditDetails:false});assert.equal(f.children[0].closed,true);assert.equal(f.options[0].opts.windowsHide,true);assert.equal(f.options[0].opts.shell,undefined);assert.deepEqual(f.options[0].args,['app-server','--stdio','-c','forced_login_method="chatgpt"','-c','model_provider="openai"']);
});

test('usage client construction is lazy and missing CLI fails only on an actual request',async()=>{
 const client=await createCodexUsageClient({home:process.cwd(),executable:path.join(process.cwd(),'does-not-exist-codex.exe')});
 await assert.rejects(client.read(),error=>error.code==='CODEX_USAGE_UNAVAILABLE'&&error.uncertain===false);
});

test('usage client preserves Codex home while removing API keys and inherited desktop control identity',async()=>{
 const env=codexUsageEnvironment({CODEX_HOME:'C:/auth-store',PATH:'C:/bin',SystemRoot:'C:/Windows',OPENAI_API_KEY:'secret',OPENAI_BASE_URL:'https://wrong.invalid',CODEX_APP_TOOLS_PIPE_PATH:'pipe',CODEX_PERMISSION_PROFILE:'unrestricted',CODEX_WINDOWS_REGISTERED_CORE:'core',CODEX_THREAD_ID:'parent',CODEX_PARENT_THREAD_ID:'parent',BROWSER_USE_ACCESS_TOKEN:'token',VANTA_RUNNING_EXE:'production',ELECTRON_RUN_AS_NODE:'1',CUSTOM_SECRET:'secret'});
 assert.deepEqual(env,{CODEX_HOME:'C:/auth-store',PATH:'C:/bin',SystemRoot:'C:/Windows'});
 const f=await fixture({environment:{CODEX_HOME:'preserved',CODEX_SESSION_ID:'parent',OPENAI_API_KEY:'key'}});await f.client.read();assert.deepEqual(f.options[0].opts.env,{CODEX_HOME:'preserved'});
});

test('usage client rejects unknown authentication and mismatched or changing accounts before any redemption',async()=>{
 for(const accountValue of [{account:{type:'apiKey'}},account('wrong'),{account:{type:'chatgpt'}}]){const f=await fixture({accountValue});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.uncertain===false);assert.equal(calls(f,'account/rateLimits/read').length,0);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);}
 for(const actual of ['wrong',undefined]){const f=await fixture({limits:usage({accountId:actual})});await assert.rejects(f.client.read({expectedAccountId:accountId}),error=>error.code==='CODEX_USAGE_ACCOUNT');assert.equal(calls(f,'account/read').length,1);}
 let reads=0;const f=await fixture({handler:(message,child)=>{if(message.method==='account/read'){child.reply(message.id,account(++reads===1?accountId:'switched'));return true;}}});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.code==='CODEX_USAGE_ACCOUNT'&&!error.uncertain);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);
});

test('usage client preserves unavailable permission and details without treating them as recovery or reset authorization',async()=>{
 const f=await fixture({limits:usage({ordinaryUsageAllowed:null,rateLimitResetCredits:null})});const value=await f.client.read({includeResetDetails:false});assert.equal(value.ordinaryUsageAllowed,null);assert.equal(value.rateLimitResetCredits,null);assert.deepEqual(calls(f,'account/rateLimits/read')[0].params,{excludeResetCreditDetails:true});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.code==='CODEX_USAGE_NOT_EXHAUSTED');assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);
});

test('usage reset requires exact exhausted Codex windows and explicit backend denial',async()=>{
 const cases=[usage({ordinaryUsageAllowed:true}),usage({ordinaryUsageAllowed:undefined}),usage({rateLimitsByLimitId:{codex:bucket({primary:{usedPercent:99},secondary:null})}}),usage({rateLimitsByLimitId:{codex:bucket({primary:null,secondary:null})}}),usage({rateLimits:bucket({limitId:null}),rateLimitsByLimitId:null}),usage({rateLimitsByLimitId:{codex:bucket({limitId:'unrelated'})}})];
 for(const limits of cases){const f=await fixture({limits});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.code==='CODEX_USAGE_NOT_EXHAUSTED'&&!error.uncertain);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);}
 for(const bad of [null,'100',NaN,-1,100.5]){const f=await fixture({limits:usage({rateLimitsByLimitId:{codex:bucket({primary:{usedPercent:bad}})}})});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>!error.uncertain);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);}
});

test('usage reset requires the exact unique available unexpired credit and never substitutes another credit',async()=>{
 const changes=[{id:'other'},{status:'redeeming'},{status:'redeemed'},{status:'unknown'},{resetType:'unknown'},{expiresAt:clock/1000},{expiresAt:clock/1000-1}];
 for(const change of changes){const f=await fixture({limits:usage({rateLimitResetCredits:{availableCount:2,credits:[credit(change),credit({id:'substitute'})]}})});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.code==='CODEX_USAGE_CREDIT'&&!error.uncertain);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);}
 for(const details of [null,[],[credit(),credit()]]){const f=await fixture({limits:usage({rateLimitResetCredits:{availableCount:2,credits:details}})});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.code==='CODEX_USAGE_CREDIT');assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);}
});

test('usage reset requires caller-provided account credit and persisted UUID before starting a subprocess',async()=>{
 for(const args of [consumeArgs({expectedAccountId:undefined}),consumeArgs({creditId:undefined}),consumeArgs({creditId:''}),consumeArgs({idempotencyKey:undefined}),consumeArgs({idempotencyKey:'not-a-uuid'})]){const f=await fixture();await assert.rejects(f.client.consumeReset(args));assert.equal(f.children.length,0);}
});

test('usage reset sends exactly the chosen credit and idempotency key once then rereads verified limits',async()=>{
 let reset=false;const f=await fixture({handler:(message,child)=>{if(message.method==='account/rateLimitResetCredit/consume'){reset=true;child.reply(message.id,{outcome:'reset'});return true;}if(reset&&message.method==='account/rateLimits/read'){child.reply(message.id,usage({ordinaryUsageAllowed:true,rateLimits:bucket({primary:{usedPercent:0}}),rateLimitsByLimitId:{codex:bucket({primary:{usedPercent:0}})},rateLimitResetCredits:{availableCount:0,credits:[]}}));return true;}}});
 const result=await f.client.consumeReset(consumeArgs());assert.equal(result.outcome,'reset');assert.equal(result.creditId,creditId);assert.equal(result.idempotencyKey,idempotencyKey);assert.equal(result.before.ordinaryUsageAllowed,false);assert.equal(result.after.ordinaryUsageAllowed,true);assert.equal(result.after.rateLimits.primary.usedPercent,0);assert.deepEqual(calls(f,'account/rateLimitResetCredit/consume'),[{id:5,method:'account/rateLimitResetCredit/consume',params:{creditId,idempotencyKey}}]);assert.equal(calls(f,'account/rateLimits/read').length,2);assert.equal(f.children.length,1);assert.equal(f.children[0].closed,true);
});

test('usage reset supports a verified exhausted secondary window and preserves all official outcomes',async()=>{
 for(const outcome of ['reset','alreadyRedeemed','nothingToReset','noCredit']){const f=await fixture({limits:usage({rateLimitsByLimitId:{codex:bucket({primary:{usedPercent:25},secondary:{usedPercent:100}})}}),handler:(message,child)=>{if(message.method==='account/rateLimitResetCredit/consume'){child.reply(message.id,{outcome});return true;}}});const result=await f.client.consumeReset(consumeArgs());assert.equal(result.outcome,outcome);assert.equal(result.after.ordinaryUsageAllowed,false);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,1);assert.equal(calls(f,'account/rateLimits/read').length,2);}
});

test('usage reset preserves a confirmed outcome when the mandatory confirmation read fails',async()=>{
 let reset=false;const f=await fixture({handler:(message,child)=>{if(message.method==='account/rateLimitResetCredit/consume'){reset=true;child.reply(message.id,{outcome:'reset'});return true;}if(reset&&message.method==='account/rateLimits/read'){child.stdout.write(JSON.stringify({id:message.id,error:{code:500,message:'Usage service unavailable'}})+'\n');return true;}}});const result=await f.client.consumeReset(consumeArgs());assert.equal(result.outcome,'reset');assert.equal(result.after,null);assert.match(result.confirmationError,/Usage service unavailable/);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,1);
});

test('usage reset retains its confirmed receipt when worker cleanup fails and starts no replacement request',async()=>{
 const f=await fixture({closeOnEnd:false,killCloses:false});const result=await f.client.consumeReset(consumeArgs());assert.equal(result.outcome,'reset');assert.equal(result.accountId,accountId);assert.equal(result.creditId,creditId);assert.equal(result.idempotencyKey,idempotencyKey);assert.match(result.cleanupWarning,/termination could not be confirmed/);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,1);assert.equal(f.children[0].killCount,1);await assert.rejects(f.client.read(),error=>error.code==='CODEX_USAGE_CLOSE');assert.equal(f.children.length,1);f.children[0].finish();
});

test('usage reset marks lost or invalid consume responses uncertain and never retries',async()=>{
 for(const response of ['disconnect','invalid','rpc-error']){const f=await fixture({handler:(message,child)=>{if(message.method==='account/rateLimitResetCredit/consume'){if(response==='disconnect')child.finish(1);else if(response==='invalid')child.reply(message.id,{outcome:'maybe'});else child.stdout.write(JSON.stringify({id:message.id,error:{code:500,message:'Lost server reply'}})+'\n');return true;}}});await assert.rejects(f.client.consumeReset(consumeArgs()),error=>error.uncertain===true&&error.resetRequested===true);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,1);assert.equal(f.children[0].closed,true);}
});

test('usage client bounds protocol output and deadlines and awaits child cleanup',async()=>{
 for(const mode of ['timeout','malformed','oversize']){const f=await fixture({timeoutMs:20,maxOutputBytes:512,closeOnEnd:false,handler:(message,child)=>{if(message.method==='initialize'){if(mode==='malformed')child.stdout.write('not-json\n');if(mode==='oversize')child.stdout.write('x'.repeat(600));return true;}}});await assert.rejects(f.client.read(),error=>error.uncertain===false&&['CODEX_USAGE_TIMEOUT','CODEX_USAGE_PROTOCOL'].includes(error.code));assert.equal(f.children[0].closed,true);assert.equal(f.children[0].killCount,1);assert.equal(calls(f,'account/rateLimitResetCredit/consume').length,0);}
});

test('usage client cancellation before dispatch sends nothing and cancellation after reset dispatch is uncertain',async()=>{
 const before=new AbortController();before.abort();const first=await fixture();await assert.rejects(first.client.consumeReset(consumeArgs({signal:before.signal})),error=>error.name==='AbortError'&&!error.uncertain);assert.equal(first.children.length,0);
 const during=new AbortController();const second=await fixture({handler:message=>{if(message.method==='account/rateLimitResetCredit/consume'){during.abort();return true;}}});await assert.rejects(second.client.consumeReset(consumeArgs({signal:during.signal})),error=>error.name==='AbortError'&&error.uncertain&&error.resetRequested);assert.equal(calls(second,'account/rateLimitResetCredit/consume').length,1);assert.equal(second.children[0].closed,true);
});

test('usage client serializes requests rejects concurrent work and never services model or token requests',async()=>{
 let release;const held=new Promise(resolve=>{release=resolve;});const f=await fixture({handler:async(message,child)=>{if(message.method==='initialize'){await held;child.stdout.write(JSON.stringify({id:'server-auth',method:'account/chatgptAuthTokens/refresh',params:{reason:'fixture'}})+'\n');child.reply(message.id,{});return true;}}});
 const first=f.client.read();await assert.rejects(f.client.read(),error=>error.code==='CODEX_USAGE_BUSY');release();await first;assert.deepEqual(f.requests.find(item=>item.id==='server-auth').error,{code:-32601,message:'This client only reads usage and redeems an explicitly selected earned reset.'});assert.equal(f.requests.some(item=>/^(?:thread|turn|account\/login|account\/logout)/.test(item.method||'')),false);
});

test('usage client redacts credentials from returned errors without exposing raw account responses',async()=>{
 const f=await fixture({handler:(message,child)=>{if(message.method==='account/read'){child.stdout.write(JSON.stringify({id:message.id,error:{message:'access_token="example-secret-value" Bearer abcdef12345'}})+'\n');return true;}}});await assert.rejects(f.client.read(),error=>!error.message.includes('example-secret-value')&&!error.message.includes('abcdef12345')&&error.message.includes('[redacted]'));
});
