import test from 'node:test';
import assert from 'node:assert/strict';
import {isolatedBrowserTaskUrl,createBrowserToolCatalog,createBrowserObservationMemory,unfinishedBrowserGame} from '../tools/browser-task-context.mjs';

test('explicit one-page interactions get an initial isolated observation',()=>{
 assert.equal(isolatedBrowserTaskUrl('Open https://example.com/demo and complete its numeric-memory CAPTCHA minigame.'),'https://example.com/demo');
 assert.equal(isolatedBrowserTaskUrl('Click the menu at http://127.0.0.1:12345/demo.'),'http://127.0.0.1:12345/demo');
});
test('discussion, ambiguity, existing sessions and denied navigation do not open an isolated page',()=>{
 for(const text of ['Explain https://example.com/demo.','Open https://example.com/.','Do not solve the CAPTCHA at https://example.com/.','Click in my existing browser at https://example.com/.','Sign in and click https://example.com/.','Build a bot to solve the challenge at https://example.com/.','Click https://example.com/ or https://other.example/.','Click https://user:password@example.com/.'])assert.equal(isolatedBrowserTaskUrl(text),null,text);
});

test('browser tool activation is atomic and never grants a disabled capability',()=>{
 const catalog=createBrowserToolCatalog(),definition=name=>({type:'function',function:{name,parameters:{type:'object',properties:{}}}}),tools=['browser_automate','file_list','file_write'].map(definition);
 let listed=catalog.definitions(tools);assert.deepEqual(listed.map(tool=>tool.function.name),['browser_automate','activate_tools']);
 assert.throws(()=>catalog.activate({names:['file_list','python_run']}),/No tool definitions were changed/);
 assert.deepEqual(catalog.definitions(tools).map(tool=>tool.function.name),['browser_automate','activate_tools']);
 assert.equal(catalog.activate({names:['file_list']}).executed,false);
 assert.deepEqual(catalog.definitions(tools).map(tool=>tool.function.name),['browser_automate','file_list','activate_tools']);
 listed=catalog.definitions(tools.filter(tool=>tool.function.name!=='file_list'));
 assert.ok(!listed.some(tool=>tool.function.name==='file_list'),'A changed permission catalog remains authoritative');
 assert.throws(()=>catalog.activate({names:['file_list']}),/exact enabled tool names/);
});

test('browser screenshot memory preserves text, failures and exact images while allowing historical recall',()=>{
 const memory=createBrowserObservationMemory(),messages=Array.from({length:20},(_,i)=>({role:'tool',tool_name:'browser_automate',content:JSON.stringify({snapshotId:'snapshot-'+i,visibleText:'Observed number '+i,success:i!==4,completedSteps:i===4?0:1,controls:[{ref:'ref-'+i}],modelCanSeeScreenshot:true}),images:['exact-image-'+i]}));
 const source=JSON.parse(messages[4].content);memory.prepare(messages);
 assert.equal(messages.filter(message=>message.images?.length).length,0,'DOM observations do not embed unsolicited vision payloads');
 const archived=JSON.parse(messages[4].content);assert.equal(archived.success,false);assert.deepEqual(archived.controls,source.controls);assert.equal(archived.visibleText,source.visibleText);assert.equal(archived.completedSteps,0);assert.equal(archived.modelCanSeeScreenshot,false);assert.equal(archived.archivedScreenshot.tool,'browser_recall');
 const recalled=memory.recall({snapshotId:'snapshot-4'});assert.equal(recalled.historical,true);assert.equal(recalled.imageBase64,'exact-image-4');assert.equal(recalled.visibleText,'Observed number 4');assert.equal(recalled.controls,undefined);
 const {imageBase64,...receipt}=recalled;messages.push({role:'tool',tool_name:'browser_recall',content:JSON.stringify(receipt),images:[imageBase64]});memory.prepare(messages);
 assert.equal(messages.filter(message=>message.images?.length).length,1);assert.deepEqual(messages.at(-1).images,['exact-image-4']);assert.equal(messages.at(-2).images,undefined);
 assert.throws(()=>memory.recall({snapshotId:'missing'}),/No saved browser screenshot/);
 assert.throws(()=>createBrowserObservationMemory().recall({snapshotId:'snapshot-4'}),/No saved browser screenshot/,'Screenshot memory is isolated to its task');
});

test('an observed next stage contradicts full-game completion but not an explicitly single-round task',()=>{
 const page={snapshotId:'observed',controls:[{text:'NEXT STAGE'}]};
 assert.equal(unfinishedBrowserGame('Complete the numeric-memory minigame until final completion.',page).status,'incomplete');
 assert.equal(unfinishedBrowserGame('Complete only one round of the minigame.',page),null);
 assert.equal(unfinishedBrowserGame('Inspect the website pagination.',page),null);
 assert.equal(unfinishedBrowserGame('Complete the minigame.',{controls:[{text:'RESTART'}]}),null,'Absence of a continuation control does not itself establish universal completion');
 assert.equal(unfinishedBrowserGame('Complete the minigame.',{controls:[{tag:'input',disabled:true},{text:'CHECK',disabled:true}]}).status,'incomplete','A transition with disabled game inputs is not completion');
});
