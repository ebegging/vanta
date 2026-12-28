import path from 'node:path';
import {mkdirSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';

// Persist each exact schema once before referring to it from saved contexts.
// If storage fails, retain the original definitions rather than lose evidence.
export function createPreferenceSchemaStore(directory){
  const saved=new Set();
  const digest=text=>createHash('sha256').update(text).digest('hex');
  return {
    capture(tools){
      if(!Array.isArray(tools)||!tools.length)return tools;
      const text=JSON.stringify(tools),sha256=digest(text),file=path.join(directory,sha256+'.json');
      if(!saved.has(sha256)){
        const temporary=file+'.'+randomUUID()+'.tmp';
        try{mkdirSync(directory,{recursive:true});writeFileSync(temporary,text,{flag:'wx'});renameSync(temporary,file);saved.add(sha256);}
        catch{try{unlinkSync(temporary);}catch{}return tools;}
      }
      return {kind:'tool_schema_reference',sha256,count:tools.length,names:tools.map(tool=>tool?.function?.name||tool?.name||'unknown')};
    },
    async hydrate(context){
      const reference=context?.request?.tools;
      if(reference?.kind!=='tool_schema_reference')return context;
      if(!/^[a-f0-9]{64}$/.test(reference.sha256||''))throw Object.assign(Error('Saved feedback tool-schema reference is invalid.'),{code:'PREFERENCE_SCHEMA_INVALID',status:409});
      let text;
      try{text=await readFile(path.join(directory,reference.sha256+'.json'),'utf8');}
      catch{throw Object.assign(Error('The exact saved tool schemas are unavailable. Feedback was not recorded with incomplete context.'),{code:'PREFERENCE_SCHEMA_MISSING',status:409});}
      if(digest(text)!==reference.sha256)throw Object.assign(Error('Saved feedback tool schemas failed their integrity check.'),{code:'PREFERENCE_SCHEMA_INVALID',status:409});
      const tools=JSON.parse(text);
      if(!Array.isArray(tools)||tools.length!==reference.count)throw Object.assign(Error('Saved feedback tool schemas do not match the context reference.'),{code:'PREFERENCE_SCHEMA_INVALID',status:409});
      return {...context,request:{...context.request,tools}};
    }
  };
}
