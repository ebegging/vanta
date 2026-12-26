import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,readFile,writeFile,readdir,lstat,rm,link} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createLocalFiles} from '../tools/local-files.mjs';
import {createDataImportTool,DATA_IMPORT_TOOL} from '../tools/local-data-import.mjs';
import {createLocalEditController} from '../tools/local-edit-controller.mjs';

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-data-import-')),originals=path.join(root,'originals');
 await mkdir(originals);const registry=createLocalFiles({home:path.join(root,'app')}),tool=createDataImportTool({localFiles:async()=>registry});
 const item=(await registry.select([originals])).items[0];
 t.after(async()=>{assert.equal(path.dirname(root).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.match(path.basename(root),/^vanta-data-import-/);assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 return {root,originals,registry,tool,item,execute:(args,extra={})=>tool.execute({id:item.id,...args},{ids:[item.id],...extra})};
}

test('configuration import failures preserve exact errors and return source-opening guidance without invented records',async t=>{
 const f=await fixture(t),text='{"enabled":false,"provider":{"name":"example","timeout":5000}}';await writeFile(path.join(f.originals,'config.example.json'),text);
 const controller=createLocalEditController({localFiles:async()=>f.registry});
 for(const recordsPath of [undefined,'$','records','data']){
  const args={id:f.item.id,action:'inspect',file:'config.example.json',...(recordsPath!==undefined?{recordsPath}:{})};
  const result=await controller.execute({function:{name:'local_file_data_import',arguments:args}},{ids:[f.item.id],readOnly:true});
  assert.equal(result.success,false);assert.equal(result.code,'LOCAL_DATA_FORMAT');assert.equal(result.imported,false);assert.equal(result.written,false);assert.ok(result.error);
  assert.deepEqual(result.sourceShape,{rootKind:'object',recordArrays:[],scanComplete:true,metadataOnly:true});assert.deepEqual(result.nextTool,{name:'local_file_open',arguments:{id:f.item.id,file:'config.example.json'}});assert.match(result.guidance,/Configuration/);assert.equal(controller.action('local_file_data_import',args,result).code,'LOCAL_DATA_FORMAT');
 }
 assert.equal(await readFile(path.join(f.originals,'config.example.json'),'utf8'),text);assert.deepEqual(await readdir(f.originals),['config.example.json']);
 await writeFile(path.join(f.originals,'.env.example'),'MODE=fixture\n');const result=await controller.execute({function:{name:'local_file_data_import',arguments:{id:f.item.id,action:'inspect',file:'.env.example'}}},{ids:[f.item.id]});assert.equal(result.success,false);assert.equal(result.code,'LOCAL_DATA_SOURCE_FORMAT');assert.equal(result.nextTool.name,'local_file_open');
});

test('record-path hints come from actual structure and do not automatically choose or import an array',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'data.json'),JSON.stringify({data:{products:[{id:'item',nested:[{value:1}]}]},settings:{enabled:true},'unsupported.key':[{id:'other'}]}));
 await assert.rejects(f.execute({action:'inspect',file:'data.json',recordsPath:'invented'}),error=>{
  assert.deepEqual(error.sourceShape.recordArrays,[{recordsPath:'data.products',recordCount:1}]);assert.equal(error.sourceShape.scanComplete,false);assert.equal(error.sourceShape.metadataOnly,true);assert.equal(error.nextTool.name,'local_file_open');assert.ok(!JSON.stringify(error.sourceShape).includes('nested'));return true;
 });
 assert.equal((await f.execute({action:'inspect',file:'data.json',recordsPath:'data.products'})).recordCount,1);assert.deepEqual(await readdir(f.originals),['data.json']);
});

