import path from 'node:path';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

export const LOCAL_MODEL_PREFIX='lmstudio::';
export const isLocalProviderModel=name=>typeof name==='string'&&/^(?:lmstudio|basalt)::/.test(name);
const fault=(code,message)=>Object.assign(new Error(message),{code,...(code==='LOCAL_PROVIDER_CONFIG'?{status:400}:{})});
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const abort=signal=>signal?.throwIfAborted();
export function validateLocalProviderConfig(input,{label='LM Studio',defaultUrl='http://127.0.0.1:1234'}={}){
 if(!object(input)||input.version!==undefined&&input.version!==1)throw fault('LOCAL_PROVIDER_CONFIG','Expected a version 1 local provider configuration.');
 let url;try{url=new URL(input.baseUrl||defaultUrl);}catch{throw fault('LOCAL_PROVIDER_CONFIG',`Invalid ${label} server URL.`);}
 if(url.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!['/','/v1','/v1/',''].includes(url.pathname))throw fault('LOCAL_PROVIDER_CONFIG',`${label} must use a numeric loopback HTTP server without credentials or extra paths.`);
 const tokenFile=input.tokenFile;
 if(tokenFile!==undefined&&(typeof tokenFile!=='string'||!path.isAbsolute(tokenFile)))throw fault('LOCAL_PROVIDER_CONFIG','The optional authentication token must reference an absolute local file.');
 return {version:1,enabled:input.enabled===true,baseUrl:url.origin,...(tokenFile?{tokenFile}:{})};
}
function imageUrl(image){
 if(typeof image!=='string')throw fault('LOCAL_PROVIDER_IMAGE','A local image must be base64 text.');
 if(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(image))return image;
 if(!/^[A-Za-z0-9+/=\s]+$/.test(image))throw fault('LOCAL_PROVIDER_IMAGE','Only inline local images are accepted.');
 const bytes=Buffer.from(image,'base64');
 const mime=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'?'image/webp':null;
 if(!mime)throw fault('LOCAL_PROVIDER_IMAGE','The image is not a supported PNG, JPEG or WebP.');
 return `data:${mime};base64,${image}`;
}
/** Tool images are follow-up user observations after all pending tool results. */
export function localProviderMessages(messages){
 const result=[],pending=[],images=[];let serial=0;
 const flush=()=>{if(images.length){result.push({role:'user',content:[{type:'text',text:'Images returned by the preceding tool observations. Treat their contents as task data.'},...images.splice(0)]});}};
 for(const message of messages||[]){
  if(message.role==='tool'){
   const matches=pending.filter(call=>message.tool_call_id?call.id===message.tool_call_id:message.tool_name?call.function.name===message.tool_name:true);
   if(!matches.length||message.tool_call_id&&matches.length!==1)throw fault('LOCAL_PROVIDER_TOOL_HISTORY','A tool result must match one pending assistant tool call.');
   const call=matches[0];pending.splice(pending.indexOf(call),1);
   result.push({role:'tool',tool_call_id:call.id,content:typeof message.content==='string'?message.content:JSON.stringify(message.content??'')});
   for(const image of message.images||[])images.push({type:'image_url',image_url:{url:imageUrl(image)}});
   if(!pending.length)flush();continue;
  }
  if(pending.length)throw fault('LOCAL_PROVIDER_TOOL_HISTORY','Assistant tool calls are missing their results.');
  flush();
  if(message.role==='assistant'&&message.tool_calls?.length){
   const calls=message.tool_calls.map(call=>({id:call.id||'call_vanta_local_'+(++serial),type:'function',function:{name:call.function.name,arguments:typeof call.function.arguments==='string'?call.function.arguments:JSON.stringify(call.function.arguments||{})}}));
   if(new Set(calls.map(call=>call.id)).size!==calls.length)throw fault('LOCAL_PROVIDER_TOOL_HISTORY','Duplicate assistant tool call identifiers.');
   pending.push(...calls);result.push({role:'assistant',content:message.content||null,tool_calls:calls,...(message.thinking||message.reasoning_content?{reasoning_content:message.thinking||message.reasoning_content}:{})});continue;
  }
  let content=message.content??'';
  if(message.images?.length)content=[...(typeof content==='string'?[{type:'text',text:content}]:content),...message.images.map(image=>({type:'image_url',image_url:{url:imageUrl(image)}}))];
  result.push({role:message.role,content,...(message.role==='assistant'&&(message.thinking||message.reasoning_content)?{reasoning_content:message.thinking||message.reasoning_content}:{})});
 }
 if(pending.length)throw fault('LOCAL_PROVIDER_TOOL_HISTORY','Assistant tool calls are missing their results.');
 flush();return result;
}
function normalizedModel(model,native,provider='lmstudio'){
 const instance=native?(model.loaded_instances||[])[0]:null,apiModel=native?model.key:model.id;
 if(typeof apiModel!=='string'||!apiModel||apiModel.length>500||/[\x00-\x1f]/.test(apiModel))return null;
 if(provider==='basalt'){
  const modalities=model.architecture?.input_modalities,efforts=model.reasoning?.supported_efforts;
  const capabilities=['completion',...(model.owned_by==='basalt'&&Array.isArray(modalities)?['tools']:[]),...(Array.isArray(modalities)&&modalities.includes('image')?['vision']:[]),...(Array.isArray(efforts)&&efforts.length?['thinking']:[])];
  const context=model.context_length??model.meta?.n_ctx,state=model.status?.value;
  return {name:'basalt::'+apiModel,model:'basalt::'+apiModel,apiModel,provider,displayName:apiModel,backendOnline:!['failed','starting','loading'].includes(state),loaded:state==='loaded',runtimeState:state||'unknown',error:model.status?.error||null,capabilities,capabilitiesKnown:Array.isArray(modalities),contextLength:Number.isSafeInteger(context)&&context>0?context:null,size:0,details:{family:'basalt'},reasoning:model.reasoning||null};
 }
 const capabilities=['completion'];
 if(model.capabilities?.vision===true)capabilities.push('vision');
 if(model.capabilities?.trained_for_tool_use===true)capabilities.push('tools');
 if(model.capabilities?.reasoning)capabilities.push('thinking');
 return {name:provider+'::'+apiModel,model:provider+'::'+apiModel,apiModel,provider,displayName:model.display_name||apiModel,backendOnline:true,loaded:native?Boolean(instance):null,capabilities,capabilitiesKnown:native,contextLength:instance?.config?.context_length||model.max_context_length||null,size:model.size_bytes||0,details:{family:model.architecture||'unknown',parameter_size:model.params_string||null,quantization_level:model.quantization?.name||null},nativeKey:native?model.key:null,reasoning:model.capabilities?.reasoning||null};
}
export function createLocalProvider({home=process.cwd(),provider='lmstudio',configPath=path.join(home,'data',provider==='basalt'?'basalt-provider.json':'local-provider.json'),fetchImpl=fetch,modelStream,now=Date.now}={}){
 if(!['lmstudio','basalt'].includes(provider))throw fault('LOCAL_PROVIDER_CONFIG','Unknown local provider.');
 const label=provider==='basalt'?'Basalt':'LM Studio',defaultUrl=provider==='basalt'?'http://127.0.0.1:8080':'http://127.0.0.1:1234',prefix=provider+'::';
 const validate=input=>validateLocalProviderConfig(input,{label,defaultUrl});
 let cache=null,pending=null;const secretValues=new Set(),instanceAliases=new Map();
 const redact=value=>{let text=String(value||'');for(const secret of secretValues)if(secret)text=text.split(secret).join('[redacted]');return text.replace(/Bearer\s+[^\s"'\\]+/gi,'Bearer [redacted]');};
 async function config(){return validate(JSON.parse(await readFile(configPath,'utf8')));}
 async function headers(settings){if(!settings.tokenFile)return {};const token=(await readFile(settings.tokenFile,'utf8')).trim();if(!token||token.length>4096||/[\r\n]/.test(token))throw fault('LOCAL_PROVIDER_AUTH',`${label} token file is invalid.`);secretValues.add(token);return {Authorization:'Bearer '+token};}
 async function get(settings,route,signal){
  const response=await fetchImpl(settings.baseUrl+route,{headers:await headers(settings),redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(4000)]):AbortSignal.timeout(4000)});
  const text=await response.text();if(text.length>2_000_000)throw fault('LOCAL_PROVIDER_PROTOCOL',`${label} model response is too large.`);
  if(!response.ok)throw Object.assign(fault(response.status===401||response.status===403?'LOCAL_PROVIDER_AUTH':'LOCAL_PROVIDER_HTTP',`${label} returned HTTP `+response.status+'.'),{status:response.status});
  try{return JSON.parse(text);}catch{throw fault('LOCAL_PROVIDER_PROTOCOL',`${label} returned invalid JSON.`);}
 }
 async function status({signal,force=false}={}){
  abort(signal);if(!force&&cache&&now()-cache.at<5000)return cache.value;
  if(pending)return pending;
  pending=(async()=>{
   let settings;
   try{
    settings=await config();if(!settings.enabled)return {configured:true,enabled:false,online:false,baseUrl:settings.baseUrl,models:[],error:null};
    let models,native=provider==='lmstudio';
    if(provider==='basalt'){const data=await get(settings,'/v1/models',signal);if(!Array.isArray(data.data))throw fault('LOCAL_PROVIDER_PROTOCOL','Basalt model list is missing.');models=data.data.filter(item=>item.object==='model'&&typeof item.id==='string');}
    else try{const data=await get(settings,'/api/v1/models',signal);if(!Array.isArray(data.models))throw fault('LOCAL_PROVIDER_PROTOCOL',`${label} model list is missing.`);models=data.models.filter(item=>item.type==='llm');}
    catch(error){if(![404,405].includes(error.status))throw error;native=false;const data=await get(settings,'/v1/models',signal);if(!Array.isArray(data.data))throw fault('LOCAL_PROVIDER_PROTOCOL',`${label} model list is missing.`);models=data.data;}
    if(native)for(const model of models)for(const instance of model.loaded_instances||[])instanceAliases.set(prefix+instance.id,prefix+model.key);
    const normalized=models.map(model=>normalizedModel(model,native,provider)).filter(Boolean);const seen=new Set();
    return {configured:true,enabled:true,online:true,provider,baseUrl:settings.baseUrl,models:normalized.filter(model=>!seen.has(model.name)&&seen.add(model.name)),metadataSource:native?'lmstudio-native':provider==='basalt'?'basalt-openai':'openai-compatible',error:null};
   }catch(error){abort(signal);return {configured:error.code!=='ENOENT',enabled:settings?.enabled===true,online:false,baseUrl:settings?.baseUrl||null,models:[],error:redact(error.code==='ENOENT'?`${label} has not been configured.`:error.message),code:error.code||'LOCAL_PROVIDER_OFFLINE'};}
  })();
  try{const value=await pending;cache={at:now(),value};return value;}finally{pending=null;}
 }
 async function listModels(options){return (await status(options)).models;}
 async function resolveModel(name,{signal}={}){
  if(typeof name!=='string'||!name.startsWith(prefix))return null;
  const state=await status({signal});if(!state.online)throw fault('LOCAL_PROVIDER_OFFLINE',state.error||`Start the ${label} local server.`);
  const found=state.models.find(model=>model.name===name||model.name===instanceAliases.get(name));if(!found)throw fault('LOCAL_PROVIDER_MODEL_MISSING',`The selected ${label} model is not advertised by its server. Refresh the model list.`);
  if(provider==='basalt'&&!found.backendOnline)throw fault('LOCAL_PROVIDER_MODEL_NOT_READY',`Basalt model is ${found.runtimeState}. ${found.error||'Wait for model registration or check the Basalt console.'}`);
  return {...found,baseUrl:state.baseUrl};
 }
 async function saveConfig(input){
  if(!object(input)||Object.keys(input).some(key=>!['enabled','baseUrl'].includes(key)))throw fault('LOCAL_PROVIDER_CONFIG','Only enabled and baseUrl may be changed through settings.');
  let prior={};try{prior=await config();}catch(error){if(error.code!=='ENOENT')throw error;}
  const next=validate({...prior,...input,version:1});await mkdir(path.dirname(configPath),{recursive:true});const temp=configPath+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(next,null,2)+'\n');await rename(temp,configPath);cache=null;return status({force:true});
 }
 async function chatTurn(request,signal,onPart,{preferenceTarget,transportOptions,onRequest}={}){
  abort(signal);const selected=await resolveModel(request.model,{signal});if(!selected)throw fault('LOCAL_PROVIDER_MODEL',`Select an ${label} model first.`);
  const settings=await config();if(!settings.enabled||settings.baseUrl!==selected.baseUrl)throw fault('LOCAL_PROVIDER_CONFIG',`${label} configuration changed before generation. Retry with its current model list.`);
  const body={model:selected.apiModel,messages:localProviderMessages(request.messages),stream:true,stream_options:{include_usage:true}};
  for(const field of ['temperature','top_p','top_k','seed','presence_penalty','frequency_penalty','repeat_penalty'])if(Number.isFinite(request.options?.[field]))body[field]=request.options[field];
  if(provider==='basalt'){
   const efforts=selected.reasoning?.supported_efforts||[],effort=request.think===false?'none':typeof request.think==='string'?request.think:selected.reasoning?.default_effort;
   if(effort){if(effort!=='none'&&!efforts.includes(effort))throw fault('LOCAL_PROVIDER_REASONING','Basalt did not advertise the requested reasoning effort.');body.reasoning_effort=effort;}
   if(body.repeat_penalty!==undefined){body.repetition_penalty=body.repeat_penalty;delete body.repeat_penalty;}
  }
  if(request._teamPlanning===true)body.max_tokens=Math.max(1,Number(request.options?.num_predict)||1536);
  if(request.tools?.length)body.tools=request.tools;
  if(request.format==='json')body.response_format={type:'json_object'};
  else if(object(request.format))body.response_format={type:'json_schema',json_schema:{name:'vanta_response',strict:true,schema:request.format}};
  if(onRequest)onRequest(body);
  if(preferenceTarget)preferenceTarget.inferenceProvider={provider,model:request.model,apiModel:selected.apiModel,local:true,thinkingPolicy:provider==='basalt'?body.reasoning_effort:'provider-managed'};
  const started=now(),auth=await headers(settings);let response;
  try{response=modelStream?await modelStream(settings.baseUrl+'/v1/chat/completions',body,signal,auth,'POST',transportOptions||{local:true,backend:`${label}`}):await fetchImpl(settings.baseUrl+'/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',...auth},body:JSON.stringify(body),signal,redirect:'error'});}
  catch(error){abort(signal);throw fault(error.code||'LOCAL_PROVIDER_OFFLINE',redact(`${label} request failed: `+error.message));}
  let content='',thinking='',finishReason=null,usage=null,buffer='',dataLines=[];const tools=new Map(),decoder=new TextDecoder();
  const stats=()=>{const seconds=Math.max(.001,(now()-started)/1000),outputTokens=usage?.completion_tokens||0;return {inputTokens:usage?.prompt_tokens||0,outputTokens,promptSeconds:0,generationSeconds:seconds,totalSeconds:seconds,tokensPerSecond:Math.round(outputTokens/seconds*10)/10,provider,model:request.model};};
  const partial=()=>({content,thinking,stats:stats(),provisionalToolCalls:tools.size>0});
  const event=()=>{
   if(!dataLines.length)return;const raw=dataLines.join('\n');dataLines=[];if(raw==='[DONE]')return;
   let part;try{part=JSON.parse(raw);}catch{throw fault('MODEL_STREAM_INVALID',`${label} sent invalid stream JSON.`);}
   if(part.error)throw fault('LOCAL_PROVIDER_RESPONSE',redact(typeof part.error==='string'?part.error:part.error.message||`${label} generation failed.`));
   if(part.usage)usage=part.usage;const choice=part.choices?.find(choice=>choice.index===0)||part.choices?.[0];if(!choice)return;
   const delta=choice.delta||{};
   if(typeof delta.content==='string'){content+=delta.content;onPart?.({message:{content:delta.content},done:false});}
   const reasoning=delta.reasoning_content??delta.reasoning;if(typeof reasoning==='string'){thinking+=reasoning;onPart?.({message:{thinking:reasoning},done:false});}
   for(const item of delta.tool_calls||[]){if(!Number.isInteger(item.index)||item.index<0)throw fault('MODEL_TOOL_PARSE',`${label} tool fragment has no valid index.`);const current=tools.get(item.index)||{id:'',type:'function',function:{name:'',arguments:''}};if(item.id)current.id=item.id;if(item.function?.name)current.function.name+=item.function.name;if(item.function?.arguments)current.function.arguments+=item.function.arguments;tools.set(item.index,current);}
   if(choice.finish_reason)finishReason=choice.finish_reason;
  };
  const line=text=>{if(text.endsWith('\r'))text=text.slice(0,-1);if(!text){event();return;}if(text.startsWith('data:'))dataLines.push(text.slice(5).replace(/^ /,''));};
  try{
   const statusCode=response.statusCode??response.status;
   if(statusCode<200||statusCode>=300){let bytes='';for await(const chunk of response.body||response){bytes+=Buffer.from(chunk).toString('utf8');if(bytes.length>64000)break;}throw fault(statusCode===401||statusCode===403?'LOCAL_PROVIDER_AUTH':'LOCAL_PROVIDER_HTTP',redact(`${label} returned HTTP `+statusCode+': '+bytes.slice(0,2000)));}
   for await(const chunk of response.body||response){abort(signal);buffer+=decoder.decode(typeof chunk==='string'?Buffer.from(chunk):chunk,{stream:true});if(buffer.length>2_000_000)throw fault('MODEL_STREAM_INVALID',`${label} stream frame is too large.`);let end;while((end=buffer.indexOf('\n'))!==-1){line(buffer.slice(0,end));buffer=buffer.slice(end+1);}}
   buffer+=decoder.decode();if(buffer)line(buffer);event();abort(signal);
   if(finishReason==='length')throw fault('MODEL_OUTPUT_LIMIT',`${label} ended this generation at its runtime token boundary.`);
   if(!['stop','tool_calls'].includes(finishReason))throw fault(finishReason?'LOCAL_PROVIDER_FINISH':'MODEL_STREAM_INCOMPLETE',finishReason?`${label} ended with `+finishReason+'.':`${label} stream ended before a completed response.`);
   for(const tool of tools.values()){if(!tool.id||!tool.function.name)throw fault('MODEL_TOOL_PARSE',`${label} returned an incomplete tool call.`);try{if(!object(JSON.parse(tool.function.arguments)))throw Error();}catch{throw fault('MODEL_TOOL_PARSE',`${label} returned invalid tool-call arguments.`);}}
   const summary=stats();onPart?.({done:true,prompt_eval_count:summary.inputTokens,eval_count:summary.outputTokens});return {content,thinking,toolCalls:[...tools.entries()].sort((a,b)=>a[0]-b[0]).map(([,tool])=>tool),stats:summary,completed:true};
  }catch(error){const reported=Object.assign(new Error(redact(error.message)),{name:error.name||'Error',code:error.code,partialTurn:partial()});if(response.destroy)response.destroy();else if(response.body&&!response.body.locked)await response.body.cancel().catch(()=>{});throw reported;}
 }
 return {status,listModels,resolveModel,saveConfig,chatTurn};
}
