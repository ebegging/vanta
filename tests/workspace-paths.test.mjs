import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, lstat, symlink, readdir } from 'node:fs/promises';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (name, args) => ({ function: { name, arguments: args } });
async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'vanta-workspace-paths-'));
  for(const file of ['server.mjs','package.json','tools','public']) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await cp(path.join(sourceRoot, file), path.join(root, file), { recursive: true });
  }
  let planned = [];
  const requests = [];
  const model = http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:14b' }] }));
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
    if (req.url !== '/api/chat') { res.statusCode = 404; return res.end('{}'); }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw); requests.push(request);
    const hadTool = request.messages.some(message => message.role === 'tool');
    const tool_calls = hadTool ? [] : planned;
    res.setHeader('content-type', 'application/x-ndjson');
    res.write(JSON.stringify({ message: { role: 'assistant', content: tool_calls.length ? '' : 'The fixture tools returned their actual results.', ...(tool_calls.length ? { tool_calls } : {}) }, done: false }) + '\n');
    res.end(JSON.stringify({ done: true, prompt_eval_count: 10, eval_count: 10, eval_duration: 1000000 }) + '\n');
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${await freePort()}`;
  const app = spawn(process.execPath, ['server.mjs','tools/project-inspector.mjs','tools/command-journal.mjs','tools/electron-project-check.mjs'], { cwd: root, env: { ...process.env, VANTA_HOME: root, VANTA_SOURCE_ROOT: root, VANTA_PUBLIC_ROOT: path.join(root, 'public'), VANTA_NODE_BINARY: process.execPath, PORT: new URL(base).port, OLLAMA_BASE: `http://127.0.0.1:${model.address().port}`, OPEN_BROWSER: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; app.stdout.on('data', chunk => logs += chunk); app.stderr.on('data', chunk => logs += chunk);
  t.after(async () => {
    app.kill('SIGTERM');
    if (app.exitCode == null) await Promise.race([new Promise(resolve => app.once('exit', resolve)), sleep(2500)]);
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  async function api(endpoint, method = 'GET', body) {
    // These path/evidence fixtures explicitly exercise the direct workspace controller.
    if (method === 'POST' && /\/api\/sessions\/[^/]+\/(?:messages|regenerate)$/.test(endpoint) && body?.agent === true) body = { ...body, systemInstructions: [body.systemInstructions, 'Use a single agent for this request.'].filter(Boolean).join('\n') };
    const response = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = {}; }
    return { code: response.status, data, text };
  }
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await api('/api/teams')).code === 200) { ready = true; break; } } catch {}
    await sleep(70);
  }
  assert.ok(ready, 'Fixture server failed to start: ' + logs);
  async function chat(calls, options = {}) {
    planned = calls; requests.length = 0;
    const created = await api('/api/sessions', 'POST', { model: 'qwen3:14b' });
    assert.equal(created.code, 201, created.text);
    const id = created.data.session.id;
    const response = await api(`/api/sessions/${id}/messages`, 'POST', { content: 'Use the tools to inspect the workspace fixture.', model: 'qwen3:14b', agent: true, computer: true, web: false, run: false, publish: false, cloudMode: 'local', ...options });
    assert.equal(response.code, 200, response.text);
    const session = (await api(`/api/sessions/${id}`)).data.session;
    const results = (requests.at(-1)?.messages || []).filter(message => message.role === 'tool').map(message => ({ name: message.tool_name, value: JSON.parse(message.content) }));
    return { session, message: session.messages.at(-1), results, requests: [...requests] };
  }
  return { root, api, chat, projectFile: (project, file) => path.join(root, 'projects', project, file) };
}

test('mixed project and Computer tools share one project directory for displayed projects/ paths', async t => {
  const f = await fixture(t);
  const code = 'export const verified = "one project directory";\n';
  const result = await f.chat([
    call('site_create', { project: 'shared-project', projectType: 'website' }),
    call('file_write', { file: 'projects/shared-project/src/scanner.js', content: code }),
    call('site_read', { project: 'shared-project', file: 'src/scanner.js' }),
    call('file_read', { file: 'shared-project/src/scanner.js' }),
    call('file_read', { file: 'projects/shared-project/src/scanner.js' })
  ]);
  assert.ok(result.results.every(item => !item.value.error), JSON.stringify(result.results));
  assert.equal(await readFile(f.projectFile('shared-project', 'src/scanner.js'), 'utf8'), code);
  assert.equal(await lstat(path.join(f.root, 'projects', 'projects')).catch(() => null), null, 'A display prefix must never create a second projects root');
  const write = result.results.find(item => item.name === 'file_write').value;
  assert.equal(write.file, 'shared-project/src/scanner.js');
  assert.equal(write.project, 'shared-project');
  assert.equal(write.projectFile, 'src/scanner.js');
  assert.equal(write.savedTo, f.projectFile('shared-project', 'src/scanner.js'));
  assert.equal(result.results.find(item => item.name === 'site_read').value.content, code);
  assert.ok(result.results.filter(item => item.name === 'file_read').every(item => item.value.content === code));
});

test('Computer directory root aliases round-trip without accepting traversal or dot as a file',async t=>{
 const f=await fixture(t);await mkdir(f.projectFile('root-alias',''),{recursive:true});await writeFile(f.projectFile('root-alias','main.py'),'value = 3\n');
 for(const workspace of [undefined,f.projectFile('root-alias','')]){
  const result=await f.chat(['','.','./'].map(value=>call('file_list',{path:value})),workspace?{computerWorkspace:workspace}:{});
  for(const item of result.results)assert.ok(item.value.success!==false&&!item.value.error,JSON.stringify(item.value));
  assert.equal(result.results.length,3);assert.deepEqual(result.results[0].value.entries,result.results[1].value.entries);assert.deepEqual(result.results[1].value.entries,result.results[2].value.entries);
  const returned=await f.chat([call('file_list',{path:result.results[0].value.path})],workspace?{computerWorkspace:workspace}:{});assert.ok(!returned.results[0].value.error);
 }
 const bad=await f.chat([...[ '../','./../','folder/..','.\\','folder.','folder '].map(value=>call('file_list',{path:value})),call('file_read',{file:'.'}),call('file_write',{file:'.',content:'invalid'})]);
 assert.equal(bad.results.length,8);for(const item of bad.results)assert.ok(item.value.error||item.value.success===false,JSON.stringify(item.value));
});

test('malformed Computer writes return a correctable argument error and a later explicit write succeeds',async t=>{
 const f=await fixture(t),content='value = 3\n';await mkdir(f.projectFile('write-args',''),{recursive:true});
 const result=await f.chat([call('file_write',{file:content}),call('file_write',{file:'write-args/main.py',content})]);
 assert.equal(result.results[0].value.code,'FILE_WRITE_ARGUMENTS');assert.equal(result.results[0].value.written,false);assert.equal(result.results[1].value.written,true);assert.equal(await readFile(f.projectFile('write-args','main.py'),'utf8'),content);
 assert.equal(result.message.actions[0].file,null);assert.equal(result.message.actions[0].executed,false);assert.equal(result.message.actions[0].argumentIssue.fields.length,2);
 assert.deepEqual(await readdir(f.projectFile('write-args','')),['main.py']);
});

