import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {request} from 'node:http';
const root=path.dirname(fileURLToPath(import.meta.url));
const base='http://127.0.0.1:18810';
const keyFile=path.join(root,'credentials/api-key.txt');
async function nativeJSON(route,{method='GET',body,token}={}){
  const payload=body===undefined?null:JSON.stringify(body);
  return new Promise((resolve,reject)=>{
    const headers={Accept:'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})};
    const req=request(base+route,{method,headers,timeout:15000},response=>{let data='';response.setEncoding('utf8');response.on('data',chunk=>{data+=chunk;});response.on('end',()=>{let parsed;try{parsed=JSON.parse(data);}catch{reject(new Error('Invalid local authentication response.'));return;}resolve({ok:response.statusCode>=200&&response.statusCode<300,status:response.statusCode,data:parsed});});});
    req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Local authentication timed out.')));if(payload)req.write(payload);req.end();
  });
}
const previous=await readFile(keyFile,'utf8').catch(()=>null);
if(previous){
  const probe=await fetch(base+'/api/v1/knowledge/?page=1',{headers:{Authorization:'Bearer '+previous.trim()},redirect:'error'});
  if(probe.ok){console.log('Existing local knowledge API key verified.');process.exit(0);}
  throw new Error('Saved knowledge API key was rejected. Resolve authentication before replacing a key.');
}
const credentials=JSON.parse(await readFile(path.join(root,'credentials/admin.json'),'utf8'));
const signin=await nativeJSON('/api/v1/auths/signin',{method:'POST',body:{email:credentials.email,password:credentials.password}});
if(!signin.ok)throw new Error('Local administrator sign-in failed: HTTP '+signin.status);
const session=signin.data;
if(!session.token)throw new Error('Local sign-in did not provide a session token.');
const result=await nativeJSON('/api/v1/auths/api_key',{method:'POST',token:session.token});
if(!result.ok)throw new Error('Local API key creation failed: HTTP '+result.status);
const data=result.data;
if(!data.api_key)throw new Error('Local API key was not returned.');
await writeFile(keyFile,data.api_key+'\n',{flag:'wx'});
const verified=await fetch(base+'/api/v1/knowledge/?page=1',{headers:{Authorization:'Bearer '+data.api_key},redirect:'error'});
if(!verified.ok)throw new Error('The created local API key failed validation: HTTP '+verified.status);
console.log('Created and verified local knowledge API key in protected credentials folder.');
