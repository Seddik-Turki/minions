import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const receipt = JSON.parse(await readFile(new URL('../retry-delay-pilot.json', import.meta.url), 'utf8'));
const files = ['retry.cjs', 'units.cjs'];
const sources = await Promise.all(files.map(file => readFile(new URL(file, import.meta.url), 'utf8')));
const callerFix = ['return schedule(callback, delayMicroseconds(delayMs));', 'return schedule(callback, delayMs);'];
const helperFix = ['return milliseconds * 1000;', 'return milliseconds;'];
const scratch = await mkdtemp(path.join(tmpdir(), 'minions-timer-replay-'));
try {
  for (const arm of ['original', 'direct', 'native', 'free']) {
    const copies = [...sources];
    if (arm !== 'original') {
      const matches = receipt.filter(entry => entry.run.endsWith('sidekick-controlled-' + arm + '.jsonl'));
      assert.equal(matches.length, 1);
      const [first, ...later] = matches[0].results;
      const answer = first.answer;
      const hostTokens = first.inputTokens + first.outputTokens;
      const attempts = first.calls.flatMap(call => call.workerReceipts ?? []).flatMap(r => r.attempts);
      assert.ok(attempts.every(a => a.usageComplete === true), 'Incomplete saved worker usage');
      const workerTokens = attempts.reduce((sum, a) => sum + a.inputTokens + a.outputTokens, 0);
      console.log(`${arm} first substantive result: ${hostTokens} host tokens, ${workerTokens} reported free-worker tokens`);
      if (later.length) {
        const laterTokens = later.reduce((sum, r) => sum + r.inputTokens + r.outputTokens, 0);
        console.log(`${arm} later results: ${laterTokens} additional host tokens`);
      }
      const index = arm === 'native' ? 1 : 0;
      const [before, after] = index === 1 ? helperFix : callerFix;
      assert.ok(answer.includes(after), 'Expected the saved proposal for ' + arm);
      assert.equal(copies[index].split(before).length, 2, 'Expected one fixture edit site');
      copies[index] = copies[index].replace(before, after);
    }
    const dir = path.join(scratch, arm);
    await mkdir(dir);
    await Promise.all(files.map((file, i) => writeFile(path.join(dir, file), copies[i])));
    const require = createRequire(path.join(dir, 'replay.cjs'));
    const observed = require('./retry.cjs').scheduleRetry(() => {}, 25, (_, ms) => ms);
    const converted = require('./units.cjs').delayMicroseconds(25);
    assert.equal(observed, arm === 'original' ? 25000 : 25);
    assert.equal(converted, arm === 'native' ? 25 : 25000);
    console.log(`${arm}: timer received ${observed} ms; helper returned ${converted} microseconds`);
  }
} finally {
  await rm(scratch, {recursive: true, force: true});
}
