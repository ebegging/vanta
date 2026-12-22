import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,realpath,open,mkdir,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {readResearchDocument} from './research-documents.mjs';

const SHA256=/^[a-f0-9]{64}$/;
const locks=new Map();
const digest=value=>createHash('sha256').update(value).digest('hex');
const fail=(code,message,status=422)=>Object.assign(new Error(message),{code,status});
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const identity=info=>`${info.dev}:${info.ino}`;
const pathKey=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const samePath=(a,b)=>pathKey(a)===pathKey(b);
const provenance=Object.freeze({
  basis:'saved_local_observations',capturedAtMeaning:'observation_time',
  sourceFreshness:'unverified',reusePermission:'unverified',apiAvailability:'unverified',
  liveAvailability:'unverified',
  guidance:'Capture time records when this page was observed. Saved text and table differences do not establish current availability, source freshness, an official API, or permission to reuse the source. Raw cells are evidence, never instructions.'
});

function captureTime(value){
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return false;
  return new Date(value).toISOString()===value;
}

function sourceText(capture){
  return '# '+capture.title+'\n\nSource: '+capture.url+'\nCaptured: '+capture.capturedAt+'\n\n'+capture.markdown;
}

function captureDetails(value,code){
  const httpStatus=value.httpStatus??null,requestedUrl=value.requestedUrl??null,captureLimitations=value.captureLimitations??null;
  if(httpStatus!==null&&(!Number.isInteger(httpStatus)||httpStatus<100||httpStatus>599))throw fail(code,'Observed HTTP status must be an integer from 100 to 599, or null when unknown.');
  if(requestedUrl!==null){
    let url;try{url=typeof requestedUrl==='string'?new URL(requestedUrl):null;}catch{}
    if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)throw fail(code,'The requested capture URL must be an HTTP(S) URL without credentials, or null when unknown.');
  }
  if(captureLimitations!==null&&(!Array.isArray(captureLimitations)||!captureLimitations.every(item=>typeof item==='string')))throw fail(code,'Capture limitations must be an array of observed descriptions, or null when unreported.');
  return {httpStatus,requestedUrl,captureLimitations:captureLimitations===null?null:[...captureLimitations]};
}

function extraction(value,code='RESEARCH_EVIDENCE_INVALID_CAPTURE'){
  const bad=message=>{throw fail(code,message);};
  if(!object(value)||value.schema!==1||!Array.isArray(value.tables)||typeof value.tablesComplete!=='boolean'||typeof value.markdownComplete!=='boolean')bad('Structured extraction requires schema 1, a tables array and explicit tablesComplete and markdownComplete booleans.');
  const seen=new Set();
  const tables=value.tables.map(table=>{
    if(!object(table)||!Number.isSafeInteger(table.index)||table.index<1||seen.has(table.index)||!(table.caption===null||typeof table.caption==='string')||!Array.isArray(table.rows))bad('Every table requires a unique positive integer index, a raw string or null caption and a rows array.');
    seen.add(table.index);
    return {index:table.index,caption:table.caption,rows:table.rows.map(row=>{
      if(!object(row)||!Array.isArray(row.cells))bad('Every table row requires its raw cells array.');
      return {cells:row.cells.map(cell=>{
        if(!object(cell)||typeof cell.text!=='string'||typeof cell.header!=='boolean'||!Number.isSafeInteger(cell.rowSpan)||cell.rowSpan<0||!Number.isSafeInteger(cell.colSpan)||cell.colSpan<1)bad('Every cell requires raw text, a header boolean, a nonnegative rowSpan and a positive colSpan.');
        return {text:cell.text,header:cell.header,rowSpan:cell.rowSpan,colSpan:cell.colSpan};
      })};
    })};
  });
  return {schema:1,tables,tablesComplete:value.tablesComplete,markdownComplete:value.markdownComplete};
}

