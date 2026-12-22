import path from 'node:path';
import {readFile as readFileDefault,lstat,realpath} from 'node:fs/promises';
import {createRequire,isBuiltin} from 'node:module';

// The parser is already included in Vanta's pinned Playwright runtime. Never
// resolve a parser from a generated project's node_modules or execute its code.
const trustedRequire=createRequire(import.meta.url);
const functions=new Set(['FunctionExpression','ArrowFunctionExpression','ObjectMethod','FunctionDeclaration']);
const jsFile=/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/i;
const literal=node=>node?.type==='StringLiteral'||node?.type==='Literal'?typeof node.value==='string'?node.value:null:node?.type==='TemplateLiteral'&&!node.expressions.length?node.quasis.map(item=>item.value.cooked).join(''):null;
const property=node=>node&&!node.computed&&node.key?.type==='Identifier'?node.key.name:literal(node?.key??node?.property);
const member=node=>node&&!node.computed&&node.property?.type==='Identifier'?node.property.name:literal(node?.property);
const inside=(folder,file)=>{const relative=path.relative(folder,file);return !relative||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};

export async function inspectElectronProject({folder,runtimeRoot=process.env.VANTA_RUNTIME_ROOT,readFile:readSource=readFileDefault}={}){
  const errors=[],warnings=[],analyzedFiles=[],seenMessages=new Set();
  const result=()=>({checked:true,passed:errors.length===0,errors,warnings,analyzedFiles,scope:'Static dependency, literal IPC and exposed bridge checks only. No project code or application behavior was executed.'});
  const add=(list,code,file,message,node)=>{const value={code,file,message,...(node?.loc?.start?{line:node.loc.start.line,column:node.loc.start.column+1}:{})},key=JSON.stringify(value);if(!seenMessages.has(key)){seenMessages.add(key);list.push(value);}};
  if(typeof folder!=='string'||!path.isAbsolute(folder))throw new TypeError('Electron inspection requires an absolute project folder.');
  folder=await realpath(folder);
  let manifest;
  try{manifest=JSON.parse(await readSource(path.join(folder,'package.json'),'utf8'));}
  catch(error){add(errors,'ELECTRON_MANIFEST_INVALID','package.json','The package manifest could not be read: '+error.message);return result();}
  if(!manifest||typeof manifest!=='object'||Array.isArray(manifest)){add(errors,'ELECTRON_MANIFEST_INVALID','package.json','The package manifest must be a JSON object.');return result();}
  const declared=new Set([...Object.keys(manifest.dependencies||{}),...Object.keys(manifest.optionalDependencies||{}),...Object.keys(manifest.peerDependencies||{})]);
  const electronDeclared=declared.has('electron')||Object.hasOwn(manifest.devDependencies||{},'electron');
  if(!electronDeclared&&!Object.values(manifest.scripts||{}).some(value=>typeof value==='string'&&/(?:^|[\s;&|])electron(?:\s|$)/.test(value)))return {checked:false,passed:true,errors,warnings,analyzedFiles,scope:'The manifest does not identify an Electron application.'};
  let parser;
  try{
    if(!runtimeRoot||!path.isAbsolute(runtimeRoot))throw Error('Vanta runtime path is not configured.');
    parser=trustedRequire(path.join(runtimeRoot,'node_modules/playwright/lib/transform/babelBundle.js'));
    if(typeof parser.babelParse!=='function'||typeof parser.traverse!=='function')throw Error('The bundled JavaScript parser is unavailable.');
  }catch(error){add(warnings,'ELECTRON_ANALYSIS_UNAVAILABLE','package.json','Electron interface checks were not run: '+error.message);return {...result(),checked:false,passed:false};}
  const sources=new Map(),pending=[],roles=new Map(),handles=new Map(),listeners=new Map(),invokes=[],exposures=new Map(),bridgeCalls=[],bridgeGlobalDeclarations=[];
  let incompleteMain=false,dynamicHandle=false;
  async function safeFile(full){
    if(!inside(folder,full))return false;
    let current=folder;
    for(const part of path.relative(folder,full).split(path.sep).filter(Boolean)){
      current=path.join(current,part);const info=await lstat(current).catch(error=>{if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;});
      if(!info||info.isSymbolicLink())return false;
    }
    return (await lstat(full)).isFile();
  }
  async function resolveFile(from,specifier){
    if(typeof specifier!=='string'||specifier.includes('\0'))return null;
    const full=path.isAbsolute(specifier)?path.resolve(specifier):path.resolve(path.dirname(from),specifier);
    for(const candidate of [full,...(!path.extname(full)?['.js','.cjs','.mjs','.jsx','.ts','.tsx'].map(ext=>full+ext):[]),path.join(full,'index.js'),path.join(full,'index.cjs'),path.join(full,'index.mjs')])if(await safeFile(candidate))return candidate;
    return null;
  }
  const relative=full=>path.relative(folder,full).replaceAll(path.sep,'/');
  function enqueue(full,role,rendererModule=false){if(!full)return;const key=relative(full),context=role==='renderer'?role+':'+(rendererModule?'module':'classic'):role,set=roles.get(key)||new Set();if(set.has(context))return;set.add(context);roles.set(key,set);pending.push({full,role,rendererModule});}
  const main=await resolveFile(path.join(folder,'package.json'),manifest.main||'index.js');
  if(!main){add(errors,'ELECTRON_MAIN_MISSING','package.json','The Electron main entry does not resolve to an existing regular project file.');return result();}
  enqueue(main,'main');
  function imported(binding,name,scope,depth){
    if(!binding||depth>12)return null;
    const node=binding.path.node;
    if(['ImportSpecifier','ImportDefaultSpecifier','ImportNamespaceSpecifier'].includes(node.type)){
      const source=binding.path.parent.source?.value;
      if(source==='electron')return node.type==='ImportSpecifier'?'electron:'+String(node.imported.name||node.imported.value):'electron';
      if(source==='path'||source==='node:path')return node.type==='ImportSpecifier'?'path:'+String(node.imported.name||node.imported.value):'path';
      return null;
    }
    if(node.type!=='VariableDeclarator'||!binding.constant)return null;
    const initial=kind(node.init,binding.path.scope,depth+1);
    if(node.id.type==='Identifier')return initial;
    if(node.id.type==='ObjectPattern'){
      const prop=node.id.properties.find(item=>item.type==='ObjectProperty'&&(item.value?.name===name||item.value?.left?.name===name));
      if(!prop)return null;const key=property(prop);
      if(initial==='electron')return 'electron:'+key;
      if(initial==='path')return 'path:'+key;
      if(['electron:ipcMain','electron:ipcRenderer','electron:contextBridge'].includes(initial))return initial+':'+key;
      if(initial==='window')return 'bridge:'+key;
      if(initial?.startsWith('bridge:')&&!initial.slice(7).includes(':'))return initial+':'+key;
    }
    return null;
  }
  function kind(node,scope,depth=0){
    if(!node||depth>12)return null;
    if(['TSAsExpression','TSTypeAssertion','TSNonNullExpression','ChainExpression'].includes(node.type))return kind(node.expression,scope,depth+1);
    if(node.type==='Identifier'){
      const binding=scope.getBinding(node.name);
      if(binding)return imported(binding,node.name,scope,depth+1);
      return ['window','globalThis'].includes(node.name)?'window':null;
    }
    if(node.type==='CallExpression'&&node.callee.type==='Identifier'&&node.callee.name==='require'&&!scope.getBinding('require')){
      const source=literal(node.arguments[0]);return source==='electron'?'electron':['path','node:path'].includes(source)?'path':null;
    }
    if(['MemberExpression','OptionalMemberExpression'].includes(node.type)){
      const base=kind(node.object,scope,depth+1),key=member(node);if(!key)return null;
      if(['electron','path'].includes(base))return base+':'+key;
      if(['electron:ipcMain','electron:ipcRenderer','electron:contextBridge'].includes(base))return base+':'+key;
      if(base==='window')return 'bridge:'+key;
      if(base?.startsWith('bridge:')&&!base.slice(7).includes(':'))return base+':'+key;
    }
    return null;
  }
  function constant(node,scope,file,depth=0){
    if(!node||depth>12)return null;const text=literal(node);if(text!==null)return text;
    if(node.type==='Identifier'){
      if(node.name==='__dirname'&&!scope.getBinding('__dirname'))return path.dirname(file);
      const binding=scope.getBinding(node.name);if(binding?.constant&&binding.path.node.type==='VariableDeclarator'&&binding.path.node.id.type==='Identifier')return constant(binding.path.node.init,binding.path.scope,file,depth+1);
    }
    if(node.type==='BinaryExpression'&&node.operator==='+'){const left=constant(node.left,scope,file,depth+1),right=constant(node.right,scope,file,depth+1);if(left!==null&&right!==null)return left+right;}
    if(node.type==='CallExpression'&&['path:join','path:resolve'].includes(kind(node.callee,scope))){const values=node.arguments.map(value=>constant(value,scope,file,depth+1));if(values.every(value=>value!==null))return kind(node.callee,scope)==='path:join'?path.join(...values):path.resolve(path.dirname(file),...values);}
    return null;
  }
  function objectValue(node,scope,depth=0){
    if(node?.type==='ObjectExpression')return node;
    if(node?.type==='Identifier'&&depth<12){const binding=scope.getBinding(node.name);if(binding?.constant&&binding.path.node.type==='VariableDeclarator')return objectValue(binding.path.node.init,binding.path.scope,depth+1);}
    return null;
  }
  async function localReference(record,specifier,role,node,rendererModule=false){
    const file=await resolveFile(record.full,specifier);
    if(!file){if(role==='main')incompleteMain=true;add(warnings,'ELECTRON_LOCAL_REFERENCE_UNRESOLVED',relative(record.full),'A static local reference could not be inspected: '+specifier,node);return;}
    if(jsFile.test(file))enqueue(file,role,rendererModule);
    else if(/\.html?$/i.test(file)){
      let html;try{html=String(await readSource(file,'utf8'));}catch(error){add(warnings,'ELECTRON_RENDERER_UNREADABLE',relative(file),'Renderer HTML could not be read: '+error.message);return;}
      const cleaned=html.replace(/<!--[\s\S]*?-->/g,'');let index=0;
      for(const match of cleaned.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
        const src=match[1].match(/(?:^|\s)src\s*=\s*(["'])(.*?)\1/i)?.[2],typeMatch=match[1].match(/(?:^|\s)type\s*=\s*(?:(["'])(.*?)\1|([^\s>]+))/i),type=(typeMatch?.[2]??typeMatch?.[3]??'').trim().toLowerCase(),moduleScript=type==='module';
        if(type&&!moduleScript&&!/^(?:text|application)\/(?:java|ecma)script(?:\s*;|$)/.test(type))continue;
        if(src){if(/^(?:[a-z]+:|\/\/|#)/i.test(src)){add(warnings,'ELECTRON_REMOTE_RENDERER_UNCHECKED',relative(file),'A remote or non-project renderer script was not inspected.');continue;}const target=await resolveFile(file,src.split(/[?#]/)[0]);if(target&&jsFile.test(target))enqueue(target,'renderer',moduleScript);else add(warnings,'ELECTRON_RENDERER_UNRESOLVED',relative(file),'A renderer script could not be inspected: '+src);}
        else if(match[2].trim()){const virtual=relative(file)+'#script-'+(++index);sources.set(virtual,{source:match[2],full:file,virtual:true});pending.push({full:file,role:'renderer',rendererModule:moduleScript,key:virtual});}
      }
    }
  }
  while(pending.length){
    const record=pending.shift(),file=record.key||relative(record.full),references=[];
    let parsed=sources.get(file);
    if(!parsed?.ast){
      let source=parsed?.source;
      try{source??=String(await readSource(record.full,'utf8'));parsed={...parsed,full:record.full,source,ast:parser.babelParse(source,record.full,true)};sources.set(file,parsed);analyzedFiles.push(file);}
      catch(error){add(errors,'ELECTRON_SOURCE_PARSE_FAILED',file,'Static inspection could not parse this source: '+error.message);continue;}
    }
    // Babel's shared parser defaults to module grammar, so use the actual HTML
    // script mode (plus explicit ESM syntax), not that parser default, to decide
    // whether a declaration binds in the renderer's global lexical environment.
    const body=parsed.ast.program?.body||parsed.ast.body||[],moduleSource=record.rendererModule||body.some(node=>/^Import|^Export/.test(node.type));
    if(record.role==='renderer'&&!moduleSource)for(const node of body){
      const declarations=node.type==='VariableDeclaration'&&['let','const'].includes(node.kind)?node.declarations.flatMap(item=>bindingNames(item.id)):node.type==='ClassDeclaration'&&node.id?[node.id]:[];
      for(const identifier of declarations)bridgeGlobalDeclarations.push({name:identifier.name,file,node:identifier});
    }
    parser.traverse(parsed.ast,{
      ImportDeclaration(p){if(p.node.importKind!=='type'&&!(p.node.specifiers.length&&p.node.specifiers.every(value=>value.importKind==='type')))dependency(p.node.source.value,p.node,p);},
      ExportNamedDeclaration(p){if(p.node.source&&p.node.exportKind!=='type')dependency(p.node.source.value,p.node,p);},
      ExportAllDeclaration(p){if(p.node.exportKind!=='type')dependency(p.node.source.value,p.node,p);},
      NewExpression(p){
        if(record.role!=='main'||kind(p.node.callee,p.scope)!=='electron:BrowserWindow')return;
        const config=objectValue(p.node.arguments[0],p.scope),web=config?.properties.find(value=>property(value)==='webPreferences'),preferences=objectValue(web?.value,p.scope),preload=preferences?.properties.find(value=>property(value)==='preload');
        if(preload){const source=constant(preload.value,p.scope,record.full);if(source!==null)references.push({specifier:source,role:'preload',node:preload});else add(warnings,'ELECTRON_DYNAMIC_PRELOAD',file,'A dynamic preload path could not be inspected.',preload);}
      },
      CallExpression(p){
        const node=p.node,callee=kind(node.callee,p.scope),name=member(node.callee);
        if(node.callee.type==='Identifier'&&node.callee.name==='require'&&!p.scope.getBinding('require')||node.callee.type==='Import'){
          const source=constant(node.arguments[0],p.scope,record.full);if(source!==null)dependency(source,node,p);else{if(record.role==='main')incompleteMain=true;add(warnings,'ELECTRON_DYNAMIC_IMPORT',file,'A dynamic module reference could not be inspected.',node);}
        }
        if(record.role==='main'&&name==='loadFile'){const source=constant(node.arguments[0],p.scope,record.full);if(source!==null)references.push({specifier:source,role:'renderer',node});else add(warnings,'ELECTRON_DYNAMIC_RENDERER',file,'A dynamic renderer path could not be inspected.',node);}
        if(record.role==='main'&&['electron:ipcMain:handle','electron:ipcMain:handleOnce','electron:ipcMain:on','electron:ipcMain:once'].includes(callee)){
          const channel=constant(node.arguments[0],p.scope,record.full),handler=callee.endsWith(':handle')||callee.endsWith(':handleOnce');
          if(channel===null){if(handler)dynamicHandle=true;add(warnings,'ELECTRON_DYNAMIC_IPC_CHANNEL',file,'A dynamic main-process IPC channel could not be matched statically.',node);}
          else(handler?handles:listeners).set(channel,{file,node});
          const callback=p.get('arguments.1');if(callback?.node&&functions.has(callback.node.type))callback.traverse({MemberExpression(eventPath){if(eventPath.node.object.type==='Identifier'&&eventPath.node.object.name==='event'&&['reply','sender','returnValue'].includes(member(eventPath.node))&&!eventPath.scope.getBinding('event'))add(errors,'ELECTRON_IPC_EVENT_UNBOUND',file,'This IPC callback references event without declaring or capturing it. Add its event parameter or use its actual declared parameter.',eventPath.node);}});
        }
        if(record.role!=='main'&&callee==='electron:ipcRenderer:invoke'){
          const channel=constant(node.arguments[0],p.scope,record.full);if(channel===null)add(warnings,'ELECTRON_DYNAMIC_IPC_CHANNEL',file,'A dynamic renderer invoke channel could not be matched statically.',node);else invokes.push({channel,file,node});
        }
        if(record.role==='preload'&&callee==='electron:contextBridge:exposeInMainWorld'){
          const bridge=constant(node.arguments[0],p.scope,record.full),object=objectValue(node.arguments[1],p.scope);
          if(bridge===null||!object){add(warnings,'ELECTRON_DYNAMIC_BRIDGE',file,'A dynamic exposed bridge interface could not be inspected.',node);return;}
          const previous=exposures.get(bridge)||{methods:new Set(),complete:true,files:new Set()};previous.files.add(file);
          // A literal property name establishes that an interface member exists.
          // Imported/returned values may be callable; do not guess their types.
          for(const value of object.properties){const key=property(value);if(value.type==='SpreadElement'||!key){previous.complete=false;continue;}previous.methods.add(key);}
          exposures.set(bridge,previous);
        }
        if(record.role==='renderer'&&callee?.startsWith('bridge:')){const parts=callee.split(':');if(parts.length===3)bridgeCalls.push({bridge:parts[1],method:parts[2],file,node});}
      }
    });
    function dependency(specifier,node,p){
      if(specifier.startsWith('.')||path.isAbsolute(specifier)){references.push({specifier,role:record.role,node,rendererModule:record.role==='renderer'});return;}
      if(isBuiltin(specifier)||specifier==='electron'||specifier.startsWith('electron/'))return;
      if(specifier.startsWith('#')){add(warnings,'ELECTRON_PACKAGE_IMPORT_UNCHECKED',file,'Package import-map reference needs its own resolution check: '+specifier,node);return;}
      const name=specifier.startsWith('@')?specifier.split('/').slice(0,2).join('/'):specifier.split('/')[0];
      if(!declared.has(name))add(errors,'ELECTRON_RUNTIME_DEPENDENCY_UNDECLARED',file,'Runtime module "'+name+'" is imported but is absent from dependencies, optionalDependencies and peerDependencies. Declare it before packaging; an installed or dev-only copy does not guarantee it ships.',node);
    }
    for(const reference of references)await localReference(record,reference.specifier,reference.role,reference.node,reference.rendererModule);
  }
  for(const value of invokes)if(!handles.has(value.channel)){
    const uncertain=dynamicHandle||incompleteMain,list=uncertain?warnings:errors,hasListener=listeners.has(value.channel);
    add(list,hasListener?'ELECTRON_IPC_INVOKE_ON_MISMATCH':'ELECTRON_IPC_HANDLER_MISSING',value.file,'ipcRenderer.invoke("'+value.channel+'") needs ipcMain.handle/handleOnce for the same channel. '+(hasListener?'An ipcMain.on/once listener does not return an invoke result.':'No matching literal handle registration was found in the inspected main-process files.')+(uncertain?' Dynamic or unresolved main-process code requires review.':''),value.node);
  }
  for(const value of bridgeCalls){const bridge=exposures.get(value.bridge);if(bridge&&!bridge.methods.has(value.method))add(bridge.complete?errors:warnings,'ELECTRON_BRIDGE_METHOD_MISSING',value.file,'Renderer calls '+value.bridge+'.'+value.method+'(), but that callable method is not present in the inspected preload exposure.'+(!bridge.complete?' An unresolved bridge spread needs review.':''),value.node);}
  for(const value of bridgeGlobalDeclarations)if(exposures.has(value.name))add(errors,'ELECTRON_BRIDGE_GLOBAL_REDECLARATION',value.file,'This classic renderer script declares a top-level lexical binding named "'+value.name+'", which conflicts with the non-configurable global exposed by contextBridge. Use a differently named local alias such as bridge = window.'+value.name+', or a module/local function scope.',value.node);
  return result();
}

function bindingNames(node){
  if(!node)return [];
  if(node.type==='Identifier')return [node];
  if(node.type==='AssignmentPattern')return bindingNames(node.left);
  if(node.type==='RestElement')return bindingNames(node.argument);
  if(node.type==='ObjectPattern')return node.properties.flatMap(value=>bindingNames(value.type==='RestElement'?value.argument:value.value));
  if(node.type==='ArrayPattern')return node.elements.flatMap(bindingNames);
  return [];
}
