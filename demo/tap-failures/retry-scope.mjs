import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const workspace = mkdtempSync(path.join(tmpdir(), 'minions-retry-scope-'));
try {
  writeFileSync(path.join(workspace, 'checks.test.mjs'), `
import assert from 'node:assert/strict';
import {appendFileSync, existsSync} from 'node:fs';
import test from 'node:test';

test('configuration is usable', () => {
  appendFileSync('executed.txt', 'configuration\\n');
  assert.equal(existsSync('broken-config'), false);
});
test('service is available', () => {
  appendFileSync('executed.txt', 'service\\n');
  assert.equal(existsSync('ready'), true);
});
`);
  function run(label, useRetryState, expectedExit, expectedBodies) {
    const trace = path.join(workspace, 'executed.txt');
    writeFileSync(trace, '');
    const args = ['--test', '--test-reporter=tap'];
    if (useRetryState) args.push('--test-rerun-failures=retry.json');
    const result = spawnSync(process.execPath, [...args, 'checks.test.mjs'], {cwd:workspace, encoding:'utf8'});
    if (result.error) throw result.error;
    assert.equal(result.status, expectedExit, result.stderr || result.stdout);
    const executed = readFileSync(trace, 'utf8').trim().split('\n');
    assert.deepEqual(executed, expectedBodies);
    const points = result.stdout.split(/\r?\n/).filter(line => /^(not ok|ok) \d+ - /.test(line));
    console.log(JSON.stringify({label, exit:result.status, executed, points}));
  }

  run('initial', true, 1, ['configuration', 'service']);
  writeFileSync(path.join(workspace, 'ready'), '');
  writeFileSync(path.join(workspace, 'broken-config'), '');
  run('retry', true, 0, ['service']);
  run('full', false, 1, ['configuration', 'service']);
} finally {
  rmSync(workspace, {recursive:true, force:true});
}
