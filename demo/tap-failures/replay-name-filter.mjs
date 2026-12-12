import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const directory = mkdtempSync(path.join(tmpdir(), 'minions-tap-filter-'));
const marker = path.join(directory, 'executed.txt');
try {
  writeFileSync(path.join(directory, 'billing.test.mjs'), `import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
test('tax total', () => { appendFileSync('executed.txt', 'tax'); assert.equal(2, 2); });
test('refund total', () => { appendFileSync('executed.txt', 'refund'); assert.equal(3, 4); });
`);
  for (const [name, status, body, row] of [
    ['tax total', 0, 'tax', 'ok 1 - tax total'],
    ['refund total', 1, 'refund', 'not ok 1 - refund total'],
    ['refnud total', 0, '', 'ok 1 - billing.test.mjs']
  ]) {
    rmSync(marker, {force:true});
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap',
      '--test-name-pattern=^' + name + '$', 'billing.test.mjs'], {cwd:directory, encoding:'utf8'});
    if (result.error) throw result.error;
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', body);
    assert.ok(result.stdout.split(/\r?\n/).includes(row), result.stdout);
    console.log(`${name}: exit ${status}, ${row}, body executed: ${body || 'none'}`);
  }
} finally {
  rmSync(directory, {recursive:true, force:true});
}