test('CSV imports full quoted and multiline values, preserves original bytes, and records static provenance',async t=>{
 const f=await fixture(t),csv='\uFEFFsku,title,note,stock,price\r\n0001,"A, B","Line 1\r\nLine 2 ""quoted""",unknown,12.00\r\n0002,C,,false,0\r\n';
 const file=path.join(f.originals,'stock.csv');await writeFile(file,csv);const original=await readFile(file);
 const inspected=await f.execute({action:'inspect',file:'stock.csv'});
 assert.equal(inspected.success,true);assert.equal(inspected.recordCount,2);assert.equal(inspected.liveData,false);assert.equal(inspected.preview[0].sku,'0001');assert.equal(inspected.preview[0].price,'12.00');assert.equal(inspected.preview[1].stock,'false');assert.equal(inspected.preview[0].note,'Line 1\r\nLine 2 "quoted"');
 assert.deepEqual((await readdir(f.originals)).sort(),['stock.csv']);
 const imported=await f.execute({action:'import',file:'stock.csv',output:'data/stock.json',expectedSha256:null});
 assert.equal(imported.success,true);assert.equal(imported.written,true);assert.equal(imported.imported,true);assert.equal(imported.selectionId,f.item.id);assert.equal(imported.file,'data/stock.json');assert.equal(imported.savedTo,path.join(f.originals,'data/stock.json'));
 const document=JSON.parse(await readFile(imported.savedTo,'utf8'));
 assert.equal(document.schema,'vanta.data-import.v1');assert.equal(document.recordCount,2);assert.deepEqual(document.records,inspected.preview);assert.equal(document.source.sha256,createHash('sha256').update(original).digest('hex'));assert.equal(document.source.file,'stock.csv');assert.equal(document.offline,true);assert.equal(document.liveData,false);assert.ok(Number.isFinite(Date.parse(document.importedAt)));assert.deepEqual(await readFile(file),original);
});

test('JSON object exports use an explicit records path and retain nested value types and absent fields',async t=>{
 const f=await fixture(t),records=[{id:'x',available:null,price:12.5,detail:{tags:['a','b']}},{id:'y',available:false}];
 await writeFile(path.join(f.originals,'export.json'),JSON.stringify({data:{products:records}}));
 await assert.rejects(f.execute({action:'inspect',file:'export.json'}),/recordsPath/);
 const result=await f.execute({action:'import',file:'export.json',recordsPath:'data.products',output:'normalized.json',expectedSha256:null});
 assert.equal(result.recordCount,2);assert.equal(result.source.recordsPath,'data.products');assert.deepEqual(result.schema.find(column=>column.name==='available').types,['boolean','null']);assert.equal(result.schema.find(column=>column.name==='price').presentCount,1);assert.deepEqual(JSON.parse(await readFile(result.savedTo,'utf8')).records,records);
});

test('JSON/CSV validation reports malformed inputs without writing any output',async t=>{
 const f=await fixture(t);
 const bad=[['bad.json','[{]'],['bad.json','[1]'],['bad.json','{"items":[]}'],['bad.json','[{"__proto__":{"bad":true}}]'],['bad.json','[{"nested":{"constructor":"bad"}}]'],['bad.json','[{"value":1e400}]'],['bad.json','[{"value":9007199254740993}]'],['bad.csv',''],['bad.csv','a,a\nx,y'],['bad.csv','a, \nx,y'],['bad.csv','a,b\nx'],['bad.csv','a\n"open'],['bad.csv','a\n"close"oops'],['bad.csv','a\nbad"quote'],['bad.csv','constructor\nx']];
 for(const [file,value] of bad){await writeFile(path.join(f.originals,file),value);await assert.rejects(f.execute({action:'import',file,output:'output.json',expectedSha256:null}),error=>error.code==='LOCAL_DATA_FORMAT');assert.equal(await lstat(path.join(f.originals,'output.json')).catch(()=>null),null);assert.equal(await readFile(path.join(f.originals,file),'utf8'),value);}
});