test('site file arguments recover a CSS path only after the current chat verifies its project',async t=>{
  const f=await fixture(t),css='body { color: rebeccapurple; }\n';
  const result=await f.chat([
    call('site_create',{project:'css-target',projectType:'python'}),
    call('site_write',{file:'css/styles.css',content:css}),
    call('site_write',{project:'css/styles.css',file:'css/styles.css',content:css+'p { margin: 0; }\n'}),
    call('site_read',{project:'css/styles.css'}),
  ]);
  const values=result.results.map(item=>item.value);
  assert.ok(!values[1].error,JSON.stringify(values[1]));
  assert.equal(values[1].argumentCorrection.reason,'verified_project_context');
  assert.equal(values[2].argumentCorrection.reason,'file_path_in_project');
  assert.equal(values[2].argumentCorrection.originalProject,'css/styles.css');
  assert.equal(values[2].project,'css-target');assert.equal(values[2].file,'css/styles.css');
  assert.equal(values[3].content,css+'p { margin: 0; }\n');
  assert.equal(await readFile(f.projectFile('css-target','css/styles.css'),'utf8'),values[3].content);
  assert.equal(await lstat(f.projectFile('css','styles.css')).catch(()=>null),null);
  const action=result.message.actions.findLast(item=>item.tool==='site_write');
  assert.equal(action.success,true);assert.equal(action.project,'css-target');
  assert.deepEqual(action.argumentCorrection,values[2].argumentCorrection);
  const advertised=result.requests[0].tools.find(tool=>tool.function.name==='site_write');
  assert.equal(advertised.function.parameters.properties.project.pattern,'^[a-z0-9][a-z0-9-]{0,49}$');
});

test('explicit projects paths bind the exact project without inventing a CSS project',async t=>{
  const f=await fixture(t);await mkdir(f.projectFile('explicit-target',''),{recursive:true});
  const result=await f.chat([
    call('site_write',{project:'projects/explicit-target/css/styles.css',content:'body { margin: 0; }'}),
    call('site_write',{file:'projects/explicit-target/css/theme.css',content:':root { color: blue; }'}),
    call('site_write',{project:'explicit-target/css/swapped.css',file:'explicit-target',content:'h1 { color: green; }'}),
  ]);
  assert.ok(result.results.every(item=>!item.value.error&&item.value.success!==false),JSON.stringify(result.results));
  for(const file of ['styles.css','theme.css','swapped.css'])assert.ok((await readFile(f.projectFile('explicit-target','css/'+file),'utf8')).includes('{'));
  assert.equal(await lstat(f.projectFile('projects','')).catch(()=>null),null);
});

test('missing or ambiguous project context remains an unresolved failure and never writes',async t=>{
  const f=await fixture(t);
  await mkdir(f.projectFile('existing-only',''),{recursive:true});
  const unknown=await f.chat([call('site_write',{project:'css/styles.css',file:'css/styles.css',content:'body {}'})]);
  assert.equal(unknown.results[0].value.status,'needs_context');assert.equal(unknown.results[0].value.success,false);
  assert.equal(unknown.results[0].value.written,false);assert.equal(unknown.message.actions[0].success,false);
  assert.equal(await lstat(f.projectFile('existing-only','css/styles.css')).catch(()=>null),null);
  const ambiguous=await f.chat([
    call('site_create',{project:'first-target',projectType:'python'}),
    call('site_create',{project:'second-target',projectType:'python'}),
    call('site_write',{file:'css/styles.css',content:'body {}'}),
  ]);
  assert.equal(ambiguous.results[2].value.status,'needs_context');
  assert.deepEqual(ambiguous.results[2].value.projectCandidates,['first-target','second-target']);
  for(const project of ['first-target','second-target'])assert.equal(await lstat(f.projectFile(project,'css/styles.css')).catch(()=>null),null);
});

test('failed inspections and earlier chats do not establish a write target',async t=>{
  const f=await fixture(t);
  await f.chat([call('site_create',{project:'prior-chat',projectType:'python'})]);
  const result=await f.chat([
    call('site_files',{project:'not-present'}),
    call('site_write',{file:'css/styles.css',content:'body {}'}),
  ]);
  assert.ok(result.results[0].value.error);assert.equal(result.results[1].value.status,'needs_context');
  assert.deepEqual(result.results[1].value.projectCandidates,[]);
  assert.equal(await lstat(f.projectFile('prior-chat','css/styles.css')).catch(()=>null),null);
});

test('argument repair does not guess across conflicting project paths or strip unsafe paths',async t=>{
  const f=await fixture(t);await mkdir(f.projectFile('other-target',''),{recursive:true});
  const result=await f.chat([
    call('site_create',{project:'safe-target',projectType:'python'}),
    call('site_write',{project:'projects/safe-target',file:'projects/other-target/css/styles.css',content:'body {}'}),
    call('site_write',{project:'other-target/css/styles.css',content:'body {}'}),
    call('site_write',{project:'../outside.css',file:'../outside.css',content:'body {}'}),
    call('site_write',{file:'C:/outside.css',content:'body {}'}),
    call('site_write',{file:'.env',content:'TOKEN=must-not-be-written'}),
    call('site_write',{project:'safe-target',file:'projects/other-target/css/styles.css',content:'body {}'}),
  ]);
  for(const item of result.results.slice(1))assert.ok(item.value.error||item.value.success===false,JSON.stringify(item.value));
  for(const project of ['safe-target','other-target'])assert.equal(await lstat(f.projectFile(project,'css/styles.css')).catch(()=>null),null);
  assert.equal(await lstat(f.projectFile('safe-target','other-target')).catch(()=>null),null);
  assert.equal(await lstat(f.projectFile('safe-target','.env')).catch(()=>null),null);
  assert.equal(await lstat(path.join(f.root,'projects','outside.css')).catch(()=>null),null);
});

test('project tools read and write extensionless files and configuration templates', async t => {
  const f = await fixture(t);
  await mkdir(path.dirname(f.projectFile('config-project', 'env.example')), { recursive: true });
  await writeFile(f.projectFile('config-project', 'env.example'), 'API_URL=https://example.invalid\nTOKEN=replace-me\n');
  await writeFile(f.projectFile('config-project', 'Dockerfile'), 'FROM node:22\n');
  const result = await f.chat([
    call('site_read', { project: 'config-project', file: 'env.example' }),
    call('site_read', { project: 'config-project', file: 'Dockerfile' }),
    call('site_write', { project: 'config-project', file: 'settings.example', content: 'mode=development\n' }),
    call('site_read', { project: 'config-project', file: 'settings.example' }),
    call('site_read', { project: 'config-project', file: 'private.key' })
  ]);
  const values = result.results.map(item => item.value);
  assert.equal(values[0].content, 'API_URL=https://example.invalid\nTOKEN=replace-me\n');
  assert.equal(values[1].content, 'FROM node:22\n');
  assert.equal(values[2].file, 'settings.example');
  assert.equal(values[3].content, 'mode=development\n');
  assert.match(values[4].error, /credential|private-key/i);
});

