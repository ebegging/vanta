import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const file=path.join(root,'credentials/admin.json');
try{await readFile(file);}catch(error){if(error.code!=='ENOENT')throw error;await writeFile(file,JSON.stringify({email:'vanta-local@example.invalid',password:randomBytes(36).toString('base64url'),sessionSecret:randomBytes(48).toString('base64url')},null,2),{flag:'wx'});}
const environment={DATA_DIR:path.join(root,'data'),STATIC_DIR:path.join(root,'static'),CACHE_DIR:path.join(root,'cache'),HF_HOME:path.join(root,'huggingface'),TORCH_HOME:path.join(root,'torch'),TEMP:path.join(root,'temp'),TMP:path.join(root,'temp'),PYTHONPYCACHEPREFIX:path.join(root,'pycache'),WEBUI_AUTH:'true',WEBUI_URL:'http://127.0.0.1:18810',ENV:'prod',ENABLE_API_KEYS:'true',ENABLE_SIGNUP:'false',ENABLE_OAUTH:'false',ENABLE_OPENAI_API:'false',ENABLE_OLLAMA_API:'true',OLLAMA_BASE_URL:'http://127.0.0.1:11434',EMBEDDING_ENGINE:'ollama',EMBEDDING_MODEL:'nomic-embed-text:latest',EMBEDDING_OLLAMA_BASE_URL:'http://127.0.0.1:11434',RAG_TEXT_SPLITTER:'character',CHUNK_SIZE:'1000',CHUNK_OVERLAP:'100',OFFLINE_MODE:'true',HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',DO_NOT_TRACK:'true',ANONYMIZED_TELEMETRY:'false',ENABLE_WEB_SEARCH:'false',ENABLE_CODE_EXECUTION:'false',ENABLE_CODE_INTERPRETER:'false',CORS_ALLOW_ORIGIN:'http://127.0.0.1:18810;http://localhost:18810',ENABLE_API_KEYS_ENDPOINT_RESTRICTIONS:'true',API_KEYS_ALLOWED_ENDPOINTS:'/api/models,/api/v1/files,/api/v1/knowledge,/api/v1/retrieval'};
for(const name of ['static','huggingface','torch','pycache'])await mkdir(path.join(root,name),{recursive:true});
await writeFile(path.join(root,'runtime.json'),JSON.stringify({version:'0.14.3',environment},null,2)+'\n');
const config={enabled:true,version:'0.14.3',baseUrl:'http://127.0.0.1:18810',apiKeyFile:path.join(root,'credentials/api-key.txt'),pythonPath:path.join(root,'venv/Scripts/python.exe'),scriptPath:path.join(root,'run-server.py'),cwd:root,embedding:{baseUrl:'http://127.0.0.1:11434',model:'nomic-embed-text:latest'}};
await writeFile(path.join(root,'knowledge-services.json'),JSON.stringify(config,null,2)+'\n');
console.log(JSON.stringify({prepared:true,credentialsPrinted:false,root}));
