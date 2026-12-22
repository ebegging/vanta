import {lstat,readFile} from 'node:fs/promises';
import path from 'node:path';

export const PROJECT_TYPES=Object.freeze(['desktop','python','website','application']);
const supported=new Set(PROJECT_TYPES);
const typeError=message=>Object.assign(Error(message),{status:400,code:'PROJECT_TYPE_INVALID'});

/** Infer only the requested target. Existing projects should use inspected source evidence. */
export function inferRequestedProjectType(value,objective=''){
  if(value&&value!=='auto'&&!supported.has(value))throw typeError('Choose desktop, python, website, application or auto.');
  if(value&&value!=='auto')return value;
  const text=String(objective||'');
  const python=/\bpython\b|\.py\b/i.test(text);
  const desktop=/\b(?:desktop|windows app(?:lication)?|windows program|executable|electron|native app(?:lication)?)\b|\.exe\b/i.test(text);
  const website=/\b(?:website|web app(?:lication)?|homepage|landing page|browser app(?:lication)?)\b/i.test(text);
  const node=/\bnode(?:\.js|js)?\b/i.test(text);
  const service=/\b(?:cli|command[- ]line|backend|back[- ]end|server|service|daemon|api)\b/i.test(text);
  if(node&&service&&!/\b(?:electron|desktop)\b/i.test(text))return 'application';
  if(website&&!desktop)return 'website';
  if(python)return 'python';
  if(desktop)return 'desktop';
  if(service)return 'application';
  if(/\bhtml\b/i.test(text))return 'website';
  // A generic program, library, API or an ambiguous follow-up is not evidence
  // that the user requested either a browser site or an Electron application.
  return 'application';
}
export const requestedProjectType=inferRequestedProjectType;

