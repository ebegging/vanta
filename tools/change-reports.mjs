import {mkdir, readFile, writeFile, rename, readdir, lstat, open} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';

const ignored = new Set(['.git','node_modules','.vanta-runtime','.venv','venv','__pycache__','.next','dist','build','.cache']);
const sensitive = name => /^(?:\.env(?:\..*)?|credentials?(?:[.-].*)?|secrets?(?:[.-].*)?|id_rsa|id_ed25519|\.npmrc|\.pypirc)$/i.test(name) || /\.(?:pem|key|pfx|p12)$/i.test(name);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, file) => {const rel=path.relative(root,file);return !rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));};
const lines = text => {const result=text.replaceAll('\r\n','\n').split('\n');if(result.at(-1)==='')result.pop();return result;};
const now = () => new Date().toISOString();

/** Exact line edit script. Large replacements use a valid, explicitly non-minimal block diff. */
export function lineDiff(before, after) {
  if(before.length+after.length>512*1024||(before.match(/\n/g)?.length||0)+(after.match(/\n/g)?.length||0)>20000)return {unavailable:'Inline diff budget exceeded; content hashes still establish the file change.'};
  const a=lines(before),b=lines(after);let start=0,end=0;
  while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
  const x=a.slice(start,a.length-end),y=b.slice(start,b.length-end),ops=[];
  const minimal=(x.length+1)*(y.length+1)<=1000000;
  if(minimal){
    const width=y.length+1,table=new Uint32Array((x.length+1)*width);
    for(let i=x.length-1;i>=0;i--)for(let j=y.length-1;j>=0;j--)table[i*width+j]=x[i]===y[j]?1+table[(i+1)*width+j+1]:Math.max(table[(i+1)*width+j],table[i*width+j+1]);
    let i=0,j=0;while(i<x.length||j<y.length){
      if(i<x.length&&j<y.length&&x[i]===y[j]){ops.push([' ',x[i++]]);j++;}
      else if(i<x.length&&(j===y.length||table[(i+1)*width+j]>=table[i*width+j+1]))ops.push(['-',x[i++]]);
      else ops.push(['+',y[j++]]);
    }
  }else{for(const line of x)ops.push(['-',line]);for(const line of y)ops.push(['+',line]);}
  const added=ops.filter(([kind])=>kind==='+').length,removed=ops.filter(([kind])=>kind==='-').length;
  const all=[...a.slice(Math.max(0,start-3),start).map(line=>[' ',line]),...ops,...a.slice(a.length-end,a.length-end+3).map(line=>[' ',line])];
  let oldLine=Math.max(0,start-3),newLine=oldLine;
  const numbered=all.map(([kind,text])=>({kind,text,oldLine:kind==='+'?null:++oldLine,newLine:kind==='-'?null:++newLine}));
  const visible=[];
  for(let i=0;i<numbered.length;){if(numbered[i].kind!==' '){visible.push(numbered[i++]);continue;}let j=i;while(j<numbered.length&&numbered[j].kind===' ')j++;if(j-i>6){visible.push(...numbered.slice(i,i+3),{kind:'…',text:(j-i-6)+' unchanged lines'},...numbered.slice(j-3,j));}else visible.push(...numbered.slice(i,j));i=j;}
  return {added,removed,lines:visible,minimal,lineEndingChanged:before.includes('\r\n')!==after.includes('\r\n'),finalNewlineChanged:before.endsWith('\n')!==after.endsWith('\n')};
}

export function recordedChecks(owner={}) {
  const actions=owner.actions||[],commands=[];
  for(const action of actions){
    if(!action.testReport&&!['command','check'].includes(action.kind)&&!['site_task','site_check','python_run'].includes(action.tool))continue;
    commands.push({tool:action.tool,role:action.agentRole||null,script:action.script||null,status:action.error||action.success===false?'failed':action.running?'running':action.success===true?'completed':'unverified',exitCode:action.exitCode??null,testReport:action.testReport||null,error:action.error||null,commandLogId:action.commandLogId||null});
  }
  return {commands,validation:owner.validation||owner.originalFiles?.validation||null,actionIssues:actions.filter(a=>a.success===false||a.error||a.recoverable===true).map(a=>({tool:a.tool,role:a.agentRole||null,error:a.error||a.detail||a.status||'Incomplete action'})),unresolved:owner.pendingToolActions||null,taskError:owner.error||null};
}

