import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const trial = JSON.parse(readFileSync(new URL('./receipts/chartqa-pilot.json', import.meta.url)));
let exact = 0, total = 0;
for (const batch of trial.batches) {
  const text = batch.answer.trim();
  const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(text);
  const pairs = JSON.parse(fence ? fence[1] : text);
  assert.deepEqual(pairs.map(([id]) => id).sort(), batch.rows.map(row => row.id).sort());
  const byId = new Map(pairs);
  for (const row of batch.rows) {
    const answer = byId.get(row.id);
    assert.equal(typeof answer, 'string');
    if (row.labels.includes(answer)) exact++;
    else console.log(row.id, {answer, labels: row.labels});
    total++;
  }
}
console.log({exact, total});
