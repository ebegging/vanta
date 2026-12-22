import {readFile,writeFile,readdir,mkdir,stat,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const args=process.argv.slice(2), option=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const root=path.resolve(option('--source-root',path.dirname(path.dirname(fileURLToPath(import.meta.url)))));
const node=path.resolve(option('--node',process.execPath));
const runtime=path.resolve(option('--runtime-pack',path.join(root,'runtime.pack.gz')));
const output=path.resolve(option('--output',path.join(root,'Vanta Unified.exe')));
const buildDir=process.env.VANTA_BUILD_DIR ? path.resolve(process.env.VANTA_BUILD_DIR) : await mkdtemp(path.join(os.tmpdir(),'vanta-build-'));
await mkdir(buildDir,{recursive:true});
const assets={},sources=[];
async function walk(relative=''){
  for(const entry of (await readdir(path.join(root,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    if(['data','projects','imports','preserved','node_modules','.vanta-runtime','.build'].includes(entry.name)||entry.name.startsWith('.'))continue;
    const name=relative?relative+'/'+entry.name:entry.name,full=path.join(root,...name.split('/'));
    if(entry.isDirectory())await walk(name);
    else if(entry.isFile()&&/\.(mjs|js|css|html|svg|json|md|txt|cmd|ps1|py|yaml|yml)$|^Modelfile[.]/i.test(entry.name)){
      const bytes=await readFile(full);
      sources.push({path:name,sha256:createHash('sha256').update(bytes).digest('hex')});assets['source/'+name]=full;
    }
  }
}
await walk();
const runtimeSha256=createHash('sha256').update(await readFile(runtime)).digest('hex');
const buildId=createHash('sha256').update(JSON.stringify(sources)+runtimeSha256).digest('hex').slice(0,20);
const manifest={name:'Vanta Unified',format:1,buildId,runtimeSha256,sources};
const manifestPath=path.join(buildDir,'source-manifest.json');await writeFile(manifestPath,JSON.stringify(manifest,null,2));
assets['source-manifest.json']=manifestPath;assets['runtime.pack.gz']=runtime;
for(const name of ['index.html','integrations.js','integrations.css','noca.js','app.js','teams.js','research.js','activity.js','activity.css','project-hub.js','project-hub.css','codex-continuation.js','codex-continuation.css','styles.css','favicon.svg'])assets[name]=path.join(root,'public',name);
const config={main:path.join(root,'tools','unified-bootstrap.mjs'),mainFormat:'module',output,disableExperimentalSEAWarning:true,useCodeCache:false,execArgvExtension:'none',assets};
const configPath=path.join(buildDir,'sea-config.json');await writeFile(configPath,JSON.stringify(config,null,2));
if(!args.includes('--prepare-only'))execFileSync(node,['--build-sea='+configPath],{stdio:'inherit',windowsHide:true});
console.log(JSON.stringify({output,buildId,sources:sources.length,runtimeSha256,config:configPath}));
