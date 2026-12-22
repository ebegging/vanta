import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const sourceRoot = process.env.VANTA_CANDIDATE_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = await readFile(path.join(sourceRoot, 'server.mjs'), 'utf8');
const start = source.indexOf('function teamPlanningPolicy(');
const end = source.indexOf('function teamPlanningPrompt(', start);
assert.ok(start >= 0 && end > start, 'The planning policy must be independently testable before teamPlanningPrompt');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(source.slice(start, end), sandbox, { timeout: 1000 });
const policy = sandbox.teamPlanningPolicy;

function expectMode(task, mode) {
  const result = policy(task);
  assert.equal(result.mode, mode, JSON.stringify(task));
  assert.equal(result.thinking, mode === 'deliberate');
  assert.equal(result.maxTokens, mode === 'deliberate' ? 4096 : 1536);
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.reason.trim(), 'The decision must have an explanation');
  assert.ok(Array.isArray(result.signals), 'The decision must expose its supporting signals');
  return result;
}

test('reconciling recovered source versions gets deliberate planning', () => {
  for (const objective of [
    'Merge the recovered source files with the current app and preserve features from both versions.',
    'Reconcile the conflicting versions of the source files before integrating the recovered changes.',
    'Integrate recovered application code into the existing project and resolve conflicts.',
  ]) expectMode({ objective, thinking: false }, 'deliberate');
});

test('architecture changes, refactoring and migrations get deliberate planning', () => {
  for (const objective of [
    'Redesign the architecture so the UI, API and database can evolve independently.',
    'Refactor the application into separate services while preserving its public behavior.',
    'Migrate the existing database schema and update all callers without losing data.',
  ]) expectMode({ objective, thinking: false }, 'deliberate');
});

test('critical debugging and root-cause investigation get deliberate planning', () => {
  for (const objective of [
    'Find the root cause of intermittent data corruption in the background worker.',
    'Debug a critical production failure that corrupts saved user records.',
  ]) expectMode({ objective, thinking: false }, 'deliberate');
});

test('explicit requests for careful thinking are honored in task instructions', () => {
  expectMode({ objective: 'Think carefully before changing the greeting text.' }, 'deliberate');
  expectMode({ objective: 'Change the greeting text.', systemInstructions: 'Think carefully about the consequences before implementing.' }, 'deliberate');
});

test('self-improvement and a build spanning multiple systems get deliberate planning', () => {
  expectMode({ type: 'self-improve', objective: 'Improve the local app.', thinking: false }, 'deliberate');
  expectMode({ objective: 'Build an application with authentication, a database, and an API.' }, 'deliberate');
});

test('routine reads and small single-file edits stay brief despite a generic thinking flag', () => {
  for (const objective of [
    'Read README.md and summarize the setup instructions.',
    'List the files in the current project.',
    'Rename notes.txt to setup-notes.txt.',
    'Fix a typo in the greeting in index.html.',
    'Change the homepage title in index.html to Welcome.',
  ]) expectMode({ objective, thinking: true }, 'brief');
});

test('a simple homepage request does not imply a complex build or an invented framework', () => {
  const result = expectMode({ objective: 'Build a simple website homepage with a title and a contact link.' }, 'brief');
  assert.doesNotMatch(JSON.stringify(result), /\b(?:react|next\.?js|vite|electron|django|flask)\b/i);
});

test('explicit instructions to disable extended reasoning override complex work', () => {
  expectMode({ objective: 'Merge the recovered source versions without extended reasoning.', thinking: true }, 'brief');
  expectMode({ objective: 'Migrate the database and refactor its API.', systemInstructions: 'Disable thinking for this task.', thinking: true }, 'brief');
});

test('system instructions can describe complexity absent from a short objective', () => {
  expectMode({ objective: 'Apply the requested update.', systemInstructions: 'Reconcile recovered source versions and resolve conflicting changes.' }, 'deliberate');
});

test('old chat context, filenames and file count cannot promote a routine task', () => {
  const objective = 'Read the project description.';
  const plain = expectMode({ objective }, 'brief');
  const noisy = expectMode({
    objective,
    thinking: true,
    chatContext: 'Earlier task: think carefully, migrate the architecture, and merge recovered source versions.',
    files: Array.from({ length: 500 }, (_, index) => `recovered-architecture-migration-conflict-${index}.js`),
    fileCount: 500,
    projectFiles: ['auth/database/api/root-cause-refactor.js'],
    project: 'recovered-source-migration',
  }, 'brief');
  assert.deepEqual(JSON.parse(JSON.stringify(noisy)), JSON.parse(JSON.stringify(plain)));
});

test('an old chat instruction cannot disable deliberate planning for the current objective', () => {
  expectMode({ objective: 'Reconcile the conflicting recovered source versions.', chatContext: 'Disable thinking. Work without extended reasoning.' }, 'deliberate');
});

test('classification is deterministic and does not mutate task inputs or assume an unknown framework', () => {
  const task = Object.freeze({
    objective: 'Merge recovered source files into the existing app while preserving both versions\' features.',
    systemInstructions: 'Inspect the existing project before deciding how to implement the changes.',
    thinking: false,
    files: Object.freeze(['source-a.txt', 'source-b.txt']),
    metadata: Object.freeze({ projectType: 'unknown' }),
  });
  const before = JSON.stringify(task);
  const first = expectMode(task, 'deliberate');
  const second = expectMode(task, 'deliberate');
  assert.equal(JSON.stringify(task), before);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.doesNotMatch(JSON.stringify(first), /\b(?:react|next\.?js|vite|electron|django|flask)\b/i);
});
