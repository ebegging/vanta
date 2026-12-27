import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,lstat,rm} from 'node:fs/promises';

const source=process.env.VANTA_CANDIDATE_ROOT||path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sha=text=>createHash('sha256').update(text).digest('hex');
const normalized=text=>String(text||'').replaceAll('\r\n','\n');
async function port(){const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const value=socket.address().port;await new Promise(resolve=>socket.close(resolve));return value;}
async function fixture(t,{prepare}={}){
 const root=await mkdtemp(path.join(tmpdir(),'vanta-python-diagnostics-'));
 const executable=process.env.VANTA_TEST_EXE;
 if(!executable)for(const file of ['server.mjs','package.json','public','tools','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'])await cp(path.join(source,file),path.join(root,file),{recursive:true});
 await prepare?.(root);
 let code='',inferences=0;
 const model=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:14b',capabilities:['completion','tools']}]}));
  if(req.url==='/api/ps')return res.end('{"models":[]}');
  if(req.url!=='/api/chat'){res.statusCode=404;return res.end('{}');}
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);inferences++;
  const hadTool=body.messages.some(message=>message.role==='tool');
  const calls=hadTool?[]:[{function:{name:'python_run',arguments:{code}}}];
  res.setHeader('content-type','application/x-ndjson');res.end(JSON.stringify({message:{role:'assistant',content:hadTool?'The actual process result is recorded.':'',...(calls.length?{tool_calls:calls}:{})},done:true})+'\n');
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+await port();
 const env={...process.env,VANTA_HOME:root,VANTA_SOURCE_ROOT:root,VANTA_PUBLIC_ROOT:path.join(root,'public'),VANTA_NODE_BINARY:process.execPath,PORT:new URL(base).port,OPEN_BROWSER:'0',OLLAMA_BASE:'http://127.0.0.1:'+model.address().port,OPENAI_API_KEY:''};
 for(const key of ['VANTA_RUNNING_EXE','VANTA_BUILD_ID','VANTA_RUNTIME_ROOT','VANTA_OPENAI_TEST_BASE','VANTA_BROWSER_WORKER','VANTA_DESKTOP_WORKER'])delete env[key];
 if(executable)for(const key of ['VANTA_SOURCE_ROOT','VANTA_PUBLIC_ROOT','VANTA_NODE_BINARY'])delete env[key];
 const child=spawn(executable||process.execPath,executable?[]:[path.join(root,'server.mjs')],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
 t.after(async()=>{
  if(child.exitCode===null){
   if(executable){const instance=JSON.parse(await readFile(path.join(root,'.vanta-runtime/instance.json'),'utf8'));const response=await fetch(base+'/api/instance/shutdown',{method:'POST',headers:{authorization:'Bearer '+instance.controlToken,'content-type':'application/json'},body:'{}'});assert.equal(response.status,200);}
   else child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(5000)]);assert.ok(child.exitCode!==null||child.signalCode!==null,'Owned fixture process must exit before cleanup');
  }
  model.closeAllConnections();await new Promise(resolve=>model.close(resolve));
  assert.equal(path.dirname(path.resolve(root)).toLowerCase(),path.resolve(tmpdir()).toLowerCase());assert.ok(path.basename(root).startsWith('vanta-python-diagnostics-'));assert.equal((await lstat(root)).isSymbolicLink(),false);await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 });
 async function api(route,body){const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const text=await r.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:r.status,text,data};}
 let ready=false;const deadline=Date.now()+(executable?120000:10000);while(Date.now()<deadline){if(child.exitCode!==null)throw Error(logs);try{if((await api('/api/teams')).status===200){ready=true;break;}}catch{}await wait(50);}assert.ok(ready,logs);
 if(process.env.VANTA_TEST_BUILD_ID)assert.equal((await api('/api/instance')).data.buildId,process.env.VANTA_TEST_BUILD_ID);
 async function run(sourceCode){
  code=sourceCode;inferences=0;const created=await api('/api/sessions',{model:'qwen3:14b'});assert.equal(created.status,201,created.text);const id=created.data.session.id;
  const response=await api('/api/sessions/'+id+'/messages',{content:'Inspect this isolated Python process result.',model:'qwen3:14b',agent:true,computer:true,web:false,run:false,publish:false,cloudMode:'local',systemInstructions:'Use a single agent for this request.'});assert.equal(response.status,200,response.text);
  const done=response.text.trim().split('\n').map(JSON.parse).findLast(event=>event.type==='done');assert.ok(done,response.text);
  const saved=(await api('/api/sessions/'+id)).data.session.messages.at(-1),action=saved.actions.find(item=>item.tool==='python_run');assert.ok(action,JSON.stringify(saved));
  assert.deepEqual(action,done.message.actions.find(item=>item.tool==='python_run'),'Reload must preserve the authoritative process diagnostics.');
  return {id,action,saved,inferences};
 }
 return {root,run};
}

