import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const bytes = readFileSync(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '5019ffd530751a741900c849c0e010332f142a3612234639bd200b82138a87db');
const forms = ['NFC', 'NFD', 'NFKC', 'NFKD'];
let rows = 0;
let differentKeys = 0;
for (const line of bytes.toString('utf8').split(/\r?\n/)) {
  const data = line.split('#', 1)[0].trim();
  if (!data || data.startsWith('@')) continue;
  const [input, ...expected] = data.split(';').slice(0, 5).map(field =>
    String.fromCodePoint(...field.trim().split(/\s+/).map(point => parseInt(point, 16))));
  for (const [i, form] of forms.entries()) assert.equal(input.normalize(form), expected[i]);
  rows++;
  if (expected[0] !== expected[2]) differentKeys++;
}
console.log({rows, differentKeys, unicode: process.versions.unicode});
for (const [left, right] of [['\u00e9', 'e\u0301'], ['\u2460', '1'], ['\ufb01', 'fi']]) {
  console.log(JSON.stringify([left, right]), 'NFC equal', left.normalize('NFC') === right.normalize('NFC'),
    'NFKC equal', left.normalize('NFKC') === right.normalize('NFKC'));
}

const original = 'e\u0301X';
assert.equal(original.indexOf('X') + 1, 3);
assert.equal(original.normalize('NFC').indexOf('X') + 1, 2);
