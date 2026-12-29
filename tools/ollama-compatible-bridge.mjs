import {isOllamaCloudModel} from './model-classification.mjs';
import http from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';

function endpoint(value){
 const url=new URL(value);
 if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!['/v1','/v1/'].includes(url.pathname))throw Error('The local coding bridge requires a numeric loopback /v1 endpoint.');
 return url.origin;
}
function toolArguments(value){
 if(typeof value==='string')value=JSON.parse(value);
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Tool arguments must be a JSON object.');
 return value;
}
function nativeMessages(messages){
 if(!Array.isArray(messages)||!messages.length)throw Error('Provide chat messages.');
 const names=new Map();
 return messages.map(message=>{
  if(!['system','developer','user','assistant','tool'].includes(message.role))throw Error('Unsupported chat message role.');
  let content='',images=[];
  if(typeof message.content==='string')content=message.content;
  else if(Array.isArray(message.content))for(const part of message.content){
   if(part.type==='text'&&typeof part.text==='string')content+=part.text;
   else if(part.type==='image_url'&&/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\r\n]+$/i.test(part.image_url?.url||''))images.push(part.image_url.url.split(',')[1]);
   else throw Error('The local coding bridge supports text and inline base64 images only.');
  }else if(message.content!=null)throw Error('Unsupported message content.');
  const output={role:message.role==='developer'?'system':message.role,content};
  if(images.length)output.images=images;
  if(typeof message.reasoning_content==='string')output.thinking=message.reasoning_content;
  if(message.tool_calls){
   if(!Array.isArray(message.tool_calls))throw Error('Tool calls must be an array.');
   output.tool_calls=message.tool_calls.map(call=>{
    if(call.type!=='function'||typeof call.function?.name!=='string')throw Error('Only function tool calls are supported.');
    if(call.id)names.set(call.id,call.function.name);
    return {...(call.id?{id:call.id}:{}),function:{name:call.function.name,arguments:toolArguments(call.function.arguments)}};
   });
  }
  if(message.role==='tool'){
   if(typeof message.tool_call_id!=='string'||!message.tool_call_id)throw Error('A tool result needs its tool_call_id.');
   output.tool_call_id=message.tool_call_id;
   if(names.has(message.tool_call_id))output.tool_name=names.get(message.tool_call_id);
   else if(typeof message.name==='string')output.tool_name=message.name;
  }
  return output;
 });
}
function nativeRequest(body,model,contextLength){
 if(body.model!==model)throw Error('This coding bridge serves only its designated local model.');
 if(body.n!==undefined&&body.n!==1)throw Error('The local coding bridge supports one completion per request.');
 if(body.tool_choice!==undefined&&!['auto','none'].includes(body.tool_choice))throw Error('This native Ollama bridge supports tool_choice auto or none; forced tool selection is not available.');
 const options={num_ctx:contextLength};
 for(const key of ['temperature','top_p','seed','frequency_penalty','presence_penalty'])if(body[key]!==undefined)options[key]=body[key];
 const prediction=body.max_completion_tokens??body.max_tokens;
 if(prediction!==undefined){if(!Number.isSafeInteger(prediction)||prediction<=0)throw Error('The completion token budget must be a positive integer.');options.num_predict=prediction;}
 if(body.stop!==undefined)options.stop=typeof body.stop==='string'?[body.stop]:body.stop;
 const request={model,messages:nativeMessages(body.messages),stream:body.stream===true,options};
 if(body.tools&&body.tool_choice!=='none'){
  if(!Array.isArray(body.tools)||body.tools.some(tool=>tool.type!=='function'||typeof tool.function?.name!=='string'))throw Error('Only function tools are supported by this coding bridge.');
  request.tools=body.tools;
 }
 if(body.think!==undefined)request.think=body.think;
 else if(typeof body.chat_template_kwargs?.enable_thinking==='boolean')request.think=body.chat_template_kwargs.enable_thinking;
 else if(body.reasoning_effort!==undefined)request.think=body.reasoning_effort==='none'?false:body.reasoning_effort;
 if(body.response_format?.type==='json_object')request.format='json';
 else if(body.response_format?.type==='json_schema'&&body.response_format.json_schema?.schema)request.format=body.response_format.json_schema.schema;
 else if(body.response_format&&body.response_format.type!=='text')throw Error('Unsupported structured-response format.');
 return request;
}
function usage(part){
 if(!Number.isFinite(part.prompt_eval_count)||!Number.isFinite(part.eval_count))return undefined;
 return {prompt_tokens:part.prompt_eval_count,completion_tokens:part.eval_count,total_tokens:part.prompt_eval_count+part.eval_count};
}
function openAITools(calls){
 return (calls||[]).map((call,index)=>({id:call.id||'call_'+randomUUID().replaceAll('-',''),type:'function',index,function:{name:call.function.name,arguments:JSON.stringify(toolArguments(call.function.arguments))}}));
}
const finishReason=(part,hasTools)=>part.done_reason==='length'?'length':hasTools?'tool_calls':'stop';