test('file_read repairs a stale path when one matching project filename exists', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('path-repair', 'src'), { recursive: true });
  await writeFile(f.projectFile('path-repair', 'app.js'), 'module.exports = "canonical file";\n');
  const result = await f.chat([
    call('file_read', { file: 'path-repair/src/dashboard/public/app.js' })
  ]);
  const read = result.results.find(item => item.name === 'file_read').value;
  assert.equal(read.file, 'path-repair/app.js');
  assert.equal(read.requestedFile, 'path-repair/src/dashboard/public/app.js');
  assert.match(read.pathCorrection, /Use that canonical path/);
  assert.equal(read.content, 'module.exports = "canonical file";\n');
});

test('site_read repairs a guessed config path within one project and excludes dependency/build copies', async t => {
  const f = await fixture(t);
  for (const folder of ['src', 'node_modules/dependency', 'dist']) await mkdir(f.projectFile('site-read-repair', folder), { recursive: true });
  await mkdir(f.projectFile('other-project', ''), { recursive: true });
  await writeFile(f.projectFile('site-read-repair', 'config.json'), '{"source":"project-root"}\n');
  await writeFile(f.projectFile('site-read-repair', 'node_modules/dependency/config.json'), '{"source":"dependency"}\n');
  await writeFile(f.projectFile('site-read-repair', 'dist/config.json'), '{"source":"generated"}\n');
  await writeFile(f.projectFile('other-project', 'config.json'), '{"source":"another-project"}\n');
  const result = await f.chat([
    call('site_read', { project: 'site-read-repair', file: 'projects/site-read-repair/src/config.json' }),
    call('site_patch', { project: 'site-read-repair', file: 'config.json', search: 'project-root', replacement: 'updated-root' })
  ]);
  const read = result.results[0].value;
  assert.equal(read.file, 'config.json');
  assert.equal(read.content, '{"source":"project-root"}\n');
  assert.match(read.pathCorrection, /file="config.json"/);
  assert.equal(result.message.actions[0].success, true);
  assert.equal(result.message.actions[0].file, 'config.json');
  assert.equal(result.results[1].value.patched, true);
  assert.match(await readFile(f.projectFile('site-read-repair', 'config.json'), 'utf8'), /updated-root/);
});

test('site_read refuses ambiguous or incomplete filename searches and never redirects patches', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('ambiguous-read', 'settings'), { recursive: true });
  await writeFile(f.projectFile('ambiguous-read', 'config.json'), '{"root":true}\n');
  await writeFile(f.projectFile('ambiguous-read', 'settings/config.json'), '{"nested":true}\n');
  const result = await f.chat([
    call('site_read', { project: 'ambiguous-read', file: 'src/config.json' }),
    call('site_patch', { project: 'ambiguous-read', file: 'src/config.json', search: 'true', replacement: 'false' }),
    call('site_read', { project: 'ambiguous-read', file: 'projects/another-project/config.json' })
  ]);
  assert.match(result.results[0].value.error, /Multiple source files/);
  assert.match(result.results[0].value.error, /settings\/config.json/);
  assert.match(result.results[1].value.error, /does not exist/);
  assert.equal(result.results[2].value.success,false,'An explicit other-project prefix must not be repaired.');
  assert.equal(result.results[2].value.status,'needs_context');
  assert.equal(result.results[2].value.reason,'project_path_conflict');
  assert.equal(result.message.actions[2].success,false);
  assert.equal(await readFile(f.projectFile('ambiguous-read', 'config.json'), 'utf8'), '{"root":true}\n');
  const deep = Array.from({ length: 12 }, (_, i) => 'level' + i).join('/');
  await mkdir(f.projectFile('incomplete-read', deep), { recursive: true });
  await writeFile(f.projectFile('incomplete-read', 'config.json'), '{}\n');
  const incomplete = await f.chat([call('site_read', { project: 'incomplete-read', file: 'src/config.json' })]);
  assert.match(incomplete.results[0].value.error, /inventory was incomplete/);
});

test('dotenv templates support project and Computer read/write/patch and remain out of static previews', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('dotenv-template', ''), { recursive: true });
  await writeFile(f.projectFile('dotenv-template', 'index.html'), '<h1>Local fixture</h1>');
  const result = await f.chat([
    call('site_write', { project: 'dotenv-template', file: '.env.example', content: 'API_TOKEN=replace-me\n' }),
    call('site_patch', { project: 'dotenv-template', file: '.env.example', search: 'replace-me', replacement: 'your-token-here' }),
    call('site_read', { project: 'dotenv-template', file: '.env.example' }),
    call('file_read', { file: 'dotenv-template/.env.example' }),
    call('file_write', { file: 'dotenv-template/.env.development.template', content: 'API_URL=http://localhost:3000\n' }),
    call('site_write', { project: 'dotenv-template', file: '.ENV.sample', content: 'API_TOKEN=placeholder\n' }),
    call('site_files', { project: 'dotenv-template' }),
    call('site_preview', { project: 'dotenv-template' })
  ]);
  assert.ok(result.results.every(item => !item.value.error), JSON.stringify(result.results));
  assert.equal(result.results[2].value.content, 'API_TOKEN=your-token-here\n');
  assert.equal(result.results[3].value.content, result.results[2].value.content);
  const files = result.results.find(item => item.name === 'site_files').value.files;
  for (const file of ['.env.example', '.env.development.template', '.ENV.sample']) assert.ok(files.includes(file));
  const url = result.results.find(item => item.name === 'site_preview').value.url;
  const hidden = await fetch(url + '.env.example');
  assert.equal(hidden.status, 404); assert.doesNotMatch(await hidden.text(), /API_TOKEN/);
  const page = await fetch(url); assert.equal(page.status, 200); await page.text();
});

test('dotenv template exceptions do not expose actual dotenv files, keys, hidden directories or Windows aliases', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('dotenv-secrets', ''), { recursive: true });
  const blocked = ['.env', '.env.local', '.env.production', '.env.example.key', '.env..example', 'id_rsa', 'credentials.json'];
  for (const file of blocked) await writeFile(f.projectFile('dotenv-secrets', file), 'MUST_NOT_LEAK\n');
  const calls = blocked.flatMap(file => [call('site_read', { project: 'dotenv-secrets', file }), call('file_read', { file: 'dotenv-secrets/' + file })]);
  calls.push(call('site_write', { project: 'dotenv-secrets', file: '.hidden/.env.example', content: 'MUST_NOT_WRITE' }));
  calls.push(call('file_write', { file: 'dotenv-secrets/.env.example/nested.txt', content: 'MUST_NOT_WRITE' }));
  if (process.platform === 'win32') for (const file of ['id_rsa.', 'credentials.json ', '.env.example.']) calls.push(call('file_read', { file: 'dotenv-secrets/' + file }));
  const result = await f.chat(calls);
  assert.ok(result.results.every(item => item.value.error), JSON.stringify(result.results));
  assert.doesNotMatch(JSON.stringify(result.results), /MUST_NOT_LEAK/);
  for (const file of blocked) assert.equal(await readFile(f.projectFile('dotenv-secrets', file), 'utf8'), 'MUST_NOT_LEAK\n');
});

