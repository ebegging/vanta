// Native SEA rebuild wrapper; the uploaded PE-editing helper is retained as legacy-rebuild-exe.mjs.
import {readdir,stat,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cache=path.join(root,'.vanta-runtime');
let node=process.execPath;
for(const entry of await readdir(cache).catch(()=>[])){
  const candidate=path.join(cache,entry,'node.exe');
  if(entry.startsWith('runtime-')&&(await stat(candidate).catch(()=>null))?.isFile()){node=candidate;break;}
}
const updates=path.join(cache,'updates');await mkdir(updates,{recursive:true});
const output=path.join(updates,'Vanta Unified.exe');
execFileSync(node,[path.join(root,'tools','build-unified.mjs'),'--node',node,'--output',output],{stdio:'inherit',windowsHide:true});
console.log('Staged update: '+output+'\nAfter closing Vanta, replace the main Vanta Unified.exe with this file.');
