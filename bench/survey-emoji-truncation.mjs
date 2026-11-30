import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const bytes = readFileSync(process.argv[2]);
if (createHash('sha256').update(bytes).digest('hex') !==
    '24f0c534e86cf142e2496953e8f0e46a3e702392911eddcd29c6cced85139697') {
  throw new Error('Expected the Unicode Emoji 16.0 emoji-test.txt corpus');
}
const segmenter = new Intl.Segmenter('en', {granularity: 'grapheme'});
function firstGrapheme(label) {
  return segmenter.segment(label)[Symbol.iterator]().next().value?.segment ?? '';
}
const mechanic = '\u{1f469}\u200d\u{1f527}';
const workerFix = label => label ? [...label][0] : '';
assert.equal(workerFix(''), '');
assert.equal(workerFix(mechanic + 'engineer'), '\u{1f469}');
assert.equal(firstGrapheme(''), '');
assert.equal(firstGrapheme(mechanic + 'engineer'), mechanic);
const correct = {codeUnit: 0, codePoint: 0, grapheme: 0};
let tested = 0;
for (const row of bytes.toString('utf8').split(/\r?\n/)) {
  const match = /^([0-9A-F ]+)\s*;\s*fully-qualified\s*#/.exec(row);
  if (!match) continue;
  const points = match[1].trim().split(/\s+/).map(hex => parseInt(hex, 16));
  const expected = String.fromCodePoint(...points);
  const label = expected + ' label';
  tested++;
  if (label.slice(0, 1) === expected) correct.codeUnit++;
  if ([...label][0] === expected) correct.codePoint++;
  if (firstGrapheme(label) === expected) correct.grapheme++;
}
console.log(JSON.stringify({node: process.versions.node, icu: process.versions.icu,
  unicode: process.versions.unicode, tested, correct}, null, 2));
