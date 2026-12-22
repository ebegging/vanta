import {open,stat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile),HEADER_BYTES=65536;
const worker=fileURLToPath(new URL('./local-archive-inventory.py',import.meta.url));
const fail=(message,code,status=400)=>Object.assign(Error(message),{code,status});
const key=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const version=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
const identical=(a,b)=>version(a)===version(b)&&b.isFile();
const recovery=(message,code,status='needs_context')=>({success:false,recoverable:true,status,code,message,metadataOnly:true,original:true,written:false});
const check=signal=>signal?.throwIfAborted();
const exactEntry=value=>typeof value==='string'&&value.length>0&&value.length<=2048&&!/[\x00-\x1f\x7f]/.test(value);

function classify(bytes,size,filename){
 const begins=hex=>bytes.subarray(0,hex.length/2).equals(Buffer.from(hex,'hex'));
 const result={format:'binary',encoding:null,textCompatible:false,archiveCandidate:false,classificationScope:'header_sample',headerSampleBytes:bytes.length,completeFileSample:BigInt(bytes.length)===size};
 if(['504b0304','504b0506','504b0708'].some(begins))return {...result,format:'zip',archiveCandidate:true,...(/\.apk$/i.test(filename)?{packageKind:'apk-candidate',packageVerified:false}:{})};
 if(begins('255044462d'))return {...result,format:'pdf'};
 if(begins('89504e470d0a1a0a'))return {...result,format:'png'};
 if(begins('ffd8ff'))return {...result,format:'jpeg'};
 if(bytes.subarray(0,6).toString('ascii').match(/^GIF8[79]a$/))return {...result,format:'gif'};
 if(begins('4d5a'))return {...result,format:'windows-executable-candidate'};
 if(begins('7f454c46'))return {...result,format:'elf'};
 if(begins('1f8b'))return {...result,format:'gzip'};
 if(begins('377abcaf271c'))return {...result,format:'7z'};
 if(begins('526172211a07'))return {...result,format:'rar'};
 if(begins('0000feff'))return {...result,format:'text',encoding:'utf-32be'};
 if(begins('fffe0000'))return {...result,format:'text',encoding:'utf-32le'};
 if(begins('fffe'))return {...result,format:'text',encoding:'utf-16le'};
 if(begins('feff'))return {...result,format:'text',encoding:'utf-16be'};
 if(bytes.includes(0))return result;
 try{new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:BigInt(bytes.length)<size});return {...result,format:'text',encoding:begins('efbbbf')?'utf-8-bom':'utf-8',textCompatible:true};}
 catch{return {...result,encoding:'unknown'};}
}

