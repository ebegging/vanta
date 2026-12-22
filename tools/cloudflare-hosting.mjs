import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {lstat, readFile, writeFile, readdir, mkdir, realpath, rename} from 'node:fs/promises';
import path from 'node:path';
import {isIP} from 'node:net';

// Official npm registry metadata checked 2026-11-07. Installing is a separate,
// explicitly authorized operation; deployment never invokes a project script.
export const WRANGLER_VERSION = '4.158.0';
export const WRANGLER_INTEGRITY = 'sha512-qZdTxIOU8smBVTHzTJVwHiPZB2lJ9+Js79fqKK05l+AbU5hXLWLUHO6oO1vni5G4hjYQTSBAHoGHtSocWPG0FA==';
const API = 'https://api.cloudflare.com/client/v4';
const MAX_FILES = 20000, MAX_FILE = 25 * 1024 * 1024, MAX_TOTAL = 500 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const needs = (status, message, extra = {}) => ({success:false, recoverable:true, status, message, ...extra});
const clean = (text, token) => String(text || '').split(token || '\0NO_TOKEN\0').join('[REDACTED]').replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').slice(-6000);
function failure(message, extra = {}) { return Object.assign(new Error(message), extra); }
function validName(value) { if(typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) throw failure('Choose a Cloudflare Pages project name using lowercase letters, digits and hyphens.'); return value; }
function validBranch(value) { if(typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value) || value.split('/').includes('..')) throw failure('Choose a literal branch name without traversal or command syntax.'); return value; }
function validHostname(value) { const name=String(value||'').trim().toLowerCase(); if(name.length>253 || !name.includes('.') || !name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw failure('Enter a hostname such as www.example.com, without a URL path, port or wildcard.'); return name; }
function validZoneId(value) {if(!/^[a-f0-9]{32}$/i.test(String(value||'')))throw failure('Use the zoneId returned by the Cloudflare zone tool.');return value;}
function publicZone(value) {return {zoneId:value.id,hostname:value.name,status:value.status,active:value.status==='active',type:value.type,paused:value.paused===true,nameservers:value.name_servers||[],originalNameservers:value.original_name_servers||[],accountId:value.account?.id||null};}
function publicRecord(value) {return {id:value.id,type:value.type,name:value.name,content:value.content,ttl:value.ttl,proxied:value.proxied===true,...(value.priority!==undefined?{priority:value.priority}:{})};}
function inside(root, target) { const relative=path.relative(root,target); return relative==='' || (!relative.startsWith('..'+path.sep) && relative!=='..' && !path.isAbsolute(relative)); }
function minimalEnv(extra={}) { const allowed=new Set(['path','pathext','systemroot','windir','comspec','temp','tmp','userprofile','appdata','localappdata','programfiles','programfiles(x86)','home','lang','lc_all']); return {...Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.has(key.toLowerCase()))), CI:'1', WRANGLER_SEND_METRICS:'false', NO_COLOR:'1', ...extra}; }
async function runNative(executable, args, {cwd,env,signal,timeoutMs=120000}={}) {
  signal?.throwIfAborted();
  return await new Promise((resolve,reject)=>{
    const child=spawn(executable,args,{cwd,env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
    let stdout='',stderr='',timedOut=false,aborted=false,settled=false;
    const stop=()=>{if(!child.pid)return; if(process.platform==='win32'){const killer=spawn('taskkill.exe',['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',shell:false});killer.on('error',()=>{try{child.kill();}catch{}});} else {try{process.kill(-child.pid,'SIGKILL');}catch{try{child.kill();}catch{}}}};
    const abort=()=>{aborted=true;stop();};
    const timer=setTimeout(()=>{timedOut=true;stop();},timeoutMs);
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
    child.on('error',error=>finish(error));child.stdout.on('data',data=>stdout=(stdout+data).slice(-100000));child.stderr.on('data',data=>stderr=(stderr+data).slice(-100000));
    child.on('close',exitCode=>finish(null,{exitCode,stdout,stderr,timedOut,aborted}));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  });
}

function credentials(token,accountId,accountRequired=true) {
  if(typeof token!=='string' || !token.trim())return needs('needs_setup','Connect a Cloudflare API token in Settings. The OpenAI API key cannot authorize Cloudflare hosting.');
  if(token.length>4096 || /\s/.test(token))throw failure('The Cloudflare API token has invalid whitespace or length.');
  if(accountRequired && !/^[a-f0-9]{32}$/i.test(String(accountId||'')))return needs('needs_setup','Save the 32-character Cloudflare account ID in Settings.');
  return null;
}
function publicProject(project) { return {name:project.name,id:project.id,subdomain:project.subdomain,productionBranch:project.production_branch,domains:project.domains||[],createdAt:project.created_on,canonicalDeploymentId:project.canonical_deployment?.id||null}; }
function deploymentResult(value,projectName) {
  const stage=value.latest_stage||{},state=stage.status||'pending';
  const common={projectName,deploymentId:value.id,environment:value.environment||null,createdAt:value.created_on||null,stage:{name:stage.name||null,status:state},commitMessage:value.deployment_trigger?.metadata?.commit_message||null};
  if(['failure','failed','canceled','cancelled'].includes(state))throw failure('Cloudflare reports that deployment '+value.id+' '+state+'.',{code:'CLOUDFLARE_DEPLOYMENT_FAILED',commandResult:{success:false,status:'failed',...common}});
  if(stage.name==='deploy' && state==='success'){
    let url;try{url=new URL(value.url);}catch{throw failure('Cloudflare marked the deployment successful but supplied no valid deployment URL.');}
    if(url.protocol!=='https:'||url.username||url.password||!url.hostname.endsWith('.pages.dev'))throw failure('Cloudflare supplied an unexpected Pages deployment URL; success is not verified.');
    return {success:true,status:'deployed',verified:true,permanentHosting:true,temporary:false,url:url.href,...common};
  }
  return needs('pending','Cloudflare has not confirmed successful deployment yet. Query this deployment again; do not repeat the upload.',{...common,uncertain:false,verified:false});
}

export function createCloudflareHosting({home,nodeBinary=process.execPath,npmCli,fetchImpl=globalThis.fetch,runCommand=runNative}={}) {
  if(!home||!path.isAbsolute(home))throw failure('Cloudflare hosting requires an absolute Vanta home.');
  const toolRoot=path.join(home,'.vanta-runtime','cloudflare-tools','wrangler-'+WRANGLER_VERSION),cli=path.join(toolRoot,'node_modules','wrangler','bin','wrangler.js');
  const jobsRoot=path.join(home,'data','cloudflare-hosting','jobs'),stageRoot=path.join(home,'.vanta-runtime','cloudflare-hosting','staging');
  let setupPromise=null;const queues=new Map(),activationQueues=new Map();
  async function api(endpoint,{token,method='GET',body,signal,allow404=false,includeMeta=false}={}) {
    const stop=signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
    let response;try{response=await fetchImpl(API+endpoint,{method,headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:stop,redirect:'error'});}catch(error){throw failure('Cloudflare API request failed: '+clean(error.message,token),{code:signal?.aborted?'ABORT_ERR':'CLOUDFLARE_NETWORK_ERROR'});}
    const raw=await response.text();if(raw.length>2_000_000)throw failure('Cloudflare API response exceeded the limit.');
    let payload;try{payload=JSON.parse(raw);}catch{throw failure('Cloudflare API returned invalid JSON (HTTP '+response.status+').');}
    if(allow404&&response.status===404)return null;
    const apiErrors=(Array.isArray(payload.errors)?payload.errors:[]).slice(0,20).map(error=>({code:error.code??null,message:clean(error.message,token)}));
    if(!response.ok||payload.success===false)throw failure('Cloudflare API HTTP '+response.status+': '+clean(apiErrors.map(error=>`${error.code||''} ${error.message||''}`).join('; ')||response.statusText,token),{code:response.status===401||response.status===403?'CLOUDFLARE_AUTH_REQUIRED':'CLOUDFLARE_API_ERROR',httpStatus:response.status,apiErrors});
    return includeMeta?{result:payload.result,resultInfo:payload.result_info||null,httpStatus:response.status}:payload.result;
  }
  const endpoint=(accountId,name='')=>'/accounts/'+accountId+'/pages/projects'+(name?'/'+validName(name):'');
  function permissionResult(error,{capability,requiredPermission,hostname,zoneId,accountId}={}) {
    if(![401,403].includes(error.httpStatus))throw error;
    return needs(error.httpStatus===403?'needs_permission':'needs_setup','Cloudflare refused '+capability+' access (HTTP '+error.httpStatus+'). '+(error.httpStatus===403?'Grant '+requiredPermission+' for the intended '+(hostname||zoneId||accountId||'account')+' scope, then retry after updating the saved token. The accepted Pages/zone connection does not establish this separate permission.':'Verify the saved Cloudflare token and account connection.'),{capability,code:error.httpStatus===403?'CLOUDFLARE_PERMISSION_REQUIRED':'CLOUDFLARE_AUTH_REQUIRED',httpStatus:error.httpStatus,apiErrors:error.apiErrors||[],error:clean(error.message),requiredPermission,...(hostname?{hostname}:{}),...(zoneId?{zoneId}:{}),...(accountId?{accountId}:{})});
  }
  async function pagesList(route,{token,signal,maxPages=20}={}) {
    const items=[],pages=[],perPage=10;let more=false;
    for(let page=1;page<=maxPages;page++){
      const response=await api(route+(route.includes('?')?'&':'?')+'page='+page+'&per_page='+perPage,{token,signal,includeMeta:true}),list=response.result,info=response.resultInfo;
      if(!Array.isArray(list))throw failure('Cloudflare returned an invalid Pages list; no partial inventory was assumed.');
      if(info?.page!==undefined&&Number(info.page)!==page)throw failure('Cloudflare returned an unexpected Pages list page; no repeated inventory was accepted.');
      items.push(...list);pages.push({page,resultInfo:info,count:list.length});
      const totalPages=info?.total_pages==null?NaN:Number(info.total_pages),totalCount=info?.total_count==null?NaN:Number(info.total_count),actualSize=Number(info?.per_page)||perPage;
      more=Number.isInteger(totalPages)&&totalPages>=0?page<totalPages:Number.isInteger(totalCount)&&totalCount>=0?items.length<totalCount:list.length>=actualSize;
      if(!more)break;
      if(!list.length)throw failure('Cloudflare pagination reports more Pages results but returned an empty page.');
    }
    return {items,pagination:{perPage,pagesRead:pages.length,resultInfo:pages.at(-1)?.resultInfo||null,pages},truncated:more};
  }
  async function runtime(signal) {
    try{
      const folder=await lstat(toolRoot),entry=await lstat(cli);if(folder.isSymbolicLink()||entry.isSymbolicLink()||!entry.isFile()||!inside(await realpath(toolRoot),await realpath(cli)))throw failure('The managed Wrangler path is not a regular contained file.');
      const pkg=JSON.parse(await readFile(path.join(toolRoot,'node_modules','wrangler','package.json'),'utf8'));if(pkg.name!=='wrangler'||pkg.version!==WRANGLER_VERSION)return {ready:false,installRequired:true,pinnedVersion:WRANGLER_VERSION,reason:'The managed Wrangler version does not match the pinned release.'};
      const lock=JSON.parse(await readFile(path.join(toolRoot,'package-lock.json'),'utf8'));if(lock.packages?.['node_modules/wrangler']?.integrity!==WRANGLER_INTEGRITY)return {ready:false,installRequired:true,pinnedVersion:WRANGLER_VERSION,reason:'The managed Wrangler lockfile does not match the verified npm release integrity.'};
      const result=await runCommand(nodeBinary,[cli,'--version'],{cwd:toolRoot,env:minimalEnv(),signal,timeoutMs:15000});
      if(result.exitCode!==0||!new RegExp('(?:^|\\s)'+WRANGLER_VERSION.replaceAll('.','\\.')+'(?:\\s|$)').test(result.stdout||''))return {ready:false,installRequired:true,pinnedVersion:WRANGLER_VERSION,reason:'The managed Wrangler executable did not pass its version check.'};
      return {ready:true,installRequired:false,version:WRANGLER_VERSION,pinnedVersion:WRANGLER_VERSION};
    }catch(error){if(error.code==='ENOENT')return {ready:false,installRequired:true,pinnedVersion:WRANGLER_VERSION,reason:'The official Wrangler deployment tool is not installed yet.'};throw error;}
  }
  async function ensureRuntime({installAllowed=false,signal}={}) {
    const current=await runtime(signal);if(current.ready)return current;
    if(!installAllowed)return needs('needs_setup','Cloudflare deployment needs official Wrangler '+WRANGLER_VERSION+'. Enable Run to allow its managed installation.',{runtime:current});
    if(!npmCli)return needs('needs_setup','The bundled npm CLI is unavailable for installing the Cloudflare deployment tool.');
    if(!setupPromise)setupPromise=(async()=>{
      await mkdir(toolRoot,{recursive:true});
      const result=await runCommand(nodeBinary,[npmCli,'install','--prefix',toolRoot,'--registry=https://registry.npmjs.org','--no-audit','--no-fund','--save-exact','wrangler@'+WRANGLER_VERSION],{cwd:toolRoot,env:minimalEnv(),signal,timeoutMs:300000});
      if(result.exitCode!==0||result.timedOut||result.aborted)throw failure('Official Wrangler installation failed: '+clean(result.stderr||result.stdout),{code:'CLOUDFLARE_RUNTIME_INSTALL_FAILED'});
      const after=await runtime(signal);if(!after.ready)throw failure('Wrangler installation completed but its executable version check failed.');return after;
    })().finally(()=>{setupPromise=null;});return await setupPromise;
  }
  async function saveJob(job) {await mkdir(jobsRoot,{recursive:true});const file=path.join(jobsRoot,job.jobId+'.json'),temporary=file+'.'+randomUUID()+'.tmp';await writeFile(temporary,JSON.stringify({...job,updatedAt:new Date().toISOString()},null,2),{mode:0o600});await rename(temporary,file);}
  async function getJob(jobId) {if(!/^[a-f0-9-]{36}$/i.test(String(jobId||'')))throw failure('Use the jobId returned by the deployment tool.');return JSON.parse(await readFile(path.join(jobsRoot,jobId+'.json'),'utf8'));}
  async function currentPending(key) {const names=await readdir(jobsRoot).catch(error=>{if(error.code==='ENOENT')return [];throw error;});for(const name of names.filter(name=>/^[a-f0-9-]{36}\.json$/i.test(name)).slice(-1000).reverse()){const job=JSON.parse(await readFile(path.join(jobsRoot,name),'utf8'));if(job.key===key&&['uploading','pending','uncertain'].includes(job.status))return job;}return null;}
  async function reconcile(job,{token,accountId,signal}) {
    if(job.accountId!==accountId)throw failure('The deployment job belongs to a different Cloudflare account.');
    let value,search;
    if(job.deploymentId)value=await api(endpoint(accountId,job.projectName)+'/deployments/'+encodeURIComponent(job.deploymentId),{token,signal});
    else {
      search=await pagesList(endpoint(accountId,job.projectName)+'/deployments',{token,signal});
      const matching=search.items.filter(item=>item.deployment_trigger?.metadata?.commit_message===job.commitMessage);
      if(matching.length>1)throw failure('More than one deployment has this job marker. No deployment or upload was assumed.');
      if(matching[0]){const selected=matching[0];if(typeof selected.id!=='string'||!/^[a-z0-9-]{1,100}$/i.test(selected.id))throw failure('Cloudflare returned an invalid deployment identity.');value=await api(endpoint(accountId,job.projectName)+'/deployments/'+encodeURIComponent(selected.id),{token,signal});if(value.id!==selected.id||value.deployment_trigger?.metadata?.commit_message!==job.commitMessage)throw failure('Cloudflare deployment identity or upload marker changed during verification.');}
    }
    if(!value){job.status='uncertain';await saveJob(job);return needs('pending','The upload was attempted, but '+(search?.truncated?'the bounded deployment search is incomplete and did not find its marker.':'Cloudflare has not exposed a matching deployment.')+' Query this job again; no upload was replayed.',{jobId:job.jobId,projectName:job.projectName,uncertain:true,verified:false,...(search?{truncated:search.truncated,pagination:search.pagination}:{}),commandExitCode:job.commandExitCode??null,commandDiagnostic:job.commandDiagnostic||null});}
    try{const result=deploymentResult(value,job.projectName);job.deploymentId=value.id;job.status=result.success?'deployed':'pending';await saveJob(job);return {...result,jobId:job.jobId};}
    catch(error){job.deploymentId=value.id;job.status='failed';await saveJob(job);error.commandResult={...error.commandResult,jobId:job.jobId};throw error;}
  }
  async function preflight({projectRoot,directory}={}) {
    if(!projectRoot||!path.isAbsolute(projectRoot))return needs('needs_input','Select an existing project folder before preparing Cloudflare hosting.');
    const root=path.resolve(projectRoot);let rootInfo;try{rootInfo=await lstat(root);}catch(error){if(error.code==='ENOENT')return needs('needs_input','The selected project folder does not exist.');throw error;}
    if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())return needs('needs_input','The selected project must be a regular directory, not a symlink.');
    if((await lstat(path.join(root,'functions')).catch(()=>null))?.isDirectory()||(await lstat(path.join(root,'_worker.js')).catch(()=>null)))return needs('needs_setup','This project contains Pages Functions or a Worker entry. This hosting tool supports built static assets; configure a Worker/SSR deployment instead of omitting its backend.',{unsupportedRuntime:true});
    let selected=directory;
    if(selected===undefined||selected===''){
      const candidates=[];for(const folder of ['dist','build','out','public','.'])if((await lstat(path.join(root,folder,'index.html')).catch(()=>null))?.isFile())candidates.push(folder);
      if(candidates.length!==1)return needs('needs_input',candidates.length?'Several static output folders contain index.html. Choose the intended directory.':'No built static output containing index.html was found. Build the website, then choose dist, build, out, public, or its actual output folder.',{directories:candidates});selected=candidates[0];
    }
    if(typeof selected!=='string'||path.isAbsolute(selected)||selected.includes('\\')||selected.split('/').some(part=>part==='..'||part===''||part.startsWith('.')&&part!=='.'))return needs('needs_input','Use a project-relative static directory without traversal, such as dist.');
    const base=path.resolve(root,selected);if(!inside(root,base))return needs('needs_input','The static output must stay inside the selected project.');
    for(let cursor=base;inside(root,cursor);cursor=path.dirname(cursor)){const info=await lstat(cursor).catch(()=>null);if(!info?.isDirectory()||info.isSymbolicLink())return needs('needs_input','The static output must contain only regular directories, without symlinks.');if(cursor===root)break;}
    if(!(await lstat(path.join(base,'index.html')).catch(()=>null))?.isFile())return needs('needs_input','The selected output directory has no index.html.',{directory:selected});
    const manifest=[],excluded=[];let totalBytes=0,problem=null;
    const rootMetadata=new Set(['package.json','package-lock.json','pnpm-lock.yaml','yarn.lock','vanta.project.json','readme.md','license','license.md','license.txt','.gitignore','.gitattributes','.editorconfig']);
    const rootFolders=new Set(['node_modules','.git','test','tests','scripts']);
    const extensions=new Set(['.html','.htm','.css','.js','.mjs','.json','.svg','.png','.jpg','.jpeg','.webp','.gif','.ico','.avif','.woff','.woff2','.ttf','.otf','.eot','.wasm','.txt','.xml','.webmanifest','.pdf','.mp3','.mp4','.webm','.ogg','.wav','.map']);
    async function walk(relative='') {
      const entries=(await readdir(path.join(base,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));
      for(const entry of entries){if(problem)return;const name=relative?relative+'/'+entry.name:entry.name,lower=entry.name.toLowerCase();
        const info=await lstat(path.join(base,name));if(info.isSymbolicLink()){problem='Static output contains a symlink: '+name;return;}
        if(/^\.env(?:\.|$)|^\.dev\.vars(?:\.|$)|credentials?|secrets?|private[-_.]?key|^\.npmrc$|^\.netrc$|^\.ssh$/i.test(lower)||/\.(pem|key|p12|pfx|sqlite|db)$/i.test(lower)){problem='Static output contains a credential/private data filename: '+name+'. Select a clean public build folder.';return;}
        if(base===root&&relative===''&&(rootMetadata.has(lower)||rootFolders.has(lower))){excluded.push({path:name,reason:'Project metadata/development files are not public assets.'});continue;}
        if(lower==='_worker.js'||lower==='functions'){problem='Static output contains server code: '+name+'. Use a Worker/SSR deployment; it was not omitted.';return;}
        if(info.isDirectory()){if(lower.startsWith('.')&&lower!=='.well-known'){problem='Static output contains an unexpected hidden folder: '+name;return;}await walk(name);continue;}
        if(!info.isFile()){problem='Static output contains a non-regular file: '+name;return;}
        if((lower.startsWith('.')&&!name.startsWith('.well-known/'))||(!extensions.has(path.extname(lower))&&!['_headers','_redirects'].includes(lower))){problem='Static output contains an unsupported public asset: '+name+'. Choose the built public output.';return;}
        if(info.size>MAX_FILE){problem='Cloudflare Pages assets must be at most 25 MiB: '+name;return;}totalBytes+=info.size;
        if(manifest.length>=MAX_FILES||totalBytes>MAX_TOTAL){problem='Static output exceeds the bounded deployment size (20,000 files or 500 MiB total).';return;}
        const bytes=await readFile(path.join(base,name));if(bytes.length!==info.size){problem='Static output changed during inspection: '+name;return;}manifest.push({path:name,bytes:bytes.length,sha256:hash(bytes)});
      }
    }
    await walk();if(problem)return needs('needs_input',problem,{directory:selected});
    return {success:true,status:'ready',projectRoot:root,directory:selected,staticRoot:base,fileCount:manifest.length,totalBytes,manifest,manifestHash:hash(JSON.stringify(manifest)),excluded,backendIncluded:false,message:'Validated static assets only. No local server, credentials or project scripts are deployed.'};
  }
  async function deployOperation(options) {
    const {projectRoot,projectName,token,accountId,signal,allowCreate=false,installAllowed=false}=options;validName(projectName);const missing=credentials(token,accountId);if(missing)return missing;
    const inspected=await preflight(options);if(!inspected.success)return inspected;
    const branch=options.branch===undefined?undefined:validBranch(options.branch);
    const key=hash(JSON.stringify({accountId,projectName,root:path.resolve(projectRoot),manifest:inspected.manifestHash,branch:branch||null}));
    const pending=await currentPending(key);if(pending)return await reconcile(pending,{token,accountId,signal});
    const tool=await ensureRuntime({installAllowed,signal});if(!tool.ready)return tool;
    let project=await api(endpoint(accountId,projectName),{token,signal,allow404:true});
    if(!project){if(!allowCreate)return needs('needs_input','This Cloudflare Pages project does not exist. Explicitly allow creating project '+projectName+' or choose an existing project.',{projectName});project=await api(endpoint(accountId),{token,signal,method:'POST',body:{name:projectName,production_branch:branch||'main'}});}
    const actualBranch=validBranch(branch||project.production_branch||'main'),jobId=randomUUID(),stage=path.join(stageRoot,jobId),assets=path.join(stage,'public');await mkdir(assets,{recursive:true});
    for(const item of inspected.manifest){const source=path.join(inspected.staticRoot,item.path),info=await lstat(source);if(!info.isFile()||info.isSymbolicLink())throw failure('A public asset changed type after validation: '+item.path);if(!inside(await realpath(inspected.staticRoot),await realpath(source)))throw failure('A public asset escaped its validated output directory: '+item.path);const bytes=await readFile(source);if(hash(bytes)!==item.sha256)throw failure('A public asset changed after validation: '+item.path+'. Inspect again before publishing.');const destination=path.join(assets,item.path);await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,bytes,{flag:'wx'});}
    const config=path.join(stage,'wrangler.json');await writeFile(config,JSON.stringify({name:projectName,pages_build_output_dir:'./public'},null,2),{flag:'wx'});
    const commitMessage='Vanta deployment '+jobId,job={schema:1,jobId,key,accountId,projectName,branch:actualBranch,manifestHash:inspected.manifestHash,fileCount:inspected.fileCount,totalBytes:inspected.totalBytes,commitMessage,status:'uploading',createdAt:new Date().toISOString()};await saveJob(job);
    let command;
    try{command=await runCommand(nodeBinary,[cli,'pages','deploy',assets,'--project-name',projectName,'--branch',actualBranch,'--commit-message',commitMessage,'--commit-dirty=true','--config',config],{cwd:stage,env:minimalEnv({CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:accountId}),signal,timeoutMs:180000});}
    catch(error){job.status='uncertain';job.commandDiagnostic=clean(error.message,token);await saveJob(job);throw failure('The deployment command could not be confirmed: '+job.commandDiagnostic,{code:'CLOUDFLARE_DEPLOYMENT_UNCERTAIN',commandResult:{success:false,status:'pending',uncertain:true,jobId,projectName,message:'Query this job before another upload.'}});}
    job.commandExitCode=command.exitCode??null;job.commandDiagnostic=clean(command.stderr||command.stdout,token);job.status=command.exitCode===0&&!command.timedOut&&!command.aborted?'pending':'uncertain';await saveJob(job);
    // Cancellation can occur after the server accepted an upload. Preserve the
    // transaction marker, never replay it, and reconcile via an explicit read.
    if(command.aborted||signal?.aborted)throw failure('Cloudflare upload stopped; its remote outcome is unverified. Query the saved job before another upload.',{name:'AbortError',commandResult:{success:false,status:'pending',jobId,projectName,uncertain:true}});
    let verified;try{verified=await reconcile(job,{token,accountId,signal});}catch(error){error.commandResult={...error.commandResult,jobId,projectName,uncertain:job.status!=='failed'};throw error;}
    if(!verified.success&&command.exitCode!==0&&!command.timedOut)throw failure('Wrangler exited '+command.exitCode+': '+job.commandDiagnostic,{code:'CLOUDFLARE_COMMAND_FAILED',commandResult:{...verified,commandExitCode:command.exitCode}});
    return {...verified,fileCount:inspected.fileCount,totalBytes:inspected.totalBytes,excluded:inspected.excluded};
  }
  async function verifyStatus({token,accountId,hostname,signal}={}) {
    const tool=await runtime(signal),missing=credentials(token,accountId);if(missing)return {...missing,runtime:tool,configured:false};
    const name=hostname===undefined?null:validHostname(hostname),permissionErrors={};let pagesAccessible=false,zonesAccessible=false,dnsRecordsAccessible=null,zones=[];
    for(const [capability,route,requiredPermission] of [['pages',endpoint(accountId)+'?page=1&per_page=10','Account → Cloudflare Pages → Read or Edit'],['zones','/zones?account.id='+accountId+'&page=1&per_page=5'+(name?'&name='+encodeURIComponent(name):''),'Zone → Zone → Read or Edit']]){
      try{const value=await api(route,{token,signal});if(!Array.isArray(value))throw failure('Cloudflare returned an invalid '+capability+' capability inventory.');if(capability==='pages')pagesAccessible=true;else{zonesAccessible=true;zones=value;}}
      catch(error){const result=permissionResult(error,{capability,requiredPermission,hostname:name,accountId});permissionErrors[capability]=result;}
    }
    if(!pagesAccessible&&!zonesAccessible)throw failure('Cloudflare denied both Pages and zone access for this account. Check the API token permissions and account scope.',{code:'CLOUDFLARE_AUTH_REQUIRED',httpStatus:Object.values(permissionErrors).every(error=>error.httpStatus===401)?401:403,permissionErrors,capabilityErrors:permissionErrors});
    const probes=[];
    for(const zone of zones.filter(zone=>/^[a-f0-9]{32}$/i.test(zone?.id||'')&&(!zone.account?.id||zone.account.id===accountId)&&(!name||zone.name===name)).slice(0,3)){
      const scope={zoneId:zone.id,...(zone.name?{hostname:zone.name}:{})};
      try{const records=await api('/zones/'+zone.id+'/dns_records?page=1&per_page=1',{token,signal});if(!Array.isArray(records))throw failure('Cloudflare returned an invalid DNS record capability inventory.');probes.push({...scope,accessible:true});dnsRecordsAccessible=true;break;}
      catch(error){const result=permissionResult(error,{capability:'dnsRecords',requiredPermission:'Zone → DNS → Read or Edit',...scope,accountId});probes.push({...scope,accessible:false,error:result});permissionErrors.dnsRecords=result;dnsRecordsAccessible=false;}
    }
    if(dnsRecordsAccessible===true)delete permissionErrors.dnsRecords;
    const scope=probes.find(probe=>probe.accessible)||probes[0],dnsRecordsScope={probed:probes.length>0,...(scope?{zoneId:scope.zoneId,...(scope.hostname?{hostname:scope.hostname}:{})}:name?{hostname:name}:{}),probes,reason:probes.length?'DNS record access was checked only for these zone scopes; other zones and write permissions are unverified.':name?'No matching readable zone was available, so DNS record permission is unknown.':'No readable zone was available, so DNS record permission is unknown.'};
    return {success:true,status:Object.keys(permissionErrors).length?'partial':'ready',accepted:true,configured:true,accountId,pagesAccessible,zonesAccessible,dnsRecordsAccessible,permissions:{pages:pagesAccessible,zones:zonesAccessible,dnsRecords:dnsRecordsAccessible},permissionErrors,capabilityErrors:permissionErrors,dnsRecordsScope,runtime:tool,message:'Cloudflare accepted this token for '+[pagesAccessible?'Pages inspection':null,zonesAccessible?'zone listing':null,dnsRecordsAccessible===true?'DNS record inspection in the probed scope':null].filter(Boolean).join(', ')+'. '+(dnsRecordsAccessible===false?'DNS record access was denied; grant Zone → DNS → Read or Edit for the intended zone. ':dnsRecordsAccessible===null?'DNS record access remains unverified. ':'')+'Write permission is checked by the actual requested operation.'};
  }
  async function zoneOperation({token,accountId,hostname,create=false,signal}={}) {
    const name=validHostname(hostname),missing=credentials(token,accountId);if(missing)return missing;
    const list=await api('/zones?name='+encodeURIComponent(name)+'&account.id='+accountId+'&per_page=50',{token,signal});
    const matching=(list||[]).filter(item=>item.name===name&&(!item.account?.id||item.account.id===accountId));if(matching.length>1)throw failure('Cloudflare returned more than one matching zone. No zone was created or chosen.');
    let value=matching[0],created=false;
    if(!value){if(!create)return needs('needs_input','No matching zone is visible to this token in the selected account. The domain may be outside the token’s zone scope, in a different account, or not added yet. Confirm the account ID and token resource scope before requesting another zone.',{hostname:name,accountId,reason:'zone_not_visible',existenceVerified:false});value=await api('/zones',{token,signal,method:'POST',body:{account:{id:accountId},name,type:'full'}});created=true;}
    const zone=publicZone(value);if(zone.hostname!==name||zone.accountId&&zone.accountId!==accountId)throw failure('Cloudflare returned an unexpected zone identity.');
    return {success:true,status:zone.active?'active':'pending',...zone,created,nameserversChanged:false,dnsRecordsVerified:false,message:zone.active?'Cloudflare reports this DNS zone active. Website deployment and individual DNS records still need verification.':'The Cloudflare zone exists but DNS takeover is not verified. Preserve required DNS records, change nameservers at the registrar to the assigned values, then check activation. Creating a zone does not prove DNS records were imported.'};
  }
  async function dnsRecords({token,zoneId,hostname,signal}={}) {
    validZoneId(zoneId);const missing=credentials(token,null,false);if(missing)return missing;
    const name=hostname===undefined?null:String(hostname).trim().toLowerCase();let zone;
    try{zone=await api('/zones/'+zoneId,{token,signal});}catch(error){return permissionResult(error,{capability:'zones',requiredPermission:'Zone → Zone → Read or Edit',hostname:name,zoneId});}
    if(name&&name!==zone.name&&!name.endsWith('.'+zone.name))throw failure('The requested DNS name is outside this zone.');
    let records=[],page=1;
    for(;page<=10;page++){let list;try{list=await api('/zones/'+zoneId+'/dns_records?per_page=500&page='+page+(name?'&name='+encodeURIComponent(name):''),{token,signal});}catch(error){return permissionResult(error,{capability:'dnsRecords',requiredPermission:'Zone → DNS → Read or Edit',hostname:zone.name,zoneId});}if(!Array.isArray(list))throw failure('Cloudflare returned an invalid DNS record list.');records.push(...list);if(list.length<500)break;}
    return {success:true,status:'observed',zone:publicZone(zone),records:records.map(publicRecord),truncated:page>10,message:page>10?'The bounded DNS listing is incomplete. Narrow the hostname before changing records.':'Read actual Cloudflare DNS records. These do not prove that the registrar currently delegates to Cloudflare.'};
  }
  async function configureDNS(options={}) {
    const {token,zoneId,signal,replace=false,recordId}=options;validZoneId(zoneId);const missing=credentials(token,null,false);if(missing)return missing;
    const zone=await api('/zones/'+zoneId,{token,signal}),type=String(options.type||'').toUpperCase();if(!['A','AAAA','CNAME','TXT','MX'].includes(type))return needs('needs_input','DNS writes support A, AAAA, CNAME, TXT and MX records. Other record types remain available for inspection.');
    const name=options.name==='@'?zone.name:String(options.name||'').trim().toLowerCase().replace(/\.$/,'');
    if(name.length>253||!name.split('.').every((label,index)=>label==='*'&&index===0||/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))||(name!==zone.name&&!name.endsWith('.'+zone.name)))return needs('needs_input','Choose an exact DNS record name inside '+zone.name+'.');
    let content=String(options.content||'').trim();if(!content||content.length>8192||/[\x00-\x08\x0b-\x1f]/.test(content))return needs('needs_input','Provide the exact intended DNS record content.');
    if(type==='A'&&isIP(content)!==4||type==='AAAA'&&isIP(content)!==6)return needs('needs_input','The DNS record content must be a valid '+type+' address.');
    if(['CNAME','MX'].includes(type))content=validHostname(content.replace(/\.$/,''));if(type==='CNAME'&&name===content)return needs('needs_input','A CNAME cannot point to itself.');
    const ttl=options.ttl===undefined?1:options.ttl;if(!Number.isInteger(ttl)||ttl!==1&&(ttl<60||ttl>86400))return needs('needs_input','DNS TTL must be 1 (automatic), or an integer from 60 to 86400 seconds.');
    const body={type,name,content,ttl};if(['A','AAAA','CNAME'].includes(type)&&options.proxied!==undefined)body.proxied=options.proxied===true;
    if(type==='MX'){if(!Number.isInteger(options.priority)||options.priority<0||options.priority>65535)return needs('needs_input','MX records require the intended integer priority from 0 to 65535.');body.priority=options.priority;}
    const listing=await dnsRecords({token,zoneId,hostname:name,signal});if(listing.success===false)return listing;if(listing.truncated)return needs('needs_input','The DNS record listing is incomplete. No record was changed.');
    const records=listing.records,matching=records.filter(record=>record.type===type),same=record=>record.type===type&&record.name===name&&record.content===content&&(options.ttl===undefined||record.ttl===ttl)&&(options.proxied===undefined||record.proxied===(options.proxied===true))&&(type!=='MX'||record.priority===body.priority);
    const exact=matching.find(same);if(exact)return {success:true,status:'unchanged',zoneId,record:exact,changed:false,message:'The actual DNS record already matches. No write was sent.'};
    const conflicts=records.filter(record=>type==='CNAME'?['A','AAAA','CNAME'].includes(record.type):['A','AAAA'].includes(type)?record.type==='CNAME':false);
    let target=recordId?records.find(record=>record.id===recordId):replace&&matching.length===1?matching[0]:null;
    if(recordId&&!target)return needs('needs_input','The specified recordId was not found at this exact DNS name. Inspect records again.');
    // Multiple TXT/MX values are valid. Adding an exact new value preserves SPF,
    // DKIM and mail routing; it must never overwrite one just because it exists.
    if((recordId||conflicts.length||matching.length&&['A','AAAA','CNAME'].includes(type))&&!replace)return needs('needs_input','Existing DNS records differ. Inspect the returned records and explicitly authorize replacement before changing them.',{zoneId,conflicts:[...new Map([...matching,...conflicts].map(record=>[record.id,record])).values()]});
    if(replace&&matching.length>1&&!recordId||conflicts.some(record=>record.id!==target?.id))return needs('needs_input','Multiple or conflicting DNS records prevent a unique replacement. No records were deleted or changed.',{zoneId,conflicts:records});
    if(!target&&recordId)return needs('needs_input','No unique existing record was selected for replacement.');
    const backupId=randomUUID(),backupFile=path.join(home,'data','cloudflare-hosting','dns-backups',zoneId,backupId+'.json');await mkdir(path.dirname(backupFile),{recursive:true});await writeFile(backupFile,JSON.stringify({zoneId,zone:publicZone(zone),name,before:records,requested:body,capturedAt:new Date().toISOString()},null,2),{flag:'wx',mode:0o600});
    let changed;try{changed=await api('/zones/'+zoneId+'/dns_records'+(target?'/'+target.id:''),{token,signal,method:target?'PUT':'POST',body});}catch(error){return {...permissionResult(error,{capability:'dnsWrite',requiredPermission:'Zone → DNS → Edit',hostname:zone.name,zoneId}),backupFile,changed:false};}
    const verified=await api('/zones/'+zoneId+'/dns_records/'+changed.id,{token,signal});if(!same(publicRecord(verified)))throw failure('Cloudflare returned a DNS write, but its follow-up record does not match the requested value.',{commandResult:{success:false,status:'pending',uncertain:true,zoneId,recordId:changed.id,backupFile}});
    return {success:true,status:'configured',changed:true,zoneId,record:publicRecord(verified),backupFile,delegationVerified:false,message:'Cloudflare confirms this exact DNS record. Registrar delegation and website availability are separate checks.'};
  }
  async function checkedZone({token,accountId,hostname,signal}={}) {
    const name=validHostname(hostname),missing=credentials(token,accountId);if(missing)return missing;
    let found;try{found=await zoneOperation({token,accountId,hostname:name,signal});}catch(error){return permissionResult(error,{capability:'zones',requiredPermission:'Zone → Zone → Read or Edit',hostname:name,accountId});}
    if(found.success===false)return found;
    const zoneId=validZoneId(found.zoneId);let value;try{value=await api('/zones/'+zoneId,{token,signal});}catch(error){return permissionResult(error,{capability:'zones',requiredPermission:'Zone → Zone → Read or Edit',hostname:name,zoneId,accountId});}
    if(value?.id!==zoneId||value.name!==name||value.account?.id&&value.account.id!==accountId)throw failure('Cloudflare zone identity changed during verification. No operation was sent.');
    return {success:true,zone:value,hostname:name,zoneId};
  }
  async function dnssec(options={}) {
    const found=await checkedZone(options);if(found.success===false)return found;
    const {token,signal}=options;let value;
    try{value=await api('/zones/'+found.zoneId+'/dnssec',{token,signal});}catch(error){return permissionResult(error,{capability:'dnssec',requiredPermission:'Zone → DNS → Read or Edit',hostname:found.hostname,zoneId:found.zoneId,accountId:options.accountId});}
    if(!value||typeof value.status!=='string')throw failure('Cloudflare did not return a DNSSEC status.');
    return {success:true,status:'observed',hostname:found.hostname,zoneId:found.zoneId,dnssec:{status:value.status,...Object.fromEntries(['ds','algorithm','digest','digest_algorithm','digest_type','key_tag','flags','public_key'].filter(key=>value[key]!==undefined).map(key=>[key,value[key]]))},delegationVerified:false,message:'Observed Cloudflare DNSSEC configuration. This does not establish whether the parent registry still publishes DS records for the previous DNS provider.'};
  }
  async function activationOperation(options={}) {
    const found=await checkedZone(options);if(found.success===false)return found;
    const {token,accountId,signal}=options,{zone,hostname,zoneId}=found;
    if(zone.status==='active')return {success:true,status:'active',active:true,hostname,zoneId,changed:false,message:'Cloudflare already reports the zone active. No activation check was requested; registrar transfer and hosting are separate.'};
    if(zone.status!=='pending')return needs('needs_input','Cloudflare activation checks apply to a pending zone; this zone is '+String(zone.status||'unknown')+'.',{hostname,zoneId,zoneStatus:zone.status||null});
    const paid=/\b(?:pro|business|enterprise|paygo)\b/i.test(String(zone.plan?.name||'')+' '+String(zone.plan?.legacy_id||'')),intervalMs=paid?300000:3600000;
    const folder=path.join(home,'data','cloudflare-hosting','activation-checks'),file=path.join(folder,zoneId+'.json');let previous;
    try{previous=JSON.parse(await readFile(file,'utf8'));if(previous.schema!==1||previous.zoneId!==zoneId||previous.accountId!==accountId||previous.hostname!==hostname)throw Error('Activation check identity does not match.');}catch(error){if(error.code!=='ENOENT')return needs('needs_setup','The saved activation-check record is unreadable or belongs to a different scope. It was preserved and no activation request was sent.',{hostname,zoneId});}
    const last=previous?.lastAttemptAt?Date.parse(previous.lastAttemptAt):NaN;
    if(previous?.lastAttemptAt&&!Number.isFinite(last)||last>Date.now()+300000)return needs('needs_setup','The saved activation-check time is invalid. Check the machine clock; the record was preserved and no request was sent.',{hostname,zoneId});
    const retryAfterMs=Number.isFinite(last)?Math.max(0,Math.max(intervalMs,Number(previous.intervalMs)||0)-(Date.now()-last)):0;
    if(retryAfterMs>0)return needs('cooldown','An activation check was already requested or may have been accepted. Wait for the reported interval and inspect zone status; the request was not repeated.',{hostname,zoneId,retryAfterMs,nextCheckAt:new Date(Date.now()+retryAfterMs).toISOString(),intervalMs,uncertain:previous.state==='uncertain'||previous.state==='requesting'});
    await mkdir(folder,{recursive:true});let record={schema:1,accountId,zoneId,hostname,lastAttemptAt:new Date().toISOString(),intervalMs,state:'requesting'};
    const save=async()=>{const temp=file+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(record,null,2),{mode:0o600});await rename(temp,file);};
    await save();
    try{const result=await api('/zones/'+zoneId+'/activation_check',{token,signal,method:'PUT'});if(result?.id&&result.id!==zoneId)throw failure('Cloudflare returned an unexpected activation-check zone identity.');record={...record,state:'check_requested'};await save();return {success:true,status:'check_requested',hostname,zoneId,active:false,activationRequested:true,intervalMs,nextCheckAt:new Date(Date.parse(record.lastAttemptAt)+intervalMs).toISOString(),nameserversChanged:false,message:'Cloudflare accepted an activation-check request. This is not confirmation of active DNS, nameserver changes, a registrar transfer or website hosting.'};}
    catch(error){record={...record,state:[401,403].includes(error.httpStatus)?'permission_denied':'uncertain',...([401,403].includes(error.httpStatus)?{lastAttemptAt:null}:{}),error:clean(error.message,token)};await save();if([401,403].includes(error.httpStatus))return permissionResult(error,{capability:'zoneActivation',requiredPermission:'Zone → Zone → Edit',hostname,zoneId,accountId});error.commandResult={success:false,status:'pending',hostname,zoneId,uncertain:true,message:'The activation-check outcome is uncertain. Inspect zone status and respect its saved cooldown before trying again.'};throw error;}
  }
  async function activationCheck(options={}) {
    const key=String(options.accountId)+':'+String(options.hostname),prior=activationQueues.get(key)||Promise.resolve(),job=prior.catch(()=>{}).then(()=>activationOperation(options));activationQueues.set(key,job);try{return await job;}finally{if(activationQueues.get(key)===job)activationQueues.delete(key);}
  }
  async function registrarCheck({token,accountId,hostname,signal}={}) {
    const name=validHostname(hostname),missing=credentials(token,accountId);if(missing)return missing;let value;
    try{value=await api('/accounts/'+accountId+'/registrar/domain-transfer-check',{token,signal,method:'POST',body:{domains:[{domain_name:name}]}});}catch(error){return permissionResult(error,{capability:'registrar',requiredPermission:'Cloudflare Registrar API access for this account (check token scope and account eligibility)',hostname:name,accountId});}
    const result=value?.domains?.[name];if(!result||typeof result.transferable!=='boolean'||result.name&&result.name!==name)throw failure('Cloudflare did not return transfer eligibility for the requested domain.');
    const reasons=(Array.isArray(result.reasons)?result.reasons:[]).slice(0,30).map(reason=>({code:String(reason.code||'unknown').slice(0,150)})),pricing=result.pricing&&typeof result.pricing==='object'?Object.fromEntries(['currency','transfer_cost','renewal_cost'].filter(key=>typeof result.pricing[key]==='string').map(key=>[key,result.pricing[key]])):null;
    return {success:true,status:'observed',hostname:name,transferable:result.transferable,reasons,pricing,authCodeRequired:!/(?:^|\.)uk$/.test(name),authCodeSent:false,readOnly:true,transferInitiated:false,message:'Observed actual Cloudflare transfer eligibility'+(result.transferable?'.':': '+reasons.map(reason=>reason.code).join(', ')+'.')+' No EPP code was sent and no transfer or purchase was initiated. A missing EPP code can prevent eligibility verification for this extension; enter secrets only through the provider dashboard.'};
  }
  async function registrarStatus({token,accountId,hostname,signal}={}) {
    const name=validHostname(hostname),missing=credentials(token,accountId);if(missing)return missing;let value;
    try{value=await api('/accounts/'+accountId+'/registrar/registrations/'+encodeURIComponent(name)+'/transfer-in-status',{token,signal,allow404:true});}catch(error){return permissionResult(error,{capability:'registrar',requiredPermission:'Cloudflare Registrar API access for this account (check token scope and account eligibility)',hostname:name,accountId});}
    if(!value)return needs('needs_input','Cloudflare has no transfer workflow for this domain in the saved account. No transfer was initiated.',{hostname:name,transferVerified:false});
    const state=value.state,completed=value.completed===true;if(!['pending','in_progress','action_required','blocked','succeeded','failed'].includes(state)||['succeeded','failed'].includes(state)!==completed||value.context?.domain_name&&value.context.domain_name!==name)throw failure('Cloudflare returned an inconsistent transfer workflow identity or state.');
    const transferVerified=state==='succeeded',message=transferVerified?'Cloudflare confirms the registrar transfer completed. DNS and website hosting still have their own status.':state==='failed'?'Cloudflare reports a failed transfer: '+clean(value.error?.message||value.error?.code||'No reason supplied.',token):state==='action_required'?'Cloudflare requires user action before the transfer can continue. Inspect the provider dashboard; no initiation was repeated.':state==='blocked'?'The registrar transfer is waiting on the losing registrar or registry. This is an asynchronous wait, not evidence that Vanta failed.':'The registrar transfer is still processing. Query its status later; no initiation was repeated.';
    return {success:transferVerified,recoverable:!transferVerified&&state!=='failed',status:transferVerified?'transferred':state==='failed'?'failed':state==='action_required'?'needs_input':'pending',hostname:name,state,completed,transferVerified,transferStatus:typeof value.context?.transfer_status==='string'?value.context.transfer_status:null,foaRequired:value.context?.foa_required===true,workflowError:value.error?{code:String(value.error.code||''),message:clean(value.error.message,token)}:null,pollAfterMs:['pending','in_progress'].includes(state)?30000:state==='blocked'?1800000:null,message};
  }
  return {
    status:verifyStatus,
    async accounts({token,signal}={}) {const missing=credentials(token,null,false);if(missing)return missing;const list=await api('/accounts?per_page=50',{token,signal});return {success:true,status:'observed',accounts:(list||[]).map(item=>({id:item.id,name:item.name})),message:'Account listing may require Account Read permission. An explicitly saved account ID can still be used with a Pages-scoped token.'};},
    async projects({token,accountId,signal}={}) {const missing=credentials(token,accountId);if(missing)return missing;const list=await pagesList(endpoint(accountId),{token,signal});return {success:true,status:'observed',projects:list.items.map(publicProject),pagination:list.pagination,truncated:list.truncated,message:list.truncated?'The bounded Pages project inventory is incomplete. No absence was assumed beyond the returned pages.':'Read the actual Pages project inventory.'};},
    preflight,
    zone:zoneOperation,dnsRecords,configureDNS,dnssec,activationCheck,registrarCheck,registrarStatus,
    async deploy(options={}) {const key=String(options.accountId)+':'+String(options.projectName);const prior=queues.get(key)||Promise.resolve();const result=prior.catch(()=>{}).then(()=>deployOperation(options));queues.set(key,result);try{return await result;}finally{if(queues.get(key)===result)queues.delete(key);}},
    async deployment({projectName,id,jobId,token,accountId,signal}={}) {const missing=credentials(token,accountId);if(missing)return missing;if(jobId)return await reconcile(await getJob(jobId),{token,accountId,signal});validName(projectName);if(typeof id!=='string'||!/^[a-z0-9-]{1,100}$/i.test(id))return needs('needs_input','Provide the deploymentId or jobId returned by Cloudflare deployment.');const value=await api(endpoint(accountId,projectName)+'/deployments/'+encodeURIComponent(id),{token,signal});if(value.id!==id)throw failure('Cloudflare returned an unexpected deployment identity.');return deploymentResult(value,projectName);},
    async domain({projectName,hostname,attach=false,token,accountId,signal}={}) {validName(projectName);const name=validHostname(hostname),missing=credentials(token,accountId);if(missing)return missing;const route=endpoint(accountId,projectName)+'/domains';let value=await api(route+'/'+encodeURIComponent(name),{token,signal,allow404:true});if(!value&&attach)value=await api(route,{token,signal,method:'POST',body:{name}});if(!value)return needs('needs_input','This hostname is not attached to the Pages project. Request attaching this exact hostname to proceed.',{projectName,hostname:name});return {success:value.status==='active',recoverable:value.status!=='active',status:value.status==='active'?'active':'pending',projectName,hostname:name,cloudflareStatus:value.status||null,verification:value.verification_data||null,validation:value.validation_data||null,message:value.status==='active'?'Cloudflare confirms that the custom domain is active.':'Cloudflare has not activated the domain. Complete its reported DNS/validation requirements and query status; attaching it does not verify DNS.'};},
    runtime:({signal}={})=>runtime(signal),
    runtimeStatus:({signal}={})=>runtime(signal),
    localRuntimeStatus:({signal}={})=>runtime(signal),
    setup:options=>ensureRuntime(options)
  };
}
