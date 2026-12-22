import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {lstat,mkdir,open,readFile,readdir,realpath,rename,unlink} from 'node:fs/promises';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const slug=/^[a-z0-9][a-z0-9-]{0,49}$/;
const statuses=new Set(['running','completed','failed','stopped','timed_out','interrupted']);
const problem=(message,status=400)=>Object.assign(Error(message),{status});
const timestamp=value=>{const date=new Date(value);return value!==undefined&&value!==null&&Number.isFinite(date.getTime())?date.toISOString():null;};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const basicRedact=value=>String(value).replace(/\bBearer[ \t]+[^\s,;]+/gi,'Bearer [redacted]').replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,'[redacted]').replace(/\bhf_[A-Za-z0-9]{12,}\b/g,'[redacted]').replace(/\b(api[_-]?(?:key|token)|password|secret)([ \t]*[:=][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,'$1$2[redacted]');
function projectName(value){if(typeof value!=='string'||!slug.test(value))throw problem('Choose an exact lowercase project slug.');return value;}
function identifier(value){if(typeof value!=='string'||!uuid.test(value))throw problem('Choose a recorded command journal UUID.');return value.toLowerCase();}
function safeScript(value){return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/.test(value)?value:'command';}
function safeCommand(value){const name=path.posix.basename(path.win32.basename(typeof value==='string'?value:''));return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)?name:'command';}
function terminal({exitCode,status,error}={}){if(['stopped','timed_out'].includes(status))return status;if(status==='failed'||Number.isInteger(exitCode)&&exitCode!==0||error)return 'failed';if(exitCode===0&&(!status||status==='completed'))return 'completed';return 'interrupted';}
function page(text,start,count){
 const lines=text.match(/[^\n]*\n|[^\n]+$/g)||[],from=start??1;
 const selected=count===undefined?lines.slice(from-1):lines.slice(from-1,from-1+count),nextStart=from+selected.length;
 return {content:selected.join(''),start:from,count:selected.length,totalLines:lines.length,nextStart,hasMore:nextStart<=lines.length,truncated:false};
}

/** Persistent command output. A `both` range applies the same one-based line
 * window independently to stdout/stderr; it never invents merged chronology. */
export function createCommandJournal({home,redact=value=>String(value)}={}){
 if(typeof home!=='string'||!path.isAbsolute(home)||typeof redact!=='function')throw problem('An absolute journal home and redactor are required.');
 const base=path.resolve(home),active=new Map();
 const clean=value=>basicRedact(redact(String(value)));
 async function directory(folder,{create=false}={}){
  let info=await lstat(folder).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!info&&create){await mkdir(folder).catch(error=>{if(error.code!=='EEXIST')throw error;});info=await lstat(folder);}
  if(!info)return null;
  if(info.isSymbolicLink()||!info.isDirectory())throw problem('Command journals cannot use linked or non-directory paths.',409);
  return await realpath(folder);
 }
 async function root(create=false){
  const resolved=await directory(base);if(!resolved){if(create)throw problem('The journal home does not exist.',404);return null;}
  let current=base;
  for(const name of ['data','command-logs']){current=path.join(current,name);const actual=await directory(current,{create});if(!actual)return null;const relative=path.relative(resolved,actual);if(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep))throw problem('Command journal path leaves its home.',409);}
  return current;
 }
 async function recordFolder(id,{create=false}={}){
  const logs=await root(create);if(!logs)return null;const folder=path.join(logs,id);
  if(create){await mkdir(folder);const actual=await directory(folder);if(!same(actual,path.join(await realpath(logs),id)))throw problem('Command journal path changed.',409);return folder;}
  const actual=await directory(folder);if(!actual)return null;if(!same(actual,path.join(await realpath(logs),id)))throw problem('Command journal path changed.',409);return folder;
 }
 async function safeFile(folder,name,{missing=false}={}){
  const full=path.join(folder,name),info=await lstat(full).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!info){if(missing)return full;throw problem('The recorded command journal is unavailable.',404);}
  if(info.isSymbolicLink()||!info.isFile()||info.nlink>1)throw problem('Command journal files cannot be links or directories.',409);
  return full;
 }
 async function atomicMetadata(folder,metadata){
  const target=await safeFile(folder,'metadata.json',{missing:true}),temporary=path.join(folder,'.metadata-'+randomUUID()+'.tmp');
  const handle=await open(temporary,'wx');try{await handle.writeFile(JSON.stringify(metadata,null,2));await handle.sync();}finally{await handle.close();}
  try{await safeFile(folder,'metadata.json',{missing:true});await rename(temporary,target);}catch(error){await unlink(temporary).catch(()=>{});throw error;}
 }
 function metadataView(value){
  const exitCode=Number.isInteger(value.exitCode)?value.exitCode:null;
  let status=statuses.has(value.status)?value.status:'interrupted';
  if(status==='running'&&!active.has(value.id))status='interrupted';
  if(status==='completed'&&exitCode!==0)status=exitCode===null?'interrupted':'failed';
  return {schema:1,id:value.id,project:value.project,script:safeScript(value.script),command:safeCommand(value.command),status,startedAt:timestamp(value.startedAt),endedAt:timestamp(value.endedAt),exitCode,functionalityVerified:false,...(value.journalIncomplete===true?{journalIncomplete:true}:{})};
 }
 async function load(project,id){
  projectName(project);id=identifier(id);const folder=await recordFolder(id);if(!folder)throw problem('No command journal belongs to this project and ID.',404);
  let value;try{value=JSON.parse(await readFile(await safeFile(folder,'metadata.json'),'utf8'));}catch(error){if(error.status)throw error;throw problem('The command journal metadata cannot be read.',409);}
  if(value?.schema!==1||value.id!==id||value.project!==project)throw problem('No command journal belongs to this project and ID.',404);
  return {folder,metadata:metadataView(value)};
 }
 async function start({project,script,command}={}){
  projectName(project);const id=randomUUID(),folder=await recordFolder(id,{create:true});
  const metadata={schema:1,id,project,script:safeScript(script),command:safeCommand(command),status:'running',startedAt:new Date().toISOString(),endedAt:null,exitCode:null,functionalityVerified:false};
  await atomicMetadata(folder,metadata);
  const streams={};let finishing=false,finished=null,writeError=null;
  try{for(const name of ['stdout','stderr'])streams[name]={handle:await open(path.join(folder,name+'.log'),'wx'),decoder:new StringDecoder('utf8'),pending:'',queue:Promise.resolve()};}
  catch(error){await Promise.allSettled(Object.values(streams).map(stream=>stream.handle.close()));throw error;}
  function enqueue(stream,text){if(!text)return;stream.queue=stream.queue.then(async()=>{const redacted=clean(text);await stream.handle.writeFile(redacted);}).catch(error=>{writeError??=error;});}
  function feed(name,chunk){if(finishing)throw problem('This command journal has already finished.',409);const stream=streams[name];if(typeof chunk!=='string'&&!Buffer.isBuffer(chunk)&&!(chunk instanceof Uint8Array))throw problem('Command output must be text or bytes.');stream.pending+=stream.decoder.write(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));const index=stream.pending.lastIndexOf('\n');if(index>=0){enqueue(stream,stream.pending.slice(0,index+1));stream.pending=stream.pending.slice(index+1);}}
  active.set(id,{streams});
  async function finish(result={}){
   if(finished)return await finished;
   finishing=true;
   finished=(async()=>{
    for(const stream of Object.values(streams)){stream.pending+=stream.decoder.end();enqueue(stream,stream.pending);stream.pending='';}
    await Promise.all(Object.values(streams).map(stream=>stream.queue));
    const closed=await Promise.allSettled(Object.values(streams).map(stream=>stream.handle.close()));for(const item of closed)if(item.status==='rejected')writeError??=item.reason;
    const value={...metadata,status:terminal(result),startedAt:timestamp(result.startedAt)||metadata.startedAt,endedAt:timestamp(result.endedAt)||new Date().toISOString(),exitCode:Number.isInteger(result.exitCode)?result.exitCode:null,...(writeError?{journalIncomplete:true}:{})};
    active.delete(id);await recordFolder(id);await atomicMetadata(folder,value);if(writeError)throw writeError;return metadataView(value);
   })();
   return await finished;
  }
  return {id,stdout:chunk=>feed('stdout',chunk),stderr:chunk=>feed('stderr',chunk),finish};
 }
 async function read({project,id,stream='both',start,count}={}){
  if(!['stdout','stderr','both'].includes(stream))throw problem('Choose stdout, stderr or both.');
  if(start!==undefined&&(!Number.isSafeInteger(start)||start<1)||count!==undefined&&(!Number.isSafeInteger(count)||count<1))throw problem('Log ranges require positive whole line numbers.');
  const selected=await load(project,id),running=active.get(selected.metadata.id);if(running)await Promise.all(Object.values(running.streams).map(item=>item.queue));
  const names=stream==='both'?['stdout','stderr']:[stream],pages={};
  for(const name of names)pages[name]=page(await readFile(await safeFile(selected.folder,name+'.log'),'utf8'),start,count);
  const pendingLines=running?Object.fromEntries(names.map(name=>[name,Boolean(running.streams[name].pending)])):undefined;
  if(stream!=='both')return {...selected.metadata,stream,...pages[stream],...(pendingLines?{pendingLine:pendingLines[stream]}:{})};
  return {...selected.metadata,stream,stdout:pages.stdout.content,stderr:pages.stderr.content,start:start??1,count:Math.max(pages.stdout.count,pages.stderr.count),nextStart:Math.max(pages.stdout.nextStart,pages.stderr.nextStart),hasMore:pages.stdout.hasMore||pages.stderr.hasMore,totalLines:{stdout:pages.stdout.totalLines,stderr:pages.stderr.totalLines},truncated:false,...(pendingLines?{pendingLines}:{})};
 }
 async function list(project){
  projectName(project);const logs=await root();if(!logs)return [];
  const items=[];for(const entry of await readdir(logs,{withFileTypes:true})){if(!uuid.test(entry.name))continue;if(entry.isSymbolicLink())throw problem('Command journal directories cannot be links.',409);if(!entry.isDirectory())continue;const folder=await recordFolder(entry.name);const value=JSON.parse(await readFile(await safeFile(folder,'metadata.json'),'utf8'));if(value?.project!==project)continue;items.push((await load(project,entry.name)).metadata);}
  return items.sort((a,b)=>(b.startedAt||'').localeCompare(a.startedAt||'')||a.id.localeCompare(b.id));
 }
 return {start,read,list};
}
