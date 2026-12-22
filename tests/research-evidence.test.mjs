import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,readFile,readdir,stat,rename,symlink,link,rm} from 'node:fs/promises';
import {saveResearchEvidence,inspectResearchEvidence,readResearchTables,compareResearchEvidence} from '../tools/research-evidence.mjs';

const documentId='0db30bb20384ee941131',project='saved-evidence';
const hash=value=>createHash('sha256').update(value).digest('hex');
const cell=(text,header=false,extra={})=>({text,header,rowSpan:1,colSpan:1,...extra});
const row=(...cells)=>({cells});
const table=(rows,index=1,caption='Observed values')=>({index,caption,rows:[row(cell('Name',true),cell('Raw value',true)),...rows]});
const standard=()=>table([row(cell('First'),cell('Unknown')),row(cell('Second'),cell(''))]);
const source=({page,capturedAt})=>'# '+page.title+'\n\nSource: '+page.url+'\nCaptured: '+capturedAt+'\n\n'+page.markdown;

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'vanta-research-evidence-')),dataDir=path.join(root,'data'),folder=path.join(dataDir,'projects',project),docs=path.join(folder,'docs'),evidence=path.join(folder,'evidence'),file=path.join(evidence,documentId+'.json');
  await mkdir(docs,{recursive:true});
  const args={dataDir,project,documentId};let sequence=0;
  async function prepare(options={}){
    const {tables=[standard()],tablesComplete=true,markdownComplete=true,...rest}=options;
    const capturedAt=new Date(Date.UTC(2026,0,1,0,0,sequence++)).toISOString();
    const page={url:'https://example.org/saved-guide',title:'Saved guide',markdown:'Original readable page text.\n',extraction:{schema:1,tables,tablesComplete,markdownComplete},...rest};
    const capture={...args,capturedAt,page};
    const content=source(capture);capture.documentSha256=hash(content);
    await writeFile(path.join(docs,documentId+'.md'),content);
    await writeFile(path.join(folder,'index.json'),JSON.stringify([{id:documentId+':0',file:'docs/'+documentId+'.md',title:page.title,url:page.url,excerpt:page.markdown}]));
    return capture;
  }
  await prepare();
  t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));assert.match(path.basename(root),/^vanta-research-evidence-/);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});});
  return {root,dataDir,folder,docs,evidence,file,args,prepare,capture:async options=>saveResearchEvidence(await prepare(options)),inspect:()=>inspectResearchEvidence(args),read:options=>readResearchTables({...args,...options}),compare:options=>compareResearchEvidence({...args,...options})};
}

test('legacy indexed text honestly needs capture and every evidence reader stays read-only',async t=>{
  const f=await fixture(t),before=await readdir(f.folder),docBefore=await stat(path.join(f.docs,documentId+'.md'));
  const inspect=await f.inspect(),tables=await f.read(),compare=await f.compare();
  assert.equal(inspect.success,true);assert.equal(inspect.status,'needs_capture');assert.equal(inspect.savedTextAvailable,true);assert.equal(inspect.structuredEvidenceAvailable,false);
  for(const result of [tables,compare]){assert.equal(result.success,false);assert.equal(result.status,'needs_capture');assert.equal(result.provenance.sourceFreshness,'unverified');assert.equal(result.provenance.apiAvailability,'unverified');}
  assert.deepEqual(await readdir(f.folder),before);assert.equal((await stat(path.join(f.docs,documentId+'.md'))).mtimeMs,docBefore.mtimeMs);
});

