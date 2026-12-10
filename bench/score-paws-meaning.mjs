import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const filename = process.argv.includes('--replication') ? 'paws-meaning-replication.json' : 'paws-meaning.json';
const trial = JSON.parse(readFileSync(new URL('./receipts/' + filename, import.meta.url)));
async function verifySource(offset, expectedRows) {
  const params = new URLSearchParams({
    dataset: 'google-research-datasets/paws', config: trial.config, split: trial.split,
    offset: String(offset), length: String(expectedRows.length)
  });
  const response = await fetch('https://datasets-server.huggingface.co/rows?' + params);
  if (!response.ok) throw Error('Dataset returned HTTP ' + response.status);
  const { rows } = await response.json();
  const words = text => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).sort().join(' ');
  assert.deepEqual(rows.map(({row}) => ({
    id: row.id, label: row.label, sameWordMultiset: words(row.sentence1) === words(row.sentence2)
  })), expectedRows);
}
if (process.argv.includes('--verify-source')) {
  if (trial.offset !== undefined) {
    await verifySource(trial.offset, trial.rows);
  } else {
    for (const batch of trial.batches) {
      await verifySource(batch.offset, trial.rows.filter(row => batch.ids.includes(row.id)));
    }
  }
}
assert.equal(new Set(trial.rows.map(row => row.id)).size, trial.length);
assert.equal(trial.rows.length, trial.length);
assert.deepEqual(trial.batches.flatMap(batch => batch.ids), trial.rows.map(row => row.id));
let falseEquivalences = 0;
let falseChanges = 0;
for (const batch of trial.batches) {
  const fenced = /^```json\s*([\s\S]*?)\s*```$/.exec(batch.answer.trim());
  const predictions = JSON.parse(fenced ? fenced[1] : batch.answer);
  assert.deepEqual(Object.keys(predictions).sort(), batch.ids.map(String).sort());
  for (const id of batch.ids) {
    const prediction = predictions[id];
    assert.ok(prediction === 0 || prediction === 1);
    const truth = trial.rows.find(row => row.id === id).label;
    if (prediction !== truth && prediction === 1) falseEquivalences++;
    if (prediction !== truth && prediction === 0) falseChanges++;
  }
}
console.log('Pairs:', trial.length, 'worker correct:', trial.length - falseEquivalences - falseChanges,
  'false equivalences:', falseEquivalences, 'false changes:', falseChanges);
console.log('Word multiset equality correct:', trial.rows.filter(row => Number(row.sameWordMultiset) === row.label).length);
