import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('a task that names a project file but supplies no inputs is rejected before any worker runs', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'minions-inputs-'));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 5}));
  writeFileSync(path.join(dir, 'service.log'), 'line\n');
  writeFileSync(path.join(dir, 'offline.mjs'), "globalThis.fetch = async () => { throw Error('network used'); };");
  const script = `const {delegate} = await import(${JSON.stringify(pathToFileURL(path.join(root, 'worker.mjs')).href)});
const r = await delegate({task: 'What caused the slowdown in service.log?', nativeFallback: false}).then(() => 'ran', e => e.message);
console.log(r);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: dir, encoding: 'utf8', timeout: 60000,
    env: {...process.env, SIDEKICK_ROOT: dir, SIDEKICK_MEMORY: path.join(dir, 'obs.ndjson'), SIDEKICK_OPENCODE_CLI: '0',
      NODE_OPTIONS: '--import=' + pathToFileURL(path.join(dir, 'offline.mjs')).href}});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /names service\.log but files is empty/);
});
