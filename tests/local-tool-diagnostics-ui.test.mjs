import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceRoot=process.env.VANTA_CANDIDATE_ROOT||root;
let runtime=process.env.VANTA_RUNTIME_ROOT;
if(!runtime){const entry=(await readdir(path.join(root,'.vanta-runtime'),{withFileTypes:true}).catch(()=>[])).find(item=>item.isDirectory()&&item.name.startsWith('runtime-'));if(entry)runtime=path.join(root,'.vanta-runtime',entry.name);}
const {JSDOM}=createRequire(path.join(runtime||root,'package.json'))('jsdom');
const [app,activity]=await Promise.all(['app.js','activity.js'].map(file=>readFile(path.join(sourceRoot,'public',file),'utf8')));

function fixture(t){
  const dom=new JSDOM('<!doctype html><article><div class="message-body"></div></article>',{url:'http://localhost/',runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const {window}=dom,{document}=window,article=document.querySelector('article');
  window.eval(activity);
  Object.assign(window,{state:{current:null,currentId:'diagnostic-session'},previewObserve:()=>{},localResultLinks:()=>null,computerActivityView:()=>null,computerObservationGuard:()=>false,browserLoginGuard:()=>false,icon:()=>document.createElement('span')});
  const start=app.indexOf('  function updateAgentPanel('),end=app.indexOf('\n  function testReportView(',start);
  assert.ok(start>=0&&end>start);
  window.eval(app.slice(start,end)+'\nwindow.renderToolDiagnostics=updateAgentPanel;');
  const errorStart=app.indexOf('  function responseErrorText('),errorEnd=app.indexOf('\n  function isOnline(',errorStart);
  assert.ok(errorStart>=0&&errorEnd>errorStart);window.eval(app.slice(errorStart,errorEnd)+'\nwindow.renderResponseError=updateResponseError;');
  const render=actions=>{window.renderToolDiagnostics(article,{id:'diagnostic-message',actions});return article;};
  return {window,article,render};
}

test('typed original opener labels source and metadata separately without inventing reads',t=>{
 const {render}=fixture(t),actions=['text','archive_inventory','file_metadata','missing','directory_inventory'].map((resultType,index)=>({tool:'local_file_open',success:true,resultType,executedTool:resultType==='text'?'local_file_read':resultType==='directory_inventory'?'local_file_list':'local_file_inspect',file:'file-'+index,kind:'read',message:'Recorded outcome.'}));
 const article=render(actions),text=article.textContent;
 for(const label of ['Opened text','Archive inventory only','File metadata only','File not found','Folder inventory'])assert.ok(text.includes(label),label);
 assert.equal(article.querySelector('.agent-error-details'),null);assert.ok([...article.querySelectorAll('.web-source-link')].every(link=>link.title.includes('Operation:')));
 const failed=render([{...actions[1],success:false,error:'Damaged ZIP'}]);assert.match(failed.textContent,/Failed:/);assert.match(failed.querySelector('.agent-error-message').textContent,/Damaged ZIP/);
});

test('failed original reads and listings show their recorded explanations and remain failures',t=>{
  const {render}=fixture(t),actions=[
    {tool:'local_file_read',success:false,recoverable:true,status:'unsupported_format',file:'base.apk',code:'LOCAL_FILE_TEXT_FORMAT',message:'This original is binary, not UTF-8 source text. No file was changed.',detail:'This original is binary, not UTF-8 source text. No file was changed.',guidance:'Use the archive inventory instead of repeating this text read.',nextTool:{name:'local_file_archive_list',arguments:{id:'synthetic-original',file:'base.apk'}}},
    {tool:'local_file_list',success:false,file:'assets',code:'LOCAL_DIRECTORY_MISSING',message:'The selected folder has no filesystem child named assets.',guidance:'Archive members are virtual names. List the archive with prefix assets/.'}
  ];
  const before=structuredClone(actions),article=render(actions),errors=[...article.querySelectorAll('.agent-error-message')].map(node=>node.textContent);
  assert.match(article.querySelector('.web-sources-heading').textContent,/2 failed/);
  assert.match(article.querySelector('.agent-error-details summary').textContent,/2 failed tool actions/);
  assert.equal(errors.length,2);assert.equal(errors[0].split(actions[0].message).length-1,1,'Duplicate message/detail is displayed once.');
  assert.match(errors[0],/Error code: LOCAL_FILE_TEXT_FORMAT/);assert.match(errors[0],/Suggested next tool: local_file_archive_list/);assert.match(errors[0],/Arguments: {"id":"synthetic-original","file":"base.apk"}/);
  assert.ok(errors[0].includes(actions[0].guidance));assert.ok(errors[1].includes(actions[1].message));assert.ok(errors[1].includes(actions[1].guidance));
  assert.match(errors[1],/Error code: LOCAL_DIRECTORY_MISSING/);
  assert.doesNotMatch(article.textContent,/Process exited|No diagnostic output/);
  assert.deepEqual(actions,before,'Rendering must not rewrite failed receipts or claim recovery.');
  assert.ok([...article.querySelectorAll('.web-source-link')].every(node=>node.textContent.startsWith('Failed: ')));
});

test('real process diagnostics and exit codes survive alongside summaries and guidance',t=>{
  const {render}=fixture(t),action={tool:'python_run',success:false,exitCode:7,error:'Python command failed.',message:'The source could not be imported.',detail:'Dependency import failed.',diagnostics:'Traceback: missing package',stderr:'ModuleNotFoundError: fixture_dependency',stdout:'Loading fixture configuration',output:'Traceback: missing package',guidance:'Install the declared dependency in the selected environment.'};
  const article=render([action]),text=article.querySelector('.agent-error-message').textContent;
  for(const key of ['error','message','detail','diagnostics','stderr','stdout','guidance'])assert.ok(text.includes(action[key]),key+' must remain visible');
  assert.match(text,/Recorded process exit code: 7/);assert.equal(text.split(action.diagnostics).length-1,1);
  assert.match(article.querySelector('.web-sources-heading').textContent,/1 failed/);assert.doesNotMatch(text,/No diagnostic/);
});

test('missing diagnostics distinguish unknown tool failure from an actual recorded process exit',t=>{
  const {render}=fixture(t);
  for(const action of [{tool:'local_file_read',success:false},{tool:'local_file_list',success:false,detail:' ',message:''},{tool:'python_run',success:false}]){
    const text=render([action]).querySelector('.agent-error-message').textContent;
    assert.equal(text,'Tool action failed. No diagnostic details were recorded in this saved action.');assert.doesNotMatch(text,/Process exited/);
  }
  const text=render([{tool:'site_task',success:false,exitCode:3}]).querySelector('.agent-error-message').textContent;
  assert.equal(text,'Process exited with code 3. No diagnostic output was captured in this saved action.');
});

test('saved diagnostic objects, guidance, codes and suggested tool arguments are rendered as inert text',t=>{
  const {render,window}=fixture(t),payload='<img src=x onerror="window.diagnosticInjected=true">',actions=[{tool:'local_file_read',success:false,error:{message:'\u001b[31mOriginal read failed '+payload+'\u001b[0m'},detail:'Literal detail '+payload,guidance:'Literal guidance '+payload,code:'LOCAL_FILE_TEXT_FORMAT',nextTool:{name:'local_file_inspect',arguments:{id:'fixture',file:payload}}}];
  const article=render(actions),text=article.querySelector('.agent-error-message').textContent;
  assert.match(text,/Original read failed/);assert.ok(text.includes(payload));assert.ok(text.includes(JSON.stringify(actions[0].nextTool.arguments)));assert.doesNotMatch(text,/\u001b/);
  assert.equal(article.querySelectorAll('img,script').length,0);assert.equal(window.diagnosticInjected,undefined);
});

test('successful inspection does not erase an earlier failed read or turn success into an error',t=>{
  const {render}=fixture(t),failure={tool:'local_file_read',file:'base.apk',success:false,detail:'Binary source requires an inventory tool.'},success={tool:'local_file_archive_list',file:'base.apk',success:true,message:'Inventory read.'};
  const article=render([failure,success]);assert.match(article.querySelector('.web-sources-heading').textContent,/2 tool actions · 1 failed/);assert.equal(article.querySelectorAll('.agent-error-list > li').length,1);assert.match(article.querySelector('.agent-error-message').textContent,/Binary source requires/);
  assert.equal(render([success]).querySelector('.agent-error-details'),null);assert.equal(success.success,true);assert.equal(failure.success,false);
});

test('archive lookups show separate found, absent and duplicate member outcomes without disk-file claims',t=>{
  const {render,window}=fixture(t),base={tool:'local_file_archive_find',file:'base.apk',success:true,metadataOnly:true,inventoryOnly:true};
  const actions=[{...base,entry:'assets/first.json',locationKind:'archive_entry',exists:true,unique:true},{...base,entry:'assets/missing.json',locationKind:'missing_archive_entry',exists:false,unique:false},{...base,entry:'assets/duplicate.json',locationKind:'ambiguous_archive_entry',exists:true,unique:false}];
  const article=render(actions),links=[...article.querySelectorAll('.web-source-link')].map(node=>node.textContent);
  assert.equal(links.length,3);assert.ok(links.some(text=>text.includes('Archive entry found: assets/first.json')));assert.ok(links.some(text=>text.includes('Archive entry absent: assets/missing.json')));assert.ok(links.some(text=>text.includes('Duplicate archive entries: assets/duplicate.json')));
  assert.ok(links.every(text=>text.includes('(inside base.apk)')));assert.equal(article.querySelector('.agent-error-details'),null);
  render([{...base,entry:'<img src=x onerror="window.injected=true">',locationKind:'missing_archive_entry',exists:false}]);assert.equal(article.querySelector('img'),null);assert.equal(window.injected,undefined);
});

function recoveredArchive(){
  const id='synthetic-original',file='base.apk',fileVersion='fixture-version-1',nextTool={name:'local_file_archive_list',arguments:{id,file}};
  return {tool:'local_file_read',success:false,original:true,selectionId:id,file,relativeFile:file,code:'LOCAL_FILE_TEXT_FORMAT',message:'This original is a ZIP archive, not UTF-8 source text.',guidance:'Use local_file_archive_list with the exact nextTool.arguments.',nextTool,inspection:{success:true,selectionId:id,file,fileVersion},automaticRecovery:{observationId:'local-recovery-12345678-1234-1234-1234-123456789abc',reused:false,nextTool:structuredClone(nextTool),result:{success:true,status:'inspected',original:true,selectionId:id,file,fileVersion,metadataOnly:true,inventoryOnly:true,totalEntries:1286,hasMore:true,memberPayloadsOpened:false,memberPayloadsDecoded:false,extracted:false}}};
}

test('completed automatic inventory is visible while the original failed read and guidance stay intact',t=>{
  const {render}=fixture(t),action=recoveredArchive(),before=structuredClone(action);
  for(const reused of [false,true]){
    action.automaticRecovery.reused=reused;
    const article=render([action]),text=article.querySelector('.agent-error-message').textContent;
    assert.match(article.querySelector('.web-sources-heading').textContent,/1 failed/);assert.equal(article.querySelectorAll('.agent-error-list > li').length,1);
    assert.ok(text.includes(action.message));assert.ok(text.includes(action.guidance));assert.match(text,/Original failure guidance \(inspection has since completed\)/);
    assert.match(text,/Completed read-only inspection: local_file_archive_list/);assert.match(text,/Archive contains 1286 entries/);assert.match(text,/inventory page is partial/);assert.match(text,/No archive member contents were opened or decoded/);assert.match(text,/original text operation still failed/);assert.match(text,/does not complete the requested task/);assert.doesNotMatch(text,/Suggested next tool:/);
    assert.equal(text.includes('reused recorded result'),reused);
  }
  action.automaticRecovery.reused=false;assert.deepEqual(action,before,'Displaying recovery must not rewrite failed actions or archive receipts.');
});

test('failed, mismatched or unproven recovery never hides the original suggested diagnostic',t=>{
  const {render}=fixture(t),mutations=[
    action=>{action.automaticRecovery.result.success=false;},
    action=>{action.automaticRecovery.result.status='failed';},
    action=>{action.automaticRecovery.result.error='Runtime unavailable';},
    action=>{action.automaticRecovery.result.recoverable=true;},
    action=>{action.automaticRecovery.result.selectionId='other-original';},
    action=>{action.automaticRecovery.result.fileVersion='stale-version';},
    action=>{action.automaticRecovery.result.file='other.apk';},
    action=>{action.automaticRecovery.nextTool.arguments.file='other.apk';},
    action=>{action.automaticRecovery.nextTool.arguments.file='other.apk';action.nextTool.arguments.file='other.apk';},
    action=>{action.automaticRecovery.nextTool.name='local_file_write';},
    action=>{delete action.automaticRecovery.result.inventoryOnly;},
    action=>{delete action.automaticRecovery.result.metadataOnly;},
    action=>{delete action.automaticRecovery.result.memberPayloadsDecoded;},
    action=>{action.automaticRecovery.result.memberPayloadsOpened=true;},
    action=>{action.automaticRecovery.result.extracted=true;},
    action=>{action.automaticRecovery.result.content='Unsupported payload';},
    action=>{action.automaticRecovery.result.written=true;},
    action=>{delete action.automaticRecovery.observationId;},
    action=>{delete action.inspection;}
  ];
  for(const mutate of mutations){
    const action=recoveredArchive();mutate(action);const article=render([action]),text=article.querySelector('.agent-error-message').textContent;
    assert.match(text,/Suggested next tool:/);assert.doesNotMatch(text,/Completed read-only inspection:/);assert.match(article.querySelector('.web-sources-heading').textContent,/1 failed/);assert.equal(action.success,false);
  }
});

test('automatic recovery diagnostics cannot inject HTML or substitute an unverified tool name',t=>{
  const {render,window}=fixture(t),action=recoveredArchive(),payload='<img src=x onerror="window.recoveryInjected=true">';
  action.automaticRecovery.nextTool.name=payload;action.automaticRecovery.result.message=payload;action.message+=' '+payload;
  const article=render([action]),text=article.querySelector('.agent-error-message').textContent;
  assert.ok(text.includes(payload));assert.doesNotMatch(text,/Completed read-only inspection:/);assert.match(text,/Suggested next tool: local_file_archive_list/);
  assert.equal(article.querySelectorAll('img,script').length,0);assert.equal(window.recoveryInjected,undefined);
});

test('capability-needed response title distinguishes missing supported input and preserves explicit stop status',t=>{
  const {window,article}=fixture(t),message={errorCode:'LOCAL_FILE_CAPABILITY_REQUIRED',error:'Archive metadata was inspected; provide the source or a supported data export.',responseState:'interrupted'};
  window.renderResponseError(article,message);assert.equal(article.querySelector('.response-error strong').textContent,'Supported input required');assert.equal(article.querySelector('.response-error p').textContent,message.error);
  window.renderResponseError(article,{...message,responseState:'stopped'});assert.equal(article.querySelector('.response-error strong').textContent,'Response stopped');
  window.renderResponseError(article,{...message,errorCode:'MODEL_WORK_STALLED'});assert.equal(article.querySelector('.response-error strong').textContent,'Response interrupted');
});