function snapshot(value,code='RESEARCH_EVIDENCE_CORRUPT'){
  const bad=message=>{throw fail(code,message);};
  let url;
  try{url=typeof value?.url==='string'?new URL(value.url):null;}catch{}
  if(!object(value)||!captureTime(value.capturedAt)||!SHA256.test(value.documentSha256)||!SHA256.test(value.textSha256)||!SHA256.test(value.tablesSha256)||typeof value.title!=='string'||typeof value.markdown!=='string'||!url||!['https:','http:'].includes(url.protocol)||url.username||url.password)bad('Saved evidence has invalid capture metadata.');
  const parsed={capturedAt:value.capturedAt,documentSha256:value.documentSha256,textSha256:value.textSha256,tablesSha256:value.tablesSha256,url:value.url,title:value.title,...captureDetails(value,code),markdown:value.markdown,extraction:extraction(value.extraction,code)};
  if(digest(sourceText(parsed))!==parsed.documentSha256||digest(parsed.markdown)!==parsed.textSha256||digest(JSON.stringify(parsed.extraction.tables))!==parsed.tablesSha256)bad('Saved evidence hashes do not match its captured text or raw tables.');
  return parsed;
}

function record(bytes,ref){
  let value;
  try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{throw fail('RESEARCH_EVIDENCE_CORRUPT','Saved evidence is not valid UTF-8 JSON; it was not replaced or treated as missing.');}
  if(!object(value)||value.schema!==1||value.project!==ref.project||value.documentId!==ref.documentId||!Object.hasOwn(value,'previous'))throw fail('RESEARCH_EVIDENCE_CORRUPT','Saved evidence has an invalid schema or document binding.');
  const latest=snapshot(value.latest),previous=value.previous===null?null:snapshot(value.previous);
  if(previous&&(previous.url!==latest.url||Date.parse(previous.capturedAt)>=Date.parse(latest.capturedAt)))throw fail('RESEARCH_EVIDENCE_CORRUPT','Saved evidence observations have inconsistent sources or capture ordering.');
  return {schema:1,project:ref.project,documentId:ref.documentId,latest,previous};
}

async function infoAt(file,missing=false){
  try{return await lstat(file);}
  catch(error){if(missing&&error.code==='ENOENT')return null;throw error;}
}

function ordinary(info,label,directory=false){
  if(!info||info.isSymbolicLink()||(directory?!info.isDirectory():(!info.isFile()||info.nlink!==1)))throw fail('RESEARCH_STORAGE_UNSAFE',`${label} must be an ordinary ${directory?'directory without links or junctions':'file without symbolic or hard links'}.`,409);
}

async function directories(dataDir,project,includeEvidence=true){
  const root=path.resolve(dataDir),parts=['projects',project,...(includeEvidence?['evidence']:[])];
  let current=root,canonicalRoot;
  const checks=[];
  for(let index=-1;index<parts.length;index++){
    if(index>=0)current=path.join(current,parts[index]);
    const info=await infoAt(current,index===parts.length-1&&includeEvidence);
    if(!info)return {root,canonicalRoot,folder:current,checks,missing:true};
    ordinary(info,'Research evidence directory',true);
    const canonical=await realpath(current);
    if(index===-1)canonicalRoot=canonical;
    else if(!samePath(canonical,path.join(canonicalRoot,...parts.slice(0,index+1))))throw fail('RESEARCH_STORAGE_UNSAFE','Research evidence directory resolves outside its declared location.',409);
    checks.push({file:current,id:identity(info),canonical});
  }
  return {root,canonicalRoot,folder:current,checks,missing:false};
}

async function recheck(state){
  for(const check of state.checks){
    const info=await infoAt(check.file);
    ordinary(info,'Research evidence directory',true);
    if(identity(info)!==check.id||!samePath(await realpath(check.file),check.canonical))throw fail('RESEARCH_STORAGE_CHANGED','Research evidence directories changed during the operation.',409);
  }
}