/** Each bridge belongs to one worker/job and one selected model, not a global proxy. */
export async function startOllamaCompatibleBridge({baseUrl,model,contextLength=16384,signal,fetchImpl=fetch}={}){
 const origin=endpoint(baseUrl);
 if(typeof model!=='string'||!model.trim()||isOllamaCloudModel(model))throw Error('Choose an installed local model for the coding bridge.');
 if(!Number.isSafeInteger(contextLength)||contextLength<1024)throw Error('The coding context must be at least 1024 tokens.');
 signal?.throwIfAborted();
 const probe=await fetchImpl(origin+'/api/version',{redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(3000)]):AbortSignal.timeout(3000)});
 if(probe.status===404)return null;
 if(!probe.ok)throw Error('Local model server probe failed with HTTP '+probe.status+'.');
 const version=await probe.json().catch(()=>null);
 if(typeof version?.version!=='string'||!/^\d+\./.test(version.version))return null;
 const apiKey=randomBytes(32).toString('hex'),requests=new Set();let closing=null;
 const server=http.createServer(async(req,res)=>{
  const controller=new AbortController();requests.add(controller);
  const abort=()=>{if(!res.writableEnded)controller.abort(Error('Coding client disconnected.'));};
  req.once('aborted',abort);res.once('close',abort);
  const json=(status,value)=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));}};
  const errorReply=(status,message)=>{
   const error={error:{message,type:'local_model_error',code:'OLLAMA_BRIDGE_ERROR'}};
   if(res.destroyed||res.writableEnded)return;
   if(res.headersSent){res.write('data: '+JSON.stringify(error)+'\n\n');res.end('data: [DONE]\n\n');}
   else json(status,error);
  };
  try{
   if(req.headers.authorization!=='Bearer '+apiKey){json(401,{error:{message:'Coding bridge authentication required.'}});return;}
   if(req.method==='GET'&&req.url==='/v1/models'){json(200,{object:'list',data:[{id:model,object:'model',owned_by:'local-ollama'}]});return;}
   if(req.method!=='POST'||req.url!=='/v1/chat/completions'){json(404,{error:{message:'Unsupported local coding endpoint.'}});return;}
   let raw='';const inputDecoder=new TextDecoder();for await(const chunk of req)raw+=inputDecoder.decode(chunk,{stream:true});raw+=inputDecoder.decode();
   let request;try{request=nativeRequest(JSON.parse(raw),model,contextLength);}catch(error){errorReply(400,error.message);return;}
   const response=await fetchImpl(origin+'/api/chat',{method:'POST',redirect:'error',signal:controller.signal,headers:{'content-type':'application/json'},body:JSON.stringify(request)});
   if(!response.ok){const detail=await response.text();let message=detail;try{const value=JSON.parse(detail);message=typeof value.error==='string'?value.error:value.error?.message||detail;}catch{}errorReply(response.status,message.slice(0,12000)||'Local model request failed.');return;}
   const base={id:'chatcmpl_'+randomUUID().replaceAll('-',''),created:Math.floor(Date.now()/1000),model};
   if(!request.stream){
    const value=await response.json();if(value.error)throw Error(typeof value.error==='string'?value.error:JSON.stringify(value.error));if(value.done!==true)throw Error('Ollama returned no confirmed completed response.');
    const tools=openAITools(value.message?.tool_calls).map(({index,...call})=>call),message={role:'assistant',content:value.message?.content||null,...(tools.length?{tool_calls:tools}:{}),...(value.message?.thinking?{reasoning_content:value.message.thinking}:{})};
    json(200,{...base,object:'chat.completion',choices:[{index:0,message,finish_reason:finishReason(value,tools.length>0)}],...(usage(value)?{usage:usage(value)}:{})});return;
   }
   if(!response.body)throw Error('Ollama returned no response stream.');
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive'});
   const send=(delta,finish_reason=null,stats)=>{if(!res.destroyed&&!res.writableEnded)res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}],...(stats?{usage:stats}:{})})+'\n\n');};
   send({role:'assistant'});
   let pending='',done=false,toolIndex=0;const decoder=new TextDecoder(),seenToolCalls=new Map();
   const consume=line=>{
    if(!line.trim())return;
    if(done)throw Error('Ollama emitted data after its completed response.');
    const value=JSON.parse(line);if(value.error)throw Error(typeof value.error==='string'?value.error:JSON.stringify(value.error));
    const delta={};if(value.message?.content)delta.content=value.message.content;if(value.message?.thinking)delta.reasoning_content=value.message.thinking;
    if(value.message?.tool_calls?.length){
     delta.tool_calls=[];
     for(const original of value.message.tool_calls){const call=openAITools([original])[0],index=Number.isSafeInteger(original.function?.index)?original.function.index:toolIndex;toolIndex=Math.max(toolIndex,index+1);const signature=JSON.stringify(call.function),previous=seenToolCalls.get(index);if(previous){if(previous!==signature)throw Error('Ollama changed an already emitted tool call.');continue;}seenToolCalls.set(index,signature);delta.tool_calls.push({...call,index});}
     if(!delta.tool_calls.length)delete delta.tool_calls;
    }
    if(Object.keys(delta).length)send(delta);
    if(value.done){done=true;send({},finishReason(value,seenToolCalls.size>0),usage(value));}
   };
   for await(const chunk of response.body){pending+=decoder.decode(chunk,{stream:true});const lines=pending.split(/\r?\n/);pending=lines.pop();for(const line of lines)consume(line);}
   pending+=decoder.decode();if(pending.trim())consume(pending);if(!done)throw Error('Ollama stream ended without a completed response.');
   if(!res.destroyed&&!res.writableEnded)res.end('data: [DONE]\n\n');
  }catch(error){if(!controller.signal.aborted)errorReply(502,error.message);}
  finally{requests.delete(controller);req.removeListener('aborted',abort);res.removeListener('close',abort);controller.abort();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const close=()=>closing??=(async()=>{signal?.removeEventListener('abort',onAbort);for(const request of requests)request.abort(Error('Coding bridge closed.'));server.closeAllConnections();await new Promise(resolve=>server.close(resolve));})();
 const port=server.address().port,onAbort=()=>{void close();};signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted){await close();signal.throwIfAborted();}
 return {baseUrl:'http://127.0.0.1:'+port+'/v1',apiKey,close};
}
