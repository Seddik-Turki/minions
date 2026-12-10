import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = JSON.parse(readFileSync(new URL('./receipts/git-mailmap.json', import.meta.url)));
const cwd = mkdtempSync(join(tmpdir(), 'minions-mailmap-'));
try {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(cwd, 'unused'), GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['init', '--quiet'], { cwd, env });
  writeFileSync(join(cwd, '.mailmap'), fixture.mailmap.join('\n') + '\n');
  const contacts = execFileSync('git', ['check-mailmap', '--stdin'], {
    cwd, env, encoding: 'utf8', input: fixture.authors.join('\n') + '\n'
  }).trimEnd().split(/\r?\n/);
  assert.equal(contacts.length, fixture.authors.length);
  const counts = {};
  for (const contact of contacts) {
    const [, email] = /<([^>]+)>$/.exec(contact);
    counts[email] = (counts[email] ?? 0) + 1;
  }
  const match = /^```json\s*([\s\S]+?)\s*```$/.exec(fixture.answer);
  assert.deepEqual(JSON.parse(match ? match[1] : fixture.answer), counts);
  console.log('Worker matches git check-mailmap:', counts);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