test('ordinary project dotfiles support project and default Computer tools with canonical discovery', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('dotfile-project', ''), { recursive: true });
  await writeFile(f.projectFile('dotfile-project', 'index.html'), '<h1>Dotfile fixture</h1>');
  const files = [
    ['.gitignore', 'node_modules/\n.env\n'],
    ['.gitattributes', '* text=auto\n'],
    ['.editorconfig', 'root = true\n[*]\nindent_size = 2\n'],
    ['.dockerignore', 'node_modules\n.git\n'],
    ['.prettierrc.json', '{"singleQuote":true}\n'],
    ['.eslintrc.cjs', 'module.exports = { root: true };\n']
  ];
  const result = await f.chat([
    ...files.flatMap(([file, content]) => [
      call('site_write', { project: 'dotfile-project', file: 'projects/dotfile-project/' + file, content }),
      call('site_read', { project: 'dotfile-project', file }),
      call('file_write', { file: 'dotfile-project/' + file, content }),
      call('file_read', { file: 'projects/dotfile-project/' + file })
    ]),
    call('site_patch', { project: 'dotfile-project', file: '.gitignore', search: 'node_modules/', replacement: 'node_modules/\ndist/' }),
    call('site_read', { project: 'dotfile-project', file: '.gitignore' }),
    call('site_files', { project: 'dotfile-project' }),
    call('site_preview', { project: 'dotfile-project' })
  ],{options:{num_ctx:32768}});
  assert.ok(result.results.every(item => !item.value.error), JSON.stringify(result.results));
  for (const [index, [file, content]] of files.entries()) {
    const values = result.results.slice(index * 4, index * 4 + 4).map(item => item.value);
    assert.equal(values.length,4,JSON.stringify({file,names:result.results.map(item=>item.name),actions:result.message.actions,error:result.message.error}));
    assert.equal(values[0].file, file);
    assert.equal(values[1].content, content);
    assert.equal(values[2].projectFile, file);
    assert.equal(values[3].content, content);
    assert.equal(await readFile(f.projectFile('dotfile-project', file), 'utf8'), file === '.gitignore' ? 'node_modules/\ndist/\n.env\n' : content);
  }
  assert.match(result.results.at(-3).value.content, /node_modules\/\ndist\//);
  const inventory = result.results.find(item => item.name === 'site_files').value.files;
  for (const [file] of files) assert.ok(inventory.includes(file), `site_files must expose the supported ${file} path`);
  const preview = result.results.find(item => item.name === 'site_preview').value.url;
  const response = await fetch(preview + '.gitignore');
  assert.equal(response.status, 404); assert.doesNotMatch(await response.text(), /node_modules/);
  assert.equal(await lstat(path.join(f.root, 'projects', 'projects')).catch(() => null), null);
});

test('custom Computer workspaces support dotfile leaves without stripping literal projects paths', async t => {
  const f = await fixture(t), custom = path.join(f.root, 'custom-dotfiles');
  await mkdir(custom);
  const files = [['.gitignore', '__pycache__/\n'], ['nested/.editorconfig', 'root = true\n'], ['projects/literal-project/.prettierignore', 'dist/\n']];
  const result = await f.chat(files.flatMap(([file, content]) => [call('file_write', { file, content }), call('file_read', { file })]), { computerWorkspace: custom });
  assert.ok(result.results.every(item => !item.value.error), JSON.stringify(result.results));
  for (const [index, [file, content]] of files.entries()) {
    assert.equal(result.results[index * 2].value.file, file);
    assert.equal(result.results[index * 2 + 1].value.content, content);
    assert.equal(await readFile(path.join(custom, ...file.split('/')), 'utf8'), content);
  }
  assert.equal(await lstat(path.join(custom, 'literal-project')).catch(() => null), null);
});

test('dotfile leaf exceptions do not expose Git internals, credentials, traversal or dotfile directories', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('dotfile-secrets', '.git'), { recursive: true });
  await writeFile(f.projectFile('dotfile-secrets', '.git/config'), 'MUST_NOT_LEAK\n');
  for (const name of ['.env', '.npmrc', '.git-credentials', 'private.key']) await writeFile(f.projectFile('dotfile-secrets', name), 'MUST_NOT_LEAK\n');
  const blocked = ['.git/config', '.env', '.npmrc', '.git-credentials', 'private.key', '.gitignore/nested.txt', '../outside.txt', '.gitignore:stream'];
  if (process.platform === 'win32') blocked.push('.gitignore.', '.editorconfig ');
  const result = await f.chat([
    ...blocked.flatMap(file => [call('site_write', { project: 'dotfile-secrets', file, content: 'MUST_NOT_WRITE' }), call('file_write', { file: 'dotfile-secrets/' + file, content: 'MUST_NOT_WRITE' })]),
    call('site_read', { project: 'dotfile-secrets', file: '.git/config' }),
    call('file_read', { file: 'dotfile-secrets/.git/config' }),
    call('site_write', { project: 'dotfile-secrets', file: '.hidden/.gitignore', content: 'MUST_NOT_WRITE' })
  ]);
  assert.ok(result.results.every(item => item.value.error), JSON.stringify(result.results));
  assert.doesNotMatch(JSON.stringify(result.results), /MUST_NOT_LEAK/);
  assert.equal(await readFile(f.projectFile('dotfile-secrets', '.git/config'), 'utf8'), 'MUST_NOT_LEAK\n');
  for (const name of ['.env', '.npmrc', '.git-credentials', 'private.key']) assert.equal(await readFile(f.projectFile('dotfile-secrets', name), 'utf8'), 'MUST_NOT_LEAK\n');
  assert.equal(await lstat(path.join(f.root, 'outside.txt')).catch(() => null), null);
  assert.equal(await lstat(f.projectFile('dotfile-secrets', '.hidden')).catch(() => null), null);
  assert.equal(await lstat(f.projectFile('dotfile-secrets', '.gitignore')).catch(() => null), null);
});