test('a real Python assertion preserves traceback, source identity and failure after reload',async t=>{
 const f=await fixture(t),code='assert False, "fixture modal title was not ready"\n';
 const {action,inferences}=await f.run(code);
 assert.equal(action.success,false);assert.equal(action.exitCode,1);assert.match(action.stderr,/Traceback/);assert.match(action.stderr,/AssertionError: fixture modal title was not ready/);
 assert.match(action.error,/fixture modal title was not ready/);assert.match(action.diagnostics,/AssertionError/);
 assert.equal(action.codeSha256,sha(code));assert.ok(action.workspaceIntent);assert.equal(typeof action.workspace,'string');assert.match(action.command,/-I -X utf8 -u .*python-run-worker\.py/);assert.equal(action.outputTruncated,false);assert.equal(inferences,2);
});

test('python_run uses the configured workspace environment and imports its installed module',async t=>{
 let python;
 const f=await fixture(t,{prepare:async root=>{
  const venv=path.join(root,'worker-env');execFileSync(process.platform==='win32'?'py.exe':'python3',[...(process.platform==='win32'?['-3']:[]),'-m','venv','--without-pip',venv],{windowsHide:true,timeout:60000});
  python=path.join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const site=execFileSync(python,['-I','-c','import sysconfig; print(sysconfig.get_paths()["purelib"])'],{encoding:'utf8',windowsHide:true}).trim();await writeFile(path.join(site,'vanta_runtime_fixture.py'),'READY = "workspace-package"\n');
  await mkdir(path.join(root,'data'),{recursive:true});await mkdir(path.join(root,'projects'),{recursive:true});await writeFile(path.join(root,'data/python-environments.json'),JSON.stringify({schema:1,workspaces:[{folder:path.join(root,'projects'),executable:python}]}));
 }});
 const {action}=await f.run('import vanta_runtime_fixture\nassert vanta_runtime_fixture.READY == "workspace-package"\nprint(vanta_runtime_fixture.READY)\n');
 assert.equal(action.success,true,action.error);assert.equal(action.exitCode,0);assert.equal(action.pythonEnvironment,'workspace');assert.equal(path.resolve(action.interpreter.executable),path.resolve(python));assert.match(action.stdout,/workspace-package/);assert.deepEqual(action.importErrors,[]);
});

