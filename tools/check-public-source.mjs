import {execFileSync} from 'node:child_process';
import {readFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const MAX_SOURCE_BYTES=5*1024*1024;
const privateParts=new Set(['data','projects','imports','preserved','.vanta-runtime','node_modules','.build','.cache','.venv','venv','__pycache__','.git','models','backups']);
const binaryExtension=/\.(?:exe|dll|zip|apk|gguf|safetensors|bin|pack|gz|7z|tar|db|sqlite3?|log|pyc|pyo|pem|p12|pfx|key|dmp|mp4|wav|png|jpe?g|webp|pdf|bak|backup|old)$/i;
const credentialName=/^(?:\.env(?:\..*)?|credentials?(?:[.-].*)?|secrets?(?:[.-].*)?|id_(?:rsa|ed25519)|.*\.local\.(?:json|ya?ml))$/i;
const placeholder=value=>/^(?:(?:sk|ghp)-)?(?:test|fake|dummy|fixture|example|placeholder|vanta-test)(?:[-_: .]|$)/i.test(value)||/^(?:x{8,}|0{8,}|your[-_ ].*|replace[-_ ].*|changeme)$/i.test(value);
const credentialField=/^(?:(?:openai|cloudflare|github|ollama|gemini|api|auth|access|refresh|bearer|admin|client)[_-]?)?(?:api[_-]?key|token|secret|password|passwd)$/i;
const providerToken=/(?:\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}|\bAIza[A-Za-z0-9_-]{30,}|\bxox[baprs]-[A-Za-z0-9-]{20,}|\bAKIA[A-Z0-9]{16})/g;
const privateKey=/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/g;
const assignment=/(?:["']?)([A-Za-z_][A-Za-z0-9_-]*)(?:["']?)\s*[:=]\s*(["'])([^"'\r\n]{12,})\2/g;
const personalWindowsPath=/\b[A-Z]:[\\/]+Users[\\/]+([^\\/\s"'<>`]+)/gi;
const genericUsers=new Set(['user','username','you','test','test-user','testuser','example','public','default','runneradmin','runner']);

function git(root,args,options={}){
 try{return execFileSync('git',['-C',root,...args],{windowsHide:true,maxBuffer:20*1024*1024,stdio:['ignore','pipe','pipe'],...options});}
 catch{throw new Error('Git operation failed; ensure this is an initialized repository with the requested revision.');}
}
function issue(file,code,line){return {file,code,...(line?{line}:{})};}
function lineAt(text,index){return text.slice(0,index).split('\n').length;}
export function scanPublicFile(file,bytes,{mode='100644',knownSecrets=[]}={}){
 const found=[];
 if(typeof file!=='string'||!file||file.includes('\\')||path.posix.isAbsolute(file)||file.split('/').some(part=>!part||part==='.'||part==='..'))return [issue('[invalid path]','UNSAFE_TRACKED_PATH')];
 if(!['100644','100755'].includes(mode))found.push(issue(file,'UNSUPPORTED_GIT_ENTRY_TYPE'));
 if(file.split('/').some(part=>privateParts.has(part.toLowerCase()))||credentialName.test(path.posix.basename(file)))found.push(issue(file,'PRIVATE_FILE_TRACKED'));
 if(binaryExtension.test(file))found.push(issue(file,'BINARY_OR_GENERATED_FILE_TRACKED'));
 if(bytes.byteLength>MAX_SOURCE_BYTES)return [...found,issue(file,'SOURCE_FILE_TOO_LARGE')];
 let text;
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return [...found,issue(file,'NON_UTF8_CONTENT')];}
 if(text.includes('\0'))found.push(issue(file,'BINARY_CONTENT'));
 for(const pattern of [providerToken,privateKey]){
  pattern.lastIndex=0;
  for(const match of text.matchAll(pattern))if(!placeholder(match[0]))found.push(issue(file,pattern===privateKey?'PRIVATE_KEY':'PROVIDER_CREDENTIAL',lineAt(text,match.index)));
 }
 assignment.lastIndex=0;
 for(const match of text.matchAll(assignment)){
  const value=match[3];
  if(credentialField.test(match[1])&&!placeholder(value)&&/^[A-Za-z0-9_+./=-]{12,}$/.test(value)&&!value.includes('${'))found.push(issue(file,'LITERAL_CREDENTIAL_ASSIGNMENT',lineAt(text,match.index)));
 }
 personalWindowsPath.lastIndex=0;
 for(const match of text.matchAll(personalWindowsPath))if(!genericUsers.has(match[1].toLowerCase()))found.push(issue(file,'PERSONAL_WINDOWS_PATH',lineAt(text,match.index)));
 for(const secret of knownSecrets){
  if(typeof secret!=='string'||secret.length<8)continue;
  const index=text.indexOf(secret);
  if(index!==-1)found.push(issue(file,'LOCAL_CREDENTIAL_MATCH',lineAt(text,index)));
 }
 return [...new Map(found.map(item=>[JSON.stringify(item),item])).values()];
}

/** Values stay in memory. No local file or credential value enters the report. */
export async function loadLocalCredentialValues(root){
 const secrets=new Set(),keyFiles=new Set();
 const collect=value=>{
  if(!value||typeof value!=='object')return;
  for(const [key,item] of Object.entries(value)){
   if(credentialField.test(key)&&typeof item==='string'&&item.length>=8&&!placeholder(item))secrets.add(item);
   if(key==='apiKeyFile'&&typeof item==='string'&&path.isAbsolute(item))keyFiles.add(item);
   if(item&&typeof item==='object')collect(item);
  }
 };
 for(const name of ['config.json','credentials.cloudflare.json','knowledge-services.json']){
  const filename=path.join(root,'data',name);
  try{
   const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>MAX_SOURCE_BYTES)throw Error('Unexpected private configuration type.');
   collect(JSON.parse(await readFile(filename,'utf8')));
  }catch(error){if(error.code!=='ENOENT')throw Error('Cannot inspect local credential configuration; no contents were printed.');}
 }
 for(const filename of keyFiles){
  try{
   const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>65536)throw Error('Unexpected credential-file type.');
   const value=(await readFile(filename,'utf8')).trim();if(value.length>=8)secrets.add(value);
  }catch{throw Error('Cannot inspect a configured local API-key file; no contents were printed.');}
 }
 return [...secrets];
}

function parseEntries(output,staged){
 return output.toString('utf8').split('\0').filter(Boolean).map(row=>{
  const tab=row.indexOf('\t');if(tab<0)throw Error('Invalid Git index/tree entry.');
  const [mode,middle,last]=row.slice(0,tab).split(' '),file=row.slice(tab+1);
  if(staged&&last!=='0')throw Error('Resolve merge conflicts before publishing.');
  return {file,mode,oid:staged?middle:last};
 });
}
export async function checkPublicSource({root=process.cwd(),ref=null,history=false,localCredentials=true}={}){
 root=path.resolve(root);
 if(ref&&(!/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(ref)||ref.startsWith('-')))throw Error('Unsupported Git revision.');
 if(ref&&history)throw Error('Choose a revision or history, not both.');
 const knownSecrets=localCredentials?await loadLocalCredentialValues(root):[];
 const snapshots=history?git(root,['rev-list','--all']).toString('utf8').trim().split(/\r?\n/).filter(Boolean):[ref];
 if(history&&!snapshots.length)throw Error('There is no committed history to check.');
 const seen=new Set(),findings=[];
 let files=0;
 for(const snapshot of snapshots){
  const entries=parseEntries(snapshot?git(root,['ls-tree','-rz',snapshot]):git(root,['ls-files','--stage','-z']),!snapshot);
  for(const entry of entries){
   const identity=entry.mode+'\0'+entry.oid+'\0'+entry.file;if(seen.has(identity))continue;seen.add(identity);files++;
   if(!/^[a-f0-9]{40,64}$/.test(entry.oid))throw Error('Invalid Git object identifier.');
   if(!['100644','100755'].includes(entry.mode)){findings.push(issue(entry.file,'UNSUPPORTED_GIT_ENTRY_TYPE'));continue;}
   const size=Number(git(root,['cat-file','-s',entry.oid]).toString('utf8').trim());
   if(!Number.isSafeInteger(size)||size<0)throw Error('Invalid Git object size.');
   if(size>MAX_SOURCE_BYTES){findings.push(issue(entry.file,'SOURCE_FILE_TOO_LARGE'));continue;}
   const bytes=git(root,['cat-file','blob',entry.oid]);
   const issues=scanPublicFile(entry.file,bytes,{mode:entry.mode,knownSecrets});
   findings.push(...issues.map(item=>({...item,...(history?{commit:snapshot}:{})})));
  }
 }
 if(!files)throw Error('No tracked source files were found; nothing was verified.');
 return {ok:findings.length===0,scope:history?'history':ref||'staged',snapshots:snapshots.length,files,localCredentialComparison:localCredentials,findings};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const args=process.argv.slice(2);let ref=null,history=false;
  for(let i=0;i<args.length;i++){if(args[i]==='--history')history=true;else if(args[i]==='--ref'&&args[i+1])ref=args[++i];else throw Error('Usage: node tools/check-public-source.mjs [--ref HEAD | --history]');}
  const result=await checkPublicSource({ref,history});console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1;
 }catch(error){console.error(JSON.stringify({ok:false,error:error.message}));process.exitCode=1;}
}