test('template and filename recovery never follows linked targets or parents', async t => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'outside-secret'); await mkdir(outside);
  await writeFile(path.join(outside, '.env.example'), 'OUTSIDE_CONTENT\n');
  await writeFile(path.join(outside, 'config.json'), 'OUTSIDE_CONTENT\n');
  await writeFile(path.join(outside, '.gitignore'), 'OUTSIDE_CONTENT\n');
  await mkdir(f.projectFile('linked-config', ''), { recursive: true });
  try { await symlink(outside, f.projectFile('linked-config', 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Host cannot create a fixture link'); throw error; }
  const result = await f.chat([
    call('site_read', { project: 'linked-config', file: 'src/config.json' }),
    call('site_read', { project: 'linked-config', file: 'linked/.env.example' }),
    call('site_write', { project: 'linked-config', file: 'linked/.env.example', content: 'MUST_NOT_WRITE' }),
    call('site_read', { project: 'linked-config', file: 'linked/.gitignore' }),
    call('site_write', { project: 'linked-config', file: 'linked/.gitignore', content: 'MUST_NOT_WRITE' }),
    call('file_read', { file: 'linked-config/linked/.gitignore' }),
    call('file_write', { file: 'linked-config/linked/.gitignore', content: 'MUST_NOT_WRITE' })
  ]);
  assert.ok(result.results.every(item => item.value.error));
  assert.doesNotMatch(JSON.stringify(result.results), /OUTSIDE_CONTENT/);
  assert.equal(await readFile(path.join(outside, '.env.example'), 'utf8'), 'OUTSIDE_CONTENT\n');
  assert.equal(await readFile(path.join(outside, '.gitignore'), 'utf8'), 'OUTSIDE_CONTENT\n');
});

test('default Computer paths stay workspace-relative and list aliases resolve the same folder', async t => {
  const f = await fixture(t);
  const result = await f.chat([
    call('file_write', { file: 'plain-project/src/note.txt', content: 'canonical\n' }),
    call('file_list', { path: 'projects/plain-project/src' }),
    call('file_list', { path: 'plain-project/src' }),
    call('file_write', { file: 'root-note.txt', content: 'root file\n' }),
    call('file_list', { path: 'projects' }),
    call('file_list', { path: '' })
  ]);
  assert.ok(result.results.every(item => !item.value.error), JSON.stringify(result.results));
  assert.equal(await readFile(f.projectFile('plain-project', 'src/note.txt'), 'utf8'), 'canonical\n');
  assert.equal(await readFile(path.join(f.root, 'projects', 'root-note.txt'), 'utf8'), 'root file\n');
  const listings = result.results.filter(item => item.name === 'file_list' && item.value.path === 'plain-project/src');
  assert.equal(listings.length, 2);
  assert.deepEqual(listings[0].value.entries, listings[1].value.entries);
  assert.ok(listings[0].value.entries.some(entry => entry.name === 'note.txt'));
  const roots = result.results.filter(item => item.name === 'file_list' && item.value.path === '.');
  assert.equal(roots.length, 2);
  assert.deepEqual(roots[0].value.entries, roots[1].value.entries);
});

test('missing optional folders return the nearest existing listing without creating directories', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('optional-folders', 'src'), { recursive: true });
  await writeFile(f.projectFile('optional-folders', 'package.json'), '{"name":"optional-folders"}\n');
  await writeFile(f.projectFile('optional-folders', 'src/main.js'), 'export const fixture = true;\n');
  const requested = [
    ['optional-folders/test', 'optional-folders', ['package.json', 'src']],
    ['optional-folders/scripts/helpers', 'optional-folders', ['package.json', 'src']],
    ['optional-folders/src/examples/nested', 'optional-folders/src', ['main.js']],
    ['not-created-project/tests/nested', '.', ['optional-folders']]
  ];
  const result = await f.chat(requested.map(([folder]) => call('file_list', { path: folder })));
  assert.equal(result.results.length, requested.length, JSON.stringify(result.results));
  for (const [index, [requestedPath, listedPath, names]] of requested.entries()) {
    const listing = result.results[index].value;
    assert.equal(listing.error, undefined, JSON.stringify(listing));
    assert.equal(listing.exists, false);
    assert.equal(listing.type, 'missing');assert.equal(listing.reason, 'missing_directory');
    assert.equal(listing.path, requestedPath);
    assert.deepEqual(listing.entries, []);assert.equal(listing.truncated, false);
    assert.equal(listing.nearestExistingDirectory.path, listedPath);
    assert.deepEqual(listing.nearestExistingDirectory.entries.map(entry => entry.name).sort(), [...names].sort());
    assert.equal(await lstat(path.join(f.root, 'projects', requestedPath)).catch(() => null), null);
  }
  const actions = result.message.actions.filter(action => action.tool === 'file_list');
  assert.equal(actions.length, requested.length);assert.ok(actions.every(action => action.success === true), JSON.stringify(actions));
  for (const folder of ['optional-folders/test', 'optional-folders/scripts', 'optional-folders/src/examples', 'not-created-project']) {
    assert.equal(await lstat(path.join(f.root, 'projects', folder)).catch(() => null), null, `Listing must not create ${folder}`);
  }
});

test('an existing empty folder is distinct from a missing folder and its ancestor listing', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('empty-project', 'empty'), { recursive: true });
  await writeFile(f.projectFile('empty-project', 'marker.txt'), 'parent marker\n');
  const result = await f.chat([
    call('file_list', { path: 'empty-project/empty' }),
    call('file_list', { path: 'empty-project/not-created' }),
    call('file_list', { path: '' })
  ]);
  const [empty, missing, root] = result.results.map(item => item.value);
  assert.equal(empty.error, undefined);assert.equal(empty.exists, true);
  assert.equal(empty.path, 'empty-project/empty');assert.equal(empty.type, 'directory');
  assert.deepEqual(empty.entries, []);
  assert.equal(missing.error, undefined);assert.equal(missing.exists, false);
  assert.equal(missing.nearestExistingDirectory.path, 'empty-project');assert.ok(missing.nearestExistingDirectory.entries.some(entry => entry.name === 'marker.txt'));
  assert.deepEqual(missing.entries, []);assert.equal(missing.type, 'missing');assert.equal(missing.reason, 'missing_directory');
  assert.equal(root.exists, true);assert.equal(root.path, '.');assert.equal(root.type, 'directory');
  assert.equal(await lstat(f.projectFile('empty-project', 'not-created')).catch(() => null), null);
});

test('default display aliases and explicit projects workspace produce the same missing-folder result', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('aliased-project', 'src'), { recursive: true });
  await writeFile(f.projectFile('aliased-project', 'src/main.js'), 'export default 42;\n');
  const prefix = process.platform === 'win32' ? 'Projects' : 'projects';
  const calls = [
    call('file_list', { path: `${prefix}/aliased-project/src/tests/unit` }),
    call('file_list', { path: 'aliased-project/src/tests/unit' })
  ];
  for (const options of [{}, { computerWorkspace: path.join(f.root, 'projects') }]) {
    const result = await f.chat(calls, options);
    const [alias, canonical] = result.results.map(item => item.value);
    for (const listing of [alias, canonical]) {
      assert.equal(listing.error, undefined, JSON.stringify(listing));assert.equal(listing.exists, false);
      assert.equal(listing.path, 'aliased-project/src/tests/unit');assert.equal(listing.nearestExistingDirectory.path, 'aliased-project/src');
      assert.deepEqual(listing.entries, []);assert.equal(listing.reason, 'missing_directory');
      assert.deepEqual(listing.nearestExistingDirectory.entries, [{ name: 'main.js', type: 'file', path: 'aliased-project/src/main.js' }]);
    }
  }
  assert.equal(await lstat(f.projectFile('aliased-project', 'src/tests')).catch(() => null), null);
  assert.equal(await lstat(path.join(f.root, 'projects', 'projects')).catch(() => null), null);
});

