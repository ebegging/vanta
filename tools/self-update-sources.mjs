import {readFile,writeFile,readdir,mkdir,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';

const excluded=new Set(['data','projects','imports','preserved','node_modules','.vanta-runtime','.build']);
const bundled=name=>/\.(mjs|js|css|html|svg|json|md|txt|cmd|ps1|py|yaml|yml)$|^Modelfile[.]/i.test(name)||['requirements.lock','requirements-windows.lock','browser-safe.toml'].includes(name);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function sourcePath(root,name){
  if(typeof name!=='string'||!name||name.includes('\\')||path.isAbsolute(name)||name.split('/').some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw Error('Invalid source manifest path.');
  return path.join(root,...name.split('/'));
}
export function validateSourceManifest(manifest){
  if(!Array.isArray(manifest)||!manifest.length)throw Error('A complete source manifest is required. Run a new self-improvement task.');
  const seen=new Set();
  for(const item of manifest){sourcePath('.',item?.path);if(seen.has(item.path)||!/^[a-f0-9]{64}$/.test(item.sha256||''))throw Error('Invalid or duplicate source manifest entry.');seen.add(item.path);}
  if(!seen.has('server.mjs')||!seen.has('package.json'))throw Error('The source manifest omits Vanta entry points. Run a new self-improvement task.');
  return manifest;
}
/** Same source-file policy and ordering as the unified builder; never copies user data/runtime. */
export async function collectSelfUpdateSources(root,{copyTo=null,signal}={}){
  if(!path.isAbsolute(root)||copyTo&&!path.isAbsolute(copyTo))throw Error('Source snapshot roots must be absolute.');
  const base=await lstat(root);if(!base.isDirectory()||base.isSymbolicLink())throw Error('Source root must be an ordinary directory.');
  const sources=[];
  async function walk(relative=''){
    for(const entry of (await readdir(path.join(root,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      signal?.throwIfAborted();if(excluded.has(entry.name)||entry.name.startsWith('.'))continue;
      const name=relative?relative+'/'+entry.name:entry.name,full=sourcePath(root,name);
      if(entry.isSymbolicLink())throw Error('Source snapshots cannot follow links: '+name);
      if(entry.isDirectory())await walk(name);
      else if(entry.isFile()&&bundled(entry.name)){
        const info=await lstat(full);if(!info.isFile()||info.isSymbolicLink())throw Error('Source changed type during snapshot: '+name);
        const bytes=await readFile(full);sources.push({path:name,sha256:hash(bytes)});
        if(copyTo){const destination=sourcePath(copyTo,name);await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,bytes,{flag:'wx'});}
      }
    }
  }
  await walk();return validateSourceManifest(sources);
}
/** Compare the entire bundle set. Editable source changes are explicit; tests/context remain immutable. */
export async function verifySelfUpdateSources(root,manifest,{editable=[]}={}){
  validateSourceManifest(manifest);const current=await collectSelfUpdateSources(root),expected=new Map(manifest.map(item=>[item.path,item.sha256])),allowed=new Set(editable);
  const actual=new Map(current.map(item=>[item.path,item.sha256]));
  for(const name of expected.keys())if(!actual.has(name))throw Error('Source snapshot is missing '+name+'. Run a new self-improvement task.');
  for(const [name,digest] of actual){if(!expected.has(name))throw Error('Unreviewed source file appeared: '+name+'. Run a new self-improvement task.');if(!allowed.has(name)&&digest!==expected.get(name))throw Error('Source changed since the reviewed snapshot: '+name+'. Newer work and read-only tests were preserved.');}
  return current;
}
export function updatedSourceManifest(manifest,hashes){
  validateSourceManifest(manifest);const result=manifest.map(item=>({...item,sha256:hashes[item.path]??item.sha256}));validateSourceManifest(result);return result;
}
/** A zero-exit test command is insufficient: require actual non-skipped passing TAP tests. */
export function passingTestTotals(stdout){
  const count=name=>{const matches=[...String(stdout).matchAll(new RegExp('^# '+name+' (\\d+)\\r?$','gm'))];if(matches.length!==1)throw Error('Test output lacks one verifiable '+name+' total.');return Number(matches[0][1]);};
  const result={tests:count('tests'),passed:count('pass'),failed:count('fail'),cancelled:count('cancelled'),skipped:count('skipped')};
  if(!result.tests||result.passed!==result.tests||result.failed||result.cancelled||result.skipped)throw Error('Self-update tests did not all run and pass: '+JSON.stringify(result));return result;
}
