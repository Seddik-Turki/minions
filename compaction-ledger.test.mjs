import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {collect, formatLedger, hookOutput} from './bin/compaction-ledger.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(root, 'bin', 'compaction-ledger.mjs');
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-ledger-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const use = (id, name) => ({type: 'assistant', message: {role: 'assistant', content: [{type: 'tool_use', id, name, input: {}}]}});
const result = (id, text) => ({type: 'user', message: {role: 'user', content: [{type: 'tool_result', tool_use_id: id, content: [{type: 'text', text}]}]}});
const receipt = (delegationId, extra = {}) => JSON.stringify({delegationId, status: 'completed', turn: 1,
  served: {provider: 'opencode', model: 'opencode/nemotron'}, answer: 'build.log:3 ERROR E5194', sourceLines: [{file: 'build.log', line: 3, text: 'ERROR E5194'}], ...extra});

async function transcript(dir, entries) {
  const file = path.join(dir, 'session.jsonl');
  await writeFile(file, entries.map(e => JSON.stringify(e)).join('\n') + '\nnot json\n');
  return file;
}

test('the ledger keeps delegation IDs, turns, models, citations and capture names from worker tools only', async t => {
  const dir = await temp(t);
  const file = await transcript(dir, [
    use('t1', 'mcp__free-sidekick__delegate'), result('t1', receipt('aaaaaaaa-0000-4000-8000-000000000001')),
    use('t2', 'mcp__plugin_free-sidekick_free-sidekick__follow_up'), result('t2', receipt('aaaaaaaa-0000-4000-8000-000000000001', {turn: 2, sourceLines: [{file: 'src/app.js', line: 42}]})),
    use('t3', 'mcp__free-sidekick__wait_many'), result('t3', JSON.stringify([JSON.parse(receipt('bbbbbbbb-0000-4000-8000-000000000002', {status: 'unavailable', served: undefined, sourceLines: []}))])),
    use('t4', 'Bash'), result('t4', 'Output saved: minions-captures/20261212-abc123.stdout. ' + receipt('cccccccc-0000-4000-8000-000000000003')),
    use('t5', 'mcp__other__delegate'), result('t5', receipt('dddddddd-0000-4000-8000-000000000004'))]);
  const ledger = await collect(file);
  assert.deepEqual(ledger.delegations.map(d => [d.delegationId.slice(0, 8), d.turn, d.status]),
    [['aaaaaaaa', 1, 'completed'], ['aaaaaaaa', 2, 'completed'], ['bbbbbbbb', 1, 'unavailable']], 'only Minions worker tools count');
  assert.deepEqual(ledger.captures, ['minions-captures/20261212-abc123.stdout']);
  const text = formatLedger(ledger);
  assert.match(text.split('\n')[0], /^- capture minions-captures\/20261212-abc123\.stdout$/, 'newest first');
  assert.match(text, /aaaaaaaa-0000-4000-8000-000000000001 turn 2 · completed · opencode\/nemotron · cites src\/app\.js:42/);
  assert.match(text, /bbbbbbbb-0000-4000-8000-000000000002 turn 1 · unavailable · "build\.log:3 ERROR E5194"$/m, 'no model or citations when none were served');
});

test('PreCompact asks the summary to keep the references; SessionStart restores them only after compaction', async t => {
  const dir = await temp(t);
  const transcript_path = await transcript(dir, [use('t1', 'mcp__free-sidekick__delegate'), result('t1', receipt('aaaaaaaa-0000-4000-8000-000000000001'))]);
  const pre = await hookOutput({hook_event_name: 'PreCompact', trigger: 'auto', transcript_path});
  assert.match(pre, /^In the summary, keep these Minions references verbatim/);
  assert.match(pre, /aaaaaaaa-0000-4000-8000-000000000001 turn 1/);
  const after = JSON.parse(await hookOutput({hook_event_name: 'SessionStart', source: 'compact', transcript_path}));
  assert.equal(after.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(after.hookSpecificOutput.additionalContext, /cites build\.log:3/);
  for (const source of ['startup', 'resume', 'clear']) assert.equal(await hookOutput({hook_event_name: 'SessionStart', source, transcript_path}), '');
  assert.equal(await hookOutput({hook_event_name: 'PostToolUse', transcript_path}), '');
});

test('a chat without Minions activity adds nothing', async t => {
  const dir = await temp(t);
  const transcript_path = await transcript(dir, [use('t1', 'Read'), result('t1', 'hello')]);
  assert.equal(await hookOutput({hook_event_name: 'PreCompact', transcript_path}), '');
});

test('when the transcript is not on disk yet, the chat receipts supply IDs without setup checks', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'observations.ndjson');
  const row = (sessionId, delegationId, extra = {}) => JSON.stringify({time: new Date().toISOString(), sessionId, route: 'r', model: 'm1', delegationId, turn: 1, ...extra});
  await writeFile(memory, [row('chat-A', 'setup-1', {purpose: 'setup'}), row('chat-A', 'work-1', {kind: 'route_start'}), row('chat-A', 'work-1'), row('chat-B', 'other-1')].join('\n') + '\n');
  const run = spawnSync(process.execPath, [script], {input: JSON.stringify({hook_event_name: 'PreCompact', session_id: 'chat-A', transcript_path: path.join(dir, 'missing.jsonl')}),
    env: {...process.env, SIDEKICK_MEMORY: memory}, encoding: 'utf8'});
  assert.equal(run.status, 0);
  assert.match(run.stdout, /- work-1 turn 1 · completed · m1/);
  assert.doesNotMatch(run.stdout, /setup-1|other-1/);
});

test('the hook output stays under the context cap and never fails compaction', async t => {
  const dir = await temp(t);
  const entries = [];
  for (let i = 0; i < 60; i++) {
    entries.push(use('t' + i, 'mcp__free-sidekick__delegate'),
      result('t' + i, receipt(`${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`, {answer: 'x'.repeat(400)})));
  }
  const transcript_path = await transcript(dir, entries);
  const out = await hookOutput({hook_event_name: 'PreCompact', transcript_path});
  assert.ok(out.length < 10000, `output is ${out.length} characters`);
  assert.match(out, /00000059-/, 'the newest delegation is kept');
  for (const input of ['', 'not json', JSON.stringify({hook_event_name: 'PreCompact'})]) {
    const run = spawnSync(process.execPath, [script], {input, encoding: 'utf8', env: {...process.env, SIDEKICK_MEMORY: path.join(dir, 'none.ndjson')}});
    assert.equal(run.status, 0);
    assert.equal(run.stdout, '');
  }
});

test('hooks claude compact prints PreCompact and SessionStart(compact) entries for the ledger script', () => {
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'hooks', 'claude', 'compact'], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const {hooks} = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(hooks).sort(), ['PreCompact', 'SessionStart']);
  assert.equal(hooks.SessionStart[0].matcher, 'compact');
  assert.equal(hooks.PreCompact[0].hooks[0].args[0], script);
});
