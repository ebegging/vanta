import {createHash} from 'node:crypto';
export function conditionalJson(req,res,value){
 const text=JSON.stringify(value),etag='"'+createHash('sha256').update(text).digest('hex')+'"';
 const headers={'ETag':etag,'Cache-Control':'private, no-cache','Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'};
 if(String(req.headers['if-none-match']||'').split(',').map(x=>x.trim()).includes(etag)){res.writeHead(304,headers);res.end();return;}
 res.writeHead(200,{...headers,'Content-Length':Buffer.byteLength(text)});res.end(text);
}
// Poll-only coalescing. Explicit update/install requests bypass this helper.
export function coalescePoll(operation,ttl=2000){
 let pending=null,completedAt=0;
 return async()=>{
  if(pending)return pending;
  if(Date.now()-completedAt<ttl)return;
  pending=Promise.resolve().then(operation).then(()=>{completedAt=Date.now();}).finally(()=>{pending=null;});
  return pending;
 };
}
