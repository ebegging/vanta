import path from 'node:path';
import {stat} from 'node:fs/promises';

export const DATA_IMPORT_TOOL={type:'function',function:{name:'local_file_data_import',description:'Inspect a selected UTF-8 JSON/CSV record dataset (an array of record objects), or import all of its records into an explicitly named JSON output in a selected folder. Preserves source values and records provenance; does not contact a service, infer stock, or provide live data. The source is never overwritten. For configuration JSON, manifests and .env.example use local_file_open, not this record importer. Use inspect first; import needs edit permission and expectedSha256 for the output (null only for a new output).',parameters:{type:'object',additionalProperties:false,required:['id','action'],properties:{id:{type:'string',description:'Selected source file/folder ID.'},file:{type:'string',description:'Actual relative .json or .csv source path; omit for an individually selected file.'},action:{type:'string',enum:['inspect','import']},format:{type:'string',enum:['auto','json','csv'],description:'Defaults to the .json/.csv extension; an explicit format must match that extension.'},recordsPath:{type:'string',description:'For a JSON object, the exact dotted object-property path to an array of records, for example data.products. Omit when the JSON root is already an array.'},outputId:{type:'string',description:'Selected output folder ID; defaults to id. Required when the source selection is an individual file.'},output:{type:'string',description:'Explicit relative .json output filename inside the output folder. Must differ from the source.'},expectedSha256:{type:['string','null'],description:'Current output SHA-256 from local_file_read; null creates only a new output.'}}}}};

const forbidden=new Set(['__proto__','prototype','constructor']);
const fields=new Set(Object.keys(DATA_IMPORT_TOOL.function.parameters.properties));
const fail=(message,code='LOCAL_DATA_FORMAT',status=400)=>Object.assign(Error(message),{code,status});
const kind=value=>value===null?'null':Array.isArray(value)?'array':typeof value;
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const canonical=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);

function checkJsonValues(root){
 const pending=[root];
 while(pending.length){
  const value=pending.pop();
  if(typeof value==='number'&&!Number.isFinite(value))throw fail('JSON contains a number outside the supported finite numeric range. No values were replaced.');
  if(typeof value==='number'&&Number.isInteger(value)&&!Number.isSafeInteger(value))throw fail('JSON contains an integer outside the exact supported numeric range. Export that value as a string before importing; no rounded value was written.');
  if(value===null||typeof value!=='object')continue;
  for(const key of Object.keys(value)){
   if(forbidden.has(key))throw fail('JSON contains an unsupported prototype-related property. No records were imported.');
   pending.push(value[key]);
  }
 }
}

function rejectDuplicateJsonKeys(text){
 const stack=[];
 // JSON syntax has already been validated. Match complete strings so braces,
 // commas and escaped quotes inside values never become structural tokens.
 for(const token of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/g)){
  const value=token[0],current=stack.at(-1);
  if(value==='{')stack.push({kind:'object',keys:new Set(),keyExpected:true});
  else if(value==='[')stack.push({kind:'array'});
  else if(value==='}'||value===']')stack.pop();
  else if(value===','&&current?.kind==='object')current.keyExpected=true;
  else if(value===':'&&current?.kind==='object')current.keyExpected=false;
  else if(value.startsWith('"')&&current?.kind==='object'&&current.keyExpected){
   const key=JSON.parse(value);
   if(current.keys.has(key))throw fail('JSON contains duplicate keys in an object, including equivalent escaped names. No values were discarded.');
   current.keys.add(key);current.keyExpected=false;
  }
 }
}