test('read-only inspection works but importing cannot mutate a read-only task',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'data.json'),'[{"n":1}]');
 const inspected=await f.execute({action:'inspect',file:'data.json'},{readOnly:true});assert.equal(inspected.success,true);
 const blocked=await f.execute({action:'import',file:'data.json',output:'out.json',expectedSha256:null},{readOnly:true});assert.equal(blocked.success,false);assert.equal(blocked.code,'LOCAL_DATA_READ_ONLY');assert.equal(blocked.written,false);assert.deepEqual(await readdir(f.originals),['data.json']);
});

test('JSON duplicate keys and numeric underflow are rejected before losing source values',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'data.json');
 const bad=['[{"id":"first","id":"second"}]','[{"nested":{"id":1,"\\u0069d":2}}]','{"data":[{"n":1}],"data":[{"n":2}]}','[{"value":1e-400}]','[{"value":-2.75e-999}]'];
 for(const value of bad){await writeFile(file,value);await assert.rejects(f.execute({action:'import',file:'data.json',output:'out.json',expectedSha256:null}),error=>error.code==='LOCAL_DATA_FORMAT');assert.equal(await lstat(path.join(f.originals,'out.json')).catch(()=>null),null);assert.equal(await readFile(file,'utf8'),value);}
 const valid='[{"id":"a","nested":{"id":"b"},"label":"{\\\"id\\\":1,\\\"id\\\":2}","zero":0e-400,"tiny":5e-324},{"id":"c"}]';await writeFile(file,valid);const result=await f.execute({action:'inspect',file:'data.json'});assert.equal(result.success,true);assert.equal(result.recordCount,2);assert.equal(result.preview[0].zero,0);assert.equal(result.preview[0].tiny,5e-324);
});

test('output authorization and stale hashes preserve files and no import overwrites its source or hardlink',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'data.json'),'[{"n":1}]');await writeFile(path.join(f.originals,'out.json'),'[{"other":true}]');
 await assert.rejects(f.execute({action:'import',file:'data.json',output:'out.json'}),/expectedSha256/);
 await assert.rejects(f.execute({action:'import',file:'data.json',outputId:'local-not-selected',output:'out.json',expectedSha256:null}),error=>error.status===403);
 await assert.rejects(f.execute({action:'import',file:'data.json',output:'../outside.json',expectedSha256:null}),/inside|path|relative/);
 await assert.rejects(f.execute({action:'import',file:'data.json',output:'data.json',expectedSha256:null}),error=>error.code==='LOCAL_DATA_SOURCE_OVERWRITE');
 await link(path.join(f.originals,'data.json'),path.join(f.originals,'alias.json'));
 await assert.rejects(f.execute({action:'import',file:'data.json',output:'alias.json',expectedSha256:null}),error=>error.code==='LOCAL_DATA_SOURCE_OVERWRITE');
 const conflict=await f.execute({action:'import',file:'data.json',output:'out.json',expectedSha256:null});assert.equal(conflict.success,false);assert.equal(conflict.imported,false);assert.equal(await readFile(path.join(f.originals,'out.json'),'utf8'),'[{"other":true}]');
 const existing=await f.registry.read(f.item.id,'out.json'),result=await f.execute({action:'import',file:'data.json',output:'out.json',expectedSha256:existing.sha256});assert.equal(result.success,true);assert.equal(JSON.parse(await readFile(result.savedTo,'utf8')).records[0].n,1);assert.equal(await readFile(path.join(f.originals,'data.json'),'utf8'),'[{"n":1}]');
});

test('individually selected sources need a separately selected output folder',async t=>{
 const f=await fixture(t),source=path.join(f.originals,'data.csv');await writeFile(source,'id\n0001');const single=(await f.registry.select([source])).items[0];
 await assert.rejects(f.tool.execute({id:single.id,action:'import',output:'out.json',expectedSha256:null},{ids:[single.id]}),/output folder/);
 const result=await f.tool.execute({id:single.id,action:'import',outputId:f.item.id,output:'out.json',expectedSha256:null},{ids:[single.id,f.item.id]});assert.equal(result.selectionId,f.item.id);assert.equal(result.source.selectionId,single.id);assert.equal(result.file,'out.json');assert.equal(result.source.file,'data.csv');assert.equal(result.success,true);
});