/** Private, task-scoped net changes. Never used as model context or proof of authorship. */
export function createChangeReports({directory,maxFiles=20000,maxFileBytes=2*1024*1024,maxTextBytes=32*1024*1024,maxHashBytes=64*1024*1024,maxTotalHashBytes=256*1024*1024}={}) {
  const pending=new Map();
  const filename=id=>{if(!/^[a-f0-9-]{36}$/i.test(id||''))throw Error('Invalid change report id');return path.join(directory,id+'.json');};
  async function save(record){await mkdir(directory,{recursive:true});const file=filename(record.id),temp=file+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(record),{mode:0o600});await rename(temp,file);}
  async function load(id){return JSON.parse(await readFile(filename(id),'utf8'));}
  async function scan(roots){
    const files={},warnings=[],excluded=[],unknown=[];let visited=0,textBytes=0,hashedBytes=0,limited=false;
    async function walk(file){
      if(limited)return;
      if(!path.relative(path.resolve(file),path.resolve(directory))){excluded.push({path:file,reason:'Private change-report storage; never included in its own snapshots'});return;}
      if(++visited>maxFiles){limited=true;warnings.push('Inventory limit reached; unseen files are not classified as created or deleted.');return;}
      let encountered=false;
      try{
        const info=await lstat(file);
        encountered=true;
        if(info.isSymbolicLink()){excluded.push({path:file,reason:'Symbolic link or junction; target not followed'});return;}
        if(info.isDirectory()){
          if(ignored.has(path.basename(file).toLowerCase())){excluded.push({path:file,reason:'Dependency, cache, build output or version-control directory'});return;}
          for(const name of (await readdir(file)).sort())await walk(path.join(file,name));return;
        }
        if(!info.isFile()){excluded.push({path:file,reason:'Not a regular file'});return;}
        const item={size:info.size,mtime:info.mtimeMs};files[file]=item;
        if(sensitive(path.basename(file))){item.omitted='Credential/private-key filename: content and digest not stored';return;}
        if(info.size>maxHashBytes||hashedBytes+info.size>maxTotalHashBytes){item.omitted='Hash budget: metadata only, content changes unverified';return;}
        const handle=await open(file,'r');
        try{
          const opened=await handle.stat(),current=await lstat(file);
          if(current.isSymbolicLink()||opened.ino!==info.ino||opened.dev!==info.dev||current.ino!==info.ino)throw Error('File identity changed during snapshot');
          const digest=createHash('sha256'),chunks=[];let size=0;const buffer=Buffer.alloc(65536),capture=info.size<=maxFileBytes&&textBytes+info.size<=maxTextBytes;
          for(;;){const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;size+=bytesRead;if(size>maxHashBytes)throw Error('File grew beyond snapshot budget');digest.update(buffer.subarray(0,bytesRead));if(capture)chunks.push(Buffer.from(buffer.subarray(0,bytesRead)));}
          const final=await handle.stat();if(final.size!==info.size||final.mtimeMs!==info.mtimeMs||size!==info.size)throw Error('File changed during snapshot');
          item.sha256=digest.digest('hex');hashedBytes+=size;
          if(capture){const bytes=Buffer.concat(chunks);try{if(bytes.includes(0))throw Error('binary');item.text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);textBytes+=size;}catch{item.omitted='Binary or non-UTF-8 content: hash comparison only';}}
          else item.omitted='Text snapshot budget: hash comparison only';
        }finally{await handle.close();}
      }catch(error){if(error.code==='ENOENT'&&!encountered)return;delete files[file];unknown.push(file);warnings.push(file+': '+error.message);}
    }
    for(const root of roots)await walk(root);
    return {files,warnings,excluded,unknown,limited,capturedAt:now()};
  }
  const summary=record=>({id:record.id,status:record.status,startedAt:record.startedAt,finishedAt:record.finishedAt||null,files:record.changes?.length||0,added:record.changes?.reduce((n,f)=>n+(f.diff?.added||0),0)||0,removed:record.changes?.reduce((n,f)=>n+(f.diff?.removed||0),0)||0,unmeasuredFiles:record.changes?.filter(file=>!file.diff).length||0,incomplete:record.status==='partial'||record.status==='unavailable',pendingJobs:record.pendingJobs||[],delegatedJobs:record.delegatedJobs||[]});
  async function begin(roots){
    roots=[...new Set(roots.filter(root=>typeof root==='string'&&path.isAbsolute(root)).map(root=>path.resolve(root)))];
    roots=roots.filter((root,index,all)=>!all.some((other,otherIndex)=>otherIndex!==index&&inside(other,root)&&(!inside(root,other)||otherIndex<index)));
    const record={id:randomUUID(),startedAt:now(),status:'capturing',roots,before:await scan(roots)};await save(record);return summary(record);
  }
  async function addRoots(id,roots){
    const record=await load(id);
    for(const root of roots.filter(value=>typeof value==='string'&&path.isAbsolute(value)).map(value=>path.resolve(value))){
      if(record.roots.some(parent=>inside(parent,root)))continue;
      const extra=await scan([root]);
      // An enlarged scope cannot rewrite an earlier baseline for its already watched children.
      for(const file of Object.keys(extra.files))if(record.roots.some(parent=>inside(parent,file)))delete extra.files[file];
      Object.assign(record.before.files,extra.files);for(const key of ['warnings','excluded','unknown'])record.before[key].push(...extra[key]);record.before.limited||=extra.limited;record.roots.push(root);
    }
    await save(record);return summary(record);
  }
  async function finish(id,{owner=null,pendingJobs=[]}={}){
    const previous=pending.get(id)||Promise.resolve();
    const operation=previous.catch(()=>{}).then(async()=>{
      const record=await load(id),after=await scan(record.roots),before=record.before,changes=[];
      for(const file of new Set([...Object.keys(before.files),...Object.keys(after.files)])){
        const a=before.files[file],b=after.files[file];
        const unknown=(snapshot,file)=>snapshot.limited||snapshot.unknown.some(root=>inside(root,file))||snapshot.excluded.some(item=>inside(item.path,file));
        const uncertain=(!a&&unknown(before,file))||(!b&&unknown(after,file));
        if(a&&b&&(a.sha256&&a.sha256===b.sha256||!a.sha256&&!b.sha256&&a.size===b.size&&a.mtime===b.mtime))continue;
        const item={path:file,status:uncertain?'unverified':!a?'created':!b?'deleted':a.sha256&&b.sha256?'modified':'metadata_changed',beforeHash:a?.sha256||null,afterHash:b?.sha256||null,beforeBytes:a?.size??null,afterBytes:b?.size??null};
        if(!uncertain&&(!a||typeof a.text==='string')&&(!b||typeof b.text==='string')){const diff=lineDiff(a?.text||'',b?.text||'');if(diff.unavailable)item.note=diff.unavailable;else item.diff=diff;}
        else item.note=uncertain?'Snapshot incomplete: creation/deletion cannot be established':b?.omitted||a?.omitted||'Content unavailable';
        changes.push(item);
      }
      record.changes=changes;record.finishedAt=now();record.pendingJobs=pendingJobs;if(owner){record.evidence=recordedChecks(owner);record.delegatedJobs=(owner.codingJobs||[]).map(job=>job.id);}
      record.coverage={roots:record.roots,excluded:[...before.excluded,...after.excluded].filter((x,i,a)=>a.findIndex(y=>y.path===x.path)===i),warnings:[...before.warnings,...after.warnings],metadataOnly:[...new Set([...Object.entries(before.files),...Object.entries(after.files)].filter(([,v])=>v.omitted).map(([name])=>name))],beforeFiles:Object.keys(before.files).length,afterFiles:Object.keys(after.files).length};
      record.status=pendingJobs.length?'provisional':before.limited||after.limited||record.coverage.warnings.length?'partial':'complete';
      await save(record);return summary(record);
    });pending.set(id,operation);try{return await operation;}finally{if(pending.get(id)===operation)pending.delete(id);}
  }
  async function view(id){const record=await load(id);return { ...summary(record),roots:record.roots,changes:record.changes||[],coverage:record.coverage||null,evidence:record.evidence||null,note:'Net changes observed in the listed roots between snapshots, including script and agent edits. Concurrent external edits cannot be attributed. Reverted/transient changes and files outside these roots are not tracked. Command success alone is not proof of passing tests.'};}
  return {begin,addRoots,finish,view};
}