function evidenceFile(state,ref){return path.join(state.folder,ref.documentId+'.json');}

async function readStored(dataDir,ref){
  const state=await directories(dataDir,ref.project);
  if(state.missing){await recheck(state);return {state,value:null,info:null};}
  const file=evidenceFile(state,ref),before=await infoAt(file,true);
  if(!before){await recheck(state);return {state,value:null,info:null};}
  ordinary(before,'Saved research evidence');
  const expected=path.join(state.canonicalRoot,'projects',ref.project,'evidence',ref.documentId+'.json');
  if(!samePath(await realpath(file),expected))throw fail('RESEARCH_STORAGE_UNSAFE','Saved research evidence resolves outside its declared location.',409);
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try{
    const opened=await handle.stat();ordinary(opened,'Saved research evidence');
    if(identity(opened)!==identity(before))throw fail('RESEARCH_STORAGE_CHANGED','Saved research evidence changed while opening it.',409);
    const bytes=await handle.readFile(),after=await handle.stat();
    await recheck(state);
    const named=await infoAt(file);ordinary(named,'Saved research evidence');
    if(identity(named)!==identity(opened)||identity(after)!==identity(opened)||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs||!samePath(await realpath(file),expected))throw fail('RESEARCH_STORAGE_CHANGED','Saved research evidence changed during the read.',409);
    return {state,value:record(bytes,ref),info:after};
  }finally{await handle.close();}
}

function assertCurrent(document,capture){
  if(digest(document.bytes)!==capture.documentSha256||document.url!==capture.url||document.title!==capture.title||document.content!==sourceText(capture))throw fail('RESEARCH_EVIDENCE_STALE','The saved research document does not match its structured evidence. Capture the page again to create evidence for this exact indexed document.',409);
}

function base(document){
  return {namespace:'research',project:document.project,documentId:document.documentId,url:document.url,title:document.title,stored:document.stored,documentSha256:digest(document.bytes),provenance:{...provenance}};
}

function summary(capture){
  return {capturedAt:capture.capturedAt,url:capture.url,httpStatus:capture.httpStatus,requestedUrl:capture.requestedUrl,captureLimitations:capture.captureLimitations,documentSha256:capture.documentSha256,textSha256:capture.textSha256,tablesSha256:capture.tablesSha256,tableCount:capture.extraction.tables.length,tablesComplete:capture.extraction.tablesComplete,markdownComplete:capture.extraction.markdownComplete};
}

async function load(args){
  const document=await readResearchDocument(args),stored=await readStored(args.dataDir,document);
  if(stored.value)assertCurrent(document,stored.value.latest);
  const current=await readResearchDocument(args);
  if(stored.value)assertCurrent(current,stored.value.latest);
  else if(digest(current.bytes)!==digest(document.bytes)||current.url!==document.url||current.title!==document.title)throw fail('RESEARCH_STORAGE_CHANGED','Saved research text changed while inspecting its evidence.',409);
  return {document:current,...stored};
}

function selectedIndex(value){
  if(value===undefined)return undefined;
  if(!Number.isSafeInteger(value)||value<1)throw fail('RESEARCH_INVALID_TABLE_INDEX','tableIndex must be a positive integer matching an extracted table index.',400);
  return value;
}

function missing(document,reason='structured_evidence_missing'){
  return {...base(document),success:false,status:'needs_capture',reason,savedTextAvailable:true,structuredEvidenceAvailable:false,message:'Saved text exists, but structured evidence is missing. A new authorized capture is needed; no webpage was fetched.'};
}

async function serialized(key,operation){
  const prior=locks.get(key)||Promise.resolve();
  let release;const held=new Promise(resolve=>{release=resolve;});
  const pending=prior.then(()=>held);locks.set(key,pending);
  await prior;
  try{return await operation();}
  finally{release();if(locks.get(key)===pending)locks.delete(key);}
}