test('saves and reads every raw row and full cell string beyond prior excerpt limits',async t=>{
  const f=await fixture(t),rows=Array.from({length:1300},(_,i)=>row(cell('Row '+i),cell('中文 🧪 '+String(i)+' '+'value '.repeat(140))));
  rows.push(row(cell('LAST RAW ROW'),cell(' unknown \t N/A — 0\n  ')));
  const original=table(rows,3,null);await f.capture({tables:[original],markdown:'x'.repeat(150000)+'END OF MARKDOWN'});
  const fileBefore=await readFile(f.file),infoBefore=await stat(f.file),result=await f.read({tableIndex:3});
  assert.equal(result.success,true);assert.equal(result.complete,true);assert.equal(result.tables.length,1);assert.equal(result.tables[0].rows.length,1302);assert.deepEqual(result.tables[0].rows,original.rows);assert.equal(result.tables[0].caption,null);assert.equal(result.tables[0].sha256,hash(JSON.stringify(original)));assert.equal(result.interpretation,'raw_cells_and_spans_only');
  const inspect=await f.inspect();assert.equal(inspect.captureCount,1);assert.equal(inspect.latest.capturedAtMeaning,undefined);assert.equal(inspect.provenance.capturedAtMeaning,'observation_time');assert.equal(inspect.provenance.liveAvailability,'unverified');assert.equal(inspect.tables[0].index,3);assert.equal(inspect.tables[0].rowCount,1302);
  const first=await f.compare();assert.equal(first.success,false);assert.equal(first.status,'needs_capture');assert.equal(first.reason,'previous_capture_missing');assert.equal(first.structuredEvidenceAvailable,true);
  assert.deepEqual(await readFile(f.file),fileBefore);assert.equal((await stat(f.file)).mtimeMs,infoBefore.mtimeMs);assert.deepEqual(await readdir(f.evidence),[documentId+'.json']);
});

test('unknown values and complex spans are preserved without invented columns or availability',async t=>{
  const f=await fixture(t),complex={index:1,caption:'  Raw caption\n',rows:[row(cell('Group',true,{rowSpan:2}),cell('Metrics',true,{colSpan:2})),row(cell('Unknown',true),cell('?',true)),row(cell('  ',false,{rowSpan:0}),cell('N/A'),cell('—')),row(cell('unknown'),cell('0'))]};
  await f.capture({tables:[complex]});const result=await f.read();assert.deepEqual(result.tables[0].rows,complex.rows);assert.equal(result.tables[0].caption,complex.caption);assert.equal((await f.inspect()).tables[0].hasSpans,true);
  for(const property of ['columns','availability','items','inStock'])assert.equal(Object.hasOwn(result.tables[0],property),false);
});

test('observed HTTP status, requested redirect URL and truncation limitations round-trip through all evidence views',async t=>{
  const f=await fixture(t),requestedUrl='https://example.org/old-guide?view=full',captureLimitations=['Table capture stopped after a byte limit; only complete rows were retained.','Markdown was truncated at the capture limit.'];
  const saved=await f.capture({httpStatus:206,requestedUrl,captureLimitations,tablesComplete:false,markdownComplete:false});
  const inspect=await f.inspect(),read=await f.read(),firstComparison=await f.compare();
  for(const observed of [saved.latest,inspect.latest,read,firstComparison.latest]){
    assert.equal(observed.httpStatus,206);assert.equal(observed.requestedUrl,requestedUrl);assert.deepEqual(observed.captureLimitations,captureLimitations);assert.equal(observed.url,'https://example.org/saved-guide');assert.equal(observed.tablesComplete,false);assert.equal(observed.markdownComplete,false);
  }
  assert.equal(read.status,'partial');
  await f.capture({httpStatus:200,requestedUrl:'https://example.org/saved-guide',captureLimitations:[]});const comparison=await f.compare();
  assert.equal(comparison.previous.httpStatus,206);assert.equal(comparison.previous.requestedUrl,requestedUrl);assert.deepEqual(comparison.previous.captureLimitations,captureLimitations);assert.equal(comparison.latest.httpStatus,200);assert.deepEqual(comparison.latest.captureLimitations,[]);assert.equal(comparison.textChanged,false);assert.equal(comparison.tablesChanged,false);
});

test('absent capture provenance remains unknown and earlier evidence is read without inventing HTTP 200',async t=>{
  const f=await fixture(t),saved=await f.capture();
  for(const observed of [saved.latest,(await f.inspect()).latest,await f.read()])for(const field of ['httpStatus','requestedUrl','captureLimitations'])assert.equal(observed[field],null);
  const older=JSON.parse(await readFile(f.file,'utf8'));for(const field of ['httpStatus','requestedUrl','captureLimitations'])delete older.latest[field];await writeFile(f.file,JSON.stringify(older));const before=await readFile(f.file);
  for(const observed of [(await f.inspect()).latest,await f.read(),(await f.compare()).latest])for(const field of ['httpStatus','requestedUrl','captureLimitations'])assert.equal(observed[field],null);
  assert.deepEqual(await readFile(f.file),before);
  await f.capture({httpStatus:201,requestedUrl:'https://example.org/start',captureLimitations:['Only the rendered main document was captured.']});const comparison=await f.compare();assert.equal(comparison.status,'unchanged');assert.equal(comparison.previous.httpStatus,null);assert.equal(comparison.latest.httpStatus,201);assert.equal(comparison.textChanged,false);assert.equal(comparison.tablesChanged,false);
});

