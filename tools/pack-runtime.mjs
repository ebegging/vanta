import {readdir,stat,readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';

const root=path.resolve(process.argv[2]||'');
const output=path.resolve(process.argv[3]||'runtime.pack.gz');
const files=[],buffers=[]; let offset=0;
async function walk(relative='',depth=0){
  if(depth>40)throw Error('Runtime nesting exceeds limit.');
  for(const entry of (await readdir(path.join(root,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    if(['.bin','.pnpm','.links','__dirlock','browsers','tools'].includes(entry.name))continue;
    const name=relative?relative+'/'+entry.name:entry.name;
    const full=path.join(root,...name.split('/')),info=await stat(full);
    if(info.isDirectory())await walk(name,depth+1);
    else if(info.isFile()){
      const bytes=await readFile(full);
      files.push({path:name,size:bytes.length,offset,sha256:createHash('sha256').update(bytes).digest('hex')});
      buffers.push(bytes);offset+=bytes.length;
    }
  }
}
await walk();
for(const required of ['node.exe','browser/chrome-win/headless_shell.exe','node_modules/playwright/package.json','node_modules/npm/bin/npm-cli.js','cloudflared.exe']){
  if(!files.some(file=>file.path===required))throw Error('Runtime is missing '+required);
}
const metadata=Buffer.from(JSON.stringify({format:'VANTA_RUNTIME_1',files}));
const prefix=Buffer.alloc(4);prefix.writeUInt32LE(metadata.length);
await mkdir(path.dirname(output),{recursive:true});
await writeFile(output,gzipSync(Buffer.concat([prefix,metadata,...buffers]),{level:6}));
console.log(JSON.stringify({output,files:files.length,unpackedBytes:offset,packedBytes:(await stat(output)).size}));