function jsonRecords(text,recordsPath){
 text=text.replace(/^\uFEFF/,'');
 let document;
 try{document=JSON.parse(text,(_key,value,context)=>{
  if(typeof value==='number'){
   if(typeof context?.source!=='string')throw fail('This Node runtime cannot verify numeric source values for lossless import. Update the Vanta runtime before importing.');
   if(value===0&&/[1-9]/.test(context.source.split(/[eE]/)[0]))throw fail('JSON contains a number too small to preserve without rounding to zero. Export that value as a string before importing; no zero value was written.');
  }
  return value;
 });}catch(error){if(error.code==='LOCAL_DATA_FORMAT')throw error;throw fail('The selected JSON export is not valid JSON. No records were imported.');}
 rejectDuplicateJsonKeys(text);
 checkJsonValues(document);
 const root=document;
 const shapeFailure=message=>Object.assign(fail(message),{sourceShape:describeRecordPaths(root)});
 if(recordsPath!==undefined){
  if(typeof recordsPath!=='string'||!recordsPath||recordsPath.split('.').some(part=>!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(part)||forbidden.has(part)))throw shapeFailure('recordsPath must be an exact dotted object-property path without prototype-related segments.');
  for(const part of recordsPath.split('.')){
   if(!isObject(document)||!Object.hasOwn(document,part))throw shapeFailure('The specified recordsPath does not identify an existing array in this JSON export.');
   document=document[part];
  }
 }
 if(!Array.isArray(document))throw shapeFailure('JSON must contain an array of record objects. For an object-wrapped export, supply its exact recordsPath.');
 if(document.some(record=>!isObject(record)))throw shapeFailure('Every JSON record must be an object; primitive values and array rows are not imported.');
 return document;
}

// Shape metadata only: never include configuration values or guess a records
// path. Arrays inside records are not independent export roots.
function describeRecordPaths(root){
 const pending=[{value:root,parts:[]}],recordArrays=[];let visited=0,scanComplete=true;
 while(pending.length){
  if(visited++>=2048||recordArrays.length>=16){scanComplete=false;break;}
  const {value,parts}=pending.pop();
  if(Array.isArray(value)){if(value.every(isObject))recordArrays.push({recordsPath:parts.length?parts.join('.'):null,recordCount:value.length});continue;}
  if(!isObject(value))continue;
  for(const [key,child] of Object.entries(value)){
   if(child===null||typeof child!=='object')continue;
   if(parts.length>=16||key.length>128||!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)||forbidden.has(key)||pending.length>=2048){scanComplete=false;continue;}
   pending.push({value:child,parts:[...parts,key]});
  }
 }
 return {rootKind:kind(root),recordArrays,scanComplete,metadataOnly:true};
}

function csvRecords(input){
 const text=input.replace(/^\uFEFF/,''),rows=[];
 let row=[],cell='',state='start',rowStarted=false;
 const pushCell=()=>{row.push(cell);cell='';state='start';};
 const pushRow=()=>{pushCell();rows.push(row);row=[];rowStarted=false;};
 for(let index=0;index<text.length;index++){
  const char=text[index];
  if(state==='quoted'){
   if(char==='"'){if(text[index+1]==='"'){cell+='"';index++;}else state='closed';}
   else cell+=char;
   continue;
  }
  if(char===',' ) {pushCell();rowStarted=true;continue;}
  if(char==='\n'||char==='\r'){
   if(char==='\r'&&text[index+1]==='\n')index++;
   pushRow();continue;
  }
  if(state==='closed')throw fail('CSV has unexpected text after a closing quote in row '+(rows.length+1)+'.');
  if(char==='"'){
   if(state!=='start')throw fail('CSV has an unexpected quote in an unquoted field in row '+(rows.length+1)+'.');
   state='quoted';rowStarted=true;
  }else{cell+=char;state='unquoted';rowStarted=true;}
 }
 if(state==='quoted')throw fail('CSV ends inside a quoted field. No records were imported.');
 if(rowStarted||row.length||cell||state==='closed')pushRow();
 if(!rows.length)throw fail('CSV is empty and has no header row.');
 const headers=rows.shift();
 if(headers.some(name=>!name.trim()))throw fail('CSV headers must not be blank.');
 if(new Set(headers).size!==headers.length)throw fail('CSV contains duplicate headers. No columns were discarded.');
 if(headers.some(name=>forbidden.has(name)))throw fail('CSV contains an unsupported prototype-related header.');
 const records=rows.map((values,index)=>{
  if(values.length!==headers.length)throw fail('CSV row '+(index+2)+' has '+values.length+' fields; its header has '+headers.length+'. No columns were padded or discarded.');
  return Object.fromEntries(headers.map((name,column)=>[name,values[column]]));
 });
 return {records,headers};
}

