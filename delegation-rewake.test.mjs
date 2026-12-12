import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, rm, writeFile, appendFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {outcome, receiptFile, startedDelegation, waitForOutcome, wakeMessage} from './bin/delegation-rewake.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const ID = '924db4c4-0bf8-481e-ad80-10eaa59ebedd';
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-rewake-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const event = (extra = {}) => ({hook_event_name: 'PostToolUse', tool_name: 'mcp__free-sidekick__delegate', tool_input: {background: true, files: ['a.log'], task: 'x'},
  tool_response: [{type: 'text', text: JSON.stringify({delegationId: ID, turn: 1, status: 'running', name: 'sidekick'})}], ...extra});
const line = e => JSON.stringify({time: '2026-12-12T07:47:44.790Z', delegationId: ID, turn: 1, ...e});

test('only a running background delegate result starts a wait', () => {
  assert.deepEqual(startedDelegation(event()), {delegationId: ID, turn: 1});
  assert.deepEqual(startedDelegation(event({tool_name: 'mcp__plugin_free-sidekick_free-sidekick__delegate'})), {delegationId: ID, turn: 1});
  assert.equal(startedDelegation(event({tool_input: {files: ['a.log'], task: 'x'}})), null, 'a foreground delegation already returned its answer');
  assert.equal(startedDelegation(event({tool_response: [{type: 'text', text: JSON.stringify({delegationId: ID, status: 'completed'})}]})), null);
  assert.equal(startedDelegation(event({tool_name: 'mcp__other__delegate'})), null);
  assert.equal(startedDelegation(event({tool_response: [{type: 'text', text: 'not json'}]})), null);
});

test('a failed attempt that falls back is not final; success, failed turn and cancel are', () => {
  const started = {delegationId: ID, turn: 1};
  assert.equal(outcome([line({kind: 'route_start'}), line({route: 'groq', error: 'Provider HTTP 429'})].join('\n'), started), null);
  assert.deepEqual(outcome([line({route: 'groq', error: 'Provider HTTP 429'}), line({model: 'opencode/nemotron'})].join('\n'), started), {status: 'completed', model: 'opencode/nemotron'});
  assert.deepEqual(outcome(line({kind: 'turn_failed'}), started), {status: 'failed'});
  assert.deepEqual(outcome(line({kind: 'route_cancelled'}), started), {status: 'cancelled'});
  assert.equal(outcome(line({model: 'm', turn: 2}), started), null, 'another turn of the same delegation does not count');
});

test('the wake note names the delegation and how to collect it, without the answer', () => {
  const text = wakeMessage({delegationId: ID, turn: 1}, {status: 'completed', model: 'opencode/nemotron'});
  assert.match(text, new RegExp(`background delegation ${ID} turn 1 completed \\(opencode/nemotron\\)`));
  assert.match(text, /wait_many \{"delegationIds":\["924db4c4/);
});

test('the receipt file follows the server: --memory, SIDEKICK_MEMORY, project .sidekick, then home', async t => {
  const dir = await temp(t);
  assert.equal(receiptFile({}, {memory: 'm.ndjson', env: {SIDEKICK_MEMORY: 'x'}}), 'm.ndjson');
  assert.equal(receiptFile({}, {env: {SIDEKICK_MEMORY: 'x'}}), 'x');
  assert.equal(receiptFile({cwd: dir}, {env: {}, home: 'H'}), path.join('H', '.free-sidekick', 'observations.ndjson'));
  await mkdir(path.join(dir, '.sidekick'));
  await writeFile(path.join(dir, '.sidekick', 'observations.ndjson'), '');
  assert.equal(receiptFile({cwd: dir}, {env: {}, home: 'H'}), path.join(dir, '.sidekick', 'observations.ndjson'));
});

test('the hook waits for the receipt, then exits 2 with the note on stderr', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'observations.ndjson');
  await writeFile(memory, line({kind: 'route_start'}) + '\n');
  const child = spawn(process.execPath, [path.join(root, 'bin', 'delegation-rewake.mjs'), '--memory', memory]);
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  child.stdin.end(JSON.stringify(event()));
  setTimeout(() => appendFile(memory, line({model: 'opencode/nemotron'}) + '\n'), 600);
  const code = await new Promise(resolve => child.on('exit', resolve));
  assert.equal(code, 2);
  assert.match(stderr, /completed \(opencode\/nemotron\)/);
});

test('it gives up quietly when no receipt arrives', async () => {
  let clock = 0;
  const result = await waitForOutcome('missing-file.ndjson', {delegationId: ID, turn: 1}, {giveUpMs: 3, pollMs: 1, now: () => clock++});
  assert.equal(result, null);
});

test('hooks claude rewake installs an asyncRewake handler with a timeout', async t => {
  const dir = await temp(t);
  const settings = path.join(dir, 'settings.json');
  const child = spawn(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'hooks', 'claude', 'rewake', '--install', '--settings', settings]);
  assert.equal(await new Promise(resolve => child.on('exit', resolve)), 0);
  const {hooks} = JSON.parse(await (await import('node:fs/promises')).readFile(settings, 'utf8'));
  const handler = hooks.PostToolUse[0].hooks[0];
  assert.equal(handler.asyncRewake, true);
  assert.equal(handler.timeout, 600);
  assert.equal(path.basename(handler.args[0]), 'delegation-rewake.mjs');
});

test('an attempt labelled empty_answer is not final, and a turn that found no route still ends the wait', () => {
  const id = 'd-empty', rows = [
    {delegationId: id, turn: 1, kind: 'route_start'},
    {delegationId: id, turn: 1, model: 'm1', reason: 'empty_answer'}];
  const text = rows.map(r => JSON.stringify(r)).join('\n');
  assert.equal(outcome(text, {delegationId: id, turn: 1}), null, 'the next route is still working');
  const none = JSON.stringify({delegationId: 'd-none', turn: 1, kind: 'turn_failed', reasonCode: 'no_routes_configured'});
  assert.deepEqual(outcome(none, {delegationId: 'd-none', turn: 1}), {status: 'failed'});
});

test('the worker records the end of a turn even when no route could be tried', async t => {
  const {mkdtempSync, readFileSync, rmSync} = await import('node:fs');
  const {spawnSync} = await import('node:child_process');
  const {tmpdir} = await import('node:os');
  const {fileURLToPath, pathToFileURL} = await import('node:url');
  const root = path.dirname(fileURLToPath(import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'minions-noroute-'));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  const memory = path.join(dir, 'obs.ndjson');
  const script = `const {delegate} = await import(${JSON.stringify(pathToFileURL(path.join(root, 'worker.mjs')).href)});
const fs = await import('node:fs');
const models = [...new Set(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root, 'routes.json'))}, 'utf8')).map(r => r.model))];
const r = await delegate({task: 'x', terminalOutput: 'y', excludeModels: models, nativeFallback: false});
console.log(r.delegationId);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: dir, encoding: 'utf8', timeout: 60000,
    env: {...process.env, SIDEKICK_MEMORY: memory}});
  assert.equal(run.status, 0, run.stderr);
  const delegationId = run.stdout.trim();
  assert.deepEqual(outcome(readFileSync(memory, 'utf8'), {delegationId, turn: 1}), {status: 'failed'});
});
