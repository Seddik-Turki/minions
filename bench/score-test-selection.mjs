import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const receipt = JSON.parse(readFileSync(new URL('./receipts/test-selection.json', import.meta.url)));
const tests = [...receipt.inventory.matchAll(/^(T\d+) [^:]+: (\d+), (null|-?\d+), (\d+) => (\d+)$/gm)]
  .map(([, id, attempt, hint, cap, expected]) => ({
    id, attempt: Number(attempt), hint: JSON.parse(hint), cap: Number(cap), expected: Number(expected),
  }));
assert.equal(tests.length, 6);

function retryDelay({ attempt, hint, cap }, change) {
  const computed = change === 'M3' ? 100 * (attempt + 1) : 100 * 2 ** attempt;
  let value = computed;
  if (hint !== null && (change === 'M5' || (change === 'M2' ? hint > 0 : hint >= 0))) {
    value = change === 'M4' ? Math.min(hint, computed) : hint;
  }
  return change === 'M1' ? value : Math.min(cap, value);
}

for (const test of tests) assert.equal(retryDelay(test), test.expected, test.id);
const picks = JSON.parse(receipt.workerAnswer.replace(/^```json\s*|\s*```$/g, ''));
let hits = 0;
for (const change of ['M1', 'M2', 'M3', 'M4', 'M5']) {
  const detecting = tests.filter(test => retryDelay(test, change) !== test.expected);
  assert.ok(detecting.length, change);
  const hit = detecting.some(test => test.id === picks[change]);
  if (hit) hits++;
  console.log(change, 'pick', picks[change], 'detecting tests', detecting.map(test => test.id).join(','));
}
console.log(hits + '/5 first picks detected the change');