test('missing folders in a custom workspace preserve literal projects paths and stop at its root', async t => {
  const f = await fixture(t);
  const custom = path.join(f.root, 'custom-list-workspace');
  await mkdir(path.join(custom, 'projects', 'literal-project', 'src'), { recursive: true });
  await writeFile(path.join(custom, 'projects', 'literal-project', 'src', 'custom.txt'), 'custom workspace only\n');
  await writeFile(path.join(f.root, 'outside-custom.txt'), 'must not appear in listings\n');
  const result = await f.chat([
    call('file_list', { path: 'projects/literal-project/src/scripts/generated' }),
    call('file_list', { path: 'examples/nested' })
  ], { computerWorkspace: custom });
  const [nested, atRoot] = result.results.map(item => item.value);
  assert.equal(nested.error, undefined, JSON.stringify(nested));assert.equal(nested.exists, false);
  assert.equal(nested.path, 'projects/literal-project/src/scripts/generated');
  assert.equal(nested.nearestExistingDirectory.path, 'projects/literal-project/src');assert.deepEqual(nested.nearestExistingDirectory.entries, [{ name: 'custom.txt', type: 'file', path: 'projects/literal-project/src/custom.txt' }]);
  assert.deepEqual(nested.entries, []);assert.equal(nested.reason, 'missing_directory');
  assert.equal(atRoot.error, undefined);assert.equal(atRoot.exists, false);assert.equal(atRoot.path, 'examples/nested');assert.equal(atRoot.nearestExistingDirectory.path, '.');
  assert.deepEqual(atRoot.entries, []);assert.deepEqual(atRoot.nearestExistingDirectory.entries, [{ name: 'projects', type: 'directory', path: 'projects' }]);
  assert.equal(await lstat(path.join(custom, 'projects', 'literal-project', 'src', 'scripts')).catch(() => null), null);
  assert.equal(await lstat(path.join(custom, 'examples')).catch(() => null), null);
  assert.equal(await lstat(path.join(custom, 'literal-project')).catch(() => null), null);
});

test('listing a regular file or a path beneath it returns a precise non-directory result', async t => {
  const f = await fixture(t);
  await mkdir(f.projectFile('file-blocker', ''), { recursive: true });
  await writeFile(f.projectFile('file-blocker', 'scripts'), 'This is a regular file, not a folder.\n');
  await writeFile(f.projectFile('file-blocker', 'marker.txt'), 'parent listing marker\n');
  const result = await f.chat([
    call('file_list', { path: 'projects/file-blocker/scripts' }),
    call('file_list', { path: 'file-blocker/scripts/tests/nested' })
  ]);
  const [file, descendant] = result.results.map(item => item.value);
  assert.equal(file.error, undefined, JSON.stringify(file));assert.equal(file.exists, true);
  assert.equal(file.path, 'file-blocker/scripts');assert.equal(file.type, 'file');assert.equal(file.reason, 'not_directory');
  assert.equal(descendant.error, undefined, JSON.stringify(descendant));assert.equal(descendant.exists, false);
  assert.equal(descendant.path, 'file-blocker/scripts/tests/nested');assert.equal(descendant.type, 'missing');assert.equal(descendant.reason, 'not_directory');assert.equal(descendant.blockedAt, 'file-blocker/scripts');
  for (const listing of [file, descendant]) {
    assert.deepEqual(listing.entries, []);assert.equal(listing.truncated, false);
    assert.equal(listing.nearestExistingDirectory.path, 'file-blocker');
    assert.deepEqual(listing.nearestExistingDirectory.entries.map(entry => entry.name).sort(), ['marker.txt', 'scripts']);
  }
  assert.equal(await readFile(f.projectFile('file-blocker', 'scripts'), 'utf8'), 'This is a regular file, not a folder.\n');
  assert.ok(result.message.actions.filter(action => action.tool === 'file_list').every(action => action.success === true), JSON.stringify(result.message.actions));
});

test('missing-folder recovery cannot turn unsafe listing paths into successful ancestor results', async t => {
  const f = await fixture(t);
  const rejected = [
    'projects/../outside',
    'safe-project/../../outside',
    '/outside',
    'C:/outside',
    'projects/projects/safe-project/tests',
    'safe-project/.env'
  ];
  const result = await f.chat(rejected.map(folder => call('file_list', { path: folder })));
  assert.equal(result.results.length, rejected.length);
  for (const item of result.results) {
    assert.ok(item.value.error, JSON.stringify(item));
    assert.equal(item.value.nearestExistingDirectory, undefined);
  }
  assert.equal(await lstat(path.join(f.root, 'outside')).catch(() => null), null);
  assert.equal(await lstat(f.projectFile('safe-project', '')).catch(() => null), null);
  assert.equal(await lstat(path.join(f.root, 'projects', 'projects')).catch(() => null), null);
});

test('listing recovery rejects linked targets and parents, and excludes links from ancestor listings', async t => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'outside-list-workspace');await mkdir(outside);
  await writeFile(path.join(outside, 'outside-marker.txt'), 'must not appear in Computer listings\n');
  await mkdir(f.projectFile('safe-list', 'real'), { recursive: true });
  try {
    await symlink(outside, f.projectFile('linked-list', ''), process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(outside, f.projectFile('safe-list', 'linked-nested'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('This host cannot create a fixture junction'); throw error; }
  const result = await f.chat([
    call('file_list', { path: 'projects/linked-list' }),
    call('file_list', { path: 'projects/linked-list/missing/tests' }),
    call('file_list', { path: 'safe-list/linked-nested/missing/tests' }),
    call('file_list', { path: 'safe-list/optional/tests' })
  ]);
  for (const item of result.results.slice(0, 3)) {
    assert.match(item.value.error, /unsafe|symlink|link/i);
    assert.equal(item.value.nearestExistingDirectory, undefined);
  }
  const recovered = result.results[3].value;
  assert.equal(recovered.error, undefined, JSON.stringify(recovered));assert.equal(recovered.exists, false);
  assert.equal(recovered.nearestExistingDirectory.path, 'safe-list');
  assert.deepEqual(recovered.nearestExistingDirectory.entries, [{ name: 'real', type: 'directory', path: 'safe-list/real' }]);
  assert.equal(await lstat(path.join(outside, 'missing')).catch(() => null), null);
  assert.equal(await lstat(f.projectFile('safe-list', 'optional')).catch(() => null), null);
  assert.equal(await readFile(path.join(outside, 'outside-marker.txt'), 'utf8'), 'must not appear in Computer listings\n');
});

test('custom Computer workspaces keep literal projects directories unchanged', async t => {
  const f = await fixture(t);
  const custom = path.join(f.root, 'custom-workspace'); await mkdir(custom);
  const result = await f.chat([
    call('file_write', { file: 'projects/literal-project/src/note.txt', content: 'custom\n' }),
    call('file_read', { file: 'projects/literal-project/src/note.txt' })
  ], { computerWorkspace: custom });
  assert.ok(result.results.every(item => !item.value.error), JSON.stringify(result.results));
  assert.equal(await readFile(path.join(custom, 'projects', 'literal-project', 'src', 'note.txt'), 'utf8'), 'custom\n');
  assert.equal(await lstat(path.join(custom, 'literal-project')).catch(() => null), null);
  assert.equal(result.results.find(item => item.name === 'file_write').value.file, 'projects/literal-project/src/note.txt');
  assert.equal(await lstat(f.projectFile('literal-project', 'src/note.txt')).catch(() => null), null);
});

test('explicit selection of the actual projects workspace uses the same canonical display aliases', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.root, 'projects'), { recursive: true });
  const prefix = process.platform === 'win32' ? 'Projects' : 'projects';
  const result = await f.chat([
    call('file_write', { file: `${prefix}/selected-project/src/program.js`, content: 'export const selected = true;\n' }),
    call('file_read', { file: `${process.platform === 'win32' ? 'PROJECTS' : 'projects'}/selected-project/src/program.js` }),
    call('file_read', { file: 'selected-project/src/program.js' }),
    call('file_write', { file: `${prefix}/${process.platform === 'win32' ? 'PROJECTS' : 'projects'}/selected-project/not-allowed.js`, content: 'must not save' })
  ], { computerWorkspace: path.join(f.root, 'projects') });
  assert.ok(result.results.slice(0, 3).every(item => !item.value.error), JSON.stringify(result.results));
  assert.equal(result.results[0].value.file, 'selected-project/src/program.js');
  assert.equal(result.results[1].value.content, result.results[2].value.content);
  assert.match(result.results[3].value.error, /repeated|ambiguous|already/i);
  assert.equal(await readFile(f.projectFile('selected-project', 'src/program.js'), 'utf8'), 'export const selected = true;\n');
  assert.equal(await lstat(path.join(f.root, 'projects', 'projects')).catch(() => null), null);
});