test('invalid HTTP or requested-URL provenance is rejected and malformed stored metadata is corruption',async t=>{
  const f=await fixture(t),capture=await f.prepare();
  for(const invalid of [{httpStatus:99},{httpStatus:600},{httpStatus:200.5},{httpStatus:'200'},{requestedUrl:'file:///secret'},{requestedUrl:'https://user:secret@example.org/'},{requestedUrl:'relative/path'},{captureLimitations:'unknown'},{captureLimitations:[null]}])await assert.rejects(saveResearchEvidence({...capture,page:{...capture.page,...invalid}}),{code:'RESEARCH_EVIDENCE_INVALID_CAPTURE'});
  await saveResearchEvidence(capture);const valid=JSON.parse(await readFile(f.file,'utf8'));
  for(const invalid of [{httpStatus:700},{requestedUrl:'https://user:secret@example.org/'},{captureLimitations:[false]}]){await writeFile(f.file,JSON.stringify({...valid,latest:{...valid.latest,...invalid}}));await assert.rejects(f.inspect(),{code:'RESEARCH_EVIDENCE_CORRUPT'});}
});

test('unchanged capture excludes generated capture timestamp from text comparison and retains only two observations',async t=>{
  const f=await fixture(t),first=await f.capture(),second=await f.capture();
  assert.notEqual(first.latest.documentSha256,second.latest.documentSha256);assert.equal(first.latest.textSha256,second.latest.textSha256);
  const comparison=await f.compare();assert.equal(comparison.success,true);assert.equal(comparison.status,'unchanged');assert.equal(comparison.textChanged,false);assert.equal(comparison.tablesChanged,false);assert.equal(comparison.tables[0].status,'unchanged');assert.deepEqual(comparison.tables[0].addedRows,[]);
  const third=await f.capture(),stored=JSON.parse(await readFile(f.file,'utf8'));assert.equal(stored.latest.capturedAt,third.latest.capturedAt);assert.equal(stored.previous.capturedAt,second.latest.capturedAt);assert.equal(JSON.stringify(stored).includes(first.latest.capturedAt),false);assert.equal((await f.inspect()).captureCount,2);assert.deepEqual(await readdir(f.evidence),[documentId+'.json']);
});

test('changed observations compare complete raw-row multisets including duplicates without assigning events',async t=>{
  const f=await fixture(t),a=row(cell('Same name'),cell('unknown')),b=row(cell('Other'),cell('N/A')),c=row(cell('Same name'),cell('0'));
  await f.capture({tables:[table([a,a,b])]});await f.capture({tables:[table([b,c,a,c])],markdown:'Changed page text.\n'});
  const comparison=await f.compare();assert.equal(comparison.status,'changed');assert.equal(comparison.textChanged,true);assert.equal(comparison.tablesChanged,true);assert.equal(comparison.tables[0].comparison,'raw_row_multiset');assert.deepEqual(comparison.tables[0].removedRows,[{row:a,count:1}]);assert.deepEqual(comparison.tables[0].addedRows,[{row:c,count:2}]);assert.equal(comparison.tables[0].addedRowCount,2);assert.equal(comparison.tables[0].removedRowCount,1);assert.match(comparison.interpretation,/only saved observations/);
});

test('raw table hash can change with row order while the conservative row multiset remains identical',async t=>{
  const f=await fixture(t),a=row(cell('A'),cell('1')),b=row(cell('B'),cell('2'));
  await f.capture({tables:[table([a,b])]});await f.capture({tables:[table([b,a])]});const result=await f.compare();assert.equal(result.status,'changed');assert.equal(result.tablesChanged,true);assert.equal(result.textChanged,false);assert.deepEqual(result.tables[0].addedRows,[]);assert.deepEqual(result.tables[0].removedRows,[]);
});

