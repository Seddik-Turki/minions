import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function receipt(name) {
  return JSON.parse(readFileSync(new URL('./receipts/' + name, import.meta.url)));
}
function labels(batch) {
  const text = batch.answer.trim();
  const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(text);
  const values = JSON.parse(fence ? fence[1] : text);
  if (!values || Array.isArray(values) || typeof values !== 'object') return null;
  if (Object.keys(values).length !== batch.ids.length) return null;
  return batch.ids.every(id => values[id] === 0 || values[id] === 1) ? values : null;
}
const trial = receipt('paws-second-review.json');
const base = receipt(trial.baseReceipt);
const selected = [];
for (const batch of base.batches) {
  const values = labels(batch);
  assert.ok(values);
  selected.push(...batch.ids.filter(id => values[id] === 1));
}
assert.deepEqual(trial.batches.flatMap(batch => batch.ids), selected);
const truth = new Map(base.rows.map(row => [row.id, row.label]));
let recovered = 0;
let extraAlarms = 0;
let retries = 0;
for (const batch of trial.batches) {
  let values = labels(batch);
  if (values === null) {
    assert.deepEqual(trial.retry.ids, batch.ids);
    values = labels(trial.retry);
    retries++;
  }
  assert.ok(values);
  for (const id of batch.ids.filter(id => values[id] === 0)) {
    if (truth.get(id) === 0) recovered++;
    else extraAlarms++;
  }
}
assert.equal(retries, 1);
console.log({reviewed: selected.length, recovered, extraAlarms, retries});
const attempts = [...trial.batches, trial.retry];
console.log('Worker tokens including invalid attempt:', attempts.reduce((n, b) => n + b.inputTokens, 0),
  'input,', attempts.reduce((n, b) => n + b.outputTokens, 0), 'output.');
