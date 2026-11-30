import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const trial = JSON.parse(readFileSync(new URL('./receipts/ragtruth-summary.json', import.meta.url)));
const source = process.argv[2] && new Map(readFileSync(process.argv[2], 'utf8').trim()
  .split(/\r?\n/).map(line => { const row = JSON.parse(line); return [String(row.id), row]; }));
let caught = 0, missed = 0, extra = 0, clean = 0;
for (const batch of trial.batches) {
  const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(batch.answer.trim());
  const pairs = JSON.parse(fence ? fence[1] : batch.answer);
  assert.ok(pairs.every(pair => Array.isArray(pair) && pair.length === 2 && [0, 1].includes(pair[1])));
  const predictions = new Map(pairs);
  assert.equal(predictions.size, pairs.length);
  assert.deepEqual([...predictions.keys()].sort(), batch.rows.map(r => r.id).sort());
  for (const row of batch.rows) {
    if (source) {
      const original = source.get(row.id);
      assert.equal(original.source_id, batch.source);
      assert.equal(original.split, 'test');
      assert.equal(original.quality, 'good');
      assert.equal(original.labels.length > 0, row.flag);
    }
    if (row.flag && predictions.get(row.id)) caught++;
    else if (row.flag) missed++;
    else if (predictions.get(row.id)) extra++;
    else clean++;
  }
}
console.log({caught, missed, extra, clean, correct: caught + clean, alwaysAcceptCorrect: extra + clean});