function describe(records,headers=[]){
 const columns=new Map(headers.map(name=>[name,{name,types:new Set(),presentCount:0}]));
 for(const record of records)for(const [name,value] of Object.entries(record)){
  let column=columns.get(name);if(!column){column={name,types:new Set(),presentCount:0};columns.set(name,column);}
  column.types.add(kind(value));column.presentCount++;
 }
 const schema=[...columns.values()].slice(0,100).map(column=>({...column,types:[...column.types].sort()}));
 const preview=[];let previewCharacters=0;
 for(const record of records.slice(0,3)){
  const size=JSON.stringify(record).length;
  if(size>2048||previewCharacters+size>4096)break;
  preview.push(record);previewCharacters+=size;
 }
 return {recordCount:records.length,schema,columnCount:columns.size,schemaOmittedColumns:Math.max(0,columns.size-schema.length),preview,previewOmittedRecords:records.length-preview.length,previewComplete:preview.length===records.length};
}

export function createDataImportTool({localFiles}={}){
 if(typeof localFiles!=='function')throw fail('A selected-original registry provider is required.','LOCAL_DATA_SETUP');
 async function execute(args,{ids=[],readOnly=false,signal}={}){
  signal?.throwIfAborted();
  if(!isObject(args)||Object.keys(args).some(key=>!fields.has(key)))throw fail('Provide only the documented JSON/CSV import arguments.','LOCAL_DATA_ARGUMENTS');
  if(!Array.isArray(ids)||!ids.includes(args.id))throw fail('This source is not selected in the current chat or task.','LOCAL_DATA_SELECTION',403);
  if(!['inspect','import'].includes(args.action))throw fail('Choose inspect or import.','LOCAL_DATA_ARGUMENTS');
  if(args.format!==undefined&&!['auto','json','csv'].includes(args.format))throw fail('Choose auto, json or csv format.','LOCAL_DATA_ARGUMENTS');
  if(args.file!==undefined&&typeof args.file!=='string')throw fail('Use the exact selected relative source path.','LOCAL_DATA_ARGUMENTS');
  if(args.action==='import'&&readOnly)return {success:false,recoverable:true,status:'needs_context',code:'LOCAL_DATA_READ_ONLY',written:false,selectionId:args.id,original:true,message:'This task is read-only. The export was not imported and no file was changed.'};
  const registry=await localFiles(),sourceTarget=await registry.resolve(args.id,args.file??''),extension=path.extname(sourceTarget.full).toLowerCase();
  if(!['.json','.csv'].includes(extension))throw fail('Select an actual .json or .csv export. This tool does not decode APKs, archives, or binary files.','LOCAL_DATA_SOURCE_FORMAT');
  const format=extension.slice(1);
  if(args.format&&args.format!=='auto'&&args.format!==format)throw fail('The explicit format does not match the source filename extension.','LOCAL_DATA_SOURCE_FORMAT');
  if(format==='csv'&&args.recordsPath!==undefined)throw fail('recordsPath is supported only for JSON exports.','LOCAL_DATA_ARGUMENTS');
  let outputTarget,outputId;
  if(args.action==='import'){
   if(!Object.hasOwn(args,'expectedSha256')||args.expectedSha256!==null&&(typeof args.expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(args.expectedSha256)))throw fail('Import requires the current output expectedSha256, or null for a new output.','LOCAL_DATA_ARGUMENTS');
   outputId=args.outputId??args.id;
   if(!ids.includes(outputId))throw fail('The output folder is not selected in the current chat or task.','LOCAL_DATA_SELECTION',403);
   const outputItem=(await registry.get([outputId]))[0];
   if(outputItem.kind!=='folder')throw fail('Select an output folder; importing cannot replace an individually selected source file.','LOCAL_DATA_OUTPUT');
   if(typeof args.output!=='string'||!args.output||path.extname(args.output).toLowerCase()!=='.json')throw fail('Choose an explicit relative .json output filename.','LOCAL_DATA_OUTPUT');
   outputTarget=await registry.resolve(outputId,args.output,{forWrite:true});
   await distinctSourceAndOutput(sourceTarget.full,outputTarget.full);
  }
  signal?.throwIfAborted();
  const current=await registry.read(args.id,args.file??'');
  let parsed;
  try{parsed=format==='json'?{records:jsonRecords(current.content,args.recordsPath)}:csvRecords(current.content);}
  catch(error){
   if(error.code==='LOCAL_DATA_FORMAT')Object.assign(error,{nextTool:{name:'local_file_open',arguments:{id:args.id,file:current.file}},guidance:'This record import did not run. Configuration, manifests and environment templates are source files: use local_file_open to read them, then an authorized editing role for changes. For a real record export, use only an exact recordArrays.recordsPath actually returned in sourceShape; never guess $, records or data. An empty complete recordArrays inventory means no supported record-array path was found. No source or output was changed.'});
   throw error;
  }
  const records=parsed.records;
  let description;
  try{description=describe(records,parsed.headers);}catch(error){if(error instanceof RangeError)throw fail('The JSON nesting is too deep to serialize safely. No output was written.');throw error;}
  const source={selectionId:args.id,file:current.file,path:current.path,sha256:current.sha256,format,recordsPath:args.recordsPath??null};
  const result={success:true,action:args.action,selectionId:args.id,file:current.file,path:current.path,original:true,format,...description,source,offline:true,liveData:false,message:'This is a static export. Values are preserved as supplied; availability, freshness and live access have not been verified.'};
  if(args.action==='inspect')return result;
  signal?.throwIfAborted();
  const confirmedInput=await registry.resolve(args.id,args.file??''),confirmedOutput=await registry.resolve(outputId,args.output,{forWrite:true});
  if(canonical(sourceTarget.full)!==canonical(confirmedInput.full)||canonical(outputTarget.full)!==canonical(confirmedOutput.full))throw fail('A selected path changed before importing. No output was written.','LOCAL_DATA_CHANGED',409);
  await distinctSourceAndOutput(confirmedInput.full,confirmedOutput.full);
  const latest=await registry.read(args.id,args.file??'');
  if(latest.sha256!==source.sha256)throw fail('The source export changed while preparing the import. Inspect its current version and retry.','LOCAL_DATA_CHANGED',409);
  const document={schema:'vanta.data-import.v1',importedAt:new Date().toISOString(),source,recordCount:records.length,offline:true,liveData:false,records};
  let content;try{content=JSON.stringify(document,null,2)+'\n';}catch{throw fail('The records could not be serialized as JSON. No output was written.');}
  signal?.throwIfAborted();
  const saved=await registry.write(outputId,args.output,content,{expectedSha256:args.expectedSha256});
  return {...result,...saved,action:'import',source,imported:saved.success===true&&saved.written===true,...(saved.success===true?{message:'Imported '+records.length+' records into the explicit JSON output. The source export was preserved. This static data is not a verified live feed.'}:{})};
 }
 return {execute};
}

async function distinctSourceAndOutput(source,output){
 if(canonical(source)===canonical(output))throw fail('The import output must differ from the source export.','LOCAL_DATA_SOURCE_OVERWRITE',409);
 const [sourceInfo,outputInfo]=await Promise.all([stat(source,{bigint:true}),stat(output,{bigint:true}).catch(error=>{if(error.code==='ENOENT')return null;throw error;})]);
 if(outputInfo&&sourceInfo.ino!==0n&&sourceInfo.dev===outputInfo.dev&&sourceInfo.ino===outputInfo.ino)throw fail('The output is an alias of the source export. Choose a different output file.','LOCAL_DATA_SOURCE_OVERWRITE',409);
}