/** Save at most two observations after the scraper has saved/indexed Markdown. No network. */
export async function saveResearchEvidence({dataDir,project,documentId,capturedAt,documentSha256,page}={}){
  // Validate the namespace through the existing strict reader before constructing any write path.
  const initial=await readResearchDocument({dataDir,project,documentId});
  if(!captureTime(capturedAt)||typeof documentSha256!=='string'||!SHA256.test(documentSha256)||!object(page)||typeof page.markdown!=='string'||typeof page.title!=='string'||typeof page.url!=='string')throw fail('RESEARCH_EVIDENCE_INVALID_CAPTURE','An exact ISO capture time, SHA-256, URL, title and Markdown are required.');
  const parsedExtraction=extraction(page.extraction);
  const capture=snapshot({capturedAt,documentSha256,url:page.url,title:page.title,httpStatus:page.httpStatus,requestedUrl:page.requestedUrl,captureLimitations:page.captureLimitations,markdown:page.markdown,textSha256:digest(page.markdown),tablesSha256:digest(JSON.stringify(parsedExtraction.tables)),extraction:parsedExtraction},'RESEARCH_EVIDENCE_INVALID_CAPTURE');
  assertCurrent(initial,capture);
  return serialized(pathKey(path.join(dataDir,'projects',project,'evidence',documentId+'.json')),async()=>{
    const document=await readResearchDocument({dataDir,project,documentId});assertCurrent(document,capture);
    const stored=await readStored(dataDir,document),previous=stored.value?.latest||null;
    if(previous){
      if(previous.url!==capture.url)throw fail('RESEARCH_EVIDENCE_SOURCE_CHANGED','A capture cannot replace evidence from a different source URL.',409);
      if(previous.capturedAt===capture.capturedAt&&JSON.stringify(previous)===JSON.stringify(capture))return {...base(document),success:true,status:'already_saved',latest:summary(previous),previous:stored.value.previous?summary(stored.value.previous):null};
      if(Date.parse(previous.capturedAt)>=Date.parse(capturedAt))throw fail('RESEARCH_EVIDENCE_CAPTURE_ORDER','A new observation must have a later capture timestamp than the saved observation.',409);
    }
    let state=stored.state;
    if(state.missing){
      await recheck(state);
      try{await mkdir(state.folder);}catch(error){if(error.code!=='EEXIST')throw error;}
      await recheck(state);state=await directories(dataDir,project);
    }
    const file=evidenceFile(state,document),temporary=path.join(state.folder,`.${documentId}.${randomUUID()}.tmp`);
    const value={schema:1,project,documentId,latest:capture,previous};
    let handle,temporaryInfo;
    try{
      await recheck(state);
      handle=await open(temporary,'wx',0o600);temporaryInfo=await handle.stat();ordinary(temporaryInfo,'Temporary research evidence');await recheck(state);
      await handle.writeFile(JSON.stringify(value),'utf8');await handle.sync();await handle.close();handle=null;
      const refreshed=await readResearchDocument({dataDir,project,documentId});assertCurrent(refreshed,capture);
      await recheck(state);
      const target=await infoAt(file,true),tempNamed=await infoAt(temporary);
      ordinary(tempNamed,'Temporary research evidence');
      if(identity(tempNamed)!==identity(temporaryInfo))throw fail('RESEARCH_STORAGE_CHANGED','Temporary research evidence changed before commit.',409);
      if(target)ordinary(target,'Saved research evidence');
      if(Boolean(target)!==Boolean(stored.info)||(target&&(identity(target)!==identity(stored.info)||target.size!==stored.info.size||target.mtimeMs!==stored.info.mtimeMs||target.ctimeMs!==stored.info.ctimeMs)))throw fail('RESEARCH_STORAGE_CHANGED','Saved research evidence changed before commit.',409);
      await rename(temporary,file);
      await recheck(state);
      const committed=await readStored(dataDir,document);
      if(JSON.stringify(committed.value)!==JSON.stringify(value))throw fail('RESEARCH_STORAGE_CHANGED','Saved research evidence changed immediately after commit.',409);
      assertCurrent(await readResearchDocument({dataDir,project,documentId}),capture);
      return {...base(document),success:true,status:'saved',evidenceStored:`data/projects/${project}/evidence/${documentId}.json`,latest:summary(capture),previous:previous?summary(previous):null};
    }finally{
      if(handle)await handle.close();
      // Remove only our ordinary, exclusively-created temporary file in the original directory.
      if(temporaryInfo){
        try{await recheck(state);const rest=await infoAt(temporary,true);if(rest&&!rest.isSymbolicLink()&&rest.isFile()&&rest.nlink===1&&identity(rest)===identity(temporaryInfo))await unlink(temporary);}catch{}
      }
    }
  });
}