test('complex spans stay raw during comparisons and changed span structure prevents row matching',async t=>{
  const f=await fixture(t),before=table([row(cell('Group',false,{rowSpan:0}),cell('unknown',false,{colSpan:2}))]);
  await f.capture({tables:[before]});const after=structuredClone(before);after.rows[1].cells[1].text='N/A';await f.capture({tables:[after]});
  const comparable=await f.compare();assert.equal(comparable.status,'changed');assert.deepEqual(comparable.tables[0].addedRows,[{row:after.rows[1],count:1}]);assert.equal(comparable.tables[0].addedRows[0].row.cells[0].rowSpan,0);assert.equal(comparable.tables[0].addedRows[0].row.cells[1].colSpan,2);
  after.rows[1].cells[1].colSpan=1;await f.capture({tables:[after]});const changed=await f.compare();assert.equal(changed.status,'schema_changed');assert.equal(Object.hasOwn(changed.tables[0],'addedRows'),false);
});

for(const kind of ['caption','header','shape','headerless','missing'])test('withholds row interpretations when table schema cannot be matched: '+kind,async t=>{
  const f=await fixture(t),initial=kind==='headerless'?{index:1,caption:null,rows:[row(cell('A'))]}:standard();await f.capture({tables:[initial]});
  const changed=structuredClone(initial);let tables=[changed];
  if(kind==='caption')changed.caption='Different meaning';
  if(kind==='header')changed.rows[0].cells[1].text='Different header';
  if(kind==='shape')changed.rows[1].cells.push(cell('Additional cell'));
  if(kind==='headerless')changed.rows[0].cells[0].text='B';
  if(kind==='missing')tables=[];
  await f.capture({tables});const result=await f.compare();assert.equal(result.status,'schema_changed');assert.equal(result.tables[0].status,'schema_changed');assert.equal(Object.hasOwn(result.tables[0],'addedRows'),false);assert.equal(Object.hasOwn(result.tables[0],'removedRows'),false);
});

test('partial extraction is explicit and cannot produce disappearance claims from incomplete tables',async t=>{
  const f=await fixture(t);await f.capture();await f.capture({tables:[],tablesComplete:false});
  const read=await f.read(),compare=await f.compare(),inspect=await f.inspect();assert.equal(read.status,'partial');assert.equal(read.complete,false);assert.equal(read.tablesComplete,false);assert.equal(inspect.latest.tablesComplete,false);assert.equal(compare.status,'partial');assert.equal(compare.complete,false);assert.equal(compare.tables[0].status,'partial');assert.equal(compare.tables[0].rowComparisonAvailable,false);assert.equal(Object.hasOwn(compare.tables[0],'removedRows'),false);
  await f.capture({markdownComplete:false});assert.equal((await f.read()).complete,false);assert.equal((await f.read()).status,'partial');assert.equal((await f.compare()).complete,false);
});

