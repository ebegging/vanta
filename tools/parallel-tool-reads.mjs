// Concurrent observations, ordered consumption. Anything not explicitly listed
// is a barrier: commands, edits and shared browser/desktop sessions stay ordered.
export const PARALLEL_READ_TOOLS=new Set(['site_files','site_read','site_grep','site_excerpt','local_file_list','local_file_open','local_file_inspect','local_file_archive_list','local_file_archive_find','file_list','file_read','search_web','read_web_page']);
function targetKey(call){
 let args=call.function.arguments;try{if(typeof args==='string')args=JSON.parse(args);}catch{return JSON.stringify(call.function);}
 if(!args||typeof args!=='object')return JSON.stringify(call.function);
 if(['search_web','read_web_page'].includes(call.function.name))return call.function.name+':'+JSON.stringify(args);
 return JSON.stringify([args.id||args.project||'computer',String(args.file??args.path??'').replaceAll('\\','/').replace(/^\.\//,'').replace(/\/+$/,'').toLowerCase()]);
}
export function createParallelReadBatch(calls,{eligible=()=>true,execute,onStart=()=>null,onFinish=()=>{},signal,concurrency=4}={}){
 if(!Array.isArray(calls)||typeof execute!=='function')throw TypeError('A tool-call array and executor are required.');
 if(!Number.isInteger(concurrency)||concurrency<1||concurrency>4)throw RangeError('Read concurrency must be between one and four.');
 const records=new Map();
 const allowed=call=>PARALLEL_READ_TOOLS.has(call?.function?.name)&&eligible(call);
 return {
  has:call=>records.has(call),event:call=>records.get(call)?.event,
  async start(call){
   if(records.has(call)||signal?.aborted||!allowed(call))return;
   const index=calls.indexOf(call);if(index<0)throw Error('Tool call is not in this batch.');
   const wave=[],keys=new Set();
   for(const item of calls.slice(index,index+concurrency)){
    if(!allowed(item)||records.has(item))break;
    const key=targetKey(item);if(keys.has(key))break;keys.add(key);wave.push(item);
   }
   if(wave.length<2)return;
   // Reserve every receipt before dispatch. Settle every started read before
   // returning, including failures/cancellation; never leave background reads.
   for(const item of wave)records.set(item,{event:onStart(item,{size:wave.length}),settled:false});
   await Promise.all(wave.map(async item=>{
    const record=records.get(item);
    try{signal?.throwIfAborted();record.value=await execute(item);}catch(error){record.error=error;}
    record.settled=true;onFinish(item,record.event,record.value,record.error);
   }));
  },
  async run(call,fallback){const record=records.get(call);if(!record)return await fallback();if(!record.settled)throw Error('Parallel read has not settled.');if(record.error)throw record.error;return record.value;}
 };
}