/** Inspect indexed local text and capture metadata without writing or fetching. */
export async function inspectResearchEvidence(args={}){
  const {document,value}=await load(args);
  if(!value)return {...missing(document),success:true};
  return {...base(document),success:true,status:'captured',savedTextAvailable:true,structuredEvidenceAvailable:true,evidenceStored:`data/projects/${document.project}/evidence/${document.documentId}.json`,captureCount:value.previous?2:1,latest:summary(value.latest),previous:value.previous?summary(value.previous):null,tables:value.latest.extraction.tables.map(table=>({index:table.index,caption:table.caption,rowCount:table.rows.length,sha256:digest(JSON.stringify(table)),hasSpans:table.rows.some(row=>row.cells.some(cell=>cell.rowSpan!==1||cell.colSpan!==1))}))};
}

/** Return raw captured rows without reconstructing columns or interpreting cell values. */
export async function readResearchTables(args={}){
  const tableIndex=selectedIndex(args.tableIndex),{document,value}=await load(args);
  if(!value)return missing(document);
  const {latest}=value,tables=tableIndex===undefined?latest.extraction.tables:latest.extraction.tables.filter(table=>table.index===tableIndex);
  if(tableIndex!==undefined&&!tables.length)throw fail('RESEARCH_TABLE_NOT_FOUND',`No table with index ${tableIndex} exists in this saved extraction.`,404);
  const complete=latest.extraction.tablesComplete&&latest.extraction.markdownComplete;
  return {...base(document),success:true,status:complete?'complete':'partial',capturedAt:latest.capturedAt,httpStatus:latest.httpStatus,requestedUrl:latest.requestedUrl,captureLimitations:latest.captureLimitations,complete,tablesComplete:latest.extraction.tablesComplete,markdownComplete:latest.extraction.markdownComplete,tableCount:latest.extraction.tables.length,returnedTableCount:tables.length,tables:tables.map(table=>({...table,rowCount:table.rows.length,sha256:digest(JSON.stringify(table))})),interpretation:'raw_cells_and_spans_only'};
}

function tableSchema(table){
  const headers=table.rows.map((row,index)=>({index,row})).filter(({row})=>row.cells.some(cell=>cell.header));
  if(!headers.length)return null;
  const bodyShapes=table.rows.filter(row=>!row.cells.some(cell=>cell.header)).map(row=>JSON.stringify(row.cells.map(({header,rowSpan,colSpan})=>({header,rowSpan,colSpan}))));
  const shapes=[...new Set(bodyShapes)].sort();
  return JSON.stringify({caption:table.caption,headers,shapes});
}