test('positive table indexes select exact indexes and never clamp, coerce, or silently fall back',async t=>{
  const f=await fixture(t);await f.capture({tables:[standard(),table([row(cell('Third'),cell('value'))],3)]});
  assert.equal((await f.read({tableIndex:3})).tables[0].index,3);
  for(const tableIndex of [0,-1,1.5,'1',null,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
    await assert.rejects(f.read({tableIndex}),{code:'RESEARCH_INVALID_TABLE_INDEX'});await assert.rejects(f.compare({tableIndex}),{code:'RESEARCH_INVALID_TABLE_INDEX'});
  }
  await assert.rejects(f.read({tableIndex:2}),{code:'RESEARCH_TABLE_NOT_FOUND'});await assert.rejects(f.compare({tableIndex:2}),{code:'RESEARCH_TABLE_NOT_FOUND'});
  await f.capture({tables:[standard()]});const selected=await f.compare({tableIndex:3});assert.equal(selected.tables.length,1);assert.equal(selected.tables[0].tableIndex,3);assert.equal(selected.tables[0].status,'schema_changed');await assert.rejects(f.compare({tableIndex:2}),{code:'RESEARCH_TABLE_NOT_FOUND'});
});

test('capture save verifies the exact indexed document SHA, source, title and capture timestamp',async t=>{
  const f=await fixture(t),capture=await f.prepare();
  await assert.rejects(saveResearchEvidence({...capture,documentSha256:'0'.repeat(64)}),{code:'RESEARCH_EVIDENCE_INVALID_CAPTURE'});
  await assert.rejects(saveResearchEvidence({...capture,capturedAt:'2026-01-01'}),{code:'RESEARCH_EVIDENCE_INVALID_CAPTURE'});
  for(const change of [{url:'https://example.org/other'},{title:'Wrong title'},{markdown:'Different text'}]){
    const altered={...capture,page:{...capture.page,...change}};altered.documentSha256=hash(source(altered));await assert.rejects(saveResearchEvidence(altered),{code:'RESEARCH_EVIDENCE_STALE'});
  }
  const otherTime={...capture,capturedAt:'2026-02-01T00:00:00.000Z'};otherTime.documentSha256=hash(source(otherTime));await assert.rejects(saveResearchEvidence(otherTime),{code:'RESEARCH_EVIDENCE_STALE'});
  assert.equal((await readdir(f.folder)).includes('evidence'),false);
});

test('stale saved text and changed indexed metadata cannot return structured evidence',async t=>{
  const f=await fixture(t);await f.capture();const evidence=await readFile(f.file);await writeFile(path.join(f.docs,documentId+'.md'),'Modified after capture');
  for(const read of [f.inspect,f.read,f.compare])await assert.rejects(read(),{code:'RESEARCH_EVIDENCE_STALE'});
  assert.deepEqual(await readFile(f.file),evidence);
  await f.prepare({url:'https://example.org/changed-source'});await assert.rejects(f.inspect(),{code:'RESEARCH_EVIDENCE_STALE'});
});

test('corrupt evidence never becomes missing or gets replaced on the next save',async t=>{
  const f=await fixture(t);await f.capture();const original=JSON.parse(await readFile(f.file,'utf8'));
  const badHash=structuredClone(original);badHash.latest.extraction.tables[0].rows[1].cells[1].text='Tampered';
  const malformedTable=structuredClone(original);malformedTable.latest.extraction.tables[0].index=0;
  const invalidPrevious=structuredClone(original);invalidPrevious.previous=structuredClone(original.latest);
  for(const corrupted of ['{broken',Buffer.from([0xff]),'[]',JSON.stringify({...original,schema:2}),JSON.stringify({...original,documentId:'1'.repeat(20)}),JSON.stringify({...original,previous:undefined}),JSON.stringify(badHash),JSON.stringify(malformedTable),JSON.stringify(invalidPrevious)]){
    await writeFile(f.file,corrupted);const before=await readFile(f.file);
    for(const read of [f.inspect,f.read,f.compare])await assert.rejects(read(),{code:'RESEARCH_EVIDENCE_CORRUPT'});
    const next=await f.prepare();await assert.rejects(saveResearchEvidence(next),{code:'RESEARCH_EVIDENCE_CORRUPT'});assert.deepEqual(await readFile(f.file),before);
  }
});

test('idempotent saving does not rotate history and out-of-order observations are rejected',async t=>{
  const f=await fixture(t),capture=await f.prepare();await saveResearchEvidence(capture);const before=await readFile(f.file);
  assert.equal((await saveResearchEvidence(capture)).status,'already_saved');assert.deepEqual(await readFile(f.file),before);assert.equal((await f.inspect()).captureCount,1);
  const old={...capture,capturedAt:'2025-01-01T00:00:00.000Z'};old.documentSha256=hash(source(old));await writeFile(path.join(f.docs,documentId+'.md'),source(old));await assert.rejects(saveResearchEvidence(old),{code:'RESEARCH_EVIDENCE_CAPTURE_ORDER'});assert.deepEqual(await readFile(f.file),before);
});

test('invalid raw extraction is rejected instead of repaired or marked complete',async t=>{
  const f=await fixture(t),capture=await f.prepare();
  for(const invalid of [{schema:1,tables:[]},{...capture.page.extraction,tables:[standard(),standard()]},{...capture.page.extraction,tables:[{...standard(),index:'1'}]},{...capture.page.extraction,tables:[table([row(cell(null))])]},{...capture.page.extraction,tables:[table([row(cell('x',false,{rowSpan:-1}))])]},{...capture.page.extraction,tables:[table([row(cell('x',false,{colSpan:0}))])]}])await assert.rejects(saveResearchEvidence({...capture,page:{...capture.page,extraction:invalid}}),{code:'RESEARCH_EVIDENCE_INVALID_CAPTURE'});
  assert.equal((await readdir(f.folder)).includes('evidence'),false);
});

test('traversal, streams and unindexed identities are rejected before evidence access or writes',async t=>{
  const f=await fixture(t),capture=await f.prepare();
  for(const badProject of ['../saved-evidence','saved/evidence','UPPER','saved-evidence:stream'])await assert.rejects(saveResearchEvidence({...capture,project:badProject}),{code:'RESEARCH_INVALID_PROJECT'});
  for(const badId of ['../'+documentId,'docs/'+documentId+'.md',documentId+':stream','A'.repeat(20)])await assert.rejects(readResearchTables({...f.args,documentId:badId}),{code:'RESEARCH_INVALID_DOCUMENT_ID'});
  await assert.rejects(saveResearchEvidence({...capture,documentId:'1'.repeat(20)}),{code:'RESEARCH_DOCUMENT_NOT_FOUND'});await assert.rejects(inspectResearchEvidence({...f.args,dataDir:'data'}),{code:'RESEARCH_INVALID_ROOT'});
  assert.equal((await readdir(f.folder)).includes('evidence'),false);
});

for(const level of ['data','projects','project','evidence'])test('rejects linked or junction '+level+' directories for reads and saves',async t=>{
  const f=await fixture(t),capture=await f.prepare();await saveResearchEvidence(capture);
  const directory={data:f.dataDir,projects:path.join(f.dataDir,'projects'),project:f.folder,evidence:f.evidence}[level],moved=directory+'-actual';await rename(directory,moved);await symlink(moved,directory,process.platform==='win32'?'junction':'dir');
  for(const read of [f.inspect,f.read,f.compare])await assert.rejects(read(),{code:'RESEARCH_STORAGE_UNSAFE'});await assert.rejects(saveResearchEvidence(capture),{code:'RESEARCH_STORAGE_UNSAFE'});
});

test('rejects linked evidence files without reading or replacing their targets',async t=>{
  const f=await fixture(t),capture=await f.prepare();await saveResearchEvidence(capture);const moved=f.file+'.actual';await rename(f.file,moved);
  if(process.platform==='win32'){const redirect=path.join(f.root,'redirected');await mkdir(redirect);await symlink(redirect,f.file,'junction');}else await symlink(moved,f.file,'file');
  for(const read of [f.inspect,f.read,f.compare])await assert.rejects(read(),{code:'RESEARCH_STORAGE_UNSAFE'});await assert.rejects(saveResearchEvidence(capture),{code:'RESEARCH_STORAGE_UNSAFE'});assert.equal(JSON.parse(await readFile(moved,'utf8')).latest.documentSha256,capture.documentSha256);
});

test('rejects hard-linked evidence and leaves the external name untouched',async t=>{
  const f=await fixture(t),capture=await f.prepare();await saveResearchEvidence(capture);const outside=path.join(f.root,'outside-evidence.json');await link(f.file,outside);const before=await readFile(outside);
  for(const read of [f.inspect,f.read,f.compare])await assert.rejects(read(),{code:'RESEARCH_STORAGE_UNSAFE'});await assert.rejects(saveResearchEvidence(capture),{code:'RESEARCH_STORAGE_UNSAFE'});assert.deepEqual(await readFile(outside),before);
});

test('all evidence operations remain offline even when the source URL cannot be fetched',async t=>{
  const f=await fixture(t),originalFetch=globalThis.fetch;let requests=0;globalThis.fetch=()=>{requests++;throw new Error('Network forbidden in evidence tools');};
  try{await f.capture();await f.inspect();await f.read();await f.compare();await f.capture();await f.compare();assert.equal(requests,0);}finally{globalThis.fetch=originalFetch;}
});