/** Inspect conventional metadata and entry points without executing or creating anything. */
export async function inspectProjectType(folder){
  if(typeof folder!=='string'||!path.isAbsolute(folder))throw typeError('Project inspection requires an absolute folder path.');
  const rootInfo=await lstat(folder);
  if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())throw typeError('Project folder must be a regular directory, not a symbolic link or junction.');
  const evidence=[],entryPoints=[],seenEntries=new Set(),fileCache=new Map();
  async function regularFile(relative,{probe=false,allowDirectory=false}={}){
    const cacheKey=(probe?'probe:':allowDirectory?'main:':'strict:')+relative;
    if(fileCache.has(cacheKey))return fileCache.get(cacheKey);
    if(typeof relative!=='string'||!relative||path.isAbsolute(relative)||path.win32.isAbsolute(relative)||relative.includes('\\')||relative.split('/').some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw typeError('Project metadata contains an unsafe entry-point path.');
    let current=folder;const parts=relative.split('/');
    for(const [index,part] of parts.entries()){
      current=path.join(current,part);
      const info=await lstat(current).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(!info){fileCache.set(cacheKey,null);return null;}
      if(info.isSymbolicLink())throw typeError('Project metadata and entry points must not follow symbolic links or junctions: '+relative+'.');
      if(index<parts.length-1&&!info.isDirectory()){
        if(probe){fileCache.set(cacheKey,null);return null;}
        throw typeError('Project entry-point parent must be a regular directory: '+relative+'.');
      }
      if(index===parts.length-1&&!info.isFile()){
        if(probe||allowDirectory&&info.isDirectory()){fileCache.set(cacheKey,null);return null;}
        throw typeError('Project metadata or entry point must be a regular file: '+relative+'.');
      }
    }
    fileCache.set(cacheKey,current);return current;
  }
  const probeFile=relative=>regularFile(relative,{probe:true});
  async function jsonMetadata(relative){
    const filename=await regularFile(relative);if(!filename)return null;
    let result;try{result=JSON.parse(await readFile(filename,'utf8'));}catch{throw typeError('Project metadata contains invalid JSON: '+relative+'.');}
    if(!result||typeof result!=='object'||Array.isArray(result))throw typeError('Project metadata must contain a JSON object: '+relative+'.');
    return result;
  }
  async function entry(file,kind,source,{nodeMain=false}={}){
    if(typeof file!=='string'||!file)return;
    // Package declarations are data. Never resolve an absolute or escaping
    // declaration into the user's filesystem outside this project.
    let normalized=file.replace(/^\.\//,'');
    let exists=false;
    if(nodeMain){
      // Node's package main supports a file, an implicit CommonJS extension,
      // or a directory index. Inspect those files without loading any code.
      const rootMain=file==='.'||file==='./';
      normalized=rootMain?'index.js':normalized.replace(/\/$/,'');
      const candidates=rootMain?['index.js','index.json','index.node']:[normalized,...['.js','.json','.node'].map(extension=>normalized+extension),...['index.js','index.json','index.node'].map(name=>normalized+'/'+name)];
      for(const candidate of candidates)if(await regularFile(candidate,{allowDirectory:true})){normalized=candidate;exists=true;break;}
    }else exists=Boolean(await regularFile(normalized));
    if(!seenEntries.has(normalized)){seenEntries.add(normalized);entryPoints.push({file:normalized,kind,source,exists});}
  }
  const metadata=await jsonMetadata('vanta.project.json'),manifestPresent=metadata!==null;
  if(metadata&&!supported.has(metadata.projectType))throw typeError('Project manifest contains an invalid project type. Choose '+PROJECT_TYPES.join(', ')+'.');
  const pkg=await jsonMetadata('package.json');
  if(pkg?.main!==undefined){if(typeof pkg.main!=='string')throw typeError('package.json main must be a project-relative string.');await entry(pkg.main,'javascript-main','package.json#main',{nodeMain:true});}
  if(pkg?.bin!==undefined){
    if(typeof pkg.bin==='string')await entry(pkg.bin,'javascript-cli','package.json#bin');
    else if(pkg.bin&&typeof pkg.bin==='object'&&!Array.isArray(pkg.bin))for(const [name,file]of Object.entries(pkg.bin)){if(typeof file!=='string')throw typeError('package.json bin entries must be project-relative strings.');await entry(file,'javascript-cli','package.json#bin.'+name);}
    else throw typeError('package.json bin must be a string or object.');
  }
  if(metadata?.packaging?.entryPoint!==undefined){if(typeof metadata.packaging.entryPoint!=='string')throw typeError('Project packaging entry point must be a project-relative string.');await entry(metadata.packaging.entryPoint,'packaging-source','vanta.project.json#packaging.entryPoint');}
  const result=(projectType,kind,file,detail)=>({projectType,manifestPresent,entryPoints,evidence:[...evidence,{kind,...(file?{file}:{}),detail}]});
  if(metadata)return result(metadata.projectType,'explicit_manifest','vanta.project.json','The existing project explicitly declares its type.');
  evidence.push({kind:'optional_manifest_absent',file:'vanta.project.json',detail:'Optional Vanta metadata is absent; type is inferred from existing source and package declarations.'});
  const dependencyNames=new Set(['dependencies','devDependencies','optionalDependencies','peerDependencies'].flatMap(key=>pkg?.[key]&&typeof pkg[key]==='object'&&!Array.isArray(pkg[key])?Object.keys(pkg[key]):[]));
  if(dependencyNames.has('electron'))return result('desktop','electron_dependency','package.json','The package declares Electron. HTML assets are its application interface.');
  const serverFiles=['server.mjs','server.cjs','server.js','src/server.mjs','src/server.cjs','src/server.js','src/server.ts'];
  const servers=[];for(const file of serverFiles)if(await probeFile(file))servers.push(file);
  const sea=servers.includes('server.mjs')&&await probeFile('tools/unified-bootstrap.mjs')&&await probeFile('tools/build-unified.mjs');
  if(sea){await entry('server.mjs','node-server','existing source');await entry('tools/unified-bootstrap.mjs','node-sea-bootstrap','existing source');return result('application','node_sea','tools/unified-bootstrap.mjs','Existing Node server and SEA build sources identify a packaged application; public HTML is its interface.');}
  if(entryPoints.some(item=>item.kind==='javascript-cli'))return result('application','node_cli','package.json','The package declares a command-line entry point.');
  if(servers.length){for(const file of servers)await entry(file,'node-server','existing source');return result('application','node_server',servers[0],'A conventional Node server entry point exists. Browser assets do not convert it into a static website.');}
  const scripts=Object.entries(pkg?.scripts&&typeof pkg.scripts==='object'&&!Array.isArray(pkg.scripts)?pkg.scripts:{}).filter(([,command])=>typeof command==='string');
  const launchScripts=scripts.filter(([name])=>/^(?:start|dev|serve|server|cli)$/.test(name));
  const nodeLaunch=launchScripts.find(([,command])=>/^\s*(?:node(?:\.exe)?|nodejs|tsx|ts-node)\s+/i.test(command)&&!/(?:^|\s)--test(?:\s|$)/.test(command));
  if(nodeLaunch)return result('application','node_runtime_script','package.json#scripts.'+nodeLaunch[0],'A project launch script runs a Node application or CLI.');
  for(const file of ['main.py','setup.py'])if(await probeFile(file)){await entry(file,'python-main','existing source');return result('python','python_entry',file,'An existing Python program or package entry point identifies the project.');}
  if(await probeFile('pyproject.toml'))return result('python','python_metadata','pyproject.toml','Python project metadata exists.');
  if(await probeFile('index.html')){await entry('index.html','browser-document','existing source');return result('website','static_entry','index.html','A root browser document exists without a detected native, Node service or Python target.');}
  const frontend=launchScripts.concat(scripts.filter(([name])=>name==='build')).find(([,command])=>/^\s*(?:vite|next|nuxt|nuxi|astro|react-scripts|ng|svelte-kit)(?:\s|$)/i.test(command));
  if(frontend)return result('website','frontend_script','package.json#scripts.'+frontend[0],'A project script directly invokes a recognized browser application framework.');
  const framework=['next','nuxt','astro','react-scripts','@sveltejs/kit'].find(name=>dependencyNames.has(name));
  if(framework)return result('website','frontend_framework','package.json','The package declares the browser application framework '+framework+'.');
  return result('application','unknown',null,'No recognized target-specific metadata or entry point establishes a website, Python program or Electron application. Preserve and inspect this application source.');
}
