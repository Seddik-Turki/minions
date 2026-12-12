import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {HINT, REPEAT_EVERY} from './bin/explore-hint.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(root, 'bin', 'explore-hint.mjs');
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-explore-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const event = (extra = {}) => JSON.stringify({hook_event_name: 'PreToolUse', session_id: 'chat-1', tool_name: 'Agent',
  tool_input: {subagent_type: 'Explore', description: 'find error', prompt: 'Find the first ERROR in deploy.log'}, ...extra});
const run = (dir, input) => spawnSync(process.execPath, [script], {input, encoding: 'utf8', env: {...process.env, FREE_SIDEKICK_REMINDER_STATE_DIR: dir}});

test('an Explore start gets an advisory context only, never a permission decision or changed input', async t => {
  const dir = await temp(t);
  const out = run(dir, event());
  assert.equal(out.status, 0);
  const parsed = JSON.parse(out.stdout);
  assert.deepEqual(Object.keys(parsed.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(parsed.hookSpecificOutput.additionalContext, HINT);
  assert.equal(parsed.decision, undefined);
});

test('the hint repeats only every few Explore starts per chat, and chats are counted separately', async t => {
  const dir = await temp(t);
  const shown = [];
  for (let i = 0; i < REPEAT_EVERY * 2 + 1; i++) shown.push(run(dir, event()).stdout !== '');
  assert.deepEqual(shown.map((s, i) => s ? i : -1).filter(i => i >= 0), [0, REPEAT_EVERY, REPEAT_EVERY * 2]);
  assert.notEqual(run(dir, event({session_id: 'chat-2'})).stdout, '', 'a new chat gets its own first hint');
  const files = await readdir(dir);
  assert.equal(files.length, 2);
  for (const file of files) assert.doesNotMatch(await readFile(path.join(dir, file), 'utf8'), /deploy\.log|chat-/, 'no prompt or session ID is stored');
});

test('other subagent types, other tools and other events get nothing', async t => {
  const dir = await temp(t);
  for (const input of [
    event({tool_input: {subagent_type: 'general-purpose', prompt: 'x'}}),
    event({tool_input: {prompt: 'x'}}),
    event({tool_name: 'Bash', tool_input: {command: 'ls'}}),
    event({hook_event_name: 'PostToolUse'}),
    '', 'not json']) {
    const out = run(dir, input);
    assert.equal(out.status, 0);
    assert.equal(out.stdout, '');
  }
});

test('an unwritable state directory still never fails the tool call', () => {
  const out = run(path.join(root, 'package.json', 'not-a-dir'), event());
  assert.equal(out.status, 0);
});

test('hooks claude explore prints one PreToolUse entry for the Agent tool', () => {
  const out = spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'hooks', 'claude', 'explore'], {encoding: 'utf8'});
  assert.equal(out.status, 0, out.stderr);
  const {hooks} = JSON.parse(out.stdout);
  assert.deepEqual(Object.keys(hooks), ['PreToolUse']);
  assert.equal(hooks.PreToolUse[0].matcher, '^(Agent|Task)$');
  assert.equal(hooks.PreToolUse[0].hooks[0].args[0], script);
});
