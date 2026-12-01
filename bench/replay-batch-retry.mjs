import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const fixture = JSON.parse(readFileSync(new URL('./receipts/batch-retry.json', import.meta.url)));
const validator = fileURLToPath(new URL('../skills/free-sidekick/validate-batch.mjs', import.meta.url));
const expected = fixture.jobs.map(job => [job.id, Number(job.final !== 0)]);
const retained = expected.filter(([id]) => !fixture.missing.includes(id));
const dir = mkdtempSync(join(tmpdir(), 'minions-retry-replay-'));
try {
  writeFileSync(join(dir, 'spec.json'), JSON.stringify({ids: expected.map(([id]) => id), labels: [0, 1]}));
  writeFileSync(join(dir, 'retained.json'), JSON.stringify(retained));
  for (const run of fixture.runs) {
    writeFileSync(join(dir, 'reply.txt'), run.answer);
    const args = run.arm === 'partial' ? ['--merge', 'spec.json', 'retained.json'] : ['spec.json'];
    const result = spawnSync(process.execPath, [validator, ...args, 'reply.txt'], {cwd: dir, encoding: 'utf8'});
    if (run.expectedOutcome === 'invalid_json') {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /JSON/);
      console.log(run.arm, 'invalid JSON', run.inputTokens + run.outputTokens + ' worker tokens');
      continue;
    }
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected);
    console.log(run.arm, expected.length + ' correct', run.inputTokens + run.outputTokens + ' worker tokens');
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
