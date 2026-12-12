import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const text = readFileSync(path.join(root, 'agents', 'log-reader.md'), 'utf8').replace(/\r\n/g, '\n');
const [, front, body] = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
const field = name => front.match(new RegExp('^' + name + ': (.+)$', 'm'))?.[1];

test('the log-reader agent is read-only, cheap, and can reach the delegate tool under both server names', () => {
  assert.equal(field('name'), 'log-reader');
  assert.equal(field('model'), 'haiku');
  const tools = field('tools').split(',').map(t => t.trim());
  for (const prefix of ['mcp__plugin_free-sidekick_free-sidekick__', 'mcp__free-sidekick__'])
    assert.ok(tools.includes(prefix + 'delegate'), prefix);
  for (const writer of ['Edit', 'Write', 'Bash', 'PowerShell', 'NotebookEdit', 'Agent']) assert.ok(!tools.includes(writer), writer);
  assert.match(body, /Verify every cited line with Read/);
});

test('the agent ships in the npm package', () => {
  assert.ok(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).files.includes('agents/'));
});
