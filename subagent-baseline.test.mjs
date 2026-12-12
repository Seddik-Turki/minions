import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {measureTranscript} from './bin/subagent-baseline.mjs';
import {usageSummary, formatUsage} from './usage.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(root, 'bin', 'subagent-baseline.mjs');
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-baseline-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const row = (id, usage, content = [], time = '2026-12-12T06:00:00.000Z') =>
  JSON.stringify({type: 'assistant', timestamp: time, message: {id, model: 'claude-sonnet-5-5', usage, content}});

async function transcript(dir) {
  const file = path.join(dir, 'agent.jsonl');
  await writeFile(file, [
    JSON.stringify({type: 'user', timestamp: '2026-12-12T06:00:00.000Z', message: {content: 'SECRET PROMPT find the error in private.log'}}),
    // One message written over two rows: only its final usage counts.
    row('m1', {input_tokens: 3, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 1}),
    row('m1', {input_tokens: 3, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 40},
      [{type: 'tool_use', name: 'Grep', input: {pattern: 'SECRET', path: 'private.log'}}]),
    'not json',
    row('m2', {input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 500, output_tokens: 20},
      [{type: 'text', text: 'SECRET ANSWER line 7'}], '2026-12-12T06:00:04.000Z')].join('\n') + '\n');
  return file;
}

test('the transcript is measured per message, counting only final usage and tool names', async t => {
  const m = await measureTranscript(await transcript(await temp(t)));
  assert.equal(m.modelCalls, 2);
  assert.deepEqual(m.tokens, {input: 5, cacheWrite: 100, cacheRead: 500, output: 60});
  assert.deepEqual(m.toolCalls, {Grep: 1});
  assert.equal(m.model, 'claude-sonnet-5-5');
  assert.equal(m.durationMs, 4000);
});

test('the hook appends counts only, beside the receipts, and never prints', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'mem', 'observations.ndjson');
  const event = {hook_event_name: 'SubagentStop', session_id: 'chat-1', agent_id: 'agent-raw-id', agent_type: 'Explore',
    agent_transcript_path: await transcript(dir), last_assistant_message: 'SECRET ANSWER line 7'};
  const run = spawnSync(process.execPath, [script, '--memory', memory], {input: JSON.stringify(event), encoding: 'utf8'});
  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  const text = await readFile(path.join(dir, 'mem', 'native-subagents.ndjson'), 'utf8');
  assert.doesNotMatch(text, /SECRET|private\.log|agent-raw-id/);
  const entry = JSON.parse(text);
  assert.equal(entry.kind, 'native_subagent');
  assert.equal(entry.agentType, 'Explore');
  assert.equal(entry.sessionId, 'chat-1');
  assert.equal(existsSync(memory), false, 'the routing history file is not touched');
});

test('other events, missing or relative transcripts and bad input record nothing and exit 0', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'observations.ndjson');
  for (const input of [JSON.stringify({hook_event_name: 'Stop'}),
    JSON.stringify({hook_event_name: 'SubagentStop', agent_transcript_path: 'relative.jsonl'}),
    JSON.stringify({hook_event_name: 'SubagentStop', agent_transcript_path: path.join(dir, 'missing.jsonl')}), 'not json']) {
    const run = spawnSync(process.execPath, [script, '--memory', memory], {input, encoding: 'utf8'});
    assert.equal(run.status, 0);
  }
  assert.equal(existsSync(path.join(dir, 'native-subagents.ndjson')), false);
});

test('usage reports native subagents for the chat as Claude usage, apart from delegations', async t => {
  const dir = await temp(t);
  const memory = path.join(dir, 'observations.ndjson');
  const entry = (sessionId, agentType) => JSON.stringify({time: '2026-12-12T06:00:00.000Z', kind: 'native_subagent', sessionId, agentType,
    modelCalls: 3, tokens: {input: 6, cacheWrite: 12436, cacheRead: 61300, output: 387}});
  await writeFile(path.join(dir, 'native-subagents.ndjson'), [entry('chat-1', 'Explore'), entry('chat-2', 'Plan')].join('\n') + '\n');
  const report = await usageSummary({workspace: dir, memory, sessionId: 'chat-1', since: 'session', now: Date.parse('2026-12-12T07:00:00Z')});
  const n = report.periods.session.measured.nativeSubagents;
  assert.equal(report.periods.session.measured.delegations, 0);
  assert.deepEqual([n.runs, n.modelCalls, n.inputTokens, n.cacheReadTokens, n.outputTokens], [1, 3, 73742, 61300, 387]);
  assert.deepEqual(n.byType.map(t => t.agentType), ['Explore']);
  assert.equal(report.periods.all.measured.nativeSubagents.runs, 2);
  assert.match(formatUsage(report), /Native subagents \(Claude usage, for comparison\): 1 runs · 3 model calls · 73742 input tokens \(61300 cache reads\) \/ 387 output · Explore 1/);
});

test('hooks claude baseline installs one SubagentStop handler', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'settings.json');
  const run = spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'hooks', 'claude', 'baseline', '--install', '--settings', file], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const {hooks} = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(hooks), ['SubagentStop']);
  assert.equal(path.basename(hooks.SubagentStop[0].hooks[0].args[0]), 'subagent-baseline.mjs');
});
