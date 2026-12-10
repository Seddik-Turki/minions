import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const trial = JSON.parse(readFileSync(new URL('./receipts/config-precedence.json', import.meta.url)));
const expected = {};
const lines = trial.input.split('\n');
for (const [index, line] of lines.slice(1).entries()) {
  const separator = line.indexOf(':');
  const layer = line.slice(0, separator);
  const assignments = JSON.parse(line.slice(separator + 1));
  for (const [key, value] of Object.entries(assignments)) {
    if (value === null || (layer === 'file' && key === 'ownerTag')) continue;
    expected[key] = [value, layer, index + 2];
  }
}
const [initial, correction] = trial.runs.map(({answer}) => {
  const fence = /^```json\r?\n([\s\S]*)\r?\n```$/.exec(answer.trim());
  return JSON.parse(fence ? fence[1] : answer);
});
assert.equal(Object.keys(expected).length, 10);
const missing = Object.keys(expected).filter(key => !Object.hasOwn(initial, key));
assert.deepEqual(missing, ['ownerTag']);
for (const [key, tuple] of Object.entries(initial)) assert.deepEqual(tuple, expected[key]);
assert.deepEqual(Object.keys(correction), missing);
assert.deepEqual({...initial, ...correction}, expected);
console.log('First answer: 9/10 exact tuples. After targeted correction: 10/10.');