test('a Python process that reports its failure only on stdout retains that explanation',async t=>{
 const f=await fixture(t);const {action}=await f.run('import sys\nprint("Missing required local configuration.")\nsys.exit(3)\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,3);assert.equal(action.stderr,'');assert.match(action.stdout,/Missing required local configuration/);assert.match(action.error,/Missing required local configuration/);assert.match(action.diagnostics,/Missing required local configuration/);
});

test('a genuinely silent nonzero Python exit reports the lack of diagnostic output explicitly',async t=>{
 const f=await fixture(t);const {action}=await f.run('import sys\nsys.exit(1)\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,1);assert.equal(action.stdout,'');assert.equal(action.stderr,'');assert.match(action.error,/no diagnostic output/i);assert.match(action.diagnostics,/no diagnostic output/i);
});

test('Python process output uses UTF-8 and preserves non-ASCII diagnostics',async t=>{
 const f=await fixture(t);const {action}=await f.run('import sys\nprint("Pokémon ✓ — 日本語")\nprint("Échec: données manquantes", file=sys.stderr)\nsys.exit(2)\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,2);assert.equal(normalized(action.stdout),'Pokémon ✓ — 日本語\n');assert.equal(normalized(action.stderr),'Échec: données manquantes\n');assert.match(action.error,/Échec: données manquantes/);
});

test('successful Python output remains a success without an invented error',async t=>{
 const f=await fixture(t);const {action,inferences}=await f.run('print("Process completed successfully.")\n');
 assert.equal(action.success,true);assert.equal(action.exitCode,0);assert.equal(normalized(action.stdout),'Process completed successfully.\n');assert.equal(action.stderr,'');assert.ok(!action.error);assert.equal(inferences,2);
});

test('caught missing imports report actual interpreter diagnostics without converting optional probes into failures',async t=>{
 const f=await fixture(t),{action}=await f.run('try:\n import vanta_fixture_missing_module\nexcept ModuleNotFoundError:\n print("All workers ready!")\n');
 assert.equal(action.success,true);assert.equal(action.exitCode,0);assert.equal(action.taskVerified,false);assert.equal(action.importErrors[0].module,'vanta_fixture_missing_module');assert.ok(path.isAbsolute(action.interpreter.executable));assert.match(action.importDiagnostics,/may be optional/);assert.match(action.stdout,/All workers ready/);assert.ok(!action.error);
 const receipt=JSON.parse(await readFile(path.join(f.root,action.processReceipt),'utf8'));assert.deepEqual(receipt.importErrors,action.importErrors);
});
test('printed missing-module text alone is not a runtime import failure',async t=>{
 const f=await fixture(t),{action}=await f.run('print("No module named fixture_example. This is documentation.")\n');assert.equal(action.success,true);assert.deepEqual(action.importErrors,[]);assert.equal(action.importDiagnostics,undefined);
});
test('dynamic and required imports preserve their real missing module and exit',async t=>{
 const f=await fixture(t),{action}=await f.run('import importlib\nimportlib.import_module("vanta_fixture_dynamic_missing")\n');assert.equal(action.success,false);assert.equal(action.exitCode,1);assert.ok(action.importErrors.some(item=>item.module==='vanta_fixture_dynamic_missing'));assert.match(action.stderr,/ModuleNotFoundError/);
});

test('a failed Python process is executed once and its side effect is not replayed automatically',async t=>{
 const f=await fixture(t);const code='from pathlib import Path\nwith Path("python-execution-count.txt").open("a", encoding="utf-8") as out:\n out.write("ran\\n")\nassert False, "failure after recorded side effect"\n';
 const {action,saved,inferences}=await f.run(code);
 assert.equal(action.success,false);assert.equal(saved.actions.filter(item=>item.tool==='python_run').length,1);assert.equal(inferences,2);assert.equal(normalized(await readFile(path.join(f.root,'projects/python-execution-count.txt'),'utf8')),'ran\n');assert.match(action.error,/failure after recorded side effect/);
});

test('observed subprocess failure cannot be hidden by exit zero or printed validation',async t=>{
 const f=await fixture(t),code='import subprocess, sys\nfrom pathlib import Path\nwith Path("child-counter.txt").open("a") as out: out.write("once\\n")\nr = subprocess.run([sys.executable,"-c","raise SystemExit(7)"], capture_output=True)\nprint("=== VALIDATED ===")\n';
 const {action,inferences}=await f.run(code);
 assert.equal(action.exitCode,0);assert.equal(action.success,false);assert.equal(action.status,'failed');assert.equal(action.code,'PYTHON_SUBPROCESS_FAILED');assert.equal(action.childFailureCount,1);assert.equal(action.childProcesses[0].exitCode,7);assert.equal(action.processReceiptComplete,true);assert.equal(action.taskVerified,false);assert.match(action.stdout,/VALIDATED/);assert.match(action.error,/exited with code 0.*child command/s);assert.equal(inferences,2);
 assert.equal(normalized(await readFile(path.join(f.root,'projects/child-counter.txt'),'utf8')),'once\n');
 const receipt=JSON.parse(await readFile(path.join(f.root,action.processReceipt),'utf8'));assert.equal(receipt.processes[0].exitCode,7);
});

test('communicate and caught check errors retain actual child exits without changing script behavior',async t=>{
 const f=await fixture(t),code='import subprocess, sys\np = subprocess.Popen([sys.executable,"-c","raise SystemExit(9)"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)\np.communicate()\ntry:\n subprocess.run([sys.executable,"-c","raise SystemExit(2)"],check=True)\nexcept subprocess.CalledProcessError:\n print("caught as originally written")\n';
 const {action}=await f.run(code);assert.equal(action.exitCode,0);assert.equal(action.success,false);assert.equal(action.childFailureCount,2);assert.deepEqual(action.childProcesses.map(p=>p.exitCode),[9,2]);assert.match(action.stdout,/caught as originally written/);
});

test('discarded captured child traceback reaches the model, saved action and error detail without a rerun',async t=>{
 const f=await fixture(t),{action,inferences}=await f.run('import subprocess, sys\nr = subprocess.run([sys.executable,"-c","print(config[\'targetUrl\'])"],capture_output=True,text=True)\nassert r.returncode == 1\nprint("wrapper continued")\n');
 assert.equal(action.exitCode,0);assert.equal(action.success,false);assert.equal(action.childFailureCount,1);assert.match(action.childProcesses[0].stderr,/NameError: name .config. is not defined/);assert.match(action.error,/NameError: name .config. is not defined/);assert.match(action.diagnostics,/Traceback/);assert.match(action.guidance,/actual failing source/);assert.equal(inferences,2);
});

test('captured child diagnostics disclose truncation without changing returned bytes or successful status',async t=>{
 const f=await fixture(t),{action}=await f.run('import subprocess, sys\nfor _ in range(3):\n r = subprocess.run([sys.executable,"-c","import sys; sys.stderr.write(\'X\'*15000)"],capture_output=True)\n assert isinstance(r.stderr, bytes) and len(r.stderr) == 15000\n');
 assert.equal(action.success,true);assert.equal(action.childProcesses[0].stderr.length,6000);assert.equal(action.childProcesses[0].stderrTruncated,true);assert.equal(action.childProcesses[0].exitCode,0);assert.equal(action.error,undefined);
 assert.equal(action.childProcesses.reduce((sum,child)=>sum+(child.stderr||'').length+(child.stdout||'').length,0),12000);assert.equal(action.childProcesses[2].stderr,'');assert.equal(action.childProcesses[2].stderrTruncated,true);
 const receipt=JSON.parse(await readFile(path.join(f.root,action.processReceipt),'utf8'));assert.equal(receipt.processes[2].stderr.length,12000);
});

test('caught child spawn failure remains visible even when the wrapper succeeds',async t=>{
 const f=await fixture(t),{action}=await f.run('import subprocess\ntry:\n subprocess.run(["vanta-nonexistent-command-fixture"])\nexcept OSError:\n print("wrapper continued")\n');
 assert.equal(action.exitCode,0);assert.equal(action.success,false);assert.equal(action.childProcesses[0].status,'spawn_failed');assert.equal(action.childProcesses[0].exitCode,null);assert.equal(action.childFailureCount,1);
});

test('successful child exit is preserved and error-looking output does not invent a failure',async t=>{
 const f=await fixture(t),{action}=await f.run(`import subprocess, sys
subprocess.run([sys.executable,"-c","print('Error word in fixture text')"],check=True)
`);
 assert.equal(action.success,true,JSON.stringify(action));assert.equal(action.exitCode,0);assert.equal(action.childProcesses[0].exitCode,0);assert.equal(action.childFailureCount,0);assert.equal(action.processReceiptComplete,true);assert.equal(action.taskVerified,false);assert.match(action.stdout,/Error word/);assert.ok(!action.error);
});

test('missing time import gives a concrete correction without rerunning side effects',async t=>{
 const f=await fixture(t),{action}=await f.run('time.sleep(0)\n');assert.equal(action.success,false);assert.match(action.stderr,/NameError/);assert.match(action.guidance,/Import the time module/);
});

test('unverified child-process receipt cannot become an unexplained green success',async t=>{
 const f=await fixture(t),{action}=await f.run('import os\nos._exit(0)\n');assert.equal(action.exitCode,0);assert.equal(action.success,false);assert.equal(action.code,'PYTHON_PROCESS_RECEIPT_MISSING');assert.equal(action.processReceiptComplete,false);
});

test('verified Node package shim executes its declared entry once with literal arguments',async t=>{
 const f=await fixture(t),folder=path.join(f.root,'projects/fixture app'),bin=path.join(folder,'node_modules/.bin/fixture-runner'),target=path.join(folder,'node_modules/fixture-runner/cli.mjs');
 await mkdir(path.dirname(bin),{recursive:true});await mkdir(path.dirname(target),{recursive:true});
 await writeFile(path.join(path.dirname(target),'package.json'),JSON.stringify({name:'fixture-runner',bin:'./cli.mjs'}));
 await writeFile(bin,'#!/bin/sh\nexec node "$basedir/../fixture-runner/cli.mjs" "$@"\n');
 await writeFile(target,'import {appendFileSync} from "node:fs";appendFileSync("launch-count.txt","once\\n");console.log(JSON.stringify(process.argv.slice(2)));');
 const args=[process.execPath,bin,'spaces & $(literal)','--expected'];
 const {action}=await f.run('import subprocess, json\nr=subprocess.run(json.loads('+JSON.stringify(JSON.stringify(args))+'),cwd='+JSON.stringify(folder)+',capture_output=True,text=True,check=True)\nprint(r.stdout)\n');
 assert.equal(action.success,true,JSON.stringify(action));assert.equal(action.commandResolutionCount,1);assert.equal(action.childFailureCount,0);assert.deepEqual(JSON.parse(action.stdout),args.slice(2));
 const child=action.childProcesses[0];assert.equal(child.exitCode,0);assert.equal(path.resolve(child.command[1]),path.resolve(target));assert.equal(child.requestedCommand[1],bin);assert.equal(child.commandResolution.kind,'node_package_bin');assert.match(child.commandResolution.manifestSha256,/^[a-f0-9]{64}$/);
 assert.equal(normalized(await readFile(path.join(folder,'launch-count.txt'),'utf8')),'once\n');
});

test('ambiguous package shim is not guessed or reported as repaired',async t=>{
 const f=await fixture(t),folder=path.join(f.root,'projects/ambiguous'),bin=path.join(folder,'node_modules/.bin/fixture-runner');
 await mkdir(path.dirname(bin),{recursive:true});
 for(const name of ['first','second']){const dir=path.join(folder,'node_modules',name);await mkdir(dir,{recursive:true});await writeFile(path.join(dir,'package.json'),JSON.stringify({name,bin:{'fixture-runner':'cli.mjs'}}));await writeFile(path.join(dir,'cli.mjs'),'throw Error("No ambiguous target should execute");');}
 await writeFile(bin,'#!/bin/sh\nexec node "$basedir/../first/cli.mjs" "$@"\nexec node "$basedir/../second/cli.mjs" "$@"\n');
 const {action}=await f.run('import subprocess, json\nsubprocess.run(json.loads('+JSON.stringify(JSON.stringify([process.execPath,bin]))+'),capture_output=True)\n');
 assert.equal(action.success,false);assert.equal(action.commandResolutionCount,0);assert.equal(action.childFailureCount,1);assert.equal(action.childProcesses[0].command[1],bin);assert.ok(!action.childProcesses[0].commandResolution);
});

test('declared negative-test exit is retained without a false failure',async t=>{
 const f=await fixture(t),{action}=await f.run('from vanta_process import run\nimport sys\nr=run([sys.executable,"-c","raise SystemExit(7)"],expected_exit_codes=[7],expected_exit_reason="Negative fixture must reject invalid input with exit 7")\nassert r.returncode == 7\nprint("Negative exit assertion passed")\n');
 assert.equal(action.success,true,JSON.stringify(action));assert.equal(action.exitCode,0);assert.equal(action.expectedNonzeroChildCount,1);assert.equal(action.childFailureCount,0);assert.equal(action.childProcesses[0].exitCode,7);assert.deepEqual(action.childProcesses[0].expectedExitCodes,[7]);assert.match(action.childProcesses[0].expectedExitReason,/Negative fixture/);assert.equal(action.taskVerified,false);
});

test('unexpected child exit still fails when an explicit expectation exception is caught',async t=>{
 const f=await fixture(t),{action}=await f.run('from vanta_process import run\nimport sys, subprocess\ntry:\n run([sys.executable,"-c","raise SystemExit(2)"],expected_exit_codes=[0,1],expected_exit_reason="Search contract permits no matches, but not execution errors")\nexcept subprocess.CalledProcessError:\n print("VALIDATED")\n');
 assert.equal(action.success,false);assert.equal(action.exitCode,0);assert.equal(action.childFailureCount,1);assert.equal(action.expectedNonzeroChildCount,0);assert.equal(action.childProcesses[0].exitCode,2);assert.deepEqual(action.childProcesses[0].expectedExitCodes,[0,1]);
});

test('expected-exit contract applies only to its own command',async t=>{
 const f=await fixture(t),{action}=await f.run('from vanta_process import run\nimport sys, subprocess\nrun([sys.executable,"-c","raise SystemExit(1)"],expected_exit_codes=[1],expected_exit_reason="Deliberate negative assertion")\nsubprocess.run([sys.executable,"-c","raise SystemExit(1)"])\n');
 assert.equal(action.success,false);assert.equal(action.childFailureCount,1);assert.equal(action.expectedNonzeroChildCount,1);assert.equal(action.childProcesses[0].expectedExitCodes,undefined);assert.deepEqual(action.childProcesses[1].expectedExitCodes,[1]);
});

test('nonzero expectation without a command-contract reason does not launch a child',async t=>{
 const f=await fixture(t),{action}=await f.run('from vanta_process import run\nimport sys\nrun([sys.executable,"-c","raise SystemExit(1)"],expected_exit_codes=[0,1])\n');
 assert.equal(action.success,false);assert.equal(action.childProcessCount,0);assert.match(action.stderr,/command-contract reason/);
});

test('invalid package metadata preserves the original command diagnostic',async t=>{
 const f=await fixture(t),folder=path.join(f.root,'projects/invalid-metadata'),bin=path.join(folder,'node_modules/.bin/fixture-runner'),target=path.join(folder,'node_modules/fixture-runner/cli.mjs');
 await mkdir(path.dirname(bin),{recursive:true});await mkdir(path.dirname(target),{recursive:true});await writeFile(path.join(path.dirname(target),'package.json'),'[]');await writeFile(target,'console.log("Unexpected target");');await writeFile(bin,'#!/bin/sh\nexec node "$basedir/../fixture-runner/cli.mjs" "$@"\n');
 const {action}=await f.run('import subprocess, json\nr=subprocess.run(json.loads('+JSON.stringify(JSON.stringify([process.execPath,bin]))+'),capture_output=True,text=True)\nprint(r.stderr)\n');
 assert.equal(action.success,false);assert.equal(action.commandResolutionCount,0);assert.equal(action.childFailureCount,1);assert.match(action.stdout,/SyntaxError/);assert.doesNotMatch(action.stderr,/AttributeError/);assert.equal(action.childProcesses[0].command[1],bin);
});
