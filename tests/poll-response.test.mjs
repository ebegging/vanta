import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile,rename,unlink,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {conditionalJson,coalescePoll,createConditionalJsonCache,createFilePollRevision} from '../tools/poll-response.mjs';

function response(){return {status:null,headers:null,body:null,writeHead(status,headers){this.status=status;this.headers=headers;},end(body=''){this.body=body;}};}
function request(etag){return {headers:etag?{'if-none-match':etag}:{}};}
test('conditional HTTP returns 304 only for identical visible state',async t=>{
 let value={status:'running',output:'first'};const server=http.createServer((req,res)=>conditionalJson(req,res,value));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));const url='http://127.0.0.1:'+server.address().port;
 const first=await fetch(url),etag=first.headers.get('etag');assert.equal(first.status,200);assert.deepEqual(await first.json(),value);const same=await fetch(url,{headers:{'if-none-match':etag}});assert.equal(same.status,304);assert.equal(await same.text(),'');value.output='second';const changed=await fetch(url,{headers:{'if-none-match':etag}});assert.equal(changed.status,200);assert.equal((await changed.json()).output,'second');assert.notEqual(changed.headers.get('etag'),etag);
});
test('update-state polling coalesces concurrent checks and retries failures',async()=>{
 let count=0,fail=true;const poll=coalescePoll(async()=>{count++;await new Promise(r=>setTimeout(r,5));if(fail)throw Error('disk failure');},1000);
 await Promise.all([assert.rejects(poll(),/disk failure/),assert.rejects(poll(),/disk failure/)]);assert.equal(count,1);fail=false;await Promise.all([poll(),poll()]);assert.equal(count,2);await poll();assert.equal(count,2);
});

test('unchanged team polls reuse the prepared response without rebuilding or serializing',()=>{
 let builds=0,serializations=0,now=0;
 const cache=createConditionalJsonCache({now:()=>now});
 const build=()=>{builds++;return {tasks:[{id:'task-1',status:'running'}],toJSON(){serializations++;return {tasks:this.tasks};}};};
 const first=response();cache.send(request(),first,'runner-busy',build);
 assert.equal(first.status,200);assert.deepEqual(JSON.parse(first.body),{tasks:[{id:'task-1',status:'running'}]});
 now=2700;const same=response();cache.send(request(first.headers.ETag),same,'runner-busy',build);
 assert.equal(same.status,304);assert.equal(same.body,'');
 const otherClient=response();cache.send(request(),otherClient,'runner-busy',build);
 assert.equal(otherClient.body,first.body);assert.equal(builds,1);assert.equal(serializations,1);
 assert.equal(otherClient.headers['Cache-Control'],'private, no-cache');
});

test('pause, resume and cancellation invalidation immediately publish changed state',()=>{
 const cache=createConditionalJsonCache();let status='running',builds=0,etag;
 for(const next of ['running','paused','running','cancelled']){
  status=next;cache.invalidate();const res=response();
  cache.send(request(etag),res,'same-runtime',()=>{builds++;return {status};});
  assert.equal(res.status,200);assert.equal(JSON.parse(res.body).status,next);etag=res.headers.ETag;
 }
 assert.equal(builds,4);
});

test('runtime revision and expiry refresh response; oversized entries are not retained',()=>{
 let now=0,builds=0;const cache=createConditionalJsonCache({maxAgeMs:5000,now:()=>now});
 const build=()=>({build:++builds});
 cache.send(request(),response(),'idle',build);
 cache.send(request(),response(),'busy',build);assert.equal(builds,2);
 now=5000;cache.send(request(),response(),'busy',build);assert.equal(builds,3);
 now=-1;cache.send(request(),response(),'busy',build);assert.equal(builds,4);
 const bounded=createConditionalJsonCache({maxBytes:1});
 bounded.send(request(),response(),0,build);bounded.send(request(),response(),0,build);assert.equal(builds,6);
});

