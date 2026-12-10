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

const tables = trial.transcription.map(run => {
  const fence = /^```json\s*([\s\S]*?)\s*```$/.exec(run.answer.trim());
  const table = JSON.parse(fence ? fence[1] : run.answer);
  assert.deepEqual(table, run.verifiedFromImage);
  return new Map(table.values);
});
const [foods, countries, survey] = tables;
const answers = [
  String(foods.size), (foods.get('Lamb') - foods.get('Corn')).toFixed(2),
  String(countries.size), countries.get('Madagascar') > countries.get('Fiji') ? 'Yes' : 'No',
  String(Math.min(...survey.values())), String(survey.get('2016 active') - survey.get('2015 active'))
];
assert.deepEqual(answers, trial.batches.flatMap(batch => batch.rows.map(row => row.labels[0])));
console.log('Verified labels and values:', tables.reduce((n, t) => n + t.size, 0));
console.log('Locally derived:', answers, '(last difference in percentage points)');