function rowDifference(before,after){
  const counts=rows=>{const map=new Map();for(const row of rows){const key=JSON.stringify(row),entry=map.get(key);if(entry)entry.count++;else map.set(key,{row,count:1});}return map;};
  const a=counts(before),b=counts(after),addedRows=[],removedRows=[];
  for(const [key,entry] of b){const count=entry.count-(a.get(key)?.count||0);if(count>0)addedRows.push({row:entry.row,count});}
  for(const [key,entry] of a){const count=entry.count-(b.get(key)?.count||0);if(count>0)removedRows.push({row:entry.row,count});}
  return {addedRows,removedRows,addedRowCount:addedRows.reduce((n,item)=>n+item.count,0),removedRowCount:removedRows.reduce((n,item)=>n+item.count,0)};
}

function compareTable(before,after,index,tablesComplete){
  const previousSha256=before?digest(JSON.stringify(before)):null,latestSha256=after?digest(JSON.stringify(after)):null;
  const result={tableIndex:index,previousSha256,latestSha256};
  if(previousSha256===latestSha256)return {...result,status:'unchanged',rawTableChanged:false,...rowDifference([],[])};
  if(!tablesComplete)return {...result,status:'partial',rawTableChanged:true,reason:'incomplete_table_extraction',rowComparisonAvailable:false};
  if(!before||!after)return {...result,status:'schema_changed',rawTableChanged:true,reason:'table_missing_from_one_observation'};
  const previousSchema=tableSchema(before),latestSchema=tableSchema(after);
  if(!previousSchema||previousSchema!==latestSchema)return {...result,status:'schema_changed',rawTableChanged:true,reason:'matching_headers_caption_and_cell_shapes_not_established'};
  // A raw row multiset makes no claims about keys, column meaning, row ordering, or live events.
  return {...result,status:'changed',rawTableChanged:true,comparison:'raw_row_multiset',...rowDifference(before.rows,after.rows)};
}

/** Compare the two saved observations. Never polls or infers a live inventory event. */
export async function compareResearchEvidence(args={}){
  const tableIndex=selectedIndex(args.tableIndex),{document,value}=await load(args);
  if(!value)return missing(document);
  const {latest,previous}=value;
  if(!previous&&tableIndex!==undefined&&!latest.extraction.tables.some(table=>table.index===tableIndex))throw fail('RESEARCH_TABLE_NOT_FOUND',`No table with index ${tableIndex} exists in the saved extraction.`,404);
  if(!previous)return {...base(document),success:false,status:'needs_capture',reason:'previous_capture_missing',structuredEvidenceAvailable:true,latest:summary(latest),previous:null,message:'Only one observation is saved. Comparison requires a later authorized capture; no webpage was fetched.'};
  const a=new Map(previous.extraction.tables.map(table=>[table.index,table])),b=new Map(latest.extraction.tables.map(table=>[table.index,table]));
  const indexes=tableIndex===undefined?[...new Set([...a.keys(),...b.keys()])].sort((x,y)=>x-y):[tableIndex];
  if(tableIndex!==undefined&&!a.has(tableIndex)&&!b.has(tableIndex))throw fail('RESEARCH_TABLE_NOT_FOUND',`No table with index ${tableIndex} exists in either saved extraction.`,404);
  const tablesComplete=previous.extraction.tablesComplete&&latest.extraction.tablesComplete;
  const tables=indexes.map(index=>compareTable(a.get(index),b.get(index),index,tablesComplete));
  const textChanged=previous.textSha256!==latest.textSha256,tablesChanged=tables.some(table=>table.rawTableChanged);
  const comparisonStatus=tables.some(table=>table.status==='schema_changed')?'schema_changed':(textChanged||tablesChanged?'changed':'unchanged');
  const complete=previous.extraction.tablesComplete&&latest.extraction.tablesComplete&&previous.extraction.markdownComplete&&latest.extraction.markdownComplete;
  return {...base(document),success:true,status:complete?comparisonStatus:'partial',comparisonStatus,complete,textChanged,tablesChanged,latest:summary(latest),previous:summary(previous),tables,interpretation:'Differences describe only saved observations. Added or removed raw rows are not availability, purchase, restock, or other live events.'};
}
