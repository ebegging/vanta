/** Resolve a Node entry point without invoking a shell or guessing a package script. */
export async function projectNodeArguments(args,{resolveFile}={}){
 if(!Array.isArray(args)||!args.length||args.some(value=>typeof value!=='string'||/[\x00\r\n]/.test(value)))throw Error('For script="node", supply literal args with an existing JavaScript entry file, e.g. ["--test","test/timer.test.js"].');
 const result=[];let mode='run',entries=0,applicationArgs=false;
 for(const arg of args){
  if(applicationArgs){result.push(arg);continue;}
  if(arg.startsWith('-')){
   if(arg==='--test'){mode='test';result.push(arg);continue;}
   if(arg==='--check'||arg==='-c'){mode='check';result.push('--check');continue;}
   if(mode==='test'&&/^--test-(?:concurrency=[1-9]\d{0,2}|reporter=(?:spec|tap|dot|junit))$/.test(arg)){result.push(arg);continue;}
   throw Error('Unsupported Node option. Use --test or --check with exact project file paths, or a reviewed package.json script for other Node options.');
  }
  if(!/\.(?:mjs|cjs|js)$/i.test(arg))throw Error('Choose an existing .js, .mjs or .cjs entry file from site_files; globs and shell commands are not entry paths.');
  const target=await resolveFile(arg);result.push(target.full);entries++;
  if(mode!=='test')applicationArgs=true;
 }
 if(!entries)throw Error('Provide at least one exact JavaScript entry file from site_files. No command was launched.');
 return result;
}
