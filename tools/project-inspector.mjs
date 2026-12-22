import path from 'node:path';
import {constants} from 'node:fs';
import {lstat,readdir,realpath,open} from 'node:fs/promises';

const SLUG=/^[a-z0-9][a-z0-9-]{0,49}$/;
const GENERATED=new Set(['node_modules','.git','.venv','venv','dist','build','coverage','.vanta-runtime','__pycache__']);
const PRIVATE_DIRECTORIES=new Set(['.git','.ssh','.aws','.azure','.gnupg','.vanta-runtime']);
const BINARY=new Set(['.7z','.a','.avi','.bin','.bmp','.class','.db','.dll','.dylib','.eot','.exe','.gif','.gguf','.gz','.ico','.jar','.jpeg','.jpg','.m4a','.mov','.mp3','.mp4','.npy','.npz','.o','.onnx','.otf','.pdf','.png','.pt','.pth','.pyc','.safetensors','.so','.sqlite','.sqlite3','.tar','.tif','.tiff','.ttf','.wasm','.webp','.woff','.woff2','.zip']);
const template=name=>/^\.env(?:\.[a-z0-9][a-z0-9_-]*)*\.(?:example|sample|template)$/i.test(name);
const credential=name=>(!template(name)&&/^\.env(?:\..*)?$/i.test(name))||/^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials?(?:\..*)?|secrets?(?:\..*)?|\.npmrc|\.pypirc|\.netrc)$/i.test(name)||/\.(?:pem|pfx|p12|key|keystore|jks)$/i.test(name);
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const within=(folder,file)=>{const value=path.relative(folder,file);return !value||value!=='..'&&!value.startsWith('..'+path.sep)&&!path.isAbsolute(value);};
const identity=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const fileError=(code,message)=>Object.assign(Error(message),{code});
function nodeScriptTarget(command){
  // Recognize simple launch declarations only. Never interpret shell syntax,
  // evaluate code, or invent a target for a dynamic command.
  if(/[;&|<>`$\r\n]/.test(command))return null;
  const tokens=command.match(/"[^"]*"|'[^']*'|\S+/g)||[];
  if(!/^(?:node(?:\.exe)?|nodejs|tsx|ts-node)$/i.test(tokens.shift()||''))return null;
  while(tokens.length){
    const token=tokens.shift();
    if(token==='--')break;
    if(/^--(?:watch|watch-preserve-output|enable-source-maps|no-warnings|inspect(?:-brk)?(?:=[^\s]+)?)$/.test(token))continue;
    if(token.startsWith('-'))return null;
    tokens.unshift(token);break;
  }
  const target=tokens[0]?.replace(/^(?:"(.*)"|'(.*)')$/,'$1$2');
  return target&&/\.(?:[cm]?js|[cm]?ts)$/i.test(target)?target.replace(/^\.\//,'').replaceAll('\\','/'):null;
}

export function createProjectInspector({projectFolder,projectType,projectDetails=null,readablePath=()=>true,redact=value=>value}={}){
  if(typeof projectFolder!=='function'||typeof projectType!=='function')throw new TypeError('Project folder and type resolvers are required.');
  if(projectDetails!==null&&typeof projectDetails!=='function')throw new TypeError('Optional project details resolver must be a function.');
  const clean=value=>String(redact(String(value)));
  async function context(project){
    if(typeof project!=='string'||!SLUG.test(project))throw fail('Choose an existing project slug.');
    const requested=await projectFolder(project);if(typeof requested!=='string'||!path.isAbsolute(requested))throw fail('Project resolution must return an absolute folder.');
    const info=await lstat(requested);if(!info.isDirectory()||info.isSymbolicLink())throw fail('Project source must be an existing regular directory.');
    const folder=await realpath(requested);try{const typeDetails=projectDetails?await projectDetails(project):null;return {project,folder,projectType:typeDetails?.projectType||await projectType(project),typeDetails};}
    catch(error){return {project,folder,projectType:'unknown',typeWarning:{file:'vanta.project.json',code:'PROJECT_TYPE_UNAVAILABLE',message:clean('The project type could not be established: '+error.message)}};}
  }
  async function safeFile(folder,relative){
    const full=path.resolve(folder,...relative.split('/'));if(!within(folder,full))throw fileError('UNSAFE_PATH','The source path leaves the project.');
    let current=folder;const root=await lstat(folder);if(!root.isDirectory()||root.isSymbolicLink())throw fileError('SOURCE_CHANGED','The project source directory changed.');
    for(const part of relative.split('/')){if(!part||part==='.'||part==='..')throw fileError('UNSAFE_PATH','The source path is invalid.');current=path.join(current,part);const info=await lstat(current);if(info.isSymbolicLink())throw fileError('SYMLINK','Symbolic links are not followed.');}
    const info=await lstat(full);if(!info.isFile())throw fileError('NOT_FILE','This source entry is not a regular file.');return {full,info};
  }
  async function* tree(folder,{expandGenerated=false}={},relative='',generated=false){
    let entries;try{
      let current=folder;for(const part of ['',...relative.split('/').filter(Boolean)]){if(part)current=path.join(current,part);const info=await lstat(current);if(!info.isDirectory()||info.isSymbolicLink())throw fileError('SOURCE_CHANGED','A source directory became a symbolic link or changed type.');}
      entries=await readdir(current,{withFileTypes:true});
    }
    catch(error){yield {file:relative||'.',kind:'directory',reason:'unreadable_directory',detail:clean(error.message)};return;}
    for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
      const file=relative?relative+'/'+entry.name:entry.name,lower=entry.name.toLowerCase(),isGenerated=generated||GENERATED.has(lower);
      if(entry.isSymbolicLink()){yield {file,kind:'link',reason:'symlink'};continue;}
      if(entry.isDirectory()){
        if(PRIVATE_DIRECTORIES.has(lower)){yield {file:file+'/',kind:'directory',reason:'protected_directory'};continue;}
        if(isGenerated&&!expandGenerated){yield {file:file+'/',kind:'directory',reason:'generated_directory'};continue;}
        // Verify every directory again before recursion; a listed entry may
        // have been replaced since readdir returned it.
        const info=await lstat(path.join(folder,...file.split('/'))).catch(()=>null);
        if(!info?.isDirectory()||info.isSymbolicLink()){yield {file,kind:'link',reason:'source_changed'};continue;}
        yield*tree(folder,{expandGenerated},file,isGenerated);
      }else if(entry.isFile())yield {file,kind:'file',generated:isGenerated};
      else yield {file,kind:'other',reason:'not_regular_file'};
    }
  }
  async function policy(file){
    if(file.split('/').some(part=>PRIVATE_DIRECTORIES.has(part.toLowerCase())||credential(part)))return 'protected_file';
    if(BINARY.has(path.extname(file).toLowerCase()))return 'binary_extension';
    try{return await readablePath(file)?null:'path_policy';}catch{return 'path_policy';}
  }
  async function readText(folder,file,{capture=false,onLine}={}){
    const {full,info}=await safeFile(folder,file),flags=constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW||0),handle=await open(full,flags);
    try{
      const opened=await handle.stat();if(!identity(info,opened)||!opened.isFile())throw fileError('SOURCE_CHANGED','The source file changed before reading.');
      await safeFile(folder,file);
      const decoder=new TextDecoder('utf-8',{fatal:true}),chunks=capture?[]:null;let fragments=[],carriedCR=false,line=1;
      function consume(text,final=false){
        if(chunks)chunks.push(text);if(!onLine)return;let start=0;
        if(carriedCR&&text.length){if(text.charCodeAt(0)===10)start=1;carriedCR=false;}
        for(let index=start;index<text.length;index++){
          const code=text.charCodeAt(index);if(code!==10&&code!==13)continue;
          fragments.push(text.slice(start,index));onLine(fragments.join(''),line++);fragments=[];
          if(code===13&&index===text.length-1)carriedCR=true;
          if(code===13&&text.charCodeAt(index+1)===10)index++;start=index+1;
        }
        if(start<text.length)fragments.push(text.slice(start));if(final&&fragments.length){onLine(fragments.join(''),line);fragments=[];}
      }
      const decode=(bytes,options)=>{try{return decoder.decode(bytes,options);}catch{throw fileError('INVALID_UTF8','The source is not valid UTF-8 text.');}};
      for await(const bytes of handle.createReadStream({autoClose:false})){
        if(bytes.includes(0))throw fileError('BINARY_CONTENT','NUL bytes identify this source as binary or UTF-16.');
        consume(decode(bytes,{stream:true}));
      }
      consume(decode(),true);
      const after=await handle.stat();if(opened.size!==after.size||opened.mtimeMs!==after.mtimeMs)throw fileError('SOURCE_CHANGED','The source changed during reading; retry after edits finish.');
      const current=await safeFile(folder,file);if(!identity(opened,current.info)||opened.size!==current.info.size||opened.mtimeMs!==current.info.mtimeMs)throw fileError('SOURCE_CHANGED','The source path changed during reading; retry after edits finish.');
      return capture?chunks.join(''):null;
    }finally{await handle.close();}
  }
  async function search({project,query,caseSensitive=false,includeGenerated=false}={}){
    if(typeof query!=='string'||!query.length)throw fail('Enter a non-empty literal search query.');
    const {typeWarning,typeDetails,...ctx}=await context(project),matches=[],skipped=[],needle=caseSensitive===true?query:query.toLowerCase();let filesSearched=0,redacted=false,failedReads=false;
    for await(const entry of tree(ctx.folder,{expandGenerated:includeGenerated===true})){
      if(entry.reason){skipped.push({file:entry.file,reason:entry.reason,...(entry.detail?{detail:entry.detail}:{})});continue;}
      const reason=await policy(entry.file);if(reason){skipped.push({file:entry.file,reason});continue;}
      const pending=[];let fileRedacted=false;
      try{
        await readText(ctx.folder,entry.file,{onLine:(text,line)=>{if((caseSensitive===true?text:text.toLowerCase()).includes(needle)){const safe=clean(text);fileRedacted||=safe!==text;pending.push({file:entry.file,line,text:safe});}}});filesSearched++;for(const match of pending)matches.push(match);redacted||=fileRedacted;
      }catch(error){if(!['BINARY_CONTENT','INVALID_UTF8'].includes(error.code))failedReads=true;skipped.push({file:entry.file,reason:error.code||'unreadable_file',detail:clean(error.message)});}
    }
    const safeQuery=clean(query);return {...ctx,query:safeQuery,caseSensitive:caseSensitive===true,includeGenerated:includeGenerated===true,matches,filesSearched,skipped,warnings:typeWarning?[typeWarning]:[],truncated:false,redacted:redacted||safeQuery!==query,complete:!failedReads&&!skipped.some(value=>['unreadable_directory','source_changed'].includes(value.reason)),scope:'Literal matching lines from readable UTF-8 project files. Protected paths and symbolic links are never followed; generated directories are searched only when explicitly included.'};
  }
  async function inspect(project){
    const {typeWarning,typeDetails,...ctx}=await context(project),manifests={},entryPoints=[],scripts=[],dependencies={runtime:[],development:[],python:[]},fileCounts={source:0,generated:0,excluded:0},warnings=typeWarning?[typeWarning]:[],errors=[],texts=new Map();let excludedDirectories=0;
    const optionalManifests=[{file:'vanta.project.json',exists:Boolean(await lstat(path.join(ctx.folder,'vanta.project.json')).catch(error=>{if(error.code==='ENOENT')return null;throw error;})),required:false}];
    const typeEvidence=Array.isArray(typeDetails?.evidence)?typeDetails.evidence.map(item=>({kind:clean(item.kind||'unknown'),...(item.file?{file:clean(item.file)}:{}),detail:clean(item.detail||'')})):[];
    const manifestFiles=new Set(['package.json','vanta.project.json','requirements.txt','pyproject.toml']);
    for await(const entry of tree(ctx.folder,{expandGenerated:true})){
      if(entry.reason){if(entry.kind==='directory')excludedDirectories++;else fileCounts.excluded++;if(['unreadable_directory','source_changed'].includes(entry.reason))warnings.push({file:entry.file,code:entry.reason,message:entry.detail||'This source entry could not be counted safely.'});continue;}
      if(entry.generated){fileCounts.generated++;continue;}
      const reason=await policy(entry.file);if(reason){fileCounts.excluded++;if(manifestFiles.has(entry.file))warnings.push({file:entry.file,code:reason,message:'This manifest was excluded by the source path policy.'});continue;}
      try{const text=await readText(ctx.folder,entry.file,{capture:manifestFiles.has(entry.file)});fileCounts.source++;if(manifestFiles.has(entry.file))texts.set(entry.file,text);}
      catch(error){fileCounts.excluded++;warnings.push({file:entry.file,code:error.code||'unreadable_file',message:clean(error.message)});}
    }
    const warn=(file,code,message)=>warnings.push({file,code,message:clean(message)});
    const error=(file,code,message)=>errors.push({file,code,message:clean(message)});
    function jsonManifest(file){if(!texts.has(file))return null;try{const value=JSON.parse(texts.get(file));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Manifest must contain a JSON object.');return value;}catch(problem){error(file,'INVALID_MANIFEST',problem.message);return null;}}
    async function entry(file,kind,source){
      if(typeof file!=='string'||!file)return;let exists=false,valid=!(path.isAbsolute(file)||path.win32.isAbsolute(file)||file.split(/[\\/]/).some(value=>!value||value==='.'||value==='..'||value.includes(':')));
      if(valid)try{await safeFile(ctx.folder,file.replaceAll('\\','/'));exists=true;}catch{}
      entryPoints.push({file:clean(file),kind,source,exists,pathValid:valid});if(!valid)warn(source.split('#')[0],'ENTRY_OUTSIDE_PROJECT','An entry point does not name a safe project-relative file.');
    }
    async function verifiedEntry(file,kind,source){
      if(typeof file!=='string'||!file||entryPoints.some(item=>item.file===file))return;
      const invalid=path.isAbsolute(file)||path.win32.isAbsolute(file)||file.split(/[\\/]/).some(value=>!value||value==='.'||value==='..'||value.includes(':'));
      if(invalid){await entry(file,kind,source);return;}
      if(await policy(file)){warn(source.split('#')[0],'ENTRY_EXCLUDED','An entry point is excluded by the source path policy.');return;}
      try{await safeFile(ctx.folder,file);}catch{return;}
      await entry(file,kind,source);
    }
    const pkg=jsonManifest('package.json');
    if(pkg){
      manifests.package={file:'package.json'};for(const key of ['name','version','type','packageManager'])if(typeof pkg[key]==='string')manifests.package[key]=clean(pkg[key]);
      if(typeof pkg.main==='string'){
        manifests.package.main=clean(pkg.main);
        const resolved=typeDetails?.entryPoints?.find(item=>item.source==='package.json#main'&&typeof item.file==='string');
        await entry(resolved?.file||pkg.main,ctx.projectType==='desktop'?'desktop-main':'javascript-main','package.json#main');
      }
      if(typeof pkg.bin==='string')await entry(pkg.bin,'javascript-cli','package.json#bin');else if(pkg.bin&&typeof pkg.bin==='object')for(const [name,file]of Object.entries(pkg.bin))await entry(file,'javascript-cli','package.json#bin.'+name);
      if(pkg.scripts&&typeof pkg.scripts==='object'&&!Array.isArray(pkg.scripts))for(const [name,command]of Object.entries(pkg.scripts)){if(typeof command==='string')scripts.push({name:clean(name),command:clean(command),source:'package.json'});else error('package.json','INVALID_SCRIPT','Script '+name+' must be a string.');}
      else if(pkg.scripts!==undefined)error('package.json','INVALID_SCRIPTS','The scripts field must be an object.');
      for(const [key,group]of [['dependencies','runtime'],['optionalDependencies','runtime'],['peerDependencies','runtime'],['devDependencies','development']])if(pkg[key]!==undefined){if(!pkg[key]||typeof pkg[key]!=='object'||Array.isArray(pkg[key])){error('package.json','INVALID_DEPENDENCIES',key+' must be an object.');continue;}for(const [name,version]of Object.entries(pkg[key]))if(typeof version==='string')dependencies[group].push({name:clean(name),version:clean(version),source:'package.json#'+key});else error('package.json','INVALID_DEPENDENCY','Dependency '+name+' must have a string specification.');}
    }
    const config=jsonManifest('vanta.project.json');
    if(config){manifests.vanta={file:'vanta.project.json',...(typeof config.projectType==='string'?{projectType:clean(config.projectType)}:{})};if(config.packaging?.entryPoint)await entry(config.packaging.entryPoint,'packaging-source','vanta.project.json#packaging.entryPoint');}
    if(texts.has('requirements.txt')){
      const entries=requirements(texts.get('requirements.txt')).map(value=>({...value,value:clean(value.value)}));(manifests.python??={}).requirements={file:'requirements.txt',resolved:false,entries};
      for(const value of entries)dependencies.python.push({requirement:value.value,source:'requirements.txt',line:value.line,kind:value.kind});
    }
    if(texts.has('pyproject.toml')){
      const parsed=pyproject(texts.get('pyproject.toml'));(manifests.python??={}).pyproject={file:'pyproject.toml',analysis:'static_pep621_subset',resolved:false,metadata:Object.fromEntries(Object.entries(parsed.metadata).map(([key,value])=>[key,typeof value==='string'?clean(value):Array.isArray(value)?value.map(clean):value]))};
      for(const value of parsed.dependencies)dependencies.python.push({requirement:clean(value.value),source:'pyproject.toml',line:value.line,kind:value.kind,...(value.group?{group:clean(value.group)}:{})});
      for(const value of parsed.scripts)scripts.push({name:clean(value.name),command:clean(value.value),source:'pyproject.toml',kind:value.kind});
      for(const value of parsed.warnings)warn('pyproject.toml',value.code,'Line '+value.line+': '+value.message);
    }
    if(ctx.projectType==='python'&&!entryPoints.length){try{await safeFile(ctx.folder,'main.py');await entry('main.py','python-main','existing source');}catch{}}
    if(Array.isArray(typeDetails?.entryPoints))for(const item of typeDetails.entryPoints)await verifiedEntry(item.file,clean(item.kind||'application-source'),clean(item.source||'inspected source'));
    if(ctx.projectType==='application'){
      for(const file of ['server.mjs','server.cjs','server.js','src/server.mjs','src/server.cjs','src/server.js','src/server.ts'])await verifiedEntry(file,'node-server','existing source');
      for(const script of scripts.filter(item=>item.source==='package.json'&&/^(?:start|dev|serve|server|cli)$/.test(item.name))){const target=nodeScriptTarget(script.command);if(target)await verifiedEntry(target,'node-launch','package.json#scripts.'+script.name);}
    }
    return {...ctx,manifests,optionalManifests,typeEvidence,entryPoints,scripts,dependencies,fileCounts,excludedDirectories,fileCountScope:'Source counts readable UTF-8 files; generated counts regular files in skipped generated trees. Protected/unreadable directory contents are not counted, and excluded counts observed files or links.',readiness:{status:errors.length?'needs_correction':typeWarning?'needs_context':'inspected',functionalityVerified:false,dependenciesResolved:false},warnings,errors,truncated:false};
  }
  return {inspect,search};
}

function requirements(text){
  const result=[];let value='',start=0;for(const [index,raw]of text.split(/\r\n|\r|\n/).entries()){
    const line=raw.replace(/\s+#.*$/,'').trim();if(!line||line.startsWith('#'))continue;if(!value)start=index+1;value+=(value?' ':'')+line;
    if(/\\$/.test(value)){value=value.slice(0,-1).trimEnd();continue;}
    const kind=/^(?:-r\s|--requirement(?:\s|=))/.test(value)?'include':/^(?:-c\s|--constraint(?:\s|=))/.test(value)?'constraint':value.startsWith('-')?'option':'requirement';result.push({line:start,kind,value});value='';
  }if(value)result.push({line:start,kind:'incomplete_continuation',value});return result;
}
function tomlValue(input){
  const text=input.trim();if(text.startsWith("'")){if(/^'[^'\r\n]*'$/.test(text))return {value:text.slice(1,-1)};return null;}
  if(text.startsWith('"')){try{const value=JSON.parse(text);return typeof value==='string'?{value}:null;}catch{return null;}}
  if(text.startsWith('[')&&text.endsWith(']')){const values=[];let index=1;while(index<text.length-1){while(/\s/.test(text[index]||''))index++;if(index>=text.length-1)break;const quote=text[index];if(!["'",'"'].includes(quote))return null;let end=index+1,escaped=false;for(;end<text.length;end++){if(text[end]===quote&&!escaped)break;escaped=text[end]==='\\'&&!escaped;if(text[end]!=='\\')escaped=false;}const parsed=tomlValue(text.slice(index,end+1));if(!parsed)return null;values.push(parsed.value);index=end+1;while(/\s/.test(text[index]||''))index++;if(index>=text.length-1)break;if(text[index]!==',')return null;index++;}return {value:values};}return null;
}
function stripTomlComment(text){let quote=null,escape=false;for(let index=0;index<text.length;index++){const char=text[index];if(!quote&&char==='#')return text.slice(0,index);if(!quote&&["'",'"'].includes(char))quote=char;else if(quote===char&&!escape)quote=null;escape=quote==='"'&&char==='\\'&&!escape;if(char!=='\\')escape=false;}return text;}
function pyproject(text){
  const result={metadata:{},dependencies:[],scripts:[],warnings:[]},lines=text.split(/\r\n|\r|\n/);let section='';
  for(let index=0;index<lines.length;index++){
    const line=stripTomlComment(lines[index]).trim();if(!line)continue;if(/^\[[^\]]+\]$/.test(line)){section=line.slice(1,-1);continue;}if(line.startsWith('[')){result.warnings.push({line:index+1,code:'PYPROJECT_UNPARSED_SECTION',message:'This TOML section syntax is outside the supported static subset.'});section='';continue;}
    if(!['project','project.scripts','project.gui-scripts','project.optional-dependencies','build-system'].includes(section)){if(/^tool\.poetry(?:\.|$)/.test(section))result.warnings.push({line:index+1,code:'PYPROJECT_UNSUPPORTED_SECTION',message:'Poetry metadata is present; this inspector does not resolve Poetry dependencies.'});continue;}
    const match=line.match(/^([\w-]+)\s*=\s*([\s\S]*)$/);if(!match){result.warnings.push({line:index+1,code:'PYPROJECT_UNPARSED',message:'This TOML statement is outside the supported static subset.'});continue;}
    const key=match[1],start=index+1;let input=match[2];if(input.startsWith('['))while(!input.trimEnd().endsWith(']')&&index+1<lines.length)input+='\n'+stripTomlComment(lines[++index]);
    const parsed=tomlValue(input);if(!parsed){result.warnings.push({line:start,code:'PYPROJECT_UNPARSED',message:'The value of '+key+' was not parsed; no value was invented.'});continue;}
    const value=parsed.value;
    if(section==='project'&&['name','version','requires-python'].includes(key)&&typeof value==='string')result.metadata[key]=value;
    else if(section==='project'&&key==='dynamic'&&Array.isArray(value)){result.metadata.dynamic=value;result.warnings.push({line:start,code:'PYPROJECT_DYNAMIC_METADATA',message:'Dynamic metadata requires its build backend and was not resolved.'});}
    else if(section==='project'&&key==='dependencies'&&Array.isArray(value))for(const item of value)result.dependencies.push({line:start,kind:'requirement',value:item});
    else if(section==='project.optional-dependencies'&&Array.isArray(value))for(const item of value)result.dependencies.push({line:start,kind:'optional',group:key,value:item});
    else if(section==='build-system'&&key==='requires'&&Array.isArray(value))for(const item of value)result.dependencies.push({line:start,kind:'build',value:item});
    else if(['project.scripts','project.gui-scripts'].includes(section)&&typeof value==='string')result.scripts.push({name:key,value,kind:section==='project.scripts'?'python-cli':'python-gui'});
  }return result;
}
