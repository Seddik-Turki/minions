import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, readdir, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {planMcp} from './bin/capture-output.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(root, 'bin', 'capture-mcp.mjs');
const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'minions-mcpcap-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 5})); return dir; };
const big = (lines = 1200) => Array.from({length: lines}, (_, i) => i === 300 ? 'ERROR: synthetic failure in shard 7' : `info line ${i + 1} ok`).join('\n');
const event = (extra = {}) => ({hook_event_name: 'PostToolUse', session_id: 'chat-1', tool_name: 'mcp__ide__getDiagnostics',
  mcp_server: {name: 'ide'}, tool_input: {}, tool_response: [{type: 'text', text: big()}], ...extra});
const run = (dir, input, args = []) => spawnSync(process.execPath, [script, ...args], {input: typeof input === 'string' ? input : JSON.stringify(input),
  encoding: 'utf8', env: {...process.env, MINIONS_CAPTURE_ROOT: dir, CLAUDE_PROJECT_DIR: ''}});

test('a large text MCP result is saved verbatim and replaced by a same-shaped receipt', async t => {
  const dir = await temp(t);
  const original = event();
  const out = run(dir, original);
  assert.equal(out.status, 0);
  const updated = JSON.parse(out.stdout).hookSpecificOutput.updatedToolOutput;
  assert.equal(updated.length, 1);
  assert.equal(updated[0].type, 'text');
  const text = updated[0].text;
  assert.match(text, /^\[minions capture\] \d+ bytes of MCP output from ide getDiagnostics in local capture\./);
  assert.match(text, /--- earlier line 301 ---\nERROR: synthetic failure in shard 7/);
  assert.match(text, /info line 1200 ok/);
  const saved = text.match(/saved: (minions-captures\/\S+\.stdout)/)[1];
  assert.equal(await readFile(path.join(dir, saved), 'utf8'), original.tool_response[0].text);
  const usage = JSON.parse(await readFile(path.join(dir, saved.replace(/\.stdout$/, '.usage.json')), 'utf8'));
  assert.equal(usage.source, 'mcp');
  assert.ok(usage.replacementBytes < usage.originalBytes / 5);
});

test('small, image, mixed, Minions-own, subagent and other-event results are left untouched', async t => {
  const dir = await temp(t);
  for (const input of [
    event({tool_response: [{type: 'text', text: 'short'}]}),
    event({tool_response: [{type: 'image', data: 'AAAA', mimeType: 'image/png'}]}),
    event({tool_response: [{type: 'text', text: big()}, {type: 'image', data: 'AAAA', mimeType: 'image/png'}]}),
    event({tool_response: [{type: 'text', text: big(), annotations: {audience: ['user']}}]}),
    event({tool_response: 'Error: result exceeds maximum allowed tokens. Output has been saved to x'}),
    event({tool_name: 'mcp__free-sidekick__delegate', mcp_server: {name: 'free-sidekick'}}),
    event({tool_name: 'mcp__plugin_free-sidekick_free-sidekick__delegate', mcp_server: {name: 'plugin_free-sidekick_free-sidekick'}}),
    event({agent_id: 'sub-1', agent_type: 'Explore'}),
    event({hook_event_name: 'PostToolUseFailure'}),
    event({tool_name: 'Bash'})]) {
    const out = run(dir, input);
    assert.equal(out.status, 0);
    assert.equal(out.stdout, '', JSON.stringify(input).slice(0, 120));
  }
  assert.deepEqual((await readdir(dir)).filter(name => name !== 'minions-captures'), []);
});

test('--servers limits capture to the named servers', async t => {
  const dir = await temp(t);
  assert.equal(run(dir, event(), ['--servers', 'chrome,db']).stdout, '');
  assert.notEqual(run(dir, event(), ['--servers', 'chrome,ide']).stdout, '');
  assert.equal(planMcp(event({mcp_server: undefined}), {servers: ['ide']})?.server, 'ide', 'the server name falls back to the tool name');
});

test('an unsafe or missing capture root and bad input never fail the tool call', async t => {
  const dir = await temp(t);
  const file = path.join(dir, 'not-a-dir');
  await writeFile(file, 'x');
  for (const [rootDir, input] of [[file, event()], [path.join(dir, 'missing'), event()], [dir, 'not json'], [dir, '']]) {
    const out = run(rootDir, input);
    assert.equal(out.status, 0);
    assert.equal(out.stdout, '');
  }
});

test('hooks claude mcp installs a capture-mcp handler that coexists with combined', async t => {
  const dir = await temp(t);
  const settings = path.join(dir, 'settings.json');
  const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'bin', 'free-sidekick.mjs'), 'hooks', 'claude', ...args, '--settings', settings], {encoding: 'utf8'});
  assert.equal(cli('combined', '--install').status, 0);
  assert.equal(cli('mcp', '--install', '--servers', 'ide,chrome').status, 0);
  const groups = JSON.parse(await readFile(settings, 'utf8')).hooks.PostToolUse;
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[1].hooks[0].args.slice(1), ['--servers', 'ide,chrome']);
  assert.equal(path.basename(groups[1].hooks[0].args[0]), 'capture-mcp.mjs');
  assert.equal(cli('capture', '--install', '--servers', 'ide').status, 1, '--servers is only for mcp');
  assert.equal(cli('mcp', '--install', '--servers', 'bad name;rm').status, 1);
  assert.equal(groups[1].matcher, '^mcp__(plugin_[A-Za-z0-9_.-]+_)?(ide|chrome)__.*', 'the hook runs only for the named servers');
  const before = await readFile(settings, 'utf8');
  const unnamed = cli('mcp', '--install');
  assert.equal(unnamed.status, 1, 'capture of every MCP server is never installed by default');
  assert.match(unnamed.stderr, /--servers/);
  assert.equal(await readFile(settings, 'utf8'), before);
});
