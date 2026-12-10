import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const trial = JSON.parse(readFileSync(new URL('./receipts/pooled-latency.json', import.meta.url)));
const expand = bins => bins.flatMap(([ms, count]) => Array(count).fill(ms));
function p95(samples) {
  return samples.toSorted((a, b) => a - b)[Math.ceil(0.95 * samples.length) - 1];
}

const decisions = new Set();
for (const example of trial.verifiedExamples) {
  const alpha = expand(example.alpha);
  const beta = expand(example.beta);
  assert.deepEqual([alpha.length, p95(alpha), beta.length, p95(beta)], [100, 10, 100, 100]);
  const pooled = p95([...alpha, ...beta]);
  assert.equal(pooled, example.pooledP95);
  decisions.add(pooled <= 60);
  console.log('Pooled p95:', pooled, 'ms');
}
assert.equal(decisions.size, 2);

// Realize both extremes in each interval between successive inclusive buckets.
// Place its requests at the earliest integer millisecond or at the upper edge.
const histogram = trial.histogramTrial;
const expectedDecisions = ['PASS', 'FAIL', 'UNKNOWN', 'PASS', 'FAIL'];
for (const [index, [window, buckets]] of histogram.cases.entries()) {
  const counts = [];
  for (const earliest of [false, true]) {
    const pooled = [];
    for (const column of [1, 2]) {
      let previousBound = -1;
      let previousCount = 0;
      for (const row of [...buckets, [1000, 100, 100]]) {
        const count = row[column] - previousCount;
        assert.ok(count >= 0 && row[0] > previousBound);
        pooled.push(...Array(count).fill(earliest ? previousBound + 1 : row[0]));
        previousBound = row[0];
        previousCount = row[column];
      }
    }
    const withinTarget = pooled.filter(ms => ms <= 60).length;
    assert.equal(p95(pooled) <= 60, withinTarget >= 190);
    counts.push(withinTarget);
  }
  assert.deepEqual([window, ...counts], histogram.bounds[index]);
  const [lower, upper] = counts;
  const outcome = lower >= 190 ? 'PASS' : upper < 190 ? 'FAIL' : 'UNKNOWN';
  assert.equal(outcome, expectedDecisions[index]);
  console.log(window, lower, upper, outcome);
}