test('default aliases retain traversal, absolute path, repeated-prefix and credential protections', async t => {
  const f = await fixture(t);
  const rejected = [
    'projects/../outside.txt',
    'projects/safe-project/../../outside.txt',
    '/outside.txt',
    'C:/outside.txt',
    'projects/projects/safe-project/file.txt',
    'projects/safe-project/.env',
    'projects/safe-project/id_rsa',
    'projects/safe-project/private.key'
  ];
  const result = await f.chat(rejected.map(file => call('file_write', { file, content: 'must not save' })));
  const errors = result.results.filter(item => item.name === 'file_write');
  assert.equal(errors.length, rejected.length);
  assert.ok(errors.every(item => item.value.error), JSON.stringify(errors));
  assert.equal(await lstat(path.join(f.root, 'outside.txt')).catch(() => null), null);
  assert.equal(await lstat(path.join(f.root, 'projects', 'projects')).catch(() => null), null);
  const absolute = errors[3].value.error;
  assert.match(absolute, /relative|workspace|absolute/i);
});

test('default display aliases do not follow a linked project directory', async t => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'outside-workspace'); await mkdir(outside);
  await mkdir(path.join(f.root, 'projects'), { recursive: true });
  try { await symlink(outside, f.projectFile('linked-project', ''), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('This host cannot create a fixture junction'); throw error; }
  const result = await f.chat([call('file_write', { file: 'projects/linked-project/escape.txt', content: 'must not save' })]);
  assert.match(result.results.find(item => item.name === 'file_write').value.error, /unsafe|symlink|link/i);
  assert.equal(await lstat(path.join(outside, 'escape.txt')).catch(() => null), null);
});

test('Computer writes under a real project are included in build evidence and fixed validation', async t => {
  const f = await fixture(t);
  const dir = path.dirname(f.projectFile('computer-build', 'vanta.project.json')); await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'vanta.project.json'), JSON.stringify({ version: 1, projectType: 'website' }));
  const result = await f.chat([call('file_write', { file: 'projects/computer-build/src/program.js', content: 'export const answer = 42;\n' })], { content: 'Create and save the actual project source files using the Computer file tool.' });
  assert.ok(result.message.workflow, JSON.stringify(result.message));
  assert.ok(result.message.workflow.projects.includes('computer-build'));
  assert.ok(result.message.workflow.files.some(file => file.project === 'computer-build' && file.file === 'src/program.js'));
  assert.ok(result.message.workflow.checks.some(check => check.project === 'computer-build' && check.passed), JSON.stringify(result.message.workflow));
  assert.notEqual(result.message.workflow.status, 'not_started');
  const action = result.message.actions.find(action => action.tool === 'file_write');
  assert.equal(action.success, true);
  assert.equal(action.project, 'computer-build');
});

test('site_patch handles newline differences and repeated successful calls without editing twice', async t => {
  const f = await fixture(t);
  const file = f.projectFile('patch-project', 'src/main.js');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'const first = 1;\r\nconst second = 2;\r\n');
  const args = { project: 'patch-project', file: 'src/main.js', search: 'const first = 1;\nconst second = 2;', replacement: 'const first = 3;\nconst second = 4;' };
  const result = await f.chat([call('site_patch', args), call('site_patch', args)]);
  assert.equal(result.results[0].value.patched, true);
  assert.equal(result.results[0].value.lineEndingsAdjusted, true);
  assert.equal(result.results[1].value.status, 'already_applied');
  assert.equal(result.results[1].value.noOp, true);
  assert.equal(await readFile(file, 'utf8'), 'const first = 3;\r\nconst second = 4;\r\n');
  await writeFile(file, 'const first = 99;\r\nconst second = 4;\r\n');
  const stale = await f.chat([call('site_patch', args)]);
  assert.equal(stale.results[0].value.status, 'needs_context', 'An intervening edit invalidates the successful-patch cache.');
  assert.equal(await readFile(file, 'utf8'), 'const first = 99;\r\nconst second = 4;\r\n');
});

test('site_patch returns current context for a stale search and cannot count it as a saved build', async t => {
  const f = await fixture(t);
  const file = f.projectFile('stale-patch', 'src/main.js');
  await mkdir(path.dirname(file), { recursive: true });
  const current = 'const sampleCount = 5;\nconst ready = true;\n';
  await writeFile(file, current);
  const result = await f.chat([call('site_patch', { project: 'stale-patch', file: 'projects/stale-patch/src/main.js', search: 'const sampleCount = 1;', replacement: 'const sampleCount = 6;' })], { content: 'Update the existing project source file.' });
  const recovery = result.results[0].value;
  assert.equal(recovery.status, 'needs_context');
  assert.equal(recovery.recoverable, true);
  assert.equal(recovery.patched, false);
  assert.equal(recovery.file, 'src/main.js');
  assert.match(recovery.context.lines, /sampleCount = 5/);
  assert.equal(await readFile(file, 'utf8'), current);
  assert.equal(result.message.actions[0].kind, 'read');
  assert.equal(result.message.actions[0].recoverable, true);
  assert.equal(result.message.workflow.files.length, 0);
  assert.equal(result.message.workflow.status, 'blocked');
  const corrected = await f.chat([
    call('site_patch', { project: 'stale-patch', file: recovery.file, search: 'const sampleCount = 1;', replacement: 'const sampleCount = 6;' }),
    call('site_patch', { project: 'stale-patch', file: recovery.file, search: 'const sampleCount = 5;', replacement: 'const sampleCount = 6;' })
  ], { content: 'Update the existing project source file.' });
  assert.equal(corrected.results[1].value.patched, true);
  assert.equal(corrected.message.workflow.pendingPatches.length, 0);
  assert.ok(corrected.message.workflow.files.some(item => item.file === 'src/main.js'));
  assert.notEqual(corrected.message.workflow.status, 'blocked');
  assert.match(await readFile(file, 'utf8'), /sampleCount = 6/);
});