export function createLocalFileInspector({localFiles,pythonCommand,runImpl=run}={}){
 if(typeof localFiles!=='function')throw new TypeError('A selected-original registry provider is required.');
 const python=args=>pythonCommand?pythonCommand(args):process.env.VANTA_PYTHON?[process.env.VANTA_PYTHON,args]:process.platform==='win32'?['py.exe',['-3',...args]]:['python3',args];
 async function bound(id,file,signal,operation){
  check(signal);const registry=await localFiles(),target=await registry.resolve(id,file??'');
  const before=await stat(target.full,{bigint:true});
  if(!before.isFile())throw fail('Choose a regular original file.','LOCAL_INSPECTION_NOT_FILE');
  const canonical=await realpath(target.full),handle=await open(target.full,'r');
  try{
   const opened=await handle.stat({bigint:true});
   if(!identical(before,opened))throw fail('The original changed while it was opened. Choose or inspect it again.','LOCAL_INSPECTION_CHANGED',409);
   const info={selectionId:id,file:target.relative,path:target.full,original:true,bytes:Number(opened.size),fileVersion:version(opened),metadataOnly:true};
   const result=await operation({handle,opened,target,info});check(signal);
   const after=await handle.stat({bigint:true}),resolved=await registry.resolve(id,file??''),named=await stat(target.full,{bigint:true});
   if(!identical(opened,after)||!identical(opened,named)||key(resolved.full)!==key(target.full)||key(await realpath(target.full))!==key(canonical))throw fail('The original changed during inspection. No stale metadata was returned.','LOCAL_INSPECTION_CHANGED',409);
   return {...info,...result};
  }finally{await handle.close();}
 }
 async function inspect(id,file='',{signal}={}){
  return await bound(id,file,signal,async({handle,opened,target})=>{
   const bytes=Buffer.alloc(Number(opened.size<BigInt(HEADER_BYTES)?opened.size:BigInt(HEADER_BYTES)));
   const read=await handle.read(bytes,0,bytes.length,0);
   return {success:true,status:'inspected',...classify(bytes.subarray(0,read.bytesRead),opened.size,target.full),message:'File type was identified from a header sample. No contents were extracted or executed; a text-compatible sample does not validate the rest of the file.'};
  });
 }
 // Internal dispatch preflight: verify identity/version without reading bytes.
 // Use the same registry binding and race checks as a normal inspection.
 async function identity(id,file='',{signal}={}){
  return await bound(id,file,signal,async()=>({success:true,status:'version_verified'}));
 }
 async function archiveRequest(id,file,{prefix,offset,limit,entry,signal}){
  return await bound(id,file,signal,async({opened,target})=>{
   const spec={path:target.full,expected:{ino:String(opened.ino),size:String(opened.size),mtimeNs:String(opened.mtimeNs)},prefix,offset,limit,...(entry!==undefined?{exactEntry:entry}:{})};
   const [command,args]=python(['-I',worker,JSON.stringify(spec)]);
   let output;
   // At most 1000 records, each with 2048 Unicode code points. Python's JSON
   // escapes supplementary characters as twelve bytes; bound the response,
   // rather than the size/count of the archive directory being scanned.
   try{output=await runImpl(command,args,{cwd:path.dirname(worker),windowsHide:true,shell:false,timeout:30000,maxBuffer:32*1024*1024,encoding:'utf8',signal});}
   catch(error){
    if(signal?.aborted)throw signal.reason;
    if(error.code==='ENOENT'||/no python|not installed|not found|unable to locate/i.test(String(error.stderr||'')))return recovery('A local Python 3 runtime is required for archive inventory. Configure VANTA_PYTHON or install Python; nothing was extracted.','LOCAL_ARCHIVE_PYTHON_MISSING','needs_setup');
    if(error.killed||error.code==='ETIMEDOUT')return recovery('Archive metadata inspection exceeded its processing deadline. No entries were extracted.','LOCAL_ARCHIVE_TIMEOUT');
    return recovery('The local archive metadata helper failed. No entries were extracted.','LOCAL_ARCHIVE_PROCESS_FAILED');
   }
   let result;try{result=JSON.parse(output.stdout);}catch{return recovery('The local archive helper returned an invalid metadata response.','LOCAL_ARCHIVE_PROTOCOL');}
   if(!result||typeof result!=='object'||typeof result.success!=='boolean'||result.success&&(!Array.isArray(result.entries)||!Number.isSafeInteger(result.totalEntries)||!Number.isSafeInteger(result.matchedEntries)||typeof result.hasMore!=='boolean'))return recovery('The local archive helper returned incomplete metadata.','LOCAL_ARCHIVE_PROTOCOL');
   if(!result.success)return result;
   const reference=name=>({selectionId:id,file:target.relative,entry:name,filesystemPath:null});
   if(entry!==undefined){
    const count=result.matchedEntries,kind=count===0?'missing_archive_entry':count===1?'archive_entry':'ambiguous_archive_entry';
    if(result.metadataOnly!==true||result.inventoryOnly!==true||result.memberPayloadsOpened!==false||result.memberPayloadsDecoded!==false||result.extracted!==false||result.entry!==entry||count<0||result.totalEntries<count||result.exists!==(count>0)||result.unique!==(count===1)||result.locationKind!==kind||result.entries.length!==Math.min(2,count)||result.entries.some(item=>!item||item.name!==entry||item.nameTruncated!==false)||result.hasMore!==(count>2))return recovery('The local archive helper did not establish an exact member lookup. No entry contents were read.','LOCAL_ARCHIVE_PROTOCOL');
    result={...result,archiveReference:reference(entry)};
   }
   return {...result,entries:result.entries.map(item=>item&&item.nameTruncated===false&&exactEntry(item.name)?{...item,archiveReference:reference(item.name)}:item)};
  });
 }
 async function archive(id,file='',{prefix='',offset=0,limit=200,signal}={}){
  if(typeof prefix!=='string'||prefix.length>2048||/[\x00-\x1f]/.test(prefix)||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>1000)throw fail('Use a literal archive prefix, a non-negative offset and a limit from 1 to 1000.','LOCAL_ARCHIVE_INPUT');
  return await archiveRequest(id,file,{prefix,offset,limit,signal});
 }
 async function archiveFind(id,file='',{entry,signal}={}){
  if(!exactEntry(entry))throw fail('Provide one complete literal archive entry name from 1 to 2048 characters without control characters. Entry names are case-sensitive virtual names, not filesystem paths.','LOCAL_ARCHIVE_INPUT');
  return await archiveRequest(id,file,{prefix:'',offset:0,limit:2,entry,signal});
 }
 return Object.freeze({inspect,identity,archive,archiveFind});
}
