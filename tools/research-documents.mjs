import {lstat,realpath,open} from 'node:fs/promises';
import path from 'node:path';

const PROJECT=/^[a-z0-9][a-z0-9-]{0,49}$/;
const DOCUMENT=/^[a-f0-9]{20}$/;
const FILE=/^docs\/([a-f0-9]{20})\.md$/;
const key=value=>process.platform==='win32'?value.toLowerCase():value;
const samePath=(a,b)=>key(path.resolve(a))===key(path.resolve(b));
const failure=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
const identity=info=>`${info.dev}:${info.ino}`;

function reference(project,documentId){
  if(typeof project!=='string'||!PROJECT.test(project))throw failure('RESEARCH_INVALID_PROJECT','Research project must be a lowercase slug of up to 50 letters, digits or hyphens.');
  if(typeof documentId!=='string'||!DOCUMENT.test(documentId))throw failure('RESEARCH_INVALID_DOCUMENT_ID','Use the exact 20-character lowercase documentId returned by research_scrape or research_lookup, not a file path.');
  return {project,documentId,file:`docs/${documentId}.md`,stored:`data/projects/${project}/docs/${documentId}.md`,namespace:'research'};
}

async function existingInfo(full,label){
  try{return await lstat(full);}
  catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')throw failure('RESEARCH_STORAGE_MISSING',`${label} does not exist. Saved research was not created or has been moved; no directory or replacement file was created.`,404);throw error;}
}

async function directories(root,relativeParts=[]){
  let current=root;
  const rootInfo=await existingInfo(current,'Research data directory');
  if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory())throw failure('RESEARCH_STORAGE_UNSAFE','Research data directory must be an ordinary directory, not a link or junction.',409);
  const canonicalRoot=await realpath(root);
  for(const part of relativeParts){
    current=path.join(current,part);
    const info=await existingInfo(current,'Saved research directory');
    if(info.isSymbolicLink()||!info.isDirectory())throw failure('RESEARCH_STORAGE_UNSAFE','Saved research directories must not be links or junctions.',409);
    const expected=path.join(canonicalRoot,...path.relative(root,current).split(path.sep));
    if(!samePath(await realpath(current),expected))throw failure('RESEARCH_STORAGE_UNSAFE','Saved research directory resolves outside its declared location.',409);
  }
  return {canonicalRoot,folder:current};
}

async function boundFile(root,parts,label){
  const parents=parts.slice(0,-1),full=path.join(root,...parts);
  const beforeParents=await directories(root,parents);
  const before=await existingInfo(full,label);
  if(before.isSymbolicLink()||!before.isFile()||before.nlink!==1)throw failure('RESEARCH_STORAGE_UNSAFE',`${label} must be an ordinary file without symbolic or hard links.`,409);
  const expected=path.join(beforeParents.canonicalRoot,...parts);
  if(!samePath(await realpath(full),expected))throw failure('RESEARCH_STORAGE_UNSAFE',`${label} resolves outside its declared location.`,409);
  const handle=await open(full,'r');
  try{
    const opened=await handle.stat();
    if(!opened.isFile()||opened.nlink!==1||identity(opened)!==identity(before))throw failure('RESEARCH_STORAGE_CHANGED',`${label} changed while opening it. Retry research_lookup before reading again.`,409);
    const bytes=await handle.readFile();
    const after=await handle.stat(),afterParents=await directories(root,parents),named=await existingInfo(full,label);
    if(!samePath(beforeParents.canonicalRoot,afterParents.canonicalRoot)||named.isSymbolicLink()||!named.isFile()||named.nlink!==1||identity(named)!==identity(opened)||identity(after)!==identity(opened)||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs||!samePath(await realpath(full),expected))throw failure('RESEARCH_STORAGE_CHANGED',`${label} changed during the read. No stale document was returned.`,409);
    return bytes;
  }finally{await handle.close();}
}

function decode(bytes,label){
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{throw failure('RESEARCH_INVALID_UTF8',`${label} is not valid UTF-8 text.`,422);}
}

function validIndex(bytes){
  let rows;
  try{rows=JSON.parse(decode(bytes,'Saved research index'));}
  catch(error){if(error.code==='RESEARCH_INVALID_UTF8')throw error;throw failure('RESEARCH_INDEX_CORRUPT','Saved research index contains invalid JSON; it was not replaced or treated as an empty index.',422);}
  if(!Array.isArray(rows))throw failure('RESEARCH_INDEX_CORRUPT','Saved research index must be an array of document chunks.',422);
  for(const row of rows){
    const file=typeof row?.file==='string'?FILE.exec(row.file):null;
    const suffix=typeof row?.id==='string'&&file?row.id.slice(file[1].length+1):'';
    let url;
    try{url=typeof row?.url==='string'?new URL(row.url):null;}catch{}
    if(!row||typeof row!=='object'||Array.isArray(row)||!file||typeof row.id!=='string'||!row.id.startsWith(file[1]+':')||!/^\d+$/.test(suffix)||!Number.isSafeInteger(Number(suffix))||typeof row.title!=='string'||!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)throw failure('RESEARCH_INDEX_CORRUPT','Saved research index contains an invalid document reference or source metadata.',422);
  }
  return rows;
}

/** Read one indexed local research artifact. This never creates folders or fetches a URL. */
export async function readResearchDocument({dataDir,project,documentId}={}){
  const ref=reference(project,documentId);
  if(typeof dataDir!=='string'||!path.isAbsolute(dataDir))throw failure('RESEARCH_INVALID_ROOT','An absolute existing research data directory is required.');
  const root=path.resolve(dataDir),parents=['projects',project];
  const indexBytes=await boundFile(root,[...parents,'index.json'],'Saved research index');
  const rows=validIndex(indexBytes),matches=rows.filter(row=>row.file===ref.file);
  if(!matches.length)throw failure('RESEARCH_DOCUMENT_NOT_FOUND',`Document ${documentId} is not indexed for project "${project}". Use research_lookup for this project; no other project was searched.`,404);
  const {title,url}=matches[0];
  if(matches.some(row=>row.title!==title||row.url!==url))throw failure('RESEARCH_INDEX_CORRUPT','Saved research chunks disagree about the document title or source URL.',422);
  const bytes=await boundFile(root,[...parents,'docs',documentId+'.md'],'Saved research document');
  return {...ref,title,url,bytes,content:decode(bytes,'Saved research document')};
}