test('site_patch refuses ambiguous matches without changing either occurrence', async t => {
  const f = await fixture(t);
  const file = f.projectFile('ambiguous-patch', 'main.js');
  await mkdir(path.dirname(file), { recursive: true });
  const current = 'console.log("same");\nconsole.log("same");\n';
  await writeFile(file, current);
  const result = await f.chat([call('site_patch', { project: 'ambiguous-patch', file: 'main.js', search: 'console.log("same");', replacement: 'console.log("changed");' })]);
  assert.equal(result.results[0].value.status, 'needs_context');
  assert.match(result.results[0].value.message, /more than one/);
  assert.equal(await readFile(file, 'utf8'), current);
});

test('invalid edits stay pending in build evidence until a valid correction is saved', async t => {
  const f = await fixture(t);
  const file = f.projectFile('syntax-workflow', 'main.js');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'const original = true;\n');
  const invalid = { project: 'syntax-workflow', file: 'main.js', content: 'const path = 1;\nconst path = 2;\n' };
  const blocked = await f.chat([call('site_write', invalid)], { content: 'Update the existing project source file.' });
  assert.equal(blocked.message.workflow.status, 'blocked');
  assert.equal(blocked.message.workflow.files.length, 0);
  assert.equal(blocked.message.workflow.pendingPatches[0].status, 'needs_correction');
  assert.equal(blocked.message.actions[0].kind, 'read');
  assert.equal(blocked.message.actions[0].recoverable, true);
  assert.match(blocked.message.actions[0].diagnostics, /already been declared/);
  assert.equal(await readFile(file, 'utf8'), 'const original = true;\n');
  const corrected = await f.chat([
    call('site_write', invalid),
    call('site_write', { ...invalid, content: 'const path = 1;\n' }),
    call('file_write', { file: 'syntax-workflow/other.js', content: 'const value = ;\n' }),
    call('file_write', { file: 'syntax-workflow/other.js', content: 'const value = 2;\n' })
  ], { content: 'Update the existing project source files.' });
  assert.equal(corrected.message.workflow.pendingPatches.length, 0);
  assert.notEqual(corrected.message.workflow.status, 'blocked');
  assert.equal(corrected.message.workflow.files.length, 2);
  assert.equal(corrected.message.actions[2].status, 'needs_correction');
  assert.equal(corrected.message.actions[2].kind, 'read');
  assert.equal(corrected.message.actions[3].kind, 'write');
});

test('site_write rejects duplicate declarations, preserves source and accepts a corrected retry', async t => {
  const f = await fixture(t);
  const file = f.projectFile('syntax-write', 'config.cjs');
  await mkdir(path.dirname(file), { recursive: true });
  const original = 'const path = require("node:path");\nmodule.exports = path;\n';
  const corrected = 'const path = require("node:path");\nmodule.exports = { path };\n';
  await writeFile(file, original);
  const result = await f.chat([
    call('site_write', { project: 'syntax-write', file: 'config.cjs', content: original + 'const path = require("node:path");\n' }),
    call('site_read', { project: 'syntax-write', file: 'config.cjs' }),
    call('site_write', { project: 'syntax-write', file: 'config.cjs', content: corrected })
  ]);
  const rejected = result.results[0].value;
  assert.equal(rejected.status, 'needs_correction');
  assert.equal(rejected.success, false);
  assert.equal(rejected.recoverable, true);
  assert.equal(rejected.written, false);
  assert.match(rejected.diagnostics, /path.*already been declared/);
  assert.equal(result.results[1].value.content, original);
  assert.equal(result.results[2].value.bytes, Buffer.byteLength(corrected));
  assert.equal(await readFile(file, 'utf8'), corrected);
  assert.ok((await readdir(path.dirname(file))).every(name => !name.startsWith('.vanta-')), 'All syntax/write temporary files must be removed.');
});

test('site_patch refuses a duplicate declaration and the next exact patch still applies', async t => {
  const f = await fixture(t);
  const file = f.projectFile('syntax-patch', 'main.cjs');
  await mkdir(path.dirname(file), { recursive: true });
  const original = 'const path = require("node:path");\nmodule.exports = path;\n';
  await writeFile(file, original);
  const result = await f.chat([
    call('site_patch', { project: 'syntax-patch', file: 'main.cjs', search: 'module.exports = path;', replacement: 'const path = require("node:path");\nmodule.exports = path;' }),
    call('site_read', { project: 'syntax-patch', file: 'main.cjs' }),
    call('site_patch', { project: 'syntax-patch', file: 'main.cjs', search: 'module.exports = path;', replacement: 'module.exports = { path };' })
  ]);
  assert.equal(result.results[0].value.status, 'needs_correction');
  assert.equal(result.results[0].value.patched, false);
  assert.match(result.results[0].value.diagnostics, /already been declared/);
  assert.equal(result.results[1].value.content, original);
  assert.equal(result.results[2].value.patched, true);
  assert.equal(await readFile(file, 'utf8'), 'const path = require("node:path");\nmodule.exports = { path };\n');
  assert.ok((await readdir(path.dirname(file))).every(name => !name.startsWith('.vanta-')));
});

test('JSON validation keeps valid configuration when a write or patch would corrupt it', async t => {
  const f = await fixture(t);
  const file = f.projectFile('syntax-json', 'config.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{"enabled":false}\n');
  const result = await f.chat([
    call('site_write', { project: 'syntax-json', file: 'config.json', content: '{"enabled":' }),
    call('site_patch', { project: 'syntax-json', file: 'config.json', search: 'false', replacement: 'undefined' }),
    call('site_read', { project: 'syntax-json', file: 'config.json' }),
    call('site_write', { project: 'syntax-json', file: 'config.json', content: '{"enabled":true}\n' })
  ]);
  for (const rejected of result.results.slice(0, 2)) {
    assert.equal(rejected.value.status, 'needs_correction');
    assert.match(rejected.value.diagnostics, /Invalid JSON/);
  }
  assert.equal(result.results[2].value.content, '{"enabled":false}\n');
  assert.equal(await readFile(file, 'utf8'), '{"enabled":true}\n');
});

test('Computer writes validate syntax without executing code or resolving incomplete dependencies', async t => {
  const f = await fixture(t);
  const file = f.projectFile('syntax-computer', 'main.cjs');
  const marker = path.join(f.root, 'must-not-execute.txt');
  const sideEffect = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'must not run');\n`;
  const valid = sideEffect + 'require("not-installed-yet");\nmodule.exports = 1;\n';
  const result = await f.chat([
    call('file_write', { file: 'syntax-computer/main.cjs', content: sideEffect + 'const value = 1;\nconst value = 2;\n' }),
    call('file_write', { file: 'syntax-computer/main.cjs', content: valid }),
    call('site_write', { project: 'syntax-computer', file: 'module.mjs', content: 'export const answer = 42;\n' })
  ]);
  assert.equal(result.results[0].value.status, 'needs_correction');
  assert.equal(result.results[0].value.project, 'syntax-computer');
  assert.equal(result.results[1].value.bytes, Buffer.byteLength(valid));
  assert.equal(await readFile(file, 'utf8'), valid);
  assert.equal(await lstat(marker).catch(() => null), null, 'Parsing must never execute submitted code.');
  assert.equal(await readFile(f.projectFile('syntax-computer', 'module.mjs'), 'utf8'), 'export const answer = 42;\n');
});