test('response construction failures never fall back to cached success',()=>{
 const cache=createConditionalJsonCache();const first=response();cache.send(request(),first,1,()=>({state:'old'}));
 const failed=response();assert.throws(()=>cache.send(request(first.headers.ETag),failed,2,()=>{throw Error('state unavailable');}),/state unavailable/);
 assert.equal(failed.status,null);
 const next=response();cache.send(request(),next,2,()=>({state:'fresh'}));assert.equal(JSON.parse(next.body).state,'fresh');
 assert.throws(()=>cache.send(request(),response(),3,()=>undefined),/JSON serializable/);
});

test('conditional GET supports weak validators without suppressing changed state',()=>{
 const cache=createConditionalJsonCache(),first=response();cache.send(request(),first,0,()=>({ok:true}));
 const weak=response();cache.send(request('W/'+first.headers.ETag),weak,0,()=>{throw Error('must not rebuild');});assert.equal(weak.status,304);
 const changed=response();cache.send(request('W/'+first.headers.ETag),changed,1,()=>({ok:false}));assert.equal(changed.status,200);
});

test('unchanged update metadata avoids reads across 2.7-second polls, changes refresh immediately',async()=>{
 let now=0,revision='first',reads=0;
 const poll=coalescePoll(async()=>({reads:++reads}),10000,{revision:()=>revision,now:()=>now});
 await poll();
 for(now=2700;now<10000;now+=2700)await poll();
 assert.equal(reads,1);await poll();assert.equal(reads,2);
 now++;revision='replacement';await poll();assert.equal(reads,3);
 now++;revision='deleted';await poll();assert.equal(reads,4);
});

test('unsuccessful update state and metadata errors are retried rather than cached',async()=>{
 let attempts=0,statFails=true;
 const poll=coalescePoll(async()=>++attempts===1?{error:'invalid JSON'}:{error:null},10000,{revision:()=>{if(statFails)throw Error('stat denied');return 'stable';},cacheResult:result=>!result.error});
 await assert.rejects(poll(),/stat denied/);assert.equal(attempts,0);
 statFails=false;assert.equal((await poll()).error,'invalid JSON');assert.equal((await poll()).error,null);assert.equal(attempts,2);
 await poll();assert.equal(attempts,2);
});

test('explicit invalidation during an in-flight poll prevents retaining its result',async()=>{
 let release,reads=0;
 const poll=coalescePoll(async()=>{reads++;if(reads===1)await new Promise(resolve=>{release=resolve;});return reads;});
 const first=poll();while(!release)await new Promise(resolve=>setImmediate(resolve));
 poll.invalidate();release();await first;await poll();assert.equal(reads,2);
});

test('file revision detects creation, atomic replacement and removal without parsing records',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'vanta-poll-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const filename=path.join(dir,'status.json'),next=path.join(dir,'next.json');
 const revision=createFilePollRevision([filename]);const missing=await revision();
 await writeFile(filename,'{"state":"ready"}');const created=await revision();assert.notEqual(created,missing);assert.equal(await revision(),created);
 await writeFile(next,'{"state":"ready"}');await rename(next,filename);const replaced=await revision();assert.notEqual(replaced,created);
 await writeFile(filename,'invalid updated record');assert.notEqual(await revision(),replaced);
 await unlink(filename);assert.equal(await revision(),missing);
});

test('file revision propagates denied paths and identifies symbolic-link metadata',async()=>{
 await assert.rejects(createFilePollRevision(['status.json'],{stat:async()=>{throw Object.assign(Error('denied'),{code:'EACCES'});}})(),/denied/);
 let link=false;const revision=createFilePollRevision(['status.json'],{stat:async()=>({dev:1n,ino:2n,mode:3n,size:4n,mtimeNs:5n,ctimeNs:6n,isSymbolicLink:()=>link})});
 const regular=await revision();link=true;assert.notEqual(await revision(),regular);
});
