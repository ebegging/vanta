import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {conditionalJson,coalescePoll} from '../tools/poll-response.mjs';
test('conditional HTTP returns 304 only for identical visible state',async t=>{
 let value={status:'running',output:'first'};const server=http.createServer((req,res)=>conditionalJson(req,res,value));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));const url='http://127.0.0.1:'+server.address().port;
 const first=await fetch(url),etag=first.headers.get('etag');assert.equal(first.status,200);assert.deepEqual(await first.json(),value);const same=await fetch(url,{headers:{'if-none-match':etag}});assert.equal(same.status,304);assert.equal(await same.text(),'');value.output='second';const changed=await fetch(url,{headers:{'if-none-match':etag}});assert.equal(changed.status,200);assert.equal((await changed.json()).output,'second');assert.notEqual(changed.headers.get('etag'),etag);
});
test('update-state polling coalesces concurrent checks and retries failures',async()=>{
 let count=0,fail=true;const poll=coalescePoll(async()=>{count++;await new Promise(r=>setTimeout(r,5));if(fail)throw Error('disk failure');},1000);
 await Promise.all([assert.rejects(poll(),/disk failure/),assert.rejects(poll(),/disk failure/)]);assert.equal(count,1);fail=false;await Promise.all([poll(),poll()]);assert.equal(count,2);await poll();assert.equal(count,2);
});
