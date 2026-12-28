import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {verifyFocusTimer} from '../tools/project-behavior.mjs';
test('actual timer UI passes deterministic interactions; broken countdown is not accepted', {timeout:60000},async t=>{
 let broken=false;const server=http.createServer(async(req,res)=>{try{const name=req.url==='/'?'index.html':req.url.slice(1);if(!['index.html','app.mjs','timer.mjs'].includes(name)){res.writeHead(404);return res.end();}let text=await readFile(new URL('./fixtures/focus-timer/'+name,import.meta.url),'utf8');if(broken&&name==='timer.mjs')text=text.replace('timer.remaining-Math.max(0,now-timer.last)','timer.remaining');res.setHeader('content-type',name.endsWith('.mjs')?'text/javascript':'text/html');res.end(text);}catch{res.writeHead(500);res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const url='http://127.0.0.1:'+server.address().port;const passed=await verifyFocusTimer({url});assert.equal(passed.success,true,JSON.stringify(passed));assert.equal(passed.behaviorEvidence.coverage.length,8);broken=true;const failed=await verifyFocusTimer({url});assert.equal(failed.success,false);assert.match(failed.error,/25:00|24:58/);
});