test('APK and binary input are rejected without decoding or creating a substitute',async t=>{
 const f=await fixture(t),bytes=Buffer.alloc(22);bytes.writeUInt32LE(0x06054b50,0);await writeFile(path.join(f.originals,'base.apk'),bytes);await writeFile(path.join(f.originals,'fake.json'),bytes);
 await assert.rejects(f.execute({action:'inspect',file:'base.apk',format:'json'}),error=>error.code==='LOCAL_DATA_SOURCE_FORMAT');
 await assert.rejects(f.execute({action:'import',file:'fake.json',output:'out.json',expectedSha256:null}),error=>error.code==='LOCAL_FILE_TEXT_FORMAT');
 assert.deepEqual(await readFile(path.join(f.originals,'base.apk')),bytes);assert.deepEqual((await readdir(f.originals)).sort(),['base.apk','fake.json']);
});

test('preview limits are explicit while imports keep every complete row and column',async t=>{
 const f=await fixture(t),records=Array.from({length:6},(_,i)=>Object.fromEntries(Array.from({length:104},(_,j)=>['field'+j,i+':'+j])));records[0].large='x'.repeat(5000);await writeFile(path.join(f.originals,'data.json'),JSON.stringify(records));
 const result=await f.execute({action:'import',file:'data.json',output:'out.json',expectedSha256:null});assert.equal(result.recordCount,6);assert.equal(result.columnCount,105);assert.equal(result.schema.length,100);assert.equal(result.schemaOmittedColumns,5);assert.equal(result.preview.length,0);assert.equal(result.previewOmittedRecords,6);assert.equal(result.previewComplete,false);assert.deepEqual(JSON.parse(await readFile(result.savedTo,'utf8')).records,records);
});

test('source changes during import and already-aborted operations cannot write',async t=>{
 const f=await fixture(t),file=path.join(f.originals,'data.json');await writeFile(file,'[{"n":1}]');let reads=0;
 const changing=createDataImportTool({localFiles:async()=>({...f.registry,read:async(...args)=>{const result=await f.registry.read(...args);if(++reads===1)await writeFile(file,'[{"n":2}]');return result;}})});
 await assert.rejects(changing.execute({id:f.item.id,action:'import',file:'data.json',output:'out.json',expectedSha256:null},{ids:[f.item.id]}),error=>error.code==='LOCAL_DATA_CHANGED');
 const controller=new AbortController();controller.abort();await assert.rejects(f.execute({action:'import',file:'data.json',output:'out.json',expectedSha256:null},{signal:controller.signal}),error=>error.name==='AbortError');assert.equal(await lstat(path.join(f.originals,'out.json')).catch(()=>null),null);
});

test('empty exports stay empty and schema requires explicit import intent',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.originals,'data.csv'),'id,name\n');await writeFile(path.join(f.originals,'data.json'),'[]');
 for(const file of ['data.csv','data.json']){const result=await f.execute({action:'inspect',file});assert.equal(result.recordCount,0);assert.deepEqual(result.preview,[]);assert.equal(result.liveData,false);if(file.endsWith('.csv'))assert.deepEqual(result.schema.map(column=>column.name),['id','name']);}
 await assert.rejects(f.execute({action:'inspect',file:'data.json'},{ids:[]}),error=>error.status===403);
 await assert.rejects(f.execute({action:'import',file:'data.csv',recordsPath:'data',output:'out.json',expectedSha256:null}),/only for JSON/);
 await writeFile(path.join(f.originals,'data.json'),'{"data":[]}');await assert.rejects(f.execute({action:'inspect',file:'data.json',recordsPath:'constructor'}),/prototype/);
 assert.equal(DATA_IMPORT_TOOL.function.name,'local_file_data_import');assert.equal(DATA_IMPORT_TOOL.function.parameters.additionalProperties,false);assert.deepEqual(DATA_IMPORT_TOOL.function.parameters.properties.action.enum,['inspect','import']);
});
