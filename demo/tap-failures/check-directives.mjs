import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

test('closing directives suppress their own subtree and preserve sibling line numbers', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tap-failures-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'results.tap');
  const helper = fileURLToPath(new URL('./report.mjs', import.meta.url));
  for (const directive of ['TODO', 'SKIP']) {
    for (const siblingFails of [false, true]) {
      writeFileSync(file, [
        'TAP version 14', '# Subtest: first', '    not ok 1 - duplicate', '    1..1',
        'not ok 1 - first # ' + directive, (siblingFails ? 'not ok' : 'ok') + ' 2 - duplicate', '1..2'
      ].join('\r\n'));
      const run = spawnSync(process.execPath, [helper,file], {encoding:'utf8'});
      assert.equal(run.status, 0, run.stderr);
      const report = JSON.parse(run.stdout);
      assert.equal(report.state, siblingFails ? 'failed' : 'passed');
      assert.deepEqual(report.failures, siblingFails ? [{path:['duplicate'],line:6}] : []);
    }
  }
});
